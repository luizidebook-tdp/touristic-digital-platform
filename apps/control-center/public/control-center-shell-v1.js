import { createDashboardAuthClient } from "@touristic/auth-browser";
import { parseControlCenterHash } from "./control-center-route.js";

const app = document.querySelector("#app");
const nav = document.querySelector("#main-nav");
const menuButton = document.querySelector("#menu-button");
const backdrop = document.querySelector("#sidebar-backdrop");
const notificationButton = document.querySelector("#notification-button");
const notificationPanel = document.querySelector("#notification-panel");
const profileButton = document.querySelector("#profile-button");
const userMenuPanel = document.querySelector("#user-menu-panel");
const userMenuLogout = document.querySelector("#user-menu-logout");
const logoutButton = document.querySelector("#logout-button");
const actorCard = document.querySelector("#actor-card");
const profileName = document.querySelector("#profile-name");
const profileAvatar = document.querySelector("#profile-avatar");
const userMenuName = document.querySelector("#user-menu-name");
const userMenuRole = document.querySelector("#user-menu-role");
const globalScope = document.querySelector("#global-scope");
const destinationSelector = document.querySelector("#destination-selector");

const shellAuth = createDashboardAuthClient({
  fetchFn: globalThis.fetch.bind(globalThis),
  storage: globalThis.sessionStorage,
  location: globalThis.location,
});

const selectedNavKey = "md_control_center_shell_nav_v1";
const destinationContextKey = "md_control_center_destination_context_v1";
const destinationScopeKey = "md_control_center_destination_scope_v1";

const groups = [
  {
    key: "general",
    label: "Visão geral",
    icon: "globe",
    items: [
      {
        key: "global",
        label: "Resumo",
        view: "overview",
        icon: "home",
        canonical: true,
      },
      {
        key: "indicators",
        label: "Indicadores",
        view: "overview",
        section: ".home-kpi-grid",
        icon: "home",
      },
      {
        key: "pending",
        label: "Pendências",
        view: "overview",
        section: "[data-home-attention]",
        icon: "audit",
      },
      {
        key: "activity",
        label: "Atividade recente",
        view: "overview",
        section: "[data-home-recent]",
        icon: "audit",
      },
    ],
  },
  {
    key: "destination",
    label: "Destino",
    icon: "globe",
    items: [
      {
        key: "overview",
        label: "Resumo do destino",
        view: "overview",
        scope: "destination",
        icon: "home",
      },
      {
        key: "destination-info",
        label: "Informações",
        view: "destinations",
        scope: "destination",
        detail: true,
        icon: "globe",
      },
      {
        key: "destination-content",
        label: "Locais e conteúdo",
        view: "content",
        scope: "destination",
        icon: "building",
      },
      {
        key: "destination-businesses",
        label: "Empresas do destino",
        view: "businesses",
        scope: "destination",
        icon: "building",
      },
      {
        key: "businesses",
        label: "Empresas · diretório global",
        view: "businesses",
        icon: "building",
        canonical: true,
      },
      {
        key: "destination-settings",
        label: "Configurações",
        icon: "settings",
        disabled: true,
      },
    ],
  },
  {
    key: "crm",
    label: "CRM",
    icon: "chat",
    items: [
      {
        key: "crm",
        label: "Funil de vendas",
        view: "crm",
        icon: "chat",
        canonical: true,
      },
      {
        key: "crm-contacts",
        label: "Empresas e contatos",
        icon: "users",
        disabled: true,
      },
      {
        key: "crm-proposals",
        label: "Planos e propostas",
        icon: "audit",
        disabled: true,
      },
      {
        key: "crm-contracts",
        label: "Contratos e renovações",
        icon: "audit",
        disabled: true,
      },
    ],
  },
  {
    key: "affiliates",
    label: "Afiliados",
    icon: "network",
    items: [
      {
        key: "affiliates",
        label: "Participantes",
        view: "affiliates",
        icon: "network",
        canonical: true,
      },
      {
        key: "affiliate-conversions",
        label: "Indicações e conversões",
        icon: "network",
        disabled: true,
      },
      {
        key: "affiliate-commissions",
        label: "Comissões do programa",
        icon: "percent",
        disabled: true,
      },
      {
        key: "affiliate-settings",
        label: "Configurações",
        icon: "settings",
        disabled: true,
      },
      {
        key: "affiliate-self",
        label: "Minha participação",
        icon: "users",
        disabled: true,
      },
    ],
  },
  {
    key: "platform",
    label: "Plataforma",
    icon: "settings",
    items: [
      {
        key: "users",
        label: "Usuários e acessos",
        view: "users",
        icon: "users",
        canonical: true,
      },
      {
        key: "settings",
        label: "Configurações gerais",
        view: "settings",
        icon: "settings",
        canonical: true,
      },
      {
        key: "integrations",
        label: "Integrações",
        icon: "link",
        disabled: true,
      },
      {
        key: "audit",
        label: "Auditoria",
        view: "audit",
        icon: "audit",
        canonical: true,
      },
      {
        key: "system",
        label: "Sistema",
        view: "system",
        icon: "server",
        canonical: true,
      },
      {
        key: "support",
        label: "Atendimento e diagnóstico",
        view: "support",
        icon: "headset",
        canonical: true,
      },
      {
        key: "products",
        label: "Produtos",
        view: "products",
        icon: "box",
        canonical: true,
        legacy: true,
      },
      {
        key: "offers",
        label: "Ofertas",
        view: "products",
        icon: "tag",
        legacy: true,
      },
      {
        key: "reservations",
        label: "Reservas",
        view: "reservations",
        icon: "calendar",
        canonical: true,
        legacy: true,
      },
      {
        key: "ticketing",
        label: "Ticketing",
        view: "ticketing",
        icon: "ticket",
        canonical: true,
        legacy: true,
      },
      {
        key: "checkin",
        label: "Check-in",
        view: "ticketing",
        icon: "check",
        legacy: true,
      },
      {
        key: "orders",
        label: "Pedidos",
        view: "orders",
        icon: "cart",
        canonical: true,
        legacy: true,
      },
      {
        key: "payments",
        label: "Pagamentos",
        view: "financial",
        icon: "card",
        canonical: true,
        legacy: true,
      },
      {
        key: "refunds",
        label: "Reembolsos",
        view: "financial",
        icon: "return",
        legacy: true,
      },
      {
        key: "commissions",
        label: "Comissões",
        view: "financial",
        icon: "percent",
        legacy: true,
      },
    ],
  },
];

const allItems = groups.flatMap((group) => group.items);
let readableDestinations = new Set();
let activeContentDestinations = new Set();
let destinationLoadState = "loading";
let pendingOverviewSection = null;

const iconPaths = {
  globe:
    '<circle cx="12" cy="12" r="8"></circle><path d="M4 12h16M12 4a13 13 0 0 1 0 16M12 4a13 13 0 0 0 0 16"></path>',
  home: '<path d="m4 11 8-7 8 7v8a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z"></path>',
  building: '<path d="M5 20V5h10v15M15 9h4v11M8 8h4M8 12h4M8 16h4"></path>',
  users:
    '<circle cx="9" cy="8" r="3"></circle><path d="M3.5 19c.7-3 2.5-5 5.5-5s4.8 2 5.5 5M16 6.5a2.5 2.5 0 0 1 0 5M16 14c2.2.2 3.7 1.7 4.2 4"></path>',
  network:
    '<circle cx="6" cy="7" r="2"></circle><circle cx="18" cy="7" r="2"></circle><circle cx="12" cy="18" r="2"></circle><path d="m7.7 8.1 3.1 7.6M16.3 8.1l-3.1 7.6M8 7h8"></path>',
  chat: '<path d="M5 5h14v10H9l-4 4z"></path><path d="M8 9h8M8 12h5"></path>',
  box: '<path d="m4 7 8-4 8 4-8 4zM4 7v10l8 4 8-4V7M12 11v10"></path>',
  tag: '<path d="M4 5v6l8 8 7-7-8-8H5a1 1 0 0 0-1 1Z"></path><circle cx="8" cy="8" r="1"></circle>',
  calendar:
    '<rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M8 3v4M16 3v4M4 10h16"></path>',
  ticket:
    '<path d="M4 8a2 2 0 0 0 0 4v5h16v-5a2 2 0 0 0 0-4V5H4z"></path><path d="M12 7v8"></path>',
  check:
    '<circle cx="12" cy="12" r="8"></circle><path d="m8.5 12 2.2 2.2 4.8-5"></path>',
  cart: '<path d="M3 5h2l2 10h10l2-7H6M9 19h.01M17 19h.01"></path>',
  card: '<rect x="3" y="6" width="18" height="12" rx="2"></rect><path d="M3 10h18M7 15h4"></path>',
  return: '<path d="M8 7H5v-3M5 7a8 8 0 1 1-1 9"></path>',
  percent:
    '<path d="m7 17 10-10"></path><circle cx="7" cy="7" r="2"></circle><circle cx="17" cy="17" r="2"></circle>',
  headset:
    '<path d="M4 13v-2a8 8 0 0 1 16 0v2M4 13h3v6H5a1 1 0 0 1-1-1zM20 13h-3v6h2a1 1 0 0 0 1-1zM17 19c0 1.1-1.8 2-4 2"></path>',
  audit: '<path d="M7 4h10v16H7zM9 4V2h6v2M10 9h4M10 13h4M10 17h3"></path>',
  server:
    '<rect x="4" y="4" width="16" height="6" rx="1"></rect><rect x="4" y="14" width="16" height="6" rx="1"></rect><path d="M8 7h.01M8 17h.01"></path>',
  link: '<path d="M10 13a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 0 0-5.7-5.7L11 6.3M14 11a4 4 0 0 0-5.7 0L6 13.3A4 4 0 0 0 11.7 19l1.3-1.3"></path>',
  settings:
    '<circle cx="12" cy="12" r="3"></circle><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.4 1a8 8 0 0 0-1.7-1L14.5 3h-5l-.4 3.1a8 8 0 0 0-1.7 1l-2.4-1-2 3.4L5.1 11a7 7 0 0 0 0 2L3 14.5l2 3.4 2.4-1a8 8 0 0 0 1.7 1l.4 3.1h5l.4-3.1a8 8 0 0 0 1.7-1l2.4 1 2-3.4-2.1-1.5a7 7 0 0 0 .1-1Z"></path>',
};

function icon(name) {
  return (
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    (iconPaths[name] || iconPaths.home) +
    "</svg>"
  );
}

function routeFromHash() {
  return parseControlCenterHash(globalThis.location.hash).view;
}

function selectedItem() {
  const route = routeFromHash();
  const stored = globalThis.sessionStorage.getItem(selectedNavKey);
  const scope = globalThis.sessionStorage.getItem(destinationScopeKey);
  if (route === "businesses") {
    const filters = businessListFilters();
    if (filters) {
      const key = filters.get("destinationId")
        ? "destination-businesses"
        : "businesses";
      return allItems.find((item) => item.key === key);
    }
  }
  if (route === "content") {
    const { query } = parseControlCenterHash(globalThis.location.hash);
    return scope === "destination" &&
      query === "destinationId=" + encodeURIComponent(readDestinationContext())
      ? allItems.find((item) => item.key === "destination-content")
      : null;
  }
  if (route === "destinations") {
    const { detail } = parseControlCenterHash(globalThis.location.hash);
    return scope === "destination" &&
      detail === encodeURIComponent(readDestinationContext())
      ? allItems.find((item) => item.key === "destination-info")
      : null;
  }
  if (route === "overview" && scope === "destination") {
    return allItems.find((item) => item.key === "overview");
  }
  const storedItem = allItems.find((item) => item.key === stored);
  if (storedItem?.view === route && storedItem.key !== "overview")
    return storedItem;
  return (
    allItems.find((item) => item.view === route && item.canonical) ||
    allItems.find((item) => item.view === route) ||
    null
  );
}

function navHref(item) {
  if (item.disabled) return null;
  if (item.scope === "destination") {
    const id = readDestinationContext();
    if (!readableDestinations.has(id)) return null;
    if (item.key === "destination-businesses")
      return "#businesses?destinationId=" + encodeURIComponent(id);
    if (item.key === "destination-content")
      return activeContentDestinations.has(id)
        ? "#content?destinationId=" + encodeURIComponent(id)
        : null;
    if (item.detail) return "#destinations:" + encodeURIComponent(id);
  }
  return "#" + item.view;
}

function navButton(item) {
  const href = navHref(item);
  const contents =
    '<span class="nav-icon">' +
    icon(item.icon) +
    "</span><span>" +
    item.label +
    (href ? "" : " · Indisponível") +
    "</span>";
  if (!href) {
    return (
      '<button type="button" class="nav-item" data-shell-key="' +
      item.key +
      '" disabled aria-label="' +
      item.label +
      '" title="Integração indisponível">' +
      contents +
      "</button>"
    );
  }
  const coreRoute = item.canonical ? ' data-view="' + item.view + '"' : "";
  return (
    '<a class="nav-item" data-shell-key="' +
    item.key +
    '" data-shell-view="' +
    item.view +
    '"' +
    coreRoute +
    ' href="' +
    href +
    '">' +
    contents +
    "</a>"
  );
}

function setGroupExpanded(group, expanded) {
  const toggle = group.querySelector("[data-shell-root]");
  const panel = group.querySelector(".nav-group-items");
  toggle.setAttribute("aria-expanded", String(expanded));
  panel.hidden = !expanded;
}

let lastActiveNavKey = null;

function rebuildNav() {
  if (!nav) return;
  if (nav.querySelector("[data-shell-root]")) {
    syncActive();
    return;
  }
  lastActiveNavKey = null;
  nav.innerHTML = groups
    .map((group) => {
      const panel = "cc-nav-panel-" + group.key;
      const main = group.items.filter((item) => !item.legacy);
      const legacy = group.items.filter((item) => item.legacy);
      return (
        '<section class="nav-group" aria-label="' +
        group.label +
        '"><button type="button" class="nav-item nav-root" data-shell-root="' +
        group.key +
        '" aria-label="' +
        group.label +
        '" aria-controls="' +
        panel +
        '" aria-expanded="false"><span class="nav-icon">' +
        icon(group.icon) +
        "</span><span>" +
        group.label +
        '</span><span class="nav-root-chevron" aria-hidden="true">⌄</span></button>' +
        '<div class="nav-group-items" id="' +
        panel +
        '" hidden>' +
        main.map(navButton).join("") +
        (legacy.length
          ? '<p class="nav-group-label">Acessos globais existentes</p>' +
            legacy.map(navButton).join("")
          : "") +
        "</div></section>"
      );
    })
    .join("");
  syncActive();
}

function refreshDestinationLinks() {
  for (const item of allItems.filter(
    (entry) => entry.scope === "destination",
  )) {
    const old = nav?.querySelector('[data-shell-key="' + item.key + '"]');
    if (!old) continue;
    const focused = document.activeElement === old;
    const template = document.createElement("template");
    template.innerHTML = navButton(item);
    const next = template.content.firstElementChild;
    old.replaceWith(next);
    if (focused) {
      if (next.disabled)
        next.closest(".nav-group")?.querySelector("[data-shell-root]")?.focus();
      else next.focus();
    }
  }
  syncActive();
}

function syncActive() {
  if (!nav) return;
  const selected = selectedItem();
  let activeKey = null;
  nav.querySelectorAll("[data-shell-key]").forEach((button) => {
    const active =
      !button.disabled && button.dataset.shellKey === selected?.key;
    button.classList.toggle("active", active);
    if (active) {
      button.setAttribute("aria-current", "page");
      activeKey = button.dataset.shellKey;
      if (activeKey !== lastActiveNavKey) {
        setGroupExpanded(button.closest(".nav-group"), true);
      }
    } else button.removeAttribute("aria-current");
  });
  lastActiveNavKey = activeKey;
}

function changeScope(scope, destinationId = readDestinationContext()) {
  if (scope === "destination" && !readableDestinations.has(destinationId))
    return false;
  if (scope === "destination")
    globalThis.sessionStorage.setItem(destinationContextKey, destinationId);
  globalThis.sessionStorage.setItem(destinationScopeKey, scope);
  syncScopeControls();
  return true;
}

function announceScope(scope) {
  globalThis.dispatchEvent(
    new CustomEvent("md:destination-context-changed", {
      detail: { scope, destinationId: readDestinationContext() || null },
    }),
  );
}

function scrollOverviewSection() {
  if (!pendingOverviewSection || routeFromHash() !== "overview") return;
  const content = document.querySelector(
    '#content[data-rendered-view="overview"][aria-busy="false"]',
  );
  const section = content?.querySelector(pendingOverviewSection);
  if (section) {
    pendingOverviewSection = null;
    section.scrollIntoView({ block: "start", inline: "nearest" });
  }
}

function businessListFilters() {
  if (routeFromHash() !== "businesses") return null;
  const { detail, query } = parseControlCenterHash(globalThis.location.hash);
  return detail === undefined ? new URLSearchParams(query) : null;
}

function readDestinationContext() {
  // The directory filter also determines the destination links while on the list.
  // Never persist a URL parameter as authorization for creating a record.
  const ids = businessListFilters()?.getAll("destinationId");
  if (ids?.length > 1) return "";
  if (ids?.[0]) return ids[0];
  return globalThis.sessionStorage.getItem(destinationContextKey) || "";
}

function syncScopeControls() {
  if (!globalScope || !destinationSelector) return;
  const ids = businessListFilters()?.getAll("destinationId");
  const all = ids && ids.length <= 1 && !ids[0];
  const scope = ids
    ? all
      ? "global"
      : "destination"
    : globalThis.sessionStorage.getItem(destinationScopeKey) || "global";
  globalScope.setAttribute("aria-pressed", String(scope === "global"));
  destinationSelector.dataset.scope = scope;
  const current = all ? "" : readDestinationContext();
  const available = readableDestinations.has(current);
  const state =
    destinationLoadState === "loading"
      ? "loading"
      : available || (all && readableDestinations.size)
        ? "ready"
        : "unavailable";
  destinationSelector.dataset.state = state;
  destinationSelector.disabled = readableDestinations.size === 0;
  const placeholder = destinationSelector.querySelector('option[value=""]');
  if (placeholder) {
    placeholder.textContent =
      state === "loading"
        ? "Carregando destinos"
        : scope === "destination" || current || !readableDestinations.size
          ? "Destino indisponível"
          : all
            ? "Todos os destinos"
            : "Selecione um destino";
  }
  const onDocument =
    state === "ready" &&
    routeFromHash() === "content" &&
    Boolean(parseControlCenterHash(globalThis.location.hash).detail);
  if (onDocument && placeholder) placeholder.textContent = "Destino na ficha";
  destinationSelector.value = available && !onDocument ? current : "";
  destinationSelector.title =
    state === "unavailable"
      ? "Destino indisponível. Selecione outro destino ou retorne à Visão Global."
      : state === "loading"
        ? "Carregando destinos"
        : "";
}

function renderDestinationOptions(readable) {
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.disabled = true;
  const options = readable.map((destination) => {
    const option = document.createElement("option");
    option.value = destination.id;
    option.textContent =
      destination.branding?.name ||
      destination.branding?.shortName ||
      destination.id;
    return option;
  });
  destinationSelector.replaceChildren(placeholder, ...options);
}

async function hydrateDestinationSelector() {
  if (!destinationSelector) return;
  readableDestinations = new Set();
  activeContentDestinations = new Set();
  destinationLoadState = "loading";
  renderDestinationOptions([]);
  refreshDestinationLinks();
  syncScopeControls();
  try {
    const response = await shellAuth.secureFetch("/api/admin/v1/destinations", {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error("DESTINATION_CONTEXT_UNAVAILABLE");
    const body = await response.json();
    const destinations = Array.isArray(body?.destinations)
      ? body.destinations
      : [];
    const readable = destinations.filter(
      (destination) => typeof destination?.id === "string" && destination.id,
    );
    readableDestinations = new Set(
      readable.map((destination) => destination.id),
    );
    if (readableDestinations.size === readable.length)
      activeContentDestinations = new Set(
        readable.filter((d) => d.status === "active").map((d) => d.id),
      );
    destinationLoadState = readable.length ? "ready" : "unavailable";
    renderDestinationOptions(readable);

    const stored = readDestinationContext();
    const scope = globalThis.sessionStorage.getItem(destinationScopeKey);
    // A default is allowed only for a pristine Global context. An existing
    // destination (including a missing ID in destination scope) is never
    // replaced by another authorized destination implicitly.
    if (!stored && scope !== "destination" && readable.length) {
      const fallback =
        readable.find((destination) => destination.status === "active")?.id ||
        readable[0].id;
      globalThis.sessionStorage.setItem(destinationContextKey, fallback);
    }
  } catch {
    readableDestinations = new Set();
    destinationLoadState = "unavailable";
    renderDestinationOptions([]);
  }
  refreshDestinationLinks();
  syncScopeControls();
  if (
    routeFromHash() === "overview" &&
    globalThis.sessionStorage.getItem(destinationScopeKey) === "destination"
  ) {
    announceScope("destination");
  }
}

function selectDestinationContext(destinationId) {
  if (!readableDestinations.has(destinationId)) {
    syncScopeControls();
    return;
  }
  const filters = businessListFilters();
  if (filters && !document.querySelector("#business-cms-wizard[open]")) {
    const field = document.querySelector(
      '#business-cms-filter-form select[name="destinationId"]',
    );
    if (field) {
      if (
        field.disabled ||
        !Array.from(field.options).some((o) => o.value === destinationId)
      ) {
        syncScopeControls();
        return;
      }
      field.value = destinationId;
      field.form.requestSubmit();
    } else {
      // During a pending GET the form is absent. Keep the committed filters.
      filters.set("destinationId", destinationId);
      globalThis.location.hash = "#businesses?" + filters.toString();
    }
    return;
  }
  // Show the committed context while the proposed value awaits consent.
  syncScopeControls();
  // A destination switch cannot relabel an already rendered global/detail page.
  // Until the form-specific dirty guard is integrated, require explicit consent
  // before leaving any non-overview surface.
  if (
    routeFromHash() !== "overview" &&
    !globalThis.confirm(
      "Alterar o destino e voltar ao resumo? Alterações não salvas poderão ser perdidas.",
    )
  ) {
    syncScopeControls();
    return;
  }
  if (!changeScope("destination", destinationId)) return;
  globalThis.sessionStorage.setItem(selectedNavKey, "overview");
  pendingOverviewSection = null;
  refreshDestinationLinks();
  if (routeFromHash() === "overview") announceScope("destination");
  else globalThis.location.hash = "#overview";
}

function closeSidebar({ restoreFocus = false } = {}) {
  if (!app) return;
  app.classList.remove("menu-open", "sidebar-open");
  if (backdrop) backdrop.hidden = true;
  if (menuButton) {
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-label", "Abrir navegação");
    if (restoreFocus) menuButton.focus();
  }
}

function syncSidebarState() {
  if (!app || !menuButton || !backdrop) return;
  const open =
    app.classList.contains("menu-open") ||
    app.classList.contains("sidebar-open");
  menuButton.setAttribute("aria-expanded", String(open));
  menuButton.setAttribute(
    "aria-label",
    open ? "Fechar navegação" : "Abrir navegação",
  );
  backdrop.hidden = !open;
}

function togglePopover(button, panel) {
  if (!button || !panel) return;
  const opening = panel.hidden;
  for (const [otherButton, otherPanel] of [
    [notificationButton, notificationPanel],
    [profileButton, userMenuPanel],
  ]) {
    if (otherPanel && otherPanel !== panel) otherPanel.hidden = true;
    if (otherButton && otherButton !== button)
      otherButton.setAttribute("aria-expanded", "false");
  }
  panel.hidden = !opening;
  button.setAttribute("aria-expanded", String(opening));
}

function closePopovers() {
  for (const [button, panel] of [
    [notificationButton, notificationPanel],
    [profileButton, userMenuPanel],
  ]) {
    if (panel) panel.hidden = true;
    if (button) button.setAttribute("aria-expanded", "false");
  }
}

function syncActorIdentity() {
  if (!actorCard) return;
  const text = actorCard.textContent?.trim();
  if (!text) return;
  const strong = actorCard.querySelector("strong")?.textContent?.trim();
  const name = strong || text.split(/\s+/u)[0] || "Admin";
  if (profileName) profileName.textContent = name;
  if (profileAvatar)
    profileAvatar.textContent = name.charAt(0).toLocaleUpperCase("pt-BR");
  if (userMenuName) userMenuName.textContent = name;
  if (userMenuRole) {
    const role = [...actorCard.querySelectorAll("*")]
      .map((node) => node.textContent?.trim())
      .find((value) => value && /OWNER|ADMIN|SUPPORT|AUDITOR/u.test(value));
    userMenuRole.textContent = role || "Sessão protegida";
  }
}

nav?.addEventListener(
  "click",
  (event) => {
    const root = event.target.closest("[data-shell-root]");
    if (root) {
      setGroupExpanded(
        root.closest(".nav-group"),
        root.getAttribute("aria-expanded") !== "true",
      );
      return;
    }
    const button = event.target.closest("[data-shell-key]");
    if (!button || button.disabled) return;
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    ) {
      event.stopPropagation();
      return;
    }
    const item = allItems.find(
      (entry) => entry.key === button.dataset.shellKey,
    );
    if (!item) return;
    event.preventDefault();
    const target = navHref(item);
    if (!target || !changeScope(item.scope || "global")) {
      event.stopPropagation();
      return;
    }
    globalThis.sessionStorage.setItem(selectedNavKey, item.key);
    pendingOverviewSection = item.section || null;
    syncActive();
    if (!button.hasAttribute("data-view")) {
      if (
        globalThis.location.hash === target &&
        (item.view === "overview" || item.key === "destination-content")
      ) {
        announceScope(item.scope || "global");
      } else globalThis.location.hash = target;
    }
    if (globalThis.matchMedia("(max-width: 1199px)").matches) closeSidebar();
  },
  true,
);

const observedContent = document.querySelector("#content");
if (observedContent) {
  new MutationObserver(scrollOverviewSection).observe(observedContent, {
    attributes: true,
    attributeFilter: ["data-rendered-view", "aria-busy"],
  });
}

nav?.addEventListener("focusin", (event) => {
  const item = event.target.closest(".nav-item");
  item?.scrollIntoView({ block: "nearest", inline: "nearest" });
});

menuButton?.addEventListener("click", () => {
  queueMicrotask(() => {
    if (app?.classList.contains("menu-open")) app.classList.add("sidebar-open");
    else app?.classList.toggle("sidebar-open");
    syncSidebarState();
  });
});

backdrop?.addEventListener("click", () => closeSidebar({ restoreFocus: true }));

notificationButton?.addEventListener("click", () =>
  togglePopover(notificationButton, notificationPanel),
);

profileButton?.addEventListener("click", () =>
  togglePopover(profileButton, userMenuPanel),
);

userMenuLogout?.addEventListener("click", () => logoutButton?.click());

globalScope?.addEventListener("click", () => {
  globalThis.sessionStorage.setItem(selectedNavKey, "global");
  globalThis.sessionStorage.setItem(destinationScopeKey, "global");
  pendingOverviewSection = null;
  globalThis.location.hash = "#overview";
  syncActive();
  syncScopeControls();
  globalThis.dispatchEvent(
    new CustomEvent("md:destination-context-changed", {
      detail: {
        scope: "global",
        destinationId: readDestinationContext() || null,
      },
    }),
  );
});

destinationSelector?.addEventListener("change", (event) => {
  selectDestinationContext(event.currentTarget.value);
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const sidebarOpen =
    app?.classList.contains("menu-open") ||
    app?.classList.contains("sidebar-open");
  if (sidebarOpen) {
    event.preventDefault();
    closeSidebar({ restoreFocus: true });
    return;
  }
  closePopovers();
});

document.addEventListener("click", (event) => {
  if (
    !event.target.closest(".topbar-popover-host") &&
    !event.target.closest(".topbar-popover")
  ) {
    closePopovers();
  }
});

globalThis.addEventListener("hashchange", () => {
  syncScopeControls();
  if (routeFromHash() !== "overview") pendingOverviewSection = null;
  const current = globalThis.sessionStorage.getItem(selectedNavKey);
  const item = allItems.find((candidate) => candidate.key === current);
  if (!item || item.view !== routeFromHash()) {
    const fallback =
      allItems.find(
        (candidate) =>
          candidate.view === routeFromHash() && candidate.canonical,
      ) || allItems.find((candidate) => candidate.view === routeFromHash());
    if (fallback)
      globalThis.sessionStorage.setItem(selectedNavKey, fallback.key);
  }
  queueMicrotask(() => {
    rebuildNav();
    syncActive();
  });
});

globalThis.addEventListener("resize", () => {
  if (!globalThis.matchMedia("(max-width: 1199px)").matches) closeSidebar();
});

if (nav) {
  new MutationObserver(() => {
    if (!nav.querySelector(".nav-group")) queueMicrotask(rebuildNav);
  }).observe(nav, { childList: true });
}

if (actorCard) {
  new MutationObserver(syncActorIdentity).observe(actorCard, {
    childList: true,
    subtree: true,
    characterData: true,
  });
}

rebuildNav();
syncActorIdentity();
syncSidebarState();
syncScopeControls();
const initialDestinations = hydrateDestinationSelector();

export async function bindDestinationEditor(id, isCurrent) {
  await initialDestinations;
  const onDetail = () => {
    const { view, detail } = parseControlCenterHash(globalThis.location.hash);
    return (
      isCurrent() &&
      view === "destinations" &&
      detail === encodeURIComponent(id)
    );
  };
  // A just-created destination may not be in the initial authorized list.
  if (onDetail() && !readableDestinations.has(id))
    await hydrateDestinationSelector();
  if (!onDetail() || !changeScope("destination", id))
    throw new Error("Destino indisponível no contexto atual.");
  refreshDestinationLinks();
  return () =>
    onDetail() &&
    readableDestinations.has(id) &&
    globalThis.sessionStorage.getItem(destinationScopeKey) === "destination" &&
    readDestinationContext() === id &&
    destinationSelector?.value === id &&
    !destinationSelector.disabled;
}
