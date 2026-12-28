import { stagingPaymentsDisabled } from "./staging-predeploy.mjs";
import { shouldApplyRuntimeSchema } from "./database-schema-mode.mjs";
import { randomUUID } from "node:crypto";

import {
  authorizeBusinessAccess,
  hasAuthCapability,
  isReadOnlyAuthRole,
} from "@touristic/auth";
import {
  createProviderNeutralCheckoutApplicationService,
  normalizeBusinessCheckoutHandoff,
  normalizeOrderId,
} from "@touristic/ordering";
import { createRestaurantCheckoutApplicationService } from "@touristic/ordering/restaurant-checkout";
import { createTicketingCheckoutApplicationService } from "@touristic/ordering/ticketing-checkout";
import {
  normalizePaymentId,
  normalizeReconciliationFindingId,
} from "@touristic/financial";
import {
  FinancialWebhookHttpTransport,
  MySqlFinancialReconciliationRepository,
  MySqlLedgerTransactionRepository,
  MySqlPaymentIdempotencyPort,
  MySqlPaymentRepository,
  MySqlProviderWebhookEventRepository,
  MySqlRefundRequestRepository,
  MySqlVerifiedPaymentResultRepository,
  ReconciliationHttpTransport,
  RefundHttpTransport,
  applyFinancialM145Schema,
  createFinancialMySqlPoolFromEnvironment,
  createReconciliationApplicationService,
  createRefundApplicationService,
  createSandboxCheckoutProviderFromEnvironment,
  createSandboxReconciliationProviderFromEnvironment,
  createSandboxRefundProviderFromEnvironment,
  createSandboxWebhookVerifierFromEnvironment,
  createVerifiedPaymentAccountingService,
  createVerifiedPaymentOutcomeService,
  reconciliationHttpPrefix,
  refundHttpPrefix,
  sandboxWebhookPath,
} from "@touristic/financial-server";
import {
  CheckoutHttpTransport,
  MySqlCheckoutAccessRepository,
  MySqlOrderRepository,
  MySqlRestaurantReservationOrderBindingRepository,
  MySqlTicketingOrderBindingRepository,
  applyOrderingM151Schema,
  applyOrderingRestaurantReservationSchema,
  applyOrderingTicketingReservationSchema,
  createCheckoutHandoffCapability,
  createCheckoutReturnUrlPolicyFromEnvironment,
  createCheckoutStatusCapability,
  createInMemoryCheckoutRateLimitPort,
  createNodeCheckoutIdentityPort,
  createOrderingMySqlPoolFromEnvironment,
  createOrderPricingAuthorityFromEnvironment,
  normalizeCheckoutCorrelationId,
  normalizeCheckoutRequestContext,
  systemCheckoutClock,
  verifyCheckoutHandoffCapability,
  verifyRestaurantCheckoutHandoffCapability,
  verifyTicketingCheckoutHandoffCapability,
} from "@touristic/ordering-server";

const checkoutPrefix = "/api/payments/v1/checkouts";
const checkoutAuthorityPath = "/api/payments/v1/checkout-authority";
const maxBodyBytes = 64 * 1024;
const authorityRateWindowMs = 60_000;
const authorityRateLimit = 24;

class PaymentsHttpInputError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function firstHeader(value) {
  if (Array.isArray(value)) return firstHeader(value[0]);
  return typeof value === "string" ? value.trim() : "";
}

function header(request, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(request.headers ?? {})) {
    if (key.toLowerCase() === target) return firstHeader(value);
  }
  return "";
}

function sendJson(response, status, payload, correlationId, headers = {}) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Correlation-ID", correlationId);
  for (const [name, value] of Object.entries(headers)) {
    response.setHeader(name, value);
  }
  response.end(JSON.stringify(payload));
}

async function readRawBody(
  request,
  {
    tooLargeCode = "CHECKOUT_REQUEST_TOO_LARGE",
    emptyCode = "INVALID_CHECKOUT_REQUEST",
  } = {},
) {
  const declaredLength = Number(header(request, "content-length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
    throw new PaymentsHttpInputError(413, tooLargeCode);
  }
  const chunks = [];
  let total = 0;
  for await (const rawChunk of request) {
    const chunk =
      typeof rawChunk === "string"
        ? Buffer.from(rawChunk)
        : rawChunk instanceof Uint8Array
          ? Buffer.from(rawChunk)
          : null;
    if (!chunk) throw new PaymentsHttpInputError(400, emptyCode);
    total += chunk.length;
    if (total > maxBodyBytes) {
      throw new PaymentsHttpInputError(413, tooLargeCode);
    }
    chunks.push(chunk);
  }
  if (total === 0) {
    throw new PaymentsHttpInputError(400, emptyCode);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(
  request,
  {
    tooLargeCode = "CHECKOUT_REQUEST_TOO_LARGE",
    emptyCode = "INVALID_CHECKOUT_REQUEST",
    invalidCode = "INVALID_CHECKOUT_JSON",
  } = {},
) {
  const rawBody = await readRawBody(request, { tooLargeCode, emptyCode });
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(rawBody);
    return JSON.parse(decoded);
  } catch {
    throw new PaymentsHttpInputError(400, invalidCode);
  }
}

function collectEnvironment(getEnvironmentValue) {
  const keys = [
    "NODE_ENV",
    "MORRO_DATABASE_SCHEMA_MODE",
    "ORDERING_DATABASE_URL",
    "FINANCIAL_DATABASE_URL",
    "COMMERCE_DATABASE_URL",
    "ORDERING_PRICING_CATALOG_JSON",
    "PAYMENTS_STATUS_TOKEN_SECRET",
    "PAYMENTS_HANDOFF_SECRET",
    "PAYMENTS_RETURN_URL_ORIGINS",
    "PAYMENTS_DESTINATION_ID",
    "PAYMENTS_STATUS_TOKEN_TTL_SECONDS",
    "PAYMENTS_PROVIDER_MODE",
    "PAYMENTS_SANDBOX_PROVIDER_BASE_URL",
    "PAYMENTS_SANDBOX_PROVIDER_API_TOKEN",
    "PAYMENTS_SANDBOX_CHECKOUT_ORIGINS",
    "PAYMENTS_PROVIDER_TIMEOUT_MS",
    "PAYMENTS_WEBHOOK_URL",
    "PAYMENTS_SANDBOX_WEBHOOK_SECRET",
    "PAYMENTS_WEBHOOK_TOLERANCE_SECONDS",
  ];
  return Object.freeze(
    Object.fromEntries(
      keys.map((key) => [key, String(getEnvironmentValue(key) ?? "").trim()]),
    ),
  );
}

function configuredWebhookUrl(value, production) {
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      (production && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== sandboxWebhookPath
    ) {
      return "";
    }
    return url.toString();
  } catch {
    return "";
  }
}

function configuredStatusTtl(value) {
  if (!value) return undefined;
  if (!/^[0-9]+$/u.test(value)) {
    throw new Error("PAYMENTS_STATUS_TOKEN_TTL_SECONDS_INVALID");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error("PAYMENTS_STATUS_TOKEN_TTL_SECONDS_INVALID");
  }
  return parsed;
}

const knownStartupConfigurationFailures = new Map([
  [
    "PAYMENTS_RETURN_URL_ORIGINS is required",
    "PAYMENTS_RETURN_URL_ORIGINS_REQUIRED",
  ],
  [
    "PAYMENTS_RETURN_URL_ORIGINS is invalid",
    "PAYMENTS_RETURN_URL_ORIGINS_INVALID",
  ],
  ["ORDERING_DATABASE_URL is required", "ORDERING_DATABASE_URL_REQUIRED"],
  ["FINANCIAL_DATABASE_URL is required", "FINANCIAL_DATABASE_URL_REQUIRED"],
  [
    "MERCADO_PAGO_ACCESS_TOKEN is required",
    "MERCADO_PAGO_ACCESS_TOKEN_REQUIRED",
  ],
  [
    "MERCADO_PAGO_CHECKOUT_ORIGINS is required",
    "MERCADO_PAGO_CHECKOUT_ORIGINS_REQUIRED",
  ],
  [
    "MERCADO_PAGO_CHECKOUT_ORIGINS is invalid",
    "MERCADO_PAGO_CHECKOUT_ORIGINS_INVALID",
  ],
  [
    "MERCADO_PAGO_CHECKOUT_MODE is invalid",
    "MERCADO_PAGO_CHECKOUT_MODE_INVALID",
  ],
  [
    "PAYMENTS_PROVIDER_MODE=mercado_pago is required",
    "PAYMENTS_PROVIDER_MODE_MERCADO_PAGO_REQUIRED",
  ],
  [
    "PAYMENTS_PROVIDER_TIMEOUT_MS is invalid",
    "PAYMENTS_PROVIDER_TIMEOUT_MS_INVALID",
  ],
  ["MERCADO_PAGO_FETCH_UNAVAILABLE", "MERCADO_PAGO_FETCH_UNAVAILABLE"],
]);

function safeStartupErrorToken(value) {
  const token = typeof value === "string" ? value.trim() : "";
  if (/^[A-Z0-9_]{2,120}$/u.test(token)) return token;
  return knownStartupConfigurationFailures.get(token) ?? "";
}

export function safeStartupFailureCode(error, stage = "START") {
  const queue = [error];
  const visited = new Set();
  let inspected = 0;

  while (queue.length > 0 && inspected < 16) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || visited.has(current))
      continue;
    visited.add(current);
    inspected += 1;

    const code = safeStartupErrorToken(current.code);
    if (code) return code;

    const message = safeStartupErrorToken(current.message);
    if (message) return message;

    if (current.cause && typeof current.cause === "object") {
      queue.push(current.cause);
    }
    if (Array.isArray(current.errors)) {
      for (const nested of current.errors.slice(0, 8)) {
        if (nested && typeof nested === "object") queue.push(nested);
      }
    }
  }

  const normalizedStage =
    typeof stage === "string" && /^[A-Z0-9_]{2,64}$/u.test(stage)
      ? stage
      : "START";
  return `PAYMENTS_RUNTIME_${normalizedStage}_FAILED`;
}

function allowedOrigins(value) {
  return new Set(
    value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => new URL(entry).origin),
  );
}

function browserOriginAllowed(request, origins, production) {
  const origin = header(request, "origin");
  if (origin) {
    try {
      return origins.has(new URL(origin).origin);
    } catch {
      return false;
    }
  }
  const referer = header(request, "referer");
  if (referer) {
    try {
      return origins.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }
  return !production;
}

function authorityResponse(status, body, correlationId, headers = {}) {
  return Object.freeze({
    status,
    body: Object.freeze({ ...body }),
    headers: Object.freeze({
      "Cache-Control": "no-store",
      "X-Correlation-ID": correlationId,
      ...headers,
    }),
  });
}

function authorityClientKey(request) {
  const value =
    typeof request.clientIp === "string"
      ? request.clientIp.trim().slice(0, 100)
      : "";
  return value || "unknown";
}

function recordAuthorityAudit(audit, event) {
  try {
    audit(Object.freeze({ ...event }));
  } catch {
    // Capability issuance must not become financial authority through audit delivery.
  }
}

export function createPaymentsCheckoutAuthorityBootstrap({
  allowCommerce,
  destinationId,
  handoffSecret,
  origins,
  production,
  rateLimits,
  audit = () => undefined,
  now = () => Date.now(),
}) {
  const destinationContext = normalizeCheckoutRequestContext({
    requesterKind: "guest_capability",
    actorSubject: "runtime:checkout-authority",
    destinationId,
    tenantId: null,
  });
  if (!destinationContext) {
    throw new Error("PAYMENTS_DESTINATION_ID_REQUIRED");
  }
  if (!(origins instanceof Set) || origins.size === 0) {
    throw new Error("PAYMENTS_RETURN_URL_ORIGINS_REQUIRED");
  }
  if (!rateLimits || typeof rateLimits.consume !== "function") {
    throw new Error("PAYMENTS_RATE_LIMIT_PORT_REQUIRED");
  }

  return Object.freeze({
    async handle(request) {
      const correlationId =
        normalizeCheckoutCorrelationId(
          request.correlationId ?? header(request, "x-correlation-id"),
        ) || "corr_invalid";
      if (String(request.method || "GET").toUpperCase() !== "POST") {
        return authorityResponse(
          405,
          { error: "METHOD_NOT_ALLOWED" },
          correlationId,
        );
      }

      const handoff = normalizeBusinessCheckoutHandoff(request.body);
      if (!handoff) {
        recordAuthorityAudit(audit, {
          action: "checkout.authority",
          result: "denied",
          reason: "invalid_handoff",
          correlationId,
        });
        return authorityResponse(
          400,
          { error: "INVALID_CHECKOUT_REQUEST" },
          correlationId,
        );
      }
      if (!browserOriginAllowed(request, origins, production)) {
        recordAuthorityAudit(audit, {
          action: "checkout.authority",
          result: "denied",
          reason: "cross_origin_request",
          correlationId,
        });
        return authorityResponse(
          403,
          { error: "ORIGIN_DENIED" },
          correlationId,
        );
      }
      let returnOrigin = "";
      try {
        returnOrigin = new URL(handoff.returnUrl).origin;
      } catch {
        returnOrigin = "";
      }
      if (!returnOrigin || !origins.has(returnOrigin)) {
        recordAuthorityAudit(audit, {
          action: "checkout.authority",
          result: "denied",
          reason: "return_url_denied",
          correlationId,
        });
        return authorityResponse(
          400,
          { error: "RETURN_URL_DENIED" },
          correlationId,
        );
      }

      if (
        (await allowCommerce?.(
          destinationContext.destinationId,
          "business",
        )) !== true
      )
        return authorityResponse(
          403,
          { error: "DESTINATION_CAPABILITY_NOT_RELEASED" },
          correlationId,
        );
      const nowMs = Number(now());
      if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
        return authorityResponse(
          503,
          { error: "CHECKOUT_AUTHORITY_UNAVAILABLE" },
          correlationId,
        );
      }
      const rate = await rateLimits.consume({
        bucket: "checkout-create",
        key: `authority:${destinationContext.destinationId}:${authorityClientKey(request)}`,
        limit: authorityRateLimit,
        windowMs: authorityRateWindowMs,
        nowMs,
      });
      if (!rate.allowed) {
        recordAuthorityAudit(audit, {
          action: "checkout.authority",
          result: "denied",
          reason: "rate_limited",
          correlationId,
        });
        return authorityResponse(
          429,
          { error: "RATE_LIMITED" },
          correlationId,
          { "Retry-After": String(rate.retryAfterSeconds) },
        );
      }

      const handoffToken = createCheckoutHandoffCapability(
        handoff,
        {
          destinationId: destinationContext.destinationId,
          tenantId: null,
        },
        handoffSecret,
        { nowEpochSeconds: Math.floor(nowMs / 1_000) },
      );
      if (!handoffToken) {
        recordAuthorityAudit(audit, {
          action: "checkout.authority",
          result: "failure",
          reason: "issuer_unavailable",
          correlationId,
        });
        return authorityResponse(
          503,
          { error: "CHECKOUT_AUTHORITY_UNAVAILABLE" },
          correlationId,
        );
      }

      recordAuthorityAudit(audit, {
        action: "checkout.authority",
        result: "success",
        reason: "issued",
        correlationId,
      });
      return authorityResponse(
        201,
        { data: Object.freeze({ handoffToken }) },
        correlationId,
      );
    },
  });
}

export function createPaymentsCheckoutAuthorizationPort({
  authApi,
  destinationId,
  handoffSecret,
  origins,
  production,
}) {
  return Object.freeze({
    async authorizeCreate(request, handoff) {
      const active = await authApi.resolveSession(request);
      if (active) {
        const mutation = authApi.authorizeMutation(
          request,
          active,
          "checkout.create",
        );
        if (!mutation.allowed) {
          return Object.freeze({
            allowed: false,
            reason:
              mutation.reason === "invalid_csrf"
                ? "invalid_csrf"
                : "cross_origin_request",
          });
        }
        const access = authorizeBusinessAccess(
          active,
          header(request, "x-business-id"),
          { mutation: true },
        );
        if (!access.allowed || !access.businessId) {
          const reason =
            access.reason === "read_only_role"
              ? "read_only_role"
              : access.reason === "invalid_business_id"
                ? "missing_context"
                : access.reason === "business_access_denied"
                  ? "business_access_denied"
                  : "authentication_required";
          return Object.freeze({ allowed: false, reason });
        }
        const context = normalizeCheckoutRequestContext({
          requesterKind: "authenticated",
          actorSubject: active.subject,
          destinationId,
          tenantId: access.businessId,
        });
        return context
          ? Object.freeze({ allowed: true, context })
          : Object.freeze({ allowed: false, reason: "missing_context" });
      }

      const token = header(request, "x-checkout-handoff-token");
      if (!token) {
        return Object.freeze({
          allowed: false,
          reason: "authentication_required",
        });
      }
      const context = verifyCheckoutHandoffCapability(
        token,
        handoff,
        handoffSecret,
      );
      if (!context || context.destinationId !== destinationId) {
        return Object.freeze({
          allowed: false,
          reason: "invalid_guest_capability",
        });
      }
      if (!browserOriginAllowed(request, origins, production)) {
        return Object.freeze({
          allowed: false,
          reason: "cross_origin_request",
        });
      }
      return Object.freeze({ allowed: true, context });
    },
    async authorizeTicketingCreate(request, handoff) {
      const token = header(request, "x-checkout-handoff-token");
      const context = token
        ? verifyTicketingCheckoutHandoffCapability(
            token,
            handoff,
            handoffSecret,
          )
        : null;

      if (
        context?.requesterKind === "guest_capability" &&
        context.destinationId === destinationId
      ) {
        if (!browserOriginAllowed(request, origins, production)) {
          return Object.freeze({
            allowed: false,
            reason: "cross_origin_request",
          });
        }
        return Object.freeze({ allowed: true, context });
      }

      const active = await authApi.resolveSession(request);
      if (!active) {
        return Object.freeze({
          allowed: false,
          reason: token
            ? "invalid_guest_capability"
            : "authentication_required",
        });
      }
      if (isReadOnlyAuthRole(active.role)) {
        return Object.freeze({ allowed: false, reason: "read_only_role" });
      }
      const mutation = authApi.authorizeMutation(
        request,
        active,
        "checkout.create",
      );
      if (!mutation.allowed) {
        return Object.freeze({
          allowed: false,
          reason:
            mutation.reason === "invalid_csrf"
              ? "invalid_csrf"
              : "cross_origin_request",
        });
      }
      if (
        !context ||
        context.requesterKind !== "authenticated" ||
        context.actorSubject !== active.subject ||
        context.destinationId !== destinationId
      ) {
        return Object.freeze({
          allowed: false,
          reason: "invalid_guest_capability",
        });
      }
      if (!browserOriginAllowed(request, origins, production)) {
        return Object.freeze({
          allowed: false,
          reason: "cross_origin_request",
        });
      }
      return Object.freeze({ allowed: true, context });
    },
    async authorizeRestaurantCreate(request, handoff) {
      const token = header(request, "x-checkout-handoff-token");
      const context = token
        ? verifyRestaurantCheckoutHandoffCapability(
            token,
            handoff,
            handoffSecret,
          )
        : null;

      if (
        context?.requesterKind === "guest_capability" &&
        context.destinationId === destinationId &&
        context.tenantId
      ) {
        if (!browserOriginAllowed(request, origins, production)) {
          return Object.freeze({
            allowed: false,
            reason: "cross_origin_request",
          });
        }
        return Object.freeze({ allowed: true, context });
      }

      const active = await authApi.resolveSession(request);
      if (!active) {
        return Object.freeze({
          allowed: false,
          reason: token
            ? "invalid_guest_capability"
            : "authentication_required",
        });
      }
      if (isReadOnlyAuthRole(active.role)) {
        return Object.freeze({ allowed: false, reason: "read_only_role" });
      }
      const mutation = authApi.authorizeMutation(
        request,
        active,
        "checkout.create",
      );
      if (!mutation.allowed) {
        return Object.freeze({
          allowed: false,
          reason:
            mutation.reason === "invalid_csrf"
              ? "invalid_csrf"
              : "cross_origin_request",
        });
      }
      if (
        !context ||
        context.requesterKind !== "authenticated" ||
        context.actorSubject !== active.subject ||
        context.destinationId !== destinationId ||
        !context.tenantId
      ) {
        return Object.freeze({
          allowed: false,
          reason: "invalid_guest_capability",
        });
      }
      const businessAccess = authorizeBusinessAccess(active, context.tenantId, {
        mutation: true,
      });
      if (!businessAccess.allowed || !businessAccess.businessId) {
        return Object.freeze({
          allowed: false,
          reason:
            businessAccess.reason === "read_only_role"
              ? "read_only_role"
              : "business_access_denied",
        });
      }
      if (!browserOriginAllowed(request, origins, production)) {
        return Object.freeze({
          allowed: false,
          reason: "cross_origin_request",
        });
      }
      return Object.freeze({ allowed: true, context });
    },
  });
}

export function createPaymentsRefundAuthorizationPort({
  authApi,
  payments,
  access,
}) {
  return Object.freeze({
    async authorizeRefund(request, paymentId) {
      const active = await authApi.resolveSession(request);
      if (!active) {
        return Object.freeze({
          allowed: false,
          reason: "authentication_required",
        });
      }
      const mutation = authApi.authorizeMutation(
        request,
        active,
        "payment.refund",
      );
      if (!mutation.allowed) {
        return Object.freeze({
          allowed: false,
          reason:
            mutation.reason === "invalid_csrf"
              ? "invalid_csrf"
              : "cross_origin_request",
        });
      }

      const business = authorizeBusinessAccess(
        active,
        header(request, "x-business-id"),
        { mutation: true },
      );
      if (!business.allowed || !business.businessId) {
        const reason =
          business.reason === "read_only_role"
            ? "read_only_role"
            : business.reason === "invalid_business_id"
              ? "missing_context"
              : business.reason === "business_access_denied"
                ? "business_access_denied"
                : "authentication_required";
        return Object.freeze({ allowed: false, reason });
      }

      const payment = await payments.findById(paymentId);
      if (!payment || payment.subject.kind !== "order") {
        return Object.freeze({
          allowed: false,
          reason: "business_access_denied",
        });
      }
      let checkoutAccess;
      try {
        checkoutAccess = await access.findByOrderId(payment.subject.reference);
      } catch {
        return Object.freeze({
          allowed: false,
          reason: "business_access_denied",
        });
      }
      if (
        !checkoutAccess ||
        checkoutAccess.paymentId !== payment.id ||
        !checkoutAccess.tenantId ||
        checkoutAccess.tenantId !== business.businessId
      ) {
        return Object.freeze({
          allowed: false,
          reason: "business_access_denied",
        });
      }
      return Object.freeze({
        allowed: true,
        context: Object.freeze({
          actorSubject: active.subject,
          tenantId: checkoutAccess.tenantId,
        }),
      });
    },
  });
}

export function createPaymentsReconciliationAuthorizationPort({ authApi }) {
  return Object.freeze({
    async authorize(request, action) {
      const active = await authApi.resolveSession(request);
      if (!active) {
        return Object.freeze({
          allowed: false,
          reason: "authentication_required",
        });
      }
      if (!hasAuthCapability(active.role, "financial.reconcile")) {
        return Object.freeze({ allowed: false, reason: "admin_required" });
      }
      if (action !== "reconciliation.read") {
        const mutation = authApi.authorizeMutation(request, active, action);
        if (!mutation.allowed) {
          return Object.freeze({
            allowed: false,
            reason:
              mutation.reason === "invalid_csrf"
                ? "invalid_csrf"
                : "cross_origin_request",
          });
        }
      }
      return Object.freeze({
        allowed: true,
        actorSubject: active.subject,
      });
    },
  });
}

function runtimeAudit(defaultAudit, event) {
  try {
    defaultAudit(Object.freeze({ ...event }));
  } catch {
    // Audit delivery must not expose request internals or mutate the checkout.
  }
}

const safeCheckoutProviderFailureReasons = Object.freeze({
  MERCADO_PAGO_TEST_ACCOUNT_REQUIRED: "test_account_required",
  MERCADO_PAGO_REJECTED: "provider_rejected",
  MERCADO_PAGO_UNAVAILABLE: "provider_unavailable",
  MERCADO_PAGO_INVALID_RESPONSE: "provider_invalid_response",
  MERCADO_PAGO_INVALID_REQUEST: "provider_invalid_request",
});

export function createOrderConfirmingVerifiedPaymentOutcomeService({
  outcomes,
  orders,
  restaurantFulfillment = null,
  clock = systemCheckoutClock,
}) {
  if (!outcomes || typeof outcomes.apply !== "function") {
    throw new Error("PAYMENTS_VERIFIED_OUTCOME_SERVICE_REQUIRED");
  }
  if (
    !orders ||
    typeof orders.findById !== "function" ||
    typeof orders.save !== "function"
  ) {
    throw new Error("PAYMENTS_ORDER_REPOSITORY_REQUIRED");
  }
  if (!clock || typeof clock.now !== "function") {
    throw new Error("PAYMENTS_ORDER_CONFIRMATION_CLOCK_REQUIRED");
  }

  return Object.freeze({
    async apply(event) {
      const outcome = await outcomes.apply(event);
      const payment = outcome?.payment;
      const result = outcome?.result;
      if (
        !payment ||
        !result ||
        payment.subject?.kind !== "order" ||
        payment.status !== "confirmed" ||
        result.kind !== "approved" ||
        result.paymentStatus !== "confirmed"
      ) {
        return outcome;
      }

      const orderId = normalizeOrderId(payment.subject.reference);
      if (
        !orderId ||
        result.orderReference !== orderId ||
        result.paymentId !== payment.id
      ) {
        throw new Error("PAYMENTS_VERIFIED_ORDER_REFERENCE_MISMATCH");
      }

      const order = await orders.findById(orderId);
      if (!order) {
        throw new Error("PAYMENTS_VERIFIED_ORDER_NOT_FOUND");
      }
      let confirmedOrder = order;
      if (order.status !== "payment_confirmed") {
        if (order.status !== "pending_payment") {
          throw new Error("PAYMENTS_VERIFIED_ORDER_STATUS_CONFLICT");
        }

        const currentMs = Date.parse(order.updatedAt);
        const recordedMs = Date.parse(result.recordedAt);
        const clockMs = Date.parse(clock.now());
        if (
          !Number.isFinite(currentMs) ||
          !Number.isFinite(recordedMs) ||
          !Number.isFinite(clockMs)
        ) {
          throw new Error("PAYMENTS_VERIFIED_ORDER_CLOCK_INVALID");
        }
        const updatedAt = new Date(
          Math.max(currentMs + 1, recordedMs, clockMs),
        ).toISOString();
        const proposed = Object.freeze({
          ...order,
          status: "payment_confirmed",
          updatedAt,
        });

        try {
          confirmedOrder = await orders.save(proposed);
        } catch (error) {
          const latest = await orders.findById(orderId);
          if (latest?.status !== "payment_confirmed") {
            throw error;
          }
          confirmedOrder = latest;
        }
      }

      if (confirmedOrder.source.kind === "restaurant_reservation") {
        if (!restaurantFulfillment?.handle) {
          throw new Error("PAYMENTS_RESTAURANT_FULFILLMENT_REQUIRED");
        }
        await restaurantFulfillment.handle({
          order: confirmedOrder,
          payment,
          result,
        });
      }
      return outcome;
    },
  });
}

export function createAuditedCheckoutProvider(provider, audit = () => {}) {
  if (!provider || typeof provider.createCheckout !== "function") {
    throw new Error("PAYMENTS_CHECKOUT_PROVIDER_REQUIRED");
  }
  return Object.freeze({
    async createCheckout(input) {
      try {
        return await provider.createCheckout(input);
      } catch (error) {
        const code =
          error !== null &&
          typeof error === "object" &&
          typeof error.code === "string"
            ? error.code
            : "";
        const reason = safeCheckoutProviderFailureReasons[code];
        if (reason)
          runtimeAudit(audit, {
            action: "checkout.provider",
            result: "failure",
            reason,
          });
        throw error;
      }
    },
  });
}

const financialAdminSummaryMaxWindowMs = 93 * 24 * 60 * 60 * 1000;

function normalizeFinancialAdminSummaryRange(input = {}) {
  const from = new Date(String(input.from ?? ""));
  const to = new Date(String(input.to ?? ""));
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    from.getTime() >= to.getTime() ||
    to.getTime() - from.getTime() > financialAdminSummaryMaxWindowMs
  ) {
    return null;
  }
  return Object.freeze({
    from: from.toISOString(),
    to: to.toISOString(),
  });
}

function safeAggregateNumber(value, code) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized < 0) {
    throw new Error(code);
  }
  return normalized;
}

function createFinancialAdminSummaryReader(pool) {
  return Object.freeze({
    async read(rangeInput) {
      const range = normalizeFinancialAdminSummaryRange(rangeInput);
      if (!range) throw new Error("FINANCIAL_INVALID_ADMIN_SUMMARY_RANGE");
      const params = [new Date(range.from), new Date(range.to)];
      const [paymentRows] = await pool.execute(
        `SELECT status,
                currency,
                COUNT(*) AS payment_count,
                COALESCE(SUM(amount_minor), 0) AS amount_minor
         FROM financial_payments
         WHERE created_at >= ? AND created_at < ?
         GROUP BY status, currency
         ORDER BY status, currency`,
        params,
      );
      const [reconciliationRows] = await pool.execute(
        `SELECT state,
                severity,
                COUNT(*) AS finding_count
         FROM financial_reconciliation_findings
         WHERE last_seen_at >= ? AND last_seen_at < ?
         GROUP BY state, severity
         ORDER BY state, severity`,
        params,
      );
      return Object.freeze({
        period: range,
        payments: Object.freeze(
          paymentRows.map((row) =>
            Object.freeze({
              status: String(row.status),
              currency: String(row.currency),
              count: safeAggregateNumber(
                row.payment_count,
                "FINANCIAL_ADMIN_SUMMARY_COUNT_UNSAFE",
              ),
              amountMinor: safeAggregateNumber(
                row.amount_minor,
                "FINANCIAL_ADMIN_SUMMARY_AMOUNT_UNSAFE",
              ),
            }),
          ),
        ),
        reconciliation: Object.freeze(
          reconciliationRows.map((row) =>
            Object.freeze({
              state: String(row.state),
              severity: String(row.severity),
              count: safeAggregateNumber(
                row.finding_count,
                "FINANCIAL_ADMIN_SUMMARY_FINDING_COUNT_UNSAFE",
              ),
            }),
          ),
        ),
      });
    },
  });
}

// Select the disabled surface before the composite factory can instantiate
// core, card or subscription providers. Never infer this from startup failure.
export function createServerPaymentsPolicy(environment) {
  const disabled = stagingPaymentsDisabled(environment);
  const unavailable = async () => ({ status: "unavailable", data: null });
  const unavailableTenant = async () => ({
    status: "unavailable",
    tenantId: null,
  });
  return Object.freeze({
    createApi(factory, options) {
      if (!disabled) return factory(options);
      return Object.freeze({
        matches: (path) =>
          path === "/api/payments" || path.startsWith("/api/payments/"),
        start: async () => false,
        stop: async () => {},
        adminFindOrder: unavailable,
        adminFindPayment: unavailable,
        adminFindLedger: unavailable,
        adminFinancialSummary: unavailable,
        adminResolvePaymentTenant: unavailableTenant,
        adminResolveFindingTenant: async () => ({
          status: "unavailable",
          tenantId: null,
          paymentId: null,
        }),
        async handle(_request, response) {
          sendJson(
            response,
            503,
            { error: "PAYMENTS_FEATURE_DISABLED" },
            "corr_" + randomUUID(),
          );
        },
      });
    },
    commerceGate: (gate) => (disabled ? async () => false : gate),
    blocksReservation(method, path) {
      return (
        disabled &&
        method === "POST" &&
        (path === "/api/ticketing/v1/reservations" ||
          /^\/api\/commerce\/v1\/restaurants\/[^/]+\/reservations$/u.test(path))
      );
    },
    readiness(ready) {
      return {
        name: "payments-runtime",
        critical: true,
        status: disabled || ready ? "pass" : "fail",
        detail: disabled
          ? "payments-feature-disabled"
          : ready
            ? "payments-runtime-ready"
            : "PAYMENTS_RUNTIME_UNAVAILABLE",
      };
    },
    browserKeys(keys) {
      return disabled
        ? keys.filter((key) => key !== "VITE_MERCADO_PAGO_PUBLIC_KEY")
        : keys;
    },
    browserPolicy(directives) {
      if (!disabled) return directives;
      return directives.map((rule) =>
        rule
          .split(" ")
          .filter(
            (source) =>
              !/^https:\/\/(?:sdk\.mercadopago\.com|http2\.mlstatic\.com|api\.mercadolibre\.com|(?:api|\*)\.mercadopago\.com(?:\.br)?)$/u.test(
                source,
              ),
          )
          .join(" "),
      );
    },
  });
}

export function createPaymentsApi({
  allowCommerce,
  reservationPayable,
  authApi,
  getEnvironmentValue = (key) => process.env[key] ?? "",
  audit = (event) => console.warn(`[payments-audit] ${JSON.stringify(event)}`),
  transport: injectedTransport,
  authorityBootstrapTransport: injectedAuthorityBootstrapTransport,
  webhookTransport: injectedWebhookTransport,
  refundTransport: injectedRefundTransport,
  reconciliationTransport: injectedReconciliationTransport,
  adminRead: injectedAdminRead,
} = {}) {
  const hasInjectedTransport = Boolean(
    injectedTransport ||
    injectedAuthorityBootstrapTransport ||
    injectedWebhookTransport ||
    injectedRefundTransport ||
    injectedReconciliationTransport ||
    injectedAdminRead,
  );
  let runtime = hasInjectedTransport
    ? Object.freeze({
        transport: injectedTransport ?? null,
        authorityBootstrapTransport:
          injectedAuthorityBootstrapTransport ?? null,
        webhookTransport: injectedWebhookTransport ?? null,
        refundTransport: injectedRefundTransport ?? null,
        reconciliationTransport: injectedReconciliationTransport ?? null,
        adminRead: injectedAdminRead ?? null,
        pools: [],
      })
    : null;
  let startAttempted = hasInjectedTransport;
  let started = hasInjectedTransport;

  async function start() {
    if (started || startAttempted) return started;
    startAttempted = true;
    const pools = [];
    let startupStage = "CONFIG";
    try {
      if (!authApi) throw new Error("PAYMENTS_AUTH_API_REQUIRED");
      const environment = collectEnvironment(getEnvironmentValue);
      const returnUrls =
        createCheckoutReturnUrlPolicyFromEnvironment(environment);
      const destinationContext = normalizeCheckoutRequestContext({
        requesterKind: "authenticated",
        actorSubject: "runtime:payments",
        destinationId: environment.PAYMENTS_DESTINATION_ID,
        tenantId: null,
      });
      if (!destinationContext) {
        throw new Error("PAYMENTS_DESTINATION_ID_REQUIRED");
      }
      const statusTtlSeconds = configuredStatusTtl(
        environment.PAYMENTS_STATUS_TOKEN_TTL_SECONDS,
      );
      const webhookUrl = configuredWebhookUrl(
        environment.PAYMENTS_WEBHOOK_URL,
        environment.NODE_ENV === "production",
      );
      if (!webhookUrl) throw new Error("PAYMENTS_WEBHOOK_URL_REQUIRED");
      startupStage = "DATABASE_POOL";
      const orderingPool = createOrderingMySqlPoolFromEnvironment(environment);
      pools.push(orderingPool);
      const financialPool =
        createFinancialMySqlPoolFromEnvironment(environment);
      pools.push(financialPool);
      const commerceServerSpecifier = "@touristic/commerce-server";
      const commerceRuntime = environment.COMMERCE_DATABASE_URL
        ? await import(commerceServerSpecifier)
        : null;
      const commercePool = commerceRuntime
        ? commerceRuntime.createCommerceMySqlPoolFromEnvironment({
            COMMERCE_DATABASE_URL: environment.COMMERCE_DATABASE_URL,
          })
        : null;
      if (commercePool) pools.push(commercePool);
      startupStage = "DATABASE_SCHEMA";
      if (shouldApplyRuntimeSchema(environment)) {
        await Promise.all([
          (async () => {
            await applyOrderingM151Schema(orderingPool);
            await applyOrderingTicketingReservationSchema(orderingPool);
            await applyOrderingRestaurantReservationSchema(orderingPool);
          })(),
          applyFinancialM145Schema(financialPool),
          ...(commercePool && commerceRuntime
            ? [
                commerceRuntime.applyCommerceRestaurantReservationSchema(
                  commercePool,
                ),
              ]
            : []),
        ]);
      }

      startupStage = "APPLICATION";
      const orders = new MySqlOrderRepository(orderingPool);
      const payments = new MySqlPaymentRepository(financialPool);
      const paymentResults = new MySqlVerifiedPaymentResultRepository(
        financialPool,
      );
      const ledger = new MySqlLedgerTransactionRepository(financialPool);
      const checkoutAccess = new MySqlCheckoutAccessRepository(orderingPool);
      const restaurantBindings =
        new MySqlRestaurantReservationOrderBindingRepository(orderingPool);
      const restaurantReservations =
        commercePool && commerceRuntime
          ? new commerceRuntime.MySqlRestaurantReservationRepository(
              commercePool,
            )
          : null;
      const paymentIdempotency = new MySqlPaymentIdempotencyPort(financialPool);
      const identities = createNodeCheckoutIdentityPort();
      const rateLimits = createInMemoryCheckoutRateLimitPort();
      const financialOutcomes = createVerifiedPaymentOutcomeService({
        payments,
        results: paymentResults,
        clock: systemCheckoutClock,
      });
      const outcomes = createOrderConfirmingVerifiedPaymentOutcomeService({
        outcomes: financialOutcomes,
        orders,
        restaurantFulfillment: restaurantReservations
          ? {
              async handle({ order, payment, result }) {
                const binding = await restaurantBindings.findByOrderId(
                  order.id,
                );
                if (
                  !binding ||
                  binding.reservationReference !== order.source.reference ||
                  result.orderReference !== order.id ||
                  result.paymentId !== payment.id
                ) {
                  throw new Error(
                    "PAYMENTS_RESTAURANT_VERIFIED_BINDING_CONFLICT",
                  );
                }
                await restaurantReservations.confirmFromVerifiedPayment({
                  reservationId: binding.reservationReference,
                  businessId: binding.businessId,
                  orderId: order.id,
                  paymentId: payment.id,
                  confirmedAt: result.recordedAt,
                  actorReference: "financial_verified_outcome",
                });
              },
            }
          : null,
        clock: systemCheckoutClock,
      });
      const accounting = createVerifiedPaymentAccountingService({
        ledger,
        results: paymentResults,
      });
      const application = createProviderNeutralCheckoutApplicationService({
        orders,
        payments,
        paymentIdempotency,
        identities,
        clock: systemCheckoutClock,
        pricing: createOrderPricingAuthorityFromEnvironment(environment),
      });
      const ticketingApplication = createTicketingCheckoutApplicationService({
        orders,
        bindings: new MySqlTicketingOrderBindingRepository(orderingPool),
        payments,
        paymentIdempotency,
        identities,
      });
      const restaurantApplication = restaurantReservations
        ? createRestaurantCheckoutApplicationService({
            orders,
            bindings: restaurantBindings,
            payments,
            paymentIdempotency,
            identities,
          })
        : null;
      const origins = allowedOrigins(environment.PAYMENTS_RETURN_URL_ORIGINS);
      const authorityBootstrapTransport =
        createPaymentsCheckoutAuthorityBootstrap({
          allowCommerce,
          destinationId: destinationContext.destinationId,
          handoffSecret: environment.PAYMENTS_HANDOFF_SECRET,
          origins,
          production: environment.NODE_ENV === "production",
          rateLimits,
          audit: (event) => runtimeAudit(audit, event),
        });
      startupStage = "CHECKOUT_PROVIDER";
      const transport = new CheckoutHttpTransport({
        allowCommerce,
        reservationPayable,
        application,
        ticketingApplication,
        ...(restaurantApplication ? { restaurantApplication } : {}),
        orders,
        payments,
        paymentResults,
        access: checkoutAccess,
        provider: createAuditedCheckoutProvider(
          createSandboxCheckoutProviderFromEnvironment(environment),
          audit,
        ),
        webhookUrl,
        authorization: createPaymentsCheckoutAuthorizationPort({
          authApi,
          destinationId: destinationContext.destinationId,
          handoffSecret: environment.PAYMENTS_HANDOFF_SECRET,
          origins,
          production: environment.NODE_ENV === "production",
        }),
        returnUrls,
        statusCapabilities: createCheckoutStatusCapability(
          environment.PAYMENTS_STATUS_TOKEN_SECRET,
        ),
        rateLimits,
        audit: {
          record(event) {
            runtimeAudit(audit, event);
            return Promise.resolve();
          },
        },
        clock: systemCheckoutClock,
        ...(statusTtlSeconds === undefined ? {} : { statusTtlSeconds }),
      });
      startupStage = "RECONCILIATION_PROVIDER";
      const reconciliationRepository =
        new MySqlFinancialReconciliationRepository(financialPool);
      const reconciliationApplication = createReconciliationApplicationService({
        payments,
        results: paymentResults,
        ledger,
        provider:
          createSandboxReconciliationProviderFromEnvironment(environment),
        reconciliation: reconciliationRepository,
        clock: systemCheckoutClock,
      });
      const reconciliationTransport = new ReconciliationHttpTransport({
        application: reconciliationApplication,
        authorization: createPaymentsReconciliationAuthorizationPort({
          authApi,
        }),
        rateLimits: {
          consume(input) {
            return rateLimits.consume(input);
          },
        },
        audit: {
          record(event) {
            runtimeAudit(audit, event);
            return Promise.resolve();
          },
        },
        clock: systemCheckoutClock,
      });
      startupStage = "REFUND_PROVIDER";
      const refundApplication = createRefundApplicationService({
        payments,
        results: paymentResults,
        ledger,
        refunds: new MySqlRefundRequestRepository(financialPool),
        provider: createSandboxRefundProviderFromEnvironment(environment),
        clock: systemCheckoutClock,
      });
      const refundTransport = new RefundHttpTransport({
        application: refundApplication,
        authorization: createPaymentsRefundAuthorizationPort({
          authApi,
          payments,
          access: checkoutAccess,
        }),
        rateLimits: {
          consume(input) {
            return rateLimits.consume(input);
          },
        },
        audit: {
          record(event) {
            runtimeAudit(audit, event);
            return Promise.resolve();
          },
        },
        clock: systemCheckoutClock,
      });
      startupStage = "WEBHOOK_PROVIDER";
      const webhookTransport = new FinancialWebhookHttpTransport({
        verifier: createSandboxWebhookVerifierFromEnvironment(environment),
        events: new MySqlProviderWebhookEventRepository(financialPool),
        payments,
        outcomes,
        accounting,
        audit: {
          record(event) {
            runtimeAudit(audit, event);
            return Promise.resolve();
          },
        },
        clock: systemCheckoutClock,
      });
      startupStage = "FINALIZE";
      runtime = Object.freeze({
        transport,
        authorityBootstrapTransport,
        webhookTransport,
        refundTransport,
        reconciliationTransport,
        adminRead: Object.freeze({
          orders,
          payments,
          ledger,
          checkoutAccess,
          reconciliation: reconciliationRepository,
          summary: createFinancialAdminSummaryReader(financialPool),
        }),
        pools,
      });
      started = true;
      runtimeAudit(audit, {
        action: "checkout.runtime",
        result: "success",
        reason: "ready",
      });
      return true;
    } catch (error) {
      await Promise.allSettled(pools.map((pool) => pool.end()));
      runtime = null;
      startAttempted = false;
      runtimeAudit(audit, {
        action: "checkout.runtime",
        result: "failure",
        reason: safeStartupFailureCode(error, startupStage),
      });
      return false;
    }
  }

  async function stop() {
    const pools = runtime?.pools ?? [];
    runtime = null;
    started = false;
    await Promise.allSettled(pools.map((pool) => pool.end()));
  }

  async function adminFindOrder(orderIdInput) {
    const orderId = normalizeOrderId(orderIdInput);
    if (!orderId) {
      return Object.freeze({ status: "invalid", data: null });
    }
    const repository = runtime?.adminRead?.orders;
    if (!repository) {
      return Object.freeze({ status: "unavailable", data: null });
    }
    try {
      const order = await repository.findById(orderId);
      return Object.freeze({
        status: order ? "found" : "not_found",
        data: order,
      });
    } catch {
      return Object.freeze({ status: "unavailable", data: null });
    }
  }

  async function adminFindPayment(paymentIdInput) {
    const paymentId = normalizePaymentId(paymentIdInput);
    if (!paymentId) {
      return Object.freeze({ status: "invalid", data: null });
    }
    const repository = runtime?.adminRead?.payments;
    if (!repository) {
      return Object.freeze({ status: "unavailable", data: null });
    }
    try {
      const payment = await repository.findById(paymentId);
      return Object.freeze({
        status: payment ? "found" : "not_found",
        data: payment,
      });
    } catch {
      return Object.freeze({ status: "unavailable", data: null });
    }
  }

  async function adminResolvePaymentTenant(paymentIdInput) {
    const paymentId = normalizePaymentId(paymentIdInput);
    if (!paymentId) {
      return Object.freeze({ status: "invalid", tenantId: null });
    }
    const paymentRepository = runtime?.adminRead?.payments;
    const accessRepository = runtime?.adminRead?.checkoutAccess;
    if (!paymentRepository || !accessRepository) {
      return Object.freeze({ status: "unavailable", tenantId: null });
    }
    try {
      const payment = await paymentRepository.findById(paymentId);
      if (!payment || payment.subject?.kind !== "order") {
        return Object.freeze({ status: "not_found", tenantId: null });
      }
      const access = await accessRepository.findByOrderId(
        payment.subject.reference,
      );
      if (
        !access ||
        access.paymentId !== payment.id ||
        typeof access.tenantId !== "string" ||
        !access.tenantId.trim()
      ) {
        return Object.freeze({ status: "not_found", tenantId: null });
      }
      return Object.freeze({
        status: "found",
        tenantId: access.tenantId.trim(),
      });
    } catch {
      return Object.freeze({ status: "unavailable", tenantId: null });
    }
  }

  async function adminResolveFindingTenant(findingIdInput) {
    const findingId = normalizeReconciliationFindingId(findingIdInput);
    if (!findingId) {
      return Object.freeze({
        status: "invalid",
        tenantId: null,
        paymentId: null,
      });
    }
    const repository = runtime?.adminRead?.reconciliation;
    if (!repository || typeof repository.findById !== "function") {
      return Object.freeze({
        status: "unavailable",
        tenantId: null,
        paymentId: null,
      });
    }
    try {
      const finding = await repository.findById(findingId);
      if (!finding) {
        return Object.freeze({
          status: "not_found",
          tenantId: null,
          paymentId: null,
        });
      }
      const tenant = await adminResolvePaymentTenant(finding.paymentId);
      return Object.freeze({
        status: tenant.status,
        tenantId: tenant.tenantId,
        paymentId: finding.paymentId,
      });
    } catch {
      return Object.freeze({
        status: "unavailable",
        tenantId: null,
        paymentId: null,
      });
    }
  }

  async function adminFinancialSummary(input) {
    const range = normalizeFinancialAdminSummaryRange(input);
    if (!range) {
      return Object.freeze({ status: "invalid", data: null });
    }
    const reader = runtime?.adminRead?.summary;
    if (!reader || typeof reader.read !== "function") {
      return Object.freeze({ status: "unavailable", data: null });
    }
    try {
      const data = await reader.read(range);
      return Object.freeze({ status: "found", data });
    } catch {
      return Object.freeze({ status: "unavailable", data: null });
    }
  }

  async function adminFindLedger(externalKeyInput) {
    const externalKey =
      typeof externalKeyInput === "string" ? externalKeyInput.trim() : "";
    if (!externalKey || externalKey.length > 160) {
      return Object.freeze({ status: "invalid", data: null });
    }
    const repository = runtime?.adminRead?.ledger;
    if (!repository) {
      return Object.freeze({ status: "unavailable", data: null });
    }
    try {
      const transaction = await repository.findByExternalKey(externalKey);
      return Object.freeze({
        status: transaction ? "found" : "not_found",
        data: transaction,
      });
    } catch (error) {
      const invalid =
        error instanceof Error &&
        error.message === "FINANCIAL_INVALID_LEDGER_EXTERNAL_KEY";
      return Object.freeze({
        status: invalid ? "invalid" : "unavailable",
        data: null,
      });
    }
  }

  return Object.freeze({
    matches(pathname) {
      return (
        pathname === sandboxWebhookPath ||
        pathname === checkoutAuthorityPath ||
        pathname === checkoutPrefix ||
        pathname.startsWith(checkoutPrefix + "/") ||
        pathname.startsWith(refundHttpPrefix + "/") ||
        pathname.startsWith(reconciliationHttpPrefix + "/")
      );
    },
    start,
    stop,
    adminFindOrder,
    adminFindPayment,
    adminResolvePaymentTenant,
    adminResolveFindingTenant,
    adminFinancialSummary,
    adminFindLedger,
    async handle(request, response, requestUrl) {
      const correlationId =
        normalizeCheckoutCorrelationId(header(request, "x-correlation-id")) ||
        "corr_" + randomUUID();
      const authorityRequest = requestUrl.pathname === checkoutAuthorityPath;
      const webhookRequest = requestUrl.pathname === sandboxWebhookPath;
      const refundRequest =
        requestUrl.pathname.startsWith(refundHttpPrefix + "/") &&
        requestUrl.pathname.endsWith("/refunds");
      const reconciliationRequest = requestUrl.pathname.startsWith(
        reconciliationHttpPrefix + "/",
      );
      const unavailableCode = authorityRequest
        ? "CHECKOUT_AUTHORITY_UNAVAILABLE"
        : webhookRequest
          ? "WEBHOOK_UNAVAILABLE"
          : refundRequest
            ? "REFUND_UNAVAILABLE"
            : reconciliationRequest
              ? "RECONCILIATION_UNAVAILABLE"
              : "CHECKOUT_UNAVAILABLE";

      if (!runtime) {
        sendJson(response, 503, { error: unavailableCode }, correlationId);
        return;
      }

      const method = String(request.method || "GET").toUpperCase();
      let body;
      let rawBody = new Uint8Array();
      if (
        method === "POST" &&
        (authorityRequest ||
          requestUrl.pathname === checkoutPrefix ||
          webhookRequest ||
          refundRequest ||
          reconciliationRequest)
      ) {
        const contentType = header(request, "content-type")
          .split(";", 1)[0]
          .toLowerCase();
        if (contentType !== "application/json") {
          sendJson(
            response,
            415,
            { error: "UNSUPPORTED_MEDIA_TYPE" },
            correlationId,
          );
          return;
        }
        try {
          if (webhookRequest) {
            rawBody = await readRawBody(request, {
              tooLargeCode: "WEBHOOK_REQUEST_TOO_LARGE",
              emptyCode: "INVALID_WEBHOOK_REQUEST",
            });
          } else if (refundRequest) {
            body = await readJsonBody(request, {
              tooLargeCode: "REFUND_REQUEST_TOO_LARGE",
              emptyCode: "INVALID_REFUND_REQUEST",
              invalidCode: "INVALID_REFUND_JSON",
            });
          } else if (reconciliationRequest) {
            body = await readJsonBody(request, {
              tooLargeCode: "RECONCILIATION_REQUEST_TOO_LARGE",
              emptyCode: "INVALID_RECONCILIATION_REQUEST",
              invalidCode: "INVALID_RECONCILIATION_JSON",
            });
          } else if (authorityRequest) {
            body = await readJsonBody(request, {
              tooLargeCode: "AUTHORITY_REQUEST_TOO_LARGE",
              emptyCode: "INVALID_AUTHORITY_REQUEST",
              invalidCode: "INVALID_AUTHORITY_JSON",
            });
          } else {
            body = await readJsonBody(request);
          }
        } catch (error) {
          if (error instanceof PaymentsHttpInputError) {
            sendJson(
              response,
              error.status,
              { error: error.code },
              correlationId,
            );
            return;
          }
          sendJson(
            response,
            400,
            {
              error: authorityRequest
                ? "INVALID_AUTHORITY_REQUEST"
                : webhookRequest
                  ? "INVALID_WEBHOOK_REQUEST"
                  : refundRequest
                    ? "INVALID_REFUND_REQUEST"
                    : reconciliationRequest
                      ? "INVALID_RECONCILIATION_REQUEST"
                      : "INVALID_CHECKOUT_REQUEST",
            },
            correlationId,
          );
          return;
        }
      }

      const selectedTransport = authorityRequest
        ? runtime.authorityBootstrapTransport
        : webhookRequest
          ? runtime.webhookTransport
          : refundRequest
            ? runtime.refundTransport
            : reconciliationRequest
              ? runtime.reconciliationTransport
              : runtime.transport;
      if (!selectedTransport) {
        sendJson(response, 503, { error: unavailableCode }, correlationId);
        return;
      }

      try {
        const result = webhookRequest
          ? await selectedTransport.handle({
              method,
              pathname: requestUrl.pathname,
              headers: request.headers ?? {},
              rawBody,
              correlationId,
            })
          : await selectedTransport.handle({
              method,
              pathname: requestUrl.pathname,
              headers: request.headers ?? {},
              body,
              clientIp: request.socket?.remoteAddress,
              correlationId,
            });
        sendJson(
          response,
          result.status,
          result.body,
          correlationId,
          result.headers,
        );
      } catch {
        runtimeAudit(audit, {
          action: authorityRequest
            ? "checkout.authority.http"
            : webhookRequest
              ? "webhook.http"
              : refundRequest
                ? "payment.refund.http"
                : reconciliationRequest
                  ? "reconciliation.http"
                  : "checkout.http",
          result: "failure",
          reason: "unhandled_transport_failure",
          correlationId,
        });
        sendJson(response, 503, { error: unavailableCode }, correlationId);
      }
    },
  });
}
