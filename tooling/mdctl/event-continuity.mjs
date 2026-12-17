import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { collectLiveProjection } from "./reconcile.mjs";

const SHA = /^[a-f0-9]{40}$/u;
const REPO = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/u;
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const workflows = Object.freeze({
  "Quality Gate": ".github/workflows/quality.yml",
  "Morro Merge Gate": ".github/workflows/morro-merge-gate.yml",
  "Trusted Claim Guard Bootstrap":
    ".github/workflows/morro-claim-guard-trust-bootstrap.yml",
  "Security Lite": ".github/workflows/security-lite.yml",
  "Security Scanning": ".github/workflows/security-scanning.yml",
  "Final Release Acceptance": ".github/workflows/final-release-acceptance.yml",
});

// Only repository-scoped GET; never forward a credential to another origin.
// Return paginated responses in the existing reconciler's page-array contract.
export function createEventReadApi({ repository, token, fetchImpl = fetch }) {
  assert.match(repository, REPO, "EVENT_REPOSITORY_INVALID");
  assert.ok(
    typeof token === "string" && token.length > 0,
    "EVENT_TOKEN_REQUIRED",
  );
  const prefix = "/repos/" + repository + "/";
  return async (endpoint, { paginate = false } = {}) => {
    const pages = [];
    let url = new URL("https://api.github.com/" + endpoint);
    const seen = new Set();
    while (true) {
      assert.equal(url.origin, "https://api.github.com", "EVENT_API_ORIGIN");
      assert.ok(
        url.pathname.startsWith(prefix) &&
          !url.username &&
          !url.password &&
          !url.hash,
        "EVENT_API_SCOPE",
      );
      assert.ok(
        !seen.has(url.href) && seen.size < 100,
        "EVENT_API_PAGINATION_LIMIT",
      );
      seen.add(url.href);
      const response = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      assert.ok(response.ok, "EVENT_API_HTTP_" + response.status);
      const body = await response.json();
      if (!paginate) return body;
      pages.push(body);
      const link = response.headers.get("link") ?? "";
      const next = link.match(/<([^>]+)>;\s*rel="next"/u);
      if (!next) return pages;
      url = new URL(next[1]);
    }
  };
}

const skipped = (code) => ({ status: "IGNORED", code });
const sameRepository = (repo, expected) => repo?.full_name === expected;
function prIdentity(pr, repository) {
  return (
    positive(pr?.number) &&
    sameRepository(pr.head?.repo, repository) &&
    sameRepository(pr.base?.repo, repository) &&
    pr.base?.ref === "main" &&
    SHA.test(pr.head?.sha ?? "") &&
    SHA.test(pr.base?.sha ?? "")
  );
}

export async function resolveContinuityEvent({
  eventName,
  event,
  repository,
  mainSha,
  api,
}) {
  assert.match(repository, REPO, "EVENT_REPOSITORY_INVALID");
  assert.match(mainSha, SHA, "EVENT_MAIN_INVALID");
  if (!sameRepository(event?.repository, repository))
    return skipped("EVENT_REPOSITORY_MISMATCH");
  const root = "repos/" + repository;
  let identity;
  if (eventName === "push" || eventName === "workflow_dispatch") {
    if (
      eventName === "push" &&
      (event.ref !== "refs/heads/main" ||
        event.after !== mainSha ||
        event.deleted)
    ) {
      return skipped("EVENT_MAIN_SUPERSEDED");
    }
    if (
      eventName === "workflow_dispatch" &&
      !["main", "refs/heads/main"].includes(event.ref)
    )
      return skipped("EVENT_MANUAL_SCOPE");
    identity = { kind: "MAIN", mainSha };
  } else if (eventName === "pull_request_target") {
    const pr = event.pull_request;
    if (
      ![
        "opened",
        "synchronize",
        "reopened",
        "ready_for_review",
        "converted_to_draft",
        "closed",
      ].includes(event.action)
    )
      return skipped("EVENT_PR_ACTION");
    if (!prIdentity(pr, repository)) return skipped("EVENT_PR_SCOPE");
    const current = await api(root + "/pulls/" + pr.number);
    if (
      !prIdentity(current, repository) ||
      current.number !== pr.number ||
      current.head.sha !== pr.head.sha ||
      current.base.sha !== mainSha ||
      current.state !== pr.state ||
      current.draft !== pr.draft
    )
      return skipped("EVENT_PR_SUPERSEDED");
    identity = {
      kind: "PR",
      action: event.action,
      draft: current.draft,
      state: current.state,
      prNumber: pr.number,
      headSha: current.head.sha,
      baseSha: mainSha,
    };
  } else if (eventName === "workflow_run") {
    const run = event.workflow_run;
    if (
      event.action !== "completed" ||
      !positive(run?.id) ||
      !positive(run?.workflow_id) ||
      !positive(run?.run_attempt) ||
      !Object.hasOwn(workflows, run?.name ?? "") ||
      !SHA.test(run?.head_sha ?? "") ||
      !sameRepository(run.repository, repository) ||
      !sameRepository(run.head_repository, repository)
    )
      return skipped("EVENT_WORKFLOW_SCOPE");
    const [current, workflow] = await Promise.all([
      api(root + "/actions/runs/" + run.id),
      api(root + "/actions/workflows/" + run.workflow_id),
    ]);
    if (
      current.id !== run.id ||
      current.workflow_id !== run.workflow_id ||
      current.run_attempt !== run.run_attempt ||
      current.head_sha !== run.head_sha ||
      current.name !== run.name ||
      current.status !== "completed" ||
      current.conclusion !== run.conclusion ||
      typeof current.conclusion !== "string" ||
      !sameRepository(current.repository, repository) ||
      !sameRepository(current.head_repository, repository) ||
      workflow.id !== run.workflow_id ||
      workflow.path !== workflows[run.name]
    )
      return skipped("EVENT_WORKFLOW_SUPERSEDED");
    const prs = current.pull_requests;
    if (!Array.isArray(prs)) return skipped("EVENT_WORKFLOW_PR_UNKNOWN");
    if (prs.length === 0) {
      if (
        current.head_branch !== "main" ||
        current.head_sha !== mainSha ||
        !["push", "workflow_dispatch", "workflow_run"].includes(current.event)
      )
        return skipped("EVENT_WORKFLOW_UNASSOCIATED");
      identity = { kind: "MAIN_WORKFLOW", mainSha };
    } else {
      if (prs.length !== 1 || !positive(prs[0].number))
        return skipped("EVENT_WORKFLOW_PR_AMBIGUOUS");
      const currentPr = await api(root + "/pulls/" + prs[0].number);
      if (
        !prIdentity(currentPr, repository) ||
        currentPr.number !== prs[0].number ||
        currentPr.state !== "open" ||
        currentPr.head.sha !== current.head_sha ||
        currentPr.base.sha !== mainSha ||
        prs[0].head?.sha !== currentPr.head.sha ||
        prs[0].base?.sha !== mainSha
      )
        return skipped("EVENT_WORKFLOW_PR_SUPERSEDED");
      identity = {
        kind: "PR_WORKFLOW",
        draft: currentPr.draft,
        state: currentPr.state,
        prNumber: currentPr.number,
        headSha: currentPr.head.sha,
        baseSha: mainSha,
      };
    }
    Object.assign(identity, {
      runId: run.id,
      workflowId: run.workflow_id,
      attempt: run.run_attempt,
      conclusion: current.conclusion,
    });
  } else return skipped("EVENT_UNSUPPORTED");
  const targetSha = identity.headSha ?? mainSha;
  const commit = await api(root + "/git/commits/" + targetSha);
  assert.equal(commit.sha, targetSha, "EVENT_COMMIT_MISMATCH");
  assert.match(commit.tree?.sha ?? "", SHA, "EVENT_TREE_INVALID");
  identity.treeSha = commit.tree.sha;
  return {
    status: "ACCEPTED",
    identity,
    eventId: createHash("sha256")
      .update(JSON.stringify([repository, eventName, identity]))
      .digest("hex"),
  };
}

// A signal is never a new grant. Recompute the entire live projection, and
// report only derived candidates; no merge, dispatch, release or ledger write.
export async function runEventContinuity({
  eventName,
  event,
  repository,
  trustedSha,
  api,
  reconcile = collectLiveProjection,
}) {
  assert.match(trustedSha, SHA, "EVENT_TRUSTED_SHA_INVALID");
  const root = "repos/" + repository;
  const main = await api(root + "/commits/main");
  assert.match(main.sha, SHA, "EVENT_MAIN_INVALID");
  if (main.sha !== trustedSha) return skipped("EVENT_TRUSTED_BASE_MOVED");
  const signal = await resolveContinuityEvent({
    eventName,
    event,
    repository,
    mainSha: main.sha,
    api,
  });
  if (signal.status !== "ACCEPTED") return signal;
  const projection = await reconcile({ repository, api });
  assert.equal(
    projection.currentMain,
    trustedSha,
    "EVENT_PROJECTION_BASE_MOVED",
  );
  const terminal = await resolveContinuityEvent({
    eventName,
    event,
    repository,
    mainSha: trustedSha,
    api,
  });
  assert.equal(terminal.eventId, signal.eventId, "EVENT_IDENTITY_MOVED");
  assert.equal(
    (await api(root + "/commits/main")).sha,
    trustedSha,
    "EVENT_MAIN_MOVED",
  );
  const mission = projection.missionState;
  const scheduler = projection.schedulerPlan;
  const safe =
    projection.backlog?.schedulingSafe === true &&
    Array.isArray(mission?.blockers) &&
    mission.blockers.length === 0 &&
    Array.isArray(mission?.unknowns) &&
    mission.unknowns.length === 0 &&
    Array.isArray(scheduler?.violations) &&
    scheduler.violations.length === 0;
  const failed =
    signal.identity.conclusion != null &&
    signal.identity.conclusion !== "success" &&
    signal.identity.conclusion !== "skipped";
  const canSuggest =
    safe &&
    !failed &&
    signal.identity.conclusion !== "skipped" &&
    signal.identity.draft !== true &&
    signal.identity.state !== "closed";
  const queue = projection.integrationQueue;
  const candidates =
    canSuggest && queue?.generatedFromMainSha === trustedSha
      ? (queue.batches ?? []).flatMap((batch) => batch.items ?? [])
      : [];
  const dispatchable =
    canSuggest &&
    scheduler.dispatchAllowed === true &&
    Array.isArray(mission?.dispatchableNodes)
      ? mission.dispatchableNodes
      : [];
  return {
    contract: "MORRO-EVENT-CONTINUITY",
    status: !safe || failed ? "BLOCKED" : "RECONCILED",
    code: !safe
      ? "PROJECTION_UNSAFE"
      : failed
        ? "WORKFLOW_NOT_SUCCESSFUL"
        : null,
    eventId: signal.eventId,
    identity: signal.identity,
    currentMain: trustedSha,
    integrationCandidates: candidates.map(({ prNumber, headSha }) => ({
      prNumber,
      headSha,
    })),
    dispatchableCount: dispatchable.length,
    blockerCount: (mission?.blockers ?? []).length,
    unknownCount: (mission?.unknowns ?? []).length,
    authority: "DERIVED_READ_ONLY",
    mutation: "NONE",
    nextAction:
      candidates.length || dispatchable.length
        ? "AUTHORIZED_COORDINATOR_REQUIRED"
        : "NO_TRANSITION",
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const repository = process.env.GITHUB_REPOSITORY;
    const trustedSha = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    assert.equal(trustedSha, process.env.GITHUB_SHA, "EVENT_CHECKOUT_MISMATCH");
    const result = await runEventContinuity({
      eventName: process.env.GITHUB_EVENT_NAME,
      event: JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8")),
      repository,
      trustedSha,
      api: createEventReadApi({ repository, token: process.env.GITHUB_TOKEN }),
    });
    console.log(JSON.stringify(result));
    if (result.status === "BLOCKED") process.exitCode = 1;
  } catch (error) {
    const code = String(error?.message ?? "").split("\n")[0];
    console.error(
      "MORRO_EVENT_CONTINUITY_FAILED_CLOSED",
      /^[A-Z][A-Z0-9_]{2,100}$/u.test(code) ? code : "UNCLASSIFIED_ERROR",
    );
    process.exitCode = 2;
  }
}
