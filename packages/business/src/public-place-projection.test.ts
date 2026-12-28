import { describe, expect, it, vi } from "vitest";

import { asBusinessId, asCategoryId, asPlaceId } from "./place-domain.js";
import {
  createPublicPlaceReadModel,
  handlePublicPlaceApiRequest,
  parsePublicPlaceMapQuery,
  previewAdmissionCart,
  publishedAdmissionSessions,
  type PublicOfferSummary,
  type PublicPlaceDetail,
  publishedRecordFromGovernedRecord,
  type PublicPlaceActionPort,
  type PublicPlaceGovernedRecord,
  type PublicPlacePublishedRecord,
} from "./public-place-projection.js";
import type { Place } from "./place-domain.js";

function place(overrides: Partial<Place> = {}): Place {
  return Object.freeze({
    id: asPlaceId("place-1"),
    businessId: asBusinessId("business-1"),
    destinationId: "morro-de-sao-paulo" as Place["destinationId"],
    name: "Toca do Morcego",
    slug: "toca-do-morcego",
    categoryId: asCategoryId("nightlife"),
    subcategoryIds: Object.freeze([]),
    shortDescription: "Sunset",
    description: "Experiência publicada",
    location: Object.freeze({
      latitude: -13.377,
      longitude: -38.915,
      address: "Morro de São Paulo",
      area: "Primeira Praia",
      source: "manual" as const,
      externalProvider: null,
      externalPlaceId: null,
      verifiedAt: null,
      verifiedBy: null,
    }),
    contact: Object.freeze({
      phone: "+557500000000",
      whatsapp: "+557500000000",
      email: "public@example.com",
      website: "https://example.com",
    }),
    openingHours: null,
    amenities: Object.freeze(["sunset"]),
    tags: Object.freeze(["nightlife"]),
    capabilities: Object.freeze({
      enabled: Object.freeze(["directions", "whatsapp"] as const),
    }),
    visibility: "public",
    publicationState: "published",
    createdAt: "2026-09-24T10:00:00.000Z",
    updatedAt: "2026-09-24T12:00:00.000Z",
    ...overrides,
  });
}

function governed(
  input: {
    state?: PublicPlaceGovernedRecord["publicationState"];
    published?: Place | null;
    revision?: number;
  } = {},
): PublicPlaceGovernedRecord {
  const published = input.published === undefined ? place() : input.published;
  return Object.freeze({
    placeId: "place-1",
    businessId: "business-1",
    destinationId: "morro-de-sao-paulo",
    publicationState: input.state ?? "published",
    publishedRevision:
      published === null
        ? null
        : Object.freeze({
            id: "place-1:r3",
            revision: input.revision ?? 3,
          }),
  });
}

describe("publishedRecordFromGovernedRecord", () => {
  it("hides never-published draft and review records", () => {
    expect(
      publishedRecordFromGovernedRecord(
        governed({ state: "draft", published: null }),
        null,
      ),
    ).toBeNull();
    expect(
      publishedRecordFromGovernedRecord(
        governed({ state: "review", published: null }),
        null,
      ),
    ).toBeNull();
  });

  it("keeps the prior published revision visible while a new revision is draft/review", () => {
    const previous = place({ description: "Versão pública anterior" });
    expect(
      publishedRecordFromGovernedRecord(
        governed({ state: "draft", published: previous, revision: 8 }),
        previous,
      )?.place.description,
    ).toBe("Versão pública anterior");
    expect(
      publishedRecordFromGovernedRecord(
        governed({ state: "review", published: previous, revision: 8 }),
        previous,
      )?.publishedRevision,
    ).toBe(8);
  });

  it("rejects a canonical snapshot from another Place scope", () => {
    expect(
      publishedRecordFromGovernedRecord(
        governed(),
        place({ id: asPlaceId("place-2") }),
      ),
    ).toBeNull();
    expect(
      publishedRecordFromGovernedRecord(
        governed(),
        place({ businessId: asBusinessId("business-2") }),
      ),
    ).toBeNull();
    expect(
      publishedRecordFromGovernedRecord(
        governed(),
        place({ destinationId: "itacare" as Place["destinationId"] }),
      ),
    ).toBeNull();
  });

  it("hides suspended and archived records even when a published revision exists", () => {
    expect(
      publishedRecordFromGovernedRecord(
        governed({ state: "suspended" }),
        place(),
      ),
    ).toBeNull();
    expect(
      publishedRecordFromGovernedRecord(
        governed({ state: "archived" }),
        place(),
      ),
    ).toBeNull();
  });
});

describe("parsePublicPlaceMapQuery", () => {
  it("accepts canonical destination/bbox/category/zoom and caps scale limit", () => {
    expect(
      parsePublicPlaceMapQuery({
        destinationId: "morro-de-sao-paulo",
        bbox: "-38.93,-13.40,-38.89,-13.35",
        category: "nightlife",
        zoom: "15",
        limit: "5000",
      }),
    ).toEqual({
      destinationId: "morro-de-sao-paulo",
      bbox: {
        west: -38.93,
        south: -13.4,
        east: -38.89,
        north: -13.35,
      },
      category: "nightlife",
      zoom: 15,
      limit: 1000,
    });
  });

  it.each([
    { destinationId: "", bbox: "-38,-13,-37,-12", zoom: 10 },
    { destinationId: "morro", bbox: "bad", zoom: 10 },
    { destinationId: "morro", bbox: "10,10,0,0", zoom: 10 },
    { destinationId: "morro", bbox: "-38,-13,-37,-12", zoom: 99 },
    {
      destinationId: "morro",
      bbox: "-38,-13,-37,-12",
      zoom: 10,
      limit: 0,
    },
  ])("rejects malformed public queries", (query) => {
    expect(() => parsePublicPlaceMapQuery(query)).toThrow();
  });
});

describe("createPublicPlaceReadModel", () => {
  function record(value: Place = place()): PublicPlacePublishedRecord {
    return Object.freeze({
      place: value,
      publishedRevisionId: "place-1:r3",
      publishedRevision: 3,
    });
  }

  it("returns a minimal map payload, enforces destination/category/bbox and exposes no admin fields", async () => {
    const repoItems = [
      record(),
      record(
        place({
          id: asPlaceId("wrong-destination"),
          destinationId: "itacare" as Place["destinationId"],
        }),
      ),
      record(
        place({
          id: asPlaceId("outside-bbox"),
          location: Object.freeze({
            ...place().location,
            latitude: -14,
            longitude: -39,
          }),
        }),
      ),
    ];
    const service = createPublicPlaceReadModel({
      repository: {
        listPublished: vi.fn(async () => ({
          items: repoItems,
          nextCursor: null,
        })),
        getPublished: vi.fn(async () => record()),
      },
      media: { getPublishedMedia: vi.fn(async () => null) },
      commerce: { getPublicCommerce: vi.fn(async () => null) },
      actions: {
        resolvePublicActions: vi.fn(
          async ({
            place,
          }: Parameters<PublicPlaceActionPort["resolvePublicActions"]>[0]) =>
            Object.freeze({
              placeId: place.id,
              businessId: "business-1",
              destinationId: place.destinationId,
              primaryAction: null,
              secondaryActions: Object.freeze([]),
            }),
        ),
      },
    });

    const result = await service.listMap({
      destinationId: "morro-de-sao-paulo",
      bbox: "-38.93,-13.40,-38.89,-13.35",
      category: "nightlife",
      zoom: 15,
    });

    expect(result.page.items).toHaveLength(1);
    expect(result.page.items[0]).toEqual({
      id: asPlaceId("place-1"),
      name: "Toca do Morcego",
      category: asCategoryId("nightlife"),
      lat: -13.377,
      lng: -38.915,
      presentation: { markerKey: "nightlife", priority: 0 },
    });
    expect(result.page.items[0]).not.toHaveProperty("businessId");
    expect(result.page.items[0]).not.toHaveProperty("contact");
    expect(result.cache.etag).toMatch(/^W\/"places-map-/u);
  });

  it("composes one public detail payload and delegates actions without duplicating action rules", async () => {
    const media = Object.freeze({
      placeId: "place-1",
      coverImage: null,
      gallery: Object.freeze([]),
      logo: null,
    });
    const commerce = Object.freeze({
      offers: Object.freeze([]),
      menu: null,
    });
    let mediaRevision: number | null = null;
    let commerceRevision: number | null = null;
    const mediaReader = vi.fn(
      async (
        _place: Pick<Place, "id" | "businessId">,
        publishedRevision: number,
      ) => {
        mediaRevision = publishedRevision;
        return media;
      },
    );
    const commerceReader = vi.fn(
      async (
        _place: Pick<Place, "id" | "businessId" | "destinationId">,
        publishedRevision: number,
      ) => {
        commerceRevision = publishedRevision;
        return commerce;
      },
    );
    const actionResolver = vi.fn(
      async ({
        place,
      }: Parameters<PublicPlaceActionPort["resolvePublicActions"]>[0]) =>
        Object.freeze({
          placeId: place.id,
          businessId: "business-1",
          destinationId: place.destinationId,
          primaryAction: Object.freeze({
            id: "directions",
            label: "Como chegar",
            value: "place-action:directions:place-1",
            presentation: "primary" as const,
            priority: 30,
            disabled: false,
            availability: "available" as const,
          }),
          secondaryActions: Object.freeze([]),
        }),
    );
    const service = createPublicPlaceReadModel({
      repository: {
        listPublished: vi.fn(async () => ({ items: [], nextCursor: null })),
        getPublished: vi.fn(async () => record()),
      },
      media: { getPublishedMedia: mediaReader },
      commerce: { getPublicCommerce: commerceReader },
      actions: { resolvePublicActions: actionResolver },
    });

    const result = await service.getDetail(asPlaceId("place-1"), "pt-BR");

    expect(result.detail?.profile.id).toBe(asPlaceId("place-1"));
    expect(result.detail?.media).toBe(media);
    expect(result.detail?.commerce).toBe(commerce);
    expect(result.detail?.actions.primaryAction?.id).toBe("directions");
    expect(mediaRevision).toBe(3);
    expect(commerceRevision).toBe(3);
    expect(actionResolver.mock.calls[0]?.[0].publishedRevision).toBe(3);
    expect(actionResolver).toHaveBeenCalledTimes(1);
    expect(result.detail).not.toHaveProperty("businessId");
    expect(result.detail).not.toHaveProperty("publicationState");
    expect(result.detail).not.toHaveProperty("audit");
    expect(result.cache?.cacheControl).toContain("stale-while-revalidate");
  });

  it("degrades failed sections locally without mixing data from another Place", async () => {
    const service = createPublicPlaceReadModel({
      repository: {
        listPublished: vi.fn(async () => ({ items: [], nextCursor: null })),
        getPublished: vi.fn(async () => record()),
      },
      media: {
        getPublishedMedia: vi.fn(async () => {
          throw new Error("MEDIA_UNAVAILABLE");
        }),
      },
      commerce: { getPublicCommerce: vi.fn(async () => null) },
      actions: {
        resolvePublicActions: vi.fn(
          async ({
            place,
          }: Parameters<PublicPlaceActionPort["resolvePublicActions"]>[0]) =>
            Object.freeze({
              placeId: place.id,
              businessId: "business-1",
              destinationId: place.destinationId,
              primaryAction: null,
              secondaryActions: Object.freeze([]),
            }),
        ),
      },
    });

    const result = await service.getDetail(asPlaceId("place-1"));

    expect(result.detail?.profile.id).toBe(asPlaceId("place-1"));
    expect(result.detail?.media).toBeNull();
    expect(result.detail?.commerce).toBeNull();
    expect(result.detail?.partial).toEqual({
      media: "unavailable",
      commerce: "ready",
      actions: "ready",
    });
  });

  it("fails Media closed when an adapter returns a different Place projection", async () => {
    const service = createPublicPlaceReadModel({
      repository: {
        listPublished: vi.fn(async () => ({ items: [], nextCursor: null })),
        getPublished: vi.fn(async () => record()),
      },
      media: {
        getPublishedMedia: vi.fn(async () =>
          Object.freeze({
            placeId: "place-foreign",
            coverImage: null,
            gallery: Object.freeze([]),
            logo: null,
          }),
        ),
      },
      commerce: { getPublicCommerce: vi.fn(async () => null) },
      actions: {
        resolvePublicActions: vi.fn(
          async ({
            place,
          }: Parameters<PublicPlaceActionPort["resolvePublicActions"]>[0]) =>
            Object.freeze({
              placeId: place.id,
              businessId: "business-1",
              destinationId: place.destinationId,
              primaryAction: null,
              secondaryActions: Object.freeze([]),
            }),
        ),
      },
    });

    const result = await service.getDetail(asPlaceId("place-1"));

    expect(result.detail?.profile.id).toBe(asPlaceId("place-1"));
    expect(result.detail?.media).toBeNull();
    expect(result.detail?.partial.media).toBe("unavailable");
    expect(result.detail?.partial.commerce).toBe("ready");
    expect(result.detail?.partial.actions).toBe("ready");
  });

  it("returns null for private/unlisted data even if an adapter accidentally supplies it", async () => {
    const service = createPublicPlaceReadModel({
      repository: {
        listPublished: vi.fn(async () => ({
          items: [record(place({ visibility: "private" }))],
          nextCursor: null,
        })),
        getPublished: vi.fn(async () =>
          record(place({ visibility: "unlisted" })),
        ),
      },
      media: { getPublishedMedia: vi.fn(async () => null) },
      commerce: { getPublicCommerce: vi.fn(async () => null) },
      actions: {
        resolvePublicActions: vi.fn(
          async ({
            place,
          }: Parameters<PublicPlaceActionPort["resolvePublicActions"]>[0]) =>
            Object.freeze({
              placeId: place.id,
              businessId: "business-1",
              destinationId: place.destinationId,
              primaryAction: null,
              secondaryActions: Object.freeze([]),
            }),
        ),
      },
    });

    const map = await service.listMap({
      destinationId: "morro-de-sao-paulo",
      bbox: "-38.93,-13.40,-38.89,-13.35",
      zoom: 15,
    });
    const detail = await service.getDetail(asPlaceId("place-1"));

    expect(map.page.items).toEqual([]);
    expect(detail.detail).toBeNull();
  });
});

describe("handlePublicPlaceApiRequest", () => {
  function apiReadModel() {
    const published: PublicPlacePublishedRecord = Object.freeze({
      place: place(),
      publishedRevisionId: "place-1:r3",
      publishedRevision: 3,
    });
    return createPublicPlaceReadModel({
      repository: {
        listPublished: vi.fn(async () => ({
          items: [published],
          nextCursor: null,
        })),
        getPublished: vi.fn(async () => published),
      },
      media: { getPublishedMedia: vi.fn(async () => null) },
      commerce: { getPublicCommerce: vi.fn(async () => null) },
      actions: {
        resolvePublicActions: vi.fn(
          async ({
            place,
          }: Parameters<PublicPlaceActionPort["resolvePublicActions"]>[0]) =>
            Object.freeze({
              placeId: place.id,
              businessId: "business-1",
              destinationId: place.destinationId,
              primaryAction: null,
              secondaryActions: Object.freeze([]),
            }),
        ),
      },
    });
  }

  it("serves GET /api/places/v1/map and supports conditional ETag", async () => {
    const readModel = apiReadModel();
    const first = await handlePublicPlaceApiRequest(readModel, {
      method: "GET",
      pathname: "/api/places/v1/map",
      query: {
        destinationId: "morro-de-sao-paulo",
        bbox: "-38.93,-13.40,-38.89,-13.35",
        zoom: 15,
      },
    });
    expect(first?.status).toBe(200);
    const etag = first?.headers.etag;
    expect(etag).toBeTruthy();

    const conditional = await handlePublicPlaceApiRequest(readModel, {
      method: "GET",
      pathname: "/api/places/v1/map",
      query: {
        destinationId: "morro-de-sao-paulo",
        bbox: "-38.93,-13.40,-38.89,-13.35",
        zoom: 15,
      },
      headers: { "if-none-match": etag },
    });
    expect(conditional?.status).toBe(304);
  });

  it("serves published place detail and rejects malformed queries/ids", async () => {
    const readModel = apiReadModel();
    const detail = await handlePublicPlaceApiRequest(readModel, {
      method: "GET",
      pathname: "/api/places/v1/place-1",
      locale: "pt-BR",
    });
    expect(detail?.status).toBe(200);

    const malformedMap = await handlePublicPlaceApiRequest(readModel, {
      method: "GET",
      pathname: "/api/places/v1/map",
      query: { destinationId: "morro", bbox: "bad", zoom: 15 },
    });
    expect(malformedMap?.status).toBe(400);

    const malformedId = await handlePublicPlaceApiRequest(readModel, {
      method: "GET",
      pathname: "/api/places/v1/%2Fetc",
    });
    expect(malformedId?.status).toBe(400);
  });
});

describe("trusted server destination scope", () => {
  function scopedFixture() {
    const getPublished = vi.fn(async () => ({
      place: place(),
      publishedRevisionId: "r3",
      publishedRevision: 3,
    }));
    const listPublished = vi.fn(async () => ({ items: [], nextCursor: null }));
    const media = vi.fn(async () => null);
    const commerce = vi.fn(async () => null);
    const actions = vi.fn(async () => ({
      placeId: asPlaceId("place-1"),
      businessId: "business-1",
      destinationId: "morro-de-sao-paulo",
      primaryAction: null,
      secondaryActions: [],
    }));
    const model = createPublicPlaceReadModel({
      repository: { getPublished, listPublished },
      media: { getPublishedMedia: media },
      commerce: { getPublicCommerce: commerce },
      actions: { resolvePublicActions: actions },
    });
    return { model, getPublished, listPublished, media, commerce, actions };
  }
  for (const transition of ["marketplace-off", "owner-suspended"]) {
    it(`refreshes scoped detail after ${transition} at the same revision`, async () => {
      const f = scopedFixture();
      const offer = {
        id: "offer-1",
        productId: "product-1",
        name: "Published",
        description: "Synthetic",
        price: null,
        salesEndsAt: null,
      };
      let active = true;
      let marketplace = true;
      const model = createPublicPlaceReadModel({
        repository: {
          getPublished: f.getPublished,
          listPublished: f.listPublished,
        },
        media: { getPublishedMedia: f.media },
        commerce: {
          async getPublicCommerce() {
            return { offers: active && marketplace ? [offer] : [], menu: null };
          },
        },
        actions: { resolvePublicActions: f.actions },
      });
      const request = { method: "GET", pathname: "/api/places/v1/place-1" };
      const scoped = { ...request, trustedDestinationId: "morro-de-sao-paulo" };
      const legacy = await handlePublicPlaceApiRequest(model, request);
      const etag = legacy?.headers.etag;
      expect(etag).toBeTruthy();
      const headers = { "if-none-match": etag };
      const cached = await handlePublicPlaceApiRequest(model, {
        ...request,
        headers,
      });
      expect(cached?.status).toBe(304);
      const first = await handlePublicPlaceApiRequest(model, scoped);
      expect(first?.body).toMatchObject({
        revision: { number: 3 },
        commerce: { offers: [offer] },
      });
      if (transition === "marketplace-off") marketplace = false;
      else active = false;
      const next = await handlePublicPlaceApiRequest(model, {
        ...scoped,
        headers,
      });
      expect(next?.status).toBe(200);
      expect(next?.body).toMatchObject({
        revision: { number: 3 },
        commerce: { offers: [] },
      });
      for (const reply of [first, next]) {
        expect(reply?.headers["cache-control"]).toBe("no-store");
        expect(reply?.headers.etag).toBeUndefined();
      }
    });
  }

  it("does not expose a foreign detail or call composition ports", async () => {
    const f = scopedFixture();
    const reply = await handlePublicPlaceApiRequest(f.model, {
      method: "GET",
      pathname: "/api/places/v1/place-1",
      trustedDestinationId: "itacare",
      headers: { "if-none-match": "foreign" },
    });
    expect(reply?.status).toBe(404);
    expect(f.getPublished).toHaveBeenCalledWith(asPlaceId("place-1"), {
      destinationId: "itacare",
    });
    for (const port of [f.media, f.commerce, f.actions])
      expect(port).not.toHaveBeenCalled();
    expect(reply?.headers.etag).toBeUndefined();
  });
  it("preserves legacy omission and passes a validated scope to the repository", async () => {
    const f = scopedFixture();
    expect(
      (await f.model.getDetail(asPlaceId("place-1"))).detail,
    ).not.toBeNull();
    expect(f.getPublished).toHaveBeenLastCalledWith(asPlaceId("place-1"));
    expect(
      (
        await f.model.getDetail(asPlaceId("place-1"), "pt-BR", {
          destinationId: "morro-de-sao-paulo",
        })
      ).detail,
    ).not.toBeNull();
    expect(f.getPublished).toHaveBeenLastCalledWith(asPlaceId("place-1"), {
      destinationId: "morro-de-sao-paulo",
    });
  });
  for (const invalid of [undefined, null, "", " ", "../itacare", [], {}]) {
    it(`rejects explicit invalid scope ${JSON.stringify(invalid)} before any repository or composition call`, async () => {
      const f = scopedFixture();
      for (const pathname of ["/api/places/v1/map", "/api/places/v1/place-1"]) {
        const reply = await handlePublicPlaceApiRequest(f.model, {
          method: "GET",
          pathname,
          trustedDestinationId: invalid,
          query: {
            destinationId: "morro-de-sao-paulo",
            bbox: "-40,-15,-38,-13",
          },
        });
        expect(reply?.status).toBe(404);
        expect(reply?.headers.etag).toBeUndefined();
      }
      for (const port of [
        f.getPublished,
        f.listPublished,
        f.media,
        f.commerce,
        f.actions,
      ])
        expect(port).not.toHaveBeenCalled();
    });
  }
  it("binds map queries and their conditional requests to the trusted destination", async () => {
    const f = scopedFixture();
    const query = {
      destinationId: "morro-de-sao-paulo",
      bbox: "-40,-15,-38,-13",
      cursor: "place-0",
    };
    const denied = await handlePublicPlaceApiRequest(f.model, {
      method: "GET",
      pathname: "/api/places/v1/map",
      trustedDestinationId: "itacare",
      query,
      headers: { "if-none-match": "foreign" },
    });
    expect(denied?.status).toBe(404);
    expect(f.listPublished).not.toHaveBeenCalled();
    const allowed = await handlePublicPlaceApiRequest(f.model, {
      method: "GET",
      pathname: "/api/places/v1/map",
      trustedDestinationId: "morro-de-sao-paulo",
      query,
    });
    expect(allowed?.status).toBe(200);
    const cached = await handlePublicPlaceApiRequest(f.model, {
      method: "GET",
      pathname: "/api/places/v1/map",
      trustedDestinationId: "morro-de-sao-paulo",
      query,
      headers: { "if-none-match": allowed?.headers.etag },
    });
    expect(cached?.status).toBe(304);
  });

  it("rejects inherited and explicitly undefined scope arguments before the repository", async () => {
    const f = scopedFixture();
    for (const scope of [
      undefined,
      null,
      {},
      Object.create({ destinationId: "itacare" }) as unknown,
    ]) {
      await expect(
        f.model.getDetail(asPlaceId("place-1"), "pt-BR", scope as never),
      ).rejects.toThrow("PUBLIC_PLACE_TRUSTED_SCOPE_INVALID");
    }
    expect(f.getPublished).not.toHaveBeenCalled();
  });
});

describe("published admission demo", () => {
  function sample() {
    const p = place();
    const owner = {
      id: p.destinationId,
      timezone: "America/Bahia",
      currency: "BRL",
      modules: { map: true, marketplace: true, payments: false },
    };
    const now = Date.now();
    const date = (ms: number) => new Date(now + ms).toISOString();
    function lot(
      id: string,
      subtype: "sunset" | "party",
      offset: number,
      unit: number,
    ): PublicOfferSummary {
      return {
        id,
        name: subtype,
        productId: subtype,
        description: "",
        salesEndsAt: date(600_000),
        experienceStartsAt: date(offset),
        experienceEndsAt: date(offset + 3_600_000),
        price: null,
        admission: {
          price: { currency: owner.currency, minorUnits: unit },
          businessId: p.businessId,
          destinationId: p.destinationId,
          placeId: p.id,
          publishedRevision: 3,
          productKind: "business_experience",
          subtype,
          ticketType: "General",
          tierLabel: id,
          displayOrder: 0,
          availability: "available",
          observedAt: date(-1000),
          expiresAt: date(50000),
          maxQuantity: 3,
        },
      };
    }
    const sunset = lot("sun-1", "sunset", 86_400_000, 123);
    const party = lot("night-1", "party", 172_800_000, 456);
    const nextTier = lot("night-2", "party", 172_800_000, 789);
    const detail = {
      profile: {
        ...p,
        capabilities: ["tickets"],
        location: { latitude: 1, longitude: 1, address: "", area: "" },
      },
      media: null,
      commerce: {
        products: [sunset, party].map(({ productId, name, description }) => ({
          id: productId,
          name,
          description,
        })),
        offers: [sunset, party, nextTier],
        menu: null,
      },
      partial: { commerce: "ready", media: "unavailable", actions: "ready" },
      revision: { id: "rev-3", number: 3 },
      actions: {
        placeId: p.id,
        businessId: p.businessId,
        destinationId: p.destinationId,
        primaryAction: null,
        secondaryActions: [],
      },
    } satisfies PublicPlaceDetail;
    return { owner, detail, sunset, party, nextTier };
  }

  it("drops an observation that expires while public actions are being resolved", async () => {
    vi.useFakeTimers();
    try {
      const { owner, detail } = sample();
      const published = {
        place: place({ capabilities: { enabled: ["tickets"] } }),
        publishedRevisionId: detail.revision.id,
        publishedRevision: 3,
      };
      const model = createPublicPlaceReadModel({
        repository: {
          listPublished: async () => ({ items: [published], nextCursor: null }),
          getPublished: async () => published,
        },
        commerce: { getPublicCommerce: async () => detail.commerce },
        media: { getPublishedMedia: async () => null },
        actions: {
          resolvePublicActions: async () => {
            vi.advanceTimersByTime(50_000);
            return detail.actions;
          },
        },
      });
      const result = await model.getDetail(detail.profile.id, "pt-BR", {
        destinationId: owner.id,
      });
      expect(result.detail?.commerce?.offers).toEqual([]);
      expect(result.detail?.commerce?.products).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("groups by destination date across midnight and hides an expired price without inventing a sellout", () => {
    const { owner, detail, party } = sample();
    const admission = party.admission;
    if (admission?.availability !== "available") throw new Error("bad fixture");
    const row = {
      ...party,
      experienceStartsAt: "2099-07-05T01:30:00Z",
      experienceEndsAt: "2099-07-05T02:00:00Z",
      admission: { ...admission, expiresAt: new Date(0).toISOString() },
    };
    const current = {
      ...detail,
      commerce: { ...detail.commerce, offers: [row] },
    };
    expect(publishedAdmissionSessions(current, owner)).toMatchObject([
      {
        day: "2099-07-04",
        availability: "unavailable",
        price: null,
        maxQuantity: 0,
      },
    ]);
    expect(
      publishedAdmissionSessions(current, { ...owner, timezone: "invalid" }),
    ).toEqual([]);
    expect(
      publishedAdmissionSessions(detail, owner).map((s) => s.offer.id),
    ).toEqual(["sun-1", "night-1", "night-2"]);
  });

  it("keeps separate dates and lots in a single demo subtotal, supporting edits and removal", () => {
    const { detail, owner, sunset, party, nextTier } = sample();
    const cart = new Map([
      [sunset, 2],
      [party, 1],
      [nextTier, 1],
    ]);
    const quote = previewAdmissionCart(detail, owner, cart);
    expect(quote).toMatchObject({
      mode: "demo",
      currency: "BRL",
      subtotalMinorUnits: 1491,
      lines: [
        {
          offerId: "sun-1",
          quantity: 2,
          experienceStartsAt: sunset.experienceStartsAt,
        },
        {
          offerId: "night-1",
          quantity: 1,
          experienceStartsAt: party.experienceStartsAt,
        },
        { offerId: "night-2", quantity: 1, tierLabel: "night-2" },
      ],
    });
    expect(quote).not.toHaveProperty("totalMinorUnits");
    cart.delete(nextTier);
    cart.set(sunset, 1);
    expect(previewAdmissionCart(detail, owner, cart)?.subtotalMinorUnits).toBe(
      579,
    );
    cart.clear();
    expect(previewAdmissionCart(detail, owner, cart)).toBeNull();
  });

  it("never reuses a selection after a refresh or a change of operator, place, revision or destination", () => {
    const { detail, owner, sunset } = sample();
    const cart = new Map([[sunset, 1]]);
    for (const current of [
      sample().detail,
      {
        ...detail,
        partial: { ...detail.partial, actions: "unavailable" as const },
      },
      { ...detail, revision: { ...detail.revision, number: 4 } },
      { ...detail, actions: { ...detail.actions, businessId: "another" } },
      {
        ...detail,
        profile: { ...detail.profile, id: asPlaceId("another") },
        actions: { ...detail.actions, placeId: asPlaceId("another") },
      },
      { ...detail, commerce: { ...detail.commerce, offers: [sunset, sunset] } },
      { ...detail, commerce: { ...detail.commerce, products: [] } },
    ])
      expect(previewAdmissionCart(current, owner, cart)).toBeNull();
    for (const other of [
      { ...owner, id: "itacare" },
      { ...owner, currency: "USD" },
      ...[{ map: false }, { marketplace: false }, { payments: true }].map(
        (flags) => ({ ...owner, modules: { ...owner.modules, ...flags } }),
      ),
    ])
      expect(previewAdmissionCart(detail, other, cart)).toBeNull();
  });

  it("rejects invalid quantities, stale stock and unsafe amounts, including mixed carts", () => {
    const { detail, owner, sunset, party } = sample();
    for (const q of [0, -1, 1.5, 4, NaN])
      expect(
        previewAdmissionCart(
          detail,
          owner,
          new Map([
            [sunset, 1],
            [party, q],
          ]),
        ),
      ).toBeNull();
    const admission = party.admission;
    if (admission?.availability !== "available") throw new Error("bad fixture");
    for (const row of [
      { ...party, price: { currency: "BRL", minorUnits: 1 } },
      {
        ...party,
        admission: {
          ...admission,
          price: { currency: "BRL", minorUnits: Number.MAX_SAFE_INTEGER },
        },
      },
      {
        ...party,
        admission: { ...admission, availability: "sold_out" as const },
      },
      {
        ...party,
        admission: { ...admission, expiresAt: new Date(0).toISOString() },
      },
      {
        ...party,
        admission: {
          ...admission,
          expiresAt: new Date(Date.now() + 300000).toISOString(),
        },
      },
    ])
      expect(
        previewAdmissionCart(
          {
            ...detail,
            commerce: { ...detail.commerce, offers: [sunset, row] },
          },
          owner,
          new Map([
            [sunset, 1],
            [row, 2],
          ]),
        ),
      ).toBeNull();
  });
});
