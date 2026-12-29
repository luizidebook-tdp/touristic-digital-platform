import { describe, expect, it } from "vitest";

import { morroV1SearchCatalog } from "@touristic/search";

import {
  type DiscoveryOption,
  selectedDiscovery,
  filterNotice,
  resolveCategorySelection,
  scopedDiscovery,
  discoveryMatches,
  filterV1ExploreLocations,
  resolveV1ExploreAppliedResult,
  getV1ExploreSubcategoryOptions,
  sortV1ExploreNearby,
} from "./explore-locations-v1-flow.js";

function category(name: string) {
  return morroV1SearchCatalog.filter((location) => location.category === name);
}

describe("V1 assistant category subflows", () => {
  it("preserves the exact staged filter menu for beaches", () => {
    expect(
      getV1ExploreSubcategoryOptions("beaches").map(({ value, action }) => ({
        value,
        action,
      })),
    ).toEqual([
      { value: "surf", action: "filter" },
      { value: "mergulho", action: "filter" },
      { value: "por do sol", action: "filter" },
      { value: "familiar", action: "filter" },
      { value: "estrutura", action: "filter" },
      { value: "proximo", action: "nearby" },
      { value: "ver todos", action: "all" },
      { value: "voltar_menu", action: "back-menu" },
    ]);
  });

  it("keeps immersive-tour shortcuts out of the tours category filter rail", () => {
    const options = getV1ExploreSubcategoryOptions("tours");
    expect(options.map(({ value, action }) => ({ value, action }))).toEqual([
      { value: "barco", action: "filter" },
      { value: "mergulho", action: "filter" },
      { value: "aventura", action: "filter" },
      { value: "fauna", action: "filter" },
      { value: "proximo", action: "nearby" },
      { value: "ver todos", action: "all" },
      { value: "voltar_menu", action: "back-menu" },
    ]);
    expect(options.some(({ action }) => action === "tour")).toBe(false);
    expect(options.some(({ tourId }) => tourId !== undefined)).toBe(false);
  });

  it("localizes V1 filter presentation without changing command values", () => {
    const english = getV1ExploreSubcategoryOptions("restaurants", "en");
    const spanish = getV1ExploreSubcategoryOptions("beaches", "es");
    const hebrew = getV1ExploreSubcategoryOptions("hotels", "he");
    const transport = getV1ExploreSubcategoryOptions("transport", "en");

    expect(english[0]?.label).toBe("🌊 On the beach");
    expect(english.at(-3)?.label).toBe("📍 Nearby");
    expect(english.at(-1)?.label).toBe("🔙 Back to menu");
    expect(spanish[0]?.label).toBe("🏄 Con olas para surf");
    expect(hebrew[0]?.label).toBe("🌊 מול החוף");
    expect(transport[0]?.label).toBe("⛵ Speedboat / Catamaran");
    expect(english.map(({ value }) => value)).toEqual(
      getV1ExploreSubcategoryOptions("restaurants", "pt").map(
        ({ value }) => value,
      ),
    );
  });

  it("localizes the tours filters without reintroducing immersive shortcuts", () => {
    expect(getV1ExploreSubcategoryOptions("tours", "pt")[0]?.label).toBe(
      "⛵ Passeio de barco",
    );
    expect(getV1ExploreSubcategoryOptions("tours", "en")[0]?.label).toBe(
      "⛵ Boat tour",
    );
    expect(getV1ExploreSubcategoryOptions("tours", "es")[0]?.label).toBe(
      "⛵ Paseo en barco",
    );
    expect(getV1ExploreSubcategoryOptions("tours", "he")[0]?.value).toBe(
      "barco",
    );
  });

  it("filters the frozen V1 catalog with its area and tag enrichment", () => {
    const beaches = category("beaches");
    const restaurants = category("restaurants");

    const surf = filterV1ExploreLocations("beaches", "surf", beaches);
    const village = filterV1ExploreLocations(
      "restaurants",
      "na vila",
      restaurants,
    );
    const seafood = filterV1ExploreLocations(
      "restaurants",
      "frutos do mar",
      restaurants,
    );

    expect(surf.map(({ name }) => name)).toContain("Primeira Praia");
    expect(surf.length).toBeGreaterThan(0);
    expect(village.length).toBeGreaterThan(0);
    expect(village.every(({ area }) => area === "vila")).toBe(true);
    expect(seafood.length).toBeGreaterThan(0);
    expect(
      seafood.every(({ tags }) =>
        tags?.some((tag) => tag === "frutos do mar" || tag === "seafood"),
      ),
    ).toBe(true);
  });

  it("uses V1 Haversine ordering and caps nearby results at twelve", () => {
    const restaurants = category("restaurants");
    const nearby = sortV1ExploreNearby(
      restaurants,
      { latitude: -13.3776181, longitude: -38.9142193 },
      12,
    );

    expect(nearby).toHaveLength(12);
    expect(new Set(nearby.map(({ name }) => name)).size).toBe(12);
  });
});

describe("criteria emitted by the actual filter execution", () => {
  it("counts the vegetarian criterion only when the real predicate is applied", () => {
    const option = getV1ExploreSubcategoryOptions("restaurants").find(
      (option) => option.value === "vegetariano",
    )!;
    const result = resolveV1ExploreAppliedResult(
      "restaurants",
      option,
      category("restaurants"),
    );
    expect(result.locations).toEqual(
      filterV1ExploreLocations(
        "restaurants",
        "vegetariano",
        category("restaurants"),
      ),
    );
    expect(result.criteria.map((x) => x.kind)).toEqual(["category", "filter"]);
    expect(result.criteria[1]?.value).toBe("vegetariano");
    const nonmatching = category("restaurants").filter(
      (item) => !result.locations.includes(item),
    );
    const fallback = resolveV1ExploreAppliedResult(
      "restaurants",
      option,
      nonmatching,
    );
    expect(fallback.applied).toBe(false);
    expect(fallback.locations).toEqual(nonmatching);
    expect(fallback.criteria).toEqual([
      { kind: "category", value: "restaurants" },
    ]);
  });
  it("records nearby only after permitted location and actual ranking, and rejects invented criteria", () => {
    const option = getV1ExploreSubcategoryOptions("restaurants").find(
      (option) => option.action === "nearby",
    )!;
    const denied = resolveV1ExploreAppliedResult(
      "restaurants",
      option,
      category("restaurants"),
      null,
    );
    expect(denied.criteria).toHaveLength(1);
    const position = { latitude: -13.38, longitude: -38.91 };
    const ranked = resolveV1ExploreAppliedResult(
      "restaurants",
      option,
      category("restaurants"),
      position,
    );
    expect(ranked.locations).toEqual(
      sortV1ExploreNearby(category("restaurants"), position, 12),
    );
    expect(ranked.criteria.map((x) => x.kind)).toEqual(["category", "nearby"]);
    expect(() =>
      resolveV1ExploreAppliedResult(
        "restaurants",
        { action: "filter", value: "invented", label: "invented" },
        category("restaurants"),
      ),
    ).toThrow("EXPLORE_FILTER_UNKNOWN");
  });
  it("all resets fine criteria while retaining the applied category", () => {
    const option = getV1ExploreSubcategoryOptions("restaurants").find(
      (option) => option.action === "all",
    )!;
    expect(
      resolveV1ExploreAppliedResult(
        "restaurants",
        option,
        category("restaurants"),
      ).criteria,
    ).toEqual([{ kind: "category", value: "restaurants" }]);
  });
});

describe("destination-scoped restaurant filters", () => {
  it.each([
    ["pt", "Em Garapuá"],
    ["en", "In Garapuá"],
    ["es", "En Garapuá"],
  ] as const)("limits Garapuá to Morro in %s", (locale, label) => {
    const options = (id?: string) =>
      getV1ExploreSubcategoryOptions("restaurants", locale, id);
    const morro = options("morro-de-sao-paulo");
    const local = morro.find((item) => item.value === "garapua");
    if (!local) throw new Error("Missing Morro filter");
    expect(local).toEqual({
      label: "🌴 " + label,
      value: "garapua",
      action: "filter",
    });
    const generic = morro.filter((item) => item !== local);
    expect(generic.some((item) => item.value === "pizza")).toBe(true);
    for (const id of ["itacare", "ilheus", undefined]) {
      expect(options(id)).toEqual(generic);
      expect(() =>
        resolveV1ExploreAppliedResult("restaurants", local, [], null, id),
      ).toThrow("EXPLORE_FILTER_UNKNOWN");
    }
    expect(
      resolveV1ExploreAppliedResult(
        "restaurants",
        local,
        [],
        null,
        "morro-de-sao-paulo",
      ).applied,
    ).toBe(false);
  });
});

describe("governed discovery", () => {
  const owner = "itacare";
  const center = { latitude: -14.28, longitude: -38.99 };
  const place = { category: "restaurants", name: "Pizza de teste", ...center };
  const opts = (rows: readonly (typeof place)[], extra = 0) =>
    getV1ExploreSubcategoryOptions(
      "restaurants",
      "pt",
      owner,
      rows,
      Array.from({ length: extra }, () => source),
    );
  const named = { ...place, tags: ["pizza"] };
  it("requires actual metadata and distinguishes a genuine zero from absent or partial attributes", () => {
    expect(opts([place]).map((o) => o.value)).toEqual([
      "proximo",
      "ver todos",
      "voltar_menu",
    ]);
    const pizza = opts([place, named], 1).find((o) => o.value === "pizza")!;
    expect(pizza.action).toBe("filter");
    const apply = (rows: (typeof place & { tags?: string[] })[], extra = 0) =>
      resolveCategorySelection(
        "restaurants",
        "Restaurantes",
        pizza,
        rows,
        undefined,
        owner,
        "pt",
        Array.from({ length: extra }, () => source),
      );
    expect(apply([place, named], 1).locations).toEqual([named]);
    expect(apply([place, named], 1).notice).toContain("atributos");
    expect(apply([place]).locations).toEqual([]);
    expect(apply([place]).notice).toContain("atributos");
    expect(apply([{ ...named, tags: ["bar"] }]).notice).toBeUndefined();
    expect(apply([{ ...named, tags: ["bar"] }]).locations).toEqual([]);
    expect(
      getV1ExploreSubcategoryOptions("tours", "pt", owner, [], []).map(
        (o) => o.value,
      ),
    ).toEqual(["voltar_menu"]);
    expect(filterNotice("tours", "pt", owner, [], 0)).toContain(
      "Nenhum passeio",
    );
  });
  const source = {
    ...place,
    action: "source" as const,
    positionKind: "approximate-center" as const,
    destinationId: owner,
    sourceReference: "osm:way:7",
    value: "itacare:osm:way:7",
    approximate: true,
    label: "Pizza de teste · posição aproximada",
    select() {},
  };
  it.each([
    ["pt", "Surfe", "Para surf"],
    ["en", "Surfing", "Good waves for surfing"],
    ["es", "Surf", "Con olas para surf"],
    ["he", "גלישה", "עם גלים לגלישה"],
  ] as const)(
    "uses a neutral surf label for matching source points even in a mixed list (%s)",
    (locale, neutral, legacy) => {
      const beach = {
        ...place,
        category: "beaches",
        name: "A",
        tags: ["surf"],
      };
      const match = {
        ...source,
        category: "beaches",
        name: "B",
        facts: ["sport=surfing"],
      };
      const label = (
        rows: (typeof beach)[],
        extra: DiscoveryOption[],
        id = owner,
      ) =>
        getV1ExploreSubcategoryOptions("beaches", locale, id, rows, extra).find(
          (o) => o.value === "surf",
        )?.label;
      expect(label([beach], [match])).toBe("🏄 " + neutral);
      expect(label([], [match])).toBe("🏄 " + neutral);
      expect(label([beach], [])).toBe("🏄 " + legacy);
      expect(label([beach], [{ ...match, facts: [] }])).toBe("🏄 " + legacy);
      expect(
        label([beach], [{ ...match, currentGeneration: () => false }]),
      ).toBe("🏄 " + legacy);
      const morro = "morro-de-sao-paulo";
      expect(label([beach], [{ ...match, destinationId: morro }], morro)).toBe(
        "🏄 " + legacy,
      );
    },
  );
  it.each([
    ["restaurants", "pizza", "cuisine=pizza"],
    ["restaurants", "frutos do mar", "cuisine=seafood"],
    ["restaurants", "vegetariano", "diet:vegetarian=yes"],
    ["restaurants", "vegetariano", "diet:vegetarian=only"],
    ["beaches", "surf", "sport=surfing"],
    ["beaches", "mergulho", "sport=scuba_diving"],
    ["attractions", "mergulho", "sport=scuba_diving"],
    ["attractions", "historico", "historic=ruins"],
    ["shops", "roupa", "shop=clothes"],
    ["shops", "supermercado", "shop=supermarket"],
    ["nightlife", "balada", "amenity=nightclub"],
  ] as const)(
    "pairs %s/%s with only the reported %s",
    (category, value, fact) => {
      const match = { ...source, name: "Local A", category, facts: [fact] };
      const others = [
        { ...source, category, name: value },
        { ...match, facts: [fact + "x", "diet:vegetarian=no"] },
        { ...match, currentGeneration: () => false },
        { ...match, action: "editorial" as const, locale: "pt-br" },
      ];
      const available = getV1ExploreSubcategoryOptions(
        category,
        "pt",
        owner,
        [],
        [match, ...others],
      );
      const option = available.find((o) => o.value === value)!;
      expect(option.action).toBe("filter");
      expect(
        getV1ExploreSubcategoryOptions(category, "pt", owner, [], others).some(
          (o) => o.value === value,
        ),
      ).toBe(false);
      expect(
        getV1ExploreSubcategoryOptions(
          category,
          "pt",
          "ilheus",
          [],
          [match],
        ).some((o) => o.value === value),
      ).toBe(false);
      const result = resolveCategorySelection(
        category,
        "Locais",
        option,
        [],
        undefined,
        owner,
        "pt",
        [match, ...others],
      );
      expect(result.message).toContain("1 opção");
      expect(result.criteria.map((c) => c.kind)).toEqual([
        "category",
        "filter",
      ]);
      const selected = selectedDiscovery(
        [match, ...others],
        result.criteria,
        category,
        undefined,
      );
      expect(Object.isFrozen(selected)).toBe(true);
      expect(selected).toEqual([match]);
      expect(
        selectedDiscovery([match], result.criteria, "hotels", undefined),
      ).toEqual([]);
      expect(
        getV1ExploreSubcategoryOptions(
          category,
          "pt",
          "morro-de-sao-paulo",
          [],
          [match],
        ),
      ).toEqual(
        getV1ExploreSubcategoryOptions(category, "pt", "morro-de-sao-paulo"),
      );
    },
  );
  it("uses titles only, prevents cross-owner suppression and preserves order on tied coordinates", () => {
    const foreign = {
      ...source,
      action: "editorial" as const,
      destinationId: "ilheus",
      locale: "pt-br",
      value: "editorial:ilheus:pt-br:osm:way:7",
    };
    const chosen = scopedDiscovery(
      [
        foreign,
        { ...foreign, destinationId: owner, latitude: 0 },
        source,
        source,
      ],
      { destinationId: owner, bbox: [-39, -15, -38, -14] },
    );
    expect(chosen).toEqual([source]);
    expect(discoveryMatches(chosen, owner, [])).toEqual([source]);
    expect(
      discoveryMatches(chosen, owner, [
        { kind: "search", value: "aproximada" },
      ]),
    ).toEqual([]);
    expect(
      discoveryMatches(chosen, owner, [{ kind: "search", value: "PÍZZA" }]),
    ).toEqual([source]);
    const nearby = opts([place]).find((o) => o.action === "nearby")!;
    const rank = resolveCategorySelection(
      "restaurants",
      "Restaurantes",
      nearby,
      [place],
      center,
      owner,
      "pt",
      chosen,
    );
    expect(rank.ranked).toEqual([place, source]);
    expect(rank.ranked?.[1]).toMatchObject({ approximate: true });
    expect(
      resolveCategorySelection(
        "restaurants",
        "Restaurantes",
        nearby,
        [place],
        { ...center, latitude: NaN },
        owner,
        "pt",
        chosen,
      ).criteria.map((c) => c.kind),
    ).toEqual(["category"]);
  });
});
