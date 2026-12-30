import { spawn } from "node:child_process";

export function stagingPaymentsDisabled(env) {
  return (
    env.RENDER_SERVICE_NAME === "morro-digital-v2-staging" &&
    env.PAYMENTS_PROVIDER_MODE === "mercado_pago" &&
    env.MERCADO_PAGO_CHECKOUT_MODE === "test" &&
    env.MERCADO_PAGO_TEST_CREDENTIALS_CONFIRMED === "false" &&
    env.STAGING_PAYMENTS_ACCEPTANCE_ENABLED === "false" &&
    env.STAGING_PAYMENTS_PROVIDER_ACCEPTANCE_AUTORUN === "false" &&
    env.MERCADO_PAGO_PRODUCTION_AUTHORIZATION_ID === undefined &&
    (env.MERCADO_PAGO_PRODUCTION_CREDENTIALS_CONFIRMED === undefined ||
      env.MERCADO_PAGO_PRODUCTION_CREDENTIALS_CONFIRMED === "false")
  );
}

const requiredTables = {
  ordering: [
    "ordering_orders",
    "ordering_checkout_access",
    "ordering_subscriptions",
    "ordering_subscription_renewal_intents",
    "ordering_ticketing_reservation_bindings",
  ],
  financial: [
    "financial_payment_idempotency",
    "financial_payments",
    "financial_ledger_transactions",
    "financial_ledger_postings",
    "financial_provider_events",
    "financial_payment_results",
    "financial_refund_requests",
    "financial_reconciliation_runs",
    "financial_reconciliation_findings",
    "financial_reconciliation_run_findings",
  ],
};

function schemaGuard(valid) {
  if (!valid) throw new Error("STAGING_PAYMENTS_SCHEMA_UNVERIFIED");
}

async function connectReadOnly(url) {
  const mysql = await import("mysql2/promise");
  return mysql.createConnection(url);
}

async function verifyBusinessSchema(env, connect) {
  try {
    const raw = env.BUSINESS_DATABASE_URL;
    const url = new URL(raw);
    const password = decodeURIComponent(url.password);
    if (
      url.protocol !== "mysql:" ||
      url.host !== env.STAGING_MYSQL_HOSTPORT ||
      url.port !== "3306" ||
      !password.trim() ||
      password !== env.STAGING_BUSINESS_DATABASE_PASSWORD ||
      url.username !== "morro_business" ||
      url.pathname !== "/morro_business_staging" ||
      raw !== url.href ||
      raw.includes("?") ||
      raw.includes("#")
    )
      throw new Error();
    const db = await connect(raw);
    try {
      const [[identity]] = await db.query(
        "SELECT DATABASE() AS db, CURRENT_USER() AS principal",
      );
      if (
        identity.db !== "morro_business_staging" ||
        identity.principal !== "morro_business@%"
      )
        throw new Error();
      const { verifyOsmLinkSchema } =
        await import("./place-platform-runtime.mjs");
      await verifyOsmLinkSchema(db);
    } finally {
      await db.end();
    }
  } catch {
    throw new Error("STAGING_BUSINESS_SCHEMA_UNVERIFIED");
  }
}

async function verifyPaymentSchemas(env, connect) {
  try {
    const targets = Object.entries(requiredTables).map(([domain, tables]) => {
      const user = "morro_" + domain;
      const database = user + "_staging";
      const raw = env[domain.toUpperCase() + "_DATABASE_URL"];
      const url = new URL(raw);
      const password = decodeURIComponent(url.password);
      schemaGuard(
        url.protocol === "mysql:" &&
          url.host === env.STAGING_MYSQL_HOSTPORT &&
          url.port === "3306" &&
          password.trim() !== "" &&
          password ===
            env["STAGING_" + domain.toUpperCase() + "_DATABASE_PASSWORD"] &&
          url.username === user &&
          url.pathname === "/" + database &&
          raw === url.href &&
          !raw.includes("?") &&
          !raw.includes("#"),
      );
      return { raw, user, database, tables, domain };
    });
    for (const { raw, user, database, tables, domain } of targets) {
      const db = await connect(raw);
      try {
        const [identity] = await db.query(
          "SELECT 1 AS ready, DATABASE() AS db_name, CURRENT_USER() AS db_user",
        );
        schemaGuard(
          identity.length === 1 &&
            identity[0].ready === 1 &&
            identity[0].db_name === database &&
            identity[0].db_user === user + "@%",
        );
        const [rows] = await db.query(
          "SELECT TABLE_NAME AS name, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME IN (?)",
          [tables],
        );
        schemaGuard(
          tables.every((name) => {
            const matches = rows.filter((row) => row.name === name);
            return matches.length === 1 && matches[0].engine === "InnoDB";
          }),
        );
        if (domain === "ordering") {
          const [columns] = await db.query(
            "SELECT COLUMN_TYPE AS kind, IS_NULLABLE AS nullable FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='ordering_orders' AND COLUMN_NAME='source_kind'",
          );
          schemaGuard(
            columns.length === 1 &&
              columns[0].kind ===
                "enum('business_onboarding','ticketing_reservation','restaurant_reservation')" &&
              columns[0].nullable === "NO",
          );
        }
      } finally {
        await db.end();
      }
    }
  } catch {
    throw new Error("STAGING_PAYMENTS_SCHEMA_UNVERIFIED");
  }
}

const STEPS = Object.freeze([
  Object.freeze({
    name: "auth-migrate",
    command: process.execPath,
    args: Object.freeze(["tooling/render/staging-auth-migrate.mjs"]),
  }),
  Object.freeze({
    name: "payments-migrate",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/payments-migrate.mjs",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-draft-backfill",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-place-backfill.mjs",
      "--apply",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-draft-verify",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-draft-verify.mjs",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-media-backfill-apply",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-media-backfill.mjs",
      "--apply",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-media-backfill-verify",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-media-backfill.mjs",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-description-backfill-apply",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-description-backfill.mjs",
      "--apply",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-description-backfill-verify",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-description-backfill.mjs",
      "--verify",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-cutover-audit-pre-batch",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-cutover-audit.mjs",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-publication-batch-apply",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-publication-batch.mjs",
      "--apply",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-publication-batch-verify",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-publication-batch.mjs",
      "--verify",
    ]),
  }),
  Object.freeze({
    name: "legacy-commercial-cutover-audit-post-batch",
    command: process.execPath,
    args: Object.freeze([
      "apps/morro-digital-platform/tooling/legacy-commercial-cutover-audit.mjs",
    ]),
  }),
]);

function runStep(step, spawnImpl, environment) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(step.command, [...step.args], {
      env: environment,
      stdio: "inherit",
    });
    child.once("error", () => {
      reject(new Error("STAGING_PREDEPLOY_STEP_START_FAILED"));
    });
    child.once("exit", (code, signal) => {
      if (code === 0 && signal == null) {
        resolve();
        return;
      }
      reject(new Error("STAGING_PREDEPLOY_STEP_FAILED"));
    });
  });
}

export async function runStagingPredeploy({
  environment = process.env,
  spawnImpl = spawn,
  connect = connectReadOnly,
  preflightBusiness = verifyBusinessSchema,
} = {}) {
  if (
    String(environment.RENDER_SERVICE_NAME ?? "").trim() !==
    "morro-digital-v2-staging"
  ) {
    throw new Error("STAGING_PREDEPLOY_SERVICE_DENIED");
  }

  await preflightBusiness(environment, connect);
  const disabled = stagingPaymentsDisabled(environment);
  const completed = [];
  for (const step of STEPS) {
    if (disabled && step.name === "payments-migrate") {
      await verifyPaymentSchemas(environment, connect);
      completed.push("payments-schema-readonly");
      continue;
    }

    await runStep(step, spawnImpl, environment);
    completed.push(step.name);
  }

  return Object.freeze({
    contract: "MORRO-STAGING-PREDEPLOY",
    status: "pass",
    steps: Object.freeze(completed),
    ...(disabled
      ? { "payments-migrate": "skipped-provider-disabled", schema: "verified" }
      : {}),
  });
}

async function runCli() {
  const result = await runStagingPredeploy();
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const invokedDirectly =
  process.argv[1] &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (invokedDirectly) {
  runCli().catch(() => {
    process.stderr.write("STAGING_PREDEPLOY_FAILED\n");
    process.exitCode = 1;
  });
}
