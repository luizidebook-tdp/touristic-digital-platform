#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  collectCoordinatedPullWork,
  requiresNativeReview,
  verifyNativeIndependentReview,
  classifyNativeScope,
  evaluateNativeFronts,
  nativeFrontSnapshot,
  assertFrontsStable,
} from "./native-pr-gate.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { githubApi } from "../control-state/status.mjs";
import {
  validateClaimContext,
  buildClaimReanchorProof,
  pathOwned,
  addedClaimIds,
  assertAcquisitionClaimKeyset,
  validateClaimAcquisitionTransition,
} from "../fabric/claim-guard.mjs";
export {
  addedClaimIds,
  assertAcquisitionClaimKeyset,
  validateClaimAcquisitionEvents,
} from "../fabric/claim-guard.mjs";
import {
  buildClaimRetirementProof,
  validateCandidateRetirementManifest,
  removedClaimIds,
} from "../fabric/claim-retirement-proof.mjs";
import {
  canonicalJson,
  changeSetDigest,
  validateChangeSetV2,
} from "./changeset-v2.mjs";
import { parseAuthorityLedger } from "./event-ledger.mjs";
import {
  DEFAULT_SCHEDULER_POLICY,
  findSemanticCollisions,
  loadSchedulerPolicy,
  normalizeObjective,
} from "./scheduler.mjs";
import {
  authorityDivergence,
  changeSetAuthorityEnvelope,
  evaluateDependenciesAtMain,
  resolveCanonicalClaimTransition,
  verifyTrustedClaimEvidence,
} from "./scheduler-live.mjs";

const SHA = /^[0-9a-f]{40}$/u;
const POLICY_STATES = new Set([
  "LOCAL_PROVEN",
  "REMOTE_PROVEN",
  "COMPOSITION_PROVEN",
  "POLICY_SATISFIED",
  "MERGE_READY",
]);
const REQUIRED_REMOTE_EVIDENCE = Object.freeze([
  "automated-independent-proof",
  "exact-head-identity",
]);
const RETIREMENT_REASONS = new Set([
  "MERGED_PR",
  "EXPIRED",
  "ORPHANED",
  "VOLUNTARY",
]);

function assertVoluntaryProof(evidence, baseSha) {
  if (evidence.reason !== "VOLUNTARY") return;
  assert.equal(
    evidence.requestedReason,
    "VOLUNTARY",
    "MERGE_GATE_VOLUNTARY_EXPLICIT_REQUIRED",
  );
  assert.equal(
    evidence.authorityModel,
    "OWNER_ATTESTED_CLOSED_WRITER_INVENTORY",
    "MERGE_GATE_VOLUNTARY_AUTHORITY_INVALID",
  );
  assert.equal(
    evidence.decisionRequest?.exactBaseSha,
    baseSha,
    "MERGE_GATE_VOLUNTARY_BASE_MISMATCH",
  );
  assert.equal(
    evidence.decisionRequest?.claimId,
    evidence.id,
    "MERGE_GATE_VOLUNTARY_CLAIM_MISMATCH",
  );
  assert.match(
    evidence.requestDigest ?? "",
    /^[0-9a-f]{64}$/u,
    "MERGE_GATE_VOLUNTARY_REQUEST_DIGEST_INVALID",
  );
  assert.ok(
    evidence.ownerDecision && typeof evidence.ownerDecision === "object",
    "MERGE_GATE_VOLUNTARY_OWNER_DECISION_REQUIRED",
  );
  const request = evidence.decisionRequest;
  const decision = evidence.ownerDecision;
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  assert.equal(
    evidence.requestDigest,
    hash(canonicalJson(request)),
    "MERGE_GATE_VOLUNTARY_DIGEST_MISMATCH",
  );
  assert.equal(
    decision.bodySha256,
    hash(
      `APPROVED_VOLUNTARY_RELEASE:${evidence.id}:${evidence.requestDigest}:${request.decisionNonce}:${baseSha}`,
    ),
    "MERGE_GATE_VOLUNTARY_OWNER_MARKER_MISMATCH",
  );
  for (const field of ["commentId", "ownerId", "anchorAcquisitionPr"])
    assert.ok(
      Number.isSafeInteger(decision[field]) && decision[field] > 0,
      "MERGE_GATE_VOLUNTARY_OWNER_ID_INVALID",
    );
  assert.ok(
    typeof decision.ownerLogin === "string" && decision.ownerLogin.length > 0,
    "MERGE_GATE_VOLUNTARY_OWNER_LOGIN_INVALID",
  );
  assert.ok(
    typeof request.decisionNonce === "string" &&
      request.decisionNonce.length > 0,
    "MERGE_GATE_VOLUNTARY_NONCE_INVALID",
  );
  assert.equal(
    decision.ownerLogin,
    request.repository?.split("/")[0],
    "MERGE_GATE_VOLUNTARY_OWNER_LOGIN_MISMATCH",
  );
  assert.equal(
    decision.anchorAcquisitionPr,
    request.anchorAcquisitionPr,
    "MERGE_GATE_VOLUNTARY_OWNER_ANCHOR_MISMATCH",
  );
  const created = Date.parse(decision.createdAt);
  assert.ok(
    Number.isFinite(created) &&
      new Date(created).toISOString() === decision.createdAt,
    "MERGE_GATE_VOLUNTARY_OWNER_TIME_INVALID",
  );
  assert.equal(
    decision.createdAt,
    decision.updatedAt,
    "MERGE_GATE_VOLUNTARY_OWNER_EDITED",
  );
}

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function isAncestor(cwd, ancestor, descendant) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      cwd,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function readJson(root, relativePath) {
  return JSON.parse(readFileSync(join(root, relativePath), "utf8"));
}

function readNdjson(root, relativePath) {
  return parseAuthorityLedger(readFileSync(join(root, relativePath), "utf8"));
}

export function diffEvidence({ candidateDir, baseSha, headSha }) {
  assert.match(baseSha ?? "", SHA, "MERGE_GATE_DIFF_BASE_INVALID");
  assert.match(headSha ?? "", SHA, "MERGE_GATE_DIFF_HEAD_INVALID");
  const range = baseSha + "..." + headSha;
  const nameRows = git(candidateDir, "diff", "--name-status", "-M", range)
    .split("\n")
    .filter(Boolean);
  const authorizationPaths = [];
  for (const row of nameRows) {
    const parts = row.split("\t");
    const status = parts[0] ?? "";
    if (status.startsWith("R")) {
      assert.equal(parts.length, 3, "MERGE_GATE_RENAME_ROW_INVALID");
      authorizationPaths.push(parts[1], parts[2]);
    } else {
      assert.ok(parts.length >= 2, "MERGE_GATE_NAME_STATUS_ROW_INVALID");
      authorizationPaths.push(parts[1]);
    }
  }

  let additions = 0;
  let deletions = 0;
  const numRows = git(candidateDir, "diff", "--numstat", "-M", range)
    .split("\n")
    .filter(Boolean);
  for (const row of numRows) {
    const [a, d] = row.split("\t");
    additions += /^\d+$/u.test(a) ? Number(a) : 0;
    deletions += /^\d+$/u.test(d) ? Number(d) : 0;
  }
  return {
    changedFileCount: nameRows.length,
    authorizationPaths: [...new Set(authorizationPaths)],
    additions,
    deletions,
    changedLines: additions + deletions,
  };
}

export function assertRetirementClaimKeyset(
  canonicalRegistry,
  candidateRegistry,
  claimId,
) {
  const canonicalIds = Object.keys(canonicalRegistry?.claims ?? {}).sort();
  const candidateIds = Object.keys(candidateRegistry?.claims ?? {}).sort();
  assert.deepEqual(
    candidateIds,
    canonicalIds.filter((id) => id !== claimId),
    "MERGE_GATE_RETIREMENT_CLAIM_KEYSET_INVALID",
  );
}

export async function buildMergedRetirementProof(
  trustedDir,
  candidateDir,
  env,
  { proofBuilder = buildClaimRetirementProof, now = Date.now() } = {},
) {
  assert.ok(Number.isFinite(now), "MERGE_GATE_RETIREMENT_NOW_INVALID");
  const proof = await proofBuilder(trustedDir, candidateDir, env, { now });
  assert.equal(
    proof?.retirements?.length,
    1,
    "MERGE_GATE_RETIREMENT_EVIDENCE_COUNT_INVALID",
  );
  assert.ok(
    RETIREMENT_REASONS.has(proof.retirements[0]?.reason),
    "MERGE_GATE_RETIREMENT_REASON_INVALID",
  );
  assertVoluntaryProof(proof.retirements[0], proof.currentBaseSha);
  return proof;
}

export function evaluateRetirementMergeGate({
  manifest,
  canonicalManifest,
  claimId,
  branch,
  baseSha,
  headSha,
  authorizationPaths,
  changedFileCount,
  changedLines,
  unresolvedReviewThreads,
  retirementProof,
  policy = DEFAULT_SCHEDULER_POLICY,
}) {
  validateChangeSetV2(manifest);
  validateChangeSetV2(canonicalManifest);
  assert.equal(manifest.id, claimId, "MERGE_GATE_RETIREMENT_ID_MISMATCH");
  assert.equal(
    canonicalManifest.id,
    claimId,
    "MERGE_GATE_RETIREMENT_CANONICAL_ID_MISMATCH",
  );
  assert.equal(
    manifest.baseSha,
    baseSha,
    "MERGE_GATE_RETIREMENT_BASE_MISMATCH",
  );
  assert.equal(
    manifest.branch,
    branch,
    "MERGE_GATE_RETIREMENT_BRANCH_MISMATCH",
  );
  assert.match(baseSha ?? "", SHA, "MERGE_GATE_RETIREMENT_BASE_INVALID");
  assert.match(headSha ?? "", SHA, "MERGE_GATE_RETIREMENT_HEAD_INVALID");
  assert.equal(
    canonicalJson(changeSetAuthorityEnvelope(manifest)),
    canonicalJson(changeSetAuthorityEnvelope(canonicalManifest)),
    "MERGE_GATE_RETIREMENT_AUTHORITY_DIVERGED",
  );

  assert.ok(
    Number.isInteger(unresolvedReviewThreads) && unresolvedReviewThreads >= 0,
    "MERGE_GATE_REVIEW_THREAD_COUNT_INVALID",
  );
  assert.equal(
    unresolvedReviewThreads,
    0,
    "MERGE_GATE_UNRESOLVED_REVIEW_THREADS",
  );
  assert.ok(
    changedFileCount <= policy.hardFiles,
    "MERGE_GATE_HARD_FILE_LIMIT_EXCEEDED",
  );
  assert.ok(
    changedLines <= policy.hardLines,
    "MERGE_GATE_HARD_LINE_LIMIT_EXCEEDED",
  );

  const manifestPath = ".morro/changesets/" + claimId + ".json";
  const expectedPaths = [
    ".github/morro-control/claims.json",
    ".github/morro-control/events.ndjson",
    manifestPath,
  ].sort();
  assert.deepEqual(
    [...authorizationPaths].sort(),
    expectedPaths,
    "MERGE_GATE_RETIREMENT_SCOPE_INVALID",
  );
  assert.equal(
    changedFileCount,
    expectedPaths.length,
    "MERGE_GATE_RETIREMENT_FILE_COUNT_INVALID",
  );

  assert.equal(
    retirementProof?.contract,
    "MORRO-CLAIM-RETIREMENT-PROOF",
    "MERGE_GATE_RETIREMENT_PROOF_CONTRACT_INVALID",
  );
  assert.equal(
    retirementProof?.status,
    "pass",
    "MERGE_GATE_RETIREMENT_PROOF_FAILED",
  );
  assert.equal(
    retirementProof?.failClosed,
    true,
    "MERGE_GATE_RETIREMENT_PROOF_NOT_FAIL_CLOSED",
  );
  assert.equal(
    retirementProof?.exactHead,
    headSha,
    "MERGE_GATE_RETIREMENT_PROOF_HEAD_MISMATCH",
  );
  assert.equal(
    retirementProof?.currentBaseSha,
    baseSha,
    "MERGE_GATE_RETIREMENT_PROOF_BASE_MISMATCH",
  );
  assert.deepEqual(
    retirementProof?.removedClaims,
    [claimId],
    "MERGE_GATE_RETIREMENT_CLAIM_SET_INVALID",
  );
  assert.equal(
    retirementProof?.retirements?.length,
    1,
    "MERGE_GATE_RETIREMENT_EVIDENCE_COUNT_INVALID",
  );
  assert.equal(
    retirementProof.retirements[0]?.id,
    claimId,
    "MERGE_GATE_RETIREMENT_EVIDENCE_ID_INVALID",
  );
  assert.ok(
    RETIREMENT_REASONS.has(retirementProof.retirements[0]?.reason),
    "MERGE_GATE_RETIREMENT_REASON_INVALID",
  );
  assertVoluntaryProof(retirementProof.retirements[0], baseSha);
  if (retirementProof.retirements[0].reason === "VOLUNTARY") {
    assert.equal(
      retirementProof.retirements[0].decisionRequest.retirementBranch,
      branch,
      "MERGE_GATE_VOLUNTARY_BRANCH_MISMATCH",
    );
    assert.equal(
      manifest.state,
      canonicalManifest.state,
      "MERGE_GATE_VOLUNTARY_STATE_CHANGED",
    );
    assert.equal(
      retirementProof.retirements[0].decisionRequest.preservedMaterialState,
      canonicalManifest.state,
      "MERGE_GATE_VOLUNTARY_STATE_MISMATCH",
    );
  }
  validateCandidateRetirementManifest(manifest, {
    claimId,
    expectedBaseSha: baseSha,
    canonicalManifest,
    evidence: retirementProof.retirements[0],
  });

  return {
    schemaVersion: 1,
    kind: "TDP_MERGE_GATE_DECISION",
    decision: "POLICY_SATISFIED",
    mode: "CLAIM_RETIREMENT",
    changeSetId: claimId,
    exactBaseSha: baseSha,
    exactHeadSha: headSha,
    changedFiles: changedFileCount,
    changedLines,
    unresolvedReviewThreads,
    retirementReason: retirementProof.retirements[0].reason,
  };
}

export function evaluateClaimAcquisitionMergeGate({
  manifest,
  registry,
  canonicalRegistry,
  claimId,
  canonicalEvents,
  events,
  branch,
  baseSha,
  headSha,
  authorizationPaths,
  changedFileCount,
  changedLines,
  currentPrNumber,
  liveItems,
  dependenciesSatisfied,
  unresolvedDependencies = [],
  unresolvedReviewThreads,
  trust,
  policy = DEFAULT_SCHEDULER_POLICY,
  now = Date.now(),
  ancestor = () => true,
}) {
  const acquisition = validateClaimAcquisitionTransition({
    manifest,
    registry,
    canonicalRegistry,
    claimId,
    canonicalEvents,
    events,
    branch,
    baseSha,
    headSha,
    authorizationPaths,
    changedFileCount,
  });
  normalizeObjective(manifest.objective);

  assert.ok(
    Number.isInteger(unresolvedReviewThreads) && unresolvedReviewThreads >= 0,
    "MERGE_GATE_REVIEW_THREAD_COUNT_INVALID",
  );
  assert.equal(
    unresolvedReviewThreads,
    0,
    "MERGE_GATE_UNRESOLVED_REVIEW_THREADS",
  );
  assert.equal(
    dependenciesSatisfied,
    true,
    "MERGE_GATE_DEPENDENCIES_UNRESOLVED",
  );
  assert.deepEqual(
    unresolvedDependencies,
    [],
    "MERGE_GATE_DEPENDENCY_LIST_NONEMPTY",
  );
  assert.ok(
    changedFileCount <= policy.hardFiles,
    "MERGE_GATE_HARD_FILE_LIMIT_EXCEEDED",
  );
  assert.ok(
    changedLines <= policy.hardLines,
    "MERGE_GATE_HARD_LINE_LIMIT_EXCEEDED",
  );

  validateClaimContext({
    registry,
    manifest,
    branch,
    currentBaseSha: baseSha,
    branchHeadSha: headSha,
    changedFiles: authorizationPaths,
    now,
    authority: "ORCHESTRATOR",
    isAncestor: ancestor,
    allowSerializedAcquisitionBookkeeping: true,
  });

  assert.equal(
    trust?.trusted,
    true,
    "MERGE_GATE_ACQUISITION_EXACT_HEAD_TRUST_REQUIRED",
  );
  assert.equal(
    trust?.authority,
    "TRUSTED_CLAIM_GUARD_EXACT_HEAD",
    "MERGE_GATE_ACQUISITION_TRUST_AUTHORITY_INVALID",
  );
  assert.equal(
    trust?.headSha,
    headSha,
    "MERGE_GATE_ACQUISITION_TRUST_HEAD_MISMATCH",
  );

  const others = (liveItems ?? []).filter(
    (item) => item?.prNumber !== currentPrNumber,
  );
  const invalidOthers = others.filter((item) => item?.invalid);
  assert.deepEqual(
    invalidOthers.map((item) => ({
      prNumber: item.prNumber ?? null,
      invalid: item.invalid,
    })),
    [],
    "MERGE_GATE_LIVE_WORK_ITEM_INVALID",
  );

  const openPrs = others.filter((item) => item?.openPr === true).length + 1;
  assert.ok(
    openPrs <= policy.activePrLimit,
    "MERGE_GATE_ACTIVE_PR_LIMIT_EXCEEDED",
  );
  assert.ok(
    policy.writerStates.includes(manifest.state),
    "MERGE_GATE_ACQUISITION_WRITER_STATE_POLICY_INVALID",
  );
  const activeWriters =
    others.filter((item) => item?.writerActive === true).length + 1;
  assert.ok(
    activeWriters <= policy.globalWriterLimit,
    "MERGE_GATE_GLOBAL_WIP_EXCEEDED",
  );

  const activeChangeSets = others
    .filter((item) => item?.writerActive === true && item?.changeSet)
    .map((item) => item.changeSet);
  const acquisitionBookkeepingPaths = new Set([
    ".github/morro-control/claims.json",
    ".github/morro-control/events.ndjson",
  ]);
  const collisions = findSemanticCollisions(manifest, activeChangeSets).filter(
    (collision) =>
      !(
        collision.kind === "path" &&
        acquisitionBookkeepingPaths.has(collision.value.split(" <-> ", 1)[0]) &&
        collision.value.split(" <-> ")[0] === collision.value.split(" <-> ")[1]
      ),
  );
  assert.deepEqual(collisions, [], "MERGE_GATE_SEMANTIC_COLLISION");

  return {
    schemaVersion: 1,
    kind: "TDP_MERGE_GATE_DECISION",
    decision: "POLICY_SATISFIED",
    mode: "CLAIM_ACQUISITION",
    transientOrchestratorPaths: acquisition.transientOrchestratorPaths,
    changeSetId: claimId,
    objective: manifest.objective,
    exactBaseSha: baseSha,
    exactHeadSha: headSha,
    changedFiles: changedFileCount,
    changedLines,
    activeWriters,
    openPrs,
    unresolvedReviewThreads,
    trustAuthority: trust.authority,
    collisions: [],
  };
}

export function evaluateMergeGate({
  manifest,
  registry,
  canonicalManifest,
  canonicalRegistry,
  branch,
  baseSha,
  headSha,
  authorizationPaths,
  changedFileCount,
  changedLines,
  currentPrNumber,
  liveItems,
  dependenciesSatisfied,
  unresolvedDependencies = [],
  unresolvedReviewThreads,
  policy = DEFAULT_SCHEDULER_POLICY,
  now = Date.now(),
  ancestor = () => true,
  reanchorProof,
}) {
  validateChangeSetV2(manifest);
  validateChangeSetV2(canonicalManifest);
  assert.ok(manifest.objective, "MERGE_GATE_OBJECTIVE_REQUIRED");
  normalizeObjective(manifest.objective);
  assert.ok(
    POLICY_STATES.has(manifest.state),
    "MERGE_GATE_STATE_NOT_POLICY_ELIGIBLE",
  );
  assert.match(baseSha ?? "", SHA, "MERGE_GATE_BASE_SHA_INVALID");
  assert.match(headSha ?? "", SHA, "MERGE_GATE_HEAD_SHA_INVALID");
  assert.equal(manifest.baseSha, baseSha, "MERGE_GATE_EXACT_BASE_MISMATCH");
  assert.equal(manifest.branch, branch, "MERGE_GATE_BRANCH_MISMATCH");
  assert.ok(
    Number.isInteger(currentPrNumber) && currentPrNumber > 0,
    "MERGE_GATE_PR_NUMBER_INVALID",
  );
  assert.ok(
    Number.isInteger(unresolvedReviewThreads) && unresolvedReviewThreads >= 0,
    "MERGE_GATE_REVIEW_THREAD_COUNT_INVALID",
  );
  assert.equal(
    unresolvedReviewThreads,
    0,
    "MERGE_GATE_UNRESOLVED_REVIEW_THREADS",
  );
  assert.equal(
    dependenciesSatisfied,
    true,
    "MERGE_GATE_DEPENDENCIES_UNRESOLVED",
  );
  assert.deepEqual(
    unresolvedDependencies,
    [],
    "MERGE_GATE_DEPENDENCY_LIST_NONEMPTY",
  );
  assert.ok(
    changedFileCount <= policy.hardFiles,
    "MERGE_GATE_HARD_FILE_LIMIT_EXCEEDED",
  );
  assert.ok(
    changedLines <= policy.hardLines,
    "MERGE_GATE_HARD_LINE_LIMIT_EXCEEDED",
  );
  for (const required of REQUIRED_REMOTE_EVIDENCE) {
    assert.ok(
      manifest.proof.requiredRemoteEvidence.includes(required),
      "MERGE_GATE_REMOTE_EVIDENCE_REQUIRED:" + required,
    );
  }

  const transition = resolveCanonicalClaimTransition({
    canonicalRegistry,
    candidateRegistry: registry,
    branch,
  });
  assert.equal(
    transition.id,
    manifest.id,
    "MERGE_GATE_CLAIM_CHANGESET_ID_MISMATCH",
  );
  const divergence = authorityDivergence({
    canonicalClaim: transition.canonicalClaim,
    candidateClaim: transition.candidateClaim,
    canonicalChangeSet: canonicalManifest,
    candidateChangeSet: manifest,
  });
  assert.equal(divergence, null, divergence ?? "MERGE_GATE_AUTHORITY_DIVERGED");

  const authority = authorizationPaths.includes(
    ".github/morro-control/claims.json",
  )
    ? "ORCHESTRATOR"
    : "WORKER";
  validateClaimContext({
    registry,
    manifest,
    branch,
    currentBaseSha: baseSha,
    branchHeadSha: headSha,
    changedFiles: authorizationPaths,
    now,
    authority,
    isAncestor: ancestor,
    reanchorProof,
  });

  const candidate = (liveItems ?? []).find(
    (item) => item?.prNumber === currentPrNumber,
  );
  assert.ok(candidate, "MERGE_GATE_LIVE_CANDIDATE_REQUIRED");
  assert.equal(candidate.openPr, true, "MERGE_GATE_CANDIDATE_NOT_OPEN");
  assert.equal(candidate.headSha, headSha, "MERGE_GATE_LIVE_HEAD_MISMATCH");
  assert.equal(
    candidate.changeSet?.id,
    manifest.id,
    "MERGE_GATE_LIVE_CHANGESET_ID_MISMATCH",
  );
  assert.equal(
    canonicalJson(candidate.changeSet),
    canonicalJson(manifest),
    "MERGE_GATE_LIVE_CHANGESET_MISMATCH",
  );
  assert.equal(candidate.invalid, null, "MERGE_GATE_LIVE_CANDIDATE_INVALID");
  assert.equal(
    candidate.trust?.trusted,
    true,
    "MERGE_GATE_EXACT_HEAD_TRUST_REQUIRED",
  );
  assert.equal(
    candidate.trust?.authority,
    "TRUSTED_CLAIM_GUARD_EXACT_HEAD",
    "MERGE_GATE_TRUST_AUTHORITY_INVALID",
  );

  const others = (liveItems ?? []).filter(
    (item) => item?.prNumber !== currentPrNumber,
  );
  const invalidOthers = others.filter((item) => item?.invalid);
  assert.deepEqual(
    invalidOthers.map((item) => ({
      prNumber: item.prNumber ?? null,
      invalid: item.invalid,
    })),
    [],
    "MERGE_GATE_LIVE_WORK_ITEM_INVALID",
  );
  const openPrs = others.filter((item) => item?.openPr === true).length + 1;
  assert.ok(
    openPrs <= policy.activePrLimit,
    "MERGE_GATE_ACTIVE_PR_LIMIT_EXCEEDED",
  );
  const candidateWriter = policy.writerStates.includes(manifest.state) ? 1 : 0;
  const activeWriters =
    others.filter((item) => item?.writerActive === true).length +
    candidateWriter;
  assert.ok(
    activeWriters <= policy.globalWriterLimit,
    "MERGE_GATE_GLOBAL_WIP_EXCEEDED",
  );

  const activeChangeSets = others
    .filter((item) => item?.writerActive === true && item?.changeSet)
    .map((item) => item.changeSet);
  const collisions = findSemanticCollisions(manifest, activeChangeSets);
  assert.deepEqual(collisions, [], "MERGE_GATE_SEMANTIC_COLLISION");

  return {
    schemaVersion: 1,
    kind: "TDP_MERGE_GATE_DECISION",
    decision: "POLICY_SATISFIED",
    changeSetId: manifest.id,
    objective: manifest.objective,
    exactBaseSha: baseSha,
    exactHeadSha: headSha,
    changedFiles: changedFileCount,
    changedLines,
    activeWriters,
    openPrs,
    unresolvedReviewThreads,
    trustAuthority: candidate.trust.authority,
    collisions: [],
  };
}

export function countUnresolvedReviewThreads({
  repository,
  prNumber,
  exec = execFileSync,
}) {
  const [owner, name] = String(repository).split("/");
  assert.ok(owner && name, "MERGE_GATE_REPOSITORY_INVALID");
  assert.ok(
    Number.isInteger(prNumber) && prNumber > 0,
    "MERGE_GATE_PR_NUMBER_INVALID",
  );
  const query = [
    "query($owner:String!,$name:String!,$number:Int!,$cursor:String){",
    "repository(owner:$owner,name:$name){pullRequest(number:$number){",
    "reviewThreads(first:100,after:$cursor){nodes{isResolved}",
    "pageInfo{hasNextPage endCursor}}}}}",
  ].join("");
  let cursor = null;
  let unresolved = 0;
  for (;;) {
    const args = [
      "api",
      "graphql",
      "-f",
      "query=" + query,
      "-F",
      "owner=" + owner,
      "-F",
      "name=" + name,
      "-F",
      "number=" + prNumber,
    ];
    if (cursor) args.push("-F", "cursor=" + cursor);
    const raw = exec("gh", args, {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
    const data = JSON.parse(raw);
    const threads = data?.data?.repository?.pullRequest?.reviewThreads ?? null;
    assert.ok(threads, "MERGE_GATE_REVIEW_THREADS_UNAVAILABLE");
    unresolved += (threads.nodes ?? []).filter(
      (thread) => thread?.isResolved !== true,
    ).length;
    if (!threads.pageInfo?.hasNextPage) break;
    cursor = threads.pageInfo?.endCursor;
    assert.ok(cursor, "MERGE_GATE_REVIEW_THREAD_CURSOR_INVALID");
  }
  return unresolved;
}

// Called only with metadata fetched by the trusted caller from the current run.
// An authentic receipt is a prerequisite, never authorization.
const metaPaths = [
  ".morro/ownership.json",
  "tooling/fabric/ownership-path.test.mjs",
];

export function inspectProtectedInventory({
  trustedDir,
  candidateDir,
  baseSha,
  headSha,
  manifest,
  files,
  path,
  branch,
  inspectOwnershipAddition,
  inspectProtectedScope,
  phase = "LOCAL_PROVEN",
}) {
  assert.ok(["IMPLEMENTING", "LOCAL_PROVEN"].includes(phase), "META_PHASE");
  const read = (dir, ref, file) => {
    assert.match(
      git(dir, "ls-tree", ref, "--", file),
      /^100644 blob /u,
      "LEAN_REGULAR",
    );
    const bytes = execFileSync("git", ["-C", dir, "show", ref + ":" + file]);
    const text = bytes.toString("utf8");
    assert.ok(Buffer.from(text).equals(bytes), "LEAN_UTF8");
    return text;
  };
  const risk = JSON.parse(read(trustedDir, baseSha, ".morro/risk-policy.json"));
  const ownership = JSON.parse(read(trustedDir, baseSha, metaPaths[0]));
  if (!files.some((f) => metaPaths.includes(f)))
    return inspectProtectedScope(
      manifest,
      files,
      baseSha,
      branch,
      risk,
      ownership,
      phase,
    );
  validateChangeSetV2(manifest);
  assert.deepEqual(
    [...manifest.owns.paths].sort(),
    [...files].sort(),
    "META_MANIFEST",
  );
  assert.equal(path, ".morro/changesets/" + manifest.id + ".json", "META_ID");
  assert.equal(manifest.branch, branch, "META_BRANCH");
  assert.notEqual(branch, "main", "META_MAIN");
  assert.equal(manifest.baseSha, baseSha, "META_BASE");
  assert.equal(manifest.state, phase, "META_STATE");
  assert.equal(manifest.risk, "critical", "META_RISK");
  assert.ok(manifest.owns.contracts.includes("platform-authz"), "META_AUTH");
  const owners = (f) =>
    ownership.domains.filter((d) =>
      d.pathPrefixes.some((p) => (p.endsWith("/") ? f.startsWith(p) : f === p)),
    );
  const inventory = files.filter((f) => f !== path);
  const missing = inventory.filter(
    (f) => !metaPaths.includes(f) && owners(f).length === 0,
  );
  assert.equal(missing.length, 1, "META_UNIQUE");
  const [expectedPath] = missing;
  for (const f of inventory) {
    read(trustedDir, baseSha, f);
    read(candidateDir, headSha, f);
  }
  const blobs = (dir, ref) =>
    Object.fromEntries(metaPaths.map((f) => [f, read(dir, ref, f)]));
  const before = blobs(trustedDir, baseSha);
  const after = blobs(candidateDir, headSha);
  const meta = inspectOwnershipAddition(
    before,
    after,
    inventory,
    expectedPath,
    manifest.risk,
  );
  assert.deepEqual(
    meta,
    { path: expectedPath, owner: "auth", risk: "critical", admitted: false },
    "META_RESULT",
  );
  for (const file of files) {
    const domains =
      file === expectedPath
        ? ownership.domains.filter((d) => d.id === "auth")
        : owners(file);
    assert.equal(domains.length, 1, "META_OWNER");
    for (const c of domains[0].contracts)
      assert.ok(manifest.owns.contracts.includes(c), "META_CONTRACT");
  }
  for (const c of [...manifest.owns.contracts, ...manifest.reads.contracts])
    assert.ok(Object.hasOwn(risk.semanticRiskFloor, c), "META_UNKNOWN");
  for (const e of risk.levels.critical.required)
    assert.ok(manifest.requiredEvidence.includes(e), "META_EVIDENCE");
  return Object.freeze({
    manifestPath: path,
    phase: manifest.state,
    risk: manifest.risk,
    ownershipAddition: expectedPath,
    admitted: false,
  });
}

export function manifestIdentities(manifest, bytes) {
  assert.deepEqual(
    JSON.parse(bytes.toString("utf8")),
    manifest,
    "LEAN_MANIFEST_BYTES",
  );
  return {
    manifestDigest: changeSetDigest(manifest),
    manifestBytesDigest:
      "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  };
}

const deepHash = (data) =>
  "sha256:" + createHash("sha256").update(data).digest("hex");
const qualityPath = ".github/workflows/quality.yml";

function qualityIdentity(expected, run) {
  const id = run.id;
  assert.ok(Number.isSafeInteger(id) && id > 0, "DEEP_ID");
  assert.equal(run.path, qualityPath, "DEEP_WORKFLOW");
  assert.equal(run.event, "pull_request", "DEEP_EVENT");
  assert.equal(run.repository.full_name, expected.repository, "DEEP_REPO");
  assert.equal(run.head_repository.full_name, expected.repository, "DEEP_FORK");
  assert.equal(run.head_sha, expected.headSha, "DEEP_HEAD");
  assert.equal(run.head_branch, expected.branch, "DEEP_BRANCH");
  assert.equal(run.run_attempt, 1, "DEEP_REPLAY");
  return id;
}
export function checkProtectedQualityOrigin(expected, run, jobs, artifacts) {
  const id = qualityIdentity(expected, run);
  assert.ok(
    run.status === "completed" && run.conclusion === "success",
    "DEEP_PENDING",
  );
  assert.equal(run.pull_requests.length, 1, "DEEP_PR_COUNT");
  const [pr] = run.pull_requests;
  assert.equal(pr.number, expected.prNumber, "DEEP_PR");
  assert.equal(pr.base.ref, "main", "DEEP_TARGET");
  assert.equal(pr.base.sha, expected.baseSha, "DEEP_BASE");
  assert.equal(pr.head.sha, expected.headSha, "DEEP_PR_HEAD");
  assert.equal(pr.head.ref, expected.branch, "DEEP_PR_BRANCH");
  for (const name of ["Core Quality", "quality"]) {
    const matched = jobs.filter((j) => j.name === name);
    assert.equal(matched.length, 1, "DEEP_JOB_COUNT");
    const [job] = matched;
    assert.ok(
      job.run_id === id &&
        job.run_attempt === 1 &&
        job.head_sha === expected.headSha &&
        job.status === "completed" &&
        job.conclusion === "success",
      "DEEP_JOB",
    );
  }
  const core = jobs.find((j) => j.name === "Core Quality");
  for (const name of [
    "Pin protected candidate before installing dependencies",
    "Protected exact HEAD pnpm check",
    "Preserve protected check evidence",
  ]) {
    const steps = core.steps.filter((s) => s.name === name);
    assert.ok(
      steps.length === 1 && steps[0].conclusion === "success",
      "DEEP_CORE_STEP",
    );
  }
  const [quality, deep] = ["quality", "deep"].map((kind) => {
    const matches = artifacts.filter(
      (a) => a.name === "ci-" + kind + "-" + id + "-1",
    );
    assert.equal(matches.length, 1, "DEEP_ARTIFACT_COUNT");
    const [a] = matches;
    assert.ok(
      Number.isSafeInteger(a.id) &&
        a.id > 0 &&
        a.expired === false &&
        a.workflow_run.id === id &&
        a.workflow_run.head_sha === expected.headSha,
      "DEEP_ARTIFACT",
    );
    assert.match(a.digest, /^sha256:[0-9a-f]{64}$/u, "DEEP_DIGEST");
    return a;
  });
  assert.notEqual(quality.id, deep.id, "DEEP_ALIAS");
  // Proposed contract, not provided by current base. Only the isolated
  // aggregate job may bind the IDs and service digests of both uploads.
  const seal = [
    "Bind protected proof",
    quality.id,
    quality.digest,
    deep.id,
    deep.digest,
  ].join(" ");
  const steps = jobs
    .find((j) => j.name === "quality")
    .steps.filter((s) => s.name === seal);
  assert.ok(
    steps.length === 1 && steps[0].conclusion === "success",
    "DEEP_TRUSTED_SEAL_MISSING",
  );
  return { quality, deep };
}

export function decodeProtectedQualityZip(bytes, kind) {
  assert.ok(["quality", "deep"].includes(kind), "DEEP_KIND");
  const raw = execFileSync(
    "python3",
    [
      "-I",
      "-c",
      [
        "import sys,io,zipfile,json,hashlib,stat",
        "z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))",
        "names=['ci-quality-proof.json'] if sys.argv[1]=='quality' else ['receipt.json','check.log']",
        "if sorted(z.namelist())!=sorted(names) or sum(f.file_size for f in z.infolist())>33554432: raise ValueError('scope')",
        "if any(stat.S_ISLNK(f.external_attr >> 16) for f in z.infolist()): raise ValueError('DEEP_SYMLINK')",
        "print(json.dumps([json.loads(z.read(names[0])),hashlib.sha256(z.read(names[1])).hexdigest() if len(names)==2 else None]))",
      ].join("\n"),
      kind,
    ],
    { input: bytes, maxBuffer: 8388608, timeout: 10000 },
  );
  return JSON.parse(raw);
}
export function bindProtectedDeepReceipt(receipt, expected, id, logSha256) {
  assert.ok(
    receipt && typeof receipt === "object" && !Array.isArray(receipt),
    "DEEP_FIELDS",
  );
  assert.deepEqual(
    Object.keys(receipt).sort(),
    [
      "exitCode",
      "logSha256",
      "plan",
      "planDigest",
      "receiptDigest",
      "schemaVersion",
    ],
    "DEEP_FIELDS",
  );
  const { receiptDigest, ...body } = receipt;
  const { plan, planDigest } = body;
  assert.equal(body.schemaVersion, 1, "DEEP_SCHEMA");
  assert.equal(
    receiptDigest,
    deepHash(canonicalJson(body)).slice(7),
    "DEEP_BODY",
  );
  assert.equal(
    planDigest,
    deepHash(canonicalJson(plan)).slice(7),
    "DEEP_PLAN_DIGEST",
  );
  assert.equal(body.exitCode, 0, "DEEP_EXIT");
  assert.match(logSha256, /^[0-9a-f]{64}$/u, "DEEP_LOG_HASH");
  assert.notEqual(logSha256, deepHash("").slice(7), "DEEP_EMPTY_LOG");
  assert.equal(body.logSha256, logSha256, "DEEP_LOG");
  assert.deepEqual(
    plan,
    {
      repository: expected.repository,
      runId: String(id),
      runAttempt: 1,
      job: "core-quality",
      baseSha: expected.baseSha,
      headSha: expected.headSha,
      treeSha: expected.treeSha,
      mergeSha: expected.mergeSha,
      branch: expected.branch,
      changeSetId: expected.changeSetId,
      manifestDigest: expected.manifestDigest,
      manifestBytesSha256: expected.manifestBytesDigest.slice(7),
      risk: expected.risk,
      profile: "DEEP_PROOF",
      command: ["pnpm", "check"],
      scriptSha256: expected.scriptSha256,
      lockfileSha256: expected.lockfileSha256,
    },
    "DEEP_PLAN_MISMATCH",
  );
  return Object.freeze({
    admitted: false,
    logDigest: "sha256:" + logSha256,
    runId: id,
    attempt: 1,
  });
}
async function qualityBytes(endpoint) {
  const response = await fetch("https://api.github.com/" + endpoint, {
    headers: { Authorization: "Bearer " + process.env.GH_TOKEN },
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, 200, "DEEP_DOWNLOAD");
  const chunks = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    assert.ok(size <= 16777216, "DEEP_SIZE");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

export async function waitForProtectedQuality(
  expected,
  api,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  const root = "repos/" + expected.repository + "/actions/";
  const query =
    root +
    "workflows/quality.yml/runs?event=pull_request&head_sha=" +
    expected.headSha +
    "&per_page=100";
  let id;
  const deadline = Date.now() + 480000;
  for (let i = 0; i <= 24 && Date.now() <= deadline; i++) {
    const page = await api(query);
    assert.equal(
      page.total_count,
      page.workflow_runs.length,
      "DEEP_PARTIAL_LIST",
    );
    if (page.total_count === 0 && id === undefined && i < 3) {
      await pause(20000);
      continue;
    }
    assert.equal(page.total_count, 1, "DEEP_UNIQUE_RUN");
    const [run] = page.workflow_runs;
    const current = qualityIdentity(expected, run);
    id ??= current;
    assert.equal(current, id, "DEEP_RUN_MOVED");
    if (run.status === "completed") {
      assert.equal(run.conclusion, "success", "DEEP_CONCLUSION");
      return id;
    }
    assert.ok(
      ["queued", "in_progress", "requested", "pending", "waiting"].includes(
        run.status,
      ) && run.conclusion === null,
      "DEEP_STATUS",
    );
    if (i < 24 && Date.now() + 20000 <= deadline) await pause(20000);
    else break;
  }
  assert.fail("DEEP_QUALITY_PENDING");
}

export async function verifyProtectedDeepProofAtHead({
  expected,
  api,
  trustedDir,
}) {
  assert.equal(
    git(trustedDir, "rev-parse", "HEAD"),
    expected.baseSha,
    "DEEP_TRUST_BASE",
  );
  const source = git(trustedDir, "show", expected.baseSha + ":" + qualityPath);
  assert.ok(
    source.includes("Bind protected proof "),
    "DEEP_PRODUCER_NOT_INSTALLED",
  );
  const root = "repos/" + expected.repository + "/actions/";
  const id = await waitForProtectedQuality(expected, api);
  const url = root + "runs/" + id;
  const run = await api(url);
  assert.equal(run.id, id, "DEEP_ORIGIN");
  const jobs = await api(url + "/attempts/1/jobs?per_page=100");
  const artifacts = await api(url + "/artifacts?per_page=100");
  assert.ok(
    jobs.total_count === jobs.jobs.length &&
      artifacts.total_count === artifacts.artifacts.length,
    "DEEP_INCOMPLETE",
  );
  const { quality, deep } = checkProtectedQualityOrigin(
    expected,
    run,
    jobs.jobs,
    artifacts.artifacts,
  );
  const readZip = async (artifact, kind) => {
    const bytes = await qualityBytes(
      root + "artifacts/" + artifact.id + "/zip",
    );
    assert.equal(deepHash(bytes), artifact.digest, "DEEP_ZIP");
    return decodeProtectedQualityZip(bytes, kind);
  };
  const [q] = await readZip(quality, "quality");
  const [receipt, logSha256] = await readZip(deep, "deep");
  const bound = bindProtectedDeepReceipt(receipt, expected, id, logSha256);
  const merge = await api(
    "repos/" + expected.repository + "/git/commits/" + expected.mergeSha,
  );
  assert.equal(merge.sha, expected.mergeSha, "DEEP_MERGE_SHA");
  assert.deepEqual(
    merge.parents.map((p) => p.sha),
    [expected.baseSha, expected.headSha],
    "DEEP_PARENTS",
  );
  assert.equal(merge.tree.sha, expected.treeSha, "DEEP_MERGE_TREE");
  assert.equal(q.result, "PASS", "DEEP_QUALITY");
  const plan = q.executionProof.plan;
  assert.ok(
    plan.runId === String(id) &&
      plan.runAttempt === 1 &&
      plan.repository === expected.repository,
    "DEEP_PLAN_RUN",
  );
  assert.ok(
    q.executionProof.receipts.every((r) => r.runAttempt === 1),
    "DEEP_CHILD_REPLAY",
  );
  // Never relabel a synthetic merge as a PR HEAD.
  assert.equal(q.sourceSha, expected.mergeSha, "DEEP_SYNTHETIC_SOURCE");
  assert.equal(q.treeSha, expected.treeSha, "DEEP_TREE");
  assert.equal(
    q.lockfileDigest,
    deepHash(
      execFileSync("git", [
        "-C",
        trustedDir,
        "show",
        expected.baseSha + ":pnpm-lock.yaml",
      ]),
    ),
    "DEEP_LOCK",
  );
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      [
        'import {verifyQualityProof,suiteManifest} from "./tooling/ci/suite-scheduler.mjs";',
        'import assert from "node:assert/strict"; import {readFileSync} from "node:fs";',
        'const q=JSON.parse(readFileSync(0,"utf8"));',
        "assert.deepEqual([...q.selected].sort(),suiteManifest.suites.map(s=>s.workflow).sort());",
        'assert.equal(verifyQualityProof(q).result,"PASS");',
      ].join("\n"),
    ],
    {
      cwd: trustedDir,
      input: JSON.stringify(q),
      timeout: 15000,
      env: { PATH: process.env.PATH },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const terminal = await api(url);
  assert.equal(terminal.id, id, "DEEP_TERMINAL");
  checkProtectedQualityOrigin(
    expected,
    terminal,
    jobs.jobs,
    artifacts.artifacts,
  );
  return bound;
}

export function checkProtectedSnapshot({
  live,
  fronts,
  manifest,
  files,
  baseSha,
  headSha,
  repository,
  prNumber,
  dependencies,
  policy,
  lines,
  threads,
}) {
  assert.equal(live.authority, "TRUSTED_PR_EXACT_HEADS", "LEAN_SOURCE");
  assert.equal(live.mainSha, baseSha, "LEAN_MAIN");
  assert.equal(live.items.length, 1, "LEAN_SERIAL");
  assert.equal(fronts.length, 1, "LEAN_SERIAL");
  const [item] = live.items;
  const [pr] = fronts;
  // The unchanged legacy collector has no descriptor for an unregistered PR.
  // Only the expected absence is accepted as an observation, never as authority.
  assert.equal(item.invalid, "CLAIM_MISSING", "LEAN_LEGACY");
  assert.ok(
    !item.claim && !item.changeSet && !item.mode && item.writerActive === false,
    "LEAN_WRITER",
  );
  assert.equal(item.openPr, true, "LEAN_CLOSED");
  assert.equal(item.draft, false, "LEAN_DRAFT");
  assert.equal(item.headSha, headSha, "LEAN_HEAD");
  assert.equal(item.prNumber, prNumber, "LEAN_PR");
  assert.equal(item.branch, manifest.branch, "LEAN_BRANCH");
  assert.equal(pr.number, prNumber, "LEAN_PR");
  assert.equal(pr.state, "open", "LEAN_CLOSED");
  assert.equal(pr.draft, false, "LEAN_DRAFT");
  assert.equal(pr.auto_merge, null, "LEAN_AUTO");
  assert.equal(pr.head.repo.full_name, repository, "LEAN_REPO");
  assert.equal(pr.head.ref, manifest.branch, "LEAN_BRANCH");
  assert.equal(pr.head.sha, headSha, "LEAN_HEAD");
  assert.equal(pr.base.sha, baseSha, "LEAN_BASE");
  assert.equal(pr.base.ref, "main", "LEAN_BASE");
  assert.deepEqual([...pr.paths].sort(), [...files].sort(), "LEAN_PATHS");
  assert.deepEqual(
    [...manifest.owns.paths].sort(),
    [...files].sort(),
    "LEAN_SCOPE",
  );
  assert.equal(threads, 0, "LEAN_THREADS");
  assert.equal(dependencies.satisfied, true, "LEAN_DEPENDENCY");
  assert.deepEqual(dependencies.unresolved, [], "LEAN_DEPENDENCY");
  assert.ok(
    files.length <= policy.hardFiles && lines <= policy.hardLines,
    "LEAN_BUDGET",
  );
  return Object.freeze({ prNumber, headSha, baseSha, admitted: false });
}

const automatedReviews = new WeakSet();
export function verifyProtectedReceipt({
  repository,
  run,
  attempt,
  artifact,
  archive,
  result,
  baseSha,
  headSha,
  baseTree,
  tree,
  manifest,
  files,
  runId,
  prNumber,
}) {
  const pin =
    "luizanunciostoca/touristic-digital-platform/.github/workflows/morro-agent-profiles-trusted.yml@504d587c9eb780cff01aae71d377b2c2aec99054";
  for (const sha of [baseSha, headSha, baseTree, tree]) assert.match(sha, SHA);
  for (const id of [runId, attempt, prNumber, artifact.id])
    assert.ok(Number.isSafeInteger(id) && id > 0, "PROTECTED_ID");
  assert.equal(result, "success", "PROTECTED_JOB");
  assert.equal(run.id, runId, "PROTECTED_RUN");
  assert.equal(run.run_attempt, attempt, "PROTECTED_ATTEMPT");
  assert.equal(attempt, 1, "PROTECTED_ATTEMPT_UNBOUND");
  assert.equal(run.repository.full_name, repository, "PROTECTED_REPOSITORY");
  assert.equal(
    run.path,
    ".github/workflows/morro-merge-gate.yml",
    "PROTECTED_CALLER",
  );
  assert.equal(run.event, "pull_request", "PROTECTED_EVENT");
  assert.equal(run.head_sha, headSha, "PROTECTED_HEAD");
  assert.equal(run.pull_requests.length, 1, "PROTECTED_PR_COUNT");
  const [pr] = run.pull_requests;
  assert.equal(pr.number, prNumber, "PROTECTED_PR");
  assert.equal(pr.head.sha, headSha, "PROTECTED_PR_HEAD");
  assert.equal(pr.base.sha, baseSha, "PROTECTED_BASE");
  assert.equal(pr.base.ref, "main", "PROTECTED_TARGET");
  assert.equal(pr.head.ref, manifest.branch, "PROTECTED_BRANCH");
  assert.equal(
    run.referenced_workflows.filter(
      (w) => w.path === pin && w.sha === pin.split("@")[1],
    ).length,
    1,
    "PROTECTED_PIN",
  );
  assert.equal(artifact.expired, false, "PROTECTED_EXPIRED");
  assert.equal(artifact.workflow_run.id, runId, "PROTECTED_ARTIFACT_RUN");
  assert.equal(
    artifact.workflow_run.head_sha,
    headSha,
    "PROTECTED_ARTIFACT_HEAD",
  );
  assert.equal(
    artifact.name,
    "automated-independent-proof-" + headSha,
    "PROTECTED_NAME",
  );
  assert.ok(
    Buffer.isBuffer(archive) && archive.length <= 1048576,
    "PROTECTED_SIZE",
  );
  assert.equal(
    artifact.digest,
    "sha256:" + createHash("sha256").update(archive).digest("hex"),
    "PROTECTED_DIGEST",
  );
  const proof = JSON.parse(
    execFileSync(
      "python3",
      [
        "-I",
        "-c",
        [
          "import io, sys, zipfile",
          "z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))",
          "entry, = z.infolist()",
          "import stat",
          "if stat.S_ISLNK(entry.external_attr >> 16): raise ValueError('PROTECTED_SYMLINK')",
          "if entry.filename != 'automated-independent-proof.json' or entry.file_size > 524288: raise ValueError('invalid proof')",
          "sys.stdout.buffer.write(z.read(entry))",
        ].join("\n"),
      ],
      { input: archive, maxBuffer: 524288, timeout: 5000, encoding: "utf8" },
    ),
  );
  assert.equal(manifest.state, "LOCAL_PROVEN", "PROTECTED_LOCAL");
  assert.equal(manifest.baseSha, baseSha, "PROTECTED_MANIFEST_BASE");
  for (const [key, expected] of Object.entries({
    contract: "MORRO-AUTOMATED-INDEPENDENT-PROOF",
    status: "pass",
    authority: "AUTOMATED-INDEPENDENT-PROOF",
    exactHead: headSha,
    treeSha: tree,
    currentBaseSha: baseSha,
    manifestBaseSha: baseSha,
    trustedValidatorSha: baseSha,
    trustedValidatorTreeSha: baseTree,
    changeSetId: manifest.id,
    manifestState: "LOCAL_PROVEN",
    state: "REMOTE_PROVEN",
    provenState: "REMOTE_PROVEN",
    remotePromotionApplied: true,
    workflowRunId: String(runId),
    transientOrchestratorPaths: [],
  }))
    assert.deepEqual(proof[key], expected, "PROTECTED_PROOF_" + key);
  assert.deepEqual(
    [...proof.changedFiles].sort(),
    [...files].sort(),
    "PROTECTED_FILES",
  );
  assert.deepEqual(
    [...proof.ownedPatterns].sort(),
    [...files].sort(),
    "PROTECTED_OWNS",
  );
  assert.deepEqual(
    [...manifest.owns.paths].sort(),
    [...files].sort(),
    "PROTECTED_SCOPE",
  );
  assert.equal(
    typeof proof.humanReviewerRequired,
    "boolean",
    "PROTECTED_REVIEW_POLICY",
  );
  const receipt = Object.freeze({
    artifactId: artifact.id,
    digest: artifact.digest,
    headSha,
    authority: proof.authority,
    humanReviewerRequired: proof.humanReviewerRequired,
    admitted: false,
  });
  if (proof.humanReviewerRequired === false) automatedReviews.add(receipt);
  return receipt;
}

export function assertProtectedPublisher({
  trustedDir,
  repository,
  baseSha,
  headSha,
  branch,
  pr,
  event,
  review,
  originalActorId,
}) {
  assert.match(baseSha, SHA, "PUBLISH_BASE");
  assert.match(headSha, SHA, "PUBLISH_HEAD");
  assert.equal(git(trustedDir, "rev-parse", "HEAD"), baseSha, "PUBLISH_BASE");
  const policy = JSON.parse(
    git(trustedDir, "show", baseSha + ":.morro/fabric.json"),
  );
  const id = policy.protectedIntegratorUserId;
  assert.ok(Number.isSafeInteger(id) && id > 0, "PUBLISH_ID_UNBOUND");
  assert.ok(["opened", "synchronize"].includes(event.action), "PUBLISH_EVENT");
  assert.equal(event.repository.full_name, repository, "PUBLISH_REPO");
  assert.equal(originalActorId, String(id), "PUBLISH_ORIGINAL_ACTOR");
  assert.equal(event.sender.type, "User", "PUBLISH_TYPE");
  assert.equal(event.sender.id, id, "PUBLISH_ACTOR");
  assert.equal(event.number, pr.number, "PUBLISH_PR");
  for (const p of [event.pull_request, pr]) {
    assert.equal(p.number, pr.number, "PUBLISH_PR");
    assert.equal(p.user.type, "User", "PUBLISH_TYPE");
    assert.equal(p.user.id, id, "PUBLISH_AUTHOR");
    assert.equal(p.head.repo.full_name, repository, "PUBLISH_FORK");
    assert.equal(p.base.repo.full_name, repository, "PUBLISH_REPO");
    assert.equal(p.head.ref, branch, "PUBLISH_BRANCH");
    assert.equal(p.head.sha, headSha, "PUBLISH_HEAD");
    assert.equal(p.base.ref, "main", "PUBLISH_TARGET");
    assert.equal(p.base.sha, baseSha, "PUBLISH_BASE");
  }
  if (event.action === "synchronize")
    assert.equal(event.after, headSha, "PUBLISH_AFTER");
  assert.equal(pr.state, "open", "PUBLISH_STATE");
  assert.equal(pr.draft, false, "PUBLISH_DRAFT");
  assert.equal(pr.auto_merge, null, "PUBLISH_AUTO");
  if (automatedReviews.has(review)) {
    assert.equal(review.headSha, headSha, "PUBLISH_REVIEW_HEAD");
    return;
  }
  assert.equal(
    review.authority,
    "EXACT_HEAD_INDEPENDENT_APPROVAL",
    "PUBLISH_REVIEW",
  );
  assert.equal(review.headSha, headSha, "PUBLISH_REVIEW_HEAD");
  assert.ok(
    Number.isSafeInteger(review.reviewerId) &&
      review.reviewerId > 0 &&
      review.reviewerId !== id,
    "PUBLISH_REVIEWER",
  );
}

export async function runMergeGate({
  candidateDir,
  trustedDir = process.cwd(),
  repository,
  prNumber,
  headSha,
  baseSha,
  branch,
  api = githubApi,
  reviewThreadCounter = countUnresolvedReviewThreads,
  liveCollector = collectCoordinatedPullWork,
  dependencyEvaluator = evaluateDependenciesAtMain,
  retirementProofBuilder = buildMergedRetirementProof,
  trustEvidenceVerifier = verifyTrustedClaimEvidence,
} = {}) {
  assert.ok(candidateDir, "MERGE_GATE_CANDIDATE_DIR_REQUIRED");
  assert.ok(trustedDir, "MERGE_GATE_TRUSTED_DIR_REQUIRED");
  assert.match(headSha ?? "", SHA, "MERGE_GATE_HEAD_SHA_INVALID");
  assert.match(baseSha ?? "", SHA, "MERGE_GATE_BASE_SHA_INVALID");
  assert.ok(branch, "MERGE_GATE_BRANCH_REQUIRED");
  assert.ok(repository, "MERGE_GATE_REPOSITORY_REQUIRED");

  assert.equal(
    git(trustedDir, "rev-parse", "HEAD"),
    baseSha,
    "MERGE_GATE_TRUSTED_HEAD_MISMATCH",
  );
  assert.equal(
    git(candidateDir, "rev-parse", "HEAD"),
    headSha,
    "MERGE_GATE_CANDIDATE_HEAD_MISMATCH",
  );
  assert.ok(
    isAncestor(candidateDir, baseSha, headSha),
    "MERGE_GATE_BASE_NOT_ANCESTOR",
  );

  const root = "repos/" + repository;
  const pr = await api(root + "/pulls/" + prNumber);
  assert.equal(pr?.number, prNumber, "MERGE_GATE_PR_IDENTITY_INVALID");
  assert.equal(pr?.head?.sha, headSha, "MERGE_GATE_PR_HEAD_MISMATCH");
  assert.equal(pr?.head?.ref, branch, "MERGE_GATE_PR_BRANCH_MISMATCH");
  assert.equal(
    pr?.head?.repo?.full_name,
    repository,
    "MERGE_GATE_FORK_FORBIDDEN",
  );
  assert.equal(pr?.base?.sha, baseSha, "MERGE_GATE_PR_BASE_MISMATCH");
  assert.equal(pr?.base?.ref, "main", "MERGE_GATE_BASE_BRANCH_INVALID");

  const firstMain = await api(root + "/commits/main");
  assert.equal(firstMain?.sha, baseSha, "MERGE_GATE_MAIN_MOVED_BEFORE_PROOF");

  const canonicalRegistry = readJson(
    trustedDir,
    ".github/morro-control/claims.json",
  );
  const registry = readJson(candidateDir, ".github/morro-control/claims.json");
  const policy = await loadSchedulerPolicy(
    join(trustedDir, ".morro/scheduler-policy.json"),
  );
  const diff = diffEvidence({ candidateDir, baseSha, headSha });
  assert.equal(
    diff.changedFileCount,
    pr?.changed_files,
    "MERGE_GATE_PR_FILE_COUNT_MISMATCH",
  );
  assert.equal(
    diff.additions,
    pr?.additions,
    "MERGE_GATE_PR_ADDITIONS_MISMATCH",
  );
  assert.equal(
    diff.deletions,
    pr?.deletions,
    "MERGE_GATE_PR_DELETIONS_MISMATCH",
  );

  const additions = diff.authorizationPaths.filter(
    (p) =>
      /^\.morro\/changesets\/MD-[A-Z0-9-]+\.json$/u.test(p) &&
      !git(trustedDir, "ls-tree", baseSha, "--", p),
  );
  if (
    additions.length &&
    diff.authorizationPaths.every(
      (p) =>
        additions.includes(p) ||
        metaPaths.includes(p) ||
        /^(apps|packages|services)\//u.test(p),
    ) &&
    !diff.authorizationPaths.includes(".github/morro-control/claims.json")
  ) {
    assert.equal(additions.length, 1, "PROTECTED_MANIFEST_COUNT");
    const [path] = additions;
    assert.deepEqual(canonicalRegistry.claims, {}, "PROTECTED_EXISTING_CLAIMS");
    assert.match(
      git(candidateDir, "ls-tree", headSha, "--", path),
      /^100644 blob /u,
    );
    const manifest = JSON.parse(
      git(candidateDir, "show", headSha + ":" + path),
    );
    const files = execFileSync(
      "git",
      [
        "-C",
        candidateDir,
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        baseSha,
        headSha,
      ],
      { encoding: "utf8" },
    )
      .split("\0")
      .filter(Boolean);
    const { inspectOwnershipAddition, inspectProtectedScope } =
      await import("../fabric/ordinary-pr-policy.mjs");
    const scope = inspectProtectedInventory({
      trustedDir,
      candidateDir,
      baseSha,
      headSha,
      manifest,
      files,
      path,
      branch,
      inspectOwnershipAddition,
      inspectProtectedScope,
    });
    assert.equal(scope.manifestPath, path, "PROTECTED_PATH");
    assert.equal(scope.admitted, false, "PROTECTED_DIAGNOSTIC");
    assert.equal(
      process.env.GITHUB_EVENT_NAME,
      "pull_request",
      "PROTECTED_EVENT",
    );
    assert.equal(process.env.PROTECTED_MANIFEST, path, "PROTECTED_ROUTE");
    const event = JSON.parse(
      readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
    );
    const runId = Number(process.env.GITHUB_RUN_ID);
    const attempt = Number(process.env.GITHUB_RUN_ATTEMPT);
    assert.equal(process.env.PROTECTED_RESULT, "success", "PROTECTED_JOB");
    const runPath = root + "/actions/runs/" + runId;
    const run = await api(runPath);
    const list = await api(runPath + "/artifacts?per_page=100");
    assert.equal(
      list.total_count,
      list.artifacts.length,
      "PROTECTED_INCOMPLETE",
    );
    const matches = list.artifacts.filter(
      (a) => a.name === "automated-independent-proof-" + headSha,
    );
    assert.equal(matches.length, 1, "PROTECTED_ARTIFACT_COUNT");
    const artifact = await api(root + "/actions/artifacts/" + matches[0].id);
    assert.equal(artifact.id, matches[0].id, "PROTECTED_ARTIFACT_ID");
    const response = await fetch(
      "https://api.github.com/" +
        root +
        "/actions/artifacts/" +
        artifact.id +
        "/zip",
      {
        headers: { Authorization: "Bearer " + process.env.GH_TOKEN },
        signal: AbortSignal.timeout(15000),
      },
    );
    assert.equal(response.status, 200, "PROTECTED_DOWNLOAD");
    const receipt = verifyProtectedReceipt({
      repository,
      run,
      runId,
      attempt,
      artifact,
      prNumber,
      archive: Buffer.from(await response.arrayBuffer()),
      result: process.env.PROTECTED_RESULT,
      baseSha,
      headSha,
      manifest,
      files,
      baseTree: git(trustedDir, "rev-parse", baseSha + "^{tree}"),
      tree: git(candidateDir, "rev-parse", headSha + "^{tree}"),
    });
    const reviewFor = async (current) => {
      if (receipt.humanReviewerRequired || scope.ownershipAddition)
        return verifyNativeIndependentReview(current, repository, api);
      // Still enforce any outstanding changes request or malformed review.
      try {
        return await verifyNativeIndependentReview(current, repository, api);
      } catch (error) {
        if (
          error.code !== "ERR_ASSERTION" ||
          error.message !== "NATIVE_INDEPENDENT_REVIEW_REQUIRED"
        )
          throw error;
        return receipt;
      }
    };
    const review = await reviewFor(pr);
    const publisher = (current) =>
      assertProtectedPublisher({
        trustedDir,
        repository,
        baseSha,
        headSha,
        branch,
        pr: current,
        event,
        review,
        originalActorId: process.env.MORRO_ORIGINAL_ACTOR_ID,
      });
    publisher(pr);
    const capture = async () => {
      const fronts = await nativeFrontSnapshot(
        repository,
        api,
        policy.activePrLimit,
      );
      const live = await collectCoordinatedPullWork({
        repository,
        api,
        policy,
      });
      const dependencies = await evaluateDependenciesAtMain({
        changeSet: manifest,
        repository,
        mainSha: baseSha,
        api,
      });
      const threads = await countUnresolvedReviewThreads({
        repository,
        prNumber,
      });
      checkProtectedSnapshot({
        live,
        fronts,
        manifest,
        files,
        baseSha,
        headSha,
        repository,
        prNumber,
        dependencies,
        policy,
        lines: diff.changedLines,
        threads,
      });
      publisher(fronts[0]);
      return fronts;
    };
    const fronts = await capture();
    const treeSha = git(candidateDir, "rev-parse", headSha + "^{tree}");
    const { manifestDigest, manifestBytesDigest } = manifestIdentities(
      manifest,
      execFileSync("git", ["-C", candidateDir, "show", headSha + ":" + path]),
    );
    assert.match(pr.merge_commit_sha ?? "", SHA, "DEEP_MERGE_MISSING");
    assert.equal(pr.mergeable, true, "DEEP_MERGEABLE");
    const mergeSha = pr.merge_commit_sha;
    const scriptSha256 = deepHash(
      JSON.parse(git(trustedDir, "show", baseSha + ":package.json")).scripts
        .check,
    ).slice(7);
    const lockfileSha256 = deepHash(
      execFileSync("git", [
        "-C",
        trustedDir,
        "show",
        baseSha + ":pnpm-lock.yaml",
      ]),
    ).slice(7);
    const expected = Object.freeze({
      repository,
      prNumber,
      headSha,
      treeSha,
      branch,
      mergeSha,
      scriptSha256,
      lockfileSha256,
      baseSha,
      manifestDigest,
      manifestBytesDigest,
      changeSetId: manifest.id,
      risk: manifest.risk.toUpperCase(),
      files: Object.freeze([...files]),
    });
    const evidence = await verifyProtectedDeepProofAtHead({
      expected,
      api,
      trustedDir,
    });
    assert.equal(evidence.admitted, false, "DEEP_NOT_AUTHORITY");
    await assertFrontsStable(fronts, repository, api, policy.activePrLimit);
    const [terminal] = await capture();
    assert.equal(terminal.merge_commit_sha, mergeSha, "DEEP_MERGE_MOVED");
    assert.deepEqual(await reviewFor(terminal), review, "LEAN_REVIEW_MOVED");
    assert.equal(
      (await api(root + "/commits/main")).sha,
      baseSha,
      "LEAN_MAIN_MOVED",
    );
    return {
      schemaVersion: 1,
      kind: "TDP_MERGE_GATE_DECISION",
      decision: "POLICY_SATISFIED",
      mode: "PROTECTED_PR",
      changeSetId: manifest.id,
      objective: manifest.objective,
      exactBaseSha: baseSha,
      exactHeadSha: headSha,
      treeSha,
      manifestDigest,
      manifestBytesDigest,
      trustAuthority: receipt.authority,
      independentArtifact: receipt.artifactId,
      independentDigest: receipt.digest,
      deepLogDigest: evidence.logDigest,
      deepRunId: evidence.runId,
      deepAttempt: evidence.attempt,
      changedFiles: diff.changedFileCount,
      changedLines: diff.changedLines,
      openPrs: 1,
      unresolvedReviewThreads: 0,
      collisions: [],
    };
  }

  if (
    !Object.values(canonicalRegistry.claims).some((c) => c.branch === branch) &&
    classifyNativeScope(trustedDir, candidateDir, baseSha, headSha)
  ) {
    const fronts = await nativeFrontSnapshot(
      repository,
      api,
      policy.activePrLimit,
    );
    const unresolvedReviewThreads = await reviewThreadCounter({
      repository,
      prNumber,
    });
    const live = await liveCollector({ repository, api, policy });
    assert.equal(live.mainSha, baseSha, "NATIVE_LIVE_MAIN");
    const native = live.items.find((item) => item.prNumber === prNumber);
    const independentReview = requiresNativeReview(native)
      ? await verifyNativeIndependentReview(pr, repository, api)
      : null;
    const result = evaluateNativeFronts({
      independentReview,
      liveItems: live.items,
      fronts,
      prNumber,
      head: headSha,
      base: baseSha,
      repository,
      files: diff.authorizationPaths,
      changedLines: diff.changedLines,
      changedFileCount: diff.changedFileCount,
      policy,
      unresolvedReviewThreads,
    });
    await assertFrontsStable(fronts, repository, api, policy.activePrLimit);
    if (independentReview)
      assert.deepEqual(
        await verifyNativeIndependentReview(pr, repository, api),
        independentReview,
        "NATIVE_REVIEW_MOVED",
      );
    const finalMain = await api(root + "/commits/main");
    assert.equal(finalMain?.sha, baseSha, "MERGE_GATE_MAIN_MOVED_DURING_PROOF");
    return result;
  }

  const removedClaims = removedClaimIds(canonicalRegistry, registry);
  if (removedClaims.length > 0) {
    assert.deepEqual(
      removedClaims.length,
      1,
      "MERGE_GATE_RETIREMENT_MULTIPLE_CLAIMS_FORBIDDEN",
    );
    const claimId = removedClaims[0];
    assertRetirementClaimKeyset(canonicalRegistry, registry, claimId);
    const manifestPath = ".morro/changesets/" + claimId + ".json";
    const canonicalManifest = readJson(trustedDir, manifestPath);
    const manifest = readJson(candidateDir, manifestPath);
    const unresolvedReviewThreads = await reviewThreadCounter({
      repository,
      prNumber,
    });
    const retirementProof = await retirementProofBuilder(
      trustedDir,
      candidateDir,
      {
        ...process.env,
        EXPECTED_BASE_SHA: baseSha,
        EXPECTED_CANDIDATE_SHA: headSha,
        GITHUB_REPOSITORY: repository,
      },
    );
    const finalMain = await api(root + "/commits/main");
    assert.equal(
      finalMain?.sha,
      baseSha,
      "MERGE_GATE_MAIN_MOVED_DURING_RETIREMENT_PROOF",
    );
    return evaluateRetirementMergeGate({
      manifest,
      canonicalManifest,
      claimId,
      branch,
      baseSha,
      headSha,
      authorizationPaths: diff.authorizationPaths,
      changedFileCount: diff.changedFileCount,
      changedLines: diff.changedLines,
      unresolvedReviewThreads,
      retirementProof,
      policy,
    });
  }

  const addedClaims = addedClaimIds(canonicalRegistry, registry);
  if (addedClaims.length > 0) {
    assert.equal(
      addedClaims.length,
      1,
      "MERGE_GATE_ACQUISITION_MULTIPLE_CLAIMS_FORBIDDEN",
    );
    const claimId = addedClaims[0];
    assertAcquisitionClaimKeyset(canonicalRegistry, registry, claimId);
    const manifestPath = ".morro/changesets/" + claimId + ".json";
    const manifest = readJson(candidateDir, manifestPath);
    const canonicalEvents = readNdjson(
      trustedDir,
      ".github/morro-control/events.ndjson",
    );
    const events = readNdjson(
      candidateDir,
      ".github/morro-control/events.ndjson",
    );
    const live = await liveCollector({ repository, api, policy });
    assert.equal(
      live.mainSha,
      baseSha,
      "MERGE_GATE_ACQUISITION_LIVE_MAIN_MISMATCH",
    );
    const dependencies = await dependencyEvaluator({
      changeSet: manifest,
      repository,
      mainSha: baseSha,
      api,
    });
    const unresolvedReviewThreads = await reviewThreadCounter({
      repository,
      prNumber,
    });
    const trust = await trustEvidenceVerifier({
      repository,
      mainSha: baseSha,
      headSha,
      branch,
      prNumber,
      api,
    });
    const finalMain = await api(root + "/commits/main");
    assert.equal(
      finalMain?.sha,
      baseSha,
      "MERGE_GATE_MAIN_MOVED_DURING_ACQUISITION_PROOF",
    );
    return evaluateClaimAcquisitionMergeGate({
      manifest,
      registry,
      canonicalRegistry,
      claimId,
      canonicalEvents,
      events,
      branch,
      baseSha,
      headSha,
      authorizationPaths: diff.authorizationPaths,
      changedFileCount: diff.changedFileCount,
      changedLines: diff.changedLines,
      currentPrNumber: prNumber,
      liveItems: live.items,
      dependenciesSatisfied: dependencies.satisfied,
      unresolvedDependencies: dependencies.unresolved,
      unresolvedReviewThreads,
      trust,
      policy,
      ancestor: (ancestor, descendant) =>
        isAncestor(candidateDir, ancestor, descendant),
    });
  }

  const transition = resolveCanonicalClaimTransition({
    canonicalRegistry,
    candidateRegistry: registry,
    branch,
  });
  const manifestPath = ".morro/changesets/" + transition.id + ".json";
  const canonicalManifest = readJson(trustedDir, manifestPath);
  const manifest = readJson(candidateDir, manifestPath);

  const reanchorProof =
    diff.authorizationPaths.includes(".github/morro-control/claims.json") &&
    !manifest.owns.paths.some((path) =>
      pathOwned(".github/morro-control/claims.json", path),
    )
      ? buildClaimReanchorProof(candidateDir, {
          baseSha,
          headSha,
          manifestPath,
        })
      : undefined;

  const live = await liveCollector({ repository, api, policy });
  assert.equal(live.mainSha, baseSha, "MERGE_GATE_LIVE_MAIN_MISMATCH");
  const dependencies = await dependencyEvaluator({
    changeSet: manifest,
    repository,
    mainSha: baseSha,
    api,
  });
  const unresolvedReviewThreads = await reviewThreadCounter({
    repository,
    prNumber,
  });
  const finalMain = await api(root + "/commits/main");
  assert.equal(finalMain?.sha, baseSha, "MERGE_GATE_MAIN_MOVED_DURING_PROOF");

  return evaluateMergeGate({
    reanchorProof,
    manifest,
    registry,
    canonicalManifest,
    canonicalRegistry,
    branch,
    baseSha,
    headSha,
    authorizationPaths: diff.authorizationPaths,
    changedFileCount: diff.changedFileCount,
    changedLines: diff.changedLines,
    currentPrNumber: prNumber,
    liveItems: live.items,
    dependenciesSatisfied: dependencies.satisfied,
    unresolvedDependencies: dependencies.unresolved,
    unresolvedReviewThreads,
    policy,
    ancestor: (ancestor, descendant) =>
      isAncestor(candidateDir, ancestor, descendant),
  });
}

function parseArgs(argv) {
  const value = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const item = argv[index + 1];
    assert.ok(key?.startsWith("--") && item, "MERGE_GATE_ARG_INVALID");
    value[key.slice(2)] = item;
  }
  return {
    candidateDir: value.candidate ? resolve(value.candidate) : null,
    trustedDir: value.trusted ? resolve(value.trusted) : process.cwd(),
    repository: value.repository,
    prNumber: value["pr-number"] ? Number(value["pr-number"]) : null,
    headSha: value["head-sha"],
    baseSha: value["base-sha"],
    branch: value.branch,
  };
}

if (process.argv[1] && process.argv[1].endsWith("merge-gate.mjs")) {
  runMergeGate(parseArgs(process.argv.slice(2)))
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error?.stack ?? String(error));
      process.exitCode = 1;
    });
}
