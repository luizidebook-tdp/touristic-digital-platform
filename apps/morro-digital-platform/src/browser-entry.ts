import {
  installDiscoverLayer,
  installDiscoverLocation,
  installDiscoverLayersGroup,
} from "./map/discover-map-controls.js";
import { normalizeAssistantVoiceLanguage } from "@touristic/assistant";
import type {
  MapboxGlMapLike,
  MapboxGlMarkerLike,
  MapboxGlModuleLike,
} from "@touristic/geospatial";
import { morroV1SearchCatalog } from "@touristic/search";

import {
  installBrowserAnalyticsConsentPreferences,
  installMorroBrowserAnalytics,
} from "./analytics/browser-analytics.js";
import { installAssistantShellUi } from "./assistant/assistant-shell-ui.js";
import {
  startMorroDigitalBrowser,
  type BrowserDestinationConfig,
} from "./browser.js";
import { morroDeSaoPauloDestination } from "./config/destination.js";
import type { RuntimeEnvironment } from "./config/mapbox-runtime.js";
import {
  getMorroTourById,
  type TourRouteContract,
} from "./config/tour-catalog.js";
import { createMorroTourSelectionController } from "./config/tour-selection.js";
import {
  createLeafletCompatibilitySdk,
  hasLeafletCompatibilitySdk,
} from "./development/leaflet-compatibility-sdk.js";
import { createDevelopmentMapboxSdk } from "./development/mapbox-sdk.js";
import { createManualPlaceSearch } from "./home/manual-place-search.js";
import {
  createEditorialMapLoader,
  createSourceReportedOsmLoader,
} from "./map/public-place-map-client-v2.js";
import {
  exploreScope,
  uniqueExplorePlaceIdentities,
  osmEdition,
  publishedOsmIndex,
} from "./map/explore-canonical-identity.js";
import { installHomeDiscoverNavigation } from "./home/home-discover-navigation.js";
import { bootstrapMorroDigitalApplication } from "./main.js";
import {
  installBrowserNavigationRuntime,
  type BrowserNavigationRuntimeInstall,
} from "./navigation/browser-navigation-runtime-install.js";
import { installPublicOnboarding } from "./onboarding/public-onboarding.js";
import { recordMorroStartupMetric } from "./performance/browser-startup-performance.js";
import {
  installGlobalViewControl,
  type GlobalViewControl,
} from "./map/global-view-control.js";
import {
  type DiscoveryOption,
  legacyPage,
  readPublicPlaceShareId,
} from "./map/explore-locations-control.js";
import {
  destinationPagePresentation,
  takeDestinationStartup,
} from "./destinations/destination-page.js";
import { createV1ExploreMarkerElement } from "./map/explore-marker-element.js";
import { getV1ExploreUiCopy } from "./map/explore-v1-i18n.js";
import { initializeMorroBrowserLocale } from "./runtime/browser-locale.js";
import {
  loadPublicDestination,
  type MorroPublicDestination,
  type ResolvedPublicDestination,
} from "./runtime/public-destination.js";
import { loadMapboxGlSdk } from "./runtime/mapbox-sdk-loader.js";
import { createMapStyleReadinessTracker } from "./runtime/map-style-readiness.js";
import {
  applyRuntimeAccessibilityPresentation,
  formatRuntimeStatus,
  localizedTourStopLabel,
  type RuntimeStatusDescriptor,
} from "./runtime/runtime-accessibility-i18n.js";
import { installPremiumUxModePresenter } from "./ux/premium-ux-mode.js";
import {
  installTouristExperienceSnapshotCapture,
  restoreTouristExperienceSnapshot,
} from "./ux/tourist-experience-snapshot.js";
import { initializeWeatherWidget } from "./weather/weather-widget.js";

interface MorroRuntimeGlobal {
  readonly __MORRO_RUNTIME_ENV__?: RuntimeEnvironment;
}

interface MorroMapboxCompatibilityGlobal {
  mapboxPrimaryInstance: MapboxGlMapLike | undefined;
  mapbox3dInstance: MapboxGlMapLike | undefined;
}

interface ResolvedMapProvider {
  readonly sdk: MapboxGlModuleLike;
  readonly environment: RuntimeEnvironment;
  readonly mode: "real" | "leaflet" | "development";
}

const TOUR_ROUTE_SOURCE = "tour-route-source";
const TOUR_ROUTE_LAYER = "tour-route-layer";
const TOUR_ROUTE_OUTLINE = "tour-route-outline";
const TOUR_CAMERA_DURATION_MS = 2000;
const TOUR_CAMERA_TIMEOUT_MS = 3500;
const DISCOVER_HOME_ZOOM = 14.8;
const DISCOVER_DEFAULT_MAP_STYLE = "mapbox://styles/mapbox/streets-v12";
const DISCOVER_SATELLITE_MAP_STYLE =
  "mapbox://styles/mapbox/satellite-streets-v12";
const DISCOVER_POI_CATEGORIES = Object.freeze([
  "beaches",
  "restaurants",
  "hotels",
  "attractions",
  "nightlife",
  "shops",
  "transport",
] as const);
const SPLASH_VISIBLE_MS = 800;
const SPLASH_FADE_MS = 550;

const legacyMapPage =
  legacyPage(document) && !destinationPagePresentation(document);
const startupDestination = legacyMapPage
  ? undefined
  : takeDestinationStartup(document);

initializeMorroBrowserLocale({ document });
const browserAnalytics = installMorroBrowserAnalytics({ document, window });
const privacyPreferences = installBrowserAnalyticsConsentPreferences({
  document,
  controller: browserAnalytics,
});

const application = bootstrapMorroDigitalApplication(document);
const assistantComposer = document.getElementById("assistant-input-area");
function setAssistantComposerAvailable(available: boolean): void {
  if (!assistantComposer) return;
  assistantComposer.inert = !available;
  if (available) assistantComposer.style.removeProperty("display");
  else assistantComposer.style.setProperty("display", "none", "important");
}
setAssistantComposerAvailable(false);

const initialDiscoverLocations = Object.freeze(
  legacyPage(document)
    ? DISCOVER_POI_CATEGORIES.flatMap((category) =>
        morroV1SearchCatalog
          .filter((location) => location.category === category)
          .slice(0, category === "beaches" ? 2 : 1),
      )
    : [],
);

function installDiscoverCategoryRail(): void {
  const rail = document.getElementById("discover-category-rail");
  if (!rail) return;
  const buttons = Array.from(
    rail.querySelectorAll<HTMLButtonElement>("[data-discover-category]"),
  );

  const synchronizeLabels = (): void => {
    const locale = normalizeAssistantVoiceLanguage(
      document.documentElement.lang,
    );
    const categories = new Map(
      application.exploreLocations
        .categories(locale)
        .map((category) => [category.value, category]),
    );
    for (const button of buttons) {
      const value = button.dataset.discoverCategory ?? "";
      const category = categories.get(value);
      if (!category) continue;
      button.textContent = category.label;
      button.setAttribute(
        "aria-label",
        getV1ExploreUiCopy(locale).categoryAria(category.label, category.count),
      );
    }
  };

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const category = button.dataset.discoverCategory;
      if (!category) return;
      void application.exploreLocations.execute({
        type: "open_category",
        category,
      });
    });
  }

  document.addEventListener("morro:explore-state-changed", () => {
    if (!legacyPage(document)) synchronizeLabels();
    const activeCategory = mapContainer?.dataset.exploreCategory ?? null;
    for (const button of buttons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.discoverCategory === activeCategory),
      );
    }
  });

  const observer = new MutationObserver(synchronizeLabels);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
  });
  synchronizeLabels();
}

installDiscoverCategoryRail();

document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const marker = target.closest<HTMLElement>(".morro-explore-marker");
  if (!marker) return;
  const canonicalPlaceId = marker.dataset.canonicalPlaceId?.trim();
  const markerId = marker.dataset.markerId;
  if (
    !markerId ||
    marker.hidden ||
    marker.getAttribute("aria-hidden") === "true"
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  if (canonicalPlaceId) {
    void application.exploreLocations.execute({
      type: "select_place_id",
      placeId: canonicalPlaceId,
      origin: "marker",
    });
    return;
  }
  void application.exploreLocations.execute({
    type: "select_marker",
    markerId,
  });
});

let manualSearch = createManualPlaceSearch(undefined, null);
let pageSearch = new AbortController();
window.addEventListener("pagehide", () => pageSearch.abort());
window.addEventListener("pageshow", () => {
  if (pageSearch.signal.aborted) pageSearch = new AbortController();
});
const homeNavigation = installHomeDiscoverNavigation({
  document,
  searchPlaces: (query, category, signal) =>
    manualSearch(
      query,
      category,
      signal ? AbortSignal.any([signal, pageSearch.signal]) : pageSearch.signal,
    ),
  openPrivacyPreferences: () => privacyPreferences.open(),
});
document.getElementById("weather-widget")?.setAttribute("hidden", "");

function setupV1ShellInteractions(): void {
  installAssistantShellUi({ document });

  const globeButton = document.getElementById("toggle-globe-view");
  globeButton?.addEventListener("click", () => {
    const active = globeButton.classList.toggle("active");
    globeButton.setAttribute("aria-pressed", String(active));
  });

  document
    .querySelectorAll<HTMLButtonElement>(".assistant-option-btn")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const value = button.dataset.value || button.textContent?.trim() || "";
        document.dispatchEvent(
          new CustomEvent("morro:assistant-option-selected", {
            detail: { value },
          }),
        );
      });
    });
}

setupV1ShellInteractions();
recordMorroStartupMetric(document, performance, "assistant");
installPremiumUxModePresenter({ document });
const publicOnboarding = legacyPage(document)
  ? installPublicOnboarding({ document })
  : null;

function setV1MapboxCompatibilityAliases(
  map: MapboxGlMapLike | undefined,
): void {
  const compatibilityGlobal = globalThis as typeof globalThis &
    MorroMapboxCompatibilityGlobal;
  compatibilityGlobal.mapboxPrimaryInstance = map;
  compatibilityGlobal.mapbox3dInstance = map;
}

let pageLoadSettled = false;
let homeRuntimeReady = false;
let onboardingRevealScheduled = false;

function maybeRevealPublicOnboarding(): void {
  if (
    !publicOnboarding ||
    !pageLoadSettled ||
    !homeRuntimeReady ||
    onboardingRevealScheduled
  )
    return;
  onboardingRevealScheduled = true;
  window.setTimeout(() => {
    publicOnboarding.showIfNeeded();
  }, SPLASH_FADE_MS);
}

function settlePageLoad(): void {
  window.setTimeout(() => {
    document.getElementById("loading-overlay")?.classList.add("fade-out");
    pageLoadSettled = true;
    maybeRevealPublicOnboarding();
  }, SPLASH_VISIBLE_MS);
}

if (document.readyState === "complete") {
  settlePageLoad();
} else {
  window.addEventListener("load", settlePageLoad, { once: true });
}

const developmentEnvironment = Object.freeze({
  VITE_MAPBOX_ACCESS_TOKEN: "development-only-token",
  VITE_MAPBOX_CONTAINER_ID: "map",
  VITE_MAPBOX_STYLE: "development://morro-digital",
  VITE_MAPBOX_INITIAL_ZOOM: String(DISCOVER_HOME_ZOOM),
});

const status = document.getElementById("runtime-status");
const mapContainer = document.getElementById("map");
const tourSelect = document.getElementById("tour-select");
let activeDestination: MorroPublicDestination = morroDeSaoPauloDestination;
let activeRealMap: MapboxGlMapLike | undefined;
let leafletMap: MapboxGlMapLike | undefined;
const mapStyleReadiness = createMapStyleReadinessTracker();
let activeNavigationRuntimeInstall: BrowserNavigationRuntimeInstall | undefined;
let activeGlobalViewControl: GlobalViewControl | undefined;
let activeCurrentLocationMarker: MapboxGlMarkerLike | undefined;
let locationRequest = 0;
let activeDiscoverRecenterCleanup: (() => void) | undefined;
let activeMapLayerCleanup: (() => void) | undefined;
let activeDiscoverPoiMarkers: MapboxGlMarkerLike[] = [];
let activeDiscoverPoiCleanup: (() => void) | undefined;

function toCoreDestinationConfig(
  destination: MorroPublicDestination,
): BrowserDestinationConfig {
  return Object.freeze({
    id: destination.id,
    name: destination.name,
    center: destination.center,
  });
}

function clearBrowserNavigationRuntime(): void {
  setAssistantComposerAvailable(false);
  application.exploreLocations.setNativeMap(undefined);
  activeDiscoverRecenterCleanup?.();
  activeDiscoverRecenterCleanup = undefined;
  activeMapLayerCleanup?.();
  activeMapLayerCleanup = undefined;
  activeDiscoverPoiCleanup?.();
  activeDiscoverPoiCleanup = undefined;
  for (const marker of activeDiscoverPoiMarkers) marker.remove();
  activeDiscoverPoiMarkers = [];
  activeCurrentLocationMarker?.remove();
  activeCurrentLocationMarker = undefined;
  mapContainer?.removeAttribute("data-current-location");
  mapContainer?.removeAttribute("data-geolocation-state");
  activeGlobalViewControl?.destroy();
  activeGlobalViewControl = undefined;
  activeNavigationRuntimeInstall?.destroy();
  activeNavigationRuntimeInstall = undefined;
}

function presentCurrentLocation(
  map: MapboxGlMapLike,
  sdk: MapboxGlModuleLike,
  longitude: number,
  latitude: number,
  openPopup = false,
): void {
  if (activeRealMap !== map && leafletMap !== map) return;
  activeCurrentLocationMarker?.remove();
  const element = document.createElement("div");
  element.className = "md-current-location-marker";
  element.setAttribute("aria-hidden", "true");
  const marker = new sdk.Marker({ element, anchor: "center" }).setLngLat([
    longitude,
    latitude,
  ]);
  if (sdk.Popup && marker.setPopup) {
    marker.setPopup(
      new sdk.Popup({ closeButton: false }).setText("Você está aqui"),
    );
  }
  activeCurrentLocationMarker = marker.addTo(map);
  if (openPopup) activeCurrentLocationMarker.togglePopup?.();
  mapContainer?.setAttribute("data-current-location", "visible");
  mapContainer?.setAttribute("data-geolocation-state", "granted");
}

let initialEditorialLink: (() => Promise<boolean>) | undefined;
async function shouldRestoreMorro(
  search: string,
  initial: (() => Promise<boolean>) | undefined,
): Promise<boolean> {
  const params = new URLSearchParams(search);
  if (!initial || params.size !== 1 || !params.get("editorial")) return true;
  return !(await initial());
}

function installDiscoverPoiMarkers(
  map: MapboxGlMapLike,
  sdk: MapboxGlModuleLike,
  current: () => ResolvedPublicDestination | null,
  sourceScopeOnly = false,
): () => void {
  let initialLocations: ReturnType<typeof uniqueExplorePlaceIdentities> =
    initialDiscoverLocations;
  const discoverInitialMarkers = () =>
    application.exploreLocations.createInitialDiscoveryMarkers(
      initialLocations,
    );
  let refreshPins = false,
    hasPins = false;
  const load = createEditorialMapLoader();
  const loadSource = createSourceReportedOsmLoader();
  let sourceCatalog: Awaited<ReturnType<typeof loadSource>> | null = null;
  let selectSource = homeNavigation.setSourceReported(null);
  let catalog: Awaited<ReturnType<typeof load>> | null = null;
  let selectEditorial = homeNavigation.setEditorial(null);
  const root = document.documentElement;
  const credit = document.createElement("a");
  credit.href = "https://www.openstreetmap.org/copyright";
  credit.textContent = "© OpenStreetMap";
  // Loaded Leaflet panes paint at 1201 even when tile images pass pointer events through.
  credit.style.cssText =
    "position:fixed;left:var(--md-shell-gutter,8px);bottom:calc(var(--md-safe-bottom,0px) + 2px);z-index:1202;background:white;color:black;font-size:12px;line-height:20px;padding:2px 4px;border-radius:3px;pointer-events:auto;";
  let restoreCreditMargin: (() => void) | undefined;
  const reserveCreditMargin = (reserve: boolean) => {
    if (!reserve) {
      restoreCreditMargin?.();
      restoreCreditMargin = undefined;
      return;
    }
    if (restoreCreditMargin) return;
    const name = "--md-shell-bottom";
    const value = root.style.getPropertyValue(name);
    const priority = root.style.getPropertyPriority(name);
    root.style.setProperty(name, "calc(var(--md-safe-bottom,0px) + 28px)");
    const installed = root.style.getPropertyValue(name);
    restoreCreditMargin = () => {
      if (
        root.style.getPropertyValue(name) === installed &&
        !root.style.getPropertyPriority(name)
      )
        root.style.setProperty(name, value, priority);
    };
  };
  let entries: {
    marker: MapboxGlMarkerLike;
    element: HTMLElement;
    mounted: boolean;
    editorialKey?: string;
    sourceKey?: string;
  }[] = [];
  let disposed = false;
  let redrawQueued = false;
  const rebuild = (): void => {
    const activeId =
      document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset.markerId
        : undefined;
    for (const entry of entries) entry.marker.remove();
    entries = discoverInitialMarkers().flatMap((markerModel) => {
      const element = createV1ExploreMarkerElement(markerModel);
      if (!element) return [];
      element.dataset.discoverInitialPoi = "true";
      const marker = new sdk.Marker({ element, anchor: "center" }).setLngLat([
        markerModel.position.longitude,
        markerModel.position.latitude,
      ]);
      return [{ marker, element, mounted: false }];
    });
    for (const item of catalog?.search() ?? []) {
      const element = createV1ExploreMarkerElement({
        id: "explore:" + item.editorialKey,
        label: item.name,
      });
      if (!element) continue;
      const select = selectEditorial;
      element.dataset.discoverInitialPoi = "true";
      element.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!disposed && !element.hidden && element.isConnected)
          select(item.editorialKey);
      });
      const marker = new sdk.Marker({ element, anchor: "center" }).setLngLat([
        item.longitude,
        item.latitude,
      ]);
      entries.push({
        element,
        marker,
        mounted: false,
        editorialKey: item.editorialKey,
      });
    }
    for (const item of sourceCatalog?.search() ?? []) {
      // Keep the complete catalog searchable without mounting markers far outside the viewport.
      if (
        map.project &&
        mapContainer &&
        mapContainer.clientWidth > 0 &&
        mapContainer.clientHeight > 0
      ) {
        const point = map.project([item.longitude, item.latitude]);
        if (
          Number.isFinite(point.x) &&
          Number.isFinite(point.y) &&
          (point.x < -80 ||
            point.y < -80 ||
            point.x > mapContainer.clientWidth + 80 ||
            point.y > mapContainer.clientHeight + 80)
        )
          continue;
      }
      const element = createV1ExploreMarkerElement({
        id: `explore:${item.category}:osm-source:${item.sourceKey}`,
        label: item.name,
      });
      if (!element) continue;
      element.dataset.discoverInitialPoi = "true";
      element.dataset.osmSourceReported = "true";
      const select = selectSource;
      const markerLabel = element.getAttribute("aria-label") ?? item.name;
      element.setAttribute(
        "aria-label",
        `${markerLabel} · ${sourceCatalog?.notice(document.documentElement.lang)[0] ?? "OSM"}`,
      );
      element.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!disposed && !element.hidden && element.isConnected) {
          element.focus({ preventScroll: true });
          select(item.sourceKey);
        }
      });
      const marker = new sdk.Marker({ element, anchor: "center" }).setLngLat([
        item.longitude,
        item.latitude,
      ]);
      entries.push({
        element,
        marker,
        mounted: false,
        sourceKey: item.sourceKey,
      });
    }
    activeDiscoverPoiMarkers = entries.map(({ marker }) => marker);
    mapContainer?.setAttribute(
      "data-discover-poi-count",
      String(entries.length),
    );
    syncVisibility();
    if (activeId)
      entries
        .find(
          ({ element }) =>
            element.dataset.markerId === activeId && !element.hidden,
        )
        ?.element.focus();
  };

  // Only geographic actions cross into the rail. Never project a source
  // key into a commercial place, or derive identity from its display name.
  let choices: readonly DiscoveryOption[] = [];
  const syncVisibility = (): void => {
    const markerCount = Number(mapContainer?.dataset.mapMarkerCount ?? "0");
    const exploreCategory = mapContainer?.dataset.exploreCategory?.trim() ?? "";
    const tourState = mapContainer?.dataset.tourState ?? "idle";
    const activeDiscover =
      document.body.dataset.mdMode === "discover" && tourState === "idle";
    const discover = activeDiscover && markerCount === 0;
    // Commercial marker counts are a legacy visibility guard, not identity.
    const owner = current();
    const governed =
      owner?.source === "destination-owner" &&
      owner.destination.id !== "morro-de-sao-paulo" &&
      owner.destination.id === document.documentElement.dataset.destinationId &&
      owner.destination.modules.map === true;
    const showEditorial = discover;
    const home = discover && exploreCategory.length === 0;
    // A populated governed home uses "places" as the unfiltered dataset key.
    const sourceHome =
      activeDiscover &&
      (exploreCategory.length === 0 ||
        (governed &&
          exploreCategory === "places" &&
          mapContainer?.dataset.exploreStage === "menu" &&
          mapContainer.dataset.exploreState === "ready"));
    const matching = new Set<string>();
    if (
      governed &&
      activeDiscover &&
      (sourceHome ||
        (mapContainer?.dataset.exploreState === "ready" &&
          ["places", "filters"].includes(
            mapContainer.dataset.exploreStage ?? "",
          )))
    ) {
      for (const item of application.exploreLocations.getDiscoverySelection())
        if (
          sourceHome ||
          exploreCategory === "search" ||
          item.category === exploreCategory
        )
          matching.add(item.value);
    }
    // Morro's legacy markers do not pass through the governed catalog.
    if (
      !governed &&
      activeDiscover &&
      !sourceHome &&
      (catalog || sourceCatalog) &&
      mapContainer?.dataset.exploreState === "ready" &&
      (mapContainer.dataset.exploreStage === "places" ||
        (sourceCatalog && mapContainer.dataset.exploreStage === "filters"))
    ) {
      try {
        const criteria: unknown = JSON.parse(
          mapContainer.dataset.exploreCriteria ?? "null",
        );
        if (
          Array.isArray(criteria) &&
          criteria.length > 0 &&
          criteria.length <= 2
        ) {
          let category = "";
          let query = "";
          let valid = true;
          for (const criterion of criteria as unknown[]) {
            if (
              typeof criterion !== "object" ||
              criterion === null ||
              !("kind" in criterion) ||
              !("value" in criterion) ||
              typeof criterion.value !== "string"
            ) {
              valid = false;
              break;
            }
            if (
              criterion.kind === "category" &&
              !category &&
              DISCOVER_POI_CATEGORIES.some((value) => value === criterion.value)
            ) {
              category = criterion.value;
            } else if (
              criterion.kind === "search" &&
              !query &&
              criterion.value.trim()
            ) {
              query = criterion.value;
            } else {
              valid = false;
              break;
            }
          }
          if (
            valid &&
            (exploreCategory === "search" ||
              (exploreCategory === category && query === ""))
          ) {
            if (exploreCategory === "search") {
              if (showEditorial)
                for (const item of catalog?.search(query, category) ?? [])
                  matching.add(item.editorialKey);
              for (const item of sourceCatalog?.search(query, category) ?? [])
                matching.add(item.sourceKey);
            } else {
              for (const option of choices)
                if (
                  option.category === category &&
                  (showEditorial || option.action === "source")
                )
                  matching.add(option.value);
            }
          }
        }
      } catch {
        // Invalid or stale criteria cannot expose editorial markers.
      }
    }
    const nativeDiscovery =
      governed &&
      ["true", "empty"].includes(mapContainer?.dataset.discoveryNative ?? "");
    if (nativeDiscovery && mapContainer) {
      const labels = new Map(
        choices
          .filter((c) => c.action === "source")
          .map((c) => [
            "explore:" + c.category + ":osm-source:" + c.value,
            c.label,
          ]),
      );
      for (const marker of Array.from(
        mapContainer.querySelectorAll<HTMLElement>(".morro-explore-marker"),
      )) {
        const label = labels.get(marker.dataset.markerId ?? "");
        if (label && !marker.dataset.discoverInitialPoi) {
          marker.dataset.osmSourceReported = "true";
          marker.setAttribute("aria-label", label);
        }
      }
    }
    let creditVisible =
      activeDiscover &&
      (hasPins ||
        (nativeDiscovery && mapContainer?.dataset.discoveryNative === "true"));
    for (const entry of entries) {
      const key = entry.editorialKey ?? entry.sourceKey;
      const shouldShow =
        governed && key !== undefined
          ? matching.has(key)
          : home ||
            (key !== undefined && matching.has(key)) ||
            (entry.sourceKey !== undefined && sourceHome);
      if (
        !nativeDiscovery &&
        shouldShow &&
        (entry.editorialKey !== undefined || entry.sourceKey !== undefined)
      )
        creditVisible = true;
      const mount =
        shouldShow &&
        !(nativeDiscovery && (entry.sourceKey || entry.editorialKey));
      if (mount && !entry.mounted) {
        entry.marker.addTo(map);
        entry.mounted = true;
      } else if (!mount && entry.mounted) {
        entry.marker.remove();
        entry.mounted = false;
      }
      entry.element.hidden = !mount;
      entry.element.setAttribute("aria-hidden", String(!mount));
    }
    reserveCreditMargin(
      activeDiscover && !!mapContainer && credit.parentNode === mapContainer,
    );
    // An empty category still displays the OSM basemap on the Leaflet fallback.
    credit.hidden = !(
      creditVisible ||
      (activeDiscover &&
        governed &&
        mapContainer?.classList?.contains("leaflet-container"))
    );
  };

  const onCameraChanged = (): void => {
    if (disposed || redrawQueued || (activeRealMap !== map && !sourceCatalog))
      return;
    redrawQueued = true;
    queueMicrotask(() => {
      redrawQueued = false;
      if (!disposed) rebuild();
    });
  };
  const supportsProjection = Boolean(
    typeof map.project === "function" &&
    typeof map.on === "function" &&
    typeof map.off === "function",
  );
  if (supportsProjection)
    for (const event of ["zoomend", "moveend", "resize"])
      map.on?.(event, onCameraChanged);
  const onExploreStateChanged = (): void => syncVisibility();
  const visibilityObserver = new MutationObserver(syncVisibility);
  if (mapContainer) {
    visibilityObserver.observe(mapContainer, {
      attributes: true,
      attributeFilter: [
        "data-discovery-native",
        "data-map-marker-count",
        "data-explore-category",
        "data-explore-state",
        "data-explore-stage",
        "data-explore-criteria",
        "data-tour-state",
      ],
    });
  }
  visibilityObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ["data-md-mode"],
  });
  document.addEventListener(
    "morro:explore-state-changed",
    onExploreStateChanged,
  );
  let lifetime: AbortController | undefined;
  const clear = () => {
    lifetime?.abort();
    const hadPins = hasPins;
    hasPins = false;
    initialLocations = initialDiscoverLocations;
    if (choices.length) {
      choices = [];
      application.exploreLocations.setDiscoveryOptions(choices);
    }
    credit.remove();
    reserveCreditMargin(false);
    mapContainer?.removeAttribute("data-editorial-state");
    mapContainer?.removeAttribute("data-osm-source-state");
    selectEditorial = homeNavigation.setEditorial(null);
    selectSource = homeNavigation.setSourceReported(null);
    if (catalog || sourceCatalog || hadPins) {
      catalog = null;
      sourceCatalog = null;
      if (!disposed) rebuild();
    }
  };
  const refresh = async () => {
    clear();
    const context = current();
    const lang = root.lang;
    const valid = () =>
      !disposed &&
      context &&
      context === current() &&
      context.source === "destination-owner" &&
      context.destination.modules.map === true &&
      (!sourceScopeOnly ||
        (Number.isSafeInteger(context.destination.radiusMeters) &&
          context.destination.radiusMeters >= 100 &&
          context.destination.radiusMeters <= 3000)) &&
      root.dataset.destinationState !== "unavailable" &&
      root.dataset.destinationSource === context.source &&
      root.dataset.destinationId === context.destination.id &&
      root.lang === lang;
    if (!context || !valid()) return;
    lifetime = new AbortController();
    const { signal } = lifetime;
    const locale =
      new Map([
        ["pt", "pt-BR"],
        ["en", "en-US"],
        ["es", "es-ES"],
        ["he", "he-IL"],
      ]).get(lang.toLowerCase()) ?? lang;
    mapContainer?.setAttribute("data-editorial-state", "loading");
    mapContainer?.setAttribute("data-osm-source-state", "loading");
    const scope = exploreScope(context.destination);
    const { bbox } = scope;
    const mapPort = application.exploreLocations;
    const ready = mapPort.loadPublishedLocations(refreshPins);
    const sourcePending = loadSource(context, locale, bbox, signal).then(
      (value) => value,
      () => null,
    );
    const editorialResult = await load(context, locale, bbox, signal).catch(
      () => null,
    );
    await ready;
    if (signal.aborted || !valid()) return;
    const index = publishedOsmIndex(mapPort.publishedPlaces(), scope);
    hasPins = index.places.length > 0;
    refreshPins = hasPins;
    if (hasPins) {
      // The legacy initial marker path also needs the one canonical representative.
      initialLocations = uniqueExplorePlaceIdentities([
        ...index.places,
        ...initialDiscoverLocations,
      ]);
      if (credit.parentNode !== mapContainer) mapContainer?.append(credit);
    }
    // Old editorial deep links remain informational. Lists use the Place once.
    catalog =
      editorialResult &&
      Object.freeze({
        ...editorialResult,
        search: (q = "", category = "", filter = "") =>
          editorialResult
            .search(q, category, filter)
            .filter((item) => !index.covers(item)),
      });
    selectEditorial = homeNavigation.setEditorial(catalog);
    const verifiedSources = new Set(
      (editorialResult?.search() ?? []).map(osmEdition),
    );
    const publishChoices = () => {
      const currentGeneration = () => !signal.aborted && Boolean(valid());
      const editorial = selectEditorial;
      const source = selectSource;
      const notice = sourceCatalog?.notice(lang);
      const warning =
        notice &&
        [
          notice[0],
          ...(sourceCatalog?.availability === "stale" ? [notice[1]] : []),
        ].join(" · ");
      choices = [
        ...(catalog?.search() ?? []).map((item) => ({
          destinationId: context.destination.id,
          category: item.category,
          currentGeneration,
          name: item.name,
          latitude: item.latitude,
          longitude: item.longitude,
          locale: item.locale,
          sourceReference: item.sourceReference,
          osmVersion: item.osmVersion,
          approximate: !item.sourceReference.startsWith("osm:node:"),
          label: item.name,
          value: item.editorialKey,
          action: "editorial" as const,
          select: () => {
            if (currentGeneration()) editorial(item.editorialKey);
          },
        })),
        ...(sourceCatalog?.search() ?? []).map((item) => ({
          destinationId: context.destination.id,
          category: item.category,
          currentGeneration,
          name: item.name,
          latitude: item.latitude,
          longitude: item.longitude,
          sourceReference: item.sourceReference,
          osmVersion: item.osmVersion,
          positionKind: item.positionKind,
          ...(item.facts ? { facts: item.facts } : {}),
          approximate: item.positionKind === "approximate-center",
          label: [
            item.name,
            warning,
            ...(item.positionKind === "approximate-center"
              ? [notice?.[2]]
              : []),
          ].join(" · "),
          value: item.sourceKey,
          action: "source" as const,
          select: () => {
            if (currentGeneration()) source(item.sourceKey);
          },
        })),
      ];
      if (choices.length)
        application.exploreLocations.setDiscoveryOptions(choices);
    };
    if (catalog?.search()[0]) {
      publishChoices();
      if (credit.parentNode !== mapContainer) mapContainer?.append(credit);
    }
    rebuild();
    const params = new URLSearchParams(window.location.search);
    const linked = params.size === 1 && catalog?.fromLink(params);
    if (linked) selectEditorial(linked.editorialKey);
    mapContainer?.setAttribute(
      "data-editorial-state",
      catalog ? "ready" : "unavailable",
    );
    const sourceResult = await sourcePending;
    if (signal.aborted || !valid()) return;
    const shown = (
      item: NonNullable<ReturnType<NonNullable<typeof sourceResult>["select"]>>,
    ) => !index.covers(item) && !verifiedSources.has(osmEdition(item));
    sourceCatalog =
      sourceResult &&
      Object.freeze({
        ...sourceResult,
        search: (q = "", category = "", filter = "") =>
          sourceResult.search(q, category, filter).filter(shown),
        select: (key: string) => {
          const item = sourceResult.select(key);
          return item && shown(item) ? item : null;
        },
      });
    selectSource = homeNavigation.setSourceReported(sourceCatalog);
    if (sourceCatalog) publishChoices();
    if (sourceCatalog?.search().length) {
      if (credit.parentNode !== mapContainer) mapContainer?.append(credit);
      rebuild();
    }
    mapContainer?.setAttribute(
      "data-osm-source-state",
      sourceCatalog ? "ready" : "unavailable",
    );
  };
  const observer = new MutationObserver(() => void refresh());
  observer.observe(root, {
    attributes: true,
    attributeFilter: [
      "lang",
      "data-destination-id",
      "data-destination-source",
      "data-destination-state",
    ],
  });
  const resume = (event: PageTransitionEvent) => {
    if (event.persisted) void refresh();
  };
  window.addEventListener("pagehide", clear);
  window.addEventListener("pageshow", resume);
  rebuild();
  const initial = refresh();
  initialEditorialLink = async () => {
    await initial;
    const params = new URLSearchParams(window.location.search);
    return !disposed && params.size === 1 && !!catalog?.fromLink(params);
  };

  return () => {
    disposed = true;
    observer.disconnect();
    window.removeEventListener("pagehide", clear);
    window.removeEventListener("pageshow", resume);
    clear();
    if (supportsProjection)
      for (const event of ["zoomend", "moveend", "resize"])
        map.off?.(event, onCameraChanged);
    visibilityObserver.disconnect();
    document.removeEventListener(
      "morro:explore-state-changed",
      onExploreStateChanged,
    );
    for (const { marker } of entries) marker.remove();
    if (activeDiscoverPoiMarkers.length === entries.length) {
      activeDiscoverPoiMarkers = [];
    }
    mapContainer?.removeAttribute("data-discover-poi-count");
  };
}

async function installGrantedCurrentLocationMarker(
  map: MapboxGlMapLike,
  sdk: MapboxGlModuleLike,
): Promise<void> {
  const request = locationRequest;
  const current = () => activeRealMap === map && request === locationRequest;
  const permissions = window.navigator.permissions;
  const geolocation = window.navigator.geolocation;
  if (!permissions || !geolocation) {
    mapContainer?.setAttribute("data-geolocation-state", "unavailable");
    return;
  }

  let permission: PermissionStatus;
  try {
    permission = await permissions.query({ name: "geolocation" });
  } catch {
    if (!current()) return;
    mapContainer?.setAttribute("data-geolocation-state", "unknown");
    return;
  }
  if (!current()) return;
  mapContainer?.setAttribute("data-geolocation-state", permission.state);
  if (permission.state !== "granted") return;

  geolocation.getCurrentPosition(
    (position) => {
      if (!current() || permission.state !== "granted") return;
      presentCurrentLocation(
        map,
        sdk,
        position.coords.longitude,
        position.coords.latitude,
      );
    },
    (error) => {
      if (!current()) return;
      mapContainer?.removeAttribute("data-current-location");
      mapContainer?.setAttribute(
        "data-geolocation-state",
        error.code === 1 ? "denied" : "error",
      );
    },
    { enableHighAccuracy: false, maximumAge: 60_000, timeout: 5_000 },
  );
}

function discoverCameraPadding(): {
  top: number;
  bottom: number;
  left: number;
  right: number;
} {
  const dock = document.getElementById("unified-assistant-dock");
  const dockHeight = Math.max(0, dock?.offsetHeight ?? 0);
  const viewportHeight = Math.max(
    320,
    window.innerHeight || document.documentElement.clientHeight,
  );
  return {
    top: 72,
    bottom: Math.min(
      Math.max(120, viewportHeight * 0.58),
      Math.max(120, dockHeight + 24),
    ),
    left: 24,
    right: 24,
  };
}

function fitGovernedHomeCamera(
  map: MapboxGlMapLike,
  destination: MorroPublicDestination,
): boolean {
  if (destination.id === morroDeSaoPauloDestination.id) return false;
  const rect = mapContainer?.getBoundingClientRect();
  if (!rect || rect.width < 160 || rect.height < 180) return false;
  const dock = document
    .getElementById("unified-assistant-dock")
    ?.getBoundingClientRect();
  const controls = document
    .getElementById("globe-map-control")
    ?.getBoundingClientRect();
  const overlaps = (box?: DOMRect): box is DOMRect =>
    !!box &&
    box.width > 0 &&
    box.height > 0 &&
    box.left < rect.right &&
    box.right > rect.left &&
    box.bottom > rect.top &&
    box.top < rect.bottom;
  const side = Math.floor(Math.min(24, rect.width * 0.1));
  const padding = {
    top: Math.floor(Math.min(72, rect.height * 0.16)),
    bottom: 24,
    left: side,
    right: side,
  };
  // The dock floats above the safe area. In landscape it can occupy the
  // left column instead of the bottom of the map.
  if (overlaps(controls)) {
    if (
      controls.width > controls.height &&
      controls.bottom < rect.top + rect.height / 2
    )
      padding.top = Math.max(
        padding.top,
        Math.floor(controls.bottom - rect.top + 8),
      );
    else if (controls.left > rect.left + rect.width / 2)
      padding.right = Math.max(
        side,
        Math.floor(rect.right - controls.left + 16),
      );
  }
  if (overlaps(dock)) {
    if (
      rect.width > rect.height &&
      dock.right + 24 <= rect.right - padding.right - 100 &&
      dock.left < rect.left + rect.width / 4
    )
      padding.left = Math.max(side, Math.floor(dock.right - rect.left + 24));
    else
      padding.bottom = Math.floor(
        Math.min(
          rect.height - padding.top - 80,
          Math.max(24, rect.bottom - dock.top + 24),
        ),
      );
  }
  const [west, south, east, north] = exploreScope(destination).bbox;
  const bounds: [[number, number], [number, number]] = [
    [west, south],
    [east, north],
  ];
  const options = {
    padding,
    maxZoom: DISCOVER_HOME_ZOOM,
    retainPadding: false,
    pitch: 0,
    bearing: 0,
    duration: 0,
  };
  const compat = map as MapboxGlMapLike & {
    fitDiscoverBounds?: (
      area: typeof bounds,
      camera: typeof options,
    ) => boolean;
  };
  if (compat.fitDiscoverBounds?.(bounds, options)) return true;
  if (!map.fitBounds) return false;
  map.fitBounds(bounds, options);
  return true;
}

// Reuse the provider's fitted camera for the existing globe return action.
function discoverHomeView(map: MapboxGlMapLike, fitted: boolean) {
  const center = fitted ? map.getCenter?.() : undefined;
  const zoom = fitted ? map.getZoom?.() : undefined;
  if (
    center &&
    zoom !== undefined &&
    [center.lng, center.lat, zoom].every(Number.isFinite)
  )
    return { homeCenter: [center.lng, center.lat] as const, homeZoom: zoom };
  return {
    homeCenter: [
      activeDestination.center.longitude,
      activeDestination.center.latitude,
    ] as const,
    homeZoom: DISCOVER_HOME_ZOOM,
  };
}

function installMapLayerToggle(map: MapboxGlMapLike): () => void {
  const cleanupGroup = installDiscoverLayersGroup(document);
  const cleanupLayer = installDiscoverLayer({
    document,
    map,
    standardStyle: DISCOVER_DEFAULT_MAP_STYLE,
    satelliteStyle: DISCOVER_SATELLITE_MAP_STYLE,
  });
  return () => {
    cleanupLayer();
    cleanupGroup();
  };
}
function installDiscoverRecenterControl(
  map: MapboxGlMapLike,
  sdk: MapboxGlModuleLike,
): () => void {
  return installDiscoverLocation({
    document,
    onRequest() {
      locationRequest++;
      activeCurrentLocationMarker?.remove();
      activeCurrentLocationMarker = undefined;
      mapContainer?.removeAttribute("data-current-location");
    },
    onLocation(center) {
      const cameraMap = map as MapboxGlMapLike & {
        easeTo?: (options: Record<string, unknown>) => void;
      };
      if (cameraMap.easeTo)
        cameraMap.easeTo({
          center: [...center],
          zoom: Math.max(DISCOVER_HOME_ZOOM, 15.5),
          pitch: 0,
          bearing: 0,
          duration: 650,
          essential: true,
          padding: discoverCameraPadding(),
        });
      else {
        map.setCenter([...center]);
        map.setZoom?.(Math.max(DISCOVER_HOME_ZOOM, 15.5));
      }
      presentCurrentLocation(map, sdk, center[0], center[1], true);
      document.dispatchEvent(new Event("morro:map-camera-flattened"));
    },
  });
}

let runtimeStatusDescriptor: RuntimeStatusDescriptor = Object.freeze({
  kind: "initializing",
});

function renderRuntimeAccessibility(): void {
  applyRuntimeAccessibilityPresentation(document);
  if (status?.dataset.statusOwner === "explore") return;
  if (status) {
    status.dataset.statusOwner = "runtime";
    status.textContent = formatRuntimeStatus(
      runtimeStatusDescriptor,
      document.documentElement.lang,
    );
  }
}

function updateStatus(descriptor: RuntimeStatusDescriptor): void {
  runtimeStatusDescriptor = Object.freeze(descriptor);
  if (status) status.dataset.statusOwner = "runtime";
  renderRuntimeAccessibility();
}

const onRuntimeStatusRefresh = (): void => {
  if (status) status.dataset.statusOwner = "runtime";
  renderRuntimeAccessibility();
};
document.addEventListener(
  "morro:runtime-status-refresh",
  onRuntimeStatusRefresh,
);

const runtimeAccessibilityLocaleObserver = new MutationObserver(() => {
  renderRuntimeAccessibility();
});
runtimeAccessibilityLocaleObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["lang"],
});
renderRuntimeAccessibility();

function createTourMarkerElement(input: {
  readonly id: string;
  readonly label?: string;
}): HTMLElement | undefined {
  const separatorIndex = input.id.indexOf(":");
  if (separatorIndex <= 0) return undefined;

  const tourId = input.id.slice(0, separatorIndex);
  const stopId = input.id.slice(separatorIndex + 1);
  const tour = getMorroTourById(tourId);
  const stopIndex = tour?.stops.findIndex((stop) => stop.id === stopId) ?? -1;
  if (!tour || stopIndex < 0) return undefined;

  const stop = tour.stops[stopIndex];
  if (!stop) return undefined;

  const isFirst = stopIndex === 0;
  const isLast = stopIndex === tour.stops.length - 1;
  const element = document.createElement("div");
  element.className = "tour-stop-marker";
  element.dataset.stopIndex = String(stopIndex);
  element.dataset.tourId = tourId;
  element.dataset.stopId = stopId;
  element.setAttribute(
    "aria-label",
    localizedTourStopLabel(tourId, stopId, document.documentElement.lang) ??
      input.label ??
      stop.title,
  );
  element.style.cursor = "pointer";
  element.style.zIndex = "10";

  const pin = document.createElement("div");
  pin.className = `tour-stop-pin${
    isFirst ? " tour-stop-start" : isLast ? " tour-stop-end" : ""
  }`;
  pin.style.width = "38px";
  pin.style.height = "38px";
  pin.style.borderRadius = "50% 50% 50% 0";
  pin.style.transform = "rotate(-45deg)";
  pin.style.background = isFirst
    ? "linear-gradient(135deg, #10b981, #059669)"
    : isLast
      ? "linear-gradient(135deg, #f59e0b, #d97706)"
      : "linear-gradient(135deg, #06b6d4, #0891b2)";
  pin.style.border = "3px solid white";
  pin.style.boxShadow = isFirst
    ? "0 3px 12px rgba(16, 185, 129, 0.5), 0 1px 4px rgba(0,0,0,0.3)"
    : isLast
      ? "0 3px 12px rgba(245, 158, 11, 0.5), 0 1px 4px rgba(0,0,0,0.3)"
      : "0 3px 12px rgba(6, 182, 212, 0.5), 0 1px 4px rgba(0,0,0,0.3)";
  pin.style.display = "flex";
  pin.style.alignItems = "center";
  pin.style.justifyContent = "center";
  pin.style.position = "relative";

  const number = document.createElement("span");
  number.className = "tour-stop-number";
  number.textContent = String(stop.order);
  number.style.transform = "rotate(45deg)";
  number.style.fontSize = "13px";
  number.style.fontWeight = "700";
  number.style.color = "white";
  number.style.lineHeight = "1";
  number.style.display = "block";

  pin.appendChild(number);
  element.appendChild(pin);
  return element;
}

function onTourMarkerClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;

  const marker = target.closest<HTMLElement>(".tour-stop-marker");
  if (!marker) return;

  const tourId = marker.dataset.tourId;
  const stopId = marker.dataset.stopId;
  if (!tourId || !stopId) return;

  document.dispatchEvent(
    new CustomEvent("morro:tour-stop-requested", {
      detail: Object.freeze({ tourId, stopId }),
    }),
  );
}

document.addEventListener("click", onTourMarkerClick);

function clearTourRoute(map: MapboxGlMapLike): void {
  if (map.getLayer?.(TOUR_ROUTE_LAYER)) map.removeLayer?.(TOUR_ROUTE_LAYER);
  if (map.getLayer?.(TOUR_ROUTE_OUTLINE)) map.removeLayer?.(TOUR_ROUTE_OUTLINE);
  if (map.getSource?.(TOUR_ROUTE_SOURCE)) map.removeSource?.(TOUR_ROUTE_SOURCE);
}

function routeBounds(
  tour: TourRouteContract,
): [[number, number], [number, number]] {
  const longitudes = tour.stops.map((stop) => stop.position.longitude);
  const latitudes = tour.stops.map((stop) => stop.position.latitude);
  return [
    [Math.min(...longitudes), Math.min(...latitudes)],
    [Math.max(...longitudes), Math.max(...latitudes)],
  ];
}

async function fitTourBoundsAndWait(
  map: MapboxGlMapLike,
  tour: TourRouteContract,
): Promise<void> {
  if (!map.fitBounds) return;

  const options = {
    padding: { top: 120, bottom: 260, left: 60, right: 60 },
    pitch: 50,
    bearing: 0,
    duration: TOUR_CAMERA_DURATION_MS,
    essential: true,
  } as const;

  if (!map.once) {
    map.fitBounds(routeBounds(tour), options);
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      resolve();
    };
    const timeoutId = window.setTimeout(finish, TOUR_CAMERA_TIMEOUT_MS);
    map.once?.("moveend", finish);
    map.fitBounds?.(routeBounds(tour), options);
  });
}

async function presentTourOnRealMap(
  tourId: string,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const map = activeRealMap;
  const tour = getMorroTourById(tourId);
  if (!map || !tour) return;
  if (!map.addSource || !map.addLayer || !map.fitBounds) return;

  await mapStyleReadiness.waitUntilReady(map);
  if (!isCurrent()) return;
  clearTourRoute(map);

  const coordinates = tour.stops.map(
    (stop) =>
      [stop.position.longitude, stop.position.latitude] as [number, number],
  );

  map.addSource(TOUR_ROUTE_SOURCE, {
    type: "geojson",
    data: {
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates,
      },
    },
  });
  map.addLayer({
    id: TOUR_ROUTE_OUTLINE,
    type: "line",
    source: TOUR_ROUTE_SOURCE,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": "#0f4c81",
      "line-width": 9,
      "line-opacity": 0.35,
      "line-dasharray": [2, 2],
    },
  });
  map.addLayer({
    id: TOUR_ROUTE_LAYER,
    type: "line",
    source: TOUR_ROUTE_SOURCE,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": "#06b6d4",
      "line-width": 5,
      "line-opacity": 0.9,
      "line-dasharray": [2, 1.5],
    },
  });
  await fitTourBoundsAndWait(map, tour);
}

function createFallbackMapProvider(): ResolvedMapProvider {
  if (hasLeafletCompatibilitySdk(window)) {
    return Object.freeze({
      sdk: createLeafletCompatibilitySdk(window, {
        initialCenter: [
          activeDestination.center.longitude,
          activeDestination.center.latitude,
        ],
        initialZoom: DISCOVER_HOME_ZOOM,
      }),
      environment: developmentEnvironment,
      mode: "leaflet" as const,
    });
  }

  return Object.freeze({
    sdk: createDevelopmentMapboxSdk(document, activeDestination.name),
    environment: developmentEnvironment,
    mode: "development" as const,
  });
}

function hasRealMapboxToken(
  environment?: RuntimeEnvironment,
): environment is RuntimeEnvironment {
  return Boolean(environment?.VITE_MAPBOX_ACCESS_TOKEN?.trim());
}

function normalizeRealMapboxEnvironment(
  environment: RuntimeEnvironment,
): RuntimeEnvironment {
  return Object.freeze({
    ...environment,
    VITE_MAPBOX_CONTAINER_ID:
      environment.VITE_MAPBOX_CONTAINER_ID?.trim() || "map",
    VITE_MAPBOX_STYLE: DISCOVER_DEFAULT_MAP_STYLE,
    VITE_MAPBOX_INITIAL_ZOOM:
      environment.VITE_MAPBOX_INITIAL_ZOOM?.trim() ||
      String(DISCOVER_HOME_ZOOM),
  });
}

async function resolveMapProvider(): Promise<ResolvedMapProvider> {
  const legacy =
    activeDestination.id === morroDeSaoPauloDestination.id && legacyMapPage;
  const mapMeta = legacy
    ? null
    : document.head.querySelector<HTMLMetaElement>(
        'meta[name="destination-map"]',
      );
  const runtimeEnvironment = legacy
    ? (globalThis as typeof globalThis & MorroRuntimeGlobal)
        .__MORRO_RUNTIME_ENV__
    : mapMeta?.dataset.destination === activeDestination.id
      ? { VITE_MAPBOX_ACCESS_TOKEN: mapMeta.content }
      : undefined;
  mapMeta?.remove();

  if (!hasRealMapboxToken(runtimeEnvironment)) {
    return createFallbackMapProvider();
  }

  try {
    const sdk = await loadMapboxGlSdk({ document, window });
    return Object.freeze({
      sdk,
      environment: normalizeRealMapboxEnvironment(runtimeEnvironment),
      mode: "real" as const,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : undefined;
    updateStatus({
      kind: "map-fallback",
      mode: "using",
      ...(detail ? { detail } : {}),
    });
    mapContainer?.setAttribute("data-map-fallback", "leaflet");
    return createFallbackMapProvider();
  }
}

function installGovernedFallbackControls(
  map: MapboxGlMapLike,
  sdk: MapboxGlModuleLike,
) {
  for (const id of ["toggle-map-layer", "toggle-3d-mode"]) {
    const button = document.getElementById(id);
    if (button instanceof HTMLButtonElement) {
      button.disabled = true;
      button.setAttribute("aria-disabled", "true");
    }
  }
  const fitted = fitGovernedHomeCamera(map, activeDestination);
  activeGlobalViewControl = installGlobalViewControl({
    document,
    map,
    ...discoverHomeView(map, fitted),
  });
  activeDiscoverRecenterCleanup = installDiscoverRecenterControl(map, sdk);
}

function prepareMapContainerForFallback(): void {
  clearBrowserNavigationRuntime();
  activeRealMap = undefined;
  leafletMap = undefined;
  setV1MapboxCompatibilityAliases(undefined);
  if (!mapContainer) return;
  mapContainer.replaceChildren();
  mapContainer.classList.remove("mapboxgl-map");
  mapContainer.removeAttribute("style");
  mapContainer.removeAttribute("aria-busy");
  mapContainer.setAttribute("data-map-fallback", "leaflet");
}

async function startBrowserWithProvider(
  provider: ResolvedMapProvider,
  currentAssistantDestination: () => ResolvedPublicDestination | null,
  governedMap: typeof installGovernedFallbackControls | undefined,
) {
  const routing = governedMap ? { routingFallbackProvider: null } : {};
  const currentDestination = () =>
    currentAssistantDestination()?.destination ?? null;
  mapContainer?.setAttribute("data-map-mode", provider.mode);
  mapContainer?.setAttribute(
    "data-map-provider",
    provider.mode === "real" ? "mapbox" : provider.mode,
  );
  const destination = toCoreDestinationConfig(activeDestination);
  try {
    return await startMorroDigitalBrowser({
      sdk: provider.sdk,
      environment: provider.environment,
      destination,
      document,
      createMarkerElement: createTourMarkerElement,
      ...(provider.mode === "real"
        ? {
            onMapCreated: (map: MapboxGlMapLike) => {
              clearBrowserNavigationRuntime();
              activeRealMap = map;
              application.exploreLocations.setNativeMap(map);
              activeDiscoverPoiCleanup = installDiscoverPoiMarkers(
                map,
                provider.sdk,
                currentAssistantDestination,
              );
              const fitted =
                !!governedMap && fitGovernedHomeCamera(map, activeDestination);
              if (!fitted) {
                map.setCenter([
                  activeDestination.center.longitude,
                  activeDestination.center.latitude,
                ]);
                map.setZoom?.(DISCOVER_HOME_ZOOM);
              }
              mapStyleReadiness.observe(map);
              setV1MapboxCompatibilityAliases(map);
              activeGlobalViewControl = installGlobalViewControl({
                document,
                map,
                ...discoverHomeView(map, fitted),
              });
              activeMapLayerCleanup = installMapLayerToggle(map);
              activeDiscoverRecenterCleanup = installDiscoverRecenterControl(
                map,
                provider.sdk,
              );
              activeNavigationRuntimeInstall = installBrowserNavigationRuntime({
                currentDestination,
                currentAssistantDestination,
                ...routing,
                map,
                sdk: provider.sdk,
                document,
              });
              void installGrantedCurrentLocationMarker(map, provider.sdk);
            },
          }
        : {
            onMapCreated: (map: MapboxGlMapLike) => {
              clearBrowserNavigationRuntime();
              application.exploreLocations.setNativeMap(map);
              if (provider.mode === "leaflet") {
                leafletMap = map;
                governedMap?.(map, provider.sdk);
                if (governedMap)
                  activeDiscoverPoiCleanup = installDiscoverPoiMarkers(
                    map,
                    provider.sdk,
                    currentAssistantDestination,
                    true,
                  );
              }
              setV1MapboxCompatibilityAliases(map);
              activeNavigationRuntimeInstall = installBrowserNavigationRuntime({
                currentDestination,
                currentAssistantDestination,
                ...routing,
                map,
                sdk: provider.sdk,
                document,
              });
            },
          }),
    });
  } catch (error) {
    if (provider.mode !== "real") throw error;

    const detail = error instanceof Error ? error.message : undefined;
    updateStatus({
      kind: "map-fallback",
      mode: "restoring",
      ...(detail ? { detail } : {}),
    });
    prepareMapContainerForFallback();

    const fallbackProvider = createFallbackMapProvider();
    mapContainer?.setAttribute("data-map-mode", fallbackProvider.mode);
    mapContainer?.setAttribute("data-map-provider", fallbackProvider.mode);

    return await startMorroDigitalBrowser({
      sdk: fallbackProvider.sdk,
      environment: fallbackProvider.environment,
      destination,
      document,
      createMarkerElement: createTourMarkerElement,
      onMapCreated: (map: MapboxGlMapLike) => {
        application.exploreLocations.setNativeMap(map);
        if (fallbackProvider.mode === "leaflet") {
          leafletMap = map;
          governedMap?.(map, fallbackProvider.sdk);
        }
        setV1MapboxCompatibilityAliases(map);
        activeDiscoverPoiCleanup = installDiscoverPoiMarkers(
          map,
          fallbackProvider.sdk,
          currentAssistantDestination,
        );
        activeNavigationRuntimeInstall = installBrowserNavigationRuntime({
          currentDestination,
          currentAssistantDestination,
          ...routing,
          map,
          sdk: fallbackProvider.sdk,
          document,
        });
      },
    });
  }
}

async function start(): Promise<void> {
  const resolvedDestination =
    startupDestination ?? (await loadPublicDestination());
  activeDestination = resolvedDestination.destination;
  const governed = activeDestination.id !== morroDeSaoPauloDestination.id;
  if (
    (governed || !legacyMapPage) &&
    (resolvedDestination.source !== "destination-owner" ||
      activeDestination.modules.map !== true)
  )
    throw new Error("DESTINATION_MAP_UNAVAILABLE");
  application.exploreLocations.setPlaceDestination(activeDestination);
  const useMorroSnapshot =
    activeDestination.id === morroDeSaoPauloDestination.id &&
    (resolvedDestination.source === "destination-owner" ||
      legacyPage(document));
  if (useMorroSnapshot) {
    installTouristExperienceSnapshotCapture({
      document,
      window,
      getExploreState: () => application.exploreLocations.getState(),
      getMap: () => activeRealMap ?? leafletMap,
    });
  }
  document.documentElement.dataset.destinationSource =
    resolvedDestination.source;
  document.documentElement.dataset.destinationId = activeDestination.id;
  const currentDestination = () => {
    if (activeDestination !== resolvedDestination.destination) return null;
    if (resolvedDestination.source === "destination-owner")
      return resolvedDestination;
    if (resolvedDestination.source !== "static-fallback") return null;
    return useMorroSnapshot && legacyPage(document)
      ? resolvedDestination
      : null;
  };
  initializeWeatherWidget({ document, currentDestination });
  if (governed) void application.exploreLocations.loadPublishedLocations();
  manualSearch = createManualPlaceSearch(undefined, resolvedDestination);
  const provider = await resolveMapProvider();
  const result = await startBrowserWithProvider(
    provider,
    currentDestination,
    governed || !legacyMapPage ? installGovernedFallbackControls : undefined,
  );
  // The compatibility SDK also reports "mapbox" through the shared driver.
  const mode = mapContainer?.getAttribute("data-map-mode");
  if (mode === "leaflet" || mode === "development") {
    if (mapContainer?.hasAttribute("data-map-fallback"))
      mapContainer.setAttribute("data-map-fallback", mode);
    mapContainer?.setAttribute("data-map-provider", mode);
    if (mode === "development" && !legacyMapPage) {
      document
        .querySelectorAll<HTMLButtonElement>("#globe-map-control button")
        .forEach((button) => {
          button.disabled = true;
          button.setAttribute("aria-disabled", "true");
        });
    }
  }
  setAssistantComposerAvailable(!!activeNavigationRuntimeInstall?.assistant);
  application.exploreLocations.setGeospatialEngine(
    result.geospatialEngine,
    leafletMap !== undefined,
  );
  recordMorroStartupMetric(document, performance, "map");

  mapContainer?.removeAttribute("data-active-tour");
  mapContainer?.setAttribute("data-tour-state", "idle");
  mapContainer?.setAttribute("data-home-state", "ready");
  mapContainer?.setAttribute("data-map-marker-count", "0");
  mapContainer?.setAttribute(
    "data-discover-poi-count",
    String(activeDiscoverPoiMarkers.length),
  );
  const providerId =
    mode === "leaflet" || mode === "development"
      ? mode
      : result.geospatialEngine?.providerId;
  updateStatus({
    kind: "runtime-ready",
    modules: result.startedModules,
    ...(providerId ? { providerId } : {}),
  });

  const camera = activeRealMap ?? leafletMap;
  const restoreOptions = {
    document,
    window,
    ...(camera ? { map: camera } : {}),
    restorePlace: (place, category) =>
      application.exploreLocations.execute({
        type: "select_place",
        place,
        ...(category ? { category } : {}),
      }),
    restoreCategory: (category) =>
      application.exploreLocations.execute({ type: "open_category", category }),
  } satisfies Parameters<typeof restoreTouristExperienceSnapshot>[0];
  const sharedPlaceId = readPublicPlaceShareId(
    window.location.href,
    activeDestination.id,
  );
  if (
    sharedPlaceId &&
    application.exploreLocations.getState().stage === "menu" &&
    activeDestination === resolvedDestination.destination &&
    document.documentElement.dataset.destinationState !== "unavailable" &&
    document.documentElement.dataset.destinationId === activeDestination.id
  ) {
    await application.exploreLocations.execute({
      type: "select_place_id",
      placeId: sharedPlaceId,
      origin: "share",
    });
  }
  if (
    !sharedPlaceId &&
    useMorroSnapshot &&
    (await shouldRestoreMorro(window.location.search, initialEditorialLink)) &&
    activeDestination === resolvedDestination.destination &&
    document.documentElement.dataset.destinationState !== "unavailable" &&
    document.documentElement.dataset.destinationId === activeDestination.id
  ) {
    await restoreTouristExperienceSnapshot(restoreOptions);
  }

  homeRuntimeReady = true;
  maybeRevealPublicOnboarding();

  if (!(tourSelect instanceof HTMLSelectElement) || !result.geospatialEngine) {
    return;
  }

  const controller = createMorroTourSelectionController({
    engine: result.geospatialEngine,
    events: result.runtime.events,
    initialTourId: null,
  });
  let tourSelectionGeneration = 0;
  let tourSelectionQueue: Promise<void> = Promise.resolve();

  document.addEventListener("morro:tour-selection-reset", () => {
    tourSelectionGeneration += 1;
    controller.resetSelection();
    tourSelect.disabled = false;
    mapContainer?.removeAttribute("aria-busy");
  });

  tourSelect.selectedIndex = -1;
  tourSelect.disabled = false;

  tourSelect.addEventListener("change", () => {
    const requestedTourId = tourSelect.value;
    if (!requestedTourId || !getMorroTourById(requestedTourId)) {
      tourSelect.selectedIndex = -1;
      return;
    }

    const selectionGeneration = ++tourSelectionGeneration;
    tourSelect.disabled = true;
    mapContainer?.setAttribute("aria-busy", "true");
    mapContainer?.setAttribute("data-tour-state", "switching");
    updateStatus({ kind: "tour-switching" });

    const preparation = application.exploreLocations.prepareExternalTour();
    const request = tourSelectionQueue
      .catch(() => undefined)
      .then(async () => {
        const boundary = await preparation;
        if (
          !boundary?.isCurrent() ||
          selectionGeneration !== tourSelectionGeneration
        )
          return;
        const isCurrent = (): boolean =>
          boundary.isCurrent() &&
          selectionGeneration === tourSelectionGeneration;
        const selection = await boundary.runSelection(() =>
          controller.selectTour(requestedTourId),
        );
        if (!selection || !isCurrent()) return;
        await presentTourOnRealMap(selection.activeTourId, isCurrent);
        if (!isCurrent()) return;
        const actualTour = getMorroTourById(selection.activeTourId);
        if (
          !actualTour ||
          !boundary.publishGeometry(
            actualTour.stops.map((stop) => ({
              name: stop.title,
              latitude: stop.position.latitude,
              longitude: stop.position.longitude,
            })),
          )
        )
          return;
        mapContainer?.setAttribute(
          "data-map-marker-count",
          String(selection.markerCount),
        );
        mapContainer?.setAttribute("data-active-tour", selection.activeTourId);
        mapContainer?.setAttribute("data-tour-state", "ready");
        updateStatus({
          kind: "tour-ready",
          tourId: selection.activeTourId,
          markerCount: selection.markerCount,
        });
      })
      .catch((error: unknown) => {
        if (selectionGeneration !== tourSelectionGeneration) return;
        const activeTourId = controller.activeTourId;
        if (activeTourId) {
          tourSelect.value = activeTourId;
          mapContainer?.setAttribute("data-active-tour", activeTourId);
        } else {
          tourSelect.selectedIndex = -1;
          mapContainer?.removeAttribute("data-active-tour");
          mapContainer?.setAttribute("data-map-marker-count", "0");
        }
        mapContainer?.setAttribute("data-tour-state", "error");
        const detail = error instanceof Error ? error.message : undefined;
        updateStatus({
          kind: "tour-error",
          ...(detail ? { detail } : {}),
        });
      })
      .finally(() => {
        if (selectionGeneration !== tourSelectionGeneration) return;
        tourSelect.disabled = false;
        mapContainer?.removeAttribute("aria-busy");
      });
    tourSelectionQueue = request;
  });
}

void start().catch((error: unknown) => {
  application.exploreLocations.setGeospatialEngine(undefined);
  const detail = error instanceof Error ? error.message : undefined;
  updateStatus({
    kind: "runtime-error",
    ...(detail ? { detail } : {}),
  });
  mapContainer?.setAttribute("data-map-state", "error");
});
