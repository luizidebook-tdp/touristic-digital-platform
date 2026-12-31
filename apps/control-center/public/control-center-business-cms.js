export const businessCmsContract = Object.freeze({
  list: "/businesses/cms",
  detail: (businessId) => `/businesses/${encodeURIComponent(businessId)}/cms`,
  create: "/businesses/cms",
  updateProfile: (businessId) =>
    `/businesses/${encodeURIComponent(businessId)}/cms/profile`,
  updateLocation: (businessId) =>
    `/businesses/${encodeURIComponent(businessId)}/cms/location`,
  publish: (businessId) =>
    `/businesses/${encodeURIComponent(businessId)}/cms/publication`,
  media: (businessId) =>
    `/businesses/${encodeURIComponent(businessId)}/cms/media`,
  mediaEntry: (businessId, mediaId) =>
    `/businesses/${encodeURIComponent(businessId)}/cms/media/${encodeURIComponent(mediaId)}`,
  mediaOrder: (businessId) =>
    `/businesses/${encodeURIComponent(businessId)}/cms/media/order`,
  catalogDraft: (businessId, kind) =>
    `/businesses/${encodeURIComponent(businessId)}/cms/catalog/${encodeURIComponent(kind)}`,
  catalogEntry: (businessId, kind, entryId) =>
    `/businesses/${encodeURIComponent(businessId)}/cms/catalog/${encodeURIComponent(kind)}/${encodeURIComponent(entryId)}`,
});

let businessCmsRuntimeUnavailable = false;
let returnToBusiness;

function businessListSuffix(query) {
  const filters = new URLSearchParams();
  for (const key of [
    "query",
    "destinationId",
    "categoryId",
    "publicationState",
    "locationStatus",
  ]) {
    if (query.getAll(key).length === 1 && query.get(key))
      filters.set(key, query.get(key));
  }
  return filters.size ? "?" + filters.toString() : "";
}

const lifecycleLabels = Object.freeze({
  draft: "Draft",
  review: "Ready",
  ready: "Ready",
  published: "Published",
  suspended: "Suspended",
  archived: "Archived",
});

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function mediaPreviewSource(value) {
  const source = String(value ?? "").trim();
  return source.startsWith("/media/") || source.startsWith("https://")
    ? source
    : "";
}

async function fileAsBase64(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener(
      "load",
      () => resolve(String(reader.result ?? "")),
      { once: true },
    );
    reader.addEventListener(
      "error",
      () => reject(reader.error ?? new Error("MEDIA_FILE_READ_FAILED")),
      { once: true },
    );
    reader.readAsDataURL(file);
  });
  const separator = dataUrl.indexOf(",");
  if (separator < 0) throw new Error("MEDIA_FILE_READ_FAILED");
  return dataUrl.slice(separator + 1);
}

async function imageDimensions(file) {
  const bitmap = await createImageBitmap(file);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

function statusLabel(value) {
  return lifecycleLabels[String(value ?? "").toLowerCase()] ?? value ?? "Draft";
}

function isCmsContractUnavailable(error) {
  return (
    [404, 405, 501].includes(error?.status) ||
    [
      "BUSINESS_ADMIN_ROUTE_NOT_ALLOWED",
      "BUSINESS_ADMIN_ROUTE_NOT_AVAILABLE",
      "DOMAIN_ADMIN_CONTRACT_NOT_REGISTERED",
      "BUSINESS_ADMIN_CONTRACT_REQUIRED",
      "PLACE_PLATFORM_UNAVAILABLE",
    ].includes(error?.body?.error)
  );
}

function option(value, label, current) {
  const selected = String(current ?? "") === value ? "selected" : "";
  return `<option value="${value}" ${selected}>${label}</option>`;
}

function businessRegistryChoices(payload) {
  if (!Array.isArray(payload?.destinations) || !payload.destinations.length)
    return null;
  const seen = new Set();
  const choices = [];
  for (const item of payload.destinations) {
    const id = item?.id;
    if (
      typeof id !== "string" ||
      id.length > 120 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) ||
      !["active", "suspended"].includes(item.status) ||
      (item.branding?.name != null && typeof item.branding.name !== "string") ||
      seen.has(id)
    )
      return null;
    seen.add(id);
    choices.push({
      id,
      status: item.status,
      name:
        (item.branding?.name || id) +
        (item.status === "suspended" ? " (suspenso)" : ""),
    });
  }
  return choices;
}

function businessCreateActor(session) {
  const actor = session?.actor;
  if (
    session?.support !== null ||
    typeof actor?.id !== "string" ||
    !actor.id ||
    actor.status !== "active" ||
    typeof actor.canonicalRole !== "string" ||
    !Array.isArray(actor.capabilities) ||
    !["business.read", "platform.read", "business.update"].every((cap) =>
      actor.capabilities.includes(cap),
    )
  )
    return null;
  return { id: actor.id, role: actor.canonicalRole };
}

function sameBusinessCreateActor(before, after) {
  return Boolean(
    before && after && before.id === after.id && before.role === after.role,
  );
}

function businessCreateScope(ctx, filterDestination) {
  const scope = ctx.currentDestinationScope?.();
  if (
    !scope ||
    (scope.scope !== "global" && scope.scope !== "destination") ||
    (scope.scope === "destination" &&
      (typeof scope.destinationId !== "string" ||
        !scope.destinationId ||
        (filterDestination && scope.destinationId !== filterDestination)))
  )
    return null;
  return {
    scope: scope.scope,
    destinationId: scope.scope === "destination" ? scope.destinationId : null,
    filterDestination,
  };
}

function sameBusinessCreateScope(before, after) {
  return Boolean(
    before &&
    after &&
    before.scope === after.scope &&
    before.destinationId === after.destinationId &&
    before.filterDestination === after.filterDestination,
  );
}

function businessCreationChoices(registry, scope) {
  if (!registry || !scope) return [];
  return registry.filter(
    (item) =>
      item.status === "active" &&
      (!scope.destinationId || item.id === scope.destinationId) &&
      (!scope.filterDestination || item.id === scope.filterDestination),
  );
}

function filterMarkup(model, escapeHtml, canMutate) {
  const destinations = safeArray(model.filterDestinations);
  const categories = safeArray(model.categories);

  return `
    <section class="card section-card business-cms-toolbar">
      ${model.registryUnavailable ? '<p role="status">Destinos indisponíveis. O filtro por destino e a criação de empresas estão temporariamente desativados.</p>' : model.noActiveCreationDestination ? '<p role="status">Nenhum destino ativo confirmado para criação neste contexto.</p>' : ""}
      <form id="business-cms-filter-form" class="business-cms-filter-grid">
        <label>
          Busca
          <input
            name="query"
            type="search"
            autocomplete="off"
            placeholder="Nome, Business ID ou Place ID"
            value="${escapeHtml(model.filters?.query ?? "")}"
          />
        </label>
        <label>
          Destino
          <select name="destinationId"${model.registryUnavailable ? " disabled" : ""}>
            <option value="">Todos</option>
            ${destinations
              .map((entry) =>
                option(
                  String(entry.id),
                  escapeHtml(entry.name ?? entry.id),
                  model.filters?.destinationId,
                ),
              )
              .join("")}
          </select>
        </label>
        <label>
          Categoria
          <select name="categoryId">
            <option value="">Todas</option>
            ${categories
              .map((entry) =>
                option(
                  String(entry.id),
                  escapeHtml(entry.name ?? entry.key ?? entry.id),
                  model.filters?.categoryId,
                ),
              )
              .join("")}
          </select>
        </label>
        <label>
          Publicação
          <select name="publicationState">
            <option value="">Todos</option>
            ${["draft", "review", "published", "suspended", "archived"]
              .map((value) =>
                option(
                  value,
                  statusLabel(value),
                  model.filters?.publicationState,
                ),
              )
              .join("")}
          </select>
        </label>
        <label>
          Localização
          <select name="locationStatus">
            <option value="">Todas</option>
            ${option("confirmed", "Confirmada", model.filters?.locationStatus)}
            ${option(
              "missing",
              "Sem localização",
              model.filters?.locationStatus,
            )}
          </select>
        </label>
        <div class="business-cms-toolbar-actions">
          <button class="secondary-button" type="submit">Aplicar filtros</button>
          <a class="secondary-button" href="#businesses">Limpar filtros</a>
          <button class="primary-button" type="button" data-business-cms-new${!canMutate || model.registryUnavailable ? " disabled" : ""}>
            + Nova empresa
          </button>
        </div>
      </form>
    </section>`;
}

function businessRows(
  model,
  escapeHtml,
  contextualLink = () => null,
  suffix = "",
  canOpenGlobal = false,
) {
  const rows = safeArray(model.businesses);
  if (!rows.length) {
    return '<tr><td colspan="7" class="empty">Nenhuma empresa encontrada.</td></tr>';
  }

  const requestedDestination = new URLSearchParams(suffix).get("destinationId");
  const listedDestination = model.filters?.destinationId;
  return rows
    .map((entry) => {
      const businessId = entry.businessId ?? entry.id;
      const scopeMatches =
        (!requestedDestination ||
          entry.destinationId === requestedDestination) &&
        (!listedDestination || entry.destinationId === listedDestination);
      const contextual = scopeMatches ? contextualLink(entry) : null;
      // The directory is a LEFT JOIN: only two explicit nulls identify
      // a business without a linked Place. Invalid/partial rows are not global.
      const unlinked =
        scopeMatches && entry.placeId === null && entry.destinationId === null;
      const globalHref =
        typeof businessId === "string" &&
        /^[a-z0-9][a-z0-9_-]{1,159}$/u.test(businessId)
          ? `#businesses:${encodeURIComponent(businessId)}${suffix}`
          : null;
      const primaryHref =
        contextual ?? (unlinked && canOpenGlobal ? globalHref : null);
      const name = escapeHtml(entry.name ?? businessId);
      const primaryLabel = contextual
        ? "Abrir ficha da unidade"
        : "Empresa global";
      return `
        <tr>
          <td>
            ${primaryHref ? `<a href="${escapeHtml(primaryHref)}"><strong>${name}</strong></a>` : `<strong>${name}</strong>`}
            <br />
            <small>${escapeHtml(businessId)}${unlinked ? " · Empresa global" : ""}</small>
          </td>
          <td>${escapeHtml(entry.destinationName ?? entry.destinationId ?? "—")}</td>
          <td>${escapeHtml(entry.categoryName ?? entry.categoryId ?? "—")}</td>
          <td><span class="badge">${escapeHtml(statusLabel(entry.publicationState))}</span></td>
          <td>${escapeHtml(entry.locationStatus ?? (entry.placeId ? "confirmed" : "missing"))}</td>
          <td>${escapeHtml(entry.productCount ?? 0)} / ${escapeHtml(entry.offerCount ?? 0)}</td>
          <td>${primaryHref ? `<a href="${escapeHtml(primaryHref)}">${primaryLabel}</a>` : `<span>${unlinked ? "Acesso global indisponível" : "Ficha da unidade indisponível"}</span>`}
          ${contextual && canOpenGlobal && globalHref ? `<a href="${escapeHtml(globalHref)}" title="Administração global, não a unidade selecionada">Empresa global</a>` : ""}</td>
        </tr>`;
    })
    .join("");
}

function wizardMarkup(model, escapeHtml) {
  const destinations = safeArray(model.creationDestinations);
  const categories = safeArray(model.categories);

  return `
    <dialog id="business-cms-wizard" class="business-cms-dialog">
      <form method="dialog" id="business-cms-create-form">
        <div class="section-title">
          <div>
            <small>CREATE BUSINESS WIZARD</small>
            <h2>Nova empresa</h2>
          </div>
          <button class="secondary-button" type="submit" value="cancel" formnovalidate>Fechar</button>
        </div>
        <ol class="business-cms-steps" aria-label="Etapas do cadastro">
          <li>Identidade</li>
          <li>Categoria</li>
          <li>Destination</li>
          <li>Localização</li>
          <li>Perfil</li>
          <li>Fotos</li>
          <li>Recursos</li>
          <li>Produtos</li>
          <li>Ações</li>
          <li>Preview</li>
          <li>Publicação</li>
        </ol>
        <div class="form-grid">
          <label>Nome<input required name="name" autocomplete="organization" /></label>
          <label>Business ID<input name="businessId" /></label>
          <label>
            Categoria
            <select required name="categoryId">
              <option value="">Selecione</option>
              ${categories
                .map((entry) =>
                  option(
                    String(entry.id),
                    escapeHtml(entry.name ?? entry.key ?? entry.id),
                    "",
                  ),
                )
                .join("")}
            </select>
          </label>
          <label>
            Destino
            <select required name="destinationId">
              <option value="">Selecione</option>
              ${destinations
                .map((entry) =>
                  option(
                    String(entry.id),
                    escapeHtml(entry.name ?? entry.id),
                    model.creationContext?.scope.destinationId ||
                      model.creationContext?.scope.filterDestination ||
                      "",
                  ),
                )
                .join("")}
            </select>
          </label>
          <label>
            Descrição curta
            <textarea name="shortDescription" rows="3"></textarea>
          </label>
          <label>Contato principal<input name="contact" /></label>
        </div>
        <p class="business-cms-contract-note">
          Localização, mídia, produtos, ofertas, menu, ações e publicação usam
          os contratos das waves proprietárias.
        </p>
        <div class="business-cms-dialog-actions">
          <button class="secondary-button" type="submit" value="cancel" formnovalidate>Cancelar</button>
          <button class="primary-button" type="submit" value="default">
            Criar draft
          </button>
        </div>
        <p id="business-cms-create-result" role="status"></p>
      </form>
    </dialog>`;
}

function listMarkup(
  model,
  escapeHtml,
  canMutate,
  contextualLink,
  suffix,
  canOpenGlobal,
) {
  return `
    <div class="callout">
      <strong>Business / Place CMS:</strong>
      identidades, localização, mídia, catálogo, ações e publicação são
      consumidos por contratos owner. O browser não infere tenant, não calcula
      autoridade financeira e não resolve CTA canônico.
    </div>
    ${filterMarkup(model, escapeHtml, canMutate)}
    <div class="table-wrap" tabindex="0">
      <table>
        <thead>
          <tr>
            <th>Empresa</th>
            <th>Destino</th>
            <th>Categoria</th>
            <th>Publicação</th>
            <th>Localização</th>
            <th>Produtos / ofertas</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${businessRows(model, escapeHtml, contextualLink, suffix, canOpenGlobal)}</tbody>
      </table>
    </div>
    ${canMutate ? wizardMarkup(model, escapeHtml) : ""}`;
}

function publicationSummary(detail, escapeHtml, canMutate) {
  const publication = detail.publication ?? {};
  const state = publication.state ?? detail.publicationState ?? "draft";
  const editable = publication.editableRevision;
  const published = publication.publishedRevision;
  const pending = editable != null && editable !== published;
  const visibilityMessage =
    state === "suspended"
      ? "A publicação está suspensa e não está visível no mapa."
      : state === "archived"
        ? "A empresa está arquivada e não está visível no mapa."
        : pending
          ? "Há alterações salvas que ainda não estão no mapa."
          : published != null
            ? "A revisão salva já foi publicada no mapa."
            : "Esta empresa ainda não foi publicada no mapa.";
  const catalog = detail.catalog ?? {};
  const inactive = [
    ...safeArray(catalog.products),
    ...safeArray(catalog.offers),
    ...safeArray(catalog.menus),
  ].filter((entry) => entry.status !== "active").length;
  return `<section class="card section-card" aria-label="Publicar alterações no mapa" data-business-publication-summary>
    <h3>Publicação no mapa</h3>
    <p>${visibilityMessage}</p>
    <p>Revisão publicada: ${escapeHtml(published ?? "nenhuma")} · Revisão editável: ${escapeHtml(editable ?? "nenhuma")}</p>
    <p>Salvar perfil, localização ou catálogo cria uma revisão editável. Solicite revisão e depois publique para atualizar o mapa.</p>
    ${inactive ? `<p role="note">${escapeHtml(inactive)} item(ns) do catálogo não estão ativos. Publicar a empresa não ativa produtos, ofertas ou cardápios em rascunho. Ative os itens desejados no catálogo antes de publicar.</p>` : ""}
    ${
      canMutate && editable
        ? `<div class="business-cms-inline-actions">
      <button class="secondary-button" type="button" data-business-publication="review" ${state === "review" || !pending ? "disabled" : ""}>Solicitar revisão</button>
      <button class="primary-button" type="button" data-business-publication="publish" ${state === "review" ? "" : "disabled"}>Publicar revisão</button>
    </div>`
        : ""
    }
    <p id="business-cms-publication-result" role="status"></p>
  </section>`;
}

function catalogServicesSummary(catalog, capabilities, escapeHtml) {
  const configured = Array.isArray(capabilities) ? capabilities : null;
  const rows = [
    ["menu", "Cardápio", catalog.menus],
    ["products", "Produtos", catalog.products],
    ["offers", "Ofertas", catalog.offers],
  ];
  return `<section aria-label="Serviços e ofertas do catálogo" data-business-catalog-services>
    <h3>Serviços e ofertas</h3>
    <p>O mesmo local pode apresentar cardápio, produtos e ofertas simultaneamente. Esses recursos não definem uma modalidade de reserva ou ingresso.</p>
    <div class="module-list">${rows
      .map(([id, label, entries]) => {
        const records = Array.isArray(entries) ? entries : null;
        const status = configured
          ? configured.includes(id)
            ? "Botão selecionado no perfil"
            : "Botão não selecionado no perfil"
          : "Configuração não disponibilizada nesta visão";
        return `<div class="module-row"><span>${label}<small>${status}</small></span><strong>${records ? escapeHtml(records.filter((entry) => entry?.status === "active").length) + " ativo(s) no catálogo editável" : "Catálogo não disponibilizado"}</strong></div>`;
      })
      .join("")}</div>
    <p>Ingressos, reservas e disponibilidade comercial dependem do vínculo autoritativo com a operação correspondente; uma oferta ativa não confirma uma venda nem publicação.</p>
  </section>`;
}

function offerCatalogDetails(offer, escapeHtml) {
  const timestamp = (value) =>
    typeof value === "string" && Number.isFinite(Date.parse(value))
      ? new Date(value).toISOString()
      : "não informado";
  const period = (start, end, label) =>
    Object.hasOwn(offer, start) && Object.hasOwn(offer, end)
      ? `<small>${label} (UTC): ${escapeHtml(timestamp(offer[start]))} → ${escapeHtml(timestamp(offer[end]))}</small>`
      : "";
  const capacity = Object.hasOwn(offer, "capacity")
    ? `<small>Capacidade declarada: ${
        Number.isSafeInteger(offer.capacity) && offer.capacity >= 0
          ? escapeHtml(offer.capacity)
          : "não informada"
      }</small>`
    : "";
  return (
    period("salesStartsAt", "salesEndsAt", "Vendas") +
    period("experienceStartsAt", "experienceEndsAt", "Experiência") +
    capacity
  );
}

function detailTabs(detail, escapeHtml, canMutate, allowedTabs) {
  const profile = detail.profile ?? {};
  const location = detail.location ?? {};
  const media = detail.media ?? {};
  const catalog = detail.catalog ?? {};
  const products = safeArray(catalog.products);
  const offers = safeArray(catalog.offers);
  const menus = safeArray(catalog.menus);
  const menuCategories = safeArray(catalog.categories);
  const menuItems = safeArray(catalog.items);
  const actions = detail.actions ?? {};
  const publication = detail.publication ?? {};
  const team = safeArray(detail.team);
  const audit = safeArray(detail.audit);

  const panels = [
    [
      "overview",
      "Visão geral",
      `<div class="grid stats">
        <article class="card stat">
          <span class="stat-label">Publicação</span>
          <strong class="stat-value">${escapeHtml(statusLabel(publication.state ?? detail.publicationState))}</strong>
          <small>revision ${escapeHtml(publication.editableRevision ?? "—")}</small>
        </article>
        <article class="card stat">
          <span class="stat-label">Localização</span>
          <strong class="stat-value">${escapeHtml(location.status ?? "missing")}</strong>
          <small>${escapeHtml(detail.place?.placeId ?? detail.placeId ?? "sem Place")}</small>
        </article>
        <article class="card stat">
          <span class="stat-label">Mídia</span>
          <strong class="stat-value">${escapeHtml(media.count ?? safeArray(media.assets).length)}</strong>
          <small>ativos canônicos</small>
        </article>
        <article class="card stat">
          <span class="stat-label">Catálogo</span>
          <strong class="stat-value">${escapeHtml((catalog.productCount ?? 0) + (catalog.offerCount ?? 0))}</strong>
          <small>produtos + ofertas</small>
        </article>
      </div>`,
    ],
    [
      "profile",
      "Perfil",
      `<section class="card section-card">
        <h2>Perfil</h2>
        <form id="business-cms-profile-form" class="form-grid">
          <label>Nome<input name="name" value="${escapeHtml(profile.name ?? detail.name ?? "")}" ${canMutate ? "" : "disabled"} /></label>
          <label>Categoria<input name="categoryId" value="${escapeHtml(profile.categoryId ?? detail.categoryId ?? "")}" ${canMutate ? "" : "disabled"} /></label>
          <label>Descrição curta<textarea name="shortDescription" rows="3" ${canMutate ? "" : "disabled"}>${escapeHtml(profile.shortDescription ?? "")}</textarea></label>
          <label>Descrição completa<textarea name="description" rows="6" ${canMutate ? "" : "disabled"}>${escapeHtml(profile.description ?? "")}</textarea></label>
          <label>Tags<input name="tags" value="${escapeHtml(safeArray(profile.tags).join(", "))}" ${canMutate ? "" : "disabled"} /></label>
          <label>Amenities<input name="amenities" value="${escapeHtml(safeArray(profile.amenities).join(", "))}" ${canMutate ? "" : "disabled"} /></label>
          <fieldset>
            <legend>Recursos de catálogo no mapa</legend>
            <p>Selecione todos os recursos pertinentes ao mesmo local, sem duplicar o cadastro. Um restaurante pode ter cardápio e ofertas. Os botões só aparecem com conteúdo ativo após revisão e publicação da empresa; esta seleção não habilita reservas, ingressos ou pagamentos.</p>
            ${[
              ["products", "Ver produtos"],
              ["offers", "Ver ofertas"],
              ["menu", "Ver cardápio"],
            ]
              .map(
                ([value, label]) =>
                  `<label><input type="checkbox" name="catalogCapabilities" value="${value}" ${safeArray(profile.catalogCapabilities).includes(value) ? "checked" : ""} ${canMutate ? "" : "disabled"} /> ${label}</label>`,
              )
              .join("")}
          </fieldset>
          ${canMutate ? '<div><button class="primary-button" type="submit">Salvar perfil</button></div>' : ""}
        </form>
        <p id="business-cms-profile-result" role="status"></p>
      </section>`,
    ],
    [
      "location",
      "Localização",
      `<section class="card section-card">
        <h2>Localização</h2>
        <div class="module-list">
          <div class="module-row"><span>Endereço</span><strong>${escapeHtml(location.address ?? "—")}</strong></div>
          <div class="module-row"><span>Coordenadas</span><strong>${escapeHtml(location.latitude ?? "—")}, ${escapeHtml(location.longitude ?? "—")}</strong></div>
          <div class="module-row"><span>Fonte</span><strong>${escapeHtml(location.source ?? "—")}</strong></div>
        </div>
        ${
          canMutate
            ? `<form id="business-cms-location-form" class="form-grid">
                <label>Endereço<input name="address" value="${escapeHtml(location.address ?? "")}" maxlength="500" /></label>
                <label>Latitude<input required name="latitude" type="number" step="any" min="-90" max="90" value="${escapeHtml(location.latitude ?? "")}" /></label>
                <label>Longitude<input required name="longitude" type="number" step="any" min="-180" max="180" value="${escapeHtml(location.longitude ?? "")}" /></label>
                <div class="business-cms-inline-actions">
                  <button type="button" class="secondary-button" data-business-cms-position>Usar posição atual</button>
                  <button type="submit" class="primary-button">Confirmar localização</button>
                </div>
              </form>
              <p id="business-cms-location-result" role="status"></p>`
            : ""
        }
      </section>`,
    ],
    [
      "media",
      "Fotos e mídia",
      `<section class="card section-card">
        <h2>Fotos e mídia</h2>
        <div class="callout">
          <strong>Mídia governada:</strong> uploads e alterações entram na revisão editável.
          A versão pública só muda depois de revisão + publicação do Place.
        </div>
        <strong>${escapeHtml(media.count ?? safeArray(media.assets).length)} ativo(s)</strong>
        <div class="module-list">
          ${
            safeArray(media.assets)
              .map((entry, index) => {
                const asset = entry.asset ?? {};
                const source = mediaPreviewSource(asset.providerReference);
                return `<div class="module-row" data-media-row="${escapeHtml(entry.mediaId)}">
                  <span>
                    ${source ? `<img src="${escapeHtml(source)}" alt="" loading="lazy" width="72" height="54" style="object-fit:cover;border-radius:8px;margin-right:10px;vertical-align:middle" />` : ""}
                    ${escapeHtml(asset.alt || entry.mediaId)}
                    <small>${escapeHtml(entry.mediaId)} · ${escapeHtml(asset.mimeType ?? "")}</small>
                  </span>
                  <strong>${escapeHtml(entry.role)} · ${escapeHtml(asset.publicationState ?? "indisponível")}</strong>
                  ${
                    canMutate && media.storageAvailable
                      ? `<div class="business-cms-inline-actions">
                          <button type="button" class="secondary-button" data-media-alt data-media-current-alt="${escapeHtml(asset.alt ?? "")}" data-media-id="${escapeHtml(entry.mediaId)}">Alt</button>
                          <button type="button" class="secondary-button" data-media-role="cover" data-media-id="${escapeHtml(entry.mediaId)}">Capa</button>
                          <button type="button" class="secondary-button" data-media-role="logo" data-media-id="${escapeHtml(entry.mediaId)}">Logo</button>
                          <button type="button" class="secondary-button" data-media-role="gallery" data-media-id="${escapeHtml(entry.mediaId)}">Galeria</button>
                          <button type="button" class="secondary-button" data-media-publish="${asset.publicationState === "published" ? "false" : "true"}" data-media-id="${escapeHtml(entry.mediaId)}">${asset.publicationState === "published" ? "Retirar do próximo publish" : "Incluir no próximo publish"}</button>
                          <button type="button" class="secondary-button" data-media-move="${index > 0 ? "up" : ""}" data-media-id="${escapeHtml(entry.mediaId)}" ${index > 0 ? "" : "disabled"}>↑</button>
                          <button type="button" class="secondary-button" data-media-move="${index < safeArray(media.assets).length - 1 ? "down" : ""}" data-media-id="${escapeHtml(entry.mediaId)}" ${index < safeArray(media.assets).length - 1 ? "" : "disabled"}>↓</button>
                          <button type="button" class="secondary-button" data-media-delete data-media-id="${escapeHtml(entry.mediaId)}">Excluir</button>
                        </div>`
                      : ""
                  }
                </div>`;
              })
              .join("") ||
            '<div class="empty">Nenhuma mídia associada a este Place.</div>'
          }
        </div>
        ${
          canMutate
            ? media.storageAvailable
              ? `<form id="business-cms-media-form" class="form-grid">
                  <label>Imagem<input required type="file" name="file" accept="image/jpeg,image/png,image/webp,image/avif" /></label>
                  <label>Texto alternativo<input required name="alt" maxlength="300" /></label>
                  <label>Função<select name="role"><option value="gallery">Galeria</option><option value="cover">Capa</option><option value="logo">Logo</option><option value="menu">Menu</option><option value="product">Produto</option><option value="other">Outro</option></select></label>
                  <label><input type="checkbox" name="published" value="true" checked /> Incluir no próximo publish</label>
                  <button class="primary-button" type="submit">Enviar imagem</button>
                </form>
                <p id="business-cms-media-result" role="status"></p>`
              : '<div class="callout"><strong>Upload indisponível:</strong> configure MEDIA_STORAGE_BASE_PATH no runtime para habilitar armazenamento de arquivos.</div>'
            : ""
        }
      </section>`,
    ],
    [
      "catalog",
      "Produtos",
      `<section class="card section-card">
        <h2>Produtos, ofertas e cardápio</h2>
        ${catalogServicesSummary(
          catalog,
          !allowedTabs || allowedTabs.includes("profile")
            ? profile.catalogCapabilities
            : null,
          escapeHtml,
        )}
        <div class="callout">
          <strong>Catálogo governado:</strong> criações e edições avançam a revisão editável do Place.
          A projeção pública só muda depois de revisão + publicação.
          Novos produtos, ofertas e cardápios são criados como rascunho; novos itens ficam indisponíveis.
          Depois de criar, clique em Editar no item, selecione Ativo (ou Disponível) e salve.
          Para mostrar uma oferta, ative também o produto associado.
          Por fim, solicite revisão e publique a empresa no painel acima.
        </div>
        <div class="grid stats">
          <article class="card stat"><span class="stat-label">Produtos</span><strong class="stat-value">${escapeHtml(catalog.productCount ?? products.length)}</strong></article>
          <article class="card stat"><span class="stat-label">Ofertas</span><strong class="stat-value">${escapeHtml(catalog.offerCount ?? offers.length)}</strong></article>
          <article class="card stat"><span class="stat-label">Menus</span><strong class="stat-value">${escapeHtml(catalog.menuCount ?? menus.length)}</strong></article>
        </div>
        <h3>Produtos</h3>
        <div class="module-list">
          ${products.map((entry) => `<div class="module-row"><span>${escapeHtml(entry.name)}<small>${escapeHtml(entry.id)}</small></span><strong>${escapeHtml(entry.status)}</strong>${canMutate ? `<button type="button" class="secondary-button" data-business-catalog-edit="product" data-catalog-entry-id="${escapeHtml(entry.id)}">Editar</button>` : ""}</div>`).join("") || '<div class="empty">Nenhum produto cadastrado.</div>'}
        </div>
        <h3>Ofertas</h3>
        <div class="module-list">
          ${offers.map((entry) => `<div class="module-row"><span>${escapeHtml(entry.id)}<small>Produto ${escapeHtml(entry.productId)}</small>${offerCatalogDetails(entry, escapeHtml)}</span><strong>${escapeHtml(entry.status)} · ${escapeHtml(entry.price?.currency ?? "")} ${escapeHtml(((entry.price?.minorUnits ?? 0) / 100).toFixed(2))}</strong>${canMutate ? `<button type="button" class="secondary-button" data-business-catalog-edit="offer" data-catalog-entry-id="${escapeHtml(entry.id)}">Editar</button>` : ""}</div>`).join("") || '<div class="empty">Nenhuma oferta cadastrada.</div>'}
        </div>
        <h3>Cardápios</h3>
        <div class="module-list">
          ${menus.map((entry) => `<div class="module-row"><span>${escapeHtml(entry.name)}<small>${escapeHtml(entry.id)}</small></span><strong>${escapeHtml(entry.status)}</strong>${canMutate ? `<button type="button" class="secondary-button" data-business-catalog-edit="menu" data-catalog-entry-id="${escapeHtml(entry.id)}">Editar</button>` : ""}</div>`).join("") || '<div class="empty">Nenhum cardápio cadastrado.</div>'}
          ${menuCategories.map((entry) => `<div class="module-row"><span>↳ ${escapeHtml(entry.name)}</span><strong>categoria</strong>${canMutate ? `<button type="button" class="secondary-button" data-business-catalog-edit="menu-category" data-catalog-entry-id="${escapeHtml(entry.id)}">Editar</button>` : ""}</div>`).join("")}
          ${menuItems.map((entry) => `<div class="module-row"><span>↳ ${escapeHtml(entry.name)}</span><strong>${escapeHtml(entry.available ? "disponível" : "indisponível")}</strong>${canMutate ? `<button type="button" class="secondary-button" data-business-catalog-edit="menu-item" data-catalog-entry-id="${escapeHtml(entry.id)}">Editar</button>` : ""}</div>`).join("")}
        </div>
        ${
          canMutate
            ? `
          <div class="business-cms-catalog-forms">
            <form class="form-grid" data-business-catalog-kind="product">
              <h3>Novo produto</h3>
              <label>Nome<input required name="name" maxlength="180" /></label>
              <label>Descrição<textarea name="description" rows="3"></textarea></label>
              <label>Tags<input name="tags" placeholder="sunset, experiência" /></label>
              <label>Status<select name="status" disabled><option value="draft">Draft</option><option value="active">Ativo</option><option value="inactive">Inativo</option><option value="archived">Arquivado</option></select></label>
              <button class="primary-button" type="submit">Salvar produto</button>
              <button class="secondary-button" type="reset">Novo</button>
            </form>
            <form class="form-grid" data-business-catalog-kind="offer">
              <h3>Nova oferta</h3>
              <label>Produto<select required name="productId"><option value="">Selecione</option>${products.map((entry) => `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.name)}</option>`).join("")}</select></label>
              <label>Preço (R$)<input required name="price" inputmode="decimal" placeholder="150,00" /></label>
              <label>Capacidade<input name="capacity" type="number" min="0" step="1" /></label>
              <label>Status<select name="status" disabled><option value="draft">Draft</option><option value="active">Ativa</option><option value="paused">Pausada</option><option value="sold_out">Esgotada</option><option value="expired">Expirada</option><option value="archived">Arquivada</option></select></label>
              <button class="primary-button" type="submit" ${products.length ? "" : "disabled"}>Salvar oferta</button>
              <button class="secondary-button" type="reset">Nova</button>
            </form>
            <form class="form-grid" data-business-catalog-kind="menu">
              <h3>Novo cardápio</h3>
              <label>Nome<input required name="name" maxlength="180" /></label>
              <label>Descrição<textarea name="description" rows="3"></textarea></label>
              <label>Status<select name="status" disabled><option value="draft">Draft</option><option value="active">Ativo</option><option value="inactive">Inativo</option><option value="archived">Arquivado</option></select></label>
              <label>Media ID<input name="fallbackMediaId" /></label>
              <button class="primary-button" type="submit">Salvar menu</button>
              <button class="secondary-button" type="reset">Novo</button>
            </form>
            <form class="form-grid" data-business-catalog-kind="menu-category">
              <h3>Nova categoria</h3>
              <label>Menu<select required name="menuId"><option value="">Selecione</option>${menus.map((entry) => `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.name)}</option>`).join("")}</select></label>
              <label>Nome<input required name="name" maxlength="180" /></label>
              <label>Ordem<input name="sortOrder" type="number" min="0" step="1" value="0" /></label>
              <button class="primary-button" type="submit" ${menus.length ? "" : "disabled"}>Salvar categoria</button>
              <button class="secondary-button" type="reset">Nova</button>
            </form>
            <form class="form-grid" data-business-catalog-kind="menu-item">
              <h3>Novo item</h3>
              <label>Menu<select required name="menuId"><option value="">Selecione</option>${menus.map((entry) => `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.name)}</option>`).join("")}</select></label>
              <label>Categoria<select required name="categoryId"><option value="">Selecione</option>${menuCategories.map((entry) => `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.name)}</option>`).join("")}</select></label>
              <label>Nome<input required name="name" maxlength="180" /></label>
              <label>Descrição<textarea name="description" rows="2"></textarea></label>
              <label>Preço (R$)<input required name="price" inputmode="decimal" placeholder="45,00" /></label>
              <label>Tags<input name="tags" /></label>
              <label>Alérgenos<input name="allergens" /></label>
              <label>Ordem<input name="sortOrder" type="number" min="0" step="1" value="0" /></label>
              <label>Media ID<input name="mediaId" /></label>
              <label><input type="checkbox" name="available" value="true" disabled /> Disponível</label>
              <button class="primary-button" type="submit" ${menus.length && menuCategories.length ? "" : "disabled"}>Salvar item</button>
              <button class="secondary-button" type="reset">Novo</button>
            </form>
          </div>
          <p id="business-cms-catalog-result" role="status"></p>
        `
            : ""
        }
        <p>Valores transacionais e disponibilidade autoritativa permanecem em Inventory / Ticketing / Financial.</p>
      </section>`,
    ],
    [
      "actions",
      "Ações no mapa",
      `<section class="card section-card">
        <h2>Ações no mapa</h2>
        <div class="module-list">
          ${
            safeArray(actions.available)
              .map(
                (action) =>
                  `<div class="module-row"><span>${escapeHtml(action.label ?? action.id)}</span><strong>${escapeHtml(action.enabled === false ? "Indisponível" : "Disponível")}</strong></div>`,
              )
              .join("") ||
            '<div class="empty">Nenhuma ação disponível para os dados atuais.</div>'
          }
        </div>
        <p>As ações são projetadas pelo registry do servidor.</p>
      </section>`,
    ],
    [
      "preview",
      "Preview",
      `<section class="card section-card">
        <h2>Prévia da revisão editável</h2>
        <div class="business-cms-preview">
          <div>
            <small>${escapeHtml(detail.preview?.locale ?? "pt-BR")}</small>
            <h3>${escapeHtml(detail.preview?.name ?? profile.name ?? detail.name ?? "Empresa")}</h3>
            <p>${escapeHtml(detail.preview?.description ?? profile.shortDescription ?? "")}</p>
            <p>${escapeHtml(detail.preview?.categoryId ?? "")} · ${escapeHtml(detail.preview?.location?.address ?? "")}</p>
            <p>${escapeHtml(
              safeArray(actions.available)
                .map((action) => action.label ?? action.id)
                .join(" · "),
            )}</p>
          </div>
        </div>
        <p>A visualização publicada usa a última revisão aprovada; alterações neste draft aguardam publicação.</p>
      </section>`,
    ],
    [
      "team",
      "Equipe",
      `<section class="card section-card">
        <h2>Equipe</h2>
        <div class="module-list">
          ${
            team
              .map(
                (member) =>
                  `<div class="module-row"><span>${escapeHtml(member.email ?? member.id)}</span><strong>${escapeHtml(member.role ?? "")}</strong></div>`,
              )
              .join("") || '<div class="empty">Nenhum membro projetado.</div>'
          }
        </div>
      </section>`,
    ],
    [
      "audit",
      "Auditoria",
      `<section class="card section-card">
        <h2>Auditoria</h2>
        <div class="module-list">
          ${
            audit
              .slice(0, 30)
              .map(
                (entry) =>
                  `<div class="module-row"><span>${escapeHtml(entry.action)}</span><strong>${escapeHtml(entry.result ?? "")} · ${escapeHtml(entry.timestamp ?? "")}</strong></div>`,
              )
              .join("") ||
            '<div class="empty">Nenhum evento no recorte atual.</div>'
          }
        </div>
      </section>`,
    ],
    [
      "publication",
      "Publicação",
      `<section class="card section-card">
        <h2>Publicação</h2>
        <div class="module-list">
          <div class="module-row"><span>Estado</span><strong>${escapeHtml(statusLabel(publication.state ?? detail.publicationState))}</strong></div>
          <div class="module-row"><span>Published revision</span><strong>${escapeHtml(publication.publishedRevision ?? "—")}</strong></div>
          <div class="module-row"><span>Editable revision</span><strong>${escapeHtml(publication.editableRevision ?? "—")}</strong></div>
        </div>

      </section>`,
    ],
  ];

  const visiblePanels = allowedTabs
    ? panels.filter(([id]) => allowedTabs.includes(id))
    : panels;
  const buttons = visiblePanels
    .map(
      ([id, label], index) =>
        `<button type="button" class="secondary-button" role="tab" id="business-cms-tab-${id}" data-business-cms-tab="${id}" aria-controls="business-cms-panel-${id}" aria-selected="${index === 0 ? "true" : "false"}" tabindex="${index === 0 ? 0 : -1}">${label}</button>`,
    )
    .join("");

  const bodies = visiblePanels
    .map(
      ([id, , html], index) =>
        `<div role="tabpanel" id="business-cms-panel-${id}" data-business-cms-panel="${id}" aria-labelledby="business-cms-tab-${id}" tabindex="0" ${index === 0 ? "" : "hidden"}>${html}</div>`,
    )
    .join("");

  return `
    <div class="business-cms-detail-heading">
      <div>
        <a href="#businesses">← Empresas</a>
        <h2>${escapeHtml(profile.name ?? detail.name ?? detail.businessId)}</h2>
        <small>${escapeHtml(detail.businessId)}</small>
      </div>
      <span class="badge">${escapeHtml(statusLabel(publication.state ?? detail.publicationState))}</span>
    </div>
    ${publicationSummary(detail, escapeHtml, canMutate)}
    <div class="business-cms-tabs" role="tablist" aria-label="Administração da empresa">
      ${buttons}
    </div>
    <div class="business-cms-panels">${bodies}</div>`;
}

function bindTabs(root, onActivate = () => {}) {
  const buttons = [...root.querySelectorAll("[data-business-cms-tab]")];

  const activate = (button) => {
    for (const candidate of buttons) {
      const selected = candidate === button;
      candidate.setAttribute("aria-selected", selected ? "true" : "false");
      candidate.tabIndex = selected ? 0 : -1;
      const panel = root.querySelector(
        `[data-business-cms-panel="${candidate.dataset.businessCmsTab}"]`,
      );
      if (panel) panel.hidden = !selected;
    }
    onActivate(button.dataset.businessCmsTab);
  };

  for (const button of buttons) {
    button.addEventListener("click", () => activate(button));
    button.addEventListener("keydown", (event) => {
      const index = buttons.indexOf(button);
      let next;
      if (event.key === "ArrowRight") next = (index + 1) % buttons.length;
      else if (event.key === "ArrowLeft")
        next = (index - 1 + buttons.length) % buttons.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = buttons.length - 1;
      else return;
      event.preventDefault();
      activate(buttons[next]);
      buttons[next].focus();
    });
  }
}

function bindList(root, ctx, model) {
  const table = root.querySelector(".table-wrap");
  if (returnToBusiness) {
    const link = [...root.querySelectorAll('a[href^="#businesses:"]')].find(
      (a) => a.getAttribute("href") === returnToBusiness,
    );
    returnToBusiness = undefined;
    link?.focus({ preventScroll: true });
    link?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  table?.addEventListener("click", (event) => {
    if (
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    returnToBusiness = event.target
      .closest('a[href^="#businesses:"]')
      ?.getAttribute("href");
  });
  const dialog = root.querySelector("#business-cms-wizard");
  const filters = root.querySelector("#business-cms-filter-form");
  filters?.addEventListener("change", (event) => {
    if (event.target.name === "destinationId") filters.requestSubmit();
  });
  filters?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (ctx.isCurrent?.() === false || dialog?.open) return;
    const params = new URLSearchParams(new FormData(filters));
    const target = `#businesses?${params.toString()}`;
    if (globalThis.location.hash === target) return;
    table?.remove();
    globalThis.location.hash = target;
  });

  const creation = model.creationContext;
  const currentCreation = () =>
    Boolean(
      creation &&
      ctx.isCurrent?.() === true &&
      ctx.actorHasCapability("business.read") &&
      ctx.actorHasCapability("platform.read") &&
      ctx.actorHasCapability("business.update") &&
      !ctx.supportEntityContext?.() &&
      sameBusinessCreateActor(
        creation.actor,
        businessCreateActor(ctx.currentAdminSession?.()),
      ) &&
      sameBusinessCreateScope(
        creation.scope,
        businessCreateScope(ctx, creation.scope.filterDestination),
      ),
    );
  root
    .querySelector("[data-business-cms-new]")
    ?.addEventListener("click", () => {
      if (currentCreation()) dialog?.showModal();
    });

  const form = root.querySelector("#business-cms-create-form");
  let creating = false;
  let editRevision = 0;
  const noteEdit = () => {
    editRevision += 1;
  };
  form?.addEventListener("input", noteEdit);
  form?.addEventListener("change", noteEdit);
  dialog?.addEventListener("cancel", noteEdit);
  dialog?.addEventListener("close", noteEdit);
  form?.addEventListener("submit", async (event) => {
    if (event.submitter?.value === "cancel") {
      noteEdit();
      return;
    }
    event.preventDefault();
    if (ctx.isCurrent?.() === false || creating || dialog?.open !== true)
      return;
    const result = root.querySelector("#business-cms-create-result");
    if (!currentCreation()) {
      if (result)
        result.textContent = "Destino ou acesso mudou. Reabra o cadastro.";
      return;
    }
    creating = true;
    const submit = event.submitter;
    if (submit) submit.disabled = true;

    try {
      const body = Object.fromEntries(new FormData(form));
      const initialRevision = editRevision;
      if (
        !model.creationDestinations.some(
          (item) => item.id === body.destinationId,
        )
      )
        throw Error("Selecione um destino ativo e autorizado neste contexto.");
      if (result) result.textContent = "Verificando destino e acesso…";
      const [registry, session] = await Promise.all([
        ctx.api("/destinations", { cache: "no-store" }),
        ctx.api("/session", { cache: "no-store" }),
      ]).catch(() => {
        throw Error(
          "Não foi possível reconfirmar o destino e o acesso. Reabra o cadastro.",
        );
      });
      if (ctx.isCurrent?.() === false) return;
      const currentBody = Object.fromEntries(new FormData(form));
      if (
        root.querySelector("#business-cms-create-form") !== form ||
        dialog?.open !== true ||
        initialRevision !== editRevision ||
        Object.keys(body).length !== Object.keys(currentBody).length ||
        Object.keys(body).some((key) => body[key] !== currentBody[key])
      )
        throw Error(
          "O cadastro mudou durante a verificação. Revise e envie novamente.",
        );
      if (
        !currentCreation() ||
        !sameBusinessCreateActor(
          creation.actor,
          businessCreateActor(session),
        ) ||
        !businessCreationChoices(
          businessRegistryChoices(registry),
          creation.scope,
        ).some((item) => item.id === body.destinationId)
      )
        throw Error("Destino ou acesso mudou. Reabra o cadastro.");
      if (result) result.textContent = "Criando draft…";
      const response = await ctx.api(businessCmsContract.create, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (ctx.isCurrent?.() === false) return;
      const businessId =
        response.businessId ?? response.data?.businessId ?? response.data?.id;
      if (result) result.textContent = "Draft criado.";
      if (businessId) {
        globalThis.location.hash = `businesses:${encodeURIComponent(businessId)}`;
      }
    } catch (error) {
      if (ctx.isCurrent?.() === false) return;
      if (result)
        result.textContent =
          error.body?.error ?? error.message ?? "Falha ao criar empresa.";
    } finally {
      creating = false;
      if (ctx.isCurrent?.() !== false && submit) submit.disabled = false;
    }
  });
}

function setCatalogEditingMode(form, editing) {
  for (const name of ["status", "available"]) {
    if (form.elements[name]) form.elements[name].disabled = !editing;
  }
  const heading = form.querySelector("h3");
  if (heading) {
    heading.dataset.createLabel ??= heading.textContent;
    heading.textContent = editing
      ? "Editar item existente"
      : heading.dataset.createLabel;
  }
}

function bindDetail(root, ctx, detail) {
  bindTabs(root);

  const catalog = detail.catalog ?? {};
  const products = safeArray(catalog.products);
  const offers = safeArray(catalog.offers);
  const menus = safeArray(catalog.menus);
  const menuCategories = safeArray(catalog.categories);
  const menuItems = safeArray(catalog.items);

  const locationForm = root.querySelector("#business-cms-location-form");
  const locationResult = root.querySelector("#business-cms-location-result");
  root
    .querySelector("[data-business-cms-position]")
    ?.addEventListener("click", () => {
      if (!globalThis.navigator?.geolocation) {
        locationResult.textContent =
          "Posição atual indisponível neste dispositivo.";
        return;
      }
      locationResult.textContent = "Obtendo posição atual…";
      globalThis.navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          locationForm.elements.latitude.value = String(coords.latitude);
          locationForm.elements.longitude.value = String(coords.longitude);
          locationResult.textContent =
            "Posição preenchida. Confirme antes de salvar.";
        },
        () => {
          locationResult.textContent =
            "Posição indisponível. Informe as coordenadas manualmente.";
        },
        { enableHighAccuracy: true, timeout: 10000 },
      );
    });
  locationForm?.addEventListener("submit", async (event) => {
    if (ctx.isCurrent?.() === false) return;
    event.preventDefault();
    try {
      const body = Object.fromEntries(new FormData(locationForm));
      locationResult.textContent = "Confirmando localização…";
      await ctx.api(businessCmsContract.updateLocation(detail.businessId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (ctx.isCurrent?.() === false) return;
      await renderBusinessCms(ctx, detail.businessId);
      if (ctx.isCurrent?.() === false) return;
      ctx.content.querySelector('[data-business-cms-tab="location"]')?.click();
      ctx.content.querySelector("#business-cms-location-result").textContent =
        "Localização salva. Solicite revisão e publique no painel acima para atualizar o mapa.";
    } catch (error) {
      if (ctx.isCurrent?.() === false) return;
      locationResult.textContent =
        error.body?.error ?? error.message ?? "Falha ao salvar localização.";
    }
  });

  root
    .querySelector("#business-cms-profile-form")
    ?.addEventListener("submit", async (event) => {
      if (ctx.isCurrent?.() === false) return;
      event.preventDefault();
      const result = root.querySelector("#business-cms-profile-result");

      try {
        const body = Object.fromEntries(new FormData(event.currentTarget));
        body.catalogCapabilities = new FormData(event.currentTarget).getAll(
          "catalogCapabilities",
        );
        result.textContent = "Salvando…";
        await ctx.api(businessCmsContract.updateProfile(detail.businessId), {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (ctx.isCurrent?.() === false) return;
        await renderBusinessCms(ctx, detail.businessId);
        if (ctx.isCurrent?.() === false) return;
        ctx.content.querySelector('[data-business-cms-tab="profile"]')?.click();
        ctx.content.querySelector("#business-cms-profile-result").textContent =
          "Perfil salvo. Solicite revisão e publique no painel acima para atualizar o mapa.";
      } catch (error) {
        if (ctx.isCurrent?.() === false) return;
        result.textContent =
          error.body?.error ?? error.message ?? "Falha ao salvar perfil.";
      }
    });

  const mediaResult = root.querySelector("#business-cms-media-result");
  const mediaForm = root.querySelector("#business-cms-media-form");
  mediaForm?.addEventListener("submit", async (event) => {
    if (ctx.isCurrent?.() === false) return;
    event.preventDefault();
    const file = mediaForm.elements.file?.files?.[0];
    if (!file) return;
    try {
      mediaResult.textContent = "Preparando imagem…";
      const dimensions = await imageDimensions(file);
      if (ctx.isCurrent?.() === false) return;
      const dataBase64 = await fileAsBase64(file);
      if (ctx.isCurrent?.() === false) return;
      const body = {
        fileName: file.name,
        mimeType: file.type,
        width: dimensions.width,
        height: dimensions.height,
        alt: mediaForm.elements.alt.value,
        role: mediaForm.elements.role.value,
        published: mediaForm.elements.published.checked,
        dataBase64,
      };
      mediaResult.textContent = "Enviando imagem…";
      await ctx.api(businessCmsContract.media(detail.businessId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (ctx.isCurrent?.() === false) return;
      await renderBusinessCms(ctx, detail.businessId);
      if (ctx.isCurrent?.() === false) return;
      ctx.content.querySelector('[data-business-cms-tab="media"]')?.click();
      ctx.content.querySelector("#business-cms-media-result").textContent =
        "Imagem salva na revisão editável.";
    } catch (error) {
      if (ctx.isCurrent?.() === false) return;
      mediaResult.textContent =
        error.body?.error ?? error.message ?? "Falha ao enviar imagem.";
    }
  });

  async function updateMedia(mediaId, body, successMessage) {
    const result = root.querySelector("#business-cms-media-result");
    try {
      if (result) result.textContent = "Salvando mídia…";
      await ctx.api(
        businessCmsContract.mediaEntry(detail.businessId, mediaId),
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (ctx.isCurrent?.() === false) return;
      await renderBusinessCms(ctx, detail.businessId);
      if (ctx.isCurrent?.() === false) return;
      ctx.content.querySelector('[data-business-cms-tab="media"]')?.click();
      const next = ctx.content.querySelector("#business-cms-media-result");
      if (next) next.textContent = successMessage;
    } catch (error) {
      if (ctx.isCurrent?.() === false) return;
      if (result)
        result.textContent =
          error.body?.error ?? error.message ?? "Falha ao salvar mídia.";
    }
  }

  for (const button of root.querySelectorAll("[data-media-alt]")) {
    button.addEventListener("click", () => {
      const current = button.dataset.mediaCurrentAlt ?? "";
      const next = globalThis.prompt?.("Texto alternativo da imagem", current);
      if (next == null || next === current) return;
      void updateMedia(
        button.dataset.mediaId,
        { alt: next },
        "Texto alternativo atualizado.",
      );
    });
  }

  for (const button of root.querySelectorAll("[data-media-role]")) {
    button.addEventListener("click", () =>
      updateMedia(
        button.dataset.mediaId,
        { role: button.dataset.mediaRole },
        "Função da mídia atualizada.",
      ),
    );
  }
  for (const button of root.querySelectorAll("[data-media-publish]")) {
    button.addEventListener("click", () =>
      updateMedia(
        button.dataset.mediaId,
        { published: button.dataset.mediaPublish === "true" },
        "Elegibilidade para a próxima publicação atualizada.",
      ),
    );
  }
  for (const button of root.querySelectorAll("[data-media-delete]")) {
    button.addEventListener("click", async () => {
      if (ctx.isCurrent?.() === false) return;
      const result = root.querySelector("#business-cms-media-result");
      try {
        if (result) result.textContent = "Excluindo mídia…";
        await ctx.api(
          businessCmsContract.mediaEntry(
            detail.businessId,
            button.dataset.mediaId,
          ),
          { method: "DELETE" },
        );
        if (ctx.isCurrent?.() === false) return;
        await renderBusinessCms(ctx, detail.businessId);
        if (ctx.isCurrent?.() === false) return;
        ctx.content.querySelector('[data-business-cms-tab="media"]')?.click();
      } catch (error) {
        if (ctx.isCurrent?.() === false) return;
        if (result)
          result.textContent =
            error.body?.error ?? error.message ?? "Falha ao excluir mídia.";
      }
    });
  }
  for (const button of root.querySelectorAll("[data-media-move]")) {
    button.addEventListener("click", async () => {
      if (ctx.isCurrent?.() === false) return;
      const direction = button.dataset.mediaMove;
      if (!direction) return;
      const ids = safeArray(detail.media?.assets).map((entry) =>
        String(entry.mediaId),
      );
      const index = ids.indexOf(String(button.dataset.mediaId));
      const target = direction === "up" ? index - 1 : index + 1;
      if (index < 0 || target < 0 || target >= ids.length) return;
      [ids[index], ids[target]] = [ids[target], ids[index]];
      const result = root.querySelector("#business-cms-media-result");
      try {
        if (result) result.textContent = "Reordenando mídia…";
        await ctx.api(businessCmsContract.mediaOrder(detail.businessId), {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderedMediaIds: ids }),
        });
        if (ctx.isCurrent?.() === false) return;
        await renderBusinessCms(ctx, detail.businessId);
        if (ctx.isCurrent?.() === false) return;
        ctx.content.querySelector('[data-business-cms-tab="media"]')?.click();
      } catch (error) {
        if (ctx.isCurrent?.() === false) return;
        if (result)
          result.textContent =
            error.body?.error ?? error.message ?? "Falha ao reordenar mídia.";
      }
    });
  }

  const catalogEntries = Object.freeze({
    product: products,
    offer: offers,
    menu: menus,
    "menu-category": menuCategories,
    "menu-item": menuItems,
  });

  for (const form of root.querySelectorAll("[data-business-catalog-kind]")) {
    form.addEventListener("reset", () => {
      delete form.dataset.catalogEntryId;
      setCatalogEditingMode(form, false);
    });
    form.addEventListener("submit", async (event) => {
      if (ctx.isCurrent?.() === false) return;
      event.preventDefault();
      const result = root.querySelector("#business-cms-catalog-result");
      const kind = form.dataset.businessCatalogKind;
      const body = Object.fromEntries(new FormData(form));
      if ("price" in body) {
        const normalized = String(body.price).replace(",", ".").trim();
        const amount = Number(normalized);
        if (!Number.isFinite(amount) || amount < 0) {
          result.textContent = "Preço inválido.";
          return;
        }
        body.minorUnits = Math.round(amount * 100);
        body.currency = "BRL";
        delete body.price;
      }
      if (kind === "menu-item") {
        body.available = body.available === "true";
      }
      const entryId = form.dataset.catalogEntryId;
      try {
        result.textContent = "Salvando catálogo…";
        await ctx.api(
          entryId
            ? businessCmsContract.catalogEntry(detail.businessId, kind, entryId)
            : businessCmsContract.catalogDraft(detail.businessId, kind),
          {
            method: entryId ? "PUT" : "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        if (ctx.isCurrent?.() === false) return;
        await renderBusinessCms(ctx, detail.businessId);
        if (ctx.isCurrent?.() === false) return;
        ctx.content.querySelector('[data-business-cms-tab="catalog"]')?.click();
        ctx.content.querySelector("#business-cms-catalog-result").textContent =
          entryId
            ? "Catálogo salvo como revisão editável; solicite revisão e publique para alterar o público."
            : kind === "menu-category"
              ? "Catálogo salvo como revisão editável. Categoria criada; revise os itens disponíveis e publique a empresa quando estiver pronta."
              : "Catálogo salvo como revisão editável. Novo item criado em rascunho ou indisponível. Clique em Editar para ativá-lo; depois solicite revisão e publique a empresa.";
      } catch (error) {
        if (ctx.isCurrent?.() === false) return;
        result.textContent =
          error.body?.error ?? error.message ?? "Falha ao salvar catálogo.";
      }
    });
  }

  for (const button of root.querySelectorAll("[data-business-catalog-edit]")) {
    button.addEventListener("click", () => {
      const kind = button.dataset.businessCatalogEdit;
      const entryId = button.dataset.catalogEntryId;
      const entry = safeArray(catalogEntries[kind]).find(
        (candidate) => String(candidate.id) === String(entryId),
      );
      const form = root.querySelector(`[data-business-catalog-kind="${kind}"]`);
      if (!entry || !form) return;
      form.dataset.catalogEntryId = entryId;
      setCatalogEditingMode(form, true);
      const set = (name, value) => {
        if (form.elements[name]) form.elements[name].value = value ?? "";
      };
      set("name", entry.name);
      set("description", entry.description);
      set("status", entry.status);
      set("tags", safeArray(entry.tags).join(", "));
      set("productId", entry.productId);
      set(
        "price",
        entry.price?.minorUnits == null
          ? ""
          : (entry.price.minorUnits / 100).toFixed(2),
      );
      set("capacity", entry.capacity);
      set("menuId", entry.menuId);
      set("categoryId", entry.categoryId);
      set("sortOrder", entry.sortOrder);
      set("allergens", safeArray(entry.allergens).join(", "));
      set("mediaId", entry.mediaId);
      set("fallbackMediaId", entry.fallbackMediaId);
      if (form.elements.available) {
        form.elements.available.checked = Boolean(entry.available);
      }
      form.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }

  for (const button of root.querySelectorAll("[data-business-publication]")) {
    button.addEventListener("click", async () => {
      if (ctx.isCurrent?.() === false) return;
      const result = root.querySelector("#business-cms-publication-result");

      try {
        result.textContent = "Validando publicação…";
        await ctx.api(businessCmsContract.publish(detail.businessId), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: button.dataset.businessPublication,
            expectedRevision: detail.publication.editableRevision,
          }),
        });
        if (ctx.isCurrent?.() === false) return;
        await renderBusinessCms(ctx, detail.businessId);
        if (ctx.isCurrent?.() === false) return;
        const publishedResult = ctx.content.querySelector(
          "#business-cms-publication-result",
        );
        publishedResult.textContent =
          button.dataset.businessPublication === "publish"
            ? "Revisão publicada no mapa."
            : "Revisão solicitada. Agora clique em Publicar revisão para atualizar o mapa.";
      } catch (error) {
        if (ctx.isCurrent?.() === false) return;
        result.textContent =
          error.body?.error ?? error.message ?? "Publicação bloqueada.";
      }
    });
  }
}

export async function renderBusinessCms(
  ctx,
  businessId,
  { legacyRender } = {},
) {
  if (ctx.isCurrent?.() === false) return;
  const hash = globalThis.location?.hash ?? "";
  const query = hash.includes("?")
    ? new URLSearchParams(hash.slice(hash.indexOf("?") + 1))
    : null;
  const suffix = query ? businessListSuffix(query) : "";
  const explicit =
    query && [...query.keys()].some((key) => key.startsWith("cc"));
  let canMutate;
  try {
    const contextual = businessId ? ctx.contextualRoute?.(businessId) : null;
    if (
      explicit &&
      (!contextual || hash.indexOf("?") !== hash.lastIndexOf("?"))
    )
      throw Error("PORTAL_CONTEXT_INVALID");
    if (ctx.isCurrent?.() === false) return;
    canMutate = ctx.actorHasCapability("business.update");
    if (contextual)
      return await renderScopedBusiness(ctx, businessId, contextual, suffix);
  } catch (error) {
    if (!explicit) throw error;
    if (ctx.isCurrent?.() === false) return;
    ctx.content.innerHTML = `
      <section class="card empty" role="alert">
        <strong>Não foi possível carregar este módulo</strong>
        <p>Não foi possível confirmar o acesso à ficha desta unidade. Confira a empresa e o destino ou tente novamente.</p>
        <a href="#businesses${ctx.escapeHtml(suffix)}">← Empresas</a>
      </section>`;
    return false;
  }

  const destinationIds = !businessId
    ? (query?.getAll("destinationId") ?? [])
    : [];
  if (destinationIds.length > 1) throw Error("INVALID_DESTINATION_FILTER");
  const destinationId = destinationIds[0] ?? "";
  if (!businessId && !ctx.actorHasCapability("business.read"))
    throw Error("BUSINESS_DIRECTORY_SCOPE_MISMATCH");
  if (!destinationId && businessCmsRuntimeUnavailable && legacyRender) {
    await legacyRender(businessId);
    if (ctx.isCurrent?.() === false) return;
    return false;
  }

  if (!businessId) {
    const hashQuery = hash.includes("?")
      ? hash.slice(hash.indexOf("?") + 1)
      : "";
    const query = hashQuery ? `?${hashQuery}` : "";
    let filterDestinations = [];
    const creator = businessCreateActor(ctx.currentAdminSession?.());
    const creationScope = businessCreateScope(ctx, destinationId);
    const canListDestinations = () =>
      ctx.actorHasCapability("business.read") &&
      ctx.actorHasCapability("platform.read") &&
      !ctx.supportEntityContext?.();
    const requestedRegistry = canListDestinations();
    const canReadList = () =>
      ctx.actorHasCapability("business.read") &&
      (!requestedRegistry || canListDestinations());
    let registryUnavailable = !requestedRegistry;
    if (requestedRegistry) {
      let registry;
      try {
        registry = await ctx.api("/destinations", { cache: "no-store" });
      } catch (error) {
        if (ctx.isCurrent?.() === false) return;
        if (
          destinationId ||
          error?.name === "AbortError" ||
          error?.status === 401 ||
          error?.message === "AUTH_REQUIRED"
        )
          throw error;
      }
      if (ctx.isCurrent?.() === false) return;
      if (!canReadList()) throw Error("DESTINATION_REGISTRY_UNAVAILABLE");
      // Administrative read includes suspended destinations, creation does not.
      const entries = businessRegistryChoices(registry);
      registryUnavailable = entries === null;
      filterDestinations = entries ?? [];
    }
    if (
      destinationId &&
      (registryUnavailable ||
        !filterDestinations.some((item) => item.id === destinationId))
    )
      throw Error("DESTINATION_FILTER_UNAVAILABLE");

    try {
      const model = await ctx.api(`${businessCmsContract.list}${query}`);
      if (ctx.isCurrent?.() === false) return;
      if (
        !canReadList() ||
        !Array.isArray(model?.businesses) ||
        (model.filters?.destinationId ?? "") !== destinationId ||
        (destinationId &&
          model.businesses.some(
            (entry) => entry?.destinationId !== destinationId,
          ))
      )
        throw Error("BUSINESS_DIRECTORY_SCOPE_MISMATCH");
      businessCmsRuntimeUnavailable = false;
      const creationDestinations = businessCreationChoices(
        filterDestinations,
        creationScope,
      );
      const canCreate =
        canMutate &&
        ctx.actorHasCapability("business.update") &&
        !registryUnavailable &&
        creationDestinations.length > 0 &&
        sameBusinessCreateActor(
          creator,
          businessCreateActor(ctx.currentAdminSession?.()),
        ) &&
        sameBusinessCreateScope(
          creationScope,
          businessCreateScope(ctx, destinationId),
        );
      const viewModel = {
        ...model,
        filterDestinations,
        registryUnavailable,
        creationDestinations,
        noActiveCreationDestination:
          canMutate &&
          !registryUnavailable &&
          creationDestinations.length === 0,
        creationContext: canCreate
          ? { actor: creator, scope: creationScope }
          : null,
      };
      ctx.content.innerHTML = listMarkup(
        viewModel,
        ctx.escapeHtml,
        canCreate,
        (entry) => ctx.contextualLink?.(entry, hashQuery),
        suffix,
        ctx.actorHasCapability("business.read"),
      );
      bindList(ctx.content, ctx, viewModel);
      return true;
    } catch (error) {
      if (ctx.isCurrent?.() === false) return;
      if (
        !canReadList() ||
        error?.status === 401 ||
        error?.status === 403 ||
        error?.name === "AbortError"
      )
        throw error;
      if (!destinationId && isCmsContractUnavailable(error) && legacyRender) {
        if (error?.body?.error === "PLACE_PLATFORM_UNAVAILABLE") {
          businessCmsRuntimeUnavailable = true;
        }
        await legacyRender();
        if (ctx.isCurrent?.() === false) return;
        const callout = document.createElement("div");
        callout.className = "callout";
        callout.innerHTML =
          "<strong>Business CMS aguardando composição:</strong> o diretório legado permanece disponível até o adapter canônico de Business/Place ser integrado.";
        ctx.content.prepend(callout);
        return false;
      }
      throw error;
    }
  }

  try {
    const detail = await ctx.api(businessCmsContract.detail(businessId));
    if (ctx.isCurrent?.() === false) return;
    businessCmsRuntimeUnavailable = false;
    ctx.content.innerHTML =
      (ctx.supportEntityContext?.() ?? "") +
      '<p class="callout">Empresa global — esta administração não representa a ficha de uma unidade selecionada.</p>' +
      detailTabs(detail, ctx.escapeHtml, canMutate);
    const back = ctx.content.querySelector(".business-cms-detail-heading a");
    if (back) back.href = "#businesses" + suffix;
    bindDetail(ctx.content, ctx, detail);
    return true;
  } catch (error) {
    if (ctx.isCurrent?.() === false) return;
    if (isCmsContractUnavailable(error) && legacyRender) {
      if (error?.body?.error === "PLACE_PLATFORM_UNAVAILABLE") {
        businessCmsRuntimeUnavailable = true;
      }
      await legacyRender(businessId);
      if (ctx.isCurrent?.() === false) return;
      const callout = document.createElement("div");
      callout.className = "callout";
      callout.innerHTML =
        "<strong>Modo compatibilidade:</strong> a visão 360º atual foi mantida porque o adapter canônico do Business CMS ainda não está composto.";
      ctx.content.prepend(callout);
      return false;
    }
    throw error;
  }
}

function osmOwner(session, operator) {
  const actor = businessCreateActor(session);
  return (
    actor?.role === "PLATFORM_OWNER" &&
    actor.id === operator &&
    ["content.manage", "system.manage"].every((cap) =>
      session.actor.capabilities.includes(cap),
    )
  );
}

function osmDocument(doc, destinationId, id, binding) {
  // Preserve the exact Content tag. Only the link command uses a lower-case key.
  const rawLocale = doc?.locale;
  if (typeof rawLocale !== "string" || rawLocale.length > 40) return null;
  let locale;
  try {
    const [canonical] = Intl.getCanonicalLocales(rawLocale);
    locale = canonical.toLowerCase();
    if (rawLocale !== canonical && rawLocale !== locale) return null;
  } catch {
    return null;
  }
  const positive = (n) => Number.isSafeInteger(n) && n > 0;
  if (
    !doc ||
    doc.id !== id ||
    doc.destinationId !== destinationId ||
    doc.kind !== "place" ||
    doc.status !== "published" ||
    doc.archivedAt != null ||
    typeof doc.publishedAt !== "string" ||
    !(Date.parse(doc.publishedAt) <= Date.now()) ||
    typeof id !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(id) ||
    !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale) ||
    typeof doc.sourceReference !== "string" ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(doc.sourceReference) ||
    !positive(doc.version) ||
    !positive(doc.fields?.osmVersion) ||
    typeof doc.fields.title !== "string" ||
    !doc.fields.title.trim() ||
    (binding &&
      (binding.documentId !== id ||
        binding.sourceReference !== doc.sourceReference ||
        binding.locale !== locale))
  )
    return null;
  return {
    documentId: id,
    sourceReference: doc.sourceReference,
    rawLocale,
    locale,
    editorialRevision: doc.version,
    osmVersion: doc.fields.osmVersion,
    title: doc.fields.title.trim(),
  };
}

// This panel only uses the dedicated owner command. Legacy CMS mutations stay disabled.
function mountOsmBinding(ctx, c, operator, path) {
  const root = ctx.content.querySelector(
    '[data-business-cms-panel="publication"]',
  );
  const allowed = () =>
    ctx.isCurrent?.() === true &&
    osmOwner(ctx.currentAdminSession?.(), operator);
  if (!root || !allowed()) return;
  const box = document.createElement("details"),
    esc = ctx.escapeHtml;
  box.className = "card section-card";
  box.dataset.osmBinding = "";
  box.innerHTML = `<summary class="secondary-button nav-root">Vínculo no mapa</summary>
 <p class="module-row"><span>Empresa <strong>${esc(c.id)}</strong> · Unidade ${esc(c.placeId)} · ${esc(c.destinationId)}</span></p>
 <p>O ponto do OpenStreetMap é uma referência geográfica. Vinculá-lo não cria empresa, oferta ou reserva.</p>
 <p role="status" aria-live="polite"></p>
 <div data-osm-state></div>
 <form class="form-grid"><label>Confirme sua senha de proprietário<input size="1" type="password" autocomplete="current-password" required></label>
 <button type="submit" class="secondary-button nav-root">Consultar vínculo</button></form>`;
  root.append(box);
  const find = (selector) => box.querySelector(selector);
  const status = find('[role="status"]'),
    body = find("[data-osm-state]"),
    auth = find("form");
  const current = () => box.isConnected && allowed();
  const post = (route, value) =>
    ctx.api(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    });
  const read = async () => {
    const r = await ctx.api(path, {
      cache: "no-store",
      headers: { "X-CC-OSM-Link": "inspect" },
    });
    const state = r?.osmLink;
    if (
      r?.businessId !== c.id ||
      r.placeId !== c.placeId ||
      r.destinationId !== c.destinationId ||
      !Number.isSafeInteger(state?.linkRevision) ||
      state.linkRevision < 0 ||
      (state.linkRevision === 0
        ? state.binding !== null
        : typeof state.binding?.active !== "boolean")
    )
      throw Error("OSM_SCOPE");
    return state;
  };
  const describe = (p) =>
    `${esc(p.documentId)} · ${esc(p.rawLocale ?? p.locale)} · revisão ${esc(p.editorialRevision)}<br>${esc(p.sourceReference)} · v${esc(p.osmVersion)} · unidade r${esc(p.publishedRevision)} (${esc(p.publishedRevisionId)})`;
  const reset = (e, submitted = false) => {
    if (!current()) return;
    status.textContent =
      e.status === 409
        ? "Revisão alterada. Consulte de novo antes de decidir."
        : submitted
          ? "Operação sem confirmação. Consulte o vínculo antes de qualquer nova ação."
          : e.status === 503
            ? "Consulta indisponível. Nenhuma alteração enviada."
            : "Não foi possível validar o acesso ou a publicação. Consulte de novo.";
    body.replaceChildren();
    auth.hidden = false;
  };
  let busy = false;
  const show = ({ linkRevision, binding, published, writable }, message) => {
    status.textContent = message;
    const category = {
      restaurants: "Restaurante",
      hotels: "Hospedagem",
      beaches: "Praia",
    }[published?.category];
    const outdated =
      binding?.active &&
      (!published ||
        binding.publishedRevision !== published.publishedRevision ||
        binding.publishedRevisionId !== published.publishedRevisionId);
    body.innerHTML = `<p><strong>${binding ? (binding.active ? (outdated ? "Vínculo fora da revisão publicada" : "Vinculado") : "Revogado") : "Sem vínculo"}</strong> · revisão ${linkRevision}</p>
    ${binding ? `<p class="module-row"><span>${describe(binding)}</span></p>` : ""}
    <p class="module-row"><span>${published ? `${esc(published.name)} · ${esc(category ?? "")} · unidade r${esc(published.publishedRevision)} (${esc(published.publishedRevisionId)})` : "Sem publicação elegível para vincular."}</span></p>`;
    if (writable !== true || (!published && !binding?.active)) {
      if (writable !== true)
        status.textContent =
          "Somente consulta. Gravação com auditoria indisponível.";
      auth.hidden = false;
      return;
    }
    body.insertAdjacentHTML(
      "beforeend",
      `
    ${
      published
        ? `<form data-osm-check class="form-grid"><label>ID do documento publicado em Conteúdo<input size="1" required minlength="2" maxlength="160" pattern="[A-Za-z0-9][A-Za-z0-9:_\\-]{1,159}" value="${esc(binding?.documentId ?? "")}" ${binding ? "readonly" : ""}></label>
    <button class="secondary-button nav-root">Conferir publicação</button></form>`
        : ""
    }
    ${binding?.active ? '<button type="button" class="secondary-button nav-root" data-osm-revoke>Revisar revogação</button>' : ""}
    <div data-osm-confirm></div>`,
    );
    const panel = find("[data-osm-confirm]");
    const fetchDoc = async (id) =>
      osmDocument(
        (
          await ctx.api("/content/" + encodeURIComponent(id), {
            cache: "no-store",
          })
        ).data,
        c.destinationId,
        id,
        binding,
      );
    function confirm(doc) {
      const verify = !!doc;
      const target = verify
        ? {
            ...doc,
            publishedRevision: published.publishedRevision,
            publishedRevisionId: published.publishedRevisionId,
          }
        : binding;
      const label = verify
        ? binding?.active
          ? "Revalidar vínculo"
          : "Vincular publicação"
        : "Revogar vínculo";
      panel.innerHTML = `<form class="module-list"><div class="module-row"><span><strong>${verify ? esc(doc.title) : "Remover a associação do mapa"}</strong><br>${describe(target)}</span></div>
      <div class="form-grid"><label>Motivo<textarea cols="1" required minlength="8" maxlength="240" placeholder="Descreva o motivo em pelo menos 8 caracteres"></textarea></label></div>
      <label class="module-row nav-root"><input type="checkbox" required><span>Conferi a unidade, o documento e a ação.</span></label>
      <button class="primary-button nav-root">${label}</button></form>`;
      panel.querySelector("form").onsubmit = async (event) => {
        event.preventDefault();
        if (busy || !current()) return;
        const reason = panel
          .querySelector("textarea")
          .value.replace(/\s+/gu, " ")
          .trim();
        if (reason.length < 8) {
          status.textContent = "Informe um motivo com pelo menos 8 caracteres.";
          return;
        }
        busy = true;
        let submitted = false;
        try {
          for (const control of body.querySelectorAll("button,input,textarea"))
            control.disabled = true;
          status.textContent = "Conferindo as revisões…";
          const active = () => current() && event.target.isConnected;
          const granted = await ctx.portalGrant(c);
          if (!active()) return;
          if (
            granted?.operatorId !== operator ||
            !granted.tabs.includes("publication")
          )
            throw Error("OSM_SCOPE");
          if (
            verify &&
            JSON.stringify(await fetchDoc(doc.documentId)) !==
              JSON.stringify(doc)
          )
            throw Object.assign(Error("STALE"), { status: 409 });
          if (!active()) return;
          const identity = ["documentId", "sourceReference", "locale"];
          const pins = [
            ...identity,
            "publishedRevision",
            "publishedRevisionId",
            "osmVersion",
            "editorialRevision",
          ];
          const fields = Object.fromEntries(
            (verify ? pins : identity).map((k) => [k, target[k]]),
          );
          body.replaceChildren();
          submitted = true;
          const result = await post("/businesses/osm-link", {
            mode: verify ? "verify" : "revoke",
            businessId: c.id,
            placeId: c.placeId,
            destinationId: c.destinationId,
            reason,
            expectedRevision: linkRevision,
            ...fields,
          });
          if (!current()) return;
          const actual = await read();
          if (!current()) return;
          if (
            result?.linkRevision !== actual.linkRevision ||
            ![linkRevision, linkRevision + 1].includes(actual.linkRevision) ||
            actual.binding?.active !== verify ||
            !pins.every((k) => actual.binding[k] === target[k])
          )
            throw Error("OSM_READBACK");
          show(
            actual,
            verify
              ? "Vínculo conferido no servidor."
              : "Revogação conferida no servidor.",
          );
        } catch (e) {
          reset(e, submitted);
        } finally {
          busy = false;
        }
      };
    }
    const check = find("[data-osm-check]");
    if (check) {
      check.oninput = () => panel.replaceChildren();
      check.onsubmit = async (event) => {
        event.preventDefault();
        if (busy || !current()) return;
        busy = true;
        panel.replaceChildren();
        const input = check.querySelector("input"),
          id = input.value;
        try {
          const doc = await fetchDoc(id);
          if (!current() || input.value !== id) return;
          status.textContent = doc
            ? "Confira os dados antes de confirmar."
            : "Documento sem publicação OSM compatível neste destino.";
          if (doc) confirm(doc);
        } catch {
          if (current())
            status.textContent =
              "Publicação indisponível. Nenhuma alteração enviada.";
        } finally {
          busy = false;
        }
      };
    }
    const revoke = find("[data-osm-revoke]");
    if (revoke)
      revoke.onclick = () => {
        if (!busy && current()) confirm(null);
      };
  };
  auth.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || !current()) return;
    const input = auth.querySelector("input");
    busy = true;
    auth.hidden = true;
    body.replaceChildren();
    status.textContent = "Validando acesso…";
    try {
      const pending = post("/step-up", { password: input.value });
      input.value = "";
      await pending;
      if (current()) {
        const state = await read();
        if (current()) show(state, "Consulta concluída.");
      }
    } catch (e) {
      reset(e);
    } finally {
      input.value = "";
      busy = false;
    }
  };
}

// Explicit place selection never uses global CMS or legacy fallback.
async function renderScopedBusiness(ctx, businessId, contextual, suffix) {
  const c = {
    kind: "business",
    id: businessId,
    placeId: contextual.placeId,
    destinationId: contextual.placeDestinationId,
  };
  const before = await ctx.portalGrant?.(c);
  if (ctx.isCurrent?.() === false) return;
  if (!before?.tabs?.includes(contextual.tab))
    throw Error("PORTAL_ACCESS_DENIED");
  const query = new URLSearchParams({
    placeId: c.placeId,
    destinationId: c.destinationId,
  });
  const detail = await ctx.api(
    businessCmsContract.detail(businessId) + "?" + query.toString(),
    { cache: "no-store" },
  );
  if (ctx.isCurrent?.() === false) return;
  if (
    detail?.businessId !== c.id ||
    detail.placeId !== c.placeId ||
    detail.destinationId !== c.destinationId
  )
    throw Error("PORTAL_IDENTITY_MISMATCH");
  const after = await ctx.portalGrant?.(c);
  if (ctx.isCurrent?.() === false) return;
  if (
    !after ||
    before.operatorId !== after.operatorId ||
    JSON.stringify(before.tabs) !== JSON.stringify(after.tabs)
  )
    throw Error("PORTAL_ACCESS_DENIED");
  ctx.content.innerHTML = detailTabs(detail, ctx.escapeHtml, false, after.tabs);
  // Do not attach the legacy mutation handlers to a scoped read-only projection.
  for (const control of ctx.content.querySelectorAll(
    "input,textarea,select,button:not([data-business-cms-tab])",
  ))
    control.disabled = true;
  for (const form of ctx.content.querySelectorAll("form"))
    form.addEventListener("submit", (e) => e.preventDefault());
  const back = ctx.content.querySelector(".business-cms-detail-heading a");
  if (back)
    back.href =
      "#businesses" +
      (contextual.filterQuery ? "?" + contextual.filterQuery : "");
  const showAction = (tab) => {
    if (ctx.isCurrent?.() === false) return;
    ctx.content.querySelector('[aria-label="Acesso ao painel"]')?.remove();
    ctx.content.querySelector("[data-osm-binding]")?.remove();
    if (tab === "publication" && after.tabs.includes(tab))
      mountOsmBinding(
        ctx,
        c,
        after.operatorId,
        businessCmsContract.detail(businessId) + "?" + query.toString(),
      );
    ctx.appendBusinessPortal?.({ ...contextual, tab }, detail);
  };
  bindTabs(ctx.content, showAction);
  ctx.content
    .querySelector('[data-business-cms-tab="' + contextual.tab + '"]')
    ?.click();
  return true;
}
