import mysql, { type Pool } from "mysql2/promise";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  createTicketInventoryOffer,
  createTicketReservationRequestKey,
} from "@touristic/ticketing/reservations";

import {
  TicketingPublicHttpTransport,
  type TicketingPublicHttpTransportDependencies,
} from "./public-http-transport.js";
import {
  MySqlTicketReservationRepository,
  applyTicketingM150ReservationSchema,
  createTicketReservationApplicationService,
  createTicketingMySqlPoolFromEnvironment,
} from "./index.js";

const databaseUrl = process.env.TICKETING_DATABASE_URL;
const adminUrl = process.env.MYSQL_ADMIN_DATABASE_URL;
const describeMySql = databaseUrl && adminUrl ? describe : describe.skip;

function offer(
  input: {
    readonly id?: string;
    readonly amount?: number;
    readonly pricingVersion?: string;
    readonly capacity?: number;
    readonly updatedAt?: string;
  } = {},
) {
  const value = createTicketInventoryOffer({
    id: input.id ?? "tin_reservation_mysql_0001",
    destinationId: "morro-de-sao-paulo",
    product: { kind: "tour", reference: "volta-a-ilha" },
    label: "Volta a Ilha",
    unitAmount: { minorUnits: input.amount ?? 19_900, currency: "BRL" },
    pricingVersion: input.pricingVersion ?? "ticket-2026-08-v1",
    capacity: input.capacity ?? 1,
    maxPerReservation: 1,
    salesStartAt: "2026-08-16T12:00:00.000Z",
    salesEndAt: "2026-08-16T19:00:00.000Z",
    startsAt: "2026-08-16T20:00:00.000Z",
    endsAt: "2026-08-17T02:00:00.000Z",
    createdAt: "2026-08-16T10:00:00.000Z",
    updatedAt: input.updatedAt ?? "2026-08-16T10:00:00.000Z",
  });
  if (!value) throw new Error("FIXTURE_INVALID");
  return value;
}

function requestKey(inventoryId: string, attempt: string) {
  const value = createTicketReservationRequestKey(inventoryId, attempt);
  if (!value) throw new Error("FIXTURE_INVALID");
  return value;
}

// Synthetic driver boundary tests run even without a configured MySQL instance.
// The existing physical MySQL scenarios below remain unchanged.
describe("reservation hold deadlock recovery boundary", () => {
  const inventory = offer({ capacity: 1 });
  const input = {
    reservationId: "trv_deadlock_mysql_0001",
    requestKey: requestKey(inventory.id, "deadlock_attempt_0001"),
    inventoryId: inventory.id,
    holderReference: "holder_deadlock_0001",
    quantity: 1,
    heldAt: "2026-08-16T18:00:00.000Z",
    expiresAt: "2026-08-16T18:10:00.000Z",
    actorReference: "reservation_api",
  } as const;
  function deadlock() {
    return Object.assign(new Error("Deadlock found"), {
      code: "ER_LOCK_DEADLOCK",
      errno: 1213,
      sqlState: "40001",
    });
  }
  function driver(
    options: {
      workError?: Error;
      failAt?: "reservation" | "event";
      committed?: number;
      rollbackError?: Error;
      commitError?: Error;
      releaseError?: Error;
    } = {},
  ) {
    const row = {
      inventory_id: inventory.id,
      destination_id: inventory.destinationId,
      product_kind: inventory.product.kind,
      product_reference: inventory.product.reference,
      label: inventory.label,
      unit_amount_minor: inventory.unitAmount.minorUnits,
      currency: inventory.unitAmount.currency,
      pricing_version: inventory.pricingVersion,
      capacity: inventory.capacity,
      max_per_reservation: inventory.maxPerReservation,
      sales_start_at: inventory.salesStartAt,
      sales_end_at: inventory.salesEndAt,
      starts_at: inventory.startsAt,
      ends_at: inventory.endsAt,
      enabled: inventory.enabled,
      created_at: inventory.createdAt,
      updated_at: inventory.updatedAt,
    };
    return {
      beginTransaction: vi.fn(async () => {}),
      rollback: vi.fn(async () => {
        if (options.rollbackError) throw options.rollbackError;
      }),
      commit: vi.fn(async () => {
        if (options.commitError) throw options.commitError;
      }),
      release: vi.fn(() => {
        if (options.releaseError) throw options.releaseError;
      }),
      destroy: vi.fn(),
      execute: vi.fn(async (sql: string, params: unknown[]) => {
        if (!Array.isArray(params)) throw new Error("UNBOUND_SYNTHETIC_SQL");
        if (sql.startsWith("SELECT * FROM ticketing_inventory")) return [[row]];
        if (sql.startsWith("SELECT * FROM ticketing_reservations")) return [[]];
        if (sql.includes("AS committed_quantity"))
          return [[{ committed_quantity: options.committed ?? 0 }]];
        if (sql.startsWith("INSERT INTO ticketing_reservations (")) {
          if (options.failAt === "reservation")
            throw (
              options.workError ?? new Error("MISSING_SYNTHETIC_WORK_ERROR")
            );
          return [[]];
        }
        if (sql.startsWith("INSERT INTO ticketing_reservation_events (")) {
          if (options.failAt === "event")
            throw (
              options.workError ?? new Error("MISSING_SYNTHETIC_WORK_ERROR")
            );
          return [[]];
        }
        throw new Error("UNEXPECTED_SYNTHETIC_SQL");
      }),
    };
  }
  type Driver = ReturnType<typeof driver>;
  function makeRepository(...drivers: Driver[]) {
    const getConnection = vi.fn(async () => {
      const next = drivers.shift();
      if (!next) throw new Error("UNEXPECTED_NEW_CONNECTION");
      return next;
    });
    const repository = new MySqlTicketReservationRepository({
      getConnection,
    } as unknown as Pool);
    return { repository, getConnection };
  }
  it("rechecks capacity after a pre-commit deadlock and releases before a fresh connection", async () => {
    const first = driver({ workError: deadlock(), failAt: "reservation" });
    const second = driver({ committed: 1 });
    const { repository, getConnection } = makeRepository(first, second);
    await expect(repository.hold(input)).rejects.toMatchObject({
      message: "TICKETING_INVENTORY_EXHAUSTED",
    });
    expect(getConnection).toHaveBeenCalledTimes(2);
    expect(first.rollback).toHaveBeenCalledOnce();
    expect(first.release).toHaveBeenCalledOnce();
    expect(first.release.mock.invocationCallOrder[0]).toBeLessThan(
      getConnection.mock.invocationCallOrder[1]!,
    );
    expect(first.commit).not.toHaveBeenCalled();
    expect(
      second.execute.mock.calls.some(([sql]) =>
        sql.startsWith("INSERT INTO ticketing_reservations"),
      ),
    ).toBe(false);
    expect(second.rollback).toHaveBeenCalledOnce();
  });
  it("reuses the exact reservation identity and audit event when the first work attempt rolls back", async () => {
    const first = driver({ workError: deadlock(), failAt: "event" });
    const second = driver();
    const { repository, getConnection } = makeRepository(first, second);
    await expect(repository.hold(input)).resolves.toMatchObject({
      reservation: { id: input.reservationId, requestKey: input.requestKey },
      availability: { committedQuantity: 1, remainingQuantity: 0 },
    });
    expect(getConnection).toHaveBeenCalledTimes(2);
    expect(first.rollback).toHaveBeenCalledOnce();
    expect(first.commit).not.toHaveBeenCalled();
    expect(second.commit).toHaveBeenCalledOnce();
    for (const prefix of [
      "INSERT INTO ticketing_reservations (",
      "INSERT INTO ticketing_reservation_events (",
    ]) {
      const firstWrites = first.execute.mock.calls.filter(([sql]) =>
        sql.startsWith(prefix),
      );
      const secondWrites = second.execute.mock.calls.filter(([sql]) =>
        sql.startsWith(prefix),
      );
      expect(firstWrites).toHaveLength(1);
      expect(secondWrites).toEqual(firstWrites);
    }
  });
  it("never repeats a second work-phase deadlock", async () => {
    const first = driver({ workError: deadlock(), failAt: "reservation" });
    const error = deadlock();
    const second = driver({ workError: error, failAt: "reservation" });
    const { repository, getConnection } = makeRepository(first, second);
    await expect(repository.hold(input)).rejects.toBe(error);
    expect(getConnection).toHaveBeenCalledTimes(2);
    expect(first.rollback).toHaveBeenCalledOnce();
    expect(second.rollback).toHaveBeenCalledOnce();
  });
  it.each(["commit", "rollback", "release", "lock-timeout"] as const)(
    "does not retry %s failure",
    async (kind) => {
      const error =
        kind === "lock-timeout"
          ? Object.assign(new Error("Lock wait timeout"), {
              code: "ER_LOCK_WAIT_TIMEOUT",
              errno: 1205,
              sqlState: "HY000",
            })
          : deadlock();
      const first = driver(
        kind === "commit"
          ? { commitError: error }
          : {
              workError: error,
              failAt: "reservation",
              ...(kind === "rollback"
                ? { rollbackError: new Error("rollback not confirmed") }
                : kind === "release"
                  ? { releaseError: new Error("release failed") }
                  : {}),
            },
      );
      const { repository, getConnection } = makeRepository(first);
      await expect(repository.hold(input)).rejects.toBe(error);
      expect(getConnection).toHaveBeenCalledOnce();
      if (kind === "commit") {
        expect(first.commit).toHaveBeenCalledOnce();
        expect(first.rollback).not.toHaveBeenCalled();
      } else expect(first.rollback).toHaveBeenCalledOnce();
      if (kind === "commit" || kind === "rollback") {
        expect(first.destroy).toHaveBeenCalledOnce();
        expect(first.release).not.toHaveBeenCalled();
      }
    },
  );
});

describeMySql.sequential("M150 Ticketing reservation MySQL integration", () => {
  let pool: Pool;

  beforeAll(async () => {
    if (!adminUrl || !databaseUrl) {
      throw new Error("MYSQL_INTEGRATION_URLS_REQUIRED");
    }
    const admin = await mysql.createConnection(adminUrl);
    try {
      await admin.query(
        "CREATE DATABASE IF NOT EXISTS ticketing_m147_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
      );
    } finally {
      await admin.end();
    }
    pool = createTicketingMySqlPoolFromEnvironment({
      TICKETING_DATABASE_URL: databaseUrl,
    });
    await applyTicketingM150ReservationSchema(pool);
  });

  beforeEach(async () => {
    const inventoryId = offer().id;
    await pool.execute(
      "DELETE FROM ticketing_reservation_events WHERE inventory_id = ?",
      [inventoryId],
    );
    await pool.execute(
      "DELETE FROM ticketing_reservations WHERE inventory_id = ?",
      [inventoryId],
    );
    await pool.execute(
      "DELETE FROM ticketing_inventory WHERE inventory_id = ?",
      [inventoryId],
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("serializes concurrent holds so capacity can never oversell", async () => {
    const reservations = new MySqlTicketReservationRepository(pool);
    const inventory = offer({ capacity: 1 });
    await reservations.saveInventory(inventory);

    const attempts = await Promise.allSettled([
      reservations.hold({
        reservationId: "trv_concurrent_mysql_0001",
        requestKey: requestKey(inventory.id, "concurrent_attempt_0001"),
        inventoryId: inventory.id,
        holderReference: "holder_concurrent_0001",
        quantity: 1,
        heldAt: "2026-08-16T18:00:00.000Z",
        expiresAt: "2026-08-16T18:10:00.000Z",
        actorReference: "reservation_api",
      }),
      reservations.hold({
        reservationId: "trv_concurrent_mysql_0002",
        requestKey: requestKey(inventory.id, "concurrent_attempt_0002"),
        inventoryId: inventory.id,
        holderReference: "holder_concurrent_0002",
        quantity: 1,
        heldAt: "2026-08-16T18:00:00.000Z",
        expiresAt: "2026-08-16T18:10:00.000Z",
        actorReference: "reservation_api",
      }),
    ]);

    const fulfilled = attempts.filter(
      (
        attempt,
      ): attempt is PromiseFulfilledResult<
        Awaited<ReturnType<typeof reservations.hold>>
      > => attempt.status === "fulfilled",
    );
    const rejected = attempts.filter(
      (attempt): attempt is PromiseRejectedResult =>
        attempt.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({
      message: "TICKETING_INVENTORY_EXHAUSTED",
    });
    await expect(
      reservations.availability(inventory.id, "2026-08-16T18:01:00.000Z"),
    ).resolves.toMatchObject({
      committedQuantity: 1,
      remainingQuantity: 0,
    });
  });

  it("preserves capacity and audit under overlapping holds on distinct inventories", async () => {
    const reservations = new MySqlTicketReservationRepository(pool);
    const inventories = [
      offer({ capacity: 1 }),
      offer({ id: "tin_reservation_mysql_0002", capacity: 1 }),
    ];
    const second = inventories[1]!;
    async function cleanupSecond() {
      await pool.execute(
        "DELETE FROM ticketing_reservation_events WHERE inventory_id = ?",
        [second.id],
      );
      await pool.execute(
        "DELETE FROM ticketing_reservations WHERE inventory_id = ?",
        [second.id],
      );
      await pool.execute(
        "DELETE FROM ticketing_inventory WHERE inventory_id = ?",
        [second.id],
      );
    }
    await cleanupSecond();
    try {
      for (const inventory of inventories)
        await reservations.saveInventory(inventory);
      const results = await Promise.all(
        inventories.map(async (inventory, index) =>
          Promise.allSettled(
            [1, 2].map((attempt) =>
              reservations.hold({
                reservationId: `trv_cross_inventory_${index}_${attempt}_0001`,
                requestKey: requestKey(
                  inventory.id,
                  `cross_attempt_${index}_${attempt}_0001`,
                ),
                inventoryId: inventory.id,
                holderReference: `holder_cross_${index}_${attempt}_0001`,
                quantity: 1,
                heldAt: "2026-08-16T18:00:00.000Z",
                expiresAt: "2026-08-16T18:10:00.000Z",
                actorReference: "reservation_api",
              }),
            ),
          ),
        ),
      );
      for (const [index, inventory] of inventories.entries()) {
        const attempts = results[index]!;
        const fulfilled = attempts.filter(
          (attempt) => attempt.status === "fulfilled",
        );
        const rejected = attempts.filter(
          (attempt) => attempt.status === "rejected",
        );
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0]?.reason).toMatchObject({
          message: "TICKETING_INVENTORY_EXHAUSTED",
        });
        await expect(
          reservations.availability(inventory.id, "2026-08-16T18:01:00.000Z"),
        ).resolves.toMatchObject({
          committedQuantity: 1,
          remainingQuantity: 0,
        });
        const winner = fulfilled[0];
        if (!winner) throw new Error("CROSS_INVENTORY_WINNER_REQUIRED");
        await expect(
          reservations.listEvents(winner.value.reservation.id),
        ).resolves.toEqual([expect.objectContaining({ eventType: "held" })]);
      }
    } finally {
      await cleanupSecond();
    }
  });

  it("replays an exact request key without duplicating capacity or audit", async () => {
    const reservations = new MySqlTicketReservationRepository(pool);
    const inventory = offer({ capacity: 1 });
    await reservations.saveInventory(inventory);
    const input = {
      reservationId: "trv_replay_mysql_0001",
      requestKey: requestKey(inventory.id, "replay_attempt_0001"),
      inventoryId: inventory.id,
      holderReference: "holder_replay_0001",
      quantity: 1,
      heldAt: "2026-08-16T18:00:00.000Z",
      expiresAt: "2026-08-16T18:10:00.000Z",
      actorReference: "reservation_api",
    } as const;

    const first = await reservations.hold(input);
    const replay = await reservations.hold(input);
    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.reservation).toEqual(first.reservation);
    expect(replay.availability.committedQuantity).toBe(1);
    await expect(
      reservations.listEvents(first.reservation.id),
    ).resolves.toEqual([expect.objectContaining({ eventType: "held" })]);
  });

  it("expires stale holds transactionally and releases capacity for the next buyer", async () => {
    const reservations = new MySqlTicketReservationRepository(pool);
    const inventory = offer({ capacity: 1 });
    await reservations.saveInventory(inventory);
    const first = await reservations.hold({
      reservationId: "trv_expiry_mysql_0001",
      requestKey: requestKey(inventory.id, "expiry_attempt_0001"),
      inventoryId: inventory.id,
      holderReference: "holder_expiry_0001",
      quantity: 1,
      heldAt: "2026-08-16T18:00:00.000Z",
      expiresAt: "2026-08-16T18:02:00.000Z",
      actorReference: "reservation_api",
    });

    await expect(
      reservations.availability(inventory.id, "2026-08-16T18:03:00.000Z"),
    ).resolves.toMatchObject({
      committedQuantity: 0,
      remainingQuantity: 1,
    });
    await expect(
      reservations.findReservationById(first.reservation.id),
    ).resolves.toMatchObject({ status: "expired" });
    await expect(
      reservations.listEvents(first.reservation.id),
    ).resolves.toEqual([
      expect.objectContaining({ eventType: "held" }),
      expect.objectContaining({
        eventType: "expired",
        actorReference: "system_expiry",
      }),
    ]);

    await expect(
      reservations.hold({
        reservationId: "trv_expiry_mysql_0002",
        requestKey: requestKey(inventory.id, "expiry_attempt_0002"),
        inventoryId: inventory.id,
        holderReference: "holder_expiry_0002",
        quantity: 1,
        heldAt: "2026-08-16T18:03:01.000Z",
        expiresAt: "2026-08-16T18:13:01.000Z",
        actorReference: "reservation_api",
      }),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("releases cancelled holds and keeps an append-only audit trail", async () => {
    const reservations = new MySqlTicketReservationRepository(pool);
    const inventory = offer({ capacity: 1 });
    await reservations.saveInventory(inventory);
    const held = await reservations.hold({
      reservationId: "trv_cancel_mysql_0001",
      requestKey: requestKey(inventory.id, "cancel_attempt_0001"),
      inventoryId: inventory.id,
      holderReference: "holder_cancel_0001",
      quantity: 1,
      heldAt: "2026-08-16T18:00:00.000Z",
      expiresAt: "2026-08-16T18:10:00.000Z",
      actorReference: "reservation_api",
    });

    const cancelled = await reservations.cancelHold({
      reservationId: held.reservation.id,
      cancelledAt: "2026-08-16T18:01:00.000Z",
      actorReference: "holder_cancel_0001",
    });
    expect(cancelled.reservation.status).toBe("cancelled");
    await expect(
      reservations.availability(inventory.id, "2026-08-16T18:01:01.000Z"),
    ).resolves.toMatchObject({ remainingQuantity: 1 });
    await expect(reservations.listEvents(held.reservation.id)).resolves.toEqual(
      [
        expect.objectContaining({ eventType: "held" }),
        expect.objectContaining({ eventType: "cancelled" }),
      ],
    );
  });

  it("rejects a price update between public lookup and the inventory lock", async () => {
    const repository = new MySqlTicketReservationRepository(pool);
    const initial = offer({ amount: 10_000 });
    const updated = offer({
      amount: 15_000,
      pricingVersion: "ticket-2026-08-v2",
      updatedAt: "2026-08-16T18:00:01.000Z",
    });
    await repository.saveInventory(initial);
    const transport = new TicketingPublicHttpTransport({
      enabled: true,
      destinationId: initial.destinationId,
      allowCommerce: async () => true,
      authorization: {
        authorize: async () => ({
          allowed: true,
          actor: { subject: "holder_quote_01", role: "viewer" },
        }),
      },
      audit: { record: async () => undefined },
      clock: { now: () => "2026-08-16T18:00:02.000Z" },
      reservations: {
        async findInventoryById(id: string) {
          const previous = await repository.findInventoryById(id);
          await repository.saveInventory(updated);
          return previous;
        },
        hold: repository.hold.bind(repository),
      },
    } as unknown as TicketingPublicHttpTransportDependencies);
    const result = await transport.handle({
      method: "POST",
      pathname: "/api/ticketing/v1/reservations",
      headers: { "idempotency-key": "price_lock_01" },
      body: {
        inventoryId: initial.id,
        quantity: 1,
        expectedQuote: {
          inventoryId: initial.id,
          destinationId: initial.destinationId,
          product: initial.product,
          quantity: 1,
          unitAmount: initial.unitAmount,
          totalAmount: initial.unitAmount,
          pricingVersion: initial.pricingVersion,
          observedAt: "2026-08-16T18:00:00.000Z",
          expiresAt: "2026-08-16T18:01:00.000Z",
        },
        holder: { name: "Fixture Test", email: "fixture@example.invalid" },
        returnUrl: "https://example.invalid/return",
      },
    });
    expect(result.status).toBe(409);
    expect(result.body.error).toBe("TICKETING_QUOTE_CONFLICT");
    expect(await repository.findInventoryById(initial.id)).toMatchObject({
      unitAmount: updated.unitAmount,
      pricingVersion: updated.pricingVersion,
    });
    const [reservations] = await pool.query(
      "SELECT reservation_id FROM ticketing_reservations WHERE inventory_id = ?",
      [initial.id],
    );
    const [events] = await pool.query(
      "SELECT event_id FROM ticketing_reservation_events WHERE inventory_id = ?",
      [initial.id],
    );
    expect(reservations).toEqual([]);
    expect(events).toEqual([]);
  });

  it("snapshots catalog pricing and confirms only through backend authority", async () => {
    const reservations = new MySqlTicketReservationRepository(pool);
    const inventory = offer({ capacity: 2 });
    await reservations.saveInventory(inventory);
    const held = await reservations.hold({
      reservationId: "trv_authority_mysql_0001",
      requestKey: requestKey(inventory.id, "authority_attempt_0001"),
      inventoryId: inventory.id,
      holderReference: "holder_authority_0001",
      quantity: 1,
      heldAt: "2026-08-16T18:00:00.000Z",
      expiresAt: "2026-08-16T18:10:00.000Z",
      actorReference: "reservation_api",
    });

    await reservations.saveInventory(
      offer({
        capacity: 2,
        amount: 24_900,
        pricingVersion: "ticket-2026-08-v2",
        updatedAt: "2026-08-16T18:01:00.000Z",
      }),
    );
    expect(held.reservation.unitAmount.minorUnits).toBe(19_900);
    expect(held.reservation.pricingVersion).toBe("ticket-2026-08-v1");
    expect(held.reservation.validUntil).toBe(inventory.endsAt);

    const service = createTicketReservationApplicationService({
      reservations,
      confirmationAuthority: {
        async verify(input) {
          expect(input.reservation.unitAmount.minorUnits).toBe(19_900);
          expect(input.reservation.pricingVersion).toBe("ticket-2026-08-v1");
          return { orderId: input.orderId, paymentId: input.paymentId };
        },
      },
      clock: { now: () => "2026-08-16T18:05:00.000Z" },
    });
    const confirmed = await service.confirmReservation({
      reservationId: held.reservation.id,
      orderId: "ord_ticket_reservation_0001",
      paymentId: "pay_ticket_reservation_0001",
      actorReference: "payment_webhook",
    });
    expect(confirmed.reservation).toMatchObject({
      status: "confirmed",
      orderId: "ord_ticket_reservation_0001",
      paymentId: "pay_ticket_reservation_0001",
      pricingVersion: "ticket-2026-08-v1",
    });
    await expect(reservations.listEvents(held.reservation.id)).resolves.toEqual(
      [
        expect.objectContaining({ eventType: "held" }),
        expect.objectContaining({ eventType: "confirmed" }),
      ],
    );
  });
});
