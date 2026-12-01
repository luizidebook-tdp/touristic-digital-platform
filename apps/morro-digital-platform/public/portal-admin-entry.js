// Administrative mode preserves the operator and uses only scoped Admin API reads.
const ROOT = "/apps/morro-digital-platform/public/";
const CC = "/apps/control-center/public/index.html";
const paths = Object.freeze({
  business: ROOT + "business-dashboard.html",
  affiliate: ROOT + "affiliate-portal.html",
});
const idPatterns = Object.freeze({
  business: /^[a-z0-9][a-z0-9_-]{1,79}$/u,
  affiliate: /^aff_[A-Za-z0-9._:-]{8,116}$/u,
  place: /^[a-z0-9][a-z0-9_-]{0,159}$/u,
  destination: /^(?=.{1,120}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u,
});
const roles = new Set([
  "PLATFORM_OWNER",
  "PLATFORM_ADMIN",
  "SUPPORT",
  "AUDITOR",
]);
function valid(kind, value) {
  return typeof value === "string" && idPatterns[kind]?.test(value) === true;
}
function requireId(kind, value) {
  if (!valid(kind, value)) throw Error("PORTAL_CONTEXT_INVALID");
  return value;
}
function context(kind, id, placeId, destinationId) {
  requireId(kind, id);
  if (kind === "business") requireId("place", placeId);
  else if (placeId !== null) throw Error("PORTAL_CONTEXT_INVALID");
  requireId("destination", destinationId);
  return Object.freeze({ kind, id, placeId, destinationId });
}
function validateReturnHash(c, hash) {
  if (
    typeof hash !== "string" ||
    hash.length > 2048 ||
    /[\u0000-\u001f\u007f]/u.test(hash)
  )
    throw Error("PORTAL_RETURN_INVALID");
  const prefix =
    "#" +
    (c.kind === "business" ? "businesses" : "affiliates") +
    ":" +
    c.id +
    "?";
  if (!hash.startsWith(prefix)) throw Error("PORTAL_RETURN_INVALID");
  const q = new URLSearchParams(hash.slice(prefix.length));
  const keys =
    c.kind === "business"
      ? [
          "ccScope",
          "ccDestination",
          "ccPlace",
          "ccPlaceDestination",
          "ccTab",
          "query",
          "destinationId",
          "categoryId",
          "publicationState",
          "locationStatus",
        ]
      : ["ccScope", "query"];
  if (
    [...q.keys()].some((k) => !keys.includes(k) || q.getAll(k).length !== 1) ||
    !(
      (q.get("ccScope") === "global" && !q.has("ccDestination")) ||
      (c.kind === "business" &&
        q.get("ccScope") === "destination" &&
        q.get("ccDestination") === c.destinationId)
    )
  )
    throw Error("PORTAL_RETURN_INVALID");
  if (
    c.kind === "business" &&
    (q.get("ccPlace") !== c.placeId ||
      q.get("ccPlaceDestination") !== c.destinationId ||
      (q.has("ccTab") &&
        ![
          "overview",
          "profile",
          "location",
          "media",
          "catalog",
          "actions",
          "preview",
          "team",
          "audit",
          "publication",
        ].includes(q.get("ccTab"))))
  )
    throw Error("PORTAL_RETURN_INVALID");
  if (q.has("destinationId") && q.get("destinationId") !== c.destinationId)
    throw Error("PORTAL_RETURN_INVALID");
  return prefix + q.toString();
}
export function administrativePortalLink(c) {
  const v = context(c.kind, c.id, c.placeId ?? null, c.destinationId);
  const q = new URLSearchParams({
    ccMode: "administrative",
    [v.kind === "business" ? "businessId" : "affiliateId"]: v.id,
    ccDestination: v.destinationId,
  });
  if (v.kind === "business") q.set("ccPlace", v.placeId);
  if (c.returnHash !== undefined)
    q.set("ccReturn", validateReturnHash(v, c.returnHash));
  return paths[v.kind] + "?" + q.toString();
}
export function parseAdministrativePortal(kind, search) {
  if (!Object.hasOwn(paths, kind)) throw Error("PORTAL_CONTEXT_INVALID");
  const q = new URLSearchParams(search);
  if (
    !["ccMode", "ccDestination", "ccPlace", "affiliateId", "ccReturn"].some(
      (k) => q.has(k),
    )
  )
    return null;
  const idKey = kind === "business" ? "businessId" : "affiliateId";
  const keys = [
    "ccMode",
    idKey,
    "ccDestination",
    ...(kind === "business" ? ["ccPlace"] : []),
  ];
  if (
    [...q.keys()].some((k) => !keys.includes(k) && k !== "ccReturn") ||
    keys.some((k) => q.getAll(k).length !== 1) ||
    q.getAll("ccReturn").length > 1 ||
    q.get("ccMode") !== "administrative"
  )
    throw Error("PORTAL_CONTEXT_INVALID");
  const c = context(
    kind,
    q.get(idKey),
    q.get("ccPlace"),
    q.get("ccDestination"),
  );
  return q.has("ccReturn")
    ? Object.freeze({
        ...c,
        returnHash: validateReturnHash(c, q.get("ccReturn")),
      })
    : c;
}
export function controlCenterReturn(c) {
  const v = context(c.kind, c.id, c.placeId ?? null, c.destinationId);
  if (c.returnHash !== undefined)
    return CC + validateReturnHash(v, c.returnHash);
  const q = new URLSearchParams({ ccScope: "global" });
  if (v.kind === "business") {
    q.set("ccPlace", v.placeId);
    q.set("ccPlaceDestination", v.destinationId);
  }
  return (
    CC +
    "#" +
    (v.kind === "business" ? "businesses" : "affiliates") +
    ":" +
    encodeURIComponent(v.id) +
    "?" +
    q.toString()
  );
}
function authorized(s, kind) {
  const cap = kind === "business" ? "business.read" : "affiliate.read";
  return (
    s?.authenticated === true &&
    typeof s.csrfToken === "string" &&
    s.csrfToken.length > 0 &&
    typeof s.user?.id === "string" &&
    roles.has(s.user.canonicalRole ?? s.user.role) &&
    Array.isArray(s.user.capabilities) &&
    s.user.capabilities.includes("platform.read") &&
    s.user.capabilities.includes(cap)
  );
}
export function createServerPortalDecision(authClient) {
  return async ({ session, context: input, signal, onDecision }) => {
    let accepted = false;
    try {
      if (typeof onDecision === "function") onDecision(null);
      const c = context(
        input.kind,
        input.id,
        input.placeId ?? null,
        input.destinationId,
      );
      if (!authorized(session, c.kind) || signal?.aborted) return false;
      const endpoint =
        c.kind === "business"
          ? "/api/admin/v1/businesses/" +
            encodeURIComponent(c.id) +
            "/cms/access?" +
            new URLSearchParams({
              placeId: c.placeId,
              destinationId: c.destinationId,
            })
          : "/api/admin/v1/affiliates/" +
            encodeURIComponent(c.id) +
            "/portal/access?" +
            new URLSearchParams({ destinationId: c.destinationId });
      const response = await authClient.secureFetch(endpoint, {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal,
      });
      if (signal?.aborted) return false;
      if (!response.ok) {
        if (response.status === 403) return false;
        throw Error(
          {
            401: "AUTH_REQUIRED",
            404: "PORTAL_ENTITY_NOT_FOUND",
            409: "PORTAL_CONTEXT_CONFLICT",
            503: "PORTAL_UNAVAILABLE",
          }[response.status] ?? "PORTAL_REQUEST_FAILED",
        );
      }
      const grant = await response.json();
      if (
        signal?.aborted ||
        grant?.allowed !== true ||
        grant.kind !== c.kind ||
        grant.id !== c.id ||
        grant.placeId !== c.placeId ||
        grant.destinationId !== c.destinationId ||
        grant.operatorId !== session.user.id
      )
        return false;
      if (
        c.kind === "business" &&
        (!Array.isArray(grant.tabs) ||
          !grant.tabs.includes("overview") ||
          grant.tabs.some(
            (t) =>
              ![
                "overview",
                "profile",
                "location",
                "media",
                "catalog",
                "actions",
                "preview",
                "publication",
              ].includes(t),
          ) ||
          new Set(grant.tabs).size !== grant.tabs.length)
      )
        return false;
      const decision = Object.freeze({
        allowed: true,
        kind: c.kind,
        id: c.id,
        placeId: c.placeId,
        destinationId: c.destinationId,
        operatorId: grant.operatorId,
        ...(c.kind === "business"
          ? { tabs: Object.freeze([...grant.tabs]) }
          : {}),
      });
      if (typeof onDecision === "function") onDecision(decision);
      accepted = true;
      return true;
    } finally {
      if (!accepted && typeof onDecision === "function") {
        try {
          onDecision(null);
        } catch {}
      }
    }
  };
}
const businessModules = Object.freeze([
  "overview",
  "profile",
  "location",
  "media",
  "catalog",
  "actions",
  "preview",
  "publication",
]);
function checkedGrant(value, c, session) {
  if (
    !value ||
    value.allowed !== true ||
    value.kind !== c.kind ||
    value.id !== c.id ||
    value.placeId !== c.placeId ||
    value.destinationId !== c.destinationId ||
    value.operatorId !== session.user.id
  )
    throw Error("PORTAL_ACCESS_DENIED");
  if (
    c.kind === "business" &&
    (!Array.isArray(value.tabs) ||
      !value.tabs.includes("overview") ||
      value.tabs.some((tab) => !businessModules.includes(tab)) ||
      new Set(value.tabs).size !== value.tabs.length)
  )
    throw Error("PORTAL_ACCESS_DENIED");
  return Object.freeze({
    tabs: c.kind === "business" ? Object.freeze([...value.tabs].sort()) : null,
  });
}
function projectBusinessModules(detail, tabs) {
  const result = [];
  const text = (v) =>
    typeof v === "string" && v.trim()
      ? v
      : typeof v === "boolean"
        ? v
          ? "Sim"
          : "Não"
        : typeof v === "number" && Number.isFinite(v)
          ? String(v)
          : null;
  const rows = (...pairs) =>
    pairs.flatMap(([label, v]) => {
      const value = text(v);
      return value === null ? [] : [Object.freeze({ label, value })];
    });
  const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  const array = (v) => (Array.isArray(v) ? v : []);
  const join = (v) =>
    array(v)
      .filter((x) => typeof x === "string" && x.trim())
      .join(", ");
  function section(id, title, items) {
    if (tabs.includes(id))
      result.push(Object.freeze({ id, title, rows: Object.freeze(items) }));
  }
  const profile = detail.profile ?? {},
    location = detail.location ?? {},
    media = detail.media ?? {},
    catalog = detail.catalog ?? {},
    publication = detail.publication ?? {},
    preview = detail.preview ?? {};
  section(
    "overview",
    "Visão geral",
    rows(
      ["Publicação", publication.state ?? detail.publicationState],
      ["Localização", location.status],
      ["Mídias", count(media.count)],
      ["Produtos", count(catalog.productCount)],
      ["Ofertas", count(catalog.offerCount)],
      ["Cardápios", count(catalog.menuCount)],
    ),
  );
  section(
    "profile",
    "Perfil",
    rows(
      ["Nome", profile.name],
      ["Categoria", profile.categoryId ?? detail.categoryId],
      ["Descrição curta", profile.shortDescription],
      ["Descrição", profile.description],
      ["Tags", join(profile.tags)],
      ["Comodidades", join(profile.amenities)],
      ["Catálogo", join(profile.catalogCapabilities)],
    ),
  );
  section(
    "location",
    "Localização",
    rows(
      ["Situação", location.status],
      ["Endereço", location.address],
      ["Latitude", location.latitude],
      ["Longitude", location.longitude],
      ["Origem", location.source],
    ),
  );
  section("media", "Mídia", [
    ...rows(["Total de mídias", count(media.count)]),
    ...array(media.assets).flatMap((item) =>
      rows(
        ["Mídia", item?.asset?.alt ?? item?.mediaId],
        ["Papel", item?.role],
        ["Tipo", item?.asset?.mimeType],
        ["Publicação", item?.asset?.publicationState],
      ),
    ),
  ]);
  section("catalog", "Catálogo", [
    ...rows(
      ["Produtos", count(catalog.productCount)],
      ["Ofertas", count(catalog.offerCount)],
      ["Cardápios", count(catalog.menuCount)],
    ),
    ...array(catalog.products).flatMap((item) =>
      rows(["Produto", item?.name ?? item?.id], ["Situação", item?.status]),
    ),
    ...array(catalog.offers).flatMap((item) =>
      rows(
        ["Oferta", item?.id],
        ["Produto associado", item?.productId],
        ["Situação", item?.status],
        ["Moeda", item?.price?.currency],
        ["Valor em unidade mínima", item?.price?.minorUnits],
      ),
    ),
    ...array(catalog.menus).flatMap((item) =>
      rows(["Cardápio", item?.name ?? item?.id], ["Situação", item?.status]),
    ),
    ...array(catalog.categories).flatMap((item) =>
      rows(["Categoria de cardápio", item?.name]),
    ),
    ...array(catalog.items).flatMap((item) =>
      rows(["Item de cardápio", item?.name], ["Disponível", item?.available]),
    ),
  ]);
  section(
    "actions",
    "Ações cadastradas",
    array(detail.actions?.available).flatMap((item) =>
      rows(["Ação", item?.label ?? item?.id], ["Habilitada", item?.enabled]),
    ),
  );
  section(
    "preview",
    "Prévia",
    rows(
      ["Idioma", preview.locale],
      ["Nome", preview.name],
      ["Descrição", preview.description],
      ["Categoria", preview.categoryId],
      ["Endereço", preview.location?.address],
    ),
  );
  section(
    "publication",
    "Publicação",
    rows(
      ["Situação", publication.state ?? detail.publicationState],
      ["Revisão publicada", publication.publishedRevision],
      ["Revisão editável", publication.editableRevision],
    ),
  );
  return Object.freeze(result);
}
function projectAffiliateCommercial(detail, destinationId) {
  const source = detail.commercial;
  if (source === undefined) return null;
  if (
    !source ||
    typeof source.hasMore !== "boolean" ||
    !Array.isArray(source.conversions) ||
    source.conversions.length > 50 ||
    (source.hasMore && source.conversions.length !== 50)
  )
    throw Error("PORTAL_IDENTITY_MISMATCH");
  const programs = new Set(detail.memberships.map((m) => m.programId));
  const seen = new Set();
  const minor = (v) =>
    typeof v === "string" &&
    /^(0|[1-9][0-9]{0,15})$/u.test(v) &&
    BigInt(v) <= BigInt(Number.MAX_SAFE_INTEGER);
  const conversions = source.conversions.map((row) => {
    if (
      !row ||
      row.destinationId !== destinationId ||
      !programs.has(row.programId) ||
      typeof row.conversionId !== "string" ||
      !row.conversionId ||
      seen.has(row.conversionId) ||
      typeof row.currency !== "string" ||
      !/^[A-Z]{3}$/u.test(row.currency) ||
      !minor(row.eligibleRevenueMinor) ||
      !minor(row.commissionMinor) ||
      !["pending", "earned", "cancelled", "reversed", "disputed"].includes(
        row.entitlementStatus,
      ) ||
      !["not_requested", "pending", "accepted", "rejected"].includes(
        row.materializationState,
      ) ||
      typeof row.paymentConfirmedAt !== "string" ||
      !Number.isFinite(Date.parse(row.paymentConfirmedAt))
    )
      throw Error("PORTAL_IDENTITY_MISMATCH");
    seen.add(row.conversionId);
    return Object.freeze({
      conversionId: row.conversionId,
      programId: row.programId,
      destinationId,
      currency: row.currency,
      eligibleRevenueMinor: row.eligibleRevenueMinor,
      commissionMinor: row.commissionMinor,
      entitlementStatus: row.entitlementStatus,
      materializationState: row.materializationState,
      paymentConfirmedAt: row.paymentConfirmedAt,
    });
  });
  return Object.freeze({
    conversions: Object.freeze(conversions),
    hasMore: source.hasMore,
  });
}
function projectOperations(raw, c, allowReservations) {
  const v = raw?.data;
  if (
    v?.businessId !== c.id ||
    v.placeId !== c.placeId ||
    v.destinationId !== c.destinationId ||
    v.scope !== "business-destination"
  )
    throw Error("PORTAL_IDENTITY_MISMATCH");
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  const text = (s) => typeof s === "string" && s.length > 0;
  const stamp = (s) => text(s) && Number.isFinite(Date.parse(s));
  function section(value, inventory) {
    if (
      !Array.isArray(value?.rows) ||
      value.rows.length > 50 ||
      typeof value.hasMore !== "boolean" ||
      (value.hasMore && value.rows.length !== 50)
    )
      throw Error("PORTAL_CONTEXT_CONFLICT");
    const seen = new Set();
    const rows = value.rows.map((r) => {
      if (!text(r?.id) || seen.has(r.id))
        throw Error("PORTAL_CONTEXT_CONFLICT");
      seen.add(r.id);
      if (inventory) {
        if (
          !text(r.label) ||
          typeof r.enabled !== "boolean" ||
          ![
            r.capacity,
            r.committedQuantity,
            r.availableQuantity,
            r.reservationCount,
            r.unitAmount?.minorUnits,
          ].every(count) ||
          r.availableQuantity !==
            Math.max(0, r.capacity - r.committedQuantity) ||
          !/^[A-Z]{3}$/u.test(r.unitAmount?.currency ?? "") ||
          !stamp(r.startsAt) ||
          !stamp(r.endsAt)
        )
          throw Error("PORTAL_CONTEXT_CONFLICT");
        return Object.freeze({
          id: r.id,
          label: r.label,
          enabled: r.enabled,
          capacity: r.capacity,
          committedQuantity: r.committedQuantity,
          availableQuantity: r.availableQuantity,
          reservationCount: r.reservationCount,
          unitAmount: Object.freeze({
            minorUnits: r.unitAmount.minorUnits,
            currency: r.unitAmount.currency,
          }),
          startsAt: r.startsAt,
          endsAt: r.endsAt,
        });
      }
      if (
        !text(r.inventoryId) ||
        !text(r.inventoryLabel) ||
        !count(r.quantity) ||
        r.quantity === 0 ||
        !["held", "confirmed", "expired", "cancelled"].includes(r.status) ||
        !stamp(r.createdAt)
      )
        throw Error("PORTAL_CONTEXT_CONFLICT");
      return Object.freeze({
        id: r.id,
        inventoryId: r.inventoryId,
        inventoryLabel: r.inventoryLabel,
        quantity: r.quantity,
        status: r.status,
        createdAt: r.createdAt,
      });
    });
    return Object.freeze({ rows: Object.freeze(rows), hasMore: value.hasMore });
  }
  if (!allowReservations && v.reservations !== null)
    throw Error("PORTAL_ACCESS_DENIED");
  return Object.freeze({
    inventory: section(v.inventory, true),
    reservations:
      v.reservations === null ? null : section(v.reservations, false),
  });
}
export function createAdministrativePortalReader({
  authClient,
  authorizeDestination = async () => false,
  requireServerGrant = false,
}) {
  let epoch = 0,
    controller = null;
  function cancel() {
    epoch++;
    controller?.abort();
    controller = null;
  }
  async function read(input) {
    const base = context(
      input.kind,
      input.id,
      input.placeId ?? null,
      input.destinationId,
    );
    const c =
      input.returnHash === undefined
        ? base
        : Object.freeze({
            ...base,
            returnHash: validateReturnHash(base, input.returnHash),
          });
    cancel();
    const token = epoch;
    const abort = new AbortController();
    controller = abort;
    const live = () => {
      if (token !== epoch || abort.signal.aborted)
        throw Error("PORTAL_CONTEXT_STALE");
    };
    const first = await authClient.getSession(true);
    live();
    if (!first?.authenticated) throw Error("AUTH_REQUIRED");
    if (!authorized(first, c.kind)) throw Error("PORTAL_ACCESS_DENIED");
    let firstGrant = null,
      finalGrant = null;
    if (
      (await authorizeDestination({
        session: first,
        context: c,
        signal: abort.signal,
        onDecision: (value) => {
          firstGrant = value;
        },
      })) !== true
    )
      throw Error("PORTAL_ACCESS_DENIED");
    live();
    const before =
      firstGrant !== null || requireServerGrant
        ? checkedGrant(firstGrant, c, first)
        : null;
    const endpoint =
      c.kind === "business"
        ? "/api/admin/v1/businesses/" +
          encodeURIComponent(c.id) +
          "/cms?" +
          new URLSearchParams({
            placeId: c.placeId,
            destinationId: c.destinationId,
          })
        : "/api/admin/v1/affiliates/" +
          encodeURIComponent(c.id) +
          "/portal?" +
          new URLSearchParams({ destinationId: c.destinationId });
    const r = await authClient.secureFetch(endpoint, {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: abort.signal,
    });
    live();
    if (!r.ok)
      throw Error(
        {
          401: "AUTH_REQUIRED",
          403: "PORTAL_ACCESS_DENIED",
          404: "PORTAL_ENTITY_NOT_FOUND",
          409: "PORTAL_CONTEXT_CONFLICT",
          503: "PORTAL_UNAVAILABLE",
        }[r.status] ?? "PORTAL_REQUEST_FAILED",
      );
    const raw = await r.json();
    live();
    const detail = c.kind === "business" ? raw : raw?.data;
    if (c.kind === "business") {
      if (
        detail?.businessId !== c.id ||
        detail?.placeId !== c.placeId ||
        detail?.destinationId !== c.destinationId
      )
        throw Error("PORTAL_IDENTITY_MISMATCH");
    } else {
      if (
        detail?.affiliate?.affiliateId !== c.id ||
        !Array.isArray(detail.memberships) ||
        !detail.memberships.some((m) => m.destinationId === c.destinationId)
      )
        throw Error("PORTAL_IDENTITY_MISMATCH");
    }
    let operations = null;
    const allowReservations =
      first.user.capabilities.includes("ticketing.read");
    if (c.kind === "business" && before?.tabs.includes("catalog")) {
      const response = await authClient.secureFetch(
        "/api/admin/v1/businesses/" +
          encodeURIComponent(c.id) +
          "/portal/operations?" +
          new URLSearchParams({
            placeId: c.placeId,
            destinationId: c.destinationId,
          }),
        {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: abort.signal,
        },
      );
      live();
      if (response.ok) {
        const payload = await response.json();
        live();
        operations = projectOperations(payload, c, allowReservations);
      } else if (response.status !== 503)
        throw Error(
          {
            401: "AUTH_REQUIRED",
            403: "PORTAL_ACCESS_DENIED",
            404: "PORTAL_ENTITY_NOT_FOUND",
            409: "PORTAL_CONTEXT_CONFLICT",
          }[response.status] ?? "PORTAL_REQUEST_FAILED",
        );
    }
    const final = await authClient.getSession(true);
    live();
    if (
      !authorized(final, c.kind) ||
      (operations !== null &&
        final.user.capabilities.includes("ticketing.read") !==
          allowReservations) ||
      final.user.id !== first.user.id ||
      (final.user.canonicalRole ?? final.user.role) !==
        (first.user.canonicalRole ?? first.user.role)
    )
      throw Error("PORTAL_ACCESS_DENIED");
    if (
      (await authorizeDestination({
        session: final,
        context: c,
        signal: abort.signal,
        onDecision: (value) => {
          finalGrant = value;
        },
      })) !== true
    )
      throw Error("PORTAL_ACCESS_DENIED");
    live();
    const after =
      finalGrant !== null || requireServerGrant
        ? checkedGrant(finalGrant, c, final)
        : null;
    if (
      (before === null) !== (after === null) ||
      (before && JSON.stringify(before.tabs) !== JSON.stringify(after.tabs))
    )
      throw Error("PORTAL_ACCESS_DENIED");
    const summary =
      c.kind === "business"
        ? { name: typeof detail.name === "string" ? detail.name : c.id }
        : {
            status:
              typeof detail.affiliate.status === "string"
                ? detail.affiliate.status
                : null,
            commercial: before
              ? projectAffiliateCommercial(detail, c.destinationId)
              : null,
            memberships: detail.memberships.map((m) => {
              if (
                m.destinationId !== c.destinationId ||
                ![
                  m.membershipId,
                  m.programId,
                  m.status,
                  m.programStatus,
                  m.financialOnboardingStatus,
                ].every((v) => typeof v === "string")
              )
                throw Error("PORTAL_IDENTITY_MISMATCH");
              return Object.freeze({
                programId: m.programId,
                status: m.status,
                programStatus: m.programStatus,
                financialOnboardingStatus: m.financialOnboardingStatus,
              });
            }),
          };
    const modules =
      c.kind === "business" && before
        ? projectBusinessModules(detail, before.tabs)
        : Object.freeze([]);
    return Object.freeze({
      mode: "administrative",
      operatorId: final.user.id,
      context: c,
      returnHref: controlCenterReturn(c),
      summary: Object.freeze(summary),
      modules,
      operations,
    });
  }
  return Object.freeze({ read, cancel });
}
