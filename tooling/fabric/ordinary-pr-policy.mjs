import assert from "node:assert/strict";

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
