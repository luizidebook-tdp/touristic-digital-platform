import { createJsonFileGovernanceStateStore } from "./provider-governance.mjs";
import { createServerPaymentsPolicy } from "./payments-api.mjs";
import { createReadStream } from "node:fs";
import { readFile, stat, lstat, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createAnalyticsApi } from "./analytics-api.mjs";
import { createAssistantApi } from "./assistant-api.mjs";
import { createAdminApi } from "./admin-api.mjs";
import { createAdminAuditRuntime } from "./admin-audit-runtime.mjs";
import { createAdminDomainAdapters } from "./admin-domain-adapters.mjs";
import { createBusinessPortalOperations } from "./portal-business-operations.mjs";
import {
  createPortalReadAuthority,
  createPlatformAdministrativeReadPolicy,
} from "./portal-read-authority.mjs";
import { createAffiliateAdminRuntime } from "./affiliate-admin-runtime.mjs";
import { createAffiliatesApi } from "./affiliates-api.mjs";
import { createAuthApi } from "./auth-api.mjs";
import { createBusinessApi } from "./business-api.mjs";
import { createContentAdminRuntime } from "./content-admin-runtime.mjs";
import { createCommerceApi } from "./commerce-api.mjs";
import { createCrmApi } from "./crm-api.mjs";
import { createDestinationAdminRuntime } from "./destination-admin-runtime.mjs";
import { createDatabaseEnvironmentResolver } from "./database-environment.mjs";
import {
  createSharedDestinationPolicy,
  PlaceOwnerUnavailable,
  projectPublicDestination,
  publicPlaceScopes,
  requirePlaceOwner,
  requiresDestinationOwner,
  resolvePublicDestination,
} from "./destination-public-projection.mjs";
import { createDestinationCommerceGate } from "./destination-commerce-gate.mjs";
import { parsePublicDestinationTemplates } from "./destination-public-templates.mjs";
import { resolvePublicDestinationPage } from "./destination-page-resolver.mjs";
import {
  publicDestinationApiHostGate,
  serveWalkingDirections,
  walkingPolicy,
  resolveTrustedPlaceDestinationScope,
} from "./destination-api-host-gate.mjs";
import {
  parsePublicDestinationHosts,
  resolvePublicDestinationRequest,
} from "./destination-request-resolver.mjs";
import { createPaymentsApi } from "./payments-runtime-api.mjs";
import { createNotificationsRuntime } from "./notifications-runtime.mjs";
import { createTicketingNotificationsBridge } from "./ticketing-notifications-bridge.mjs";
import { createPlatformOperations } from "./platform-operations.mjs";
import { createPlacePlatformRuntime } from "./place-platform-runtime.mjs";
import {
  fetchWeatherWithFallback,
  mapOpenMeteoWeatherPayload,
  mapVisualCrossingWeatherPayload,
} from "./weather-provider-mappers.mjs";
import { resolveStaticContentType } from "./static-content-type.mjs";
import { rewriteWorkspaceModuleSpecifiers } from "./workspace-browser-modules.mjs";

const repositoryRoot = resolve(
  fileURLToPath(new URL("../../../", import.meta.url)),
);
const morroPublicRoot = resolve(
  repositoryRoot,
  "apps/morro-digital-platform/public",
);
const morroDistRoot = resolve(
  repositoryRoot,
  "apps/morro-digital-platform/dist",
);
const morroRuntimeRoot = resolve(morroDistRoot, "runtime");
const morroAnalyticsRoot = resolve(morroDistRoot, "analytics");
const defaultDocument = resolve(morroPublicRoot, "index.html");
const envFile = resolve(repositoryRoot, ".env");
const host = process.env.HOST?.trim() || "127.0.0.1";
const port = Number(process.env.PORT || "4173");
const publicDestinationFallback = Object.freeze({
  id: "morro-de-sao-paulo",
  name: "Morro de São Paulo",
  countryCode: "BR",
  timezone: "America/Bahia",
  currency: "BRL",
  center: Object.freeze({ latitude: -13.3833, longitude: -38.9167 }),
  radiusMeters: 15000,
  modules: Object.freeze({
    marketplace: true,
    map: true,
    navigation: true,
    assistant: true,
    businessPortal: true,
    adminCrm: true,
    booking: false,
    payments: false,
    affiliates: false,
  }),
});
const morroLatitude = -13.3769;
const morroLongitude = -38.9146;
const weatherTimeoutMs = 8_000;
const weatherFreshTtlMs = 5 * 60 * 1000;
const weatherStaleTtlMs = 30 * 60 * 1000;
const mercadoPagoWebhookPath = "/api/payments/v1/webhooks/sandbox";
const runtimeEnvironmentKeys = Object.freeze([
  "VITE_MAPBOX_ACCESS_TOKEN",
  "VITE_MAPBOX_STYLE",
  "VITE_MAPBOX_CONTAINER_ID",
  "VITE_MAPBOX_INITIAL_ZOOM",
  "VITE_MERCADO_PAGO_PUBLIC_KEY",
]);

let weatherCache = null;
let weatherRequestInFlight = null;

const publicCrmDocuments = Object.freeze([
  {
    pattern: /^\/proposals\/view\/[A-Za-z0-9_-]{16,64}$/u,
    relativePath: "apps/admin-crm/public/proposal-public.html",
  },
  {
    pattern: /^\/contracts\/view\/[A-Za-z0-9_-]{16,64}$/u,
    relativePath: "apps/admin-crm/public/contract-public.html",
  },
]);

const publicStaticRoots = Object.freeze([
  morroPublicRoot,
  morroDistRoot,
  resolve(repositoryRoot, "apps/admin-crm/public"),
  resolve(repositoryRoot, "apps/control-center/public"),
  resolve(repositoryRoot, "dashboard"),
  resolve(repositoryRoot, "images"),
]);
const packagesRoot = resolve(repositoryRoot, "packages");

function parseDotEnv(content) {
  const values = {};
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

async function loadLocalEnvironment() {
  if (process.env.MORRO_DISPOSABLE_PROOF === "1") {
    const raw = process.env.BUSINESS_DATABASE_URL;
    let db;
    try {
      db = new URL(raw);
    } catch {
      throw new Error("DISPOSABLE_PROOF_SCOPE_REQUIRED");
    }
    if (
      process.env.NODE_ENV !== "test" ||
      db.protocol !== "mysql:" ||
      db.hostname !== "127.0.0.1" ||
      db.pathname !== "/itacare_disposable" ||
      db.search ||
      db.hash ||
      process.env.CONTENT_DATABASE_URL !== raw ||
      process.env.DESTINATIONS_DATABASE_URL !== raw
    )
      throw new Error("DISPOSABLE_PROOF_SCOPE_REQUIRED");
    if (
      Object.entries(process.env).some(
        ([key, value]) =>
          value &&
          /(?:MERCADO|PAYMENT|PROVIDER|SMTP|STRIPE|PRODUCTION)/u.test(key),
      )
    )
      throw new Error("DISPOSABLE_PROOF_PROVIDER_ENV_DENIED");
    try {
      await lstat(envFile);
    } catch (error) {
      if (error?.code === "ENOENT") return {};
      throw error;
    }
    throw new Error("DISPOSABLE_PROOF_DOTENV_DENIED");
  }
  try {
    return parseDotEnv(await readFile(envFile, "utf8"));
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return {};
    }
    throw error;
  }
}

const localEnvironment = await loadLocalEnvironment();
const { createWalkingAdapter } =
  await import("../../../tooling/geospatial/routing-ors-server.mjs");
const portalAuth = await import("@touristic/auth");
const getEnvironmentValue = createDatabaseEnvironmentResolver({
  processEnvironment: process.env,
  localEnvironment,
});

const destinationPublicHosts = parsePublicDestinationHosts(
  getEnvironmentValue("PUBLIC_DESTINATION_HOSTS_JSON"),
);
const destinationPublicTemplates = parsePublicDestinationTemplates(
  getEnvironmentValue("PUBLIC_DESTINATION_TEMPLATES_JSON"),
  publicDestinationFallback,
);
for (const ids of Object.values(destinationPublicHosts)) {
  for (const id of ids) {
    if (!Object.hasOwn(destinationPublicTemplates, id)) {
      throw new Error("DESTINATION_PUBLIC_HOST_TEMPLATE_NOT_CONFIGURED");
    }
  }
}

let platformOperations = null;
const paymentPolicy = createServerPaymentsPolicy(process.env);
let paymentsRuntimeReady = false;
let ticketingRuntimeReady = false;
let contentAdminRuntime = null;
let commerceApi = null;
let destinationRuntimeReady = false;
let placePlatformRuntime = null;
let notificationsRuntime = null;

function auditSecurityEvent(request, event) {
  const pathname = (() => {
    try {
      return new URL(request?.url || "/", `http://${host}:${port}`).pathname;
    } catch {
      return "/";
    }
  })();
  if (!platformOperations) return;
  platformOperations.emit({
    kind: "audit",
    name: "platform.security.audit",
    severity:
      event?.result === "denied" || event?.result === "unavailable"
        ? "warn"
        : "info",
    correlationId: request?.morroCorrelationId,
    attributes: {
      action: String(event?.action || "security.unknown"),
      result: String(event?.result || "unknown"),
      reason: event?.reason ? String(event.reason) : null,
      method: String(request?.method || "runtime"),
      pathname,
      businessId: event?.businessId ? String(event.businessId) : null,
    },
  });
}

const analyticsApi = createAnalyticsApi({ getEnvironmentValue });
const assistantApi = createAssistantApi({ getEnvironmentValue });
const adminAuditRuntime = createAdminAuditRuntime({ getEnvironmentValue });
const affiliateAdminRuntime = createAffiliateAdminRuntime({
  getEnvironmentValue,
});

const authApi = createAuthApi({
  getEnvironmentValue,
  audit: auditSecurityEvent,
});
const affiliatesApi = createAffiliatesApi({ authApi, getEnvironmentValue });

platformOperations = createPlatformOperations({
  getEnvironmentValue,
  additionalReadinessChecks: () => [
    { name: "auth-security-state", ...authApi.readinessCheck() },
    { name: "analytics-runtime", ...analyticsApi.readinessCheck() },
    {
      name: "notifications-runtime",
      ...(notificationsRuntime?.readinessCheck() ?? {
        status: "fail",
        critical: false,
        detail: "NOTIFICATIONS_RUNTIME_NOT_STARTED",
      }),
    },
    {
      name: "affiliates-commercial-runtime",
      ...affiliatesApi.readinessCheck(),
    },
    {
      name: "control-center-audit",
      ...adminAuditRuntime.readinessCheck(),
    },
    {
      name: "affiliate-admin",
      ...affiliateAdminRuntime.readinessCheck(),
    },
    {
      name: "destination-owner",
      status: destinationRuntimeReady ? "pass" : "fail",
      critical: false,
      detail: destinationRuntimeReady
        ? "destination-owner-ready"
        : "DESTINATION_OWNER_UNAVAILABLE",
    },
    paymentPolicy.readiness(paymentsRuntimeReady),
    { name: "assistant-provider", ...assistantApi.readinessCheck() },
    {
      name: "ticketing-runtime",
      status: ticketingRuntimeReady ? "pass" : "fail",
      critical: true,
      detail: ticketingRuntimeReady
        ? "ticketing-runtime-ready"
        : "TICKETING_RUNTIME_UNAVAILABLE",
    },
    {
      name: "commerce-runtime",
      ...(commerceApi?.readinessCheck() ?? {
        status: "fail",
        critical: false,
        detail: "COMMERCE_RUNTIME_NOT_STARTED",
      }),
    },
    {
      name: "content-admin-runtime",
      ...(contentAdminRuntime?.readinessCheck() ?? {
        status: "fail",
        critical: false,
        detail: "CONTENT_ADMIN_NOT_STARTED",
      }),
    },
    {
      name: "place-platform-runtime",
      ...(placePlatformRuntime?.readinessCheck() ?? {
        status: "fail",
        critical: false,
        detail: "PLACE_PLATFORM_NOT_STARTED",
      }),
    },
  ],
});
await authApi.start();
await affiliatesApi.start();
await analyticsApi.start();
notificationsRuntime = createNotificationsRuntime({
  getEnvironmentValue,
  platformOperations,
});
await notificationsRuntime.start();
await adminAuditRuntime.start();
await affiliateAdminRuntime.start();

const destinationOwnerRuntime = createDestinationAdminRuntime({
  DESTINATIONS_DATABASE_URL: getEnvironmentValue("DESTINATIONS_DATABASE_URL"),
  DESTINATIONS_DATABASE_POOL_SIZE: getEnvironmentValue(
    "DESTINATIONS_DATABASE_POOL_SIZE",
  ),
});
// Stop the source scheduler before closing its destination authority/pool.
const destinationRuntime = Object.freeze({
  ...destinationOwnerRuntime,
  get service() {
    return destinationOwnerRuntime.service;
  },
  async stop() {
    try {
      await osmOverlay?.stop();
    } finally {
      await destinationOwnerRuntime.stop();
    }
  },
});
await destinationRuntime.start();
const sharedDestinations = createSharedDestinationPolicy(
  getEnvironmentValue("PUBLIC_DESTINATION_SHARED_HOST"),
  destinationPublicHosts,
  destinationPublicTemplates,
  destinationRuntime,
);
destinationRuntimeReady = (await destinationRuntime.readiness()).ready;

// Source-reported discovery is never a commerce or verified editorial route.
// The runtime is off outside the exact staging web service; the owner enables
// source-map and sync separately by destination. No visitor can start a fetch.
async function resolveOsmScope(id) {
  if (
    destinationRuntime.state !== "configured" ||
    !destinationRuntime.service ||
    typeof id !== "string"
  )
    return null;
  const template =
    destinationPublicTemplates[id] ?? (await sharedDestinations.lookup(id));
  if (template?.id !== id) return null;
  const result = await destinationRuntime.service.read(id);
  const doc = result?.data;
  if (
    result?.status !== "found" ||
    doc?.id !== id ||
    doc.status !== "active" ||
    !Number.isSafeInteger(doc.version) ||
    doc.featureFlags?.osmSourceMap !== true
  )
    return null;
  const owner = projectPublicDestination(doc, template);
  if (owner?.id !== id || owner.modules.map !== true) return null;
  return {
    id,
    center: owner.center,
    radiusMeters: owner.radiusMeters,
    map: true,
    sync: doc.featureFlags?.osmSourceSync === true,
    authorityVersion: String(doc.version),
  };
}
const osmSource =
  process.env.RENDER === "true" &&
  process.env.RENDER_SERVICE_ID === "srv-da4hb6c9v7es7386ttt0"
    ? await import("../../../tooling/render/osm-source-overlay-runtime.mjs")
    : null;
const osmSourceStage = osmSource?.isOsmSourceStaging(
  process.env,
  process.argv[1],
);
if (osmSourceStage)
  await osmSource.proveOsmStorageIsolation([
    repositoryRoot,
    getEnvironmentValue("MEDIA_STORAGE_BASE_PATH"),
  ]);
const osmOverlay = osmSourceStage
  ? osmSource.createOsmSourceOverlayRuntime({
      resolveScope: resolveOsmScope,
      async listScopes() {
        const docs = await destinationRuntime.service?.list();
        if (!Array.isArray(docs)) return [];
        const ids = docs
          .filter(
            (doc) =>
              doc.status === "active" &&
              doc.featureFlags?.osmSourceMap === true &&
              doc.featureFlags?.osmSourceSync === true,
          )
          .map((doc) => doc.id);
        if (ids.length > 16) return [];
        return (await Promise.all(ids.map(resolveOsmScope))).filter(Boolean);
      },
      providerAllowed: process.env.OSM_SOURCE_NETWORK_ENABLED === "1",
      onResult(event) {
        platformOperations.emit({
          kind: "log",
          name: "osm.source.sync",
          severity: event.result === "success" ? "info" : "warn",
          correlationId: platformOperations.correlationIdFromRequest({
            headers: {},
          }),
          attributes: event,
        });
      },
    })
  : null;

const crmApi = createCrmApi({ authApi, getEnvironmentValue });
await crmApi.start();

const businessApi = createBusinessApi({
  authApi,
  getPlacePlatformRuntime: () => placePlatformRuntime,
  getEnvironmentValue,
});

// The V1 consumer routes are only admitted on the legacy default host.
const paymentDestination = getEnvironmentValue("PAYMENTS_DESTINATION_ID");
const allowCommerce = paymentPolicy.commerceGate(
  createDestinationCommerceGate(
    destinationRuntime,
    destinationPublicTemplates,
    paymentDestination === publicDestinationFallback.id
      ? paymentDestination
      : null,
  ),
);
const paymentsApi = paymentPolicy.createApi(createPaymentsApi, {
  authApi,
  getEnvironmentValue,
  allowCommerce,
  async reservationPayable(kind, id, context) {
    if (kind === "ticketing")
      return ticketingApi.reservationPayable(id, context);
    if (kind === "restaurant")
      return commerceApi?.reservationPayable(id, context) ?? false;
    return false;
  },
});
paymentsRuntimeReady = await paymentsApi.start();

const ticketingNotificationsBridge = createTicketingNotificationsBridge({
  notificationsRuntime,
  destinationService: destinationRuntime.service,
});
const { createTicketingApi } = await import("./ticketing-api.mjs");
const ticketingApi = createTicketingApi({
  allowCommerce,
  authApi,
  getPlacePlatformRuntime: () => placePlatformRuntime,
  getDestinationService: () => destinationRuntime.service,
  getEnvironmentValue,
  notificationBridge: ticketingNotificationsBridge,
});
ticketingRuntimeReady = await ticketingApi.start();

commerceApi = createCommerceApi({
  authApi,
  getEnvironmentValue,
  allowCommerce,
});
await commerceApi.start();

// Only the admin preflight may consider the fixed private leaf prospective.
const provisionEnabled = process.env.CONTENT_OSM_PROVISION_ENABLED === "1";
const mediaBase = () =>
  String(getEnvironmentValue("MEDIA_STORAGE_BASE_PATH") ?? "").trim();

if (
  provisionEnabled &&
  process.env.RENDER_SERVICE_ID === "srv-da4hb6c9v7es7386ttt0" &&
  process.env.RENDER === "true" &&
  process.env.IS_PULL_REQUEST === "false" &&
  process.env.RENDER_EXTERNAL_HOSTNAME ===
    "morro-digital-v2-staging.onrender.com"
) {
  const { osmStoragePreflight } =
    await import("../../../tooling/render/mysql-content-osm-identity.mjs");
  console.info(
    JSON.stringify(await osmStoragePreflight(repositoryRoot, mediaBase())),
  );
}

async function resolveEditorialSource(key, operator, prospective = false) {
  try {
    const config = JSON.parse(process.env.CONTENT_OSM_PRIVATE_JSON ?? "null");
    if (
      config?.policy !== "authorized-bindings-v1" ||
      config.directory?.startsWith("/") !== true
    )
      return null;
    const { directory } = config;
    const pending = prospective && operator !== undefined && provisionEnabled;
    if (!pending) {
      if ((await realpath(directory)) !== directory || directory === "/")
        return null;
      const media = mediaBase();
      const roots = [repositoryRoot, await realpath(repositoryRoot), "/media"];
      if (media) roots.push(resolve(media), await realpath(resolve(media)));
      for (const root of roots) {
        if (
          isWithinStaticRoot(directory, root) ||
          isWithinStaticRoot(root, directory)
        )
          return null;
      }
    }
    const id = key.destinationId;
    const prepare = config.prepare;
    if (operator !== undefined) {
      if (
        !operator?.reviewerSubject ||
        prepare?.operatorSubject !== operator.reviewerSubject ||
        prepare.expectedRevision !== 1 ||
        prepare.expectedStatus !== "draft" ||
        !prepare.target?.database ||
        !prepare.target.serverUuid ||
        !prepare.binding ||
        ![
          "documentId",
          "destinationId",
          "locale",
          "sourceReference",
          "osmVersion",
        ].every(
          (field) =>
            Object.hasOwn(key, field) && prepare.binding[field] === key[field],
        )
      )
        return null;
    }
    const template =
      destinationPublicTemplates[id] ?? (await sharedDestinations.lookup(id));
    if (template?.id !== id) return null;
    if (operator !== undefined) {
      const destination = await resolvePublicDestination(
        destinationRuntime,
        template,
        { requireOwner: true },
      );
      if (destination?.id !== id || destination.modules.map !== true)
        return null;
      const plan = {
        directory,
        target: prepare.target,
        binding: prepare.binding,
        scope: { source: "destination-owner", destination },
      };
      if (pending) {
        const { checkOsmProvision } =
          await import("../../../tooling/render/mysql-content-osm-identity.mjs");
        if (!(await checkOsmProvision(plan, repositoryRoot, mediaBase())))
          return null;
      }
      return plan;
    }
    if (Object.hasOwn(key, "locale")) {
      const bindings = config.published.filter(
        (b) =>
          b.destinationId === id &&
          b.locale.toLowerCase().replaceAll("_", "-") === key.locale,
      );
      if (!bindings.length || bindings.some((b) => !b.publishedAt)) return null;
      return { directory, bindings };
    }
    const bindings = config.review.filter(
      (b) =>
        b.destinationId === id &&
        b.documentId === key.documentId &&
        b.revision === key.revision,
    );
    if (bindings.length !== 1 || Object.hasOwn(bindings[0], "publishedAt"))
      return null;
    const destination = await resolvePublicDestination(
      destinationRuntime,
      template,
      {
        requireOwner: true,
      },
    );
    if (destination?.modules.map !== true) return null;
    return {
      directory,
      bindings,
      scope: { source: "destination-owner", destination },
    };
  } catch {
    return null;
  }
}

contentAdminRuntime = createContentAdminRuntime({
  getEnvironmentValue,
  resolveEditorialSource,
  resolveOsmDraftPlan: resolveEditorialSource,
  provisionOsmVerification: provisionEnabled
    ? async (plan, doc, reviewer) => {
        const { provisionOsmVerification } =
          await import("../../../tooling/render/mysql-content-osm-identity.mjs");
        const { isWithinV1SearchRegion } =
          await import("../../../packages/search/dist/index.js");
        return provisionOsmVerification(
          plan,
          doc,
          reviewer,
          repositoryRoot,
          mediaBase(),
          isWithinV1SearchRegion,
        );
      }
    : undefined,
});
await contentAdminRuntime.start();

placePlatformRuntime = createPlacePlatformRuntime({
  authApi,
  getEnvironmentValue,
  platformOperations,
  actionFactsProvider: ticketingApi,
  osmLinkReader: contentAdminRuntime.osmLinkReader,
  async resolveScopedDestination(id) {
    const template =
      destinationPublicTemplates[id] ?? (await sharedDestinations.lookup(id));
    if (template?.id !== id) throw new PlaceOwnerUnavailable();
    const owner = await resolvePublicDestination(destinationRuntime, template, {
      requireOwner: true,
    });
    return requirePlaceOwner(id, owner);
  },
});
await placePlatformRuntime.start();

// Reuse the Admin API global read policy; entity bindings stay owner-checked.
const portalReadAuthority = createPortalReadAuthority({
  ...createPlatformAdministrativeReadPolicy(portalAuth),
  authApi,
  auth: portalAuth,
  destinationRuntime,
  placePlatformRuntime,
  affiliateAdminRuntime,
});

const adminApi = createAdminApi({
  authApi,
  platformOperations,
  getEnvironmentValue,
  auditStore: adminAuditRuntime,
  resolveOsmDraftPlan: (key, operator) =>
    resolveEditorialSource(key, operator, true),
  provisionOsmDraft: provisionEnabled
    ? async (plan) => {
        const { provisionOsmDraft } =
          await import("../../../tooling/render/mysql-content-osm-identity.mjs");
        const { isWithinV1SearchRegion } =
          await import("../../../packages/search/dist/index.js");
        return provisionOsmDraft(
          plan,
          repositoryRoot,
          mediaBase(),
          isWithinV1SearchRegion,
        );
      }
    : undefined,
  domainAdapters: createAdminDomainAdapters({
    authApi,
    businessApi,
    crmApi,
    ticketingApi,
    paymentsApi,
    affiliateAdminRuntime,
    contentRuntime: contentAdminRuntime,
    sharedDestinations,
    destinationRuntime,
    placePlatformRuntime,
    portalReadAuthority,
    businessPortalOperations: createBusinessPortalOperations({
      authApi,
      auth: portalAuth,
      ticketingApi,
      authorizeCmsPlaceRead: portalReadAuthority.authorizeCmsPlaceRead,
    }),
  }),
});

function createRuntimeEnvironment() {
  return Object.freeze({
    ...Object.fromEntries(
      paymentPolicy
        .browserKeys(runtimeEnvironmentKeys)
        .map((key) => [key, getEnvironmentValue(key)]),
    ),
    VITE_PLACE_PLATFORM_AVAILABLE:
      placePlatformRuntime?.readinessCheck().status === "pass"
        ? "true"
        : "false",
  });
}

function isWithinStaticRoot(candidate, root) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

function isPublicStaticPath(candidate) {
  if (publicStaticRoots.some((root) => isWithinStaticRoot(candidate, root))) {
    return true;
  }

  const packagesPrefix = `${packagesRoot}${sep}`;
  if (!candidate.startsWith(packagesPrefix)) return false;
  const packageSegments = candidate.slice(packagesPrefix.length).split(sep);
  return Boolean(packageSegments[0] && packageSegments[1] === "dist");
}

function resolveRequestPath(pathname) {
  if (pathname === "/") return defaultDocument;

  const publicDocument = publicCrmDocuments.find(({ pattern }) =>
    pattern.test(pathname),
  );
  if (publicDocument) {
    return resolve(repositoryRoot, publicDocument.relativePath);
  }

  const decoded = decodeURIComponent(pathname);
  if (decoded.startsWith("/runtime/")) {
    const runtimePath = resolve(
      morroRuntimeRoot,
      decoded.slice("/runtime/".length),
    );
    if (!isWithinStaticRoot(runtimePath, morroRuntimeRoot)) {
      throw new Error("Requested runtime path is outside the runtime root.");
    }
    return runtimePath;
  }

  if (decoded.startsWith("/analytics/")) {
    const analyticsPath = resolve(
      morroAnalyticsRoot,
      decoded.slice("/analytics/".length),
    );
    if (!isWithinStaticRoot(analyticsPath, morroAnalyticsRoot)) {
      throw new Error(
        "Requested analytics path is outside the analytics root.",
      );
    }
    return analyticsPath;
  }

  const rootMountedPath =
    decoded.startsWith("/apps/") ||
    decoded.startsWith("/dashboard/") ||
    decoded.startsWith("/images/") ||
    decoded.startsWith("/packages/")
      ? null
      : resolve(morroPublicRoot, `.${decoded}`);
  if (rootMountedPath && isWithinStaticRoot(rootMountedPath, morroPublicRoot)) {
    return rootMountedPath;
  }

  const requestedPath = resolve(repositoryRoot, `.${decoded}`);
  const repositoryPrefix = `${repositoryRoot}${sep}`;

  if (!requestedPath.startsWith(repositoryPrefix)) {
    throw new Error("Requested path is outside the repository root.");
  }
  if (!isPublicStaticPath(requestedPath)) {
    throw new Error("Requested path is not a public static asset.");
  }

  return requestedPath;
}

function applySecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(self)",
  );
  response.setHeader(
    "Content-Security-Policy",
    paymentPolicy
      .browserPolicy([
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' https://unpkg.com https://api.mapbox.com https://sdk.mercadopago.com https://http2.mlstatic.com",
        "style-src 'self' 'unsafe-inline' https://unpkg.com https://api.mapbox.com https://cdnjs.cloudflare.com https://fonts.googleapis.com",
        "img-src 'self' data: blob: https://tile.openstreetmap.org https://unpkg.com https://api.mapbox.com https://*.tiles.mapbox.com",
        "connect-src 'self' https://api.mapbox.com https://*.tiles.mapbox.com https://api.mercadopago.com https://*.mercadopago.com https://*.mercadopago.com.br https://http2.mlstatic.com https://api.mercadolibre.com",
        "frame-src 'self' https://*.mercadopago.com https://*.mercadopago.com.br",
        "worker-src 'self' blob:",
        "font-src 'self' data: https://api.mapbox.com https://cdnjs.cloudflare.com https://fonts.gstatic.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ])
      .join("; "),
  );
}

function serveRuntimeConfig(response) {
  const serialized = JSON.stringify(createRuntimeEnvironment()).replaceAll(
    "<",
    "\\u003c",
  );
  response.statusCode = 200;
  response.setHeader("Content-Type", "text/javascript; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(
    `globalThis.__MORRO_RUNTIME_ENV__ = Object.freeze(${serialized});\n`,
  );
}

async function legacyMorroAvailable(host) {
  const page = resolvePublicDestinationPage({
    host,
    pathname: "/",
    allowedHosts: destinationPublicHosts,
  });
  if (page.status !== 200 || page.pageKind !== "legacy-morro") return false;
  const template = destinationPublicTemplates[page.destinationId];
  return Boolean(
    template &&
    (await resolvePublicDestination(destinationRuntime, template, {
      requireOwner: requiresDestinationOwner(
        destinationRuntime,
        destinationPublicHosts,
      ),
    })),
  );
}

// This existing server identity check binds the exact staging host, service,
// process entry and non-preview runtime. OSM feature flags grant no routing.
const walkingAdapter = createWalkingAdapter({
  staging: osmSourceStage === true,
  env: process.env,
  createStore: createJsonFileGovernanceStateStore,
});
async function readWalkingOwner(template) {
  if (destinationRuntime.state !== "configured") return null;
  const result = await destinationRuntime.service.read(template.id);
  if (result?.status !== "found") return null;
  const owner = projectPublicDestination(result.data, template);
  return owner ? { ...owner, version: result.data.version } : null;
}

async function publicWalkingRevision(template, destination) {
  try {
    if (
      destination === template ||
      !walkingPolicy(walkingAdapter, destination.id)
    )
      return {};
    const owner = await readWalkingOwner(template);
    if (
      owner?.modules.map &&
      owner.modules.navigation &&
      Number.isSafeInteger(owner.version) &&
      owner.version > 0 &&
      owner.center.longitude === destination.center.longitude &&
      owner.center.latitude === destination.center.latitude &&
      owner.radiusMeters === destination.radiusMeters
    )
      return { routingRevision: owner.version };
  } catch {
    /* A routing outage cannot hide the map. */
  }
  return {};
}

async function servePublicDestination(request, response, requestUrl, route) {
  const scope = resolvePublicDestinationRequest({
    host: request.headers.host,
    pathname: requestUrl.pathname,
    allowedHosts: route.hosts,
  });
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  if (scope.status !== 200) {
    response.statusCode = scope.status;
    response.end(JSON.stringify({ error: scope.error }));
    return;
  }
  const trustedTemplate = route.templates[scope.destinationId];
  if (!trustedTemplate) {
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "DESTINATION_TEMPLATE_UNAVAILABLE" }));
    return;
  }
  const destination = await resolvePublicDestination(
    destinationRuntime,
    trustedTemplate,
    {
      requireOwner:
        !scope.legacyMorroFallbackAllowed ||
        requiresDestinationOwner(destinationRuntime, route.hosts),
    },
  );
  if (!destination) {
    response.statusCode = 503;
    response.end(JSON.stringify({ error: "DESTINATION_OWNER_UNAVAILABLE" }));
    return;
  }
  response.statusCode = 200;
  response.end(
    JSON.stringify({
      destination: {
        ...destination,
        ...(await publicWalkingRevision(trustedTemplate, destination)),
      },
      source:
        destination === trustedTemplate
          ? "static-fallback"
          : "destination-owner",
    }),
  );
}

function serveLiveness(response) {
  response.statusCode = 200;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(
    JSON.stringify({
      status: "live",
      service: platformOperations.service,
      release: platformOperations.release,
      checkedAt: new Date().toISOString(),
    }),
  );
}

async function serveReadiness(response, correlationId) {
  await affiliatesApi.refreshReadiness();
  const snapshot = platformOperations.healthSnapshot(correlationId);
  response.statusCode = snapshot.readiness === "ready" ? 200 : 503;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(snapshot));
}

async function fetchVisualCrossingWeather(apiKey) {
  const location = `${morroLatitude},${morroLongitude}`;
  const url = new URL(
    `https://weather.visualcrossing.com/VisualCrossingWebServices/rest/services/timeline/${location}`,
  );
  url.searchParams.set("unitGroup", "metric");
  url.searchParams.set("include", "current,days");
  url.searchParams.set("key", apiKey);
  url.searchParams.set("contentType", "json");

  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(weatherTimeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Visual Crossing returned HTTP ${response.status}.`);
  }

  return mapVisualCrossingWeatherPayload(await response.json());
}

async function fetchOpenMeteoWeather() {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(morroLatitude));
  url.searchParams.set("longitude", String(morroLongitude));
  url.searchParams.set(
    "current",
    "temperature_2m,relative_humidity_2m,weather_code,is_day,wind_speed_10m",
  );
  url.searchParams.set("hourly", "relative_humidity_2m");
  url.searchParams.set(
    "daily",
    "temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,wind_speed_10m_max",
  );
  url.searchParams.set("forecast_days", "7");
  url.searchParams.set("timezone", "America/Bahia");

  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(weatherTimeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Open-Meteo returned HTTP ${response.status}.`);
  }

  return mapOpenMeteoWeatherPayload(await response.json());
}

function safeProviderError(error) {
  return error instanceof Error ? error.message : String(error || "unknown");
}

async function fetchWeatherFromProviders(correlationId) {
  const visualCrossingKey = getEnvironmentValue(
    "VISUAL_CROSSING_API_KEY",
  ).trim();

  return fetchWeatherWithFallback({
    visualCrossingKey,
    fetchVisualCrossing: fetchVisualCrossingWeather,
    fetchOpenMeteo: fetchOpenMeteoWeather,
    onRecovered(provider) {
      platformOperations.providerRecovered(provider, correlationId);
    },
    onDegraded(provider, error) {
      platformOperations.providerDegraded(
        provider,
        safeProviderError(error),
        correlationId,
      );
    },
  });
}

function cacheAgeMs(now = Date.now()) {
  return weatherCache ? now - weatherCache.fetchedAt : Number.POSITIVE_INFINITY;
}

async function refreshWeatherCache(correlationId) {
  if (weatherRequestInFlight) return weatherRequestInFlight;

  weatherRequestInFlight = fetchWeatherFromProviders(correlationId)
    .then((weather) => {
      weatherCache = { weather, fetchedAt: Date.now() };
      return weather;
    })
    .finally(() => {
      weatherRequestInFlight = null;
    });

  return weatherRequestInFlight;
}

async function getMorroWeather(correlationId) {
  const age = cacheAgeMs();
  if (weatherCache && age <= weatherFreshTtlMs) {
    return { weather: weatherCache.weather, cacheState: "fresh" };
  }

  try {
    const weather = await refreshWeatherCache(correlationId);
    platformOperations.providerRecovered("weather-runtime", correlationId);
    return { weather, cacheState: "refreshed" };
  } catch (error) {
    const staleAge = cacheAgeMs();
    if (weatherCache && staleAge <= weatherStaleTtlMs) {
      platformOperations.providerDegraded(
        "weather-runtime",
        "serving-stale-cache",
        correlationId,
      );
      return { weather: weatherCache.weather, cacheState: "stale" };
    }
    platformOperations.providerDegraded(
      "weather-runtime",
      safeProviderError(error),
      correlationId,
    );
    throw error;
  }
}

async function serveWeather(response, correlationId) {
  try {
    const { weather, cacheState } = await getMorroWeather(correlationId);
    response.statusCode = 200;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("X-Weather-Cache", cacheState);
    response.setHeader(
      "Cache-Control",
      "public, max-age=300, stale-while-revalidate=300",
    );
    response.end(JSON.stringify(weather));
  } catch {
    response.statusCode = 503;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.end(JSON.stringify({ error: "weather_unavailable" }));
  }
}

function serviceDraining(response) {
  response.statusCode = 503;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Retry-After", "5");
  response.end(JSON.stringify({ error: "SERVICE_DRAINING" }));
}

const server = createServer(async (request, response) => {
  applySecurityHeaders(response);
  const correlationId = platformOperations.correlationIdFromRequest(request);
  request.morroCorrelationId = correlationId;
  platformOperations.bindResponse(response, correlationId);

  try {
    const requestUrl = new URL(request.url || "/", `http://${host}:${port}`);
    if (requestUrl.pathname === "/healthz") {
      serveLiveness(response);
      return;
    }
    if (requestUrl.pathname === "/readyz") {
      await serveReadiness(response, correlationId);
      return;
    }
    if (!platformOperations.isAcceptingTraffic()) {
      serviceDraining(response);
      return;
    }
    if (
      /^(?:\/d\/[^/]+)?\/api\/routing\/directions\/?$/u.test(
        requestUrl.pathname,
      )
    ) {
      await serveWalkingDirections(request, response, {
        adapter: walkingAdapter,
        readOwner: readWalkingOwner,
        // Reuse only the trusted public context lookup for shared hosts.
        resolveRoute: (rawHost, pathname) =>
          sharedDestinations.route(
            rawHost,
            new URL(pathname, requestUrl.origin),
            "GET",
          ),
      });
      return;
    }
    const route = await sharedDestinations.route(
      request.headers.host,
      requestUrl,
      request.method,
    );
    if (!route) {
      response.statusCode = 404;
      response.setHeader("Cache-Control", "no-store");
      response.end(
        JSON.stringify({ error: "DESTINATION_CAPABILITY_NOT_RELEASED" }),
      );
      return;
    }
    // Serve a governed document only after the destination owner is verified.
    let governedDocument = false;
    let mapMeta = "";
    const destinationUiRoute =
      requestUrl.pathname === "/" ||
      /^\/d\/[^/]+\/?$/u.test(requestUrl.pathname);
    if (destinationUiRoute) {
      const page = resolvePublicDestinationPage({
        host: request.headers.host,
        pathname: requestUrl.pathname,
        allowedHosts: route.hosts,
      });
      if (page.status !== 200) {
        response.statusCode = 404;
        response.setHeader("Cache-Control", "no-store");
        response.end(JSON.stringify({ error: "DESTINATION_UI_NOT_RELEASED" }));
        return;
      }
      if (page.pageKind === "governed-destination") {
        const template = route.templates[page.destinationId];
        const destination = template
          ? await resolvePublicDestination(destinationRuntime, template, {
              requireOwner: true,
            })
          : null;
        const SERVER_BOUND_UI_ABSENT =
          !destination || destination.id !== page.destinationId;
        if (SERVER_BOUND_UI_ABSENT) {
          response.statusCode = 404;
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.end(
            JSON.stringify({ error: "DESTINATION_UI_NOT_RELEASED" }),
          );
          return;
        }
        governedDocument = true;
        if (
          /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(page.destinationId) &&
          destination.modules.map === true
        ) {
          const token = getEnvironmentValue("VITE_MAPBOX_ACCESS_TOKEN")?.trim();
          if (token && /^pk\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(token))
            mapMeta = `<meta name="destination-map" data-destination="${page.destinationId}" content="${token}">`;
        }
      }
    }
    if (
      requestUrl.pathname === "/api/runtime/destination" ||
      /^\/d\/[^/]+\/api\/runtime\/destination\/?$/u.test(requestUrl.pathname)
    ) {
      await servePublicDestination(request, response, requestUrl, route);
      return;
    }
    let trustedPlace;
    if (
      requestUrl.pathname.startsWith("/api/places/v1/") ||
      /^\/d\/[^/]+\/api\/places\/v1\//u.test(requestUrl.pathname)
    ) {
      trustedPlace = resolveTrustedPlaceDestinationScope({
        host: request.headers.host,
        pathname: requestUrl.pathname,
        allowedHosts: route.hosts,
      });
      if (trustedPlace.status === 200)
        requestUrl.pathname = trustedPlace.pathname;
    }
    const hostDenied = publicDestinationApiHostGate({
      host: request.headers.host,
      pathname: requestUrl.pathname,
      query: requestUrl.searchParams,
      allowedHosts: route.hosts,
      trustedDestinationScope: trustedPlace?.scope,
    });
    if (
      hostDenied ||
      (trustedPlace?.status !== undefined && trustedPlace.status !== 200) ||
      (!governedDocument && requestUrl.pathname.startsWith("/d/"))
    ) {
      response.statusCode = 404;
      response.setHeader("Cache-Control", "no-store");
      response.end(
        JSON.stringify({ error: "DESTINATION_CAPABILITY_NOT_RELEASED" }),
      );
      return;
    }
    if (governedDocument) {
      const html = await readFile(
        resolve(morroPublicRoot, "destination.html"),
        "utf8",
      );
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.end(
        request.method === "HEAD"
          ? undefined
          : html.replace("</head>", `${mapMeta}</head>`),
      );
      return;
    }
    if (requestUrl.pathname === "/runtime-config.js") {
      if (!(await legacyMorroAvailable(request.headers.host))) {
        response.statusCode = 404;
        response.setHeader("Cache-Control", "no-store");
        response.end(JSON.stringify({ error: "DESTINATION_UI_NOT_RELEASED" }));
        return;
      }
      serveRuntimeConfig(response);
      return;
    }
    if (requestUrl.pathname === "/api/weather") {
      await serveWeather(response, correlationId);
      return;
    }
    if (analyticsApi.matches(requestUrl.pathname)) {
      await analyticsApi.handle(request, response, requestUrl);
      return;
    }
    if (authApi.matches(requestUrl.pathname)) {
      await authApi.handle(request, response, requestUrl.pathname);
      return;
    }
    if (affiliatesApi.matches(requestUrl.pathname)) {
      await affiliatesApi.handle(request, response, requestUrl);
      return;
    }
    if (requestUrl.pathname.startsWith("/media/")) {
      const handled = await placePlatformRuntime.handleMedia(
        request,
        response,
        requestUrl,
      );
      if (handled) return;
    }
    if (requestUrl.pathname.startsWith("/api/places/v1/")) {
      if (
        requestUrl.pathname === "/api/places/v1/map" &&
        requestUrl.searchParams.has("projection")
      ) {
        if (
          requestUrl.searchParams.get("projection") === "osm-source" &&
          osmOverlay
        ) {
          await osmOverlay.handle(
            request,
            response,
            requestUrl,
            trustedPlace?.scope?.destinationId,
          );
          return;
        }
        await contentAdminRuntime.editorialMap(
          request,
          response,
          requestUrl,
          trustedPlace?.scope,
          destinationRuntime,
          route.templates[trustedPlace?.scope?.destinationId],
        );
        return;
      }
      const handled = await placePlatformRuntime.handlePublic(
        request,
        response,
        requestUrl,
        ...publicPlaceScopes(
          trustedPlace ? trustedPlace.scope : undefined,
          destinationRuntime,
          route.hosts,
          publicDestinationFallback,
        ),
      );
      if (handled) return;
    }
    if (adminApi.matches(requestUrl.pathname)) {
      await adminApi.handle(request, response, requestUrl);
      return;
    }
    if (crmApi.matches(requestUrl.pathname)) {
      await crmApi.handle(request, response, requestUrl);
      return;
    }
    if (businessApi.matches(requestUrl.pathname)) {
      await businessApi.handle(request, response, requestUrl.pathname);
      return;
    }
    if (paymentPolicy.blocksReservation(request.method, requestUrl.pathname)) {
      response.statusCode = 503;
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify({ error: "PAYMENTS_FEATURE_DISABLED" }));
      return;
    }
    if (paymentsApi.matches(requestUrl.pathname)) {
      if (requestUrl.pathname === mercadoPagoWebhookPath) {
        request.headers["x-morro-provider-data-id"] =
          requestUrl.searchParams.get("data.id") ?? "";
      }
      await paymentsApi.handle(request, response, requestUrl);
      return;
    }
    if (
      requestUrl.pathname.startsWith("/api/ticketing") &&
      ticketingApi.matches(requestUrl.pathname)
    ) {
      await ticketingApi.handle(request, response, requestUrl);
      return;
    }
    if (commerceApi?.matches(requestUrl.pathname)) {
      await commerceApi.handle(request, response, requestUrl);
      return;
    }
    if (assistantApi.matches(requestUrl.pathname)) {
      await assistantApi.handle(request, response);
      return;
    }
    if (requestUrl.pathname.startsWith("/api/")) {
      response.statusCode = 404;
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify({ error: "NOT_FOUND" }));
      return;
    }

    const filePath = resolveRequestPath(requestUrl.pathname);
    if (
      filePath === resolve(morroPublicRoot, "destination.html") ||
      (filePath === defaultDocument &&
        !(await legacyMorroAvailable(request.headers.host)))
    ) {
      response.statusCode = 404;
      response.setHeader("Cache-Control", "no-store");
      response.end(
        JSON.stringify({ error: "DESTINATION_CAPABILITY_NOT_RELEASED" }),
      );
      return;
    }
    const fileStat = await stat(filePath);

    if (!fileStat.isFile()) {
      throw new Error("Requested resource is not a file.");
    }

    response.statusCode = 200;
    response.setHeader(
      "Content-Type",
      await resolveStaticContentType(filePath),
    );
    if (requestUrl.pathname === "/service-worker.js") {
      response.setHeader("Cache-Control", "no-cache");
    }
    if (extname(filePath) === ".js") {
      const source = await readFile(filePath, "utf8");
      response.end(rewriteWorkspaceModuleSpecifiers(source));
      return;
    }
    createReadStream(filePath).pipe(response);
  } catch (error) {
    if (error instanceof PlaceOwnerUnavailable) {
      response.statusCode = 404;
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify({ error: "PLACE_NOT_FOUND" }));
      return;
    }
    if (String(request.url || "").startsWith("/api/")) {
      platformOperations.emit({
        kind: "alert",
        name: "platform.http.unhandled_failure",
        severity: "error",
        correlationId,
        attributes: {
          method: String(request.method || "GET"),
          pathname: String(request.url || "/").split("?", 1)[0],
          reason: safeProviderError(error),
        },
      });
      response.statusCode = 500;
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify({ error: "INTERNAL_SERVER_ERROR" }));
      return;
    }
    response.statusCode = 404;
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end("Recurso não encontrado.");
  }
});

const openSockets = new Set();
server.on("connection", (socket) => {
  openSockets.add(socket);
  socket.once("close", () => openSockets.delete(socket));
});

let shuttingDown = false;

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function closeServerWithin(timeoutMs, correlationId) {
  return new Promise((resolveClose, rejectClose) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      platformOperations.emit({
        kind: "alert",
        name: "platform.shutdown.drain_timeout",
        severity: "critical",
        correlationId,
        attributes: { timeoutMs, openConnections: openSockets.size },
      });
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      } else {
        for (const socket of openSockets) socket.destroy();
      }
      rejectClose(new Error("PLATFORM_SHUTDOWN_DRAIN_TIMEOUT"));
    }, timeoutMs);

    server.close((error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) rejectClose(error);
      else resolveClose();
    });
  });
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  const correlationId = platformOperations.correlationIdFromRequest({
    headers: {},
  });
  platformOperations.beginShutdown(signal, correlationId);

  if (platformOperations.shutdownReadinessDelayMs > 0) {
    await delay(platformOperations.shutdownReadinessDelayMs);
  }

  platformOperations.emit({
    kind: "log",
    name: "platform.shutdown.drain_started",
    severity: "info",
    correlationId,
    attributes: { openConnections: openSockets.size },
  });

  let exitCode = 0;
  try {
    await closeServerWithin(
      platformOperations.shutdownDrainTimeoutMs,
      correlationId,
    );
  } catch (error) {
    exitCode = 1;
    platformOperations.emit({
      kind: "alert",
      name: "platform.shutdown.drain_failed",
      severity: "error",
      correlationId,
      attributes: { reason: safeProviderError(error) },
    });
  }

  const stops = await Promise.allSettled([
    analyticsApi.stop(),
    notificationsRuntime ? notificationsRuntime.stop() : Promise.resolve(),
    adminApi.stop(),
    adminAuditRuntime.stop(),
    authApi.stop(),
    crmApi.stop(),
    paymentsApi.stop(),
    affiliatesApi.stop(),
    affiliateAdminRuntime.stop(),
    ticketingApi.stop(),
    commerceApi ? commerceApi.stop() : Promise.resolve(),
    contentAdminRuntime ? contentAdminRuntime.stop() : Promise.resolve(),
    placePlatformRuntime ? placePlatformRuntime.stop() : Promise.resolve(),
    destinationRuntime.stop(),
  ]);
  paymentsRuntimeReady = false;
  ticketingRuntimeReady = false;
  const failedStops = stops.filter((result) => result.status === "rejected");
  if (failedStops.length > 0) {
    exitCode = 1;
    platformOperations.emit({
      kind: "alert",
      name: "platform.shutdown.runtime_stop_failed",
      severity: "error",
      correlationId,
      attributes: { failedRuntimes: failedStops.length },
    });
  }

  platformOperations.emit({
    kind: "log",
    name: "platform.shutdown.completed",
    severity: exitCode === 0 ? "info" : "error",
    correlationId,
    attributes: { exitCode },
  });
  platformOperations.setListening(false, correlationId);
  process.exitCode = exitCode;
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

server.listen(port, host, () => {
  const correlationId = platformOperations.correlationIdFromRequest({
    headers: {},
  });
  platformOperations.setListening(true, correlationId);
  osmOverlay?.start();
  console.log(
    `Morro Digital disponível em http://${host}:${server.address().port}`,
  );
});
