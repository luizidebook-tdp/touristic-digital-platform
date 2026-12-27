import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildChangeEnvelope } from "../mdctl/change-envelope.mjs";
import { assertOwnershipCoverage } from "../ci/local-fast-gate.mjs";
import { matchesOwnershipPath } from "./ownership-path.mjs";

const exact = "packages/design-system/package.json";
const operationalDocumentRisks = [
  ["docs/engineering/MORRO_ENGINEERING_FABRIC.md", "high"],
  ["docs/engineering/MORRO_ENGINEERING_FABRIC_V2.md", "high"],
  ["docs/operations/workspace-lifecycle.md", "high"],
  ["docs/operations/PRODUCTION-RELEASE-READINESS.md", "critical"],
  ["docs/operations/PRODUCTION-GO-CHECKLIST.md", "critical"],
];

test("operational documents have exact ownership and explicit risk without widening other owners", () => {
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const risk = JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"));
  const owners = (file, registry) =>
    registry.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  const documents = operationalDocumentRisks.map(([path]) => path);
  for (const [file, level] of operationalDocumentRisks) {
    assert.deepEqual(owners(file, canonical), ["ci-release"], file);
    assert.deepEqual(assertOwnershipCoverage([file], canonical), {
      covered: 1,
    });
    assert.ok(risk[level + "Paths"].includes(file), file);
    for (const alias of [
      file + ".backup",
      file + "/nested.md",
      file.replace(/\.md$/u, "-other.md"),
    ]) {
      assert.deepEqual(owners(alias, canonical), [], alias);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/u,
      );
    }
  }
  const before = structuredClone(canonical);
  before.domains.find((domain) => domain.id === "ci-release").pathPrefixes =
    before.domains
      .find((domain) => domain.id === "ci-release")
      .pathPrefixes.filter((path) => !documents.includes(path));
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  for (const file of tracked.filter((path) => !documents.includes(path)))
    assert.deepEqual(owners(file, canonical), owners(file, before), file);
  assert.deepEqual(
    canonical.domains.find((domain) => domain.id === "auth").contracts,
    ["platform-authz"],
  );
  assert.equal(risk.semanticRiskFloor["platform-authz"], "critical");
  assert.equal(risk.semanticRiskFloor["verified-payment-outcome"], "critical");
  assert.equal(risk.semanticRiskFloor["ticket-fulfillment"], "critical");
});

const controlCenterKeyboardPaths = [
  "apps/control-center/public/control-center-business-cms.js",
  "apps/morro-digital-platform/src/ux/control-center-business-cms-contract.test.ts",
  "apps/morro-digital-platform/tooling/control-center-accessibility-browser-contract.mjs",
  "apps/morro-digital-platform/tooling/control-center-business-cms-browser-contract.mjs",
];

test("Control Center keyboard ownership is exact and preserves auth authority", () => {
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const owners = (file, registry) =>
    registry.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  for (const file of controlCenterKeyboardPaths) {
    assert.deepEqual(owners(file, canonical), ["auth"], file);
    assert.deepEqual(assertOwnershipCoverage([file], canonical), {
      covered: 1,
    });
    for (const alias of [
      file + ".backup",
      file + "/nested.js",
      file.replace(/\.(js|mjs|cjs|ts)$/u, "-other.$1"),
    ]) {
      assert.deepEqual(owners(alias, canonical), [], alias);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/u,
      );
    }
  }
  assert.deepEqual(
    owners("apps/control-center/public/control-center.js", canonical),
    ["auth"],
  );
  assert.deepEqual(
    canonical.domains.find((domain) => domain.id === "auth").contracts,
    ["platform-authz"],
  );
  assert.equal(
    JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"))
      .semanticRiskFloor["platform-authz"],
    "critical",
  );
  const before = structuredClone(canonical);
  before.domains.find((domain) => domain.id === "auth").pathPrefixes =
    before.domains
      .find((domain) => domain.id === "auth")
      .pathPrefixes.filter(
        (path) => !controlCenterKeyboardPaths.includes(path),
      );
  for (const file of execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)) {
    if (!controlCenterKeyboardPaths.includes(file))
      assert.deepEqual(owners(file, canonical), owners(file, before), file);
  }
});

const controlCenterRoutingPaths = [
  "apps/morro-digital-platform/tooling/control-center-home-overview-v1-browser-contract.cjs",
  "apps/morro-digital-platform/tooling/control-center-visual-golden-v1-browser-contract.cjs",
  "apps/control-center/public/control-center-home-overview-v1.js",
  "apps/control-center/public/control-center-shell-v1.js",
  "apps/control-center/public/control-center-route.js",
  "apps/morro-digital-platform/src/ux/control-center-shell-sidebar-v1-contract.test.ts",
];

test("Control Center Home and routing ownership is exact and preserves auth authority", () => {
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const owners = (file, registry) =>
    registry.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  for (const file of controlCenterRoutingPaths) {
    assert.deepEqual(owners(file, canonical), ["auth"], file);
    assert.deepEqual(assertOwnershipCoverage([file], canonical), {
      covered: 1,
    });
    for (const alias of [
      file + ".backup",
      file + "/nested.js",
      file.replace(/\.(js|mjs|cjs|ts)$/u, "-other.$1"),
    ]) {
      assert.deepEqual(owners(alias, canonical), [], alias);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/u,
      );
    }
  }
  assert.deepEqual(
    owners("apps/control-center/public/control-center.js", canonical),
    ["auth"],
  );
  assert.deepEqual(
    canonical.domains.find((domain) => domain.id === "auth").contracts,
    ["platform-authz"],
  );
  assert.equal(
    JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"))
      .semanticRiskFloor["platform-authz"],
    "critical",
  );
  const before = structuredClone(canonical);
  before.domains.find((domain) => domain.id === "auth").pathPrefixes =
    before.domains
      .find((domain) => domain.id === "auth")
      .pathPrefixes.filter((path) => !controlCenterRoutingPaths.includes(path));
  for (const file of execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)) {
    if (!controlCenterRoutingPaths.includes(file))
      assert.deepEqual(owners(file, canonical), owners(file, before), file);
  }
});

const directory = "tooling/ci/";
const ownership = {
  domains: [{ id: "ci-release", pathPrefixes: [exact, directory] }],
};
const riskPolicy = {
  ...JSON.parse(
    readFileSync(
      new URL("../../.morro/risk-policy.json", import.meta.url),
      "utf8",
    ),
  ),
  criticalPaths: [],
  highPaths: ["tooling/"],
  lowExtensions: [".md"],
  semanticRiskFloor: {},
};
const graph = {
  contracts: {
    "boundary-fixture": { owners: ["ci-release"], consumers: ["consumer"] },
  },
};
const template = JSON.parse(
  readFileSync(
    new URL("../../.morro/changesets/MD-TDP-V32-OPT-001.json", import.meta.url),
    "utf8",
  ),
);
const cases = [
  [exact, true],
  ["tooling/ci/subdir/proof.mjs", true],
  [exact + ".backup", false],
  [exact + "x", false],
  [exact + "-old", false],
  [exact + "/child", false],
  ["packages/design-system/package.jsonc", false],
  ["packages/design-system-extra/package.json", false],
  ["packages/design-system/package.JSON", false],
  ["packages/design-system-copy/package.json", false],
  ["tooling/ci-other/proof.mjs", false],
  ["tooling/civil/proof.mjs", false],
];
function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
function fixture(path, policy = { ownership, riskPolicy, graph }) {
  const root = mkdtempSync(join(tmpdir(), "tdp-ownership-boundary-"));
  const write = (path, value) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, value);
  };
  try {
    git(root, "init", "-q");
    git(root, "config", "user.name", "Boundary fixture");
    git(root, "config", "user.email", "boundary@example.invalid");
    write(".morro/ownership.json", JSON.stringify(policy.ownership));
    write(".morro/risk-policy.json", JSON.stringify(policy.riskPolicy));
    write(".morro/contract-graph.json", JSON.stringify(policy.graph));
    git(root, "add", ".");
    git(
      root,
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture baseline",
    );
    const base = git(root, "rev-parse", "HEAD");
    write(path, "{}\n");
    git(root, "add", "--", path);
    git(
      root,
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture changed path",
    );
    return { root, base };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
for (const [path, owned] of cases) {
  test("ownership consumers agree: " + path, async (t) => {
    const { root, base } = fixture(path);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const expected = owned ? ["ci-release"] : [];
    const run = (script, args) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [fileURLToPath(new URL(script, import.meta.url)), ...args],
          { cwd: root, encoding: "utf8" },
        ),
      );
    await t.test(
      "planning respects exact file and directory boundaries",
      () => {
        const report = run("./plan-change.mjs", [
          "--base",
          base,
          "--head",
          "HEAD",
        ]);
        assert.deepEqual(report.changedFiles, [path]);
        assert.deepEqual(report.ownedDomains, expected);
        assert.deepEqual(
          report.touchedContracts,
          owned ? ["boundary-fixture"] : [],
        );
        assert.deepEqual(
          report.impactedDomains,
          owned ? ["ci-release", "consumer"] : [],
        );
      },
    );
    await t.test("impact respects exact file and directory boundaries", () => {
      const report = run("./compute-impact.mjs", [base]);
      assert.deepEqual(report.files, [path]);
      assert.deepEqual(report.ownedDomains, expected);
      assert.deepEqual(
        report.touchedContracts,
        owned ? ["boundary-fixture"] : [],
      );
      assert.deepEqual(
        report.impactedDomains,
        owned ? ["ci-release", "consumer"] : [],
      );
    });
    await t.test("envelope fails closed for unmapped aliases", () => {
      const changeSet = {
        ...structuredClone(template),
        id: "MD-OWNERSHIP-BOUNDARY-FIXTURE",
        objective: "ownership-boundary-regression",
        baseSha: base,
        branch: "fix/ownership-boundary-fixture",
        state: "IMPLEMENTING",
        risk: "high",
        owns: { paths: [path], contracts: [] },
        dependencies: [],
      };
      const build = () =>
        buildChangeEnvelope({
          rootCause: "prefix collision",
          semanticImpact: "incorrect ownership attribution",
          probablePaths: [path],
          changeSet,
          ownership,
          riskPolicy,
        });
      if (owned) assert.deepEqual(build().ownershipDomains, expected);
      else assert.throws(build, /CHANGE_ENVELOPE_OWNERSHIP_UNMAPPED/u);
    });
    await t.test("admission keeps its exact-file boundary", () => {
      if (owned)
        assert.deepEqual(assertOwnershipCoverage([path], ownership), {
          covered: 1,
        });
      else
        assert.throws(
          () => assertOwnershipCoverage([path], ownership),
          /FAST_GATE_OWNERSHIP_UNCOVERED/u,
        );
    });
  });
}

for (const [path, expectedRisk] of operationalDocumentRisks) {
  test(
    "operational document consumers retain the registered risk: " + path,
    (t) => {
      const policy = {
        ownership: JSON.parse(readFileSync(".morro/ownership.json", "utf8")),
        riskPolicy: JSON.parse(readFileSync(".morro/risk-policy.json", "utf8")),
        graph: JSON.parse(readFileSync(".morro/contract-graph.json", "utf8")),
      };
      const { root, base } = fixture(path, policy);
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const run = (script, args) =>
        JSON.parse(
          execFileSync(
            process.execPath,
            [fileURLToPath(new URL(script, import.meta.url)), ...args],
            { cwd: root, encoding: "utf8" },
          ),
        );
      const planned = run("./plan-change.mjs", [
        "--base",
        base,
        "--head",
        "HEAD",
      ]);
      assert.deepEqual(planned.changedFiles, [path]);
      assert.deepEqual(planned.ownedDomains, ["ci-release"]);
      assert.equal(planned.risk, expectedRisk);
      assert.deepEqual(
        planned.requiredEvidence,
        policy.riskPolicy.levels[expectedRisk].required,
      );
      const impact = run("./compute-impact.mjs", [base]);
      assert.deepEqual(impact.files, [path]);
      assert.deepEqual(impact.ownedDomains, ["ci-release"]);
      const changeSet = {
        ...structuredClone(template),
        id: "MD-OPERATIONAL-DOCUMENT-BOUNDARY-FIXTURE",
        objective: "operational-document-risk-regression",
        baseSha: base,
        branch: "fix/operational-document-boundary-fixture",
        state: "IMPLEMENTING",
        risk: "low",
        owns: { paths: [path], contracts: [] },
        dependencies: [],
      };
      const envelope = buildChangeEnvelope({
        rootCause: "operational document was outside the ownership catalog",
        semanticImpact: "control policy must retain its declared risk floor",
        probablePaths: [path],
        changeSet,
        ownership: policy.ownership,
        riskPolicy: policy.riskPolicy,
      });
      assert.deepEqual(envelope.ownershipDomains, ["ci-release"]);
      assert.equal(envelope.riskFloor, expectedRisk);
    },
  );
}

test("assistant and text voice UX ownership uses exact map literals", () => {
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const paths = [
    "apps/morro-digital-platform/src/development/leaflet-compatibility-sdk.ts",
    "apps/morro-digital-platform/src/development/mapbox-sdk.ts",
    "apps/morro-digital-platform/src/development/mapbox-sdk.test.ts",
    "apps/morro-digital-platform/src/browser-entry.ts",
    "apps/morro-digital-platform/src/navigation/browser-navigation-runtime-install.ts",
    "apps/morro-digital-platform/src/navigation/browser-navigation-runtime-install.test.ts",
    "apps/morro-digital-platform/src/navigation/navigation-event-state-snapshot.test.ts",
    "apps/morro-digital-platform/src/navigation/navigation-session-bootstrap.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-ui-state.ts",
    "apps/morro-digital-platform/src/assistant/browser-assistant-runtime.ts",
    "apps/morro-digital-platform/src/assistant/assistant-shell-ui.ts",
    "apps/morro-digital-platform/src/assistant/assistant-shell-ui.test.ts",
    "apps/morro-digital-platform/src/layouts/app-shell.ts",
    "apps/morro-digital-platform/src/ux/home-discover-manual-conformance.test.ts",
    "apps/morro-digital-platform/tooling/home-discover-manual-conformance.mjs",
  ];
  const owners = (file, registry) =>
    registry.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  for (const path of paths) {
    assert.deepEqual(owners(path, canonical), ["map"], path);
    assert.deepEqual(assertOwnershipCoverage([path], canonical), {
      covered: 1,
    });
    for (const alias of [path + ".backup", path + "/nested.ts"]) {
      assert.deepEqual(owners(alias, canonical), []);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/,
      );
    }
  }
  const crmPaths = [
    "packages/crm/src/authorization.ts",
    "packages/crm/src/authorization.test.ts",
    "services/crm/src/contracts-http-transport.ts",
    "services/crm/src/followups-http-transport.ts",
    "services/crm/src/lead-detail-http-transport.ts",
    "services/crm/src/leads-http-transport.ts",
    "services/crm/src/meetings-http-transport.ts",
    "services/crm/src/proposals-http-transport.ts",
    "services/crm/src/referrals-http-transport.ts",
    "services/crm/src/trials-http-transport.ts",
    "services/crm/src/trials-http-transport.test.ts",
    "services/crm/src/referrals-http-transport.test.ts",
    "services/crm/src/crm-auth-composition.test.mjs",
    "services/crm/vitest.config.mjs",
  ];
  for (const path of crmPaths) {
    assert.deepEqual(owners(path, canonical), ["auth"], path);
    assert.deepEqual(assertOwnershipCoverage([path], canonical), {
      covered: 1,
    });
    for (const alias of [path + ".backup", path + "/nested.ts"]) {
      assert.deepEqual(owners(alias, canonical), []);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/,
      );
    }
  }
  assert.ok(
    canonical.domains
      .find((domain) => domain.id === "auth")
      .contracts.includes("platform-authz"),
  );
  const before = structuredClone(canonical);
  before.domains.find((domain) => domain.id === "auth").pathPrefixes =
    before.domains
      .find((domain) => domain.id === "auth")
      .pathPrefixes.filter((path) => !crmPaths.includes(path));
  before.domains.find((domain) => domain.id === "map").pathPrefixes =
    before.domains
      .find((domain) => domain.id === "map")
      .pathPrefixes.filter((path) => !paths.includes(path));
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  for (const path of tracked.filter(
    (path) => !paths.includes(path) && !crmPaths.includes(path),
  )) {
    assert.deepEqual(
      owners(path, canonical),
      owners(path, before),
      `unrelated ownership changed: ${path}`,
    );
  }
  assert.deepEqual(
    owners(
      "apps/morro-digital-platform/public/tourist-shell-v2.css",
      canonical,
    ),
    ["map"],
  );
});

test("pending UX CRM affiliate and gesture ownership stays exact and preserves auth contract", () => {
  const additions = {
    map: [
      "apps/morro-digital-platform/src/ux/manual-visual-conformance-authority.test.ts",
      "apps/morro-digital-platform/src/home/home-discover-navigation.ts",
      "apps/morro-digital-platform/src/home/manual-place-search.ts",
      "apps/morro-digital-platform/src/home/manual-place-search.test.ts",
      "apps/morro-digital-platform/src/ux/tour-wave-d-contract.test.ts",
      "apps/morro-digital-platform/tooling/wave-a-discover-convergence.mjs",
      "apps/morro-digital-platform/tooling/wave-a-pan-gesture.mjs",
      "apps/morro-digital-platform/tooling/wave-a-pan-gesture.test.mjs",
    ],
    auth: [
      "packages/crm/src/ai-content-contract.test.ts",
      "packages/crm/src/contracts-boundary.test.ts",
      "packages/crm/src/followups-boundary.test.ts",
      "packages/crm/src/lead-detail-boundary.test.ts",
      "packages/crm/src/leads-boundary.test.ts",
      "packages/crm/src/meetings-boundary.test.ts",
      "packages/crm/src/metrics-boundary.test.ts",
      "packages/crm/src/proposals-boundary.test.ts",
      "packages/crm/src/referrals-boundary.test.ts",
      "packages/crm/src/trials-boundary.test.ts",
      "services/crm/src/contracts-http-transport.test.ts",
      "services/crm/src/followups-http-transport.test.ts",
      "services/crm/src/lead-detail-http-transport.test.ts",
      "services/crm/src/leads-http-transport.test.ts",
      "services/crm/src/meetings-http-transport.test.ts",
      "services/crm/src/metrics-http-transport.test.ts",
      "services/crm/src/proposals-http-transport.test.ts",
      "apps/morro-digital-platform/tooling/affiliates-api.mjs",
      "apps/morro-digital-platform/tooling/affiliates-api.test.mjs",
      "apps/morro-digital-platform/tooling/affiliate-portal-runtime-wiring.test.mjs",
    ],
  };
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const owners = (file, registry) =>
    registry.domains
      .filter((d) =>
        d.pathPrefixes.some((p) =>
          p.endsWith("/") ? file.startsWith(p) : file === p,
        ),
      )
      .map((d) => d.id);
  for (const [domain, paths] of Object.entries(additions))
    for (const file of paths) {
      assert.deepEqual(owners(file, canonical), [domain], file);
      assert.deepEqual(assertOwnershipCoverage([file], canonical), {
        covered: 1,
      });
      for (const alias of [
        file + ".backup",
        file + "/nested.ts",
        file.replace(/\.(mjs|ts)$/u, "-other.$1"),
      ]) {
        assert.deepEqual(owners(alias, canonical), [], alias);
        assert.throws(
          () => assertOwnershipCoverage([alias], canonical),
          /FAST_GATE_OWNERSHIP_UNCOVERED/,
        );
      }
    }
  assert.deepEqual(canonical.domains.find((d) => d.id === "auth").contracts, [
    "platform-authz",
  ]);
  assert.equal(
    JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"))
      .semanticRiskFloor["platform-authz"],
    "critical",
  );
  const before = structuredClone(canonical);
  for (const [domain, paths] of Object.entries(additions))
    before.domains.find((d) => d.id === domain).pathPrefixes = before.domains
      .find((d) => d.id === domain)
      .pathPrefixes.filter((p) => !paths.includes(p));
  const added = Object.values(additions).flat();
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  for (const file of tracked.filter((f) => !added.includes(f)))
    assert.deepEqual(owners(file, canonical), owners(file, before), file);
});

test("service lint, production predeploy and platform auth composition have distinct exact owners", () => {
  const additions = {
    "services/crm/eslint.config.mjs": "ci-release",
    "apps/morro-digital-platform/tooling/production-database-predeploy.mjs":
      "ci-release",
    "apps/morro-digital-platform/tooling/production-database-predeploy.test.mjs":
      "ci-release",
    "apps/morro-digital-platform/tooling/dev-server.mjs": "auth",
  };
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const owners = (file, registry) =>
    registry.domains
      .filter((d) =>
        d.pathPrefixes.some((p) =>
          p.endsWith("/") ? file.startsWith(p) : file === p,
        ),
      )
      .map((d) => d.id);
  for (const [file, owner] of Object.entries(additions)) {
    assert.deepEqual(owners(file, canonical), [owner], file);
    assert.deepEqual(assertOwnershipCoverage([file], canonical), {
      covered: 1,
    });
    for (const alias of [
      file + ".backup",
      file + "/nested.mjs",
      file.replace(".mjs", "-other.mjs"),
    ]) {
      assert.deepEqual(owners(alias, canonical), [], alias);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/,
      );
    }
  }
  assert.deepEqual(canonical.domains.find((d) => d.id === "auth").contracts, [
    "platform-authz",
  ]);
  assert.equal(
    JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"))
      .semanticRiskFloor["platform-authz"],
    "critical",
  );
  const before = structuredClone(canonical);
  for (const domain of before.domains)
    domain.pathPrefixes = domain.pathPrefixes.filter((p) => !(p in additions));
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  for (const file of tracked.filter((f) => !(f in additions)))
    assert.deepEqual(owners(file, canonical), owners(file, before), file);
});

const confirmedUxOwnerPaths = [
  "apps/morro-digital-platform/src/ux/navigation-tour-manual-conformance.test.ts",
  "apps/morro-digital-platform/src/home/home-discover-navigation.test.ts",
  "apps/morro-digital-platform/tooling/device-saved-itineraries-browser-contract.cjs",
  "apps/morro-digital-platform/src/weather/weather-widget.ts",
  "apps/morro-digital-platform/src/weather/weather-widget.test.ts",
  "apps/morro-digital-platform/src/weather/weather-i18n.ts",
  "apps/morro-digital-platform/src/weather/weather-i18n.test.ts",
  "apps/morro-digital-platform/src/weather/weather-forecast-modal.ts",
  "apps/morro-digital-platform/tooling/weather-v1-i18n-browser-parity.mjs",
  "apps/morro-digital-platform/src/pwa/pwa-contract.test.ts",
  "apps/morro-digital-platform/src/assistant/browser-assistant-runtime.test.ts",
];
test("confirmed UX runtime and proof files have exact map ownership", () => {
  const current = JSON.parse(
    readFileSync(
      new URL("../../.morro/ownership.json", import.meta.url),
      "utf8",
    ),
  );
  for (const path of confirmedUxOwnerPaths) {
    assert.doesNotThrow(() => assertOwnershipCoverage([path], current));
    assert.throws(() => assertOwnershipCoverage([path + ".bak"], current));
  }
});

test("grouped marker semantic consumers have exact map ownership", () => {
  const current = JSON.parse(
    readFileSync(
      new URL("../../.morro/ownership.json", import.meta.url),
      "utf8",
    ),
  );
  for (const path of [
    "apps/morro-digital-platform/src/assistant/assistant-menu-command-router.ts",
    "apps/morro-digital-platform/src/assistant/assistant-menu-command-router.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-contextual-state.ts",
    "apps/morro-digital-platform/src/assistant/assistant-contextual-state.test.ts",
    "apps/morro-digital-platform/src/ux/place-search-explore-v2-contract.test.ts",
  ]) {
    assert.doesNotThrow(() => assertOwnershipCoverage([path], current));
    for (const suffix of [".bak", "-other", "/child"])
      assert.throws(() => assertOwnershipCoverage([path + suffix], current));
  }
});

test("semantic explore analytics has narrow map ownership", () => {
  const current = JSON.parse(
    readFileSync(
      new URL("../../.morro/ownership.json", import.meta.url),
      "utf8",
    ),
  );
  for (const path of [
    "apps/morro-digital-platform/src/analytics/browser-analytics.ts",
    "apps/morro-digital-platform/src/analytics/browser-analytics.test.ts",
  ]) {
    assert.deepEqual(
      current.domains
        .filter((domain) => domain.pathPrefixes.includes(path))
        .map((domain) => domain.id),
      ["map"],
    );
    assert.doesNotThrow(() => assertOwnershipCoverage([path], current));
    for (const suffix of [".bak", "-other", "/child"])
      assert.throws(() => assertOwnershipCoverage([path + suffix], current));
  }
});

test("staging Blueprint has exact ci-release ownership without aliases", () => {
  const canonical = JSON.parse(
    readFileSync(
      new URL("../../.morro/ownership.json", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(
    assertOwnershipCoverage(["render.staging.yaml"], canonical),
    { covered: 1 },
  );
  const domain = canonical.domains.find((entry) => entry.id === "ci-release");
  assert.ok(domain.pathPrefixes.includes("render.staging.yaml"));
  for (const alias of [
    "render.staging.yaml.backup",
    "render.staging.yaml/child",
    "render.staging.yamlx",
  ]) {
    assert.throws(
      () => assertOwnershipCoverage([alias], canonical),
      /FAST_GATE_OWNERSHIP_UNCOVERED/,
    );
  }
});

test("destination service entry points retain exclusive auth ownership", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  for (const path of [
    "services/destinations/src/index.ts",
    "services/destinations/src/index.test.ts",
  ]) {
    const owners = registry.domains.filter((domain) =>
      domain.pathPrefixes.some((prefix) => matchesOwnershipPath(path, prefix)),
    );
    assert.deepEqual(
      owners.map((owner) => owner.id),
      ["auth"],
    );
    assert.deepEqual(owners[0].contracts, ["platform-authz"]);
    assertOwnershipCoverage([path], registry);
    for (const suffix of [".bak", "x", "/nested.ts"])
      assert.throws(
        () => assertOwnershipCoverage([path + suffix], registry),
        /FAST_GATE_OWNERSHIP_UNCOVERED/,
      );
  }
});

test("platform operations harness has exact auth ownership", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const path =
    "apps/morro-digital-platform/tooling/platform-operations.test.mjs";
  const owners = registry.domains.filter((d) =>
    d.pathPrefixes.some((prefix) => matchesOwnershipPath(path, prefix)),
  );
  assert.deepEqual(
    owners.map((d) => d.id),
    ["auth"],
  );
  assert.deepEqual(owners[0].contracts, ["platform-authz"]);
  assertOwnershipCoverage([path], registry);
  for (const suffix of [".bak", "x", "/nested.mjs"]) {
    assert.throws(
      () => assertOwnershipCoverage([path + suffix], registry),
      /FAST_GATE_OWNERSHIP_UNCOVERED/,
    );
  }
});

test("session recovery paths belong only to auth and do not claim adjacent files", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const paths = [
    "packages/auth-browser/src/index.ts",
    "packages/auth-browser/src/index.test.ts",
    "packages/auth-browser/src/crm-auth-transport.test.ts",
    "apps/morro-digital-platform/src/affiliate-portal-entry.ts",
    "apps/morro-digital-platform/src/affiliate-portal-client.ts",
    "apps/morro-digital-platform/src/affiliate-portal-client.test.ts",
    "apps/morro-digital-platform/src/business-login-entry.ts",
    "apps/morro-digital-platform/src/business-login-entry.test.ts",
    "apps/morro-digital-platform/tooling/wp05-session-recovery-browser-contract.cjs",
    "apps/admin-crm/public/trials.js",
    "apps/admin-crm/public/referrals.js",
    "apps/admin-crm/public/lead-detail.js",
  ];
  for (const path of paths) {
    const owners = registry.domains.filter((d) =>
      d.pathPrefixes.some((p) =>
        p.endsWith("/") ? path.startsWith(p) : p === path,
      ),
    );
    assert.deepEqual(
      owners.map((d) => d.id),
      ["auth"],
      path,
    );
    assert.throws(
      () => assertOwnershipCoverage([path + ".bak"], registry),
      /FAST_GATE_OWNERSHIP_UNCOVERED/,
    );
  }
});

test("assistant profile, context, V1 and published-destination ownership adds only eleven exact map paths", () => {
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const paths = [
    "packages/assistant/src/context-manager.ts",
    "packages/assistant/src/context-manager.test.ts",
    "packages/assistant/src/user-profile.ts",
    "packages/assistant/src/user-profile.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-intelligence-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-intelligence-adapter.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-domain-i18n-integration.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-published-destination-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-published-destination-adapter.test.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-residual-command-adapter.ts",
    "apps/morro-digital-platform/src/assistant/assistant-v1-residual-command-adapter.test.ts",
  ];
  const owners = (file, registry) =>
    registry.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  const before = structuredClone(canonical);
  const map = before.domains.find((domain) => domain.id === "map");
  map.pathPrefixes = map.pathPrefixes.filter((path) => !paths.includes(path));
  for (const path of paths) {
    assert.deepEqual(owners(path, canonical), ["map"]);
    assert.deepEqual(owners(path, before), []);
    assert.deepEqual(assertOwnershipCoverage([path], canonical), {
      covered: 1,
    });
    for (const alias of [path + ".backup", path + "/nested.ts"]) {
      assert.deepEqual(owners(alias, canonical), []);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/,
      );
    }
  }
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  for (const path of tracked.filter((path) => !paths.includes(path))) {
    assert.deepEqual(
      owners(path, canonical),
      owners(path, before),
      `unrelated ownership changed: ${path}`,
    );
  }
});

test("Control Center audit paths have only exact auth ownership", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const paths = [
    "apps/morro-digital-platform/tooling/admin-audit-runtime.mjs",
    "apps/morro-digital-platform/tooling/admin-audit-runtime.test.mjs",
    "services/analytics/src/control-center-audit.ts",
    "services/analytics/src/control-center-audit.test.ts",
  ];
  for (const path of paths) {
    const owners = registry.domains.filter((domain) =>
      domain.pathPrefixes.some((prefix) => matchesOwnershipPath(path, prefix)),
    );
    assert.deepEqual(
      owners.map((domain) => domain.id),
      ["auth"],
      path,
    );
    assert.deepEqual(owners[0].contracts, ["platform-authz"]);
    assert.deepEqual(assertOwnershipCoverage([path], registry), {
      covered: 1,
    });
    for (const alias of [path + ".bak", path + "/nested.ts"])
      assert.throws(
        () => assertOwnershipCoverage([alias], registry),
        /FAST_GATE_OWNERSHIP_UNCOVERED/,
      );
  }
});

test("CRM storage ownership is limited to two exact auth paths without widening authority", () => {
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const paths = [
    "services/crm/src/crm-storage-adapter.ts",
    "services/crm/src/crm-storage-adapter.test.ts",
  ];
  const owners = (file, registry) =>
    registry.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  const before = structuredClone(canonical);
  before.domains.find((domain) => domain.id === "auth").pathPrefixes =
    before.domains
      .find((domain) => domain.id === "auth")
      .pathPrefixes.filter((path) => !paths.includes(path));
  for (const path of paths) {
    assert.deepEqual(owners(path, canonical), ["auth"], path);
    assert.deepEqual(owners(path, before), [], path);
    assert.deepEqual(assertOwnershipCoverage([path], canonical), {
      covered: 1,
    });
    for (const alias of [
      path + ".backup",
      path + "/nested.ts",
      path.replace(/\.ts$/u, "-other.ts"),
    ]) {
      assert.deepEqual(owners(alias, canonical), [], alias);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/u,
      );
    }
  }
  assert.deepEqual(
    canonical.domains.find((domain) => domain.id === "auth").contracts,
    ["platform-authz"],
  );
  assert.equal(
    JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"))
      .semanticRiskFloor["platform-authz"],
    "critical",
  );
  for (const path of execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)) {
    if (!paths.includes(path))
      assert.deepEqual(owners(path, canonical), owners(path, before), path);
  }
});

test("catalog runtime ownership is exact without broadening business or weakening auth", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const paths = [
    "packages/content/src/public-projection.ts",
    "packages/content/src/public-projection.test.ts",
    "services/content/src/mysql-content-repository.ts",
    "services/content/src/mysql-integration.test.ts",
    "apps/morro-digital-platform/tooling/business-api.mjs",
    "apps/morro-digital-platform/tooling/business-api.test.mjs",
    "apps/morro-digital-platform/tooling/catalog-platform-runtime.mjs",
    "apps/morro-digital-platform/tooling/media-publication-snapshot.mjs",
    "apps/morro-digital-platform/tooling/public-place-catalog-presentation.test.mjs",
  ];
  const owners = (file, value) =>
    value.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  for (const file of paths) {
    assert.deepEqual(owners(file, registry), ["business"]);
    assert.deepEqual(assertOwnershipCoverage([file], registry), { covered: 1 });
    for (const alias of [
      file + ".backup",
      file + "/nested",
      file.replace(/\.(ts|mjs)$/, "-other.$1"),
      file.replace(/\.(ts|mjs)$/, file.endsWith(".ts") ? ".mjs" : ".ts"),
    ])
      assert.deepEqual(owners(alias, registry), []);
  }
  const before = structuredClone(registry);
  before.domains.find((domain) => domain.id === "business").pathPrefixes =
    before.domains
      .find((domain) => domain.id === "business")
      .pathPrefixes.filter((path) => !paths.includes(path));
  for (const file of execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean))
    if (!paths.includes(file))
      assert.deepEqual(owners(file, registry), owners(file, before), file);
  assert.deepEqual(
    owners(
      "apps/control-center/public/control-center-business-cms.js",
      registry,
    ),
    ["auth"],
  );
  assert.deepEqual(
    registry.domains.find((domain) => domain.id === "auth").contracts,
    ["platform-authz"],
  );
  assert.equal(
    JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"))
      .semanticRiskFloor["platform-authz"],
    "critical",
  );
});

test("contextual portal ownership is exact and preserves authorization contracts", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const owners = (file) =>
    registry.domains
      .filter((d) =>
        d.pathPrefixes.some((x) =>
          x.endsWith("/") ? file.startsWith(x) : file === x,
        ),
      )
      .map((d) => d.id);
  for (const [owner, paths] of Object.entries({
    auth: [
      "apps/control-center/public/control-center-navigation-runtime.js",
      "apps/control-center/public/control-center-portal-actions.js",
      "apps/control-center/public/control-center-responsive-accessibility-v1.js",
      "apps/control-center/public/control-center-shell-v1.css",
      "apps/morro-digital-platform/src/business-dashboard-entry.ts",
      "apps/morro-digital-platform/tooling/admin-domain-adapters.mjs",
      "apps/morro-digital-platform/tooling/admin-domain-adapters.test.mjs",
      "apps/morro-digital-platform/tooling/affiliate-admin-runtime.mjs",
      "apps/morro-digital-platform/tooling/portal-read-authority.mjs",
      "apps/morro-digital-platform/tooling/portal-read-authority.test.mjs",
      "services/affiliates/src/affiliate-admin-query-service.ts",
      "services/affiliates/src/affiliate-admin-query-service.test.ts",
      "services/affiliates/src/commercial-mysql-integration.test.ts",
    ],
    ticketing: [
      "apps/morro-digital-platform/tooling/portal-business-operations.mjs",
      "apps/morro-digital-platform/tooling/portal-business-operations.test.mjs",
    ],
  }))
    for (const path of paths) {
      assert.deepEqual(owners(path), [owner], path);
      assert.deepEqual(owners(path + ".backup"), [], path);
      assert.deepEqual(owners(path + "/child"), [], path);
    }
  assert.deepEqual(registry.domains.find((d) => d.id === "auth").contracts, [
    "platform-authz",
  ]);
});

test("portal admin public files explicitly retain auth and existing map ownership", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const paths = [
    "apps/morro-digital-platform/public/portal-admin-entry.js",
    "apps/morro-digital-platform/public/portal-admin-surface.js",
    "apps/morro-digital-platform/public/portal-admin-surface.d.ts",
  ];
  const owners = (file, value) =>
    value.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  const before = structuredClone(registry);
  const auth = before.domains.find((domain) => domain.id === "auth");
  auth.pathPrefixes = auth.pathPrefixes.filter((path) => !paths.includes(path));
  for (const path of paths) {
    assert.deepEqual(owners(path, before), ["map"], path);
    assert.deepEqual(owners(path, registry), ["map", "auth"], path);
    assert.deepEqual(assertOwnershipCoverage([path], registry), { covered: 1 });
    for (const alias of [
      path + ".backup",
      path + "/nested",
      path.replace(/\.(js|ts)$/u, "-other.$1"),
    ]) {
      assert.deepEqual(owners(alias, registry), ["map"], alias);
    }
  }
  for (const file of execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)) {
    if (!paths.includes(file))
      assert.deepEqual(owners(file, registry), owners(file, before), file);
  }
  assert.deepEqual(auth.contracts, ["platform-authz"]);
  assert.equal(
    JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"))
      .semanticRiskFloor["platform-authz"],
    "critical",
  );
});

const controlCenterVisualProofPaths = [
  "apps/morro-digital-platform/tooling/control-center-commerce-browser-contract.mjs",
  "tests/visual-regression/control-center-v1/control-center-v1-1024x768.png",
  "tests/visual-regression/control-center-v1/control-center-v1-1280x800.png",
  "tests/visual-regression/control-center-v1/control-center-v1-1440x900.png",
  "tests/visual-regression/control-center-v1/control-center-v1-390x844.png",
  "tests/visual-regression/control-center-v1/control-center-v1-768x1024.png",
  "tests/visual-regression/control-center-v1/manual-contract.json",
];

test("Control Center golden references and commerce browser consumer have exact ownership without broadening auth authority", () => {
  const canonical = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const risk = JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"));
  const owners = (file, registry) =>
    registry.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  assert.deepEqual(
    assertOwnershipCoverage(controlCenterVisualProofPaths, canonical),
    {
      covered: controlCenterVisualProofPaths.length,
    },
  );
  for (const file of controlCenterVisualProofPaths) {
    assert.deepEqual(owners(file, canonical), ["auth"], file);
    for (const alias of [file + ".backup", file + "/nested"]) {
      assert.deepEqual(owners(alias, canonical), [], alias);
      assert.throws(
        () => assertOwnershipCoverage([alias], canonical),
        /FAST_GATE_OWNERSHIP_UNCOVERED/u,
      );
    }
  }
  const before = structuredClone(canonical);
  const auth = before.domains.find((domain) => domain.id === "auth");
  auth.pathPrefixes = auth.pathPrefixes.filter(
    (path) => !controlCenterVisualProofPaths.includes(path),
  );
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  for (const file of tracked.filter(
    (path) => !controlCenterVisualProofPaths.includes(path),
  ))
    assert.deepEqual(owners(file, canonical), owners(file, before), file);
  assert.deepEqual(auth.contracts, ["platform-authz"]);
  assert.equal(risk.semanticRiskFloor["platform-authz"], "critical");
});

test("assistant search adapter has exact map ownership without widening authority", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const risk = JSON.parse(readFileSync(".morro/risk-policy.json", "utf8"));
  const path =
    "apps/morro-digital-platform/src/assistant/assistant-search-adapter.ts";
  const owners = (file, value) =>
    value.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
        ),
      )
      .map((domain) => domain.id);
  assert.deepEqual(owners(path, registry), ["map"]);
  assert.deepEqual(assertOwnershipCoverage([path], registry), { covered: 1 });
  for (const alias of [
    path + ".backup",
    path + "/child",
    path.replace(".ts", "-other.ts"),
  ]) {
    assert.deepEqual(owners(alias, registry), []);
    assert.throws(
      () => assertOwnershipCoverage([alias], registry),
      /FAST_GATE_OWNERSHIP_UNCOVERED/u,
    );
  }
  const before = structuredClone(registry);
  const map = before.domains.find((domain) => domain.id === "map");
  map.pathPrefixes = map.pathPrefixes.filter((prefix) => prefix !== path);
  assert.deepEqual(owners(path, before), []);
  for (const file of execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)) {
    if (file !== path)
      assert.deepEqual(owners(file, registry), owners(file, before), file);
  }
  assert.deepEqual(
    registry.domains.find((domain) => domain.id === "auth").contracts,
    ["platform-authz"],
  );
  assert.equal(risk.semanticRiskFloor["platform-authz"], "critical");
});

test("security scan exception policy has exact ci-release ownership", () => {
  const registry = JSON.parse(readFileSync(".morro/ownership.json", "utf8"));
  const owners = (path) =>
    registry.domains
      .filter((domain) =>
        domain.pathPrefixes.some((prefix) =>
          prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix,
        ),
      )
      .map((domain) => domain.id);
  assert.deepEqual(owners(".trivyignore.yaml"), ["ci-release"]);
  assert.deepEqual(owners(".trivyignore.yaml.backup"), []);
  assert.deepEqual(owners(".trivyignore.yaml/child"), []);
});
