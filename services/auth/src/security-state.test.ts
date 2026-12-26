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
    expect(connectionExecute.mock.calls[0]?.[0]).toContain(
      "BINARY actor_subject = BINARY ?",
    );
    expect(connectionExecute.mock.calls[0]?.[1]).toEqual([
      handle,
      "user-1",
      "user-1",
    ]);
    expect(connectionExecute.mock.calls[1]?.[1]).toEqual([handle, 100, 30]);
    expect(connectionExecute.mock.calls[2]?.[1]).toEqual([
      30,
      handle,
      "user-1",
      "user-1",
    ]);
    expect(connectionExecute.mock.calls[2]?.[0]).toContain(
      "BINARY actor_subject = BINARY ?",
    );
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

describe("Authority-version foundation", () => {
  it("rejects stale registration and preserves exact idempotent policy version", async () => {
    const state = createInMemoryAuthSecurityState();
    const issuedAt = Math.floor(Date.now() / 1000);
    const session = (sessionId: string, authorityVersion: string) => ({
      subject: "fixture-owner",
      sessionId,
      authorityVersion,
      issuedAt,
      expiresAt: issuedAt + 600,
    });
    await state.registerSession(session("before", "0"));
    const input = {
      subject: "fixture-owner",
      status: "active" as const,
      roleOverride: null,
      updatedBy: "fixture-admin",
      expectedAuthorityVersion: "0",
    };
    await expect(state.setPrincipalAdminState(input)).resolves.toMatchObject({
      authorityVersion: "1",
      revokedSessions: 1,
    });
    await expect(state.isRevoked("before", issuedAt)).resolves.toBe(true);
    await expect(state.registerSession(session("stale", "0"))).rejects.toThrow(
      "AUTH_AUTHORITY_CHANGED",
    );
    await state.registerSession(session("current", "1"));
    await expect(
      state.setPrincipalAdminState({ ...input, expectedAuthorityVersion: "1" }),
    ).resolves.toMatchObject({
      authorityVersion: "1",
      revokedSessions: 1,
    });
    await expect(state.isRevoked("current", issuedAt)).resolves.toBe(true);
    await expect(
      state.setPrincipalAdminState({ ...input, status: "blocked" }),
    ).rejects.toThrow("AUTH_AUTHORITY_CHANGED");
    await expect(
      state.setPrincipalAdminState({
        ...input,
        status: "blocked",
        expectedAuthorityVersion: "1",
      }),
    ).resolves.toMatchObject({
      authorityVersion: "2",
    });
    await expect(
      state.registerSession(session("blocked", "2")),
    ).rejects.toThrow("AUTH_AUTHORITY_CHANGED");
  });

  function authorityFixture(
    scenario:
      | "changed"
      | "same"
      | "stale"
      | "rollback"
      | "uncertain"
      | "register"
      | "register-stale",
  ) {
    const calls: string[] = [];
    const before = {
      actor_subject: "fixture-owner",
      status: "active",
      role_override: null,
      authority_version: "7",
      updated_at: 100,
      updated_by: "fixture-admin",
    };
    const changedStatus = scenario !== "same";
    const after = {
      ...before,
      status: changedStatus ? "blocked" : "active",
      authority_version: changedStatus ? "8" : "7",
      updated_at: 101,
    };
    let principalReads = 0;
    const connection: AuthSqlConnection = {
      async beginTransaction() {
        calls.push("begin");
      },
      async execute(sql, values = []) {
        if (sql === "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ") {
          calls.push("rr");
          return [[], []];
        }
        if (sql.includes("SELECT actor_subject, status, role_override")) {
          expect(sql).toContain("CAST(authority_version AS CHAR)");
          expect(sql).toContain("FOR UPDATE");
          expect(values).toEqual(["fixture-owner"]);
          calls.push("principal");
          return [[principalReads++ === 0 ? before : after], []];
        }
        if (sql.includes("INSERT INTO auth_principal_admin_state")) {
          expect(sql).toContain("authority_version = authority_version + IF(");
          expect(sql).toContain(
            "BINARY role_override <=> BINARY VALUES(role_override)",
          );
          expect(values).toEqual([
            "fixture-owner",
            after.status,
            null,
            101,
            "fixture-admin",
          ]);
          calls.push("policy");
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes("UPDATE auth_session_registry")) {
          expect(sql).toContain("BINARY actor_subject = BINARY ?");
          expect(values.slice(1, 3)).toEqual([
            "fixture-owner",
            "fixture-owner",
          ]);
          calls.push("registry");
          return [{ affectedRows: 2 }, []];
        }
        if (sql.includes("INSERT INTO auth_session_revocations")) {
          expect(sql).toContain(
            "SELECT session_key, expires_at, revoked_at FROM auth_session_registry",
          );
          expect(values.slice(0, 2)).toEqual([
            "fixture-owner",
            "fixture-owner",
          ]);
          calls.push("revocation");
          if (scenario === "rollback")
            throw new Error("fixture revocation failed");
          return [{ affectedRows: 2 }, []];
        }
        if (sql.includes("INSERT INTO auth_session_registry")) {
          calls.push("register");
          return [{ affectedRows: 1 }, []];
        }
        throw new Error("Unexpected fixture SQL");
      },
      async commit() {
        calls.push("commit");
        if (scenario === "uncertain")
          throw new Error("fixture commit uncertain");
      },
      async rollback() {
        calls.push("rollback");
      },
      release() {
        calls.push("release");
      },
      destroy() {
        calls.push("destroy");
      },
    };
    const pool: AuthSqlPool = {
      async query() {
        return [[], []];
      },
      async execute() {
        throw new Error("unexpected independent pool SQL");
      },
      async getConnection() {
        return connection;
      },
      async end() {},
    };
    return {
      state: createSqlAuthSecurityState(pool, { applySchema: false }),
      calls,
    };
  }

  it.each(["changed", "same", "stale", "rollback", "uncertain"] as const)(
    "SQL principal policy single-connection CAS, registry-first revocation: %s",
    async (scenario) => {
      const { state, calls } = authorityFixture(scenario);
      const op = () =>
        state.setPrincipalAdminState({
          subject: "fixture-owner",
          status: scenario === "same" ? "active" : "blocked",
          expectedAuthorityVersion: scenario === "stale" ? "6" : "7",
          roleOverride: null,
          updatedAt: 101,
          updatedBy: "fixture-admin",
        });
      if (scenario === "stale") {
        await expect(op()).rejects.toThrow("AUTH_AUTHORITY_CHANGED");
        expect(calls).toEqual([
          "rr",
          "begin",
          "principal",
          "rollback",
          "release",
        ]);
      } else if (scenario === "rollback") {
        await expect(op()).rejects.toThrow("fixture revocation failed");
        expect(calls).toEqual([
          "rr",
          "begin",
          "principal",
          "policy",
          "principal",
          "registry",
          "revocation",
          "rollback",
          "release",
        ]);
      } else if (scenario === "uncertain") {
        await expect(op()).rejects.toThrow("fixture commit uncertain");
        expect(calls).toEqual([
          "rr",
          "begin",
          "principal",
          "policy",
          "principal",
          "registry",
          "revocation",
          "commit",
          "destroy",
        ]);
      } else {
        await expect(op()).resolves.toMatchObject({
          authorityVersion: scenario === "same" ? "7" : "8",
          revokedSessions: 2,
        });
        expect(calls).toEqual([
          "rr",
          "begin",
          "principal",
          "policy",
          "principal",
          "registry",
          "revocation",
          "commit",
          "release",
        ]);
      }
    },
  );
  it.each(["register", "register-stale"] as const)(
    "SQL registration locks and checks the same authority before write: %s",
    async (scenario) => {
      const { state, calls } = authorityFixture(scenario);
      const op = () =>
        state.registerSession({
          subject: "fixture-owner",
          sessionId: "fixture-session",
          issuedAt: 100,
          expiresAt: 200,
          authorityVersion: scenario === "register" ? "7" : "6",
        });
      if (scenario === "register") {
        await expect(op()).resolves.toBeUndefined();
        expect(calls).toEqual([
          "rr",
          "begin",
          "principal",
          "register",
          "commit",
          "release",
        ]);
      } else {
        await expect(op()).rejects.toThrow("AUTH_AUTHORITY_CHANGED");
        expect(calls).toEqual([
          "rr",
          "begin",
          "principal",
          "rollback",
          "release",
        ]);
      }
    },
  );
});
