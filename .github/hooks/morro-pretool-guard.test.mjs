import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  inspectProtectedPrePr,
  preparePrivateData,
  authorityForManifestState,
  validatePreparePaths,
  chooseVerifiedMain,
  classifyBashCommand,
  evaluatePreToolUse,
  extractPatchPaths,
  extractToolPaths,
  normalizeRepoPath,
  parseGitInvocations,
} from "./morro-pretool-guard.mjs";

const here = dirname(fileURLToPath(import.meta.url));

test("hook configuration is versioned preToolUse command enforcement", () => {
  const config = JSON.parse(
    readFileSync(resolve(here, "morro-claim-guard.json"), "utf8"),
  );

  assert.equal(config.version, 1);
  assert.equal(config.disableAllHooks, false);
  assert.ok(Array.isArray(config.hooks?.preToolUse));
  assert.equal(config.hooks.preToolUse.length, 1);
  assert.equal(config.hooks.preToolUse[0].type, "command");
  assert.match(config.hooks.preToolUse[0].matcher, /create/u);
  assert.match(config.hooks.preToolUse[0].matcher, /bash/u);
  assert.equal(
    config.hooks.preToolUse[0].bash,
    "node .github/hooks/morro-pretool-guard.mjs",
  );
});

test("extract edit target paths from structured tool args", () => {
  assert.deepEqual(
    extractToolPaths({
      file_path: "tooling/fabric/claim-guard.mjs",
      replacement: "content",
    }),
    ["tooling/fabric/claim-guard.mjs"],
  );
});

test("extract patch targets from add and update patch formats", () => {
  const patch = `*** Begin Patch
*** Update File: tooling/fabric/claim-guard.mjs
*** Add File: .github/hooks/example.json
*** End Patch
`;
  assert.deepEqual(extractPatchPaths(patch).sort(), [
    ".github/hooks/example.json",
    "tooling/fabric/claim-guard.mjs",
  ]);
});

test("move scope includes both sides and rejects an outside destination", (t) => {
  const root = mkdtempSync(resolve(tmpdir(), "hook-move-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const from = "apps/site/src/old.ts";
  const to = "services/auth/src/other.ts";
  const patch = `*** Begin Patch\n*** Update File: ${from}\n*** Move to: ${to}\n*** End Patch`;
  assert.deepEqual(extractPatchPaths(patch), [from, to]);
  assert.deepEqual(extractPatchPaths(`rename from ${from}\nrename to ${to}`), [
    from,
    to,
  ]);
  assert.throws(
    () =>
      evaluatePreToolUse(
        { cwd: root, toolName: "apply_patch", toolArgs: { patch } },
        {
          root,
          branch: "fix/move",
          validatePaths(paths) {
            if (paths.some((path) => path !== from))
              throw new Error("OUTSIDE_SCOPE");
          },
        },
      ),
    /OUTSIDE_SCOPE/u,
  );
});

test("normalize repository-relative path and reject traversal or symlink escape", () => {
  const parent = mkdtempSync(resolve(tmpdir(), "morro-pretool-path-"));
  const root = resolve(parent, "repo");
  const owned = resolve(root, "tooling/fabric/claim-guard.mjs");
  const outside = resolve(parent, "outside");

  mkdirSync(dirname(owned), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(owned, "fixture\n");
  symlinkSync(outside, resolve(root, "escape"), "dir");
  symlinkSync(
    resolve(outside, "missing-dir"),
    resolve(root, "dangling"),
    "dir",
  );

  try {
    assert.equal(
      normalizeRepoPath(root, root, "tooling/fabric/claim-guard.mjs"),
      "tooling/fabric/claim-guard.mjs",
    );
    assert.throws(
      () => normalizeRepoPath(root, root, "../outside.txt"),
      /HOOK_PATH_OUTSIDE_REPOSITORY/u,
    );
    assert.throws(
      () => normalizeRepoPath(root, root, "escape/new-file.txt"),
      /HOOK_PATH_SYMLINK_COMPONENT_FORBIDDEN/u,
    );
    assert.throws(
      () => normalizeRepoPath(root, root, "dangling/new-file.txt"),
      /HOOK_PATH_SYMLINK_COMPONENT_FORBIDDEN/u,
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("force push and direct-main push fail closed", () => {
  assert.equal(
    classifyBashCommand("git push --force origin feature", "feature"),
    "FORCE_PUSH_FORBIDDEN",
  );
  assert.equal(
    classifyBashCommand("git push origin main", "feature"),
    "DIRECT_MAIN_PUSH_FORBIDDEN",
  );
  assert.equal(
    classifyBashCommand("git push origin feature", "main"),
    "DIRECT_MAIN_PUSH_FORBIDDEN",
  );
  assert.equal(
    classifyBashCommand(
      "git -c core.hooksPath=/tmp push origin main",
      "feature",
    ),
    "DIRECT_MAIN_PUSH_FORBIDDEN",
  );
  assert.equal(
    classifyBashCommand(
      "git -c advice.detachedHead=false push --force origin feature",
      "feature",
    ),
    "FORCE_PUSH_FORBIDDEN",
  );
});

test("unsupported shell composition fails closed", () => {
  for (const command of [
    "git status | git push origin main",
    "echo $(git push origin main)",
    "echo `git push origin main`",
    "cat <(git status)",
    "(git push origin main)",
    "git status & git push origin main",
  ]) {
    assert.equal(
      classifyBashCommand(command, "feature"),
      "UNSUPPORTED_SHELL_COMPOSITION_FORBIDDEN",
    );
  }
});

test("merge and destructive shell write bypasses are denied", () => {
  assert.equal(
    classifyBashCommand("gh pr merge 123 --merge", "feature"),
    "MERGE_AUTHORITY_REQUIRED",
  );
  assert.equal(
    classifyBashCommand(
      "git -c merge.conflictstyle=zdiff3 merge origin/main",
      "feature",
    ),
    "INTEGRATOR_AUTHORITY_REQUIRED",
  );
  assert.equal(
    classifyBashCommand("cat input > tooling/fabric/file.mjs", "feature"),
    "SHELL_WRITE_REQUIRES_STRUCTURED_EDIT_TOOL",
  );
});

test("destructive database and direct production deployment are denied", () => {
  assert.equal(
    classifyBashCommand("mysql -e 'DROP DATABASE prod'", "feature"),
    "DESTRUCTIVE_DATABASE_ACTION_REQUIRES_OWNER_APPROVAL",
  );
  assert.equal(
    classifyBashCommand(
      "curl -X POST https://api.render.com/v1/services/srv-x/deploy",
      "feature",
    ),
    "PRODUCTION_DEPLOY_REQUIRES_RELEASE_AUTHORITY",
  );
});

test("inline interpreter wrappers fail closed while read-only commands remain allowed", () => {
  assert.equal(
    classifyBashCommand(
      "node -e \"require('fs').writeFileSync('x','y')\"",
      "feature",
    ),
    "INLINE_INTERPRETER_FORBIDDEN",
  );
  assert.equal(
    classifyBashCommand("python -c \"open('x','w').write('y')\"", "feature"),
    "INLINE_INTERPRETER_FORBIDDEN",
  );
  assert.equal(
    classifyBashCommand('bash -c "echo y > x"', "feature"),
    "INLINE_INTERPRETER_FORBIDDEN",
  );
  assert.equal(classifyBashCommand("pnpm test", "feature"), null);
  assert.equal(classifyBashCommand("git status --short", "feature"), null);
});

test("structured edit on main is denied before claim validation", () => {
  const result = evaluatePreToolUse(
    {
      cwd: "/workspace/repo",
      toolName: "edit",
      toolArgs: { path: "AGENTS.md" },
    },
    {
      root: "/workspace/repo",
      branch: "main",
      validatePaths: () => {
        throw new Error("validator must not run");
      },
    },
  );

  assert.deepEqual(result, {
    permissionDecision: "deny",
    permissionDecisionReason: "DIRECT_MAIN_WRITE_FORBIDDEN",
  });
});

test("structured edit on claimed branch validates intended path", () => {
  const parent = mkdtempSync(resolve(tmpdir(), "morro-pretool-edit-"));
  const root = resolve(parent, "repo");
  const target = resolve(root, "tooling/fabric/claim-guard.mjs");
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, "fixture\n");

  try {
    const seen = [];
    const result = evaluatePreToolUse(
      {
        cwd: root,
        toolName: "edit",
        toolArgs: { path: "tooling/fabric/claim-guard.mjs" },
      },
      {
        root,
        branch: "infra/control-plane-v3.2-stage-c-safety-20260927",
        validatePaths: (paths) => seen.push(...paths),
      },
    );

    assert.deepEqual(result, { permissionDecision: "allow" });
    assert.deepEqual(seen, ["tooling/fabric/claim-guard.mjs"]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("unresolved write target fails closed", () => {
  const result = evaluatePreToolUse(
    {
      cwd: "/workspace/repo",
      toolName: "edit",
      toolArgs: { replacement: "content only" },
    },
    {
      root: "/workspace/repo",
      branch: "feature",
      validatePaths: () => {},
    },
  );

  assert.deepEqual(result, {
    permissionDecision: "deny",
    permissionDecisionReason: "WRITE_TARGET_PATH_UNRESOLVED",
  });
});

test("commit and push revalidate current worktree claim even with git global options", () => {
  const seen = [];
  const result = evaluatePreToolUse(
    {
      cwd: "/workspace/repo",
      toolName: "bash",
      toolArgs: {
        command: "git -c core.hooksPath=/tmp commit -m 'safe change'",
      },
    },
    {
      root: "/workspace/repo",
      branch: "feature",
      changedFiles: ["tooling/fabric/claim-guard.mjs"],
      validatePaths: (paths) => seen.push(...paths),
    },
  );

  assert.deepEqual(result, { permissionDecision: "allow" });
  assert.deepEqual(seen, ["tooling/fabric/claim-guard.mjs"]);
});

test("git global options are parsed before the protected subcommand", () => {
  assert.deepEqual(
    parseGitInvocations(
      "git -c core.hooksPath=/tmp -C /workspace/repo push origin feature",
    ),
    [{ subcommand: "push", args: ["origin", "feature"] }],
  );
});

test("hook derives worker versus integrator authority from lifecycle state", () => {
  assert.equal(authorityForManifestState("IMPLEMENTING"), "WORKER");
  assert.equal(authorityForManifestState("REMOTE_PROVEN"), "WORKER");
  assert.equal(authorityForManifestState("COMPOSITION_PROVEN"), "INTEGRATOR");
  assert.equal(authorityForManifestState("POLICY_SATISFIED"), "INTEGRATOR");
  assert.equal(authorityForManifestState("MERGE_READY"), "INTEGRATOR");
});

test("live main selection ignores stale origin tracking when verified main matches", () => {
  const live = "b".repeat(40);
  assert.equal(
    chooseVerifiedMain(live, [
      { ref: "refs/remotes/origin/main", sha: "a".repeat(40) },
      { ref: "refs/heads/main", sha: live },
    ]),
    live,
  );
  assert.throws(
    () =>
      chooseVerifiedMain(live, [
        { ref: "refs/remotes/origin/main", sha: "a".repeat(40) },
      ]),
    /CURRENT_MAIN_LOCAL_STALE/u,
  );
});

test("push executes admission after claim-safe command classification", () => {
  let admissionCalls = 0;
  const result = evaluatePreToolUse(
    {
      cwd: "/workspace/repo",
      toolName: "bash",
      toolArgs: { command: "git push origin feature" },
    },
    {
      root: "/workspace/repo",
      branch: "feature",
      runAdmission: () => {
        admissionCalls += 1;
      },
      validatePaths: () => {
        throw new Error("push claim proof belongs to admission");
      },
    },
  );
  assert.deepEqual(result, { permissionDecision: "allow" });
  assert.equal(admissionCalls, 1);
});

test("push fails closed when admission fails", () => {
  const result = evaluatePreToolUse(
    {
      cwd: "/workspace/repo",
      toolName: "bash",
      toolArgs: { command: "git push origin feature" },
    },
    {
      root: "/workspace/repo",
      branch: "feature",
      runAdmission: () => {
        throw new Error("admission failed");
      },
      validatePaths: () => {},
    },
  );
  assert.deepEqual(result, {
    permissionDecision: "deny",
    permissionDecisionReason: "PRE_PUSH_ADMISSION_FAILED",
  });
});

test("prepare accepts only a committed reanchor and keeps worker scope", (t) => {
  const root = mkdtempSync(resolve(tmpdir(), "prepare-reanchor-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const registry = ".github/morro-control/claims.json";
  const ledger = ".github/morro-control/events.ndjson";
  const path = ".morro/changesets/MD-WAVE-A-PAN-HARNESS-20261015.json";
  const manifest = JSON.parse(
    readFileSync(resolve(here, "../..", path), "utf8"),
  );
  const {
    id,
    branch,
    owns: { paths },
  } = manifest;
  const put = (file, data) => {
    mkdirSync(dirname(resolve(root, file)), { recursive: true });
    writeFileSync(resolve(root, file), JSON.stringify(data) + "\n");
  };
  git("init", "-q", "-b", branch);
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  const claim = {
    baseSha: commit(),
    branch,
    paths,
    status: "IMPLEMENTING",
    owner: "fixture",
    reviewer: "AUTOMATED-INDEPENDENT-PROOF",
    expiresAt: "2099-01-01T00:00:00Z",
  };
  const save = () => {
    put(registry, {
      registryAuthority: "ORCHESTRATOR",
      claims: { [id]: claim },
    });
    put(path, { ...manifest, state: "IMPLEMENTING", baseSha: claim.baseSha });
  };
  save();
  writeFileSync(resolve(root, ledger), "");
  const base = commit();
  claim.baseSha = base;
  save();
  const event = {
    schemaVersion: 1,
    eventId: "evt-prepare-reanchor",
    eventType: "CLAIM_RENEWED",
    observedAt: "2026-12-24T09:50:44.747Z",
    actor: "ORCHESTRATOR",
    entity: id,
    sourceSha: base,
    payloadVersion: 1,
    payload: {
      currentBaseSha: base,
      currentBranch: branch,
      authorityScopeChanged: false,
    },
  };
  put(ledger, event);
  const prepare = (file = paths[1]) =>
    validatePreparePaths(root, base, [registry, ledger, path, file]);
  assert.throws(() => prepare(), /HOOK_REANCHOR_COMMIT_REQUIRED/);
  put(ledger, { ...event, actor: "WORKER" });
  commit();
  assert.throws(() => prepare(), /REANCHOR_EVENT_ACTOR_INVALID/);
  git("reset", "--soft", base);
  put(ledger, event);
  commit();
  put(paths[1], "dirty");
  assert.equal(prepare().authority, "WORKER");
  assert.throws(() => prepare("outside.txt"), /CLAIM_PATH_VIOLATION/);
  claim.owner = "self";
  save();
  assert.throws(() => prepare(), /HOOK_REANCHOR_DIRTY/);
  git("reset", "--soft", base);
  git("add", registry);
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "self",
  );
  assert.throws(() => prepare(), /REANCHOR_ONLY_TARGET_BASE_MAY_CHANGE/);
});

test("protected pre-PR inspection binds both phases without granting writes", (t) =>
  inspectFixture(t, false));
test("protected ownership remains diagnostic in both phases", (t) =>
  inspectFixture(t, true));
async function inspectFixture(t, meta) {
  const root = mkdtempSync(resolve(tmpdir(), "prepr-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const put = (p, data) => {
    mkdirSync(dirname(resolve(root, p)), { recursive: true });
    writeFileSync(resolve(root, p), data);
  };
  const read = (p) => readFileSync(resolve(here, "../..", p));
  const path = ".morro/changesets/MD-WAVE-A-PAN-HARNESS-20261015.json";
  const m = JSON.parse(read(path));
  for (const p of [
    ".morro/ownership.json",
    ".morro/risk-policy.json",
    ".morro/integration-policy.json",
  ])
    put(p, read(p));
  put(
    ".github/morro-control/claims.json",
    JSON.stringify({
      registryAuthority: "ORCHESTRATOR",
      schemaVersion: 1,
      claims: {},
    }),
  );
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", m.branch);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "test@example.invalid");
  const file = meta
    ? "apps/admin-crm/public/fixture.js"
    : "packages/auth/src/unit.ts";
  const extra = meta
    ? [".morro/ownership.json", "tooling/fabric/ownership-path.test.mjs"]
    : [];
  if (meta) put(file, "");
  for (const f of extra)
    put(
      f,
      read(f)
        .toString()
        .replace(/^ +"apps\/admin-crm\/public\/lead-detail\.js",\n/m, ""),
    );
  m.baseSha = commit();
  for (const f of extra)
    put(
      f,
      readFileSync(resolve(root, f), "utf8").replace(
        /^( +)"apps\/admin-crm\/public\/referrals.js",$/m,
        '$&\n$1"' + file + '",',
      ),
    );
  m.owns.paths = [path, file, ...extra];
  m.owns.contracts = ["platform-authz"];
  put(file, "export {};\n");
  const { identifyManifest } =
    await import("../../tooling/ci/protected-deep.mjs");
  for (const phase of ["IMPLEMENTING", "LOCAL_PROVEN"]) {
    m.state = phase;
    const bytes = Buffer.from(JSON.stringify(m, null, 2));
    put(path, bytes);
    const { manifestDigest, manifestBytesSha256 } = identifyManifest(bytes);
    git("add", ".");
    const p = {
      mainSha: m.baseSha,
      treeSha: git("write-tree"),
      manifestPath: path,
      branch: m.branch,
      files: m.owns.paths,
      manifestDigest,
      manifestBytesSha256,
    };
    if (phase === "IMPLEMENTING") {
      const patch = execFileSync("git", [
        "-C",
        root,
        "diff",
        "--cached",
        "--binary",
      ]);
      const prepare = (delta) =>
        preparePrivateData(
          root,
          {
            ...p,
            repository: "luizidebook-tdp/touristic-digital-platform",
            ...delta,
          },
          patch,
        );
      assert.equal((await prepare({})).admitted, false);
      await assert.rejects(prepare({ treeSha: m.baseSha }), /DATA_TREE/);
      await assert.rejects(prepare({ repository: "fork" }), /DATA_ORIGIN/);
      await assert.rejects(prepare({ files: [path] }), /SCRATCH_SCOPE/);
      assert.equal(git("rev-parse", "HEAD"), m.baseSha);
    }
    p.headSha = commit();
    const inspect = (delta = {}) =>
      inspectProtectedPrePr(root, { ...p, ...delta }, phase);
    const result = await inspect();
    assert.equal(result.admitted, false);
    assert.equal(result.authority, "HOLD");
    await assert.rejects(inspect({ files: [path] }), /SCRATCH_SCOPE/);
    await assert.rejects(
      inspect({ manifestBytesSha256: manifestDigest }),
      /SCRATCH_DIGEST/,
    );
    await assert.rejects(inspect({ treeSha: p.headSha }), /SCRATCH_IDENTITY/);
    await assert.rejects(
      inspectProtectedPrePr(root, p, "REMOTE_PROVEN"),
      /SCRATCH_PHASE/,
    );
  }
}
