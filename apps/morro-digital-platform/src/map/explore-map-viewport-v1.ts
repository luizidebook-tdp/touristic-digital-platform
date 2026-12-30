import type { MapboxGlMapLike } from "@touristic/geospatial";
import { morroV1SearchCatalog } from "@touristic/search";

export interface ExploreMapViewportV1Options {
  readonly document: Document;
}

export interface ExploreMapViewportV1Controller {
  reframe(): void;
  destroy(): void;
}

interface ExploreMapboxGlobal {
  readonly mapboxPrimaryInstance?: MapboxGlMapLike & {
    fitDiscoverBounds?(
      bounds: Bounds,
      options: {
        padding: ReturnType<typeof categoryViewportPadding>;
        maxZoom: number;
      },
    ): boolean;
    fitBounds?(
      bounds: [[number, number], [number, number]],
      options?: {
        readonly padding?: Readonly<{
          top: number;
          bottom: number;
          left: number;
          right: number;
        }>;
        readonly pitch?: number;
        readonly bearing?: number;
        readonly duration?: number;
        readonly maxZoom?: number;
        readonly essential?: boolean;
      },
    ): void;
  };
}

function categoryMaxZoom(totalLocations: number): number {
  if (totalLocations >= 30) return 12.8;
  if (totalLocations >= 18) return 13.4;
  if (totalLocations >= 10) return 14.1;
  if (totalLocations >= 4) return 14.8;
  return 15.4;
}

function categoryViewportPadding(
  document: Document,
  totalLocations: number,
): Readonly<{ top: number; bottom: number; left: number; right: number }> {
  const dock = document.getElementById("unified-assistant-dock");
  const viewportHeight = Math.max(
    320,
    document.defaultView?.innerHeight ?? document.documentElement.clientHeight,
  );
  const dockHeight = Math.max(0, dock?.offsetHeight ?? 0);
  const bottom = Math.min(
    viewportHeight * 0.58,
    Math.max(dockHeight + 40, viewportHeight * 0.28),
  );

  const width =
    document.defaultView?.innerWidth ?? document.documentElement.clientWidth;
  const rect = dock?.getBoundingClientRect?.();
  if (
    rect &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.top < viewportHeight &&
    rect.bottom > 0
  ) {
    if (
      width > viewportHeight &&
      rect.left < width / 4 &&
      rect.right + 160 < width
    )
      return {
        left: Math.ceil(rect.right + 24),
        right: 56,
        top: 72,
        bottom: 32,
      };
    return {
      top: 80,
      bottom: Math.min(
        viewportHeight - 150,
        Math.max(bottom, viewportHeight - rect.top + 24),
      ),
      left: 32,
      right: 32,
    };
  }
  if (totalLocations >= 30) {
    return Object.freeze({ top: 80, bottom, left: 20, right: 20 });
  }
  if (totalLocations >= 18) {
    return Object.freeze({ top: 90, bottom, left: 25, right: 25 });
  }
  return Object.freeze({ top: 100, bottom, left: 30, right: 30 });
}

function markerLocations(document: Document, category: string) {
  const names = new Set(
    Array.from(
      document.querySelectorAll<HTMLElement>(
        `.morro-explore-marker[data-explore-category="${category}"]`,
      ),
    )
      .map((marker) => marker.dataset.locationName?.trim() ?? "")
      .filter(Boolean),
  );

  return morroV1SearchCatalog.filter(
    (location) => location.category === category && names.has(location.name),
  );
}

function locationsBounds(
  locations: readonly Readonly<{
    latitude: number;
    longitude: number;
  }>[],
): [[number, number], [number, number]] | null {
  if (locations.length < 2) return null;
  const longitudes = locations.map((location) => location.longitude);
  const latitudes = locations.map((location) => location.latitude);
  return [
    [Math.min(...longitudes), Math.min(...latitudes)],
    [Math.max(...longitudes), Math.max(...latitudes)],
  ];
}

type Bounds = [[number, number], [number, number]];

function datasetGeometry(
  map: HTMLElement,
): Readonly<{ bounds: Bounds; count: number; identity: string }> | null {
  if (map.dataset.exploreDatasetContract !== "bounds-v1") return null;
  const count = Number(map.dataset.mapMemberCount);
  const generation = Number(map.dataset.exploreDatasetGeneration);
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !Number.isSafeInteger(generation) ||
    generation <= 0
  )
    return null;
  try {
    const bounds: unknown = JSON.parse(
      map.dataset.exploreDatasetBounds ?? "null",
    );
    if (
      !Array.isArray(bounds) ||
      bounds.length !== 2 ||
      bounds.some(
        (point) =>
          !Array.isArray(point) ||
          point.length !== 2 ||
          point.some(
            (value) => typeof value !== "number" || !Number.isFinite(value),
          ),
      )
    )
      return null;
    const [[west, south], [east, north]] = bounds as Bounds;
    if (
      (count === 1 && (west !== east || south !== north)) ||
      west < -180 ||
      east > 180 ||
      south < -90 ||
      north > 90 ||
      west > east ||
      south > north
    )
      return null;
    return {
      bounds: bounds as Bounds,
      count,
      identity: JSON.stringify([generation, count, bounds]),
    };
  } catch {
    return null;
  }
}

/**
 * Re-applies the V1 category framing after marker replacement. The original
 * runtime reserves the measured unified assistant dock so POIs remain visible
 * instead of being positioned behind the persistent conversation/navigation UI.
 */
export function installExploreMapViewportV1({
  document,
}: ExploreMapViewportV1Options): ExploreMapViewportV1Controller {
  const mapElement = document.getElementById("map");
  const messagesArea = document.querySelector<HTMLElement>(
    "#assistant-messages .messages-area",
  );
  const unifiedDock = document.getElementById("unified-assistant-dock");
  let destroyed = false;
  let frameScheduled = false;
  let lastSignature = "";
  let restored = "";
  let manualGeneration: string | undefined;
  const manual = (event: Event) => {
    if (
      !mapElement ||
      (event.type === "pointermove" && !(event as PointerEvent).buttons) ||
      (event.type === "keydown" &&
        !/^(Arrow(Up|Down|Left|Right)|[+=_-])$/.test(
          (event as KeyboardEvent).key,
        ))
    )
      return;
    if (mapElement.dataset.exploreCameraOwner === "source-detail")
      mapElement.dataset.exploreCameraOwner = "source-manual";
    manualGeneration = mapElement.dataset.exploreDatasetGeneration;
  };
  const gestures = ["wheel", "pointermove", "dblclick", "keydown"];
  for (const name of gestures)
    mapElement?.addEventListener?.(name, manual, true);

  const reframe = (): void => {
    frameScheduled = false;
    if (destroyed || !mapElement) return;
    if (mapElement.dataset.exploreState !== "ready") return;
    // Detail selection and camera restoration own their framing. Read the
    // current owner here, after both animation frames, so an older scheduled
    // dataset render cannot overwrite a return that happened in between.
    const cameraOwner = mapElement.dataset.exploreCameraOwner;
    if (cameraOwner !== "restore") restored = "";
    const returning =
      cameraOwner === "restore" && mapElement.dataset.exploreStage === "places";
    if (
      mapElement.dataset.exploreStage === "detail" ||
      (cameraOwner !== undefined && cameraOwner !== "dataset" && !returning)
    )
      return;

    // Navigation and immersive tours own their cameras independently.
    const mode = document.body?.dataset.mdMode;
    if (
      mode === "navigation" ||
      mode === "tour" ||
      ["switching", "ready"].includes(mapElement.dataset.tourState ?? "")
    )
      return;

    const newContract = [
      "exploreDatasetContract",
      "exploreDatasetBounds",
      "exploreDatasetGeneration",
      "mapMemberCount",
    ].some((key) =>
      Object.prototype.hasOwnProperty.call(mapElement.dataset, key),
    );
    let bounds: Bounds | null;
    let expectedCount: number;
    let datasetIdentity: string;
    if (newContract) {
      const geometry = datasetGeometry(mapElement);
      if (!geometry) return; // Present but partial/invalid never becomes legacy.
      // The control already centers a lone catalog result at zoom 16.
      // Only a discovery-only singleton needs a separate bounds fit.
      if (geometry.count === 1 && mapElement.dataset.discoveryNative !== "true")
        return;
      ({ bounds, count: expectedCount, identity: datasetIdentity } = geometry);
    } else {
      const category = mapElement.dataset.exploreCategory?.trim() ?? "";
      expectedCount = Number(mapElement.dataset.mapMarkerCount ?? "0");
      if (!category || !Number.isFinite(expectedCount) || expectedCount <= 1)
        return;
      const locations = markerLocations(document, category);
      if (locations.length !== expectedCount) return;
      bounds = locationsBounds(locations);
      if (!bounds) return;
      datasetIdentity = JSON.stringify([
        category,
        mapElement.dataset.exploreStage ?? "",
        expectedCount,
        locations.map((location) => location.name),
      ]);
    }

    const map = (globalThis as typeof globalThis & ExploreMapboxGlobal)
      .mapboxPrimaryInstance;
    if (!map?.fitBounds && !map?.fitDiscoverBounds) return;
    const padding = categoryViewportPadding(document, expectedCount);
    const generation = mapElement.dataset.exploreDatasetGeneration;
    if (generation && generation === manualGeneration) return;
    if (returning) {
      if (!map.project || restored === datasetIdentity) return;
      restored = datasetIdentity;
      const rect = mapElement.getBoundingClientRect?.();
      if (!rect?.width || !rect.height) return;
      try {
        const [[w, s], [e, n]] = bounds;
        const corners: [number, number][] = [
          [w, s],
          [w, n],
          [e, s],
          [e, n],
        ];
        const pixels = corners.map((c) => map.project!(c));
        if (
          pixels.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))
        )
          return;
        if (
          pixels.every(
            ({ x, y }) =>
              x >= padding.left - 1 &&
              x <= rect.width - padding.right + 1 &&
              y >= padding.top - 1 &&
              y <= rect.height - padding.bottom + 1,
          )
        )
          return;
      } catch {
        return;
      }
    }

    const dockHeight = unifiedDock?.offsetHeight ?? 0;
    const viewportWidth =
      document.defaultView?.innerWidth ?? document.documentElement.clientWidth;
    const viewportHeight =
      document.defaultView?.innerHeight ??
      document.documentElement.clientHeight;
    const signature = [
      datasetIdentity,
      // Opening lists or returning to menu changes dock height without changing
      // the dataset or viewport. Keep the user's camera; measure new padding
      // when a real dataset/viewport change next requires framing.
      newContract ? null : dockHeight,
      viewportWidth,
      viewportHeight,
    ].join(":");
    if (!returning && signature === lastSignature) return;
    lastSignature = signature;

    const options = {
      padding,
      retainPadding: false,
      pitch: 0,
      bearing: 0,
      duration: 0,
      maxZoom: categoryMaxZoom(expectedCount),
      essential: true,
    };
    if (map.fitDiscoverBounds) {
      if (["places", "filters"].includes(mapElement.dataset.exploreStage ?? ""))
        map.fitDiscoverBounds(bounds, options);
    } else map.fitBounds?.(bounds, options);
  };

  const scheduleReframe = (): void => {
    if (destroyed || frameScheduled) return;
    frameScheduled = true;
    const view = document.defaultView;
    if (view?.requestAnimationFrame) {
      view.requestAnimationFrame(() => view.requestAnimationFrame(reframe));
    } else {
      queueMicrotask(reframe);
    }
  };

  const MutationObserverConstructor = document.defaultView?.MutationObserver;
  let mapObserver: MutationObserver | null = null;
  if (mapElement && MutationObserverConstructor) {
    mapObserver = new MutationObserverConstructor(scheduleReframe);
    mapObserver.observe(mapElement, {
      attributes: true,
      attributeFilter: [
        "data-explore-state",
        "data-explore-category",
        "data-explore-stage",
        "data-explore-camera-owner",
        "data-map-marker-count",
        "data-map-member-count",
        "data-explore-dataset-contract",
        "data-explore-dataset-bounds",
        "data-explore-dataset-generation",
        "data-tour-state",
      ],
      childList: true,
      subtree: true,
    });
  }

  let assistantObserver: MutationObserver | null = null;
  if (messagesArea && MutationObserverConstructor) {
    assistantObserver = new MutationObserverConstructor(scheduleReframe);
    assistantObserver.observe(messagesArea, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  const ResizeObserverConstructor = document.defaultView?.ResizeObserver;
  const dockObserver =
    unifiedDock && ResizeObserverConstructor
      ? new ResizeObserverConstructor(scheduleReframe)
      : null;
  if (unifiedDock) dockObserver?.observe(unifiedDock);

  document.defaultView?.addEventListener("resize", scheduleReframe);
  scheduleReframe();

  return Object.freeze({
    reframe: scheduleReframe,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      for (const name of gestures)
        mapElement?.removeEventListener?.(name, manual, true);
      mapObserver?.disconnect();
      assistantObserver?.disconnect();
      dockObserver?.disconnect();
      document.defaultView?.removeEventListener("resize", scheduleReframe);
    },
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
  const capture = (state: ReturnType<typeof read>): typeof saved => {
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
      return {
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
  };
  const jump = (expected: NonNullable<typeof saved>) => {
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

      return true;
    } catch {
      return false;
    }
  };
  return Object.freeze({
    // A discovery sheet may cover a canonical detail. Keep its return independent.
    overlay(frame: (map: ExploreCameraMap) => void) {
      const state = read();
      const snapshot = capture(state);
      const { interaction, detail } = state;
      const element = document.getElementById("map");
      if (closed || !snapshot || !element) return;
      const previous = element.dataset.exploreCameraOwner;
      const token = ++epoch;
      owner("source-detail");
      const release = (restore: boolean) => {
        if (closed || epoch !== token) return;
        const current = read();
        const active = element.dataset.exploreCameraOwner;
        if (active !== "source-detail" && active !== "source-manual") return;
        ++epoch;
        owner(previous ?? "dataset");
        if (
          restore &&
          active === "source-detail" &&
          !current.blocked &&
          !current.destroyed &&
          current.map === snapshot.map &&
          current.dataset === snapshot.dataset &&
          current.interaction === interaction &&
          current.detail === detail
        )
          jump(snapshot);
      };
      try {
        snapshot.map.stop?.();
        frame(snapshot.map);
      } catch {
        release(true);
        return;
      }
      return release;
    },
    invalidate,
    generation: () => epoch,
    select(alreadyDetail: boolean): void {
      if (closed) return;
      const state = read();
      if (!alreadyDetail) {
        invalidate("detail");
        saved = capture(state);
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
          if (!jump(expected)) return false;
          saved = undefined;
          return true;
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
