import { describe, expect, it, vi } from "vitest";

import {
  createInMemoryAuthSecurityState,
  createSqlAuthSecurityState,
  type AuthSqlPool,
} from "./security-state.js";

describe("Auth principal administrative state", () => {
  it("persists block and role override semantics in the in-memory authority", async () => {
    const state = createInMemoryAuthSecurityState();
    await state.initialize();

    await state.registerSession({
      subject: "business-owner-1",
      sessionId: "isolated-admin-state-fixture",
      issuedAt: Math.floor(Date.now() / 1000) - 60,
      expiresAt: Math.floor(Date.now() / 1000) + 600,
      authorityVersion: "0",
    });
    await expect(
      state.setPrincipalAdminState({
        subject: "business-owner-1",
        status: "blocked",
        roleOverride: "SUPPORT",
        updatedAt: 100,
        updatedBy: "platform-owner",
      }),
    ).resolves.toEqual({
      subject: "business-owner-1",
      status: "blocked",
      roleOverride: "SUPPORT",
      updatedAt: 100,
      updatedBy: "platform-owner",
      authorityVersion: "1",
      revokedSessions: 1,
    });
    await expect(state.isRevoked("isolated-admin-state-fixture")).resolves.toBe(
      true,
    );

    await expect(
      state.getPrincipalAdminState("business-owner-1"),
    ).resolves.toEqual({
      subject: "business-owner-1",
      status: "blocked",
      roleOverride: "SUPPORT",
      updatedAt: 100,
      updatedBy: "platform-owner",
      authorityVersion: "1",
    });

    await expect(
      state.setPrincipalAdminState({
        subject: "business-owner-1",
        status: "active",
        roleOverride: null,
        updatedAt: 110,
        updatedBy: "platform-owner",
        expectedAuthorityVersion: "1",
      }),
    ).resolves.toMatchObject({ authorityVersion: "2", revokedSessions: 0 });

    await expect(
      state.getPrincipalAdminState("business-owner-1"),
    ).resolves.toMatchObject({
      status: "active",
      roleOverride: null,
      updatedAt: 110,
      authorityVersion: "2",
    });
  });

  it("writes and reads the durable SQL principal policy without storing credentials", async () => {
    const row = {
      actor_subject: "business-owner-1",
      status: "blocked",
      role_override: "SUPPORT",
      updated_at: 100,
      updated_by: "platform-owner",
      authority_version: "1",
    };
    const execute = vi
      .fn()
      .mockResolvedValueOnce([{}, []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []])
      .mockResolvedValueOnce([[row], []])
      .mockResolvedValueOnce([{ affectedRows: 2 }, []])
      .mockResolvedValueOnce([{ affectedRows: 2 }, []]);
    const connection = {
      execute,
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
      destroy: vi.fn(),
    };
    const read = vi.fn().mockResolvedValueOnce([[row], []]);
    const pool = {
      query: vi.fn().mockResolvedValue([[], []]),
      execute: read,
      getConnection: vi.fn().mockResolvedValue(connection),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthSqlPool;
    const state = createSqlAuthSecurityState(pool, { closePool: false });

    const expected = {
      subject: "business-owner-1",
      status: "blocked",
      roleOverride: "SUPPORT",
      updatedAt: 100,
      updatedBy: "platform-owner",
      authorityVersion: "1",
    };
    await expect(
      state.setPrincipalAdminState({
        subject: "business-owner-1",
        status: "blocked",
        roleOverride: "SUPPORT",
        updatedAt: 100,
        updatedBy: "platform-owner",
        expectedAuthorityVersion: "0",
      }),
    ).resolves.toEqual({ ...expected, revokedSessions: 2 });
    expect(read).not.toHaveBeenCalled();
    await expect(
      state.getPrincipalAdminState("business-owner-1"),
    ).resolves.toEqual(expected);

    expect(pool.getConnection).toHaveBeenCalledTimes(1);
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.destroy).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(6);
    expect(execute.mock.calls[0]?.[0]).toBe(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
    );
    expect(execute.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(execute.mock.calls[1]?.[1]).toEqual(["business-owner-1"]);
    expect(execute.mock.calls[2]?.[0]).toContain(
      "INSERT INTO auth_principal_admin_state",
    );
    expect(execute.mock.calls[2]?.[0]).toContain(
      "authority_version = authority_version + IF(",
    );
    expect(execute.mock.calls[2]?.[1]).toEqual([
      "business-owner-1",
      "blocked",
      "SUPPORT",
      100,
      "platform-owner",
    ]);
    expect(execute.mock.calls[3]?.[0]).toContain("FOR UPDATE");
    expect(execute.mock.calls[3]?.[1]).toEqual(["business-owner-1"]);
    expect(execute.mock.calls[4]?.[0]).toContain(
      "UPDATE auth_session_registry",
    );
    const now: unknown = execute.mock.calls[4]?.[1]?.[0];
    expect(Number.isSafeInteger(now)).toBe(true);
    expect(execute.mock.calls[4]?.[1]).toEqual([
      now,
      "business-owner-1",
      "business-owner-1",
      now,
    ]);
    expect(execute.mock.calls[5]?.[0]).toContain(
      "INSERT INTO auth_session_revocations",
    );
    expect(execute.mock.calls[5]?.[1]).toEqual([
      "business-owner-1",
      "business-owner-1",
      now,
      now,
    ]);
    expect(read.mock.calls[0]?.[0]).toContain(
      "FROM auth_principal_admin_state",
    );
    expect(
      JSON.stringify([...execute.mock.calls, ...read.mock.calls]),
    ).not.toContain("password");
  });
});
