import {
  contentKinds,
  contentStatuses,
  createContentDraft,
  reviseContent,
  transitionContent,
  type ContentDocument,
  type ContentKind,
  type ContentStatus,
} from "@touristic/content";

import type {
  ContentAdminListInput,
  MySqlContentRepository,
} from "./mysql-content-repository.js";

export interface ContentCreateInput {
  readonly id: unknown;
  readonly destinationId: unknown;
  readonly kind: unknown;
  readonly locale: unknown;
  readonly sourceReference?: unknown;
  readonly fields?: unknown;
}

export interface ContentTransitionCommand {
  readonly status: unknown;
  readonly expectedRevision?: unknown;
  readonly expectedStatus?: unknown;
  readonly expectedUpdatedAt?: unknown;
  readonly scheduledFor?: unknown;
  readonly reviewMode?: unknown;
}

// Server-only input from CC. Never deserialize this from the command.
export interface GeographicReviewContext {
  readonly reviewerSubject: string;
  readonly reviewerRole: string;
  readonly capability: "content.manage";
  readonly delegated: false;
  readonly stepUp: "confirmed" | "not-required";
  readonly evidence: Readonly<{
    documentId: string;
    destinationId: string;
    locale: string;
    sourceReference: string;
    revision: number;
    category: "beaches" | "restaurants" | "hotels";
    fileSha256: string;
    rawSha256: string;
    osmVersion: number;
    latitude: number;
    longitude: number;
    role: "representative";
    sourceProvenance?: "source-reported-snapshot-review-only";
    verificationSha256?: string;
    verificationEvidenceSha256?: string;
    sourceReportedSnapshotAt?: string;
    sourceReportedEditAt?: string;
    sourceReceivedAt?: string;
    verifiedTitle?: string;
    verifierSubject?: string;
    verifiedAt?: string;
    validUntil?: string;
  }>;
}

const snapshotReviewMode = "human-verified-osm-snapshot-v1";
const snapshotProvenance = "source-reported-snapshot-review-only";
const snapshotFields = [
  "sourceProvenance",
  "verificationSha256",
  "verificationEvidenceSha256",
  "sourceReportedSnapshotAt",
  "sourceReportedEditAt",
  "sourceReceivedAt",
  "verifiedTitle",
  "verifierSubject",
  "verifiedAt",
  "validUntil",
] as const;
const isExactIso = (value: unknown): value is string =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const isReportedInstant = (value: unknown): value is string =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().replace(".000Z", "Z") === value;

// The trusted reader resolves and verifies private bytes. Service confirms
// the reviewed tuple, explicit mode and personal reviewer again at CAS time.
function snapshotReviewReceipt(
  doc: ContentDocument,
  review: GeographicReviewContext | undefined,
  mode: unknown,
  publishedAt: string,
) {
  const point = review?.evidence;
  if (mode === undefined) {
    if (
      [
        "osmGeoSourceProvenance",
        "osmGeoSourceFileSha256",
        "osmGeoSourceRawSha256",
      ].some((key) => Object.hasOwn(doc.fields, key)) ||
      snapshotFields.some((key) => Object.hasOwn(point ?? {}, key))
    )
      throw new Error("CONTENT_TRANSITION_INVALID");
    return undefined;
  }
  if (
    mode !== snapshotReviewMode ||
    !review ||
    !point ||
    doc.fields.osmGeoSourceProvenance !== snapshotProvenance ||
    doc.fields.osmGeoSourceFileSha256 !== point.fileSha256 ||
    doc.fields.osmGeoSourceRawSha256 !== point.rawSha256 ||
    point.sourceProvenance !== snapshotProvenance ||
    review.stepUp !== "confirmed" ||
    !["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(review.reviewerRole) ||
    point.verifierSubject !== review.reviewerSubject ||
    typeof point.verifiedTitle !== "string" ||
    !point.verifiedTitle.trim() ||
    point.verifiedTitle !== doc.fields.title ||
    ![point.verificationSha256, point.verificationEvidenceSha256].every(
      (v) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v),
    ) ||
    point.verificationEvidenceSha256 === point.rawSha256 ||
    point.verificationEvidenceSha256 === point.fileSha256 ||
    !isReportedInstant(point.sourceReportedSnapshotAt) ||
    !isReportedInstant(point.sourceReportedEditAt) ||
    !isExactIso(point.sourceReceivedAt) ||
    Date.parse(point.sourceReportedEditAt) >
      Date.parse(point.sourceReportedSnapshotAt) ||
    Date.parse(point.sourceReportedSnapshotAt) >
      Date.parse(point.sourceReceivedAt) ||
    !isExactIso(point.verifiedAt) ||
    !isExactIso(point.validUntil) ||
    point.verifiedAt < point.sourceReceivedAt ||
    point.verifiedAt < doc.updatedAt ||
    point.validUntil <= point.verifiedAt ||
    Date.parse(point.validUntil) - Date.parse(point.verifiedAt) >
      24 * 60 * 60 * 1000 ||
    !isExactIso(publishedAt) ||
    publishedAt < point.verifiedAt ||
    publishedAt > point.validUntil
  )
    throw new Error("CONTENT_TRANSITION_INVALID");
  return {
    sourceProvenance: point.sourceProvenance,
    verificationSha256: point.verificationSha256,
    verificationEvidenceSha256: point.verificationEvidenceSha256,
    sourceReportedSnapshotAt: point.sourceReportedSnapshotAt,
    sourceReportedEditAt: point.sourceReportedEditAt,
    sourceReceivedAt: point.sourceReceivedAt,
    verifiedTitle: point.verifiedTitle,
    verifierSubject: point.verifierSubject,
    verifiedAt: point.verifiedAt,
    validUntil: point.validUntil,
  };
}

function geographicReceipt(
  doc: ContentDocument,
  review: GeographicReviewContext | undefined,
  publishedAt: string,
  mode: unknown,
) {
  const point = review?.evidence;
  const snapshot = snapshotReviewReceipt(doc, review, mode, publishedAt);
  if (
    !review ||
    !point ||
    review.capability !== "content.manage" ||
    review.delegated !== false ||
    (review.stepUp !== "confirmed" && review.stepUp !== "not-required") ||
    ![review.reviewerSubject, review.reviewerRole].every(
      (v) => typeof v === "string" && v.length > 0 && v === v.trim(),
    ) ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(doc.sourceReference ?? "") ||
    !["beaches", "restaurants", "hotels"].includes(point.category) ||
    ![point.fileSha256, point.rawSha256].every(
      (v) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v),
    ) ||
    point.documentId !== doc.id ||
    point.destinationId !== doc.destinationId ||
    point.locale !== doc.locale ||
    point.sourceReference !== doc.sourceReference ||
    point.revision !== doc.version ||
    point.role !== "representative" ||
    !Number.isSafeInteger(point.osmVersion) ||
    point.osmVersion < 1 ||
    point.osmVersion !== doc.fields.osmVersion ||
    !Number.isFinite(point.latitude) ||
    Math.abs(point.latitude) > 90 ||
    !Number.isFinite(point.longitude) ||
    Math.abs(point.longitude) > 180 ||
    point.latitude !== doc.fields.osmLatitude ||
    point.longitude !== doc.fields.osmLongitude ||
    Object.keys(doc.fields).some(
      (key) =>
        geographicKey(key) &&
        key !== "osmLatitude" &&
        key !== "osmLongitude" &&
        (!snapshot ||
          ![
            "osmGeoSourceProvenance",
            "osmGeoSourceFileSha256",
            "osmGeoSourceRawSha256",
          ].includes(key)),
    )
  )
    throw new Error("CONTENT_TRANSITION_INVALID");
  const receipt = JSON.stringify({
    documentId: doc.id,
    destinationId: doc.destinationId,
    locale: doc.locale,
    sourceReference: doc.sourceReference,
    revision: doc.version,
    category: point.category,
    fileSha256: point.fileSha256,
    rawSha256: point.rawSha256,
    osmVersion: point.osmVersion,
    latitude: point.latitude,
    longitude: point.longitude,
    role: point.role,
    reviewerSubject: review.reviewerSubject,
    reviewerRole: review.reviewerRole,
    reviewedStatus: doc.status,
    reviewedUpdatedAt: doc.updatedAt,
    publishedAt,
    ...(snapshot ?? {}),
  });
  if (receipt.length > 20000) throw new Error("CONTENT_INVALID_FIELDS");
  return receipt;
}

function contentKind(value: unknown): ContentKind | null {
  return typeof value === "string" &&
    contentKinds.includes(value as ContentKind)
    ? (value as ContentKind)
    : null;
}

function contentStatus(value: unknown): ContentStatus | null {
  return typeof value === "string" &&
    contentStatuses.includes(value as ContentStatus)
    ? (value as ContentStatus)
    : null;
}

function fields(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  return value as Readonly<Record<string, unknown>>;
}

function checkContentRevision(doc: ContentDocument, value: unknown) {
  const expected = fields(value);
  if (
    !expected ||
    doc.id !== expected.id ||
    doc.destinationId !== expected.destinationId ||
    doc.locale !== expected.locale ||
    doc.version !== expected.expectedRevision ||
    doc.status !== expected.expectedStatus ||
    doc.updatedAt !== expected.expectedUpdatedAt
  ) {
    throw new Error("CONTENT_CONCURRENT_UPDATE");
  }
}

function osmPlace(doc: ContentDocument) {
  return (
    doc.kind === "place" && /^osm\s*:/iu.test(doc.sourceReference?.trim() ?? "")
  );
}

function geographicKey(key: string) {
  return /^(?:osmGeo.*|(?:osm)?(?:latitude|longitude|lat|lng|lon|coordinates|geometry|verified))$/iu.test(
    key,
  );
}

function rejectReservedFields(
  doc: ContentDocument,
  values: Readonly<Record<string, unknown>>,
) {
  if (
    osmPlace(doc) &&
    Object.keys(values).some((key) => /^osm/iu.test(key) || geographicKey(key))
  )
    throw new Error("CONTENT_INVALID_FIELDS");
}

export class ContentAdminApplicationService {
  public constructor(
    private readonly repository: MySqlContentRepository,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  public list(
    input: ContentAdminListInput = {},
  ): Promise<readonly ContentDocument[]> {
    return this.repository.list(input);
  }

  public read(id: string): Promise<ContentDocument | null> {
    return this.repository.get(id);
  }

  public async create(input: ContentCreateInput): Promise<ContentDocument> {
    const kind = contentKind(input.kind);
    const inputFields = fields(input.fields);
    if (
      typeof input.id !== "string" ||
      typeof input.destinationId !== "string" ||
      !kind ||
      typeof input.locale !== "string" ||
      (input.sourceReference !== undefined &&
        typeof input.sourceReference !== "string") ||
      (input.fields !== undefined && inputFields === undefined)
    ) {
      throw new Error("CONTENT_INVALID_INPUT");
    }

    const draft = createContentDraft({
      id: input.id,
      destinationId: input.destinationId,
      kind,
      locale: input.locale,
      ...(typeof input.sourceReference === "string"
        ? { sourceReference: input.sourceReference }
        : {}),
      ...(inputFields ? { fields: inputFields } : {}),
      createdAt: this.now(),
    });
    if (
      !draft ||
      (kind === "place" &&
        draft.sourceReference?.startsWith("osm:") &&
        (draft.sourceReference !== input.sourceReference ||
          draft.destinationId !== input.destinationId ||
          draft.locale !== input.locale ||
          draft.id !== input.id))
    )
      throw new Error("CONTENT_INVALID_INPUT");
    rejectReservedFields(draft, draft.fields);
    if (!(await this.repository.create(draft))) {
      throw new Error("CONTENT_ALREADY_EXISTS");
    }
    return draft;
  }

  public async revise(
    id: string,
    inputFields: unknown,
    expected?: unknown,
  ): Promise<ContentDocument> {
    const current = await this.repository.get(id);
    if (!current) throw new Error("CONTENT_NOT_FOUND");
    if (expected !== undefined || osmPlace(current)) {
      if (id !== current.id) throw new Error("CONTENT_CONCURRENT_UPDATE");
      checkContentRevision(current, expected);
    }
    const normalizedFields = fields(inputFields);
    if (!normalizedFields) throw new Error("CONTENT_INVALID_FIELDS");
    rejectReservedFields(current, normalizedFields);
    let next = reviseContent(current, normalizedFields, this.now());
    if (
      next &&
      osmPlace(current) &&
      Object.hasOwn(next.fields, "osmGeoReceipt")
    ) {
      const { osmGeoReceipt, ...retained } = next.fields;
      void osmGeoReceipt;
      next = Object.freeze({ ...next, fields: Object.freeze(retained) });
    }
    if (!next) throw new Error("CONTENT_TRANSITION_INVALID");
    if (!(await this.repository.replace(current, next))) {
      throw new Error("CONTENT_CONCURRENT_UPDATE");
    }
    return next;
  }

  public async transition(
    id: string,
    command: ContentTransitionCommand,
    review?: GeographicReviewContext,
  ): Promise<ContentDocument> {
    const current = await this.repository.get(id);
    if (!current) throw new Error("CONTENT_NOT_FOUND");
    const status = contentStatus(command.status);
    if (!status) throw new Error("CONTENT_INVALID_STATUS");
    if (
      command.scheduledFor !== undefined &&
      typeof command.scheduledFor !== "string"
    ) {
      throw new Error("CONTENT_INVALID_SCHEDULE");
    }
    const geographic =
      osmPlace(current) && Object.keys(current.fields).some(geographicKey);
    if (
      (review !== undefined && (!geographic || status !== "published")) ||
      (command.reviewMode !== undefined &&
        (command.reviewMode !== snapshotReviewMode ||
          !geographic ||
          status !== "published" ||
          review === undefined))
    )
      throw new Error("CONTENT_TRANSITION_INVALID");
    if (geographic && (status === "published" || status === "scheduled")) {
      if (
        !Number.isSafeInteger(current.version) ||
        current.version < 1 ||
        command.expectedRevision !== current.version ||
        command.expectedStatus !== current.status ||
        command.expectedUpdatedAt !== current.updatedAt
      )
        throw new Error("CONTENT_CONCURRENT_UPDATE");
      if (
        status !== "published" ||
        current.id !== id ||
        command.scheduledFor !== undefined
      )
        throw new Error("CONTENT_TRANSITION_INVALID");
    }
    let next = transitionContent(current, {
      status,
      transitionedAt: this.now(),
      ...(typeof command.scheduledFor === "string"
        ? { scheduledFor: command.scheduledFor }
        : {}),
    });
    if (!next) throw new Error("CONTENT_TRANSITION_INVALID");
    if (geographic && status === "published") {
      if (!next.publishedAt) throw new Error("CONTENT_TRANSITION_INVALID");
      const osmGeoReceipt = geographicReceipt(
        current,
        review,
        next.publishedAt,
        command.reviewMode,
      );
      next = Object.freeze({
        ...next,
        fields: Object.freeze({ ...next.fields, osmGeoReceipt }),
      });
    }
    if (!(await this.repository.replace(current, next))) {
      throw new Error("CONTENT_CONCURRENT_UPDATE");
    }
    return next;
  }
}
