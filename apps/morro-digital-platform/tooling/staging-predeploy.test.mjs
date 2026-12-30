import { describe, expect, it, vi } from "vitest";

import {
  runStagingPredeploy,
  stagingPaymentsDisabled,
} from "./staging-predeploy.mjs";

function successfulSpawn(calls) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    const listeners = new Map();
    queueMicrotask(() => listeners.get("exit")?.(0, null));
    return {
      once(event, listener) {
        listeners.set(event, listener);
        return this;
      },
    };
  };
}

describe("staging predeploy", () => {
  it("runs auth, payments, commercial draft backfill and invariant verification in order", async () => {
    const calls = [];
    const result = await runStagingPredeploy({
      preflightBusiness: async () => {},
      environment: {
        RENDER_SERVICE_NAME: "morro-digital-v2-staging",
      },
      spawnImpl: successfulSpawn(calls),
    });

    expect(calls).toHaveLength(12);
    expect(calls[0]?.args).toEqual(["tooling/render/staging-auth-migrate.mjs"]);
    expect(calls[1]?.args).toEqual([
      "apps/morro-digital-platform/tooling/payments-migrate.mjs",
    ]);
    expect(calls[2]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-place-backfill.mjs",
      "--apply",
    ]);
    expect(calls[3]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-draft-verify.mjs",
    ]);
    expect(calls[4]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-media-backfill.mjs",
      "--apply",
    ]);
    expect(calls[5]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-media-backfill.mjs",
    ]);
    expect(calls[6]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-description-backfill.mjs",
      "--apply",
    ]);
    expect(calls[7]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-description-backfill.mjs",
      "--verify",
    ]);
    expect(calls[8]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-cutover-audit.mjs",
    ]);
    expect(calls[9]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-publication-batch.mjs",
      "--apply",
    ]);
    expect(calls[10]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-publication-batch.mjs",
      "--verify",
    ]);
    expect(calls[11]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-cutover-audit.mjs",
    ]);
    expect(result).toEqual({
      contract: "MORRO-STAGING-PREDEPLOY",
      status: "pass",
      steps: [
        "auth-migrate",
        "payments-migrate",
        "legacy-commercial-draft-backfill",
        "legacy-commercial-draft-verify",
        "legacy-commercial-media-backfill-apply",
        "legacy-commercial-media-backfill-verify",
        "legacy-commercial-description-backfill-apply",
        "legacy-commercial-description-backfill-verify",
        "legacy-commercial-cutover-audit-pre-batch",
        "legacy-commercial-publication-batch-apply",
        "legacy-commercial-publication-batch-verify",
        "legacy-commercial-cutover-audit-post-batch",
      ],
    });
  });

  it("fails closed outside canonical staging", async () => {
    await expect(
      runStagingPredeploy({
        preflightBusiness: async () => {},
        environment: {
          RENDER_SERVICE_NAME: "morro-digital-v2",
        },
        spawnImpl: vi.fn(),
      }),
    ).rejects.toThrow(/STAGING_PREDEPLOY_SERVICE_DENIED/u);
  });

  it("does not start later steps when an earlier step fails", async () => {
    const calls = [];
    const spawnImpl = (command, args, options) => {
      calls.push({ command, args, options });
      const listeners = new Map();
      queueMicrotask(() => listeners.get("exit")?.(1, null));
      return {
        once(event, listener) {
          listeners.set(event, listener);
          return this;
        },
      };
    };

    await expect(
      runStagingPredeploy({
        preflightBusiness: async () => {},
        environment: {
          RENDER_SERVICE_NAME: "morro-digital-v2-staging",
        },
        spawnImpl,
      }),
    ).rejects.toThrow(/STAGING_PREDEPLOY_STEP_FAILED/u);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(["tooling/render/staging-auth-migrate.mjs"]);
  });
});

const off = {
  RENDER_SERVICE_NAME: "morro-digital-v2-staging",
  PAYMENTS_PROVIDER_MODE: "mercado_pago",
  MERCADO_PAGO_CHECKOUT_MODE: "test",
  MERCADO_PAGO_TEST_CREDENTIALS_CONFIRMED: "false",
  STAGING_PAYMENTS_ACCEPTANCE_ENABLED: "false",
  STAGING_PAYMENTS_PROVIDER_ACCEPTANCE_AUTORUN: "false",
};
const disabledEnvironment = {
  ...off,
  STAGING_MYSQL_HOSTPORT: "mysql.invalid:3306",
  STAGING_ORDERING_DATABASE_PASSWORD: "fixture@ordering",
  STAGING_FINANCIAL_DATABASE_PASSWORD: "fixture@financial",
  ORDERING_DATABASE_URL:
    "mysql://morro_ordering:fixture%40ordering@mysql.invalid:3306/morro_ordering_staging",
  FINANCIAL_DATABASE_URL:
    "mysql://morro_financial:fixture%40financial@mysql.invalid:3306/morro_financial_staging",
};

function schemaFixture() {
  const identity = (user) => ({
    ready: 1,
    db_name: user + "_staging",
    db_user: user + "@%",
  });
  const tables = (names) =>
    names.split(" ").map((name) => ({ name, engine: "InnoDB" }));
  const ordering = tables(
    "ordering_orders ordering_checkout_access ordering_subscriptions ordering_subscription_renewal_intents ordering_ticketing_reservation_bindings",
  );
  const financial = tables(
    "financial_payments financial_payment_idempotency financial_ledger_transactions financial_ledger_postings financial_provider_events financial_payment_results financial_refund_requests financial_reconciliation_runs financial_reconciliation_findings financial_reconciliation_run_findings",
  );
  const column = {
    kind: "enum('business_onboarding','ticketing_reservation','restaurant_reservation')",
    nullable: "NO",
  };
  const order = identity("morro_ordering"),
    finance = identity("morro_financial");
  const results = [[order], ordering, [column], [finance], financial];
  const query = vi.fn(async () => [results.shift()]);
  const end = vi.fn(async () => undefined);
  const connect = vi.fn(async () => ({ query, end }));
  return { order, finance, ordering, financial, column, query, connect, end };
}

describe("explicit staging payments shutdown", () => {
  it("requires the literal opt-out and no production authorization", () => {
    expect(stagingPaymentsDisabled(off)).toBe(true);
    expect(
      stagingPaymentsDisabled({
        ...off,
        MERCADO_PAGO_PRODUCTION_CREDENTIALS_CONFIRMED: "false",
      }),
    ).toBe(true);
    for (const [key, value] of Object.entries(off)) {
      for (const malformed of [
        undefined,
        null,
        false,
        "",
        value + " ",
        value.toUpperCase(),
        "true",
      ]) {
        expect(stagingPaymentsDisabled({ ...off, [key]: malformed })).toBe(
          false,
        );
      }
    }
    for (const key of [
      "MERCADO_PAGO_PRODUCTION_CREDENTIALS_CONFIRMED",
      "MERCADO_PAGO_PRODUCTION_AUTHORIZATION_ID",
    ]) {
      for (const value of ["true", "", false, null, "approval"])
        expect(stagingPaymentsDisabled({ ...off, [key]: value })).toBe(false);
    }
  });
  it("verifies identities, both table sets and bridge via SELECT without launching the migrator", async () => {
    const f = schemaFixture(),
      calls = [];
    const result = await runStagingPredeploy({
      preflightBusiness: async () => {},
      environment: disabledEnvironment,
      spawnImpl: successfulSpawn(calls),
      connect: f.connect,
    });
    expect(calls).toHaveLength(11);
    expect(JSON.stringify(calls.map((c) => c.args))).not.toContain(
      "payments-migrate",
    );
    expect(result).toMatchObject({
      "payments-migrate": "skipped-provider-disabled",
      schema: "verified",
      status: "pass",
    });
    expect(result).not.toHaveProperty("providerIdentity");
    expect(result.steps[1]).toBe("payments-schema-readonly");
    expect(f.connect.mock.calls).toEqual([
      [disabledEnvironment.ORDERING_DATABASE_URL],
      [disabledEnvironment.FINANCIAL_DATABASE_URL],
    ]);
    expect(f.end).toHaveBeenCalledTimes(2);
    expect(f.query).toHaveBeenCalledTimes(5);
    for (const index of [0, 3])
      expect(f.query.mock.calls[index][0]).toContain(
        "CURRENT_USER() AS db_user",
      );
    for (const [index, expected] of [
      [1, f.ordering],
      [4, f.financial],
    ]) {
      const [sql, [names]] = f.query.mock.calls[index];
      expect(sql).toContain("TABLE_NAME IN (?)");
      expect([...names].sort()).toEqual(expected.map((row) => row.name).sort());
    }
    for (const [sql] of f.query.mock.calls)
      expect(sql).toMatch(/^SELECT [^;]+$/u);
  });
  it("accepts legitimate additional restaurant and subscription tables", async () => {
    const f = schemaFixture();
    f.ordering.push({
      name: "ordering_restaurant_reservation_bindings",
      engine: "InnoDB",
    });
    f.financial.push({
      name: "financial_provider_subscriptions",
      engine: "InnoDB",
    });
    await expect(
      runStagingPredeploy({
        preflightBusiness: async () => {},
        environment: {
          ...disabledEnvironment,
          PAYMENTS_SUBSCRIPTIONS_ENABLED: "true",
        },
        spawnImpl: successfulSpawn([]),
        connect: f.connect,
      }),
    ).resolves.toMatchObject({ schema: "verified" });
  });
  it("rejects target drift before opening either connection", async () => {
    for (const url of [
      undefined,
      disabledEnvironment.ORDERING_DATABASE_URL,
      disabledEnvironment.FINANCIAL_DATABASE_URL + "?multipleStatements=true",
      disabledEnvironment.FINANCIAL_DATABASE_URL.replace(
        "mysql.invalid",
        "other.invalid",
      ),
    ]) {
      const f = schemaFixture();
      await expect(
        runStagingPredeploy({
          preflightBusiness: async () => {},
          environment: { ...disabledEnvironment, FINANCIAL_DATABASE_URL: url },
          spawnImpl: successfulSpawn([]),
          connect: f.connect,
        }),
      ).rejects.toThrow("STAGING_PAYMENTS_SCHEMA_UNVERIFIED");
      expect(f.connect).not.toHaveBeenCalled();
    }
  });
  it("rejects missing or mismatched scoped passwords and a non-staging port before connecting", async () => {
    for (const override of [
      { STAGING_ORDERING_DATABASE_PASSWORD: undefined },
      { STAGING_FINANCIAL_DATABASE_PASSWORD: "" },
      {
        STAGING_FINANCIAL_DATABASE_PASSWORD:
          disabledEnvironment.STAGING_ORDERING_DATABASE_PASSWORD,
      },
      {
        ORDERING_DATABASE_URL:
          disabledEnvironment.ORDERING_DATABASE_URL.replace(
            ":fixture%40ordering",
            "",
          ),
      },
      {
        FINANCIAL_DATABASE_URL:
          disabledEnvironment.FINANCIAL_DATABASE_URL.replace(
            "fixture%40financial",
            "%GG",
          ),
      },
      {
        STAGING_MYSQL_HOSTPORT: "mysql.invalid:3307",
        ORDERING_DATABASE_URL:
          disabledEnvironment.ORDERING_DATABASE_URL.replace(":3306", ":3307"),
        FINANCIAL_DATABASE_URL:
          disabledEnvironment.FINANCIAL_DATABASE_URL.replace(":3306", ":3307"),
      },
    ]) {
      const f = schemaFixture();
      await expect(
        runStagingPredeploy({
          preflightBusiness: async () => {},
          environment: { ...disabledEnvironment, ...override },
          spawnImpl: successfulSpawn([]),
          connect: f.connect,
        }),
      ).rejects.toThrow(/^STAGING_PAYMENTS_SCHEMA_UNVERIFIED$/u);
      expect(f.connect).not.toHaveBeenCalled();
    }
  });
  it("stops before backfills on schema drift, connection or readiness failure", async () => {
    for (const drift of [
      (f) => (f.order.db_name = "other"),
      (f) => (f.finance.db_user = "other"),
      (f) => (f.finance.db_user = "morro_financial@localhost"),
      (f) => (f.finance.ready = 0),
      (f) => f.ordering.push({ ...f.ordering[0] }),
      (f) => f.financial.pop(),
      (f) => (f.ordering[0].engine = "MyISAM"),
      (f) => (f.financial[1].name = "other"),
      (f) => (f.column.nullable = "YES"),
      (f) => (f.column.kind = "enum('business_onboarding')"),
      (f) => f.query.mockRejectedValueOnce(new Error("internal diagnostic")),
    ]) {
      const f = schemaFixture(),
        calls = [];
      drift(f);
      await expect(
        runStagingPredeploy({
          preflightBusiness: async () => {},
          environment: disabledEnvironment,
          spawnImpl: successfulSpawn(calls),
          connect: f.connect,
        }),
      ).rejects.toThrow(/^STAGING_PAYMENTS_SCHEMA_UNVERIFIED$/u);
      expect(calls).toHaveLength(1);
      expect(f.end.mock.calls.length).toBe(f.connect.mock.calls.length);
    }
  });
});
