import assert from "node:assert/strict";
import test from "node:test";
import { analyzeFiles } from "./impact-analyzer.mjs";

test("canonical place identity files retain Explore browser and visual proof", () => {
  for (const name of [
    "explore-canonical-identity.ts",
    "explore-canonical-identity.test.ts",
    "explore-legacy-identity-projection.ts",
  ]) {
    const path = "apps/morro-digital-platform/src/map/" + name;
    const result = analyzeFiles([path]);
    assert.equal(result.classificationBlocked, false, path);
    assert.ok(result.domains.includes("explore-marker-rendering"), path);
    assert.equal(result.risk, "HIGH", path);
    assert.equal(result.needsBrowser, true, path);
    assert.equal(result.needsVisual, true, path);
    assert.ok(
      result.suites.includes("place-explore-v2-visual-regression.yml"),
      path,
    );
    assert.equal(
      analyzeFiles([path + ".bak"]).classificationBlocked,
      true,
      path,
    );
  }
});

test("file-like literal rules are exact while directory and stem rules retain prefix semantics", () => {
  const exact = analyzeFiles([".gitignore"]);
  assert.ok(exact.domains.includes("ci-tooling"));
  assert.equal(exact.classificationBlocked, false);
  assert.equal(exact.qualityProfile, "NON_RUNTIME");

  const nearCollision = analyzeFiles([".gitignore.local"]);
  assert.equal(nearCollision.classificationBlocked, true);
  assert.deepEqual(nearCollision.unknownFiles, [".gitignore.local"]);
  assert.equal(nearCollision.qualityProfile, "CLASSIFICATION_BLOCK");

  const directoryPrefix = analyzeFiles(["tooling/ci/nested/example.mjs"]);
  assert.ok(directoryPrefix.domains.includes("ci-tooling"));
  assert.equal(directoryPrefix.classificationBlocked, false);

  const stemPrefix = analyzeFiles(["Dockerfile.production"]);
  assert.ok(stemPrefix.domains.includes("database"));
  assert.equal(stemPrefix.classificationBlocked, false);
});

test("ticketing financial API impact is CRITICAL and exact-path", () => {
  const path = "apps/morro-digital-platform/tooling/ticketing-api.mjs";
  const decision = analyzeFiles([path]);
  assert.equal(decision.classificationBlocked, false);
  assert.deepEqual(decision.unknownFiles, []);
  assert.ok(decision.domains.includes("payments"));
  assert.equal(decision.risk, "CRITICAL");
  assert.equal(decision.needsFullRegression, true);
  assert.equal(decision.qualityProfile, "DEEP_PROOF");
  assert.equal(decision.needsDatabase, true);
  assert.equal(decision.needsFullSecurity, true);
  assert.ok(decision.suites.includes("payments-browser-checkout-contract.yml"));
  const composed = analyzeFiles([path, ".github/morro-control/claims.json"]);
  assert.equal(composed.classificationBlocked, false);
  assert.ok(composed.domains.includes("governance"));
  assert.equal(composed.risk, "CRITICAL");
  for (const alias of [
    path + ".bak",
    path + "x",
    "apps/morro-digital-platform/tooling/ticketing-api-mock.mjs",
  ]) {
    const rejected = analyzeFiles([alias]);
    assert.equal(rejected.classificationBlocked, true);
    assert.ok(rejected.unknownFiles.includes(alias));
  }
});

import { existsSync, readFileSync } from "node:fs";
import { matchesOwnershipPath } from "../fabric/ownership-path.mjs";
import { ordinaryPrScope } from "../fabric/ordinary-pr-policy.mjs";

const ownershipAdditions = [
  "apps/morro-digital-platform/src/bootstrap/geospatial.test.ts",
  "apps/morro-digital-platform/src/bootstrap/geospatial.ts",
  "apps/morro-digital-platform/src/bootstrap/runtime.test.ts",
  "apps/morro-digital-platform/src/bootstrap/runtime.ts",
  "apps/morro-digital-platform/src/browser.ts",
  "apps/morro-digital-platform/src/destinations/destination-browser-entry.ts",
  "apps/morro-digital-platform/src/destinations/destination-page.test.ts",
  "apps/morro-digital-platform/src/destinations/destination-page.ts",
  "apps/morro-digital-platform/src/runtime/public-destination.test.ts",
  "apps/morro-digital-platform/src/runtime/public-destination.ts",
  "apps/morro-digital-platform/src/ux/tourist-experience-snapshot.test.ts",
  "apps/morro-digital-platform/src/ux/tourist-experience-snapshot.ts",
];
const editorialAuthority = [
  "apps/morro-digital-platform/tooling/content-admin-runtime.mjs",
  "apps/morro-digital-platform/tooling/content-osm-evidence.mjs",
  "services/content/src/content-admin-service.ts",
];
const editorialClientTest =
  "apps/morro-digital-platform/src/map/public-place-map-client-v2.test.ts";

const impactAdditions = [
  "apps/morro-digital-platform/public/assets/brand/itacare-digital-micro-v2.svg",
  "apps/morro-digital-platform/public/assets/brand/itacare-digital-symbol-v2.svg",
  "apps/morro-digital-platform/public/destination.css",
  "apps/morro-digital-platform/public/destination.html",
  "apps/morro-digital-platform/src/bootstrap/geospatial.test.ts",
  "apps/morro-digital-platform/src/bootstrap/geospatial.ts",
  "apps/morro-digital-platform/src/bootstrap/runtime.test.ts",
  "apps/morro-digital-platform/src/bootstrap/runtime.ts",
  "apps/morro-digital-platform/src/browser.ts",
  "apps/morro-digital-platform/src/destinations/destination-browser-entry.ts",
  "apps/morro-digital-platform/src/destinations/destination-page.test.ts",
  "apps/morro-digital-platform/src/destinations/destination-page.ts",
  "apps/morro-digital-platform/src/runtime/public-destination.test.ts",
  "apps/morro-digital-platform/src/runtime/public-destination.ts",
  "apps/morro-digital-platform/src/map/public-place-map-client-v2.ts",
  "apps/morro-digital-platform/src/ux/tourist-experience-snapshot.test.ts",
  "apps/morro-digital-platform/src/ux/tourist-experience-snapshot.ts",
  editorialClientTest,
];
const impactDomain = {
  paths: [
    "apps/morro-digital-platform/public/assets/brand/itacare-digital-micro-v2.svg",
    "apps/morro-digital-platform/public/assets/brand/itacare-digital-symbol-v2.svg",
    "apps/morro-digital-platform/public/destination.css",
    "apps/morro-digital-platform/public/destination.html",
    "apps/morro-digital-platform/src/bootstrap/geospatial.test.ts",
    "apps/morro-digital-platform/src/bootstrap/geospatial.ts",
    "apps/morro-digital-platform/src/bootstrap/runtime.test.ts",
    "apps/morro-digital-platform/src/bootstrap/runtime.ts",
    "apps/morro-digital-platform/src/browser.ts",
    "apps/morro-digital-platform/src/destinations/destination-browser-entry.ts",
    "apps/morro-digital-platform/src/destinations/destination-page.test.ts",
    "apps/morro-digital-platform/src/destinations/destination-page.ts",
    "apps/morro-digital-platform/src/runtime/public-destination.test.ts",
    "apps/morro-digital-platform/src/runtime/public-destination.ts",
    "apps/morro-digital-platform/src/map/public-place-map-client-v2.ts",
    "apps/morro-digital-platform/src/ux/tourist-experience-snapshot.test.ts",
    "apps/morro-digital-platform/src/ux/tourist-experience-snapshot.ts",
    editorialClientTest,
    "apps/morro-digital-platform/src/assistant/assistant-place-details-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-place-details-adapter.test.ts",
    "apps/morro-digital-platform/src/map/editorial-place-presentation.ts",
    "apps/morro-digital-platform/src/map/editorial-place-presentation.test.ts",
  ],
  risk: "CRITICAL",
  dependsOn: ["auth", "business"],
  suites: ["itacare-product-candidate-proof.yml"],
  needsBrowser: true,
  needsVisual: true,
  needsDatabase: true,
  needsDependencyAudit: false,
  needsFullSecurity: true,
};

const nearCollisions = (path) => [
  `${path}.bak`,
  `${path}x`,
  `${path}/nested.ts`,
  `${path.slice(0, path.lastIndexOf("/") + 1)}unclaimed-${path.slice(path.lastIndexOf("/") + 1)}`,
];

test("Itacare public UI exact paths retain critical runtime proof and reject near collisions", () => {
  for (const path of impactAdditions) {
    const decision = analyzeFiles([path]);
    assert.equal(decision.classificationBlocked, false, path);
    assert.deepEqual(decision.unknownFiles, [], path);
    assert.ok(decision.domains.includes("destination-public-ui"), path);
    assert.equal(decision.risk, "CRITICAL", path);
    assert.equal(decision.qualityProfile, "DEEP_PROOF", path);
    assert.equal(decision.needsFullRegression, true, path);
    for (const key of [
      "needsBrowser",
      "needsVisual",
      "needsDatabase",
      "needsFullSecurity",
    ]) {
      assert.equal(decision[key], true, `${path}:${key}`);
    }
    assert.ok(
      decision.suites.includes("itacare-product-candidate-proof.yml"),
      path,
    );
    for (const alias of nearCollisions(path)) {
      const rejected = analyzeFiles([alias]);
      assert.equal(rejected.classificationBlocked, true, alias);
      assert.ok(rejected.unknownFiles.includes(alias), alias);
      assert.ok(!rejected.domains.includes("destination-public-ui"), alias);
    }
  }
  const classification = JSON.parse(
    readFileSync(
      new URL("./test-impact-manifest.json", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(
    classification.domains["destination-public-ui"],
    impactDomain,
  );
});

const platformHarness =
  "apps/morro-digital-platform/tooling/platform-operations.test.mjs";

test("platform operations harness inherits exact dev-server impact", () => {
  const server = "apps/morro-digital-platform/tooling/dev-server.mjs";
  const { files, ...expected } = analyzeFiles([server]);
  assert.equal(expected.classificationBlocked, false);
  assert.equal(expected.risk, "CRITICAL");
  assert.equal(expected.qualityProfile, "DEEP_PROOF");
  for (const paths of [[platformHarness], [server, platformHarness]]) {
    assert.deepEqual(analyzeFiles(paths), { ...expected, files: paths });
  }
  for (const alias of nearCollisions(platformHarness))
    assert.equal(analyzeFiles([alias]).classificationBlocked, true, alias);
});

test("Itacare app ownership is exact and preserves trusted server ownership", () => {
  const ownership = JSON.parse(
    readFileSync(
      new URL("../../.morro/ownership.json", import.meta.url),
      "utf8",
    ),
  );
  const owners = (path) =>
    ownership.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          matchesOwnershipPath(path, prefix),
        ),
      )
      .map((domain) => domain.id);
  for (const path of ownershipAdditions) {
    assert.deepEqual(owners(path), ["map"], path);
    for (const alias of nearCollisions(path))
      assert.deepEqual(owners(alias), [], alias);
  }
  assert.deepEqual(
    owners("apps/morro-digital-platform/tooling/dev-server.mjs"),
    ["auth"],
  );
  assert.deepEqual(
    owners(
      "apps/morro-digital-platform/tooling/itacare-place-destination-http.mysql.mjs",
    ),
    ["business"],
  );
  const server = analyzeFiles([
    "apps/morro-digital-platform/tooling/dev-server.mjs",
  ]);
  assert.equal(server.risk, "CRITICAL");
  assert.ok(server.domains.includes("destination-host-isolation"));
  assert.ok(server.domains.includes("destination-scoped-public-place"));
});

test("Control Center activation UI has exact auth ownership and retains the authorization floor", () => {
  const ownership = JSON.parse(
    readFileSync(
      new URL("../../.morro/ownership.json", import.meta.url),
      "utf8",
    ),
  );
  const owners = (path) =>
    ownership.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          matchesOwnershipPath(path, prefix),
        ),
      )
      .map((domain) => domain.id);
  const path = "apps/control-center/public/control-center.js";
  assert.deepEqual(owners(path), ["auth"]);
  for (const alias of nearCollisions(path))
    assert.deepEqual(owners(alias), [], alias);
  assert.deepEqual(
    ownership.domains.find((domain) => domain.id === "auth").contracts,
    ["platform-authz"],
  );
  const risk = JSON.parse(
    readFileSync(
      new URL("../../.morro/risk-policy.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(risk.semanticRiskFloor["platform-authz"], "critical");
  const report = analyzeFiles([path]);
  assert.equal(report.classificationBlocked, false);
  assert.ok(report.domains.includes("control-center"));
  assert.equal(report.risk, "HIGH");
  for (const key of [
    "needsBrowser",
    "needsVisual",
    "needsDatabase",
    "needsFullSecurity",
  ])
    assert.equal(report[key], true, key);
  assert.deepEqual(
    owners(".github/workflows/control-center-destination-contract.yml"),
    ["ci-release"],
  );
});

test("assistant search adapter inherits exact conversation proof without admitting aliases", () => {
  const path =
    "apps/morro-digital-platform/src/assistant/assistant-search-adapter.ts";
  const { files: baselineFiles, ...baseline } = analyzeFiles([
    "packages/assistant/src/dialog-controller.ts",
  ]);
  const { files, ...decision } = analyzeFiles([path]);
  assert.deepEqual(files, [path]);
  assert.deepEqual(decision, baseline);
  assert.equal(decision.classificationBlocked, false);
  assert.equal(decision.needsBrowser, true);
  assert.equal(decision.needsVisual, true);
  for (const alias of nearCollisions(path)) {
    const rejected = analyzeFiles([alias]);
    assert.equal(rejected.classificationBlocked, true, alias);
    assert.ok(rejected.unknownFiles.includes(alias), alias);
  }
});

test("assistant profile and context exact paths inherit existing conversation proof without admitting aliases", () => {
  const manifest = JSON.parse(
    readFileSync(
      new URL("./test-impact-manifest.json", import.meta.url),
      "utf8",
    ),
  );
  const domain = manifest.domains["assistant-conversation"];
  assert.equal(domain.risk, "MEDIUM");
  assert.deepEqual(domain.dependsOn, [
    "assistant",
    "explore",
    "map",
    "navigation",
    "search",
    "commerce",
    "payments",
    "geolocation",
    "network",
    "shell",
  ]);
  assert.deepEqual(domain.suites, [
    "assistant-conversation-continuity-browser-contract.yml",
    "assistant-input-menu-flow-v1-parity.yml",
    "navigation-turn-by-turn-parity.yml",
    "navigation-accessibility-baseline.yml",
  ]);
  assert.equal(domain.needsBrowser, true);
  assert.equal(domain.needsVisual, true);
  assert.equal(domain.needsDatabase, false);
  assert.equal(domain.needsDependencyAudit, false);
  assert.equal(domain.needsFullSecurity, false);
  const { files: baselineFiles, ...baseline } = analyzeFiles([
    "packages/assistant/src/dialog-controller.ts",
  ]);
  for (const path of [
    "packages/assistant/src/context-manager.ts",
    "packages/assistant/src/context-manager.test.ts",
    "packages/assistant/src/user-profile.ts",
    "packages/assistant/src/user-profile.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-intelligence-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-intelligence-adapter.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-domain-i18n-integration.test.ts",
  ]) {
    assert.equal(domain.paths.filter((rule) => rule === path).length, 1);
    const { files, ...decision } = analyzeFiles([path]);
    assert.deepEqual(files, [path]);
    assert.deepEqual(decision, baseline);
    assert.equal(decision.classificationBlocked, false);
    assert.ok(decision.domains.includes("assistant-conversation"));
    for (const alias of nearCollisions(path)) {
      const rejected = analyzeFiles([alias]);
      assert.equal(rejected.classificationBlocked, true, alias);
      assert.ok(rejected.unknownFiles.includes(alias), alias);
    }
  }
});

for (const [path, domain, risk, db] of [
  [
    "apps/morro-digital-platform/src/map/public-place-catalog-presentation.ts",
    "explore-marker-rendering",
    "HIGH",
    false,
  ],
  ["packages/content/src/public-projection.ts", "business", "HIGH", true],
  ["packages/content/src/public-projection.test.ts", "business", "HIGH", true],
  [
    "apps/morro-digital-platform/tooling/catalog-platform-runtime.mjs",
    "destination-scoped-public-place",
    "CRITICAL",
    true,
  ],
  [
    "apps/morro-digital-platform/tooling/media-publication-snapshot.mjs",
    "destination-scoped-public-place",
    "CRITICAL",
    true,
  ],
  [
    "apps/morro-digital-platform/tooling/public-place-catalog-presentation.test.mjs",
    "destination-scoped-public-place",
    "CRITICAL",
    true,
  ],
])
  test(`exact catalog classification ${path}`, () => {
    const r = analyzeFiles([path]);
    assert.equal(r.classificationBlocked, false);
    assert.ok(r.domains.includes(domain));
    assert.equal(r.risk, risk);
    assert.equal(r.needsBrowser, true);
    assert.equal(r.needsDatabase, db);
    if (db) assert.equal(r.needsFullSecurity, true);
    else assert.equal(r.needsVisual, true);
    if (domain === "business") {
      assert.deepEqual(r.domains, ["business"]);
      const sibling = path.replace(/\.ts$/, ".mjs");
      assert.equal(
        analyzeFiles([sibling]).classificationBlocked,
        true,
        sibling,
      );
    }
    for (const alias of [
      path + ".backup",
      path + "/nested",
      path.replace(/\.(ts|mjs)$/, "-other.$1"),
    ])
      assert.equal(analyzeFiles([alias]).classificationBlocked, true, alias);
  });

import { execFileSync } from "node:child_process";
const ownerBusinessPaths = [
  "apps/morro-digital-platform/src/morro-pro-business-management.ts",
  "apps/morro-digital-platform/src/morro-pro-business-management.test.ts",
];

test("owner business management paths inherit the existing business gates exactly", () => {
  const reference = analyzeFiles([
    "apps/morro-digital-platform/src/business-dashboard-client.ts",
  ]);
  assert.deepEqual(reference.domains, ["business"]);
  assert.equal(reference.classificationBlocked, false);
  assert.equal(reference.needsFullSecurity, true);
  for (const path of ownerBusinessPaths) {
    assert.deepEqual(
      analyzeFiles([path]),
      { ...reference, files: [path] },
      path,
    );
    for (const alias of nearCollisions(path)) {
      const rejected = analyzeFiles([alias]);
      assert.equal(rejected.classificationBlocked, true, alias);
      assert.deepEqual(rejected.unknownFiles, [alias]);
    }
  }
});

test("affiliate portal markup stays blocked until its browser proof is routed", () => {
  const page = "apps/morro-digital-platform/public/affiliate-portal.html";
  for (const files of [[page], [...ownerBusinessPaths, page]]) {
    const report = analyzeFiles(files);
    assert.equal(report.classificationBlocked, true);
    assert.deepEqual(report.unknownFiles, [page]);
  }
});

const mapFallback = [
  "apps/morro-digital-platform/src/development/mapbox-sdk.ts",
  "apps/morro-digital-platform/src/development/mapbox-sdk.test.ts",
];
const destinationEntries = [
  "services/destinations/src/index.ts",
  "services/destinations/src/index.test.ts",
  "packages/destinations/src/index.ts",
];

test("map fallback and destination entries inherit exact proof and reject aliases", () => {
  for (const [paths, reference] of [
    [
      mapFallback,
      "apps/morro-digital-platform/src/development/leaflet-compatibility-sdk.ts",
    ],
    [
      destinationEntries,
      "apps/morro-digital-platform/tooling/destination-request-resolver.mjs",
    ],
  ]) {
    const expected = analyzeFiles([reference]);
    assert.equal(expected.classificationBlocked, false);
    for (const path of paths) {
      assert.deepEqual(analyzeFiles([path]), { ...expected, files: [path] });
      for (const alias of nearCollisions(path))
        assert.equal(analyzeFiles([alias]).classificationBlocked, true, alias);
    }
  }
  for (const files of [
    [...mapFallback, ...destinationEntries],
    [...destinationEntries, ...mapFallback],
  ]) {
    const report = analyzeFiles(files);
    assert.equal(report.classificationBlocked, false);
    assert.equal(report.risk, "CRITICAL");
    assert.equal(report.qualityProfile, "DEEP_PROOF");
    assert.ok(
      report.needsBrowser && report.needsVisual && report.needsDatabase,
    );
    assert.ok(report.needsFullSecurity && report.needsFullRegression);
  }
});

test("catalog and owner panel impact additions preserve all prior rules and coverage", () => {
  const before = JSON.parse(
    execFileSync(
      "git",
      [
        "show",
        "0173ab404809e62eadcc20849263fdb7105aec81:tooling/ci/test-impact-manifest.json",
      ],
      { encoding: "utf8" },
    ),
  );
  const after = JSON.parse(
    readFileSync(
      new URL("./test-impact-manifest.json", import.meta.url),
      "utf8",
    ),
  );
  const additions = {
    "platform-html-server": [platformHarness],
    "destination-host-isolation": [platformHarness, ...destinationEntries],
    "leaflet-map-fallback": mapFallback,
    "ux-text-voice": [
      "apps/morro-digital-platform/src/layouts/app-shell.contract.test.ts",
    ],
    cicd: [".trivyignore.yaml"],
    "assistant-conversation": [
      "apps/morro-digital-platform/src/assistant/assistant-search-adapter.ts",
      "packages/assistant/src/context-manager.ts",
      "packages/assistant/src/context-manager.test.ts",
      "apps/morro-digital-platform/src/assistant/assistant-v1-intelligence-adapter.ts",
      "apps/morro-digital-platform/src/assistant/assistant-v1-intelligence-adapter.test.ts",
      "apps/morro-digital-platform/src/assistant/assistant-domain-i18n-integration.test.ts",
    ],
    business: [
      ...ownerBusinessPaths,
      "packages/content/src/public-projection.ts",
      "packages/content/src/public-projection.test.ts",
    ],
    "explore-marker-rendering": [
      "apps/morro-digital-platform/src/map/public-place-catalog-presentation.ts",
      "apps/morro-digital-platform/src/map/explore-location-actions-v1.ts",
      "apps/morro-digital-platform/src/map/explore-location-actions-v1.test.ts",
    ],
    "entry-css-runtime": [
      "apps/morro-digital-platform/public/design-system-v2.css",
    ],
    payments: [
      "apps/morro-digital-platform/public/ticketing.js",
      "apps/morro-digital-platform/public/tickets.html",
      "apps/morro-digital-platform/public/tour-booking.html",
      "apps/morro-digital-platform/public/experience.js",
    ],
    "destination-public-ui": [
      "apps/morro-digital-platform/src/map/public-place-map-client-v2.ts",
      "apps/morro-digital-platform/src/ux/tourist-experience-snapshot.test.ts",
      "apps/morro-digital-platform/src/ux/tourist-experience-snapshot.ts",
      editorialClientTest,
    ],
    "destination-scoped-public-place": [
      "apps/morro-digital-platform/tooling/catalog-platform-runtime.mjs",
      "apps/morro-digital-platform/tooling/public-place-catalog-presentation.test.mjs",
      "apps/morro-digital-platform/tooling/media-publication-snapshot.mjs",
      platformHarness,
      ...editorialAuthority,
    ],
  };
  const mapR7Paths = [
    "place-section-return",
    "detail-viewport-restorer",
    "detail-surface-lifecycle",
  ].flatMap((stem) =>
    [".ts", ".test.ts"].map(
      (suffix) => "apps/morro-digital-platform/src/map/" + stem + suffix,
    ),
  );
  const mapR7Domains = ["explore-marker-rendering", "assistant-shell-state"];
  const registered = mapR7Domains.some((domain) =>
    mapR7Paths.some((path) => after.domains[domain].paths.includes(path)),
  );
  const implemented = mapR7Paths.some((path) =>
    existsSync(new URL("../../" + path, import.meta.url)),
  );
  if (registered || implemented) {
    additions["explore-marker-rendering"].push(...mapR7Paths);
    additions["assistant-shell-state"] = mapR7Paths;
    for (const path of mapR7Paths) {
      const result = analyzeFiles([path]);
      assert.equal(result.classificationBlocked, false, path);
      assert.equal(result.risk, "HIGH", path);
      for (const domain of mapR7Domains) {
        assert.ok(result.domains.includes(domain), path);
        for (const suite of before.domains[domain].suites)
          assert.ok(result.suites.includes(suite), path);
      }
      assert.equal(result.needsBrowser, true);
      assert.equal(result.needsVisual, true);
      assert.equal(result.qualityProfile, "UI_BUGFIX_FAST");
      for (const alias of nearCollisions(path))
        assert.equal(analyzeFiles([alias]).classificationBlocked, true, alias);
    }
  }
  additions["explore-marker-rendering"].push(
    "apps/morro-digital-platform/src/map/place-bottom-sheet.ts",
    "apps/morro-digital-platform/src/map/explore-canonical-identity.ts",
    "apps/morro-digital-platform/src/map/explore-canonical-identity.test.ts",
    "apps/morro-digital-platform/src/map/explore-legacy-identity-projection.ts",
  );
  additions["assistant-conversation"].push(...detailAdapter);
  additions["explore-marker-rendering"].push(...editorialPoints);
  additions["destination-public-ui"].push(...detailAdapter, ...editorialPoints);
  additions.payments.push(commerceApi, ...commerceGate);
  additions["destination-host-isolation"].push(...commerceGate);
  const osmSourcePaths = [
    "tooling/render/osm-source-overlay-runtime.mjs",
    "tooling/ci/osm-source-overlay-runtime.test.mjs",
  ];
  additions["destination-host-isolation"].push(...osmSourcePaths);
  additions["destination-scoped-public-place"].push(...osmSourcePaths);

  additions.cicd.push(...releaseChecks);
  additions.database = releaseChecks;
  additions.payments.push(
    "apps/morro-digital-platform/public/ticketing.css",
    "apps/morro-digital-platform/src/ux/ticketing-v2-contract.test.ts",
    "apps/morro-digital-platform/tooling/commerce-api.test.mjs",
    "apps/morro-digital-platform/src/runtime/commerce-i18n.ts",
  );
  const authPolicyTest =
    "apps/morro-digital-platform/tooling/auth-api-admin-policy.test.mjs";
  additions["session-recovery-browser"] = [
    "dashboard/login.css",
    authPolicyTest,
  ];
  const assistantPublishedPaths = [
    "apps/morro-digital-platform/src/assistant/assistant-published-destination-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-published-destination-adapter.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-residual-command-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-residual-command-adapter.test.ts",
  ];
  const controlCenterAuditPaths = [
    "apps/morro-digital-platform/tooling/admin-audit-runtime.mjs",
    "apps/morro-digital-platform/tooling/admin-audit-runtime.test.mjs",
    "services/analytics/src/control-center-audit.ts",
    "services/analytics/src/control-center-audit.test.ts",
  ];
  additions["assistant-conversation"].push(...assistantPublishedPaths);
  additions.auth = [authPolicyTest, ...controlCenterAuditPaths];
  additions["control-center"] = controlCenterAuditPaths;
  // These paths are registered at their exact positions, not appended.
  const positionalAdditions = {
    "assistant-conversation": {
      index: 14,
      paths: ["tests/browser/search-canonical-place-browser-contract.mjs"],
    },
    "staging-infra": {
      index: 10,
      paths: [
        "apps/morro-digital-platform/tooling/staging-predeploy.mjs",
        "apps/morro-digital-platform/tooling/staging-predeploy.test.mjs",
        "tooling/render/staging-auth-migrate.mjs",
        "tooling/render/staging-auth-migrate.test.mjs",
      ],
    },
  };
  additions["staging-infra"] = [];
  const restored = structuredClone(after);
  for (const [domain, paths] of Object.entries(additions)) {
    const expected = [...before.domains[domain].paths, ...paths];
    const insertion = positionalAdditions[domain];
    if (insertion) {
      expected.splice(insertion.index, 0, ...insertion.paths);
      restored.domains[domain].paths.splice(
        insertion.index,
        insertion.paths.length,
      );
    }
    assert.deepEqual(after.domains[domain].paths, expected);
    restored.domains[domain].paths = restored.domains[domain].paths.filter(
      (path) => !paths.includes(path),
    );
  }
  assert.deepEqual(restored.domains["commerce-restaurant-reservation"], {
    risk: "CRITICAL",
    paths: ["services/commerce/src/mysql-restaurant-reservation-repository.ts"],
    suites: ["quality.yml"],
    needsBrowser: false,
    needsVisual: false,
    needsDatabase: true,
  });
  delete restored.domains["commerce-restaurant-reservation"];
  delete restored.domains["control-center-contextual-portals"];
  assert.deepEqual(restored, before);
});

test("Assistant published places and Control Center audit have exact impact coverage", () => {
  const assistant = [
    "apps/morro-digital-platform/src/assistant/assistant-published-destination-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-published-destination-adapter.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-residual-command-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-residual-command-adapter.test.ts",
  ];
  const audit = [
    "apps/morro-digital-platform/tooling/admin-audit-runtime.mjs",
    "apps/morro-digital-platform/tooling/admin-audit-runtime.test.mjs",
    "services/analytics/src/control-center-audit.ts",
    "services/analytics/src/control-center-audit.test.ts",
  ];
  for (const path of [...assistant, ...audit]) {
    const result = analyzeFiles([path]);
    assert.equal(result.classificationBlocked, false, path);
    assert.equal(result.needsBrowser, true, path);
    assert.equal(result.needsVisual, true, path);
    if (assistant.includes(path)) {
      assert.deepEqual(result.domains, ["assistant-conversation"], path);
      assert.equal(result.risk, "MEDIUM", path);
      assert.ok(
        result.suites.includes(
          "assistant-conversation-continuity-browser-contract.yml",
        ),
        path,
      );
    } else {
      assert.deepEqual(result.domains, ["auth", "control-center"], path);
      assert.equal(result.risk, "HIGH", path);
      assert.ok(
        result.suites.includes("control-center-browser-contract.yml"),
        path,
      );
      assert.ok(result.needsDatabase && result.needsFullSecurity, path);
    }
    for (const alias of [path + ".bak", path + "/nested.ts"])
      assert.equal(analyzeFiles([alias]).classificationBlocked, true, alias);
  }
});

const manualImpactCases = [
  {
    domain: "explore-marker-rendering",
    paths: [
      "apps/morro-digital-platform/src/map/explore-location-actions-v1.ts",
      "apps/morro-digital-platform/src/map/explore-location-actions-v1.test.ts",
      "apps/morro-digital-platform/src/map/place-bottom-sheet.ts",
    ],
    reference: "apps/morro-digital-platform/src/map/explore-marker-grouping.ts",
    risk: "HIGH",
    suites: ["place-explore-v2-visual-regression.yml"],
    expected: {
      needsBrowser: true,
      needsVisual: true,
      needsDatabase: false,
      needsDependencyAudit: false,
      needsFullSecurity: false,
      needsFullRegression: false,
      qualityProfile: "UI_BUGFIX_FAST",
    },
  },
  {
    domain: "entry-css-runtime",
    paths: ["apps/morro-digital-platform/public/design-system-v2.css"],
    reference: "apps/morro-digital-platform/src/map/feature-styles.ts",
    risk: "HIGH",
    suites: [
      "home-discover-manual-conformance.yml",
      "home-first-run-browser-regression.yml",
      "morro-performance-budget.yml",
      "morro-runtime-startup-performance.yml",
      "navigation-accessibility-baseline.yml",
      "navigation-turn-by-turn-parity.yml",
      "place-explore-v2-visual-regression.yml",
      "pwa-offline-browser-contract.yml",
    ],
    expected: {
      needsBrowser: true,
      needsVisual: true,
      needsDatabase: false,
      needsDependencyAudit: false,
      needsFullSecurity: false,
      needsFullRegression: false,
      qualityProfile: "UI_BUGFIX_FAST",
    },
  },
  {
    domain: "payments",
    paths: [
      "apps/morro-digital-platform/public/ticketing.js",
      "apps/morro-digital-platform/public/tickets.html",
      "apps/morro-digital-platform/public/tour-booking.html",
      "apps/morro-digital-platform/public/experience.js",
    ],
    reference: "apps/morro-digital-platform/tooling/ticketing-api.mjs",
    risk: "CRITICAL",
    suites: [
      "commerce-browser-regression.yml",
      "payments-browser-checkout-contract.yml",
    ],
    expected: {
      needsBrowser: true,
      needsVisual: true,
      needsDatabase: true,
      needsDependencyAudit: true,
      needsFullSecurity: true,
      needsFullRegression: true,
      qualityProfile: "DEEP_PROOF",
    },
  },
  {
    domain: "ux-text-voice",
    paths: [
      "apps/morro-digital-platform/src/layouts/app-shell.contract.test.ts",
    ],
    reference: "apps/morro-digital-platform/src/layouts/app-shell.ts",
    risk: "HIGH",
    suites: ["home-discover-manual-conformance.yml"],
    expected: { needsBrowser: true, needsVisual: true, needsDatabase: false },
  },
];

const manualImpactAliases = (path) => {
  const separator = path.lastIndexOf("/");
  const directory = path.slice(0, separator + 1);
  const basename = path.slice(separator + 1);
  return [
    `${path}.bak`,
    `${path}.old`,
    `${path}/nested`,
    `${directory}homonym-${basename}`,
  ];
};

test("manual map visual and commerce paths are exact and retain proof floors", () => {
  for (const definition of manualImpactCases) {
    for (const path of definition.paths) {
      const decision = analyzeFiles([path]);
      assert.equal(decision.classificationBlocked, false, path);
      assert.deepEqual(decision.unknownFiles, [], path);
      assert.deepEqual(decision.domains, [definition.domain], path);
      assert.equal(decision.risk, definition.risk, path);
      assert.deepEqual(decision.suites, definition.suites, path);
      for (const [key, value] of Object.entries(definition.expected))
        assert.equal(decision[key], value, `${path}:${key}`);

      for (const alias of manualImpactAliases(path)) {
        const rejected = analyzeFiles([alias]);
        assert.equal(rejected.classificationBlocked, true, alias);
        assert.deepEqual(rejected.unknownFiles, [alias], alias);
        assert.deepEqual(rejected.domains, [], alias);
      }
    }
  }
});

test("manual exact paths compose with existing files without changing gates", () => {
  for (const definition of manualImpactCases) {
    for (const path of definition.paths) {
      const single = analyzeFiles([path]);
      const composed = analyzeFiles([path, definition.reference]);
      const { files: singleFiles, ...singleDecision } = single;
      const { files: composedFiles, ...composedDecision } = composed;
      assert.deepEqual(composedDecision, singleDecision, path);
      assert.deepEqual(singleFiles, [path]);
      assert.deepEqual(composedFiles, [path, definition.reference]);
    }
  }

  const existingI18n = analyzeFiles([
    "apps/morro-digital-platform/src/map/explore-v1-i18n.test.ts",
  ]);
  const composedI18n = analyzeFiles([
    "apps/morro-digital-platform/src/map/explore-v1-i18n.test.ts",
    manualImpactCases[0].paths[0],
  ]);
  assert.ok(
    composedI18n.domains.includes("discover-controls-and-filter-labels"),
  );
  assert.ok(composedI18n.domains.includes("explore-marker-rendering"));
  for (const key of [
    "needsBrowser",
    "needsVisual",
    "needsDatabase",
    "needsDependencyAudit",
    "needsFullSecurity",
    "needsFullRegression",
    "qualityProfile",
  ])
    assert.equal(composedI18n[key], existingI18n[key], `i18n:${key}`);
});

test("contextual portal impact preserves critical proof floors and exact boundaries", () => {
  const paths = [
    "apps/morro-digital-platform/public/portal-admin-entry.js",
    "apps/morro-digital-platform/public/portal-admin-surface.js",
    "apps/morro-digital-platform/public/portal-admin-surface.d.ts",
    "apps/control-center/public/control-center-portal-actions.js",
    "apps/morro-digital-platform/src/business-dashboard-entry.ts",
    "apps/morro-digital-platform/src/affiliate-portal-entry.ts",
    "apps/morro-digital-platform/tooling/admin-domain-adapters.mjs",
    "apps/morro-digital-platform/tooling/admin-domain-adapters.test.mjs",
    "apps/morro-digital-platform/tooling/affiliate-admin-runtime.mjs",
    "apps/morro-digital-platform/tooling/portal-read-authority.mjs",
    "apps/morro-digital-platform/tooling/portal-read-authority.test.mjs",
    "services/affiliates/src/affiliate-admin-query-service.ts",
    "services/affiliates/src/affiliate-admin-query-service.test.ts",
    "services/affiliates/src/commercial-mysql-integration.test.ts",
    "apps/morro-digital-platform/tooling/portal-business-operations.mjs",
    "apps/morro-digital-platform/tooling/portal-business-operations.test.mjs",
  ];
  for (const path of paths) {
    const report = analyzeFiles([path]);
    assert.ok(
      report.domains.includes("control-center-contextual-portals"),
      path,
    );
    assert.equal(report.classificationBlocked, false, path);
    assert.equal(report.risk, "CRITICAL", path);
    assert.equal(report.qualityProfile, "DEEP_PROOF", path);
    for (const key of [
      "needsBrowser",
      "needsVisual",
      "needsDatabase",
      "needsFullSecurity",
    ])
      assert.equal(report[key], true, path);
    for (const suite of [
      "control-center-browser-contract.yml",
      "control-center-affiliates-contract.yml",
      "commerce-browser-regression.yml",
    ])
      assert.ok(report.suites.includes(suite), path);
    for (const alias of nearCollisions(path))
      assert.ok(
        !analyzeFiles([alias]).domains.includes(
          "control-center-contextual-portals",
        ),
        alias,
      );
  }
});

test("Trivy exception policy is exact-path critical security impact", () => {
  const path = ".trivyignore.yaml";
  const report = analyzeFiles([path]);
  assert.equal(report.classificationBlocked, false);
  assert.deepEqual(report.unknownFiles, []);
  assert.ok(report.domains.includes("cicd"));
  assert.equal(report.risk, "CRITICAL");
  assert.equal(report.qualityProfile, "DEEP_PROOF");
  assert.equal(report.needsFullSecurity, true);
  assert.ok(report.suites.includes("security-scanning.yml"));
  for (const alias of [path + ".backup", path + "/child", ".trivyignore.yml"]) {
    const rejected = analyzeFiles([alias]);
    assert.equal(rejected.classificationBlocked, true, alias);
    assert.deepEqual(rejected.unknownFiles, [alias]);
  }
});

for (const file of [...editorialAuthority, editorialClientTest]) {
  test("editorial catalog authority and impact: " + file, () => {
    const registry = JSON.parse(
      readFileSync(
        new URL("../../.morro/ownership.json", import.meta.url),
        "utf8",
      ),
    );
    const owners = (path) =>
      registry.domains
        .filter((d) =>
          d.pathPrefixes.some((p) => matchesOwnershipPath(path, p)),
        )
        .map((d) => d.id);
    const ui = file === editorialClientTest;
    const domain = ui
      ? "destination-public-ui"
      : "destination-scoped-public-place";
    const result = analyzeFiles([file]);
    assert.equal(result.classificationBlocked, false);
    assert.deepEqual(owners(file), [ui ? "map" : "auth"]);
    assert.deepEqual(result.domains, [domain]);
    assert.equal(result.risk, "CRITICAL");
    assert.equal(result.qualityProfile, "DEEP_PROOF");
    assert.ok(result.needsFullRegression && result.needsFullSecurity);
    assert.ok(result.needsBrowser && result.needsDatabase);
    if (ui) assert.equal(result.needsVisual, true);
    assert.ok(result.suites.includes("itacare-product-candidate-proof.yml"));
    for (const alias of nearCollisions(file)) {
      assert.equal(analyzeFiles([alias]).classificationBlocked, true, alias);
      if (!ui) assert.deepEqual(owners(alias), [], alias);
    }
  });
}

const platformRoot = "apps/morro-digital-platform/";
const pair = (stem, ext) =>
  [stem + "." + ext, stem + ".test." + ext].map((name) => platformRoot + name);
const detailAdapter = pair(
  "src/assistant/assistant-place-details-adapter",
  "ts",
);
const editorialPoints = pair("src/map/editorial-place-presentation", "ts");
const commerceGate = pair("tooling/destination-commerce-gate", "mjs");
const commerceApi = platformRoot + "tooling/commerce-api.mjs";
const releaseChecks = [
  ...pair("tooling/production-database-predeploy", "mjs"),
  platformRoot + "tooling/production-runtime-database-predeploy.test.mjs",
  "tooling/release/production-twin-certificate.mjs",
  "tooling/release/production-twin-certification.sh",
];
const paymentApis = [
  "payments-api",
  "payments-card-api",
  "payments-subscription-api",
].map((name) => platformRoot + "tooling/" + name + ".mjs");
const navigationBootstrap =
  platformRoot + "src/navigation/navigation-session-bootstrap.ts";
for (const [paths, owner, domains] of [
  [detailAdapter, "map", ["assistant-conversation", "destination-public-ui"]],
  [
    editorialPoints,
    "map",
    ["explore-marker-rendering", "destination-public-ui"],
  ],
  [[commerceApi], "commerce", ["payments"]],
  [commerceGate, "commerce", ["payments", "destination-host-isolation"]],
  [releaseChecks, "ci-release", ["cicd", "database"]],
  [paymentApis, "payments", ["payments"]],
  [[navigationBootstrap], "map", ["navigation"]],
]) {
  for (const file of paths)
    test("scoped coverage: " + file, () => {
      const registry = JSON.parse(
        readFileSync(
          new URL("../../.morro/ownership.json", import.meta.url),
          "utf8",
        ),
      );
      const owners = (path) =>
        registry.domains
          .filter((d) =>
            d.pathPrefixes.some((prefix) => matchesOwnershipPath(path, prefix)),
          )
          .map((d) => d.id);
      const report = analyzeFiles([file]);
      assert.deepEqual(owners(file), [owner]);
      assert.equal(report.classificationBlocked, false);
      assert.deepEqual(report.domains, domains);
      const navigation = file === navigationBootstrap;
      assert.equal(report.risk, navigation ? "MEDIUM" : "CRITICAL");
      assert.equal(
        report.qualityProfile,
        navigation ? "UI_BUGFIX_FAST" : "DEEP_PROOF",
      );
      if (!navigation)
        assert.ok(
          report.needsFullRegression &&
            report.needsFullSecurity &&
            report.needsDatabase,
        );
      if (owner !== "ci-release") assert.ok(report.needsBrowser);
      if (owner === "map") assert.ok(report.needsVisual);
      for (const alias of nearCollisions(file)) {
        if (paths !== editorialPoints)
          assert.deepEqual(owners(alias), [], alias);
        if (!navigation && paths !== paymentApis)
          assert.equal(
            analyzeFiles([alias]).classificationBlocked,
            true,
            alias,
          );
      }
    });
}

test("pilot scopes retain exact owners and risk boundaries", () => {
  const ownership = JSON.parse(
    readFileSync(
      new URL("../../.morro/ownership.json", import.meta.url),
      "utf8",
    ),
  );
  const risk = JSON.parse(
    readFileSync(
      new URL("../../.morro/risk-policy.json", import.meta.url),
      "utf8",
    ),
  );
  const owners = (path) =>
    ownership.domains
      .filter((d) =>
        d.pathPrefixes.some((prefix) => matchesOwnershipPath(path, prefix)),
      )
      .map((d) => d.id);
  for (const [path, owner, domains, level, profile, native, exactImpact] of [
    [
      "apps/morro-digital-platform/src/assistant/assistant-conversation-orchestrator.ts",
      "map",
      ["assistant-conversation"],
      "MEDIUM",
      "UI_BUGFIX_FAST",
      true,
      false,
    ],
    [
      "apps/morro-digital-platform/src/assistant/assistant-conversation-orchestrator.test.ts",
      "map",
      ["assistant-conversation"],
      "MEDIUM",
      "UI_BUGFIX_FAST",
      true,
      false,
    ],
    [
      "dashboard/login.css",
      "auth",
      ["session-recovery-browser"],
      "CRITICAL",
      "DEEP_PROOF",
      false,
      true,
    ],
    [
      "apps/morro-digital-platform/src/business-dashboard-client.ts",
      "auth",
      ["business"],
      "HIGH",
      "DB_BUGFIX_FAST",
      false,
      false,
    ],
    [
      "apps/morro-digital-platform/src/business-dashboard-surface.ts",
      "auth",
      ["business"],
      "HIGH",
      "DB_BUGFIX_FAST",
      false,
      false,
    ],
    [
      "apps/morro-digital-platform/public/ticketing.css",
      "map",
      ["payments"],
      "CRITICAL",
      "DEEP_PROOF",
      true,
      true,
    ],
    [
      "apps/morro-digital-platform/src/ux/ticketing-v2-contract.test.ts",
      "ticketing",
      ["payments"],
      "CRITICAL",
      "DEEP_PROOF",
      false,
      true,
    ],
    [
      "packages/destinations/src/index.ts",
      "auth",
      ["destination-host-isolation"],
      "CRITICAL",
      "DEEP_PROOF",
      false,
      true,
    ],
    [
      "apps/morro-digital-platform/tooling/auth-api-admin-policy.test.mjs",
      "auth",
      ["session-recovery-browser", "auth"],
      "CRITICAL",
      "DEEP_PROOF",
      false,
      true,
    ],
    [
      "apps/morro-digital-platform/tooling/commerce-api.test.mjs",
      "commerce",
      ["payments"],
      "CRITICAL",
      "DEEP_PROOF",
      false,
      true,
    ],
    [
      "apps/morro-digital-platform/src/runtime/commerce-i18n.ts",
      "commerce",
      ["payments"],
      "CRITICAL",
      "DEEP_PROOF",
      true,
      true,
    ],
  ]) {
    assert.deepEqual(owners(path), [owner], path);
    const result = analyzeFiles([path]);
    assert.equal(result.classificationBlocked, false, path);
    assert.deepEqual(result.domains, domains, path);
    assert.equal(result.risk, level, path);
    assert.equal(result.qualityProfile, profile, path);
    assert.equal(ordinaryPrScope([path], risk, ownership), native, path);
    if (level === "CRITICAL") {
      assert.ok(result.needsFullRegression, path);
      assert.ok(result.needsDatabase && result.needsFullSecurity, path);
      assert.ok(result.needsBrowser && result.needsVisual, path);
      assert.ok(result.needsDependencyAudit, path);
    }
    for (const alias of nearCollisions(path)) {
      const aliasOwners = path.endsWith("/ticketing.css") ? ["map"] : [];
      assert.deepEqual(owners(alias), aliasOwners, alias);
      if (exactImpact) {
        assert.equal(analyzeFiles([alias]).classificationBlocked, true, alias);
      }
    }
  }
});

test("OSM discovery runtime and unit tests have exact critical destination impact", () => {
  const runtime = "tooling/render/osm-source-overlay-runtime.mjs";
  const unit = "tooling/ci/osm-source-overlay-runtime.test.mjs";
  for (const path of [runtime, unit]) {
    const p = analyzeFiles([path]);
    assert.equal(p.classificationBlocked, false, path);
    assert.equal(p.risk, "CRITICAL", path);
    assert.equal(p.qualityProfile, "DEEP_PROOF", path);
    assert.ok(p.suites.includes("itacare-product-candidate-proof.yml"), path);
  }
  for (const alias of [
    runtime + ".bak",
    runtime + "x",
    "tooling/render/osm-source-overlay-mock.mjs",
  ])
    assert.equal(analyzeFiles([alias]).classificationBlocked, true, alias);
});
