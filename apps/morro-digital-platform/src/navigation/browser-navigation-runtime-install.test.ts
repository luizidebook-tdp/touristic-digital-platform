import { describe, expect, it, vi } from "vitest";

import type {
  MapboxGlMapLike,
  MapboxGlModuleLike,
} from "@touristic/geospatial";
import {
  createNavigationHealthSnapshot,
  type NavigationRuntimeSnapshot,
} from "@touristic/navigation";

import type {
  BrowserAssistantRuntime,
  BrowserAssistantRuntimeOptions,
} from "../assistant/browser-assistant-runtime.js";
import { morroDeSaoPauloDestination as morro } from "../config/destination.js";
import type { NavigationContextualSuggestions } from "./navigation-contextual-suggestions.js";
import type { NavigationDomEventBridge } from "./navigation-dom-events.js";
import type { NavigationDomLifecycle } from "./navigation-dom-lifecycle.js";
import type { NavigationGuidanceUi } from "./navigation-guidance-ui.js";
import type {
  NavigationRequestPort,
  NavigationRequestPortOptions,
} from "./navigation-request-port.js";
import {
  createNavigationSessionBootstrap,
  type NavigationSessionBootstrap,
  type NavigationSessionBootstrapOptions,
} from "./navigation-session-bootstrap.js";
import type { NavigationSpeech } from "./navigation-speech.js";
import { clearRecentBrowserLocation } from "./browser-geolocation.js";
import { installBrowserNavigationRuntime } from "./browser-navigation-runtime-install.js";

function eventBridge(): NavigationDomEventBridge {
  return {
    started: vi.fn(),
    status: vi.fn<NavigationDomEventBridge["status"]>((input) =>
      createNavigationHealthSnapshot(input),
    ),
    location: vi.fn(),
    runtime: vi.fn(),
    ended: vi.fn(),
    getLastStatus: () => null,
  };
}

function bootstrapStub(active = false): NavigationSessionBootstrap {
  return {
    start: vi.fn(),
    stop: vi.fn(),
    isActive: vi.fn(() => active),
    getActiveSessionId: vi.fn(() => (active ? 9 : null)),
  };
}

function lifecycleStub(
  overrides: Partial<NavigationDomLifecycle> = {},
): NavigationDomLifecycle {
  return {
    start: vi.fn(),
    stop: vi.fn(),
    destroy: vi.fn(),
    isActive: vi.fn(() => false),
    ...overrides,
  };
}

function requestPortStub(destroy: () => void = vi.fn()): NavigationRequestPort {
  return { destroy };
}

function guidanceUiStub(): NavigationGuidanceUi {
  return {
    start: vi.fn(),
    update: vi.fn(),
    stop: vi.fn(),
    destroy: vi.fn(),
  };
}

function assistantStub(destroy: () => void = vi.fn()): BrowserAssistantRuntime {
  return {
    process: vi.fn(async () => ({ text: "ok" })),
    destroy,
  };
}

function speechStub(stop: () => void = vi.fn()): NavigationSpeech {
  return {
    speak: vi.fn(() => true),
    stop,
    language: () => "pt",
    destroy: vi.fn(),
  };
}

function contextualSuggestionsStub(): NavigationContextualSuggestions {
  return {
    start: vi.fn(),
    observe: vi.fn(() => null),
    stop: vi.fn(),
    destroy: vi.fn(),
  };
}

function runtimeSnapshot(): NavigationRuntimeSnapshot {
  return {
    routeIdentity: "route-a",
    projectedCoordinate: [-38.917, -13.376],
    segmentIndex: 0,
    offRouteDistance: 2,
    totalDistance: 100,
    totalDuration: 80,
    completedDistance: 20,
    remainingDistance: 80,
    remainingDuration: 64,
    progress: 0.2,
    progressPercent: 20,
    rawBearing: 90,
    bearing: 90,
    distanceToNextManeuver: 30,
    visualLocation: { latitude: -13.376, longitude: -38.917 },
    visualDeadZoneMeters: 2,
    visualHeldByDeadZone: false,
    visualHeldByBackwardGuard: false,
    visualRouteSnapped: true,
    visualIgnoredStaleUpdate: false,
    guidance: {
      instruction: "Continue",
      original: "Continue",
      formattedDistance: "30 m",
      remainingDistance: "80 m",
      estimatedTime: "1 min",
      progress: 20,
      stepIndex: 1,
      totalSteps: 4,
    },
  };
}

describe("browser navigation runtime install", () => {
  it("composes bootstrap, assistant, event bridge, guidance UI, DOM lifecycle and request port", () => {
    const map = {
      setCenter: vi.fn(),
      remove: vi.fn(),
    } as MapboxGlMapLike;
    const sdk = {
      accessToken: "token",
      Map: vi.fn(),
      Marker: vi.fn(),
    } as unknown as MapboxGlModuleLike;
    const document = {} as Document;
    const bootstrap = bootstrapStub();
    const lifecycleStop = vi.fn<(reason?: string) => void>();
    const lifecycleDestroy = vi.fn<() => void>();
    const lifecycle = lifecycleStub({
      stop: lifecycleStop,
      destroy: lifecycleDestroy,
    });
    const requestPortDestroy = vi.fn<() => void>();
    const requestPort = requestPortStub(requestPortDestroy);
    const bridge = eventBridge();
    const guidanceUi = guidanceUiStub();
    const assistant = assistantStub();
    const createBootstrap = vi.fn<
      (options: NavigationSessionBootstrapOptions) => NavigationSessionBootstrap
    >(() => bootstrap);
    const createLifecycle = vi.fn(() => lifecycle);
    const createRequestPort = vi.fn<
      (options: NavigationRequestPortOptions) => NavigationRequestPort
    >(() => requestPort);
    const createEventBridge = vi.fn(() => bridge);
    const createGuidanceUi = vi.fn(() => guidanceUi);
    const installAssistant = vi.fn<
      (options: BrowserAssistantRuntimeOptions) => BrowserAssistantRuntime
    >(() => assistant);

    const snapshot = { destination: morro, source: "static-fallback" as const };
    let active: typeof morro | null = morro;
    const currentDestination = () => active;
    const installed = installBrowserNavigationRuntime({
      currentDestination,
      currentAssistantDestination: () => snapshot,
      map,
      sdk,
      document,
      createBootstrap,
      createLifecycle,
      createRequestPort,
      createEventBridge,
      createGuidanceUi,
      installAssistant,
    });

    expect(createBootstrap).toHaveBeenCalledTimes(1);
    expect(createGuidanceUi).toHaveBeenCalledWith(document);
    const bootstrapOptions = createBootstrap.mock.calls[0]?.[0];
    expect(bootstrapOptions).toBeDefined();
    expect(bootstrapOptions?.map).toBe(map);
    expect(bootstrapOptions?.sdk).toBe(sdk);
    expect(typeof bootstrapOptions?.onAutoEnd).toBe("function");
    bootstrapOptions?.onAutoEnd?.();
    expect(lifecycleStop).toHaveBeenCalledWith("arrived");
    expect(createLifecycle).toHaveBeenCalledWith({
      currentDestination,
      document,
      bootstrap,
      eventBridge: bridge,
    });
    expect(createRequestPort).toHaveBeenCalledTimes(1);
    const requestPortOptions = createRequestPort.mock.calls[0]?.[0];
    expect(requestPortOptions).toBeDefined();
    expect(requestPortOptions?.document).toBe(document);
    expect(requestPortOptions?.lifecycle).toBe(lifecycle);
    expect(typeof requestPortOptions?.onError).toBe("function");
    const status = {
      id: "home-walking-status",
      textContent: "",
      setAttribute: vi.fn(),
    };
    document.getElementById = vi.fn(() => status as unknown as HTMLElement);
    requestPortOptions?.onError?.(new Error("PERMISSION_DENIED"));
    expect(status.textContent).toContain("GPS");
    requestPortOptions?.onError?.(new Error("WALKING_DECLINED"));
    expect(status.textContent).toBe("");
    requestPortOptions?.onError?.(new Error("ROUTING_UNAVAILABLE"));
    expect(status.textContent).toBe("Rotas indisponíveis neste destino.");
    requestPortOptions?.onError?.(new DOMException("stale", "AbortError"));
    expect(status.textContent).toBe("Rotas indisponíveis neste destino.");
    const line = { textContent: "Posso te levar", setAttribute: vi.fn() };
    const card = {
      dataset: { messageType: "place-detail" },
      querySelector: (selector: string) =>
        selector.includes("contextual-copy") ? line : null,
    };
    document.getElementById = (id) =>
      id === "assistant-category-results-message"
        ? (card as unknown as HTMLElement)
        : null;
    requestPortOptions?.onError?.(new Error("WALKING_DECLINED"));
    expect(line.textContent).toBe("Posso te levar");
    requestPortOptions?.onError?.(new Error("ROUTING_UNAVAILABLE"));
    expect(line.textContent).toBe("Rotas indisponíveis neste destino.");
    expect(line.setAttribute).toHaveBeenCalledWith("role", "status");
    const notice = "Local QA. Directions are unavailable at this destination.";
    Object.assign(card.dataset, {
      conversationTurnId: "selection",
      contextualVoiceCopy: notice,
    });
    Object.assign(line, {
      dataset: { walkingUnavailableTurn: "selection" },
      textContent: notice,
    });
    requestPortOptions?.onError?.(new Error("ROUTING_UNAVAILABLE"));
    expect(line.textContent).toBe(notice);
    requestPortOptions?.onError?.(new Error("PERMISSION_DENIED"));
    expect(line.textContent).toContain("GPS");
    requestPortOptions?.onError?.(new Error("NAVIGATION_UNAVAILABLE"));
    expect(line.textContent).toBe(notice);
    Object.assign(card.dataset, { conversationTurnId: "another" });
    requestPortOptions?.onError?.(new Error("ROUTING_UNAVAILABLE"));
    expect(line.textContent).toBe("Rotas indisponíveis neste destino.");
    const resolve = installAssistant.mock.calls[0]?.[0].currentDestination;
    expect(resolve?.()).toBe(snapshot);
    active = null;
    expect(resolve?.()).toBeNull();
    active = morro;
    expect(installAssistant).toHaveBeenCalledWith({
      currentDestination: resolve,
      document,
      navigation: lifecycle,
    });
    expect(installed.bootstrap).toBe(bootstrap);
    expect(installed.lifecycle).toBe(lifecycle);
    expect(installed.requestPort).toBe(requestPort);
    expect(installed.eventBridge).toBe(bridge);
    expect(installed.guidanceUi).toBe(guidanceUi);
    expect(installed.assistant).toBe(assistant);
  });

  it.each([
    ["unresolved", null, false, false],
    [
      "invalid identity",
      { ...morro, id: " invalid ", modules: { map: true, assistant: false } },
      false,
      false,
    ],
    [
      "missing flag",
      { ...morro, modules: { map: true, navigation: true } },
      false,
      false,
    ],
    [
      "no map",
      { ...morro, modules: { map: false, assistant: false } },
      false,
      false,
    ],
    [
      "map only",
      {
        ...morro,
        id: "itacare",
        modules: { map: true, assistant: false, navigation: false },
      },
      false,
      true,
    ],
    [
      "navigation only",
      { ...morro, modules: { ...morro.modules, assistant: false } },
      false,
      true,
    ],
    [
      "assistant without navigation",
      { ...morro, modules: { ...morro.modules, navigation: false } },
      true,
      false,
    ],
  ] as const)(
    "gates assistant startup independently: %s",
    (_, destination, enabled, languageOnly) => {
      const settings = { refresh: vi.fn(), destroy: vi.fn() };
      const installLanguageSettings = vi.fn(() => settings);
      const view = new EventTarget();
      const bootstrap = bootstrapStub();
      const guidance = guidanceUiStub();
      const suggestions = contextualSuggestionsStub();
      const createContextualSuggestions = vi.fn(() => suggestions);
      const installAssistant = vi.fn(() => assistantStub());
      const installAssistantFeedback = vi.fn(() => ({ destroy: vi.fn() }));
      const provider = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("Unexpected network"));
      const document = { defaultView: view } as unknown as Document;
      try {
        const installed = installBrowserNavigationRuntime({
          currentDestination: () => destination,
          installLanguageSettings,
          map: { setCenter: vi.fn(), remove: vi.fn() },
          sdk: { accessToken: "", Map: vi.fn(), Marker: vi.fn() },
          document,
          routingFallbackProvider: null,
          createBootstrap: () => bootstrap,
          createLifecycle: () => lifecycleStub(),
          createRequestPort: () => requestPortStub(),
          createEventBridge: eventBridge,
          createGuidanceUi: () => guidance,
          createSpeech: () => speechStub(),
          createContextualSuggestions,
          installAssistant,
          installAssistantFeedback,
        });
        try {
          view.dispatchEvent(new Event("navigationStarted"));
          expect(guidance.start).toHaveBeenCalledOnce();
          for (const factory of [
            installAssistant,
            installAssistantFeedback,
            createContextualSuggestions,
          ])
            expect(factory).toHaveBeenCalledTimes(Number(enabled));
          expect(suggestions.start).toHaveBeenCalledTimes(Number(enabled));
          expect(installed.assistant === null).toBe(!enabled);
          expect(installed.assistantFeedback === null).toBe(!enabled);
          expect(bootstrap.start).not.toHaveBeenCalled();
        } finally {
          installed.destroy();
        }
        installed.destroy();
        expect(installLanguageSettings).toHaveBeenCalledTimes(
          Number(languageOnly),
        );
        if (languageOnly)
          expect(installLanguageSettings).toHaveBeenCalledWith({
            document,
            voice: null,
            languageOnly: true,
          });
        expect(settings.destroy).toHaveBeenCalledTimes(Number(languageOnly));
        expect(provider).not.toHaveBeenCalled();
      } finally {
        provider.mockRestore();
      }
    },
  );

  it("publishes runtime callbacks and updates guidance with the same snapshot", () => {
    const bridge = eventBridge();
    const guidanceUi = guidanceUiStub();
    const bootstrap = bootstrapStub(true);
    const createBootstrap = vi.fn<
      (options: NavigationSessionBootstrapOptions) => NavigationSessionBootstrap
    >(() => bootstrap);
    const lifecycle = lifecycleStub({ isActive: vi.fn(() => true) });
    const requestPort = requestPortStub();

    installBrowserNavigationRuntime({
      map: { setCenter: vi.fn(), remove: vi.fn() },
      sdk: {
        accessToken: "token",
        Map: vi.fn(),
        Marker: vi.fn(),
      },
      document: {} as Document,
      createBootstrap,
      createLifecycle: vi.fn(() => lifecycle),
      createRequestPort: vi.fn(() => requestPort),
      createEventBridge: vi.fn(() => bridge),
      createGuidanceUi: vi.fn(() => guidanceUi),
      installAssistant: vi.fn(() => assistantStub()),
    });

    const options = createBootstrap.mock.calls[0]?.[0];
    const context = {
      sessionId: 9,
      destination: { longitude: -38.916, latitude: -13.375 },
    };
    options?.onLocation?.(
      {
        latitude: -13.376,
        longitude: -38.917,
        accuracy: 7,
        heading: null,
        speed: 1.2,
        timestamp: 100,
      },
      context,
    );
    const snapshot = runtimeSnapshot();
    options?.onSnapshot?.(snapshot, context);

    expect(guidanceUi.update).toHaveBeenCalledWith(snapshot);
    expect(bridge.location).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 9, speed: 1.2 }),
    );
    expect(bridge.runtime).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 9, routeIdentity: "route-a" }),
    );
    expect(bridge.status).toHaveBeenLastCalledWith(
      expect.objectContaining({
        navigationSessionId: 9,
        hasInstructions: true,
        totalSteps: 4,
        currentStepIndex: 1,
        routeProgress: 0.2,
      }),
    );
  });

  it("cancels navigation speech when navigation ends", () => {
    const view = new EventTarget();
    const document = { defaultView: view } as unknown as Document;
    const stopSpeech = vi.fn<() => void>();
    const speech = speechStub(stopSpeech);

    installBrowserNavigationRuntime({
      map: { setCenter: vi.fn(), remove: vi.fn() },
      sdk: {
        accessToken: "token",
        Map: vi.fn(),
        Marker: vi.fn(),
      },
      document,
      createBootstrap: vi.fn(() => bootstrapStub()),
      createLifecycle: vi.fn(() => lifecycleStub()),
      createRequestPort: vi.fn(() => requestPortStub()),
      createEventBridge: vi.fn(() => eventBridge()),
      createGuidanceUi: vi.fn(() => guidanceUiStub()),
      createSpeech: vi.fn(() => speech),
      createContextualSuggestions: vi.fn(() => contextualSuggestionsStub()),
      installAssistant: vi.fn(() => assistantStub()),
      installAssistantFeedback: vi.fn(() => ({ destroy: vi.fn() })),
    });

    view.dispatchEvent(new Event("navigationEnded"));

    expect(stopSpeech).toHaveBeenCalledTimes(1);
  });

  it("destroys assistant, request port, lifecycle and guidance UI exactly once", () => {
    const calls: string[] = [];
    const assistantDestroy = vi.fn(() => calls.push("assistant"));
    const lifecycleDestroy = vi.fn(() => calls.push("lifecycle"));
    const requestPortDestroy = vi.fn(() => calls.push("request-port"));
    const guidanceDestroy = vi.fn(() => calls.push("guidance-ui"));
    const bootstrap = bootstrapStub();
    const lifecycle = lifecycleStub({ destroy: lifecycleDestroy });
    const requestPort = requestPortStub(requestPortDestroy);
    const guidanceUi = guidanceUiStub();
    guidanceUi.destroy = guidanceDestroy;

    const installed = installBrowserNavigationRuntime({
      map: { setCenter: vi.fn(), remove: vi.fn() },
      sdk: {
        accessToken: "token",
        Map: vi.fn(),
        Marker: vi.fn(),
      },
      document: {} as Document,
      createBootstrap: vi.fn(() => bootstrap),
      createLifecycle: vi.fn(() => lifecycle),
      createRequestPort: vi.fn(() => requestPort),
      createEventBridge: vi.fn(() => eventBridge()),
      createGuidanceUi: vi.fn(() => guidanceUi),
      currentDestination: () => morro,
      installAssistant: vi.fn(() => assistantStub(assistantDestroy)),
    });

    installed.destroy();
    installed.destroy();

    expect(assistantDestroy).toHaveBeenCalledTimes(1);
    expect(requestPortDestroy).toHaveBeenCalledTimes(1);
    expect(lifecycleDestroy).toHaveBeenCalledTimes(1);
    expect(guidanceDestroy).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      "assistant",
      "request-port",
      "lifecycle",
      "guidance-ui",
    ]);
  });
});

it.each([
  ["morro-de-sao-paulo", "/"],
  ["itacare", "/d/itacare/"],
  ["ilheus", "/d/ilheus"],
] as const)(
  "binds walking routes to %s without paid fallback",
  async (id, pathname) => {
    const page: DOMStringMap = {
      destinationId: id,
      destinationSource: "destination-owner",
    };
    const confirm = vi.fn<(message: string) => boolean>(() => false);
    const document = {
      documentElement: { dataset: page },
      defaultView: Object.assign(new EventTarget(), {
        location: { pathname },
        confirm,
      }),
    } as unknown as Document;
    const destination = {
      ...morro,
      id,
      modules: { map: true, navigation: true },
      routingRevision: 8,
    };
    let active: typeof destination | null = destination;
    const gps = vi.fn((success: PositionCallback) =>
      success({
        coords: {
          longitude: -38.99,
          latitude: -14.28,
          accuracy: 10,
          heading: null,
          speed: null,
        },
        timestamp: Date.now(),
      } as GeolocationPosition),
    );
    const start = vi.fn();
    const createBootstrap = vi.fn(
      (options: NavigationSessionBootstrapOptions) =>
        createNavigationSessionBootstrap({
          ...options,
          geolocationDriver: {
            getCurrentPosition: gps,
            watchPosition: vi.fn(),
            clearWatch: vi.fn(),
          },
          createWiring: () => ({
            composition: {} as ReturnType<
              NonNullable<NavigationSessionBootstrapOptions["createWiring"]>
            >["composition"],
            start,
            stop: vi.fn(),
          }),
        }),
    );
    const fallback = vi.fn();
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json({ error: "ROUTING_UNAVAILABLE" }, { status: 404 }),
      );
    const install = () =>
      installBrowserNavigationRuntime({
        document,
        currentDestination: () => active,
        map: { setCenter: vi.fn(), remove: vi.fn() },
        sdk: { accessToken: "", Map: vi.fn(), Marker: vi.fn() },
        createBootstrap,
        createLifecycle: () => lifecycleStub(),
        createRequestPort: () => requestPortStub(),
        createEventBridge: eventBridge,
        createGuidanceUi: () => guidanceUiStub(),
        createSpeech: () => speechStub(),
        routingFallbackProvider: { request: fallback },
      });
    const runtime = install();
    try {
      expect(page.directionsOwner).toBe(id);
      const params = {
        start: [-38.99, -14.28],
        end: [-38.989, -14.28],
        fallbackProvider: { request: fallback },
      };
      const request = createBootstrap.mock.calls[0]![0].requestRouteImpl!;
      const { bootstrap } = runtime;
      const point = { longitude: -38.989, latitude: -14.28 };
      clearRecentBrowserLocation();
      await expect(bootstrap.start(point)).rejects.toThrow("WALKING_DECLINED");
      expect(confirm).toHaveBeenCalledWith(
        expect.stringMatching(/GPS.*destino.*HeiGIT.*recalcular/u),
      );
      expect(gps).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
      await expect(request(params)).rejects.toBeDefined();
      expect(fetcher).not.toHaveBeenCalled();
      confirm.mockReturnValueOnce(true);
      await expect(bootstrap.start(point)).rejects.toMatchObject({
        status: 404,
      });
      expect(confirm.mock.invocationCallOrder[1]).toBeLessThan(
        gps.mock.invocationCallOrder[0]!,
      );
      expect(gps).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledWith(
        (pathname === "/" ? "" : "/d/" + id) + "/api/routing/directions",
        expect.objectContaining({
          method: "POST",
          mode: "same-origin",
          redirect: "error",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-Destination-Id": id,
            "X-Routing-Revision": "8",
            "X-Routing-Consent": "walking-gps-v1",
          },
        }),
      );
      try {
        // A previous GPS fix and a previous approval grant no new route.
        await expect(bootstrap.start(point)).rejects.toThrow(
          "WALKING_DECLINED",
        );
        expect(fetcher).toHaveBeenCalledOnce();
        expect(gps).toHaveBeenCalledOnce();
        confirm.mockReturnValueOnce(true);
        fetcher.mockResolvedValueOnce(
          Response.json({
            type: "FeatureCollection",
            features: [
              {
                geometry: {
                  type: "LineString",
                  coordinates: [params.start, params.end],
                },
              },
            ],
          }),
        );
        await bootstrap.start({ longitude: -38.989, latitude: -14.28 });
        expect(start).toHaveBeenCalledOnce();
        expect(gps).toHaveBeenCalledOnce();
        expect(fetcher.mock.calls[1]?.[1]?.body).toBe(
          JSON.stringify({
            coordinates: [params.start, params.end],
            profile: "foot-walking",
            language: "pt",
            instructions: true,
          }),
        );
      } finally {
        bootstrap.stop();
        clearRecentBrowserLocation();
      }
      await expect(request(params)).rejects.toBeDefined();
      confirm.mockImplementationOnce(() => {
        active = { ...destination, routingRevision: 9 };
        return true;
      });
      await expect(bootstrap.start(point)).rejects.toBeDefined();
      expect(gps).toHaveBeenCalledOnce();
      await expect(request(params)).rejects.toBeDefined();
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fallback).not.toHaveBeenCalled();
      runtime.destroy();
      expect(page.directionsOwner).toBeUndefined();
      active = { ...destination, routingRevision: 0 };
      const disabled = install();
      confirm.mockClear();
      try {
        expect(page.directionsOwner).toBeUndefined();
        await expect(
          createBootstrap.mock.calls[1]![0].resolveStartCoordinate!(
            new AbortController().signal,
          ),
        ).rejects.toThrow("ROUTING_UNAVAILABLE");
        await expect(disabled.bootstrap.start(point)).rejects.toThrow(
          "ROUTING_UNAVAILABLE",
        );
        expect(confirm).not.toHaveBeenCalled();
        expect(gps).toHaveBeenCalledOnce();
        expect(fallback).not.toHaveBeenCalled();
        expect(fetcher).toHaveBeenCalledTimes(2);
      } finally {
        disabled.destroy();
      }
    } finally {
      runtime.destroy();
      clearRecentBrowserLocation();
      fetcher.mockRestore();
    }
  },
);

it.each(["manual", "canonical", "retry"])(
  "binds delayed walking feedback to its own card and request (%s)",
  async (kind) => {
    const status = () => ({
      id: "home-walking-status",
      textContent: "",
      setAttribute: vi.fn(),
    });
    const line = status();
    const card = {
      dataset: { messageType: "place-detail" },
      firstElementChild: {},
      querySelector: () => line,
    };
    let manual = kind === "canonical" ? null : status();
    const document = Object.assign(new EventTarget(), {
      getElementById: (id: string) =>
        id === "home-walking-status" ? manual : card,
    }) as unknown as Document;
    const pending: Array<(reason: Error) => void> = [];
    const lifecycle = lifecycleStub({
      start: () => new Promise((_, reject) => pending.push(reject)),
    });
    const runtime = installBrowserNavigationRuntime({
      document,
      map: { setCenter: vi.fn(), remove: vi.fn() },
      sdk: { accessToken: "", Map: vi.fn(), Marker: vi.fn() },
      createBootstrap: () => bootstrapStub(),
      createLifecycle: () => lifecycle,
      createEventBridge: eventBridge,
      createGuidanceUi: () => guidanceUiStub(),
      createSpeech: () => speechStub(),
    });
    const request = () =>
      document.dispatchEvent(
        new CustomEvent("morro:navigation-requested", {
          detail: { destination: { latitude: -14.28, longitude: -38.99 } },
        }),
      );
    try {
      request();
      if (kind === "manual") manual = status();
      if (kind === "canonical") card.firstElementChild = {};
      if (kind === "retry") request();
      const current = manual ?? line;
      pending[0]!(new Error("PERMISSION_DENIED"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(current.textContent).toBe("");
      expect(current.setAttribute).not.toHaveBeenCalled();
      if (kind !== "retry") request();
      pending[1]!(new Error("ROUTING_UNAVAILABLE"));
      await vi.waitFor(() =>
        expect(current.textContent).toBe("Rotas indisponíveis neste destino."),
      );
    } finally {
      runtime.destroy();
    }
  },
);
