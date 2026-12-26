import mysql, { type Pool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createRestaurantReservationSlot } from "@touristic/commerce";
import { createRestaurantReservationRequestKey } from "@touristic/commerce";

import {
  MySqlRestaurantReservationRepository,
  applyCommerceRestaurantReservationSchema,
  createCommerceMySqlPoolFromEnvironment,
} from "./index.js";

const databaseUrl = process.env.COMMERCE_DATABASE_URL;
const adminUrl = process.env.MYSQL_ADMIN_DATABASE_URL;
const describeMySql = databaseUrl && adminUrl ? describe : describe.skip;

function slot(overrides: Record<string, unknown> = {}) {
  const value = createRestaurantReservationSlot({
    id: "rsl_mysql_dinner_0001",
    businessId: "business_restaurant_a",
    placeId: "place_restaurant_a",
    destinationId: "morro-de-sao-paulo",
    serviceDate: "2026-10-10",
    startsAt: "2026-10-10T22:00:00.000Z",
    endsAt: "2026-10-11T00:00:00.000Z",
    seatingArea: "varanda",
    capacity: 4,
    minPartySize: 1,
    maxPartySize: 4,
    minimumLeadMinutes: 60,
    maximumAdvanceDays: 90,
    holdDurationSeconds: 600,
    depositPolicy: { kind: "none" },
    enabled: true,
    createdAt: "2026-09-23T20:00:00.000Z",
    ...overrides,
  });
  if (!value) throw new Error("FIXTURE_INVALID");
  return value;
}

function requestKey(slotId: string, attempt: string): string {
  const value = createRestaurantReservationRequestKey(slotId, attempt);
  if (!value) throw new Error("FIXTURE_INVALID");
  return value;
}

function fixtureDestinationAuthority(expectedFree: boolean) {
  return async (id: string, free: boolean): Promise<void> => {
    if (id !== "morro-de-sao-paulo" || free !== expectedFree) {
      throw new Error("DESTINATION_CAPABILITY_NOT_RELEASED");
    }
  };
}

describeMySql.sequential(
  "Morro Commerce restaurant reservation MySQL integration",
  () => {
    let pool: Pool;

    beforeAll(async () => {
      if (!adminUrl || !databaseUrl) {
        throw new Error("MYSQL_INTEGRATION_URLS_REQUIRED");
      }
      const admin = await mysql.createConnection(adminUrl);
      try {
        await admin.query(
          "CREATE DATABASE IF NOT EXISTS commerce_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
        );
      } finally {
        await admin.end();
      }
      pool = createCommerceMySqlPoolFromEnvironment({
        COMMERCE_DATABASE_URL: databaseUrl,
      });
      await applyCommerceRestaurantReservationSchema(pool);
    });

    beforeEach(async () => {
      await pool.query("DELETE FROM commerce_restaurant_reservation_events");
      await pool.query("DELETE FROM commerce_restaurant_reservations");
      await pool.query("DELETE FROM commerce_restaurant_slots");
    });

    afterAll(async () => {
      await pool?.end();
    });

    it("serializes concurrent holds and prevents restaurant overbooking", async () => {
      const repository = new MySqlRestaurantReservationRepository(pool);
      const resource = slot({ capacity: 4, maxPartySize: 4 });
      await repository.saveSlot(resource);

      const attempts = await Promise.allSettled([
        repository.hold({
          reservationId: "rrv_mysql_concurrent_0001",
          assertDestination: fixtureDestinationAuthority(true),
          requestKey: requestKey(resource.id, "concurrent_0001"),
          slotId: resource.id,
          businessId: resource.businessId,
          holderReference: "guest_concurrent_0001",
          partySize: 3,
          heldAt: "2026-10-10T20:00:00.000Z",
          actorReference: "reservation_api",
        }),
        repository.hold({
          reservationId: "rrv_mysql_concurrent_0002",
          assertDestination: fixtureDestinationAuthority(true),
          requestKey: requestKey(resource.id, "concurrent_0002"),
          slotId: resource.id,
          businessId: resource.businessId,
          holderReference: "guest_concurrent_0002",
          partySize: 3,
          heldAt: "2026-10-10T20:00:00.000Z",
          actorReference: "reservation_api",
        }),
      ]);

      expect(
        attempts.filter(({ status }) => status === "fulfilled"),
      ).toHaveLength(1);
      const rejected = attempts.filter(
        (attempt): attempt is PromiseRejectedResult =>
          attempt.status === "rejected",
      );
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toMatchObject({
        message: "COMMERCE_RESTAURANT_CAPACITY_EXHAUSTED",
      });
    });

    it("replays the same request without consuming capacity twice", async () => {
      const repository = new MySqlRestaurantReservationRepository(pool);
      const resource = slot();
      await repository.saveSlot(resource);
      const input = {
        reservationId: "rrv_mysql_replay_0001",
        assertDestination: fixtureDestinationAuthority(true),
        requestKey: requestKey(resource.id, "replay_0001"),
        slotId: resource.id,
        businessId: resource.businessId,
        holderReference: "guest_replay_0001",
        partySize: 2,
        heldAt: "2026-10-10T20:00:00.000Z",
        actorReference: "reservation_api",
      } as const;

      const first = await repository.hold(input);
      const replay = await repository.hold(input);
      expect(first.replayed).toBe(false);
      expect(replay.replayed).toBe(true);
      expect(replay.reservation.id).toBe(first.reservation.id);
      await expect(
        repository.availability(
          resource.id,
          resource.businessId,
          "2026-10-10T20:01:00.000Z",
        ),
      ).resolves.toMatchObject({
        committedGuests: 2,
        remainingGuests: 2,
      });
    });

    it("prevents cross-business reads through the availability boundary", async () => {
      const repository = new MySqlRestaurantReservationRepository(pool);
      const resource = slot();
      await repository.saveSlot(resource);

      await expect(
        repository.availability(
          resource.id,
          "business_restaurant_b",
          "2026-10-10T20:00:00.000Z",
        ),
      ).rejects.toThrow("COMMERCE_RESTAURANT_SLOT_NOT_FOUND");
    });

    it("reads a reservation only for its holder and business", async () => {
      const repository = new MySqlRestaurantReservationRepository(pool);
      const resource = slot();
      await repository.saveSlot(resource);
      const held = await repository.hold({
        reservationId: "rrv_mysql_scoped_read_0001",
        assertDestination: fixtureDestinationAuthority(true),
        requestKey: requestKey(resource.id, "scoped_read_0001"),
        slotId: resource.id,
        businessId: resource.businessId,
        holderReference: "guest_scoped_read_0001",
        partySize: 2,
        heldAt: "2026-10-10T20:00:00.000Z",
        actorReference: "reservation_api",
      });

      await expect(
        repository.findForHolder({
          reservationId: held.reservation.id,
          businessId: resource.businessId,
          holderReference: "guest_scoped_read_0001",
        }),
      ).resolves.toMatchObject({ id: held.reservation.id, status: "held" });

      await expect(
        repository.findForHolder({
          reservationId: held.reservation.id,
          businessId: resource.businessId,
          holderReference: "guest_other_0001",
        }),
      ).resolves.toBeNull();
    });

    it("confirms no-deposit reservations without creating fake payment identities", async () => {
      const repository = new MySqlRestaurantReservationRepository(pool);
      const resource = slot();
      await repository.saveSlot(resource);
      const held = await repository.hold({
        reservationId: "rrv_mysql_confirm_0001",
        assertDestination: fixtureDestinationAuthority(true),
        requestKey: requestKey(resource.id, "confirm_0001"),
        slotId: resource.id,
        businessId: resource.businessId,
        holderReference: "guest_confirm_0001",
        partySize: 2,
        heldAt: "2026-10-10T20:00:00.000Z",
        actorReference: "reservation_api",
      });

      const confirmed = await repository.confirmWithoutDeposit({
        reservationId: held.reservation.id,
        businessId: resource.businessId,
        confirmedAt: "2026-10-10T20:01:00.000Z",
        actorReference: "reservation_api",
      });

      expect(confirmed.reservation).toMatchObject({
        status: "confirmed",
        orderId: null,
        paymentId: null,
        depositPolicy: { kind: "none" },
      });
    });

    it("rejects missing, foreign or mismatched deposit authority without hold writes", async () => {
      const repository = new MySqlRestaurantReservationRepository(pool);
      const resources = [
        slot({ id: "rsl_mysql_missing_guard_0001" }),
        slot({
          id: "rsl_mysql_foreign_0001",
          destinationId: "itacare",
        }),
        slot({
          id: "rsl_mysql_denied_deposit_0001",
          depositPolicy: {
            kind: "required",
            amount: { minorUnits: 5000, currency: "BRL" },
          },
        }),
      ];
      for (const [index, resource] of resources.entries()) {
        await repository.saveSlot(resource);
        const input = {
          reservationId: `rrv_mysql_denied_000${index + 1}`,
          requestKey: requestKey(resource.id, `denied_000${index + 1}`),
          slotId: resource.id,
          businessId: resource.businessId,
          holderReference: "guest_denied_0001",
          partySize: 2,
          heldAt: "2026-10-10T20:00:00.000Z",
          actorReference: "reservation_api",
        };
        await expect(
          repository.hold(
            index === 0
              ? input
              : {
                  ...input,
                  assertDestination: fixtureDestinationAuthority(true),
                },
          ),
        ).rejects.toThrow(
          index === 0
            ? "COMMERCE_RESTAURANT_SCOPE_INVALID"
            : "DESTINATION_CAPABILITY_NOT_RELEASED",
        );
        const [reservations] = await pool.execute(
          "SELECT reservation_id FROM commerce_restaurant_reservations WHERE slot_id = ?",
          [resource.id],
        );
        const [events] = await pool.execute(
          "SELECT event_id FROM commerce_restaurant_reservation_events WHERE slot_id = ?",
          [resource.id],
        );
        expect(reservations).toEqual([]);
        expect(events).toEqual([]);
      }
    });

    it("rechecks destination authority before stale expiry on replay and new holds", async () => {
      const repository = new MySqlRestaurantReservationRepository(pool);
      const resource = slot();
      await repository.saveSlot(resource);
      const strict = fixtureDestinationAuthority(true);
      let allowed = true;
      const assertDestination = async (id: string, free: boolean) => {
        await strict(id, free);
        if (!allowed) throw new Error("DESTINATION_CAPABILITY_NOT_RELEASED");
      };
      const input = {
        assertDestination,
        reservationId: "rrv_mysql_revoked_0001",
        requestKey: requestKey(resource.id, "revoked_0001"),
        slotId: resource.id,
        businessId: resource.businessId,
        holderReference: "guest_revoked_0001",
        partySize: 2,
        heldAt: "2026-10-10T20:00:00.000Z",
        actorReference: "reservation_api",
      };
      const initial = await repository.hold(input);
      expect(initial.reservation.holdExpiresAt).toBe(
        "2026-10-10T20:10:00.000Z",
      );
      const snapshot = async () => {
        const [reservations] = await pool.execute(
          "SELECT * FROM commerce_restaurant_reservations WHERE slot_id = ? ORDER BY reservation_id",
          [resource.id],
        );
        const [events] = await pool.execute(
          "SELECT * FROM commerce_restaurant_reservation_events WHERE slot_id = ? ORDER BY event_id",
          [resource.id],
        );
        return { reservations, events };
      };
      const before = await snapshot();
      expect(before.reservations).toEqual([
        expect.objectContaining({ status: "held" }),
      ]);
      expect(before.events).toEqual([
        expect.objectContaining({ event_type: "held" }),
      ]);
      allowed = false;
      const expiredReplay = {
        ...input,
        heldAt: "2026-10-10T20:11:00.000Z",
      };
      const newAttempt = {
        ...expiredReplay,
        reservationId: "rrv_mysql_revoked_0002",
        requestKey: requestKey(resource.id, "revoked_0002"),
      };
      for (const denied of [expiredReplay, newAttempt]) {
        await expect(repository.hold(denied)).rejects.toThrow(
          "DESTINATION_CAPABILITY_NOT_RELEASED",
        );
        expect(await snapshot()).toEqual(before);
      }
      // The stale hold really needed maintenance; only current authority may run it.
      allowed = true;
      const replayed = await repository.hold(expiredReplay);
      expect(replayed.replayed).toBe(true);
      expect(replayed.reservation.status).toBe("expired");
      const after = await snapshot();
      expect(after.reservations).toEqual([
        expect.objectContaining({
          reservation_id: initial.reservation.id,
          status: "expired",
        }),
      ]);
      expect(after.events).toHaveLength(2);
      expect(after.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ event_type: "held" }),
          expect.objectContaining({ event_type: "expired" }),
        ]),
      );
    });

    it("blocks direct confirmation when a server-owned deposit is required", async () => {
      const repository = new MySqlRestaurantReservationRepository(pool);
      const resource = slot({
        id: "rsl_mysql_deposit_0001",
        depositPolicy: {
          kind: "required",
          amount: { minorUnits: 5000, currency: "BRL" },
        },
      });
      await repository.saveSlot(resource);
      const held = await repository.hold({
        reservationId: "rrv_mysql_deposit_0001",
        assertDestination: fixtureDestinationAuthority(false),
        requestKey: requestKey(resource.id, "deposit_0001"),
        slotId: resource.id,
        businessId: resource.businessId,
        holderReference: "guest_deposit_0001",
        partySize: 2,
        heldAt: "2026-10-10T20:00:00.000Z",
        actorReference: "reservation_api",
      });

      expect(held.reservation.depositPolicy).toEqual({
        kind: "required",
        amount: { minorUnits: 5000, currency: "BRL" },
      });
      await expect(
        repository.confirmWithoutDeposit({
          reservationId: held.reservation.id,
          businessId: resource.businessId,
          confirmedAt: "2026-10-10T20:01:00.000Z",
          actorReference: "reservation_api",
        }),
      ).rejects.toThrow("COMMERCE_RESTAURANT_VERIFIED_PAYMENT_REQUIRED");
    });
  },
);
