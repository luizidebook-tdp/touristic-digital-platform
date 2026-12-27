import fs, { open } from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
export const positive = (v) => Number.isSafeInteger(v) && v > 0;
export const axis = (v, max) => Number.isFinite(v) && Math.abs(v) <= max;

function verifiedCategory(tags) {
  if (!tags || typeof tags !== "object" || Array.isArray(tags)) return null;
  const keys = ["natural", "amenity", "tourism"].filter((key) =>
    Object.hasOwn(tags, key),
  );
  if (keys.length !== 1) return null;
  if (keys[0] === "natural" && tags.natural === "beach") return "beaches";
  if (keys[0] === "amenity" && tags.amenity === "restaurant")
    return "restaurants";
  if (keys[0] === "tourism" && tags.tourism === "hotel") return "hotels";
  return null;
}

export async function readOsmNode(dir, b) {
  if (
    typeof b.sourceReference !== "string" ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference)
  )
    return null;
  const id = b.sourceReference.slice(9);
  const h = await open(
    join(dir, id + ".json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await h.stat();
    if (!stat.isFile() || stat.size > 16384 || stat.size < 1) return null;
    const bytes = await h.readFile();
    return bytes.length === stat.size ? decodeNode(bytes, b, id) : null;
  } finally {
    await h.close();
  }
}

function decodeNode(bytes, b, id) {
  if (createHash("sha256").update(bytes).digest("hex") !== b.fileSha256)
    return null;
  const r = JSON.parse(bytes.toString("utf8")),
    n = r.node;
  if (
    r.status !== 200 ||
    r.url !==
      "https://api.openstreetmap.org/api/0.6/node/" +
        id +
        "/" +
        b.osmVersion +
        ".json" ||
    r.credit !== "© OpenStreetMap contributors" ||
    r.license !== "ODbL-1.0" ||
    r.attribution !== "https://www.openstreetmap.org/copyright" ||
    !digest(r.rawSha256) ||
    r.rawSha256 !== b.rawSha256 ||
    n.type !== "node" ||
    !positive(n.id) ||
    String(n.id) !== id ||
    n.version !== b.osmVersion ||
    (Object.hasOwn(n, "visible") && n.visible !== true) ||
    !axis(n.lat, 90) ||
    !axis(n.lon, 180) ||
    typeof n.timestamp !== "string" ||
    !Number.isFinite(Date.parse(n.timestamp)) ||
    new Date(n.timestamp).toISOString().replace(".000Z", "Z") !== n.timestamp
  )
    return null;
  return {
    lat: n.lat,
    lon: n.lon,
    version: n.version,
    category: verifiedCategory(n.tags),
    ...(Object.hasOwn(n, "visible") ? { visible: n.visible } : {}),
  };
}

// The only producer is the post-audit admin callback. No request paths.
const parent = "/var/data";
const directory = parent + "/osm-private";
const source = "/etc/secrets";
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
function requireProof(ok) {
  if (!ok) throw Error("OSM_PROVISION_INVALID");
}

function osmProvisionEnabled() {
  const env = process.env;
  if (env.CONTENT_OSM_PROVISION_ENABLED !== "1") return false;
  requireProof(
    env.RENDER === "true" &&
      env.IS_PULL_REQUEST === "false" &&
      env.RENDER_SERVICE_ID === "srv-da4hb6c9v7es7386ttt0" &&
      env.RENDER_EXTERNAL_HOSTNAME === "morro-digital-v2-staging.onrender.com",
  );
  return true;
}

function privateMode(stat, mode) {
  requireProof(stat.uid === process.getuid() && (stat.mode & 0o7777) === mode);
}

function disjoint(root) {
  requireProof(
    root !== "/" &&
      root !== directory &&
      !root.startsWith(directory + "/") &&
      !directory.startsWith(root + "/"),
  );
}

// Only the last, fixed directory may be missing. No secret access here.
export async function checkOsmProvision(plan, repositoryRoot, media) {
  if (!osmProvisionEnabled()) return false;
  const b = plan.binding;
  const d = plan.scope?.destination;
  const text = (s) => typeof s === "string" && !!s && s.trim() === s;
  requireProof(
    plan.directory === directory &&
      text(plan.target?.database) &&
      text(plan.target.serverUuid) &&
      plan.scope?.source === "destination-owner" &&
      d?.modules?.map === true &&
      axis(d.center?.latitude, 89) &&
      axis(d.center?.longitude, 180) &&
      positive(d.radiusMeters) &&
      d.radiusMeters >= 100 &&
      d.radiusMeters <= 100000 &&
      b &&
      !Array.isArray(b) &&
      Object.keys(b).sort().join(",") ===
        "destinationId,documentId,fileSha256,locale,osmVersion,rawSha256,sourceReference,title" &&
      text(b.documentId) &&
      /^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(b.documentId) &&
      text(b.destinationId) &&
      b.destinationId === d.id &&
      b.destinationId.length <= 120 &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(d.id) &&
      text(b.locale) &&
      b.locale.length <= 40 &&
      /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/u.test(b.locale) &&
      Intl.getCanonicalLocales(b.locale)[0] === b.locale &&
      text(b.title) &&
      b.title.length <= 20000 &&
      text(b.sourceReference) &&
      /^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference) &&
      positive(b.osmVersion) &&
      digest(b.fileSha256) &&
      digest(b.rawSha256),
  );
  for (const path of [repositoryRoot, ...(media ? [media] : [])]) {
    const root = resolve(path);
    disjoint(root);
    disjoint(await fs.realpath(root));
  }
  // The default media mount might be absent. A dangling alias is unsafe.
  const mount = await fs.lstat("/media").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (mount) disjoint(await fs.realpath("/media"));
  requireProof((await fs.realpath(parent)) === parent);
  requireProof((await fs.lstat(parent)).isDirectory());
  let stat;
  try {
    stat = await fs.lstat(directory);
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
  requireProof(
    stat.isDirectory() && (await fs.realpath(directory)) === directory,
  );
  privateMode(stat, 0o700);
  return true;
}

// Pin the Linux directory across rename races. Reject a missing procfs.
const pinned = (h) => "/proc/self/fd/" + h.fd;
async function openDir(path, expected) {
  const h = await fs.open(path, flags | constants.O_DIRECTORY);
  try {
    requireProof((await fs.realpath(pinned(h))) === expected);
    if (expected === directory) privateMode(await h.stat(), 0o700);
    return h;
  } catch (error) {
    await h.close();
    throw error;
  }
}

async function readBounded(path, local) {
  const h = await fs.open(path, flags);
  try {
    const before = await h.stat({ bigint: true });
    requireProof(before.isFile() && before.size > 0n && before.size <= 16384n);
    if (local) privateMode(await h.stat(), 0o600);
    const size = Number(before.size);
    const bytes = Buffer.alloc(size + 1);
    const { bytesRead } = await h.read(bytes, 0, size + 1, 0);
    const after = await h.stat({ bigint: true });
    requireProof(
      bytesRead === size &&
        before.size === after.size &&
        before.mtimeNs === after.mtimeNs &&
        before.ctimeNs === after.ctimeNs,
    );
    return bytes.subarray(0, size);
  } finally {
    await h.close();
  }
}

async function installEnvelope(dir, name, bytes) {
  const file = join(pinned(dir), name);
  const verify = async (path) =>
    requireProof((await readBounded(path, true)).equals(bytes));
  try {
    await verify(file);
    await dir.sync();
    return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temp = join(pinned(dir), "." + randomUUID());
  const h = await fs.open(
    temp,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await h.writeFile(bytes);
      await h.sync();
    } finally {
      await h.close();
    }
    await verify(temp);
    try {
      await fs.link(temp, file);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  } finally {
    await fs.unlink(temp);
    await dir.sync();
  }
  await verify(file);
}

export async function provisionOsmDraft(plan, repositoryRoot, media, within) {
  if (!(await checkOsmProvision(plan, repositoryRoot, media))) return false;
  const b = plan.binding;
  const id = b.sourceReference.slice(9);
  const name = id + ".json";
  const secrets = await openDir(source, source);
  let bytes;
  try {
    bytes = await readBounded(join(pinned(secrets), name), false);
  } finally {
    await secrets.close();
  }
  const node = decodeNode(bytes, b, id);
  const d = plan.scope.destination;
  requireProof(
    node?.category &&
      (!Object.hasOwn(node, "visible") || node.visible === true) &&
      within(
        node.lat,
        node.lon,
        d.center.latitude,
        d.center.longitude,
        d.radiusMeters,
      ) === true,
  );
  const data = await openDir(parent, parent);
  try {
    const leaf = join(pinned(data), "osm-private");
    try {
      await fs.mkdir(leaf, { mode: 0o700 });
      await data.sync();
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const dir = await openDir(leaf, directory);
    try {
      await installEnvelope(dir, name, bytes);
      requireProof((await fs.realpath(pinned(dir))) === directory);
    } finally {
      await dir.close();
    }
  } finally {
    await data.close();
  }
  return true;
}

// ITA30 and staging compatibility, physically proven on MySQL 8.4.13 and
// 8.4.11. Both share the exact full SHOW CREATE TABLE results, including
// expressions, collations, index order, visibility and all unrelated columns.
const original =
  "43b6ecad302dfb8b8b4eaa2a5279074b8a5a305aacab05828557aa28392f5040";
const installed =
  "10e249248f6b58884923868ec3b2d207581f6204c180b1838c7e261ea9d9da16";

async function inspectTable(connection, target) {
  const [rows] = await connection.query(
    `SELECT DATABASE() AS db, @@GLOBAL.server_uuid AS uuid, CONNECTION_ID() AS cid,
            VERSION() AS version, @@innodb_page_size AS pageSize,
            ENGINE AS engine, ROW_FORMAT AS rowFormat
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'content_documents'
        AND TABLE_TYPE = 'BASE TABLE'`,
  );
  const meta = rows[0];
  if (
    rows.length !== 1 ||
    !meta.db ||
    !meta.uuid ||
    meta.db !== target.database ||
    meta.uuid !== target.serverUuid ||
    !Number.isSafeInteger(meta.cid) ||
    meta.cid <= 0 ||
    connection.threadId !== meta.cid ||
    (meta.version !== "8.4.13" && meta.version !== "8.4.11") ||
    meta.pageSize !== 16384 ||
    meta.engine !== "InnoDB" ||
    meta.rowFormat !== "Dynamic"
  )
    throw Error("OSM_TARGET_UNPROVEN");
  const [result] = await connection.query(
    "SHOW CREATE TABLE content_documents",
  );
  if (result.length !== 1 || result[0].Table !== "content_documents")
    throw Error("OSM_TABLE_UNPROVEN");
  const hash = createHash("sha256")
    .update(result[0]["Create Table"])
    .digest("hex");
  if (hash !== original && hash !== installed) throw Error("OSM_SCHEMA_DRIFT");
  return { cid: meta.cid, version: meta.version, hash };
}

function audit(rows, candidate) {
  const keys = new Set();
  let unknown = 0;
  for (const row of rows) {
    if (
      row.population !== rows.length ||
      typeof row.id !== "string" ||
      !row.id ||
      typeof row.kind !== "string"
    )
      throw Error("OSM_SCAN_INCOMPLETE");
    // utf8mb4_bin uses PAD SPACE. Never rewrite or overlook a historical ID.
    if (row.id.endsWith(" ")) throw Error("OSM_DOCUMENT_ID_INVALID");
    if (candidate && row.id === candidate.documentId)
      throw Error("OSM_DOCUMENT_OCCUPIED");
    if (row.kind.trim().toLowerCase() !== "place") continue;
    const ref = row.source_reference;
    if (ref !== null && (typeof ref !== "string" || !ref.trim()))
      throw Error("OSM_SOURCE_INVALID");
    if (ref !== null && !/^osm\s*:/iu.test(ref.trim())) continue;
    const dest = row.destination_id;
    const locale = row.locale;
    if (
      row.kind !== "place" ||
      typeof dest !== "string" ||
      dest.length > 120 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(dest) ||
      typeof locale !== "string" ||
      locale.length > 40 ||
      !/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/u.test(locale)
    )
      throw Error("OSM_SCOPE_INVALID");
    const lang = locale.toLowerCase().replaceAll("_", "-");
    if (
      row.lang !== lang ||
      Intl.getCanonicalLocales(lang)[0]?.toLowerCase() !== lang
    )
      throw Error("OSM_LOCALE_AMBIGUOUS");
    const sameScope =
      candidate?.destinationId === dest &&
      candidate.locale.toLowerCase() === lang;
    if (ref === null) {
      if (sameScope) throw Error("OSM_UNKNOWN_SOURCE");
      unknown++;
      continue;
    }
    if (ref.length > 240 || !/^osm:(node|way|relation):[1-9][0-9]*$/u.test(ref))
      throw Error("OSM_SOURCE_INVALID");
    const key = [dest, ref, lang].join("|");
    if (keys.has(key)) throw Error("OSM_IDENTITY_COLLISION");
    keys.add(key);
    if (sameScope && ref === candidate.sourceReference)
      throw Error("OSM_SOURCE_OCCUPIED");
  }
  return { identities: keys.size, unknown };
}

// Dedicated read-only connection. An observation is never a write lease.
// A qualified operator must independently freeze writers before any DDL.
export async function inspectOsmIdentity(connection, target, candidate) {
  const expected = { ...target };
  const selection = candidate && { ...candidate };
  const before = await inspectTable(connection, expected);
  const [rows] = await connection.query(
    `SELECT id, destination_id, kind, source_reference, locale,
            LOWER(REPLACE(TRIM(locale), '_', '-')) AS lang,
            COUNT(*) OVER () AS population
       FROM content_documents`,
  );
  if (!Array.isArray(rows)) throw Error("OSM_SCAN_INCOMPLETE");
  const counts = audit(rows, selection);
  const after = await inspectTable(connection, expected);
  if (
    before.cid !== after.cid ||
    before.version !== after.version ||
    before.hash !== after.hash
  )
    throw Error("OSM_INSPECTION_CHANGED");
  return Object.freeze({
    index: before.hash === installed ? "installed" : "absent",
    ...counts,
  });
}
