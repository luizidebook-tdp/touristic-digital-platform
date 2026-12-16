import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  collectCoordinatedPullWork,
  evaluateNativeFronts,
} from "../mdctl/native-pr-gate.mjs";
import { collectLivePullWork } from "../mdctl/scheduler-live.mjs";
import {
  DEFAULT_SCHEDULER_POLICY,
  buildSchedulerPlan,
} from "../mdctl/scheduler.mjs";
import { ordinaryPrScope } from "../fabric/ordinary-pr-policy.mjs";

const MAIN = "a".repeat(40),
  REPO = "example/repo";
const risk = JSON.parse(
  readFileSync(new URL("../../.morro/risk-policy.json", import.meta.url)),
);
const ownership = JSON.parse(
  readFileSync(new URL("../../.morro/ownership.json", import.meta.url)),
);
const mapPath = "apps/morro-digital-platform/src/map/native.ts";
const protectedPath = ".morro/protected.json";
const encoded = (value) => ({
  encoding: "base64",
  sha: "f".repeat(40),
  content: Buffer.from(JSON.stringify(value)).toString("base64"),
});
function fixture({
  protectedPr = false,
  nativePeer = false,
  files = [mapPath],
  registered = false,
  expired = false,
  fork = false,
  stale = false,
  incomplete = false,
  corruptStats = false,
  move = false,
  renameOrigin = null,
  missingRenameOrigin = false,
  duplicate = false,
  blobMode = "100644",
  blobAfter,
} = {}) {
  const prs = [1, ...(protectedPr || nativePeer ? [2] : [])].map((number) => ({
    number,
    state: "open",
    draft: false,
    head: {
      sha: String(number).repeat(40),
      ref: "feat/pr-" + number,
      repo: { full_name: fork && number === 1 ? "fork/repo" : REPO },
    },
    base: { sha: MAIN, ref: "main" },
    changed_files: number === 1 ? files.length : 1,
    additions: number === 1 ? files.length : 1,
    deletions: 0,
    created_at: "2026-12-16T10:00:00Z",
  }));
  const manifest = (number) => {
    const value = JSON.parse(
      readFileSync(
        new URL(
          "../../.morro/changesets/MD-LEAN-GOVERNANCE-V2-20261216.json",
          import.meta.url,
        ),
      ),
    );
    return {
      ...value,
      id: "MD-PROTECTED-" + number,
      objective: "protected-" + number,
      baseSha: MAIN,
      branch: "feat/pr-" + number,
      state: "LOCAL_PROVEN",
      owns: { paths: number === 1 ? files : [protectedPath], contracts: [] },
      dependencies: [],
    };
  };
  const claims = {};
  for (const number of [
    ...(registered ? [1] : []),
    ...(protectedPr ? [2] : []),
  ]) {
    const m = manifest(number);
    claims[m.id] = {
      owner: "OWNER",
      reviewer: "AUTOMATED-INDEPENDENT-PROOF",
      branch: m.branch,
      baseSha: MAIN,
      paths: m.owns.paths,
      domains: ["ci-release"],
      risk: "P1",
      status: "IMPLEMENTING",
      expiresAt:
        expired && number === 1
          ? "2020-01-01T00:00:00.000Z"
          : "2099-01-01T00:00:00.000Z",
    };
  }
  let snapshots = 0;
  const api = async (endpoint, options = {}) => {
    if (endpoint.endsWith("/commits/main")) return { sha: MAIN };
    if (endpoint.includes("/pulls?")) {
      snapshots++;
      const rows = structuredClone(prs);
      if (move && snapshots > 2) rows[0].head.sha = "e".repeat(40);
      return [[], rows];
    }
    const detail = /\/pulls\/(\d+)$/u.exec(endpoint);
    if (detail)
      return structuredClone(prs.find((p) => p.number === Number(detail[1])));
    const fileRequest = /\/pulls\/(\d+)\/files\?/u.exec(endpoint);
    if (fileRequest) {
      let entries = (
        Number(fileRequest[1]) === 1
          ? files
          : [nativePeer ? mapPath + ".peer" : protectedPath]
      ).map((filename) => ({
        filename,
        status: renameOrigin || missingRenameOrigin ? "renamed" : "modified",
        ...(renameOrigin ? { previous_filename: renameOrigin } : {}),
        sha: "9".repeat(40),
        additions: corruptStats ? 5 : 1,
        deletions: 0,
      }));
      if (incomplete) entries = [];
      if (duplicate) entries.push(entries[0]);
      return [entries];
    }
    if (endpoint.includes("/compare/"))
      return {
        status: stale ? "diverged" : "ahead",
        merge_base_commit: { sha: stale ? "b".repeat(40) : MAIN },
        base_commit: { sha: MAIN },
        ahead_by: 1,
      };
    if (endpoint.includes("/git/trees/"))
      return {
        truncated: false,
        tree: risk.nativePrPolicy.frozenEngineeringDeltas.map((d) => ({
          path: d.path,
          mode: blobMode,
          sha: endpoint.includes(MAIN)
            ? d.baseBlob
            : (blobAfter ?? d.candidateBlob),
        })),
      };
    if (endpoint.includes("/contents/.morro/risk-policy.json?"))
      return encoded(risk);
    if (endpoint.includes("/contents/.morro/ownership.json?"))
      return encoded(ownership);
    if (endpoint.includes("/contents/.github/morro-control/claims.json?"))
      return encoded({ registryAuthority: "ORCHESTRATOR", claims });
    const mp =
      /\/contents\/\.morro\/changesets\/MD-PROTECTED-(\d+)\.json\?/u.exec(
        endpoint,
      );
    if (mp) return encoded(manifest(Number(mp[1])));
    if (endpoint.includes("/contents/")) return { sha: "8".repeat(40) };
    throw Error(
      "Unexpected provider endpoint: " +
        endpoint +
        " " +
        JSON.stringify(options),
    );
  };
  return { api, prs };
}
const capture = (f) =>
  collectCoordinatedPullWork({ repository: REPO, api: f.api });

test("native scope replaces the reproduced CLAIM_MISSING through canonical classification", async () => {
  const raw = await collectLivePullWork({
    repository: REPO,
    api: fixture().api,
  });
  assert.match(raw.items[0].invalid, /CLAIM_MISSING/u);
  const live = await capture(fixture());
  assert.equal(live.items[0].mode, "NATIVE_PR");
  assert.equal(live.items[0].invalid, null);
  assert.equal(live.items[0].claim, undefined);
  assert.equal(live.items[0].writerActive, true);
  assert.deepEqual(
    buildSchedulerPlan({ mainSha: MAIN, workItems: live.items }).violations,
    [],
  );
});
test("native and protected disjoint PRs retain distinct authority and count both writers", async () => {
  const live = await capture(fixture({ protectedPr: true }));
  assert.equal(live.items[0].mode, "NATIVE_PR");
  assert.equal(live.items[1].claim.branch, "feat/pr-2");
  assert.equal(live.items[1].invalid, null);
  assert.equal(live.items.filter((i) => i.writerActive).length, 2);
  assert.deepEqual(
    buildSchedulerPlan({ mainSha: MAIN, workItems: live.items }).violations,
    [],
  );
});
for (const [name, options] of [
  ["fork", { fork: true }],
  ["stale exact base", { stale: true }],
  ["incomplete files", { incomplete: true }],
  ["statistics drift", { corruptStats: true }],
  ["moving front", { move: true }],
  ["missing rename source", { missingRenameOrigin: true }],
  ["duplicate files", { duplicate: true }],
])
  test("coordination fails closed: " + name, async () =>
    assert.rejects(() => capture(fixture(options))),
  );
for (const path of [
  "packages/auth/src/native.ts",
  "packages/financial/src/native.ts",
  "services/ordering/src/native.ts",
  "services/ticketing/src/native.ts",
  ".morro/risk-policy.json",
  "tooling/mdctl/scheduler-live.mjs",
  ".github/workflows/production-release.yml",
  ".github/workflows/morro-claim-guard.yml",
  "apps/morro-digital-platform/src/map/.env",
  "apps/morro-digital-platform/src/map/migrations/new.sql",
])
  test("sensitive path keeps Fabric authority: " + path, async () => {
    const live = await capture(fixture({ files: [path] }));
    assert.notEqual(live.items[0].mode, "NATIVE_PR");
    assert.ok(live.items[0].invalid);
  });
test("rename cannot hide a sensitive origin", async () => {
  const live = await capture(
    fixture({ renameOrigin: "packages/auth/src/secret.ts" }),
  );
  assert.notEqual(live.items[0].mode, "NATIVE_PR");
  assert.ok(live.items[0].invalid);
});
test("expired registered native-looking work cannot reactivate as native", async () => {
  const live = await capture(fixture({ registered: true, expired: true }));
  assert.notEqual(live.items[0].mode, "NATIVE_PR");
  assert.equal(live.items[0].invalid, "CLAIM_EXPIRED");
});
test("high technical risk does not require exclusivity for base-eligible engineering domains", () => {
  assert.equal(
    ordinaryPrScope(["packages/commerce/src/catalog.ts"], risk, ownership),
    true,
  );
  assert.equal(
    ordinaryPrScope(
      ["packages/commerce/src/migrations/new.sql"],
      risk,
      ownership,
    ),
    false,
  );
});
test("audited CI delta works without claim only for exact base-controlled blobs", async () => {
  const path = risk.nativePrPolicy.frozenEngineeringDeltas[0].path;
  const live = await capture(fixture({ files: [path] }));
  assert.equal(live.items[0].mode, "NATIVE_PR");
  for (const options of [
    { blobAfter: "7".repeat(40) },
    { blobMode: "120000" },
  ]) {
    const rejected = await capture(fixture({ files: [path], ...options }));
    assert.notEqual(rejected.items[0].mode, "NATIVE_PR");
    assert.ok(rejected.items[0].invalid);
  }
  assert.equal(ordinaryPrScope([path], risk, ownership), false);
  assert.equal(
    ordinaryPrScope([path], risk, ownership, { editing: true }),
    true,
  );
});
test("native integration rejects invalid protected peer and retains file/semantic/WIP controls", async () => {
  const f = fixture({ protectedPr: true }),
    live = await capture(f);
  const fronts = f.prs.map((pr, index) => ({
    ...pr,
    paths: live.items[index].actualFiles,
  }));
  const args = {
    fronts,
    liveItems: live.items,
    prNumber: 1,
    head: fronts[0].head.sha,
    base: MAIN,
    repository: REPO,
    files: [mapPath],
    changedLines: 1,
    changedFileCount: 1,
    policy: DEFAULT_SCHEDULER_POLICY,
    unresolvedReviewThreads: 0,
  };
  assert.equal(evaluateNativeFronts(args).semanticCollisionsProven, true);
  const bad = structuredClone(args);
  bad.liveItems[1].invalid = "CLAIM_EXPIRED";
  assert.throws(() => evaluateNativeFronts(bad), /PROTECTED_FRONT_INVALID/u);
  const overlap = structuredClone(args);
  overlap.fronts[1].paths = [mapPath];
  assert.throws(() => evaluateNativeFronts(overlap), /PATH_OVERLAP/u);
  const semantic = structuredClone(args);
  for (const i of semantic.liveItems)
    i.changeSet.owns.contracts = ["shared-contract"];
  assert.throws(() => evaluateNativeFronts(semantic), /SEMANTIC_COLLISION/u);
  const full = structuredClone(args);
  full.policy.globalWriterLimit = 1;
  assert.throws(() => evaluateNativeFronts(full), /GLOBAL_WIP/u);
});

test("two independent native PRs use the native lifecycle without claims", async () => {
  const live = await capture(fixture({ nativePeer: true }));
  assert.equal(live.items.length, 2);
  assert.ok(
    live.items.every((i) => i.mode === "NATIVE_PR" && i.invalid === null),
  );
  assert.deepEqual(
    buildSchedulerPlan({ mainSha: MAIN, workItems: live.items }).violations,
    [],
  );
});
