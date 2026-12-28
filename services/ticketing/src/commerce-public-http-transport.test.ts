import { createHmac } from "node:crypto";

import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";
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
  TicketingCommerceHttpTransport,
  type TicketingCommerceHttpTransportDependencies,
} from "./commerce-public-http-transport.js";
import {
  MySqlTicketingBusinessInventoryRepository,
  MySqlTicketingPublicReadRepository,
  MySqlTicketHolderProfileRepository,
  applyTicketingPublicApiSchema,
  applyTicketingM150ReservationSchema,
  createTicketingMySqlPoolFromEnvironment,
} from "./index.js";
import { MySqlTicketReservationRepository } from "./mysql-ticket-reservation-repository.js";
import { TicketingPublicHttpTransport } from "./public-http-transport.js";

const secret = "commerce-test-root-secret-000000000000000000000000";
const now = "2026-09-17T22:00:00.000Z";

function request(
  pathname: string,
  method = "GET",
  headers: Record<string, string> = {},
  body?: unknown,
) {
  return Object.freeze({
    method,
    pathname,
    headers: Object.freeze({
      host: "morro.example",
      "x-forwarded-proto": "https",
      "x-correlation-id": "commerce:test:0001",
      ...headers,
    }),
    body,
    correlationId: "commerce:test:0001",
  });
}

function dependencies(
  authorization: TicketingCommerceHttpTransportDependencies["authorization"] = {
    authorize: vi.fn().mockResolvedValue({
      allowed: false,
      reason: "authentication_required",
    }),
  },
  businessInventoryOverrides: Partial<
    TicketingCommerceHttpTransportDependencies["businessInventory"]
  > = {},
): TicketingCommerceHttpTransportDependencies {
  const businessInventory = {
    listByBusiness: vi.fn().mockResolvedValue([]),
    listCatalogBindings: vi.fn().mockResolvedValue([]),
    bindCatalogOffer: vi.fn(),
    createForBusiness: vi.fn(),
    disableForBusiness: vi.fn(),
    ...businessInventoryOverrides,
  };
  return {
    enabled: true,
    reservations: {
      availability: vi.fn(),
      findReservationById: vi.fn(),
    },
    reads: {
      listInventory: vi.fn().mockResolvedValue([]),
      listReservationsByHolderReference: vi.fn().mockResolvedValue([]),
    },
    holders: {},
    reservationOrders: {},
    checkoutHandoffs: {},
    tickets: {},
    ticketing: {},
    offlineDevices: {},
    offlineDeviceRegistry: {},
    authorization,
    audit: { record: vi.fn().mockResolvedValue(undefined) },
    qrSigningSecret: secret,
    offlineProvisioningSecret: secret,
    clock: { now: () => now },
    businessInventory,
    destinationId: "morro-de-sao-paulo",
  } as unknown as TicketingCommerceHttpTransportDependencies;
}

function sessionCookie(setCookie: string): string {
  return setCookie.split(";", 1)[0] ?? "";
}

function signedSessionCookie(claims: Record<string, unknown>): string {
  const key = createHmac("sha256", secret)
    .update("morro-digital:commerce-session:v1")
    .digest();
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", key)
    .update(payload)
    .digest("base64url");
  return `morro_commerce_session=${payload}.${signature}`;
}

describe("TicketingCommerceHttpTransport security boundary", () => {
  it("issues an HttpOnly Strict Secure guest session only for same-origin HTTPS", async () => {
    const transport = new TicketingCommerceHttpTransport(dependencies());
    const result = await transport.handle(
      request(
        "/api/ticketing/v1/consumer-session",
        "POST",
        {
          origin: "https://morro.example",
        },
        {},
      ),
    );

    expect(result.status).toBe(201);
    expect(result.headers["Set-Cookie"]).toContain("HttpOnly");
    expect(result.headers["Set-Cookie"]).toContain("SameSite=Strict");
    expect(result.headers["Set-Cookie"]).toContain("Secure");
    const data = result.body.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("INVALID_COMMERCE_SESSION_RESPONSE");
    }
    const session = data as Readonly<Record<string, unknown>>;
    expect(typeof session.subject).toBe("string");
    expect(String(session.subject)).toMatch(/^guest:[a-f0-9]{32}$/u);
    expect(typeof session.csrfToken).toBe("string");
  });

  it("rejects cross-origin guest session issuance", async () => {
    const transport = new TicketingCommerceHttpTransport(dependencies());
    const result = await transport.handle(
      request(
        "/api/ticketing/v1/consumer-session",
        "POST",
        {
          origin: "https://evil.example",
        },
        {},
      ),
    );
    expect(result.status).toBe(403);
    expect(result.body.error).toBe("ORIGIN_DENIED");
  });

  it("rejects tampered and expired guest sessions", async () => {
    const transport = new TicketingCommerceHttpTransport(dependencies());
    const issued = await transport.handle(
      request(
        "/api/ticketing/v1/consumer-session",
        "POST",
        {
          origin: "https://morro.example",
        },
        {},
      ),
    );
    const cookie = sessionCookie(String(issued.headers["Set-Cookie"]));
    const lastCharacter = cookie.at(-1);
    const tampered = `${cookie.slice(0, -1)}${lastCharacter === "A" ? "B" : "A"}`;
    const tamperedResult = await transport.handle(
      request("/api/ticketing/v1/reservations", "GET", { cookie: tampered }),
    );
    expect(tamperedResult.status).toBe(401);

    const expired = signedSessionCookie({
      version: 1,
      subject: "guest:0123456789abcdef0123456789abcdef",
      issuedAt: 1_700_000_000,
      expiresAt: 1_700_000_000 + 30 * 24 * 60 * 60,
    });
    const expiredResult = await transport.handle(
      request("/api/ticketing/v1/reservations", "GET", { cookie: expired }),
    );
    expect(expiredResult.status).toBe(401);
  });

  it("requires CSRF for guest mutations and never elevates guest to operator routes", async () => {
    const transport = new TicketingCommerceHttpTransport(dependencies());
    const issued = await transport.handle(
      request(
        "/api/ticketing/v1/consumer-session",
        "POST",
        {
          origin: "https://morro.example",
        },
        {},
      ),
    );
    const cookie = sessionCookie(String(issued.headers["Set-Cookie"]));

    const mutation = await transport.handle(
      request(
        "/api/ticketing/v1/reservations",
        "POST",
        { cookie, origin: "https://morro.example" },
        {},
      ),
    );
    expect(mutation.status).toBe(403);
    expect(mutation.body.error).toBe("INVALID_CSRF");

    const operator = await transport.handle(
      request(
        "/api/ticketing/v1/operator/check-in",
        "POST",
        {
          cookie,
          origin: "https://morro.example",
          "x-csrf-token": String(
            (issued.body.data as { csrfToken: string }).csrfToken,
          ),
        },
        {},
      ),
    );
    expect(operator.status).toBe(401);
    expect(operator.body.error).toBe("AUTH_REQUIRED");
  });

  it("keeps the public catalog readable without creating guest privileges", async () => {
    const deps = dependencies();
    const transport = new TicketingCommerceHttpTransport(deps);
    const result = await transport.handle(
      request("/api/ticketing/v1/inventory", "GET"),
    );
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual([]);
  });

  it.each(["morro-de-sao-paulo", "itacare"])(
    "public inventory in %s excludes foreign stock before maintenance",
    async (destinationId) => {
      const morro = quoteInventory(
        "morro-de-sao-paulo",
        "tin_scope_morro_0001",
      );
      const itacare = quoteInventory("itacare", "tin_scope_itacare_0001");
      const own = destinationId === morro.destinationId ? morro : itacare;
      const foreign = own === morro ? itacare : morro;
      const deps = dependencies();
      const listInventory = vi.fn().mockResolvedValue([morro, itacare]);
      const availability = vi.fn(async (inventoryId: string) => ({
        inventoryId,
        remainingQuantity: 4,
        sellable: true,
        observedAt: now,
      }));
      const transport = new TicketingCommerceHttpTransport({
        ...deps,
        destinationId,
        reads: { ...deps.reads, listInventory },
        reservations: { ...deps.reservations, availability },
      } as unknown as TicketingCommerceHttpTransportDependencies);
      const result = await transport.handle(
        request(
          "/api/ticketing/v1/inventory",
          "GET",
          {},
          {
            destinationId: foreign.destinationId,
          },
        ),
      );
      expect(result.status).toBe(200);
      expect(result.body.data).toEqual([
        expect.objectContaining({ id: own.id, destinationId }),
      ]);
      expect(availability).toHaveBeenCalledTimes(1);
      expect(availability).toHaveBeenCalledWith(own.id, now);
    },
  );

  it("returns no stock for a configured destination with only foreign rows", async () => {
    const deps = dependencies();
    const availability = vi.fn();
    const transport = new TicketingCommerceHttpTransport({
      ...deps,
      destinationId: "ilheus",
      reads: {
        ...deps.reads,
        listInventory: vi.fn().mockResolvedValue([quoteInventory()]),
      },
      reservations: { ...deps.reservations, availability },
    } as unknown as TicketingCommerceHttpTransportDependencies);
    const result = await transport.handle(
      request("/api/ticketing/v1/inventory", "GET"),
    );
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual([]);
    expect(availability).not.toHaveBeenCalled();
  });

  it.each([null, "", " ", "morro/dest", 42])(
    "does not read or maintain inventory for invalid direct scope %s",
    async (destinationId) => {
      const deps = dependencies({
        authorize: vi.fn().mockResolvedValue({
          allowed: true,
          actor: { subject: "public:catalog", role: "viewer" },
        }),
      });
      const listInventory = vi.fn().mockResolvedValue([quoteInventory()]);
      const availability = vi.fn();
      const transport = new TicketingPublicHttpTransport({
        ...deps,
        destinationId: destinationId as unknown as string,
        reads: { ...deps.reads, listInventory },
        reservations: { ...deps.reservations, availability },
      } as unknown as TicketingCommerceHttpTransportDependencies);
      const result = await transport.handle(
        request("/api/ticketing/v1/inventory", "GET"),
      );
      expect(result.status).toBe(503);
      expect(result.body.error).toBe("TICKETING_UNAVAILABLE");
      expect(listInventory).not.toHaveBeenCalled();
      expect(availability).not.toHaveBeenCalled();
    },
  );

  it("preserves omitted legacy inventory scope without accepting caller scope", async () => {
    const morro = quoteInventory("morro-de-sao-paulo", "tin_scope_morro_0001");
    const itacare = quoteInventory("itacare", "tin_scope_itacare_0001");
    const { destinationId, ...legacy } = dependencies({
      authorize: vi.fn().mockResolvedValue({
        allowed: true,
        actor: { subject: "public:catalog", role: "viewer" },
      }),
    });
    expect(destinationId).toBe(morro.destinationId);
    const listInventory = vi.fn().mockResolvedValue([morro, itacare]);
    const availability = vi.fn(async (inventoryId: string) => ({
      inventoryId,
      remainingQuantity: 4,
      sellable: true,
      observedAt: now,
    }));
    const transport = new TicketingPublicHttpTransport({
      ...legacy,
      reads: { ...legacy.reads, listInventory },
      reservations: { ...legacy.reservations, availability },
    } as unknown as TicketingCommerceHttpTransportDependencies);
    const result = await transport.handle(
      request(
        "/api/ticketing/v1/inventory",
        "GET",
        {},
        {
          destinationId: itacare.destinationId,
        },
      ),
    );
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual([
      expect.objectContaining({
        id: morro.id,
        destinationId: morro.destinationId,
      }),
      expect.objectContaining({
        id: itacare.id,
        destinationId: itacare.destinationId,
      }),
    ]);
    expect(availability).toHaveBeenCalledTimes(2);
  });

  it("fails closed for cross-tenant Morro Pro inventory reads", async () => {
    const listByBusiness = vi.fn().mockResolvedValue([]);
    const transport = new TicketingCommerceHttpTransport(
      dependencies(
        {
          authorize: vi.fn().mockResolvedValue({
            allowed: true,
            actor: {
              subject: "user:business-a",
              role: "editor",
              businessIds: ["business-a"],
            },
          }),
        },
        { listByBusiness },
      ),
    );
    const result = await transport.handle(
      request(
        "/api/ticketing/v1/operator/businesses/business-b/inventory",
        "GET",
      ),
    );
    expect(result.status).toBe(404);
    expect(listByBusiness).not.toHaveBeenCalled();
  });

  it("allows an authenticated tenant to list only its own Morro Pro inventory", async () => {
    const listByBusiness = vi.fn().mockResolvedValue([]);
    const transport = new TicketingCommerceHttpTransport(
      dependencies(
        {
          authorize: vi.fn().mockResolvedValue({
            allowed: true,
            actor: {
              subject: "user:business-a",
              role: "editor",
              businessIds: ["business-a"],
            },
          }),
        },
        { listByBusiness },
      ),
    );
    const result = await transport.handle(
      request(
        "/api/ticketing/v1/operator/businesses/business-a/inventory",
        "GET",
      ),
    );
    expect(result.status).toBe(200);
    expect(listByBusiness).toHaveBeenCalledWith("business-a");
  });

  it("binds Ticketing inventory to a canonical Catalog Offer under tenant authority", async () => {
    const bindCatalogOffer = vi.fn().mockResolvedValue({
      inventoryId: "mpi_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      businessId: "business-a",
      offerId: "offer-a",
    });
    const transport = new TicketingCommerceHttpTransport(
      dependencies(
        {
          authorize: vi.fn().mockResolvedValue({
            allowed: true,
            actor: {
              subject: "user:business-a",
              role: "editor",
              businessIds: ["business-a"],
            },
          }),
        },
        { bindCatalogOffer },
      ),
    );
    const result = await transport.handle(
      request(
        "/api/ticketing/v1/operator/businesses/business-a/inventory/mpi_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/catalog-offer",
        "POST",
        {},
        { offerId: "offer-a", productReference: "legacy:not-authority" },
      ),
    );

    expect(result.status).toBe(200);
    expect(bindCatalogOffer).toHaveBeenCalledWith({
      businessId: "business-a",
      inventoryId: "mpi_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      offerId: "offer-a",
      actorSubject: "user:business-a",
      recordedAt: now,
    });
  });

  it("does not execute a Catalog binding for a cross-tenant inventory route", async () => {
    const bindCatalogOffer = vi.fn();
    const transport = new TicketingCommerceHttpTransport(
      dependencies(
        {
          authorize: vi.fn().mockResolvedValue({
            allowed: true,
            actor: {
              subject: "user:business-a",
              role: "editor",
              businessIds: ["business-a"],
            },
          }),
        },
        { bindCatalogOffer },
      ),
    );
    const result = await transport.handle(
      request(
        "/api/ticketing/v1/operator/businesses/business-b/inventory/mpi_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/catalog-offer",
        "POST",
        {},
        { offerId: "offer-a" },
      ),
    );

    expect(result.status).toBe(404);
    expect(bindCatalogOffer).not.toHaveBeenCalled();
  });
});

function quoteInventory(
  destinationId = "morro-de-sao-paulo",
  id = "tin_a01_quote_test_0001",
) {
  const inventory = createTicketInventoryOffer({
    id,
    destinationId,
    product: { kind: "business_experience", reference: "a01-test-sunset" },
    label: "TEST quote inventory",
    unitAmount: { minorUnits: 5_000, currency: "BRL" },
    pricingVersion: "a01-test-v1",
    capacity: 20,
    maxPerReservation: 6,
    salesStartAt: "2026-09-17T21:00:00.000Z",
    salesEndAt: "2026-09-17T22:30:00.000Z",
    startsAt: "2026-09-17T23:00:00.000Z",
    endsAt: "2026-09-18T01:00:00.000Z",
    createdAt: "2026-09-17T20:00:00.000Z",
    updatedAt: "2026-09-17T20:00:00.000Z",
  });
  if (!inventory) throw new Error("INVALID_A01_QUOTE_FIXTURE");
  return inventory;
}

const authenticatedQuote = {
  authorize: vi.fn().mockResolvedValue({
    allowed: true,
    actor: { subject: "user:a01-test", role: "editor" },
  }),
};

function quoteScenario(
  authorization?: TicketingCommerceHttpTransportDependencies["authorization"],
  inventory = quoteInventory(),
) {
  const base = dependencies(authorization);
  const commercialEffect = vi.fn(() => {
    throw new Error("UNEXPECTED_A01_COMMERCIAL_EFFECT");
  });
  const reservations = {
    ...base.reservations,
    findInventoryById: vi.fn().mockResolvedValue(inventory),
    availability: vi.fn().mockResolvedValue({
      inventoryId: inventory.id,
      capacity: inventory.capacity,
      committedQuantity: 1,
      remainingQuantity: 19,
      sellable: true,
      observedAt: now,
    }),
    hold: commercialEffect,
    confirmAuthoritative: commercialEffect,
    cancelHold: commercialEffect,
  };
  return {
    reservations,
    commercialEffect,
    dependencies: {
      ...base,
      reservations,
      reservationOrders: { placeReservationOrder: commercialEffect },
      checkoutHandoffs: { issue: commercialEffect },
      tickets: { save: commercialEffect, findByOrderId: commercialEffect },
      ticketing: { checkInByQr: commercialEffect },
    } as unknown as TicketingCommerceHttpTransportDependencies,
  };
}

async function issueQuoteSession(transport: TicketingCommerceHttpTransport) {
  const issued = await transport.handle(
    request(
      "/api/ticketing/v1/consumer-session",
      "POST",
      { origin: "https://morro.example" },
      {},
    ),
  );
  expect(issued.status).toBe(201);
  return {
    cookie: sessionCookie(String(issued.headers["Set-Cookie"])),
    csrf: String((issued.body.data as { csrfToken: string }).csrfToken),
  };
}

function quoteHeaders(session: { cookie: string; csrf: string }) {
  return {
    cookie: session.cookie,
    origin: "https://morro.example",
    "x-csrf-token": session.csrf,
  } as Record<string, string>;
}

describe("A01 composed guest quote destination boundary", () => {
  it("quotes the same canonical price and validity for guest and authenticated actors", async () => {
    const guest = quoteScenario();
    const transport = new TicketingCommerceHttpTransport(guest.dependencies);
    const session = await issueQuoteSession(transport);
    const guestResult = await transport.handle(
      request("/api/ticketing/v1/quote", "POST", quoteHeaders(session), {
        inventoryId: quoteInventory().id,
        quantity: 2,
      }),
    );
    const authenticated = quoteScenario(authenticatedQuote);
    const authenticatedResult = await new TicketingCommerceHttpTransport(
      authenticated.dependencies,
    ).handle(
      request(
        "/api/ticketing/v1/quote",
        "POST",
        {},
        {
          inventoryId: quoteInventory().id,
          quantity: 2,
        },
      ),
    );
    expect(guestResult.status).toBe(200);
    expect(authenticatedResult.status).toBe(200);
    expect(guestResult.body.data).toEqual(authenticatedResult.body.data);
    expect(guestResult.body.data).toEqual({
      inventoryId: quoteInventory().id,
      quantity: 2,
      unitAmount: { minorUnits: 5_000, currency: "BRL" },
      totalAmount: { minorUnits: 10_000, currency: "BRL" },
      pricingVersion: "a01-test-v1",
      availableQuantity: 19,
      maxPerReservation: 6,
      observedAt: now,
      expiresAt: "2026-09-17T22:01:00.000Z",
    });
    expect(guest.commercialEffect).not.toHaveBeenCalled();
    expect(authenticated.commercialEffect).not.toHaveBeenCalled();
  });

  it("rejects foreign destination inventory before reading availability", async () => {
    const scenario = quoteScenario(
      authenticatedQuote,
      quoteInventory("itacare"),
    );
    const result = await new TicketingCommerceHttpTransport(
      scenario.dependencies,
    ).handle(
      request(
        "/api/ticketing/v1/quote",
        "POST",
        {},
        {
          inventoryId: quoteInventory().id,
          quantity: 2,
          destinationId: "itacare",
        },
      ),
    );
    expect(result.status).toBe(404);
    expect(result.body.error).toBe("INVENTORY_NOT_FOUND");
    expect(scenario.reservations.availability).not.toHaveBeenCalled();
    expect(scenario.commercialEffect).not.toHaveBeenCalled();
  });

  it.each(["itacare", "MORRO-DE-SAO-PAULO"])(
    "rejects a guest inventory outside the exact configured destination: %s",
    async (destination) => {
      const scenario = quoteScenario(undefined, quoteInventory(destination));
      const transport = new TicketingCommerceHttpTransport(
        scenario.dependencies,
      );
      const session = await issueQuoteSession(transport);
      const result = await transport.handle(
        request(
          "/api/ticketing/v1/quote",
          "POST",
          { ...quoteHeaders(session), "x-destination-id": destination },
          {
            inventoryId: quoteInventory().id,
            quantity: 2,
            destinationId: destination,
          },
        ),
      );
      expect(result.status).toBe(404);
      expect(result.body.error).toBe("INVENTORY_NOT_FOUND");
      expect(scenario.reservations.availability).not.toHaveBeenCalled();
      expect(scenario.commercialEffect).not.toHaveBeenCalled();
    },
  );

  it.each(["absent", "tampered", "expired"])(
    "denies a %s session before commercial reads",
    async (kind) => {
      const scenario = quoteScenario();
      const transport = new TicketingCommerceHttpTransport(
        scenario.dependencies,
      );
      const session = await issueQuoteSession(transport);
      const headers = quoteHeaders(session);
      if (kind === "absent") delete headers.cookie;
      if (kind === "tampered") headers.cookie = session.cookie + "tampered";
      if (kind === "expired")
        headers.cookie = signedSessionCookie({
          version: 1,
          subject: "guest:0123456789abcdef0123456789abcdef",
          issuedAt: 1_700_000_000,
          expiresAt: 1_700_000_000 + 30 * 24 * 60 * 60,
        });
      const result = await transport.handle(
        request("/api/ticketing/v1/quote", "POST", headers, {
          inventoryId: quoteInventory().id,
          quantity: 2,
        }),
      );
      expect(result.status).toBe(401);
      expect(scenario.reservations.findInventoryById).not.toHaveBeenCalled();
      expect(scenario.reservations.availability).not.toHaveBeenCalled();
      expect(scenario.commercialEffect).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["missing CSRF", "x-csrf-token", null, "INVALID_CSRF"],
    ["invalid CSRF", "x-csrf-token", "invalid", "INVALID_CSRF"],
    ["missing origin", "origin", null, "ORIGIN_DENIED"],
    ["foreign origin", "origin", "https://foreign.example", "ORIGIN_DENIED"],
  ] as const)(
    "denies %s before commercial reads",
    async (_name, key, value, error) => {
      const scenario = quoteScenario();
      const transport = new TicketingCommerceHttpTransport(
        scenario.dependencies,
      );
      const session = await issueQuoteSession(transport);
      const headers = quoteHeaders(session);
      if (value === null) delete headers[key];
      else headers[key] = value;
      const result = await transport.handle(
        request("/api/ticketing/v1/quote", "POST", headers, {
          inventoryId: quoteInventory().id,
          quantity: 2,
        }),
      );
      expect(result.status).toBe(403);
      expect(result.body.error).toBe(error);
      expect(scenario.reservations.findInventoryById).not.toHaveBeenCalled();
      expect(scenario.reservations.availability).not.toHaveBeenCalled();
      expect(scenario.commercialEffect).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["read_only_role", "READ_ONLY_ROLE"],
    ["invalid_csrf", "INVALID_CSRF"],
    ["cross_origin_request", "ORIGIN_DENIED"],
    ["admin_required", "ADMIN_REQUIRED"],
  ])("never overrides a base %s denial", async (reason, error) => {
    const scenario = quoteScenario({
      authorize: vi.fn().mockResolvedValue({ allowed: false, reason }),
    });
    const transport = new TicketingCommerceHttpTransport(scenario.dependencies);
    const session = await issueQuoteSession(transport);
    const result = await transport.handle(
      request("/api/ticketing/v1/quote", "POST", quoteHeaders(session), {
        inventoryId: quoteInventory().id,
        quantity: 2,
      }),
    );
    expect(result.status).toBe(403);
    expect(result.body.error).toBe(error);
    expect(scenario.reservations.findInventoryById).not.toHaveBeenCalled();
    expect(scenario.reservations.availability).not.toHaveBeenCalled();
    expect(scenario.commercialEffect).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", "/quote"],
    ["PUT", "/quote"],
    ["DELETE", "/quote"],
    ["POST", "/quote/"],
    ["POST", "/quote/suffix"],
    ["POST", "/QUOTE"],
    ["POST", "/operator/check-in"],
    ["GET", "/operator/inventory"],
    ["GET", "/operator/businesses/business-a/inventory"],
  ])("does not add guest authority to %s %s", async (method, path) => {
    const scenario = quoteScenario();
    const transport = new TicketingCommerceHttpTransport(scenario.dependencies);
    const session = await issueQuoteSession(transport);
    const result = await transport.handle(
      request("/api/ticketing/v1" + path, method, quoteHeaders(session), {
        inventoryId: quoteInventory().id,
        quantity: 2,
      }),
    );
    expect(result.status).toBe(401);
    expect(scenario.reservations.findInventoryById).not.toHaveBeenCalled();
    expect(scenario.reservations.availability).not.toHaveBeenCalled();
    expect(
      scenario.dependencies.businessInventory.listByBusiness,
    ).not.toHaveBeenCalled();
    expect(scenario.commercialEffect).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "2"])(
    "rejects invalid quantity %s without consulting inventory",
    async (quantity) => {
      const scenario = quoteScenario();
      const transport = new TicketingCommerceHttpTransport(
        scenario.dependencies,
      );
      const session = await issueQuoteSession(transport);
      const result = await transport.handle(
        request("/api/ticketing/v1/quote", "POST", quoteHeaders(session), {
          inventoryId: quoteInventory().id,
          quantity,
        }),
      );
      expect(result.status).toBe(400);
      expect(result.body.error).toBe("TICKETING_QUANTITY_INVALID");
      expect(scenario.reservations.findInventoryById).not.toHaveBeenCalled();
      expect(scenario.reservations.availability).not.toHaveBeenCalled();
      expect(scenario.commercialEffect).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["absent", 404, "INVENTORY_NOT_FOUND"],
    ["unavailable", 409, "TICKETING_INVENTORY_UNAVAILABLE"],
    ["exhausted", 409, "TICKETING_INVENTORY_EXHAUSTED"],
    ["limit", 409, "TICKETING_QUANTITY_LIMIT"],
  ])(
    "preserves the %s offer outcome without new commercial operations",
    async (kind, status, error) => {
      const scenario = quoteScenario();
      if (kind === "absent")
        scenario.reservations.findInventoryById.mockResolvedValue(null);
      if (kind === "unavailable" || kind === "exhausted") {
        scenario.reservations.availability.mockResolvedValue({
          sellable: kind !== "unavailable",
          remainingQuantity: kind === "exhausted" ? 0 : 19,
          observedAt: now,
        });
      }
      const transport = new TicketingCommerceHttpTransport(
        scenario.dependencies,
      );
      const session = await issueQuoteSession(transport);
      const result = await transport.handle(
        request("/api/ticketing/v1/quote", "POST", quoteHeaders(session), {
          inventoryId: quoteInventory().id,
          quantity: kind === "limit" ? 7 : 2,
        }),
      );
      expect(result.status).toBe(status);
      expect(result.body.error).toBe(error);
      expect(scenario.commercialEffect).not.toHaveBeenCalled();
      if (kind === "absent")
        expect(scenario.reservations.availability).not.toHaveBeenCalled();
    },
  );

  it.each([
    undefined,
    null,
    "",
    " ",
    " morro-de-sao-paulo",
    "morro-de-sao-paulo ",
    "morro/dest",
    42,
  ])("fails closed for invalid configured destination %s", (destinationId) => {
    const scenario = quoteScenario();
    expect(
      () =>
        new TicketingCommerceHttpTransport({
          ...scenario.dependencies,
          destinationId: destinationId as unknown as string,
        }),
    ).toThrow("TICKETING_COMMERCE_DESTINATION_REQUIRED");
    expect(scenario.reservations.availability).not.toHaveBeenCalled();
  });

  it("preserves explicit legacy public transport compatibility without a configured destination", async () => {
    const scenario = quoteScenario(authenticatedQuote);
    const { destinationId, ...legacy } = scenario.dependencies;
    expect(destinationId).toBe("morro-de-sao-paulo");
    const result = await new TicketingPublicHttpTransport(legacy).handle(
      request(
        "/api/ticketing/v1/quote",
        "POST",
        {},
        {
          inventoryId: quoteInventory().id,
          quantity: 2,
        },
      ),
    );
    expect(result.status).toBe(200);
    expect(scenario.commercialEffect).not.toHaveBeenCalled();
  });
});

function validatedQuoteTestUrls(databaseUrl: string, adminUrl: string) {
  let target: URL;
  let adminTarget: URL;
  try {
    target = new URL(databaseUrl);
    adminTarget = new URL(adminUrl);
  } catch {
    throw new Error("A01_DISPOSABLE_TEST_DATABASE_REQUIRED");
  }
  const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
  if (
    databaseUrl !== databaseUrl.trim() ||
    adminUrl !== adminUrl.trim() ||
    target.protocol !== "mysql:" ||
    adminTarget.protocol !== "mysql:" ||
    !localHosts.has(target.hostname) ||
    adminTarget.hostname !== target.hostname ||
    target.port !== adminTarget.port ||
    target.pathname !== "/ticketing_m147_test" ||
    adminTarget.pathname !== "/mysql" ||
    target.href.includes("?") ||
    target.href.includes("#") ||
    adminTarget.href.includes("?") ||
    adminTarget.href.includes("#")
  )
    throw new Error("A01_DISPOSABLE_TEST_DATABASE_REQUIRED");
  return Object.freeze({ target: target.href, admin: adminTarget.href });
}

const quoteTestDatabase = "ticketing_a01_test";

function quoteFixtureUrls(databaseUrl: string, adminUrl: string) {
  const urls = validatedQuoteTestUrls(databaseUrl, adminUrl);
  const target = new URL(urls.target);
  target.pathname = `/${quoteTestDatabase}`;
  return Object.freeze({ target: target.href, admin: urls.admin });
}

describe("A01 disposable MySQL URL admission without I/O", () => {
  const target = "mysql://test@127.0.0.1:3306/ticketing_m147_test";
  const admin = "mysql://test@127.0.0.1:3306/mysql";

  it("accepts only the canonical option-free loopback test targets", () => {
    expect(validatedQuoteTestUrls(target, admin)).toEqual({ target, admin });
  });

  it("derives the A01 schema only from the admitted M147 source", () => {
    expect(quoteFixtureUrls(target, admin)).toEqual({
      target: "mysql://test@127.0.0.1:3306/ticketing_a01_test",
      admin,
    });
    for (const name of ["arbitrary", "ticketing_a01_test"]) {
      expect(() =>
        quoteFixtureUrls(target.replace("ticketing_m147_test", name), admin),
      ).toThrow("A01_DISPOSABLE_TEST_DATABASE_REQUIRED");
    }
  });

  it.each(
    [
      "?socketPath=/tmp/a01-foreign.sock",
      "?host=foreign.example",
      "?port=3307",
      "?database=foreign",
      "?uri=mysql://foreign.example/foreign",
      "?ssl=true",
      "#foreign",
      "?",
      "#",
    ].flatMap(
      (suffix) =>
        [
          ["target", suffix],
          ["admin", suffix],
        ] as const,
    ),
  )("rejects %s URL options %s before any driver I/O", (side, suffix) => {
    const connection = vi
      .spyOn(mysql, "createConnection")
      .mockImplementation(() => {
        throw new Error("UNEXPECTED_A01_DRIVER_CONNECTION");
      });
    const pool = vi.spyOn(mysql, "createPool").mockImplementation(() => {
      throw new Error("UNEXPECTED_A01_DRIVER_POOL");
    });
    try {
      expect(() =>
        validatedQuoteTestUrls(
          target + (side === "target" ? suffix : ""),
          admin + (side === "admin" ? suffix : ""),
        ),
      ).toThrow("A01_DISPOSABLE_TEST_DATABASE_REQUIRED");
      expect(connection).not.toHaveBeenCalled();
      expect(pool).not.toHaveBeenCalled();
    } finally {
      connection.mockRestore();
      pool.mockRestore();
    }
  });
});

const quoteDatabaseUrl = process.env.TICKETING_DATABASE_URL;
const quoteAdminUrl = process.env.MYSQL_ADMIN_DATABASE_URL;
const describeQuoteMySql =
  quoteDatabaseUrl && quoteAdminUrl ? describe : describe.skip;

interface QuoteReservationRow extends RowDataPacket {
  readonly reservation_id: string;
  readonly order_id: string | null;
  readonly payment_id: string | null;
}

describeQuoteMySql.sequential("A01 guest quote real MySQL composition", () => {
  let pool: Pool;
  let disposableTargetVerified = false;
  const localId = "tin_a01_quote_mysql_local";
  const foreignId = "tin_a01_quote_mysql_foreign";
  const inventoryIds = [localId, foreignId];

  async function cleanup() {
    if (!disposableTargetVerified)
      throw new Error("A01_TEST_TARGET_NOT_VERIFIED");
    await pool.execute(
      "DELETE FROM ticketing_reservation_events WHERE inventory_id IN (?, ?)",
      inventoryIds,
    );
    await pool.execute(
      "DELETE FROM ticketing_reservations WHERE inventory_id IN (?, ?)",
      inventoryIds,
    );
    await pool.execute(
      "DELETE FROM ticketing_inventory WHERE inventory_id IN (?, ?)",
      inventoryIds,
    );
  }

  async function snapshot() {
    const [reservations] = await pool.query<QuoteReservationRow[]>(
      "SELECT * FROM ticketing_reservations WHERE inventory_id IN (?, ?) ORDER BY reservation_id",
      inventoryIds,
    );
    const [events] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM ticketing_reservation_events WHERE inventory_id IN (?, ?) ORDER BY event_id",
      inventoryIds,
    );
    const [inventory] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM ticketing_inventory WHERE inventory_id IN (?, ?) ORDER BY inventory_id",
      inventoryIds,
    );
    return { reservations, events, inventory };
  }

  async function hold(
    repository: MySqlTicketReservationRepository,
    inventoryId: string,
    reservationId: string,
    expiresAt: string,
    quantity = 1,
  ) {
    const key = createTicketReservationRequestKey(inventoryId, reservationId);
    if (!key) throw new Error("INVALID_A01_MYSQL_REQUEST_KEY");
    await repository.hold({
      reservationId,
      requestKey: key,
      inventoryId,
      holderReference: "a01_quote_fixture_holder",
      quantity,
      heldAt: "2026-09-17T21:40:00.000Z",
      expiresAt,
      actorReference: "a01_quote_fixture",
    });
  }

  beforeAll(async () => {
    if (!quoteDatabaseUrl || !quoteAdminUrl)
      throw new Error("A01_TEST_MYSQL_URLS_REQUIRED");
    const urls = quoteFixtureUrls(quoteDatabaseUrl, quoteAdminUrl);
    const admin = await mysql.createConnection(urls.admin);
    try {
      await admin.query(
        `CREATE DATABASE IF NOT EXISTS ${quoteTestDatabase} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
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
    expect(identity[0]?.database_name).toBe(quoteTestDatabase);
    await applyTicketingM150ReservationSchema(pool);
    disposableTargetVerified = true;
  });

  beforeEach(async () => {
    await cleanup();
    const repository = new MySqlTicketReservationRepository(pool);
    await repository.saveInventory(
      quoteInventory("morro-de-sao-paulo", localId),
    );
    await repository.saveInventory(quoteInventory("itacare", foreignId));
  });

  afterAll(async () => {
    if (pool) {
      try {
        if (disposableTargetVerified) await cleanup();
      } finally {
        await pool.end();
      }
    }
  });

  it("LOJA-03.2 published price and scope are read-only", async () => {
    if (!disposableTargetVerified || !quoteDatabaseUrl || !quoteAdminUrl)
      throw new Error("A01_TEST_TARGET_NOT_VERIFIED");
    const urls = quoteFixtureUrls(quoteDatabaseUrl, quoteAdminUrl);
    await applyTicketingPublicApiSchema(pool);
    const observer = await mysql.createConnection(urls.target);
    const tables = [
      "ticketing_reservation_events",
      "ticketing_reservations",
      "ticketing_admission_profiles",
      "ticketing_inventory_catalog_bindings",
      "ticketing_inventory_ownership",
      "ticketing_inventory",
    ];
    let id: string | undefined;
    const observe = async (inventoryId: string) => {
      const result = [];
      for (const table of tables) {
        const key =
          table === tables[0]
            ? "event_id"
            : table === tables[1]
              ? "reservation_id"
              : "inventory_id";
        const [rows] = await observer.execute<RowDataPacket[]>(
          `SELECT * FROM ${table} WHERE inventory_id = ? ORDER BY ${key}`,
          [inventoryId],
        );
        result.push(rows);
      }
      return result;
    };
    try {
      const [identity] = await observer.query<RowDataPacket[]>(
        "SELECT DATABASE() db, @@server_uuid uuid, CONNECTION_ID() cid, VERSION() ver, @@autocommit ac",
      );
      const [writer] = await pool.query<
        (RowDataPacket & { uuid: string; cid: number })[]
      >("SELECT @@server_uuid uuid, CONNECTION_ID() cid");
      expect(identity[0]).toMatchObject({
        db: quoteTestDatabase,
        uuid: writer[0]?.uuid,
        ac: 1,
      });
      expect(identity[0]?.ver).toMatch(/^8\.4\./);
      expect(identity[0]?.cid).not.toBe(writer[0]?.cid);
      const inventory = new MySqlTicketingBusinessInventoryRepository(pool);
      const created = await inventory.createForBusiness({
        businessId: "business-a",
        destinationId: "morro-de-sao-paulo",
        requestKey: "loja03_fixture_001",
        actorSubject: "owner:business-a",
        recordedAt: "2026-09-17T20:00:00.000Z",
        offer: {
          productKind: "business_experience",
          productReference: "fixture-loja03",
          label: "Synthetic admission",
          unitAmountMinor: 8000,
          currency: "BRL",
          pricingVersion: "loja03-v1",
          capacity: 5,
          maxPerReservation: 5,
          salesStartAt: "2026-09-17T12:00:00.000Z",
          salesEndAt: "2026-09-17T22:00:30.000Z",
          startsAt: "2026-09-18T02:59:00.000Z",
          endsAt: "2026-09-18T09:00:00.000Z",
          canonicalOfferId: "event_loja03_fixture",
          admission: {
            placeId: "place_loja03",
            subtype: "party",
            ticketType: "Pista",
            tierLabel: "Fixture",
            displayOrder: 10,
          },
        },
      });
      expect(created.replayed).toBe(false);
      id = created.offer.id;
      const repo = new MySqlTicketReservationRepository(pool);
      const before = await observe(id);
      expect(before.map((rows) => rows.length)).toEqual([0, 0, 1, 1, 1, 1]);
      const scope = {
        inventoryId: id,
        businessId: "business-a",
        placeId: "place_loja03",
        destinationId: "morro-de-sao-paulo",
        offerId: "event_loja03_fixture",
        publishedRevision: 1,
        publishedPrice: { minorUnits: 8000, currency: "BRL" },
      };
      vi.useFakeTimers({ toFake: ["Date"] });
      const calls = vi.spyOn(pool, "execute");
      try {
        vi.setSystemTime(new Date(now));
        for (const publishedPrice of [
          { minorUnits: 0, currency: "BRL" },
          { minorUnits: 8000.5, currency: "BRL" },
          { minorUnits: 8000, currency: "brl" },
        ]) {
          expect(
            await repo.readStorefrontAvailability({ ...scope, publishedPrice }),
          ).toBeNull();
          expect(calls).not.toHaveBeenCalled();
        }
        expect(await repo.readStorefrontAvailability(scope)).toEqual({
          inventoryId: id,
          observedAt: now,
          availableQuantity: 5,
          expiresAt: "2026-09-17T22:00:30.000Z",
        });
        expect(calls).toHaveBeenCalledTimes(1);
        for (const publishedPrice of [
          { minorUnits: 8001, currency: "BRL" },
          { minorUnits: 8000, currency: "USD" },
          { minorUnits: 8001, currency: "USD" },
        ]) {
          expect(
            await repo.readStorefrontAvailability({ ...scope, publishedPrice }),
          ).toBeNull();
        }
        expect(calls).toHaveBeenCalledTimes(4);
        for (const delta of [
          { businessId: "business-b" },
          { placeId: "place_other" },
          { destinationId: "ilheus" },
          { offerId: "event_other" },
        ])
          expect(
            await repo.readStorefrontAvailability({ ...scope, ...delta }),
          ).toBeNull();
        expect(calls).toHaveBeenCalledTimes(8);
        for (const [sql] of calls.mock.calls) {
          expect(sql).toMatch(/^SELECT\b/i);
          expect(sql).not.toMatch(/\b(UPDATE|DELETE|INSERT|CALL|REPLACE)\b/i);
        }
      } finally {
        calls.mockRestore();
        vi.useRealTimers();
      }
      expect(await observe(id)).toEqual(before);
    } finally {
      try {
        if (id) {
          for (const table of tables)
            await pool.execute(`DELETE FROM ${table} WHERE inventory_id = ?`, [
              id,
            ]);
          expect((await observe(id)).every((rows) => rows.length === 0)).toBe(
            true,
          );
        }
      } finally {
        await observer.end();
      }
    }
  });

  it("quotes guest and authenticated parity while expiring only preexisting stale holds once", async () => {
    const repository = new MySqlTicketReservationRepository(pool);
    const validId = "trv_a01_quote_mysql_valid";
    const expiredId = "trv_a01_quote_mysql_expired";
    await hold(repository, localId, validId, "2026-09-17T22:10:00.000Z");
    await hold(repository, localId, expiredId, "2026-09-17T21:50:00.000Z", 2);
    const before = await snapshot();
    const validBefore = await repository.findReservationById(validId);
    const holdSpy = vi.spyOn(repository, "hold");
    const confirmSpy = vi.spyOn(repository, "confirmAuthoritative");
    const cancelSpy = vi.spyOn(repository, "cancelHold");
    const scenario = quoteScenario();
    const transport = new TicketingCommerceHttpTransport({
      ...scenario.dependencies,
      reservations: repository,
    });
    const session = await issueQuoteSession(transport);
    const input = { inventoryId: localId, quantity: 2 };
    const guest = await transport.handle(
      request("/api/ticketing/v1/quote", "POST", quoteHeaders(session), input),
    );
    const authenticated = await new TicketingCommerceHttpTransport({
      ...scenario.dependencies,
      reservations: repository,
      authorization: authenticatedQuote,
    }).handle(request("/api/ticketing/v1/quote", "POST", {}, input));
    const repeated = await transport.handle(
      request("/api/ticketing/v1/quote", "POST", quoteHeaders(session), input),
    );
    expect(guest.status).toBe(200);
    expect(authenticated.status).toBe(200);
    expect(repeated.status).toBe(200);
    expect(guest.body.data).toEqual(authenticated.body.data);
    expect(repeated.body.data).toEqual(guest.body.data);
    expect(guest.body.data).toMatchObject({
      inventoryId: localId,
      quantity: 2,
      unitAmount: { minorUnits: 5_000, currency: "BRL" },
      totalAmount: { minorUnits: 10_000, currency: "BRL" },
      pricingVersion: "a01-test-v1",
      availableQuantity: 19,
      maxPerReservation: 6,
      observedAt: now,
      expiresAt: "2026-09-17T22:01:00.000Z",
    });
    const after = await snapshot();
    expect(after.reservations.map((row) => row.reservation_id)).toEqual(
      before.reservations.map((row) => row.reservation_id),
    );
    expect(after.inventory).toEqual(before.inventory);
    expect(after.events).toHaveLength(before.events.length + 1);
    expect(await repository.findReservationById(validId)).toEqual(validBefore);
    expect(await repository.findReservationById(expiredId)).toMatchObject({
      status: "expired",
      expiredAt: now,
      updatedAt: now,
      orderId: null,
      paymentId: null,
    });
    const expiryEvents = (await repository.listEvents(expiredId)).filter(
      (event) => event.eventType === "expired",
    );
    expect(expiryEvents).toHaveLength(1);
    expect(expiryEvents[0]).toMatchObject({
      actorReference: "system_expiry",
      occurredAt: now,
    });
    expect(
      after.reservations.every(
        (row) => row.order_id === null && row.payment_id === null,
      ),
    ).toBe(true);
    expect(holdSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(scenario.commercialEffect).not.toHaveBeenCalled();
  });

  it("rejects foreign inventory for both actors before SQL availability or stale-hold maintenance", async () => {
    const repository = new MySqlTicketReservationRepository(pool);
    await hold(
      repository,
      foreignId,
      "trv_a01_quote_mysql_foreign",
      "2026-09-17T21:50:00.000Z",
    );
    const before = await snapshot();
    const availability = vi.spyOn(repository, "availability");
    const scenario = quoteScenario();
    const transport = new TicketingCommerceHttpTransport({
      ...scenario.dependencies,
      reservations: repository,
    });
    const session = await issueQuoteSession(transport);
    const input = {
      inventoryId: foreignId,
      quantity: 2,
      destinationId: "itacare",
    };
    const guest = await transport.handle(
      request("/api/ticketing/v1/quote", "POST", quoteHeaders(session), input),
    );
    const authenticated = await new TicketingCommerceHttpTransport({
      ...scenario.dependencies,
      reservations: repository,
      authorization: authenticatedQuote,
    }).handle(request("/api/ticketing/v1/quote", "POST", {}, input));
    expect(guest.status).toBe(404);
    expect(authenticated.status).toBe(404);
    expect(guest.body).toEqual(authenticated.body);
    expect(guest.body.error).toBe("INVENTORY_NOT_FOUND");
    expect(availability).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
    expect(scenario.commercialEffect).not.toHaveBeenCalled();
  });

  it("recovers an own guest attempt without another hold or commercial effect", async () => {
    await applyTicketingPublicApiSchema(pool);
    const repository = new MySqlTicketReservationRepository(pool);
    const holders = new MySqlTicketHolderProfileRepository(pool);
    const inventory = {
      ...quoteInventory("morro-de-sao-paulo", localId),
      capacity: 1,
      maxPerReservation: 1,
    };
    await repository.saveInventory(inventory);
    let clock = now;
    const order = vi.fn(async () => ({
      order: { id: "ord_guest_lookup_fixture" },
      replayed: false,
    }));
    const handoff = vi.fn((input: object) => ({
      ...input,
      token: "fixture-only",
    }));
    const holdSpy = vi.spyOn(repository, "hold");
    const deps = {
      ...dependencies(),
      reservations: repository,
      holders,
      reads: new MySqlTicketingPublicReadRepository(pool),
      clock: { now: () => clock },
      allowCommerce: async (id: string, action: string) =>
        id === inventory.destinationId && action === "ticketing",
      reservationOrders: { placeReservationOrder: order },
      checkoutHandoffs: { issue: handoff },
    } as unknown as TicketingCommerceHttpTransportDependencies;
    const local = new TicketingCommerceHttpTransport(deps);
    const foreign = new TicketingCommerceHttpTransport({
      ...deps,
      destinationId: "itacare",
    });
    const guest = await issueQuoteSession(local);
    const same = await local.handle(
      request(
        "/api/ticketing/v1/consumer-session",
        "POST",
        quoteHeaders(guest),
        {},
      ),
    );
    expect(same.status).toBe(200);
    expect(sessionCookie(String(same.headers["Set-Cookie"]))).toBe(
      guest.cookie,
    );
    const subject = String((same.body.data as { subject: string }).subject);
    expect(subject).toMatch(/^guest:[a-f0-9]{32}$/u);
    const other = await issueQuoteSession(local);
    expect(other.cookie).not.toBe(guest.cookie);
    const reference = "web_guest_lookup_01";
    const attempt = (
      transport: TicketingCommerceHttpTransport,
      cookie: string,
      selection = `${localId}:1`,
    ) =>
      transport.handle(
        request("/api/ticketing/v1/reservations", "GET", {
          cookie,
          "idempotency-key": reference,
          "x-ticketing-selection": selection,
        }),
      );
    const profile = () => holders.findByHolderReference(subject);
    try {
      const quoteRequest = () =>
        local.handle(
          request("/api/ticketing/v1/quote", "POST", quoteHeaders(guest), {
            inventoryId: localId,
            quantity: 1,
          }),
        );
      const quote = await quoteRequest();
      expect(quote.status).toBe(200);
      // A lost successful response must not be needed to recover the attempt.
      const created = await local.handle(
        request(
          "/api/ticketing/v1/reservations",
          "POST",
          { ...quoteHeaders(guest), "idempotency-key": reference },
          {
            inventoryId: localId,
            quantity: 1,
            expectedQuote: {
              ...(quote.body.data as object),
              destinationId: inventory.destinationId,
              product: inventory.product,
            },
            holder: {
              name: "Fixture Guest",
              email: "guest-lookup@example.invalid",
            },
            returnUrl: "https://morro.example/tickets.html",
          },
        ),
      );
      expect(created.status).toBe(201);
      const before = await snapshot();
      const identity = await profile();
      expect(identity).toMatchObject({
        holderReference: subject,
        email: "guest-lookup@example.invalid",
      });
      expect(before.reservations).toEqual([
        expect.objectContaining({
          holder_reference: subject,
          status: "held",
          quantity: 1,
          order_id: null,
          payment_id: null,
        }),
      ]);
      expect(before.events).toEqual([
        expect.objectContaining({
          event_type: "held",
          actor_reference: subject,
        }),
      ]);
      const id = before.reservations[0]?.reservation_id;
      expect(id).toMatch(/^trv_[a-f0-9]{32}$/u);
      const soldOut = await quoteRequest();
      expect(soldOut.status).toBe(409);
      expect(await snapshot()).toEqual(before);

      const proveRead = async (status: string, pending = false) => {
        const beforeRead = await snapshot();
        const own = await attempt(local, guest.cookie);
        expect(own.status).toBe(200);
        expect(own.body.attempt).toMatchObject({
          id,
          inventoryId: localId,
          destinationId: inventory.destinationId,
          quantity: 1,
          status,
        });
        expect(
          (own.body.attempt as Record<string, unknown>).reconciliationPending,
        ).toBe(pending ? true : undefined);
        for (const denied of [
          await attempt(local, other.cookie),
          await attempt(foreign, guest.cookie),
          await attempt(local, guest.cookie, `${localId}:2`),
          await attempt(local, guest.cookie, `${foreignId}:1`),
        ]) {
          expect(denied.status).toBe(200);
          expect(denied.body.attempt).toBeNull();
        }
        expect(await snapshot()).toEqual(beforeRead);
        expect(await profile()).toEqual(identity);
        expect(holdSpy).toHaveBeenCalledTimes(1);
        expect(order).toHaveBeenCalledTimes(1);
        expect(handoff).toHaveBeenCalledTimes(1);
      };
      await proveRead("held");
      const detailPath = `/api/ticketing/v1/reservations/${id}`;
      const ownDetail = await local.handle(
        request(detailPath, "GET", { cookie: guest.cookie }),
      );
      expect(ownDetail.status).toBe(200);
      expect(ownDetail.body.data).toMatchObject({ id, status: "held" });
      const beforeForeign = await snapshot();
      const foreignDetail = await foreign.handle(
        request(detailPath, "GET", { cookie: guest.cookie }),
      );
      const foreignTicket = await foreign.handle(
        request(`${detailPath}/ticket`, "GET", { cookie: guest.cookie }),
      );
      const foreignCancel = await foreign.handle(
        request(`${detailPath}/cancel`, "POST", quoteHeaders(guest), {}),
      );
      for (const denied of [foreignDetail, foreignTicket, foreignCancel]) {
        expect(denied.status).toBe(404);
        expect(denied.body.error).toBe("RESERVATION_NOT_FOUND");
      }
      expect(await snapshot()).toEqual(beforeForeign);
      clock = "2026-09-17T22:10:01.000Z";
      await proveRead("held", true);
      // Explicit maintenance, not the GET, transitions the elapsed hold.
      await repository.availability(localId, clock);
      await proveRead("expired");
      expect((await snapshot()).events).toHaveLength(2);
    } finally {
      await cleanup();
      await pool.execute(
        "DELETE FROM ticketing_holder_profiles WHERE holder_reference = ?",
        [subject],
      );
    }
  });

  it("denies invalid session, CSRF and origin before any inventory read or SQL maintenance", async () => {
    const repository = new MySqlTicketReservationRepository(pool);
    await hold(
      repository,
      localId,
      "trv_a01_quote_mysql_unauth",
      "2026-09-17T21:50:00.000Z",
    );
    const before = await snapshot();
    const findInventory = vi.spyOn(repository, "findInventoryById");
    const availability = vi.spyOn(repository, "availability");
    const scenario = quoteScenario();
    const transport = new TicketingCommerceHttpTransport({
      ...scenario.dependencies,
      reservations: repository,
    });
    const session = await issueQuoteSession(transport);
    for (const key of ["cookie", "x-csrf-token", "origin"]) {
      const headers = quoteHeaders(session);
      delete headers[key];
      const result = await transport.handle(
        request("/api/ticketing/v1/quote", "POST", headers, {
          inventoryId: localId,
          quantity: 2,
        }),
      );
      expect(result.status).toBe(key === "cookie" ? 401 : 403);
    }
    expect(findInventory).not.toHaveBeenCalled();
    expect(availability).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
    expect(scenario.commercialEffect).not.toHaveBeenCalled();
  });
});
