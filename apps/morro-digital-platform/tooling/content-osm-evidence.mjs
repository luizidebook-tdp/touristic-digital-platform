// Private pilot. Only trusted boot configuration may supply directory and bindings.
// Each binding is an independent association with a CMS revision, never a request.
import { open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { join, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { isWithinV1SearchRegion } from "@touristic/search";
const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const iso = (v) =>
  typeof v === "string" &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const axis = (v, max) => Number.isFinite(v) && Math.abs(v) <= max;
const normalize = (l) => l.toLowerCase().replaceAll("_", "-");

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

async function readNode(dir, b) {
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
    return n;
  } finally {
    await h.close();
  }
}

export async function openEditorialEvidence(directory, bindings, scope) {
  try {
    const dest = scope?.destination;
    if (
      scope?.source !== "destination-owner" ||
      dest?.modules?.map !== true ||
      typeof dest.id !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(dest.id) ||
      !axis(dest.center?.latitude, 89) ||
      !axis(dest.center?.longitude, 180) ||
      !positive(dest.radiusMeters) ||
      dest.radiusMeters < 100 ||
      dest.radiusMeters > 100000 ||
      !isAbsolute(directory) ||
      (await realpath(directory)) !== directory ||
      !Array.isArray(bindings) ||
      !bindings.length ||
      bindings.length > 250
    )
      return null;
    const rows = new Map(),
      sources = new Set();
    const {
      id,
      center: { latitude, longitude },
      radiusMeters,
    } = dest;
    for (const entry of bindings) {
      const b = Object.freeze({ ...entry });
      if (
        b.destinationId !== id ||
        typeof b.documentId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(b.documentId) ||
        typeof b.locale !== "string" ||
        b.locale.length > 40 ||
        !/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/u.test(b.locale) ||
        !positive(b.revision) ||
        !positive(b.osmVersion) ||
        typeof b.sourceReference !== "string" ||
        !/^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference) ||
        !["preview", "draft"].includes(b.expectedStatus) ||
        !iso(b.expectedUpdatedAt) ||
        (b.publishedAt !== undefined &&
          (!iso(b.publishedAt) || b.publishedAt < b.expectedUpdatedAt)) ||
        !digest(b.fileSha256) ||
        !digest(b.rawSha256) ||
        rows.has(b.documentId)
      )
        return null;
      const unique = normalize(b.locale) + "|" + b.sourceReference;
      if (sources.has(unique)) return null;
      sources.add(unique);
      const n = await readNode(directory, b);
      if (
        !n ||
        !isWithinV1SearchRegion(n.lat, n.lon, latitude, longitude, radiusMeters)
      )
        return null;
      const category = verifiedCategory(n.tags);
      if (!category) {
        rows.set(b.documentId, null);
        continue;
      }
      const evidence = Object.freeze({
        category,
        fileSha256: b.fileSha256,
        rawSha256: b.rawSha256,
        documentId: b.documentId,
        destinationId: id,
        locale: b.locale,
        sourceReference: b.sourceReference,
        revision: b.revision,
        osmVersion: b.osmVersion,
        latitude: n.lat,
        longitude: n.lon,
        role: "representative",
      });
      rows.set(b.documentId, { b, evidence });
    }
    function match(doc) {
      const row = rows.get(doc?.id);
      if (!row) return null;
      const { evidence: e } = row;
      return doc.kind === "place" &&
        doc.destinationId === id &&
        doc.version === e.revision &&
        doc.locale === e.locale &&
        doc.sourceReference === e.sourceReference &&
        doc.fields?.osmVersion === e.osmVersion &&
        doc.fields.osmLatitude === e.latitude &&
        doc.fields.osmLongitude === e.longitude
        ? row
        : null;
    }
    return Object.freeze({
      forReview(doc, reviewer) {
        const row = match(doc);
        if (
          !row ||
          row.b.publishedAt !== undefined ||
          doc.status !== row.b.expectedStatus ||
          doc.updatedAt !== row.b.expectedUpdatedAt ||
          !reviewer ||
          "evidence" in reviewer ||
          reviewer.delegated !== false ||
          reviewer.capability !== "content.manage" ||
          reviewer.stepUp !== "confirmed" ||
          !["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(
            reviewer.reviewerRole,
          ) ||
          typeof reviewer.reviewerSubject !== "string" ||
          !reviewer.reviewerSubject.trim()
        )
          return null;
        return Object.freeze({ ...reviewer, evidence: row.evidence });
      },
      forMap(box) {
        if (
          !axis(box?.south, 90) ||
          !axis(box.north, 90) ||
          !axis(box.west, 180) ||
          !axis(box.east, 180) ||
          box.south >= box.north ||
          box.west >= box.east
        )
          return null;
        const { west, east, south, north } = box;
        return (key, doc) => {
          const row = match(doc);
          if (
            !row ||
            !row.b.publishedAt ||
            doc.status !== "published" ||
            doc.archivedAt != null ||
            doc.publishedAt !== row.b.publishedAt ||
            key.documentId !== doc.id ||
            key.destinationId !== id ||
            key.locale !== normalize(doc.locale) ||
            key.sourceReference !== doc.sourceReference ||
            key.revision !== doc.version ||
            key.publishedAt !== doc.publishedAt
          )
            return null;
          const { evidence: e, b } = row;
          if (
            e.latitude < south ||
            e.latitude > north ||
            e.longitude < west ||
            e.longitude > east
          )
            return null;
          let r;
          try {
            r = JSON.parse(doc.fields.osmGeoReceipt);
          } catch {
            return null;
          }
          if (
            !r ||
            Object.entries(e).some(([k, v]) => r[k] !== v) ||
            r.reviewedStatus !== b.expectedStatus ||
            r.reviewedUpdatedAt !== b.expectedUpdatedAt ||
            r.publishedAt !== b.publishedAt ||
            typeof r.reviewerSubject !== "string" ||
            !r.reviewerSubject.trim() ||
            !["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(r.reviewerRole)
          )
            return null;
          return Object.freeze({
            ...e,
            locale: key.locale,
            publishedAt: b.publishedAt,
          });
        };
      },
    });
  } catch {
    return null;
  }
}
