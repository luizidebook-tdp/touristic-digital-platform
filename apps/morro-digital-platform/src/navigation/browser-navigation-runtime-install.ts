import {
  type MapboxGlMapLike,
  type MapboxGlModuleLike,
} from "@touristic/geospatial";
import {
  createSameOriginRoutingProvider,
  requestRoute,
  getRecalculationThresholdMeters,
  type NavigationPhase,
  type NavigationRuntimeSnapshot,
  type RoutingProvider,
} from "@touristic/navigation";

import { walkingDetail } from "../assistant/assistant-contextual-state.js";
import { installAssistantVoiceSettings } from "../assistant/assistant-voice-settings.js";
import {
  installBrowserAssistantRuntime,
  type BrowserAssistantRuntime,
} from "../assistant/browser-assistant-runtime.js";
import {
  installAssistantNavigationFeedback,
  type AssistantNavigationFeedback,
} from "../assistant/assistant-navigation-feedback.js";
import { getMorroDigitalApplication } from "../main.js";
import {
  isValidDestination,
  type ResolvedPublicDestination,
} from "../runtime/public-destination.js";
import type { BrowserLocation } from "./browser-geolocation.js";
import { NAVIGATION_GUIDANCE_MAX_ACCURACY_METERS } from "./navigation-composition.js";
import {
  createNavigationContextualSuggestions,
  type NavigationContextualSuggestions,
} from "./navigation-contextual-suggestions.js";
import {
  createNavigationDomEventBridge,
  type NavigationDomEventBridge,
} from "./navigation-dom-events.js";
import {
  createNavigationDomLifecycle,
  type NavigationDomLifecycle,
  type NavigationDomLifecycleOptions,
} from "./navigation-dom-lifecycle.js";
import {
  NAVIGATION_RECENTER_REQUEST_EVENT,
  createNavigationGuidanceUi,
  type NavigationGuidanceUi,
} from "./navigation-guidance-ui.js";
import {
  createNavigationRequestPort,
  type NavigationRequestPort,
  type NavigationRequestPortOptions,
} from "./navigation-request-port.js";
import {
  createNavigationSessionBootstrap,
  type NavigationSessionBootstrap,
  type NavigationSessionEventContext,
} from "./navigation-session-bootstrap.js";
import {
  createNavigationSpeech,
  navigationSpeechMessage,
  type NavigationSpeech,
} from "./navigation-speech.js";

export interface BrowserNavigationRuntimeInstallOptions {
  readonly currentAssistantDestination?: () => ResolvedPublicDestination | null;
  readonly currentDestination?: NavigationDomLifecycleOptions["currentDestination"];
  readonly map: MapboxGlMapLike;
  readonly sdk: MapboxGlModuleLike;
  readonly document: Document;
  readonly routingFallbackProvider?: RoutingProvider | null;
  readonly createBootstrap?: typeof createNavigationSessionBootstrap;
  readonly createLifecycle?: typeof createNavigationDomLifecycle;
  readonly createRequestPort?: typeof createNavigationRequestPort;
  readonly createEventBridge?: typeof createNavigationDomEventBridge;
  readonly createGuidanceUi?: typeof createNavigationGuidanceUi;
  readonly createSpeech?: typeof createNavigationSpeech;
  readonly createContextualSuggestions?: typeof createNavigationContextualSuggestions;
  readonly installLanguageSettings?: typeof installAssistantVoiceSettings;
  readonly installAssistant?: typeof installBrowserAssistantRuntime;
  readonly installAssistantFeedback?: typeof installAssistantNavigationFeedback;
}

export interface BrowserNavigationRuntimeInstall {
  readonly bootstrap: NavigationSessionBootstrap;
  readonly lifecycle: NavigationDomLifecycle;
  readonly requestPort: NavigationRequestPort;
  readonly eventBridge: NavigationDomEventBridge;
  readonly guidanceUi: NavigationGuidanceUi;
  readonly speech: NavigationSpeech;
  readonly assistant: BrowserAssistantRuntime | null;
  readonly assistantFeedback: AssistantNavigationFeedback | null;
  destroy(): void;
}

function destinationLabel(context: NavigationSessionEventContext): string {
  return `${context.destination.latitude.toFixed(6)},${context.destination.longitude.toFixed(6)}`;
}

// The same scoped provider handles initial and recalculated walking routes.
// A map display key never grants permission for a paid fallback.
function walkingContext(options: BrowserNavigationRuntimeInstallOptions) {
  const current = options.currentDestination?.();
  const page = options.document.documentElement?.dataset;
  const path = options.document.defaultView?.location?.pathname;
  if (
    !isValidDestination(current) ||
    !current.modules.map ||
    !current.modules.navigation ||
    !("routingRevision" in current) ||
    typeof current.routingRevision !== "number" ||
    !Number.isSafeInteger(current.routingRevision) ||
    current.routingRevision <= 0 ||
    page?.destinationSource !== "destination-owner" ||
    page.destinationId !== current.id ||
    page.destinationState === "unavailable" ||
    !(
      path === "/" ||
      path === "/d/" + current.id ||
      path === "/d/" + current.id + "/"
    )
  )
    return null;
  const id = current.id;
  const revision = String(current.routingRevision);
  const endpoint = (path === "/" ? "" : "/d/" + id) + "/api/routing/directions";
  const active = () =>
    page.directionsOwner === id &&
    options.currentDestination?.() === current &&
    page.destinationSource === "destination-owner" &&
    page.destinationId === id &&
    page.destinationState !== "unavailable" &&
    options.document.defaultView?.location?.pathname === path;
  const primaryProvider = createSameOriginRoutingProvider({
    endpoint,
    fetchImpl: (url, init) => {
      if (!active())
        throw new DOMException("Destination changed", "AbortError");
      return fetch(url, {
        ...init,
        mode: "same-origin",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: {
          ...init.headers,
          "X-Destination-Id": id,
          "X-Routing-Revision": revision,
          "X-Routing-Consent": "walking-gps-v1",
        },
      });
    },
  });
  return { id, primaryProvider, active };
}

function navigationFailureMessage(error: unknown): {
  readonly message: string;
  readonly tone: "warning" | "danger";
} {
  const code = error instanceof Error ? error.message : String(error);
  if (code === "ROUTING_UNAVAILABLE")
    return { message: "Rotas indisponíveis neste destino.", tone: "warning" };
  if (code.includes("PERMISSION_DENIED")) {
    return {
      message: "GPS indisponível. Permita o acesso à localização.",
      tone: "danger",
    };
  }
  if (code.includes("INACCURATE_START_LOCATION")) {
    return {
      message: "Sinal de GPS impreciso. Vá para uma área aberta.",
      tone: "warning",
    };
  }
  if (
    code.includes("LOCATION_UNAVAILABLE") ||
    code.includes("TIMEOUT") ||
    code.includes("ROUT") ||
    code.includes("fetch") ||
    code.includes("network")
  ) {
    return {
      message: "Rota indisponível. Verifique sua conexão e tente novamente.",
      tone: "danger",
    };
  }
  return {
    message: "Navegação indisponível no momento.",
    tone: "danger",
  };
}

// Bind feedback to the initiating render. The assistant can reuse the same
// container for another place, replacing its children in the process.
function createWalkingRequestPort({
  document,
  lifecycle,
  onError,
}: NavigationRequestPortOptions): NavigationRequestPort {
  let generation = 0;
  return createNavigationRequestPort({
    document,
    lifecycle: {
      ...lifecycle,
      async start(destination, options) {
        const attempt = ++generation;
        const detail = walkingDetail(document);
        const content = detail?.firstElementChild;
        const current = () =>
          attempt === generation &&
          detail === walkingDetail(document) &&
          content === detail?.firstElementChild;
        try {
          return await lifecycle.start(destination, options, () => {
            if (detail && !current())
              throw new DOMException("Place changed", "AbortError");
          });
        } catch (error) {
          if (current()) onError?.(error);
          throw error;
        }
      },
    },
  });
}

export function installBrowserNavigationRuntime(
  options: BrowserNavigationRuntimeInstallOptions,
): BrowserNavigationRuntimeInstall {
  const createBootstrap =
    options.createBootstrap ?? createNavigationSessionBootstrap;
  const createLifecycle =
    options.createLifecycle ?? createNavigationDomLifecycle;
  const createRequestPort =
    options.createRequestPort ?? createWalkingRequestPort;
  const createEventBridge =
    options.createEventBridge ?? createNavigationDomEventBridge;
  const createGuidanceUi =
    options.createGuidanceUi ?? createNavigationGuidanceUi;
  const createSpeech = options.createSpeech ?? createNavigationSpeech;
  const createContextualSuggestions =
    options.createContextualSuggestions ??
    createNavigationContextualSuggestions;
  const installAssistant =
    options.installAssistant ?? installBrowserAssistantRuntime;
  const installAssistantFeedback =
    options.installAssistantFeedback ?? installAssistantNavigationFeedback;
  const eventBridge = createEventBridge(options.document);
  const guidanceUi = createGuidanceUi(options.document);
  const speech = createSpeech(options.document);
  const current = options.currentDestination?.();
  const assistantEnabled =
    isValidDestination(current) && current.modules.assistant === true;
  const contextualSuggestions: NavigationContextualSuggestions | null =
    assistantEnabled && options.document.defaultView
      ? createContextualSuggestions({
          document: options.document,
          speech,
        })
      : null;
  const eventTarget = options.document.defaultView;
  const walking = walkingContext(options);
  const page = options.document.documentElement?.dataset;
  if (page && walking) page.directionsOwner = walking.id;

  let hasActiveRoute = false;
  let arrivedSessionId: number | null = null;
  let approachingSessionId: number | null = null;
  let lastSpokenStepKey: string | null = null;
  const onNavigationStarted = (): void => {
    hasActiveRoute = true;
    arrivedSessionId = null;
    approachingSessionId = null;
    lastSpokenStepKey = null;
    contextualSuggestions?.start();
    guidanceUi.start();
  };
  const onNavigationEnded = (): void => {
    hasActiveRoute = false;
    arrivedSessionId = null;
    approachingSessionId = null;
    lastSpokenStepKey = null;
    speech.stop();
    contextualSuggestions?.stop();
    guidanceUi.stop();
  };
  eventTarget?.addEventListener("navigationStarted", onNavigationStarted);
  eventTarget?.addEventListener("navigationEnded", onNavigationEnded);

  let lifecycle: NavigationDomLifecycle | null = null;
  let latestLocation: BrowserLocation | null = null;
  let latestSnapshot: NavigationRuntimeSnapshot | null = null;
  let recalculations = 0;

  const onRecenterRequested = (): void => {
    if (bootstrap.recenter?.()) {
      guidanceUi.status?.("Posição recentralizada.", "info");
    }
  };

  function publishStatus(
    context: NavigationSessionEventContext,
    requestedPhase: NavigationPhase = "active",
  ): void {
    const snapshot = latestSnapshot;
    const phase =
      arrivedSessionId === context.sessionId ? "arrived" : requestedPhase;
    eventBridge.status({
      phase,
      hasRoute: hasActiveRoute || snapshot !== null,
      hasInstructions: (snapshot?.guidance.totalSteps ?? 0) > 0,
      hasUserLocation: latestLocation !== null,
      isActive: true,
      isPaused: false,
      currentStepIndex: snapshot?.guidance.stepIndex ?? 0,
      totalSteps: snapshot?.guidance.totalSteps ?? 0,
      routeDistance: snapshot?.totalDistance ?? 0,
      routeDuration: snapshot?.totalDuration ?? 0,
      routeProgress: snapshot?.progress ?? 0,
      navigationSessionId: context.sessionId,
      recalculations,
      destination: destinationLabel(context),
      timestamp: Date.now(),
    });
  }

  let destroyed = false;
  const engine: NavigationSessionBootstrap = createBootstrap({
    map: options.map,
    sdk: options.sdk,
    language: speech.language(),
    routingFallbackProvider: options.routingFallbackProvider ?? null,
    ...(walking
      ? {
          requestRouteImpl: async (
            input: Parameters<typeof requestRoute>[0],
          ) => {
            const session = engine.getActiveSessionId();
            if (session === null || !walking.active())
              throw new DOMException("No active walking session", "AbortError");
            const result = await requestRoute({
              ...input,
              primaryProvider: walking.primaryProvider,
              allowFallback: false,
            });
            if (engine.getActiveSessionId() !== session || !walking.active())
              throw new DOMException("Destination changed", "AbortError");
            return result;
          },
        }
      : {
          resolveStartCoordinate: () =>
            Promise.reject(new Error("ROUTING_UNAVAILABLE")),
        }),
    onLocation: (location, context) => {
      hasActiveRoute = true;
      latestLocation = location;
      const accuracy = Number(location.accuracy);
      if (
        Number.isFinite(accuracy) &&
        accuracy > NAVIGATION_GUIDANCE_MAX_ACCURACY_METERS
      ) {
        guidanceUi.status?.(
          "Sinal de GPS impreciso. Aguardando uma posição melhor.",
          "warning",
        );
      } else {
        guidanceUi.status?.(null);
      }
      contextualSuggestions?.observe(location);
      eventBridge.location({
        latitude: location.latitude,
        longitude: location.longitude,
        accuracy: Number.isFinite(location.accuracy) ? location.accuracy : null,
        speed: Number.isFinite(Number(location.speed))
          ? Number(location.speed)
          : null,
        timestamp: location.timestamp,
        sessionId: context.sessionId,
      });
      publishStatus(context);
    },
    onSnapshot: (snapshot, context) => {
      hasActiveRoute = true;
      latestSnapshot = snapshot;
      if (arrivedSessionId !== context.sessionId) {
        guidanceUi.update(snapshot);
        if (approachingSessionId === context.sessionId) {
          guidanceUi.approaching?.(
            navigationSpeechMessage(speech.language(), "approaching"),
          );
        }
      }

      const stepKey = `${context.sessionId}:${snapshot.guidance.stepIndex}:${snapshot.guidance.instruction}`;
      if (
        arrivedSessionId !== context.sessionId &&
        stepKey !== lastSpokenStepKey
      ) {
        lastSpokenStepKey = stepKey;
        speech.speak(snapshot.guidance.instruction);
      }

      const offRouteThreshold = getRecalculationThresholdMeters(
        latestLocation?.accuracy,
      );
      if (snapshot.offRouteDistance > offRouteThreshold) {
        guidanceUi.status?.("Fora da rota. Recalculando caminho…", "warning");
      } else if (
        !latestLocation ||
        !Number.isFinite(Number(latestLocation.accuracy)) ||
        Number(latestLocation.accuracy) <=
          NAVIGATION_GUIDANCE_MAX_ACCURACY_METERS
      ) {
        guidanceUi.status?.(null);
      }

      eventBridge.runtime({
        sessionId: context.sessionId,
        routeIdentity: snapshot.routeIdentity,
        offRouteDistance: snapshot.offRouteDistance,
        remainingDistance: snapshot.remainingDistance,
        remainingDuration: snapshot.remainingDuration,
        progress: snapshot.progress,
        progressPercent: snapshot.progressPercent,
        bearing: snapshot.bearing,
        distanceToNextManeuver: snapshot.distanceToNextManeuver,
        timestamp: Date.now(),
      });
      publishStatus(context);
    },
    onApproaching: (context) => {
      approachingSessionId = context.sessionId;
      const message = navigationSpeechMessage(speech.language(), "approaching");
      guidanceUi.approaching?.(message);
      speech.speak(message);
      publishStatus(context);
    },
    onArrival: (context) => {
      arrivedSessionId = context.sessionId;
      const message = navigationSpeechMessage(speech.language(), "arrived");
      guidanceUi.arrived?.(message);
      speech.speak(message);
      publishStatus(context, "arrived");
    },
    onRecalculation: () => {
      recalculations += 1;
      guidanceUi.status?.("Rota atualizada.", "info");
      speech.speak(navigationSpeechMessage(speech.language(), "recalculating"));
    },
    onAutoEnd: () => lifecycle?.stop("arrived"),
  });
  // This is the only entry to the GPS bootstrap, including a cached fix.
  // Consent covers recalculations until this session stops. Never persist it.
  const bootstrap: NavigationSessionBootstrap = walking
    ? {
        ...engine,
        async start(...args: Parameters<NavigationSessionBootstrap["start"]>) {
          if (destroyed || !walking.active())
            throw new Error("ROUTING_UNAVAILABLE");
          const notice = {
            pt: "Permitir o uso do GPS e o envio da sua localização precisa e do destino pelo nosso servidor à HeiGIT (openrouteservice) para calcular e recalcular esta rota a pé até encerrar a navegação?",
            en: "Allow GPS and let our server send your precise location and destination to HeiGIT (openrouteservice) to calculate and recalculate this walking route until navigation ends?",
            es: "¿Permites usar el GPS y enviar tu ubicación precisa y el destino a través de nuestro servidor a HeiGIT (openrouteservice) para calcular y recalcular esta ruta a pie hasta finalizar la navegación?",
            he: "האם לאפשר שימוש ב-GPS ושליחת המיקום המדויק והיעד שלך דרך השרת שלנו אל HeiGIT (openrouteservice) לצורך חישוב ועדכון מסלול ההליכה הזה עד סיום הניווט?",
          }[speech.language()];
          if (!notice || eventTarget?.confirm?.(notice) !== true)
            throw new Error("WALKING_DECLINED");
          if (destroyed || !walking.active())
            throw new Error("ROUTING_UNAVAILABLE");
          args[2]?.();
          return engine.start(...args);
        },
      }
    : engine;
  lifecycle = createLifecycle({
    currentDestination: options.currentDestination ?? (() => null),
    document: options.document,
    bootstrap,
    eventBridge,
  });
  const activeLifecycle = lifecycle;
  const requestPort = createRequestPort({
    document: options.document,
    lifecycle: activeLifecycle,
    onError(error) {
      if (
        destroyed ||
        (error instanceof DOMException && error.name === "AbortError")
      )
        return;
      const detail = walkingDetail(options.document);
      const declined =
        error instanceof Error && error.message === "WALKING_DECLINED";
      if (detail) {
        let status =
          detail.id === "home-walking-status"
            ? detail
            : detail.querySelector<HTMLElement>("[data-walking-notice]");
        if (declined) {
          if (status) status.textContent = "";
          return;
        }
        // Use the card's existing contextual line, including when it
        // already announced unavailable walking directions on selection.
        status ??= detail.querySelector<HTMLElement>(
          ":scope > .md-assistant-contextual-copy",
        );
        if (!status) {
          status = options.document.createElement("p");
          status.dataset.walkingNotice = "";
          detail.prepend(status);
        }
        status.setAttribute("role", "status");
        const turn = status.dataset?.walkingUnavailableTurn;
        status.textContent =
          turn &&
          turn === detail.dataset.conversationTurnId &&
          error instanceof Error &&
          (error.message === "ROUTING_UNAVAILABLE" ||
            error.message === "NAVIGATION_UNAVAILABLE") &&
          detail.dataset.contextualVoiceCopy
            ? detail.dataset.contextualVoiceCopy
            : navigationFailureMessage(error).message;
        return;
      }
      if (declined) return;
      const failure = navigationFailureMessage(error);
      guidanceUi.status?.(failure.message, failure.tone);
    },
  });
  if (typeof options.document.addEventListener === "function") {
    options.document.addEventListener(
      NAVIGATION_RECENTER_REQUEST_EVENT,
      onRecenterRequested,
    );
  }
  const explore =
    assistantEnabled &&
    getMorroDigitalApplication(options.document)?.exploreLocations;
  const assistant = assistantEnabled
    ? installAssistant({
        currentDestination: () => {
          const resolved = options.currentAssistantDestination?.();
          return resolved &&
            resolved.destination === current &&
            options.currentDestination?.() === current
            ? resolved
            : null;
        },
        document: options.document,
        navigation: activeLifecycle,
        ...(explore ? { explore } : {}),
      })
    : null;
  const languageSettings =
    isValidDestination(current) &&
    current.modules.map === true &&
    current.modules.assistant === false
      ? (options.installLanguageSettings ?? installAssistantVoiceSettings)({
          document: options.document,
          voice: null,
          languageOnly: true,
        })
      : null;
  const assistantFeedback = assistantEnabled
    ? installAssistantFeedback(options.document)
    : null;
  return Object.freeze({
    bootstrap,
    lifecycle: activeLifecycle,
    requestPort,
    eventBridge,
    guidanceUi,
    speech,
    assistant,
    assistantFeedback,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (page && walking && page.directionsOwner === walking.id)
        delete page.directionsOwner;
      eventTarget?.removeEventListener(
        "navigationStarted",
        onNavigationStarted,
      );
      eventTarget?.removeEventListener("navigationEnded", onNavigationEnded);
      if (typeof options.document.removeEventListener === "function") {
        options.document.removeEventListener(
          NAVIGATION_RECENTER_REQUEST_EVENT,
          onRecenterRequested,
        );
      }
      contextualSuggestions?.destroy();
      assistantFeedback?.destroy();
      assistant?.destroy();
      languageSettings?.destroy();
      requestPort.destroy();
      activeLifecycle.destroy();
      guidanceUi.destroy();
      speech.destroy();
      lifecycle = null;
      hasActiveRoute = false;
      arrivedSessionId = null;
      approachingSessionId = null;
      lastSpokenStepKey = null;
      latestLocation = null;
      latestSnapshot = null;
      recalculations = 0;
    },
  });
}
