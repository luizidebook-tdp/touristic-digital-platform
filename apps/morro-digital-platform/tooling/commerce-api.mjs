import { shouldApplyRuntimeSchema } from "./database-schema-mode.mjs";
import { createHash, randomUUID } from "node:crypto";

const prefix = "/api/commerce/v1";
const maxBodyBytes = 32 * 1024;
const businessIdPattern = /^[a-z0-9][a-z0-9_-]{0,119}$/u;
const placeIdPattern = /^[A-Za-z0-9][A-Za-z0-9:_-]{1,119}$/u;
const slotIdPattern = /^rsl_[A-Za-z0-9_-]{8,116}$/u;
const idempotencyKeyPattern = /^[A-Za-z0-9_-]{8,120}$/u;

class CommerceHttpInputError extends Error {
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

function json(response, status, body, correlationId, extraHeaders = {}) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Correlation-ID", correlationId);
  for (const [name, value] of Object.entries(extraHeaders)) {
    response.setHeader(name, value);
  }
  response.end(JSON.stringify(body));
}

async function readJsonBody(request) {
  const declared = Number(header(request, "content-length") || "0");
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    throw new CommerceHttpInputError(413, "COMMERCE_REQUEST_TOO_LARGE");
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
    if (!chunk) {
      throw new CommerceHttpInputError(400, "INVALID_COMMERCE_REQUEST");
    }
    total += chunk.length;
    if (total > maxBodyBytes) {
      throw new CommerceHttpInputError(413, "COMMERCE_REQUEST_TOO_LARGE");
    }
    chunks.push(chunk);
  }
  if (total === 0) {
    throw new CommerceHttpInputError(400, "INVALID_COMMERCE_REQUEST");
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new CommerceHttpInputError(400, "INVALID_COMMERCE_JSON");
  }
}

function commerceEnabled(flag, databaseUrl) {
  const normalized = String(flag || "")
    .trim()
    .toLowerCase();
  if (!normalized) return Boolean(String(databaseUrl || "").trim());
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error("COMMERCE_FEATURE_ENABLED_INVALID");
}

function correlationId(request) {
  const provided = header(request, "x-correlation-id");
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/u.test(provided)
    ? provided
    : `corr_${randomUUID()}`;
}

function reservationIdFor(requestKey) {
  return `rrv_${createHash("sha256")
    .update(`restaurant-reservation:v1:${requestKey}`)
    .digest("hex")
    .slice(0, 32)}`;
}

function depositPricingVersion(reservation) {
  if (reservation.depositPolicy.kind !== "required") return null;
  return `rdep_${createHash("sha256")
    .update(
      [
        reservation.slotId,
        reservation.depositPolicy.amount.minorUnits,
        reservation.depositPolicy.amount.currency,
      ].join(":"),
    )
    .digest("hex")
    .slice(0, 32)}`;
}

function safeError(error) {
  const raw = error instanceof Error ? error.message : "COMMERCE_UNAVAILABLE";
  return /^[A-Z0-9_:-]{3,160}$/u.test(raw) ? raw : "COMMERCE_UNAVAILABLE";
}

// Public readiness must never contain driver messages, credentials or URLs.
const startupConfigurationCodes = new Set([
  "COMMERCE_AUTH_API_REQUIRED",
  "COMMERCE_FEATURE_ENABLED_INVALID",
  "COMMERCE_DATABASE_URL_REQUIRED",
  "ORDERING_DATABASE_URL_REQUIRED",
  "PAYMENTS_HANDOFF_SECRET_REQUIRED",
  "TICKETING_OFFLINE_PROVISIONING_SECRET_REQUIRED",
  "PAYMENTS_DESTINATION_ID_REQUIRED",
]);

function classifyStartupFailure(error) {
  if (error instanceof Error && startupConfigurationCodes.has(error.message)) {
    return error.message;
  }
  switch (error?.code) {
    case "ER_ACCESS_DENIED_ERROR":
    case "ER_DBACCESS_DENIED_ERROR":
      return "COMMERCE_DATABASE_ACCESS_DENIED";
    case "ER_BAD_DB_ERROR":
      return "COMMERCE_DATABASE_MISSING";
    case "ER_NO_SUCH_TABLE":
    case "ER_BAD_FIELD_ERROR":
    case "ER_PARSE_ERROR":
      return "COMMERCE_DATABASE_SCHEMA_UNAVAILABLE";
    case "ECONNREFUSED":
    case "ECONNRESET":
    case "ENOTFOUND":
    case "ETIMEDOUT":
    case "EHOSTUNREACH":
      return "COMMERCE_DATABASE_UNREACHABLE";
    case "ERR_MODULE_NOT_FOUND":
    case "ERR_PACKAGE_PATH_NOT_EXPORTED":
      return "COMMERCE_RUNTIME_DEPENDENCY_UNAVAILABLE";
    default:
      return "COMMERCE_RUNTIME_UNAVAILABLE";
  }
}

function statusForError(code) {
  if (code.includes("NOT_FOUND")) return 404;
  if (
    code.includes("INVALID") ||
    code.includes("SCOPE_INVALID") ||
    code.includes("NOT_BOOKABLE")
  ) {
    return 400;
  }
  if (
    code.includes("EXHAUSTED") ||
    code.includes("REPLAY_CONFLICT") ||
    code.includes("CONFLICT") ||
    code.includes("CAPACITY_BELOW_COMMITTED")
  ) {
    return 409;
  }
  if (code.includes("DENIED") || code.includes("PAYMENT_REQUIRED")) return 403;
  return 503;
}

function publicReservationProjection(reservation) {
  return Object.freeze({
    id: reservation.id,
    slotId: reservation.slotId,
    businessId: reservation.businessId,
    placeId: reservation.placeId,
    destinationId: reservation.destinationId,
    serviceDate: reservation.serviceDate,
    startsAt: reservation.startsAt,
    endsAt: reservation.endsAt,
    partySize: reservation.partySize,
    seatingArea: reservation.seatingArea,
    status: reservation.status,
    depositPolicy: reservation.depositPolicy,
    holdExpiresAt: reservation.holdExpiresAt,
  });
}

function commerceRequest(request) {
  return Object.freeze({
    method: String(request.method || "GET"),
    pathname: String(request.url || "/").split("?", 1)[0],
    headers: request.headers ?? {},
  });
}

function requestOrigin(request) {
  const value = header(request, "origin");
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function forwardedProtocol(request) {
  return (
    header(request, "x-forwarded-proto")
      .split(",", 1)[0]
      ?.trim()
      .toLowerCase() ?? ""
  );
}

function sameOrigin(request) {
  const origin = requestOrigin(request);
  const host = header(request, "host").toLowerCase();
  if (!origin || !host || origin.host.toLowerCase() !== host) return false;
  const forwardedProto = forwardedProtocol(request);
  return !forwardedProto || `${forwardedProto}:` === origin.protocol;
}

function secureRequest(request) {
  const forwardedProto = forwardedProtocol(request);
  if (forwardedProto) return forwardedProto === "https";
  return requestOrigin(request)?.protocol === "https:";
}

function collectEnvironment(getEnvironmentValue) {
  const keys = [
    "COMMERCE_FEATURE_ENABLED",
    "MORRO_DATABASE_SCHEMA_MODE",
    "COMMERCE_DATABASE_URL",
    "ORDERING_DATABASE_URL",
    "PAYMENTS_HANDOFF_SECRET",
    "PAYMENTS_DESTINATION_ID",
    "TICKETING_OFFLINE_PROVISIONING_SECRET",
  ];
  return Object.freeze(
    Object.fromEntries(
      keys.map((key) => [key, String(getEnvironmentValue(key) ?? "").trim()]),
    ),
  );
}

async function buildProductionRuntime(environment) {
  if (!environment.COMMERCE_DATABASE_URL) {
    throw new Error("COMMERCE_DATABASE_URL_REQUIRED");
  }
  if (!environment.ORDERING_DATABASE_URL) {
    throw new Error("ORDERING_DATABASE_URL_REQUIRED");
  }
  if (environment.PAYMENTS_HANDOFF_SECRET.length < 32) {
    throw new Error("PAYMENTS_HANDOFF_SECRET_REQUIRED");
  }
  if (environment.TICKETING_OFFLINE_PROVISIONING_SECRET.length < 32) {
    throw new Error("TICKETING_OFFLINE_PROVISIONING_SECRET_REQUIRED");
  }
  if (
    !/^[a-z0-9][a-z0-9_-]{1,119}$/u.test(environment.PAYMENTS_DESTINATION_ID)
  ) {
    throw new Error("PAYMENTS_DESTINATION_ID_REQUIRED");
  }

  const [
    commerce,
    commerceServer,
    orderingReservation,
    orderingCheckout,
    orderingServer,
    ticketingServer,
  ] = await Promise.all([
    import("@touristic/commerce"),
    import("@touristic/commerce-server"),
    import("@touristic/ordering/restaurant-reservation"),
    import("@touristic/ordering/restaurant-checkout"),
    import("@touristic/ordering-server"),
    import("@touristic/ticketing-server"),
  ]);

  const commercePool = commerceServer.createCommerceMySqlPoolFromEnvironment({
    COMMERCE_DATABASE_URL: environment.COMMERCE_DATABASE_URL,
  });
  const orderingPool = orderingServer.createOrderingMySqlPoolFromEnvironment({
    ORDERING_DATABASE_URL: environment.ORDERING_DATABASE_URL,
  });
  try {
    if (shouldApplyRuntimeSchema(environment)) {
      await Promise.all([
        commerceServer.applyCommerceRestaurantReservationSchema(commercePool),
        orderingServer.applyOrderingRestaurantReservationSchema(orderingPool),
      ]);
    }
    const orders = new orderingServer.MySqlOrderRepository(orderingPool);
    const bindings =
      new orderingServer.MySqlRestaurantReservationOrderBindingRepository(
        orderingPool,
      );
    const repository = new commerceServer.MySqlRestaurantReservationRepository(
      commercePool,
    );
    const reservationOrders =
      orderingReservation.createRestaurantReservationOrderApplicationService({
        orders,
        bindings,
        identities: orderingServer.createNodeCheckoutIdentityPort(),
      });
    const sessions = new ticketingServer.CommerceSessionAuthority(
      environment.TICKETING_OFFLINE_PROVISIONING_SECRET,
    );

    return Object.freeze({
      pools: Object.freeze([commercePool, orderingPool]),
      repository,
      reservationOrders,
      sessions,
      destinationId: environment.PAYMENTS_DESTINATION_ID,
      createSlot: commerce.createRestaurantReservationSlot,
      createReservationRequestKey:
        commerce.createRestaurantReservationRequestKey,
      normalizeCheckoutHandoff:
        orderingCheckout.normalizeRestaurantCheckoutHandoff,
      createCheckoutCapability(handoff, context) {
        return orderingServer.createRestaurantCheckoutHandoffCapability(
          handoff,
          context,
          environment.PAYMENTS_HANDOFF_SECRET,
        );
      },
    });
  } catch (error) {
    await Promise.allSettled([commercePool.end(), orderingPool.end()]);
    throw error;
  }
}

export function createCommerceApi({
  allowCommerce,
  authApi,
  getEnvironmentValue = (key) => process.env[key] ?? "",
  now = () => new Date().toISOString(),
  runtimeFactory = buildProductionRuntime,
} = {}) {
  let runtime = null;
  let started = false;
  let startAttempted = false;
  let startupFailure = "COMMERCE_RUNTIME_UNAVAILABLE";

  async function start() {
    if (started || startAttempted) return started;
    startAttempted = true;
    try {
      if (!authApi) throw new Error("COMMERCE_AUTH_API_REQUIRED");
      const environment = collectEnvironment(getEnvironmentValue);
      const enabled = commerceEnabled(
        environment.COMMERCE_FEATURE_ENABLED,
        environment.COMMERCE_DATABASE_URL,
      );
      if (!enabled) {
        runtime = Object.freeze({ enabled: false, pools: Object.freeze([]) });
        started = true;
        return true;
      }
      const built = await runtimeFactory(environment);
      runtime = Object.freeze({ enabled: true, ...built });
      started = true;
      return true;
    } catch (error) {
      startupFailure = classifyStartupFailure(error);
      process.stderr.write(
        `[commerce-audit] ${JSON.stringify({
          action: "commerce.runtime",
          result: "failure",
          reason: startupFailure,
        })}\n`,
      );
      runtime = null;
      return false;
    }
  }

  async function stop() {
    const pools = runtime?.pools ?? [];
    runtime = null;
    started = false;
    await Promise.allSettled(pools.map((candidate) => candidate.end()));
  }

  async function consumerActor(request, { mutation = true } = {}) {
    const active = await authApi.resolveSession(request);
    if (active) {
      if (mutation) {
        const decision = authApi.authorizeMutation(
          request,
          active,
          "commerce.restaurant.reserve",
        );
        if (!decision.allowed) {
          return Object.freeze({ allowed: false, reason: decision.reason });
        }
      }
      return Object.freeze({
        allowed: true,
        subject: active.subject,
        source: "authenticated",
      });
    }

    const requestView = commerceRequest(request);
    const session = runtime?.sessions?.fromRequest(requestView);
    if (!session) {
      return Object.freeze({
        allowed: false,
        reason: "authentication_required",
      });
    }
    if (mutation) {
      const decision = runtime.sessions.authorizeMutation(requestView, session);
      if (!decision.allowed) return decision;
    }
    return Object.freeze({
      allowed: true,
      subject: session.claims.subject,
      source: "commerce_session",
    });
  }

  function denyConsumer(response, actor, correlation) {
    if (actor.reason === "authentication_required") {
      json(response, 401, { error: "AUTH_REQUIRED" }, correlation);
      return;
    }
    if (actor.reason === "invalid_csrf") {
      json(response, 403, { error: "INVALID_CSRF" }, correlation);
      return;
    }
    json(response, 403, { error: "ORIGIN_DENIED" }, correlation);
  }

  function handleConsumerSession(request, response) {
    const correlation = correlationId(request);
    if (!sameOrigin(request)) {
      json(response, 403, { error: "ORIGIN_DENIED" }, correlation);
      return;
    }
    const requestView = commerceRequest(request);
    const current = runtime.sessions.fromRequest(requestView);
    const session = current ?? runtime.sessions.issue();
    json(
      response,
      current ? 200 : 201,
      {
        data: {
          subject: session.claims.subject,
          csrfToken: session.csrfToken,
          expiresAt: new Date(session.claims.expiresAt * 1_000).toISOString(),
        },
      },
      correlation,
      {
        "Set-Cookie": runtime.sessions.cookie(session, secureRequest(request)),
        Vary: "Cookie, Origin",
      },
    );
  }

  async function handleAvailability(request, response, requestUrl, businessId) {
    const date = requestUrl.searchParams.get("date") ?? "";
    const placeId = requestUrl.searchParams.get("placeId");
    if (placeId && !placeIdPattern.test(placeId)) {
      json(
        response,
        400,
        { error: "COMMERCE_RESTAURANT_SCOPE_INVALID" },
        correlationId(request),
      );
      return;
    }
    const data = await runtime.repository.listAvailabilityForDate({
      businessId,
      placeId,
      serviceDate: date,
      observedAt: now(),
    });
    json(
      response,
      200,
      {
        data: data.map(({ slot, availability }) => ({
          slot: {
            id: slot.id,
            businessId: slot.businessId,
            placeId: slot.placeId,
            destinationId: slot.destinationId,
            serviceDate: slot.serviceDate,
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            seatingArea: slot.seatingArea,
            minPartySize: slot.minPartySize,
            maxPartySize: slot.maxPartySize,
            depositPolicy: slot.depositPolicy,
          },
          availability,
        })),
      },
      correlationId(request),
    );
  }

  async function handleReservationRead(
    request,
    response,
    businessId,
    reservationId,
  ) {
    const correlation = correlationId(request);
    const actor = await consumerActor(request, { mutation: false });
    if (!actor.allowed) {
      denyConsumer(response, actor, correlation);
      return;
    }
    const reservation = await runtime.repository.findForHolder({
      reservationId,
      businessId,
      holderReference: actor.subject,
    });
    if (!reservation) {
      json(
        response,
        404,
        { error: "COMMERCE_RESTAURANT_RESERVATION_NOT_FOUND" },
        correlation,
      );
      return;
    }
    json(
      response,
      200,
      { data: publicReservationProjection(reservation) },
      correlation,
    );
  }

  function payable(row, id, context) {
    return (
      row?.id === id &&
      row.status === "held" &&
      row.holderReference === context.actorSubject &&
      row.destinationId === context.destinationId &&
      row.businessId === context.tenantId &&
      row.depositPolicy.kind === "required" &&
      Date.parse(row.holdExpiresAt) > Date.parse(now())
    );
  }

  async function reservationPayable(id, context) {
    if (
      !runtime?.enabled ||
      !context.tenantId ||
      context.destinationId !== runtime.destinationId
    )
      return false;
    const current = await runtime.repository.findForHolder({
      reservationId: id,
      businessId: context.tenantId,
      holderReference: context.actorSubject,
    });
    return payable(current, id, context);
  }

  async function handleReservationCreate(request, response, businessId) {
    const correlation = correlationId(request);
    const actor = await consumerActor(request);
    if (!actor.allowed) {
      denyConsumer(response, actor, correlation);
      return;
    }
    const key = header(request, "idempotency-key");
    if (!idempotencyKeyPattern.test(key)) {
      json(response, 400, { error: "INVALID_IDEMPOTENCY_KEY" }, correlation);
      return;
    }
    const body = await readJsonBody(request);
    if (!slotIdPattern.test(String(body?.slotId || ""))) {
      json(
        response,
        400,
        { error: "COMMERCE_RESTAURANT_SLOT_INVALID" },
        correlation,
      );
      return;
    }
    const requestKey = runtime.createReservationRequestKey(body.slotId, key);
    if (!requestKey) {
      json(
        response,
        400,
        { error: "COMMERCE_RESTAURANT_REQUEST_KEY_INVALID" },
        correlation,
      );
      return;
    }
    const held = await runtime.repository.hold({
      async assertDestination(id, free) {
        if (
          id !== runtime.destinationId ||
          (await allowCommerce?.(id, free ? "noDeposit" : "restaurant")) !==
            true
        )
          throw new CommerceHttpInputError(
            403,
            "DESTINATION_CAPABILITY_NOT_RELEASED",
          );
      },
      reservationId: reservationIdFor(requestKey),
      requestKey,
      slotId: body.slotId,
      businessId,
      holderReference: actor.subject,
      partySize: body.partySize,
      notes: body.notes ?? null,
      heldAt: now(),
      actorReference: actor.subject,
    });
    if (held.reservation.depositPolicy.kind === "none") {
      const confirmed = await runtime.repository.confirmWithoutDeposit({
        reservationId: held.reservation.id,
        businessId,
        confirmedAt: now(),
        actorReference: actor.subject,
      });
      json(
        response,
        held.replayed && confirmed.replayed ? 200 : 201,
        {
          data: publicReservationProjection(confirmed.reservation),
          paymentRequired: false,
        },
        correlation,
      );
      return;
    }

    const context = {
      actorSubject: actor.subject,
      destinationId: runtime.destinationId,
      tenantId: businessId,
    };
    if (!payable(held.reservation, held.reservation.id, context))
      throw new CommerceHttpInputError(409, "RESERVATION_NOT_PAYABLE");
    const pricingVersion = depositPricingVersion(held.reservation);
    if (!pricingVersion) {
      throw new Error("COMMERCE_RESTAURANT_DEPOSIT_INVALID");
    }
    const orderResult = await runtime.reservationOrders.placeReservationOrder({
      reservationReference: held.reservation.id,
      businessId,
      amount: held.reservation.depositPolicy.amount,
      pricingVersion,
      capturedAt: held.reservation.createdAt,
    });
    if (!(await reservationPayable(held.reservation.id, context)))
      throw new CommerceHttpInputError(409, "RESERVATION_NOT_PAYABLE");
    const handoff = runtime.normalizeCheckoutHandoff({
      reservationReference: held.reservation.id,
      customer: body.customer,
      returnUrl: body.returnUrl,
      requiresPaymentsCapability: true,
    });
    if (!handoff) {
      json(
        response,
        400,
        { error: "COMMERCE_RESTAURANT_CHECKOUT_CUSTOMER_INVALID" },
        correlation,
      );
      return;
    }
    const token = runtime.createCheckoutCapability(handoff, {
      ...context,
      requesterKind:
        actor.source === "commerce_session"
          ? "guest_capability"
          : "authenticated",
    });
    if (!token) {
      throw new Error("COMMERCE_RESTAURANT_CHECKOUT_CAPABILITY_INVALID");
    }
    json(
      response,
      held.replayed && orderResult.replayed ? 200 : 202,
      {
        data: publicReservationProjection(held.reservation),
        paymentRequired: true,
        checkout: {
          handoff,
          token,
          idempotencyKey: orderResult.order.requestKey,
        },
      },
      correlation,
    );
  }

  async function handleOperatorSlotCreate(request, response, businessId) {
    const correlation = correlationId(request);
    const authorization = await authApi.authorizeBusinessRequest(
      request,
      response,
      businessId,
      {
        mutation: true,
        auditAction: "commerce.restaurant_slot.mutate",
      },
    );
    if (!authorization) return;
    const body = await readJsonBody(request);
    const timestamp = now();
    const slot = runtime.createSlot({
      id:
        typeof body?.id === "string" && body.id
          ? body.id
          : `rsl_${randomUUID().replaceAll("-", "")}`,
      businessId: authorization.businessId,
      placeId: body?.placeId,
      destinationId: runtime.destinationId,
      serviceDate: body?.serviceDate,
      startsAt: body?.startsAt,
      endsAt: body?.endsAt,
      seatingArea: body?.seatingArea ?? null,
      capacity: body?.capacity,
      minPartySize: body?.minPartySize,
      maxPartySize: body?.maxPartySize,
      minimumLeadMinutes: body?.minimumLeadMinutes,
      maximumAdvanceDays: body?.maximumAdvanceDays,
      holdDurationSeconds: body?.holdDurationSeconds,
      depositPolicy: body?.depositPolicy,
      enabled: body?.enabled,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    if (!slot) {
      json(
        response,
        400,
        { error: "COMMERCE_RESTAURANT_SLOT_INVALID" },
        correlation,
      );
      return;
    }
    const saved = await runtime.repository.saveSlot(slot);
    json(response, 201, { data: saved }, correlation);
  }

  return Object.freeze({
    matches(pathname) {
      return pathname === prefix || pathname.startsWith(`${prefix}/`);
    },
    readinessCheck() {
      return Object.freeze({
        status: started ? "pass" : "fail",
        critical: false,
        detail: started
          ? runtime?.enabled
            ? "commerce-runtime-ready"
            : "commerce-feature-disabled"
          : startupFailure,
      });
    },
    start,
    stop,
    reservationPayable,
    async handle(request, response, requestUrl) {
      const correlation = correlationId(request);
      if (!started || !runtime) {
        json(response, 503, { error: "COMMERCE_UNAVAILABLE" }, correlation);
        return;
      }
      if (!runtime.enabled || !runtime.repository) {
        json(
          response,
          503,
          { error: "COMMERCE_FEATURE_DISABLED" },
          correlation,
        );
        return;
      }
      const method = String(request.method || "GET").toUpperCase();
      try {
        if (
          requestUrl.pathname === "/api/commerce/v1/consumer-session" &&
          method === "POST"
        ) {
          handleConsumerSession(request, response);
          return;
        }

        const availabilityMatch =
          /^\/api\/commerce\/v1\/restaurants\/([a-z0-9][a-z0-9_-]{0,119})\/availability$/u.exec(
            requestUrl.pathname,
          );
        if (availabilityMatch?.[1] && method === "GET") {
          await handleAvailability(
            request,
            response,
            requestUrl,
            availabilityMatch[1],
          );
          return;
        }

        const reservationReadMatch =
          /^\/api\/commerce\/v1\/restaurants\/([a-z0-9][a-z0-9_-]{0,119})\/reservations\/(rrv_[A-Za-z0-9_-]{8,116})$/u.exec(
            requestUrl.pathname,
          );
        if (
          reservationReadMatch?.[1] &&
          reservationReadMatch[2] &&
          method === "GET"
        ) {
          await handleReservationRead(
            request,
            response,
            reservationReadMatch[1],
            reservationReadMatch[2],
          );
          return;
        }

        const reservationMatch =
          /^\/api\/commerce\/v1\/restaurants\/([a-z0-9][a-z0-9_-]{0,119})\/reservations$/u.exec(
            requestUrl.pathname,
          );
        if (reservationMatch?.[1] && method === "POST") {
          await handleReservationCreate(request, response, reservationMatch[1]);
          return;
        }

        const operatorSlotMatch =
          /^\/api\/commerce\/v1\/operator\/businesses\/([a-z0-9][a-z0-9_-]{0,119})\/restaurant-slots$/u.exec(
            requestUrl.pathname,
          );
        if (operatorSlotMatch?.[1] && method === "POST") {
          await handleOperatorSlotCreate(
            request,
            response,
            operatorSlotMatch[1],
          );
          return;
        }

        json(response, 405, { error: "METHOD_NOT_ALLOWED" }, correlation);
      } catch (error) {
        if (error instanceof CommerceHttpInputError) {
          json(response, error.status, { error: error.code }, correlation);
          return;
        }
        const code = safeError(error);
        json(response, statusForError(code), { error: code }, correlation);
      }
    },
  });
}

export const commerceHttpPrefix = prefix;
