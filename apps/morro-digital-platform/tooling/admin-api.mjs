import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  authorizeCapability,
  canonicalAuthRole,
  capabilitiesForRole,
  isPlatformWideAuthRole,
} from "@touristic/auth";
import { parseCookies } from "@touristic/auth-server";

import { isOsmSourceStaging } from "../../../tooling/render/osm-source-overlay-runtime.mjs";

// Shared with the OSM access inspector. Only the server process is authoritative.
export function osmLinkWritesEnabled({ env, argv } = process) {
  return (
    env.OSM_LINK_WRITES_ENABLED === "true" &&
    env.RENDER_SERVICE_NAME === "morro-digital-v2-staging" &&
    isOsmSourceStaging(env, argv[1])
  );
}

const adminPrefix = "/api/admin/v1";
const osmLinkPath = `${adminPrefix}/businesses/osm-link`;
const supportCookieName = "md_control_support";
const supportTtlSeconds = 30 * 60;
const stepUpCookieName = "md_control_step_up";
const stepUpTtlSeconds = 10 * 60;
const stepUpWindowMs = 15 * 60 * 1000;
const stepUpAttemptLimit = 5;
const adminMutationRateWindowMs = 60 * 1000;
const adminMutationRateLimit = 30;
const adminMutationReplayTtlMs = 24 * 60 * 60 * 1000;
const safeAdminMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const maxBodyBytes = 32 * 1024;

function json(response, statusCode, payload) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Vary", "Cookie");
  response.end(JSON.stringify(payload));
}

function firstHeader(value) {
  if (Array.isArray(value)) return firstHeader(value[0]);
  return typeof value === "string" ? value.trim() : "";
}

function bounded(value, max = 240) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, max);
}

function safeReason(value) {
  const reason = bounded(value, 240);
  return reason.length >= 8 ? reason : null;
}

async function readJsonBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBodyBytes) throw new Error("REQUEST_BODY_TOO_LARGE");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function replayJsonRequest(request, body) {
  const payload = Buffer.from(JSON.stringify(body ?? {}), "utf8");
  return Object.freeze({
    method: request.method,
    headers: Object.freeze({
      ...(request.headers ?? {}),
      "content-type": "application/json",
      "content-length": String(payload.length),
    }),
    socket: request.socket,
    morroCorrelationId: request.morroCorrelationId,
    async *[Symbol.asyncIterator]() {
      yield payload;
    },
  });
}

function canonicalJsonValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalJsonValue(item));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalJsonValue(value[key])]),
    );
  }
  return value;
}

function canonicalMutationTarget(requestUrl) {
  const entries = [...requestUrl.searchParams.entries()].sort(
    ([leftKey, leftValue], [rightKey, rightValue]) =>
      leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue),
  );
  if (entries.length === 0) return requestUrl.pathname;
  const params = new URLSearchParams();
  for (const [key, value] of entries) params.append(key, value);
  return `${requestUrl.pathname}?${params.toString()}`;
}

function adminMutationFingerprint(request, requestUrl, body) {
  const semanticRequest = {
    method: String(request.method || "").toUpperCase(),
    target: canonicalMutationTarget(requestUrl),
    body: canonicalJsonValue(body ?? {}),
  };
  return createHash("sha256")
    .update(JSON.stringify(semanticRequest))
    .digest("hex");
}

function encodePayload(payload) {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

function signPayload(part, secret) {
  return createHmac("sha256", secret).update(part).digest("base64url");
}

function safeEqual(left, right) {
  const a = Buffer.from(left || "");
  const b = Buffer.from(right || "");
  return a.length === b.length && timingSafeEqual(a, b);
}

function createSupportToken(payload, secret) {
  const part = encodePayload(payload);
  return `${part}.${signPayload(part, secret)}`;
}

function verifySupportToken(token, secret) {
  const [part, signature, ...rest] = String(token || "").split(".");
  if (!part || !signature || rest.length > 0) return null;
  if (!safeEqual(signature, signPayload(part, secret))) return null;
  try {
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    if (
      typeof payload?.actorSessionId !== "string" ||
      typeof payload?.effectiveUserId !== "string" ||
      typeof payload?.supportSessionId !== "string" ||
      typeof payload?.exp !== "number" ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function serializeSupportCookie(token, production) {
  return [
    `${supportCookieName}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    production ? "Secure" : "",
    `Max-Age=${supportTtlSeconds}`,
  ]
    .filter(Boolean)
    .join("; ");
}

function serializeClearedSupportCookie(production) {
  return [
    `${supportCookieName}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    production ? "Secure" : "",
    "Max-Age=0",
  ]
    .filter(Boolean)
    .join("; ");
}

function createStepUpToken(payload, secret) {
  const part = encodePayload(payload);
  return `${part}.${signPayload(part, secret)}`;
}

function verifyStepUpToken(token, secret) {
  const [part, signature, ...rest] = String(token || "").split(".");
  if (!part || !signature || rest.length > 0) return null;
  if (!safeEqual(signature, signPayload(part, secret))) return null;
  try {
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    if (
      typeof payload?.actorSessionId !== "string" ||
      typeof payload?.stepUpId !== "string" ||
      typeof payload?.method !== "string" ||
      typeof payload?.exp !== "number" ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function serializeStepUpCookie(token, production) {
  return [
    `${stepUpCookieName}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    production ? "Secure" : "",
    `Max-Age=${stepUpTtlSeconds}`,
  ]
    .filter(Boolean)
    .join("; ");
}

function serializeClearedStepUpCookie(production) {
  return [
    `${stepUpCookieName}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    production ? "Secure" : "",
    "Max-Age=0",
  ]
    .filter(Boolean)
    .join("; ");
}

function userProjection(user) {
  if (!user) return null;
  return Object.freeze({
    id: user.id ?? user.subject,
    email: user.email,
    role: user.role,
    canonicalRole: canonicalAuthRole(user.role),
    capabilities: capabilitiesForRole(user.role),
    businessIds: user.businessIds ?? [],
    configuredRole: user.configuredRole ?? user.role,
    configuredCanonicalRole:
      user.configuredCanonicalRole ?? canonicalAuthRole(user.role),
    status: user.status ?? "active",
    policyUpdatedAt: user.policyUpdatedAt ?? null,
    policyUpdatedBy: user.policyUpdatedBy ?? null,
  });
}

function createRuntimeAuditStore() {
  const entries = [];
  return Object.freeze({
    durability() {
      return "runtime-projection-only";
    },
    async append(entry) {
      entries.push(Object.freeze({ ...entry }));
    },
    async list(limit = 100) {
      const count = Math.max(1, Math.min(250, Number(limit) || 100));
      return Object.freeze(entries.slice(-count).reverse());
    },
  });
}

function businessesFromUsers(users) {
  const byId = new Map();
  for (const user of users) {
    for (const businessId of user.businessIds ?? []) {
      const members = byId.get(businessId) ?? [];
      members.push({
        id: user.id,
        email: user.email,
        role: user.role,
        canonicalRole: canonicalAuthRole(user.role),
      });
      byId.set(businessId, members);
    }
  }
  return Object.freeze(
    Array.from(byId, ([id, members]) =>
      Object.freeze({
        id,
        source: "identity-membership",
        members: Object.freeze(members),
      }),
    ),
  );
}

const namespaceCapabilities = Object.freeze({
  affiliates: Object.freeze({
    read: "affiliate.read",
    mutate: "affiliate.update",
  }),
  businesses: Object.freeze({
    read: "business.read",
    mutate: "business.update",
  }),
  crm: Object.freeze({ read: "crm.read", mutate: "crm.manage" }),
  products: Object.freeze({ read: "business.read", mutate: "business.update" }),
  inventory: Object.freeze({
    read: "business.read",
    mutate: "business.update",
  }),
  reservations: Object.freeze({
    read: "ticketing.read",
    mutate: "ticketing.manage",
  }),
  ticketing: Object.freeze({
    read: "ticketing.read",
    mutate: "ticketing.manage",
  }),
  orders: Object.freeze({ read: "financial.read", mutate: null }),
  payments: Object.freeze({ read: "financial.read", mutate: null }),
  financial: Object.freeze({ read: "financial.read", mutate: null }),
  content: Object.freeze({ read: "content.read", mutate: "content.manage" }),
  destinations: Object.freeze({
    read: "platform.read",
    mutate: "system.manage",
  }),
});

export function createAdminApi({
  authApi,
  platformOperations,
  getEnvironmentValue = (key) => process.env[key] ?? "",
  domainAdapters = {},
  osmLinkRuntime = process,
  resolveOsmDraftPlan,
  provisionOsmDraft,
  auditStore = createRuntimeAuditStore(),
} = {}) {
  if (
    !authApi?.resolveSession ||
    !authApi?.authorizeMutation ||
    !authApi?.reauthenticate ||
    !authApi?.listConfiguredUsers ||
    !authApi?.findConfiguredUser ||
    !authApi?.listAdminUsers ||
    !authApi?.findAdminUser ||
    !authApi?.updateUserStatus ||
    !authApi?.updateUserRole ||
    !authApi?.consumeAdminMutationAttempt ||
    !authApi?.claimAdminMutationReplay ||
    !authApi?.listUserSessions ||
    !authApi?.revokeUserSession
  ) {
    throw new Error("CONTROL_CENTER_AUTH_BOUNDARY_REQUIRED");
  }
  if (!platformOperations?.healthSnapshot || !platformOperations?.emit) {
    throw new Error("CONTROL_CENTER_OPERATIONS_BOUNDARY_REQUIRED");
  }

  const writesEnabled = () => osmLinkWritesEnabled(osmLinkRuntime);
  const production = getEnvironmentValue("NODE_ENV") === "production";
  const supportSecret = String(
    getEnvironmentValue("CONTROL_CENTER_SUPPORT_SECRET") ||
      (production ? "" : getEnvironmentValue("DASHBOARD_AUTH_SECRET")) ||
      "",
  ).trim();
  const stepUpSecret = String(
    getEnvironmentValue("CONTROL_CENTER_STEP_UP_SECRET") ||
      (production ? "" : getEnvironmentValue("DASHBOARD_AUTH_SECRET")) ||
      "",
  ).trim();
  const stepUpAttempts = new Map();

  async function audit(
    request,
    actor,
    event,
    destinationId = platformOperations.destinationId,
    { omitRequestMetadata = false } = {},
  ) {
    const entry = Object.freeze({
      actorUserId: actor?.subject ?? null,
      actorRole: actor?.role ?? null,
      actorCapabilities: actor ? capabilitiesForRole(actor.role) : [],
      effectiveUserId: event.effectiveUserId ?? null,
      destinationId,
      tenantId: event.tenantId ?? null,
      action: bounded(event.action, 160),
      entityType: event.entityType ? bounded(event.entityType, 80) : null,
      entityId: event.entityId ? bounded(event.entityId, 160) : null,
      reason: event.reason ? bounded(event.reason, 240) : null,
      previousState: event.previousState ?? null,
      newState: event.newState ?? null,
      correlationId: omitRequestMetadata
        ? null
        : (request?.morroCorrelationId ?? null),
      causationId: omitRequestMetadata
        ? null
        : firstHeader(request?.headers?.["x-causation-id"]) || null,
      requestId: omitRequestMetadata
        ? null
        : firstHeader(request?.headers?.["x-request-id"]) || null,
      timestamp: new Date().toISOString(),
      result: bounded(event.result ?? "unknown", 40),
    });
    try {
      await auditStore.append(entry);
    } catch {
      platformOperations.emit({
        kind: "alert",
        name: "control_center.audit_write_failed",
        severity: "error",
        correlationId: entry.correlationId || undefined,
        attributes: {
          actorUserId: entry.actorUserId,
          action: entry.action,
          result: entry.result,
        },
      });
      return false;
    }

    platformOperations.emit({
      kind: "audit",
      name: "control_center.admin_action",
      severity: entry.result === "denied" ? "warn" : "info",
      correlationId: entry.correlationId || undefined,
      attributes: {
        actorUserId: entry.actorUserId,
        actorRole: entry.actorRole,
        effectiveUserId: entry.effectiveUserId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        tenantId: entry.tenantId,
        result: entry.result,
        reason: entry.reason,
      },
    });
    return true;
  }

  async function runOsmDraft(request, actor, selection, reason, create) {
    const unavailable = {
      status: "unavailable",
      error: "ADMIN_AUDIT_UNAVAILABLE",
    };
    const denied = { status: "denied", error: "OSM_OPERATOR_DENIED" };
    if (auditStore.durability?.() !== "mysql-append-only") return unavailable;
    const authorize = async () => {
      const live = await authApi.resolveSession(request);
      if (
        !live?.sessionId ||
        live.sessionId !== actor.sessionId ||
        !live.subject ||
        live.subject !== actor.subject ||
        live.role !== actor.role ||
        !authorizeCapability(live, "content.manage", { mutation: true })
          .allowed ||
        !authApi.authorizeMutation(request, live).allowed ||
        signedSupportSession(request, live) ||
        !stepUpContext(request, live) ||
        auditStore.durability?.() !== "mysql-append-only"
      )
        return undefined;
      const role = canonicalAuthRole(live.role);
      if (role !== "PLATFORM_OWNER" && role !== "PLATFORM_ADMIN")
        return undefined;
      return Object.freeze({
        reviewerSubject: live.subject,
        reviewerRole: role,
        capability: "content.manage",
        delegated: false,
        stepUp: "confirmed",
      });
    };
    const operator = await authorize();
    if (!operator) return denied;
    const plan = structuredClone(
      await resolveOsmDraftPlan?.(selection, operator),
    );
    const destinationId = plan?.scope?.destination?.id;
    if (
      !destinationId ||
      destinationId !== selection.destinationId ||
      plan.scope.source !== "destination-owner" ||
      plan.scope.destination.modules?.map !== true ||
      !Object.keys(selection).every(
        (key) => plan.binding?.[key] === selection[key],
      )
    )
      return { status: "unavailable", error: "OSM_PLAN_REQUIRED" };
    const event = {
      action: "control-center.content.osm-draft",
      entityType: "content_document",
      entityId: selection.documentId,
      reason,
    };
    if (
      !(await audit(
        request,
        actor,
        { ...event, result: "attempt" },
        destinationId,
      ))
    )
      return unavailable;
    let result;
    if (provisionOsmDraft !== undefined) {
      try {
        const current = await authorize();
        if (!isDeepStrictEqual(current, operator)) result = denied;
        else if (
          !isDeepStrictEqual(
            await resolveOsmDraftPlan(selection, current),
            plan,
          )
        )
          result = { status: "conflict", error: "OSM_PLAN_CHANGED" };
        else if ((await provisionOsmDraft(plan)) !== true)
          result = { status: "unavailable", error: "OSM_PROVISION_FAILED" };
      } catch {
        result = { status: "unavailable", error: "OSM_PROVISION_FAILED" };
      }
    }
    // Keep ambiguous database outcomes separate from file preparation.
    result ??= await create(selection, authorize);
    const uncertain = [
      "OSM_COMMIT_UNKNOWN",
      "OSM_ROLLBACK_UNCONFIRMED",
    ].includes(result.error);
    const recorded = await audit(
      request,
      actor,
      {
        ...event,
        result: uncertain
          ? "unknown"
          : result.status === "created"
            ? "success"
            : "failure",
        newState: result.data ?? { error: result.error ?? "OSM_UNAVAILABLE" },
      },
      destinationId,
    );
    if (!recorded && result.status === "created")
      return {
        ...result,
        osmAuditComplete: true,
        data: { ...result.data, auditPending: true },
      };
    return { ...result, osmAuditComplete: true };
  }

  async function handleOsmLink(request, response, actor, claim) {
    const forbidden = async () => {
      await audit(
        request,
        actor,
        {
          action: "control-center.places.osm-link",
          result: "denied",
          reason: "personal_owner_step_up_required",
        },
        null,
        { omitRequestMetadata: true },
      );
      json(response, 403, { error: "OSM_LINK_FORBIDDEN" });
    };
    if (
      !claim ||
      !actor.subject ||
      !actor.sessionId ||
      actor.subject !== claim.subject ||
      actor.sessionId !== claim.sessionId ||
      canonicalAuthRole(actor.role) !== "PLATFORM_OWNER" ||
      !["content.manage", "system.manage"].every(
        (c) => authorizeCapability(actor, c, { mutation: true }).allowed,
      ) ||
      !Number.isSafeInteger(actor.expiresAt) ||
      actor.expiresAt <= Math.floor(Date.now() / 1000) ||
      supportSecret.length < 32 ||
      signedSupportSession(request, actor) ||
      !stepUpContext(request, actor)
    )
      return forbidden();

    const body = claim.body;
    const string = (value, pattern) =>
      typeof value === "string" && pattern.test(value);
    const unit = /^[a-z0-9][a-z0-9_-]{0,159}$/u;
    const positive = (v) => Number.isSafeInteger(v) && v > 0;
    const pins = [
      "publishedRevision",
      "publishedRevisionId",
      "osmVersion",
      "editorialRevision",
    ];
    const verify = body?.mode === "verify";
    const allowed = [
      "mode",
      "reason",
      "businessId",
      "placeId",
      "destinationId",
      "locale",
      "documentId",
      "sourceReference",
      "expectedRevision",
      ...(verify ? pins : []),
    ];
    if (
      !body ||
      (!verify && body.mode !== "revoke") ||
      Object.keys(body).some((k) => !allowed.includes(k)) ||
      !allowed.every((k) => Object.hasOwn(body, k)) ||
      typeof body.reason !== "string" ||
      safeReason(body.reason) !== body.reason ||
      /(?:authorization|bearer|cookie|password|senha|secret|token|api[_-]?key|https?:\/\/|[a-f0-9]{64})/iu.test(
        body.reason,
      ) ||
      !string(body.placeId, unit) ||
      !string(body.businessId, unit) ||
      !string(body.destinationId, /^[a-z0-9]+(?:-[a-z0-9]+)*$/u) ||
      body.destinationId.length > 120 ||
      !string(body.sourceReference, /^osm:node:[1-9][0-9]{0,15}$/u) ||
      !string(body.locale, /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u) ||
      body.locale.length > 40 ||
      !string(body.documentId, /^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u) ||
      !Number.isSafeInteger(body.expectedRevision) ||
      body.expectedRevision < 0 ||
      body.expectedRevision >= 0xffffffff ||
      (verify &&
        (!positive(body.publishedRevision) ||
          !positive(body.editorialRevision) ||
          !positive(body.osmVersion) ||
          !string(body.publishedRevisionId, /^[a-zA-Z0-9:_-]{1,220}$/u)))
    )
      return json(response, 400, { error: "OSM_LINK_INVALID" });
    const { reason, ...key } = body;
    const event = {
      action: "control-center.places.osm-link",
      entityType: "place",
      entityId: key.placeId,
      tenantId: key.businessId,
      reason,
    };
    const record = (live, result, state) =>
      audit(
        request,
        live,
        { ...event, result, newState: state },
        key.destinationId,
        { omitRequestMetadata: true },
      );
    // Auth-only appendOn cannot join a Business transaction. Never fall back
    // to the telemetry projection or a second, independently committed write.
    const available = () =>
      auditStore.durability?.() === "mysql-append-only" &&
      typeof domainAdapters.businesses?.listOsmLinkOutcomes === "function";
    if (
      !available() ||
      (!claim.readbackOnly && !writesEnabled()) ||
      typeof domainAdapters.businesses?.changeOsmLink !== "function"
    )
      return json(response, 503, { error: "OSM_LINK_UNAVAILABLE" });
    try {
      const linkRevision = await domainAdapters.businesses.changeOsmLink(
        Object.freeze({ ...key, provider: "openstreetmap" }),
        Object.freeze({
          request,
          actor,
          authApi,
          auditStore,
          // Business reauthorizes under the row lock and immediately before commit.
          stepUpContext(req, live) {
            if (!claim.readbackOnly && !writesEnabled())
              throw new Error("OSM_LINK_UNAVAILABLE");
            return stepUpContext(req, live);
          },
          reason,
          operation: claim.operation,
          readbackOnly: claim.readbackOnly,
          delegated: (req, live) => signedSupportSession(req, live) !== null,
          async audit(_req, live, entry) {
            if (
              claim.readbackOnly ||
              !writesEnabled() ||
              !available() ||
              !(await record(live, "attempt", entry.newState))
            )
              throw new Error("OSM_LINK_AUDIT_UNAVAILABLE");
            return true;
          },
        }),
      );
      return json(response, 200, { linkRevision });
    } catch (error) {
      const code =
        claim.paused && error?.message === "OSM_LINK_CONFLICT"
          ? "OSM_LINK_UNAVAILABLE"
          : error?.message;
      const status =
        code === "OSM_LINK_FORBIDDEN"
          ? 403
          : code === "OSM_LINK_INVALID"
            ? 400
            : ["OSM_LINK_CONFLICT", "OSM_LINK_UNVERIFIED"].includes(code)
              ? 409
              : 503;
      const unknown = code === "OSM_LINK_COMMIT_UNKNOWN";
      const logged = await record(
        actor,
        unknown ? "unknown" : status === 503 ? "unavailable" : "denied",
        { operation: claim.operation, expectedRevision: key.expectedRevision },
      );
      if (unknown) return json(response, 503, { error: code });
      if (!logged || status === 503)
        return json(response, 503, { error: "OSM_LINK_UNAVAILABLE" });
      return json(response, status, { error: code });
    }
  }

  async function enforceAdminMutationRateLimit(request, response, requestUrl) {
    if (safeAdminMethods.has(request.method)) return true;

    const actor = await authApi.resolveSession(request);
    if (!actor) return true;

    const [namespaceSegment = "root"] = requestUrl.pathname
      .slice(adminPrefix.length)
      .replace(/^\/+/, "")
      .split("/", 1);
    const rawNamespace = namespaceSegment.toLowerCase();
    const namespace = /^[a-z0-9][a-z0-9_-]{0,79}$/u.test(rawNamespace)
      ? rawNamespace
      : "other";

    let allowed;
    try {
      allowed = await authApi.consumeAdminMutationAttempt(
        actor.subject,
        namespace,
        {
          windowMs: adminMutationRateWindowMs,
          limit: adminMutationRateLimit,
        },
      );
    } catch (error) {
      await audit(request, actor, {
        action: "control-center.mutation.rate_limit",
        result: "unavailable",
        reason:
          error instanceof Error
            ? bounded(error.message, 120)
            : "rate_limit_unavailable",
        entityType: "admin_namespace",
        entityId: namespace,
      });
      json(response, 503, { error: "ADMIN_RATE_LIMIT_UNAVAILABLE" });
      return false;
    }

    if (allowed) return true;

    const retryAfterSeconds = Math.ceil(adminMutationRateWindowMs / 1000);
    response.setHeader("Retry-After", String(retryAfterSeconds));
    await audit(request, actor, {
      action: "control-center.mutation.rate_limit",
      result: "denied",
      reason: "rate_limited",
      entityType: "admin_namespace",
      entityId: namespace,
    });
    json(response, 429, {
      error: "ADMIN_RATE_LIMITED",
      namespace,
      retryAfterSeconds,
    });
    return false;
  }

  async function enforceAdminMutationReplayGuard(
    request,
    response,
    requestUrl,
  ) {
    if (safeAdminMethods.has(request.method)) {
      return Object.freeze({ allowed: true, request });
    }

    const actor = await authApi.resolveSession(request);
    if (!actor) {
      return Object.freeze({ allowed: true, request });
    }

    const requestSecurity = authApi.authorizeMutation(
      request,
      actor,
      "control-center.mutation.replay-guard",
    );
    if (!requestSecurity.allowed) {
      return Object.freeze({ allowed: true, request });
    }

    const idempotencyKey = firstHeader(request.headers?.["idempotency-key"]);
    if (
      idempotencyKey.length < 8 ||
      idempotencyKey.length > 160 ||
      !/^[A-Za-z0-9._:-]+$/u.test(idempotencyKey)
    ) {
      await audit(request, actor, {
        action: "control-center.mutation.replay_guard",
        result: "denied",
        reason: idempotencyKey
          ? "invalid_idempotency_key"
          : "idempotency_key_required",
        entityType: "admin_request",
        entityId: bounded(requestUrl.pathname, 160),
      });
      json(response, 400, {
        error: idempotencyKey
          ? "INVALID_IDEMPOTENCY_KEY"
          : "IDEMPOTENCY_KEY_REQUIRED",
      });
      return Object.freeze({ allowed: false, request });
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return Object.freeze({ allowed: false, request });
    }

    const osmDraft =
      request.method === "POST" &&
      requestUrl.pathname === `${adminPrefix}/content` &&
      Object.hasOwn(body ?? {}, "mode");
    const fingerprint = adminMutationFingerprint(request, requestUrl, body);
    // During a freeze the same signed-in owner may still recover an exact
    // receipt, even after the Auth replay TTL. Never claim a new key here.
    const paused = requestUrl.pathname === osmLinkPath && !writesEnabled();
    let decision;
    try {
      if (!paused)
        decision = await authApi.claimAdminMutationReplay(
          actor.subject,
          idempotencyKey,
          fingerprint,
          { ttlMs: adminMutationReplayTtlMs },
        );
    } catch (error) {
      await audit(request, actor, {
        action: "control-center.mutation.replay_guard",
        result: "unavailable",
        reason:
          error instanceof Error
            ? bounded(error.message, 120)
            : "replay_guard_unavailable",
        entityType: "admin_request",
        entityId: bounded(requestUrl.pathname, 160),
      });
      json(response, 503, { error: "ADMIN_REPLAY_GUARD_UNAVAILABLE" });
      return Object.freeze({ allowed: false, request });
    }

    if (
      requestUrl.pathname === osmLinkPath &&
      (paused || decision === "claimed" || decision === "replay")
    ) {
      return Object.freeze({
        allowed: true,
        request,
        osmLink: Object.freeze({
          body,
          subject: actor.subject,
          sessionId: actor.sessionId,
          operation: createHash("sha256")
            .update(
              JSON.stringify([actor.subject, idempotencyKey, fingerprint]),
            )
            .digest("hex"),
          paused,
          readbackOnly: paused || decision === "replay",
        }),
      });
    }
    if (decision === "claimed") {
      return Object.freeze({
        allowed: true,
        request: replayJsonRequest(request, body),
        osmDraft,
      });
    }

    await audit(
      request,
      actor,
      {
        action: "control-center.mutation.replay_guard",
        result: "denied",
        reason: decision === "replay" ? "exact_replay" : "semantic_conflict",
        entityType: "admin_request",
        entityId: bounded(requestUrl.pathname, 160),
      },
      osmDraft ? null : undefined,
    );
    json(response, 409, {
      error:
        decision === "replay"
          ? "ADMIN_MUTATION_REPLAYED"
          : "ADMIN_IDEMPOTENCY_CONFLICT",
      replayed: decision === "replay",
    });
    return Object.freeze({ allowed: false, request });
  }

  async function requireCapability(
    request,
    response,
    capability,
    options = {},
  ) {
    const actor = await authApi.resolveSession(request);
    if (actor && !isPlatformWideAuthRole(actor.role)) {
      await audit(request, actor, {
        action: `control-center.authorize.${capability}`,
        result: "denied",
        reason: "platform_admin_surface_required",
      });
      json(response, 403, {
        error: "ADMIN_SURFACE_DENIED",
        capability,
        reason: "platform_admin_surface_required",
      });
      return null;
    }

    const decision = authorizeCapability(actor, capability, options);
    if (!decision.allowed) {
      await audit(request, actor, {
        action: `control-center.authorize.${capability}`,
        result: "denied",
        reason: decision.reason,
        tenantId: decision.businessId,
      });
      json(response, actor ? 403 : 401, {
        error: actor ? "CAPABILITY_DENIED" : "AUTH_REQUIRED",
        capability,
        reason: decision.reason,
      });
      return null;
    }
    return actor;
  }

  function stepUpContext(request, actor) {
    if (!actor || stepUpSecret.length < 32) return null;
    const cookies = parseCookies(firstHeader(request.headers?.cookie));
    const payload = verifyStepUpToken(cookies[stepUpCookieName], stepUpSecret);
    if (!payload || payload.actorSessionId !== actor.sessionId) return null;
    return Object.freeze({
      stepUpId: payload.stepUpId,
      method: payload.method,
      issuedAt: payload.issuedAt,
      expiresAt: payload.exp,
    });
  }

  function consumeStepUpAttempt(actorSubject) {
    const now = Date.now();
    const existing = stepUpAttempts.get(actorSubject) ?? [];
    const active = existing.filter(
      (timestamp) => now - timestamp < stepUpWindowMs,
    );
    if (active.length >= stepUpAttemptLimit) {
      stepUpAttempts.set(actorSubject, active);
      return false;
    }
    active.push(now);
    stepUpAttempts.set(actorSubject, active);
    return true;
  }

  function signedSupportSession(request, actor) {
    if (!actor || supportSecret.length < 32) return null;
    const cookies = parseCookies(firstHeader(request.headers?.cookie));
    const payload = verifySupportToken(
      cookies[supportCookieName],
      supportSecret,
    );
    if (!payload || payload.actorSessionId !== actor.sessionId) return null;
    return payload;
  }

  function supportContext(request, actor) {
    const payload = signedSupportSession(request, actor);
    if (!payload) return null;
    const effectiveUser = authApi.findConfiguredUser(payload.effectiveUserId);
    if (!effectiveUser) return null;
    return Object.freeze({
      supportSessionId: payload.supportSessionId,
      reason: payload.reason,
      startedAt: payload.startedAt,
      expiresAt: payload.exp,
      actor: userProjection(actor),
      effectiveUser: userProjection(effectiveUser),
    });
  }

  async function handleStepUp(request, response) {
    const actor = await requireCapability(request, response, "platform.read");
    if (!actor) return;

    if (request.method === "GET") {
      json(response, 200, {
        stepUp: stepUpContext(request, actor),
        configured: stepUpSecret.length >= 32,
      });
      return;
    }

    const mutation = authApi.authorizeMutation(
      request,
      actor,
      "control-center.step-up",
    );
    if (!mutation.allowed) {
      await audit(request, actor, {
        action: "security.step_up",
        result: "denied",
        reason: mutation.reason,
      });
      json(response, 403, {
        error:
          mutation.reason === "invalid_csrf" ? "INVALID_CSRF" : "ORIGIN_DENIED",
      });
      return;
    }

    if (request.method === "DELETE") {
      response.setHeader(
        "Set-Cookie",
        serializeClearedStepUpCookie(production),
      );
      await audit(request, actor, {
        action: "security.step_up.end",
        result: "success",
        reason: "operator-ended",
      });
      json(response, 200, { success: true });
      return;
    }

    if (request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return;
    }
    if (stepUpSecret.length < 32) {
      json(response, 503, { error: "STEP_UP_SECRET_NOT_CONFIGURED" });
      return;
    }
    if (!consumeStepUpAttempt(actor.subject)) {
      await audit(request, actor, {
        action: "security.step_up",
        result: "denied",
        reason: "rate_limited",
      });
      json(response, 429, { error: "STEP_UP_RATE_LIMITED" });
      return;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return;
    }

    const password = typeof body?.password === "string" ? body.password : "";
    if (!authApi.reauthenticate(actor.subject, password)) {
      await audit(request, actor, {
        action: "security.step_up",
        result: "denied",
        reason: "reauthentication_failed",
      });
      json(response, 403, { error: "STEP_UP_REAUTHENTICATION_FAILED" });
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const payload = Object.freeze({
      stepUpId: `stepup_${randomUUID()}`,
      actorSessionId: actor.sessionId,
      method: "password",
      issuedAt: now,
      exp: Math.min(actor.expiresAt, now + stepUpTtlSeconds),
    });
    const stepUpAudited = await audit(request, actor, {
      action: "security.step_up",
      result: "success",
      reason: "password_reauthenticated",
    });
    if (!stepUpAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return;
    }
    response.setHeader(
      "Set-Cookie",
      serializeStepUpCookie(
        createStepUpToken(payload, stepUpSecret),
        production,
      ),
    );
    json(response, 201, {
      stepUp: {
        stepUpId: payload.stepUpId,
        method: payload.method,
        issuedAt: payload.issuedAt,
        expiresAt: payload.exp,
      },
    });
  }

  async function handleUserCriticalAction(request, response, requestUrl) {
    const match =
      /^\/api\/admin\/v1\/users\/([^/]+)\/(block|reactivate|role)$/u.exec(
        requestUrl.pathname,
      );
    if (!match) return false;
    if (request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return true;
    }

    let userId;
    try {
      userId = decodeURIComponent(match[1]);
    } catch {
      json(response, 400, { error: "INVALID_USER_ID" });
      return true;
    }
    const operation = match[2];
    const target = await authApi.findAdminUser(userId);
    if (!target) {
      json(response, 404, { error: "USER_NOT_FOUND" });
      return true;
    }

    const actor = await requireCapability(request, response, "users.manage", {
      mutation: true,
    });
    if (!actor) return true;

    const requestSecurity = authApi.authorizeMutation(
      request,
      actor,
      "control-center.users.manage",
    );
    if (!requestSecurity.allowed) {
      await audit(request, actor, {
        action: `users.${operation}`,
        result: "denied",
        reason: requestSecurity.reason,
        effectiveUserId: userId,
        entityType: "auth_principal",
        entityId: userId,
      });
      json(response, 403, {
        error:
          requestSecurity.reason === "invalid_csrf"
            ? "INVALID_CSRF"
            : "ORIGIN_DENIED",
      });
      return true;
    }

    const support = supportContext(request, actor);
    if (support) {
      await audit(request, actor, {
        action: `users.${operation}`,
        result: "denied",
        reason: "support_mode_critical_action_denied",
        effectiveUserId: support.effectiveUser?.id ?? null,
        entityType: "auth_principal",
        entityId: userId,
      });
      json(response, 403, { error: "SUPPORT_MODE_CRITICAL_ACTION_DENIED" });
      return true;
    }

    if (!stepUpContext(request, actor)) {
      await audit(request, actor, {
        action: `users.${operation}`,
        result: "denied",
        reason: "step_up_required",
        entityType: "auth_principal",
        entityId: userId,
      });
      json(response, 403, { error: "STEP_UP_REQUIRED" });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return true;
    }
    const reason = safeReason(body?.reason);
    if (!reason) {
      json(response, 400, { error: "REASON_REQUIRED" });
      return true;
    }

    const confirmation =
      operation === "block"
        ? "BLOQUEAR"
        : operation === "reactivate"
          ? "REATIVAR"
          : "ALTERAR PERFIL";
    if (body?.confirmation !== confirmation) {
      await audit(request, actor, {
        action: `users.${operation}`,
        result: "denied",
        reason: "text_confirmation_required",
        entityType: "auth_principal",
        entityId: userId,
      });
      json(response, 400, {
        error: "TEXT_CONFIRMATION_REQUIRED",
        expected: confirmation,
      });
      return true;
    }

    const attemptAudited = await audit(request, actor, {
      action: `users.${operation}.attempt`,
      result: "attempt",
      effectiveUserId: userId,
      entityType: "auth_principal",
      entityId: userId,
      reason,
      previousState: userProjection(target),
    });
    if (!attemptAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    let result;
    try {
      result =
        operation === "role"
          ? await authApi.updateUserRole(userId, body?.role, actor.subject)
          : await authApi.updateUserStatus(
              userId,
              operation === "block" ? "blocked" : "active",
              actor.subject,
            );
    } catch (error) {
      const code =
        error instanceof Error
          ? error.message
          : "AUTH_ADMIN_POLICY_UNAVAILABLE";
      const statusCode =
        code === "AUTH_PRINCIPAL_ROLE_INVALID" ||
        code === "AUTH_PRINCIPAL_STATUS_INVALID"
          ? 400
          : 409;
      await audit(request, actor, {
        action: `users.${operation}.complete`,
        result: "failure",
        effectiveUserId: userId,
        entityType: "auth_principal",
        entityId: userId,
        reason: code,
        previousState: userProjection(target),
      });
      json(response, statusCode, { error: code });
      return true;
    }

    if (!result?.newState) {
      json(response, 404, { error: "USER_NOT_FOUND" });
      return true;
    }

    const completed = await audit(request, actor, {
      action: `users.${operation}.complete`,
      result: "success",
      effectiveUserId: userId,
      entityType: "auth_principal",
      entityId: userId,
      reason,
      previousState: userProjection(result.previousState),
      newState: userProjection(result.newState),
    });
    if (!completed) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    json(response, 200, {
      success: true,
      user: userProjection(result.newState),
      revokedSessions: result.revokedSessions,
    });
    return true;
  }

  async function handleUserSessions(request, response, requestUrl) {
    const match =
      /^\/api\/admin\/v1\/users\/([^/]+)\/sessions(?:\/([a-f0-9]{64})\/revoke)?$/u.exec(
        requestUrl.pathname,
      );
    if (!match) return false;

    let userId;
    try {
      userId = decodeURIComponent(match[1]);
    } catch {
      json(response, 400, { error: "INVALID_USER_ID" });
      return true;
    }
    const handle = match[2] ?? null;
    const mutation = Boolean(handle && request.method === "POST");
    const actor = await requireCapability(
      request,
      response,
      mutation ? "users.sessions.revoke" : "users.read",
      { mutation },
    );
    if (!actor) return true;

    const user = authApi.findConfiguredUser(userId);
    if (!user) {
      json(response, 404, { error: "USER_NOT_FOUND" });
      return true;
    }

    if (!handle && request.method === "GET") {
      try {
        const sessions = await authApi.listUserSessions(userId);
        json(response, 200, {
          user: userProjection(user),
          sessions: sessions ?? [],
        });
      } catch {
        json(response, 503, { error: "AUTH_SESSION_REGISTRY_UNAVAILABLE" });
      }
      return true;
    }

    if (!handle || request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return true;
    }

    const requestSecurity = authApi.authorizeMutation(
      request,
      actor,
      "control-center.users.sessions.revoke",
    );
    if (!requestSecurity.allowed) {
      await audit(request, actor, {
        action: "users.sessions.revoke",
        result: "denied",
        reason: requestSecurity.reason,
        entityType: "auth_session",
        entityId: handle,
      });
      json(response, 403, {
        error:
          requestSecurity.reason === "invalid_csrf"
            ? "INVALID_CSRF"
            : "ORIGIN_DENIED",
      });
      return true;
    }

    if (!stepUpContext(request, actor)) {
      await audit(request, actor, {
        action: "users.sessions.revoke",
        result: "denied",
        reason: "step_up_required",
        entityType: "auth_session",
        entityId: handle,
      });
      json(response, 403, { error: "STEP_UP_REQUIRED" });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return true;
    }
    const reason = safeReason(body?.reason);
    if (!reason) {
      json(response, 400, { error: "REASON_REQUIRED" });
      return true;
    }
    if (body?.confirmation !== "REVOGAR") {
      await audit(request, actor, {
        action: "users.sessions.revoke",
        result: "denied",
        reason: "text_confirmation_required",
        effectiveUserId: userId,
        entityType: "auth_session",
        entityId: handle,
      });
      json(response, 400, { error: "TEXT_CONFIRMATION_REQUIRED" });
      return true;
    }

    const attemptAudited = await audit(request, actor, {
      action: "users.sessions.revoke.attempt",
      result: "attempt",
      effectiveUserId: userId,
      entityType: "auth_session",
      entityId: handle,
      reason,
    });
    if (!attemptAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    let result;
    try {
      result = await authApi.revokeUserSession(userId, handle);
    } catch {
      await audit(request, actor, {
        action: "users.sessions.revoke.complete",
        result: "failure",
        effectiveUserId: userId,
        entityType: "auth_session",
        entityId: handle,
        reason,
      });
      json(response, 503, { error: "AUTH_SESSION_REGISTRY_UNAVAILABLE" });
      return true;
    }

    if (!result?.found) {
      await audit(request, actor, {
        action: "users.sessions.revoke.complete",
        result: "failure",
        effectiveUserId: userId,
        entityType: "auth_session",
        entityId: handle,
        reason: "session_not_found",
      });
      json(response, 404, { error: "SESSION_NOT_FOUND" });
      return true;
    }

    const completed = await audit(request, actor, {
      action: "users.sessions.revoke.complete",
      result: "success",
      effectiveUserId: userId,
      entityType: "auth_session",
      entityId: handle,
      reason,
      newState: {
        revoked: true,
        alreadyRevoked: result.alreadyRevoked,
      },
    });
    if (!completed) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    json(response, 200, {
      success: true,
      userId,
      sessionHandle: handle,
      alreadyRevoked: result.alreadyRevoked,
    });
    return true;
  }

  async function handleTicketingCriticalAction(request, response, requestUrl) {
    const checkIn =
      requestUrl.pathname === `${adminPrefix}/ticketing/operator/check-in`;
    const provision =
      requestUrl.pathname ===
      `${adminPrefix}/ticketing/operator/offline-devices`;
    const revokeMatch =
      /^\/api\/admin\/v1\/ticketing\/operator\/offline-devices\/(tdv_[A-Za-z0-9_-]{8,116})\/revoke$/u.exec(
        requestUrl.pathname,
      );
    if (!checkIn && !provision && !revokeMatch) return false;
    if (request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return true;
    }

    const operation = checkIn
      ? "check-in"
      : provision
        ? "offline-device-provision"
        : "offline-device-revoke";
    const confirmation = checkIn
      ? "VALIDAR CHECK-IN"
      : provision
        ? "PROVISIONAR DISPOSITIVO"
        : "REVOGAR DISPOSITIVO";

    const actor = await requireCapability(
      request,
      response,
      "ticketing.manage",
      { mutation: true },
    );
    if (!actor) return true;

    const requestSecurity = authApi.authorizeMutation(
      request,
      actor,
      `control-center.ticketing.${operation}`,
    );
    if (!requestSecurity.allowed) {
      await audit(request, actor, {
        action: `ticketing.${operation}`,
        result: "denied",
        reason: requestSecurity.reason,
        entityType: "ticketing_operation",
        entityId: revokeMatch?.[1] ?? null,
      });
      json(response, 403, {
        error:
          requestSecurity.reason === "invalid_csrf"
            ? "INVALID_CSRF"
            : "ORIGIN_DENIED",
      });
      return true;
    }

    const support = supportContext(request, actor);
    if (support) {
      await audit(request, actor, {
        action: `ticketing.${operation}`,
        result: "denied",
        reason: "support_mode_critical_action_denied",
        effectiveUserId: support.effectiveUser?.id ?? null,
        entityType: "ticketing_operation",
        entityId: revokeMatch?.[1] ?? null,
      });
      json(response, 403, { error: "SUPPORT_MODE_CRITICAL_ACTION_DENIED" });
      return true;
    }

    if (!stepUpContext(request, actor)) {
      await audit(request, actor, {
        action: `ticketing.${operation}`,
        result: "denied",
        reason: "step_up_required",
        entityType: "ticketing_operation",
        entityId: revokeMatch?.[1] ?? null,
      });
      json(response, 403, { error: "STEP_UP_REQUIRED" });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return true;
    }
    const reason = safeReason(body?.reason);
    if (!reason) {
      json(response, 400, { error: "REASON_REQUIRED" });
      return true;
    }
    if (body?.confirmation !== confirmation) {
      json(response, 400, {
        error: "TEXT_CONFIRMATION_REQUIRED",
        expected: confirmation,
      });
      return true;
    }

    let ownerBody = {};
    let entityId = revokeMatch?.[1] ?? null;
    if (checkIn) {
      const qrPayload =
        typeof body?.qrPayload === "string" ? body.qrPayload.trim() : "";
      if (!qrPayload) {
        json(response, 400, { error: "QR_PAYLOAD_REQUIRED" });
        return true;
      }
      ownerBody = { qrPayload };
    } else if (provision) {
      const deviceId =
        typeof body?.deviceId === "string" ? body.deviceId.trim() : "";
      const destinationId =
        typeof body?.destinationId === "string"
          ? body.destinationId.trim()
          : "";
      const ttlSeconds =
        body?.ttlSeconds === undefined ? undefined : Number(body.ttlSeconds);
      if (
        !/^tdv_[A-Za-z0-9_-]{8,116}$/u.test(deviceId) ||
        !destinationId ||
        (ttlSeconds !== undefined &&
          (!Number.isSafeInteger(ttlSeconds) ||
            ttlSeconds < 300 ||
            ttlSeconds > 86400))
      ) {
        json(response, 400, { error: "INVALID_DEVICE_REQUEST" });
        return true;
      }
      entityId = deviceId;
      ownerBody = {
        deviceId,
        destinationId,
        ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
      };
    }

    const attemptAudited = await audit(request, actor, {
      action: `ticketing.${operation}.attempt`,
      result: "attempt",
      entityType: checkIn ? "ticket_checkin" : "offline_device",
      entityId,
      reason,
    });
    if (!attemptAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    const adapter = domainAdapters.ticketing;
    if (!adapter?.handle) {
      json(response, 501, {
        error: "DOMAIN_ADMIN_CONTRACT_NOT_REGISTERED",
        domain: "ticketing",
        invariant: "NO_DIRECT_TABLE_BYPASS",
      });
      return true;
    }

    try {
      await adapter.handle({
        request: replayJsonRequest(request, ownerBody),
        response,
        requestUrl,
        actor,
        effectiveUser: null,
      });
      await audit(request, actor, {
        action: `ticketing.${operation}.complete`,
        result:
          response.statusCode >= 200 && response.statusCode < 400
            ? "success"
            : "failure",
        entityType: checkIn ? "ticket_checkin" : "offline_device",
        entityId,
        reason,
      });
    } catch (error) {
      await audit(request, actor, {
        action: `ticketing.${operation}.complete`,
        result: "failure",
        entityType: checkIn ? "ticket_checkin" : "offline_device",
        entityId,
        reason: error instanceof Error ? bounded(error.message) : reason,
      });
      json(response, 503, { error: "TICKETING_ADMIN_UNAVAILABLE" });
    }
    return true;
  }

  async function handleProductCriticalAction(request, response, requestUrl) {
    const create = requestUrl.pathname === `${adminPrefix}/products/offers`;
    const disableMatch = /^\/api\/admin\/v1\/products\/([^/]+)\/disable$/u.exec(
      requestUrl.pathname,
    );
    if (!create && !disableMatch) return false;
    if (request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return true;
    }

    const operation = create ? "create" : "disable";
    let inventoryId = null;
    if (disableMatch?.[1]) {
      try {
        inventoryId = decodeURIComponent(disableMatch[1]);
      } catch {
        json(response, 400, { error: "INVALID_INVENTORY_ID" });
        return true;
      }
    }

    const actor = await requireCapability(
      request,
      response,
      "ticketing.manage",
      { mutation: true },
    );
    if (!actor) return true;

    const requestSecurity = authApi.authorizeMutation(
      request,
      actor,
      `control-center.products.${operation}`,
    );
    if (!requestSecurity.allowed) {
      await audit(request, actor, {
        action: `products.offer.${operation}`,
        result: "denied",
        reason: requestSecurity.reason,
        entityType: "ticket_inventory",
        entityId: inventoryId,
      });
      json(response, 403, {
        error:
          requestSecurity.reason === "invalid_csrf"
            ? "INVALID_CSRF"
            : "ORIGIN_DENIED",
      });
      return true;
    }

    const support = supportContext(request, actor);
    if (support) {
      await audit(request, actor, {
        action: `products.offer.${operation}`,
        result: "denied",
        reason: "support_mode_critical_action_denied",
        effectiveUserId: support.effectiveUser?.id ?? null,
        entityType: "ticket_inventory",
        entityId: inventoryId,
      });
      json(response, 403, { error: "SUPPORT_MODE_CRITICAL_ACTION_DENIED" });
      return true;
    }

    if (!stepUpContext(request, actor)) {
      await audit(request, actor, {
        action: `products.offer.${operation}`,
        result: "denied",
        reason: "step_up_required",
        entityType: "ticket_inventory",
        entityId: inventoryId,
      });
      json(response, 403, { error: "STEP_UP_REQUIRED" });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return true;
    }
    const reason = safeReason(body?.reason);
    if (!reason) {
      json(response, 400, { error: "REASON_REQUIRED" });
      return true;
    }

    const confirmation = create ? "CRIAR OFERTA" : "DESATIVAR OFERTA";
    if (body?.confirmation !== confirmation) {
      json(response, 400, {
        error: "TEXT_CONFIRMATION_REQUIRED",
        expected: confirmation,
      });
      return true;
    }

    const businessId =
      typeof body?.businessId === "string" ? body.businessId.trim() : "";
    if (!/^[a-z0-9][a-z0-9_-]{0,119}$/u.test(businessId)) {
      json(response, 400, { error: "INVALID_BUSINESS_ID" });
      return true;
    }

    const adapter = domainAdapters.products;
    if (
      !adapter?.readOffer ||
      !adapter?.createBusinessOffer ||
      !adapter?.disableBusinessOffer
    ) {
      json(response, 501, {
        error: "DOMAIN_ADMIN_CONTRACT_NOT_REGISTERED",
        domain: "products",
        invariant: "NO_DIRECT_TABLE_BYPASS",
      });
      return true;
    }

    let previousState = null;
    if (!create) {
      const current = await adapter.readOffer(inventoryId);
      if (current?.status === "not_found") {
        json(response, 404, { error: "PRODUCT_OFFER_NOT_FOUND" });
        return true;
      }
      if (current?.status !== "found" || !current.data?.projection) {
        json(response, 503, {
          error: current?.error || "TICKETING_ADMIN_UNAVAILABLE",
        });
        return true;
      }
      previousState = current.data.projection;
      if (previousState.businessId !== businessId) {
        json(response, 409, { error: "BUSINESS_OFFER_SCOPE_MISMATCH" });
        return true;
      }
    }

    const attemptAudited = await audit(request, actor, {
      action: `products.offer.${operation}.attempt`,
      result: "attempt",
      tenantId: businessId,
      entityType: "ticket_inventory",
      entityId: inventoryId,
      reason,
      previousState,
    });
    if (!attemptAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    let result;
    if (create) {
      const requestKey =
        typeof body?.requestKey === "string" ? body.requestKey.trim() : "";
      if (!/^[A-Za-z0-9_-]{8,120}$/u.test(requestKey)) {
        json(response, 400, { error: "INVALID_IDEMPOTENCY_KEY" });
        return true;
      }
      result = await adapter.createBusinessOffer({
        request,
        businessId,
        offer: body?.offer,
        requestKey,
      });
    } else {
      result = await adapter.disableBusinessOffer({
        request,
        businessId,
        inventoryId,
      });
    }

    const successful =
      result?.status === "created" || result?.status === "updated";
    if (result?.status === "denied") {
      json(response, 403, { error: result.error || "CAPABILITY_DENIED" });
    } else if (result?.status === "invalid") {
      json(response, 400, {
        error: result.error || "INVALID_PRODUCT_OFFER_MUTATION",
      });
    } else if (result?.status === "not_found") {
      json(response, 404, { error: "PRODUCT_OFFER_NOT_FOUND" });
    } else if (result?.status === "conflict") {
      json(response, 409, {
        error: result.error || "PRODUCT_OFFER_CONFLICT",
      });
    } else if (!successful) {
      json(response, 503, {
        error: result?.error || "TICKETING_ADMIN_UNAVAILABLE",
      });
    } else {
      json(response, create ? 201 : 200, { data: result.data });
    }

    await audit(request, actor, {
      action: `products.offer.${operation}.complete`,
      result: successful ? "success" : "failure",
      tenantId: businessId,
      entityType: "ticket_inventory",
      entityId: inventoryId ?? result?.data?.id ?? null,
      reason,
      previousState,
      newState: successful ? result.data : null,
    });
    return true;
  }

  async function handleReservationCriticalAction(
    request,
    response,
    requestUrl,
  ) {
    const match = /^\/api\/admin\/v1\/reservations\/([^/]+)\/cancel$/u.exec(
      requestUrl.pathname,
    );
    if (!match) return false;
    if (request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return true;
    }

    let reservationId;
    try {
      reservationId = decodeURIComponent(match[1]);
    } catch {
      json(response, 400, { error: "INVALID_RESERVATION_ID" });
      return true;
    }

    const actor = await requireCapability(
      request,
      response,
      "ticketing.manage",
      { mutation: true },
    );
    if (!actor) return true;

    const requestSecurity = authApi.authorizeMutation(
      request,
      actor,
      "control-center.reservations.cancel",
    );
    if (!requestSecurity.allowed) {
      await audit(request, actor, {
        action: "reservations.cancel",
        result: "denied",
        reason: requestSecurity.reason,
        entityType: "reservation",
        entityId: reservationId,
      });
      json(response, 403, {
        error:
          requestSecurity.reason === "invalid_csrf"
            ? "INVALID_CSRF"
            : "ORIGIN_DENIED",
      });
      return true;
    }

    const support = supportContext(request, actor);
    if (support) {
      await audit(request, actor, {
        action: "reservations.cancel",
        result: "denied",
        reason: "support_mode_critical_action_denied",
        effectiveUserId: support.effectiveUser?.id ?? null,
        entityType: "reservation",
        entityId: reservationId,
      });
      json(response, 403, { error: "SUPPORT_MODE_CRITICAL_ACTION_DENIED" });
      return true;
    }

    if (!stepUpContext(request, actor)) {
      await audit(request, actor, {
        action: "reservations.cancel",
        result: "denied",
        reason: "step_up_required",
        entityType: "reservation",
        entityId: reservationId,
      });
      json(response, 403, { error: "STEP_UP_REQUIRED" });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return true;
    }
    const reason = safeReason(body?.reason);
    if (!reason) {
      json(response, 400, { error: "REASON_REQUIRED" });
      return true;
    }
    if (body?.confirmation !== "CANCELAR RESERVA") {
      await audit(request, actor, {
        action: "reservations.cancel",
        result: "denied",
        reason: "text_confirmation_required",
        entityType: "reservation",
        entityId: reservationId,
      });
      json(response, 400, {
        error: "TEXT_CONFIRMATION_REQUIRED",
        expected: "CANCELAR RESERVA",
      });
      return true;
    }

    const adapter = domainAdapters.reservations;
    if (!adapter?.readReservation || !adapter?.cancelHeldReservation) {
      json(response, 501, {
        error: "DOMAIN_ADMIN_CONTRACT_NOT_REGISTERED",
        domain: "reservations",
        invariant: "NO_DIRECT_TABLE_BYPASS",
      });
      return true;
    }

    const current = await adapter.readReservation(reservationId);
    if (current?.status === "not_found") {
      json(response, 404, { error: "RESERVATION_NOT_FOUND" });
      return true;
    }
    if (current?.status !== "found" || !current.data?.reservation) {
      json(response, 503, {
        error: current?.error || "TICKETING_ADMIN_UNAVAILABLE",
      });
      return true;
    }
    if (current.data.reservation.status !== "held") {
      json(response, 409, { error: "TICKETING_RESERVATION_NOT_HELD" });
      return true;
    }

    const attemptAudited = await audit(request, actor, {
      action: "reservations.cancel.attempt",
      result: "attempt",
      entityType: "reservation",
      entityId: reservationId,
      reason,
      previousState: current.data.reservation,
    });
    if (!attemptAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    const result = await adapter.cancelHeldReservation({
      reservationId,
      actorReference: actor.subject,
    });
    if (result?.status === "not_found") {
      json(response, 404, { error: "RESERVATION_NOT_FOUND" });
    } else if (result?.status === "conflict") {
      json(response, 409, {
        error: result.error || "TICKETING_RESERVATION_NOT_HELD",
      });
    } else if (result?.status === "invalid") {
      json(response, 400, {
        error: result.error || "INVALID_RESERVATION_MUTATION",
      });
    } else if (result?.status !== "updated") {
      json(response, 503, {
        error: result?.error || "TICKETING_ADMIN_UNAVAILABLE",
      });
    } else {
      json(response, 200, { data: result.data });
    }

    await audit(request, actor, {
      action: "reservations.cancel.complete",
      result:
        response.statusCode >= 200 && response.statusCode < 400
          ? "success"
          : "failure",
      entityType: "reservation",
      entityId: reservationId,
      reason,
      previousState: result?.data?.previousState ?? current.data.reservation,
      newState: result?.data?.newState ?? null,
    });
    return true;
  }

  async function handleAffiliateCriticalAction(request, response, requestUrl) {
    const match =
      /^\/api\/admin\/v1\/affiliates\/(aff_[A-Za-z0-9._:-]{8,116})\/memberships\/([A-Za-z0-9._:-]{2,120})\/(suspend|reactivate)$/u.exec(
        requestUrl.pathname,
      );
    if (!match) return false;

    if (request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return true;
    }

    const affiliateId = match[1];
    const programId = match[2];
    const operation = match[3];
    const definition =
      operation === "suspend"
        ? Object.freeze({
            status: "suspended",
            confirmation: "SUSPENDER",
            action: "affiliate.membership.suspend",
          })
        : Object.freeze({
            status: "approved",
            confirmation: "REATIVAR",
            action: "affiliate.membership.reactivate",
          });

    const actor = await requireCapability(
      request,
      response,
      "affiliate.suspend",
      { mutation: true },
    );
    if (!actor) return true;

    const requestSecurity = authApi.authorizeMutation(
      request,
      actor,
      `control-center.${definition.action}`,
    );
    if (!requestSecurity.allowed) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: requestSecurity.reason,
        entityType: "affiliate_membership",
        entityId: `${affiliateId}:${programId}`,
      });
      json(response, 403, {
        error:
          requestSecurity.reason === "invalid_csrf"
            ? "INVALID_CSRF"
            : "ORIGIN_DENIED",
      });
      return true;
    }

    const support = supportContext(request, actor);
    if (support) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: "support_mode_critical_action_denied",
        effectiveUserId: support.effectiveUser?.id ?? null,
        entityType: "affiliate_membership",
        entityId: `${affiliateId}:${programId}`,
      });
      json(response, 403, { error: "SUPPORT_MODE_CRITICAL_ACTION_DENIED" });
      return true;
    }

    if (!stepUpContext(request, actor)) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: "step_up_required",
        entityType: "affiliate_membership",
        entityId: `${affiliateId}:${programId}`,
      });
      json(response, 403, { error: "STEP_UP_REQUIRED" });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return true;
    }

    const reason = safeReason(body?.reason);
    if (!reason) {
      json(response, 400, { error: "REASON_REQUIRED" });
      return true;
    }
    if (body?.confirmation !== definition.confirmation) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: "text_confirmation_required",
        entityType: "affiliate_membership",
        entityId: `${affiliateId}:${programId}`,
      });
      json(response, 400, {
        error: "TEXT_CONFIRMATION_REQUIRED",
        expected: definition.confirmation,
      });
      return true;
    }

    const adapter = domainAdapters.affiliates;
    if (!adapter?.changeMembershipStatus) {
      json(response, 501, {
        error: "DOMAIN_ADMIN_CONTRACT_NOT_REGISTERED",
        domain: "affiliates",
        invariant: "NO_DIRECT_TABLE_BYPASS",
      });
      return true;
    }

    const attemptAudited = await audit(request, actor, {
      action: `${definition.action}.attempt`,
      result: "attempt",
      entityType: "affiliate_membership",
      entityId: `${affiliateId}:${programId}`,
      reason,
    });
    if (!attemptAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    const result = await adapter.changeMembershipStatus({
      actor,
      affiliateId,
      programId,
      status: definition.status,
      correlationId: request.morroCorrelationId,
    });

    if (result.status === "denied") {
      json(response, 403, { error: "CAPABILITY_DENIED" });
    } else if (result.status === "not_found") {
      json(response, 404, { error: "AFFILIATE_MEMBERSHIP_NOT_FOUND" });
    } else if (result.status === "conflict") {
      json(response, 409, {
        error: result.error || "AFFILIATE_MEMBERSHIP_TRANSITION_INVALID",
      });
    } else if (result.status === "unavailable") {
      json(response, 503, {
        error: result.error || "AFFILIATE_ADMIN_UNAVAILABLE",
      });
    } else if (result.status === "invalid") {
      json(response, 400, { error: "INVALID_AFFILIATE_ADMIN_MUTATION" });
    } else {
      json(response, 200, { data: result.data });
    }

    await audit(request, actor, {
      action: `${definition.action}.complete`,
      result:
        response.statusCode >= 200 && response.statusCode < 400
          ? "success"
          : "failure",
      entityType: "affiliate_membership",
      entityId: `${affiliateId}:${programId}`,
      reason,
    });
    return true;
  }

  async function handleFinancialCriticalAction(request, response, requestUrl) {
    const refundMatch =
      /^\/api\/admin\/v1\/financial\/refunds\/([A-Za-z0-9_-]+)$/u.exec(
        requestUrl.pathname,
      );
    const reconciliationRunMatch =
      /^\/api\/admin\/v1\/financial\/reconciliation\/payments\/([A-Za-z0-9_-]+)\/runs$/u.exec(
        requestUrl.pathname,
      );
    const reconciliationAckMatch =
      /^\/api\/admin\/v1\/financial\/reconciliation\/findings\/([A-Za-z0-9_-]+)\/acknowledge$/u.exec(
        requestUrl.pathname,
      );

    if (!refundMatch && !reconciliationRunMatch && !reconciliationAckMatch) {
      return false;
    }

    if (request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return true;
    }

    const definition = refundMatch
      ? Object.freeze({
          capability: "financial.refund",
          confirmation: "REFUNDAR",
          action: "financial.refund",
          entityType: "payment",
          entityId: refundMatch[1],
          adapterMethod: "refund",
        })
      : reconciliationRunMatch
        ? Object.freeze({
            capability: "financial.reconcile",
            confirmation: "RECONCILIAR",
            action: "financial.reconciliation.run",
            entityType: "payment",
            entityId: reconciliationRunMatch[1],
            adapterMethod: "reconciliationRun",
          })
        : Object.freeze({
            capability: "financial.reconcile",
            confirmation: "CONFIRMAR",
            action: "financial.reconciliation.acknowledge",
            entityType: "reconciliation_finding",
            entityId: reconciliationAckMatch[1],
            adapterMethod: "reconciliationAcknowledge",
          });

    const actor = await requireCapability(
      request,
      response,
      definition.capability,
      { mutation: true },
    );
    if (!actor) return true;

    if (production) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: "production_financial_effect_not_authorized",
        entityType: definition.entityType,
        entityId: definition.entityId,
      });
      json(response, 403, {
        error: "PRODUCTION_FINANCIAL_EFFECT_NOT_AUTHORIZED",
      });
      return true;
    }

    const requestSecurity = authApi.authorizeMutation(
      request,
      actor,
      `control-center.${definition.action}`,
    );
    if (!requestSecurity.allowed) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: requestSecurity.reason,
        entityType: definition.entityType,
        entityId: definition.entityId,
      });
      json(response, 403, {
        error:
          requestSecurity.reason === "invalid_csrf"
            ? "INVALID_CSRF"
            : "ORIGIN_DENIED",
      });
      return true;
    }

    if (!stepUpContext(request, actor)) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: "step_up_required",
        entityType: definition.entityType,
        entityId: definition.entityId,
      });
      json(response, 403, { error: "STEP_UP_REQUIRED" });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return true;
    }

    const reason = safeReason(body?.reason);
    if (!reason) {
      json(response, 400, { error: "REASON_REQUIRED" });
      return true;
    }
    if (body?.confirmation !== definition.confirmation) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: "text_confirmation_required",
        entityType: definition.entityType,
        entityId: definition.entityId,
      });
      json(response, 400, {
        error: "TEXT_CONFIRMATION_REQUIRED",
        expected: definition.confirmation,
      });
      return true;
    }

    const adapter = domainAdapters.financial;
    const scopeMethod = reconciliationAckMatch
      ? "resolveFindingTenant"
      : "resolvePaymentTenant";
    if (
      !adapter ||
      typeof adapter[definition.adapterMethod] !== "function" ||
      typeof adapter[scopeMethod] !== "function"
    ) {
      json(response, 501, {
        error: "DOMAIN_ADMIN_CONTRACT_NOT_REGISTERED",
        domain: "financial",
        invariant: "NO_DIRECT_TABLE_BYPASS",
      });
      return true;
    }

    const scope = await adapter[scopeMethod](definition.entityId);
    if (scope?.status === "invalid") {
      json(response, 400, { error: "INVALID_FINANCIAL_RESOURCE_SCOPE" });
      return true;
    }
    if (scope?.status === "unavailable") {
      json(response, 503, { error: "FINANCIAL_RESOURCE_SCOPE_UNAVAILABLE" });
      return true;
    }
    if (scope?.status !== "found" || !scope.tenantId) {
      json(response, 404, { error: "FINANCIAL_RESOURCE_SCOPE_NOT_FOUND" });
      return true;
    }

    const support = supportContext(request, actor);
    if (
      support &&
      !(support.effectiveUser?.businessIds ?? []).includes(scope.tenantId)
    ) {
      await audit(request, actor, {
        action: definition.action,
        result: "denied",
        reason: "support_scope_mismatch",
        effectiveUserId: support.effectiveUser?.id ?? null,
        tenantId: scope.tenantId,
        entityType: definition.entityType,
        entityId: definition.entityId,
      });
      json(response, 403, { error: "SUPPORT_SCOPE_MISMATCH" });
      return true;
    }

    const attemptAudited = await audit(request, actor, {
      action: `${definition.action}.attempt`,
      result: "attempt",
      effectiveUserId: support?.effectiveUser?.id ?? null,
      tenantId: scope.tenantId,
      entityType: definition.entityType,
      entityId: definition.entityId,
      reason,
    });
    if (!attemptAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return true;
    }

    const adapterInput = {
      request,
      response,
      requestUrl,
      actor,
      reason,
      ...(refundMatch ? { paymentId: refundMatch[1] } : {}),
      ...(reconciliationRunMatch
        ? {
            paymentId: reconciliationRunMatch[1],
            runId: body?.runId,
          }
        : {}),
      ...(reconciliationAckMatch
        ? { findingId: reconciliationAckMatch[1] }
        : {}),
    };

    await adapter[definition.adapterMethod](adapterInput);

    await audit(request, actor, {
      action: `${definition.action}.complete`,
      result:
        response.statusCode >= 200 && response.statusCode < 400
          ? "success"
          : "failure",
      effectiveUserId: support?.effectiveUser?.id ?? null,
      tenantId: scope.tenantId,
      entityType: definition.entityType,
      entityId: definition.entityId,
      reason,
    });
    return true;
  }

  async function handleSupport(request, response) {
    const actor = await requireCapability(
      request,
      response,
      "support.impersonate",
    );
    if (!actor) return;

    if (request.method === "GET") {
      json(response, 200, { support: supportContext(request, actor) });
      return;
    }

    const mutation = authApi.authorizeMutation(
      request,
      actor,
      "control-center.support-session",
    );
    if (!mutation.allowed) {
      await audit(request, actor, {
        action: "support.session.mutate",
        result: "denied",
        reason: mutation.reason,
      });
      json(response, 403, {
        error:
          mutation.reason === "invalid_csrf" ? "INVALID_CSRF" : "ORIGIN_DENIED",
      });
      return;
    }

    if (request.method === "DELETE") {
      const previous = supportContext(request, actor);
      response.setHeader(
        "Set-Cookie",
        serializeClearedSupportCookie(production),
      );
      await audit(request, actor, {
        action: "support.session.end",
        result: "success",
        effectiveUserId: previous?.effectiveUser?.id ?? null,
        reason: previous?.reason ?? "operator-ended",
      });
      json(response, 200, { success: true });
      return;
    }

    if (request.method !== "POST") {
      json(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return;
    }
    if (supportSecret.length < 32) {
      json(response, 503, { error: "SUPPORT_SESSION_SECRET_NOT_CONFIGURED" });
      return;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      json(response, 400, { error: "INVALID_REQUEST" });
      return;
    }

    const effectiveUser = authApi.findConfiguredUser(body?.effectiveUserId);
    const reason = safeReason(body?.reason);
    if (!effectiveUser || !reason) {
      json(response, 400, { error: "INVALID_SUPPORT_SESSION_REQUEST" });
      return;
    }
    if (isPlatformWideAuthRole(effectiveUser.role)) {
      json(response, 403, { error: "PLATFORM_IDENTITY_IMPERSONATION_DENIED" });
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const payload = Object.freeze({
      supportSessionId: `support_${randomUUID()}`,
      actorSessionId: actor.sessionId,
      effectiveUserId: effectiveUser.id,
      reason,
      startedAt: now,
      exp: Math.min(actor.expiresAt, now + supportTtlSeconds),
    });
    const supportAudited = await audit(request, actor, {
      action: "support.session.start",
      result: "success",
      effectiveUserId: effectiveUser.id,
      reason,
      tenantId: effectiveUser.businessIds?.[0] ?? null,
    });
    if (!supportAudited) {
      json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
      return;
    }
    response.setHeader(
      "Set-Cookie",
      serializeSupportCookie(
        createSupportToken(payload, supportSecret),
        production,
      ),
    );
    json(response, 201, {
      support: {
        ...payload,
        actor: userProjection(actor),
        effectiveUser: userProjection(effectiveUser),
      },
    });
  }

  return Object.freeze({
    // Internal guard-only bridge. No public endpoint or credential access.
    ownerAccessSecurity: Object.freeze({
      stepUpContext,
      hasSignedSupport(request, actor) {
        if (!actor || supportSecret.length < 32) return null;
        return signedSupportSession(request, actor) !== null;
      },
      authorizeUsersManage(actor) {
        return (
          authorizeCapability(actor, "users.manage", { mutation: true })
            .allowed === true
        );
      },
      async auditOwnerAccessGuard(request, actor, routeKind, outcome) {
        // Only private dispatcher enums. No arbitrary supplied action, reason,
        // state, destination, tenant, membership ID, exception or headers.
        const templates = Object.freeze({
          issue: "/api/admin/v1/business-access/invitations",
          reconcileIssue: "/api/admin/v1/business-access/invitations/reconcile",
          revoke:
            "/api/admin/v1/business-access/memberships/:membershipId/revoke",
        });
        const decisions = Object.freeze({
          rateDenied: ["rate_limit", "denied", "rate_limited"],
          rateUnavailable: [
            "rate_limit",
            "unavailable",
            "rate_limit_unavailable",
          ],
          keyRequired: ["replay_guard", "denied", "idempotency_key_required"],
          keyInvalid: ["replay_guard", "denied", "invalid_idempotency_key"],
          replayUnavailable: [
            "replay_guard",
            "unavailable",
            "replay_guard_unavailable",
          ],
          replayConflict: ["replay_guard", "denied", "semantic_conflict"],
          replayExact: ["replay_guard", "denied", "exact_replay"],
        });
        if (
          !Object.hasOwn(templates, routeKind) ||
          !Object.hasOwn(decisions, outcome) ||
          !request ||
          typeof request.url !== "string" ||
          request.method !== "POST" ||
          request.aborted ||
          !actor ||
          actor.role !== "PLATFORM_OWNER" ||
          actor.unit !== undefined ||
          supportSecret.length < 32 ||
          auditStore.durability?.() !== "mysql-append-only" ||
          typeof authApi.readPersonalOwnerEnvelope !== "function"
        )
          return false;
        const pathMatches = () =>
          routeKind === "revoke"
            ? /^\/api\/admin\/v1\/business-access\/memberships\/[A-Za-z0-9_-]{1,191}\/revoke$/u.test(
                request.url,
              )
            : request.url === templates[routeKind];
        const fields = [
          "subject",
          "sessionId",
          "role",
          "authorityVersion",
          "issuedAt",
          "expiresAt",
        ];
        const sameActor = (other) =>
          other &&
          other.unit === undefined &&
          fields.every(
            (key) => actor[key] !== undefined && other[key] === actor[key],
          );
        try {
          if (
            !pathMatches() ||
            !sameActor(authApi.readPersonalOwnerEnvelope(request)) ||
            signedSupportSession(request, actor)
          )
            return false;
          const current = await authApi.resolveSession(request);
          if (
            request.aborted ||
            request.method !== "POST" ||
            !pathMatches() ||
            !sameActor(current) ||
            !sameActor(authApi.readPersonalOwnerEnvelope(request)) ||
            signedSupportSession(request, actor) ||
            auditStore.durability?.() !== "mysql-append-only"
          )
            return false;
          const [event, result, reason] = decisions[outcome];
          const namespace = event === "rate_limit";
          // Pass the original request identity to the canonical helper but
          // deliberately suppress all request metadata, including correlation
          // values which may have originated from headers.
          return (
            (await audit(
              request,
              actor,
              {
                action: "control-center.mutation." + event,
                result,
                reason,
                entityType: namespace ? "admin_namespace" : "admin_request",
                entityId: namespace ? "business-access" : templates[routeKind],
              },
              null,
              { omitRequestMetadata: true },
            )) === true && auditStore.durability?.() === "mysql-append-only"
          );
        } catch {
          return false;
        }
      },
    }),
    matches(pathname) {
      return pathname === adminPrefix || pathname.startsWith(`${adminPrefix}/`);
    },

    async stop() {},

    async handle(request, response, requestUrl) {
      const pathname = requestUrl.pathname;

      if (
        !(await enforceAdminMutationRateLimit(request, response, requestUrl))
      ) {
        return;
      }

      if (pathname === osmLinkPath) {
        if (request.method !== "POST")
          return json(response, 405, { error: "METHOD_NOT_ALLOWED" });
        if (
          requestUrl.search ||
          !/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(
            firstHeader(request.headers?.["content-type"]),
          )
        )
          return json(response, 400, { error: "OSM_LINK_INVALID" });
      }
      const replayGuard = await enforceAdminMutationReplayGuard(
        request,
        response,
        requestUrl,
      );
      if (!replayGuard.allowed) return;
      request = replayGuard.request;

      if (pathname === `${adminPrefix}/session`) {
        const actor = await requireCapability(
          request,
          response,
          "platform.read",
        );
        if (!actor) return;
        json(response, 200, {
          actor: userProjection(actor),
          support: supportContext(request, actor),
          stepUp: stepUpContext(request, actor),
        });
        return;
      }

      if (pathname === `${adminPrefix}/dashboard`) {
        const actor = await requireCapability(
          request,
          response,
          "platform.read",
        );
        if (!actor) return;
        const users = await authApi.listAdminUsers();
        const businesses = businessesFromUsers(users);
        const health = platformOperations.healthSnapshot(
          request.morroCorrelationId,
        );
        json(response, 200, {
          generatedAt: new Date().toISOString(),
          summary: {
            businesses: businesses.length,
            users: users.length,
            alerts:
              health.checks?.filter((check) => check.status !== "pass")
                .length ?? 0,
          },
          health,
          modules: {
            businesses: {
              state: domainAdapters.businesses?.state ?? "contract-required",
              coverage: Object.freeze([
                "identity-membership-directory",
                ...(domainAdapters.businesses?.coverage ?? []),
                "owner-backed-360-composition",
              ]),
            },
            users: {
              state: "available",
              source: "auth-owner",
              coverage: Object.freeze([
                "list",
                "detail",
                "sessions",
                "session-revoke",
                "block",
                "reactivate",
                "role-change",
              ]),
            },
            affiliates: {
              state: domainAdapters.affiliates?.state ?? "contract-required",
              coverage: domainAdapters.affiliates?.coverage ?? [],
            },
            crm: {
              state: domainAdapters.crm?.state ?? "contract-required",
              coverage: domainAdapters.crm?.coverage ?? [],
            },
            products: {
              state: domainAdapters.products?.state ?? "contract-required",
              coverage: domainAdapters.products?.coverage ?? [],
            },
            reservations: {
              state: domainAdapters.reservations?.state ?? "contract-required",
              coverage: domainAdapters.reservations?.coverage ?? [],
            },
            ticketing: {
              state: domainAdapters.ticketing?.state ?? "contract-required",
              coverage: domainAdapters.ticketing?.coverage ?? [],
            },
            orders: {
              state: domainAdapters.orders?.state ?? "contract-required",
              coverage: domainAdapters.orders?.coverage ?? [],
            },
            financial: {
              state: domainAdapters.financial?.state ?? "contract-required",
              coverage: domainAdapters.financial?.coverage ?? [],
            },
            content: {
              state: domainAdapters.content?.state ?? "contract-required",
              coverage: domainAdapters.content?.coverage ?? [],
            },
            destinations: {
              state: domainAdapters.destinations?.state ?? "contract-required",
              coverage: domainAdapters.destinations?.coverage ?? [],
            },
            support: {
              state: "available",
              coverage: Object.freeze([
                "signed-session",
                "actor-preserved",
                "effective-user",
                "critical-actions-denied",
              ]),
            },
            permissions: {
              state: "available",
              source: "auth-owner",
              coverage: Object.freeze([
                "canonical-role",
                "capabilities",
                "durable-policy",
                "session-invalidation",
              ]),
            },
            audit: {
              state:
                auditStore.durability?.() === "mysql-append-only"
                  ? "available"
                  : "runtime-projection",
              durable: auditStore.durability?.() === "mysql-append-only",
            },
            system: {
              state: "available",
              coverage: Object.freeze(["health", "readiness", "release"]),
            },
            settings: {
              state: "available",
              coverage: Object.freeze(["local-safe-preferences"]),
            },
          },
        });
        return;
      }

      if (await handleUserCriticalAction(request, response, requestUrl)) {
        return;
      }

      if (await handleUserSessions(request, response, requestUrl)) {
        return;
      }

      if (
        pathname === `${adminPrefix}/users` ||
        pathname.startsWith(`${adminPrefix}/users/`)
      ) {
        const actor = await requireCapability(request, response, "users.read");
        if (!actor) return;
        if (pathname === `${adminPrefix}/users`) {
          json(response, 200, {
            users: (await authApi.listAdminUsers()).map(userProjection),
          });
          return;
        }
        const id = decodeURIComponent(
          pathname.slice(`${adminPrefix}/users/`.length),
        );
        const user = await authApi.findAdminUser(id);
        if (!user) {
          json(response, 404, { error: "USER_NOT_FOUND" });
          return;
        }
        json(response, 200, { user: userProjection(user) });
        return;
      }

      if (pathname === `${adminPrefix}/businesses`) {
        const actor = await requireCapability(
          request,
          response,
          "business.read",
        );
        if (!actor) return;
        json(response, 200, {
          businesses: businessesFromUsers(await authApi.listAdminUsers()),
          source: "identity-membership",
          authority: "read-only-directory",
          mutationContract: domainAdapters.businesses
            ? "BUSINESS_ADMIN_CONTRACT_REGISTERED"
            : "BUSINESS_ADMIN_CONTRACT_REQUIRED",
        });
        return;
      }

      if (pathname === `${adminPrefix}/search`) {
        const actor = await requireCapability(
          request,
          response,
          "platform.read",
        );
        if (!actor) return;
        const query = bounded(
          requestUrl.searchParams.get("q"),
          160,
        ).toLowerCase();
        const results = [];
        if (query.length >= 2) {
          const configuredUsers = await authApi.listAdminUsers();
          for (const user of configuredUsers) {
            const searchable = [
              user.id,
              user.email,
              user.role,
              canonicalAuthRole(user.role),
              ...(user.businessIds ?? []),
            ]
              .join(" ")
              .toLowerCase();
            if (searchable.includes(query)) {
              results.push({
                type: "user",
                id: user.id,
                title: user.email,
                context: canonicalAuthRole(user.role),
                href: `#users:${encodeURIComponent(user.id)}`,
              });
            }
          }
          for (const business of businessesFromUsers(configuredUsers)) {
            if (
              business.id.toLowerCase().includes(query) ||
              business.members.some((member) =>
                member.email.toLowerCase().includes(query),
              )
            ) {
              results.push({
                type: "business",
                id: business.id,
                title: business.id,
                context: `${business.members.length} membro(s)`,
                href: `#businesses:${encodeURIComponent(business.id)}`,
              });
            }
          }
          const support = supportContext(request, actor);
          for (const [domain, adapter] of Object.entries(domainAdapters)) {
            if (typeof adapter?.search !== "function") continue;
            const domainResults = await adapter.search({
              query,
              actor,
              request,
              effectiveUser: support?.effectiveUser ?? null,
            });
            for (const result of domainResults ?? []) {
              results.push({ ...result, domain });
            }
          }
        }
        json(response, 200, { query, results: results.slice(0, 50) });
        return;
      }

      if (pathname === `${adminPrefix}/audit`) {
        const actor = await requireCapability(request, response, "audit.read");
        if (!actor) return;
        const limit = Math.max(
          1,
          Math.min(
            250,
            Math.floor(Number(requestUrl.searchParams.get("limit")) || 100),
          ),
        );
        try {
          const durability =
            auditStore.durability?.() ?? "runtime-projection-only";
          const reader = domainAdapters.businesses?.listOsmLinkOutcomes;
          if (typeof reader !== "function")
            throw new Error("ADMIN_AUDIT_UNAVAILABLE");
          const [auth, local] = await Promise.all([
            auditStore.list(limit),
            reader(limit),
          ]);
          if (!Array.isArray(local)) throw new Error("ADMIN_AUDIT_UNAVAILABLE");
          const entries = [
            ...auth.map((entry, i) => ({
              ...entry,
              id: "auth:" + (entry.id ?? i),
            })),
            ...local,
          ];
          for (const entry of entries)
            if (!Number.isFinite(Date.parse(entry.timestamp)))
              throw new Error("ADMIN_AUDIT_UNAVAILABLE");
          entries.sort(
            (a, b) =>
              Date.parse(b.timestamp) - Date.parse(a.timestamp) ||
              b.id.localeCompare(a.id),
          );
          json(response, 200, { durability, entries: entries.slice(0, limit) });
        } catch {
          json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
        }
        return;
      }

      if (pathname === `${adminPrefix}/system`) {
        const actor = await requireCapability(request, response, "system.read");
        if (!actor) return;
        json(response, 200, {
          service: platformOperations.service,
          destinationId: platformOperations.destinationId,
          release: platformOperations.release,
          health: platformOperations.healthSnapshot(request.morroCorrelationId),
          secrets: "redacted",
        });
        return;
      }

      if (await handleTicketingCriticalAction(request, response, requestUrl)) {
        return;
      }

      if (await handleProductCriticalAction(request, response, requestUrl)) {
        return;
      }

      if (
        await handleReservationCriticalAction(request, response, requestUrl)
      ) {
        return;
      }

      if (await handleAffiliateCriticalAction(request, response, requestUrl)) {
        return;
      }

      if (await handleFinancialCriticalAction(request, response, requestUrl)) {
        return;
      }

      if (pathname === `${adminPrefix}/support/session`) {
        await handleSupport(request, response);
        return;
      }

      if (pathname === `${adminPrefix}/step-up`) {
        await handleStepUp(request, response);
        return;
      }

      const namespace = pathname.slice(adminPrefix.length + 1).split("/", 1)[0];
      const policy = namespaceCapabilities[namespace];
      if (policy) {
        const mutation =
          request.method !== "GET" &&
          request.method !== "HEAD" &&
          request.method !== "OPTIONS";
        if (mutation && !policy.mutate) {
          json(response, 405, {
            error: "DOMAIN_MUTATION_NOT_REGISTERED",
            domain: namespace,
          });
          return;
        }
        const capability = mutation ? policy.mutate : policy.read;
        const actor = await requireCapability(request, response, capability, {
          mutation,
        });
        if (!actor) return;
        if (mutation) {
          const requestSecurity = authApi.authorizeMutation(
            request,
            actor,
            `control-center.${namespace}.mutation`,
          );
          if (!requestSecurity.allowed) {
            await audit(request, actor, {
              action: `control-center.${namespace}.mutation`,
              result: "denied",
              reason: requestSecurity.reason,
            });
            json(response, 403, {
              error:
                requestSecurity.reason === "invalid_csrf"
                  ? "INVALID_CSRF"
                  : "ORIGIN_DENIED",
            });
            return;
          }
        }
        if (pathname === osmLinkPath)
          return handleOsmLink(request, response, actor, replayGuard.osmLink);
        const support = supportContext(request, actor);
        if (mutation) {
          const attemptAudited = await audit(
            request,
            actor,
            {
              action: `control-center.${namespace}.mutation.attempt`,
              result: "attempt",
              effectiveUserId: support?.effectiveUser?.id ?? null,
              tenantId: support?.effectiveUser?.businessIds?.[0] ?? null,
              entityType: namespace,
              entityId: bounded(requestUrl.pathname, 160),
            },
            replayGuard.osmDraft ? null : undefined,
          );
          if (!attemptAudited) {
            json(response, 503, { error: "ADMIN_AUDIT_UNAVAILABLE" });
            return;
          }
        }

        const adapter = domainAdapters[namespace];
        if (!adapter?.handle) {
          json(response, 501, {
            error: "DOMAIN_ADMIN_CONTRACT_NOT_REGISTERED",
            domain: namespace,
            invariant: "NO_DIRECT_TABLE_BYPASS",
          });
          return;
        }
        function personalOwner(session) {
          return (
            session?.sessionId &&
            session.sessionId === actor.sessionId &&
            session.subject &&
            session.subject === actor.subject &&
            canonicalAuthRole(session.role) === "PLATFORM_OWNER" &&
            capabilitiesForRole(session.role).includes("system.manage") &&
            Number.isSafeInteger(session.expiresAt) &&
            session.expiresAt > Math.floor(Date.now() / 1000) &&
            !support &&
            !signedSupportSession(request, session)
          );
        }
        if (mutation && namespace === "destinations") {
          if (!personalOwner(actor)) {
            await audit(request, actor, {
              action: "control-center.destinations.mutation",
              result: "denied",
              reason: "personal_owner_required",
              entityType: "destination",
              entityId: requestUrl.pathname,
            });
            json(response, 403, {
              error: "DESTINATION_PERSONAL_OWNER_REQUIRED",
            });
            return;
          }
          const stepUp = stepUpContext(request, actor);
          if (!stepUp) {
            await audit(request, actor, {
              action: "control-center.destinations.mutation",
              result: "denied",
              reason: "step_up_required",
              effectiveUserId: support?.effectiveUser?.id ?? null,
              entityType: "destination",
              entityId: bounded(requestUrl.pathname, 160),
            });
            json(response, 403, { error: "STEP_UP_REQUIRED" });
            return;
          }
        }

        const adapterOutcome = await adapter.handle({
          ...(namespace === "businesses" &&
          request.method === "GET" &&
          firstHeader(request.headers?.["x-cc-osm-link"]) === "inspect"
            ? {
                async inspectOsmAccess() {
                  const live = await authApi.resolveSession(request);
                  const now = Math.floor(Date.now() / 1000);
                  const step = live && stepUpContext(request, live);
                  if (
                    supportSecret.length < 32 ||
                    !personalOwner(actor) ||
                    !personalOwner(live) ||
                    ![
                      "business.update",
                      "system.manage",
                      "content.manage",
                    ].every(
                      (cap) =>
                        authorizeCapability(live, cap, { mutation: true })
                          .allowed,
                    ) ||
                    !step?.stepUpId ||
                    step.method !== "password" ||
                    !Number.isSafeInteger(step.issuedAt) ||
                    step.issuedAt > now ||
                    !Number.isSafeInteger(step.expiresAt) ||
                    step.expiresAt <= now ||
                    step.expiresAt >
                      Math.min(live.expiresAt, step.issuedAt + 600)
                  )
                    return null;
                  return writesEnabled() &&
                    auditStore.durability?.() === "mysql-append-only" &&
                    typeof auditStore.append === "function" &&
                    typeof adapter.listOsmLinkOutcomes === "function" &&
                    typeof adapter.changeOsmLink === "function"
                    ? "write"
                    : "read";
                },
              }
            : {}),
          ...(replayGuard.osmDraft &&
          !support &&
          !signedSupportSession(request, actor)
            ? {
                runOsmDraft: (selection, reason, create) =>
                  runOsmDraft(request, actor, selection, reason, create),
              }
            : {}),
          ...(mutation && namespace === "destinations"
            ? {
                async authorizeDestinationWrite(id, reason, version) {
                  const live = await authApi.resolveSession(request);
                  if (!personalOwner(live) || !stepUpContext(request, live))
                    return false;
                  return audit(request, live, {
                    action: "control-center.destinations.mutation.authorized",
                    result: "attempt",
                    entityType: "destination",
                    entityId: id,
                    reason,
                    previousState: { version },
                  });
                },
              }
            : {}),
          ...(namespace === "content" &&
          mutation &&
          !support &&
          !signedSupportSession(request, actor)
            ? {
                contentReviewer: () => {
                  const role = canonicalAuthRole(actor.role);
                  if (
                    (role !== "PLATFORM_OWNER" && role !== "PLATFORM_ADMIN") ||
                    typeof actor.subject !== "string" ||
                    !actor.subject ||
                    !actor.sessionId ||
                    !Number.isSafeInteger(actor.expiresAt) ||
                    actor.expiresAt <= Math.floor(Date.now() / 1000) ||
                    !stepUpContext(request, actor)
                  )
                    return undefined;
                  return Object.freeze({
                    reviewerSubject: actor.subject,
                    reviewerRole: role,
                    capability: "content.manage",
                    delegated: false,
                    stepUp: "confirmed",
                    async authorizeSnapshotMutation(doc, source, phase) {
                      if (
                        !["provision", "publish"].includes(phase) ||
                        auditStore.durability?.() !== "mysql-append-only"
                      )
                        return undefined;
                      const destination = source?.scope?.destination;
                      const b = source?.bindings?.[0];
                      if (
                        source?.scope?.source !== "destination-owner" ||
                        destination?.id !== doc?.destinationId ||
                        destination?.modules?.map !== true ||
                        source.bindings?.length !== 1 ||
                        !b ||
                        doc.kind !== "place" ||
                        b.documentId !== doc.id ||
                        b.destinationId !== doc.destinationId ||
                        b.locale !== doc.locale ||
                        b.sourceReference !== doc.sourceReference ||
                        b.revision !== doc.version ||
                        b.osmVersion !== doc.fields?.osmVersion ||
                        b.expectedStatus !== doc.status ||
                        b.expectedUpdatedAt !== doc.updatedAt ||
                        b.fileSha256 !== doc.fields?.osmGeoSourceFileSha256 ||
                        b.rawSha256 !== doc.fields?.osmGeoSourceRawSha256 ||
                        ![
                          b.fileSha256,
                          b.rawSha256,
                          b.verificationSha256,
                        ].every(
                          (v) =>
                            typeof v === "string" && /^[a-f0-9]{64}$/u.test(v),
                        ) ||
                        Object.hasOwn(b, "publishedAt")
                      )
                        return undefined;
                      const authorize = async () => {
                        const live = await authApi.resolveSession(request);
                        if (
                          !live?.sessionId ||
                          live.sessionId !== actor.sessionId ||
                          !live.subject ||
                          live.subject !== actor.subject ||
                          live.role !== actor.role ||
                          !Number.isSafeInteger(live.expiresAt) ||
                          live.expiresAt <= Math.floor(Date.now() / 1000) ||
                          !authorizeCapability(live, "content.manage", {
                            mutation: true,
                          }).allowed ||
                          !authApi.authorizeMutation(request, live).allowed ||
                          supportContext(request, live) ||
                          signedSupportSession(request, live) ||
                          !stepUpContext(request, live) ||
                          auditStore.durability?.() !== "mysql-append-only"
                        )
                          return undefined;
                        const role = canonicalAuthRole(live.role);
                        if (
                          role !== "PLATFORM_OWNER" &&
                          role !== "PLATFORM_ADMIN"
                        )
                          return undefined;
                        return Object.freeze({
                          reviewerSubject: live.subject,
                          reviewerRole: role,
                          capability: "content.manage",
                          delegated: false,
                          stepUp: "confirmed",
                          ...(phase === "provision"
                            ? { verificationProvisionAuthorized: true }
                            : {}),
                        });
                      };
                      const current = await authorize();
                      if (!current) return undefined;
                      const event = {
                        action: `control-center.content.osm-snapshot-${phase}`,
                        entityType: "content_document",
                        entityId: doc.id,
                        previousState: {
                          revision: doc.version,
                          status: doc.status,
                          updatedAt: doc.updatedAt,
                          locale: doc.locale,
                          sourceReference: doc.sourceReference,
                          osmVersion: b.osmVersion,
                          fileSha256: b.fileSha256,
                          rawSha256: b.rawSha256,
                          verificationSha256: b.verificationSha256,
                        },
                      };
                      if (
                        !(await audit(
                          request,
                          actor,
                          { ...event, result: "attempt" },
                          destination.id,
                        ))
                      )
                        return undefined;
                      const fresh = await authorize();
                      if (!isDeepStrictEqual(fresh, current)) return undefined;
                      if (phase !== "publish") return fresh;
                      return Object.freeze({
                        ...fresh,
                        async complete(data) {
                          if (
                            auditStore.durability?.() !== "mysql-append-only" ||
                            data?.id !== doc.id ||
                            data.destinationId !== destination.id ||
                            data.status !== "published" ||
                            typeof data.publishedAt !== "string"
                          )
                            return false;
                          return (
                            (await audit(
                              request,
                              actor,
                              {
                                ...event,
                                result: "success",
                                newState: {
                                  revision: data.version,
                                  status: data.status,
                                  publishedAt: data.publishedAt,
                                },
                              },
                              destination.id,
                            )) === true &&
                            auditStore.durability?.() === "mysql-append-only"
                          );
                        },
                      });
                    },
                  });
                },
              }
            : {}),
          request,
          response,
          requestUrl,
          actor,
          effectiveUser: support?.effectiveUser ?? null,
        });
        if (
          mutation &&
          !(replayGuard.osmDraft && adapterOutcome?.osmAuditComplete)
        ) {
          const auditContext =
            adapterOutcome?.audit && typeof adapterOutcome.audit === "object"
              ? adapterOutcome.audit
              : adapterOutcome && typeof adapterOutcome === "object"
                ? adapterOutcome
                : {};
          await audit(
            request,
            actor,
            {
              action: `control-center.${namespace}.mutation.complete`,
              result:
                response.statusCode >= 200 && response.statusCode < 400
                  ? "success"
                  : "failure",
              effectiveUserId: support?.effectiveUser?.id ?? null,
              tenantId: support?.effectiveUser?.businessIds?.[0] ?? null,
              entityType: auditContext.entityType ?? namespace,
              entityId:
                auditContext.entityId ?? bounded(requestUrl.pathname, 160),
              reason: auditContext.reason ?? null,
              previousState: auditContext.previousState ?? null,
              newState: auditContext.newState ?? null,
            },
            replayGuard.osmDraft ? null : undefined,
          );
        }
        return;
      }

      json(response, 404, { error: "NOT_FOUND" });
    },
  });
}
