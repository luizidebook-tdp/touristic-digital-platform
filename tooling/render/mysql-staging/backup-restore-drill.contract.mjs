import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("./backup-restore-drill.sh", import.meta.url),
);

function run(extraEnvironment = {}) {
  return spawnSync("sh", [script], {
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      DRILL_ENVIRONMENT: "staging",
      DRILL_CONFIRM: "BACKUP_RESTORE_STAGING_ONLY",
      DRILL_DRY_RUN: "true",
      RENDER_SERVICE_NAME: "morro-digital-v2-staging-mysql",
      DRILL_SOURCE_QUIESCED_CONFIRMED: "true",
      AUTH_DATABASE_NAME: "morro_auth_staging",
      ORDERING_DATABASE_NAME: "morro_ordering_staging",
      FINANCIAL_DATABASE_NAME: "morro_financial_staging",
      AFFILIATES_DATABASE_NAME: "morro_affiliates_staging",
      BUSINESS_DATABASE_NAME: "morro_business_staging",
      CONTENT_DATABASE_NAME: "morro_content_staging",
      COMMERCE_DATABASE_NAME: "morro_commerce_staging",
      DESTINATIONS_DATABASE_NAME: "morro_destinations_staging",
      TICKETING_DATABASE_NAME: "morro_ticketing_staging",
      CRM_DATABASE_NAME: "",
      DRILL_KEEP_BACKUP: "false",
      DRILL_KEEP_RESTORE: "false",
      NOTIFICATIONS_DATABASE_NAME: "morro_notifications_staging",
      DRILL_SOURCE_DATABASE: "morro_ordering_staging",
      DRILL_RESTORE_DATABASE: "morro_ordering_staging_restore_drill_ci",
      DRILL_MYSQL_PASSWORD: "ci-not-a-secret-value",
      DRILL_MYSQL_TRANSPORT: "tcp",
      DRILL_MYSQL_SOCKET: "",
      DRILL_EXPECTED_SERVER_UUID: "",
      DRILL_MYSQL_HOST: "",
      DRILL_MYSQL_PORT: "",
      DRILL_MYSQL_USER: "",
      ...extraEnvironment,
    },
  });
}

const syntax = spawnSync("sh", ["-n", script], { encoding: "utf8" });
assert.equal(syntax.status, 0, syntax.stderr);

const planned = run();
assert.equal(planned.status, 0, planned.stderr);
assert.match(planned.stdout, /"contract":"MYSQL-BACKUP-RESTORE-DRILL"/u);
assert.match(planned.stdout, /"status":"planned"/u);
assert.doesNotMatch(planned.stdout, /ci-not-a-secret-value/u);
assert.doesNotMatch(planned.stderr, /ci-not-a-secret-value/u);
assert.match(planned.stdout, /"sourceQuiescedConfirmed":true/u);
assert.match(planned.stdout, /"keepBackup":false/u);

const missingService = run({
  RENDER_SERVICE_NAME: "",
});
assert.notEqual(missingService.status, 0);
assert.match(missingService.stderr, /DRILL_SERVICE_DENIED/u);

const notQuiesced = run({
  DRILL_SOURCE_QUIESCED_CONFIRMED: "false",
});
assert.notEqual(notQuiesced.status, 0);
assert.match(
  notQuiesced.stderr,
  /DRILL_SOURCE_QUIESCED_CONFIRMATION_REQUIRED/u,
);

const productionService = run({
  RENDER_SERVICE_NAME: "morro-digital-v2",
});
assert.notEqual(productionService.status, 0);
assert.match(productionService.stderr, /DRILL_SERVICE_DENIED/u);

const unknownSource = run({
  DRILL_SOURCE_DATABASE: "unknown_database",
  DRILL_RESTORE_DATABASE: "unknown_database_restore_drill_ci",
});
assert.notEqual(unknownSource.status, 0);
assert.match(unknownSource.stderr, /DRILL_SOURCE_DATABASE_DENIED/u);

const unsafeRestore = run({
  DRILL_RESTORE_DATABASE: "morro_ordering_staging_copy",
});
assert.notEqual(unsafeRestore.status, 0);
assert.match(unsafeRestore.stderr, /DRILL_RESTORE_DATABASE_NAME_DENIED/u);

const mysqlDataVolumeBackup = run({
  DRILL_BACKUP_DIRECTORY: "/var/lib/mysql/drill",
});
assert.notEqual(mysqlDataVolumeBackup.status, 0);
assert.match(
  mysqlDataVolumeBackup.stderr,
  /DRILL_BACKUP_TARGET_MUST_NOT_BE_MYSQL_DATA_VOLUME/u,
);

console.log(
  "Staging MySQL backup/restore drill contract valid: staging-only, explicit confirmation, isolated restore schema, no secret output.",
);

const stagingDatabases = [
  "morro_auth_staging",
  "morro_ordering_staging",
  "morro_financial_staging",
  "morro_affiliates_staging",
  "morro_business_staging",
  "morro_content_staging",
  "morro_commerce_staging",
  "morro_destinations_staging",
  "morro_notifications_staging",
  "morro_ticketing_staging",
  "morro_crm_staging",
];

for (const source of stagingDatabases) {
  test(`dry-run covers ${source}`, () => {
    const result = run({
      DRILL_SOURCE_DATABASE: source,
      DRILL_RESTORE_DATABASE: `${source}_restore_drill_ci`,
    });
    assert.equal(result.status, 0, result.stderr);
    const plannedRecord = JSON.parse(result.stdout);
    assert.equal(plannedRecord.status, "planned");
    assert.equal(plannedRecord.sourceDatabase, source);
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /ci-not-a-secret-value/u,
    );
  });
}

test("CRM cannot be redirected through an arbitrary environment identity", () => {
  const result = run({
    CRM_DATABASE_NAME: "arbitrary_crm_database",
    DRILL_SOURCE_DATABASE: "arbitrary_crm_database",
    DRILL_RESTORE_DATABASE: "arbitrary_crm_database_restore_drill_ci",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DRILL_SOURCE_DATABASE_DENIED/u);
});

for (const domain of ["COMMERCE", "TICKETING"]) {
  test(`${domain} requires its injected database identity`, () => {
    const source = `morro_${domain.toLowerCase()}_staging`;
    const result = run({
      [`${domain}_DATABASE_NAME`]: "",
      DRILL_SOURCE_DATABASE: source,
      DRILL_RESTORE_DATABASE: `${source}_restore_drill_ci`,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DRILL_SOURCE_DATABASE_DENIED/u);
  });
}

for (const [name, environment, code] of [
  [
    "production environment",
    { DRILL_ENVIRONMENT: "production" },
    "DRILL_ENVIRONMENT_DENIED",
  ],
  [
    "missing confirmation",
    { DRILL_CONFIRM: "" },
    "DRILL_CONFIRMATION_REQUIRED",
  ],
  [
    "same restore schema",
    { DRILL_RESTORE_DATABASE: "morro_ordering_staging" },
    "DRILL_RESTORE_DATABASE_MUST_DIFFER",
  ],
  [
    "invalid identifier",
    { DRILL_SOURCE_DATABASE: "unsafe-source" },
    "DRILL_IDENTIFIER_INVALID",
  ],
  [
    "CRM in another service",
    {
      RENDER_SERVICE_NAME: "morro-digital-v2",
      DRILL_SOURCE_DATABASE: "morro_crm_staging",
      DRILL_RESTORE_DATABASE: "morro_crm_staging_restore_drill_ci",
    },
    "DRILL_SERVICE_DENIED",
  ],
]) {
  test(`preserves guard: ${name}`, () => {
    const result = run(environment);
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(code), result.stderr);
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /ci-not-a-secret-value/u,
    );
  });
}

for (const keepBackup of ["false", "true"]) {
  test(`failed dump removes partial backup with keepBackup=${keepBackup}`, () => {
    const fixture = mkdtempSync(join(tmpdir(), "morro-drill-failure-"));
    try {
      const bin = join(fixture, "bin");
      const backup = join(fixture, "backup");
      const calls = join(fixture, "calls.log");
      mkdirSync(bin);
      const mysql = join(bin, "mysql");
      writeFileSync(
        mysql,
        [
          "#!/bin/sh",
          "set -eu",
          'printf "%s\\n" "mysql $*" >> "$DRILL_STUB_CALLS"',
          'case "$*" in',
          '  *"--execute=SELECT COUNT(*) FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME="*) printf "0\\n" ;;',
          "  *) exit 91 ;;",
          "esac",
          "",
        ].join("\n"),
      );
      const dump = join(bin, "mysqldump");
      writeFileSync(
        dump,
        [
          "#!/bin/sh",
          "set -eu",
          'printf "%s\\n" "mysqldump $*" >> "$DRILL_STUB_CALLS"',
          'printf "INCOMPLETE_DUMP_STUB\\n"',
          "exit 23",
          "",
        ].join("\n"),
      );
      chmodSync(mysql, 0o700);
      chmodSync(dump, 0o700);
      const result = run({
        PATH: `${bin}:${process.env.PATH}`,
        DRILL_STUB_CALLS: calls,
        DRILL_DRY_RUN: "false",
        DRILL_BACKUP_DIRECTORY: backup,
        DRILL_KEEP_BACKUP: keepBackup,
      });
      assert.equal(result.error, undefined);
      assert.notEqual(result.status, 0);
      assert.deepEqual(
        readdirSync(backup),
        [],
        "a failed dump must never be retained",
      );
      assert.match(result.stderr, /DRILL_BACKUP_FAILED/u);
      assert.doesNotMatch(result.stdout, /"status":"pass"/u);
      const invocations = readFileSync(calls, "utf8");
      assert.equal(invocations.trim().split("\n").length, 2);
      assert.match(
        invocations,
        /SELECT COUNT\(\*\) FROM INFORMATION_SCHEMA\.SCHEMATA/u,
      );
      assert.match(invocations, /mysqldump /u);
      assert.doesNotMatch(
        invocations,
        /CREATE DATABASE|DROP DATABASE|--execute=.*INSERT/iu,
      );
      assert.doesNotMatch(
        result.stdout + result.stderr + invocations,
        /ci-not-a-secret-value/u,
      );
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}

const socketUuid = "11111111-2222-3333-4444-555555555555";
const socketPlan = {
  DRILL_MYSQL_TRANSPORT: "socket",
  DRILL_MYSQL_SOCKET: "/tmp/morro-staging-test.sock",
  DRILL_EXPECTED_SERVER_UUID: socketUuid,
};

test("explicit socket plan preserves dry-run boundary", () => {
  const result = run(socketPlan);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, "planned");
});

for (const [name, overrides, code] of [
  [
    "unknown transport",
    { DRILL_MYSQL_TRANSPORT: "other" },
    "DRILL_MYSQL_TRANSPORT_INVALID",
  ],
  [
    "TCP plus socket",
    { DRILL_MYSQL_TRANSPORT: "tcp" },
    "DRILL_MYSQL_TRANSPORT_CONFLICT",
  ],
  [
    "relative socket",
    { DRILL_MYSQL_SOCKET: "staging.sock" },
    "DRILL_MYSQL_SOCKET_INVALID",
  ],
  [
    "missing UUID",
    { DRILL_EXPECTED_SERVER_UUID: "" },
    "DRILL_EXPECTED_SERVER_UUID_INVALID",
  ],
  [
    "malformed UUID",
    { DRILL_EXPECTED_SERVER_UUID: "bad-uuid" },
    "DRILL_EXPECTED_SERVER_UUID_INVALID",
  ],
  [
    "remote host",
    { DRILL_MYSQL_HOST: "other-host" },
    "DRILL_MYSQL_TRANSPORT_CONFLICT",
  ],
  [
    "other port",
    { DRILL_MYSQL_PORT: "3307" },
    "DRILL_MYSQL_TRANSPORT_CONFLICT",
  ],
  ["other user", { DRILL_MYSQL_USER: "app" }, "DRILL_MYSQL_TRANSPORT_CONFLICT"],
  [
    "source still writable",
    { DRILL_SOURCE_QUIESCED_CONFIRMED: "false" },
    "DRILL_SOURCE_QUIESCED_CONFIRMATION_REQUIRED",
  ],
]) {
  test(`denies socket plan: ${name}`, () => {
    const result = run({ ...socketPlan, ...overrides });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(code), result.stderr);
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /ci-not-a-secret-value/u,
    );
  });
}

test("socket transport pins identity and covers every command including cleanup", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "morro-socket-"));
  const bin = join(fixture, "bin");
  const socketPath = join(fixture, "mysql.sock");
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    mkdirSync(bin);
    const mysql = join(bin, "mysql");
    const dump = join(bin, "mysqldump");
    const remove = join(bin, "rm");
    writeFileSync(
      mysql,
      [
        "#!/bin/sh",
        "set -eu",
        'printf "%s\\n" "mysql $*" >> "$DRILL_STUB_CALLS"',
        'case "$*" in',
        '  *"COUNT(*)) FROM INFORMATION_SCHEMA.SCHEMATA"*)',
        '    [ "$DRILL_STUB_READBACK_FAIL" = "false" ] || exit 93',
        '    printf "%s|%s\\n" "$DRILL_STUB_READBACK_TARGET" "$DRILL_STUB_REMAINING" ;;',
        '  *"SELECT CONCAT(CURRENT_USER()"*)',
        '    probe="$(grep -c "SELECT CONCAT(CURRENT_USER()" "$DRILL_STUB_CALLS")"',
        '    if [ "$probe" -ge "$DRILL_STUB_WRONG_AT" ]; then',
        '      printf "%s\\n" "$DRILL_STUB_WRONG_TARGET"',
        '    else printf "%s\\n" "$DRILL_STUB_TARGET"; fi ;;',
        '  *"SELECT COUNT(*) FROM INFORMATION_SCHEMA.SCHEMATA"*) printf "0\\n" ;;',
        '  *"CREATE DATABASE"*) ;;',
        '  *"SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES"*) printf "sample\\n" ;;',
        '  *"SELECT COUNT(*) FROM"*) printf "1\\n" ;;',
        '  *"DROP DATABASE IF EXISTS"*) [ "$DRILL_STUB_DROP_FAIL" = "false" ] || exit 92 ;;',
        '  *"morro_ordering_staging_restore_drill_ci") cat >/dev/null ;;',
        "  *) exit 91 ;;",
        "esac",
        "",
      ].join("\n"),
    );
    writeFileSync(
      dump,
      [
        "#!/bin/sh",
        "set -eu",
        'printf "%s\\n" "mysqldump $*" >> "$DRILL_STUB_CALLS"',
        'printf "SYNTHETIC_DUMP\\n"',
        "",
      ].join("\n"),
    );
    writeFileSync(
      remove,
      [
        "#!/bin/sh",
        "set -eu",
        'case "$*" in',
        '  *.sql) case "$DRILL_STUB_REMOVE_MODE" in',
        "    fail) exit 94 ;;",
        "    retain) exit 0 ;;",
        "    esac ;;",
        "esac",
        'command -p rm "$@"',
        "",
      ].join("\n"),
    );
    chmodSync(mysql, 0o700);
    chmodSync(dump, 0o700);
    chmodSync(remove, 0o700);
    const runSocket = (name, target, options = {}) => {
      const calls = join(fixture, `${name}.log`);
      const backup = join(fixture, name);
      const result = run({
        ...socketPlan,
        DRILL_MYSQL_SOCKET: socketPath,
        DRILL_DRY_RUN: "false",
        DRILL_BACKUP_DIRECTORY: backup,
        DRILL_STUB_CALLS: calls,
        DRILL_STUB_TARGET: target,
        DRILL_STUB_WRONG_AT: String(options.wrongAt ?? 999),
        DRILL_STUB_WRONG_TARGET: options.wrongTarget ?? `root@%|${socketUuid}`,
        DRILL_STUB_DROP_FAIL: String(options.dropFail ?? false),
        DRILL_STUB_READBACK_FAIL: String(options.readbackFail ?? false),
        DRILL_STUB_READBACK_TARGET: options.readbackTarget ?? target,
        DRILL_STUB_REMAINING: String(options.remaining ?? 0),
        DRILL_STUB_REMOVE_MODE: options.removeMode ?? "normal",
        DRILL_KEEP_RESTORE: String(options.keepRestore ?? false),
        DRILL_KEEP_BACKUP: String(options.keepBackup ?? false),
        PATH: `${bin}:${process.env.PATH}`,
      });
      assert.equal(result.error, undefined);
      const invocations = readFileSync(calls, "utf8").trim().split("\n");
      for (const invocation of invocations) {
        assert.ok(
          invocation.includes("--protocol=socket --host=localhost"),
          invocation,
        );
        assert.ok(invocation.includes(`--socket=${socketPath}`), invocation);
        assert.ok(
          invocation.includes("--no-defaults --no-login-paths"),
          invocation,
        );
        assert.ok(invocation.includes("--user=root"), invocation);
        assert.doesNotMatch(
          invocation,
          /--protocol=tcp|--port=|ci-not-a-secret-value/u,
        );
        if (invocation.startsWith("mysql ")) {
          assert.ok(invocation.includes("--skip-reconnect"), invocation);
        }
      }
      assert.doesNotMatch(
        result.stdout + result.stderr,
        /ci-not-a-secret-value/u,
      );
      return { result, invocations, backup };
    };
    for (const [name, identity] of [
      ["wrong-account", `root@%|${socketUuid}`],
      ["wrong-uuid", "root@localhost|aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"],
    ]) {
      const { result, invocations } = runSocket(name, identity);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /DRILL_MYSQL_SOCKET_TARGET_DENIED/u);
      assert.equal(invocations.length, 1);
      assert.match(invocations[0], /SELECT CONCAT\(CURRENT_USER\(\)/u);
    }
    const correctTarget = `root@localhost|${socketUuid}`;
    const isCreate = (call) => call.includes("CREATE DATABASE");
    const isRestore = (call) =>
      call.endsWith("morro_ordering_staging_restore_drill_ci") &&
      call.startsWith("mysql ");
    const isDrop = (call) => call.includes("DROP DATABASE IF EXISTS");
    const isSchemaCount = (call) =>
      call.includes("SELECT COUNT(*) FROM INFORMATION_SCHEMA.SCHEMATA") ||
      call.includes("COUNT(*)) FROM INFORMATION_SCHEMA.SCHEMATA");
    const failSocket = (name, options, code) => {
      const trace = runSocket(name, correctTarget, options);
      assert.notEqual(trace.result.status, 0);
      assert.ok(trace.result.stderr.includes(code), trace.result.stderr);
      assert.doesNotMatch(trace.result.stdout, /"status":"pass"/u);
      return trace.invocations;
    };

    // Identity drift after dump and after CREATE must stop the next mutation.
    const beforeCreate = failSocket(
      "drift-before-create",
      {
        wrongAt: 2,
        wrongTarget: "root@localhost|aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      },
      "DRILL_MYSQL_SOCKET_TARGET_DENIED",
    );
    assert.equal(
      beforeCreate.filter((call) => call.startsWith("mysqldump ")).length,
      1,
    );
    assert.ok(!beforeCreate.some(isCreate));
    assert.ok(!beforeCreate.some(isRestore));
    assert.ok(!beforeCreate.some(isDrop));
    const beforeRestore = failSocket(
      "drift-before-restore",
      { wrongAt: 3 },
      "DRILL_MYSQL_SOCKET_TARGET_DENIED",
    );
    assert.equal(beforeRestore.filter(isCreate).length, 1);
    assert.ok(!beforeRestore.some(isRestore));
    assert.ok(!beforeRestore.some(isDrop));

    // No PASS or retry DROP if strict cleanup encounters a different account.
    const cleanupDrift = failSocket(
      "drift-before-cleanup",
      { wrongAt: 5 },
      "DRILL_MYSQL_SOCKET_CLEANUP_TARGET_DENIED",
    );
    assert.equal(cleanupDrift.filter(isRestore).length, 1);
    assert.ok(!cleanupDrift.some(isDrop));
    const dropFailed = failSocket(
      "drop-failed",
      { dropFail: true },
      "DRILL_MYSQL_SOCKET_CLEANUP_DROP_FAILED",
    );
    assert.equal(dropFailed.filter(isDrop).length, 1);
    assert.equal(dropFailed.filter(isSchemaCount).length, 1);
    const readbackFailed = failSocket(
      "readback-failed",
      { readbackFail: true },
      "DRILL_MYSQL_SOCKET_CLEANUP_READBACK_FAILED",
    );
    assert.equal(readbackFailed.filter(isDrop).length, 1);
    assert.equal(readbackFailed.filter(isSchemaCount).length, 2);
    const stillPresent = failSocket(
      "restore-still-present",
      { remaining: 1 },
      "DRILL_MYSQL_SOCKET_CLEANUP_RESTORE_PRESENT",
    );
    assert.equal(stillPresent.filter(isDrop).length, 1);
    assert.equal(stillPresent.filter(isSchemaCount).length, 2);
    const afterDropDrift = failSocket(
      "drift-before-readback",
      { wrongAt: 6 },
      "DRILL_MYSQL_SOCKET_CLEANUP_TARGET_DENIED",
    );
    assert.equal(afterDropDrift.filter(isDrop).length, 1);
    assert.equal(afterDropDrift.filter(isSchemaCount).length, 1);
    // The next connection can drift even when the previous probe was correct.
    for (const readbackTarget of [
      `root@%|${socketUuid}`,
      "root@localhost|aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    ]) {
      const foreignReadback = failSocket(
        `drift-in-readback-${readbackTarget.startsWith("root@%") ? "account" : "uuid"}`,
        { readbackTarget },
        "DRILL_MYSQL_SOCKET_CLEANUP_TARGET_DENIED",
      );
      assert.equal(foreignReadback.filter(isDrop).length, 1);
      assert.equal(foreignReadback.filter(isSchemaCount).length, 2);
    }
    for (const [removeMode, code] of [
      ["fail", "DRILL_MYSQL_SOCKET_CLEANUP_BACKUP_FAILED"],
      ["retain", "DRILL_MYSQL_SOCKET_CLEANUP_BACKUP_PRESENT"],
    ]) {
      const trace = runSocket(`backup-${removeMode}`, correctTarget, {
        removeMode,
      });
      assert.notEqual(trace.result.status, 0);
      assert.ok(trace.result.stderr.includes(code), trace.result.stderr);
      assert.doesNotMatch(trace.result.stdout, /"status":"pass"/u);
      assert.equal(trace.invocations.filter(isDrop).length, 1);
      assert.equal(trace.invocations.filter(isSchemaCount).length, 2);
      assert.equal(readdirSync(trace.backup).length, 1);
    }

    const { result, invocations, backup } = runSocket("correct", correctTarget);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, "pass");
    assert.match(invocations[0], /SELECT CONCAT\(CURRENT_USER\(\)/u);
    assert.equal(
      invocations.filter((call) => call.startsWith("mysqldump ")).length,
      1,
    );
    assert.equal(invocations.filter(isCreate).length, 1);
    assert.equal(invocations.filter(isRestore).length, 1);
    assert.equal(invocations.filter(isDrop).length, 1);
    assert.equal(invocations.filter(isSchemaCount).length, 2);
    assert.ok(invocations.at(-1).includes("SELECT CONCAT(CURRENT_USER()"));
    assert.ok(isSchemaCount(invocations.at(-1)));
    assert.ok(invocations.findIndex(isDrop) < invocations.length - 1);
    assert.deepEqual(readdirSync(backup), []);

    const kept = runSocket("keep-restore-and-backup", correctTarget, {
      keepRestore: true,
      keepBackup: true,
    });
    assert.equal(kept.result.status, 0, kept.result.stderr);
    assert.equal(JSON.parse(kept.result.stdout).keepRestore, true);
    assert.equal(JSON.parse(kept.result.stdout).keepBackup, true);
    assert.ok(!kept.invocations.some(isDrop));
    assert.equal(kept.invocations.filter(isSchemaCount).length, 1);
    assert.equal(readdirSync(kept.backup).length, 1);

    const keepRestoreOnly = runSocket("keep-restore-only", correctTarget, {
      keepRestore: true,
    });
    assert.equal(
      keepRestoreOnly.result.status,
      0,
      keepRestoreOnly.result.stderr,
    );
    assert.equal(JSON.parse(keepRestoreOnly.result.stdout).keepRestore, true);
    assert.equal(JSON.parse(keepRestoreOnly.result.stdout).keepBackup, false);
    assert.ok(!keepRestoreOnly.invocations.some(isDrop));
    assert.equal(keepRestoreOnly.invocations.filter(isSchemaCount).length, 1);
    assert.deepEqual(readdirSync(keepRestoreOnly.backup), []);

    const keepBackupOnly = runSocket("keep-backup-only", correctTarget, {
      keepBackup: true,
    });
    assert.equal(keepBackupOnly.result.status, 0, keepBackupOnly.result.stderr);
    assert.equal(JSON.parse(keepBackupOnly.result.stdout).keepRestore, false);
    assert.equal(JSON.parse(keepBackupOnly.result.stdout).keepBackup, true);
    assert.equal(keepBackupOnly.invocations.filter(isDrop).length, 1);
    assert.equal(keepBackupOnly.invocations.filter(isSchemaCount).length, 2);
    assert.equal(readdirSync(keepBackupOnly.backup).length, 1);
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    rmSync(fixture, { recursive: true, force: true });
  }
});
