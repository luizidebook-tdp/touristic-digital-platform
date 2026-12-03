import { EventBus } from "@touristic/core";
import type { MapboxGlModuleLike } from "@touristic/geospatial";
import { describe, expect, it, vi } from "vitest";
import { createMorroGeospatialInitializer } from "./geospatial.js";

function createSdk() {
  const mapOptions: unknown[] = [];
  const removeMap = vi.fn();

  class Map {
    constructor(options: unknown) {
      mapOptions.push(options);
    }
    setCenter = vi.fn();
    remove = removeMap;
  }

  class Marker {
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove = vi.fn();
  }

  const sdk = {
    accessToken: "",
    Map,
    Marker,
  } as unknown as MapboxGlModuleLike;

  return { sdk, mapOptions, removeMap };
}

describe("createMorroGeospatialInitializer", () => {
  it("initializes the clean Home at the canonical Morro center with the audited visual contract", async () => {
    const fixture = createSdk();
    const events = new EventBus();
    const lifecycle: string[] = [];

    events.subscribe("MapInitialized", (event) => {
      lifecycle.push(event.type);
    });
    events.subscribe("MapReady", (event) => {
      lifecycle.push(event.type);
    });

    const initialize = createMorroGeospatialInitializer({
      sdk: fixture.sdk,
      accessToken: "runtime-token",
      containerId: "map",
      style: "mapbox://styles/mapbox/streets-v12",
      zoom: 13.5,
    });
    const engine = await initialize(events);

    expect(engine.initialized).toBe(true);
    expect(engine.providerId).toBe("mapbox");
    expect(fixture.sdk.accessToken).toBe("runtime-token");
    expect(fixture.mapOptions).toEqual([
      {
        container: "map",
        style: "mapbox://styles/mapbox/streets-v12",
        center: [-38.9167, -13.3833],
        zoom: 13.5,
        pitch: 0,
        bearing: 0,
        antialias: true,
        attributionControl: false,
        minZoom: 0,
        maxZoom: 20,
        projection: "globe",
      },
    ]);
    expect(lifecycle).toEqual(["MapInitialized", "MapReady"]);
  });

  it("uses destination overrides for map center and lifecycle events", async () => {
    const fixture = createSdk();
    const events = new EventBus();
    const initialized = vi.fn();
    events.subscribe("MapInitialized", initialized);

    const initialize = createMorroGeospatialInitializer({
      sdk: fixture.sdk,
      accessToken: "runtime-token",
      containerId: "map",
      style: "mapbox://styles/mapbox/streets-v12",
      zoom: 13.5,
      destination: {
        id: "itacare",
        center: {
          latitude: -14.277,
          longitude: -38.996,
        },
      },
    });

    await initialize(events);

    expect(fixture.mapOptions[0]).toMatchObject({
      center: [-38.996, -14.277],
    });
    expect(initialized.mock.calls[0]?.[0].payload).toMatchObject({
      destinationId: "itacare",
    });
  });

  it("publishes failure and does not publish ready when validation fails", async () => {
    const fixture = createSdk();
    const events = new EventBus();
    const ready = vi.fn();
    const failed = vi.fn();
    events.subscribe("MapReady", ready);
    events.subscribe("MapInitializationFailed", failed);

    const initialize = createMorroGeospatialInitializer({
      sdk: fixture.sdk,
      accessToken: "runtime-token",
      containerId: " ",
      style: "mapbox://styles/example/morro",
      zoom: 14,
    });

    await expect(initialize(events)).rejects.toThrow(
      "Map container id is required.",
    );
    expect(ready).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledOnce();
    expect(failed.mock.calls[0]?.[0].payload).toMatchObject({
      providerId: "mapbox",
      reason: "Map container id is required.",
    });
  });

  it("destroys the map when a lifecycle observer rejects", async () => {
    const fixture = createSdk();
    const events = new EventBus();
    const failed = vi.fn();
    events.subscribe("MapReady", () => {
      throw new Error("Map observer failed.");
    });
    events.subscribe("MapInitializationFailed", failed);

    const initialize = createMorroGeospatialInitializer({
      sdk: fixture.sdk,
      accessToken: "runtime-token",
      containerId: "map",
      style: "mapbox://styles/example/morro",
      zoom: 14,
    });

    await expect(initialize(events)).rejects.toThrow("Map observer failed.");
    expect(fixture.removeMap).toHaveBeenCalledOnce();
    expect(failed.mock.calls[0]?.[0].payload).toMatchObject({
      providerId: "mapbox",
      reason: "Map observer failed.",
    });
  });
});
