import assert from "node:assert/strict";
const { describe, it } =
  process.env.VITEST === "true"
    ? await import("vitest")
    : await import("node:test");
import {
  normalizePublicDestinationHost,
  parsePublicDestinationHosts,
  resolvePublicDestinationRequest,
} from "./destination-request-resolver.mjs";

import {
  createSharedDestinationPolicy,
  PlaceOwnerUnavailable,
  publicPlaceScopes,
  requirePlaceOwner,
  requiresDestinationOwner,
  resolvePublicDestination,
} from "./destination-public-projection.mjs";

const MORRO = "morro-de-sao-paulo";
const ITACARE = "itacare";
const allowedHosts = parsePublicDestinationHosts(
  JSON.stringify({
    "staging.example.test": [MORRO, ITACARE],
    "itacare.example.test": [ITACARE],
    "morro.example.test": [MORRO],
    localhost: [MORRO, ITACARE],
  }),
);

function resolve(host, pathname, config = allowedHosts) {
  return resolvePublicDestinationRequest({
    host,
    pathname,
    allowedHosts: config,
  });
}

describe("destination public context resolution", () => {
  it("preserves Morro at a configured default root endpoint", () => {
    assert.deepEqual(
      resolve("staging.example.test:10000", "/api/runtime/destination"),
      {
        status: 200,
        destinationId: MORRO,
        legacyMorroFallbackAllowed: true,
      },
    );
  });
  it("uses Itacare only when explicitly permitted by host and route", () => {
    assert.deepEqual(
      resolve("staging.example.test", "/d/itacare/api/runtime/destination"),
      {
        status: 200,
        destinationId: ITACARE,
        legacyMorroFallbackAllowed: false,
      },
    );
  });
  it("uses an Itacare-only host without a browser-authored destination identity", () => {
    assert.deepEqual(
      resolve("itacare.example.test", "/api/runtime/destination"),
      {
        status: 200,
        destinationId: ITACARE,
        legacyMorroFallbackAllowed: false,
      },
    );
  });
  it("rejects Morro on a hostname restricted to Itacare", () => {
    assert.equal(
      resolve(
        "itacare.example.test",
        "/d/morro-de-sao-paulo/api/runtime/destination",
      ).status,
      404,
    );
  });
  it("rejects Itacare from Morro-only hostname", () => {
    assert.equal(
      resolve("morro.example.test", "/d/itacare/api/runtime/destination")
        .status,
      404,
    );
  });
  it("rejects unconfigured hosts when operating in allowlist mode", () => {
    assert.equal(
      resolve("unexpected.example.test", "/api/runtime/destination").status,
      404,
    );
  });
  it("never treats forwarded headers or query strings as destination authorization", () => {
    assert.equal(
      resolve(
        "staging.example.test",
        "/api/runtime/destination?destination=itacare",
      ).status,
      404,
    );
    assert.equal(
      resolve("evil.example.test", "/d/itacare/api/runtime/destination").status,
      404,
    );
  });
  it("preserves the legacy Morro root only without a configured host map", () => {
    assert.equal(
      resolve("localhost", "/api/runtime/destination", {}).destinationId,
      MORRO,
    );
    assert.equal(
      resolve("localhost", "/d/itacare/api/runtime/destination", {}).status,
      404,
    );
  });
  it("rejects unknown routes and mixed-case / invalid slugs", () => {
    assert.equal(
      resolve("localhost", "/d/Itacare/api/runtime/destination").status,
      404,
    );
    assert.equal(
      resolve("localhost", "/d/../../../etc/passwd/api/runtime/destination")
        .status,
      404,
    );
    assert.equal(
      resolve("localhost", "/d/itacare/api/runtime/destination/other").status,
      404,
    );
    assert.equal(resolve("localhost", "/d/itacare/elsewhere").status, 404);
  });
  it("normalizes valid host port safely", () => {
    assert.equal(
      normalizePublicDestinationHost("LOCALHOST:10000"),
      "localhost",
    );
    assert.equal(
      normalizePublicDestinationHost("itacare.example.test"),
      "itacare.example.test",
    );
    assert.equal(
      normalizePublicDestinationHost("evil.example.test@itacare.example.test"),
      null,
    );
    assert.equal(
      normalizePublicDestinationHost("itacare.example.test/path"),
      null,
    );
    assert.equal(normalizePublicDestinationHost(""), null);
    assert.equal(normalizePublicDestinationHost(null), null);
  });
  it("rejects unsafe host rules at configuration read time", () => {
    for (const raw of [
      "{bad",
      "[]",
      "{}",
      JSON.stringify({ "evil/path": [ITACARE] }),
      JSON.stringify({ "example.test": ["ITACARE"] }),
      JSON.stringify({ "example.test": [ITACARE, ITACARE] }),
      JSON.stringify({ "example.test": [] }),
      JSON.stringify({ "EXAMPLE.test": [ITACARE] }),
    ]) {
      assert.throws(() => parsePublicDestinationHosts(raw));
    }
  });
  it("accepts an IPv4 development host with a port", () => {
    const config = parsePublicDestinationHosts(
      '{"127.0.0.1":["morro-de-sao-paulo","itacare"]}',
    );
    assert.equal(
      resolve("127.0.0.1:4173", "/d/itacare/api/runtime/destination", config)
        .destinationId,
      ITACARE,
    );
  });
});

describe("owner suspension at the public runtime boundary", () => {
  const root = "/api/runtime/destination";
  async function read(path, load, hosts = allowedHosts) {
    const scope = resolve("localhost", path, hosts);
    if (scope.status !== 200) return null;
    const runtime = { state: "configured", service: { read: load } };
    return resolvePublicDestination(
      runtime,
      { id: scope.destinationId },
      {
        requireOwner:
          !scope.legacyMorroFallbackAllowed ||
          requiresDestinationOwner(runtime, hosts),
      },
    );
  }
  for (const path of [root, "/d/" + MORRO + root, "/d/" + ITACARE + root]) {
    it("does not serve an explicitly suspended owner at " + path, async () => {
      const suspended = async (id) => ({
        status: "found",
        data: { id, status: "suspended" },
      });
      assert.equal(await read(path, suspended), null);
      if (path === root) assert.equal(await read(path, suspended, {}), null);
    });
  }
  it("denies an unknown destination before lookup", async () => {
    let reads = 0;
    assert.equal(await read("/d/unknown" + root, () => ++reads), null);
    assert.equal(reads, 0);
  });
  it("requires the bootstrapped owner even without a host list", async () => {
    for (const load of [
      async () => ({ status: "not_found" }),
      async () => {
        throw new Error("offline");
      },
    ]) {
      assert.equal(await read(root, load, {}), null);
      assert.equal(await read("/d/" + ITACARE + root, load), null);
    }
  });
  it("allows only unconfigured legacy Morro without a host list", () => {
    const absent = {
      state: "unavailable",
      reason: "DESTINATIONS_DATABASE_URL_REQUIRED",
      service: null,
    };
    assert.equal(requiresDestinationOwner(absent, {}), false);
    assert.equal(requiresDestinationOwner(absent, allowedHosts), true);
    assert.equal(requiresDestinationOwner({ state: "unavailable" }, {}), true);
  });
});

it("blocks Places after suspension of a previously active owner", async () => {
  for (const id of [MORRO, ITACARE]) {
    const template = { id };
    let status = "active";
    const runtime = {
      state: "configured",
      service: {
        read: async () => ({
          data: { id, status, center: { lat: 0, lng: 0 } },
        }),
      },
    };
    const read = () =>
      resolvePublicDestination(runtime, template, { requireOwner: true });
    assert.equal(requirePlaceOwner(id, await read()).id, id);
    status = "suspended";
    const owner = await read();
    assert.throws(() => requirePlaceOwner(id, owner), PlaceOwnerUnavailable);
  }
  const fallback = { id: MORRO };
  const legacy = {
    state: "unavailable",
    reason: "DESTINATIONS_DATABASE_URL_REQUIRED",
    service: null,
  };
  assert.deepEqual(publicPlaceScopes(null, legacy, {}, fallback), []);
  assert.deepEqual(
    publicPlaceScopes(null, { state: "configured" }, {}, fallback),
    [{ destinationId: MORRO }],
  );
});

it("gates one shared destination per request without widening host or template defaults", async () => {
  const host = "shared.example",
    id = "ilheus";
  const hosts = parsePublicDestinationHosts(
    JSON.stringify({
      [host]: [MORRO, ITACARE],
      "dedicated.example": [ITACARE],
    }),
  );
  const templates = { [MORRO]: { id: MORRO }, [ITACARE]: { id: ITACARE } };
  const binding = { host, destinationId: id, version: 2 };
  const publication = { countryCode: "BR", radiusMeters: 18000, binding };
  const doc = {
    id,
    status: "active",
    version: 2,
    modules: ["map"],
    featureFlags: { map: true },
    branding: { name: "Ilhéus" },
    currency: "BRL",
    timezone: "America/Bahia",
    center: { lat: -14.79, lng: -39.04, publication },
  };
  let current = doc,
    reads = 0;
  const runtime = {
    state: "configured",
    service: {
      async read(key) {
        reads++;
        assert.equal(key, id);
        if (!current) throw new Error("offline");
        return { status: "found", data: current };
      },
    },
  };
  const policy = createSharedDestinationPolicy(host, hosts, templates, runtime);
  const route = (path, name = host, method = "GET") =>
    policy.route(name, new URL("https://shared.example" + path), method);
  assert.throws(() =>
    createSharedDestinationPolicy(
      "dedicated.example",
      hosts,
      templates,
      runtime,
    ),
  );
  for (const path of [
    "/",
    "/d/itacare",
    "/api/runtime/destination",
    "/d/morro-de-sao-paulo",
    "/api/places/v1/map?destinationId=ilheus",
  ]) {
    const base = await route(path);
    assert.equal(base.hosts, hosts);
    assert.equal(base.templates, templates);
  }
  const prefix = "/d/ilheus",
    map = prefix + "/api/places/v1/map";
  for (const path of [
    map,
    map + "?destinationId=itacare",
    map + "?destinationId=ilheus&destinationId=ilheus",
    prefix + "/api/places/v1/place?destinationId=itacare",
    prefix + "/api/runtime/destination?destinationId=itacare",
  ])
    assert.equal(await route(path), null);
  assert.equal(await route(prefix, "dedicated.example"), null);
  assert.equal(await route(prefix, host, "POST"), null);
  assert.equal(reads, 0);
  for (const path of [
    prefix,
    prefix + "/api/runtime/destination",
    map + "?destinationId=ilheus",
    prefix + "/api/places/v1/item",
  ]) {
    const scoped = await route(path);
    assert.deepEqual(scoped.hosts[host], [MORRO, ITACARE, id]);
    const result = await resolvePublicDestination(
      runtime,
      scoped.templates[id],
    );
    assert.equal(result.id, id);
    assert.equal(result.modules.map, true);
    assert.equal(result.radiusMeters, 18000);
    assert.deepEqual(result.center, { latitude: -14.79, longitude: -39.04 });
    assert.doesNotMatch(
      JSON.stringify(result),
      /binding|version|publication|shared\.example/,
    );
  }
  const previously = (await route(prefix)).templates[id];
  for (current of [
    null,
    { ...doc, id: ITACARE },
    { ...doc, version: 3 },
    { ...doc, status: "suspended" },
    { ...doc, featureFlags: { map: false } },
    ...[
      null,
      { ...binding, host: "other.example" },
      { ...binding, destinationId: ITACARE },
      { ...binding, version: 1 },
    ].map((grant) => ({
      ...doc,
      center: {
        ...doc.center,
        publication: { ...publication, binding: grant },
      },
    })),
  ]) {
    assert.equal(await route(prefix), null);
    assert.equal(await resolvePublicDestination(runtime, previously), null);
  }
  assert.deepEqual(hosts[host], [MORRO, ITACARE]);
  assert.equal(Object.hasOwn(templates, id), false);
});
