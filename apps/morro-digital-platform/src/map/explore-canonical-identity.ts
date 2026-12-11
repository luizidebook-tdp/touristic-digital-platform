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
import type { PublicPlaceMapClient } from "./public-place-map-client-v2.js";

export const EXPLORE_DESTINATION_ID = "morro-de-sao-paulo";
export const EXPLORE_DESTINATION_BBOX = [
  -39.05, -13.5, -38.89, -13.35,
] as const;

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
): readonly ExploreMapLocation[] {
  const eligible = published.filter(
    (row) =>
      row.source === "canonical" &&
      Boolean(row.placeId?.trim()) &&
      (!row.destinationId || row.destinationId === EXPLORE_DESTINATION_ID),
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
  for (const row of local) {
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

/** Install only a complete snapshot; cursor cycles and limits never become data. */
export async function loadExplorePublishedPlaces(
  client: PublicPlaceMapClient,
  signal?: AbortSignal,
): Promise<readonly ExploreSearchResult[]> {
  const rows = new Map<string, ExploreSearchResult>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    signal?.throwIfAborted();
    const result = await client.listMap({
      destinationId: EXPLORE_DESTINATION_ID,
      bbox: EXPLORE_DESTINATION_BBOX,
      zoom: 13,
      cursor,
      ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    for (const item of result.items)
      rows.set(
        item.id,
        Object.freeze({
          name: item.name,
          category: item.category,
          latitude: item.lat,
          longitude: item.lng,
          source: "canonical",
          placeId: item.id,
          destinationId: EXPLORE_DESTINATION_ID,
        }),
      );
    if (result.nextCursor === null) return Object.freeze([...rows.values()]);
    if (cursors.has(result.nextCursor))
      throw new Error("EXPLORE_CATALOG_CURSOR_CYCLE");
    cursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  throw new Error("EXPLORE_CATALOG_PAGE_LIMIT");
}
