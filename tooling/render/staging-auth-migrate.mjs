import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const schema = "morro_auth_staging";
const user = "morro_auth";
const lock = schema + ":auth:ddl";
const audit = "control_center_audit_entries";
const members = "auth_business_memberships";
const identities = "auth_personal_identities";

// Exact typed projections in binary table order. A95, +version, +membership,
// +identity. Never infer B96 from the table count. No migration from empty.
const prefixes = [
  "041fbf604e7425275e43a676e4a05141fe7ae570f1765d0766e70ecba7cf8891",
  "0203d4de76f5535f2d4db58f0d4f94d4d35b763a00cdf1f99c59412f4c1b4165",
  "1c6af1b51d62b099304aa79bc4c5c86dfa5277e73ab33f4fe171b1a3d8a73a57",
  "e7e46e12ec727aa80df9da08835ac3d7f6462b4651dba321853058349f837117",
];
const sha = (text) => createHash("sha256").update(text).digest("hex");

function requireState(value, code) {
  if (!value) throw new Error("STAGING_AUTH_" + code);
}

function connectionOptions(env) {
  requireState(
    env.RENDER_SERVICE_NAME === "morro-digital-v2-staging" &&
      env.STAGING_AUTH_DATABASE_NAME === schema &&
      env.STAGING_AUTH_DATABASE_USER === user &&
      env.AUTH_DATABASE_URL === env.CONTROL_CENTER_AUDIT_DATABASE_URL,
    "SERVICE_OR_SCOPE",
  );
  let url;
  let password;
  try {
    url = new URL(env.AUTH_DATABASE_URL);
    password = decodeURIComponent(url.password);
  } catch {
    throw new Error("STAGING_AUTH_URL");
  }
  requireState(
    url.protocol === "mysql:" &&
      url.host === env.STAGING_MYSQL_HOSTPORT &&
      url.port === "3306" &&
      url.username === user &&
      url.pathname === "/" + schema &&
      !url.search &&
      !url.hash &&
      password &&
      password === env.STAGING_AUTH_DATABASE_PASSWORD,
    "URL_IDENTITY",
  );
  return {
    host: url.hostname,
    port: 3306,
    database: schema,
    user,
    password,
    multipleStatements: false,
    charset: "UTF8MB4_UNICODE_CI",
  };
}

async function identity(conn, owner) {
  const [[row]] = await conn.query(
    `SELECT DATABASE() AS db, CURRENT_USER() AS account,
            CONNECTION_ID() AS cid, IS_USED_LOCK(?) AS holder,
            @@server_uuid AS uuid, @@autocommit AS ac, VERSION() AS version`,
    [lock],
  );
  requireState(
    row?.db === schema &&
      row.account === user + "@%" &&
      row.ac === 1 &&
      /^8\.4\.\d+(?:-|$)/u.test(row.version) &&
      row.uuid &&
      Number.isSafeInteger(row.cid) &&
      (!owner ||
        (row.uuid === owner.uuid &&
          row.cid === owner.cid &&
          row.holder === row.cid)),
    "CONNECTION_OR_LOCK",
  );
  return row;
}

async function project(conn, fields, tail) {
  const [rows] = await conn.query("SELECT " + fields + " " + tail);
  return rows.map((row) =>
    fields.split(",").map((field) => {
      requireState(row[field] !== undefined, "MISSING_FIELD");
      return row[field];
    }),
  );
}

async function inspect(conn, owner) {
  await identity(conn, owner);
  const [tables] = await conn.query(
    `SELECT TABLE_NAME,TABLE_TYPE,ENGINE,TABLE_COLLATION
       FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
       ORDER BY BINARY TABLE_NAME`,
  );
  const names = [];
  for (const row of tables) {
    const name = row.TABLE_NAME;
    const binary = name === members || name === identities;
    requireState(
      row.TABLE_TYPE === "BASE TABLE" &&
        row.ENGINE === "InnoDB" &&
        row.TABLE_COLLATION ===
          (binary ? "utf8mb4_0900_bin" : "utf8mb4_unicode_ci"),
      "TABLE",
    );
    // The staging wrapper co-locates Control Center audit. Never migrate it.
    if (name !== audit) names.push(name);
  }
  const [extra] = await conn.query(
    `SELECT TABLE_NAME FROM information_schema.TABLE_CONSTRAINTS
       WHERE TABLE_SCHEMA=DATABASE() AND CONSTRAINT_TYPE='FOREIGN KEY'
     UNION ALL SELECT EVENT_OBJECT_TABLE FROM information_schema.TRIGGERS
       WHERE EVENT_OBJECT_SCHEMA=DATABASE()
     UNION ALL SELECT TABLE_NAME FROM information_schema.PARTITIONS
       WHERE TABLE_SCHEMA=DATABASE() AND PARTITION_NAME IS NOT NULL`,
  );
  requireState(extra.length === 0, "NONCANONICAL_SCHEMA");
  const checks = await project(
    conn,
    "TABLE_NAME,CONSTRAINT_NAME,ENFORCED,CHECK_CLAUSE_HEX",
    `FROM (SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,
                  HEX(c.CHECK_CLAUSE) AS CHECK_CLAUSE_HEX
           FROM information_schema.TABLE_CONSTRAINTS t
           LEFT JOIN information_schema.CHECK_CONSTRAINTS c
             ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME
           WHERE t.TABLE_SCHEMA=DATABASE() AND t.CONSTRAINT_SCHEMA=DATABASE()
             AND t.CONSTRAINT_TYPE='CHECK' AND t.TABLE_NAME<>'control_center_audit_entries') AS rules
     ORDER BY BINARY TABLE_NAME,BINARY CONSTRAINT_NAME`,
  );
  const columns = await project(
    conn,
    "TABLE_NAME,ORDINAL_POSITION,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME,GENERATION_EXPRESSION",
    `FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME<>'control_center_audit_entries'
       ORDER BY BINARY TABLE_NAME,ORDINAL_POSITION`,
  );
  const indexes = await project(
    conn,
    "TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,COLLATION,SUB_PART,INDEX_TYPE,IS_VISIBLE,EXPRESSION",
    `FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME<>'control_center_audit_entries'
       ORDER BY BINARY TABLE_NAME,BINARY INDEX_NAME,SEQ_IN_INDEX`,
  );
  const digest = sha(JSON.stringify([checks, columns, indexes]));
  const step = prefixes.indexOf(digest);
  requireState(
    step >= 0 &&
      JSON.stringify(names) ===
        JSON.stringify([...new Set(columns.map(([name]) => name))]),
    "UNKNOWN_PREFIX",
  );
  if (step === 2) {
    const [rows] = await conn.query(
      "SELECT 1 FROM auth_business_memberships LIMIT 1",
    );
    requireState(rows.length === 0, "NONEMPTY_INTERMEDIATE");
  }
  await identity(conn, owner);
  return step;
}

function plan(statements) {
  function canonical(name, pin) {
    const matches = statements.filter((sql) =>
      sql.startsWith("CREATE TABLE IF NOT EXISTS " + name + " ("),
    );
    requireState(matches.length === 1 && sha(matches[0]) === pin, "DDL_DRIFT");
    return matches[0];
  }
  return [
    "ALTER TABLE auth_principal_admin_state ADD COLUMN authority_version BIGINT UNSIGNED NOT NULL DEFAULT 1",
    canonical(
      members,
      "92739652460849a012fb08746a737a7b680662869449afb3f1d9249b05ce741a",
    ),
    canonical(
      identities,
      "da7c4675f924e3569ade46e66642e714db54a1cc75d07d38273cc0f9c7a43522",
    ),
  ];
}

// A matching shape alone does not prove the previous run. Emit an intent
// before each implicit commit. A trusted operator must check the prior log
// and supply its exact marker on a partial restart. The marker is a digest,
// not a credential or an authorization to use another schema.
function checkpoint(owner, ddl, run, count) {
  const ordered = ddl
    .slice(0, count)
    .map((sql, i) => [prefixes[i], sha(sql), prefixes[i + 1]]);
  const digest = sha(
    JSON.stringify([
      "ACCESS97.3",
      schema,
      owner.account,
      owner.uuid,
      owner.version,
      run,
      prefixes[0],
      prefixes[3],
      ordered,
    ]),
  );
  return run + ":" + digest;
}

function startRun(owner, ddl, start, resume) {
  if (start === 3) return null;
  if (start === 0) {
    requireState(!resume, "UNEXPECTED_RESUME");
    return randomUUID();
  }
  const run = resume?.split(":")[0];
  requireState(
    /^[0-9a-f-]{36}$/u.test(run) &&
      resume === checkpoint(owner, ddl, run, start),
    "CHECKPOINT_REQUIRED",
  );
  return run;
}

// Keep the read-only check identical to production without loading app code.
// The contract test compares the complete validator in both entry points.
export async function validateAuthMetadata(pool) {
  const [checks] =
    await pool.query(`SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,HEX(c.CHECK_CLAUSE) AS CHECK_CLAUSE_HEX
       FROM information_schema.TABLE_CONSTRAINTS t
       JOIN information_schema.CHECK_CONSTRAINTS c
         ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME
      WHERE t.TABLE_SCHEMA=DATABASE() AND t.CONSTRAINT_SCHEMA=DATABASE()
        AND t.TABLE_NAME IN ('auth_business_memberships','auth_personal_identities')
        AND t.CONSTRAINT_TYPE='CHECK'
      ORDER BY BINARY t.TABLE_NAME,BINARY t.CONSTRAINT_NAME`);
  const invalid = () => {
    throw new Error("PRODUCTION_DATABASE_AUTH_CHECKS_INVALID");
  };
  if (!Array.isArray(checks) || checks.length !== 7) invalid();
  const lines = checks.map(
    ({
      TABLE_NAME: table,
      CONSTRAINT_NAME: name,
      ENFORCED: enforced,
      CHECK_CLAUSE_HEX: hex,
    }) => {
      if (
        typeof table !== "string" ||
        typeof name !== "string" ||
        typeof hex !== "string" ||
        !/^[a-z0-9_]+$/u.test(table) ||
        !/^[a-z0-9_]+$/u.test(name) ||
        enforced !== "YES" ||
        !/^(?:[0-9A-F]{2})+$/u.test(hex)
      )
        invalid();
      return [table, name, enforced, hex].join("\t");
    },
  );
  if (
    createHash("sha256")
      .update(`${lines.join("\n")}\n`)
      .digest("hex") !==
    "66868eacbbd92e34551c78f986d7d39bb54aee4e137fa3503f4c6c9922a2a33a"
  )
    invalid();
  // Use typed JSON arrays to distinguish SQL NULL, numeric positions and string defaults.
  async function validateProjection(fields, query, expected, error) {
    const [rows] = await pool.query(`SELECT ${fields} ${query}`);
    const keys = fields.split(",");
    const values = rows.map((row) =>
      keys.map((key) => {
        if (row[key] === undefined) throw new Error(error);
        return row[key];
      }),
    );
    if (
      createHash("sha256").update(JSON.stringify(values)).digest("hex") !==
      expected
    )
      throw new Error(error);
  }
  await validateProjection(
    "TABLE_NAME,ORDINAL_POSITION,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME,GENERATION_EXPRESSION",
    `FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('auth_business_memberships','auth_personal_identities','auth_principal_admin_state')
      ORDER BY BINARY TABLE_NAME,ORDINAL_POSITION`,
    "62bf9bb22e6cb91e5f5e4be1b8b4f509508036ed410357d1475989605f36b423",
    "PRODUCTION_DATABASE_AUTH_COLUMNS_INVALID",
  );
  await validateProjection(
    "TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,COLLATION,SUB_PART,INDEX_TYPE,IS_VISIBLE,EXPRESSION",
    `FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('auth_business_memberships','auth_personal_identities','auth_principal_admin_state')
      ORDER BY BINARY TABLE_NAME,BINARY INDEX_NAME,SEQ_IN_INDEX`,
    "bab52b7254f6ba37b82c877a3e59b47652496b8a3ae65d1a59a23484b320918f",
    "PRODUCTION_DATABASE_AUTH_INDEXES_INVALID",
  );
}

export async function runStagingAuthMigration(env = process.env, deps = {}) {
  const options = connectionOptions(env);
  const statements =
    deps.statements ??
    (await import("../../services/auth/dist/security-state.js"))
      .authSecuritySchemaStatements;
  const ddl = plan(statements);
  const validate = deps.validateAuthMetadata ?? validateAuthMetadata;
  requireState(typeof validate === "function", "VALIDATOR");
  const connect =
    deps.connect ?? (await import("mysql2/promise")).default.createConnection;
  const conn = await connect(options);
  try {
    const owner = await identity(conn);
    const [[row]] = await conn.query("SELECT GET_LOCK(?, 0) AS acquired", [
      lock,
    ]);
    requireState(row?.acquired === 1, "BUSY");
    const start = await inspect(conn, owner);
    const run = startRun(owner, ddl, start, env.STAGING_AUTH_RESUME);
    for (let step = start; step < ddl.length; step++) {
      if (step < ddl.length - 1) {
        const intent = {
          contract: "MORRO-STAGING-AUTH-97.3",
          phase: "intent",
          step: step + 1,
          marker: checkpoint(owner, ddl, run, step + 1),
        };
        if (deps.record) deps.record(intent);
        else process.stdout.write(JSON.stringify(intent) + "\n");
      }
      // Each DDL commits independently. Never retry on this connection.
      const [result] = await conn.query(ddl[step]);
      requireState(result?.warningStatus === 0, "DDL_WARNING");
      requireState((await inspect(conn, owner)) === step + 1, "READBACK");
    }
    await validate(conn);
    await identity(conn, owner);
    const [[released]] = await conn.query("SELECT RELEASE_LOCK(?) AS ok", [
      lock,
    ]);
    requireState(released?.ok === 1, "RELEASE");
    return {
      contract: "MORRO-STAGING-AUTH-97.3",
      status: "pass",
      before: prefixes[start],
      after: prefixes[3],
      applied: ddl.length - start,
    };
  } finally {
    // A dedicated non-pooled connection also releases the lock on failure.
    conn.destroy();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runStagingAuthMigration().then(
    (result) => process.stdout.write(JSON.stringify(result) + "\n"),
    (error) => {
      const code = /^STAGING_AUTH_[A-Z_]+$/u.test(error?.message)
        ? error.message
        : "STAGING_AUTH_MIGRATION_FAILED";
      process.stderr.write(code + "\n");
      process.exitCode = 1;
    },
  );
}
