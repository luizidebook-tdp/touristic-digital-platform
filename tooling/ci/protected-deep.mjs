import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, realpathSync, lstatSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, changeSetDigest } from "../mdctl/changeset-v2.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const show = (sha, path) => execFileSync("git", ["show", sha + ":" + path]);

export function identifyManifest(bytes) {
  const manifest = JSON.parse(bytes.toString("utf8"));
  return {
    manifest,
    manifestDigest: changeSetDigest(manifest),
    manifestBytesSha256: sha(bytes),
  };
}

// Produces evidence only. The independent gate must authenticate the workflow,
// source pins, job, run attempt, artifact, log and exact PR via the provider.
export function planFromCheckout(env) {
  const {
    BASE: baseSha,
    HEAD_SHA: headSha,
    BRANCH: branch,
    GITHUB_SHA: mergeSha,
    GITHUB_REPOSITORY: repository,
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: attempt,
    IMPACT_RISK: risk,
  } = env;
  assert.equal(env.GITHUB_EVENT_NAME, "pull_request");
  assert.equal(env.GITHUB_JOB, "core-quality");
  assert.equal(repository, "luizidebook-tdp/touristic-digital-platform");
  for (const id of [baseSha, headSha, mergeSha])
    assert.match(id, /^[a-f0-9]{40}$/u);
  for (const n of [runId, attempt]) assert.match(n, /^[1-9][0-9]*$/u);
  assert.equal(attempt, "1", "DEEP_REPLAY");
  assert.equal(git("rev-parse", "HEAD"), headSha);
  assert.equal(
    git("show", "-s", "--format=%P", mergeSha),
    baseSha + " " + headSha,
  );
  assert.equal(git("merge-base", baseSha, headSha), baseSha);
  const treeSha = git("rev-parse", "HEAD^{tree}");
  assert.equal(git("rev-parse", mergeSha + "^{tree}"), treeSha);
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
  const files = git(
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    baseSha,
    headSha,
  )
    .split("\0")
    .filter(Boolean);
  const paths = files.filter((f) => f.startsWith(".morro/changesets/"));
  assert.equal(paths.length, 1);
  const [path] = paths;
  assert.match(path, /^\.morro\/changesets\/MD-[A-Z0-9-]+\.json$/u);
  assert.equal(git("ls-tree", baseSha, "--", path), "");
  assert.match(git("ls-tree", headSha, "--", path), /^100644 blob /u);
  const {
    manifest: m,
    manifestDigest,
    manifestBytesSha256,
  } = identifyManifest(show(headSha, path));
  assert.equal(path, ".morro/changesets/" + m.id + ".json");
  assert.deepEqual(
    [m.branch, m.baseSha, m.state],
    [branch, baseSha, "LOCAL_PROVEN"],
  );
  assert.ok(
    files.length > 1 &&
      !files.some((f) => f.startsWith(".github/morro-control/")),
  );
  assert.deepEqual([...m.owns.paths].sort(), files.sort());
  assert.ok(["high", "critical"].includes(m.risk));
  assert.ok(risk === "HIGH" || (risk === "CRITICAL" && m.risk === "critical"));
  const scripts = (ref) => JSON.parse(show(ref, "package.json")).scripts;
  assert.deepEqual(
    show(headSha, "pnpm-lock.yaml"),
    show(baseSha, "pnpm-lock.yaml"),
    "DEEP_LOCK",
  );
  const pinned = scripts(baseSha);
  assert.ok(pinned.check);
  assert.deepEqual(scripts(headSha), pinned);
  return {
    repository,
    runId,
    runAttempt: Number(attempt),
    job: "core-quality",
    baseSha,
    headSha,
    treeSha,
    mergeSha,
    branch,
    changeSetId: m.id,
    manifestDigest,
    manifestBytesSha256,
    risk: m.risk.toUpperCase(),
    profile: "DEEP_PROOF",
    command: ["pnpm", "check"],
    scriptSha256: sha(pinned.check),
    lockfileSha256: sha(show(headSha, "pnpm-lock.yaml")),
  };
}

// No runner directories, action command files, token environment or log fd.
// Keep networking for dependency retrieval and the job-local MySQL service.
function isolatedPnpm(args) {
  const root = realpathSync(".");
  const gitDir = join(root, ".git");
  const temp = realpathSync(process.env.RUNNER_TEMP);
  assert.ok(
    lstatSync(gitDir).isDirectory() &&
      !temp.startsWith(root + "/") &&
      temp !== root,
  );
  const node = realpathSync(process.execPath);
  const pnpm = realpathSync(
    execFileSync("/usr/bin/which", ["pnpm"], { encoding: "utf8" }).trim(),
  );
  const tools = [
    ...new Set([node, pnpm].map((f) => dirname(dirname(f)))),
  ].filter((f) => f !== "/usr");
  const ro = (path) => ["--ro-bind", path, path];
  for (const tool of tools)
    assert.ok(
      tool.split("/").length >= 3 &&
        !root.startsWith(tool + "/") &&
        !tool.startsWith(root + "/") &&
        !temp.startsWith(tool + "/") &&
        tool !== temp,
    );
  const result = spawnSync(
    "/usr/bin/bwrap",
    [
      "--die-with-parent",
      "--new-session",
      "--unshare-user",
      "--disable-userns",
      "--unshare-pid",
      "--unshare-ipc",
      "--unshare-uts",
      "--cap-drop",
      "ALL",
      "--clearenv",
      "--tmpfs",
      "/tmp",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      ...ro("/usr"),
      ...["bin", "lib", "lib64"].flatMap((d) => [
        "--symlink",
        "usr/" + d,
        "/" + d,
      ]),
      ...[
        "/etc/hosts",
        "/etc/resolv.conf",
        "/etc/nsswitch.conf",
        "/etc/ssl/certs",
        ...tools,
      ].flatMap(ro),
      "--bind",
      root,
      root,
      ...ro(gitDir),
      "--chdir",
      root,
      "--setenv",
      "HOME",
      "/tmp",
      "--setenv",
      "PATH",
      [dirname(node), dirname(pnpm), "/usr/bin", "/bin"].join(":"),
      "--setenv",
      "CI",
      "true",
      "--setenv",
      "TURBO_FORCE",
      "true",
      "--setenv",
      "TURBO_TELEMETRY_DISABLED",
      "1",
      ...(process.env.CONTENT_DATABASE_URL
        ? ["--setenv", "CONTENT_DATABASE_URL", process.env.CONTENT_DATABASE_URL]
        : []),
      "--",
      "/bin/sh",
      "-c",
      'exec "$@" 2>&1',
      "_",
      pnpm,
      ...args,
    ],
    {
      env: { PATH: "/usr/bin:/bin" },
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 15 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, "PROTECTED_CHECK_FAILED");
  return result.stdout;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const plan = planFromCheckout(process.env);
  if (process.argv[2] === "--install") {
    isolatedPnpm([
      "install",
      "--frozen-lockfile",
      "--prefer-offline",
      "--store-dir=/tmp/deep-store",
    ]);
    assert.deepEqual(planFromCheckout(process.env), plan);
  } else {
    assert.equal(process.argv.length, 2);
    const log = isolatedPnpm(plan.command);
    assert.ok(log.length);
    assert.deepEqual(planFromCheckout(process.env), plan);
    const dir = join(process.env.RUNNER_TEMP, "deep-evidence");
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, "check.log"), log, { flag: "wx", mode: 0o600 });
    const body = {
      schemaVersion: 1,
      plan,
      planDigest: sha(canonicalJson(plan)),
      exitCode: 0,
      logSha256: sha(log),
    };
    const receipt = { ...body, receiptDigest: sha(canonicalJson(body)) };
    writeFileSync(join(dir, "receipt.json"), JSON.stringify(receipt) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    console.log("PROTECTED_CHECK_RECEIPT", receipt.receiptDigest);
  }
}
