import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  createSessionToken,
  createTravelerSessions,
  createInMemoryAuthSecurityState,
  hashPassword,
  verifyPassword,
  type RegisterableAuthSession,
  csrfTokenForSession,
  isSameOriginAllowed,
  parseCookies,
  safeDashboardReturnPath,
  serializeClearedSessionCookie,
  serializeSessionCookie,
  sessionCookieName,
  verifyCsrfToken,
  verifySessionToken,
} from "./index.js";

const secret = "0123456789abcdef0123456789abcdef";
const now = 1_700_000_000;
const principal = {
  subject: "user-1",
  email: "owner@example.com",
  role: "owner" as const,
  businessIds: ["toca-do-morcego"],
};

describe("M48 auth server security primitives", () => {
  it("creates and verifies a V1-compatible signed bounded session", () => {
    const token = createSessionToken(principal, secret, {
      nowEpochSeconds: now,
      ttlSeconds: 600,
      sessionId: "session-1",
    });

    expect(token).toBeTruthy();
    const session = verifySessionToken(token, secret, now + 1);
    expect(session).toEqual({
      subject: "user-1",
      email: "owner@example.com",
      role: "owner",
      businessIds: ["toca-do-morcego"],
      issuedAt: now,
      expiresAt: now + 600,
      sessionId: "session-1",
    });
  });

  it("signs exact authority versions without changing legacy token semantics", () => {
    const token = createSessionToken(principal, secret, {
      nowEpochSeconds: now,
      sessionId: "authority-test",
      authorityVersion: "18446744073709551615",
    });
    expect(token).toBeTruthy();
    expect(verifySessionToken(token, secret, now + 1)).toMatchObject({
      authorityVersion: "18446744073709551615",
    });
    for (const authorityVersion of [
      "01",
      "-1",
      "18446744073709551616",
      "",
      1 as unknown as string,
    ]) {
      expect(
        createSessionToken(principal, secret, {
          nowEpochSeconds: now,
          authorityVersion,
        }),
      ).toBeNull();
    }
    const legacy = createSessionToken(principal, secret, {
      nowEpochSeconds: now,
      sessionId: "legacy",
    });
    expect(verifySessionToken(legacy, secret, now + 1)).not.toHaveProperty(
      "authorityVersion",
    );
  });

  it("denies signed malformed authority or contextual envelopes in the foundation", () => {
    const token = createSessionToken(principal, secret, {
      nowEpochSeconds: now,
      sessionId: "authority-test",
    });
    const encoded = token?.split(".")[0];
    if (!encoded) throw new Error("Expected a signed session payload");
    const payload: unknown = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    );
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    )
      throw new Error("Expected a session payload object");
    const sign = (data: object) => {
      const part = Buffer.from(JSON.stringify(data)).toString("base64url");
      return (
        part +
        "." +
        createHmac("sha256", secret).update(part).digest("base64url")
      );
    };
    for (const claims of [
      { ...payload, av: 1 },
      { ...payload, av: "01" },
      { ...payload, av: "18446744073709551616" },
      { ...payload, unit: { placeId: "fixture" } },
      { ...payload, v: 1, context: payload },
    ]) {
      expect(verifySessionToken(sign(claims), secret, now + 1)).toBeNull();
    }
  });

  it("fails closed for undersized secrets", () => {
    expect(
      createSessionToken(principal, "short", { nowEpochSeconds: now }),
    ).toBeNull();
    expect(verifySessionToken("invalid", "short", now)).toBeNull();
  });

  it("rejects tampered and expired sessions", () => {
    const token = createSessionToken(principal, secret, {
      nowEpochSeconds: now,
      ttlSeconds: 300,
      sessionId: "session-1",
    });
    expect(token).toBeTruthy();
    expect(verifySessionToken(`${token}x`, secret, now + 1)).toBeNull();
    expect(verifySessionToken(token, secret, now + 300)).toBeNull();
  });

  it("derives and verifies CSRF from the session identifier", () => {
    const token = createSessionToken(principal, secret, {
      nowEpochSeconds: now,
      sessionId: "session-csrf",
    });
    const session = verifySessionToken(token, secret, now + 1);
    expect(session).not.toBeNull();
    if (!session) return;

    const csrf = csrfTokenForSession(session, secret);
    expect(csrf).toBeTruthy();
    expect(verifyCsrfToken(csrf, session, secret)).toBe(true);
    expect(verifyCsrfToken("wrong", session, secret)).toBe(false);
  });

  it("serializes HttpOnly SameSite=Strict session cookies", () => {
    const cookie = serializeSessionCookie("abc.def", {
      maxAgeSeconds: 600,
      secure: true,
    });
    expect(cookie).toContain(`${sessionCookieName}=abc.def`);
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Max-Age=600");
    expect(cookie).toContain("Secure");
  });

  it("serializes an immediate cookie clear", () => {
    expect(serializeClearedSessionCookie(true)).toBe(
      `${sessionCookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure`,
    );
  });

  it("parses encoded cookies without throwing on malformed encoding", () => {
    expect(parseCookies("a=1; token=hello%20world")).toEqual({
      a: "1",
      token: "hello world",
    });
    expect(parseCookies("bad=%E0%A4%A")).toEqual({ bad: "%E0%A4%A" });
  });

  it("accepts explicit same-origin Origin and Referer values", () => {
    const expectedOrigin = "https://morro.example";
    expect(
      isSameOriginAllowed({
        expectedOrigin,
        origin: expectedOrigin,
        production: true,
      }),
    ).toBe(true);
    expect(
      isSameOriginAllowed({
        expectedOrigin,
        referer: `${expectedOrigin}/dashboard/`,
        production: true,
      }),
    ).toBe(true);
  });

  it("rejects cross-origin requests and missing production origin evidence", () => {
    const expectedOrigin = "https://morro.example";
    expect(
      isSameOriginAllowed({
        expectedOrigin,
        origin: "https://evil.example",
        production: true,
      }),
    ).toBe(false);
    expect(isSameOriginAllowed({ expectedOrigin, production: true })).toBe(
      false,
    );
    expect(isSameOriginAllowed({ expectedOrigin, production: false })).toBe(
      true,
    );
  });

  it("allows known local admin surfaces and rejects open redirects", () => {
    expect(safeDashboardReturnPath("/dashboard/metrics.html?x=1")).toBe(
      "/dashboard/metrics.html?x=1",
    );
    expect(
      safeDashboardReturnPath(
        "/apps/control-center/public/index.html#businesses",
      ),
    ).toBe("/apps/control-center/public/index.html#businesses");
    expect(
      safeDashboardReturnPath("/apps/admin-crm/public/index.html#leads"),
    ).toBe("/apps/admin-crm/public/index.html#leads");
    expect(
      safeDashboardReturnPath(
        "/apps/morro-digital-platform/public/business-dashboard.html?businessId=toca-do-morcego",
      ),
    ).toBe(
      "/apps/morro-digital-platform/public/business-dashboard.html?businessId=toca-do-morcego",
    );
    expect(safeDashboardReturnPath("https://evil.example/")).toBe(
      "/dashboard/index-v3-improved.html",
    );
    expect(safeDashboardReturnPath("//evil.example/dashboard/")).toBe(
      "/dashboard/index-v3-improved.html",
    );
    expect(safeDashboardReturnPath("/dashboard/\\evil")).toBe(
      "/dashboard/index-v3-improved.html",
    );
    expect(
      safeDashboardReturnPath(
        "/apps/control-center/%2e%2e/admin-crm/public/index.html",
      ),
    ).toBe("/dashboard/index-v3-improved.html");
    expect(safeDashboardReturnPath("/api/admin/v1/system")).toBe(
      "/dashboard/index-v3-improved.html",
    );
  });
});

describe("traveler purpose", () => {
  function fixture() {
    const state = createInMemoryAuthSecurityState();
    const person = { subject: "synthetic-a", verifiedAt: Date.now() - 10000 };
    const synthetic = "fixture-only-test";
    const hash = hashPassword(synthetic, Buffer.alloc(16, 3));
    const rows: RegisterableAuthSession[] = [];
    let unavailable = false;
    const auth = createTravelerSessions(secret, {
      registerSession: async (s: RegisterableAuthSession) => {
        await state.registerSession(s);
        rows.push(s);
      },
      isRevoked: state.isRevoked,
      revoke: state.revoke,
      authenticate: async () =>
        verifyPassword(synthetic, hash) ? { ...person } : null,
      readActive: async (sessionId: string) => {
        if (unavailable) throw Error("unavailable");
        const row = rows.find((r) => r.sessionId === sessionId);
        return row ? { ...row, ...person } : null;
      },
    });
    return {
      auth,
      state,
      person,
      rows,
      fail: () => {
        unavailable = true;
      },
    };
  }
  it("denies R3 in both directions and only projects the subject", async () => {
    const { auth, person } = fixture();
    const cookie = await auth.issue();
    expect(cookie).toMatch(/^__Host-md_traveler=/);
    expect(await auth.resolve(cookie)).toEqual({ subject: person.subject });
    const dashboard = createSessionToken(principal, secret)!;
    expect(await auth.resolve(sessionCookieName + "=" + dashboard)).toBeNull();
    expect(await auth.resolve("__Host-md_traveler=" + dashboard)).toBeNull();
    expect(
      verifySessionToken(cookie!.split("=")[1]!.split(";")[0], secret),
    ).toBeNull();
  });
  it("rejects an unverified person before registration", async () => {
    const { auth, person, rows } = fixture();
    person.verifiedAt = 0;
    expect(await auth.issue()).toBeNull();
    expect(rows).toHaveLength(0);
  });
  it("binds the exact holder and verification instant", async () => {
    const { auth, person } = fixture();
    const cookie = await auth.issue();
    expect(cookie).toBeTruthy();
    person.subject = "synthetic-b";
    expect(await auth.resolve(cookie)).toBeNull();
    person.subject = "synthetic-a";
    person.verifiedAt++;
    expect(await auth.resolve(cookie)).toBeNull();
  });
  it("rejects a revoked session and retains a fresh session of the same holder", async () => {
    const { auth, state, rows, person } = fixture();
    const old = await auth.issue();
    const fresh = await auth.issue();
    await state.revoke(rows[0]!);
    expect(await auth.resolve(old)).toBeNull();
    expect(await auth.resolve(fresh)).toEqual({ subject: person.subject });
  });
  it("propagates unavailable state without granting a session", async () => {
    const { auth, fail } = fixture();
    const cookie = await auth.issue();
    fail();
    await expect(auth.resolve(cookie)).rejects.toThrow("unavailable");
    await expect(auth.issue()).rejects.toThrow("unavailable");
  });
  it("rejects ambiguous cookies and revokes only the signed session on logout", async () => {
    const { auth, person } = fixture();
    const a = await auth.issue(),
      b = await auth.issue();
    expect(await auth.logout(a + "; __Host-md_traveler =bad")).toBe(false);
    expect(await auth.resolve(a)).toEqual({ subject: person.subject });
    expect(await auth.logout(a)).toBe(true);
    expect(await auth.resolve(a)).toBeNull();
    expect(await auth.resolve(b)).toEqual({ subject: person.subject });
  });
});
