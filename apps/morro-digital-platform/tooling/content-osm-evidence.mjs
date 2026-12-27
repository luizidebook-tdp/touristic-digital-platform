// Private pilot. Only trusted boot configuration may supply directory and bindings.
// Each binding is an independent association with a CMS revision, never a request.
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isWithinV1SearchRegion } from "../../../packages/search/dist/index.js";
import {
  axis,
  digest,
  positive,
  readOsmNode,
  readOsmSnapshotVerification,
  snapshotProvenance,
  snapshotReviewMode,
} from "../../../tooling/render/mysql-content-osm-identity.mjs";

const iso = (v) =>
  typeof v === "string" &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const normalize = (l) => l.toLowerCase().replaceAll("_", "-");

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
        (Object.hasOwn(b, "verificationSha256") &&
          !digest(b.verificationSha256)) ||
        rows.has(b.documentId)
      )
        return null;
      const unique = normalize(b.locale) + "|" + b.sourceReference;
      if (sources.has(unique)) return null;
      sources.add(unique);
      const verified = Object.hasOwn(b, "verificationSha256")
        ? await readOsmSnapshotVerification(directory, b)
        : null;
      const n = Object.hasOwn(b, "verificationSha256")
        ? verified?.node
        : await readOsmNode(directory, b);
      if (
        !n ||
        !isWithinV1SearchRegion(n.lat, n.lon, latitude, longitude, radiusMeters)
      )
        return null;
      const category = n.category;
      if (!category || (Object.hasOwn(n, "provenance") && !verified)) {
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
        ...(verified?.verification ?? {}),
      });
      rows.set(b.documentId, { b, evidence });
    }
    function match(doc) {
      const row = rows.get(doc?.id);
      if (!row) return null;
      const { evidence: e } = row;
      // V1 can never upgrade a snapshot. V2 needs its separate immutable
      // human verification, and the original source marker remains intact.
      if (
        e.sourceProvenance === snapshotProvenance
          ? doc.fields?.osmGeoSourceProvenance !== snapshotProvenance ||
            doc.fields.osmGeoSourceFileSha256 !== e.fileSha256 ||
            doc.fields.osmGeoSourceRawSha256 !== e.rawSha256 ||
            doc.fields.title !== e.verifiedTitle
          : [
              "osmGeoSourceProvenance",
              "osmGeoSourceFileSha256",
              "osmGeoSourceRawSha256",
            ].some((key) => Object.hasOwn(doc.fields ?? {}, key))
      )
        return null;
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
    const verifiedDuring = (e, at) =>
      iso(at) && e.verifiedAt <= at && at <= e.validUntil;
    return Object.freeze({
      forReview(doc, reviewer, mode) {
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
        const e = row.evidence;
        if (
          e.sourceProvenance === snapshotProvenance
            ? mode !== snapshotReviewMode ||
              reviewer.reviewerSubject !== e.verifierSubject ||
              !verifiedDuring(e, new Date().toISOString())
            : mode !== undefined
        )
          return null;
        return Object.freeze({ ...reviewer, evidence: e });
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
            !["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(r.reviewerRole) ||
            (e.sourceProvenance === snapshotProvenance &&
              (r.reviewerSubject !== e.verifierSubject ||
                !verifiedDuring(e, b.publishedAt)))
          )
            return null;
          // Projection never exposes verifier, evidence digests or source clocks.
          return Object.freeze({
            category: e.category,
            fileSha256: e.fileSha256,
            rawSha256: e.rawSha256,
            documentId: e.documentId,
            destinationId: e.destinationId,
            locale: key.locale,
            sourceReference: e.sourceReference,
            revision: e.revision,
            osmVersion: e.osmVersion,
            latitude: e.latitude,
            longitude: e.longitude,
            role: e.role,
            publishedAt: b.publishedAt,
          });
        };
      },
    });
  } catch {
    return null;
  }
}
