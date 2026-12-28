import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { createPlatformOperations } from "./platform-operations.mjs";
import { createServerPaymentsPolicy } from "./payments-api.mjs";

function environment(values = {}) {
  return (key) => values[key] ?? "";
}

function responseCapture(initialHeaders = {}) {
  const headers = new Map(
    Object.entries(initialHeaders).map(([name, value]) => [
      name.toLowerCase(),
      String(value),
    ]),
  );
  return {
    setHeader(name, value) {
      headers.set(name.toLowerCase(), String(value));
    },
    getHeader(name) {
      return headers.get(name.toLowerCase());
    },
    header(name) {
      return headers.get(name.toLowerCase());
    },
  };
}

describe("Platform production operations", () => {
  it("transitions canonical readiness from startup to ready to shutdown", () => {
    const operations = createPlatformOperations({
      additionalReadinessChecks: () => [
        {
          name: "auth-security-state",
          status: "pass",
          critical: true,
          detail: "shared-durable",
        },
      ],
      sink: () => undefined,
    });

    expect(operations.healthSnapshot("corr_startup").readiness).toBe(
      "not_ready",
    );

    operations.setListening(true, "corr_started");
    const ready = operations.healthSnapshot("corr_ready");
    expect(ready.status).toBe("healthy");
    expect(ready.readiness).toBe("ready");
    expect(ready.checks).toContainEqual({
      name: "auth-security-state",
      status: "pass",
      critical: true,
      detail: "shared-durable",
    });

    expect(operations.beginShutdown("SIGTERM", "corr_shutdown")).toBe(true);
    expect(operations.beginShutdown("SIGTERM", "corr_duplicate")).toBe(false);
    const draining = operations.healthSnapshot("corr_draining");
    expect(draining.status).toBe("unhealthy");
    expect(draining.readiness).toBe("not_ready");
  });

  it("fails production readiness when immutable release identity is absent", () => {
    const processEvents = new EventEmitter();
    const operations = createPlatformOperations({
      getEnvironmentValue: environment({ NODE_ENV: "production" }),
      sink: () => undefined,
      processEvents,
    });
    operations.setListening(true, "corr_started");

    const snapshot = operations.healthSnapshot("corr_release_missing");
    expect(snapshot.readiness).toBe("not_ready");
    expect(snapshot.checks).toContainEqual({
      name: "release-identity",
      status: "fail",
      critical: true,
      detail: "MORRO_RELEASE_IDENTITY_REQUIRED_IN_PRODUCTION",
    });

    operations.setListening(false, "corr_stopped");
    expect(processEvents.listenerCount("uncaughtExceptionMonitor")).toBe(0);
  });

  it("observes fatal process failures without logging exception detail", () => {
    const records = [];
    const processEvents = new EventEmitter();
    const operations = createPlatformOperations({
      getEnvironmentValue: environment({
        NODE_ENV: "production",
        MORRO_RELEASE_SHA: "fatal-sha",
        MORRO_RELEASE_VERSION: "2.0.0",
        MORRO_DEPLOYMENT_ID: "fatal-deploy",
      }),
      sink: (record) => records.push(record),
      processEvents,
    });

    operations.setListening(true, "corr_started");
    expect(processEvents.listenerCount("uncaughtExceptionMonitor")).toBe(1);

    const failure = new TypeError("Bearer should-never-appear");
    failure.code = "RUNTIME_FAILURE";
    processEvents.emit(
      "uncaughtExceptionMonitor",
      failure,
      "unhandledRejection",
    );

    const fatal = records.find(
      (record) => record.observation.name === "platform.runtime.fatal_failure",
    );
    expect(fatal).toBeDefined();
    expect(fatal.observation.severity).toBe("critical");
    expect(fatal.observation.attributes).toMatchObject({
      releaseSha: "fatal-sha",
      deploymentId: "fatal-deploy",
      origin: "unhandledRejection",
      errorName: "TypeError",
      errorCode: "RUNTIME_FAILURE",
    });
    expect(JSON.stringify(fatal)).not.toContain("should-never-appear");

    operations.setListening(false, "corr_stopped");
    expect(processEvents.listenerCount("uncaughtExceptionMonitor")).toBe(0);
  });

  it("redacts sensitive observation attributes recursively before the sink", () => {
    const records = [];
    const operations = createPlatformOperations({
      sink: (record) => records.push(record),
    });

    operations.emit({
      kind: "audit",
      name: "security.redaction.test",
      attributes: {
        authorization: "Bearer super-secret",
        nested: {
          sessionId: "session-secret",
          safeCode: "ALLOWED_CODE",
        },
      },
    });

    expect(records[0].observation.attributes.authorization).toBe("[REDACTED]");
    expect(JSON.parse(records[0].observation.attributes.nested)).toMatchObject({
      sessionId: "[REDACTED]",
      safeCode: "ALLOWED_CODE",
    });
    expect(JSON.stringify(records[0])).not.toContain("super-secret");
    expect(JSON.stringify(records[0])).not.toContain("session-secret");
  });

  it("keeps degraded providers visible without making optional providers critical", () => {
    const records = [];
    const operations = createPlatformOperations({
      sink: (record) => records.push(record),
    });
    operations.setListening(true, "corr_started");
    records.length = 0;

    operations.providerDegraded(
      "weather-open-meteo",
      "upstream timeout",
      "corr_weather",
    );
    operations.providerDegraded(
      "weather-open-meteo",
      "upstream timeout",
      "corr_weather_duplicate",
    );

    const degraded = operations.healthSnapshot("corr_degraded");
    expect(degraded.status).toBe("degraded");
    expect(degraded.readiness).toBe("ready");
    expect(records).toHaveLength(1);
    expect(records[0].observation.name).toBe("platform.provider.degraded");
    expect(records[0].observation.attributes.reason).toBe("degraded");

    operations.providerRecovered("weather-open-meteo", "corr_recovered");
    operations.providerRecovered("weather-open-meteo", "corr_duplicate");
    expect(records).toHaveLength(2);
    expect(records[1].observation.name).toBe("platform.provider.recovered");
  });

  it("accepts only bounded correlation IDs and generates a safe fallback", () => {
    const operations = createPlatformOperations({ sink: () => undefined });

    expect(
      operations.correlationIdFromRequest({
        headers: { "x-correlation-id": "request_ABC-123.trace" },
      }),
    ).toBe("request_ABC-123.trace");

    const generated = operations.correlationIdFromRequest({
      headers: { "x-correlation-id": "invalid correlation id with spaces" },
    });
    expect(generated).toMatch(/^corr_[0-9a-f-]{36}$/u);
  });

  it("binds immutable release identity, production HSTS and hardened CSP controls", () => {
    const operations = createPlatformOperations({
      getEnvironmentValue: environment({
        NODE_ENV: "production",
        MORRO_RELEASE_SHA: "abc123",
        MORRO_RELEASE_VERSION: "2.0.0",
        MORRO_DEPLOYMENT_ID: "deploy-42",
        MORRO_RELEASE_IMAGE_RUN_ID: "424242",
      }),
      sink: () => undefined,
    });
    const response = responseCapture({
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'unsafe-inline'",
    });

    operations.bindResponse(response, "corr_release");

    expect(response.header("strict-transport-security")).toBe(
      "max-age=31536000",
    );
    expect(response.header("x-correlation-id")).toBe("corr_release");
    expect(response.header("x-release-sha")).toBe("abc123");
    expect(response.header("x-release-version")).toBe("2.0.0");
    expect(response.header("x-deployment-id")).toBe("deploy-42");
    expect(response.header("x-release-image-run-id")).toBe("424242");
    const csp = response.header("content-security-policy");
    const approvedHashes = csp.match(/'sha256-[^']+'/gu) ?? [];
    expect(approvedHashes).toHaveLength(4);
    expect(approvedHashes).toContain(
      "'sha256-m9MUQ/+BUddSCZ5DPZMI8S+y6QXRnFWyJY1IXWFwTX4='",
    );
    expect(csp).toContain("script-src-attr 'none'");
  });

  it("does not emit HSTS outside production", () => {
    const operations = createPlatformOperations({ sink: () => undefined });
    const response = responseCapture();

    operations.bindResponse(response, "corr_local");

    expect(response.header("strict-transport-security")).toBeUndefined();
  });

  it("emits explicit rollback identity when a rollback deployment starts", () => {
    const records = [];
    const operations = createPlatformOperations({
      getEnvironmentValue: environment({
        MORRO_RELEASE_SHA: "new-good-sha",
        MORRO_RELEASE_VERSION: "2.0.1",
        MORRO_DEPLOYMENT_ID: "rollback-deploy",
        MORRO_ROLLBACK_FROM_SHA: "bad-sha",
      }),
      sink: (record) => records.push(record),
    });

    operations.setListening(true, "corr_rollback");

    const rollback = records.find(
      (record) =>
        record.observation.name === "platform.release.rollback_activated",
    );
    expect(rollback).toBeDefined();
    expect(rollback.observation.attributes).toMatchObject({
      releaseSha: "new-good-sha",
      deploymentId: "rollback-deploy",
      fromReleaseSha: "bad-sha",
      toReleaseSha: "new-good-sha",
    });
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

it("reports an intentional payments shutdown and excludes provider browser resources only in that mode", () => {
  const keys = ["VITE_MAPBOX_STYLE", "VITE_MERCADO_PAGO_PUBLIC_KEY"];
  const rules = [
    "script-src 'self' https://api.mapbox.com https://sdk.mercadopago.com https://http2.mlstatic.com",
    "connect-src 'self' https://api.mercadopago.com https://*.mercadopago.com.br https://api.mercadolibre.com",
    "frame-src 'self' https://*.mercadopago.com",
  ];
  const policy = createServerPaymentsPolicy(off);
  const check = policy.readiness(false);
  expect(check).toEqual({
    name: "payments-runtime",
    status: "pass",
    critical: true,
    detail: "payments-feature-disabled",
  });
  expect(policy.browserKeys(keys)).toEqual(["VITE_MAPBOX_STYLE"]);
  expect(policy.browserPolicy(rules)).toEqual([
    "script-src 'self' https://api.mapbox.com",
    "connect-src 'self'",
    "frame-src 'self'",
  ]);
  const normal = createServerPaymentsPolicy({
    ...off,
    STAGING_PAYMENTS_ACCEPTANCE_ENABLED: undefined,
  });
  expect(normal.readiness(false)).toMatchObject({
    status: "fail",
    critical: true,
    detail: "PAYMENTS_RUNTIME_UNAVAILABLE",
  });
  expect(normal.readiness(true).detail).toBe("payments-runtime-ready");
  expect(normal.browserKeys(keys)).toEqual(keys);
  expect(normal.browserPolicy(rules)).toEqual(rules);
});
