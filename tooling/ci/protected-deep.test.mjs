import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { identifyManifest } from "./protected-deep.mjs";
import { canonicalJson } from "../mdctl/changeset-v2.mjs";
import { analyzeFiles } from "./impact-analyzer.mjs";

const raw = readFileSync(
  new URL(
    "../../.morro/changesets/MD-WAVE-A-PAN-HARNESS-20261015.json",
    import.meta.url,
  ),
);
const sha = (b) => createHash("sha256").update(b).digest("hex");
function fixture(t, script, state = "LOCAL_PROVEN") {
  const temp = mkdtempSync(join(tmpdir(), "quality-head-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const cwd = join(temp, "repo");
  mkdirSync(cwd);
  const put = (p, s) => {
    mkdirSync(dirname(join(cwd, p)), { recursive: true });
    writeFileSync(join(cwd, p), s);
  };
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Fixture");
  put("probe.mjs", probe);
  put(".gitignore", "node_modules/\n");
  put("pnpm-workspace.yaml", "verifyDepsBeforeRun: false\n");
  put(
    "pnpm-lock.yaml",
    "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .: {}\n",
  );
  put(
    "package.json",
    JSON.stringify({ private: true, scripts: { check: script } }),
  );
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD"),
    branch = "fix/private",
    id = "MD-EXAMPLE",
    path = ".morro/changesets/" + id + ".json";
  git("switch", "-qc", branch);
  const m = {
    ...JSON.parse(raw),
    id,
    baseSha: base,
    branch,
    state,
    risk: "high",
    owns: { paths: [path, "tooling/mdctl/fixture.mjs"], contracts: [] },
  };
  put(path, JSON.stringify(m) + "\n");
  put(m.owns.paths[1], "export const example=true;\n");
  git("add", ".");
  git("commit", "-qm", "head");
  const head = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "synthetic", branch);
  const merge = git("rev-parse", "HEAD");
  const run = (attempt = "1", args = []) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("./protected-deep.mjs", import.meta.url)),
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        timeout: 30000,
        env: {
          PATH: process.env.PATH,
          HOME: temp,
          npm_config_offline: "true",
          RUNNER_TEMP: temp,
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_JOB: "core-quality",
          GITHUB_REPOSITORY: "luizidebook-tdp/touristic-digital-platform",
          GITHUB_RUN_ID: "1",
          GITHUB_RUN_ATTEMPT: attempt,
          GITHUB_OUTPUT: join(temp, "runner-control"),
          ACTIONS_RUNTIME_TOKEN: "fictional-for-isolation-test",
          BASE: base,
          HEAD_SHA: head,
          GITHUB_SHA: merge,
          BRANCH: branch,
          IMPACT_RISK: "HIGH",
        },
      },
    );
  const dir = join(temp, "deep-evidence");
  return {
    temp,
    git,
    head,
    merge,
    run,
    receipt: join(dir, "receipt.json"),
    log: join(dir, "check.log"),
  };
}
const probe = `import assert from "node:assert/strict";
import {existsSync,readlinkSync,writeFileSync} from "node:fs";
import {join,dirname} from "node:path";
for(const k of ["ACTIONS_RUNTIME_TOKEN","RUNNER_TEMP","GITHUB_OUTPUT","GITHUB_ENV","GITHUB_TOKEN"]) assert.equal(process.env[k],undefined);
const parent=dirname(process.cwd());
assert.equal(existsSync("/proc/1/root"+parent+"/runner-control"),false);
for(const name of ["runner-control","deep-evidence/receipt.json","deep-evidence/check.log","deep-source/producer.mjs"]){
 const path=join(parent,name);
 assert.equal(existsSync(path),false);
 try {writeFileSync(path,"fixture");}catch(error){assert.ok(["EACCES","ENOENT","EROFS"].includes(error.code));}
}
console.log("ISOLATED_FIXTURE");
`;
// The ordinary CI glob must not require user namespaces. Core Quality
// explicitly selects the four isolation checks before the protected install.
if (process.env.PROTECTED_DEEP_ISOLATION === "1") {
  test("synthetic merge cannot stand in for head, exact fixture check records both SHAs and log", (t) => {
    const f = fixture(t, "node -e \"console.log('fixture only')\"");
    assert.equal(f.run().status, 1);
    assert.ok(!existsSync(f.receipt));
    f.git("switch", "--detach", "-q", f.head);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    const { receiptDigest, ...body } = JSON.parse(readFileSync(f.receipt));
    assert.equal(body.plan.headSha, f.head);
    assert.equal(body.plan.mergeSha, f.merge);
    assert.equal(body.plan.runAttempt, 1);
    assert.deepEqual(body.plan.command, ["pnpm", "check"]);
    assert.equal(body.exitCode, 0);
    assert.equal(sha(readFileSync(f.log)), body.logSha256);
    assert.equal(sha(canonicalJson(body.plan)), body.planDigest);
    assert.equal(sha(canonicalJson(body)), receiptDigest);
  });
  test("failed fixture check emits no receipt", (t) => {
    const f = fixture(t, 'node -e "process.exit(4)"');
    f.git("switch", "--detach", "-q", f.head);
    const result = f.run();
    assert.match(result.stderr, /PROTECTED_CHECK_FAILED/);
    assert.ok(!existsSync(f.receipt));
  });

  test("protected producer isolates candidate from runner controls and evidence", (t) => {
    const f = fixture(t, "node probe.mjs");
    f.git("switch", "--detach", "-q", f.head);
    const sentinel = join(f.temp, "runner-control");
    writeFileSync(sentinel, "unchanged");
    mkdirSync(join(f.temp, "deep-source"));
    const source = join(f.temp, "deep-source/producer.mjs");
    writeFileSync(source, "unchanged");
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    for (const file of [source, sentinel])
      assert.equal(readFileSync(file, "utf8"), "unchanged");
    assert.match(readFileSync(f.log, "utf8"), /ISOLATED_FIXTURE/);
    assert.equal(
      JSON.parse(readFileSync(f.receipt)).logSha256,
      sha(readFileSync(f.log)),
    );
  });

  test("protected producer install does not emit a receipt", (t) => {
    const f = fixture(t, "node probe.mjs");
    f.git("switch", "--detach", "-q", f.head);
    const r = f.run("1", ["--install"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(f.receipt) && !existsSync(f.log));
  });
} else {
  test("producer distinguishes original manifest bytes from canonical digest", () => {
    const original = identifyManifest(raw);
    assert.equal(
      original.manifestDigest,
      "sha256:9a8e8827a8172e893955c71b38d166c30e6bc5b7650f0d96c2115c72e802e757",
    );
    assert.equal(
      original.manifestBytesSha256,
      "fe0beb16c9f818a6b415e04c93864a577fb7b6da7970c218eca8d3c3bcb3d455",
    );
    const other = identifyManifest(
      Buffer.from(JSON.stringify(original.manifest)),
    );
    assert.equal(other.manifestDigest, original.manifestDigest);
    assert.notEqual(other.manifestBytesSha256, original.manifestBytesSha256);
  });
  test("protected HIGH retains governance selection and fails closed for unknown files", () => {
    const paths = [
      "tooling/mdctl/fixture.mjs",
      ".morro/changesets/MD-EXAMPLE.json",
    ];
    assert.equal(analyzeFiles(paths).qualityProfile, "NON_RUNTIME");
    const deep = analyzeFiles(paths, { protectedDeep: true });
    assert.equal(deep.qualityProfile, "DEEP_PROOF");
    assert.ok(
      deep.nonRuntime && deep.needsFullRegression && deep.needsDatabase,
    );
    assert.equal(
      analyzeFiles([...paths, "unknown/file"], { protectedDeep: true })
        .qualityProfile,
      "CLASSIFICATION_BLOCK",
    );
  });
  test("protected producer denies IMPLEMENTING and attempt replay", (t) => {
    for (const [state, attempt] of [
      ["IMPLEMENTING", "1"],
      ["LOCAL_PROVEN", "2"],
    ]) {
      const f = fixture(t, "node probe.mjs", state);
      f.git("switch", "--detach", "-q", f.head);
      const result = f.run(attempt);
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        state === "IMPLEMENTING" ? /LOCAL_PROVEN/ : /DEEP_REPLAY/,
      );
      assert.ok(!existsSync(f.receipt));
    }
  });
}
