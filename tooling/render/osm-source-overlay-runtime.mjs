// Source-reported OSM discovery. This runtime never writes editorial or Commerce
// data and never fetches from a visitor request. One current private snapshot per
// admitted destination is the durable last-good record.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { join, dirname, basename, resolve, sep } from "node:path";

export const CREDIT = "© OpenStreetMap contributors";
export const COPYRIGHT = "https://www.openstreetmap.org/copyright";
export const MAX_POINTS = 2000;
export function isOsmSourceStaging(env, entry) {
  return (
    env.RENDER === "true" &&
    env.IS_PULL_REQUEST === "false" &&
    env.RENDER_SERVICE_ID === "srv-da4hb6c9v7es7386ttt0" &&
    env.RENDER_EXTERNAL_HOSTNAME === "morro-digital-v2-staging.onrender.com" &&
    env.RENDER_SERVICE_TYPE === "web" &&
    entry === "/app/apps/morro-digital-platform/tooling/dev-server.mjs"
  );
}

const MAX_BYTES = 4 * 1024 * 1024;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const REF = /^osm:(node|way|relation):[1-9][0-9]{0,15}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const obj = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);
const pos = (value) => Number.isSafeInteger(value) && value > 0;
const finite = (value, max) => Number.isFinite(value) && Math.abs(value) <= max;
const iso = (value) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const sourceDate = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value) &&
  Number.isFinite(Date.parse(value));
const fail = () => {
  throw Error("OSM_SOURCE_INVALID");
};
const prove = (value) => {
  if (!value) fail();
};
const rules = Object.freeze([
  ["beaches", "natural", ["beach"]],
  ["hotels", "tourism", ["hotel", "hostel", "guest_house", "motel"]],
  ["restaurants", "amenity", ["restaurant", "cafe", "fast_food", "food_court"]],
  ["nightlife", "amenity", ["nightclub"]],
  ["attractions", "tourism", ["attraction", "viewpoint", "museum", "gallery"]],
  [
    "attractions",
    "historic",
    ["castle", "fort", "monument", "memorial", "ruins"],
  ],
  [
    "shops",
    "shop",
    [
      "supermarket",
      "convenience",
      "bakery",
      "clothes",
      "gift",
      "art",
      "variety_store",
      "department_store",
      "sports",
      "books",
      "shoes",
      "jewelry",
      "souvenir",
      "beverages",
      "greengrocer",
    ],
  ],
  ["transport", "amenity", ["ferry_terminal", "bus_station"]],
  ["transport", "railway", ["station", "halt"]],
  ["transport", "public_transport", ["station", "stop_position"]],
]);
const categories = (tags) =>
  new Set(
    rules
      .filter(([, key, values]) => values.includes(tags[key]))
      .map(([category]) => category),
  );
// A projection revision affects public cursors only. The private v1 digest
// already binds the source bytes, including tags omitted from the legacy items.
const FACTS_VERSION = "facts-v1";
const factRules = [
  [null, "wheelchair", ["yes", "limited", "no"]],
  [["restaurants"], "cuisine", ["pizza", "seafood"], true],
  [["restaurants"], "diet:vegetarian", ["yes", "only", "no"]],
  [["beaches", "attractions"], "sport", ["surfing", "scuba_diving"], true],
  [["shops"], "shop", ["clothes", "supermarket"]],
  [
    ["attractions"],
    "historic",
    ["castle", "fort", "monument", "memorial", "ruins"],
  ],
  [["nightlife"], "amenity", ["nightclub"]],
  [["hotels"], "tourism", ["hotel", "hostel", "guest_house", "motel"]],
  [["hotels"], "internet_access", ["wlan", "yes", "no"]],
  [["hotels"], "swimming_pool", ["yes", "no"]],
];
function sourceFacts(category, tags) {
  const facts = [];
  for (const [applicable, key, allowed, multi] of factRules) {
    if (applicable && !applicable.includes(category)) continue;
    const value = tags[key];
    if (
      typeof value !== "string" ||
      value.length > 256 ||
      !/^[a-z0-9_; ]+$/u.test(value)
    )
      continue;
    const tokens = multi
      ? value.split(";").map((token) => token.trim())
      : [value];
    if (
      tokens.length > 16 ||
      tokens.some((token) => !/^[a-z0-9_]+$/u.test(token))
    )
      continue;
    for (const token of allowed)
      if (tokens.includes(token)) facts.push(key + "=" + token);
  }
  return Object.freeze(facts);
}

const rad = (value) => (value * Math.PI) / 180;
function distance(a, b) {
  const h =
    Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 +
    Math.cos(rad(a.latitude)) *
      Math.cos(rad(b.latitude)) *
      Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
function scopeValid(s) {
  return (
    obj(s) &&
    typeof s.id === "string" &&
    s.id.length <= 120 &&
    ID.test(s.id) &&
    finite(s.center?.latitude, 89) &&
    finite(s.center?.longitude, 180) &&
    pos(s.radiusMeters) &&
    s.radiusMeters >= 100 &&
    s.radiusMeters <= 3000
  );
}
const scopePin = (s) => ({
  id: s.id,
  center: { latitude: s.center.latitude, longitude: s.center.longitude },
  radiusMeters: s.radiusMeters,
});
const scopeKey = (s) => JSON.stringify(scopePin(s));
export function buildOsmQuery(scope) {
  prove(scopeValid(scope));
  const around = `(around:${scope.radiusMeters},${scope.center.latitude},${scope.center.longitude})`;
  return `[out:json][timeout:20];(${rules.map(([, key, values]) => `nwr${around}[name][${key}~"^(${values.join("|")})$"];`).join("")});out meta center ${MAX_POINTS + 1};`;
}

// Bound raw bytes, reject truncated/remark responses and duplicate JSON keys.
// The colon count outside strings must equal the count of parsed object keys.
function parseRaw(raw) {
  prove(Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= MAX_BYTES);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail();
  }
  let inString = false,
    escape = false,
    colons = 0;
  for (const char of text) {
    if (inString) {
      if (escape) escape = false;
      else if (char === "\\") escape = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === ":") colons++;
  }
  let keys = 0;
  const stack = [parsed];
  while (stack.length) {
    const value = stack.pop();
    if (Array.isArray(value)) {
      for (const child of value)
        if (child && typeof child === "object") stack.push(child);
    } else if (obj(value)) {
      const entries = Object.entries(value);
      keys += entries.length;
      for (const [, child] of entries)
        if (child && typeof child === "object") stack.push(child);
    }
  }
  prove(keys === colons);
  return parsed;
}
export function projectOsmSnapshot(raw, scope, receivedAt) {
  prove(scopeValid(scope) && iso(receivedAt));
  const doc = parseRaw(raw);
  const sourceAt = doc?.osm3s?.timestamp_osm_base;
  prove(
    obj(doc) &&
      doc.version === 0.6 &&
      typeof doc.generator === "string" &&
      /^Overpass API 0\.7\./u.test(doc.generator) &&
      !Object.hasOwn(doc, "remark") &&
      doc.osm3s?.copyright ===
        "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL." &&
      sourceDate(sourceAt) &&
      Date.parse(sourceAt) <= Date.parse(receivedAt) &&
      Array.isArray(doc.elements) &&
      doc.elements.length <= MAX_POINTS,
  );
  const seen = new Map();
  const rawRefs = new Set();
  const factsByRef = Object.create(null);
  const stats = { sourceRows: doc.elements.length, excluded: 0, duplicates: 0 };
  for (const row of doc.elements) {
    prove(
      obj(row) &&
        ["node", "way", "relation"].includes(row.type) &&
        pos(row.id) &&
        pos(row.version) &&
        sourceDate(row.timestamp) &&
        Date.parse(row.timestamp) <= Date.parse(sourceAt) &&
        obj(row.tags) &&
        (!Object.hasOwn(row, "visible") || typeof row.visible === "boolean"),
    );
    // Even a filtered duplicate makes provenance ambiguous for this reference.
    const ref = `osm:${row.type}:${row.id}`;
    const duplicate = rawRefs.has(ref);
    if (duplicate) delete factsByRef[ref];
    else rawRefs.add(ref);
    if (row.visible === false) {
      stats.excluded++;
      continue;
    }
    prove(REF.test(ref));
    const matching = categories(row.tags);
    const title =
      typeof row.tags.name === "string"
        ? row.tags.name.replace(/[\u0000-\u001f\u007f]/gu, " ").trim()
        : "";
    if (matching.size !== 1 || !title || title.length > 220) {
      stats.excluded++;
      continue;
    }
    const point = row.type === "node" ? row : row.center;
    prove(finite(point?.lat, 90) && finite(point?.lon, 180));
    if (
      distance(scope.center, { latitude: point.lat, longitude: point.lon }) >
      scope.radiusMeters
    ) {
      stats.excluded++;
      continue;
    }
    const item = {
      kind: "osm-source-reported",
      sourceReference: ref,
      osmVersion: row.version,
      title,
      category: [...matching][0],
      latitude: point.lat,
      longitude: point.lon,
      positionKind: row.type === "node" ? "node" : "approximate-center",
    };
    const old = seen.get(ref);
    prove(!old || JSON.stringify(old) === JSON.stringify(item));
    if (old) stats.duplicates++;
    seen.set(ref, item);
    if (!duplicate) {
      const facts = sourceFacts(item.category, row.tags);
      if (facts.length) factsByRef[ref] = facts;
    }
  }
  const items = [...seen.values()].sort((a, b) =>
    a.sourceReference < b.sourceReference
      ? -1
      : a.sourceReference > b.sourceReference
        ? 1
        : 0,
  );
  const source = {
    provider: "openstreetmap",
    license: "ODbL-1.0",
    attribution: CREDIT,
    attributionUrl: COPYRIGHT,
    receivedAt,
    sourceReportedSnapshotAt: new Date(sourceAt).toISOString(),
  };
  const snapshot = {
    schema: 1,
    scope: scopePin(scope),
    source,
    rawSha256: sha(raw),
    items,
    stats,
  };
  return Object.freeze({
    ...snapshot,
    collectionVersion: sha(Buffer.from(JSON.stringify(snapshot))),
    factsByRef: Object.freeze(factsByRef),
  });
}
const DAY = 86400000;
const PROVIDER = "https://ovp.dresel.systems/api-sa/interpreter";
const retryAfter = (header, now) => {
  if (!header) return 0;
  if (/^\d+$/u.test(header)) {
    return Math.min(Number.MAX_SAFE_INTEGER - now, Number(header) * 1000);
  }
  const delay = Date.parse(header) - now;
  return Number.isSafeInteger(delay) && delay > 0 ? delay : 0;
};
async function fetchCapture(fetchImpl, scope, signal, now) {
  const response = await fetchImpl(PROVIDER, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "MorroDigital-OSM-discovery/1.0",
    },
    body: new URLSearchParams({ data: buildOsmQuery(scope) }),
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    const error = Error("OSM_SOURCE_PROVIDER_FAILED");
    error.retryAfterMs = retryAfter(response.headers?.get("retry-after"), now);
    error.providerStatus = response.status;
    await response.body?.cancel().catch(() => {});
    throw error;
  }
  prove(response.body && typeof response.body.getReader === "function");
  const reader = response.body.getReader();
  let total = 0;
  const buffers = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      prove(total <= MAX_BYTES);
      buffers.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(buffers);
}

const ROOT = "/var/data/osm-discovery";
const PRIVATE_DIR =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const PRIVATE_FILE =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const pin = (handle) => "/proc/self/fd/" + handle.fd;
const mode = (stat) => Number(stat.mode) & 0o7777;
async function dirAt(path, expected) {
  const handle = await fs.open(path, PRIVATE_DIR);
  try {
    prove((await fs.realpath(pin(handle))) === expected);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}
async function childDir(parent, base, name, create) {
  const path = join(pin(parent), name),
    expected = join(base, name);
  if (create) {
    try {
      await fs.mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  let handle;
  try {
    handle = await dirAt(path, expected);
  } catch (error) {
    if (!create && error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const a = await handle.stat(),
      named = await fs.lstat(path);
    prove(
      a.uid === process.getuid() &&
        named.dev === a.dev &&
        named.ino === a.ino &&
        named.isDirectory() &&
        (await fs.realpath(pin(parent))) === base,
    );
    if (mode(a) === 0o2700 && create) {
      const p = await parent.stat();
      prove(
        (mode(p) & 0o2000) !== 0 &&
          p.gid === a.gid &&
          (base !== "/var/data" ||
            (p.uid === 0 && p.gid === 1000 && mode(p) === 0o2775)) &&
          (await fs.readdir(pin(handle))).length === 0,
      );
      await handle.chmod(0o700);
      await handle.sync();
    }
    const after = await handle.stat(),
      n = await fs.lstat(path);
    prove(
      mode(after) === 0o700 &&
        after.uid === process.getuid() &&
        n.dev === after.dev &&
        n.ino === after.ino &&
        (await fs.realpath(pin(handle))) === expected,
    );
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}
async function withDestination(root, id, create, fn) {
  prove(typeof id === "string" && id.length <= 120 && ID.test(id));
  const parent = dirname(root),
    leaf = basename(root);
  const p = await dirAt(parent, parent);
  let area, dir;
  try {
    area = await childDir(p, parent, leaf, create);
    if (!area) return null;
    dir = await childDir(area, root, id, create);
    if (!dir) return null;
    return await fn(dir);
  } finally {
    if (dir) await dir.close();
    if (area) await area.close();
    await p.close();
  }
}
async function readPrivate(dir, name, limit) {
  let h;
  try {
    h = await fs.open(join(pin(dir), name), PRIVATE_FILE);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const before = await h.stat({ bigint: true });
    prove(
      before.isFile() &&
        before.uid === BigInt(process.getuid()) &&
        mode(before) === 0o600 &&
        before.size > 0n &&
        before.size <= BigInt(limit),
    );
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await h.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await h.stat({ bigint: true });
    prove(
      BigInt(offset) === before.size &&
        before.size === after.size &&
        before.mtimeNs === after.mtimeNs &&
        before.ctimeNs === after.ctimeNs,
    );
    return bytes.subarray(0, offset);
  } finally {
    await h.close();
  }
}
async function atomicPrivate(dir, name, bytes, limit) {
  prove(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= limit);
  await readPrivate(dir, name, limit);
  const temp = join(pin(dir), ".tmp-" + randomUUID());
  let h;
  try {
    h = await fs.open(
      temp,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    await h.writeFile(bytes);
    await h.sync();
    const s = await h.stat();
    prove(s.isFile() && s.uid === process.getuid() && mode(s) === 0o600);
    await h.close();
    h = null;
    await fs.rename(temp, join(pin(dir), name));
    await dir.sync();
  } finally {
    if (h) await h.close();
    await fs.unlink(temp).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
const STORED_LIMIT = 2 * MAX_BYTES + 2 * 1024 * 1024,
  STATE_LIMIT = 4096;
// Atomic daily ticket also prevents duplicate attempts across overlapping restarts.
// A crash can defer a destination by a day but never causes a retry storm.
async function takeDailyAttempt(dir, when) {
  const day = new Date(when).toISOString().slice(0, 10),
    name = `attempt-${day}.json`;
  let h;
  try {
    h = await fs.open(
      join(pin(dir), name),
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
  try {
    await h.writeFile(
      JSON.stringify({ attemptedAt: new Date(when).toISOString() }),
    );
    await h.sync();
    prove(mode(await h.stat()) === 0o600);
    await dir.sync();
  } finally {
    await h.close();
  }
  const cutoff = new Date(when - 7 * DAY).toISOString().slice(0, 10);
  for (const name of await fs.readdir(pin(dir))) {
    const match = /^attempt-(\d{4}-\d{2}-\d{2})\.json$/u.exec(name);
    if (match && match[1] < cutoff) {
      await readPrivate(dir, name, STATE_LIMIT);
      await fs.unlink(join(pin(dir), name));
    }
  }
  return true;
}
// The media route runs as this same UID; filesystem modes alone are insufficient.
async function prospectiveRealpath(path) {
  try {
    await fs.lstat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return join(await prospectiveRealpath(dirname(path)), basename(path));
  }
  return fs.realpath(path);
}
export async function proveOsmStorageIsolation(roots, root = ROOT) {
  const overlaps = (a, b) =>
    a === b ||
    a.startsWith(b === sep ? sep : b + sep) ||
    b.startsWith(a === sep ? sep : a + sep);
  prove((await prospectiveRealpath(root)) === root);
  for (const path of [...roots, "/media"]
    .filter(Boolean)
    .map((x) => resolve(x))) {
    prove(
      !overlaps(root, path) && !overlaps(root, await prospectiveRealpath(path)),
    );
  }
}
export function privateOsmStore(root = ROOT) {
  prove(
    root.startsWith("/") &&
      resolve(root) === root &&
      basename(root) === "osm-discovery" &&
      root !== "/var/data/osm-private",
  );
  return Object.freeze({
    async load(scope) {
      return withDestination(root, scope.id, false, async (dir) => {
        const file = await readPrivate(dir, "snapshot.json", STORED_LIMIT);
        if (!file) return null;
        const saved = JSON.parse(file.toString("utf8"));
        prove(
          obj(saved) &&
            typeof saved.raw === "string" &&
            iso(saved.receivedAt) &&
            SHA.test(saved.collectionVersion),
        );
        const raw = Buffer.from(saved.raw, "base64");
        prove(raw.toString("base64") === saved.raw);
        const snapshot = projectOsmSnapshot(raw, scope, saved.receivedAt);
        prove(snapshot.collectionVersion === saved.collectionVersion);
        return snapshot;
      });
    },
    async save(scope, raw, snapshot) {
      const data = Buffer.from(
        JSON.stringify({
          raw: raw.toString("base64"),
          receivedAt: snapshot.source.receivedAt,
          collectionVersion: snapshot.collectionVersion,
        }),
      );
      return withDestination(root, scope.id, true, (dir) =>
        atomicPrivate(dir, "snapshot.json", data, STORED_LIMIT),
      );
    },
    async state(scope) {
      return withDestination(root, scope.id, false, async (dir) => {
        const file = await readPrivate(dir, "schedule.json", STATE_LIMIT);
        if (!file) return null;
        const v = JSON.parse(file.toString("utf8"));
        prove(
          obj(v) &&
            Number.isSafeInteger(v.nextAt) &&
            v.nextAt >= 0 &&
            Number.isSafeInteger(v.failures) &&
            v.failures >= 0 &&
            v.failures <= 16,
        );
        return v;
      });
    },
    async setState(scope, state) {
      return withDestination(root, scope.id, true, (dir) =>
        atomicPrivate(
          dir,
          "schedule.json",
          Buffer.from(JSON.stringify(state)),
          STATE_LIMIT,
        ),
      );
    },
    async takeAttempt(scope, when) {
      return withDestination(root, scope.id, true, (dir) =>
        takeDailyAttempt(dir, when),
      );
    },
  });
}

const TIMEOUT = 25000,
  POLL = 60000;
const validLocale = (v) =>
  typeof v === "string" &&
  v.length <= 40 &&
  /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(v);
const box = (v) => {
  if (typeof v !== "string" || v.length > 160) return null;
  const parts = v.split(",");
  if (parts.length !== 4 || parts.some((x) => !/^[-+]?\d+(?:\.\d+)?$/u.test(x)))
    return null;
  const b = parts.map(Number);
  return finite(b[0], 180) &&
    finite(b[2], 180) &&
    finite(b[1], 90) &&
    finite(b[3], 90) &&
    b[0] < b[2] &&
    b[1] < b[3]
    ? b
    : null;
};
const cursorOf = (version, id, locale, bbox, limit, offset) =>
  Buffer.from(
    JSON.stringify([version, id, locale, bbox, limit, offset]),
  ).toString("base64url");
function readCursor(cursor, version, id, locale, bbox, limit) {
  if (cursor === null) return 0;
  prove(
    typeof cursor === "string" &&
      cursor.length <= 512 &&
      /^[a-zA-Z0-9_-]+$/u.test(cursor),
  );
  const raw = Buffer.from(cursor, "base64url");
  prove(raw.toString("base64url") === cursor);
  const c = JSON.parse(raw.toString("utf8"));
  prove(
    Array.isArray(c) &&
      c.length === 6 &&
      c[0] === version &&
      c[1] === id &&
      c[2] === locale &&
      JSON.stringify(c[3]) === JSON.stringify(bbox) &&
      c[4] === limit &&
      pos(c[5]) &&
      c[5] % limit === 0,
  );
  return c[5];
}
export function createOsmSourceOverlayRuntime({
  listScopes,
  resolveScope,
  providerAllowed = false,
  fetchImpl = globalThis.fetch,
  store = privateOsmStore(),
  now = Date.now,
  onResult = () => {},
}) {
  const cache = new Map();
  let timer = null,
    running = null,
    controller = null,
    stopped = false;
  const validScope = (s) =>
    scopeValid(s) && s.map === true && typeof s.authorityVersion === "string";
  const report = (id, result, extra = {}) => {
    try {
      onResult({ destinationId: id, result, ...extra });
    } catch {
      /* telemetry never changes source authority */
    }
  };
  function clear(id) {
    cache.delete(id);
  }
  async function getSnapshot(s) {
    const key = scopeKey(s),
      prior = cache.get(s.id);
    if (prior?.key === key) return prior.promise;
    const promise = store.load(s).catch(() => null);
    if (cache.size >= 32 && !cache.has(s.id))
      cache.delete(cache.keys().next().value);
    cache.set(s.id, { key, promise });
    return promise;
  }
  async function one(s) {
    if (stopped || !providerAllowed || !validScope(s) || !s.sync) return false;
    const state = await store.state(s).catch(() => ({ invalid: true }));
    if (state?.invalid || state?.nextAt > now()) return false;
    const fresh = await resolveScope(s.id);
    if (
      stopped ||
      !validScope(fresh) ||
      !fresh.sync ||
      fresh.authorityVersion !== s.authorityVersion ||
      scopeKey(fresh) !== scopeKey(s)
    )
      return false;
    if (!(await store.takeAttempt(s, now()))) return false;
    const oldFailures = state?.failures ?? 0;
    await store.setState(s, { nextAt: now() + DAY, failures: oldFailures });
    if (stopped) return true;
    const abort = new AbortController();
    controller = abort;
    const deadline = setTimeout(() => abort.abort(), TIMEOUT);
    let phase = "fetch";
    try {
      const raw = await fetchCapture(fetchImpl, fresh, abort.signal, now());
      if (stopped) return true;
      phase = "validate";
      const snapshot = projectOsmSnapshot(
        raw,
        fresh,
        new Date(now()).toISOString(),
      );
      const latest = await resolveScope(s.id);
      if (
        stopped ||
        !validScope(latest) ||
        !latest.sync ||
        latest.authorityVersion !== fresh.authorityVersion ||
        scopeKey(latest) !== scopeKey(fresh)
      )
        return true;
      phase = "persist";
      await store.save(latest, raw, snapshot);
      clear(latest.id);
      cache.set(latest.id, {
        key: scopeKey(latest),
        promise: Promise.resolve(snapshot),
      });
      await store.setState(latest, { nextAt: now() + DAY, failures: 0 });
      report(latest.id, "success", {
        items: snapshot.items.length,
        ...snapshot.stats,
      });
    } catch (error) {
      if (!stopped) {
        const failures = Math.min(16, oldFailures + 1);
        const delay = Math.max(
          Math.min(7 * DAY, DAY * 2 ** Math.min(failures, 3)),
          error.retryAfterMs ?? 0,
        );
        const nextAt = Math.min(Number.MAX_SAFE_INTEGER, now() + delay);
        await store.setState(s, { nextAt, failures }).catch(() => {});
        report(s.id, "failed", {
          phase,
          ...(Number.isInteger(error.providerStatus)
            ? { providerStatus: error.providerStatus }
            : {}),
          nextAttemptAt: nextAt,
        });
      }
    } finally {
      clearTimeout(deadline);
      controller = null;
    }
    return true;
  }
  async function cycle() {
    if (stopped || !providerAllowed || running) return running;
    running = (async () => {
      const all = await listScopes();
      if (!Array.isArray(all) || all.length > 16) return;
      for (const scope of all) {
        if (stopped) break;
        try {
          if (await one(scope)) break;
        } catch {
          report(scope?.id ?? "unknown", "failed", { phase: "schedule" });
          break;
        }
      }
    })()
      .catch(() => {
        report("unknown", "failed", { phase: "scope" });
      })
      .finally(() => {
        running = null;
      });
    return running;
  }
  function start() {
    if (timer || stopped || !providerAllowed) return;
    void cycle();
    timer = setInterval(() => void cycle(), POLL);
    timer.unref?.();
  }
  async function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    controller?.abort();
    await running;
  }
  async function handle(request, response, url, trustedId) {
    const reply = (status, data) => {
      if (response.destroyed) return;
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(data));
    };
    const params = url.searchParams,
      id = trustedId;
    try {
      if (
        request.method !== "GET" ||
        !id ||
        !ID.test(id) ||
        request.url?.split("?")[0] !== `/d/${id}/api/places/v1/map` ||
        params.get("projection") !== "osm-source" ||
        params.get("destinationId") !== id
      )
        return reply(404, { error: "PLACE_NOT_FOUND" });
      const allowed = new Set([
        "projection",
        "destinationId",
        "locale",
        "bbox",
        "limit",
        "cursor",
        "zoom",
      ]);
      for (const key of params.keys())
        if (!allowed.has(key) || params.getAll(key).length !== 1)
          return reply(400, { error: "OSM_SOURCE_QUERY_INVALID" });
      const locale = params.get("locale"),
        bbox = box(params.get("bbox")),
        limitText = params.get("limit") ?? "100";
      if (
        !validLocale(locale) ||
        !bbox ||
        !/^(?:[1-9][0-9]?|100)$/u.test(limitText) ||
        (params.has("zoom") &&
          (!/^\d+(?:\.\d+)?$/u.test(params.get("zoom")) ||
            Number(params.get("zoom")) > 22))
      )
        return reply(400, { error: "OSM_SOURCE_QUERY_INVALID" });
      const scope = await resolveScope(id);
      if (!validScope(scope) || scope.id !== id) {
        clear(id);
        return reply(404, { error: "PLACE_NOT_FOUND" });
      }
      const snapshot = await getSnapshot(scope);
      if (!snapshot) return reply(503, { error: "OSM_SOURCE_UNAVAILABLE" });
      const newest = await resolveScope(id);
      if (
        !validScope(newest) ||
        newest.authorityVersion !== scope.authorityVersion ||
        scopeKey(newest) !== scopeKey(scope)
      )
        return reply(404, { error: "PLACE_NOT_FOUND" });
      const publicVersion = sha(
        Buffer.from(
          JSON.stringify([snapshot.collectionVersion, FACTS_VERSION]),
        ),
      );
      const limit = Number(limitText),
        points = snapshot.items.filter(
          (p) =>
            p.longitude >= bbox[0] &&
            p.longitude <= bbox[2] &&
            p.latitude >= bbox[1] &&
            p.latitude <= bbox[3],
        );
      let offset;
      try {
        offset = readCursor(
          params.get("cursor"),
          publicVersion,
          id,
          locale,
          bbox,
          limit,
        );
        prove(offset === 0 || offset < points.length);
      } catch {
        return reply(409, { error: "OSM_SOURCE_CURSOR_INVALID" });
      }
      const items = points.slice(offset, offset + limit).map((item) => {
        const facts = snapshot.factsByRef?.[item.sourceReference];
        return facts?.length ? { ...item, facts } : item;
      });
      const stale =
        now() - Date.parse(snapshot.source.receivedAt) > 2 * DAY ||
        now() - Date.parse(snapshot.source.sourceReportedSnapshotAt) > 2 * DAY;
      return reply(200, {
        destinationId: id,
        collectionVersion: publicVersion,
        factsVersion: FACTS_VERSION,
        source: snapshot.source,
        availability: stale ? "stale" : "fresh",
        items,
        nextCursor:
          offset + limit < points.length
            ? cursorOf(publicVersion, id, locale, bbox, limit, offset + limit)
            : null,
      });
    } catch {
      return reply(503, { error: "OSM_SOURCE_UNAVAILABLE" });
    }
  }
  return Object.freeze({ start, stop, cycle, handle });
}
