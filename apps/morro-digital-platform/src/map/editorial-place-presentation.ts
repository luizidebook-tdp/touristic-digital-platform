import { editorialPlaceKey } from "@touristic/content/public-projection";
import { calculateArrivalDistanceMeters } from "@touristic/navigation";
import { normalizeSearchText } from "@touristic/search";
import { getV1ExploreMarkerVisual } from "./explore-marker-element.js";
import type { ResolvedPublicDestination } from "../runtime/public-destination.js";

const credit = "© OpenStreetMap contributors · ODbL-1.0";
const copyright = "https://www.openstreetmap.org/copyright";
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function point(row: unknown, destinationId: string, locale: string) {
  if (
    !record(row) ||
    row.kind !== "editorial" ||
    (row.category !== "beaches" &&
      row.category !== "restaurants" &&
      row.category !== "hotels") ||
    row.role !== "representative" ||
    row.destinationId !== destinationId ||
    row.locale !== locale ||
    typeof row.sourceReference !== "string" ||
    !positive(row.revision) ||
    !positive(row.osmVersion) ||
    row.creditText !== credit ||
    typeof row.latitude !== "number" ||
    !(Math.abs(row.latitude) <= 90) ||
    typeof row.longitude !== "number" ||
    !(Math.abs(row.longitude) <= 180)
  )
    return null;
  const key = editorialPlaceKey(destinationId, locale, row.sourceReference);
  const f = row.fields;
  if (
    !key ||
    key !== row.editorialKey ||
    !record(f) ||
    typeof f.title !== "string" ||
    !f.title.trim() ||
    (f.description != null && typeof f.description !== "string") ||
    f.attributionUrl !== copyright ||
    f.license !== "ODbL-1.0" ||
    f.attribution !== "© OpenStreetMap contributors"
  )
    return null;
  return Object.freeze({
    kind: "editorial" as const,
    editorialKey: key,
    category: row.category,
    destinationId,
    locale,
    sourceReference: row.sourceReference,
    osmVersion: row.osmVersion,
    revision: row.revision,
    role: "representative" as const,
    latitude: row.latitude,
    longitude: row.longitude,
    name: f.title,
    description: f.description ?? "",
    creditText: credit,
  });
}

// Consume the complete chain fetched for this context. Abort on scope change.
export function editorialPlaces(
  context: ResolvedPublicDestination | null,
  language: string,
  pages: readonly unknown[],
  signal: AbortSignal,
) {
  const d = context?.destination;
  if (
    context?.source !== "destination-owner" ||
    !d ||
    d.modules?.map !== true ||
    !signal ||
    signal.aborted ||
    !Array.isArray(pages) ||
    !pages.length ||
    typeof language !== "string" ||
    !d.center ||
    !Number.isFinite(d.center.latitude) ||
    Math.abs(d.center.latitude) > 89 ||
    !Number.isFinite(d.center.longitude) ||
    Math.abs(d.center.longitude) > 180 ||
    !positive(d.radiusMeters) ||
    d.radiusMeters < 100 ||
    d.radiusMeters > 100000
  )
    return null;
  const locale = language.replaceAll("_", "-").toLowerCase();
  const points = new Map<string, NonNullable<ReturnType<typeof point>>>();
  let previous = "";
  for (const [index, page] of pages.entries()) {
    if (
      !record(page) ||
      !Array.isArray(page.items) ||
      (!page.items.length && pages.length !== 1)
    )
      return null;
    for (const row of page.items) {
      const item = point(row, d.id, locale);
      if (
        !item ||
        item.sourceReference <= previous ||
        !(calculateArrivalDistanceMeters(d.center, item) <= d.radiusMeters)
      )
        return null;
      previous = item.sourceReference;
      points.set(item.editorialKey, item);
    }
    if (
      page.nextCursor !==
      (index === pages.length - 1
        ? null
        : ["editorial1", d.id, locale, previous].join("|"))
    )
      return null;
  }
  const select = (key: string) =>
    signal.aborted ? null : (points.get(key) ?? null);
  return Object.freeze({
    select,
    search(query = "", category = "", filter = "") {
      if (signal.aborted || filter !== "") return [];
      const term = normalizeSearchText(query);
      return [...points.values()].filter(
        (item) =>
          (category === "" || item.category === category) &&
          (!query.trim() ||
            (term && normalizeSearchText(item.name).includes(term))),
      );
    },
    fromLink(params: URLSearchParams) {
      const [key, ...extra] = params.getAll("editorial");
      return key && !extra.length ? select(key) : null;
    },
    render(root: HTMLElement, key: string, detail = false) {
      root.replaceChildren();
      const item = select(key);
      if (!item) return false;
      const doc = root.ownerDocument;
      if (detail) renderMapDetail(root, item, item.locale, item.description);
      else {
        const title = doc.createElement("a");
        title.textContent = item.name;
        title.setAttribute(
          "href",
          "?" + new URLSearchParams({ editorial: key }).toString(),
        );
        root.append(title);
      }
      const source = doc.createElement("a");
      source.href = copyright;
      source.textContent = item.creditText;
      if (detail) source.style.fontSize = "var(--md-font-size-sm)";
      root.append(source);
      return true;
    },
  });
}

// Source-reported geography is a separate, unverified map layer. It cannot
// populate editorial or commerce actions.
export const SOURCE_OSM_CATEGORIES = [
  "beaches",
  "restaurants",
  "hotels",
  "attractions",
  "nightlife",
  "shops",
  "transport",
] as const;
export const SOURCE_OSM_MAX_POINTS = 2000;
type SourceCategory = (typeof SOURCE_OSM_CATEGORIES)[number];
// Only these exact source codes may reach a detail. Never render a raw tag.
type Labels = readonly [pt: string, en: string, es: string, he: string];
const sourceCategories: Record<SourceCategory, Labels> = {
  beaches: ["Praia", "Beach", "Playa", "חוף"],
  restaurants: ["Restaurante", "Restaurant", "Restaurante", "מסעדה"],
  hotels: ["Hospedagem", "Accommodation", "Alojamiento", "לינה"],
  attractions: ["Atração", "Attraction", "Atracción", "אטרקציה"],
  nightlife: ["Vida noturna", "Nightlife", "Vida nocturna", "חיי לילה"],
  shops: ["Loja", "Shop", "Tienda", "חנות"],
  transport: ["Transporte", "Transport", "Transporte", "תחבורה"],
};
const reported: Labels = [
  "Informações reportadas pelo OSM (não verificadas)",
  "Information reported by OSM (unverified)",
  "Información reportada por OSM (no verificada)",
  "מידע שדווח על ידי OSM (לא מאומת)",
];
const factGroups: readonly (readonly [
  readonly SourceCategory[],
  readonly string[],
  Labels,
])[] = [
  [
    SOURCE_OSM_CATEGORIES,
    ["wheelchair=yes"],
    [
      "Acesso para cadeira de rodas",
      "Wheelchair access",
      "Acceso para silla de ruedas",
      "גישה לכיסא גלגלים",
    ],
  ],
  [
    SOURCE_OSM_CATEGORIES,
    ["wheelchair=limited"],
    [
      "Acesso limitado para cadeira de rodas",
      "Limited wheelchair access",
      "Acceso limitado para silla de ruedas",
      "גישה מוגבלת לכיסא גלגלים",
    ],
  ],
  [
    SOURCE_OSM_CATEGORIES,
    ["wheelchair=no"],
    [
      "Sem acesso para cadeira de rodas",
      "No wheelchair access",
      "Sin acceso para silla de ruedas",
      "אין גישה לכיסא גלגלים",
    ],
  ],
  [["restaurants"], ["cuisine=pizza"], ["Pizza", "Pizza", "Pizza", "פיצה"]],
  [
    ["restaurants"],
    ["cuisine=seafood"],
    ["Frutos do mar", "Seafood", "Mariscos", "מאכלי ים"],
  ],
  [
    ["restaurants"],
    ["diet:vegetarian=yes"],
    [
      "Opções vegetarianas",
      "Vegetarian options",
      "Opciones vegetarianas",
      "אפשרויות צמחוניות",
    ],
  ],
  [
    ["restaurants"],
    ["diet:vegetarian=only"],
    [
      "Apenas opções vegetarianas",
      "Vegetarian only",
      "Solo opciones vegetarianas",
      "צמחוני בלבד",
    ],
  ],
  [
    ["restaurants"],
    ["diet:vegetarian=no"],
    [
      "Sem opções vegetarianas",
      "No vegetarian options",
      "Sin opciones vegetarianas",
      "אין אפשרויות צמחוניות",
    ],
  ],
  [
    ["beaches", "attractions"],
    ["sport=surfing"],
    ["Surfe", "Surfing", "Surf", "גלישה"],
  ],
  [
    ["beaches", "attractions"],
    ["sport=scuba_diving"],
    ["Mergulho autônomo", "Scuba diving", "Buceo autónomo", "צלילת מכלים"],
  ],
  [
    ["shops"],
    ["shop=clothes"],
    ["Loja de roupas", "Clothing shop", "Tienda de ropa", "חנות בגדים"],
  ],
  [
    ["shops"],
    ["shop=supermarket"],
    ["Supermercado", "Supermarket", "Supermercado", "סופרמרקט"],
  ],
  [
    ["attractions"],
    [
      "historic=castle",
      "historic=fort",
      "historic=monument",
      "historic=memorial",
      "historic=ruins",
    ],
    ["Local histórico", "Historic place", "Lugar histórico", "אתר היסטורי"],
  ],
  [
    ["nightlife"],
    ["amenity=nightclub"],
    ["Casa noturna", "Nightclub", "Discoteca", "מועדון לילה"],
  ],
  [["hotels"], ["tourism=hotel"], ["Hotel", "Hotel", "Hotel", "מלון"]],
  [["hotels"], ["tourism=hostel"], ["Hostel", "Hostel", "Hostal", "אכסניה"]],
  [
    ["hotels"],
    ["tourism=guest_house"],
    ["Casa de hóspedes", "Guest house", "Casa de huéspedes", "בית הארחה"],
  ],
  [["hotels"], ["tourism=motel"], ["Motel", "Motel", "Motel", "מוטל"]],
  [["hotels"], ["internet_access=wlan"], ["Wi-Fi", "Wi-Fi", "Wi-Fi", "Wi-Fi"]],
  [
    ["hotels"],
    ["internet_access=yes"],
    [
      "Acesso à internet",
      "Internet access",
      "Acceso a internet",
      "גישה לאינטרנט",
    ],
  ],
  [
    ["hotels"],
    ["internet_access=no"],
    [
      "Sem acesso à internet",
      "No internet access",
      "Sin acceso a internet",
      "אין גישה לאינטרנט",
    ],
  ],
  [
    ["hotels"],
    ["swimming_pool=yes"],
    ["Piscina", "Swimming pool", "Piscina", "בריכה"],
  ],
  [
    ["hotels"],
    ["swimming_pool=no"],
    ["Sem piscina", "No swimming pool", "Sin piscina", "אין בריכה"],
  ],
];
function validatedFacts(
  category: SourceCategory,
  input: unknown,
): readonly string[] {
  if (!Array.isArray(input) || input.length > 32) return [];
  const unique = new Set<string>();
  for (const code of input)
    if (
      typeof code === "string" &&
      factGroups.some(
        ([categories, codes]) =>
          categories.includes(category) && codes.includes(code),
      )
    )
      unique.add(code);
  const values = [...unique];
  return Object.freeze(
    values.filter((value) => {
      const key = value.slice(0, value.indexOf("="));
      return (
        key === "sport" ||
        key === "cuisine" ||
        !values.some((other) => other !== value && other.startsWith(key + "="))
      );
    }),
  );
}
function sourceLanguage(language: string) {
  const code = language.toLowerCase().split(/[-_]/u)[0];
  return code === "en" || code === "es" || code === "he" ? code : "pt";
}
const isSourceCategory = (value: unknown): value is SourceCategory =>
  SOURCE_OSM_CATEGORIES.some((category) => category === value);
const sourceCopy = {
  pt: ["Dados não verificados", "desatualizado", "localização aproximada"],
  en: ["Unverified information", "out of date", "approximate location"],
  es: ["Información no verificada", "desactualizado", "ubicación aproximada"],
  he: ["מידע לא מאומת", "לא מעודכן", "מיקום משוער"],
} as const;
export function sourceOsmNotice(language: string) {
  return sourceCopy[sourceLanguage(language)];
}
export type SourceReportedOsmPoint = Readonly<{
  kind: "osm-source-reported";
  sourceKey: string;
  sourceReference: string;
  destinationId: string;
  name: string;
  category: SourceCategory;
  latitude: number;
  longitude: number;
  osmVersion: number;
  positionKind: "node" | "approximate-center";
  facts?: readonly string[];
}>;

const mapPosition: Labels = [
  "Ponto no mapa",
  "Map position",
  "Punto en el mapa",
  "נקודה במפה",
];
const noVerifiedOffers: Labels = [
  "Serviços ainda não verificados. Sem ofertas publicadas nesta ficha.",
  "Services have not been verified. No offers are published here.",
  "Servicios aún sin verificar. No hay ofertas publicadas en esta ficha.",
  "השירותים טרם אומתו. אין הצעות שפורסמו בכרטיס זה.",
];

// An editorial key or source reference identifies a map point, never a seller.
// Only the published place consumer may render a catalog or commercial actions.
function renderMapDetail(
  root: HTMLElement,
  item: NonNullable<ReturnType<typeof point>> | SourceReportedOsmPoint,
  language: string,
  summary: string,
) {
  const i = ({ pt: 0, en: 1, es: 2, he: 3 } as const)[sourceLanguage(language)];
  const add = (tag: "p" | "h2" | "span", text: string) => {
    const el = root.ownerDocument.createElement(tag);
    el.textContent = text;
    el.style.overflowWrap = "anywhere";
    el.style.marginBlock = "var(--md-space-2)";
    root.append(el);
    return el;
  };
  const category = add("span", sourceCategories[item.category][i]);
  category.className = "md-badge";
  const { color } = getV1ExploreMarkerVisual(item.category);
  category.style.backgroundColor = `color-mix(in srgb, ${color} 14%, transparent)`;
  category.style.color = "var(--md-color-text-primary)";
  const title = add("h2", item.name);
  title.dir = "auto";
  if (item.kind === "editorial") {
    if (summary) add("p", summary).dir = "auto";
  } else {
    add("p", summary).style.fontSize = "var(--md-font-size-sm)";
    const labels = factGroups
      .filter(([, codes]) => codes.some((code) => item.facts?.includes(code)))
      .map(([, , copy]) => copy[i]);
    if (labels.length) add("p", reported[i] + ": " + labels.join(" · "));
  }
  const coordinates = [item.latitude, item.longitude]
    .map((v) => v.toFixed(5))
    .join(", ");
  const position = add(
    "p",
    mapPosition[i] + " · \u2066" + coordinates + "\u2069",
  );
  position.style.color = "var(--md-color-text-secondary)";
  position.style.fontSize = "var(--md-font-size-sm)";
  const empty = add("p", noVerifiedOffers[i]);
  empty.className = "md-card";
  empty.style.padding = "var(--md-space-3)";
  empty.style.background = "var(--md-color-surface-subtle)";
  empty.style.boxShadow = "none";
  empty.style.fontSize = "var(--md-font-size-sm)";
}

export function sourceReportedOsmPlaces(
  context: ResolvedPublicDestination | null,
  pages: readonly unknown[],
  signal: AbortSignal,
) {
  const d = context?.destination;
  if (
    context?.source !== "destination-owner" ||
    !d ||
    d.modules?.map !== true ||
    signal.aborted ||
    !pages.length
  )
    return null;
  const points = new Map<string, SourceReportedOsmPoint>();
  let receivedAt = "";
  let availability: "fresh" | "stale" = "fresh";
  let version = "";
  let hasFacts = false;
  let previous = "";
  for (const [index, page] of pages.entries()) {
    if (
      !record(page) ||
      page.destinationId !== d.id ||
      !record(page.source) ||
      page.source.provider !== "openstreetmap" ||
      page.source.license !== "ODbL-1.0" ||
      page.source.attribution !== "© OpenStreetMap contributors" ||
      page.source.attributionUrl !== copyright ||
      typeof page.source.receivedAt !== "string" ||
      !Number.isFinite(Date.parse(page.source.receivedAt)) ||
      new Date(page.source.receivedAt).toISOString() !==
        page.source.receivedAt ||
      (page.availability !== "fresh" && page.availability !== "stale") ||
      typeof page.collectionVersion !== "string" ||
      !/^[a-f0-9]{64}$/u.test(page.collectionVersion) ||
      !Array.isArray(page.items) ||
      (!page.items.length && pages.length !== 1)
    )
      return null;
    const pageHasFacts = page.factsVersion === "facts-v1";
    if (
      index &&
      (hasFacts !== pageHasFacts ||
        receivedAt !== page.source.receivedAt ||
        availability !== page.availability ||
        version !== page.collectionVersion)
    )
      return null;
    receivedAt = page.source.receivedAt;
    availability = page.availability;
    version = page.collectionVersion;
    hasFacts = pageHasFacts;
    for (const row of page.items) {
      if (
        !record(row) ||
        row.kind !== "osm-source-reported" ||
        typeof row.sourceReference !== "string" ||
        !/^osm:(node|way|relation):[1-9][0-9]{0,15}$/u.test(
          row.sourceReference,
        ) ||
        row.sourceReference <= previous ||
        !positive(row.osmVersion) ||
        typeof row.title !== "string" ||
        !row.title.trim() ||
        row.title.length > 220 ||
        !isSourceCategory(row.category) ||
        typeof row.latitude !== "number" ||
        !(Math.abs(row.latitude) <= 90) ||
        typeof row.longitude !== "number" ||
        !(Math.abs(row.longitude) <= 180) ||
        (row.positionKind !== "node" &&
          row.positionKind !== "approximate-center") ||
        row.sourceReference.startsWith("osm:node:") !==
          (row.positionKind === "node") ||
        !(
          calculateArrivalDistanceMeters(d.center, {
            latitude: row.latitude,
            longitude: row.longitude,
          }) <= d.radiusMeters
        )
      )
        return null;
      previous = row.sourceReference;
      const sourceKey = `${d.id}:${row.sourceReference}`;
      if (points.size >= SOURCE_OSM_MAX_POINTS) return null;
      const facts = hasFacts ? validatedFacts(row.category, row.facts) : [];
      points.set(
        sourceKey,
        Object.freeze({
          kind: "osm-source-reported",
          sourceKey,
          sourceReference: row.sourceReference,
          destinationId: d.id,
          name: row.title.trim(),
          category: row.category,
          latitude: row.latitude,
          longitude: row.longitude,
          osmVersion: row.osmVersion,
          positionKind: row.positionKind,
          ...(facts.length ? { facts } : {}),
        }),
      );
    }
  }
  const select = (key: string) =>
    signal.aborted ? null : (points.get(key) ?? null);
  return Object.freeze({
    select,
    receivedAt,
    availability,
    notice: sourceOsmNotice,
    search(query = "", category = "", filter = "") {
      if (signal.aborted || filter !== "") return [];
      const term = normalizeSearchText(query);
      return [...points.values()].filter(
        (item) =>
          (!category || item.category === category) &&
          (!query.trim() ||
            (term && normalizeSearchText(item.name).includes(term))),
      );
    },
    render(root: HTMLElement, key: string, detail = false) {
      root.replaceChildren();
      const item = select(key);
      if (!item) return false;
      const doc = root.ownerDocument;
      const language = sourceLanguage(doc.documentElement?.lang || "pt");
      const [unverified, stale, approximate] = sourceCopy[language];
      const info = `${unverified} · OSM · ${receivedAt.slice(0, 10)}${availability === "stale" ? ` · ${stale}` : ""}${item.positionKind === "approximate-center" ? ` · ${approximate}` : ""}`;
      if (detail) renderMapDetail(root, item, language, info);
      else {
        const title = doc.createElement("button");
        title.setAttribute("type", "button");
        title.textContent = item.name;
        const notice = doc.createElement("p");
        notice.textContent = info;
        root.append(title, notice);
      }
      const source = doc.createElement("a");
      source.href = copyright;
      source.textContent = credit;
      if (detail) source.style.fontSize = "var(--md-font-size-sm)";
      root.append(source);
      return true;
    },
  });
}
