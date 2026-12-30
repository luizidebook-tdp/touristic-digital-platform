import type { PublicDestinationConfig } from "../runtime/public-destination.js";
import { legacyPlaceIdentityProjection } from "./explore-legacy-identity-projection.js";
import { legacyCommercialSourceKey } from "../migration/legacy-commercial-place-mapping.js";
import {
  morroV1SearchCatalog,
  type MorroV1SearchCatalogItem,
} from "@touristic/search";
import type {
  ExploreMapLocation,
  ExploreSearchResult,
} from "./explore-locations-control.js";
import type { PublicPlaceMapItem } from "@touristic/business";
import type { PublicPlaceMapClient } from "./public-place-map-client-v2.js";

export const EXPLORE_DESTINATION_ID = "morro-de-sao-paulo";
export const EXPLORE_DESTINATION_BBOX = [
  -39.05, -13.5, -38.89, -13.35,
] as const;

export type Scope = Pick<
  Parameters<PublicPlaceMapClient["listMap"]>[0],
  "destinationId" | "bbox"
>;
export const morroScope: Scope = {
  destinationId: EXPLORE_DESTINATION_ID,
  bbox: EXPLORE_DESTINATION_BBOX,
};
export function exploreScope(
  d: Pick<PublicDestinationConfig, "id" | "center" | "radiusMeters">,
): Scope {
  if (d.id === EXPLORE_DESTINATION_ID) return morroScope;
  const { latitude: y, longitude: x } = d.center;
  const k = Math.PI / 180,
    r = d.radiusMeters / 6371000;
  const dy = r / k,
    dx = Math.asin(Math.sin(r) / Math.cos(y * k)) / k;
  if (
    ![x, y, dx, dy].every(Number.isFinite) ||
    dy <= 0 ||
    Math.abs(y) + dy >= 90 ||
    Math.abs(x) + dx > 180
  )
    throw new Error("EXPLORE_SCOPE_INVALID");
  return { destinationId: d.id, bbox: [x - dx, y - dy, x + dx, y + dy] };
}
export function inScope(row: ExploreMapLocation, scope?: Scope): boolean {
  if (!scope) return false;
  if (scope.destinationId === EXPLORE_DESTINATION_ID)
    return (
      !("destinationId" in row) ||
      !row.destinationId ||
      row.destinationId === scope.destinationId
    );
  const [w, s, e, n] = scope.bbox;
  return (
    "source" in row &&
    row.source === "canonical" &&
    "destinationId" in row &&
    row.destinationId === scope.destinationId &&
    "placeId" in row &&
    Boolean(row.placeId?.trim()) &&
    row.longitude >= w &&
    row.longitude <= e &&
    row.latitude >= s &&
    row.latitude <= n
  );
}

// One establishment, with two historical discovery memberships. This is an
// explicit compatibility alias, never a cross-category name matching rule.
const sourceAliases: Readonly<Record<string, string>> = Object.freeze({
  "attractions:toca-do-morcego:-13.3766787:-38.9172057":
    "nightlife:toca-do-morcego:-13.3766787:-38.9172057",
});
const resolved = new WeakMap<object, ExploreMapLocation>();

export function resolveExplorePlaceIdentity<T extends ExploreMapLocation>(
  location: T,
  destinationId?: string,
): T;
export function resolveExplorePlaceIdentity(
  location: ExploreMapLocation,
  destinationId = EXPLORE_DESTINATION_ID,
): ExploreMapLocation {
  if (
    "destinationId" in location &&
    location.destinationId &&
    location.destinationId !== destinationId
  )
    return location;
  if ("source" in location && location.source === "canonical") return location;
  if (destinationId !== EXPLORE_DESTINATION_ID) return location;
  // External geocoder results cannot borrow a legacy business identity.
  if ("source" in location && location.source === "mapbox") return location;
  const cached = resolved.get(location);
  if (cached) return cached;
  const sourceKey = legacyCommercialSourceKey(location);
  const alias = sourceAliases[sourceKey];
  const mapping = legacyPlaceIdentityProjection[alias ?? sourceKey];
  if (!mapping) return location;
  const [placeId, businessId] = mapping;
  const result = Object.freeze({
    ...location,
    source: "canonical" as const,
    placeId,
    businessId,
    destinationId,
  });
  resolved.set(location, result);
  return result;
}

export function uniqueExplorePlaceIdentities<T extends ExploreMapLocation>(
  locations: readonly T[],
  project = true,
): readonly T[] {
  const ids = new Set<string>();
  return Object.freeze(
    locations
      .filter((location) => {
        const row = resolveExplorePlaceIdentity(location);
        if (
          !("placeId" in row) ||
          typeof row.placeId !== "string" ||
          !row.placeId
        )
          return true;
        if (ids.has(row.placeId)) return false;
        ids.add(row.placeId);
        return true;
      })
      .map((row) => (project ? resolveExplorePlaceIdentity(row) : row)),
  );
}

export function mergeExplorePlaceCatalog(
  published: readonly ExploreSearchResult[],
  local: readonly MorroV1SearchCatalogItem[] = morroV1SearchCatalog,
  category?: string,
  scope: Scope = morroScope,
): readonly ExploreMapLocation[] {
  const eligible = published.filter(
    (row) =>
      row.source === "canonical" &&
      Boolean(row.placeId?.trim()) &&
      inScope(row, scope),
  );
  const byId = new Map(eligible.map((row) => [row.placeId, row]));
  const bySource = new Map<string, ExploreSearchResult | null>();
  for (const row of eligible) {
    const key = legacyCommercialSourceKey(row);
    bySource.set(key, bySource.has(key) ? null : row);
  }
  const result: ExploreMapLocation[] = [];
  const seen = new Set<string>();
  const add = (row: ExploreMapLocation) => {
    const identity = resolveExplorePlaceIdentity(row);
    const id = "placeId" in identity ? identity.placeId : undefined;
    const key = id || `local:${legacyCommercialSourceKey(identity)}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(identity);
  };
  for (const row of scope.destinationId === EXPLORE_DESTINATION_ID
    ? local
    : []) {
    if (category && row.category !== category) continue;
    const identity = resolveExplorePlaceIdentity(row);

    const current =
      "placeId" in identity && typeof identity.placeId === "string"
        ? byId.get(identity.placeId)
        : bySource.get(legacyCommercialSourceKey(row));
    // Keep legacy tags/aliases only for discovery. Published detail owns the UI.
    add(
      current
        ? Object.freeze({
            ...identity,
            ...current,
            category: category ?? row.category,
            aliases: Object.freeze([
              ...new Set([
                ...(row.aliases ?? []),
                row.name,
                ...(current.aliases ?? []),
              ]),
            ]),
          })
        : identity,
    );
  }
  for (const row of eligible)
    if (!category || row.category === category) add(row);
  return Object.freeze(result);
}

/** Only the published map port may supply identity. Source labels are not keys. */
export function publishedOsmFields(
  item: PublicPlaceMapItem,
  destinationId: string,
) {
  const pin = item.osmIdentity;
  if (
    !pin ||
    pin.destinationId !== destinationId ||
    ("destinationId" in item && item.destinationId !== destinationId) ||
    pin.provider !== "openstreetmap" ||
    typeof pin.sourceReference !== "string" ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(pin.sourceReference) ||
    !/^[a-z0-9][a-z0-9_-]{0,159}$/u.test(item.id) ||
    !["beaches", "hotels", "restaurants"].includes(item.category) ||
    ![pin.linkRevision, pin.publishedRevision, pin.osmVersion].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    )
  )
    return {};
  const alias =
    typeof pin.alias === "string" && pin.alias.length <= 160
      ? pin.alias.trim()
      : "";
  return {
    osmIdentity: Object.freeze({
      destinationId,
      provider: pin.provider,
      sourceReference: pin.sourceReference,
      osmVersion: pin.osmVersion,
      linkRevision: pin.linkRevision,
      publishedRevision: pin.publishedRevision,
    }),
    ...(alias ? { aliases: Object.freeze([alias]) } : {}),
  };
}

type Edition = {
  provider?: string;
  destinationId: string;
  sourceReference: string;
  osmVersion?: number;
};
export function osmEdition(point: Edition) {
  return JSON.stringify([
    point.destinationId,
    point.provider === undefined ? "openstreetmap" : point.provider,
    point.sourceReference,
    point.osmVersion,
  ]);
}

// Both inputs are OSM catalogs. Never collapse another version, a different
// destination or two competing published places into a commercial identity.
export function publishedOsmIndex(
  rows: readonly ExploreSearchResult[],
  scope: Scope,
) {
  const pins = new Map<string, ExploreSearchResult | null>();
  for (const row of rows) {
    const pin = row.osmIdentity;
    if (
      row.source !== "canonical" ||
      !row.placeId ||
      row.destinationId !== scope.destinationId ||
      !inScope(row, scope) ||
      !pin ||
      pin.provider !== "openstreetmap" ||
      pin.destinationId !== scope.destinationId
    )
      continue;
    pins.set(pin.sourceReference, pins.has(pin.sourceReference) ? null : row);
  }
  const places = [...pins.values()].filter((row) => row !== null);
  return {
    places,
    covers(point: Edition) {
      const pin = pins.get(point.sourceReference)?.osmIdentity;
      return !!pin && osmEdition(pin) === osmEdition(point);
    },
  };
}

/** Install only a complete snapshot; cursor cycles and limits never become data. */
export async function loadExplorePublishedPlaces(
  client: PublicPlaceMapClient,
  signal?: AbortSignal,
  scope: Scope = morroScope,
): Promise<readonly ExploreSearchResult[]> {
  const rows = new Map<string, ExploreSearchResult>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    signal?.throwIfAborted();
    const result = await client.listMap({
      destinationId: scope.destinationId,
      bbox: scope.bbox,
      zoom: 13,
      cursor,
      ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    for (const item of result.items) {
      const [w, s, e, n] = scope.bbox;
      if (
        scope.destinationId !== EXPLORE_DESTINATION_ID &&
        (item.lng < w ||
          item.lng > e ||
          item.lat < s ||
          item.lat > n ||
          ("destinationId" in item &&
            item.destinationId !== scope.destinationId))
      )
        throw new Error("EXPLORE_ROW_OUT_OF_SCOPE");
      // A cursor must not cross two generations of the same linked Place.
      if (
        rows.has(item.id) &&
        (rows.get(item.id)?.osmIdentity || item.osmIdentity)
      )
        throw new Error("EXPLORE_CATALOG_PIN_CONFLICT");
      rows.set(
        item.id,
        Object.freeze({
          name: item.name,
          category: item.category,
          latitude: item.lat,
          longitude: item.lng,
          source: "canonical",
          placeId: item.id,
          destinationId: scope.destinationId,
          ...publishedOsmFields(item, scope.destinationId),
        }),
      );
    }
    if (result.nextCursor === null) return Object.freeze([...rows.values()]);
    if (cursors.has(result.nextCursor))
      throw new Error("EXPLORE_CATALOG_CURSOR_CYCLE");
    cursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  throw new Error("EXPLORE_CATALOG_PAGE_LIMIT");
}
