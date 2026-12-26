import { normalizePublicDestinationHost } from "./destination-request-resolver.mjs";
import { parsePublicDestinationTemplates } from "./destination-public-templates.mjs";

const sharedGrant = Symbol("destination-publication");

const PUBLIC_MODULE_KEYS = Object.freeze([
  "marketplace",
  "map",
  "navigation",
  "assistant",
  "businessPortal",
  "adminCrm",
  "booking",
  "payments",
  "affiliates",
]);

function booleanRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

export function validDestinationLatitude(latitude) {
  return Number.isFinite(latitude) && latitude >= -89 && latitude <= 89;
}

export function effectiveDestinationModules(document) {
  const flags = booleanRecord(document.featureFlags);
  const enabled = new Set(
    Array.isArray(document.modules) ? document.modules : [],
  );
  for (const key of PUBLIC_MODULE_KEYS) {
    if (flags[key] === true) enabled.add(key);
    if (flags[key] === false) enabled.delete(key);
  }
  return enabled;
}

/** Destination identity must match the trusted, same-destination public template. */
export function projectPublicDestination(document, fallback) {
  if (!document || document.status !== "active" || document.id !== fallback?.id)
    return null;
  const grant = fallback[sharedGrant];
  if (grant || document.center?.publication) {
    const binding = document.center?.publication?.binding;
    if (
      !grant ||
      !binding ||
      grant.host !== binding.host ||
      !Array.isArray(document.modules) ||
      !document.modules.includes("map") ||
      document.featureFlags?.map === false ||
      document.id !== binding.destinationId ||
      document.version !== binding.version ||
      grant.version !== document.version ||
      document.center.publication.countryCode !== fallback.countryCode ||
      document.center.publication.radiusMeters !== fallback.radiusMeters
    )
      return null;
  }
  const enabled = effectiveDestinationModules(document);
  const modules = Object.fromEntries(
    PUBLIC_MODULE_KEYS.map((key) => [key, enabled.has(key)]),
  );
  const latitude = Number(document.center?.lat);
  const longitude = Number(document.center?.lng);
  if (
    !validDestinationLatitude(latitude) ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  )
    return null;
  return Object.freeze({
    id: fallback.id,
    name: String(document.branding?.name || fallback.name),
    countryCode: fallback.countryCode,
    timezone: String(document.timezone || fallback.timezone),
    currency: String(document.currency || fallback.currency),
    center: Object.freeze({ latitude, longitude }),
    radiusMeters: fallback.radiusMeters,
    modules: Object.freeze(modules),
  });
}

// A configured runtime bootstraps Morro. Losing the row is not legacy mode.
export function requiresDestinationOwner(runtime, hosts) {
  return !(
    runtime?.state === "unavailable" &&
    runtime.reason === "DESTINATIONS_DATABASE_URL_REQUIRED" &&
    runtime.service === null &&
    Object.keys(hosts).length === 0
  );
}

export class PlaceOwnerUnavailable extends Error {}

// An omitted scope is valid only for the unconfigured legacy site.
export function publicPlaceScopes(scope, runtime, hosts, fallback) {
  if (scope) return [scope];
  if (!requiresDestinationOwner(runtime, hosts)) return [];
  if (Object.keys(hosts).length) throw new PlaceOwnerUnavailable();
  return [{ destinationId: fallback.id }];
}

export function requirePlaceOwner(id, owner) {
  if (!owner || owner.id !== id) throw new PlaceOwnerUnavailable();
  return owner;
}

/**
 * An owner outage may fall back to Morro only, preserving the current V1.
 * An unproven new destination must never silently render another destination.
 */
export async function resolvePublicDestination(
  destinationRuntime,
  fallback,
  { requireOwner = false } = {},
) {
  const fallbackResult =
    fallback?.id === "morro-de-sao-paulo" && !requireOwner ? fallback : null;
  try {
    if (
      destinationRuntime?.state !== "configured" ||
      !destinationRuntime.service
    )
      return fallbackResult;
    const result = await destinationRuntime.service.read(fallback.id);
    const document = result?.destination ?? result?.data ?? result;
    // A deliberate suspension must never become the static Morro site.
    if (document?.status === "suspended" && document.id === fallback.id)
      return null;
    return projectPublicDestination(document, fallback) ?? fallbackResult;
  } catch {
    return fallbackResult;
  }
}

// The host is an operator setting. A per-request allowlist never changes the startup defaults.
export function createSharedDestinationPolicy(host, hosts, templates, runtime) {
  if (
    host &&
    (normalizePublicDestinationHost(host) !== host ||
      !Object.hasOwn(hosts, host) ||
      hosts[host][0] !== "morro-de-sao-paulo" ||
      !/^[a-z0-9.-]{1,253}$/u.test(host))
  )
    throw new Error("DESTINATION_SHARED_HOST_INVALID");
  const isStatic = (id) => Object.hasOwn(templates, id);
  async function lookup(id) {
    if (
      !host ||
      !id ||
      id.length > 120 ||
      isStatic(id) ||
      runtime?.state !== "configured"
    )
      return null;
    try {
      const result = await runtime.service.read(id);
      const doc = result?.data,
        publication = doc?.center?.publication;
      if (
        result?.status !== "found" ||
        doc?.id !== id ||
        doc.status !== "active" ||
        !Number.isSafeInteger(doc.version) ||
        doc.version < 2 ||
        publication?.binding?.host !== host ||
        publication.binding.destinationId !== id ||
        publication.binding.version !== doc.version ||
        !Array.isArray(doc.modules) ||
        !doc.modules.includes("map") ||
        !doc.featureFlags ||
        typeof doc.featureFlags !== "object" ||
        Array.isArray(doc.featureFlags) ||
        Object.values(doc.featureFlags).some((v) => typeof v !== "boolean") ||
        !validDestinationLatitude(doc.center.lat) ||
        !Number.isFinite(doc.center.lng)
      )
        return null;
      // Reuse operator-template validation. The grant stays internal on re-reads.
      const template = parsePublicDestinationTemplates(undefined, {
        id,
        name: doc.branding.name,
        countryCode: publication.countryCode,
        timezone: doc.timezone,
        currency: doc.currency,
        radiusMeters: publication.radiusMeters,
        center: { latitude: doc.center.lat, longitude: doc.center.lng },
        modules: {},
      })[id];
      const bound = Object.freeze({
        ...template,
        [sharedGrant]: Object.freeze({ host, version: doc.version }),
      });
      return projectPublicDestination(doc, bound)?.modules.map === true
        ? bound
        : null;
    } catch {
      return null;
    }
  }
  async function route(rawHost, url, method) {
    const match =
      /^\/d\/([a-z0-9]+(?:-[a-z0-9]+)*)(\/?|\/api\/runtime\/destination\/?|\/api\/places\/v1\/[a-z0-9][a-z0-9_-]*)$/u.exec(
        url.pathname,
      );
    if (!match) return { hosts, templates };
    const [, id, path] = match;
    const ids = url.searchParams.getAll("destinationId");
    if (
      (ids.length && (ids.length !== 1 || ids[0] !== id)) ||
      (path === "/api/places/v1/map" && ids.length !== 1)
    )
      return null;
    if (isStatic(id)) return { hosts, templates };
    if (
      !host ||
      normalizePublicDestinationHost(rawHost) !== host ||
      !["GET", "HEAD"].includes(method)
    )
      return null;
    const template = await lookup(id);
    if (!template) return null;
    return {
      hosts: { ...hosts, [host]: Object.freeze([...hosts[host], id]) },
      templates: { ...templates, [id]: template },
    };
  }
  return Object.freeze({ host: host || null, isStatic, lookup, route });
}
