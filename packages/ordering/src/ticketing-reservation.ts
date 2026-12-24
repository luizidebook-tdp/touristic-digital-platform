import {
  addMoney,
  createMoney,
  normalizeFinancialTimestamp,
  type Money,
} from "@touristic/financial";

import {
  capturePricingSnapshot,
  createOrder,
  createPricingQuote,
  createTicketingOrderRequestKey,
  normalizeOrderId,
  normalizeOrderSourceReference,
  type Order,
  type OrderId,
  type OrderRepositoryPort,
} from "./index.js";

const RESERVATION_REFERENCE = /^trv_[A-Za-z0-9_-]{8,116}$/u;
const PRODUCT_REFERENCE = /^[A-Za-z0-9:_-]{2,120}$/u;
const PRICING_VERSION = /^[A-Za-z0-9._:-]{1,80}$/u;

export interface TicketingOrderBinding {
  readonly reservationReference: string;
  readonly orderId: OrderId;
  readonly productReference: string;
  readonly quantity: number;
  readonly amount: Money;
  readonly pricingVersion: string;
  readonly boundAt: string;
}

export interface TicketingOrderBindingRepositoryPort {
  findByReservationReference(
    reservationReference: string,
  ): Promise<TicketingOrderBinding | null>;
  findByOrderId(orderId: OrderId): Promise<TicketingOrderBinding | null>;
  save(binding: TicketingOrderBinding): Promise<TicketingOrderBinding>;
}

export interface TicketingReservationOrderHandoff {
  readonly reservationReference: unknown;
  readonly productReference: unknown;
  readonly quantity: unknown;
  readonly amount: unknown;
  readonly pricingVersion: unknown;
  readonly capturedAt: unknown;
}

export interface TicketingReservationOrderResult {
  readonly order: Order;
  readonly binding: TicketingOrderBinding;
  readonly replayed: boolean;
}

export interface TicketingReservationOrderApplicationService {
  placeReservationOrder(
    handoff: TicketingReservationOrderHandoff,
  ): Promise<TicketingReservationOrderResult>;
}

export interface TicketingReservationOrderIdentityPort {
  allocateOrderId(): unknown;
}

function normalizeString(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= maxLength
    ? normalized
    : "";
}

export function normalizeTicketingReservationReference(
  value: unknown,
): string | null {
  const normalized = normalizeString(value, 120);
  return RESERVATION_REFERENCE.test(normalized) ? normalized : null;
}

export function createTicketingOrderBinding(input: {
  readonly reservationReference: unknown;
  readonly orderId: unknown;
  readonly productReference: unknown;
  readonly quantity: unknown;
  readonly amount: unknown;
  readonly pricingVersion: unknown;
  readonly boundAt: unknown;
}): TicketingOrderBinding | null {
  const reservationReference = normalizeTicketingReservationReference(
    input.reservationReference,
  );
  const orderId = normalizeOrderId(input.orderId);
  const productReference = normalizeString(input.productReference, 120);
  const quantity =
    typeof input.quantity === "number" &&
    Number.isSafeInteger(input.quantity) &&
    input.quantity > 0 &&
    input.quantity <= 20
      ? input.quantity
      : null;
  const amountInput = input.amount as Partial<Money> | null | undefined;
  const amount = createMoney(amountInput?.minorUnits, amountInput?.currency);
  const pricingVersion = normalizeString(input.pricingVersion, 80);
  const boundAt = normalizeFinancialTimestamp(input.boundAt);

  if (
    !reservationReference ||
    !orderId ||
    !PRODUCT_REFERENCE.test(productReference) ||
    !quantity ||
    !amount ||
    amount.minorUnits <= 0 ||
    !PRICING_VERSION.test(pricingVersion) ||
    !boundAt
  ) {
    return null;
  }

  return Object.freeze({
    reservationReference,
    orderId,
    productReference,
    quantity,
    amount,
    pricingVersion,
    boundAt: new Date(boundAt).toISOString(),
  });
}

export function ticketingOrderBindingsEqual(
  left: TicketingOrderBinding,
  right: TicketingOrderBinding,
): boolean {
  return (
    left.reservationReference === right.reservationReference &&
    left.orderId === right.orderId &&
    left.productReference === right.productReference &&
    left.quantity === right.quantity &&
    left.amount.minorUnits === right.amount.minorUnits &&
    left.amount.currency === right.amount.currency &&
    left.pricingVersion === right.pricingVersion &&
    left.boundAt === right.boundAt
  );
}

interface NormalizedHandoff {
  readonly reservationReference: string;
  readonly productReference: string;
  readonly quantity: number;
  readonly amount: Money;
  readonly pricingVersion: string;
  readonly capturedAt: string;
}

function normalizeHandoff(
  input: TicketingReservationOrderHandoff,
): NormalizedHandoff | null {
  const reservationReference = normalizeTicketingReservationReference(
    input.reservationReference,
  );
  const productReference = normalizeString(input.productReference, 120);
  const quantity =
    typeof input.quantity === "number" &&
    Number.isSafeInteger(input.quantity) &&
    input.quantity > 0 &&
    input.quantity <= 20
      ? input.quantity
      : null;
  const amountInput = input.amount as Partial<Money> | null | undefined;
  const amount = createMoney(amountInput?.minorUnits, amountInput?.currency);
  const pricingVersion = normalizeString(input.pricingVersion, 80);
  const capturedAt = normalizeFinancialTimestamp(input.capturedAt);
  if (
    !reservationReference ||
    !PRODUCT_REFERENCE.test(productReference) ||
    !quantity ||
    !amount ||
    amount.minorUnits <= 0 ||
    !PRICING_VERSION.test(pricingVersion) ||
    !capturedAt
  ) {
    return null;
  }
  return Object.freeze({
    reservationReference,
    productReference,
    quantity,
    amount,
    pricingVersion,
    capturedAt: new Date(capturedAt).toISOString(),
  });
}

function assertOrderMatchesHandoff(order: Order, handoff: NormalizedHandoff) {
  if (
    order.source.kind !== "ticketing_reservation" ||
    order.source.reference !== handoff.reservationReference ||
    order.requestKey !==
      createTicketingOrderRequestKey(handoff.reservationReference) ||
    order.pricing.planId !== handoff.reservationReference ||
    order.pricing.planName !== handoff.productReference ||
    order.pricing.amount.minorUnits !== handoff.amount.minorUnits ||
    order.pricing.amount.currency !== handoff.amount.currency ||
    order.pricing.pricingVersion !== handoff.pricingVersion ||
    order.pricing.capturedAt !== handoff.capturedAt ||
    order.status === "cancelled"
  ) {
    throw new Error("ORDERING_TICKETING_ORDER_CONFLICT");
  }
}

function bindingFor(order: Order, handoff: NormalizedHandoff) {
  const binding = createTicketingOrderBinding({
    reservationReference: handoff.reservationReference,
    orderId: order.id,
    productReference: handoff.productReference,
    quantity: handoff.quantity,
    amount: handoff.amount,
    pricingVersion: handoff.pricingVersion,
    boundAt: order.createdAt,
  });
  if (!binding) throw new Error("ORDERING_TICKETING_BINDING_INVALID");
  return binding;
}

export function createTicketingReservationOrderApplicationService(dependencies: {
  readonly orders: OrderRepositoryPort;
  readonly bindings: TicketingOrderBindingRepositoryPort;
  readonly identities: TicketingReservationOrderIdentityPort;
}): TicketingReservationOrderApplicationService {
  const service: TicketingReservationOrderApplicationService = {
    async placeReservationOrder(input) {
      const handoff = normalizeHandoff(input);
      if (!handoff) throw new Error("ORDERING_TICKETING_HANDOFF_INVALID");
      const requestKey = createTicketingOrderRequestKey(
        handoff.reservationReference,
      );
      if (!requestKey) throw new Error("ORDERING_TICKETING_HANDOFF_INVALID");

      let order = await dependencies.orders.findByRequestKey(requestKey);
      let replayed = order !== null;
      if (!order) {
        const orderId = normalizeOrderId(
          dependencies.identities.allocateOrderId(),
        );
        const source = normalizeOrderSourceReference(
          handoff.reservationReference,
          "ticketing_reservation",
        );
        const quote = createPricingQuote({
          planId: handoff.reservationReference,
          planName: handoff.productReference,
          minorUnits: handoff.amount.minorUnits,
          currency: handoff.amount.currency,
          pricingVersion: handoff.pricingVersion,
        });
        const snapshot = quote
          ? capturePricingSnapshot(quote, handoff.capturedAt)
          : null;
        if (!orderId || !source || !snapshot) {
          throw new Error("ORDERING_TICKETING_ORDER_INVALID");
        }
        const proposed = createOrder({
          id: orderId,
          requestKey,
          source,
          status: "pending_payment",
          pricing: snapshot,
          createdAt: handoff.capturedAt,
        });
        if (!proposed) throw new Error("ORDERING_TICKETING_ORDER_INVALID");
        try {
          order = await dependencies.orders.save(proposed);
        } catch (error) {
          if (
            !(error instanceof Error) ||
            error.message !== "ORDERING_REQUEST_KEY_CONFLICT"
          ) {
            throw error;
          }
          order = await dependencies.orders.findByRequestKey(requestKey);
          if (!order) throw new Error("ORDERING_TICKETING_ORDER_CONFLICT");
          replayed = true;
        }
      }

      assertOrderMatchesHandoff(order, handoff);
      const expectedBinding = bindingFor(order, handoff);
      const binding = await dependencies.bindings.save(expectedBinding);
      if (!ticketingOrderBindingsEqual(binding, expectedBinding)) {
        throw new Error("ORDERING_TICKETING_BINDING_CONFLICT");
      }

      return Object.freeze({ order, binding, replayed });
    },
  };

  return Object.freeze(service);
}

type StoreScope = Readonly<{
  destinationId: string;
  businessId: string;
  placeId: string;
  publishedRevision: number;
}>;

type CartSelection = Readonly<{
  productId: string;
  offerId: string;
  inventoryId: string;
  pricingVersion: string;
  quantity: number;
}>;

type ServerLine = StoreScope &
  CartSelection &
  Readonly<{
    unitAmount: Money;
    totalAmount: Money;
    availableQuantity: number;
    maxPerReservation: number;
    observedAt: string;
    expiresAt: string;
    startsAt: string;
    salesEndAt: string;
  }>;

// Server inputs must come from current owner, published bindings and Ticketing.
// This quote grants no reservation. Only the inventory transaction can do that.
export function quoteTicketingCart(
  intent: Readonly<{
    requestKey: string;
    publishedRevision: number;
    lines: readonly CartSelection[];
  }>,
  server: StoreScope &
    Readonly<{
      holderReference: string;
      now: string;
      quotes: readonly ServerLine[];
      prior?: Readonly<{
        identity: string;
        expiresAt: string;
        holdCeilingIfStartedNow: string;
      }>;
    }>,
) {
  const fail = (): never => {
    throw new Error("TICKETING_CART_INVALID");
  };
  const instant = (value: string) => {
    const normalized = normalizeFinancialTimestamp(value);
    const time = Date.parse(normalized);
    if (!Number.isFinite(time) || normalized !== value) fail();
    const canonical = new Date(time).toISOString();
    return value === canonical || value === canonical.replace(".000Z", "Z")
      ? time
      : fail();
  };
  const validId = (v: unknown) =>
    typeof v === "string" && v.length > 0 && v.trim() === v;
  const now = instant(server.now);
  const { businessId, placeId, destinationId, holderReference } = server;
  if (
    ![
      intent.requestKey,
      businessId,
      placeId,
      destinationId,
      holderReference,
    ].every(validId) ||
    !Number.isSafeInteger(server.publishedRevision) ||
    server.publishedRevision < 1 ||
    intent.publishedRevision !== server.publishedRevision ||
    Object.keys(intent).sort().join("|") !==
      "lines|publishedRevision|requestKey" ||
    !Array.isArray(intent.lines) ||
    !Array.isArray(server.quotes) ||
    !intent.lines.length ||
    intent.lines.length !== server.quotes.length
  )
    fail();
  const byInventory = new Map<string, ServerLine>();
  for (let i = 0; i < intent.lines.length; i++) {
    if (!Object.hasOwn(intent.lines, i) || !Object.hasOwn(server.quotes, i))
      fail();
    const quote = server.quotes[i] ?? fail();
    if (!intent.lines[i] || byInventory.has(quote.inventoryId)) fail();
    byInventory.set(quote.inventoryId, quote);
  }
  const offers = new Set<string>();
  let expiry = now + 60_000;
  let holdLimit = now + 600_000;
  const lines = intent.lines
    .map((line: CartSelection) => {
      const q = byInventory.get(line.inventoryId) ?? fail();
      const observed = instant(q.observedAt);
      if (
        Object.keys(line).sort().join("|") !==
          "inventoryId|offerId|pricingVersion|productId|quantity" ||
        ![q.productId, q.offerId, q.inventoryId, q.pricingVersion].every(
          validId,
        ) ||
        !PRICING_VERSION.test(q.pricingVersion) ||
        q.businessId !== businessId ||
        q.placeId !== placeId ||
        q.destinationId !== destinationId ||
        q.publishedRevision !== server.publishedRevision ||
        q.offerId !== line.offerId ||
        q.productId !== line.productId ||
        q.pricingVersion !== line.pricingVersion ||
        q.quantity !== line.quantity ||
        offers.has(q.offerId) ||
        observed > now ||
        ![q.availableQuantity, q.maxPerReservation, q.quantity].every(
          Number.isSafeInteger,
        ) ||
        q.quantity < 1 ||
        q.quantity > Math.min(20, q.availableQuantity, q.maxPerReservation)
      )
        fail();
      byInventory.delete(q.inventoryId);
      offers.add(q.offerId);
      const unit =
        createMoney(q.unitAmount.minorUnits, q.unitAmount.currency) ?? fail();
      const amount =
        createMoney(unit.minorUnits * q.quantity, unit.currency) ?? fail();
      if (
        !amount.minorUnits ||
        amount.currency !== q.totalAmount.currency ||
        amount.minorUnits !== q.totalAmount.minorUnits
      )
        fail();
      holdLimit = Math.min(holdLimit, instant(q.startsAt) - 1);
      expiry = Math.min(
        expiry,
        observed + 60_000,
        instant(q.expiresAt),
        instant(q.salesEndAt),
        holdLimit,
      );
      return Object.freeze({
        inventoryId: q.inventoryId,
        productId: q.productId,
        offerId: q.offerId,
        pricingVersion: q.pricingVersion,
        quantity: q.quantity,
        unit,
        amount,
      });
    })
    .sort((a, b) =>
      a.inventoryId < b.inventoryId
        ? -1
        : a.inventoryId > b.inventoryId
          ? 1
          : 0,
    );
  if (byInventory.size !== 0) fail();
  const amount = lines.map((line) => line.amount).reduce(addMoney);
  const identity = JSON.stringify([
    holderReference,
    intent.requestKey,
    businessId,
    destinationId,
    placeId,
    server.publishedRevision,
    lines,
  ]);
  if (server.prior) {
    if (server.prior.identity !== identity) fail();
    expiry = Math.min(expiry, instant(server.prior.expiresAt));
    holdLimit = Math.min(
      holdLimit,
      instant(server.prior.holdCeilingIfStartedNow),
    );
    expiry = Math.min(expiry, holdLimit);
  }
  if (expiry <= now) fail();
  return Object.freeze({
    identity,
    lines: Object.freeze(lines),
    amount,
    expiresAt: new Date(expiry).toISOString(),
    holdCeilingIfStartedNow: new Date(holdLimit).toISOString(),
  });
}
