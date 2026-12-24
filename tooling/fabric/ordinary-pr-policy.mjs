import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

export function activeCanonicalClaims(registry, now = Date.now()) {
  assert.equal(
    registry?.registryAuthority,
    "ORCHESTRATOR",
    "NATIVE_REGISTRY_AUTHORITY",
  );
  assert.ok(
    registry.claims && typeof registry.claims === "object",
    "NATIVE_REGISTRY_INVALID",
  );
  return Object.entries(registry.claims).filter(([, claim]) => {
    const expiry = Date.parse(claim.expiresAt);
    assert.ok(Number.isFinite(expiry), "NATIVE_CLAIM_EXPIRY_UNKNOWN");
    assert.ok(
      [
        "CLAIMED",
        "IMPLEMENTING",
        "LOCAL_PROVEN",
        "REMOTE_PROVEN",
        "PROOF_ACCEPTED",
        "INTEGRATION_READY",
      ].includes(claim.status),
      "NATIVE_CLAIM_STATUS_UNKNOWN",
    );
    return expiry > now;
  });
}
export function assertNativeClaimCompatibility(
  files,
  risk,
  ownership,
  registry,
  manifests,
  now = Date.now(),
) {
  const contracts = new Set(
    ownership.domains
      .filter((d) =>
        d.pathPrefixes.some((p) =>
          files.some((f) => (p.endsWith("/") ? f.startsWith(p) : f === p)),
        ),
      )
      .flatMap((d) => d.contracts),
  );
  for (const [id, claim] of activeCanonicalClaims(registry, now)) {
    const m = manifests[id];
    assert.ok(
      m &&
        m.schemaVersion === 2 &&
        m.id === id &&
        m.branch === claim.branch &&
        m.baseSha === claim.baseSha,
      "NATIVE_CLAIM_MANIFEST_BINDING",
    );
    assert.ok(
      Array.isArray(m.owns?.paths) &&
        Array.isArray(m.owns.contracts) &&
        Array.isArray(m.reads?.contracts),
      "NATIVE_CLAIM_MANIFEST_LOCKS",
    );
    assert.ok(
      [...m.owns.paths, ...m.owns.contracts, ...m.reads.contracts].every(
        (value) => typeof value === "string" && value.length > 0,
      ),
      "NATIVE_CLAIM_LOCK_UNKNOWN",
    );
    assert.deepEqual(
      [...m.owns.paths].sort(),
      [...claim.paths].sort(),
      "NATIVE_CLAIM_PATHS_DIVERGED",
    );
    for (const pattern of claim.paths) {
      assert.ok(
        typeof pattern === "string" &&
          (!pattern.includes("*") ||
            (pattern.endsWith("/**") && !pattern.slice(0, -3).includes("*"))),
        "NATIVE_CLAIM_PATTERN",
      );
      assert.ok(
        !files.some((f) =>
          pattern.endsWith("/**")
            ? f.startsWith(pattern.slice(0, -2))
            : f === pattern,
        ),
        "NATIVE_ACTIVE_CLAIM_PATH_COLLISION:" + id,
      );
    }
    assert.ok(
      ![...m.owns.contracts, ...m.reads.contracts].some((c) =>
        contracts.has(c),
      ),
      "NATIVE_ACTIVE_CLAIM_CONTRACT_COLLISION:" + id,
    );
  }
}
export function assertGitNativeClaimCompatibility(
  dir,
  base,
  branch,
  files,
  risk,
  ownership,
  now = Date.now(),
) {
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    }).trim();
  const path = ".github/morro-control/claims.json";
  if (!git("ls-tree", base, "--", path)) return;
  const registry = JSON.parse(git("show", base + ":" + path));
  assert.ok(
    !Object.values(registry.claims).some((c) => c.branch === branch),
    "NATIVE_REGISTERED_BRANCH",
  );
  const manifests = Object.fromEntries(
    activeCanonicalClaims(registry, now).map(([id]) => [
      id,
      JSON.parse(git("show", base + ":.morro/changesets/" + id + ".json")),
    ]),
  );
  assertNativeClaimCompatibility(
    files,
    risk,
    ownership,
    registry,
    manifests,
    now,
  );
}

// No claim/lease for ordinary application work. Sensitive paths keep the existing
// Fabric checks. Policies passed here MUST be read from the verified current base.
export function ordinaryPrScope(
  files,
  risk,
  ownership,
  { blobPairs = {}, editing = false } = {},
) {
  assert.equal(typeof editing, "boolean", "NATIVE_EDIT_MODE_INVALID");
  assert.ok(
    blobPairs && typeof blobPairs === "object" && !Array.isArray(blobPairs),
    "NATIVE_BLOB_PAIRS_INVALID",
  );
  assert.ok(
    Array.isArray(files) && files.length > 0,
    "ORDINARY_PATHS_REQUIRED",
  );
  assert.ok(
    Array.isArray(risk?.highPaths) && Array.isArray(risk?.criticalPaths),
    "ORDINARY_RISK_POLICY_INVALID",
  );
  assert.ok(Array.isArray(ownership?.domains), "ORDINARY_OWNERSHIP_INVALID");
  assert.ok(
    risk.semanticRiskFloor &&
      typeof risk.semanticRiskFloor === "object" &&
      !Array.isArray(risk.semanticRiskFloor),
    "ORDINARY_SEMANTIC_POLICY_INVALID",
  );
  for (const prefix of [...risk.highPaths, ...risk.criticalPaths]) {
    assert.ok(
      typeof prefix === "string" && prefix.length > 0,
      "ORDINARY_RISK_PREFIX_INVALID",
    );
  }
  for (const domain of ownership.domains) {
    assert.ok(
      Array.isArray(domain.pathPrefixes) &&
        domain.pathPrefixes.every((p) => typeof p === "string" && p.length > 0),
      "ORDINARY_DOMAIN_PATHS_INVALID",
    );
    assert.ok(
      Array.isArray(domain.contracts),
      "ORDINARY_DOMAIN_CONTRACTS_INVALID",
    );
    for (const contract of domain.contracts) {
      assert.ok(
        typeof contract === "string" &&
          Object.hasOwn(risk.semanticRiskFloor, contract) &&
          ["low", "medium", "high", "critical"].includes(
            risk.semanticRiskFloor[contract],
          ),
        "ORDINARY_CONTRACT_RISK_UNKNOWN",
      );
    }
  }
  const matches = (path, prefix) =>
    prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix;
  // Risk selects proof; exclusivity is a separate, base-controlled decision.
  const native = risk.nativePrPolicy;
  if (native !== undefined) {
    assert.equal(native.version, 2, "NATIVE_POLICY_VERSION");
    assert.ok(
      Array.isArray(native.engineeringDomains),
      "NATIVE_DOMAINS_INVALID",
    );
    assert.ok(
      native.engineeringDomains.every(
        (id) => typeof id === "string" && /^[a-z][a-z0-9-]+$/u.test(id),
      ),
      "NATIVE_DOMAIN_INVALID",
    );
    assert.ok(
      Array.isArray(native.frozenEngineeringDeltas),
      "NATIVE_DELTAS_INVALID",
    );
    assert.equal(
      new Set(native.frozenEngineeringDeltas.map((d) => d.path)).size,
      native.frozenEngineeringDeltas.length,
      "NATIVE_DELTA_DUPLICATE",
    );
    for (const delta of native.frozenEngineeringDeltas) {
      assert.ok(
        /^\.github\/workflows\/[a-z0-9-]+\.yml$/u.test(delta.path),
        "NATIVE_DELTA_PATH",
      );
      assert.ok(
        !/(?:production|release|security|claim|merge-gate|agent-profile)/u.test(
          delta.path,
        ),
        "NATIVE_DELTA_AUTHORITY_PATH",
      );
      for (const sha of [delta.baseBlob, delta.candidateBlob])
        assert.match(sha, /^[a-f0-9]{40}$/u, "NATIVE_DELTA_BLOB");
    }
  }
  const reserved = [
    ".github/",
    ".morro/",
    "tooling/",
    "docs/operations/",
    "docs/architecture/",
    "docs/security/",
    "docs/control-center/",
  ];
  return files.every((path) => {
    assert.ok(
      typeof path === "string" &&
        path.length > 0 &&
        !path.startsWith("/") &&
        !path.includes("\\") &&
        !path.split("/").some((p) => p === "." || p === ".." || p === ""),
      "ORDINARY_PATH_INVALID",
    );
    if (
      /(?:^|\/)(?:\.env[^/]*|secrets?|credentials?|migrations?|production|deploy)(?:\/|\.|$)/iu.test(
        path,
      )
    )
      return false;
    const domains = ownership.domains.filter((d) =>
      d.pathPrefixes.some((p) => matches(path, p)),
    );
    if (domains.length === 0) return false;
    if (
      risk.criticalPaths.some((p) => path.startsWith(p)) ||
      domains.some((d) =>
        d.contracts.some((c) => risk.semanticRiskFloor[c] === "critical"),
      )
    )
      return false;
    const delta = native?.frozenEngineeringDeltas.find((d) => d.path === path);
    if (delta) {
      const pair = blobPairs[path];
      return (
        editing ||
        Boolean(
          pair &&
          pair.baseMode === "100644" &&
          pair.candidateMode === "100644" &&
          pair.baseBlob === delta.baseBlob &&
          pair.candidateBlob === delta.candidateBlob,
        )
      );
    }
    if (
      !/^(?:apps\/[^/]+\/(?:src|public)\/|packages\/[^/]+\/src\/|services\/[^/]+\/src\/|docs\/)/u.test(
        path,
      )
    )
      return false;
    if (reserved.some((p) => path.startsWith(p))) return false;
    if (
      risk.highPaths.some((p) => path.startsWith(p)) &&
      !domains.every((d) => native?.engineeringDomains.includes(d.id))
    )
      return false;
    if (
      /(?:^|\/)(?:\.env[^/]*|secrets?|credentials?|migrations?|production|deploy)(?:\/|\.|$)/iu.test(
        path,
      )
    )
      return false;
    // All overlapping domains matter: a broad ordinary owner cannot mask auth.
    if (
      domains.some((d) =>
        d.contracts.some(
          (c) =>
            ["high", "critical"].includes(risk.semanticRiskFloor[c]) &&
            !native?.engineeringDomains.includes(d.id),
        ),
      )
    )
      return false;
    return true;
  });
}

export function hasCanonicalBranchClaim(dir, base, branch) {
  const path = ".github/morro-control/claims.json";
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  if (!git("ls-tree", base, "--", path)) return false;
  const registry = JSON.parse(git("show", base + ":" + path));
  assert.ok(
    registry.claims && typeof registry.claims === "object",
    "NATIVE_CANONICAL_REGISTRY",
  );
  return Object.values(registry.claims).some(
    (claim) => claim.branch === branch,
  );
}
export function gitNativeBlobPairs(dir, base, head, paths) {
  const entry = (ref, path) => {
    const row = execFileSync("git", ["-C", dir, "ls-tree", ref, "--", path], {
      encoding: "utf8",
    });
    const match = /^(\d+) blob ([a-f0-9]{40})\t/u.exec(row);
    return match ? { mode: match[1], blob: match[2] } : {};
  };
  return Object.fromEntries(
    paths.map((path) => {
      const a = entry(base, path),
        b = entry(head, path);
      return [
        path,
        {
          baseMode: a.mode,
          baseBlob: a.blob,
          candidateMode: b.mode,
          candidateBlob: b.blob,
        },
      ];
    }),
  );
}

// The caller supplies base policies and an independent plan or the complete
// --no-renames diff (both sides). This never authorizes editing or merging.
export function inspectProtectedScope(
  m,
  files,
  baseSha,
  branch,
  risk,
  ownership,
  phase,
) {
  const { validateChangeSetV2 } = createRequire(import.meta.url)(
    "../mdctl/changeset-v2.mjs",
  );
  validateChangeSetV2(m);
  assert.ok(
    m.objective &&
      ["IMPLEMENTING", "LOCAL_PROVEN"].includes(phase) &&
      m.state === phase,
    "SCOPE_STATE",
  );
  assert.ok(
    m.baseSha === baseSha && m.branch === branch && branch !== "main",
    "SCOPE_BASE",
  );
  const path = ".morro/changesets/" + m.id + ".json";
  assert.ok(
    Array.isArray(files) && files.length > 1 && files.includes(path),
    "SCOPE_MANIFEST",
  );
  assert.deepEqual([...m.owns.paths].sort(), [...files].sort(), "SCOPE_DIFF");
  const paths = files.filter((f) => f !== path);
  assert.equal(
    ordinaryPrScope(paths, risk, ownership),
    false,
    "SCOPE_ORDINARY",
  );
  const contracts = new Set();
  let floor = "high";
  for (const f of files) {
    assert.ok(
      !f.includes("*") &&
        !/[\x00-\x1f\\]/u.test(f) &&
        f.split("/").every((p) => p && p !== "." && p !== ".."),
      "SCOPE_PATH",
    );
    const owners = ownership.domains.filter((d) =>
      d.pathPrefixes.some((p) => (p.endsWith("/") ? f.startsWith(p) : f === p)),
    );
    assert.ok(owners.length === 1 && owners[0].id, "SCOPE_OWNER");
    if (f !== path) {
      assert.match(f, /^(apps|packages|services)\//u, "SCOPE_AUTHORITY");
      assert.ok(
        !/(?:^|[\/_-])(?:\.env[^/]*|secrets?|credentials?|migrations?|production|deploy)(?:[\/._-]|$)/iu.test(
          f,
        ),
        "SCOPE_OPERATION",
      );
    }
    for (const c of owners[0].contracts) contracts.add(c);
    if (risk.criticalPaths.some((p) => f.startsWith(p))) floor = "critical";
  }
  for (const c of contracts)
    assert.ok(m.owns.contracts.includes(c), "SCOPE_CONTRACT");
  for (const c of [...m.owns.contracts, ...m.reads.contracts]) {
    assert.ok(
      Object.hasOwn(risk.semanticRiskFloor, c) &&
        ["low", "medium", "high", "critical"].includes(
          risk.semanticRiskFloor[c],
        ),
      "SCOPE_UNKNOWN",
    );
    if (risk.semanticRiskFloor[c] === "critical") floor = "critical";
  }
  assert.ok(m.risk === floor || m.risk === "critical", "SCOPE_RISK");
  for (const e of risk.levels[m.risk].required)
    assert.ok(m.requiredEvidence.includes(e), "SCOPE_EVIDENCE");
  return Object.freeze({
    manifestPath: path,
    phase,
    risk: m.risk,
    admitted: false,
  });
}

// Structural comparison only. The trusted caller supplies the independent
// expected path, no-renames Git inventory and both pairs of UTF-8 blobs.
// No candidate code is evaluated. This does not open inspectProtectedScope.
export function inspectOwnershipAddition(
  base,
  candidate,
  files,
  expectedPath,
  risk,
) {
  const registry = ".morro/ownership.json";
  const test = "tooling/fabric/ownership-path.test.mjs";
  assert.equal(risk, "critical", "META_RISK");
  assert.ok(
    typeof expectedPath === "string" &&
      /^apps\/[a-z0-9-]+\/(?:src|public)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:js|ts)$/u.test(
        expectedPath,
      ),
    "META_PATH",
  );
  assert.ok(
    Array.isArray(files) &&
      new Set(files).size === files.length &&
      [registry, test, expectedPath].every((p) => files.includes(p)),
    "META_DIFF",
  );
  const before = JSON.parse(base[registry]);
  const after = JSON.parse(candidate[registry]);
  const owners = (data, f) =>
    data.domains.filter((d) =>
      d.pathPrefixes.some((p) => (p.endsWith("/") ? f.startsWith(p) : f === p)),
    );
  const exactAuth = (data, f) =>
    assert.deepEqual(
      owners(data, f).map((d) => d.id),
      ["auth"],
      "META_OWNER",
    );
  assert.equal(owners(before, expectedPath).length, 0, "META_ALREADY_OWNED");
  for (const f of files) {
    if (f === registry || f === test) continue;
    assert.ok(
      typeof f === "string" &&
        /^(?:apps\/[a-z0-9-]+\/(?:src|public)|packages\/[a-z0-9-]+\/src)\/[a-zA-Z0-9_./-]+$/u.test(
          f,
        ) &&
        f.split("/").every((p) => p && p !== "." && p !== "..") &&
        !/(?:^|[\/_-])(?:\.env[^/]*|secrets?|credentials?|migrations?|production|deploy)(?:[\/._-]|$)/iu.test(
          f,
        ),
      "META_SCOPE",
    );
    if (f !== expectedPath) exactAuth(before, f);
    exactAuth(after, f);
  }
  const anchor = "apps/admin-crm/public/referrals.js";
  exactAuth(before, anchor);
  const expected = structuredClone(before);
  const auth = owners(expected, anchor)[0];
  assert.ok(auth.contracts.includes("platform-authz"), "META_AUTH");
  const i = auth.pathPrefixes.indexOf(anchor);
  assert.ok(i >= 0, "META_ANCHOR");
  auth.pathPrefixes.splice(i + 1, 0, expectedPath);
  assert.deepEqual(after, expected, "META_REGISTRY");
  // Byte equality also excludes duplicate JSON keys and unrelated edits.
  for (const [file, indent] of [
    [registry, "        "],
    [test, "    "],
  ]) {
    const pathLine = (path) => indent + JSON.stringify(path) + ",\n";
    const line = pathLine(anchor);
    const parts = base[file].split(line);
    assert.equal(parts.length, 2, "META_ANCHOR");
    if (file === test) {
      assert.ok(
        parts[1].startsWith(String.raw`  ];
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
  }`),
        "META_TEST_BASE",
      );
    }
    const wanted = parts.join(line + pathLine(expectedPath));
    assert.ok(candidate[file] === wanted, "META_BYTES");
  }
  return Object.freeze({
    path: expectedPath,
    owner: "auth",
    risk,
    admitted: false,
  });
}
