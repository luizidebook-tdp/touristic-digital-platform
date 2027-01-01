import { ensureFeatureStyles } from "../map/feature-styles.js";
import {
  type AssistantContextManagerOptions,
  analyzeAssistantIntent,
  normalizeAssistantText,
  sameAssistantProfilePlace,
  createAssistantContextManager,
  createAssistantDialogController,
  createAssistantUserProfileManager,
  getAssistantMainMenu,
  normalizeAssistantVoiceLanguage,
  type AssistantDialogIntentHandler,
  type AssistantDialogResponse,
  type AssistantInterestCategory,
  type AssistantNavigationRuntimePhase,
} from "@touristic/assistant";

import type {
  ExploreLocationsCommand,
  ExploreLocationsControl,
  ExploreLocationsStateSnapshot,
} from "../map/explore-locations-control.js";
import type { NavigationSessionBootstrap } from "../navigation/navigation-session-bootstrap.js";
import { fetchMorroWeather } from "../weather/weather-widget.js";
import { createAssistantLlmHandler } from "./assistant-llm-adapter.js";
import { createAssistantV1IntelligenceHandlers } from "./assistant-v1-intelligence-adapter.js";
import { resolveAssistantV1PlaceAction } from "./assistant-v1-place-action-adapter.js";
import {
  executeAssistantV1ResidualCommand,
  invalidateAssistantV1MapCameraRestore,
  resolveAssistantV1ResidualCommand,
  type AssistantV1MapCommandMap,
} from "./assistant-v1-residual-command-adapter.js";
import {
  activeMorroDestination,
  unavailableLocalInformation,
  createAssistantBrowserDomainHandlers,
} from "./assistant-domain-adapter.js";
import { photosCopy } from "./assistant-domain-copy.js";
import {
  createPublishedAssistantLookup,
  publishedMapAnswer,
} from "./assistant-published-destination-adapter.js";
import { createAssistantMessageDom } from "./assistant-message-dom.js";
import {
  installAssistantContextualMessaging,
  normalizeAssistantContextualLanguage,
  resolveAssistantContextualCategoryLabel,
  resolveAssistantContextualCopy,
  resolveExploreContextualState,
  resolveExploreLocationCount,
} from "./assistant-contextual-state.js";
import { getAssistantConversationOrchestrator } from "./assistant-conversation-orchestrator.js";
import { composeConversationResponse } from "./assistant-conversation-response-composer.js";
import { composeConversationVoice } from "./assistant-conversation-voice-composer.js";
import { evaluateConversationPolicy } from "./assistant-conversation-policy.js";
import {
  clearAssistantDomOptions,
  readAssistantResponseOptions,
  renderAssistantDomOptions,
  type AssistantDomOption,
} from "./assistant-dom-view.js";
import {
  executeAssistantRuntimeAction,
  readAssistantExploreState,
  resolveAssistantMenuCommand,
  resolveAssistantRuntimeAction,
  routeAssistantMenuCommand,
  type AssistantExploreStateSnapshot,
} from "./assistant-menu-command-router.js";
import { createAssistantNavigationAppHandlers } from "./assistant-navigation-adapter.js";
import { createMorroAssistantV1DestinationResolver } from "./assistant-v1-place-resolver.js";
import { createAssistantBrowserVoice } from "./assistant-voice-adapter.js";
import {
  createAssistantBrowserVoiceInput,
  resolveAssistantSpeechRecognitionConstructor,
} from "./assistant-voice-input-adapter.js";
import { installAssistantVoiceSettings } from "./assistant-voice-settings.js";
import {
  assistantListeningUiState,
  assistantUiStateStatus,
  dispatchAssistantUiState,
} from "./assistant-ui-state.js";

interface AssistantRuntimeEnvironmentGlobal {
  readonly __MORRO_RUNTIME_ENV__?: {
    readonly VITE_MAPBOX_ACCESS_TOKEN?: string;
    readonly VITE_MAPBOX_STYLE?: string;
  };
  readonly mapboxPrimaryInstance?: AssistantV1MapCommandMap;
}

export interface BrowserAssistantRuntimeOptions {
  readonly currentDestination?: AssistantContextManagerOptions["currentDestination"];
  readonly document: Document;
  readonly navigation: Pick<NavigationSessionBootstrap, "start" | "stop">;
  readonly explore?: Pick<
    ExploreLocationsControl,
    "execute" | "getState" | "refreshSavedPlaceActions" | "canOpenTicketing"
  > &
    Partial<Pick<ExploreLocationsControl, "getDiscoveryMembers">>;
  readonly storage?: Storage;
  readonly fetch?: typeof globalThis.fetch;
  readonly mapboxAccessToken?: string;
}

export interface BrowserAssistantRuntime {
  process(input: string): Promise<AssistantDialogResponse>;
  destroy(): void;
}

interface AssistantPhotoPresentation {
  readonly place: string;
  readonly images: readonly string[];
}

interface AssistantPresentationSnapshot {
  readonly text: string;
  readonly options: readonly AssistantDomOption[];
}

type AssistantInputSource =
  "button" | "keyboard" | "voice" | "option" | "programmatic";

const CONTROLLER_OWNED_AWAITING_TYPES = new Set([
  "awaiting_place",
  "awaiting_category",
  "awaiting_destination",
]);

function toProfileInterestCategory(
  value: string | null,
): AssistantInterestCategory | null {
  switch (value) {
    case "beaches":
    case "restaurants":
    case "hotels":
    case "shops":
    case "attractions":
    case "nightlife":
    case "tours":
    case "emergencies":
      return value;
    default:
      return null;
  }
}

function supersededResponse(): AssistantDialogResponse {
  return {
    text: "",
    metadata: { domain: "runtime", state: "superseded" },
  };
}

function getMessagesArea(document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    "#assistant-messages .messages-area",
  );
}

function revealLatestAssistantContent(
  document: Document,
  target?: HTMLElement | null,
): void {
  const area = getMessagesArea(document);
  if (!area) return;

  const settle = (): void => {
    area.scrollTop = area.scrollHeight;
    target?.scrollIntoView({
      behavior: "auto",
      block: "nearest",
      inline: "nearest",
    });
  };

  settle();
  document.defaultView?.requestAnimationFrame(() => {
    settle();
    document.defaultView?.requestAnimationFrame(settle);
  });
}

function readPhotoPresentation(
  response: AssistantDialogResponse,
): AssistantPhotoPresentation | null {
  const metadata = response.metadata;
  if (!metadata || typeof metadata !== "object") return null;
  if (metadata.domain !== "photos" || metadata.state !== "resolved") {
    return null;
  }
  if (
    metadata.presentation !== "carousel" ||
    typeof metadata.place !== "string"
  ) {
    return null;
  }

  const images = Array.isArray(metadata.images)
    ? metadata.images.filter(
        (image): image is string => typeof image === "string",
      )
    : [];
  if (images.length === 0) return null;
  return { place: metadata.place, images };
}

function isPhotoResponse(response: AssistantDialogResponse): boolean {
  const metadata = response.metadata;
  return Boolean(
    metadata && typeof metadata === "object" && metadata.domain === "photos",
  );
}

function readRuntimeAction(response: AssistantDialogResponse): string | null {
  const metadata = response.metadata;
  if (!metadata || typeof metadata !== "object") return null;
  return typeof metadata.action === "string" ? metadata.action : null;
}

function readPlaceOwnedActionValues(document: Document): readonly string[] {
  const sheet = document.getElementById("place-bottom-sheet");
  if (!(sheet instanceof HTMLElement) || !sheet.dataset.placeName) return [];
  return Object.freeze(
    Array.from(
      sheet.querySelectorAll<HTMLElement>(
        ".place-bottom-sheet-action[data-value], .place-bottom-sheet-primary-action[data-value]",
      ),
      (node) => node.dataset.value?.trim() ?? "",
    ).filter(Boolean),
  );
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function readPublishedAssistantFocusQuery(input: string): string | null {
  const value = normalizeAssistantText(input);
  return (
    /^(?:mostrar no mapa|ver no mapa|localizar|onde fica|show on map|locate|where is|mostrar en el mapa|ubicar|donde esta) (.+)$/u.exec(
      value,
    )?.[1] ?? null
  );
}

function readDeterministicExploreCommands(
  response: AssistantDialogResponse,
): readonly ExploreLocationsCommand[] {
  const metadata = response.metadata;
  const rawCommands: unknown =
    metadata && typeof metadata === "object"
      ? metadata.exploreCommands
      : undefined;
  if (
    !metadata ||
    typeof metadata !== "object" ||
    metadata.deterministic !== true ||
    metadata.fromLLM === true ||
    !isUnknownArray(rawCommands)
  ) {
    return [];
  }

  const commands: ExploreLocationsCommand[] = [];
  for (const raw of rawCommands) {
    if (!raw || typeof raw !== "object" || !("type" in raw)) return [];
    const type = raw.type;
    if (
      type === "open_category" &&
      "category" in raw &&
      typeof raw.category === "string"
    ) {
      commands.push({ type, category: raw.category });
      continue;
    }
    if (
      type === "apply_option" &&
      "value" in raw &&
      typeof raw.value === "string"
    ) {
      commands.push({ type, value: raw.value });
      continue;
    }
    if (
      type === "show_all" ||
      type === "show_nearby" ||
      type === "back_from_place" ||
      type === "back_to_filters" ||
      type === "back_to_menu"
    ) {
      commands.push({ type });
      continue;
    }
    if (
      type === "select_place" &&
      "place" in raw &&
      typeof raw.place === "string"
    ) {
      commands.push({ type, place: raw.place });
      continue;
    }
    if (
      type === "show_search_results" &&
      "query" in raw &&
      typeof raw.query === "string" &&
      "results" in raw &&
      Array.isArray(raw.results)
    ) {
      const results = raw.results.flatMap((candidate) => {
        if (!candidate || typeof candidate !== "object") return [];
        const item = candidate as Record<string, unknown>;
        if (
          typeof item.name !== "string" ||
          typeof item.category !== "string" ||
          typeof item.latitude !== "number" ||
          !Number.isFinite(item.latitude) ||
          typeof item.longitude !== "number" ||
          !Number.isFinite(item.longitude) ||
          (item.source !== "canonical" &&
            item.source !== "local" &&
            item.source !== "mapbox") ||
          (item.placeId !== undefined && typeof item.placeId !== "string") ||
          (item.destinationId !== undefined &&
            typeof item.destinationId !== "string") ||
          (item.area !== undefined && typeof item.area !== "string") ||
          (item.description !== undefined &&
            typeof item.description !== "string")
        ) {
          return [];
        }
        return [
          Object.freeze({
            name: item.name,
            category: item.category,
            latitude: item.latitude,
            longitude: item.longitude,
            ...(typeof item.placeId === "string"
              ? { placeId: item.placeId }
              : {}),
            ...(typeof item.destinationId === "string"
              ? { destinationId: item.destinationId }
              : {}),
            ...(typeof item.area === "string" ? { area: item.area } : {}),
            ...(typeof item.description === "string"
              ? { description: item.description }
              : {}),
            source: item.source,
          }),
        ];
      });
      if (results.length !== raw.results.length) return [];
      const status =
        "status" in raw &&
        (raw.status === "ready" ||
          raw.status === "empty" ||
          raw.status === "error")
          ? raw.status
          : results.length === 0
            ? "empty"
            : "ready";
      const statusText =
        "statusText" in raw && typeof raw.statusText === "string"
          ? raw.statusText
          : undefined;
      commands.push({
        type,
        query: raw.query,
        status,
        ...(statusText ? { statusText } : {}),
        results: Object.freeze(results),
      });
      continue;
    }
    return [];
  }
  return Object.freeze(commands);
}

function photoCarouselCopy(
  document: Document,
  place: string,
  index: number,
  total: number,
): { region: string; track: string; slide: string } {
  const language = document.documentElement.lang.toLowerCase();
  if (language.startsWith("en")) {
    return {
      region: `Photos of ${place}`,
      track: `Scrollable photo gallery of ${place}`,
      slide: `Photo ${index} of ${total}`,
    };
  }
  if (language.startsWith("es")) {
    return {
      region: `Fotos de ${place}`,
      track: `Galería desplazable de fotos de ${place}`,
      slide: `Foto ${index} de ${total}`,
    };
  }
  if (language.startsWith("he")) {
    return {
      region: `תמונות של ${place}`,
      track: `גלריית תמונות נגללת של ${place}`,
      slide: `תמונה ${index} מתוך ${total}`,
    };
  }
  return {
    region: `Fotos de ${place}`,
    track: `Galeria rolável de fotos de ${place}`,
    slide: `Foto ${index} de ${total}`,
  };
}

function appendPhotoCarousel(
  document: Document,
  presentation: AssistantPhotoPresentation,
): void {
  const messagesArea = getMessagesArea(document);
  if (!messagesArea) return;

  const total = presentation.images.length;
  const copy = photoCarouselCopy(document, presentation.place, 1, total);
  const container = document.createElement("section");
  container.className = "assistant-photo-carousel";
  container.dataset.messageType = "photo-carousel";
  container.setAttribute("role", "region");
  container.setAttribute("aria-label", copy.region);

  const track = document.createElement("div");
  track.className = "assistant-photo-carousel-track";
  track.tabIndex = 0;
  track.dataset.activeIndex = "0";
  track.setAttribute("role", "list");
  track.setAttribute("aria-label", copy.track);

  const slides: HTMLElement[] = [];
  for (const [index, source] of presentation.images.entries()) {
    const figure = document.createElement("figure");
    figure.className = "assistant-photo-carousel-slide";
    figure.setAttribute("role", "listitem");
    figure.setAttribute(
      "aria-label",
      photoCarouselCopy(document, presentation.place, index + 1, total).slide,
    );

    const image = document.createElement("img");
    image.src = source;
    image.alt = `${presentation.place} — foto ${index + 1}`;
    image.loading = index === 0 ? "eager" : "lazy";
    image.decoding = "async";
    image.fetchPriority = index === 0 ? "high" : "auto";
    image.sizes = "(max-width: 48rem) calc(100vw - 2rem), 46rem";
    figure.appendChild(image);
    slides.push(figure);
    track.appendChild(figure);
  }

  track.addEventListener("keydown", (event) => {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }

    event.preventDefault();
    const current = Number(track.dataset.activeIndex ?? "0");
    const rtl = document.documentElement.dir === "rtl";
    const direction =
      event.key === "ArrowRight" ? (rtl ? -1 : 1) : rtl ? 1 : -1;
    const target =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? slides.length - 1
          : Math.min(slides.length - 1, Math.max(0, current + direction));
    const slide = slides[target];
    if (!slide) return;

    track.dataset.activeIndex = String(target);
    const reducedMotion =
      document.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")
        .matches === true;
    slide.scrollIntoView({
      behavior: reducedMotion ? "auto" : "smooth",
      block: "nearest",
      inline: "center",
    });
  });

  container.appendChild(track);
  messagesArea.appendChild(container);
  revealLatestAssistantContent(document, container);
}

function removePhotoPresentation(document: Document): void {
  const area = getMessagesArea(document);
  if (!area) return;
  for (const element of Array.from(
    area.querySelectorAll<HTMLElement>(
      ".assistant-photo-carousel, .assistant-photo-back-options",
    ),
  )) {
    element.remove();
  }
}

function renderPhotoActionOptions(
  document: Document,
  options: readonly AssistantDomOption[],
): HTMLElement | null {
  const container = renderAssistantDomOptions(document, options);
  if (!container) return null;

  container.dataset.presentation = "photo-actions";
  revealLatestAssistantContent(document, container);
  container.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest(".assistant-option-btn")) return;
      removePhotoPresentation(document);
    },
    { capture: true },
  );
  return container;
}

function snapshotPresentation(
  text: string,
  options: readonly AssistantDomOption[],
): AssistantPresentationSnapshot {
  return Object.freeze({
    text,
    options: Object.freeze(
      options.map(({ label, value, presentation, disabled }) =>
        Object.freeze({
          label,
          value,
          ...(presentation ? { presentation } : {}),
          ...(disabled === true ? { disabled: true } : {}),
        }),
      ),
    ),
  });
}

function readVisiblePresentation(
  document: Document,
): AssistantPresentationSnapshot | null {
  const contextualRail = document.querySelector<HTMLElement>(
    '#assistant-category-rail[data-rail-stage]:not([data-rail-stage="menu"])',
  );
  const contextualButtons = contextualRail
    ? Array.from(
        contextualRail.querySelectorAll<HTMLButtonElement>(
          '.assistant-option-btn[data-context-rail-option="true"]',
        ),
      )
    : [];

  const flow = document.getElementById("assistant-category-results");
  const flowButtons =
    flow &&
    !flow.classList.contains("hidden") &&
    flow.getAttribute("aria-hidden") !== "true"
      ? Array.from(
          flow.querySelectorAll<HTMLButtonElement>(".assistant-option-btn"),
        )
      : [];
  const dynamicContainers = Array.from(
    document.querySelectorAll<HTMLElement>(
      "#assistant-messages .assistant-options",
    ),
  ).filter(
    (container) =>
      container.getAttribute("aria-hidden") !== "true" &&
      !container.querySelector("[data-explore-category]"),
  );
  const dynamicButtons = Array.from(
    dynamicContainers
      .at(-1)
      ?.querySelectorAll<HTMLButtonElement>(".assistant-option-btn") ?? [],
  );
  const buttons =
    contextualButtons.length > 0
      ? contextualButtons
      : flowButtons.length > 0
        ? flowButtons
        : dynamicButtons;
  const visibleOptions = buttons.flatMap((button) => {
    const label = button.textContent?.trim();
    const value = button.dataset.value?.trim();
    return label && value
      ? [
          {
            label,
            value,
            ...(button.dataset.presentation === "primary"
              ? { presentation: "primary" as const }
              : {}),
            ...(button.disabled ? { disabled: true } : {}),
          },
        ]
      : [];
  });
  if (visibleOptions.length === 0) return null;

  const text =
    document
      .getElementById("assistant-category-results-message")
      ?.textContent?.trim() ??
    Array.from(
      document.querySelectorAll<HTMLElement>(
        "#assistant-messages .message.assistant",
      ),
    )
      .at(-1)
      ?.textContent?.trim() ??
    "";
  return snapshotPresentation(text, visibleOptions);
}

function readOptionOverride(
  value: unknown,
): readonly AssistantDomOption[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length === 0) return Object.freeze([]);
  const options: readonly unknown[] = value;
  const result: AssistantDomOption[] = [];
  for (const option of options) {
    if (
      !option ||
      typeof option !== "object" ||
      !("label" in option) ||
      !("value" in option)
    ) {
      return null;
    }
    const label: unknown = option.label;
    const optionValue: unknown = option.value;
    const presentation: unknown =
      "presentation" in option ? option.presentation : undefined;
    const disabled: unknown =
      "disabled" in option ? option.disabled : undefined;
    if (
      typeof label !== "string" ||
      typeof optionValue !== "string" ||
      (presentation !== undefined && presentation !== "primary") ||
      (disabled !== undefined && typeof disabled !== "boolean")
    ) {
      return null;
    }
    result.push(
      Object.freeze({
        label,
        value: optionValue,
        ...(presentation === "primary"
          ? { presentation: "primary" as const }
          : {}),
        ...(disabled === true ? { disabled: true } : {}),
      }),
    );
  }
  return Object.freeze(result);
}

const COMMERCE_OPTION_ID = /^[A-Za-z0-9_-]{3,120}$/u;
function commerceCheckoutUrl(value: string): string | null {
  if (value.startsWith("commerce:offer:")) {
    const id = value.slice("commerce:offer:".length);
    return COMMERCE_OPTION_ID.test(id)
      ? `/tickets.html?offer=${encodeURIComponent(id)}&source=map`
      : null;
  }

  if (value.startsWith("commerce:offers:")) {
    const rawIds = value.slice("commerce:offers:".length).split(",");
    const ids = rawIds.filter((id) => COMMERCE_OPTION_ID.test(id));
    if (ids.length === 0 || ids.length !== rawIds.length) return null;
    return `/tickets.html?offers=${ids.map(encodeURIComponent).join(",")}&source=map`;
  }

  return null;
}

function resolveStorage(
  document: Document,
  override?: Storage,
): Storage | undefined {
  if (override) return override;
  try {
    return document.defaultView?.localStorage;
  } catch {
    return undefined;
  }
}

function saveCanonicalPlaceAction(
  input: string,
  selected: ExploreLocationsStateSnapshot | undefined,
  profile: ReturnType<typeof createAssistantUserProfileManager>,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  language: ReturnType<typeof normalizeAssistantVoiceLanguage>,
): AssistantDialogResponse | null {
  if (!input.startsWith("place-action:save:")) return null;
  const copy = {
    pt: [
      "Local salvo neste dispositivo.",
      "Local removido dos salvos.",
      "Não foi possível salvar a alteração neste dispositivo.",
      "Selecione o local novamente antes de salvar.",
    ],
    en: [
      "Place saved on this device.",
      "Place removed from saved places.",
      "Could not save the change on this device.",
      "Select the place again before saving.",
    ],
    es: [
      "Lugar guardado en este dispositivo.",
      "Lugar eliminado de los guardados.",
      "No se pudo guardar el cambio en este dispositivo.",
      "Selecciona el lugar de nuevo antes de guardarlo.",
    ],
    he: [
      "המקום נשמר במכשיר הזה.",
      "המקום הוסר מהמקומות השמורים.",
      "לא ניתן לשמור את השינוי במכשיר הזה.",
      "יש לבחור את המקום שוב לפני השמירה.",
    ],
  } as const;
  const response = (state: "saved" | "removed" | "unavailable" | "stale") => ({
    text:
      copy[language][
        { saved: 0, removed: 1, unavailable: 2, stale: 3 }[state]
      ] ?? copy[language][2],
    metadata: { action: "place_save", state },
  });
  const adding = input === `place-action:save:${selected?.placeId}:add`;
  const removing = input === `place-action:save:${selected?.placeId}:remove`;
  if (
    selected?.stage !== "detail" ||
    selected.source !== "canonical" ||
    !selected.placeId ||
    !selected.destinationId ||
    !selected.place?.trim() ||
    (!adding && !removing)
  )
    return response("stale");
  if (!storage) return response("unavailable");
  try {
    const identity = {
      name: selected.place,
      placeId: selected.placeId,
      destinationId: selected.destinationId,
    };
    const current = profile.getUserProfile();
    const favorites = current.favoritePlaces.filter(
      (place) => !sameAssistantProfilePlace(place, identity),
    );
    if (adding)
      favorites.push({
        ...identity,
        category: selected.category,
        savedAt: Date.now(),
      });
    if (!profile.persistFavorites(identity, favorites, storage))
      return response("unavailable");
    return response(adding ? "saved" : "removed");
  } catch {
    return response("unavailable");
  }
}

function resolveMapboxAccessToken(override?: string): string | undefined {
  const explicit = override?.trim();
  if (explicit) return explicit;
  const runtime = (
    globalThis as typeof globalThis & AssistantRuntimeEnvironmentGlobal
  ).__MORRO_RUNTIME_ENV__?.VITE_MAPBOX_ACCESS_TOKEN?.trim();
  return runtime || undefined;
}

function assistantRecoveryResponse(
  language: ReturnType<typeof normalizeAssistantVoiceLanguage>,
  empty = false,
): AssistantDialogResponse {
  const copy = {
    pt: {
      empty:
        "Escolha uma categoria ou digite o nome de um lugar para explorar o mapa.",
      unanswered:
        "Não consegui responder agora. Tente reformular ou escolha uma opção.",
    },
    en: {
      empty: "Choose a category or type a place name to explore the map.",
      unanswered:
        "I couldn’t answer just now. Try rephrasing or choose an option.",
    },
    es: {
      empty:
        "Elige una categoría o escribe el nombre de un lugar para explorar el mapa.",
      unanswered:
        "No pude responder ahora. Prueba a reformular el mensaje o elige una opción.",
    },
    he: {
      empty: "כדי לסייר במפה, אפשר לבחור קטגוריה או להקליד שם של מקום.",
      unanswered: "לא הצלחתי להשיב כרגע. אפשר לנסח מחדש או לבחור אפשרות.",
    },
  } as const;
  return {
    text: copy[language][empty ? "empty" : "unanswered"],
    ...(empty
      ? {}
      : {
          options: getAssistantMainMenu(language).filter((option) =>
            ["help", "beaches", "restaurants"].includes(option.value),
          ),
        }),
  };
}

function voiceInputMessage(
  language: ReturnType<typeof normalizeAssistantVoiceLanguage>,
  state: "listening" | "unsupported" | "error",
): string {
  if (state === "listening")
    return assistantUiStateStatus("listening", language);
  const messages = {
    pt: {
      unsupported:
        "A entrada por voz não está disponível neste navegador. Digite sua mensagem.",
      error:
        "Não foi possível usar a entrada por voz agora. Tente novamente ou digite sua mensagem.",
    },
    en: {
      unsupported:
        "Voice input isn’t available in this browser. Type your message.",
      error:
        "Voice input couldn’t be used just now. Try again or type your message.",
    },
    es: {
      unsupported:
        "La entrada por voz no está disponible en este navegador. Escribe tu mensaje.",
      error:
        "No se pudo usar la entrada por voz ahora. Inténtalo de nuevo o escribe tu mensaje.",
    },
    he: {
      unsupported: "קלט קולי לא זמין בדפדפן הזה. אפשר להקליד את ההודעה.",
      error:
        "לא ניתן היה להשתמש בקלט הקולי כרגע. אפשר לנסות שוב או להקליד את ההודעה.",
    },
  } as const;
  return messages[language][state];
}

export function installBrowserAssistantRuntime(
  options: BrowserAssistantRuntimeOptions,
): BrowserAssistantRuntime {
  const storage = resolveStorage(options.document, options.storage);
  const mapboxAccessToken = resolveMapboxAccessToken(options.mapboxAccessToken);
  const managerOptions = {
    ...(storage ? { storage } : {}),
    currentDestination: options.currentDestination ?? (() => null),
  };
  const context = createAssistantContextManager(managerOptions);
  context.updateContext({
    navigationState: {
      active: false,
      destination: null,
      phase: "idle",
    },
  });
  const profile = createAssistantUserProfileManager(managerOptions);
  const messages = createAssistantMessageDom({ document: options.document });
  const conversation = getAssistantConversationOrchestrator(options.document);
  const navigationHandlers = (() => {
    const resolver = createMorroAssistantV1DestinationResolver();
    const handlers = createAssistantNavigationAppHandlers({
      navigation: options.navigation,
      resolver,
    });
    return {
      ...handlers,
      confirm: (
        request: Parameters<AssistantDialogIntentHandler>[0],
        isCurrent: () => boolean,
      ) =>
        createAssistantNavigationAppHandlers({
          resolver,
          navigation: {
            start: (destination) => {
              const assertRequestCurrent = () => {
                if (!isCurrent())
                  throw new DOMException(
                    "Assistant request superseded",
                    "AbortError",
                  );
              };
              assertRequestCurrent();
              return options.navigation.start(
                destination,
                {},
                assertRequestCurrent,
              );
            },
            stop: () => options.navigation.stop(),
          },
        }).confirm(request),
    };
  })();
  const createDomainHandlers = (isCurrent?: () => boolean) =>
    createAssistantBrowserDomainHandlers({
      ...(isCurrent ? { isCurrent } : {}),
      profile,
      currentDestination: managerOptions.currentDestination,
      ...(storage ? { storage } : {}),
      ...(options.document.defaultView?.navigator.geolocation
        ? { geolocation: options.document.defaultView.navigator.geolocation }
        : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(mapboxAccessToken ? { mapboxAccessToken } : {}),
    });
  const domainHandlers = createDomainHandlers();
  const intelligenceHandlers = createAssistantV1IntelligenceHandlers({
    profile,
    currentDestination: managerOptions.currentDestination,
    getWeather: async () => {
      try {
        const reading = await fetchMorroWeather(
          options.fetch ?? globalThis.fetch,
        );
        return {
          temp: reading.temperatureCelsius,
          precipprob: reading.rainChancePercent,
          condition: String(reading.weatherCode),
        };
      } catch {
        return null;
      }
    },
  });
  const runtimeErrorResponse = (): AssistantDialogResponse => ({
    text: assistantUiStateStatus(
      "error",
      options.document.documentElement.lang,
    ),
    metadata: { domain: "assistant_runtime", state: "error", retryable: true },
  });
  const isRuntimeErrorResponse = (response: AssistantDialogResponse): boolean =>
    response.metadata?.domain === "assistant_runtime" &&
    response.metadata.state === "error";
  const withPresentationLanguage =
    (
      language: ReturnType<typeof normalizeAssistantVoiceLanguage>,
      isCurrent: () => boolean,
    ) =>
    (handler: AssistantDialogIntentHandler): AssistantDialogIntentHandler =>
    (request) => {
      if (!isCurrent()) return supersededResponse();
      return handler({
        ...request,
        intent: {
          ...request.intent,
          entities: { ...request.intent.entities, language },
        },
      });
    };
  const controller = {
    processUserInput(
      input: string,
      isCurrent: () => boolean = () => true,
      requestHandlers = domainHandlers,
      localOnly = false,
      recordHistory: typeof context.addToHistory = (entry) =>
        context.addToHistory(entry),
    ): Promise<AssistantDialogResponse> {
      const language = normalizeAssistantVoiceLanguage(
        options.document.documentElement.lang,
      );
      const bind = withPresentationLanguage(language, isCurrent);
      const scopedRouteUnavailable = (): AssistantDialogResponse => {
        const response = unavailableLocalInformation(language, "transport");
        return {
          ...response,
          metadata: {
            ...response.metadata,
            navigation: "destination_not_found",
          },
        };
      };
      // Bind writes to this request: a late handler must not replace the
      // context or append history after a newer shared conversation action.
      return createAssistantDialogController({
        context: {
          getContext: () => context.getContext(),
          updateContext: (updates) => {
            if (isCurrent()) context.updateContext(updates);
          },
          addToHistory: (entry) => {
            if (isCurrent()) recordHistory(entry);
          },
        },
        profile,
        handlers: Object.fromEntries(
          Object.entries({
            ...requestHandlers,
            ...intelligenceHandlers,
            ...navigationHandlers,
            navigate: (
              request: Parameters<AssistantDialogIntentHandler>[0],
            ) => {
              // Arrival in the active town is not a request to route to a POI.
              const arrival = /^como chegar em (.+?)\??$/iu.exec(
                request.input.trim(),
              )?.[1];
              if (arrival) {
                const active = options.currentDestination?.();
                const destination = active?.destination;
                if (
                  active?.source === "destination-owner" &&
                  destination?.modules.assistant === true &&
                  !activeMorroDestination(() => active)
                ) {
                  const fold = (value: string) =>
                    value
                      .trim()
                      .toLowerCase()
                      .normalize("NFD")
                      .replace(/[\u0300-\u036f]/gu, "");
                  const name =
                    "name" in destination &&
                    typeof destination.name === "string"
                      ? destination.name
                      : "";
                  if (
                    arrival.toLowerCase() === destination.id ||
                    (name && fold(arrival) === fold(name))
                  )
                    return unavailableLocalInformation(language, "transport");
                }
              }
              // Free-text route confirmation still uses a Morro-only resolver.
              // New destinations navigate from their verified canonical fichas
              // until the scoped confirmation binding is implemented.
              if (localOnly) return scopedRouteUnavailable();
              return navigationHandlers.navigate(request);
            },
            confirm: (request: Parameters<AssistantDialogIntentHandler>[0]) =>
              localOnly &&
              request.context.awaiting?.type === "confirmar_navegacao"
                ? scopedRouteUnavailable()
                : navigationHandlers.confirm
                  ? navigationHandlers.confirm(request, isCurrent)
                  : (requestHandlers.confirm?.(request) ?? null),
            deny: (request: Parameters<AssistantDialogIntentHandler>[0]) =>
              localOnly &&
              request.context.awaiting?.type === "confirmar_navegacao"
                ? scopedRouteUnavailable()
                : navigationHandlers.deny
                  ? navigationHandlers.deny(request)
                  : (requestHandlers.deny?.(request) ?? null),
          }).map(([intent, handler]) => [
            intent,
            handler ? bind(handler) : undefined,
          ]),
        ),
        llm: bind(
          localOnly
            ? () => null
            : createAssistantLlmHandler({
                ...(options.fetch ? { fetch: options.fetch } : {}),
              }),
        ),
        defaultResponse: () => assistantRecoveryResponse(language),
        errorResponse: runtimeErrorResponse,
        getPresentationLanguage: () => language,
      }).processUserInput(input);
    },
  };

  const view = options.document.defaultView;
  let navigationActive = false;
  const navigationPhases = new Set<AssistantNavigationRuntimePhase>([
    "idle",
    "initializing",
    "route_ready",
    "active",
    "recalculating",
    "ui_ready",
    "arrived",
    "failed",
    "ended",
  ]);
  const eventDetail = (event: Event): Record<string, unknown> | null => {
    const detail = "detail" in event ? event.detail : null;
    return detail && typeof detail === "object"
      ? (detail as Record<string, unknown>)
      : null;
  };
  const onNavigationStarted = (event: Event): void => {
    navigationActive = true;
    const detail = eventDetail(event);
    const destination =
      typeof detail?.destination === "string"
        ? detail.destination.trim().slice(0, 160) || null
        : null;
    context.updateContext({
      navigationState: {
        active: true,
        destination,
        phase: "active",
      },
    });
    const runtimeGlobal = globalThis as typeof globalThis &
      AssistantRuntimeEnvironmentGlobal;
    if (runtimeGlobal.mapboxPrimaryInstance) {
      invalidateAssistantV1MapCameraRestore(
        runtimeGlobal.mapboxPrimaryInstance,
      );
    }
  };
  const onNavigationStatusChanged = (event: Event): void => {
    const detail = eventDetail(event);
    const phase = detail?.phase;
    if (
      typeof phase !== "string" ||
      !navigationPhases.has(phase as AssistantNavigationRuntimePhase)
    ) {
      return;
    }
    const destination =
      typeof detail?.destination === "string"
        ? detail.destination.trim().slice(0, 160) || null
        : context.getContext().navigationState.destination;
    const active =
      detail?.isActive === true &&
      phase !== "ended" &&
      phase !== "failed" &&
      phase !== "idle";
    navigationActive = active;
    context.updateContext({
      navigationState: {
        active,
        destination,
        phase: phase as AssistantNavigationRuntimePhase,
      },
    });
  };
  const onNavigationEnded = (event: Event): void => {
    navigationActive = false;
    const detail = eventDetail(event);
    const destination =
      typeof detail?.destination === "string"
        ? detail.destination.trim().slice(0, 160) || null
        : context.getContext().navigationState.destination;
    const terminalPhase =
      detail?.reason === "arrived" ? ("arrived" as const) : ("ended" as const);
    context.updateContext({
      navigationState: {
        active: false,
        destination,
        phase: terminalPhase,
      },
    });
    if (detail?.reason === "arrived") {
      profile.recordSuccessfulNavigation();
    }
  };
  view?.addEventListener("navigationStarted", onNavigationStarted);
  view?.addEventListener("navigationStatusChanged", onNavigationStatusChanged);
  view?.addEventListener("navigationEnded", onNavigationEnded);

  const voice =
    view?.speechSynthesis && typeof view.SpeechSynthesisUtterance === "function"
      ? createAssistantBrowserVoice({
          synthesis: view.speechSynthesis,
          createUtterance: (text) => new view.SpeechSynthesisUtterance(text),
          initialLanguage: normalizeAssistantVoiceLanguage(
            options.document.documentElement.lang,
          ),
          ...(storage ? { storage } : {}),
        })
      : null;
  const voiceSettings = installAssistantVoiceSettings({
    document: options.document,
    voice,
    voices: () =>
      view?.speechSynthesis.getVoices().map((item) => ({
        name: item.name,
        lang: item.lang,
        default: item.default,
      })) ?? [],
  });
  const input = options.document.getElementById("assistantInput");
  const sendButton = options.document.getElementById("sendButton");
  const voiceButton = options.document.getElementById("voiceButton");
  let destroyed = false;
  const languageObservers = new Set<MutationObserver>();
  const releaseLanguageObservers = (): void => {
    for (const observer of languageObservers) observer.disconnect();
    languageObservers.clear();
  };
  let requestGeneration = 0;
  let assistantUiGeneration = 0;
  let inputPhotoAction: object | undefined;
  let assistantVoiceUiGeneration = -1;
  let composerRevision = 0;
  let composerComposing = false;
  const dropStaleResponse = (): AssistantDialogResponse => {
    conversation.recordStaleResponseDropped();
    return supersededResponse();
  };
  const onPlaceDetailsPresented = (event: Event): void => {
    const turn = conversation.recentTurns().at(-1);
    if (
      destroyed ||
      turn?.cause !== "place_details" ||
      eventDetail(event)?.turnId !== turn.id
    ) {
      return;
    }
    if (
      inputPhotoAction &&
      eventDetail(event)?.inputPhotoAction === inputPhotoAction
    )
      return;
    // The shared turn owns the presentation, including a deduplicated repeat.
    // Invalidate every pending runtime boundary without cancelling the
    // contextual turns created by the runtime's own Explore commands.
    requestGeneration += 1;
    releaseLanguageObservers();
    assistantUiGeneration += 1;
    dispatchAssistantUiState(options.document, "idle");
  };
  let currentPresentation: AssistantPresentationSnapshot | null = null;
  let legacyMenuRouting = false;
  let profiledExploreCategory: string | null = null;
  let profiledExplorePlace: string | null = null;

  const appendStandardMessage = (
    sender: "user" | "assistant",
    text: string,
    userAction?: string,
  ): void => {
    if (sender === "user") {
      messages.append({ sender, html: text, messageType: "standard" });
      return;
    }

    const turn = conversation.transition({
      cause: "assistant_response",
      messageKey: "assistant_response",
      renderedText: text,
      source: "assistant_runtime",
      ...(userAction ? { userAction } : {}),
      priority: userAction ? "explicit" : "contextual",
    });
    messages.append({
      sender,
      html: turn.renderedText,
      messageType: "standard",
    });
    const assistantMessages = Array.from(
      options.document.querySelectorAll<HTMLElement>(
        "#assistant-messages .messages-area .message.assistant",
      ),
    );
    const created = assistantMessages.at(-1);
    if (created) {
      created.dataset.conversationTurnId = turn.id;
      if (turn.previousTurnId) {
        created.dataset.previousConversationTurnId = turn.previousTurnId;
      } else {
        delete created.dataset.previousConversationTurnId;
      }
      created.dataset.conversationCause = turn.cause;
      created.dataset.conversationMessageKey = turn.messageKey;
    }
  };

  const presentExploreSelectionFeedback = (
    text: string,
    userAction: string,
  ): void => {
    const document = options.document;
    const flow = document.querySelector<HTMLElement>(
      "#assistant-category-results",
    );
    const message = document.querySelector<HTMLElement>(
      "#assistant-category-results-message",
    );
    appendStandardMessage("user", userAction);
    if (!flow || !message) {
      appendStandardMessage("assistant", text, userAction);
      return;
    }

    const turn = conversation.transition({
      cause: "assistant_response",
      messageKey: "assistant_response",
      renderedText: text,
      source: "explore",
      userAction,
      priority: "explicit",
    });
    flow.setAttribute("aria-label", turn.renderedText);
    if (message.dataset.preserveContent === "true") {
      let copy = message.querySelector<HTMLElement>(
        ":scope > .md-assistant-contextual-copy",
      );
      if (!copy) {
        copy = document.createElement("span");
        copy.className = "md-assistant-contextual-copy";
        message.appendChild(copy);
      }
      copy.textContent = turn.renderedText;
    } else {
      message.textContent = turn.renderedText;
    }
    message.dataset.conversationTurnId = turn.id;
    if (turn.previousTurnId) {
      message.dataset.previousConversationTurnId = turn.previousTurnId;
    } else {
      delete message.dataset.previousConversationTurnId;
    }
    message.dataset.conversationCause = turn.cause;
    message.dataset.conversationMessageKey = turn.messageKey;
    message.dataset.conversationPriority = turn.priority;
    currentPresentation = readVisiblePresentation(document);
    revealLatestAssistantContent(document, message);
  };

  const voiceLanguage = () =>
    voice?.getPreferences().language ??
    normalizeAssistantVoiceLanguage(options.document.documentElement.lang);

  const presentationLanguage = () =>
    normalizeAssistantVoiceLanguage(options.document.documentElement.lang);

  const readExploreState = (): AssistantExploreStateSnapshot =>
    options.explore?.getState() ?? readAssistantExploreState(options.document);

  const contextualMessaging = installAssistantContextualMessaging({
    document: options.document,
    messages,
    readExploreState,
    resolveNavigationDestination(candidate) {
      const normalized = candidate?.trim() ?? "";
      const coordinateDestination =
        /^-?\d{1,2}(?:\.\d+)?\s*,\s*-?\d{1,3}(?:\.\d+)?$/u.test(normalized);
      if (normalized && !coordinateDestination) return normalized;
      const explorePlace = readExploreState().place?.trim();
      if (explorePlace) return explorePlace;
      return context.getContext().lastPlace?.trim() || null;
    },
  });

  const syncExploreContext = (placeHint?: string): void => {
    const state = readExploreState();
    context.updateContext({
      activeTour: state.stage === "tour" ? state.tour : null,
    });
    const interestCategory = toProfileInterestCategory(state.category);
    if (interestCategory && state.category !== profiledExploreCategory) {
      profile.recordInteraction(
        state.category ?? interestCategory,
        interestCategory,
      );
      profiledExploreCategory = state.category;
    }
    const selectedPlace = placeHint ?? state.place;
    if (selectedPlace && selectedPlace !== profiledExplorePlace) {
      profile.recordInteraction(selectedPlace, interestCategory, {
        name: selectedPlace,
        category: interestCategory,
      });
      profiledExplorePlace = selectedPlace;
    }
    if (state.stage === "filters" && state.category) {
      context.updateContext({
        lastCategory: state.category,
        lastPlace: null,
        lastIntent: "categoria",
        awaiting: {
          type: "selecionar_subcategoria",
          category: state.category,
        },
      });
      return;
    }
    if (state.stage === "places" && state.category) {
      context.updateContext({
        lastCategory: state.category,
        lastPlace: null,
        lastIntent: "categoria",
        awaiting: {
          type: "selecionar_local",
          category: state.category,
        },
      });
      return;
    }
    if (state.stage === "detail" && state.category) {
      context.updateContext({
        lastCategory: state.category,
        lastIntent: "detalhes",
        awaiting: null,
        ...(selectedPlace ? { lastPlace: selectedPlace } : {}),
      });
      return;
    }
    if (state.stage === "tour" && state.category) {
      context.updateContext({
        lastCategory: state.category,
        lastIntent: "tour",
        awaiting: null,
      });
      return;
    }
    // Native search exposes places without a category; the DOM adapter uses search.
    if (
      state.stage === "menu" ||
      state.stage === "search" ||
      (state.stage === "places" && !state.category)
    ) {
      profiledExploreCategory = null;
      profiledExplorePlace = null;
      context.updateContext({
        lastPlace: null,
        lastCategory: state.category ?? null,
        awaiting: null,
      });
    }
  };

  const executeInputTurn = async (
    rawInput: string,
    optionOverride?: readonly AssistantDomOption[],
    preservePreviousOptions = false,
    source: AssistantInputSource = "programmatic",
    suppressOptionValues: readonly string[] = [],
  ): Promise<AssistantDialogResponse> => {
    const submittedValue = rawInput.trim();
    if (!submittedValue)
      return assistantRecoveryResponse(presentationLanguage(), true);
    syncExploreContext();
    const numericIndex = /^\d+$/u.test(submittedValue)
      ? Number(submittedValue) - 1
      : -1;
    const selectedNumericOption =
      numericIndex >= 0
        ? currentPresentation?.options[numericIndex]
        : undefined;
    // A numbered Explore row carries the published place identity. Resolving
    // its display value first would collapse distinct places with the same name.
    const exploreOwnsNumericSelection =
      numericIndex >= 0 &&
      (conversation.snapshot().source === "explore" ||
        (currentPresentation === null &&
          conversation.snapshot().source === null));
    const numericCommand =
      exploreOwnsNumericSelection &&
      options.explore &&
      !CONTROLLER_OWNED_AWAITING_TYPES.has(
        context.getContext().awaiting?.type ?? "",
      ) &&
      !(source === "option" && optionOverride !== undefined)
        ? resolveAssistantMenuCommand(options.document, submittedValue)
        : null;
    const numericPlaceCommand =
      numericCommand?.type === "select_place_id" ? numericCommand : null;
    const value = numericPlaceCommand
      ? submittedValue
      : (!selectedNumericOption?.disabled &&
          selectedNumericOption?.value.trim()) ||
        submittedValue;

    const generation = ++requestGeneration;
    releaseLanguageObservers();
    const requestLanguage = presentationLanguage();
    const turnDestination = managerOptions.currentDestination();
    const localOnly = turnDestination?.destination.id !== "morro-de-sao-paulo";
    const isCurrentTurn = () =>
      !destroyed &&
      generation === requestGeneration &&
      presentationLanguage() === requestLanguage &&
      (!localOnly || managerOptions.currentDestination() === turnDestination);
    const inputSequence = conversation.issueSequence();
    let exploreSuperseded = false;
    const executeExplore = async (
      command: ExploreLocationsCommand,
    ): Promise<boolean> =>
      (await options.explore?.execute(command, () => {
        exploreSuperseded = true;
      })) ?? false;
    const commerceUrl = commerceCheckoutUrl(value);
    if (value.startsWith("commerce:")) {
      if (!commerceUrl || options.explore?.canOpenTicketing?.(value) !== true)
        return assistantRecoveryResponse(presentationLanguage(), true);
      clearAssistantDomOptions(options.document);
      removePhotoPresentation(options.document);
      currentPresentation = null;
      options.document.dispatchEvent(
        new CustomEvent("morro:commerce-cta-activated", {
          detail: Object.freeze({
            value,
            url: commerceUrl,
            source,
            place: readExploreState().place,
            category: readExploreState().category,
          }),
        }),
      );
      options.document.defaultView?.location.assign(commerceUrl);
      return {
        text: "",
        metadata: {
          domain: "commerce",
          state: "redirecting",
          deterministic: true,
          action: "open_ticketing_checkout",
        },
      };
    }

    const savedPlaceResponse = value.startsWith("place-action:save:")
      ? saveCanonicalPlaceAction(
          value,
          options.explore?.getState(),
          profile,
          storage,
          presentationLanguage(),
        )
      : null;
    if (savedPlaceResponse) {
      if (
        savedPlaceResponse.metadata?.state === "saved" ||
        savedPlaceResponse.metadata?.state === "removed"
      )
        options.explore?.refreshSavedPlaceActions?.();
      clearAssistantDomOptions(options.document);
      removePhotoPresentation(options.document);
      appendStandardMessage("assistant", savedPlaceResponse.text);
      currentPresentation = snapshotPresentation(savedPlaceResponse.text, []);
      voice?.speak(savedPlaceResponse.text, voiceLanguage());
      return savedPlaceResponse;
    }

    // Contextual photo requests never fall through to the name-based catalog.
    const photoState = options.explore?.getState();
    const explicitPhoto = value.startsWith("place-action:photos:");
    const selectedPhotoNames =
      photoState?.stage === "detail" && photoState.place
        ? [photoState.place, photoState.publishedPlaceName ?? ""]
            .map(normalizeAssistantText)
            .filter(Boolean)
        : [];
    const photoInput = selectedPhotoNames.length
      ? normalizeAssistantText(value)
      : "";
    // Parse the entire suffix, including targets without a preposition.
    // Compare the literal target before treating leading articles as grammar.
    const photoCommand = photoInput.match(
      /^(?:(?:quero(?: ver)?|quiero(?: ver)?|ver|mostrar|mostre|show(?: me)?|see|i want(?: to see)?|can i see) )?(?:fotos?|photos?|imagem|imagens|imagen(?:es)?|pictures?|galeria|תמונ(?:ה|ות))(?: (.+))?$/u,
    );
    const rawPhotoTarget = photoCommand?.[1] ?? "";
    const namedPhotoTarget = rawPhotoTarget.replace(
      /^(?:de|da|do|das|dos|del|of|של) /u,
      "",
    );
    const articleFreeTarget = namedPhotoTarget.replace(
      /^(?:a|o|as|os|la|el|las|los|the) /u,
      "",
    );
    const targetNames = [
      rawPhotoTarget,
      namedPhotoTarget,
      articleFreeTarget,
    ].filter(Boolean);
    const matchesNamedPhoto = targetNames.some((name) =>
      selectedPhotoNames.includes(name),
    );
    const barePhotoRequest =
      Boolean(photoCommand && !rawPhotoTarget) || value.trim() === "📸";
    // Different names may retain the ordinary dialog route only if the
    // context-free intent parser identifies the complete explicit target.
    const photoIntent = photoInput ? analyzeAssistantIntent(value) : null;
    const intentPhotoName = normalizeAssistantText(
      photoIntent?.entities.place ?? "",
    );
    const independentlyIdentifiedTarget =
      (Boolean(photoCommand) || photoIntent?.intent === "photos") &&
      Boolean(intentPhotoName) &&
      targetNames.includes(intentPhotoName) &&
      !selectedPhotoNames.includes(intentPhotoName);
    const selectedPhotoRequest =
      (Boolean(photoCommand) ||
        photoIntent?.intent === "photos" ||
        barePhotoRequest) &&
      (!independentlyIdentifiedTarget || matchesNamedPhoto);
    const mayOpenSelectedPhotos =
      explicitPhoto || barePhotoRequest || matchesNamedPhoto;
    if (
      photoState?.stage === "detail" &&
      photoState.place &&
      (explicitPhoto || selectedPhotoRequest)
    ) {
      const action = `place-action:photos:${photoState.placeId ?? ""}`;
      const token = {};
      const uiGeneration = assistantUiGeneration;
      inputPhotoAction = token;
      let opened = false;
      try {
        opened =
          photoState.source === "canonical" &&
          Boolean(photoState.placeId) &&
          mayOpenSelectedPhotos &&
          (!explicitPhoto || value === action) &&
          (await options.explore?.execute({
            type: "apply_option",
            value: action,
            inputPhotoAction: token,
          })) === true;
      } finally {
        if (inputPhotoAction === token) inputPhotoAction = undefined;
      }
      if (!isCurrentTurn() || uiGeneration !== assistantUiGeneration)
        return dropStaleResponse();
      removePhotoPresentation(options.document);
      const turn = conversation.recentTurns().at(-1);
      const accepted =
        opened && turn?.cause === "place_details" && turn.userAction === action;
      const text = accepted
        ? turn.renderedText
        : photosCopy(
            presentationLanguage(),
            "unavailable",
            !mayOpenSelectedPhotos && namedPhotoTarget
              ? namedPhotoTarget
              : (photoState.publishedPlaceName ?? photoState.place),
          );
      if (!accepted) appendStandardMessage("assistant", text, submittedValue);
      currentPresentation = snapshotPresentation(text, []);
      context.addToHistory({ input: submittedValue, response: text });
      if (text) voice?.speak(text, voiceLanguage());
      return {
        text,
        metadata: {
          domain: "photos",
          state: accepted ? "contextual" : "unavailable",
        },
      };
    }

    const menuCommand =
      numericPlaceCommand ??
      (numericIndex >= 0 &&
      !exploreOwnsNumericSelection &&
      (!selectedNumericOption || selectedNumericOption.disabled)
        ? null
        : resolveAssistantMenuCommand(options.document, value));
    if (menuCommand?.type === "ambiguous_place") {
      const copy = {
        pt: "Há mais de um lugar com esse nome. Escolha o número do lugar na lista.",
        en: "More than one place has this name. Choose its number in the list.",
        es: "Hay más de un lugar con ese nombre. Elige su número en la lista.",
        he: "יש יותר ממקום אחד בשם הזה. בחרו את מספר המקום ברשימה.",
      } as const;
      const text = copy[presentationLanguage()];
      presentExploreSelectionFeedback(text, submittedValue);
      context.addToHistory({ input: submittedValue, response: text });
      voice?.speak(text, voiceLanguage());
      return {
        text,
        metadata: { domain: "menu_command", state: "ambiguous_place" },
      };
    }

    const residualCommand = resolveAssistantV1ResidualCommand(value);
    const focusQuery = localOnly
      ? readPublishedAssistantFocusQuery(value)
      : null;
    if (residualCommand || focusQuery) {
      const residualContext = context.getContext();
      const runtimeGlobal = globalThis as typeof globalThis &
        AssistantRuntimeEnvironmentGlobal;
      const defaultMapStyle =
        runtimeGlobal.__MORRO_RUNTIME_ENV__?.VITE_MAPBOX_STYLE?.trim();
      const map = runtimeGlobal.mapboxPrimaryInstance;
      const needsPublishedScope =
        localOnly &&
        (focusQuery !== null ||
          residualCommand?.type === "map_focus_place" ||
          residualCommand?.type === "map_overview");
      let languageChanged = false;
      const checkLanguage = (records: MutationRecord[]) => {
        if (
          presentationLanguage() !== requestLanguage ||
          records.some(
            ({ oldValue }) =>
              normalizeAssistantVoiceLanguage(oldValue) !== requestLanguage,
          )
        )
          languageChanged = true;
      };
      const Observer = options.document.defaultView?.MutationObserver;
      const observer =
        needsPublishedScope && Observer ? new Observer(checkLanguage) : null;
      observer?.observe(options.document.documentElement, {
        attributeFilter: ["lang"],
        attributeOldValue: true,
      });
      if (observer) languageObservers.add(observer);
      const current = () => {
        checkLanguage(observer?.takeRecords() ?? []);
        return (
          !languageChanged &&
          isCurrentTurn() &&
          (!needsPublishedScope ||
            (conversation.isCurrentSequence(inputSequence) &&
              runtimeGlobal.mapboxPrimaryInstance === map))
        );
      };
      let response: AssistantDialogResponse;
      try {
        let command = residualCommand;
        const published = needsPublishedScope
          ? createPublishedAssistantLookup({
              currentDestination: managerOptions.currentDestination,
              ...(options.fetch ? { fetch: options.fetch } : {}),
              isCurrent: current,
            })
          : null;
        if (needsPublishedScope && focusQuery && published) {
          const place = await published.uniquePlace(focusQuery);
          if (!current() || !published.current()) return dropStaleResponse();
          command = place ? { type: "map_focus_place", place } : null;
        } else if (
          needsPublishedScope &&
          (!published || residualCommand?.type === "map_focus_place")
        ) {
          // Never use the static Morro alias/coordinate in another destination.
          command = null;
        }
        const overview = published?.destination;
        response = command
          ? await executeAssistantV1ResidualCommand({
              command,
              language: presentationLanguage(),
              history: residualContext.history,
              ...(map ? { map } : {}),
              ...(options.explore
                ? { explore: { execute: executeExplore } }
                : {}),
              ...(defaultMapStyle ? { defaultMapStyle } : {}),
              ...(overview
                ? {
                    overview: {
                      name: overview.name,
                      center: [
                        overview.center.longitude,
                        overview.center.latitude,
                      ],
                    },
                  }
                : {}),
              navigationActive,
            })
          : unavailableLocalInformation(requestLanguage, "search");
        if (!current() || exploreSuperseded) return dropStaleResponse();
      } finally {
        if (observer && languageObservers.delete(observer))
          observer.disconnect();
      }

      clearAssistantDomOptions(options.document);
      removePhotoPresentation(options.document);
      appendStandardMessage("user", submittedValue);
      appendStandardMessage("assistant", response.text, submittedValue);
      const responseOptions = readAssistantResponseOptions(response);
      if (responseOptions.length > 0) {
        const renderedOptions = renderAssistantDomOptions(
          options.document,
          responseOptions,
        );
        revealLatestAssistantContent(options.document, renderedOptions);
      }
      currentPresentation = snapshotPresentation(
        response.text,
        responseOptions,
      );
      context.updateContext({
        lastIntent:
          residualCommand?.type === "history" ? "history" : "map_command",
        fallbackCount: 0,
      });
      context.addToHistory({ input: submittedValue, response: response.text });
      options.document.dispatchEvent(
        new CustomEvent("morro:assistant-residual-command-routed", {
          detail: {
            command: focusQuery ? "map_focus_place" : residualCommand?.type,
            source,
            state: response.metadata?.state ?? null,
          },
        }),
      );
      voice?.speak(response.text, voiceLanguage());
      return response;
    }

    const placeActionContext = context.getContext();
    const placeAction = localOnly
      ? null
      : resolveAssistantV1PlaceAction({
          input: value,
          lastPlace: placeActionContext.lastPlace,
          lastCategory: placeActionContext.lastCategory,
          language: presentationLanguage(),
        });

    if (placeAction) {
      if (!isCurrentTurn() || exploreSuperseded) {
        return dropStaleResponse();
      }

      clearAssistantDomOptions(options.document);
      removePhotoPresentation(options.document);
      appendStandardMessage("user", submittedValue);

      const response = placeAction.response;
      appendStandardMessage("assistant", response.text, submittedValue);
      const suppressedValues = new Set([
        ...suppressOptionValues.map((item) => item.trim()).filter(Boolean),
        ...readPlaceOwnedActionValues(options.document),
      ]);
      const responseOptions = readAssistantResponseOptions(response).filter(
        (option) => !suppressedValues.has(option.value),
      );
      if (responseOptions.length > 0) {
        const renderedOptions = renderAssistantDomOptions(
          options.document,
          responseOptions,
        );
        revealLatestAssistantContent(options.document, renderedOptions);
      }
      currentPresentation = snapshotPresentation(
        response.text,
        responseOptions,
      );

      const interestCategory = toProfileInterestCategory(placeAction.category);
      profile.recordInteraction(submittedValue, interestCategory, {
        name: placeAction.place.name,
        category: placeAction.category,
      });

      if (placeAction.navigationDestination) {
        context.updateContext({
          lastIntent: "navigate",
          lastPlace: placeAction.place.name,
          lastCategory: placeAction.category,
          fallbackCount: 0,
          awaiting: { type: "confirmar_navegacao", intent: "navigate" },
          pendingRoute: placeAction.navigationDestination,
          selectedDestination: placeAction.navigationDestination,
        });
      } else {
        context.updateContext({
          lastIntent: "place_action",
          lastPlace: placeAction.place.name,
          lastCategory: placeAction.category,
          fallbackCount: 0,
          awaiting: null,
          ...(placeActionContext.awaiting?.type === "confirmar_navegacao"
            ? { pendingRoute: null, selectedDestination: null }
            : {}),
        });
      }
      context.addToHistory({ input: submittedValue, response: response.text });

      options.document.dispatchEvent(
        new CustomEvent("morro:assistant-place-action-routed", {
          detail: {
            action: response.metadata?.action ?? null,
            place: placeAction.place.name,
            category: placeAction.category,
            source,
          },
        }),
      );
      voice?.speak(response.text, voiceLanguage());
      return response;
    }
    const visiblePresentation = readVisiblePresentation(options.document);
    const previousPresentation = preservePreviousOptions
      ? (currentPresentation ?? visiblePresentation)
      : (visiblePresentation ?? currentPresentation);
    const awaitingType = context.getContext().awaiting?.type;
    const exploreStateBeforeMenuRouting = options.explore?.getState();
    const deferGlobalPlaceSelectionToSearch =
      menuCommand?.type === "select_place" &&
      exploreStateBeforeMenuRouting?.stage === "menu" &&
      source !== "option";
    const explicitCategoryInterrupt =
      (awaitingType === "awaiting_place" ||
        awaitingType === "awaiting_destination") &&
      menuCommand?.type === "open_category";
    const controllerOwnsTurn =
      (typeof awaitingType === "string" &&
        CONTROLLER_OWNED_AWAITING_TYPES.has(awaitingType) &&
        !explicitCategoryInterrupt) ||
      (source === "option" && optionOverride !== undefined) ||
      deferGlobalPlaceSelectionToSearch;

    let menuRouted = false;
    if (!controllerOwnsTurn) {
      if (options.explore) {
        menuRouted = menuCommand ? await executeExplore(menuCommand) : false;
        if (!isCurrentTurn() || exploreSuperseded) {
          return dropStaleResponse();
        }
        if (
          !menuRouted &&
          menuCommand &&
          (menuCommand.type === "show_all" ||
            menuCommand.type === "show_nearby")
        ) {
          const lastCategory = context.getContext().lastCategory;
          if (lastCategory) {
            const opened = await executeExplore({
              type: "open_category",
              category: lastCategory,
            });
            if (!isCurrentTurn() || exploreSuperseded) {
              return dropStaleResponse();
            }
            menuRouted = opened ? await executeExplore(menuCommand) : false;
          }
        }
      } else {
        legacyMenuRouting = true;
        try {
          menuRouted = routeAssistantMenuCommand(options.document, value);
        } finally {
          legacyMenuRouting = false;
        }
      }
    }

    if (!isCurrentTurn() || exploreSuperseded) {
      return dropStaleResponse();
    }

    if (menuRouted) {
      if (context.getContext().awaiting?.type === "confirmar_navegacao") {
        context.updateContext({ awaiting: null, pendingRoute: null });
      }
      syncExploreContext();
      currentPresentation = readVisiblePresentation(options.document);
      options.document.dispatchEvent(
        new CustomEvent("morro:assistant-menu-command-routed", {
          detail: { message: submittedValue, semanticValue: value, source },
        }),
      );
      const routedText =
        options.document
          .getElementById("assistant-category-results-message")
          ?.textContent?.trim() ?? "";
      context.addToHistory({ input: submittedValue, response: routedText });
      if (routedText) voice?.speak(routedText, voiceLanguage());
      return {
        text: routedText,
        metadata: {
          domain: "menu_command",
          state: "routed",
          source,
          explore: readExploreState(),
        },
      };
    }

    if (
      !controllerOwnsTurn &&
      menuCommand?.type === "select_place_id" &&
      options.explore
    ) {
      // A rejected ID must never be retried as a homonymous name.
      const response = assistantRecoveryResponse(presentationLanguage());
      presentExploreSelectionFeedback(response.text, submittedValue);
      context.addToHistory({ input: submittedValue, response: response.text });
      voice?.speak(response.text, voiceLanguage());
      return response;
    }

    clearAssistantDomOptions(options.document);
    removePhotoPresentation(options.document);
    appendStandardMessage("user", submittedValue);
    // Menu routing above can create its own Explore turns. Once the dialog
    // handler starts, any newer shared action supersedes this pending answer.
    const sequence = conversation.issueSequence();
    const initialMorro = activeMorroDestination(
      managerOptions.currentDestination,
    );
    // Retain an intervening locale change even if lang returns to its start.
    let languageChanged = false;
    const checkLanguage = (records: MutationRecord[]) => {
      if (
        presentationLanguage() !== requestLanguage ||
        records.some(
          ({ oldValue }) =>
            normalizeAssistantVoiceLanguage(oldValue) !== requestLanguage,
        )
      )
        languageChanged = true;
    };
    const Observer = options.document.defaultView?.MutationObserver;
    const observer = Observer && new Observer(checkLanguage);
    observer?.observe(options.document.documentElement, {
      attributeFilter: ["lang"],
      attributeOldValue: true,
    });
    if (observer) languageObservers.add(observer);
    const isCurrentResponse = (): boolean => {
      checkLanguage(observer?.takeRecords() ?? []);
      return (
        !languageChanged &&
        isCurrentTurn() &&
        (!initialMorro ||
          activeMorroDestination(managerOptions.currentDestination) ===
            initialMorro) &&
        conversation.isCurrentSequence(sequence)
      );
    };
    let response: AssistantDialogResponse;
    let retainObserver = false;
    const discovery =
      localOnly &&
      turnDestination?.source === "destination-owner" &&
      options.explore?.getDiscoveryMembers;
    let pendingHistory: Parameters<typeof context.addToHistory>[0] | undefined;
    try {
      response = await controller.processUserInput(
        value,
        isCurrentResponse,
        localOnly ? createDomainHandlers(isCurrentResponse) : undefined,
        localOnly,
        discovery
          ? (entry) => {
              pendingHistory = entry;
            }
          : undefined,
      );
      if (!isCurrentResponse()) return dropStaleResponse();
      retainObserver = localOnly;
    } catch (error) {
      if (!isCurrentResponse()) return dropStaleResponse();
      throw error;
    } finally {
      if (!retainObserver && observer && languageObservers.delete(observer))
        observer.disconnect();
    }

    const scopedPresentationCurrent = () => {
      if (localOnly) checkLanguage(observer?.takeRecords() ?? []);
      return isCurrentTurn() && (!localOnly || !languageChanged);
    };
    try {
      const deterministicCommands = readDeterministicExploreCommands(response);
      const search = deterministicCommands[0];
      let actionExecuted = false;
      // A canonical search command renders its editorial and source matches synchronously.
      // Commit one answer from that projection before writing history, UI or speech.
      if (
        discovery &&
        deterministicCommands.length === 1 &&
        search?.type === "show_search_results" &&
        response.metadata?.source === "canonical"
      ) {
        const projection = executeExplore(search);
        // Explore can publish its own contextual turn during render.
        const projectedSequence = conversation.observability().asyncSequence;
        actionExecuted = await projection;
        if (
          !actionExecuted ||
          !scopedPresentationCurrent() ||
          exploreSuperseded ||
          !conversation.isCurrentSequence(projectedSequence) ||
          turnDestination.destination.modules.map !== true ||
          turnDestination.destination.modules.assistant !== true
        )
          return dropStaleResponse();
        const state = options.document.getElementById("map")?.dataset;
        const answer = publishedMapAnswer(
          response,
          search.results,
          discovery(),
          turnDestination.destination.id,
          requestLanguage,
          state?.editorialState === "loading" ||
            state?.osmSourceState === "loading",
        );
        if (!answer) return dropStaleResponse();
        response = answer;
      }
      if (pendingHistory)
        context.addToHistory({ ...pendingHistory, response: response.text });
      appendStandardMessage("assistant", response.text, submittedValue);
      const suppressedValues = new Set([
        ...suppressOptionValues.map((value) => value.trim()).filter(Boolean),
        ...readPlaceOwnedActionValues(options.document),
      ]);
      const rawResponseOptions =
        optionOverride ?? readAssistantResponseOptions(response);
      const responseOptions = rawResponseOptions.filter(
        (option) => !suppressedValues.has(option.value),
      );
      const photoPresentation = readPhotoPresentation(response);
      const photoResponse = isPhotoResponse(response);

      if (photoPresentation) {
        appendPhotoCarousel(options.document, photoPresentation);
      }

      if (photoResponse) {
        const previousOptions =
          preservePreviousOptions && previousPresentation
            ? previousPresentation.options.filter(
                (option) => !suppressedValues.has(option.value),
              )
            : [];
        const photoOptions =
          responseOptions.length > 0 ? responseOptions : previousOptions;
        if (photoOptions.length > 0) {
          renderPhotoActionOptions(options.document, photoOptions);
          currentPresentation = snapshotPresentation(
            response.text,
            photoOptions,
          );
        } else {
          currentPresentation = snapshotPresentation(response.text, []);
        }
      } else {
        if (responseOptions.length > 0) {
          const renderedOptions = renderAssistantDomOptions(
            options.document,
            responseOptions,
          );
          revealLatestAssistantContent(options.document, renderedOptions);
        }
        currentPresentation = snapshotPresentation(
          response.text,
          responseOptions,
        );
      }

      const runtimeAction = readRuntimeAction(response);
      if (
        !actionExecuted &&
        deterministicCommands.length > 0 &&
        options.explore
      ) {
        actionExecuted = true;
        for (const command of deterministicCommands) {
          const executed = await executeExplore(command);
          if (!scopedPresentationCurrent() || exploreSuperseded) {
            return dropStaleResponse();
          }
          if (!executed) {
            actionExecuted = false;
            break;
          }
        }
      } else if (!actionExecuted && runtimeAction) {
        if (options.explore) {
          const command = resolveAssistantRuntimeAction(runtimeAction);
          actionExecuted = command ? await executeExplore(command) : false;
        } else {
          actionExecuted = executeAssistantRuntimeAction(
            options.document,
            runtimeAction,
          );
        }
      }
      if (actionExecuted && scopedPresentationCurrent()) {
        syncExploreContext();
        options.document.dispatchEvent(
          new CustomEvent("morro:assistant-action-executed", {
            detail:
              deterministicCommands.length > 0
                ? { commands: deterministicCommands, source: "deterministic" }
                : {
                    action: runtimeAction,
                    source:
                      response.metadata?.fromLLM === true
                        ? "llm"
                        : "deterministic",
                  },
          }),
        );
      }

      if (!scopedPresentationCurrent() || exploreSuperseded) {
        return dropStaleResponse();
      }
      voice?.speak(response.text, voiceLanguage());
      return response;
    } finally {
      if (retainObserver && observer && languageObservers.delete(observer))
        observer.disconnect();
    }
  };

  const processInputTurn = async (
    ...args: Parameters<typeof executeInputTurn>
  ): Promise<AssistantDialogResponse> => {
    const generation = assistantUiGeneration;
    try {
      if (destroyed || generation !== assistantUiGeneration)
        return supersededResponse();
      return await executeInputTurn(...args);
    } catch (error) {
      if (destroyed || generation !== assistantUiGeneration)
        return supersededResponse();
      appendStandardMessage("assistant", runtimeErrorResponse().text, args[0]);
      throw error;
    }
  };

  const processInput = async (
    rawInput: string,
    optionOverride?: readonly AssistantDomOption[],
    preservePreviousOptions = false,
    source: AssistantInputSource = "programmatic",
    suppressOptionValues: readonly string[] = [],
  ): Promise<AssistantDialogResponse> => {
    if (destroyed) return supersededResponse();
    if (!rawInput.trim()) {
      return processInputTurn(
        rawInput,
        optionOverride,
        preservePreviousOptions,
        source,
        suppressOptionValues,
      );
    }

    const uiGeneration = ++assistantUiGeneration;
    let stylesReady = false;
    try {
      const pendingStyles = ensureFeatureStyles(options.document);
      if (pendingStyles) await pendingStyles;
      if (destroyed || uiGeneration !== assistantUiGeneration)
        return supersededResponse();
      stylesReady = true;
      dispatchAssistantUiState(options.document, "loading");
      const response = await processInputTurn(
        rawInput,
        optionOverride,
        preservePreviousOptions,
        source,
        suppressOptionValues,
      );
      if (!destroyed && uiGeneration === assistantUiGeneration) {
        dispatchAssistantUiState(
          options.document,
          response.metadata?.state === "superseded"
            ? "idle"
            : response.metadata?.domain === "assistant_runtime" &&
                response.metadata.state === "error"
              ? "error"
              : "success",
        );
      }
      return response;
    } catch (error) {
      if (destroyed || uiGeneration !== assistantUiGeneration)
        return supersededResponse();
      if (stylesReady) {
        dispatchAssistantUiState(options.document, "error");
      }
      throw error;
    }
  };

  const process = (rawInput: string): Promise<AssistantDialogResponse> =>
    processInput(rawInput, undefined, false, "programmatic");

  const Recognition = view
    ? resolveAssistantSpeechRecognitionConstructor(view)
    : null;
  const voiceInput = Recognition
    ? createAssistantBrowserVoiceInput({
        Recognition,
        language: normalizeAssistantVoiceLanguage(
          options.document.documentElement.lang,
        ),
        onResult: (transcript) => {
          // processInput presents failures; the DOM callback owns the rejection.
          void processInput(transcript, undefined, false, "voice").catch(
            () => undefined,
          );
        },
        onError: () => {
          if (destroyed || assistantVoiceUiGeneration !== assistantUiGeneration)
            return;
          dispatchAssistantUiState(options.document, "error");
          appendStandardMessage(
            "assistant",
            voiceInputMessage(
              normalizeAssistantVoiceLanguage(
                options.document.documentElement.lang,
              ),
              "error",
            ),
          );
        },
        onListeningChange: (listening) => {
          if (listening) assistantVoiceUiGeneration = ++assistantUiGeneration;
          voiceButton?.classList.toggle("listening", listening);
          voiceButton?.setAttribute(
            "aria-pressed",
            listening ? "true" : "false",
          );
          const state = assistantListeningUiState(
            listening,
            options.document
              .getElementById("assistant-messages")
              ?.getAttribute("data-assistant-state") ?? null,
          );
          if (state) dispatchAssistantUiState(options.document, state);
        },
      })
    : null;

  const submitInput = (source: "button" | "keyboard"): void => {
    if (destroyed || composerComposing || !(input instanceof HTMLInputElement))
      return;
    const value = input.value;
    if (!value.trim()) return;
    input.value = "";
    const revision = composerRevision;
    const pending = processInput(value, undefined, false, source);
    const generation = assistantUiGeneration;
    const restoreFailedDraft = (): void => {
      if (
        !destroyed &&
        !composerComposing &&
        generation === assistantUiGeneration &&
        revision === composerRevision &&
        input.value === ""
      )
        input.value = value;
    };
    void pending.then((response) => {
      if (isRuntimeErrorResponse(response)) restoreFailedDraft();
    }, restoreFailedDraft);
  };

  const onComposerInput = (): void => {
    composerRevision += 1;
  };
  const onCompositionStart = (): void => {
    composerComposing = true;
    composerRevision += 1;
  };
  const onCompositionEnd = (): void => {
    composerComposing = false;
    composerRevision += 1;
  };

  const onSendClick = (): void => submitInput("button");
  const onInputKeyDown = (event: Event): void => {
    if (!(event instanceof KeyboardEvent) || event.key !== "Enter") return;
    if (event.shiftKey || event.isComposing || composerComposing) return;
    event.preventDefault();
    submitInput("keyboard");
  };
  const onOptionSelected = (event: Event): void => {
    if (legacyMenuRouting || !(event instanceof CustomEvent)) return;
    const detail = event.detail as {
      value?: unknown;
      optionsOverride?: unknown;
      suppressOptionValues?: unknown;
    } | null;
    const value = typeof detail?.value === "string" ? detail.value : "";
    if (!value) return;
    const optionOverride = readOptionOverride(detail?.optionsOverride);
    const suppressOptionValues = Array.isArray(detail?.suppressOptionValues)
      ? detail.suppressOptionValues.filter(
          (candidate): candidate is string => typeof candidate === "string",
        )
      : [];
    void processInput(
      value,
      optionOverride ?? undefined,
      value.trim().toLowerCase() === "ver fotos" && optionOverride === null,
      "option",
      suppressOptionValues,
    ).catch(() => undefined);
  };
  const onVoiceClick = (): void => {
    if (destroyed) return;
    const language = voiceLanguage();
    if (!voiceInput) {
      assistantUiGeneration += 1;
      dispatchAssistantUiState(options.document, "error");
      appendStandardMessage(
        "assistant",
        voiceInputMessage(language, "unsupported"),
      );
      return;
    }
    if (voiceInput.isListening()) {
      voiceInput.stop();
      return;
    }
    voiceInput.setLanguage(language);
    assistantVoiceUiGeneration = ++assistantUiGeneration;
    if (voiceInput.start()) {
      appendStandardMessage(
        "assistant",
        voiceInputMessage(language, "listening"),
      );
    }
  };

  const syncExploreContextualMessage = (placeHint?: string): void => {
    const state = readExploreState();
    const canonicalMessage = options.document.getElementById(
      "assistant-category-results-message",
    );
    if (!(canonicalMessage instanceof HTMLElement)) return;
    const emptyCategory =
      state.stage === "filters" &&
      canonicalMessage.dataset.messageType === "category-flow" &&
      canonicalMessage.dataset.onlyAction === "back-menu"
        ? canonicalMessage.textContent
        : null;
    const contextualState = emptyCategory
      ? "no_results"
      : resolveExploreContextualState(state);
    const locationCount = resolveExploreLocationCount(state);
    if (!contextualState) return;

    const language = normalizeAssistantContextualLanguage(
      options.document.documentElement.lang,
    );
    const category = resolveAssistantContextualCategoryLabel(
      state.category,
      language,
    );
    const place = placeHint ?? state.place;
    const draft = resolveAssistantContextualCopy(
      contextualState,
      {
        category,
        place,
        count: locationCount,
      },
      language,
    );
    const previousState = conversation.snapshot();
    const policy = evaluateConversationPolicy({
      cause: contextualState,
      source: "explore",
      previousState,
    });
    if (!policy.present) return;

    const page = options.document.documentElement.dataset;
    const routeNotice =
      contextualState === "place_selected" &&
      (!page?.destinationId ||
        page.directionsOwner !== page.destinationId ||
        page.destinationSource !== "destination-owner" ||
        page.destinationState === "unavailable")
        ? {
            pt: "Rotas indisponíveis neste destino.",
            en: "Directions are unavailable at this destination.",
            es: "No hay rutas disponibles en este destino.",
            he: "אין מסלולים זמינים ביעד זה.",
          }[language]
        : undefined;
    const exactMessage =
      emptyCategory ||
      (routeNotice && [place, routeNotice].filter(Boolean).join(". ")) ||
      (language === "pt" &&
      contextualState === "results_found" &&
      locationCount === 1
        ? "Encontrei 1 opção. Quer ver os detalhes?"
        : undefined);
    const rendered = exactMessage
      ? {
          message: exactMessage,
          voiceCopy: exactMessage,
          cta: emptyCategory ? null : draft.cta,
        }
      : composeConversationResponse({
          messageKey: contextualState,
          language,
          draft,
          previousState,
          ...(category ? { category } : {}),
          ...(place ? { place } : {}),
          count: locationCount,
        });
    const voiceCopy =
      exactMessage ??
      composeConversationVoice({
        messageKey: contextualState,
        language,
        fallback: rendered.voiceCopy,
        ...(category ? { category } : {}),
        ...(place ? { place } : {}),
        count: locationCount,
      });
    const turn = conversation.transition({
      cause: contextualState,
      messageKey: contextualState,
      renderedText: rendered.message,
      voiceText: voiceCopy,
      source: "explore",
      ...(category ? { category } : {}),
      ...(place ? { place } : {}),
      resultCount: locationCount,
      journey: "explore",
      journeyStep: state.stage,
      priority: policy.priority,
    });

    canonicalMessage.dataset.contextualState = contextualState;
    canonicalMessage.dataset.conversationTurnId = turn.id;
    if (turn.previousTurnId) {
      canonicalMessage.dataset.previousConversationTurnId = turn.previousTurnId;
    } else {
      delete canonicalMessage.dataset.previousConversationTurnId;
    }
    canonicalMessage.dataset.conversationCause = turn.cause;
    canonicalMessage.dataset.conversationMessageKey = turn.messageKey;
    canonicalMessage.dataset.conversationPriority = turn.priority;
    if (rendered.cta) canonicalMessage.dataset.contextualCta = rendered.cta;
    else delete canonicalMessage.dataset.contextualCta;
    canonicalMessage.dataset.contextualVoiceCopy = voiceCopy;

    const isPlainCategoryFlow =
      canonicalMessage.dataset.messageType === "category-flow" &&
      canonicalMessage.dataset.preserveContent !== "true";
    if (emptyCategory || isPlainCategoryFlow) {
      canonicalMessage.textContent = rendered.message;
      return;
    }

    // Rich Explore presenters remain the single visual authority. Contextual
    // copy is projected as a bounded submessage inside the existing presenter
    // instead of creating a competing assistant message node.
    let contextualCopy = canonicalMessage.querySelector<HTMLElement>(
      ":scope > .md-assistant-contextual-copy",
    );
    if (!contextualCopy) {
      contextualCopy = options.document.createElement("span");
      contextualCopy.className = "md-assistant-contextual-copy";
      canonicalMessage.appendChild(contextualCopy);
    }
    // Only this selection turn owns the localized unavailable-route notice.
    if (routeNotice) contextualCopy.dataset.walkingUnavailableTurn = turn.id;
    else delete contextualCopy.dataset.walkingUnavailableTurn;
    contextualCopy.textContent = rendered.message;
  };

  const syncExplorePresentation = (placeHint?: string): void => {
    syncExploreContext(placeHint);
    syncExploreContextualMessage(placeHint);
  };

  const scheduleExploreContextSync = (event: Event): void => {
    const target = event.target;
    const button =
      target instanceof Element
        ? target.closest<HTMLButtonElement>(
            "[data-explore-category], .assistant-flow-option",
          )
        : null;
    const placeHint = button?.dataset.locationName;
    if (!button && event.type !== "morro:assistant-option-selected") return;
    queueMicrotask(() => syncExplorePresentation(placeHint));
  };

  const onExploreEscape = (event: Event): void => {
    if (!(event instanceof KeyboardEvent) || event.key !== "Escape") return;
    queueMicrotask(() => syncExploreContext());
  };
  const onExploreStateChanged = (): void => syncExplorePresentation();

  sendButton?.addEventListener("click", onSendClick);
  input?.addEventListener("keydown", onInputKeyDown);
  input?.addEventListener("input", onComposerInput);
  input?.addEventListener("compositionstart", onCompositionStart);
  input?.addEventListener("compositionend", onCompositionEnd);
  voiceButton?.setAttribute("aria-pressed", "false");
  voiceButton?.addEventListener("click", onVoiceClick);
  if (options.explore) {
    options.document.addEventListener(
      "morro:explore-state-changed",
      onExploreStateChanged,
    );
  } else {
    options.document.addEventListener(
      "morro:assistant-option-selected",
      scheduleExploreContextSync,
      true,
    );
    options.document.addEventListener(
      "click",
      scheduleExploreContextSync,
      true,
    );
    options.document.addEventListener("keydown", onExploreEscape, true);
  }
  options.document.addEventListener(
    "morro:assistant-option-selected",
    onOptionSelected,
  );
  options.document.addEventListener(
    "morro:assistant-place-details-presented",
    onPlaceDetailsPresented,
  );
  syncExploreContext();

  return Object.freeze({
    process,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      requestGeneration += 1;
      releaseLanguageObservers();
      view?.removeEventListener("navigationStarted", onNavigationStarted);
      view?.removeEventListener(
        "navigationStatusChanged",
        onNavigationStatusChanged,
      );
      view?.removeEventListener("navigationEnded", onNavigationEnded);
      sendButton?.removeEventListener("click", onSendClick);
      input?.removeEventListener("keydown", onInputKeyDown);
      input?.removeEventListener("input", onComposerInput);
      input?.removeEventListener("compositionstart", onCompositionStart);
      input?.removeEventListener("compositionend", onCompositionEnd);
      voiceButton?.removeEventListener("click", onVoiceClick);
      if (options.explore) {
        options.document.removeEventListener(
          "morro:explore-state-changed",
          onExploreStateChanged,
        );
      } else {
        options.document.removeEventListener(
          "morro:assistant-option-selected",
          scheduleExploreContextSync,
          true,
        );
        options.document.removeEventListener(
          "click",
          scheduleExploreContextSync,
          true,
        );
        options.document.removeEventListener("keydown", onExploreEscape, true);
      }
      options.document.removeEventListener(
        "morro:assistant-option-selected",
        onOptionSelected,
      );
      options.document.removeEventListener(
        "morro:assistant-place-details-presented",
        onPlaceDetailsPresented,
      );
      contextualMessaging.destroy();
      voiceSettings.destroy();
      voiceInput?.destroy();
      voice?.destroy();
      try {
        context.flush();
      } finally {
        context.invalidate();
        profile.invalidate();
      }
    },
  });
}
