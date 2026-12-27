import { morroDeSaoPauloDestination } from "../config/destination.js";
import { describe, expect, it, vi } from "vitest";

import type { MapboxGlModuleLike } from "@touristic/geospatial";
import {
  resetNavigationSessionManagerForTests,
  type RouteCoordinate,
  type RouteFeatureCollection,
} from "@touristic/navigation";

import type { NavigationDomEventBridge } from "./navigation-dom-events.js";
import type {
  BrowserNavigationWiring,
  BrowserNavigationWiringOptions,
} from "./browser-navigation-wiring.js";
import {
  createNavigationSessionBootstrap,
  type NavigationSessionBootstrap,
} from "./navigation-session-bootstrap.js";
import { createNavigationDomLifecycle } from "./navigation-dom-lifecycle.js";

function routeData(): RouteFeatureCollection {
  return {
    type: "FeatureCollection",
    features: [
      {
        geometry: {
          type: "LineString",
          coordinates: [
            [-38.917, -13.376],
            [-38.916, -13.375],
          ],
        },
      },
    ],
  };
}

function setup(
  eventBridge?: NavigationDomEventBridge,
  destinationId: string = morroDeSaoPauloDestination.id,
  bootstrapOverride?: NavigationSessionBootstrap,
) {
  let current = { ...morroDeSaoPauloDestination, id: destinationId };
  const classes = new Set<string>();
  const style: Record<string, string> = {};
  const listeners = new Map<string, (event: Event) => void>();
  const dispatched: string[] = [];
  const endButton = {
    style,
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
    ) {
      if (typeof listener === "function") listeners.set(type, listener);
    },
    removeEventListener(type: string) {
      listeners.delete(type);
    },
  } as unknown as HTMLElement;
  const document = {
    documentElement: {
      dataset: { destinationId },
    },
    body: {
      classList: {
        add(value: string) {
          classes.add(value);
        },
        remove(value: string) {
          classes.delete(value);
        },
        contains(value: string) {
          return classes.has(value);
        },
      },
    },
    getElementById(id: string) {
      return id === "end-navigation-btn" ? endButton : null;
    },
    defaultView: {
      dispatchEvent(event: Event) {
        dispatched.push(event.type);
        return true;
      },
    },
  } as unknown as Document;

  const bootstrapStart = vi.fn<NavigationSessionBootstrap["start"]>(async () =>
    routeData(),
  );
  const bootstrapStop = vi.fn<() => void>();
  const bootstrap: NavigationSessionBootstrap = {
    start: bootstrapStart,
    stop: bootstrapStop,
    isActive: () => false,
    getActiveSessionId: () => 7,
  };
  const lifecycle = createNavigationDomLifecycle({
    currentDestination: () => current,
    document,
    bootstrap: bootstrapOverride ?? bootstrap,
    ...(eventBridge ? { eventBridge } : {}),
  });

  return {
    lifecycle,
    document,
    classes,
    style,
    dispatched,
    bootstrapStart,
    bootstrapStop,
    replaceOwner() {
      current = { ...current };
    },
    clickEnd() {
      listeners.get("click")?.(new Event("click", { cancelable: true }));
    },
    hasEndListener() {
      return listeners.has("click");
    },
  };
}

describe("navigation DOM lifecycle", () => {
  it("applies the V1 active state and emits navigationStarted", async () => {
    const context = setup();
    await context.lifecycle.start({ longitude: -38.916, latitude: -13.375 });

    expect(context.classes.has("navigation-active")).toBe(true);
    expect(context.style.display).toBe("block");
    expect(context.style.opacity).toBe("1");
    expect(context.style.pointerEvents).toBe("auto");
    expect(context.dispatched).toContain("navigationStarted");
    expect(context.lifecycle.isActive()).toBe(true);
  });

  it("ends navigation from the preserved end-navigation button", async () => {
    const context = setup();
    await context.lifecycle.start({ longitude: -38.916, latitude: -13.375 });
    context.bootstrapStop.mockClear();

    context.clickEnd();

    expect(context.bootstrapStop).toHaveBeenCalledTimes(1);
    expect(context.classes.has("navigation-active")).toBe(false);
    expect(context.style.display).toBe("none");
    expect(context.style.opacity).toBe("0");
    expect(context.style.pointerEvents).toBe("none");
    expect(context.dispatched).toContain("navigationEnded");
    expect(context.lifecycle.isActive()).toBe(false);
  });

  it("publishes canonical cancelled and arrived reasons through the bridge", async () => {
    const started = vi.fn<NavigationDomEventBridge["started"]>();
    const status = vi.fn<NavigationDomEventBridge["status"]>((input) => ({
      phase: input.phase ?? "idle",
      hasRoute: input.hasRoute === true,
      hasInstructions: input.hasInstructions === true,
      hasUserLocation: input.hasUserLocation === true,
      isActive: input.isActive === true,
      isPaused: input.isPaused === true,
      currentStepIndex: input.currentStepIndex ?? 0,
      totalSteps: input.totalSteps ?? 0,
      routeDistance: input.routeDistance ?? 0,
      routeDuration: input.routeDuration ?? 0,
      routeProgress: input.routeProgress ?? 0,
      navigationSessionId: input.navigationSessionId ?? null,
      recalculations: input.recalculations ?? 0,
      destination: input.destination ?? "",
      timestamp: input.timestamp ?? 0,
    }));
    const ended = vi.fn<NavigationDomEventBridge["ended"]>();
    const bridge: NavigationDomEventBridge = {
      started,
      status,
      location: vi.fn(),
      runtime: vi.fn(),
      ended,
      getLastStatus: () => null,
    };
    const context = setup(bridge);

    await context.lifecycle.start({ longitude: -38.916, latitude: -13.375 });
    context.clickEnd();
    expect(started).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 7 }),
    );
    expect(ended).toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: "cancelled" }),
    );

    await context.lifecycle.start({ longitude: -38.916, latitude: -13.375 });
    context.lifecycle.stop("arrived");
    expect(ended).toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: "arrived" }),
    );
    expect(status).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: "arrived", isActive: false }),
    );
  });

  it("keeps V1 navigation UI hidden when bootstrap fails", async () => {
    const context = setup();
    context.bootstrapStart.mockRejectedValueOnce(new Error("route failed"));

    await expect(
      context.lifecycle.start({ longitude: -38.916, latitude: -13.375 }),
    ).rejects.toThrow("route failed");

    expect(context.classes.has("navigation-active")).toBe(false);
    expect(context.style.display).toBe("none");
    expect(context.dispatched).not.toContain("navigationStarted");
  });

  it("prevents a stale bootstrap from activating UI after stop", async () => {
    const context = setup();
    let resolveStart: (route: RouteFeatureCollection) => void = () => {
      throw new Error("Navigation start resolver was not initialized.");
    };
    context.bootstrapStart.mockImplementationOnce(
      () =>
        new Promise<RouteFeatureCollection>((resolve) => {
          resolveStart = resolve;
        }),
    );

    const pending = context.lifecycle.start({
      longitude: -38.916,
      latitude: -13.375,
    });
    context.lifecycle.stop();
    resolveStart(routeData());

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(context.classes.has("navigation-active")).toBe(false);
    expect(context.dispatched).not.toContain("navigationStarted");
  });

  it.each(["morro-de-sao-paulo", "itacare", "ilheus-ba"])(
    "guards request startup while preserving committed navigation in %s",
    async (destinationId) => {
      const context = setup(undefined, destinationId);
      const coordinates = { longitude: -38.916, latitude: -13.375 };
      let current = true;
      const guard = () => {
        if (!current) throw new DOMException("stale", "AbortError");
      };
      let assertSession: (() => void) | undefined;
      context.bootstrapStart.mockImplementationOnce(
        async (_end, _opts, check) => {
          assertSession = check;
          check?.();
          return routeData();
        },
      );
      await context.lifecycle.start(coordinates, {}, guard);
      current = false;
      expect(() => assertSession?.()).not.toThrow();
      context.bootstrapStop.mockClear();
      await expect(
        context.lifecycle.start(coordinates, {}, guard),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(context.bootstrapStop).not.toHaveBeenCalled();
      expect(context.bootstrapStart).toHaveBeenCalledTimes(1);
      expect(context.lifecycle.isActive()).toBe(true);
      context.replaceOwner();
      expect(() => assertSession?.()).toThrow(/context changed/);
      expect(context.lifecycle.isActive()).toBe(false);
    },
  );

  it.each(["morro-de-sao-paulo", "itacare", "ilheus-ba"])(
    "rejects a superseded turn between route resolution and commit in %s",
    async (destinationId) => {
      const context = setup(undefined, destinationId);
      let current = true;
      context.bootstrapStart.mockImplementationOnce(
        async (_end, _opts, check) => {
          check?.();
          current = false;
          return routeData();
        },
      );
      await expect(
        context.lifecycle.start(
          { longitude: -38.916, latitude: -13.375 },
          {},
          () => {
            if (!current) throw new DOMException("stale", "AbortError");
          },
        ),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(context.bootstrapStop).toHaveBeenCalledTimes(2);
      expect(context.lifecycle.isActive()).toBe(false);
      expect(context.classes.has("navigation-active")).toBe(false);
      expect(context.dispatched).not.toContain("navigationStarted");
    },
  );

  it.each(["GPS", "route"])(
    "checks the request guard at the %s bootstrap boundary",
    async (phase) => {
      const context = setup();
      let current = true;
      let routeRequested = false;
      context.bootstrapStart.mockImplementationOnce(
        async (_end, _opts, check) => {
          if (phase === "GPS") current = false;
          check?.();
          routeRequested = true;
          current = false;
          check?.();
          return routeData();
        },
      );
      await expect(
        context.lifecycle.start(
          { longitude: -38.916, latitude: -13.375 },
          {},
          () => {
            if (!current) throw new DOMException("stale", "AbortError");
          },
        ),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(routeRequested).toBe(phase === "route");
      expect(context.lifecycle.isActive()).toBe(false);
      expect(context.dispatched).not.toContain("navigationStarted");
    },
  );

  it("does not stop a newer route when an older bootstrap settles", async () => {
    const context = setup();
    const coordinates = { longitude: -38.916, latitude: -13.375 };
    let resolveOld!: (data: RouteFeatureCollection) => void;
    context.bootstrapStart.mockImplementationOnce(
      () =>
        new Promise<RouteFeatureCollection>((resolve) => {
          resolveOld = resolve;
        }),
    );
    const old = context.lifecycle.start(coordinates, {}, () => {});
    const rejected = expect(old).rejects.toMatchObject({ name: "AbortError" });
    await context.lifecycle.start(coordinates);
    context.bootstrapStop.mockClear();
    resolveOld(routeData());
    await rejected;
    expect(context.bootstrapStop).not.toHaveBeenCalled();
    expect(context.lifecycle.isActive()).toBe(true);
  });

  it("removes the end button listener and tears down on destroy", async () => {
    const context = setup();
    expect(context.hasEndListener()).toBe(true);
    await context.lifecycle.start({ longitude: -38.916, latitude: -13.375 });

    context.lifecycle.destroy();

    expect(context.hasEndListener()).toBe(false);
    expect(context.bootstrapStop).toHaveBeenCalled();
    expect(context.lifecycle.isActive()).toBe(false);
  });
});

describe("request ownership across the real navigation bootstrap", () => {
  function setupComposition() {
    const start = [-38.994, -14.281] as const;
    const first = { longitude: -38.993, latitude: -14.28 };
    const second = { longitude: -38.992, latitude: -14.279 };
    const resources = new Map<number, Set<string>>();
    const stopped: number[] = [];
    const route: RouteFeatureCollection = {
      features: [
        {
          geometry: {
            type: "LineString",
            coordinates: [start, [first.longitude, first.latitude]],
          },
        },
      ],
    };
    const requestRouteImpl = vi.fn(async () => route);
    const resolveStartCoordinate = vi.fn<
      (signal: AbortSignal) => Promise<RouteCoordinate>
    >(async () => start);
    let onFirstWiringStart: () => void = () => {};
    const createWiring = vi.fn<
      (options: BrowserNavigationWiringOptions) => BrowserNavigationWiring
    >((wiring) => {
      const id = wiring.sessionId;
      if (id === undefined) throw new Error("Missing session identity");
      return {
        composition: {} as BrowserNavigationWiring["composition"],
        start() {
          resources.set(id, new Set(["marker", "route", "watcher"]));
          if (createWiring.mock.calls.length === 1) onFirstWiringStart();
        },
        stop() {
          stopped.push(id);
          resources.delete(id);
        },
      };
    });
    const bootstrap = createNavigationSessionBootstrap({
      map: { setCenter: vi.fn(), remove: vi.fn() },
      sdk: { Map: vi.fn(), Marker: vi.fn() } as unknown as MapboxGlModuleLike,
      geolocationDriver: {
        getCurrentPosition: vi.fn(),
        watchPosition: vi.fn(() => 1),
        clearWatch: vi.fn(),
      },
      resolveStartCoordinate,
      requestRouteImpl,
      createWiring,
    });
    const ui = setup(undefined, "itacare", bootstrap);

    return {
      ...ui,
      bootstrap,
      first,
      second,
      route,
      resources,
      stopped,
      createWiring,
      requestRouteImpl,
      resolveStartCoordinate,
      onFirstStart(callback: () => void) {
        onFirstWiringStart = callback;
      },
      dispose() {
        ui.lifecycle.destroy();
        resetNavigationSessionManagerForTests();
      },
    };
  }

  it("cleans the uncommitted wiring when the request becomes stale inside wiring.start", async () => {
    const c = setupComposition();
    let current = true;
    c.onFirstStart(() => {
      current = false;
      expect(c.resources.size).toBe(1);
    });
    try {
      await expect(
        c.lifecycle.start(c.first, {}, () => {
          if (!current) throw new DOMException("stale", "AbortError");
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      const session = c.createWiring.mock.calls[0]?.[0].sessionId;
      expect(c.resolveStartCoordinate).toHaveBeenCalledTimes(1);
      expect(c.requestRouteImpl).toHaveBeenCalledTimes(1);
      expect(c.stopped).toEqual([session]);
      expect(c.resources.size).toBe(0);
      expect(c.bootstrap.getActiveSessionId()).toBeNull();
      expect(c.bootstrap.isActive()).toBe(false);
      expect(c.lifecycle.isActive()).toBe(false);
      expect(c.dispatched).not.toContain("navigationStarted");
    } finally {
      c.dispose();
    }
  });

  it("leaves only the newer session resources when a replacement starts inside old wiring.start", async () => {
    const c = setupComposition();
    let replacement: Promise<RouteFeatureCollection> | undefined;
    c.onFirstStart(() => {
      replacement = c.lifecycle.start(c.second);
    });
    try {
      await expect(
        c.lifecycle.start(c.first, {}, () => {}),
      ).rejects.toMatchObject({ name: "AbortError" });
      if (!replacement) throw new Error("Missing replacement");
      await expect(replacement).resolves.toEqual(c.route);
      const oldId = c.createWiring.mock.calls[0]?.[0].sessionId;
      const newId = c.createWiring.mock.calls[1]?.[0].sessionId;
      if (oldId === undefined || newId === undefined)
        throw new Error("Missing session identities");
      expect(newId).not.toBe(oldId);
      expect(c.stopped).toEqual([oldId]);
      expect([...c.resources.keys()]).toEqual([newId]);
      expect(c.resources.get(newId)).toEqual(
        new Set(["marker", "route", "watcher"]),
      );
      expect(c.bootstrap.getActiveSessionId()).toBe(newId);
      expect(c.lifecycle.isActive()).toBe(true);
      expect(c.dispatched).toEqual(["navigationStarted"]);
    } finally {
      c.dispose();
    }
  });

  it("keeps committed recalculation available after a new assistant turn", async () => {
    const c = setupComposition();
    let current = true;
    const guard = vi.fn(() => {
      if (!current) throw new DOMException("stale", "AbortError");
    });
    try {
      await c.lifecycle.start(c.first, {}, guard);
      const wiring = c.createWiring.mock.calls[0]?.[0];
      const recalculate = wiring?.requestRecalculationRoute;
      if (!recalculate || wiring?.sessionId === undefined)
        throw new Error("Missing route recalculation");
      guard.mockClear();
      current = false;
      await expect(
        recalculate({
          start: [-38.995, -14.282],
          end: [c.first.longitude, c.first.latitude],
          signal: new AbortController().signal,
          attempt: 1,
        }),
      ).resolves.toEqual(c.route);
      expect(guard).not.toHaveBeenCalled();
      expect(c.requestRouteImpl).toHaveBeenCalledTimes(2);
      expect(c.stopped).toEqual([]);
      expect(c.resources.has(wiring.sessionId)).toBe(true);
      expect(c.bootstrap.getActiveSessionId()).toBe(wiring.sessionId);
      expect(c.lifecycle.isActive()).toBe(true);
      expect(c.dispatched).toEqual(["navigationStarted"]);
    } finally {
      c.dispose();
    }
  });
});
