import { describe, expect, it } from "vitest";
import {
  getExploreLocationsForCategory,
  legacyPage,
  resolveExploreLocationByName,
} from "./explore-locations-control.js";
import { readFileSync } from "node:fs";
import { morroV1SearchCatalog } from "@touristic/search";
import { legacyPlaceIdentityProjection } from "./explore-legacy-identity-projection.js";
import {
  exploreScope,
  inScope,
  morroScope,
  loadExplorePublishedPlaces,
  mergeExplorePlaceCatalog,
  resolveExplorePlaceIdentity,
  uniqueExplorePlaceIdentities,
} from "./explore-canonical-identity.js";
import { legacyCommercialSourceKey } from "../migration/legacy-commercial-place-mapping.js";
import { createPublicPlaceMapClient } from "./public-place-map-client-v2.js";
import type { ExploreSearchResult } from "./explore-locations-control.js";
import { createAssistantUserProfileManager } from "@touristic/assistant";
import { savedPlaceVisible } from "../home/home-discover-navigation.js";

it("recognizes the actual Morro shell and excludes governed pages", () => {
  const html = readFileSync(
    new URL("../../public/index.html", import.meta.url),
    "utf8",
  );
  const theme = /data-destination-theme="([^"]+)"/u.exec(html)?.[1];
  expect(theme).toBe("morro");
  const check = (dataset: DOMStringMap) =>
    legacyPage({ documentElement: { dataset } } as Document);
  expect(check({ destinationTheme: theme })).toBe(true);
  expect(check({ destinationTheme: "governed" })).toBe(false);
  expect(check({ destinationTheme: theme, destinationId: "itacare" })).toBe(
    false,
  );
});

it("isolates saved identities even with equal names and place IDs", () => {
  const profile = createAssistantUserProfileManager();
  const morro = {
    destinationId: "morro-de-sao-paulo",
    destinationTheme: "morro",
  };
  const ita = { destinationId: "itacare", destinationTheme: "itacare" };
  const legacy = { name: "Praia" };
  const shared = { ...legacy, placeId: "p1" };
  for (const page of [morro, ita]) {
    profile.addFavoritePlace({ ...shared, destinationId: page.destinationId });
  }
  profile.addFavoritePlace(legacy);
  const visible = (page: DOMStringMap) =>
    profile.getFavoritePlaces().filter((row) => savedPlaceVisible(row, page));
  expect(visible(ita)).toMatchObject([{ ...shared, destinationId: "itacare" }]);
  expect(visible(morro)).toMatchObject([
    { ...shared, destinationId: morro.destinationId },
    legacy,
  ]);
  expect(visible({})).toEqual([]);
  expect(savedPlaceVisible(shared, morro)).toBe(false);
  expect(savedPlaceVisible({ ...legacy, destinationId: "itacare" }, ita)).toBe(
    false,
  );
  expect(savedPlaceVisible(visible(ita)[0]!, morro)).toBe(false);
});

describe("published pilot identity at category entry", () => {
  it.each([
    ["nightlife", "Toca do Morcego", "place-toca-do-morcego"],
    ["attractions", "Toca do Morcego", "place-toca-do-morcego"],
    ["restaurants", "Café das Artes", "place-cafe-das-artes"],
  ])(
    "resolves %s / %s to the approved canonical ID",
    (category, name, placeId) => {
      expect(
        getExploreLocationsForCategory(category).find(
          (row) => row.name === name,
        ),
      ).toMatchObject({
        source: "canonical",
        placeId,
        destinationId: "morro-de-sao-paulo",
      });
    },
  );
});

describe("canonical name resolution compatibility", () => {
  it("preserves the first discovery membership only for the same approved identity", () => {
    expect(resolveExploreLocationByName("Toca do Morcego")).toMatchObject({
      category: "attractions",
      source: "canonical",
      placeId: "place-toca-do-morcego",
      businessId: "toca-do-morcego",
      destinationId: "morro-de-sao-paulo",
    });
    for (const category of ["attractions", "nightlife"]) {
      expect(
        resolveExploreLocationByName("Toca do Morcego", category),
      ).toMatchObject({
        category,
        placeId: "place-toca-do-morcego",
        businessId: "toca-do-morcego",
      });
    }
  });
});

describe("approved identity boundaries", () => {
  it("keeps the compiled compatibility projection identical to the authoritative migration manifest", () => {
    const manifest = JSON.parse(
      readFileSync(
        new URL(
          "../migration/legacy-commercial-place-mappings.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as Record<string, string>[];
    expect(
      manifest.every(
        (row) =>
          row.sourceSystem === "morro-v1-search-catalog" &&
          row.destinationId === "morro-de-sao-paulo",
      ),
    ).toBe(true);
    expect(Object.entries(legacyPlaceIdentityProjection)).toEqual(
      manifest.map((row) => [row.sourceKey, [row.placeId, row.businessId]]),
    );
  });
  it("preserves all 72 approved IDs and aliases without name-derived proposals", () => {
    for (const [key, [placeId, businessId]] of Object.entries(
      legacyPlaceIdentityProjection,
    )) {
      const source = morroV1SearchCatalog.find(
        (row) => legacyCommercialSourceKey(row) === key,
      )!;
      expect(source).toBeDefined();
      expect(resolveExplorePlaceIdentity(source)).toMatchObject({
        placeId,
        businessId,
      });
      expect(resolveExplorePlaceIdentity(source).aliases).toEqual(
        source.aliases,
      );
      const record = mergeExplorePlaceCatalog([]).find(
        (row) => "placeId" in row && row.placeId === placeId,
      );
      expect(record).toMatchObject({
        placeId,
        businessId,
        source: "canonical",
      });
    }
  });
  it("does not grant a same-name place, an external geocoder result or another destination a business identity", () => {
    const toca = morroV1SearchCatalog.find(
      (row) => row.name === "Toca do Morcego" && row.category === "nightlife",
    )!;
    const moved = { ...toca, latitude: toca.latitude + 0.0001 };
    expect(resolveExplorePlaceIdentity(moved)).toBe(moved);
    const geocoder = { ...toca, source: "mapbox" as const };
    expect(resolveExplorePlaceIdentity(geocoder)).toBe(geocoder);
    expect(resolveExplorePlaceIdentity(toca, "itacare")).toBe(toca);
    const otherDestination = {
      ...toca,
      source: "local" as const,
      destinationId: "itacare",
    };
    expect(resolveExplorePlaceIdentity(otherDestination)).toBe(
      otherDestination,
    );
    expect(resolveExplorePlaceIdentity(toca)).toBe(
      resolveExplorePlaceIdentity(toca),
    );
  });
  it("deduplicates the two initial Toca memberships by approved ID", () => {
    const source = morroV1SearchCatalog.filter(
      (row) => row.name === "Toca do Morcego",
    );
    const resolved = uniqueExplorePlaceIdentities(source);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ placeId: "place-toca-do-morcego" });
    expect(uniqueExplorePlaceIdentities(source)[0]).toBe(resolved[0]);
  });
  it("keeps one Toca globally and its two discovery memberships, preserving the eight beaches", () => {
    const published: ExploreSearchResult[] = [
      {
        name: "Toca publicada",
        category: "nightlife",
        latitude: -13.3767,
        longitude: -38.9172,
        source: "canonical",
        placeId: "place-toca-do-morcego",
      },
    ];
    const toca = mergeExplorePlaceCatalog(published).filter(
      (row) => "placeId" in row && row.placeId === "place-toca-do-morcego",
    );
    expect(toca).toHaveLength(1);
    expect(toca[0]).toMatchObject({
      name: "Toca publicada",
      category: "attractions",
    });
    expect(toca[0] && "aliases" in toca[0] ? toca[0].aliases : []).toContain(
      "Toca do Morcego",
    );
    for (const category of ["attractions", "nightlife"]) {
      expect(
        mergeExplorePlaceCatalog(published, morroV1SearchCatalog, category),
      ).toContainEqual(
        expect.objectContaining({
          placeId: "place-toca-do-morcego",
          name: "Toca publicada",
          category,
        }),
      );
    }
    expect(
      mergeExplorePlaceCatalog(published, morroV1SearchCatalog, "beaches"),
    ).toHaveLength(8);
  });
  it("excludes foreign and noncanonical rows before matching or appending", () => {
    const local = morroV1SearchCatalog.find(
      (row) => row.name === "Toca do Morcego" && row.category === "nightlife",
    )!;
    const row: ExploreSearchResult = {
      name: "Foreign collision",
      category: "nightlife",
      latitude: local.latitude,
      longitude: local.longitude,
      source: "canonical",
      placeId: "place-toca-do-morcego",
      destinationId: "itacare",
    };
    const result = mergeExplorePlaceCatalog(
      [
        row,
        { ...row, placeId: "foreign-only" },
        { ...row, destinationId: "morro-de-sao-paulo", source: "mapbox" },
        {
          ...row,
          destinationId: "morro-de-sao-paulo",
          source: "local",
          placeId: "local-only",
        },
        { ...row, destinationId: "morro-de-sao-paulo", placeId: "" },
      ],
      [local],
    );
    expect(result).toEqual([
      expect.objectContaining({
        name: local.name,
        placeId: "place-toca-do-morcego",
        destinationId: "morro-de-sao-paulo",
      }),
    ]);
  });
  it("retains published aliases together with the legacy name and aliases", () => {
    const local = morroV1SearchCatalog.find(
      (row) => row.name === "Toca do Morcego" && row.category === "nightlife",
    )!;
    const result = mergeExplorePlaceCatalog(
      [
        {
          name: "Toca publicada",
          category: "nightlife",
          latitude: local.latitude,
          longitude: local.longitude,
          source: "canonical",
          placeId: "place-toca-do-morcego",
          destinationId: "morro-de-sao-paulo",
          aliases: ["Sunset oficial", local.name, "Sunset oficial"],
        },
      ],
      [local],
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      aliases: [
        ...new Set([...(local.aliases ?? []), local.name, "Sunset oficial"]),
      ],
    });
  });
  it("normalizes each published source key at most once per merge", () => {
    let reads = 0;
    const published: ExploreSearchResult[] = [
      {
        get name() {
          reads++;
          return "Published beach";
        },
        category: "beaches",
        latitude: -13.38,
        longitude: -38.91,
        source: "canonical",
        placeId: "published-beach",
      },
    ];
    mergeExplorePlaceCatalog(published, morroV1SearchCatalog, "beaches");
    expect(reads).toBeLessThanOrEqual(1);
  });
  it("reconciles a unique exact published beach without conflating homonyms", () => {
    const local = morroV1SearchCatalog.find(
      (row) => row.name === "Segunda Praia",
    )!;
    const row: ExploreSearchResult = {
      name: local.name,
      category: local.category,
      latitude: local.latitude,
      longitude: local.longitude,
      source: "canonical",
      placeId: "beach",
    };
    const merge = (published: ExploreSearchResult[]) =>
      mergeExplorePlaceCatalog(published, [local], "beaches");
    expect(merge([row])).toEqual([
      expect.objectContaining({ placeId: "beach" }),
    ]);
    expect(
      merge([row, { ...row, placeId: "other", latitude: row.latitude + 0.01 }]),
    ).toHaveLength(2);
    expect(merge([row, { ...row, placeId: "ambiguous" }])).toHaveLength(3);
  });
  it("preserves homonymous published IDs and adds a new published place to its category", () => {
    const rows: ExploreSearchResult[] = ["one", "two"].map((id) => ({
      name: "Same name",
      category: "restaurants",
      latitude: -13.38,
      longitude: -38.92,
      source: "canonical",
      placeId: id,
    }));
    expect(
      mergeExplorePlaceCatalog(rows, [], "restaurants").map(
        (row) => "placeId" in row && row.placeId,
      ),
    ).toEqual(["one", "two"]);
  });
});

describe("complete published discovery snapshot", () => {
  const mapItem = (id: string) => ({
    id,
    name: id,
    category: "restaurants",
    lat: -13.38,
    lng: -38.92,
    presentation: { markerKey: "restaurants", priority: 0 },
  });
  const client = (pages: unknown[]) => {
    let index = 0;
    return createPublicPlaceMapClient(
      async () =>
        new Response(JSON.stringify(pages[index++]), {
          status: 200,
        }),
    );
  };
  it("isolates the governed snapshot and rejects cross-destination detail", async () => {
    const center = { latitude: -14.278, longitude: -39 };
    const scope = exploreScope({ id: "itacare", center, radiusMeters: 35000 });
    const calls: string[] = [];
    const api = createPublicPlaceMapClient(async (url, init) => {
      if (typeof url !== "string")
        throw new Error("Expected a string request path");
      calls.push(url);
      expect(init?.redirect).toBe("error");
      return Response.json(
        calls.length === 1
          ? {
              items: [
                {
                  ...mapItem("p1"),
                  lat: center.latitude,
                  lng: center.longitude,
                },
              ],
              nextCursor: null,
            }
          : {
              profile: {
                id: "p1",
                name: "A",
                categoryId: "restaurants",
                destinationId: "itacare",
                location: center,
              },
              actions: {
                placeId: "p1",
                destinationId: morroScope.destinationId,
                secondaryActions: [],
              },
              partial: {},
              revision: { id: "r", number: 1 },
            },
      );
    }, scope.destinationId);
    const rows = await loadExplorePublishedPlaces(api, undefined, scope);
    expect(rows).toHaveLength(1);
    expect(inScope(rows[0]!)).toBe(false);
    expect(inScope(rows[0]!, scope)).toBe(true);
    expect(
      inScope({ ...rows[0]!, destinationId: morroScope.destinationId }, scope),
    ).toBe(false);
    expect(mergeExplorePlaceCatalog(rows, undefined, undefined, scope)).toEqual(
      rows,
    );
    expect(mergeExplorePlaceCatalog([], undefined, undefined, scope)).toEqual(
      [],
    );
    await expect(api.getDetail("p1")).rejects.toThrow(
      "PUBLIC_PLACE_SCOPE_MISMATCH",
    );
    await expect(api.listMap({ ...morroScope, zoom: 13 })).rejects.toThrow(
      "PUBLIC_PLACE_SCOPE_MISMATCH",
    );
    expect(calls).toHaveLength(2);
    const url = new URL(calls[0]!, "https://example.invalid");
    expect(url.pathname).toBe("/d/itacare/api/places/v1/map");
    expect(url.searchParams.get("destinationId")).toBe("itacare");
    expect(url.searchParams.get("bbox")).toBe(scope.bbox.join(","));
    expect(calls[1]).toBe("/d/itacare/api/places/v1/p1?locale=pt-BR");
    await expect(
      loadExplorePublishedPlaces(
        client([{ items: [mapItem("m")], nextCursor: null }]),
        undefined,
        scope,
      ),
    ).rejects.toThrow("EXPLORE_ROW_OUT_OF_SCOPE");
  });
  it("loads later pages by canonical ID", async () => {
    const rows = await loadExplorePublishedPlaces(
      client([
        { items: [mapItem("place-one")], nextCursor: "next" },
        { items: [mapItem("place-two")], nextCursor: null },
      ]),
    );
    expect(rows.map((row) => row.placeId)).toEqual(["place-one", "place-two"]);
  });
  it("rejects a cursor cycle instead of installing partial data", async () => {
    await expect(
      loadExplorePublishedPlaces(
        client([
          { items: [], nextCursor: "repeat" },
          { items: [], nextCursor: "repeat" },
        ]),
      ),
    ).rejects.toThrow("CURSOR_CYCLE");
  });
  it("rejects an incomplete catalog at the page limit", async () => {
    await expect(
      loadExplorePublishedPlaces(
        client(
          Array.from({ length: 20 }, (_, i) => ({
            items: [],
            nextCursor: String(i),
          })),
        ),
      ),
    ).rejects.toThrow("PAGE_LIMIT");
  });
  it("propagates cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      loadExplorePublishedPlaces(client([]), controller.signal),
    ).rejects.toThrow();
  });
});
