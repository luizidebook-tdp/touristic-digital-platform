import { destinationPagePresentation } from "../destinations/destination-page.js";
import {
  normalizeTourLocale,
  type TourLocale,
} from "../config/tour-localization.js";

export type ShellPresentationLocale = TourLocale;

export type AssistantCategoryKey =
  | "beaches"
  | "restaurants"
  | "hotels"
  | "shops"
  | "transport"
  | "attractions"
  | "tours"
  | "nightlife"
  | "emergencies"
  | "help";

export type V1ShellTranslationKey =
  | "welcome_message"
  | "assistant_welcome_message"
  | "ask_first_time"
  | "site_interactive_map_label"
  | "submenu_title_explore_places"
  | "submenu_close"
  | "assistant_minimize"
  | "assistant_region_label"
  | "assistant_conversation_label"
  | "assistant_input_placeholder"
  | "assistant_input_label"
  | "assistant_send_label"
  | "assistant_voice_label"
  | "assistant_settings_label"
  | "settings_close"
  | "navigation_continue_straight"
  | "navigation_minimize"
  | "navigation_distance_label"
  | "navigation_time_label"
  | "map_loading_morro_digital"
  | "navigation_stop"
  | "map_globe_toggle_title"
  | "settings_voice"
  | "settings_voice_speed"
  | "settings_language";

export interface ShellPresentationCopy {
  readonly legacy: Readonly<Record<V1ShellTranslationKey, string>>;
  readonly mapRegionLabel: string;
  readonly voiceSettingsCloseLabel: string;
  readonly voicePreferencesSaved: string;
  readonly voiceAutomatic: string;
  readonly voiceDefaultSuffix: string;
  readonly assistantCategoryLabels: Readonly<
    Record<AssistantCategoryKey, string>
  >;
}

const COPY: Readonly<Record<ShellPresentationLocale, ShellPresentationCopy>> =
  Object.freeze({
    "pt-BR": Object.freeze({
      legacy: Object.freeze({
        welcome_message:
          "👋 Olá! Sou o assistente virtual do Morro Digital. Como posso ajudar você hoje?",
        assistant_welcome_message:
          "Bem-vindo ao Morro Digital!\nPosso ajudar você a encontrar praias, passeios, restaurantes e experiências.",
        ask_first_time:
          "É a sua primeira vez em Morro de São Paulo? Posso te mostrar os melhores lugares para visitar.",
        site_interactive_map_label: "Mapa interativo",
        submenu_title_explore_places: "Explorar locais",
        submenu_close: "Fechar menu",
        assistant_minimize: "Minimizar assistente",
        assistant_region_label: "Assistente do Morro Digital",
        assistant_conversation_label: "Conversa com o assistente",
        assistant_input_placeholder: "Pergunte ao Morro Digital...",
        assistant_input_label: "Mensagem para o assistente",
        assistant_send_label: "Enviar mensagem",
        assistant_voice_label: "Fale comigo",
        assistant_settings_label: "Configurações do assistente",
        settings_close: "Fechar",
        navigation_continue_straight: "Siga em frente",
        navigation_minimize: "Minimizar instruções de navegação",
        navigation_distance_label: "Distância",
        navigation_time_label: "Tempo",
        map_loading_morro_digital: "Carregando Morro Digital...",
        navigation_stop: "Parar navegação",
        map_globe_toggle_title: "Alternar visão global do mapa",
        settings_voice: "Voz",
        settings_voice_speed: "Velocidade da voz",
        settings_language: "Idioma",
      }),
      mapRegionLabel: "Mapa interativo de Morro de São Paulo",
      voiceSettingsCloseLabel: "Fechar configurações de voz",
      voicePreferencesSaved: "As preferências são salvas neste navegador.",
      voiceAutomatic: "Automática",
      voiceDefaultSuffix: "padrão",
      assistantCategoryLabels: Object.freeze({
        beaches: "Praias",
        restaurants: "Restaurantes",
        hotels: "Hotéis",
        shops: "Lojas",
        transport: "Transporte",
        attractions: "Atrações",
        tours: "Tours",
        nightlife: "Vida Noturna",
        emergencies: "Emergências",
        help: "Ajuda",
      }),
    }),
    en: Object.freeze({
      legacy: Object.freeze({
        welcome_message:
          "👋 Hello! I'm the Morro Digital virtual assistant. How can I help you today?",
        assistant_welcome_message:
          "Welcome to Morro Digital!\nI can help you find beaches, tours, restaurants and experiences.",
        ask_first_time:
          "Is this your first time in Morro de São Paulo? I can show you the best places to visit.",
        site_interactive_map_label: "Interactive map",
        submenu_title_explore_places: "Explore places",
        submenu_close: "Close menu",
        assistant_minimize: "Minimize assistant",
        assistant_region_label: "Morro Digital assistant",
        assistant_conversation_label: "Conversation with the assistant",
        assistant_input_placeholder: "Type your question...",
        assistant_input_label: "Message to the assistant",
        assistant_send_label: "Send message",
        assistant_voice_label: "Talk to me",
        assistant_settings_label: "Assistant settings",
        settings_close: "Close",
        navigation_continue_straight: "Continue straight",
        navigation_minimize: "Minimize navigation instructions",
        navigation_distance_label: "Distance",
        navigation_time_label: "Time",
        map_loading_morro_digital: "Loading Morro Digital...",
        navigation_stop: "Stop navigation",
        map_globe_toggle_title: "Toggle global map view",
        settings_voice: "Assistant Voice",
        settings_voice_speed: "Speech Speed",
        settings_language: "Assistant Language",
      }),
      mapRegionLabel: "Interactive map of Morro de São Paulo",
      voiceSettingsCloseLabel: "Close voice settings",
      voicePreferencesSaved: "Preferences are saved in this browser.",
      voiceAutomatic: "Automatic",
      voiceDefaultSuffix: "default",
      assistantCategoryLabels: Object.freeze({
        beaches: "Beaches",
        restaurants: "Restaurants",
        hotels: "Hotels",
        shops: "Shops",
        transport: "Transport",
        attractions: "Attractions",
        tours: "Tours",
        nightlife: "Nightlife",
        emergencies: "Emergencies",
        help: "Help",
      }),
    }),
    es: Object.freeze({
      legacy: Object.freeze({
        welcome_message:
          "👋 ¡Hola! Soy el asistente virtual de Morro Digital. ¿Cómo puedo ayudarte hoy?",
        assistant_welcome_message:
          "¡Bienvenido a Morro Digital!\nPuedo ayudarte a encontrar playas, paseos, restaurantes y experiencias.",
        ask_first_time:
          "¿Es tu primera vez en Morro de São Paulo? Puedo mostrarte los mejores lugares para visitar.",
        site_interactive_map_label: "Mapa interactivo",
        submenu_title_explore_places: "Explorar lugares",
        submenu_close: "Cerrar menú",
        assistant_minimize: "Minimizar asistente",
        assistant_region_label: "Asistente de Morro Digital",
        assistant_conversation_label: "Conversación con el asistente",
        assistant_input_placeholder: "Escribe tu pregunta...",
        assistant_input_label: "Mensaje para el asistente",
        assistant_send_label: "Enviar mensaje",
        assistant_voice_label: "Háblame",
        assistant_settings_label: "Configuraciones del asistente",
        settings_close: "Cerrar",
        navigation_continue_straight: "Continúa recto",
        navigation_minimize: "Minimizar instrucciones de navegación",
        navigation_distance_label: "Distancia",
        navigation_time_label: "Tiempo",
        map_loading_morro_digital: "Cargando Morro Digital...",
        navigation_stop: "Detener navegación",
        map_globe_toggle_title: "Alternar vista global del mapa",
        settings_voice: "Voz del Asistente",
        settings_voice_speed: "Velocidad del Habla",
        settings_language: "Idioma del Asistente",
      }),
      mapRegionLabel: "Mapa interactivo de Morro de São Paulo",
      voiceSettingsCloseLabel: "Cerrar configuración de voz",
      voicePreferencesSaved: "Las preferencias se guardan en este navegador.",
      voiceAutomatic: "Automática",
      voiceDefaultSuffix: "predeterminada",
      assistantCategoryLabels: Object.freeze({
        beaches: "Playas",
        restaurants: "Restaurantes",
        hotels: "Hoteles",
        shops: "Tiendas",
        transport: "Transporte",
        attractions: "Atracciones",
        tours: "Tours",
        nightlife: "Vida nocturna",
        emergencies: "Emergencias",
        help: "Ayuda",
      }),
    }),
    he: Object.freeze({
      legacy: Object.freeze({
        welcome_message:
          "👋 שלום! אני העוזר הווירטואלי של מורו דיגיטל. איך אוכל לעזור לך היום?",
        assistant_welcome_message:
          "ברוכים הבאים ל-Morro Digital!\nאפשר לעזור לכם למצוא חופים, סיורים, מסעדות וחוויות.",
        ask_first_time:
          "האם זו הפעם הראשונה שלך במורו דה סאו פאולו? אני יכול להראות לך את המקומות הטובים ביותר לבקר.",
        site_interactive_map_label: "מפה אינטראקטיבית",
        submenu_title_explore_places: "חקר מקומות",
        submenu_close: "סגור תפריט",
        assistant_minimize: "מזעור העוזר",
        assistant_region_label: "העוזר של Morro Digital",
        assistant_conversation_label: "שיחה עם העוזר",
        assistant_input_placeholder: "הקלד את שאלתך...",
        assistant_input_label: "הודעה לעוזר",
        assistant_send_label: "שלח הודעה",
        assistant_voice_label: "דברו איתי",
        assistant_settings_label: "הגדרות העוזר",
        settings_close: "סגור",
        navigation_continue_straight: "המשך ישר",
        navigation_minimize: "מזעור הוראות ניווט",
        navigation_distance_label: "מרחק",
        navigation_time_label: "זמן",
        map_loading_morro_digital: "טוען את Morro Digital...",
        navigation_stop: "עצור ניווט",
        map_globe_toggle_title: "החלף לתצוגה גלובלית של המפה",
        settings_voice: "קול העוזר",
        settings_voice_speed: "מהירות דיבור",
        settings_language: "שפת העוזר",
      }),
      mapRegionLabel: "מפה אינטראקטיבית של Morro de São Paulo",
      voiceSettingsCloseLabel: "סגור הגדרות קול",
      voicePreferencesSaved: "ההעדפות נשמרות בדפדפן הזה.",
      voiceAutomatic: "אוטומטי",
      voiceDefaultSuffix: "ברירת מחדל",
      assistantCategoryLabels: Object.freeze({
        beaches: "חופים",
        restaurants: "מסעדות",
        hotels: "מלונות",
        shops: "חנויות",
        transport: "תחבורה",
        attractions: "אטרקציות",
        tours: "סיורים",
        nightlife: "חיי לילה",
        emergencies: "חירום",
        help: "עזרה",
      }),
    }),
  });

export function shellPresentationLocale(
  locale?: string | null,
): ShellPresentationLocale {
  return normalizeTourLocale(locale);
}

export function getShellPresentationCopy(
  locale?: string | null,
): ShellPresentationCopy {
  return COPY[shellPresentationLocale(locale)];
}

// Presentation only. The governed entry resolves the owner before mounting.
// Never use DOM values as display text, API scope or authorization.
export function shellDestination(document: Document) {
  const page = document.documentElement.dataset;
  const presentation = destinationPagePresentation(document);
  if (
    presentation &&
    (page?.destinationId !== presentation.destinationId ||
      page.destinationTheme !== presentation.themeKey ||
      page.destinationSource !== presentation.source)
  )
    throw new Error("SHELL_DESTINATION_UNAVAILABLE");
  if (!page) return;
  if (
    presentation?.themeKey === "governed" &&
    presentation.source === "destination-owner" &&
    page.destinationState !== "unavailable"
  ) {
    const { destinationId: id, name } = presentation;
    if (
      id.length <= 120 &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) &&
      name.trim()
    )
      return { id, place: name, brand: name };
  }
  if (
    page.destinationId === "itacare" &&
    page.destinationSource === "destination-owner" &&
    page.destinationTheme === "itacare" &&
    page.destinationState !== "unavailable"
  ) {
    return { id: "itacare", place: "Itacaré", brand: "Itacaré Digital" };
  }
  if (
    page.destinationState === "unavailable" ||
    (page.destinationTheme && page.destinationTheme !== "morro") ||
    (page.destinationId && page.destinationId !== "morro-de-sao-paulo")
  ) {
    throw new Error("SHELL_DESTINATION_UNAVAILABLE");
  }
}

function destinationPresentation(
  copy: ShellPresentationCopy,
  { place, brand }: NonNullable<ReturnType<typeof shellDestination>>,
): ShellPresentationCopy {
  const localize = (value: string) =>
    value.replace(
      /Morro de São Paulo|מורו דה סאו פאולו|Morro Digital|מורו דיגיטל/gu,
      (label) =>
        label === "Morro Digital" || label === "מורו דיגיטל" ? brand : place,
    );
  const legacy = { ...copy.legacy };
  for (const key of Object.keys(legacy) as V1ShellTranslationKey[]) {
    legacy[key] = localize(legacy[key]);
  }
  return { ...copy, legacy, mapRegionLabel: localize(copy.mapRegionLabel) };
}

function legacyText(
  copy: ShellPresentationCopy,
  key: string | null,
): string | undefined {
  if (!key || !Object.hasOwn(copy.legacy, key)) return undefined;
  return copy.legacy[key as V1ShellTranslationKey];
}

function setLeadingText(element: Element | null, text: string): void {
  if (!element) return;
  const textNode = Array.from(element.childNodes).find(
    (node) => node.nodeType === 3,
  );
  if (textNode) textNode.textContent = `${text} `;
  else element.prepend(`${text} `);
}

function isRuntimeOwnedNavigationText(element: HTMLElement): boolean {
  if (element.id !== "instruction-main") return false;
  const banner = element.closest("#instruction-banner");
  return banner instanceof HTMLElement && !banner.classList.contains("hidden");
}

/**
 * Restores the V1 generic presentation-i18n contract for the shell while
 * preserving all canonical action values, IDs and event wiring. Dynamic
 * navigation guidance keeps ownership of its active instruction text.
 */
export function applyV1ShellPresentation(
  document: Document,
  locale = document.documentElement.lang,
): void {
  const resolvedLocale = shellPresentationLocale(locale);
  const base = getShellPresentationCopy(resolvedLocale);
  const destination = shellDestination(document);
  const copy = destination ? destinationPresentation(base, destination) : base;
  document.documentElement.dir = resolvedLocale === "he" ? "rtl" : "ltr";

  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((element) => {
    if (isRuntimeOwnedNavigationText(element)) return;
    const text = legacyText(copy, element.getAttribute("data-i18n"));
    if (text) element.textContent = text;
  });

  document
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "[data-i18n-placeholder]",
    )
    .forEach((element) => {
      const text = legacyText(
        copy,
        element.getAttribute("data-i18n-placeholder"),
      );
      if (text) element.placeholder = text;
    });

  document
    .querySelectorAll<HTMLElement>("[data-i18n-title]")
    .forEach((element) => {
      const text = legacyText(copy, element.getAttribute("data-i18n-title"));
      if (text) element.title = text;
    });

  document
    .querySelectorAll<HTMLElement>("[data-i18n-aria]")
    .forEach((element) => {
      const text = legacyText(copy, element.getAttribute("data-i18n-aria"));
      if (text) element.setAttribute("aria-label", text);
    });

  document
    .querySelectorAll<HTMLElement>("[data-assistant-category]")
    .forEach((element) => {
      const key = element.dataset.assistantCategory as
        AssistantCategoryKey | undefined;
      if (!key || !Object.hasOwn(copy.assistantCategoryLabels, key)) return;
      const label = copy.assistantCategoryLabels[key];
      const labelNode = element.querySelector<HTMLElement>(
        ".md-assistant-category-label",
      );
      if (labelNode) labelNode.textContent = label;
      element.setAttribute("aria-label", label);
    });

  document
    .getElementById("assistant-category-rail")
    ?.setAttribute(
      "aria-label",
      resolvedLocale === "pt-BR"
        ? "Categorias do assistente"
        : resolvedLocale === "es"
          ? "Categorías del asistente"
          : resolvedLocale === "he"
            ? "קטגוריות העוזר"
            : "Assistant categories",
    );

  document
    .getElementById("map")
    ?.setAttribute("aria-label", copy.mapRegionLabel);

  const globeButton = document.getElementById("toggle-globe-view");
  const globalViewLabel = copy.legacy.map_globe_toggle_title;
  if (globeButton) {
    globeButton.setAttribute("title", globalViewLabel);
    globeButton.setAttribute("aria-label", globalViewLabel);
    const tooltip = globeButton.querySelector<HTMLElement>(".control-tooltip");
    if (tooltip) tooltip.textContent = globalViewLabel;
  }

  const voiceTitle = document.getElementById("assistantVoiceSettingsTitle");
  if (voiceTitle) voiceTitle.textContent = copy.legacy.settings_voice;
  document
    .getElementById("assistantVoiceSettingsClose")
    ?.setAttribute("aria-label", copy.voiceSettingsCloseLabel);

  const voiceEnabledLabel = document.querySelector(
    ".assistant-voice-settings-row > span",
  );
  if (voiceEnabledLabel)
    voiceEnabledLabel.textContent = copy.legacy.settings_voice;

  const voiceSelectLabel = document.querySelector(
    'label[for="assistantVoiceSelect"] > span',
  );
  if (voiceSelectLabel)
    voiceSelectLabel.textContent = copy.legacy.settings_voice;

  setLeadingText(
    document.querySelector('label[for="assistantVoiceSpeed"] > span'),
    copy.legacy.settings_voice_speed,
  );

  const voiceLanguageLabel = document.querySelector(
    'label[for="assistantVoiceLanguage"] > span',
  );
  if (voiceLanguageLabel)
    voiceLanguageLabel.textContent = copy.legacy.settings_language;

  const support = document.querySelector<HTMLElement>(
    ".assistant-voice-settings-support",
  );
  if (support) support.textContent = copy.voicePreferencesSaved;
}
