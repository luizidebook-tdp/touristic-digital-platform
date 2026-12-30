import {
  morroV1SearchCatalog,
  normalizeSearchText,
  searchCatalog,
} from "@touristic/search";
import {
  createPublicPlaceMapClient,
  type PublicPlaceMapClient,
} from "../map/public-place-map-client-v2.js";
import type { ResolvedPublicDestination } from "../runtime/public-destination.js";
import type { ExploreSearchResult } from "../map/explore-locations-control.js";
import {
  morroScope,
  exploreScope,
  mergeExplorePlaceCatalog,
  publishedOsmFields,
  uniqueExplorePlaceIdentities,
} from "../map/explore-canonical-identity.js";
import { getShellPresentationCopy } from "../runtime/shell-v1-i18n.js";

const BBOX = [-39.05, -13.5, -38.89, -13.35] as const;
export interface ManualSearchSnapshot {
  readonly source: "canonical" | "local" | "map";
  readonly results: readonly ExploreSearchResult[];
}

const localPlaces = morroV1SearchCatalog
  .filter(
    (item) =>
      item.longitude >= BBOX[0] &&
      item.longitude <= BBOX[2] &&
      item.latitude >= BBOX[1] &&
      item.latitude <= BBOX[3],
  )
  .map(({ name, category, latitude, longitude, aliases }) => ({
    name,
    category,
    latitude,
    longitude,
    ...(aliases ? { aliases } : {}),
    source: "local" as const,
  }));

function sameCoordinates(
  a: ExploreSearchResult,
  b: ExploreSearchResult,
): boolean {
  return a.latitude === b.latitude && a.longitude === b.longitude;
}

export function manualSearchResultLabel(
  place: ExploreSearchResult,
  results: readonly ExploreSearchResult[],
  locale: string,
): string {
  const name = normalizeSearchText(place.name);
  const homonyms = results.filter(
    (other) => other !== place && normalizeSearchText(other.name) === name,
  );
  if (!homonyms.length) return place.name;
  const categories: Readonly<Record<string, string>> =
    getShellPresentationCopy(locale).assistantCategoryLabels;
  const category = Object.hasOwn(categories, place.category)
    ? categories[place.category]
    : place.category;
  const parts = [place.name, category];
  const peers = homonyms.filter((other) => other.category === place.category);
  if (peers.length) {
    parts.push(`${place.latitude}, ${place.longitude}`);
    if (place.placeId && peers.some((other) => sameCoordinates(other, place)))
      parts.push(place.placeId);
  }
  return parts.join(" · ");
}

/** Searches the published map projection, not a private catalog or an AI service. */
export function createManualPlaceSearch(
  client?: PublicPlaceMapClient,
  resolved?: ResolvedPublicDestination | null,
) {
  // Only legacy callers omit the context. An explicit missing context is pending.
  const legacy = arguments.length < 2;
  return async (
    query: string,
    category = "",
    signal?: AbortSignal,
  ): Promise<ManualSearchSnapshot> => {
    const destination = resolved?.destination;
    if (!legacy && !destination)
      throw new Error("MANUAL_SEARCH_SCOPE_REQUIRED");
    if (
      destination &&
      (destination.modules?.map !== true ||
        !(
          resolved?.source === "destination-owner" ||
          (resolved?.source === "static-fallback" &&
            destination.id === morroScope.destinationId)
        ) ||
        typeof destination.id !== "string" ||
        !destination.id ||
        (client && destination.id !== morroScope.destinationId))
    )
      throw new Error("MANUAL_SEARCH_SCOPE_INVALID");
    const scope = destination ? exploreScope(destination) : morroScope;
    const { destinationId, bbox } = scope;
    const morro = destinationId === morroScope.destinationId;
    if (
      bbox.length !== 4 ||
      !bbox.every(Number.isFinite) ||
      bbox[0] >= bbox[2] ||
      bbox[1] >= bbox[3] ||
      bbox[0] < -180 ||
      bbox[2] > 180 ||
      bbox[1] < -90 ||
      bbox[3] > 90
    )
      throw new Error("MANUAL_SEARCH_SCOPE_INVALID");
    const api =
      client ??
      createPublicPlaceMapClient(fetch, morro ? undefined : destinationId);
    const items = new Map<string, ExploreSearchResult>();
    const cursors = new Set<string>();
    let cursor: string | null = null;
    const filter = (rows: readonly ExploreSearchResult[]) => {
      const filtered = category
        ? rows.filter((item) => item.category === category)
        : rows;
      return query.trim()
        ? searchCatalog(filtered, query).map((match) => match.item)
        : filtered;
    };
    try {
      for (let page = 0; page < 20; page += 1) {
        signal?.throwIfAborted();
        const result = await api.listMap({
          destinationId,
          bbox,
          zoom: 13,
          ...(category ? { category } : {}),
          cursor,
          ...(signal ? { signal } : {}),
        });
        signal?.throwIfAborted();
        for (const item of result.items) {
          if (
            !morro &&
            (!item.id.trim() ||
              item.id !== item.id.trim() ||
              !Number.isFinite(item.lng) ||
              !Number.isFinite(item.lat) ||
              item.lng < bbox[0] ||
              item.lng > bbox[2] ||
              item.lat < bbox[1] ||
              item.lat > bbox[3] ||
              ("destinationId" in item && item.destinationId !== destinationId))
          )
            throw new Error("MANUAL_SEARCH_ITEM_SCOPE_MISMATCH");
          items.set(item.id, {
            name: item.name,
            category: item.category,
            latitude: item.lat,
            longitude: item.lng,
            placeId: item.id,
            ...publishedOsmFields(item, destinationId),
            ...(!morro ? { destinationId } : {}),
            source: "canonical",
          });
        }
        if (result.nextCursor === null) {
          if (!morro)
            return {
              source: "canonical",
              results: filter([...items.values()]),
            };
          const published = mergeExplorePlaceCatalog(
            [...items.values()],
            undefined,
            category || undefined,
          ).filter(
            (row): row is ExploreSearchResult =>
              "source" in row &&
              row.source === "canonical" &&
              "placeId" in row &&
              Boolean(row.placeId && items.has(row.placeId)),
          );
          // Rank with legacy metadata, but never label a published non-beach
          // with the generic local "praia" tag on return from its detail.
          const present = (row: ExploreSearchResult): ExploreSearchResult => {
            const current = row.placeId && items.get(row.placeId);
            if (!current || current.area || current.category === "beaches")
              return row;
            const { area, ...rest } = row;
            return area === "praia" ? rest : row;
          };
          const normalized = normalizeSearchText(query);
          // Named beaches are map features even when they have no business profile.
          const beach =
            (!category || category === "beaches") && normalized
              ? localPlaces.find(
                  (row) =>
                    row.category === "beaches" &&
                    [row.name, ...(row.aliases ?? [])].some(
                      (alias) => normalizeSearchText(alias) === normalized,
                    ),
                )
              : undefined;
          if (beach) {
            const beachName = normalizeSearchText(beach.name);
            const samePlace = published.filter(
              (row) =>
                row.category === beach.category &&
                normalizeSearchText(row.name) === beachName &&
                sameCoordinates(row, beach),
            );
            // Apply a map alias to a published ID only when the match is unique.
            const first = samePlace.length === 1 ? samePlace[0]! : beach;
            return {
              source: first.source === "canonical" ? "canonical" : "map",
              results: [
                first,
                ...filter(published)
                  .filter((row) => row !== first)
                  .map(present),
              ],
            };
          }
          return {
            source: "canonical",
            results: filter(published).map(present),
          };
        }
        if (cursors.has(result.nextCursor))
          throw new Error("MANUAL_SEARCH_CURSOR_CYCLE");
        cursors.add(result.nextCursor);
        cursor = result.nextCursor;
      }
      throw new Error("MANUAL_SEARCH_PAGE_LIMIT");
    } catch (error) {
      if (signal?.aborted || !morro) throw error;
      // The legacy index is explicitly local, with no canonical ID or availability claim.
      return {
        source: "local",
        results: uniqueExplorePlaceIdentities(filter(localPlaces), false),
      };
    }
  };
}
