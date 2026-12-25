import type { ContentDocument, ContentFields, ContentKind } from "./index.js";

export interface PublicContentDocument {
  readonly id: string;
  readonly destinationId: string;
  readonly kind: ContentKind;
  readonly locale: string;
  readonly sourceReference?: string;
  readonly version: number;
  readonly fields: ContentFields;
  readonly publishedAt: string;
}

export interface PublicContentQuery {
  readonly destinationId: string;
  readonly kind: ContentKind;
  readonly sourceReference?: string;
  readonly preferredLocales: readonly string[];
  readonly fallbackLocale?: string;
}

export const offlineContentKinds = Object.freeze([
  "destination",
  "category",
  "place",
  "media",
  "tour",
  "translation",
  "seo",
] as const);

export type OfflineContentKind = (typeof offlineContentKinds)[number];

export interface OfflineContentSnapshot {
  readonly schemaVersion: "1";
  readonly destinationId: string;
  readonly generatedAt: string;
  readonly expiresAt: string;
  readonly documents: readonly PublicContentDocument[];
}

const offlineKindSet = new Set<ContentKind>(offlineContentKinds);

function isIsoTimestamp(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function normalizedLocale(value: string): string {
  return value.trim().replace(/_/gu, "-").toLowerCase();
}

// Stable selection key only. Resolve against the current scoped public list.
export function editorialPlaceKey(
  destinationId: string,
  locale: string,
  sourceReference: string,
): string | null {
  if (
    typeof destinationId !== "string" ||
    destinationId.length > 120 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(destinationId) ||
    typeof locale !== "string" ||
    locale.length > 40 ||
    !/^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/u.test(locale) ||
    typeof sourceReference !== "string" ||
    sourceReference.length > 240 ||
    !/^osm:(node|way|relation):[1-9][0-9]*$/u.test(sourceReference)
  )
    return null;
  return [
    "editorial",
    destinationId,
    normalizedLocale(locale),
    sourceReference,
  ].join(":");
}

function baseLanguage(value: string): string {
  return normalizedLocale(value).split("-", 1)[0] ?? "";
}

function osmPlace(
  doc: Pick<PublicContentDocument, "kind" | "sourceReference">,
) {
  return doc.kind === "place" && doc.sourceReference?.startsWith("osm:");
}

function publicFields(
  doc: Pick<PublicContentDocument, "kind" | "sourceReference" | "fields">,
) {
  if (!osmPlace(doc)) {
    // Never fall back to unrestricted fields for misclassified OSM data.
    if (
      /^osm\s*:/iu.test(doc.sourceReference?.trim() ?? "") ||
      Object.keys(doc.fields).some((key) =>
        /^osm(?:Geo|Latitude|Longitude|Version|Provider|ObjectId|Type|Timestamp)/iu.test(
          key,
        ),
      )
    )
      return null;
    return doc.fields;
  }
  if (!/^osm:(node|way|relation):[1-9][0-9]*$/u.test(doc.sourceReference ?? ""))
    return null;
  const { title, description } = doc.fields;
  if (typeof title !== "string" || !title.trim()) return null;
  if (description != null && typeof description !== "string") return null;
  return Object.freeze({
    title,
    ...(description !== undefined ? { description } : {}),
    attribution: "© OpenStreetMap contributors",
    license: "ODbL-1.0",
    attributionUrl: "https://www.openstreetmap.org/copyright",
  });
}

export function projectPublicContent(
  document: ContentDocument,
): PublicContentDocument | null {
  if (
    (osmPlace(document) &&
      (!Number.isSafeInteger(document.version) || document.version < 1)) ||
    document.status !== "published" ||
    document.publishedAt === undefined ||
    !isIsoTimestamp(document.publishedAt)
  ) {
    return null;
  }

  const fields = publicFields(document);
  if (!fields) return null;
  return Object.freeze({
    id: document.id,
    destinationId: document.destinationId,
    kind: document.kind,
    locale: document.locale,
    ...(document.sourceReference
      ? { sourceReference: document.sourceReference }
      : {}),
    version: document.version,
    fields,
    publishedAt: document.publishedAt,
  });
}

function localePriority(
  locale: string,
  preferredLocales: readonly string[],
  fallbackLocale: string,
): number {
  const normalized = normalizedLocale(locale);
  const normalizedFallback = normalizedLocale(fallbackLocale);

  for (const [index, preferred] of preferredLocales.entries()) {
    const target = normalizedLocale(preferred);
    if (normalized === target) return index * 10;
    if (baseLanguage(normalized) === baseLanguage(target)) {
      return index * 10 + 1;
    }
  }

  if (normalized === normalizedFallback) return 10_000;
  if (baseLanguage(normalized) === baseLanguage(normalizedFallback)) {
    return 10_001;
  }

  return Number.POSITIVE_INFINITY;
}

function sameSourceReference(
  document: PublicContentDocument,
  sourceReference: string | undefined,
): boolean {
  if (sourceReference === undefined) return true;
  return document.sourceReference === sourceReference;
}

export function selectLocalizedPublicContent(
  documents: readonly ContentDocument[],
  query: PublicContentQuery,
): PublicContentDocument | null {
  const fallbackLocale = query.fallbackLocale ?? "pt-BR";
  const candidates = documents
    .map(projectPublicContent)
    .filter((document): document is PublicContentDocument => document !== null)
    .filter(
      (document) =>
        document.destinationId === query.destinationId &&
        document.kind === query.kind &&
        (!osmPlace(document) ||
          (query.sourceReference !== undefined &&
            query.preferredLocales.some(
              (locale) =>
                normalizedLocale(locale) === normalizedLocale(document.locale),
            ))) &&
        sameSourceReference(document, query.sourceReference),
    )
    .map((document) => ({
      document,
      priority: localePriority(
        document.locale,
        query.preferredLocales,
        fallbackLocale,
      ),
    }))
    .filter(({ priority }) => Number.isFinite(priority))
    .sort(
      (left, right) =>
        left.priority - right.priority ||
        right.document.version - left.document.version ||
        Date.parse(right.document.publishedAt) -
          Date.parse(left.document.publishedAt),
    );

  const first = candidates[0]?.document;
  if (
    first &&
    query.kind === "place" &&
    (query.sourceReference?.startsWith("place:") || osmPlace(first))
  ) {
    const locale = normalizedLocale(first.locale);
    if (
      candidates.some(
        ({ document }) =>
          document.id !== first.id &&
          normalizedLocale(document.locale) === locale,
      )
    )
      return null;
  }
  return first ?? null;
}

function uniqueOsmPlaces(documents: readonly PublicContentDocument[]) {
  const seen = new Set<string>();
  for (const doc of documents) {
    if (!osmPlace(doc)) continue;
    const key = JSON.stringify([
      doc.destinationId,
      doc.sourceReference,
      normalizedLocale(doc.locale),
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function publicOfflineDocument(
  document: ContentDocument,
  destinationId: string,
): PublicContentDocument | null {
  if (document.destinationId !== destinationId) return null;
  if (!offlineKindSet.has(document.kind)) return null;
  return projectPublicContent(document);
}

export function createOfflineContentSnapshot(
  documents: readonly ContentDocument[],
  input: Readonly<{
    destinationId: string;
    generatedAt: string;
    expiresAt: string;
  }>,
): OfflineContentSnapshot | null {
  if (
    !input.destinationId.trim() ||
    !isIsoTimestamp(input.generatedAt) ||
    !isIsoTimestamp(input.expiresAt) ||
    Date.parse(input.expiresAt) <= Date.parse(input.generatedAt)
  ) {
    return null;
  }

  const deduplicated = new Map<string, PublicContentDocument>();
  for (const source of documents) {
    const document = publicOfflineDocument(source, input.destinationId);
    if (!document) continue;
    if (Date.parse(document.publishedAt) > Date.parse(input.generatedAt)) {
      return null;
    }

    const key = `${document.id}::${normalizedLocale(document.locale)}`;
    const current = deduplicated.get(key);
    if (
      !current ||
      document.version > current.version ||
      (document.version === current.version &&
        Date.parse(document.publishedAt) > Date.parse(current.publishedAt))
    ) {
      deduplicated.set(key, document);
    }
  }

  const projected = [...deduplicated.values()].sort(
    (left, right) =>
      left.kind.localeCompare(right.kind) ||
      left.id.localeCompare(right.id) ||
      normalizedLocale(left.locale).localeCompare(
        normalizedLocale(right.locale),
      ),
  );

  if (!uniqueOsmPlaces(projected)) return null;
  return Object.freeze({
    schemaVersion: "1",
    destinationId: input.destinationId.trim(),
    generatedAt: input.generatedAt,
    expiresAt: input.expiresAt,
    documents: Object.freeze(projected),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isRuntimeContentFieldValue(value: unknown): boolean {
  if (
    value === null ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return true;
  }
  if (typeof value === "string") return value.length <= 20_000;
  return (
    Array.isArray(value) &&
    value.length <= 100 &&
    value.every(
      (item) =>
        typeof item === "string" && item.length > 0 && item.length <= 500,
    )
  );
}

function parsePublicOfflineDocument(
  value: unknown,
  destinationId: string,
): PublicContentDocument | null {
  if (!isRecord(value)) return null;

  const id = typeof value.id === "string" ? value.id.trim() : "";
  const locale = typeof value.locale === "string" ? value.locale.trim() : "";
  const kind = typeof value.kind === "string" ? value.kind : "";
  const publishedAt =
    typeof value.publishedAt === "string" ? value.publishedAt : "";
  const version = value.version;
  const fields = value.fields;

  if (
    !id ||
    !locale ||
    value.destinationId !== destinationId ||
    !offlineKindSet.has(kind as ContentKind) ||
    !Number.isInteger(version) ||
    Number(version) < 1 ||
    !isIsoTimestamp(publishedAt) ||
    !isRecord(fields) ||
    !Object.values(fields).every(isRuntimeContentFieldValue)
  ) {
    return null;
  }

  const sourceReference =
    typeof value.sourceReference === "string"
      ? value.sourceReference.trim()
      : undefined;
  if (value.sourceReference !== undefined && !sourceReference) return null;
  if (
    sourceReference?.startsWith("osm:") &&
    value.sourceReference !== sourceReference
  )
    return null;

  const safeFields = publicFields({
    kind: kind as OfflineContentKind,
    ...(sourceReference ? { sourceReference } : {}),
    fields: Object.freeze({ ...fields }) as ContentFields,
  });
  if (!safeFields) return null;
  return Object.freeze({
    id,
    destinationId,
    kind: kind as OfflineContentKind,
    locale,
    ...(sourceReference ? { sourceReference } : {}),
    version: Number(version),
    fields: safeFields,
    publishedAt,
  });
}

export function parseOfflineContentSnapshot(
  value: unknown,
): OfflineContentSnapshot | null {
  if (!isRecord(value)) return null;

  const destinationId =
    typeof value.destinationId === "string" ? value.destinationId.trim() : "";
  const generatedAt =
    typeof value.generatedAt === "string" ? value.generatedAt : "";
  const expiresAt = typeof value.expiresAt === "string" ? value.expiresAt : "";
  const documents = value.documents;

  if (
    value.schemaVersion !== "1" ||
    !destinationId ||
    !isIsoTimestamp(generatedAt) ||
    !isIsoTimestamp(expiresAt) ||
    Date.parse(expiresAt) <= Date.parse(generatedAt) ||
    !Array.isArray(documents) ||
    documents.length > 5_000
  ) {
    return null;
  }

  const parsed: PublicContentDocument[] = [];
  const identities = new Set<string>();
  for (const source of documents) {
    const document = parsePublicOfflineDocument(source, destinationId);
    if (!document) return null;
    if (Date.parse(document.publishedAt) > Date.parse(generatedAt)) return null;

    const identity = `${document.id}::${normalizedLocale(document.locale)}`;
    if (identities.has(identity)) return null;
    identities.add(identity);
    parsed.push(document);
  }

  if (!uniqueOsmPlaces(parsed)) return null;
  return Object.freeze({
    schemaVersion: "1",
    destinationId,
    generatedAt,
    expiresAt,
    documents: Object.freeze(parsed),
  });
}

export function isOfflineContentSnapshotFresh(
  snapshot: OfflineContentSnapshot,
  now: string,
): boolean {
  if (!isIsoTimestamp(now)) return false;
  return Date.parse(now) < Date.parse(snapshot.expiresAt);
}
