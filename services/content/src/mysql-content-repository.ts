import { isDeepStrictEqual } from "node:util";

import {
  sanitizeContentFields,
  type ContentDocument,
  type ContentFieldValue,
  type ContentFields,
  type ContentKind,
  type ContentRepository,
  type ContentStatus,
} from "@touristic/content";
import {
  editorialPlaceKey,
  projectPublicContent,
} from "@touristic/content/public-projection";
import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";

interface ContentRow extends RowDataPacket {
  id: string;
  destination_id: string;
  kind: ContentKind;
  locale: string;
  source_reference: string | null;
  status: ContentStatus;
  version: number;
  fields_json: string | Record<string, ContentFieldValue>;
  created_at: Date | string;
  updated_at: Date | string;
  scheduled_for: Date | string | null;
  published_at: Date | string | null;
  archived_at: Date | string | null;
}

export interface ContentAdminListInput {
  readonly query?: string;
  readonly destinationId?: string;
  readonly kind?: ContentKind;
  readonly status?: ContentStatus;
  readonly limit?: number;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u;

function iso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("CONTENT_INVALID_TIMESTAMP");
  }
  return date.toISOString();
}

function optionalIso(value: Date | string | null): string | undefined {
  return value === null ? undefined : iso(value);
}

function parseFields(
  kind: ContentKind,
  value: string | Record<string, ContentFieldValue>,
): ContentFields {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("CONTENT_INVALID_FIELDS");
  }
  const sanitized = sanitizeContentFields(
    kind,
    parsed as Readonly<Record<string, unknown>>,
  );
  if (!sanitized) throw new Error("CONTENT_INVALID_FIELDS");
  return sanitized;
}

function documentFromRow(row: ContentRow): ContentDocument {
  const scheduledFor = optionalIso(row.scheduled_for);
  const publishedAt = optionalIso(row.published_at);
  const archivedAt = optionalIso(row.archived_at);
  return Object.freeze({
    id: row.id,
    destinationId: row.destination_id,
    kind: row.kind,
    locale: row.locale,
    ...(row.source_reference ? { sourceReference: row.source_reference } : {}),
    status: row.status,
    version: Number(row.version),
    fields: parseFields(row.kind, row.fields_json),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    ...(scheduledFor ? { scheduledFor } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(archivedAt ? { archivedAt } : {}),
  });
}

function validId(value: string): string {
  const normalized = value.trim();
  if (!ID.test(normalized)) throw new Error("CONTENT_INVALID_ID");
  return normalized;
}

function boundedLimit(value: number | undefined): number {
  if (value === undefined) return 100;
  if (!Number.isSafeInteger(value) || value < 1 || value > 250) {
    throw new Error("CONTENT_INVALID_LIMIT");
  }
  return value;
}

function checkedOsmPlace(doc: ContentDocument): boolean {
  const ref = doc.sourceReference;
  if (ref == null) return false;
  if (typeof ref !== "string") throw new Error("CONTENT_INVALID_INPUT");
  if (!/^osm\s*:/iu.test(ref.trim())) return false;
  if (typeof doc.kind !== "string") throw new Error("CONTENT_INVALID_INPUT");
  if (doc.kind.trim().toLowerCase() !== "place") return false;
  const sourceVersion = doc.fields.osmVersion;
  if (
    doc.kind !== "place" ||
    !/^osm:(node|way|relation):[1-9][0-9]*$/u.test(ref) ||
    ref.length > 240 ||
    (doc.fields.osmProvider !== undefined &&
      doc.fields.osmProvider !== "openstreetmap") ||
    (doc.fields.osmType !== undefined &&
      doc.fields.osmType !== ref.split(":")[1]) ||
    (doc.fields.osmObjectId !== undefined &&
      doc.fields.osmObjectId !== ref.split(":")[2]) ||
    typeof doc.id !== "string" ||
    !ID.test(doc.id) ||
    typeof doc.destinationId !== "string" ||
    doc.destinationId.length > 120 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(doc.destinationId) ||
    typeof doc.locale !== "string" ||
    doc.locale.length > 40 ||
    !/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/u.test(doc.locale) ||
    !Number.isSafeInteger(doc.version) ||
    doc.version < 1 ||
    doc.version > 0xffffffff ||
    (sourceVersion !== undefined &&
      (typeof sourceVersion !== "number" ||
        !Number.isSafeInteger(sourceVersion) ||
        sourceVersion < 1))
  )
    throw new Error("CONTENT_INVALID_INPUT");
  return true;
}

// Compare only. Never rewrite a stored identity or change historical reads.
function checkedOsmWrite(doc: ContentDocument): boolean {
  if (!checkedOsmPlace(doc)) return false;
  try {
    if (Intl.getCanonicalLocales(doc.locale)[0] === doc.locale) return true;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  throw new Error("CONTENT_INVALID_INPUT");
}

export class MySqlContentRepository implements ContentRepository {
  public constructor(private readonly pool: Pick<Pool, "execute">) {}

  // Caller owns the REPEATABLE READ transaction and the commit decision.
  public static async insertOsmDraft(
    connection: PoolConnection,
    draft: ContentDocument,
    revalidate: () => Promise<void>,
  ): Promise<void> {
    if (
      !checkedOsmWrite(draft) ||
      !draft.sourceReference?.startsWith("osm:node:") ||
      draft.status !== "draft" ||
      draft.version !== 1 ||
      draft.publishedAt ||
      draft.scheduledFor ||
      draft.archivedAt
    )
      throw new Error("CONTENT_INVALID_INPUT");

    // A NULL source is outside the unique index. Check the current range
    // after the preparer's snapshot, including unpublished and archived rows.
    const [rows] = await connection.execute<RowDataPacket[]>(
      `SELECT id FROM content_documents FORCE INDEX (idx_content_destination_status)
        WHERE destination_id = ? AND kind = 'place'
          AND (source_reference IS NULL OR source_reference = ?)
          AND LOWER(REPLACE(TRIM(locale), '_', '-')) = ?
        FOR UPDATE`,
      [draft.destinationId, draft.sourceReference, draft.locale.toLowerCase()],
    );
    if (rows.length) throw new Error("CONTENT_ALREADY_EXISTS");
    await revalidate();
    const scoped = new MySqlContentRepository(connection);
    if (!(await scoped.create(draft)))
      throw new Error("CONTENT_ALREADY_EXISTS");
    if (!isDeepStrictEqual(await scoped.get(draft.id), draft))
      throw new Error("OSM_READBACK_MISMATCH");
  }

  // Private pilot. Only the server may supply this independent evidence reader.
  public async listPublishedOsmPoints(
    input: {
      destinationId: string;
      locale: string;
      limit: number;
      cursor?: string | null;
    },
    evidence:
      | ((
          key: Readonly<{
            destinationId: string;
            locale: string;
            sourceReference: string;
            documentId: string;
            revision: number;
            publishedAt: string;
          }>,
          document: ContentDocument,
        ) => Readonly<{
          destinationId: string;
          locale: string;
          sourceReference: string;
          documentId: string;
          revision: number;
          publishedAt: string;
          osmVersion: number;
          category: "beaches" | "restaurants" | "hotels";
          role: "representative";
          latitude: number;
          longitude: number;
        }> | null)
      | null,
    now: number,
    versionOf?: (published: readonly unknown[]) => string,
  ) {
    const { destinationId, limit, cursor } = input;
    const locale =
      typeof input.locale === "string"
        ? input.locale.trim().replace(/_/gu, "-").toLowerCase()
        : "";
    if (
      typeof destinationId !== "string" ||
      destinationId.length > 120 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(destinationId) ||
      locale.length > 40 ||
      !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(now)
    )
      throw new Error("CONTENT_INVALID_OSM_SCOPE");
    const prefix = ["editorial1", destinationId, locale, ""].join("|");
    if (
      cursor != null &&
      (typeof cursor !== "string" ||
        !cursor.startsWith(prefix) ||
        cursor.length > prefix.length + 240 ||
        !/^osm:(node|way|relation):[1-9][0-9]*$/u.test(
          cursor.slice(prefix.length),
        ))
    )
      throw new Error("CONTENT_INVALID_OSM_CURSOR");
    if (typeof evidence !== "function") return null;
    // Bound work, count all states before pagination. Overflow is unavailable.
    const [rows] = await this.pool.execute<ContentRow[]>(
      `SELECT id, destination_id, kind, locale, source_reference, status, version,
              fields_json, created_at, updated_at, scheduled_for, published_at, archived_at
         FROM content_documents
        WHERE CAST(destination_id AS BINARY) = CAST(? AS BINARY)
          AND kind = 'place'
          AND CAST(LOWER(REPLACE(TRIM(locale), '_', '-')) AS BINARY) = CAST(? AS BINARY)
          AND source_reference IS NOT NULL
        LIMIT 251`,
      [destinationId, locale],
    );
    if (rows.length > 250) return null;
    const seen = new Set<string>();
    const items = [];
    for (const row of rows) {
      if (
        row.destination_id !== destinationId ||
        row.kind !== "place" ||
        row.locale.replace(/_/gu, "-").toLowerCase() !== locale
      )
        return null;
      const ref = row.source_reference;
      if (!ref || !/^osm\s*:/iu.test(ref.trim())) continue;
      if (
        !/^osm:(node|way|relation):[1-9][0-9]*$/u.test(ref) ||
        ref.length > 240 ||
        seen.has(ref)
      )
        return null;
      seen.add(ref);
      if (
        row.status !== "published" ||
        row.archived_at !== null ||
        !row.published_at ||
        !Number.isSafeInteger(row.version) ||
        row.version < 1
      )
        continue;
      const doc = documentFromRow(row);
      if (!checkedOsmPlace(doc)) return null;
      const projected = projectPublicContent(doc);
      if (!projected || Date.parse(projected.publishedAt) > now) continue;
      const key = Object.freeze({
        destinationId,
        locale,
        sourceReference: ref,
        documentId: doc.id,
        revision: doc.version,
        publishedAt: projected.publishedAt,
      });
      const point = evidence(key, doc);
      if (
        !point ||
        point.documentId !== key.documentId ||
        point.revision !== key.revision ||
        point.destinationId !== destinationId ||
        point.locale !== locale ||
        point.sourceReference !== ref ||
        point.publishedAt !== key.publishedAt ||
        !Number.isSafeInteger(point.osmVersion) ||
        point.osmVersion < 1 ||
        point.osmVersion !== doc.fields.osmVersion ||
        !["beaches", "restaurants", "hotels"].includes(point.category) ||
        point.role !== "representative" ||
        !Number.isFinite(point.latitude) ||
        Math.abs(point.latitude) > 90 ||
        !Number.isFinite(point.longitude) ||
        Math.abs(point.longitude) > 180
      )
        continue;
      const editorialKey = editorialPlaceKey(destinationId, locale, ref);
      if (!editorialKey) return null;
      items.push(
        Object.freeze({
          kind: "editorial" as const,
          editorialKey,
          destinationId,
          locale,
          category: point.category,
          osmVersion: point.osmVersion,
          creditText: [
            projected.fields.attribution,
            projected.fields.license,
          ].join(" · "),
          sourceReference: ref,
          revision: doc.version,
          fields: projected.fields,
          latitude: point.latitude,
          longitude: point.longitude,
          role: "representative" as const,
        }),
      );
    }
    items.sort((a, b) =>
      a.sourceReference < b.sourceReference
        ? -1
        : a.sourceReference > b.sourceReference
          ? 1
          : 0,
    );
    const start =
      cursor == null
        ? 0
        : items.findIndex((item) => prefix + item.sourceReference === cursor) +
          1;
    if (cursor != null && !start) throw new Error("CONTENT_INVALID_OSM_CURSOR");
    // Only the ordered public projection participates, never rows or receipts.
    const collectionVersion =
      cursor != null || items.length > limit ? versionOf?.(items) : undefined;
    const page = items.slice(start, start + limit);
    const last = page.at(-1);
    return Object.freeze({
      ...(collectionVersion ? { collectionVersion } : {}),
      items: Object.freeze(page),
      nextCursor:
        last && start + limit < items.length
          ? prefix + last.sourceReference
          : null,
    });
  }

  public async getPublishedOsmPlace(input: {
    destinationId: string;
    sourceReference: string;
    locale: string;
  }) {
    const { destinationId, sourceReference } = input;
    if (typeof destinationId !== "string" || typeof input.locale !== "string")
      throw new Error("CONTENT_INVALID_OSM_SCOPE");
    const locale = input.locale.trim().replace(/_/gu, "-").toLowerCase();
    if (
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(destinationId) ||
      destinationId.length > 120 ||
      !/^osm:(node|way|relation):[1-9][0-9]*$/u.test(sourceReference) ||
      !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale)
    ) {
      throw new Error("CONTENT_INVALID_OSM_SCOPE");
    }
    const [rows] = await this.pool.execute<ContentRow[]>(
      `SELECT id, destination_id, kind, locale, source_reference, status, version,
              fields_json, created_at, updated_at, scheduled_for, published_at, archived_at
         FROM content_documents
        WHERE CAST(destination_id AS BINARY) = CAST(? AS BINARY)
          AND CAST(source_reference AS BINARY) = CAST(? AS BINARY)
          AND CAST(LOWER(REPLACE(TRIM(locale), '_', '-')) AS BINARY) = CAST(? AS BINARY)
          AND kind = 'place' AND status = 'published'
          AND published_at IS NOT NULL AND archived_at IS NULL`,
      [destinationId, sourceReference, locale],
    );
    if (rows.length !== 1) return null;
    const row = rows[0];
    if (
      !row ||
      row.destination_id !== destinationId ||
      row.source_reference !== sourceReference ||
      row.locale.trim().replace(/_/gu, "-").toLowerCase() !== locale ||
      row.kind !== "place" ||
      row.status !== "published" ||
      !row.published_at ||
      row.archived_at !== null
    )
      return null;
    return projectPublicContent(documentFromRow(row));
  }

  public async get(idInput: string): Promise<ContentDocument | null> {
    const id = validId(idInput);
    const [rows] = await this.pool.execute<ContentRow[]>(
      `SELECT id, destination_id, kind, locale, source_reference, status, version,
              fields_json, created_at, updated_at, scheduled_for, published_at, archived_at
         FROM content_documents
        WHERE id = ?
        LIMIT 1`,
      [id],
    );
    return rows[0] ? documentFromRow(rows[0]) : null;
  }

  public async save(document: ContentDocument): Promise<void> {
    const existing = await this.get(document.id);
    if (existing) {
      const replaced = await this.replace(existing, document);
      if (!replaced) throw new Error("CONTENT_CONCURRENT_UPDATE");
      return;
    }
    const created = await this.create(document);
    if (!created) throw new Error("CONTENT_ALREADY_EXISTS");
  }

  public async create(document: ContentDocument): Promise<boolean> {
    checkedOsmWrite(document);
    try {
      await this.pool.execute(
        `INSERT INTO content_documents
          (id, destination_id, kind, locale, source_reference, status, version,
           fields_json, created_at, updated_at, scheduled_for, published_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          document.id,
          document.destinationId,
          document.kind,
          document.locale,
          document.sourceReference ?? null,
          document.status,
          document.version,
          JSON.stringify(document.fields),
          new Date(document.createdAt),
          new Date(document.updatedAt),
          document.scheduledFor ? new Date(document.scheduledFor) : null,
          document.publishedAt ? new Date(document.publishedAt) : null,
          document.archivedAt ? new Date(document.archivedAt) : null,
        ],
      );
      return true;
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ER_DUP_ENTRY"
      ) {
        return false;
      }
      throw error;
    }
  }

  public async replace(
    expected: ContentDocument,
    next: ContentDocument,
  ): Promise<boolean> {
    if (expected.id !== next.id) throw new Error("CONTENT_ID_IMMUTABLE");
    const wasOsm = checkedOsmWrite(expected);
    const isOsm = checkedOsmWrite(next);
    // The original capture fields cannot be introduced, removed or replaced
    // by any later repository replacement, including a legacy snapshot.
    const originKeys = [
      "osmGeoSourceProvenance",
      "osmGeoSourceFileSha256",
      "osmGeoSourceRawSha256",
    ] as const;
    if (
      (wasOsm || isOsm) &&
      originKeys.some(
        (key) =>
          Object.hasOwn(expected.fields, key) !==
            Object.hasOwn(next.fields, key) ||
          expected.fields[key] !== next.fields[key],
      )
    )
      throw new Error("CONTENT_INVALID_INPUT");
    if (
      (wasOsm || isOsm) &&
      (expected.destinationId !== next.destinationId ||
        expected.kind !== next.kind ||
        expected.locale !== next.locale ||
        expected.sourceReference !== next.sourceReference ||
        next.version < expected.version ||
        (typeof expected.fields.osmVersion === "number" &&
          (typeof next.fields.osmVersion !== "number" ||
            next.fields.osmVersion < expected.fields.osmVersion)))
    )
      throw new Error("CONTENT_INVALID_INPUT");
    // Also bind the persisted values, so a caller cannot fabricate the
    // expected document while retaining the same optimistic tuple.
    const originCas =
      wasOsm || isOsm
        ? originKeys
            .map(
              (key) =>
                ` AND (CAST(JSON_EXTRACT(fields_json, '$.${key}') AS BINARY) <=> CAST(JSON_EXTRACT(?, '$.${key}') AS BINARY))`,
            )
            .join("")
        : "";
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE content_documents
          SET destination_id = ?,
              kind = ?,
              locale = ?,
              source_reference = ?,
              status = ?,
              version = ?,
              fields_json = ?,
              updated_at = ?,
              scheduled_for = ?,
              published_at = ?,
              archived_at = ?
        WHERE id = ? AND version = ? AND status = ? AND updated_at = ?
          AND CAST(id AS BINARY) = CAST(? AS BINARY)
          AND CAST(destination_id AS BINARY) = CAST(? AS BINARY)
          AND CAST(kind AS BINARY) = CAST(? AS BINARY)
          AND CAST(locale AS BINARY) = CAST(? AS BINARY)
          AND CAST(source_reference AS BINARY) <=> CAST(? AS BINARY)${originCas}`,
      [
        next.destinationId,
        next.kind,
        next.locale,
        next.sourceReference ?? null,
        next.status,
        next.version,
        JSON.stringify(next.fields),
        new Date(next.updatedAt),
        next.scheduledFor ? new Date(next.scheduledFor) : null,
        next.publishedAt ? new Date(next.publishedAt) : null,
        next.archivedAt ? new Date(next.archivedAt) : null,
        next.id,
        expected.version,
        expected.status,
        new Date(expected.updatedAt),
        expected.id,
        expected.destinationId,
        expected.kind,
        expected.locale,
        expected.sourceReference ?? null,
        ...(wasOsm || isOsm
          ? originKeys.map(() => JSON.stringify(expected.fields))
          : []),
      ],
    );
    return result.affectedRows === 1;
  }

  public async list(
    input: ContentAdminListInput = {},
  ): Promise<readonly ContentDocument[]> {
    const query = String(input.query ?? "")
      .trim()
      .slice(0, 160);
    const destinationId = String(input.destinationId ?? "")
      .trim()
      .slice(0, 160);
    const kind = input.kind ?? "";
    const status = input.status ?? "";
    const limit = boundedLimit(input.limit);
    const pattern = `%${query}%`;
    const [rows] = await this.pool.execute<ContentRow[]>(
      `SELECT id, destination_id, kind, locale, source_reference, status, version,
              fields_json, created_at, updated_at, scheduled_for, published_at, archived_at
         FROM content_documents
        WHERE (? = '' OR id LIKE ? OR source_reference LIKE ? OR destination_id LIKE ? OR CAST(fields_json AS CHAR) LIKE ?)
          AND (? = '' OR destination_id = ?)
          AND (? = '' OR kind = ?)
          AND (? = '' OR status = ?)
        ORDER BY updated_at DESC, id ASC
        LIMIT ${limit}`,
      [
        query,
        pattern,
        pattern,
        pattern,
        pattern,
        destinationId,
        destinationId,
        kind,
        kind,
        status,
        status,
      ],
    );
    return Object.freeze(rows.map(documentFromRow));
  }
}
