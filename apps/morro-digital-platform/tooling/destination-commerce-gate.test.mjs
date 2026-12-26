const { test } =
  process.env.VITEST === "true"
    ? await import("vitest")
    : await import("node:test");
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDestinationCommerceGate } from "./destination-commerce-gate.mjs";

const id = "fixture";
function fixture() {
  const owner = {
    id,
    version: 1,
    status: "active",
    modules: ["marketplace", "booking", "payments"],
    featureFlags: {},
    center: { lat: 0, lng: 0 },
  };
  const runtime = {
    state: "configured",
    service: { read: async () => ({ status: "found", data: owner }) },
  };
  return {
    owner,
    runtime,
    gate: createDestinationCommerceGate(runtime, { [id]: { id } }, id),
  };
}
// Execute the actual admission block up to the application boundary, offline.
const source = readFileSync(
  new URL(
    "../../../services/ordering/src/checkout-http-transport.ts",
    import.meta.url,
  ),
  "utf8",
);
const block = source.slice(
  source.indexOf("const rate = await this.dependencies.rateLimits.consume"),
  source.indexOf(
    "const fingerprint =",
    source.indexOf("this.dependencies.application.startCheckout"),
  ),
);
const Async = Object.getPrototypeOf(async () => {}).constructor;
function submit(guard, destinationId = id) {
  const from = block.lastIndexOf(
    "try {",
    block.indexOf("this.dependencies.application.startCheckout"),
  );
  const body = block.slice(from + 5).replaceAll("!.", ".");
  const run = new Async(
    "selected",
    "context",
    "errorResponse",
    "correlationId",
    body + "return result;",
  );
  const app = { startCheckout: async () => 200 };
  return run.call(
    {
      dependencies: {
        allowCommerce: guard,
        ticketingApplication: app,
        reservationPayable: async () => true,
      },
    },
    { kind: "ticketing", value: {} },
    { destinationId },
    (status) => status,
    "test",
  );
}
test("previously authorized handoff rechecks owner", async () => {
  const { gate, owner } = fixture();
  assert.equal(await submit(gate), 200);
  owner.version++;
  owner.featureFlags.payments = false;
  assert.equal(await submit(gate), 403);
});
for (const [name, change] of Object.entries({
  booking: (x) => (x.owner.featureFlags.booking = false),
  marketplace: (x) => (x.owner.featureFlags.marketplace = false),
  malformed: (x) => (x.owner.featureFlags.payments = "false"),
  suspended: (x) => (x.owner.status = "suspended"),
  wrongOwner: (x) => (x.owner.id = "foreign"),
  unavailable: (x) =>
    (x.runtime.service.read = async () => {
      throw Error("unavailable");
    }),
  staleResult: (x) =>
    (x.runtime.service.read = async () => ({ status: "stale", data: x.owner })),
  missingVersion: (x) => delete x.owner.version,
}))
  test(name, async () => {
    const x = fixture();
    change(x);
    assert.equal(await submit(x.gate), 403);
  });
test("foreign context and missing permission port", async () => {
  assert.equal(await submit(fixture().gate, "foreign"), 403);
  assert.equal(await submit(undefined), 403);
});
test("free restaurant booking and independent business checkout", async () => {
  const { gate, owner } = fixture();
  owner.featureFlags.payments = false;
  assert.equal(await gate(id, "noDeposit"), true);
  assert.equal(await gate(id, "restaurant"), false);
  owner.featureFlags = { booking: false };
  assert.equal(await gate(id, "noDeposit"), false);
  assert.equal(await gate(id, "business"), true);
});
function fragment(path, start, stop) {
  const s = readFileSync(
    new URL("../../../services/" + path, import.meta.url),
    "utf8",
  );
  const a = typeof start === "string" ? s.indexOf(start) : s.search(start),
    b = s.indexOf(stop, a);
  assert.ok(a >= 0 && b > a);
  return s.slice(a, b);
}
test("ticketing before holder write and hold", async () => {
  const guard = fragment(
    "ticketing/src/public-http-transport.ts",
    /if\s*\(\s*!inventory\.destinationId\b/,
    "const requestKey = createTicketReservationRequestKey",
  );
  const run = new Async(
    "inventory",
    "response",
    "correlation",
    guard + "return 200;",
  );
  const { gate, owner } = fixture();
  const check = (destinationId) =>
    run.call(
      { dependencies: { allowCommerce: gate, destinationId: id } },
      { destinationId },
      (s) => s,
      "test",
    );
  assert.equal(await check(id), 200);
  assert.equal(await check("foreign"), 403);
  owner.featureFlags.booking = false;
  assert.equal(await check(id), 403);
});
test("card submit and replay require fresh permission", async () => {
  const guard = fragment(
    "ordering/src/card-payment-http-transport.ts",
    "const action = {",
    "if (payment.providerReference",
  );
  const run = new Async(
    "order",
    "access",
    "errorResponse",
    "correlationId",
    guard + "return 200;",
  );
  const { gate, owner } = fixture();
  const check = () =>
    run.call(
      { dependencies: { allowCommerce: gate } },
      { source: { kind: "ticketing_reservation" } },
      { destinationId: id },
      (s) => s,
      "test",
    );
  assert.equal(await check(), 200);
  owner.featureFlags.payments = false;
  assert.equal(await check(), 403);
});
test("recheck before provider after order work", async () => {
  const guard = fragment(
    "ordering/src/checkout-http-transport.ts",
    'throw new Error("CHECKOUT_PROVIDER_REQUEST_INVALID");',
    "const providerSession =",
  )
    .split(";")
    .slice(1)
    .join(";");
  const run = new Async(
    "context",
    "selected",
    "errorResponse",
    "correlationId",
    guard + "return 200;",
  );
  const { gate, owner } = fixture();
  owner.featureFlags.payments = false;
  assert.equal(
    await run.call(
      { dependencies: { allowCommerce: gate } },
      { destinationId: id },
      { kind: "ticketing" },
      (s) => s,
      "test",
    ),
    403,
  );
});
test("restaurant uses locked slot destination and deposit policy", async () => {
  const s = readFileSync(
    new URL("./commerce-api.mjs", import.meta.url),
    "utf8",
  );
  const start = s.indexOf("async assertDestination(");
  const method = s.slice(start, s.indexOf("},", start) + 1);
  const { gate, owner } = fixture();
  const check = Function(
    "runtime",
    "allowCommerce",
    "CommerceHttpInputError",
    "return ({" + method + "}).assertDestination",
  )({ destinationId: id }, gate, Error);
  const body = fragment(
    "commerce/src/mysql-restaurant-reservation-repository.ts",
    "if (!input.assertDestination)",
    "if (!isRestaurantSlotBookable",
  );
  const run = new Async(
    "input",
    "slot",
    "selectReservationByRequestKey",
    "connection",
    "assertReplay",
    "committedGuests",
    "createRestaurantSlotAvailability",
    "expireStaleHolds",
    "heldAt",
    "requestKey",
    "id",
    "holderReference",
    "partySize",
    body + "return 200;",
  );
  const identity = fragment(
    "commerce/src/mysql-restaurant-reservation-repository.ts",
    "function assertReplay(",
    "function depositColumns(",
  );
  const verify = Function(
    "reservation",
    "input",
    identity.slice(identity.indexOf("  if ("), identity.lastIndexOf("}")),
  );
  let commits = 0,
    writes = 0;
  const invoke = (destinationId, kind, prior, patch = {}) => {
    let row = prior && {
      destinationId,
      slotId: "slot",
      depositPolicy: { kind: prior },
      status: "held",
      ...patch,
    };
    return run(
      { assertDestination: check },
      { destinationId, id: "slot", depositPolicy: { kind } },
      () => row,
      {
        commit() {
          commits++;
        },
      },
      verify,
      () => 0,
      () => ({}),
      () => {
        writes++;
        if (row) row = { ...row, status: "expired" };
      },
    );
  };
  assert.equal(await invoke(id, "required"), 200);
  owner.featureFlags.payments = false;
  writes = 0;
  await assert.rejects(invoke(id, "required"), /403/);
  assert.equal(writes, 0);
  assert.equal(await invoke(id, "none"), 200);
  assert.equal(writes, 1);
  writes = 0;
  await assert.rejects(invoke("foreign", "none"), /403/);
  for (const patch of [{ slotId: "other" }, { destinationId: "other" }])
    await assert.rejects(invoke(id, "none", "none", patch), /REPLAY_CONFLICT/);
  await assert.rejects(invoke(id, "none", "required"), /403/);
  assert.equal(writes, 0);
  assert.equal(commits, 0);
  const free = await invoke(id, "required", "none");
  assert.equal(free.reservation.status, "expired");
  assert.equal(free.replayed, true);
  assert.equal(free.reservation.depositPolicy.kind, "none");
  assert.equal(commits, 1);
  owner.featureFlags.booking = false;
  await assert.rejects(invoke(id, "none"), /403/);
});
