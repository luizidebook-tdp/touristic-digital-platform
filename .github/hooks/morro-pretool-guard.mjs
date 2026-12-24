import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  realpathSync,
  readdirSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ordinaryPrScope,
  hasCanonicalBranchClaim,
  assertGitNativeClaimCompatibility,
} from "../../tooling/fabric/ordinary-pr-policy.mjs";
import { tmpdir } from "node:os";
import {
  buildClaimReanchorProof,
  validateClaimContext,
} from "../../tooling/fabric/claim-guard.mjs";

const WRITE_TOOLS = new Set([
  "create",
  "edit",
  "str_replace_editor",
  "apply_patch",
]);

const PATH_KEY = /(?:^|_)(?:file|filename|path|target)(?:_?path)?$/iu;
const PATCH_KEY = /(?:patch|diff|input)$/iu;
const SHA_PATTERN = /^[0-9a-f]{40}$/u;

function git(root, args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
  }).trim();
}

function isGitAncestor(root, ancestor, descendant) {
  try {
    execFileSync(
      "git",
      ["-C", root, "merge-base", "--is-ancestor", ancestor, descendant],
      { stdio: "ignore" },
    );
    return true;
  } catch {
    return false;
  }
}

export function extractPatchPaths(text) {
  if (typeof text !== "string") return [];

  const paths = new Set();
  const patterns = [
    /^\*\*\* (?:(?:Add|Update|Delete) File|Move to):[ \t]+(.+?)\s*$/gmu,
    /^rename (?:from|to) (.+)$/gmu,
    /^\+\+\+\s+b\/(.+?)\s*$/gmu,
    /^---\s+a\/(.+?)\s*$/gmu,
  ];

  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      assert.ok(!match[1].startsWith('"'), "HOOK_QUOTED_PATH_UNSUPPORTED");
      paths.add(match[1]);
    }
  }

  return [...paths];
}

export function extractToolPaths(toolArgs) {
  const paths = new Set();

  function visit(value, key = "") {
    if (typeof value === "string") {
      if (PATH_KEY.test(key)) paths.add(value);
      if (PATCH_KEY.test(key)) {
        for (const path of extractPatchPaths(value)) paths.add(path);
      }
      return;
    }

    if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
      return;
    }

    if (value && typeof value === "object") {
      for (const [childKey, childValue] of Object.entries(value)) {
        visit(childValue, childKey);
      }
    }
  }

  visit(toolArgs);
  return [...paths];
}

function assertRealPathContained(root, absolutePath) {
  const rootReal = realpathSync(root);
  const lexicalRelative = relative(rootReal, absolutePath);
  const segments = lexicalRelative.split(sep).filter(Boolean);
  let cursor = rootReal;

  for (const segment of segments) {
    cursor = resolve(cursor, segment);
    try {
      const stat = lstatSync(cursor);
      assert.equal(
        stat.isSymbolicLink(),
        false,
        "HOOK_PATH_SYMLINK_COMPONENT_FORBIDDEN",
      );
    } catch (cause) {
      if (cause && typeof cause === "object" && cause.code === "ENOENT") break;
      throw cause;
    }
  }

  let existing = absolutePath;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    assert.notEqual(
      parent,
      existing,
      "HOOK_PATH_EXISTING_ANCESTOR_UNAVAILABLE",
    );
    existing = parent;
  }

  const existingReal = realpathSync(existing);
  const existingRelative = relative(rootReal, existingReal);
  assert.ok(
    existingRelative === "" ||
      (existingRelative !== ".." &&
        !existingRelative.startsWith(`..${sep}`) &&
        !isAbsolute(existingRelative)),
    "HOOK_PATH_OUTSIDE_REPOSITORY",
  );

  if (existsSync(absolutePath)) {
    const targetReal = realpathSync(absolutePath);
    const targetRelative = relative(rootReal, targetReal);
    assert.ok(
      targetRelative === "" ||
        (targetRelative !== ".." &&
          !targetRelative.startsWith(`..${sep}`) &&
          !isAbsolute(targetRelative)),
      "HOOK_PATH_OUTSIDE_REPOSITORY",
    );
  }
}

export function normalizeRepoPath(root, cwd, rawPath) {
  assert.equal(typeof rawPath, "string", "HOOK_PATH_INVALID");
  assert.ok(rawPath.trim(), "HOOK_PATH_EMPTY");

  const cleaned = rawPath.startsWith("file://")
    ? new URL(rawPath).pathname
    : rawPath;
  const absolutePath = isAbsolute(cleaned)
    ? resolve(cleaned)
    : resolve(cwd || root, cleaned);
  const repoRelative = relative(root, absolutePath);

  assert.ok(
    repoRelative &&
      repoRelative !== ".." &&
      !repoRelative.startsWith(`..${sep}`) &&
      !isAbsolute(repoRelative),
    "HOOK_PATH_OUTSIDE_REPOSITORY",
  );
  assertRealPathContained(root, absolutePath);

  return repoRelative.split(sep).join("/");
}

function commandFromArgs(toolArgs) {
  if (!toolArgs || typeof toolArgs !== "object") return "";
  for (const key of ["command", "cmd", "script"]) {
    if (typeof toolArgs[key] === "string") return toolArgs[key];
  }
  return "";
}

function tokenizeShellSegment(segment) {
  return [
    ...segment.matchAll(/"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|([^\s]+)/gu),
  ].map((match) => match[1] ?? match[2] ?? match[3]);
}

const GIT_GLOBAL_OPTIONS_WITH_VALUE = new Set([
  "-c",
  "-C",
  "--exec-path",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);

export function parseGitInvocations(command) {
  if (typeof command !== "string") return [];

  const invocations = [];
  for (const segment of command.split(/(?:&&|\|\||[;\n])/u)) {
    const tokens = tokenizeShellSegment(segment);
    const gitIndex = tokens.findIndex(
      (token) => token === "git" || token.endsWith("/git"),
    );
    if (gitIndex < 0) continue;

    let index = gitIndex + 1;
    while (index < tokens.length && tokens[index].startsWith("-")) {
      const token = tokens[index];
      const equals = token.indexOf("=");
      const option = equals >= 0 ? token.slice(0, equals) : token;
      if (GIT_GLOBAL_OPTIONS_WITH_VALUE.has(option) && equals < 0) {
        index += 2;
      } else {
        index += 1;
      }
    }

    if (index < tokens.length) {
      invocations.push({
        subcommand: tokens[index],
        args: tokens.slice(index + 1),
      });
    }
  }

  return invocations;
}

function targetsMain(args) {
  return args.some(
    (arg) =>
      arg === "main" ||
      arg === "refs/heads/main" ||
      /(?:^|:)refs\/heads\/main(?:$|:)/u.test(arg) ||
      /(?:^|:)main(?:$|:)/u.test(arg),
  );
}

function hasUnsupportedShellComposition(command) {
  return (
    /(^|[^|])\|(?!\|)/u.test(command) ||
    /(^|[^&])&(?!&)/u.test(command) ||
    /\$\(/u.test(command) ||
    /`/u.test(command) ||
    /[<>]\(/u.test(command) ||
    /(^|[\s;])\(\s*git\b/iu.test(command)
  );
}

export function classifyBashCommand(command, branch) {
  if (typeof command !== "string" || !command.trim()) {
    return "BASH_COMMAND_MISSING";
  }

  if (hasUnsupportedShellComposition(command)) {
    return "UNSUPPORTED_SHELL_COMPOSITION_FORBIDDEN";
  }

  const gitInvocations = parseGitInvocations(command);
  for (const invocation of gitInvocations) {
    if (invocation.subcommand === "push") {
      if (
        invocation.args.some(
          (arg) =>
            arg === "-f" ||
            arg === "--force" ||
            arg === "--force-with-lease" ||
            arg.startsWith("--force-with-lease="),
        )
      ) {
        return "FORCE_PUSH_FORBIDDEN";
      }

      if (branch === "main" || targetsMain(invocation.args)) {
        return "DIRECT_MAIN_PUSH_FORBIDDEN";
      }
    }

    if (invocation.subcommand === "merge") {
      return "INTEGRATOR_AUTHORITY_REQUIRED";
    }

    if (
      (invocation.subcommand === "reset" &&
        invocation.args.includes("--hard")) ||
      (invocation.subcommand === "clean" &&
        invocation.args.some(
          (arg) => arg === "--force" || /^-[^-]*f/u.test(arg),
        )) ||
      (invocation.subcommand === "checkout" &&
        invocation.args.join(" ") === "-- .") ||
      invocation.subcommand === "apply"
    ) {
      return "DESTRUCTIVE_GIT_COMMAND_FORBIDDEN";
    }
  }

  if (/\bgh\s+pr\s+merge\b/iu.test(command)) {
    return "MERGE_AUTHORITY_REQUIRED";
  }

  if (
    /\b(?:node|python3?|ruby|perl|php|bash|sh|zsh)\b[^\n]*(?:\s(?:-e|-E|-p|-c|-r)\b|\s--(?:eval|print)(?:=|\s))/iu.test(
      command,
    )
  ) {
    return "INLINE_INTERPRETER_FORBIDDEN";
  }

  if (
    /(?:^|[;&|]\s*)(?:rm|mv|cp|touch|mkdir|rmdir)\b/iu.test(command) ||
    /\bsed\s+-i\b/iu.test(command) ||
    /\bperl\s+-p?i\b/iu.test(command) ||
    /(?:^|[;&|]\s*)patch\b/iu.test(command) ||
    /(?:^|[^>])>>?\s*[^&]/u.test(command) ||
    /\btee\s+(?:-[A-Za-z]+\s+)*[^|;&]+/iu.test(command)
  ) {
    return "SHELL_WRITE_REQUIRES_STRUCTURED_EDIT_TOOL";
  }

  if (
    /\b(?:drop\s+(?:database|table)|truncate\s+table)\b/iu.test(command) ||
    /\b(?:prisma|drizzle|knex)\b[^\n]*\bmigrate\b[^\n]*\bdeploy\b/iu.test(
      command,
    )
  ) {
    return "DESTRUCTIVE_DATABASE_ACTION_REQUIRES_OWNER_APPROVAL";
  }

  if (
    /api\.render\.com[^\n]*\/deploy/iu.test(command) ||
    /\b(?:production|prod)\b[^\n]*\bdeploy\b/iu.test(command)
  ) {
    return "PRODUCTION_DEPLOY_REQUIRES_RELEASE_AUTHORITY";
  }

  return null;
}

function loadManifestForBranch(root, branch) {
  const directory = resolve(root, ".morro/changesets");
  const matches = [];

  for (const name of readdirSync(directory)) {
    if (!name.endsWith(".json") || name === "schema.example.json") continue;
    const manifest = JSON.parse(readFileSync(resolve(directory, name), "utf8"));
    if (manifest.branch === branch) matches.push(manifest);
  }

  assert.equal(matches.length, 1, "ACTIVE_CHANGESET_RESOLUTION_FAILED");
  return matches[0];
}

export function chooseVerifiedMain(remoteSha, localRepresentations) {
  assert.match(remoteSha ?? "", SHA_PATTERN, "CURRENT_MAIN_REMOTE_INVALID");
  const matching = localRepresentations.filter(
    (entry) => entry?.sha === remoteSha,
  );
  assert.ok(matching.length > 0, "CURRENT_MAIN_LOCAL_STALE");
  return remoteSha;
}

function resolveCurrentBaseSha(root) {
  const remoteLine = git(root, [
    "ls-remote",
    "--exit-code",
    "origin",
    "refs/heads/main",
  ]);
  const remoteSha = remoteLine.split(/\s+/u)[0];
  const localRepresentations = [];
  for (const ref of ["refs/heads/main", "refs/remotes/origin/main"]) {
    try {
      localRepresentations.push({ ref, sha: git(root, ["rev-parse", ref]) });
    } catch {
      // A local representation may be absent, but one must match live remote.
    }
  }
  return chooseVerifiedMain(remoteSha, localRepresentations);
}

function changedWorktreeFiles(root) {
  const paths = new Set();
  for (const args of [
    ["diff", "--no-renames", "--name-only", "HEAD"],
    ["diff", "--cached", "--no-renames", "--name-only"],
    ["ls-files", "--others", "--exclude-standard"],
  ]) {
    const raw = git(root, args);
    if (!raw) continue;
    for (const path of raw.split("\n").filter(Boolean)) paths.add(path);
  }
  return [...paths];
}

function runAdmission(root) {
  execFileSync(
    process.execPath,
    [resolve(root, "tooling/ci/local-fast-gate.mjs"), "--admission"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

export function authorityForManifestState(state) {
  if (
    state === "COMPOSITION_PROVEN" ||
    state === "POLICY_SATISFIED" ||
    state === "MERGE_READY"
  ) {
    return "INTEGRATOR";
  }
  return "WORKER";
}

// Technical inspection only. Never used to issue a write or push decision.
export function inspectProtectedPrePr(root, expected, phase) {
  return inspectTree(root, expected, phase);
}
export function preparePrivateData(root, expected, patch) {
  assert.ok(Buffer.isBuffer(patch) && patch.length, "DATA_PATCH");
  return inspectTree(root, expected, "IMPLEMENTING", patch);
}
async function inspectTree(root, expected, phase, patch) {
  const { identifyManifest } =
    await import("../../tooling/ci/protected-deep.mjs");
  const { inspectProtectedInventory } =
    await import("../../tooling/mdctl/merge-gate.mjs");
  const { inspectProtectedScope, inspectOwnershipAddition } =
    await import("../../tooling/fabric/ordinary-pr-policy.mjs");
  const {
    mainSha: baseSha,
    headSha: commit,
    treeSha,
    branch,
    manifestPath: path,
    files,
  } = expected;
  const headSha = patch ? treeSha : commit;
  assert.ok(["IMPLEMENTING", "LOCAL_PROVEN"].includes(phase), "SCRATCH_PHASE");
  for (const sha of [baseSha, headSha, treeSha]) assert.match(sha, SHA_PATTERN);
  assert.match(path, /^\.morro\/changesets\/MD-[A-Z0-9-]+\.json$/u);
  assert.ok(
    realpathSync(root) === root &&
      !(lstatSync(root).mode & 0o077) &&
      lstatSync(resolve(root, ".git")).isDirectory(),
    "SCRATCH_PRIVATE_CLONE",
  );
  const read = (...args) => git(root, args);
  const identityError = patch ? "DATA_ORIGIN" : "SCRATCH_IDENTITY";
  assert.equal(read("rev-parse", "--show-toplevel"), root, identityError);
  assert.equal(read("branch", "--show-current"), branch, identityError);
  const expectedHead = patch ? baseSha : headSha;
  assert.equal(read("rev-parse", "HEAD"), expectedHead, identityError);
  if (patch) {
    const { GENERATION_REPOSITORY } =
      await import("../../tooling/mdctl/task-generation.mjs");
    assert.equal(expected.repository, GENERATION_REPOSITORY, identityError);
    assert.equal(read("remote"), "", identityError);
    const tmp = mkdtempSync(resolve(tmpdir(), "private-index-"));
    try {
      const run = (...args) =>
        execFileSync("/usr/bin/git", args, {
          cwd: root,
          input: args[0] === "apply" ? patch : undefined,
          env: {
            PATH: "/usr/bin:/bin",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_INDEX_FILE: resolve(tmp, "index"),
          },
        });
      run("read-tree", baseSha);
      run("apply", "--cached", "-");
      assert.equal(run("write-tree").toString().trim(), treeSha, "DATA_TREE");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  } else
    assert.deepEqual(
      [
        read("rev-parse", "HEAD^{tree}"),
        read("merge-base", baseSha, headSha),
        read("status", "--porcelain", "--untracked-files=all"),
      ],
      [treeSha, baseSha, ""],
      "SCRATCH_IDENTITY",
    );

  const entry = (ref, file) => read("ls-tree", ref, "--", file);
  assert.equal(entry(baseSha, path), "", "SCRATCH_MANIFEST_EXISTS");
  const changes = (...args) =>
    read("diff", "--no-renames", ...args, baseSha, headSha);
  const diff = changes("--name-only", "-z").split("\0");
  assert.equal(diff.pop(), "");
  assert.deepEqual(diff, [...files].sort(), "SCRATCH_SCOPE");
  assert.ok(
    diff.every((f) => /^[A-Za-z0-9._/-]+$/u.test(f)),
    "SCRATCH_PATH",
  );
  const policy = (p) => JSON.parse(read("show", baseSha + ":" + p));
  const limits = policy(".morro/integration-policy.json").changeLimits;
  const lines = changes("--numstat")
    .split("\n")
    .reduce((sum, row) => {
      const [a, d] = row.split("\t");
      return sum + Number(a) + Number(d);
    }, 0);
  assert.ok(
    files.length <= limits.hardFiles && lines <= limits.hardLines,
    "SCRATCH_LIMIT",
  );
  const risk = policy(".morro/risk-policy.json"),
    ownership = policy(".morro/ownership.json");
  const bytes = execFileSync("git", ["-C", root, "show", headSha + ":" + path]);
  const { manifest, manifestDigest, manifestBytesSha256 } =
    identifyManifest(bytes);
  assert.deepEqual(
    [
      ".morro/changesets/" + manifest.id + ".json",
      manifestDigest,
      manifestBytesSha256,
    ],
    [path, expected.manifestDigest, expected.manifestBytesSha256],
    "SCRATCH_DIGEST",
  );
  const inventory = inspectProtectedInventory({
    trustedDir: root,
    candidateDir: root,
    baseSha,
    headSha,
    manifest,
    files: diff,
    path,
    branch,
    inspectOwnershipAddition,
    inspectProtectedScope,
    phase,
  });
  assert.equal(inventory.admitted, false, "SCRATCH_SCOPE");
  for (const f of diff) {
    assert.equal(normalizeRepoPath(root, root, f), f);
    assert.match(entry(headSha, f), /^100644 blob /u, "SCRATCH_REGULAR");
    if (!patch)
      assert.equal(
        read("hash-object", "--no-filters", "--", f),
        read("rev-parse", headSha + ":" + f),
        "SCRATCH_BYTES",
      );
  }
  assert.ok(
    !Object.keys(policy(".github/morro-control/claims.json").claims).length,
    "SCRATCH_CLAIM",
  );
  assertGitNativeClaimCompatibility(
    root,
    baseSha,
    branch,
    diff,
    risk,
    ownership,
  );
  return { manifest, admitted: false, authority: "HOLD" };
}

function validatePathsAgainstActiveClaim({
  root,
  branch,
  changedFiles,
  authority,
  prepareBaseSha,
}) {
  const currentBaseSha = prepareBaseSha ?? resolveCurrentBaseSha(root);
  const branchHeadSha = git(root, ["rev-parse", "HEAD"]);
  assert.ok(
    isGitAncestor(root, currentBaseSha, branchHeadSha),
    "HOOK_BASE_NOT_ANCESTOR",
  );
  const baseJson = (path) =>
    JSON.parse(git(root, ["show", `${currentBaseSha}:${path}`]));
  if (
    !hasCanonicalBranchClaim(root, currentBaseSha, branch) &&
    ordinaryPrScope(
      changedFiles,
      baseJson(".morro/risk-policy.json"),
      baseJson(".morro/ownership.json"),
      { editing: true },
    )
  ) {
    assertGitNativeClaimCompatibility(
      root,
      currentBaseSha,
      branch,
      changedFiles,
      baseJson(".morro/risk-policy.json"),
      baseJson(".morro/ownership.json"),
    );
    return { mode: "NATIVE_PR", currentBaseSha, branchHeadSha };
  }
  const manifest = loadManifestForBranch(root, branch);
  const registryPath = ".github/morro-control/claims.json";
  let registry = prepareBaseSha
    ? baseJson(registryPath)
    : JSON.parse(readFileSync(resolve(root, registryPath), "utf8"));
  if (
    prepareBaseSha &&
    registry.claims?.[manifest.id]?.baseSha !== manifest.baseSha
  ) {
    assert.match(manifest.id, /^MD-[A-Z0-9-]+$/u, "CHANGESET_ID_INVALID");
    const manifestPath = `.morro/changesets/${manifest.id}.json`;
    const admin = [
      registryPath,
      ".github/morro-control/events.ndjson",
      manifestPath,
    ];
    const anchor = git(root, [
      "rev-list",
      "--first-parent",
      "--reverse",
      `${currentBaseSha}..${branchHeadSha}`,
    ]).split("\n")[0];
    assert.match(anchor, SHA_PATTERN, "HOOK_REANCHOR_COMMIT_REQUIRED");
    assert.equal(
      git(root, ["show", "-s", "--format=%P", anchor]),
      currentBaseSha,
      "HOOK_REANCHOR_PARENT",
    );
    assert.deepEqual(
      git(root, [
        "diff",
        "--name-only",
        "--no-renames",
        currentBaseSha,
        anchor,
      ]).split("\n"),
      admin,
      "HOOK_REANCHOR_PATHS",
    );
    for (const path of admin) {
      const file = resolve(root, path);
      assert.ok(lstatSync(file).isFile(), "HOOK_REANCHOR_FILE");
      assert.equal(
        git(root, ["hash-object", "--no-filters", path]),
        git(root, ["rev-parse", `${anchor}:${path}`]),
        "HOOK_REANCHOR_DIRTY",
      );
    }
    for (const args of [
      ["--cached", anchor],
      [anchor, branchHeadSha],
      [anchor],
    ])
      git(root, ["diff", "--exit-code", "--quiet", ...args, "--", ...admin]);
    // Only the committed administrative transition can use the orchestrator proof.
    const clean = mkdtempSync(resolve(tmpdir(), "hook-anchor-"));
    try {
      git(root, [
        "clone",
        "-q",
        "--shared",
        "--no-checkout",
        "--",
        root,
        clean,
      ]);
      git(clean, ["checkout", "-q", "--detach", anchor]);
      const reanchorProof = buildClaimReanchorProof(clean, {
        baseSha: currentBaseSha,
        headSha: anchor,
        manifestPath,
      });
      registry = JSON.parse(git(clean, ["show", `${anchor}:${registryPath}`]));
      validateClaimContext({
        registry,
        manifest,
        branch,
        currentBaseSha,
        branchHeadSha: anchor,
        changedFiles: admin,
        authority: "ORCHESTRATOR",
        reanchorProof,
        isAncestor: (a, b) => isGitAncestor(clean, a, b),
      });
    } finally {
      rmSync(clean, { recursive: true, force: true });
    }
    changedFiles = changedFiles.filter(
      (path) => !admin.slice(0, 2).includes(path),
    );
  }
  const effectiveAuthority =
    authority ?? authorityForManifestState(manifest.state);

  return validateClaimContext({
    registry,
    manifest,
    branch,
    currentBaseSha,
    branchHeadSha,
    changedFiles,
    authority: effectiveAuthority,
    isAncestor: (ancestor, descendant) =>
      isGitAncestor(root, ancestor, descendant),
  });
}

// --prepare has a dirty tree. Use the live base already resolved by the gate.
export function validatePreparePaths(root, prepareBaseSha, files) {
  assert.match(prepareBaseSha, SHA_PATTERN, "HOOK_PREPARE_BASE_INVALID");
  const branch = git(root, ["branch", "--show-current"]);
  assert.ok(branch && branch !== "main", "FAST_GATE_BRANCH_INVALID");
  for (const path of files) {
    assert.equal(
      normalizeRepoPath(root, root, path),
      path,
      "HOOK_PREPARE_PATH",
    );
    if (existsSync(resolve(root, path)))
      assert.ok(
        lstatSync(resolve(root, path)).isFile(),
        "HOOK_PREPARE_NOT_FILE",
      );
  }
  return validatePathsAgainstActiveClaim({
    root,
    branch,
    changedFiles: files,
    prepareBaseSha,
  });
}

export function evaluatePreToolUse(payload, runtime = {}) {
  assert.ok(payload && typeof payload === "object", "HOOK_PAYLOAD_INVALID");
  const toolName = payload.toolName;
  assert.equal(typeof toolName, "string", "HOOK_TOOL_NAME_INVALID");

  const root =
    runtime.root ?? git(payload.cwd || ".", ["rev-parse", "--show-toplevel"]);
  const branch = runtime.branch ?? git(root, ["branch", "--show-current"]);
  assert.ok(branch, "HOOK_BRANCH_UNAVAILABLE");

  const validate =
    runtime.validatePaths ??
    ((changedFiles) =>
      validatePathsAgainstActiveClaim({
        root,
        branch,
        changedFiles,
      }));

  if (WRITE_TOOLS.has(toolName)) {
    if (branch === "main") {
      return {
        permissionDecision: "deny",
        permissionDecisionReason: "DIRECT_MAIN_WRITE_FORBIDDEN",
      };
    }

    const rawPaths = extractToolPaths(payload.toolArgs);
    if (rawPaths.length === 0) {
      return {
        permissionDecision: "deny",
        permissionDecisionReason: "WRITE_TARGET_PATH_UNRESOLVED",
      };
    }

    const changedFiles = [
      ...new Set(
        rawPaths.map((path) =>
          normalizeRepoPath(root, payload.cwd || root, path),
        ),
      ),
    ];
    validate(changedFiles);

    return { permissionDecision: "allow" };
  }

  if (toolName === "bash") {
    const command = commandFromArgs(payload.toolArgs);
    const denied = classifyBashCommand(command, branch);
    if (denied) {
      return {
        permissionDecision: "deny",
        permissionDecisionReason: denied,
      };
    }

    const invocations = parseGitInvocations(command);
    if (invocations.some(({ subcommand }) => subcommand === "commit")) {
      validate(runtime.changedFiles ?? changedWorktreeFiles(root));
    }
    if (invocations.some(({ subcommand }) => subcommand === "push")) {
      try {
        (runtime.runAdmission ?? (() => runAdmission(root)))();
      } catch {
        return {
          permissionDecision: "deny",
          permissionDecisionReason: "PRE_PUSH_ADMISSION_FAILED",
        };
      }
    }

    return { permissionDecision: "allow" };
  }

  return { permissionDecision: "allow" };
}

function diagnosticCode(cause) {
  const message =
    cause &&
    typeof cause === "object" &&
    "message" in cause &&
    typeof cause.message === "string"
      ? cause.message
      : "";

  return (
    message.match(/[A-Z][A-Z0-9_:.-]{2,160}/u)?.[0] ??
    "UNEXPECTED_PRETOOL_GUARD_ERROR"
  );
}

const invokedDirectly =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  try {
    const payload = JSON.parse(readFileSync(0, "utf8"));
    process.stdout.write(JSON.stringify(evaluatePreToolUse(payload)));
  } catch (cause) {
    process.stdout.write(
      JSON.stringify({
        permissionDecision: "deny",
        permissionDecisionReason: diagnosticCode(cause),
      }),
    );
  }
}
