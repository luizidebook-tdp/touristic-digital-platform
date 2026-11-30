import type { Pool } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import { AffiliateAdminQueryService } from "./affiliate-admin-query-service.js";

const id = "aff_12345678";
const dest = "morro";
const membership = {
  affiliate_id: id,
  account_status: "active",
  membership_id: "m1",
  program_id: "p1",
  destination_id: dest,
  program_status: "active",
  status: "approved",
  financial_onboarding_status: "eligible",
  identity_reference: "PRIVATE_IDENTITY",
};
const conversion = {
  affiliate_id: id,
  program_id: "p1",
  destination_id: dest,
  conversion_id: "c1",
  currency: "BRL",
  eligible_revenue_minor: "5000",
  commission_minor: "500",
  entitlement_status: "earned",
  materialization_state: "accepted",
  payment_confirmed_at: "2026-11-01T12:00:00Z",
  financial_reference: "PRIVATE_FINANCIAL",
};

function fixture(rows = [membership], commercial = [conversion]) {
  const execute = vi
    .fn()
    .mockResolvedValueOnce([rows, []])
    .mockResolvedValueOnce([commercial, []]);
  const connection = {
    execute,
    query: vi.fn().mockResolvedValue([[], []]),
    commit: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
    destroy: vi.fn(),
  };
  const pool = {
    getConnection: vi.fn().mockResolvedValue(connection),
    execute: vi.fn().mockResolvedValue([[{ present: 1 }], []]),
  };
  return {
    service: new AffiliateAdminQueryService(pool as unknown as Pool),
    pool,
    connection,
  };
}

describe("contextual Affiliate admin query boundary", () => {
  it("uses exact membership scope and never interprets membership as permission", async () => {
    const { service, pool } = fixture();
    await expect(service.hasDestinationMembership(id, dest)).resolves.toBe(
      true,
    );
    expect(pool.execute).toHaveBeenCalledWith(
      expect.stringContaining(
        "CAST(m.affiliate_id AS BINARY) = CAST(? AS BINARY)",
      ),
      [id, dest],
    );
    expect(pool.execute.mock.calls[0]?.[0]).toContain(
      "CAST(p.destination_id AS BINARY) = CAST(? AS BINARY)",
    );
    pool.execute.mockResolvedValueOnce([[], []]);
    await expect(service.hasDestinationMembership(id, "other")).resolves.toBe(
      false,
    );
  });

  it("rejects ambiguous identifiers before database access", async () => {
    const { service, pool } = fixture();
    for (const [a, d] of [
      [id + " ", dest],
      [id, dest + " "],
      [id, ""],
      ["", dest],
    ]) {
      await expect(service.hasDestinationMembership(a, d)).rejects.toThrow(
        /AFFILIATE_ADMIN_INVALID_/,
      );
      await expect(service.readDestinationPortal(a, d)).rejects.toThrow(
        /AFFILIATE_ADMIN_INVALID_/,
      );
    }
    expect(pool.execute).not.toHaveBeenCalled();
    expect(pool.getConnection).not.toHaveBeenCalled();
  });

  it("uses one read-only consistent snapshot and emits only a frozen allowlist", async () => {
    const { service, pool, connection } = fixture();
    const result = await service.readDestinationPortal(id, dest);
    expect(connection.query.mock.calls).toEqual([
      ["SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"],
      ["START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY"],
    ]);
    expect(connection.execute).toHaveBeenCalledTimes(2);
    for (const [sql, params] of connection.execute.mock.calls) {
      expect(params).toEqual([id, dest]);
      expect(sql).toContain(
        "CAST(p.destination_id AS BINARY) = CAST(? AS BINARY)",
      );
    }
    expect(connection.execute.mock.calls[1]?.[0]).toContain(
      "CAST(e.affiliate_id AS BINARY) = CAST(c.affiliate_id AS BINARY)",
    );
    expect(connection.execute.mock.calls[1]?.[0]).toContain(
      "CAST(a.order_id AS BINARY) = CAST(c.order_id AS BINARY)",
    );
    expect(pool.execute).not.toHaveBeenCalled();
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.destroy).not.toHaveBeenCalled();
    expect(result?.commercial?.conversions[0]?.commissionMinor).toBe("500");
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result?.commercial?.conversions[0])).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE_|identityReference|financialReference|summaryByCurrency|payout/,
    );
  });

  it("returns no projection when membership is missing", async () => {
    const { service, connection } = fixture([]);
    await expect(service.readDestinationPortal(id, dest)).resolves.toBeNull();
    expect(connection.execute).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it("fails closed for mismatched membership identity", async () => {
    const { service, connection } = fixture([
      { ...membership, destination_id: "other" },
    ]);
    await expect(service.readDestinationPortal(id, dest)).rejects.toThrow(
      "AFFILIATE_PORTAL_IDENTITY_MISMATCH",
    );
    expect(connection.execute).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).not.toHaveBeenCalled();
    expect(connection.destroy).toHaveBeenCalledTimes(1);
  });

  it("rejects mismatched commercial program, tenant, unsafe money and duplicate IDs", async () => {
    for (const rows of [
      [{ ...conversion, program_id: "outside" }],
      [{ ...conversion, affiliate_id: "aff_other123" }],
      [{ ...conversion, destination_id: "other" }],
      [{ ...conversion, commission_minor: "9007199254740992" }],
      [conversion, conversion],
    ]) {
      const { service, connection } = fixture([membership], rows);
      await expect(service.readDestinationPortal(id, dest)).rejects.toThrow(
        "AFFILIATE_PORTAL_IDENTITY_MISMATCH",
      );
      expect(connection.destroy).toHaveBeenCalledTimes(1);
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.release).not.toHaveBeenCalled();
    }
  });

  it("bounds the commercial page without computing a misleading balance", async () => {
    const { service } = fixture(
      [membership],
      Array.from({ length: 51 }, (_, n) => ({
        ...conversion,
        conversion_id: "c" + n,
      })),
    );
    const result = await service.readDestinationPortal(id, dest);
    expect(result?.commercial?.hasMore).toBe(true);
    expect(result?.commercial?.conversions).toHaveLength(50);
  });

  it("destroys the connection on uncertain transaction state", async () => {
    const { service, connection } = fixture();
    connection.commit.mockRejectedValueOnce(new Error("commit failed"));
    await expect(service.readDestinationPortal(id, dest)).rejects.toThrow(
      "commit failed",
    );
    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(connection.release).not.toHaveBeenCalled();
  });
});
