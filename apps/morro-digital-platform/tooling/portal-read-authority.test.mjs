import { describe, expect, it, vi } from "vitest";
import * as auth from "@touristic/auth";
import {
  createPortalReadAuthority,
  createPlatformAdministrativeReadPolicy,
} from "./portal-read-authority.mjs";

function fixture() {
  const actor = {
    subject: "operator",
    role: "PLATFORM_ADMIN",
    sessionId: "session",
    businessIds: [],
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
  const context = {
    request: { method: "GET" },
    actor,
    effectiveUser: null,
    businessId: "business-a",
    placeId: "place-a",
    destinationId: "morro",
    affiliateId: "aff_fixture_0001",
  };
  const resolveSession = vi.fn(async () => actor);
  const read = vi.fn(async (id) => ({ status: "found", data: { id } }));
  const binding = vi.fn(
    async (b, p, d) => b === "business-a" && p === "place-a" && d === "morro",
  );
  const membership = vi.fn(async (_a, id, d) => ({
    status: id === context.affiliateId && d === "morro" ? "found" : "not_found",
  }));
  const authority = createPortalReadAuthority({
    ...createPlatformAdministrativeReadPolicy(auth),
    auth,
    authApi: { resolveSession },
    destinationRuntime: { service: { read } },
    placePlatformRuntime: { hasBusinessPlaceBinding: binding },
    affiliateAdminRuntime: { adminCheckDestinationMembership: membership },
  });
  return {
    actor,
    context,
    authority,
    resolveSession,
    read,
    binding,
    membership,
  };
}

describe("Contextual portal authority", () => {
  it("binds the canonical operator, entity, destination and capability", async () => {
    const f = fixture();
    expect(await f.authority.authorizeCmsPlaceRead(f.context)).toBe(true);
    expect(await f.authority.authorizeCmsPlaceTabs(f.context)).toContain(
      "overview",
    );
    expect(await f.authority.authorizeAffiliatePortalRead(f.context)).toBe(
      true,
    );
    expect(f.binding).toHaveBeenCalledWith("business-a", "place-a", "morro");
    expect(f.membership).toHaveBeenCalledWith(
      f.actor,
      f.context.affiliateId,
      "morro",
    );
  });
  it("rejects a foreign place, destination, participant or delegated operator", async () => {
    const f = fixture();
    expect(
      await f.authority.authorizeCmsPlaceRead({
        ...f.context,
        placeId: "place-b",
      }),
    ).toBe(false);
    expect(
      await f.authority.authorizeCmsPlaceRead({
        ...f.context,
        destinationId: "other",
      }),
    ).toBe(false);
    expect(
      await f.authority.authorizeAffiliatePortalRead({
        ...f.context,
        affiliateId: "aff_fixture_0002",
      }),
    ).toBe(false);
    f.binding.mockClear();
    f.membership.mockClear();
    const delegated = { ...f.context, effectiveUser: { id: "other" } };
    expect(await f.authority.authorizeCmsPlaceRead(delegated)).toBe(false);
    expect(await f.authority.authorizeAffiliatePortalRead(delegated)).toBe(
      false,
    );
    expect(f.binding).not.toHaveBeenCalled();
    expect(f.membership).not.toHaveBeenCalled();
  });
  it("denies changed, revoked, expired and non-platform sessions before owner reads", async () => {
    const f = fixture();
    for (const session of [
      null,
      { ...f.actor, sessionId: "different" },
      { ...f.actor, expiresAt: 0 },
      { ...f.actor, role: "AFFILIATE" },
    ]) {
      f.resolveSession.mockResolvedValue(session);
      expect(await f.authority.authorizeAffiliatePortalRead(f.context)).toBe(
        false,
      );
    }
    expect(f.membership).not.toHaveBeenCalled();
    f.resolveSession.mockResolvedValue(f.actor);
    f.membership.mockImplementationOnce(async () => {
      f.resolveSession.mockResolvedValue(null);
      return { status: "found" };
    });
    expect(await f.authority.authorizeAffiliatePortalRead(f.context)).toBe(
      false,
    );
  });
  it("fails closed for missing destination and unavailable owner", async () => {
    const f = fixture();
    f.read.mockResolvedValueOnce({ status: "not_found" });
    expect(await f.authority.authorizeAffiliatePortalRead(f.context)).toBe(
      false,
    );
    expect(f.membership).not.toHaveBeenCalled();
    f.membership.mockResolvedValueOnce({ status: "unavailable" });
    await expect(
      f.authority.authorizeAffiliatePortalRead(f.context),
    ).rejects.toThrow("AFFILIATE_PORTAL_UNAVAILABLE");
  });
});
