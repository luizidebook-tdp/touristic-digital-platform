import { describe, expect, it, vi } from "vitest";

import {
  authSecuritySchemaStatements,
  authSecurityTableNames,
  createInMemoryAuthSecurityState,
  createSqlAuthSecurityState,
  type AuthSqlConnection,
  type AuthSqlPool,
} from "./security-state.js";

describe("Auth security state", () => {
  it("enforces the login limit across a fixed runtime authority", async () => {
    const state = createInMemoryAuthSecurityState();
    await state.initialize();
    const policy = { windowMs: 1_000, limit: 2 };

    await expect(state.consumeLoginAttempt("ip-a", policy, 100)).resolves.toBe(
      true,
    );
    await expect(state.consumeLoginAttempt("ip-a", policy, 200)).resolves.toBe(
      true,
    );
    await expect(state.consumeLoginAttempt("ip-a", policy, 300)).resolves.toBe(
      false,
    );
    await expect(
      state.consumeLoginAttempt("ip-a", policy, 1_101),
    ).resolves.toBe(true);
  });

  it("keeps rate-limit keys isolated", async () => {
    const state = createInMemoryAuthSecurityState();
    const policy = { windowMs: 10_000, limit: 1 };

    await expect(state.consumeLoginAttempt("ip-a", policy, 100)).resolves.toBe(
      true,
    );
    await expect(state.consumeLoginAttempt("ip-a", policy, 200)).resolves.toBe(
      false,
    );
    await expect(state.consumeLoginAttempt("ip-b", policy, 200)).resolves.toBe(
      true,
    );
  });

  it("claims admin mutation replay keys with exact-replay and conflict semantics", async () => {
    const state = createInMemoryAuthSecurityState();
    const base = {
      actorSubject: "platform-owner",
      idempotencyKey: "cc:test:stable-key",
      requestFingerprint: "a".repeat(64),
      ttlMs: 60_000,
    };

    await expect(
      state.claimAdminMutationReplay({ ...base, nowMs: 100 }),
    ).resolves.toBe("claimed");
    await expect(
      state.claimAdminMutationReplay({ ...base, nowMs: 200 }),
    ).resolves.toBe("replay");
    await expect(
      state.claimAdminMutationReplay({
        ...base,
        requestFingerprint: "b".repeat(64),
        nowMs: 300,
      }),
    ).resolves.toBe("conflict");
    await expect(
      state.claimAdminMutationReplay({
        ...base,
        requestFingerprint: "b".repeat(64),
        nowMs: 60_101,
      }),
    ).resolves.toBe("claimed");
  });

  it("revokes a session until its expiry boundary", async () => {
    const state = createInMemoryAuthSecurityState();
    await state.revoke({ sessionId: "session-1", expiresAt: 20 });

    await expect(state.isRevoked("session-1", 19)).resolves.toBe(true);
    await expect(state.isRevoked("session-1", 20)).resolves.toBe(false);
  });

  it("registers only an opaque session handle and revokes it idempotently", async () => {
    const state = createInMemoryAuthSecurityState();
    await state.registerSession({
      sessionId: "raw-session-jti-must-not-leak",
      subject: "user-1",
      issuedAt: 10,
      expiresAt: 100,
    });

    const listed = await state.listSessions("user-1", 20);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      subject: "user-1",
      issuedAt: 10,
      expiresAt: 100,
      revokedAt: null,
      active: true,
    });
    expect(listed[0]?.handle).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(listed)).not.toContain(
      "raw-session-jti-must-not-leak",
    );

    const handle = listed[0]?.handle ?? "";
    await expect(
      state.revokeSessionHandle("different-user", handle, 30),
    ).resolves.toEqual({ found: false, alreadyRevoked: false });

    await expect(
      state.revokeSessionHandle("user-1", handle, 30),
    ).resolves.toEqual({ found: true, alreadyRevoked: false });
    await expect(
      state.revokeSessionHandle("user-1", handle, 31),
    ).resolves.toEqual({ found: true, alreadyRevoked: true });
    await expect(
      state.isRevoked("raw-session-jti-must-not-leak", 31),
    ).resolves.toBe(true);

    const after = await state.listSessions("user-1", 31);
    expect(after[0]).toMatchObject({
      active: false,
      revokedAt: 30,
    });
  });

  it("initializes the durable schema idempotently before SQL authority is used", async () => {
    const query = vi.fn().mockResolvedValue([[], []]);
    const execute = vi.fn().mockResolvedValue([[], []]);
    const end = vi.fn().mockResolvedValue(undefined);
    const pool = {
      query,
      execute,
      getConnection: vi.fn(),
      end,
    } as unknown as AuthSqlPool;
    const state = createSqlAuthSecurityState(pool);

    await state.initialize();
    await state.initialize();

    expect(query).toHaveBeenCalledTimes(authSecuritySchemaStatements.length);
    for (const statement of authSecuritySchemaStatements) {
      expect(query).toHaveBeenCalledWith(statement);
    }
    await state.close();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("validates externally managed auth tables without executing DDL", async () => {
    const query = vi.fn().mockResolvedValue([[], []]);
    const pool = {
      query,
      execute: vi.fn().mockResolvedValue([[], []]),
      getConnection: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthSqlPool;
    const state = createSqlAuthSecurityState(pool, {
      closePool: false,
      applySchema: false,
    });

    await state.initialize();
    await state.initialize();

    expect(query).toHaveBeenCalledTimes(authSecurityTableNames.length);
    for (const table of authSecurityTableNames) {
      expect(query).toHaveBeenCalledWith(`SELECT 1 FROM ${table} LIMIT 0`);
    }
    for (const statement of authSecuritySchemaStatements) {
      expect(query).not.toHaveBeenCalledWith(statement);
    }
  });

  it("serializes durable login attempts under a row lock and commits the decision", async () => {
    const beginTransaction = vi.fn().mockResolvedValue(undefined);
    const commit = vi.fn().mockResolvedValue(undefined);
    const rollback = vi.fn().mockResolvedValue(undefined);
    const release = vi.fn();
    const connectionExecute = vi
      .fn<AuthSqlConnection["execute"]>()
      .mockResolvedValueOnce([{}, []])
      .mockResolvedValueOnce([[{ window_started_at: 100, attempts: 1 }], []])
      .mockResolvedValueOnce([{}, []]);
    const connection = {
      beginTransaction,
      execute: connectionExecute,
      commit,
      rollback,
      release,
      destroy: vi.fn(),
    } satisfies AuthSqlConnection;
    const pool = {
      query: vi.fn().mockResolvedValue([[], []]),
      execute: vi.fn().mockResolvedValue([[], []]),
      getConnection: vi.fn().mockResolvedValue(connection),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthSqlPool;
    const state = createSqlAuthSecurityState(pool, { closePool: false });

    await expect(
      state.consumeLoginAttempt(
        "203.0.113.10",
        { windowMs: 1_000, limit: 2 },
        200,
      ),
    ).resolves.toBe(true);

    expect(beginTransaction).toHaveBeenCalledTimes(1);
    expect(connectionExecute.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(connectionExecute.mock.calls[2]?.[1]).toEqual([
      100,
      2,
      200,
      expect.any(String),
    ]);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(rollback).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(connection.destroy).not.toHaveBeenCalled();
  });

  it("persists the first durable admin replay claim without storing the raw key", async () => {
    const beginTransaction = vi.fn().mockResolvedValue(undefined);
    const commit = vi.fn().mockResolvedValue(undefined);
    const rollback = vi.fn().mockResolvedValue(undefined);
    const release = vi.fn();
    const connectionExecute = vi
      .fn<AuthSqlConnection["execute"]>()
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);
    const connection = {
      beginTransaction,
      execute: connectionExecute,
      commit,
      rollback,
      release,
      destroy: vi.fn(),
    } satisfies AuthSqlConnection;
    const pool = {
      query: vi.fn().mockResolvedValue([[], []]),
      execute: vi.fn().mockResolvedValue([[], []]),
      getConnection: vi.fn().mockResolvedValue(connection),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthSqlPool;
    const state = createSqlAuthSecurityState(pool, { closePool: false });

    await expect(
      state.claimAdminMutationReplay({
        actorSubject: "platform-owner",
        idempotencyKey: "cc:test:secret-key",
        requestFingerprint: "c".repeat(64),
        ttlMs: 60_000,
        nowMs: 1_000,
      }),
    ).resolves.toBe("claimed");

    expect(connectionExecute.mock.calls[0]?.[0]).toContain(
      "INSERT IGNORE INTO auth_admin_mutation_replay_guard",
    );
    expect(connectionExecute.mock.calls[0]?.[1]?.[0]).toMatch(
      /^[a-f0-9]{64}$/u,
    );
    expect(JSON.stringify(connectionExecute.mock.calls)).not.toContain(
      "cc:test:secret-key",
    );
    expect(commit).toHaveBeenCalledTimes(1);
    expect(rollback).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(connection.destroy).not.toHaveBeenCalled();
  });

  it.each(["registered", "missing", "repeat", "failure"])(
    "atomic SQL logout: %s",
    async (scenario) => {
      const calls: string[] = [];
      const failure = new Error("registry update failed");
      const connection: AuthSqlConnection = {
        async beginTransaction() {
          calls.push("begin");
        },
        async execute(sql, values = []) {
          if (sql.includes("FOR UPDATE")) {
            expect(sql).toContain(
              "SELECT session_key FROM auth_session_registry",
            );
            calls.push("lock");
            return [
              scenario === "missing" ? [] : [{ session_key: values[0] }],
              [],
            ];
          }
          if (sql.includes("INSERT INTO auth_session_revocations")) {
            expect(sql).toContain("GREATEST(expires_at, VALUES(expires_at))");
            expect(values[1]).toBe(2_000_000_000);
            calls.push("revoke");
          } else {
            expect(sql).toContain("UPDATE auth_session_registry");
            expect(sql).toContain("COALESCE(revoked_at, ?)");
            calls.push("update");
            if (scenario === "failure") throw failure;
          }
          return [{ affectedRows: scenario === "missing" ? 0 : 1 }, []];
        },
        async commit() {
          calls.push("commit");
        },
        async rollback() {
          calls.push("rollback");
        },
        destroy() {
          calls.push("destroy");
        },
        release() {
          calls.push("release");
        },
      };
      const execute = vi.spyOn(connection, "execute");
      const pool: AuthSqlPool = {
        async query() {
          return [[], []];
        },
        async execute() {
          throw new Error("unexpected pool write");
        },
        async getConnection() {
          return connection;
        },
        async end() {},
      };
      const state = createSqlAuthSecurityState(pool, { applySchema: false });
      const logout = () =>
        state.revoke({
          sessionId: "fixture-session",
          expiresAt: 2_000_000_000,
        });
      const fails = scenario === "failure";
      if (fails) await expect(logout()).rejects.toBe(failure);
      else await logout();
      const sequence = [
        "begin",
        "lock",
        "revoke",
        "update",
        fails ? "rollback" : "commit",
        "release",
      ];
      if (scenario === "repeat") await logout();
      expect(calls).toEqual(
        scenario === "repeat" ? [...sequence, ...sequence] : sequence,
      );
      const handle = execute.mock.calls[0]?.[1]?.[0];
      expect(handle).toMatch(/^[a-f0-9]{64}$/u);
      for (let i = 0; i < execute.mock.calls.length; i += 3) {
        expect(execute.mock.calls[i]?.[1]).toEqual([handle]);
        const args = execute.mock.calls[i + 1]?.[1];
        expect(args?.[0]).toBe(handle);
        expect(execute.mock.calls[i + 2]?.[1]).toEqual([args?.[2], handle]);
      }
    },
  );

  it.each([
    "rollback",
    "commit",
    "destroy",
    "release-after-rollback",
    "release-after-commit",
  ])("SQL logout cleanup: %s", async (scenario) => {
    const original = new Error("original");
    const cleanup = new Error("cleanup");
    const failedWrite =
      scenario === "rollback" || scenario === "release-after-rollback";
    const connection: AuthSqlConnection = {
      beginTransaction: vi.fn(async () => {}),
      execute: vi.fn(async (sql: string) => {
        if (failedWrite && sql.includes("UPDATE auth_session_registry"))
          throw original;
        return [[], []] as const;
      }),
      commit: vi.fn(async () => {
        if (scenario === "commit" || scenario === "destroy") throw original;
      }),
      rollback: vi.fn(async () => {
        if (scenario === "rollback") throw cleanup;
      }),
      destroy: vi.fn(() => {
        if (scenario === "destroy") throw cleanup;
      }),
      release: vi.fn(() => {
        if (scenario.startsWith("release-")) throw cleanup;
      }),
    };
    const pool: AuthSqlPool = {
      async query() {
        return [[], []];
      },
      async execute() {
        throw new Error("unexpected pool write");
      },
      getConnection: vi.fn(async () => connection),
      async end() {},
    };
    const state = createSqlAuthSecurityState(pool, { applySchema: false });
    await expect(
      state.revoke({ sessionId: "fixture-cleanup", expiresAt: 2_000_000_000 }),
    ).rejects.toBe(scenario === "release-after-commit" ? cleanup : original);
    expect(pool.getConnection).toHaveBeenCalledTimes(1);
    expect(connection.execute).toHaveBeenCalledTimes(3);
    expect(connection.commit).toHaveBeenCalledTimes(failedWrite ? 0 : 1);
    expect(connection.rollback).toHaveBeenCalledTimes(failedWrite ? 1 : 0);
    const released = scenario.startsWith("release-");
    expect(connection.release).toHaveBeenCalledTimes(released ? 1 : 0);
    expect(connection.destroy).toHaveBeenCalledTimes(released ? 0 : 1);
  });

  it("revokes a registered SQL session by subject-bound opaque handle", async () => {
    const handle = "b".repeat(64);
    const beginTransaction = vi.fn().mockResolvedValue(undefined);
    const commit = vi.fn().mockResolvedValue(undefined);
    const rollback = vi.fn().mockResolvedValue(undefined);
    const release = vi.fn();
    const connectionExecute = vi
      .fn<AuthSqlConnection["execute"]>()
      .mockResolvedValueOnce([
        [
          {
            session_key: handle,
            actor_subject: "user-1",
            issued_at: 10,
            expires_at: 100,
            revoked_at: null,
          },
        ],
        [],
      ])
      .mockResolvedValueOnce([{}, []])
      .mockResolvedValueOnce([{}, []]);
    const connection = {
      beginTransaction,
      execute: connectionExecute,
      commit,
      rollback,
      release,
      destroy: vi.fn(),
    } satisfies AuthSqlConnection;
    const pool = {
      query: vi.fn().mockResolvedValue([[], []]),
      execute: vi.fn().mockResolvedValue([[], []]),
      getConnection: vi.fn().mockResolvedValue(connection),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthSqlPool;
    const state = createSqlAuthSecurityState(pool, { closePool: false });

    await expect(
      state.revokeSessionHandle("user-1", handle, 30),
    ).resolves.toEqual({ found: true, alreadyRevoked: false });

    expect(connectionExecute.mock.calls[0]?.[0]).toContain("FOR UPDATE");
    expect(connectionExecute.mock.calls[0]?.[1]).toEqual([handle, "user-1"]);
    expect(connectionExecute.mock.calls[1]?.[1]).toEqual([handle, 100, 30]);
    expect(connectionExecute.mock.calls[2]?.[1]).toEqual([
      30,
      handle,
      "user-1",
    ]);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(rollback).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(connection.destroy).not.toHaveBeenCalled();
  });

  it("rolls back and releases the durable transaction on authority failure", async () => {
    const connection = {
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      execute: vi
        .fn<AuthSqlConnection["execute"]>()
        .mockResolvedValueOnce([{}, []])
        .mockRejectedValueOnce(new Error("database unavailable")),
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
      destroy: vi.fn(),
    } satisfies AuthSqlConnection;
    const pool = {
      query: vi.fn().mockResolvedValue([[], []]),
      execute: vi.fn().mockResolvedValue([[], []]),
      getConnection: vi.fn().mockResolvedValue(connection),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthSqlPool;
    const state = createSqlAuthSecurityState(pool, { closePool: false });

    await expect(
      state.consumeLoginAttempt(
        "203.0.113.10",
        { windowMs: 1_000, limit: 2 },
        200,
      ),
    ).rejects.toThrow("database unavailable");

    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.destroy).not.toHaveBeenCalled();
  });
});
