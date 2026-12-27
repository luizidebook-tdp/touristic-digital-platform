import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentAdminApplicationService } from "@touristic/content-server";
import { snapshotReviewMode } from "../../../tooling/render/mysql-content-osm-identity.mjs";
import { prepareOsmDraft } from "../../../tooling/render/mysql-content-osm-prepare.mjs";
import { openEditorialEvidence } from "./content-osm-evidence.mjs";
import { createBusinessPortalOperations } from "./portal-business-operations.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createAffiliateAdminAdapter,
  createBusinessAdminAdapter,
  createContentAdminAdapter,
  createCrmAdminAdapter,
  createFinancialAdminAdapter,
  createDestinationAdminAdapter,
  createProductsAdminAdapter,
  createReservationsAdminAdapter,
  createTicketingAdminAdapter,
} from "./admin-domain-adapters.mjs";

function responseCapture() {
  const headers = new Map();
  return {
    statusCode: 0,
    payload: "",
    setHeader(name, value) {
      headers.set(String(name).toLowerCase(), String(value));
    },
    end(value = "") {
      this.payload = String(value);
    },
    header(name) {
      return headers.get(String(name).toLowerCase());
    },
  };
}

function request(method = "GET") {
  return {
    method,
    headers: Object.freeze({
      cookie: "md_session=fixture",
      "x-csrf-token": "csrf-fixture",
    }),
    socket: Object.freeze({ remoteAddress: "203.0.113.20" }),
    morroCorrelationId: "corr_financial_admin_test",
  };
}

async function readBody(source) {
  const chunks = [];
  for await (const chunk of source) {
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function fixture() {
  const handle = vi.fn(async (req, response, url) => {
    const body = req.method === "POST" ? await readBody(req) : null;
    response.statusCode = 200;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ ok: true }));
    return { req, url, body };
  });

  const paymentsApi = {
    handle,
    adminFindOrder: vi.fn(async (id) => ({
      status: id === "ord_admin_0001" ? "found" : "not_found",
      data: id === "ord_admin_0001" ? { id, status: "pending_payment" } : null,
    })),
    adminFindPayment: vi.fn(async (id) => ({
      status: id === "pay_admin_0001" ? "found" : "not_found",
      data: id === "pay_admin_0001" ? { id, status: "confirmed" } : null,
    })),
    adminResolvePaymentTenant: vi.fn(async (id) => ({
      status: id === "pay_admin_0001" ? "found" : "not_found",
      tenantId: id === "pay_admin_0001" ? "business-admin-0001" : null,
    })),
    adminResolveFindingTenant: vi.fn(async (id) => ({
      status: id === "rcf_admin_00000001" ? "found" : "not_found",
      tenantId: id === "rcf_admin_00000001" ? "business-admin-0001" : null,
      paymentId: id === "rcf_admin_00000001" ? "pay_admin_0001" : null,
    })),
    // prettier-ignore
    adminFinancialSummary: vi.fn(async ({ from, to }) => ({ status: from && to ? "found" : "invalid", data: from && to ? { period: { from, to }, payments: [{ status: "confirmed", currency: "BRL", count: 2, amountMinor: 12500 }], reconciliation: [{ state: "open", severity: "warning", count: 1 }] } : null })),
    adminFindLedger: vi.fn(async (key) => ({
      status: key === "payment_approved_pay_admin_0001" ? "found" : "not_found",
      data:
        key === "payment_approved_pay_admin_0001"
          ? { id: "ltx_admin_0001", externalKey: key }
          : null,
    })),
  };

  return {
    adapter: createFinancialAdminAdapter(paymentsApi),
    paymentsApi,
    handle,
  };
}

function supportResponseRecorder() {
  return {
    statusCode: 0,
    headers: new Map(),
    body: "",
    setHeader(name, value) {
      this.headers.set(String(name).toLowerCase(), value);
    },
    end(value = "") {
      this.body = String(value);
    },
  };
}

function supportDelegationBoundary() {
  const calls = [];
  return {
    calls,
    authApi: {
      async withDelegatedSession(request, effectiveUserId, operation) {
        calls.push({ request, effectiveUserId });
        return operation();
      },
    },
  };
}

describe("Control Center domain support delegation", () => {
  it("delegates Business owner-contract execution only when effectiveUser exists", async () => {
    const req = { method: "GET" };
    const response = supportResponseRecorder();
    const handle = vi.fn(async (_request, targetResponse, pathname) => {
      targetResponse.statusCode = 200;
      targetResponse.end(JSON.stringify({ pathname }));
    });
    const { authApi, calls } = supportDelegationBoundary();
    const adapter = createBusinessAdminAdapter({ handle }, authApi);

    await adapter.handle({
      request: req,
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/businesses/toca-do-morcego/profile",
      ),
      effectiveUser: { id: "business-owner" },
    });

    expect(calls).toEqual([
      { request: req, effectiveUserId: "business-owner" },
    ]);
    expect(handle).toHaveBeenCalledWith(
      req,
      response,
      "/api/business/toca-do-morcego/profile",
    );

    calls.length = 0;
    handle.mockClear();
    await adapter.handle({
      request: req,
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/businesses/toca-do-morcego/profile",
      ),
      effectiveUser: null,
    });
    expect(calls).toEqual([]);
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("routes governed Place suspension through the CMS publication owner", async () => {
    const response = supportResponseRecorder();
    const { authApi } = supportDelegationBoundary();
    const transitionPublication = vi.fn(async () => ({
      publicationState: "suspended",
      publishedRevision: { revision: 2 },
    }));
    const adapter = createBusinessAdminAdapter(
      { handle: vi.fn(async () => undefined) },
      authApi,
      { transitionPublication },
    );
    const body = Buffer.from(
      JSON.stringify({ action: "suspend", expectedRevision: 2 }),
      "utf8",
    );
    const req = {
      method: "POST",
      headers: {},
      async *[Symbol.asyncIterator]() {
        yield body;
      },
    };
    const actor = { subject: "platform-admin", role: "PLATFORM_ADMIN" };

    await adapter.handle({
      request: req,
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/businesses/business-a/cms/publication",
      ),
      actor,
      effectiveUser: null,
    });

    expect(transitionPublication).toHaveBeenCalledWith(
      actor,
      "business-a",
      "suspend",
      2,
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      businessId: "business-a",
      publicationState: "suspended",
      publishedRevision: 2,
    });
  });

  it("delegates CRM and Ticketing through the same Auth boundary", async () => {
    const req = { method: "GET" };
    const response = supportResponseRecorder();
    const { authApi, calls } = supportDelegationBoundary();
    const crmHandle = vi.fn(async () => undefined);
    const ticketingHandle = vi.fn(async () => undefined);
    const crm = createCrmAdminAdapter({ handle: crmHandle }, authApi);
    const ticketing = createTicketingAdminAdapter(
      { handle: ticketingHandle },
      authApi,
    );

    await crm.handle({
      request: req,
      response,
      requestUrl: new URL("http://localhost/api/admin/v1/crm/leads"),
      effectiveUser: { id: "business-owner" },
    });
    await ticketing.handle({
      request: req,
      response,
      requestUrl: new URL("http://localhost/api/admin/v1/ticketing/inventory"),
      effectiveUser: { id: "business-owner" },
    });

    expect(calls.map((entry) => entry.effectiveUserId)).toEqual([
      "business-owner",
      "business-owner",
    ]);
    expect(crmHandle).toHaveBeenCalledTimes(1);
    expect(ticketingHandle).toHaveBeenCalledTimes(1);
  });

  it("searches CRM leads through the owner HTTP boundary and preserves support delegation", async () => {
    const req = request("GET");
    const { authApi, calls } = supportDelegationBoundary();
    const crmHandle = vi.fn(async (_request, response, requestUrl) => {
      expect(requestUrl.pathname).toBe("/api/crm/leads");
      expect(requestUrl.searchParams.get("search")).toBe("toca");
      expect(requestUrl.searchParams.get("limit")).toBe("20");
      response.statusCode = 200;
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({
          data: [
            {
              id: 42,
              companyName: "Toca do Morcego",
              contactName: "Operação",
              email: "crm@example.com",
              stage: "proposal_sent",
              status: "active",
            },
          ],
        }),
      );
    });
    const adapter = createCrmAdminAdapter({ handle: crmHandle }, authApi);

    await expect(
      adapter.search({
        query: "toca",
        request: req,
        effectiveUser: { id: "business-owner" },
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        type: "crm-lead",
        id: "42",
        title: "Toca do Morcego",
        href: "#crm:42",
      }),
    ]);
    expect(calls).toEqual([
      { request: req, effectiveUserId: "business-owner" },
    ]);
  });

  it("allows the full governed Ticketing operator route set including offline revoke", async () => {
    const req = request("POST");
    const response = supportResponseRecorder();
    const { authApi } = supportDelegationBoundary();
    const handle = vi.fn(async (_request, targetResponse, targetUrl) => {
      targetResponse.statusCode = 200;
      targetResponse.end(JSON.stringify({ targetUrl: String(targetUrl) }));
    });
    const adapter = createTicketingAdminAdapter({ handle }, authApi);

    for (const pathname of [
      "/api/admin/v1/ticketing/operator/check-in",
      "/api/admin/v1/ticketing/operator/offline-devices",
      "/api/admin/v1/ticketing/operator/offline-devices/tdv_device_0001/revoke",
    ]) {
      await adapter.handle({
        request: req,
        response,
        requestUrl: new URL("http://localhost" + pathname),
        effectiveUser: null,
      });
    }

    expect(handle).toHaveBeenCalledTimes(3);
    expect(
      handle.mock.calls.map((call) =>
        String(call[2] instanceof URL ? call[2].pathname : call[2]),
      ),
    ).toEqual([
      "/api/ticketing/v1/operator/check-in",
      "/api/ticketing/v1/operator/offline-devices",
      "/api/ticketing/v1/operator/offline-devices/tdv_device_0001/revoke",
    ]);
  });

  it("fails closed when the internal Auth delegation boundary is absent", () => {
    expect(() =>
      createBusinessAdminAdapter({ handle: async () => undefined }),
    ).toThrow("ADMIN_SUPPORT_DELEGATION_BOUNDARY_REQUIRED");
  });
});

describe("Control Center Financial owner adapter", () => {
  it("projects exact Order, Payment and Ledger reads through Payments owner methods", async () => {
    const { adapter, paymentsApi } = fixture();

    const orderResponse = responseCapture();
    await adapter.handle({
      request: request(),
      response: orderResponse,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/orders/ord_admin_0001",
      ),
    });
    expect(orderResponse.statusCode).toBe(200);
    expect(JSON.parse(orderResponse.payload).data.id).toBe("ord_admin_0001");
    expect(paymentsApi.adminFindOrder).toHaveBeenCalledWith("ord_admin_0001");

    const paymentResponse = responseCapture();
    await adapter.handle({
      request: request(),
      response: paymentResponse,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/payments/pay_admin_0001",
      ),
    });
    expect(paymentResponse.statusCode).toBe(200);
    expect(JSON.parse(paymentResponse.payload).data.id).toBe("pay_admin_0001");

    const ledgerResponse = responseCapture();
    await adapter.handle({
      request: request(),
      response: ledgerResponse,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/financial/ledger/payment_approved_pay_admin_0001",
      ),
    });
    expect(ledgerResponse.statusCode).toBe(200);
    expect(JSON.parse(ledgerResponse.payload).data.id).toBe("ltx_admin_0001");

    const summaryResponse = responseCapture();
    // prettier-ignore
    await adapter.handle({ request: request(), response: summaryResponse, requestUrl: new URL("http://localhost/api/admin/v1/financial/summary?from=2026-09-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z") });
    expect(summaryResponse.statusCode).toBe(200);
    // prettier-ignore
    expect(JSON.parse(summaryResponse.payload).data).toMatchObject({ payments: [{ status: "confirmed", currency: "BRL", count: 2, amountMinor: 12500 }], reconciliation: [{ state: "open", severity: "warning", count: 1 }] });
    // prettier-ignore
    expect(paymentsApi.adminFinancialSummary).toHaveBeenCalledWith({ from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" });
  });

  it("fails closed for financial summaries in Support Mode across business scopes", async () => {
    const { adapter, paymentsApi } = fixture();
    const response = responseCapture();
    // prettier-ignore
    await adapter.handle({ request: request(), response, requestUrl: new URL("http://localhost/api/admin/v1/financial/summary?from=2026-09-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z"), effectiveUser: { id: "support-effective-user", businessIds: ["business-a", "business-b"] } });
    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.payload)).toEqual({
      error: "FINANCIAL_SUMMARY_SUPPORT_SCOPE_UNAVAILABLE",
    });
    expect(paymentsApi.adminFinancialSummary).not.toHaveBeenCalled();
  });

  it("delegates reconciliation reads to the canonical Payments route", async () => {
    const { adapter, handle } = fixture();
    const response = responseCapture();

    await adapter.handle({
      request: request(),
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/financial/reconciliation/payments/pay_admin_0001/findings",
      ),
    });

    expect(handle).toHaveBeenCalledTimes(1);
    const [, , delegatedUrl] = handle.mock.calls[0];
    expect(delegatedUrl.pathname).toBe(
      "/api/payments/v1/reconciliation/payments/pay_admin_0001/findings",
    );
  });

  it("resolves payment and finding tenant scope only through the Payments owner facade", async () => {
    const { adapter, paymentsApi } = fixture();

    await expect(
      adapter.resolvePaymentTenant("pay_admin_0001"),
    ).resolves.toEqual({
      status: "found",
      tenantId: "business-admin-0001",
    });
    await expect(
      adapter.resolveFindingTenant("rcf_admin_00000001"),
    ).resolves.toEqual({
      status: "found",
      tenantId: "business-admin-0001",
      paymentId: "pay_admin_0001",
    });

    expect(paymentsApi.adminResolvePaymentTenant).toHaveBeenCalledWith(
      "pay_admin_0001",
    );
    expect(paymentsApi.adminResolveFindingTenant).toHaveBeenCalledWith(
      "rcf_admin_00000001",
    );
  });

  it("generates the Financial-owned refund idempotency and immutable provider reason", async () => {
    const { adapter, handle } = fixture();
    const response = responseCapture();

    await adapter.refund({
      request: request("POST"),
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/financial/refunds/pay_admin_0001",
      ),
      paymentId: "pay_admin_0001",
    });

    const [delegated, , delegatedUrl] = handle.mock.calls[0];
    expect(delegatedUrl.pathname).toBe(
      "/api/payments/v1/payments/pay_admin_0001/refunds",
    );
    expect(delegated.headers["idempotency-key"]).toBe(
      "refund:v1:pay_admin_0001",
    );
    expect(delegated.headers["x-business-id"]).toBe("business-admin-0001");
    await expect(readBody(delegated)).resolves.toEqual({
      reason: "requested_by_business",
    });
  });

  it("generates reconciliation run and acknowledgement idempotency keys", async () => {
    const { adapter, handle } = fixture();

    const runResponse = responseCapture();
    await adapter.reconciliationRun({
      request: request("POST"),
      response: runResponse,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/financial/reconciliation/payments/pay_admin_0001/runs",
      ),
      paymentId: "pay_admin_0001",
      runId: "rrn_admin_00000001",
    });

    let [delegated, , delegatedUrl] = handle.mock.calls[0];
    expect(delegatedUrl.pathname).toBe(
      "/api/payments/v1/reconciliation/payments/pay_admin_0001/runs",
    );
    expect(delegated.headers["idempotency-key"]).toBe(
      "reconciliation:v1:rrn_admin_00000001",
    );
    await expect(readBody(delegated)).resolves.toEqual({
      runId: "rrn_admin_00000001",
    });

    const acknowledgementResponse = responseCapture();
    await adapter.reconciliationAcknowledge({
      request: request("POST"),
      response: acknowledgementResponse,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/financial/reconciliation/findings/rcf_admin_00000001/acknowledge",
      ),
      findingId: "rcf_admin_00000001",
    });

    [delegated, , delegatedUrl] = handle.mock.calls[1];
    expect(delegatedUrl.pathname).toBe(
      "/api/payments/v1/reconciliation/findings/rcf_admin_00000001/acknowledgements",
    );
    expect(delegated.headers["idempotency-key"]).toBe(
      "reconciliation-ack:v1:rcf_admin_00000001",
    );
    await expect(readBody(delegated)).resolves.toEqual({});
  });
});

describe("Control Center Affiliates owner adapter", () => {
  function affiliateFixture() {
    const runtime = {
      adminList: vi.fn(async (_actor, input) => ({
        status: "found",
        data: [
          {
            affiliateId: "aff_admin_0001",
            identityReference: "affiliate-admin@example.com",
            status: "active",
            roleCategory: "creator",
            approvedMembershipCount: 1,
            suspendedMembershipCount: 0,
            conversionCount: 2,
            query: input?.query ?? "",
          },
        ],
      })),
      adminRead: vi.fn(async (_actor, id) => ({
        status: id === "aff_admin_0001" ? "found" : "not_found",
        data:
          id === "aff_admin_0001"
            ? {
                affiliate: {
                  affiliateId: id,
                  identityReference: "affiliate-admin@example.com",
                  status: "active",
                },
                memberships: [
                  {
                    programId: "prog_admin_0001",
                    destinationId: "morro-de-sao-paulo",
                    status: "approved",
                  },
                ],
              }
            : null,
      })),
      adminChangeMembershipStatus: vi.fn(async (_actor, input) => ({
        status: "updated",
        data: { membership: input },
      })),
    };
    return {
      runtime,
      adapter: createAffiliateAdminAdapter(runtime),
      actor: {
        subject: "platform-owner",
        role: "PLATFORM_OWNER",
      },
    };
  }

  it("lists and searches affiliates only through the Affiliates owner runtime", async () => {
    const { adapter, runtime, actor } = affiliateFixture();
    const response = responseCapture();
    await adapter.handle({
      request: request(),
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/affiliates?query=creator&limit=10",
      ),
      actor,
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.payload).data[0].affiliateId).toBe(
      "aff_admin_0001",
    );
    expect(runtime.adminList).toHaveBeenCalledWith(actor, {
      query: "creator",
      limit: "10",
    });

    const results = await adapter.search({ query: "affiliate-admin", actor });
    expect(results).toEqual([
      expect.objectContaining({
        type: "affiliate",
        id: "aff_admin_0001",
        href: "#affiliates:aff_admin_0001",
      }),
    ]);
  });

  it("derives membership destination from owner detail before changing status", async () => {
    const { adapter, runtime, actor } = affiliateFixture();
    const result = await adapter.changeMembershipStatus({
      actor,
      affiliateId: "aff_admin_0001",
      programId: "prog_admin_0001",
      status: "suspended",
      correlationId: "corr_affiliate_admin_test",
    });

    expect(result.status).toBe("updated");
    expect(runtime.adminChangeMembershipStatus).toHaveBeenCalledWith(actor, {
      affiliateId: "aff_admin_0001",
      programId: "prog_admin_0001",
      destinationId: "morro-de-sao-paulo",
      status: "suspended",
      correlationId: "corr_affiliate_admin_test",
    });
  });

  it("does not call a mutation when the requested membership is not owner-backed", async () => {
    const { adapter, runtime, actor } = affiliateFixture();
    const result = await adapter.changeMembershipStatus({
      actor,
      affiliateId: "aff_admin_0001",
      programId: "prog_unknown_0001",
      status: "suspended",
      correlationId: "corr_affiliate_admin_test",
    });

    expect(result.status).toBe("not_found");
    expect(runtime.adminChangeMembershipStatus).not.toHaveBeenCalled();
  });
});

describe("Control Center Content owner adapter", () => {
  function bodyRequest(method, body) {
    const chunks = [Buffer.from(JSON.stringify(body), "utf8")];
    return {
      method,
      headers: {},
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) yield chunk;
      },
    };
  }

  function contentRuntimeFixture() {
    const document = Object.freeze({
      id: "content-admin-0001",
      destinationId: "morro-de-sao-paulo",
      kind: "place",
      locale: "pt-BR",
      status: "draft",
      version: 1,
      fields: Object.freeze({ title: "Segunda Praia" }),
      createdAt: "2026-09-20T20:00:00.000Z",
      updatedAt: "2026-09-20T20:00:00.000Z",
    });
    return {
      document,
      runtime: {
        adminList: vi.fn(async () => ({ status: "found", data: [document] })),
        adminRead: vi.fn(async () => ({ status: "found", data: document })),
        adminCreate: vi.fn(async () => ({ status: "created", data: document })),
        adminRevise: vi.fn(async () => ({
          status: "updated",
          data: { ...document, version: 2 },
        })),
        adminTransition: vi.fn(async () => ({
          status: "updated",
          data: { ...document, status: "preview" },
        })),
      },
    };
  }

  it("searches through the Content owner contract", async () => {
    const { runtime } = contentRuntimeFixture();
    const adapter = createContentAdminAdapter(runtime);
    const results = await adapter.search({ query: "Segunda" });

    expect(runtime.adminList).toHaveBeenCalledWith({
      query: "Segunda",
      limit: 20,
    });
    expect(results).toEqual([
      expect.objectContaining({
        type: "content",
        id: "content-admin-0001",
        title: "Segunda Praia",
        href: "#content:content-admin-0001",
      }),
    ]);
  });

  it("requires an administrative reason before owner mutation", async () => {
    const { runtime } = contentRuntimeFixture();
    const adapter = createContentAdminAdapter(runtime);
    const response = responseCapture();

    await adapter.handle({
      request: bodyRequest("POST", {
        id: "content-admin-0001",
        destinationId: "morro-de-sao-paulo",
        kind: "place",
        locale: "pt-BR",
        fields: { title: "Segunda Praia" },
        reason: "curto",
      }),
      response,
      requestUrl: new URL("http://localhost/api/admin/v1/content"),
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.payload)).toEqual({ error: "REASON_REQUIRED" });
    expect(runtime.adminCreate).not.toHaveBeenCalled();
  });

  it("allows snapshot review opt-in only through personal geographic authorizer", async () => {
    const { runtime, document } = contentRuntimeFixture();
    const snapshot = {
      ...document,
      sourceReference: "osm:node:900000000000001",
      fields: {
        title: document.fields.title,
        osmVersion: 1,
        osmLatitude: 0,
        osmLongitude: 0,
        osmGeoSourceProvenance: "source-reported-snapshot-review-only",
      },
    };
    runtime.adminRead.mockResolvedValue({ status: "found", data: snapshot });
    runtime.adminTransition.mockResolvedValue({
      status: "updated",
      data: { ...snapshot, status: "published" },
    });
    const adapter = createContentAdminAdapter(runtime);
    const actor = Object.freeze({
      reviewerSubject: "synthetic-owner",
      reviewerRole: "PLATFORM_OWNER",
      delegated: false,
      capability: "content.manage",
      stepUp: "confirmed",
    });
    const command = {
      status: "published",
      expectedRevision: snapshot.version,
      expectedStatus: snapshot.status,
      expectedUpdatedAt: snapshot.updatedAt,
      reviewMode: "human-verified-osm-snapshot-v1",
    };
    const call = async (delta = {}, context = {}) => {
      const response = responseCapture();
      const result = await adapter.handle({
        request: bodyRequest("POST", {
          ...command,
          reason: "Sintético somente para teste privado",
          ...delta,
        }),
        response,
        requestUrl: new URL(
          "http://localhost/api/admin/v1/content/content-admin-0001/transition",
        ),
        contentReviewer: () => actor,
        ...context,
      });
      return { response, result };
    };
    for (const [delta, context, expected] of [
      [{ reviewMode: "other" }, {}, 400],
      [{ status: "scheduled" }, {}, 400],
      [{ evidence: { verified: true } }, {}, 400],
      [{ expectedRevision: 2 }, {}, 409],
      [{}, { effectiveUser: { id: "support" } }, 403],
      [{}, { contentReviewer: () => null }, 403],
    ]) {
      const { response } = await call(delta, context);
      expect(response.statusCode).toBe(expected);
    }
    expect(runtime.adminTransition).not.toHaveBeenCalled();
    runtime.adminRead.mockResolvedValue({
      status: "found",
      data: { ...snapshot, fields: { title: "V1", osmLatitude: 0 } },
    });
    expect((await call()).response.statusCode).toBe(409);
    expect(runtime.adminTransition).not.toHaveBeenCalled();
    runtime.adminRead.mockResolvedValue({ status: "found", data: snapshot });
    const { response, result } = await call();
    expect(response.statusCode).toBe(200);
    expect(runtime.adminTransition).toHaveBeenCalledTimes(1);
    expect(runtime.adminTransition).toHaveBeenCalledWith(
      snapshot.id,
      { ...command, scheduledFor: undefined },
      actor,
    );
    expect(result.audit).toMatchObject({
      entityType: "content_document",
      entityId: snapshot.id,
      reason: "Sintético somente para teste privado",
      previousState: snapshot,
    });
  });

  it("returns immutable-audit context for successful Content mutations", async () => {
    const { runtime, document } = contentRuntimeFixture();
    const adapter = createContentAdminAdapter(runtime);
    const response = responseCapture();

    const outcome = await adapter.handle({
      request: bodyRequest("PATCH", {
        fields: { title: "Segunda Praia revisada" },
        reason: "Correção editorial solicitada",
      }),
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/content/content-admin-0001",
      ),
    });

    expect(response.statusCode).toBe(200);
    expect(runtime.adminRead).toHaveBeenCalledWith("content-admin-0001");
    expect(runtime.adminRevise).toHaveBeenCalledWith("content-admin-0001", {
      title: "Segunda Praia revisada",
    });
    expect(outcome.audit).toMatchObject({
      reason: "Correção editorial solicitada",
      entityType: "content_document",
      entityId: "content-admin-0001",
      previousState: document,
    });
    expect(outcome.audit.newState.version).toBe(2);
  });
});

describe("Control Center Destination owner adapter", () => {
  function destinationService() {
    let current = {
      id: "morro-de-sao-paulo",
      status: "active",
      locale: "pt-BR",
      timezone: "America/Bahia",
      currency: "BRL",
      branding: {
        name: "Morro de São Paulo",
        shortName: "Morro",
        tagline: "Descubra Morro",
      },
      center: { lat: -13.3833, lng: -38.9167, zoom: 13 },
      modules: ["map"],
      featureFlags: { map: true },
      version: 1,
      createdAt: "2026-09-20T00:00:00.000Z",
      updatedAt: "2026-09-20T00:00:00.000Z",
    };
    return {
      list: vi.fn(async () => [current]),
      read: vi.fn(async (id) =>
        id === current.id
          ? { status: "found", data: current }
          : { status: "not_found" },
      ),
      create: vi.fn(async (value) => ({ status: "created", data: value })),
      replace: vi.fn(async (_id, value) => {
        current = { ...current, ...value, version: current.version + 1 };
        return { status: "updated", data: current };
      }),
      setStatus: vi.fn(async (_id, status) => {
        current = { ...current, status, version: current.version + 1 };
        return { status: "updated", data: current };
      }),
    };
  }

  it("forwards exact versions and rejects stale or invalid edits before mutation", async () => {
    const service = destinationService();
    const adapter = createDestinationAdminAdapter({ service });
    const requestUrl = new URL(
      "http://localhost/api/admin/v1/destinations/morro-de-sao-paulo",
    );
    async function send(method, payload) {
      const response = responseCapture();
      const req = Object.assign(request(method), {
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(
            JSON.stringify({ ...payload, reason: "Revisão de módulos" }),
          );
        },
      });
      await adapter.handle({
        request: req,
        response,
        requestUrl,
        authorizeDestinationWrite: async () => true,
      });
      return { code: response.statusCode, body: JSON.parse(response.payload) };
    }
    const legacy = await service.read("morro-de-sao-paulo");
    service.read.mockResolvedValueOnce({
      ...legacy,
      data: {
        ...legacy.data,
        modules: ["map", "extension"],
        featureFlags: { map: false, assistant: true, custom: true },
      },
    });
    expect((await send("GET")).body.effectiveModules).toEqual([
      "extension",
      "assistant",
    ]);
    const first = (await send("GET")).body.data;
    const second = (await send("GET")).body.data;
    expect([first.version, second.version]).toEqual([1, 1]);
    for (const change of [
      { modules: [] },
      { featureFlags: { map: false } },
      { featureFlags: { ["map" + String.fromCharCode(0)]: false } },
      { center: { ...first.center, lat: 89.01 } },
      { center: { ...first.center, lat: -90 } },
    ]) {
      expect(
        (
          await send("PUT", {
            destination: { ...first, ...change },
            expectedVersion: 1,
          })
        ).code,
      ).toBe(400);
    }
    expect(service.replace).not.toHaveBeenCalled();
    const saved = await send("PUT", {
      destination: { ...first, modules: ["map", "navigation", "assistant"] },
      expectedVersion: first.version,
    });
    expect(saved).toMatchObject({ code: 200, body: { data: { version: 2 } } });
    const conflict = {
      code: 409,
      body: { error: "DESTINATION_STALE_VERSION" },
    };
    expect(
      await send("PUT", {
        destination: second,
        expectedVersion: second.version,
      }),
    ).toMatchObject(conflict);
    expect(
      await send("PATCH", {
        status: "suspended",
        expectedVersion: second.version,
      }),
    ).toMatchObject(conflict);
    for (const expectedVersion of [undefined, null, "2", 0, -1, 2.5, 2 ** 53]) {
      expect(
        (await send("PATCH", { status: "suspended", expectedVersion })).code,
      ).toBe(400);
    }
    expect((await send("GET")).body.data).toEqual(saved.body.data);
    expect(service.replace).toHaveBeenCalledTimes(1);
    expect(service.replace).toHaveBeenCalledWith(
      first.id,
      { ...first, modules: ["map", "navigation", "assistant"] },
      1,
    );
    expect(service.setStatus).not.toHaveBeenCalled();
    expect(
      await send("PATCH", { status: "suspended", expectedVersion: 2 }),
    ).toMatchObject({
      code: 200,
      body: { data: { status: "suspended", version: 3 } },
    });
    expect(service.setStatus).toHaveBeenCalledTimes(1);
    expect(service.setStatus).toHaveBeenCalledWith(first.id, "suspended", 2);
  });

  it("requires explicit host publication and reconciles a lost CAS response without replay", async () => {
    const service = destinationService();
    const adapter = createDestinationAdminAdapter(
      { service },
      { host: "shared.example", isStatic: (id) => id === "morro-de-sao-paulo" },
    );
    const { data } = await destinationService().read("morro-de-sao-paulo");
    const draft = {
      ...data,
      id: "ilheus",
      status: "suspended",
      center: {
        ...data.center,
        publication: { countryCode: "BR", radiusMeters: 13000, binding: null },
      },
    };
    const active = { ...draft, status: "active" };
    let current = null;
    service.create.mockImplementation(async (value) => {
      current = { ...value, version: 1 };
      return { status: "created", data: current };
    });
    service.read.mockImplementation(async (id) =>
      current?.id === id
        ? { status: "found", data: current }
        : { status: "not_found" },
    );
    const allow = vi.fn(async () => true);
    async function write(method, payload, authorizeDestinationWrite = allow) {
      const response = responseCapture();
      const req = Object.assign(request(method), {
        async *[Symbol.asyncIterator]() {
          yield JSON.stringify({ ...payload, reason: "Publicação revisada" });
        },
      });
      const requestUrl = new URL(
        "http://localhost/api/admin/v1/destinations" +
          (method === "POST" ? "" : "/ilheus"),
      );
      await adapter.handle({
        request: req,
        response,
        requestUrl,
        authorizeDestinationWrite,
      });
      return { code: response.statusCode, ...JSON.parse(response.payload) };
    }
    expect((await write("POST", { destination: active })).code).toBe(400);
    expect(
      (await write("POST", { destination: draft }, async () => false)).code,
    ).toBe(403);
    expect((await write("POST", { destination: draft })).code).toBe(201);
    expect(
      (await write("PUT", { destination: active, expectedVersion: 1 })).code,
    ).toBe(400);
    expect(
      (await write("PATCH", { status: "active", expectedVersion: 1 })).code,
    ).toBe(400);
    const publish = {
      destination: active,
      expectedVersion: 1,
      publishOnSharedHost: true,
    };
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(service.replace).not.toHaveBeenCalled();
    const cas = service.replace.mockImplementationOnce(async () => {
      current = { ...active, version: 2 };
      throw new Error("reply lost");
    });
    expect(await write("PUT", publish)).toEqual({
      code: 503,
      error: "DESTINATION_WRITE_UNCONFIRMED",
      observedVersion: 2,
    });
    expect(allow).toHaveBeenLastCalledWith("ilheus", "Publicação revisada", 1);
    expect((await write("PUT", publish)).code).toBe(409);
    expect(cas).toHaveBeenCalledTimes(1);
    expect(cas).toHaveBeenCalledWith("ilheus", active, 1, "shared.example");
    expect((await service.read("ilheus")).data.version).toBe(2);
  });

  it("lists through the Destination owner service", async () => {
    const service = destinationService();
    const adapter = createDestinationAdminAdapter({ service });
    const response = responseCapture();
    await adapter.handle({
      request: request(),
      response,
      requestUrl: new URL("http://localhost/api/admin/v1/destinations"),
    });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.payload).destinations[0].id).toBe(
      "morro-de-sao-paulo",
    );
    expect(service.list).toHaveBeenCalledTimes(1);
  });

  it("requires an administrative reason before mutation", async () => {
    const service = destinationService();
    const adapter = createDestinationAdminAdapter({ service });
    const response = responseCapture();
    const req = Object.assign(request("PATCH"), {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(
          JSON.stringify({ status: "suspended", reason: "curto" }),
        );
      },
    });
    await adapter.handle({
      request: req,
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/destinations/morro-de-sao-paulo",
      ),
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.payload).error).toBe("REASON_REQUIRED");
    expect(service.setStatus).not.toHaveBeenCalled();
  });

  it("returns previous/new state audit metadata after governed status change", async () => {
    const service = destinationService();
    const adapter = createDestinationAdminAdapter({ service });
    const response = responseCapture();
    const req = Object.assign(request("PATCH"), {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(
          JSON.stringify({
            status: "suspended",
            expectedVersion: 1,
            reason: "Manutenção programada",
          }),
        );
      },
    });
    const audit = await adapter.handle({
      authorizeDestinationWrite: async () => true,
      request: req,
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/destinations/morro-de-sao-paulo",
      ),
    });
    expect(response.statusCode).toBe(200);
    expect(audit).toMatchObject({
      reason: "Manutenção programada",
      entityType: "destination",
      entityId: "morro-de-sao-paulo",
      previousState: { status: "active", version: 1 },
      newState: { status: "suspended", version: 2 },
    });
  });

  it("fails closed when the owner runtime is unavailable", async () => {
    const adapter = createDestinationAdminAdapter(null);
    const response = responseCapture();
    await adapter.handle({ response });
    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.payload).error).toBe(
      "DESTINATION_ADMIN_OWNER_UNAVAILABLE",
    );
  });
});

describe("Control Center Products and Reservations owner adapters", () => {
  it("projects Ticketing inventory through the Products admin contract", async () => {
    const ticketingApi = {
      adminListInventory: vi.fn(async () => ({
        status: "found",
        data: [
          {
            offer: {
              id: "tin_admin_0001",
              label: "Volta a Ilha",
              destinationId: "morro-de-sao-paulo",
              product: { kind: "tour", reference: "volta-a-ilha" },
            },
            businessId: "business-0001",
            availableQuantity: 8,
          },
        ],
      })),
      adminReadInventory: vi.fn(async () => ({
        status: "found",
        data: {
          projection: {
            offer: { id: "tin_admin_0001", label: "Volta a Ilha" },
            businessId: "business-0001",
          },
          availability: { remainingQuantity: 8 },
        },
      })),
      adminCreateBusinessOffer: vi.fn(async ({ businessId, offer }) => ({
        status: "created",
        data: {
          id: "mpi_admin_created_0000000000000000",
          businessId,
          ...offer,
          enabled: true,
        },
      })),
      adminDisableBusinessOffer: vi.fn(async ({ businessId, inventoryId }) => ({
        status: "updated",
        data: {
          id: inventoryId,
          businessId,
          enabled: false,
        },
      })),
    };
    const adapter = createProductsAdminAdapter(ticketingApi);
    const response = responseCapture();

    await adapter.handle({
      request: request(),
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/products?q=volta&businessId=business-0001",
      ),
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.payload).data[0]).toMatchObject({
      businessId: "business-0001",
      availableQuantity: 8,
    });
    expect(ticketingApi.adminListInventory).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "volta",
        businessId: "business-0001",
      }),
    );

    const search = await adapter.search({ query: "volta" });
    expect(search).toEqual([
      expect.objectContaining({
        type: "product",
        id: "tin_admin_0001",
        href: "#products:tin_admin_0001",
      }),
    ]);

    await expect(
      adapter.createBusinessOffer({
        request: request(),
        businessId: "business-0001",
        requestKey: "offer_admin_0001",
        offer: {
          productKind: "tour",
          productReference: "volta-a-ilha",
        },
      }),
    ).resolves.toMatchObject({
      status: "created",
      data: {
        businessId: "business-0001",
        enabled: true,
      },
    });

    await expect(
      adapter.disableBusinessOffer({
        request: request(),
        businessId: "business-0001",
        inventoryId: "tin_admin_0001",
      }),
    ).resolves.toMatchObject({
      status: "updated",
      data: {
        id: "tin_admin_0001",
        businessId: "business-0001",
        enabled: false,
      },
    });
  });

  it("projects global reservations and owner history without direct table access", async () => {
    const ticketingApi = {
      adminListReservations: vi.fn(async () => ({
        status: "found",
        data: [
          {
            reservation: {
              id: "trv_admin_0001",
              status: "confirmed",
              holderReference: "holder-0001",
            },
            businessId: "business-0001",
            inventoryLabel: "Volta a Ilha",
          },
        ],
      })),
      adminReadReservation: vi.fn(async () => ({
        status: "found",
        data: {
          reservation: {
            id: "trv_admin_0001",
            status: "confirmed",
            holderReference: "holder-0001",
          },
          businessId: "business-0001",
          inventoryLabel: "Volta a Ilha",
          events: [{ eventType: "confirmed" }],
        },
      })),
      adminCancelHeldReservation: vi.fn(async (input) => ({
        status: "updated",
        data: {
          previousState: { id: input.reservationId, status: "held" },
          newState: { id: input.reservationId, status: "cancelled" },
          replayed: false,
        },
      })),
    };
    const adapter = createReservationsAdminAdapter(ticketingApi);
    const response = responseCapture();

    await adapter.handle({
      request: request(),
      response,
      requestUrl: new URL(
        "http://localhost/api/admin/v1/reservations?status=confirmed&q=holder-0001",
      ),
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.payload).data[0]).toMatchObject({
      businessId: "business-0001",
      inventoryLabel: "Volta a Ilha",
    });
    expect(ticketingApi.adminListReservations).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "holder-0001",
        status: "confirmed",
      }),
    );

    const search = await adapter.search({ query: "holder-0001" });
    expect(search).toEqual([
      expect.objectContaining({
        type: "reservation",
        id: "trv_admin_0001",
        href: "#reservations:trv_admin_0001",
      }),
    ]);

    await expect(
      adapter.cancelHeldReservation({
        reservationId: "trv_admin_0002",
        actorReference: "platform-owner",
      }),
    ).resolves.toMatchObject({
      status: "updated",
      data: {
        previousState: { status: "held" },
        newState: { status: "cancelled" },
      },
    });
    expect(ticketingApi.adminCancelHeldReservation).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationId: "trv_admin_0002",
        actorReference: "platform-owner",
      }),
    );
  });
});

describe("Contextual business operations adapter", () => {
  const actor = { subject: "operator", sessionId: "session", role: "admin" };
  const path = "/api/admin/v1/businesses/business-1/portal/operations";
  const search = "?placeId=place-1&destinationId=morro";
  function fixture({ allow = true, conflict = false } = {}) {
    let calls = 0;
    const authApi = {
      resolveSession: async () => actor,
      withDelegatedSession: async () => {
        throw Error("unexpected delegation");
      },
    };
    const auth = {
      isPlatformWideAuthRole: () => true,
      authorizeCapability: () => ({ allowed: true }),
    };
    const ticketingApi = {
      adminListContextualInventory: async (q) => {
        calls++;
        assert.deepEqual(q, {
          businessId: "business-1",
          destinationId: "morro",
          limit: 51,
        });
        return conflict
          ? {
              status: "conflict",
              error: "TICKETING_ADMIN_CONTEXT_INTEGRITY_CONFLICT",
            }
          : { status: "found", data: [] };
      },
      adminListContextualReservations: async () => ({
        status: "found",
        data: [],
      }),
    };
    const operations = createBusinessPortalOperations({
      authApi,
      auth,
      ticketingApi,
      authorizeCmsPlaceRead: async (c) =>
        allow && c.placeId === "place-1" && c.destinationId === "morro",
    });
    const adapter = createBusinessAdminAdapter(
      {
        handle: () => {
          throw Error("unexpected fallback");
        },
      },
      authApi,
      {},
      { businessPortalOperations: operations },
    );
    return { adapter, calls: () => calls };
  }
  async function run(f, query = search, method = "GET", effectiveUser = null) {
    const request = { method };
    const response = {
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v;
      },
      end(body) {
        this.body = JSON.parse(body);
      },
    };
    await f.adapter.handle({
      request,
      response,
      requestUrl: new URL("https://example.invalid" + path + query),
      actor,
      effectiveUser,
    });
    return response;
  }
  it("read contextual operations with no-store", async () => {
    const f = fixture();
    const r = await run(f);
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers["Cache-Control"], "no-store");
    assert.deepEqual(r.body.data.inventory.rows, []);
    assert.equal(r.body.data.destinationId, "morro");
    assert.equal(f.calls(), 1);
  });
  for (const query of [
    "",
    "?placeId=place-1",
    "?placeId=place-1&destinationId=morro&destinationId=other",
    search + "&extra=1",
  ])
    it("invalid " + query, async () => {
      const f = fixture();
      assert.equal((await run(f, query)).statusCode, 400);
      assert.equal(f.calls(), 0);
    });
  it("reject mutation", async () => {
    const f = fixture();
    assert.equal((await run(f, search, "POST")).statusCode, 405);
    assert.equal(f.calls(), 0);
  });
  it("reject delegation", async () => {
    const f = fixture();
    assert.equal(
      (await run(f, search, "GET", { id: "other" })).statusCode,
      403,
    );
    assert.equal(f.calls(), 0);
  });
  it("reject missing authority", async () => {
    const f = fixture({ allow: false });
    assert.equal((await run(f)).statusCode, 403);
    assert.equal(f.calls(), 0);
  });
  it("reject other destination", async () => {
    const f = fixture();
    assert.equal(
      (await run(f, search.replace("morro", "other"))).statusCode,
      403,
    );
    assert.equal(f.calls(), 0);
  });
  it("owner integrity conflict is not empty success", async () => {
    const f = fixture({ conflict: true });
    const r = await run(f);
    assert.equal(r.statusCode, 409);
    assert.equal(r.body.error, "TICKETING_ADMIN_CONTEXT_INTEGRITY_CONFLICT");
  });
});

describe("Contextual affiliate and CMS reads", () => {
  const actor = {
    subject: "operator",
    sessionId: "session",
    role: "PLATFORM_ADMIN",
  };
  const id = "aff_fixture_0001";
  const membership = {
    membershipId: "m1",
    programId: "p1",
    destinationId: "morro",
    programStatus: "active",
    status: "approved",
    financialOnboardingStatus: "approved",
  };
  const data = {
    affiliate: {
      affiliateId: id,
      status: "active",
      identityReference: "PRIVATE_ID",
    },
    memberships: [membership],
    commercial: { conversions: [], hasMore: false },
    balance: "PRIVATE_BALANCE",
  };
  const affiliateUrl = `https://example.invalid/api/admin/v1/affiliates/${id}/portal?destinationId=morro`;
  async function invoke(adapter, url, effectiveUser = null, method = "GET") {
    const response = responseCapture();
    await adapter.handle({
      request: request(method),
      response,
      requestUrl: new URL(url),
      actor,
      effectiveUser,
    });
    return {
      status: response.statusCode,
      body: JSON.parse(response.payload),
      cache: response.header("cache-control"),
    };
  }
  it("whitelists affiliate output and rejects revocation, mismatch and missing owner", async () => {
    const read = vi.fn(async () => ({ status: "found", data }));
    const authorize = vi.fn(async () => true);
    const adapter = createAffiliateAdminAdapter(
      {
        adminList: vi.fn(),
        adminRead: vi.fn(),
        adminChangeMembershipStatus: vi.fn(),
        adminReadDestinationPortal: read,
      },
      { authorizeAffiliatePortalRead: authorize },
    );
    const good = await invoke(adapter, affiliateUrl);
    expect(good.status).toBe(200);
    expect(good.cache).toBe("no-store");
    expect(JSON.stringify(good.body)).not.toContain("PRIVATE_");
    expect(read).toHaveBeenCalledWith(actor, id, "morro");
    authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await invoke(adapter, affiliateUrl)).status).toBe(403);
    read.mockResolvedValueOnce({
      status: "found",
      data: { ...data, affiliate: { affiliateId: "aff_other_0001" } },
    });
    expect((await invoke(adapter, affiliateUrl)).status).toBe(409);
    read.mockResolvedValueOnce({ status: "unavailable" });
    expect((await invoke(adapter, affiliateUrl)).status).toBe(503);
    read.mockClear();
    expect(
      (await invoke(adapter, affiliateUrl + "&destinationId=other")).status,
    ).toBe(400);
    expect((await invoke(adapter, affiliateUrl, { id: "other" })).status).toBe(
      403,
    );
    expect(read).not.toHaveBeenCalled();
  });
  it("requires contextual CMS selection and rechecks tabs before disclosing only allowed fields", async () => {
    const detail = {
      businessId: "business-a",
      placeId: "place-a",
      destinationId: "morro",
      name: "A",
      team: [{ email: "PRIVATE_EMAIL" }],
      profile: { description: "PRIVATE_PROFILE" },
      catalog: { productCount: 2, products: [{ name: "PRIVATE_PRODUCT" }] },
    };
    const getCmsDetail = vi.fn(async () => detail);
    const allow = vi.fn(async () => true);
    const tabs = vi.fn(async () => ["overview"]);
    const adapter = createBusinessAdminAdapter(
      {
        handle: vi.fn(() => {
          throw Error("unexpected fallback");
        }),
      },
      { withDelegatedSession: vi.fn() },
      { getCmsDetail },
      { authorizeCmsPlaceRead: allow, authorizeCmsPlaceTabs: tabs },
    );
    const url =
      "https://example.invalid/api/admin/v1/businesses/business-a/cms?placeId=place-a&destinationId=morro";
    const good = await invoke(adapter, url);
    expect(good.status).toBe(200);
    expect(good.cache).toBe("no-store");
    expect(JSON.stringify(good.body)).not.toContain("PRIVATE_");
    expect(getCmsDetail).toHaveBeenCalledWith("business-a", {
      placeId: "place-a",
      destinationId: "morro",
    });
    tabs
      .mockResolvedValueOnce(["overview"])
      .mockResolvedValueOnce(["overview", "profile"]);
    expect((await invoke(adapter, url)).status).toBe(403);
    getCmsDetail.mockResolvedValueOnce({ ...detail, placeId: "place-b" });
    expect((await invoke(adapter, url)).status).toBe(409);
    getCmsDetail.mockRejectedValueOnce(new Error("PRIVATE_DB_INTERNAL"));
    const failed = await invoke(adapter, url);
    expect(failed.status).toBe(503);
    expect(JSON.stringify(failed.body)).not.toContain("PRIVATE_");
    getCmsDetail.mockClear();
    expect((await invoke(adapter, url + "&extra=1")).status).toBe(400);
    expect((await invoke(adapter, url, { id: "other" })).status).toBe(403);
    expect((await invoke(adapter, url, null, "PUT")).status).toBe(403);
    expect(getCmsDetail).not.toHaveBeenCalled();
  });
});

describe("Control Center OSM snapshot review integration", () => {
  const directories = [];
  afterEach(async () => {
    await Promise.all(
      directories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  // Exact SHOW CREATE readback from ITA30, never executed.
  const table =
    "CREATE TABLE `content_documents` (\n  `id` varchar(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `destination_id` varchar(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `kind` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `locale` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `source_reference` varchar(240) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,\n  `status` enum('draft','preview','published','scheduled','archived') COLLATE utf8mb4_unicode_ci NOT NULL,\n  `version` int unsigned NOT NULL,\n  `fields_json` json NOT NULL,\n  `created_at` datetime(3) NOT NULL,\n  `updated_at` datetime(3) NOT NULL,\n  `scheduled_for` datetime(3) DEFAULT NULL,\n  `published_at` datetime(3) DEFAULT NULL,\n  `archived_at` datetime(3) DEFAULT NULL,\n  `osm_place_ref` varbinary(960) GENERATED ALWAYS AS ((case when ((cast(`kind` as char charset binary) = _binary'place') and (left(cast(`source_reference` as char charset binary),4) = _binary'osm:')) then cast(`source_reference` as char charset binary) else NULL end)) VIRTUAL,\n  `osm_place_dest` varbinary(640) GENERATED ALWAYS AS (if((`osm_place_ref` is null),NULL,cast(`destination_id` as char charset binary))) VIRTUAL,\n  `osm_place_lang` varbinary(160) GENERATED ALWAYS AS (if((`osm_place_ref` is null),NULL,cast(lower(replace(trim(`locale`),_utf8mb4'_',_utf8mb4'-')) as char charset binary))) VIRTUAL,\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `uq_osm_place_identity` (`osm_place_ref`,`osm_place_dest`,`osm_place_lang`),\n  KEY `idx_content_destination_status` (`destination_id`,`status`,`updated_at`),\n  KEY `idx_content_kind_locale` (`kind`,`locale`,`updated_at`),\n  KEY `idx_content_source_reference` (`source_reference`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";
  const sample = {
    url: "https://api.openstreetmap.org/api/0.6/node/900000000000001/7.json",
    status: 200,
    receivedAt: "2024-01-02T00:00:00.000Z",
    rawSha256:
      "8a073989173a3a56628e5ecdc341d5db2f77c30f9e0cc55e1ab6217ba134855d",
    rawBytes: 184,
    node: {
      type: "node",
      id: 900000000000001,
      version: 7,
      timestamp: "2024-01-01T00:00:00Z",
      lat: 0.001,
      lon: 0.002,
      tags: {
        name: "SYNTHETIC TEST ONLY",
        amenity: "restaurant",
      },
    },
    license: "ODbL-1.0",
    credit: "© OpenStreetMap contributors",
    attribution: "https://www.openstreetmap.org/copyright",
  };
  const input = Object.freeze({
    documentId: "fixture-document",
    destinationId: "fixture-only",
    locale: "pt-BR",
    sourceReference: "osm:node:900000000000001",
    osmVersion: 7,
  });

  async function fixture(change = {}) {
    const directory = await realpath(
      await mkdtemp(join(tmpdir(), "osm-test-")),
    );
    directories.push(directory);
    const bytes = JSON.stringify({ ...sample, ...change }, null, 2) + "\n";
    await writeFile(join(directory, sample.node.id + ".json"), bytes, {
      mode: 0o600,
    });
    const plan = {
      directory,
      binding: {
        ...input,
        title: sample.node.tags.name,
        fileSha256: createHash("sha256").update(bytes).digest("hex"),
        rawSha256: sample.rawSha256,
      },
      scope: {
        source: "destination-owner",
        destination: {
          id: input.destinationId,
          modules: { map: true },
          center: { latitude: 0, longitude: 0 },
          radiusMeters: 1000,
        },
      },
      target: { database: "fixture", serverUuid: "test-server" },
    };
    const rows = [];
    const connection = {
      threadId: 41,
      definition: table,
      version: "8.4.13",
      async query(sql) {
        if (sql.startsWith("SELECT DATABASE()"))
          return [
            [
              {
                db: "fixture",
                uuid: "test-server",
                cid: 41,
                version: this.version,
                pageSize: 16384,
                engine: "InnoDB",
                rowFormat: "Dynamic",
              },
            ],
          ];
        if (sql === "SHOW CREATE TABLE content_documents")
          return [
            [{ Table: "content_documents", "Create Table": this.definition }],
          ];
        assert.match(sql, /^SELECT id,/u);
        return [structuredClone(rows)];
      },
    };
    const deps = { connection, resolvePlan: async () => plan };
    return { deps, plan, rows, run: () => prepareOsmDraft(input, deps) };
  }

  const provenance = "source-reported-snapshot-review-only";
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

  async function snapshotFixture() {
    const f = await fixture();
    const { directory, binding } = f.plan;
    const query = `[out:json];node(${sample.node.id});out meta;`;
    const raw = Buffer.from(
      JSON.stringify({
        version: 0.6,
        generator: "Overpass API 0.7.62.4",
        osm3s: {
          timestamp_osm_base: "2026-01-02T00:00:00Z",
          copyright:
            "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.",
        },
        elements: [{ ...sample.node, timestamp: "2026-01-02T00:00:00Z" }],
      }),
    );
    binding.rawSha256 = hash(raw);
    const rawPath = join(directory, `overpass-${binding.rawSha256}.json`);
    const envelope = JSON.stringify({
      schema: "osm-overpass-snapshot-v2",
      url: "https://ovp.dresel.systems/api-sa/interpreter",
      method: "POST",
      status: 200,
      receivedAt: "2026-01-02T00:00:01.000Z",
      query,
      querySha256: hash(query),
      rawSha256: binding.rawSha256,
      rawBytes: raw.length,
      license: sample.license,
      credit: sample.credit,
      attribution: sample.attribution,
    });
    binding.fileSha256 = hash(envelope);
    await writeFile(rawPath, raw, { mode: 0o600 });
    await writeFile(join(directory, sample.node.id + ".json"), envelope);
    return { ...f, rawPath };
  }

  const reviewer = {
    reviewerSubject: "fixture-owner",
    reviewerRole: "PLATFORM_OWNER",
    delegated: false,
    capability: "content.manage",
    stepUp: "confirmed",
  };

  function repositoryFor(doc) {
    const writes = [];
    const service = new ContentAdminApplicationService({
      get: async (id) => (id === doc.id ? doc : null),
      create: async (next) => writes.push(next) === 1,
      replace: async (current, next) => {
        assert.equal(current, doc);
        writes.push(next);
        return true;
      },
    });
    return { service, writes };
  }

  async function snapshotReviewFixture() {
    const fixture = await snapshotFixture();
    const { draft } = await fixture.run();
    const { directory, scope } = fixture.plan;
    const binding = {
      ...input,
      revision: draft.version,
      expectedStatus: draft.status,
      expectedUpdatedAt: draft.updatedAt,
      fileSha256: fixture.plan.binding.fileSha256,
      rawSha256: fixture.plan.binding.rawSha256,
    };
    const proof = Buffer.from("SYNTHETIC independent evidence fixture only");
    const proofSha = hash(proof);
    await writeFile(
      join(directory, "verification-evidence-" + proofSha),
      proof,
      {
        mode: 0o600,
      },
    );
    const at = new Date().toISOString();
    const verification = {
      ...binding,
      schema: snapshotReviewMode,
      title: draft.fields.title,
      category: "restaurants",
      latitude: draft.fields.osmLatitude,
      longitude: draft.fields.osmLongitude,
      sourceReportedSnapshotAt: "2026-01-02T00:00:00Z",
      sourceReportedEditAt: "2026-01-02T00:00:00Z",
      sourceReceivedAt: "2026-01-02T00:00:01.000Z",
      verifierSubject: reviewer.reviewerSubject,
      verifiedAt: at,
      validUntil: new Date(Date.parse(at) + 600_000).toISOString(),
      independentReference: "SYNTHETIC independent review reference only",
      independentEvidenceSha256: proofSha,
      facts: {
        identity: true,
        location: true,
        category: true,
        current: true,
      },
    };
    async function install(delta = {}, bindingOverrides = {}) {
      const bytes = JSON.stringify({ ...verification, ...delta });
      const verificationSha256 = hash(bytes);
      const path = join(
        directory,
        "verification-" + verificationSha256 + ".json",
      );
      await writeFile(path, bytes, { mode: 0o600 });
      const bound = { ...binding, ...bindingOverrides, verificationSha256 };
      return {
        binding: bound,
        path,
        read: () => openEditorialEvidence(directory, [bound], scope),
      };
    }
    return {
      draft,
      directory,
      scope,
      binding,
      verification,
      install,
      proofSha,
    };
  }

  it("human-verified snapshot publishes only with explicit mode and exact bound receipt", async () => {
    const f = await snapshotReviewFixture();
    const { draft, directory, scope } = f;
    const installed = await f.install();
    const reader = await installed.read();
    assert.ok(reader);
    assert.equal(reader.forReview(draft, reviewer), null);
    assert.equal(
      reader.forReview(
        draft,
        { ...reviewer, reviewerSubject: "other" },
        snapshotReviewMode,
      ),
      null,
    );
    assert.equal(
      reader.forReview(
        draft,
        { ...reviewer, delegated: true },
        snapshotReviewMode,
      ),
      null,
    );
    assert.equal(
      reader.forReview(
        { ...draft, fields: { ...draft.fields, title: "Changed" } },
        reviewer,
        snapshotReviewMode,
      ),
      null,
    );
    const review = reader.forReview(draft, reviewer, snapshotReviewMode);
    assert.ok(review);
    const command = {
      status: "published",
      expectedRevision: draft.version,
      expectedStatus: draft.status,
      expectedUpdatedAt: draft.updatedAt,
    };
    const { service, writes } = repositoryFor(draft);
    await assert.rejects(
      service.transition(draft.id, command, review),
      /CONTENT_TRANSITION_INVALID/,
    );
    await assert.rejects(
      service.transition(
        draft.id,
        { ...command, reviewMode: snapshotReviewMode },
        { ...review, stepUp: "not-required" },
      ),
      /CONTENT_TRANSITION_INVALID/,
    );
    assert.deepEqual(writes, []);
    const published = await service.transition(
      draft.id,
      { ...command, reviewMode: snapshotReviewMode },
      review,
    );
    assert.equal(writes.length, 1);
    assert.equal(published.fields.osmGeoSourceProvenance, provenance);
    assert.equal(published.fields.osmGeoSourceFileSha256, f.binding.fileSha256);
    assert.equal(published.fields.osmGeoSourceRawSha256, f.binding.rawSha256);
    const receipt = JSON.parse(published.fields.osmGeoReceipt);
    assert.equal(receipt.sourceProvenance, provenance);
    assert.equal(
      receipt.verificationSha256,
      installed.binding.verificationSha256,
    );
    assert.equal(receipt.verificationEvidenceSha256, f.proofSha);
    const key = {
      documentId: draft.id,
      destinationId: draft.destinationId,
      locale: "pt-br",
      sourceReference: draft.sourceReference,
      revision: draft.version,
      publishedAt: published.publishedAt,
    };
    const box = { west: -0.01, east: 0.01, south: -0.01, north: 0.01 };
    assert.equal(reader.forMap(box)(key, published), null);
    const map = await openEditorialEvidence(
      directory,
      [{ ...installed.binding, publishedAt: published.publishedAt }],
      scope,
    );
    const point = map?.forMap(box)(key, published);
    assert.ok(point);
    assert.equal(point.latitude, draft.fields.osmLatitude);
    assert.equal(point.longitude, draft.fields.osmLongitude);
    for (const privateField of [
      "verifierSubject",
      "verifiedTitle",
      "verificationSha256",
      "verificationEvidenceSha256",
      "sourceReportedEditAt",
      "sourceReportedSnapshotAt",
    ])
      assert.equal(Object.hasOwn(point, privateField), false);
    assert.equal(
      map.forMap(box)({ ...key, destinationId: "foreign" }, published),
      null,
    );
    assert.equal(
      map.forMap(box)(key, {
        ...published,
        fields: {
          ...published.fields,
          osmGeoReceipt: JSON.stringify({
            ...receipt,
            verificationSha256: "0".repeat(64),
          }),
        },
      }),
      null,
    );
  });

  it("snapshot review denies invalid independent proof, tuple, visibility and quarantine bypass", async () => {
    const f = await snapshotReviewFixture();
    const { draft, verification } = f;
    const invalid = [
      { destinationId: "foreign" },
      { documentId: "other" },
      { locale: "en-US" },
      { sourceReference: "osm:node:1" },
      { revision: 2 },
      { osmVersion: 8 },
      { title: "Other title" },
      { category: "hotels" },
      { latitude: 0 },
      { sourceReportedEditAt: "2026-01-01T00:00:00Z" },
      { rawSha256: "0".repeat(64) },
      { facts: { ...verification.facts, location: false } },
      { independentEvidenceSha256: f.binding.rawSha256 },
      { independentEvidenceSha256: "0".repeat(64) },
      { independentReference: "" },
      {
        validUntil: new Date(
          Date.parse(verification.verifiedAt) + 90_000_000,
        ).toISOString(),
      },
    ];
    for (const delta of invalid) {
      const installed = await f.install(delta);
      assert.equal(await installed.read(), null);
    }
    const quarantined = await openEditorialEvidence(
      f.directory,
      [f.binding],
      f.scope,
    );
    assert.equal(
      quarantined.forReview(draft, reviewer, snapshotReviewMode),
      null,
    );
    const installed = await f.install();
    const reader = await installed.read();
    assert.ok(reader);
    const fields = { ...draft.fields };
    delete fields.osmGeoSourceProvenance;
    assert.equal(
      reader.forReview({ ...draft, fields }, reviewer, snapshotReviewMode),
      null,
    );
    const proofPath = join(f.directory, "verification-evidence-" + f.proofSha);
    await chmod(installed.path, 0o644);
    assert.equal(await installed.read(), null);
    await chmod(installed.path, 0o600);
    await writeFile(proofPath, "Changed proof");
    assert.equal(await installed.read(), null);
    await writeFile(proofPath, "SYNTHETIC independent evidence fixture only");
    await writeFile(installed.path, "{}");
    assert.equal(await installed.read(), null);
    await unlink(installed.path);
    await symlink(proofPath, installed.path);
    assert.equal(await installed.read(), null);
  });

  it("snapshot capture digests are immutable across review, publication and map", async () => {
    const f = await snapshotReviewFixture();
    const { draft, directory, scope } = f;
    const installed = await f.install();
    const reader = await installed.read();
    const review = reader.forReview(draft, reviewer, snapshotReviewMode);
    assert.ok(review);
    const command = {
      status: "published",
      expectedRevision: draft.version,
      expectedStatus: draft.status,
      expectedUpdatedAt: draft.updatedAt,
      reviewMode: snapshotReviewMode,
    };
    const first = repositoryFor(draft);
    const published = await first.service.transition(draft.id, command, review);

    // Different valid capture bytes, same OSM ID/version/title/category/point.
    const originalRaw = await readFile(
      join(directory, "overpass-" + f.binding.rawSha256 + ".json"),
    );
    const changed = JSON.parse(originalRaw.toString("utf8"));
    changed.generator = "Overpass API 0.7.62.5";
    const raw = Buffer.from(JSON.stringify(changed));
    const rawSha256 = hash(raw);
    assert.notEqual(rawSha256, f.binding.rawSha256);
    const envelopePath = join(directory, sample.node.id + ".json");
    const envelope = JSON.parse(await readFile(envelopePath, "utf8"));
    envelope.rawBytes = raw.length;
    envelope.rawSha256 = rawSha256;
    const envelopeBytes = JSON.stringify(envelope);
    const fileSha256 = hash(envelopeBytes);
    assert.notEqual(fileSha256, f.binding.fileSha256);
    await writeFile(join(directory, "overpass-" + rawSha256 + ".json"), raw, {
      mode: 0o600,
    });
    await writeFile(envelopePath, envelopeBytes);
    const swapped = { fileSha256, rawSha256 };
    const replacement = await f.install(swapped, swapped);
    const later = await replacement.read();
    assert.ok(later);
    assert.equal(later.forReview(draft, reviewer, snapshotReviewMode), null);
    const legacy = { ...draft.fields };
    delete legacy.osmGeoSourceFileSha256;
    delete legacy.osmGeoSourceRawSha256;
    assert.equal(
      later.forReview(
        { ...draft, fields: legacy },
        reviewer,
        snapshotReviewMode,
      ),
      null,
    );

    // A valid server review for different stored origin cannot replace this
    // draft at the service layer, even with identical point and CAS tuple.
    const rebound = {
      ...draft,
      fields: {
        ...draft.fields,
        osmGeoSourceFileSha256: fileSha256,
        osmGeoSourceRawSha256: rawSha256,
      },
    };
    const wrongReview = later.forReview(rebound, reviewer, snapshotReviewMode);
    assert.ok(wrongReview);
    const second = repositoryFor(draft);
    await assert.rejects(
      second.service.transition(draft.id, command, wrongReview),
      /CONTENT_TRANSITION_INVALID/,
    );
    const legacyRepo = repositoryFor({ ...draft, fields: legacy });
    await assert.rejects(
      legacyRepo.service.transition(draft.id, command, wrongReview),
      /CONTENT_TRANSITION_INVALID/,
    );
    await assert.rejects(
      second.service.revise(
        draft.id,
        {
          osmGeoSourceFileSha256: fileSha256,
          osmGeoSourceRawSha256: rawSha256,
        },
        {
          ...command,
          id: draft.id,
          destinationId: draft.destinationId,
          locale: draft.locale,
        },
      ),
      /CONTENT_INVALID_FIELDS/,
    );
    assert.deepEqual(second.writes, []);
    assert.deepEqual(legacyRepo.writes, []);

    const map = await openEditorialEvidence(
      directory,
      [{ ...replacement.binding, publishedAt: published.publishedAt }],
      scope,
    );
    const key = {
      documentId: draft.id,
      destinationId: draft.destinationId,
      locale: "pt-br",
      sourceReference: draft.sourceReference,
      revision: draft.version,
      publishedAt: published.publishedAt,
    };
    assert.equal(
      map.forMap({ west: -0.01, east: 0.01, south: -0.01, north: 0.01 })(
        key,
        published,
      ),
      null,
    );
  });
});
