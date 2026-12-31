import {
  normalizePublicDestinationHost,
  resolvePublicDestinationRequest,
} from "./destination-request-resolver.mjs";

/**
 * Limit a destination-only hostname to APIs that can prove the requested
 * destination identity. The Morro legacy/default host retains V1 routes.
 * This is not an authorization replacement for tenant/private APIs.
 */
export function publicDestinationApiHostGate({
  host,
  pathname,
  query,
  allowedHosts,
  legacyDestinationId = "morro-de-sao-paulo",
  trustedDestinationScope,
}) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return Object.freeze({ status: 404, error: "DESTINATION_PATH_INVALID" });
  }
  if (
    decodedPath === "/destination.html" ||
    decodedPath === "/apps/morro-digital-platform/public/destination.html"
  ) {
    return Object.freeze({
      status: 404,
      error: "DESTINATION_CAPABILITY_NOT_RELEASED",
    });
  }
  const configured = Object.keys(allowedHosts ?? {}).length > 0;
  if (!configured) return null;
  const key = normalizePublicDestinationHost(host);
  if (!key || !allowedHosts[key]) {
    return Object.freeze({
      status: 404,
      error: "DESTINATION_HOST_NOT_ALLOWED",
    });
  }
  const allowed = allowedHosts[key];
  const isNonLegacyDefault = allowed[0] !== legacyDestinationId;

  // The same host boundary must apply before the server's media and static
  // handlers, not just before its /api/* handlers. Never enable unsafe-eval
  // or route these requests to the legacy Morro document on Itacare hosts.
  if (
    isNonLegacyDefault &&
    (decodedPath.startsWith("/media/") ||
      decodedPath.startsWith("/proposals/view/") ||
      decodedPath.startsWith("/contracts/view/") ||
      decodedPath
        .split("/")
        .some((segment) => segment.toLowerCase().endsWith(".html")))
  ) {
    return Object.freeze({
      status: 404,
      error: "DESTINATION_CAPABILITY_NOT_RELEASED",
    });
  }
  if (!pathname.startsWith("/api/")) return null;
  if (pathname === "/api/places/v1/map") {
    const id = query?.get("destinationId");
    if (!id || !allowed.includes(id)) {
      return Object.freeze({
        status: 404,
        error: "DESTINATION_PLACE_SCOPE_DENIED",
      });
    }
    return null;
  }
  if (
    /^\/api\/places\/v1\/[a-z0-9][a-z0-9_-]*$/u.test(pathname) &&
    trustedDestinationScope &&
    Object.hasOwn(trustedDestinationScope, "destinationId") &&
    allowed.includes(trustedDestinationScope.destinationId)
  )
    return null;
  if (isNonLegacyDefault && pathname !== "/api/runtime/destination") {
    return Object.freeze({
      status: 404,
      error: "DESTINATION_CAPABILITY_NOT_RELEASED",
    });
  }
  return null;
}

/** Derive scope from admitted host/prefix only, never browser query or forwarded headers. */
export function resolveTrustedPlaceDestinationScope({
  host,
  pathname,
  allowedHosts,
}) {
  const prefix =
    /^\/d\/([a-z0-9]+(?:-[a-z0-9]+)*)(\/api\/places\/v1\/.*)$/u.exec(pathname);
  if (pathname.startsWith("/d/") && !prefix)
    return Object.freeze({ status: 404 });
  const scope = resolvePublicDestinationRequest({
    host,
    pathname: prefix
      ? `/d/${prefix[1]}/api/runtime/destination`
      : "/api/runtime/destination",
    allowedHosts,
  });
  if (scope.status !== 200) return Object.freeze({ status: 404 });
  const effectivePath = prefix?.[2] ?? pathname;
  if (!effectivePath.startsWith("/api/places/v1/"))
    return Object.freeze({ status: 404 });
  return Object.freeze({
    status: 200,
    pathname: effectivePath,
    ...(Object.keys(allowedHosts ?? {}).length
      ? { scope: Object.freeze({ destinationId: scope.destinationId }) }
      : {}),
  });
}

// A public map key is never routing authority. Admission is an atomic,
// shared debit by the server adapter, including retries and recalculations.
export function walkingPolicy(adapter, id) {
  const policy = adapter?.policyFor?.(id);
  if (
    policy?.destinationId !== id ||
    policy?.provider !== "openrouteservice" ||
    policy.approved !== true ||
    ![policy.perMinute, policy.perDay, policy.maxMeters].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    ) ||
    typeof adapter.request !== "function"
  )
    return null;
  return policy;
}

function meters([x, y], [lon, lat]) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((y - lat) * rad) / 2) ** 2 +
    Math.cos(y * rad) *
      Math.cos(lat * rad) *
      Math.sin(((x - lon) * rad) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function coordinate(p) {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(Number.isFinite) &&
    Math.abs(p[0]) <= 180 &&
    Math.abs(p[1]) <= 90
  );
}

// Accept a single, snapped walking route only. Never forward provider
// metadata, request echoes, headers or error bodies to a public caller.
function walkingResult(raw, [start, end], maxMeters) {
  const feature = raw?.features?.[0];
  const line = feature?.geometry?.coordinates;
  const { summary, segments } = feature?.properties ?? {};
  const steps = segments?.[0]?.steps;
  if (
    raw?.type !== "FeatureCollection" ||
    !Array.isArray(raw.features) ||
    raw.features.length !== 1 ||
    feature?.geometry?.type !== "LineString" ||
    !Array.isArray(line) ||
    line.length < 2 ||
    line.length > 8192 ||
    !line.every(coordinate) ||
    meters(start, line[0]) > 100 ||
    meters(end, line.at(-1)) > 100 ||
    !Number.isFinite(summary?.distance) ||
    summary.distance <= 0 ||
    summary.distance > maxMeters ||
    !Number.isFinite(summary.duration) ||
    summary.duration <= 0 ||
    !Array.isArray(segments) ||
    segments.length !== 1 ||
    !Array.isArray(steps) ||
    !steps.length ||
    steps.length > 512
  )
    return null;
  let distance = 0;
  for (let i = 1; i < line.length; i++)
    distance += meters(line[i - 1], line[i]);
  if (!distance || distance > maxMeters) return null;
  const normalized = [];
  let last = 0;
  for (const { distance, duration, instruction, type, way_points } of steps) {
    if (
      !Number.isFinite(distance) ||
      distance < 0 ||
      !Number.isFinite(duration) ||
      duration < 0 ||
      typeof instruction !== "string" ||
      !instruction.trim() ||
      instruction.length > 512 ||
      !Number.isSafeInteger(type) ||
      !Array.isArray(way_points) ||
      way_points.length !== 2 ||
      !way_points.every(Number.isSafeInteger) ||
      way_points[0] !== last ||
      way_points[1] < last ||
      way_points[1] >= line.length
    )
      return null;
    last = way_points[1];
    normalized.push({ distance, duration, instruction, type, way_points });
  }
  if (last !== line.length - 1) return null;
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "LineString", coordinates: line },
        properties: {
          summary: { distance: summary.distance, duration: summary.duration },
          segments: [{ steps: normalized }],
        },
      },
    ],
  };
}

export async function serveWalkingDirections(
  request,
  response,
  { resolveRoute, readOwner, adapter },
) {
  const send = (status, body = { error: "ROUTING_UNAVAILABLE" }) => {
    if (response.destroyed) return;
    response.statusCode = status;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "private, no-store");
    response.end(JSON.stringify(body));
  };
  const cancelled = new AbortController();
  const abort = () => cancelled.abort();
  response.once("close", abort);
  try {
    const match =
      /^(\/d\/[a-z0-9]+(?:-[a-z0-9]+)*)?\/api\/routing\/directions$/u.exec(
        request.url,
      );
    const { host, origin } = request.headers;
    if (
      !match ||
      request.method !== "POST" ||
      request.headers["x-routing-consent"] !== "walking-gps-v1" ||
      !normalizePublicDestinationHost(host) ||
      origin !== "https://" + host ||
      (request.headers["sec-fetch-site"] ?? "same-origin") !== "same-origin"
    )
      return send(403);
    if (
      request.headers["content-type"] !== "application/json" ||
      request.headers["content-encoding"]
    )
      return send(415);
    const size = Number(request.headers["content-length"]);
    if (!Number.isSafeInteger(size) || size < 1 || size > 1024)
      return send(413);
    if (!adapter) return send(503);
    const pathname = (match[1] ?? "") + "/api/runtime/destination";
    const route = await resolveRoute(host, pathname);
    if (
      !route ||
      !Object.hasOwn(route.hosts, normalizePublicDestinationHost(host))
    )
      return send(403);
    const scope = resolvePublicDestinationRequest({
      host,
      pathname,
      allowedHosts: route.hosts,
    });
    const id = scope.destinationId;
    if (
      scope.status !== 200 ||
      request.headers["x-destination-id"] !== id ||
      !Object.hasOwn(route.templates, id)
    )
      return send(403);
    const policy = walkingPolicy(adapter, id);
    if (!policy) return send(503);
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > size) return send(413);
      chunks.push(chunk);
    }
    if (bytes !== size) return send(400);
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return send(400);
    }
    const { coordinates, language, profile, instructions } = body ?? {};
    if (
      !Array.isArray(coordinates) ||
      coordinates.length !== 2 ||
      !coordinates.every(coordinate) ||
      Object.keys(body).length !== 4 ||
      profile !== "foot-walking" ||
      instructions !== true ||
      !["pt", "en", "es", "he"].includes(language)
    )
      return send(400);
    const current = async () => {
      const owner = await readOwner(route.templates[id]);
      return owner?.id === id &&
        owner.modules.map === true &&
        owner.modules.navigation === true &&
        Number.isSafeInteger(owner.version) &&
        owner.version > 0 &&
        String(owner.version) === request.headers["x-routing-revision"]
        ? owner
        : null;
    };
    const owner = await current();
    if (!owner) return send(403);
    const { latitude, longitude } = owner.center;
    const distance = meters(...coordinates);
    if (
      !coordinate([longitude, latitude]) ||
      !Number.isFinite(owner.radiusMeters) ||
      !coordinates.every(
        (p) => meters(p, [longitude, latitude]) <= owner.radiusMeters,
      ) ||
      !distance ||
      distance > policy.maxMeters
    )
      return send(422);
    const signal = AbortSignal.any([
      cancelled.signal,
      AbortSignal.timeout(10000),
    ]);
    signal.throwIfAborted();
    const raw = await adapter.request(
      { coordinates, language, profile, instructions },
      { signal, policy },
    );
    if (raw === null) return send(429);
    const result = walkingResult(raw, coordinates, policy.maxMeters);
    if (!result) return send(502);
    if (!(await current()) || !walkingPolicy(adapter, id)) return send(403);
    signal.throwIfAborted();
    return send(200, result);
  } catch {
    return send(503);
  } finally {
    response.off("close", abort);
  }
}
