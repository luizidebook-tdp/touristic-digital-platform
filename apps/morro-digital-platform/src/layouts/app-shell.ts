import { getAssistantMainMenu } from "@touristic/assistant";
import {
  loadPublicDestination,
  type ResolvedPublicDestination,
} from "../runtime/public-destination.js";
import { shellDestination } from "../runtime/shell-v1-i18n.js";

export interface AppShellMountOptions {
  readonly document: Document;
}

const CATEGORY_ICONS = {
  beaches: "fa-umbrella-beach",
  tours: "fa-route",
  attractions: "fa-camera",
  restaurants: "fa-utensils",
  hotels: "fa-bed",
  nightlife: "fa-moon",
  shops: "fa-shopping-bag",
  transport: "fa-bus",
  emergencies: "fa-exclamation-triangle",
  help: "fa-question-circle",
} as const;

const canonicalCategories = getAssistantMainMenu("pt");

const MORRO_DESTINATION_ID = "morro-de-sao-paulo";
const ITACARE_DESTINATION_ID = "itacare";

function createDestinationSwitcherMarkup(destinationId: string): string {
  if (
    destinationId !== MORRO_DESTINATION_ID &&
    destinationId !== ITACARE_DESTINATION_ID
  )
    return "";

  const targetId =
    destinationId === MORRO_DESTINATION_ID
      ? ITACARE_DESTINATION_ID
      : MORRO_DESTINATION_ID;
  const targetLabel =
    targetId === ITACARE_DESTINATION_ID ? "Itacaré Digital" : "Morro Digital";

  return [
    '<button type="button" class="md-icon-button" aria-label="Mudar para ' +
      targetLabel +
      '" title="Mudar para ' +
      targetLabel +
      '" data-destination-switcher data-destination-id="' +
      targetId +
      '" hidden>',
    '  <i class="fas fa-globe" aria-hidden="true"></i>',
    "</button>",
  ].join("\n");
}

function createDiscoverCategoryMarkup(): string {
  return canonicalCategories
    .map(
      ({ value, label }) =>
        `<button type="button" class="md-discover-chip" data-discover-category="${value}" aria-pressed="false">${label}</button>`,
    )
    .join("\n");
}

function createLegacyAssistantCategoryMarkup(): string {
  return canonicalCategories
    .map(
      ({ value, label }) =>
        `<button type="button" class="assistant-option-btn" data-value="${value}">${label}</button>`,
    )
    .join("\n");
}

function createAssistantCategoryRailMarkup(): string {
  return canonicalCategories
    .map(
      ({ value, label }) => `
          <button type="button" class="md-assistant-category-chip md-context-rail-button md-context-rail-button--category" data-assistant-category="${value}" data-value="${value}" aria-pressed="false">
          <i class="fas ${CATEGORY_ICONS[value]}" aria-hidden="true"></i>
          <span class="md-assistant-category-label">${label}</span>
          </button>`,
    )
    .join("\n");
}

export function createAppShellMarkup(document?: Document): string {
  const destination = document && shellDestination(document);
  const id = destination?.id ?? "morro-de-sao-paulo";
  const escape = (text: string) =>
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const brand = escape(destination?.brand ?? "Morro Digital");
  const place = escape(destination?.place ?? "Morro de São Paulo");
  const destinationSwitcher = createDestinationSwitcherMarkup(id);
  const header =
    destination && id !== "itacare"
      ? `<header class="md-home-header" aria-label="${brand}">
        <div class="header-content md-home-header-inner md-card">
          <div class="md-home-title-block"><h1>${place}</h1></div>
          ${destinationSwitcher}
        </div>
      </header>`
      : destination
        ? `<header class="md-home-header" aria-label="Itacaré Digital">
        <div class="header-content md-home-header-inner md-card">
          <img class="md-home-brand-mark" src="/assets/brand/itacare-digital-symbol-v2.svg" alt="" aria-hidden="true" />
          <div class="md-home-title-block">
            <span class="md-home-eyebrow">Itacaré Digital</span>
            <h1>Itacaré</h1>
          </div>
          ${destinationSwitcher}
        </div>
      </header>`
        : `<header class="md-home-header" aria-label="Morro Digital">
        <div class="header-content md-home-header-inner md-card">
          <img class="md-home-brand-mark" src="/assets/brand/morro-digital-symbol-v2.svg" alt="" aria-hidden="true" />
          <div class="md-home-title-block">
            <span class="md-home-eyebrow">Morro Digital</span>
            <h1>Morro de São Paulo</h1>
          </div>
          ${destinationSwitcher}
        </div>
      </header>`;
  return `
    <div
      class="app-shell md-viewport-shell md-tourist-shell-v2"
      data-destination-id="${id}"
      data-home-visual-state="loading"
    >
      ${header}

      <section id="map-section" aria-label="Mapa interativo" data-i18n-aria="site_interactive_map_label">
        <div id="map-container">
          <div id="map" role="region" aria-label="Mapa interativo de ${place}"></div>
          <div
            id="map-state-surface"
            class="md-map-state-surface"
            aria-live="polite"
            aria-hidden="false"
          >
            <div class="md-map-state-card md-map-state-loading md-card">
              <span class="md-map-state-icon" aria-hidden="true"></span>
              <div class="md-map-state-copy">
                <strong data-i18n="map_loading_morro_digital">Carregando ${brand}...</strong>
                <span>Preparando o mapa e sua experiência.</span>
              </div>
            </div>
            <div class="md-map-state-card md-map-state-unavailable md-card">
              <span class="md-map-state-icon" aria-hidden="true">!</span>
              <div class="md-map-state-copy">
                <strong>Mapa temporariamente indisponível</strong>
                <span>O restante do ${brand} continua acessível.</span>
              </div>
            </div>
          </div>
          <div id="weather-widget" class="weather-widget md-weather-control md-card">
            <div class="weather-compact-main md-weather-control-content">
              <div class="weather-emoji" aria-hidden="true">☀️</div>
              <span class="weather-temp">21°C</span>
              <div class="weather-compact-footer">
                <span class="click-here-text">Click here</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div
        id="discover-category-rail"
        class="md-discover-category-rail"
        role="group"
        aria-label="Explorar por categoria"
        data-discover-category-rail
      >
        ${createDiscoverCategoryMarkup()}
      </div>

      <section id="submenu" class="hidden">
        <div class="submenu-header">
          <h3 class="submenu-title" data-i18n="submenu_title_explore_places">Explorar locais</h3>
          <button class="close-button" aria-label="Fechar menu" data-i18n-aria="submenu_close">x</button>
        </div>
        <div id="submenuContainer" aria-live="polite"></div>
      </section>

      <div
        id="assistant-messages"
        class="md-assistant-dialog md-assistant-message-region"
        role="region"
        aria-label="Assistente do ${brand}"
        data-i18n-aria="assistant_region_label"
        aria-hidden="false"
        aria-describedby="assistant-dialog-status"
        tabindex="-1"
        data-assistant-state="idle"
      >
        <button class="minimize-button md-icon-button" type="button" aria-label="Minimize assistant" data-i18n-aria="assistant_minimize">×</button>
        <p id="assistant-dialog-status" class="md-assistant-status" hidden role="status" aria-live="polite" aria-atomic="true">Assistente pronto.</p>
        <div class="messages-area md-assistant-messages" role="region" aria-label="Conversa com o assistente" data-i18n-aria="assistant_conversation_label" aria-live="polite" aria-relevant="additions text">
          <div class="message assistant" data-message-type="standard" data-i18n="assistant_welcome_message">
            Bem-vindo ao ${brand}!
Posso ajudar você a encontrar praias, passeios, restaurantes e experiências.
          </div>
          <div class="assistant-options md-assistant-options" data-assistant-command-source="legacy-category-routing">
            ${createLegacyAssistantCategoryMarkup()}
          </div>
        </div>
        <div class="navigation-instruction-area" role="status" aria-live="polite"></div>
      </div>

      <div id="carousel-modal" class="carousel-modal hidden">
        <button id="carousel-modal-close" class="minimize-button" aria-label="Fechar carrossel" data-i18n-aria="settings_close">×</button>
        <div class="carousel-container">
          <div class="swiper-container">
            <div class="swiper-wrapper"></div>
            <div class="swiper-pagination"></div>
            <div class="swiper-button-next"></div>
            <div class="swiper-button-prev"></div>
          </div>
          <div class="carousel-info-text">Primeira Praia</div>
        </div>
      </div>

      <section id="assistantVoiceSettings" class="assistant-voice-settings hidden" aria-hidden="true" aria-labelledby="assistantVoiceSettingsTitle">
        <div class="assistant-voice-settings-header">
          <h2 id="assistantVoiceSettingsTitle">Configurações de voz</h2>
          <button id="assistantVoiceSettingsClose" type="button" aria-label="Fechar configurações de voz">×</button>
        </div>
        <label class="assistant-voice-settings-row">
          <span>Voz do assistente</span>
          <input id="assistantVoiceEnabled" type="checkbox" disabled />
        </label>
        <label class="assistant-voice-settings-field" for="assistantVoiceSelect">
          <span>Voz</span>
          <select id="assistantVoiceSelect" class="assistant-voice-selector" disabled></select>
        </label>
        <label class="assistant-voice-settings-field" for="assistantVoiceSpeed">
          <span>Velocidade <output id="assistantVoiceSpeedValue" for="assistantVoiceSpeed">1.00×</output></span>
          <input id="assistantVoiceSpeed" type="range" min="0.5" max="2" step="0.05" value="1" disabled />
        </label>
        <label class="assistant-voice-settings-field" for="assistantVoiceLanguage">
          <span>Idioma</span>
          <select id="assistantVoiceLanguage" disabled>
            <option value="pt">Português</option>
            <option value="en">English</option>
            <option value="es">Español</option>
            <option value="he">עברית</option>
          </select>
        </label>
        <p class="assistant-voice-settings-support" aria-live="polite">As preferências são salvas neste navegador.</p>
      </section>

      <div
        id="assistant-category-rail"
        class="md-assistant-category-rail"
        role="region"
        aria-label="Categorias do assistente"
        data-assistant-category-rail
        data-rail-stage="menu"
      >
        <button
          type="button"
          class="md-context-rail-back"
          data-context-rail-back
          aria-label="Voltar"
          title="Voltar"
          hidden
        >
          <span class="md-context-rail-back-icon" aria-hidden="true">‹</span>
        </button>
        <div class="md-assistant-category-scroll">
          ${createAssistantCategoryRailMarkup()}
        </div>
        <button
          type="button"
          class="md-category-scroll-hint"
          data-category-scroll-hint
          aria-label="Ver próximas opções"
          title="Ver próximas opções"
          hidden
        >›</button>
      </div>

      <div id="assistant-input-area" class="assistant-input-area md-assistant-composer md-card is-persistent is-text-voice" role="group" aria-label="Mensagem para o assistente" data-i18n-aria="assistant_input_label" data-home-assistant-entry="persistent" data-onboarding-target="assistant-composer" data-assistant-context-surface="map" data-assistant-entry-mode="text-voice">
        <span class="md-assistant-entry-icon" aria-hidden="true"><i class="fas fa-comment-dots"></i></span>
        <input
          type="text"
          id="assistantInput"
          class="md-assistant-compat-input"
          aria-label="Mensagem para o assistente"
          data-i18n-aria="assistant_input_label"
          ${destination && id !== "itacare" ? `placeholder="Pergunte ao ${brand}..."` : destination ? 'placeholder="Pergunte ao Itacaré Digital..."' : 'placeholder="Pergunte ao Morro Digital..."'}
          data-i18n-placeholder="assistant_input_placeholder"
          enterkeyhint="send"
          autocomplete="off"
        />
        <button id="sendButton" class="md-assistant-compat-send" type="button" aria-label="Enviar mensagem" data-i18n-aria="assistant_send_label"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><path d="m5 12 14-8-4 16-4-7-6-1Z M11 13l8-9"/></svg></button>
        <button id="voiceButton" class="md-assistant-voice-cta" type="button" aria-label="Fale comigo" aria-pressed="false" data-i18n-aria="assistant_voice_label" data-onboarding-target="assistant-microphone" data-assistant-voice-affordance="microphone">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg>
          <span data-i18n="assistant_voice_label">Fale comigo</span>
        </button>
      </div>

      <section
        id="home-profile-panel"
        class="md-home-profile-panel md-card hidden"
        aria-hidden="true"
        aria-labelledby="home-profile-title"
        role="dialog"
        aria-modal="false"
        data-profile-expanded="false"
      >
        <button
          id="home-profile-expand"
          class="md-home-profile-handle"
          type="button"
          aria-label="Expandir perfil"
          aria-expanded="false"
          data-home-copy-aria="expandProfile"
        >
          <span class="md-home-profile-handle-bar" aria-hidden="true"></span>
        </button>

        <div class="md-home-profile-header">
          <div class="md-home-profile-identity">
            <span class="md-home-profile-avatar" aria-hidden="true">
              <i class="fas fa-user"></i>
            </span>
            <div class="md-home-profile-heading">
              <span class="md-home-profile-eyebrow" ${destination ? `data-shell-brand="${id}"` : 'data-home-copy="profileEyebrow"'}>${brand}</span>
              <h2 id="home-profile-title" data-home-copy="profileTitle">Perfil e preferências</h2>
              <p class="md-home-profile-description" data-home-copy="profileDescription">Ajuste sua experiência sem tirar o mapa de cena.</p>
            </div>
          </div>
          <button id="home-profile-close" class="md-icon-button md-home-profile-close" type="button" aria-label="Fechar perfil" data-home-copy-aria="closeProfile">×</button>
        </div>

        <div class="md-home-profile-shortcuts" role="group" aria-label="Atalhos do perfil" data-home-copy-aria="profileQuickActions">
          <button type="button" class="md-home-profile-shortcut" data-profile-action="saved">
            <i class="fas fa-heart" aria-hidden="true"></i>
            <span data-home-copy="saved">Roteiro</span>
          </button>
          ${
            destination
              ? ""
              : `<template data-booking-link><a class="md-home-profile-shortcut" href="/tickets.html">
            <i class="fas fa-ticket-alt" aria-hidden="true"></i>
            <span data-home-copy="tickets">Reservas</span>
          </a></template>`
          }
          <button type="button" class="md-home-profile-shortcut" data-profile-action="tours">
            <i class="fas fa-route" aria-hidden="true"></i>
            <span data-home-copy="tours">Buscar</span>
          </button>
        </div>

        <div class="md-home-profile-section-heading" data-home-copy="profilePreferences">Preferências</div>
        <div class="md-home-profile-actions">
          <button id="configButton" class="md-home-profile-row" type="button" aria-label="Assistant settings" data-i18n-aria="assistant_settings_label">
            <span class="md-home-profile-row-icon" aria-hidden="true"><i class="fas fa-cog"></i></span>
            <span data-home-copy="assistantSettings">Configurações do assistente</span>
            <i class="fas fa-chevron-right md-home-profile-row-chevron" aria-hidden="true"></i>
          </button>
          <button id="home-privacy-button" class="md-home-profile-row" type="button">
            <span class="md-home-profile-row-icon" aria-hidden="true"><i class="fas fa-shield-alt"></i></span>
            <span data-home-copy="privacy">Privacidade e LGPD</span>
            <i class="fas fa-chevron-right md-home-profile-row-chevron" aria-hidden="true"></i>
          </button>
        </div>
        <div class="md-home-profile-expanded-content">
          <p class="md-home-profile-expanded-note" data-home-copy="profileExpandedNote">Idioma, voz e privacidade continuam acessíveis sem tirar você do mapa.</p>
        </div>
      </section>

      <nav id="home-bottom-navigation" class="md-home-bottom-nav md-card" aria-label="Navegação principal" data-home-bottom-navigation>
        <button type="button" class="md-home-nav-item is-active" data-home-nav-action="explore" aria-current="page">
          <i class="fas fa-compass" aria-hidden="true"></i>
          <span data-home-copy="explore">Mapa</span>
        </button>
        <button type="button" class="md-home-nav-item" data-home-nav-action="saved">
          <i class="fas fa-route" aria-hidden="true"></i>
          <span data-home-copy="itineraries">Roteiros</span>
        </button>
        <button type="button" class="md-home-nav-item" data-home-nav-action="promotions">
          <i class="fas fa-tags" aria-hidden="true"></i>
          <span data-home-copy="promotions">Promoções</span>
        </button>
        <button type="button" class="md-home-nav-item" data-home-nav-action="cart">
          <i class="fas fa-shopping-cart" aria-hidden="true"></i>
          <span data-home-copy="cart">Carrinho</span>
        </button>
        <button id="home-profile-button" type="button" class="md-home-nav-item" data-home-nav-action="profile" aria-expanded="false" aria-controls="home-profile-panel">
          <i class="fas fa-user-circle" aria-hidden="true"></i>
          <span data-home-copy="profile">Perfil</span>
        </button>
      </nav>

      <div id="globe-map-control" class="globe-map-control md-map-control-stack" aria-label="Controles do mapa">
        <button
          type="button"
          id="toggle-3d-mode"
          class="map-control-button md-icon-button md-map-control"
          title="Alternar perspectiva 3D"
          aria-label="Alternar perspectiva 3D"
          aria-pressed="false"
          data-map-control="3d"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M12 3 4.5 7.2 12 11.4l7.5-4.2L12 3Z"></path>
            <path d="m4.5 7.2 7.5 4.2 7.5-4.2v9.6L12 21l-7.5-4.2V7.2Z"></path>
            <path d="M12 11.4V21"></path>
          </svg>
          <span class="control-tooltip">Visão 3D</span>
        </button>
        <button
          type="button"
          id="toggle-map-layer"
          class="map-control-button md-icon-button md-map-control"
          title="Alternar camada do mapa"
          aria-label="Alternar entre mapa padrão e satélite"
          aria-pressed="false"
          data-map-control="layer"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="m3 6 5-3 8 3 5-3v15l-5 3-8-3-5 3V6Z"></path>
            <path d="M8 3v15M16 6v15"></path>
          </svg>
          <span class="control-tooltip">Mapa</span>
        </button>
        <button
          type="button"
          id="toggle-globe-view"
          class="map-control-button md-icon-button md-map-control"
          title="Alternar visualização global"
          aria-label="Alternar visualização global"
          aria-pressed="false"
          data-map-control="global"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8">
            <circle cx="12" cy="12" r="9"></circle>
            <path d="M3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9S14.4 18.5 12 21M12 3c-2.4 2.5-3.6 5.5-3.6 9S9.6 18.5 12 21"></path>
          </svg>
          <span class="control-tooltip">Global View</span>
        </button>
        <button
          type="button"
          id="recenter-map-control"
          class="map-control-button md-icon-button md-map-control"
          title="Mostrar minha localização"
          aria-label="Mostrar minha localização no mapa"
          data-map-control="user-location"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="4"></circle>
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3"></path>
            <circle cx="12" cy="12" r="9"></circle>
          </svg>
          <span class="control-tooltip">Minha localização</span>
        </button>
      </div>

      <div id="instruction-banner" class="instruction-banner md-banner md-navigation-banner hidden" inert aria-labelledby="instruction-main">
        <div class="instruction-primary">
          <span id="instruction-arrow" class="instruction-icon">↑</span>
          <div class="instruction-copy">
            <h2 id="instruction-main" class="instruction-main-text" role="status" aria-live="polite" aria-atomic="true" data-i18n="navigation_continue_straight">Siga em frente</h2>
            <span id="instruction-step-distance" class="instruction-step-distance">0 m</span>
          </div>
          <button id="minimize-navigation-btn" class="minimize-button md-icon-button" type="button" aria-label="Minimizar instruções de navegação" aria-expanded="true" aria-controls="instruction-secondary" data-i18n-aria="navigation_minimize"></button>
        </div>
        <div id="instruction-secondary" class="instruction-secondary">
          <p id="instruction-details" class="instruction-details">Siga em frente por 100m</p>
          <div class="progress-container"><div id="route-progress" class="progress-indicator-fill" style="width: 0%"></div></div>
          <div id="progress-text">0%</div>
        </div>
      </div>

      <aside
        id="navigation-summary"
        class="navigation-summary md-card"
        aria-label="Resumo da navegação"
      >
        <div class="metrics-group navigation-summary-metrics">
          <div class="metric"><span class="metric-label" data-i18n="navigation_distance_label">Distância</span><span id="instruction-distance" class="metric-value">0 m</span></div>
          <div class="metric"><span class="metric-label" data-i18n="navigation_time_label">Tempo</span><span id="instruction-time" class="metric-value">0 min</span></div>
        </div>
        <button id="end-navigation-btn" class="end-navigation-btn md-button md-button--destructive" type="button" aria-label="Encerrar Navegação" data-i18n="navigation_stop" data-i18n-aria="navigation_stop" style="display:none;">Encerrar Navegação</button>
      </aside>

      <div id="loading-overlay" class="md-home-loading-overlay">
        <div class="loading-content md-card">
          <div class="spinner"></div>
          <p data-i18n="map_loading_morro_digital">Carregando ${brand}...</p>
        </div>
      </div>

      <p id="runtime-status" class="sr-only" role="status" aria-live="polite">Inicializando o runtime…</p>
      ${
        destination
          ? ""
          : `<select id="tour-select" class="sr-only" aria-label="Roteiro exibido no mapa" disabled>
        <option value="volta-a-ilha">Passeio Volta à Ilha</option>
        <option value="trilha-gamboa">Trilha Ecológica para a Gamboa</option>
        <option value="passeio-quadriciclo">Expedição de Quadriciclo</option>
      </select>`
      }
    </div>

  `;
}

function synchronizeHomeVisualState(document: Document): () => void {
  const shell = document.querySelector<HTMLElement>(".md-tourist-shell-v2");
  const map = document.getElementById("map");
  const surface = document.getElementById("map-state-surface");
  if (!shell || !map || !surface) return () => undefined;

  const update = (): void => {
    const mapState = map.dataset.mapState;
    const visualState =
      mapState === "ready"
        ? "ready"
        : mapState === "error"
          ? "provider-unavailable"
          : "loading";
    shell.dataset.homeVisualState = visualState;
    surface.dataset.state = visualState;
    surface.setAttribute("aria-hidden", String(visualState === "ready"));
  };

  const MutationObserverConstructor = document.defaultView?.MutationObserver;
  const observer = MutationObserverConstructor
    ? new MutationObserverConstructor(update)
    : undefined;
  observer?.observe(map, {
    attributes: true,
    attributeFilter: ["data-map-state", "data-map-provider", "data-map-mode"],
  });
  update();

  return () => observer?.disconnect();
}

function composeUnifiedAssistantDock(document: Document): HTMLElement | null {
  const shell = document.querySelector<HTMLElement>(".md-tourist-shell-v2");
  const messages = document.getElementById("assistant-messages");
  const categories = document.getElementById("assistant-category-rail");
  const composer = document.getElementById("assistant-input-area");
  const navigation = document.getElementById("home-bottom-navigation");
  if (!shell || !messages || !categories || !composer || !navigation)
    return null;

  let dock = document.getElementById("unified-assistant-dock");
  if (!(dock instanceof HTMLElement)) {
    dock = document.createElement("section");
    dock.id = "unified-assistant-dock";
    dock.className = "md-unified-assistant-dock";
    dock.setAttribute("aria-label", "Assistente e navegação principal");
    dock.dataset.unifiedAssistantDock = "true";
    messages.before(dock);
  }

  let grabber = dock.querySelector<HTMLElement>(".md-unified-dock-grabber");
  if (!grabber) {
    grabber = document.createElement("div");
    grabber.className = "md-unified-dock-grabber";
    grabber.setAttribute("aria-hidden", "true");
  }

  messages.classList.add("md-assistant-message-region");
  messages.setAttribute("role", "region");
  messages.removeAttribute("aria-modal");
  messages.removeAttribute("tabindex");
  messages
    .querySelector<HTMLElement>(".messages-area")
    ?.classList.add("md-assistant-message-scroll");

  dock.append(grabber, messages, categories, composer, navigation);

  categories.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>(
      "[data-assistant-category]",
    );
    const value = button?.dataset.assistantCategory?.trim();
    if (!button || !value) return;

    document.dispatchEvent(
      new CustomEvent("morro:assistant-option-selected", {
        detail: { value, source: "unified-category-rail" },
      }),
    );
  });

  const categoryScroller = categories.querySelector<HTMLElement>(
    ".md-assistant-category-scroll",
  );
  const categoryScrollHint = categories.querySelector<HTMLElement>(
    "[data-category-scroll-hint]",
  );
  const synchronizeCategoryScrollHint = (): void => {
    if (!categoryScroller || !categoryScrollHint) return;
    const lastOption = categoryScroller.lastElementChild;
    if (!(lastOption instanceof HTMLElement)) {
      categoryScrollHint.hidden = true;
      categories.removeAttribute("data-has-scroll-forward");
      return;
    }

    const scrollerRect = categoryScroller.getBoundingClientRect();
    const lastOptionRect = lastOption.getBoundingClientRect();
    const isRtl =
      document.defaultView?.getComputedStyle(categoryScroller).direction ===
      "rtl";
    const hasForwardOverflow = isRtl
      ? lastOptionRect.left < scrollerRect.left - 1
      : lastOptionRect.right > scrollerRect.right + 1;

    categoryScrollHint.hidden = !hasForwardOverflow;
    categories.toggleAttribute("data-has-scroll-forward", hasForwardOverflow);
  };

  const scrollCategoryRailForward = (): void => {
    if (!categoryScroller || !categoryScrollHint) return;
    const isRtl =
      document.defaultView?.getComputedStyle(categoryScroller).direction ===
      "rtl";
    const step = Math.max(120, Math.floor(categoryScroller.clientWidth * 0.72));
    categoryScroller.scrollBy({
      left: isRtl ? -step : step,
      behavior: "smooth",
    });
  };

  categoryScrollHint?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    scrollCategoryRailForward();
  });

  categoryScroller?.addEventListener("scroll", synchronizeCategoryScrollHint, {
    passive: true,
  });
  document.defaultView?.addEventListener(
    "resize",
    synchronizeCategoryScrollHint,
  );
  const CategoryResizeObserver = document.defaultView?.ResizeObserver;
  const categoryResizeObserver = CategoryResizeObserver
    ? new CategoryResizeObserver(synchronizeCategoryScrollHint)
    : undefined;
  if (categoryScroller) categoryResizeObserver?.observe(categoryScroller);
  const CategoryMutationObserver = document.defaultView?.MutationObserver;
  const categoryMutationObserver = CategoryMutationObserver
    ? new CategoryMutationObserver(synchronizeCategoryScrollHint)
    : undefined;
  categoryMutationObserver?.observe(categoryScroller ?? categories, {
    childList: true,
    subtree: true,
  });
  synchronizeCategoryScrollHint();

  const synchronizeCategorySelection = (): void => {
    const activeCategory =
      document.getElementById("map")?.dataset.exploreCategory ?? null;
    categories
      .querySelectorAll<HTMLButtonElement>("[data-assistant-category]")
      .forEach((button) => {
        button.setAttribute(
          "aria-pressed",
          String(
            Boolean(activeCategory) &&
              button.dataset.assistantCategory === activeCategory,
          ),
        );
      });
  };
  document.addEventListener(
    "morro:explore-state-changed",
    synchronizeCategorySelection,
  );
  synchronizeCategorySelection();

  document.body.dataset.mdUnifiedDock = "true";
  return dock;
}

function synchronizeUnifiedAssistantDockInset(
  document: Document,
  dock: HTMLElement | null,
): void {
  if (!dock) return;
  const root = document.documentElement;
  const update = (): void => {
    const height = Math.max(0, Math.ceil(dock.getBoundingClientRect().height));
    root.style.setProperty("--md-unified-dock-height", `${height}px`);
    root.style.setProperty(
      "--md-unified-dock-map-inset",
      `${Math.max(0, height + 16)}px`,
    );
  };

  update();
  const ResizeObserverConstructor = document.defaultView?.ResizeObserver;
  const resizeObserver = ResizeObserverConstructor
    ? new ResizeObserverConstructor(update)
    : undefined;
  // Observe the same border box measured by getBoundingClientRect().
  resizeObserver?.observe(dock, { box: "border-box" });
  document.defaultView?.addEventListener("resize", update);
  document.defaultView?.visualViewport?.addEventListener("resize", update);
}

function synchronizeAssistantLayout(document: Document): void {
  const assistantMessages = document.getElementById("assistant-messages");
  const messagesArea =
    assistantMessages?.querySelector<HTMLElement>(".messages-area");
  if (!(assistantMessages instanceof HTMLElement) || !messagesArea) {
    return;
  }

  // The presenter is reused, but its heading is replaced for each detail render.
  // Image fallback, font readiness and resize must not restart the reading position.
  let anchoredDetailHeading: HTMLElement | null = null;
  let readingDetail = false;
  let previousLatestMessage: HTMLElement | undefined;

  const update = (): void => {
    const textMessages = Array.from(
      messagesArea.querySelectorAll<HTMLElement>(
        ".message:not(.carousel-container)",
      ),
    );
    const carouselContainers = messagesArea.querySelectorAll(
      ".carousel-container, .assistant-photo-carousel",
    );
    const richInteractiveContainers = messagesArea.querySelectorAll(
      '.assistant-options:not([data-assistant-command-source="legacy-category-routing"]):not(.md-contextual-rail-source), #assistant-category-results:not(.md-contextual-rail-source), .assistant-photo-carousel, .assistant-photo-back-options, .md-assistant-place-detail-message[data-place-detail-visual="true"]',
    );
    const totalTextLength = textMessages.reduce(
      (total, message) => total + (message.textContent?.length ?? 0),
      0,
    );

    assistantMessages.classList.remove(
      "has-long-text",
      "has-short-text",
      "has-mixed-content",
      "has-rich-content",
    );

    if (totalTextLength > 500) {
      assistantMessages.classList.add("has-long-text");
    } else if (totalTextLength < 100) {
      assistantMessages.classList.add("has-short-text");
    }

    if (textMessages.length > 0 && carouselContainers.length > 0) {
      assistantMessages.classList.add("has-mixed-content");
    }
    if (richInteractiveContainers.length > 0) {
      assistantMessages.classList.add("has-rich-content");
    }

    const hasOverflow = messagesArea.scrollHeight > messagesArea.clientHeight;
    assistantMessages.classList.toggle("has-overflow", hasOverflow);

    const messageNodes = Array.from(
      messagesArea.querySelectorAll<HTMLElement>(".message"),
    );
    const isInitialWelcome =
      messageNodes.length === 1 &&
      messageNodes[0]?.getAttribute("data-i18n") ===
        "assistant_welcome_message";

    const latestMessage = messageNodes.at(-1);
    const visualDetail = messageNodes
      .slice()
      .reverse()
      .find(
        (message) =>
          message.dataset.placeDetailVisual === "true" &&
          !message.hidden &&
          !message.classList.contains("hidden") &&
          message.getAttribute("aria-hidden") !== "true",
      );
    const detailHeading =
      visualDetail?.querySelector<HTMLElement>(
        ".md-assistant-place-detail-title",
      ) ?? null;
    const isNewDetailRender = detailHeading !== anchoredDetailHeading;
    if (isNewDetailRender) {
      readingDetail = Boolean(detailHeading);
    } else if (latestMessage !== previousLatestMessage) {
      // A subsequent conversation response owns scrolling again. A reused detail
      // can still become current later, even when it is not last in DOM order.
      readingDetail = false;
    }
    previousLatestMessage = latestMessage;

    if (detailHeading && visualDetail && readingDetail) {
      if (isNewDetailRender) {
        // The semantic heading identifies each render; the card starts with its
        // hero visually. Anchor the card so the photograph is not skipped.
        messagesArea.scrollTop = Math.max(
          0,
          messagesArea.scrollTop +
            visualDetail.getBoundingClientRect().top -
            messagesArea.getBoundingClientRect().top -
            messagesArea.clientTop,
        );
      }
    } else {
      if (isInitialWelcome) {
        messagesArea.scrollTop = 0;
      } else if (hasOverflow) {
        messagesArea.scrollTop = messagesArea.scrollHeight;
      }
    }
    anchoredDetailHeading = detailHeading;
  };

  update();
  document.defaultView?.addEventListener("resize", update);
  const MutationObserverConstructor = document.defaultView?.MutationObserver;
  const mutationObserver = MutationObserverConstructor
    ? new MutationObserverConstructor(update)
    : undefined;
  mutationObserver?.observe(messagesArea, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "aria-hidden"],
  });
  void document.fonts.ready.then(update);
}

export async function resolvePublicDestinationPath(
  fetcher: typeof fetch,
  destinationId: string,
): Promise<string | null> {
  const paths =
    destinationId === MORRO_DESTINATION_ID
      ? ["/d/morro-de-sao-paulo", "/"]
      : destinationId === ITACARE_DESTINATION_ID
        ? ["/d/itacare"]
        : [];

  for (const path of paths) {
    try {
      const resolved = await loadPublicDestination(fetcher, path, {});
      if (
        resolved.destination.id === destinationId &&
        resolved.destination.modules.map === true
      )
        return path;
    } catch {
      // Unavailable or unproven destinations stay out of public navigation.
    }
  }
  return null;
}

function mountDestinationSwitcher(root: HTMLElement, view: Window | null) {
  const button = root.querySelector<HTMLButtonElement>(
    "[data-destination-switcher]",
  );
  const targetId = button?.dataset.destinationId;
  if (!button || !targetId || !view?.fetch) return;

  const currentPath = view.location.pathname;
  button.addEventListener("click", () => {
    const targetPath = button.dataset.destinationPath;
    if (targetPath) view.location.assign(targetPath);
  });

  void resolvePublicDestinationPath(view.fetch.bind(view), targetId)
    .then((targetPath) => {
      if (!targetPath || view.location.pathname !== currentPath) return;
      button.dataset.destinationPath = targetPath;
      button.hidden = false;
    })
    .catch(() => {});
}

function revealBooking(root: HTMLElement, data: ResolvedPublicDestination) {
  const { destination, source } = data;
  if (
    source !== "destination-owner" ||
    destination.id !== "morro-de-sao-paulo" ||
    destination.modules.marketplace !== true ||
    destination.modules.booking !== true
  )
    return;
  const link = root.querySelector<HTMLTemplateElement>(
    "template[data-booking-link]",
  );
  link?.replaceWith(link.content);
}

export function mountAppShell({ document }: AppShellMountOptions): HTMLElement {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Morro Digital app root '#app' was not found.");
  }

  root.innerHTML = createAppShellMarkup(document);
  const view = document.defaultView;
  mountDestinationSwitcher(root, view);
  if (view?.fetch && root.querySelector("template[data-booking-link]")) {
    const path = view.location.pathname;
    void loadPublicDestination(
      view.fetch.bind(view),
      path,
      document.documentElement.dataset,
    )
      .then((data) => {
        if (view.location.pathname === path) revealBooking(root, data);
      })
      .catch(() => {});
  }
  const unifiedDock = composeUnifiedAssistantDock(document);
  synchronizeHomeVisualState(document);
  synchronizeAssistantLayout(document);
  synchronizeUnifiedAssistantDockInset(document, unifiedDock);
  return root;
}
