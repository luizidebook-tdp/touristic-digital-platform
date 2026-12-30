import { describe, expect, it, vi } from "vitest";

import { hashPassword } from "@touristic/auth-server";
import { createAuthApi } from "./auth-api.mjs";

import { createAdminApi } from "./admin-api.mjs";
import { createContentAdminAdapter } from "./admin-domain-adapters.mjs";

function responseRecorder() {
  return {
    statusCode: 0,
    headers: new Map(),
    body: "",
    setHeader(name, value) {
      this.headers.set(String(name).toLowerCase(), value);
    },
    end(value = "") {
      this.body = String(value);
    },
  };
}

let requestSequence = 0;

function request(
  url,
  { method = "GET", headers = {}, body, idempotencyKey } = {},
) {
  const chunks =
    body === undefined ? [] : [Buffer.from(JSON.stringify(body), "utf8")];
  const requestHeaders = { ...headers };
  const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
  const hasIdempotencyKey = Object.keys(requestHeaders).some(
    (key) => key.toLowerCase() === "idempotency-key",
  );
  if (mutation && idempotencyKey !== null && !hasIdempotencyKey) {
    requestSequence += 1;
    requestHeaders["idempotency-key"] =
      idempotencyKey ?? `test:mutation:${requestSequence}`;
  }
  return {
    url,
    method,
    headers: requestHeaders,
    morroCorrelationId: "corr_test",
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

const platformOwner = Object.freeze({
  subject: "platform-owner",
  email: "owner@morro.invalid",
  role: "PLATFORM_OWNER",
  businessIds: Object.freeze([]),
  issuedAt: 1,
  expiresAt: 9_999_999_999,
  sessionId: "session-owner",
});

const businessOwner = Object.freeze({
  id: "business-owner",
  email: "business@morro.invalid",
  role: "BUSINESS_OWNER",
  businessIds: Object.freeze(["toca-do-morcego"]),
});

function fixture(session = platformOwner, options = {}) {
  const events = [];
  const adminState = new Map();
  const users = [
    {
      id: platformOwner.subject,
      email: platformOwner.email,
      role: platformOwner.role,
      businessIds: platformOwner.businessIds,
    },
    businessOwner,
  ];

  function effectiveUser(user) {
    const state = adminState.get(user.id) ?? {};
    const role = state.role ?? user.role;
    return {
      ...user,
      role,
      configuredRole: user.role,
      configuredCanonicalRole: user.role,
      status: state.status ?? "active",
      policyUpdatedAt: state.updatedAt ?? null,
      policyUpdatedBy: state.updatedBy ?? null,
    };
  }

  const authApi = {
    async resolveSession() {
      options.onAuthCall?.("resolveSession");
      return options.liveSession ?? session;
    },
    readPersonalOwnerEnvelope(request) {
      return options.rawOwner?.(request) ?? null;
    },
    authorizeMutation() {
      if (options.rejectOrigin)
        return { allowed: false, reason: "cross_origin_request" };
      if (options.rejectContentCsrf)
        return { allowed: false, reason: "invalid_csrf" };
      return { allowed: true };
    },
    async consumeAdminMutationAttempt(actorSubject, namespace, policy) {
      if (typeof options.consumeAdminMutationAttempt === "function") {
        return options.consumeAdminMutationAttempt({
          actorSubject,
          namespace,
          policy,
        });
      }
      return true;
    },
    async claimAdminMutationReplay(
      actorSubject,
      idempotencyKey,
      requestFingerprint,
      policy,
    ) {
      if (typeof options.claimAdminMutationReplay === "function") {
        return options.claimAdminMutationReplay({
          actorSubject,
          idempotencyKey,
          requestFingerprint,
          policy,
        });
      }
      return "claimed";
    },
    reauthenticate(userId, credential) {
      return (
        userId === platformOwner.subject && credential === "fixture-secret"
      );
    },
    listConfiguredUsers() {
      return users;
    },
    findConfiguredUser(id) {
      options.onAuthCall?.("findConfiguredUser");
      if (options.orphanedSupport && id === "business-owner") return null;
      return users.find((user) => user.id === id) ?? null;
    },
    async listAdminUsers() {
      return users.map(effectiveUser);
    },
    async findAdminUser(id) {
      const user = users.find((candidate) => candidate.id === id);
      return user ? effectiveUser(user) : null;
    },
    async updateUserStatus(id, status, actorSubject) {
      const user = users.find((candidate) => candidate.id === id);
      if (!user) return null;
      const previousState = effectiveUser(user);
      adminState.set(id, {
        ...(adminState.get(id) ?? {}),
        status,
        updatedAt: 100,
        updatedBy: actorSubject,
      });
      return {
        previousState,
        newState: effectiveUser(user),
        revokedSessions: status === "blocked" ? 1 : 0,
      };
    },
    async updateUserRole(id, role, actorSubject) {
      const user = users.find((candidate) => candidate.id === id);
      if (!user) return null;
      const previousState = effectiveUser(user);
      adminState.set(id, {
        ...(adminState.get(id) ?? {}),
        role,
        updatedAt: 101,
        updatedBy: actorSubject,
      });
      return {
        previousState,
        newState: effectiveUser(user),
        revokedSessions: 1,
      };
    },
    async listUserSessions(id) {
      options.onAuthCall?.("listUserSessions");
      if (id !== businessOwner.id) return [];
      return [
        {
          handle: "a".repeat(64),
          subject: businessOwner.id,
          issuedAt: 100,
          expiresAt: 1_000,
          revokedAt: null,
          active: true,
        },
      ];
    },
    async revokeUserSession(id, handle) {
      options.onAuthCall?.("revokeUserSession");
      return {
        found: id === businessOwner.id && handle === "a".repeat(64),
        alreadyRevoked: false,
      };
    },
  };

  const platformOperations = {
    service: "morro-digital-platform",
    destinationId: "morro-de-sao-paulo",
    release: {
      sha: "test-sha",
      version: "test-version",
      deploymentId: "test-deployment",
    },
    healthSnapshot() {
      return { readiness: "ready", checks: [] };
    },
    emit(event) {
      events.push(event);
    },
  };

  return {
    api: createAdminApi({
      authApi,
      platformOperations,
      osmLinkRuntime: options.osmLinkRuntime,
      getEnvironmentValue(key) {
        if (key === "NODE_ENV") {
          return options.production ? "production" : "development";
        }
        if (
          key === "CONTROL_CENTER_SUPPORT_SECRET" ||
          key === "CONTROL_CENTER_STEP_UP_SECRET"
        ) {
          return "x".repeat(64);
        }
        return "";
      },
      domainAdapters: options.domainAdapters ?? {},
      auditStore: options.auditStore,
      resolveOsmDraftPlan: options.resolveOsmDraftPlan,
      provisionOsmDraft: options.provisionOsmDraft,
    }),
    events,
  };
}

describe("single OSM draft through the Content owner", () => {
  async function scenario(which) {
    const entries = [];
    const trace = [];
    let writes = 0;
    const actor = { ...platformOwner };
    const selection = {
      documentId: "synthetic-one",
      destinationId: "sample-73",
      locale: "pt-BR",
      sourceReference: "osm:node:71",
      osmVersion: 2,
    };
    const content = createContentAdminAdapter({
      adminRead: async () => null,
      adminList: async () => null,
      adminRevise: async () => null,
      adminTransition: async () => null,
      adminCreate: async () => ({
        status: "created",
        data: { id: "ordinary" },
      }),
      async adminCreateOsm(input, authorize) {
        trace.push("create");
        expect(input).toEqual(selection);
        expect((await authorize(input)).reviewerSubject).toBe(actor.subject);
        if (which === "revoked") actor.expiresAt = 1;
        if (!(await authorize(input))) return { status: "denied" };
        writes++;
        if (which === "unknown")
          return { status: "unavailable", error: "OSM_COMMIT_UNKNOWN" };
        return {
          status: "created",
          data: {
            id: input.documentId,
            destinationId: input.destinationId,
            status: "draft",
            version: 1,
            decision: "review_only",
          },
        };
      },
    });
    const options = {
      domainAdapters: { content },
      auditStore: {
        durability: () =>
          which === "volatile"
            ? "runtime-projection-only"
            : "mysql-append-only",
        async append(entry) {
          if (
            entry.action === "control-center.content.osm-draft" &&
            ((which === "audit" && entry.result === "attempt") ||
              (which === "pending" && entry.result === "success"))
          )
            throw new Error("unavailable");
          if (entry.action === "control-center.content.osm-draft") {
            trace.push(entry.result);
            if (entry.result === "attempt" && which === "lost")
              actor.expiresAt = 1;
          }
          entries.push(entry);
        },
      },
      resolveOsmDraftPlan: async () => {
        trace.push("plan");
        return {
          scope: {
            source: "destination-owner",
            destination: {
              id: selection.destinationId,
              modules: { map: true },
            },
          },
          binding: selection,
          target:
            which === "changed" && trace.includes("attempt")
              ? "new"
              : "initial",
        };
      },
      provisionOsmDraft:
        which === "ok"
          ? undefined
          : async (plan) => {
              trace.push("provision");
              expect(plan.binding).toEqual(selection);
              if (which === "io") throw Error("private fixture");
              return which !== "refused";
            },
      claimAdminMutationReplay: ({ idempotencyKey }) =>
        idempotencyKey === "fixture:replay" ? "replay" : "claimed",
    };
    const { api } = fixture(actor, options);
    async function call(name, body, cookie = "", idempotencyKey) {
      const path = "/api/admin/v1/" + name;
      const response = responseRecorder();
      await api.handle(
        request(path, {
          method: "POST",
          headers: { cookie },
          body,
          idempotencyKey,
        }),
        response,
        new URL("http://localhost" + path),
      );
      return response;
    }
    const reason = "Synthetic editorial review";
    const step = await call("step-up", { password: "fixture-secret" });
    let cookie = step.headers.get("set-cookie").split(";")[0];
    if (which === "no-step") cookie = "";
    if (which === "support" || which === "orphan") {
      const support = await call("support/session", {
        effectiveUserId: "business-owner",
        reason,
      });
      cookie += "; " + support.headers.get("set-cookie").split(";")[0];
      options.orphanedSupport = which === "orphan";
    }
    options.rejectContentCsrf = which === "csrf";
    const body = { mode: "osm-draft", reason, ...selection };
    if (which === "foreign") body.destinationId = "sample-74";
    if (which === "locale") body.locale = "en-US";
    if (which === "version") body.osmVersion = 3;
    if (which === "inject") body.fields = { title: "forged", osmLatitude: 1 };
    if (which === "hash") body.fileSha256 = "a".repeat(64);
    const response = await call(
      "content",
      which === "ordinary" ? { id: "ordinary", reason } : body,
      cookie,
      which === "replay" ? "fixture:replay" : undefined,
    );
    return {
      entries,
      trace,
      writes,
      code: response.statusCode,
      result: JSON.parse(response.body),
    };
  }

  it("provisions once after audit and fresh plan, before creation", async () => {
    const r = await scenario("provision");
    expect(r.code).toBe(201);
    expect(r.trace).toEqual([
      "plan",
      "attempt",
      "plan",
      "provision",
      "create",
      "success",
    ]);
  });

  it.each([
    ["lost", 403, false],
    ["changed", 409, false],
    ["io", 503, true],
    ["refused", 503, true],
  ])(
    "audits preparation failure %s without creation",
    async (which, code, called) => {
      const r = await scenario(which);
      expect(r.code).toBe(code);
      expect(r.writes).toBe(0);
      expect(r.trace.includes("provision")).toBe(called);
      expect(r.trace.at(-1)).toBe("failure");
      expect(r.entries.at(-1).destinationId).toBe("sample-73");
      expect(JSON.stringify(r)).not.toContain("private fixture");
    },
  );

  it("attributes the authorized draft and distinguishes post-commit outcomes", async () => {
    const ok = await scenario("ok");
    expect(ok.code).toBe(201);
    expect(ok.writes).toBe(1);
    expect(ok.result.data).toMatchObject({
      decision: "review_only",
      status: "draft",
      version: 1,
    });
    expect(
      ok.entries
        .filter((e) => e.action === "control-center.content.osm-draft")
        .map((e) => [e.result, e.destinationId]),
    ).toEqual([
      ["attempt", "sample-73"],
      ["success", "sample-73"],
    ]);
    const uncertain = await scenario("unknown");
    expect(uncertain.code).toBe(503);
    expect(uncertain.result.error).toBe("OSM_COMMIT_UNKNOWN");
    expect(uncertain.entries.at(-1).result).toBe("unknown");
    expect(uncertain.writes).toBe(1);
    const pending = await scenario("pending");
    expect(pending.result.data.auditPending).toBe(true);
    expect(pending.writes).toBe(1);
    const ordinary = await scenario("ordinary");
    expect(ordinary.result.data.id).toBe("ordinary");
    expect(ordinary.writes).toBe(0);
  });

  it.each([
    ["no-step", 403],
    ["csrf", 403],
    ["locale", 503],
    ["version", 503],
    ["revoked", 403],
    ["support", 403],
    ["orphan", 403],
    ["foreign", 503],
    ["volatile", 503],
    ["audit", 503],
    ["inject", 400],
    ["hash", 400],
    ["replay", 409],
  ])("denies %s before insertion", async (which, code) => {
    const response = await scenario(which);
    expect(response.code).toBe(code);
    expect(response.writes).toBe(0);
    if (which !== "revoked") expect(response.trace).not.toContain("provision");
  });
});

describe("Control Center Admin API", () => {
  it("exposes a capability-backed PLATFORM_OWNER session", async () => {
    const { api } = fixture();
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/session"),
      response,
      new URL("http://localhost/api/admin/v1/session"),
    );

    expect(response.statusCode).toBe(200);
    const payload = JSON.parse(response.body);
    expect(payload.actor.canonicalRole).toBe("PLATFORM_OWNER");
    expect(payload.actor.capabilities).toContain("system.manage");
    expect(payload.actor.capabilities).toContain("support.impersonate");
  });

  it("denies a BUSINESS_OWNER from platform dashboard authority", async () => {
    const { api } = fixture({
      ...platformOwner,
      role: "BUSINESS_OWNER",
      businessIds: ["toca-do-morcego"],
    });
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/dashboard"),
      response,
      new URL("http://localhost/api/admin/v1/dashboard"),
    );

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({
      error: "ADMIN_SURFACE_DENIED",
      capability: "platform.read",
      reason: "platform_admin_surface_required",
    });
  });

  it("projects the full Control Center completion matrix on the dashboard", async () => {
    const available = (coverage) => ({ state: "available", coverage });
    const domainAdapters = {
      businesses: available(["profile"]),
      affiliates: available(["list", "detail"]),
      crm: available(["leads", "search"]),
      products: available(["list", "create-offer", "disable-offer"]),
      reservations: available(["list", "cancel-held"]),
      ticketing: available([
        "operator/check-in",
        "operator/offline-devices/provision",
        "operator/offline-devices/revoke",
      ]),
      orders: available(["orders-by-id"]),
      financial: available(["payments-by-id", "refund"]),
      content: available(["list", "lifecycle-transition"]),
      destinations: { state: "ready", coverage: ["list", "replace", "status"] },
    };
    const { api } = fixture(platformOwner, { domainAdapters });
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/dashboard"),
      response,
      new URL("http://localhost/api/admin/v1/dashboard"),
    );

    expect(response.statusCode).toBe(200);
    const modules = JSON.parse(response.body).modules;
    expect(Object.keys(modules).sort()).toEqual(
      [
        "affiliates",
        "audit",
        "businesses",
        "content",
        "crm",
        "destinations",
        "financial",
        "orders",
        "permissions",
        "products",
        "reservations",
        "settings",
        "support",
        "system",
        "ticketing",
        "users",
      ].sort(),
    );
    for (const name of [
      "businesses",
      "users",
      "affiliates",
      "crm",
      "products",
      "reservations",
      "ticketing",
      "orders",
      "financial",
      "content",
      "support",
      "permissions",
      "system",
      "settings",
    ]) {
      expect(modules[name].state).toBe("available");
    }
    expect(modules.destinations.state).toBe("ready");
    expect(modules.audit.state).toBe("runtime-projection");
  });

  it("passes the authenticated request into domain universal-search adapters", async () => {
    let received;
    const crm = {
      async search(input) {
        received = input;
        return [
          {
            type: "crm-lead",
            id: "42",
            title: "Toca do Morcego",
            context: "proposal_sent",
            href: "#crm",
          },
        ];
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { crm },
    });
    const req = request("/api/admin/v1/search?q=toca");
    const response = responseRecorder();

    await api.handle(
      req,
      response,
      new URL("http://localhost/api/admin/v1/search?q=toca"),
    );

    expect(response.statusCode).toBe(200);
    expect(received).toMatchObject({
      query: "toca",
      actor: { subject: "platform-owner" },
      request: req,
      effectiveUser: null,
    });
    expect(JSON.parse(response.body).results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "crm-lead",
          title: "Toca do Morcego",
          domain: "crm",
        }),
      ]),
    );
  });

  it("blocks business identities from every admin namespace before domain adapters", async () => {
    const { api } = fixture({
      ...platformOwner,
      role: "BUSINESS_OWNER",
      businessIds: ["toca-do-morcego"],
    });
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/businesses/toca-do-morcego/profile", {
        method: "PUT",
      }),
      response,
      new URL(
        "http://localhost/api/admin/v1/businesses/toca-do-morcego/profile",
      ),
    );

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({
      error: "ADMIN_SURFACE_DENIED",
      capability: "business.update",
    });
  });

  it("requires an idempotency key before an authenticated admin mutation", async () => {
    let ownerCalls = 0;
    const content = {
      async handle({ response }) {
        ownerCalls += 1;
        response.statusCode = 200;
        response.end(JSON.stringify({ success: true }));
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { content },
    });
    const path = "/api/admin/v1/content/entries/article-1";
    const response = responseRecorder();

    await api.handle(
      request(path, {
        method: "POST",
        idempotencyKey: null,
        body: { title: "Morro Digital" },
      }),
      response,
      new URL("http://localhost" + path),
    );

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toEqual({
      error: "IDEMPOTENCY_KEY_REQUIRED",
    });
    expect(ownerCalls).toBe(0);
  });

  it("blocks exact replay and divergent idempotency reuse before domain owner execution", async () => {
    let ownerCalls = 0;
    let claims = 0;
    const observed = [];
    const content = {
      async handle({ response }) {
        ownerCalls += 1;
        response.statusCode = 200;
        response.end(JSON.stringify({ success: true }));
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { content },
      claimAdminMutationReplay(input) {
        claims += 1;
        observed.push(input);
        if (claims === 1) return "claimed";
        if (claims === 2) return "replay";
        return "conflict";
      },
    });
    const path = "/api/admin/v1/content/entries/article-1";
    const key = "cc:test:stable-key";

    const first = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        idempotencyKey: key,
        body: { title: "A", nested: { b: 2, a: 1 } },
      }),
      first,
      new URL("http://localhost" + path),
    );
    expect(first.statusCode).toBe(200);
    expect(ownerCalls).toBe(1);

    const replayed = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        idempotencyKey: key,
        body: { nested: { a: 1, b: 2 }, title: "A" },
      }),
      replayed,
      new URL("http://localhost" + path),
    );
    expect(replayed.statusCode).toBe(409);
    expect(JSON.parse(replayed.body)).toEqual({
      error: "ADMIN_MUTATION_REPLAYED",
      replayed: true,
    });
    expect(ownerCalls).toBe(1);

    const conflict = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        idempotencyKey: key,
        body: { title: "B" },
      }),
      conflict,
      new URL("http://localhost" + path),
    );
    expect(conflict.statusCode).toBe(409);
    expect(JSON.parse(conflict.body)).toEqual({
      error: "ADMIN_IDEMPOTENCY_CONFLICT",
      replayed: false,
    });
    expect(ownerCalls).toBe(1);
    expect(observed).toHaveLength(3);
    expect(observed[0]).toMatchObject({
      actorSubject: "platform-owner",
      idempotencyKey: key,
      policy: { ttlMs: 86_400_000 },
    });
    expect(observed[0].requestFingerprint).toMatch(/^[a-f0-9]{64}$/u);
    expect(observed[1].requestFingerprint).toBe(observed[0].requestFingerprint);
    expect(observed[2].requestFingerprint).not.toBe(
      observed[0].requestFingerprint,
    );
  });

  it("rate limits authenticated admin mutations before domain owner execution", async () => {
    let limiterCalls = 0;
    let ownerCalls = 0;
    const observed = [];
    const content = {
      async handle({ response }) {
        ownerCalls += 1;
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ success: true }));
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { content },
      consumeAdminMutationAttempt(input) {
        limiterCalls += 1;
        observed.push(input);
        return limiterCalls === 1;
      },
    });
    const path = "/api/admin/v1/content/entries/article-1";

    const first = responseRecorder();
    await api.handle(
      request(path, { method: "POST" }),
      first,
      new URL("http://localhost" + path),
    );
    expect(first.statusCode).toBe(200);
    expect(ownerCalls).toBe(1);

    const limited = responseRecorder();
    await api.handle(
      request(path, { method: "POST" }),
      limited,
      new URL("http://localhost" + path),
    );
    expect(limited.statusCode).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(JSON.parse(limited.body)).toEqual({
      error: "ADMIN_RATE_LIMITED",
      namespace: "content",
      retryAfterSeconds: 60,
    });
    expect(ownerCalls).toBe(1);
    expect(observed).toEqual([
      {
        actorSubject: "platform-owner",
        namespace: "content",
        policy: { windowMs: 60_000, limit: 30 },
      },
      {
        actorSubject: "platform-owner",
        namespace: "content",
        policy: { windowMs: 60_000, limit: 30 },
      },
    ]);
  });

  it("lists identity projections without password or secret material", async () => {
    const { api } = fixture();
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/users"),
      response,
      new URL("http://localhost/api/admin/v1/users"),
    );

    expect(response.statusCode).toBe(200);
    const payload = JSON.parse(response.body);
    expect(payload.users).toHaveLength(2);
    expect(JSON.stringify(payload)).not.toContain("password");
    expect(JSON.stringify(payload)).not.toContain("secret");
  });

  it("governs account block, reactivate and role changes behind step-up", async () => {
    const { api } = fixture();
    const path = "/api/admin/v1/users/business-owner/block";

    const withoutStepUp = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        body: {
          reason: "Conta comprometida em investigação administrativa",
          confirmation: "BLOQUEAR",
        },
      }),
      withoutStepUp,
      new URL("http://localhost" + path),
    );
    expect(withoutStepUp.statusCode).toBe(403);
    expect(JSON.parse(withoutStepUp.body).error).toBe("STEP_UP_REQUIRED");

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const blocked = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Conta comprometida em investigação administrativa",
          confirmation: "BLOQUEAR",
        },
      }),
      blocked,
      new URL("http://localhost" + path),
    );
    expect(blocked.statusCode).toBe(200);
    expect(JSON.parse(blocked.body)).toMatchObject({
      success: true,
      user: { id: "business-owner", status: "blocked" },
      revokedSessions: 1,
    });

    const reactivated = responseRecorder();
    const reactivatePath = "/api/admin/v1/users/business-owner/reactivate";
    await api.handle(
      request(reactivatePath, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Investigação concluída e acesso liberado",
          confirmation: "REATIVAR",
        },
      }),
      reactivated,
      new URL("http://localhost" + reactivatePath),
    );
    expect(reactivated.statusCode).toBe(200);
    expect(JSON.parse(reactivated.body).user.status).toBe("active");

    const roleChanged = responseRecorder();
    const rolePath = "/api/admin/v1/users/business-owner/role";
    await api.handle(
      request(rolePath, {
        method: "POST",
        headers: { cookie },
        body: {
          role: "BUSINESS_MANAGER",
          reason: "Ajuste de autoridade solicitado pela operação",
          confirmation: "ALTERAR PERFIL",
        },
      }),
      roleChanged,
      new URL("http://localhost" + rolePath),
    );
    expect(roleChanged.statusCode).toBe(200);
    expect(JSON.parse(roleChanged.body)).toMatchObject({
      user: {
        id: "business-owner",
        role: "BUSINESS_MANAGER",
        configuredRole: "BUSINESS_OWNER",
      },
      revokedSessions: 1,
    });
  });

  it("governs Ticketing check-in and offline device lifecycle behind step-up", async () => {
    const calls = [];
    const ticketing = {
      async handle({ request: ownerRequest, response, requestUrl }) {
        const chunks = [];
        for await (const chunk of ownerRequest) chunks.push(chunk);
        const body = chunks.length
          ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
          : {};
        calls.push({ pathname: requestUrl.pathname, body });

        if (requestUrl.pathname.endsWith("/operator/check-in")) {
          response.statusCode = 200;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ data: { status: "checked_in" } }));
          return;
        }
        if (
          requestUrl.pathname.endsWith("/operator/offline-devices") &&
          !requestUrl.pathname.endsWith("/revoke")
        ) {
          response.statusCode = 201;
          response.setHeader("Content-Type", "application/json");
          response.end(
            JSON.stringify({
              data: {
                token: "device-token-one-time",
                claims: {
                  deviceId: "tdv_device_0001",
                  destinationId: "morro-de-sao-paulo",
                },
              },
            }),
          );
          return;
        }
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            data: {
              deviceId: "tdv_device_0001",
              revokedAt: "2026-09-21T12:00:00.000Z",
            },
          }),
        );
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { ticketing },
    });

    const checkInPath = "/api/admin/v1/ticketing/operator/check-in";
    const withoutStepUp = responseRecorder();
    await api.handle(
      request(checkInPath, {
        method: "POST",
        body: {
          qrPayload: "ticketing:qr:fixture",
          reason: "Validar ticket apresentado na operação",
          confirmation: "VALIDAR CHECK-IN",
        },
      }),
      withoutStepUp,
      new URL("http://localhost" + checkInPath),
    );
    expect(withoutStepUp.statusCode).toBe(403);
    expect(JSON.parse(withoutStepUp.body).error).toBe("STEP_UP_REQUIRED");
    expect(calls).toHaveLength(0);

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const stepUpCookie = String(stepUp.headers.get("set-cookie")).split(
      ";",
      1,
    )[0];

    const checkIn = responseRecorder();
    await api.handle(
      request(checkInPath, {
        method: "POST",
        headers: { cookie: stepUpCookie },
        body: {
          qrPayload: "ticketing:qr:fixture",
          reason: "Validar ticket apresentado na operação",
          confirmation: "VALIDAR CHECK-IN",
        },
      }),
      checkIn,
      new URL("http://localhost" + checkInPath),
    );
    expect(checkIn.statusCode).toBe(200);

    const provisionPath = "/api/admin/v1/ticketing/operator/offline-devices";
    const provision = responseRecorder();
    await api.handle(
      request(provisionPath, {
        method: "POST",
        headers: { cookie: stepUpCookie },
        body: {
          deviceId: "tdv_device_0001",
          destinationId: "morro-de-sao-paulo",
          ttlSeconds: 3600,
          reason: "Provisionar dispositivo autorizado para check-in offline",
          confirmation: "PROVISIONAR DISPOSITIVO",
        },
      }),
      provision,
      new URL("http://localhost" + provisionPath),
    );
    expect(provision.statusCode).toBe(201);
    expect(JSON.parse(provision.body).data.token).toBe("device-token-one-time");

    const revokePath =
      "/api/admin/v1/ticketing/operator/offline-devices/tdv_device_0001/revoke";
    const revoke = responseRecorder();
    await api.handle(
      request(revokePath, {
        method: "POST",
        headers: { cookie: stepUpCookie },
        body: {
          reason: "Revogar dispositivo após encerramento da operação",
          confirmation: "REVOGAR DISPOSITIVO",
        },
      }),
      revoke,
      new URL("http://localhost" + revokePath),
    );
    expect(revoke.statusCode).toBe(200);

    expect(calls).toEqual([
      {
        pathname: checkInPath,
        body: { qrPayload: "ticketing:qr:fixture" },
      },
      {
        pathname: provisionPath,
        body: {
          deviceId: "tdv_device_0001",
          destinationId: "morro-de-sao-paulo",
          ttlSeconds: 3600,
        },
      },
      {
        pathname: revokePath,
        body: {},
      },
    ]);

    const support = responseRecorder();
    await api.handle(
      request("/api/admin/v1/support/session", {
        method: "POST",
        body: {
          effectiveUserId: "business-owner",
          reason: "Investigar operação sem assumir autoridade crítica",
        },
      }),
      support,
      new URL("http://localhost/api/admin/v1/support/session"),
    );
    expect(support.statusCode).toBe(201);
    const supportCookie = String(support.headers.get("set-cookie")).split(
      ";",
      1,
    )[0];

    const deniedInSupport = responseRecorder();
    await api.handle(
      request(checkInPath, {
        method: "POST",
        headers: {
          cookie: `${supportCookie}; ${stepUpCookie}`,
        },
        body: {
          qrPayload: "ticketing:qr:fixture",
          reason: "Ação crítica deve ser negada durante suporte",
          confirmation: "VALIDAR CHECK-IN",
        },
      }),
      deniedInSupport,
      new URL("http://localhost" + checkInPath),
    );
    expect(deniedInSupport.statusCode).toBe(403);
    expect(JSON.parse(deniedInSupport.body).error).toBe(
      "SUPPORT_MODE_CRITICAL_ACTION_DENIED",
    );
    expect(calls).toHaveLength(3);
  });

  it("creates and disables Ticketing offers only through governed owner commands", async () => {
    const calls = [];
    const products = {
      async readOffer(inventoryId) {
        return {
          status: "found",
          data: {
            projection: {
              businessId: "business-owner",
              offer: { id: inventoryId, enabled: true },
            },
          },
        };
      },
      async createBusinessOffer(input) {
        calls.push({ operation: "create", input });
        return {
          status: "created",
          data: {
            id: "mpi_admin_created_0000000000000000",
            businessId: input.businessId,
            enabled: true,
          },
        };
      },
      async disableBusinessOffer(input) {
        calls.push({ operation: "disable", input });
        return {
          status: "updated",
          data: {
            id: input.inventoryId,
            businessId: input.businessId,
            enabled: false,
          },
        };
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { products },
    });

    const createPath = "/api/admin/v1/products/offers";
    const noStepUp = responseRecorder();
    await api.handle(
      request(createPath, {
        method: "POST",
        body: {
          businessId: "business-owner",
          requestKey: "offer_admin_0001",
          offer: { productKind: "tour" },
          reason: "Criar oferta aprovada pela operação comercial",
          confirmation: "CRIAR OFERTA",
        },
      }),
      noStepUp,
      new URL("http://localhost" + createPath),
    );
    expect(noStepUp.statusCode).toBe(403);
    expect(JSON.parse(noStepUp.body).error).toBe("STEP_UP_REQUIRED");
    expect(calls).toHaveLength(0);

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const created = responseRecorder();
    await api.handle(
      request(createPath, {
        method: "POST",
        headers: { cookie },
        body: {
          businessId: "business-owner",
          requestKey: "offer_admin_0001",
          offer: {
            productKind: "tour",
            productReference: "volta-a-ilha-admin",
            label: "Volta a Ilha Admin",
          },
          reason: "Criar oferta aprovada pela operação comercial",
          confirmation: "CRIAR OFERTA",
        },
      }),
      created,
      new URL("http://localhost" + createPath),
    );
    expect(created.statusCode).toBe(201);
    expect(JSON.parse(created.body)).toMatchObject({
      data: {
        businessId: "business-owner",
        enabled: true,
      },
    });

    const disablePath =
      "/api/admin/v1/products/mpi_admin_created_0000000000000000/disable";
    const disabled = responseRecorder();
    await api.handle(
      request(disablePath, {
        method: "POST",
        headers: { cookie },
        body: {
          businessId: "business-owner",
          reason: "Encerrar oferta sem reescrever histórico comercial",
          confirmation: "DESATIVAR OFERTA",
        },
      }),
      disabled,
      new URL("http://localhost" + disablePath),
    );
    expect(disabled.statusCode).toBe(200);
    expect(JSON.parse(disabled.body).data.enabled).toBe(false);
    expect(calls.map((entry) => entry.operation)).toEqual([
      "create",
      "disable",
    ]);
  });

  it("fails closed when a product offer is attributed to another business", async () => {
    const calls = [];
    const { api } = fixture(platformOwner, {
      domainAdapters: {
        products: {
          async readOffer(inventoryId) {
            return {
              status: "found",
              data: {
                projection: {
                  businessId: "business-other",
                  offer: { id: inventoryId, enabled: true },
                },
              },
            };
          },
          async createBusinessOffer(input) {
            calls.push(input);
            return { status: "created", data: {} };
          },
          async disableBusinessOffer(input) {
            calls.push(input);
            return { status: "updated", data: {} };
          },
        },
      },
    });

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const path =
      "/api/admin/v1/products/mpi_admin_foreign_0000000000000000/disable";
    const response = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          businessId: "business-owner",
          reason: "Tentativa deve respeitar vínculo owner da oferta",
          confirmation: "DESATIVAR OFERTA",
        },
      }),
      response,
      new URL("http://localhost" + path),
    );
    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).error).toBe(
      "BUSINESS_OFFER_SCOPE_MISMATCH",
    );
    expect(calls).toHaveLength(0);
  });

  it("cancels only held reservations behind step-up and owner authority", async () => {
    const calls = [];
    const reservations = {
      async readReservation(reservationId) {
        return {
          status: "found",
          data: {
            reservation: {
              id: reservationId,
              status: "held",
            },
          },
        };
      },
      async cancelHeldReservation(input) {
        calls.push(input);
        return {
          status: "updated",
          data: {
            previousState: { id: input.reservationId, status: "held" },
            newState: { id: input.reservationId, status: "cancelled" },
            replayed: false,
          },
        };
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { reservations },
    });
    const path = "/api/admin/v1/reservations/trv_admin_held_0001/cancel";

    const withoutStepUp = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        body: {
          reason: "Cancelar hold solicitado antes da confirmação financeira",
          confirmation: "CANCELAR RESERVA",
        },
      }),
      withoutStepUp,
      new URL("http://localhost" + path),
    );
    expect(withoutStepUp.statusCode).toBe(403);
    expect(JSON.parse(withoutStepUp.body).error).toBe("STEP_UP_REQUIRED");
    expect(calls).toHaveLength(0);

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const wrongConfirmation = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Cancelar hold solicitado antes da confirmação financeira",
          confirmation: "CANCELAR",
        },
      }),
      wrongConfirmation,
      new URL("http://localhost" + path),
    );
    expect(wrongConfirmation.statusCode).toBe(400);
    expect(JSON.parse(wrongConfirmation.body).error).toBe(
      "TEXT_CONFIRMATION_REQUIRED",
    );
    expect(calls).toHaveLength(0);

    const cancelled = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Cancelar hold solicitado antes da confirmação financeira",
          confirmation: "CANCELAR RESERVA",
        },
      }),
      cancelled,
      new URL("http://localhost" + path),
    );
    expect(cancelled.statusCode).toBe(200);
    expect(JSON.parse(cancelled.body)).toMatchObject({
      data: {
        previousState: { status: "held" },
        newState: { status: "cancelled" },
      },
    });
    expect(calls).toEqual([
      {
        reservationId: "trv_admin_held_0001",
        actorReference: "platform-owner",
      },
    ]);
  });

  it("rejects administrative cancellation after a reservation leaves held state", async () => {
    const calls = [];
    const { api } = fixture(platformOwner, {
      domainAdapters: {
        reservations: {
          async readReservation(reservationId) {
            return {
              status: "found",
              data: {
                reservation: { id: reservationId, status: "confirmed" },
              },
            };
          },
          async cancelHeldReservation(input) {
            calls.push(input);
            return { status: "updated", data: {} };
          },
        },
      },
    });

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];
    const path = "/api/admin/v1/reservations/trv_admin_confirmed_0001/cancel";
    const response = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Tentativa deve respeitar o estado owner confirmado",
          confirmation: "CANCELAR RESERVA",
        },
      }),
      response,
      new URL("http://localhost" + path),
    );

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).error).toBe(
      "TICKETING_RESERVATION_NOT_HELD",
    );
    expect(calls).toHaveLength(0);
  });

  it("fails closed when a domain admin contract is not registered", async () => {
    const { api } = fixture();
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/financial"),
      response,
      new URL("http://localhost/api/admin/v1/financial"),
    );

    expect(response.statusCode).toBe(501);
    expect(JSON.parse(response.body)).toMatchObject({
      error: "DOMAIN_ADMIN_CONTRACT_NOT_REGISTERED",
      domain: "financial",
      invariant: "NO_DIRECT_TABLE_BYPASS",
    });
  });

  it("requires reauthentication before issuing a step-up session", async () => {
    const { api } = fixture();

    const denied = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "incorrect-fixture-value" },
      }),
      denied,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    expect(denied.statusCode).toBe(403);
    expect(JSON.parse(denied.body).error).toBe(
      "STEP_UP_REAUTHENTICATION_FAILED",
    );

    const accepted = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      accepted,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    expect(accepted.statusCode).toBe(201);
    expect(accepted.headers.get("set-cookie")).toContain("md_control_step_up=");
    expect(JSON.parse(accepted.body).stepUp.method).toBe("password");
  });

  it.each([
    ["anonymous", null, 401, "AUTH_REQUIRED"],
    ["expired-session resolver", null, 401, "AUTH_REQUIRED"],
    [
      "BUSINESS_VIEWER",
      {
        ...platformOwner,
        role: "BUSINESS_VIEWER",
        businessIds: ["toca-do-morcego"],
      },
      403,
      "ADMIN_SURFACE_DENIED",
    ],
  ])(
    "%s cannot distinguish existing and missing session-list targets",
    async (_label, actor, status, error) => {
      for (const userId of ["business-owner", "synthetic-missing-user"]) {
        const calls = [];
        const { api } = fixture(actor, {
          onAuthCall(name) {
            calls.push(name);
            if (name !== "resolveSession") {
              throw new Error("DENIED_REQUEST_REACHED_USER_OR_SESSION_LOOKUP");
            }
          },
        });
        const response = responseRecorder();
        const path = `/api/admin/v1/users/${userId}/sessions`;
        const input = request(path);
        input[Symbol.asyncIterator] = async function* () {
          throw new Error("DENIED_REQUEST_READ_BODY");
        };
        await api.handle(input, response, new URL(`http://localhost${path}`));
        expect(response.statusCode).toBe(status);
        expect(JSON.parse(response.body).error).toBe(error);
        expect(calls).toEqual(["resolveSession"]);
      }
    },
  );

  it.each([
    [
      "business-owner",
      200,
      ["resolveSession", "findConfiguredUser", "listUserSessions"],
    ],
    ["synthetic-missing-user", 404, ["resolveSession", "findConfiguredUser"]],
  ])(
    "authorizes before resolving the target %s",
    async (userId, status, expectedCalls) => {
      const calls = [];
      const { api } = fixture(platformOwner, {
        onAuthCall(name) {
          calls.push(name);
        },
      });
      const response = responseRecorder();
      const path = `/api/admin/v1/users/${userId}/sessions`;
      await api.handle(
        request(path),
        response,
        new URL(`http://localhost${path}`),
      );
      expect(response.statusCode).toBe(status);
      expect(calls).toEqual(expectedCalls);
      if (status === 404) {
        expect(JSON.parse(response.body).error).toBe("USER_NOT_FOUND");
      } else {
        expect(JSON.parse(response.body).sessions).toHaveLength(1);
      }
    },
  );

  describe("session-route admission before target lookup", () => {
    const businessSession = {
      ...platformOwner,
      subject: businessOwner.id,
      email: businessOwner.email,
      role: "BUSINESS_OWNER",
      businessIds: ["toca-do-morcego"],
    };
    const auditor = { ...platformOwner, role: "AUDITOR" };
    const targets = ["business-owner", "synthetic-missing-user"];
    const handles = ["a".repeat(64), "b".repeat(64)];
    const unsupportedRoutes = [
      ["HEAD", ""],
      ["PUT", ""],
      ["HEAD", `/${handles[0]}/revoke`],
      ["PUT", `/${handles[0]}/revoke`],
    ];

    it.each([
      ["anonymous", null, 401, "AUTH_REQUIRED"],
      ["business owner", businessSession, 403, "ADMIN_SURFACE_DENIED"],
      ["auditor", auditor, 403, "CAPABILITY_DENIED"],
    ])(
      "denies %s revocation without disclosing the target user or session",
      async (_label, actor, status, error) => {
        const payloads = [];
        for (const userId of targets) {
          for (const handle of handles) {
            const calls = [];
            const { api } = fixture(actor, {
              onAuthCall(name) {
                calls.push(name);
                if (name !== "resolveSession") {
                  throw new Error("DENIED_REVOCATION_REACHED_TARGET_LOOKUP");
                }
              },
            });
            const path = `/api/admin/v1/users/${userId}/sessions/${handle}/revoke`;
            const response = responseRecorder();
            await api.handle(
              request(path, {
                method: "POST",
                body: {
                  reason: "Authorized test of admission ordering",
                  confirmation: "REVOGAR",
                },
              }),
              response,
              new URL(`http://localhost${path}`),
            );
            expect(response.statusCode).toBe(status);
            const payload = JSON.parse(response.body);
            expect(payload).toMatchObject({
              error,
              capability: "users.sessions.revoke",
            });
            expect(calls.length).toBeGreaterThan(0);
            expect(calls.every((name) => name === "resolveSession")).toBe(true);
            expect(response.body).not.toContain(userId);
            expect(response.body).not.toContain(handle);
            expect(response.body).not.toContain("alreadyRevoked");
            payloads.push(payload);
          }
        }
        for (const payload of payloads) expect(payload).toEqual(payloads[0]);
      },
    );

    it.each([
      ["anonymous", null, 401, "AUTH_REQUIRED"],
      ["business owner", businessSession, 403, "ADMIN_SURFACE_DENIED"],
    ])(
      "denies %s unsupported session methods before target lookup",
      async (_label, actor, status, error) => {
        for (const [method, suffix] of unsupportedRoutes) {
          const payloads = [];
          for (const userId of targets) {
            const calls = [];
            const { api } = fixture(actor, {
              onAuthCall(name) {
                calls.push(name);
                if (name !== "resolveSession") {
                  throw new Error("DENIED_METHOD_REACHED_TARGET_LOOKUP");
                }
              },
            });
            const path = `/api/admin/v1/users/${userId}/sessions${suffix}`;
            const response = responseRecorder();
            await api.handle(
              request(path, { method }),
              response,
              new URL(`http://localhost${path}`),
            );
            expect(response.statusCode).toBe(status);
            const payload = JSON.parse(response.body);
            expect(payload).toMatchObject({ error, capability: "users.read" });
            expect(calls.length).toBeGreaterThan(0);
            expect(calls.every((name) => name === "resolveSession")).toBe(true);
            expect(response.body).not.toContain(userId);
            payloads.push(payload);
          }
          expect(payloads[0]).toEqual(payloads[1]);
        }
      },
    );

    it.each([
      ["platform owner", platformOwner],
      ["auditor", auditor],
    ])(
      "preserves authorized %s reads and unsupported-method status without revocation",
      async (_label, actor) => {
        for (const [method, suffix] of [["GET", ""], ...unsupportedRoutes]) {
          for (const userId of targets) {
            const calls = [];
            const { api } = fixture(actor, {
              onAuthCall(name) {
                calls.push(name);
              },
            });
            const path = `/api/admin/v1/users/${userId}/sessions${suffix}`;
            const response = responseRecorder();
            await api.handle(
              request(path, { method }),
              response,
              new URL(`http://localhost${path}`),
            );
            const exists = userId === businessOwner.id;
            const allowedRead = method === "GET" && suffix === "";
            expect(response.statusCode).toBe(
              exists ? (allowedRead ? 200 : 405) : 404,
            );
            expect(calls[0]).toBe("resolveSession");
            expect(
              calls.filter((name) => name === "findConfiguredUser"),
            ).toHaveLength(1);
            expect(calls).not.toContain("revokeUserSession");
            if (exists && allowedRead) {
              expect(calls).toContain("listUserSessions");
              expect(JSON.parse(response.body).sessions).toHaveLength(1);
            } else {
              expect(calls).not.toContain("listUserSessions");
              expect(JSON.parse(response.body).error).toBe(
                exists ? "METHOD_NOT_ALLOWED" : "USER_NOT_FOUND",
              );
            }
          }
        }
      },
    );
  });

  it("lists user sessions without exposing raw session identifiers", async () => {
    const { api } = fixture();
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/users/business-owner/sessions"),
      response,
      new URL("http://localhost/api/admin/v1/users/business-owner/sessions"),
    );

    expect(response.statusCode).toBe(200);
    const payload = JSON.parse(response.body);
    expect(payload.sessions).toHaveLength(1);
    expect(payload.sessions[0].handle).toBe("a".repeat(64));
    expect(JSON.stringify(payload)).not.toContain("sessionId");
  });

  it("requires step-up and reason before revoking a user session", async () => {
    const { api } = fixture();
    const sessionHandle = "a".repeat(64);

    const withoutStepUp = responseRecorder();
    await api.handle(
      request(
        `/api/admin/v1/users/business-owner/sessions/${sessionHandle}/revoke`,
        {
          method: "POST",
          body: {
            reason: "Support investigation requires session revocation",
            confirmation: "REVOGAR",
          },
        },
      ),
      withoutStepUp,
      new URL(
        `http://localhost/api/admin/v1/users/business-owner/sessions/${sessionHandle}/revoke`,
      ),
    );
    expect(withoutStepUp.statusCode).toBe(403);
    expect(JSON.parse(withoutStepUp.body).error).toBe("STEP_UP_REQUIRED");

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const withoutConfirmation = responseRecorder();
    await api.handle(
      request(
        `/api/admin/v1/users/business-owner/sessions/${sessionHandle}/revoke`,
        {
          method: "POST",
          headers: { cookie },
          body: {
            reason: "Support investigation requires session revocation",
            confirmation: "WRONG",
          },
        },
      ),
      withoutConfirmation,
      new URL(
        `http://localhost/api/admin/v1/users/business-owner/sessions/${sessionHandle}/revoke`,
      ),
    );
    expect(withoutConfirmation.statusCode).toBe(400);
    expect(JSON.parse(withoutConfirmation.body).error).toBe(
      "TEXT_CONFIRMATION_REQUIRED",
    );

    const revoked = responseRecorder();
    await api.handle(
      request(
        `/api/admin/v1/users/business-owner/sessions/${sessionHandle}/revoke`,
        {
          method: "POST",
          headers: { cookie },
          body: {
            reason: "Support investigation requires session revocation",
            confirmation: "REVOGAR",
          },
        },
      ),
      revoked,
      new URL(
        `http://localhost/api/admin/v1/users/business-owner/sessions/${sessionHandle}/revoke`,
      ),
    );

    expect(revoked.statusCode).toBe(200);
    expect(JSON.parse(revoked.body)).toMatchObject({
      success: true,
      userId: "business-owner",
      sessionHandle,
      alreadyRevoked: false,
    });
  });

  it("requires step-up and exact confirmation before delegating a refund", async () => {
    const calls = [];
    const financial = {
      async resolvePaymentTenant() {
        return { status: "found", tenantId: "toca-do-morcego" };
      },
      async refund(input) {
        calls.push(input);
        input.response.statusCode = 202;
        input.response.end(
          JSON.stringify({
            data: {
              refundId: "rfd_admin_0001",
              paymentId: input.paymentId,
              status: "PENDING",
              replayed: false,
            },
          }),
        );
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { financial },
    });
    const path = "/api/admin/v1/financial/refunds/pay_admin_0001";

    const withoutStepUp = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        body: {
          reason: "Customer requested a verified administrative refund",
          confirmation: "REFUNDAR",
        },
      }),
      withoutStepUp,
      new URL("http://localhost" + path),
    );
    expect(withoutStepUp.statusCode).toBe(403);
    expect(JSON.parse(withoutStepUp.body).error).toBe("STEP_UP_REQUIRED");
    expect(calls).toHaveLength(0);

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const wrongConfirmation = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Customer requested a verified administrative refund",
          confirmation: "WRONG",
        },
      }),
      wrongConfirmation,
      new URL("http://localhost" + path),
    );
    expect(wrongConfirmation.statusCode).toBe(400);
    expect(JSON.parse(wrongConfirmation.body).error).toBe(
      "TEXT_CONFIRMATION_REQUIRED",
    );
    expect(calls).toHaveLength(0);

    const accepted = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Customer requested a verified administrative refund",
          confirmation: "REFUNDAR",
        },
      }),
      accepted,
      new URL("http://localhost" + path),
    );
    expect(accepted.statusCode).toBe(202);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      paymentId: "pay_admin_0001",
      reason: "Customer requested a verified administrative refund",
    });
  });

  it("denies financial mutations when Support Mode tenant differs from the resource tenant", async () => {
    const calls = [];
    const financial = {
      async resolvePaymentTenant() {
        return { status: "found", tenantId: "other-business" };
      },
      async refund(input) {
        calls.push(input);
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { financial },
    });

    const supportResponse = responseRecorder();
    await api.handle(
      request("/api/admin/v1/support/session", {
        method: "POST",
        body: {
          effectiveUserId: "business-owner",
          reason: "Reproduzir problema financeiro reportado pela empresa",
        },
      }),
      supportResponse,
      new URL("http://localhost/api/admin/v1/support/session"),
    );
    expect(supportResponse.statusCode).toBe(201);
    const supportCookie = String(
      supportResponse.headers.get("set-cookie"),
    ).split(";", 1)[0];

    const stepUpResponse = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUpResponse,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    expect(stepUpResponse.statusCode).toBe(201);
    const stepUpCookie = String(stepUpResponse.headers.get("set-cookie")).split(
      ";",
      1,
    )[0];

    const response = responseRecorder();
    const path = "/api/admin/v1/financial/refunds/pay_admin_0001";
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie: `${supportCookie}; ${stepUpCookie}` },
        body: {
          reason: "Attempt against a different tenant must fail closed",
          confirmation: "REFUNDAR",
        },
      }),
      response,
      new URL("http://localhost" + path),
    );

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).error).toBe("SUPPORT_SCOPE_MISMATCH");
    expect(calls).toHaveLength(0);
  });

  it("denies Control Center financial effects in production even after step-up", async () => {
    const calls = [];
    const { api } = fixture(platformOwner, {
      production: true,
      domainAdapters: {
        financial: {
          async refund(input) {
            calls.push(input);
          },
        },
      },
    });

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    expect(stepUp.statusCode).toBe(201);
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const response = responseRecorder();
    const path = "/api/admin/v1/financial/refunds/pay_admin_0001";
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Production refund must remain explicitly unauthorized",
          confirmation: "REFUNDAR",
        },
      }),
      response,
      new URL("http://localhost" + path),
    );

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).error).toBe(
      "PRODUCTION_FINANCIAL_EFFECT_NOT_AUTHORIZED",
    );
    expect(calls).toHaveLength(0);
  });

  it("requires step-up before Destination mutations and persists owner audit metadata", async () => {
    const calls = [];
    const destination = {
      async handle({ response }) {
        calls.push("mutation");
        response.statusCode = 200;
        response.end(JSON.stringify({ status: "updated" }));
        return {
          reason: "Manutenção programada",
          entityType: "destination",
          entityId: "morro-de-sao-paulo",
          previousState: { status: "active", version: 1 },
          newState: { status: "suspended", version: 2 },
        };
      },
    };
    const { api, events } = fixture(platformOwner, {
      domainAdapters: { destinations: destination },
    });
    const path = "/api/admin/v1/destinations/morro-de-sao-paulo";

    const withoutStepUp = responseRecorder();
    await api.handle(
      request(path, {
        method: "PATCH",
        body: {
          status: "suspended",
          reason: "Manutenção programada",
        },
      }),
      withoutStepUp,
      new URL("http://localhost" + path),
    );
    expect(withoutStepUp.statusCode).toBe(403);
    expect(JSON.parse(withoutStepUp.body).error).toBe("STEP_UP_REQUIRED");
    expect(calls).toHaveLength(0);

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const accepted = responseRecorder();
    await api.handle(
      request(path, {
        method: "PATCH",
        headers: { cookie },
        body: {
          status: "suspended",
          reason: "Manutenção programada",
        },
      }),
      accepted,
      new URL("http://localhost" + path),
    );

    expect(accepted.statusCode).toBe(200);
    expect(calls).toEqual(["mutation"]);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "audit",
          attributes: expect.objectContaining({
            action: "control-center.destinations.mutation.complete",
            entityType: "destination",
            entityId: "morro-de-sao-paulo",
            reason: "Manutenção programada",
            result: "success",
          }),
        }),
      ]),
    );
  });

  it("derives the business directory from identity memberships only", async () => {
    const { api } = fixture();
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/businesses"),
      response,
      new URL("http://localhost/api/admin/v1/businesses"),
    );

    const payload = JSON.parse(response.body);
    expect(response.statusCode).toBe(200);
    expect(payload.authority).toBe("read-only-directory");
    expect(payload.mutationContract).toBe("BUSINESS_ADMIN_CONTRACT_REQUIRED");
    expect(payload.businesses[0].id).toBe("toca-do-morcego");
  });
});

describe("Control Center Affiliates critical actions", () => {
  it("requires step-up and exact confirmation before suspending an Affiliate membership", async () => {
    const calls = [];
    const affiliates = {
      async changeMembershipStatus(input) {
        calls.push(input);
        return {
          status: "updated",
          data: {
            membership: {
              affiliateId: input.affiliateId,
              programId: input.programId,
              status: input.status,
            },
          },
        };
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { affiliates },
    });
    const path =
      "/api/admin/v1/affiliates/aff_admin_0001/memberships/prog_admin_0001/suspend";

    const withoutStepUp = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        body: {
          reason: "Suspender membership durante investigação administrativa",
          confirmation: "SUSPENDER",
        },
      }),
      withoutStepUp,
      new URL("http://localhost" + path),
    );
    expect(withoutStepUp.statusCode).toBe(403);
    expect(JSON.parse(withoutStepUp.body).error).toBe("STEP_UP_REQUIRED");
    expect(calls).toHaveLength(0);

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    expect(stepUp.statusCode).toBe(201);
    const cookie = String(stepUp.headers.get("set-cookie")).split(";", 1)[0];

    const wrongConfirmation = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Suspender membership durante investigação administrativa",
          confirmation: "WRONG",
        },
      }),
      wrongConfirmation,
      new URL("http://localhost" + path),
    );
    expect(wrongConfirmation.statusCode).toBe(400);
    expect(JSON.parse(wrongConfirmation.body).error).toBe(
      "TEXT_CONFIRMATION_REQUIRED",
    );
    expect(calls).toHaveLength(0);

    const accepted = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie },
        body: {
          reason: "Suspender membership durante investigação administrativa",
          confirmation: "SUSPENDER",
        },
      }),
      accepted,
      new URL("http://localhost" + path),
    );
    expect(accepted.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      affiliateId: "aff_admin_0001",
      programId: "prog_admin_0001",
      status: "suspended",
      correlationId: "corr_test",
    });
  });

  it("blocks Affiliate critical actions while Support Mode is active", async () => {
    const calls = [];
    const affiliates = {
      async changeMembershipStatus(input) {
        calls.push(input);
        return { status: "updated", data: input };
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: { affiliates },
    });

    const support = responseRecorder();
    await api.handle(
      request("/api/admin/v1/support/session", {
        method: "POST",
        body: {
          effectiveUserId: "business-owner",
          reason:
            "Investigar painel empresarial sem assumir autoridade crítica",
        },
      }),
      support,
      new URL("http://localhost/api/admin/v1/support/session"),
    );
    expect(support.statusCode).toBe(201);
    const supportCookie = String(support.headers.get("set-cookie")).split(
      ";",
      1,
    )[0];

    const stepUp = responseRecorder();
    await api.handle(
      request("/api/admin/v1/step-up", {
        method: "POST",
        body: { password: "fixture-secret" },
      }),
      stepUp,
      new URL("http://localhost/api/admin/v1/step-up"),
    );
    const stepUpCookie = String(stepUp.headers.get("set-cookie")).split(
      ";",
      1,
    )[0];

    const path =
      "/api/admin/v1/affiliates/aff_admin_0001/memberships/prog_admin_0001/suspend";
    const response = responseRecorder();
    await api.handle(
      request(path, {
        method: "POST",
        headers: { cookie: `${supportCookie}; ${stepUpCookie}` },
        body: {
          reason: "This critical action must be denied in Support Mode",
          confirmation: "SUSPENDER",
        },
      }),
      response,
      new URL("http://localhost" + path),
    );

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).error).toBe(
      "SUPPORT_MODE_CRITICAL_ACTION_DENIED",
    );
    expect(calls).toHaveLength(0);
  });
});

describe("Control Center generic domain mutation audit", () => {
  it("persists adapter reason and state transition in the append-only audit projection", async () => {
    const contentAdapter = {
      state: "partial",
      coverage: ["detail", "revise-draft-preview"],
      async handle({ response }) {
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ data: { id: "content-audit-0001" } }));
        return {
          audit: {
            reason: "Correção editorial aprovada",
            entityType: "content_document",
            entityId: "content-audit-0001",
            previousState: { status: "draft", version: 1 },
            newState: { status: "preview", version: 1 },
          },
        };
      },
    };
    const { api } = fixture(platformOwner, {
      domainAdapters: {
        content: contentAdapter,
        businesses: { listOsmLinkOutcomes: async () => [] },
      },
    });
    const mutationResponse = responseRecorder();

    await api.handle(
      request("/api/admin/v1/content/content-audit-0001", {
        method: "PATCH",
        body: { fields: { title: "Atualizado" } },
      }),
      mutationResponse,
      new URL("http://localhost/api/admin/v1/content/content-audit-0001"),
    );

    expect(mutationResponse.statusCode).toBe(200);

    const auditResponse = responseRecorder();
    await api.handle(
      request("/api/admin/v1/audit"),
      auditResponse,
      new URL("http://localhost/api/admin/v1/audit"),
    );
    const complete = JSON.parse(auditResponse.body).entries.find(
      (entry) => entry.action === "control-center.content.mutation.complete",
    );
    expect(complete).toMatchObject({
      result: "success",
      reason: "Correção editorial aprovada",
      entityType: "content_document",
      entityId: "content-audit-0001",
      previousState: { status: "draft", version: 1 },
      newState: { status: "preview", version: 1 },
    });
  });

  it("denies SUPPORT Content mutation before invoking the owner adapter", async () => {
    let called = false;
    const supportSession = {
      ...platformOwner,
      subject: "support-operator",
      email: "support@morro.invalid",
      role: "SUPPORT",
      sessionId: "session-support",
    };
    const { api } = fixture(supportSession, {
      domainAdapters: {
        content: {
          async handle() {
            called = true;
          },
        },
      },
    });
    const response = responseRecorder();

    await api.handle(
      request("/api/admin/v1/content/content-audit-0001", {
        method: "PATCH",
        body: { fields: { title: "Bloqueado" } },
      }),
      response,
      new URL("http://localhost/api/admin/v1/content/content-audit-0001"),
    );

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({
      error: "CAPABILITY_DENIED",
      capability: "content.manage",
    });
    expect(called).toBe(false);
  });
});

// Exercise the composed Auth and Admin handlers without authorization mocks.
// Default runs use process-local security state. The explicit SQL variant also
// proves revocation survives a fresh Auth handler and database connection.
async function realSupportFixture(durable = false) {
  if (durable) {
    let database;
    try {
      database = new URL(process.env.MORRO_TEST_AUTH_DATABASE_URL);
    } catch {
      throw new Error("SUPPORT_REGRESSION_REQUIRES_DISPOSABLE_LOCAL_DATABASE");
    }
    if (
      database.protocol !== "mysql:" ||
      database.hostname !== "127.0.0.1" ||
      database.search !== "" ||
      database.hash !== "" ||
      !/^\/auth_826[a-z0-9_]*$/u.test(database.pathname)
    ) {
      throw new Error("SUPPORT_REGRESSION_REQUIRES_DISPOSABLE_LOCAL_DATABASE");
    }
  }
  const password = "support handler regression fixture";
  const passwordHash = hashPassword(password, Buffer.alloc(16, 11));
  const users = [
    { id: "support", role: "SUPPORT", businessIds: [] },
    { id: "target", role: "BUSINESS_OWNER", businessIds: ["tenant-a"] },
    { id: "other", role: "BUSINESS_OWNER", businessIds: ["tenant-b"] },
    { id: "auditor", role: "AUDITOR", businessIds: [] },
  ].map((user) => ({
    ...user,
    email: `${user.id}@example.invalid`,
    passwordHash,
  }));
  const getEnvironmentValue = (key) =>
    ({
      NODE_ENV: "development",
      AUTH_DATABASE_URL: durable
        ? process.env.MORRO_TEST_AUTH_DATABASE_URL
        : "",
      MORRO_DATABASE_SCHEMA_MODE: "apply",
      DASHBOARD_AUTH_SECRET:
        "support-handler-regression-secret-00000000000000000",
      DASHBOARD_AUTH_ORIGIN: "http://localhost",
      DASHBOARD_USERS_JSON: JSON.stringify(users),
    })[key] ?? "";
  const events = [];
  const ownerCalls = [];
  const auth = createAuthApi({ getEnvironmentValue });
  await auth.start();
  const admin = createAdminApi({
    authApi: auth,
    getEnvironmentValue,
    platformOperations: {
      healthSnapshot: () => ({ readiness: "ready", checks: [] }),
      emit: (event) => events.push(event),
    },
    domainAdapters: {
      content: { handle: async () => ownerCalls.push("content") },
      businesses: {
        handle: async () => ownerCalls.push("businesses"),
        listOsmLinkOutcomes: async () => [],
      },
    },
  });
  async function call(
    api,
    path,
    identity,
    { method = "GET", headers = {}, body } = {},
  ) {
    const response = responseRecorder();
    await api.handle(
      request(path, {
        method,
        headers: {
          host: "localhost",
          origin: "http://localhost",
          ...(identity ?? {}),
          ...headers,
        },
        body,
      }),
      response,
      api === admin ? new URL(path, "http://localhost") : path,
    );
    return { ...response, data: JSON.parse(response.body) };
  }
  async function login(id) {
    const response = await call(auth, "/api/dashboard/auth/login", null, {
      method: "POST",
      body: { email: `${id}@example.invalid`, password },
    });
    expect(response.statusCode).toBe(200);
    return {
      cookie: String(response.headers.get("set-cookie")).split(";", 1)[0],
      "x-csrf-token": response.data.csrfToken,
    };
  }
  const support = await login("support");
  const target = await login("target");
  const other = await login("other");
  const listed = await call(
    admin,
    "/api/admin/v1/users/target/sessions",
    support,
  );
  expect(listed.statusCode).toBe(200);
  expect(listed.data.sessions).toHaveLength(1);
  const handle = listed.data.sessions[0].handle;
  expect(handle).toMatch(/^[a-f0-9]{64}$/u);
  expect(JSON.stringify(listed.data)).not.toContain("sessionId");
  const step = await call(admin, "/api/admin/v1/step-up", support, {
    method: "POST",
    body: { password },
  });
  expect(step.statusCode).toBe(201);
  const elevated = {
    ...support,
    cookie: `${support.cookie}; ${String(step.headers.get("set-cookie")).split(";", 1)[0]}`,
  };
  return {
    auth,
    admin,
    call,
    login,
    support,
    target,
    other,
    elevated,
    handle,
    events,
    ownerCalls,
    restartAuth: () => createAuthApi({ getEnvironmentValue }),
    path: `/api/admin/v1/users/target/sessions/${handle}/revoke`,
    body: {
      reason: "Investigação autorizada da sessão de teste",
      confirmation: "REVOGAR",
    },
  };
}

describe("SUPPORT revocation with real Auth and Admin composition", () => {
  it.each([
    "memory",
    ...(process.env.MORRO_TEST_AUTH_DATABASE_URL ? ["sql"] : []),
  ])(
    "%s: revokes only the selected session, proves 200 to 401, and audits the actor and target",
    async (storage) => {
      const f = await realSupportFixture(storage === "sql");
      try {
        const session = (identity) =>
          f.call(f.auth, "/api/dashboard/auth/session", identity);
        const siblingSession = await f.login("target");
        expect((await session(f.target)).statusCode).toBe(200);
        const result = await f.call(f.admin, f.path, f.elevated, {
          method: "POST",
          body: f.body,
        });
        expect(result.statusCode).toBe(200);
        expect(result.data).toMatchObject({
          success: true,
          userId: "target",
          sessionHandle: f.handle,
          alreadyRevoked: false,
        });
        const denied = await session(f.target);
        expect(denied.statusCode).toBe(401);
        expect(denied.data.error).toBe("AUTH_REQUIRED");
        expect((await session(f.support)).statusCode).toBe(200);
        expect((await session(f.other)).statusCode).toBe(200);
        expect((await session(siblingSession)).statusCode).toBe(200);
        const readback = await f.call(
          f.admin,
          "/api/admin/v1/users/target/sessions",
          f.support,
        );
        const revokedSession = readback.data.sessions.find(
          (entry) => entry.handle === f.handle,
        );
        expect(revokedSession).toMatchObject({
          handle: f.handle,
          active: false,
        });
        expect(revokedSession.revokedAt).not.toBeNull();
        const audit = await f.call(f.admin, "/api/admin/v1/audit", f.support);
        expect(audit.data.entries).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              action: "users.sessions.revoke.attempt",
              actorUserId: "support",
              effectiveUserId: "target",
              entityId: f.handle,
              result: "attempt",
            }),
            expect.objectContaining({
              action: "users.sessions.revoke.complete",
              actorUserId: "support",
              effectiveUserId: "target",
              entityId: f.handle,
              result: "success",
            }),
          ]),
        );
        const auditText = JSON.stringify(audit.data);
        expect(auditText).not.toContain(f.target.cookie.split("=")[1]);
        expect(auditText).not.toContain(f.elevated["x-csrf-token"]);
        if (storage === "sql") {
          await f.auth.stop();
          const restarted = f.restartAuth();
          await restarted.start();
          try {
            const deniedAfterRestart = await f.call(
              restarted,
              "/api/dashboard/auth/session",
              f.target,
            );
            expect(deniedAfterRestart.statusCode).toBe(401);
            expect(deniedAfterRestart.data.error).toBe("AUTH_REQUIRED");
            expect(
              (
                await f.call(
                  restarted,
                  "/api/dashboard/auth/session",
                  f.support,
                )
              ).statusCode,
            ).toBe(200);
            expect(
              (await restarted.listUserSessions("target")).find(
                (entry) => entry.handle === f.handle,
              ),
            ).toMatchObject({ handle: f.handle, active: false });
            expect(
              (
                await f.call(
                  restarted,
                  "/api/dashboard/auth/session",
                  siblingSession,
                )
              ).statusCode,
            ).toBe(200);
          } finally {
            await restarted.stop();
          }
        }
      } finally {
        await f.auth.stop();
      }
    },
  );

  it.each([
    ["missing CSRF", 403, "INVALID_CSRF"],
    ["foreign Origin", 403, "ORIGIN_DENIED"],
    ["missing step-up", 403, "STEP_UP_REQUIRED"],
    ["missing reason", 400, "REASON_REQUIRED"],
    ["wrong confirmation", 400, "TEXT_CONFIRMATION_REQUIRED"],
    ["another user's handle", 404, "SESSION_NOT_FOUND"],
    ["foreign session step-up", 403, "STEP_UP_REQUIRED"],
    ["business actor", 403, "ADMIN_SURFACE_DENIED"],
    ["auditor actor", 403, "CAPABILITY_DENIED"],
  ])(
    "rejects %s without revoking the target",
    async (scenario, status, error) => {
      const f = await realSupportFixture();
      try {
        let identity = { ...f.elevated };
        let path = f.path;
        const body = { ...f.body };
        if (scenario === "missing CSRF") delete identity["x-csrf-token"];
        if (scenario === "foreign Origin")
          identity.origin = "https://foreign.invalid";
        if (scenario === "missing step-up") identity = f.support;
        if (scenario === "missing reason") delete body.reason;
        if (scenario === "wrong confirmation") body.confirmation = "WRONG";
        if (scenario === "another user's handle")
          path = path.replace("/users/target/", "/users/other/");
        if (scenario === "foreign session step-up") {
          const fresh = await f.login("support");
          identity = {
            ...fresh,
            cookie: `${fresh.cookie}; ${f.elevated.cookie.split("; ")[1]}`,
          };
        }
        if (scenario === "business actor") identity = f.target;
        if (scenario === "auditor actor") identity = await f.login("auditor");
        const denied = await f.call(f.admin, path, identity, {
          method: "POST",
          body,
        });
        expect(denied.statusCode).toBe(status);
        expect(denied.data.error).toBe(error);
        expect(
          (await f.call(f.auth, "/api/dashboard/auth/session", f.target))
            .statusCode,
        ).toBe(200);
        const listed = await f.call(
          f.admin,
          "/api/admin/v1/users/target/sessions",
          f.support,
        );
        expect(listed.data.sessions[0]).toMatchObject({
          handle: f.handle,
          active: true,
          revokedAt: null,
        });
      } finally {
        await f.auth.stop();
      }
    },
  );

  it("keeps Business and Content mutations denied before owner effects", async () => {
    const f = await realSupportFixture();
    try {
      for (const [path, method] of [
        ["/api/admin/v1/businesses/tenant-a/profile", "PUT"],
        ["/api/admin/v1/content/content-test-0001", "PATCH"],
      ]) {
        const result = await f.call(f.admin, path, f.elevated, {
          method,
          body: { ...f.body, fields: { title: "Forbidden" } },
        });
        expect(result.statusCode).toBe(403);
        expect(result.data.error).toBe("CAPABILITY_DENIED");
      }
      expect(f.ownerCalls).toEqual([]);
    } finally {
      await f.auth.stop();
    }
  });
});

it("denies delegated and orphaned signed support even with the owner's step-up", async () => {
  const options = {
    domainAdapters: {
      destinations: {
        handle() {
          throw new Error("must not write");
        },
      },
    },
  };
  const { api } = fixture(platformOwner, options);
  async function call(path, body, cookie = "") {
    const target = "/api/admin/v1/" + path;
    const response = responseRecorder();
    await api.handle(
      request(target, { method: "POST", headers: { cookie }, body }),
      response,
      new URL("http://localhost" + target),
    );
    return response;
  }
  const support = await call("support/session", {
    effectiveUserId: "business-owner",
    reason: "Verificação delegada de destino",
  });
  expect(support.statusCode).toBe(201);
  const step = await call("step-up", { password: "fixture-secret" });
  const cookie = [support, step]
    .map((r) => String(r.headers.get("set-cookie")).split(";", 1)[0])
    .join("; ");
  for (const orphaned of [false, true]) {
    options.orphanedSupport = orphaned;
    const denied = await call("destinations", {}, cookie);
    expect(denied.statusCode).toBe(403);
    expect(JSON.parse(denied.body).error).toBe(
      "DESTINATION_PERSONAL_OWNER_REQUIRED",
    );
  }
});

it("keeps owner access internal and audits only fixed guard denial projections", async () => {
  const actor = Object.freeze({ ...platformOwner, authorityVersion: "1" });
  const entries = [];
  let durable = true;
  let failAudit = false;
  const options = {
    rawOwner: () => actor,
    auditStore: {
      durability: () =>
        durable ? "mysql-append-only" : "runtime-projection-only",
      async append(entry) {
        if (failAudit) throw new Error("fixture audit unavailable");
        entries.push(entry);
      },
    },
  };
  const { api, events } = fixture(actor, options);
  const guard = api.ownerAccessSecurity;
  expect(guard.authorizeUsersManage(actor)).toBe(true);
  expect(
    guard.authorizeUsersManage({
      ...actor,
      role: "BUSINESS_OWNER",
      businessIds: businessOwner.businessIds,
    }),
  ).toBe(false);
  const marker = "fixture-private-metadata";
  const path = `/api/admin/v1/business-access/memberships/${marker}/revoke`;
  const requestWithMetadata = request(path, {
    method: "POST",
    headers: { "x-causation-id": marker, "x-request-id": marker },
    body: { reason: marker },
  });
  requestWithMetadata.morroCorrelationId = marker;
  const cases = [
    ["rateDenied", "rate_limit", "denied", "rate_limited"],
    ["rateUnavailable", "rate_limit", "unavailable", "rate_limit_unavailable"],
    ["keyRequired", "replay_guard", "denied", "idempotency_key_required"],
    ["keyInvalid", "replay_guard", "denied", "invalid_idempotency_key"],
    ["replayConflict", "replay_guard", "denied", "semantic_conflict"],
    ["replayExact", "replay_guard", "denied", "exact_replay"],
    [
      "replayUnavailable",
      "replay_guard",
      "unavailable",
      "replay_guard_unavailable",
    ],
  ];
  const revokeTemplate =
    "/api/admin/v1/business-access/memberships/:membershipId/revoke";
  for (const [decision, action, result, reason] of cases) {
    expect(
      await guard.auditOwnerAccessGuard(
        requestWithMetadata,
        actor,
        "revoke",
        decision,
      ),
    ).toBe(true);
    expect(entries.at(-1)).toMatchObject({
      actorUserId: actor.subject,
      effectiveUserId: null,
      destinationId: null,
      action: `control-center.mutation.${action}`,
      result,
      reason,
      entityType: action === "rate_limit" ? "admin_namespace" : "admin_request",
      entityId: action === "rate_limit" ? "business-access" : revokeTemplate,
      requestId: null,
      causationId: null,
      correlationId: null,
    });
  }
  expect(JSON.stringify({ entries, events })).not.toContain(marker);
  const attempt = (req = requestWithMetadata, outcome = "rateDenied") =>
    guard.auditOwnerAccessGuard(req, actor, "revoke", outcome);
  expect(await attempt(requestWithMetadata, marker)).toBe(false);
  expect(await attempt(request(path + "?query=1", { method: "POST" }))).toBe(
    false,
  );
  options.liveSession = { ...actor, authorityVersion: "2" };
  expect(await attempt()).toBe(false);
  delete options.liveSession;
  options.rawOwner = () => null;
  expect(await attempt()).toBe(false);
  let envelopeReads = 0;
  options.rawOwner = () => (envelopeReads++ === 0 ? actor : null);
  expect(await attempt()).toBe(false);
  options.rawOwner = () => actor;
  durable = false;
  expect(await attempt()).toBe(false);
  durable = true;
  failAudit = true;
  expect(await attempt()).toBe(false);
  failAudit = false;
  expect(entries).toHaveLength(cases.length);

  async function post(target, body, cookie = "") {
    const response = responseRecorder();
    await api.handle(
      request(target, { method: "POST", body, headers: { cookie } }),
      response,
      new URL("http://localhost" + target),
    );
    return response;
  }
  const support = await post("/api/admin/v1/support/session", {
    effectiveUserId: "business-owner",
    reason: "Verificação delegada",
  });
  expect(support.statusCode).toBe(201);
  const cookie = String(support.headers.get("set-cookie")).split(";", 1)[0];
  const supportRequest = request(path, { method: "POST", headers: { cookie } });
  const beforeSupportDenials = entries.length;
  for (const orphaned of [false, true]) {
    options.orphanedSupport = orphaned;
    expect(guard.hasSignedSupport(supportRequest, actor)).toBe(true);
    expect(await attempt(supportRequest)).toBe(false);
  }
  expect(entries).toHaveLength(beforeSupportDenials);
  const step = await post("/api/admin/v1/step-up", {
    password: "fixture-secret",
  });
  expect(step.statusCode).toBe(201);
  const stepCookie = String(step.headers.get("set-cookie")).split(";", 1)[0];
  expect(
    guard.stepUpContext(
      request(path, { headers: { cookie: stepCookie } }),
      actor,
    ),
  ).toMatchObject({ method: "password" });
  expect(guard.stepUpContext(request(path), actor)).toBeNull();
  for (const suffix of [
    "invitations",
    "invitations/reconcile",
    "memberships/list",
    "memberships/fixture/revoke",
  ]) {
    const response = await post(`/api/admin/v1/business-access/${suffix}`, {});
    expect(response.statusCode).toBe(404);
  }
});

describe("personal OSM link endpoint", () => {
  const target = "businesses/osm-link";
  const base = {
    destinationId: "ilheus",
    placeId: "unit",
    businessId: "shop",
    documentId: "doc-1",
    mode: "verify",
    locale: "pt-br",
    sourceReference: "osm:node:900000000000001",
    expectedRevision: 0,
    publishedRevision: 16,
    publishedRevisionId: "unit:r16",
    editorialRevision: 1,
    osmVersion: 7,
    reason: "Synthetic editorial review",
  };
  const staging = () => ({
    argv: ["node", "/app/apps/morro-digital-platform/tooling/dev-server.mjs"],
    env: {
      RENDER: "true",
      IS_PULL_REQUEST: "false",
      RENDER_SERVICE_ID: "srv-da4hb6c9v7es7386ttt0",
      RENDER_EXTERNAL_HOSTNAME: "morro-digital-v2-staging.onrender.com",
      RENDER_SERVICE_TYPE: "web",
      RENDER_SERVICE_NAME: "morro-digital-v2-staging",
      OSM_LINK_WRITES_ENABLED: "true",
    },
  });
  async function client(
    businesses,
    scenario = "ok",
    osmLinkRuntime = staging(),
  ) {
    const decisions = new Map();
    const actor = { ...platformOwner };
    const options = {
      osmLinkRuntime,
      domainAdapters: {
        businesses: {
          ...businesses,
          ...(scenario === "no-outcome"
            ? {}
            : { listOsmLinkOutcomes: async () => [] }),
        },
      },
      auditStore: {
        durability: () =>
          scenario === "volatile"
            ? "runtime-projection-only"
            : "mysql-append-only",
        append: vi.fn(),
      },
      claimAdminMutationReplay({ idempotencyKey, requestFingerprint }) {
        if (decisions.has(idempotencyKey))
          return decisions.get(idempotencyKey) === requestFingerprint
            ? "replay"
            : "conflict";
        decisions.set(idempotencyKey, requestFingerprint);
        return "claimed";
      },
    };
    const { api } = fixture(actor, options);
    let cookie = "";
    async function send(
      body,
      idempotencyKey,
      path = target,
      method = "POST",
      type = "application/json",
    ) {
      const route = "/api/admin/v1/" + path;
      const response = responseRecorder();
      await api.handle(
        request(route, {
          method,
          body,
          idempotencyKey,
          headers: { "content-type": type, cookie },
        }),
        response,
        new URL("http://localhost" + route),
      );
      return response;
    }
    if (scenario !== "no-step") {
      const step = await send(
        { password: "fixture-secret" },
        undefined,
        "step-up",
      );
      cookie = step.headers.get("set-cookie").split(";")[0];
    }
    if (scenario === "support") {
      const support = await send(
        { effectiveUserId: "business-owner", reason: base.reason },
        undefined,
        "support/session",
      );
      cookie += "; " + support.headers.get("set-cookie").split(";")[0];
      options.orphanedSupport = true;
    }
    if (scenario === "admin") actor.role = "PLATFORM_ADMIN";
    if (scenario === "expired") actor.expiresAt = 1;
    options.rejectContentCsrf = scenario === "csrf";
    options.rejectOrigin = scenario === "origin";
    return { send, decisions };
  }
  it.each([
    ["OSM_LINK_WRITES_ENABLED", undefined],
    ["OSM_LINK_WRITES_ENABLED", "false"],
    ["OSM_LINK_WRITES_ENABLED", " true "],
    ["RENDER_SERVICE_NAME", "morro-digital-v2"],
    ["RENDER_SERVICE_ID", "other"],
    ["IS_PULL_REQUEST", "true"],
  ])(
    "keeps both OSM modes readback-only before claim for %s=%s",
    async (key, value) => {
      const scope = staging();
      scope.env[key] = value;
      const changeOsmLink = vi.fn(async (_, owner) => {
        if (!owner.readbackOnly) return 2;
        throw new Error("OSM_LINK_CONFLICT");
      });
      const { send, decisions } = await client({ changeOsmLink }, "ok", scope);
      const revoke = { ...base, mode: "revoke" };
      for (const field of [
        "publishedRevision",
        "publishedRevisionId",
        "editorialRevision",
        "osmVersion",
      ])
        delete revoke[field];
      for (const body of [base, revoke]) {
        const res = await send(body, "paused-operation");
        expect(res.statusCode).toBe(503);
        expect(JSON.parse(res.body)).toEqual({ error: "OSM_LINK_UNAVAILABLE" });
      }
      expect(decisions.has("paused-operation")).toBe(false);
      expect(changeOsmLink).toHaveBeenCalledTimes(2);
      for (const [, owner] of changeOsmLink.mock.calls)
        expect(owner.readbackOnly).toBe(true);
    },
  );
  it("recovers an uncertain outcome with the gate closed without a new claim or write", async () => {
    const scope = staging();
    const writes = vi.fn();
    let operation;
    const changeOsmLink = async (_, owner) => {
      if (owner.readbackOnly) {
        if (owner.operation !== operation) throw new Error("OSM_LINK_CONFLICT");
        return 4;
      }
      writes();
      operation = owner.operation;
      throw new Error("OSM_LINK_COMMIT_UNKNOWN");
    };
    const { send, decisions } = await client({ changeOsmLink }, "ok", scope);
    const key = "uncertain-link";
    expect(JSON.parse((await send(base, key)).body).error).toBe(
      "OSM_LINK_COMMIT_UNKNOWN",
    );
    expect(decisions.delete(key)).toBe(true);
    scope.env.OSM_LINK_WRITES_ENABLED = "false";
    const result = await send(base, key);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ linkRevision: 4 });
    expect((await send({ ...base, placeId: "foreign" }, key)).statusCode).toBe(
      503,
    );
    expect(decisions.has(key)).toBe(false);
    expect(writes).toHaveBeenCalledOnce();
  });
  it("rechecks the server gate on the final Business authorization before commit", async () => {
    const scope = staging();
    const commit = vi.fn();
    const changeOsmLink = async (_, owner) => {
      expect(owner.stepUpContext(owner.request, owner.actor)).toBeTruthy();
      scope.env.OSM_LINK_WRITES_ENABLED = "false";
      owner.stepUpContext(owner.request, owner.actor);
      commit();
      return 1;
    };
    const { send } = await client({ changeOsmLink }, "ok", scope);
    expect((await send(base)).statusCode).toBe(503);
    expect(commit).not.toHaveBeenCalled();
  });
  it.each([
    ["support", 403],
    ["admin", 403],
    ["expired", 403],
    ["no-step", 403],
    ["csrf", 403],
    ["origin", 403],
    ["volatile", 503],
    ["no-outcome", 503],
  ])("denies %s before any business access", async (scenario, status) => {
    const changeOsmLink = vi.fn();
    const { send } = await client({ changeOsmLink }, scenario);
    expect((await send(base)).statusCode).toBe(status);
    expect(changeOsmLink).not.toHaveBeenCalled();
  });
  it("refuses contextual fallback, invalid inputs, unclaimed or conflicting keys", async () => {
    const changeOsmLink = vi.fn().mockResolvedValue(1);
    const { send } = await client({ changeOsmLink });
    for (const delta of [
      { reason: " " },
      { reason: "Bearer synthetic" },
      { actor: platformOwner },
      { owner: true },
      { provider: "legacy" },
      { sourceReference: "osm:way:42" },
      { expectedRevision: -1 },
      { placeId: "unit " },
      { mode: "revoke" },
      { publishedRevision: 0 },
    ])
      expect((await send({ ...base, ...delta })).statusCode).toBe(400);
    expect((await send(base, null)).statusCode).toBe(400);
    expect(
      (await send(base, undefined, target + "?placeId=other")).statusCode,
    ).toBe(400);
    expect((await send(base, undefined, target, "GET")).statusCode).toBe(405);
    expect(
      (await send(base, undefined, target, "POST", "text/plain")).statusCode,
    ).toBe(400);
    expect(changeOsmLink).not.toHaveBeenCalled();
    expect((await send(base, "same-key")).statusCode).toBe(200);
    expect(
      (await send({ ...base, destinationId: "itacare" }, "same-key"))
        .statusCode,
    ).toBe(409);
    expect(changeOsmLink).toHaveBeenCalledOnce();
  });
});

describe("Business link audit union", () => {
  async function list(role, local) {
    const listOsmLinkOutcomes = vi.fn(local);
    const { api } = fixture(
      { ...platformOwner, role },
      {
        domainAdapters: local ? { businesses: { listOsmLinkOutcomes } } : {},
        auditStore: {
          durability: () => "mysql-append-only",
          append: vi.fn(),
          list: async () => [
            { id: "9", timestamp: "2026-01-01T01:01:00+01:00" },
            { id: "8", timestamp: "2025-12-31T23:00:00Z" },
          ],
        },
      },
    );
    const path = "/api/admin/v1/audit?limit=2";
    const response = responseRecorder();
    await api.handle(
      request(path),
      response,
      new URL("http://localhost" + path),
    );
    return { response, listOsmLinkOutcomes };
  }
  it("merges bounded UTC outcomes only with audit.read", async () => {
    const local = async () => [
      { id: "business:link", timestamp: "2026-01-01T00:02:00Z" },
    ];
    const { response, listOsmLinkOutcomes } = await list("AUDITOR", local);
    expect(response.statusCode).toBe(200);
    expect(listOsmLinkOutcomes).toHaveBeenCalledWith(2);
    expect(JSON.parse(response.body).entries.map((e) => e.id)).toEqual([
      "business:link",
      "auth:9",
    ]);
    const denied = await list("BUSINESS_OWNER", local);
    expect(denied.response.statusCode).toBe(403);
    expect(denied.listOsmLinkOutcomes).not.toHaveBeenCalled();
  });
  it("does not list Auth alone without the Business reader", async () => {
    expect((await list("AUDITOR", null)).response.statusCode).toBe(503);
  });
  it("does not silently show partial audit during Business outage", async () => {
    const { response } = await list("PLATFORM_OWNER", async () => {
      throw new Error("fixture");
    });
    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.body)).toEqual({
      error: "ADMIN_AUDIT_UNAVAILABLE",
    });
  });
});
