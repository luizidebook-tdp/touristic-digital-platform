import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createContentDraft } from "../../packages/content/dist/index.js";
import { isWithinV1SearchRegion } from "../../packages/search/dist/index.js";
import {
  axis,
  digest,
  inspectOsmIdentity,
  positive,
  readOsmNode,
  snapshotProvenance,
} from "./mysql-content-osm-identity.mjs";

// For the offline draft preparer only. Scope and binding come from the
// independently resolved plan. This does not issue a geographic receipt.
async function readOsmDraftFields(directory, binding, scope) {
  const b = Object.freeze({ ...binding });
  const dest = scope?.destination;
  if (
    scope?.source !== "destination-owner" ||
    dest?.modules?.map !== true ||
    dest.id !== b.destinationId ||
    !axis(dest.center?.latitude, 89) ||
    !axis(dest.center?.longitude, 180) ||
    !positive(dest.radiusMeters) ||
    dest.radiusMeters < 100 ||
    dest.radiusMeters > 100000 ||
    !isAbsolute(directory) ||
    (await realpath(directory)) !== directory ||
    directory === "/" ||
    typeof b.sourceReference !== "string" ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference) ||
    !positive(b.osmVersion) ||
    !digest(b.fileSha256) ||
    !digest(b.rawSha256)
  )
    throw Error("OSM_BINDING_INVALID");

  const n = await readOsmNode(directory, b);
  if (
    !n ||
    (Object.hasOwn(n, "provenance") && n.provenance !== snapshotProvenance) ||
    (Object.hasOwn(n, "visible") && n.visible !== true) ||
    !n.category ||
    !isWithinV1SearchRegion(
      n.lat,
      n.lon,
      dest.center.latitude,
      dest.center.longitude,
      dest.radiusMeters,
    )
  )
    throw Error("OSM_NODE_UNPROVEN");
  return Object.freeze({
    title: b.title,
    osmVersion: n.version,
    osmLatitude: n.lat,
    osmLongitude: n.lon,
    // Immutable origin binds the original capture, not a later config.
    ...(n.provenance === snapshotProvenance
      ? {
          osmGeoSourceProvenance: snapshotProvenance,
          osmGeoSourceFileSha256: b.fileSha256,
          osmGeoSourceRawSha256: b.rawSha256,
        }
      : {}),
  });
}

const selectionKeys = [
  "destinationId",
  "documentId",
  "locale",
  "osmVersion",
  "sourceReference",
];

function checkedSelection(value) {
  const s = Object.freeze({ ...value });
  if (
    !isDeepStrictEqual(Object.keys(s).sort(), selectionKeys) ||
    typeof s.documentId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(s.documentId) ||
    typeof s.destinationId !== "string" ||
    s.destinationId.length > 120 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(s.destinationId) ||
    typeof s.locale !== "string" ||
    s.locale.length > 40 ||
    !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/u.test(s.locale) ||
    Intl.getCanonicalLocales(s.locale)[0] !== s.locale ||
    typeof s.sourceReference !== "string" ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(s.sourceReference) ||
    !Number.isSafeInteger(s.osmVersion) ||
    s.osmVersion < 1
  )
    throw Error("OSM_SELECTION_INVALID");
  return s;
}

// Private dependency, never a request value. A trusted operator adapter must
// independently authorize this target, editorial identity and source digest,
// and resolve a private directory and an active owner with no legacy fallback.
async function snapshot(resolvePlan, selection) {
  if (typeof resolvePlan !== "function") throw Error("OSM_PLAN_REQUIRED");
  const plan = structuredClone(await resolvePlan(selection));
  const b = plan?.binding;
  if (
    !b ||
    selectionKeys.some((k) => b[k] !== selection[k]) ||
    !isDeepStrictEqual(
      Object.keys(b).sort(),
      [...selectionKeys, "fileSha256", "rawSha256", "title"].sort(),
    ) ||
    typeof b.title !== "string" ||
    !b.title.trim() ||
    b.title !== b.title.trim() ||
    b.title.length > 20000 ||
    typeof plan.target?.database !== "string" ||
    !plan.target.database ||
    typeof plan.target.serverUuid !== "string" ||
    !plan.target.serverUuid
  )
    throw Error("OSM_PLAN_REQUIRED");
  return plan;
}

// No CLI, credentials, writer, reviewer or publication side effects.
export async function prepareOsmDraft(input, { connection, resolvePlan }) {
  const selection = checkedSelection(input);
  const plan = await snapshot(resolvePlan, selection);
  const fields = await readOsmDraftFields(
    plan.directory,
    plan.binding,
    plan.scope,
  );
  const audit = await inspectOsmIdentity(connection, plan.target, selection);
  if (audit.index !== "installed") throw Error("OSM_INDEX_REQUIRED");
  const current = await snapshot(resolvePlan, selection);
  if (!isDeepStrictEqual(current, plan)) throw Error("OSM_PLAN_CHANGED");
  const confirmed = await readOsmDraftFields(
    current.directory,
    current.binding,
    current.scope,
  );
  if (!isDeepStrictEqual(confirmed, fields)) throw Error("OSM_PLAN_CHANGED");
  const draft = createContentDraft({
    id: selection.documentId,
    destinationId: selection.destinationId,
    kind: "place",
    locale: selection.locale,
    sourceReference: selection.sourceReference,
    createdAt: new Date().toISOString(),
    fields,
  });
  if (
    !draft ||
    draft.status !== "draft" ||
    draft.version !== 1 ||
    draft.id !== selection.documentId ||
    draft.sourceReference !== selection.sourceReference ||
    draft.destinationId !== selection.destinationId ||
    draft.locale !== selection.locale
  )
    throw Error("OSM_DRAFT_INVALID");
  return Object.freeze({ decision: "review_only", draft });
}
