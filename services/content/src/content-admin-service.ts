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
  }>;
}

function geographicReceipt(
  doc: ContentDocument,
  review: GeographicReviewContext | undefined,
  publishedAt: string,
) {
  const point = review?.evidence;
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
        geographicKey(key) && key !== "osmLatitude" && key !== "osmLongitude",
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
    if (review !== undefined && (!geographic || status !== "published"))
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
