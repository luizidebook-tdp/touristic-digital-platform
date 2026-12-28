import { describe, expect, it, vi } from "vitest";

import { verifyCheckoutHandoffCapability } from "@touristic/ordering-server";

import {
  createPaymentsCheckoutAuthorityBootstrap,
  createServerPaymentsPolicy,
} from "./payments-api.mjs";

const secret = "payments-handoff-secret-at-least-thirty-two-characters";

function handoff() {
  return {
    sessionId: "bootstrap_session_123",
    planId: "growth",
    contractor: {
      name: "Bootstrap Guest",
      email: "guest@example.com",
      phone: "+55 75 99999-0000",
      document: "123.456.789-00",
    },
    businessDraft: {
      demoBusinessId: "demo-bootstrap",
      displayName: "Bootstrap Business",
      categoryId: "restaurant",
      specialty: "Local",
      environment: "sandbox",
      publishable: false,
    },
    acceptedTerms: [
      {
        type: "terms",
        version: "terms_v1",
        acceptedAt: "2026-08-16T07:00:00Z",
      },
      {
        type: "privacy",
        version: "privacy_v1",
        acceptedAt: "2026-08-16T07:00:00Z",
      },
    ],
    returnUrl: "https://morro.digital/checkout/return",
    tutorial: false,
    requiresPaymentsCapability: true,
  };
}

function bootstrap(overrides = {}) {
  return createPaymentsCheckoutAuthorityBootstrap({
    destinationId: "morro",
    allowCommerce: (id, action) =>
      Promise.resolve(id === "morro" && action === "business"),
    handoffSecret: secret,
    origins: new Set(["https://morro.digital"]),
    production: true,
    rateLimits: {
      consume: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
    },
    now: () => 1_787_000_000_000,
    audit: () => undefined,
    ...overrides,
  });
}

function request(body = handoff(), overrides = {}) {
  return {
    method: "POST",
    pathname: "/api/payments/v1/checkout-authority",
    headers: { origin: "https://morro.digital" },
    body,
    clientIp: "203.0.113.20",
    correlationId: "corr_bootstrap_12345678",
    ...overrides,
  };
}

describe("Payments server-issued checkout authority bootstrap", () => {
  it("issues a short-lived guest capability bound to the exact handoff", async () => {
    const transport = bootstrap();
    const result = await transport.handle(request());

    expect(result.status).toBe(201);
    expect(result.body.data.handoffToken).toEqual(expect.any(String));
    const context = verifyCheckoutHandoffCapability(
      result.body.data.handoffToken,
      handoff(),
      secret,
      { nowEpochSeconds: 1_787_000_000 },
    );
    expect(context).toEqual({
      requesterKind: "guest_capability",
      actorSubject: "guest:bootstrap_session_123",
      destinationId: "morro",
      tenantId: null,
    });

    const mutated = { ...handoff(), planId: "other" };
    expect(
      verifyCheckoutHandoffCapability(
        result.body.data.handoffToken,
        mutated,
        secret,
        { nowEpochSeconds: 1_787_000_000 },
      ),
    ).toBeNull();
  });

  it("denies issuance without current destination permission", async () => {
    for (const allowCommerce of [undefined, () => Promise.resolve(false)]) {
      let rateCalls = 0;
      const result = await bootstrap({
        allowCommerce,
        rateLimits: {
          consume: () => {
            rateCalls += 1;
            return Promise.resolve({ allowed: true, retryAfterSeconds: 0 });
          },
        },
      }).handle(request());
      expect(result.status).toBe(403);
      expect(result.body).toEqual({
        error: "DESTINATION_CAPABILITY_NOT_RELEASED",
      });
      expect(rateCalls).toBe(0);
    }
  });

  it("rejects cross-origin issuance before signing", async () => {
    const result = await bootstrap().handle(
      request(handoff(), { headers: { origin: "https://evil.example" } }),
    );
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "ORIGIN_DENIED" });
  });

  it("rejects a return URL outside the configured allow-list", async () => {
    const result = await bootstrap().handle({
      ...request(),
      body: { ...handoff(), returnUrl: "https://evil.example/return" },
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "RETURN_URL_DENIED" });
  });

  it("fails closed when the server-only HMAC secret is unavailable", async () => {
    const result = await bootstrap({ handoffSecret: "short" }).handle(
      request(),
    );
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ error: "CHECKOUT_AUTHORITY_UNAVAILABLE" });
  });

  it("rate-limits capability issuance without creating financial state", async () => {
    const result = await bootstrap({
      rateLimits: {
        consume: () =>
          Promise.resolve({ allowed: false, retryAfterSeconds: 17 }),
      },
    }).handle(request());
    expect(result.status).toBe(429);
    expect(result.body).toEqual({ error: "RATE_LIMITED" });
    expect(result.headers["Retry-After"]).toBe("17");
  });
});
const off = {
  RENDER_SERVICE_NAME: "morro-digital-v2-staging",
  PAYMENTS_PROVIDER_MODE: "mercado_pago",
  MERCADO_PAGO_CHECKOUT_MODE: "test",
  MERCADO_PAGO_TEST_CREDENTIALS_CONFIRMED: "false",
  STAGING_PAYMENTS_ACCEPTANCE_ENABLED: "false",
  STAGING_PAYMENTS_PROVIDER_ACCEPTANCE_AUTORUN: "false",
};

describe("server payments composition", () => {
  it("rejects payment requests before reading bodies or constructing core, card or subscription runtimes", async () => {
    const policy = createServerPaymentsPolicy({
      ...off,
      PAYMENTS_SUBSCRIPTIONS_ENABLED: "true",
    });
    const factory = vi.fn(() => {
      throw new Error("factory must not run");
    });
    const api = policy.createApi(factory, {});
    expect(await api.start()).toBe(false);
    for (const suffix of [
      "checkout-authority",
      "checkouts",
      "checkouts/checkout_123/card",
      "subscriptions",
      "subscriptions/sub_12345678/provider/cancel",
      "webhooks/sandbox",
      "payments/pay_12345678/refunds",
      "reconciliation/runs",
    ]) {
      const url = new URL(
        "/api/payments/v1/" + suffix,
        "https://local.invalid",
      );
      expect(api.matches(url.pathname)).toBe(true);
      const response = { setHeader: vi.fn(), end: vi.fn() };
      await api.handle(
        {
          method: "POST",
          get body() {
            throw new Error("body read");
          },
        },
        response,
        url,
      );
      expect(response.statusCode).toBe(503);
      expect(response.end).toHaveBeenCalledWith(
        JSON.stringify({ error: "PAYMENTS_FEATURE_DISABLED" }),
      );
    }
    expect(api.matches("/api/places/v1/map")).toBe(false);
    for (const read of [
      api.adminFindPayment,
      api.adminFindLedger,
      api.adminFindOrder,
      api.adminFinancialSummary,
    ])
      expect(await read()).toEqual({ status: "unavailable", data: null });
    expect(await api.adminResolvePaymentTenant()).toEqual({
      status: "unavailable",
      tenantId: null,
    });
    expect(await api.adminResolveFindingTenant()).toEqual({
      status: "unavailable",
      tenantId: null,
      paymentId: null,
    });
    await api.stop();
    expect(factory).not.toHaveBeenCalled();
  });
  it("blocks reservations before holds, including no-deposit, without blocking catalogue reads", async () => {
    const policy = createServerPaymentsPolicy(off),
      gate = vi.fn(async () => true);
    for (const action of ["ticketing", "restaurant", "business", "noDeposit"])
      expect(await policy.commerceGate(gate)("morro", action)).toBe(false);
    expect(gate).not.toHaveBeenCalled();
    for (const path of [
      "/api/ticketing/v1/reservations",
      "/api/commerce/v1/restaurants/one/reservations",
    ]) {
      expect(policy.blocksReservation("POST", path)).toBe(true);
      expect(policy.blocksReservation("GET", path)).toBe(false);
    }
    expect(policy.blocksReservation("GET", "/api/places/v1/map")).toBe(false);
  });
  it("leaves enabled and production factories, options and destination gates intact", () => {
    for (const env of [
      { ...off, MERCADO_PAGO_TEST_CREDENTIALS_CONFIRMED: "true" },
      { ...off, RENDER_SERVICE_NAME: "morro-digital-v2" },
    ]) {
      const policy = createServerPaymentsPolicy(env);
      const options = { allowCommerce: vi.fn() };
      const factory = vi.fn((input) => input);
      expect(policy.createApi(factory, options)).toBe(options);
      expect(policy.commerceGate(options.allowCommerce)).toBe(
        options.allowCommerce,
      );
    }
  });
});
