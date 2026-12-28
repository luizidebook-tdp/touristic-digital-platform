import { createDetailSurfaceLifecycle } from "./detail-surface-lifecycle.js";
import {
  exploreScope,
  inScope,
  morroScope,
  type Scope,
  loadExplorePublishedPlaces,
  mergeExplorePlaceCatalog,
  resolveExplorePlaceIdentity,
  uniqueExplorePlaceIdentities,
} from "./explore-canonical-identity.js";
import { createDetailViewportRestorer } from "./detail-viewport-restorer.js";
import {
  capturePlaceSectionOrigin,
  createPlaceSectionReturn,
  type PlaceSectionContext,
} from "./place-section-return.js";
import { createFeatureStyleGate } from "./feature-styles.js";
import {
  publishedAdmissionSessions,
  previewAdmissionCart,
  type AdmissionPreviewOwner,
  type PublicOfferSummary,
  type PublicPlaceDetail,
  type PublicPlaceCommerceProjection,
  type PublicPlaceMediaProjection,
  type PublicPlaceMediaImage,
} from "@touristic/business";
import { photosCopy } from "../assistant/assistant-domain-copy.js";
import {
  publicPlaceCatalogText,
  publicPlaceCatalogCards,
  type PublicCatalogCard,
} from "./public-place-catalog-presentation.js";
import { groupProjectedMarkers } from "./explore-marker-grouping.js";
import {
  readSavedPlaces,
  getAssistantMainMenu,
  normalizeAssistantVoiceLanguage,
  type AssistantLocale,
} from "@touristic/assistant";
import {
  ASSISTANT_CLOSE_REQUEST_EVENT,
  requestAssistantOpen,
} from "../assistant/assistant-shell-ui.js";
import {
  getAssistantConversationOrchestrator,
  type ConversationTurn,
} from "../assistant/assistant-conversation-orchestrator.js";
import type {
  GeospatialEngine,
  MapboxGlMapLike,
  MapMarker,
} from "@touristic/geospatial";
import {
  morroV1SearchCatalog,
  normalizeSearchText,
  type MorroV1SearchCatalogItem,
} from "@touristic/search";

import {
  createV1ImmersiveTourController,
  type V1ImmersiveTourController,
} from "./immersive-tour-v1-controller.js";
import { getV1ExplorePlaceActionOptions } from "./explore-location-actions-v1.js";
import { getV1ExploreLabel, getV1ExploreUiCopy } from "./explore-v1-i18n.js";
import {
  installExploreFlowBottomSheet,
  type ExploreFlowBottomSheetController,
} from "./explore-flow-bottom-sheet.js";
import { createPublicPlaceMapClient } from "./public-place-map-client-v2.js";
import {
  resolveV1ExploreAppliedResult,
  type AppliedExploreCriterion,
  getV1ExploreSubcategoryOptions,
  type V1ExploreOption,
} from "./explore-locations-v1-flow.js";

const DETAILS_COMMAND_PREFIX = "Fale sobre ";
const ASSISTANT_CATEGORY_ID_PREFIX = "assistant-category-";
const ASSISTANT_FLOW_RESULTS_ID = "assistant-category-results";
const ASSISTANT_FLOW_MESSAGE_ID = "assistant-category-results-message";
const TOUR_ROUTE_SOURCE = "tour-route-source";
const TOUR_ROUTE_LAYER = "tour-route-layer";
const TOUR_ROUTE_OUTLINE = "tour-route-outline";
const TOUR_ACTIVATION_TIMEOUT_MS = 20_000;
const UNREGISTERED_COMMERCIAL_ACTION_IDS = new Set([
  "restaurant.menu",
  "restaurant.reserve",
  "nightlife.tickets",
  "nightlife.menu",
  "hotel.accommodations",
  "hotel.reserve",
  "tour.reserve",
  "transport.request",
  "transport.ticket",
  "shop.products",
  "place.whatsapp",
  "place.photos",
  "nightlife.schedule",
  "tour.schedule",
  "tour.meeting_point",
  "transport.stop",
  "transport.schedule",
  "shop.schedule",
  "emergency.schedule",
]);

function projectLegacyMapActions(category: string, locale: AssistantLocale) {
  const actions: Array<
    Readonly<{
      actionId: string;
      label: string;
      value: string;
      action: "command" | "back-places";
    }>
  > = getV1ExplorePlaceActionOptions(category, locale).filter(
    ({ actionId }) => !UNREGISTERED_COMMERCIAL_ACTION_IDS.has(actionId),
  );
  if (
    category === "transport" &&
    !actions.some(({ actionId }) => actionId === "place.directions")
  ) {
    actions.push(
      Object.freeze({
        actionId: "place.directions",
        label: `📍 ${getV1ExploreLabel("directions", locale)}`,
        value: "como chegar",
        action: "command",
      }),
    );
  }
  if (
    category === "attractions" &&
    !actions.some(({ actionId }) => actionId === "place.share")
  ) {
    actions.push(
      Object.freeze({
        actionId: "place.share",
        label: getV1ExploreLabel("share", locale),
        value: "compartilhar",
        action: "command",
      }),
    );
  }
  return Object.freeze(actions);
}

const CANONICAL_MAP_DESTINATION_ID = "morro-de-sao-paulo";

interface PlaceRuntimeEnvironmentGlobal {
  readonly __MORRO_RUNTIME_ENV__?: Readonly<{
    VITE_PLACE_PLATFORM_AVAILABLE?: string;
  }>;
}

function legacyPlaceRuntimeAvailable(): boolean {
  return (
    (globalThis as typeof globalThis & PlaceRuntimeEnvironmentGlobal)
      .__MORRO_RUNTIME_ENV__?.VITE_PLACE_PLATFORM_AVAILABLE === "true"
  );
}

type ExploreStage = "menu" | "filters" | "places" | "detail" | "tour";

// Canonical media presentation is owned by the active place-detail controller.
const missingPhotoCopy = Object.freeze({
  pt: "Foto não disponível",
  en: "Photo unavailable",
  es: "Foto no disponible",
  he: "התמונה אינה זמינה",
} satisfies Record<AssistantLocale, string>);

/** Only published media references, never inferred or third-party substitutes. */
export function normalizePlaceDetailImageSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const source = value.trim();
  if (
    !source ||
    source.includes("\\") ||
    Array.from(source).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 32 || code === 127;
    })
  )
    return null;
  if (source.startsWith("/") && !source.startsWith("//")) return source;
  if (!/^https:\/\//iu.test(source)) return null;
  try {
    const url = new URL(source);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export interface PlaceDetailMediaPresentation {
  readonly src: string;
  readonly alt: string;
}

export function resolvePlaceDetailMedia(
  media: PublicPlaceMediaProjection | null | undefined,
  placeId: string,
  name: string,
): PlaceDetailMediaPresentation | null {
  return resolvePlaceDetailGallery(media, placeId, name)[0] ?? null;
}

/** Retains only references belonging to this place and avoids duplicate covers. */
export function resolvePlaceDetailGallery(
  media: PublicPlaceMediaProjection | null | undefined,
  placeId: string,
  name: string,
): readonly PlaceDetailMediaPresentation[] {
  if (!media || !placeId.trim()) return [];
  // Older projections may omit their identity. When supplied it must match.
  if (media.placeId !== undefined && media.placeId !== placeId) return [];
  const images: readonly (PublicPlaceMediaImage | null | undefined)[] = [
    media.coverImage,
    ...(Array.isArray(media.gallery)
      ? (media.gallery as readonly PublicPlaceMediaImage[])
      : []),
  ];
  const gallery: PlaceDetailMediaPresentation[] = [];
  const seenIds = new Set<string>();
  const seenSources = new Set<string>();
  for (const image of images) {
    const src = normalizePlaceDetailImageSource(image?.providerReference);
    const id = typeof image?.mediaId === "string" ? image.mediaId.trim() : "";
    if (src && !seenSources.has(src) && (!id || !seenIds.has(id))) {
      seenSources.add(src);
      if (id) seenIds.add(id);
      gallery.push(
        Object.freeze({
          src,
          alt:
            typeof image?.alt === "string" && image.alt.trim()
              ? image.alt.trim()
              : name,
        }),
      );
    }
  }
  return Object.freeze(gallery);
}

const galleryCopy = Object.freeze({
  pt: {
    previous: "Foto anterior",
    next: "Próxima foto",
    of: "de",
    gallery: "Fotos de",
    failed: "Uma foto não pôde ser carregada.",
    enlarge: "Ampliar foto",
    close: "Fechar foto",
  },
  en: {
    previous: "Previous photo",
    next: "Next photo",
    of: "of",
    gallery: "Photos of",
    failed: "A photo could not be loaded.",
    enlarge: "Enlarge photo",
    close: "Close photo",
  },
  es: {
    previous: "Foto anterior",
    next: "Foto siguiente",
    of: "de",
    gallery: "Fotos de",
    failed: "No se pudo cargar una foto.",
    enlarge: "Ampliar foto",
    close: "Cerrar foto",
  },
  he: {
    previous: "התמונה הקודמת",
    next: "התמונה הבאה",
    of: "מתוך",
    gallery: "תמונות של",
    failed: "לא ניתן לטעון תמונה.",
    enlarge: "הגדלת תמונה",
    close: "סגירת תמונה",
  },
} satisfies Record<
  AssistantLocale,
  {
    previous: string;
    next: string;
    of: string;
    gallery: string;
    failed: string;
    enlarge: string;
    close: string;
  }
>);

/** Adds the published gallery and an optional native image viewer. */
export function createPlaceDetailMedia(
  document: Document,
  media: PublicPlaceMediaProjection | null | undefined,
  placeId: string,
  name: string,
  locale: AssistantLocale,
  categoryLabel?: string,
  initialPhoto?: string | null,
): HTMLElement {
  const gallery = resolvePlaceDetailGallery(media, placeId, name);
  const figure = document.createElement("figure");
  figure.className = "md-place-detail-media";
  figure.dataset.mediaState = gallery.length ? "ready" : "missing";
  const fallback = document.createElement("span");
  fallback.className = "md-place-detail-media-fallback";
  fallback.setAttribute("role", "status");
  fallback.textContent = missingPhotoCopy[locale];
  fallback.hidden = gallery.length > 0;
  // Without published media the block stays a discrete graphic placeholder
  // carrying the place's own identity: name plus category, never another
  // establishment's photo.
  const captionLabel = categoryLabel?.trim();
  const caption = captionLabel ? document.createElement("span") : undefined;
  if (caption && captionLabel) {
    caption.className = "md-place-detail-media-caption";
    caption.textContent = [name, captionLabel].filter(Boolean).join(" · ");
    caption.hidden = gallery.length > 0;
  }
  let enlarge: HTMLButtonElement | undefined;
  if (gallery.length) {
    let image: HTMLImageElement | undefined;
    let viewer: HTMLDialogElement | undefined;
    figure.tabIndex = -1;
    enlarge = document.createElement("button");
    enlarge.type = "button";
    enlarge.className = "md-place-detail-gallery-enlarge";
    enlarge.textContent = "⤢";
    enlarge.setAttribute("aria-label", galleryCopy[locale].enlarge);
    const enlargeButton = enlarge;
    enlargeButton.addEventListener("click", () => {
      if (!image || !figure.isConnected || viewer?.open) return;
      const dialog = document.createElement("dialog");
      if (typeof dialog.showModal !== "function") return;
      dialog.className = "md-place-photo-viewer";
      dialog.setAttribute(
        "aria-label",
        `${galleryCopy[locale].gallery} ${name}`,
      );
      const close = document.createElement("button");
      close.type = "button";
      close.className = "md-place-photo-viewer-close";
      close.textContent = "×";
      close.setAttribute("aria-label", galleryCopy[locale].close);
      const photo = document.createElement("img");
      photo.alt = image.alt;
      photo.src = image.src;
      photo.decoding = "async";
      dialog.appendChild(close);
      dialog.appendChild(photo);
      close.addEventListener("click", () => dialog.close());
      // Let the native dialog handle Escape; do not close the parent place.
      dialog.addEventListener("keydown", (event) => {
        if (event.key === "Escape") event.stopPropagation();
      });
      dialog.addEventListener("close", () => {
        dialog.remove();
        if (viewer === dialog) viewer = undefined;
        if (enlargeButton.isConnected && !enlargeButton.hidden)
          enlargeButton.focus({ preventScroll: true });
      });
      photo.addEventListener("error", () => dialog.close());
      figure.appendChild(dialog);
      viewer = dialog;
      // Establish the native dialog return target for touch activation too.
      enlargeButton.focus({ preventScroll: true });
      dialog.showModal();
      close.focus({ preventScroll: true });
    });
    // Start on the tapped slide only if it belongs to this published gallery.
    let index = Math.max(
      0,
      gallery.findIndex((item) => item.src === initialPhoto),
    );
    const failed = new Set<number>();
    let previous: HTMLButtonElement | undefined;
    let next: HTMLButtonElement | undefined;
    let counter: HTMLElement | undefined;
    let status: HTMLElement | undefined;
    const display = (): void => {
      const item = gallery[index]!;
      const requestedIndex = index;
      const requestedImage = document.createElement("img");
      requestedImage.className = "md-place-detail-image";
      // Only one published slide is mounted; load the visible image immediately.
      requestedImage.loading = "eager";
      requestedImage.fetchPriority = index === 0 ? "high" : "auto";
      requestedImage.decoding = "async";
      requestedImage.alt = item.alt;
      requestedImage.addEventListener("error", () => {
        // An old request can finish after the visitor has changed slides.
        if (image !== requestedImage || failed.has(requestedIndex)) return;
        const restoreFocus =
          document.activeElement === previous ||
          document.activeElement === next ||
          document.activeElement === enlarge ||
          (document.activeElement?.parentElement === figure &&
            document.activeElement?.hasAttribute("data-gallery-entry"));
        failed.add(requestedIndex);
        if (status) status.textContent = galleryCopy[locale].failed;
        if (failed.size === gallery.length) {
          requestedImage.remove();
          image = undefined;
          if (previous) previous.hidden = true;
          if (next) next.hidden = true;
          if (counter) counter.hidden = true;
          enlargeButton.hidden = true;
          enlargeButton.remove();
          if (viewer?.open) viewer.close();
          fallback.hidden = false;
          if (caption) caption.hidden = false;
          figure.dataset.mediaState = "missing";
        } else move(1);
        if (restoreFocus && gallery.length - failed.size < 2)
          figure.focus({ preventScroll: true });
      });
      image?.remove();
      image = requestedImage;
      figure.prepend(requestedImage);
      requestedImage.src = item.src;
      requestedImage.addEventListener("click", () => {
        if (
          image === requestedImage &&
          !figure.querySelector("[data-gallery-entry]")
        )
          enlargeButton.click();
      });
      const remaining = gallery.length - failed.size;
      if (previous) previous.hidden = remaining < 2;
      if (next) next.hidden = remaining < 2;
      if (counter) {
        counter.hidden = remaining < 2;
        const visibleIndex = gallery
          .slice(0, index + 1)
          .filter((_, itemIndex) => !failed.has(itemIndex)).length;
        counter.textContent = `${visibleIndex} ${galleryCopy[locale].of} ${remaining}`;
        if (remaining > 1 && remaining <= 7) {
          const dots = document.createElement("span");
          dots.className = "md-place-gallery-dots";
          dots.setAttribute("aria-hidden", "true");
          for (let i = 1; i <= remaining; i++) {
            const dot = document.createElement("span");
            if (i === visibleIndex) dot.className = "is-current";
            dots.appendChild(dot);
          }
          counter.appendChild(dots);
        }
      }
    };
    const move = (direction: number): void => {
      for (let step = 0; step < gallery.length; step += 1) {
        index = (index + direction + gallery.length) % gallery.length;
        if (!failed.has(index)) {
          display();
          return;
        }
      }
    };
    if (gallery.length > 1) {
      let touchOrigin: { x: number; y: number } | undefined;
      figure.addEventListener(
        "touchstart",
        (event) => {
          const touch =
            !viewer?.open && event.touches.length === 1
              ? event.touches[0]
              : undefined;
          touchOrigin = touch
            ? { x: touch.clientX, y: touch.clientY }
            : undefined;
        },
        { passive: true },
      );
      figure.addEventListener(
        "touchcancel",
        () => {
          touchOrigin = undefined;
        },
        { passive: true },
      );
      figure.addEventListener(
        "touchend",
        (event) => {
          const origin = touchOrigin;
          touchOrigin = undefined;
          const touch = event.changedTouches[0];
          if (viewer?.open || !origin || !touch || event.touches.length !== 0)
            return;
          const dx = touch.clientX - origin.x;
          const dy = touch.clientY - origin.y;
          if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
          move((dx < 0 ? 1 : -1) * (locale === "he" ? -1 : 1));
        },
        { passive: true },
      );
      figure.tabIndex = -1;
      figure.setAttribute(
        "aria-label",
        `${galleryCopy[locale].gallery} ${name}`,
      );
      previous = document.createElement("button");
      previous.type = "button";
      previous.className = "md-place-detail-gallery-previous";
      previous.setAttribute("aria-label", galleryCopy[locale].previous);
      previous.textContent = locale === "he" ? "›" : "‹";
      previous.addEventListener("click", () => move(-1));
      next = document.createElement("button");
      next.type = "button";
      next.className = "md-place-detail-gallery-next";
      next.setAttribute("aria-label", galleryCopy[locale].next);
      next.textContent = locale === "he" ? "‹" : "›";
      next.addEventListener("click", () => move(1));
      counter = document.createElement("span");
      counter.className = "md-place-detail-gallery-counter";
      counter.setAttribute("aria-live", "polite");
      status = document.createElement("span");
      status.className = "md-place-detail-gallery-status";
      status.setAttribute("role", "status");
      figure.appendChild(previous);
      figure.appendChild(next);
      figure.appendChild(counter);
      figure.appendChild(status);
    }
    display();
  }
  figure.appendChild(fallback);
  if (enlarge && !enlarge.hidden) figure.appendChild(enlarge);
  if (caption) figure.appendChild(caption);
  return figure;
}

export interface ExploreSearchResult {
  readonly name: string;
  readonly category: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly area?: string;
  readonly description?: string;
  readonly source: "canonical" | "local" | "mapbox";
  readonly placeId?: string;
  readonly businessId?: string;
  readonly destinationId?: string;
  readonly aliases?: readonly string[];
  readonly tags?: readonly string[];
}

// Canonical share links contain only an explicit public place ID. Never carry
// the current query/fragment or manufacture an ID from a name or local key.
function publicSharePath(pathname: string, destinationId: string): boolean {
  return (
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(destinationId) &&
    (pathname === `/d/${destinationId}` ||
      pathname === `/d/${destinationId}/` ||
      (destinationId === CANONICAL_MAP_DESTINATION_ID &&
        (pathname === "/" || pathname === "/index.html")))
  );
}

export function publicPlaceShareUrl(
  href: string,
  published?: Pick<ExploreSearchResult, "source" | "placeId" | "destinationId">,
): string | undefined {
  try {
    const url = new URL(href);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return undefined;
    if (!published) return `${url.origin}${url.pathname}`;
    const { source, placeId, destinationId } = published;
    if (
      source !== "canonical" ||
      !placeId ||
      !/^[a-z0-9][a-z0-9_-]{0,159}$/u.test(placeId) ||
      !destinationId ||
      !publicSharePath(url.pathname, destinationId)
    )
      return undefined;
    const target = new URL(url.pathname, url.origin);
    target.searchParams.set("placeId", placeId);
    return target.href;
  } catch {
    return undefined;
  }
}

export function readPublicPlaceShareId(
  href: string,
  destinationId: string,
): string | undefined {
  try {
    const url = new URL(href);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      !publicSharePath(url.pathname, destinationId) ||
      url.searchParams.size !== 1
    )
      return undefined;
    const id = url.searchParams.get("placeId");
    return id && /^[a-z0-9][a-z0-9_-]{0,159}$/u.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

export type ExploreMapLocation = MorroV1SearchCatalogItem | ExploreSearchResult;

type ExploreRuntimeStatusDescriptor =
  | Readonly<{ kind: "selected"; place: string }>
  | Readonly<{ kind: "map-error"; error: unknown }>;

export interface ExploreLocationsCategory {
  readonly value: string;
  readonly label: string;
  readonly count: number;
}

export type ExploreLocationsCommand =
  | Readonly<{ type: "select_marker"; markerId: string }>
  | Readonly<{ type: "open_category"; category: string }>
  | Readonly<{ type: "apply_option"; value: string; inputPhotoAction?: object }>
  | Readonly<{ type: "show_all" }>
  | Readonly<{ type: "show_nearby" }>
  | Readonly<{
      type: "select_place";
      place: string;
      category?: string;
    }>
  | Readonly<{
      type: "select_place_id";
      placeId: string;
      origin?: "marker" | "share";
    }>
  | Readonly<{ type: "map_filter_category"; category: string }>
  | Readonly<{ type: "show_all_locations" }>
  | Readonly<{
      type: "show_search_results";
      refreshOnReturn?: (
        signal: AbortSignal,
        placeId: string,
      ) => Promise<() => readonly ExploreSearchResult[] | null | undefined>;
      query: string;
      category?: string;
      status?: "ready" | "empty" | "error";
      statusText?: string;
      results: readonly ExploreSearchResult[];
    }>
  | Readonly<{ type: "back_from_place" }>
  | Readonly<{ type: "back_to_filters" }>
  | Readonly<{ type: "back_to_menu" }>;

export interface ExploreActiveTourSnapshot {
  readonly tourId: string;
  readonly stage: "intro" | "list" | "stop" | "finale";
  readonly currentStopIndex: number;
  readonly totalStops: number;
}

export interface ExploreLocationsStateSnapshot {
  readonly category: string | null;
  readonly place: string | null;
  readonly publishedPlaceName?: string;
  readonly placeId?: string | null;
  readonly destinationId?: string | null;
  readonly source: "canonical" | "local" | "mapbox" | "legacy" | null;
  readonly stage: ExploreStage;
  readonly markerCount: number;
  readonly locationCount?: number;
  readonly sheetState: "peek" | "half" | "full" | null;
  readonly tour: ExploreActiveTourSnapshot | null;
}

export interface ExploreLocationsControlOptions {
  readonly document: Document;
}

export interface ExternalTourMapPreparation {
  isCurrent(): boolean;
  runSelection<T>(operation: () => Promise<T>): Promise<T | null>;
  publishGeometry(
    locations: readonly Readonly<{
      name: string;
      latitude: number;
      longitude: number;
    }>[],
  ): boolean;
}

export interface ExploreLocationsControl {
  prepareExternalTour(): Promise<ExternalTourMapPreparation | null>;
  execute(
    command: ExploreLocationsCommand,
    onSuperseded?: () => void,
  ): Promise<boolean>;
  canOpenTicketing?(value: string): boolean;
  openCurrentOffers?(): boolean;
  readLocalEstimate?():
    Readonly<{ text: string; signal: AbortSignal }> | undefined;
  getState(): ExploreLocationsStateSnapshot;
  refreshSavedPlaceActions?(): void;
  close(): void;
  setPlaceDestination(d: Parameters<typeof exploreScope>[0]): void;
  loadPublishedLocations(): Promise<void>;
  categories(locale: AssistantLocale): readonly ExploreLocationsCategory[];
  setGeospatialEngine(
    engine: GeospatialEngine | undefined,
    isLeaflet?: boolean,
  ): void;
  setNativeMap(map: MapboxGlMapLike | undefined): void;
  createInitialDiscoveryMarkers(
    locations: readonly ExploreMapLocation[],
  ): readonly MapMarker[];
  destroy(): void;
}

interface MapboxCompatibilityGlobal {
  readonly mapboxPrimaryInstance?: MapboxGlMapLike;
}

type ImmersiveTourMapLike = Omit<MapboxGlMapLike, "flyTo"> & {
  flyTo?: (options: {
    readonly center: [number, number];
    readonly zoom?: number;
    readonly pitch?: number;
    readonly bearing?: number;
    readonly duration?: number;
    readonly essential?: boolean;
  }) => void;
};

export function legacyPage(doc = globalThis.document): boolean {
  const data = doc?.documentElement?.dataset;
  return (
    (!data?.destinationTheme || data.destinationTheme === "morro") &&
    (!data?.destinationId ||
      data.destinationId === CANONICAL_MAP_DESTINATION_ID)
  );
}
const categoryValues = new Set(
  morroV1SearchCatalog.map((location) => location.category),
);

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

export function getExploreLocationsCategories(
  locale: AssistantLocale = "pt",
  rows: readonly ExploreMapLocation[] = legacyPage()
    ? morroV1SearchCatalog
    : [],
): readonly ExploreLocationsCategory[] {
  return Object.freeze(
    getAssistantMainMenu(locale)
      .filter((item) => categoryValues.has(item.value))
      .map((item) => ({
        value: item.value,
        label: item.label,
        count: rows.filter((location) => location.category === item.value)
          .length,
      })),
  );
}

export function getExploreLocationsForCategory(
  category: string,
): readonly MorroV1SearchCatalogItem[] {
  if (!legacyPage()) return [];
  return Object.freeze(
    morroV1SearchCatalog
      .filter((location) => location.category === category)
      .map((location) => resolveExplorePlaceIdentity(location)),
  );
}

export function resolveExploreLocationByName(
  place: string,
  category?: string,
): MorroV1SearchCatalogItem | undefined {
  if (!legacyPage()) return undefined;
  const normalizedPlace = normalizeSearchText(place);
  const normalizedCategory = category ? normalizeSearchText(category) : null;
  const matches = morroV1SearchCatalog.filter(
    (candidate) =>
      [candidate.name, ...(candidate.aliases ?? [])].some(
        (name) => normalizeSearchText(name) === normalizedPlace,
      ) &&
      (normalizedCategory === null ||
        normalizeSearchText(candidate.category) === normalizedCategory),
  );
  const identities = new Map<unknown, MorroV1SearchCatalogItem>();
  for (const candidate of matches) {
    const resolved = resolveExplorePlaceIdentity(candidate);
    const key =
      "placeId" in resolved ? resolved.placeId : legacyLocationKey(resolved);
    // Preserve discovery membership for the same identity, not a first-match
    // choice between distinct identities. Published detail owns its category.
    if (!identities.has(key)) identities.set(key, resolved);
  }
  return identities.size === 1 ? [...identities.values()][0] : undefined;
}

function legacyLocationKey(location: MorroV1SearchCatalogItem): string {
  return `${location.category}:${location.name}:${location.latitude}:${location.longitude}`;
}

export function createExploreLocationDetailsCommand(name: string): string {
  return `${DETAILS_COMMAND_PREFIX}${name}`;
}

export function getAssistantCategoryButtonId(category: string): string {
  return `${ASSISTANT_CATEGORY_ID_PREFIX}${category}`;
}

function currentMap(): MapboxGlMapLike | undefined {
  return (globalThis as typeof globalThis & MapboxCompatibilityGlobal)
    .mapboxPrimaryInstance;
}

/** Dataset membership alone does not establish visibility on the current camera. */
export function isExploreLocationVisible(
  document: Document,
  location: ExploreMapLocation,
  map: Pick<MapboxGlMapLike, "project"> | undefined,
): boolean {
  const container = document.getElementById("map");
  if (!container || !map?.project) return false;
  try {
    const rect = container.getBoundingClientRect();
    const point = map.project([location.longitude, location.latitude]);
    const margin = 24;
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= margin * 2 ||
      rect.height <= margin * 2 ||
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      point.x < margin ||
      point.x > rect.width - margin ||
      point.y < margin ||
      point.y > rect.height - margin
    )
      return false;
    const dock = document
      .getElementById("unified-assistant-dock")
      ?.getBoundingClientRect();
    if (!dock || dock.width <= 0 || dock.height <= 0) return true;
    const x = rect.left + point.x;
    const y = rect.top + point.y;
    return (
      x < dock.left - margin ||
      x > dock.right + margin ||
      y < dock.top - margin ||
      y > dock.bottom + margin
    );
  } catch {
    // A provider which cannot project has not established visibility.
    return false;
  }
}

function clearTourPresentation(document: Document): void {
  const map = currentMap();
  if (map?.getLayer?.(TOUR_ROUTE_LAYER)) map.removeLayer?.(TOUR_ROUTE_LAYER);
  if (map?.getLayer?.(TOUR_ROUTE_OUTLINE)) {
    map.removeLayer?.(TOUR_ROUTE_OUTLINE);
  }
  if (map?.getSource?.(TOUR_ROUTE_SOURCE)) {
    map.removeSource?.(TOUR_ROUTE_SOURCE);
  }

  const tourSelect = document.getElementById("tour-select");
  if (tourSelect instanceof HTMLSelectElement) tourSelect.selectedIndex = -1;
  document.dispatchEvent(new CustomEvent("morro:tour-selection-reset"));
}

function markerForLocation(
  location: ExploreMapLocation,
  index: number,
  openPopup = false,
): MapMarker {
  const canonicalPlaceId =
    "source" in location &&
    location.source === "canonical" &&
    "placeId" in location &&
    typeof location.placeId === "string"
      ? location.placeId.trim()
      : "";
  return Object.freeze({
    id: canonicalPlaceId
      ? `explore:${location.category}:canonical:${canonicalPlaceId}`
      : ("id" in location ? location.id?.trim() : undefined) ||
        `explore:${location.category}:${index}:${location.name}`,
    position: Object.freeze({
      latitude: location.latitude,
      longitude: location.longitude,
    }),
    label: location.name,
    ...(openPopup ? { openPopup: true } : {}),
  });
}

function discoveryClusterLabel(count: number, locale: AssistantLocale): string {
  if (locale === "pt") return `${count} locais`;
  if (locale === "es") return `${count} lugares`;
  if (locale === "he") return `${count} מקומות`;
  return `${count} places`;
}

function describeExploreError(error: unknown, locale: AssistantLocale): string {
  return error instanceof Error
    ? error.message
    : getV1ExploreUiCopy(locale).mapUnknown;
}

function assistantMessagesArea(document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    "#assistant-messages .messages-area",
  );
}

function removeAssistantFlowResults(document: Document): void {
  document.getElementById(ASSISTANT_FLOW_RESULTS_ID)?.remove();
  document.getElementById(ASSISTANT_FLOW_MESSAGE_ID)?.remove();
}

function categoryBounds(
  locations: readonly ExploreMapLocation[],
): [[number, number], [number, number]] | null {
  if (
    locations.length === 0 ||
    locations.some(
      ({ latitude, longitude }) =>
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180,
    )
  )
    return null;
  const longitudes = locations.map((location) => location.longitude);
  const latitudes = locations.map((location) => location.latitude);
  return [
    [Math.min(...longitudes), Math.min(...latitudes)],
    [Math.max(...longitudes), Math.max(...latitudes)],
  ];
}

function unifiedDockBottomPadding(document: Document, fallback = 260): number {
  const dock = document.getElementById("unified-assistant-dock");
  const viewportHeight =
    document.defaultView?.innerHeight ?? document.documentElement.clientHeight;
  const dockHeight = dock?.offsetHeight ?? 0;
  if (dockHeight <= 0) return fallback;
  return Math.min(
    Math.max(180, viewportHeight * 0.58),
    Math.max(fallback, dockHeight + 40),
  );
}

/** Center a selected point in the exposed map, not underneath an expanded dock. */
export function selectedLocationMapPadding(document: Document): {
  top: number;
  bottom: number;
  left: number;
  right: number;
} {
  const fallback = {
    top: 120,
    bottom: unifiedDockBottomPadding(document),
    left: 56,
    right: 56,
  };
  const mapElement = document.getElementById("map");
  const map = mapElement?.getBoundingClientRect();
  const dock = document
    .getElementById("unified-assistant-dock")
    ?.getBoundingClientRect();
  if (
    !map ||
    !dock ||
    ![
      map.left,
      map.top,
      map.width,
      map.height,
      dock.left,
      dock.top,
      dock.width,
      dock.height,
    ].every(Number.isFinite) ||
    map.width <= 48 ||
    map.height <= 48 ||
    dock.width <= 0 ||
    dock.height <= 0
  )
    return fallback;

  // Use the actual free strip, even when the expanded sheet starts above
  // the old fixed 120px top padding. Check real overlay hit targets below.
  const margin = 24;
  const bounds = {
    left: Math.max(margin, -map.left + margin),
    right: Math.min(
      map.width - margin,
      (document.defaultView?.innerWidth ?? map.left + map.width) -
        map.left -
        margin,
    ),
    top: Math.max(margin, -map.top + margin),
    bottom: Math.min(
      map.height - margin,
      (document.defaultView?.innerHeight ?? map.top + map.height) -
        map.top -
        margin,
    ),
  };
  const obstruction = {
    left: dock.left - map.left - margin,
    right: dock.left + dock.width - map.left + margin,
    top: dock.top - map.top - margin,
    bottom: dock.top + dock.height - map.top + margin,
  };
  const candidates =
    obstruction.left >= bounds.right ||
    obstruction.right <= bounds.left ||
    obstruction.top >= bounds.bottom ||
    obstruction.bottom <= bounds.top
      ? [bounds]
      : [
          { ...bounds, bottom: Math.min(bounds.bottom, obstruction.top) },
          { ...bounds, top: Math.max(bounds.top, obstruction.bottom) },
          { ...bounds, right: Math.min(bounds.right, obstruction.left) },
          { ...bounds, left: Math.max(bounds.left, obstruction.right) },
        ];
  const area = (region: typeof bounds): number =>
    (region.right - region.left) * (region.bottom - region.top);
  const regions = candidates
    .filter(
      (candidate) =>
        candidate.right - candidate.left >= 24 &&
        candidate.bottom - candidate.top >= 24,
    )
    .sort((a, b) => area(b) - area(a));
  for (const region of regions) {
    const middleX = (region.left + region.right) / 2;
    const middleY = (region.top + region.bottom) / 2;
    // Prefer the middle of the largest exposed rectangle. If another shell
    // control covers it, sample nearby points within that same rectangle.
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.5, 0.75],
      [0.25, 0.5],
      [0.75, 0.5],
      [0.25, 0.75],
      [0.75, 0.75],
      [0.5, 0.25],
      [0.25, 0.25],
      [0.75, 0.25],
    ] as const) {
      const x = region.left + (region.right - region.left) * fx;
      const y = region.top + (region.bottom - region.top) * fy;
      if (mapElement && typeof document.elementFromPoint === "function") {
        const hit = document.elementFromPoint(map.left + x, map.top + y);
        if (!hit || !mapElement.contains(hit) || hit.closest(".mapboxgl-ctrl"))
          continue;
      }
      return {
        top: region.top + 2 * Math.max(0, y - middleY),
        bottom: map.height - region.bottom + 2 * Math.max(0, middleY - y),
        left: region.left + 2 * Math.max(0, x - middleX),
        right: map.width - region.right + 2 * Math.max(0, middleX - x),
      };
    }
  }
  return fallback;
}

function categoryCenter(
  locations: readonly ExploreMapLocation[],
): { latitude: number; longitude: number } | null {
  if (locations.length === 0) return null;
  const latitude =
    locations.reduce((total, location) => total + location.latitude, 0) /
    locations.length;
  const longitude =
    locations.reduce((total, location) => total + location.longitude, 0) /
    locations.length;
  return { latitude, longitude };
}

function frameLocationsOnMap(
  document: Document,
  locations: readonly ExploreMapLocation[],
  geospatialEngine: GeospatialEngine | undefined,
  selected = false,
): void {
  const map = currentMap();
  if (locations.length === 1) {
    const location = locations[0];
    if (!location) return;
    if (map?.flyTo) {
      const paddedMap = map as typeof map & {
        flyTo(options: {
          center: [number, number];
          zoom?: number;
          duration?: number;
          essential?: boolean;
          padding?: {
            top: number;
            bottom: number;
            left: number;
            right: number;
          };
        }): void;
      };
      paddedMap.flyTo({
        center: [location.longitude, location.latitude],
        zoom: 16,
        duration: 650,
        essential: true,
        padding: selected
          ? selectedLocationMapPadding(document)
          : {
              top: 120,
              bottom: unifiedDockBottomPadding(document),
              left: 56,
              right: 56,
            },
      });
    } else if (map) {
      map.setCenter([location.longitude, location.latitude]);
      map.setZoom?.(16);
    } else if (geospatialEngine?.initialized) {
      void geospatialEngine.setCenter({
        latitude: location.latitude,
        longitude: location.longitude,
      });
    }
    return;
  }

  const bounds = categoryBounds(locations);
  if (bounds && map?.fitBounds) {
    map.fitBounds(bounds, {
      padding: {
        top: 120,
        bottom: unifiedDockBottomPadding(document),
        left: 56,
        right: 56,
      },
      duration: 650,
      essential: true,
    });
    return;
  }

  const center = categoryCenter(locations);
  if (!center) return;
  if (geospatialEngine?.initialized) {
    void geospatialEngine.setCenter(center);
  } else {
    map?.setCenter([center.longitude, center.latitude]);
  }
}

const TICKETING_OFFER_ID = /^[A-Za-z0-9_-]{3,120}$/u;

function tourTicketingUrl(value: string): string | null {
  if (value.startsWith("commerce:offer:")) {
    const id = value.slice("commerce:offer:".length);
    return TICKETING_OFFER_ID.test(id)
      ? `/tour-booking.html?offer=${encodeURIComponent(id)}&source=map&mode=tour`
      : null;
  }

  if (value.startsWith("commerce:offers:")) {
    const rawIds = value.slice("commerce:offers:".length).split(",");
    if (
      rawIds.length === 0 ||
      rawIds.some((id) => !TICKETING_OFFER_ID.test(id))
    ) {
      return null;
    }
    return `/tour-booking.html?offers=${rawIds
      .map(encodeURIComponent)
      .join(",")}&source=map&mode=tour`;
  }

  return null;
}

function isBackToMenuValue(value: string): boolean {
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

function getCurrentPosition(
  document: Document,
): Promise<Readonly<{ latitude: number; longitude: number }> | null> {
  const geolocation = document.defaultView?.navigator.geolocation;
  if (!geolocation) return Promise.resolve(null);

  return new Promise((resolve) => {
    geolocation.getCurrentPosition(
      (position) =>
        resolve(
          Object.freeze({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          }),
        ),
      () => resolve(null),
      { enableHighAccuracy: true, maximumAge: 15_000, timeout: 10_000 },
    );
  });
}

type ExploreCameraPadding = Readonly<{
  top: number;
  bottom: number;
  left: number;
  right: number;
}>;

type ExploreCameraMap = MapboxGlMapLike & {
  getPadding?(): ExploreCameraPadding;
  setPadding?(padding: ExploreCameraPadding): void;
  getPitch?(): number;
  getBearing?(): number;
  stop?(): void;
  jumpTo?(options: {
    center: [number, number];
    zoom: number;
    pitch?: number;
    bearing?: number;
    padding?: ExploreCameraPadding;
  }): void;
};

/** Keeps the pre-detail camera within one map, dataset and interaction owner. */
export function createExploreCameraReturn({
  document,
  read,
}: {
  document: Document;
  read: () => {
    map: ExploreCameraMap | undefined;
    dataset: number;
    interaction: number;
    detail: boolean;
    blocked: boolean;
    destroyed: boolean;
  };
}) {
  let epoch = 0;
  let closed = false;
  let saved:
    | {
        map: ExploreCameraMap;
        dataset: number;
        camera: {
          center: [number, number];
          zoom: number;
          pitch?: number;
          bearing?: number;
          padding?: ExploreCameraPadding;
        };
      }
    | undefined;
  const owner = (value: string): void => {
    document
      .getElementById("map")
      ?.setAttribute("data-explore-camera-owner", value);
  };
  const invalidate = (next = "dataset"): void => {
    epoch += 1;
    saved = undefined;
    if (!closed) owner(next);
  };
  const Observer = document.defaultView?.MutationObserver;
  const observer = Observer
    ? new Observer((records) => {
        if (
          ["navigation", "tour"].includes(
            document.body?.dataset.mdMode ?? "",
          ) ||
          records.some((record) =>
            ["navigation", "tour"].includes(record.oldValue ?? ""),
          )
        )
          invalidate("external");
      })
    : null;
  if (document.body)
    observer?.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-md-mode"],
      attributeOldValue: true,
    });
  return Object.freeze({
    invalidate,
    generation: () => epoch,
    select(alreadyDetail: boolean): void {
      if (closed) return;
      const state = read();
      if (!alreadyDetail) {
        invalidate("detail");
        const map = state.map;
        if (state.blocked || state.destroyed || !map) return;
        try {
          const center = map.getCenter?.();
          const zoom = map.getZoom?.();
          if (
            !center ||
            !Number.isFinite(center.lng) ||
            !Number.isFinite(center.lat) ||
            typeof zoom !== "number" ||
            !Number.isFinite(zoom)
          )
            return;
          const pitch = map.getPitch?.(),
            bearing = map.getBearing?.();
          if (
            (pitch !== undefined && !Number.isFinite(pitch)) ||
            (bearing !== undefined && !Number.isFinite(bearing))
          )
            return;
          const padding = map.getPadding?.();
          if (
            padding &&
            ![padding.top, padding.bottom, padding.left, padding.right].every(
              (value) => Number.isFinite(value) && value >= 0,
            )
          )
            return;
          saved = {
            map,
            dataset: state.dataset,
            camera: {
              center: [center.lng, center.lat],
              zoom,
              ...(pitch === undefined ? {} : { pitch }),
              ...(bearing === undefined ? {} : { bearing }),
              ...(padding === undefined ? {} : { padding: { ...padding } }),
            },
          };
        } catch {
          // A provider that cannot report its camera cannot establish a snapshot.
        }
      }
      owner("detail");
    },
    restore(work: Promise<void>): Promise<boolean> {
      if (closed) return Promise.resolve(false);
      owner("restore");
      const expectedEpoch = epoch,
        expected = saved,
        interaction = read().interaction;
      return work.then(
        () => {
          const state = read();
          if (
            closed ||
            state.destroyed ||
            state.blocked ||
            state.detail ||
            epoch !== expectedEpoch ||
            !expected ||
            saved !== expected ||
            state.interaction !== interaction ||
            state.map !== expected.map ||
            state.dataset !== expected.dataset
          )
            return false;
          try {
            const map = expected.map;
            if (!map.jumpTo && !map.flyTo && !map.setZoom) return false;
            map.stop?.();
            if (map.jumpTo) map.jumpTo(expected.camera);
            else if (map.flyTo) map.flyTo({ ...expected.camera, duration: 0 });
            else {
              if (!map.setZoom) return false;
              if (expected.camera.padding) {
                if (!map.setPadding) return false;
                map.setPadding(expected.camera.padding);
              }
              map.setCenter(expected.camera.center);
              map.setZoom(expected.camera.zoom);
            }
            saved = undefined;
            return true;
          } catch {
            return false;
          }
        },
        () => false,
      );
    },
    destroy(): void {
      closed = true;
      invalidate();
      observer?.disconnect();
      document
        .getElementById("map")
        ?.removeAttribute("data-explore-camera-owner");
    },
  });
}

export function installExploreLocationsControl({
  document,
}: ExploreLocationsControlOptions): ExploreLocationsControl {
  const submenu = document.getElementById("submenu");
  const submenuContainer = document.getElementById("submenuContainer");

  document.getElementById("controls")?.remove();
  submenu?.classList.add("hidden");
  submenu?.setAttribute("aria-hidden", "true");
  submenuContainer?.replaceChildren();

  const placeDetailStyles = createFeatureStyleGate(document);
  const detailMinimizeButton = document.querySelector(
    "#assistant-messages .minimize-button",
  );
  detailMinimizeButton?.addEventListener("click", placeDetailStyles.cancel);
  document.addEventListener(
    ASSISTANT_CLOSE_REQUEST_EVENT,
    placeDetailStyles.cancel,
  );

  let geospatialEngine: GeospatialEngine | undefined;
  let activeCategoryButton: HTMLButtonElement | undefined;
  let activeCategory: ExploreLocationsCategory | undefined;
  let activePlace: string | undefined;
  let activePlaceLocation: ExploreMapLocation | undefined;
  let stayOwner:
    { id: string; clock: Intl.DateTimeFormat; cancel?: () => void } | undefined;
  let activePlaceDetail:
    | Readonly<{
        placeId: string;
        location: ExploreMapLocation;
        ticketValue?: string;
        admission?: {
          publication: PublicPlaceDetail;
          owner: AdmissionPreviewOwner;
          quantities: Map<PublicOfferSummary, number>;
          controls: Map<HTMLButtonElement, PublicOfferSummary>;
          dispose?: () => void;
          repaint?: () => void;
          closed?: boolean;
          review?: AbortController;
        };
        pricedOffers?: boolean;
        visitLines?: readonly string[];
        shortDescription?: string;
        publishedLocation?: ExploreSearchResult;
        categoryLabel: string;
        description: string;
        commerce?: PublicPlaceCommerceProjection | null;
        media?: PublicPlaceMediaProjection | null;
        revisionId?: string;
        stayOwner?: NonNullable<typeof stayOwner>;
        shop?: () => boolean;
        shopContactContext?: () => boolean;
        tourOwner?: NonNullable<typeof stayOwner>;
        dining?: {
          owner: NonNullable<typeof stayOwner>;
          hours: ReadonlyMap<number, string>;
          clock: Intl.DateTimeFormat | undefined;
          mediaReady: boolean;
        };
        contactAuthorization?: Readonly<{ value: string; url: string }>;
        locale: AssistantLocale;
      }>
    | undefined;
  const sectionOrigins = new WeakMap<
    object,
    NonNullable<ReturnType<typeof capturePlaceSectionOrigin>>
  >();
  let activePlaceActionValues: readonly string[] = Object.freeze([]);
  let activeStage: ExploreStage = "menu";
  let visibleLocations: readonly ExploreMapLocation[] = Object.freeze([]);
  let activeSearchQuery = "";
  let nativeMap: MapboxGlMapLike | undefined;
  let detachNativeMap: (() => void) | undefined;
  let destroyed = false;
  let scope: Scope | undefined = legacyPage(document) ? morroScope : undefined;
  const context = () =>
    scope?.destinationId === CANONICAL_MAP_DESTINATION_ID
      ? undefined
      : scope?.destinationId;
  const activeDestinationContext = () => {
    const id = context();
    if (destroyed || !id) return false;
    const page = document.documentElement.dataset;
    return (
      page.destinationState !== "unavailable" &&
      page.destinationId === id &&
      page.destinationSource === "destination-owner"
    );
  };
  const canonicalPlaceRuntimeAvailable = () =>
    context() ? activeDestinationContext() : legacyPlaceRuntimeAvailable();
  const showCount = (value: string) => {
    if (!activeDestinationContext()) return;
    const count = document.getElementById("destination-places-count");
    if (count) {
      count.textContent = value;
      count.hidden = false;
    }
  };
  let publishedLocations: readonly ExploreSearchResult[] = Object.freeze([]);
  let publishedPlacesRequest: Promise<void> | undefined;
  let catalogCommandGeneration = 0;
  const loadPublishedLocations = (): Promise<void> => {
    if (publishedPlacesRequest) return publishedPlacesRequest;
    const browserFetch = document.defaultView?.fetch?.bind(
      document.defaultView,
    );
    if (!scope || !canonicalPlaceRuntimeAvailable() || !browserFetch) {
      showCount("Indisponível");
      return Promise.resolve();
    }
    const requestedScope = scope;
    publishedPlacesRequest = loadExplorePublishedPlaces(
      createPublicPlaceMapClient(browserFetch, context()),
      undefined,
      scope,
    )
      .then((locations) => {
        if (
          scope !== requestedScope ||
          (context() && !activeDestinationContext())
        ) {
          publishedPlacesRequest = undefined;
          return;
        }
        if (!destroyed) {
          publishedLocations = locations;
          if (context()) {
            showCount(String(runtimeLocations().length));
            refreshCategoryPresentation();
            emitStateChange();
          }
        }
      })
      .catch(() => {
        publishedPlacesRequest = undefined;
        if (scope === requestedScope) showCount("Indisponível");
      });
    return publishedPlacesRequest;
  };
  const runtimeLocations = (
    category?: string,
  ): readonly ExploreMapLocation[] =>
    scope
      ? mergeExplorePlaceCatalog(publishedLocations, undefined, category, scope)
      : [];
  let datasetGeneration = 0;
  let renderGeneration = 0;
  let markerQueue: Promise<void> = Promise.resolve();
  let cameraRedrawQueued = false;
  let datasetCategory: string | undefined;
  let retainedMenuContext = false;
  let datasetGeometryGeneration = 0;
  let externalTourOwnsMap = false;
  const placeCamera = createExploreCameraReturn({
    document,
    read: () => ({
      map: nativeMap ?? currentMap(),
      dataset: datasetGeometryGeneration,
      interaction: interactionGeneration,
      detail: activeStage === "detail",
      blocked:
        externalTourOwnsMap ||
        ["navigation", "tour"].includes(document.body?.dataset.mdMode ?? ""),
      destroyed,
    }),
  });
  const geometryElement = document.getElementById("map");
  geometryElement?.setAttribute("data-explore-dataset-contract", "bounds-v1");
  const clearDatasetGeometry = (): void => {
    geometryElement?.removeAttribute("data-explore-dataset-bounds");
    geometryElement?.removeAttribute("data-explore-dataset-generation");
  };
  const publishDatasetGeometry = (): void => {
    const bounds = categoryBounds(visibleLocations);
    if (!bounds || destroyed || datasetGeometryGeneration <= 0) {
      clearDatasetGeometry();
      return;
    }
    geometryElement?.setAttribute(
      "data-map-member-count",
      String(visibleLocations.length),
    );
    geometryElement?.setAttribute(
      "data-explore-dataset-bounds",
      JSON.stringify(bounds),
    );
    geometryElement?.setAttribute(
      "data-explore-dataset-generation",
      String(datasetGeometryGeneration),
    );
  };
  let activeMarkerMembers: readonly ExploreMapLocation[] | undefined;
  const syncLocationCounts = (): void => {
    const map = document.getElementById("map");
    map?.setAttribute("data-map-member-count", String(visibleLocations.length));
    map?.setAttribute(
      "data-explore-location-count",
      String(activeMarkerMembers?.length ?? visibleLocations.length),
    );
  };
  syncLocationCounts();
  let datasetCriteria: readonly AppliedExploreCriterion[] = Object.freeze([]);
  let placeReturnCriteria: readonly AppliedExploreCriterion[] = Object.freeze(
    [],
  );
  const markerRegistry = new Map<string, readonly ExploreMapLocation[]>();
  const initialRegistry = new Map<string, readonly ExploreMapLocation[]>();
  let initialLocations: readonly ExploreMapLocation[] = [];
  let initialSourceLocations: readonly ExploreMapLocation[] | undefined;
  let initialGeneration = 0;
  let restoreCurrentFlow: (() => void) | undefined;
  let closeMarkerList: (() => void) | undefined;
  let refreshMarkerList: (() => void) | undefined;
  let markerReturn:
    { placeId: string; destination: string | undefined } | undefined;
  let returnToMarkerList: (() => boolean) | undefined;

  const replaceMarkersSerial = (
    markers: readonly MapMarker[],
  ): Promise<void> => {
    const requested = ++renderGeneration;
    const engine = geospatialEngine;
    const work = markerQueue
      .catch(() => undefined)
      .then(async () => {
        if (
          destroyed ||
          requested !== renderGeneration ||
          engine !== geospatialEngine
        )
          return;
        await engine?.replaceMarkers(markers);
      });
    markerQueue = work;
    return work;
  };

  const installDataset = (
    locations: readonly ExploreMapLocation[],
    category?: string,
    criteria: readonly AppliedExploreCriterion[] = Object.freeze([]),
  ): void => {
    placeCamera.invalidate();
    datasetGeneration += 1;
    datasetGeometryGeneration += 1;
    externalTourOwnsMap = false;
    clearDatasetGeometry();
    visibleLocations = Object.freeze([...locations]);
    activeMarkerMembers = undefined;
    retainedMenuContext = false;
    syncLocationCounts();
    datasetCategory = category;
    datasetCriteria = Object.freeze([...criteria]);
    markerRegistry.clear();
    closeMarkerList = undefined;
    refreshMarkerList = undefined;
    returnToMarkerList = undefined;
  };

  const groupedMarkers = (
    locations: readonly ExploreMapLocation[],
    registry: Map<string, readonly ExploreMapLocation[]>,
    prefix: string,
    popup = false,
  ): readonly MapMarker[] => {
    registry.clear();
    const members = locations.map((location, index) => ({
      key: `${prefix}:${index}`,
      longitude: location.longitude,
      latitude: location.latitude,
      location,
    }));
    let groups = members.map((member) => ({
      members: [member],
      anchor: member,
    }));
    const projection = nativeMap?.project?.bind(nativeMap);
    let supported = Boolean(
      projection &&
      typeof nativeMap?.on === "function" &&
      typeof nativeMap?.off === "function",
    );
    if (supported && !popup) {
      try {
        groups = groupProjectedMarkers(members, (coordinates) =>
          projection!.call(nativeMap, coordinates),
        ).map((group) => ({
          members: [...group.members],
          anchor: group.anchor,
        }));
      } catch {
        supported = false;
      }
    }
    document
      .getElementById("map")
      ?.setAttribute(
        "data-marker-grouping",
        supported ? "projected" : "unavailable",
      );
    return Object.freeze(
      groups.map((group) => {
        const location = group.anchor.location;
        const sameCategory = group.members.every(
          (member) => member.location.category === location.category,
        );
        const category = sameCategory ? location.category : "mixed";
        const id =
          group.members.length > 1
            ? `explore:${category}:cluster:${group.members.length}:${group.members.map((member) => member.key).join("|")}`
            : "placeId" in location &&
                location.placeId &&
                "source" in location &&
                location.source === "canonical"
              ? markerForLocation(location, 0, popup).id
              : `explore:${category}:member:${group.anchor.key}`;
        registry.set(
          id,
          Object.freeze(group.members.map((member) => member.location)),
        );
        return Object.freeze({
          ...markerForLocation(location, 0, popup),
          id,
          label:
            group.members.length > 1
              ? discoveryClusterLabel(group.members.length, currentLocale())
              : location.name,
        });
      }),
    );
  };

  let mainMenuContainer: HTMLElement | undefined;
  let interactionGeneration = 0;
  let detailSheetEpoch = 0;
  let immersiveTourController: V1ImmersiveTourController | undefined;
  let exploreFlowBottomSheet: ExploreFlowBottomSheetController | undefined;
  let placeReturnLocations: readonly ExploreMapLocation[] = Object.freeze([]);
  let placeReturnMessage = "";
  let placeReturnIsSearch = false;
  let refreshSearchPage: Extract<
    ExploreLocationsCommand,
    { type: "show_search_results" }
  >["refreshOnReturn"];
  const categoryListeners = new Map<HTMLButtonElement, EventListener>();
  const currentLocale = (): AssistantLocale =>
    normalizeAssistantVoiceLanguage(document.documentElement.lang);
  const currentCategories = (
    locale = currentLocale(),
  ): readonly ExploreLocationsCategory[] =>
    getExploreLocationsCategories(
      locale,
      scope === morroScope ? morroV1SearchCatalog : runtimeLocations(),
    ).map((category) => ({
      ...category,
      count: runtimeLocations(category.value).length,
    }));

  const contextualRail = document.getElementById("assistant-category-rail");
  const contextualRailBack =
    contextualRail?.querySelector<HTMLButtonElement>(
      "[data-context-rail-back]",
    ) ?? null;
  const contextualRailScroll =
    contextualRail?.querySelector<HTMLElement>(
      ".md-assistant-category-scroll",
    ) ?? null;
  const categoryRailTemplate = contextualRailScroll?.cloneNode(
    true,
  ) as HTMLElement | null;

  let contextualRailEpoch = 0;
  let clusterSheetEpoch = 0;
  let detailPresentationEpoch = 0;
  let detailSurface: HTMLElement | null = null;
  let detailLifecycle:
    ReturnType<typeof createDetailSurfaceLifecycle> | undefined;
  let lifecycleTicket: number | undefined;
  const isDetailSurfaceVisible = (): boolean => {
    const surface = document.getElementById("assistant-messages");
    return (
      !!surface?.isConnected &&
      !surface.hidden &&
      !surface.classList.contains("hidden") &&
      surface.getAttribute("aria-hidden") !== "true"
    );
  };
  const viewportRestorer = createDetailViewportRestorer(
    () => {
      if (
        destroyed ||
        activeStage !== "detail" ||
        !activePlaceLocation ||
        !isDetailSurfaceVisible()
      )
        return null;
      const message = document.getElementById(ASSISTANT_FLOW_MESSAGE_ID);
      const area = assistantMessagesArea(document);
      const dock = document.getElementById("unified-assistant-dock");
      if (
        !message?.isConnected ||
        !area?.contains(message) ||
        !dock?.isConnected
      )
        return null;
      return {
        epoch: detailSheetEpoch,
        presentationEpoch: detailPresentationEpoch,
        location: activePlaceLocation,
        detail: activePlaceDetail,
        locale: currentLocale(),
        message,
        area,
        dock,
        key: `detail:${detailSheetEpoch}`,
      };
    },
    () => exploreFlowBottomSheet?.getContextualState() ?? null,
    (height) => exploreFlowBottomSheet?.setState(height),
  );
  // A view onto one live card. It never survives the card or enters shared state.
  let lastEstimate:
    | {
        controller: AbortController;
        current(): boolean;
        text: string;
      }
    | undefined;
  const discardStaleEstimate = () => {
    if (!lastEstimate || lastEstimate.current()) return;
    if (
      activePlaceDetail?.admission?.review === lastEstimate.controller &&
      !currentOfferSelection(true)
    )
      return clearAdmissions();
    const { controller } = lastEstimate;
    lastEstimate = undefined;
    controller.abort();
  };
  const readLocalEstimate = () => {
    discardStaleEstimate();
    if (!lastEstimate) return;
    return { text: lastEstimate.text, signal: lastEstimate.controller.signal };
  };
  const catalogCleanups = new Set<() => void>();
  const clearCatalogControls = () => {
    for (const discard of catalogCleanups) discard();
  };
  // Restored cards keep their original deadline, even if a product has the same ID.
  const overviewOfferEnds = new WeakMap<Element, number>();
  const observeCatalogTrack = (message: HTMLElement) => {
    const section = message.querySelector<HTMLElement>(
      ".md-place-catalog-overview",
    );
    if (!section) return;
    const track = section.querySelector<HTMLElement>(".md-place-catalog-track");
    const action = section.querySelector<HTMLElement>(
      ".md-place-catalog-action",
    );
    let hasOffers = false;
    const focusMessage = () => {
      message.tabIndex = -1;
      message.focus({ preventScroll: true });
    };
    const update = () => {
      if (!track) return;
      const overflow =
        track.clientWidth > 0 && track.scrollWidth > track.clientWidth;
      track.tabIndex = overflow ? 0 : -1;
      if (action) {
        const focused = action.contains(document.activeElement);
        action.hidden = !overflow || !hasOffers;
        if (focused && action.hidden) focusMessage();
      }
    };
    const Observer = document.defaultView?.ResizeObserver;
    const observer = track && Observer ? new Observer(update) : undefined;
    if (track) observer?.observe(track);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const discard = () => {
      if (timer !== undefined) clearTimeout(timer);
      observer?.disconnect();
      catalogCleanups.delete(discard);
    };
    const refresh = () => {
      const now = Date.now();
      let next = Infinity;
      hasOffers = false;
      for (const item of Array.from((track ?? section).children)) {
        const end = overviewOfferEnds.get(item);
        if (end === undefined) continue;
        if (end <= now) item.remove();
        else {
          hasOffers = true;
          next = Math.min(next, end);
        }
      }
      const shortcuts = message.querySelector<HTMLElement>(
        ".md-place-catalog-links",
      );
      const schedule = shortcuts?.querySelector(
        ".md-place-catalog-schedule-tab",
      );
      if (schedule && !section.querySelector(".md-place-catalog-schedule")) {
        if (document.activeElement === schedule) focusMessage();
        schedule.remove();
      }
      if (shortcuts && !hasOffers) {
        if (shortcuts.contains(document.activeElement)) focusMessage();
        shortcuts.remove();
        const heading = section.querySelector<HTMLElement>(
          ".md-place-catalog-heading",
        );
        if (heading)
          heading.textContent = {
            pt: "Produtos",
            en: "Products",
            es: "Productos",
            he: "מוצרים",
          }[currentLocale()];
        const intro = message.querySelector<HTMLElement>(
          ".md-assistant-place-detail-description",
        );
        if (intro) intro.hidden = false;
        const offer =
          contextualRail?.querySelector<HTMLButtonElement>(
            '[data-value^="place-action:offers:"]',
          ) ??
          message.querySelector<HTMLButtonElement>(
            '[data-value^="place-action:offers:"]',
          );
        if (
          offer &&
          offer.dataset.value ===
            "place-action:offers:" + message.dataset.placeId
        ) {
          if (document.activeElement === offer) focusMessage();
          offer.hidden = true;
        }
      }
      if (!section.querySelector(".md-place-catalog-card")) {
        if (section.contains(document.activeElement)) focusMessage();
        section.remove();
        discard();
        return;
      }
      update();
      if (Number.isFinite(next))
        timer = setTimeout(refresh, Math.min(next - now, 2_147_483_647));
    };
    catalogCleanups.add(discard);
    refresh();
  };
  const invalidateDetailPresentation = (): void => {
    clearAdmissions();
    clearCatalogControls();
    if (activeStage !== "detail") return;
    detailPresentationEpoch += 1;
    viewportRestorer.cancel();
    if (activePlaceDetail) sectionOrigins.delete(activePlaceDetail);
    placeDetailStyles.cancel();
    exploreFlowBottomSheet?.hideContextualControls();
  };
  const ensureDetailLifecycle = (): void => {
    const surface = document.getElementById("assistant-messages");
    if (surface === detailSurface && detailLifecycle) return;
    detailLifecycle?.dispose();
    detailLifecycle = undefined;
    lifecycleTicket = undefined;
    detailSurface = surface;
    if (!surface || !document.defaultView?.MutationObserver) return;
    let closed: { location: ExploreMapLocation; epoch: number } | undefined;
    detailLifecycle = createDetailSurfaceLifecycle(
      surface,
      () => {
        closed = undefined;
        viewportRestorer.cancel();
        if (
          destroyed ||
          document.getElementById("assistant-messages") !== surface
        )
          return;
        if (activeStage !== "detail") {
          detailPresentationEpoch += 1;
          return;
        }
        invalidateDetailPresentation();
        if (activePlaceLocation)
          closed = {
            location: activePlaceLocation,
            epoch: detailPresentationEpoch,
          };
      },
      () => {
        const saved = closed;
        closed = undefined;
        if (
          !saved ||
          destroyed ||
          activeStage !== "detail" ||
          saved.location !== activePlaceLocation ||
          saved.epoch !== detailPresentationEpoch ||
          document.getElementById("assistant-messages") !== surface ||
          !isDetailSurfaceVisible()
        )
          return;
        void selectLocation(saved.location, "restore");
      },
    );
  };
  const ownsVisiblePresentation = (): boolean =>
    isDetailSurfaceVisible() &&
    (!detailLifecycle ||
      (lifecycleTicket !== undefined &&
        detailLifecycle.isCurrent(lifecycleTicket))) &&
    isDetailSurfaceVisible();
  const bindContextualSheet = (
    stage: ExploreStage,
    label: string,
    railEpoch: number,
  ): void => {
    if (stage !== "filters" && stage !== "places" && stage !== "detail") return;
    const dock = document.getElementById("unified-assistant-dock");
    if (!dock?.isConnected || contextualRail?.parentElement !== dock) {
      exploreFlowBottomSheet?.hideContextualControls();
      return;
    }
    const locale = currentLocale();
    const location = activePlaceLocation;
    const detailEpoch = detailSheetEpoch;
    const presentationEpoch = detailPresentationEpoch;
    const contextKey =
      stage === "detail"
        ? `detail:${detailEpoch}`
        : `${stage}:${interactionGeneration}:${activeMarkerMembers ? clusterSheetEpoch : 0}`;
    const isCurrent = (): boolean =>
      !destroyed &&
      activeStage === stage &&
      contextualRailEpoch === railEpoch &&
      currentLocale() === locale &&
      dock.isConnected &&
      document.getElementById("unified-assistant-dock") === dock &&
      contextualRail?.parentElement === dock &&
      (stage !== "detail" ||
        (detailSheetEpoch === detailEpoch &&
          detailPresentationEpoch === presentationEpoch &&
          activePlaceLocation === location &&
          ownsVisiblePresentation()));
    const restoreTicket =
      stage === "detail" ? viewportRestorer.peek() : undefined;
    exploreFlowBottomSheet?.showContextualControls({
      dock,
      contextKey,
      accessibleLabel: label,
      initialState: stage === "detail" ? "full" : "half",
      ...(stage === "detail"
        ? {
            categoryLabel:
              location &&
              "source" in location &&
              location.source === "canonical"
                ? (currentCategories().find(
                    ({ value }) =>
                      activePlaceDetail?.location === location &&
                      value === activePlaceDetail.publishedLocation?.category,
                  )?.label ?? "")
                : currentCategories().find(
                    (category) => category.value === location?.category,
                  )?.label ||
                  activeCategory?.label ||
                  "",
          }
        : {}),
      onDismiss: () => {
        if (!isCurrent()) return;
        if (stage === "detail") {
          void returnFromPlaceDetail();
        } else if (closeMarkerList) {
          closeMarkerList();
        } else {
          const category = activeCategory?.value;
          backToMenu();
          if (!category)
            document
              .getElementById("assistantInput")
              ?.focus({ preventScroll: true });
        }
      },
      isCurrent,
      onBound: () => {
        if (stage === "detail" && isCurrent()) viewportRestorer.apply();
      },
      onCancel: () => {
        if (restoreTicket) viewportRestorer.cancel(restoreTicket);
      },
    });
  };

  const restoreCategoryRail = (): HTMLButtonElement | null => {
    contextualRailEpoch += 1;
    exploreFlowBottomSheet?.hideContextualControls();
    if (!contextualRail || !contextualRailScroll || !categoryRailTemplate) {
      return null;
    }
    contextualRailScroll.replaceChildren(
      ...Array.from(categoryRailTemplate.childNodes, (node) =>
        node.cloneNode(true),
      ),
    );
    contextualRail.dataset.railStage = "menu";
    delete contextualRail.dataset.contextPlaceId;
    contextualRail.removeAttribute("data-context-category");
    contextualRail.removeAttribute("data-context-place");
    contextualRail.setAttribute("aria-label", "Categorias do assistente");
    if (contextualRailBack) {
      contextualRailBack.hidden = true;
      contextualRailBack.onclick = null;
      contextualRailBack.removeAttribute("data-value");
      contextualRailBack.removeAttribute("data-explore-action");
      contextualRailBack.removeAttribute("data-context-rail-option");
    }

    for (const category of currentCategories()) {
      const button = contextualRailScroll.querySelector<HTMLButtonElement>(
        `[data-assistant-category="${category.value}"]`,
      );
      const label = button?.querySelector<HTMLElement>(
        ".md-assistant-category-label",
      );
      if (label) label.textContent = category.label;
      const applied =
        activeStage === "menu" &&
        visibleLocations.length > 0 &&
        datasetCriteria.some(
          (item) => item.kind === "category" && item.value === category.value,
        );
      button?.setAttribute("aria-pressed", String(applied));
    }
    contextualRailScroll.scrollLeft = 0;
    return contextualRailScroll.querySelector<HTMLButtonElement>(
      "[data-assistant-category]",
    );
  };

  // The rail remains the sole owner of the action handlers. Move the actual
  // buttons, never clone them or establish a second action dispatcher.
  const returnPremiumDetailActions = (): void => {
    if (!contextualRailScroll) return;
    const message = document.getElementById(ASSISTANT_FLOW_MESSAGE_ID);
    const entry = message?.querySelector<HTMLButtonElement>(
      "button[data-gallery-entry]",
    );
    if (entry) contextualRailScroll.appendChild(entry);
    for (const button of Array.from(
      message?.querySelectorAll<HTMLButtonElement>(
        ".md-place-detail-title-favorite > button, .md-place-detail-secondary-actions > button",
      ) ?? [],
    )) {
      contextualRailScroll.appendChild(button);
    }
  };

  const layoutPremiumDetailActions = (): void => {
    if (!contextualRailScroll || activeStage !== "detail") return;
    const message = document.getElementById(ASSISTANT_FLOW_MESSAGE_ID);
    if (
      !message ||
      message.dataset.placeDetailVisual !== "true" ||
      !activePlaceDetail ||
      message.dataset.placeId !== activePlaceDetail.placeId ||
      contextualRail?.dataset.contextPlaceId !== activePlaceDetail.placeId
    )
      return;
    const favorite = message.querySelector<HTMLElement>(
      ".md-place-detail-title-favorite",
    );
    const secondary = message.querySelector<HTMLElement>(
      ".md-place-detail-secondary-actions",
    );
    if (!favorite || !secondary) return;
    const buttons = Array.from(
      contextualRailScroll.querySelectorAll<HTMLButtonElement>(
        '[data-context-rail-option="true"]',
      ),
    );
    // Keep the authorized CTA in the existing fixed rail. A real primary
    // action always has priority. Never create another contact handler.
    const contact = activePlaceDetail.contactAuthorization?.value;
    const hasPrimary = buttons.some(
      (button) => button.dataset.railVariant === "primary",
    );
    for (const button of buttons) {
      const value = button.dataset.value ?? "";
      // The published gallery itself is the photo action. Its original button
      // keeps the rail epoch, native keyboard activation and section return.
      if (value === "place-action:photos:" + activePlaceDetail.placeId) {
        const gallery = message.querySelector<HTMLElement>(
          '.md-place-detail-media[data-media-state="ready"]',
        );
        if (gallery && !button.disabled) {
          button.setAttribute(
            "aria-label",
            galleryCopy[activePlaceDetail.locale].gallery +
              " · " +
              activePlaceDetail.location.name,
          );
          button.dataset.galleryEntry = "true";
          gallery.appendChild(button);
        } else button.remove();
        continue;
      }
      if (!hasPrimary && !button.disabled && contact) {
        if (value === contact) {
          button.dataset.pageIcon = "contact";
          continue;
        }
        if (value.startsWith("place-action:directions:"))
          button.dataset.pageIcon = "directions";
      }
      if (
        value === "place-action:offers:" + activePlaceDetail.placeId &&
        !button.disabled
      ) {
        if (
          activePlaceDetail.pricedOffers &&
          !currentOfferCatalog(activePlaceDetail.commerce)?.offers.length
        ) {
          button.hidden = true;
          continue;
        }
        if (message.querySelector(".md-place-catalog-links") && !hasPrimary) {
          button.dataset.pageOffers = "true";
          continue;
        }
      }
      if (
        value === "place-action:share:" + activePlaceDetail.placeId &&
        !button.disabled
      ) {
        button.title = button.textContent ?? "";
        favorite.prepend(button);
      } else if (value.startsWith("place-action:save:")) {
        favorite.appendChild(button);
      } else if (
        button.dataset.railVariant !== "primary" &&
        !value.startsWith("place-action:directions:")
      ) {
        secondary.appendChild(button);
      }
    }
  };

  const renderContextualRail = <
    T extends Readonly<{
      label: string;
      value: string;
      action?: string;
      disabled?: boolean;
      location?: ExploreMapLocation;
      tourId?: string;
    }>,
  >(
    stage: ExploreStage,
    accessibleLabel: string,
    options: readonly T[],
    onSelect: (option: T) => void,
  ): HTMLButtonElement | null => {
    if (!contextualRail || !contextualRailScroll) return null;
    const railEpoch = ++contextualRailEpoch;
    const railLocale = currentLocale();
    const ownsRail = () =>
      !destroyed &&
      activeStage === stage &&
      contextualRailEpoch === railEpoch &&
      currentLocale() === railLocale;

    returnPremiumDetailActions();
    contextualRail.dataset.railStage = stage;
    if (stage === "detail" && activePlaceDetail)
      contextualRail.dataset.contextPlaceId = activePlaceDetail.placeId;
    else delete contextualRail.dataset.contextPlaceId;
    if (activeCategory?.value) {
      contextualRail.dataset.contextCategory = activeCategory.value;
    } else {
      contextualRail.removeAttribute("data-context-category");
    }
    if (activePlace) {
      contextualRail.dataset.contextPlace = activePlace;
    } else {
      contextualRail.removeAttribute("data-context-place");
    }
    contextualRail.setAttribute("aria-label", accessibleLabel);

    const railKind =
      stage === "places"
        ? "place"
        : stage === "detail"
          ? "action"
          : stage === "filters"
            ? "filter"
            : "category";

    const backOption = options.find((option) => {
      const action = option.action ?? "command";
      return action.startsWith("back-") || action === "back-menu";
    });

    if (contextualRailBack) {
      if (backOption && stage !== "menu") {
        const backAction = backOption.action ?? "back-menu";
        contextualRailBack.hidden = false;
        contextualRailBack.dataset.contextRailOption = "true";
        contextualRailBack.dataset.value = backOption.value;
        contextualRailBack.dataset.exploreAction = backAction;
        contextualRailBack.setAttribute(
          "aria-label",
          getV1ExploreLabel("back", currentLocale()),
        );
        contextualRailBack.title = getV1ExploreLabel("back", currentLocale());
        contextualRailBack.onclick = (event) => {
          event.stopImmediatePropagation();
          if (
            ownsRail() &&
            contextualRailBack.isConnected &&
            !contextualRailBack.hidden &&
            !contextualRailBack.disabled &&
            backOption.disabled !== true
          )
            onSelect(backOption);
        };
      } else {
        contextualRailBack.hidden = true;
        contextualRailBack.onclick = null;
        contextualRailBack.removeAttribute("data-value");
        contextualRailBack.removeAttribute("data-explore-action");
        contextualRailBack.removeAttribute("data-context-rail-option");
      }
    }

    const buttons: HTMLButtonElement[] = [];
    for (const option of options) {
      const action = option.action ?? "command";
      if (action.startsWith("back-") || action === "back-menu") continue;

      const button = document.createElement("button");
      const railVariant = action === "primary" ? "primary" : "secondary";
      button.type = "button";
      button.className = `md-assistant-category-chip md-assistant-context-chip assistant-option-btn md-context-rail-button md-context-rail-button--${railKind}`;
      button.dataset.contextRailOption = "true";
      button.dataset.railKind = railKind;
      button.dataset.railVariant = railVariant;
      button.dataset.value = option.value;
      button.dataset.exploreAction = action;
      if (stage === "detail" && option.value.startsWith("place-action:save:")) {
        button.setAttribute(
          "aria-pressed",
          String(option.value.endsWith(":remove")),
        );
        button.setAttribute("aria-label", option.label);
      }
      if (option.location) {
        button.dataset.locationName = option.location.name;
        button.dataset.locationCategory = option.location.category;
        button.dataset.locationSource =
          "source" in option.location ? option.location.source : "catalog";
        if ("placeId" in option.location && option.location.placeId)
          button.dataset.canonicalPlaceId = option.location.placeId;
      }
      if (option.tourId) button.dataset.tourId = option.tourId;
      button.disabled = option.disabled === true;
      button.setAttribute("aria-disabled", String(button.disabled));

      const label = document.createElement("span");
      label.className =
        "md-assistant-category-label md-assistant-context-label";
      label.textContent = option.label;
      if (
        stage === "detail" &&
        !button.disabled &&
        activePlaceDetail?.contactAuthorization?.value === option.value
      ) {
        label.textContent = "WhatsApp";
        button.setAttribute("aria-label", "WhatsApp · " + option.label);
        button.title = option.label;
      }
      button.appendChild(label);
      button.addEventListener("click", (event) => {
        event.stopImmediatePropagation();
        if (ownsRail() && button.isConnected && !button.disabled) {
          if (button.dataset.galleryEntry || button.dataset.pageOffers)
            button.focus({ preventScroll: true });
          onSelect(option);
        }
      });
      buttons.push(button);
    }

    contextualRailScroll.replaceChildren(...buttons);
    contextualRailScroll.scrollLeft = 0;
    if (
      contextualRailBack &&
      !contextualRailBack.hidden &&
      contextualRail.lastElementChild !== contextualRailBack
    ) {
      contextualRail.append(contextualRailBack);
    }
    layoutPremiumDetailActions();
    bindContextualSheet(stage, accessibleLabel, railEpoch);
    return buttons[0] ?? null;
  };

  let exploreRuntimeStatusDescriptor:
    ExploreRuntimeStatusDescriptor | undefined;

  const renderExploreRuntimeStatus = (): void => {
    const descriptor = exploreRuntimeStatusDescriptor;
    const statusElement = document.getElementById("runtime-status");
    if (!descriptor || !statusElement) return;

    const copy = getV1ExploreUiCopy(currentLocale());
    statusElement.dataset.statusOwner = "explore";
    statusElement.replaceChildren(
      document.createTextNode(
        descriptor.kind === "selected"
          ? copy.selected(descriptor.place)
          : copy.mapCategoryError(
              describeExploreError(descriptor.error, currentLocale()),
            ),
      ),
    );
  };

  const setExploreRuntimeStatus = (
    descriptor: ExploreRuntimeStatusDescriptor,
  ): void => {
    exploreRuntimeStatusDescriptor = Object.freeze(descriptor);
    renderExploreRuntimeStatus();
  };

  const clearExploreRuntimeStatus = (): void => {
    exploreRuntimeStatusDescriptor = undefined;
    const statusElement = document.getElementById("runtime-status");
    if (statusElement?.dataset.statusOwner !== "explore") return;
    delete statusElement.dataset.statusOwner;
    document.dispatchEvent(new CustomEvent("morro:runtime-status-refresh"));
  };

  const stateSnapshot = (): ExploreLocationsStateSnapshot => {
    const tourState = immersiveTourController?.getState();
    const tour =
      activeStage === "tour" &&
      tourState &&
      tourState.stage !== "idle" &&
      tourState.tourId
        ? Object.freeze({
            tourId: tourState.tourId,
            stage: tourState.stage,
            currentStopIndex: tourState.currentStopIndex,
            totalStops: tourState.totalStops,
          })
        : null;

    return Object.freeze({
      category:
        activeCategory?.value ??
        (activeStage === "detail"
          ? (activePlaceLocation?.category ?? null)
          : null),
      place: activeStage === "detail" ? (activePlace ?? null) : null,
      ...(activeStage === "detail" &&
      activePlaceDetail &&
      activePlaceDetail.location === activePlaceLocation &&
      activePlaceDetail.locale === currentLocale() &&
      activePlaceDetail.publishedLocation?.placeId ===
        activePlaceDetail.placeId &&
      activePlaceDetail.publishedLocation.name.trim()
        ? { publishedPlaceName: activePlaceDetail.publishedLocation.name }
        : {}),
      placeId:
        activeStage === "detail" &&
        activePlaceLocation &&
        "source" in activePlaceLocation &&
        activePlaceLocation.source === "canonical" &&
        "placeId" in activePlaceLocation
          ? activePlaceLocation.placeId
          : null,
      destinationId:
        activeStage === "detail" &&
        activePlaceLocation &&
        "source" in activePlaceLocation &&
        activePlaceLocation.source === "canonical"
          ? (scope?.destinationId ?? null)
          : null,
      source:
        activeStage === "detail" && activePlaceLocation
          ? "source" in activePlaceLocation
            ? activePlaceLocation.source
            : "legacy"
          : null,
      stage: activeStage,
      locationCount: activeMarkerMembers?.length ?? visibleLocations.length,
      markerCount: Number(
        document.getElementById("map")?.dataset.mapMarkerCount ?? "0",
      ),
      sheetState:
        activeStage === "filters" ||
        activeStage === "places" ||
        activeStage === "detail"
          ? (exploreFlowBottomSheet?.getContextualState()?.state ?? null)
          : null,
      tour,
    });
  };

  const emitStateChange = (): void => {
    discardStaleEstimate();
    syncLocationCounts();
    document.dispatchEvent(
      new CustomEvent("morro:explore-state-changed", {
        detail: stateSnapshot(),
      }),
    );
  };

  const updateMapState = (
    count: number,
    category?: string,
    state: "loading" | "ready" | "error" = "ready",
  ): void => {
    const mapElement = document.getElementById("map");
    if (state === "ready") publishDatasetGeometry();
    else clearDatasetGeometry();
    mapElement?.setAttribute("data-map-marker-count", String(count));
    mapElement?.removeAttribute("data-active-tour");
    mapElement?.setAttribute("data-tour-state", "idle");
    mapElement?.setAttribute("data-explore-state", state);
    const semanticCategory =
      retainedMenuContext && activeStage === "menu" ? undefined : category;
    if (semanticCategory) {
      mapElement?.setAttribute("data-explore-category", semanticCategory);
    } else {
      mapElement?.removeAttribute("data-explore-category");
    }
    mapElement?.setAttribute("data-explore-stage", activeStage);
    if (activeStage === "detail" && activePlace) {
      mapElement?.setAttribute("data-explore-place", activePlace);
    } else {
      mapElement?.removeAttribute("data-explore-place");
    }
    if (state === "ready")
      mapElement?.setAttribute(
        "data-explore-criteria",
        JSON.stringify(datasetCriteria),
      );
  };

  const renderLocationsOnMap = async (
    locations: readonly ExploreMapLocation[],
    category?: string,
    openSelectedPopup = false,
    cameraOnly = false,
    criteria: readonly AppliedExploreCriterion[] = cameraOnly
      ? datasetCriteria
      : category === undefined || ["places", "search"].includes(category)
        ? Object.freeze([])
        : Object.freeze([{ kind: "category" as const, value: category }]),
    returnMarker?: typeof markerReturn,
    initialLeaflet = false,
  ): Promise<void> => {
    // Detail selection owns its conversational publication. Map rendering and
    // provider recovery must not issue a competing selection turn.
    const publishContext = activeStage !== "detail";
    const focusedMarker =
      document.activeElement instanceof HTMLElement &&
      document.activeElement.matches(".morro-explore-marker")
        ? document.activeElement.dataset.markerId
        : undefined;
    if (
      destroyed ||
      (cameraOnly &&
        (externalTourOwnsMap ||
          ["navigation", "tour"].includes(document.body?.dataset.mdMode ?? "")))
    )
      return;
    const generation = interactionGeneration;
    const categoryAtStart = activeCategory?.value;
    if (!cameraOnly) installDataset(locations, category, criteria);
    const requestedDataset = datasetGeneration;
    const cameraGeneration = placeCamera.generation();
    const cameraMap = nativeMap ?? currentMap();

    const setSheetStatus = (
      status: "loading" | "ready" | "empty" | "error",
      text?: string,
      retry?: () => void,
    ): void => {
      if (activeStage === "filters" || activeStage === "places") {
        exploreFlowBottomSheet?.setStatus(status, text, retry);
      }
    };

    const retryDatasetRender = (): void => {
      void renderLocationsOnMap(
        locations,
        category,
        openSelectedPopup,
        cameraOnly,
        criteria,
      );
    };

    // A direct place selection can come from outside the active filter. Keep
    // the original dataset untouched while showing the selected place as an
    // additional marker; identity uses canonical IDs, never a name match.
    const selected = activeStage === "detail" ? activePlaceLocation : undefined;
    const selectedInDataset =
      selected &&
      locations.some(
        (member) =>
          member === selected ||
          ("source" in member &&
            member.source === "canonical" &&
            "source" in selected &&
            selected.source === "canonical" &&
            "placeId" in member &&
            "placeId" in selected &&
            !!member.placeId &&
            member.placeId === selected.placeId),
      );
    const renderedLocations =
      selected && !selectedInDataset ? [...locations, selected] : locations;
    const renderedMarkers = groupedMarkers(
      renderedLocations,
      markerRegistry,
      `dataset:${datasetGeneration}`,
      openSelectedPopup,
    );
    document
      .getElementById("map")
      ?.setAttribute("data-map-member-count", String(locations.length));

    setSheetStatus("loading");
    if (!geospatialEngine?.initialized) {
      updateMapState(renderedMarkers.length, category, "error");
      setExploreRuntimeStatus({
        kind: "map-error",
        error: new Error(getV1ExploreUiCopy(currentLocale()).mapUnknown),
      });
      showMapFailure(retryDatasetRender);
      if (publishContext) emitStateChange();
      return;
    }

    if (!cameraOnly)
      updateMapState(renderedMarkers.length, category, "loading");
    let requestedRender = renderGeneration;
    try {
      const replacing = replaceMarkersSerial(renderedMarkers);
      requestedRender = renderGeneration;
      await replacing;
      if (
        externalTourOwnsMap ||
        ["navigation", "tour"].includes(document.body?.dataset.mdMode ?? "") ||
        generation !== interactionGeneration ||
        cameraGeneration !== placeCamera.generation() ||
        cameraMap !== (nativeMap ?? currentMap()) ||
        requestedDataset !== datasetGeneration ||
        requestedRender !== renderGeneration ||
        destroyed ||
        (categoryAtStart !== undefined &&
          activeCategory?.value !== categoryAtStart)
      ) {
        return;
      }
      updateMapState(renderedMarkers.length, category, "ready");
      if (
        returnMarker &&
        (activeStage === "menu" || activeStage === "places") &&
        document.activeElement === document.body &&
        document.documentElement.dataset.destinationId ===
          returnMarker.destination
      ) {
        const same = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            ".morro-explore-marker[data-canonical-place-id]",
          ),
        ).find(
          (button) =>
            button.dataset.canonicalPlaceId === returnMarker.placeId &&
            !button.hidden &&
            !button.disabled &&
            button.getAttribute("aria-hidden") !== "true",
        );
        const target = same ?? document.getElementById("map");
        if (target && !same && !target.hasAttribute("tabindex"))
          target.setAttribute("tabindex", "-1");
        target?.focus({ preventScroll: true });
      } else if (focusedMarker) {
        const same = Array.from(
          document.querySelectorAll<HTMLElement>(".morro-explore-marker"),
        ).find((element) => element.dataset.markerId === focusedMarker);
        const target = same ?? document.getElementById("map");
        if (target && !same) target.setAttribute("tabindex", "-1");
        target?.focus({ preventScroll: true });
      }
      if (activeStage === "detail" && activePlaceLocation) {
        const selected = activePlaceLocation;
        const selectedIds = new Set(
          [...markerRegistry.entries()]
            .filter(([, members]) =>
              members.some(
                (member) =>
                  member === selected ||
                  ("placeId" in member &&
                    "placeId" in selected &&
                    !!member.placeId &&
                    member.placeId === selected.placeId),
              ),
            )
            .map(([id]) => id),
        );
        for (const element of Array.from(
          document.querySelectorAll<HTMLElement>(
            '.morro-explore-marker[data-morro-explore-marker="true"]',
          ),
        )) {
          if (
            element.dataset.markerId &&
            selectedIds.has(element.dataset.markerId)
          ) {
            element.setAttribute("data-selected", "true");
            element.setAttribute("aria-current", "location");
          } else {
            element.removeAttribute("data-selected");
            element.removeAttribute("aria-current");
          }
        }
      }
      if (!cameraOnly) {
        if (
          !initialLeaflet ||
          document.body?.dataset.mdCameraRestored !== "true"
        )
          frameLocationsOnMap(document, locations, geospatialEngine);
      } else if (
        selected &&
        !isExploreLocationVisible(document, selected, nativeMap ?? currentMap())
      )
        frameLocationsOnMap(document, [selected], geospatialEngine, true);
      if (
        !publishContext &&
        exploreRuntimeStatusDescriptor?.kind === "map-error" &&
        activeStage === "detail" &&
        activePlace
      ) {
        setExploreRuntimeStatus({ kind: "selected", place: activePlace });
      }
      setSheetStatus(locations.length === 0 ? "empty" : "ready");
      if (!cameraOnly && publishContext) emitStateChange();
    } catch (error) {
      if (
        externalTourOwnsMap ||
        ["navigation", "tour"].includes(document.body?.dataset.mdMode ?? "") ||
        generation !== interactionGeneration ||
        cameraGeneration !== placeCamera.generation() ||
        cameraMap !== (nativeMap ?? currentMap()) ||
        requestedDataset !== datasetGeneration ||
        requestedRender !== renderGeneration ||
        destroyed
      )
        return;
      updateMapState(0, category, "error");
      try {
        await replaceMarkersSerial([]);
      } catch {
        // Preserve the first provider failure for diagnostics.
      }
      showMapFailure(retryDatasetRender);
      if (publishContext) emitStateChange();
      setExploreRuntimeStatus({ kind: "map-error", error });
    }
  };

  const loadHybridGlobalMarkers = async (
    initialLeaflet = false,
  ): Promise<void> => {
    if (
      !geospatialEngine?.initialized ||
      !canonicalPlaceRuntimeAvailable() ||
      activeStage !== "menu" ||
      visibleLocations.length > 0
    )
      return;
    const generation = interactionGeneration;
    await loadPublishedLocations();
    if (
      destroyed ||
      generation !== interactionGeneration ||
      activeStage !== "menu" ||
      visibleLocations.length > 0
    )
      return;
    const locations = runtimeLocations();
    // An empty governed menu has no active filter to hide its editorial markers.
    await renderLocationsOnMap(
      locations,
      context() && locations.length === 0 ? undefined : "places",
      false,
      false,
      undefined,
      undefined,
      initialLeaflet,
    );
  };

  const hideMainMenu = (): void => {
    if (!mainMenuContainer) return;
    mainMenuContainer.classList.add("hidden");
    mainMenuContainer.setAttribute("aria-hidden", "true");
  };

  const showMainMenu = (): void => {
    if (!mainMenuContainer) return;
    mainMenuContainer.classList.remove("hidden");
    mainMenuContainer.setAttribute("aria-hidden", "false");
  };

  // Reuse the same published fields for the overview and the opened section.
  const createCatalogCard = (card: PublicCatalogCard, section: boolean) => {
    const item = document.createElement(section ? "span" : "div");
    item.className = "md-card md-place-catalog-card";
    item.dataset.catalogItemId = card.id;
    item.dataset.catalogProductId = card.productId;
    Object.assign(item.style, {
      display: "grid",
      minWidth: "0",
      gridTemplateColumns: "minmax(0, 1fr)",
      gap: "var(--md-space-2)",
      padding: "var(--md-space-4)",
      whiteSpace: "normal",
      color: "var(--md-color-text-secondary)",
      fontSize: "var(--md-font-size-sm)",
    });
    // Preserve the canonical text separators without painting punctuation
    // between the rows. Text from the catalog is never interpreted as HTML.
    if (section) item.appendChild(document.createTextNode("\n"));
    let first = true;
    for (const [field, text] of [
      ["name", card.name],
      ["price", card.priceLabel],
      ["schedule", card.scheduleLabel],
      ["description", card.description],
    ] as const) {
      if (!text) continue;
      if (!first) {
        const separator = document.createElement("span");
        separator.hidden = true;
        separator.textContent = " — ";
        item.appendChild(separator);
      }
      first = false;
      const part = document.createElement("span");
      part.className = "md-place-catalog-" + field;
      part.textContent = text;
      if (field === "name" || field === "price") {
        part.style.color = "var(--md-color-text-primary)";
        part.style.fontWeight = "var(--md-font-weight-bold)";
        part.style.fontSize =
          field === "price"
            ? "var(--md-font-size-xl)"
            : "var(--md-font-size-lg)";
      }
      if (field === "price") {
        if (!section) part.style.fontSize = "var(--md-font-size-sm)";
        const line = document.createElement("span");
        Object.assign(line.style, {
          display: "flex",
          flexWrap: "wrap",
          alignItems: "baseline",
          gap: "var(--md-space-1) var(--md-space-2)",
        });
        const caption = document.createElement("span");
        caption.className = "md-place-catalog-price-caption";
        caption.textContent = {
          pt: "Preço de catálogo",
          en: "Catalog price",
          es: "Precio de catálogo",
          he: "מחיר קטלוגי",
        }[currentLocale()];
        line.appendChild(part);
        line.appendChild(document.createTextNode(" "));
        line.appendChild(caption);
        item.appendChild(line);
      } else item.appendChild(part);
    }
    return item;
  };

  // Only an explicit offer detail or list gets a calculator. Its state lives in
  // this card, never in the conversation, saved places or a checkout.
  const appendCatalogEstimate = (
    item: HTMLElement,
    card: PublicCatalogCard,
  ) => {
    const selection = currentOfferSelection();
    if (
      !selection ||
      selection.row.category === "tours" ||
      !card.priceLabel ||
      typeof card.id !== "string" ||
      !card.id.trim() ||
      typeof card.productId !== "string" ||
      !card.productId.trim()
    )
      return;
    const { detail, row } = selection;
    const offers = detail.commerce?.offers.filter((o) => o.id === card.id);
    const offer = offers?.[0];
    const price = offer?.price;
    if (
      offers?.length !== 1 ||
      !offer ||
      offer.productId !== card.productId ||
      detail.commerce?.products?.filter((p) => p.id === card.productId)
        .length !== 1 ||
      !price ||
      !Number.isSafeInteger(price.minorUnits) ||
      price.minorUnits < 0 ||
      !/^[A-Z]{3}$/u.test(price.currency)
    )
      return;

    const expiry =
      offer.salesEndsAt === null ? Infinity : Date.parse(offer.salesEndsAt);
    const current = () =>
      currentOfferSelection()?.detail === detail && expiry > Date.now();
    if (!current()) return;
    const [tag, caption, disclosureText] = (
      {
        pt: [
          "pt-BR",
          "Simulação local · Quantidade",
          "Preço de catálogo. Sem reserva, pagamento ou ingresso. Disponibilidade não garantida.",
        ],
        en: [
          "en-US",
          "Local estimate · Quantity",
          "Catalog price. No booking, payment or ticket. Availability is not guaranteed.",
        ],
        es: [
          "es-ES",
          "Simulación local · Cantidad",
          "Precio de catálogo. Sin reserva, pago ni entrada. La disponibilidad no está garantizada.",
        ],
        he: [
          "he-IL",
          "הדמיה מקומית · כמות",
          "מחיר קטלוגי. אין הזמנה, תשלום או הנפקת כרטיס. הזמינות אינה מובטחת.",
        ],
      } as const
    )[detail.locale];
    const estimate = document.createElement("span");
    estimate.className = "md-place-catalog-estimate";
    Object.assign(estimate.style, {
      display: "grid",
      gridTemplateColumns: "minmax(0, 1fr)",
      gap: "var(--md-space-3)",
      paddingBlockStart: "var(--md-space-3)",
      borderBlockStart: "1px solid var(--md-color-border)",
      lineHeight: "var(--md-line-height-body)",
    });
    const label = document.createElement("label");
    Object.assign(label.style, {
      display: "grid",
      gridTemplateColumns: "minmax(0, 1fr) min(40%, 6rem)",
      alignItems: "center",
      gap: "var(--md-space-3)",
      color: "var(--md-color-text-primary)",
      fontWeight: "var(--md-font-weight-medium)",
    });
    label.textContent = caption + " ";
    const quantity = document.createElement("input");
    quantity.className = "md-input";
    quantity.type = "number";
    quantity.style.fontSize = "var(--md-font-size-body)";
    quantity.style.minHeight = "max(var(--md-touch-target-min), 3.125rem)";
    quantity.style.scrollMarginBlock = "var(--md-space-2)";
    quantity.min = "1";
    quantity.step = "1";
    quantity.autocomplete = "off";
    label.appendChild(quantity);
    estimate.appendChild(label);
    const total = document.createElement("output");
    Object.assign(total.style, {
      color: "var(--md-color-text-primary)",
      fontSize: "var(--md-font-size-body)",
      fontWeight: "var(--md-font-weight-bold)",
      fontVariantNumeric: "tabular-nums",
      overflowWrap: "anywhere",
    });
    total.hidden = true;
    estimate.appendChild(total);
    const disclosure = document.createElement("span");
    const notice = detail.shop
      ? {
          pt: "Estimativa local. A loja confirma o preço e a disponibilidade.",
          en: "Local estimate. The shop confirms pricing and availability.",
          es: "Estimación local. La tienda confirma el precio y la disponibilidad.",
          he: "אומדן מקומי. המחיר והזמינות כפופים לאישור החנות.",
        }[detail.locale]
      : disclosureText;
    disclosure.textContent = notice;
    estimate.appendChild(disclosure);
    item.appendChild(estimate);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let review: AbortController | undefined;
    const clearReview = () => {
      if (review && lastEstimate?.controller === review)
        lastEstimate = undefined;
      review?.abort();
      review = undefined;
    };
    const discard = () => {
      clearReview();
      if (timer !== undefined) clearTimeout(timer);
      catalogCleanups.delete(discard);
      quantity.value = "";
      total.hidden = true;
      total.textContent = "";
      estimate.remove();
    };
    catalogCleanups.add(discard);
    const expire = () => {
      if (!current()) {
        const focused = document.activeElement === quantity;
        discard();
        if (expiry <= Date.now()) item.remove();
        if (focused)
          document
            .getElementById(ASSISTANT_FLOW_MESSAGE_ID)
            ?.querySelector<HTMLButtonElement>(".md-place-section-return")
            ?.focus();
        return;
      }
      timer = setTimeout(expire, Math.min(expiry - Date.now(), 2_147_483_647));
    };
    if (Number.isFinite(expiry)) expire();
    quantity.addEventListener("input", () => {
      clearReview();
      total.hidden = true;
      total.textContent = "";
      // The shell scrolls to the newest message on output mutations. Keep
      // the active field in view on short screens and at large text sizes.
      queueMicrotask(() => {
        if (document.activeElement === quantity)
          quantity.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
      if (
        !current() ||
        item.dataset.catalogItemId !== offer.id ||
        item.dataset.catalogProductId !== offer.productId ||
        !document.getElementById(ASSISTANT_FLOW_MESSAGE_ID)?.contains(estimate)
      )
        return discard();
      const count = Number(quantity.value);
      const amount = count * price.minorUnits;
      if (
        !/^[1-9]\d*$/u.test(quantity.value) ||
        !Number.isSafeInteger(count) ||
        // Above this bound, division by 100 can lose a cent even for safe integers.
        amount >= 2 ** 52
      )
        return;
      const calculation =
        " × " +
        card.priceLabel +
        " = " +
        new Intl.NumberFormat(tag, {
          style: "currency",
          currency: price.currency,
        }).format(amount / 100);
      total.textContent = (detail.shop ? String(count) : "") + calculation;
      total.hidden = false;
      lastEstimate?.controller.abort();
      review = new AbortController();
      lastEstimate = {
        controller: review,
        current: () =>
          current() &&
          quantity.value === String(count) &&
          item.dataset.catalogItemId === offer.id &&
          item.dataset.catalogProductId === offer.productId &&
          !!document
            .getElementById(ASSISTANT_FLOW_MESSAGE_ID)
            ?.contains(estimate),
        text: [
          row.name,
          card.name,
          caption + " " + count + calculation,
          notice,
        ].join("\n"),
      };
    });
    return quantity;
  };

  // Store media belongs to the place. A product has text and, independently,
  // an offer may have a scoped price. Never give a product a gallery image.
  const bindShopCard = (
    message: HTMLElement,
    area: HTMLElement,
    item: HTMLElement,
    card: PublicCatalogCard,
    offer: boolean,
    overview: boolean,
  ) => {
    const detail = activePlaceDetail;
    const row = detail?.publishedLocation;
    if (!row || !detail?.shop?.()) return;
    if (offer) overviewOfferEnds.set(item, catalogDeadline(card));
    const { locale } = detail;
    const [
      open,
      backLabel,
      question,
      topics,
      ask,
      edit,
      copy,
      copied,
      help,
      expired,
      interest,
      units,
    ] = (
      {
        pt: [
          "Ver produto",
          "Voltar",
          "O que você quer consultar?",
          ["Preço e disponibilidade", "Medidas", "Retirada ou entrega"],
          "Consultar vendedor",
          "Editar consulta",
          "Copiar mensagem",
          "Mensagem copiada",
          "Rascunho local. Copie o texto para o WhatsApp. A loja confirma as condições.",
          "Esta opção não está mais disponível. Volte à vitrine.",
          "Olá! Tenho interesse em",
          "Quantidade desejada",
        ],
        en: [
          "View product",
          "Back",
          "What would you like to ask?",
          ["Price and availability", "Measurements", "Pickup or delivery"],
          "Ask the seller",
          "Edit inquiry",
          "Copy message",
          "Message copied",
          "Local draft. Copy into WhatsApp. The shop confirms the terms.",
          "This option has expired. Return to the store.",
          "Hello! I’m interested in",
          "Desired quantity",
        ],
        es: [
          "Ver producto",
          "Volver",
          "¿Qué quieres consultar?",
          ["Precio y disponibilidad", "Medidas", "Recogida o entrega"],
          "Consultar al vendedor",
          "Editar consulta",
          "Copiar mensaje",
          "Mensaje copiado",
          "Borrador local. Copia el texto en WhatsApp. La tienda confirma las condiciones.",
          "Esta opción ya no está disponible. Vuelve a la tienda.",
          "¡Hola! Me interesa",
          "Cantidad deseada",
        ],
        he: [
          "לצפייה במוצר",
          "חזרה",
          "מה תרצו לברר?",
          ["מחיר וזמינות", "מידות", "איסוף או משלוח"],
          "פנייה למוכר",
          "עריכת הפנייה",
          "העתקת הודעה",
          "ההודעה הועתקה",
          "טיוטה בלבד. יש להעתיק לוואטסאפ. החנות תאשר את התנאים.",
          "הצעה זו אינה זמינה עוד. יש לחזור לחנות.",
          "שלום! אשמח לברר לגבי",
          "כמות רצויה",
        ],
      } as const
    )[locale];
    const current = () =>
      !destroyed &&
      activeStage === "detail" &&
      detail === activePlaceDetail &&
      detail.location === activePlaceLocation &&
      detail.locale === currentLocale() &&
      detail.shop?.() &&
      ownsVisiblePresentation() &&
      area.contains(message) &&
      message.isConnected &&
      message.dataset.placeId === detail.placeId;
    const eligible = () =>
      current() &&
      item.dataset.catalogItemId === card.id &&
      item.dataset.catalogProductId === card.productId &&
      (offer
        ? currentOfferSelection()?.detail === detail &&
          currentOfferCatalog(detail.commerce)?.offers.some(
            (o) => o.id === card.id && o.productId === card.productId,
          )
        : activePlaceActionValues.includes(
            "place-action:products:" + detail.placeId,
          ) && detail.commerce?.products?.some((p) => p.id === card.id));
    const node = <T extends keyof HTMLElementTagNameMap>(
      parent: HTMLElement,
      tag: T,
      text: string,
      key?: string,
    ) => {
      const e = document.createElement(tag);
      e.textContent = text;
      if (key) e.dataset.shop = key;
      parent.appendChild(e);
      return e;
    };
    const ink = "#402619",
      copper = "#914226";
    const button = (
      parent: HTMLElement,
      key: string,
      label: string,
      primary = false,
    ) => {
      const b = node(parent, "button", label, key);
      b.type = "button";
      Object.assign(b.style, {
        minWidth: "44px",
        minHeight: "44px",
        padding: "0.625rem 0.875rem",
        borderRadius: "14px",
        fontSize: "0.9375rem",
        fontWeight: "600",
        lineHeight: "1.25",
        whiteSpace: "normal",
        color: primary ? "white" : ink,
        background: primary ? ink : "white",
        border: "1px solid " + (primary ? ink : "#dac9b9"),
      });
      return b;
    };
    Object.assign(item.style, {
      position: "relative",
      background: "linear-gradient(135deg,#fffaf2,#f9eee1)",
      color: ink,
      border: "1px solid #eddfce",
      overflowWrap: "anywhere",
    });
    if (overview) {
      Object.assign(item.style, {
        flexBasis: "47%",
        minHeight: "104px",
        alignContent: "start",
      });
      const title = item.querySelector<HTMLElement>(".md-place-catalog-name");
      if (title)
        Object.assign(title.style, {
          fontFamily: "Georgia,serif",
          fontWeight: "600",
          color: ink,
        });
    }
    const trigger = button(item, "open", "");
    trigger.setAttribute(
      "aria-label",
      [open, card.name, card.priceLabel].filter(Boolean).join(" · "),
    );
    Object.assign(trigger.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      background: "transparent",
      border: "0",
      borderRadius: "inherit",
      cursor: "pointer",
      outlineOffset: "-3px",
    });
    const arrow = node(item, "span", locale === "he" ? "←" : "→");
    arrow.setAttribute("aria-hidden", "true");
    Object.assign(arrow.style, {
      color: copper,
      ...(overview
        ? { position: "absolute", insetInlineEnd: "0.875rem", top: "0.875rem" }
        : { order: "2" }),
      fontSize: "1.125rem",
      justifySelf: "end",
      lineHeight: "1",
      pointerEvents: "none",
    });
    trigger.addEventListener("click", () => {
      if (!message.contains(trigger) || !eligible()) return;
      const turn = message.dataset.conversationTurnId;
      const generation = interactionGeneration;
      const origin = Array.from(message.childNodes),
        top = area.scrollTop;
      const track = message.querySelector<HTMLElement>(
          ".md-place-catalog-track",
        ),
        left = track?.scrollLeft;
      const panel = document.createElement("section");
      const grid = {
        display: "grid",
        gridTemplateColumns: "minmax(0,1fr)",
        gap: "0.75rem",
        whiteSpace: "normal",
        textAlign: "start",
        color: ink,
        overflowWrap: "anywhere",
        lineHeight: "1.45",
      };
      Object.assign(panel.style, grid);
      const identity = node(panel, "div", "");
      Object.assign(identity.style, {
        ...grid,
        background: "#faf1e5",
        borderRadius: "18px",
        padding: "1rem",
        gap: "0.375rem",
      });
      const store = node(identity, "strong", row.name);
      Object.assign(store.style, {
        color: copper,
        fontSize: "0.8125rem",
        letterSpacing: "0.04em",
      });
      const title = node(identity, "h3", card.name, "title");
      title.tabIndex = -1;
      title.dir = "auto";
      Object.assign(title.style, {
        fontFamily: "Georgia,serif",
        fontWeight: "500",
        fontSize: "1.625rem",
        lineHeight: "1.16",
        margin: "0",
      });
      if (card.description)
        node(identity, "span", card.description).dir = "auto";
      if (card.priceLabel)
        node(
          identity,
          "strong",
          card.priceLabel +
            " · " +
            {
              pt: "Preço de catálogo",
              en: "Catalog price",
              es: "Precio de catálogo",
              he: "מחיר קטלוגי",
            }[locale],
        );
      const form = node(panel, "div", "");
      Object.assign(form.style, grid);
      const back = document.createElement("button");
      back.type = "button";
      back.textContent = backLabel;
      back.dataset.shop = "return";
      back.className = "md-button md-button--secondary md-place-section-return";
      const same = () =>
        current() &&
        generation === interactionGeneration &&
        message.dataset.conversationTurnId === turn;
      let disposed = false;
      const attached = () =>
        same() && message.contains(back) && message.contains(panel);
      const live = () => !disposed && attached();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const discard = () => {
        disposed = true;
        if (timer !== undefined) clearTimeout(timer);
        catalogCleanups.delete(discard);
        if (message.contains(panel)) {
          panel.replaceChildren();
          const status = node(panel, "p", expired);
          status.setAttribute("role", "status");
        }
      };
      back.addEventListener("click", () => {
        if (!attached()) return;
        message.replaceChildren(...origin);
        if (!overview)
          for (const row of Array.from(
            message.querySelectorAll(".md-place-catalog-card"),
          )) {
            if ((overviewOfferEnds.get(row) ?? Infinity) <= Date.now())
              row.remove();
          }
        clearCatalogControls();
        if (overview) {
          message.dataset.placeDetailVisual = "true";
          observeCatalogTrack(message);
        }
        queueMicrotask(() => {
          if (!same() || !origin[0] || !message.contains(origin[0])) return;
          if (message.contains(trigger) && eligible())
            trigger.focus({ preventScroll: true });
          else {
            message.tabIndex = -1;
            message.focus({ preventScroll: true });
          }
          if (track && left !== undefined) track.scrollLeft = left;
          area.scrollTo({ top, behavior: "instant" });
        });
      });
      clearCatalogControls();
      catalogCleanups.add(discard);
      delete message.dataset.placeDetailVisual;
      message.replaceChildren(panel, back);
      const deadline = offer ? catalogDeadline(card) : Infinity;
      const check = () => {
        if (!live()) return false;
        if (eligible()) return true;
        clearCatalogControls();
        back.focus({ preventScroll: true });
        return false;
      };
      const expire = () => {
        if (check() && Number.isFinite(deadline))
          timer = setTimeout(
            expire,
            Math.min(Math.max(1, deadline - Date.now()), 2147483647),
          );
      };
      expire();
      form.dataset.catalogItemId = card.id;
      form.dataset.catalogProductId = card.productId;
      const quantity =
        offer && card.priceLabel
          ? appendCatalogEstimate(form, card)
          : undefined;
      const auth = detail.contactAuthorization;
      const seller = () =>
        !!auth && activePlaceActionValues.includes(auth.value);
      if (auth && seller()) {
        node(form, "strong", question);
        const group = node(form, "div", "");
        Object.assign(group.style, {
          display: "flex",
          flexWrap: "wrap",
          gap: "0.375rem",
        });
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", question);
        let topic = 0;
        const chips = topics.map((label, i) => {
          const chip = button(group, "topic", label);
          Object.assign(chip.style, {
            borderRadius: "99px",
            fontWeight: "500",
            fontSize: "0.875rem",
            padding: "0.5rem 0.75rem",
          });
          chip.addEventListener("click", () => {
            if (!check()) return;
            topic = i;
            paint();
          });
          return chip;
        });
        const paint = () =>
          chips.forEach((chip, i) => {
            chip.setAttribute("aria-pressed", String(i === topic));
            chip.style.background = i === topic ? copper : "white";
            chip.style.color = i === topic ? "white" : ink;
          });
        paint();
        const query = button(form, "ask", ask, true);
        const error = node(form, "small", "");
        error.setAttribute("role", "status");
        query.addEventListener("click", () => {
          if (!check() || !seller() || form.hidden) return;
          const count = quantity?.value;
          const estimate = count ? readLocalEstimate() : undefined;
          if (count && !estimate) {
            error.textContent = {
              pt: "Informe uma quantidade inteira positiva.",
              en: "Enter a positive whole quantity.",
              es: "Indica un entero positivo.",
              he: "יש להזין מספר שלם חיובי.",
            }[locale];
            quantity?.focus();
            return;
          }
          error.textContent = "";
          const text = [
            interest + " " + card.name + " · " + row.name,
            count ? units + " · " + count : "",
            {
              pt: "Pode informar sobre ",
              en: "Could you tell me about ",
              es: "¿Puede informarme sobre ",
              he: "אפשר לקבל מידע על ",
            }[locale] +
              topics[topic]!.toLocaleLowerCase(locale) +
              "?",
          ]
            .filter(Boolean)
            .join("\n");
          const review = node(panel, "div", "");
          Object.assign(review.style, grid);
          const draft = node(review, "p", text, "draft");
          draft.dir = "auto";
          draft.tabIndex = -1;
          Object.assign(draft.style, {
            whiteSpace: "pre-line",
            userSelect: "text",
            margin: "0",
          });
          node(review, "small", help);
          const valid = () =>
            check() &&
            seller() &&
            panel.contains(review) &&
            (!estimate ||
              (!estimate.signal.aborted &&
                readLocalEstimate()?.signal === estimate.signal));
          const copyText = button(review, "copy", copy);
          const copyDraft = async () => {
            if (!valid()) return;
            const clipboard = document.defaultView?.navigator?.clipboard;
            if (!clipboard) return draft.focus();
            try {
              await clipboard.writeText(text);
              if (valid()) copyText.textContent = copied;
            } catch {
              if (valid()) draft.focus();
            }
          };
          copyText.addEventListener("click", () => void copyDraft());
          button(review, "contact", "WhatsApp", true).addEventListener(
            "click",
            () => {
              if (valid()) handlePlaceAction(auth.value);
            },
          );
          button(review, "edit", edit).addEventListener("click", () => {
            if (!check() || !panel.contains(review)) return;
            review.remove();
            form.hidden = false;
            form.style.display = "grid";
            query.focus({ preventScroll: true });
            query.scrollIntoView?.({ block: "nearest" });
          });
          form.hidden = true;
          form.style.display = "none";
          draft.focus({ preventScroll: true });
          area.scrollTo({ top: 0, behavior: "instant" });
        });
      }
      title.focus({ preventScroll: true });
      area.scrollTo({ top: 0, behavior: "instant" });
    });
  };

  // A card drills down by one level in its own message. This does not issue
  // a new conversation turn (which would invalidate the list's own Back).
  const bindOfferDetail = (
    message: HTMLElement,
    area: HTMLElement,
    item: HTMLElement,
    card: PublicCatalogCard,
    inList = false,
  ): boolean => {
    const detail = currentOfferSelection(true)?.detail;
    const state = detail?.admission;
    if (!detail || !state || !card.name.trim()) return false;
    const current = () =>
      currentOfferSelection(true)?.detail === detail &&
      message.isConnected &&
      area.contains(message) &&
      message.dataset.placeId === detail.placeId;
    const first = refreshAdmissions().find(
      (s) =>
        s.offer.id === card.id &&
        s.offer.productId === card.productId &&
        s.price,
    );
    if (!first || !current()) return false;
    const available = () =>
      current() &&
      refreshAdmissions().some(
        (s) =>
          s.price &&
          s.offer.productId === card.productId &&
          s.subtype === first.subtype,
      );
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "md-place-catalog-open";
    trigger.setAttribute(
      "aria-label",
      [card.name, card.scheduleLabel, card.priceLabel]
        .filter(Boolean)
        .join(" · "),
    );
    item.style.position = "relative";
    Object.assign(trigger.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      border: "0",
      borderRadius: "inherit",
      background: "transparent",
      cursor: "pointer",
      outlineOffset: "-3px",
    });
    item.appendChild(trigger);
    state.controls.set(trigger, first.offer);
    watchAdmissions();
    if (inList) {
      const unregister = () => {
        state.controls.delete(trigger);
        catalogCleanups.delete(unregister);
      };
      catalogCleanups.add(unregister);
    }
    // The overview has its own grouped expiry observer. A detached list
    // keeps its timers so Back cannot resurrect an expired control.
    if (inList) {
      const expires = catalogDeadline(card);
      if (Number.isFinite(expires)) {
        let timer: ReturnType<typeof setTimeout>;
        const remove = () => {
          clearTimeout(timer);
          catalogCleanups.delete(remove);
        };
        const check = () => {
          if (Date.now() < expires)
            timer = setTimeout(
              check,
              Math.min(expires - Date.now(), 2_147_483_647),
            );
          else {
            const focused = document.activeElement === trigger;
            item.remove();
            remove();
            if (focused && current()) message.focus({ preventScroll: true });
          }
        };
        catalogCleanups.add(remove);
        check();
      }
    }
    trigger.addEventListener("click", () => {
      if (
        !message.contains(trigger) ||
        item.dataset.catalogItemId !== card.id ||
        item.dataset.catalogProductId !== card.productId ||
        !available()
      )
        return;
      const conversation = getAssistantConversationOrchestrator(document);
      const sequence = conversation.observability().asyncSequence;
      const generation = interactionGeneration;
      const turn = message.dataset.conversationTurnId;
      const same = () =>
        current() &&
        generation === interactionGeneration &&
        conversation.isCurrentSequence(sequence) &&
        message.dataset.conversationTurnId === turn &&
        (!turn || conversation.recentTurns().at(-1)?.id === turn);
      if (!same()) return;

      const visual = message.dataset.placeDetailVisual === "true";
      const track = message.querySelector<HTMLElement>(
        ".md-place-catalog-track",
      );
      const left = track?.scrollLeft;
      const top = area.scrollTop;
      const origin = Array.from(message.childNodes);
      const back = document.createElement("button");
      back.type = "button";
      back.className = "md-button md-button--secondary md-place-section-return";
      back.textContent = { pt: "Voltar", en: "Back", es: "Volver", he: "חזרה" }[
        detail.locale
      ];
      const title = document.createElement("h3");
      title.className = "md-assistant-place-detail-title";
      const body = document.createElement("div");
      body.className = "md-assistant-place-detail-description";
      const tag = { pt: "pt-BR", en: "en-US", es: "es-ES", he: "he-IL" }[
        detail.locale
      ];
      const [
        dates,
        hours,
        tickets,
        remove,
        subtotal,
        notice,
        unavailable,
        sold,
      ] = (
        {
          pt: [
            "Data",
            "Horário",
            "Ingressos",
            "Remover",
            "Subtotal",
            "Simulação. Sem reserva, pagamento ou emissão de ingresso.",
            "Indisponível",
            "Esgotado",
          ],
          en: [
            "Date",
            "Time",
            "Tickets",
            "Remove",
            "Subtotal",
            "Demo. No reservation, payment or ticket issuance.",
            "Unavailable",
            "Sold out",
          ],
          es: [
            "Fecha",
            "Horario",
            "Entradas",
            "Quitar",
            "Subtotal",
            "Simulación. Sin reserva, pago ni emisión de entradas.",
            "No disponible",
            "Agotado",
          ],
          he: [
            "תאריך",
            "שעה",
            "כרטיסים",
            "הסרה",
            "סכום ביניים",
            "הדגמה בלבד. ללא הזמנה, תשלום או הנפקת כרטיסים.",
            "לא זמין",
            "אזל",
          ],
        } as const
      )[detail.locale];
      const zone = { timeZone: state.owner.timezone };
      const dayText = new Intl.DateTimeFormat(tag, {
        ...zone,
        weekday: "short",
        day: "numeric",
        month: "short",
      });
      const hourText = new Intl.DateTimeFormat(tag, {
        ...zone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
      const price = new Intl.NumberFormat(tag, {
        style: "currency",
        currency: state.owner.currency,
      });
      const money = (units: number) => price.format(units / 100);
      const open = () => same() && message.contains(back);
      const discard = () => {
        if (state.repaint === paint) delete state.repaint;
        catalogCleanups.delete(discard);
      };
      const restore = () => {
        if (!open()) return;
        discard();
        if (visual) message.dataset.placeDetailVisual = "true";
        message.replaceChildren(...origin);
        if (visual) observeCatalogTrack(message);
        queueMicrotask(() => {
          if (!same() || !origin[0] || !message.contains(origin[0])) return;
          if (message.contains(trigger) && available())
            trigger.focus({ preventScroll: true });
          else {
            message.tabIndex = -1;
            message.focus({ preventScroll: true });
          }
          if (track && left !== undefined) {
            if (track.scrollTo) track.scrollTo({ left, behavior: "instant" });
            else track.scrollLeft = left;
          }
          area.scrollTo({ top, behavior: "instant" });
        });
      };
      back.addEventListener("click", restore);
      if (visual) clearCatalogControls();
      catalogCleanups.add(discard);
      delete message.dataset.placeDetailVisual;
      title.textContent = card.name;
      const status = document.createElement("small");
      status.textContent = notice;
      const caption = { pt: "Carrinho", en: "Cart", es: "Carrito", he: "סל" }[
        detail.locale
      ];
      const accent = "var(--md-color-brand-strong)";
      const navy = "var(--brand-platform-navy)";
      const surface = "var(--md-color-surface-subtle)";
      const divider = "1px solid var(--md-color-border)";
      Object.assign(status.style, {
        color: "var(--md-color-text-secondary)",
        fontSize: "0.8125rem",
        lineHeight: "1.45",
      });
      Object.assign(body.style, {
        display: "grid",
        gap: "var(--md-space-3)",
        gridTemplateColumns: "minmax(0, 1fr)",
        whiteSpace: "normal",
        textAlign: "start",
      });
      const cart = document.createElement("div");
      cart.setAttribute("aria-live", "polite");
      cart.setAttribute("aria-label", caption);
      Object.assign(cart.style, {
        background: surface,
        color: "var(--md-color-text-primary)",
        borderRadius: "1rem",
        padding: "0.875rem",
        fontSize: "0.875rem",
        lineHeight: "1.45",
        textAlign: "start",
      });

      message.replaceChildren(title, status, body, cart, back);
      let start = first.start;
      const node = (parent: HTMLElement, text: string, strong = false) => {
        const child = document.createElement(strong ? "strong" : "span");
        child.textContent = text;
        child.style.display = "block";
        parent.appendChild(child);
        return child;
      };
      const row = (parent: HTMLElement) => {
        const el = document.createElement("div");
        Object.assign(el.style, {
          display: "flex",
          alignItems: "center",
          gap: "var(--md-space-2)",
          paddingBlock: "var(--md-space-1)",
        });
        parent.appendChild(el);
        return el;
      };
      const control = (
        parent: HTMLElement,
        kind: string,
        text: string,
        act: () => void,
        selected?: boolean,
      ) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        b.className =
          "md-button md-button--" +
          (selected ? "primary" : "secondary") +
          " md-place-catalog-" +
          kind;
        if (selected !== undefined)
          b.setAttribute("aria-pressed", String(selected));
        Object.assign(b.style, {
          minWidth: "44px",
          minHeight: "44px",
          padding: "var(--md-space-2)",
          flex: "none",
          width: "auto",
          borderRadius: selected === undefined ? "50%" : "14px",
          scrollMarginBlockEnd: "3.5rem",
          background: selected ? navy : "var(--md-color-surface-card)",
          color: selected ? "var(--md-color-text-inverse)" : navy,
          border: selected ? "1px solid transparent" : divider,
          boxShadow: "none",
          fontSize: selected === undefined ? "1.25rem" : "0.875rem",
          fontVariantNumeric: "tabular-nums",
        });
        b.addEventListener("click", () => {
          if (open() && message.contains(b) && !b.disabled) act();
        });
        parent.appendChild(b);
        return b;
      };
      const { quantities, publication, owner } = state;
      const estimate = () =>
        previewAdmissionCart(publication, owner, quantities);
      const change = (offer: PublicOfferSummary, qty: number) => {
        const next = new Map(quantities);
        if (qty) next.set(offer, qty);
        else next.delete(offer);
        if (!next.size || previewAdmissionCart(publication, owner, next)) {
          if (qty) quantities.set(offer, qty);
          else quantities.delete(offer);
        }
        paint();
      };
      const paint = () => {
        if (!open()) {
          body.replaceChildren();
          cart.replaceChildren();
          return;
        }
        const sessions = refreshAdmissions();
        if (quantities.size && !estimate()) quantities.clear();
        const group = sessions.filter(
          (s) =>
            s.offer.productId === card.productId && s.subtype === first.subtype,
        );
        const chosen =
          group.find((s) => s.start === start) ??
          group.find((s) => s.price) ??
          group[0];
        const previous = document.activeElement;
        const key =
          previous instanceof HTMLElement && message.contains(previous)
            ? previous.dataset.pick
            : undefined;
        const targets = new Map<string, HTMLButtonElement>();
        const keep = (b: HTMLButtonElement, k: string) => {
          targets.set(k, b);
          b.dataset.pick = k;
        };
        body.replaceChildren();
        cart.replaceChildren();
        if (chosen) {
          start = chosen.start;
          const strip = (label: string) => {
            const line = row(body);
            line.setAttribute("role", "group");
            line.setAttribute("aria-label", label);
            Object.assign(line.style, { overflowX: "auto", maxWidth: "100%" });
            return line;
          };
          const heading = (label: string) => {
            const h = node(body, label, true);
            Object.assign(h.style, {
              color: navy,
              fontSize: "1rem",
              lineHeight: "1.25",
            });
            return h;
          };
          const monthText = new Intl.DateTimeFormat(tag, {
            ...zone,
            month: "long",
            year: "numeric",
          });
          const title = heading(dates);
          const days = strip(dates);
          heading(hours);
          const slots = strip(hours);
          const calendar = new Set(group.map((s) => s.day));
          if (calendar.size > 3) {
            const change = document.createElement("details");
            const summary = document.createElement("summary");
            summary.textContent = {
              pt: "Alterar data",
              en: "Change date",
              es: "Cambiar fecha",
              he: "שינוי תאריך",
            }[detail.locale];
            Object.assign(summary.style, {
              color: accent,
              paddingBlock: "0.75rem",
              minHeight: "44px",
              cursor: "pointer",
              fontSize: "0.875rem",
            });
            change.appendChild(summary);
            title.replaceWith(change);
            let month = "",
              grid: HTMLElement | undefined;
            for (const day of calendar) {
              const session = group.find((s) => s.day === day)!;
              if (month !== day.slice(0, 7)) {
                month = day.slice(0, 7);
                node(change, monthText.format(session.start), true);
                grid = document.createElement("div");
                Object.assign(grid.style, {
                  display: "grid",
                  gridTemplateColumns: "repeat(7,minmax(44px,1fr))",
                  marginInline: "clamp(-10px, 50% - 154px, 0px)",
                  overflowX: "auto",
                  paddingBlock: "0.625rem",
                  rowGap: "0.25rem",
                });
                change.appendChild(grid);
                for (let i = 0; i < 7; i++) {
                  const weekday = new Intl.DateTimeFormat(tag, {
                    weekday: "short",
                    timeZone: "UTC",
                  }).format(Date.UTC(2024, 0, 7 + i));
                  node(grid, weekday).style.textAlign = "center";
                }
              }
              const dayNumber = Number(day.slice(-2));
              const offset = new Date(month + "-01T00:00:00Z").getUTCDay();
              const cell = control(
                grid!,
                "date",
                String(dayNumber),
                () => {
                  start =
                    group.find((s) => s.day === day && s.price)?.start ??
                    session.start;
                  paint();
                },
                day === chosen.day,
              );
              cell.style.gridArea =
                2 +
                Math.floor((dayNumber - 1 + offset) / 7) +
                " / " +
                (1 + ((dayNumber - 1 + offset) % 7));
              cell.setAttribute("aria-label", dayText.format(session.start));
              cell.dataset.pick = day;
            }
          }
          const seenDays = new Set<string>();
          const times = new Set<number>();
          for (const s of group) {
            if (!seenDays.has(s.day)) {
              seenDays.add(s.day);
              const pick = control(
                days,
                "day",
                dayText.format(s.start),
                () => {
                  start =
                    group.find((other) => other.day === s.day && other.price)
                      ?.start ?? s.start;
                  paint();
                },
                s.day === chosen.day,
              );
              pick.dataset.day = s.day;
              pick.setAttribute(
                "aria-label",
                dayText.format(s.start) + " · " + s.day,
              );
              keep(pick, s.day);
            }
            if (s.day !== chosen.day || times.has(s.start)) continue;
            times.add(s.start);
            const pick = control(
              slots,
              "slot",
              hourText.format(s.start),
              () => {
                start = s.start;
                paint();
              },
              s.start === start,
            );
            keep(pick, String(s.start));
          }
          heading(tickets);
          for (const s of group) {
            if (s.start !== start) continue;
            const r = row(body);
            Object.assign(r.style, {
              borderTop: divider,
              paddingBlock: "0.5rem",
            });
            const label = [s.ticketType, s.tierLabel]
              .filter(Boolean)
              .join(" · ");
            const meta = node(r, label, true);
            Object.assign(meta.style, {
              flex: "1",
              minWidth: "0",
              overflowWrap: "anywhere",
            });
            const value = node(
              meta,
              s.price
                ? money(s.price.minorUnits)
                : s.availability === "sold_out"
                  ? sold
                  : unavailable,
            );
            value.style.color = accent;
            value.style.fontWeight = "600";
            if (!s.price) continue;
            const count = quantities.get(s.offer) ?? 0;
            for (const delta of [-1, 1]) {
              const kind = delta === 1 ? "plus" : "minus";
              const b = control(r, kind, delta === 1 ? "+" : "−", () =>
                change(s.offer, count + delta),
              );
              b.dataset.offerId = s.offer.id;
              b.setAttribute("aria-label", b.textContent + " " + label);
              b.disabled = count + delta < 0 || count + delta > s.maxQuantity;
              if (b.disabled) b.style.opacity = "0.54";
              keep(b, kind + s.offer.id);
              if (delta === -1)
                node(r, String(count), true).setAttribute(
                  "aria-live",
                  "polite",
                );
            }
          }
        } else node(body, unavailable);
        const preview = estimate();
        if (state.review === lastEstimate?.controller && state.review) {
          lastEstimate = undefined;
          state.review.abort();
        }
        cart.hidden = !preview;
        if (preview) {
          const label = node(cart, caption, true);
          Object.assign(label.style, {
            color: navy,
            fontSize: "1rem",
            paddingBottom: "0.375rem",
          });
          const lines: string[] = [];
          for (const line of preview.lines) {
            const s = sessions.find((s) => s.offer.id === line.offerId);
            if (!s) continue;
            const schedule = [
              dayText.format(s.start),
              hourText.format(s.start),
              line.ticketType,
              line.tierLabel,
            ]
              .filter(Boolean)
              .join(" · ");
            const amount =
              line.quantity +
              " × " +
              money(line.unitMinorUnits) +
              " = " +
              money(line.amountMinorUnits);
            const r = row(cart);
            r.style.paddingBlock = "0.5rem";
            const summary = node(r, line.name, true);
            Object.assign(summary.style, {
              flex: "1",
              overflowWrap: "anywhere",
              minWidth: "0",
            });
            Object.assign(node(summary, schedule).style, {
              color: "var(--md-color-text-secondary)",
              fontSize: "0.8125rem",
              fontWeight: "400",
            });
            Object.assign(
              node(summary, line.quantity + " × " + money(line.unitMinorUnits))
                .style,
              { color: accent, fontWeight: "600" },
            );
            const del = control(r, "remove", "×", () => change(s.offer, 0));
            del.dataset.offerId = line.offerId;
            del.setAttribute(
              "aria-label",
              [remove, line.name, schedule].join(" · "),
            );
            keep(del, "remove" + line.offerId);
            lines.push([line.name, schedule, amount].join(" · "));
          }
          const total = subtotal + " · " + money(preview.subtotalMinorUnits);
          const sum = node(cart, total, true);
          sum.className = "md-place-catalog-subtotal";
          sum.style.scrollMarginBlockEnd = "3.5rem";
          Object.assign(sum.style, {
            borderTop: divider,
            paddingTop: "0.75rem",
            marginTop: "0.25rem",
            fontSize: "1.0625rem",
            color: navy,
          });
          lastEstimate?.controller.abort();
          state.review = new AbortController();
          const snapshot = Array.from(quantities);
          lastEstimate = {
            controller: state.review,
            text: [notice, ...lines, total].join("\n"),
            current: () =>
              currentOfferSelection(true)?.detail === detail &&
              snapshot.length === quantities.size &&
              snapshot.every(([o, n]) => quantities.get(o) === n) &&
              !!estimate(),
          };
        }
        if (key) {
          let target = targets.get(key);
          if (target?.disabled)
            target = targets.get(
              (key.startsWith("plus") ? "minus" : "plus") +
                target.dataset.offerId,
            );
          (target ?? back).focus({ preventScroll: true });
        }
        for (const strip of [body.children[1], body.children[3]]) {
          const chosen = Array.from(strip?.children ?? []).find(
            (b) => b.getAttribute("aria-pressed") === "true",
          );
          if (chosen && strip && strip.scrollWidth > strip.clientWidth)
            strip.scrollLeft +=
              chosen.getBoundingClientRect().left -
              strip.getBoundingClientRect().left +
              (chosen.clientWidth - strip.clientWidth) / 2;
        }
      };
      state.repaint = paint;
      paint();
      message.tabIndex = -1;
      message.focus({ preventScroll: true });
      queueMicrotask(() => {
        if (open()) area.scrollTo({ top: 0, behavior: "instant" });
      });
    });
    return true;
  };

  // Stay and table requests are local preferences, never booking offers.
  const stayInquiry = (
    detail: NonNullable<typeof activePlaceDetail>,
    message: HTMLElement,
    area: HTMLElement,
  ) => {
    const row = detail.publishedLocation;
    const dining = detail.dining;
    const tour = !!detail.tourOwner;
    const contact = detail.stayOwner ? detail.contactAuthorization : undefined;
    const owner = detail.stayOwner ?? dining?.owner;
    const menu =
      dining &&
      activePlaceActionValues.includes("place-action:menu:" + detail.placeId)
        ? detail.commerce?.menu
        : null;
    if (
      !row ||
      (!contact && !menu) ||
      !owner ||
      !row.businessId?.trim() ||
      row.category !== (tour ? "tours" : dining ? "restaurants" : "hotels") ||
      row.source !== "canonical" ||
      row.placeId !== detail.placeId ||
      !detail.revisionId ||
      row.destinationId !== owner.id ||
      !row.name.trim()
    )
      return;
    const current = () => {
      const page = document.documentElement.dataset;
      return (
        !destroyed &&
        owner === stayOwner &&
        ticketModules?.map === true &&
        page.destinationState !== "unavailable" &&
        page.destinationSource === "destination-owner" &&
        page.destinationId === owner.id &&
        inScope(row, scope) &&
        canonicalPlaceRuntimeAvailable() &&
        ownsVisiblePresentation() &&
        activeStage === "detail" &&
        activePlaceDetail === detail &&
        activePlaceLocation === detail.location &&
        currentLocale() === detail.locale &&
        (!contact || activePlaceActionValues.includes(contact.value)) &&
        message.dataset.placeId === detail.placeId &&
        message.isConnected &&
        area.contains(message)
      );
    };
    if (!current()) return;
    const locale = detail.locale;
    const hotel = {
      pt: {
        guest: "hóspede",
        past: "Escolha hoje ou uma data futura para a entrada.",
        order: "A saída deve ser depois da entrada.",
        expired: "A consulta expirou. Volte à ficha para começar outra.",
        ask: "Que quarto você prefere?",
        options: ["Casal", "Duas camas", "Família"],
        action: "Escolher datas e hóspedes",
        when: "Quando você vem?",
        arrival: "Entrada",
        departure: "Saída",
        guests: "Hóspedes",
        fewer: "Menos hóspedes",
        more: "Mais hóspedes",
        room: "Preferência de quarto",
        optional: "Opcional",
        note: "A pousada confirma as opções de quarto, a disponibilidade e as tarifas.",
        review: "Revisar mensagem",
        edit: "Editar consulta",
        copy: "Copiar mensagem",
        copied: "Mensagem copiada",
        manual: "Selecione e copie o texto.",
        help: "Copie a mensagem e cole no WhatsApp. Somente a pousada pode confirmar a reserva.",
        back: "Voltar",
        nights: ["noite", "noites"],
        question:
          "Olá! Poderiam informar a disponibilidade e as tarifas para esta estadia?",
      },
      en: {
        guest: "guest",
        past: "Choose today or a later check-in date.",
        order: "Check-out must be after check-in.",
        expired: "This inquiry expired. Reopen the place to start again.",
        ask: "Which room would you prefer?",
        options: ["Double", "Twin", "Family"],
        action: "Choose dates and guests",
        when: "When will you visit?",
        arrival: "Check-in",
        departure: "Check-out",
        guests: "Guests",
        fewer: "Fewer guests",
        more: "More guests",
        room: "Room preference",
        optional: "Optional",
        note: "The property confirms room types, availability and rates.",
        review: "Review message",
        edit: "Edit inquiry",
        copy: "Copy message",
        copied: "Message copied",
        manual: "Select and copy the text.",
        help: "Copy and paste the message into WhatsApp. Only the property can confirm your booking.",
        back: "Back",
        nights: ["night", "nights"],
        question:
          "Hello! Could you share availability and rates for this stay?",
      },
      es: {
        guest: "huésped",
        past: "Elige hoy o una fecha posterior para la entrada.",
        order: "La salida debe ser posterior a la entrada.",
        expired:
          "La consulta ha caducado. Vuelve a la ficha para empezar otra.",
        ask: "¿Qué habitación prefieres?",
        options: ["Doble", "Dos camas", "Familiar"],
        action: "Elegir fechas y huéspedes",
        when: "¿Cuándo vienes?",
        arrival: "Entrada",
        departure: "Salida",
        guests: "Huéspedes",
        fewer: "Menos huéspedes",
        more: "Más huéspedes",
        room: "Preferencia de habitación",
        optional: "Opcional",
        note: "El alojamiento confirma tipos de habitación, disponibilidad y tarifas.",
        review: "Revisar mensaje",
        edit: "Editar consulta",
        copy: "Copiar mensaje",
        copied: "Mensaje copiado",
        manual: "Selecciona y copia el texto.",
        help: "Copia el mensaje y pégalo en WhatsApp. Solo el alojamiento puede confirmar la reserva.",
        back: "Volver",
        nights: ["noche", "noches"],
        question:
          "¡Hola! ¿Podrían indicarme la disponibilidad y las tarifas para esta estancia?",
      },
      he: {
        guest: "אורח",
        past: "יש לבחור את היום או תאריך מאוחר יותר.",
        order: "תאריך העזיבה חייב להיות אחרי תאריך ההגעה.",
        expired: "הבקשה פגה. חזרו לעמוד מקום האירוח כדי להתחיל מחדש.",
        ask: "איזה חדר מתאים לכם?",
        options: ["זוגי", "שתי מיטות", "משפחתי"],
        action: "בחירת תאריכים ואורחים",
        when: "מתי תגיעו?",
        arrival: "הגעה",
        departure: "עזיבה",
        guests: "אורחים",
        fewer: "פחות אורחים",
        more: "יותר אורחים",
        room: "העדפת חדר",
        optional: "לא חובה",
        note: "מקום האירוח יאשר את סוגי החדרים, הזמינות והמחירים.",
        review: "בדיקת ההודעה",
        edit: "עריכת הבקשה",
        copy: "העתקת ההודעה",
        copied: "ההודעה הועתקה",
        manual: "יש לבחור את הטקסט ולהעתיק אותו.",
        help: "העתיקו את ההודעה והדביקו אותה בוואטסאפ. רק מקום האירוח יכול לאשר הזמנה.",
        back: "חזרה",
        nights: ["לילה", "לילות"],
        question: "שלום! האם תוכלו לפרט את הזמינות והמחירים לשהייה הזאת?",
      },
    }[locale];
    const restaurant = {
      pt: {
        menu: "Cardápio",
        allergens: "Alérgenos",
        unknown: "Horário a confirmar",
        ask: "Incluir na consulta",
        selected: "Na consulta",
        dish: "Perguntar sobre",
        action: "Solicitar mesa",
        when: "Quando você vem?",
        arrival: "Data desejada",
        departure: "Hora local",
        guests: "Pessoas",
        guest: "pessoa",
        fewer: "Menos pessoas",
        more: "Mais pessoas",
        past: "Escolha uma data e hora futuras no destino.",
        note: "O restaurante precisa confirmar a mesa e o horário.",
        help: "Consulta ainda não enviada. Copie e cole no WhatsApp. O restaurante precisa confirmar.",
        question: "Olá! Teriam uma mesa disponível para esta visita?",
      },
      en: {
        menu: "Menu",
        allergens: "Allergens",
        unknown: "Confirm opening hours",
        ask: "Include in inquiry",
        selected: "In inquiry",
        dish: "Ask about",
        action: "Request a table",
        when: "When will you visit?",
        arrival: "Visit date",
        departure: "Local time",
        guests: "People",
        guest: "person",
        fewer: "Fewer people",
        more: "More people",
        past: "Choose a future date and time at the destination.",
        note: "The restaurant needs to confirm your table and time.",
        help: "Not sent yet. Copy and paste into WhatsApp. The restaurant must confirm.",
        question: "Hello! Would you have a table available for this visit?",
      },
      es: {
        menu: "Carta",
        allergens: "Alérgenos",
        unknown: "Horario por confirmar",
        ask: "Incluir en consulta",
        selected: "En la consulta",
        dish: "Preguntar por",
        action: "Solicitar mesa",
        when: "¿Cuándo vienes?",
        arrival: "Fecha deseada",
        departure: "Hora local",
        guests: "Personas",
        guest: "persona",
        fewer: "Menos personas",
        more: "Más personas",
        past: "Elige una fecha y hora futuras en el destino.",
        note: "El restaurante debe confirmar la mesa y la hora.",
        help: "Consulta sin enviar. Copia el mensaje en WhatsApp y espera la confirmación del restaurante.",
        question: "¡Hola! ¿Tendrían una mesa disponible para esta visita?",
      },
      he: {
        menu: "תפריט",
        allergens: "אלרגנים",
        unknown: "יש לברר שעות פתיחה",
        ask: "הוספה לבקשה",
        selected: "בבקשה",
        dish: "לשאול על",
        action: "בקשה לשולחן",
        when: "מתי תגיעו?",
        arrival: "תאריך מבוקש",
        departure: "שעה מקומית",
        guests: "סועדים",
        guest: "סועד",
        fewer: "פחות סועדים",
        more: "יותר סועדים",
        past: "בחרו תאריך ושעה עתידיים לפי השעון המקומי.",
        note: "יש להמתין לאישור השולחן והשעה מהמסעדה.",
        help: "טרם נשלח. העתיקו לוואטסאפ והמתינו לאישור מהמסעדה.",
        question: "שלום! האם יש שולחן פנוי לביקור הבא?",
      },
    }[locale];
    const excursion = {
      pt: {
        action: "Consultar passeio",
        when: "Quando você quer ir?",
        arrival: "Data de interesse",
        optional: "Opção de interesse",
        past: "Escolha hoje ou uma data futura no destino.",
        note: "O operador confirma saída, embarque, condições de maré e vagas.",
        help: "Consulta ainda não enviada. Copie o texto para o WhatsApp e aguarde a confirmação do operador.",
        question:
          "Olá! Poderiam confirmar vagas, horário, embarque, condições de maré, duração e valor do passeio?",
      },
      en: {
        action: "Ask about this tour",
        when: "When would you like to go?",
        arrival: "Preferred date",
        optional: "Preferred option",
        past: "Choose today or a later date at the destination.",
        note: "The operator confirms departure, boarding, tides and spaces.",
        help: "Not sent yet. Copy this into WhatsApp and wait for the operator to confirm.",
        question:
          "Hi! Could you confirm availability, departure time, boarding point, tides, duration and price for this tour?",
      },
      es: {
        action: "Consultar excursión",
        when: "¿Cuándo quieres ir?",
        arrival: "Fecha de interés",
        optional: "Opción de interés",
        past: "Elige hoy o una fecha posterior en el destino.",
        note: "El operador confirma la salida, el embarque, la marea y las plazas.",
        help: "Consulta sin enviar. Copia el texto en WhatsApp y espera la confirmación del operador.",
        question:
          "¡Hola! ¿Podrían confirmar plazas, horario, embarque, marea, duración y precio de la excursión?",
      },
      he: {
        action: "בירור על הסיור",
        when: "מתי תרצו לצאת?",
        arrival: "תאריך מועדף",
        optional: "אפשרות מועדפת",
        past: "יש לבחור את היום או תאריך מאוחר יותר ביעד.",
        note: "המפעיל יאשר את שעת היציאה, נקודת המפגש, תנאי הגאות והשפל ומספר המקומות.",
        help: "הפנייה טרם נשלחה. יש להעתיק את הטקסט לוואטסאפ ולהמתין לאישור המפעיל.",
        question:
          "שלום! אפשר לברר לגבי מקומות פנויים, שעת יציאה, נקודת מפגש, תנאי גאות ושפל, משך הסיור ומחיר?",
      },
    }[locale];
    const words = tour
      ? { ...hotel, ...restaurant, ...excursion }
      : dining
        ? { ...hotel, ...restaurant }
        : hotel;
    const mode = tour ? "tourInquiry" : dining ? "table" : "stay";
    const tint = tour ? "#e8f6f6" : dining ? "#fff0ef" : "#eef3e8";
    const compact = document.defaultView?.matchMedia?.(
      "(max-height: 660px)",
    )?.matches;
    const ink = tour
      ? "var(--brand-platform-navy)"
      : dining
        ? "#3b1625"
        : "#122d25";
    const line = tour
      ? "1px solid #d7e6ee"
      : dining
        ? "1px solid #f2dce2"
        : "1px solid #dbe4d9";
    const node = <K extends keyof HTMLElementTagNameMap>(
      parent: HTMLElement,
      tag: K,
      text = "",
      key = "",
    ) => {
      const el = document.createElement(tag);
      if (text) el.textContent = text;
      if (key) el.dataset[mode] = key;
      parent.appendChild(el);
      return el;
    };
    const block = () => {
      const section = document.createElement("section");
      Object.assign(section.style, {
        display: "grid",
        gridTemplateColumns: "minmax(0,1fr)",
        gap: compact ? "0.375rem" : "0.875rem",
        textAlign: "start",
        whiteSpace: "normal",
        fontSize: "1rem",
        lineHeight: "1.4",
        color: ink,
      });
      return section;
    };
    const note = (section: HTMLElement, text: string) => {
      const hint = node(section, "small", text);
      Object.assign(hint.style, {
        fontSize: "0.875rem",
        color: "#465d55",
        lineHeight: "1.45",
      });
      return hint;
    };
    const button = (
      section: HTMLElement,
      key: string,
      label: string,
      action: () => void | Promise<void>,
      primary = false,
    ) => {
      const b = node(section, "button", label, key);
      b.type = "button";
      b.className = primary
        ? "md-button md-button--primary"
        : "md-button md-button--secondary";
      Object.assign(b.style, {
        minHeight: "44px",
        padding: "0.625rem 0.25rem",
        borderRadius: "15px",
        fontSize: "0.9375rem",
        fontWeight: "650",
        lineHeight: "1.2",
        whiteSpace: "normal",
        scrollMarginBlockEnd: "4rem",
        border: primary ? "none" : line,
        background: primary ? "var(--brand-platform-navy)" : "#fff",
        color: primary ? "white" : ink,
      });
      b.addEventListener("click", () => {
        if (!b.disabled && message.contains(b) && current()) void action();
      });
      return b;
    };
    let preference = -1;
    const choices = (section: HTMLElement) => {
      const options = node(section, "div");
      options.setAttribute("role", "group");
      options.setAttribute("aria-label", words.room);
      Object.assign(options.style, {
        display: "grid",
        gridTemplateColumns: "repeat(3,minmax(0,1fr))",
        gap: "0.5rem",
      });
      const controls = words.options.map((label, i) => {
        const b = button(options, "room-" + i, label, () => {
          preference = i === preference ? -1 : i;
          sync();
        });
        Object.assign(b.style, {
          display: "flex",
          flexDirection: "column",
          gap: compact ? "0.125rem" : "0.375rem",
          paddingBlock: compact ? "0.25rem" : "0.625rem",
          fontSize: "0.875rem",
          alignItems: "center",
          justifyContent: "center",
          minWidth: "0",
          minHeight: compact ? "66px" : "74px",
        });
        if (document.createElementNS) {
          const svg = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "svg",
          );
          svg.setAttribute("viewBox", "0 0 24 24");
          svg.setAttribute("width", "23");
          svg.setAttribute("height", "23");
          svg.setAttribute("aria-hidden", "true");
          const path = document.createElementNS(svg.namespaceURI, "path");
          path.setAttribute(
            "d",
            [
              "M12 21 3.7 12.7C-2 7 5.5-1.5 12 5.5 18.5-1.5 26 7 20.3 12.7Z",
              "M2 5v14m20 0v-7a3 3 0 0 0-3-3h-7v6M2 15h20M9 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
              "M8.5 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M16 5a3.5 3.5 0 0 1 0 7m2 3a5 5 0 0 1 4 5v1",
            ][i]!,
          );
          path.setAttribute("stroke", "#316449");
          path.setAttribute("stroke-width", "1.6");
          path.setAttribute("stroke-linecap", "round");
          path.setAttribute("fill", "none");
          svg.appendChild(path);
          b.prepend(svg);
        }
        return b;
      });
      const sync = () =>
        controls.forEach((el, i) => {
          el.setAttribute("aria-pressed", String(i === preference));
          el.style.background = i === preference ? "#dff4a1" : "white";
          el.style.borderColor = i === preference ? "#37624a" : "#dbe4d9";
        });
      sync();
      return sync;
    };
    const overview = block();
    overview.style.marginBlock = "1rem";
    let dish: string | undefined;
    if (dining && menu?.categories.length) {
      Object.assign(overview.style, { marginBlock: "0.375rem", gap: "0.5rem" });
      const head = node(overview, "strong", restaurant.menu);
      head.style.fontSize = "1.125rem";
      const groups = node(overview, "div");
      groups.setAttribute("role", "group");
      groups.setAttribute("aria-label", restaurant.menu);
      const rail = node(overview, "div");
      rail.setAttribute("role", "region");
      rail.tabIndex = 0;
      for (const strip of [groups, rail])
        Object.assign(strip.style, {
          display: "flex",
          gap: "0.625rem",
          overflowX: "auto",
          scrollSnapType: "x proximity",
          overscrollBehaviorInline: "contain",
          padding: "2px",
        });
      const selectGroup = (index: number) => {
        const category = menu.categories[index];
        if (!category) return;
        if (controls[index]?.getAttribute("aria-pressed") === "true") return;
        dish = undefined;
        controls.forEach((el, i) => {
          el.setAttribute("aria-pressed", String(i === index));
          el.style.background = i === index ? "#ffe8eb" : "white";
          el.style.borderColor = i === index ? "#c7294e" : "#f2dce2";
        });
        rail.replaceChildren();
        rail.scrollLeft = 0;
        rail.setAttribute("aria-label", category.name);
        const choices: { card: HTMLButtonElement; label: HTMLElement }[] = [];
        for (const item of category.items) {
          const ask = contact
            ? button(rail, "ask", "", () => {
                if (!ask) return;
                const select = ask.getAttribute("aria-pressed") !== "true";
                dish = select ? item.name : undefined;
                for (const choice of choices) {
                  const active = select && choice.card === ask;
                  choice.card.setAttribute("aria-pressed", String(active));
                  choice.label.textContent = active
                    ? "✓ " + restaurant.selected
                    : restaurant.ask;
                  choice.card.style.background = active ? "#ffdce2" : "#fff5f4";
                }
              })
            : undefined;
          const card = ask ?? node(rail, "article");
          Object.assign(card.style, {
            display: "flex",
            flexDirection: "column",
            gap: "0.1875rem",
            padding: "0.625rem",
            textAlign: "start",
            alignItems: "stretch",
            justifyContent: "start",
            fontWeight: "400",
            lineHeight: "1.25",
            border: "none",
            borderRadius: "16px",
            background: "#fff5f4",
            flex: "0 0 max(8.25rem, calc((100% - 0.625rem) / 2))",
            scrollSnapAlign: "start",
            overflowWrap: "anywhere",
            boxSizing: "border-box",
          });
          const media = detail.media;
          if (
            dining.mediaReady &&
            typeof item.mediaId === "string" &&
            item.mediaId.trim() &&
            media?.placeId === detail.placeId &&
            Array.isArray(media.gallery)
          ) {
            const gallery: readonly PublicPlaceMediaImage[] = media.gallery;
            const photo = gallery.find(
              (image) => image?.mediaId === item.mediaId,
            );
            if (photo) {
              const src = resolvePlaceDetailGallery(
                { ...media, coverImage: null, gallery: [photo] },
                detail.placeId,
                item.name,
              )[0]?.src;
              if (src?.startsWith("/images/")) {
                const img = node(card, "img");
                img.src = src;
                img.alt = "";
                img.loading = "lazy";
                Object.assign(img.style, {
                  width: "100%",
                  aspectRatio: "16/9",
                  objectFit: "cover",
                  borderRadius: "10px",
                });
              }
            }
          }
          node(card, "strong", item.name, "dish").dir = "auto";
          if (item.description) note(card, item.description).dir = "auto";
          const allergens = Array.isArray(item.allergens)
            ? item.allergens.filter(
                (a: unknown) => typeof a === "string" && a.trim(),
              )
            : [];
          if (allergens.length)
            note(
              card,
              restaurant.allergens + " · " + allergens.join(", "),
            ).dir = "auto";
          const price = new Intl.NumberFormat(
            locale === "pt" ? "pt-BR" : locale,
            { style: "currency", currency: item.price.currency },
          ).format(item.price.minorUnits / 100);
          const amount = node(card, "strong", price, "price");
          Object.assign(amount.style, {
            marginBlockStart: "auto",
            fontSize: "0.9375rem",
          });
          if (!ask) continue;
          ask.setAttribute("aria-pressed", "false");
          const label = node(card, "span", restaurant.ask);
          Object.assign(label.style, {
            color: "#9c163b",
            fontSize: compact ? "0.75rem" : "0.8125rem",
            fontWeight: "650",
          });
          choices.push({ card: ask, label });
        }
      };
      const controls = menu.categories.map((category, i) => {
        const b = button(groups, "group", category.name, () => selectGroup(i));
        Object.assign(b.style, {
          paddingInline: "clamp(0.5rem,calc(10vw - 1.5rem),0.875rem)",
          flex: "none",
          maxWidth: "100%",
          overflowWrap: "anywhere",
          borderRadius: "99px",
          scrollSnapAlign: "start",
        });
        return b;
      });
      selectGroup(0);
    }
    if (!contact) return overview;
    if (!dining && !tour) node(overview, "strong", words.ask);
    const sync = dining || tour ? undefined : choices(overview);
    if (!dining && !tour) note(overview, words.note);
    if (tour) overview.style.marginBlock = "0.375rem";

    const trigger = button(
      overview,
      "open",
      words.action,
      () => {
        const origin = capturePlaceSectionOrigin({
          placeId: detail.placeId,
          revisionId: detail.revisionId ?? "",
          locale,
          generation: interactionGeneration,
          detail,
          message,
          area,
        });
        if (!origin) return;
        const track = message.querySelector<HTMLElement>(
          ".md-place-catalog-track",
        );
        const left = track?.scrollLeft;
        const turn = message.dataset.conversationTurnId;
        const panel = block();
        const back = document.createElement("button");
        back.type = "button";
        back.className =
          "md-button md-button--secondary md-place-section-return";
        back.dataset[mode] = "return";
        back.textContent = words.back;
        const live = () =>
          message.contains(back) &&
          current() &&
          message.dataset.conversationTurnId === turn &&
          origin.context.generation === interactionGeneration;
        const dispose = () => {
          if (message.contains(back)) {
            const expired = note(panel, words.expired);
            expired.setAttribute("role", "status");
            message.replaceChildren(expired);
          }
          catalogCleanups.delete(dispose);
          if (owner.cancel === dispose) delete owner.cancel;
          panel.replaceChildren();
        };
        back.addEventListener("click", () => {
          if (!live()) return;
          message.replaceChildren(...origin.nodes);
          dispose();
          sync?.();
          message.dataset.placeDetailVisual = "true";
          observeCatalogTrack(message);
          queueMicrotask(() => {
            if (!current() || !message.contains(trigger)) return;
            trigger.focus({ preventScroll: true });
            if (track && left !== undefined) track.scrollLeft = left;
            area.scrollTo({ top: origin.scrollTop, behavior: "instant" });
          });
        });
        const identity = node(panel, "div");
        Object.assign(identity.style, {
          background: tint,
          borderRadius: "18px",
          padding: compact ? "0.25rem" : "0.75rem",
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
        });
        const photo = message.querySelector<HTMLImageElement>(
          ".md-place-detail-image",
        );
        if (photo?.complete && photo.naturalWidth && photo.currentSrc) {
          const img = node(identity, "img");
          img.alt = "";
          img.src = photo.currentSrc;
          Object.assign(img.style, {
            width: compact ? "2.25rem" : "4.25rem",
            height: compact ? "2.25rem" : "4.25rem",
            borderRadius: "14px",
            objectFit: "cover",
          });
        }
        const name = node(identity, "strong", row.name);
        name.dir = "auto";
        Object.assign(name.style, {
          fontFamily: dining || tour ? "inherit" : "Georgia,serif",
          fontSize: compact ? "1.125rem" : "1.375rem",
          fontWeight: dining || tour ? "700" : "500",
          overflowWrap: "anywhere",
        });
        const dates = block();
        const heading = node(dates, "strong", words.when);
        heading.tabIndex = -1;
        heading.style.fontSize = "1.125rem";
        const range = node(dates, "div");
        Object.assign(range.style, {
          display: "grid",
          gridTemplateColumns: "repeat(2,minmax(0,1fr))",
          gap: "0.5rem",
        });
        const date = (label: string, key: string) => {
          const field = node(range, "label", label);
          Object.assign(field.style, {
            color: tour ? "#006e77" : dining ? "#9c163b" : "#37624a",
            fontSize: "0.875rem",
            fontWeight: "650",
            minWidth: "0",
          });
          const input = node(field, "input", "", key);
          input.type = key === "time" ? "time" : "date";
          input.required = true;
          if (key !== "time") input.max = "9999-12-31";
          Object.assign(input.style, {
            display: "block",
            marginTop: compact ? "0.125rem" : "0.375rem",
            paddingInline: "0.375rem",
            fontSize: "1rem",
            borderRadius: "12px",
            border: line,
            background: "white",
            color: ink,
            minHeight: compact ? "44px" : "48px",
            width: "100%",
            minWidth: "0",
            boxSizing: "border-box",
          });
          return input;
        };
        const arrival = date(words.arrival, "arrival"),
          departure = tour
            ? undefined
            : date(words.departure, dining ? "time" : "departure");
        const formatter = new Intl.DateTimeFormat(
          locale === "pt" ? "pt-BR" : locale,
          { timeZone: "UTC", dateStyle: "medium" },
        );
        const format = (value: string) =>
          formatter.format(Date.parse(value + "T00:00:00Z"));
        let refreshDays: (() => void) | undefined;
        let option: { productId: string; name: string } | undefined;
        // A preference refers to the product, never to a specific departure.
        // Several live offers can project the same product and the same name.
        const publishedOptions = () => {
          if (!tour || currentOfferSelection()?.detail !== detail) return [];
          const offers = currentOfferCatalog(detail.commerce)?.offers ?? [];
          const names = new Map(
            offers.map((o) => [o.productId, o.name.trim()]),
          );
          return Array.from(names, ([productId, name]) => ({
            productId,
            name,
          })).filter(
            ({ name }, _, list) =>
              list.filter((item) => item.name === name).length === 1,
          );
        };
        if (tour) {
          range.style.gridTemplateColumns = "minmax(0,1fr)";
          const days = node(dates, "div");
          days.setAttribute("role", "group");
          days.setAttribute("aria-label", words.arrival);
          Object.assign(days.style, {
            display: "grid",
            gridTemplateColumns: "repeat(5,minmax(0,1fr))",
            gap: "0.375rem",
          });
          const weekday = new Intl.DateTimeFormat(locale, {
            weekday: "short",
            timeZone: "UTC",
          });
          const first = Date.parse(
            owner.clock.format(Date.now()) + "T00:00:00Z",
          );
          const quick = Array.from({ length: 5 }, (_, i) => {
            // Use UTC only for arithmetic on the destination's civil day.
            const civil = new Date(first + i * 86400000);
            const iso = civil.toISOString().slice(0, 10);
            const b = button(
              days,
              "day",
              weekday.format(civil).replace(/\.$/u, ""),
              () => {
                arrival.value = iso;
                update();
              },
            );
            b.setAttribute("aria-label", format(iso));
            Object.assign(b.style, {
              display: "grid",
              placeItems: "center",
              gap: "2px",
              fontSize: "0.8125rem",
              minWidth: "0",
              padding: "0.375rem 0",
              borderRadius: "12px",
            });
            node(b, "strong", String(civil.getUTCDate())).style.fontSize =
              "1.125rem";
            return { b, iso };
          });
          refreshDays = () =>
            quick.forEach(({ b, iso }) => {
              const active = arrival.value === iso;
              b.setAttribute("aria-pressed", String(active));
              b.style.background = active ? tint : "white";
              b.style.borderColor = active ? "#007680" : "#d7e6ee";
              b.disabled = iso < arrival.min;
            });
          const list = publishedOptions();
          if (list.length) {
            const field = node(
              dates,
              "label",
              excursion.optional + " · " + hotel.optional,
            );
            Object.assign(field.style, {
              fontSize: "0.875rem",
              fontWeight: "600",
              minWidth: "0",
            });
            const select = node(field, "select", "", "option");
            Object.assign(select.style, {
              display: "block",
              width: "100%",
              minHeight: "44px",
              border: line,
              borderRadius: "12px",
              color: ink,
              background: "white",
              paddingInline: "0.5rem",
              fontSize: "1rem",
            });
            node(select, "option", "—").value = "";
            for (const entry of list) {
              node(select, "option", entry.name, "offer").value =
                entry.productId;
            }
            select.addEventListener("change", () => {
              if (!live() || !message.contains(select)) return;
              option = list.find((o) => o.productId === select.value);
              update();
            });
          }
        }
        const duration = note(dates, "");
        if (tour) duration.dataset.tourInquiry = "status";
        else if (dining) duration.dataset.table = "schedule";
        else duration.dataset.stay = "nights";
        duration.setAttribute("role", "status");
        const party = node(dates, "div");
        Object.assign(party.style, {
          borderTop: line,
          borderBottom: line,
          paddingBlock: compact ? "0.25rem" : "0.625rem",
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
        });
        node(party, "strong", words.guests).style.marginInlineEnd = "auto";
        let guests = tour ? 1 : 2;
        const adjust = (amount: number) => {
          guests = Math.max(guests + amount, 1);
          count.textContent = String(guests);
          fewer.disabled = guests === 1;
          fewer.style.opacity = fewer.disabled ? "0.45" : "1";
        };
        const step = (key: string, label: string, delta: number) => {
          const b = button(party, key, delta > 0 ? "+" : "−", () =>
            adjust(delta),
          );
          b.setAttribute("aria-label", label);
          Object.assign(b.style, {
            background: tint,
            borderRadius: "50%",
            width: "44px",
            fontSize: "1.25rem",
            flex: "none",
          });
          return b;
        };
        const fewer = step("less", words.fewer, -1);
        const count = node(party, "output", "", "count");
        count.setAttribute("aria-label", words.guests);
        step("more", words.more, 1);
        adjust(0);
        if (!dining && !tour) {
          const prompt = node(dates, "strong", words.room);
          note(prompt, words.optional).style.marginInlineStart = "0.5rem";
          choices(dates);
        } else if (dish) node(dates, "strong", restaurant.dish + " · " + dish);
        note(dates, words.note);
        const review = button(
          dates,
          "review",
          words.review,
          () => {
            if (!live() || !update()) return;
            const lines = [
              words.question,
              row.name,
              words.arrival + " · " + format(arrival.value),
              ...(departure
                ? [
                    words.departure +
                      " · " +
                      (dining ? departure.value : format(departure.value)),
                  ]
                : []),
              guests +
                " " +
                (guests === 1
                  ? words.guest
                  : words.guests.toLocaleLowerCase(locale)),
            ];
            if (option) lines.push(excursion.optional + " · " + option.name);
            if (dish) lines.push(restaurant.dish + " · " + dish);
            if (preference >= 0)
              lines.push(words.room + " · " + words.options[preference]);
            const text = lines.join("\n");
            const preview = block();
            const draft = node(preview, "p", text, "draft");
            draft.tabIndex = -1;
            draft.dir = "auto";
            Object.assign(draft.style, {
              margin: "0",
              whiteSpace: "pre-line",
              userSelect: "text",
              lineHeight: "1.6",
              overflowWrap: "anywhere",
            });
            note(preview, words.help);
            const feedback = note(preview, "");
            feedback.setAttribute("role", "status");
            const stillCurrent = () => {
              if (!live() || !message.contains(draft)) return false;
              if (update()) return true;
              feedback.textContent = tour ? duration.textContent : words.past;
              return false;
            };
            button(preview, "copy", words.copy, async () => {
              if (!stillCurrent()) return;
              try {
                const clipboard = document.defaultView?.navigator?.clipboard;
                if (!clipboard) throw new Error("Clipboard unavailable");
                await clipboard.writeText(text);
                if (stillCurrent()) feedback.textContent = words.copied;
              } catch {
                if (stillCurrent()) feedback.textContent = words.manual;
              }
            });
            button(
              preview,
              "contact",
              "WhatsApp",
              () => {
                if (stillCurrent()) handlePlaceAction(contact.value);
              },
              true,
            );
            button(preview, "edit", words.edit, () => {
              if (!live()) return;
              preview.replaceWith(dates);
              review.focus({ preventScroll: true });
              review.scrollIntoView?.({ block: "nearest" });
            });
            dates.replaceWith(preview);
            draft.focus({ preventScroll: true });
            area.scrollTo({ top: 0, behavior: "instant" });
          },
          true,
        );
        const update = () => {
          arrival.min = owner.clock.format(Date.now());
          const start = Date.parse(arrival.value + "T00:00:00Z");
          if (tour) {
            const day = arrival.value || "";
            const valid =
              day.length === 10 &&
              day >= arrival.min &&
              Number.isFinite(start) &&
              new Date(start).toISOString().slice(0, 10) === day;
            refreshDays?.();
            const expired =
              !!option &&
              !publishedOptions().some(
                (item) =>
                  item.productId === option?.productId &&
                  item.name === option.name,
              );
            arrival.setAttribute("aria-invalid", String(!!day && !valid));
            duration.textContent = expired
              ? words.expired
              : day && !valid
                ? words.past
                : "";
            duration.hidden = !duration.textContent;
            review.disabled = !valid || expired;
            review.style.opacity = review.disabled ? "0.55" : "1";
            return !review.disabled;
          }
          if (!departure) return false;
          if (dining) {
            const day = arrival.value || "";
            const localTime = departure.value || "";
            const now = Date.now();
            const hour = new Intl.DateTimeFormat("en-GB", {
              timeZone: (dining.clock ?? owner.clock).resolvedOptions()
                .timeZone,
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
            }).format(now);
            arrival.min = (dining.clock ?? owner.clock).format(now);
            const dayValid =
              day.length === 10 &&
              day >= arrival.min &&
              Number.isFinite(start) &&
              new Date(start).toISOString().slice(0, 10) === day;
            const timeValid =
              /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(localTime) &&
              (day !== arrival.min || localTime > hour);
            const invalidDay = !!day && !dayValid,
              invalidTime = !!localTime && !timeValid;
            arrival.setAttribute("aria-invalid", String(invalidDay));
            departure.setAttribute("aria-invalid", String(invalidTime));
            duration.textContent =
              invalidDay || invalidTime
                ? words.past
                : dayValid
                  ? (dining.hours.get(new Date(start).getUTCDay()) ??
                    restaurant.unknown)
                  : "";
            review.disabled = !(dayValid && timeValid);
            review.style.opacity = review.disabled ? "0.55" : "1";
            return !review.disabled;
          }
          const end = Date.parse(departure.value + "T00:00:00Z");
          departure.min =
            Number.isFinite(start) &&
            arrival.value >= arrival.min &&
            arrival.value < "9999-12-31"
              ? new Date(start + 86400000).toISOString().slice(0, 10)
              : arrival.min;
          const past =
            !!arrival.value &&
            (arrival.value.length !== 10 ||
              arrival.value < arrival.min ||
              !Number.isFinite(start));
          const reversed =
            !!departure.value &&
            !!arrival.value &&
            (departure.value.length !== 10 || !(end > start));
          arrival.setAttribute("aria-invalid", String(past));
          departure.setAttribute("aria-invalid", String(reversed));
          const valid = !past && !reversed && end > start;
          duration.textContent = valid
            ? String((end - start) / 86400000) +
              " " +
              words.nights[end - start === 86400000 ? 0 : 1]
            : past
              ? words.past
              : reversed
                ? words.order
                : "";
          review.disabled = !valid;
          review.style.opacity = valid ? "1" : "0.55";
          return valid;
        };
        arrival.addEventListener("input", update);
        departure?.addEventListener("input", update);
        update();
        panel.appendChild(dates);
        clearCatalogControls();
        catalogCleanups.add(dispose);
        owner.cancel = dispose;
        delete message.dataset.placeDetailVisual;
        message.replaceChildren(panel, back);
        heading.focus({ preventScroll: true });
        area.scrollTo({ top: 0, behavior: "instant" });
      },
      true,
    );
    if (tour) note(overview, words.note);
    return overview;
  };

  const renderPlaceDetailMessage = (
    location: ExploreMapLocation,
    categoryLabel: string,
    description: string,
    turn?: ConversationTurn,
    visual?: Readonly<{
      placeId?: string;
      media?: PublicPlaceMediaProjection | null;
      restore?: NonNullable<ReturnType<typeof capturePlaceSectionOrigin>>;
      preserveSelectionContext?: boolean;
    }>,
    catalogCards?: readonly PublicCatalogCard[],
    offerList = false,
  ): void => {
    clearCatalogControls();
    const area = assistantMessagesArea(document);
    if (!area) return;

    const displayLocation =
      activePlaceDetail?.location === location
        ? (activePlaceDetail.publishedLocation ?? location)
        : location;
    const displayCategory =
      currentCategories().find((row) => row.value === displayLocation.category)
        ?.label ?? categoryLabel;

    document.getElementById(ASSISTANT_FLOW_RESULTS_ID)?.remove();
    hideMainMenu();

    let message = document.getElementById(ASSISTANT_FLOW_MESSAGE_ID);
    if (!(message instanceof HTMLElement)) {
      message = document.createElement("div");
      message.id = ASSISTANT_FLOW_MESSAGE_ID;
      area.appendChild(message);
    }

    const saved = visual?.restore;
    const restored =
      saved &&
      "source" in location &&
      location.source === "canonical" &&
      "placeId" in location &&
      location.placeId === visual?.placeId &&
      saved.context.placeId === location.placeId &&
      saved.context.locale === currentLocale() &&
      saved.context.message === message &&
      saved.context.area === area &&
      message.dataset.placeId === location.placeId &&
      message.isConnected &&
      area.contains(message)
        ? saved
        : null;
    if (visual && !restored) activePlaceDetail?.admission?.controls.clear();
    // Expansion of the current local selection is visual only. Do not
    // carry a different place's or a superseded conversation's metadata.
    const selectionTurn =
      visual?.preserveSelectionContext && !turn
        ? getAssistantConversationOrchestrator(document).recentTurns().at(-1)
        : undefined;
    const preserveSelectionContext =
      selectionTurn?.cause === "place_selected" &&
      message.dataset.messageType === "place-detail" &&
      message.dataset.place === location.name &&
      message.dataset.category === location.category &&
      message.dataset.contextualState === "place_selected" &&
      message.dataset.conversationTurnId === selectionTurn.id &&
      message.dataset.conversationCause === selectionTurn.cause &&
      message.dataset.conversationMessageKey === selectionTurn.messageKey;
    const contextualCopy = preserveSelectionContext
      ? message.querySelector<HTMLElement>(
          ":scope > .md-assistant-contextual-copy",
        )
      : null;
    message.className = "message assistant md-assistant-place-detail-message";
    message.dataset.messageType = "place-detail";
    delete message.dataset.placeDetailLoadState;
    message.removeAttribute("aria-busy");
    message.dataset.category = location.category;
    message.dataset.place = location.name;
    if (
      "source" in location &&
      location.source === "canonical" &&
      "placeId" in location &&
      location.placeId
    ) {
      message.dataset.placeId = location.placeId;
    } else {
      delete message.dataset.placeId;
    }
    if (!preserveSelectionContext) {
      delete message.dataset.contextualState;
      delete message.dataset.contextualCta;
      delete message.dataset.contextualVoiceCopy;
      delete message.dataset.contextualNonBlocking;
      delete message.dataset.conversationPriority;
      delete message.dataset.conversationTurnId;
      delete message.dataset.previousConversationTurnId;
      delete message.dataset.conversationCause;
      delete message.dataset.conversationMessageKey;
    }
    if (turn?.userAction === "place-section-return")
      message.dataset.sectionReturn = "true";
    else delete message.dataset.sectionReturn;
    if (turn) {
      message.dataset.conversationTurnId = turn.id;
      if (turn.previousTurnId) {
        message.dataset.previousConversationTurnId = turn.previousTurnId;
      }
      message.dataset.conversationCause = turn.cause;
      message.dataset.conversationMessageKey = turn.messageKey;
      message.dataset.conversationPriority = turn.priority;
    }

    returnPremiumDetailActions();
    if (restored) {
      message.dataset.placeDetailVisual = "true";
      message.replaceChildren(...restored.nodes);
      message.classList.remove("hidden");
      message.setAttribute("aria-hidden", "false");
      observeCatalogTrack(message);
      requestAssistantOpen(document);
      layoutPremiumDetailActions();
      area.scrollTop = restored.scrollTop;
      return;
    }
    const title = document.createElement("strong");
    title.className = "md-assistant-place-detail-title";
    title.setAttribute("role", "heading");
    title.setAttribute("aria-level", "2");
    title.textContent = displayLocation.name;

    const meta = document.createElement("span");
    meta.className = "md-assistant-place-detail-meta";
    const awaitingClassification =
      "source" in location &&
      location.source === "canonical" &&
      displayLocation === location;
    const tags = (
      awaitingClassification ? [] : [displayCategory, displayLocation.area]
    )
      .filter((label): label is string => typeof label === "string")
      .map((label) => label.trim())
      .filter(Boolean);
    // "praia" is a legacy area classification, not a distinct location
    // for a beach. Preserve actual geographic names and canonical CMS areas.
    if (
      "source" in location &&
      location.source === "local" &&
      location.category === "beaches" &&
      ["praia", "praias"].includes(normalizeSearchText(location.area ?? ""))
    ) {
      tags.splice(1);
    }
    const uniqueTags = tags.filter(
      (label, index) =>
        tags.findIndex(
          (other) => normalizeSearchText(other) === normalizeSearchText(label),
        ) === index,
    );
    if (visual) {
      const page = document.documentElement.dataset;
      const destinationName =
        page.destinationId &&
        page.destinationId ===
          activePlaceDetail?.publishedLocation?.destinationId &&
        page.destinationSource === "destination-owner" &&
        page.destinationState !== "unavailable"
          ? document.getElementById("destination-name")?.textContent?.trim()
          : undefined;
      if (
        destinationName &&
        uniqueTags.length === 1 &&
        !awaitingClassification &&
        uniqueTags[0] !== destinationName
      )
        uniqueTags.push(destinationName);
      for (const label of uniqueTags) {
        const tag = document.createElement("span");
        tag.className = "md-place-detail-tag";
        if (label === displayCategory.trim())
          tag.dataset.placeCategory = "true";
        tag.textContent = label;
        meta.appendChild(tag);
      }
    } else {
      meta.textContent = uniqueTags.join(" · ");
    }

    const content: Node[] = [title];
    let intro: HTMLElement | undefined;
    if (visual) {
      const favorite = document.createElement("div");
      favorite.className = "md-place-detail-title-favorite";
      content.push(favorite);
    }
    if (uniqueTags.length) content.push(meta);
    if (description) {
      const body = document.createElement("span");
      body.className = "md-assistant-place-detail-description";
      const renderDescriptionText = (
        target: HTMLElement,
        text: string,
      ): void => {
        target.textContent = text;
        if (text.includes("\n")) {
          const lines: Node[] = [];
          for (const [index, part] of text.split("\n").entries()) {
            if (index > 0) lines.push(document.createElement("br"));
            const line = document.createElement("span");
            line.textContent = (index > 0 ? "\n" : "") + part;
            lines.push(line);
          }
          target.replaceChildren(...lines);
        }
      };
      // Only rich details truncate. Existing conversation copy and short
      // descriptions retain their complete text and semantic order.
      const characters = Array.from(description);
      if (catalogCards?.length) {
        const heading = document.createElement("span");
        heading.className = "md-place-catalog-heading";
        heading.textContent = description.split("\n", 1)[0] ?? "";
        const nodes: Node[] = [heading];
        for (const card of catalogCards) {
          nodes.push(document.createElement("br"));
          const item = createCatalogCard(card, true);
          if (activePlaceDetail?.shop)
            bindShopCard(message, area, item, card, offerList, false);
          else if (
            offerList &&
            !bindOfferDetail(message, area, item, card, true)
          )
            appendCatalogEstimate(item, card);
          nodes.push(item);
        }
        body.replaceChildren(...nodes);
      } else if (visual && characters.length > 240) {
        const initial = characters.slice(0, 240).join("");
        const preview =
          (initial.replace(/\s+\S*$/u, "").trimEnd() || initial) + "…";
        const copy = {
          pt: { expand: "Ler descrição completa", collapse: "Mostrar menos" },
          en: { expand: "Read full description", collapse: "Show less" },
          es: {
            expand: "Leer descripción completa",
            collapse: "Mostrar menos",
          },
          he: { expand: "קרא את התיאור המלא", collapse: "הצג פחות" },
        }[currentLocale()];
        const text = document.createElement("span");
        text.id = ASSISTANT_FLOW_MESSAGE_ID + "-description-content";
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className =
          "md-button md-button--secondary md-place-detail-description-toggle";
        toggle.setAttribute("aria-controls", text.id);
        let expanded = false;
        const renderExpansion = (): void => {
          renderDescriptionText(text, expanded ? description : preview);
          toggle.setAttribute("aria-expanded", String(expanded));
          toggle.textContent = expanded ? copy.collapse : copy.expand;
        };
        toggle.addEventListener("click", () => {
          if (!message.contains(toggle)) return;
          expanded = !expanded;
          renderExpansion();
        });
        renderExpansion();
        body.replaceChildren(text, document.createElement("br"), toggle);
      } else {
        renderDescriptionText(body, description);
      }
      content.push(body);
      if (visual) intro = body;
    }
    if (visual) {
      message.dataset.placeDetailVisual = "true";
      content.splice(
        uniqueTags.length ? 3 : 2,
        0,
        createPlaceDetailMedia(
          document,
          visual.media ?? null,
          visual.placeId ?? "",
          displayLocation.name,
          currentLocale(),
          displayCategory,
        ),
      );
    } else {
      delete message.dataset.placeDetailVisual;
    }
    // A public detail may show its own catalog. Never cross-sell on a beach
    // or turn a product name into a ticket, time or inventory statement.
    const overviewDetail = activePlaceDetail;
    if (
      visual?.placeId &&
      (overviewDetail?.stayOwner || overviewDetail?.dining) &&
      overviewDetail.placeId === visual.placeId &&
      overviewDetail.location === location
    ) {
      const inquiry = stayInquiry(overviewDetail, message, area);
      if (inquiry) content.push(inquiry);
    }
    if (
      visual?.placeId &&
      overviewDetail &&
      overviewDetail.placeId === visual.placeId &&
      overviewDetail.location === location &&
      overviewDetail.locale === currentLocale() &&
      activeStage === "detail" &&
      (overviewDetail.shop?.() ||
        currentOfferSelection(true)?.detail === overviewDetail ||
        displayLocation.category === "nightlife" ||
        displayLocation.category === "restaurants" ||
        (["hotels", "tours", "transport"].includes(displayLocation.category) &&
          currentOfferSelection()?.detail === overviewDetail)) &&
      overviewDetail.commerce
    ) {
      const locale = overviewDetail.locale;
      const sessionsVisible =
        currentOfferSelection(true)?.detail === overviewDetail;
      const offersGranted = activePlaceActionValues.includes(
        "place-action:offers:" + overviewDetail.placeId,
      );
      const offers =
        offersGranted || sessionsVisible
          ? admissionCards(
              currentOfferCatalog(overviewDetail.commerce),
              locale,
              !offersGranted,
            )
          : [];
      const offeredProducts = new Set(offers.map((card) => card.productId));
      const products = activePlaceActionValues.includes(
        "place-action:products:" + overviewDetail.placeId,
      )
        ? publicPlaceCatalogCards(
            "products",
            overviewDetail.commerce,
            locale,
          ).filter((card) => !offeredProducts.has(card.productId))
        : [];
      const cards = [...offers, ...products];
      if (cards.length) {
        const heading = document.createElement("h3");
        // Keep the real rail buttons as the only owners of commercial actions.
        // The shortcuts are optional and belong to this live publication only.
        const storefront =
          offers.length > 0 &&
          (sessionsVisible ||
            currentOfferSelection()?.detail === overviewDetail);
        if (storefront) {
          const copy = {
            pt: ["Informações", "Ofertas", "Experiências", "Produtos"],
            en: ["Information", "Offers", "Experiences", "Products"],
            es: ["Información", "Ofertas", "Experiencias", "Productos"],
            he: ["מידע", "הצעות", "חוויות", "מוצרים"],
          } as const;
          const [infoLabel, offerLabel, experienceLabel, productLabel] =
            copy[locale];
          const links = document.createElement("div");
          links.className = "md-place-catalog-links";
          links.setAttribute("role", "group");
          links.setAttribute("aria-label", displayLocation.name);
          const shortcut = (key: string, label: string) => {
            const link = document.createElement("button");
            link.type = "button";
            link.dataset.section = key;
            link.textContent = label;
            links.appendChild(link);
            return link;
          };
          if (intro) {
            const descriptionNode = intro;
            descriptionNode.hidden = true;
            descriptionNode.id = ASSISTANT_FLOW_MESSAGE_ID + "-intro";
            const info = shortcut("info", infoLabel);
            info.setAttribute("aria-controls", descriptionNode.id);
            info.setAttribute("aria-expanded", "false");
            info.addEventListener("click", () => {
              descriptionNode.hidden = !descriptionNode.hidden;
              info.setAttribute(
                "aria-expanded",
                String(!descriptionNode.hidden),
              );
            });
          }
          const addSection = (
            kind: "offers" | "products",
            label: string,
            scheduled = false,
          ) => {
            const value = "place-action:" + kind + ":" + overviewDetail.placeId;
            if (!scheduled && !activePlaceActionValues.includes(value)) return;
            // The third visual slot keeps the existing star. Its schedule
            // is a filtered view of published offers, never a product guess.
            const link = shortcut(scheduled ? "products" : kind, label);
            if (scheduled) link.className = "md-place-catalog-schedule-tab";
            link.addEventListener("click", () => {
              if (
                !message.contains(link) ||
                currentOfferSelection(scheduled)?.detail !== overviewDetail ||
                !currentOfferCatalog(overviewDetail.commerce)?.offers.length
              )
                return;
              link.focus({ preventScroll: true });
              handlePlaceAction(
                value,
                undefined,
                undefined,
                scheduled ? label : undefined,
              );
            });
          };
          addSection("offers", offerLabel);
          if (sessionsVisible && refreshAdmissions().length)
            addSection("offers", experienceLabel, true);
          else if (products.length) addSection("products", productLabel);
          const leading: HTMLElement[] = [];
          const summary = overviewDetail.shortDescription;
          if (intro && summary && summary !== overviewDetail.description) {
            const lead = document.createElement("p");
            lead.className = "md-place-lead";
            lead.dir = "auto";
            lead.textContent = summary;
            leading.push(lead);
          }
          content.splice(
            intro ? content.indexOf(intro) : content.length,
            0,
            ...leading,
            links,
          );
        }
        const section = document.createElement("section");
        section.className = "md-place-catalog-overview";
        heading.className = "md-place-catalog-heading";
        heading.textContent = !offers.length
          ? {
              pt: "Produtos",
              en: "Products",
              es: "Productos",
              he: "מוצרים",
            }[locale]
          : storefront && products.length === 0
            ? {
                pt: "Ofertas em destaque",
                en: "Featured offers",
                es: "Ofertas destacadas",
                he: "הצעות מובילות",
              }[locale]
            : {
                pt: "Produtos e ofertas",
                en: "Products and offers",
                es: "Productos y ofertas",
                he: "מוצרים והצעות",
              }[locale];
        if (overviewDetail.shop) {
          heading.textContent = {
            pt: "Vitrine",
            en: "Shop window",
            es: "Vitrina",
            he: "חלון ראווה",
          }[locale];
          Object.assign(heading.style, {
            color: "#402619",
            fontFamily: "Georgia,serif",
          });
        }
        section.appendChild(heading);
        // A single item needs neither a scroll target nor a truncated row.
        const track =
          cards.length > 1 ? document.createElement("div") : section;
        if (track !== section) {
          track.className = "md-place-catalog-track";
          track.setAttribute("role", "region");
          track.setAttribute("aria-label", heading.textContent);
          section.appendChild(track);
        }
        for (const card of cards) {
          const item = createCatalogCard(
            overviewDetail.shop ? { ...card, description: "" } : card,
            false,
          );
          if (overviewDetail.shop)
            bindShopCard(
              message,
              area,
              item,
              card,
              offers.includes(card),
              true,
            );
          else if (offers.includes(card)) {
            bindOfferDetail(message, area, item, card);
            overviewOfferEnds.set(item, catalogDeadline(card));
          }
          track.appendChild(item);
        }
        if (
          track !== section &&
          offers.length &&
          overviewDetail.pricedOffers &&
          overviewDetail.revisionId
        ) {
          const action = "place-action:offers:" + overviewDetail.placeId;
          const controls = document.createElement("div");
          controls.className = "md-place-catalog-action";
          controls.hidden = true;
          const all = document.createElement("button");
          all.type = "button";
          all.className =
            "md-button md-button--secondary md-place-catalog-view-all";
          all.textContent = {
            pt: "Ver todas",
            en: "View all",
            es: "Ver todas",
            he: "הצגת כל ההצעות",
          }[locale];
          all.addEventListener("click", () => {
            if (
              controls.hidden ||
              track.clientWidth <= 0 ||
              track.scrollWidth <= track.clientWidth ||
              !message.contains(all) ||
              !ownsVisiblePresentation() ||
              !canonicalPlaceRuntimeAvailable() ||
              readActivePlaceDetail(action) !== overviewDetail ||
              !activePlaceActionValues.includes(action)
            )
              return;
            all.focus({ preventScroll: true });
            handlePlaceAction(action);
          });
          controls.appendChild(all);
          if (storefront) {
            const advance = document.createElement("button");
            advance.type = "button";
            advance.className = "md-place-catalog-advance";
            advance.setAttribute(
              "aria-label",
              {
                pt: "Avançar destaques",
                en: "Next highlights",
                es: "Avanzar destacados",
                he: "מעבר לפריטים הבאים",
              }[locale],
            );
            advance.textContent = locale === "he" ? "‹" : "›";
            advance.addEventListener("click", () => {
              if (controls.hidden || !message.contains(advance)) return;
              const end =
                Math.abs(track.scrollLeft) + track.clientWidth >=
                track.scrollWidth - 1;
              const width =
                track.firstElementChild?.getBoundingClientRect().width ??
                track.clientWidth;
              track.scrollLeft = end
                ? 0
                : track.scrollLeft + (locale === "he" ? -width : width);
            });
            controls.appendChild(advance);
          }
          section.appendChild(controls);
        }
        content.push(section);
      }
    }
    if (
      visual?.placeId &&
      overviewDetail?.placeId === visual.placeId &&
      overviewDetail.location === location &&
      overviewDetail.locale === currentLocale() &&
      overviewDetail.visitLines?.length
    ) {
      const visit = document.createElement("details");
      visit.className = "md-place-visit";
      const summary = document.createElement("summary");
      summary.textContent = overviewDetail.dining?.hours.size
        ? {
            pt: "Horários e localização",
            en: "Hours and location",
            es: "Horarios y ubicación",
            he: "שעות פתיחה ומיקום",
          }[overviewDetail.locale]
        : {
            pt: "Informações para a visita",
            en: "Plan your visit",
            es: "Prepara tu visita",
            he: "מידע לביקור",
          }[overviewDetail.locale];
      visit.appendChild(summary);
      for (const line of overviewDetail.visitLines) {
        const row = document.createElement("p");
        row.dir = "auto";
        row.textContent = line;
        visit.appendChild(row);
      }
      content.push(visit);
    }
    if (visual) {
      const secondary = document.createElement("div");
      secondary.className = "md-place-detail-secondary-actions";
      content.push(secondary);
    }
    if (contextualCopy) content.push(contextualCopy);
    message.replaceChildren(...content);
    message.classList.remove("hidden");
    message.setAttribute("aria-hidden", "false");
    layoutPremiumDetailActions();
    // The shell anchors a new rich detail once and preserves subsequent reading.
    if (!visual) area.scrollTop = area.scrollHeight;
    requestAssistantOpen(document);
    if (visual) observeCatalogTrack(message);
  };

  const renderFlow = <
    T extends Readonly<{
      label: string;
      value: string;
      action?: string;
      location?: ExploreMapLocation;
      tourId?: string;
    }>,
  >(
    text: string,
    options: readonly T[],
    onSelect: (option: T) => void,
    content?: HTMLElement,
    statusOverride?: "loading" | "ready" | "empty" | "error",
    statusTextOverride?: string,
  ): HTMLButtonElement | null => {
    restoreCurrentFlow = () => {
      renderFlow(
        text,
        options,
        onSelect,
        content,
        statusOverride,
        statusTextOverride,
      );
    };
    const area = assistantMessagesArea(document);
    if (!area) return null;

    document.getElementById(ASSISTANT_FLOW_RESULTS_ID)?.remove();
    hideMainMenu();

    let message = document.getElementById(ASSISTANT_FLOW_MESSAGE_ID);
    if (!(message instanceof HTMLElement)) {
      message = document.createElement("div");
      message.id = ASSISTANT_FLOW_MESSAGE_ID;
      area.appendChild(message);
    }
    message.className = "message assistant";
    message.dataset.messageType = "category-flow";
    message.dataset.category = activeCategory?.value ?? "";
    if (content) {
      message.dataset.preserveContent = "true";
      message.replaceChildren(content);
    } else {
      delete message.dataset.preserveContent;
      message.textContent = text;
    }
    message.classList.remove("hidden");
    message.setAttribute("aria-hidden", "false");

    const container = document.createElement("div");
    container.id = ASSISTANT_FLOW_RESULTS_ID;
    container.className = "assistant-options assistant-category-results";
    // The contextual rail owns these actions; never paint its source as a second row.
    container.hidden = activeStage === "filters" || activeStage === "places";
    container.dataset.category = activeCategory?.value ?? "";
    container.dataset.stage = activeStage;
    container.setAttribute("role", "group");
    container.setAttribute("aria-label", text);

    for (const option of options) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "assistant-option-btn assistant-flow-option";
      button.textContent = option.label;
      button.dataset.value = option.value;
      button.dataset.exploreAction = option.action ?? "location";
      if (option.location) {
        button.dataset.locationName = option.location.name;
        button.dataset.locationCategory = option.location.category;
        button.dataset.locationSource =
          "source" in option.location ? option.location.source : "catalog";
        if ("placeId" in option.location && option.location.placeId)
          button.dataset.canonicalPlaceId = option.location.placeId;
      }
      if (option.tourId) button.dataset.tourId = option.tourId;
      button.addEventListener("click", (event) => {
        event.stopImmediatePropagation();
        if (button.isConnected) onSelect(option);
      });
      container.appendChild(button);
    }

    area.appendChild(container);
    area.scrollTop = area.scrollHeight;

    let contextualFirst: HTMLButtonElement | null = null;
    if (activeStage === "filters" || activeStage === "places") {
      container.classList.add("md-contextual-rail-source");
      container.setAttribute("aria-hidden", "true");
      container.setAttribute("inert", "");
      contextualFirst = renderContextualRail(
        activeStage,
        text,
        options,
        onSelect,
      );
    } else if (exploreFlowBottomSheet && activeStage === "tour") {
      exploreFlowBottomSheet.show({
        kind: "tour",
        accessibleLabel: text,
        source: container,
        messageSource: message,
        status: statusOverride ?? (options.length === 0 ? "empty" : "ready"),
        ...(statusTextOverride ? { statusText: statusTextOverride } : {}),
        ...(content ? { content } : {}),
        onDismiss() {
          const exitOption = options.find(
            (option) =>
              option.value === "__tour_exit__" ||
              option.value === "__tour_cancel__",
          );
          if (exitOption) {
            onSelect(exitOption);
            return;
          }
          backToMenu();
        },
      });
    }

    return (
      contextualFirst ??
      container.querySelector<HTMLButtonElement>(".assistant-flow-option")
    );
  };

  // A failed query stays recoverable in the surface that owns the journey: the
  // rail shows the plain "could not load" sentence plus a retry that repeats the
  // very same request, so filters, dataset and camera are never restarted.
  const showMapFailure = (retry: () => void): void => {
    if (activeStage !== "filters" && activeStage !== "places") return;
    const locale = currentLocale();
    const failureText = getV1ExploreLabel("loadFailed", locale);
    renderFlow(
      failureText,
      [
        {
          label: `↻ ${getV1ExploreLabel("retry", locale)}`,
          value: "__explore_retry__",
          action: "retry" as const,
        },
      ],
      (option) => {
        if (option.action === "retry") retry();
      },
    );
    exploreFlowBottomSheet?.setStatus("error", failureText, retry);
  };
  exploreFlowBottomSheet = installExploreFlowBottomSheet({ document });

  const resetCategoryTriggerState = (): void => {
    if (!activeCategoryButton) return;
    activeCategoryButton.setAttribute("aria-expanded", "false");
    activeCategoryButton.setAttribute("aria-pressed", "false");
  };

  const backToMenu = (restoreFocus = true): void => {
    viewportRestorer.cancel();
    const returningFromDetail = activeStage === "detail";
    interactionGeneration += 1;
    datasetGeneration += 1;
    markerRegistry.clear();
    closeMarkerList = undefined;
    refreshMarkerList = undefined;
    returnToMarkerList = undefined;
    restoreCurrentFlow = undefined;
    const previousCategoryValue = activeCategory?.value;
    const previousExternalOwnership = externalTourOwnsMap;
    externalTourOwnsMap = false;
    const retainedLocations =
      activeStage === "tour" || previousExternalOwnership
        ? Object.freeze([])
        : visibleLocations;
    if (retainedLocations.length === 0) {
      datasetGeometryGeneration += 1;
      clearDatasetGeometry();
    }
    if (previousExternalOwnership && activeStage !== "tour")
      clearTourPresentation(document);
    const retainedCategory = datasetCategory;
    if (activeStage === "tour") {
      immersiveTourController?.destroy();
      clearTourPresentation(document);
      if (geospatialEngine?.initialized) {
        void replaceMarkersSerial([]).catch(() => undefined);
      }
    }
    removeAssistantFlowResults(document);
    exploreFlowBottomSheet?.hide();
    resetCategoryTriggerState();
    activeCategory = undefined;
    activeCategoryButton = undefined;
    activePlace = undefined;
    activePlaceLocation = undefined;
    activePlaceActionValues = Object.freeze([]);
    activeSearchQuery = "";
    activeStage = "menu";
    visibleLocations = retainedLocations;
    activeMarkerMembers = undefined;
    retainedMenuContext = retainedLocations.length > 0;
    syncLocationCounts();
    if (retainedLocations.length > 0) {
      void renderLocationsOnMap(
        retainedLocations,
        retainedCategory,
        false,
        true,
        datasetCriteria,
        returningFromDetail ? markerReturn : undefined,
      );
    } else {
      void replaceMarkersSerial([]).catch(() => undefined);
      updateMapState(0);
    }
    markerReturn = undefined;
    if (returningFromDetail) void placeCamera.restore(markerQueue);
    placeReturnLocations = Object.freeze([]);
    placeReturnCriteria = Object.freeze([]);
    placeReturnMessage = "";
    placeReturnIsSearch = false;
    refreshSearchPage = undefined;
    clearExploreRuntimeStatus();
    showMainMenu();
    updateMapState(
      Number(document.getElementById("map")?.dataset.mapMarkerCount ?? "0"),
      undefined,
    );
    restoreCategoryRail();
    emitStateChange();
    void loadHybridGlobalMarkers();
    if (restoreFocus && previousCategoryValue) {
      contextualRailScroll
        ?.querySelector<HTMLButtonElement>(
          `[data-assistant-category="${previousCategoryValue}"]`,
        )
        ?.focus();
    }
  };

  const shareActivePlace = (): void => {
    const location = activePlaceLocation;
    const view = document.defaultView;
    if (!location || !view) return;

    const detail = activePlaceDetail;
    const published =
      detail &&
      detail.location === location &&
      detail.locale === currentLocale() &&
      detail.revisionId &&
      detail.publishedLocation?.source === "canonical" &&
      detail.publishedLocation.placeId === detail.placeId &&
      detail.publishedLocation.destinationId === scope?.destinationId &&
      canonicalPlaceRuntimeAvailable()
        ? detail.publishedLocation
        : undefined;
    const place = published ?? location;
    const shareText = [place.name, place.area].filter(Boolean).join(" · ");
    const shareUrl = publicPlaceShareUrl(view.location.href, published);
    const navigator = view.navigator as Navigator & {
      share?: (data: ShareData) => Promise<void>;
      clipboard?: Clipboard;
    };

    void (async () => {
      try {
        if (navigator.share) {
          await navigator.share({
            title: place.name,
            text: shareText,
            ...(shareUrl ? { url: shareUrl } : {}),
          });
          return;
        }
        if (navigator.clipboard && shareUrl) {
          await navigator.clipboard.writeText(
            [shareText, shareUrl].filter(Boolean).join("\n"),
          );
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError")
          return;
      }
    })();
  };

  const readActivePlaceDetail = (value: string) => {
    if (
      activeStage !== "detail" ||
      !activePlaceDetail ||
      (activePlaceDetail.shop &&
        (value.startsWith("place-action:offers:") ||
          value.startsWith("place-action:products:")) &&
        !activePlaceDetail.shop()) ||
      activePlaceDetail.location !== activePlaceLocation ||
      activePlaceDetail.locale !== currentLocale() ||
      (value.startsWith("place-action:info:") &&
        !activePlaceDetail.description.trim()) ||
      ![
        `place-action:info:${activePlaceDetail.placeId}`,
        `place-action:photos:${activePlaceDetail.placeId}`,
        `place-action:menu:${activePlaceDetail.placeId}`,
        `place-action:products:${activePlaceDetail.placeId}`,
        `place-action:offers:${activePlaceDetail.placeId}`,
      ].includes(value)
    ) {
      return undefined;
    }
    return activePlaceDetail;
  };

  let shopEpoch = 0;
  let admissionOwner: AdmissionPreviewOwner | undefined;
  let ticketModules: Readonly<Record<string, boolean>> | undefined;
  // Morro uses the legacy URL, but only a live owner can authorize this view.
  const currentOfferSelection = (admissionOnly = false) => {
    const page = document.documentElement.dataset;
    const detail = activePlaceDetail;
    const row = detail?.publishedLocation;
    if (
      !detail?.revisionId ||
      !row ||
      (detail.shop && !detail.shop()) ||
      (detail.tourOwner && detail.tourOwner !== stayOwner) ||
      (admissionOnly
        ? !detail.admission ||
          detail.admission.closed ||
          detail.admission.owner !== admissionOwner
        : !detail.pricedOffers)
    )
      return;
    const action = "place-action:offers:" + detail.placeId;
    if (
      destroyed ||
      !canonicalPlaceRuntimeAvailable() ||
      !row.destinationId ||
      row.destinationId !== scope?.destinationId ||
      page.destinationId !== row.destinationId ||
      page.destinationState === "unavailable" ||
      page.destinationSource !== "destination-owner" ||
      ticketModules?.map !== true ||
      ticketModules.marketplace !== true ||
      (admissionOnly && ticketModules.payments !== false) ||
      !ownsVisiblePresentation() ||
      row.source !== "canonical" ||
      row.placeId !== detail.placeId ||
      typeof row.businessId !== "string" ||
      !row.businessId.trim() ||
      !inScope(row, scope) ||
      !("placeId" in detail.location) ||
      detail.location.placeId !== row.placeId ||
      ("businessId" in detail.location &&
        detail.location.businessId !== row.businessId) ||
      readActivePlaceDetail(action) !== detail ||
      (!admissionOnly && !activePlaceActionValues.includes(action))
    )
      return;
    return { detail, row, action };
  };
  const clearAdmissions = () => {
    const state = activePlaceDetail?.admission;
    if (!state) return;
    state.closed = true;
    state.dispose?.();
    state.quantities.clear();
    if (state.review && state.review === lastEstimate?.controller) {
      lastEstimate = undefined;
      state.review.abort();
    }
    for (const control of state.controls.keys()) control.remove();
    state.controls.clear();
    state.repaint?.();
  };

  const refreshAdmissions = () => {
    const state = currentOfferSelection(true)?.detail.admission;
    return state
      ? publishedAdmissionSessions(state.publication, state.owner)
      : [];
  };

  // A card represents a product and subtype, not the earliest expiring lot.
  const catalogDeadline = (card: PublicCatalogCard) => {
    const offer = activePlaceDetail?.commerce?.offers.find(
      (row) => row.id === card.id && row.productId === card.productId,
    );
    if (!offer?.admission)
      return offer?.salesEndsAt ? Date.parse(offer.salesEndsAt) : Infinity;
    return refreshAdmissions().reduce(
      (last, s) =>
        s.offer.productId === offer.productId &&
        s.subtype === offer.admission?.subtype
          ? Math.max(
              last,
              Math.min(
                s.start,
                s.offer.salesEndsAt
                  ? Date.parse(s.offer.salesEndsAt)
                  : Infinity,
              ),
            )
          : last,
      0,
    );
  };

  // A single deadline per open publication. Navigating within the sheet
  // preserves the exact offer references, never a hold or a quoted price.
  const watchAdmissions = () => {
    const state = currentOfferSelection(true)?.detail.admission;
    if (!state || state.dispose) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reconcile = () => {
      clearTimeout(timer);
      if (activePlaceDetail?.admission !== state) return state.dispose?.();
      if (!currentOfferSelection(true)) return clearAdmissions();
      const sessions = refreshAdmissions();
      for (const [button, offer] of state.controls) {
        if (
          !sessions.some(
            (s) =>
              s.price &&
              s.offer.productId === offer.productId &&
              s.subtype === offer.admission?.subtype,
          )
        ) {
          if (document.activeElement === button)
            document
              .getElementById(ASSISTANT_FLOW_MESSAGE_ID)
              ?.focus({ preventScroll: true });
          const label = button.parentElement?.querySelector<HTMLElement>(
            ".md-place-catalog-schedule",
          );
          if (label)
            label.textContent = {
              pt: "Indisponível",
              en: "Unavailable",
              es: "No disponible",
              he: "לא זמין",
            }[currentLocale()];
          button.remove();
          state.controls.delete(button);
        }
      }
      if (
        state.quantities.size &&
        !previewAdmissionCart(state.publication, state.owner, state.quantities)
      )
        state.quantities.clear();
      discardStaleEstimate();
      state.repaint?.();
      let deadline = Infinity;
      for (const session of sessions) {
        if (session.expiresAt)
          deadline = Math.min(deadline, Date.parse(session.expiresAt));
      }
      if (Number.isFinite(deadline))
        timer = setTimeout(reconcile, Math.max(1, deadline - Date.now()));
    };
    const leave = () => {
      if (state === activePlaceDetail?.admission) clearAdmissions();
    };
    state.dispose = () => {
      clearTimeout(timer);
      document.removeEventListener?.("visibilitychange", reconcile);
      document.defaultView?.removeEventListener?.("pagehide", leave);
    };
    document.addEventListener("visibilitychange", reconcile);
    document.defaultView?.addEventListener?.("pagehide", leave);
    reconcile();
  };

  // Show one entry per actual product and subtype, not one per ticket lot.
  // Non-admission cards keep the original public Offers action and display.
  const admissionCards = (
    catalog: PublicPlaceCommerceProjection | null | undefined,
    locale: AssistantLocale,
    onlySessions = false,
  ) => {
    const sessions = refreshAdmissions();
    const state = activePlaceDetail?.admission;
    const seen = new Set<string>();
    const cards: PublicCatalogCard[] = [];
    for (const card of publicPlaceCatalogCards("offers", catalog, locale)) {
      const offer = catalog?.offers.find((row) => row.id === card.id);
      if (!offer?.admission) {
        const clock = activePlaceDetail?.tourOwner?.clock;
        if (clock && offer) {
          const start = Date.parse(offer.experienceStartsAt ?? "");
          const end = Date.parse(offer.experienceEndsAt ?? "");
          const when = new Intl.DateTimeFormat(locale, {
            timeZone: clock.resolvedOptions().timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
          });
          const scheduleLabel =
            start > Date.now()
              ? end > start
                ? when.formatRange(start, end)
                : when.format(start)
              : {
                  pt: "Horário a confirmar",
                  en: "Time to be confirmed",
                  es: "Horario por confirmar",
                  he: "השעה טרם אושרה",
                }[locale];
          if (!onlySessions) cards.push({ ...card, scheduleLabel });
          continue;
        }
        if (!onlySessions) cards.push(card);
        continue;
      }
      const session = sessions.find((s) => s.offer === offer);
      if (!session || !state) continue;
      const key = JSON.stringify([offer.productId, session.subtype]);
      if (seen.has(key)) continue;
      seen.add(key);
      const group = sessions.filter(
        (s) =>
          s.offer.productId === offer.productId &&
          s.subtype === session.subtype,
      );
      const first = group.find((s) => s.price) ?? session;
      const product = catalog?.products?.find((p) => p.id === offer.productId);
      const when = new Intl.DateTimeFormat(locale, {
        timeZone: state.owner.timezone,
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
      const scheduleLabel = group.every((s) => s.availability === "sold_out")
        ? { pt: "Esgotado", en: "Sold out", es: "Agotado", he: "אזל" }[locale]
        : !first.price
          ? {
              pt: "Indisponível",
              en: "Unavailable",
              es: "No disponible",
              he: "לא זמין",
            }[locale]
          : group.every((s) => s.start === first.start)
            ? when.format(first.start)
            : {
                pt: "Ver datas",
                en: "View dates",
                es: "Ver fechas",
                he: "צפייה בתאריכים",
              }[locale];
      cards.push({
        id: first.offer.id,
        productId: offer.productId,
        name:
          group.length > 1 && product?.name ? product.name : first.offer.name,
        description:
          group.length > 1
            ? (product?.description ?? "")
            : first.offer.description,
        priceLabel: "",
        scheduleLabel,
      });
    }
    return cards;
  };

  // Check identity against the entire publication before dropping expired rows.
  const currentOfferCatalog = (
    commerce: PublicPlaceCommerceProjection | null | undefined,
  ) => {
    if (!commerce) return commerce;
    const now = Date.now();
    const offers = commerce.offers.filter(
      (offer) =>
        typeof offer.id === "string" &&
        offer.id.trim() &&
        typeof offer.productId === "string" &&
        offer.productId.trim() &&
        commerce.offers.filter((o) => o.id === offer.id).length === 1 &&
        commerce.products?.filter((p) => p.id === offer.productId).length ===
          1 &&
        (offer.salesEndsAt === null || Date.parse(offer.salesEndsAt) > now),
    );
    return { ...commerce, offers };
  };
  const openCurrentOffers = (): boolean => {
    const selection = currentOfferSelection();
    if (
      !selection ||
      !currentOfferCatalog(selection.detail.commerce)?.offers.length
    )
      return false;
    handlePlaceAction(selection.action);
    return true;
  };
  const canOpenTicketing = (value: string): boolean => {
    const detail = activePlaceDetail;
    const row = detail?.publishedLocation;
    const page = document.documentElement.dataset;
    return Boolean(
      !destroyed &&
      activeStage === "detail" &&
      ownsVisiblePresentation() &&
      detail?.location === activePlaceLocation &&
      detail?.locale === currentLocale() &&
      detail?.revisionId &&
      detail.ticketValue === value &&
      activePlaceActionValues.includes(value) &&
      row?.source === "canonical" &&
      row.businessId &&
      row.placeId === detail.placeId &&
      row.destinationId === scope?.destinationId &&
      scope === morroScope &&
      page.destinationState !== "unavailable" &&
      page.destinationSource === "destination-owner" &&
      page.destinationId === row.destinationId &&
      ticketModules?.marketplace === true &&
      ticketModules.booking === true &&
      ticketModules.payments === true,
    );
  };

  const handlePlaceAction = (
    value: string,
    inputPhotoAction?: object,
    onPhotoPresented?: (presented: boolean) => void,
    scheduleTitle?: string,
  ): void => {
    if (destroyed || activeStage !== "detail") return onPhotoPresented?.(false);
    if (!ownsVisiblePresentation()) {
      // An explicit request for the currently authorized public information
      // may open the closed panel; a stale rail, commercial action or callback
      // may not. Start a fresh presentation before scheduling any CSS work.
      if (
        isDetailSurfaceVisible() ||
        !value.startsWith("place-action:info:") ||
        !readActivePlaceDetail(value) ||
        !activePlaceActionValues.includes(value)
      )
        return;
      ensureDetailLifecycle();
      lifecycleTicket = detailLifecycle?.begin();
      requestAssistantOpen(document);
      if (!ownsVisiblePresentation()) return;
    }
    if (value.startsWith("whatsapp:")) {
      const detail = activePlaceDetail;
      const authorization = detail?.contactAuthorization;
      const surface = document.getElementById("assistant-messages");
      if (
        !destroyed &&
        activeStage === "detail" &&
        detail &&
        detail.location === activePlaceLocation &&
        detail.locale === currentLocale() &&
        (!detail.shop || detail.shopContactContext?.()) &&
        (!detail.tourOwner ||
          (detail.tourOwner === stayOwner &&
            document.documentElement.dataset.destinationId === stayOwner.id &&
            document.documentElement.dataset.destinationSource ===
              "destination-owner" &&
            document.documentElement.dataset.destinationState !==
              "unavailable")) &&
        authorization?.value === value &&
        activePlaceActionValues.includes(value) &&
        surface?.getAttribute("aria-hidden") !== "true" &&
        surface?.hidden !== true
      ) {
        document.defaultView?.open(
          authorization.url,
          "_blank",
          "noopener,noreferrer",
        );
      }
      return;
    }
    const scopedSchedule =
      !!scheduleTitle &&
      value === "place-action:offers:" + activePlaceDetail?.placeId &&
      !!currentOfferSelection(true) &&
      refreshAdmissions().length > 0;
    if (
      value.startsWith("place-action:") &&
      !activePlaceActionValues.includes(value) &&
      !scopedSchedule
    )
      return onPhotoPresented?.(false);
    placeDetailStyles.cancel();
    // A newer action also cancels selection work still waiting for the map.
    getAssistantConversationOrchestrator(document).issueSequence();
    if (value.startsWith("place-action:share:")) {
      const location = activePlaceLocation;
      if (
        activeStage === "detail" &&
        location &&
        "source" in location &&
        location.source === "canonical" &&
        "placeId" in location &&
        value === `place-action:share:${location.placeId}` &&
        activePlaceActionValues.includes(value)
      ) {
        shareActivePlace();
      }
      return;
    }
    if (
      ["info", "photos", "menu", "products", "offers"].some((kind) =>
        value.startsWith(`place-action:${kind}:`),
      )
    ) {
      const detail = readActivePlaceDetail(value);
      const authorized = () =>
        scheduleTitle
          ? !!detail &&
            value === "place-action:offers:" + detail.placeId &&
            currentOfferSelection(true)?.detail === detail &&
            refreshAdmissions().length > 0
          : activePlaceActionValues.includes(value);
      if (detail && authorized()) {
        const kind = value.split(":")[1];
        if (kind === "info" && !detail.description.trim()) return;
        // All accepted detail views supersede a pending catalog command.
        catalogCommandGeneration += 1;
        const photoCount =
          kind === "photos"
            ? resolvePlaceDetailGallery(
                detail.media,
                detail.placeId,
                detail.location.name,
              ).length
            : 0;
        const conversation = getAssistantConversationOrchestrator(document);
        // Repeating an explicit action still supersedes a pending answer,
        // even when the conversation deduplicates the unchanged details turn.
        const detailSequence = conversation.issueSequence();
        const assistantWasHidden =
          document
            .getElementById("assistant-messages")
            ?.getAttribute("aria-hidden") === "true";
        const present = (): void => {
          if (
            !ownsVisiblePresentation() ||
            !conversation.isCurrentSequence(detailSequence) ||
            readActivePlaceDetail(value) !== detail ||
            !authorized() ||
            (!assistantWasHidden &&
              document
                .getElementById("assistant-messages")
                ?.getAttribute("aria-hidden") === "true")
          )
            return onPhotoPresented?.(false);
          const area = assistantMessagesArea(document);
          const message = document.getElementById(ASSISTANT_FLOW_MESSAGE_ID);
          const generation = interactionGeneration;
          const isSection = kind !== "info";
          const focused = document.activeElement;
          const fromOverview =
            isSection &&
            focused instanceof HTMLElement &&
            ((kind === "offers" &&
              focused.matches(".md-place-catalog-view-all")) ||
              ((focused.dataset.section === kind ||
                (scheduleTitle &&
                  focused.matches(".md-place-catalog-schedule-tab"))) &&
                message?.contains(focused) === true));
          const openedFromAction =
            fromOverview ||
            (isSection &&
              focused instanceof HTMLElement &&
              focused.dataset.contextRailOption === "true" &&
              focused.dataset.value === value);
          const current = (): PlaceSectionContext | null => {
            if (
              destroyed ||
              activeStage !== "detail" ||
              activePlaceDetail !== detail ||
              activePlaceLocation !== detail.location ||
              currentLocale() !== detail.locale ||
              interactionGeneration !== generation ||
              !ownsVisiblePresentation() ||
              !area ||
              !(message instanceof HTMLElement) ||
              assistantMessagesArea(document) !== area ||
              document.getElementById(ASSISTANT_FLOW_MESSAGE_ID) !== message ||
              !message.isConnected ||
              !area.contains(message) ||
              message.dataset.placeId !== detail.placeId ||
              area.getAttribute("aria-hidden") === "true"
            )
              return null;
            return {
              placeId: detail.placeId,
              revisionId: detail.revisionId ?? "",
              locale: detail.locale,
              generation,
              detail,
              message,
              area,
            };
          };
          const context = isSection ? current() : null;
          const overviewTrack = context?.message.querySelector<HTMLElement>(
            ".md-place-catalog-track",
          );
          const overviewLeft = overviewTrack?.scrollLeft;
          const initialPhoto =
            kind === "photos"
              ? context?.message
                  .querySelector(".md-place-detail-image")
                  ?.getAttribute("src")
              : null;
          const prior = sectionOrigins.get(detail);
          const origin = context
            ? (capturePlaceSectionOrigin(context) ??
              (prior &&
              prior.context.generation === generation &&
              prior.context.message === message &&
              prior.context.area === area &&
              prior.context.revisionId === context.revisionId &&
              prior.context.locale === context.locale
                ? prior
                : null))
            : null;
          if (origin) sectionOrigins.set(detail, origin);
          else sectionOrigins.delete(detail);
          const catalog =
            kind === "offers"
              ? currentOfferCatalog(detail.commerce)
              : detail.commerce;
          const offers =
            kind === "offers"
              ? admissionCards(catalog, detail.locale, !!scheduleTitle)
              : undefined;
          if (scheduleTitle && !offers?.length) return;
          const sectionText =
            kind === "photos"
              ? photosCopy(
                  detail.locale,
                  photoCount ? "resolved" : "unavailable",
                  detail.location.name,
                  photoCount,
                )
              : kind === "menu" || kind === "products" || kind === "offers"
                ? publicPlaceCatalogText(
                    kind,
                    offers && catalog
                      ? {
                          ...catalog,
                          offers: catalog.offers.filter((o) =>
                            offers.some((c) => c.id === o.id),
                          ),
                        }
                      : catalog,
                    detail.locale,
                  )
                : detail.description;
          const description =
            offers?.length && (detail.admission || detail.tourOwner)
              ? [
                  scheduleTitle ?? sectionText.split("\n")[0],
                  ...offers.map((c) =>
                    [c.name, c.priceLabel, c.scheduleLabel, c.description]
                      .filter(Boolean)
                      .join(" — "),
                  ),
                ].join("\n")
              : sectionText;
          const turn = conversation.transition({
            cause: "place_details",
            messageKey: "place_details",
            intent: "place_info",
            userAction: value,
            source: "explore-place-details",
            place: detail.location.name,
            category: detail.location.category,
            mapContext: {
              mode: "detail",
              activeCategory: detail.location.category,
              selectedPlaceId: detail.placeId,
            },
            entities: { placeId: detail.placeId },
            renderedText: description,
            priority: "explicit",
          });
          renderPlaceDetailMessage(
            detail.location,
            detail.categoryLabel,
            turn.renderedText,
            turn,
            kind === "info"
              ? { placeId: detail.placeId, media: detail.media ?? null }
              : undefined,
            kind === "products" || kind === "offers"
              ? (offers ??
                  publicPlaceCatalogCards(kind, catalog, detail.locale))
              : undefined,
            kind === "offers",
          );
          if (isSection && current() && message instanceof HTMLElement) {
            if (kind === "photos") {
              // Use the authorized public media, never the legacy name lookup.
              // Do not mark this section as the overview: its nodes must not
              // overwrite the captured overview on a later section change.
              message.appendChild(
                createPlaceDetailMedia(
                  document,
                  detail.media,
                  detail.placeId,
                  detail.location.name,
                  detail.locale,
                  detail.categoryLabel,
                  initialPhoto,
                ),
              );
            }
            const button = document.createElement("button");
            button.type = "button";
            button.className =
              "md-button md-button--secondary md-place-section-return";
            button.textContent = {
              pt: "Voltar ao local",
              en: "Back to place",
              es: "Volver al lugar",
              he: "חזרה למקום",
            }[detail.locale];
            message.appendChild(button);
            if (openedFromAction) {
              message.tabIndex = -1;
              message.focus({ preventScroll: true });
            }
            const sequence = conversation.observability().asyncSequence;
            if (openedFromAction) {
              // The shell's message observer scrolls to the latest chat line.
              // Start this list at the first item only if it still owns the turn.
              queueMicrotask(() => {
                const view = current();
                if (
                  view?.message.contains(button) &&
                  view.message.dataset.conversationTurnId === turn.id &&
                  conversation.isCurrentSequence(sequence)
                )
                  view.area.scrollTo({ top: 0, behavior: "instant" });
              });
            }
            const section = { turnId: turn.id, sequence, button };
            const overview = (
              saved?: NonNullable<ReturnType<typeof capturePlaceSectionOrigin>>,
            ): void => {
              sectionOrigins.delete(detail);
              const next = conversation.transition({
                cause: "place_details",
                messageKey: "place_details",
                intent: "place_info",
                userAction: "place-section-return",
                source: "explore-place-details",
                place: detail.location.name,
                category: detail.location.category,
                mapContext: {
                  mode: "detail",
                  activeCategory: detail.location.category,
                  selectedPlaceId: detail.placeId,
                },
                entities: { placeId: detail.placeId },
                renderedText: detail.description,
                priority: "explicit",
              });
              renderPlaceDetailMessage(
                detail.location,
                detail.categoryLabel,
                next.renderedText,
                next,
                {
                  placeId: detail.placeId,
                  media: detail.media ?? null,
                  ...(saved ? { restore: saved } : {}),
                },
              );
              document.dispatchEvent(
                new CustomEvent("morro:assistant-place-details-presented", {
                  detail: { turnId: next.id },
                }),
              );
              if (message.isConnected) {
                message.tabIndex = -1;
                message.focus({ preventScroll: true });
              }
              if (saved) {
                // The shell's MutationObserver anchors a newly reinserted
                // heading. Restore the reading position after that observer,
                // within this microtask checkpoint and only for this turn.
                const restoreSequence =
                  conversation.observability().asyncSequence;
                queueMicrotask(() => {
                  const restoredContext = current();
                  if (
                    !restoredContext ||
                    restoredContext.message.dataset.placeDetailVisual !==
                      "true" ||
                    restoredContext.message.dataset.conversationTurnId !==
                      next.id ||
                    conversation.recentTurns().at(-1)?.id !== next.id ||
                    !conversation.isCurrentSequence(restoreSequence)
                  )
                    return;
                  if (
                    openedFromAction &&
                    focused instanceof HTMLElement &&
                    focused.isConnected &&
                    !focused.hidden &&
                    (restoredContext.message.contains(focused) ||
                      contextualRail?.contains(focused))
                  )
                    focused.focus({ preventScroll: true });
                  if (
                    overviewTrack &&
                    overviewLeft !== undefined &&
                    restoredContext.message.contains(overviewTrack)
                  ) {
                    overviewTrack.scrollTo?.({
                      left: overviewLeft,
                      behavior: "instant",
                    });
                  }
                  restoredContext.area.scrollTo({
                    top: saved.scrollTop,
                    behavior: "instant",
                  });
                });
              }
            };
            const restore = origin
              ? createPlaceSectionReturn(
                  origin,
                  section,
                  conversation,
                  current,
                  overview,
                )
              : null;
            let consumed = false;
            button.addEventListener("click", () => {
              if (
                consumed ||
                !current() ||
                !message.contains(button) ||
                message.dataset.conversationTurnId !== turn.id ||
                conversation.recentTurns().at(-1)?.id !== turn.id ||
                !conversation.isCurrentSequence(sequence)
              )
                return;
              // Returning to the selected place is a newer presentation intent.
              catalogCommandGeneration += 1;
              placeDetailStyles.run(() => {
                if (
                  consumed ||
                  !current() ||
                  !message.contains(button) ||
                  message.dataset.conversationTurnId !== turn.id ||
                  conversation.recentTurns().at(-1)?.id !== turn.id ||
                  !conversation.isCurrentSequence(sequence)
                )
                  return;
                consumed = true;
                if (!restore?.()) overview();
              });
            });
          }
          document.dispatchEvent(
            new CustomEvent("morro:assistant-place-details-presented", {
              detail: { turnId: turn.id, inputPhotoAction },
            }),
          );
          onPhotoPresented?.(true);
        };
        if (kind === "info" || kind === "photos")
          placeDetailStyles.run(present, () => onPhotoPresented?.(false));
        else present();
      }
      return;
    }
    const normalized = normalizeSearchText(value);
    const canonicalDirections = value.startsWith("place-action:directions:");
    const directionDetail = activePlaceDetail;
    if (
      canonicalDirections &&
      (!directionDetail ||
        directionDetail.location !== activePlaceLocation ||
        directionDetail.locale !== currentLocale() ||
        value !== `place-action:directions:${directionDetail.placeId}` ||
        !activePlaceActionValues.includes(value) ||
        !directionDetail.publishedLocation)
    )
      return;
    const location = canonicalDirections
      ? directionDetail?.publishedLocation
      : activePlaceLocation;
    if (normalized === "compartilhar" || normalized === "share") {
      if (!activePlaceActionValues.includes(value)) return;
      shareActivePlace();
      return;
    }
    if (
      location &&
      (canonicalDirections ||
        ["como chegar", "directions", "localizacao", "location"].includes(
          normalized,
        ))
    ) {
      // Routing to an explicitly selected public coordinate is not a
      // commercial action. The rail still validates its own current epoch.
      if (
        !Number.isFinite(location.latitude) ||
        !Number.isFinite(location.longitude) ||
        Math.abs(location.latitude) > 90 ||
        Math.abs(location.longitude) > 180
      )
        return;
      document.dispatchEvent(
        new CustomEvent("morro:navigation-requested", {
          detail: {
            destination: {
              name: location.name,
              latitude: location.latitude,
              longitude: location.longitude,
              category: location.category,
            },
            source: "place-v2",
          },
        }),
      );
      return;
    }
    const locationCategory = activePlaceLocation?.category;
    if (
      locationCategory === "tours" &&
      activePlaceLocation &&
      (normalized === "reservar passeio" ||
        value.startsWith("commerce:offer:") ||
        value.startsWith("commerce:offers:"))
    ) {
      if (!canOpenTicketing(value)) return;
      const targetUrl = tourTicketingUrl(value);
      if (targetUrl) {
        document.defaultView?.location.assign(targetUrl);
        return;
      }
    }
    if (
      normalized === "fazer tour interativo" &&
      locationCategory === "tours"
    ) {
      const placeName = normalizeSearchText(activePlaceLocation?.name ?? "");
      const tourId =
        placeName.includes("volta") && placeName.includes("ilha")
          ? "volta-a-ilha"
          : placeName.includes("gamboa")
            ? "trilha-gamboa"
            : placeName.includes("quadriciclo")
              ? "passeio-quadriciclo"
              : null;
      if (tourId) {
        startImmersiveTour(tourId);
        return;
      }
    }
    const locale = currentLocale();
    const detail =
      normalized === "ver fotos" && locationCategory
        ? {
            value,
            optionsOverride: [
              {
                label: `⬅️ ${getV1ExploreLabel("back", locale)}`,
                value: `[sub]${locationCategory}`,
              },
            ],
          }
        : {
            value,
            suppressOptionValues:
              normalized === "saiba mais" &&
              location &&
              (!("source" in location) || location.source !== "canonical")
                ? [
                    ...activePlaceActionValues,
                    ...getV1ExplorePlaceActionOptions(location.category, locale)
                      .filter(({ actionId }) =>
                        UNREGISTERED_COMMERCIAL_ACTION_IDS.has(actionId),
                      )
                      .map(({ value }) => value),
                  ]
                : activePlaceActionValues,
          };
    document.dispatchEvent(
      new CustomEvent("morro:assistant-option-selected", { detail }),
    );
    requestAssistantOpen(document);
  };

  let refreshSavedPlaceActions = (): void => {};

  const renderPlaceActionsRail = (
    placeActions: readonly Readonly<{
      actionId: string;
      label: string;
      value: string;
      action: "command" | "back-places";
      disabled?: boolean;
    }>[],
    primaryAction: Readonly<{
      actionId: string;
      label: string;
      value: string;
      disabled?: boolean;
    }> | null,
    placeName: string,
    locale: AssistantLocale,
  ): HTMLButtonElement | null => {
    const railLocation = activePlaceLocation;
    const railDetail = activePlaceDetail;
    const railGeneration = interactionGeneration;
    const railIsCurrent = () =>
      !destroyed &&
      activeStage === "detail" &&
      activePlaceLocation === railLocation &&
      activePlaceDetail === railDetail &&
      interactionGeneration === railGeneration &&
      currentLocale() === locale &&
      ownsVisiblePresentation();
    refreshSavedPlaceActions = () => {
      if (railIsCurrent())
        renderPlaceActionsRail(placeActions, primaryAction, placeName, locale);
    };
    // A published session may still be consulted when checkout is disabled.
    // Keep the buy action out of both the DOM and the accepted rail tokens.
    if (
      railDetail?.publishedLocation?.category === "nightlife" &&
      (ticketModules?.booking !== true || ticketModules.payments !== true)
    ) {
      if (primaryAction?.actionId === "tickets") primaryAction = null;
      placeActions = placeActions.filter(
        (action) => action.actionId !== "tickets",
      );
    }
    if (primaryAction?.actionId === "info") {
      primaryAction = readActivePlaceDetail(primaryAction.value)
        ? { ...primaryAction, label: getV1ExploreLabel("viewDetails", locale) }
        : null;
    }
    const options: Array<{
      label: string;
      value: string;
      action: string;
      disabled?: boolean;
    }> = [];
    let primaryReplaced = false;
    for (const action of placeActions) {
      if (action.actionId === "info" && !readActivePlaceDetail(action.value))
        continue;
      if (primaryAction && action.actionId === primaryAction.actionId) {
        primaryReplaced = true;
        options.push({
          label: primaryAction.label,
          value: primaryAction.value,
          action: "primary",
          ...(primaryAction.disabled === true ? { disabled: true } : {}),
        });
        continue;
      }
      options.push({
        label:
          action.actionId === "info"
            ? getV1ExploreLabel("viewDetails", locale)
            : action.label,
        value: action.value,
        action: action.action,
        ...(action.disabled === true ? { disabled: true } : {}),
      });
    }
    if (primaryAction && !primaryReplaced) {
      options.unshift({
        label: primaryAction.label,
        value: primaryAction.value,
        action: "primary",
        ...(primaryAction.disabled === true ? { disabled: true } : {}),
      });
    }
    options.push({
      label: `⬅️ ${getV1ExploreLabel("back", locale)}`,
      value: "__back_to_places__",
      action: "back-places",
    });

    const selected = stateSnapshot();
    if (
      selected.source === "canonical" &&
      selected.placeId &&
      selected.destinationId
    ) {
      let saved = false;
      try {
        const storage = document.defaultView?.localStorage;
        if (storage)
          saved = readSavedPlaces(storage, selected.destinationId).places.some(
            (place) =>
              place.placeId === selected.placeId &&
              place.destinationId === selected.destinationId,
          );
      } catch {
        /* Unavailable storage cannot establish a saved state. */
      }
      for (const option of options) {
        if (
          option.value === `place-action:save:${selected.placeId}:add` ||
          option.value === `place-action:save:${selected.placeId}:remove`
        ) {
          option.value = `place-action:save:${selected.placeId}:${saved ? "remove" : "add"}`;
          option.label = saved
            ? {
                pt: "Remover dos salvos",
                en: "Remove from saved",
                es: "Eliminar de guardados",
                he: "הסרה מהשמורים",
              }[locale]
            : getV1ExploreLabel("save", locale);
        }
      }
    }
    activePlaceActionValues = Object.freeze(
      options
        .filter((option) => option.disabled !== true)
        .map(({ value }) => value),
    );

    const previousValue =
      document.activeElement instanceof HTMLButtonElement &&
      document.activeElement.dataset.contextRailOption === "true"
        ? document.activeElement.dataset.value
        : undefined;
    const first = renderContextualRail(
      "detail",
      {
        pt: "Ações para ",
        en: "Actions for ",
        es: "Acciones para ",
        he: "פעולות עבור ",
      }[locale] + placeName,
      options,
      (option) => {
        if (!railIsCurrent() || option.disabled === true) return;
        if (option.action === "back-places") {
          void returnFromPlaceDetail();
          return;
        }
        handlePlaceAction(option.value);
      },
    );
    if (previousValue) {
      const message = document.getElementById(ASSISTANT_FLOW_MESSAGE_ID);
      const buttons = [
        ...Array.from(
          contextualRailScroll?.querySelectorAll<HTMLButtonElement>(
            '[data-context-rail-option="true"]',
          ) ?? [],
        ),
        ...Array.from(
          message?.querySelectorAll<HTMLButtonElement>(
            '[data-context-rail-option="true"]',
          ) ?? [],
        ),
      ];
      const sameAction = (value: string | undefined): boolean =>
        value === previousValue ||
        (previousValue.startsWith("place-action:save:") &&
          value?.replace(/:(add|remove)$/u, "") ===
            previousValue.replace(/:(add|remove)$/u, ""));
      buttons.find((button) => sameAction(button.dataset.value))?.focus();
    }
    return first;
  };

  let placeRailOffset = 0;

  const selectLocation = async (
    selectedLocation: ExploreMapLocation,
    reason: "selection" | "locale" | "restore" = "selection",
    origin?: "marker",
  ): Promise<void> => {
    if (destroyed || (reason === "locale" && !isDetailSurfaceVisible())) return;
    if (
      !scope ||
      (context() && !canonicalPlaceRuntimeAvailable()) ||
      !inScope(selectedLocation, scope)
    )
      return;
    const destinationId = scope.destinationId;
    const location = resolveExplorePlaceIdentity(
      selectedLocation,
      destinationId,
    );
    ensureDetailLifecycle();
    lifecycleTicket = detailLifecycle?.begin();
    const selectionTicket = lifecycleTicket;
    const selectionSurface = detailSurface;
    const refreshingLocale =
      reason === "locale" &&
      activeStage === "detail" &&
      activePlaceLocation === location;
    const restoringDetail =
      reason === "restore" &&
      activeStage === "detail" &&
      activePlaceLocation === location;
    if (!refreshingLocale && !restoringDetail) {
      markerReturn =
        origin === "marker" &&
        (activeStage === "menu" || activeStage === "places") &&
        "source" in location &&
        location.source === "canonical" &&
        "placeId" in location &&
        location.placeId
          ? {
              placeId: location.placeId,
              destination: document.documentElement.dataset.destinationId,
            }
          : undefined;
      detailSheetEpoch += 1;
      viewportRestorer.cancel();
      returnToMarkerList = undefined;
      if (visibleLocations.length === 0) {
        if (activeStage === "menu" && initialLocations.length)
          installDataset(initialLocations, "places", []);
        else installDataset([location], location.category, datasetCriteria);
      }
      placeCamera.select(activeStage === "detail");
    }
    const generation = ++interactionGeneration;
    const presentationEpoch = detailPresentationEpoch;
    const isPresentationCurrent = () =>
      !destroyed &&
      (!context() || canonicalPlaceRuntimeAvailable()) &&
      detailPresentationEpoch === presentationEpoch &&
      lifecycleTicket === selectionTicket &&
      detailSurface === selectionSurface &&
      ownsVisiblePresentation();
    const category = location.category;
    const locale = currentLocale();
    const canonicalPlaceId =
      "source" in location &&
      location.source === "canonical" &&
      "placeId" in location &&
      typeof location.placeId === "string"
        ? location.placeId.trim()
        : "";
    const canonicalLocation = !("source" in location) ? location : undefined;
    const presentationLocation = canonicalLocation ?? location;
    const categoryLabel =
      currentCategories().find((candidate) => candidate.value === category)
        ?.label ?? category;
    const conversation = getAssistantConversationOrchestrator(document);
    const previousTurn = conversation.recentTurns().at(-1);
    const initialSelectionSequence = refreshingLocale
      ? conversation.observability().asyncSequence
      : conversation.issueSequence();
    const refreshDetails =
      refreshingLocale &&
      activePlaceDetail?.location === presentationLocation &&
      previousTurn?.cause === "place_details" &&
      previousTurn.entities.placeId === canonicalPlaceId &&
      document.getElementById(ASSISTANT_FLOW_MESSAGE_ID)?.dataset
        .conversationTurnId === previousTurn.id;
    const refreshSequence = refreshDetails
      ? conversation.issueSequence()
      : undefined;
    if (activeStage === "places")
      placeRailOffset = contextualRailScroll?.scrollLeft ?? 0;
    clearAdmissions();
    activePlace = presentationLocation.name;
    activePlaceLocation = presentationLocation;
    activeStage = "detail";
    if (!refreshingLocale) {
      activePlaceDetail = undefined;
      removeAssistantFlowResults(document);
      exploreFlowBottomSheet?.hide();
    }

    const safeFallbackActions =
      "source" in location && location.source === "canonical"
        ? Object.freeze([])
        : projectLegacyMapActions(category, locale);
    const description =
      "description" in presentationLocation &&
      typeof presentationLocation.description === "string"
        ? presentationLocation.description.trim()
        : "";
    activePlaceActionValues = Object.freeze(
      Array.from(new Set(safeFallbackActions.map(({ value }) => value))),
    );

    if (!refreshingLocale) {
      renderPlaceDetailMessage(
        presentationLocation,
        categoryLabel,
        description,
      );
    }
    const selectionMessage = !refreshingLocale
      ? document.getElementById(ASSISTANT_FLOW_MESSAGE_ID)
      : null;
    let detailStatus: HTMLElement | undefined;
    const setDetailLoadState = (
      state: "loading" | "missing" | "error" | "ready",
    ): void => {
      if (
        refreshingLocale ||
        !canonicalPlaceId ||
        !(selectionMessage instanceof HTMLElement) ||
        !isPresentationCurrent() ||
        generation !== interactionGeneration ||
        activePlaceLocation !== presentationLocation ||
        document.getElementById(ASSISTANT_FLOW_MESSAGE_ID) !==
          selectionMessage ||
        !selectionMessage.isConnected
      )
        return;
      detailStatus?.remove();
      delete selectionMessage.dataset.placeDetailLoadState;
      selectionMessage.removeAttribute("aria-busy");
      if (state === "ready") return;
      selectionMessage.dataset.placeDetailLoadState = state;
      selectionMessage.setAttribute("aria-busy", String(state === "loading"));
      const copy = {
        pt: {
          loading: "Carregando informações do local…",
          missing: "Informações publicadas indisponíveis.",
          error: "Não foi possível carregar as informações do local.",
          retry: "Tentar novamente",
        },
        en: {
          loading: "Loading place information…",
          missing: "Published information is unavailable.",
          error: "Could not load place information.",
          retry: "Try again",
        },
        es: {
          loading: "Cargando información del lugar…",
          missing: "Información publicada no disponible.",
          error: "No se pudo cargar la información del lugar.",
          retry: "Intentar nuevamente",
        },
        he: {
          loading: "טוען מידע על המקום…",
          missing: "מידע שפורסם אינו זמין.",
          error: "לא ניתן לטעון את המידע על המקום.",
          retry: "נסה שוב",
        },
      }[locale];
      const region = document.createElement("div");
      region.className = "md-place-detail-load-state";
      const status = document.createElement("span");
      status.setAttribute("role", "status");
      status.textContent = copy[state];
      region.appendChild(status);
      if (state === "loading") {
        const skeleton = document.createElement("span");
        skeleton.className = "md-place-detail-loading-skeleton";
        skeleton.setAttribute("aria-hidden", "true");
        region.appendChild(skeleton);
      } else {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className =
          "md-button md-button--secondary md-place-detail-retry";
        retry.textContent = copy.retry;
        retry.addEventListener("click", () => {
          if (
            !isPresentationCurrent() ||
            generation !== interactionGeneration ||
            activePlaceLocation !== presentationLocation ||
            detailStatus !== region ||
            !selectionMessage.contains(retry)
          )
            return;
          void selectLocation(location, "restore");
        });
        region.appendChild(retry);
      }
      detailStatus = region;
      selectionMessage.appendChild(region);
    };
    setDetailLoadState("loading");
    const firstPlaceAction = renderPlaceActionsRail(
      safeFallbackActions,
      null,
      presentationLocation.name,
      locale,
    );
    if (!refreshingLocale) {
      if (firstPlaceAction) firstPlaceAction.focus();
      else if (canonicalPlaceId && selectionMessage) {
        // Published actions arrive asynchronously. Move focus before the map
        // redraws the marker, without stealing it when the response arrives.
        selectionMessage.tabIndex = -1;
        selectionMessage.focus({ preventScroll: true });
      }
    }

    const publishSelection = (): void => {
      const mapFailed =
        document.getElementById("map")?.dataset.exploreState === "error";
      if (mapFailed) {
        setExploreRuntimeStatus({
          kind: "map-error",
          error: new Error(getV1ExploreUiCopy(locale).mapUnknown),
        });
      } else {
        setExploreRuntimeStatus({
          kind: "selected",
          place: presentationLocation.name,
        });
      }
      emitStateChange();
    };

    const presentLocalDetail = (): void => {
      if (!isPresentationCurrent()) return;
      const message = document.getElementById(ASSISTANT_FLOW_MESSAGE_ID);
      if (!message) return;
      // A locale update may refresh this detail or its pending selection,
      // but must not replace an explicit answer already presented.
      if (
        refreshingLocale &&
        message.dataset.conversationTurnId &&
        message.dataset.conversationCause !== "place_selected"
      )
        return;
      publishSelection();
      const sequence = conversation.issueSequence();
      placeDetailStyles.run(() => {
        if (
          !isPresentationCurrent() ||
          generation !== interactionGeneration ||
          activeStage !== "detail" ||
          activePlaceLocation !== presentationLocation ||
          locale !== currentLocale() ||
          !conversation.isCurrentSequence(sequence) ||
          document.getElementById(ASSISTANT_FLOW_MESSAGE_ID) !== message ||
          document
            .getElementById("assistant-messages")
            ?.getAttribute("aria-hidden") === "true"
        )
          return;
        renderPlaceDetailMessage(
          presentationLocation,
          categoryLabel,
          description,
          undefined,
          { media: null, preserveSelectionContext: true },
        );
      });
    };

    // Local data can be presented before map work; only later user intent cancels it.
    if (!canonicalPlaceId) presentLocalDetail();

    const browserFetch = document.defaultView?.fetch?.bind(
      document.defaultView,
    );
    // Morro's legacy root requires the root URL. Keep strict client identity
    // checks and redirect rejection on both routes, without any retry.
    const page = document.documentElement.dataset;
    const shopContext =
      category === "shops" &&
      page.destinationId === destinationId &&
      page.destinationState !== "unavailable" &&
      page.destinationSource === "destination-owner" &&
      ticketModules?.map === true
        ? shopEpoch
        : undefined;
    const inquiryOwner =
      (category === "restaurants" || category === "tours") &&
      page.destinationId === destinationId &&
      page.destinationState !== "unavailable" &&
      page.destinationSource === "destination-owner" &&
      stayOwner?.id === destinationId
        ? stayOwner
        : undefined;
    const pathname = document.defaultView?.location?.pathname;
    const restaurantOwner =
      category === "restaurants" ? inquiryOwner : undefined;
    const rootInquiry =
      (inquiryOwner || shopContext !== undefined) &&
      !context() &&
      (pathname === "/" || pathname === "/index.html");
    const detailFetch: typeof fetch | undefined =
      rootInquiry && browserFetch
        ? (input, init) => {
            const prefix = "/d/" + destinationId;
            if (
              typeof input !== "string" ||
              !input.startsWith(prefix + "/api/places/v1/")
            )
              throw new Error("PUBLIC_PLACE_SCOPE_MISMATCH");
            return browserFetch(input.slice(prefix.length), init);
          }
        : browserFetch;
    // Attach rejection handling immediately; marker work may finish after the API.
    const canonicalDetailPromise =
      canonicalPlaceId && detailFetch
        ? Promise.resolve(
            createPublicPlaceMapClient(
              detailFetch,
              shopContext !== undefined
                ? destinationId
                : (inquiryOwner?.id ?? context()),
            ).getDetail(canonicalPlaceId, {
              locale: document.documentElement.lang || "pt-BR",
            }),
          ).then(
            (detail) => ({ detail, failed: false }),
            () => ({ detail: null, failed: true }),
          )
        : Promise.resolve({ detail: null, failed: true });

    if (!refreshingLocale && !restoringDetail) {
      await renderLocationsOnMap(
        visibleLocations.length ? visibleLocations : [location],
        visibleLocations.length ? datasetCategory : category,
        false,
        visibleLocations.length > 0,
        datasetCriteria,
      );
    }

    if (canonicalPlaceId) {
      try {
        const { detail, failed } = await canonicalDetailPromise;
        if (
          !isPresentationCurrent() ||
          generation !== interactionGeneration ||
          (shopContext !== undefined && shopContext !== shopEpoch) ||
          (category === "tours" &&
            inquiryOwner !== stayOwner &&
            !!inquiryOwner) ||
          activeStage !== "detail" ||
          activePlaceLocation !== presentationLocation ||
          locale !== currentLocale()
        ) {
          return;
        }
        if (
          detail &&
          detail.profile.id === canonicalPlaceId &&
          detail.actions.placeId === canonicalPlaceId &&
          detail.profile.destinationId === destinationId &&
          detail.actions.destinationId === destinationId &&
          (!("businessId" in location) ||
            !location.businessId ||
            detail.actions.businessId === location.businessId) &&
          Number.isInteger(detail.revision.number) &&
          detail.revision.number > 0 &&
          Boolean(detail.revision.id.trim())
        ) {
          setDetailLoadState("ready");
          const detailDescription = [
            detail.profile.description,
            detail.profile.shortDescription,
          ].find((text) => typeof text === "string" && text.trim());
          const ticket = [
            detail.actions.primaryAction,
            ...detail.actions.secondaryActions,
          ].find(
            (action) => action?.id === "tickets" && action.disabled === false,
          );
          const contactAction = [
            detail.actions.primaryAction,
            ...detail.actions.secondaryActions,
          ].find(
            (action) => action?.id === "whatsapp" && action.disabled !== true,
          );
          const contactUrl = registeredWhatsAppUrl(
            detail.profile.contact?.whatsapp,
            contactAction?.value,
          );
          const contactAuthorization =
            contactAction && contactUrl
              ? Object.freeze({ value: contactAction.value, url: contactUrl })
              : undefined;
          // Render published local wall times as supplied. Do not infer
          // opening status, fill missing days or consult the device clock.
          const visitLines: string[] = [];
          const diningHours = new Map<number, string>();
          const { location: published, openingHours: hours } = detail.profile;
          if (typeof published.address === "string" && published.address.trim())
            visitLines.push(published.address.trim());
          const list = (value: unknown): boolean => Array.isArray(value);
          if (hours && list(hours.days)) {
            const days = [
              "monday",
              "tuesday",
              "wednesday",
              "thursday",
              "friday",
              "saturday",
              "sunday",
            ];
            const weekday = new Intl.DateTimeFormat(locale, {
              weekday: "long",
              timeZone: "UTC",
            });
            const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
            for (const day of hours.days) {
              const index = days.indexOf(day?.day);
              if (index < 0 || typeof day.closed !== "boolean") continue;
              const closed = {
                pt: "Fechado",
                en: "Closed",
                es: "Cerrado",
                he: "סגור",
              }[locale];
              const periods: string[] = [];
              if (!day.closed && list(day.periods)) {
                for (const period of day.periods) {
                  if (
                    typeof period?.opensAt === "string" &&
                    typeof period.closesAt === "string" &&
                    validTime.test(period.opensAt) &&
                    validTime.test(period.closesAt)
                  )
                    periods.push(period.opensAt + "–" + period.closesAt);
                }
              }
              const times = day.closed ? closed : periods.join(", ");
              // 1 January 2024 was Monday. Only the weekday is displayed.
              if (times) {
                const line =
                  weekday.format(Date.UTC(2024, 0, index + 1)) + " · " + times;
                visitLines.push(line);
                diningHours.set((index + 1) % 7, line);
              }
            }
          }
          if (typeof hours?.note === "string" && hours.note.trim())
            visitLines.push(hours.note.trim());
          // Hours are editorial guidance only. Neither the menu nor a WhatsApp
          // action is authority to allocate a table or to advertise slots.
          let localDay = stayOwner?.clock;
          if (restaurantOwner && hours?.timezone) {
            try {
              localDay = new Intl.DateTimeFormat("sv-SE", {
                timeZone: hours.timezone,
              });
            } catch {
              localDay = undefined;
            }
          }
          const dining =
            detail.profile.categoryId === "restaurants" &&
            stayOwner &&
            restaurantOwner === stayOwner &&
            detail.profile.destinationId === stayOwner.id &&
            Number.isSafeInteger(detail.revision.number) &&
            detail.partial?.actions === "ready"
              ? {
                  owner: stayOwner,
                  hours: diningHours,
                  clock: localDay,
                  mediaReady: detail.partial.media === "ready",
                }
              : undefined;
          const sourceMenu = detail.commerce?.menu;
          let menu: PublicPlaceCommerceProjection["menu"] = null;
          if (
            dining &&
            typeof ticketModules?.marketplace === "boolean" &&
            detail.partial?.commerce === "ready" &&
            Array.isArray(detail.profile.capabilities) &&
            detail.profile.capabilities.includes("menu") &&
            [
              detail.actions.primaryAction,
              ...detail.actions.secondaryActions,
            ].some(
              (a) =>
                a?.id === "menu" &&
                a.value === "place-action:menu:" + canonicalPlaceId &&
                a.disabled === false &&
                a.availability === "available",
            ) &&
            sourceMenu &&
            typeof sourceMenu.id === "string" &&
            sourceMenu.id.trim() &&
            list(sourceMenu.categories)
          ) {
            const categories = sourceMenu.categories.flatMap((category) => {
              if (
                typeof category?.id !== "string" ||
                !category.id.trim() ||
                typeof category.name !== "string" ||
                !category.name.trim() ||
                !list(category.items)
              )
                return [];
              const items = category.items.filter(
                (item) =>
                  item?.available === true &&
                  typeof item.id === "string" &&
                  item.id.trim() &&
                  typeof item.name === "string" &&
                  item.name.trim() &&
                  typeof item.description === "string" &&
                  Number.isSafeInteger(item.price?.minorUnits) &&
                  item.price.minorUnits >= 0 &&
                  typeof item.price.currency === "string" &&
                  /^[A-Z]{3}$/u.test(item.price.currency),
              );
              return items.length ? [{ ...category, items }] : [];
            });
            if (categories.length) menu = { ...sourceMenu, categories };
          }
          // A tour inquiry has no admission authority. Only the operator's
          // published options may be referenced, never its stock or cart.
          const publishedLocation = Object.freeze({
            name: detail.profile.name,
            category: detail.profile.categoryId,
            latitude: detail.profile.location.latitude,
            longitude: detail.profile.location.longitude,
            area: detail.profile.location.area,
            placeId: canonicalPlaceId,
            source: "canonical",
            destinationId: detail.profile.destinationId,
            businessId: detail.actions.businessId,
          });
          // Shop prices require the scoped Commerce projection. A legacy
          // response cannot prove an individual sale window from its DTO.
          // A discovery category alone cannot replace the published profile.
          // Keep registered contact-only records outside the commerce flow.
          const isShop =
            detail.profile.categoryId === "shops" ||
            (category === "shops" &&
              (shopContext !== undefined || !!detail.commerce));
          const shopContactContext = () =>
            isShop &&
            category === "shops" &&
            detail.profile.categoryId === "shops" &&
            shopContext !== undefined &&
            shopContext === shopEpoch &&
            inScope(publishedLocation, scope) &&
            scope?.destinationId === destinationId &&
            page.destinationId === destinationId &&
            page.destinationState !== "unavailable" &&
            page.destinationSource === "destination-owner" &&
            canonicalPlaceRuntimeAvailable() &&
            ticketModules?.map === true &&
            Number.isSafeInteger(detail.revision.number) &&
            !!detail.actions.businessId?.trim() &&
            detail.partial?.actions === "ready";
          const shop = () =>
            shopContactContext() &&
            ticketModules?.marketplace === true &&
            detail.partial?.commerce === "ready" &&
            !!detail.commerce;
          const shopCatalog = () => {
            if (!shop() || !detail.commerce) return null;
            const raw = detail.commerce;
            const products = (raw.products ?? []).filter(
              (p) =>
                typeof p.id === "string" &&
                p.id.trim() &&
                typeof p.name === "string" &&
                p.name.trim() &&
                typeof p.description === "string" &&
                raw.products?.filter((r) => r.id === p.id).length === 1,
            );
            const catalog = currentOfferCatalog({ ...raw, products });
            const offers = (catalog?.offers ?? []).flatMap((o) => {
              const product = products.find((p) => p.id === o.productId);
              if (
                !product ||
                o.admission ||
                o.experienceStartsAt != null ||
                o.experienceEndsAt != null
              )
                return [];
              if (
                o.salesEndsAt !== null &&
                !/T.*(?:Z|[+-]\d\d:\d\d)$/u.test(o.salesEndsAt)
              )
                return [];
              const price =
                o.price &&
                Number.isSafeInteger(o.price.minorUnits) &&
                o.price.minorUnits >= 0 &&
                o.price.minorUnits < 2 ** 52 &&
                /^[A-Z]{3}$/u.test(o.price.currency)
                  ? o.price
                  : null;
              return [
                {
                  ...o,
                  name: product.name,
                  description: product.description,
                  price,
                },
              ];
            });
            return { products, offers, menu: null };
          };
          const shopData = isShop ? shopCatalog() : null;
          const isTour = detail.profile.categoryId === "tours";
          const tourOwner =
            isTour &&
            category === "tours" &&
            inquiryOwner &&
            inquiryOwner === stayOwner &&
            detail.profile.destinationId === inquiryOwner.id &&
            Number.isSafeInteger(detail.revision.number) &&
            detail.partial?.actions === "ready" &&
            detail.actions.businessId?.trim()
              ? inquiryOwner
              : undefined;
          const catalogAction = (
            action: typeof detail.actions.primaryAction,
          ) => {
            if (!action || (!isTour && !isShop)) return true;
            if (isShop && action.id === "offers" && !shopData?.offers.length)
              return false;
            if (
              isShop &&
              action.id === "products" &&
              !shopData?.products.length
            )
              return false;
            if (["tickets", "tourBooking", "menu"].includes(action.id))
              return false;
            if (
              action.id !== "whatsapp" &&
              action.id !== "offers" &&
              action.id !== "products"
            )
              return true;
            if (
              (isShop ? !shopContactContext() : !tourOwner) ||
              !Array.isArray(detail.profile.capabilities) ||
              !detail.profile.capabilities.includes(action.id) ||
              action.disabled !== false ||
              action.availability !== "available"
            )
              return false;
            if (action.id === "whatsapp")
              return action === contactAction && !!contactAuthorization;
            return (
              ticketModules?.marketplace === true &&
              detail.partial?.commerce === "ready" &&
              action.value ===
                "place-action:" + action.id + ":" + canonicalPlaceId
            );
          };
          const tourCatalog = () => {
            if (
              !tourOwner ||
              ticketModules?.marketplace !== true ||
              detail.partial?.commerce !== "ready" ||
              !detail.commerce
            )
              return null;
            const catalog = currentOfferCatalog(detail.commerce);
            if (!catalog) return null;
            const instant = (value: unknown) => {
              if (
                typeof value !== "string" ||
                !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:[0-5]\d)$/u.test(
                  value,
                )
              )
                return NaN;
              const day = value.slice(0, 10);
              const civil = Date.parse(day + "T00:00:00Z");
              return Number.isFinite(civil) &&
                new Date(civil).toISOString().startsWith(day)
                ? Date.parse(value)
                : NaN;
            };
            const offers = catalog.offers
              .filter(
                (o) =>
                  !o.admission &&
                  o.name?.trim() &&
                  (o.salesEndsAt === null ||
                    instant(o.salesEndsAt) > Date.now()),
              )
              .map((o) => {
                const start = instant(o.experienceStartsAt);
                const valid =
                  start > Date.now() &&
                  (o.experienceEndsAt == null ||
                    instant(o.experienceEndsAt) > start);
                const price =
                  o.price &&
                  Number.isSafeInteger(o.price.minorUnits) &&
                  o.price.minorUnits >= 0 &&
                  /^[A-Z]{3}$/u.test(o.price.currency)
                    ? o.price
                    : null;
                return {
                  ...o,
                  price,
                  experienceStartsAt: valid
                    ? (o.experienceStartsAt ?? null)
                    : null,
                  experienceEndsAt: valid ? (o.experienceEndsAt ?? null) : null,
                };
              });
            return { ...catalog, offers };
          };
          activePlaceDetail = Object.freeze({
            visitLines,
            ...(tourOwner ? { tourOwner } : {}),
            ...(isShop ? { shop, shopContactContext } : {}),
            ...(dining ? { dining } : {}),
            ...(ticket && !isTour && !isShop
              ? { ticketValue: ticket.value }
              : {}),
            ...(!isTour &&
            !isShop &&
            admissionOwner &&
            Array.isArray(detail.profile.capabilities) &&
            publishedAdmissionSessions(detail, admissionOwner).length
              ? {
                  admission: {
                    publication: detail,
                    owner: admissionOwner,
                    quantities: new Map<PublicOfferSummary, number>(),
                    controls: new Map<HTMLButtonElement, PublicOfferSummary>(),
                  },
                }
              : {}),
            ...(contactAuthorization && catalogAction(contactAction ?? null)
              ? { contactAuthorization }
              : {}),
            ...(stayOwner &&
            (detail.profile.categoryId === "hotels" ||
              dining?.clock ||
              tourOwner) &&
            detail.profile.destinationId === stayOwner.id &&
            Number.isSafeInteger(detail.revision.number) &&
            detail.partial?.actions === "ready" &&
            Array.isArray(detail.profile.capabilities) &&
            detail.profile.capabilities.includes("whatsapp") &&
            contactAuthorization &&
            contactAction?.disabled === false &&
            contactAction.availability === "available"
              ? { stayOwner }
              : {}),
            placeId: canonicalPlaceId,
            location: presentationLocation,
            publishedLocation,
            categoryLabel,
            description: detailDescription?.trim() ?? "",
            shortDescription:
              typeof detail.profile.shortDescription === "string"
                ? detail.profile.shortDescription.trim()
                : "",
            commerce: isShop
              ? shopData
              : isTour
                ? tourCatalog()
                : restaurantOwner &&
                    detail.profile.categoryId === "restaurants" &&
                    detail.commerce
                  ? { ...detail.commerce, menu }
                  : detail.commerce,
            pricedOffers:
              Number.isSafeInteger(detail.revision.number) &&
              detail.partial?.commerce === "ready" &&
              detail.partial?.actions === "ready" &&
              [
                detail.actions.primaryAction,
                ...detail.actions.secondaryActions,
              ].some(
                (action) =>
                  action?.id === "offers" &&
                  action.value === "place-action:offers:" + canonicalPlaceId &&
                  action.disabled === false &&
                  action.availability === "available",
              ),
            media:
              detail.media?.placeId === canonicalPlaceId &&
              (!isShop || detail.partial?.media === "ready")
                ? detail.media
                : null,
            ...(typeof detail.revision.id === "string" &&
            detail.revision.id.trim() &&
            Number.isInteger(detail.revision.number) &&
            detail.revision.number >= 0
              ? {
                  revisionId: JSON.stringify([
                    detail.revision.id,
                    detail.revision.number,
                  ]),
                }
              : {}),
            locale,
          });
          const canonicalActions = detail.actions.secondaryActions
            .filter(catalogAction)
            .filter(
              (action) =>
                !restaurantOwner ||
                detail.profile.categoryId !== "restaurants" ||
                action.id !== "menu" ||
                !!menu,
            )
            .filter(
              (action) =>
                action.id !== "photos" ||
                resolvePlaceDetailGallery(
                  activePlaceDetail?.media,
                  canonicalPlaceId,
                  presentationLocation.name,
                ).length > 0,
            )
            .map((action) =>
              projectMapContactAction(
                action,
                detail.profile.contact?.whatsapp,
                locale,
              ),
            )
            .filter((action) => action !== null)
            .map((action) =>
              Object.freeze({
                actionId: action.id,
                label: action.label,
                value: action.value,
                action: "command" as const,
                disabled: action.disabled,
              }),
            );
          const projectedPrimary =
            detail.actions.primaryAction &&
            catalogAction(detail.actions.primaryAction)
              ? projectMapContactAction(
                  detail.actions.primaryAction,
                  detail.profile.contact?.whatsapp,
                  locale,
                )
              : null;
          const canonicalPrimary = projectedPrimary
            ? Object.freeze({
                actionId: projectedPrimary.id,
                label: projectedPrimary.label,
                value: projectedPrimary.value,
                disabled: projectedPrimary.disabled,
              })
            : null;
          activePlaceActionValues = Object.freeze(
            Array.from(
              new Set([
                ...canonicalActions
                  .filter((action) => action.disabled !== true)
                  .map(({ value }) => value),
                ...(canonicalPrimary && canonicalPrimary.disabled !== true
                  ? [canonicalPrimary.value]
                  : []),
              ]),
            ),
          );
          renderPlaceActionsRail(
            canonicalActions,
            canonicalPrimary,
            detail.profile.name,
            locale,
          );
          if (
            refreshSequence !== undefined &&
            conversation.isCurrentSequence(refreshSequence)
          ) {
            if (previousTurn?.userAction === "place-section-return") {
              const resolvedDetail = activePlaceDetail;
              const message = document.getElementById(
                ASSISTANT_FLOW_MESSAGE_ID,
              );
              const area = assistantMessagesArea(document);
              if (resolvedDetail && message instanceof HTMLElement && area) {
                placeDetailStyles.run(() => {
                  if (
                    destroyed ||
                    generation !== interactionGeneration ||
                    activeStage !== "detail" ||
                    activePlaceDetail !== resolvedDetail ||
                    activePlaceLocation !== resolvedDetail.location ||
                    locale !== currentLocale() ||
                    !conversation.isCurrentSequence(refreshSequence) ||
                    conversation.recentTurns().at(-1)?.id !== previousTurn.id ||
                    document.getElementById(ASSISTANT_FLOW_MESSAGE_ID) !==
                      message ||
                    assistantMessagesArea(document) !== area ||
                    !message.isConnected ||
                    !area.contains(message) ||
                    area.getAttribute("aria-hidden") === "true" ||
                    message.dataset.placeId !== canonicalPlaceId ||
                    message.dataset.conversationTurnId !== previousTurn.id
                  )
                    return;
                  const turn = conversation.transition({
                    cause: "place_details",
                    messageKey: "place_details",
                    intent: "place_info",
                    userAction: "place-section-return",
                    source: "explore-place-details",
                    place: resolvedDetail.location.name,
                    category: resolvedDetail.location.category,
                    mapContext: {
                      mode: "detail",
                      activeCategory: resolvedDetail.location.category,
                      selectedPlaceId: resolvedDetail.placeId,
                    },
                    entities: { placeId: resolvedDetail.placeId },
                    renderedText: resolvedDetail.description,
                    priority: "explicit",
                  });
                  renderPlaceDetailMessage(
                    resolvedDetail.location,
                    resolvedDetail.categoryLabel,
                    turn.renderedText,
                    turn,
                    {
                      placeId: resolvedDetail.placeId,
                      media: resolvedDetail.media ?? null,
                    },
                  );
                  document.dispatchEvent(
                    new CustomEvent("morro:assistant-place-details-presented", {
                      detail: { turnId: turn.id },
                    }),
                  );
                });
              }
            } else {
              handlePlaceAction(
                previousTurn?.userAction ??
                  `place-action:info:${canonicalPlaceId}`,
              );
            }
          }
        } else {
          setDetailLoadState(failed || detail ? "error" : "missing");
        }
      } catch {
        // Canonical Places fail closed: never fall back to inferred commercial
        // actions. Keep that boundary while letting the visitor recover.
        setDetailLoadState("error");
      }
    }

    // Locale refresh changes presentation, not the selected place or map.
    // Keep the confirmed description until a current translation is available.
    if (refreshingLocale) return;

    if (
      !isPresentationCurrent() ||
      generation !== interactionGeneration ||
      activeStage !== "detail" ||
      activePlaceLocation !== presentationLocation ||
      locale !== currentLocale()
    ) {
      return;
    }

    if (
      canonicalPlaceId &&
      conversation.isCurrentSequence(initialSelectionSequence)
    ) {
      publishSelection();
      if (activePlaceDetail && selectionMessage) {
        const resolvedDetail = activePlaceDetail;
        const selectionSequence = conversation.observability().asyncSequence;
        placeDetailStyles.run(() => {
          if (
            !isPresentationCurrent() ||
            generation !== interactionGeneration ||
            activeStage !== "detail" ||
            activePlaceDetail !== resolvedDetail ||
            document.getElementById(ASSISTANT_FLOW_MESSAGE_ID) !==
              selectionMessage ||
            selectionMessage.dataset.placeId !== canonicalPlaceId ||
            !conversation.isCurrentSequence(selectionSequence) ||
            (selectionMessage.dataset.conversationTurnId &&
              (selectionMessage.dataset.conversationCause !==
                "place_selected" ||
                selectionMessage.dataset.conversationTurnId !==
                  conversation.recentTurns().at(-1)?.id))
          )
            return;
          renderPlaceDetailMessage(
            resolvedDetail.location,
            resolvedDetail.categoryLabel,
            resolvedDetail.description,
            undefined,
            {
              placeId: resolvedDetail.placeId,
              media: resolvedDetail.media ?? null,
              preserveSelectionContext: true,
            },
          );
        });
      }
    }
  };

  const returningPlaceId = () =>
    activeStage === "detail" &&
    activePlaceLocation &&
    "source" in activePlaceLocation &&
    activePlaceLocation.source === "canonical"
      ? activePlaceLocation.placeId
      : undefined;

  const focusPlaceList = (
    first: HTMLButtonElement | null,
    id?: string | null,
    restoreFocus = true,
  ) => {
    const rail = contextualRailScroll;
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

  const renderPlaces = (
    locations: readonly ExploreMapLocation[],
    message: string,
    criteria: readonly AppliedExploreCriterion[] = activeCategory
      ? [{ kind: "category", value: activeCategory.value }]
      : [],
    preserveCamera = false,
  ): void => {
    if (!activeCategory) return;
    placeReturnLocations = Object.freeze([...locations]);
    placeReturnCriteria = Object.freeze([...criteria]);
    placeReturnMessage = message;
    placeReturnIsSearch = false;
    refreshSearchPage = undefined;
    const returnId = preserveCamera ? returningPlaceId() : undefined;
    activePlace = undefined;
    activePlaceLocation = undefined;
    activePlaceActionValues = Object.freeze([]);
    activeStage = "places";
    clearExploreRuntimeStatus();
    const options: readonly Readonly<{
      label: string;
      value: string;
      action: "location" | "back-filters";
      location?: ExploreMapLocation;
    }>[] = [
      ...locations.map((location) => ({
        label: location.name,
        value: createExploreLocationDetailsCommand(location.name),
        action: "location" as const,
        location,
      })),
      {
        label: `🔙 ${getV1ExploreLabel("backFilters", currentLocale())}`,
        value: "voltar_filtros",
        action: "back-filters" as const,
      },
    ];

    const first = renderFlow(message, options, (option) => {
      if (option.action === "back-filters") {
        interactionGeneration += 1;
        renderFilters();
        return;
      }
      if (option.location) void selectLocation(option.location);
    });
    const marker = preserveCamera ? markerReturn : undefined;
    markerReturn = undefined;
    focusPlaceList(first, returnId, !marker);
    void renderLocationsOnMap(
      locations,
      activeCategory.value,
      false,
      preserveCamera,
      criteria,
      marker,
    );
    emitStateChange();
  };

  const renderSearchPlaces = (
    locations: readonly ExploreSearchResult[],
    message: string,
    query = activeSearchQuery,
    status: "ready" | "empty" | "error" = locations.length === 0
      ? "empty"
      : "ready",
    statusText?: string,
    criteria: readonly AppliedExploreCriterion[] = placeReturnCriteria,
    preserveCamera = false,
    focusBeforeRefresh?: Element | null,
  ): void => {
    locations = uniqueExplorePlaceIdentities(
      locations.filter((row) => inScope(row, scope)),
    );
    resetCategoryTriggerState();
    activeCategory = undefined;
    activeCategoryButton = undefined;
    activeSearchQuery = query;
    placeReturnLocations = Object.freeze([...locations]);
    placeReturnCriteria = Object.freeze([...criteria]);
    placeReturnMessage = message;
    placeReturnIsSearch = true;
    const returnId = preserveCamera ? returningPlaceId() : undefined;
    activePlace = undefined;
    activePlaceLocation = undefined;
    activeStage = "places";
    clearExploreRuntimeStatus();

    const options: readonly Readonly<{
      label: string;
      value: string;
      action: "location" | "back-menu";
      location?: ExploreSearchResult;
    }>[] = [
      ...locations.map((location) =>
        Object.freeze({
          label: location.area
            ? `${location.name} · ${location.area}`
            : location.name,
          value: createExploreLocationDetailsCommand(location.name),
          action: "location" as const,
          location,
        }),
      ),
      Object.freeze({
        label: `🔙 ${getV1ExploreLabel("backMenu", currentLocale())}`,
        value: "voltar_menu",
        action: "back-menu" as const,
      }),
    ];
    const first = renderFlow(
      message,
      options,
      (option) => {
        if (option.action === "back-menu") {
          backToMenu();
          return;
        }
        if (option.location) void selectLocation(option.location);
      },
      undefined,
      status,
      statusText,
    );
    const focused =
      focusBeforeRefresh === undefined ? null : document.activeElement;
    const preserveFocus =
      focused !== null &&
      focused !== focusBeforeRefresh &&
      focused !== document.body &&
      focused.isConnected;
    focusPlaceList(first, returnId, !preserveFocus);
    if (status === "error") {
      updateMapState(
        Number(document.getElementById("map")?.dataset.mapMarkerCount ?? "0"),
        "search",
        "error",
      );
      exploreFlowBottomSheet?.setStatus("error", statusText);
      emitStateChange();
      return;
    }
    void renderLocationsOnMap(
      locations,
      "search",
      false,
      preserveCamera,
      criteria,
    );
    emitStateChange();
  };

  let pendingSearchReturn: (() => boolean) | undefined;
  const returnFromPlaceDetail = async (): Promise<void> => {
    if (pendingSearchReturn?.()) return;
    clearAdmissions();
    clearCatalogControls();
    viewportRestorer.cancel();
    interactionGeneration += 1;
    if (returnToMarkerList) {
      const restore = returnToMarkerList;
      returnToMarkerList = undefined;
      if (restore()) {
        void placeCamera.restore(markerQueue);
        return;
      }
    }
    if (placeReturnIsSearch) {
      let locations: readonly ExploreSearchResult[] =
        placeReturnLocations.filter(
          (location): location is ExploreSearchResult =>
            "source" in location &&
            (location.source === "canonical" ||
              location.source === "local" ||
              location.source === "mapbox"),
        );
      let message = placeReturnMessage;
      const returnId = returningPlaceId();
      const focusBeforeRefresh = document.activeElement;
      if (refreshSearchPage && returnId) {
        const generation = interactionGeneration;
        const place = activePlaceLocation;
        const destination = document.documentElement.dataset.destinationId;
        const conversation = getAssistantConversationOrchestrator(document);
        const sequence = conversation.observability().asyncSequence;
        const isCurrent = () =>
          !destroyed &&
          generation === interactionGeneration &&
          activeStage === "detail" &&
          activePlaceLocation === place &&
          document.documentElement.dataset.destinationId === destination &&
          conversation.isCurrentSequence(sequence);
        pendingSearchReturn = isCurrent;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2000);
        try {
          const commitPage = await refreshSearchPage(
            controller.signal,
            returnId,
          );
          if (!isCurrent()) return;
          // Commit the manual snapshot and rail in the same turn. Null means superseded.
          const page = commitPage();
          if (page === null) return;
          if (page) {
            // Camera-only rendering keeps the search origin but skips installDataset.
            visibleLocations = Object.freeze([
              ...uniqueExplorePlaceIdentities(
                page.filter((row) => inScope(row, scope)),
              ),
            ]);
            locations = page.filter((row) => inScope(row, scope));
            message = "";
          }
        } catch {
          // A failed refresh is not evidence that a published place disappeared.
        } finally {
          clearTimeout(timeout);
          if (pendingSearchReturn === isCurrent)
            pendingSearchReturn = undefined;
        }
        if (!isCurrent()) return;
      }
      renderSearchPlaces(
        locations,
        message ||
          getV1ExploreUiCopy(currentLocale()).searchResults(
            activeSearchQuery,
            locations.length,
          ),
        activeSearchQuery,
        undefined,
        undefined,
        placeReturnCriteria,
        true,
        focusBeforeRefresh,
      );
      void placeCamera.restore(markerQueue);
      return;
    }
    if (!activeCategory) {
      backToMenu();
      return;
    }
    const locations =
      placeReturnLocations.length > 0
        ? placeReturnLocations
        : runtimeLocations(activeCategory.value);
    const message =
      placeReturnMessage ||
      getV1ExploreUiCopy(currentLocale()).chooseOther(activeCategory.label);
    renderPlaces(locations, message, placeReturnCriteria, true);
    void placeCamera.restore(markerQueue);
  };

  function returnFromInvalidatedCluster(): void {
    interactionGeneration += 1;
    placeDetailStyles.cancel();
    activePlace = undefined;
    clearAdmissions();
    activePlaceLocation = undefined;
    activePlaceDetail = undefined;
    activePlaceActionValues = Object.freeze([]);
    closeMarkerList = undefined;
    refreshMarkerList = undefined;
    returnToMarkerList = undefined;
    activeMarkerMembers = undefined;
    restoreCurrentFlow = undefined;
    removeAssistantFlowResults(document);
    activeStage = "places";
    if (datasetCategory === "search" && placeReturnIsSearch) {
      const locations = visibleLocations.filter(
        (location): location is ExploreSearchResult =>
          "source" in location &&
          (location.source === "canonical" ||
            location.source === "local" ||
            location.source === "mapbox"),
      );
      renderSearchPlaces(
        locations,
        getV1ExploreUiCopy(currentLocale()).searchResults(
          activeSearchQuery,
          locations.length,
        ),
        activeSearchQuery,
        undefined,
        undefined,
        datasetCriteria,
        true,
      );
      return;
    }
    if (activeCategory && datasetCategory === activeCategory.value) {
      renderPlaces(
        visibleLocations,
        getV1ExploreUiCopy(currentLocale()).chooseOther(activeCategory.label),
        datasetCriteria,
        true,
      );
      return;
    }
    backToMenu();
  }

  const startImmersiveTour = (tourId: string): void => {
    placeCamera.invalidate("external");
    exploreFlowBottomSheet?.hide();
    activePlace = undefined;
    activePlaceLocation = undefined;
    activePlaceActionValues = Object.freeze([]);
    activeStage = "tour";
    clearExploreRuntimeStatus();
    removeAssistantFlowResults(document);
    restoreCategoryRail();

    if (immersiveTourController) {
      void immersiveTourController.start(tourId).catch((error: unknown) => {
        if (activeStage !== "tour") return;
        renderFilters();
        setExploreRuntimeStatus({ kind: "map-error", error });
      });
    } else {
      const tourSelect = document.getElementById("tour-select");
      if (tourSelect instanceof HTMLSelectElement) {
        tourSelect.value = tourId;
        tourSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }

    emitStateChange();
  };

  const applyFlowOption = async (
    option: V1ExploreOption,
    onSuperseded?: () => void,
  ): Promise<void> => {
    if (!activeCategory) return;
    const generation = ++interactionGeneration;
    const request = ++catalogCommandGeneration;
    const clusterEpoch = clusterSheetEpoch;
    const conversation = getAssistantConversationOrchestrator(document);
    const sequence = conversation.issueSequence();
    const categoryValue = activeCategory.value;
    const categoryLabel = activeCategory.label;

    if (option.action === "back-menu") {
      backToMenu();
      return;
    }
    if (option.action === "tour" && option.tourId) {
      startImmersiveTour(option.tourId);
      return;
    }
    if (canonicalPlaceRuntimeAvailable()) {
      await loadPublishedLocations();
      if (
        destroyed ||
        !conversation.isCurrentSequence(sequence) ||
        clusterEpoch !== clusterSheetEpoch ||
        request !== catalogCommandGeneration ||
        generation !== interactionGeneration ||
        activeCategory?.value !== categoryValue
      ) {
        onSuperseded?.();
        return;
      }
    }
    const allLocations = runtimeLocations(categoryValue);
    if (option.action === "all") {
      renderPlaces(
        allLocations,
        getV1ExploreUiCopy(currentLocale()).allPrompt(
          categoryLabel,
          allLocations.length,
        ),
      );
      return;
    }
    if (option.action === "nearby") {
      const position = await getCurrentPosition(document);
      if (
        destroyed ||
        !conversation.isCurrentSequence(sequence) ||
        clusterEpoch !== clusterSheetEpoch ||
        request !== catalogCommandGeneration ||
        generation !== interactionGeneration ||
        activeCategory?.value !== categoryValue
      ) {
        onSuperseded?.();
        return;
      }
      const appliedResult = resolveV1ExploreAppliedResult(
        categoryValue,
        option,
        allLocations,
        position,
        scope?.destinationId,
      );
      const nearby = appliedResult.locations;
      renderPlaces(
        nearby,
        position
          ? getV1ExploreUiCopy(currentLocale()).nearbyPrompt(
              categoryLabel,
              nearby.length,
            )
          : getV1ExploreUiCopy(currentLocale()).geoFallback(
              categoryLabel,
              allLocations.length,
            ),
        appliedResult.criteria,
      );
      return;
    }

    const appliedResult = resolveV1ExploreAppliedResult(
      categoryValue,
      option,
      allLocations,
      undefined,
      scope?.destinationId,
    );
    const displayed = appliedResult.locations;
    renderPlaces(
      displayed,
      appliedResult.applied
        ? getV1ExploreUiCopy(currentLocale()).filterFound(
            categoryLabel,
            displayed.length,
            option.label.replace(/^\S+\s/u, ""),
          )
        : getV1ExploreUiCopy(currentLocale()).filterFallback(
            allLocations.length,
            option.label.replace(/^\S+\s/u, ""),
          ),
      appliedResult.criteria,
    );
  };

  function renderFilters(focusFirst = true): void {
    if (!activeCategory) return;
    const focused = document.activeElement;
    const focusedValue =
      !focusFirst &&
      focused instanceof HTMLElement &&
      contextualRail?.contains(focused)
        ? focused.dataset.value
        : undefined;
    activePlace = undefined;
    activeStage = "filters";
    clearExploreRuntimeStatus();
    const allLocations = runtimeLocations(activeCategory.value);
    const filters = getV1ExploreSubcategoryOptions(
      activeCategory.value,
      currentLocale(),
      scope?.destinationId,
    );

    const first = renderFlow(
      getV1ExploreUiCopy(currentLocale()).filtersPrompt(
        activeCategory.label,
        allLocations.length,
      ),
      filters,
      (option) => void applyFlowOption(option),
    );
    if (focusFirst) first?.focus();
    else if (focusedValue) {
      Array.from(
        document.querySelectorAll<HTMLElement>(
          "#assistant-category-rail [data-value]",
        ),
      )
        .find((element) => element.dataset.value === focusedValue)
        ?.focus({ preventScroll: true });
    }
    void renderLocationsOnMap(allLocations, activeCategory.value);
    emitStateChange();
  }

  const openCategory = (
    category: ExploreLocationsCategory,
    trigger: HTMLButtonElement,
  ): void => {
    if (!scope) return;
    interactionGeneration += 1;
    if (activeCategoryButton && activeCategoryButton !== trigger) {
      activeCategoryButton.setAttribute("aria-expanded", "false");
      activeCategoryButton.setAttribute("aria-pressed", "false");
    }

    if (activeStage === "tour") immersiveTourController?.destroy();
    clearTourPresentation(document);
    const localizedCategory =
      (scope === morroScope
        ? getExploreLocationsCategories(currentLocale())
        : currentCategories()
      ).find((candidate) => candidate.value === category.value) ?? category;
    activeCategory = localizedCategory;
    activeCategoryButton = trigger;
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-pressed", "true");
    renderFilters();
    const generation = interactionGeneration;
    const conversation = getAssistantConversationOrchestrator(document);
    const sequence = conversation.observability().asyncSequence;
    const previousPublishedLocations = publishedLocations;
    void loadPublishedLocations().then(() => {
      if (
        !destroyed &&
        previousPublishedLocations !== publishedLocations &&
        conversation.isCurrentSequence(sequence) &&
        generation === interactionGeneration &&
        activeStage === "filters" &&
        activeCategory?.value === category.value
      )
        renderFilters(false);
    });
  };

  const openCategoryByValue = (categoryValue: string): boolean => {
    const normalized = normalizeSearchText(categoryValue);
    const category = currentCategories().find(
      (candidate) => normalizeSearchText(candidate.value) === normalized,
    );
    if (!category) return false;
    const visibleTrigger =
      contextualRailScroll?.querySelector<HTMLButtonElement>(
        `[data-assistant-category="${category.value}"]`,
      ) ?? null;
    const legacyTrigger = document.getElementById(
      getAssistantCategoryButtonId(category.value),
    );
    const trigger =
      visibleTrigger ??
      (legacyTrigger instanceof HTMLButtonElement ? legacyTrigger : null);
    if (!(trigger instanceof HTMLButtonElement)) return false;
    openCategory(category, trigger);
    return true;
  };

  const renderMapOnlyLocations = async (
    locations: readonly ExploreMapLocation[],
    category?: string,
  ): Promise<boolean> => {
    if (!geospatialEngine?.initialized) return false;
    const generation = ++interactionGeneration;
    if (activeStage === "tour") immersiveTourController?.destroy();
    clearTourPresentation(document);
    removeAssistantFlowResults(document);
    exploreFlowBottomSheet?.hide();
    resetCategoryTriggerState();
    activeCategory = undefined;
    activeCategoryButton = undefined;
    activePlace = undefined;
    activeSearchQuery = "";
    restoreCurrentFlow = undefined;
    activeStage = "menu";
    clearExploreRuntimeStatus();
    showMainMenu();
    const rendering = renderLocationsOnMap(locations, category);
    restoreCategoryRail();
    await rendering;
    return (
      generation === interactionGeneration &&
      document.getElementById("map")?.dataset.exploreState === "ready"
    );
  };

  const openMarkerMembers = (
    members: readonly ExploreMapLocation[],
    forceDatasetExit = false,
  ): void => {
    const generation = datasetGeneration;
    clusterSheetEpoch += 1;
    const previousStage = activeStage;
    const previousFlow = restoreCurrentFlow;
    const previousFocus = document.activeElement;
    const previousPlace = activePlaceLocation;
    const previousInteraction = interactionGeneration;
    const previousLocale = currentLocale();
    const detailMessage =
      previousStage === "detail" && activePlace
        ? document.getElementById(ASSISTANT_FLOW_MESSAGE_ID)
        : null;
    const exitToDataset =
      forceDatasetExit ||
      (previousStage === "places" && activeMarkerMembers !== undefined) ||
      (previousStage === "detail" && (!detailMessage || !previousPlace));
    const viewportTicket = detailMessage ? viewportRestorer.capture() : null;
    const restoreDetailActions = refreshSavedPlaceActions;
    // Keep the real nodes, including gallery position and event handlers.
    detailMessage?.remove();
    activeStage = "places";
    activeMarkerMembers = members;
    const restore = (): void => {
      if (
        generation !== datasetGeneration ||
        destroyed ||
        closeMarkerList !== restore
      )
        return;
      if (
        !exitToDataset &&
        detailMessage &&
        (previousPlace !== activePlaceLocation ||
          previousInteraction !== interactionGeneration)
      )
        return;
      closeMarkerList = undefined;
      refreshMarkerList = undefined;
      activeMarkerMembers = undefined;
      if (exitToDataset) {
        returnFromInvalidatedCluster();
        return;
      }
      restoreCurrentFlow = previousFlow;
      activeStage = previousStage;
      if (detailMessage) {
        document.getElementById(ASSISTANT_FLOW_RESULTS_ID)?.remove();
        const clusterMessage = document.getElementById(
          ASSISTANT_FLOW_MESSAGE_ID,
        );
        if (clusterMessage) clusterMessage.replaceWith(detailMessage);
        else assistantMessagesArea(document)?.appendChild(detailMessage);
        // Only restore the saved viewport when the original presentation is
        // still current. A close/reopen or locale change discards its ticket.
        viewportRestorer.arm(viewportTicket);
        restoreDetailActions();
        const resolvedDetail = activePlaceDetail;
        if (previousPlace && !ownsVisiblePresentation()) {
          void selectLocation(previousPlace, "restore");
          return;
        }
        if (
          resolvedDetail &&
          resolvedDetail.location === previousPlace &&
          !detailMessage.dataset.placeDetailVisual &&
          !detailMessage.dataset.conversationTurnId
        )
          placeDetailStyles.run(() => {
            if (
              activeStage !== "detail" ||
              activePlaceDetail !== resolvedDetail ||
              activePlaceLocation !== previousPlace ||
              document.getElementById(ASSISTANT_FLOW_MESSAGE_ID) !==
                detailMessage
            )
              return;
            renderPlaceDetailMessage(
              resolvedDetail.location,
              resolvedDetail.categoryLabel,
              resolvedDetail.description,
              undefined,
              {
                placeId: resolvedDetail.placeId,
                media: resolvedDetail.media ?? null,
              },
            );
          });
        if (
          previousPlace &&
          "source" in previousPlace &&
          previousPlace.source === "canonical" &&
          activePlaceDetail?.location !== previousPlace
        )
          void selectLocation(previousPlace, "restore");
        else if (previousPlace && previousLocale !== currentLocale())
          void selectLocation(previousPlace, "locale");
        // The bound dock consumes its own ticket. A stale or absent binding
        // must not restore scroll on another place or another panel.
        viewportRestorer.apply();
      } else if (previousFlow) previousFlow();
      else {
        removeAssistantFlowResults(document);
        restoreCategoryRail();
        showMainMenu();
      }
      emitStateChange();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
        previousFocus.focus();
    };
    closeMarkerList = restore;
    let initialRender = true;
    const render = (): void => {
      if (
        generation !== datasetGeneration ||
        destroyed ||
        closeMarkerList !== restore
      )
        return;
      const focused = document.activeElement;
      const focusedValue =
        focused instanceof HTMLElement &&
        focused.closest("#assistant-category-rail, #assistant-category-results")
          ? focused.dataset.value
          : undefined;
      const options: readonly {
        label: string;
        value: string;
        action: string;
        location?: ExploreMapLocation;
      }[] = [
        ...members.map((location, index) => ({
          label: `${location.name} · ${currentCategories().find((category) => category.value === location.category)?.label ?? location.category}`,
          value: `member:${index}`,
          action: "location",
          location,
        })),
        {
          label: getV1ExploreLabel("back", currentLocale()),
          value: "back-cluster",
          action: "back-cluster",
        },
      ];
      const first = renderFlow(
        discoveryClusterLabel(members.length, currentLocale()),
        options,
        (option) => {
          if (
            generation !== datasetGeneration ||
            destroyed ||
            closeMarkerList !== restore
          )
            return;
          if (!option.location) {
            restore();
            return;
          }
          const returnLocations = visibleLocations;
          const category = datasetCategory;
          const returnAction = (): void => {
            activePlace = undefined;
            clearAdmissions();
            activePlaceLocation = undefined;
            activePlaceDetail = undefined;
            activePlaceActionValues = Object.freeze([]);
            const returnToDataset = exitToDataset || previousStage === "detail";
            activeStage = returnToDataset ? "places" : previousStage;
            restoreCurrentFlow = returnToDataset ? undefined : previousFlow;
            datasetGeneration += 1;
            void renderLocationsOnMap(returnLocations, category, false, true);
            openMarkerMembers(members, returnToDataset);
          };
          if (!scope || !inScope(option.location, scope)) return;
          const selectedLocation = resolveExplorePlaceIdentity(
            option.location,
            scope.destinationId,
          );
          void selectLocation(selectedLocation);
          const selectedEpoch = detailSheetEpoch;
          if (
            !destroyed &&
            activeStage === "detail" &&
            activePlaceLocation === selectedLocation &&
            generation === datasetGeneration
          ) {
            returnToMarkerList = () => {
              if (
                destroyed ||
                activeStage !== "detail" ||
                activePlaceLocation !== selectedLocation ||
                detailSheetEpoch !== selectedEpoch ||
                datasetGeneration !== generation
              )
                return false;
              returnAction();
              return true;
            };
          }
        },
      );
      if (initialRender) first?.focus();
      else if (focusedValue) {
        Array.from(
          document.querySelectorAll<HTMLElement>(
            "#assistant-category-rail [data-value]",
          ),
        )
          .find((element) => element.dataset.value === focusedValue)
          ?.focus({ preventScroll: true });
      }
      initialRender = false;
    };
    refreshMarkerList = render;
    render();
    emitStateChange();
  };

  const execute = async (
    command: ExploreLocationsCommand,
    onSuperseded?: () => void,
  ): Promise<boolean> => {
    if (destroyed || !scope || (context() && !canonicalPlaceRuntimeAvailable()))
      return false;
    if (
      command.type === "apply_option" &&
      command.value.startsWith("place-action:photos:")
    ) {
      if (
        !ownsVisiblePresentation() ||
        !readActivePlaceDetail(command.value) ||
        !activePlaceActionValues.includes(command.value)
      )
        return false;
      return new Promise<boolean>((resolve) => {
        handlePlaceAction(command.value, command.inputPhotoAction, resolve);
      });
    }
    const findCanonicalLocation = (placeId: string, shared = false) =>
      (shared
        ? publishedLocations
        : [
            ...visibleLocations,
            ...(activeStage === "menu" && !visibleLocations.length
              ? initialLocations
              : []),
            ...runtimeLocations(),
          ]
      ).find(
        (candidate) =>
          inScope(candidate, scope) &&
          "source" in candidate &&
          candidate.source === "canonical" &&
          "placeId" in candidate &&
          (shared
            ? canonicalPlaceRuntimeAvailable() &&
              "destinationId" in candidate &&
              candidate.destinationId === scope?.destinationId &&
              candidate.placeId === placeId
            : candidate.placeId?.trim() === placeId.trim()),
      );
    if (command.type === "select_place_id") {
      const shared = command.origin === "share";
      if (shared && !/^[a-z0-9][a-z0-9_-]{0,159}$/u.test(command.placeId))
        return false;
      const known = findCanonicalLocation(command.placeId, shared);
      if (known) {
        catalogCommandGeneration += 1;
        await selectLocation(
          known,
          "selection",
          command.origin === "marker" ? "marker" : undefined,
        );
        return true;
      }
    }
    if (command.type === "open_category") {
      const normalized = normalizeSearchText(command.category);
      if (
        !currentCategories().some(
          (category) => normalizeSearchText(category.value) === normalized,
        )
      )
        return false;
      // Discover chips enter here without an Assistant input turn.
      getAssistantConversationOrchestrator(document).issueSequence();
    }
    if (
      canonicalPlaceRuntimeAvailable() &&
      [
        "open_category",
        "map_filter_category",
        "show_all_locations",
        "show_all",
        "select_place_id",
        "select_place",
      ].includes(command.type)
    ) {
      const generation = interactionGeneration;
      const request = ++catalogCommandGeneration;
      const clusterEpoch = clusterSheetEpoch;
      const conversation = getAssistantConversationOrchestrator(document);
      const sequence = conversation.observability().asyncSequence;
      await loadPublishedLocations();
      if (
        destroyed ||
        (context() && !canonicalPlaceRuntimeAvailable()) ||
        !conversation.isCurrentSequence(sequence) ||
        clusterEpoch !== clusterSheetEpoch ||
        request !== catalogCommandGeneration ||
        generation !== interactionGeneration
      ) {
        onSuperseded?.();
        return false;
      }
    }
    if (command.type === "select_marker") {
      let members = markerRegistry.get(command.markerId);
      if (!members && visibleLocations.length === 0 && activeStage === "menu") {
        members = initialRegistry.get(command.markerId);
        if (members) {
          installDataset(initialLocations, "places", []);
          void renderLocationsOnMap(initialLocations, "places", false, true);
        }
      }
      if (!members || activeStage === "tour") return false;
      if (members.length === 1) {
        await selectLocation(members[0]!);
      } else openMarkerMembers(members);
      return true;
    }
    if (command.type === "open_category") {
      return openCategoryByValue(command.category);
    }

    if (command.type === "show_search_results") {
      refreshSearchPage = command.refreshOnReturn;
      interactionGeneration += 1;
      const results = uniqueExplorePlaceIdentities(
        command.results.filter(
          (result) =>
            inScope(result, scope) &&
            result.name.trim().length > 0 &&
            result.category.trim().length > 0 &&
            Number.isFinite(result.latitude) &&
            Number.isFinite(result.longitude) &&
            result.latitude >= -90 &&
            result.latitude <= 90 &&
            result.longitude >= -180 &&
            result.longitude <= 180,
        ),
      ).slice(0, 20);
      renderSearchPlaces(
        results,
        getV1ExploreUiCopy(currentLocale()).searchResults(
          command.query,
          results.length,
        ),
        command.query,
        command.status ?? (results.length === 0 ? "empty" : "ready"),
        command.statusText,
        Object.freeze([
          ...(command.category && categoryValues.has(command.category)
            ? [{ kind: "category" as const, value: command.category }]
            : []),
          ...(command.query.trim()
            ? [{ kind: "search" as const, value: command.query }]
            : []),
        ]),
      );
      return true;
    }

    if (command.type === "back_from_place") {
      if (activeStage !== "detail" || !activePlace) return false;
      await returnFromPlaceDetail();
      return true;
    }

    if (command.type === "back_to_menu") {
      backToMenu();
      return true;
    }

    if (command.type === "back_to_filters") {
      if (!activeCategory) return false;
      interactionGeneration += 1;
      renderFilters();
      return true;
    }

    if (command.type === "map_filter_category") {
      const locations = runtimeLocations(command.category);
      if (locations.length === 0) return false;
      return renderMapOnlyLocations(locations, command.category);
    }

    if (command.type === "show_all_locations") {
      return renderMapOnlyLocations(runtimeLocations());
    }

    if (command.type === "select_place_id") {
      const location = findCanonicalLocation(
        command.placeId,
        command.origin === "share",
      );
      if (!location) return false;
      await selectLocation(
        location,
        "selection",
        command.origin === "marker" ? "marker" : undefined,
      );
      return true;
    }

    if (command.type === "select_place") {
      const matches = runtimeLocations(command.category).filter((candidate) =>
        [
          candidate.name,
          ...("aliases" in candidate ? (candidate.aliases ?? []) : []),
        ].some(
          (name) =>
            normalizeSearchText(name) === normalizeSearchText(command.place),
        ),
      );
      const location = matches.length === 1 ? matches[0] : undefined;
      if (!location) return false;
      if (activeCategory?.value !== location.category) {
        if (!openCategoryByValue(location.category)) return false;
      }
      await selectLocation(location);
      return true;
    }

    if (!activeCategory) return false;
    const allLocations = runtimeLocations(activeCategory.value);

    if (command.type === "show_all") {
      interactionGeneration += 1;
      renderPlaces(
        allLocations,
        getV1ExploreUiCopy(currentLocale()).allPrompt(
          activeCategory.label,
          allLocations.length,
        ),
      );
      return true;
    }

    const flowOptions = getV1ExploreSubcategoryOptions(
      activeCategory.value,
      currentLocale(),
      scope?.destinationId,
    );
    if (command.type === "show_nearby") {
      const nearby = flowOptions.find((option) => option.action === "nearby");
      if (!nearby) return false;
      await applyFlowOption(nearby, onSuperseded);
      return true;
    }

    const normalized = normalizeSearchText(command.value);
    const option = flowOptions.find(
      (candidate) =>
        normalizeSearchText(candidate.value) === normalized ||
        normalizeSearchText(candidate.label) === normalized,
    );
    if (!option) return false;
    await applyFlowOption(option, onSuperseded);
    return true;
  };

  immersiveTourController = createV1ImmersiveTourController({
    document,
    render(request) {
      const flowOptions = request.options.map((option) =>
        Object.freeze({
          ...option,
          action: "tour-control" as const,
        }),
      );
      const first = renderFlow(
        request.accessibleLabel,
        flowOptions,
        (option) => request.onSelect(option.value),
        request.content,
      );
      first?.focus();
    },
    activateMap(tourId) {
      const tourSelect = document.getElementById("tour-select");
      const mapElement = document.getElementById("map");
      const MutationObserverCtor = document.defaultView?.MutationObserver;
      if (
        !(tourSelect instanceof HTMLSelectElement) ||
        !mapElement ||
        !MutationObserverCtor
      ) {
        if (tourSelect instanceof HTMLSelectElement) {
          tourSelect.value = tourId;
          tourSelect.dispatchEvent(new Event("change", { bubbles: true }));
        }
        return;
      }

      return new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error): void => {
          if (settled) return;
          settled = true;
          observer.disconnect();
          document.defaultView?.clearTimeout(timeoutId);
          if (error) reject(error);
          else resolve();
        };
        const inspectState = (): void => {
          if (
            mapElement.dataset.tourState === "ready" &&
            mapElement.dataset.activeTour === tourId
          ) {
            finish();
            return;
          }
          if (mapElement.dataset.tourState === "error") {
            finish(new Error(`Unable to activate tour ${tourId} on the map.`));
          }
        };
        const observer = new MutationObserverCtor(inspectState);
        const timeoutId = document.defaultView?.setTimeout(
          () =>
            finish(
              new Error(
                `Timed out activating tour ${tourId} after ${TOUR_ACTIVATION_TIMEOUT_MS}ms.`,
              ),
            ),
          TOUR_ACTIVATION_TIMEOUT_MS,
        );

        observer.observe(mapElement, {
          attributes: true,
          attributeFilter: ["data-tour-state", "data-active-tour"],
        });
        tourSelect.value = tourId;
        tourSelect.dispatchEvent(new Event("change", { bubbles: true }));
        inspectState();
      });
    },
    async deactivateMap() {
      clearTourPresentation(document);
      if (geospatialEngine?.initialized) {
        try {
          await replaceMarkersSerial([]);
        } catch (error) {
          setExploreRuntimeStatus({ kind: "map-error", error });
        }
      }
      const mapElement = document.getElementById("map");
      mapElement?.setAttribute("data-map-marker-count", "0");
      mapElement?.removeAttribute("data-active-tour");
      mapElement?.setAttribute("data-tour-state", "idle");
    },
    focusStop(stop) {
      const map = currentMap() as ImmersiveTourMapLike | undefined;
      if (map?.flyTo) {
        map.flyTo({
          center: [stop.position.longitude, stop.position.latitude],
          zoom: 15,
          pitch: 55,
          bearing: 0,
          duration: 1800,
          essential: true,
        });
        return;
      }
      if (map) {
        map.setCenter([stop.position.longitude, stop.position.latitude]);
        map.setZoom?.(15);
        return;
      }
      if (geospatialEngine?.initialized) {
        void geospatialEngine.setCenter(stop.position);
      }
    },
    highlightStop(index) {
      document
        .querySelectorAll<HTMLElement>(".tour-stop-marker")
        .forEach((marker) => {
          marker
            .querySelector<HTMLElement>(".tour-stop-pin")
            ?.classList.toggle(
              "tour-stop-active",
              marker.dataset.stopIndex === String(index),
            );
        });
    },
    onShowTours() {
      if (activeCategory?.value === "tours") {
        renderFilters();
        return;
      }
      openCategoryByValue("tours");
    },
    onExploreMap() {
      void renderMapOnlyLocations(runtimeLocations());
    },
    onMainMenu() {
      backToMenu();
    },
    onStateChange(tourState) {
      const mapElement = document.getElementById("map");
      if (tourState.stage === "idle" || !tourState.tourId) {
        mapElement?.removeAttribute("data-tour-flow-stage");
        mapElement?.removeAttribute("data-tour-flow-id");
        mapElement?.removeAttribute("data-tour-stop-index");
        mapElement?.removeAttribute("data-tour-total-stops");
      } else {
        mapElement?.setAttribute("data-tour-flow-stage", tourState.stage);
        mapElement?.setAttribute("data-tour-flow-id", tourState.tourId);
        mapElement?.setAttribute(
          "data-tour-stop-index",
          String(tourState.currentStopIndex),
        );
        mapElement?.setAttribute(
          "data-tour-total-stops",
          String(tourState.totalStops),
        );
      }
      emitStateChange();
    },
  });

  const refreshCategoryPresentation = (): void => {
    const localized = currentCategories();
    for (const category of localized) {
      const button = document.getElementById(
        getAssistantCategoryButtonId(category.value),
      );
      if (!(button instanceof HTMLButtonElement)) continue;
      button.textContent = category.label;
      button.setAttribute(
        "aria-label",
        getV1ExploreUiCopy(currentLocale()).categoryAria(
          category.label,
          category.count,
        ),
      );
      if (activeCategory?.value === category.value) activeCategory = category;
    }
  };

  for (const category of currentCategories()) {
    const button = document.querySelector<HTMLButtonElement>(
      `.assistant-options .assistant-option-btn[data-value="${category.value}"]`,
    );
    if (!button) continue;

    button.id = getAssistantCategoryButtonId(category.value);
    button.dataset.exploreCategory = category.value;
    button.setAttribute("aria-controls", ASSISTANT_FLOW_RESULTS_ID);
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-pressed", "false");
    button.setAttribute(
      "aria-label",
      getV1ExploreUiCopy(currentLocale()).categoryAria(
        category.label,
        category.count,
      ),
    );

    mainMenuContainer ??=
      button.closest<HTMLElement>(".assistant-options") ?? undefined;

    const onCategoryClick: EventListener = (event) => {
      event.stopImmediatePropagation();
      openCategory(category, button);
    };

    button.addEventListener("click", onCategoryClick);
    categoryListeners.set(button, onCategoryClick);
  }

  // The app shell ships English fallback labels while the runtime locale can
  // already be PT/ES/HE before this control is installed. Reconcile both the
  // visible labels and accessible names immediately, not only after a later
  // <html lang> mutation.
  refreshCategoryPresentation();
  restoreCategoryRail();

  const MutationObserverCtor = document.defaultView?.MutationObserver;
  const localeObserver = MutationObserverCtor
    ? new MutationObserverCtor((records) => {
        clearCatalogControls();
        if (
          records.some(
            (record) =>
              record.attributeName?.startsWith("data-destination-") &&
              record.oldValue !==
                document.documentElement.getAttribute(record.attributeName),
          )
        )
          shopEpoch++;
        if (!records.some((record) => record.attributeName === "lang")) return;
        refreshCategoryPresentation();
        if (activeStage === "menu") restoreCategoryRail();
        if (exploreRuntimeStatusDescriptor) renderExploreRuntimeStatus();
        if (activeStage === "filters" && activeCategory) renderFilters();
        if (activeStage === "places")
          (refreshMarkerList ?? restoreCurrentFlow)?.();
        if (activeStage === "detail" && activePlace) {
          const location =
            activePlaceLocation ??
            (scope === morroScope
              ? resolveExploreLocationByName(activePlace, activeCategory?.value)
              : undefined);
          if (location) void selectLocation(location, "locale");
        }
        if (activeStage === "tour") immersiveTourController?.refreshLocale();
      })
    : null;
  localeObserver?.observe(document.documentElement, {
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [
      "lang",
      "data-destination-id",
      "data-destination-state",
      "data-destination-source",
    ],
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || activeStage === "menu") return;
    if (closeMarkerList && activeStage !== "detail") {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeMarkerList();
      return;
    }
    if (activeStage === "detail") {
      event.preventDefault();
      event.stopImmediatePropagation();
      void returnFromPlaceDetail();
      return;
    }
    if (!document.getElementById(ASSISTANT_FLOW_RESULTS_ID)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    backToMenu();
  };

  const onAssistantOptionSelected = (event: Event): void => {
    if (!(event instanceof CustomEvent)) return;
    const detail: unknown = event.detail;
    if (!detail || typeof detail !== "object") return;
    const candidate: unknown = Reflect.get(detail, "value");
    const value = typeof candidate === "string" ? candidate : "";
    const sourceCandidate: unknown = Reflect.get(detail, "source");
    const source = typeof sourceCandidate === "string" ? sourceCandidate : "";

    if (activeStage === "menu") {
      const isUnifiedCategory =
        source === "unified-category-rail" &&
        currentCategories().some(
          (category) =>
            normalizeSearchText(category.value) === normalizeSearchText(value),
        );
      if (!isUnifiedCategory) return;
      event.stopImmediatePropagation();
      openCategoryByValue(value);
      return;
    }

    if (
      activeStage === "detail" &&
      activeCategory &&
      value === `[sub]${activeCategory.value}`
    ) {
      event.stopImmediatePropagation();
      interactionGeneration += 1;
      const locations =
        placeReturnLocations.length > 0
          ? placeReturnLocations
          : runtimeLocations(activeCategory.value);
      renderPlaces(
        locations,
        placeReturnMessage ||
          getV1ExploreUiCopy(currentLocale()).chooseOther(activeCategory.label),
      );
      return;
    }

    if (!isBackToMenuValue(value)) return;
    event.stopImmediatePropagation();
    backToMenu(false);
  };

  const onTourStopRequested = (event: Event): void => {
    if (activeStage !== "tour" || !(event instanceof CustomEvent)) return;
    const detail: unknown = event.detail;
    if (!detail || typeof detail !== "object") return;
    const tourIdCandidate: unknown = Reflect.get(detail, "tourId");
    const stopIdCandidate: unknown = Reflect.get(detail, "stopId");
    if (
      typeof tourIdCandidate !== "string" ||
      typeof stopIdCandidate !== "string"
    ) {
      return;
    }
    if (
      immersiveTourController?.goToStopById(tourIdCandidate, stopIdCandidate)
    ) {
      event.stopImmediatePropagation();
    }
  };

  document.addEventListener("keydown", onKeyDown);
  document.addEventListener(
    "morro:assistant-option-selected",
    onAssistantOptionSelected,
  );
  document.addEventListener("morro:tour-stop-requested", onTourStopRequested);

  const catalog = {
    setPlaceDestination(d: Parameters<typeof exploreScope>[0]) {
      const next = exploreScope(d);
      const expected = document.documentElement.dataset.destinationId;
      if (
        (expected && expected !== next.destinationId) ||
        (scope && scope !== next)
      )
        throw new Error("EXPLORE_SCOPE_CHANGED");
      scope = next;
    },
  };
  const onPlaceDestination = (
    d: Parameters<typeof exploreScope>[0] & {
      readonly modules?: Readonly<Record<string, boolean>>;
      readonly timezone?: string;
      readonly currency?: string;
    },
  ): void => {
    shopEpoch++;
    if (activePlaceDetail?.shop) clearCatalogControls();
    if (admissionOwner) clearAdmissions();
    admissionOwner = undefined;
    stayOwner?.cancel?.();
    stayOwner = undefined;
    catalog.setPlaceDestination(d);
    if (d.modules?.map === true && d.timezone?.trim()) {
      try {
        stayOwner = {
          id: d.id,
          clock: new Intl.DateTimeFormat("sv-SE", { timeZone: d.timezone }),
        };
      } catch {
        // An unknown local day cannot authorize a date inquiry.
      }
    }
    if (
      d.timezone &&
      d.currency &&
      d.modules?.map === true &&
      d.modules.marketplace === true &&
      d.modules.payments === false
    ) {
      admissionOwner = {
        id: d.id,
        timezone: d.timezone,
        currency: d.currency,
        modules: {
          map: d.modules.map,
          marketplace: d.modules.marketplace,
          payments: d.modules.payments,
        },
      };
    }
    ticketModules = d.modules;
    discardStaleEstimate();
  };

  return Object.freeze({
    async prepareExternalTour() {
      if (destroyed) return null;
      placeCamera.invalidate("external");
      externalTourOwnsMap = true;
      datasetCriteria = Object.freeze([]);
      placeReturnCriteria = Object.freeze([]);
      geometryElement?.removeAttribute("data-explore-criteria");
      interactionGeneration += 1;
      datasetGeneration += 1;
      renderGeneration += 1;
      const geometryGeneration = ++datasetGeometryGeneration;
      clearDatasetGeometry();
      markerRegistry.clear();
      initialRegistry.clear();
      activeMarkerMembers = undefined;
      visibleLocations = Object.freeze([]);
      closeMarkerList = undefined;
      refreshMarkerList = undefined;
      returnToMarkerList = undefined;
      restoreCurrentFlow = undefined;
      retainedMenuContext = false;
      if (activeStage !== "tour") {
        removeAssistantFlowResults(document);
        exploreFlowBottomSheet?.hide();
        resetCategoryTriggerState();
        activeStage = "menu";
        activeCategory = undefined;
        activeCategoryButton = undefined;
        activePlace = undefined;
        activePlaceLocation = undefined;
        activePlaceActionValues = Object.freeze([]);
        activeSearchQuery = "";
        placeReturnLocations = Object.freeze([]);
        placeReturnMessage = "";
        placeReturnIsSearch = false;
        refreshSearchPage = undefined;
        restoreCategoryRail();
        showMainMenu();
        clearExploreRuntimeStatus();
      }
      geometryElement?.removeAttribute("data-explore-category");
      geometryElement?.removeAttribute("data-explore-place");
      geometryElement?.setAttribute("data-explore-stage", activeStage);
      geometryElement?.setAttribute("data-explore-state", "loading");
      emitStateChange();
      const isCurrent = (): boolean =>
        !destroyed &&
        externalTourOwnsMap &&
        geometryGeneration === datasetGeometryGeneration;
      await markerQueue.catch(() => undefined);
      if (!isCurrent()) return null;
      return Object.freeze({
        isCurrent,
        runSelection<T>(operation: () => Promise<T>): Promise<T | null> {
          const requested = ++renderGeneration;
          const work = markerQueue
            .catch(() => undefined)
            .then(async () => {
              if (!isCurrent() || requested !== renderGeneration) return null;
              return operation();
            });
          markerQueue = work.then(
            () => undefined,
            () => undefined,
          );
          return work;
        },
        publishGeometry(
          locations: readonly Readonly<{
            name: string;
            latitude: number;
            longitude: number;
          }>[],
        ) {
          if (!isCurrent()) return false;
          const actualLocations = locations.map((location) =>
            Object.freeze({
              name: location.name,
              category: "tours",
              latitude: location.latitude,
              longitude: location.longitude,
            }),
          );
          if (!categoryBounds(actualLocations)) return false;
          visibleLocations = Object.freeze(actualLocations);
          syncLocationCounts();
          publishDatasetGeometry();
          geometryElement?.setAttribute(
            "data-explore-criteria",
            JSON.stringify(datasetCriteria),
          );
          geometryElement?.setAttribute("data-explore-state", "ready");
          emitStateChange();
          return true;
        },
      });
    },
    execute,
    canOpenTicketing,
    openCurrentOffers,
    readLocalEstimate,
    getState: stateSnapshot,
    loadPublishedLocations,
    refreshSavedPlaceActions: () => refreshSavedPlaceActions(),
    close: () => backToMenu(),
    categories: (locale: AssistantLocale) =>
      scope === morroScope
        ? getExploreLocationsCategories(locale)
        : currentCategories(locale),
    setPlaceDestination: onPlaceDestination,
    setGeospatialEngine(
      engine: GeospatialEngine | undefined,
      isLeaflet = false,
    ) {
      const previous = geospatialEngine;
      if (previous && previous !== engine) {
        renderGeneration += 1;
        markerQueue = markerQueue
          .catch(() => undefined)
          .then(() => previous.replaceMarkers([]))
          .catch(() => undefined);
      }
      geospatialEngine = engine;
      if (visibleLocations.length > 0) {
        void renderLocationsOnMap(
          visibleLocations,
          datasetCategory,
          activeStage === "detail" && visibleLocations.length === 1,
          false,
          datasetCriteria,
        );
        return;
      }
      const initialLeaflet =
        !previous &&
        isLeaflet &&
        document.body?.dataset.mdCameraRestored !== "true";
      void loadHybridGlobalMarkers(initialLeaflet);
    },
    createInitialDiscoveryMarkers(locations: readonly ExploreMapLocation[]) {
      if (scope !== morroScope) return [];
      if (locations !== initialSourceLocations) {
        initialGeneration += 1;
        initialSourceLocations = locations;
        initialLocations = uniqueExplorePlaceIdentities(locations);
      }
      return groupedMarkers(
        initialLocations,
        initialRegistry,
        `initial:${initialGeneration}`,
      );
    },
    setNativeMap(map: MapboxGlMapLike | undefined) {
      const previousMap = nativeMap ?? currentMap();
      detachNativeMap?.();
      detachNativeMap = undefined;
      nativeMap = map;
      if (previousMap !== (nativeMap ?? currentMap()))
        placeCamera.invalidate(activeStage === "detail" ? "detail" : "dataset");
      if (!map?.project || !map.on || !map.off) return;
      const redraw = (): void => {
        if (cameraRedrawQueued || destroyed || nativeMap !== map) return;
        cameraRedrawQueued = true;
        queueMicrotask(() => {
          cameraRedrawQueued = false;
          if (
            destroyed ||
            nativeMap !== map ||
            externalTourOwnsMap ||
            document.getElementById("map")?.dataset.tourState === "switching" ||
            document.getElementById("map")?.dataset.tourState === "ready" ||
            activeStage === "detail" ||
            activeStage === "tour" ||
            visibleLocations.length === 0
          )
            return;
          void renderLocationsOnMap(
            visibleLocations,
            datasetCategory,
            false,
            true,
          );
        });
      };
      for (const event of ["zoomend", "moveend", "resize"])
        map.on(event, redraw);
      detachNativeMap = () => {
        for (const event of ["zoomend", "moveend", "resize"])
          map.off?.(event, redraw);
      };
    },
    destroy() {
      clearCatalogControls();
      clearAdmissions();
      viewportRestorer.cancel();
      detailLifecycle?.dispose();
      detailLifecycle = undefined;
      placeCamera.destroy();
      placeDetailStyles.cancel();
      detailMinimizeButton?.removeEventListener(
        "click",
        placeDetailStyles.cancel,
      );
      document.removeEventListener(
        ASSISTANT_CLOSE_REQUEST_EVENT,
        placeDetailStyles.cancel,
      );
      if (externalTourOwnsMap) clearTourPresentation(document);
      destroyed = true;
      const previous = geospatialEngine;
      markerQueue = markerQueue
        .catch(() => undefined)
        .then(async () => {
          await previous?.replaceMarkers([]);
          const mapElement = document.getElementById("map");
          mapElement?.setAttribute("data-map-marker-count", "0");
          mapElement?.setAttribute("data-tour-state", "idle");
          mapElement?.removeAttribute("data-active-tour");
        })
        .catch(() => undefined);
      renderGeneration += 1;
      datasetGeneration += 1;
      markerRegistry.clear();
      initialRegistry.clear();
      detachNativeMap?.();
      nativeMap = undefined;
      interactionGeneration += 1;
      localeObserver?.disconnect();
      clearExploreRuntimeStatus();
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener(
        "morro:assistant-option-selected",
        onAssistantOptionSelected,
      );
      document.removeEventListener(
        "morro:tour-stop-requested",
        onTourStopRequested,
      );
      immersiveTourController?.destroy();
      immersiveTourController = undefined;
      exploreFlowBottomSheet?.destroy();
      exploreFlowBottomSheet = undefined;
      placeReturnLocations = Object.freeze([]);
      placeReturnCriteria = Object.freeze([]);
      placeReturnMessage = "";
      for (const [button, listener] of categoryListeners) {
        button.removeEventListener("click", listener);
        button.removeAttribute("data-explore-category");
        button.removeAttribute("aria-controls");
        button.removeAttribute("aria-expanded");
        button.removeAttribute("aria-pressed");
      }
      categoryListeners.clear();
      removeAssistantFlowResults(document);
      showMainMenu();
      submenuContainer?.replaceChildren();
      submenu?.classList.add("hidden");
      submenu?.setAttribute("aria-hidden", "true");
      geospatialEngine = undefined;
      activeCategory = undefined;
      activeCategoryButton = undefined;
      activePlace = undefined;
      activePlaceLocation = undefined;
      activePlaceActionValues = Object.freeze([]);
      activeSearchQuery = "";
      activeStage = "menu";
      visibleLocations = Object.freeze([]);
      activeMarkerMembers = undefined;
      retainedMenuContext = false;
      externalTourOwnsMap = false;
      datasetGeometryGeneration += 1;
      clearDatasetGeometry();
      syncLocationCounts();
      restoreCategoryRail();
    },
  });
}

export function registeredWhatsAppUrl(
  contact: unknown,
  value: unknown,
): string | null {
  if (typeof contact !== "string" || typeof value !== "string") return null;
  const normalize = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!/^\+[1-9][0-9 ().-]*$/u.test(trimmed)) return null;
    const digits = trimmed.replace(/[+ ().-]/gu, "");
    return /^[1-9][0-9]{7,14}$/u.test(digits) ? digits : null;
  };
  const number = normalize(contact);
  if (!number || !value.startsWith("whatsapp:")) return null;
  if (normalize(value.slice("whatsapp:".length)) !== number) return null;
  return "https://wa.me/" + number;
}
export function contactAttendantLabel(
  locale: "pt" | "en" | "es" | "he",
): string {
  return {
    pt: "Falar com atendente",
    en: "Contact staff",
    es: "Hablar con un representante",
    he: "לדבר עם נציג",
  }[locale];
}
export function projectMapContactAction<
  T extends { id: string; label: string; value: string; disabled: boolean },
>(action: T, contact: unknown, locale: "pt" | "en" | "es" | "he"): T | null {
  if (action.id !== "whatsapp") return action;
  if (!registeredWhatsAppUrl(contact, action.value)) return null;
  return { ...action, label: contactAttendantLabel(locale) };
}
