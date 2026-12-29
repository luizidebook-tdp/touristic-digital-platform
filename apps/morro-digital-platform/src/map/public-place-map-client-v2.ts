import type { ResolvedPublicDestination } from "../runtime/public-destination.js";
import type {
  PublicPlaceDetail,
  PublicPlaceMapItem,
  PublicPlaceMapPage,
} from "@touristic/business";

export interface PublicPlaceMapClient {
  listMap(input: {
    readonly destinationId: string;
    readonly bbox: readonly [number, number, number, number];
    readonly zoom: number;
    readonly category?: string;
    readonly cursor?: string | null;
    readonly signal?: AbortSignal;
  }): Promise<PublicPlaceMapPage>;
  getDetail(
    placeId: string,
    input?: Readonly<{ locale?: string; signal?: AbortSignal }>,
  ): Promise<PublicPlaceDetail | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isMapItem(value: unknown): value is PublicPlaceMapItem {
  if (!isRecord(value)) return false;
  const presentation = value.presentation;
  return Boolean(
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.category === "string" &&
    typeof value.lat === "number" &&
    Number.isFinite(value.lat) &&
    typeof value.lng === "number" &&
    Number.isFinite(value.lng) &&
    isRecord(presentation) &&
    typeof presentation.markerKey === "string" &&
    typeof presentation.priority === "number",
  );
}

function parseMapPage(value: unknown): PublicPlaceMapPage {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new Error("PUBLIC_PLACE_MAP_INVALID_RESPONSE");
  }
  if (!value.items.every(isMapItem)) {
    throw new Error("PUBLIC_PLACE_MAP_INVALID_ITEM");
  }
  if (value.nextCursor !== null && typeof value.nextCursor !== "string") {
    throw new Error("PUBLIC_PLACE_MAP_INVALID_CURSOR");
  }
  return Object.freeze({
    items: Object.freeze([...value.items]),
    nextCursor: value.nextCursor,
  });
}

function isPublicPlaceDetail(value: unknown): value is PublicPlaceDetail {
  if (!isRecord(value)) return false;
  const profile = value.profile;
  const actions = value.actions;
  const partial = value.partial;
  const revision = value.revision;
  return Boolean(
    isRecord(profile) &&
    typeof profile.id === "string" &&
    typeof profile.name === "string" &&
    typeof profile.categoryId === "string" &&
    isRecord(profile.location) &&
    typeof profile.location.latitude === "number" &&
    typeof profile.location.longitude === "number" &&
    isRecord(actions) &&
    typeof actions.placeId === "string" &&
    Array.isArray(actions.secondaryActions) &&
    isRecord(partial) &&
    isRecord(revision) &&
    typeof revision.id === "string" &&
    typeof revision.number === "number",
  );
}

export function createPublicPlaceMapClient(
  fetchImpl: typeof fetch = fetch,
  context?: string,
): PublicPlaceMapClient {
  if (
    context !== undefined &&
    (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(context) || context.length > 120)
  )
    throw new Error("PUBLIC_PLACE_INVALID_CONTEXT");
  const prefix = context ? "/d/" + context : "";
  return Object.freeze({
    async listMap(input: Parameters<PublicPlaceMapClient["listMap"]>[0]) {
      if (context && input.destinationId !== context)
        throw new Error("PUBLIC_PLACE_SCOPE_MISMATCH");
      const query = new URLSearchParams({
        destinationId: input.destinationId,
        bbox: input.bbox.join(","),
        zoom: String(input.zoom),
      });
      if (input.category) query.set("category", input.category);
      if (input.cursor) query.set("cursor", input.cursor);

      const response = await fetchImpl(
        `${prefix}/api/places/v1/map?${query.toString()}`,
        {
          method: "GET",
          ...(context ? { redirect: "error" as const } : {}),
          headers: { Accept: "application/json" },
          ...(input.signal ? { signal: input.signal } : {}),
        },
      );
      if (!response.ok) {
        throw new Error(`PUBLIC_PLACE_MAP_HTTP_${response.status}`);
      }
      return parseMapPage(await response.json());
    },

    async getDetail(
      placeId: string,
      input: Readonly<{ locale?: string; signal?: AbortSignal }> = {},
    ) {
      if (!/^[a-z0-9][a-z0-9_-]*$/u.test(placeId)) {
        throw new Error("PUBLIC_PLACE_INVALID_PLACE_ID");
      }
      const locale = input.locale?.trim() || "pt-BR";
      const response = await fetchImpl(
        `${prefix}/api/places/v1/${encodeURIComponent(placeId)}?locale=${encodeURIComponent(locale)}`,
        {
          method: "GET",
          ...(context ? { redirect: "error" as const } : {}),
          headers: { Accept: "application/json", "Accept-Language": locale },
          ...(input.signal ? { signal: input.signal } : {}),
        },
      );
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new Error(`PUBLIC_PLACE_DETAIL_HTTP_${response.status}`);
      }
      const body: unknown = await response.json();
      if (!isPublicPlaceDetail(body)) {
        throw new Error("PUBLIC_PLACE_DETAIL_INVALID_RESPONSE");
      }
      if (
        context &&
        (body.profile.destinationId !== context ||
          body.actions.destinationId !== context ||
          body.profile.id !== placeId ||
          body.actions.placeId !== placeId)
      )
        throw new Error("PUBLIC_PLACE_SCOPE_MISMATCH");
      return body;
    },
  });
}

// Keep one loader per map. Abort its lifetime signal when the active context changes.
export function createEditorialMapLoader(fetchImpl: typeof fetch = fetch) {
  let active: AbortController | undefined;
  return async function load(
    context: ResolvedPublicDestination | null,
    language: string,
    bbox: Parameters<PublicPlaceMapClient["listMap"]>[0]["bbox"],
    lifetime: AbortSignal,
    limit = 100,
  ) {
    const prior = active;
    active = new AbortController();
    const controller = active;
    prior?.abort();
    const signal = AbortSignal.any([controller.signal, lifetime]);
    signal.throwIfAborted();
    const d = context?.destination;
    const locale = language.replaceAll("_", "-").toLowerCase();
    if (
      !d ||
      context.source !== "destination-owner" ||
      d.modules?.map !== true ||
      typeof d.id !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(d.id) ||
      d.id.length > 120 ||
      !Number.isSafeInteger(d.radiusMeters) ||
      d.radiusMeters < 100 ||
      d.radiusMeters > 100000 ||
      !Number.isFinite(d.center?.latitude) ||
      Math.abs(d.center.latitude) > 89 ||
      !Number.isFinite(d.center?.longitude) ||
      Math.abs(d.center.longitude) > 180 ||
      !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale) ||
      locale.length > 40 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      bbox.length !== 4 ||
      !Array.from(bbox).every(Number.isFinite) ||
      bbox[0] < -180 ||
      bbox[2] > 180 ||
      bbox[1] < -90 ||
      bbox[3] > 90 ||
      bbox[0] >= bbox[2] ||
      bbox[1] >= bbox[3]
    )
      throw new Error("EDITORIAL_INVALID_SCOPE");
    const {
      id,
      radiusMeters,
      center: { latitude, longitude },
    } = d;
    const [west, south, east, north] = bbox;
    function check() {
      if (
        context?.destination !== d ||
        context?.source !== "destination-owner" ||
        d?.id !== id ||
        d?.modules?.map !== true ||
        d.radiusMeters !== radiusMeters ||
        d.center?.latitude !== latitude ||
        d.center?.longitude !== longitude
      )
        controller.abort();
      signal.throwIfAborted();
    }
    const params = new URLSearchParams({
      destinationId: id,
      projection: "editorial",
      locale,
      bbox: bbox.join(","),
      limit: String(limit),
    });
    try {
      const pages: unknown[] = [];
      let collectionVersion: string | undefined;
      let previous = "",
        count = 0;
      const invalid = () => new Error("EDITORIAL_INVALID_PAGE");
      for (;;) {
        check();
        const response = await fetchImpl(
          `/d/${id}/api/places/v1/map?${params}`,
          {
            method: "GET",
            headers: { Accept: "application/json" },
            redirect: "error",
            cache: "no-store",
            credentials: "omit",
            signal,
          },
        );
        check();
        if (response.status !== 200)
          throw new Error(`EDITORIAL_HTTP_${response.status}`);
        const page: unknown = await response.json();
        check();
        if (
          !isRecord(page) ||
          !Array.isArray(page.items) ||
          page.items.length > limit ||
          (page.nextCursor !== null && page.items.length !== limit)
        )
          throw invalid();
        for (const item of page.items) {
          if (
            ++count > 250 ||
            !isRecord(item) ||
            item.destinationId !== id ||
            item.locale !== locale ||
            typeof item.sourceReference !== "string" ||
            item.sourceReference.length > 240 ||
            !/^osm:(node|way|relation):[1-9][0-9]*$/u.test(
              item.sourceReference,
            ) ||
            item.sourceReference <= previous ||
            typeof item.latitude !== "number" ||
            !(item.latitude >= south && item.latitude <= north) ||
            typeof item.longitude !== "number" ||
            !(item.longitude >= west && item.longitude <= east)
          )
            throw invalid();
          previous = item.sourceReference;
        }
        if (pages.length || page.nextCursor !== null) {
          const version = page.collectionVersion;
          if (typeof version !== "string" || !/^[0-9a-f]{64}$/u.test(version))
            throw invalid();
          if (collectionVersion !== undefined && collectionVersion !== version)
            throw new Error("EDITORIAL_COLLECTION_CHANGED");
          collectionVersion = version;
        }
        pages.push(page);
        if (page.nextCursor === null) break;
        if (
          count >= 250 ||
          page.nextCursor !== ["editorial1", id, locale, previous].join("|")
        )
          throw invalid();
        params.set("cursor", page.nextCursor);
      }
      const { editorialPlaces } =
        await import("./editorial-place-presentation.js");
      check();
      const result = editorialPlaces(context, locale, pages, signal);
      if (!result) throw invalid();
      return result;
    } catch (error) {
      check();
      throw error;
    }
  };
}

// Independent from the verified/editorial loader: a missing discovery snapshot
// must not suppress the editorial or commercial map.
export function createSourceReportedOsmLoader(fetchImpl: typeof fetch = fetch) {
  let active: AbortController | undefined;
  return async function load(
    context: ResolvedPublicDestination | null,
    language: string,
    bbox: Parameters<PublicPlaceMapClient["listMap"]>[0]["bbox"],
    lifetime: AbortSignal,
    limit = 100,
  ) {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const signal = AbortSignal.any([controller.signal, lifetime]);
    signal.throwIfAborted();
    const d = context?.destination;
    const locale = language.replaceAll("_", "-").toLowerCase();
    if (
      !context ||
      context.source !== "destination-owner" ||
      !d ||
      d.modules?.map !== true ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(d.id) ||
      d.id.length > 120 ||
      !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale) ||
      locale.length > 40 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(d.radiusMeters) ||
      d.radiusMeters < 100 ||
      d.radiusMeters > 3000 ||
      !Number.isFinite(d.center?.latitude) ||
      Math.abs(d.center.latitude) > 89 ||
      !Number.isFinite(d.center?.longitude) ||
      Math.abs(d.center.longitude) > 180 ||
      bbox.length !== 4 ||
      !bbox.every(Number.isFinite) ||
      bbox[0] < -180 ||
      bbox[1] < -90 ||
      bbox[2] > 180 ||
      bbox[3] > 90 ||
      bbox[0] >= bbox[2] ||
      bbox[1] >= bbox[3]
    )
      throw new Error("OSM_SOURCE_INVALID_SCOPE");
    const id = d.id;
    const radius = d.radiusMeters;
    const { latitude, longitude } = d.center;
    const check = () => {
      if (
        context.source !== "destination-owner" ||
        context.destination !== d ||
        d.id !== id ||
        d.modules?.map !== true ||
        d.radiusMeters !== radius ||
        d.center?.latitude !== latitude ||
        d.center?.longitude !== longitude
      )
        controller.abort();
      signal.throwIfAborted();
    };
    const params = new URLSearchParams({
      projection: "osm-source",
      destinationId: id,
      locale,
      bbox: bbox.join(","),
      limit: String(limit),
    });
    const pages: unknown[] = [];
    const cursors = new Set<string>();
    let count = 0;
    const { sourceReportedOsmPlaces, SOURCE_OSM_MAX_POINTS } =
      await import("./editorial-place-presentation.js");
    check();
    try {
      for (;;) {
        check();
        const res = await fetchImpl(`/d/${id}/api/places/v1/map?${params}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
          signal,
        });
        check();
        if (res.status !== 200)
          throw new Error(`OSM_SOURCE_HTTP_${res.status}`);
        const page: unknown = await res.json();
        check();
        if (
          !isRecord(page) ||
          page.destinationId !== id ||
          !Array.isArray(page.items) ||
          page.items.length > limit ||
          (page.nextCursor !== null && page.items.length !== limit) ||
          (count += page.items.length) > SOURCE_OSM_MAX_POINTS
        )
          throw new Error("OSM_SOURCE_INVALID_PAGE");
        for (const row of page.items)
          if (
            !isRecord(row) ||
            typeof row.latitude !== "number" ||
            !(row.latitude >= bbox[1] && row.latitude <= bbox[3]) ||
            typeof row.longitude !== "number" ||
            !(row.longitude >= bbox[0] && row.longitude <= bbox[2])
          )
            throw new Error("OSM_SOURCE_INVALID_POINT");
        pages.push(page);
        if (page.nextCursor === null) break;
        if (
          count >= SOURCE_OSM_MAX_POINTS ||
          typeof page.nextCursor !== "string" ||
          !page.nextCursor ||
          page.nextCursor.length > 512 ||
          cursors.has(page.nextCursor)
        )
          throw new Error("OSM_SOURCE_INVALID_CURSOR");
        cursors.add(page.nextCursor);
        params.set("cursor", page.nextCursor);
      }
      check();
      const catalog = sourceReportedOsmPlaces(context, pages, signal);
      if (!catalog) throw new Error("OSM_SOURCE_INVALID_PAGE");
      return catalog;
    } catch (error) {
      check();
      throw error;
    }
  };
}
