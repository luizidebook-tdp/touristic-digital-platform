// Server only. No browser export. A dedicated, operator-provisioned volume
// holds timestamps and destination IDs only. Never initialize a lost ledger.
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
const endpoint =
  "https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson";
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const positive = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
const day = 86400000;
const fail = () => {
  throw Error("ROUTING_UNAVAILABLE");
};
const root = "/var/data/ors-walking";
function flush(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

async function readRoute(response, signal) {
  const max = 512 * 1024;
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    !/^application\/(?:geo\+)?json(?:;|$)/iu.test(
      response.headers.get("content-type") ?? "",
    ) ||
    Number(response.headers.get("content-length")) > max
  ) {
    await response.body?.cancel();
    fail();
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    length += chunk.length;
    if (length > max) fail();
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (result === null) fail();
  return result;
}

export function createWalkingAdapter({
  staging,
  env,
  createStore,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  directory = root,
}) {
  // Operator attestation of contractual permission, independent of UI consent.
  const permitted = () => env.ORS_PERSONAL_GPS_PROXY_PERMITTED === "true";
  try {
    if (
      !permitted() ||
      staging !== true ||
      (directory !== root && fetchImpl === globalThis.fetch) ||
      env.ORS_WALKING_ENABLED !== "1" ||
      env.ORS_FREE_ONLY_CONFIRMED !== "true" ||
      env.ORS_SHARED_VOLUME_CONFIRMED !== "true" ||
      env.ORS_RUNTIME_REPLICAS !== "1"
    )
      return null;
    const config = JSON.parse(env.ORS_WALKING_POLICY);
    const {
      destinations,
      perMinute,
      perDay,
      globalMinute,
      globalDay,
      maxMeters,
    } = config;
    if (
      !Array.isArray(destinations) ||
      !destinations.length ||
      destinations.length > 16 ||
      !destinations.every(
        (id) =>
          typeof id === "string" && id.length <= 120 && idPattern.test(id),
      ) ||
      new Set(destinations).size !== destinations.length ||
      !positive(globalMinute, 6) ||
      !positive(globalDay, 100) ||
      !positive(perMinute, globalMinute) ||
      !positive(perDay, globalDay) ||
      !positive(maxMeters, 10000)
    )
      return null;
    const path = join(directory, "usage.json");
    const lock = join(directory, "active");
    const store = createStore(path);
    function read(t) {
      const dir = lstatSync(directory),
        file = lstatSync(path);
      if (
        !dir.isDirectory() ||
        realpathSync(directory) !== directory ||
        dir.uid !== process.getuid() ||
        (dir.mode & 0o777) !== 0o700 ||
        !file.isFile() ||
        file.nlink !== 1 ||
        file.uid !== dir.uid ||
        (file.mode & 0o777) !== 0o600 ||
        file.size > 32768 ||
        file.dev !== dir.dev ||
        (directory === root && dir.dev === lstatSync("/var").dev)
      )
        fail();
      const state = store.load();
      if (
        state?.version !== 1 ||
        !Array.isArray(state.usage) ||
        state.usage.length > 100 ||
        !state.usage.every(
          (row) =>
            Array.isArray(row) &&
            row.length === 2 &&
            positive(row[0], t) &&
            typeof row[1] === "string" &&
            row[1].length <= 120 &&
            idPattern.test(row[1]),
        )
      )
        fail();
      return state.usage.filter(([ts]) => t - ts < day);
    }
    read(now());
    const key = env.ORS_API_KEY;
    if (typeof key !== "string" || !/^\S{1,2048}$/u.test(key)) return null;
    const policies = new Map(
      destinations.map((destinationId) => [
        destinationId,
        Object.freeze({
          provider: "openrouteservice",
          approved: true,
          destinationId,
          perMinute,
          perDay,
          maxMeters,
        }),
      ]),
    );
    // Cache only temporary unavailability. No response, origin or GPS cache.
    let retryAfter = 0;
    return Object.freeze({
      policyFor: (id) => (permitted() ? policies.get(id) : undefined),
      async request(
        { coordinates, language, profile, instructions },
        { signal, policy },
      ) {
        const id = policy?.destinationId;
        if (
          !permitted() ||
          !policy ||
          policies.get(id) !== policy ||
          profile !== "foot-walking" ||
          instructions !== true
        )
          fail();
        signal.throwIfAborted();
        if (now() < retryAfter) return null;
        let fd;
        try {
          fd = openSync(lock, "wx", 0o600);
        } catch (error) {
          if (error.code === "EEXIST") return null;
          fail();
        }
        try {
          const t = now(),
            usage = read(t);
          const recent = usage.filter(([ts]) => t - ts < 60000);
          const here = ([, d]) => d === id;
          if (
            usage.length >= globalDay ||
            recent.length >= globalMinute ||
            usage.filter(here).length >= perDay ||
            recent.filter(here).length >= perMinute
          )
            return null;
          usage.push([t, id]);
          store.save({ version: 1, usage });
          flush(path);
          flush(directory);
          signal.throwIfAborted();
          const response = await fetchImpl(endpoint, {
            method: "POST",
            redirect: "error",
            cache: "no-store",
            credentials: "omit",
            signal,
            headers: {
              Authorization: key,
              Accept: "application/geo+json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ coordinates, language, instructions }),
          });
          return await readRoute(response, signal);
        } catch {
          // Failed and uncertain attempts still consume a reservation.
          retryAfter = now() + 60000;
          fail();
        } finally {
          closeSync(fd);
          unlinkSync(lock);
        }
      },
    });
  } catch {
    return null;
  }
}
