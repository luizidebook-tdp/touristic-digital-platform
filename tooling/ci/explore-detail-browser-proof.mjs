import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";

const controller =
  "apps/morro-digital-platform/src/map/explore-locations-control.ts";
const selector = '.morro-explore-marker[data-morro-explore-marker="true"]';
const key = ({ category, name }) => JSON.stringify([category, name]);
const sorted = (keys) => [...keys].sort();

// Select the expectation from the actual producer, never the observed count.
// Unknown call contracts fail closed; comments and string lookalikes cannot opt in.
export function readDetailContract(source = readFileSync(controller, "utf8")) {
  const file = ts.createSourceFile(
    controller,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  assert.equal(file.parseDiagnostics.length, 0, "DETAIL_SOURCE_PARSE_FAILED");
  const functions = [];
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(file) === "selectLocation"
    )
      functions.push(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.equal(functions.length, 1, "DETAIL_PRODUCER_AMBIGUOUS");
  assert.ok(ts.isArrowFunction(functions[0]), "DETAIL_PRODUCER_UNKNOWN");
  const calls = [];
  const find = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "renderLocationsOnMap"
    )
      calls.push(node);
    ts.forEachChild(node, find);
  };
  find(functions[0].body);
  assert.equal(calls.length, 1, "DETAIL_MAP_CALL_AMBIGUOUS");
  const printer = ts.createPrinter({ removeComments: true });
  const signature = calls[0].arguments
    .map((argument) =>
      printer
        .printNode(ts.EmitHint.Expression, argument, file)
        .replace(/\s+/gu, ""),
    )
    .join(",");
  const modes = new Map([
    ["[location],category,true,false,datasetCriteria", "LEGACY_SINGLE"],
    [
      "visibleLocations.length?visibleLocations:[location],visibleLocations.length?datasetCategory:category,false,visibleLocations.length>0,datasetCriteria",
      "RETAINED_FILTER",
    ],
    [
      "visibleLocations.length?visibleLocations:[location],visibleLocations.length?datasetCategory:category,false,visibleLocations.length>0,datasetCriteria,Boolean(canonicalPlaceId)",
      "RETAINED_FILTER",
    ],
  ]);
  assert.ok(modes.has(signature), "DETAIL_MAP_CALL_UNKNOWN");
  return Object.freeze({
    mode: modes.get(signature),
    sourceSha256: createHash("sha256").update(source).digest("hex"),
  });
}

// Determine identity mode from the actual catalog producers, not runtime flags,
// observed counts, comments, or the retained-detail call signature.
export function readCatalogIdentityContract(
  source = readFileSync(controller, "utf8"),
) {
  const file = ts.createSourceFile(
    controller,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  assert.equal(file.parseDiagnostics.length, 0, "CATALOG_SOURCE_PARSE_FAILED");
  const nodes = [];
  const walk = (node) => {
    nodes.push(node);
    ts.forEachChild(node, walk);
  };
  walk(file);
  const printer = ts.createPrinter({ removeComments: true });
  const compact = (node) =>
    printer.printNode(ts.EmitHint.Unspecified, node, file).replace(/\s+/gu, "");
  const only = (matches, error) => {
    assert.equal(matches.length, 1, error);
    return matches[0];
  };
  const filters = only(
    nodes.filter(
      (n) => ts.isFunctionDeclaration(n) && n.name?.text === "renderFilters",
    ),
    "CATALOG_FILTER_PRODUCER_AMBIGUOUS",
  );
  const execute = only(
    nodes.filter(
      (n) =>
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.name.text === "execute",
    ),
    "CATALOG_COMMAND_PRODUCER_AMBIGUOUS",
  );
  assert.ok(
    filters.body &&
      execute.initializer &&
      ts.isArrowFunction(execute.initializer) &&
      ts.isBlock(execute.initializer.body),
    "CATALOG_PRODUCER_UNKNOWN",
  );
  const filterInput = only(
    filters.body.statements
      .flatMap((n) =>
        ts.isVariableStatement(n) ? [...n.declarationList.declarations] : [],
      )
      .filter((n) => ts.isIdentifier(n.name) && n.name.text === "allLocations"),
    "CATALOG_FILTER_INPUT_AMBIGUOUS",
  );
  assert.ok(filterInput.initializer, "CATALOG_FILTER_INPUT_MISSING");
  const isGlobalCommand = (node) => {
    if (!ts.isIfStatement(node)) return false;
    const expression = node.expression;
    return (
      ts.isBinaryExpression(expression) &&
      expression.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      ts.isPropertyAccessExpression(expression.left) &&
      ts.isIdentifier(expression.left.expression) &&
      expression.left.expression.text === "command" &&
      expression.left.name.text === "type" &&
      ts.isStringLiteral(expression.right) &&
      expression.right.text === "show_all_locations"
    );
  };
  const all = only(
    execute.initializer.body.statements.filter(isGlobalCommand),
    "CATALOG_GLOBAL_INPUT_AMBIGUOUS",
  );
  assert.ok(
    ts.isBlock(all.thenStatement) &&
      all.thenStatement.statements.length === 1 &&
      ts.isReturnStatement(all.thenStatement.statements[0]) &&
      all.thenStatement.statements[0].expression,
    "CATALOG_GLOBAL_INPUT_UNKNOWN",
  );
  const globalInput = compact(all.thenStatement.statements[0].expression);
  const filter = compact(filterInput.initializer);
  assert.equal(
    filters.body.statements.filter(
      (n) =>
        compact(n) ===
        "voidrenderLocationsOnMap(allLocations,activeCategory.value);",
    ).length,
    1,
    "CATALOG_FILTER_RENDER_UNKNOWN",
  );
  const runtime = nodes.filter(
    (n) =>
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === "runtimeLocations",
  );
  const imports = file.statements.filter(
    (n) =>
      ts.isImportDeclaration(n) &&
      ts.isStringLiteral(n.moduleSpecifier) &&
      n.moduleSpecifier.text === "./explore-canonical-identity.js",
  );
  if (
    filter === "getExploreLocationsForCategory(activeCategory.value)" &&
    globalInput === "renderMapOnlyLocations(morroV1SearchCatalog)"
  ) {
    assert.equal(runtime.length, 0, "CATALOG_MIXED_PRODUCER");
    assert.equal(imports.length, 0, "CATALOG_MIXED_IMPORT");
    const legacy = only(
      nodes.filter(
        (n) =>
          ts.isFunctionDeclaration(n) &&
          n.name?.text === "getExploreLocationsForCategory",
      ),
      "CATALOG_LEGACY_PRODUCER_AMBIGUOUS",
    );
    assert.ok(
      legacy.body &&
        legacy.body.statements.length === 1 &&
        ts.isReturnStatement(legacy.body.statements[0]) &&
        legacy.body.statements[0].expression,
      "CATALOG_LEGACY_PRODUCER_UNKNOWN",
    );
    assert.equal(
      compact(legacy.body.statements[0].expression),
      "morroV1SearchCatalog.filter((location)=>location.category===category)",
      "CATALOG_LEGACY_PRODUCER_UNKNOWN",
    );
    return "LEGACY_CATALOG";
  }
  assert.equal(
    filter,
    "runtimeLocations(activeCategory.value)",
    "CATALOG_FILTER_INPUT_UNKNOWN",
  );
  assert.equal(
    globalInput,
    "renderMapOnlyLocations(runtimeLocations())",
    "CATALOG_GLOBAL_INPUT_UNKNOWN",
  );
  const canonical = only(runtime, "CATALOG_CANONICAL_PRODUCER_AMBIGUOUS");
  assert.ok(
    canonical.initializer && ts.isArrowFunction(canonical.initializer),
    "CATALOG_CANONICAL_PRODUCER_UNKNOWN",
  );
  const statement = canonical.parent.parent;
  assert.ok(ts.isVariableStatement(statement), "CATALOG_PRODUCER_UNKNOWN");
  const scope = statement.parent.statements
    .filter(ts.isVariableStatement)
    .flatMap((s) => [...s.declarationList.declarations])
    .filter((d) => ts.isIdentifier(d.name) && d.name.text === "scope");
  const body = compact(canonical.initializer.body);
  if (scope.length || ts.isConditionalExpression(canonical.initializer.body)) {
    const local = only(scope, "CATALOG_SCOPE_MISSING_OR_AMBIGUOUS");
    assert.ok(
      local.end < canonical.pos &&
        compact(local.parent) ===
          "letscope:Scope|undefined=legacyPage(document)?morroScope:undefined",
      "CATALOG_SCOPE_UNKNOWN",
    );
    const namedImports = imports[0]?.importClause?.namedBindings;
    for (const name of ["morroScope", "exploreScope"]) {
      const binding = only(
        nodes.filter(
          (n) =>
            ts.isIdentifier(n) && n.text === name && ts.isDeclarationName(n),
        ),
        "CATALOG_SCOPE_BINDING_UNKNOWN",
      );
      assert.ok(
        ts.isImportSpecifier(binding.parent) &&
          binding.parent.parent === namedImports &&
          !binding.parent.propertyName &&
          !binding.parent.isTypeOnly,
        "CATALOG_SCOPE_IMPORT_UNKNOWN",
      );
    }
    const write = only(
      nodes.filter(
        (n) =>
          ts.isIdentifier(n) && n.text === "scope" && ts.isAssignmentTarget(n),
      ),
      "CATALOG_SCOPE_WRITE_UNKNOWN",
    );
    const method = write.parent.parent.parent.parent;
    assert.ok(
      method &&
        ts.isMethodDeclaration(method) &&
        method.pos > canonical.end &&
        compact(method) ===
          'setPlaceDestination(d:Parameters<typeofexploreScope>[0]){constnext=exploreScope(d);constexpected=document.documentElement.dataset.destinationId;if((expected&&expected!==next.destinationId)||(scope&&scope!==next))thrownewError("EXPLORE_SCOPE_CHANGED");scope=next;}',
      "CATALOG_SCOPE_SETTER_UNKNOWN",
    );
    assert.equal(
      compact(canonical.initializer),
      "(category?:string):readonlyExploreMapLocation[]=>scope?mergeExplorePlaceCatalog(publishedLocations,undefined,category,scope):[]",
      "CATALOG_CONTEXTUAL_PRODUCER_UNKNOWN",
    );
  } else {
    assert.equal(
      body,
      "mergeExplorePlaceCatalog(publishedLocations,morroV1SearchCatalog,category)",
      "CATALOG_CANONICAL_PRODUCER_UNKNOWN",
    );
  }
  const imported = only(imports, "CATALOG_CANONICAL_IMPORT_AMBIGUOUS");
  const named = imported.importClause?.namedBindings;
  assert.ok(
    named &&
      ts.isNamedImports(named) &&
      named.elements.some(
        (e) =>
          e.name.text === "mergeExplorePlaceCatalog" &&
          !e.propertyName &&
          !e.isTypeOnly,
      ) &&
      !imported.importClause.isTypeOnly,
    "CATALOG_CANONICAL_IMPORT_UNKNOWN",
  );
  return "CANONICAL_CATALOG";
}

// This oracle deliberately reads the approved migration records, not the
// production projection/resolver. Only the documented exact Toca alias joins
// discovery memberships. No name-only join or observed DOM count is accepted.
export function expectedCatalogMembers(
  catalog,
  mappings,
  mode,
  { category, selectedName, filterTags } = {},
) {
  assert.ok(
    ["LEGACY_CATALOG", "CANONICAL_CATALOG"].includes(mode),
    "CATALOG_IDENTITY_MODE_UNKNOWN",
  );
  const seen = new Set();
  const result = [];
  for (const row of catalog) {
    if (
      (category && row.category !== category) ||
      (selectedName && row.name !== selectedName) ||
      (filterTags && !filterTags.some((tag) => row.tags?.includes(tag)))
    )
      continue;
    const alias =
      row.category === "attractions" &&
      row.name === "Toca do Morcego" &&
      row.latitude === -13.3766787 &&
      row.longitude === -38.9172057;
    const sourceCategory = alias ? "nightlife" : row.category;
    const coordinateSuffix = `:${row.latitude.toFixed(7)}:${row.longitude.toFixed(7)}`;
    const matches =
      mode === "CANONICAL_CATALOG"
        ? mappings.filter(
            (m) =>
              m.sourceSystem === "morro-v1-search-catalog" &&
              m.destinationId === "morro-de-sao-paulo" &&
              m.legacyCategory === sourceCategory &&
              m.legacyName === row.name &&
              m.sourceKey.endsWith(coordinateSuffix),
          )
        : [];
    assert.ok(matches.length <= 1, "CATALOG_MAPPING_AMBIGUOUS");
    const canonicalId = matches[0]?.placeId ?? null;
    if (matches.length)
      assert.ok(
        typeof canonicalId === "string" &&
          canonicalId.trim() === canonicalId &&
          canonicalId.length > 0,
        "CATALOG_MAPPING_ID_INVALID",
      );
    const identity = canonicalId ? `canonical:${canonicalId}` : key(row);
    if (seen.has(identity)) {
      assert.ok(
        canonicalId &&
          alias === false &&
          row.name === "Toca do Morcego" &&
          row.category === "nightlife" &&
          result.some(
            (member) =>
              member.canonicalId === canonicalId &&
              member.category === "attractions" &&
              member.name === row.name,
          ),
        "CATALOG_UNEXPECTED_DUPLICATE",
      );
      continue;
    }
    seen.add(identity);
    result.push(
      Object.freeze({
        category: row.category,
        name: row.name,
        source: canonicalId ? "canonical" : "catalog",
        canonicalId,
      }),
    );
  }
  assert.ok(result.length > 0, "CATALOG_EXPECTATION_EMPTY");
  return Object.freeze(result);
}

export function assertCatalogMember(observed, expected) {
  const matches = expected.filter((member) => key(member) === key(observed));
  assert.equal(matches.length, 1, "DETAIL_MEMBER_IDENTITY_CHANGED");
  assert.equal(
    observed.source,
    matches[0].source,
    "DETAIL_CLUSTER_SOURCE_CHANGED",
  );
  assert.equal(
    observed.canonicalId ?? null,
    matches[0].canonicalId,
    "DETAIL_CANONICAL_ID_CHANGED",
  );
  return key(observed);
}

export function assertCatalogMarker(marker, expected) {
  const hasCanonicalMarkerId =
    typeof marker.id === "string" &&
    /^explore:[^:]+:canonical:/u.test(marker.id);
  if (marker.canonicalId || hasCanonicalMarkerId) {
    assert.ok(
      typeof marker.canonicalId === "string" &&
        marker.canonicalId.trim().length > 0,
      "DETAIL_CANONICAL_MARKER_ID_CHANGED",
    );
    assert.equal(
      marker.id,
      `explore:${marker.category}:canonical:${marker.canonicalId}`,
      "DETAIL_CANONICAL_MARKER_ID_CHANGED",
    );
  }
  return assertCatalogMember(
    { ...marker, source: marker.canonicalId ? "canonical" : "catalog" },
    expected,
  );
}

// A migration identity is not proof of publication. The unpublished legacy
// beach has a photo action only before canonical identity convergence.
export function assertUnpublishedBeachActions(observed, identityMode) {
  assert.ok(
    ["LEGACY_CATALOG", "CANONICAL_CATALOG"].includes(identityMode),
    "UNPUBLISHED_BEACH_IDENTITY_MODE_UNKNOWN",
  );
  const expected = [
    "saiba mais",
    "como chegar",
    "adicionar aos favoritos",
    "__back_to_places__",
  ];
  if (identityMode === "LEGACY_CATALOG") expected.splice(2, 0, "ver fotos");
  assert.ok(Array.isArray(observed), "UNPUBLISHED_BEACH_ACTIONS_INVALID");
  assert.equal(
    new Set(observed).size,
    observed.length,
    "UNPUBLISHED_BEACH_ACTION_DUPLICATE",
  );
  assert.deepEqual(
    sorted(observed),
    sorted(expected),
    "UNPUBLISHED_BEACH_ACTIONS_CHANGED",
  );
}

// Missing published detail must never inherit actions from a migration identity.
export function assertUnavailableCanonicalPlaceActions(observed) {
  assert.deepEqual(
    observed,
    ["__back_to_places__"],
    "UNPUBLISHED_CANONICAL_ACTIONS_CHANGED",
  );
}

// A test-only unpublished snapshot, not a claim about the live catalog.
// Count the exact detail requests so a mere missing button cannot satisfy the proof.
export async function installUnpublishedCatalogFixture(page, placeIds) {
  const ids = [...new Set(placeIds)];
  assert.ok(
    ids.length > 0 && ids.every((id) => /^place-[a-z0-9_-]+$/u.test(id)),
    "UNPUBLISHED_FIXTURE_IDS_INVALID",
  );
  const reads = new Map(ids.map((id) => [id, 0]));
  await page.route("**/api/places/v1/map?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [], nextCursor: null }),
    }),
  );
  for (const id of ids) {
    await page.route(`**/api/places/v1/${id}?*`, (route) => {
      reads.set(id, reads.get(id) + 1);
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: "{}",
      });
    });
  }
  return Object.freeze({
    assertRead(id) {
      assert.ok((reads.get(id) ?? 0) > 0, "UNPUBLISHED_DETAIL_NOT_REQUESTED");
    },
  });
}

export async function verifyUnavailableCanonicalPlace(page, placeId, fixture) {
  const detail = page.locator(
    `#assistant-category-results-message[data-place-id="${placeId}"][data-place-detail-load-state="missing"]`,
  );
  await detail.waitFor({ state: "visible", timeout: 10000 });
  fixture.assertRead(placeId);
  const values = await page
    .locator(
      '#assistant-category-rail[data-rail-stage="detail"] [data-context-rail-option="true"]',
    )
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("data-value")),
    );
  assertUnavailableCanonicalPlaceActions(values);
  assert.equal(
    await detail.locator(".md-place-detail-retry").count(),
    1,
    "UNPUBLISHED_DETAIL_RETRY_MISSING",
  );
  assert.equal(
    await detail
      .locator(".md-place-detail-media[data-media-state=ready] img")
      .count(),
    0,
    "UNPUBLISHED_DETAIL_MEDIA_EXPOSED",
  );
}

// Explicit browser-only published revision built from approved migration media.
// Different cover ordering makes a legacy name-based fallback fail the oracle.
// This is not a claim that the fixture revision exists in staging or production.
export function publishedTocaPhotoFixture() {
  const records = readFileSync(
    new URL(
      "../../apps/morro-digital-platform/src/migration/legacy-commercial-media-mappings.ndjson",
      import.meta.url,
    ),
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const id = "place-toca-do-morcego";
  const businessId = "toca-do-morcego";
  const destinationId = "morro-de-sao-paulo";
  const matches = records.filter(
    (record) =>
      record.sourceKey === "nightlife:toca-do-morcego:-13.3766787:-38.9172057",
  );
  assert.equal(matches.length, 1, "TOCA_FIXTURE_MAPPING_AMBIGUOUS");
  const record = matches[0];
  assert.equal(record.placeId, id);
  assert.equal(record.businessId, businessId);
  assert.equal(record.destinationId, destinationId);
  assert.equal(record.disposition, "migrate");
  const imagePaths = [2, 1, 3].map(
    (number) => `/images/fotos/toca_do_morcego${number}.jpg`,
  );
  const images = imagePaths.map((path) => {
    const assets = record.assets.filter(
      (asset) =>
        asset.providerReference === path &&
        asset.publicationState === "published",
    );
    assert.equal(assets.length, 1, "TOCA_FIXTURE_MEDIA_NOT_PUBLISHED");
    const {
      mediaId,
      provider,
      providerReference,
      mimeType,
      width,
      height,
      alt,
    } = assets[0];
    return {
      mediaId,
      provider,
      providerReference,
      mimeType,
      width,
      height,
      alt,
    };
  });
  const item = {
    id,
    name: "Toca do Morcego",
    category: "nightlife",
    lat: -13.3766787,
    lng: -38.9172057,
    presentation: { markerKey: "nightlife", priority: 10 },
  };
  const action = (actionId, label, priority) => ({
    id: actionId,
    label,
    value: `place-action:${actionId}:${id}`,
    presentation: "secondary",
    priority,
    disabled: false,
    availability: "available",
  });
  const detail = {
    profile: {
      id,
      businessId,
      destinationId,
      name: item.name,
      categoryId: item.category,
      description: "Fixture de publicação para prova de navegador.",
      shortDescription: "",
      location: {
        latitude: item.lat,
        longitude: item.lng,
        address: "",
        area: "",
      },
      contact: {},
    },
    media: { placeId: id, coverImage: images[0], gallery: images, logo: null },
    commerce: null,
    actions: {
      placeId: id,
      businessId,
      destinationId,
      primaryAction: null,
      secondaryActions: [
        action("directions", "Como chegar", 30),
        action("photos", "Ver fotos", 40),
      ],
    },
    partial: { media: "ready", commerce: "ready", actions: "ready" },
    revision: { id: "browser-fixture-published-toca-media-v1", number: 1 },
  };
  return { item, detail, imagePaths };
}

export async function installPublishedTocaPhotoFixture(page) {
  const { item, detail, imagePaths } = publishedTocaPhotoFixture();
  let detailReads = 0;
  await page.route("**/api/places/v1/map?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const category = params.get("category");
    const eligible =
      params.get("destinationId") === detail.profile.destinationId &&
      (!category || category === item.category) &&
      !params.get("cursor");
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: eligible ? [item] : [], nextCursor: null }),
    });
  });
  await page.route(`**/api/places/v1/${item.id}?*`, (route) => {
    detailReads += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(detail),
    });
  });
  return Object.freeze({
    imagePaths: Object.freeze(imagePaths),
    readCount: () => detailReads,
    assertReadAfter(previous) {
      assert.ok(detailReads > previous, "PUBLISHED_TOCA_DETAIL_NOT_REQUESTED");
    },
  });
}

export function assertMembers(observed, expected) {
  assert.ok(
    expected.length > 0 && new Set(expected).size === expected.length,
    "DETAIL_EXPECTATION_INVALID",
  );
  assert.equal(
    new Set(observed).size,
    observed.length,
    "DETAIL_MEMBER_DUPLICATE",
  );
  assert.deepEqual(
    sorted(observed),
    sorted(expected),
    "DETAIL_MEMBER_IDENTITY_CHANGED",
  );
}

export function assertDetailState(state, origin) {
  assert.equal(origin.name, origin.place, "DETAIL_EXPECTED_PLACE_INVALID");
  assertMembers(origin.expected, origin.expected);
  assert.ok(
    origin.expected.includes(key(origin)),
    "DETAIL_EXPECTED_SELECTION_MISSING",
  );
  assert.ok(
    ["LEGACY_SINGLE", "RETAINED_FILTER"].includes(origin.contract.mode),
    "DETAIL_CONTRACT_UNKNOWN",
  );
  assert.equal(state.stage, "detail", "DETAIL_STAGE_CHANGED");
  assert.equal(state.category, origin.category, "DETAIL_CATEGORY_CHANGED");
  assert.equal(state.place, origin.place, "DETAIL_PLACE_CHANGED");
  assert.equal(state.ready, true, "DETAIL_NOT_READY");
  assert.equal(
    state.physical,
    state.markers.length,
    "DETAIL_PHYSICAL_COUNT_CHANGED",
  );
  assert.ok(
    state.markers.length > 0 &&
      state.markers.every((m) => m.id) &&
      new Set(state.markers.map((m) => m.id)).size === state.markers.length,
    "DETAIL_MARKER_ID_INVALID",
  );
  const expected =
    origin.contract.mode === "LEGACY_SINGLE" ? [key(origin)] : origin.expected;
  assert.equal(state.members, expected.length, "DETAIL_DATASET_COUNT_CHANGED");
  assert.equal(
    state.semantic,
    expected.length,
    "DETAIL_SEMANTIC_COUNT_CHANGED",
  );
  if (origin.contract.mode === "LEGACY_SINGLE") {
    assert.equal(state.markers.length, 1, "DETAIL_LEGACY_MARKER_COUNT_CHANGED");
    assert.equal(
      key(state.markers[0]),
      key(origin),
      "DETAIL_LEGACY_PLACE_CHANGED",
    );
  } else {
    assert.equal(
      state.markers.filter((m) => m.selected && m.current === "location")
        .length,
      1,
      "DETAIL_SELECTION_MISSING_OR_DUPLICATED",
    );
  }
  return expected;
}

export function assertCamera(actual, expected) {
  for (const field of ["lng", "lat", "zoom", "pitch", "bearing"]) {
    assert.ok(
      Number.isFinite(actual?.[field]) && Number.isFinite(expected?.[field]),
      "DETAIL_CAMERA_UNAVAILABLE",
    );
    assert.ok(
      Math.abs(actual[field] - expected[field]) < 0.00001,
      "DETAIL_CAMERA_NOT_RESTORED:" + field,
    );
  }
}

async function snapshot(page) {
  return page.evaluate((selector) => {
    const map = document.getElementById("map");
    const provider = globalThis.mapboxPrimaryInstance;
    const center = provider?.getCenter?.();
    return {
      stage: map?.getAttribute("data-explore-stage"),
      category: map?.getAttribute("data-explore-category"),
      place: map?.getAttribute("data-explore-place"),
      ready: map?.getAttribute("data-explore-state") === "ready",
      moving: Boolean(provider?.isMoving?.()),
      physical: Number(map?.getAttribute("data-map-marker-count")),
      members: Number(map?.getAttribute("data-map-member-count")),
      semantic: Number(map?.getAttribute("data-explore-location-count")),
      camera: {
        lng: center?.lng,
        lat: center?.lat,
        zoom: provider?.getZoom?.(),
        pitch: provider?.getPitch?.(),
        bearing: provider?.getBearing?.(),
      },
      markers: [...document.querySelectorAll(selector)].map((node) => ({
        id: node.getAttribute("data-marker-id"),
        name: node.getAttribute("data-location-name"),
        category: node.getAttribute("data-explore-category"),
        canonicalId: node.getAttribute("data-canonical-place-id"),
        clustered:
          node.getAttribute("data-marker-cluster") === "true" ||
          node.getAttribute("data-tour-cluster") === "true",
        count: Number(node.getAttribute("data-cluster-count")),
        selected: node.getAttribute("data-selected") === "true",
        current: node.getAttribute("aria-current"),
      })),
    };
  }, selector);
}

async function settle(page, check) {
  const deadline = Date.now() + 10000;
  let last;
  while (Date.now() < deadline) {
    const state = await snapshot(page);
    try {
      assert.ok(!state.moving, "DETAIL_CAMERA_MOVING");
      check(state);
      return state;
    } catch (error) {
      last = error;
    }
    await page.waitForTimeout(50);
  }
  throw last;
}

export async function captureDetailSelectionOrigin(page, category, place) {
  const { morroV1SearchCatalog } =
    await import("../../packages/search/dist/index.js");
  const producer = readFileSync(controller, "utf8");
  const identityMode = readCatalogIdentityContract(producer);
  const mappings = JSON.parse(
    readFileSync(
      new URL(
        "../../apps/morro-digital-platform/src/migration/legacy-commercial-place-mappings.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const membership = expectedCatalogMembers(
    morroV1SearchCatalog,
    mappings,
    identityMode,
    { category },
  );
  const expected = membership.map(key);
  assert.ok(
    expected.includes(key({ category, name: place })),
    "DETAIL_SELECTED_PLACE_NOT_IN_CATALOG",
  );
  const selected = morroV1SearchCatalog.find(
    (item) => item.category === category && item.name === place,
  );
  assertMembers(expected, expected);
  // Let the existing viewport observer's two RAFs settle before recording origin.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const state = await settle(page, (state) => {
    assert.ok(
      ["places", "filters"].includes(state.stage) && state.ready,
      "DETAIL_ORIGIN_NOT_READY",
    );
    assert.equal(state.category, category, "DETAIL_ORIGIN_CATEGORY_CHANGED");
    assert.equal(
      state.members,
      expected.length,
      "DETAIL_ORIGIN_DATASET_CHANGED",
    );
    assert.equal(
      state.semantic,
      expected.length,
      "DETAIL_ORIGIN_SEMANTIC_CHANGED",
    );
    assert.equal(
      state.physical,
      state.markers.length,
      "DETAIL_ORIGIN_PHYSICAL_CHANGED",
    );
  });
  const origin = {
    category,
    name: place,
    place,
    expected,
    coordinates: [selected.longitude, selected.latitude],
    camera: state.camera,
    contract: { ...readDetailContract(producer), identityMode },
    membership,
  };
  assertCamera(origin.camera, origin.camera);
  return Object.freeze(origin);
}

export async function verifyDetailSelection(page, origin) {
  const state = await settle(page, (state) => assertDetailState(state, origin));
  const expected = assertDetailState(state, origin);
  const membership = origin.membership;
  assert.ok(Array.isArray(membership), "DETAIL_EXPECTED_PROVENANCE_MISSING");
  assert.ok(
    ["LEGACY_CATALOG", "CANONICAL_CATALOG"].includes(
      origin.contract.identityMode,
    ),
    "CATALOG_IDENTITY_MODE_UNKNOWN",
  );
  if (origin.contract.identityMode === "LEGACY_CATALOG") {
    assert.ok(
      membership.every(
        (row) => row.source === "catalog" && row.canonicalId === null,
      ),
      "DETAIL_EXPECTED_PROVENANCE_INVALID",
    );
  }
  assertMembers(membership.map(key), origin.expected);
  const observed = [];
  let selectedMemberGroups = 0;
  for (const marker of state.markers) {
    let rows = [marker];
    if (marker.clustered) {
      await page
        .locator(`${selector}[data-marker-id=${JSON.stringify(marker.id)}]`)
        .evaluate((node) => node.click());
      const back = page.locator(
        '#assistant-category-rail [data-explore-action="back-cluster"]',
      );
      await back.waitFor({ state: "visible", timeout: 5000 });
      const listed = await page
        .locator(
          "#assistant-category-rail [data-location-name][data-location-category]",
        )
        .evaluateAll((nodes) =>
          nodes.map((node) => ({
            name: node.getAttribute("data-location-name"),
            category: node.getAttribute("data-location-category"),
            source: node.getAttribute("data-location-source"),
            canonicalId: node.getAttribute("data-canonical-place-id"),
          })),
        );
      assert.equal(listed.length, marker.count, "DETAIL_CLUSTER_COUNT_CHANGED");
      rows = listed;
      await back.click();
      await back.waitFor({ state: "hidden", timeout: 5000 });
      await settle(page, (state) => assertDetailState(state, origin));
    }
    const members = rows.map(key);
    if (origin.contract.mode === "RETAINED_FILTER" && marker.selected) {
      assert.ok(members.includes(key(origin)), "DETAIL_WRONG_GROUP_SELECTED");
      selectedMemberGroups += 1;
    }
    if (marker.clustered) {
      for (const row of rows) assertCatalogMember(row, membership);
    } else {
      assertCatalogMarker(marker, membership);
    }
    observed.push(...members);
  }
  assertMembers(observed, expected);
  for (const wrong of [
    observed.slice(1),
    [...observed, observed[0]],
    [
      JSON.stringify([origin.category, "not-the-selected-catalog-identity"]),
      ...observed.slice(1),
    ],
  ]) {
    assert.throws(
      () => assertMembers(wrong, expected),
      "DETAIL_NEGATIVE_CANARY_FAILED",
    );
  }
  if (origin.contract.mode === "RETAINED_FILTER")
    assert.equal(selectedMemberGroups, 1, "DETAIL_SELECTED_MEMBER_NOT_PROVEN");
  await page
    .locator(
      `#assistant-category-rail[data-rail-stage="detail"][data-context-place=${JSON.stringify(origin.place)}]`,
    )
    .waitFor({ state: "visible", timeout: 5000 });
  const proof = {
    proofMode: "DETAIL_SELECTION_FROM_PRODUCER_AND_ACTUAL_CLUSTER_UI",
    contract: origin.contract,
    members: observed.length,
    selected: key(origin),
    catalogIdentityMode: origin.contract.identityMode,
    selectedCanonicalId: membership.find((row) => key(row) === key(origin))
      .canonicalId,
    publicationProof: "NOT_EVALUATED_BY_MEMBERSHIP_PROOF",
  };
  console.log(JSON.stringify(proof));
  return proof;
}

export async function verifyDetailReturn(page, origin) {
  await settle(page, (state) => {
    assert.ok(
      state.ready && ["places", "menu"].includes(state.stage),
      "DETAIL_RETURN_NOT_READY",
    );
    assert.equal(
      state.members,
      origin.expected.length,
      "DETAIL_RETURN_DATASET_CHANGED",
    );
    assert.equal(
      state.semantic,
      origin.expected.length,
      "DETAIL_RETURN_SEMANTIC_CHANGED",
    );
    assert.equal(
      state.physical,
      state.markers.length,
      "DETAIL_RETURN_PHYSICAL_CHANGED",
    );
    if (origin.contract.mode === "RETAINED_FILTER")
      assertCamera(state.camera, origin.camera);
  });
}

export async function verifySelectedVisibility(page, origin) {
  assert.equal(
    origin.contract.mode,
    "RETAINED_FILTER",
    "DETAIL_VISIBILITY_CONTRACT_UNKNOWN",
  );
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const result = await page.evaluate((coordinates) => {
      const map = document.getElementById("map"),
        provider = globalThis.mapboxPrimaryInstance;
      const point = provider?.project?.(coordinates),
        rect = map?.getBoundingClientRect();
      if (
        !point ||
        !rect ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y)
      )
        return { visible: false };
      const x = rect.left + point.x,
        y = rect.top + point.y,
        hit = document.elementFromPoint(x, y);
      return {
        visible:
          !provider.isMoving() &&
          x > Math.max(0, rect.left) &&
          y > Math.max(0, rect.top) &&
          x < Math.min(innerWidth, rect.right) &&
          y < Math.min(innerHeight, rect.bottom) &&
          map.contains(hit) &&
          !hit?.closest(".mapboxgl-ctrl"),
        point: { x, y },
      };
    }, origin.coordinates);
    if (result.visible)
      return {
        method: "independent-catalog-coordinate-project-and-map-hit-test",
        ...result,
      };
    await page.waitForTimeout(50);
  }
  throw new Error("DETAIL_SELECTED_PLACE_NOT_VISIBLE_ON_MAP");
}
