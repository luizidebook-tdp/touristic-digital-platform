// Candidate only. The caller must supply the canonical contextual authority.
const valid = (v, pattern) => typeof v === "string" && pattern.test(v);
const businessPattern = /^[a-z0-9][a-z0-9_-]{1,79}$/u;
const placePattern = /^[a-z0-9][a-z0-9_-]{0,159}$/u;
const destinationPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const fail = (code) => {
  throw Error(code);
};
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const identity = (x, y) =>
  !!x &&
  !!y &&
  str(x.subject) &&
  str(x.sessionId) &&
  str(x.role) &&
  x.subject === y.subject &&
  x.sessionId === y.sessionId &&
  x.role === y.role;
const str = (v) => typeof v === "string" && v.length > 0;
const money = (v) =>
  v && count(v.minorUnits) && /^[A-Z]{3}$/u.test(v.currency ?? "");
const stamp = (v) => typeof v === "string" && Number.isFinite(Date.parse(v));
const LIMIT = 50;

function project(result, context, kind) {
  if (
    result?.status === "conflict" &&
    result.error === "TICKETING_ADMIN_CONTEXT_INTEGRITY_CONFLICT"
  )
    fail(result.error);
  if (result?.status !== "found" || !Array.isArray(result.data))
    fail("BUSINESS_OPERATIONS_UNAVAILABLE");
  if (result.data.length > LIMIT + 1)
    fail("BUSINESS_OPERATIONS_PROJECTION_INVALID");
  const seen = new Set();
  const rows = result.data.map((row) => {
    const entity = kind === "inventory" ? row?.offer : row?.reservation;
    if (
      row?.businessId !== context.businessId ||
      entity?.destinationId !== context.destinationId ||
      !str(entity?.id) ||
      seen.has(entity.id)
    )
      fail("BUSINESS_OPERATIONS_IDENTITY_MISMATCH");
    seen.add(entity.id);
    if (kind === "inventory") {
      if (
        !str(entity.label) ||
        !money(entity.unitAmount) ||
        !count(entity.capacity) ||
        !count(row.committedQuantity) ||
        !count(row.availableQuantity) ||
        !count(row.reservationCount) ||
        typeof entity.enabled !== "boolean" ||
        !stamp(entity.startsAt) ||
        !stamp(entity.endsAt) ||
        row.availableQuantity !==
          Math.max(0, entity.capacity - row.committedQuantity)
      )
        fail("BUSINESS_OPERATIONS_PROJECTION_INVALID");
      return Object.freeze({
        id: entity.id,
        label: entity.label,
        enabled: entity.enabled,
        capacity: entity.capacity,
        committedQuantity: row.committedQuantity,
        availableQuantity: row.availableQuantity,
        reservationCount: row.reservationCount,
        unitAmount: Object.freeze({
          minorUnits: entity.unitAmount.minorUnits,
          currency: entity.unitAmount.currency,
        }),
        startsAt: entity.startsAt,
        endsAt: entity.endsAt,
      });
    }
    if (
      !str(entity.inventoryId) ||
      !str(row.inventoryLabel) ||
      !count(entity.quantity) ||
      entity.quantity === 0 ||
      !["held", "confirmed", "expired", "cancelled"].includes(entity.status) ||
      !stamp(entity.createdAt)
    )
      fail("BUSINESS_OPERATIONS_PROJECTION_INVALID");
    // Do not return holder, order, payment, request key, or audit data.
    return Object.freeze({
      id: entity.id,
      inventoryId: entity.inventoryId,
      inventoryLabel: row.inventoryLabel,
      quantity: entity.quantity,
      status: entity.status,
      createdAt: entity.createdAt,
    });
  });
  return Object.freeze({
    rows: Object.freeze(rows.slice(0, LIMIT)),
    hasMore: rows.length > LIMIT,
  });
}

export function createBusinessPortalOperations({
  authApi,
  auth,
  ticketingApi,
  authorizeCmsPlaceRead = async () => false,
} = {}) {
  async function authority(c) {
    if (
      c?.request?.method !== "GET" ||
      !c.actor ||
      c.effectiveUser ||
      !valid(c.businessId, businessPattern) ||
      !valid(c.placeId, placePattern) ||
      !valid(c.destinationId, destinationPattern) ||
      c.destinationId.length > 120 ||
      !authApi?.resolveSession
    )
      fail("BUSINESS_OPERATIONS_ACCESS_DENIED");
    const before = await authApi.resolveSession(c.request);
    if (
      !identity(before, c.actor) ||
      auth?.isPlatformWideAuthRole?.(before.role) !== true ||
      (await authorizeCmsPlaceRead(c)) !== true
    )
      fail("BUSINESS_OPERATIONS_ACCESS_DENIED");
    const session = await authApi.resolveSession(c.request);
    if (
      !identity(session, before) ||
      auth?.isPlatformWideAuthRole?.(session.role) !== true
    )
      fail("BUSINESS_OPERATIONS_ACCESS_DENIED");
    const permitted = (cap) =>
      auth?.authorizeCapability?.(session, cap, {
        businessId: c.businessId,
        mutation: false,
      })?.allowed === true;
    if (!permitted("platform.read") || !permitted("business.read"))
      fail("BUSINESS_OPERATIONS_ACCESS_DENIED");
    return { reservations: permitted("ticketing.read") };
  }
  async function read(input) {
    // Take a stable copy: never infer missing scope or use an unfiltered fallback.
    const c = Object.freeze({ ...input });
    const first = await authority(c);
    if (typeof ticketingApi?.adminListContextualInventory !== "function")
      fail("BUSINESS_OPERATIONS_UNAVAILABLE");
    const query = Object.freeze({
      businessId: c.businessId,
      destinationId: c.destinationId,
      limit: LIMIT + 1,
    });
    const inventory = project(
      await ticketingApi.adminListContextualInventory(query),
      c,
      "inventory",
    );
    const mid = await authority(c);
    if (mid.reservations !== first.reservations)
      fail("BUSINESS_OPERATIONS_ACCESS_DENIED");
    let reservations = null;
    // Dedicated strict owner port is required: global listReservations is not a fallback.
    if (
      first.reservations &&
      typeof ticketingApi.adminListContextualReservations === "function"
    ) {
      reservations = project(
        await ticketingApi.adminListContextualReservations(query),
        c,
        "reservations",
      );
    }
    const last = await authority(c);
    if (last.reservations !== first.reservations)
      fail("BUSINESS_OPERATIONS_ACCESS_DENIED");
    return Object.freeze({
      businessId: c.businessId,
      placeId: c.placeId,
      destinationId: c.destinationId,
      scope: "business-destination",
      inventory,
      reservations,
    });
  }
  return Object.freeze({ read });
}
