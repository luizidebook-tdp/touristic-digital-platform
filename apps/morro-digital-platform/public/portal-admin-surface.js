import {
  parseAdministrativePortal,
  createAdministrativePortalReader,
  createServerPortalDecision,
} from "./portal-admin-entry.js";
export function mountAdministrativePortal({
  kind,
  search,
  document,
  authClient,
  authorizeDestination,
  serverDecision = false,
}) {
  let context,
    invalid = false;
  try {
    context = parseAdministrativePortal(kind, search);
  } catch {
    invalid = true;
  }
  if (!invalid && !context) return false;
  const root = document.createElement("main");
  root.className = kind === "affiliate" ? "portal-shell" : "entry-card";
  const heading = document.createElement("h1");
  heading.textContent =
    kind === "affiliate"
      ? "Afiliados — administração"
      : "Morro Pro — administração";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Verificando acesso administrativo…";
  const data = document.createElement("section");
  data.setAttribute("aria-label", "Contexto administrativo");
  const back = document.createElement("a");
  back.href = "/apps/control-center/public/index.html";
  back.textContent = "Voltar ao Control Center";
  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.textContent = "Atualizar consulta";
  refresh.disabled = true;
  root.append(heading, status, data, back, refresh);
  document.body.replaceChildren(root);
  if (invalid) {
    status.textContent = "Contexto administrativo inválido.";
    return true;
  }
  const reader = createAdministrativePortalReader({
    authClient,
    authorizeDestination:
      authorizeDestination ??
      (serverDecision ? createServerPortalDecision(authClient) : undefined),
    requireServerGrant: serverDecision,
  });
  const win = document.defaultView;
  let disposed = false,
    pending = false,
    interval = null,
    generation = 0;
  function clear() {
    data.replaceChildren();
    back.href = "/apps/control-center/public/index.html";
  }
  function stop() {
    generation++;
    reader.cancel();
    pending = false;
    refresh.disabled = true;
    clear();
  }
  function revoke() {
    if (disposed) return;
    disposed = true;
    stop();
    if (interval !== null) win?.clearInterval?.(interval);
    win?.removeEventListener?.("focus", onFocus);
    document.removeEventListener?.("visibilitychange", onVisibility);
    status.textContent = "Acesso administrativo encerrado.";
  }
  function row(parent, label, value) {
    const p = document.createElement("p");
    p.textContent = label + ": " + value;
    parent.append(p);
  }
  function render(result) {
    clear();
    row(data, "Operador", result.operatorId);
    row(
      data,
      kind === "affiliate" ? "Participante" : "Empresa",
      result.context.id,
    );
    row(data, "Destino", result.context.destinationId);
    if (kind === "business") {
      row(data, "Local", result.context.placeId);
      row(data, "Nome", result.summary.name);
      for (const module of result.modules) {
        const section = document.createElement("section");
        section.setAttribute("aria-label", module.title);
        const h = document.createElement("h2");
        h.textContent = module.title;
        section.append(h);
        for (const item of module.rows) row(section, item.label, item.value);
        if (!module.rows.length) {
          const empty = document.createElement("p");
          empty.textContent = "Dados não disponíveis nesta consulta.";
          section.append(empty);
        }
        data.append(section);
      }
      const operations = document.createElement("section");
      operations.setAttribute("aria-label", "Estoque e reservas");
      const title = document.createElement("h2");
      title.textContent = "Estoque e reservas";
      operations.append(title);
      if (!result.operations)
        row(operations, "Consulta", "Indispon\u00edvel neste contexto.");
      else {
        const stock = result.operations.inventory;
        row(
          operations,
          "Estoque",
          stock.rows.length
            ? String(stock.rows.length) + " registros exibidos"
            : "Nenhum estoque retornado.",
        );
        for (const item of stock.rows) {
          const article = document.createElement("article");
          row(article, "Oferta", item.label);
          row(article, "Capacidade", item.capacity);
          row(article, "Comprometido", item.committedQuantity);
          row(article, "Dispon\u00edvel", item.availableQuantity);
          row(article, "Reservas", item.reservationCount);
          row(
            article,
            "Situa\u00e7\u00e3o",
            item.enabled ? "Ativo" : "Inativo",
          );
          operations.append(article);
        }
        if (stock.hasMore)
          row(operations, "Limite", "Existem outros registros.");
        const bookings = result.operations.reservations;
        if (bookings === null)
          row(
            operations,
            "Reservas",
            "Consulta indispon\u00edvel ou n\u00e3o autorizada.",
          );
        else {
          row(
            operations,
            "Reservas",
            bookings.rows.length
              ? String(bookings.rows.length) + " registros exibidos"
              : "Nenhuma reserva retornada.",
          );
          for (const item of bookings.rows) {
            const article = document.createElement("article");
            row(article, "Reserva", item.id);
            row(article, "Oferta", item.inventoryLabel);
            row(article, "Quantidade", item.quantity);
            row(
              article,
              "Situa\u00e7\u00e3o",
              {
                held: "Retida",
                confirmed: "Confirmada",
                expired: "Expirada",
                cancelled: "Cancelada",
              }[item.status],
            );
            operations.append(article);
          }
          if (bookings.hasMore)
            row(operations, "Limite", "Existem outras reservas.");
        }
        row(
          operations,
          "Observa\u00e7\u00e3o",
          "Consulta por empresa e destino; n\u00e3o garante disponibilidade no momento da venda.",
        );
      }
      data.append(operations);
    } else {
      row(data, "Situação", result.summary.status ?? "Indisponível");
      for (const m of result.summary.memberships) {
        const section = document.createElement("section");
        section.setAttribute("aria-label", "Programa e vínculo");
        row(section, "Programa", m.programId);
        row(section, "Situação do programa", m.programStatus);
        row(section, "Vínculo", m.status);
        row(section, "Cadastro financeiro", m.financialOnboardingStatus);
        data.append(section);
      }
      const commercial = result.summary.commercial;
      const section = document.createElement("section");
      section.setAttribute("aria-label", "Conversões e comissões");
      const h = document.createElement("h2");
      h.textContent = "Conversões e comissões";
      section.append(h);
      if (!commercial) row(section, "Consulta", "Indisponível neste contrato.");
      else {
        row(
          section,
          "Registros exibidos",
          String(commercial.conversions.length) +
            (commercial.hasMore
              ? " — últimos 50; existem outros registros."
              : ""),
        );
        if (!commercial.conversions.length)
          row(
            section,
            "Conversões",
            "Nenhum registro retornado neste destino.",
          );
        for (const item of commercial.conversions) {
          const article = document.createElement("article");
          row(article, "Conversão", item.conversionId);
          row(article, "Programa", item.programId);
          row(article, "Pagamento confirmado em", item.paymentConfirmedAt);
          const money = (value) =>
            item.currency === "BRL"
              ? "R$ " +
                (BigInt(value) / 100n).toString() +
                "," +
                (BigInt(value) % 100n).toString().padStart(2, "0")
              : item.currency + " " + value + " (unidades mínimas)";
          row(article, "Receita elegível", money(item.eligibleRevenueMinor));
          row(article, "Comissão registrada", money(item.commissionMinor));
          row(article, "Situação da comissão", item.entitlementStatus);
          row(article, "Materialização financeira", item.materializationState);
          section.append(article);
        }
      }
      row(
        section,
        "Limite",
        "Esta lista não representa saldo, total de comissões ou repasse pago.",
      );
      data.append(section);
    }
    const notice = document.createElement("p");
    notice.textContent =
      kind === "business"
        ? "Edição, vendas e operações financeiras não estão disponíveis neste acesso contextual."
        : "Links de indicação e repasses não estão disponíveis nesta consulta contextual. Repasses são de responsabilidade do Financeiro.";
    data.append(notice);
    back.href = result.returnHref;
    status.textContent = "Consulta administrativa — somente leitura.";
  }
  async function load() {
    if (disposed || pending || document.visibilityState === "hidden") return;
    pending = true;
    const token = ++generation;
    clear();
    refresh.disabled = true;
    status.textContent = "Verificando acesso administrativo…";
    try {
      const result = await reader.read(context);
      if (disposed || token !== generation) return;
      render(result);
    } catch (error) {
      if (disposed || token !== generation) return;
      clear();
      const messages = {
        AUTH_REQUIRED: "Sessão expirada. Retorne ao Control Center.",
        PORTAL_ACCESS_DENIED: "Acesso administrativo não autorizado.",
        PORTAL_ENTITY_NOT_FOUND: "Cadastro não encontrado no contexto.",
        PORTAL_CONTEXT_CONFLICT: "Identidade contextual divergente.",
        PORTAL_UNAVAILABLE: "Serviço indisponível.",
      };
      status.textContent =
        messages[error?.message] ??
        "Não foi possível verificar o contexto administrativo.";
    } finally {
      if (!disposed && token === generation) {
        pending = false;
        refresh.disabled = false;
      }
    }
  }
  function onFocus() {
    void load();
  }
  function onVisibility() {
    if (document.visibilityState === "hidden") {
      stop();
      status.textContent =
        "Consulta pausada. O acesso será revalidado ao retornar.";
    } else void load();
  }
  refresh.addEventListener?.("click", onFocus);
  win?.addEventListener("focus", onFocus);
  win?.addEventListener("pagehide", revoke, { once: true });
  win?.addEventListener("pageshow", (e) => {
    if (e.persisted) revoke();
  });
  document.addEventListener?.("visibilitychange", onVisibility);
  if (typeof win?.setInterval === "function")
    interval = win.setInterval(onFocus, 30000);
  void load();
  return true;
}
