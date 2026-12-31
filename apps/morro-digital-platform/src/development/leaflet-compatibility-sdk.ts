import {
  NAVIGATION_ROUTE_LAYER,
  NAVIGATION_ROUTE_OUTLINE,
  NAVIGATION_ROUTE_SOURCE,
} from "../navigation/navigation-route-presentation.js";
import type {
  MapboxGlMapLike,
  MapboxGlMarkerLike,
  MapboxGlModuleLike,
} from "@touristic/geospatial";

interface LeafletMapLike {
  readonly attributionControl: { setPosition(position: "topright"): unknown };
  setView(center: [number, number], zoom?: number, options?: object): this;
  fitBounds?(
    bounds: [[number, number], [number, number]],
    options: {
      paddingTopLeft: [number, number];
      paddingBottomRight: [number, number];
      maxZoom: number;
      animate: boolean;
    },
  ): this;
  getCenter(): Readonly<{ lat: number; lng: number }>;
  getZoom(): number;
  latLngToContainerPoint(
    center: [number, number],
  ): Readonly<{ x: number; y: number }>;
  on?(event: string, listener: () => void): this;
  off?(event: string, listener: () => void): this;
  stop?(): this;
  remove(): void;
}

interface LeafletLayerLike {
  addTo(map: LeafletMapLike): this;
}

interface LeafletMarkerLike extends LeafletLayerLike {
  setLatLng(position: [number, number]): this;
  remove(): void;
}

interface RouteLayer extends LeafletLayerLike {
  remove(): void;
}
interface LeafletNamespaceLike {
  geoJSON?(geometry: unknown, options: object): RouteLayer;
  map(container: string, options?: object): LeafletMapLike;
  tileLayer(url: string, options?: object): LeafletLayerLike;
  marker(position: [number, number], options?: object): LeafletMarkerLike;
  divIcon?(options: {
    readonly html: HTMLElement;
    readonly className: string;
  }): object;
}

export interface LeafletCompatibilityOptions {
  readonly initialCenter?: [number, number];
  readonly initialZoom?: number;
}

function resolveLeafletNamespace(
  source: object,
): LeafletNamespaceLike | undefined {
  const candidate: unknown = Reflect.get(source, "L");
  if (!candidate || typeof candidate !== "object") return undefined;

  const namespace = candidate as Partial<LeafletNamespaceLike>;
  if (
    typeof namespace.map !== "function" ||
    typeof namespace.tileLayer !== "function" ||
    typeof namespace.marker !== "function"
  ) {
    return undefined;
  }

  return namespace as LeafletNamespaceLike;
}

function requireLeafletNamespace(source: object): LeafletNamespaceLike {
  const leaflet = resolveLeafletNamespace(source);
  if (!leaflet) {
    throw new Error("Leaflet compatibility runtime is not available.");
  }
  return leaflet;
}

function toLeafletCoordinates(position: [number, number]): [number, number] {
  return [position[1], position[0]];
}

export function hasLeafletCompatibilitySdk(source: object): boolean {
  return Boolean(resolveLeafletNamespace(source));
}

export function createLeafletCompatibilitySdk(
  source: object,
  compatibilityOptions: LeafletCompatibilityOptions = {},
): MapboxGlModuleLike {
  const leaflet = requireLeafletNamespace(source);

  class LeafletCompatibilityMap implements MapboxGlMapLike {
    readonly nativeMap: LeafletMapLike;
    #center: [number, number];
    #zoom: number;

    constructor(options: {
      readonly container: string;
      readonly style?: string;
      readonly center: [number, number];
      readonly zoom: number;
    }) {
      const initialCenter =
        compatibilityOptions.initialCenter ?? options.center;
      const initialZoom = compatibilityOptions.initialZoom ?? options.zoom;

      this.#center = initialCenter;
      this.#zoom = initialZoom;
      this.nativeMap = leaflet
        .map(options.container, {
          zoomControl: false,
          attributionControl: true,
        })
        .setView(toLeafletCoordinates(initialCenter), initialZoom);

      // Keep the licence visible above the assistant's bottom sheet on mobile.
      this.nativeMap.attributionControl.setPosition("topright");

      leaflet
        .tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          // Identify this site to OSM without sending paths or query parameters.
          // This is tile-specific; the application's no-referrer policy stays intact.
          referrerPolicy: "strict-origin",
          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        })
        .addTo(this.nativeMap);
    }

    setCenter(center: [number, number]): void {
      this.#center = center;
      this.#zoom = this.nativeMap.getZoom();
      this.nativeMap.setView(toLeafletCoordinates(center), this.#zoom, {
        animate: false,
      });
    }

    getCenter(): Readonly<{ lng: number; lat: number }> {
      const { lng, lat } = this.nativeMap.getCenter();
      return { lng, lat };
    }

    getZoom(): number {
      return this.nativeMap.getZoom();
    }

    project(center: [number, number]): Readonly<{ x: number; y: number }> {
      return this.nativeMap.latLngToContainerPoint(
        toLeafletCoordinates(center),
      );
    }

    on(event: string, listener: () => void): void {
      this.nativeMap.on?.(event, listener);
    }

    off(event: string, listener: () => void): void {
      this.nativeMap.off?.(event, listener);
    }

    setZoom(zoom: number): void {
      const center = this.getCenter();
      this.jumpTo({ center: [center.lng, center.lat], zoom });
    }

    // Initial destination framing only; do not advertise generic tour fitBounds.
    fitDiscoverBounds(
      bounds: [[number, number], [number, number]],
      options: {
        readonly padding: {
          top: number;
          bottom: number;
          left: number;
          right: number;
        };
        readonly maxZoom: number;
      },
    ): boolean {
      if (!this.nativeMap.fitBounds) return false;
      const { padding, maxZoom } = options;
      this.nativeMap.fitBounds(
        [toLeafletCoordinates(bounds[0]), toLeafletCoordinates(bounds[1])],
        {
          paddingTopLeft: [padding.left, padding.top],
          paddingBottomRight: [padding.right, padding.bottom],
          maxZoom,
          animate: false,
        },
      );
      const center = this.nativeMap.getCenter();
      this.#center = [center.lng, center.lat];
      this.#zoom = this.nativeMap.getZoom();
      return true;
    }

    stop(): void {
      this.nativeMap.stop?.();
    }

    jumpTo(input: {
      readonly center: [number, number];
      readonly zoom: number;
    }): void {
      this.#center = input.center;
      this.#zoom = input.zoom;
      this.nativeMap.setView(toLeafletCoordinates(input.center), input.zoom, {
        animate: false,
      });
    }

    // Only the two navigation lines are supported. No generic fitBounds
    // or tour layers. Leaflet GeoJSON accepts the original [lng,lat] pairs.
    #route: unknown;
    #lines = new Map<string, RouteLayer>();
    addSource(id: string, input: unknown): void {
      const data = (
        input as { data?: { features?: { geometry?: { type?: string } }[] } }
      )?.data;
      const geometry = data?.features?.[0]?.geometry;
      if (
        id !== NAVIGATION_ROUTE_SOURCE ||
        geometry?.type !== "LineString" ||
        !leaflet.geoJSON
      )
        throw new Error("INVALID_NAVIGATION_LINE");
      this.#route = geometry;
    }
    getSource(id: string) {
      return id === NAVIGATION_ROUTE_SOURCE ? this.#route : undefined;
    }
    addLayer(input: unknown): void {
      const { id, source, paint } = input as {
        id: string;
        source: string;
        paint: Record<string, unknown>;
      };
      if (
        !leaflet.geoJSON ||
        !this.getSource(source) ||
        ![NAVIGATION_ROUTE_OUTLINE, NAVIGATION_ROUTE_LAYER].includes(id)
      )
        throw new Error("INVALID_NAVIGATION_LAYER");
      const line = leaflet.geoJSON(this.#route, {
        interactive: false,
        style: {
          color: paint["line-color"],
          weight: paint["line-width"],
          opacity: paint["line-opacity"],
          interactive: false,
        },
      });
      this.removeLayer(id);
      this.#lines.set(id, line);
      line.addTo(this.nativeMap);
    }
    getLayer(id: string) {
      return this.#lines.get(id);
    }
    removeLayer(id: string): void {
      this.#lines.get(id)?.remove();
      this.#lines.delete(id);
    }
    removeSource(id: string): void {
      if (id !== NAVIGATION_ROUTE_SOURCE) return;
      for (const key of this.#lines.keys()) this.removeLayer(key);
      this.#route = undefined;
    }

    // Navigation keeps one guidance engine across providers. Leaflet cannot
    // reproduce Mapbox pitch/bearing, so it degrades to animated center/zoom
    // while preserving route progress, instructions, speech and lifecycle.
    easeTo(input: {
      readonly center?: [number, number];
      readonly zoom?: number;
      readonly duration?: number;
    }): void {
      if (input.center) this.#center = input.center;
      if (Number.isFinite(Number(input.zoom))) this.#zoom = Number(input.zoom);
      this.nativeMap.setView(toLeafletCoordinates(this.#center), this.#zoom, {
        animate: true,
        duration: Math.max(0, Number(input.duration ?? 0)) / 1000,
      });
    }

    remove(): void {
      this.removeSource(NAVIGATION_ROUTE_SOURCE);
      this.nativeMap.remove();
    }
  }

  class LeafletCompatibilityMarker implements MapboxGlMarkerLike {
    readonly #element: HTMLElement | undefined;
    #position: [number, number] = [0, 0];
    #marker: LeafletMarkerLike | undefined;

    constructor(options?: { readonly element?: HTMLElement }) {
      this.#element = options?.element;
    }

    setLngLat(coordinates: [number, number]): MapboxGlMarkerLike {
      this.#position = coordinates;
      this.#marker?.setLatLng(toLeafletCoordinates(coordinates));
      return this;
    }

    addTo(map: MapboxGlMapLike): MapboxGlMarkerLike {
      if (!(map instanceof LeafletCompatibilityMap)) {
        throw new Error("Leaflet marker requires a Leaflet compatibility map.");
      }

      this.#marker?.remove();
      const icon =
        this.#element && leaflet.divIcon
          ? leaflet.divIcon({
              html: this.#element,
              className: "morro-leaflet-compatibility-marker",
            })
          : undefined;
      this.#marker = leaflet.marker(toLeafletCoordinates(this.#position), {
        ...(icon ? { icon } : {}),
        keyboard: false,
      });
      this.#marker.addTo(map.nativeMap);
      return this;
    }

    remove(): void {
      this.#marker?.remove();
      this.#marker = undefined;
    }
  }

  return {
    accessToken: "",
    Map: LeafletCompatibilityMap,
    Marker: LeafletCompatibilityMarker,
  };
}
