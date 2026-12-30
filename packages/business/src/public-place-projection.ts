import type {
  CategoryId,
  Place,
  PlaceCapability,
  PlaceContact,
  PlaceHours,
  PlaceId,
} from "./place-domain.js";

export interface PublicPlaceMediaImage {
  readonly mediaId: string;
  readonly provider: string;
  readonly providerReference: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly alt: string;
}

export interface PublicPlaceMediaProjection {
  readonly placeId: string;
  readonly coverImage: PublicPlaceMediaImage | null;
  readonly gallery: readonly PublicPlaceMediaImage[];
  readonly logo: PublicPlaceMediaImage | null;
}

export interface PublicOfferPrice {
  readonly minorUnits: number;
  readonly currency: string;
}

/** One published offer is one lot. No reservation, payment or redemption token. */
export type PublicAdmission = Readonly<
  {
    destinationId: string;
    placeId: string;
    businessId: string;
    publishedRevision: number;
    productKind: "business_experience";
    subtype: "sunset" | "event" | "party";
    ticketType: string;
    tierLabel: string | null;
    displayOrder: number;
  } & (
    | {
        availability: "available";
        price: PublicOfferPrice;
        maxQuantity: number;
        observedAt: string;
        expiresAt: string;
      }
    | { availability: "sold_out" | "unavailable" }
  )
>;

export interface PublicOfferSummary {
  readonly admission?: PublicAdmission;
  readonly id: string;
  readonly productId: string;
  readonly name: string;
  readonly description: string;
  readonly price: PublicOfferPrice | null;
  readonly salesEndsAt: string | null;
  /** Published experience times, distinct from the sales window. Older responses may omit them. */
  readonly experienceStartsAt?: string | null;
  readonly experienceEndsAt?: string | null;
}

export interface PublicMenuItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly price: PublicOfferPrice;
  readonly mediaId: string | null;
  readonly available: boolean;
  readonly tags: readonly string[];
  readonly allergens: readonly string[];
}

export interface PublicMenuCategory {
  readonly id: string;
  readonly name: string;
  readonly items: readonly PublicMenuItem[];
}

export interface PublicMenu {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly fallbackMediaId: string | null;
  readonly fallbackDocumentUrl: string | null;
  readonly categories: readonly PublicMenuCategory[];
}

export interface PublicProductSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

export interface PublicPlaceCommerceProjection {
  /** Active products from the exact published catalog revision, never drafts. */
  readonly products?: readonly PublicProductSummary[];
  readonly offers: readonly PublicOfferSummary[];
  readonly menu: PublicMenu | null;
}

export type PublicPlaceActionAvailability =
  "available" | "sold_out" | "upcoming" | "unavailable";

export interface PublicPlaceAction {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly presentation: "primary" | "secondary";
  readonly priority: number;
  readonly disabled: boolean;
  readonly availability: PublicPlaceActionAvailability;
}

export interface PublicPlacePresentationActions {
  readonly placeId: PlaceId;
  readonly businessId: string;
  readonly destinationId: string;
  readonly primaryAction: PublicPlaceAction | null;
  readonly secondaryActions: readonly PublicPlaceAction[];
}

/** Public map identity only. Never grants merchant capabilities. */
interface PublicOsmIdentity {
  readonly destinationId: string;
  readonly provider: "openstreetmap";
  readonly sourceReference: string;
  readonly osmVersion: number;
  readonly publishedRevision: number;
  readonly linkRevision: number;
  readonly alias?: string;
}
export interface PublicPlacePublishedRecord {
  readonly osmIdentity?: PublicOsmIdentity;
  readonly place: Place;
  /**
   * Exact public revision identifier owned by the publication authority.
   * Never derive public state from an editable draft.
   */
  readonly publishedRevisionId: string;
  readonly publishedRevision: number;
}

export interface PublicPlaceGovernedRevision {
  readonly id: string;
  readonly revision: number;
}

export interface PublicPlaceGovernedRecord {
  readonly placeId: string;
  readonly businessId: string;
  readonly destinationId: string;
  readonly publicationState:
    "draft" | "review" | "published" | "suspended" | "archived";
  readonly publishedRevision: PublicPlaceGovernedRevision | null;
}

export function publishedRecordFromGovernedRecord(
  record: PublicPlaceGovernedRecord,
  publishedPlace: Place | null,
): PublicPlacePublishedRecord | null {
  if (
    record.publicationState === "suspended" ||
    record.publicationState === "archived"
  ) {
    return null;
  }
  const published = record.publishedRevision;
  if (!published || !publishedPlace) return null;
  if (
    String(publishedPlace.id) !== record.placeId ||
    String(publishedPlace.businessId) !== record.businessId ||
    String(publishedPlace.destinationId) !== record.destinationId
  ) {
    return null;
  }
  return Object.freeze({
    place: publishedPlace,
    publishedRevisionId: published.id,
    publishedRevision: published.revision,
  });
}

export interface PublicPlaceDestinationScope {
  readonly destinationId: string;
}

export function validatePublicPlaceDestinationScope(
  value: unknown,
): PublicPlaceDestinationScope {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.hasOwn(value, "destinationId")
  )
    throw new Error("PUBLIC_PLACE_TRUSTED_SCOPE_INVALID");
  const id = (value as { destinationId: unknown }).destinationId;
  if (
    typeof id !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) ||
    id.length > 160
  )
    throw new Error("PUBLIC_PLACE_TRUSTED_SCOPE_INVALID");
  return Object.freeze({ destinationId: id });
}

export interface PublicPlaceRepository {
  listPublished(input: {
    readonly destinationId: string;
    readonly bbox: PublicPlaceBoundingBox;
    readonly category?: string;
    readonly limit: number;
    readonly cursor?: string | null;
  }): Promise<{
    readonly items: readonly PublicPlacePublishedRecord[];
    readonly nextCursor: string | null;
  }>;
  getPublished(
    placeId: PlaceId,
    scope?: PublicPlaceDestinationScope,
  ): Promise<PublicPlacePublishedRecord | null>;
}

export interface PublicPlaceMediaPort {
  getPublishedMedia(
    place: Pick<Place, "id" | "businessId">,
    publishedRevision: number,
  ): Promise<PublicPlaceMediaProjection | null>;
}

export interface PublicPlaceCommercePort {
  getPublicCommerce(
    place: Pick<Place, "id" | "businessId" | "destinationId">,
    publishedRevision: number,
  ): Promise<PublicPlaceCommerceProjection | null>;
}

export interface PublicPlaceActionPort {
  resolvePublicActions(input: {
    readonly place: PublicPlaceProfile;
    readonly businessId: string;
    readonly media: PublicPlaceMediaProjection | null;
    readonly commerce: PublicPlaceCommerceProjection | null;
    readonly locale: string;
    readonly publishedRevision: number;
  }): Promise<PublicPlacePresentationActions>;
}

export interface PublicPlaceMarkerPresentation {
  readonly markerKey: string;
  readonly priority: number;
}

export interface PublicPlaceMapItem {
  readonly osmIdentity?: PublicOsmIdentity;
  readonly id: PlaceId;
  readonly name: string;
  readonly category: CategoryId;
  readonly lat: number;
  readonly lng: number;
  readonly presentation: PublicPlaceMarkerPresentation;
}

export interface PublicPlaceProfile {
  readonly id: PlaceId;
  readonly destinationId: string;
  readonly name: string;
  readonly slug: string;
  readonly categoryId: CategoryId;
  readonly subcategoryIds: readonly string[];
  readonly shortDescription: string;
  readonly description: string;
  readonly location: {
    readonly latitude: number;
    readonly longitude: number;
    readonly address: string;
    readonly area: string;
  };
  readonly contact: PlaceContact;
  readonly openingHours: PlaceHours | null;
  readonly amenities: readonly string[];
  readonly tags: readonly string[];
  readonly capabilities: readonly PlaceCapability[];
}

export interface PublicPlacePartialState {
  readonly media: "ready" | "unavailable";
  readonly commerce: "ready" | "unavailable";
  readonly actions: "ready" | "unavailable";
}

export interface PublicPlaceDetail {
  readonly profile: PublicPlaceProfile;
  readonly media: PublicPlaceMediaProjection | null;
  readonly commerce: PublicPlaceCommerceProjection | null;
  readonly actions: PublicPlacePresentationActions;
  readonly partial: PublicPlacePartialState;
  readonly revision: {
    readonly id: string;
    readonly number: number;
  };
}

export interface AdmissionPreviewOwner {
  readonly id: string;
  readonly timezone: string;
  readonly currency: string;
  readonly modules: {
    readonly map: boolean;
    readonly marketplace: boolean;
    readonly payments: boolean;
  };
}

/** Sessions only, in the destination's local calendar. No rows means no evidence for that day. */
export function publishedAdmissionSessions(
  detail: PublicPlaceDetail,
  owner: AdmissionPreviewOwner,
) {
  const { profile, actions, commerce, revision, partial } = detail;
  if (
    !owner.id?.trim() ||
    owner.id !== profile.destinationId ||
    actions.destinationId !== owner.id ||
    !actions.businessId?.trim() ||
    actions.placeId !== profile.id ||
    !revision.id?.trim() ||
    !Number.isSafeInteger(revision.number) ||
    revision.number < 1 ||
    owner.modules?.map !== true ||
    owner.modules.marketplace !== true ||
    owner.modules.payments !== false ||
    !/^[A-Z]{3}$/u.test(owner.currency) ||
    !owner.timezone?.trim() ||
    !profile.capabilities.includes("tickets") ||
    partial.commerce !== "ready" ||
    partial.actions !== "ready" ||
    !commerce
  )
    return Object.freeze([]);
  let calendar;
  try {
    calendar = new Intl.DateTimeFormat("sv-SE", {
      timeZone: owner.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return Object.freeze([]);
  }
  const now = Date.now();
  const sessions = [];
  for (const offer of commerce.offers) {
    const { admission, experienceStartsAt, experienceEndsAt } = offer;
    if (
      !admission ||
      !offer.id?.trim() ||
      !offer.productId?.trim() ||
      offer.price !== null ||
      commerce.offers.filter((row) => row.id === offer.id).length !== 1 ||
      commerce.products?.filter((p) => p.id === offer.productId).length !== 1 ||
      admission.productKind !== "business_experience" ||
      admission.destinationId !== owner.id ||
      admission.businessId !== actions.businessId ||
      admission.placeId !== profile.id ||
      admission.publishedRevision !== revision.number ||
      !["sunset", "event", "party"].includes(admission.subtype) ||
      !experienceStartsAt ||
      !experienceEndsAt
    )
      continue;
    const start = Date.parse(experienceStartsAt);
    const salesEnd =
      offer.salesEndsAt === null ? Infinity : Date.parse(offer.salesEndsAt);
    if (!(
      now < salesEnd &&
      now < start &&
      start < Date.parse(experienceEndsAt)
    ))
      continue;
    let verified = null;
    if (admission.availability === "available") {
      const observed = Date.parse(admission.observedAt),
        expiry = Date.parse(admission.expiresAt);
      if (
        observed <= now &&
        now < expiry &&
        expiry <= observed + 60_000 &&
        expiry <= start &&
        expiry <= salesEnd &&
        Number.isSafeInteger(admission.maxQuantity) &&
        admission.maxQuantity > 0 &&
        admission.price?.currency === owner.currency &&
        Number.isSafeInteger(admission.price.minorUnits) &&
        admission.price.minorUnits > 0
      )
        verified = admission;
    }
    sessions.push(
      Object.freeze({
        offer,
        day: calendar.format(start),
        start,
        experienceStartsAt,
        experienceEndsAt,
        subtype: admission.subtype,
        ticketType: admission.ticketType,
        tierLabel: admission.tierLabel,
        displayOrder: admission.displayOrder,
        availability: verified
          ? ("available" as const)
          : admission.availability === "sold_out"
            ? ("sold_out" as const)
            : ("unavailable" as const),
        price: verified?.price ?? null,
        maxQuantity: verified?.maxQuantity ?? 0,
        expiresAt: verified?.expiresAt ?? null,
      }),
    );
  }
  return Object.freeze(
    sessions.sort(
      (a, b) =>
        a.start - b.start ||
        a.displayOrder - b.displayOrder ||
        a.offer.id.localeCompare(b.offer.id),
    ),
  );
}

/** The exact offer references bind the in-memory cart to the open detail. No payment or hold. */
export function previewAdmissionCart(
  detail: PublicPlaceDetail,
  owner: AdmissionPreviewOwner,
  quantities: ReadonlyMap<PublicOfferSummary, number>,
) {
  if (!quantities.size) return null;
  const sessions = publishedAdmissionSessions(detail, owner);
  const lines = [];
  let subtotalMinorUnits = 0;
  for (const [offer, quantity] of quantities) {
    const session = sessions.find((s) => s.offer === offer);
    if (
      !session?.price ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > session.maxQuantity
    )
      return null;
    const {
      price,
      experienceStartsAt,
      experienceEndsAt,
      subtype,
      ticketType,
      tierLabel,
    } = session;
    const amountMinorUnits = price.minorUnits * quantity;
    subtotalMinorUnits += amountMinorUnits;
    if (!Number.isSafeInteger(subtotalMinorUnits)) return null;
    lines.push(
      Object.freeze({
        offerId: offer.id,
        productId: offer.productId,
        name: offer.name,
        experienceStartsAt,
        experienceEndsAt,
        subtype,
        ticketType,
        tierLabel,
        quantity,
        unitMinorUnits: price.minorUnits,
        amountMinorUnits,
      }),
    );
  }
  return Object.freeze({
    mode: "demo" as const,
    destinationId: owner.id,
    businessId: detail.actions.businessId,
    placeId: detail.profile.id,
    revisionId: detail.revision.id,
    currency: owner.currency,
    lines: Object.freeze(lines),
    subtotalMinorUnits,
  });
}

export interface PublicPlaceBoundingBox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export interface PublicPlaceMapQuery {
  readonly destinationId: string;
  readonly bbox: PublicPlaceBoundingBox;
  readonly category?: string;
  readonly zoom: number;
  readonly limit: number;
  readonly cursor?: string | null;
}

export interface PublicPlaceMapPage {
  readonly items: readonly PublicPlaceMapItem[];
  readonly nextCursor: string | null;
}

export interface PublicPlaceCacheMetadata {
  readonly etag: string;
  readonly cacheControl: string;
}

export interface PublicPlaceReadModelOptions {
  readonly repository: PublicPlaceRepository;
  readonly media: PublicPlaceMediaPort;
  readonly commerce: PublicPlaceCommercePort;
  readonly actions: PublicPlaceActionPort;
  readonly markerPresentation?: (
    place: PublicPlaceProfile,
    zoom: number,
  ) => PublicPlaceMarkerPresentation;
  readonly mapCacheSeconds?: number;
  readonly detailCacheSeconds?: number;
}

const DEFAULT_LIMIT = 250;
const MAX_LIMIT = 1000;
const DEFAULT_MAP_CACHE_SECONDS = 30;
const DEFAULT_DETAIL_CACHE_SECONDS = 60;

function finiteNumber(value: unknown, code: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) throw new Error(code);
  return parsed;
}

function assertCoordinate(
  value: number,
  min: number,
  max: number,
  code: string,
): number {
  if (value < min || value > max) throw new Error(code);
  return value;
}

export function parsePublicPlaceMapQuery(input: {
  readonly destinationId?: unknown;
  readonly bbox?: unknown;
  readonly category?: unknown;
  readonly categoryId?: unknown;
  readonly zoom?: unknown;
  readonly limit?: unknown;
  readonly cursor?: unknown;
}): PublicPlaceMapQuery {
  const destinationId =
    typeof input.destinationId === "string" ? input.destinationId.trim() : "";
  if (!destinationId) throw new Error("PUBLIC_PLACE_DESTINATION_REQUIRED");

  const bboxParts =
    typeof input.bbox === "string"
      ? input.bbox.split(",").map((part) => part.trim())
      : Array.isArray(input.bbox)
        ? input.bbox
        : [];
  if (bboxParts.length !== 4) throw new Error("PUBLIC_PLACE_INVALID_BBOX");

  const west = assertCoordinate(
    finiteNumber(bboxParts[0], "PUBLIC_PLACE_INVALID_BBOX"),
    -180,
    180,
    "PUBLIC_PLACE_INVALID_BBOX",
  );
  const south = assertCoordinate(
    finiteNumber(bboxParts[1], "PUBLIC_PLACE_INVALID_BBOX"),
    -90,
    90,
    "PUBLIC_PLACE_INVALID_BBOX",
  );
  const east = assertCoordinate(
    finiteNumber(bboxParts[2], "PUBLIC_PLACE_INVALID_BBOX"),
    -180,
    180,
    "PUBLIC_PLACE_INVALID_BBOX",
  );
  const north = assertCoordinate(
    finiteNumber(bboxParts[3], "PUBLIC_PLACE_INVALID_BBOX"),
    -90,
    90,
    "PUBLIC_PLACE_INVALID_BBOX",
  );
  if (west >= east || south >= north) {
    throw new Error("PUBLIC_PLACE_INVALID_BBOX");
  }

  const zoom = finiteNumber(input.zoom ?? 14, "PUBLIC_PLACE_INVALID_ZOOM");
  if (zoom < 0 || zoom > 24) throw new Error("PUBLIC_PLACE_INVALID_ZOOM");

  const requestedLimit = finiteNumber(
    input.limit ?? DEFAULT_LIMIT,
    "PUBLIC_PLACE_INVALID_LIMIT",
  );
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
    throw new Error("PUBLIC_PLACE_INVALID_LIMIT");
  }

  const categorySource =
    typeof input.category === "string" && input.category.trim()
      ? input.category
      : input.categoryId;
  const category =
    typeof categorySource === "string" && categorySource.trim()
      ? categorySource.trim()
      : undefined;
  const cursor =
    typeof input.cursor === "string" && input.cursor.trim()
      ? input.cursor.trim()
      : null;

  return Object.freeze({
    destinationId,
    bbox: Object.freeze({ west, south, east, north }),
    ...(category ? { category } : {}),
    zoom,
    limit: Math.min(requestedLimit, MAX_LIMIT),
    ...(cursor ? { cursor } : {}),
  });
}

function hasPublicCoordinates(place: Place): boolean {
  return (
    typeof place.location.latitude === "number" &&
    Number.isFinite(place.location.latitude) &&
    typeof place.location.longitude === "number" &&
    Number.isFinite(place.location.longitude)
  );
}

function toPublicProfile(place: Place): PublicPlaceProfile | null {
  if (!hasPublicCoordinates(place)) return null;
  if (place.visibility !== "public") return null;

  return Object.freeze({
    id: place.id,
    destinationId: String(place.destinationId),
    name: place.name,
    slug: place.slug,
    categoryId: place.categoryId,
    subcategoryIds: Object.freeze([...place.subcategoryIds]),
    shortDescription: place.shortDescription,
    description: place.description,
    location: Object.freeze({
      latitude: place.location.latitude as number,
      longitude: place.location.longitude as number,
      address: place.location.address,
      area: place.location.area,
    }),
    contact: Object.freeze({ ...place.contact }),
    openingHours: place.openingHours
      ? Object.freeze({
          ...place.openingHours,
          days: Object.freeze(
            place.openingHours.days.map((day) =>
              Object.freeze({
                ...day,
                periods: Object.freeze(
                  day.periods.map((period) => Object.freeze({ ...period })),
                ),
              }),
            ),
          ),
        })
      : null,
    amenities: Object.freeze([...place.amenities]),
    tags: Object.freeze([...place.tags]),
    capabilities: Object.freeze([...place.capabilities.enabled]),
  });
}

function defaultMarkerPresentation(
  place: PublicPlaceProfile,
): PublicPlaceMarkerPresentation {
  return Object.freeze({
    markerKey: String(place.categoryId),
    priority: 0,
  });
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function publicPlaceCacheMetadata(
  scope: "map" | "detail",
  revisionIdentity: string,
  cacheSeconds: number,
): PublicPlaceCacheMetadata {
  const safeSeconds =
    Number.isSafeInteger(cacheSeconds) && cacheSeconds >= 0 ? cacheSeconds : 0;
  return Object.freeze({
    etag: `W/"places-${scope}-${stableHash(revisionIdentity)}"`,
    cacheControl: `public, max-age=${safeSeconds}, stale-while-revalidate=${safeSeconds * 2}`,
  });
}

function assertRecordScope(
  record: PublicPlacePublishedRecord,
  destinationId?: string,
): PublicPlaceProfile | null {
  const profile = toPublicProfile(record.place);
  if (!profile) return null;
  if (destinationId && profile.destinationId !== destinationId) return null;
  return profile;
}

export function createPublicPlaceReadModel(
  options: PublicPlaceReadModelOptions,
) {
  const markerPresentation =
    options.markerPresentation ?? defaultMarkerPresentation;
  const mapCacheSeconds = options.mapCacheSeconds ?? DEFAULT_MAP_CACHE_SECONDS;
  const detailCacheSeconds =
    options.detailCacheSeconds ?? DEFAULT_DETAIL_CACHE_SECONDS;

  return Object.freeze({
    async listMap(
      queryInput: Parameters<typeof parsePublicPlaceMapQuery>[0],
      ...scopeArgs: [] | [PublicPlaceDestinationScope]
    ): Promise<{
      readonly page: PublicPlaceMapPage;
      readonly cache: PublicPlaceCacheMetadata;
    }> {
      const scope = scopeArgs.length
        ? validatePublicPlaceDestinationScope(scopeArgs[0])
        : null;
      const query = parsePublicPlaceMapQuery(queryInput);
      if (scope && query.destinationId !== scope.destinationId)
        throw new Error("PUBLIC_PLACE_DESTINATION_DENIED");
      const page = await options.repository.listPublished({
        destinationId: query.destinationId,
        bbox: query.bbox,
        ...(query.category ? { category: query.category } : {}),
        limit: query.limit,
        cursor: query.cursor ?? null,
      });

      const items: PublicPlaceMapItem[] = [];
      const revisionTokens: string[] = [];
      for (const record of page.items) {
        const profile = assertRecordScope(record, query.destinationId);
        if (!profile) continue;
        if (query.category && String(profile.categoryId) !== query.category) {
          continue;
        }
        if (
          profile.location.longitude < query.bbox.west ||
          profile.location.longitude > query.bbox.east ||
          profile.location.latitude < query.bbox.south ||
          profile.location.latitude > query.bbox.north
        ) {
          continue;
        }
        const pin = scope && record.osmIdentity;
        const osmIdentity =
          pin &&
          pin.destinationId === scope.destinationId &&
          pin.provider === "openstreetmap" &&
          typeof pin.sourceReference === "string" &&
          /^osm:node:[1-9][0-9]{0,15}$/u.test(pin.sourceReference) &&
          ["beaches", "restaurants", "hotels"].includes(profile.categoryId) &&
          pin.publishedRevision === record.publishedRevision &&
          [pin.osmVersion, pin.linkRevision, pin.publishedRevision].every(
            (v) => Number.isSafeInteger(v) && v > 0,
          )
            ? Object.freeze({
                destinationId: pin.destinationId,
                provider: pin.provider,
                sourceReference: pin.sourceReference,
                osmVersion: pin.osmVersion,
                linkRevision: pin.linkRevision,
                publishedRevision: pin.publishedRevision,
                ...(typeof pin.alias === "string" &&
                pin.alias.trim() &&
                pin.alias.length <= 160
                  ? { alias: pin.alias.trim() }
                  : {}),
              })
            : null;
        if (osmIdentity) revisionTokens.push(JSON.stringify(osmIdentity));
        items.push(
          Object.freeze({
            ...(osmIdentity ? { osmIdentity } : {}),
            id: profile.id,
            name: profile.name,
            category: profile.categoryId,
            lat: profile.location.latitude,
            lng: profile.location.longitude,
            presentation: markerPresentation(profile, query.zoom),
          }),
        );
        revisionTokens.push(
          `${record.publishedRevisionId}:${record.publishedRevision}`,
        );
      }

      const frozenPage = Object.freeze({
        items: Object.freeze(items),
        nextCursor: page.nextCursor,
      });
      const cache = publicPlaceCacheMetadata(
        "map",
        [
          query.destinationId,
          query.category ?? "*",
          query.zoom,
          query.bbox.west,
          query.bbox.south,
          query.bbox.east,
          query.bbox.north,
          query.cursor ?? "",
          ...revisionTokens,
        ].join("|"),
        mapCacheSeconds,
      );
      return Object.freeze({
        page: frozenPage,
        cache: items.some((item) => item.osmIdentity)
          ? Object.freeze({ ...cache, cacheControl: "no-store" })
          : cache,
      });
    },

    async getDetail(
      placeId: PlaceId,
      locale = "pt-BR",
      ...scopeArgs: [] | [PublicPlaceDestinationScope]
    ): Promise<{
      readonly detail: PublicPlaceDetail | null;
      readonly cache: PublicPlaceCacheMetadata | null;
    }> {
      const scope = scopeArgs.length
        ? validatePublicPlaceDestinationScope(scopeArgs[0])
        : null;
      const record = scope
        ? await options.repository.getPublished(placeId, scope)
        : await options.repository.getPublished(placeId);
      if (!record) return Object.freeze({ detail: null, cache: null });
      const profile = assertRecordScope(record, scope?.destinationId);
      if (!profile) return Object.freeze({ detail: null, cache: null });

      const [mediaResult, commerceResult] = await Promise.allSettled([
        options.media.getPublishedMedia(record.place, record.publishedRevision),
        options.commerce.getPublicCommerce(
          record.place,
          record.publishedRevision,
        ),
      ]);
      const mediaInScope =
        mediaResult.status === "fulfilled" &&
        (mediaResult.value === null ||
          mediaResult.value.placeId === String(profile.id));
      const media = mediaInScope ? mediaResult.value : null;
      const commerce =
        commerceResult.status === "fulfilled" ? commerceResult.value : null;

      const actionsResult = await Promise.resolve(
        options.actions.resolvePublicActions({
          place: profile,
          businessId: String(record.place.businessId),
          media,
          commerce,
          locale,
          publishedRevision: record.publishedRevision,
        }),
      ).then(
        (value) => ({ status: "fulfilled" as const, value }),
        () => ({ status: "rejected" as const }),
      );
      const actions =
        actionsResult.status === "fulfilled"
          ? actionsResult.value
          : Object.freeze<PublicPlacePresentationActions>({
              placeId: profile.id,
              businessId: String(record.place.businessId),
              destinationId: profile.destinationId,
              primaryAction: null,
              secondaryActions: Object.freeze([]),
            });

      if (
        actions.placeId !== profile.id ||
        actions.businessId !== String(record.place.businessId) ||
        actions.destinationId !== profile.destinationId
      ) {
        throw new Error("PUBLIC_PLACE_ACTION_SCOPE_MISMATCH");
      }

      // Media and action resolution can outlive an earlier inventory observation.
      const now = Date.now();
      const currentCommerce = commerce?.offers.some((offer) => offer.admission)
        ? Object.freeze({
            ...commerce,
            offers: Object.freeze(
              commerce.offers.filter((offer) => {
                const a = offer.admission;
                if (!a) return true;
                return (
                  !!scope &&
                  actionsResult.status === "fulfilled" &&
                  a.placeId === profile.id &&
                  a.businessId === actions.businessId &&
                  a.destinationId === profile.destinationId &&
                  a.publishedRevision === record.publishedRevision &&
                  now < Date.parse(offer.experienceStartsAt ?? "") &&
                  (offer.salesEndsAt === null ||
                    now < Date.parse(offer.salesEndsAt)) &&
                  (a.availability !== "available" ||
                    (Date.parse(a.observedAt) <= now &&
                      now < Date.parse(a.expiresAt)))
                );
              }),
            ),
          })
        : commerce;
      const detail = Object.freeze<PublicPlaceDetail>({
        profile,
        media,
        commerce: currentCommerce,
        actions,
        partial: Object.freeze({
          media: mediaInScope ? "ready" : "unavailable",
          commerce:
            commerceResult.status === "fulfilled" ? "ready" : "unavailable",
          actions:
            actionsResult.status === "fulfilled" ? "ready" : "unavailable",
        }),
        revision: Object.freeze({
          id: record.publishedRevisionId,
          number: record.publishedRevision,
        }),
      });
      return Object.freeze({
        detail,
        cache: publicPlaceCacheMetadata(
          "detail",
          `${record.publishedRevisionId}:${record.publishedRevision}`,
          detailCacheSeconds,
        ),
      });
    },
  });
}

export const publicPlaceApiRoutes = Object.freeze({
  map: "/api/places/v1/map",
  detailPrefix: "/api/places/v1/",
});

export interface PublicPlaceApiRequest {
  readonly trustedDestinationId?: unknown;
  readonly method: string;
  readonly pathname: string;
  readonly query?: Readonly<Record<string, unknown>>;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly locale?: string;
}

export interface PublicPlaceApiResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

type PublicPlaceReadModel = ReturnType<typeof createPublicPlaceReadModel>;

function apiResponse(
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): PublicPlaceApiResponse {
  return Object.freeze({
    status,
    headers: Object.freeze({
      "content-type": "application/json; charset=utf-8",
      ...headers,
    }),
    body,
  });
}

function cacheHeaders(
  cache: PublicPlaceCacheMetadata,
): Readonly<Record<string, string>> {
  return Object.freeze({
    etag: cache.etag,
    "cache-control": cache.cacheControl,
  });
}

function ifNoneMatch(request: PublicPlaceApiRequest): string {
  return (
    request.headers?.["if-none-match"] ??
    request.headers?.["If-None-Match"] ??
    ""
  );
}

function publicPlaceErrorStatus(error: unknown): number {
  const code = error instanceof Error ? error.message : "";
  return code.startsWith("PUBLIC_PLACE_") ? 400 : 500;
}

export async function handlePublicPlaceApiRequest(
  readModel: PublicPlaceReadModel,
  request: PublicPlaceApiRequest,
): Promise<PublicPlaceApiResponse | null> {
  if (request.method.toUpperCase() !== "GET") return null;
  let scope: PublicPlaceDestinationScope | null = null;
  if (Object.hasOwn(request, "trustedDestinationId")) {
    try {
      scope = validatePublicPlaceDestinationScope({
        destinationId: request.trustedDestinationId,
      });
    } catch {
      return apiResponse(
        404,
        { error: "PLACE_NOT_FOUND" },
        { "cache-control": "no-store" },
      );
    }
    if (
      request.pathname === publicPlaceApiRoutes.map &&
      request.query?.destinationId !== scope.destinationId
    ) {
      return apiResponse(
        404,
        { error: "PLACE_NOT_FOUND" },
        { "cache-control": "no-store" },
      );
    }
  }

  if (request.pathname === publicPlaceApiRoutes.map) {
    try {
      const result = scope
        ? await readModel.listMap(request.query ?? {}, scope)
        : await readModel.listMap(request.query ?? {});
      if (ifNoneMatch(request) === result.cache.etag) {
        return apiResponse(304, null, cacheHeaders(result.cache));
      }
      return apiResponse(200, result.page, cacheHeaders(result.cache));
    } catch (error) {
      const status = publicPlaceErrorStatus(error);
      return apiResponse(
        status,
        {
          error:
            status === 400
              ? "INVALID_PUBLIC_PLACE_QUERY"
              : "INTERNAL_SERVER_ERROR",
        },
        { "cache-control": "no-store" },
      );
    }
  }

  if (request.pathname.startsWith(publicPlaceApiRoutes.detailPrefix)) {
    const encodedPlaceId = request.pathname.slice(
      publicPlaceApiRoutes.detailPrefix.length,
    );
    if (!encodedPlaceId || encodedPlaceId.includes("/")) return null;
    let placeId: PlaceId;
    try {
      const decoded = decodeURIComponent(encodedPlaceId).trim();
      if (!/^[a-z0-9][a-z0-9_-]*$/u.test(decoded)) {
        return apiResponse(
          400,
          { error: "INVALID_PLACE_ID" },
          { "cache-control": "no-store" },
        );
      }
      placeId = decoded as PlaceId;
    } catch {
      return apiResponse(
        400,
        { error: "INVALID_PLACE_ID" },
        { "cache-control": "no-store" },
      );
    }

    try {
      const result = scope
        ? await readModel.getDetail(placeId, request.locale ?? "pt-BR", scope)
        : await readModel.getDetail(placeId, request.locale ?? "pt-BR");
      if (!result.detail || !result.cache) {
        return apiResponse(
          404,
          { error: "PLACE_NOT_FOUND" },
          { "cache-control": "no-store" },
        );
      }
      // Owner availability and module flags can change without a new Place revision.
      if (scope) {
        return apiResponse(200, result.detail, { "cache-control": "no-store" });
      }
      if (ifNoneMatch(request) === result.cache.etag) {
        return apiResponse(304, null, cacheHeaders(result.cache));
      }
      return apiResponse(200, result.detail, cacheHeaders(result.cache));
    } catch {
      return apiResponse(
        500,
        { error: "INTERNAL_SERVER_ERROR" },
        { "cache-control": "no-store" },
      );
    }
  }

  return null;
}
