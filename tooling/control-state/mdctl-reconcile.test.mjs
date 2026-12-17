import assert from "node:assert/strict";
import test from "node:test";
import {
  assertProjectionSchedulable,
  reconcileBacklogProjection,
} from "../mdctl/reconcile.mjs";

test("reconcile derives canonical merged lifecycle without trusting stale backlog fields", () => {
  const backlog = {
    items: [
      {
        id: "MD-FASTFIX-001",
        state: "READY",
        implementation: "MISSING",
        integration: "MISSING",
        proof: "MISSING",
        dependencies: [],
      },
    ],
  };
  const result = reconcileBacklogProjection({
    backlog,
    changeSets: {
      "MD-FASTFIX-001": { id: "MD-FASTFIX-001", state: "MERGED" },
    },
    registry: { claims: {} },
    liveWork: { items: [] },
  });
  assert.equal(result.schedulingSafe, true);
  assert.equal(result.drift.length, 1);
  assert.equal(result.drift[0].reconciled, true);
  assert.deepEqual(result.drift[0].unresolved, []);
  assert.deepEqual(result.derivedItems[0].effective, {
    state: "MERGED",
    implementation: "COMPLETE",
    integration: "COMPLETE",
    proof: "COMPLETE",
  });
  assert.ok(
    result.drift[0].contradictions.includes("MERGED_BUT_PROOF_MISSING"),
  );
  assert.ok(
    result.drift[0].contradictions.includes("MERGED_BUT_BACKLOG_NONTERMINAL"),
  );
  assert.doesNotThrow(() =>
    assertProjectionSchedulable({
      backlog: { schedulingSafe: result.schedulingSafe },
    }),
  );
});

test("dependency projection is rederived when closed dependencies are still marked blocked", () => {
  const result = reconcileBacklogProjection({
    backlog: {
      items: [
        {
          id: "MD-CHILD",
          state: "BLOCKED",
          implementation: "MISSING",
          integration: "MISSING",
          proof: "MISSING",
          dependencies: ["MD-PARENT"],
        },
      ],
    },
    changeSets: {
      "MD-PARENT": { id: "MD-PARENT", state: "MERGED" },
      "MD-CHILD": { id: "MD-CHILD", state: "IMPLEMENTING" },
    },
    registry: { claims: { "MD-CHILD": { status: "IMPLEMENTING" } } },
    liveWork: { items: [] },
  });
  assert.ok(
    result.drift[0].contradictions.includes(
      "DEPENDENCIES_MERGED_BUT_BACKLOG_BLOCKED",
    ),
  );
  assert.equal(result.schedulingSafe, true);
  assert.equal(result.derivedItems[0].effective.state, "IMPLEMENTING");
});

test("reconcile fails closed only when canonical authorities conflict", () => {
  const result = reconcileBacklogProjection({
    backlog: {
      items: [
        {
          id: "MD-X",
          state: "BLOCKED",
          implementation: "COMPLETE",
          integration: "COMPLETE",
          proof: "COMPLETE",
          dependencies: [],
        },
      ],
    },
    changeSets: { "MD-X": { id: "MD-X", state: "MERGED" } },
    registry: { claims: { "MD-X": { status: "IMPLEMENTING" } } },
    liveWork: { items: [] },
  });
  assert.equal(result.schedulingSafe, false);
  assert.deepEqual(result.unresolvedDrift[0].unresolved, [
    "MERGED_CHANGESET_HAS_ACTIVE_CLAIM",
  ]);
  assert.throws(
    () =>
      assertProjectionSchedulable({
        backlog: { schedulingSafe: result.schedulingSafe },
      }),
    /CONTROL_PROJECTION_DRIFT/u,
  );
});

import {
  createEventReadApi,
  resolveContinuityEvent,
  runEventContinuity,
} from "../mdctl/event-continuity.mjs";

const eventRepo = "owner/repository";
const eventBase = "a".repeat(40);
const eventHead = "b".repeat(40);
const eventTree = "c".repeat(40);
const repoIdentity = { full_name: eventRepo };
const eventPr = {
  number: 7,
  state: "open",
  draft: false,
  head: { sha: eventHead, repo: repoIdentity, ref: "feature" },
  base: { sha: eventBase, repo: repoIdentity, ref: "main" },
};
const completedRun = {
  id: 42,
  workflow_id: 8,
  run_attempt: 1,
  name: "Morro Merge Gate",
  head_sha: eventHead,
  head_branch: "feature",
  status: "completed",
  conclusion: "success",
  event: "pull_request",
  repository: repoIdentity,
  head_repository: repoIdentity,
  pull_requests: [
    { number: 7, head: { sha: eventHead }, base: { sha: eventBase } },
  ],
};
const eventFixture = {
  repository: repoIdentity,
  action: "completed",
  workflow_run: completedRun,
};
function eventApi(overrides = {}) {
  const root = "repos/" + eventRepo;
  return async (endpoint) => {
    const key = endpoint.slice(root.length);
    const values = {
      "/commits/main": { sha: eventBase },
      "/pulls/7": eventPr,
      ["/git/commits/" + eventBase]: {
        sha: eventBase,
        tree: { sha: eventTree },
      },
      ["/git/commits/" + eventHead]: {
        sha: eventHead,
        tree: { sha: eventTree },
      },
      "/actions/runs/42": completedRun,
      "/actions/workflows/8": {
        id: 8,
        path: ".github/workflows/morro-merge-gate.yml",
      },
      ...overrides,
    };
    assert.ok(
      endpoint.startsWith(root) && Object.hasOwn(values, key),
      endpoint,
    );
    return values[key];
  };
}
function eventInput(overrides = {}) {
  return {
    eventName: "workflow_run",
    event: eventFixture,
    repository: eventRepo,
    mainSha: eventBase,
    trustedSha: eventBase,
    api: eventApi(),
    ...overrides,
  };
}
const safeProjection = {
  currentMain: eventBase,
  backlog: { schedulingSafe: true },
  missionState: { blockers: [], unknowns: [], dispatchableNodes: ["MD-WORK"] },
  schedulerPlan: { violations: [], dispatchAllowed: true },
  integrationQueue: {
    generatedFromMainSha: eventBase,
    batches: [{ items: [{ prNumber: 7, headSha: eventHead }] }],
  },
};

test("event identity binds repository, producer, run attempt, head, base and tree", async () => {
  const a = await resolveContinuityEvent(eventInput());
  const b = await resolveContinuityEvent(eventInput());
  assert.equal(a.status, "ACCEPTED");
  assert.equal(a.identity.treeSha, eventTree);
  assert.equal(a.identity.baseSha, eventBase);
  assert.equal(a.identity.attempt, 1);
  assert.equal(a.eventId, b.eventId);
});

test("stale workflow attempt, stale head or unexpected producer are ignored", async () => {
  for (const overrides of [
    { "/actions/runs/42": { ...completedRun, run_attempt: 2 } },
    {
      "/pulls/7": {
        ...eventPr,
        head: { ...eventPr.head, sha: "d".repeat(40) },
      },
    },
    { "/actions/workflows/8": { id: 8, path: ".github/workflows/other.yml" } },
  ]) {
    const result = await resolveContinuityEvent(
      eventInput({ api: eventApi(overrides) }),
    );
    assert.equal(result.status, "IGNORED");
  }
});

test("fork, ambiguous association and non-main manual event fail closed", async () => {
  const fork = {
    ...completedRun,
    head_repository: { full_name: "other/repository" },
  };
  assert.equal(
    (
      await resolveContinuityEvent(
        eventInput({ event: { ...eventFixture, workflow_run: fork } }),
      )
    ).status,
    "IGNORED",
  );
  const ambiguous = {
    ...completedRun,
    pull_requests: [
      completedRun.pull_requests[0],
      completedRun.pull_requests[0],
    ],
  };
  assert.equal(
    (
      await resolveContinuityEvent(
        eventInput({ api: eventApi({ "/actions/runs/42": ambiguous }) }),
      )
    ).code,
    "EVENT_WORKFLOW_PR_AMBIGUOUS",
  );
  assert.equal(
    (
      await resolveContinuityEvent(
        eventInput({
          eventName: "workflow_dispatch",
          event: { repository: repoIdentity, ref: "refs/heads/other" },
        }),
      )
    ).code,
    "EVENT_MANUAL_SCOPE",
  );
});

test("duplicate signals recompute read-only and do not grant merge or dispatch", async () => {
  const input = eventInput({ reconcile: async () => safeProjection });
  const result = await runEventContinuity(input);
  assert.equal(result.status, "RECONCILED");
  assert.equal(result.mutation, "NONE");
  assert.equal(result.nextAction, "AUTHORIZED_COORDINATOR_REQUIRED");
  assert.deepEqual(result.integrationCandidates, [
    { prNumber: 7, headSha: eventHead },
  ]);
  assert.deepEqual(await runEventContinuity(input), result);
});

test("unsafe projection and failed gate suppress all derived transitions", async () => {
  const blocked = await runEventContinuity(
    eventInput({
      reconcile: async () => ({
        ...safeProjection,
        missionState: { ...safeProjection.missionState, blockers: ["EXPIRED"] },
      }),
    }),
  );
  assert.equal(blocked.status, "BLOCKED");
  assert.equal(blocked.dispatchableCount, 0);
  assert.deepEqual(blocked.integrationCandidates, []);
  const failedRun = { ...completedRun, conclusion: "failure" };
  const failure = await runEventContinuity(
    eventInput({
      event: { ...eventFixture, workflow_run: failedRun },
      api: eventApi({ "/actions/runs/42": failedRun }),
      reconcile: async () => safeProjection,
    }),
  );
  assert.equal(failure.code, "WORKFLOW_NOT_SUCCESSFUL");
  assert.deepEqual(failure.integrationCandidates, []);
});

test("main drift or PR movement during reconciliation rejects the snapshot", async () => {
  let calls = 0;
  const api = eventApi();
  await assert.rejects(
    runEventContinuity(
      eventInput({
        api: async (endpoint) => {
          if (endpoint.endsWith("/commits/main") && ++calls > 1)
            return { sha: eventHead };
          return api(endpoint);
        },
        reconcile: async () => safeProjection,
      }),
    ),
    /EVENT_MAIN_MOVED/u,
  );
  let prCalls = 0;
  await assert.rejects(
    runEventContinuity(
      eventInput({
        api: async (endpoint) => {
          if (endpoint.endsWith("/pulls/7") && ++prCalls > 1)
            return { ...eventPr, draft: true, state: "closed" };
          return api(endpoint);
        },
        reconcile: async () => safeProjection,
      }),
    ),
    /EVENT_IDENTITY_MOVED/u,
  );
});

test("repository-scoped REST transport preserves page contract and denies offsite next links", async () => {
  const calls = [];
  const api = createEventReadApi({
    repository: eventRepo,
    token: "test-only",
    fetchImpl: async (url, options) => {
      calls.push(url.href);
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      const next =
        calls.length === 1
          ? '<https://api.github.com/repos/owner/repository/pulls?page=2>; rel="next"'
          : "";
      return new Response(JSON.stringify([{ page: calls.length }]), {
        headers: { link: next },
      });
    },
  });
  assert.deepEqual(
    await api("repos/owner/repository/pulls", { paginate: true }),
    [[{ page: 1 }], [{ page: 2 }]],
  );
  await assert.rejects(api("repos/other/repository/pulls"), /EVENT_API_SCOPE/u);
  const unsafe = createEventReadApi({
    repository: eventRepo,
    token: "test-only",
    fetchImpl: async () =>
      new Response("[]", {
        headers: { link: '<https://example.invalid/>; rel="next"' },
      }),
  });
  await assert.rejects(
    unsafe("repos/owner/repository/pulls", { paginate: true }),
    /EVENT_API_ORIGIN/u,
  );
  const failed = createEventReadApi({
    repository: eventRepo,
    token: "test-only",
    fetchImpl: async () => new Response("{}", { status: 403 }),
  });
  await assert.rejects(
    failed("repos/owner/repository/pulls"),
    /EVENT_API_HTTP_403/u,
  );
});

test("main push and manual replay are bound to trusted main, including tree", async () => {
  for (const [eventName, event] of [
    [
      "push",
      { repository: repoIdentity, ref: "refs/heads/main", after: eventBase },
    ],
    ["workflow_dispatch", { repository: repoIdentity, ref: "main" }],
  ]) {
    const out = await runEventContinuity(
      eventInput({ eventName, event, reconcile: async () => safeProjection }),
    );
    assert.equal(out.status, "RECONCILED");
    assert.equal(out.identity.treeSha, eventTree);
  }
  assert.equal(
    (
      await resolveContinuityEvent(
        eventInput({
          eventName: "push",
          event: {
            repository: repoIdentity,
            ref: "refs/heads/main",
            after: eventHead,
          },
        }),
      )
    ).code,
    "EVENT_MAIN_SUPERSEDED",
  );
});
test("draft and skipped workflow cannot suggest transitions", async () => {
  const draft = { ...eventPr, draft: true };
  const out = await runEventContinuity(
    eventInput({
      api: eventApi({ "/pulls/7": draft }),
      reconcile: async () => safeProjection,
    }),
  );
  assert.deepEqual(out.integrationCandidates, []);
  assert.equal(out.dispatchableCount, 0);
  const skippedRun = { ...completedRun, conclusion: "skipped" };
  const skipped = await runEventContinuity(
    eventInput({
      event: { ...eventFixture, workflow_run: skippedRun },
      api: eventApi({ "/actions/runs/42": skippedRun }),
      reconcile: async () => safeProjection,
    }),
  );
  assert.equal(skipped.status, "RECONCILED");
  assert.deepEqual(skipped.integrationCandidates, []);
  assert.equal(skipped.dispatchableCount, 0);
});
test("PR lifecycle readback differentiates draft and ready; stale event is ignored", async () => {
  const draft = { ...eventPr, draft: true };
  const opened = await resolveContinuityEvent(
    eventInput({
      eventName: "pull_request_target",
      event: {
        repository: repoIdentity,
        action: "opened",
        pull_request: draft,
      },
      api: eventApi({ "/pulls/7": draft }),
    }),
  );
  const ready = await resolveContinuityEvent(
    eventInput({
      eventName: "pull_request_target",
      event: {
        repository: repoIdentity,
        action: "ready_for_review",
        pull_request: eventPr,
      },
    }),
  );
  assert.equal(opened.status, "ACCEPTED");
  assert.notEqual(opened.eventId, ready.eventId);
  assert.equal(
    (
      await resolveContinuityEvent(
        eventInput({
          eventName: "pull_request_target",
          event: {
            repository: repoIdentity,
            action: "opened",
            pull_request: draft,
          },
        }),
      )
    ).code,
    "EVENT_PR_SUPERSEDED",
  );
});
test("API failure never emits actionable report", async () => {
  await assert.rejects(
    runEventContinuity(
      eventInput({
        api: async () => {
          throw new Error("EVENT_API_HTTP_403");
        },
        reconcile: async () => {
          assert.fail("must not reconcile");
        },
      }),
    ),
    /EVENT_API_HTTP_403/u,
  );
});
