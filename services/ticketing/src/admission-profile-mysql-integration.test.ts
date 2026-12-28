import { createHash } from "node:crypto";

import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  MySqlTicketingBusinessInventoryRepository,
  MySqlTicketingPublicReadRepository,
  applyTicketingPublicApiSchema,
  createTicketingMySqlPoolFromEnvironment,
} from "./index.js";

const databaseUrl = process.env.TICKETING_DATABASE_URL;
const adminUrl = process.env.MYSQL_ADMIN_DATABASE_URL;
const describeMySql = databaseUrl && adminUrl ? describe : describe.skip;
const admissionTestDatabase = "ticketing_admission_profile_test";

function admissionFixtureUrls(source: string, admin: string) {
  let target: URL;
  let adminTarget: URL;
  try {
    target = new URL(source);
    adminTarget = new URL(admin);
  } catch {
    throw new Error("ADMISSION_DISPOSABLE_TEST_DATABASE_REQUIRED");
  }
  if (
    source !== source.trim() ||
    admin !== admin.trim() ||
    target.protocol !== "mysql:" ||
    adminTarget.protocol !== "mysql:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) ||
    adminTarget.hostname !== target.hostname ||
    target.port !== adminTarget.port ||
    target.pathname !== "/ticketing_m147_test" ||
    adminTarget.pathname !== "/mysql" ||
    target.href.includes("?") ||
    target.href.includes("#") ||
    adminTarget.href.includes("?") ||
    adminTarget.href.includes("#")
  )
    throw new Error("ADMISSION_DISPOSABLE_TEST_DATABASE_REQUIRED");
  target.pathname = `/${admissionTestDatabase}`;
  return Object.freeze({ target: target.href, admin: adminTarget.href });
}

describe("Admission profile disposable MySQL URLs without I/O", () => {
  const source = "mysql://test@127.0.0.1:3306/ticketing_m147_test";
  const admin = "mysql://test@127.0.0.1:3306/mysql";

  it("derives the isolated profile schema without redirecting the admin", () => {
    expect(admissionFixtureUrls(source, admin)).toEqual({
      target: "mysql://test@127.0.0.1:3306/ticketing_admission_profile_test",
      admin,
    });
  });

  it("rejects alternate schemas, hosts, ports and URL options before I/O", () => {
    const foreign = "mysql://test@foreign.example:3306";
    for (const [target, control] of [
      [source.replace("ticketing_m147_test", "arbitrary"), admin],
      [source.replace("ticketing_m147_test", admissionTestDatabase), admin],
      [source, admin + "_other"],
      [foreign + "/ticketing_m147_test", foreign + "/mysql"],
      [source, admin.replace("127.0.0.1", "localhost")],
      [source, admin.replace("3306", "3307")],
      [source + "?socketPath=/tmp/foreign.sock", admin],
      [source + "#", admin],
      [source, admin + "?"],
      [source, admin + "#foreign"],
    ] as const) {
      expect(() => admissionFixtureUrls(target, control)).toThrow(
        "ADMISSION_DISPOSABLE_TEST_DATABASE_REQUIRED",
      );
    }
  });
});

function inventoryIdFor(requestKey: string): string {
  return `mpi_${createHash("sha256")
    .update(`morro-pro:v1:business-a:${requestKey}`)
    .digest("hex")
    .slice(0, 32)}`;
}

const testInventoryIds = Object.freeze([
  inventoryIdFor("party_20260926_001"),
  inventoryIdFor("tour_20260926_001"),
]);

function offer(overrides: Record<string, unknown> = {}) {
  return {
    productKind: "business_experience",
    productReference: "the-party-2026-09-26",
    label: "The Party · Pista · 1º lote",
    unitAmountMinor: 8000,
    currency: "BRL",
    pricingVersion: "party-20260926-v1",
    capacity: 200,
    maxPerReservation: 8,
    salesStartAt: "2026-09-20T12:00:00.000Z",
    salesEndAt: "2026-09-26T23:00:00.000Z",
    startsAt: "2026-09-27T02:59:00.000Z",
    endsAt: "2026-09-27T09:00:00.000Z",
    canonicalOfferId: "event_the_party_20260926",
    admission: {
      placeId: "place_toca_do_morcego",
      subtype: "party",
      ticketType: "Pista",
      tierLabel: "1º lote",
      displayOrder: 10,
    },
    ...overrides,
  };
}

describeMySql.sequential(
  "Ticketing admission profile MySQL integration",
  () => {
    let pool: Pool;

    beforeAll(async () => {
      if (!adminUrl || !databaseUrl) {
        throw new Error("MYSQL_INTEGRATION_URLS_REQUIRED");
      }
      const urls = admissionFixtureUrls(databaseUrl, adminUrl);
      const admin = await mysql.createConnection(urls.admin);
      try {
        await admin.query(
          `CREATE DATABASE IF NOT EXISTS ${admissionTestDatabase} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        );
      } finally {
        await admin.end();
      }
      pool = createTicketingMySqlPoolFromEnvironment({
        TICKETING_DATABASE_URL: urls.target,
      });
      const [identity] = await pool.query<RowDataPacket[]>(
        "SELECT DATABASE() AS database_name",
      );
      expect(identity[0]?.database_name).toBe(admissionTestDatabase);
      await applyTicketingPublicApiSchema(pool);
    });

    beforeEach(async () => {
      const placeholders = testInventoryIds.map(() => "?").join(",");
      await pool.query(
        `DELETE FROM ticketing_admission_profiles WHERE inventory_id IN (${placeholders})`,
        [...testInventoryIds],
      );
      await pool.query(
        `DELETE FROM ticketing_inventory_catalog_bindings WHERE inventory_id IN (${placeholders})`,
        [...testInventoryIds],
      );
      await pool.query(
        `DELETE FROM ticketing_inventory_ownership WHERE inventory_id IN (${placeholders})`,
        [...testInventoryIds],
      );
      await pool.query(
        `DELETE FROM ticketing_inventory WHERE inventory_id IN (${placeholders})`,
        [...testInventoryIds],
      );
    });

    afterAll(async () => {
      await pool?.end();
    });

    it("persists presentation metadata beside, not instead of, canonical catalog binding", async () => {
      const inventory = new MySqlTicketingBusinessInventoryRepository(pool);
      const created = await inventory.createForBusiness({
        businessId: "business-a",
        destinationId: "morro-de-sao-paulo",
        requestKey: "party_20260926_001",
        actorSubject: "owner:business-a",
        offer: offer(),
        recordedAt: "2026-09-23T20:00:00.000Z",
      });

      expect(created.replayed).toBe(false);
      expect(created.offer).toMatchObject({
        businessId: "business-a",
        unitAmountMinor: 8000,
        capacity: 200,
        admission: {
          placeId: "place_toca_do_morcego",
          subtype: "party",
          ticketType: "Pista",
          tierLabel: "1º lote",
          displayOrder: 10,
        },
      });

      const [profileRows] = await pool.execute<RowDataPacket[]>(
        "SELECT * FROM ticketing_admission_profiles WHERE inventory_id = ?",
        [created.offer.id],
      );
      expect(profileRows).toHaveLength(1);
      expect(profileRows[0]).not.toHaveProperty("offer_id");
      expect(profileRows[0]).not.toHaveProperty("unit_amount_minor");
      expect(profileRows[0]).not.toHaveProperty("capacity");

      const [bindingRows] = await pool.execute<RowDataPacket[]>(
        "SELECT * FROM ticketing_inventory_catalog_bindings WHERE inventory_id = ?",
        [created.offer.id],
      );
      expect(bindingRows).toHaveLength(1);
      expect(bindingRows[0]?.offer_id).toBe("event_the_party_20260926");

      await expect(inventory.listByBusiness("business-a")).resolves.toEqual([
        created.offer,
      ]);

      const publicInventory = new MySqlTicketingPublicReadRepository(pool);
      const publicRows = await publicInventory.listInventory();
      expect(
        publicRows.find((row) => row.id === created.offer.id),
      ).toMatchObject({
        id: created.offer.id,
        admission: created.offer.admission,
      });
    });

    it("rejects admission metadata on a non-admission product kind", async () => {
      const inventory = new MySqlTicketingBusinessInventoryRepository(pool);

      await expect(
        inventory.createForBusiness({
          businessId: "business-a",
          destinationId: "morro-de-sao-paulo",
          requestKey: "tour_20260926_001",
          actorSubject: "owner:business-a",
          offer: offer({
            productKind: "tour",
            productReference: "volta-a-ilha",
            canonicalOfferId: "tour_volta_ilha_20260926",
          }),
          recordedAt: "2026-09-23T20:00:00.000Z",
        }),
      ).rejects.toThrow("MORRO_PRO_ADMISSION_PRODUCT_KIND_INVALID");
    });
  },
);
