import { describe, expect, it, vi } from "vitest";

import { createAdminAuditRuntime } from "./admin-audit-runtime.mjs";

describe("Control Center audit runtime", () => {
  it("uses bounded runtime projection outside production when no database is configured", async () => {
    const runtime = createAdminAuditRuntime({
      getEnvironmentValue(key) {
        return key === "NODE_ENV" ? "development" : "";
      },
    });

    expect(await runtime.start()).toBe(true);
    expect(runtime.durability()).toBe("runtime-projection-only");
    expect(runtime.readinessCheck()).toMatchObject({
      status: "warn",
      critical: false,
    });

    await runtime.append({
      action: "test.read",
      result: "success",
    });
    expect(await runtime.list(10)).toHaveLength(1);

    await runtime.stop();
  });

  it("fails closed in production without durable audit persistence", async () => {
    const runtime = createAdminAuditRuntime({
      getEnvironmentValue(key) {
        return key === "NODE_ENV" ? "production" : "";
      },
    });

    expect(await runtime.start()).toBe(false);
    expect(runtime.readinessCheck()).toMatchObject({
      status: "fail",
      critical: true,
      detail: "CONTROL_CENTER_AUDIT_DATABASE_URL_REQUIRED",
    });
    await expect(
      runtime.append({ action: "test.mutation", result: "attempt" }),
    ).rejects.toThrow("CONTROL_CENTER_AUDIT_DURABILITY_REQUIRED");
  });

  it("uses the MySQL-backed store when a database is configured", async () => {
    const append = vi.fn().mockResolvedValue(undefined);
    const list = vi.fn().mockResolvedValue([{ id: "1" }]);
    const end = vi.fn().mockResolvedValue(undefined);
    const applyControlCenterAuditSchema = vi.fn().mockResolvedValue(undefined);
    const pool = { end };

    class Store {
      append = append;
      list = list;
    }

    const runtime = createAdminAuditRuntime({
      getEnvironmentValue(key) {
        if (key === "NODE_ENV") return "production";
        if (key === "CONTROL_CENTER_AUDIT_DATABASE_URL") {
          return "mysql://audit.invalid/control_center";
        }
        return "";
      },
      async loadRuntime() {
        return {
          createAnalyticsMySqlPool() {
            return pool;
          },
          applyControlCenterAuditSchema,
          MySqlControlCenterAuditStore: Store,
        };
      },
    });

    expect(await runtime.start()).toBe(true);
    expect(runtime.durability()).toBe("mysql-append-only");
    expect(runtime.readinessCheck()).toMatchObject({
      status: "pass",
      critical: true,
    });

    await runtime.append({ action: "test.mutation", result: "success" });
    expect(append).toHaveBeenCalledTimes(1);
    expect(await runtime.list(20)).toEqual([{ id: "1" }]);

    await runtime.stop();
    expect(end).toHaveBeenCalledTimes(1);
  });
});

it("borrows only the verified staging Auth writer without owning its transaction", async () => {
  const dbUrl = "mysql://auth_fixture@db.invalid/auth_fixture";
  const env = {
    NODE_ENV: "production",
    RENDER_SERVICE_NAME: "morro-digital-v2-staging",
    CONTROL_CENTER_AUDIT_DATABASE_URL: dbUrl,
    AUTH_DATABASE_URL: dbUrl,
    STAGING_AUTH_DATABASE_NAME: "auth_fixture",
    STAGING_AUTH_DATABASE_USER: "auth_fixture",
  };
  const appendOn = vi.fn().mockResolvedValue(undefined);
  const append = vi.fn().mockResolvedValue(undefined);
  const pool = { end: vi.fn().mockResolvedValue(undefined) };
  class Store {
    static appendOn = appendOn;
    append = append;
  }
  const runtime = createAdminAuditRuntime({
    getEnvironmentValue: (key) => env[key] ?? "",
    async loadRuntime() {
      return {
        createAnalyticsMySqlPool: () => pool,
        applyControlCenterAuditSchema: vi.fn().mockResolvedValue(undefined),
        MySqlControlCenterAuditStore: Store,
      };
    },
  });
  const identity = {
    database_name: "auth_fixture",
    principal: "auth_fixture@%",
  };
  const connection = {
    execute: vi.fn().mockResolvedValue([[identity]]),
    beginTransaction: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    destroy: vi.fn(),
  };
  const entry = { action: "test.owner-access", result: "success" };
  const deny = (c = connection) =>
    expect(runtime.appendOn(c, entry)).rejects.toThrow(
      "CONTROL_CENTER_AUDIT_TRANSACTION_UNAVAILABLE",
    );
  await deny();
  await runtime.start();
  await deny(pool);
  env.RENDER_SERVICE_NAME = "other-service";
  await deny();
  env.RENDER_SERVICE_NAME = "morro-digital-v2-staging";
  env.AUTH_DATABASE_URL = "mysql://different@db.invalid/auth_fixture";
  await deny();
  env.AUTH_DATABASE_URL = dbUrl;
  connection.execute.mockResolvedValueOnce([
    [{ ...identity, principal: "other@%" }],
  ]);
  await deny();
  connection.execute.mockResolvedValueOnce([
    [{ ...identity, database_name: "other" }],
  ]);
  await deny();
  connection.execute.mockImplementationOnce(async () => {
    env.RENDER_SERVICE_NAME = "other-service";
    return [[identity]];
  });
  await deny();
  env.RENDER_SERVICE_NAME = "morro-digital-v2-staging";
  expect(appendOn).not.toHaveBeenCalled();
  expect(await runtime.appendOn(connection, entry)).toBe(true);
  expect(connection.execute).toHaveBeenLastCalledWith(
    "SELECT DATABASE() AS database_name, CURRENT_USER() AS principal",
  );
  expect(appendOn).toHaveBeenCalledTimes(1);
  expect(appendOn).toHaveBeenCalledWith(connection, entry);
  appendOn.mockRejectedValueOnce(new Error("fixture borrowed write failure"));
  await expect(runtime.appendOn(connection, entry)).rejects.toThrow(
    "fixture borrowed write failure",
  );
  expect(append).not.toHaveBeenCalled();
  for (const method of ["beginTransaction", "commit", "rollback", "destroy"]) {
    expect(connection[method]).not.toHaveBeenCalled();
  }
  await runtime.stop();
  expect(await runtime.list()).toEqual([]);
  await deny();
});
