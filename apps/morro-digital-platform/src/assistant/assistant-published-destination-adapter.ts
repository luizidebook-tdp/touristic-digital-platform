import type {
  AssistantContextManagerOptions,
  AssistantDialogResponse,
} from "@touristic/assistant";
import {
  normalizeSearchText,
  createSearchPresentationRows,
  getSearchPresentationCopy,
} from "@touristic/search";

import {
  exploreScope,
  loadExplorePublishedPlaces,
} from "../map/explore-canonical-identity.js";
import { getV1ExploreUiCopy } from "../map/explore-v1-i18n.js";
import { resolveAssistantContextualCategoryLabel } from "./assistant-contextual-state.js";
import type {
  DiscoveryMember,
  ExploreSearchResult,
} from "../map/explore-locations-control.js";
import { createPublicPlaceMapClient } from "../map/public-place-map-client-v2.js";
import { isValidDestination } from "../runtime/public-destination.js";
import {
  photosCopy,
  type AssistantDomainLanguage,
} from "./assistant-domain-copy.js";

const detailLocale = {
  pt: "pt-BR",
  en: "en-US",
  es: "es-ES",
  he: "he-IL",
} as const;

export interface PublishedAssistantLookupOptions {
  readonly currentDestination?: AssistantContextManagerOptions["currentDestination"];
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly isCurrent?: () => boolean;
}
type PublishedRow = ExploreSearchResult & {
  readonly source: "canonical";
  readonly placeId: string;
  readonly destinationId: string;
};

function readDestination(options: PublishedAssistantLookupOptions) {
  try {
    return options.currentDestination?.() ?? null;
  } catch {
    return null;
  }
}

/** New destinations only: a published, owner-bound catalog; never the V1 index. */
export function createPublishedAssistantLookup(
  options: PublishedAssistantLookupOptions,
) {
  const owner = readDestination(options);
  const destination = owner?.destination;
  if (
    owner?.source !== "destination-owner" ||
    !isValidDestination(destination) ||
    destination.id === "morro-de-sao-paulo" ||
    destination.modules.map !== true ||
    destination.modules.assistant !== true
  )
    return null;

  let scope: ReturnType<typeof exploreScope>;
  try {
    scope = exploreScope(destination);
  } catch {
    return null;
  }
  const { id, name, radiusMeters } = destination;
  const { latitude, longitude } = destination.center;
  const [west, south, east, north] = scope.bbox;
  if (
    ![west, south, east, north].every(Number.isFinite) ||
    west < -180 ||
    east > 180 ||
    south < -90 ||
    north > 90 ||
    west >= east ||
    south >= north ||
    longitude < west ||
    longitude > east ||
    latitude < south ||
    latitude > north
  )
    return null;

  let invalidated = false;
  const current = () => {
    try {
      if (
        options.signal?.aborted ||
        (options.isCurrent && !options.isCurrent()) ||
        readDestination(options) !== owner ||
        owner.source !== "destination-owner" ||
        owner.destination !== destination ||
        destination.id !== id ||
        destination.name !== name ||
        destination.radiusMeters !== radiusMeters ||
        destination.center.latitude !== latitude ||
        destination.center.longitude !== longitude ||
        destination.modules.map !== true ||
        destination.modules.assistant !== true
      ) {
        invalidated = true;
      }
    } catch {
      invalidated = true;
    }
    return !invalidated;
  };
  const assertCurrent = () => {
    if (!current()) throw new Error("ASSISTANT_DESTINATION_SUPERSEDED");
  };
  if (!current()) return null;
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    assertCurrent();
    const response = await (options.fetch ?? globalThis.fetch)(input, init);
    assertCurrent();
    return response;
  };
  const client = createPublicPlaceMapClient(fetcher, id);
  const validPlaceId = (value: unknown): value is string =>
    typeof value === "string" && /^[a-z0-9][a-z0-9_-]*$/u.test(value);
  const rows = async (): Promise<readonly PublishedRow[] | null> => {
    try {
      assertCurrent();
      const seen = new Set<string>();
      const result = await loadExplorePublishedPlaces(
        {
          ...client,
          async listMap(input) {
            assertCurrent();
            const page = await client.listMap(input);
            assertCurrent();
            for (const item of page.items) {
              if (
                !validPlaceId(item.id) ||
                seen.has(item.id) ||
                !item.name.trim() ||
                !item.category.trim() ||
                !Number.isFinite(item.lng) ||
                !Number.isFinite(item.lat) ||
                item.lng < west ||
                item.lng > east ||
                item.lat < south ||
                item.lat > north ||
                ("destinationId" in item && item.destinationId !== id)
              )
                throw new Error("ASSISTANT_PUBLISHED_PLACE_SCOPE_MISMATCH");
              seen.add(item.id);
            }
            return page;
          },
        },
        options.signal,
        scope,
      );
      assertCurrent();
      if (
        !result.every(
          (row): row is PublishedRow =>
            row.source === "canonical" &&
            row.destinationId === id &&
            validPlaceId(row.placeId),
        )
      )
        return null;
      return result;
    } catch {
      current();
      return null;
    }
  };
  const uniquePlace = async (query: string): Promise<PublishedRow | null> => {
    const normalized = normalizeSearchText(query);
    if (!normalized) return null;
    const published = await rows();
    if (!published || !current()) return null;
    const matches = published.filter(
      (row) => normalizeSearchText(row.name) === normalized,
    );
    return matches.length === 1 ? matches[0]! : null;
  };
  const detail = async (
    row: PublishedRow,
    language: AssistantDomainLanguage,
  ) => {
    try {
      if (!current() || row.destinationId !== id || !validPlaceId(row.placeId))
        return null;
      const locale = detailLocale[language];
      const result = await client.getDetail(row.placeId, {
        locale,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (
        !current() ||
        !result ||
        result.profile.id !== row.placeId ||
        result.profile.destinationId !== id ||
        result.actions.placeId !== row.placeId ||
        result.actions.destinationId !== id
      )
        return null;
      return result;
    } catch {
      current();
      return null;
    }
  };
  return { owner, destination, current, rows, uniquePlace, detail };
}
export type PublishedAssistantLookup = NonNullable<
  ReturnType<typeof createPublishedAssistantLookup>
>;

/** Only the live Explore selection owns ordering, coverage and OSM deduplication.
 * Never publish map callbacks or turn an informational row into a Place. */
export function publishedMapAnswer(
  response: AssistantDialogResponse,
  canonical: readonly ExploreSearchResult[],
  members: readonly DiscoveryMember[],
  destinationId: string,
  language: AssistantDomainLanguage,
  loading: boolean,
): AssistantDialogResponse | null {
  const metadata = response.metadata;
  if (typeof metadata?.query !== "string" || metadata.language !== language)
    return null;
  const locale = detailLocale[language].toLowerCase();
  if (members.length < canonical.length) return null;
  const results = [];
  const lines: string[] = [];
  const plain = (value: string) =>
    value.replace(/[<>]/gu, "").replace(/\s+/gu, " ").trim();
  for (const [index, item] of members.entries()) {
    if (!("destinationId" in item) || item.destinationId !== destinationId)
      return null;
    const { name, category } = item;
    let label = name;
    const published = canonical[index];
    if ("action" in item) {
      const { sourceReference, osmVersion } = item;
      if (
        published ||
        !item.currentGeneration?.() ||
        !sourceReference ||
        !Number.isSafeInteger(osmVersion) ||
        !osmVersion ||
        osmVersion < 1 ||
        (item.action === "editorial" && item.locale !== locale)
      )
        return null;
      results.push({
        name,
        category,
        destinationId,
        source: item.action,
        sourceReference,
        osmVersion,
        ...(item.action === "editorial" ? { locale } : {}),
      });
      label =
        item.action === "source"
          ? item.label + " · OpenStreetMap"
          : name + " · Editorial";
    } else {
      if (
        item.source !== "canonical" ||
        !item.placeId ||
        published?.placeId !== item.placeId ||
        published.name !== name ||
        published.category !== category
      )
        return null;
      results.push({
        name,
        category,
        destinationId,
        source: item.source,
        placeId: item.placeId,
      });
    }
    if (lines.length < 8)
      lines.push(
        `${lines.length + 1}. ${plain(label)} · ${plain(resolveAssistantContextualCategoryLabel(category, language) ?? category)}`,
      );
  }
  const count = results.length;
  if (!count && loading)
    return {
      text: {
        pt: "A lista do mapa ainda está carregando. Tente novamente em instantes.",
        en: "The map list is still loading. Try again shortly.",
        es: "La lista del mapa aún se está cargando. Inténtalo en un momento.",
        he: "רשימת המפה עדיין נטענת. נסו שוב בעוד רגע.",
      }[language],
      metadata: {
        ...metadata,
        source: "map",
        state: "loading",
        count,
        results,
      },
    };
  if (count === canonical.length) return response;
  return {
    text: [
      getV1ExploreUiCopy(language).searchResults(plain(metadata.query), count),
      ...lines,
    ].join(" "),
    metadata: {
      ...metadata,
      source: "map",
      state: count ? "resolved" : "empty",
      count,
      results,
    },
  };
}

export async function searchPublishedAssistantPlaces(
  lookup: PublishedAssistantLookup,
  query: string,
  language: AssistantDomainLanguage,
): Promise<AssistantDialogResponse | null> {
  const normalized = normalizeSearchText(query);
  if (!normalized) return null;
  const rows = await lookup.rows();
  if (!rows || !lookup.current()) return null;
  const tokens = normalized.split(/\s+/u).filter(Boolean);
  const results = rows
    .filter((row) => {
      const name = normalizeSearchText(row.name);
      return tokens.every((token) => name.includes(token));
    })
    .sort(
      (a, b) =>
        Number(normalizeSearchText(b.name) === normalized) -
          Number(normalizeSearchText(a.name) === normalized) ||
        a.name.localeCompare(b.name) ||
        a.placeId.localeCompare(b.placeId),
    )
    .slice(0, 8);
  const copy = getSearchPresentationCopy(language);
  const lines = createSearchPresentationRows(results).map(
    (row) => `${row.index}. ${row.icon} ${row.name}${row.description}`,
  );
  return {
    text: results.length
      ? [copy.resultsHeading(query), ...lines, copy.selectPrompt].join("\n")
      : copy.empty,
    // The Explore rail owns numbered canonical IDs. Do not create name-only options.
    metadata: {
      domain: "search",
      state: results.length ? "resolved" : "empty",
      source: "canonical",
      query,
      language,
      count: results.length,
      results,
      deterministic: true,
      exploreCommands: [
        {
          type: "show_search_results",
          query,
          status: results.length ? "ready" : "empty",
          results,
        },
      ],
    },
  };
}

export async function photosForPublishedAssistantPlace(
  lookup: PublishedAssistantLookup,
  place: string,
  language: AssistantDomainLanguage,
): Promise<AssistantDialogResponse | null> {
  const row = await lookup.uniquePlace(place);
  if (!row || !lookup.current()) return null;
  const detail = await lookup.detail(row, language);
  const media = detail?.media;
  const gallery = media?.gallery;
  if (
    !lookup.current() ||
    !detail ||
    !media ||
    media.placeId !== row.placeId ||
    ("destinationId" in media && media.destinationId !== row.destinationId) ||
    !Array.isArray(gallery)
  )
    return null;
  const images = [
    ...new Set(
      [media.coverImage, ...media.gallery]
        .map((image) => {
          const value = image?.providerReference;
          return typeof value === "string" ? value.trim() : null;
        })
        .filter(
          (value): value is string =>
            typeof value === "string" &&
            Array.from(value).every(
              (c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127,
            ) &&
            (/^https:\/\//u.test(value) || /^\/(?!\/)/u.test(value)),
        ),
    ),
  ];
  if (!images.length || !lookup.current()) return null;
  return {
    text: photosCopy(language, "resolved", detail.profile.name, images.length),
    metadata: {
      domain: "photos",
      state: "resolved",
      source: "canonical",
      place: detail.profile.name,
      placeId: row.placeId,
      destinationId: row.destinationId,
      images,
      presentation: "carousel",
    },
  };
}
