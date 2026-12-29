import type { MapMarker, MapboxGlMapLike } from "@touristic/geospatial";
import type {
  DiscoveryOption,
  ExploreMapLocation,
} from "./explore-locations-control.js";

export interface ProjectedMarkerMember {
  readonly key: string;
  readonly longitude: number;
  readonly latitude: number;
}

export interface MarkerProjection {
  readonly x: number;
  readonly y: number;
}

export interface ProjectedMarkerGroup<T extends ProjectedMarkerMember> {
  readonly members: readonly T[];
  readonly anchor: T;
}

/** 44px centered button hit boxes plus a 4px gap, at the current camera. */
export function groupProjectedMarkers<T extends ProjectedMarkerMember>(
  members: readonly T[],
  project: (coordinates: [number, number]) => MarkerProjection,
): readonly ProjectedMarkerGroup<T>[] {
  const sorted = [...members].sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );
  if (
    sorted.some(
      (member) =>
        !member.key.trim() ||
        !Number.isFinite(member.longitude) ||
        !Number.isFinite(member.latitude),
    ) ||
    new Set(sorted.map((member) => member.key)).size !== sorted.length
  ) {
    throw new Error("Invalid marker membership");
  }
  const pixels = sorted.map((member) =>
    project([member.longitude, member.latitude]),
  );
  if (
    pixels.some(
      (point) => !Number.isFinite(point.x) || !Number.isFinite(point.y),
    )
  ) {
    throw new Error("Marker projection unavailable");
  }
  const parents = sorted.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parents[root] !== root) root = parents[root]!;
    while (parents[index] !== index) {
      const next = parents[index]!;
      parents[index] = root;
      index = next;
    }
    return root;
  };
  for (let left = 0; left < sorted.length; left += 1) {
    for (let right = left + 1; right < sorted.length; right += 1) {
      const a = pixels[left]!;
      const b = pixels[right]!;
      if (Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 48) {
        parents[find(right)] = find(left);
      }
    }
  }
  const components = new Map<number, number[]>();
  for (let index = 0; index < sorted.length; index += 1) {
    const root = find(index);
    const component = components.get(root) ?? [];
    component.push(index);
    components.set(root, component);
  }
  return Object.freeze(
    [...components.values()].map((indices) => {
      const score = (index: number): number =>
        indices.reduce((sum, other) => {
          const a = pixels[index]!;
          const b = pixels[other]!;
          return sum + (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        }, 0);
      // Equal scores keep lexical order. A real member anchor avoids collisions
      // introduced by centroids and needs no inverse/nonlinear projection.
      const anchor = indices.reduce((best, index) =>
        score(index) < score(best) ? index : best,
      );
      return Object.freeze({
        members: Object.freeze(indices.map((index) => sorted[index]!)),
        anchor: sorted[anchor]!,
      });
    }),
  );
}

export type DatasetMember =
  | ExploreMapLocation
  | (DiscoveryOption & { latitude: number; longitude: number });

export function groupDatasetMarkers(
  locations: readonly ExploreMapLocation[],
  registry: Map<string, readonly DatasetMember[]>,
  prefix: string,
  popup: boolean,
  nativeMap: MapboxGlMapLike | undefined,
  container: HTMLElement | null,
  markerForLocation: (
    location: ExploreMapLocation,
    index: number,
    popup: boolean,
  ) => MapMarker,
  clusterLabel: (count: number) => string,
  choices: readonly DiscoveryOption[],
  group = groupProjectedMarkers,
): readonly MapMarker[] {
  registry.clear();
  const members: (ProjectedMarkerMember & { location: DatasetMember })[] = [];
  const keys = new Set<string>();
  for (const [index, location] of locations.entries()) {
    const key =
      "source" in location &&
      location.source === "canonical" &&
      location.placeId
        ? JSON.stringify([
            "canonical",
            location.destinationId,
            location.placeId,
          ])
        : prefix + ":" + index;
    if (keys.has(key)) continue;
    keys.add(key);
    members.push({
      key,
      longitude: location.longitude,
      latitude: location.latitude,
      location,
    });
  }
  for (const option of choices) {
    const { latitude, longitude } = option;
    if (
      latitude === undefined ||
      longitude === undefined ||
      !(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)
    )
      continue;
    const key = JSON.stringify([
      option.destinationId,
      option.action,
      option.value,
      option.sourceReference,
      option.action === "source" ? option.positionKind : option.locale,
    ]);
    if (keys.has(key)) continue;
    keys.add(key);
    members.push({
      key,
      longitude,
      latitude,
      location: option,
    });
  }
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
      groups = group(members, (coordinates) =>
        projection!.call(nativeMap, coordinates),
      ).map((group) => ({
        members: [...group.members],
        anchor: group.anchor,
      }));
    } catch {
      supported = false;
    }
  }
  container?.setAttribute(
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
          : "select" in location
            ? "explore:" +
              category +
              ":" +
              (location.action === "source" ? "osm-source" : location.action) +
              ":" +
              location.value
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
        ...("select" in location
          ? {
              position: {
                latitude: location.latitude,
                longitude: location.longitude,
              },
            }
          : markerForLocation(location, 0, popup)),
        id,
        label:
          group.members.length > 1
            ? clusterLabel(group.members.length)
            : "select" in location
              ? (location.name ?? location.label)
              : location.name,
      });
    }),
  );
}
