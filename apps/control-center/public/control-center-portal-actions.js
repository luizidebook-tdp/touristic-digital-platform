import {
  administrativePortalLink,
  parseAdministrativePortal,
} from "../../morro-digital-platform/public/portal-admin-entry.js";
function returnHash(route, kind, id, placeId, destinationId) {
  const scoped = route?.scope === "destination";
  if (
    route?.scope !== "global" &&
    !(
      kind === "business" &&
      scoped &&
      route.destinationId === destinationId &&
      route.placeDestinationId === destinationId
    )
  )
    return undefined;
  const keys =
    kind === "business"
      ? new Set([
          "query",
          "destinationId",
          "categoryId",
          "publicationState",
          "locationStatus",
        ])
      : new Set(["query"]);
  const q = new URLSearchParams(route.filterQuery ?? "");
  if ([...q.keys()].some((k) => !keys.has(k) || q.getAll(k).length !== 1))
    return undefined;
  for (const [k, v] of [...q.entries()]) if (v === "") q.delete(k);
  if (q.has("destinationId") && q.get("destinationId") !== destinationId)
    return undefined;
  q.set("ccScope", scoped ? "destination" : "global");
  if (scoped) q.set("ccDestination", destinationId);
  if (kind === "business") {
    q.set("ccPlace", placeId);
    q.set("ccPlaceDestination", destinationId);
    if (route.tab) q.set("ccTab", route.tab);
  }
  return (
    "#" +
    (kind === "business" ? "businesses" : "affiliates") +
    ":" +
    id +
    "?" +
    q.toString()
  );
}
function checked(c) {
  try {
    administrativePortalLink(c);
    return Object.freeze(c);
  } catch {
    return null;
  }
}
export function businessPortalContext(route, detail) {
  if (
    route?.view !== "businesses" ||
    (route.scope !== "global" &&
      !(
        route.scope === "destination" &&
        route.destinationId === detail?.destinationId &&
        route.destinationId === route.placeDestinationId
      )) ||
    route.detail !== detail?.businessId ||
    route.placeId !== detail?.placeId ||
    route.placeDestinationId !== detail?.destinationId ||
    !route.placeId ||
    !route.placeDestinationId
  )
    return null;
  const c = {
    kind: "business",
    id: detail.businessId,
    placeId: detail.placeId,
    destinationId: detail.destinationId,
  };
  const hash = returnHash(route, c.kind, c.id, c.placeId, c.destinationId);
  return hash ? checked({ ...c, returnHash: hash }) : null;
}
export function affiliatePortalContexts(route, detail) {
  if (
    route?.view !== "affiliates" ||
    route.scope !== "global" ||
    route.detail !== detail?.affiliate?.affiliateId ||
    !Array.isArray(detail.memberships)
  )
    return [];
  return [...new Set(detail.memberships.map((m) => m?.destinationId))].flatMap(
    (destinationId) => {
      const c = {
        kind: "affiliate",
        id: detail.affiliate.affiliateId,
        placeId: null,
        destinationId,
      };
      const hash = returnHash(route, c.kind, c.id, null, destinationId);
      const safe = hash ? checked({ ...c, returnHash: hash }) : null;
      return safe ? [safe] : [];
    },
  );
}
// No cached decision grants access. Recheck before navigation and let the portal reauthorize.
export function appendServerPortalActions({
  root,
  contexts,
  isCurrent,
  canOpen = async () => false,
  navigate = (href) => globalThis.location.assign(href),
}) {
  if (isCurrent() !== true || !contexts.length) return false;
  const doc = root.ownerDocument,
    section = doc.createElement("section");
  section.className = "card section-card";
  section.setAttribute("aria-label", "Acesso ao painel");
  const current = () => isCurrent() === true && section.parentNode === root;
  const jobs = [];
  for (const c of contexts) {
    const action = doc.createElement("button");
    action.type = "button";
    action.className = "secondary-button";
    action.disabled = true;
    action.textContent =
      c.kind === "business"
        ? "Abrir painel de negócios"
        : "Abrir painel deste afiliado — " + c.destinationId;
    action.title = "Verificando autorização administrativa";
    const status = doc.createElement("span");
    status.setAttribute("role", "status");
    status.textContent = "Verificando acesso…";
    let pending = false;
    async function verify() {
      try {
        return current() && (await canOpen(c)) === true && current();
      } catch {
        return false;
      }
    }
    action.addEventListener("click", async () => {
      if (pending || action.disabled || !current()) return;
      pending = true;
      action.disabled = true;
      status.textContent = "Revalidando acesso…";
      try {
        if (await verify()) {
          navigate(administrativePortalLink(c));
          return;
        }
        if (current()) {
          status.textContent = "Acesso não autorizado.";
          action.title = "Acesso administrativo não autorizado";
        }
      } finally {
        pending = false;
      }
    });
    section.append(action, status);
    jobs.push(async () => {
      const allowed = await verify();
      if (!current()) return;
      action.disabled = !allowed;
      status.textContent = allowed
        ? "Acesso disponível."
        : "Acesso não autorizado ou indisponível.";
      action.title = allowed
        ? "Abrir painel administrativo"
        : "Acesso administrativo não autorizado";
    });
  }
  if (!isCurrent()) return false;
  root.prepend(section);
  for (const job of jobs) void job();
  return true;
}

// Interpret explicit contextual intent separately from the legacy hash parser.
export function contextualBusinessRoute(hash, businessId) {
  const raw = hash.split("?", 2)[1] ?? "";
  const q = new URLSearchParams(raw);
  if (![...q.keys()].some((k) => k.startsWith("cc"))) return null;
  const scope = q.get("ccScope");
  const placeId = q.get("ccPlace");
  const destinationId = q.get("ccPlaceDestination");
  const filters = new URLSearchParams(q);
  for (const k of [
    "ccScope",
    "ccDestination",
    "ccPlace",
    "ccPlaceDestination",
    "ccTab",
  ])
    filters.delete(k);
  const c = {
    kind: "business",
    id: businessId,
    placeId,
    destinationId,
    returnHash: hash,
  };
  // Canonical shared validator rejects duplicates, unknown keys, and mismatched scope.
  const href = administrativePortalLink(c);
  const parsed = parseAdministrativePortal(
    "business",
    new URL(href, "https://local.invalid").search,
  );
  if (!parsed) throw Error("PORTAL_CONTEXT_INVALID");
  return Object.freeze({
    view: "businesses",
    detail: businessId,
    scope,
    destinationId: scope === "destination" ? destinationId : null,
    placeId,
    placeDestinationId: destinationId,
    tab: q.get("ccTab") ?? "overview",
    filterQuery: filters.toString(),
  });
}
export function contextualBusinessLink(entry, filterQuery = "") {
  const filter = new URLSearchParams(filterQuery);
  const destinationId = filter.get("destinationId");
  if (destinationId && destinationId !== entry.destinationId) return null;
  const route = {
    view: "businesses",
    detail: entry.businessId ?? entry.id,
    scope: destinationId ? "destination" : "global",
    destinationId: destinationId || null,
    placeId: entry.placeId,
    placeDestinationId: entry.destinationId,
    tab: "overview",
    filterQuery,
  };
  const c = businessPortalContext(route, {
    ...entry,
    businessId: route.detail,
  });
  return c?.returnHash ?? null;
}

export function affiliateReturnRoute(hash, affiliateId) {
  const q = new URLSearchParams(hash.split("?", 2)[1] ?? "");
  if (
    [...q.keys()].some(
      (k) =>
        !["ccScope", "query", "segment"].includes(k) ||
        q.getAll(k).length !== 1,
    ) ||
    (q.has("ccScope") && q.get("ccScope") !== "global") ||
    (q.has("segment") &&
      !["conversions", "commissions", "settings", "self"].includes(
        q.get("segment"),
      ))
  )
    throw Error("PORTAL_CONTEXT_INVALID");
  const query = q.get("query") ?? "";
  const segment = q.get("segment") ?? "";
  return {
    view: "affiliates",
    detail: affiliateId,
    scope: "global",
    segment,
    filterQuery:
      query && segment !== "self"
        ? new URLSearchParams({ query }).toString()
        : "",
  };
}
