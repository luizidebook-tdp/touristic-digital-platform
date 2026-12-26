import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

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
    if (
      bytes.length !== stat.size ||
      createHash("sha256").update(bytes).digest("hex") !== b.fileSha256
    )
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
  } finally {
    await h.close();
  }
}

// ITA30, MySQL 8.4.13. Pin the full SHOW CREATE TABLE result, including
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
    meta.version !== "8.4.13" ||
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
  return { cid: meta.cid, hash };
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
  if (before.cid !== after.cid || before.hash !== after.hash)
    throw Error("OSM_INSPECTION_CHANGED");
  return Object.freeze({
    index: before.hash === installed ? "installed" : "absent",
    ...counts,
  });
}
