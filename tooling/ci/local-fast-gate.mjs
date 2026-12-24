#!/usr/bin/env node
import {
  ordinaryPrScope,
  gitNativeBlobPairs,
  hasCanonicalBranchClaim,
  assertGitNativeClaimCompatibility,
} from "../fabric/ordinary-pr-policy.mjs";
import { matchesOwnershipPath } from "../fabric/ownership-path.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  realpathSync,
  existsSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  lstatSync,
} from "node:fs";
import { resolve, join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  buildAffectedTurboArgs,
  resolveExactAffectedSelection,
} from "./affected-quality.mjs";
import {
  executeWorkspaceCommand as execute,
  nonRuntimeTests,
  runAffectedProof,
} from "./affected-task-proof.mjs";
export {
  workspaceCommand,
  executeWorkspaceCommand,
  requestedAffectedTaskKinds,
  validateAffectedTaskGraph,
  runAffectedProof,
  nonRuntimeTests,
} from "./affected-task-proof.mjs";
import { buildClaimGuardProof } from "../fabric/claim-guard.mjs";
import {
  removedClaimIds,
  assertCanonicalRetirementTransition,
  buildClaimRetirementProof,
} from "../fabric/claim-retirement-proof.mjs";
import {
  chooseWorkspaceRuntime,
  probeWorkspaceRuntime,
} from "../workspace/morro-workspace.mjs";

const SHA = /^[0-9a-f]{40}$/u;
const FAST_PROFILES = new Set([
  "BUGFIX_FAST",
  "UI_BUGFIX_FAST",
  "DB_BUGFIX_FAST",
  "CONTRACT_BUGFIX",
]);

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function splitZero(output) {
  return output.split("\0").filter(Boolean);
}

export function changedFiles(baseSha, head = "HEAD") {
  const output = execFileSync(
    "git",
    [
      "diff",
      "--name-only",
      "--diff-filter=ACDMRTUXB",
      "-z",
      baseSha + "..." + head,
    ],
    { encoding: "utf8" },
  );
  return splitZero(output);
}

export function workingCandidateFiles(baseSha) {
  const tracked = execFileSync(
    "git",
    [
      "diff",
      "--no-renames",
      "--name-only",
      "--diff-filter=ACDMRTUXB",
      "-z",
      baseSha,
    ],
    { encoding: "utf8" },
  );
  const untracked = execFileSync(
    "git",
    ["ls-files", "--others", "--exclude-standard", "-z"],
    { encoding: "utf8" },
  );
  return [...new Set([...splitZero(tracked), ...splitZero(untracked)])];
}

function analyzeExactHead(baseSha, head = "HEAD") {
  const analyzer = fileURLToPath(
    new URL("./impact-analyzer.mjs", import.meta.url),
  );
  return JSON.parse(
    execFileSync(process.execPath, [analyzer, baseSha, head], {
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    }),
  );
}

export function fastGatePlan(report, baseSha) {
  assert.ok(report && typeof report === "object", "FAST_GATE_REPORT_REQUIRED");
  assert.match(baseSha ?? "", SHA, "FAST_GATE_BASE_SHA_INVALID");

  if (
    report.classificationBlocked ||
    report.qualityProfile === "CLASSIFICATION_BLOCK" ||
    report.failClosedReason
  ) {
    return {
      mode: "CLASSIFICATION_BLOCK",
      qualityProfile: "CLASSIFICATION_BLOCK",
      baseSha,
      needsBrowser: false,
      needsDatabase: false,
      affectedQualityArgs: null,
      reason: report.failClosedReason ?? "classification blocked",
    };
  }
  if (report.needsFullRegression || report.qualityProfile === "DEEP_PROOF") {
    return {
      mode: "DEEP_PROOF",
      qualityProfile: report.qualityProfile,
      baseSha,
      needsBrowser: report.needsBrowser,
      needsDatabase: report.needsDatabase,
      affectedQualityArgs: null,
      reason: null,
    };
  }
  if (report.nonRuntime || report.qualityProfile === "NON_RUNTIME") {
    return {
      mode: "NON_RUNTIME",
      qualityProfile: report.qualityProfile,
      baseSha,
      needsBrowser: false,
      needsDatabase: false,
      affectedQualityArgs: null,
      reason: null,
    };
  }
  assert.ok(
    FAST_PROFILES.has(report.qualityProfile),
    "FAST_GATE_PROFILE_UNSUPPORTED",
  );
  return {
    mode: "AFFECTED",
    qualityProfile: report.qualityProfile,
    baseSha,
    needsBrowser: Boolean(report.needsBrowser),
    needsDatabase: Boolean(report.needsDatabase),
    affectedQualityArgs: buildAffectedTurboArgs(baseSha),
    reason: null,
  };
}

function workspaceRuntime() {
  const probes = ["native", "debian-proot"].map((runtime) =>
    probeWorkspaceRuntime(process.cwd(), runtime),
  );
  const selection = chooseWorkspaceRuntime(probes);
  assert.equal(selection.result, "PASS", "WORKSPACE_BOOTSTRAP_INCOMPLETE");
  return selection;
}

function affectedFormat(files, write = false, runtime = "native") {
  const existing = files.filter((file) => existsSync(file));
  if (existing.length > 0) {
    execute(
      "pnpm",
      [
        "exec",
        "prettier",
        write ? "--write" : "--check",
        "--ignore-unknown",
        ...existing,
      ],
      runtime,
    );
  }
}

export function chooseCanonicalBase(remoteSha, localRepresentations) {
  assert.match(remoteSha ?? "", SHA, "FAST_GATE_REMOTE_MAIN_INVALID");
  assert.ok(
    Array.isArray(localRepresentations) &&
      localRepresentations.some((entry) => entry?.sha === remoteSha),
    "FAST_GATE_LOCAL_MAIN_STALE",
  );
  return remoteSha;
}

function resolveExactBase(requestedRef = null) {
  const remoteLine = git(
    "ls-remote",
    "--exit-code",
    "origin",
    "refs/heads/main",
  );
  const remoteSha = remoteLine.split(/\s+/u)[0];
  assert.match(remoteSha ?? "", SHA, "FAST_GATE_REMOTE_MAIN_INVALID");

  const localRepresentations = [];
  for (const ref of ["refs/heads/main", "refs/remotes/origin/main"]) {
    try {
      localRepresentations.push({
        ref,
        sha: git("rev-parse", ref + "^{commit}"),
      });
    } catch {
      // A representation may legitimately be absent; at least one must match remote.
    }
  }
  chooseCanonicalBase(remoteSha, localRepresentations);

  if (requestedRef) {
    const requestedSha = git("rev-parse", requestedRef + "^{commit}");
    assert.equal(requestedSha, remoteSha, "FAST_GATE_BASE_STALE");
  }

  execFileSync("git", ["merge-base", "--is-ancestor", remoteSha, "HEAD"], {
    stdio: "ignore",
  });
  return remoteSha;
}

function isGitAncestor(ancestor, descendant) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function json(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function assertOwnershipCoverage(files, ownership) {
  assert.ok(Array.isArray(ownership?.domains), "FAST_GATE_OWNERSHIP_INVALID");
  const prefixes = ownership.domains.flatMap((domain) =>
    Array.isArray(domain?.pathPrefixes) ? domain.pathPrefixes : [],
  );
  const uncovered = files.filter(
    (file) => !prefixes.some((prefix) => matchesOwnershipPath(file, prefix)),
  );
  assert.deepEqual(uncovered, [], "FAST_GATE_OWNERSHIP_UNCOVERED");
  return { covered: files.length };
}

function assertGitBoundInput(path, ref, verifyWorktree = false) {
  const [metadata, trackedPath] = git("ls-tree", ref, "--", path).split("\t");
  const entry = /^(100644|100755) blob ([0-9a-f]{40})$/u.exec(metadata);
  assert.ok(
    entry && trackedPath === path,
    "FAST_GATE_INPUT_NOT_REGULAR:" + path,
  );
  if (verifyWorktree) {
    let current = process.cwd();
    for (const part of path.split("/")) {
      current = join(current, part);
      assert.equal(
        lstatSync(current).isSymbolicLink(),
        false,
        "FAST_GATE_INPUT_SYMLINK:" + path,
      );
    }
    assert.equal(
      lstatSync(current).isFile(),
      true,
      "FAST_GATE_INPUT_NOT_REGULAR:" + path,
    );
    assert.equal(
      git("hash-object", "--no-filters", "--", path),
      entry[2],
      "FAST_GATE_INPUT_CONTENT_MISMATCH:" + path,
    );
  }
}

export async function validateAdmission(
  baseSha,
  headSha,
  files,
  { env = process.env, fetchImpl = fetch, now = Date.now() } = {},
) {
  assert.match(baseSha ?? "", SHA, "FAST_GATE_BASE_SHA_INVALID");
  assert.match(headSha ?? "", SHA, "FAST_GATE_HEAD_SHA_INVALID");
  assert.equal(git("rev-parse", "HEAD"), headSha, "FAST_GATE_HEAD_MISMATCH");
  assert.equal(
    git("status", "--porcelain", "--untracked-files=all"),
    "",
    "FAST_GATE_EXACT_HEAD_REQUIRES_CLEAN_WORKTREE",
  );
  assert.ok(isGitAncestor(baseSha, headSha), "FAST_GATE_BASE_NOT_ANCESTOR");
  assert.deepEqual(
    [...files].sort(),
    changedFiles(baseSha, headSha).sort(),
    "FAST_GATE_CHANGED_FILES_MISMATCH",
  );
  const branch = git("branch", "--show-current");
  assert.ok(branch && branch !== "main", "FAST_GATE_BRANCH_INVALID");
  const baseOwnership = JSON.parse(
    git("show", `${baseSha}:.morro/ownership.json`),
  );
  const baseRisk = JSON.parse(
    git("show", `${baseSha}:.morro/risk-policy.json`),
  );
  const scopeFiles = git(
    "diff",
    "--no-renames",
    "--name-only",
    `${baseSha}...${headSha}`,
  )
    .split("\n")
    .filter(Boolean);
  if (
    !hasCanonicalBranchClaim(process.cwd(), baseSha, branch) &&
    ordinaryPrScope(scopeFiles, baseRisk, baseOwnership, {
      blobPairs: gitNativeBlobPairs(
        process.cwd(),
        baseSha,
        headSha,
        scopeFiles,
      ),
    })
  ) {
    assertGitNativeClaimCompatibility(
      process.cwd(),
      baseSha,
      branch,
      scopeFiles,
      baseRisk,
      baseOwnership,
    );
    const ownership = assertOwnershipCoverage(files, baseOwnership);
    return {
      mode: "NATIVE_PR",
      claimId: null,
      exactHead: headSha,
      currentBaseSha: baseSha,
      ownership,
    };
  }
  const registryPath = ".github/morro-control/claims.json";
  const ledgerPath = ".github/morro-control/events.ndjson";
  assertGitBoundInput(registryPath, headSha, true);
  assertGitBoundInput(registryPath, baseSha);
  const registry = json(registryPath);
  const baseRegistry = JSON.parse(git("show", `${baseSha}:${registryPath}`));

  // Retirement removes its claim by design. Resolve this transition before
  // requiring an active claim on the candidate branch.
  if (removedClaimIds(baseRegistry, registry).length > 0) {
    const {
      removed: [claimId],
    } = assertCanonicalRetirementTransition(baseRegistry, registry);
    const expected = structuredClone(baseRegistry);
    delete expected.claims[claimId];
    assert.deepEqual(
      registry,
      expected,
      "FAST_GATE_RETIREMENT_REGISTRY_DIVERGED",
    );
    const manifestPath = `.morro/changesets/${claimId}.json`;
    assert.deepEqual(
      [...files].sort(),
      [registryPath, ledgerPath, manifestPath].sort(),
      "FAST_GATE_RETIREMENT_SCOPE_INVALID",
    );
    for (const path of [ledgerPath, manifestPath, ".morro/ownership.json"]) {
      assertGitBoundInput(path, headSha, true);
      assertGitBoundInput(path, baseSha);
    }
    assert.equal(
      json(manifestPath).branch,
      branch,
      "FAST_GATE_RETIREMENT_BRANCH_MISMATCH",
    );
    const ownership = assertOwnershipCoverage(
      files,
      json(".morro/ownership.json"),
    );
    const temporary = mkdtempSync(join(tmpdir(), "tdp-retirement-base-"));
    const trustedRoot = join(temporary, "trusted");
    let attached = false;
    try {
      git("worktree", "add", "--quiet", "--detach", trustedRoot, baseSha);
      attached = true;
      const proof = await buildClaimRetirementProof(
        trustedRoot,
        process.cwd(),
        {
          ...env,
          EXPECTED_BASE_SHA: baseSha,
          EXPECTED_CANDIDATE_SHA: headSha,
        },
        { fetchImpl, now },
      );
      return { ...proof, claimId, retirement: true, ownership };
    } finally {
      if (attached) git("worktree", "remove", "--force", trustedRoot);
      rmSync(temporary, { recursive: true, force: true });
    }
  }
  const matching = Object.entries(registry?.claims ?? {}).filter(
    ([, claim]) => claim?.branch === branch,
  );
  assert.equal(matching.length, 1, "FAST_GATE_ACTIVE_CLAIM_RESOLUTION_FAILED");
  const [claimId] = matching[0];
  const manifestPath = `.morro/changesets/${claimId}.json`;
  // All delegated worktree reads must describe the exact candidate blobs.
  // Acquisition introduces its manifest, so it need not exist in the base.
  for (const path of [manifestPath, ledgerPath, ".morro/ownership.json"]) {
    assertGitBoundInput(path, headSha, true);
  }
  const manifest = json(manifestPath);
  const authority =
    files.includes(registryPath) || files.includes(ledgerPath)
      ? "ORCHESTRATOR"
      : ["COMPOSITION_PROVEN", "POLICY_SATISFIED", "MERGE_READY"].includes(
            manifest.state,
          )
        ? "INTEGRATOR"
        : "WORKER";
  const claim = buildClaimGuardProof(process.cwd(), {
    EXPECTED_CANDIDATE_SHA: headSha,
    EXPECTED_BASE_SHA: baseSha,
    EXPECTED_BRANCH: branch,
    MANIFEST_PATH: manifestPath,
    CLAIM_GUARD_AUTHORITY: authority,
  });
  const ownership = assertOwnershipCoverage(
    files,
    json(".morro/ownership.json"),
  );
  return { ...claim, ownership };
}

function diffCheckWorking(baseSha) {
  execFileSync("git", ["diff", "--check", baseSha], { stdio: "inherit" });
}

function diffCheck(baseSha, headSha) {
  execFileSync("git", ["diff", "--check", baseSha + "..." + headSha], {
    stdio: "inherit",
  });
}

// Same namespace boundary as Core Quality, offline and without service variables.
function isolatedProof(root, argv, seconds) {
  const node = realpathSync(process.execPath);
  const pnpm = realpathSync(
    execFileSync("/usr/bin/which", ["pnpm"], { encoding: "utf8" }).trim(),
  );
  const tools = [
    ...new Set([pnpm, node].map((p) => dirname(dirname(p)))),
  ].filter((p) => p !== "/usr");
  for (const p of tools)
    assert.ok(
      p.split("/").length >= 3 &&
        !root.startsWith(p + "/") &&
        !p.startsWith(root + "/") &&
        p !== root,
      "SCRATCH_TOOL",
    );
  const ro = (p) => ["--ro-bind", p, p];
  const path = [dirname(node), dirname(pnpm), "/usr/bin", "/bin"].join(":");
  return execFileSync(
    "/usr/bin/bwrap",
    [
      "--die-with-parent",
      "--new-session",
      "--unshare-user",
      "--unshare-net",
      "--unshare-pid",
      "--unshare-ipc",
      "--unshare-uts",
      "--disable-userns",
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
      ...tools.flatMap(ro),
      "--bind",
      root,
      root,
      ...ro(join(root, ".git")),
      "--chdir",
      root,
      "--setenv",
      "HOME",
      "/tmp",
      "--setenv",
      "PATH",
      path,
      "--setenv",
      "CI",
      "true",
      "--setenv",
      "TURBO_FORCE",
      "true",
      "--setenv",
      "TURBO_TELEMETRY_DISABLED",
      "1",
      "--",
      "/bin/sh",
      "-c",
      'exec "$@" 2>&1',
      "_",
      ...argv,
    ],
    {
      env: { PATH: "/usr/bin:/bin" },
      timeout: seconds * 1000,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 15 * 1024 * 1024,
    },
  );
}

// Invoked by prepr-commit from the trusted checkout. Local evidence only.
export async function verifyProtectedLocal(input) {
  const { workspace, mainSha: baseSha, headSha, files, phase, nonce } = input;
  assert.ok(Object.isFrozen(input) && Object.isFrozen(files), "SCRATCH_FROZEN");
  assert.ok(["PRELIMINARY", "FINAL"].includes(phase), "SCRATCH_PHASE");
  assert.match(
    nonce ?? "",
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u,
    "SCRATCH_NONCE",
  );
  const trusted = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  assert.ok(
    !workspace.startsWith(trusted) && !trusted.startsWith(workspace + "/"),
    "SCRATCH_SEPARATE",
  );
  const { inspectProtectedPrePr } =
    await import("../../.github/hooks/morro-pretool-guard.mjs");
  const { githubApi } = await import("../control-state/status.mjs");
  const { GENERATION_REPOSITORY } =
    await import("../mdctl/task-generation.mjs");
  const repo = "repos/" + GENERATION_REPOSITORY;
  const read = (...args) => git("-C", trusted, ...args);
  const inspect = async () => {
    assert.equal(read("rev-parse", "HEAD"), baseSha, "SCRATCH_TRUSTED_BASE");
    assert.equal(
      read("status", "--porcelain", "--untracked-files=all"),
      "",
      "SCRATCH_TRUSTED_DIRTY",
    );
    const id = JSON.parse(
      read("show", baseSha + ":.morro/fabric.json"),
    ).protectedIntegratorUserId;
    assert.ok(Number.isSafeInteger(id) && id > 0, "PUBLISH_ID_UNBOUND");
    const actor = await githubApi("user");
    assert.ok(actor.type === "User" && actor.id === id, "SCRATCH_INTEGRATOR");
    assert.deepEqual(
      await githubApi(repo + "/pulls?state=open&per_page=1"),
      [],
      "SCRATCH_CONFLICT",
    );
    assert.equal(
      (await githubApi(repo + "/git/ref/heads/main")).object.sha,
      baseSha,
      "SCRATCH_STALE",
    );
    const { manifest } = await inspectProtectedPrePr(
      workspace,
      input,
      phase === "FINAL" ? "LOCAL_PROVEN" : "IMPLEMENTING",
    );
    return { manifest, integratorId: actor.id };
  };
  const { manifest, integratorId } = await inspect();
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [resolve(trusted, "tooling/ci/impact-analyzer.mjs"), baseSha, headSha],
      {
        cwd: workspace,
        encoding: "utf8",
        env: { CI_PROTECTED_PR: "true", PATH: "/usr/bin:/bin" },
      },
    ),
  );
  assert.equal(
    fastGatePlan(report, baseSha).mode,
    "DEEP_PROOF",
    "SCRATCH_DEEP",
  );
  assert.deepEqual(
    [report.base, report.head, ...report.files],
    [baseSha, headSha, ...files],
    "SCRATCH_REPORT",
  );
  assert.ok(
    report.risk === "HIGH" ||
      (report.risk === "CRITICAL" && manifest.risk === "critical"),
    "SCRATCH_RISK",
  );
  git("-C", workspace, "diff", "--check", baseSha, headSha);
  const log = createHash("sha256");
  const run = (argv, seconds = 1800) =>
    log.update(isolatedProof(workspace, argv, seconds));
  run(["pnpm", "exec", "prettier", "--check", "--ignore-unknown", ...files]);
  run(["pnpm", "secret-patterns:check"]);
  if (phase === "FINAL") {
    run(["pnpm", "check"]);
    for (const cmd of manifest.proof.commands)
      run(cmd.argv, cmd.timeoutSeconds);
  }
  await inspect();
  const logSha256 = log.digest("hex");
  assert.notEqual(
    logSha256,
    createHash("sha256").digest("hex"),
    "SCRATCH_EMPTY_LOG",
  );
  return {
    ...input,
    integratorId,
    mode: phase === "FINAL" ? "CERTIFIED" : "ADMISSION_PASS",
    profile: "DEEP_PROOF",
    exitCode: 0,
    logSha256,
    expiresAt: new Date(Date.now() + 1800000).toISOString(),
  };
}

const invokedDirectly =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  try {
    const args = process.argv.slice(2);
    for (let index = 0; index < args.length; index++) {
      if (args[index] === "--base") {
        assert.ok(
          args[index + 1] && !args[index + 1].startsWith("--"),
          "FAST_GATE_ARGUMENTS_INVALID",
        );
        index++;
      } else
        assert.ok(
          ["--prepare", "--admission", "--certify", "--plan"].includes(
            args[index],
          ),
          "FAST_GATE_ARGUMENTS_INVALID",
        );
    }
    assert.ok(
      args.filter((arg) => arg === "--base").length <= 1,
      "FAST_GATE_ARGUMENTS_INVALID",
    );
    const baseIndex = process.argv.indexOf("--base");
    const baseRef = baseIndex >= 0 ? process.argv[baseIndex + 1] : null;
    const prepare = process.argv.includes("--prepare");
    const admission = process.argv.includes("--admission");
    const explicitCertify = process.argv.includes("--certify");
    const selectedModes = [prepare, admission, explicitCertify].filter(Boolean);
    assert.ok(selectedModes.length <= 1, "FAST_GATE_MODE_CONFLICT");
    const certify = explicitCertify || (!prepare && !admission);
    const baseSha = resolveExactBase(baseRef);
    const headSha = git("rev-parse", "HEAD");

    if (prepare) {
      const files = workingCandidateFiles(baseSha);
      if (files.length === 0) {
        console.log(
          JSON.stringify({
            baseSha,
            headSha,
            files: [],
            mode: "PREPARED_NO_CHANGES",
          }),
        );
        process.exit(0);
      }
      const { validatePreparePaths } =
        await import("../../.github/hooks/morro-pretool-guard.mjs");
      validatePreparePaths(process.cwd(), baseSha, files);
      affectedFormat(files, true);
      diffCheckWorking(baseSha);
      execute("pnpm", ["secret-patterns:check"]);
      console.log(
        JSON.stringify({ baseSha, headSha, files, mode: "PREPARED" }, null, 2),
      );
      process.exit(0);
    }

    assert.equal(
      git("status", "--porcelain=v1", "--untracked-files=normal"),
      "",
      "FAST_GATE_EXACT_HEAD_REQUIRES_CLEAN_WORKTREE",
    );
    const files = changedFiles(baseSha, headSha);
    if (files.length === 0) {
      console.log(
        JSON.stringify({ baseSha, headSha, files: [], mode: "NO_CHANGES" }),
      );
      process.exit(0);
    }

    const report = analyzeExactHead(baseSha, headSha);
    const plan = fastGatePlan(report, baseSha);
    if (plan.mode === "AFFECTED") {
      const selection = resolveExactAffectedSelection(baseSha, headSha);
      assert.deepEqual(
        selection.report,
        report,
        "FAST_GATE_AFFECTED_REPORT_MISMATCH",
      );
      plan.affectedQualityArgs = selection.args;
    }
    console.log(
      JSON.stringify(
        {
          baseSha,
          headSha,
          treeSha: git("rev-parse", "HEAD^{tree}"),
          files,
          domains: report.domains,
          risk: report.risk,
          ...plan,
        },
        null,
        2,
      ),
    );
    if (plan.mode === "CLASSIFICATION_BLOCK") {
      throw new Error("FAST_GATE_CLASSIFICATION_BLOCKED");
    }
    if (process.argv.includes("--plan")) process.exit(0);

    const authority = await validateAdmission(baseSha, headSha, files);
    const workspace = workspaceRuntime();
    affectedFormat(files, false, workspace.runtime);
    diffCheck(baseSha, headSha);
    execute("pnpm", ["secret-patterns:check"], workspace.runtime);

    if (admission) {
      console.log(
        JSON.stringify({
          mode: "ADMISSION_PASS",
          baseSha,
          headSha,
          treeSha: git("rev-parse", "HEAD^{tree}"),
          claimId: authority.claimId,
          ownershipCovered: authority.ownership.covered,
          workspaceRuntime: workspace.runtime,
          workspaceFallbackUsed: workspace.fallbackUsed,
        }),
      );
      process.exit(0);
    }

    if (plan.mode === "DEEP_PROOF") {
      execute("pnpm", ["check"], workspace.runtime);
    } else if (plan.mode === "NON_RUNTIME") {
      const tests = nonRuntimeTests(report.domains);
      if (tests.length > 0)
        execute(process.execPath, ["--test", ...tests], workspace.runtime);
    } else {
      const affectedProof = runAffectedProof(
        plan,
        report.domains,
        workspace.runtime,
      );
      console.log(
        JSON.stringify({
          mode: "AFFECTED_PROOF",
          baseSha,
          headSha,
          ...affectedProof,
        }),
      );
    }

    assert.equal(
      git("rev-parse", "HEAD"),
      headSha,
      "FAST_GATE_HEAD_CHANGED_AFTER_PROOF",
    );
    assert.equal(
      git("status", "--porcelain=v1", "--untracked-files=normal"),
      "",
      "FAST_GATE_CERTIFY_DIRTY_AFTER_PROOF",
    );
    if (certify) {
      console.log(
        JSON.stringify({
          mode: "CERTIFIED",
          baseSha,
          headSha,
          treeSha: git("rev-parse", "HEAD^{tree}"),
          claimId: authority.claimId,
          workspaceRuntime: workspace.runtime,
          workspaceFallbackUsed: workspace.fallbackUsed,
        }),
      );
    }
  } catch (error) {
    const code =
      String(error?.message ?? error).match(/[A-Z][A-Z0-9_:.-]{2,160}/u)?.[0] ??
      "FAST_GATE_FAILED";
    console.error(code);
    process.exitCode = 2;
  }
}
