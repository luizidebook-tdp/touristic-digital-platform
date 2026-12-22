import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  readDetailContract,
  readCatalogIdentityContract,
  assertUnpublishedBeachActions,
  assertUnavailableCanonicalPlaceActions,
  installUnpublishedCatalogFixture,
  publishedTocaPhotoFixture,
  installPublishedTocaPhotoFixture,
  expectedCatalogMembers,
  assertCatalogMember,
  assertCatalogMarker,
  assertMembers,
  assertDetailState,
  assertCamera,
  verifyDetailSelection,
} from "./explore-detail-browser-proof.mjs";

const single = "[location], category, true, false, datasetCriteria";
const retained =
  "visibleLocations.length ? visibleLocations : [location], visibleLocations.length ? datasetCategory : category, false, visibleLocations.length > 0, datasetCriteria";
const source = (args) =>
  `const selectLocation=async(location)=>{if(!refreshingLocale){await renderLocationsOnMap(${args});}};`;
const key = (name) => JSON.stringify(["beaches", name]);
const camera = { lng: -38.91, lat: -13.38, zoom: 13.5, pitch: 0, bearing: 0 };
const origin = (mode) => ({
  category: "beaches",
  name: "A",
  place: "A",
  expected: [key("A"), key("B")],
  contract: { mode, identityMode: "LEGACY_CATALOG" },
  membership: ["A", "B"].map((name) => ({
    name,
    category: "beaches",
    source: "catalog",
    canonicalId: null,
  })),
  camera,
});
const marker = (name, selected = false) => ({
  id: name,
  name,
  category: "beaches",
  clustered: false,
  selected,
  current: selected ? "location" : null,
});
const state = (mode) => ({
  category: "beaches",
  place: "A",
  stage: "detail",
  ready: true,
  moving: false,
  physical: mode === "LEGACY_SINGLE" ? 1 : 2,
  members: mode === "LEGACY_SINGLE" ? 1 : 2,
  semantic: mode === "LEGACY_SINGLE" ? 1 : 2,
  markers:
    mode === "LEGACY_SINGLE" ? [marker("A")] : [marker("A", true), marker("B")],
  camera,
});

test("binds the three explicit producer call contracts through parsed code", () => {
  assert.equal(readDetailContract(source(single)).mode, "LEGACY_SINGLE");
  assert.equal(readDetailContract(source(retained)).mode, "RETAINED_FILTER");
  assert.equal(
    readDetailContract(source(retained + ", Boolean(canonicalPlaceId)")).mode,
    "RETAINED_FILTER",
  );
  assert.match(
    readDetailContract(source(single)).sourceSha256,
    /^[a-f0-9]{64}$/,
  );
});
test("reads the actual repository producer without a fixture opt-in", () => {
  assert.ok(
    ["LEGACY_SINGLE", "RETAINED_FILTER"].includes(
      readDetailContract(
        readFileSync(
          "apps/morro-digital-platform/src/map/explore-locations-control.ts",
          "utf8",
        ),
      ).mode,
    ),
  );
});
for (const [label, text] of [
  ["missing", "const text='selectLocation renderLocationsOnMap';"],
  [
    "string lookalike",
    `const selectLocation=async()=>{const text=${JSON.stringify(`renderLocationsOnMap(${retained})`)};}`,
  ],
  ["duplicated producer", source(single) + `{${source(retained)}}`],
  [
    "duplicated call",
    source(single).replace(";}", `;await renderLocationsOnMap(${single});}`),
  ],
  ["unknown replacement", source(single.replace("[location]", "[]"))],
  ["unknown focus flag", source(retained.replace(", false,", ", true,"))],
  ["unknown sixth argument", source(retained + ", true")],
  ["wrong canonical identity", source(retained + ", Boolean(otherId)")],
  [
    "unexpected seventh argument",
    source(retained + ", Boolean(canonicalPlaceId), false"),
  ],
  ["missing criteria", source(retained.replace(", datasetCriteria", ""))],
  [
    "different dataset",
    source(retained.replace("? visibleLocations", "? otherLocations")),
  ],
  [
    "unknown method",
    source(single).replace("renderLocationsOnMap", "map.renderLocationsOnMap"),
  ],
  ["malformed source", "const selectLocation = ("],
])
  test("rejects producer ambiguity: " + label, () =>
    assert.throws(() => readDetailContract(text)),
  );

for (const mode of ["LEGACY_SINGLE", "RETAINED_FILTER"]) {
  test("validates the explicit " + mode + " dataset", () => {
    assert.equal(
      assertDetailState(state(mode), origin(mode)).length,
      mode === "LEGACY_SINGLE" ? 1 : 2,
    );
  });
  for (const [field, value] of [
    ["stage", "places"],
    ["category", "hotels"],
    ["place", "wrong place"],
    ["ready", false],
    ["physical", 999],
    ["members", 999],
    ["semantic", 999],
  ]) {
    test(mode + " rejects changed " + field, () =>
      assert.throws(() =>
        assertDetailState({ ...state(mode), [field]: value }, origin(mode)),
      ),
    );
  }
  test(mode + " rejects a missing marker identity", () => {
    const s = state(mode);
    s.markers[0].id = "";
    assert.throws(() => assertDetailState(s, origin(mode)));
  });
  test(mode + " never silently accepts an unknown policy", () =>
    assert.throws(() => assertDetailState(state(mode), origin("UNKNOWN"))),
  );
}
test("retained mode rejects the old destructive single-member result", () =>
  assert.throws(() =>
    assertDetailState(state("LEGACY_SINGLE"), origin("RETAINED_FILTER")),
  ));
test("legacy mode does not accidentally certify the new dataset", () =>
  assert.throws(() =>
    assertDetailState(state("RETAINED_FILTER"), origin("LEGACY_SINGLE")),
  ));
test("same-count membership substitution cannot pass", () =>
  assert.throws(() =>
    assertMembers(
      [key("A"), key("other place")],
      origin("RETAINED_FILTER").expected,
    ),
  ));
test("duplicates and missing members cannot pass", () => {
  assert.throws(() =>
    assertMembers([key("A"), key("A")], origin("RETAINED_FILTER").expected),
  );
  assert.throws(() =>
    assertMembers([key("A")], origin("RETAINED_FILTER").expected),
  );
});
test("multiple selected markers cannot pass", () => {
  const s = state("RETAINED_FILTER");
  s.markers[1] = marker("B", true);
  assert.throws(() => assertDetailState(s, origin("RETAINED_FILTER")));
});
test("camera comparison covers center, zoom, pitch and bearing", () => {
  assertCamera(camera, camera);
  for (const field of Object.keys(camera)) {
    assert.throws(() =>
      assertCamera({ ...camera, [field]: camera[field] + 0.01 }, camera),
    );
    assert.throws(() => assertCamera({ ...camera, [field]: NaN }, camera));
  }
});

// These boundary fixtures test the proof's rejection behavior, not product/browser acceptance.
function pageBoundary(s, clusterMembers = []) {
  return {
    evaluate: async () => structuredClone(s),
    waitForTimeout: async () => {},
    locator: () => ({
      waitFor: async () => {},
      evaluate: async () => {},
      evaluateAll: async () => structuredClone(clusterMembers),
      click: async () => {},
    }),
  };
}
for (const mode of ["LEGACY_SINGLE", "RETAINED_FILTER"]) {
  test(
    "proof boundary accepts valid " + mode + " and its negative canaries",
    async () => {
      assert.equal(
        (await verifyDetailSelection(pageBoundary(state(mode)), origin(mode)))
          .members,
        mode === "LEGACY_SINGLE" ? 1 : 2,
      );
    },
  );
}
test("a wrong selected group fails despite correct dataset identities/counts", async () => {
  const s = state("RETAINED_FILTER");
  s.markers = [marker("A"), marker("B", true)];
  await assert.rejects(
    verifyDetailSelection(pageBoundary(s), origin("RETAINED_FILTER")),
    /DETAIL_WRONG_GROUP_SELECTED/,
  );
});
test("proof traverses the actual cluster member interface", async () => {
  const s = state("RETAINED_FILTER");
  s.markers = [{ ...marker("A", true), clustered: true, count: 2 }];
  s.physical = 1;
  const members = [
    { name: "A", category: "beaches", source: "catalog" },
    { name: "B", category: "beaches", source: "catalog" },
  ];
  assert.equal(
    (
      await verifyDetailSelection(
        pageBoundary(s, members),
        origin("RETAINED_FILTER"),
      )
    ).members,
    2,
  );
  await assert.rejects(
    verifyDetailSelection(
      pageBoundary(
        s,
        members.map((m) => ({ ...m, source: "canonical" })),
      ),
      origin("RETAINED_FILTER"),
    ),
    /DETAIL_CLUSTER_SOURCE_CHANGED/,
  );
  await assert.rejects(
    verifyDetailSelection(
      pageBoundary(s, members.slice(1)),
      origin("RETAINED_FILTER"),
    ),
    /DETAIL_CLUSTER_COUNT_CHANGED/,
  );
  await assert.rejects(
    verifyDetailSelection(
      pageBoundary(s, [{ ...members[0], name: "X" }, members[1]]),
      origin("RETAINED_FILTER"),
    ),
    /DETAIL_WRONG_GROUP_SELECTED/,
  );
});

// The following relevant producer statements were recovered from the exact
// GitHub controller blobs 215f22d... (main) and d9dfa084... (candidate).
// These are focused AST fixtures, not the full controller or runtime evidence.
const legacyProducer = `
export function getExploreLocationsForCategory(category: string): readonly MorroV1SearchCatalogItem[] {
  return morroV1SearchCatalog.filter((location) => location.category === category);
}
function renderFilters(): void {
  if (!activeCategory) return;
  const allLocations = getExploreLocationsForCategory(activeCategory.value);
  void renderLocationsOnMap(allLocations, activeCategory.value);
}
const execute = async (command: ExploreLocationsCommand): Promise<boolean> => {
  if (command.type === "show_all_locations") {
    return renderMapOnlyLocations(morroV1SearchCatalog);
  }
};`;
const canonicalProducer = `
import { loadExplorePublishedPlaces, mergeExplorePlaceCatalog, resolveExplorePlaceIdentity, uniqueExplorePlaceIdentities } from "./explore-canonical-identity.js";
const runtimeLocations = (category?: string): readonly ExploreMapLocation[] =>
  mergeExplorePlaceCatalog(publishedLocations, morroV1SearchCatalog, category);
function renderFilters(): void {
  if (!activeCategory) return;
  const allLocations = runtimeLocations(activeCategory.value);
  void renderLocationsOnMap(allLocations, activeCategory.value);
}
const execute = async (command: ExploreLocationsCommand): Promise<boolean> => {
  if (command.type === "show_all_locations") {
    return renderMapOnlyLocations(runtimeLocations());
  }
};`;

const initialScope =
  "let scope: Scope | undefined = legacyPage(document) ? morroScope : undefined;";
const contextualProducer = canonicalProducer
  .replace("import {", "import { morroScope, exploreScope, type Scope,")
  .replace(
    `const runtimeLocations = (category?: string): readonly ExploreMapLocation[] =>
  mergeExplorePlaceCatalog(publishedLocations, morroV1SearchCatalog, category);`,
    `  let scope: Scope | undefined = legacyPage(document) ? morroScope : undefined;
  const runtimeLocations = (
    category?: string,
  ): readonly ExploreMapLocation[] =>
    scope
      ? mergeExplorePlaceCatalog(publishedLocations, undefined, category, scope)
      : [];
  const api = {
    setPlaceDestination(d: Parameters<typeof exploreScope>[0]) {
      const next = exploreScope(d);
      const expected = document.documentElement.dataset.destinationId;
      if (
        (expected && expected !== next.destinationId) ||
        (scope && scope !== next)
      )
        throw new Error("EXPLORE_SCOPE_CHANGED");
      scope = next;
    },
  };`,
  );
test("contextual producer requires a local destination and fails closed", () =>
  assert.equal(
    readCatalogIdentityContract(contextualProducer),
    "CANONICAL_CATALOG",
  ));
for (const [label, from, to] of [
  [
    "reassigned before producer",
    initialScope,
    initialScope + "\nscope = morroScope;",
  ],
  ["wrong setter", "scope = next;", "scope = morroScope;"],
  ["missing import", "morroScope, ", ""],
  ["aliased import", "morroScope, ", "other as morroScope, "],
  ["missing binding", initialScope, ""],
  ["implicit Morro", ": undefined;", ": morroScope;"],
  ["foreign guard", "scope\n      ?", "other\n      ?"],
  ["missing scope", "category, scope)", "category)"],
  ["wrong scope", "category, scope)", "category, morroScope)"],
  ["local fallback", ": []", ": morroV1SearchCatalog"],
  ["shadowed scope", "category?: string", "scope?: string"],
  ["unknown producer", "mergeExplorePlaceCatalog(", "other("],
]) {
  test("reject contextual " + label, () => {
    const changed = contextualProducer.replace(from, to);
    assert.notEqual(changed, contextualProducer);
    assert.throws(() => readCatalogIdentityContract(changed), /CATALOG_/u);
  });
}

test("legacy producer is recognized from executable AST", () =>
  assert.equal(readCatalogIdentityContract(legacyProducer), "LEGACY_CATALOG"));
test("canonical producer is recognized from executable AST", () =>
  assert.equal(
    readCatalogIdentityContract(canonicalProducer),
    "CANONICAL_CATALOG",
  ));
test("comments cannot opt into a different mode", () =>
  assert.equal(
    readCatalogIdentityContract(
      legacyProducer +
        "\n/* mergeExplorePlaceCatalog(publishedLocations,morroV1SearchCatalog,category) */",
    ),
    "LEGACY_CATALOG",
  ));
test("runtime disabled flag does not alter canonical identity mode", () =>
  assert.equal(
    readCatalogIdentityContract(
      canonicalProducer +
        '\nconst config={VITE_PLACE_PLATFORM_AVAILABLE:"false"};',
    ),
    "CANONICAL_CATALOG",
  ));
for (const [label, source] of [
  [
    "wrong command literal",
    canonicalProducer.replace("show_all_locations", "show_all_ locations"),
  ],
  [
    "mixed global",
    canonicalProducer.replace(
      "renderMapOnlyLocations(runtimeLocations())",
      "renderMapOnlyLocations(morroV1SearchCatalog)",
    ),
  ],
  [
    "mixed filter",
    canonicalProducer.replace(
      "runtimeLocations(activeCategory.value)",
      "getExploreLocationsForCategory(activeCategory.value)",
    ),
  ],
  [
    "wrong imported module",
    canonicalProducer.replace("./explore-canonical-identity.js", "./other.js"),
  ],
  [
    "alias import",
    canonicalProducer.replace(
      "mergeExplorePlaceCatalog,",
      "other as mergeExplorePlaceCatalog,",
    ),
  ],
  ["type-only import", canonicalProducer.replace("import {", "import type {")],
  [
    "wrong publication snapshot",
    canonicalProducer.replace(
      "mergeExplorePlaceCatalog(publishedLocations,",
      "mergeExplorePlaceCatalog([],",
    ),
  ],
  [
    "different catalog",
    canonicalProducer.replace(
      "mergeExplorePlaceCatalog(publishedLocations, morroV1SearchCatalog",
      "mergeExplorePlaceCatalog(publishedLocations, otherCatalog",
    ),
  ],
  [
    "duplicate producer",
    canonicalProducer + "\nconst runtimeLocations=()=>[];",
  ],
  [
    "missing producer",
    canonicalProducer.replace("const runtimeLocations =", "const unrelated ="),
  ],
  ["nonoperative string", JSON.stringify(canonicalProducer)],
  [
    "changed filter render",
    canonicalProducer.replace(
      "renderLocationsOnMap(allLocations,",
      "renderLocationsOnMap([],",
    ),
  ],
  [
    "modified legacy filter",
    legacyProducer.replace("location.category === category", "true"),
  ],
  ["ambiguous legacy+canonical", legacyProducer + "\n" + canonicalProducer],
  ["malformed code", canonicalProducer + "\nconst = "],
])
  test("reject " + label, () =>
    assert.throws(() => readCatalogIdentityContract(source)),
  );

const toca = {
  name: "Toca do Morcego",
  latitude: -13.3766787,
  longitude: -38.9172057,
  tags: ["foo"],
};
const cafe = {
  name: "Café das Artes",
  latitude: -13.38,
  longitude: -38.91,
  tags: ["bar"],
};
const beach = {
  name: "Primeira Praia",
  latitude: -13.3776181,
  longitude: -38.9142193,
  tags: ["surf"],
};
const identityCatalog = [
  { ...beach, category: "beaches" },
  { ...cafe, category: "restaurants" },
  { ...toca, category: "attractions" },
  { ...toca, category: "nightlife" },
];
const maps = [
  {
    sourceSystem: "morro-v1-search-catalog",
    sourceKey: "nightlife:toca-do-morcego:-13.3766787:-38.9172057",
    legacyName: toca.name,
    legacyCategory: "nightlife",
    destinationId: "morro-de-sao-paulo",
    placeId: "place-toca-do-morcego",
  },
  {
    sourceSystem: "morro-v1-search-catalog",
    sourceKey: "restaurants:cafe-das-artes:-13.3800000:-38.9100000",
    legacyName: cafe.name,
    legacyCategory: "restaurants",
    destinationId: "morro-de-sao-paulo",
    placeId: "place-cafe-das-artes",
  },
];
const expected = expectedCatalogMembers(
  identityCatalog,
  maps,
  "CANONICAL_CATALOG",
);
test("legacy retains all category memberships", () =>
  assert.equal(
    expectedCatalogMembers(identityCatalog, maps, "LEGACY_CATALOG").length,
    4,
  ));
test("canonical deduplicates global Toca only", () => {
  assert.equal(expected.length, 3);
  assert.equal(expected.filter((x) => x.canonicalId).length, 2);
  assert.equal(
    expected.find((x) => x.canonicalId === "place-toca-do-morcego").category,
    "attractions",
  );
});
test("scoped nightlife membership preserved", () =>
  assert.deepEqual(
    expectedCatalogMembers(identityCatalog, maps, "CANONICAL_CATALOG", {
      category: "nightlife",
    }),
    [
      {
        category: "nightlife",
        name: toca.name,
        source: "canonical",
        canonicalId: "place-toca-do-morcego",
      },
    ],
  ));
test("scoped attractions membership preserved", () =>
  assert.equal(
    expectedCatalogMembers(identityCatalog, maps, "CANONICAL_CATALOG", {
      category: "attractions",
    })[0].canonicalId,
    "place-toca-do-morcego",
  ));
test("unmapped beach remains catalog", () =>
  assert.deepEqual(expected[0], {
    category: "beaches",
    name: "Primeira Praia",
    source: "catalog",
    canonicalId: null,
  }));
test("exact same-name different coordinates not mapped", () =>
  assert.equal(
    expectedCatalogMembers(
      [{ ...toca, category: "nightlife", latitude: -13.39 }],
      maps,
      "CANONICAL_CATALOG",
    )[0].source,
    "catalog",
  ));
test("same-name wrong destination not mapped", () =>
  assert.equal(
    expectedCatalogMembers(
      [{ ...toca, category: "nightlife" }],
      maps.map((x) => ({ ...x, destinationId: "itacare" })),
      "CANONICAL_CATALOG",
    )[0].source,
    "catalog",
  ));
test("ambiguous migration fails closed", () =>
  assert.throws(
    () =>
      expectedCatalogMembers(
        identityCatalog,
        [...maps, maps[0]],
        "CANONICAL_CATALOG",
      ),
    /AMBIGUOUS/,
  ));
test("unknown identity mode fails closed", () =>
  assert.throws(() =>
    expectedCatalogMembers(identityCatalog, maps, "unknown"),
  ));
test("filter tags are independent expectations", () =>
  assert.equal(
    expectedCatalogMembers(identityCatalog, maps, "CANONICAL_CATALOG", {
      category: "beaches",
      filterTags: ["surf"],
    }).length,
    1,
  ));
test("unexpected duplicate fails closed", () =>
  assert.throws(
    () =>
      expectedCatalogMembers(
        [...identityCatalog, identityCatalog[1]],
        maps,
        "CANONICAL_CATALOG",
      ),
    /DUPLICATE/,
  ));
test("valid DOM membership matches", () =>
  expected.forEach((x) =>
    assert.doesNotThrow(() => assertCatalogMember(x, expected)),
  ));
for (const [label, change] of [
  ["wrong id", { canonicalId: "place-invented" }],
  ["wrong source", { source: "catalog" }],
  ["missing id", { canonicalId: null }],
  ["wrong name", { name: "another" }],
  ["wrong category", { category: "beaches" }],
])
  test("reject " + label, () =>
    assert.throws(() =>
      assertCatalogMember({ ...expected[1], ...change }, expected),
    ),
  );

test("reads identity mode from the actual repository producer", () => {
  assert.ok(
    ["LEGACY_CATALOG", "CANONICAL_CATALOG"].includes(
      readCatalogIdentityContract(),
    ),
  );
});

function canonicalOrigin() {
  const result = origin("RETAINED_FILTER");
  result.contract.identityMode = "CANONICAL_CATALOG";
  result.membership[0] = {
    ...result.membership[0],
    source: "canonical",
    canonicalId: "place-a",
  };
  return result;
}

test("canonical physical marker validates exact ID and source", async () => {
  const s = state("RETAINED_FILTER");
  s.markers[0] = {
    ...s.markers[0],
    id: "explore:beaches:canonical:place-a",
    canonicalId: "place-a",
  };
  const proof = await verifyDetailSelection(pageBoundary(s), canonicalOrigin());
  assert.equal(proof.selectedCanonicalId, "place-a");
  assert.equal(proof.publicationProof, "NOT_EVALUATED_BY_MEMBERSHIP_PROOF");
  await assert.rejects(
    verifyDetailSelection(
      pageBoundary({
        ...s,
        markers: [
          { ...s.markers[0], canonicalId: "place-wrong" },
          s.markers[1],
        ],
      }),
      canonicalOrigin(),
    ),
    /DETAIL_CANONICAL_MARKER_ID_CHANGED/,
  );
  await assert.rejects(
    verifyDetailSelection(
      pageBoundary({
        ...s,
        markers: [{ ...s.markers[0], canonicalId: null }, s.markers[1]],
      }),
      canonicalOrigin(),
    ),
    /DETAIL_CANONICAL_MARKER_ID_CHANGED/,
  );
});

test("canonical cluster uses independent exact membership and provenance", async () => {
  const s = state("RETAINED_FILTER");
  s.markers = [{ ...marker("A", true), clustered: true, count: 2 }];
  s.physical = 1;
  const o = canonicalOrigin();
  assert.equal(
    (await verifyDetailSelection(pageBoundary(s, o.membership), o)).members,
    2,
  );
  const wrongId = [
    { ...o.membership[0], canonicalId: "place-wrong" },
    o.membership[1],
  ];
  await assert.rejects(
    verifyDetailSelection(pageBoundary(s, wrongId), o),
    /DETAIL_CANONICAL_ID_CHANGED/,
  );
  const wrongSource = [
    { ...o.membership[0], source: "catalog" },
    o.membership[1],
  ];
  await assert.rejects(
    verifyDetailSelection(pageBoundary(s, wrongSource), o),
    /DETAIL_CLUSTER_SOURCE_CHANGED/,
  );
  await assert.rejects(
    verifyDetailSelection(pageBoundary(s, o.membership), {
      ...o,
      membership: undefined,
    }),
    /DETAIL_EXPECTED_PROVENANCE_MISSING/,
  );
});

test("catalog marker cannot masquerade as canonical without a DOM identity", () => {
  const row = {
    ...marker("A"),
    id: "explore:beaches:canonical:place-invented",
  };
  assert.throws(
    () => assertCatalogMarker(row, origin("RETAINED_FILTER").membership),
    /DETAIL_CANONICAL_MARKER_ID_CHANGED/,
  );
});

const safeBeachActions = [
  "saiba mais",
  "como chegar",
  "adicionar aos favoritos",
  "__back_to_places__",
];
for (const mode of ["LEGACY_CATALOG", "CANONICAL_CATALOG"]) {
  const actions =
    mode === "LEGACY_CATALOG"
      ? [...safeBeachActions, "ver fotos"]
      : safeBeachActions;
  test("unpublished beach requires exact actions for " + mode, () => {
    assert.doesNotThrow(() => assertUnpublishedBeachActions(actions, mode));
    assert.doesNotThrow(() =>
      assertUnpublishedBeachActions([...actions].reverse(), mode),
    );
  });
  for (const [label, wrong] of [
    ["missing directions", actions.filter((value) => value !== "como chegar")],
    ["duplicate action", [...actions, actions[0]]],
    ["inferred commerce", [...actions, "comprar ingressos"]],
    ["inferred WhatsApp", [...actions, "whatsapp"]],
    [
      "missing structural back",
      actions.filter((value) => value !== "__back_to_places__"),
    ],
    [
      "wrong publication mode",
      mode === "LEGACY_CATALOG"
        ? safeBeachActions
        : [...safeBeachActions, "ver fotos"],
    ],
  ])
    test(mode + " rejects " + label, () =>
      assert.throws(() => assertUnpublishedBeachActions(wrong, mode)),
    );
}
test("unknown identity mode cannot opt into a photo fallback", () => {
  assert.throws(
    () => assertUnpublishedBeachActions(safeBeachActions, "UNKNOWN"),
    /MODE_UNKNOWN/,
  );
});

test("unpublished canonical rail accepts only return, never inferred or duplicate actions", () => {
  assert.doesNotThrow(() =>
    assertUnavailableCanonicalPlaceActions(["__back_to_places__"]),
  );
  for (const observed of [
    [],
    ["__back_to_places__", "como chegar"],
    ["ver fotos", "__back_to_places__"],
    ["commerce:offer:fixture", "__back_to_places__"],
    ["__back_to_places__", "__back_to_places__"],
  ]) {
    assert.throws(
      () => assertUnavailableCanonicalPlaceActions(observed),
      /UNPUBLISHED_CANONICAL_ACTIONS_CHANGED/,
    );
  }
});

test("unpublished fixture requires actual exact-id detail requests", async () => {
  const handlers = new Map();
  const fixture = await installUnpublishedCatalogFixture(
    {
      route: async (pattern, handler) => handlers.set(pattern, handler),
    },
    ["place-toca-do-morcego", "place-morena-bela"],
  );
  assert.throws(
    () => fixture.assertRead("place-toca-do-morcego"),
    /UNPUBLISHED_DETAIL_NOT_REQUESTED/,
  );
  const response = await handlers.get(
    "**/api/places/v1/place-toca-do-morcego?*",
  )({ fulfill: async (value) => value });
  assert.equal(response.status, 404);
  fixture.assertRead("place-toca-do-morcego");
  assert.throws(
    () => fixture.assertRead("place-morena-bela"),
    /UNPUBLISHED_DETAIL_NOT_REQUESTED/,
  );
  const map = await handlers.get("**/api/places/v1/map?*")({
    fulfill: async (value) => value,
  });
  assert.deepEqual(JSON.parse(map.body), { items: [], nextCursor: null });
  await assert.rejects(
    () =>
      installUnpublishedCatalogFixture({ route: async () => {} }, [
        "foreign/id",
      ]),
    /UNPUBLISHED_FIXTURE_IDS_INVALID/,
  );
});

test("published Toca fixture uses only approved media and a discriminating cover order", () => {
  const { item, detail, imagePaths } = publishedTocaPhotoFixture();
  assert.equal(item.id, "place-toca-do-morcego");
  assert.equal(detail.actions.businessId, "toca-do-morcego");
  assert.equal(detail.profile.destinationId, "morro-de-sao-paulo");
  assert.equal(detail.media.placeId, item.id);
  assert.deepEqual(
    imagePaths,
    [2, 1, 3].map((index) => `/images/fotos/toca_do_morcego${index}.jpg`),
  );
  assert.deepEqual(
    detail.media.gallery.map((image) => image.providerReference),
    imagePaths,
  );
  assert.equal(detail.media.coverImage.providerReference, imagePaths[0]);
  assert.equal(detail.commerce, null);
  assert.equal(detail.actions.primaryAction, null);
  assert.deepEqual(
    detail.actions.secondaryActions.map((action) => action.value),
    [
      "place-action:directions:place-toca-do-morcego",
      "place-action:photos:place-toca-do-morcego",
    ],
  );
});
test("published Toca browser fixture is destination-scoped and counts exact detail reads", async () => {
  const handlers = new Map();
  const fixture = await installPublishedTocaPhotoFixture({
    route: async (pattern, handler) => handlers.set(pattern, handler),
  });
  const map = handlers.get("**/api/places/v1/map?*");
  const route = (query) => ({
    request: () => ({
      url: () => "http://localhost/api/places/v1/map?" + query,
    }),
    fulfill: async (value) => value,
  });
  for (const query of [
    "destinationId=itacare",
    "destinationId=morro-de-sao-paulo&category=beaches",
    "destinationId=morro-de-sao-paulo&cursor=unexpected",
  ]) {
    assert.deepEqual(JSON.parse((await map(route(query))).body).items, []);
  }
  assert.equal(
    JSON.parse(
      (await map(route("destinationId=morro-de-sao-paulo&category=nightlife")))
        .body,
    ).items[0].id,
    "place-toca-do-morcego",
  );
  assert.throws(
    () => fixture.assertReadAfter(0),
    /PUBLISHED_TOCA_DETAIL_NOT_REQUESTED/,
  );
  const before = fixture.readCount();
  const result = await handlers.get("**/api/places/v1/place-toca-do-morcego?*")(
    { fulfill: async (value) => value },
  );
  assert.equal(result.status, 200);
  fixture.assertReadAfter(before);
  assert.throws(
    () => fixture.assertReadAfter(fixture.readCount()),
    /PUBLISHED_TOCA_DETAIL_NOT_REQUESTED/,
  );
});

test("typed unavailable photo proof waits for fresh successful input processing", () => {
  const workflow = readFileSync(
    ".github/workflows/assistant-input-menu-flow-v1-parity.yml",
    "utf8",
  );
  const variants = new Set([
    workflow,
    workflow.replace(
      "await page.waitForFunction(before => {",
      "await waitForCspCondition(page, before => {",
    ),
    workflow.replace(
      "await waitForCspCondition(page, before => {",
      "await page.waitForFunction(before => {",
    ),
  ]);
  for (const source of variants) {
    const match = source.match(
      /await (?:page\.waitForFunction\(|waitForCspCondition\(page, )(before => \{[\s\S]*?\}), beforePhotoStates,/u,
    );
    assert.ok(match, "TYPED_PHOTO_COMPLETION_PREDICATE_MISSING");
    for (const [states, before, expected] of [
      [["loading", "success"], 0, true],
      [["loading", "success"], 2, false],
      [["loading", "success", "loading"], 2, false],
      [["loading", "success", "loading", "success"], 2, true],
      [["loading", "error"], 0, false],
      [["success"], 0, false],
    ]) {
      const complete = runInNewContext(match[1], {
        __typedInputStates: states,
      });
      assert.equal(complete(before), expected);
    }
  }
  assert.ok(
    workflow.includes("Não encontrei fotos disponíveis de Primeira Praia."),
  );
  assert.ok(
    workflow.includes(
      "Unavailable contextual photo command exposed legacy media",
    ),
  );
});
