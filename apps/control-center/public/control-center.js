import { parseControlCenterHash } from "./control-center-route.js";
import { createDashboardAuthClient } from "@touristic/auth-browser";
import {
  crmLeadDetailStageLabels,
  crmLeadDetailStages,
} from "@touristic/crm/lead-detail-contract";
import { renderHomeOverviewV1 } from "./control-center-home-overview-v1.js";
import { renderBusinessCms } from "./control-center-business-cms.js";
import { createServerPortalDecision } from "../../morro-digital-platform/public/portal-admin-entry.js";
import {
  appendServerPortalActions,
  affiliatePortalContexts,
  affiliateReturnRoute,
  businessPortalContext,
  contextualBusinessRoute,
  contextualBusinessLink,
} from "./control-center-portal-actions.js";

const navItems = [
  ["overview", "Visão Geral", "◫"],
  ["businesses", "Empresas", "▦"],
  ["users", "Usuários", "●"],
  ["affiliates", "Afiliados", "◇"],
  ["crm", "CRM", "◈"],
  ["products", "Produtos e Ofertas", "▤"],
  ["reservations", "Reservas", "▣"],
  ["ticketing", "Ticketing", "◉"],
  ["orders", "Pedidos", "≡"],
  ["financial", "Financeiro", "◐"],
  ["content", "Conteúdo", "✦"],
  ["destinations", "Destinos", "⌖"],
  ["support", "Suporte", "◎"],
  ["audit", "Auditoria", "⌁"],
  ["system", "Sistema", "⚙"],
  ["settings", "Configurações", "⋯"],
];

const pageCopy = {
  overview: [
    "Visão Geral",
    "Estado operacional e administrativo da plataforma em uma única visão.",
  ],
  businesses: [
    "Empresas",
    "Diretório administrativo e contexto de tenants sem quebrar o domínio Business.",
  ],
  users: [
    "Usuários",
    "Identidades, papéis, permissões e vínculos empresariais.",
  ],
  affiliates: [
    "Afiliados",
    "Programa de afiliados com acompanhamento de comissões e repasses.",
  ],
  crm: [
    "CRM",
    "Leads, pipeline, reuniões, propostas, contratos, follow-ups, referrals e trials.",
  ],
  products: [
    "Produtos e Ofertas",
    "Catálogo administrativo com regras próprias do domínio.",
  ],
  reservations: [
    "Reservas",
    "Reservas, disponibilidade e estados operacionais.",
  ],
  ticketing: [
    "Ticketing",
    "Tickets, check-in, validação, cancelamentos e histórico.",
  ],
  orders: ["Pedidos", "Pedidos e vínculos transacionais com pagamento."],
  financial: [
    "Financeiro",
    "Consulta financeira segura; nenhuma edição arbitrária de saldo.",
  ],
  content: ["Conteúdo", "Conteúdo editorial e publicação governada."],
  destinations: [
    "Destinos",
    "Configuração e visão administrativa dos destinos da plataforma.",
  ],
  support: ["Suporte", "Sessões de suporte preservando actor e effectiveUser."],
  audit: [
    "Auditoria",
    "Trilha administrativa de ações e decisões de autorização.",
  ],
  system: [
    "Sistema",
    "Health, readiness, providers, versão e identidade do deployment.",
  ],
  settings: [
    "Configurações",
    "Preferências administrativas sem exposição de secrets.",
  ],
};

const app = document.querySelector("#app");
const boot = document.querySelector("#boot");
const nav = document.querySelector("#main-nav");
const content = document.querySelector("#content");
const title = document.querySelector("#page-title");
const description = document.querySelector("#page-description");
const breadcrumb = document.querySelector("#breadcrumb");
const actorCard = document.querySelector("#actor-card");
const healthChip = document.querySelector("#health-chip");
const releaseChip = document.querySelector("#release-chip");
const searchInput = document.querySelector("#global-search");
const searchResults = document.querySelector("#search-results");
const supportBanner = document.querySelector("#support-banner");
const supportContext = document.querySelector("#support-context");
const menuButton = document.querySelector("#menu-button");

const auth = createDashboardAuthClient({
  fetchFn: globalThis.fetch.bind(globalThis),
  storage: globalThis.sessionStorage,
  location: globalThis.location,
});

const state = {
  session: null,
  adminSession: null,
  dashboard: null,
  view: "overview",
};

const controlCenterPreferencesKey = "md_control_center_preferences_v1";
const allowedDefaultViews = new Set(pageCopy ? Object.keys(pageCopy) : []);

function readControlCenterPreferences() {
  try {
    const parsed = JSON.parse(
      globalThis.localStorage.getItem(controlCenterPreferencesKey) || "{}",
    );
    return Object.freeze({
      defaultView: allowedDefaultViews.has(parsed.defaultView)
        ? parsed.defaultView
        : "overview",
      density: parsed.density === "compact" ? "compact" : "comfortable",
      motion: parsed.motion === "reduced" ? "reduced" : "system",
    });
  } catch {
    return Object.freeze({
      defaultView: "overview",
      density: "comfortable",
      motion: "system",
    });
  }
}

function applyControlCenterPreferences(
  preferences = readControlCenterPreferences(),
) {
  document.documentElement.dataset.controlDensity = preferences.density;
  document.documentElement.dataset.controlMotion = preferences.motion;
  return preferences;
}

function saveControlCenterPreferences(preferences) {
  const normalized = Object.freeze({
    defaultView: allowedDefaultViews.has(preferences.defaultView)
      ? preferences.defaultView
      : "overview",
    density: preferences.density === "compact" ? "compact" : "comfortable",
    motion: preferences.motion === "reduced" ? "reduced" : "system",
  });
  globalThis.localStorage.setItem(
    controlCenterPreferencesKey,
    JSON.stringify(normalized),
  );
  applyControlCenterPreferences(normalized);
  return normalized;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function api(path, init = {}) {
  const method = String(init.method ?? "GET").toUpperCase();
  const headers = {
    Accept: "application/json",
    ...(init.headers ?? {}),
  };
  const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
  const hasIdempotencyKey = Object.keys(headers).some(
    (key) => key.toLowerCase() === "idempotency-key",
  );
  if (mutation && !hasIdempotencyKey) {
    const nonce =
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    headers["Idempotency-Key"] = `cc:${method.toLowerCase()}:${nonce}`;
  }

  const check = auth.captureAuthGuard();
  const response = await auth.secureFetch(`/api/admin/v1${path}`, {
    ...init,
    method,
    headers,
  });
  const body = await response.json().catch((error) => {
    if (error?.name === "AbortError") throw error;
    return {};
  });
  check();
  if (!response.ok) {
    const error = new Error(body.error || "CONTROL_CENTER_REQUEST_FAILED");
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}

function actorHasCapability(capability) {
  return (state.adminSession?.actor?.capabilities ?? []).includes(capability);
}

function contentField(document, key) {
  const value = document?.fields?.[key];
  return typeof value === "string" ? value : "";
}

function installAdvancedDisclosures(root = document) {
  for (const section of root.querySelectorAll("[data-advanced-disclosure]")) {
    if (section.dataset.advancedBound === "true") continue;
    const toggle = section.querySelector("[data-advanced-toggle]");
    const body = section.querySelector("[data-advanced-body]");
    if (!toggle || !body) continue;
    const controls = body.querySelectorAll("a,button,input,select,textarea");
    const setExpanded = (expanded) => {
      section.dataset.expanded = String(expanded);
      toggle.setAttribute("aria-expanded", String(expanded));
      body.setAttribute("aria-hidden", String(!expanded));
      for (const control of controls) {
        if (expanded) control.removeAttribute("tabindex");
        else control.setAttribute("tabindex", "-1");
      }
    };
    toggle.addEventListener("click", () =>
      setExpanded(section.dataset.expanded !== "true"),
    );
    body.addEventListener("focusin", () => setExpanded(true));
    section.dataset.advancedBound = "true";
    setExpanded(false);
  }
}

function renderNav() {
  if (nav.querySelector(".nav-group")) return;
  nav.innerHTML = navItems
    .map(
      ([id, label, icon]) =>
        `<button type="button" class="nav-item ${state.view === id ? "active" : ""}" data-view="${id}">
          <span class="nav-icon">${icon}</span><span>${label}</span>
        </button>`,
    )
    .join("");
}

function setHeading(view) {
  const [label, copy] = pageCopy[view] ?? pageCopy.overview;
  title.textContent = label;
  description.textContent = copy;
  breadcrumb.textContent = `Control Center / ${label}`;
}

function statusBadge(value) {
  const normalized =
    value === "available" ||
    value === "pass" ||
    value === "success" ||
    value === "ready" ||
    value === "active"
      ? "pass"
      : value === "partial" || value === "runtime-projection"
        ? "partial"
        : "gap";
  return `<span class="badge ${normalized}">${escapeHtml(value)}</span>`;
}

function entityTabs(group, tabs) {
  const availableTabs = tabs.filter(
    (tab) => tab && typeof tab.content === "string" && tab.content.trim(),
  );
  if (!availableTabs.length) return "";

  const buttons = availableTabs
    .map(
      (tab, index) =>
        `<button type="button" class="secondary-button" role="tab" id="${escapeHtml(
          `${group}-tab-${tab.id}`,
        )}" aria-controls="${escapeHtml(`${group}-panel-${tab.id}`)}" aria-selected="${
          index === 0 ? "true" : "false"
        }" tabindex="${index === 0 ? "0" : "-1"}" data-entity-tab="${escapeHtml(
          tab.id,
        )}">${escapeHtml(tab.label)}</button>`,
    )
    .join("");

  const panels = availableTabs
    .map(
      (tab, index) =>
        `<section id="${escapeHtml(`${group}-panel-${tab.id}`)}" role="tabpanel" aria-labelledby="${escapeHtml(
          `${group}-tab-${tab.id}`,
        )}" data-entity-panel="${escapeHtml(tab.id)}" ${
          index === 0 ? "" : "hidden"
        }>${tab.content}</section>`,
    )
    .join("");

  return `<div class="entity-360" data-entity-tabs="${escapeHtml(group)}">
    <div role="tablist" aria-label="Seções da visão 360" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">${buttons}</div>
    ${panels}
  </div>`;
}

function bindEntityTabs(root = content) {
  root.querySelectorAll("[data-entity-tabs]").forEach((shell) => {
    const buttons = [...shell.querySelectorAll("[data-entity-tab]")];
    const activate = (button, focus = false) => {
      buttons.forEach((candidate) => {
        const selected = candidate === button;
        candidate.setAttribute("aria-selected", selected ? "true" : "false");
        candidate.tabIndex = selected ? 0 : -1;
        const panel = shell.querySelector(
          `[data-entity-panel="${candidate.dataset.entityTab}"]`,
        );
        if (panel) panel.hidden = !selected;
      });
      if (focus) button.focus();
    };

    shell.addEventListener("click", (event) => {
      const button = event.target.closest("[data-entity-tab]");
      if (button) activate(button);
    });
    shell.addEventListener("keydown", (event) => {
      const current = event.target.closest("[data-entity-tab]");
      if (!current || !buttons.length) return;
      const currentIndex = buttons.indexOf(current);
      let nextIndex = currentIndex;
      if (event.key === "ArrowRight")
        nextIndex = (currentIndex + 1) % buttons.length;
      else if (event.key === "ArrowLeft")
        nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = buttons.length - 1;
      else return;
      event.preventDefault();
      activate(buttons[nextIndex], true);
    });
  });
}

function supportEntityContext() {
  const support = state.adminSession?.support;
  if (!support) return "";
  return `<div class="callout" data-entity-support-context>
    <strong>Support Mode:</strong>
    actor real ${escapeHtml(state.adminSession?.actor?.email ?? "—")} ·
    effectiveUser ${escapeHtml(
      support.effectiveUser?.email ?? support.effectiveUser?.id ?? "—",
    )}.
    Leituras delegadas preservam o effectiveUser; ações privilegiadas continuam
    sujeitas às permissões e políticas do usuário autenticado.
  </div>`;
}

function canonicalEntityAudit(entries, relation) {
  const source = Array.isArray(entries) ? entries : [];
  const relatedEntityIds = new Set(relation.relatedEntityIds ?? []);
  return source.filter((entry) => {
    if (relation.kind === "business") {
      return (
        entry.tenantId === relation.id ||
        (entry.entityType === "business" && entry.entityId === relation.id) ||
        relatedEntityIds.has(entry.entityId)
      );
    }
    if (relation.kind === "user") {
      return (
        entry.effectiveUserId === relation.id ||
        (entry.entityType === "auth_principal" &&
          entry.entityId === relation.id)
      );
    }
    if (relation.kind === "affiliate") {
      return (
        (entry.entityType === "affiliate" && entry.entityId === relation.id) ||
        relatedEntityIds.has(entry.entityId)
      );
    }
    return false;
  });
}

function auditDeepLink(entry) {
  const id = entry?.entityId ? encodeURIComponent(entry.entityId) : "";
  if (entry?.entityType === "auth_principal" && id) return `#users:${id}`;
  if (entry?.entityType === "payment" && id) return `#financial:${id}`;
  if (entry?.entityType === "reservation" && id) return `#reservations:${id}`;
  if (entry?.entityType === "destination" && id) return `#destinations:${id}`;
  if (entry?.entityType === "content_document" && id) return `#content:${id}`;
  if (entry?.entityType === "ticket_inventory" && id) return `#products:${id}`;
  if (entry?.entityType === "ticketing_operation") return "#ticketing";
  if (entry?.entityType === "affiliate_membership" && entry.entityId) {
    const affiliateId = String(entry.entityId).split(":", 1)[0];
    return affiliateId
      ? `#affiliates:${encodeURIComponent(affiliateId)}`
      : "#affiliates";
  }
  if (entry?.entityType === "reconciliation_finding") return "#financial";
  if (entry?.entityType === "auth_session" && entry.effectiveUserId) {
    return `#users:${encodeURIComponent(entry.effectiveUserId)}`;
  }
  return null;
}

function auditFinancialValue(entry) {
  for (const stateValue of [entry?.newState, entry?.previousState]) {
    if (!stateValue || typeof stateValue !== "object") continue;
    for (const amount of [stateValue.amount, stateValue.pricing?.amount]) {
      if (
        amount &&
        Number.isFinite(Number(amount.minorUnits)) &&
        typeof amount.currency === "string"
      ) {
        return `${amount.minorUnits} ${amount.currency} (minor units)`;
      }
    }
    for (const field of ["commissionMinor", "eligibleRevenueMinor"]) {
      if (
        Number.isFinite(Number(stateValue[field])) &&
        typeof stateValue.currency === "string"
      ) {
        return `${stateValue[field]} ${stateValue.currency} (minor units)`;
      }
    }
  }
  return null;
}

function recentActivityMarkup(
  entries,
  {
    title = "Recent Activity",
    emptyMessage = "Nenhuma atividade administrativa neste recorte.",
  } = {},
) {
  const rows = Array.isArray(entries) ? entries : [];
  return `<section class="card section-card" data-recent-activity data-state="${
    rows.length ? "success" : "empty"
  }">
    <div class="section-title">
      <h2>${escapeHtml(title)}</h2>
      <span class="badge">${escapeHtml(rows.length)}</span>
    </div>
    <div class="table-wrap" tabindex="0">
      <table>
        <thead>
          <tr>
            <th>Timestamp</th><th>Actor</th><th>Effective user</th>
            <th>Destino</th><th>Ação / resultado</th><th>Entidade</th>
            <th>Valor</th><th>Link</th>
          </tr>
        </thead>
        <tbody>
          ${
            rows
              .map((entry) => {
                const href = auditDeepLink(entry);
                const financialValue = auditFinancialValue(entry);
                return `<tr>
                  <td>${escapeHtml(entry.timestamp ?? "—")}</td>
                  <td>${escapeHtml(entry.actorUserId ?? "—")}<br><small>${escapeHtml(
                    entry.actorRole ?? "—",
                  )}</small></td>
                  <td>${escapeHtml(entry.effectiveUserId ?? "—")}</td>
                  <td>${escapeHtml(entry.destinationId ?? "—")}</td>
                  <td>${escapeHtml(entry.action ?? "—")}<br>${statusBadge(
                    entry.result ?? "unknown",
                  )}</td>
                  <td>${escapeHtml(entry.entityType ?? "—")}<br><small>${escapeHtml(
                    entry.entityId ?? "—",
                  )}</small></td>
                  <td>${escapeHtml(financialValue ?? "—")}</td>
                  <td>${href ? `<a href="${escapeHtml(href)}">Abrir</a>` : "—"}</td>
                </tr>`;
              })
              .join("") ||
            `<tr><td colspan="8" class="empty">${escapeHtml(emptyMessage)}</td></tr>`
          }
        </tbody>
      </table>
    </div>
  </section>`;
}

async function readOwnerProjection(path, field) {
  try {
    const payload = await api(path);
    return {
      available: true,
      data: Array.isArray(payload?.[field]) ? payload[field] : [],
      error: null,
    };
  } catch (error) {
    return { available: false, data: [], error };
  }
}

function ownerProjectionState(moduleState, available) {
  if (!available) return "unavailable";
  return moduleState === "available" || moduleState === "ready"
    ? "success"
    : "partial";
}
function dashboardAggregateState(status, fallback = "partial") {
  if (status === "READY") return "success";
  if (status === "UNAVAILABLE") return "unavailable";
  if (status === "PARTIAL" || status === "NOT_SUPPORTED") return "partial";
  return fallback;
}

let renderGeneration = 0;

function captureRenderGuard() {
  const generation = renderGeneration;
  return () => generation === renderGeneration;
}

async function renderOverview() {
  const isCurrent = captureRenderGuard();
  await renderHomeOverviewV1({
    dashboard: state.dashboard,
    adminSession: state.adminSession,
    isCurrent,
    api,
    content,
  });
  if (!isCurrent()) return;
}

globalThis.addEventListener("md:destination-context-changed", () => {
  if (state.view === "overview") void render("overview");
  else if (state.view === "content") {
    const route = parseControlCenterHash(
      globalThis.location.hash,
      readControlCenterPreferences().defaultView,
    );
    if (route.view === "content" && !route.detail) void render("content");
  }
});

async function renderUsers(userId) {
  const isCurrent = captureRenderGuard();
  const data = await api(
    userId ? `/users/${encodeURIComponent(userId)}` : "/users",
  );
  if (!isCurrent()) return;
  const users = userId ? [data.user] : (data.users ?? []);
  const roleLabel = (role) =>
    ({
      PLATFORM_OWNER: "Responsável principal",
      PLATFORM_ADMIN: "Administrador",
      SUPPORT: "Atendimento",
      AUDITOR: "Auditoria",
      BUSINESS_OWNER: "Responsável pelo negócio",
      BUSINESS_MANAGER: "Gestor do negócio",
      BUSINESS_VIEWER: "Consulta do negócio",
      AFFILIATE: "Afiliado",
    })[role] ?? "Perfil personalizado";

  if (!userId && users.length === 0) {
    content.innerHTML = `
      <section class="card empty-surface" data-empty-state="empty">
        <h2>Nenhum usuário encontrado</h2>
        <p>Ainda não há pessoas para exibir nesta lista. Novos acessos aparecem aqui quando forem cadastrados.</p>
        <div><a class="secondary-button" href="#businesses">Ver empresas e equipes</a></div>
      </section>`;
    return;
  }

  const userTable = `
    <div class="table-wrap" tabindex="0">
      <table>
        <thead>
          <tr>
            <th>Usuário</th>
            <th>Estado</th>
            <th>Perfil</th>
            <th>Perfil configurado</th>
            <th>Empresas</th>
            <th>Permissões</th>
          </tr>
        </thead>
        <tbody>
          ${users
            .map(
              (user) =>
                `<tr>
                  <td><strong>${
                    userId
                      ? escapeHtml(user.email)
                      : `<a href="#users:${encodeURIComponent(user.id)}">${escapeHtml(user.email)}</a>`
                  }</strong><br><small>${escapeHtml(user.id)}</small></td>
                  <td>${statusBadge(user.status ?? "active")}</td>
                  <td>
                    <span class="badge">${escapeHtml(roleLabel(user.canonicalRole))}</span>
                    <span class="contract-diagnostic" aria-hidden="true">${escapeHtml(user.canonicalRole)}</span>
                  </td>
                  <td>
                    ${escapeHtml(roleLabel(user.configuredCanonicalRole ?? user.canonicalRole))}
                  </td>
                  <td>${
                    (user.businessIds ?? [])
                      .map(
                        (businessId) =>
                          `<span class="badge">${escapeHtml(businessId)}</span>`,
                      )
                      .join(" ") || "—"
                  }</td>
                  <td>
                    <details class="technical-details">
                      <summary>Ver permissões</summary>
                      <small>${escapeHtml((user.capabilities ?? []).join(", ") || "Nenhuma permissão técnica")}</small>
                    </details>
                  </td>
                </tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>`;

  if (!userId) {
    content.innerHTML = userTable;
    return;
  }

  const sessionData = await api(
    `/users/${encodeURIComponent(userId)}/sessions`,
  );
  if (!isCurrent()) return;
  const now = Math.floor(Date.now() / 1000);
  const sessions = sessionData.sessions ?? [];

  const userAuditResult = await readOwnerProjection(
    "/audit?limit=250",
    "entries",
  );
  if (!isCurrent()) return;
  const userAuditEntries = canonicalEntityAudit(userAuditResult.data, {
    kind: "user",
    id: userId,
  });
  const selectedUser = users[0];
  const canManageUsers = actorHasCapability("users.manage");
  const supportActive = Boolean(state.adminSession?.support);
  const bootstrapProtected =
    selectedUser.configuredCanonicalRole === "PLATFORM_OWNER";
  const selfTarget = state.adminSession?.actor?.id === selectedUser.id;
  const criticalActionsDisabled =
    !canManageUsers || supportActive || bootstrapProtected;
  const roleOptions = [
    "PLATFORM_OWNER",
    "PLATFORM_ADMIN",
    "SUPPORT",
    "AUDITOR",
    "BUSINESS_OWNER",
    "BUSINESS_MANAGER",
    "BUSINESS_VIEWER",
    "AFFILIATE",
  ]
    .map(
      (role) =>
        `<option value="${role}" ${selectedUser.role === role ? "selected" : ""}>${role}</option>`,
    )
    .join("");
  const statusForSession = (session) => {
    if (session.revokedAt) return "revogada";
    if (session.expiresAt <= now) return "expirada";
    return "ativa";
  };

  content.innerHTML = `
    ${userTable}
    <section class="card section-card" style="margin-top:16px">
      <div class="section-title">
        <div>
          <h2>Estado e permissões</h2>
          <small style="color:var(--muted)">
            Confira o acesso desta pessoa. Senhas e credenciais não são exibidas nesta tela.
          </small>
        </div>
        ${statusBadge(selectedUser.status ?? "active")}
      </div>
      <div class="callout">
        ${
          bootstrapProtected
            ? "Esta conta principal tem proteção contra bloqueio ou redução de acesso."
            : supportActive
              ? "Ações críticas de usuário ficam bloqueadas durante Support Mode."
              : selfTarget
                ? "Proteção ativa: você não pode bloquear ou reduzir o acesso da própria conta."
                : "Bloquear ou alterar um perfil encerra sessões ativas e exige confirmação de senha, motivo e confirmação textual."
        }
      </div>
      <div class="grid two-col">
        <form id="user-status-form" class="form-grid">
          <div class="section-title"><h3>Estado da conta</h3></div>
          <label>Sua senha
            <input name="password" type="password" autocomplete="current-password"
              ${criticalActionsDisabled ? "disabled" : ""} required />
          </label>
          <label>Motivo obrigatório
            <textarea name="reason" minlength="8" maxlength="240"
              ${criticalActionsDisabled ? "disabled" : ""} required></textarea>
          </label>
          <label>Confirmação textual
            <input name="confirmation" autocomplete="off"
              placeholder="${selectedUser.status === "blocked" ? "REATIVAR" : "BLOQUEAR"}"
              ${criticalActionsDisabled ? "disabled" : ""} required />
          </label>
          <button class="primary-button" type="submit"
            ${criticalActionsDisabled ? "disabled" : ""}>
            ${selectedUser.status === "blocked" ? "Reativar conta" : "Bloquear conta"}
          </button>
          <p id="user-status-result" role="status" aria-live="polite"></p>
        </form>

        <form id="user-role-form" class="form-grid">
          <div class="section-title"><h3>Perfil efetivo</h3></div>
          <label>Novo perfil
            <select name="role" ${criticalActionsDisabled || selfTarget ? "disabled" : ""} required>
              ${roleOptions}
            </select>
          </label>
          <label>Sua senha
            <input name="password" type="password" autocomplete="current-password"
              ${criticalActionsDisabled || selfTarget ? "disabled" : ""} required />
          </label>
          <label>Motivo obrigatório
            <textarea name="reason" minlength="8" maxlength="240"
              ${criticalActionsDisabled || selfTarget ? "disabled" : ""} required></textarea>
          </label>
          <label>Confirmação textual
            <input name="confirmation" autocomplete="off" placeholder="ALTERAR PERFIL"
              ${criticalActionsDisabled || selfTarget ? "disabled" : ""} required />
          </label>
          <button class="primary-button" type="submit"
            ${criticalActionsDisabled || selfTarget ? "disabled" : ""}>Alterar perfil</button>
          <p id="user-role-result" role="status" aria-live="polite"></p>
        </form>
      </div>
    </section>

    <section class="card section-card" style="margin-top:16px">
      <div class="section-title">
        <div>
          <h2>Sessões</h2>
          <small style="color:var(--muted)">
            Handles opacos do Auth; tokens e JTI brutos nunca são exibidos.
          </small>
        </div>
        <span class="badge">${sessions.length} registrada(s)</span>
      </div>
      <div class="callout">
        ${
          supportActive
            ? "Durante o atendimento assistido, a revogação de sessão fica indisponível para proteger a conta original."
            : "Revogar uma sessão é uma ação de alto risco. Confirme sua senha, informe o motivo e digite REVOGAR."
        }
      </div>
      <form id="session-revoke-form" class="form-grid">
        <label>
          Confirme sua senha
          <input
            id="session-step-up-password"
            type="password"
            autocomplete="current-password"
            required
          />
        </label>
        <label>
          Motivo obrigatório
          <textarea
            id="session-revoke-reason"
            minlength="8"
            maxlength="240"
            required
            placeholder="Ex.: Sessão comprometida reportada pelo usuário"
          ></textarea>
        </label>
        <label>
          Confirmação textual
          <input
            id="session-revoke-confirmation"
            type="text"
            autocomplete="off"
            placeholder="Digite REVOGAR"
            required
          />
        </label>
        <p id="session-revoke-status" role="status" style="color:var(--muted);margin:0"></p>
      </form>
      <div class="table-wrap" tabindex="0" style="margin-top:16px">
        <table>
          <thead>
            <tr>
              <th>Handle</th>
              <th>Emitida</th>
              <th>Expira</th>
              <th>Status</th>
              <th>Ação</th>
            </tr>
          </thead>
          <tbody>
            ${
              sessions
                .map((session) => {
                  const status = statusForSession(session);
                  const active = status === "ativa";
                  return `<tr>
                    <td><code>${escapeHtml(session.handle.slice(0, 12))}…</code></td>
                    <td>${escapeHtml(new Date(session.issuedAt * 1000).toLocaleString("pt-BR"))}</td>
                    <td>${escapeHtml(new Date(session.expiresAt * 1000).toLocaleString("pt-BR"))}</td>
                    <td><span class="badge ${active ? "pass" : status === "revogada" ? "partial" : "gap"}">${escapeHtml(status)}</span></td>
                    <td>
                      ${
                        active && !supportActive
                          ? `<button class="secondary-button" type="button" data-revoke-session="${escapeHtml(session.handle)}">Revogar sessão</button>`
                          : active && supportActive
                            ? "Indisponível em Support Mode"
                            : "—"
                      }
                    </td>
                  </tr>`;
                })
                .join("") ||
              '<tr><td colspan="5" class="empty">Nenhuma sessão registrada para este usuário.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </section>`;

  const userRenderedSections = [...content.children];
  const overviewContent = userRenderedSections[0]?.outerHTML ?? userTable;
  const actionsContent = userRenderedSections[1]?.outerHTML ?? "";
  const sessionsContent = userRenderedSections[2]?.outerHTML ?? "";
  const relationshipsContent = (selectedUser.businessIds ?? []).length
    ? `<section class="card section-card">
        <div class="section-title"><h2>Relationships</h2><span class="badge">Identidade</span></div>
        <div class="module-list">
          ${(selectedUser.businessIds ?? [])
            .map(
              (businessId) =>
                `<div class="module-row"><span>Empresa</span><a href="#businesses:${encodeURIComponent(
                  businessId,
                )}">${escapeHtml(businessId)}</a></div>`,
            )
            .join("")}
        </div>
      </section>`
    : "";
  const profileContent = `<section class="card section-card">
      <div class="section-title"><h2>Identity / Profile</h2>${statusBadge(
        selectedUser.status ?? "active",
      )}</div>
      <div class="module-list">
        <div class="module-row"><span>ID</span><strong>${escapeHtml(
          selectedUser.id,
        )}</strong></div>
        <div class="module-row"><span>E-mail</span><strong>${escapeHtml(
          selectedUser.email,
        )}</strong></div>
        <div class="module-row"><span>Papel efetivo</span><strong>${escapeHtml(
          selectedUser.canonicalRole,
        )}</strong></div>
        <div class="module-row"><span>Role configurado</span><strong>${escapeHtml(
          selectedUser.configuredCanonicalRole ?? selectedUser.canonicalRole,
        )}</strong></div>
      </div>
    </section>`;
  const auditContent = userAuditResult.available
    ? recentActivityMarkup(userAuditEntries, {
        title: "Audit",
        emptyMessage: "Nenhum evento autoritativo ligado a este usuário.",
      })
    : '<section class="card empty" data-state="unavailable"><strong>Audit indisponível</strong><span>A fonte autoritativa não respondeu.</span></section>';

  content.innerHTML =
    supportEntityContext() +
    entityTabs("user360", [
      { id: "overview", label: "Overview", content: overviewContent },
      { id: "identity", label: "Identity / Profile", content: profileContent },
      relationshipsContent
        ? {
            id: "relationships",
            label: "Relationships",
            content: relationshipsContent,
          }
        : null,
      sessionsContent
        ? { id: "activity", label: "Activity", content: sessionsContent }
        : null,
      { id: "audit", label: "Audit", content: auditContent },
      canManageUsers
        ? {
            id: "actions",
            label: "Settings / Actions",
            content: actionsContent,
          }
        : null,
    ]);
  bindEntityTabs();

  document
    .querySelector("#user-status-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const values = new FormData(form);
      const result = form.querySelector("#user-status-result");
      const operation =
        selectedUser.status === "blocked" ? "reactivate" : "block";
      const confirmation = operation === "block" ? "BLOQUEAR" : "REATIVAR";
      if (String(values.get("confirmation") || "").trim() !== confirmation) {
        result.textContent = `Digite ${confirmation} para confirmar.`;
        return;
      }
      try {
        result.textContent = "Reautenticando e aplicando política…";
        await api("/step-up", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            password: String(values.get("password") || ""),
          }),
        });
        if (!isCurrent()) return;
        await api(`/users/${encodeURIComponent(userId)}/${operation}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reason: String(values.get("reason") || "").trim(),
            confirmation,
          }),
        });
        if (!isCurrent()) return;
        result.textContent =
          operation === "block"
            ? "Conta bloqueada e sessões ativas revogadas."
            : "Conta reativada.";
        await renderUsers(userId);
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        result.textContent =
          error.body?.error ||
          error.message ||
          "Falha ao alterar estado da conta.";
      }
    });

  document
    .querySelector("#user-role-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const values = new FormData(form);
      const result = form.querySelector("#user-role-result");
      if (
        String(values.get("confirmation") || "").trim() !== "ALTERAR PERFIL"
      ) {
        result.textContent = "Digite ALTERAR PERFIL para confirmar.";
        return;
      }
      try {
        result.textContent = "Reautenticando e alterando perfil…";
        await api("/step-up", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            password: String(values.get("password") || ""),
          }),
        });
        if (!isCurrent()) return;
        await api(`/users/${encodeURIComponent(userId)}/role`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            role: String(values.get("role") || ""),
            reason: String(values.get("reason") || "").trim(),
            confirmation: "ALTERAR PERFIL",
          }),
        });
        if (!isCurrent()) return;
        result.textContent = "Perfil alterado e sessões ativas revogadas.";
        await renderUsers(userId);
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        result.textContent =
          error.body?.error || error.message || "Falha ao alterar perfil.";
      }
    });

  content.querySelectorAll("[data-revoke-session]").forEach((button) =>
    button.addEventListener("click", async () => {
      if (!isCurrent()) return;
      const password = document.querySelector(
        "#session-step-up-password",
      )?.value;
      const reason = document.querySelector("#session-revoke-reason")?.value;
      const confirmation = document.querySelector(
        "#session-revoke-confirmation",
      )?.value;
      const status = document.querySelector("#session-revoke-status");

      if (!password || !reason || confirmation !== "REVOGAR") {
        status.textContent =
          "Informe sua senha, um motivo válido e digite REVOGAR.";
        return;
      }

      button.disabled = true;
      status.textContent = "Reautenticando e revogando sessão…";
      try {
        await api("/step-up", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        });
        if (!isCurrent()) return;
        await api(
          `/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(
            button.dataset.revokeSession,
          )}/revoke`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason, confirmation }),
          },
        );
        if (!isCurrent()) return;
        status.textContent = "Sessão revogada com sucesso.";
        await renderUsers(userId);
        if (!isCurrent()) return;
        content.querySelector('[data-entity-tab="activity"]')?.click();
      } catch (error) {
        if (!isCurrent()) return;
        button.disabled = false;
        status.textContent =
          error.body?.error || error.message || "Falha ao revogar sessão.";
      }
    }),
  );
}
async function destinationStepUp(password) {
  if (!password)
    throw new Error("Informe sua senha para confirmar a alteração.");
  await api("/step-up", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
}

function destinationPayload(form, id) {
  const values = new FormData(form);
  function readNumber(key, label) {
    const raw = values.get(key);
    const value = typeof raw === "string" ? raw.trim() : "";
    if (
      !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value) ||
      !Number.isFinite(Number(value))
    )
      throw new Error(`Informe ${label}.`);
    return Number(value);
  }
  let featureFlags;
  try {
    featureFlags = JSON.parse(String(values.get("featureFlags") || "{}"));
  } catch {
    throw new Error("Feature flags devem ser um objeto JSON válido.");
  }
  if (
    !featureFlags ||
    Array.isArray(featureFlags) ||
    Object.values(featureFlags).some((value) => typeof value !== "boolean")
  ) {
    throw new Error("Feature flags aceitam somente valores booleanos.");
  }
  const modules = String(values.get("modules") || "")
    .split(/[\r\n,]+/u)
    .map((value) => value.trim())
    .filter(Boolean);
  return {
    id,
    status: String(values.get("status") || "suspended"),
    locale: String(values.get("locale") || "").trim(),
    timezone: String(values.get("timezone") || "").trim(),
    currency: String(values.get("currency") || "")
      .trim()
      .toUpperCase(),
    branding: {
      name: String(values.get("name") || "").trim(),
      shortName: String(values.get("shortName") || "").trim(),
      tagline: String(values.get("tagline") || "").trim(),
    },
    center: {
      lat: readNumber("lat", "a latitude"),
      lng: readNumber("lng", "a longitude"),
      zoom: readNumber("zoom", "o zoom"),
      ...(values.has("countryCode")
        ? {
            publication: {
              countryCode: String(values.get("countryCode"))
                .trim()
                .toUpperCase(),
              radiusMeters: readNumber("radiusMeters", "o raio em metros"),
              binding: null,
            },
          }
        : {}),
    },
    modules: [...new Set(modules)],
    featureFlags,
  };
}

function destinationEditor(
  destination = {},
  effectiveModules = destination.modules ?? [],
  sharedHost,
  staticTemplate = false,
) {
  const center = destination.center ?? {};
  return `
    <form id="destination-editor" class="form-grid">
      <label>ID do destino
        <input name="id" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxlength="80"
          value="${escapeHtml(destination.id ?? "")}" ${destination.id ? "readonly" : ""}
          placeholder="novo-destino">
      </label>
      <label>Nome <input name="name" required maxlength="160" value="${escapeHtml(destination.branding?.name ?? "")}"></label>
      <label>Nome curto <input name="shortName" required maxlength="80" value="${escapeHtml(destination.branding?.shortName ?? "")}"></label>
      <label>Frase de apresentação (obrigatória) <input name="tagline" required pattern=".*\\S.*" maxlength="240" value="${escapeHtml(destination.branding?.tagline ?? "")}"></label>
      <label>Locale <input name="locale" required value="${escapeHtml(destination.locale ?? "pt-BR")}" placeholder="pt-BR"></label>
      <label>Timezone <input name="timezone" required value="${escapeHtml(destination.timezone ?? "America/Bahia")}"></label>
      <label>Moeda <input name="currency" required minlength="3" maxlength="3" value="${escapeHtml(destination.currency ?? "BRL")}"></label>
      <label>Status
        <select name="status" ${destination.id ? "" : "disabled"}>
          <option value="active" ${destination.status === "active" ? "selected" : ""} ${staticTemplate || sharedHost ? "" : "disabled"}>active</option>
          <option value="suspended" ${destination.status !== "active" ? "selected" : ""}>suspended</option>
        </select>
      </label>
      ${
        staticTemplate
          ? ""
          : `
        <label>País (duas letras) <input name="countryCode" required pattern="[A-Za-z]{2}" maxlength="2" value="${escapeHtml(center.publication?.countryCode ?? "")}" placeholder="BR"></label>
        <label>Raio em metros <input name="radiusMeters" type="number" required min="100" max="100000" step="1" value="${escapeHtml(center.publication?.radiusMeters ?? "")}"></label>
        ${
          !sharedHost
            ? "<p>Publicação indisponível. O operador precisa habilitar o host compartilhado.</p>"
            : destination.id
              ? `
          <label><input type="checkbox" name="publishOnSharedHost"> Autorizo publicar esta versão em ${escapeHtml(sharedHost)}/d/${escapeHtml(destination.id)} ao salvar como ativo.</label>`
              : ""
        }
      `
      }
      <label>Latitude <input name="lat" type="number" step="any" min="-89" max="89" required value="${escapeHtml(center.lat ?? "")}"></label>
      <label>Longitude <input name="lng" type="number" step="any" min="-180" max="180" required value="${escapeHtml(center.lng ?? "")}"></label>
      <label>Zoom <input name="zoom" type="number" step="any" min="0" max="24" required value="${escapeHtml(center.zoom ?? (destination.id ? "" : 13))}"></label>
      <label>Módulos efetivos (mantenha a lista de acordo com as flags públicas)
        <textarea name="modules" placeholder="map, navigation, assistant">${escapeHtml(effectiveModules.join(", "))}</textarea>
      </label>
      <label>Feature flags (JSON booleano)
        <textarea name="featureFlags" required spellcheck="false">${escapeHtml(JSON.stringify(destination.featureFlags ?? {}, null, 2))}</textarea>
      </label>
      <label>Motivo obrigatório
        <textarea name="reason" minlength="8" maxlength="240" required placeholder="Descreva por que esta alteração é necessária"></textarea>
      </label>
      <label>Senha para step-up
        <input name="password" type="password" autocomplete="current-password" required>
      </label>
      <button class="primary-button" type="submit">${destination.id ? "Salvar configuração governada" : "Criar destino governado"}</button>
      <p id="destination-editor-result" role="status" aria-live="polite"></p>
    </form>`;
}

async function renderDestinations(destinationId) {
  const isCurrent = captureRenderGuard();
  const list = await api("/destinations");
  if (!isCurrent()) return;
  const destinations = list.destinations ?? [];
  const detail = destinationId
    ? await api(`/destinations/${encodeURIComponent(destinationId)}`)
    : null;
  const selected = detail?.data;
  if (!isCurrent()) return;

  let matchesContext;
  if (destinationId) {
    if (selected?.id !== destinationId)
      throw new Error("O destino retornado não corresponde à rota.");
    const shell = await import("./control-center-shell-v1.js");
    matchesContext = await shell.bindDestinationEditor(selected.id, isCurrent);
    if (!isCurrent()) return;
  }

  content.innerHTML = `
    <div class="callout">
      <strong>Configuração do destino:</strong> configuração governada pelo domínio da plataforma.
      Suspender o destino interrompe a publicação. Para publicar novamente no host compartilhado, confirme a nova versão.
    </div>
    ${
      selected
        ? `
      <section class="card section-card">
        <div class="section-title">
          <div><h2>${escapeHtml(selected.branding?.name ?? selected.id)}</h2><small>${escapeHtml(selected.id)} · versão ${escapeHtml(selected.version)}</small></div>
          ${statusBadge(selected.status)}
        </div>
        ${destinationEditor(selected, detail.effectiveModules, list.sharedHost, detail.staticTemplate)}
      </section>
    `
        : `
      <section class="card section-card">
        <div class="section-title"><h2>Novo destino</h2></div>
        <p>Novos destinos ficam suspensos. Abra o cadastro salvo e confirme a publicação com o mapa habilitado.</p>
        ${destinationEditor({}, [], list.sharedHost)}
      </section>
      <div class="table-wrap" tabindex="0">
        <table>
          <thead><tr><th>Destino</th><th>Status</th><th>Idioma</th><th>Timezone</th><th>Versão</th></tr></thead>
          <tbody>${
            destinations
              .map(
                (item) => `<tr>
            <td><a href="#destinations:${encodeURIComponent(item.id)}"><strong>${escapeHtml(item.branding?.name ?? item.id)}</strong></a><br><small>${escapeHtml(item.id)}</small></td>
            <td>${statusBadge(item.status)}</td><td>${escapeHtml(item.locale)}</td>
            <td>${escapeHtml(item.timezone)}</td><td>${escapeHtml(item.version)}</td>
          </tr>`,
              )
              .join("") ||
            '<tr><td colspan="5" class="empty">Nenhum destino governado disponível.</td></tr>'
          }</tbody>
        </table>
      </div>
    `
    }`;

  document
    .querySelector("#destination-editor")
    ?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!isCurrent()) return;
      const form = event.currentTarget;
      const result = form.querySelector("#destination-editor-result");
      const submit = form.querySelector('button[type="submit"]');
      function canSubmit() {
        if (
          !selected ||
          (matchesContext() && new FormData(form).get("id") === selected.id)
        )
          return true;
        submit.disabled = true;
        result.textContent =
          "O contexto mudou. Reabra o destino antes de salvar.";
        return false;
      }
      if (!canSubmit() || submit.disabled) return;
      let sent = false;
      try {
        const reason = String(new FormData(form).get("reason") ?? "").trim();
        if (reason.length < 8)
          throw new Error("Informe um motivo com pelo menos 8 caracteres.");
        const id =
          selected?.id ?? String(new FormData(form).get("id") ?? "").trim();
        const destination = destinationPayload(form, id);
        const publish =
          destination.center.publication && destination.status === "active";
        if (publish && !new FormData(form).has("publishOnSharedHost"))
          throw new Error(
            "Confirme a publicação desta versão no host compartilhado.",
          );
        submit.disabled = true;
        result.textContent = "Reautenticando e aplicando alteração…";
        await destinationStepUp(
          String(new FormData(form).get("password") ?? ""),
        );
        if (!isCurrent() || !canSubmit()) return;
        sent = true;
        await api(
          selected
            ? `/destinations/${encodeURIComponent(id)}`
            : "/destinations",
          {
            method: selected ? "PUT" : "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              destination,
              reason,
              expectedVersion: selected?.version,
              ...(publish ? { publishOnSharedHost: true } : {}),
            }),
          },
        );
        if (!isCurrent()) return;
        result.textContent = selected
          ? "Configuração atualizada com sucesso."
          : "Destino criado com sucesso.";
        if (!selected) {
          globalThis.location.hash = "#destinations:" + encodeURIComponent(id);
          return;
        }
        await renderDestinations(id);
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        if (
          sent &&
          (!error.status || error.status >= 500 || error.status === 409)
        ) {
          submit.disabled = true;
          result.textContent =
            "Confira a versão salva antes de tentar novamente. ";
          const reload = document.createElement("button");
          reload.type = "button";
          reload.textContent = "Recarregar destinos";
          reload.onclick = () => renderDestinations(selected?.id);
          result.append(reload);
          return;
        }
        submit.disabled = false;
        result.textContent =
          error.body?.error || error.message || "Falha ao atualizar destino.";
      }
    });
}

async function renderBusinessesLegacy(businessId) {
  const isCurrent = captureRenderGuard();
  const data = await api("/businesses");
  if (!isCurrent()) return;
  if (businessId) {
    const business = data.businesses.find((entry) => entry.id === businessId);
    if (!business) throw new Error("BUSINESS_NOT_FOUND");

    const [profileResult, productsResult, reservationsResult, auditResult] =
      await Promise.all([
        api(`/businesses/${encodeURIComponent(businessId)}/profile`).catch(
          (error) =>
            error.status === 404 ? { profile: null } : Promise.reject(error),
        ),
        api(`/products?businessId=${encodeURIComponent(businessId)}&limit=100`)
          .then((value) => ({ ...value, available: true }))
          .catch((error) => ({ data: [], available: false, error })),
        api(
          `/reservations?businessId=${encodeURIComponent(businessId)}&limit=100`,
        )
          .then((value) => ({ ...value, available: true }))
          .catch((error) => ({ data: [], available: false, error })),
        api("/audit?limit=250")
          .then((value) => ({ ...value, available: true }))
          .catch((error) => ({ entries: [], available: false, error })),
      ]);
    if (!isCurrent()) return;

    const profile = profileResult.profile ?? null;
    const products = Array.isArray(productsResult.data)
      ? productsResult.data
      : [];
    const reservations = Array.isArray(reservationsResult.data)
      ? reservationsResult.data
      : [];
    const paymentIds = [
      ...new Set(
        reservations
          .map(({ reservation }) => reservation?.paymentId)
          .filter(Boolean),
      ),
    ].slice(0, 20);
    const orderIds = [
      ...new Set(
        reservations
          .map(({ reservation }) => reservation?.orderId)
          .filter(Boolean),
      ),
    ].slice(0, 20);
    const [payments, orders] = await Promise.all([
      Promise.all(
        paymentIds.map((id) =>
          api(`/payments/${encodeURIComponent(id)}`)
            .then((result) => result.data)
            .catch(() => null),
        ),
      ),
      Promise.all(
        orderIds.map((id) =>
          api(`/orders/${encodeURIComponent(id)}`)
            .then((result) => result.data)
            .catch(() => null),
        ),
      ),
    ]);
    if (!isCurrent()) return;
    const relatedBusinessEntityIds = [
      ...products.map(({ offer }) => offer?.id),
      ...reservations.map(({ reservation }) => reservation?.id),
      ...paymentIds,
      ...orderIds,
    ].filter(Boolean);
    const auditEntries = canonicalEntityAudit(auditResult.entries ?? [], {
      kind: "business",
      id: businessId,
      relatedEntityIds: relatedBusinessEntityIds,
    });
    const activeOffers = products.filter(({ offer }) => offer?.enabled).length;
    const activeReservations = reservations.filter(({ reservation }) =>
      ["held", "confirmed"].includes(reservation?.status),
    ).length;
    const approvedPayments = payments.filter(
      (payment) => payment?.status === "APPROVED",
    ).length;

    content.innerHTML = `
      <div class="callout">
        <strong>Visão 360º administrativa:</strong>
        informações combinadas somente a partir dos serviços responsáveis. Nenhum dado abaixo acessa outra área diretamente nem deduz vínculo de empresa.
      </div>
      <div class="grid stats">
        <article class="card stat">
          <span class="stat-label">Ofertas</span>
          <strong class="stat-value">${escapeHtml(products.length)}</strong>
          <small>${escapeHtml(activeOffers)} ativa(s)</small>
        </article>
        <article class="card stat">
          <span class="stat-label">Reservas</span>
          <strong class="stat-value">${escapeHtml(reservations.length)}</strong>
          <small>${escapeHtml(activeReservations)} held/confirmada(s)</small>
        </article>
        <article class="card stat">
          <span class="stat-label">Pagamentos ligados</span>
          <strong class="stat-value">${escapeHtml(payments.filter(Boolean).length)}</strong>
          <small>${escapeHtml(approvedPayments)} aprovado(s)</small>
        </article>
        <article class="card stat">
          <span class="stat-label">Auditoria</span>
          <strong class="stat-value">${escapeHtml(auditEntries.length)}</strong>
          <small>evento(s) no recorte atual</small>
        </article>
      </div>

      <div class="grid two-col">
        <section class="card section-card">
          <div class="section-title">
            <div>
              <h2>${escapeHtml(profile?.name ?? businessId)}</h2>
              <small>${escapeHtml(businessId)}</small>
            </div>
            <span class="badge pass">Business 360º com dados oficiais</span>
          </div>
          <div class="module-list">
            <div class="module-row"><span>Perfil</span>${statusBadge(profile ? "available" : "partial")}</div>
            <div class="module-row"><span>Produtos e ofertas</span>${productsResult.available ? `<strong>${escapeHtml(products.length)}</strong>` : statusBadge("unavailable")}</div>
            <div class="module-row"><span>Reservas</span>${reservationsResult.available ? `<strong>${escapeHtml(reservations.length)}</strong>` : statusBadge("unavailable")}</div>
            <div class="module-row"><span>Pedidos relacionados</span><strong>${escapeHtml(orders.filter(Boolean).length)}</strong></div>
            <div class="module-row"><span>Pagamentos relacionados</span><strong>${escapeHtml(payments.filter(Boolean).length)}</strong></div>
            <div class="module-row"><span>Auditoria relacionada</span>${auditResult.available ? `<strong>${escapeHtml(auditEntries.length)}</strong>` : statusBadge("unavailable")}</div>
            <div class="module-row"><span>CRM</span><strong>sem vínculo tenant canônico no modelo atual</strong></div>
          </div>
        </section>
        <section class="card section-card">
          <div class="section-title">
            <h2>Usuários associados</h2>
            <span class="badge">${escapeHtml((business.members ?? []).length)}</span>
          </div>
          <div class="module-list">
            ${
              (business.members ?? [])
                .map(
                  (member) =>
                    `<div class="module-row"><span><a href="#users:${encodeURIComponent(member.id)}">${escapeHtml(member.email)}</a></span><span class="badge">${escapeHtml(member.canonicalRole)}</span></div>`,
                )
                .join("") ||
              '<div class="empty">Nenhum membro encontrado.</div>'
            }
          </div>
        </section>
      </div>

      <div class="grid two-col">
        <section class="card section-card">
          <div class="section-title"><h2>Ofertas recentes</h2><a href="#products">Abrir catálogo</a></div>
          <div class="module-list">
            ${
              products
                .slice(0, 8)
                .map(
                  ({ offer, availableQuantity }) =>
                    `<div class="module-row"><span><a href="#products:${encodeURIComponent(offer.id)}">${escapeHtml(offer.label)}</a></span><strong>${escapeHtml(availableQuantity)} disponível(is)</strong></div>`,
                )
                .join("") ||
              '<div class="empty">Nenhuma oferta vinculada.</div>'
            }
          </div>
        </section>
        <section class="card section-card">
          <div class="section-title"><h2>Reservas recentes</h2><a href="#reservations">Abrir reservas</a></div>
          <div class="module-list">
            ${
              reservations
                .slice(0, 8)
                .map(
                  ({ reservation, inventoryLabel }) =>
                    `<div class="module-row"><span><a href="#reservations:${encodeURIComponent(reservation.id)}">${escapeHtml(inventoryLabel || reservation.id)}</a></span>${statusBadge(reservation.status)}</div>`,
                )
                .join("") ||
              '<div class="empty">Nenhuma reserva vinculada.</div>'
            }
          </div>
        </section>
      </div>

      <section class="card section-card" style="margin-top:16px">
        <div class="section-title"><h2>Auditoria relacionada</h2><a href="#audit">Abrir auditoria completa</a></div>
        <div class="module-list">
          ${
            auditEntries
              .slice(0, 10)
              .map(
                (entry) =>
                  `<div class="module-row"><span>${escapeHtml(entry.action)}</span><strong>${escapeHtml(entry.result)} · ${escapeHtml(entry.timestamp)}</strong></div>`,
              )
              .join("") ||
            '<div class="empty">Nenhum evento de tenant neste recorte.</div>'
          }
        </div>
      </section>`;

    const businessRenderedSections = [...content.children];
    const overviewContent = [
      businessRenderedSections[0]?.outerHTML,
      businessRenderedSections[1]?.outerHTML,
      businessRenderedSections[2]?.children?.[0]?.outerHTML,
    ]
      .filter(Boolean)
      .join("");
    const relationshipsContent =
      businessRenderedSections[2]?.children?.[1]?.outerHTML ?? "";
    const activityContent = businessRenderedSections[3]?.outerHTML ?? "";
    const profileContent = `<section class="card section-card">
      <div class="section-title"><h2>Identidade e perfil</h2><span class="badge">Negócio</span></div>
      <div class="module-list">
        <div class="module-row"><span>Business ID</span><strong>${escapeHtml(
          businessId,
        )}</strong></div>
        <div class="module-row"><span>Nome</span><strong>${escapeHtml(
          profile?.name ?? "perfil indisponível",
        )}</strong></div>
        <div class="module-row"><span>Destination</span>${
          profile?.destinationId
            ? `<a href="#destinations:${encodeURIComponent(
                profile.destinationId,
              )}">${escapeHtml(profile.destinationId)}</a>`
            : '<strong data-destination-relation="unavailable" data-contract-diagnostic="não atribuído pelo owner; não inferido">não atribuído; não inferido</strong>'
        }</div>
      </div>
    </section>`;
    const commercialContent = `<section class="card section-card">
      <div class="section-title"><h2 aria-label="Commercial / Financial">Comercial e financeiro</h2><span class="badge">Consulta</span></div>
      <div class="module-list">
        <div class="module-row"><span>Ofertas oficiais</span>${
          productsResult.available
            ? `<strong>${escapeHtml(products.length)}</strong>`
            : statusBadge("unavailable")
        }</div>
        <div class="module-row"><span>Reservas oficiais</span>${
          reservationsResult.available
            ? `<strong>${escapeHtml(reservations.length)}</strong>`
            : statusBadge("unavailable")
        }</div>
        <div class="module-row"><span>Pedidos relacionados</span><strong>${escapeHtml(
          orders.filter(Boolean).length,
        )}</strong></div>
        <div class="module-row"><span>Pagamentos relacionados</span><strong>${escapeHtml(
          payments.filter(Boolean).length,
        )}</strong></div>
      </div>
    </section>`;
    const auditContent = auditResult.available
      ? recentActivityMarkup(auditEntries, {
          title: "Audit",
          emptyMessage:
            "Nenhum evento autoritativo relacionado a esta empresa.",
        })
      : '<section class="card empty" data-state="unavailable"><strong>Audit indisponível</strong><span>A fonte autoritativa não respondeu.</span></section>';

    content.innerHTML =
      supportEntityContext() +
      entityTabs("business360", [
        { id: "overview", label: "Overview", content: overviewContent },
        {
          id: "identity",
          label: "Identity / Profile",
          content: profileContent,
        },
        relationshipsContent
          ? {
              id: "relationships",
              label: "Relationships",
              content: relationshipsContent,
            }
          : null,
        {
          id: "commercial",
          label: "Commercial / Financial",
          content: commercialContent,
        },
        activityContent
          ? { id: "activity", label: "Activity", content: activityContent }
          : null,
        { id: "audit", label: "Audit", content: auditContent },
      ]);
    bindEntityTabs();
    return;
  }

  content.innerHTML = `
    <div class="callout">
      <strong>Origem dos dados:</strong>
      o diretório vem do serviço de identidade; cada visão 360º usa somente serviços autorizados para aquela empresa.
    </div>
    <div class="table-wrap" tabindex="0">
      <table>
        <thead><tr><th>Business ID</th><th>Membros</th><th>Fonte</th><th>Visão 360º</th></tr></thead>
        <tbody>
          ${data.businesses
            .map(
              (business) =>
                `<tr>
                  <td><strong>${escapeHtml(business.id)}</strong></td>
                  <td>${business.members.map((member) => escapeHtml(member.email)).join("<br>")}</td>
                  <td>${escapeHtml(business.source)}</td>
                  <td><a href="#businesses:${encodeURIComponent(business.id)}">Abrir empresa</a></td>
                </tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function portalGrantForRender(isCurrent) {
  const operator = state.adminSession?.actor?.id;
  const hash = globalThis.location.hash;
  const current = () =>
    isCurrent() &&
    globalThis.location.hash === hash &&
    operator &&
    state.adminSession?.actor?.id === operator &&
    !state.adminSession?.support;
  return async (context) => {
    if (!current()) return null;
    const session = await auth.getSession(true);
    if (!current() || session?.user?.id !== operator) return null;
    let grant = null;
    const allowed = await createServerPortalDecision(auth)({
      session,
      context,
      onDecision: (value) => {
        grant = value;
      },
    });
    return allowed && current() ? grant : null;
  };
}
async function renderBusinesses(businessId) {
  const currentRender = captureRenderGuard();
  const hash = globalThis.location.hash;
  const isCurrent = () => currentRender() && globalThis.location.hash === hash;
  const portalGrant = portalGrantForRender(isCurrent);
  return renderBusinessCms(
    {
      api,
      content,
      escapeHtml,
      actorHasCapability,
      supportEntityContext,
      currentAdminSession: () => state.adminSession,
      currentDestinationScope: contentCreateScope,
      isCurrent,
      contextualRoute: (id) =>
        contextualBusinessRoute(globalThis.location.hash, id),
      contextualLink: contextualBusinessLink,
      portalGrant,
      appendBusinessPortal: (route, detail) => {
        const context = businessPortalContext(route, detail);
        if (context)
          appendServerPortalActions({
            root: content,
            contexts: [context],
            isCurrent,
            canOpen: async (c) =>
              Boolean((await portalGrant(c))?.tabs?.includes(route.tab)),
          });
      },
    },
    businessId,
    {
      legacyRender: (legacyBusinessId) =>
        renderBusinessesLegacy(legacyBusinessId ?? businessId),
    },
  );
}

async function renderAffiliates(affiliateId) {
  const currentRender = captureRenderGuard();
  const hash = globalThis.location.hash;
  const isCurrent = () => currentRender() && globalThis.location.hash === hash;
  const route = affiliateReturnRoute(hash, affiliateId);
  const initialQuery =
    new URLSearchParams(route.filterQuery).get("query") ?? "";
  const suffix = route.filterQuery ? "?" + route.filterQuery : "";
  if (!affiliateId) {
    const response = await api(
      "/affiliates?limit=100" + (initialQuery ? "&" + route.filterQuery : ""),
    );
    if (!isCurrent()) return;
    const affiliates = response.data ?? [];
    if (affiliates.length === 0 && !initialQuery) {
      content.innerHTML = `
        <section class="card empty-surface" data-empty-state="empty">
          <h2>Nenhum afiliado encontrado</h2>
          <p>Ainda não há afiliados cadastrados. Quando houver participantes ativos, comissões e conversões aparecerão nesta área.</p>
          <div><a class="secondary-button" href="#support">Abrir suporte de afiliados</a></div>
        </section>`;
      return;
    }
    content.innerHTML = `
      <section class="card section-card">
        <div class="section-title">
          <h2>Afiliados</h2>
          <span class="badge">${affiliates.length} registro(s)</span>
        </div>
        <p style="color:var(--muted)">
          Acompanhe afiliados, comissões e conversões. Pagamentos e repasses
          continuam sendo administrados pelo Financeiro.
        </p>
        <form id="affiliate-search-form" class="form-grid">
          <label>
            Buscar afiliado
            <input id="affiliate-search-query" autocomplete="off" value="${escapeHtml(initialQuery)}" placeholder="Affiliate ID, identidade ou categoria" />
          </label>
          <div><button class="secondary-button" type="submit">Buscar</button></div>
        </form>
        <div id="affiliate-list-table" class="table-wrap" tabindex="0" style="margin-top:16px">
          <table>
            <thead>
              <tr><th>Afiliado</th><th>Status</th><th>Perfil</th><th>Participações</th><th>Conversões</th></tr>
            </thead>
            <tbody id="affiliate-list-body">
              ${
                affiliates
                  .map(
                    (affiliate) => `<tr>
                    <td>
                      <a href="#affiliates:${encodeURIComponent(affiliate.affiliateId)}${escapeHtml(suffix)}">
                        <strong>${escapeHtml(affiliate.identityReference || affiliate.affiliateId)}</strong>
                      </a>
                      <br /><small>${escapeHtml(affiliate.affiliateId)}</small>
                    </td>
                    <td>${escapeHtml(affiliate.status)}</td>
                    <td>${escapeHtml(affiliate.roleCategory)}</td>
                    <td>${escapeHtml(affiliate.approvedMembershipCount)} aprovado(s) · ${escapeHtml(affiliate.suspendedMembershipCount)} suspenso(s)</td>
                    <td>${escapeHtml(affiliate.conversionCount)}</td>
                  </tr>`,
                  )
                  .join("") ||
                '<tr><td colspan="5" class="empty">Nenhum afiliado encontrado.</td></tr>'
              }
            </tbody>
          </table>
        </div>
        <section id="affiliate-search-empty" class="empty-surface" data-empty-state="empty" hidden>
          <h2>Nenhum afiliado encontrado</h2>
          <p>Ajuste a busca ou limpe o termo para ver outros afiliados.</p>
        </section>
      </section>`;

    document
      .querySelector("#affiliate-search-form")
      ?.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!isCurrent()) return;
        const query =
          document.querySelector("#affiliate-search-query")?.value?.trim() ??
          "";
        globalThis.location.hash =
          "affiliates" +
          (query ? "?" + new URLSearchParams({ query }).toString() : "");
      });
    return;
  }

  const response = await api(`/affiliates/${encodeURIComponent(affiliateId)}`);
  if (!isCurrent()) return;
  const detail = response.data;
  const affiliate = detail.affiliate;
  const memberships = detail.memberships ?? [];
  const auditResult = await readOwnerProjection("/audit?limit=250", "entries");
  if (!isCurrent()) return;
  const affiliateMembershipEntityIds = memberships.map(
    (membership) => `${affiliateId}:${membership.programId}`,
  );
  const affiliateAuditEntries = canonicalEntityAudit(auditResult.data, {
    kind: "affiliate",
    id: affiliateId,
    relatedEntityIds: affiliateMembershipEntityIds,
  });
  const summaries = detail.summaryByCurrency ?? [];
  const conversions = detail.conversions ?? [];
  const supportActive = Boolean(state.adminSession?.support);
  const actionOptions = memberships
    .filter(
      (membership) =>
        membership.status === "approved" || membership.status === "suspended",
    )
    .map((membership) => {
      const operation =
        membership.status === "approved" ? "suspend" : "reactivate";
      const label = operation === "suspend" ? "Suspender" : "Reativar";
      return `<option value="${escapeHtml(
        `${membership.programId}:${operation}`,
      )}">${label} — ${escapeHtml(membership.programId)} · ${escapeHtml(
        membership.destinationId,
      )}</option>`;
    })
    .join("");

  content.innerHTML = `
    <div class="grid stats">
      <article class="card stat">
        <span class="stat-label">Afiliado</span>
        <strong class="stat-value" style="font-size:16px">${escapeHtml(affiliate.identityReference)}</strong>
        <small>${escapeHtml(affiliate.affiliateId)}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Status da conta</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(affiliate.status)}</strong>
        <small>${escapeHtml(affiliate.accountType)} · ${escapeHtml(affiliate.roleCategory)}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Verificações</span>
        <strong class="stat-value" style="font-size:18px">${affiliate.identityVerified && affiliate.contactVerified ? "OK" : "Pendente"}</strong>
        <small>fraud block: ${affiliate.fraudBlocked ? "sim" : "não"}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Atribuições</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(detail.attribution?.count ?? 0)}</strong>
        <small>última: ${escapeHtml(detail.attribution?.latestAt ?? "—")}</small>
      </article>
    </div>

    <div class="grid two-col">
      <section class="card section-card">
        <div class="section-title">
          <h2>Participações</h2>
          <span class="badge">${memberships.length}</span>
        </div>
        <div class="table-wrap" tabindex="0">
          <table>
            <thead><tr><th>Programa</th><th>Destino</th><th>Status</th><th>Elegível</th><th>Recebimento</th></tr></thead>
            <tbody>
              ${
                memberships
                  .map(
                    (membership) => `<tr>
                    <td><strong>${escapeHtml(membership.programId)}</strong></td>
                    <td><a href="#destinations:${encodeURIComponent(membership.destinationId)}">${escapeHtml(membership.destinationId)}</a></td>
                    <td>${escapeHtml(membership.status)}</td>
                    <td>${membership.eligibleForAttribution ? "sim" : "não"}</td>
                    <td>${escapeHtml(membership.financialOnboardingStatus)}</td>
                  </tr>`,
                  )
                  .join("") ||
                '<tr><td colspan="5" class="empty">Nenhuma membership.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="card section-card">
        <div class="section-title">
          <h2>Comissões</h2>
          <span class="badge">Somente consulta</span>
        </div>
        <div class="module-list">
          ${
            summaries
              .map(
                (summary) => `<div class="module-row">
                <span>${escapeHtml(summary.currency)}</span>
                <span>pendente ${escapeHtml(summary.pendingMinor)} · ganho ${escapeHtml(summary.earnedMinor)} · revertido ${escapeHtml(summary.reversedMinor)} · disputado ${escapeHtml(summary.disputedMinor)}</span>
              </div>`,
              )
              .join("") ||
            '<div class="module-row"><span>Nenhum entitlement</span><span>—</span></div>'
          }
        </div>
        <div class="callout" style="margin-top:14px">
          Responsável pelos repasses: <strong>${escapeHtml(detail.payoutAuthority?.owner ?? "Financial")}</strong>.
          O Control Center não cria saldo, wallet, settlement ou payout.
        </div>
      </section>
    </div>

    <section class="card section-card" style="margin-top:16px">
      <div class="section-title">
        <h2>Conversões recentes</h2>
        <span class="badge">${conversions.length}</span>
      </div>
      <div class="table-wrap" tabindex="0">
        <table>
          <thead><tr><th>Conversão</th><th>Pedido</th><th>Receita elegível</th><th>Comissão</th><th>Estado</th></tr></thead>
          <tbody>
            ${
              conversions
                .map(
                  (conversion) => `<tr>
                  <td><code>${escapeHtml(conversion.conversionId)}</code></td>
                  <td>${escapeHtml(conversion.orderId)}</td>
                  <td>${escapeHtml(conversion.eligibleRevenueMinor)} ${escapeHtml(conversion.currency)}</td>
                  <td>${escapeHtml(conversion.commissionMinor)} ${escapeHtml(conversion.currency)}</td>
                  <td>${escapeHtml(conversion.entitlementStatus)} / ${escapeHtml(conversion.materializationState)}</td>
                </tr>`,
                )
                .join("") ||
              '<tr><td colspan="5" class="empty">Nenhuma conversão.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </section>

    <section class="card section-card" style="margin-top:16px">
      <div class="section-title">
        <h2>Suspensão / reativação</h2>
        <span class="badge gap">Confirmação necessária</span>
      </div>
      ${
        supportActive
          ? '<div class="callout">Ações críticas de afiliados ficam bloqueadas durante o modo de suporte. Encerre a sessão de suporte para operar com o usuário autenticado.</div>'
          : '<div class="callout">A mudança de participação usa o serviço de Afiliados, exige permissão dedicada, reautenticação, motivo e confirmação textual.</div>'
      }
      <form id="affiliate-membership-action-form" class="form-grid">
        <label>
          Participação
          <select id="affiliate-membership-action" ${supportActive ? "disabled" : ""} required>
            <option value="">Selecione</option>
            ${actionOptions}
          </select>
        </label>
        <label>
          Sua senha
          <input id="affiliate-action-password" type="password" autocomplete="current-password" ${supportActive ? "disabled" : ""} required />
        </label>
        <label>
          Motivo obrigatório
          <textarea id="affiliate-action-reason" minlength="8" maxlength="240" ${supportActive ? "disabled" : ""} required></textarea>
        </label>
        <label>
          Confirmação textual
          <input id="affiliate-action-confirmation" autocomplete="off" placeholder="SUSPENDER ou REATIVAR" ${supportActive ? "disabled" : ""} required />
        </label>
        <p id="affiliate-action-status" role="status" style="margin:0;color:var(--muted)"></p>
        <div>
          <button class="primary-button" type="submit" ${supportActive || !actionOptions ? "disabled" : ""}>
            Executar ação governada
          </button>
        </div>
      </form>
    </section>
    <div style="margin-top:16px"><a href="#affiliates${escapeHtml(suffix)}">← Voltar para afiliados</a></div>`;

  const affiliateRenderedSections = [...content.children];
  const membershipOverview = memberships.length
    ? `<section class="card section-card">
        <div class="section-title"><h2>Programas ativos</h2><span class="badge">dados oficiais</span></div>
        <div class="module-list">
          ${memberships
            .map(
              (membership) =>
                `<div class="module-row"><span><strong>${escapeHtml(
                  membership.programId,
                )}</strong><br><small>${escapeHtml(
                  membership.destinationId,
                )}</small></span>${statusBadge(membership.status)}</div>`,
            )
            .join("")}
        </div>
      </section>`
    : "";
  const overviewContent = [
    affiliateRenderedSections[0]?.outerHTML,
    membershipOverview,
  ]
    .filter(Boolean)
    .join("");
  const relationshipsContent =
    affiliateRenderedSections[1]?.children?.[0]?.outerHTML ?? "";
  const commercialContent =
    affiliateRenderedSections[1]?.children?.[1]?.outerHTML ?? "";
  const activityContent = affiliateRenderedSections[2]?.outerHTML ?? "";
  const actionsContent = affiliateRenderedSections[3]?.outerHTML ?? "";
  const backLinkContent = affiliateRenderedSections[4]?.outerHTML ?? "";
  const profileContent = `<section class="card section-card">
    <div class="section-title"><h2>Identity / Profile</h2>${statusBadge(
      affiliate.status,
    )}</div>
    <div class="module-list">
      <div class="module-row"><span>Affiliate ID</span><strong>${escapeHtml(
        affiliate.affiliateId,
      )}</strong></div>
      <div class="module-row"><span>Identity reference</span><strong>${escapeHtml(
        affiliate.identityReference,
      )}</strong></div>
      <div class="module-row"><span>Tipo</span><strong>${escapeHtml(
        affiliate.accountType,
      )}</strong></div>
      <div class="module-row"><span>Categoria</span><strong>${escapeHtml(
        affiliate.roleCategory,
      )}</strong></div>
    </div>
  </section>`;
  const auditContent = auditResult.available
    ? recentActivityMarkup(affiliateAuditEntries, {
        title: "Audit",
        emptyMessage: "Nenhum evento autoritativo ligado a este afiliado.",
      })
    : '<section class="card empty" data-state="unavailable"><strong>Audit indisponível</strong><span>A fonte autoritativa não respondeu.</span></section>';

  content.innerHTML =
    supportEntityContext() +
    entityTabs("affiliate360", [
      { id: "overview", label: "Overview", content: overviewContent },
      { id: "identity", label: "Identity / Profile", content: profileContent },
      relationshipsContent
        ? {
            id: "relationships",
            label: "Relationships",
            content: relationshipsContent,
          }
        : null,
      commercialContent
        ? {
            id: "commercial",
            label: "Commercial / Financial",
            content: commercialContent,
          }
        : null,
      activityContent
        ? { id: "activity", label: "Activity", content: activityContent }
        : null,
      { id: "audit", label: "Audit", content: auditContent },
      actionOptions
        ? {
            id: "actions",
            label: "Settings / Actions",
            content: actionsContent,
          }
        : null,
    ]) +
    backLinkContent;
  bindEntityTabs();
  const grant = portalGrantForRender(isCurrent);
  appendServerPortalActions({
    root: content,
    contexts: affiliatePortalContexts(route, detail),
    isCurrent,
    canOpen: async (c) => Boolean(await grant(c)),
  });

  document
    .querySelector("#affiliate-membership-action-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const status = document.querySelector("#affiliate-action-status");
      try {
        const selected = document.querySelector(
          "#affiliate-membership-action",
        )?.value;
        const [programId, operation] = String(selected || "").split(":");
        if (!programId || !["suspend", "reactivate"].includes(operation)) {
          throw new Error("MEMBERSHIP_ACTION_REQUIRED");
        }
        const confirmationExpected =
          operation === "suspend" ? "SUSPENDER" : "REATIVAR";
        const confirmation = document
          .querySelector("#affiliate-action-confirmation")
          ?.value?.trim();
        if (confirmation !== confirmationExpected) {
          throw new Error(`Digite ${confirmationExpected} para confirmar.`);
        }
        const reason = document
          .querySelector("#affiliate-action-reason")
          ?.value?.trim();
        if (!reason || reason.length < 8) throw new Error("REASON_REQUIRED");
        const password = document.querySelector(
          "#affiliate-action-password",
        )?.value;
        if (!password) throw new Error("PASSWORD_REQUIRED");

        status.textContent = "Reautenticando…";
        await api("/step-up", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        });
        if (!isCurrent()) return;
        status.textContent = "Executando ação governada…";
        await api(
          `/affiliates/${encodeURIComponent(
            affiliateId,
          )}/memberships/${encodeURIComponent(programId)}/${operation}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason, confirmation }),
          },
        );
        if (!isCurrent()) return;
        status.textContent = "Participação atualizada.";
        await renderAffiliates(affiliateId);
        if (!isCurrent()) return;
        content.querySelector('[data-entity-tab="relationships"]')?.click();
      } catch (error) {
        if (!isCurrent()) return;
        status.textContent = error.body?.error || error.message;
      }
    });
}

async function renderCrm(leadId) {
  const isCurrent = captureRenderGuard();
  const canManage =
    actorHasCapability("crm.manage") && !Boolean(state.adminSession?.support);
  const [list, selectedPayload] = await Promise.all([
    api("/crm/leads?limit=100"),
    leadId
      ? api(`/crm/leads/${encodeURIComponent(leadId)}`).catch((error) =>
          error.status === 404 ? { data: null } : Promise.reject(error),
        )
      : Promise.resolve({ data: null }),
  ]);
  if (!isCurrent()) return;
  const leads = Array.isArray(list.data) ? list.data : [];
  const selected = selectedPayload?.data ?? null;

  const fields = [
    ["companyName", "Empresa", "text", true],
    ["segment", "Segmento", "text", false],
    ["contactName", "Contato", "text", false],
    ["whatsapp", "WhatsApp", "text", false],
    ["phone", "Telefone", "text", false],
    ["email", "E-mail", "email", false],
    ["monthlyValue", "Valor mensal", "number", false],
    ["address", "Endereço", "text", false],
    ["website", "Website", "url", false],
    ["source", "Origem", "text", false],
  ];

  const fieldMarkup = (lead = {}) =>
    fields
      .map(
        ([name, label, type, required]) => `
          <label>${escapeHtml(label)}
            <input
              name="${escapeHtml(name)}"
              type="${escapeHtml(type)}"
              value="${escapeHtml(lead[name] ?? "")}"
              ${required ? "required" : ""}
              ${name === "monthlyValue" ? 'step="0.01" min="0"' : ""}
            />
          </label>`,
      )
      .join("");

  const stageOptions = (current) =>
    crmLeadDetailStages
      .map(
        ({ stage, label }) =>
          `<option value="${escapeHtml(stage)}" ${current === stage ? "selected" : ""}>${escapeHtml(label)}</option>`,
      )
      .join("");

  content.innerHTML = `
    <div class="callout">
      <strong>Operação de relacionamento:</strong>
      o Control Center usa apenas os contratos canônicos do CRM; nenhuma tabela,
      regra de pipeline ou autoridade de persistência foi duplicada.
    </div>

    ${
      canManage && !selected
        ? `
          <section class="card section-card" style="margin-bottom:16px">
            <div class="section-title">
              <h2>Novo lead</h2>
              <span class="badge">Edição autorizada</span>
            </div>
            <form id="crm-create-form" class="form-grid">
              ${fieldMarkup()}
              <label>Observações
                <textarea name="notes" maxlength="2000"></textarea>
              </label>
              <button class="primary-button" type="submit">Criar lead</button>
              <p id="crm-create-result" role="status" aria-live="polite"></p>
            </form>
          </section>`
        : ""
    }

    ${
      selected
        ? `
          <section class="card section-card" data-crm-lead-editor>
            <div class="section-title">
              <div>
                <h2>${escapeHtml(selected.companyName ?? "Lead CRM")}</h2>
                <small>#${escapeHtml(selected.id)} · ${escapeHtml(
                  crmLeadDetailStageLabels[selected.stage] ??
                    selected.stage ??
                    "—",
                )}</small>
              </div>
              ${statusBadge(selected.status ?? "active")}
            </div>

            ${
              canManage
                ? `
                  <form id="crm-edit-form" class="form-grid">
                    ${fieldMarkup(selected)}
                    <label>Observações
                      <textarea name="notes" maxlength="2000">${escapeHtml(selected.notes ?? "")}</textarea>
                    </label>
                    <button class="primary-button" type="submit">Salvar alterações</button>
                    <p id="crm-edit-result" role="status" aria-live="polite"></p>
                  </form>

                  <form id="crm-stage-form" class="form-grid" style="margin-top:16px">
                    <label>Etapa do pipeline
                      <select name="stage" required>
                        ${stageOptions(selected.stage)}
                      </select>
                    </label>
                    <button class="secondary-button" type="submit">Atualizar etapa</button>
                    <p id="crm-stage-result" role="status" aria-live="polite"></p>
                  </form>`
                : `
                  <div class="callout">
                    A edição exige permissão específica e fica bloqueada durante o modo de suporte.
                  </div>`
            }
          </section>`
        : ""
    }

    <div class="table-wrap" tabindex="0">
      <table>
        <thead>
          <tr>
            <th>Empresa</th><th>Contato</th><th>Etapa</th><th>Status</th><th>Valor mensal</th>
          </tr>
        </thead>
        <tbody>
          ${
            leads
              .map(
                (lead) => `<tr>
                  <td>
                    <a href="#crm:${encodeURIComponent(lead.id)}"><strong>${escapeHtml(
                      lead.companyName ?? "—",
                    )}</strong></a>
                    <br><small>#${escapeHtml(lead.id)}</small>
                  </td>
                  <td>${escapeHtml(lead.contactName ?? lead.email ?? "—")}</td>
                  <td><span class="badge">${escapeHtml(
                    crmLeadDetailStageLabels[lead.stage] ?? lead.stage ?? "—",
                  )}</span></td>
                  <td>${escapeHtml(lead.status ?? "—")}</td>
                  <td>${escapeHtml(lead.monthlyValue ?? "—")}</td>
                </tr>`,
              )
              .join("") ||
            '<tr><td colspan="5" class="empty">Nenhum lead encontrado ou CRM sem dados.</td></tr>'
          }
        </tbody>
      </table>
    </div>`;

  const payloadFrom = (form) => {
    const data = new FormData(form);
    return {
      companyName: String(data.get("companyName") ?? "").trim(),
      segment: String(data.get("segment") ?? "").trim(),
      contactName: String(data.get("contactName") ?? "").trim(),
      whatsapp: String(data.get("whatsapp") ?? "").trim(),
      phone: String(data.get("phone") ?? "").trim(),
      email: String(data.get("email") ?? "").trim(),
      monthlyValue: String(data.get("monthlyValue") ?? "").trim(),
      address: String(data.get("address") ?? "").trim(),
      website: String(data.get("website") ?? "").trim(),
      source: String(data.get("source") ?? "").trim(),
      notes: String(data.get("notes") ?? "").trim(),
    };
  };

  document
    .querySelector("#crm-create-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const result = form.querySelector("#crm-create-result");
      const submit = form.querySelector('button[type="submit"]');
      try {
        submit.disabled = true;
        result.textContent = "Criando lead no CRM…";
        const created = await api("/crm/leads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payloadFrom(form)),
        });
        if (!isCurrent()) return;
        result.textContent = "Lead criado.";
        const id = created?.data?.id;
        globalThis.location.hash = id
          ? `#crm:${encodeURIComponent(id)}`
          : "#crm";
        if (!id) await renderCrm();
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        submit.disabled = false;
        result.textContent = error.body?.error || error.message;
      }
    });

  document
    .querySelector("#crm-edit-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const result = form.querySelector("#crm-edit-result");
      const submit = form.querySelector('button[type="submit"]');
      try {
        submit.disabled = true;
        result.textContent = "Salvando no CRM…";
        await api(`/crm/leads/${encodeURIComponent(selected.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payloadFrom(form)),
        });
        if (!isCurrent()) return;
        await renderCrm(String(selected.id));
        if (!isCurrent()) return;
        const refreshedResult = document.querySelector("#crm-edit-result");
        if (refreshedResult) refreshedResult.textContent = "Lead atualizado.";
      } catch (error) {
        if (!isCurrent()) return;
        submit.disabled = false;
        result.textContent = error.body?.error || error.message;
      }
    });

  document
    .querySelector("#crm-stage-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const result = form.querySelector("#crm-stage-result");
      const submit = form.querySelector('button[type="submit"]');
      try {
        submit.disabled = true;
        result.textContent = "Atualizando etapa…";
        await api(`/crm/leads/${encodeURIComponent(selected.id)}/stage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stage: String(new FormData(form).get("stage") ?? ""),
          }),
        });
        if (!isCurrent()) return;
        await renderCrm(String(selected.id));
        if (!isCurrent()) return;
        const refreshedResult = document.querySelector("#crm-stage-result");
        if (refreshedResult) refreshedResult.textContent = "Etapa atualizada.";
      } catch (error) {
        if (!isCurrent()) return;
        submit.disabled = false;
        result.textContent = error.body?.error || error.message;
      }
    });
}

async function renderProducts(productId) {
  const isCurrent = captureRenderGuard();
  const supportActive = Boolean(state.adminSession?.support);
  const canManage = actorHasCapability("ticketing.manage") && !supportActive;

  if (!productId) {
    const [data, businessesData] = await Promise.all([
      api("/products?limit=100"),
      api("/businesses"),
    ]);
    if (!isCurrent()) return;
    const products = Array.isArray(data.data) ? data.data : [];
    const businesses = businessesData.businesses ?? [];
    const businessOptions = businesses
      .map(
        (business) =>
          `<option value="${escapeHtml(business.id)}">${escapeHtml(business.id)}</option>`,
      )
      .join("");

    content.innerHTML = `
      <div class="callout">
        Produtos, ofertas e disponibilidade são mantidos pelo sistema de ingressos.
        Criação é idempotente e desativação é uma transição explícita; não existe
        edição arbitrária de preço/capacidade nesta superfície.
      </div>
      ${
        canManage
          ? `<section class="card section-card" style="margin-bottom:16px">
              <div class="section-title">
                <h2>Nova oferta</h2>
                <span class="badge gap">Confirmação necessária</span>
              </div>
              <form id="product-create-form" class="form-grid">
                <label>Empresa
                  <select name="businessId" required>
                    <option value="">Selecione</option>
                    ${businessOptions}
                  </select>
                </label>
                <label>Tipo de produto
                  <select name="productKind" required>
                    <option value="tour">tour</option>
                    <option value="business_experience">business_experience</option>
                    <option value="transport">transport</option>
                  </select>
                </label>
                <label>Referência do produto
                  <input name="productReference" required maxlength="120" autocomplete="off" />
                </label>
                <label>Nome da oferta
                  <input name="label" required minlength="2" maxlength="160" />
                </label>
                <label>Preço em centavos
                  <input name="unitAmountMinor" type="number" min="1" step="1" required />
                </label>
                <label>Moeda
                  <input name="currency" value="BRL" minlength="3" maxlength="3" required />
                </label>
                <label>Versão de preço
                  <input name="pricingVersion" value="morro-pro-v1" maxlength="80" required />
                </label>
                <label>Capacidade
                  <input name="capacity" type="number" min="1" max="100000" step="1" required />
                </label>
                <label>Máximo por reserva
                  <input name="maxPerReservation" type="number" min="1" max="20" step="1" required />
                </label>
                <label>Início das vendas
                  <input name="salesStartAt" type="datetime-local" required />
                </label>
                <label>Fim das vendas
                  <input name="salesEndAt" type="datetime-local" required />
                </label>
                <label>Início da experiência
                  <input name="startsAt" type="datetime-local" required />
                </label>
                <label>Fim da experiência
                  <input name="endsAt" type="datetime-local" required />
                </label>
                <label>Motivo obrigatório
                  <textarea name="reason" minlength="8" maxlength="240" required></textarea>
                </label>
                <label>Sua senha
                  <input name="password" type="password" autocomplete="current-password" required />
                </label>
                <label>Confirmação textual
                  <input name="confirmation" autocomplete="off" placeholder="CRIAR OFERTA" required />
                </label>
                <button class="primary-button" type="submit">Criar oferta governada</button>
                <p id="product-create-result" role="status" aria-live="polite"></p>
              </form>
            </section>`
          : `<div class="callout">Criação de ofertas exige <strong>ticketing.manage</strong> e não é permitida durante Support Mode.</div>`
      }
      <div class="table-wrap" tabindex="0">
        <table>
          <thead><tr><th>Oferta</th><th>Empresa</th><th>Destino</th><th>Disponível</th><th>Preço</th><th>Status</th></tr></thead>
          <tbody>
            ${
              products
                .map(
                  ({ offer, businessId, availableQuantity }) => `
                  <tr>
                    <td><strong><a href="#products:${encodeURIComponent(offer.id)}">${escapeHtml(offer.label)}</a></strong><br><small>${escapeHtml(offer.product?.kind)} · ${escapeHtml(offer.product?.reference)}</small></td>
                    <td>${escapeHtml(businessId ?? "—")}</td>
                    <td>${escapeHtml(offer.destinationId)}</td>
                    <td>${escapeHtml(availableQuantity)} / ${escapeHtml(offer.capacity)}</td>
                    <td>${escapeHtml(formatMinorUnits(offer.unitAmount))}</td>
                    <td>${statusBadge(offer.enabled ? "available" : "disabled")}</td>
                  </tr>`,
                )
                .join("") ||
              '<tr><td colspan="6" class="empty">Nenhuma oferta encontrada.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;

    document
      .querySelector("#product-create-form")
      ?.addEventListener("submit", async (event) => {
        if (!isCurrent()) return;
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        const result = form.querySelector("#product-create-result");
        const confirmation = String(values.get("confirmation") || "").trim();
        if (confirmation !== "CRIAR OFERTA") {
          result.textContent = "Digite CRIAR OFERTA para confirmar.";
          return;
        }
        const asIso = (name) => {
          const date = new Date(String(values.get(name) || ""));
          if (!Number.isFinite(date.getTime())) {
            throw new Error(`Data inválida: ${name}`);
          }
          return date.toISOString();
        };
        try {
          result.textContent = "Reautenticando…";
          await api("/step-up", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              password: String(values.get("password") || ""),
            }),
          });
          if (!isCurrent()) return;
          const requestKey = `cc_offer_${crypto.randomUUID().replaceAll("-", "_")}`;
          result.textContent = "Criando oferta…";
          const created = await api("/products/offers", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              businessId: String(values.get("businessId") || ""),
              requestKey,
              offer: {
                productKind: String(values.get("productKind") || ""),
                productReference: String(
                  values.get("productReference") || "",
                ).trim(),
                label: String(values.get("label") || "").trim(),
                unitAmountMinor: Number(values.get("unitAmountMinor")),
                currency: String(values.get("currency") || "")
                  .trim()
                  .toUpperCase(),
                pricingVersion: String(
                  values.get("pricingVersion") || "",
                ).trim(),
                capacity: Number(values.get("capacity")),
                maxPerReservation: Number(values.get("maxPerReservation")),
                salesStartAt: asIso("salesStartAt"),
                salesEndAt: asIso("salesEndAt"),
                startsAt: asIso("startsAt"),
                endsAt: asIso("endsAt"),
              },
              reason: String(values.get("reason") || "").trim(),
              confirmation: "CRIAR OFERTA",
            }),
          });
          if (!isCurrent()) return;
          result.textContent = "Oferta criada com sucesso.";
          await renderProducts(created.data?.id);
          if (!isCurrent()) return;
        } catch (error) {
          if (!isCurrent()) return;
          result.textContent =
            error.body?.error || error.message || "Falha ao criar oferta.";
        }
      });
    return;
  }

  const data = await api(`/products/${encodeURIComponent(productId)}`);
  if (!isCurrent()) return;
  const detail = data.data;
  const projection = detail.projection;
  const offer = projection.offer;
  const availability = detail.availability;
  const canDisable =
    canManage && Boolean(projection.businessId) && Boolean(offer.enabled);
  content.innerHTML = `
    <div class="grid stats">
      <article class="card stat"><span class="stat-label">Oferta</span><strong class="stat-value" style="font-size:18px">${escapeHtml(offer.label)}</strong><small>${escapeHtml(offer.id)}</small></article>
      <article class="card stat"><span class="stat-label">Disponibilidade</span><strong class="stat-value">${escapeHtml(availability.remainingQuantity ?? projection.availableQuantity)}</strong><small>capacidade ${escapeHtml(offer.capacity)}</small></article>
      <article class="card stat"><span class="stat-label">Preço</span><strong class="stat-value" style="font-size:18px">${escapeHtml(formatMinorUnits(offer.unitAmount))}</strong><small>${escapeHtml(offer.pricingVersion)}</small></article>
      <article class="card stat"><span class="stat-label">Estado</span><strong class="stat-value" style="font-size:18px">${escapeHtml(offer.enabled ? "ativo" : "desativado")}</strong><small>${escapeHtml(offer.product?.kind)}</small></article>
    </div>
    <div class="grid two-col">
      <section class="card section-card">
        <div class="section-title"><h2>Relações</h2><span class="badge">Ingressos e check-in</span></div>
        <div class="module-list">
          <div class="module-row"><span>Empresa</span><strong>${escapeHtml(projection.businessId ?? "—")}</strong></div>
          <div class="module-row"><span>Destino</span><strong>${escapeHtml(offer.destinationId)}</strong></div>
          <div class="module-row"><span>Produto</span><strong>${escapeHtml(offer.product?.reference)}</strong></div>
          <div class="module-row"><span>Reservas</span><strong>${escapeHtml(projection.reservationCount)}</strong></div>
        </div>
      </section>
      <section class="card section-card">
        <div class="section-title"><h2>Janela operacional</h2></div>
        <div class="module-list">
          <div class="module-row"><span>Vendas</span><strong>${escapeHtml(offer.salesStartAt)} → ${escapeHtml(offer.salesEndAt)}</strong></div>
          <div class="module-row"><span>Experiência</span><strong>${escapeHtml(offer.startsAt)} → ${escapeHtml(offer.endsAt)}</strong></div>
          <div class="module-row"><span>Máx. por reserva</span><strong>${escapeHtml(offer.maxPerReservation)}</strong></div>
          <div class="module-row"><span>Comprometido</span><strong>${escapeHtml(projection.committedQuantity)}</strong></div>
        </div>
      </section>
    </div>
    <div class="callout" style="margin-top:16px">
      A oferta não é editada diretamente nesta tela. Quando precisa sair de venda, o sistema de ingressos desativa a disponibilidade preservando o histórico e as relações existentes.
    </div>
    ${
      offer.enabled
        ? `<section class="card section-card" style="margin-top:16px">
            <div class="section-title"><h2>Desativar oferta</h2><span class="badge gap">Confirmação necessária</span></div>
            <form id="product-disable-form" class="form-grid">
              <label>Sua senha
                <input name="password" type="password" autocomplete="current-password" ${canDisable ? "" : "disabled"} required />
              </label>
              <label>Motivo obrigatório
                <textarea name="reason" minlength="8" maxlength="240" ${canDisable ? "" : "disabled"} required></textarea>
              </label>
              <label>Confirmação textual
                <input name="confirmation" autocomplete="off" placeholder="DESATIVAR OFERTA" ${canDisable ? "" : "disabled"} required />
              </label>
              <button class="primary-button" type="submit" ${canDisable ? "" : "disabled"}>Desativar oferta</button>
              <p id="product-disable-result" role="status" aria-live="polite"></p>
            </form>
          </section>`
        : ""
    }
    <div style="margin-top:16px"><a href="#products">← Voltar para Produtos e Ofertas</a></div>`;

  document
    .querySelector("#product-disable-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const values = new FormData(form);
      const result = form.querySelector("#product-disable-result");
      if (
        String(values.get("confirmation") || "").trim() !== "DESATIVAR OFERTA"
      ) {
        result.textContent = "Digite DESATIVAR OFERTA para confirmar.";
        return;
      }
      try {
        result.textContent = "Reautenticando…";
        await api("/step-up", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            password: String(values.get("password") || ""),
          }),
        });
        if (!isCurrent()) return;
        result.textContent = "Desativando oferta…";
        await api(`/products/${encodeURIComponent(productId)}/disable`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            businessId: projection.businessId,
            reason: String(values.get("reason") || "").trim(),
            confirmation: "DESATIVAR OFERTA",
          }),
        });
        if (!isCurrent()) return;
        result.textContent = "Oferta desativada.";
        await renderProducts(productId);
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        result.textContent =
          error.body?.error || error.message || "Falha ao desativar oferta.";
      }
    });
}

async function renderReservations(reservationId) {
  const isCurrent = captureRenderGuard();
  if (!reservationId) {
    const data = await api("/reservations?limit=100");
    if (!isCurrent()) return;
    const reservations = Array.isArray(data.data) ? data.data : [];
    if (reservations.length === 0) {
      content.innerHTML = `
        <section class="card empty-surface" data-empty-state="empty">
          <h2>Nenhuma reserva encontrada</h2>
          <p>As reservas aparecerão aqui assim que clientes concluírem uma solicitação.</p>
          <div><a class="secondary-button" href="#ticketing">Ver ingressos e disponibilidade</a></div>
        </section>`;
      return;
    }
    content.innerHTML = `
      <div class="callout">
        As reservas mostram disponibilidade, empresa,
        pedido e pagamento. Estados confirmados só podem ser revertidos pelo fluxo financeiro autorizado.
      </div>
      <div class="table-wrap" tabindex="0">
        <table>
          <thead><tr><th>Reserva</th><th>Oferta</th><th>Cliente</th><th>Empresa</th><th>Status</th><th>Pedido / Pagamento</th></tr></thead>
          <tbody>
            ${
              reservations
                .map(
                  ({ reservation, businessId, inventoryLabel }) => `
                  <tr>
                    <td><strong><a href="#reservations:${encodeURIComponent(reservation.id)}">${escapeHtml(reservation.id)}</a></strong><br><small>${escapeHtml(reservation.createdAt)}</small></td>
                    <td>${escapeHtml(inventoryLabel)}<br><small>${escapeHtml(reservation.product?.reference)}</small></td>
                    <td>${escapeHtml(reservation.holderReference)}</td>
                    <td>${escapeHtml(businessId ?? "—")}</td>
                    <td>${statusBadge(reservation.status)}</td>
                    <td>${reservation.orderId ? `<a href="#orders:${encodeURIComponent(reservation.orderId)}">${escapeHtml(reservation.orderId)}</a>` : "—"}<br>${reservation.paymentId ? `<a href="#financial:${encodeURIComponent(reservation.paymentId)}">${escapeHtml(reservation.paymentId)}</a>` : "—"}</td>
                  </tr>`,
                )
                .join("") ||
              '<tr><td colspan="6" class="empty">Nenhuma reserva encontrada.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;
    return;
  }

  const data = await api(`/reservations/${encodeURIComponent(reservationId)}`);
  if (!isCurrent()) return;
  const detail = data.data;
  const reservation = detail.reservation;
  const events = detail.events ?? [];
  const supportActive = Boolean(state.adminSession?.support);
  const canCancelHeld =
    reservation.status === "held" &&
    actorHasCapability("ticketing.manage") &&
    !supportActive;
  content.innerHTML = `
    <div class="grid stats">
      <article class="card stat"><span class="stat-label">Status</span><strong class="stat-value" style="font-size:20px">${escapeHtml(reservation.status)}</strong><small>${escapeHtml(reservation.id)}</small></article>
      <article class="card stat"><span class="stat-label">Quantidade</span><strong class="stat-value">${escapeHtml(reservation.quantity)}</strong><small>${escapeHtml(formatMinorUnits(reservation.unitAmount))}</small></article>
      <article class="card stat"><span class="stat-label">Empresa</span><strong class="stat-value" style="font-size:16px">${escapeHtml(detail.businessId ?? "—")}</strong><small>${escapeHtml(reservation.destinationId)}</small></article>
      <article class="card stat"><span class="stat-label">Cliente</span><strong class="stat-value" style="font-size:16px">${escapeHtml(reservation.holderReference)}</strong><small>referência da reserva</small></article>
    </div>
    <div class="grid two-col">
      <section class="card section-card">
        <div class="section-title"><h2>Relações transacionais</h2></div>
        <div class="module-list">
          <div class="module-row"><span>Inventário</span><strong>${escapeHtml(detail.inventoryLabel)} · ${escapeHtml(reservation.inventoryId)}</strong></div>
          <div class="module-row"><span>Produto</span><strong>${escapeHtml(reservation.product?.kind)} · ${escapeHtml(reservation.product?.reference)}</strong></div>
          <div class="module-row"><span>Pedido</span><strong>${reservation.orderId ? `<a href="#orders:${encodeURIComponent(reservation.orderId)}">${escapeHtml(reservation.orderId)}</a>` : "—"}</strong></div>
          <div class="module-row"><span>Pagamento</span><strong>${reservation.paymentId ? `<a href="#financial:${encodeURIComponent(reservation.paymentId)}">${escapeHtml(reservation.paymentId)}</a>` : "—"}</strong></div>
        </div>
      </section>
      <section class="card section-card">
        <div class="section-title"><h2>Histórico</h2><span class="badge">Histórico protegido</span></div>
        <div class="module-list">
          ${
            events
              .map(
                (event) =>
                  `<div class="module-row"><span>${escapeHtml(event.eventType)}</span><strong>${escapeHtml(event.occurredAt)} · ${escapeHtml(event.actorReference)}</strong></div>`,
              )
              .join("") || '<div class="empty">Sem eventos registrados.</div>'
          }
        </div>
      </section>
    </div>
    <div class="callout" style="margin-top:16px">
      Cancelamento de reserva confirmada não é uma mudança manual de status: exige o processo autorizado de estorno financeiro.
      Reservas em <strong>held</strong> podem ser canceladas aqui somente pelo processo protegido.
    </div>
    ${
      reservation.status === "held"
        ? `<section class="card section-card" style="margin-top:16px">
            <div class="section-title">
              <h2>Cancelar hold</h2>
              <span class="badge gap">Confirmação necessária</span>
            </div>
            <div class="callout">
              ${
                supportActive
                  ? "Ação crítica bloqueada durante Support Mode."
                  : "O sistema confirma o estado atual antes de liberar a reserva."
              }
            </div>
            <form id="reservation-cancel-form" class="form-grid">
              <label>Sua senha
                <input name="password" type="password" autocomplete="current-password"
                  ${canCancelHeld ? "" : "disabled"} required />
              </label>
              <label>Motivo obrigatório
                <textarea name="reason" minlength="8" maxlength="240"
                  ${canCancelHeld ? "" : "disabled"} required></textarea>
              </label>
              <label>Confirmação textual
                <input name="confirmation" autocomplete="off" placeholder="CANCELAR RESERVA"
                  ${canCancelHeld ? "" : "disabled"} required />
              </label>
              <button class="primary-button" type="submit"
                ${canCancelHeld ? "" : "disabled"}>Cancelar hold governado</button>
              <p id="reservation-cancel-result" role="status" aria-live="polite"></p>
            </form>
          </section>`
        : ""
    }
    <div style="margin-top:16px"><a href="#reservations">← Voltar para Reservas</a></div>`;

  document
    .querySelector("#reservation-cancel-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const values = new FormData(form);
      const result = form.querySelector("#reservation-cancel-result");
      if (
        String(values.get("confirmation") || "").trim() !== "CANCELAR RESERVA"
      ) {
        result.textContent = "Digite CANCELAR RESERVA para confirmar.";
        return;
      }
      try {
        result.textContent = "Reautenticando…";
        await api("/step-up", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            password: String(values.get("password") || ""),
          }),
        });
        if (!isCurrent()) return;
        result.textContent = "Cancelando reserva pendente…";
        await api(`/reservations/${encodeURIComponent(reservationId)}/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reason: String(values.get("reason") || "").trim(),
            confirmation: "CANCELAR RESERVA",
          }),
        });
        if (!isCurrent()) return;
        result.textContent = "Hold cancelado com sucesso.";
        await renderReservations(reservationId);
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        result.textContent =
          error.body?.error || error.message || "Falha ao cancelar hold.";
      }
    });
}

async function renderTicketing() {
  const isCurrent = captureRenderGuard();
  const supportActive = Boolean(state.adminSession?.support);
  const canManage = actorHasCapability("ticketing.manage") && !supportActive;
  const data = await api("/ticketing/inventory").catch((error) => ({
    data: [],
    error,
  }));
  if (!isCurrent()) return;
  const inventory = Array.isArray(data.data) ? data.data : [];

  content.innerHTML = `
    <div class="callout">
      <strong>Ingressos e check-in:</strong>
      validação/check-in e credenciais offline permanecem no domínio Ticketing.
      Produtos/ofertas e reservas globais usam as superfícies administrativas dedicadas.
    </div>

    <div class="grid two-col">
      <section class="card section-card">
        <div class="section-title">
          <h2>Validar check-in</h2>
          <span class="badge gap">Confirmação necessária</span>
        </div>
        <form id="ticketing-checkin-form" class="form-grid">
          <label>Código do ingresso (QR)
            <textarea name="qrPayload" ${canManage ? "" : "disabled"} required></textarea>
          </label>
          <label>Sua senha
            <input name="password" type="password" autocomplete="current-password" ${canManage ? "" : "disabled"} required />
          </label>
          <label>Motivo obrigatório
            <textarea name="reason" minlength="8" maxlength="240" ${canManage ? "" : "disabled"} required></textarea>
          </label>
          <label>Confirmação textual
            <input name="confirmation" autocomplete="off" placeholder="VALIDAR CHECK-IN" ${canManage ? "" : "disabled"} required />
          </label>
          <button class="primary-button" type="submit" ${canManage ? "" : "disabled"}>
            Validar ticket
          </button>
          <p id="ticketing-checkin-result" role="status" aria-live="polite"></p>
        </form>
      </section>

      <section class="card section-card">
        <div class="section-title">
          <h2>Provisionar dispositivo offline</h2>
          <span class="badge gap">Confirmação necessária</span>
        </div>
        <form id="ticketing-device-provision-form" class="form-grid">
          <label>Device ID
            <input name="deviceId" pattern="tdv_[A-Za-z0-9_-]{8,116}" placeholder="tdv_operacao_01" ${canManage ? "" : "disabled"} required />
          </label>
          <label>Destino
            <input name="destinationId" placeholder="morro-de-sao-paulo" ${canManage ? "" : "disabled"} required />
          </label>
          <label>TTL em segundos
            <input name="ttlSeconds" type="number" min="300" max="86400" step="1" value="14400" ${canManage ? "" : "disabled"} required />
          </label>
          <label>Sua senha
            <input name="password" type="password" autocomplete="current-password" ${canManage ? "" : "disabled"} required />
          </label>
          <label>Motivo obrigatório
            <textarea name="reason" minlength="8" maxlength="240" ${canManage ? "" : "disabled"} required></textarea>
          </label>
          <label>Confirmação textual
            <input name="confirmation" autocomplete="off" placeholder="PROVISIONAR DISPOSITIVO" ${canManage ? "" : "disabled"} required />
          </label>
          <button class="primary-button" type="submit" ${canManage ? "" : "disabled"}>
            Provisionar credencial
          </button>
          <p id="ticketing-device-provision-result" role="status" aria-live="polite"></p>
          <label id="ticketing-device-token-wrap" hidden>
            Credencial emitida — exibida somente nesta resposta
            <textarea id="ticketing-device-token" readonly></textarea>
          </label>
        </form>
      </section>
    </div>

    <section class="card section-card" style="margin-top:16px">
      <div class="section-title">
        <h2>Revogar dispositivo offline</h2>
        <span class="badge gap">Confirmação necessária</span>
      </div>
      <form id="ticketing-device-revoke-form" class="form-grid">
        <label>Device ID
          <input name="deviceId" pattern="tdv_[A-Za-z0-9_-]{8,116}" placeholder="tdv_operacao_01" ${canManage ? "" : "disabled"} required />
        </label>
        <label>Sua senha
          <input name="password" type="password" autocomplete="current-password" ${canManage ? "" : "disabled"} required />
        </label>
        <label>Motivo obrigatório
          <textarea name="reason" minlength="8" maxlength="240" ${canManage ? "" : "disabled"} required></textarea>
        </label>
        <label>Confirmação textual
          <input name="confirmation" autocomplete="off" placeholder="REVOGAR DISPOSITIVO" ${canManage ? "" : "disabled"} required />
        </label>
        <button class="primary-button" type="submit" ${canManage ? "" : "disabled"}>
          Revogar dispositivo
        </button>
        <p id="ticketing-device-revoke-result" role="status" aria-live="polite"></p>
      </form>
    </section>

    <section class="card section-card" style="margin-top:16px">
      <div class="section-title">
        <h2>Inventário operacional</h2>
        <span class="badge">${inventory.length}</span>
      </div>
      ${
        data.error
          ? '<div class="callout">Runtime Ticketing indisponível nesta execução; os comandos continuam fail-closed.</div>'
          : ""
      }
      <div class="table-wrap" tabindex="0">
        <table>
          <thead><tr><th>Oferta</th><th>Referência</th><th>Disponibilidade</th><th>Preço</th></tr></thead>
          <tbody>
            ${
              inventory
                .map(
                  (offer) =>
                    `<tr>
                  <td><strong>${escapeHtml(offer.label ?? offer.id ?? "—")}</strong></td>
                  <td>${escapeHtml(offer.productReference ?? offer.id ?? "—")}</td>
                  <td>${escapeHtml(offer.available ?? offer.capacity ?? "—")}</td>
                  <td>${escapeHtml(offer.unitAmount?.minorUnits ?? offer.unitAmountMinor ?? "—")} ${escapeHtml(offer.unitAmount?.currency ?? offer.currency ?? "")}</td>
                </tr>`,
                )
                .join("") ||
              '<tr><td colspan="4" class="empty">Inventário indisponível ou vazio.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </section>`;

  const stepUp = async (form) => {
    if (!isCurrent()) return;
    const values = new FormData(form);
    await api("/step-up", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        password: String(values.get("password") || ""),
      }),
    });
    if (!isCurrent()) return;
    return values;
  };

  document
    .querySelector("#ticketing-checkin-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const result = form.querySelector("#ticketing-checkin-result");
      const preview = new FormData(form);
      if (
        String(preview.get("confirmation") || "").trim() !== "VALIDAR CHECK-IN"
      ) {
        result.textContent = "Digite VALIDAR CHECK-IN para confirmar.";
        return;
      }
      try {
        result.textContent = "Reautenticando…";
        const values = await stepUp(form);
        if (!isCurrent()) return;
        const response = await api("/ticketing/operator/check-in", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            qrPayload: String(values.get("qrPayload") || "").trim(),
            reason: String(values.get("reason") || "").trim(),
            confirmation: "VALIDAR CHECK-IN",
          }),
        });
        if (!isCurrent()) return;
        result.textContent = `Check-in validado: ${response.data?.status ?? "OK"}.`;
      } catch (error) {
        if (!isCurrent()) return;
        result.textContent =
          error.body?.error || error.message || "Falha ao validar check-in.";
      }
    });

  document
    .querySelector("#ticketing-device-provision-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const result = form.querySelector("#ticketing-device-provision-result");
      const preview = new FormData(form);
      if (
        String(preview.get("confirmation") || "").trim() !==
        "PROVISIONAR DISPOSITIVO"
      ) {
        result.textContent = "Digite PROVISIONAR DISPOSITIVO para confirmar.";
        return;
      }
      try {
        result.textContent = "Reautenticando…";
        const values = await stepUp(form);
        if (!isCurrent()) return;
        const response = await api("/ticketing/operator/offline-devices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            deviceId: String(values.get("deviceId") || "").trim(),
            destinationId: String(values.get("destinationId") || "").trim(),
            ttlSeconds: Number(values.get("ttlSeconds")),
            reason: String(values.get("reason") || "").trim(),
            confirmation: "PROVISIONAR DISPOSITIVO",
          }),
        });
        if (!isCurrent()) return;
        result.textContent =
          "Credencial provisionada. Armazene-a no dispositivo autorizado.";
        const wrap = form.querySelector("#ticketing-device-token-wrap");
        const token = form.querySelector("#ticketing-device-token");
        if (response.data?.token && wrap && token) {
          token.value = response.data.token;
          wrap.hidden = false;
        }
      } catch (error) {
        if (!isCurrent()) return;
        result.textContent =
          error.body?.error ||
          error.message ||
          "Falha ao provisionar dispositivo.";
      }
    });

  document
    .querySelector("#ticketing-device-revoke-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const result = form.querySelector("#ticketing-device-revoke-result");
      const preview = new FormData(form);
      if (
        String(preview.get("confirmation") || "").trim() !==
        "REVOGAR DISPOSITIVO"
      ) {
        result.textContent = "Digite REVOGAR DISPOSITIVO para confirmar.";
        return;
      }
      try {
        result.textContent = "Reautenticando…";
        const values = await stepUp(form);
        if (!isCurrent()) return;
        const deviceId = String(values.get("deviceId") || "").trim();
        const response = await api(
          `/ticketing/operator/offline-devices/${encodeURIComponent(
            deviceId,
          )}/revoke`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              reason: String(values.get("reason") || "").trim(),
              confirmation: "REVOGAR DISPOSITIVO",
            }),
          },
        );
        if (!isCurrent()) return;
        result.textContent = response.data?.revokedAt
          ? `Dispositivo revogado em ${response.data.revokedAt}.`
          : "Dispositivo já estava revogado.";
      } catch (error) {
        if (!isCurrent()) return;
        result.textContent =
          error.body?.error || error.message || "Falha ao revogar dispositivo.";
      }
    });
}

function formatMinorUnits(money) {
  const minor = Number(money?.minorUnits);
  const currency = String(money?.currency ?? "");
  if (!Number.isFinite(minor) || !currency) return "—";
  try {
    return new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency,
    }).format(minor / 100);
  } catch {
    return `${minor} ${currency}`;
  }
}

function createReconciliationRunId() {
  const time = Date.now().toString(36);
  const suffix = Math.random().toString(36).slice(2, 10);
  return `rrn_admin_${time}_${suffix}`;
}

async function renderOrders(orderId) {
  const isCurrent = captureRenderGuard();
  if (!orderId) {
    content.innerHTML = `
      <section class="card section-card">
        <div class="section-title">
          <h2>Consultar pedido</h2>
          <span class="badge">Somente consulta</span>
        </div>
        <p style="color:var(--muted)">
          A consulta usa o serviço responsável por Pedidos. O Control Center
          não lê a tabela de pedidos diretamente.
        </p>
        <form id="order-lookup-form" class="form-grid">
          <label>
            Identificador do pedido
            <input id="order-lookup-id" required autocomplete="off" placeholder="ord_..." />
          </label>
          <div><button class="primary-button" type="submit">Consultar pedido</button></div>
        </form>
      </section>`;
    document
      .querySelector("#order-lookup-form")
      ?.addEventListener("submit", (event) => {
        event.preventDefault();
        const id = document.querySelector("#order-lookup-id")?.value?.trim();
        if (id) globalThis.location.hash = `#orders:${encodeURIComponent(id)}`;
      });
    return;
  }

  const data = await api(`/orders/${encodeURIComponent(orderId)}`);
  if (!isCurrent()) return;
  const order = data.data;
  content.innerHTML = `
    <div class="callout">
      <strong>Pedidos:</strong> consulta administrativa protegida.
    </div>
    <div class="grid stats">
      <article class="card stat">
        <span class="stat-label">Identificador do pedido</span>
        <strong class="stat-value" style="font-size:16px">${escapeHtml(order.id)}</strong>
        <small>${escapeHtml(order.source?.kind ?? "—")}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Status</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(order.status)}</strong>
        <small>Atualizado ${escapeHtml(order.updatedAt ?? "—")}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Valor</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(formatMinorUnits(order.pricing?.amount))}</strong>
        <small>${escapeHtml(order.pricing?.planName ?? "—")}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Referência</span>
        <strong class="stat-value" style="font-size:16px">${escapeHtml(order.source?.reference ?? "—")}</strong>
        <small>Fonte do pedido</small>
      </article>
    </div>
    <div style="margin-top:16px">
      <a href="#orders">← Consultar outro pedido</a>
    </div>`;
}

async function renderFinancial(paymentId) {
  const isCurrent = captureRenderGuard();
  if (!paymentId) {
    const adminSession = await api("/session");
    if (!isCurrent()) return;
    state.adminSession = adminSession;
    applySupportBanner();
    const supportActive = Boolean(state.adminSession?.support);
    const periodEnd = new Date();
    const periodStart = new Date(
      periodEnd.getTime() - 30 * 24 * 60 * 60 * 1000,
    );
    const from = periodStart.toISOString();
    const to = periodEnd.toISOString();
    const summaryResult = supportActive
      ? { data: null }
      : await api(
          `/financial/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        ).catch((error) => ({ data: null, error }));
    if (!isCurrent()) return;
    const summary = summaryResult.data ?? null;
    const paymentRows = summary?.payments ?? [];
    const reconciliationRows = summary?.reconciliation ?? [];
    const confirmedRows = paymentRows.filter(
      (row) => row.status === "confirmed",
    );
    const pendingRows = paymentRows.filter((row) => row.status === "pending");
    const totalCount = paymentRows.reduce(
      (total, row) => total + Number(row.count || 0),
      0,
    );
    const confirmedCount = confirmedRows.reduce(
      (total, row) => total + Number(row.count || 0),
      0,
    );
    const pendingCount = pendingRows.reduce(
      (total, row) => total + Number(row.count || 0),
      0,
    );
    const openFindingCount = reconciliationRows
      .filter((row) => row.state !== "resolved")
      .reduce((total, row) => total + Number(row.count || 0), 0);
    const formatSummaryAmounts = (rows) => {
      const byCurrency = new Map();
      for (const row of rows) {
        const currency = String(row.currency || "BRL");
        byCurrency.set(
          currency,
          (byCurrency.get(currency) ?? 0) + Number(row.amountMinor || 0),
        );
      }
      return (
        [...byCurrency.entries()]
          .map(([currency, minorUnits]) =>
            formatMinorUnits({ currency, minorUnits }),
          )
          .join(" · ") || "—"
      );
    };
    const periodLabel = summary
      ? `${new Date(summary.period.from).toLocaleDateString("pt-BR")} a ${new Date(
          summary.period.to,
        ).toLocaleDateString("pt-BR")}`
      : "Últimos 30 dias";

    content.innerHTML = `
      <div class="section-title">
        <div>
          <h2>Resumo do período</h2>
          <small style="color:var(--muted)">${escapeHtml(periodLabel)} · dados somente para consulta</small>
        </div>
      </div>
      ${
        summary
          ? `<div class="grid stats">
            <article class="card stat">
              <span class="stat-label">Movimentações</span>
              <strong class="stat-value">${escapeHtml(totalCount)}</strong>
              <small>registros no período</small>
            </article>
            <article class="card stat">
              <span class="stat-label">Confirmados</span>
              <strong class="stat-value">${escapeHtml(confirmedCount)}</strong>
              <small>${escapeHtml(formatSummaryAmounts(confirmedRows))}</small>
            </article>
            <article class="card stat">
              <span class="stat-label">Pendentes</span>
              <strong class="stat-value">${escapeHtml(pendingCount)}</strong>
              <small>${escapeHtml(formatSummaryAmounts(pendingRows))}</small>
            </article>
            <article class="card stat">
              <span class="stat-label">Conciliação</span>
              <strong class="stat-value">${escapeHtml(openFindingCount)}</strong>
              <small>pendência(s) aberta(s)</small>
            </article>
          </div>`
          : `<section class="card empty-surface" data-empty-state="unavailable">
            <h2>Resumo indisponível</h2>
            <p>Não foi possível carregar o resumo deste período. As consultas avançadas continuam disponíveis abaixo.</p>
          </section>`
      }

      <section class="technical-details" data-advanced-disclosure data-expanded="false">
        <button type="button" class="technical-details-toggle" data-advanced-toggle aria-expanded="false" aria-controls="financial-advanced-body">Consultas avançadas</button>
        <div id="financial-advanced-body" class="technical-details-body" data-advanced-body aria-hidden="true">
        <div class="grid two-col" style="margin-top:14px">
          <section class="card section-card">
            <div class="section-title">
              <h2>Consultar pagamento</h2>
              <span class="badge">Financeiro</span>
            </div>
            <form id="payment-lookup-form" class="form-grid">
              <label>
                Identificador do pagamento
                <input id="payment-lookup-id" required autocomplete="off" placeholder="pay_..." />
              </label>
              <div><button class="primary-button" type="submit">Abrir pagamento</button></div>
            </form>
          </section>
          <section class="card section-card">
            <div class="section-title">
              <h2>Consultar lançamento</h2>
              <span class="badge">Somente consulta</span>
            </div>
            <form id="ledger-lookup-form" class="form-grid">
              <label>
                Referência do lançamento
                <input id="ledger-lookup-key" required autocomplete="off" placeholder="payment_approved_..." />
              </label>
              <div><button class="secondary-button" type="submit">Consultar lançamento</button></div>
            </form>
            <div id="ledger-result" style="margin-top:14px"></div>
          </section>
        </div>
        <div class="callout" style="margin-top:16px">
          Consultas avançadas não permitem alterar saldo ou estado financeiro diretamente.
        </div>
        </div>
      </section>`;

    document
      .querySelector("#payment-lookup-form")
      ?.addEventListener("submit", (event) => {
        event.preventDefault();
        const id = document.querySelector("#payment-lookup-id")?.value?.trim();
        if (id) {
          globalThis.location.hash = `#financial:${encodeURIComponent(id)}`;
        }
      });

    document
      .querySelector("#ledger-lookup-form")
      ?.addEventListener("submit", async (event) => {
        if (!isCurrent()) return;
        event.preventDefault();
        const key = document.querySelector("#ledger-lookup-key")?.value?.trim();
        const result = document.querySelector("#ledger-result");
        if (!key || !result) return;
        result.textContent = "Consultando…";
        try {
          const response = await api(
            `/financial/ledger/${encodeURIComponent(key)}`,
          );
          if (!isCurrent()) return;
          const ledger = response.data;
          result.innerHTML = `
            <div class="module-list">
              <div class="module-row"><span>ID da transação</span><strong>${escapeHtml(ledger.id)}</strong></div>
              <div class="module-row"><span>Referência do lançamento</span><span>${escapeHtml(ledger.externalKey)}</span></div>
              <div class="module-row"><span>Ocorrido em</span><span>${escapeHtml(ledger.occurredAt)}</span></div>
              <div class="module-row"><span>Lançamentos</span><span>${escapeHtml(ledger.postings?.length ?? 0)}</span></div>
            </div>`;
        } catch (error) {
          if (!isCurrent()) return;
          result.textContent = error.body?.error || error.message;
        }
      });
    return;
  }

  const [paymentResponse, findingsResponse] = await Promise.all([
    api(`/payments/${encodeURIComponent(paymentId)}`),
    api(
      `/financial/reconciliation/payments/${encodeURIComponent(paymentId)}/findings`,
    ).catch((error) => ({ data: { findings: [] }, error })),
  ]);
  if (!isCurrent()) return;
  const payment = paymentResponse.data;
  const findings = findingsResponse.data?.findings ?? [];

  content.innerHTML = `
    <div class="grid stats">
      <article class="card stat">
        <span class="stat-label">Identificador do pagamento</span>
        <strong class="stat-value" style="font-size:16px">${escapeHtml(payment.id)}</strong>
        <small>Registro financeiro</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Status</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(payment.status)}</strong>
        <small>${escapeHtml(payment.updatedAt ?? "—")}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Valor</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(formatMinorUnits(payment.amount))}</strong>
        <small>${escapeHtml(payment.subject?.reference ?? "—")}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Provider reference</span>
        <strong class="stat-value" style="font-size:15px">${escapeHtml(payment.providerReference ?? "—")}</strong>
        <small>Somente leitura</small>
      </article>
    </div>

    <div class="grid two-col">
      <section class="card section-card">
        <div class="section-title">
          <h2>Pendências de conciliação</h2>
          <span class="badge">${findings.length} aberta(s)</span>
        </div>
        <div class="table-wrap" tabindex="0">
          <table>
            <thead><tr><th>Finding</th><th>Tipo</th><th>Severidade</th><th>Estado</th><th>Ação</th></tr></thead>
            <tbody>
              ${
                findings
                  .map(
                    (finding) =>
                      `<tr>
                        <td><code>${escapeHtml(finding.id)}</code></td>
                        <td>${escapeHtml(finding.kind)}</td>
                        <td>${escapeHtml(finding.severity)}</td>
                        <td>${escapeHtml(finding.state)}</td>
                        <td><button class="secondary-button" type="button" data-ack-finding="${escapeHtml(finding.id)}">Reconhecer</button></td>
                      </tr>`,
                  )
                  .join("") ||
                '<tr><td colspan="5" class="empty">Nenhum finding aberto.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="card section-card">
        <div class="section-title">
          <h2>Ações críticas</h2>
          <span class="badge gap">Confirmação necessária</span>
        </div>
        <div class="callout">
          Produção está bloqueada por código. Em staging/dev, cada ação exige reautenticação,
          motivo, confirmação textual, idempotência e auditoria.
        </div>
        <form id="financial-action-form" class="form-grid">
          <label>
            Sua senha
            <input id="financial-password" type="password" autocomplete="current-password" required />
          </label>
          <label>
            Motivo obrigatório
            <textarea id="financial-reason" minlength="8" maxlength="240" required placeholder="Explique por que esta ação é necessária"></textarea>
          </label>
          <label>
            Confirmação textual
            <input id="financial-confirmation" autocomplete="off" required placeholder="REFUNDAR, RECONCILIAR ou CONFIRMAR" />
          </label>
          <p id="financial-action-status" role="status" style="margin:0;color:var(--muted)"></p>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="financial-reconcile" class="secondary-button" type="button">Executar reconciliation</button>
            <button id="financial-refund" class="primary-button" type="button">Solicitar refund total</button>
          </div>
        </form>
      </section>
    </div>
    <div style="margin-top:16px"><a href="#financial">← Consultar outro pagamento</a></div>`;

  async function financialStepUp() {
    const password = document.querySelector("#financial-password")?.value;
    if (!password) throw new Error("PASSWORD_REQUIRED");
    await api("/step-up", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (!isCurrent()) return;
  }

  function actionInputs(expectedConfirmation) {
    const reason = document.querySelector("#financial-reason")?.value?.trim();
    const confirmation = document
      .querySelector("#financial-confirmation")
      ?.value?.trim();
    if (!reason || reason.length < 8) throw new Error("REASON_REQUIRED");
    if (confirmation !== expectedConfirmation) {
      throw new Error(`Digite ${expectedConfirmation} para confirmar.`);
    }
    return { reason, confirmation };
  }

  async function runAction(action) {
    const status = document.querySelector("#financial-action-status");
    if (!status) return;
    status.textContent = "Reautenticando…";
    try {
      await financialStepUp();
      if (!isCurrent()) return;
      const input = actionInputs(
        action === "refund" ? "REFUNDAR" : "RECONCILIAR",
      );
      status.textContent = "Executando ação governada…";
      if (action === "refund") {
        const result = await api(
          `/financial/refunds/${encodeURIComponent(paymentId)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          },
        );
        if (!isCurrent()) return;
        status.textContent = `Refund aceito pelo domínio: ${result.data?.status ?? "OK"}.`;
      } else {
        const result = await api(
          `/financial/reconciliation/payments/${encodeURIComponent(paymentId)}/runs`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...input,
              runId: createReconciliationRunId(),
            }),
          },
        );
        if (!isCurrent()) return;
        status.textContent = `Reconciliation concluída: ${result.data?.findingCount ?? 0} finding(s).`;
      }
      await renderFinancial(paymentId);
      if (!isCurrent()) return;
    } catch (error) {
      if (!isCurrent()) return;
      status.textContent = error.body?.error || error.message;
    }
  }

  document
    .querySelector("#financial-refund")
    ?.addEventListener("click", () => runAction("refund"));
  document
    .querySelector("#financial-reconcile")
    ?.addEventListener("click", () => runAction("reconcile"));

  content.querySelectorAll("[data-ack-finding]").forEach((button) =>
    button.addEventListener("click", async () => {
      if (!isCurrent()) return;
      const status = document.querySelector("#financial-action-status");
      if (!status) return;
      try {
        const input = actionInputs("CONFIRMAR");
        await financialStepUp();
        if (!isCurrent()) return;
        status.textContent = "Reconhecendo finding…";
        await api(
          `/financial/reconciliation/findings/${encodeURIComponent(
            button.dataset.ackFinding,
          )}/acknowledge`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          },
        );
        if (!isCurrent()) return;
        status.textContent = "Finding reconhecido.";
        await renderFinancial(paymentId);
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        status.textContent = error.body?.error || error.message;
      }
    }),
  );
}

function contentIdentifierSegment(value, fallback) {
  return (
    String(value ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback
  );
}

function createContentDraftToken() {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function")
    return cryptoApi.randomUUID();
  if (typeof cryptoApi?.getRandomValues !== "function") {
    throw new Error("CONTENT_DRAFT_TOKEN_UNAVAILABLE");
  }
  return Array.from(cryptoApi.getRandomValues(new Uint8Array(16)), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

function generatedContentReference(parts, separator, maxLength, token) {
  const base = parts.join(separator);
  const prefix =
    base
      .slice(0, Math.max(1, maxLength - token.length - 1))
      .replace(/[-_:./]+$/g, "") || "content";
  return `${prefix}${separator}${token}`;
}

function generatedContentDraftId({ kind, destinationId, title, token }) {
  return generatedContentReference(
    [
      contentIdentifierSegment(kind, "content"),
      contentIdentifierSegment(destinationId, "destination"),
      contentIdentifierSegment(title, "conteudo"),
    ],
    "-",
    160,
    token,
  );
}

function generatedContentSourceReference({ kind, destinationId, token }) {
  return generatedContentReference(
    [
      contentIdentifierSegment(kind, "content"),
      contentIdentifierSegment(destinationId, "destination"),
    ],
    ":",
    240,
    token,
  );
}

function contentRevisionInput(doc) {
  return {
    id: doc.id,
    destinationId: doc.destinationId,
    locale: doc.locale,
    expectedRevision: doc.version,
    expectedStatus: doc.status,
    expectedUpdatedAt: doc.updatedAt,
  };
}

let pendingContentCreatePreset = null;

function contentCreateScope() {
  try {
    const storage = globalThis.sessionStorage;
    const scope =
      storage?.getItem("md_control_center_destination_scope_v1") || "global";
    if (scope === "global") return { scope, destinationId: null };
    const destinationId = storage?.getItem(
      "md_control_center_destination_context_v1",
    );
    if (
      scope === "destination" &&
      typeof destinationId === "string" &&
      destinationId.length <= 120 &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(destinationId)
    )
      return { scope, destinationId };
  } catch {
    // Unreadable context cannot authorize creating a document.
  }
  return null;
}

function sameContentCreateScope(before, after) {
  return Boolean(
    before &&
    after &&
    before.scope === after.scope &&
    before.destinationId === after.destinationId,
  );
}

function contentCreateRegistry(payload) {
  if (!Array.isArray(payload?.destinations)) return null;
  const seen = new Set();
  for (const destination of payload.destinations) {
    const id = destination?.id;
    if (
      typeof id !== "string" ||
      id.length > 120 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) ||
      !["active", "suspended"].includes(destination.status) ||
      seen.has(id)
    )
      return null;
    seen.add(id);
  }
  return payload.destinations;
}

function contentCreateActor(session) {
  const actor = session?.actor;
  if (
    typeof actor?.id !== "string" ||
    !actor.id ||
    actor.status !== "active" ||
    !Array.isArray(actor.capabilities) ||
    !actor.capabilities.includes("content.manage")
  )
    return null;
  const support = session.support;
  if (
    support &&
    (typeof support.supportSessionId !== "string" ||
      !support.supportSessionId ||
      typeof support.effectiveUser?.id !== "string" ||
      !support.effectiveUser.id)
  )
    return null;
  return {
    actorId: actor.id,
    supportSessionId: support?.supportSessionId ?? null,
    effectiveUserId: support?.effectiveUser?.id ?? null,
  };
}

function sameContentCreateActor(before, after) {
  return Boolean(
    before &&
    after &&
    before.actorId === after.actorId &&
    before.supportSessionId === after.supportSessionId &&
    before.effectiveUserId === after.effectiveUserId,
  );
}

function queueContentCreatePreset(preset) {
  pendingContentCreatePreset = Object.freeze({ ...preset });
  globalThis.location.hash = "#content";
}

function osmDraftActor(session) {
  if (
    session?.support ||
    !["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(
      session?.actor?.canonicalRole,
    )
  )
    return null;
  return contentCreateActor(session);
}

function osmDraftDestination(item, scope) {
  return (
    scope?.scope === "destination" &&
    item?.id === scope.destinationId &&
    item.status === "active" &&
    Array.isArray(item.modules) &&
    item.modules.includes("map") &&
    item.featureFlags?.map !== false
  );
}

function osmDraftSelection(form, destinationId) {
  const read = (name) => form.elements.namedItem(name).value;
  const documentId = read("documentId");
  const locale = read("locale");
  const sourceReference = read("sourceReference");
  const version = read("osmVersion");
  const reason = read("reason")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (
    !/^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(documentId) ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(sourceReference) ||
    !/^[1-9][0-9]{0,15}$/u.test(version) ||
    !Number.isSafeInteger(Number(version)) ||
    reason.length < 8 ||
    reason.length > 240 ||
    locale.length > 40 ||
    !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/u.test(locale)
  )
    return null;
  try {
    if (Intl.getCanonicalLocales(locale)[0] !== locale) return null;
  } catch {
    return null;
  }
  return {
    mode: "osm-draft",
    destinationId,
    documentId,
    locale,
    sourceReference,
    osmVersion: Number(version),
    reason,
  };
}

function bindOsmDraft(form, scope, creator, current) {
  const password = form.elements.namedItem("confirmation");
  const submit = form.querySelector("button");
  const status = form.querySelector('[role="status"]');
  const role = state.adminSession.actor.canonicalRole;
  const allowed = (session) =>
    sameContentCreateActor(creator, osmDraftActor(session)) &&
    session.actor.canonicalRole === role;
  let revision = 0;
  let busy = false;
  form.addEventListener("input", () => revision++);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const initial = revision;
    const selection = osmDraftSelection(form, scope.destinationId);
    const valid = () =>
      current() &&
      document.querySelector("#osm-draft-form") === form &&
      sameContentCreateScope(scope, contentCreateScope()) &&
      allowed(state.adminSession) &&
      revision === initial &&
      JSON.stringify(osmDraftSelection(form, scope.destinationId)) ===
        JSON.stringify(selection);
    if (!selection || !valid() || !password.value) {
      password.value = "";
      status.textContent =
        "Confira destino, identificação, idioma, versão, motivo e senha.";
      return;
    }
    busy = submit.disabled = true;
    let sent = false;
    try {
      status.textContent = "Confirmando acesso…";
      const confirmation = destinationStepUp(password.value);
      password.value = "";
      await confirmation;
      if (!valid()) throw new Error();
      const [registry, session] = await Promise.all([
        api("/destinations", { cache: "no-store" }),
        api("/session", { cache: "no-store" }),
      ]);
      if (
        !valid() ||
        !allowed(session) ||
        !contentCreateRegistry(registry)?.some((item) =>
          osmDraftDestination(item, scope),
        )
      )
        throw new Error();
      sent = true;
      status.textContent = "Criando rascunho…";
      const { data } = await api("/content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selection),
      });
      if (!current()) return;
      if (
        !valid() ||
        data?.decision !== "review_only" ||
        data.status !== "draft" ||
        data.version !== 1 ||
        data.id !== selection.documentId ||
        data.destinationId !== scope.destinationId ||
        data.locale !== selection.locale
      )
        throw new Error();
      status.textContent =
        data.auditPending === true
          ? "Rascunho criado com auditoria pendente. Não reenvie. "
          : "Rascunho criado para revisão. ";
      const link = document.createElement("a");
      link.href = "#content:" + encodeURIComponent(data.id);
      link.textContent = "Abrir rascunho";
      status.append(link);
    } catch (error) {
      if (!current()) return;
      status.textContent = !sent
        ? "Confirmação inválida ou contexto alterado. Confira seu acesso e os dados."
        : error?.status === 409
          ? "Conflito. Consulte a biblioteca antes de prosseguir. Não reenvie."
          : "Resultado não confirmado. Confira a biblioteca e a auditoria. Não reenvie.";
    } finally {
      password.value = "";
      if (!sent) busy = submit.disabled = false;
    }
  });
}

const osmSourceCategories = Object.freeze({
  beaches: "Praias",
  restaurants: "Restaurantes",
  hotels: "Hospedagem",
  attractions: "Atrações",
  nightlife: "Vida noturna",
  shops: "Lojas",
  transport: "Transporte",
});
let osmSourceRequest = null;

function cancelOsmSourceRequest() {
  osmSourceRequest?.abort();
  osmSourceRequest = null;
}

function osmSourceIso(value) {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

function validOsmSourcePage(page, id) {
  const s = page?.source;
  const refs = new Set();
  return (
    page?.destinationId === id &&
    typeof page.collectionVersion === "string" &&
    /^[a-f0-9]{64}$/u.test(page.collectionVersion) &&
    ["fresh", "stale"].includes(page.availability) &&
    s?.provider === "openstreetmap" &&
    s.license === "ODbL-1.0" &&
    s.attribution === "© OpenStreetMap contributors" &&
    s.attributionUrl === "https://www.openstreetmap.org/copyright" &&
    osmSourceIso(s.receivedAt) &&
    osmSourceIso(s.sourceReportedSnapshotAt) &&
    Array.isArray(page.items) &&
    page.items.length <= 100 &&
    (page.nextCursor === null ||
      (typeof page.nextCursor === "string" &&
        /^[A-Za-z0-9_-]{1,512}$/u.test(page.nextCursor) &&
        page.items.length === 100)) &&
    page.items.every((p) => {
      if (
        p?.kind !== "osm-source-reported" ||
        typeof p.sourceReference !== "string" ||
        !/^osm:(node|way|relation):[1-9][0-9]{0,15}$/u.test(
          p.sourceReference,
        ) ||
        refs.has(p.sourceReference) ||
        !Number.isSafeInteger(p.osmVersion) ||
        p.osmVersion < 1 ||
        typeof p.title !== "string" ||
        !p.title.trim() ||
        p.title.length > 220 ||
        typeof p.category !== "string" ||
        !Object.hasOwn(osmSourceCategories, p.category) ||
        !Number.isFinite(p.latitude) ||
        Math.abs(p.latitude) > 90 ||
        !Number.isFinite(p.longitude) ||
        Math.abs(p.longitude) > 180 ||
        p.positionKind !==
          (p.sourceReference.startsWith("osm:node:")
            ? "node"
            : "approximate-center")
      )
        return false;
      refs.add(p.sourceReference);
      return true;
    })
  );
}

// Match the map's facts-v1 allowlist. Never display arbitrary provider tags.
const osmFactLabels = [
  ["*", "wheelchair=yes", "Acesso para cadeira de rodas"],
  ["*", "wheelchair=limited", "Acesso limitado para cadeira de rodas"],
  ["*", "wheelchair=no", "Sem acesso para cadeira de rodas"],
  ["restaurants", "cuisine=pizza", "Pizza"],
  ["restaurants", "cuisine=seafood", "Frutos do mar"],
  ["restaurants", "diet:vegetarian=yes", "Opções vegetarianas"],
  ["restaurants", "diet:vegetarian=only", "Apenas opções vegetarianas"],
  ["restaurants", "diet:vegetarian=no", "Sem opções vegetarianas"],
  ["beaches attractions", "sport=surfing", "Surfe"],
  ["beaches attractions", "sport=scuba_diving", "Mergulho autônomo"],
  ["shops", "shop=clothes", "Loja de roupas"],
  ["shops", "shop=supermarket", "Supermercado"],
  [
    "attractions",
    "historic=castle historic=fort historic=monument historic=memorial historic=ruins",
    "Local histórico",
  ],
  ["nightlife", "amenity=nightclub", "Casa noturna"],
  ["hotels", "tourism=hotel", "Hotel"],
  ["hotels", "tourism=hostel", "Hostel"],
  ["hotels", "tourism=guest_house", "Casa de hóspedes"],
  ["hotels", "tourism=motel", "Motel"],
  ["hotels", "internet_access=wlan", "Wi-Fi"],
  ["hotels", "internet_access=yes", "Acesso à internet"],
  ["hotels", "internet_access=no", "Sem acesso à internet"],
  ["hotels", "swimming_pool=yes", "Piscina"],
  ["hotels", "swimming_pool=no", "Sem piscina"],
];

function osmFactSummary({ category, facts }, version) {
  if (version !== "facts-v1" || !Array.isArray(facts) || facts.length > 32)
    return "";
  const labels = new Set();
  const keys = new Map();
  for (const [categories, codes, label] of osmFactLabels) {
    if (categories !== "*" && !categories.split(" ").includes(category))
      continue;
    for (const code of codes.split(" ")) {
      if (!facts.includes(code)) continue;
      const key = code.split("=")[0];
      if (key === "cuisine" || key === "sport") labels.add(label);
      else keys.set(key, keys.has(key) ? null : label);
    }
  }
  for (const label of keys.values()) if (label) labels.add(label);
  return labels.size
    ? "<br><small>" + escapeHtml([...labels].join(" · ")) + "</small>"
    : "";
}

// An advisory index, never a publication proof or permission to create a draft.
async function osmEditorialIndex(id, library, signal) {
  // A full page may be truncated. Reuse the initial read only if complete.
  const places =
    Array.isArray(library) && library.length < 100
      ? library.filter((d) => d?.kind === "place" && d.destinationId === id)
      : (
          await api(
            "/content?destinationId=" +
              encodeURIComponent(id) +
              "&kind=place&limit=250",
            { cache: "no-store", signal },
          )
        ).data;
  if (!Array.isArray(places) || places.length >= 250) return null;
  const byRef = new Map();
  for (const doc of places) {
    const ref = doc?.sourceReference;
    if (
      doc?.kind !== "place" ||
      doc.destinationId !== id ||
      typeof ref !== "string" ||
      !ref.trim()
    )
      return null;
    if (!/^osm\s*:/iu.test(ref.trim())) continue;
    if (!/^osm:(node|way|relation):[1-9][0-9]{0,15}$/u.test(ref)) return null;
    const group = byRef.get(ref) ?? [];
    group.push(doc);
    byRef.set(ref, group);
  }
  return byRef;
}

function osmEditorialStatus(p, index, availability, suffix = "") {
  if (!index) return "Comparação indisponível";
  const existing = index.get(p.sourceReference);
  if (!existing) {
    return availability === "fresh" &&
      p.positionKind === "node" &&
      ["beaches", "restaurants", "hotels"].includes(p.category)
      ? "Para triagem"
      : "Somente consulta";
  }
  const unclear = "Conferir identidade";
  const matches = existing.filter(
    (d) =>
      typeof d.locale === "string" &&
      d.locale.toLowerCase().replaceAll("_", "-") === "pt-br",
  );
  if (
    existing.some(
      (d) =>
        typeof d.locale !== "string" ||
        d.locale.length > 40 ||
        !/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/iu.test(d.locale),
    )
  )
    return unclear;
  if (!matches.length) return "Ficha em outro idioma";
  const [doc] = matches;
  const fields = doc.fields;
  const statuses = {
    draft: "Rascunho",
    preview: "Prévia",
    scheduled: "Agendada",
    published: "Publicada",
    archived: "Arquivada",
  };
  const [, type, objectId] = p.sourceReference.split(":");
  if (
    matches.length !== 1 ||
    typeof doc.id !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(doc.id) ||
    typeof doc.status !== "string" ||
    !Object.hasOwn(statuses, doc.status) ||
    !fields ||
    (fields.osmProvider !== undefined &&
      fields.osmProvider !== "openstreetmap") ||
    (fields.osmType !== undefined && fields.osmType !== type) ||
    (fields.osmObjectId !== undefined && fields.osmObjectId !== objectId)
  )
    return unclear;
  if (fields.osmVersion !== p.osmVersion) return "Revisar versão da fonte";
  // The CC detail route has one segment and does not decode nested colons.
  if (doc.id.includes(":"))
    return statuses[doc.status] + " · " + escapeHtml(doc.id);
  return (
    '<a href="#content:' +
    encodeURIComponent(doc.id) +
    suffix +
    '">' +
    statuses[doc.status] +
    " · Abrir ficha</a>"
  );
}

function bindOsmSourcePanel(
  panel,
  scope,
  destinations,
  isCurrent,
  library,
  suffix = "",
) {
  if (!panel) return;
  cancelOsmSourceRequest();
  const status = panel.querySelector('[role="status"]');
  const rows = panel.querySelector("tbody");
  const table = panel.querySelector(".table-wrap");
  const next = panel.querySelector("[data-osm-next]");
  const restart = panel.querySelector("[data-osm-restart]");
  const source = panel.querySelector("[data-osm-source]");
  const id = scope?.destinationId;
  const actor = state.adminSession?.actor;
  if (
    !actorHasCapability("content.read") ||
    actor?.status !== "active" ||
    state.adminSession?.support
  ) {
    status.textContent = "Consulta indisponível neste acesso.";
    return;
  }
  if (
    scope?.scope !== "destination" ||
    !destinations.some((d) => d.id === id && d.status === "active")
  ) {
    status.textContent =
      "Selecione um destino ativo para consultar os locais do mapa.";
    return;
  }
  const checkAuth = auth.captureAuthGuard();
  const current = () => {
    try {
      checkAuth();
    } catch {
      return false;
    }
    return (
      panel.isConnected &&
      isCurrent() &&
      sameContentCreateScope(scope, contentCreateScope()) &&
      state.adminSession?.actor?.id === actor.id &&
      state.adminSession?.actor?.status === "active" &&
      !state.adminSession?.support &&
      actorHasCapability("content.read")
    );
  };
  let version = null;
  let cursor = null;
  let pageNumber = 0;
  const seen = new Set();
  let editorial = null;
  const clear = () => {
    rows.replaceChildren();
    table.hidden = true;
    source.textContent = "";
    next.disabled = true;
  };
  async function load(requestCursor = null) {
    if (!current()) return;
    cancelOsmSourceRequest();
    const controller = new AbortController();
    osmSourceRequest = controller;
    const live = () =>
      current() &&
      osmSourceRequest === controller &&
      !controller.signal.aborted;
    clear();
    restart.disabled = true;
    panel.setAttribute("aria-busy", "true");
    status.textContent = "Carregando locais informados pela fonte…";
    try {
      // This bbox only filters the server's already bounded, owner-scoped
      // collection. It neither expands the source radius nor starts a fetch.
      const params = new URLSearchParams({
        projection: "osm-source",
        destinationId: id,
        locale: "pt-br",
        bbox: "-180,-90,180,90",
        limit: "100",
      });
      if (requestCursor) params.set("cursor", requestCursor);
      const response = await globalThis.fetch(
        `/d/${encodeURIComponent(id)}/api/places/v1/map?${params}`,
        {
          method: "GET",
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        },
      );
      if (!live()) return;
      if (!response.ok) {
        status.textContent =
          response.status === 404
            ? "Fonte não habilitada para este destino."
            : response.status === 409
              ? "A coleção mudou. Atualize desde o início."
              : "Fonte temporariamente indisponível.";
        cursor = null;
        version = null;
        pageNumber = 0;
        return;
      }
      const page = await response.json();
      if (!live()) return;
      if (
        !validOsmSourcePage(page, id) ||
        page.items.some((p) => seen.has(p.sourceReference)) ||
        (requestCursor &&
          (page.collectionVersion !== version ||
            page.nextCursor === requestCursor)) ||
        pageNumber >= 20 ||
        (pageNumber === 19 && page.nextCursor !== null)
      )
        throw Error("OSM_SOURCE_RESPONSE_INVALID");
      if (!requestCursor && page.items.length) {
        editorial = await osmEditorialIndex(
          id,
          library,
          controller.signal,
        ).catch(() => null);
        if (!live()) return;
      }
      for (const p of page.items) seen.add(p.sourceReference);
      version = page.collectionVersion;
      cursor = page.nextCursor;
      pageNumber++;
      source.textContent = `Fonte de ${page.source.sourceReportedSnapshotAt} · recebida ${page.source.receivedAt} · ${page.availability === "stale" ? "dados desatualizados" : "dados recentes"}.`;
      rows.innerHTML = page.items
        .map(
          (p) =>
            `<tr><td><strong>${escapeHtml(p.title)}</strong><br><small>${escapeHtml(p.sourceReference)} · v${escapeHtml(p.osmVersion)}</small></td><td>${escapeHtml(osmSourceCategories[p.category])}${osmFactSummary(p, page.factsVersion)}</td><td>${escapeHtml(p.latitude)}, ${escapeHtml(p.longitude)}<br><small>${p.positionKind === "node" ? "Ponto informado" : "Centro aproximado"}</small></td><td>${osmEditorialStatus(p, editorial, page.availability, suffix)}</td></tr>`,
        )
        .join("");
      table.hidden = page.items.length === 0;
      next.disabled = !cursor;
      status.textContent = page.items.length
        ? `Página ${pageNumber} · ${page.items.length} locais (não verificados).`
        : "Nenhum local retornado pela fonte nesta coleção.";
    } catch {
      if (live()) {
        clear();
        cursor = null;
        version = null;
        pageNumber = 0;
        status.textContent =
          "Não foi possível confirmar os dados da fonte. Atualize desde o início.";
      }
    } finally {
      if (live()) {
        panel.setAttribute("aria-busy", "false");
        restart.disabled = false;
      }
    }
  }
  next.addEventListener("click", () => {
    if (cursor && !next.disabled) return load(cursor);
  });
  restart.addEventListener("click", () => {
    seen.clear();
    library = null;
    editorial = null;
    version = null;
    cursor = null;
    pageNumber = 0;
    return load();
  });
  return load();
}

// The destination shortcut is a separate, read-only entry into the editor's
// existing library. Never fall back to the global list or an unscoped ID lookup.
async function readDestinationContent(contentId, isCurrent) {
  const scope = contentCreateScope();
  const id = scope?.destinationId;
  const hash = globalThis.location.hash;
  const suffix = "?destinationId=" + encodeURIComponent(id);
  const actorId = state.adminSession?.actor?.id;
  const current = () =>
    isCurrent() &&
    globalThis.location.hash === hash &&
    sameContentCreateScope(scope, contentCreateScope()) &&
    state.adminSession?.actor?.id === actorId &&
    state.adminSession.actor.status === "active" &&
    !state.adminSession.support &&
    actorHasCapability("content.read");
  if (
    !id ||
    typeof actorId !== "string" ||
    !actorId ||
    !current() ||
    hash !== "#content" + (contentId ? ":" + contentId : "") + suffix
  )
    return null;
  const registry = contentCreateRegistry(
    await api("/destinations", { cache: "no-store" }),
  );
  const destination = registry?.find(
    (d) => d.id === id && d.status === "active",
  );
  if (!destination || !current()) return null;
  const path = "/content" + suffix;
  const { data } = await api(path + "&limit=100", { cache: "no-store" });
  const valid = (rows, limit) =>
    Array.isArray(rows) &&
    rows.length <= limit &&
    rows.every(
      (d) =>
        d?.destinationId === id &&
        typeof d.id === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(d.id),
    ) &&
    new Set(rows.map((d) => d.id)).size === rows.length;
  if (!current() || !valid(data, 100)) return null;
  let documentData;
  if (contentId) {
    const matches = (d) => encodeURIComponent(d.id) === contentId;
    documentData = data.find(matches);
    // A link in the OSM comparison can come from its larger, places-only page.
    if (!documentData && data.length === 100) {
      const { data: places } = await api(path + "&kind=place&limit=250", {
        cache: "no-store",
      });
      if (
        !current() ||
        !valid(places, 250) ||
        !places.every((d) => d.kind === "place")
      )
        return null;
      documentData = places.find(matches);
    }
    if (!documentData) return null;
  }
  return { destination, data, documentData, suffix, current };
}

async function renderContent(contentId) {
  const isCurrent = captureRenderGuard();
  let scoped;
  if (globalThis.location.hash.includes("?")) {
    pendingContentCreatePreset = null;
    scoped = await readDestinationContent(contentId, isCurrent).catch(
      () => null,
    );
    if (!isCurrent()) return;
    if (!scoped?.current()) {
      content.innerHTML =
        '<section class="card empty" role="status">Conteúdo indisponível para este destino.</section>';
      return;
    }
  }
  const suffix = scoped?.suffix ?? "";
  const canManage = !scoped && actorHasCapability("content.manage");

  if (!contentId) {
    const creationHash = globalThis.location.hash;
    const isCurrentCreation = () =>
      isCurrent() && globalThis.location.hash === creationHash;
    const creationScope = contentCreateScope();
    const creator = contentCreateActor(state.adminSession);
    const requestedPreset = pendingContentCreatePreset;
    pendingContentCreatePreset = null;
    const [data, destinationPayload] = scoped
      ? [{ data: scoped.data }, { destinations: [scoped.destination] }]
      : await Promise.all([
          api("/content?limit=100"),
          api("/destinations", { cache: "no-store" }).catch((error) => {
            if (
              error?.name === "AbortError" ||
              error?.status === 401 ||
              error?.message === "AUTH_REQUIRED"
            )
              throw error;
            return null;
          }),
        ]);
    if (!isCurrentCreation()) return;
    const documents = data.data ?? [];
    const destinations = contentCreateRegistry(destinationPayload) ?? [];
    const scopeMatches = sameContentCreateScope(
      creationScope,
      contentCreateScope(),
    );
    const creationDestinations = scopeMatches
      ? destinations.filter(
          (destination) =>
            (creationScope.scope === "global" ||
              destination.id === creationScope.destinationId) &&
            (!requestedPreset ||
              destination.id === requestedPreset.destinationId),
        )
      : [];
    const fixedDestinationId =
      requestedPreset?.destinationId ?? creationScope?.destinationId ?? "";
    const destinationLabelById = new Map(
      destinations.map((destination) => [
        destination.id,
        destination.branding?.name ?? destination.id,
      ]),
    );
    const destinationOptions =
      (fixedDestinationId
        ? ""
        : '<option value="" selected disabled>Selecione um destino</option>') +
      creationDestinations
        .map(
          (destination) =>
            `<option value="${escapeHtml(destination.id)}"${destination.id === fixedDestinationId ? " selected" : ""}>${escapeHtml(
              (destination.branding?.name || destination.id) +
                (destination.status === "suspended" ? " (suspenso)" : ""),
            )}</option>`,
        )
        .join("");
    const logicalReferences = Array.from(
      new Set(
        documents
          .map((document) => document.sourceReference)
          .filter((reference) => typeof reference === "string" && reference),
      ),
    );
    const logicalReferenceOptions = logicalReferences
      .map((reference) => `<option value="${escapeHtml(reference)}"></option>`)
      .join("");
    const mediaReferenceOptions = documents
      .filter((document) => document.kind === "media")
      .map(
        (document) =>
          `<option value="${escapeHtml(document.id)}">${escapeHtml(
            contentField(document, "title") || document.id,
          )}</option>`,
      )
      .join("");
    const canCreate =
      canManage &&
      sameContentCreateActor(creator, contentCreateActor(state.adminSession)) &&
      creationDestinations.length > 0;
    const preset = canCreate ? requestedPreset : null;
    const canDraftOsm =
      canCreate &&
      !preset &&
      osmDraftActor(state.adminSession) &&
      creationDestinations.some((item) =>
        osmDraftDestination(item, creationScope),
      );
    content.innerHTML = `
      <div class="grid${scoped ? "" : " two-col"}">
        <section class="card section-card">
          <div class="section-title">
            <div>
              <h2>Biblioteca editorial</h2>
              <small style="color:var(--muted)">${scoped ? escapeHtml(scoped.destination.branding?.name || scoped.destination.id) + " · Somente consulta" : "Visão global"} · Conteúdos em preparação, revisão e publicação.</small>
            </div>
            <span class="badge">${documents.length} item(ns)</span>
          </div>
          <div class="table-wrap" tabindex="0">
            <table>
              <thead>
                <tr><th>Conteúdo</th><th>Tipo</th><th>Status</th><th>Destino</th><th>Idioma</th></tr>
              </thead>
              <tbody>
                ${
                  documents
                    .map(
                      (document) => `<tr>
                        <td>
                          <a href="#content:${encodeURIComponent(document.id)}${suffix}">
                            <strong>${escapeHtml(contentField(document, "title") || "Conteúdo sem título")}</strong>
                          </a>
                        </td>
                        <td>${escapeHtml({ destination: "Destino", category: "Categoria", place: "Local", media: "Mídia", tour: "Passeio", event: "Evento", translation: "Tradução", seo: "SEO", offer_reference: "Referência de oferta" }[document.kind] ?? "Conteúdo")}</td>
                        <td>${statusBadge(document.status)}</td>
                        <td>${escapeHtml(destinationLabelById.get(document.destinationId) ?? document.destinationId ?? "Destino indisponível")}</td>
                        <td>${escapeHtml({ "pt-BR": "Português", en: "Inglês", es: "Espanhol", he: "Hebraico" }[document.locale] ?? "Outro idioma")}</td>
                      </tr>`,
                    )
                    .join("") ||
                  (scoped
                    ? '<tr><td colspan="5">Nenhum conteúdo neste destino.</td></tr>'
                    : '<tr><td colspan="5"><div class="empty-surface" data-empty-state="empty"><h2>Nenhum conteúdo cadastrado</h2><p>Crie o primeiro rascunho para iniciar o fluxo editorial.</p></div></td></tr>')
                }
              </tbody>
            </table>
          </div>
        </section>

        ${
          scoped
            ? ""
            : `<section class="card section-card">
          <div class="section-title">
            <div>
              <h2>Criar conteúdo</h2>
              <small style="color:var(--muted)">Destino → tipo → idioma → conteúdo → mídia/preview → publicação.</small>
            </div>
            <span class="badge">${canCreate ? "Edição disponível" : canManage ? "Criação indisponível" : "Consulta"}</span>
          </div>
          ${
            canCreate
              ? `<form id="content-create-form" class="form-grid">
                  <label>Destino
                    <select id="content-create-destination" required>
                      ${destinationOptions}
                    </select>
                  </label>
                  <label>Tipo
                    <select id="content-create-kind" required>
                      <option value="destination">Destino</option>
                      <option value="category">Categoria</option>
                      <option value="place" selected>Local</option>
                      <option value="media">Mídia</option>
                      <option value="tour">Passeio</option>
                      <option value="event">Evento</option>
                      <option value="translation">Tradução</option>
                      <option value="seo">SEO</option>
                      <option value="offer_reference">Referência de oferta</option>
                    </select>
                  </label>
                  <label>Idioma
                    <select id="content-create-locale" required>
                      <option value="pt-BR" selected>Português</option>
                      <option value="en">Inglês</option>
                      <option value="es">Espanhol</option>
                      <option value="he">Hebraico</option>
                    </select>
                  </label>
                  <label>Título
                    <input id="content-create-title" maxlength="500" required />
                  </label>
                  <label>Resumo
                    <textarea id="content-create-summary" maxlength="20000"></textarea>
                  </label>
                  <label>Mídia principal (opcional)
                    <select id="content-create-media-reference">
                      <option value="">Sem mídia principal</option>
                      ${mediaReferenceOptions}
                    </select>
                    <small>Escolha um item do tipo Mídia já cadastrado na biblioteca editorial.</small>
                  </label>
                  <div id="content-create-preview" class="callout" aria-live="polite">
                    <strong>Prévia editorial</strong>
                    <p>Preencha título e resumo para visualizar este conteúdo.</p>
                  </div>
                  <section class="technical-details" data-advanced-disclosure data-expanded="false">
                    <button type="button" class="technical-details-toggle" data-advanced-toggle aria-expanded="false" aria-controls="content-create-advanced-body">Detalhes avançados</button>
                    <div id="content-create-advanced-body" class="technical-details-body" data-advanced-body aria-hidden="true">
                    <label>Identificador interno (opcional)
                      <input id="content-create-id" maxlength="160" autocomplete="off" placeholder="Gerado automaticamente" />
                    </label>
                    <label>Referência lógica entre idiomas (opcional)
                      <input id="content-create-source" list="content-logical-references" maxlength="240" autocomplete="off" placeholder="Gerada automaticamente; reutilize em outras traduções" />
                      <datalist id="content-logical-references">${logicalReferenceOptions}</datalist>
                      <small>Para outra tradução do mesmo conteúdo, reutilize a mesma referência lógica.</small>
                    </label>
                    </div>
                  </section>
                  <label>Motivo da criação
                    <textarea id="content-create-reason" minlength="8" maxlength="240" required placeholder="Ex.: Novo conteúdo solicitado pela equipe editorial"></textarea>
                  </label>
                  <p id="content-create-status" role="status" style="margin:0;color:var(--muted)"></p>
                  <div><button class="primary-button" type="submit">Criar rascunho</button></div>
                </form>`
              : canManage
                ? `<div class="empty-surface" data-empty-state="unavailable">
                    <h2>Destinos indisponíveis para criação</h2>
                    <p>${requestedPreset ? "O destino do conteúdo de origem não pôde ser confirmado neste contexto. Reabra a ficha de origem antes de criar outro conteúdo." : "A biblioteca global continua disponível. Confirme um destino governado e o acesso editorial antes de criar conteúdo."}</p>
                    <div><a class="secondary-button" href="#destinations">Revisar destinos</a></div>
                  </div>`
                : `<div class="callout">Seu acesso atual permite consultar conteúdo, mas não editar.</div>`
          }
          ${
            canDraftOsm
              ? `<details>
            <summary>Criar rascunho OpenStreetMap</summary>
            <p>Destino: ${escapeHtml(creationScope.destinationId)}. Use os dados exatos da seleção conferida. O local ficará em revisão, sem publicação.</p>
            <form id="osm-draft-form" class="form-grid" autocomplete="off">
              <label>ID do documento<input name="documentId" required maxlength="160"></label>
              <label>Idioma (ex.: pt-BR)<input name="locale" required maxlength="40"></label>
              <label>Referência (osm:node:ID)<input name="sourceReference" required maxlength="25"></label>
              <label>Versão OSM<input name="osmVersion" inputmode="numeric" required maxlength="16"></label>
              <label>Motivo da criação<textarea name="reason" minlength="8" maxlength="240" required></textarea></label>
              <label>Confirme sua senha<input name="confirmation" type="password" autocomplete="off" required></label>
              <p role="status"></p>
              <button class="primary-button" type="submit">Criar rascunho OSM</button>
            </form></details>`
              : ""
          }
        </section>`
        }
      </div>
      ${
        actorHasCapability("content.read")
          ? `<section id="osm-source-panel" class="card section-card" aria-labelledby="osm-source-title">
            <div class="section-title"><h2 id="osm-source-title">Locais informados pelo OpenStreetMap</h2></div>
            <p>Somente consulta. Dados da fonte não verificados. A triagem compara fichas em português, sem criar empresas, ofertas ou rascunhos.</p>
            <p data-osm-source></p>
            <p><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a> · ODbL 1.0</p>
            <p role="status" aria-live="polite">Carregando…</p>
            <div class="table-wrap" tabindex="0" hidden><table><caption>Locais OSM deste destino</caption><thead><tr><th scope="col">Local informado</th><th scope="col">Categoria</th><th scope="col">Posição informada</th><th scope="col">Ficha editorial (pt-BR)</th></tr></thead><tbody></tbody></table></div>
            <div class="section-title"><button type="button" class="secondary-button" data-osm-restart disabled>Atualizar consulta</button><button type="button" class="secondary-button" data-osm-next disabled>Próxima página</button></div>
          </section>`
          : ""
      }`;

    bindOsmSourcePanel(
      document.querySelector("#osm-source-panel"),
      creationScope,
      destinations,
      scoped?.current ?? isCurrentCreation,
      data.data,
      suffix,
    );
    if (scoped) return;
    if (canDraftOsm)
      bindOsmDraft(
        document.querySelector("#osm-draft-form"),
        creationScope,
        creator,
        isCurrentCreation,
      );
    if (preset) {
      const destinationSelect = document.querySelector(
        "#content-create-destination",
      );
      if (
        destinationSelect &&
        [...destinationSelect.options].some(
          (option) => option.value === preset.destinationId,
        )
      ) {
        destinationSelect.value = preset.destinationId;
      }
      const kindSelect = document.querySelector("#content-create-kind");
      if (
        kindSelect &&
        [...kindSelect.options].some((option) => option.value === preset.kind)
      ) {
        kindSelect.value = preset.kind;
      }
      const sourceInput = document.querySelector("#content-create-source");
      if (sourceInput && preset.sourceReference) {
        sourceInput.value = preset.sourceReference;
      }
    }

    const updateContentCreatePreview = () => {
      const preview = document.querySelector("#content-create-preview");
      if (!preview) return;
      const title =
        document.querySelector("#content-create-title")?.value?.trim() || "";
      const summary =
        document.querySelector("#content-create-summary")?.value?.trim() || "";
      const mediaReference =
        document
          .querySelector("#content-create-media-reference")
          ?.value?.trim() || "";
      preview.innerHTML = `
        <strong>${escapeHtml(title || "Prévia editorial")}</strong>
        <p>${escapeHtml(summary || "Preencha o resumo para visualizar a apresentação do conteúdo.")}</p>
        <small>${escapeHtml(
          mediaReference
            ? `Mídia associada: ${mediaReference}`
            : "Nenhuma mídia principal associada.",
        )}</small>
      `;
    };
    for (const selector of [
      "#content-create-title",
      "#content-create-summary",
    ]) {
      document
        .querySelector(selector)
        ?.addEventListener("input", updateContentCreatePreview);
    }
    document
      .querySelector("#content-create-media-reference")
      ?.addEventListener("change", updateContentCreatePreview);
    const contentKindInput = document.querySelector("#content-create-kind");
    const contentSourceInput = document.querySelector("#content-create-source");
    contentKindInput?.addEventListener("change", () => {
      if (contentKindInput.value !== "translation") return;
      const details = contentSourceInput?.closest("details");
      if (details) details.open = true;
      contentSourceInput?.focus();
    });
    updateContentCreatePreview();

    let creatingContent = false;
    let editRevision = 0;
    const creationForm = document.querySelector("#content-create-form");
    const creationFields = [
      "destination",
      "kind",
      "locale",
      "title",
      "summary",
      "media-reference",
      "id",
      "source",
      "reason",
    ];
    const readCreationFields = () =>
      Object.fromEntries(
        creationFields.map((field) => [
          field,
          document.querySelector(`#content-create-${field}`)?.value,
        ]),
      );
    const noteEdit = () => {
      editRevision += 1;
    };
    creationForm?.addEventListener("input", noteEdit);
    creationForm?.addEventListener("change", noteEdit);
    document
      .querySelector("#content-create-form")
      ?.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!canCreate || !isCurrentCreation() || creatingContent) return;
        creatingContent = true;
        const submit = event.currentTarget?.querySelector(
          'button[type="submit"]',
        );
        if (submit) submit.disabled = true;
        const status = document.querySelector("#content-create-status");
        if (status) status.textContent = "Verificando destino e acesso…";
        try {
          const fields = readCreationFields();
          const initialEditRevision = editRevision;
          if (
            !creationFields.every((field) => typeof fields[field] === "string")
          )
            throw new Error(
              "Formulário indisponível. Reabra a biblioteca antes de criar.",
            );
          const title = fields.title.trim();
          const summary = fields.summary.trim();
          const destinationId = fields.destination.trim();
          const initialDestination = creationDestinations.find(
            (destination) => destination.id === destinationId,
          );
          if (
            !initialDestination ||
            !sameContentCreateScope(creationScope, contentCreateScope()) ||
            !sameContentCreateActor(
              creator,
              contentCreateActor(state.adminSession),
            )
          )
            throw new Error(
              "Destino ou acesso mudou. Reabra a biblioteca antes de criar.",
            );
          const kind = fields.kind;
          const locale = fields.locale.trim();
          const mediaReference = fields["media-reference"].trim();
          const reason = fields.reason.trim();
          const idInput = document.querySelector("#content-create-id");
          const sourceInput = document.querySelector("#content-create-source");
          const idOverride = fields.id.trim();
          const sourceOverride = fields.source.trim();
          if (
            kind === "translation" &&
            (!sourceOverride || !logicalReferences.includes(sourceOverride))
          ) {
            const details = sourceInput?.closest("details");
            if (details) details.open = true;
            sourceInput?.focus();
            throw new Error(
              "Selecione uma referência lógica existente para criar uma tradução.",
            );
          }
          const [freshRegistry, freshSession] = await Promise.all([
            api("/destinations", { cache: "no-store" }),
            api("/session", { cache: "no-store" }),
          ]).catch((error) => {
            if (error?.name === "AbortError" || error?.status === 401)
              throw error;
            throw new Error(
              "Não foi possível reconfirmar o destino e o acesso. Reabra a biblioteca antes de criar.",
            );
          });
          if (!isCurrentCreation()) return;
          const currentFields = readCreationFields();
          if (
            document.querySelector("#content-create-form") !== creationForm ||
            editRevision !== initialEditRevision ||
            creationFields.some(
              (field) => currentFields[field] !== fields[field],
            )
          )
            throw new Error(
              "O formulário mudou durante a verificação. Revise os dados e envie novamente.",
            );
          const liveDestination = contentCreateRegistry(freshRegistry)?.find(
            (destination) => destination.id === destinationId,
          );
          if (
            !liveDestination ||
            liveDestination.status !== initialDestination.status ||
            document
              .querySelector("#content-create-destination")
              ?.value?.trim() !== destinationId ||
            !sameContentCreateScope(creationScope, contentCreateScope()) ||
            !sameContentCreateActor(
              creator,
              contentCreateActor(state.adminSession),
            ) ||
            !sameContentCreateActor(creator, contentCreateActor(freshSession))
          )
            throw new Error(
              "Destino ou acesso mudou. Reabra a biblioteca antes de criar.",
            );
          if (status) status.textContent = "Criando…";
          let token =
            idInput?.dataset?.generatedToken ||
            sourceInput?.dataset?.generatedToken ||
            "";
          if ((!idOverride || !sourceOverride) && !token) {
            token = createContentDraftToken();
          }
          const generatedId =
            idOverride ||
            generatedContentDraftId({
              kind,
              destinationId,
              title,
              token,
            });
          const generatedSourceReference =
            sourceOverride ||
            generatedContentSourceReference({
              kind,
              destinationId,
              token,
            });
          if (idInput && !idOverride) {
            idInput.value = generatedId;
            idInput.dataset.generatedToken = token;
          }
          if (sourceInput && !sourceOverride) {
            sourceInput.value = generatedSourceReference;
            sourceInput.dataset.generatedToken = token;
          }
          const body = {
            id: generatedId,
            destinationId,
            kind,
            locale,
            sourceReference: generatedSourceReference,
            fields: {
              title,
              ...(summary ? { summary } : {}),
              ...(mediaReference ? { mediaReference } : {}),
            },
            reason,
          };
          const result = await api("/content", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          if (!isCurrentCreation()) return;
          globalThis.location.hash = `#content:${encodeURIComponent(result.data.id)}`;
        } catch (error) {
          if (!isCurrentCreation()) return;
          if (status) status.textContent = error.body?.error || error.message;
        } finally {
          creatingContent = false;
          if (isCurrent() && submit) submit.disabled = false;
        }
      });
    return;
  }

  const reviewScope = contentCreateScope();
  const reviewHash = globalThis.location.hash;
  const currentReview = () =>
    isCurrent() && globalThis.location.hash === reviewHash;
  const [data, libraryPayload] = scoped
    ? [{ data: scoped.documentData }, null]
    : await Promise.all([
        api(`/content/${encodeURIComponent(contentId)}`),
        api("/content?limit=100").catch(() => null),
      ]);
  if (!isCurrent()) return;
  const documentData = data.data;
  const snapshot = osmSnapshot(documentData);
  let allowReview = false;
  if (
    snapshot &&
    canManage &&
    documentData.id === contentId &&
    osmDraftActor(state.adminSession) &&
    reviewScope?.destinationId === documentData.destinationId
  ) {
    const registry = await api("/destinations", { cache: "no-store" }).catch(
      () => null,
    );
    if (!currentReview()) return;
    allowReview =
      sameContentCreateScope(reviewScope, contentCreateScope()) &&
      osmReviewable(documentData, reviewScope, state.adminSession, registry);
  }
  const currentMediaReference = String(
    contentField(documentData, "mediaReference") ?? "",
  );
  const mediaDocuments = (libraryPayload?.data ?? []).filter(
    (document) => document.kind === "media",
  );
  const mediaDocumentIds = new Set(
    mediaDocuments.map((document) => document.id),
  );
  const reviseMediaOptions = [
    ...(currentMediaReference && !mediaDocumentIds.has(currentMediaReference)
      ? [
          `<option value="${escapeHtml(currentMediaReference)}" selected>${escapeHtml(
            currentMediaReference,
          )}</option>`,
        ]
      : []),
    ...mediaDocuments.map(
      (document) =>
        `<option value="${escapeHtml(document.id)}" ${
          document.id === currentMediaReference ? "selected" : ""
        }>${escapeHtml(contentField(document, "title") || document.id)}</option>`,
    ),
  ].join("");
  const destinationLabel =
    documentData.destinationId === "morro-de-sao-paulo"
      ? "Morro de São Paulo"
      : documentData.destinationId === "itacare"
        ? "Itacaré"
        : String(documentData.destinationId ?? "")
            .replaceAll("-", " ")
            .replaceAll("_", " ");
  const localeLabel =
    {
      "pt-BR": "Português",
      en: "Inglês",
      es: "Espanhol",
      he: "Hebraico",
    }[documentData.locale] ?? documentData.locale;
  const fieldRows = Object.entries(documentData.fields ?? {})
    .map(
      ([key, value]) =>
        `<div class="module-row"><span>${escapeHtml(key)}</span><strong>${escapeHtml(Array.isArray(value) ? value.join(", ") : value)}</strong></div>`,
    )
    .join("");

  content.innerHTML = `
    <div class="grid stats">
      <article class="card stat">
        <span class="stat-label">Status</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(documentData.status)}</strong>
        <small>v${escapeHtml(documentData.version)}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Tipo</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(documentData.kind)}</strong>
        <small>${escapeHtml(localeLabel)}</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Destino</span>
        <strong class="stat-value" style="font-size:16px">${escapeHtml(destinationLabel)}</strong>
        <small>Destino do conteúdo</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Atualizado</span>
        <strong class="stat-value" style="font-size:15px">${escapeHtml(documentData.updatedAt)}</strong>
        <small>Última atualização</small>
      </article>
    </div>

    <details class="technical-details">
      <summary>Detalhes técnicos do conteúdo</summary>
      <div class="module-list" style="margin-top:12px">
        <div class="module-row"><span>ID</span><strong>${escapeHtml(documentData.id)}</strong></div>
        <div class="module-row"><span>Destino interno</span><strong>${escapeHtml(documentData.destinationId)}</strong></div>
        <div class="module-row"><span>Referência de origem</span><strong>${escapeHtml(documentData.sourceReference ?? "—")}</strong></div>
      </div>
    </details>

    <div class="grid two-col">
      <section class="card section-card">
        <div class="section-title"><h2>Campos editoriais</h2><span class="badge">Conteúdo</span></div>
        <div class="module-list">${fieldRows || '<div class="empty">Sem campos.</div>'}</div>
      </section>

      <section class="card section-card">
        <div class="section-title"><h2>Publicação</h2><span class="badge">${canManage ? "governado" : "somente consulta"}</span></div>
        <div class="module-list">
          <div class="module-row"><span>Criado</span><strong>${escapeHtml(documentData.createdAt)}</strong></div>
          <div class="module-row"><span>Agendado</span><strong>${escapeHtml(documentData.scheduledFor ?? "—")}</strong></div>
          <div class="module-row"><span>Publicado</span><strong>${escapeHtml(documentData.publishedAt ?? "—")}</strong></div>
          <div class="module-row"><span>Arquivado</span><strong>${escapeHtml(documentData.archivedAt ?? "—")}</strong></div>
        </div>
      </section>
    </div>

    <section class="card section-card" style="margin-top:16px">
      <div class="section-title"><h2>Prévia editorial</h2><span class="badge">Prévia</span></div>
      <div class="callout">
        <strong>Prévia: ${escapeHtml(contentField(documentData, "title") || "Conteúdo sem título")}</strong>
        <p>${escapeHtml(contentField(documentData, "summary") || "Sem resumo editorial.")}</p>
        <small>${escapeHtml(
          contentField(documentData, "mediaReference")
            ? `Mídia associada: ${contentField(documentData, "mediaReference")}`
            : "Nenhuma mídia principal associada.",
        )}</small>
      </div>
      ${
        canManage && documentData.sourceReference
          ? `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">
              <button type="button" class="secondary-button" data-content-related="media">Adicionar mídia vinculada</button>
              <button type="button" class="secondary-button" data-content-related="language">Criar versão em outro idioma</button>
            </div>`
          : ""
      }
    </section>

    ${
      canManage
        ? `<div class="grid two-col" style="margin-top:16px">
            <section class="card section-card">
              <div class="section-title"><h2>Revisar rascunho/preview</h2></div>
              <form id="content-revise-form" class="form-grid">
                <label>Título
                  <input id="content-revise-title" maxlength="500" value="${escapeHtml(contentField(documentData, "title"))}" />
                </label>
                <label>Resumo
                  <textarea id="content-revise-summary" maxlength="20000">${escapeHtml(contentField(documentData, "summary"))}</textarea>
                </label>
                <label>Mídia principal
                  <select id="content-revise-media-reference">
                    <option value="" ${currentMediaReference ? "" : "selected"}>Sem mídia principal</option>
                    ${reviseMediaOptions}
                  </select>
                </label>
                <label>Motivo da alteração
                  <textarea id="content-revise-reason" minlength="8" maxlength="240" required></textarea>
                </label>
                <p id="content-revise-status" role="status" style="margin:0;color:var(--muted)"></p>
                <div><button class="secondary-button" type="submit">Salvar revisão</button></div>
              </form>
            </section>

            <section class="card section-card">
              <div class="section-title"><h2>Alterar estado</h2><span class="badge">Publicação</span></div>
              <form id="content-transition-form" class="form-grid">
                <label>Novo estado
                  <select id="content-transition-status" required>
                    <option value="preview">Preview</option>
                    <option value="draft">Rascunho</option>
                    ${
                      snapshot
                        ? ""
                        : `<option value="scheduled">Agendado</option>
                    <option value="published">Publicado</option>`
                    }
                    <option value="archived">Arquivado</option>
                  </select>
                </label>
                ${
                  snapshot
                    ? ""
                    : `<label>Publicar em (somente para agendamento)
                  <input id="content-scheduled-for" type="datetime-local" />
                </label>`
                }
                <label>Motivo da alteração
                  <textarea id="content-transition-reason" minlength="8" maxlength="240" required></textarea>
                </label>
                <label id="content-review-step" hidden>Senha para confirmar a revisão
                  <input type="password" autocomplete="current-password" disabled>
                </label>
                <p id="content-transition-message" role="status" style="margin:0;color:var(--muted)"></p>
                <div><button class="primary-button" type="submit">Aplicar transição</button></div>
              </form>
            </section>
          </div>`
        : `<div class="callout" style="margin-top:16px">Seu acesso atual permite consultar este conteúdo, mas não editar.</div>`
    }

    ${allowReview ? osmReviewMarkup(documentData) : ""}
    <div style="margin-top:16px"><a href="#content${suffix}">← Voltar para Conteúdo</a></div>`;

  if (scoped) return;
  if (allowReview)
    bindOsmReview(
      document.querySelector("#osm-review-form"),
      documentData,
      reviewScope,
      currentReview,
    );
  document
    .querySelector('[data-content-related="media"]')
    ?.addEventListener("click", () => {
      queueContentCreatePreset({
        destinationId: documentData.destinationId,
        kind: "media",
        sourceReference: documentData.sourceReference,
      });
    });
  document
    .querySelector('[data-content-related="language"]')
    ?.addEventListener("click", () => {
      queueContentCreatePreset({
        destinationId: documentData.destinationId,
        kind: documentData.kind,
        sourceReference: documentData.sourceReference,
      });
    });

  const revisionInputs = {
    title: document.querySelector("#content-revise-title"),
    summary: document.querySelector("#content-revise-summary"),
    mediaReference: document.querySelector("#content-revise-media-reference"),
  };
  const initialValues = Object.entries(revisionInputs).map(([key, input]) => ({
    key,
    input,
    value: input?.value,
  }));
  document
    .querySelector("#content-revise-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const status = document.querySelector("#content-revise-status");
      if (status) status.textContent = "Salvando…";
      try {
        const fields = Object.fromEntries(
          initialValues
            .filter(({ input, value }) => input && input.value !== value)
            .map(({ key, input }) => [key, input.value.trim()]),
        );
        if (!Object.keys(fields).length) {
          if (status) status.textContent = "Nenhuma alteração.";
          return;
        }
        await api(`/content/${encodeURIComponent(contentId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expected: contentRevisionInput(documentData),
            fields,
            reason: document
              .querySelector("#content-revise-reason")
              ?.value?.trim(),
          }),
        });
        if (!isCurrent()) return;
        await renderContent(contentId);
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        if (status) status.textContent = error.body?.error || error.message;
      }
    });

  document
    .querySelector("#content-transition-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const status = document.querySelector("#content-transition-message");
      if (status) status.textContent = "Aplicando…";
      const review = event.currentTarget.querySelector("#content-review-step");
      const password = review.querySelector("input");
      try {
        if (
          !review.hidden &&
          event.currentTarget.querySelector("#content-transition-status")
            .value === "published"
        ) {
          const check = auth.captureAuthGuard();
          const proof = destinationStepUp(password.value);
          password.value = "";
          await proof;
          check();
          if (!isCurrent()) return;
          review.hidden = true;
          password.disabled = true;
        }
        const target = document.querySelector(
          "#content-transition-status",
        )?.value;
        if (snapshot && !["draft", "preview", "archived"].includes(target)) {
          status.textContent = "Use a revisão humana para publicar este local.";
          return;
        }
        const localSchedule = document.querySelector(
          "#content-scheduled-for",
        )?.value;
        const scheduledFor =
          target === "scheduled" && localSchedule
            ? new Date(localSchedule).toISOString()
            : undefined;
        await api(`/content/${encodeURIComponent(contentId)}/transition`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: target,
            expectedRevision: documentData.version,
            expectedStatus: documentData.status,
            expectedUpdatedAt: documentData.updatedAt,
            ...(scheduledFor ? { scheduledFor } : {}),
            reason: document
              .querySelector("#content-transition-reason")
              ?.value?.trim(),
          }),
        });
        if (!isCurrent()) return;
        await renderContent(contentId);
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        if (
          error.status === 403 &&
          error.body?.error === "CONTENT_REVIEW_REQUIRED"
        ) {
          review.hidden = false;
          password.disabled = false;
          password.focus();
          status.textContent =
            "Confirme sua senha e aplique a transição novamente.";
          return;
        }
        if (status) status.textContent = error.body?.error || error.message;
      }
    });
}

function osmSnapshot(doc) {
  return (
    doc?.kind === "place" &&
    doc.fields?.osmGeoSourceProvenance ===
      "source-reported-snapshot-review-only"
  );
}

function osmReviewable(doc, scope, session, registry) {
  return (
    osmSnapshot(doc) &&
    ["draft", "preview"].includes(doc.status) &&
    /^osm:node:[1-9][0-9]{0,15}$/u.test(doc.sourceReference) &&
    !!contentField(doc, "title").trim() &&
    Number.isSafeInteger(doc.fields.osmVersion) &&
    doc.fields.osmVersion > 0 &&
    Number.isFinite(doc.fields.osmLatitude) &&
    Math.abs(doc.fields.osmLatitude) <= 90 &&
    Number.isFinite(doc.fields.osmLongitude) &&
    Math.abs(doc.fields.osmLongitude) <= 180 &&
    Number.isSafeInteger(doc.version) &&
    doc.version > 0 &&
    typeof doc.updatedAt === "string" &&
    Number.isFinite(Date.parse(doc.updatedAt)) &&
    !!osmDraftActor(session) &&
    scope?.destinationId === doc.destinationId &&
    contentCreateRegistry(registry)?.some((item) =>
      osmDraftDestination(item, scope),
    )
  );
}

function osmReviewMarkup(doc) {
  const f = doc.fields;
  return `<section class="card section-card">
    <h2>Revisão humana do local OSM</h2>
    <p>Dados da captura, ainda sujeitos a verificação. A publicação exige evidência privada válida das últimas 24 horas, conferida pelo servidor.</p>
    <p><strong>${escapeHtml(f.title)}</strong> · Categoria: ${escapeHtml(contentField(doc, "category") || "não informada no documento")}</p>
    <p>Destino: ${escapeHtml(doc.destinationId)} · ${escapeHtml(doc.locale)} · ${escapeHtml(doc.id)}</p>
    <p>Latitude: ${escapeHtml(f.osmLatitude)} · Longitude: ${escapeHtml(f.osmLongitude)}</p>
    <p>${escapeHtml(doc.sourceReference)} · Versão OSM ${escapeHtml(f.osmVersion)}</p>
    <p>Revisão ${escapeHtml(doc.version)} · ${escapeHtml(doc.status)} · ${escapeHtml(doc.updatedAt)}</p>
    <form id="osm-review-form" class="form-grid" autocomplete="off">
      <label>Motivo da publicação<textarea name="reason" minlength="8" maxlength="240" required></textarea></label>
      <label><input name="intent" type="checkbox" required> Revisei esta versão e quero publicar este local neste destino.</label>
      <label>Confirme sua senha<input name="confirmation" type="password" autocomplete="off" required></label>
      <div><button type="submit" class="primary-button">Publicar local revisado</button>
      <button type="reset" class="secondary-button">Cancelar</button></div>
      <p role="status"></p>
    </form></section>`;
}

function bindOsmReview(form, doc, scope, current) {
  const actor = osmDraftActor(state.adminSession);
  const role = state.adminSession.actor.canonicalRole;
  const sameOperator = (session) =>
    sameContentCreateActor(actor, osmDraftActor(session)) &&
    session.actor.canonicalRole === role;
  const path = "/content/" + encodeURIComponent(doc.id);
  const password = form.elements.namedItem("confirmation");
  const intent = form.elements.namedItem("intent");
  const reasonText = () =>
    form.elements
      .namedItem("reason")
      .value.replace(/[\u0000-\u001f\u007f]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
  const status = form.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  const cancel = form.querySelector('[type="reset"]');
  let revision = 0;
  let busy = false;
  let sent = false;
  form.addEventListener("input", () => revision++);
  form.addEventListener("reset", () => {
    revision++;
    if (!sent) status.textContent = "Publicação cancelada.";
  });
  const present = () =>
    current() &&
    document.querySelector("#osm-review-form") === form &&
    sameContentCreateScope(scope, contentCreateScope()) &&
    sameOperator(state.adminSession);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const initial = revision;
    const reason = reasonText();
    const valid = () =>
      present() &&
      initial === revision &&
      intent.checked &&
      reasonText() === reason;
    if (
      !valid() ||
      !password.value ||
      reason.length < 8 ||
      reason.length > 240
    ) {
      password.value = "";
      status.textContent =
        "Confira o destino, o motivo e a confirmação pessoal.";
      return;
    }
    busy = submit.disabled = true;
    try {
      const check = auth.captureAuthGuard();
      status.textContent = "Reconfirmando versão e acesso…";
      const proof = destinationStepUp(password.value);
      password.value = "";
      await proof;
      check();
      if (!valid()) throw new Error();
      const [fresh, session, registry] = await Promise.all(
        [path, "/session", "/destinations"].map((url) =>
          api(url, { cache: "no-store" }),
        ),
      );
      check();
      if (
        !valid() ||
        !sameOperator(session) ||
        !osmReviewable(fresh.data, scope, session, registry) ||
        JSON.stringify(fresh.data) !== JSON.stringify(doc)
      )
        throw new Error();
      sent = cancel.disabled = true;
      status.textContent = "Aguardando a confirmação do servidor…";
      const { data } = await api(path + "/transition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "published",
          expectedRevision: doc.version,
          expectedStatus: doc.status,
          expectedUpdatedAt: doc.updatedAt,
          reviewMode: "human-verified-osm-snapshot-v1",
          reason,
        }),
      });
      check();
      if (!present()) return;
      if (
        data?.id !== doc.id ||
        data.destinationId !== doc.destinationId ||
        data.status !== "published" ||
        data.version !== doc.version ||
        data.sourceReference !== doc.sourceReference ||
        data.locale !== doc.locale ||
        !osmSnapshot(data) ||
        !data.publishedAt
      )
        throw new Error();
      status.textContent =
        "Status editorial publicado. A visibilidade no mapa ainda precisa de confirmação.";
      await renderContent(doc.id);
    } catch (error) {
      if (!present()) return;
      if (!sent) {
        if (initial === revision)
          status.textContent =
            "Acesso ou versão não confirmados. Reabra a ficha e confira os dados.";
        else status.textContent = "Operação interrompida antes da publicação.";
        return;
      }
      const message =
        error?.body?.error === "CONTENT_PUBLICATION_AUDIT_PENDING"
          ? "Auditoria pendente. O local pode já estar publicado."
          : error?.status === 409
            ? "Conflito de revisão."
            : "Publicação não confirmada. Confira a evidência privada e sua validade.";
      status.textContent =
        message + " Não reenvie. Consulte a ficha e a auditoria.";
      const latest = await api(path, { cache: "no-store" }).catch(() => null);
      if (!present()) return;
      if (
        latest?.data?.id === doc.id &&
        latest.data.destinationId === doc.destinationId
      )
        status.textContent += " Estado atual: " + latest.data.status + ". ";
      const link = document.createElement("a");
      link.href = "#audit";
      link.textContent = "Consultar auditoria";
      status.append(link);
    } finally {
      password.value = "";
      intent.checked = false;
      if (!sent) busy = submit.disabled = false;
    }
  });
}

function renderContractGap(view) {
  content.innerHTML = `
    <section class="card empty">
      <strong>Contrato administrativo ainda não registrado</strong>
      <span>
        O Control Center não consulta tabelas deste domínio diretamente.
        A integração de <b>${escapeHtml(view)}</b> será feita pelo adapter oficial do domínio.
      </span>
    </section>`;
}

async function renderAudit() {
  const isCurrent = captureRenderGuard();
  const data = await api("/audit?limit=100");
  if (!isCurrent()) return;
  content.innerHTML = `
    <div class="callout">
      <strong>Auditoria append-only:</strong>
      persistência atual: ${escapeHtml(data.durability)}. O actor real permanece registrado,
      inclusive quando existe effectiveUser em modo suporte.
    </div>
    <div class="table-wrap" tabindex="0">
      <table>
        <thead><tr><th>Quando</th><th>Actor</th><th>Ação</th><th>Entidade</th><th>Resultado</th></tr></thead>
        <tbody>
          ${
            data.entries
              .map(
                (entry) =>
                  `<tr>
                    <td>${escapeHtml(entry.timestamp)}</td>
                    <td>${escapeHtml(entry.actorUserId)}<br><small>${escapeHtml(entry.actorRole)}</small></td>
                    <td>${escapeHtml(entry.action)}</td>
                    <td>${escapeHtml(entry.entityType ?? "—")} ${escapeHtml(entry.entityId ?? "")}</td>
                    <td>${statusBadge(entry.result)}</td>
                  </tr>`,
              )
              .join("") ||
            '<tr><td colspan="5" class="empty">Nenhuma ação administrativa registrada neste runtime.</td></tr>'
          }
        </tbody>
      </table>
    </div>`;
}

async function renderSystem() {
  const isCurrent = captureRenderGuard();
  const data = await api("/system");
  if (!isCurrent()) return;
  const checks = data.health?.checks ?? [];
  content.innerHTML = `
    <div class="grid stats">
      <article class="card stat">
        <span class="stat-label">Release SHA</span>
        <strong class="stat-value" style="font-size:16px">${escapeHtml(data.release?.sha)}</strong>
        <small>Identidade do runtime</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Versão</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(data.release?.version)}</strong>
        <small>Release version</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Deployment</span>
        <strong class="stat-value" style="font-size:20px">${escapeHtml(data.release?.deploymentId)}</strong>
        <small>Deployment ID</small>
      </article>
      <article class="card stat">
        <span class="stat-label">Secrets</span>
        <strong class="stat-value" style="font-size:20px">REDACTED</strong>
        <small>Nunca expostos pela API</small>
      </article>
    </div>
    <section class="card section-card" style="margin-top:16px">
      <div class="section-title">
        <h2>Readiness checks</h2>
        <button id="system-refresh" class="secondary-button" type="button">Atualizar status</button>
      </div>
      <div class="health-list">
        ${checks
          .map(
            (check) =>
              `<div class="health-row">
                <span><i class="status-dot status-${escapeHtml(check.status)}"></i>${escapeHtml(check.name)}</span>
                <small>${escapeHtml(check.detail)}</small>
              </div>`,
          )
          .join("")}
      </div>
    </section>`;

  document
    .querySelector("#system-refresh")
    ?.addEventListener("click", () => void render("system"));
}

function renderSettings() {
  const preferences = readControlCenterPreferences();
  const viewOptions = Object.entries(pageCopy)
    .filter(([id]) => id !== "settings")
    .map(
      ([id, [label]]) =>
        `<option value="${escapeHtml(id)}" ${preferences.defaultView === id ? "selected" : ""}>${escapeHtml(label)}</option>`,
    )
    .join("");

  content.innerHTML = `
    <div class="callout">
      <strong>Escopo seguro:</strong>
      estas preferências são locais a este navegador. Secrets, chaves, variáveis
      de ambiente, permissões e configuração de produção nunca são editados aqui.
    </div>
    <div class="grid two-col">
      <section class="card section-card">
        <div class="section-title">
          <h2>Experiência do Control Center</h2>
          <span class="badge pass">preferência local</span>
        </div>
        <form id="control-center-settings-form" class="form-grid">
          <label>Página inicial
            <select name="defaultView">${viewOptions}</select>
          </label>
          <label>Densidade
            <select name="density">
              <option value="comfortable" ${preferences.density === "comfortable" ? "selected" : ""}>Confortável</option>
              <option value="compact" ${preferences.density === "compact" ? "selected" : ""}>Compacta</option>
            </select>
          </label>
          <label>Movimento
            <select name="motion">
              <option value="system" ${preferences.motion === "system" ? "selected" : ""}>Seguir sistema</option>
              <option value="reduced" ${preferences.motion === "reduced" ? "selected" : ""}>Reduzido</option>
            </select>
          </label>
          <button class="primary-button" type="submit">Salvar preferências</button>
          <p id="settings-result" role="status" aria-live="polite"></p>
        </form>
      </section>
      <section class="card section-card">
        <div class="section-title"><h2>Fronteiras administrativas</h2></div>
        <div class="module-list">
          <div class="module-row"><span>Secrets</span><strong>somente server-side</strong></div>
          <div class="module-row"><span>Roles e bloqueios</span><a href="#users">Identidade</a></div>
          <div class="module-row"><span>Destinos</span><a href="#destinations">Destinos</a></div>
          <div class="module-row"><span>Conteúdo</span><a href="#content">Conteúdo</a></div>
          <div class="module-row"><span>Saúde do sistema</span><a href="#system">somente consulta</a></div>
        </div>
      </section>
    </div>`;

  document
    .querySelector("#control-center-settings-form")
    ?.addEventListener("submit", (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = new FormData(form);
      saveControlCenterPreferences({
        defaultView: String(values.get("defaultView") || "overview"),
        density: String(values.get("density") || "comfortable"),
        motion: String(values.get("motion") || "system"),
      });
      const result = form.querySelector("#settings-result");
      if (result) {
        result.textContent =
          "Preferências salvas neste navegador. Nenhuma configuração sensível foi alterada.";
      }
    });
}

async function renderSupport() {
  const isCurrent = captureRenderGuard();
  const data = await api("/users");
  if (!isCurrent()) return;
  const platformRoles = new Set([
    "PLATFORM_OWNER",
    "PLATFORM_ADMIN",
    "SUPPORT",
    "AUDITOR",
  ]);
  const eligible = data.users.filter(
    (user) => !platformRoles.has(user.canonicalRole),
  );

  content.innerHTML = `
    <section class="card section-card">
      <div class="section-title">
        <h2>Iniciar modo suporte</h2>
        <span class="badge">actor preservado</span>
      </div>
      <p style="color:var(--muted)">
        A sessão não substitui credenciais. O administrador real continua identificado,
        com effectiveUser separado e motivo obrigatório.
      </p>
      <form id="support-form" class="form-grid">
        <label>
          Usuário efetivo
          <select id="support-user" required>
            ${eligible
              .map(
                (user) =>
                  `<option value="${escapeHtml(user.id)}">${escapeHtml(user.email)} — ${escapeHtml(user.canonicalRole)}</option>`,
              )
              .join("")}
          </select>
        </label>
        <label>
          Motivo obrigatório
          <textarea id="support-reason" required minlength="8" maxlength="240" placeholder="Ex.: Reproduzir falha reportada no painel da empresa"></textarea>
        </label>
        <div><button class="primary-button" type="submit">Entrar em modo suporte</button></div>
      </form>
    </section>`;

  document
    .querySelector("#support-form")
    ?.addEventListener("submit", async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      try {
        const result = await api("/support/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            effectiveUserId: document.querySelector("#support-user").value,
            reason: document.querySelector("#support-reason").value,
          }),
        });
        if (!isCurrent()) return;
        state.adminSession.support = result.support;
        applySupportBanner();
      } catch (error) {
        if (!isCurrent()) return;
        globalThis.alert(error.body?.error || error.message);
      }
    });
}

async function render(view, detail) {
  cancelOsmSourceRequest();
  renderGeneration += 1;
  const isCurrent = captureRenderGuard();
  state.view = view;
  renderNav();
  setHeading(view);
  delete content.dataset.renderedView;
  content.setAttribute("aria-busy", "true");
  content.innerHTML = '<section class="card empty">Carregando…</section>';

  try {
    if (view === "overview") await renderOverview();
    else if (view === "users") await renderUsers(detail);
    else if (view === "businesses") await renderBusinesses(detail);
    else if (view === "affiliates") await renderAffiliates(detail);
    else if (view === "destinations") await renderDestinations(detail);
    else if (view === "crm") await renderCrm(detail);
    else if (view === "products") await renderProducts(detail);
    else if (view === "reservations") await renderReservations(detail);
    else if (view === "ticketing") await renderTicketing();
    else if (view === "orders") await renderOrders(detail);
    else if (view === "financial") await renderFinancial(detail);
    else if (view === "content") await renderContent(detail);
    else if (view === "audit") await renderAudit();
    else if (view === "system") await renderSystem();
    else if (view === "settings") renderSettings();
    else if (view === "support") await renderSupport();
    else renderContractGap(view);
  } catch (error) {
    if (!isCurrent() || error?.name === "AbortError") return;
    content.innerHTML = `
      <section class="card empty">
        <strong>Não foi possível carregar este módulo</strong>
        <span>${escapeHtml(error.body?.error || error.message)}</span>
      </section>`;
  } finally {
    if (isCurrent()) {
      installAdvancedDisclosures(content);
      content.dataset.renderedView = view;
      content.setAttribute("aria-busy", "false");
    }
  }
}

function applySupportBanner() {
  const support = state.adminSession?.support;
  supportBanner.hidden = !support;
  if (!support) return;

  supportContext.textContent =
    `Visualizando como: ${support.effectiveUser.email} · ` +
    `Empresa: ${support.effectiveUser.businessIds?.[0] ?? "sem tenant"} · ` +
    `Motivo: ${support.reason}`;
}

function openHash(hash = globalThis.location.hash) {
  invalidateSearch();
  const defaultView = readControlCenterPreferences().defaultView;
  const { view, detail } = parseControlCenterHash(hash, defaultView);
  void render(pageCopy[view] ? view : "overview", detail);
}

let searchTimer;
let searchGeneration = 0;

function invalidateSearch() {
  searchGeneration += 1;
  clearTimeout(searchTimer);
  searchResults.hidden = true;
}

searchInput.addEventListener("input", () => {
  invalidateSearch();
  const generation = searchGeneration;
  const query = searchInput.value.trim();
  if (query.length < 2) {
    searchResults.hidden = true;
    return;
  }

  searchTimer = setTimeout(async () => {
    try {
      const data = await api(`/search?q=${encodeURIComponent(query)}`);
      if (generation !== searchGeneration) return;
      searchResults.innerHTML =
        data.results
          .map(
            (result) =>
              `<a class="search-result" href="#${escapeHtml(String(result.href || "overview").replace(/^#/, ""))}">
                <span>
                  <strong>${escapeHtml(result.title)}</strong><br>
                  <small>${escapeHtml(result.type)} · ${escapeHtml(result.context ?? result.domain ?? "")}</small>
                </span>
                <span aria-hidden="true">↗</span>
              </a>`,
          )
          .join("") || '<div class="empty">Nenhum resultado encontrado.</div>';
      searchResults.hidden = false;
    } catch {
      if (generation !== searchGeneration) return;
      searchResults.hidden = true;
    }
  }, 180);
});

searchResults.addEventListener("click", (event) => {
  const item = event.target.closest("a.search-result[href]");
  if (
    !item ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  globalThis.location.hash = item.getAttribute("href");
  invalidateSearch();
  searchInput.value = "";
  searchInput.focus();
});

searchInput.addEventListener("keydown", (event) => {
  if (searchResults.hidden || !["ArrowDown", "ArrowUp"].includes(event.key))
    return;
  const links = [...searchResults.querySelectorAll("a.search-result[href]")];
  if (!links.length) return;
  event.preventDefault();
  links[event.key === "ArrowDown" ? 0 : links.length - 1].focus();
});

searchResults.addEventListener("keydown", (event) => {
  const links = [...searchResults.querySelectorAll("a.search-result[href]")];
  const index = links.indexOf(event.target.closest("a.search-result[href]"));
  if (index < 0) return;
  let next;
  if (event.key === "ArrowDown") next = (index + 1) % links.length;
  else if (event.key === "ArrowUp")
    next = (index - 1 + links.length) % links.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = links.length - 1;
  else return;
  event.preventDefault();
  links[next].focus();
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    searchInput.focus();
  }
  if (event.key === "Escape") {
    if (searchResults.contains(document.activeElement)) searchInput.focus();
    invalidateSearch();
  }
});

nav.addEventListener("click", (event) => {
  const button = event.target.closest("[data-view]");
  if (!button) return;
  const targetHash = `#${button.dataset.view}`;
  if (globalThis.location.hash === targetHash) openHash(targetHash);
  else globalThis.location.hash = targetHash;
  app.classList.remove("menu-open");
});

menuButton?.addEventListener("click", () => app.classList.toggle("menu-open"));

document
  .querySelector("#logout-button")
  .addEventListener("click", () => auth.logout());

document.querySelector("#support-end").addEventListener("click", async () => {
  await api("/support/session", { method: "DELETE" });
  state.adminSession.support = null;
  applySupportBanner();
});

globalThis.addEventListener("hashchange", () => openHash());

async function bootApp() {
  try {
    applyControlCenterPreferences();
    state.session = await auth.getSession();
    state.adminSession = await api("/session");
    state.dashboard = await api("/dashboard");

    actorCard.innerHTML =
      `<strong>${escapeHtml(state.adminSession.actor.email)}</strong>` +
      `<span>${escapeHtml(state.adminSession.actor.canonicalRole)}</span>`;

    const releaseSha =
      state.dashboard.health?.release?.sha ??
      state.dashboard.health?.releaseSha ??
      "—";
    releaseChip.textContent = `SHA ${String(releaseSha).slice(0, 8)}`;

    const ready = state.dashboard.health?.readiness === "ready";
    healthChip.textContent = ready ? "Operacional" : "Atenção";
    healthChip.className = `chip ${ready ? "chip-success" : "chip-warning"}`;

    applySupportBanner();
    app.hidden = false;
    boot.hidden = true;
    openHash();
  } catch (error) {
    if (error?.status === 401 || error?.message === "AUTH_REQUIRED") {
      globalThis.location.replace(
        `/dashboard/login.html?return=${encodeURIComponent("/apps/control-center/public/index.html")}`,
      );
      return;
    }
    boot.innerHTML =
      `<strong>Acesso ao Control Center indisponível</strong>` +
      `<span>${escapeHtml(error.body?.error || error.message)}</span>`;
  }
}

void bootApp();
