import type { ExploreMapLocation } from "./explore-locations-control.js";
import { osmEdition, type Scope } from "./explore-canonical-identity.js";
import type { AssistantLocale } from "@touristic/assistant";

import {
  normalizeSearchText,
  type MorroV1SearchCatalogItem,
} from "@touristic/search";

import {
  getV1ExploreLabel,
  getV1ExploreUiCopy,
  type V1ExploreLabelKey,
} from "./explore-v1-i18n.js";

export type V1ExploreAction =
  "filter" | "nearby" | "all" | "back-menu" | "back-filters" | "tour";

export interface V1ExploreOption {
  readonly label: string;
  readonly value: string;
  readonly action: V1ExploreAction;
  readonly tourId?: string;
}

type FilterSpec = Readonly<{
  icon: string;
  key: V1ExploreLabelKey;
  value: string;
  action: V1ExploreAction;
  tourId?: string;
}>;

const optionFromSpec = (
  spec: FilterSpec,
  locale: AssistantLocale,
): V1ExploreOption =>
  Object.freeze({
    label: spec.icon
      ? `${spec.icon} ${getV1ExploreLabel(spec.key, locale)}`
      : getV1ExploreLabel(spec.key, locale),
    value: spec.value,
    action: spec.action,
    ...(spec.tourId ? { tourId: spec.tourId } : {}),
  });

const shared = (
  key: "nearby" | "seeAll" | "backMenu",
  action: V1ExploreAction,
  value: string,
  icon: string,
  locale: AssistantLocale,
): V1ExploreOption => optionFromSpec({ icon, key, value, action }, locale);

const SUBCATEGORY_SPECS = Object.freeze({
  restaurants: Object.freeze([
    {
      icon: "🌊",
      key: "restaurantsBeach",
      value: "na praia",
      action: "filter",
    },
    {
      icon: "🏘️",
      key: "restaurantsVillage",
      value: "na vila",
      action: "filter",
    },
    {
      icon: "🌴",
      key: "restaurantsGarapua",
      value: "garapua",
      action: "filter",
    },
    { icon: "🍕", key: "restaurantsPizza", value: "pizza", action: "filter" },
    {
      icon: "🐟",
      key: "restaurantsSeafood",
      value: "frutos do mar",
      action: "filter",
    },
    {
      icon: "🥗",
      key: "restaurantsVegetarian",
      value: "vegetariano",
      action: "filter",
    },
    { icon: "🍺", key: "restaurantsBar", value: "bar", action: "filter" },
  ]),
  beaches: Object.freeze([
    { icon: "🏄", key: "beachesSurf", value: "surf", action: "filter" },
    { icon: "🤿", key: "beachesDiving", value: "mergulho", action: "filter" },
    { icon: "🌅", key: "beachesSunset", value: "por do sol", action: "filter" },
    { icon: "👨‍👩‍👧", key: "beachesFamily", value: "familiar", action: "filter" },
    {
      icon: "🎵",
      key: "beachesStructure",
      value: "estrutura",
      action: "filter",
    },
  ]),
  hotels: Object.freeze([
    {
      icon: "🌊",
      key: "hotelsBeachfront",
      value: "frente a praia",
      action: "filter",
    },
    { icon: "🏘️", key: "hotelsVillage", value: "na vila", action: "filter" },
    { icon: "💰", key: "hotelsBudget", value: "economico", action: "filter" },
    { icon: "⭐", key: "hotelsLuxury", value: "luxo", action: "filter" },
    { icon: "🏕️", key: "hotelsCharming", value: "pousada", action: "filter" },
  ]),
  shops: Object.freeze([
    { icon: "🛍️", key: "shopsFashion", value: "roupa", action: "filter" },
    {
      icon: "🛒",
      key: "shopsSupermarket",
      value: "supermercado",
      action: "filter",
    },
    { icon: "🎁", key: "shopsCrafts", value: "artesanato", action: "filter" },
    {
      icon: "💎",
      key: "shopsAccessories",
      value: "bijuteria",
      action: "filter",
    },
    { icon: "💊", key: "shopsPharmacy", value: "farmacia", action: "filter" },
  ]),
  attractions: Object.freeze([
    {
      icon: "🏖️",
      key: "attractionsNature",
      value: "natureza",
      action: "filter",
    },
    {
      icon: "🏛️",
      key: "attractionsHistoric",
      value: "historico",
      action: "filter",
    },
    {
      icon: "🌅",
      key: "attractionsSunset",
      value: "por do sol",
      action: "filter",
    },
    {
      icon: "🦇",
      key: "attractionsNightlife",
      value: "vida noturna",
      action: "filter",
    },
    {
      icon: "🤿",
      key: "attractionsDiving",
      value: "mergulho",
      action: "filter",
    },
  ]),
  nightlife: Object.freeze([
    {
      icon: "🎵",
      key: "nightlifeLiveMusic",
      value: "musica ao vivo",
      action: "filter",
    },
    { icon: "🍹", key: "nightlifeBar", value: "bar", action: "filter" },
    { icon: "💃", key: "nightlifeClub", value: "balada", action: "filter" },
    { icon: "🌅", key: "nightlifeSunset", value: "sunset", action: "filter" },
  ]),
  tours: Object.freeze([
    { icon: "⛵", key: "tourBoat", value: "barco", action: "filter" },
    { icon: "🤿", key: "tourDiving", value: "mergulho", action: "filter" },
    { icon: "🚵", key: "tourAdventure", value: "aventura", action: "filter" },
    { icon: "🐠", key: "tourWildlife", value: "fauna", action: "filter" },
  ]),
  emergencies: Object.freeze([
    {
      icon: "🏥",
      key: "emergenciesHospital",
      value: "hospital",
      action: "filter",
    },
    {
      icon: "👮",
      key: "emergenciesPolice",
      value: "policia",
      action: "filter",
    },
    {
      icon: "🚒",
      key: "emergenciesFirefighters",
      value: "bombeiro",
      action: "filter",
    },
    {
      icon: "💊",
      key: "emergenciesPharmacy",
      value: "farmacia",
      action: "filter",
    },
  ]),
  transport: Object.freeze([
    { icon: "⛵", key: "transportBoat", value: "lancha", action: "filter" },
    { icon: "🚌", key: "transportBuggy", value: "buggy", action: "filter" },
    { icon: "🚶", key: "transportWalking", value: "a pe", action: "filter" },
    { icon: "⚓", key: "transportPier", value: "porto", action: "filter" },
    { icon: "🔎", key: "transportAgency", value: "agencia", action: "filter" },
  ]),
} satisfies Readonly<Record<string, readonly FilterSpec[]>>);

// Match only the positive facts validated by the destination-scoped source loader.
// Missing metadata is unknown. A name, nearby point or linked editorial is not evidence.
const reportedFilters: Readonly<Record<string, readonly string[]>> = {
  "restaurants:pizza": ["cuisine=pizza"],
  "restaurants:frutos do mar": ["cuisine=seafood"],
  "restaurants:vegetariano": ["diet:vegetarian=yes", "diet:vegetarian=only"],
  "beaches:surf": ["sport=surfing"],
  "beaches:mergulho": ["sport=scuba_diving"],
  "attractions:mergulho": ["sport=scuba_diving"],
  "attractions:historico": [
    "historic=castle",
    "historic=fort",
    "historic=monument",
    "historic=memorial",
    "historic=ruins",
  ],
  "shops:roupa": ["shop=clothes"],
  "shops:supermercado": ["shop=supermarket"],
  "nightlife:balada": ["amenity=nightclub"],
};

// Some legacy labels imply related activities or guarantees not in the source.
const reportedLabels: Readonly<
  Partial<Record<string, Readonly<Record<AssistantLocale, string>>>>
> = {
  pizza: { pt: "Pizza", en: "Pizza", es: "Pizza", he: "פיצה" },
  vegetariano: {
    pt: "Opções vegetarianas",
    en: "Vegetarian options",
    es: "Opciones vegetarianas",
    he: "אפשרויות צמחוניות",
  },
  surf: { pt: "Surfe", en: "Surfing", es: "Surf", he: "גלישה" },
  mergulho: {
    pt: "Mergulho autônomo",
    en: "Scuba diving",
    es: "Buceo autónomo",
    he: "צלילת מכלים",
  },
};

function matchesReportedFilter(
  item: DiscoveryOption,
  category: string,
  value: string,
) {
  const codes = reportedFilters[category + ":" + value];
  return (
    item.action === "source" &&
    item.category === category &&
    item.destinationId !== "morro-de-sao-paulo" &&
    item.currentGeneration?.() !== false &&
    Boolean(codes?.some((code) => item.facts?.includes(code)))
  );
}

export function getV1ExploreSubcategoryOptions(
  category: string,
  locale: AssistantLocale = "pt",
  destinationId?: string,
  rows?: readonly MorroV1SearchCatalogItem[],
  extra: readonly DiscoveryOption[] = [],
): readonly V1ExploreOption[] {
  const specs = (
    SUBCATEGORY_SPECS as Readonly<Record<string, readonly FilterSpec[]>>
  )[category];
  if (!specs) return Object.freeze([]);
  const options: V1ExploreOption[] = specs
    .filter(
      (spec) =>
        spec.key !== "restaurantsGarapua" ||
        destinationId === "morro-de-sao-paulo",
    )
    .map((spec) => optionFromSpec(spec, locale));
  if (category !== "emergencies") {
    options.push(shared("nearby", "nearby", "proximo", "📍", locale));
  }
  options.push(shared("seeAll", "all", "ver todos", "🗺️", locale));
  options.push(shared("backMenu", "back-menu", "voltar_menu", "🔙", locale));
  if (destinationId && destinationId !== "morro-de-sao-paulo" && rows) {
    return Object.freeze(
      options.flatMap((o) => {
        if (o.action === "back-menu") return [o];
        if (!rows.length && !extra.length) return [];
        if (o.action !== "filter") return [o];
        const canonical =
          filterV1ExploreLocations(category, o.value, rows, false).length > 0;
        // A mixed surf list cannot promise wave quality for every beach.
        if (canonical && o.value !== "surf") return [o];
        if (
          !extra.some(
            (item) =>
              item.destinationId === destinationId &&
              matchesReportedFilter(item, category, o.value),
          )
        )
          return canonical ? [o] : [];
        const label = reportedLabels[o.value]?.[locale];
        return [
          label
            ? Object.freeze({
                ...o,
                label: o.label.split(" ")[0] + " " + label,
              })
            : o,
        ];
      }),
    );
  }
  return Object.freeze(options);
}

function normalizedTags(location: MorroV1SearchCatalogItem): readonly string[] {
  return (location.tags ?? []).map(normalizeSearchText);
}

function hasTag(
  location: MorroV1SearchCatalogItem,
  ...tags: string[]
): boolean {
  const haystack = normalizedTags(location);
  return tags.some((tag) => haystack.includes(normalizeSearchText(tag)));
}

function hasArea(
  location: MorroV1SearchCatalogItem,
  ...areas: string[]
): boolean {
  const area = normalizeSearchText(location.area ?? "");
  return areas.some((candidate) => area === normalizeSearchText(candidate));
}

function nameIncludes(
  location: MorroV1SearchCatalogItem,
  value: string,
): boolean {
  return normalizeSearchText(location.name).includes(
    normalizeSearchText(value),
  );
}

export function filterV1ExploreLocations(
  category: string,
  rawFilter: string,
  locations: readonly MorroV1SearchCatalogItem[],
  legacy = true,
): readonly MorroV1SearchCatalogItem[] {
  const filter = normalizeSearchText(rawFilter.replaceAll("_", " "));
  const matches = (location: MorroV1SearchCatalogItem): boolean => {
    switch (`${category}:${filter}`) {
      case "restaurants:na praia":
        return hasArea(location, "praia") || hasTag(location, "praia");
      case "restaurants:na vila":
        return hasArea(location, "vila") || hasTag(location, "vila");
      case "restaurants:garapua":
        return hasArea(location, "garapua") || hasTag(location, "garapua");
      case "restaurants:pizza":
        return (
          hasTag(location, "pizza", "italiana") ||
          (legacy && nameIncludes(location, "pizza"))
        );
      case "restaurants:frutos do mar":
        return hasTag(location, "frutos do mar", "seafood");
      case "restaurants:vegetariano":
        return hasTag(location, "vegetariano", "saudavel", "vegano");
      case "restaurants:bar":
        return hasTag(location, "bar", "petisco");
      case "beaches:surf":
        return hasTag(location, "surf");
      case "beaches:mergulho":
        return hasTag(location, "mergulho", "snorkel");
      case "beaches:por do sol":
        return hasTag(location, "sunset");
      case "beaches:familiar":
        return hasTag(location, "familiar", "tranquila");
      case "beaches:estrutura":
        return hasTag(location, "estrutura", "animada");
      case "hotels:frente a praia":
        return (
          hasArea(location, "praia") ||
          hasTag(location, "frente_praia", "praia")
        );
      case "hotels:na vila":
        return hasArea(location, "vila") || hasTag(location, "vila");
      case "hotels:economico":
        return hasTag(location, "economico");
      case "hotels:luxo":
        return hasTag(location, "luxo", "premium");
      case "hotels:pousada":
        return (
          hasTag(location, "pousada", "charme") ||
          (legacy && nameIncludes(location, "pousada"))
        );
      case "shops:roupa":
        return hasTag(location, "roupas", "moda");
      case "shops:supermercado":
        return (
          hasTag(location, "mercado", "alimentos") ||
          (legacy && nameIncludes(location, "super")) ||
          (legacy && nameIncludes(location, "mercad"))
        );
      case "shops:artesanato":
        return hasTag(location, "artesanato", "souvenir");
      case "shops:bijuteria":
        return hasTag(location, "bijuteria", "acessorios");
      case "shops:farmacia":
        return (
          hasTag(location, "farmacia") ||
          (legacy && nameIncludes(location, "farmacia"))
        );
      case "attractions:natureza":
        return hasTag(location, "natureza", "trilha");
      case "attractions:historico":
        return hasTag(location, "historico", "cultural");
      case "attractions:por do sol":
        return hasTag(location, "sunset", "mirante");
      case "attractions:vida noturna":
        return hasTag(location, "vida_noturna");
      case "attractions:mergulho":
        return hasTag(location, "mergulho", "snorkel");
      case "nightlife:musica ao vivo":
        return hasTag(location, "musica_ao_vivo");
      case "nightlife:bar":
        return hasTag(location, "bar");
      case "nightlife:balada":
        return hasTag(location, "balada");
      case "nightlife:sunset":
        return hasTag(location, "sunset");
      case "tours:barco":
        return hasTag(location, "barco", "maritimo");
      case "tours:mergulho":
        return hasTag(location, "mergulho", "snorkel");
      case "tours:aventura":
        return hasTag(location, "aventura", "trilha");
      case "tours:fauna":
        return hasTag(location, "fauna");
      case "emergencies:hospital":
        return hasTag(location, "hospital", "saude");
      case "emergencies:policia":
        return hasTag(location, "policia");
      case "emergencies:bombeiro":
        return hasTag(location, "bombeiros", "bombeiro");
      case "emergencies:farmacia":
        return hasTag(location, "farmacia");
      case "transport:lancha":
        return hasTag(location, "lancha", "catamara", "ferry");
      case "transport:buggy":
        return hasTag(location, "buggy", "transfer");
      case "transport:a pe":
        return hasTag(location, "trilha", "caminhada");
      case "transport:porto":
        return hasTag(location, "porto", "cais");
      case "transport:agencia":
        return hasTag(location, "agencia");
      default:
        return legacy;
    }
  };

  return Object.freeze(locations.filter(matches));
}

function haversineMeters(
  latitudeA: number,
  longitudeA: number,
  latitudeB: number,
  longitudeB: number,
): number {
  const radius = 6_371_000;
  const toRadians = (value: number): number => (value * Math.PI) / 180;
  const deltaLatitude = toRadians(latitudeB - latitudeA);
  const deltaLongitude = toRadians(longitudeB - longitudeA);
  const a = Math.min(
    1,
    Math.sin(deltaLatitude / 2) ** 2 +
      Math.cos(toRadians(latitudeA)) *
        Math.cos(toRadians(latitudeB)) *
        Math.sin(deltaLongitude / 2) ** 2,
  );
  return radius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function sortV1ExploreNearby<
  T extends { latitude: number; longitude: number },
>(
  locations: readonly T[],
  userPosition: Readonly<{ latitude: number; longitude: number }>,
  limit = 12,
): readonly T[] {
  return Object.freeze(
    [...locations]
      .sort(
        (left, right) =>
          haversineMeters(
            userPosition.latitude,
            userPosition.longitude,
            left.latitude,
            left.longitude,
          ) -
          haversineMeters(
            userPosition.latitude,
            userPosition.longitude,
            right.latitude,
            right.longitude,
          ),
      )
      .slice(0, Math.max(0, limit)),
  );
}

export type AppliedExploreCriterion = Readonly<{
  kind: "category" | "filter" | "nearby" | "search";
  value: string;
}>;
/** Criteria describe this actual result, including deliberate fallback; never inferred from labels/counts. */
export function resolveV1ExploreAppliedResult(
  category: string,
  option: V1ExploreOption,
  locations: readonly MorroV1SearchCatalogItem[],
  position?: Readonly<{ latitude: number; longitude: number }> | null,
  destinationId?: string,
) {
  const categoryCriterion: AppliedExploreCriterion = Object.freeze({
    kind: "category",
    value: category,
  });
  let result = locations;
  let applied = false;
  if (option.action === "filter") {
    const known = getV1ExploreSubcategoryOptions(
      category,
      "pt",
      destinationId,
    ).some(
      (candidate) =>
        candidate.action === "filter" && candidate.value === option.value,
    );
    if (!known) throw new Error("EXPLORE_FILTER_UNKNOWN");
    const filtered = filterV1ExploreLocations(
      category,
      option.value,
      locations,
      !destinationId || destinationId === "morro-de-sao-paulo",
    );
    applied = filtered.length > 0;
    result = applied ? filtered : locations;
  } else if (option.action === "nearby") {
    applied = Boolean(position);
    result = position
      ? sortV1ExploreNearby(locations, position, 12)
      : locations;
  } else if (option.action !== "all")
    throw new Error("EXPLORE_RESULT_ACTION_UNSUPPORTED");
  const criteria: readonly AppliedExploreCriterion[] = Object.freeze([
    categoryCriterion,
    ...(applied
      ? [
          Object.freeze({
            kind:
              option.action === "nearby"
                ? ("nearby" as const)
                : ("filter" as const),
            value: option.value,
          }),
        ]
      : []),
  ]);
  return Object.freeze({
    locations: Object.freeze([...result]),
    criteria,
    applied,
  });
}

export type DiscoveryOption = Readonly<
  {
    name: string;
    destinationId: string;
    category: string;
    label: string;
    value: string;
    latitude: number;
    longitude: number;
    approximate: boolean;
    sourceReference: string;
    osmVersion?: number;
    currentGeneration?(): boolean;
    select(): void;
  } & (
    | {
        action: "source";
        positionKind: "node" | "approximate-center";
        facts?: readonly string[];
      }
    | { action: "editorial"; locale: string }
  )
>;

export type DiscoveryMember = ExploreMapLocation | DiscoveryOption;

// Identity comes from the validated destination/locale catalogs, never from labels or geometry.
export function scopedDiscovery(
  options: readonly DiscoveryOption[],
  scope?: Scope,
) {
  if (!scope) return [];
  const [w, s, e, n] = scope.bbox;
  const rows = options.filter(
    (item) =>
      item.destinationId === scope.destinationId &&
      item.latitude >= s &&
      item.latitude <= n &&
      item.longitude >= w &&
      item.longitude <= e,
  );
  const verified = new Set(
    rows.filter((r) => r.action === "editorial").map(osmEdition),
  );
  const seen = new Set<string>();
  return rows.filter((item) => {
    if (
      seen.has(item.value) ||
      (item.action === "source" && verified.has(osmEdition(item)))
    )
      return false;
    seen.add(item.value);
    return true;
  });
}

const hints = {
  pt: [
    "Filtros usam apenas atributos informados.",
    "Nenhum passeio publicado.",
    "Localização indisponível. Mostrando todos os locais desta categoria.",
  ],
  en: [
    "Filters use only reported details.",
    "No published tours.",
    "Location unavailable. Showing all places in this category.",
  ],
  es: [
    "Los filtros solo usan datos declarados.",
    "No hay excursiones publicadas.",
    "Ubicación no disponible. Se muestran todos los lugares de la categoría.",
  ],
  he: [
    "הסינון מבוסס רק על מידע שדווח.",
    "לא פורסמו סיורים.",
    "המיקום אינו זמין. מוצגים כל המקומות בקטגוריה.",
  ],
} as const;

export function filterNotice(
  category: string,
  locale: AssistantLocale,
  destinationId: string | undefined,
  locations: readonly MorroV1SearchCatalogItem[],
  extra: number,
) {
  if (!destinationId || destinationId === "morro-de-sao-paulo") return;
  if (!locations.length && !extra)
    return category === "tours" ? hints[locale][1] : undefined;
  if (extra || locations.some((row) => !row.tags?.length))
    return hints[locale][0];
}

export function resolveCategorySelection(
  category: string,
  label: string,
  option: V1ExploreOption,
  locations: readonly MorroV1SearchCatalogItem[],
  position:
    Readonly<{ latitude: number; longitude: number }> | null | undefined,
  destinationId: string | undefined,
  locale: AssistantLocale,
  extra: readonly DiscoveryOption[],
) {
  const copy = getV1ExploreUiCopy(locale);
  if (option.action === "nearby") {
    const ranked =
      position &&
      Math.abs(position.latitude) <= 90 &&
      Math.abs(position.longitude) <= 180
        ? sortV1ExploreNearby([...locations, ...extra], position)
        : undefined;
    const criteria: AppliedExploreCriterion[] = [
      { kind: "category", value: category },
    ];
    if (ranked) criteria.push({ kind: "nearby", value: option.value });
    return {
      ranked,
      criteria,
      locations: ranked?.filter((row) => !("action" in row)) ?? locations,
      message: ranked
        ? copy.nearbyPrompt(label, ranked.length)
        : copy.geoFallback(label, locations.length + extra.length),
      notice: ranked ? undefined : hints[locale][2],
    };
  }
  const result = resolveV1ExploreAppliedResult(
    category,
    option,
    locations,
    undefined,
    destinationId,
  );
  const filter = option.label.replace(/^\S+\s/u, "");
  if (destinationId && destinationId !== "morro-de-sao-paulo") {
    const found = result.applied ? result.locations : [];
    const reported = extra.filter(
      (item) =>
        item.destinationId === destinationId &&
        matchesReportedFilter(item, category, option.value),
    );
    return {
      locations: found,
      criteria: result.applied
        ? result.criteria
        : [
            ...result.criteria,
            { kind: "filter" as const, value: option.value },
          ],
      message: copy.filterFound(label, found.length + reported.length, filter),
      notice: filterNotice(
        category,
        locale,
        destinationId,
        locations,
        extra.length,
      ),
    };
  }
  return {
    ...result,
    message: result.applied
      ? copy.filterFound(label, result.locations.length, filter)
      : copy.filterFallback(locations.length, filter),
  };
}

export function selectedDiscovery(
  options: readonly DiscoveryOption[],
  criteria: readonly AppliedExploreCriterion[],
  category: string | undefined,
  ranked: readonly DiscoveryMember[] | undefined,
) {
  if (
    category &&
    criteria.length === 2 &&
    criteria[0]?.kind === "category" &&
    criteria[0].value === category &&
    criteria[1]?.kind === "filter"
  ) {
    const value = criteria[1].value;
    return Object.freeze(
      options.filter((item) => matchesReportedFilter(item, category, value)),
    );
  }
  if (criteria.some((c) => c.kind === "nearby"))
    return (
      ranked?.filter(
        (r): r is DiscoveryOption => "action" in r && options.includes(r),
      ) ?? []
    );
  return criteria.length === 1 &&
    criteria[0]?.kind === "category" &&
    criteria[0].value === category
    ? options
    : [];
}
export function mergeDiscovery<T extends MorroV1SearchCatalogItem>(
  locations: readonly T[],
  extra: readonly DiscoveryOption[],
  criteria: readonly AppliedExploreCriterion[],
  ranked: readonly DiscoveryMember[] | undefined,
) {
  const members = [...locations, ...extra];
  if (ranked && criteria.some((c) => c.kind === "nearby"))
    members.sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b));
  return Object.freeze(members);
}
export function discoveryOptionsForRail<T extends MorroV1SearchCatalogItem>(
  rows: readonly (T | DiscoveryOption)[],
  command: (name: string) => string,
  back: Readonly<{
    label: string;
    value: string;
    action: "back-menu" | "back-filters";
  }>,
) {
  const search = back.action === "back-menu";
  return [
    ...rows.map((item) =>
      "action" in item
        ? item
        : Object.freeze({
            label:
              search && item.area ? item.name + " · " + item.area : item.name,
            value: command(item.name),
            action: "location" as const,
            location: item,
          }),
    ),
    back,
  ];
}
/** Search against the published title only. Attribution and warning text are not terms. */
export function discoveryMatches<T extends DiscoveryOption>(
  options: readonly T[],
  destinationId: string | undefined,
  selector: string | readonly AppliedExploreCriterion[],
) {
  let category = "",
    query = "";
  if (typeof selector === "string") category = selector;
  else {
    for (const c of selector) {
      if (c.kind === "category" && !category) category = c.value;
      else if (c.kind === "search" && !query) {
        query = normalizeSearchText(c.value);
        if (!query) return [];
      } else return [];
    }
  }
  return options.filter(
    (item) =>
      item.destinationId === destinationId &&
      item.currentGeneration?.() !== false &&
      (!category || category === item.category) &&
      (!query || normalizeSearchText(item.name).includes(query)),
  );
}

export function appliedMapFilterSummary(
  dataset: Partial<Pick<DOMStringMap, "exploreState" | "exploreCriteria">>,
) {
  let criteria: readonly AppliedExploreCriterion[] = [];
  try {
    const parsed: unknown = JSON.parse(dataset.exploreCriteria ?? "[]");
    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (item) =>
          item &&
          typeof item === "object" &&
          ["category", "filter", "nearby", "search"].includes(
            String(Reflect.get(item, "kind")),
          ) &&
          typeof Reflect.get(item, "value") === "string",
      )
    ) {
      return { phase: "error", criteria, count: null };
    }
    criteria = parsed;
  } catch {
    return { phase: "error", criteria, count: null };
  }
  return {
    phase: dataset.exploreState ?? "unavailable",
    criteria,
    count: dataset.exploreState === "ready" ? criteria.length : null,
  };
}

export function isBackToMenuValue(value: string): boolean {
  const normalized = normalizeSearchText(value);
  return [
    "voltar ao menu",
    "voltar ao menu principal",
    "back to main menu",
    "volver al menu",
    "volver al menu principal",
    "חזרה לתפריט",
    "חזורה לתפריט",
  ].includes(normalized);
}

export const restoreListFocus = (
  rail: HTMLElement | null,
  placeRailOffset: number,
  first: HTMLButtonElement | null,
  id?: string | null,
  restoreFocus = true,
) => {
  const target =
    id && rail && first?.parentElement === rail
      ? Array.from(
          rail.querySelectorAll<HTMLButtonElement>(
            "button[data-canonical-place-id]",
          ),
        ).find(
          (button) =>
            !button.disabled && button.dataset.canonicalPlaceId === id,
        )
      : undefined;
  if (!rail || !target) {
    if (restoreFocus) first?.focus();
    return;
  }
  rail.scrollLeft = placeRailOffset;
  const bounds = rail.getBoundingClientRect();
  const item = target.getBoundingClientRect();
  if (item.left < bounds.left || item.right > bounds.right)
    rail.scrollLeft +=
      item.left + item.width / 2 - bounds.left - bounds.width / 2;
  if (restoreFocus) target.focus({ preventScroll: true });
};
