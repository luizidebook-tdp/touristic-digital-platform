import assert from "node:assert/strict";
import test from "node:test";
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import {
  inspectOwnershipAddition,
  inspectProtectedScope,
  ordinaryPrScope,
} from "./ordinary-pr-policy.mjs";
import { validateAdmission as admission } from "../ci/local-fast-gate.mjs";
import { evaluatePreToolUse } from "../../.github/hooks/morro-pretool-guard.mjs";
const risk = JSON.parse(
  readFileSync(new URL("../../.morro/risk-policy.json", import.meta.url)),
);
const ownership = JSON.parse(
  readFileSync(new URL("../../.morro/ownership.json", import.meta.url)),
);
const ordinary = "apps/morro-digital-platform/src/map/ordinary-test.ts";
const operationalDocuments = [
  "docs/engineering/MORRO_ENGINEERING_FABRIC.md",
  "docs/engineering/MORRO_ENGINEERING_FABRIC_V2.md",
  "docs/operations/workspace-lifecycle.md",
  "docs/operations/PRODUCTION-RELEASE-READINESS.md",
  "docs/operations/PRODUCTION-GO-CHECKLIST.md",
];
for (const path of operationalDocuments) {
  test("operational document stays outside ordinary: " + path, () => {
    assert.equal(ordinaryPrScope([path], risk, ownership), false);
    assert.equal(ordinaryPrScope([ordinary, path], risk, ownership), false);
    for (const alias of [path + ".backup", path + "/nested.md"])
      assert.equal(ordinaryPrScope([alias], risk, ownership), false);
  });
}
test("ordinary mapped application work requires no claim input", () =>
  assert.equal(ordinaryPrScope([ordinary], risk, ownership), true));
for (const path of [
  ".github/workflows/quality.yml",
  ".github/morro-control/claims.json",
  ".morro/risk-policy.json",
  "tooling/ci/local-fast-gate.mjs",
  "packages/auth/src/a.ts",
  "packages/financial/src/a.ts",
  "services/ticketing/src/a.ts",
  "apps/morro-digital-platform/src/map/.env.local",
  "apps/morro-digital-platform/src/map/migrations/a.sql",
  "apps/morro-digital-platform/src/map/production/deploy.ts",
  "docs/operations/runbook.md",
  "unknown/file.ts",
])
  test("sensitive/unknown stays Fabric: " + path, () =>
    assert.equal(ordinaryPrScope([ordinary, path], risk, ownership), false),
  );
for (const path of ["../x", "/tmp/x", "apps/x/../a", "apps//x", "apps\\x"])
  test("invalid path " + path, () =>
    assert.throws(() => ordinaryPrScope([path], risk, ownership)),
  );
test("missing policy fails closed", () =>
  assert.throws(() => ordinaryPrScope([ordinary], {}, ownership)));
test("base owner required", () =>
  assert.equal(ordinaryPrScope([ordinary], risk, { domains: [] }), false));
test("real hook allows ordinary edit without registry or manifest; still denies sensitive edit", () => {
  const root = mkdtempSync(join(tmpdir(), "tdp-native-hook-"));
  const git = (...a) =>
    execFileSync("git", ["-C", root, ...a], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  try {
    git("init", "-b", "main");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    for (const [path, value] of [
      [".morro/risk-policy.json", risk],
      [".morro/ownership.json", ownership],
    ]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), JSON.stringify(value));
    }
    mkdirSync(join(root, ".morro/changesets"), { recursive: true });
    mkdirSync(dirname(join(root, ordinary)), { recursive: true });
    writeFileSync(join(root, ordinary), "base");
    git("add", ".");
    git("commit", "-m", "fixture base");
    git("remote", "add", "origin", root);
    git("checkout", "-b", "feature");
    assert.deepEqual(
      evaluatePreToolUse({
        cwd: root,
        toolName: "edit",
        toolArgs: { path: ordinary },
      }),
      { permissionDecision: "allow" },
    );
    assert.throws(() =>
      evaluatePreToolUse({
        cwd: root,
        toolName: "edit",
        toolArgs: { path: ".morro/risk-policy.json" },
      }),
    );
    for (const path of operationalDocuments)
      assert.throws(
        () =>
          evaluatePreToolUse({
            cwd: root,
            toolName: "edit",
            toolArgs: { path },
          }),
        /ACTIVE_CHANGESET_RESOLUTION_FAILED/u,
      );
    // Altered candidate policy cannot broaden its own ordinary scope.
    writeFileSync(
      join(root, ".morro/risk-policy.json"),
      JSON.stringify({ ...risk, highPaths: [], criticalPaths: [] }),
    );
    assert.throws(() =>
      evaluatePreToolUse({
        cwd: root,
        toolName: "edit",
        toolArgs: { path: "packages/auth/src/a.ts" },
      }),
    );
    // Engineering documents prove that the hook uses Git main, not weakened candidate policy.
    for (const path of operationalDocuments.slice(0, 2))
      assert.equal(
        ordinaryPrScope(
          [path],
          { ...risk, highPaths: [], criticalPaths: [] },
          ownership,
        ),
        true,
      );
    for (const path of operationalDocuments)
      assert.throws(
        () =>
          evaluatePreToolUse({
            cwd: root,
            toolName: "edit",
            toolArgs: { path },
          }),
        /ACTIVE_CHANGESET_RESOLUTION_FAILED/u,
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("real admission module needs no ordinary claim and rejects sensitive rename through real legacy validation", async () => {
  const root = mkdtempSync(join(tmpdir(), "tdp-native-admission-"));
  const git = (...a) =>
    execFileSync("git", ["-C", root, ...a], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const changedFiles = (base, head) =>
    git("diff", "--name-only", base + "..." + head)
      .split("\n")
      .filter(Boolean);
  const previousCwd = process.cwd();
  process.chdir(root);
  try {
    git("init", "-b", "main");
    mkdirSync(join(root, ".github/morro-control"), { recursive: true });
    writeFileSync(
      join(root, ".github/morro-control/claims.json"),
      JSON.stringify({ registryAuthority: "ORCHESTRATOR", claims: {} }),
    );
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    for (const [path, value] of [
      [".morro/risk-policy.json", risk],
      [".morro/ownership.json", ownership],
    ]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), JSON.stringify(value));
    }
    mkdirSync(dirname(join(root, ordinary)), { recursive: true });
    writeFileSync(join(root, ordinary), "base");
    git("add", ".");
    git("commit", "-m", "base");
    const base = git("rev-parse", "HEAD");
    git("checkout", "-b", "feature");
    writeFileSync(join(root, ordinary), "updated");
    git("add", ".");
    git("commit", "-m", "change");
    const head = git("rev-parse", "HEAD");
    const result = await admission(base, head, [ordinary]);
    assert.equal(result.mode, "NATIVE_PR");
    assert.equal(result.claimId, null);
    await assert.rejects(() => admission(base, head, []), /CHANGED_FILES/);
    writeFileSync(join(root, ordinary), "dirty");
    await assert.rejects(
      () => admission(base, head, [ordinary]),
      /CLEAN_WORKTREE/,
    );
    git("restore", ordinary);
    // Scope includes both ends of a rename, so governance moved under src is not ordinary.
    git(
      "mv",
      ".morro/risk-policy.json",
      join(dirname(ordinary), "policy.json"),
    );
    git("commit", "-m", "rename sensitive");
    const moved = git("rev-parse", "HEAD");
    await assert.rejects(
      () => admission(base, moved, changedFiles(base, moved)),
      (error) =>
        error instanceof assert.AssertionError &&
        /FAST_GATE_ACTIVE_CLAIM_RESOLUTION_FAILED/.test(error.message),
    );
  } finally {
    process.chdir(previousCwd);
    rmSync(root, { recursive: true, force: true });
  }
});

for (const path of [
  "packages/crm/src/authorization.ts",
  "services/crm/src/leads-http-transport.ts",
  "apps/control-center/public/control-center.js",
]) {
  test("semantic platform-authz regression: " + path, () =>
    assert.equal(ordinaryPrScope([path], risk, ownership), false),
  );
}
test("overlapping ordinary owner cannot mask sensitive contract owner", () => {
  const o = structuredClone(ownership);
  o.domains.unshift({
    id: "broad",
    pathPrefixes: ["apps/control-center/"],
    contracts: [],
  });
  assert.equal(
    ordinaryPrScope(["apps/control-center/public/control-center.js"], risk, o),
    false,
  );
});
test("semantic-only high floor blocks mapped app path without lexical sensitive prefix", () => {
  const o = {
    domains: [
      {
        id: "synthetic",
        pathPrefixes: [ordinary],
        contracts: ["commerce-offering-identity"],
      },
    ],
  };
  assert.equal(ordinaryPrScope([ordinary], risk, o), false);
});
test("unmapped contract fails closed", () =>
  assert.throws(
    () =>
      ordinaryPrScope([ordinary], risk, {
        domains: [
          { pathPrefixes: [ordinary], contracts: ["unknown-contract"] },
        ],
      }),
    /CONTRACT_RISK_UNKNOWN/,
  ));
test("missing semantic policy fails closed", () => {
  const r = structuredClone(risk);
  delete r.semanticRiskFloor;
  assert.throws(
    () => ordinaryPrScope([ordinary], r, ownership),
    /SEMANTIC_POLICY/,
  );
});
test("unknown semantic level fails closed", () => {
  const r = structuredClone(risk);
  r.semanticRiskFloor["platform-authz"] = "safe";
  assert.throws(
    () => ordinaryPrScope([ordinary], r, ownership),
    /CONTRACT_RISK_UNKNOWN/,
  );
});
test("missing domain contracts fails closed", () =>
  assert.throws(
    () =>
      ordinaryPrScope([ordinary], risk, {
        domains: [{ pathPrefixes: [ordinary] }],
      }),
    /DOMAIN_CONTRACTS/,
  ));
test("malformed risk prefix fails closed", () =>
  assert.throws(
    () =>
      ordinaryPrScope([ordinary], { ...risk, highPaths: [null] }, ownership),
    /RISK_PREFIX/,
  ));

function protectedFixture() {
  const path = ".morro/changesets/MD-PREFLIGHT.json";
  const auth = "packages/auth-browser/src/index.ts";
  const nav =
    "apps/morro-digital-platform/src/navigation/navigation-guidance-ui.ts";
  const m = JSON.parse(
    readFileSync(
      new URL(
        "../../.morro/changesets/MD-WAVE-A-PAN-HARNESS-20261015.json",
        import.meta.url,
      ),
    ),
  );
  Object.assign(m, {
    id: "MD-PREFLIGHT",
    state: "IMPLEMENTING",
    scope: "PLATFORM",
    branch: "test/preflight",
    objective: "test-preflight",
    dependencies: [],
    owns: { paths: [path, auth], contracts: ["platform-authz"] },
  });
  const check = (
    v = m,
    files = v.owns.paths,
    o = ownership,
    phase = "IMPLEMENTING",
  ) => inspectProtectedScope(v, files, m.baseSha, m.branch, risk, o, phase);
  const high = {
    ...m,
    risk: "high",
    owns: { paths: [path, nav], contracts: [] },
    requiredEvidence: [
      ...new Set([...m.requiredEvidence, ...risk.levels.high.required]),
    ],
  };
  return { path, auth, nav, m, high, check };
}

test("protected scope is not an admission credential", () => {
  const { path, auth, nav, m, high, check } = protectedFixture();
  assert.equal(check().admitted, false);
  assert.equal(check(high).risk, "high");
  assert.throws(() => check({ ...m, risk: "high" }), /SCOPE_RISK/);
  assert.throws(
    () => check({ ...m, owns: { paths: [path, auth], contracts: [] } }),
    /SCOPE_CONTRACT/,
  );
  assert.throws(() => check(m, [path, auth, nav]), /SCOPE_DIFF/);
  assert.throws(() => check({ ...m, branch: "foreign" }), /SCOPE_BASE/);
  assert.throws(
    () =>
      check({
        ...m,
        owns: { ...m.owns, paths: [path, "packages/auth-browser/**"] },
      }),
    /SCOPE_PATH/,
  );
  assert.throws(
    () =>
      check({
        ...m,
        owns: { ...m.owns, paths: [path, ".github/morro-control/claims.json"] },
      }),
    /SCOPE_AUTHORITY/,
  );
  assert.throws(
    () =>
      check(m, m.owns.paths, {
        domains: [
          ...ownership.domains,
          { id: "other", pathPrefixes: [auth], contracts: [] },
        ],
      }),
    /SCOPE_OWNER/,
  );
  assert.throws(() => check({ ...m, admitted: true }), /PROPERTY_UNKNOWN/);
});

test("protected phases require external phase and never infer admission", () => {
  const { m, check } = protectedFixture();
  const local = { ...m, state: "LOCAL_PROVEN" };
  assert.throws(() => check(local), /SCOPE_STATE/);
  assert.throws(
    () => check(m, m.owns.paths, ownership, "LOCAL_PROVEN"),
    /SCOPE_STATE/,
  );
  assert.throws(
    () =>
      inspectProtectedScope(
        m,
        m.owns.paths,
        m.baseSha,
        m.branch,
        risk,
        ownership,
      ),
    /SCOPE_STATE/,
  );
  assert.equal(
    check(local, local.owns.paths, ownership, "LOCAL_PROVEN").admitted,
    false,
  );
});

test("protected rename requires both paths and the stronger source floor", () => {
  const { path, auth, nav, m, high, check } = protectedFixture();
  const diff = [path, nav, auth];
  const owns = { paths: diff, contracts: m.owns.contracts };
  const local = (v) =>
    check({ ...v, state: "LOCAL_PROVEN" }, diff, ownership, "LOCAL_PROVEN");
  assert.throws(() => local(high), /SCOPE_DIFF/);
  assert.throws(() => local(m), /SCOPE_DIFF/);
  assert.throws(() => local({ ...high, owns }), /SCOPE_RISK/);
  assert.equal(local({ ...m, owns }).risk, "critical");
});

test("protected floors include reads and require evidence on the V2 top level", () => {
  const { high, m, check } = protectedFixture();
  assert.throws(
    () => check({ ...high, reads: { contracts: ["platform-authz"] } }),
    /SCOPE_RISK/,
  );
  assert.throws(
    () =>
      check({
        ...m,
        requiredEvidence: m.requiredEvidence.filter(
          (key) => key !== "full-quality",
        ),
      }),
    /SCOPE_EVIDENCE/,
  );
});

test("protected operation delimiters reject production tooling", () => {
  const { path, high, check } = protectedFixture();
  const exact =
    "apps/morro-digital-platform/tooling/production-database-predeploy.mjs";
  const alias = exact.replace("production-", "production_");
  const inspect = (file, owners) =>
    check(
      { ...high, owns: { paths: [path, file], contracts: [] } },
      [path, file],
      owners,
    );
  assert.throws(() => inspect(exact, ownership), /SCOPE_OPERATION/);
  const synthetic = {
    domains: [
      ...ownership.domains,
      { id: "fixture", pathPrefixes: [alias], contracts: [] },
    ],
  };
  assert.throws(() => inspect(alias, synthetic), /SCOPE_OPERATION/);
});

test("protected operation delimiters preserve non-operational hyphenated tooling", () => {
  const { path, high, check } = protectedFixture();
  const file =
    "apps/morro-digital-platform/tooling/wave-a-pan-gesture.test.mjs";
  const result = check({
    ...high,
    owns: { paths: [path, file], contracts: [] },
  });
  assert.equal(result.admitted, false);
  assert.equal(result.risk, "high");
});

test("ownership metadata checks AUTH03 without admitting the branch", () => {
  const r = ".morro/ownership.json";
  const t = "tooling/fabric/ownership-path.test.mjs";
  const p = "apps/admin-crm/public/lead-detail.js";
  const files = [
    r,
    t,
    p,
    "apps/control-center/public/control-center.js",
    "packages/auth-browser/src/crm-auth-transport.test.ts",
    "packages/auth-browser/src/index.test.ts",
    "packages/auth-browser/src/index.ts",
  ];
  // Frozen pre-AUTH03 inputs, independent of the installed ownership registry.
  const base = {
    [r]: JSON.stringify(
      {
        domains: [
          {
            id: "auth",
            contracts: ["platform-authz"],
            pathPrefixes: [
              "apps/control-center/public/control-center.js",
              "packages/auth-browser/src/crm-auth-transport.test.ts",
              "packages/auth-browser/src/index.test.ts",
              "packages/auth-browser/src/index.ts",
              "apps/admin-crm/public/trials.js",
              "apps/admin-crm/public/referrals.js",
              "packages/auth/",
            ],
          },
        ],
      },
      null,
      2,
    ),
    [t]: String.raw`test("session recovery paths belong only to auth and do not claim adjacent files", () => {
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
`,
  };
  const add = (s, indent) =>
    s.replace(
      '"apps/admin-crm/public/referrals.js",',
      (line) => line + "\n" + indent + JSON.stringify(p) + ",",
    );
  const next = { [r]: add(base[r], "        "), [t]: add(base[t], "    ") };
  const run = (changes, paths = files, risk = "critical") =>
    inspectOwnershipAddition(base, { ...next, ...changes }, paths, p, risk);
  assert.deepEqual(run({}), {
    path: p,
    owner: "auth",
    risk: "critical",
    admitted: false,
  });
  for (const value of [
    next[r].replace('"apps/admin-crm/public/trials.js",', ""),
    next[r].replace(p, "apps/admin-crm/public/**"),
    next[r].replace(p, "apps/admin-crm/public/other.js"),
    next[r].replace('"platform-authz"', '"other"'),
    next[r].replace(
      JSON.stringify(p),
      JSON.stringify(p) + "," + JSON.stringify(p),
    ),
  ])
    assert.throws(() => run({ [r]: value }), /META_/);
  assert.throws(() => run({ [t]: base[t] }), /META_BYTES/);
  assert.throws(
    () => run({ [t]: next[t].replace(".bak", ".other") }),
    /META_BYTES/,
  );
  assert.throws(() => run({}, files, "high"), /META_RISK/);
  assert.throws(
    () =>
      run(
        {},
        files.filter((f) => f !== p),
      ),
    /META_DIFF/,
  );
  for (const f of [
    ".morro/risk-policy.json",
    ".github/workflows/quality.yml",
    "apps/admin-crm/public/deploy-now.js",
    "packages/auth/src/migrations/up.ts",
  ])
    assert.throws(() => run({}, [...files, f]), /META_SCOPE/);
});
