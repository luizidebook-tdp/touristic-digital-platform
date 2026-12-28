import { shouldApplyRuntimeSchema } from "./database-schema-mode.mjs";
import { randomUUID } from "node:crypto";
import {
  capabilitiesForRole,
  hasAuthCapability,
  isPlatformWideAuthRole,
  isReadOnlyAuthRole,
} from "@touristic/auth";

import {
  MySqlCrmCommerceCustomerRepository,
  applyCrmCommerceSchema,
  createCrmMySqlPoolFromEnvironment,
} from "@touristic/crm-server";
import { normalizeTicketingCheckoutHandoff } from "@touristic/ordering/ticketing-checkout";
import { previewAdmissionCart } from "@touristic/business";
import {
  createTicketingReservationOrderApplicationService,
  quoteTicketingCart,
} from "@touristic/ordering/ticketing-reservation";
import {
  MySqlOrderRepository,
  MySqlTicketingOrderBindingRepository,
  applyOrderingTicketingReservationSchema,
  createNodeCheckoutIdentityPort,
  createOrderingMySqlPoolFromEnvironment,
  createTicketingCheckoutHandoffCapability,
  systemCheckoutClock,
} from "@touristic/ordering-server";
import {
  MySqlPaymentRepository,
  MySqlVerifiedPaymentResultFeed,
  MySqlVerifiedPaymentResultRepository,
  createFinancialMySqlPoolFromEnvironment,
} from "@touristic/financial-server";

const ticketingHttpPrefix = "/api/ticketing/v1";
const maxBodyBytes = 32 * 1024;
const auditStringMaxLength = 256;
const auditReasonPattern = /^[A-Za-z0-9_.:-]{1,160}$/u;
const sensitiveAuditKeyPattern =
  /(?:authorization|cookie|password|secret|token|session|signature|card|security.?code|cpf|document|email|phone|prompt|query.?string|access.?key|refresh.?key)/iu;

class TicketingHttpInputError extends Error {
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

function sendJson(response, result, fallbackCorrelationId) {
  const correlationId =
    result.headers?.["X-Correlation-ID"] || fallbackCorrelationId;
  response.statusCode = result.status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Correlation-ID", correlationId);
  for (const [name, value] of Object.entries(result.headers ?? {})) {
    response.setHeader(name, value);
  }
  response.end(JSON.stringify(result.body));
}

async function readJsonBody(request) {
  const declared = Number(header(request, "content-length") || "0");
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    throw new TicketingHttpInputError(413, "TICKETING_REQUEST_TOO_LARGE");
  }
  const chunks = [];
  let total = 0;
  for await (const raw of request) {
    const chunk =
      typeof raw === "string"
        ? Buffer.from(raw)
        : raw instanceof Uint8Array
          ? Buffer.from(raw)
          : null;
    if (!chunk)
      throw new TicketingHttpInputError(400, "INVALID_TICKETING_REQUEST");
    total += chunk.length;
    if (total > maxBodyBytes) {
      throw new TicketingHttpInputError(413, "TICKETING_REQUEST_TOO_LARGE");
    }
    chunks.push(chunk);
  }
  if (total === 0)
    throw new TicketingHttpInputError(400, "INVALID_TICKETING_REQUEST");
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new TicketingHttpInputError(400, "INVALID_TICKETING_JSON");
  }
}

function collectEnvironment(getEnvironmentValue) {
  const keys = [
    "RENDER_SERVICE_NAME",
    "TICKETING_FEATURE_ENABLED",
    "MORRO_DATABASE_SCHEMA_MODE",
    "TICKETING_DATABASE_URL",
    "TICKETING_SIGNING_SECRET",
    "TICKETING_OFFLINE_PROVISIONING_SECRET",
    "TICKETING_FINANCIAL_POLL_INTERVAL_MS",
    "ORDERING_DATABASE_URL",
    "FINANCIAL_DATABASE_URL",
    "PAYMENTS_HANDOFF_SECRET",
    "PAYMENTS_DESTINATION_ID",
    "CRM_DATABASE_URL",
  ];
  return Object.freeze(
    Object.fromEntries(
      keys.map((key) => [key, String(getEnvironmentValue(key) ?? "").trim()]),
    ),
  );
}

function featureEnabled(value) {
  if (!value || value === "false") return false;
  if (value === "true") return true;
  throw new Error("TICKETING_FEATURE_ENABLED_INVALID");
}

function pollInterval(value) {
  if (!value) return 1_000;
  if (!/^[0-9]+$/u.test(value)) {
    throw new Error("TICKETING_FINANCIAL_POLL_INTERVAL_MS_INVALID");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 500 || parsed > 60_000) {
    throw new Error("TICKETING_FINANCIAL_POLL_INTERVAL_MS_INVALID");
  }
  return parsed;
}

function sanitizeAuditValue(key, value, depth = 0) {
  if (sensitiveAuditKeyPattern.test(key)) return "[REDACTED]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    const bounded = value
      .replace(/[\u0000-\u001f\u007f]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, auditStringMaxLength);
    if (key.toLowerCase() === "reason" && !auditReasonPattern.test(bounded)) {
      return "redacted_failure_detail";
    }
    return bounded;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 3) return "[REDACTED_COMPLEX_VALUE]";
  if (Array.isArray(value)) {
    return value
      .slice(0, 20)
      .map((item) => sanitizeAuditValue(key, item, depth + 1));
  }
  if (typeof value === "object") {
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value)
          .slice(0, 50)
          .map(([nestedKey, nestedValue]) => [
            nestedKey.slice(0, 160),
            sanitizeAuditValue(nestedKey, nestedValue, depth + 1),
          ]),
      ),
    );
  }
  return String(value).slice(0, auditStringMaxLength);
}

function sanitizeAuditEvent(event) {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(event ?? {}).map(([key, value]) => [
        key.slice(0, 160),
        sanitizeAuditValue(key, value),
      ]),
    ),
  );
}

function auditSafely(audit, event) {
  try {
    audit(sanitizeAuditEvent(event));
  } catch {
    // Audit delivery cannot change Ticketing authority.
  }
}

function syncErrorCode(error) {
  const raw =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : error instanceof Error
        ? error.name
        : "CRM_SYNC_FAILED";
  return /^[A-Za-z0-9_.:-]{1,160}$/u.test(raw) ? raw : "CRM_SYNC_FAILED";
}

const ticketingFinancialStages = new Set([
  "cursor_load",
  "feed_list_after",
  "fulfillment_handle",
  "refund_handle",
  "cursor_save",
]);
const ticketingFinancialCodes = new Set([
  "ER_NO_SUCH_TABLE",
  "ER_BAD_FIELD_ERROR",
  "ER_TABLEACCESS_DENIED_ERROR",
  "ER_DBACCESS_DENIED_ERROR",
  "ER_ACCESS_DENIED_ERROR",
  "ER_BAD_DB_ERROR",
  "ER_PARSE_ERROR",
  "ER_WRONG_ARGUMENTS",
  "ER_LOCK_DEADLOCK",
  "ER_LOCK_WAIT_TIMEOUT",
  "ER_DUP_ENTRY",
  "ER_BAD_NULL_ERROR",
  "ER_DATA_TOO_LONG",
  "ER_TRUNCATED_WRONG_VALUE",
  "ER_NO_DEFAULT_FOR_FIELD",
  "PROTOCOL_CONNECTION_LOST",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "TICKETING_FINANCIAL_CURSOR_INVALID",
  "FINANCIAL_INVALID_DB_TIMESTAMP",
  "FINANCIAL_INVALID_PERSISTED_PAYMENT_RESULT",
  "UNKNOWN_FAILURE",
]);

export function sanitizeTicketingFinancialFailure(error) {
  try {
    const source = error && typeof error === "object" ? error : {};
    const stage = source.stage;
    const code = source.diagnosticCode;

    return Object.freeze({
      stage:
        typeof stage === "string" && ticketingFinancialStages.has(stage)
          ? stage
          : "unclassified",
      code:
        typeof code === "string" && ticketingFinancialCodes.has(code)
          ? code
          : "UNKNOWN_FAILURE",
    });
  } catch {
    return Object.freeze({ stage: "unclassified", code: "UNKNOWN_FAILURE" });
  }
}

const ticketingStartupStages = new Set([
  "preflight",
  "module_load",
  "credential_validation",
  "database_pool",
  "ticketing_schema",
  "ordering_schema",
  "financial_payment_probe",
  "financial_result_probe",
  "crm_bridge",
  "service_setup",
  "financial_drain",
]);
const ticketingStartupCodes = new Set([
  ...ticketingFinancialCodes,
  "ER_DUP_KEYNAME",
  "ER_CANNOT_ADD_FOREIGN",
  "ER_FK_DUP_NAME",
  "ER_TABLE_EXISTS_ERROR",
  "ER_SPECIFIC_ACCESS_DENIED_ERROR",
  "TICKETING_AUTH_API_REQUIRED",
  "TICKETING_FEATURE_ENABLED_INVALID",
  "TICKETING_SIGNING_SECRET_REQUIRED",
  "TICKETING_OFFLINE_PROVISIONING_SECRET_REQUIRED",
  "PAYMENTS_HANDOFF_SECRET_REQUIRED",
  "PAYMENTS_DESTINATION_ID_REQUIRED",
  "MORRO_DATABASE_SCHEMA_MODE_INVALID",
  "STAGING_ORDERING_READBACK_POOL_INVALID",
  "STAGING_ORDERING_DB_IDENTITY_MISMATCH",
  "STAGING_ORDERING_SCHEMA_INCOMPLETE",
  "STAGING_ORDERING_SOURCE_KIND_DRIFT",
  "STAGING_ORDERING_FOREIGN_KEY_DRIFT",
  "STAGING_ORDERING_BINDING_KEYS_DRIFT",
]);
// Fixed MySQL errno mappings preserve failure type while redacting raw
// messages, SQL, credentials and any untrusted driver-specific fields.
const ticketingStartupErrnoCodes = new Map([
  [1044, "ER_DBACCESS_DENIED_ERROR"],
  [1045, "ER_ACCESS_DENIED_ERROR"],
  [1048, "ER_BAD_NULL_ERROR"],
  [1049, "ER_BAD_DB_ERROR"],
  [1054, "ER_BAD_FIELD_ERROR"],
  [1062, "ER_DUP_ENTRY"],
  [1064, "ER_PARSE_ERROR"],
  [1142, "ER_TABLEACCESS_DENIED_ERROR"],
  [1146, "ER_NO_SUCH_TABLE"],
  [1205, "ER_LOCK_WAIT_TIMEOUT"],
  [1213, "ER_LOCK_DEADLOCK"],
  [1364, "ER_NO_DEFAULT_FOR_FIELD"],
  [1406, "ER_DATA_TOO_LONG"],
]);
const ticketingStartupErrorClassCodes = new Map([
  ["TypeError", "TICKETING_STARTUP_TYPE_ERROR"],
  ["RangeError", "TICKETING_STARTUP_RANGE_ERROR"],
]);
export function sanitizeTicketingStartupFailure(error, stage) {
  let code = "UNKNOWN_FAILURE";
  try {
    const rawCode = error && typeof error === "object" ? error.code : null;
    const rawMessage = error instanceof Error ? error.message : null;
    const rawErrno = error && typeof error === "object" ? error.errno : null;
    const rawName = error instanceof Error ? error.name : null;
    if (typeof rawCode === "string" && ticketingStartupCodes.has(rawCode)) {
      code = rawCode;
    } else if (
      typeof rawMessage === "string" &&
      ticketingStartupCodes.has(rawMessage)
    ) {
      code = rawMessage;
    } else if (
      Number.isSafeInteger(rawErrno) &&
      ticketingStartupErrnoCodes.has(rawErrno)
    ) {
      code = ticketingStartupErrnoCodes.get(rawErrno);
    } else if (
      (typeof rawCode === "string" && /^ER_[A-Z0-9_]{1,100}$/u.test(rawCode)) ||
      (Number.isSafeInteger(rawErrno) && rawErrno > 0 && rawErrno < 100000)
    ) {
      code = "TICKETING_STARTUP_UNMAPPED_DB_ERROR";
    } else if (ticketingStartupErrorClassCodes.has(rawName)) {
      code = ticketingStartupErrorClassCodes.get(rawName);
    }
  } catch {
    // Hostile error/proxy access is never logged.
  }
  return Object.freeze({
    stage: ticketingStartupStages.has(stage) ? stage : "unclassified",
    code,
  });
}

// Preserve the first rejection selected by Promise.all: later concurrent
// failures must never relabel its code with a different operation.
export function createTicketingStartupFailureTracker() {
  let firstFailureStage = null;
  return Object.freeze({
    track(promise, stage) {
      return Promise.resolve(promise).catch((error) => {
        if (firstFailureStage === null) firstFailureStage = stage;
        throw error;
      });
    },
    get firstFailureStage() {
      return firstFailureStage;
    },
  });
}
const stagingOrderingIdentity = Object.freeze({
  database: "morro_ordering_staging",
  user: "morro_ordering",
});
const stagingOrderingSourceEnum =
  "enum('business_onboarding','ticketing_reservation','restaurant_reservation')";
const stagingOrderingRequiredBindingColumns = new Map([
  ["reservation_reference", "varchar(120)"],
  ["order_id", "varchar(120)"],
  ["product_reference", "varchar(120)"],
  ["quantity", "smallint unsigned"],
  ["amount_minor", "bigint unsigned"],
  ["currency", "char(3)"],
  ["pricing_version", "varchar(80)"],
  ["bound_at", "datetime(3)"],
]);

export function isStagingOrderingSchemaReadbackService(serviceName) {
  return String(serviceName ?? "").trim() === "morro-digital-v2-staging";
}

// Staging predeploy is the schema writer; the runtime must prove the
// immutable target and its relationships, never repeat DDL during rollout.
export async function verifyStagingOrderingTicketingSchema(pool) {
  if (!pool || typeof pool.query !== "function") {
    throw new Error("STAGING_ORDERING_READBACK_POOL_INVALID");
  }
  const [identities] = await pool.query(
    "SELECT DATABASE() AS database_name, SUBSTRING_INDEX(CURRENT_USER(), '@', 1) AS user_name",
  );
  if (
    !Array.isArray(identities) ||
    identities.length !== 1 ||
    identities[0]?.database_name !== stagingOrderingIdentity.database ||
    identities[0]?.user_name !== stagingOrderingIdentity.user
  ) {
    throw new Error("STAGING_ORDERING_DB_IDENTITY_MISMATCH");
  }
  const [columns] = await pool.query(
    [
      "SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type",
      "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()",
      "AND ((TABLE_NAME = 'ordering_orders' AND COLUMN_NAME = 'source_kind')",
      "OR TABLE_NAME = 'ordering_ticketing_reservation_bindings')",
    ].join(" "),
  );
  if (!Array.isArray(columns)) {
    throw new Error("STAGING_ORDERING_SCHEMA_INCOMPLETE");
  }
  const sourceColumns = columns.filter(
    (row) =>
      row?.table_name === "ordering_orders" &&
      row?.column_name === "source_kind",
  );
  if (
    sourceColumns.length !== 1 ||
    sourceColumns[0].column_type !== stagingOrderingSourceEnum
  ) {
    throw new Error("STAGING_ORDERING_SOURCE_KIND_DRIFT");
  }
  for (const [name, type] of stagingOrderingRequiredBindingColumns) {
    const matches = columns.filter(
      (row) =>
        row?.table_name === "ordering_ticketing_reservation_bindings" &&
        row?.column_name === name,
    );
    if (matches.length !== 1 || matches[0].column_type !== type) {
      throw new Error("STAGING_ORDERING_SCHEMA_INCOMPLETE");
    }
  }
  const [foreignKeys] = await pool.query(
    [
      "SELECT CONSTRAINT_NAME AS constraint_name, COLUMN_NAME AS column_name,",
      "REFERENCED_TABLE_SCHEMA AS referenced_schema, REFERENCED_TABLE_NAME AS referenced_table,",
      "REFERENCED_COLUMN_NAME AS referenced_column",
      "FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE()",
      "AND TABLE_NAME = 'ordering_ticketing_reservation_bindings' AND COLUMN_NAME = 'order_id'",
      "AND REFERENCED_TABLE_NAME IS NOT NULL",
    ].join(" "),
  );
  if (
    !Array.isArray(foreignKeys) ||
    foreignKeys.length !== 1 ||
    foreignKeys[0]?.constraint_name !== "fk_ordering_ticketing_order" ||
    foreignKeys[0]?.column_name !== "order_id" ||
    foreignKeys[0]?.referenced_schema !== stagingOrderingIdentity.database ||
    foreignKeys[0]?.referenced_table !== "ordering_orders" ||
    foreignKeys[0]?.referenced_column !== "order_id"
  ) {
    throw new Error("STAGING_ORDERING_FOREIGN_KEY_DRIFT");
  }
  // Replay semantics depend on exact singleton keys, not merely column presence.
  const [bindingKeys] = await pool.query(
    [
      "SELECT tc.CONSTRAINT_NAME AS constraint_name, tc.CONSTRAINT_TYPE AS constraint_type,",
      "kcu.COLUMN_NAME AS column_name, kcu.ORDINAL_POSITION AS ordinal_position",
      "FROM information_schema.TABLE_CONSTRAINTS AS tc",
      "JOIN information_schema.KEY_COLUMN_USAGE AS kcu",
      "ON tc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA",
      "AND tc.TABLE_SCHEMA = kcu.TABLE_SCHEMA AND tc.TABLE_NAME = kcu.TABLE_NAME",
      "AND tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME",
      "WHERE tc.TABLE_SCHEMA = DATABASE()",
      "AND tc.TABLE_NAME = 'ordering_ticketing_reservation_bindings'",
      "AND tc.CONSTRAINT_TYPE IN ('PRIMARY KEY', 'UNIQUE')",
    ].join(" "),
  );
  if (!Array.isArray(bindingKeys)) {
    throw new Error("STAGING_ORDERING_BINDING_KEYS_DRIFT");
  }
  const groups = new Map();
  for (const row of bindingKeys) {
    const name = row?.constraint_name;
    const type = row?.constraint_type;
    const column = row?.column_name;
    const position = Number(row?.ordinal_position);
    if (
      typeof name !== "string" ||
      !name ||
      !["PRIMARY KEY", "UNIQUE"].includes(type) ||
      typeof column !== "string" ||
      !column ||
      !Number.isSafeInteger(position) ||
      position < 1
    ) {
      throw new Error("STAGING_ORDERING_BINDING_KEYS_DRIFT");
    }
    const id = type + ":" + name;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push({ column, position, type });
  }
  const hasSingletonKey = (type, requiredColumn) =>
    [...groups.values()].some(
      (rows) =>
        rows.length === 1 &&
        rows[0].type === type &&
        rows[0].position === 1 &&
        rows[0].column === requiredColumn,
    );
  if (
    !hasSingletonKey("PRIMARY KEY", "reservation_reference") ||
    !hasSingletonKey("UNIQUE", "order_id")
  ) {
    throw new Error("STAGING_ORDERING_BINDING_KEYS_DRIFT");
  }
  await pool.query("SELECT source_kind FROM ordering_orders LIMIT 0");
  await pool.query(
    "SELECT reservation_reference, order_id, product_reference, quantity, amount_minor, currency, pricing_version, bound_at FROM ordering_ticketing_reservation_bindings LIMIT 0",
  );
  return Object.freeze({
    contract: "STAGING-TICKETING-ORDERING-READBACK",
    status: "pass",
    database: stagingOrderingIdentity.database,
    user: stagingOrderingIdentity.user,
    requiredBindingColumns: stagingOrderingRequiredBindingColumns.size,
    foreignKeyVerified: true,
    bindingKeysVerified: true,
  });
}
export function createTicketingAuthorizationPort({ authApi }) {
  return Object.freeze({
    async authorize(request, { mutation, admin = false }) {
      const active = await authApi.resolveSession(request);
      if (!active) {
        return Object.freeze({
          allowed: false,
          reason: "authentication_required",
        });
      }
      if (admin && !hasAuthCapability(active.role, "ticketing.manage")) {
        return Object.freeze({ allowed: false, reason: "admin_required" });
      }
      if (mutation) {
        if (isReadOnlyAuthRole(active.role)) {
          return Object.freeze({ allowed: false, reason: "read_only_role" });
        }
        const decision = authApi.authorizeMutation(
          request,
          active,
          "ticketing.mutate",
        );
        if (!decision.allowed) {
          return Object.freeze({
            allowed: false,
            reason:
              decision.reason === "invalid_csrf"
                ? "invalid_csrf"
                : "cross_origin_request",
          });
        }
      }
      const platformScope =
        isPlatformWideAuthRole(active.role) &&
        hasAuthCapability(active.role, "ticketing.manage");
      const businessIds = Object.freeze([...(active.businessIds ?? [])]);
      const transportRole = platformScope
        ? "admin"
        : isReadOnlyAuthRole(active.role)
          ? "viewer"
          : "editor";
      return Object.freeze({
        allowed: true,
        actor: Object.freeze({
          subject: active.subject,
          role: transportRole,
          businessIds,
          operatorAuthority: Object.freeze({
            subject: active.subject,
            capabilities: Object.freeze([...capabilitiesForRole(active.role)]),
            scope: Object.freeze(
              platformScope
                ? { kind: "platform" }
                : { kind: "business", businessIds },
            ),
          }),
        }),
      });
    },
  });
}

export function createTicketingOwnershipPorts({
  getPlacePlatformRuntime = () => null,
  getDestinationService = () => null,
} = {}) {
  const callPlace = (method, args) => {
    const runtime = getPlacePlatformRuntime();
    if (!runtime) throw new Error("TICKETING_OWNER_UNAVAILABLE");
    return runtime[method](...args);
  };
  return {
    owner: {
      findBusiness: (...args) => callPlace("findTicketingBusinessOwner", args),
      findPlace: (...args) => callPlace("findTicketingPlaceOwner", args),
      findOffer: (...args) => callPlace("findTicketingOfferOwner", args),
      findProduct: (...args) => callPlace("findTicketingProductOwner", args),
    },
    destinations: {
      async findDestination(id) {
        const service = getDestinationService();
        if (!service) throw new Error("TICKETING_DESTINATION_UNAVAILABLE");
        const result = await service.read(id);
        return result?.status === "found"
          ? { id: result.data.id, status: result.data.status }
          : null;
      },
    },
  };
}

export function createTicketingApi({
  allowCommerce,
  authApi,
  getPlacePlatformRuntime,
  getDestinationService,
  getEnvironmentValue = (key) => process.env[key] ?? "",
  audit = (event) => console.warn(`[ticketing-audit] ${JSON.stringify(event)}`),
  publicTransport: injectedPublicTransport,
  adminService: injectedAdminService,
  businessInventory: injectedBusinessInventory,
  reservations: injectedReservations,
  notificationBridge: injectedNotificationBridge,
  runtimeModulesForTest,
} = {}) {
  const injected = Boolean(injectedPublicTransport);
  let runtime = injected
    ? Object.freeze({
        publicTransport: injectedPublicTransport,
        adminService: injectedAdminService ?? null,
        businessInventory: injectedBusinessInventory ?? null,
        reservations: injectedReservations ?? null,
        pools: [],
        processorTimer: null,
        processing: null,
      })
    : null;
  let started = injected;
  let startAttempted = injected;

  async function start() {
    if (started || startAttempted) return started;
    startAttempted = true;
    const pools = [];
    let startupStage = "preflight";
    const startupFailureTracker = createTicketingStartupFailureTracker();
    try {
      if (!authApi) throw new Error("TICKETING_AUTH_API_REQUIRED");
      const environment = collectEnvironment(getEnvironmentValue);
      const enabled = featureEnabled(environment.TICKETING_FEATURE_ENABLED);
      if (!enabled) {
        runtime = Object.freeze({
          publicTransport: Object.freeze({
            async handle({ correlationId }) {
              return Object.freeze({
                status: 503,
                headers: Object.freeze({
                  "X-Correlation-ID": correlationId,
                }),
                body: Object.freeze({ error: "TICKETING_FEATURE_DISABLED" }),
              });
            },
          }),
          adminService: null,
          businessInventory: null,
          pools,
          processorTimer: null,
          processing: null,
        });
        started = true;
        return true;
      }

      startupStage = "module_load";
      // The internal module seam is exclusively for deterministic test
      // coverage of enabled startup; production cannot supply replacements.
      let modules;
      if (runtimeModulesForTest !== undefined) {
        if (
          process.env.VITEST !== "true" ||
          !Array.isArray(runtimeModulesForTest) ||
          runtimeModulesForTest.length !== 2
        ) {
          throw new Error("TICKETING_TEST_MODULE_OVERRIDE_DENIED");
        }
        modules = runtimeModulesForTest;
      } else {
        modules = await Promise.all([
          import("@touristic/ticketing"),
          import("@touristic/ticketing-server"),
        ]);
      }
      const [{ normalizeTicketSigningSecret }, ticketingRuntime] = modules;
      const {
        MySqlFinancialResultCursorRepository,
        MySqlRefundedReservationCancellationRepository,
        MySqlTicketCheckInRepository,
        MySqlTicketHolderProfileRepository,
        MySqlTicketOfflineDeviceRegistry,
        MySqlTicketOfflineEnvelopeRepository,
        MySqlTicketRepository,
        MySqlTicketReservationRepository,
        MySqlTicketingBusinessInventoryRepository,
        MySqlTicketingCommerceCrmOutbox,
        MySqlTicketingPublicReadRepository,
        MySqlTicketingTransactionalCommand,
        TicketingAdminService,
        TicketingCommerceHttpTransport,
        applyTicketingPublicApiSchema,
        createOrderingFinancialReservationConfirmationAuthority,
        createTicketOfflineDeviceSyncService,
        createTicketReservationApplicationService,
        createTicketReservationFulfillmentService,
        createTicketingApplicationService,
        createTicketingOperatorAuthorization,
        createTicketingMySqlPoolFromEnvironment,
        createVerifiedFinancialResultProcessor,
        createVerifiedPaymentTicketFulfillmentHandler,
        createVerifiedRefundTicketCancellationHandler,
      } = ticketingRuntime;

      startupStage = "credential_validation";
      const signingSecret = normalizeTicketSigningSecret(
        environment.TICKETING_SIGNING_SECRET,
      );
      if (!signingSecret) throw new Error("TICKETING_SIGNING_SECRET_REQUIRED");
      if (environment.TICKETING_OFFLINE_PROVISIONING_SECRET.length < 32) {
        throw new Error("TICKETING_OFFLINE_PROVISIONING_SECRET_REQUIRED");
      }
      if (environment.PAYMENTS_HANDOFF_SECRET.length < 32) {
        throw new Error("PAYMENTS_HANDOFF_SECRET_REQUIRED");
      }
      if (
        !/^[a-z0-9][a-z0-9_-]{1,119}$/u.test(
          environment.PAYMENTS_DESTINATION_ID,
        )
      ) {
        throw new Error("PAYMENTS_DESTINATION_ID_REQUIRED");
      }

      startupStage = "database_pool";
      const ticketingPool =
        createTicketingMySqlPoolFromEnvironment(environment);
      const orderingPool = createOrderingMySqlPoolFromEnvironment(environment);
      const financialPool =
        createFinancialMySqlPoolFromEnvironment(environment);
      pools.push(ticketingPool, orderingPool, financialPool);
      // Keep startup checks concurrent; emit only allowlisted failure stages.
      const traceStartupCheck = (promise, stage) =>
        startupFailureTracker.track(promise, stage);
      const stagingReadback = isStagingOrderingSchemaReadbackService(
        environment.RENDER_SERVICE_NAME,
      );
      const applyRuntimeSchema = shouldApplyRuntimeSchema(environment);
      await Promise.all([
        ...(applyRuntimeSchema
          ? [
              traceStartupCheck(
                applyTicketingPublicApiSchema(ticketingPool),
                "ticketing_schema",
              ),
            ]
          : []),
        ...(stagingReadback || applyRuntimeSchema
          ? [
              traceStartupCheck(
                stagingReadback
                  ? verifyStagingOrderingTicketingSchema(orderingPool)
                  : applyOrderingTicketingReservationSchema(orderingPool),
                "ordering_schema",
              ),
            ]
          : []),
        traceStartupCheck(
          financialPool.execute(
            "SELECT payment_id FROM financial_payments LIMIT 1",
          ),
          "financial_payment_probe",
        ),
        traceStartupCheck(
          financialPool.execute(
            "SELECT result_id FROM financial_payment_results LIMIT 1",
          ),
          "financial_result_probe",
        ),
      ]);

      startupStage = "crm_bridge";
      let crmCommerce = null;
      let crmRetryAttempt = 0;
      let crmRetryNotBefore = 0;
      const ensureCrmCommerce = async ({ force = false } = {}) => {
        if (!environment.CRM_DATABASE_URL) return null;
        if (crmCommerce) return crmCommerce;
        const now = Date.now();
        if (!force && now < crmRetryNotBefore) return null;

        let candidatePool = null;
        try {
          candidatePool = createCrmMySqlPoolFromEnvironment({
            CRM_DATABASE_URL: environment.CRM_DATABASE_URL,
          });
          if (shouldApplyRuntimeSchema(environment)) {
            await applyCrmCommerceSchema(candidatePool);
          }
          pools.push(candidatePool);
          crmCommerce = new MySqlCrmCommerceCustomerRepository(candidatePool);
          crmRetryAttempt = 0;
          crmRetryNotBefore = 0;
          return crmCommerce;
        } catch (error) {
          await candidatePool?.end().catch(() => {});
          crmRetryAttempt = Math.min(crmRetryAttempt + 1, 10);
          crmRetryNotBefore =
            now +
            Math.min(60_000, 1_000 * 2 ** Math.min(crmRetryAttempt - 1, 6));
          auditSafely(audit, {
            action: "ticketing.crm_sync",
            result: "failure",
            reason: syncErrorCode(error),
          });
          return null;
        }
      };
      await ensureCrmCommerce({ force: true });

      startupStage = "service_setup";
      const reservations = new MySqlTicketReservationRepository(ticketingPool);
      const adminService = new TicketingAdminService(ticketingPool);
      const holders = new MySqlTicketHolderProfileRepository(ticketingPool);
      const tickets = new MySqlTicketRepository(ticketingPool);
      const checkIns = new MySqlTicketCheckInRepository(ticketingPool);
      const offline = new MySqlTicketOfflineEnvelopeRepository(ticketingPool);
      const offlineDeviceRegistry = new MySqlTicketOfflineDeviceRegistry(
        ticketingPool,
      );
      const transactions = new MySqlTicketingTransactionalCommand(
        ticketingPool,
      );
      const reads = new MySqlTicketingPublicReadRepository(ticketingPool);
      const businessInventory = new MySqlTicketingBusinessInventoryRepository(
        ticketingPool,
      );
      const commerceCrmOutbox = new MySqlTicketingCommerceCrmOutbox(
        ticketingPool,
      );
      const refundReservations =
        new MySqlRefundedReservationCancellationRepository(ticketingPool);

      const orders = new MySqlOrderRepository(orderingPool);
      const bindings = new MySqlTicketingOrderBindingRepository(orderingPool);
      const payments = new MySqlPaymentRepository(financialPool);
      const verifiedResults = new MySqlVerifiedPaymentResultRepository(
        financialPool,
      );
      const reservationOrders =
        createTicketingReservationOrderApplicationService({
          orders,
          bindings,
          identities: createNodeCheckoutIdentityPort(),
        });
      const ticketing = createTicketingApplicationService({
        orders,
        payments,
        tickets,
        checkIns,
        offline,
        transactions,
        operatorAuthorization: createTicketingOperatorAuthorization({
          bindings,
          reservations,
          businessInventory,
          ...createTicketingOwnershipPorts({
            getPlacePlatformRuntime,
            getDestinationService,
          }),
        }),
        signingSecret,
        clock: systemCheckoutClock,
      });
      const confirmationAuthority =
        createOrderingFinancialReservationConfirmationAuthority({
          bindings,
          orders,
          payments,
          verifiedResults,
        });
      const confirmations = createTicketReservationApplicationService({
        reservations,
        confirmationAuthority,
        clock: systemCheckoutClock,
      });
      const fulfillment = createTicketReservationFulfillmentService({
        reservations,
        confirmations,
        ticketing,
        holderProfiles: holders,
      });
      const verifiedPaymentFulfillment =
        createVerifiedPaymentTicketFulfillmentHandler({
          bindings,
          fulfillment,
        });
      const fulfillmentHandler = Object.freeze({
        async handle(result) {
          const fulfilled = await verifiedPaymentFulfillment.handle(result);
          if (!fulfilled) return fulfilled;
          try {
            await commerceCrmOutbox.enqueueConfirmedPurchase(fulfilled);
          } catch (error) {
            auditSafely(audit, {
              action: "ticketing.crm_outbox",
              result: "failure",
              reason: syncErrorCode(error),
            });
          }

          if (typeof injectedNotificationBridge?.ticketIssued === "function") {
            try {
              const inventory = await adminService.readInventory(
                fulfilled.reservation.inventoryId,
              );
              if (!inventory?.businessId || !inventory?.offer?.label) {
                auditSafely(audit, {
                  action: "ticketing.notification_ticket_issued",
                  result: "suppressed",
                  reason: "notification_source_metadata_unavailable",
                });
              } else {
                const notificationResult =
                  await injectedNotificationBridge.ticketIssued({
                    tenantId: inventory.businessId,
                    destinationId: fulfilled.reservation.destinationId,
                    recipientReference: fulfilled.reservation.holderReference,
                    occurredAt: fulfilled.reservation.confirmedAt,
                    ticketReference: fulfilled.ticket.id,
                    experienceName: inventory.offer.label,
                  });
                auditSafely(audit, {
                  action: "ticketing.notification_ticket_issued",
                  result:
                    notificationResult === "enqueued" ||
                    notificationResult === "duplicate"
                      ? "success"
                      : "suppressed",
                  reason: notificationResult,
                });
              }
            } catch (error) {
              auditSafely(audit, {
                action: "ticketing.notification_ticket_issued",
                result: "failure",
                reason: syncErrorCode(error),
              });
            }
          }
          return fulfilled;
        },
      });
      const refundHandler = createVerifiedRefundTicketCancellationHandler({
        bindings,
        payments,
        verifiedResults,
        reservations: refundReservations,
      });
      const processor = createVerifiedFinancialResultProcessor({
        feed: new MySqlVerifiedPaymentResultFeed(financialPool),
        cursor: new MySqlFinancialResultCursorRepository(ticketingPool),
        fulfillment: fulfillmentHandler,
        refunds: refundHandler,
      });
      const offlineDevices = createTicketOfflineDeviceSyncService({
        provisioningSecret: environment.TICKETING_OFFLINE_PROVISIONING_SECRET,
        qrSigningSecret: signingSecret,
        tickets,
        ticketing,
        devices: offlineDeviceRegistry,
        clock: systemCheckoutClock,
      });
      const checkoutHandoffs = Object.freeze({
        issue(input, actor) {
          const handoff = normalizeTicketingCheckoutHandoff(input);
          if (!handoff) return null;
          const token = createTicketingCheckoutHandoffCapability(
            handoff,
            {
              actorSubject: actor.subject,
              destinationId: environment.PAYMENTS_DESTINATION_ID,
              requesterKind: actor.subject.startsWith("guest:")
                ? "guest_capability"
                : "authenticated",
            },
            environment.PAYMENTS_HANDOFF_SECRET,
          );
          return token ? Object.freeze({ ...handoff, token }) : null;
        },
      });
      const publicTransport = new TicketingCommerceHttpTransport({
        allowCommerce,
        enabled: true,
        reservations,
        reads,
        holders,
        reservationOrders,
        checkoutHandoffs,
        tickets,
        ticketing,
        offlineDevices,
        offlineDeviceRegistry,
        authorization: createTicketingAuthorizationPort({ authApi }),
        audit: {
          record(event) {
            auditSafely(audit, event);
            return Promise.resolve();
          },
        },
        qrSigningSecret: signingSecret,
        offlineProvisioningSecret:
          environment.TICKETING_OFFLINE_PROVISIONING_SECRET,
        clock: systemCheckoutClock,
        businessInventory,
        destinationId: environment.PAYMENTS_DESTINATION_ID,
      });

      const drainCommerceCrm = async () => {
        await commerceCrmOutbox.reconcileMissingConfirmedPurchases(100);
        const activeCrmCommerce = await ensureCrmCommerce();
        if (!activeCrmCommerce) return;
        const events = await commerceCrmOutbox.listPending(100);
        for (const event of events) {
          try {
            const holder = await holders.findByHolderReference(
              event.holderReference,
            );
            if (!holder) {
              await commerceCrmOutbox.markAttempt(
                event.id,
                "HOLDER_PROFILE_NOT_FOUND",
              );
              continue;
            }
            await activeCrmCommerce.recordConfirmedPurchase({
              eventId: event.id,
              reservationId: event.reservationId,
              holderReference: event.holderReference,
              holderName: holder.holderName,
              email: holder.email,
              phone: holder.phone,
              inventoryId: event.inventoryId,
              orderId: event.orderId,
              paymentId: event.paymentId,
              destinationId: event.destinationId,
              productKind: event.productKind,
              productReference: event.productReference,
              quantity: event.quantity,
              amountMinor: event.amountMinor,
              currency: event.currency,
              purchasedAt: event.occurredAt,
            });
            await commerceCrmOutbox.markPublished(
              event.id,
              systemCheckoutClock.now(),
            );
          } catch (error) {
            const code = syncErrorCode(error);
            await commerceCrmOutbox.markAttempt(event.id, code).catch(() => {});
            auditSafely(audit, {
              action: "ticketing.crm_sync",
              result: "failure",
              reason: code,
            });
          }
        }
      };

      let processing = null;
      const drain = async () => {
        if (processing) return processing;
        processing = processor
          .drain(100)
          .catch((error) => {
            const diagnostic = sanitizeTicketingFinancialFailure(error);
            auditSafely(audit, {
              action: "ticketing.financial_results",
              result: "failure",
              reason: "processor_failure",
              stage: diagnostic.stage,
              code: diagnostic.code,
            });
          })
          .then(async () => {
            try {
              await drainCommerceCrm();
            } catch (error) {
              auditSafely(audit, {
                action: "ticketing.crm_sync",
                result: "failure",
                reason: syncErrorCode(error),
              });
            }
          })
          .finally(() => {
            processing = null;
          });
        return processing;
      };
      startupStage = "financial_drain";
      await drain();
      const processorTimer = setInterval(
        () => void drain(),
        pollInterval(environment.TICKETING_FINANCIAL_POLL_INTERVAL_MS),
      );
      processorTimer.unref?.();

      runtime = {
        publicTransport,
        reservations,
        destinationId: environment.PAYMENTS_DESTINATION_ID,
        adminService,
        businessInventory,
        pools,
        processorTimer,
        get processing() {
          return processing;
        },
      };
      started = true;
      auditSafely(audit, {
        action: "ticketing.runtime",
        result: "success",
        reason: "ready",
      });
      return true;
    } catch (error) {
      const diagnosis = sanitizeTicketingStartupFailure(
        error,
        startupFailureTracker.firstFailureStage ?? startupStage,
      );
      await Promise.allSettled(pools.map((pool) => pool.end()));
      runtime = null;
      auditSafely(audit, {
        action: "ticketing.runtime",
        result: "failure",
        reason: "configuration_or_persistence_unavailable",
        startupStage: diagnosis.stage,
        diagnosticCode: diagnosis.code,
      });
      return false;
    }
  }

  async function stop() {
    if (runtime?.processorTimer) clearInterval(runtime.processorTimer);
    await runtime?.processing;
    const pools = runtime?.pools ?? [];
    runtime = null;
    started = false;
    await Promise.allSettled(pools.map((pool) => pool.end()));
  }

  // Server-side projection only. Do not use the public /inventory route: a
  // catalog binding, the admission profile and the published price must agree.
  async function readPublishedAdmissions(
    { businessId, destinationId, placeId, publishedRevision, currency, offers },
    evidence,
  ) {
    const sessions = new Map();
    const { businessInventory, reservations } = runtime ?? {};
    if (
      !businessInventory ||
      !reservations ||
      offers.length === 0 ||
      offers.length > 100 ||
      !Number.isSafeInteger(publishedRevision) ||
      publishedRevision <= 0 ||
      !/^[A-Z]{3}$/u.test(currency)
    )
      return sessions;

    const bindings = await businessInventory.listCatalogBindings(
      businessId,
      offers.map((o) => o.id),
    );
    if (!bindings.length) return sessions;
    const stock = await businessInventory.listByBusiness(businessId);
    for (const offer of offers) {
      const matches = bindings.filter((b) => b.offerId === offer.id);
      const binding = matches[0];
      if (
        matches.length !== 1 ||
        binding.businessId !== businessId ||
        bindings.filter((b) => b.inventoryId === binding.inventoryId).length !==
          1
      )
        continue;
      const rows = stock.filter((r) => r.id === binding.inventoryId);
      const row = rows[0];
      const profile = row?.admission;
      if (
        rows.length !== 1 ||
        row.businessId !== businessId ||
        row.destinationId !== destinationId ||
        offer.businessId !== businessId ||
        offer.destinationId !== destinationId ||
        offer.placeId !== placeId ||
        row.enabled !== true ||
        row.productKind !== "business_experience" ||
        profile?.placeId !== placeId ||
        !["sunset", "event", "party"].includes(profile.subtype) ||
        row.currency !== currency ||
        offer.price?.currency !== currency ||
        !Number.isSafeInteger(row.unitAmountMinor) ||
        row.unitAmountMinor <= 0 ||
        row.unitAmountMinor !== offer.price.minorUnits ||
        Date.parse(row.startsAt) !== Date.parse(offer.experienceStartsAt) ||
        Date.parse(row.endsAt) !== Date.parse(offer.experienceEndsAt) ||
        !(
          Date.parse(row.startsAt) > Date.now() &&
          Date.parse(row.endsAt) > Date.parse(row.startsAt)
        ) ||
        !Number.isSafeInteger(row.capacity) ||
        row.capacity < 1 ||
        !Number.isSafeInteger(row.maxPerReservation) ||
        row.maxPerReservation <= 0
      )
        continue;

      const { subtype, ticketType, tierLabel, displayOrder } = profile;
      const variant = {
        businessId,
        destinationId,
        placeId,
        publishedRevision,
        productKind: row.productKind,
        subtype,
        ticketType,
        tierLabel,
        displayOrder,
      };
      if (offer.status === "sold_out") {
        sessions.set(
          offer.id,
          Object.freeze({ ...variant, availability: "sold_out" }),
        );
        continue;
      }
      // A missing observation is not evidence of sold-out inventory.
      sessions.set(
        offer.id,
        Object.freeze({ ...variant, availability: "unavailable" }),
      );
      if (offer.status !== "active") continue;
      const fact = await reservations.readStorefrontAvailability({
        businessId,
        destinationId,
        placeId,
        publishedRevision,
        offerId: offer.id,
        inventoryId: row.id,
        publishedPrice: offer.price,
        expectedInventory: row,
      });
      if (
        fact?.inventoryMatched !== true ||
        fact.inventoryId !== row.id ||
        !Number.isSafeInteger(fact.availableQuantity) ||
        fact.availableQuantity < 1 ||
        fact.availableQuantity > row.capacity
      )
        continue;
      const observed = Date.parse(fact.observedAt);
      const expiry = Math.min(
        Date.parse(fact.expiresAt),
        Date.parse(row.salesEndAt),
        Date.parse(row.startsAt),
        offer.salesEndsAt === null ? Infinity : Date.parse(offer.salesEndsAt),
      );
      const now = Date.now();
      if (!(
        Date.parse(row.salesStartAt) <= observed &&
        observed <= now &&
        now < expiry &&
        Date.parse(fact.expiresAt) <= observed + 60_000
      ))
        continue;
      sessions.set(
        offer.id,
        Object.freeze({
          ...variant,
          availability: "available",
          price: Object.freeze({
            minorUnits: offer.price.minorUnits,
            currency,
          }),
          observedAt: fact.observedAt,
          expiresAt: new Date(expiry).toISOString(),
          maxQuantity: Math.min(
            row.maxPerReservation,
            fact.availableQuantity,
            offer.capacity ?? Infinity,
          ),
        }),
      );
      evidence?.set(sessions.get(offer.id), {
        productId: offer.productId,
        offerId: offer.id,
        inventoryId: fact.inventoryId,
        pricingVersion: row.pricingVersion,
        availableQuantity: fact.availableQuantity,
        startsAt: row.startsAt,
        salesEndAt: row.salesEndAt,
      });
    }
    return sessions;
  }

  // Only the selection crosses the client boundary. All ports are server-owned
  // and request-scoped. Never call the guest/session issuer or checkout here.
  async function quotePublishedAdmissionCart(selection, ports) {
    try {
      const { owner, placeId, resolveTraveler, readPublishedDetail } = ports;
      if (
        owner?.modules?.payments !== false ||
        Object.keys(selection).sort().join("|") !==
          "businessId|destinationId|lines|placeId|revisionId" ||
        owner.id !== selection.destinationId ||
        placeId !== selection.placeId ||
        !Array.isArray(selection.lines) ||
        !selection.lines.length ||
        selection.lines.length > 100
      )
        return null;
      const quantities = new Map();
      for (const line of selection.lines) {
        if (
          Object.keys(line).sort().join("|") !== "offerId|quantity" ||
          typeof line.offerId !== "string" ||
          !line.offerId.trim() ||
          quantities.has(line.offerId) ||
          !Number.isSafeInteger(line.quantity) ||
          line.quantity < 1 ||
          line.quantity > 20
        )
          return null;
        quantities.set(line.offerId, line.quantity);
      }
      const { revisionId, businessId } = selection;
      const traveler = await resolveTraveler();
      if (typeof traveler?.subject !== "string" || !traveler.subject.trim())
        return null;

      // A cached detail, deserialized projection or observation from another
      // request cannot supply the private stock evidence for this quote.
      const evidence = new WeakMap();
      const detail = await readPublishedDetail({
        readPublishedAdmissions: (input) =>
          readPublishedAdmissions(input, evidence),
      });
      if (
        detail?.profile?.id !== placeId ||
        detail.revision.id !== revisionId ||
        detail.actions.businessId !== businessId
      )
        return null;
      const selected = new Map();
      for (const id of quantities.keys()) {
        const matches = detail.commerce.offers.filter((o) => o.id === id);
        if (matches.length !== 1) return null;
        selected.set(matches[0], quantities.get(id));
      }
      const preview = previewAdmissionCart(detail, owner, selected);
      if (!preview) return null;
      const scope = {
        destinationId: owner.id,
        businessId: detail.actions.businessId,
        placeId: detail.profile.id,
        publishedRevision: detail.revision.number,
      };
      const lines = [];
      const quotes = [];
      for (const [offer, quantity] of selected) {
        const admission = offer.admission;
        const fact = evidence.get(admission);
        if (
          !fact ||
          offer.id !== fact.offerId ||
          offer.productId !== fact.productId
        )
          return null;
        const line = {
          offerId: fact.offerId,
          productId: fact.productId,
          inventoryId: fact.inventoryId,
          pricingVersion: fact.pricingVersion,
          quantity,
        };
        lines.push(line);
        quotes.push({
          ...scope,
          ...line,
          unitAmount: admission.price,
          totalAmount: {
            currency: admission.price.currency,
            minorUnits: admission.price.minorUnits * quantity,
          },
          availableQuantity: fact.availableQuantity,
          maxPerReservation: admission.maxQuantity,
          observedAt: admission.observedAt,
          expiresAt: admission.expiresAt,
          startsAt: fact.startsAt,
          salesEndAt: fact.salesEndAt,
        });
      }
      const quote = quoteTicketingCart(
        {
          requestKey: randomUUID(),
          publishedRevision: scope.publishedRevision,
          lines,
        },
        {
          ...scope,
          holderReference: traveler.subject,
          now: new Date().toISOString(),
          quotes,
        },
      );
      if (
        quote.amount.minorUnits !== preview.subtotalMinorUnits ||
        quote.amount.currency !== preview.currency ||
        Date.parse(quote.expiresAt) <= Date.now()
      )
        return null;
      // Never serialize the internal identity or a hypothetical hold ceiling.
      return Object.freeze({ ...preview, expiresAt: quote.expiresAt });
    } catch {
      return null;
    }
  }

  async function actionFactsForOffers({ businessId, offerIds } = {}) {
    if (!runtime?.publicTransport || !runtime?.businessInventory) {
      return Object.freeze([]);
    }
    try {
      const bindings = await runtime.businessInventory.listCatalogBindings(
        String(businessId ?? ""),
        Array.isArray(offerIds) ? offerIds.map(String) : [],
      );
      if (bindings.length === 0) return Object.freeze([]);

      const inventoryResponse = await runtime.publicTransport.handle({
        method: "GET",
        pathname: `${ticketingHttpPrefix}/inventory`,
        headers: Object.freeze({}),
        correlationId: `action-facts_${randomUUID()}`,
      });
      const inventory =
        inventoryResponse.status >= 200 &&
        inventoryResponse.status < 300 &&
        Array.isArray(inventoryResponse.body?.data)
          ? inventoryResponse.body.data
          : [];
      const byId = new Map(
        inventory
          .filter(
            (entry) =>
              entry &&
              typeof entry === "object" &&
              typeof entry.id === "string",
          )
          .map((entry) => [entry.id, entry]),
      );

      return Object.freeze(
        bindings.map((binding) => {
          const entry = byId.get(binding.inventoryId);
          const quantity =
            entry && Number.isSafeInteger(entry.availableQuantity)
              ? entry.availableQuantity
              : null;
          return Object.freeze({
            offerId: binding.offerId,
            availableQuantity: quantity,
            providerAvailable: Boolean(entry),
          });
        }),
      );
    } catch (error) {
      auditSafely(audit, {
        action: "ticketing.action_facts",
        result: "failure",
        reason: syncErrorCode(error),
      });
      return Object.freeze([]);
    }
  }

  async function adminTransportMutation(
    request,
    pathname,
    body,
    extraHeaders = {},
    successStatus = "updated",
  ) {
    if (!runtime?.publicTransport) {
      return Object.freeze({
        status: "unavailable",
        data: null,
        error: "TICKETING_ADMIN_UNAVAILABLE",
      });
    }
    try {
      const result = await runtime.publicTransport.handle({
        method: "POST",
        pathname,
        headers: Object.freeze({
          ...(request?.headers ?? {}),
          ...extraHeaders,
        }),
        body,
        correlationId:
          request?.morroCorrelationId ??
          header(request ?? { headers: {} }, "x-correlation-id") ??
          `corr_${randomUUID()}`,
      });
      if (result.status >= 200 && result.status < 300) {
        return Object.freeze({
          status: successStatus,
          data: result.body?.data ?? null,
        });
      }
      const error =
        typeof result.body?.error === "string"
          ? result.body.error
          : "TICKETING_ADMIN_UNAVAILABLE";
      if (result.status === 400) {
        return Object.freeze({ status: "invalid", data: null, error });
      }
      if (result.status === 401 || result.status === 403) {
        return Object.freeze({ status: "denied", data: null, error });
      }
      if (result.status === 404) {
        return Object.freeze({ status: "not_found", data: null, error });
      }
      if (result.status === 409) {
        return Object.freeze({ status: "conflict", data: null, error });
      }
      return Object.freeze({ status: "unavailable", data: null, error });
    } catch (error) {
      return Object.freeze({
        status: "unavailable",
        data: null,
        error: syncErrorCode(error),
      });
    }
  }

  async function adminResult(operation, successStatus = "found") {
    if (!runtime?.adminService) {
      return Object.freeze({
        status: "unavailable",
        data: null,
        error: "TICKETING_ADMIN_UNAVAILABLE",
      });
    }
    try {
      const data = await operation(runtime.adminService);
      if (data === null) {
        return Object.freeze({ status: "not_found", data: null });
      }
      return Object.freeze({ status: successStatus, data });
    } catch (error) {
      const raw = error instanceof Error ? error.message : "";
      const code = raw.split(":", 1)[0] || "TICKETING_ADMIN_UNAVAILABLE";
      if (code.includes("_INVALID")) {
        return Object.freeze({ status: "invalid", data: null, error: code });
      }
      if (code.includes("_NOT_FOUND")) {
        return Object.freeze({ status: "not_found", data: null, error: code });
      }
      if (code.includes("_NOT_HELD") || code.includes("_CONFLICT")) {
        return Object.freeze({ status: "conflict", data: null, error: code });
      }
      return Object.freeze({ status: "unavailable", data: null, error: code });
    }
  }

  return Object.freeze({
    matches(pathname) {
      return (
        pathname === ticketingHttpPrefix ||
        pathname.startsWith(`${ticketingHttpPrefix}/`)
      );
    },
    start,
    stop,
    readPublishedAdmissions: (input) => readPublishedAdmissions(input),
    quotePublishedAdmissionCart,
    async reservationPayable(id, context) {
      if (
        !runtime?.reservations ||
        context.tenantId !== null ||
        context.destinationId !== runtime.destinationId
      )
        return false;
      return runtime.reservations.isPayable(
        id,
        context.actorSubject,
        context.destinationId,
        () => systemCheckoutClock.now(),
      );
    },
    actionFactsForOffers,
    adminListContextualInventory(input) {
      return adminResult((service) => service.listContextualInventory(input));
    },
    adminListContextualReservations(input) {
      return adminResult((service) =>
        service.listContextualReservations(input),
      );
    },
    adminListInventory(input) {
      return adminResult((service) => service.listInventory(input));
    },
    adminReadInventory(inventoryId) {
      return adminResult((service) => service.readInventory(inventoryId));
    },
    adminListReservations(input) {
      return adminResult((service) => service.listReservations(input));
    },
    adminReadReservation(reservationId) {
      return adminResult((service) => service.readReservation(reservationId));
    },
    adminCancelHeldReservation(input) {
      return adminResult(
        (service) => service.cancelHeldReservation(input),
        "updated",
      );
    },
    adminCreateBusinessOffer({ request, businessId, offer, requestKey }) {
      return adminTransportMutation(
        request,
        `${ticketingHttpPrefix}/operator/businesses/${encodeURIComponent(
          businessId,
        )}/inventory`,
        offer,
        { "idempotency-key": requestKey },
        "created",
      );
    },
    adminDisableBusinessOffer({ request, businessId, inventoryId }) {
      return adminTransportMutation(
        request,
        `${ticketingHttpPrefix}/operator/businesses/${encodeURIComponent(
          businessId,
        )}/inventory/${encodeURIComponent(inventoryId)}/disable`,
        {},
      );
    },
    async handle(request, response, requestUrl) {
      const correlationId =
        header(request, "x-correlation-id") || `corr_${randomUUID()}`;
      if (!runtime?.publicTransport) {
        sendJson(
          response,
          {
            status: 503,
            headers: {},
            body: { error: "TICKETING_UNAVAILABLE" },
          },
          correlationId,
        );
        return;
      }
      const method = String(request.method || "GET").toUpperCase();
      if (
        method === "POST" &&
        requestUrl.pathname === `${ticketingHttpPrefix}/operator/check-in`
      ) {
        const authorization = await createTicketingAuthorizationPort({
          authApi,
        }).authorize(request, { mutation: true, admin: true });
        if (!authorization.allowed) {
          const errors = {
            authentication_required: "AUTH_REQUIRED",
            admin_required: "ADMIN_REQUIRED",
            read_only_role: "READ_ONLY_ROLE",
            invalid_csrf: "INVALID_CSRF",
            cross_origin_request: "ORIGIN_DENIED",
          };
          sendJson(
            response,
            {
              status:
                authorization.reason === "authentication_required" ? 401 : 403,
              headers: {},
              body: { error: errors[authorization.reason] },
            },
            correlationId,
          );
          return;
        }
      }
      let body;
      if (method === "POST") {
        const contentType = header(request, "content-type")
          .split(";", 1)[0]
          .toLowerCase();
        if (contentType !== "application/json") {
          sendJson(
            response,
            {
              status: 415,
              headers: {},
              body: { error: "UNSUPPORTED_MEDIA_TYPE" },
            },
            correlationId,
          );
          return;
        }
        try {
          body = await readJsonBody(request);
        } catch (error) {
          const status =
            error instanceof TicketingHttpInputError ? error.status : 400;
          const code =
            error instanceof TicketingHttpInputError
              ? error.code
              : "INVALID_TICKETING_REQUEST";
          sendJson(
            response,
            { status, headers: {}, body: { error: code } },
            correlationId,
          );
          return;
        }
      }
      const result = await runtime.publicTransport.handle({
        method,
        pathname: requestUrl.pathname,
        headers: request.headers ?? {},
        body,
        correlationId,
      });
      sendJson(response, result, correlationId);
    },
  });
}
