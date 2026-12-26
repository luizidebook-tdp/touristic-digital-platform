import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  runStagingAuthMigration,
  validateAuthMetadata,
} from "./staging-auth-migrate.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const source = read("../../services/auth/src/security-state.ts");
const statements = [
  ...source.matchAll(/\x60(CREATE TABLE IF NOT EXISTS auth_[^\x60]+)\x60/gu),
].map((match) => match[1]);

// Reuse the three observed ACCESS97.3 projections without importing a Vitest
// suite. Parse only literal JSON rows. The four untouched tables below are
// synthetic metadata derived from the five-table Auth source.
const fixture = read(
  "../../apps/morro-digital-platform/tooling/production-database-predeploy.test.mjs",
);
const recorded = [
  ...fixture.matchAll(
    /fields:\s*"([^"]+)",\s*\/\/ prettier-ignore\s*rows:\s*\[([\s\S]*?)\n\s*\],/gu,
  ),
].map(([, fields, rows]) =>
  JSON.parse("[" + rows.trim().replace(/,$/u, "") + "]").map((values) =>
    Object.fromEntries(fields.split(",").map((k, i) => [k, values[i]])),
  ),
);
const [checks, columns, indexes] = structuredClone(recorded);

function table(name, fields, secondary) {
  const keys = { PRIMARY: [fields[0][0]], ...secondary };
  fields.forEach(([column, type, nullable = "NO"], i) => {
    const str = type.includes("char");
    columns.push({
      TABLE_NAME: name,
      ORDINAL_POSITION: i + 1,
      COLUMN_NAME: column,
      COLUMN_TYPE: type,
      IS_NULLABLE: nullable,
      COLUMN_DEFAULT: null,
      EXTRA: "",
      CHARACTER_SET_NAME: str ? "utf8mb4" : null,
      COLLATION_NAME: str ? "utf8mb4_unicode_ci" : null,
      GENERATION_EXPRESSION: "",
    });
  });
  for (const [key, names] of Object.entries(keys)) {
    names.forEach((column, i) =>
      indexes.push({
        TABLE_NAME: name,
        INDEX_NAME: key,
        NON_UNIQUE: key === "PRIMARY" ? 0 : 1,
        SEQ_IN_INDEX: i + 1,
        COLUMN_NAME: column,
        COLLATION: "A",
        SUB_PART: null,
        INDEX_TYPE: "BTREE",
        IS_VISIBLE: "YES",
        EXPRESSION: null,
      }),
    );
  }
}

const big = "bigint unsigned";
table(
  "auth_session_revocations",
  [
    ["session_key", "char(64)"],
    ["expires_at", big],
    ["revoked_at", big],
  ],
  { idx_auth_session_revocations_expires_at: ["expires_at"] },
);
table(
  "auth_login_rate_limits",
  [
    ["limiter_key", "char(64)"],
    ["window_started_at", big],
    ["attempts", "int unsigned"],
    ["updated_at", big],
  ],
  { idx_auth_login_rate_limits_updated_at: ["updated_at"] },
);
table(
  "auth_session_registry",
  [
    ["session_key", "char(64)"],
    ["actor_subject", "varchar(191)"],
    ["issued_at", big],
    ["expires_at", big],
    ["revoked_at", big, "YES"],
  ],
  {
    idx_auth_session_registry_subject_issued: ["actor_subject", "issued_at"],
    idx_auth_session_registry_expires_at: ["expires_at"],
  },
);
table(
  "auth_admin_mutation_replay_guard",
  [
    ["replay_key", "char(64)"],
    ["actor_subject", "varchar(191)"],
    ["request_fingerprint", "char(64)"],
    ["created_at", big],
    ["expires_at", big],
  ],
  { idx_auth_admin_mutation_replay_guard_expires_at: ["expires_at"] },
);

const cmp = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
columns.sort(
  (a, b) =>
    cmp(a.TABLE_NAME, b.TABLE_NAME) || a.ORDINAL_POSITION - b.ORDINAL_POSITION,
);
indexes.sort(
  (a, b) =>
    cmp(a.TABLE_NAME, b.TABLE_NAME) ||
    cmp(a.INDEX_NAME, b.INDEX_NAME) ||
    a.SEQ_IN_INDEX - b.SEQ_IN_INDEX,
);
const url =
  "mysql://morro_auth:fixture@staging.invalid:3306/morro_auth_staging";
const env = {
  RENDER_SERVICE_NAME: "morro-digital-v2-staging",
  STAGING_MYSQL_HOSTPORT: "staging.invalid:3306",
  STAGING_AUTH_DATABASE_NAME: "morro_auth_staging",
  STAGING_AUTH_DATABASE_USER: "morro_auth",
  STAGING_AUTH_DATABASE_PASSWORD: "fixture",
  AUTH_DATABASE_URL: url,
  CONTROL_CENTER_AUDIT_DATABASE_URL: url,
};

function mock(step = 0, fault = {}) {
  const trace = {
    intents: [],
    writes: [],
    connections: 0,
    releases: 0,
    closed: 0,
    validated: 0,
  };
  const current = (rows) =>
    structuredClone(
      rows.filter(
        (row) =>
          (step >= 1 || row.COLUMN_NAME !== "authority_version") &&
          (step >= 2 || row.TABLE_NAME !== "auth_business_memberships") &&
          (step >= 3 || row.TABLE_NAME !== "auth_personal_identities"),
      ),
    );
  let locked = false;
  const conn = {
    destroy() {
      trace.closed++;
      locked = false;
    },
    async query(sql, params) {
      if (params) assert.deepEqual(params, ["morro_auth_staging:auth:ddl"]);
      if (sql.includes("CURRENT_USER()"))
        return [
          [
            {
              db: env.STAGING_AUTH_DATABASE_NAME,
              account: "morro_auth@%",
              ac: 1,
              cid: 12,
              uuid: "fixture",
              version: "8.4.13",
              holder: locked && step !== fault.loseAt ? 12 : null,
              ...fault.identity,
            },
          ],
        ];
      if (sql.includes("GET_LOCK")) {
        locked = !fault.busy;
        return [[{ acquired: Number(locked) }]];
      }
      if (sql.includes("RELEASE_LOCK")) {
        trace.releases++;
        return [[{ ok: 1 }]];
      }
      if (sql.includes("information_schema.TABLES")) {
        const names = [...new Set(current(columns).map((r) => r.TABLE_NAME))];
        if (fault.extra) names.push("alien");
        names.push("control_center_audit_entries");
        return [
          names.map((name) => ({
            TABLE_NAME: name,
            TABLE_TYPE: "BASE TABLE",
            ENGINE: "InnoDB",
            TABLE_COLLATION: [
              "auth_business_memberships",
              "auth_personal_identities",
            ].includes(name)
              ? "utf8mb4_0900_bin"
              : "utf8mb4_unicode_ci",
          })),
        ];
      }
      if (sql.includes("TRIGGERS")) return [fault.trigger ? [{}] : []];
      if (sql.includes("CHECK_CONSTRAINTS")) {
        const values = current(checks);
        if (fault.disabled) values[0].ENFORCED = "NO";
        return [values];
      }
      if (sql.includes("information_schema.COLUMNS")) {
        const values = current(columns);
        if (fault.badDefault)
          values.find(
            (r) => r.COLUMN_NAME === "authority_version",
          ).COLUMN_DEFAULT = "0";
        if (fault.b96)
          return [
            values.filter(
              (r) =>
                r.TABLE_NAME !== "auth_business_memberships" ||
                r.ORDINAL_POSITION <= 7,
            ),
          ];
        if (fault.drift) values[0].IS_NULLABLE = "YES";
        return [values];
      }
      if (sql.includes("information_schema.STATISTICS")) {
        const values = current(indexes);
        if (fault.badIndex) values.pop();
        return [values];
      }
      if (sql.startsWith("SELECT 1 FROM auth_business_memberships")) {
        return [fault.nonempty ? [{}] : []];
      }
      assert.ok(locked);
      assert.equal(
        sql,
        [
          "ALTER TABLE auth_principal_admin_state ADD COLUMN authority_version BIGINT UNSIGNED NOT NULL DEFAULT 1",
          statements[4],
          statements[5],
        ][step],
      );
      trace.writes.push(sql);
      if (!fault.noChange) step++;
      if (step === fault.disconnectAt) throw new Error("lost after commit");
      return [{ warningStatus: fault.warning ? 1 : 0 }];
    },
  };
  const deps = {
    statements,
    record(intent) {
      trace.intents.push(intent);
    },
    async connect(options) {
      trace.connections++;
      assert.equal(options.user, "morro_auth");
      assert.equal(options.multipleStatements, false);
      return conn;
    },
    async validateAuthMetadata(actual) {
      assert.equal(actual, conn);
      assert.ok(locked);
      assert.equal(step, 3);
      trace.validated++;
      if (fault.final) throw new Error("invalid final metadata");
    },
  };
  return { trace, deps, run: (e = env) => runStagingAuthMigration(e, deps) };
}

test("A95 additive order, verified final and idempotent rerun", async () => {
  const h = mock();
  assert.equal((await h.run()).applied, 3);
  assert.equal((await h.run()).applied, 0);
  assert.equal(h.trace.writes.length, 3);
  assert.equal(h.trace.validated, 2);
  assert.equal(h.trace.releases, 2);
  assert.equal(h.trace.closed, 2);
});

test("uncertain DDL stops, next connection recognizes only a verified prefix", async () => {
  for (const disconnectAt of [1, 2, 3]) {
    const h = mock(0, { disconnectAt });
    await assert.rejects(h.run(), /lost after commit/u);
    assert.equal(h.trace.writes.length, disconnectAt);
    assert.equal(h.trace.connections, 1);
    assert.equal(h.trace.closed, 1);
    const resume =
      disconnectAt === 3
        ? {}
        : {
            STAGING_AUTH_RESUME: h.trace.intents.at(-1).marker,
          };
    assert.equal(
      (await h.run({ ...env, ...resume })).applied,
      3 - disconnectAt,
    );
    assert.equal(new Set(h.trace.writes).size, 3);
    assert.equal(h.trace.writes.length, 3);
  }
});

test("service, owner URL, shared audit and source DDL gates precede connect", async () => {
  const h = mock();
  for (const change of [
    { RENDER_SERVICE_NAME: "production" },
    { STAGING_MYSQL_HOSTPORT: "other:3306" },
    { STAGING_AUTH_DATABASE_NAME: "morro_auth" },
    { STAGING_AUTH_DATABASE_USER: "root" },
    {
      AUTH_DATABASE_URL: url + "?other=1",
      CONTROL_CENTER_AUDIT_DATABASE_URL: url + "?other=1",
    },
    { STAGING_AUTH_DATABASE_PASSWORD: "wrong" },
    { CONTROL_CENTER_AUDIT_DATABASE_URL: null },
  ])
    await assert.rejects(h.run({ ...env, ...change }), /STAGING_AUTH_/u);
  h.deps.statements = statements.slice(0, 5);
  await assert.rejects(h.run(), /DDL_DRIFT/u);
  assert.equal(h.trace.connections, 0);
});

test("wrong database, owner, server or lock never starts DDL", async () => {
  for (const fault of [
    { busy: true },
    { loseAt: 0 },
    { identity: { db: "morro_auth" } },
    { identity: { account: "root@%" } },
    { identity: { ac: 0 } },
    { identity: { version: "8.0.1" } },
  ]) {
    const h = mock(0, fault);
    await assert.rejects(h.run(), /CONNECTION_OR_LOCK|BUSY/u);
    assert.equal(h.trace.writes.length, 0);
    assert.equal(h.trace.closed, 1);
  }
});

test("unknown shape, incompletely evolved B96 or populated partial are held", async () => {
  for (const [step, fault] of [
    [0, { drift: true }],
    [0, { extra: true }],
    [0, { trigger: true }],
    [1, { badDefault: true }],
    [2, { b96: true }],
    [2, { nonempty: true }],
    [2, { disabled: true }],
    [3, { badIndex: true }],
  ]) {
    const h = mock(step, fault);
    await assert.rejects(
      h.run(),
      /UNKNOWN_PREFIX|NONEMPTY_INTERMEDIATE|NONCANONICAL_SCHEMA/u,
    );
    assert.equal(h.trace.writes.length, 0);
    assert.equal(h.trace.closed, 1);
  }
});

test("no advance after warnings, readback mismatch, lost lock or failed guard", async () => {
  for (const fault of [{ warning: true }, { noChange: true }, { loseAt: 1 }]) {
    const h = mock(0, fault);
    await assert.rejects(h.run(), /DDL_WARNING|READBACK|CONNECTION_OR_LOCK/u);
    assert.equal(h.trace.writes.length, 1);
    assert.equal(h.trace.closed, 1);
  }
  const h = mock(3, { final: true });
  await assert.rejects(h.run(), /invalid final metadata/u);
  assert.equal(h.trace.releases, 0);
  assert.equal(h.trace.closed, 1);
});

test("partial resume requires exact run, previous step and server", async () => {
  const prior = mock(0, { disconnectAt: 2 });
  await assert.rejects(prior.run(), /lost after commit/u);
  const [first, second] = prior.trace.intents;
  for (const [marker, fault] of [
    [undefined, {}],
    [first.marker, {}],
    [second.marker + "0", {}],
    [second.marker, { identity: { uuid: "other" } }],
  ]) {
    const h = mock(2, fault);
    await assert.rejects(
      h.run({ ...env, STAGING_AUTH_RESUME: marker }),
      /CHECKPOINT_REQUIRED/u,
    );
    assert.equal(h.trace.writes.length, 0);
  }
  const fresh = mock();
  await assert.rejects(
    fresh.run({ ...env, STAGING_AUTH_RESUME: first.marker }),
    /UNEXPECTED_RESUME/u,
  );
  assert.equal(fresh.trace.writes.length, 0);
});

test("standalone staging guard matches production and rejects metadata drift", async () => {
  const authority = read(
    "../../apps/morro-digital-platform/tooling/production-database-predeploy.mjs",
  );
  const start = authority.indexOf("async function validateAuthMetadata(pool)");
  assert.ok(start >= 0);
  assert.equal(
    validateAuthMetadata.toString(),
    authority.slice(start, authority.indexOf("\n}", start) + 2),
  );
  for (const bad of [-1, 0, 1, 2]) {
    const h = mock(3);
    delete h.deps.validateAuthMetadata;
    const connect = h.deps.connect;
    let reads = 0;
    h.deps.connect = async (options) => {
      const conn = await connect(options);
      const query = conn.query.bind(conn);
      conn.query = async (sql, params) => {
        if (
          !sql.includes(
            "IN ('auth_business_memberships','auth_personal_identities'",
          )
        )
          return query(sql, params);
        const i = reads++;
        const rows = structuredClone(recorded[i]);
        if (i === bad) rows.pop();
        return [rows];
      };
      return conn;
    };
    if (bad === -1) {
      assert.equal((await h.run()).applied, 0);
      assert.equal(reads, 3);
    } else {
      const failed = ["CHECKS", "COLUMNS", "INDEXES"][bad];
      await assert.rejects(h.run(), {
        message: "PRODUCTION_DATABASE_AUTH_" + failed + "_INVALID",
      });
      assert.equal(reads, bad + 1);
    }
    assert.equal(h.trace.writes.length, 0);
    assert.equal(h.trace.closed, 1);
  }
});
