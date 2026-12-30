import { shouldApplyRuntimeSchema } from "./database-schema-mode.mjs";
import { isDeepStrictEqual } from "node:util";
import {
  authorizeCapability,
  capabilitiesForRole,
  canonicalAuthRole,
} from "@touristic/auth";
import { createHash, randomUUID } from "node:crypto";
import {
  publishedRecordFromGovernedRecord,
  canonicalPlaceCategories,
  createPublicPlaceReadModel,
  normalizeBusinessProfile,
  handlePublicPlaceApiRequest,
  validatePublicPlaceDestinationScope,
  resolvePlacePresentationActions,
} from "@touristic/business";
import { createPlacePublicationService } from "@touristic/business/place-publication-governance";
import {
  applyCatalogSchema,
  createCatalogRuntime,
  publicCatalogAccess,
} from "./catalog-platform-runtime.mjs";
import {
  applyMediaPublicationSnapshotSchema,
  createMediaPublicationSnapshotRuntime,
} from "./media-publication-snapshot.mjs";
import { createFilesystemMediaStorage } from "./media-storage-runtime.mjs";
const PLACE_ID = /^[a-z0-9][a-z0-9_-]{0,159}$/u;
const DEFAULT_DESTINATION = "morro-de-sao-paulo";

function clean(value, max = 500) {
  return typeof value === "string"
    ? value.replace(/[<>]/gu, "").trim().slice(0, max)
    : "";
}

function ticketingOwnerReference(value, errorCode) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 160 ||
    value !== value.trim()
  ) {
    throw new Error(errorCode);
  }
  return value;
}

function slug(value) {
  return clean(value, 160)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 120);
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function iso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime()))
    throw new Error("PLACE_INVALID_TIMESTAMP");
  return date.toISOString();
}

function sendJson(response, status, body, headers = {}) {
  response.statusCode = status;
  for (const [key, value] of Object.entries(headers)) {
    response.setHeader(key, value);
  }
  if (status === 304) {
    response.end();
    return;
  }
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(body));
}

async function readJsonBody(request, limit = 128 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error("REQUEST_BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("INVALID_JSON");
  }
}

function placeFromRow(row, published = false) {
  const raw = parseJson(
    published ? row.published_place_json : row.editable_place_json,
    null,
  );
  if (!raw || typeof raw !== "object") return null;
  return Object.freeze(raw);
}

function revisionFromRow(row, published = false) {
  const revision = published ? row.published_revision : row.editable_revision;
  const id = published ? row.published_revision_id : row.editable_revision_id;
  const data = parseJson(
    published ? row.published_revision_json : row.editable_revision_json,
    null,
  );
  if (!revision || !id || !data) return null;
  return Object.freeze({
    id: String(id),
    revision: Number(revision),
    expectedPreviousRevision: Number(revision) > 1 ? Number(revision) - 1 : 0,
    data: Object.freeze(data),
    createdAt: iso(row.updated_at),
    createdBy: String(row.updated_by || "system"),
  });
}

function governedRecordFromRow(row) {
  const editableRevision = revisionFromRow(row, false);
  if (!editableRevision) throw new Error("PLACE_EDITABLE_REVISION_MISSING");
  return Object.freeze({
    placeId: String(row.place_id),
    businessId: String(row.business_id),
    destinationId: String(row.destination_id),
    publicationState: String(row.publication_state),
    publishedRevision: revisionFromRow(row, true),
    editableRevision,
    updatedAt: iso(row.updated_at),
  });
}

function publicRecordFromRow(row) {
  const place = placeFromRow(row, true);
  const revision = revisionFromRow(row, true);
  if (!place || !revision) return null;
  if (
    row.publication_state === "suspended" ||
    row.publication_state === "archived"
  ) {
    return null;
  }
  return Object.freeze({
    place,
    publishedRevisionId: revision.id,
    publishedRevision: revision.revision,
  });
}

function initialPlace(input, now) {
  const businessId = clean(input.businessId, 160) || slug(input.name);
  if (!PLACE_ID.test(businessId)) throw new Error("INVALID_BUSINESS_ID");
  const placeId = clean(input.placeId, 160) || `place-${businessId}`;
  if (!PLACE_ID.test(placeId)) throw new Error("INVALID_PLACE_ID");
  const destinationId = clean(input.destinationId, 160) || DEFAULT_DESTINATION;
  const categoryId = clean(input.categoryId, 160);
  if (!categoryId) throw new Error("INVALID_CATEGORY_ID");
  const name = clean(input.name, 160);
  if (!name) throw new Error("NAME_REQUIRED");

  const requestedCapabilities = Array.isArray(input.capabilities)
    ? [
        ...new Set(
          input.capabilities.map((value) => clean(value, 80)).filter(Boolean),
        ),
      ]
    : ["directions"];
  return Object.freeze({
    id: placeId,
    businessId,
    destinationId,
    name,
    slug: slug(name) || placeId,
    categoryId,
    subcategoryIds: Object.freeze([]),
    shortDescription: clean(input.shortDescription, 500),
    description: clean(input.description ?? input.shortDescription, 4000),
    location: Object.freeze({
      latitude: null,
      longitude: null,
      address: "",
      area: "",
      source: "manual",
      externalProvider: null,
      externalPlaceId: null,
      verifiedAt: null,
      verifiedBy: null,
    }),
    contact: Object.freeze({
      phone: null,
      whatsapp: null,
      email: null,
      website: null,
    }),
    openingHours: null,
    amenities: Object.freeze([]),
    tags: Object.freeze([]),
    capabilities: Object.freeze({
      enabled: Object.freeze(requestedCapabilities),
    }),
    visibility: "public",
    publicationState: "draft",
    createdAt: now,
    updatedAt: now,
  });
}

function governedDataFromPlace(place) {
  return Object.freeze({
    placeId: String(place.id),
    businessId: String(place.businessId),
    destinationId: String(place.destinationId),
    name: place.name,
    categoryId: String(place.categoryId),
    description: place.description || place.shortDescription,
    location: Object.freeze({
      latitude: place.location.latitude,
      longitude: place.location.longitude,
    }),
    capabilities: Object.freeze({
      enabled: Object.freeze([...place.capabilities.enabled]),
    }),
    visibility: place.visibility,
    openingHoursPresent: Boolean(place.openingHours),
    contactPresent: Boolean(
      place.contact.phone ||
      place.contact.whatsapp ||
      place.contact.email ||
      place.contact.website,
    ),
    menuPresent: false,
  });
}

const catalogPlaceCapabilities = Object.freeze(["products", "offers", "menu"]);

function mergeCatalogCapabilities(existing, requested) {
  if (requested === undefined) return existing;
  if (
    !Array.isArray(requested) ||
    requested.some(
      (value) =>
        typeof value !== "string" || !catalogPlaceCapabilities.includes(value),
    )
  ) {
    throw new Error("INVALID_CATALOG_CAPABILITIES");
  }
  return Object.freeze({
    ...existing,
    enabled: Object.freeze([
      ...existing.enabled.filter(
        (value) => !catalogPlaceCapabilities.includes(value),
      ),
      ...catalogPlaceCapabilities.filter((value) => requested.includes(value)),
    ]),
  });
}

function mergeProfile(place, input, now) {
  const nextName = clean(input.name, 160) || place.name;
  const tags =
    typeof input.tags === "string"
      ? input.tags
          .split(",")
          .map((value) => clean(value, 80))
          .filter(Boolean)
      : place.tags;
  const amenities =
    typeof input.amenities === "string"
      ? input.amenities
          .split(",")
          .map((value) => clean(value, 80))
          .filter(Boolean)
      : place.amenities;
  return Object.freeze({
    ...place,
    name: nextName,
    capabilities: mergeCatalogCapabilities(
      place.capabilities,
      input.catalogCapabilities,
    ),
    slug: slug(nextName) || place.slug,
    categoryId: clean(input.categoryId, 160) || place.categoryId,
    shortDescription:
      input.shortDescription === undefined
        ? place.shortDescription
        : clean(input.shortDescription, 500),
    description:
      input.description === undefined
        ? place.description
        : clean(input.description, 4000),
    tags: Object.freeze(tags),
    amenities: Object.freeze(amenities),
    updatedAt: now,
  });
}

function mergeLocation(place, input, actor, now) {
  if (
    input.latitude === null ||
    input.latitude === undefined ||
    input.latitude === "" ||
    input.longitude === null ||
    input.longitude === undefined ||
    input.longitude === ""
  ) {
    throw new Error("INVALID_PLACE_LOCATION");
  }
  const latitude = Number(input.latitude);
  const longitude = Number(input.longitude);
  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    throw new Error("INVALID_PLACE_LOCATION");
  }
  const requestedSource = clean(input.source, 32);
  const source = requestedSource || "manual";
  if (!["mapbox", "manual", "device", "imported"].includes(source)) {
    throw new Error("INVALID_PLACE_LOCATION_SOURCE");
  }
  return Object.freeze({
    ...place,
    location: Object.freeze({
      latitude,
      longitude,
      address: clean(input.address, 500),
      area: clean(input.area, 160),
      source,
      externalProvider:
        source === "manual" || source === "device"
          ? null
          : clean(input.externalProvider, 160) || null,
      externalPlaceId:
        source === "manual" || source === "device"
          ? null
          : clean(input.externalPlaceId, 240) || null,
      verifiedAt: now,
      verifiedBy: actor?.subject ?? "platform",
    }),
    updatedAt: now,
  });
}

export async function applyPlacePlatformSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_entities (
      id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      legal_name VARCHAR(240) NOT NULL,
      display_name VARCHAR(240) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  const [businessProfileColumns] = await pool.query(
    "SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS " +
      "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'business_entities' " +
      "AND COLUMN_NAME = 'profile_json' LIMIT 1",
  );
  if (!businessProfileColumns[0]?.column_name) {
    try {
      await pool.query(
        "ALTER TABLE business_entities ADD COLUMN profile_json JSON NULL AFTER display_name",
      );
    } catch (error) {
      if (error?.code !== "ER_DUP_FIELDNAME") throw error;
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_destinations (
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      destination_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (business_id, destination_id),
      CONSTRAINT fk_business_destinations_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_business_destination (destination_id, business_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_places (
      place_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      destination_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      category_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      publication_state ENUM('draft','review','published','suspended','archived') NOT NULL,
      editable_revision INT UNSIGNED NOT NULL,
      editable_revision_id VARCHAR(220) COLLATE utf8mb4_bin NOT NULL,
      editable_place_json JSON NOT NULL,
      editable_revision_json JSON NOT NULL,
      published_revision INT UNSIGNED NULL,
      published_revision_id VARCHAR(220) COLLATE utf8mb4_bin NULL,
      published_place_json JSON NULL,
      published_revision_json JSON NULL,
      published_latitude DECIMAL(10,7) NULL,
      published_longitude DECIMAL(10,7) NULL,
      updated_by VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (place_id),
      CONSTRAINT fk_business_places_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_place_business (business_id),
      KEY idx_place_public_map (
        publication_state,
        destination_id,
        category_id,
        published_latitude,
        published_longitude
      )
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_place_legacy_mappings (
      source_system VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
      source_key VARCHAR(320) COLLATE utf8mb4_bin NOT NULL,
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      place_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      destination_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      category_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (source_system, source_key),
      UNIQUE KEY uq_business_place_legacy_mapping_place (place_id),
      CONSTRAINT fk_business_place_legacy_mapping_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_business_place_legacy_mapping_place
        FOREIGN KEY (place_id) REFERENCES business_places(place_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_business_place_legacy_mapping_business (business_id),
      KEY idx_business_place_legacy_mapping_destination (destination_id, category_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_place_revision_history (
      place_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      revision INT UNSIGNED NOT NULL,
      revision_id VARCHAR(220) COLLATE utf8mb4_bin NOT NULL,
      revision_json JSON NOT NULL,
      actor_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (place_id, revision),
      UNIQUE KEY uq_place_revision_id (revision_id),
      CONSTRAINT fk_place_revision_place
        FOREIGN KEY (place_id) REFERENCES business_places(place_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

// Offline expansion only. Never executed by startup, predeploy or public reads.
// The old application keeps using its named columns. Revocation retains the key.
export const osmPlaceLinkExpansion = `ALTER TABLE business_places
  ADD COLUMN osm_provider VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN osm_reference VARCHAR(25) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN osm_link_revision INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN osm_link_proof JSON NULL,
  ADD UNIQUE KEY uq_place_osm_source (destination_id, osm_provider, osm_reference),
  ADD CONSTRAINT ck_place_osm_identity CHECK (
    (osm_link_revision = 0 AND osm_provider IS NULL AND osm_reference IS NULL AND osm_link_proof IS NULL)
    OR (osm_link_revision > 0 AND osm_provider IS NOT NULL
      AND CAST(osm_provider AS BINARY) = CAST('openstreetmap' AS BINARY)
      AND osm_reference IS NOT NULL AND osm_link_proof IS NOT NULL
      AND (CAST(osm_link_proof->>'$.destinationId' AS BINARY) <=> CAST(destination_id AS BINARY))
      AND (CAST(osm_link_proof->>'$.businessId' AS BINARY) <=> CAST(business_id AS BINARY))
      AND (CAST(osm_link_proof->>'$.placeId' AS BINARY) <=> CAST(place_id AS BINARY))
      AND (CAST(osm_link_proof->>'$.sourceReference' AS BINARY) <=> CAST(osm_reference AS BINARY)))
  )`;

// Offline only, in the same Business database as business_places. No runtime DDL.
// One definition drives DDL and strict metadata validation, including collations.
const outcomeColumns = {
  operation_sha256: "char(64) ascii_bin",
  destination_id: "varchar(120) utf8mb4_bin",
  business_id: "varchar(160) utf8mb4_bin",
  place_id: "varchar(160) utf8mb4_bin",
  actor_subject: "varchar(191) utf8mb4_bin",
  actor_role: "varchar(80) utf8mb4_bin",
  reason: "varchar(240) utf8mb4_bin",
  mode: "enum('verify','revoke') ascii_bin",
  expected_revision: "int unsigned",
  committed_revision: "int unsigned",
  editorial_revision: "bigint unsigned",
  osm_version: "bigint unsigned",
  occurred_at: "datetime(3)",
  result: "enum('success','unchanged') ascii_bin",
  entry_json: "json",
};
export const osmLinkOutcomeExpansion = `CREATE TABLE business_place_osm_link_outcomes (
${Object.entries(outcomeColumns)
  .map(
    ([name, type]) =>
      name +
      " " +
      type.replace(
        / (ascii|utf8mb4)_bin$/u,
        " CHARACTER SET $1 COLLATE $1_bin",
      ) +
      " NOT NULL",
  )
  .join(",\n")},
PRIMARY KEY (operation_sha256),
KEY idx_osm_outcome_time (occurred_at,operation_sha256)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`;

async function requireOutcomeSchema(connection) {
  const [columns] =
    await connection.query(`SELECT c.COLUMN_NAME AS name, CONCAT_WS(' ',c.COLUMN_TYPE,c.COLLATION_NAME) AS spec
    FROM information_schema.COLUMNS c JOIN information_schema.TABLES t USING(TABLE_SCHEMA,TABLE_NAME)
    WHERE c.TABLE_SCHEMA=DATABASE() AND c.TABLE_NAME='business_place_osm_link_outcomes'
    AND t.ENGINE='InnoDB' AND t.TABLE_COLLATION='utf8mb4_bin'
    AND (SELECT COUNT(*) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=c.TABLE_NAME)=3
    AND NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=c.TABLE_NAME AND
      (INDEX_TYPE<>'BTREE' OR IS_VISIBLE<>'YES' OR COLLATION<>'A' OR COLUMN_NAME IS NULL OR SUB_PART IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=c.TABLE_NAME AND CONSTRAINT_TYPE<>'PRIMARY KEY')
    AND c.IS_NULLABLE='NO' AND c.EXTRA='' AND c.COLUMN_DEFAULT IS NULL
    AND (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME=c.TABLE_NAME)=${Object.keys(outcomeColumns).length}
    AND (SELECT GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=c.TABLE_NAME AND NON_UNIQUE=0)='operation_sha256'
    AND EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME=c.TABLE_NAME AND INDEX_NAME='PRIMARY' AND COLUMN_NAME='operation_sha256' AND SUB_PART IS NULL)
    AND (SELECT GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=c.TABLE_NAME AND INDEX_NAME='idx_osm_outcome_time'
         AND SUB_PART IS NULL AND IS_VISIBLE='YES')='occurred_at,operation_sha256'`);
  if (
    !isDeepStrictEqual(
      Object.fromEntries(columns.map((c) => [c.name, c.spec])),
      outcomeColumns,
    )
  )
    throw new Error("OSM_LINK_SCHEMA_UNAVAILABLE");
}

// V1 stores the capabilities at the time of the decision. They never authorize replay.
function outcomeEntry(state, actor, reason, timestamp, actorCapabilities) {
  const {
    destinationId,
    businessId,
    placeId,
    expectedRevision,
    revision,
    operation,
    mode,
    result,
    documentId,
    locale,
    sourceReference,
    editorialRevision,
    osmVersion,
    publishedRevision,
    publishedRevisionId,
  } = state;
  const match = (s, re) => typeof s === "string" && re.test(s);
  const positive = (v) => Number.isSafeInteger(v) && v > 0;
  if (
    !match(operation, /^[a-f0-9]{64}$/u) ||
    !validOsmKey({
      provider: "openstreetmap",
      destinationId,
      sourceReference,
    }) ||
    ![businessId, placeId].every((s) => match(s, PLACE_ID)) ||
    !Array.isArray(actorCapabilities) ||
    !actorCapabilities.length ||
    actorCapabilities.length > 128 ||
    new Set(actorCapabilities).size !== actorCapabilities.length ||
    !actorCapabilities.every((c) => match(c, /^[a-z][a-z0-9_.-]{0,95}$/u)) ||
    !match(actor.subject, /^[^\s\p{Cc}]{1,191}$/u) ||
    canonicalAuthRole(actor.role) !== "PLATFORM_OWNER" ||
    !match(reason, /^[^\p{Cc}]{8,240}$/u) ||
    reason.trim() !== reason ||
    !["verify", "revoke"].includes(mode) ||
    !["success", "unchanged"].includes(result) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    expectedRevision >= 0xffffffff ||
    !positive(revision) ||
    revision !== expectedRevision + Number(result === "success") ||
    !match(documentId, /^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u) ||
    !match(locale, /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u) ||
    locale.length > 40 ||
    ![editorialRevision, osmVersion, publishedRevision].every(positive) ||
    !match(publishedRevisionId, /^[a-zA-Z0-9:_-]{1,220}$/u) ||
    iso(timestamp) !== timestamp
  )
    throw new Error("OSM_LINK_AUDIT_UNAVAILABLE");
  return {
    actorUserId: actor.subject,
    actorRole: actor.role,
    actorCapabilities,
    effectiveUserId: null,
    destinationId,
    tenantId: businessId,
    action: "control-center.places.osm-link",
    entityType: "place",
    entityId: placeId,
    reason,
    previousState: null,
    newState: {
      mode,
      destinationId,
      businessId,
      placeId,
      sourceReference,
      expectedRevision,
      documentId,
      locale,
      editorialRevision,
      osmVersion,
      publishedRevision,
      publishedRevisionId,
      operation,
      revision,
      result,
    },
    correlationId: null,
    causationId: null,
    requestId: null,
    timestamp,
    result,
  };
}
const outcomeSelect = `SELECT *, CONCAT(LEFT(DATE_FORMAT(occurred_at,'%Y-%m-%dT%H:%i:%s.%f'),23),'Z') AS utc
 FROM business_place_osm_link_outcomes`;
function readOutcome(row) {
  const entry = parseJson(row.entry_json);
  const expected = outcomeEntry(
    {
      ...entry?.newState,
      operation: row.operation_sha256,
      destinationId: row.destination_id,
      businessId: row.business_id,
      placeId: row.place_id,
      mode: row.mode,
      result: row.result,
      expectedRevision: row.expected_revision,
      revision: row.committed_revision,
      editorialRevision: Number(row.editorial_revision),
      osmVersion: Number(row.osm_version),
    },
    { subject: row.actor_subject, role: row.actor_role },
    row.reason,
    row.utc,
    entry?.actorCapabilities,
  );
  if (!isDeepStrictEqual(expected, entry))
    throw new Error("OSM_LINK_AUDIT_UNAVAILABLE");
  return { id: "business:" + row.operation_sha256, ...expected };
}

async function insertOutcome(conn, actor, reason, state) {
  const entry = outcomeEntry(
    state,
    actor,
    reason,
    new Date().toISOString(),
    capabilitiesForRole(actor.role),
  );
  const [insert] = await conn.execute(
    `INSERT INTO business_place_osm_link_outcomes
 (operation_sha256,destination_id,business_id,place_id,actor_subject,actor_role,reason,mode,
 expected_revision,committed_revision,editorial_revision,osm_version,occurred_at,result,entry_json)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      state.operation,
      state.destinationId,
      state.businessId,
      state.placeId,
      actor.subject,
      actor.role,
      reason,
      state.mode,
      state.expectedRevision,
      state.revision,
      state.editorialRevision,
      state.osmVersion,
      entry.timestamp.slice(0, 23).replace("T", " "),
      state.result,
      JSON.stringify(entry),
    ],
  );
  if (insert.affectedRows !== 1) throw new Error("OSM_LINK_AUDIT_UNAVAILABLE");
}

const validOsmKey = ({ provider, destinationId, sourceReference }) =>
  provider === "openstreetmap" &&
  typeof destinationId === "string" &&
  destinationId.length <= 120 &&
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(destinationId) &&
  typeof sourceReference === "string" &&
  /^osm:node:[1-9][0-9]{0,15}$/u.test(sourceReference);
const businessLinkQuery = `SELECT p.* FROM business_places p
 JOIN business_entities b ON b.id = p.business_id AND CAST(b.id AS BINARY)=CAST(p.business_id AS BINARY)
 JOIN business_destinations d ON d.business_id = p.business_id AND d.destination_id = p.destination_id
   AND CAST(d.business_id AS BINARY)=CAST(p.business_id AS BINARY)
   AND CAST(d.destination_id AS BINARY)=CAST(p.destination_id AS BINARY)
 WHERE CAST(p.destination_id AS BINARY) = CAST(? AS BINARY)`;

// Probe only the selected Business database. No runtime expansion or fallback DDL.
async function linkSchemaReady(connection) {
  const [rows] = await connection.query(`SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='business_places'
      AND EXTRA='' AND (COLUMN_NAME='osm_link_revision' OR COLUMN_DEFAULT IS NULL)
      AND ((COLUMN_NAME='osm_provider' AND COLUMN_TYPE='varchar(16)' AND COLLATION_NAME='ascii_bin' AND IS_NULLABLE='YES')
        OR (COLUMN_NAME='osm_reference' AND COLUMN_TYPE='varchar(25)' AND COLLATION_NAME='ascii_bin' AND IS_NULLABLE='YES')
        OR (COLUMN_NAME='osm_link_revision' AND COLUMN_TYPE='int unsigned' AND COLUMN_DEFAULT='0' AND IS_NULLABLE='NO')
        OR (COLUMN_NAME='osm_link_proof' AND DATA_TYPE='json' AND IS_NULLABLE='YES'))) = 4
    AND (SELECT GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX)
      FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME='business_places' AND INDEX_NAME='uq_place_osm_source'
      AND NON_UNIQUE=0 AND IS_VISIBLE='YES' AND INDEX_TYPE='BTREE' AND COLLATION='A')='destination_id,osm_provider,osm_reference'
    AND NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME='business_places' AND INDEX_NAME='uq_place_osm_source'
      AND (SUB_PART IS NOT NULL OR COLUMN_NAME IS NULL OR COLLATION<>'A'))
    AND EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS t
      JOIN information_schema.CHECK_CONSTRAINTS k USING(CONSTRAINT_SCHEMA,CONSTRAINT_NAME)
      WHERE t.TABLE_SCHEMA=DATABASE() AND t.TABLE_NAME='business_places'
      AND t.CONSTRAINT_NAME='ck_place_osm_identity' AND t.CONSTRAINT_TYPE='CHECK' AND t.ENFORCED='YES'
      AND SHA2(CAST(k.CHECK_CLAUSE AS BINARY),256)='7194b23a8d25ff1a64a5b0c9e740aebcfe695528685bc33eceed4b458d9d5574')
    AND EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME='business_places' AND ENGINE='InnoDB') AS link_ready`);
  return rows.length === 1 && rows[0].link_ready === 1;
}

// CHECK digest above is the MySQL 8.4.11 utf8mb4 metadata of osmPlaceLinkExpansion.
export async function verifyOsmLinkSchema(pool) {
  if (!(await linkSchemaReady(pool)))
    throw new Error("OSM_LINK_SCHEMA_UNAVAILABLE");
  await requireOutcomeSchema(pool);
}

// Explicit offline bootstrap only. Never repair partial state or discard receipts.
export async function applyOfflineOsmLinkSchema(pool) {
  const [[state]] = await pool.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME='business_places' AND COLUMN_NAME IN ('osm_provider','osm_reference','osm_link_revision','osm_link_proof'))
    OR EXISTS(SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME='business_place_osm_link_outcomes') AS installed`);
  if (state.installed === 0) {
    await pool.query(osmPlaceLinkExpansion);
    await pool.query(osmLinkOutcomeExpansion);
  }
  await verifyOsmLinkSchema(pool);
}

// Scoped owner read. Never expose the operation digest, draft, actor or raw evidence.
async function inspectOsmLink(pool, row) {
  const unavailable = () => {
    throw Error("BUSINESS_CMS_PLACE_UNAVAILABLE");
  };
  const positive = (n) => Number.isSafeInteger(n) && n > 0;
  await verifyOsmLinkSchema(pool);
  const linkRevision = row.osm_link_revision;
  if (
    !Number.isSafeInteger(linkRevision) ||
    linkRevision < 0 ||
    linkRevision > 0xffffffff
  )
    unavailable();
  let binding = null;
  if (linkRevision === 0) {
    if (
      row.osm_provider !== null ||
      row.osm_reference !== null ||
      row.osm_link_proof !== null
    )
      unavailable();
  } else {
    const pin = parseJson(row.osm_link_proof);
    if (
      !validOsmKey({
        provider: row.osm_provider,
        destinationId: row.destination_id,
        sourceReference: row.osm_reference,
      }) ||
      pin?.businessId !== row.business_id ||
      pin.placeId !== row.place_id ||
      pin.destinationId !== row.destination_id ||
      pin.sourceReference !== row.osm_reference ||
      typeof pin.active !== "boolean" ||
      typeof pin.locale !== "string" ||
      pin.locale.length > 40 ||
      !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(pin.locale) ||
      typeof pin.documentId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(pin.documentId) ||
      !positive(pin.revision) ||
      !positive(pin.osmVersion) ||
      !positive(pin.publishedRevision) ||
      typeof pin.publishedRevisionId !== "string" ||
      !/^[a-zA-Z0-9:_-]{1,220}$/u.test(pin.publishedRevisionId)
    )
      unavailable();
    binding = {
      active: pin.active,
      documentId: pin.documentId,
      locale: pin.locale,
      sourceReference: pin.sourceReference,
      osmVersion: pin.osmVersion,
      editorialRevision: pin.revision,
      publishedRevision: pin.publishedRevision,
      publishedRevisionId: pin.publishedRevisionId,
    };
  }
  const record = publicRecordFromRow(row);
  const place = record?.place,
    rev = revisionFromRow(row, true)?.data;
  const published =
    record &&
    ["published", "draft", "review"].includes(row.publication_state) &&
    positive(record.publishedRevision) &&
    place.id === row.place_id &&
    place.businessId === row.business_id &&
    place.destinationId === row.destination_id &&
    place.visibility === "public" &&
    rev?.visibility === "public" &&
    rev.placeId === place.id &&
    rev.businessId === place.businessId &&
    rev.destinationId === place.destinationId &&
    rev.categoryId === place.categoryId &&
    ["restaurants", "hotels", "beaches"].includes(place.categoryId)
      ? {
          name: place.name,
          category: place.categoryId,
          publishedRevision: record.publishedRevision,
          publishedRevisionId: record.publishedRevisionId,
        }
      : null;
  return { linkRevision, binding, published };
}

// Only server-owned ports may supply session, delegation, CSRF, step-up and audit.
// No HTTP handler or request-supplied security flags.
async function authorizeOsmLink(owner, change) {
  const { authApi, request, actor } = owner;
  const live = await authApi.resolveSession(request);
  const now = Math.floor(Date.now() / 1000);
  const step = live && owner.stepUpContext(request, live);
  if (
    !live?.subject ||
    !live.sessionId ||
    actor?.subject !== live.subject ||
    actor.sessionId !== live.sessionId ||
    actor.role !== live.role ||
    !Number.isSafeInteger(live.expiresAt) ||
    live.expiresAt <= now ||
    typeof owner.reason !== "string" ||
    owner.reason.trim().length < 8 ||
    owner.reason.length > 240 ||
    typeof owner.operation !== "string" ||
    !/^[0-9a-f]{64}$/u.test(owner.operation) ||
    canonicalAuthRole(live.role) !== "PLATFORM_OWNER" ||
    !["system.manage", "business.update", "content.manage"].every(
      (capability) =>
        authorizeCapability(live, capability, { mutation: true }).allowed,
    ) ||
    owner.delegated(request, live) !== false ||
    authApi.authorizeMutation(request, live)?.allowed !== true ||
    !step?.stepUpId ||
    step.method !== "password" ||
    !Number.isSafeInteger(step.issuedAt) ||
    step.issuedAt > now ||
    !Number.isSafeInteger(step.expiresAt) ||
    step.expiresAt <= now ||
    step.expiresAt > Math.min(live.expiresAt, step.issuedAt + 600) ||
    owner.auditStore?.durability() !== "mysql-append-only" ||
    (change &&
      (await owner.audit(request, live, {
        action: "control-center.places.osm-link.authorized",
        result: "attempt",
        entityType: "place",
        entityId: change.placeId,
        reason: owner.reason,
        newState: change,
      })) !== true) ||
    step.expiresAt <= Math.floor(Date.now() / 1000)
  )
    throw new Error("OSM_LINK_FORBIDDEN");
  return live;
}

// A private, request-scoped repository. No writes from a source or public read.
export function createOsmPlaceLinks({
  trustedScope,
  pool,
  content,
  resolveDestination,
  resolveEditorialSource,
  owner,
}) {
  const scopeId =
    validatePublicPlaceDestinationScope(trustedScope).destinationId;
  async function readGroup(scope, locale, requested) {
    const destinationId = scopeId;
    const source = await resolveEditorialSource({ destinationId, locale });
    if (!source) return new Map();
    const { openEditorialEvidence } =
      await import("./content-osm-evidence.mjs");
    const reader = await openEditorialEvidence(
      source.directory,
      source.bindings,
      scope,
    );
    const verify = reader?.forMap({
      west: -180,
      east: 180,
      south: -90,
      north: 90,
    });
    if (!verify) return new Map();
    const proofs = new Map();
    let complete;
    // The repository validates duplicates across all states before pagination.
    // versionOf receives the entire validated projection only when paginated.
    const page = await content.listPublishedOsmPoints(
      { destinationId, locale, limit: 100 },
      (key, doc) => {
        if (requested.get(key.sourceReference) !== key.revision) return null;
        const value = verify(key, doc);
        if (value) proofs.set(key.sourceReference, value);
        return value;
      },
      Date.now(),
      (items) => {
        complete = items;
        return createHash("sha256").update(JSON.stringify(items)).digest("hex");
      },
    );
    if (!page || (page.nextCursor != null && !complete)) return new Map();
    return new Map(
      (complete ?? page.items).map((point) => [
        point.sourceReference,
        { point, verified: proofs.get(point.sourceReference) },
      ]),
    );
  }
  async function proof(input, row, batch) {
    const {
      destinationId,
      sourceReference,
      locale,
      osmVersion,
      editorialRevision,
    } = input;
    if (
      !row ||
      !["published", "draft", "review"].includes(row.publication_state) ||
      row.destination_id !== destinationId ||
      typeof locale !== "string" ||
      !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale) ||
      locale.length > 40 ||
      !Number.isSafeInteger(osmVersion) ||
      !Number.isSafeInteger(editorialRevision)
    )
      return null;
    const place = placeFromRow(row, true);
    const record = publishedRecordFromGovernedRecord(
      governedRecordFromRow(row),
      place,
    );
    const revision = revisionFromRow(row, true)?.data;
    if (
      !record ||
      place.id !== row.place_id ||
      place.businessId !== row.business_id ||
      place.destinationId !== destinationId ||
      place.visibility !== "public" ||
      revision?.visibility !== "public" ||
      revision.placeId !== place.id ||
      revision.businessId !== place.businessId ||
      revision.destinationId !== destinationId ||
      revision.categoryId !== place.categoryId ||
      !Number.isFinite(place.location?.latitude) ||
      !Number.isFinite(place.location?.longitude)
    )
      return null;
    const { isWithinV1SearchRegion } =
      await import("../../../packages/search/dist/index.js");
    const scope = batch?.scope ?? (await resolveDestination(destinationId));
    const d = scope?.destination;
    if (
      scope?.source !== "destination-owner" ||
      d?.id !== destinationId ||
      d.modules?.map !== true ||
      !isWithinV1SearchRegion(
        place.location.latitude,
        place.location.longitude,
        d.center?.latitude,
        d.center?.longitude,
        d.radiusMeters,
      )
    )
      return null;
    const group =
      batch?.group ??
      (await readGroup(
        scope,
        locale,
        new Map([[sourceReference, editorialRevision]]),
      ));
    const { point, verified } = group.get(sourceReference) ?? {};
    if (
      !verified ||
      !point ||
      point.sourceReference !== sourceReference ||
      point.category !== place.categoryId ||
      point.osmVersion !== osmVersion ||
      point.revision !== editorialRevision ||
      point.destinationId !== destinationId ||
      point.locale !== locale ||
      (!batch &&
        !isDeepStrictEqual(await resolveDestination(destinationId), scope))
    )
      return null;
    return Object.freeze({
      ...verified,
      placeId: place.id,
      businessId: place.businessId,
      publishedRevision: record.publishedRevision,
      publishedRevisionId: record.publishedRevisionId,
      active: true,
    });
  }

  return Object.freeze({
    // Map page only. The server owns both the initial rows and the scope.
    async resolvePage(rows) {
      const groups = new Map(),
        candidates = new Map(),
        refs = new Set();
      try {
        for (const row of rows) {
          const saved = parseJson(row.osm_link_proof);
          if (
            saved?.active !== true ||
            row.destination_id !== scopeId ||
            !Number.isSafeInteger(row.osm_link_revision) ||
            row.osm_link_revision < 1 ||
            row.osm_provider !== "openstreetmap" ||
            row.osm_reference !== saved.sourceReference ||
            !validOsmKey({
              provider: row.osm_provider,
              destinationId: scopeId,
              sourceReference: row.osm_reference,
            }) ||
            typeof saved.locale !== "string" ||
            saved.locale.length > 40 ||
            !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(saved.locale)
          )
            continue;
          if (refs.has(row.osm_reference)) return new Map();
          refs.add(row.osm_reference);
          if (!groups.has(saved.locale)) groups.set(saved.locale, new Map());
          groups.get(saved.locale).set(row.osm_reference, { row, saved });
        }
        // Bound the request to the supported number of editorial languages.
        if (!groups.size || groups.size > 4 || !(await linkSchemaReady(pool)))
          return new Map();
        const scope = await resolveDestination(scopeId);
        if (
          scope?.source !== "destination-owner" ||
          scope.destination?.id !== scopeId ||
          scope.destination.modules?.map !== true
        )
          return new Map();
        for (const [locale, entries] of groups) {
          const requested = new Map(
            [...entries].map(([ref, { saved }]) => [ref, saved.revision]),
          );
          const group = await readGroup(scope, locale, requested);
          for (const [sourceReference, { row, saved }] of entries) {
            const pinned = { ...saved };
            delete pinned.operation;
            const verified = await proof(
              {
                destinationId: scopeId,
                sourceReference,
                locale,
                osmVersion: pinned.osmVersion,
                editorialRevision: pinned.revision,
              },
              row,
              { scope, group },
            );
            if (!verified || !isDeepStrictEqual(verified, pinned)) continue;
            const title = group.get(sourceReference)?.point?.fields?.title;
            candidates.set(row.place_id, {
              row,
              identity: Object.freeze({
                destinationId: scopeId,
                provider: "openstreetmap",
                sourceReference,
                osmVersion: pinned.osmVersion,
                publishedRevision: row.published_revision,
                linkRevision: row.osm_link_revision,
                ...(typeof title === "string" &&
                title.trim() &&
                title.length <= 160
                  ? { alias: title.trim() }
                  : {}),
              }),
            });
          }
        }
        if (!candidates.size) return new Map();
        const ids = [...candidates.keys()];
        const [fresh] = await pool.execute(
          businessLinkQuery +
            " AND p.place_id IN (" +
            ids.map(() => "?").join(",") +
            ")",
          [scopeId, ...ids],
        );
        if (!isDeepStrictEqual(await resolveDestination(scopeId), scope))
          return new Map();
        const links = new Map();
        for (const row of fresh) {
          const candidate = candidates.get(row.place_id);
          if (candidate && isDeepStrictEqual(candidate.row, row))
            links.set(row.place_id, candidate.identity);
        }
        return links;
      } catch {
        // An optional identity failure must not suppress an independent source.
        return new Map();
      }
    },
    async resolve(input) {
      const key = Object.freeze({ ...input });
      if (!validOsmKey(key) || scopeId !== key.destinationId) return null;
      if (!(await linkSchemaReady(pool))) return null;
      const [rows] = await pool.execute(
        businessLinkQuery +
          " AND p.destination_id=? AND p.osm_provider=? AND p.osm_reference=? AND CAST(p.osm_provider AS BINARY) = CAST(? AS BINARY) AND CAST(p.osm_reference AS BINARY) = CAST(? AS BINARY) LIMIT 2",
        [
          key.destinationId,
          key.destinationId,
          key.provider,
          key.sourceReference,
          key.provider,
          key.sourceReference,
        ],
      );
      const row = rows[0];
      const saved = parseJson(row?.osm_link_proof);
      if (
        rows.length !== 1 ||
        saved?.active !== true ||
        row.osm_provider !== key.provider ||
        row.osm_reference !== key.sourceReference ||
        !Number.isSafeInteger(row.osm_link_revision) ||
        row.osm_link_revision < 1 ||
        saved.sourceReference !== key.sourceReference
      )
        return null;
      // Locale belongs to the reviewed source. A viewer cannot supply or change the pin.
      const { operation, ...pinned } = saved;
      const verified = await proof(
        {
          destinationId: key.destinationId,
          sourceReference: key.sourceReference,
          locale: pinned.locale,
          editorialRevision: pinned.revision,
          osmVersion: pinned.osmVersion,
        },
        row,
      );
      if (!verified || !isDeepStrictEqual(verified, pinned)) return null;
      // Fence a revocation or republication during evidence I/O.
      const [fresh] = await pool.execute(
        businessLinkQuery +
          " AND p.place_id=? AND CAST(p.place_id AS BINARY) = CAST(? AS BINARY) AND CAST(p.business_id AS BINARY) = CAST(? AS BINARY) AND p.osm_link_revision = ? AND p.published_revision = ? AND CAST(p.published_revision_id AS BINARY) = CAST(? AS BINARY) AND p.publication_state IN ('published','draft','review')",
        [
          key.destinationId,
          row.place_id,
          row.place_id,
          row.business_id,
          row.osm_link_revision,
          row.published_revision,
          row.published_revision_id,
        ],
      );
      if (fresh.length !== 1 || !isDeepStrictEqual(fresh[0], row)) return null;
      return Object.freeze({
        placeId: row.place_id,
        publishedRevision: row.published_revision,
        linkRevision: row.osm_link_revision,
      });
    },
    async change(input) {
      if (!owner) throw new Error("OSM_LINK_FORBIDDEN");
      const key = Object.freeze({ ...input });
      const {
        destinationId,
        businessId,
        placeId,
        sourceReference,
        expectedRevision,
        mode,
      } = key;
      if (
        !validOsmKey(key) ||
        destinationId !== scopeId ||
        ![placeId, businessId].every(
          (v) => typeof v === "string" && PLACE_ID.test(v),
        ) ||
        !["verify", "revoke"].includes(mode) ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 ||
        expectedRevision >= 0xffffffff
      )
        throw new Error("OSM_LINK_INVALID");
      const conn = await pool.getConnection();
      let uncertain = false;
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute(
          businessLinkQuery +
            " AND p.place_id = ? AND CAST(p.place_id AS BINARY) = CAST(? AS BINARY) AND CAST(p.business_id AS BINARY) = CAST(? AS BINARY) FOR UPDATE",
          [destinationId, placeId, placeId, businessId],
        );
        const row = rows[0];
        if (!(await linkSchemaReady(conn)))
          throw new Error("OSM_LINK_SCHEMA_UNAVAILABLE");
        const previous = { ...parseJson(row?.osm_link_proof) };
        delete previous.operation;
        if (
          rows.length !== 1 ||
          row.destination_id !== destinationId ||
          row.place_id !== placeId ||
          row.business_id !== businessId ||
          (row.osm_link_revision !== 0 &&
            (row.osm_reference !== sourceReference ||
              row.osm_provider !== key.provider ||
              previous.destinationId !== destinationId ||
              previous.businessId !== businessId ||
              previous.placeId !== placeId ||
              previous.sourceReference !== sourceReference ||
              previous.locale !== key.locale ||
              previous.documentId !== key.documentId))
        )
          throw new Error("OSM_LINK_CONFLICT");
        const actor = await authorizeOsmLink(owner);
        // The row lock serializes same-place contenders. Read the immutable
        // receipt before CAS, even after a later operation or replay TTL expiry.
        const [records] = await conn.query(
          outcomeSelect + " WHERE operation_sha256=?",
          [owner.operation],
        );
        await requireOutcomeSchema(conn);
        if (records.length) {
          const entry = readOutcome(records[0]);
          const state = entry.newState;
          if (
            records.length !== 1 ||
            state.operation !== owner.operation ||
            entry.actorUserId !== actor.subject ||
            entry.actorRole !== actor.role ||
            entry.reason !== owner.reason ||
            state.revision > row.osm_link_revision ||
            ![
              "mode",
              "destinationId",
              "businessId",
              "placeId",
              "expectedRevision",
              "sourceReference",
              "locale",
              "documentId",
              ...(mode === "verify"
                ? [
                    "publishedRevision",
                    "publishedRevisionId",
                    "osmVersion",
                    "editorialRevision",
                  ]
                : []),
            ].every((k) => state[k] === key[k])
          )
            throw new Error("OSM_LINK_CONFLICT");
          await authorizeOsmLink(owner);
          await conn.rollback();
          return state.revision;
        }
        if (owner.readbackOnly || row.osm_link_revision !== expectedRevision)
          throw new Error("OSM_LINK_CONFLICT");
        const next =
          mode === "verify"
            ? await proof(key, row)
            : row.osm_link_revision > 0
              ? { ...previous, active: false }
              : null;
        if (
          !next ||
          next.documentId !== key.documentId ||
          (mode === "verify" &&
            (next.publishedRevision !== key.publishedRevision ||
              next.publishedRevisionId !== key.publishedRevisionId ||
              next.revision !== key.editorialRevision ||
              next.osmVersion !== key.osmVersion))
        )
          throw new Error("OSM_LINK_UNVERIFIED");
        const noChange = isDeepStrictEqual(next, previous);
        const change = Object.freeze({
          mode,
          destinationId,
          businessId,
          placeId,
          sourceReference,
          expectedRevision,
          documentId: next.documentId,
          locale: next.locale,
          editorialRevision: next.revision,
          osmVersion: next.osmVersion,
          publishedRevision: next.publishedRevision,
          publishedRevisionId: next.publishedRevisionId,
          operation: owner.operation,
        });
        await authorizeOsmLink(owner, change);
        const live = await authorizeOsmLink(owner);
        const revision = noChange
          ? row.osm_link_revision
          : expectedRevision + 1;
        if (!noChange) {
          const [result] = await conn.execute(
            `UPDATE business_places
          SET osm_provider=COALESCE(osm_provider,?),osm_reference=COALESCE(osm_reference,?),
              osm_link_revision=osm_link_revision+1,osm_link_proof=?
          WHERE place_id=? AND CAST(destination_id AS BINARY)=CAST(? AS BINARY)
            AND CAST(business_id AS BINARY)=CAST(? AS BINARY) AND CAST(place_id AS BINARY)=CAST(? AS BINARY)
            AND osm_link_revision=? AND (osm_reference IS NULL OR CAST(osm_reference AS BINARY)=CAST(? AS BINARY))`,
            [
              key.provider,
              sourceReference,
              JSON.stringify({ ...next, operation: owner.operation }),
              placeId,
              destinationId,
              businessId,
              placeId,
              expectedRevision,
              sourceReference,
            ],
          );
          if (result.affectedRows !== 1) throw new Error("OSM_LINK_CONFLICT");
        }
        await insertOutcome(conn, live, owner.reason, {
          ...change,
          revision,
          result: noChange ? "unchanged" : "success",
        });
        await authorizeOsmLink(owner);
        uncertain = true;
        await conn.commit();
        uncertain = false;
        return revision;
      } catch (error) {
        if (uncertain) {
          conn.destroy();
          throw new Error("OSM_LINK_COMMIT_UNKNOWN");
        }
        try {
          await conn.rollback();
        } catch {
          uncertain = true;
          conn.destroy();
          throw new Error("OSM_LINK_UNAVAILABLE");
        }
        if (error.code === "ER_DUP_ENTRY") throw new Error("OSM_LINK_CONFLICT");
        throw error;
      } finally {
        if (!uncertain) conn.release();
      }
    },
  });
}

function createGovernanceRepository(pool) {
  async function getRow(placeId, connection = pool) {
    const [rows] = await connection.execute(
      `SELECT * FROM business_places WHERE place_id = ? LIMIT 1`,
      [placeId],
    );
    return rows[0] ?? null;
  }

  return Object.freeze({
    async get(placeId) {
      const row = await getRow(placeId);
      return row ? governedRecordFromRow(row) : null;
    },

    async saveDraft(record, expectedRevision) {
      const place = parseJson(record.editableRevision.data.__place, null);
      const effectivePlace =
        place ??
        Object.freeze({
          ...(await (async () => {
            const row = await getRow(record.placeId);
            return placeFromRow(row, false);
          })()),
          name: record.editableRevision.data.name,
          categoryId: record.editableRevision.data.categoryId,
          description: record.editableRevision.data.description,
          capabilities: record.editableRevision.data.capabilities,
          visibility: record.editableRevision.data.visibility,
          location: {
            ...(await (async () => {
              const row = await getRow(record.placeId);
              return placeFromRow(row, false)?.location ?? {};
            })()),
            ...record.editableRevision.data.location,
          },
          updatedAt: record.updatedAt,
        });

      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [result] = await connection.execute(
          `UPDATE business_places
            SET category_id = ?,
                publication_state = ?,
                editable_revision = ?,
                editable_revision_id = ?,
                editable_place_json = ?,
                editable_revision_json = ?,
                updated_by = ?,
                updated_at = ?
          WHERE place_id = ? AND editable_revision = ?`,
          [
            record.editableRevision.data.categoryId,
            record.publicationState,
            record.editableRevision.revision,
            record.editableRevision.id,
            JSON.stringify(effectivePlace),
            JSON.stringify(record.editableRevision.data),
            record.editableRevision.createdBy,
            new Date(record.updatedAt),
            record.placeId,
            expectedRevision,
          ],
        );
        if (result.affectedRows !== 1)
          throw new Error("PLACE_PUBLICATION_STALE_REVISION");
        await connection.execute(
          `INSERT INTO business_place_revision_history
          (place_id, revision, revision_id, revision_json, actor_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
          [
            record.placeId,
            record.editableRevision.revision,
            record.editableRevision.id,
            JSON.stringify(record.editableRevision.data),
            record.editableRevision.createdBy,
            new Date(record.editableRevision.createdAt),
          ],
        );
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
      const row = await getRow(record.placeId);
      return governedRecordFromRow(row);
    },

    async publishAtomically({ placeId, expectedRevision, next }) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const row = await getRow(placeId, connection);
        if (!row || Number(row.editable_revision) !== expectedRevision) {
          throw new Error("PLACE_PUBLICATION_STALE_REVISION");
        }
        const editablePlace = placeFromRow(row, false);
        if (!editablePlace) throw new Error("PLACE_EDITABLE_STATE_INVALID");
        const latitude = editablePlace.location?.latitude ?? null;
        const longitude = editablePlace.location?.longitude ?? null;
        const [result] = await connection.execute(
          `UPDATE business_places
              SET publication_state = 'published',
                  published_revision = editable_revision,
                  published_revision_id = editable_revision_id,
                  published_place_json = editable_place_json,
                  published_revision_json = editable_revision_json,
                  published_latitude = ?,
                  published_longitude = ?,
                  updated_by = ?,
                  updated_at = ?
            WHERE place_id = ? AND editable_revision = ?`,
          [
            latitude,
            longitude,
            next.editableRevision.createdBy,
            new Date(next.updatedAt),
            placeId,
            expectedRevision,
          ],
        );
        if (result.affectedRows !== 1) {
          throw new Error("PLACE_PUBLICATION_STALE_REVISION");
        }
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
      return governedRecordFromRow(await getRow(placeId));
    },

    async setState(placeId, state, expectedRevision) {
      const [result] = await pool.execute(
        `UPDATE business_places
            SET publication_state = ?, updated_at = CURRENT_TIMESTAMP(3)
          WHERE place_id = ? AND editable_revision = ?`,
        [state, placeId, expectedRevision],
      );
      if (result.affectedRows !== 1)
        throw new Error("PLACE_PUBLICATION_STALE_REVISION");
      return governedRecordFromRow(await getRow(placeId));
    },
  });
}

function createPublicRepository(pool, links) {
  return Object.freeze({
    async listPublished({ destinationId, bbox, category, limit, cursor }) {
      const params = [
        destinationId,
        bbox.south,
        bbox.north,
        bbox.west,
        bbox.east,
      ];
      const clauses = [
        "published_revision IS NOT NULL",
        "publication_state NOT IN ('suspended', 'archived')",
        "published_place_json IS NOT NULL",
        "destination_id = ?",
        "published_latitude BETWEEN ? AND ?",
        "published_longitude BETWEEN ? AND ?",
      ];
      if (category) {
        clauses.push("category_id = ?");
        params.push(category);
      }
      if (cursor) {
        clauses.push("place_id > ?");
        params.push(cursor);
      }
      const boundedLimit = Math.max(1, Math.min(1001, Number(limit) + 1));
      const [rows] = await pool.execute(
        `SELECT * FROM business_places
          WHERE ${clauses.join(" AND ")}
          ORDER BY place_id ASC
          LIMIT ${boundedLimit}`,
        params,
      );
      const sliced = rows.slice(0, limit);
      const identities = await links?.resolvePage(sliced);
      const items = sliced
        .map((row) => {
          const record = publicRecordFromRow(row);
          const osmIdentity = identities?.get(row.place_id);
          return record && osmIdentity
            ? Object.freeze({ ...record, osmIdentity })
            : record;
        })
        .filter(Boolean);
      return Object.freeze({
        items: Object.freeze(items),
        nextCursor:
          rows.length > limit ? String(sliced.at(-1)?.place_id ?? "") : null,
      });
    },

    async getPublished(placeId, ...scopeArgs) {
      const scope = scopeArgs.length
        ? validatePublicPlaceDestinationScope(scopeArgs[0])
        : null;
      const [rows] = await pool.execute(
        `SELECT * FROM business_places
          WHERE place_id = ?${scope ? " AND destination_id = ?" : ""} AND published_revision IS NOT NULL
            AND publication_state NOT IN ('suspended', 'archived')
          LIMIT 1`,
        scope ? [String(placeId), scope.destinationId] : [String(placeId)],
      );
      return rows[0] ? publicRecordFromRow(rows[0]) : null;
    },
  });
}

function createMediaPort(mediaPublicationSnapshots) {
  return Object.freeze({
    async getPublishedMedia(place, publishedRevision) {
      return mediaPublicationSnapshots.getPublishedMedia(
        place,
        publishedRevision,
      );
    },
  });
}
const bookingActions = new Set([
  "tickets",
  "booking",
  "tourBooking",
  "transportBooking",
  "tableReservation",
]);

export function createActionPort(
  catalogRuntime,
  actionFactsProvider,
  destination = null,
) {
  return Object.freeze({
    async resolvePublicActions({
      place,
      businessId,
      media,
      commerce,
      locale,
      publishedRevision = null,
    }) {
      const catalogContext = catalogRuntime
        ? await catalogRuntime.listActionContext(
            {
              id: place.id,
              businessId,
              destinationId: place.destinationId,
              categoryId: place.categoryId,
              capabilities: place.capabilities,
            },
            publishedRevision,
          )
        : { products: [], offers: [], menus: [] };
      const modules =
        destination?.id && destination.id === place.destinationId
          ? destination.modules
          : null;
      const booking = modules?.marketplace === true && modules.booking === true;
      const tickets = booking && modules.payments === true;
      const enabled = place.capabilities.filter((id) =>
        id === "tickets" ? tickets : booking || !bookingActions.has(id),
      );
      const inventory =
        enabled.includes("tickets") &&
        catalogContext.offers.length &&
        actionFactsProvider?.actionFactsForOffers
          ? await actionFactsProvider.actionFactsForOffers({
              businessId,
              offerIds: catalogContext.offers.map((offer) => String(offer.id)),
            })
          : [];
      const localeKey = ["pt", "en", "es", "he"].includes(
        String(locale).slice(0, 2),
      )
        ? String(locale).slice(0, 2)
        : "pt";
      const categoryKey = canonicalPlaceCategories.includes(place.categoryId)
        ? place.categoryId
        : "attractions";
      const resolved = resolvePlacePresentationActions({
        place: {
          id: place.id,
          businessId,
          destinationId: place.destinationId,
          categoryId: place.categoryId,
          capabilities: { enabled },
          location: {
            latitude: place.location.latitude,
            longitude: place.location.longitude,
          },
          contact: place.contact,
          description: place.description,
        },
        category: {
          id: place.categoryId,
          key: categoryKey,
          active: true,
        },
        locale: localeKey,
        now: new Date().toISOString(),
        products: catalogContext.products,
        offers: catalogContext.offers,
        menus: catalogContext.menus,
        inventory,
        media: { galleryAvailable: Boolean(media?.gallery?.length) },
        providers: {},
      });
      return Object.freeze({
        placeId: resolved.placeId,
        businessId: String(resolved.businessId),
        destinationId: String(resolved.destinationId),
        primaryAction: resolved.primaryAction,
        secondaryActions: resolved.secondaryActions,
      });
    },
  });
}

export function createPublicCommercePorts(
  catalog,
  actionFactsProvider,
  destination,
  scoped = true,
) {
  const ownerArgs = scoped ? [destination] : [];
  const visible = (place) => {
    if (!scoped) return place.destinationId === DEFAULT_DESTINATION;
    const { commercial, editorial } = publicCatalogAccess(place, destination);
    return commercial || editorial;
  };
  return {
    commerce: Object.freeze({
      async getPublicCommerce(place, revision) {
        return visible(place)
          ? catalog.getPublicCommerce(place, revision, ...ownerArgs)
          : { products: [], offers: [], menu: null };
      },
    }),
    actions: createActionPort(
      {
        async listActionContext(place, revision) {
          return visible(place)
            ? catalog.listActionContext(place, revision, ...ownerArgs)
            : { products: [], offers: [], menus: [] };
        },
      },
      actionFactsProvider,
      destination,
    ),
  };
}

function createCatalog(mediaRepository) {
  return Object.freeze({
    async hasActiveCategory(categoryId) {
      return canonicalPlaceCategories.includes(categoryId);
    },
    async mediaBelongsToBusiness(businessId, mediaId) {
      if (!mediaRepository) return false;
      const asset = await mediaRepository.getAsset(mediaId);
      return Boolean(asset && asset.businessId === businessId);
    },
    async capabilityIsSupported(_categoryId, capability) {
      return [
        "directions",
        "photos",
        "menu",
        "tableReservation",
        "tickets",
        "booking",
        "whatsapp",
        "call",
        "website",
        "products",
        "offers",
        "tourBooking",
        "transportBooking",
      ].includes(capability);
    },
  });
}

function createAuditPort(platformOperations) {
  return Object.freeze({
    async record(event) {
      platformOperations?.emit?.({
        kind: "audit",
        name: "place.publication",
        severity: event.result === "success" ? "info" : "warn",
        correlationId: event.correlationId,
        attributes: event,
      });
    },
  });
}

export function createPlacePlatformRuntime({
  authApi,
  getEnvironmentValue = (key) => process.env[key] ?? "",
  platformOperations,
  poolFactory = null,
  actionFactsProvider = null,
  resolveScopedDestination = null,
  osmLinkReader = null,
} = {}) {
  let pool = null;
  let mediaPool = null;
  let mediaRepository = null;
  let mediaStorage = null;
  let mediaService = null;
  let mediaPublicationSnapshots = null;
  let governanceRepository = null;
  let publicationService = null;
  let catalogRuntime = null;
  let readModel = null;
  let ready = false;
  let reason = "PLACE_PLATFORM_NOT_STARTED";

  const requireLinks =
    !shouldApplyRuntimeSchema() ||
    ["morro-digital-v2-staging", "morro-digital-v2"].includes(
      getEnvironmentValue("RENDER_SERVICE_NAME"),
    );
  async function start() {
    const databaseUrl = String(
      getEnvironmentValue("BUSINESS_DATABASE_URL") || "",
    ).trim();
    if (!databaseUrl) {
      reason = "BUSINESS_DATABASE_URL_REQUIRED";
      return false;
    }
    try {
      let effectivePoolFactory = poolFactory;
      let MediaRepository = null;
      if (!effectivePoolFactory) {
        const contentServer = await import("@touristic/content-server");
        effectivePoolFactory = contentServer.createMySqlPool;
        MediaRepository = contentServer.MySqlPlaceMediaRepository;
      }

      pool = effectivePoolFactory(databaseUrl, {
        connectionLimit: Number(
          getEnvironmentValue("BUSINESS_DATABASE_POOL_SIZE") || 6,
        ),
        errorPrefix: "BUSINESS_DATABASE",
      });
      if (requireLinks) await verifyOsmLinkSchema(pool);
      if (shouldApplyRuntimeSchema()) {
        await applyPlacePlatformSchema(pool);
        await applyCatalogSchema(pool);
        await applyMediaPublicationSnapshotSchema(pool);
      }
      governanceRepository = createGovernanceRepository(pool);
      catalogRuntime = createCatalogRuntime(pool, actionFactsProvider);
      await catalogRuntime.backfillPublishedSnapshots();

      const contentUrl = String(
        getEnvironmentValue("CONTENT_DATABASE_URL") || "",
      ).trim();
      if (contentUrl) {
        if (!MediaRepository) {
          const contentServer = await import("@touristic/content-server");
          MediaRepository = contentServer.MySqlPlaceMediaRepository;
        }
        mediaPool = effectivePoolFactory(contentUrl, {
          connectionLimit: Number(
            getEnvironmentValue("CONTENT_DATABASE_POOL_SIZE") || 6,
          ),
          errorPrefix: "CONTENT_DATABASE",
        });
        mediaRepository = new MediaRepository(mediaPool);
        const mediaStorageBasePath = String(
          getEnvironmentValue("MEDIA_STORAGE_BASE_PATH") || "",
        ).trim();
        if (mediaStorageBasePath) {
          const { createPlaceMediaService } =
            await import("@touristic/content/place-media");
          mediaStorage = createFilesystemMediaStorage({
            basePath: mediaStorageBasePath,
            publicPrefix: "/media",
          });
          mediaService = createPlaceMediaService({
            repository: mediaRepository,
            storage: mediaStorage,
            now: () => new Date().toISOString(),
            createMediaId: () => `media-${randomUUID()}`,
          });
        }
      }

      mediaPublicationSnapshots = createMediaPublicationSnapshotRuntime({
        pool,
        mediaRepository,
      });
      await mediaPublicationSnapshots.backfillPublishedSnapshots();

      publicationService = createPlacePublicationService(
        governanceRepository,
        createCatalog(mediaRepository),
        createAuditPort(platformOperations),
      );

      readModel = (destination, scoped, reader) =>
        createPublicPlaceReadModel({
          repository: createPublicRepository(
            pool,
            scoped && destination?.modules?.map === true && osmLinkReader
              ? createOsmPlaceLinks({
                  trustedScope: { destinationId: destination.id },
                  pool,
                  content: osmLinkReader,
                  resolveEditorialSource: osmLinkReader.resolveEditorialSource,
                  resolveDestination: async (id) => ({
                    source: "destination-owner",
                    destination: await resolveScopedDestination(id),
                  }),
                })
              : null,
          ),
          media: createMediaPort(mediaPublicationSnapshots),
          ...createPublicCommercePorts(
            reader ? createCatalogRuntime(pool, reader) : catalogRuntime,
            actionFactsProvider,
            destination,
            scoped,
          ),
        });
      ready = true;
      reason = "place-platform-ready";
      return true;
    } catch (error) {
      ready = false;
      reason = clean(
        error instanceof Error ? error.message : "PLACE_PLATFORM_START_FAILED",
        160,
      );
      return false;
    }
  }

  async function stop() {
    ready = false;
    await Promise.allSettled([
      pool?.end?.(),
      mediaPool && mediaPool !== pool ? mediaPool.end?.() : Promise.resolve(),
    ]);
  }

  function readinessCheck() {
    return {
      status: ready ? "pass" : "fail",
      critical: requireLinks,
      detail: reason,
    };
  }

  function assertReady() {
    if (
      !ready ||
      !pool ||
      !governanceRepository ||
      !publicationService ||
      !mediaPublicationSnapshots
    ) {
      throw new Error("PLACE_PLATFORM_UNAVAILABLE");
    }
  }

  async function handleMedia(request, response, requestUrl) {
    if (!mediaStorage) return false;
    return mediaStorage.handlePublic(request, response, requestUrl);
  }

  async function handlePublic(request, response, requestUrl, ...scopeArgs) {
    if (!ready || !readModel) {
      sendJson(
        response,
        503,
        { error: "PLACE_PLATFORM_UNAVAILABLE" },
        { "Cache-Control": "no-store" },
      );
      return true;
    }
    let trusted = null;
    if (scopeArgs.length) {
      try {
        trusted = validatePublicPlaceDestinationScope(scopeArgs[0]);
      } catch {
        sendJson(
          response,
          404,
          { error: "PLACE_NOT_FOUND" },
          { "Cache-Control": "no-store" },
        );
        return true;
      }
    }
    const query = Object.fromEntries(requestUrl.searchParams.entries());
    // Only server scope can select an owner projection. Never use query flags.
    const projected =
      trusted && resolveScopedDestination
        ? await resolveScopedDestination(trusted.destinationId)
        : null;
    const model = readModel(
      trusted && projected?.id === trusted.destinationId ? projected : null,
      trusted !== null,
    );
    const result = await handlePublicPlaceApiRequest(model, {
      ...(trusted ? { trustedDestinationId: trusted.destinationId } : {}),
      method: request.method || "GET",
      pathname: requestUrl.pathname,
      query,
      headers: {
        "if-none-match": request.headers?.["if-none-match"],
      },
      locale: requestUrl.searchParams.get("locale") || "pt-BR",
    });
    if (!result) return false;
    sendJson(response, result.status, result.body, result.headers);
    return true;
  }

  // Internal only. The router owns the scope and place, and the request
  // supplies a read-only traveler resolver. No legacy destination fallback.
  async function quotePublishedAdmissionCart(selection, context) {
    if (
      !ready ||
      !readModel ||
      !actionFactsProvider?.quotePublishedAdmissionCart
    )
      return null;
    try {
      const { placeId, resolveTraveler } = context;
      const scope = validatePublicPlaceDestinationScope(context.scope);
      if (typeof placeId !== "string" || !PLACE_ID.test(placeId)) return null;
      const owner = await resolveScopedDestination?.(scope.destinationId);
      if (owner?.id !== scope.destinationId) return null;
      return await actionFactsProvider.quotePublishedAdmissionCart(selection, {
        owner,
        placeId,
        resolveTraveler,
        async readPublishedDetail(reader) {
          const model = readModel(owner, true, reader);
          const result = await model.getDetail(placeId, undefined, scope);
          return result.detail;
        },
      });
    } catch {
      return null;
    }
  }

  async function listCms(requestUrl) {
    assertReady();
    const query = clean(
      requestUrl.searchParams.get("query"),
      160,
    ).toLowerCase();
    const destinationId = clean(
      requestUrl.searchParams.get("destinationId"),
      160,
    );
    const categoryId = clean(requestUrl.searchParams.get("categoryId"), 160);
    const publicationState = clean(
      requestUrl.searchParams.get("publicationState"),
      40,
    );
    const locationStatus = clean(
      requestUrl.searchParams.get("locationStatus"),
      20,
    );
    if (locationStatus && !["confirmed", "missing"].includes(locationStatus)) {
      throw new Error("INVALID_LOCATION_STATUS");
    }
    const clauses = ["1=1"];
    const params = [];
    if (destinationId) {
      clauses.push("p.destination_id = ?");
      params.push(destinationId);
    }
    if (categoryId) {
      clauses.push("p.category_id = ?");
      params.push(categoryId);
    }
    if (publicationState) {
      clauses.push("p.publication_state = ?");
      params.push(publicationState === "ready" ? "review" : publicationState);
    }
    if (locationStatus === "confirmed") {
      clauses.push(
        "JSON_EXTRACT(p.editable_place_json, '$.location.latitude') IS NOT NULL",
      );
    } else if (locationStatus === "missing") {
      clauses.push(
        "JSON_EXTRACT(p.editable_place_json, '$.location.latitude') IS NULL",
      );
    }
    if (query) {
      clauses.push(
        "(LOWER(JSON_UNQUOTE(JSON_EXTRACT(p.editable_place_json, '$.name'))) LIKE ? OR LOWER(b.id) LIKE ? OR LOWER(p.place_id) LIKE ?)",
      );
      params.push(`%${query}%`, `%${query}%`, `%${query}%`);
    }
    const [rows] = await pool.execute(
      `SELECT b.id AS business_id,
              COALESCE(JSON_UNQUOTE(JSON_EXTRACT(p.editable_place_json, '$.name')), b.display_name) AS display_name,
              p.destination_id, p.place_id, p.category_id,
              p.publication_state, p.editable_place_json,
              (SELECT COUNT(*) FROM catalog_products cp
                WHERE cp.business_id = b.id AND cp.place_id = p.place_id) AS product_count,
              (SELECT COUNT(*) FROM catalog_offers co
                WHERE co.business_id = b.id AND co.place_id = p.place_id) AS offer_count
         FROM business_entities b
         LEFT JOIN business_places p ON p.business_id = b.id
        WHERE ${clauses.join(" AND ")}
        ORDER BY b.display_name ASC, p.place_id ASC
        LIMIT 250`,
      params,
    );
    const businesses = rows.map((row) => ({
      businessId: row.business_id,
      name: row.display_name,
      destinationId: row.destination_id,
      categoryId: row.category_id,
      publicationState: row.publication_state ?? "draft",
      placeId: row.place_id,
      locationStatus:
        placeFromRow(row, false)?.location?.latitude != null
          ? "confirmed"
          : "missing",
      productCount: Number(row.product_count),
      offerCount: Number(row.offer_count),
    }));
    return Object.freeze({
      businesses: Object.freeze(businesses),
      destinations: Object.freeze([
        ...new Map(
          rows.map((row) => [
            row.destination_id,
            { id: row.destination_id, name: row.destination_id },
          ]),
        ).values(),
      ]),
      categories: Object.freeze(
        canonicalPlaceCategories.map((id) => ({ id, key: id, name: id })),
      ),
      filters: Object.freeze({
        query,
        destinationId,
        categoryId,
        publicationState,
        locationStatus,
      }),
    });
  }

  async function catalogPlaceForBusiness(businessId) {
    assertReady();
    const [rows] = await pool.execute(
      `SELECT * FROM business_places
        WHERE business_id = ?
        ORDER BY created_at ASC
        LIMIT 1`,
      [businessId],
    );
    const row = rows[0];
    if (!row) throw new Error("PLACE_NOT_FOUND");
    return placeFromRow(row, false);
  }

  function draftTags(value) {
    const source = Array.isArray(value)
      ? value
      : typeof value === "string"
        ? value.split(",")
        : [];
    return Object.freeze(
      [
        ...new Set(
          source.map((entry) => clean(String(entry), 80)).filter(Boolean),
        ),
      ].slice(0, 20),
    );
  }

  async function touchCatalogRevision(actor, businessId) {
    const [rows] = await pool.execute(
      `SELECT * FROM business_places
        WHERE business_id = ?
        ORDER BY created_at ASC
        LIMIT 1`,
      [String(businessId)],
    );
    const row = rows[0];
    if (!row) throw new Error("PLACE_NOT_FOUND");
    const current = governedRecordFromRow(row);
    return publicationService.saveRevision(
      {
        session: actor,
        correlationId: "business-catalog",
        now: new Date().toISOString(),
      },
      current.placeId,
      current.editableRevision.data,
      current.editableRevision.revision,
    );
  }

  async function finalizeCatalogMutation(actor, businessId, operation) {
    const result = await operation();
    await touchCatalogRevision(actor, businessId);
    return result;
  }

  async function getCatalogDraft(businessId) {
    const place = await catalogPlaceForBusiness(businessId);
    return catalogRuntime.getAdminCatalog(
      String(place.businessId),
      String(place.id),
    );
  }

  async function getMediaDraft(businessId) {
    assertReady();
    const place = await catalogPlaceForBusiness(businessId);
    if (!mediaRepository) {
      return Object.freeze({
        count: 0,
        storageAvailable: false,
        assets: Object.freeze([]),
      });
    }
    const links = await mediaRepository.listLinks(String(place.id));
    const assets = await Promise.all(
      links.map(async (link) => {
        const asset = await mediaRepository.getAsset(link.mediaId);
        if (asset && asset.businessId !== String(place.businessId)) {
          throw new Error("MEDIA_ACCESS_BUSINESS_DENIED");
        }
        return Object.freeze({ ...link, asset });
      }),
    );
    return Object.freeze({
      count: assets.length,
      storageAvailable: Boolean(mediaService),
      assets: Object.freeze(assets),
    });
  }

  function requireMediaService() {
    if (!mediaRepository) throw new Error("MEDIA_DATABASE_UNAVAILABLE");
    if (!mediaService) throw new Error("MEDIA_STORAGE_UNAVAILABLE");
    return mediaService;
  }

  function mediaScope(place) {
    return Object.freeze({
      businessIds: Object.freeze([String(place.businessId)]),
      canMutate: true,
    });
  }

  function mediaOwner(place) {
    return Object.freeze({
      businessId: String(place.businessId),
      placeId: String(place.id),
    });
  }

  async function touchMediaRevision(actor, businessId) {
    const [rows] = await pool.execute(
      `SELECT * FROM business_places
        WHERE business_id = ?
        ORDER BY created_at ASC
        LIMIT 1`,
      [String(businessId)],
    );
    const row = rows[0];
    if (!row) throw new Error("PLACE_NOT_FOUND");
    const current = governedRecordFromRow(row);
    return publicationService.saveRevision(
      {
        session: actor,
        correlationId: "business-media",
        now: new Date().toISOString(),
      },
      current.placeId,
      current.editableRevision.data,
      current.editableRevision.revision,
    );
  }

  async function finalizeMediaMutation(actor, businessId, operation) {
    const result = await operation();
    await touchMediaRevision(actor, businessId);
    return result;
  }

  function decodeMediaBytes(input) {
    const encoded = typeof input === "string" ? input.trim() : "";
    if (
      !encoded ||
      encoded.length > 18 * 1024 * 1024 ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)
    ) {
      throw new Error("MEDIA_INVALID_BASE64");
    }
    const bytes = Buffer.from(encoded, "base64");
    if (
      !bytes.length ||
      bytes.toString("base64").replace(/=+$/u, "") !==
        encoded.replace(/=+$/u, "")
    ) {
      throw new Error("MEDIA_INVALID_BASE64");
    }
    return bytes;
  }

  async function uploadMediaDraft(actor, businessId, input) {
    const service = requireMediaService();
    const place = await catalogPlaceForBusiness(businessId);
    const bytes = decodeMediaBytes(input.dataBase64);
    return finalizeMediaMutation(actor, businessId, () =>
      service.upload(mediaScope(place), {
        owner: mediaOwner(place),
        file: {
          fileName: clean(input.fileName, 240),
          mimeType: clean(input.mimeType, 80),
          byteSize: bytes.length,
          width: Number(input.width),
          height: Number(input.height),
          bytes,
        },
        role: clean(input.role || "gallery", 40),
        alt: clean(input.alt, 300),
        publish: input.published === true || input.published === "true",
      }),
    );
  }

  async function updateMediaDraft(actor, businessId, mediaId, input) {
    const service = requireMediaService();
    const place = await catalogPlaceForBusiness(businessId);
    const scope = mediaScope(place);
    const owner = mediaOwner(place);
    const id = clean(mediaId, 160);
    if (!id) throw new Error("INVALID_MEDIA_ID");
    let changed = false;
    let result = null;
    return finalizeMediaMutation(actor, businessId, async () => {
      if (input.alt !== undefined) {
        result = await service.updateAlt(scope, owner, id, input.alt);
        changed = true;
      }
      if (input.role !== undefined) {
        result = await service.setRole(scope, owner, id, clean(input.role, 40));
        changed = true;
      }
      if (input.published !== undefined) {
        result = await service.setPublished(
          scope,
          owner,
          id,
          input.published === true || input.published === "true",
        );
        changed = true;
      }
      if (!changed) throw new Error("MEDIA_UPDATE_REQUIRED");
      return result;
    });
  }

  async function reorderMediaDraft(actor, businessId, orderedMediaIds) {
    const service = requireMediaService();
    const place = await catalogPlaceForBusiness(businessId);
    if (!Array.isArray(orderedMediaIds))
      throw new Error("MEDIA_REORDER_REQUIRED");
    return finalizeMediaMutation(actor, businessId, () =>
      service.reorder(
        mediaScope(place),
        mediaOwner(place),
        orderedMediaIds.map((value) => clean(value, 160)),
      ),
    );
  }

  async function deleteMediaDraft(actor, businessId, mediaId) {
    const service = requireMediaService();
    const place = await catalogPlaceForBusiness(businessId);
    const id = clean(mediaId, 160);
    if (!id) throw new Error("INVALID_MEDIA_ID");
    const published = await mediaPublicationSnapshots.getPublishedMedia(place);
    const publishedIds = new Set(
      [
        published?.coverImage?.mediaId,
        published?.logo?.mediaId,
        ...(published?.gallery ?? []).map((image) => image.mediaId),
      ].filter(Boolean),
    );
    if (publishedIds.has(id)) {
      throw new Error("MEDIA_ASSET_CURRENTLY_PUBLISHED");
    }
    return finalizeMediaMutation(actor, businessId, () =>
      service.delete(mediaScope(place), mediaOwner(place), id),
    );
  }

  async function createCatalogDraft(actor, businessId, kind, input) {
    const place = await catalogPlaceForBusiness(businessId);
    const now = new Date().toISOString();
    const scope = { businessId: String(place.businessId) };
    if (kind === "product") {
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.createProduct(scope, {
          id: `product-${randomUUID()}`,
          businessId: String(place.businessId),
          placeId: String(place.id),
          destinationId: String(place.destinationId),
          name: clean(input.name, 180),
          description: clean(input.description, 2000),
          status: "draft",
          tags: draftTags(input.tags),
          legacyReference: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    if (kind === "offer") {
      const minorUnits = Number(input.minorUnits);
      const currency = clean(input.currency || "BRL", 3).toUpperCase();
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.createOffer(scope, {
          id: `offer-${randomUUID()}`,
          businessId: String(place.businessId),
          placeId: String(place.id),
          destinationId: String(place.destinationId),
          productId: clean(input.productId, 160),
          price: { minorUnits, currency },
          salesStartsAt: input.salesStartsAt
            ? String(input.salesStartsAt)
            : null,
          salesEndsAt: input.salesEndsAt ? String(input.salesEndsAt) : null,
          experienceStartsAt: input.experienceStartsAt
            ? String(input.experienceStartsAt)
            : null,
          experienceEndsAt: input.experienceEndsAt
            ? String(input.experienceEndsAt)
            : null,
          capacity:
            input.capacity === "" || input.capacity == null
              ? null
              : Number(input.capacity),
          status: "draft",
          legacyLabel: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    if (kind === "menu") {
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.createMenu(scope, {
          id: `menu-${randomUUID()}`,
          businessId: String(place.businessId),
          placeId: String(place.id),
          name: clean(input.name, 180),
          description: clean(input.description, 2000),
          status: "draft",
          fallbackMediaId: input.fallbackMediaId
            ? clean(input.fallbackMediaId, 160)
            : null,
          fallbackDocumentUrl: input.fallbackDocumentUrl
            ? clean(input.fallbackDocumentUrl, 1000)
            : null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    if (kind === "menu-category") {
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.saveMenuCategory(scope, {
          id: `menu-category-${randomUUID()}`,
          businessId: String(place.businessId),
          menuId: clean(input.menuId, 160),
          name: clean(input.name, 180),
          sortOrder: Number(input.sortOrder ?? 0),
        }),
      );
    }
    if (kind === "menu-item") {
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.saveMenuItem(scope, {
          id: `menu-item-${randomUUID()}`,
          businessId: String(place.businessId),
          menuId: clean(input.menuId, 160),
          categoryId: clean(input.categoryId, 160),
          name: clean(input.name, 180),
          description: clean(input.description, 2000),
          price: {
            minorUnits: Number(input.minorUnits),
            currency: clean(input.currency || "BRL", 3).toUpperCase(),
          },
          mediaId: input.mediaId ? clean(input.mediaId, 160) : null,
          available: false,
          tags: draftTags(input.tags),
          allergens: draftTags(input.allergens),
          sortOrder: Number(input.sortOrder ?? 0),
        }),
      );
    }
    throw new Error("CATALOG_DRAFT_KIND_INVALID");
  }

  async function updateCatalogDraft(actor, businessId, kind, id, input) {
    const place = await catalogPlaceForBusiness(businessId);
    const scope = { businessId: String(place.businessId) };
    const now = new Date().toISOString();
    const entryId = clean(id, 160);
    if (!entryId) throw new Error("CATALOG_ENTRY_ID_INVALID");

    if (kind === "product") {
      const existing = await catalogRuntime.repository.getProduct(entryId);
      if (!existing) throw new Error("PRODUCT_NOT_FOUND");
      if (
        String(existing.businessId) !== String(place.businessId) ||
        String(existing.placeId) !== String(place.id) ||
        String(existing.destinationId) !== String(place.destinationId)
      ) {
        throw new Error("CATALOG_PLACE_OWNER_MISMATCH");
      }
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.updateProduct(scope, {
          ...existing,
          name: clean(input.name ?? existing.name, 180),
          description: clean(input.description ?? existing.description, 2000),
          status: clean(input.status ?? existing.status, 24),
          tags:
            input.tags === undefined ? existing.tags : draftTags(input.tags),
          updatedAt: now,
        }),
      );
    }

    if (kind === "offer") {
      const existing = await catalogRuntime.repository.getOffer(entryId);
      if (!existing) throw new Error("OFFER_NOT_FOUND");
      if (
        String(existing.businessId) !== String(place.businessId) ||
        String(existing.placeId) !== String(place.id) ||
        String(existing.destinationId) !== String(place.destinationId)
      ) {
        throw new Error("CATALOG_PLACE_OWNER_MISMATCH");
      }
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.updateOffer(scope, {
          ...existing,
          productId: clean(input.productId ?? existing.productId, 160),
          price: {
            minorUnits:
              input.minorUnits === undefined
                ? existing.price.minorUnits
                : Number(input.minorUnits),
            currency:
              input.currency === undefined
                ? existing.price.currency
                : clean(input.currency, 3).toUpperCase(),
          },
          salesStartsAt:
            input.salesStartsAt === undefined
              ? existing.salesStartsAt
              : input.salesStartsAt
                ? String(input.salesStartsAt)
                : null,
          salesEndsAt:
            input.salesEndsAt === undefined
              ? existing.salesEndsAt
              : input.salesEndsAt
                ? String(input.salesEndsAt)
                : null,
          experienceStartsAt:
            input.experienceStartsAt === undefined
              ? existing.experienceStartsAt
              : input.experienceStartsAt
                ? String(input.experienceStartsAt)
                : null,
          experienceEndsAt:
            input.experienceEndsAt === undefined
              ? existing.experienceEndsAt
              : input.experienceEndsAt
                ? String(input.experienceEndsAt)
                : null,
          capacity:
            input.capacity === undefined
              ? existing.capacity
              : input.capacity === "" || input.capacity == null
                ? null
                : Number(input.capacity),
          status: clean(input.status ?? existing.status, 24),
          updatedAt: now,
        }),
      );
    }

    if (kind === "menu") {
      const existing = await catalogRuntime.repository.getMenu(entryId);
      if (!existing) throw new Error("MENU_NOT_FOUND");
      if (
        String(existing.businessId) !== String(place.businessId) ||
        String(existing.placeId) !== String(place.id)
      ) {
        throw new Error("CATALOG_PLACE_OWNER_MISMATCH");
      }
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.updateMenu(scope, {
          ...existing,
          name: clean(input.name ?? existing.name, 180),
          description: clean(input.description ?? existing.description, 2000),
          status: clean(input.status ?? existing.status, 24),
          fallbackMediaId:
            input.fallbackMediaId === undefined
              ? existing.fallbackMediaId
              : input.fallbackMediaId
                ? clean(input.fallbackMediaId, 160)
                : null,
          fallbackDocumentUrl:
            input.fallbackDocumentUrl === undefined
              ? existing.fallbackDocumentUrl
              : input.fallbackDocumentUrl
                ? clean(input.fallbackDocumentUrl, 1000)
                : null,
          updatedAt: now,
        }),
      );
    }

    if (kind === "menu-category") {
      const existing = await catalogRuntime.repository.getMenuCategory(entryId);
      if (!existing) throw new Error("MENU_CATEGORY_NOT_FOUND");
      const menu = await catalogRuntime.repository.getMenu(existing.menuId);
      if (
        !menu ||
        String(existing.businessId) !== String(place.businessId) ||
        String(menu.businessId) !== String(place.businessId) ||
        String(menu.placeId) !== String(place.id)
      ) {
        throw new Error("CATALOG_PLACE_OWNER_MISMATCH");
      }
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.saveMenuCategory(scope, {
          ...existing,
          menuId: clean(input.menuId ?? existing.menuId, 160),
          name: clean(input.name ?? existing.name, 180),
          sortOrder:
            input.sortOrder === undefined
              ? existing.sortOrder
              : Number(input.sortOrder),
        }),
      );
    }

    if (kind === "menu-item") {
      const existing = await catalogRuntime.repository.getMenuItem(entryId);
      if (!existing) throw new Error("MENU_ITEM_NOT_FOUND");
      const menu = await catalogRuntime.repository.getMenu(existing.menuId);
      if (
        !menu ||
        String(existing.businessId) !== String(place.businessId) ||
        String(menu.businessId) !== String(place.businessId) ||
        String(menu.placeId) !== String(place.id)
      ) {
        throw new Error("CATALOG_PLACE_OWNER_MISMATCH");
      }
      return finalizeCatalogMutation(actor, businessId, () =>
        catalogRuntime.service.saveMenuItem(scope, {
          ...existing,
          menuId: clean(input.menuId ?? existing.menuId, 160),
          categoryId: clean(input.categoryId ?? existing.categoryId, 160),
          name: clean(input.name ?? existing.name, 180),
          description: clean(input.description ?? existing.description, 2000),
          price: {
            minorUnits:
              input.minorUnits === undefined
                ? existing.price.minorUnits
                : Number(input.minorUnits),
            currency:
              input.currency === undefined
                ? existing.price.currency
                : clean(input.currency, 3).toUpperCase(),
          },
          mediaId:
            input.mediaId === undefined
              ? existing.mediaId
              : input.mediaId
                ? clean(input.mediaId, 160)
                : null,
          available:
            input.available === undefined
              ? existing.available
              : input.available === true || input.available === "true",
          tags:
            input.tags === undefined ? existing.tags : draftTags(input.tags),
          allergens:
            input.allergens === undefined
              ? existing.allergens
              : draftTags(input.allergens),
          sortOrder:
            input.sortOrder === undefined
              ? existing.sortOrder
              : Number(input.sortOrder),
        }),
      );
    }

    throw new Error("CATALOG_DRAFT_KIND_INVALID");
  }

  function legacyBusinessProfileFromRow(row) {
    if (!row) return null;
    const businessId = String(row.business_id ?? row.id ?? "");
    const stored = parseJson(row.profile_json, {});
    const place = row.place_id ? placeFromRow(row, false) : null;
    return normalizeBusinessProfile(
      {
        ...(stored && typeof stored === "object" ? stored : {}),
        id: businessId,
        name: String(row.display_name || stored?.name || place?.name || ""),
        categoryLabel:
          stored?.categoryLabel ??
          (place?.categoryId ? String(place.categoryId) : undefined),
        specialty: stored?.specialty ?? place?.shortDescription,
        description: stored?.description ?? place?.description,
        locationLabel: stored?.locationLabel ?? place?.location?.address,
      },
      businessId,
    );
  }

  async function getLegacyBusinessProfile(businessId) {
    assertReady();
    const normalizedBusinessId = clean(businessId, 160);
    if (!PLACE_ID.test(normalizedBusinessId)) {
      throw new Error("INVALID_BUSINESS_ID");
    }
    const [rows] = await pool.execute(
      `SELECT b.id AS business_id, b.display_name, b.profile_json, p.*
         FROM business_entities b
         LEFT JOIN business_places p ON p.business_id = b.id
        WHERE b.id = ?
        ORDER BY p.created_at ASC
        LIMIT 1`,
      [normalizedBusinessId],
    );
    return legacyBusinessProfileFromRow(rows[0] ?? null);
  }

  async function updateLegacyBusinessProfile(actor, businessId, input) {
    assertReady();
    const normalizedBusinessId = clean(businessId, 160);
    if (!PLACE_ID.test(normalizedBusinessId)) {
      throw new Error("INVALID_BUSINESS_ID");
    }
    const profile = normalizeBusinessProfile(
      {
        ...(input && typeof input === "object" ? input : {}),
        id: normalizedBusinessId,
      },
      normalizedBusinessId,
    );
    const updatedAt = new Date();
    const [result] = await pool.execute(
      `UPDATE business_entities
          SET display_name = ?, profile_json = ?, updated_at = ?
        WHERE id = ?`,
      [profile.name, JSON.stringify(profile), updatedAt, normalizedBusinessId],
    );
    if (result.affectedRows !== 1) {
      throw new Error("BUSINESS_PROFILE_NOT_FOUND");
    }
    platformOperations?.emit?.({
      kind: "audit",
      name: "business.profile.persisted",
      severity: "info",
      attributes: {
        businessId: normalizedBusinessId,
        actorSubject: actor?.subject ?? "unknown",
      },
    });
    return profile;
  }

  function validateContextualPlace(businessId, placeId, destinationId) {
    if (
      typeof businessId !== "string" ||
      !PLACE_ID.test(businessId) ||
      typeof placeId !== "string" ||
      !PLACE_ID.test(placeId) ||
      typeof destinationId !== "string" ||
      destinationId.length > 120 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(destinationId)
    ) {
      throw new Error("INVALID_BUSINESS_PLACE_BINDING");
    }
  }

  async function getCmsDetail(businessId, selection = null, inspect = false) {
    if (inspect && selection === null)
      throw Error("BUSINESS_CMS_PLACE_ACCESS_DENIED");
    assertReady();
    if (selection !== null)
      validateContextualPlace(
        businessId,
        selection?.placeId,
        selection?.destinationId,
      );
    const [rows] = await pool.execute(
      selection === null
        ? `SELECT b.id AS business_id, b.display_name, p.*
             FROM business_entities b LEFT JOIN business_places p ON p.business_id = b.id
            WHERE b.id = ? ORDER BY p.created_at ASC LIMIT 1`
        : `SELECT b.id AS business_id, b.display_name, p.*
             FROM business_entities b INNER JOIN business_places p ON CAST(p.business_id AS BINARY) = CAST(b.id AS BINARY)
            WHERE CAST(b.id AS BINARY) = CAST(? AS BINARY) AND CAST(p.place_id AS BINARY) = CAST(? AS BINARY) AND CAST(p.destination_id AS BINARY) = CAST(? AS BINARY)
              AND EXISTS (SELECT 1 FROM business_destinations d
                          WHERE CAST(d.business_id AS BINARY) = CAST(b.id AS BINARY) AND CAST(d.destination_id AS BINARY) = CAST(p.destination_id AS BINARY))
            LIMIT 1`,
      selection === null
        ? [businessId]
        : [businessId, selection.placeId, selection.destinationId],
    );
    const row = rows[0];
    if (!row) return null;
    if (
      selection !== null &&
      (row.business_id !== businessId ||
        row.place_id !== selection.placeId ||
        row.destination_id !== selection.destinationId)
    )
      throw Error("BUSINESS_CMS_PLACE_IDENTITY_MISMATCH");
    const place = row.place_id ? placeFromRow(row, false) : null;
    if (
      selection !== null &&
      (!place ||
        place.id !== selection.placeId ||
        place.businessId !== businessId ||
        place.destinationId !== selection.destinationId)
    ) {
      throw new Error("BUSINESS_CMS_PLACE_IDENTITY_MISMATCH");
    }
    if (inspect)
      return {
        businessId,
        ...selection,
        osmLink: await inspectOsmLink(pool, row),
      };
    const governed = row.place_id ? governedRecordFromRow(row) : null;
    let media = {
      count: 0,
      assets: [],
      storageAvailable: Boolean(mediaService),
    };
    if (place && mediaRepository) {
      const links = await mediaRepository.listLinks(String(place.id));
      media = {
        count: links.length,
        storageAvailable: Boolean(mediaService),
        assets: await Promise.all(
          links.map(async (link) => {
            const asset = await mediaRepository.getAsset(link.mediaId);
            if (asset && asset.businessId !== place.businessId) {
              throw new Error("MEDIA_ACCESS_BUSINESS_DENIED");
            }
            return { ...link, asset };
          }),
        ),
      };
    }
    const [history] =
      place && selection === null
        ? await pool.execute(
            `SELECT revision, actor_id, created_at
             FROM business_place_revision_history
            WHERE place_id = ? ORDER BY revision DESC LIMIT 30`,
            [place.id],
          )
        : [[]];
    const projectedActions = place
      ? await createActionPort(
          catalogRuntime,
          actionFactsProvider,
        ).resolvePublicActions({
          place: { ...place, capabilities: place.capabilities.enabled },
          businessId: String(place.businessId),
          media: {
            gallery: media.assets.filter(
              (entry) =>
                ["cover", "gallery"].includes(entry.role) &&
                entry.asset?.publicationState === "published",
            ),
          },
          commerce: null,
          locale: "pt-BR",
        })
      : null;
    const users =
      selection === null ? ((await authApi?.listAdminUsers?.()) ?? []) : [];
    const team = users
      .filter((user) => user.businessIds?.includes(businessId))
      .map((user) => ({ id: user.id, email: user.email, role: user.role }));
    const catalog = place
      ? {
          ...(await catalogRuntime.getCounts(
            String(place.businessId),
            String(place.id),
          )),
          ...(await catalogRuntime.getAdminCatalog(
            String(place.businessId),
            String(place.id),
          )),
        }
      : {
          productCount: 0,
          offerCount: 0,
          menuCount: 0,
          products: [],
          offers: [],
          menus: [],
          categories: [],
          items: [],
        };
    return Object.freeze({
      businessId: row.business_id,
      name: row.display_name,
      destinationId: row.destination_id,
      categoryId: row.category_id,
      placeId: row.place_id ?? null,
      place: place ? { placeId: place.id } : null,
      profile: place
        ? {
            name: place.name,
            categoryId: place.categoryId,
            shortDescription: place.shortDescription,
            description: place.description,
            tags: place.tags,
            amenities: place.amenities,
            catalogCapabilities: catalogPlaceCapabilities.filter((value) =>
              place.capabilities.enabled.includes(value),
            ),
          }
        : {},
      location: place
        ? {
            status: place.location.latitude == null ? "missing" : "confirmed",
            address: place.location.address,
            latitude: place.location.latitude,
            longitude: place.location.longitude,
            source: place.location.source,
          }
        : { status: "missing" },
      media,
      catalog,
      actions: {
        automatic: [],
        available: [
          ...(projectedActions?.primaryAction
            ? [projectedActions.primaryAction]
            : []),
          ...(projectedActions?.secondaryActions ?? []),
        ],
        incompatible: [],
      },
      publication: governed
        ? {
            state: governed.publicationState,
            publishedRevision: governed.publishedRevision?.revision ?? null,
            editableRevision: governed.editableRevision.revision,
          }
        : { state: "draft", publishedRevision: null, editableRevision: null },
      publicationState: governed?.publicationState ?? "draft",
      team,
      audit: history.map((entry) => ({
        action: "place.revision.saved",
        result: `revision ${entry.revision} · ${entry.actor_id}`,
        timestamp: iso(entry.created_at),
      })),
      preview: place
        ? {
            locale: "pt-BR",
            name: place.name,
            description: place.shortDescription,
            categoryId: place.categoryId,
            location: place.location,
            actions: projectedActions,
            media,
            source: "editable-revision",
          }
        : null,
    });
  }

  async function createDraft(actor, input) {
    assertReady();
    const now = new Date().toISOString();
    const place = initialPlace(input, now);
    const data = Object.freeze({
      ...governedDataFromPlace(place),
      __place: place,
    });
    const revisionId = `${place.id}:r1`;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT INTO business_entities
          (id, legal_name, display_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          place.businessId,
          place.name,
          place.name,
          new Date(now),
          new Date(now),
        ],
      );
      await connection.execute(
        `INSERT IGNORE INTO business_destinations
          (business_id, destination_id, created_at)
         VALUES (?, ?, ?)`,
        [place.businessId, place.destinationId, new Date(now)],
      );
      await connection.execute(
        `INSERT INTO business_places
          (place_id, business_id, destination_id, category_id, publication_state,
           editable_revision, editable_revision_id, editable_place_json,
           editable_revision_json, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?, ?, ?)`,
        [
          place.id,
          place.businessId,
          place.destinationId,
          place.categoryId,
          revisionId,
          JSON.stringify(place),
          JSON.stringify(data),
          actor?.subject ?? "platform",
          new Date(now),
          new Date(now),
        ],
      );
      await connection.execute(
        `INSERT INTO business_place_revision_history
          (place_id, revision, revision_id, revision_json, actor_id, created_at)
         VALUES (?, 1, ?, ?, ?, ?)`,
        [
          place.id,
          revisionId,
          JSON.stringify(data),
          actor?.subject ?? "platform",
          new Date(now),
        ],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return { businessId: String(place.businessId), placeId: String(place.id) };
  }

  async function findTicketingBusinessOwner(businessId, destinationId) {
    assertReady();
    const [rows] = await pool.execute(
      `SELECT b.id AS business_id, d.destination_id
         FROM business_entities b
         INNER JOIN business_destinations d ON d.business_id = b.id
        WHERE b.id = ? AND d.destination_id = ?
        LIMIT 1`,
      [
        ticketingOwnerReference(businessId, "INVALID_BUSINESS_ID"),
        ticketingOwnerReference(destinationId, "INVALID_DESTINATION_ID"),
      ],
    );
    const row = rows[0];
    return row
      ? Object.freeze({
          businessId: row.business_id,
          destinationId: row.destination_id,
        })
      : null;
  }

  async function findTicketingPlaceOwner(placeId) {
    assertReady();
    const [rows] = await pool.execute(
      `SELECT place_id, business_id, destination_id
         FROM business_places
        WHERE place_id = ?
        LIMIT 1`,
      [ticketingOwnerReference(placeId, "INVALID_PLACE_ID")],
    );
    const row = rows[0];
    return row
      ? Object.freeze({
          id: row.place_id,
          businessId: row.business_id,
          destinationId: row.destination_id,
        })
      : null;
  }

  async function findTicketingOfferOwner(offerId) {
    assertReady();
    const offer = await catalogRuntime.repository.getOffer(
      ticketingOwnerReference(offerId, "INVALID_OFFER_ID"),
    );
    return offer
      ? Object.freeze({
          id: offer.id,
          businessId: offer.businessId,
          productId: offer.productId,
          placeId: offer.placeId,
          destinationId: offer.destinationId,
        })
      : null;
  }

  async function findTicketingProductOwner(productId) {
    assertReady();
    const product = await catalogRuntime.repository.getProduct(
      ticketingOwnerReference(productId, "INVALID_PRODUCT_ID"),
    );
    return product
      ? Object.freeze({
          id: product.id,
          businessId: product.businessId,
          placeId: product.placeId,
          destinationId: product.destinationId,
        })
      : null;
  }

  // Relationship only: callers must enforce the administrative access policy.
  async function hasBusinessPlaceBinding(businessId, placeId, destinationId) {
    assertReady();
    validateContextualPlace(businessId, placeId, destinationId);
    const [rows] = await pool.execute(
      `SELECT 1 AS present
         FROM business_places p
         JOIN business_entities b ON CAST(b.id AS BINARY) = CAST(p.business_id AS BINARY)
         JOIN business_destinations d
           ON CAST(d.business_id AS BINARY) = CAST(p.business_id AS BINARY)
          AND CAST(d.destination_id AS BINARY) = CAST(p.destination_id AS BINARY)
        WHERE CAST(p.business_id AS BINARY) = CAST(? AS BINARY) AND CAST(p.place_id AS BINARY) = CAST(? AS BINARY) AND CAST(p.destination_id AS BINARY) = CAST(? AS BINARY)
        LIMIT 1`,
      [businessId, placeId, destinationId],
    );
    return rows.length === 1 && rows[0].present === 1;
  }

  async function getBusinessLocationPlace(businessId) {
    assertReady();
    const normalizedBusinessId = clean(businessId, 160);
    if (!PLACE_ID.test(normalizedBusinessId)) {
      throw new Error("INVALID_BUSINESS_ID");
    }
    const [rows] = await pool.execute(
      `SELECT * FROM business_places WHERE business_id = ? ORDER BY created_at ASC LIMIT 1`,
      [normalizedBusinessId],
    );
    const row = rows[0];
    if (!row) return null;
    const place = placeFromRow(row, false);
    return place
      ? Object.freeze({
          ...place,
          publicationState: String(row.publication_state),
        })
      : null;
  }

  async function listLocationDiscoveryPlaces(businessId, destinationId) {
    const own = await getBusinessLocationPlace(businessId);
    if (!own) throw new Error("PLACE_NOT_FOUND");
    const normalizedDestinationId = clean(destinationId, 160);
    if (
      !normalizedDestinationId ||
      String(own.destinationId) !== normalizedDestinationId
    ) {
      throw new Error("CROSS_DESTINATION_LOCATION_READ");
    }
    const [rows] = await pool.execute(
      `SELECT * FROM business_places
        WHERE destination_id = ?
          AND published_revision IS NOT NULL
          AND publication_state NOT IN ('suspended', 'archived')
          AND published_place_json IS NOT NULL
        ORDER BY place_id ASC
        LIMIT 500`,
      [normalizedDestinationId],
    );
    const published = rows
      .map((row) => placeFromRow(row, true))
      .filter(Boolean)
      .filter((place) => place.visibility === "public")
      .filter((place) => String(place.id) !== String(own.id));
    return Object.freeze([own, ...published]);
  }

  async function updateProfile(actor, businessId, input) {
    assertReady();
    const [rows] = await pool.execute(
      `SELECT * FROM business_places WHERE business_id = ? ORDER BY created_at ASC LIMIT 1`,
      [businessId],
    );
    const row = rows[0];
    if (!row) throw new Error("PLACE_NOT_FOUND");
    const place = placeFromRow(row, false);
    const nextPlace = mergeProfile(place, input, new Date().toISOString());
    const current = governedRecordFromRow(row);
    const data = Object.freeze({
      ...governedDataFromPlace(nextPlace),
      __place: nextPlace,
    });
    return publicationService.saveRevision(
      {
        session: actor,
        correlationId: "control-center",
        now: nextPlace.updatedAt,
      },
      current.placeId,
      data,
      current.editableRevision.revision,
    );
  }

  async function updateLocation(actor, businessId, input) {
    assertReady();
    const [rows] = await pool.execute(
      `SELECT * FROM business_places WHERE business_id = ? ORDER BY created_at ASC LIMIT 1`,
      [businessId],
    );
    const row = rows[0];
    if (!row) throw new Error("PLACE_NOT_FOUND");
    const current = governedRecordFromRow(row);
    const revision = current.editableRevision.data;
    if (
      revision.placeId !== current.placeId ||
      revision.businessId !== current.businessId ||
      revision.destinationId !== current.destinationId
    ) {
      throw new Error("PLACE_REPOSITORY_IDENTITY_DRIFT");
    }
    const nextPlace = mergeLocation(
      placeFromRow(row, false),
      input,
      actor,
      new Date().toISOString(),
    );
    const data = Object.freeze({
      ...governedDataFromPlace(nextPlace),
      __place: nextPlace,
    });
    return publicationService.saveRevision(
      {
        session: actor,
        correlationId: "control-center",
        now: nextPlace.updatedAt,
      },
      current.placeId,
      data,
      current.editableRevision.revision,
    );
  }

  async function transitionPublication(
    actor,
    businessId,
    action,
    expectedRevision,
  ) {
    assertReady();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new Error("INVALID_EXPECTED_REVISION");
    }
    const [rows] = await pool.execute(
      `SELECT * FROM business_places WHERE business_id = ? ORDER BY created_at ASC LIMIT 1`,
      [businessId],
    );
    const row = rows[0];
    if (!row) throw new Error("PLACE_NOT_FOUND");
    const record = governedRecordFromRow(row);
    if (record.editableRevision.revision !== expectedRevision) {
      throw new Error("PLACE_PUBLICATION_STALE_REVISION");
    }
    const context = {
      session: actor,
      correlationId: "control-center",
      now: new Date().toISOString(),
    };
    if (action === "review") {
      return publicationService.requestReview(
        context,
        record.placeId,
        expectedRevision,
      );
    }
    if (action === "publish") {
      await catalogRuntime.capturePublicationSnapshot({
        businessId: String(record.businessId),
        placeId: String(record.placeId),
        placeRevision: expectedRevision,
      });
      await mediaPublicationSnapshots.capturePublicationSnapshot({
        businessId: String(record.businessId),
        placeId: String(record.placeId),
        placeRevision: expectedRevision,
      });
      return publicationService.publish(
        context,
        record.placeId,
        expectedRevision,
      );
    }
    if (action === "suspend") {
      return publicationService.suspend(
        context,
        record.placeId,
        expectedRevision,
      );
    }
    throw new Error("INVALID_PUBLICATION_ACTION");
  }

  return Object.freeze({
    start,
    stop,
    readinessCheck,
    handlePublic,
    quotePublishedAdmissionCart,
    async listOsmLinkOutcomes(limit) {
      assertReady();
      if (!Number.isInteger(limit) || limit < 1 || limit > 250)
        throw new Error("OSM_LINK_INVALID");
      await requireOutcomeSchema(pool);
      const [rows] = await pool.query(
        outcomeSelect +
          " ORDER BY occurred_at DESC,operation_sha256 DESC LIMIT ?",
        [limit],
      );
      return rows.map(readOutcome);
    },
    async changeOsmLink(input, owner, content) {
      assertReady();
      const id = input.destinationId;
      const destination = await resolveScopedDestination?.(id);
      if (!destination || destination.id !== id)
        throw new Error("OSM_LINK_FORBIDDEN");
      return createOsmPlaceLinks({
        pool,
        owner,
        content,
        trustedScope: { destinationId: destination.id },
        resolveDestination: async (key) => ({
          source: "destination-owner",
          destination: await resolveScopedDestination(key),
        }),
        resolveEditorialSource: content.resolveEditorialSource,
      }).change(input);
    },
    handleMedia,
    listCms,
    getLegacyBusinessProfile,
    updateLegacyBusinessProfile,
    getCmsDetail,
    createDraft,
    findTicketingBusinessOwner,
    findTicketingPlaceOwner,
    findTicketingOfferOwner,
    findTicketingProductOwner,
    hasBusinessPlaceBinding,
    getBusinessLocationPlace,
    listLocationDiscoveryPlaces,
    updateProfile,
    updateLocation,
    getCatalogDraft,
    getMediaDraft,
    createCatalogDraft,
    updateCatalogDraft,
    uploadMediaDraft,
    updateMediaDraft,
    reorderMediaDraft,
    deleteMediaDraft,
    transitionPublication,
  });
}
