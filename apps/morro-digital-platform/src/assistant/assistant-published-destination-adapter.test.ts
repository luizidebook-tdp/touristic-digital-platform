import { describe, expect, it, vi } from "vitest";

import type { ResolvedPublicDestination } from "../runtime/public-destination.js";
import {
  createPublishedAssistantLookup,
  publishedMapAnswer,
  photosForPublishedAssistantPlace,
  searchPublishedAssistantPlaces,
} from "./assistant-published-destination-adapter.js";

function owner(id = "itacare"): ResolvedPublicDestination {
  return {
    source: "destination-owner",
    destination: {
      id,
      name: "Destino sintético QA",
      countryCode: "BR",
      timezone: "America/Bahia",
      currency: "BRL",
      center: { latitude: -14.27, longitude: -38.99 },
      radiusMeters: 3000,
      modules: { assistant: true, map: true, navigation: true },
    },
  };
}

function place(id: string, destinationId = "itacare", lat = -14.27) {
  return {
    id,
    name: "Local QA",
    category: "attractions",
    lat,
    lng: -38.99,
    destinationId,
    presentation: { markerKey: "qa", priority: 1 },
  };
}

function page(items: unknown[], nextCursor: string | null = null) {
  return { items, nextCursor };
}

function detail(id: string, destinationId = "itacare") {
  return {
    profile: {
      id,
      name: "Local QA",
      categoryId: "attractions",
      destinationId,
      location: { latitude: -14.27, longitude: -38.99 },
    },
    actions: { placeId: id, destinationId, secondaryActions: [] },
    partial: {},
    revision: { id: "revision-qa", number: 1 },
    media: {
      placeId: id,
      coverImage: { providerReference: "/qa.jpg" },
      gallery: [{ providerReference: "https://example.invalid/qa.jpg" }],
    },
  };
}

function fixture(
  responses: unknown[],
  initial: ResolvedPublicDestination = owner(),
) {
  let active: ResolvedPublicDestination | null = initial;
  let current = true;
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    expect(typeof input).toBe("string");
    expect(input).toEqual(
      expect.stringContaining(`/d/${initial.destination.id}/api/places/v1/`),
    );
    expect(init).toMatchObject({ method: "GET", redirect: "error" });
    expect(responses.length).toBeGreaterThan(0);
    const next = responses.shift();
    return next instanceof Response ? next : new Response(JSON.stringify(next));
  });
  return {
    fetch,
    expire: () => {
      current = false;
    },
    change: (next: ResolvedPublicDestination | null) => {
      active = next;
    },
    options: {
      currentDestination: () => active,
      isCurrent: () => current,
      fetch,
    },
  };
}

describe("published assistant data for a governed non-Morro destination", () => {
  it.each(["itacare", "ilheus-qa"])(
    "uses canonical rows for %s without name-only actions",
    async (id) => {
      const f = fixture(
        [page([place("qa-a", id), place("qa-b", id)])],
        owner(id),
      );
      const lookup = createPublishedAssistantLookup(f.options)!;
      const response = await searchPublishedAssistantPlaces(
        lookup,
        "Local",
        "pt",
      );
      expect(response?.options).toBeUndefined();
      expect(response?.metadata).toMatchObject({
        domain: "search",
        state: "resolved",
        count: 2,
        exploreCommands: [
          {
            type: "show_search_results",
            status: "ready",
            results: [
              { placeId: "qa-a", destinationId: id, source: "canonical" },
              { placeId: "qa-b", destinationId: id, source: "canonical" },
            ],
          },
        ],
      });
      expect(f.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("does not fall back for a complete empty catalog", async () => {
    const f = fixture([page([])]);
    const response = await searchPublishedAssistantPlaces(
      createPublishedAssistantLookup(f.options)!,
      "Toca do Morcego",
      "pt",
    );
    expect(response?.metadata).toMatchObject({ state: "empty", count: 0 });
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [page([place("qa-a", "morro-de-sao-paulo")])],
    [page([place("qa-a", "itacare", -13.37)])],
    [page([place("../bad")])],
    [page([place("qa-a"), place("qa-a")])],
    [new Response("{}", { status: 503 })],
  ])(
    "fails closed on a foreign, malformed, duplicate or unavailable page",
    async (data) => {
      const f = fixture([data]);
      expect(
        await searchPublishedAssistantPlaces(
          createPublishedAssistantLookup(f.options)!,
          "Local",
          "pt",
        ),
      ).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects a duplicate on a later page", async () => {
    const f = fixture([page([place("qa-a")], "next"), page([place("qa-a")])]);
    expect(
      await searchPublishedAssistantPlaces(
        createPublishedAssistantLookup(f.options)!,
        "Local",
        "pt",
      ),
    ).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });

  it("uses the exact selected published ID and locale for photos", async () => {
    const f = fixture([page([place("qa-a")]), detail("qa-a")]);
    const response = await photosForPublishedAssistantPlace(
      createPublishedAssistantLookup(f.options)!,
      "Local QA",
      "pt",
    );
    expect(response?.metadata).toMatchObject({
      domain: "photos",
      state: "resolved",
      placeId: "qa-a",
      destinationId: "itacare",
      presentation: "carousel",
      images: ["/qa.jpg", "https://example.invalid/qa.jpg"],
    });
    expect(f.fetch).toHaveBeenNthCalledWith(
      2,
      "/d/itacare/api/places/v1/qa-a?locale=pt-BR",
      expect.any(Object),
    );
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not choose a homonym or fetch its media", async () => {
    const f = fixture([page([place("qa-a"), place("qa-b")])]);
    expect(
      await photosForPublishedAssistantPlace(
        createPublishedAssistantLookup(f.options)!,
        "Local QA",
        "pt",
      ),
    ).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not return a foreign detail", async () => {
    const f = fixture([
      page([place("qa-a")]),
      detail("qa-a", "morro-de-sao-paulo"),
    ]);
    expect(
      await photosForPublishedAssistantPlace(
        createPublishedAssistantLookup(f.options)!,
        "Local QA",
        "pt",
      ),
    ).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects an owner or epoch change while the data is pending", async () => {
    for (const changeOwner of [false, true]) {
      const f = fixture([]);
      let release!: (response: Response) => void;
      f.fetch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const lookup = createPublishedAssistantLookup(f.options)!;
      const result = photosForPublishedAssistantPlace(lookup, "Local QA", "pt");
      if (changeOwner) f.change(owner("ilheus-qa"));
      else f.expire();
      release(new Response(JSON.stringify(page([place("qa-a")]))));
      expect(await result).toBeNull();
      expect(lookup.current()).toBe(false);
      expect(f.fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects a fabricated or disabled scope before any request", () => {
    const f = fixture([]);
    f.change(null);
    expect(createPublishedAssistantLookup(f.options)).toBeNull();
    f.change({ ...owner(), source: "static-fallback" });
    expect(createPublishedAssistantLookup(f.options)).toBeNull();
    const original = owner();
    f.change({
      ...original,
      destination: {
        ...original.destination,
        modules: { map: true, assistant: false },
      },
    });
    expect(createPublishedAssistantLookup(f.options)).toBeNull();
    expect(f.fetch).not.toHaveBeenCalled();
  });
});

describe("published map answer scope", () => {
  const canonical = {
    destinationId: "itacare",
    placeId: "qa-a",
    source: "canonical",
    name: "Raisis",
    category: "hotels",
    latitude: -14.27,
    longitude: -38.99,
  } as const;
  const editorial = {
    destinationId: "itacare",
    action: "editorial",
    locale: "pt-br",
    sourceReference: "osm:node:1",
    osmVersion: 2,
    latitude: -14.27,
    longitude: -38.99,
    name: "Raisis",
    label: "Raisis",
    value: "local",
    category: "hotels",
    currentGeneration: () => true,
    approximate: false,
    select: vi.fn(),
  } as const;
  const source = {
    ...editorial,
    action: "source",
    positionKind: "node",
    value: "raw",
    osmVersion: 3,
    label: "Raisis · Dados não verificados · desatualizado",
  } as const;
  const response = {
    text: "Raisis",
    metadata: {
      query: "Raisis",
      language: "pt",
      source: "canonical",
      count: 1,
    },
  };
  it("projects only the public description of the ordered members without callbacks or inferred services", () => {
    const reply = publishedMapAnswer(
      response,
      [canonical],
      [canonical, editorial, source],
      "itacare",
      "pt",
      false,
    );
    expect(reply?.metadata).toMatchObject({
      count: 3,
      results: [
        { placeId: "qa-a" },
        { source: "editorial", locale: "pt-br", osmVersion: 2 },
        { source: "source", osmVersion: 3 },
      ],
    });
    expect(reply?.text).toContain("desatualizado");
    expect(reply?.text).toContain("Pousadas");
    expect(reply?.metadata?.results).toEqual([
      {
        name: "Raisis",
        category: "hotels",
        destinationId: "itacare",
        source: "canonical",
        placeId: "qa-a",
      },
      {
        name: "Raisis",
        category: "hotels",
        destinationId: "itacare",
        source: "editorial",
        locale: "pt-br",
        sourceReference: "osm:node:1",
        osmVersion: 2,
      },
      {
        name: "Raisis",
        category: "hotels",
        destinationId: "itacare",
        source: "source",
        sourceReference: "osm:node:1",
        osmVersion: 3,
      },
    ]);
  });
  it.each([
    { destinationId: "other" },
    { locale: "en-us" },
    { currentGeneration: () => false },
    { sourceReference: "" },
    { osmVersion: 0 },
  ])("drops expired or mismatched metadata %o", (change) => {
    expect(
      publishedMapAnswer(
        response,
        [canonical],
        [canonical, { ...editorial, ...change }],
        "itacare",
        "pt",
        false,
      ),
    ).toBeNull();
  });
  it("keeps canonical and empty responses and refuses a changed identity or language", () => {
    expect(
      publishedMapAnswer(
        response,
        [canonical],
        [canonical],
        "itacare",
        "pt",
        false,
      ),
    ).toBe(response);
    const empty = {
      text: "empty",
      metadata: { query: "Local", language: "pt", count: 0 },
    };
    expect(publishedMapAnswer(empty, [], [], "itacare", "pt", false)).toBe(
      empty,
    );
    expect(
      publishedMapAnswer(
        response,
        [canonical],
        [{ ...canonical, placeId: "qa-b" }],
        "itacare",
        "pt",
        false,
      ),
    ).toBeNull();
    expect(
      publishedMapAnswer(
        response,
        [canonical],
        [canonical],
        "itacare",
        "en",
        false,
      ),
    ).toBeNull();
  });
});
