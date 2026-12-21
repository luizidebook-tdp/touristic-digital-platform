import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";

// Offline only. The workflow never invokes this test. Pin the reviewed inline program.
const yaml = readFileSync(
  new URL("../../.github/workflows/qa-read-pilot.yml", import.meta.url),
  "utf8",
);
const source = yaml
  .split("<<'PILOT'\n")[1]
  .split("          PILOT\n")[0]
  .replace(/^          /gm, "");
assert.equal(
  createHash("sha256").update(source).digest("hex"),
  "b5453475e0c648cb7a24512fd5b3bf5bed70a10ea8ce8596e8ae69bd9900e68b",
);
assert.doesNotMatch(
  yaml,
  /uses:|secrets\.|: write|pull_request_target|checkout/,
);
const { observe, checks, repo, parsePin } = runInNewContext(
  source.split("// Read-only entry point")[0] +
    "\n({observe,checks,repo,parsePin})",
  { Buffer },
  { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } },
);
test("stdin reaches disabled observer without API or environment", () => {
  const lines = [];
  assert.throws(
    () =>
      runInNewContext(
        source,
        {
          console: { log: (v) => lines.push(v) },
          process: {
            env: {},
            exit: (code) => {
              throw new Error("exit " + code);
            },
          },
        },
        { timeout: 1000 },
      ),
    /exit 0/,
  );
  assert.deepEqual(lines, ["ADVISORY ONLY UNKNOWN:unconfigured-class"]);
});
const h = "a".repeat(40),
  b = "b".repeat(40),
  r = { full_name: repo };
const pin = {
  number: 7,
  head: h,
  base: b,
  branch: "fixture",
  kind: "native-high",
};
const ref = {
  number: 7,
  head: { ref: "fixture", sha: h, repo: r },
  base: { ref: "main", sha: b, repo: r },
};
const pr = {
  ...ref,
  state: "open",
  draft: false,
  merged: false,
  user: { id: 1 },
  labels: [{ name: "qa-read-pilot" }],
  updated_at: "now",
};
const reviews = [
  {
    state: "APPROVED",
    commit_id: h,
    user: { id: 2, type: "User" },
    author_association: "MEMBER",
  },
];
const runs = checks.map(([name, file], i) => ({
  name,
  path: ".github/workflows/" + file + ".yml",
  id: i + 1,
  workflow_id: i + 101,
  run_attempt: 1,
  check_suite_id: i + 10,
  event: "pull_request",
  head_sha: h,
  repository: r,
  head_repository: r,
  pull_requests: [ref],
  status: "completed",
  conclusion: "success",
}));
const jobs = checks.map(([, , name], i) => ({
  name,
  id: i + 20,
  check_suite: { id: i + 10 },
  head_sha: h,
  status: "completed",
  conclusion: "success",
  app: { slug: "github-actions", id: 15368 },
  details_url:
    "https://github.com/" +
    repo +
    "/actions/runs/" +
    (i + 1) +
    "/job/" +
    (i + 20),
}));
const reg = (claims) => ({
  content: Buffer.from(JSON.stringify({ schemaVersion: 1, claims })).toString(
    "base64",
  ),
});
const registry = "/contents/.github/morro-control/claims.json?ref=" + b;
const data = {
  "/pulls/7": pr,
  "/branches/main": { commit: { sha: b } },
  [registry]: reg({}),
  "/pulls/7/reviews?per_page=100": reviews,
  ["/commits/" + h + "/check-runs?filter=latest&per_page=100"]: {
    total_count: 3,
    check_runs: jobs,
  },
  ...Object.fromEntries(runs.map((x) => ["/actions/runs/" + x.id, x])),
};

const blobPath = "/contents/" + runs[2].path + "?ref=";
for (const sha of [h, b]) data[blobPath + sha] = { sha: "c".repeat(40) };
jobs.forEach((j, i) => {
  data["/actions/jobs/" + j.id] = {
    ...j,
    run_id: runs[i].id,
    run_attempt: 1,
    steps: [
      {
        name: "Run trusted merge-gate policy",
        status: "completed",
        conclusion: "success",
      },
    ],
  };
});
test("single pin only", () => {
  assert.equal(parsePin(JSON.stringify([pin])), null);
  assert.equal(parsePin("invalid"), null);
  assert.equal(parsePin(JSON.stringify(pin)).head, h);
});
for (const event of [
  { action: "submitted", repository: r, pull_request: ref, review: reviews[0] },
  { action: "completed", repository: r, workflow_run: runs[2] },
]) {
  test(
    event.action + " remains advisory without trusted terminal evidence",
    async () => {
      const read = async (path) => structuredClone(data[path]);
      assert.equal(
        await observe(event, () => assert.fail("disabled"), null),
        "UNKNOWN:unconfigured-class",
      );
      assert.equal(
        await observe(event, read, pin),
        "UNKNOWN:signals-match-terminal-policy-unverified",
      );
      for (const missing of Object.keys(data)) {
        const result = await observe(
          event,
          async (path) => (path === missing ? undefined : read(path)),
          pin,
        );
        assert.match(result, /^UNKNOWN:/, missing);
        assert.ok(!result.includes("signals-match"), missing);
      }
      for (const change of [
        (d) => d["/actions/jobs/22"].run_attempt++,
        (d) => d["/actions/jobs/22"].run_id++,
        (d) => (d["/actions/jobs/22"].steps[0].conclusion = "skipped"),
        (d) => (d[blobPath + h].sha = b),
        (d) => (d["/pulls/7"].labels = []),
      ]) {
        const d = structuredClone(data);
        change(d);
        assert.equal(
          await observe(event, async (path) => d[path], pin),
          "UNKNOWN:invalid-or-incomplete",
        );
      }
      let reads = 0;
      const changed = await observe(
        event,
        async (path) => {
          const row = await read(path);
          if (path === "/branches/main" && ++reads === 2) row.commit.sha = h;
          return row;
        },
        pin,
      );
      assert.equal(changed, "UNKNOWN:invalid-or-incomplete");
    },
  );
}

// Exercise the job predicate offline with synthetic webhook fields only.
test("runner filter binds both events to the single compact pin", () => {
  const expression = yaml
    .split("    if: >-\n")[1]
    .split("\n    runs-on:")[0]
    .replace("labels.*.name", "labels.map(item => item.name)");
  const run = {
    event: "pull_request",
    head_repository: r,
    head_branch: pin.branch,
    head_sha: h,
    pull_requests: [ref],
  };
  const review = { pull_request: pr, review: reviews[0] };
  const enabled = (event, raw = JSON.stringify(pin)) =>
    runInNewContext(
      expression,
      {
        github: {
          repository: repo,
          event_name: event.workflow_run
            ? "workflow_run"
            : "pull_request_review",
          event: { repository: { fork: false }, ...event },
        },
        vars: { QA_READ_PIN: raw },
        contains: (a, x) => a.includes(x),
        toJSON: JSON.stringify,
        format: (s, ...v) =>
          s
            .replace(/\{(\d)\}/g, (_, n) => v[n])
            .replace("{{", "{")
            .replace("}}", "}"),
      },
      { timeout: 500, contextCodeGeneration: { strings: false, wasm: false } },
    );
  for (const event of [review, { workflow_run: run }]) {
    assert.equal(enabled(event), true);
    for (const invalid of [
      "",
      "{",
      "null",
      JSON.stringify([pin]),
      ...Object.entries({
        number: 8,
        head: b,
        base: h,
        branch: "another",
        kind: "other",
      }).map(([k, v]) => JSON.stringify({ ...pin, [k]: v })),
    ])
      assert.equal(enabled(event, invalid), false);
  }
  assert.equal(enabled({ ...review, review: { commit_id: b } }), false);
  assert.equal(
    enabled({ ...review, pull_request: { ...pr, labels: [] } }),
    false,
  );
  for (const delta of [
    { head_sha: b },
    { head_branch: "other" },
    { pull_requests: [ref, ref] },
    { pull_requests: [{ ...ref, number: 8 }] },
  ])
    assert.equal(enabled({ workflow_run: { ...run, ...delta } }), false);
});
