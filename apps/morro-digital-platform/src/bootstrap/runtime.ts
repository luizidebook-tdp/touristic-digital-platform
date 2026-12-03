import {
  createPlatformHealthSnapshot,
  createPlatformRuntime,
  EventBus,
  ModuleRegistry,
  type PlatformHealthCheckInput,
  type PlatformHealthSnapshot,
  type PlatformModule,
  type PlatformRuntime,
} from "@touristic/core";
import type { GeospatialEngine, MapMarker } from "@touristic/geospatial";
import { morroDeSaoPauloDestination } from "../config/destination.js";
import type { MorroPublicDestination } from "../runtime/public-destination.js";

const geospatialModule: PlatformModule = Object.freeze({
  id: "geospatial",
  version: "0.1.0",
  enabled: true,
});

const marketplaceModule: PlatformModule = Object.freeze({
  id: "marketplace",
  version: "0.1.0",
  dependencies: ["geospatial"],
  enabled: true,
});

export type GeospatialInitializer = (
  events: EventBus,
) => Promise<GeospatialEngine>;

export interface RuntimeDestinationConfig {
  readonly id: MorroPublicDestination["id"] | string;
  readonly name: MorroPublicDestination["name"] | string;
}

export interface BootstrapMorroDigitalOptions {
  readonly events?: EventBus;
  readonly initializeGeospatial?: GeospatialInitializer;
  readonly initialMarkers?: readonly MapMarker[];
  readonly destination?: RuntimeDestinationConfig;
}

export interface BootstrapResult {
  readonly runtime: PlatformRuntime;
  readonly startedModules: readonly string[];
  readonly geospatialEngine?: GeospatialEngine;
  readonly loadedMarkerCount: number;
  readonly readiness: PlatformHealthSnapshot;
}

function describeMarkerError(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Unknown marker loading error.";
}

async function cleanupGeospatialEngine(
  engine: GeospatialEngine,
): Promise<void> {
  try {
    await engine.destroy();
  } catch {
    return;
  }
}

async function publishMarkerFailure(
  events: EventBus,
  destination: RuntimeDestinationConfig,
  markers: readonly MapMarker[],
  error: unknown,
): Promise<void> {
  try {
    await events.publish(
      "MapMarkersLoadFailed",
      Object.freeze({
        destinationId: destination.id,
        markerIds: Object.freeze(markers.map((marker) => marker.id)),
        reason: describeMarkerError(error),
      }),
      { destinationId: destination.id },
    );
  } catch {
    return;
  }
}

async function loadInitialMarkers(
  engine: GeospatialEngine,
  events: EventBus,
  destination: RuntimeDestinationConfig,
  markers: readonly MapMarker[],
): Promise<number> {
  if (markers.length === 0) return 0;

  try {
    await engine.addMarkers(markers);
    await events.publish(
      "MapMarkersLoaded",
      Object.freeze({
        destinationId: destination.id,
        count: markers.length,
        markerIds: Object.freeze(markers.map((marker) => marker.id)),
      }),
      { destinationId: destination.id },
    );
    return markers.length;
  } catch (error) {
    await cleanupGeospatialEngine(engine);
    await publishMarkerFailure(events, destination, markers, error);
    throw error;
  }
}

function createBootstrapReadiness(
  runtime: PlatformRuntime,
  geospatialRequested: boolean,
  geospatialEngine: GeospatialEngine | undefined,
): PlatformHealthSnapshot {
  const checks: PlatformHealthCheckInput[] = [
    { name: "module-registry", status: "pass", critical: true },
    { name: "bootstrap", status: "pass", critical: true },
  ];

  if (geospatialRequested) {
    const initialized = geospatialEngine?.initialized === true;
    checks.push({
      name: "geospatial-runtime",
      status: initialized ? "pass" : "fail",
      critical: true,
      ...(initialized
        ? {}
        : { detail: "Requested geospatial runtime did not initialize." }),
    });
  }

  return createPlatformHealthSnapshot({
    service: "morro-digital-platform",
    destinationId: runtime.destination.id,
    checks,
  });
}

export async function bootstrapMorroDigital(
  options: BootstrapMorroDigitalOptions = {},
): Promise<BootstrapResult> {
  const destination = options.destination ?? morroDeSaoPauloDestination;
  const registry = new ModuleRegistry();
  registry.register(geospatialModule);
  registry.register(marketplaceModule);

  const events = options.events ?? new EventBus({ destinationId: destination.id });
  const runtime = createPlatformRuntime({
    destination: {
      id: destination.id,
      name: destination.name,
      locale: "pt-BR",
      enabledModules: ["geospatial", "marketplace"],
    },
    registry,
    events,
  });

  await runtime.events.publish(
    "DestinationLoaded",
    {
      destinationId: runtime.destination.id,
      modules: runtime.modules.map((module) => module.id),
    },
    { destinationId: runtime.destination.id },
  );

  const geospatialEngine = options.initializeGeospatial
    ? await options.initializeGeospatial(runtime.events)
    : undefined;
  const initialMarkers = options.initialMarkers ?? [];

  if (initialMarkers.length > 0 && !geospatialEngine) {
    throw new Error("Initial map markers require a geospatial initializer.");
  }

  const loadedMarkerCount = geospatialEngine
    ? await loadInitialMarkers(
        geospatialEngine,
        runtime.events,
        destination,
        initialMarkers,
      )
    : 0;
  const readiness = createBootstrapReadiness(
    runtime,
    Boolean(options.initializeGeospatial),
    geospatialEngine,
  );

  return Object.freeze({
    runtime,
    startedModules: Object.freeze(runtime.modules.map((module) => module.id)),
    ...(geospatialEngine ? { geospatialEngine } : {}),
    loadedMarkerCount,
    readiness,
  });
}
