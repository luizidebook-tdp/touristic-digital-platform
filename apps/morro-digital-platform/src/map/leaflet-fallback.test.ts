import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { morroDeSaoPauloDestination } from "../config/destination.js";
import {
  presentNavigationRoute,
  clearNavigationRoute,
} from "../navigation/navigation-route-presentation.js";
import { createLeafletCompatibilitySdk } from "../development/leaflet-compatibility-sdk.js";

function fixture() {
  let center = { lat: -13.3833, lng: -38.9167 },
    zoom = 14;
  const nativeMap = {
    attributionControl: { setPosition: vi.fn() },
    setView: vi.fn(function (
      position: [number, number],
      nextZoom: number = zoom,
    ): unknown {
      center = { lat: position[0], lng: position[1] };
      zoom = nextZoom;
      return nativeMap;
    }),
    fitBounds: vi.fn().mockReturnThis(),
    getCenter: () => center,
    getZoom: () => zoom,
    latLngToContainerPoint: vi.fn(() => ({ x: 120, y: 300 })),
    on: vi.fn().mockReturnThis(),
    off: vi.fn().mockReturnThis(),
    stop: vi.fn(),
    remove: vi.fn(),
  };
  const tiles = { addTo: vi.fn().mockReturnThis() };
  const leaflet = {
    geoJSON: vi.fn((data: unknown, options: object) => ({
      data,
      options,
      addTo: vi.fn().mockReturnThis(),
      remove: vi.fn(),
    })),
    map: vi.fn(() => nativeMap),
    tileLayer: vi.fn(() => tiles),
    marker: vi.fn(),
    divIcon: vi.fn(
      (options: { html: HTMLElement; className: string }) => options,
    ),
  };
  const sdk = createLeafletCompatibilitySdk({ L: leaflet });
  const map = new sdk.Map({
    container: "map",
    center: [-38.9167, -13.3833],
    zoom: 14,
    style: "development://morro-digital",
  });
  return { sdk, map, nativeMap, tiles, leaflet };
}

it("loads canonical OSM tiles with an origin-only referrer and visible attribution", () => {
  const { nativeMap, tiles, leaflet } = fixture();
  expect(leaflet.map).toHaveBeenCalledWith("map", {
    zoomControl: false,
    attributionControl: true,
  });
  expect(nativeMap.attributionControl.setPosition).toHaveBeenCalledWith(
    "topright",
  );
  expect(leaflet.tileLayer).toHaveBeenCalledWith(
    "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    {
      referrerPolicy: "strict-origin",
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    },
  );
  expect(tiles.addTo).toHaveBeenCalledWith(nativeMap);
});

it("reads the user's live Leaflet camera and restores it without animation or coordinate inversion", () => {
  const { map, nativeMap } = fixture();
  nativeMap.setView([-13.4, -38.93], 12);
  expect(map.getCenter?.()).toEqual({ lng: -38.93, lat: -13.4 });
  expect(map.getZoom?.()).toBe(12);
  map.setCenter([-38.94, -13.41]);
  expect(nativeMap.setView).toHaveBeenLastCalledWith([-13.41, -38.94], 12, {
    animate: false,
  });
  map.setZoom?.(16);
  expect(map.getCenter?.()).toEqual({ lng: -38.94, lat: -13.41 });
  expect(map.getZoom?.()).toBe(16);
  const cameraMap = map as typeof map & {
    stop(): void;
    jumpTo(input: { center: [number, number]; zoom: number }): void;
  };
  cameraMap.stop();
  cameraMap.jumpTo({ center: [-38.93, -13.4], zoom: 12 });
  expect(nativeMap.stop).toHaveBeenCalledOnce();
  expect(nativeMap.setView).toHaveBeenLastCalledWith([-13.4, -38.93], 12, {
    animate: false,
  });
});

it("projects through the native viewport after manual panning", () => {
  const { map, nativeMap } = fixture();
  expect(map.project?.([-38.93, -13.4])).toEqual({ x: 120, y: 300 });
  expect(nativeMap.latLngToContainerPoint).toHaveBeenCalledWith([
    -13.4, -38.93,
  ]);
});

it("forwards viewport events and preserves the actual interactive marker element", () => {
  const { sdk, map, nativeMap, leaflet } = fixture();
  const listener = vi.fn();
  map.on?.("moveend", listener);
  map.off?.("moveend", listener);
  expect(nativeMap.on).toHaveBeenCalledWith("moveend", listener);
  expect(nativeMap.off).toHaveBeenCalledWith("moveend", listener);
  const element = new EventTarget() as HTMLElement;
  element.addEventListener("click", listener);
  const nativeMarker = {
    addTo: vi.fn().mockReturnThis(),
    remove: vi.fn(),
    setLatLng: vi.fn(),
  };
  leaflet.marker.mockReturnValue(nativeMarker);
  const marker = new sdk.Marker({ element })
    .setLngLat([-38.99, -14.28])
    .addTo(map);
  const html = leaflet.divIcon.mock.calls[0]![0].html;
  expect(html).toBe(element);
  html.dispatchEvent(new Event("click"));
  expect(listener).toHaveBeenCalledOnce();
  marker.remove();
  expect(nativeMarker.remove).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "binds the fallback map to Explore while retaining navigation (failed real provider: %s)",
  async (failedReal) => {
    const sourcePath = new URL("../browser-entry.ts", import.meta.url);
    const source = ts.createSourceFile(
      sourcePath.pathname,
      readFileSync(sourcePath, "utf8"),
      ts.ScriptTarget.Latest,
    );
    const names = new Set([
      "setV1MapboxCompatibilityAliases",
      "startBrowserWithProvider",
    ]);
    const functions = source.statements.filter(
      (statement) =>
        ts.isFunctionDeclaration(statement) &&
        statement.name &&
        names.has(statement.name.text),
    );
    expect(functions).toHaveLength(2);
    const projection = source.statements.find(
      (node) =>
        ts.isFunctionDeclaration(node) &&
        node.name?.text === "toCoreDestinationConfig",
    );
    const { map } = fixture();
    const setNativeMap = vi.fn(),
      installBrowserNavigationRuntime = vi.fn(() => ({ destroy: vi.fn() }));
    const provider = { mode: "leaflet", sdk: {}, environment: {} };
    const startMorroDigitalBrowser = vi.fn(
      async (options: { onMapCreated?(instance: typeof map): void }) => {
        options.onMapCreated?.(map);
        return { ready: true };
      },
    );
    if (failedReal)
      startMorroDigitalBrowser.mockRejectedValueOnce(
        Error("WebGL unavailable"),
      );
    const script = ts.transpileModule(
      `
    const {provider,startMorroDigitalBrowser,installBrowserNavigationRuntime,setNativeMap}=dependencies;
    const globalThis={}, document={}, mapContainer={setAttribute(){}};
    const application={exploreLocations:{setNativeMap}};
    const activeDestination = dependencies.activeDestination;
    let activeNavigationRuntimeInstall,activeDiscoverPoiCleanup,leafletMap;
    ${projection?.getText(source) ?? ""}
    const clearBrowserNavigationRuntime=()=>activeNavigationRuntimeInstall?.destroy(),
      createTourMarkerElement=()=>{},updateStatus=()=>{},prepareMapContainerForFallback=()=>{},
      createFallbackMapProvider=()=>provider,installDiscoverPoiMarkers=()=>()=>{};
    ${functions.map((node) => node.getText(source)).join("\n")}
    return {start:startBrowserWithProvider,aliases:globalThis};
  `,
      { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
    ).outputText;
    const dependencies = {
      activeDestination: morroDeSaoPauloDestination,
      provider,
      startMorroDigitalBrowser,
      installBrowserNavigationRuntime,
      setNativeMap,
    };
    const execute = compileFunction(script, ["dependencies"]) as (
      context: typeof dependencies,
    ) => {
      start(
        input: typeof provider,
        currentAssistantDestination: () => {
          source: "static-fallback";
          destination: typeof morroDeSaoPauloDestination;
        },
      ): Promise<{ ready: boolean }>;
      aliases: { mapboxPrimaryInstance?: typeof map };
    };
    const runtime = execute(dependencies);
    const resolved = {
      source: "static-fallback" as const,
      destination: morroDeSaoPauloDestination,
    };
    const currentAssistantDestination = () => resolved;
    await expect(
      runtime.start(
        failedReal ? { ...provider, mode: "real" } : provider,
        currentAssistantDestination,
      ),
    ).resolves.toEqual({ ready: true });
    if (projection) {
      const { id, name, center } = morroDeSaoPauloDestination;
      expect(startMorroDigitalBrowser).toHaveBeenLastCalledWith(
        expect.objectContaining({ destination: { id, name, center } }),
      );
    }
    expect(setNativeMap).toHaveBeenCalledExactlyOnceWith(map);
    expect(runtime.aliases.mapboxPrimaryInstance).toBe(map);
    const [installed] = installBrowserNavigationRuntime.mock
      .calls[0] as unknown as [
      {
        currentDestination: () => unknown;
        currentAssistantDestination: () => unknown;
      },
    ];
    expect(installed.currentDestination()).toBe(resolved.destination);
    expect(installed.currentAssistantDestination()).toBe(resolved);
    expect(installBrowserNavigationRuntime).toHaveBeenCalledExactlyOnceWith({
      currentAssistantDestination,
      currentDestination: expect.any(
        Function,
      ) as () => typeof morroDeSaoPauloDestination,
      map,
      sdk: provider.sdk,
      document: expect.any(Object) as object,
    });
  },
);

it("preserves coordinate order, navigation and cleanup when WebGL is unavailable", () => {
  const { map, nativeMap } = fixture();
  expect(nativeMap.setView).toHaveBeenCalledWith([-13.3833, -38.9167], 14);
  map.setCenter([-38.92, -13.39]);
  expect(nativeMap.setView).toHaveBeenLastCalledWith([-13.39, -38.92], 14, {
    animate: false,
  });
  const navigationMap = map as typeof map & {
    easeTo(input: {
      center: [number, number];
      zoom: number;
      duration: number;
    }): void;
  };
  navigationMap.easeTo({ center: [-38.93, -13.4], zoom: 16, duration: 500 });
  expect(nativeMap.setView).toHaveBeenLastCalledWith([-13.4, -38.93], 16, {
    animate: true,
    duration: 0.5,
  });
  map.remove();
  expect(nativeMap.remove).toHaveBeenCalledOnce();
});

it("fits the governed home in the visible map above the assistant for both providers", () => {
  const sourcePath = new URL("../browser-entry.ts", import.meta.url);
  const source = ts.createSourceFile(
    sourcePath.pathname,
    readFileSync(sourcePath, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const helper = source.statements.find(
    (node) =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text === "fitGovernedHomeCamera",
  );
  const home = source.statements.find(
    (node) =>
      ts.isFunctionDeclaration(node) && node.name?.text === "discoverHomeView",
  );
  expect(helper).toBeDefined();
  expect(home).toBeDefined();
  const bbox = [-39.025, -14.3, -38.97, -14.245];
  const mapRect = {
    left: 0,
    top: 0,
    right: 390,
    bottom: 844,
    width: 390,
    height: 844,
  };
  const dockRect = {
    left: 0,
    top: 490,
    right: 390,
    bottom: 844,
    width: 390,
    height: 354,
  };
  const script = ts.transpileModule(
    `
    const { mapRect, dockRect, bbox, morroDeSaoPauloDestination } = deps;
    const activeDestination = morroDeSaoPauloDestination;
    const mapContainer = {getBoundingClientRect: () => mapRect};
    const document = {getElementById: id => id === 'unified-assistant-dock' ? ({getBoundingClientRect: () => dockRect}) : null};
    const exploreScope = () => ({bbox});
    const DISCOVER_HOME_ZOOM = 14.8;
    ${helper?.getText(source)}
    ${home?.getText(source)}
    return {fit:fitGovernedHomeCamera,readHome:discoverHomeView};
  `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const deps = {
    mapRect,
    dockRect,
    bbox,
    morroDeSaoPauloDestination,
  };
  const run = compileFunction(script, ["deps"]) as (input: typeof deps) => {
    fit(map: unknown, destination: unknown): boolean;
    readHome(
      map: unknown,
      fitted: boolean,
    ): { homeCenter: readonly [number, number]; homeZoom: number };
  };
  const { fit, readHome } = run(deps);
  const itacare = { id: "itacare" };
  const mapbox = { fitBounds: vi.fn() };
  expect(fit(mapbox, morroDeSaoPauloDestination)).toBe(false);
  expect(fit({}, itacare)).toBe(false);
  expect(fit(mapbox, itacare)).toBe(true);
  const bounds = [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[3]],
  ];
  const padding = { top: 72, bottom: 378, left: 24, right: 24 };
  expect(mapbox.fitBounds).toHaveBeenCalledExactlyOnceWith(bounds, {
    padding,
    maxZoom: 14.8,
    retainPadding: false,
    pitch: 0,
    bearing: 0,
    duration: 0,
  });
  const { map, nativeMap } = fixture();
  expect(fit(map, itacare)).toBe(true);
  expect(nativeMap.fitBounds).toHaveBeenCalledExactlyOnceWith(
    [
      [bbox[1], bbox[0]],
      [bbox[3], bbox[2]],
    ],
    {
      paddingTopLeft: [24, 72],
      paddingBottomRight: [24, 378],
      maxZoom: 14.8,
      animate: false,
    },
  );
  expect(map.fitBounds).toBeUndefined();
  nativeMap.setView([-14.286, -38.992], 11);
  expect(readHome(map, true)).toEqual({
    homeCenter: [-38.992, -14.286],
    homeZoom: 11,
  });
  const { longitude, latitude } = morroDeSaoPauloDestination.center;
  expect(readHome(map, false)).toEqual({
    homeCenter: [longitude, latitude],
    homeZoom: 14.8,
  });
  // The dock does not touch the viewport edge on devices with safe insets.
  Object.assign(dockRect, { top: 456.5, bottom: 810.5 });
  expect(fit(map, itacare)).toBe(true);
  expect(nativeMap.fitBounds).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ paddingBottomRight: [24, 411] }),
  );
  Object.assign(mapRect, { width: 844, right: 844, height: 390, bottom: 390 });
  Object.assign(dockRect, {
    left: 16,
    right: 400,
    top: 73,
    bottom: 374,
    width: 384,
    height: 301,
  });
  expect(fit(map, itacare)).toBe(true);
  expect(nativeMap.fitBounds).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      paddingTopLeft: [424, 62],
      paddingBottomRight: [24, 24],
    }),
  );
  mapRect.width = 0;
  expect(fit(map, itacare)).toBe(false);
  expect(nativeMap.fitBounds).toHaveBeenCalledTimes(3);
});

it("draws only the current walking line on Leaflet without intercepting marker taps", () => {
  const { map, nativeMap, leaflet } = fixture();
  const geometry = {
    type: "LineString",
    coordinates: [
      [-38.99, -14.28],
      [-38.989, -14.281],
    ],
  };
  const route = { features: [{ geometry }] };
  expect(presentNavigationRoute(map, route)).toBe(true);
  expect(leaflet.geoJSON.mock.calls.map(([g]) => g)).toEqual([
    geometry,
    geometry,
  ]);
  const lines = leaflet.geoJSON.mock.results.map(
    (entry) => entry.value as ReturnType<typeof leaflet.geoJSON>,
  );
  expect(lines[1]!.addTo).toHaveBeenCalledWith(nativeMap);
  expect(leaflet.geoJSON.mock.calls[1]?.[1]).toMatchObject({
    interactive: false,
    style: { color: "#1689ff", weight: 5.5 },
  });
  expect(presentNavigationRoute(map, route)).toBe(true);
  for (const line of lines) expect(line.remove).toHaveBeenCalledOnce();
  clearNavigationRoute(map);
  expect(map.getSource?.("navigation-route-source")).toBeUndefined();
  expect(map.getLayer?.("navigation-route-outline")).toBeUndefined();
  expect(map.fitBounds).toBeUndefined();
  expect(nativeMap.fitBounds).not.toHaveBeenCalled();
  expect(() => map.addSource?.("tour-route-source", { data: route })).toThrow();
});
