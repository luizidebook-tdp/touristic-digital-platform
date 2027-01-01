import type {
  editorialPlaces,
  sourceReportedOsmPlaces,
} from "../map/editorial-place-presentation.js";
import { resolveExplorePlaceIdentity } from "../map/explore-canonical-identity.js";
import { createFeatureStyleGate } from "../map/feature-styles.js";
import {
  createManualPlaceSearch,
  manualSearchResultLabel,
  type ManualSearchSnapshot,
} from "./manual-place-search.js";
import { getMorroDigitalApplication } from "../main.js";
import { readSavedPlaces } from "@touristic/assistant";
const ASSISTANT_CLOSE_REQUEST_EVENT = "morro:assistant-close-request";
const EXPLORE_CHANGED = "morro:explore-state-changed";
const EXPLORE_RESET_REQUEST_EVENT = "morro:explore-reset-requested";

type HomeLocale = "pt" | "en" | "es" | "he";

interface HomeCopy {
  readonly explore: string;
  readonly tours: string;
  readonly saved: string;
  readonly itineraries: string;
  readonly promotions: string;
  readonly cart: string;
  readonly promotionsUnavailable: string;
  readonly cartUnavailable: string;
  readonly backToMap: string;
  readonly unavailable: string;
  readonly tickets: string;
  readonly profile: string;
  readonly profileEyebrow: string;
  readonly profileTitle: string;
  readonly profileDescription: string;
  readonly assistantSettings: string;
  readonly privacy: string;
  readonly profilePreferences: string;
  readonly profileQuickActions: string;
  readonly profileExpandedNote: string;
  readonly expandProfile: string;
  readonly collapseProfile: string;
  readonly closeProfile: string;
}

const COPY: Readonly<Record<HomeLocale, HomeCopy>> = Object.freeze({
  pt: Object.freeze({
    explore: "Mapa",
    tours: "Buscar",
    saved: "Roteiro",
    itineraries: "Roteiros",
    promotions: "Promoções",
    cart: "Carrinho",
    promotionsUnavailable:
      "As promoções ainda não estão disponíveis neste destino. Explore os locais para consultar ofertas publicadas.",
    cartUnavailable:
      "O carrinho ainda não está disponível. Nenhuma compra é iniciada aqui.",
    backToMap: "Voltar ao mapa",
    unavailable: "Indisponível no momento.",
    tickets: "Reservas",
    profile: "Perfil",
    profileEyebrow: "Morro Digital",
    profileTitle: "Perfil e preferências",
    profileDescription: "Ajuste sua experiência sem tirar o mapa de cena.",
    assistantSettings: "Configurações do assistente",
    privacy: "Privacidade e LGPD",
    profilePreferences: "Preferências",
    profileQuickActions: "Atalhos do perfil",
    profileExpandedNote:
      "Idioma, voz e privacidade continuam acessíveis sem tirar você do mapa.",
    expandProfile: "Expandir perfil",
    collapseProfile: "Recolher perfil",
    closeProfile: "Fechar perfil",
  }),
  en: Object.freeze({
    explore: "Map",
    tours: "Search",
    saved: "Itinerary",
    itineraries: "Itineraries",
    promotions: "Promotions",
    cart: "Cart",
    promotionsUnavailable:
      "Promotions aren’t available at this destination yet. Explore places to see published offers.",
    cartUnavailable:
      "The cart isn’t available yet. You can’t start a purchase here.",
    backToMap: "Back to map",
    unavailable: "Currently unavailable.",
    tickets: "Bookings",
    profile: "Profile",
    profileEyebrow: "Morro Digital",
    profileTitle: "Profile and preferences",
    profileDescription:
      "Adjust your experience without taking the map out of view.",
    assistantSettings: "Assistant settings",
    privacy: "Privacy and LGPD",
    profilePreferences: "Preferences",
    profileQuickActions: "Profile shortcuts",
    profileExpandedNote:
      "Language, voice and privacy stay accessible without taking you away from the map.",
    expandProfile: "Expand profile",
    collapseProfile: "Collapse profile",
    closeProfile: "Close profile",
  }),
  es: Object.freeze({
    explore: "Mapa",
    tours: "Buscar",
    saved: "Itinerario",
    itineraries: "Itinerarios",
    promotions: "Promociones",
    cart: "Carrito",
    promotionsUnavailable:
      "Las promociones aún no están disponibles en este destino. Explora los lugares para consultar las ofertas publicadas.",
    cartUnavailable:
      "El carrito aún no está disponible. Aquí no se inicia ninguna compra.",
    backToMap: "Volver al mapa",
    unavailable: "No disponible por el momento.",
    tickets: "Reservas",
    profile: "Perfil",
    profileEyebrow: "Morro Digital",
    profileTitle: "Perfil y preferencias",
    profileDescription: "Ajusta tu experiencia sin quitar el mapa de escena.",
    assistantSettings: "Configuración del asistente",
    privacy: "Privacidad y LGPD",
    profilePreferences: "Preferencias",
    profileQuickActions: "Atajos del perfil",
    profileExpandedNote:
      "Idioma, voz y privacidad siguen accesibles sin sacarte del mapa.",
    expandProfile: "Expandir perfil",
    collapseProfile: "Contraer perfil",
    closeProfile: "Cerrar perfil",
  }),
  he: Object.freeze({
    explore: "מפה",
    tours: "חיפוש",
    saved: "מסלול",
    itineraries: "מסלולים",
    promotions: "מבצעים",
    cart: "עגלת קניות",
    promotionsUnavailable:
      "מבצעים עדיין לא זמינים ביעד הזה. אפשר לעיין במקומות כדי לראות הצעות שפורסמו.",
    cartUnavailable: "עגלת הקניות עדיין לא זמינה. אי אפשר להתחיל רכישה כאן.",
    backToMap: "חזרה למפה",
    unavailable: "לא זמין כרגע.",
    tickets: "הזמנות",
    profile: "פרופיל",
    profileEyebrow: "Morro Digital",
    profileTitle: "פרופיל והעדפות",
    profileDescription: "אפשר להתאים את החוויה בלי להסתיר את המפה.",
    assistantSettings: "הגדרות העוזר",
    privacy: "פרטיות ו-LGPD",
    profilePreferences: "העדפות",
    profileQuickActions: "קיצורי דרך בפרופיל",
    profileExpandedNote:
      "שפה, קול ופרטיות נשארים נגישים בלי להוציא אותך מהמפה.",
    expandProfile: "הרחבת הפרופיל",
    collapseProfile: "כיווץ הפרופיל",
    closeProfile: "סגירת הפרופיל",
  }),
});

const MANUAL_COPY = {
  pt: [
    "Buscar lugares",
    "Nome do lugar",
    "Todas as categorias",
    "Praias",
    "Restaurantes",
    "Passeios",
    "Buscar",
    "Fechar",
    "Buscando…",
    "Catálogo publicado",
    "Catálogo local; serviço indisponível. Dados podem estar desatualizados.",
    "Nenhum lugar encontrado.",
    "Salvos neste dispositivo",
    "Nenhum favorito neste dispositivo.",
    "Mapa indisponível. Tente novamente após carregar o mapa.",
    "Não foi possível ler os salvos deste dispositivo.",
    "Roteiro local neste navegador, sem sincronização.",
    "Anterior",
    "Próxima",
    "Resultados do mapa",
    "Criar roteiro com",
    "Adicionar",
    "Subir",
    "Descer",
    "Remover",
    "Não foi possível atualizar o roteiro. Reabra a aba.",
    "Hotéis",
  ],
  en: [
    "Find places",
    "Place name",
    "All categories",
    "Beaches",
    "Restaurants",
    "Tours",
    "Search",
    "Close",
    "Searching…",
    "Published catalog",
    "Local catalog; service unavailable. Data may be outdated.",
    "No places found.",
    "Saved on this device",
    "No favorites on this device.",
    "Map unavailable. Try again after the map loads.",
    "Could not read saved places on this device.",
    "Local itinerary in this browser only. No sync.",
    "Previous",
    "Next",
    "Map results",
    "Create itinerary with",
    "Add",
    "Move up",
    "Move down",
    "Remove",
    "Could not update itinerary. Reopen the tab.",
    "Hotels",
  ],
  es: [
    "Buscar lugares",
    "Nombre del lugar",
    "Todas las categorías",
    "Playas",
    "Restaurantes",
    "Paseos",
    "Buscar",
    "Cerrar",
    "Buscando…",
    "Catálogo publicado",
    "Catálogo local; servicio no disponible. Los datos pueden estar desactualizados.",
    "No se encontraron lugares.",
    "Guardados en este dispositivo",
    "No hay favoritos en este dispositivo.",
    "Mapa no disponible. Inténtalo cuando cargue el mapa.",
    "No se pudieron leer los guardados del dispositivo.",
    "Itinerario local en este navegador, sin sincronización.",
    "Anterior",
    "Siguiente",
    "Resultados del mapa",
    "Crear itinerario con",
    "Añadir",
    "Subir",
    "Bajar",
    "Quitar",
    "No se pudo actualizar el itinerario. Abre la pestaña de nuevo.",
    "Hoteles",
  ],
  he: [
    "חיפוש מקומות",
    "שם המקום",
    "כל הקטגוריות",
    "חופים",
    "מסעדות",
    "סיורים",
    "חיפוש",
    "סגירה",
    "מחפש…",
    "קטלוג מפורסם",
    "קטלוג מקומי; השירות אינו זמין. הנתונים עשויים להיות לא עדכניים.",
    "לא נמצאו מקומות.",
    "שמורים במכשיר זה",
    "אין מועדפים במכשיר זה.",
    "המפה אינה זמינה. נסו שוב לאחר טעינת המפה.",
    "לא ניתן לקרוא מקומות שמורים במכשיר זה.",
    "מסלול מקומי בדפדפן זה בלבד, ללא סנכרון.",
    "הקודם",
    "הבא",
    "תוצאות מהמפה",
    "יצירת מסלול עם",
    "הוספה",
    "הזזה למעלה",
    "הזזה למטה",
    "הסרה",
    "לא ניתן לעדכן את המסלול. יש לפתוח מחדש את הלשונית.",
    "מלונות",
  ],
} as const;

export function savedPlaceVisible(
  place: { name: string; placeId?: string; destinationId?: string },
  page: DOMStringMap,
): boolean {
  if (typeof place.name !== "string" || !place.name.trim()) return false;
  if (place.placeId === undefined && place.destinationId === undefined) {
    return (
      page.destinationTheme === "morro" &&
      page.destinationId === "morro-de-sao-paulo"
    );
  }
  return (
    typeof place.placeId === "string" &&
    Boolean(place.placeId.trim()) &&
    Boolean(page.destinationId) &&
    place.destinationId === page.destinationId
  );
}

export interface HomeDiscoverNavigationOptions {
  readonly document: Document;
  readonly openPrivacyPreferences: () => void;
  readonly searchPlaces?: ReturnType<typeof createManualPlaceSearch>;
}

type Editorial = NonNullable<ReturnType<typeof editorialPlaces>>;
type SourceReported = NonNullable<ReturnType<typeof sourceReportedOsmPlaces>>;
export interface HomeDiscoverNavigationController {
  setEditorial(catalog: Editorial | null): (key: string) => void;
  setSourceReported(
    catalog: SourceReported | null,
    verifiedSources?: ReadonlySet<string>,
  ): (key: string) => void;
  closeProfile(): void;
  destroy(): void;
}

function normalizeLocale(locale: string): HomeLocale {
  const value = locale.trim().toLowerCase();
  if (value.startsWith("en")) return "en";
  if (value.startsWith("es")) return "es";
  if (value.startsWith("he") || value.startsWith("iw")) return "he";
  return "pt";
}

function dispatch(document: Document, type: string, detail?: unknown): void {
  if (detail === undefined) {
    document.dispatchEvent(new Event(type));
    return;
  }
  document.dispatchEvent(new CustomEvent(type, { detail }));
}

export function installHomeDiscoverNavigation({
  document,
  openPrivacyPreferences,
  searchPlaces = createManualPlaceSearch(),
}: HomeDiscoverNavigationOptions): HomeDiscoverNavigationController {
  const nav = document.getElementById("home-bottom-navigation");
  const profilePanel = document.getElementById("home-profile-panel");
  const profileButton = document.getElementById(
    "home-profile-button",
  ) as HTMLButtonElement | null;
  const profileClose = document.getElementById(
    "home-profile-close",
  ) as HTMLButtonElement | null;
  const profileExpand = document.getElementById(
    "home-profile-expand",
  ) as HTMLButtonElement | null;
  const privacyButton = document.getElementById(
    "home-privacy-button",
  ) as HTMLButtonElement | null;
  const configButton = document.getElementById(
    "configButton",
  ) as HTMLButtonElement | null;
  const categoryRail = document.getElementById("assistant-category-rail");
  const composer = document.getElementById("assistant-input-area");
  const assistantInput = document.getElementById(
    "assistantInput",
  ) as HTMLInputElement | null;
  let destroyed = false;
  const featureStyles = createFeatureStyleGate(document);
  let blurTimer: number | undefined;

  const setActive = (action: string): void => {
    nav
      ?.querySelectorAll<HTMLElement>("[data-home-nav-action]")
      .forEach((item) => {
        const active = item.dataset.homeNavAction === action;
        item.classList.toggle("is-active", active);
        if (active && item.tagName !== "A") {
          item.setAttribute("aria-current", "page");
        } else {
          item.removeAttribute("aria-current");
        }
      });
  };

  const currentCopy = (): HomeCopy =>
    COPY[normalizeLocale(document.documentElement.lang || "pt")];

  const syncProfileExpansionCopy = (): void => {
    if (!profilePanel || !profileExpand) return;
    const expanded = profilePanel.dataset.profileExpanded === "true";
    const copy = currentCopy();
    const label = expanded ? copy.collapseProfile : copy.expandProfile;
    profileExpand.setAttribute("aria-label", label);
    profileExpand.setAttribute("title", label);
  };

  const setProfileExpanded = (expanded: boolean): void => {
    if (!profilePanel || !profileExpand) return;
    profilePanel.dataset.profileExpanded = expanded ? "true" : "false";
    profileExpand.setAttribute("aria-expanded", expanded ? "true" : "false");
    syncProfileExpansionCopy();
  };

  const renderLocale = (): void => {
    const copy = currentCopy();
    document
      .querySelectorAll<HTMLElement>("[data-home-copy]")
      .forEach((element) => {
        const key = element.dataset.homeCopy as keyof HomeCopy | undefined;
        if (key && copy[key]) element.textContent = copy[key];
      });
    document
      .querySelectorAll<HTMLElement>("[data-home-copy-aria]")
      .forEach((element) => {
        const key = element.dataset.homeCopyAria as keyof HomeCopy | undefined;
        if (key && copy[key]) element.setAttribute("aria-label", copy[key]);
      });
    nav?.setAttribute(
      "aria-label",
      normalizeLocale(document.documentElement.lang || "pt") === "pt"
        ? "Navegação principal"
        : copy.explore,
    );
    syncProfileExpansionCopy();
  };

  let returnConversation: (() => void) | undefined;
  let returnFromSearch: (() => void) | undefined;
  const cancelReturn = (): void => {
    returnFromSearch = undefined;
    returnConversation = undefined;
  };
  const restoreConversation = (): void => {
    const restore = returnConversation;
    cancelReturn();
    restore?.();
  };
  const closeProfile = (): void => {
    cancelReturn();
    featureStyles.cancel();
    if (!profilePanel || !profileButton) return;
    setProfileExpanded(false);
    profilePanel.classList.add("hidden");
    profilePanel.setAttribute("aria-hidden", "true");
    profileButton.setAttribute("aria-expanded", "false");
    setActive("explore");
  };

  const dismissProfile = (): void => {
    const restore = returnConversation;
    closeProfile();
    restore?.();
  };

  const showProfile = (): void => {
    if (!profilePanel || !profileButton) return;
    const conversation = document.getElementById("assistant-messages");
    const route = document.defaultView?.location.href;
    const destination = document.documentElement.dataset.destinationId;
    const mode = document.body.dataset.mdMode;
    const wasOpen =
      conversation?.getAttribute("aria-hidden") === "false" &&
      !conversation.classList.contains("hidden") &&
      !conversation.hidden;
    dispatch(document, ASSISTANT_CLOSE_REQUEST_EVENT);
    returnConversation = wasOpen
      ? () => {
          if (
            destroyed ||
            document.defaultView?.location.href !== route ||
            document.documentElement.dataset.destinationId !== destination ||
            document.body.dataset.mdMode !== mode ||
            !manualPanel.hidden ||
            !profilePanel.classList.contains("hidden") ||
            document
              .getElementById("assistantVoiceSettings")
              ?.getAttribute("aria-hidden") === "false" ||
            !conversation.isConnected ||
            !conversation.classList.contains("hidden")
          )
            return;
          dispatch(document, "morro:assistant-open-request", {
            preserveFocus: true,
          });
        }
      : undefined;
    profilePanel.classList.remove("hidden");
    profilePanel.setAttribute("aria-hidden", "false");
    profileButton.setAttribute("aria-expanded", "true");
    setProfileExpanded(false);
    setActive("profile");
    profileClose?.focus();
  };

  const openProfile = (): void =>
    featureStyles.run(() => {
      if (!destroyed) showProfile();
    });

  const toggleProfile = (): void => {
    if (profilePanel?.classList.contains("hidden")) openProfile();
    else dismissProfile();
  };

  const toggleProfileExpansion = (): void => {
    if (!profilePanel) return;
    setProfileExpanded(profilePanel.dataset.profileExpanded !== "true");
  };

  const manualPanel = document.createElement("section");
  manualPanel.id = "home-manual-panel";
  manualPanel.className = "md-home-manual-panel";
  manualPanel.hidden = true;
  manualPanel.setAttribute("aria-labelledby", "home-manual-title");
  document.body.append(manualPanel);
  let searchAbort: AbortController | undefined;
  let releaseEstimate: (() => void) | undefined;
  let manualAction = "tours";
  let manualPanelGeneration = 0;
  let manualOperationSequence = 0;
  let refreshItinerary: (() => void) | undefined;
  let refreshManualLocale: (() => void) | undefined;
  let captureManualDraft: (() => void) | undefined;
  let manualSearchDraft = { query: "", category: "" };
  let manualSearchState:
    | {
        query: string;
        category: string;
        snapshot: ManualSearchSnapshot;
        page: number;
      }
    | undefined;
  const manualCopy = () =>
    MANUAL_COPY[normalizeLocale(document.documentElement.lang || "pt")];
  let editorial: Editorial | null = null;
  let sourceReported: SourceReported | null = null;
  let verifiedSources: ReadonlySet<string> = new Set();
  let showingSource = false;
  let sourceReturnFocus: HTMLElement | null = null;
  let refreshEditorial: (() => void) | undefined;
  let pendingWalk: AbortController | undefined;
  let releaseCamera: ((restore: boolean) => void) | undefined;
  let showingEditorial = false;
  const closeManual = (restoreFocus = false): void => {
    pendingWalk?.abort();
    pendingWalk = undefined;
    releaseEstimate?.();
    releaseEstimate = undefined;
    captureManualDraft?.();
    captureManualDraft = undefined;
    const sourceFocus =
      showingSource || showingEditorial ? sourceReturnFocus : null;
    if (
      showingEditorial ||
      showingSource ||
      (refreshEditorial && (editorial || sourceReported))
    )
      manualPanel.replaceChildren();
    refreshEditorial = undefined;
    showingEditorial = false;
    showingSource = false;
    sourceReturnFocus = null;
    featureStyles.cancel();
    manualPanelGeneration += 1;
    refreshManualLocale = undefined;
    if (refreshItinerary) {
      document.removeEventListener(EXPLORE_CHANGED, refreshItinerary);
      refreshItinerary = undefined;
    }
    searchAbort?.abort();
    const restore = returnFromSearch;
    returnFromSearch = undefined;
    manualPanel.hidden = true;
    // Camera changes can remount the pin while the sheet owns focus.
    // Focus the current instance before the return frame captures its ID.
    const markerId = restoreFocus && sourceFocus?.dataset.markerId;
    const pin =
      markerId &&
      searchDestination === destination() &&
      document.documentElement.dataset.destinationState !== "unavailable"
        ? Array.from(
            document.querySelectorAll<HTMLButtonElement>("[data-marker-id]"),
          ).find(
            (node) =>
              node.dataset.markerId === markerId &&
              node.isConnected &&
              !node.hidden &&
              !node.disabled &&
              node.getAttribute("aria-hidden") !== "true",
          )
        : undefined;
    pin?.focus({ preventScroll: true });
    releaseCamera?.(restoreFocus);
    releaseCamera = undefined;
    if (manualAction === "promotions" || manualAction === "cart") {
      manualPanel.style.maxInlineSize = "";
      manualPanel.style.marginInline = "";
      manualPanel.style.bottom = "";
      manualPanel.style.maxBlockSize = "";
    }
    if (pin) return;
    if (restoreFocus && manualAction === "tours") {
      profileButton?.focus();
      if (document.documentElement.dataset.destinationState !== "unavailable")
        restore?.();
    } else if (restoreFocus)
      nav
        ?.querySelector<HTMLElement>(`[data-home-nav-action="${manualAction}"]`)
        ?.focus();
    if (restoreFocus && sourceFocus?.isConnected && !sourceFocus.hidden)
      sourceFocus.focus();
  };
  const destination = () => document.documentElement.dataset.destinationId;
  let searchDestination = destination();
  const syncSearchDestination = () => {
    if (searchDestination === destination()) return;
    if (
      !manualPanel.hidden &&
      (manualAction === "tours" ||
        manualAction === "saved" ||
        manualAction === "cart" ||
        manualAction === "promotions")
    ) {
      closeManual();
      setActive("explore");
    }
    searchDestination = destination();
    manualSearchDraft = { query: "", category: "" };
    manualSearchState = undefined;
    manualOperationSequence += 1;
  };
  const showManual = (
    action: string,
    editorialKey?: string,
    sourceKey?: string,
  ): void => {
    const restore =
      action === "tours" && !editorialKey && !sourceKey && destination()
        ? returnConversation
        : undefined;
    const sourceFocus =
      (sourceKey || editorialKey) &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeProfile();
    closeManual();
    syncSearchDestination();
    returnFromSearch = restore;
    const panelDestination = searchDestination;
    const panelGeneration = manualPanelGeneration;
    const panelIsCurrent = () =>
      !destroyed &&
      (action !== "tours" || panelDestination === destination()) &&
      panelGeneration === manualPanelGeneration &&
      !manualPanel.hidden;
    manualAction = action;
    setActive(action === "tours" ? "explore" : action);
    let copy = manualCopy();
    manualPanel.replaceChildren();
    const heading = document.createElement("h2");
    heading.id = "home-manual-title";
    heading.textContent = action === "saved" ? copy[12] : copy[0];
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = copy[7];
    close.onclick = () => {
      closeManual(true);
      setActive("explore");
    };
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    let statusText: () => string = () => "";
    const showStatus = (text: () => string): void => {
      statusText = text;
      status.textContent = text();
    };
    refreshManualLocale = () => {
      copy = manualCopy();
      heading.textContent = action === "saved" ? copy[12] : copy[0];
      close.textContent = copy[7];
      status.textContent = statusText();
    };
    const list = document.createElement("ul");
    if (editorialKey || sourceKey) {
      const key = editorialKey || sourceKey!;
      const catalog = editorialKey ? editorial : sourceReported;
      const item = catalog?.select(key);
      const detail = document.createElement("section");
      if (
        !item ||
        item.destinationId !== destination() ||
        (sourceKey && verifiedSources.has(item.sourceReference)) ||
        !catalog?.render(detail, key, true)
      )
        return closeManual();
      const title = detail.querySelector("h2");
      if (!title) return closeManual();
      title.id = heading.id;
      showingEditorial = !!editorialKey;
      showingSource = !!sourceKey;
      sourceReturnFocus = sourceFocus;
      manualPanel.append(close, detail);
      const canRoute = () =>
        document.documentElement.dataset.directionsOwner ===
          item.destinationId &&
        document.documentElement.dataset.destinationSource ===
          "destination-owner" &&
        document.documentElement.dataset.destinationState !== "unavailable" &&
        item.destinationId === destination() &&
        catalog?.select(key) === item &&
        (editorialKey
          ? editorial === catalog
          : sourceReported === catalog &&
            sourceReported?.availability === "fresh" &&
            !verifiedSources.has(item.sourceReference));
      if (canRoute()) {
        const button = document.createElement("button");
        button.type = "button";
        const label = () => {
          button.textContent = {
            pt: "Como chegar a pé",
            en: "Walking directions",
            es: "Cómo llegar a pie",
            he: "הוראות הליכה",
          }[normalizeLocale(document.documentElement.lang)];
        };
        label();
        const refresh = refreshManualLocale;
        refreshManualLocale = () => {
          refresh();
          label();
        };
        status.id = "home-walking-status";
        button.onclick = () => {
          const view = document.defaultView;
          if (!view || pendingWalk || !panelIsCurrent() || !canRoute()) return;
          // The request can still be declined or fail before a route exists.
          const attempt = new AbortController();
          pendingWalk = attempt;
          status.textContent = "";
          const options = { signal: attempt.signal };
          view.addEventListener(
            "navigationStarted",
            () => {
              if (panelIsCurrent()) closeManual();
            },
            options,
          );
          view.addEventListener(
            "navigationStatusChanged",
            (event) => {
              if (
                (event as CustomEvent<{ phase?: string }>).detail?.phase !==
                "failed"
              )
                return;
              attempt.abort();
              pendingWalk = undefined;
            },
            options,
          );
          dispatch(document, "morro:navigation-requested", {
            destination: { latitude: item.latitude, longitude: item.longitude },
            source: "discovery-point",
          });
        };
        manualPanel.append(button, status);
      }
      manualPanel.hidden = false;
      close.focus();
      if (
        panelIsCurrent() &&
        document.documentElement.dataset.destinationState !== "unavailable"
      )
        releaseCamera = getMorroDigitalApplication(
          document,
        )?.exploreLocations?.focusDiscoveryPoint?.(item, manualPanel);
      return;
    }
    manualPanel.append(heading, close, status, list);
    manualPanel.hidden = false;
    if (action === "promotions" || action === "cart") {
      const explore = getMorroDigitalApplication(document)?.exploreLocations;
      if (action === "promotions" && explore?.openCurrentOffers?.()) {
        closeManual();
        setActive("explore");
        return;
      }
      const back = document.createElement("button");
      back.type = "button";
      back.className = "md-button md-button--primary";
      back.dataset.homeReturnMap = "true";
      back.onclick = () => {
        if (!panelIsCurrent()) return;
        closeManual();
        setActive("explore");
        nav
          ?.querySelector<HTMLElement>('[data-home-nav-action="explore"]')
          ?.focus({ preventScroll: true });
      };
      manualPanel.style.maxInlineSize = "26rem";
      manualPanel.style.marginInline = "auto";
      const clearance =
        "min(60dvh, calc(var(--md-shell-bottom) + var(--md-bottom-nav-min-height) + var(--md-shell-composer-height) + var(--md-unified-dock-category-height) + var(--md-space-6)))";
      manualPanel.style.bottom = clearance;
      manualPanel.style.maxBlockSize = `min(65dvh, 100dvh - var(--md-shell-top) - ${clearance})`;
      const header = document.createElement("div");
      Object.assign(header.style, {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "var(--md-space-2)",
      });
      heading.style.fontSize = "var(--md-font-size-xl)";
      heading.style.overflowWrap = "anywhere";
      close.className = "md-button md-button--secondary";
      header.append(heading, close);
      Object.assign(status.style, {
        color: "var(--md-color-text-secondary)",
        marginBlock: "var(--md-space-3) var(--md-space-4)",
        lineHeight: "var(--md-line-height-body)",
        overflowWrap: "anywhere",
      });
      back.style.width = "100%";
      manualPanel.replaceChildren(header, status, back);
      const review =
        action === "cart" ? explore?.readLocalEstimate?.() : undefined;
      if (review) {
        status.style.whiteSpace = "pre-line";
        const expired = () => {
          if (panelIsCurrent())
            status.textContent = currentCopy().cartUnavailable;
        };
        review.signal.addEventListener("abort", expired, { once: true });
        releaseEstimate = () => {
          review.signal.removeEventListener("abort", expired);
          status.textContent = "";
        };
      }
      refreshManualLocale = () => {
        const labels = currentCopy();
        heading.textContent = labels[action];
        close.textContent = manualCopy()[7];
        status.textContent =
          action === "promotions"
            ? labels.promotionsUnavailable
            : review &&
                !review.signal.aborted &&
                explore?.readLocalEstimate?.()?.signal === review.signal
              ? review.text
              : labels.cartUnavailable;
        back.textContent = labels.backToMap;
      };
      refreshManualLocale();
      close.focus();
      return;
    }
    type ManualPlace = {
      name: string;
      category?: string;
      placeId?: string;
      destinationId?: string;
      focusId?: string | undefined;
    };
    const select = async (place: ManualPlace): Promise<void> => {
      if (!panelIsCurrent()) return;
      const operation = ++manualOperationSequence;
      const origin = document.activeElement;
      const selectionIsCurrent = () =>
        panelIsCurrent() && operation === manualOperationSequence;
      if (
        action === "saved" &&
        !savedPlaceVisible(place, document.documentElement.dataset)
      ) {
        showStatus(() => copy[14]);
        return;
      }
      const explore = getMorroDigitalApplication(document)?.exploreLocations;
      let selected: boolean | undefined;
      try {
        selected =
          explore &&
          (await explore.execute(
            place.placeId
              ? { type: "select_place_id", placeId: place.placeId }
              : {
                  type: "select_place",
                  place: place.name,
                  ...(place.category ? { category: place.category } : {}),
                },
          ));
      } catch {
        if (selectionIsCurrent()) showStatus(() => copy[14]);
        return;
      }
      if (!selectionIsCurrent()) return;
      if (!selected) return showStatus(() => copy[14]);
      const active = document.activeElement;
      if (!active) return closeManual();
      const inPanel = active.closest("#home-manual-panel");
      if (inPanel && active !== origin) return;
      closeManual();
      const focusId = place.placeId ?? place.focusId;
      if (
        !focusId ||
        active !== origin ||
        (!inPanel && active !== document.body)
      )
        return;
      const detail = document.getElementById(
        "assistant-category-results-message",
      );
      if (detail?.dataset.placeId !== focusId) return;
      const retry = detail.querySelector<HTMLButtonElement>(
        ".md-place-detail-retry",
      );
      if (retry) return retry.focus();
      const target =
        detail.querySelector<HTMLElement>(".md-assistant-place-detail-title") ??
        detail;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
    };
    const addRow = (place: ManualPlace): HTMLButtonElement => {
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = place.name;
      button.onclick = () => {
        void select(place).catch(() => {
          if (panelIsCurrent()) showStatus(() => copy[14]);
        });
      };
      row.append(button);
      list.append(row);
      return button;
    };
    if (action === "saved") {
      try {
        const storage = document.defaultView?.localStorage;
        if (!storage) throw new Error("Saved storage is unavailable");
        const {
          key: profileKey,
          snapshot,
          places: saved,
        } = readSavedPlaces(
          storage,
          document.documentElement.dataset.destinationId,
        );
        const places = saved.filter((place) =>
          savedPlaceVisible(place, document.documentElement.dataset),
        );
        showStatus(() => (places.length ? copy[16] : copy[13]));
        places.forEach((place) =>
          addRow({
            name: place.name,
            ...(place.placeId ? { placeId: place.placeId } : {}),
            ...(place.destinationId
              ? { destinationId: place.destinationId }
              : {}),
            ...(place.category ? { category: place.category } : {}),
          }),
        );
        const page = document.documentElement.dataset;
        const destination = page.destinationId;
        const source = page.destinationSource;
        if (
          destination &&
          destination.trim() === destination &&
          page.destinationState !== "unavailable" &&
          (source === "destination-owner" ||
            (source === "static-fallback" &&
              destination === "morro-de-sao-paulo" &&
              page.destinationTheme === "morro"))
        ) {
          const key = "local-itinerary:v1:" + destination;
          const eligible = new Set<string>();
          const ambiguous = new Set<string>();
          for (const place of places) {
            const id = place.placeId;
            if (!id || id.trim() !== id || place.destinationId !== destination)
              continue;
            if (eligible.has(id)) ambiguous.add(id);
            eligible.add(id);
          }
          for (const id of ambiguous) eligible.delete(id);
          const editor = document.createElement("section");
          manualPanel.append(editor);
          const failed = () => showStatus(() => copy[25]);
          let raw: string | null;
          let stops: string[];
          try {
            raw = storage.getItem(key);
            const ids: unknown = JSON.parse(raw ?? "[]");
            if (
              !Array.isArray(ids) ||
              !ids.every(
                (id: unknown): id is string =>
                  typeof id === "string" && id.length > 0 && id.trim() === id,
              ) ||
              new Set(ids).size !== ids.length
            )
              throw Error("Invalid local itinerary");
            stops = ids;
            if (stops.length) showStatus(() => copy[16]);
          } catch {
            failed();
            close.focus();
            return;
          }
          const catalog = () =>
            getMorroDigitalApplication(
              document,
            )?.exploreLocations.publishedPlaces();
          let rendered: ReturnType<typeof catalog>;
          let generation = 0;
          const controls = new WeakMap<
            Element,
            { id: string; label: string }
          >();
          const current = () =>
            page.destinationId === destination &&
            page.destinationSource === source &&
            page.destinationState !== "unavailable" &&
            storage.getItem(profileKey) === snapshot &&
            storage.getItem(key) === raw;
          function renderLocal(focusId?: string, focusLabel?: string) {
            editor.replaceChildren();
            const ordered = document.createElement("ol");
            const title = document.createElement("h3");
            title.textContent = currentCopy().itineraries;
            editor.append(title, ordered);
            let focus: HTMLButtonElement | undefined;
            const version = ++generation;
            const snapshotRows = catalog();
            rendered = snapshotRows;
            const published = new Map<string, string>();
            for (const {
              source,
              destinationId,
              placeId,
              name,
            } of snapshotRows ?? []) {
              if (
                source === "canonical" &&
                destinationId === destination &&
                placeId &&
                (eligible.has(placeId) || stops.includes(placeId))
              )
                published.set(placeId, name);
            }
            const display = (id: string) => {
              const name = published.get(id);
              if (!name) return currentCopy().unavailable;
              return [...published.values()].filter((value) => value === name)
                .length > 1
                ? name + " (" + id + ")"
                : name;
            };
            function control(
              row: HTMLElement,
              id: string,
              label: string,
              position: number | null,
            ) {
              const button = document.createElement("button");
              button.type = "button";
              button.textContent = label;
              button.setAttribute(
                "aria-label",
                row === editor ? label : label + " " + display(id),
              );
              button.onclick = () => {
                if (!panelIsCurrent() || version !== generation) return;
                try {
                  if (!storage || catalog() !== snapshotRows || !current())
                    return failed();
                  const next = stops.filter((stop) => stop !== id);
                  if (position !== null) next.splice(position, 0, id);
                  const encoded = JSON.stringify(next);
                  storage.setItem(key, encoded);
                  raw = encoded;
                  stops = next;
                  showStatus(() => copy[16]);
                  renderLocal(id);
                } catch {
                  failed();
                }
              };
              row.append(button);
              controls.set(button, { id, label });
              if (
                id === focusId &&
                !focus &&
                (!focusLabel || focusLabel === label)
              )
                focus = button;
            }
            stops.forEach((id, index) => {
              const row = document.createElement("li");
              row.textContent = display(id);
              ordered.append(row);
              if (
                published.has(id) &&
                index > 0 &&
                published.has(stops[index - 1]!)
              )
                control(row, id, copy[22], index - 1);
              if (
                published.has(id) &&
                index + 1 < stops.length &&
                published.has(stops[index + 1]!)
              )
                control(row, id, copy[23], index + 1);
              control(row, id, copy[24], null);
            });
            for (const id of eligible) {
              if (published.has(id) && !stops.includes(id))
                control(
                  editor,
                  id,
                  (stops.length ? copy[21] : copy[20]) + " " + display(id),
                  stops.length,
                );
            }
            focus?.focus();
          }
          const refresh = refreshManualLocale;
          refreshManualLocale = () => {
            refresh();
            renderLocal();
          };
          renderLocal();
          refreshItinerary = () => {
            if (!panelIsCurrent() || catalog() === rendered) return;
            try {
              if (!current()) return;
              const active =
                document.activeElement && controls.get(document.activeElement);
              renderLocal(active?.id, active?.label);
            } catch {
              failed();
            }
          };
          document.addEventListener(EXPLORE_CHANGED, refreshItinerary);
        }
      } catch {
        showStatus(() => copy[15]);
      }
      close.focus();
      return;
    }
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.type = "search";
    input.setAttribute("aria-label", copy[1]);
    input.placeholder = copy[1];
    const category = document.createElement("select");
    category.setAttribute("aria-label", copy[2]);
    const initialCategories = ["", "beaches", "restaurants", "tours", "hotels"];
    const sourceCategories = ["attractions", "nightlife", "shops", "transport"];
    const sourceCategoryCopy = {
      pt: ["Atrações", "Vida noturna", "Lojas", "Transporte"],
      en: ["Attractions", "Nightlife", "Shops", "Transport"],
      es: ["Atracciones", "Vida nocturna", "Tiendas", "Transporte"],
      he: ["אטרקציות", "חיי לילה", "חנויות", "תחבורה"],
    } as const;
    const categoryLabel = (value: string) => {
      const sourceIndex = sourceCategories.indexOf(value);
      if (sourceIndex >= 0)
        return (
          sourceCategoryCopy[
            normalizeLocale(document.documentElement.lang || "pt")
          ][sourceIndex] ?? value
        );
      return value === "hotels"
        ? copy[26]
        : (copy[initialCategories.indexOf(value) + 2] ?? copy[2]);
    };
    const syncCategoryOptions = () => {
      const values = sourceReported
        ? [...initialCategories, ...sourceCategories]
        : initialCategories;
      const previousValue = category.value;
      if (
        Array.from(category.options)
          .map((option) => option.value)
          .join() !== values.join()
      ) {
        category.replaceChildren();
        for (const value of values) {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = categoryLabel(value);
          category.append(option);
        }
        category.value = values.includes(previousValue) ? previousValue : "";
      }
    };
    syncCategoryOptions();
    input.value = manualSearchDraft.query;
    category.value = manualSearchDraft.category;
    captureManualDraft = () => {
      manualSearchDraft = { query: input.value, category: category.value };
    };
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = copy[6];
    form.append(input, category, submit);
    manualPanel.insertBefore(form, status);
    const pager = document.createElement("div");
    pager.className = "md-home-manual-pagination";
    const previous = document.createElement("button");
    const next = document.createElement("button");
    previous.type = next.type = "button";
    previous.textContent = copy[17];
    next.textContent = copy[18];
    previous.dataset.manualPage = "previous";
    next.dataset.manualPage = "next";
    pager.append(previous, next);
    pager.hidden = true;
    manualPanel.append(pager);
    const editorialList = document.createElement("ul");
    editorialList.setAttribute("aria-label", "OpenStreetMap");
    const editorialCount = () => editorialList.children.length;
    const refreshStatus = () => {
      status.textContent = statusText();
    };
    const showMatches = (query: string, category: string) => {
      refreshEditorial = () => {
        editorialList.remove();
        editorialList.replaceChildren();
        refreshStatus();
        syncCategoryOptions();
        const catalog = editorial;
        if (!panelIsCurrent()) return;
        for (const item of catalog?.search(query, category) ?? []) {
          if (item.destinationId !== destination()) continue;
          const row = document.createElement("li");
          if (!catalog?.render(row, item.editorialKey)) continue;
          row.querySelector("a")?.addEventListener("click", (event) => {
            event.preventDefault();
            if (catalog && panelIsCurrent() && row.parentNode === editorialList)
              openEditorial(catalog, item.editorialKey);
          });
          editorialList.append(row);
        }
        const unverified = sourceReported;
        if (unverified)
          for (const item of unverified.search(query, category)) {
            if (
              item.destinationId !== destination() ||
              verifiedSources.has(item.sourceReference)
            )
              continue;
            const row = document.createElement("li");
            if (!unverified.render(row, item.sourceKey)) continue;
            row.querySelector("button")?.addEventListener("click", () => {
              if (panelIsCurrent() && row.parentNode === editorialList)
                openSourceReported(unverified, item.sourceKey);
            });
            editorialList.append(row);
          }
        if (editorialCount()) manualPanel.append(editorialList);
        refreshStatus();
      };
      refreshEditorial();
    };
    const refreshCommonLocale = refreshManualLocale;
    let refreshResultLabels: (() => void) | undefined;
    // Keep the live draft DOM and in-flight request separate from submitted results.
    // Locale changes relabel only: no re-open, abort, map redraw or submit.
    refreshManualLocale = () => {
      refreshCommonLocale();
      input.setAttribute("aria-label", copy[1]);
      input.placeholder = copy[1];
      category.setAttribute("aria-label", copy[2]);
      Array.from(category.options).forEach((option) => {
        option.textContent = categoryLabel(option.value);
      });
      submit.textContent = copy[6];
      previous.textContent = copy[17];
      next.textContent = copy[18];
      refreshResultLabels?.();
    };
    const renderPage = async (
      page: number,
      abort: AbortController,
      focusResult = false,
    ): Promise<void> => {
      const state = manualSearchState;
      if (!state || abort.signal.aborted || !panelIsCurrent()) return;
      const operation = ++manualOperationSequence;
      const draft = input.value;
      const filter = category.value;
      const pageIsCurrent = () =>
        !abort.signal.aborted &&
        panelIsCurrent() &&
        operation === manualOperationSequence &&
        state === manualSearchState;
      const valid = state.snapshot.results.filter(
        (result) =>
          result.name.trim() &&
          result.category.trim() &&
          Number.isFinite(result.latitude) &&
          Number.isFinite(result.longitude) &&
          Math.abs(result.latitude) <= 90 &&
          Math.abs(result.longitude) <= 180,
      );
      const lastPage = Math.max(0, Math.ceil(valid.length / 20) - 1);
      state.page = Math.max(0, Math.min(page, lastPage));
      const start = state.page * 20;
      const displayed = valid.slice(start, start + 20);
      previous.disabled = next.disabled = true;
      list.replaceChildren();
      const beforeMap = document.activeElement;
      const explore = getMorroDigitalApplication(document)?.exploreLocations;
      // The map indexes only 20 results: install the current UI page before selection.
      let ready: boolean | undefined;
      try {
        ready =
          explore &&
          (await explore.execute({
            type: "show_search_results",
            query: state.query,
            ...(state.category ? { category: state.category } : {}),
            results: displayed,
            ...(state.snapshot.source === "canonical" && {
              refreshOnReturn: async (signal: AbortSignal, placeId: string) => {
                if (
                  panelDestination !== destination() ||
                  state !== manualSearchState
                )
                  return () => null;
                const operation = manualOperationSequence;
                const previous = state.snapshot;
                const snapshot = await searchPlaces(
                  state.query,
                  state.category,
                  signal,
                );
                return () => {
                  if (
                    panelDestination !== destination() ||
                    operation !== manualOperationSequence ||
                    state !== manualSearchState ||
                    state.snapshot !== previous
                  )
                    return null;
                  if (snapshot.source !== "canonical" || signal.aborted) return;
                  state.snapshot = snapshot;
                  const index = snapshot.results.findIndex(
                    (result) =>
                      result.source === "canonical" &&
                      result.placeId === placeId,
                  );
                  state.page =
                    index >= 0
                      ? Math.floor(index / 20)
                      : Math.min(
                          state.page,
                          Math.max(
                            0,
                            Math.ceil(snapshot.results.length / 20) - 1,
                          ),
                        );
                  return snapshot.results.slice(
                    state.page * 20,
                    state.page * 20 + 20,
                  );
                };
              },
            }),
            status: displayed.length ? "ready" : "empty",
          }));
      } catch {
        if (pageIsCurrent()) showStatus(() => copy[14]);
        return;
      }
      if (!pageIsCurrent()) return;
      showStatus(() =>
        !displayed.length && editorialCount()
          ? `OpenStreetMap · ${editorialCount()}`
          : `${copy[{ canonical: 9, local: 10, map: 19 }[state.snapshot.source]]} · ${displayed.length ? start + 1 : 0}–${start + displayed.length} / ${valid.length}${editorialCount() && destination() !== "morro-de-sao-paulo" ? ` · OpenStreetMap · ${editorialCount()}` : ""}${displayed.length ? "" : ` · ${copy[11]}`}${ready ? "" : ` · ${copy[14]}`}`,
      );
      // Local search still selects by category/name. Only the mapped ID can own focus.
      const rows = displayed.map((place) => ({
        place,
        button: addRow(
          place.source === "local"
            ? {
                ...place,
                focusId: resolveExplorePlaceIdentity(place, panelDestination)
                  .placeId,
              }
            : place,
        ),
      }));
      refreshResultLabels = () => {
        for (const { place, button } of rows) {
          button.textContent = manualSearchResultLabel(
            place,
            valid,
            document.documentElement.lang,
          );
        }
      };
      refreshResultLabels();
      pager.hidden = valid.length <= 20;
      previous.disabled = state.page === 0;
      next.disabled = state.page === lastPage;
      if (
        focusResult &&
        document.activeElement === beforeMap &&
        input.value === draft &&
        category.value === filter
      ) {
        (
          rows[0]?.button ??
          editorialList.querySelector<HTMLElement>("a, button") ??
          input
        ).focus();
      }
    };
    const changePage = (delta: number): void => {
      if (!panelIsCurrent() || !manualSearchState || !searchAbort) return;
      void renderPage(manualSearchState.page + delta, searchAbort, true);
    };
    previous.onclick = () => changePage(-1);
    next.onclick = () => changePage(1);
    form.onsubmit = (event) => {
      event.preventDefault();
      if (!panelIsCurrent()) return;
      captureManualDraft?.();
      manualOperationSequence += 1;
      searchAbort?.abort();
      const abort = new AbortController();
      searchAbort = abort;
      const query = input.value;
      const selectedCategory = category.value;
      showMatches(query, selectedCategory);
      manualSearchState = undefined;
      showStatus(() => copy[8]);
      refreshResultLabels = undefined;
      list.replaceChildren();
      pager.hidden = true;
      const submittedFrom = document.activeElement;
      void searchPlaces(query, selectedCategory, abort.signal)
        .then(async (snapshot) => {
          if (abort.signal.aborted || !panelIsCurrent()) return;
          manualSearchState = {
            query,
            category: selectedCategory,
            snapshot,
            page: 0,
          };
          await renderPage(
            0,
            abort,
            document.activeElement === submittedFrom &&
              input.value === query &&
              category.value === selectedCategory,
          );
        })
        .catch(() => {
          if (!abort.signal.aborted && panelIsCurrent())
            showStatus(() => copy[14]);
        });
    };
    if (manualSearchState) {
      showMatches(manualSearchState.query, manualSearchState.category);
      const abort = new AbortController();
      searchAbort = abort;
      void renderPage(manualSearchState.page, abort);
    }
    input.focus();
  };

  const onProfileAction = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const actionButton = target.closest<HTMLElement>("[data-profile-action]");
    const action = actionButton?.dataset.profileAction;
    if (action !== "saved" && action !== "tours") return;

    openManual(action);
  };

  const expandComposer = (): void => {
    if (!composer) return;
    composer.classList.add("is-focused");
    composer.dataset.homeAssistantEntry = "focused";
  };

  const collapseComposer = (): void => {
    if (!composer || assistantInput?.value.trim()) return;
    composer.classList.remove("is-focused");
    composer.dataset.homeAssistantEntry = "persistent";
  };

  const onCategoryFocusIn = (event: FocusEvent): void => {
    if (
      event.target === document.activeElement &&
      profilePanel &&
      !profilePanel.classList.contains("hidden")
    )
      closeProfile();
  };

  const onComposerFocusIn = (): void => {
    if (
      document
        .getElementById("assistantVoiceSettings")
        ?.getAttribute("aria-hidden") === "false"
    )
      return;
    if (blurTimer !== undefined) {
      document.defaultView?.clearTimeout(blurTimer);
      blurTimer = undefined;
    }
    closeProfile();
    expandComposer();
  };

  const onComposerFocusOut = (): void => {
    if (blurTimer !== undefined) document.defaultView?.clearTimeout(blurTimer);
    blurTimer = document.defaultView?.setTimeout(() => {
      blurTimer = undefined;
      const active = document.activeElement;
      if (!composer?.contains(active)) collapseComposer();
    }, 120);
  };

  const openEditorial = (catalog: Editorial, key: string) => {
    const current = () =>
      !destroyed &&
      editorial === catalog &&
      document.documentElement.dataset.destinationState !== "unavailable" &&
      !!destination() &&
      catalog.select(key)?.destinationId === destination();
    if (current())
      featureStyles.run(() => {
        if (current()) showManual("tours", key);
      });
  };
  const openSourceReported = (catalog: SourceReported, key: string) => {
    const current = () => {
      const item = catalog.select(key);
      return (
        !destroyed &&
        sourceReported === catalog &&
        document.documentElement.dataset.destinationState !== "unavailable" &&
        !!item &&
        item.destinationId === destination() &&
        !verifiedSources.has(item.sourceReference)
      );
    };
    if (current())
      featureStyles.run(() => {
        if (current()) showManual("tours", undefined, key);
      });
  };
  const openManual = (action: string): void =>
    featureStyles.run(() => {
      if (!destroyed) showManual(action);
    });

  const onNavClick = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const item = target.closest<HTMLElement>("[data-home-nav-action]");
    if (!item || item.tagName === "A") return;
    const action = item.dataset.homeNavAction;
    if (!action) return;

    if (action === "explore") {
      closeManual();
      closeProfile();
      collapseComposer();
      dispatch(document, ASSISTANT_CLOSE_REQUEST_EVENT);
      dispatch(document, EXPLORE_RESET_REQUEST_EVENT);
      setActive("explore");
      return;
    }
    if (action === "saved" || action === "promotions" || action === "cart") {
      openManual(action);
      return;
    }
    if (action === "profile") {
      closeManual();
      toggleProfile();
    }
  };

  const onPrivacyClick = (): void => {
    closeProfile();
    featureStyles.run(() => {
      if (!destroyed) openPrivacyPreferences();
    });
  };

  const onConfigClick = (): void => {
    const restore = returnConversation;
    closeProfile();
    returnConversation = restore;
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && !manualPanel.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeManual(true);
      setActive("explore");
      return;
    }
    if (event.key !== "Escape" || profilePanel?.classList.contains("hidden")) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dismissProfile();
    profileButton?.focus();
  };

  const localeObserver = new MutationObserver((records) => {
    // A destination may change and return before the observer runs.
    if (
      records.some((record) => record.attributeName === "data-destination-id")
    )
      returnFromSearch = undefined;
    syncSearchDestination();
    renderLocale();
    if (!manualPanel.hidden) refreshManualLocale?.();
  });
  localeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      "lang",
      "data-destination-id",
      "data-destination-state",
      "data-destination-source",
    ],
  });

  renderLocale();
  setActive("explore");
  nav?.addEventListener("click", onNavClick);
  profileClose?.addEventListener("click", dismissProfile);
  document.addEventListener("morro:voice-settings-closed", restoreConversation);
  document.addEventListener(ASSISTANT_CLOSE_REQUEST_EVENT, cancelReturn);
  profileExpand?.addEventListener("click", toggleProfileExpansion);
  profilePanel?.addEventListener("click", onProfileAction);
  privacyButton?.addEventListener("click", onPrivacyClick);
  configButton?.addEventListener("click", onConfigClick);
  categoryRail?.addEventListener("focusin", onCategoryFocusIn);
  composer?.addEventListener("focusin", onComposerFocusIn);
  composer?.addEventListener("focusout", onComposerFocusOut);
  document.addEventListener("keydown", onKeyDown, true);

  return Object.freeze({
    closeProfile,
    setEditorial(catalog: Editorial | null) {
      if (showingEditorial) closeManual();
      editorial = catalog;
      refreshEditorial?.();
      return (key: string) => {
        if (catalog) openEditorial(catalog, key);
      };
    },
    setSourceReported(
      catalog: SourceReported | null,
      verified: ReadonlySet<string> = new Set(),
    ) {
      if (showingSource) closeManual();
      sourceReported = catalog;
      verifiedSources = new Set(verified);
      refreshEditorial?.();
      return (key: string) => {
        if (catalog) openSourceReported(catalog, key);
      };
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (blurTimer !== undefined) {
        document.defaultView?.clearTimeout(blurTimer);
        blurTimer = undefined;
      }
      closeManual();
      manualPanel.remove();
      localeObserver.disconnect();
      nav?.removeEventListener("click", onNavClick);
      profileClose?.removeEventListener("click", dismissProfile);
      document.removeEventListener(
        "morro:voice-settings-closed",
        restoreConversation,
      );
      document.removeEventListener(ASSISTANT_CLOSE_REQUEST_EVENT, cancelReturn);
      profileExpand?.removeEventListener("click", toggleProfileExpansion);
      profilePanel?.removeEventListener("click", onProfileAction);
      privacyButton?.removeEventListener("click", onPrivacyClick);
      configButton?.removeEventListener("click", onConfigClick);
      categoryRail?.removeEventListener("focusin", onCategoryFocusIn);
      composer?.removeEventListener("focusin", onComposerFocusIn);
      composer?.removeEventListener("focusout", onComposerFocusOut);
      document.removeEventListener("keydown", onKeyDown, true);
    },
  });
}
