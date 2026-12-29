import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createOsmSourceOverlayRuntime,
  privateOsmStore,
  projectOsmSnapshot,
  buildOsmQuery,
  MAX_POINTS,
  isOsmSourceStaging,
  proveOsmStorageIsolation,
} from "../render/osm-source-overlay-runtime.mjs";
const T = Date.parse("2026-12-29T07:00:00.000Z"),
  DAY = 86400000;
const scope = {
  id: "itacare",
  center: { latitude: -14.28, longitude: -38.99 },
  radiusMeters: 3000,
  map: true,
  sync: true,
  authorityVersion: "5",
};
const element = (id, tags, extra = {}) => ({
  type: "node",
  id,
  version: 1,
  timestamp: "2026-12-29T06:00:00Z",
  lat: -14.28,
  lon: -38.99,
  user: "not-for-public",
  uid: 123,
  tags: { name: "Synthetic " + id, phone: "never-expose", ...tags },
  ...extra,
});
const raw = (rows, extra = {}) =>
  Buffer.from(
    JSON.stringify({
      version: 0.6,
      generator: "Overpass API 0.7.62.4",
      osm3s: {
        timestamp_osm_base: "2026-12-29T06:30:00Z",
        copyright:
          "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.",
      },
      elements: rows,
      ...extra,
    }),
  );
const received = new Date(T).toISOString();
const rows = [
  element(1, { natural: "beach" }),
  element(2, { amenity: "restaurant" }),
  element(3, { tourism: "hotel" }),
  element(4, { tourism: "attraction" }),
  element(5, { amenity: "nightclub" }),
  element(6, { shop: "bakery" }),
  element(
    7,
    { amenity: "ferry_terminal" },
    { type: "way", center: { lat: -14.28, lon: -38.99 } },
  ),
  element(8, { amenity: "hospital" }),
  element(9, { amenity: "bar" }),
  element(10, { shop: "chemist" }),
  element(11, { tourism: "museum", amenity: "restaurant" }),
  element(
    12,
    { tourism: "hotel" },
    { type: "relation", center: { lat: -14.28, lon: -38.99 } },
  ),
];
test("seven explicit categories, stable typed refs, source attribution, no private tags, approximate center, no silent overflow", () => {
  const p = projectOsmSnapshot(raw(rows), scope, received);
  assert.deepEqual([...new Set(p.items.map((x) => x.category))].sort(), [
    "attractions",
    "beaches",
    "hotels",
    "nightlife",
    "restaurants",
    "shops",
    "transport",
  ]);
  assert.equal(p.items.length, 8);
  assert.equal(p.stats.excluded, 4);
  assert.equal(
    p.items.find((x) => x.sourceReference === "osm:way:7").positionKind,
    "approximate-center",
  );
  assert.equal(
    p.items.find((x) => x.sourceReference === "osm:relation:12").positionKind,
    "approximate-center",
  );
  assert.equal(p.source.attribution, "© OpenStreetMap contributors");
  assert.match(p.collectionVersion, /^[a-f0-9]{64}$/u);
  assert.equal(p.source.receivedAt, received);
  assert.doesNotMatch(
    JSON.stringify(p.items),
    /never-expose|not-for-public|"(?:uid|businessId|verified|actions)"/u,
  );
  assert.throws(() =>
    projectOsmSnapshot(
      raw(rows, {
        osm3s: {
          timestamp_osm_base: "2026-12-29T06:30:00Z",
          copyright: "unknown",
        },
      }),
      scope,
      received,
    ),
  );
  assert.throws(() =>
    projectOsmSnapshot(
      raw([element(1, { natural: "beach" }, { visible: null })]),
      scope,
      received,
    ),
  );
  assert.match(buildOsmQuery(scope), /2001;/u);
  assert.throws(() =>
    projectOsmSnapshot(
      raw(
        Array.from({ length: MAX_POINTS + 1 }, (_, i) =>
          element(i + 1, { tourism: "hotel" }),
        ),
      ),
      scope,
      received,
    ),
  );
  assert.throws(() =>
    projectOsmSnapshot(raw(rows, { remark: "timeout" }), scope, received),
  );
  assert.throws(() =>
    projectOsmSnapshot(
      raw([
        element(1, { natural: "beach" }),
        element(1, { natural: "beach" }, { version: 2 }),
      ]),
      scope,
      received,
    ),
  );
  assert.throws(() =>
    projectOsmSnapshot(raw(rows), { ...scope, radiusMeters: 3001 }, received),
  );
  assert.throws(() =>
    projectOsmSnapshot(
      Buffer.from(
        raw(rows)
          .toString()
          .replace('"version":0.6', '"version":0.6,"version":0.6'),
      ),
      scope,
      received,
    ),
  );
});
const publicVersion = (version) =>
  createHash("sha256")
    .update(JSON.stringify([version, "facts-v1"]))
    .digest("hex");

test("facts preserve a v1 envelope, public revision and privacy without a fetch", async (t) => {
  const bytes = raw([
    element(1, {
      amenity: "restaurant",
      cuisine: "pizza; seafood;unknown",
      "diet:vegetarian": "yes",
      wheelchair: "limited",
      website: "never-expose",
      sport: "surfing",
      "addr:suburb": "never-expose",
    }),
  ]);
  // Golden digest from the unmodified v1 projector for these exact fixture bytes.
  const collectionVersion =
    "3825a5870bda1b4a8963822cef486c50852781cf6c15ad161cc433d404446264";
  const base = await fs.mkdtemp(join(tmpdir(), "osm-facts-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = join(base, "osm-discovery"),
    dir = join(root, scope.id),
    path = join(dir, "snapshot.json");
  await fs.mkdir(root, { mode: 0o700 });
  await fs.mkdir(dir, { mode: 0o700 });
  const envelope = Buffer.from(
    JSON.stringify({
      raw: bytes.toString("base64"),
      receivedAt: received,
      collectionVersion,
    }),
  );
  await fs.writeFile(path, envelope, { mode: 0o600 });
  const store = privateOsmStore(root);
  const loaded = await store.load(scope);
  assert.equal(loaded.collectionVersion, collectionVersion);
  assert.equal(loaded.items.length, 1);
  assert.equal(Object.hasOwn(loaded.items[0], "facts"), false);
  let calls = 0;
  const runtime = createOsmSourceOverlayRuntime({
    now: () => T,
    providerAllowed: false,
    listScopes: async () => [scope],
    resolveScope: async (id) => (id === scope.id ? scope : null),
    store,
    fetchImpl: async () => {
      calls++;
      throw Error("unexpected fetch");
    },
  });
  t.after(() => runtime.stop());
  const { status, data } = await get(runtime);
  assert.equal(status, 200);
  assert.equal(data.factsVersion, "facts-v1");
  assert.equal(data.collectionVersion, publicVersion(collectionVersion));
  assert.deepEqual(data.items, [
    {
      ...loaded.items[0],
      facts: [
        "wheelchair=limited",
        "cuisine=pizza",
        "cuisine=seafood",
        "diet:vegetarian=yes",
      ],
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify(data),
    /never-expose|not-for-public|rawSha256|factsByRef|sport=surfing|addr:suburb/u,
  );
  assert.equal(calls, 0);
  assert.deepEqual(await fs.readFile(path), envelope);
});
test("facts require an eligible category, bounded exact values and one raw reference", () => {
  const { factsByRef, items, stats } = projectOsmSnapshot(
    raw([
      element(1, { amenity: "restaurant", cuisine: "pizza" }),
      element(1, { amenity: "restaurant", cuisine: "seafood" }),
      element(2, { natural: "beach", sport: "surfing;scuba_diving;surfing" }),
      element(3, { natural: "beach", sport: "surfing;;scuba_diving" }),
      element(4, {
        tourism: "hotel",
        internet_access: "wlan",
        swimming_pool: "yes",
      }),
      element(5, { shop: "clothes", wheelchair: "no" }),
      element(6, { shop: "bakery", wheelchair: "yes;no" }),
      element(7, { amenity: "restaurant", cuisine: "pizzaria" }),
      element(8, { natural: "beach", sport: "surfing" }, { visible: false }),
      element(8, { natural: "beach", sport: "surfing" }),
      element(9, {
        amenity: "restaurant",
        cuisine: "pizza;".repeat(16) + "pizza",
      }),
      element(10, {
        amenity: "restaurant",
        cuisine: "pizza;" + "a".repeat(251),
      }),
      element(
        11,
        { historic: "ruins", sport: "scuba_diving" },
        { type: "way", center: { lat: -14.28, lon: -38.99 } },
      ),
    ]),
    scope,
    received,
  );
  assert.equal(items.length, 11);
  assert.deepEqual(stats, { sourceRows: 13, excluded: 1, duplicates: 1 });
  assert.deepEqual(
    { ...factsByRef },
    {
      "osm:node:2": ["sport=surfing", "sport=scuba_diving"],
      "osm:node:4": [
        "tourism=hotel",
        "internet_access=wlan",
        "swimming_pool=yes",
      ],
      "osm:node:5": ["wheelchair=no", "shop=clothes"],
      "osm:way:11": ["sport=scuba_diving", "historic=ruins"],
    },
  );
});

function harness() {
  let time = T,
    source = scope,
    fetches = 0,
    mode = "ok",
    saved = null,
    state = null;
  const tickets = new Set();
  const events = [];
  const runtime = createOsmSourceOverlayRuntime({
    now: () => time,
    providerAllowed: true,
    listScopes: async () => [source],
    resolveScope: async (id) => (id === source.id ? source : null),
    fetchImpl: async (url, opts) => {
      fetches++;
      assert.equal(url, "https://ovp.dresel.systems/api-sa/interpreter");
      assert.equal(opts.redirect, "error");
      if (mode === "429")
        return new Response("", {
          status: 429,
          headers: { "Retry-After": "86400" },
        });
      if (mode === "dns") throw Error("EAI_AGAIN");
      if (mode === "scope-change")
        source = { ...source, authorityVersion: "6", map: false };
      return new Response(
        raw(
          mode === "partial" ? [] : rows,
          mode === "partial" ? { remark: "timeout" } : {},
        ),
      );
    },
    onResult: (event) => events.push(event),
    store: {
      load: async () => saved,
      save: async (_s, _raw, p) => {
        saved = p;
      },
      state: async () => state,
      setState: async (_s, v) => {
        state = v;
      },
      takeAttempt: async (_s, when) => {
        const day = new Date(when).toISOString().slice(0, 10);
        if (tickets.has(day)) return false;
        tickets.add(day);
        return true;
      },
    },
  });
  return {
    runtime,
    change: (x) => {
      source = x;
    },
    mode: (x) => {
      mode = x;
    },
    advance: (x) => {
      time += x;
    },
    fetches: () => fetches,
    saved: () => saved,
    state: () => state,
    events,
  };
}
async function get(
  runtime,
  { id = "itacare", query = "", method = "GET", trusted = id } = {},
) {
  const input = `/d/${id}/api/places/v1/map?projection=osm-source&destinationId=${id}&locale=pt-br&bbox=-39.1,-14.4,-38.9,-14.1${query}`;
  let status, headers, data;
  await runtime.handle(
    { method, url: input },
    {
      writeHead(s, h) {
        status = s;
        headers = h;
      },
      end(v) {
        data = JSON.parse(v);
      },
    },
    new URL(input, "https://example.test"),
    trusted,
  );
  return { status, headers, data };
}
test("visitor never fetches; off/absent, full pages, wrong scope and cursor/version, daily singleflight", async () => {
  const h = harness();
  assert.equal((await get(h.runtime)).status, 503);
  assert.equal(h.fetches(), 0);
  await Promise.all([h.runtime.cycle(), h.runtime.cycle()]);
  assert.equal(h.fetches(), 1);
  await h.runtime.cycle();
  assert.equal(h.fetches(), 1);
  const a = await get(h.runtime, { query: "&limit=1" });
  assert.equal(a.status, 200);
  assert.equal(a.headers["Cache-Control"], "no-store");
  assert.equal(a.data.items.length, 1);
  assert.equal(a.data.availability, "fresh");
  assert.ok(a.data.nextCursor);
  assert.doesNotMatch(
    JSON.stringify(a.data),
    /rawSha256|never-expose|not-for-public/u,
  );
  const b = await get(h.runtime, {
    query: "&limit=1&cursor=" + encodeURIComponent(a.data.nextCursor),
  });
  assert.equal(b.status, 200);
  assert.equal(b.data.collectionVersion, a.data.collectionVersion);
  assert.equal(b.data.factsVersion, "facts-v1");
  const legacyCursor = JSON.parse(
    Buffer.from(a.data.nextCursor, "base64url").toString("utf8"),
  );
  legacyCursor[0] = h.saved().collectionVersion;
  const cursor = Buffer.from(JSON.stringify(legacyCursor)).toString(
    "base64url",
  );
  assert.equal(
    (await get(h.runtime, { query: "&limit=1&cursor=" + cursor })).status,
    409,
  );
  assert.notEqual(
    b.data.items[0].sourceReference,
    a.data.items[0].sourceReference,
  );
  assert.equal(
    (
      await get(h.runtime, {
        query: "&limit=2&cursor=" + encodeURIComponent(a.data.nextCursor),
      })
    ).status,
    409,
  );
  assert.equal((await get(h.runtime, { query: "&locale=en-us" })).status, 400);
  assert.equal(
    (await get(h.runtime, { trusted: "morro-de-sao-paulo" })).status,
    404,
  );
  assert.equal((await get(h.runtime, { method: "POST" })).status, 404);
  h.change({ ...scope, map: false });
  assert.equal((await get(h.runtime)).status, 404);
  assert.equal(h.fetches(), 1);
  await h.runtime.stop();
});
test("last-good survives partial, DNS and rate limit, state prevents repeated calls, stale clearly marked", async () => {
  const h = harness();
  await h.runtime.cycle();
  const original = h.saved().collectionVersion;
  h.advance(DAY + 1);
  h.mode("partial");
  await h.runtime.cycle();
  assert.equal(h.fetches(), 2);
  assert.equal(h.saved().collectionVersion, original);
  await h.runtime.cycle();
  assert.equal(h.fetches(), 2);
  h.advance(3 * DAY);
  h.mode("429");
  await h.runtime.cycle();
  assert.equal(h.fetches(), 3);
  const a = await get(h.runtime);
  assert.equal(a.status, 200);
  assert.equal(a.data.collectionVersion, publicVersion(original));
  assert.equal(h.saved().collectionVersion, original);
  assert.equal(a.data.availability, "stale");
  h.advance(7 * DAY);
  h.mode("dns");
  await h.runtime.cycle();
  assert.equal(h.fetches(), 4);
  assert.equal(h.saved().collectionVersion, original);
  assert.equal(h.events.at(-1).result, "failed");
  await h.runtime.stop();
});
test("authority changes before commit reject snapshot and default provider is off", async () => {
  const h = harness();
  h.mode("scope-change");
  await h.runtime.cycle();
  assert.equal(h.fetches(), 1);
  assert.equal(h.saved(), null);
  assert.equal((await get(h.runtime)).status, 404);
  await h.runtime.stop();
  let calls = 0;
  const runtime = createOsmSourceOverlayRuntime({
    listScopes: async () => {
      calls++;
      return [scope];
    },
    resolveScope: async () => scope,
    fetchImpl: async () => {
      calls++;
      throw Error("forbidden");
    },
    store: { load: async () => null },
  });
  await runtime.cycle();
  assert.equal(calls, 0);
  assert.equal((await get(runtime)).status, 503);
  await runtime.stop();
});
test("private filesystem atomic replacement, no-follow, one durable daily ticket, no shared OSM path", async (t) => {
  const base = await fs.mkdtemp(join(tmpdir(), "osm-overlay-fixture-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = join(base, "osm-discovery");
  await proveOsmStorageIsolation([join(base, "media")], root);
  await assert.rejects(proveOsmStorageIsolation([base], root));
  await assert.rejects(proveOsmStorageIsolation([join(root, "media")], root));
  await fs.symlink(base, join(base, "alias"));
  await assert.rejects(proveOsmStorageIsolation([join(base, "alias")], root));
  const store = privateOsmStore(root);
  const bytes = raw(rows),
    snapshot = projectOsmSnapshot(bytes, scope, received);
  assert.equal(await store.load(scope), null);
  const tickets = await Promise.all([
    store.takeAttempt(scope, T),
    store.takeAttempt(scope, T),
  ]);
  assert.deepEqual(tickets.sort(), [false, true]);
  assert.equal(await privateOsmStore(root).takeAttempt(scope, T), false);
  await store.save(scope, bytes, snapshot);
  assert.equal(
    (await store.load(scope)).collectionVersion,
    snapshot.collectionVersion,
  );
  assert.equal((await fs.stat(root)).mode & 0o7777, 0o700);
  assert.equal(
    (await fs.stat(join(root, scope.id, "snapshot.json"))).mode & 0o7777,
    0o600,
  );
  const target = join(base, "unrelated");
  await fs.mkdir(target);
  await fs.symlink(target, join(root, "other"));
  await assert.rejects(store.save({ ...scope, id: "other" }, bytes, snapshot));
  assert.deepEqual(await fs.readdir(target), []);
  assert.equal(
    (await store.load(scope)).collectionVersion,
    snapshot.collectionVersion,
  );
});
test("stop aborts network without replacing snapshot or future start", async () => {
  let began,
    signal,
    fetches = 0;
  const started = new Promise((resolve) => (began = resolve));
  const runtime = createOsmSourceOverlayRuntime({
    providerAllowed: true,
    now: () => T,
    listScopes: async () => [scope],
    resolveScope: async () => scope,
    store: {
      load: async () => null,
      state: async () => null,
      takeAttempt: async () => true,
      setState: async () => {},
      save: async () => {
        throw Error("unexpected save");
      },
    },
    fetchImpl: async (_url, opts) => {
      signal = opts.signal;
      fetches++;
      began();
      return new Promise((_resolve, reject) =>
        opts.signal.addEventListener("abort", () => reject(Error("abort")), {
          once: true,
        }),
      );
    },
  });
  const running = runtime.cycle();
  await started;
  await runtime.stop();
  await running;
  assert.equal(signal.aborted, true);
  runtime.start();
  await runtime.cycle();
  assert.equal(fetches, 1);
});

test("exact staging identity required; production, previews and other service entrypoints remain off", () => {
  const env = {
    RENDER: "true",
    IS_PULL_REQUEST: "false",
    RENDER_SERVICE_ID: "srv-da4hb6c9v7es7386ttt0",
    RENDER_EXTERNAL_HOSTNAME: "morro-digital-v2-staging.onrender.com",
    RENDER_SERVICE_TYPE: "web",
  };
  const entry = "/app/apps/morro-digital-platform/tooling/dev-server.mjs";
  assert.equal(isOsmSourceStaging(env, entry), true);
  for (const key of Object.keys(env))
    assert.equal(
      isOsmSourceStaging({ ...env, [key]: "other" }, entry),
      false,
      key,
    );
  assert.equal(isOsmSourceStaging(env, "/app/other.mjs"), false);
});
