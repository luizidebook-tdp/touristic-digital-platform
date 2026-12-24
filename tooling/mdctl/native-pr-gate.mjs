import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ordinaryPrScope,
  gitNativeBlobPairs,
  hasCanonicalBranchClaim,
  activeCanonicalClaims,
  assertNativeClaimCompatibility,
} from "../fabric/ordinary-pr-policy.mjs";
import { githubApi } from "../control-state/status.mjs";
import { collectLivePullWork } from "./scheduler-live.mjs";
import {
  DEFAULT_SCHEDULER_POLICY,
  findSemanticCollisions,
} from "./scheduler.mjs";
const SHA = /^[a-f0-9]{40}$/;
export function classifyNativeScope(trustedDir, candidateDir, base, head) {
  for (const sha of [base, head]) assert.match(sha, SHA, "NATIVE_SHA_INVALID");
  const git = (dir, ...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    }).trim();
  assert.equal(
    git(trustedDir, "rev-parse", "HEAD"),
    base,
    "NATIVE_TRUSTED_HEAD",
  );
  assert.equal(
    git(candidateDir, "rev-parse", "HEAD"),
    head,
    "NATIVE_CANDIDATE_HEAD",
  );
  git(candidateDir, "merge-base", "--is-ancestor", base, head);
  // Read policies as base Git blobs, never candidate filesystem.
  const json = (path) => JSON.parse(git(trustedDir, "show", `${base}:${path}`));
  const raw = execFileSync(
    "git",
    [
      "-C",
      candidateDir,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--name-only",
      "-z",
      base,
      head,
    ],
    { encoding: "utf8" },
  );
  const files = raw.split("\0").filter(Boolean);
  return ordinaryPrScope(
    files,
    json(".morro/risk-policy.json"),
    json(".morro/ownership.json"),
    { blobPairs: gitNativeBlobPairs(candidateDir, base, head, files) },
  );
}
const overlap = (a, b) =>
  a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
export function requiresNativeReview(item) {
  const risk = item?.changeSet?.risk;
  if (risk === "critical") return true;
  if (risk === "high")
    return item.mode !== "NATIVE_PR" || item.baseApprovedDelta !== true;
  if (risk === "medium" || risk === "low") return false;
  throw new Error("NATIVE_REVIEW_RISK_UNKNOWN");
}

export function evaluateNativeFronts({
  fronts,
  prNumber,
  head,
  base,
  repository,
  files,
  changedLines,
  changedFileCount,
  policy,
  unresolvedReviewThreads,
  liveItems,
  independentReview,
}) {
  assert.equal(unresolvedReviewThreads, 0, "NATIVE_UNRESOLVED_THREADS");
  assert.ok(
    Number.isInteger(changedLines) &&
      changedLines >= 0 &&
      changedLines <= policy.hardLines,
    "NATIVE_LINE_BUDGET",
  );
  assert.ok(
    Number.isInteger(changedFileCount) &&
      changedFileCount >= 1 &&
      changedFileCount <= policy.hardFiles,
    "NATIVE_FILE_BUDGET",
  );
  assert.ok(
    Array.isArray(fronts) &&
      fronts.length >= 1 &&
      fronts.length <= (policy.activePrLimit ?? 2),
    "NATIVE_TWO_FRONT_LIMIT",
  );
  const own = fronts.filter((p) => p.number === prNumber);
  assert.equal(own.length, 1, "NATIVE_PR_MISSING");
  assert.equal(own[0].head.sha, head, "NATIVE_HEAD_MOVED");
  assert.equal(own[0].base.sha, base, "NATIVE_BASE_MOVED");
  assert.equal(own[0].draft, false, "NATIVE_DRAFT");
  assert.ok(
    Array.isArray(own[0].paths) && own[0].paths.length > 0,
    "NATIVE_FRONT_FILES_UNKNOWN",
  );
  for (const p of fronts) {
    assert.equal(p.state, "open", "NATIVE_PR_NOT_OPEN");
    assert.equal(p.base.ref, "main", "NATIVE_BASE_REF");
    assert.equal(p.head.repo.full_name, repository, "NATIVE_FORK");
    assert.match(p.head.sha, SHA, "NATIVE_FRONT_SHA");
    assert.ok(
      Array.isArray(p.paths) && p.paths.length > 0,
      "NATIVE_FRONT_FILES_UNKNOWN",
    );
    if (p.number !== prNumber)
      assert.ok(
        !own[0].paths.some((a) => p.paths.some((b) => overlap(a, b))),
        "NATIVE_PATH_OVERLAP",
      );
  }
  if (liveItems) {
    assert.equal(liveItems.length, fronts.length, "NATIVE_LIVE_SET_MISMATCH");
    assert.ok(
      liveItems.every((item) => item.invalid == null),
      "NATIVE_PROTECTED_FRONT_INVALID",
    );
    assert.ok(
      liveItems.filter((item) => item.writerActive).length <=
        policy.globalWriterLimit,
      "NATIVE_GLOBAL_WIP",
    );
    const current = liveItems.find((item) => item.prNumber === prNumber);
    assert.equal(current?.mode, "NATIVE_PR", "NATIVE_AUTHORITY_REQUIRED");
    assert.equal(
      current.nativeRebaseRequired,
      false,
      "NATIVE_CANDIDATE_REBASE_REQUIRED",
    );
    if (requiresNativeReview(current)) {
      assert.equal(
        independentReview?.authority,
        "EXACT_HEAD_INDEPENDENT_APPROVAL",
        "NATIVE_INDEPENDENT_REVIEW_REQUIRED",
      );
      assert.equal(independentReview.headSha, head, "NATIVE_REVIEW_HEAD");
    }
    assert.deepEqual(
      [...own[0].paths].sort(),
      [...files].sort(),
      "NATIVE_GIT_API_FILES_MISMATCH",
    );
    assert.deepEqual(
      findSemanticCollisions(
        current.changeSet,
        liveItems
          .filter((item) => item.prNumber !== prNumber)
          .map((item) => item.changeSet),
      ),
      [],
      "NATIVE_SEMANTIC_COLLISION",
    );
  }
  return {
    schemaVersion: 1,
    kind: "TDP_MERGE_GATE_DECISION",
    decision: "POLICY_SATISFIED",
    mode: "NATIVE_TWO_FRONTS_SERIAL_INTEGRATOR",
    exactBaseSha: base,
    exactHeadSha: head,
    changedFiles: changedFileCount,
    changedLines,
    openPrs: fronts.length,
    unresolvedReviewThreads,
    semanticDependenciesProven: false,
    semanticCollisionsProven: Boolean(liveItems),
  };
}
export async function verifyNativeIndependentReview(pr, repository, api) {
  assert.ok(
    Number.isSafeInteger(pr.user?.id) &&
      pr.user.id > 0 &&
      typeof pr.user.login === "string",
    "NATIVE_AUTHOR_UNKNOWN",
  );
  const pages = await api(
    "repos/" + repository + "/pulls/" + pr.number + "/reviews?per_page=100",
    { paginate: true },
  );
  assert.ok(
    Array.isArray(pages) && pages.every(Array.isArray),
    "NATIVE_REVIEW_PAGES",
  );
  const latest = new Map();
  for (const review of pages.flat()) {
    if (
      !review.user ||
      review.user.id === pr.user.id ||
      review.user.login === pr.user.login ||
      !["OWNER", "MEMBER", "COLLABORATOR"].includes(
        review.author_association,
      ) ||
      !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)
    )
      continue;
    assert.ok(
      Number.isSafeInteger(review.id) &&
        Number.isSafeInteger(review.user.id) &&
        Number.isFinite(Date.parse(review.submitted_at)),
      "NATIVE_REVIEW_IDENTITY",
    );
    const before = latest.get(review.user.id);
    if (
      !before ||
      Date.parse(review.submitted_at) > Date.parse(before.submitted_at) ||
      (review.submitted_at === before.submitted_at && review.id > before.id)
    )
      latest.set(review.user.id, review);
  }
  assert.ok(
    ![...latest.values()].some((r) => r.state === "CHANGES_REQUESTED"),
    "NATIVE_REVIEW_CHANGES_REQUESTED",
  );
  const approved = [...latest.values()]
    .filter((r) => r.state === "APPROVED" && r.commit_id === pr.head.sha)
    .sort((a, b) => a.id - b.id);
  assert.ok(approved.length > 0, "NATIVE_INDEPENDENT_REVIEW_REQUIRED");
  return {
    authority: "EXACT_HEAD_INDEPENDENT_APPROVAL",
    headSha: pr.head.sha,
    reviewId: approved[0].id,
    reviewerId: approved[0].user.id,
  };
}
export async function nativeFrontSnapshot(repository, api, limit = 2) {
  const root = "repos/" + repository;
  const pages = await api(root + "/pulls?state=open&base=main&per_page=100", {
    paginate: true,
  });
  assert.ok(Array.isArray(pages), "NATIVE_PAGES_UNKNOWN");
  const prs = pages.flat();
  assert.ok(prs.length <= limit, "NATIVE_TWO_FRONT_LIMIT");
  return Promise.all(
    prs.map(async (p) => {
      const live = await api(root + "/pulls/" + p.number);
      assert.equal(live.head?.sha, p.head?.sha, "NATIVE_LIST_HEAD_MOVED");
      assert.equal(live.base?.sha, p.base?.sha, "NATIVE_LIST_BASE_MOVED");
      assert.equal(live.head?.ref, p.head?.ref, "NATIVE_LIST_BRANCH_MOVED");
      assert.equal(live.state, p.state, "NATIVE_LIST_STATE_MOVED");
      assert.equal(live.draft, p.draft, "NATIVE_LIST_DRAFT_MOVED");
      const pages = await api(
        root + "/pulls/" + p.number + "/files?per_page=100",
        { paginate: true },
      );
      assert.ok(Array.isArray(pages), "NATIVE_FILES_PAGES");
      const entries = pages.flat();
      assert.equal(
        new Set(entries.map((f) => f.filename)).size,
        entries.length,
        "NATIVE_FILES_DUPLICATE",
      );
      assert.equal(
        entries.length,
        live.changed_files,
        "NATIVE_FILES_INCOMPLETE",
      );
      const paths = [
        ...new Set(
          entries.flatMap((f) => {
            assert.ok(typeof f.filename === "string", "NATIVE_FILE_INVALID");
            if (f.status === "renamed")
              assert.ok(
                typeof f.previous_filename === "string" &&
                  f.previous_filename.length > 0,
                "NATIVE_RENAME_ORIGIN_REQUIRED",
              );
            return f.previous_filename
              ? [f.filename, f.previous_filename]
              : [f.filename];
          }),
        ),
      ];
      return { ...live, paths, fileEntries: entries };
    }),
  );
}
export async function assertFrontsStable(fronts, repository, api, limit = 2) {
  const current = await nativeFrontSnapshot(repository, api, limit);
  const identity = (list) =>
    list
      .map((p) => ({
        number: p.number,
        head: p.head.sha,
        base: p.base.sha,
        state: p.state,
        draft: p.draft,
        paths: p.paths.toSorted(),
        branch: p.head.ref,
        repository: p.head.repo.full_name,
        stats: [p.changed_files, p.additions, p.deletions],
        entries: (p.fileEntries ?? [])
          .map((f) => ({
            path: f.filename,
            previous: f.previous_filename ?? null,
            status: f.status,
            sha: f.sha,
            additions: f.additions,
            deletions: f.deletions,
          }))
          .sort((a, b) => a.path.localeCompare(b.path)),
      }))
      .sort((a, b) => a.number - b.number);
  assert.deepEqual(identity(current), identity(fronts), "NATIVE_FRONTS_MOVED");
}

// Reuse the Fabric collector without granting native PRs Fabric authority.
// The derived descriptor is only scheduler input; it is never persisted or a
// source of claim, proof, dispatch or release permission.
export async function collectCoordinatedPullWork({
  repository,
  api = githubApi,
  policy = DEFAULT_SCHEDULER_POLICY,
  now = Date.now(),
} = {}) {
  const live = await collectLivePullWork({ repository, api, policy, now });
  if (live.items.every((item) => item.claim)) return live;
  const root = "repos/" + repository;
  const json = async (path) => {
    const response = await api(
      root + "/contents/" + path + "?ref=" + live.mainSha,
    );
    assert.equal(response.encoding, "base64", "NATIVE_POLICY_ENCODING");
    assert.match(response.sha ?? "", SHA, "NATIVE_POLICY_BLOB");
    return JSON.parse(Buffer.from(response.content, "base64").toString("utf8"));
  };
  const registry = await json(".github/morro-control/claims.json");
  if (
    live.items.every((item) =>
      Object.values(registry.claims).some((c) => c.branch === item.branch),
    )
  )
    return live;
  const [risk, ownership, fronts] = await Promise.all([
    json(".morro/risk-policy.json"),
    json(".morro/ownership.json"),
    nativeFrontSnapshot(repository, api, policy.activePrLimit),
  ]);
  const claimManifests = Object.fromEntries(
    await Promise.all(
      activeCanonicalClaims(registry, now).map(async ([id]) => [
        id,
        await json(".morro/changesets/" + id + ".json"),
      ]),
    ),
  );
  assert.equal(live.items.length, fronts.length, "NATIVE_CAPTURE_SET_MOVED");
  const items = [];
  for (const item of live.items) {
    const pr = fronts.find((p) => p.number === item.prNumber);
    assert.ok(
      pr &&
        item.headSha === pr.head.sha &&
        item.branch === pr.head.ref &&
        item.draft === pr.draft,
      "NATIVE_CAPTURE_IDENTITY_MOVED",
    );
    assert.equal(pr.head.repo.full_name, repository, "NATIVE_FORK");
    assert.equal(pr.base.ref, "main", "NATIVE_BASE_REF");
    assert.equal(pr.base.sha, live.mainSha, "NATIVE_EXACT_BASE");
    // Registered work keeps its existing authority, including expired claims.
    if (Object.values(registry.claims).some((c) => c.branch === pr.head.ref)) {
      items.push(item);
      continue;
    }
    const deltaFiles = risk.nativePrPolicy?.frozenEngineeringDeltas ?? [];
    const pairs = {};
    for (const path of pr.paths.filter((p) =>
      deltaFiles.some((d) => d.path === p),
    )) {
      const trees = await Promise.all(
        [live.mainSha, pr.head.sha].map((ref) =>
          api(root + "/git/trees/" + ref + "?recursive=1"),
        ),
      );
      for (const tree of trees)
        assert.equal(tree.truncated, false, "NATIVE_TREE_INCOMPLETE");
      const [a, b] = trees.map((tree) =>
        tree.tree.find((entry) => entry.path === path),
      );
      pairs[path] = {
        baseMode: a?.mode,
        candidateMode: b?.mode,
        baseBlob: a?.sha,
        candidateBlob: b?.sha,
      };
    }
    if (!ordinaryPrScope(pr.paths, risk, ownership, { blobPairs: pairs })) {
      items.push(item);
      continue;
    }
    assert.ok(
      pr.fileEntries.every((f) =>
        [
          "added",
          "removed",
          "modified",
          "renamed",
          "copied",
          "changed",
        ].includes(f.status),
      ),
      "NATIVE_FILE_STATUS",
    );
    const comparison = await api(
      root + "/compare/" + live.mainSha + "..." + pr.head.sha,
    );
    const mergeBase = comparison.merge_base_commit?.sha;
    assert.match(mergeBase ?? "", SHA, "NATIVE_MERGE_BASE_UNKNOWN");
    assert.equal(
      comparison.base_commit?.sha,
      live.mainSha,
      "NATIVE_COMPARE_BASE",
    );
    assert.ok(
      ["ahead", "identical", "diverged", "behind"].includes(comparison.status),
      "NATIVE_ANCESTRY",
    );
    let sourceBehindBy = 0;
    if (mergeBase !== live.mainSha) {
      const drift = await api(
        root + "/compare/" + mergeBase + "..." + live.mainSha,
      );
      assert.equal(drift.base_commit?.sha, mergeBase, "NATIVE_DRIFT_BASE");
      assert.equal(
        drift.merge_base_commit?.sha,
        mergeBase,
        "NATIVE_DRIFT_ANCESTRY",
      );
      assert.ok(
        ["ahead", "identical"].includes(drift.status) &&
          Number.isInteger(drift.ahead_by) &&
          drift.ahead_by >= 0,
        "NATIVE_DRIFT_UNKNOWN",
      );
      sourceBehindBy = drift.ahead_by;
    }
    assertNativeClaimCompatibility(
      pr.paths,
      risk,
      ownership,
      registry,
      claimManifests,
      now,
    );
    assert.ok(
      pr.fileEntries.every(
        (f) =>
          Number.isInteger(f.additions) &&
          f.additions >= 0 &&
          Number.isInteger(f.deletions) &&
          f.deletions >= 0,
      ),
      "NATIVE_FILE_STATS",
    );
    assert.equal(
      pr.fileEntries.reduce((n, f) => n + f.additions, 0),
      pr.additions,
      "NATIVE_ADDITIONS",
    );
    assert.equal(
      pr.fileEntries.reduce((n, f) => n + f.deletions, 0),
      pr.deletions,
      "NATIVE_DELETIONS",
    );
    const domains = ownership.domains.filter((d) =>
      d.pathPrefixes.some((p) =>
        pr.paths.some((f) => (p.endsWith("/") ? f.startsWith(p) : f === p)),
      ),
    );
    const contracts = [...new Set(domains.flatMap((d) => d.contracts))];
    const descriptor = {
      schemaVersion: 2,
      id: "MD-NATIVE-PR-" + pr.number,
      objective: "native-pr-" + pr.number,
      baseSha: live.mainSha,
      branch: pr.head.ref,
      state: "IMPLEMENTING",
      risk:
        contracts.some((c) => risk.semanticRiskFloor[c] === "high") ||
        deltaFiles.some((d) => pr.paths.includes(d.path))
          ? "high"
          : "medium",
      scope: "PLATFORM",
      owns: { paths: pr.paths, contracts },
      reads: { contracts: [] },
      produces: { events: [], routes: [] },
      database: { tables: [] },
      auth: { capabilities: [] },
      dependencies: [],
      requiredEvidence: [
        "required-quality",
        "independent-review",
        "exact-head-identity",
      ],
      requiredCapabilities: ["github:read"],
      contextPack: {
        maxBytes: 65536,
        include: ["git-identity", "ownership", "contracts", "proof-plan"],
      },
      proof: {
        budget: { maxCommands: 1, maxSeconds: 60 },
        commands: [
          {
            id: "coordination-contract",
            argv: [
              "node",
              "--test",
              "tooling/control-state/native-pr-coordination.test.mjs",
            ],
            timeoutSeconds: 60,
          },
        ],
        requiredRemoteEvidence: [
          "required-quality",
          "independent-review",
          "exact-head-identity",
        ],
      },
      stopAt: "REMOTE_PROVEN",
    };
    items.push({
      ...item,
      mode: "NATIVE_PR",
      baseApprovedDelta: pr.paths.every((path) =>
        deltaFiles.some((delta) => delta.path === path),
      ),
      sourceMergeBaseSha: mergeBase,
      sourceBehindBy,
      nativeRebaseRequired: mergeBase !== live.mainSha,
      changeSet: descriptor,
      claim: undefined,
      invalid: null,
      trust: {
        trusted: true,
        authority: "BASE_CONTROLLED_NATIVE_SCOPE",
        headSha: pr.head.sha,
      },
      writerActive: true,
      ready: false,
      dependenciesSatisfied: true,
      unresolvedDependencies: [],
      // This descriptor is projected on current-main policy; source drift is
      // recorded separately and cannot satisfy the candidate's exact-base gate.
      behindBy: 0,
      baseIsAncestorOfMain: true,
      statsKnown: true,
      changedFiles: pr.changed_files,
      changedLines: pr.additions + pr.deletions,
      actualFiles: pr.paths,
      createdAt: pr.created_at ?? "",
    });
  }
  for (const item of items.filter((i) => i.mode === "NATIVE_PR")) {
    const collisions = findSemanticCollisions(
      item.changeSet,
      items
        .filter(
          (i) => i.prNumber !== item.prNumber && i.changeSet && !i.invalid,
        )
        .map((i) => i.changeSet),
    );
    if (collisions.length) item.invalid = "NATIVE_COORDINATION_COLLISION";
  }
  await assertFrontsStable(fronts, repository, api, policy.activePrLimit);
  assert.equal(
    (await api(root + "/commits/main")).sha,
    live.mainSha,
    "NATIVE_MAIN_MOVED",
  );
  return { ...live, items };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  assert.equal(process.argv[2], "--classify", "NATIVE_ARGUMENT");
  const [trusted, candidate, base, head] = process.argv.slice(3);
  console.log(
    "ordinary=" + String(classifyNativeScope(trusted, candidate, base, head)),
  );
}
