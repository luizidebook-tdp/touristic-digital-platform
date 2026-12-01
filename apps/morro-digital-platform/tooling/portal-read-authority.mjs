// Contextual reads retain the canonical platform role/capability boundary.
const TABS = new Set([
  "overview",
  "profile",
  "location",
  "media",
  "catalog",
  "actions",
  "preview",
  "publication",
]);
/**
 * @param {{authApi?: any, auth?: any, placePlatformRuntime?: any,
 * destinationRuntime?: any, affiliateAdminRuntime?: any,
 * resolveDestinationRead?: (context: any) => Promise<boolean>,
 * resolveCmsTabs?: (context: any) => Promise<readonly string[]>}} [options]
 */
export function createPortalReadAuthority({
  authApi,
  auth,
  placePlatformRuntime,
  destinationRuntime,
  affiliateAdminRuntime,
  resolveDestinationRead = async () => false,
  resolveCmsTabs = async () => [],
} = {}) {
  const same = (s, a) =>
    Boolean(
      s &&
      a &&
      s.subject === a.subject &&
      s.sessionId === a.sessionId &&
      s.role === a.role,
    );
  const role = (s) => auth?.isPlatformWideAuthRole?.(s?.role) === true;
  const capability = (s, cap, options = {}) =>
    auth?.authorizeCapability?.(s, cap, { ...options, mutation: false })
      ?.allowed === true;
  async function base(c, cap, options = {}) {
    if (!c?.request || !c.actor || c.effectiveUser) return null;
    if (
      typeof c.destinationId !== "string" ||
      c.destinationId.length > 120 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(c.destinationId)
    )
      return null;
    if (!authApi?.resolveSession || !destinationRuntime?.service?.read)
      throw new Error("PORTAL_AUTHORITY_UNAVAILABLE");
    const s = await authApi.resolveSession(c.request);
    if (
      !same(s, c.actor) ||
      !role(s) ||
      !capability(s, "platform.read") ||
      !capability(s, cap, options)
    )
      return null;
    const d = await destinationRuntime.service.read(c.destinationId);
    if (d?.status === "unavailable" || !d)
      throw new Error("PORTAL_DESTINATION_UNAVAILABLE");
    if (d.status !== "found" || d.data?.id !== c.destinationId) return null;
    if (
      (await resolveDestinationRead({
        session: s,
        destinationId: c.destinationId,
        capability: cap,
      })) !== true
    )
      return null;
    const fresh = await authApi.resolveSession(c.request);
    return same(fresh, s) &&
      role(fresh) &&
      capability(fresh, "platform.read") &&
      capability(fresh, cap, options)
      ? fresh
      : null;
  }
  async function cms(c) {
    if (
      typeof c.businessId !== "string" ||
      auth?.normalizeBusinessId?.(c.businessId) !== c.businessId ||
      typeof c.placeId !== "string" ||
      !/^[a-z0-9][a-z0-9_-]{0,159}$/u.test(c.placeId)
    )
      return null;
    const s = await base(c, "business.read", { businessId: c.businessId });
    if (!s) return null;
    if (!placePlatformRuntime?.hasBusinessPlaceBinding)
      throw new Error("BUSINESS_CMS_PLACE_UNAVAILABLE");
    if (
      (await placePlatformRuntime.hasBusinessPlaceBinding(
        c.businessId,
        c.placeId,
        c.destinationId,
      )) !== true
    )
      return null;
    return base(c, "business.read", { businessId: c.businessId });
  }
  async function authorizeCmsPlaceRead(c) {
    return Boolean(await cms(c));
  }
  async function authorizeCmsPlaceTabs(c) {
    const s = await cms(c);
    if (!s) return [];
    const tabs = await resolveCmsTabs({
      session: s,
      businessId: c.businessId,
      placeId: c.placeId,
      destinationId: c.destinationId,
    });
    if (
      !Array.isArray(tabs) ||
      !tabs.length ||
      tabs.some((t) => !TABS.has(t)) ||
      new Set(tabs).size !== tabs.length
    )
      return [];
    return (await cms(c)) ? Object.freeze([...tabs]) : [];
  }
  async function authorizeAffiliatePortalRead(c) {
    if (
      typeof c.affiliateId !== "string" ||
      !/^aff_[A-Za-z0-9._:-]{8,116}$/u.test(c.affiliateId)
    )
      return false;
    const s = await base(c, "affiliate.read");
    if (!s) return false;
    if (!affiliateAdminRuntime?.adminCheckDestinationMembership)
      throw new Error("AFFILIATE_PORTAL_UNAVAILABLE");
    const result = await affiliateAdminRuntime.adminCheckDestinationMembership(
      s,
      c.affiliateId,
      c.destinationId,
    );
    if (
      result?.status === "unavailable" ||
      !result ||
      !["found", "not_found", "denied", "invalid"].includes(result.status)
    ) {
      throw new Error("AFFILIATE_PORTAL_UNAVAILABLE");
    }
    if (result.status !== "found") return false;
    return Boolean(await base(c, "affiliate.read"));
  }
  return Object.freeze({
    authorizeCmsPlaceRead,
    authorizeCmsPlaceTabs,
    authorizeAffiliatePortalRead,
  });
}
// A server-owned projection of the Admin API's existing global read policy.
// Destination existence, exact entity binding and session freshness are checked
// by createPortalReadAuthority; this provider never grants mutations.
export function createPlatformAdministrativeReadPolicy(auth) {
  const destination = (value) =>
    typeof value === "string" &&
    value.length <= 120 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value);
  const canRead = (session, capability, options = {}) =>
    auth?.isPlatformWideAuthRole?.(session?.role) === true &&
    auth?.authorizeCapability?.(session, "platform.read", { mutation: false })
      ?.allowed === true &&
    auth?.authorizeCapability?.(session, capability, {
      ...options,
      mutation: false,
    })?.allowed === true;
  return Object.freeze({
    /** @param {{session?: any, destinationId?: string, capability?: string}} [context] */
    async resolveDestinationRead({ session, destinationId, capability } = {}) {
      return (
        destination(destinationId) &&
        ["business.read", "affiliate.read"].includes(capability) &&
        canRead(session, capability)
      );
    },
    /** @param {{session?: any, businessId?: string, destinationId?: string}} [context] */
    async resolveCmsTabs({ session, businessId, destinationId } = {}) {
      if (
        !destination(destinationId) ||
        typeof businessId !== "string" ||
        auth?.normalizeBusinessId?.(businessId) !== businessId ||
        !canRead(session, "business.read", { businessId })
      )
        return [];
      return Object.freeze([...TABS]);
    },
  });
}
