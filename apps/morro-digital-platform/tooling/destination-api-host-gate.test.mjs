import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonFileGovernanceStateStore } from "./provider-governance.mjs";
import { createWalkingAdapter } from "../../../tooling/geospatial/routing-ors-server.mjs";
import { resolvePublicDestination } from "./destination-public-projection.mjs";
const { describe, it } =
  process.env.VITEST === "true"
    ? await import("vitest")
    : await import("node:test");
import {
  publicDestinationApiHostGate,
  serveWalkingDirections,
  resolveTrustedPlaceDestinationScope,
} from "./destination-api-host-gate.mjs";
const hosts = {
  "itacare.example.test": ["itacare"],
  "staging.example.test": ["morro-de-sao-paulo", "itacare"],
};
const guard = (host, pathname, destinationId, allowedHosts = hosts) =>
  publicDestinationApiHostGate({
    host,
    pathname,
    query: new URLSearchParams(destinationId ? { destinationId } : {}),
    allowedHosts,
  });
describe("destination-only API host gate", () => {
  it("allows Itacare map read only with matching destinationId", () => {
    assert.equal(
      guard("itacare.example.test", "/api/places/v1/map", "itacare"),
      null,
    );
    assert.equal(
      guard("itacare.example.test", "/api/places/v1/map", "morro-de-sao-paulo")
        .status,
      404,
    );
    assert.equal(
      guard("itacare.example.test", "/api/places/v1/map", "").status,
      404,
    );
  });
  it("denies Morro-only APIs on dedicated Itacare host", () => {
    for (const path of [
      "/api/weather",
      "/api/assistant",
      "/api/payments/v1/create",
    ]) {
      assert.equal(guard("itacare.example.test", path).status, 404);
    }
  });
  it("blocks Morro media and direct legacy HTML while allowing governed destination assets", () => {
    for (const path of [
      "/media/morro-photo.jpg",
      "/media%2Fmorro-photo.jpg",
      "/index.html",
      "/apps/control-center/public/index.html",
      "/apps/admin-crm/public/index.html",
      "/proposals/view/aaaaaaaaaaaaaaaa",
      "/contracts/view/aaaaaaaaaaaaaaaa",
      "/apps/morro-digital-platform/public/index%2Ehtml",
    ]) {
      assert.equal(
        guard("itacare.example.test", path).status,
        404,
        "DEDICATED_HOST_STATIC_LEAK:" + path,
      );
    }

    assert.equal(guard("staging.example.test", "/index.html"), null);
    assert.equal(guard("staging.example.test", "/media/morro-photo.jpg"), null);
    assert.equal(
      guard(
        "itacare.example.test",
        "/apps/morro-digital-platform/public/destination.css",
      ),
      null,
    );
    assert.equal(guard("foreign.example.test", "/index.html").status, 404);
  });
  it("denies direct governed destination documents on every host", () => {
    for (const path of [
      "/destination.html",
      "/destination%2Ehtml",
      "/apps/morro-digital-platform/public/destination.html",
      "/apps/morro-digital-platform/public/destination%2Ehtml",
    ]) {
      for (const host of Object.keys(hosts)) {
        assert.equal(guard(host, path)?.status, 404);
      }
      assert.equal(guard("foreign.example.test", path)?.status, 404);
      assert.equal(guard("localhost", path, "", {})?.status, 404);
    }
  });
  it("preserves legacy Morro APIs on shared and unconfigured hosts", () => {
    assert.equal(guard("staging.example.test", "/api/weather"), null);
    assert.equal(guard("localhost", "/api/weather", "", {}), null);
  });
  it("rejects unknown hosts and out-of-scope map reads", () => {
    assert.equal(guard("foreign.example.test", "/api/weather").status, 404);
    assert.equal(
      guard("staging.example.test", "/api/places/v1/map", "other").status,
      404,
    );
  });
});

for (const destinations of [
  ["itacare", "other"],
  ["itacare", "morro-de-sao-paulo"],
  ["other", "itacare"],
]) {
  it(`restricts unscoped routes when the default destination is ${destinations.join(",")}`, () => {
    const configured = { "shared-new.example.test": destinations };
    for (const pathname of [
      "/api/weather",
      "/api/assistant",
      "/api/payments/v1/create",
      "/api/places/v1/place-1",
      "/media/morro-photo.jpg",
      "/media%2Fmorro-photo.jpg",
      "/index.html",
      "/apps/admin-crm/public/index.html",
      "/proposals/view/aaaaaaaaaaaaaaaa",
      "/contracts/view/aaaaaaaaaaaaaaaa",
    ]) {
      assert.equal(
        guard("shared-new.example.test", pathname, "", configured).status,
        404,
        pathname,
      );
    }
    for (const destination of destinations) {
      assert.equal(
        guard(
          "shared-new.example.test",
          "/api/places/v1/map",
          destination,
          configured,
        ),
        null,
      );
    }
    assert.equal(
      guard(
        "shared-new.example.test",
        "/api/runtime/destination",
        "",
        configured,
      ),
      null,
    );
  });
}

describe("trusted server Place context", () => {
  it("derives only admitted host/prefix scopes and keeps legacy omission distinct", () => {
    assert.deepEqual(
      resolveTrustedPlaceDestinationScope({
        host: "localhost",
        pathname: "/api/places/v1/place-1",
        allowedHosts: {},
      }),
      { status: 200, pathname: "/api/places/v1/place-1" },
    );
    for (const [host, pathname] of [
      ["foreign.test", "/api/places/v1/place-1"],
      ["itacare.example.test", "/d/morro-de-sao-paulo/api/places/v1/place-1"],
      ["itacare.example.test", "/d/../api/places/v1/place-1"],
    ]) {
      assert.equal(
        resolveTrustedPlaceDestinationScope({
          host,
          pathname,
          allowedHosts: hosts,
        }).status,
        404,
      );
    }
    const context = resolveTrustedPlaceDestinationScope({
      host: "staging.example.test",
      pathname: "/d/itacare/api/places/v1/place-1",
      allowedHosts: hosts,
    });
    assert.deepEqual(context.scope, { destinationId: "itacare" });
    assert.equal(
      publicDestinationApiHostGate({
        host: "staging.example.test",
        pathname: context.pathname,
        allowedHosts: hosts,
        trustedDestinationScope: context.scope,
      }),
      null,
    );
  });
  it("keeps dedicated detail closed unless a valid server scope is supplied", () => {
    for (const scope of [undefined, null, {}, { destinationId: "foreign" }])
      assert.equal(
        publicDestinationApiHostGate({
          host: "itacare.example.test",
          pathname: "/api/places/v1/place-1",
          allowedHosts: hosts,
          trustedDestinationScope: scope,
        }).status,
        404,
      );
    const scoped = {
      host: "itacare.example.test",
      pathname: "/api/places/v1/place-1",
      allowedHosts: hosts,
      trustedDestinationScope: { destinationId: "itacare" },
    };
    assert.equal(publicDestinationApiHostGate(scoped), null);
    for (const pathname of [
      "/media/image.jpg",
      "/api/crm/leads",
      "/private.html",
      "/contracts/view/a",
    ])
      assert.equal(
        publicDestinationApiHostGate({ ...scoped, pathname }).status,
        404,
      );
  });
});

it("binds scoped Place capabilities to the active server owner only", async () => {
  const server = readFileSync(
    new URL("./dev-server.mjs", import.meta.url),
    "utf8",
  );
  assert.match(
    server,
    /placePlatformRuntime = createPlacePlatformRuntime\(\{[^}]*async resolveScopedDestination\(id\) \{[^}]*resolvePublicDestination\(destinationRuntime, template, \{\s*requireOwner: true,/u,
  );
  for (const id of ["ilheus", "fixture-73", "morro-de-sao-paulo"]) {
    const host = "catalog.example.test";
    const { scope } = resolveTrustedPlaceDestinationScope({
      host,
      pathname: "/d/" + id + "/api/places/v1/place-1",
      allowedHosts: { [host]: [id] },
    });
    assert.equal(scope.destinationId, id);
    const template = { id, name: "Homônimo", modules: { booking: true } };
    const owner = {
      id,
      status: "active",
      center: { lat: 2, lng: 2 },
      modules: ["marketplace", "booking", "payments"],
      featureFlags: { booking: false, payments: false },
    };
    const read = (document) =>
      resolvePublicDestination(
        {
          state: "configured",
          service: {
            async read(key) {
              assert.equal(key, scope.destinationId);
              return { destination: document };
            },
          },
        },
        template,
        { requireOwner: true },
      );
    const projected = await read(owner);
    assert.equal(projected.id, id);
    assert.equal(projected.modules.marketplace, true);
    assert.equal(projected.modules.booking, false);
    assert.equal(projected.modules.payments, false);
    assert.equal(await read({ ...owner, id: "foreign" }), null);
    assert.equal(await read({ ...owner, status: "inactive" }), null);
    assert.equal(await read(null), null);
  }
});

describe("scoped walking proxy", () => {
  const host = "staging.example.test";
  const coordinates = [
    [-38.99, -14.28],
    [-38.989, -14.28],
  ];
  const body = {
    coordinates,
    instructions: true,
    profile: "foot-walking",
    language: "pt",
  };
  const owner = {
    id: "itacare",
    version: 8,
    center: { latitude: -14.28, longitude: -38.99 },
    radiusMeters: 3000,
    modules: { map: true, navigation: true },
  };
  const raw = {
    type: "FeatureCollection",
    metadata: { ignored: true },
    features: [
      {
        geometry: { type: "LineString", coordinates },
        properties: {
          summary: { distance: 110, duration: 90 },
          segments: [
            {
              steps: [
                {
                  way_points: [0, 1],
                  instruction: "Continue",
                  distance: 110,
                  duration: 90,
                  type: 11,
                },
              ],
            },
          ],
        },
      },
    ],
  };
  async function run({
    url = "/d/itacare/api/routing/directions",
    method = "POST",
    headers = {},
    payload = body,
    adapter,
    enabled = true,
    approved = true,
    cap = 2,
    allowed = true,
    after = owner,
    result = raw,
    first = owner,
  } = {}) {
    const bytes = Buffer.from(JSON.stringify(payload));
    const request = Object.assign(Readable.from([bytes]), {
      url,
      method,
      headers: {
        origin: "https://" + host,
        host,
        "x-destination-id": first.id,
        "x-routing-revision": "8",
        "x-routing-consent": "walking-gps-v1",
        "content-type": "application/json",
        "content-length": String(bytes.length),
        ...headers,
      },
    });
    const reply = { calls: 0, reads: 0, debits: 0 };
    const response = Object.assign(new EventEmitter(), {
      setHeader: (k, v) => {
        reply[k] = v;
      },
      end(json) {
        reply.status = this.statusCode;
        reply.body = JSON.parse(json);
      },
    });
    await serveWalkingDirections(request, response, {
      resolveRoute: async () => ({ hosts, templates: { [first.id]: first } }),
      readOwner: async () => (++reply.reads === 1 ? first : after),
      adapter:
        adapter ??
        (enabled
          ? {
              policyFor: (destinationId) => ({
                destinationId,
                provider: "openrouteservice",
                approved,
                perMinute: cap,
                perDay: 10,
                maxMeters: 1000,
              }),
              request: (data, context) => {
                reply.debits++;
                if (!allowed) return null;
                reply.calls++;
                reply.payload = data;
                reply.id = context.policy.destinationId;
                if (result instanceof Error) throw result;
                return result;
              },
            }
          : null),
    });
    assert.equal(reply["Cache-Control"], "private, no-store");
    return reply;
  }
  it("resolves the actual host owner and only returns the walking geometry and instructions", async () => {
    const reply = await run();
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.payload, body);
    assert.equal(reply.id, owner.id);
    assert.equal(reply.calls, 1);
    assert.equal(reply.debits, 1);
    assert.equal(reply.body.metadata, undefined);
    assert.deepEqual(reply.body.features[0].geometry.coordinates, coordinates);
    const root = { ...owner, id: "morro-de-sao-paulo" };
    assert.equal(
      (await run({ url: "/api/routing/directions", first: root, after: root }))
        .status,
      200,
    );
    assert.equal((await run({ url: "/api/routing/directions" })).status, 403);
  });
  it("rejects unapproved, cross-destination, stale or invalid requests before upstream", async () => {
    for (const [input, status] of [
      [{ enabled: false }, 503],
      [{ approved: false }, 503],
      [{ cap: 0 }, 503],
      [{ allowed: false }, 429],
      [{ url: "/d/itacare/api/routing/directions?destinationId=itacare" }, 403],
      [{ headers: { "x-destination-id": "morro-de-sao-paulo" } }, 403],
      [{ headers: { origin: "https://other.example.test" } }, 403],
      [{ headers: { "content-length": "9999" } }, 413],
      [{ headers: { "x-routing-revision": "7" } }, 403],
      [{ headers: { "x-routing-consent": undefined } }, 403],
      [{ headers: { "x-routing-consent": "true" } }, 403],
      [{ first: { ...owner, modules: { map: true, navigation: false } } }, 403],
      [{ payload: { ...body, coordinates: [coordinates[0], [0, 0]] } }, 422],
      [{ payload: { ...body, coordinates: [coordinates[0], ["0", 0]] } }, 400],
      [{ payload: { ...body, profile: "driving-car" } }, 400],
      [{ payload: { ...body, destinationId: "itacare" } }, 400],
    ]) {
      const reply = await run(input);
      assert.equal(reply.status, status);
      assert.equal(reply.calls, 0);
    }
  });
  it("drops late results and invalid upstream geometry without exposing errors or retrying", async () => {
    for (const [input, status] of [
      [{ after: { ...owner, version: 9 } }, 403],
      [{ result: new Error("unexpected upstream body") }, 503],
      [{ result: {} }, 502],
      [
        {
          result: {
            ...raw,
            features: [
              {
                ...raw.features[0],
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [0, 0],
                    [1, 1],
                  ],
                },
              },
            ],
          },
        },
        502,
      ],
    ]) {
      const reply = await run(input);
      assert.equal(reply.status, status);
      assert.equal(reply.calls, 1);
      assert.deepEqual(reply.body, { error: "ROUTING_UNAVAILABLE" });
    }
  });

  it("debits the same rolling quota before the ORS call, across destinations, restart and concurrent slots", async () => {
    const directory = mkdtempSync(join(tmpdir(), "walking-"));
    const path = join(directory, "usage.json");
    let time = 100000000,
      calls = 0;
    const limits = {
      destinations: ["itacare", "morro-de-sao-paulo"],
      globalMinute: 2,
      globalDay: 3,
      perMinute: 1,
      perDay: 2,
      maxMeters: 1000,
    };
    const env = {
      ORS_WALKING_ENABLED: "1",
      ORS_PERSONAL_GPS_PROXY_PERMITTED: "true",
      ORS_FREE_ONLY_CONFIRMED: "true",
      ORS_SHARED_VOLUME_CONFIRMED: "true",
      ORS_RUNTIME_REPLICAS: "1",
      ORS_API_KEY: "fixture-only",
      ORS_WALKING_POLICY: JSON.stringify(limits),
    };
    const read = () => JSON.parse(readFileSync(path, "utf8"));
    let next = () => Response.json(raw);
    const requests = [];
    const options = {
      staging: true,
      env,
      directory,
      createStore: createJsonFileGovernanceStateStore,
      now: () => time,
      fetchImpl: async (endpoint, init) => {
        calls++;
        requests.push({
          endpoint,
          body: JSON.parse(init.body),
          redirect: init.redirect,
          cache: init.cache,
          signal: init.signal,
          debited: read().usage.length,
          header: init.headers.Authorization === env.ORS_API_KEY,
        });
        return next();
      },
    };
    const create = () => createWalkingAdapter(options);
    try {
      assert.equal(create(), null);
      writeFileSync(path, JSON.stringify({ version: 1, usage: [] }), {
        mode: 0o600,
      });
      for (const field of Object.keys(env))
        assert.equal(
          createWalkingAdapter({ ...options, env: { ...env, [field]: "" } }),
          null,
        );
      assert.equal(createWalkingAdapter({ ...options, staging: false }), null);
      assert.equal(
        createWalkingAdapter({
          ...options,
          env: {
            ...env,
            ORS_WALKING_POLICY: JSON.stringify({ ...limits, globalDay: 101 }),
          },
        }),
        null,
      );
      assert.equal(
        createWalkingAdapter({ ...options, fetchImpl: undefined }),
        null,
      );
      const adapter = create();
      assert.ok(adapter);
      assert.equal(adapter.policyFor("ilheus"), undefined);
      const issued = adapter.policyFor("itacare");
      for (const value of [undefined, false, true, "1", "false", "true "]) {
        const changed = { ...env, ORS_PERSONAL_GPS_PROXY_PERMITTED: value };
        assert.equal(createWalkingAdapter({ ...options, env: changed }), null);
      }
      env.ORS_PERSONAL_GPS_PROXY_PERMITTED = "false";
      assert.equal(adapter.policyFor("itacare"), undefined);
      assert.equal((await run({ adapter })).status, 503);
      await assert.rejects(
        adapter.request(body, {
          policy: issued,
          signal: new AbortController().signal,
        }),
        /ROUTING_UNAVAILABLE/,
      );
      assert.deepEqual(read().usage, []);
      assert.equal(calls, 0);
      env.ORS_PERSONAL_GPS_PROXY_PERMITTED = "true";
      const root = { ...owner, id: "morro-de-sao-paulo" };
      const morro = () =>
        run({
          adapter: create(),
          url: "/api/routing/directions",
          first: root,
          after: root,
        });
      let during;
      next = async () => {
        during = await morro();
        return Response.json(raw);
      };
      assert.equal((await run({ adapter })).status, 200);
      assert.equal(during.status, 429);
      assert.equal(calls, 1);
      const { signal, ...execution } = requests[0];
      assert.equal(signal.aborted, false);
      assert.deepEqual(execution, {
        endpoint:
          "https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson",
        body: { coordinates, language: "pt", instructions: true },
        redirect: "error",
        cache: "no-store",
        debited: 1,
        header: true,
      });
      assert.equal((await run({ adapter: create() })).status, 429);
      next = () => Response.json(raw);
      assert.equal((await morro()).status, 200);
      time += 60001;
      next = () => new Response("upstream", { status: 429 });
      assert.equal((await run({ adapter })).status, 503);
      assert.equal((await morro()).status, 429);
      assert.equal(calls, 3);
      assert.deepEqual(read(), {
        version: 1,
        usage: [
          [100000000, "itacare"],
          [100000000, root.id],
          [100060001, "itacare"],
        ],
      });
      time += 86400001;
      next = () =>
        new Response("x".repeat(524289), {
          headers: { "content-type": "application/json" },
        });
      assert.equal((await run({ adapter })).status, 503);
      assert.equal(read().usage.length, 1);
      assert.equal((await run({ adapter })).status, 429);
      time += 60001;
      next = () => Response.json(null);
      assert.equal((await run({ adapter })).status, 503);
      assert.equal(calls, 5);
      time += 60001;
      writeFileSync(path, "{}");
      assert.equal((await run({ adapter })).status, 503);
      assert.equal(calls, 5);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
