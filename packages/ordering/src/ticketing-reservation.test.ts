import { createMoney } from "@touristic/financial";
import { describe, expect, it } from "vitest";

import {
  normalizeOrderId,
  type Order,
  type OrderRepositoryPort,
  type OrderRequestKey,
} from "./index.js";
import {
  quoteTicketingCart,
  createTicketingOrderBinding,
  createTicketingReservationOrderApplicationService,
  normalizeTicketingReservationReference,
  ticketingOrderBindingsEqual,
  type TicketingOrderBinding,
  type TicketingOrderBindingRepositoryPort,
} from "./ticketing-reservation.js";

function binding() {
  const orderId = normalizeOrderId("ord_ticketing_binding_0001");
  if (!orderId) throw new Error("FIXTURE_INVALID");
  const value = createTicketingOrderBinding({
    reservationReference: "trv_ticketing_binding_0001",
    orderId,
    productReference: "tour:volta-a-ilha",
    quantity: 2,
    amount: { minorUnits: 39_800, currency: "BRL" },
    pricingVersion: "ticket-2026-08",
    boundAt: "2026-08-16T18:01:00.000Z",
  });
  if (!value) throw new Error("FIXTURE_INVALID");
  return value;
}

function repositories() {
  const orders = new Map<string, Order>();
  const bindings = new Map<string, TicketingOrderBinding>();
  const orderRepository: OrderRepositoryPort = {
    async findById(orderId) {
      return orders.get(orderId) ?? null;
    },
    async findByRequestKey(requestKey: OrderRequestKey) {
      return (
        [...orders.values()].find((order) => order.requestKey === requestKey) ??
        null
      );
    },
    async save(order) {
      const existing = [...orders.values()].find(
        (candidate) => candidate.requestKey === order.requestKey,
      );
      if (existing && existing.id !== order.id) {
        throw new Error("ORDERING_REQUEST_KEY_CONFLICT");
      }
      orders.set(order.id, order);
      return order;
    },
  };
  const bindingRepository: TicketingOrderBindingRepositoryPort = {
    async findByReservationReference(reference) {
      return bindings.get(reference) ?? null;
    },
    async findByOrderId(orderId) {
      return (
        [...bindings.values()].find((value) => value.orderId === orderId) ??
        null
      );
    },
    async save(value) {
      const existing = bindings.get(value.reservationReference);
      if (existing && !ticketingOrderBindingsEqual(existing, value)) {
        throw new Error("ORDERING_TICKETING_BINDING_CONFLICT");
      }
      bindings.set(value.reservationReference, value);
      return value;
    },
  };
  return { orderRepository, bindingRepository };
}

describe("Ordering Ticketing reservation binding", () => {
  it("normalizes only durable Ticketing reservation identities", () => {
    expect(
      normalizeTicketingReservationReference("trv_ticketing_binding_0001"),
    ).toBe("trv_ticketing_binding_0001");
    expect(
      normalizeTicketingReservationReference("reservation_0001"),
    ).toBeNull();
  });

  it("captures the immutable order/product/price relation", () => {
    const value = binding();
    expect(value).toMatchObject({
      reservationReference: "trv_ticketing_binding_0001",
      productReference: "tour:volta-a-ilha",
      quantity: 2,
      pricingVersion: "ticket-2026-08",
      amount: { minorUnits: 39_800, currency: "BRL" },
      boundAt: "2026-08-16T18:01:00.000Z",
    });
    expect(ticketingOrderBindingsEqual(value, value)).toBe(true);
  });

  it("rejects invalid quantities, zero price and malformed products", () => {
    const orderId = normalizeOrderId("ord_ticketing_binding_0001");
    if (!orderId) throw new Error("FIXTURE_INVALID");
    const common = {
      reservationReference: "trv_ticketing_binding_0001",
      orderId,
      pricingVersion: "ticket-2026-08",
      boundAt: "2026-08-16T18:01:00.000Z",
    };

    expect(
      createTicketingOrderBinding({
        ...common,
        productReference: "tour:volta-a-ilha",
        quantity: 0,
        amount: { minorUnits: 39_800, currency: "BRL" },
      }),
    ).toBeNull();
    expect(
      createTicketingOrderBinding({
        ...common,
        productReference: "tour:volta-a-ilha",
        quantity: 2,
        amount: { minorUnits: 0, currency: "BRL" },
      }),
    ).toBeNull();
    expect(
      createTicketingOrderBinding({
        ...common,
        productReference: "<script>",
        quantity: 2,
        amount: { minorUnits: 39_800, currency: "BRL" },
      }),
    ).toBeNull();
  });

  it("creates the canonical ticketing Order once and replays by reservation", async () => {
    const { orderRepository, bindingRepository } = repositories();
    let allocations = 0;
    const service = createTicketingReservationOrderApplicationService({
      orders: orderRepository,
      bindings: bindingRepository,
      identities: {
        allocateOrderId() {
          allocations += 1;
          return "ord_ticketing_reservation_0001";
        },
      },
    });
    const handoff = {
      reservationReference: "trv_ticketing_reservation_0001",
      productReference: "tour:volta-a-ilha",
      quantity: 2,
      amount: { minorUnits: 39_800, currency: "BRL" },
      pricingVersion: "ticket-2026-08",
      capturedAt: "2026-08-16T18:01:00.000Z",
    };

    const first = await service.placeReservationOrder(handoff);
    const replay = await service.placeReservationOrder(handoff);

    expect(first.order).toMatchObject({
      source: {
        kind: "ticketing_reservation",
        reference: "trv_ticketing_reservation_0001",
      },
      status: "pending_payment",
      pricing: {
        amount: { minorUnits: 39_800, currency: "BRL" },
        pricingVersion: "ticket-2026-08",
      },
    });
    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.order.id).toBe(first.order.id);
    expect(replay.binding).toEqual(first.binding);
    expect(allocations).toBe(1);
  });

  it("rejects a replay that tries to change the financial snapshot", async () => {
    const { orderRepository, bindingRepository } = repositories();
    const service = createTicketingReservationOrderApplicationService({
      orders: orderRepository,
      bindings: bindingRepository,
      identities: {
        allocateOrderId: () => "ord_ticketing_reservation_0002",
      },
    });
    const handoff = {
      reservationReference: "trv_ticketing_reservation_0002",
      productReference: "tour:volta-a-ilha",
      quantity: 1,
      amount: { minorUnits: 19_900, currency: "BRL" },
      pricingVersion: "ticket-2026-08",
      capturedAt: "2026-08-16T18:02:00.000Z",
    };
    await service.placeReservationOrder(handoff);

    await expect(
      service.placeReservationOrder({
        ...handoff,
        amount: { minorUnits: 20_000, currency: "BRL" },
      }),
    ).rejects.toThrow("ORDERING_TICKETING_ORDER_CONFLICT");
  });
});

describe("single seller cart quote", () => {
  const scope = {
    businessId: "b1",
    placeId: "p1",
    destinationId: "ilheus",
    publishedRevision: 4,
  };
  const lines = [2, 1].map((n) => ({
    inventoryId: "inventory-" + n,
    productId: "product-" + n,
    offerId: "offer-" + n,
    quantity: n,
    pricingVersion: "v2",
  }));
  const intent = { requestKey: "attempt-1", publishedRevision: 4, lines };
  const now = "2030-01-01T12:00:00.000Z";
  const quotes = lines.map((line) => {
    const price = line.quantity === 2 ? 12501 : 1700;
    const unitAmount = createMoney(price, "BRL")!;
    return {
      ...scope,
      ...line,
      unitAmount,
      totalAmount: createMoney(price * line.quantity, "BRL")!,
      availableQuantity: 3,
      maxPerReservation: 3,
      observedAt: now,
      expiresAt: "2030-01-01T12:01:00.000Z",
      salesEndAt: "2030-01-01T12:30:00.000Z",
      startsAt: "2030-01-01T13:00:00.000Z",
    };
  });
  const server = { ...scope, now, holderReference: "buyer-1", quotes };
  const withFirst = (delta: Partial<(typeof quotes)[number]>) => ({
    ...server,
    quotes: [{ ...quotes[0]!, ...delta }, quotes[1]!],
  });

  it("prices two lines and replays a reordered intent without extending time", () => {
    const prior = quoteTicketingCart(intent, server);
    expect(prior.amount).toEqual(createMoney(26702, "BRL"));
    expect(prior.expiresAt).toBe("2030-01-01T12:01:00.000Z");
    expect(prior.holdCeilingIfStartedNow).toBe("2030-01-01T12:10:00.000Z");
    expect(
      quoteTicketingCart(
        { ...intent, lines: [...lines].reverse() },
        { ...server, prior, now: "2030-01-01T12:00:10.000Z" },
      ),
    ).toEqual(prior);
    expect(() =>
      quoteTicketingCart(intent, {
        ...server,
        prior,
        holderReference: "other",
      }),
    ).toThrow();
    expect(() =>
      quoteTicketingCart(intent, { ...server, prior, now: prior.expiresAt }),
    ).toThrow();
  });

  it("limits the entire cart by the earliest session", () => {
    const quote = quoteTicketingCart(
      intent,
      withFirst({ startsAt: "2030-01-01T12:00:40.000Z" }),
    );
    expect(quote.expiresAt).toBe("2030-01-01T12:00:39.999Z");
    expect(quote.holdCeilingIfStartedNow).toBe(quote.expiresAt);
  });

  it("rejects mixed scope, stale bindings, unavailable stock and invalid totals", () => {
    for (const delta of [
      { businessId: "other" },
      { destinationId: "foreign" },
      { placeId: "other" },
      { publishedRevision: 3 },
      { pricingVersion: "v3" },
      { offerId: "other" },
      { inventoryId: "other" },
      { productId: "other" },
      { availableQuantity: 1 },
      { maxPerReservation: 1 },
      { totalAmount: createMoney(1, "BRL")! },
      { unitAmount: createMoney(Number.MAX_SAFE_INTEGER, "BRL")! },
      {
        unitAmount: createMoney(12501, "USD")!,
        totalAmount: createMoney(25002, "USD")!,
      },
    ])
      expect(() => quoteTicketingCart(intent, withFirst(delta))).toThrow();
  });

  it("rejects client amounts, coupons, duplicate stock and invalid revisions", () => {
    for (const invalid of [
      { ...intent, amount: 1 },
      { ...intent, coupon: "UNSUPPORTED" },
      { ...intent, lines: [{ ...lines[0]!, price: 1 }, lines[1]!] },
      { ...intent, lines: [lines[0]!, lines[0]!] },
      { ...intent, publishedRevision: 0 },
      { ...intent, publishedRevision: 3 },
    ])
      expect(() => quoteTicketingCart(invalid, server)).toThrow();
  });
  it("rejects sparse selections before mapping", () => {
    const sparse = lines.slice(0, 1);
    sparse.length = 2;
    expect(() =>
      quoteTicketingCart({ ...intent, lines: sparse }, server),
    ).toThrow("TICKETING_CART_INVALID");
  });

  it("rejects sparse or duplicate authoritative inventory", () => {
    const sparse = quotes.slice(0, 1);
    sparse.length = 2;
    for (const invalid of [sparse, [quotes[0]!, quotes[0]!]]) {
      expect(() =>
        quoteTicketingCart(intent, { ...server, quotes: invalid }),
      ).toThrow("TICKETING_CART_INVALID");
    }
  });

  it("rejects normalized impossible calendar dates", () => {
    for (const startsAt of [
      "2030-02-30T12:00:00.000Z",
      "2030-02-29T12:00:00Z",
      "2030-04-31T12:00:00Z",
      "2030-02-01T24:00:00Z",
    ]) {
      expect(() => quoteTicketingCart(intent, withFirst({ startsAt }))).toThrow(
        "TICKETING_CART_INVALID",
      );
    }
  });

  it("accepts dense inventory in reverse order with a real leap day", () => {
    const leap = withFirst({ startsAt: "2032-02-29T12:00:00Z" });
    const quote = quoteTicketingCart(intent, {
      ...leap,
      quotes: [...leap.quotes].reverse(),
    });
    expect(quote.lines.length).toBe(2);
    expect(quote.amount).toEqual(createMoney(26702, "BRL"));
  });
});
