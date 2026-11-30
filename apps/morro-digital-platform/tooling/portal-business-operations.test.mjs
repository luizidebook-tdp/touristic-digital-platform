import { test } from "vitest";
import assert from "node:assert/strict";
import { createBusinessPortalOperations } from "./portal-business-operations.mjs";
const actor = { subject: "op", sessionId: "session", role: "PLATFORM_ADMIN" };
const context = {
  request: { method: "GET" },
  actor,
  businessId: "business-1",
  placeId: "place-1",
  destinationId: "morro",
};
const date = "2026-11-29T12:00:00.000Z";
const inventory = {
  businessId: context.businessId,
  offer: {
    id: "inv1",
    destinationId: "morro",
    label: "Sunset",
    unitAmount: { minorUnits: 5000, currency: "BRL" },
    capacity: 100,
    enabled: true,
    startsAt: date,
    endsAt: date,
    secret: "PRIVATE",
  },
  committedQuantity: 20,
  availableQuantity: 80,
  reservationCount: 10,
};
const reservation = {
  businessId: context.businessId,
  inventoryLabel: "Sunset",
  reservation: {
    id: "res1",
    inventoryId: "inv1",
    destinationId: "morro",
    quantity: 2,
    status: "held",
    createdAt: date,
    holderReference: "PRIVATE",
    orderId: "PRIVATE",
    paymentId: "PRIVATE",
    requestKey: "PRIVATE",
  },
};
function fixture() {
  const f = {
    calls: [],
    session: actor,
    grant: true,
    caps: new Set(["platform.read", "business.read", "ticketing.read"]),
    inventory: [inventory],
    reservations: [reservation],
    onInventory: null,
    onReservation: null,
  };
  const ports = {
    authApi: { resolveSession: async () => f.session },
    auth: {
      isPlatformWideAuthRole: (r) => r === "PLATFORM_ADMIN",
      authorizeCapability: (_s, c, o) => ({
        allowed:
          f.caps.has(c) &&
          o.businessId === context.businessId &&
          o.mutation === false,
      }),
    },
    authorizeCmsPlaceRead: async (c) =>
      f.grant && c.placeId === context.placeId,
    ticketingApi: {
      adminListContextualInventory: async (q) => {
        f.calls.push(["inventory", q]);
        f.onInventory?.();
        return { status: "found", data: f.inventory };
      },
      adminListContextualReservations: async (q) => {
        f.calls.push(["reservations", q]);
        f.onReservation?.();
        return { status: "found", data: f.reservations };
      },
      adminListReservations: () => assert.fail("global fallback"),
    },
  };
  return { f, ports, read: createBusinessPortalOperations(ports).read };
}
test("owner queries are scoped; return allowlist without private references", async () => {
  const { f, read } = fixture();
  const r = await read(context);
  assert.deepEqual(f.calls, [
    [
      "inventory",
      { businessId: "business-1", destinationId: "morro", limit: 51 },
    ],
    [
      "reservations",
      { businessId: "business-1", destinationId: "morro", limit: 51 },
    ],
  ]);
  assert.equal(r.scope, "business-destination");
  assert.equal(r.inventory.rows[0].availableQuantity, 80);
  assert.equal(r.reservations.rows[0].quantity, 2);
  assert.doesNotMatch(
    JSON.stringify(r),
    /PRIVATE|holderReference|paymentId|orderId|requestKey/,
  );
});
test("missing exact grant denies before owner call", async () => {
  const { f, read } = fixture();
  f.grant = false;
  await assert.rejects(read(context), /ACCESS_DENIED/);
  assert.equal(f.calls.length, 0);
});
test("default authority denies", async () => {
  const { f, ports } = fixture();
  delete ports.authorizeCmsPlaceRead;
  await assert.rejects(
    createBusinessPortalOperations(ports).read(context),
    /ACCESS_DENIED/,
  );
  assert.equal(f.calls.length, 0);
});
test("delegation, bad scope and invalid identifiers deny", async () => {
  for (const patch of [
    { effectiveUser: { id: "other" } },
    { destinationId: "" },
    { destinationId: "bad_id" },
    { businessId: "" },
    { placeId: "other" },
    { businessId: "business-1 " },
  ]) {
    const { f, read } = fixture();
    await assert.rejects(read({ ...context, ...patch }), /ACCESS_DENIED/);
    assert.equal(f.calls.length, 0);
  }
});
test("different session identity denied", async () => {
  const { f, read } = fixture();
  f.session = { ...actor, sessionId: "other" };
  await assert.rejects(read(context), /ACCESS_DENIED/);
  assert.equal(f.calls.length, 0);
});
test("business capability cannot be replaced by ticketing capability", async () => {
  const { f, read } = fixture();
  f.caps.delete("business.read");
  await assert.rejects(read(context), /ACCESS_DENIED/);
  assert.equal(f.calls.length, 0);
});
test("reservation capability absent: no reservation owner call", async () => {
  const { f, read } = fixture();
  f.caps.delete("ticketing.read");
  const r = await read(context);
  assert.equal(r.reservations, null);
  assert.equal(f.calls.length, 1);
});
test("strict reservation port absent: no global fallback", async () => {
  const { f, ports } = fixture();
  delete ports.ticketingApi.adminListContextualReservations;
  const r = await createBusinessPortalOperations(ports).read(context);
  assert.equal(r.reservations, null);
  assert.equal(f.calls.length, 1);
});
test("grant revoked while reading: no result", async () => {
  const { f, read } = fixture();
  f.onInventory = () => (f.grant = false);
  await assert.rejects(read(context), /ACCESS_DENIED/);
  assert.equal(f.calls.length, 1);
});
test("ticketing capability revoked while reading: no result", async () => {
  const { f, read } = fixture();
  f.onReservation = () => f.caps.delete("ticketing.read");
  await assert.rejects(read(context), /ACCESS_DENIED/);
});
test("reject cross business, destination and duplicate inventory rows", async () => {
  for (const rows of [
    [{ ...inventory, businessId: "other" }],
    [{ ...inventory, offer: { ...inventory.offer, destinationId: "other" } }],
    [inventory, inventory],
  ]) {
    const { f, read } = fixture();
    f.inventory = rows;
    await assert.rejects(read(context), /IDENTITY_MISMATCH/);
  }
});
test("reject cross business, destination and duplicate reservation rows", async () => {
  for (const rows of [
    [{ ...reservation, businessId: "other" }],
    [
      {
        ...reservation,
        reservation: { ...reservation.reservation, destinationId: "other" },
      },
    ],
    [reservation, reservation],
  ]) {
    const { f, read } = fixture();
    f.reservations = rows;
    await assert.rejects(read(context), /IDENTITY_MISMATCH/);
  }
});
test("reject malformed quantities and currency", async () => {
  for (const row of [
    { ...inventory, availableQuantity: 101 },
    { ...inventory, committedQuantity: -1 },
    {
      ...inventory,
      offer: {
        ...inventory.offer,
        unitAmount: { minorUnits: 1.5, currency: "BRL" },
      },
    },
  ]) {
    const { f, read } = fixture();
    f.inventory = [row];
    await assert.rejects(read(context), /PROJECTION_INVALID/);
  }
});
test("empty scope distinct from unavailable", async () => {
  const { f, ports, read } = fixture();
  f.inventory = [];
  f.reservations = [];
  const r = await read(context);
  assert.deepEqual(r.inventory, { rows: [], hasMore: false });
  assert.deepEqual(r.reservations, { rows: [], hasMore: false });
  ports.ticketingApi.adminListContextualInventory = async () => ({
    status: "unavailable",
  });
  await assert.rejects(read(context), /UNAVAILABLE/);
});
test("bounded results, marker and no inferred totals", async () => {
  const { f, read } = fixture();
  f.inventory = Array.from({ length: 51 }, (_, i) => ({
    ...inventory,
    offer: { ...inventory.offer, id: "inv" + i },
  }));
  const r = await read(context);
  assert.equal(r.inventory.rows.length, 50);
  assert.equal(r.inventory.hasMore, true);
  assert.equal("total" in r.inventory, false);
});

test("non-GET request never reaches owner", async () => {
  const { f, read } = fixture();
  await assert.rejects(
    read({ ...context, request: { method: "POST" } }),
    /ACCESS_DENIED/,
  );
  assert.equal(f.calls.length, 0);
});
test("incomplete session identity denied", async () => {
  const { f, read } = fixture();
  const incomplete = { ...actor, sessionId: undefined };
  f.session = incomplete;
  await assert.rejects(
    read({ ...context, actor: incomplete }),
    /ACCESS_DENIED/,
  );
  assert.equal(f.calls.length, 0);
});
test("reject inconsistent available counts within capacity", async () => {
  for (const availableQuantity of [0, 79, 81, 100]) {
    const { f, read } = fixture();
    f.inventory = [{ ...inventory, availableQuantity }];
    await assert.rejects(read(context), /PROJECTION_INVALID/);
  }
});
test("historical overcommit permits only zero available", async () => {
  const { f, read } = fixture();
  f.inventory = [
    { ...inventory, committedQuantity: 120, availableQuantity: 0 },
  ];
  assert.equal((await read(context)).inventory.rows[0].availableQuantity, 0);
  f.inventory = [
    { ...inventory, committedQuantity: 120, availableQuantity: 1 },
  ];
  await assert.rejects(read(context), /PROJECTION_INVALID/);
});

test("inventory rejects missing contextual port even when a global port exists", async () => {
  const { ports, f } = fixture();
  delete ports.ticketingApi.adminListContextualInventory;
  ports.ticketingApi.adminListInventory = async () => {
    assert.fail("global inventory fallback");
  };
  await assert.rejects(
    createBusinessPortalOperations(ports).read(context),
    /BUSINESS_OPERATIONS_UNAVAILABLE/,
  );
  assert.equal(f.calls.length, 0);
});
test("inventory propagates contextual integrity conflict, no fallback", async () => {
  const { ports, read, f } = fixture();
  ports.ticketingApi.adminListContextualInventory = async () => ({
    status: "conflict",
    data: null,
    error: "TICKETING_ADMIN_CONTEXT_INTEGRITY_CONFLICT",
  });
  ports.ticketingApi.adminListInventory = () =>
    assert.fail("global inventory fallback");
  await assert.rejects(
    read(context),
    /TICKETING_ADMIN_CONTEXT_INTEGRITY_CONFLICT/,
  );
  assert.equal(f.calls.length, 0);
});
test("reservations propagate contextual integrity conflict", async () => {
  const { ports, read, f } = fixture();
  ports.ticketingApi.adminListContextualReservations = async () => ({
    status: "conflict",
    data: null,
    error: "TICKETING_ADMIN_CONTEXT_INTEGRITY_CONFLICT",
  });
  await assert.rejects(
    read(context),
    /TICKETING_ADMIN_CONTEXT_INTEGRITY_CONFLICT/,
  );
  assert.equal(f.calls.length, 1);
});
