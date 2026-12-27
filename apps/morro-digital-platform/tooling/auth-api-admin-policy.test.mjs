import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  createSessionToken,
  hashPassword,
  sessionCookieName,
} from "@touristic/auth-server";

import { createAuthApi } from "./auth-api.mjs";

const secret = "auth-admin-policy-test-secret-000000000000000000";
const passwordHash = hashPassword(
  "auth admin policy fixture",
  Buffer.alloc(16, 9),
);

function environment() {
  const users = [
    {
      id: "platform-owner",
      email: "owner@example.com",
      passwordHash,
      role: "PLATFORM_OWNER",
      businessIds: [],
    },
    {
      id: "business-owner",
      email: "business@example.com",
      passwordHash,
      role: "BUSINESS_OWNER",
      businessIds: ["toca-do-morcego"],
    },
  ];
  return (key) => {
    if (key === "DASHBOARD_AUTH_SECRET") return secret;
    if (key === "DASHBOARD_USERS_JSON") return JSON.stringify(users);
    if (key === "NODE_ENV") return "development";
    return "";
  };
}

function requestFor(principal) {
  const token = createSessionToken(principal, secret, { ttlSeconds: 3_600 });
  if (!token) throw new Error("AUTH_ADMIN_POLICY_TEST_TOKEN_FAILED");
  return {
    method: "GET",
    headers: {
      cookie: `${sessionCookieName}=${encodeURIComponent(token)}`,
      host: "localhost",
    },
  };
}

async function loginBusiness(api) {
  const response = {
    statusCode: 0,
    headers: new Map(),
    setHeader(name, value) {
      this.headers.set(name.toLowerCase(), value);
    },
    end(value) {
      this.body = value;
    },
  };
  await api.handle(
    {
      method: "POST",
      headers: { host: "localhost", origin: "http://localhost" },
      socket: { remoteAddress: "fixture-policy-login" },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(
          JSON.stringify({
            email: "business@example.com",
            password: "auth admin policy fixture",
          }),
        );
      },
    },
    response,
    "/api/dashboard/auth/login",
  );
  expect(response.statusCode).toBe(200);
  return {
    method: "GET",
    headers: {
      host: "localhost",
      cookie: String(response.headers.get("set-cookie")).split(";", 1)[0],
    },
  };
}

describe("Auth durable administrative principal policy", () => {
  it("denies stale signed sessions across role/block/unblock and issues only fresh authority", async () => {
    const api = createAuthApi({ getEnvironmentValue: environment() });
    await api.start();
    try {
      const legacy = requestFor({
        subject: "business-owner",
        email: "business@example.com",
        role: "BUSINESS_OWNER",
        businessIds: ["toca-do-morcego"],
      });
      await expect(api.resolveSession(legacy)).resolves.toMatchObject({
        subject: "business-owner",
        role: "BUSINESS_OWNER",
      });
      const old = await loginBusiness(api);
      await expect(api.resolveSession(old)).resolves.toMatchObject({
        role: "BUSINESS_OWNER",
        authorityVersion: "0",
      });
      const roleChanged = await api.updateUserRole(
        "business-owner",
        "SUPPORT",
        "platform-owner",
      );
      expect(roleChanged).toMatchObject({
        previousState: {
          role: "BUSINESS_OWNER",
          status: "active",
          authorityVersion: "0",
        },
        newState: {
          role: "SUPPORT",
          canonicalRole: "SUPPORT",
          status: "active",
          authorityVersion: "1",
        },
        revokedSessions: 1,
      });
      await expect(api.resolveSession(legacy)).resolves.toBeNull();
      await expect(api.resolveSession(old)).resolves.toBeNull();
      const support = await loginBusiness(api);
      await expect(api.resolveSession(support)).resolves.toMatchObject({
        role: "SUPPORT",
        authorityVersion: "1",
      });
      const blocked = await api.updateUserStatus(
        "business-owner",
        "blocked",
        "platform-owner",
      );
      expect(blocked).toMatchObject({
        previousState: {
          status: "active",
          role: "SUPPORT",
          authorityVersion: "1",
        },
        newState: { status: "blocked", role: "SUPPORT", authorityVersion: "2" },
        revokedSessions: 1,
      });
      await expect(api.resolveSession(support)).resolves.toBeNull();
      await expect(
        api.updateUserStatus("business-owner", "active", "platform-owner"),
      ).resolves.toMatchObject({
        newState: { status: "active", authorityVersion: "3" },
        revokedSessions: 0,
      });
      await expect(api.resolveSession(legacy)).resolves.toBeNull();
      await expect(api.resolveSession(old)).resolves.toBeNull();
      await expect(api.resolveSession(support)).resolves.toBeNull();
      const current = await loginBusiness(api);
      await expect(api.resolveSession(current)).resolves.toMatchObject({
        role: "SUPPORT",
        authorityVersion: "3",
      });
    } finally {
      await api.stop();
    }
  });

  it("protects bootstrap owners and prevents self-lockout or self-role mutation", async () => {
    const api = createAuthApi({ getEnvironmentValue: environment() });
    await api.start();

    await expect(
      api.updateUserStatus(
        "platform-owner",
        "blocked",
        "another-platform-admin",
      ),
    ).rejects.toThrow("AUTH_BOOTSTRAP_OWNER_PROTECTED");

    await expect(
      api.updateUserStatus("business-owner", "blocked", "business-owner"),
    ).rejects.toThrow("AUTH_SELF_BLOCK_DENIED");

    await expect(
      api.updateUserRole("business-owner", "SUPPORT", "business-owner"),
    ).rejects.toThrow("AUTH_SELF_ROLE_CHANGE_DENIED");

    await expect(
      api.updateUserRole("business-owner", "NOT_A_ROLE", "platform-owner"),
    ).rejects.toThrow("AUTH_PRINCIPAL_ROLE_INVALID");

    await api.stop();
  });

  it("shares administrative mutation rate limits by actor and namespace", async () => {
    const api = createAuthApi({ getEnvironmentValue: environment() });
    await api.start();

    const policy = { windowMs: 60_000, limit: 2 };
    await expect(
      api.consumeAdminMutationAttempt("platform-owner", "content", policy),
    ).resolves.toBe(true);
    await expect(
      api.consumeAdminMutationAttempt("platform-owner", "content", policy),
    ).resolves.toBe(true);
    await expect(
      api.consumeAdminMutationAttempt("platform-owner", "content", policy),
    ).resolves.toBe(false);

    await expect(
      api.consumeAdminMutationAttempt("platform-owner", "destinations", policy),
    ).resolves.toBe(true);
    await expect(
      api.consumeAdminMutationAttempt("business-owner", "content", policy),
    ).resolves.toBe(true);

    await expect(
      api.consumeAdminMutationAttempt(
        "platform-owner",
        "INVALID/NAMESPACE",
        policy,
      ),
    ).rejects.toThrow("AUTH_ADMIN_RATE_LIMIT_POLICY_INVALID");

    await api.stop();
  });

  it("exposes admin mutation replay claims through the shared security authority", async () => {
    const api = createAuthApi({ getEnvironmentValue: environment() });
    await api.start();

    const key = "cc:test:stable-key";
    const fingerprint = "d".repeat(64);
    const policy = { ttlMs: 60_000 };

    await expect(
      api.claimAdminMutationReplay("platform-owner", key, fingerprint, policy),
    ).resolves.toBe("claimed");
    await expect(
      api.claimAdminMutationReplay("platform-owner", key, fingerprint, policy),
    ).resolves.toBe("replay");
    await expect(
      api.claimAdminMutationReplay(
        "platform-owner",
        key,
        "e".repeat(64),
        policy,
      ),
    ).resolves.toBe("conflict");

    await api.stop();
  });

  it("projects configured and effective authority separately", async () => {
    const api = createAuthApi({ getEnvironmentValue: environment() });
    await api.start();

    await api.updateUserRole("business-owner", "SUPPORT", "platform-owner");
    const user = await api.findAdminUser("business-owner");

    expect(user).toMatchObject({
      configuredRole: "BUSINESS_OWNER",
      configuredCanonicalRole: "BUSINESS_OWNER",
      role: "SUPPORT",
      canonicalRole: "SUPPORT",
      status: "active",
    });
    expect(user.capabilities).toContain("users.read");
    expect(user.capabilities).not.toContain("users.manage");

    await api.stop();
  });
});

it("projects only a signed personal owner envelope without granting authority", async () => {
  const api = createAuthApi({ getEnvironmentValue: environment() });
  await api.start();
  try {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      sub: "platform-owner",
      email: "owner@example.com",
      role: "PLATFORM_OWNER",
      businessIds: [],
      jti: "fixture-owner-envelope",
      iat: now - 1,
      exp: now + 300,
      av: "1",
    };
    function signed(overrides = {}) {
      const part = Buffer.from(
        JSON.stringify({ ...payload, ...overrides }),
      ).toString("base64url");
      const signature = createHmac("sha256", secret)
        .update(part)
        .digest("base64url");
      return {
        method: "GET",
        headers: {
          host: "localhost",
          cookie: `${sessionCookieName}=${part}.${signature}`,
        },
      };
    }
    const valid = signed();
    expect(api.matches("/api/dashboard/auth/business-access/accept")).toBe(
      false,
    );
    expect(api.ownerAccessPersonalRequest).toBeUndefined();
    expect(api.consumeOwnerInviteOriginAttempt).toBeUndefined();
    const envelope = api.readPersonalOwnerEnvelope(valid);
    expect(envelope).toEqual({
      subject: payload.sub,
      sessionId: payload.jti,
      role: payload.role,
      issuedAt: payload.iat,
      expiresAt: payload.exp,
      authorityVersion: payload.av,
    });
    expect(Object.isFrozen(envelope)).toBe(true);
    // Signed metadata is not a permission: the actual principal has no policy row.
    await expect(api.resolveSession(valid)).resolves.toBeNull();
    for (const rejected of [
      { av: undefined },
      { av: "0" },
      { av: "01" },
      { av: "9007199254740992" },
      { sub: "unconfigured" },
      { role: "BUSINESS_OWNER", businessIds: ["toca-do-morcego"] },
      { email: "other@example.invalid" },
      { businessIds: ["unexpected"] },
      { iat: now + 30 },
      { exp: now - 1 },
      { unit: {} },
      { v: 2 },
      { context: {} },
    ]) {
      expect(api.readPersonalOwnerEnvelope(signed(rejected))).toBeNull();
    }
    expect(
      api.readPersonalOwnerEnvelope({
        headers: { cookie: `${sessionCookieName}=invalid.signature` },
      }),
    ).toBeNull();

    await api.updateUserStatus("platform-owner", "active", "platform-owner");
    const current = signed({ jti: "fresh-owner-envelope" });
    await expect(api.resolveSession(current)).resolves.toMatchObject({
      role: "PLATFORM_OWNER",
      authorityVersion: "1",
    });
    await api.withDelegatedSession(current, "business-owner", async () => {
      expect(api.readPersonalOwnerEnvelope(current)).toBeNull();
    });
    expect(api.readPersonalOwnerEnvelope(current)).not.toBeNull();
  } finally {
    await api.stop();
  }
});
