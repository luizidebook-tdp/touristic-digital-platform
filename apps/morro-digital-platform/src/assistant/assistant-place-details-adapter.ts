import type { AssistantContextManagerOptions } from "@touristic/assistant";
import { normalizeSearchText } from "@touristic/search";

import { morroDeSaoPauloDestination } from "../config/destination.js";
import { createPublicPlaceMapClient } from "../map/public-place-map-client-v2.js";
import { resolveMorroAssistantDestinationV1 } from "./assistant-v1-place-resolver.js";
import type { PublishedAssistantLookup } from "./assistant-published-destination-adapter.js";
import type { AssistantDomainLanguage } from "./assistant-domain-copy.js";

const CANONICAL_DESTINATION_ID = "morro-de-sao-paulo";
const CANONICAL_DESTINATION_BBOX = Object.freeze([
  -39.05, -13.5, -38.89, -13.35,
] as const);
const CANONICAL_DESTINATION_ZOOM = 13;

export interface AssistantPlaceDetails {
  readonly name: string;
  readonly address: string | null;
  readonly category: string | null;
  readonly openNow: boolean | null;
  readonly phone: string | null;
  readonly website: string | null;
  readonly mapboxId: string | null;
  readonly source?: "canonical";
  readonly placeId?: string;
  readonly destinationId?: string;
  readonly description?: string | null;
}

export interface AssistantPlaceDetailsAdapterOptions {
  readonly currentDestination?: AssistantContextManagerOptions["currentDestination"];
  readonly signal?: AbortSignal;
  readonly accessToken?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly language?: string;
  readonly now?: Date;
}

type UnknownRecord = Readonly<Record<string, unknown>>;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null
    ? (value as UnknownRecord)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function booleanValue(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function coordinates(feature: UnknownRecord): readonly [number, number] | null {
  const geometry = asRecord(feature.geometry);
  const raw = geometry?.coordinates;
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const longitude: unknown = raw[0];
  const latitude: unknown = raw[1];
  return typeof longitude === "number" && typeof latitude === "number"
    ? [longitude, latitude]
    : null;
}

function distanceSquared(
  feature: UnknownRecord,
  longitude: number,
  latitude: number,
): number {
  const point = coordinates(feature);
  if (!point) return Number.POSITIVE_INFINITY;
  return (point[0] - longitude) ** 2 + (point[1] - latitude) ** 2;
}

function selectNearestFeature(
  payload: unknown,
  longitude: number,
  latitude: number,
): UnknownRecord | null {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.features)) return null;
  const features = record.features
    .map(asRecord)
    .filter((feature): feature is UnknownRecord => feature !== null);
  if (features.length === 0) return null;
  return features.reduce((best, candidate) =>
    distanceSquared(candidate, longitude, latitude) <
    distanceSquared(best, longitude, latitude)
      ? candidate
      : best,
  );
}

function categoryLabel(
  properties: UnknownRecord,
  fallback: string | null,
): string | null {
  const categories = properties.poi_category;
  if (Array.isArray(categories)) {
    const first = categories.find(
      (category): category is string =>
        typeof category === "string" && Boolean(category.trim()),
    );
    if (first) return first;
  }

  const labels: Readonly<Record<string, string>> = {
    beaches: "Praia",
    restaurants: "Restaurante",
    hotels: "Hospedagem",
    shops: "Loja",
    transport: "Transporte",
    attractions: "Atração",
    nightlife: "Vida Noturna",
    emergencies: "Emergência",
    tours: "Passeio",
  };
  return fallback ? (labels[fallback] ?? fallback) : null;
}

function normalizeDetails(
  feature: UnknownRecord,
  place: string,
  fallbackCategory: string | null,
): AssistantPlaceDetails {
  const properties = asRecord(feature.properties) ?? {};
  const metadata = asRecord(properties.metadata);
  const openHours = asRecord(metadata?.open_hours);

  return Object.freeze({
    name: place,
    address:
      stringValue(properties.full_address) ??
      stringValue(properties.place_formatted) ??
      stringValue(properties.address),
    category: categoryLabel(properties, fallbackCategory),
    openNow: booleanValue(openHours?.open_now),
    phone: stringValue(metadata?.phone),
    website: stringValue(metadata?.website),
    mapboxId: stringValue(properties.mapbox_id),
  });
}

function localeFor(language: string | undefined): string {
  switch (language?.slice(0, 2)) {
    case "en":
      return "en-US";
    case "es":
      return "es-ES";
    case "he":
      return "he-IL";
    default:
      return "pt-BR";
  }
}

function parseMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function canonicalOpenNow(
  openingHours: {
    readonly timezone: string;
    readonly days: readonly {
      readonly day: string;
      readonly closed: boolean;
      readonly periods: readonly {
        readonly opensAt: string;
        readonly closesAt: string;
      }[];
    }[];
  } | null,
  now: Date,
): boolean | null {
  if (!openingHours) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: openingHours.timezone,
      weekday: "long",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const weekday = parts
      .find((part) => part.type === "weekday")
      ?.value.toLowerCase();
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (!weekday || !Number.isFinite(hour) || !Number.isFinite(minute)) {
      return null;
    }

    const current = hour * 60 + minute;
    const dayIndex = openingHours.days.findIndex((day) => day.day === weekday);
    if (dayIndex < 0) return null;

    const currentDay = openingHours.days[dayIndex];
    if (!currentDay) return null;
    if (!currentDay.closed) {
      for (const period of currentDay.periods) {
        const opens = parseMinutes(period.opensAt);
        const closes = parseMinutes(period.closesAt);
        if (opens === null || closes === null) continue;
        if (closes > opens && current >= opens && current < closes) return true;
        if (closes <= opens && current >= opens) return true;
      }
    }

    const previous =
      openingHours.days[
        (dayIndex - 1 + openingHours.days.length) % openingHours.days.length
      ];
    if (previous && !previous.closed) {
      for (const period of previous.periods) {
        const opens = parseMinutes(period.opensAt);
        const closes = parseMinutes(period.closesAt);
        if (
          opens !== null &&
          closes !== null &&
          closes <= opens &&
          current < closes
        ) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return null;
  }
}

/** Only a complete, unambiguous published weekly schedule supports an open-state estimate. */
function publishedOpenNow(
  value: unknown,
  timezone: string,
  now: Date,
): boolean | null {
  const hours = asRecord(value);
  if (
    !hours ||
    hours.timezone !== timezone ||
    !Array.isArray(hours.days) ||
    hours.days.length !== 7 ||
    (hours.note !== null &&
      (typeof hours.note !== "string" || Boolean(hours.note.trim())))
  )
    return null;
  const weekdays = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
  ];
  const days: {
    day: string;
    closed: boolean;
    periods: { opensAt: string; closesAt: string }[];
  }[] = [];
  for (const weekday of weekdays) {
    const matches = hours.days
      .map(asRecord)
      .filter((day) => day?.day === weekday);
    const day = matches[0];
    if (
      matches.length !== 1 ||
      !day ||
      typeof day.closed !== "boolean" ||
      !Array.isArray(day.periods) ||
      (day.closed ? day.periods.length !== 0 : day.periods.length === 0)
    )
      return null;
    const periods: { opensAt: string; closesAt: string }[] = [];
    for (const raw of day.periods) {
      const period = asRecord(raw);
      if (
        !period ||
        typeof period.opensAt !== "string" ||
        typeof period.closesAt !== "string"
      )
        return null;
      const opens = parseMinutes(period.opensAt);
      const closes = parseMinutes(period.closesAt);
      if (opens === null || closes === null || opens === closes) return null;
      periods.push({ opensAt: period.opensAt, closesAt: period.closesAt });
    }
    days.push({ day: weekday, closed: day.closed, periods });
  }
  return canonicalOpenNow({ timezone, days }, now);
}

/** Read the same canonical ficha that owns the published place in this destination. */
export async function fetchPublishedAssistantPlaceDetails(
  lookup: PublishedAssistantLookup,
  place: string,
  language: AssistantDomainLanguage,
  now = new Date(),
): Promise<AssistantPlaceDetails | null> {
  try {
    const row = await lookup.uniquePlace(place);
    if (!row || !lookup.current()) return null;
    const detail = await lookup.detail(row, language);
    if (
      !detail ||
      !lookup.current() ||
      normalizeSearchText(detail.profile.name) !== normalizeSearchText(row.name)
    )
      return null;
    const profile = detail.profile;
    const contact = asRecord(profile.contact);
    return Object.freeze({
      name: profile.name,
      address:
        stringValue(profile.location.address) ??
        stringValue(profile.location.area),
      category: null,
      openNow: publishedOpenNow(
        profile.openingHours,
        lookup.destination.timezone,
        now,
      ),
      phone: stringValue(contact?.phone) ?? stringValue(contact?.whatsapp),
      website: stringValue(contact?.website),
      description:
        stringValue(profile.shortDescription) ??
        stringValue(profile.description),
      mapboxId: null,
      source: "canonical" as const,
      placeId: row.placeId,
      destinationId: row.destinationId,
    });
  } catch {
    return null;
  }
}

function morroScope(options: AssistantPlaceDetailsAdapterOptions) {
  try {
    const scope = options.currentDestination?.();
    return !options.signal?.aborted &&
      scope &&
      (scope.source === "destination-owner" ||
        scope.source === "static-fallback") &&
      scope.destination.id === CANONICAL_DESTINATION_ID &&
      scope.destination.modules.assistant === true
      ? scope
      : null;
  } catch {
    return null;
  }
}

const MORRO_PREFIX = `/d/${CANONICAL_DESTINATION_ID}`;

function morroRoute(active: NonNullable<ReturnType<typeof morroScope>>) {
  // A failed root lookup returns the local singleton, even on owner suspension.
  // A valid legacy response carries its own destination from the JSON envelope.
  if (
    active.source === "static-fallback" &&
    active.destination === morroDeSaoPauloDestination
  )
    return null;
  const pathname = globalThis.location?.pathname;
  const page = globalThis.document?.documentElement?.dataset;
  const owner = active.source === "destination-owner";
  if (!globalThis.document && !globalThis.location)
    return owner ? "scoped" : null;
  if (
    page?.destinationId !== CANONICAL_DESTINATION_ID ||
    page.destinationSource !== active.source ||
    page.destinationState === "unavailable"
  )
    return null;
  if (pathname === "/" || pathname === "/index.html")
    return page.destinationTheme === "morro" ||
      (owner && page.destinationTheme === "governed")
      ? "root"
      : null;
  return owner && (pathname === MORRO_PREFIX || pathname === `${MORRO_PREFIX}/`)
    ? "scoped"
    : null;
}

async function fetchCanonicalPlaceDetails(
  place: string,
  options: AssistantPlaceDetailsAdapterOptions,
  current: () => boolean,
  route: "root" | "scoped",
): Promise<AssistantPlaceDetails | null | undefined> {
  const normalized = normalizeSearchText(place);
  if (!normalized) return null;
  const fetchImplementation = options.fetch ?? globalThis.fetch;
  try {
    // Keep the client's strict destination and action checks on both routes.
    const client = createPublicPlaceMapClient(
      route === "root"
        ? (input, init) => {
            if (
              typeof input !== "string" ||
              !input.startsWith(`${MORRO_PREFIX}/api/places/v1/`)
            )
              throw new Error("PUBLIC_PLACE_SCOPE_MISMATCH");
            return fetchImplementation(input.slice(MORRO_PREFIX.length), init);
          }
        : fetchImplementation,
      CANONICAL_DESTINATION_ID,
    );
    const page = await client.listMap({
      destinationId: CANONICAL_DESTINATION_ID,
      bbox: CANONICAL_DESTINATION_BBOX,
      zoom: CANONICAL_DESTINATION_ZOOM,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!current() || page.nextCursor !== null) return null;
    const matches = page.items.filter(
      (item) => normalizeSearchText(item.name) === normalized,
    );
    // Only a complete, successful local miss may use a known Morro alias.
    if (!matches.length) return undefined;
    const [candidate] = matches;
    if (!candidate || matches.length !== 1) return null;
    const detail = await client.getDetail(candidate.id, {
      locale: localeFor(options.language),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (
      !current() ||
      !detail ||
      detail.profile.id !== candidate.id ||
      normalizeSearchText(detail.profile.name) !== normalized
    )
      return null;

    const address =
      detail.profile.location.address.trim() ||
      detail.profile.location.area.trim() ||
      null;
    return Object.freeze({
      name: detail.profile.name,
      address,
      category: categoryLabel({}, String(detail.profile.categoryId)),
      openNow: canonicalOpenNow(
        detail.profile.openingHours,
        options.now ?? new Date(),
      ),
      phone:
        detail.profile.contact.phone ?? detail.profile.contact.whatsapp ?? null,
      website: detail.profile.contact.website ?? null,
      mapboxId: null,
      source: "canonical" as const,
      placeId: String(detail.profile.id),
    });
  } catch {
    return null;
  }
}

export async function fetchAssistantPlaceDetails(
  place: string,
  options: AssistantPlaceDetailsAdapterOptions = {},
): Promise<AssistantPlaceDetails | null> {
  const active = morroScope(options);
  if (!active || /^\s*(?:explore:)?editorial:/iu.test(place)) return null;
  const route = morroRoute(active);
  if (!route) return null;
  const current = () =>
    morroScope(options) === active && morroRoute(active) === route;
  const canonical = await fetchCanonicalPlaceDetails(
    place,
    options,
    current,
    route,
  );
  if (!current()) return null;
  if (canonical !== undefined) return canonical;

  const destination = resolveMorroAssistantDestinationV1(place);
  const token = options.accessToken?.trim();
  if (!destination || !token) return null;

  const fetchImplementation = options.fetch ?? globalThis.fetch;
  const params = new URLSearchParams({
    q: destination.name,
    access_token: token,
    language: options.language?.trim() || "pt",
    limit: "3",
    types: "poi,place,address",
    proximity: `${destination.longitude},${destination.latitude}`,
  });

  try {
    const response = await fetchImplementation(
      `https://api.mapbox.com/search/searchbox/v1/forward?${params.toString()}`,
      {
        redirect: "error",
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    if (!current() || !response.ok) return null;
    const payload: unknown = await response.json();
    if (!current()) return null;
    const feature = selectNearestFeature(
      payload,
      destination.longitude,
      destination.latitude,
    );
    if (!feature) return null;
    const point = coordinates(feature);
    const properties = asRecord(feature.properties);
    const name =
      stringValue(properties?.name) ??
      stringValue(properties?.full_address)?.split(",")[0];
    const [west, south, east, north] = CANONICAL_DESTINATION_BBOX;
    if (
      !point ||
      !(
        point[0] >= west &&
        point[0] <= east &&
        point[1] >= south &&
        point[1] <= north
      ) ||
      !stringValue(properties?.mapbox_id) ||
      !name ||
      normalizeSearchText(name) !== normalizeSearchText(destination.name)
    )
      return null;
    return normalizeDetails(
      feature,
      destination.name,
      destination.category ?? null,
    );
  } catch {
    return null;
  }
}
