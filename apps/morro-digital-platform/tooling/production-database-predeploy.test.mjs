import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalProductionDomains,
  canonicalProductionScopePolicy,
  runProductionDatabasePredeploy,
} from "./production-database-predeploy.mjs";

function environment(overrides = {}) {
  const value = {
    RENDER_SERVICE_NAME: "morro-digital-v2-production-db-bootstrap",
    RENDER_GIT_COMMIT: "a".repeat(40),
    EXPECTED_SHA: "a".repeat(40),
    ...overrides,
  };
  for (const domain of canonicalProductionDomains) {
    const url = new URL("mysql://placeholder.invalid/");
    url.hostname = "morro-digital-v2-production-mysql";
    url.port = "3306";
    url.username = domain.schema;
    url.password = `${domain.name}-password`;
    url.pathname = `/${domain.schema}`;
    value[domain.envKey] = url.toString();
  }
  return value;
}

function dependencies(events) {
  const mark = (name) => async () => {
    events.push(name);
  };
  return {
    auth: {
      authSecuritySchemaStatements: Object.freeze([
        "CREATE TABLE IF NOT EXISTS auth_session_revocations (id INT PRIMARY KEY)",
      ]),
    },
    audit: { applyControlCenterAuditSchema: mark("audit") },
    destinations: {
      applyDestinationsSchema: mark("destinations"),
      createDestinationAdminService() {
        events.push("destinations-service");
        return {};
      },
      async bootstrapMorroDeSaoPauloDestination() {
        events.push("destinations-seed");
        return { status: "created" };
      },
    },
    content: { applyContentM156Schema: mark("content") },
    businessPlaces: {
      applyPlacePlatformSchema: mark("business-place"),
      applyOfflineOsmLinkSchema: mark("business-osm"),
    },
    businessCatalog: { applyCatalogSchema: mark("business-catalog") },
    businessMedia: {
      applyMediaPublicationSnapshotSchema: mark("business-media"),
    },
    legacyMarkers: {
      applyLegacyCommercialContentMarkerSchemas: mark("content-legacy-markers"),
      applyLegacyCommercialBusinessMarkerSchemas: mark(
        "business-legacy-markers",
      ),
    },
    ordering: {
      applyOrderingM151Schema: mark("ordering-m151"),
      applyOrderingTicketingReservationSchema: mark("ordering-ticketing"),
      applyOrderingRestaurantReservationSchema: mark("ordering-restaurant"),
    },
    financial: { applyFinancialM145Schema: mark("financial-m145") },
    providerSubscriptions: {
      applyFinancialM146Schema: mark("financial-provider-m146"),
    },
    settlement: {
      applyFinancialM146SettlementSchema: mark("financial-settlement-m146"),
    },
    ticketing: { applyTicketingPublicApiSchema: mark("ticketing-public") },
    notifications: { applyNotificationsSchema: mark("notifications") },
    affiliates: {
      applyAffiliatesM154Schema: mark("affiliates-m154"),
      applyAffiliatesIdentityEligibilityM155: mark("affiliates-m155"),
    },
    analytics: { applyAnalyticsSchema: mark("analytics") },
    crm: {
      applyCrmM155Schema: mark("crm-m155"),
      applyCrmCommerceSchema: mark("crm-commerce"),
    },
    commerce: {
      applyCommerceRestaurantReservationSchema: mark("commerce-restaurant"),
    },
  };
}

// MySQL 8.4.13 observer fixtures. Preserve the original field types and row order.
const authMetadata = {
  checks: {
    fields: "TABLE_NAME,CONSTRAINT_NAME,ENFORCED,CHECK_CLAUSE_HEX",
    // prettier-ignore
    rows:[
      ["auth_business_memberships", "auth_business_memberships_consumed", "YES", "282860636F6E73756D65645F617460206973206E756C6C29206F7220282860636F6E73756D65645F617460203E20302920616E6420286073746174757360203C3E205F757466386D62345C2770656E64696E675C272920616E64202860696E766974655F64696765737460206973206E756C6C292929"],
      ["auth_business_memberships", "auth_business_memberships_grant", "YES", "2828286069737375655F64696765737460206973206E756C6C2920616E6420286061636365707465645F69737375655F64696765737460206973206E756C6C2929206F72202828606973737565725F7375626A65637460206973206E6F74206E756C6C2920616E642028636861725F6C656E67746828606973737565725F7375626A6563746029203E20302920616E642028606772616E745F76657273696F6E60206973206E6F74206E756C6C2920616E642028606772616E745F76657273696F6E60203E20302920616E6420286069737375655F65706F636860203E2030292929"],
      ["auth_business_memberships", "auth_business_memberships_invite", "YES", "28282860696E766974655F64696765737460206973206E756C6C2920616E64202860696E766974655F6B696E6460206973206E756C6C2920616E64202860696E766974655F62696E64696E6760206973206E756C6C2920616E6420286069737375655F64696765737460206973206E756C6C2920616E64202860696E766974655F656D61696C60206973206E756C6C2920616E64202860657870697265735F617460206973206E756C6C2929206F722028286073746174757360203D205F757466386D62345C2770656E64696E675C272920616E64202860696E766974655F64696765737460206973206E6F74206E756C6C2920616E64202860696E766974655F6B696E6460206973206E6F74206E756C6C2920616E64202860696E766974655F62696E64696E6760206973206E6F74206E756C6C2920616E6420286069737375655F64696765737460206973206E6F74206E756C6C2920616E64202860696E766974655F656D61696C60206973206E6F74206E756C6C2920616E64202860657870697265735F617460206973206E6F74206E756C6C292929"],
      ["auth_business_memberships", "auth_business_memberships_receipt", "YES", "28286061636365707465645F69737375655F64696765737460206973206E756C6C29206F7220282860636F6E73756D65645F617460206973206E6F74206E756C6C2920616E6420286069737375655F64696765737460206973206E756C6C2920616E6420286073746174757360203C3E205F757466386D62345C2770656E64696E675C27292929"],
      ["auth_business_memberships", "auth_business_memberships_role_v2", "YES", "2860726F6C656020696E20285F757466386D62345C27425553494E4553535F4F574E45525C272C5F757466386D62345C27425553494E4553535F4D414E414745525C272C5F757466386D62345C27425553494E4553535F5649455745525C272929"],
      ["auth_personal_identities", "auth_personal_identities_chk_1", "YES", "2828636861725F6C656E6774682860656D61696C5F6E6F726D616C697A65646029203E20302920616E64202860656D61696C5F6E6F726D616C697A656460203D207472696D2860656D61696C5F6E6F726D616C697A656460292929"],
      ["auth_personal_identities", "auth_personal_identities_chk_2", "YES", "2828286070617373776F72645F6861736860206973206E756C6C2920616E6420286076657269666965645F617460206973206E756C6C2929206F722028286070617373776F72645F6861736860206973206E6F74206E756C6C2920616E642028636861725F6C656E677468286070617373776F72645F686173686029203D203131362920616E6420286076657269666965645F617460206973206E6F74206E756C6C2920616E6420286076657269666965645F617460203E2030292929"],
],
  },
  columns: {
    fields:
      "TABLE_NAME,ORDINAL_POSITION,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME,GENERATION_EXPRESSION",
    // prettier-ignore
    rows:[
      ["auth_business_memberships", 1, "membership_id", "varchar(191)", "NO", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 2, "actor_subject", "varchar(191)", "NO", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 3, "business_id", "varchar(191)", "NO", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 4, "place_id", "varchar(191)", "NO", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 5, "destination_id", "varchar(191)", "NO", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 6, "role", "varchar(32)", "NO", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 7, "status", "enum('pending','active','revoked','expired')", "NO", "pending", "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 8, "consumed_at", "bigint unsigned", "YES", null, "", null, null, ""],
      ["auth_business_memberships", 9, "invite_kind", "enum('first','additional')", "YES", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 10, "invite_digest", "binary(32)", "YES", null, "", null, null, ""],
      ["auth_business_memberships", 11, "invite_binding", "binary(32)", "YES", null, "", null, null, ""],
      ["auth_business_memberships", 12, "issue_digest", "binary(32)", "YES", null, "", null, null, ""],
      ["auth_business_memberships", 13, "invite_email", "varchar(160)", "YES", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 14, "expires_at", "bigint unsigned", "YES", null, "", null, null, ""],
      ["auth_business_memberships", 15, "issuer_subject", "varchar(191)", "YES", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_business_memberships", 16, "grant_version", "bigint unsigned", "YES", null, "", null, null, ""],
      ["auth_business_memberships", 17, "issue_epoch", "bigint unsigned", "NO", "0", "", null, null, ""],
      ["auth_business_memberships", 18, "accepted_issue_digest", "binary(32)", "YES", null, "", null, null, ""],
      ["auth_personal_identities", 1, "actor_subject", "varchar(191)", "NO", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_personal_identities", 2, "email_normalized", "varchar(160)", "NO", null, "", "utf8mb4", "utf8mb4_0900_bin", ""],
      ["auth_personal_identities", 3, "password_hash", "varchar(116)", "YES", null, "", "ascii", "ascii_bin", ""],
      ["auth_personal_identities", 4, "verified_at", "bigint unsigned", "YES", null, "", null, null, ""],
      ["auth_principal_admin_state", 1, "actor_subject", "varchar(191)", "NO", null, "", "utf8mb4", "utf8mb4_unicode_ci", ""],
      ["auth_principal_admin_state", 2, "status", "enum('active','blocked')", "NO", null, "", "utf8mb4", "utf8mb4_unicode_ci", ""],
      ["auth_principal_admin_state", 3, "role_override", "varchar(64)", "YES", null, "", "utf8mb4", "utf8mb4_unicode_ci", ""],
      ["auth_principal_admin_state", 4, "updated_at", "bigint unsigned", "NO", null, "", null, null, ""],
      ["auth_principal_admin_state", 5, "updated_by", "varchar(191)", "NO", null, "", "utf8mb4", "utf8mb4_unicode_ci", ""],
      ["auth_principal_admin_state", 6, "authority_version", "bigint unsigned", "NO", "1", "", null, null, ""],
],
  },
  indexes: {
    fields:
      "TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,COLLATION,SUB_PART,INDEX_TYPE,IS_VISIBLE,EXPRESSION",
    // prettier-ignore
    rows:[
      ["auth_business_memberships", "PRIMARY", 0, 1, "membership_id", "A", null, "BTREE", "YES", null],
      ["auth_business_memberships", "auth_owner_context", 0, 1, "actor_subject", "A", null, "BTREE", "YES", null],
      ["auth_business_memberships", "auth_owner_context", 0, 2, "business_id", "A", null, "BTREE", "YES", null],
      ["auth_business_memberships", "auth_owner_context", 0, 3, "place_id", "A", null, "BTREE", "YES", null],
      ["auth_business_memberships", "auth_owner_context", 0, 4, "destination_id", "A", null, "BTREE", "YES", null],
      ["auth_business_memberships", "invite_digest", 0, 1, "invite_digest", "A", null, "BTREE", "YES", null],
      ["auth_business_memberships", "pending_expiry", 1, 1, "status", "A", null, "BTREE", "YES", null],
      ["auth_business_memberships", "pending_expiry", 1, 2, "expires_at", "A", null, "BTREE", "YES", null],
      ["auth_personal_identities", "PRIMARY", 0, 1, "actor_subject", "A", null, "BTREE", "YES", null],
      ["auth_personal_identities", "email_normalized", 0, 1, "email_normalized", "A", null, "BTREE", "YES", null],
      ["auth_principal_admin_state", "PRIMARY", 0, 1, "actor_subject", "A", null, "BTREE", "YES", null],
      ["auth_principal_admin_state", "idx_auth_principal_admin_state_status", 1, 1, "status", "A", null, "BTREE", "YES", null],
      ["auth_principal_admin_state", "idx_auth_principal_admin_state_status", 1, 2, "updated_at", "A", null, "BTREE", "YES", null],
],
  },
};

function poolFactory(
  closed,
  { missingTableDomain = null, mutate = () => {} } = {},
) {
  return (_databaseUrl, domain) => ({
    async query(sql) {
      const source = String(sql);
      if (domain.name === "auth") {
        for (const [kind, { fields, rows }] of Object.entries(authMetadata)) {
          const projection =
            kind === "checks"
              ? "SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,HEX(c.CHECK_CLAUSE) AS CHECK_CLAUSE_HEX"
              : "SELECT " + fields;
          if (!source.startsWith(projection)) continue;
          const data = rows.map((values) =>
            Object.fromEntries(
              fields.split(",").map((field, i) => [field, values[i]]),
            ),
          );
          mutate(kind, data);
          return [data, []];
        }
      }
      if (source.includes("SELECT DATABASE() AS database_name")) {
        return [
          [
            {
              database_name: domain.schema,
              current_user_name: domain.schema,
            },
          ],
          [],
        ];
      }
      if (
        source.includes("information_schema.TABLES") &&
        source.includes("ENGINE AS engine")
      ) {
        const tables =
          domain.name === missingTableDomain
            ? domain.expectedTables.slice(1)
            : domain.expectedTables;
        const entries = tables.map((table_name) => ({
          table_name,
          engine: "InnoDB",
        }));
        if (domain.name === "auth") mutate("tables", entries);
        return [entries, []];
      }
      if (
        source.includes("information_schema.TABLES") &&
        source.includes("TABLE_CONSTRAINTS") &&
        source.includes("PRIMARY KEY")
      ) {
        return [[], []];
      }
      if (source.includes("information_schema.COLUMNS")) {
        const rows = [];
        for (const [table, scope] of Object.entries(
          canonicalProductionScopePolicy[domain.name],
        )) {
          if (scope.includes("destination")) {
            rows.push({ table_name: table, column_name: "destination_id" });
          }
          if (scope.includes("business")) {
            rows.push({ table_name: table, column_name: "business_id" });
          }
          if (scope.includes("tenant")) {
            rows.push({ table_name: table, column_name: "tenant_id" });
          }
        }
        if (domain.name === "auth") mutate("scope", rows);
        return [rows, []];
      }
      if (source.includes("information_schema.STATISTICS")) {
        return [[{ count: domain.expectedTables.length }], []];
      }
      if (
        source.includes("information_schema.TABLE_CONSTRAINTS") &&
        source.includes("FOREIGN KEY")
      ) {
        return [[{ count: 0 }], []];
      }
      return [[], []];
    },
    async execute(sql) {
      if (
        domain.name === "destinations" &&
        String(sql).includes("FROM destinations")
      ) {
        return [[{ count: 1 }], []];
      }
      return [[], []];
    },
    async end() {
      closed.push(domain.name);
    },
  });
}

test("canonical map covers thirteen bounded domains with materialized tables", () => {
  assert.equal(canonicalProductionDomains.length, 13);
  assert.deepEqual(
    canonicalProductionDomains.map((domain) => domain.name),
    [
      "auth",
      "audit",
      "destinations",
      "content",
      "business",
      "ordering",
      "financial",
      "ticketing",
      "notifications",
      "affiliates",
      "analytics",
      "crm",
      "commerce",
    ],
  );
  assert.equal(
    canonicalProductionDomains.find((domain) => domain.name === "business")
      .expectedTables.length,
    16,
  );
  assert.ok(
    canonicalProductionDomains
      .find((domain) => domain.name === "financial")
      .expectedTables.includes("financial_settlements"),
  );
});

test("runs every canonical applier, validates structure, seeds once, and closes every pool", async () => {
  const events = [];
  const closed = [];
  const result = await runProductionDatabasePredeploy({
    environment: environment(),
    dependencies: dependencies(events),
    poolFactory: poolFactory(closed),
  });

  assert.equal(result.status, "pass");
  assert.equal(result.expectedSha, "a".repeat(40));
  assert.equal(result.renderGitCommit, "a".repeat(40));
  assert.equal(result.domains.length, 13);
  assert.equal(result.canonicalDestination, "morro-de-sao-paulo");
  assert.equal(
    result.domains.find((domain) => domain.domain === "destinations")
      .canonicalDestinationCount,
    1,
  );
  assert.deepEqual(
    closed,
    canonicalProductionDomains.map((domain) => domain.name),
  );
  for (const expected of [
    "business-place",
    "business-osm",
    "business-catalog",
    "business-media",
    "content-legacy-markers",
    "business-legacy-markers",
    "ordering-m151",
    "ordering-ticketing",
    "ordering-restaurant",
    "financial-m145",
    "financial-provider-m146",
    "financial-settlement-m146",
    "ticketing-public",
    "affiliates-m154",
    "affiliates-m155",
    "crm-m155",
    "crm-commerce",
  ]) {
    assert.ok(events.includes(expected), expected);
  }
});

test("fails closed when an expected canonical table is absent", async () => {
  const closed = [];
  await assert.rejects(
    runProductionDatabasePredeploy({
      environment: environment(),
      dependencies: dependencies([]),
      poolFactory: poolFactory(closed, { missingTableDomain: "business" }),
    }),
    /PRODUCTION_DATABASE_EXPECTED_TABLE_MISSING_BUSINESS/u,
  );
  assert.ok(closed.includes("business"));
});

test("rejects a broad or wrong domain owner before connecting", async () => {
  const value = environment();
  const url = new URL(value.BUSINESS_DATABASE_URL);
  url.username = "morro_app";
  value.BUSINESS_DATABASE_URL = url.toString();

  await assert.rejects(
    runProductionDatabasePredeploy({
      environment: value,
      dependencies: dependencies([]),
      poolFactory() {
        throw new Error("pool must not be created");
      },
    }),
    /PRODUCTION_DATABASE_OWNER_INVALID_BUSINESS/u,
  );
});

test("rejects stale exact-head execution", async () => {
  await assert.rejects(
    runProductionDatabasePredeploy({
      environment: environment({ EXPECTED_SHA: "b".repeat(40) }),
      dependencies: dependencies([]),
      poolFactory() {
        throw new Error("pool must not be created");
      },
    }),
    /PRODUCTION_DATABASE_BOOTSTRAP_SHA_MISMATCH/u,
  );
});

test("requires explicit expected SHA and exact Render source identity", async () => {
  const missingExpected = environment();
  delete missingExpected.EXPECTED_SHA;
  await assert.rejects(
    runProductionDatabasePredeploy({
      environment: missingExpected,
      dependencies: dependencies([]),
      poolFactory() {
        throw new Error("pool must not be created");
      },
    }),
    /EXPECTED_SHA_REQUIRED/u,
  );

  await assert.rejects(
    runProductionDatabasePredeploy({
      environment: environment({ RENDER_GIT_COMMIT: "b".repeat(40) }),
      dependencies: dependencies([]),
      poolFactory() {
        throw new Error("pool must not be created");
      },
    }),
    /PRODUCTION_DATABASE_BOOTSTRAP_SHA_MISMATCH/u,
  );
});

test("fails closed when a scoped table loses its canonical tenant column", async () => {
  const closed = [];
  const baseFactory = poolFactory(closed);
  await assert.rejects(
    runProductionDatabasePredeploy({
      environment: environment(),
      dependencies: dependencies([]),
      poolFactory(databaseUrl, domain) {
        const pool = baseFactory(databaseUrl, domain);
        if (domain.name !== "business") return pool;
        const originalQuery = pool.query.bind(pool);
        pool.query = async (sql) => {
          const [rows, metadata] = await originalQuery(sql);
          if (String(sql).includes("information_schema.COLUMNS")) {
            return [
              rows.filter(
                (row) =>
                  !(
                    row.table_name === "business_places" &&
                    row.column_name === "destination_id"
                  ),
              ),
              metadata,
            ];
          }
          return [rows, metadata];
        };
        return pool;
      },
    }),
    /PRODUCTION_DATABASE_SCOPE_POLICY_MISMATCH_BUSINESS_BUSINESS_PLACES/u,
  );
});

for (const [name, target, change, expected] of [
  [
    "wrong name",
    "checks",
    (rows) => {
      rows[0].CONSTRAINT_NAME += "x";
    },
  ],
  [
    "unenforced",
    "checks",
    (rows) => {
      rows[1].ENFORCED = "NO";
    },
  ],
  [
    "removed escape",
    "checks",
    (rows) => {
      rows[0].CHECK_CLAUSE_HEX = rows[0].CHECK_CLAUSE_HEX.replace("5C27", "27");
    },
  ],
  [
    "odd hex",
    "checks",
    (rows) => {
      rows[0].CHECK_CLAUSE_HEX += "A";
    },
  ],
  [
    "non-string hex",
    "checks",
    (rows) => {
      rows[0].CHECK_CLAUSE_HEX = Buffer.from(rows[0].CHECK_CLAUSE_HEX);
    },
  ],
  [
    "duplicate",
    "checks",
    (rows) => {
      rows[1] = rows[0];
    },
  ],
  ["missing", "checks", (rows) => rows.pop()],
  ["wrong order", "checks", (rows) => rows.reverse()],
  [
    "authority_version numeric default",
    "columns",
    (rows) => {
      rows.find((r) => r.COLUMN_NAME === "authority_version").COLUMN_DEFAULT =
        1;
    },
    /AUTH_COLUMNS_INVALID/u,
  ],
  [
    "authority_version wrong default",
    "columns",
    (rows) => {
      rows.find((r) => r.COLUMN_NAME === "authority_version").COLUMN_DEFAULT =
        "2";
    },
    /AUTH_COLUMNS_INVALID/u,
  ],
  [
    "identity collation",
    "columns",
    (rows) => {
      rows.find((r) => r.COLUMN_NAME === "password_hash").COLLATION_NAME = null;
    },
    /AUTH_COLUMNS_INVALID/u,
  ],
  [
    "membership column order",
    "columns",
    (rows) => {
      rows[0].ORDINAL_POSITION = 2;
    },
    /AUTH_COLUMNS_INVALID/u,
  ],
  [
    "invisible index",
    "indexes",
    (rows) => {
      rows[0].IS_VISIBLE = "NO";
    },
    /AUTH_INDEXES_INVALID/u,
  ],
  [
    "nonunique email",
    "indexes",
    (rows) => {
      rows.find((r) => r.INDEX_NAME === "email_normalized").NON_UNIQUE = 1;
    },
    /AUTH_INDEXES_INVALID/u,
  ],
  [
    "duplicate replacing a table at constant count",
    "tables",
    (rows) => {
      rows[1] = rows[0];
    },
    /EXPECTED_TABLE_MISSING_AUTH/u,
  ],
  [
    "wrong scope",
    "scope",
    (rows) => {
      rows.splice(
        rows.findIndex(
          (r) =>
            r.table_name === "auth_business_memberships" &&
            r.column_name === "business_id",
        ),
        1,
      );
    },
    /SCOPE_POLICY_MISMATCH_AUTH_AUTH_BUSINESS_MEMBERSHIPS/u,
  ],
]) {
  test("Auth metadata rejects " + name, async () => {
    const closed = [];
    await assert.rejects(
      runProductionDatabasePredeploy({
        environment: environment(),
        dependencies: dependencies([]),
        poolFactory: poolFactory(closed, {
          mutate(kind, rows) {
            if (kind === target) change(rows);
          },
        }),
      }),
      expected ?? /AUTH_CHECKS_INVALID/u,
    );
    assert.deepEqual(closed, ["auth"]);
  });
}
