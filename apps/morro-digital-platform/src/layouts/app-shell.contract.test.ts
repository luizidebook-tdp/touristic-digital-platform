import { describe, expect, it, vi } from "vitest";

import {
  createAppShellMarkup,
  resolvePublicDestinationPath,
} from "./app-shell.js";

const CANONICAL_CATEGORIES = [
  "beaches",
  "tours",
  "attractions",
  "restaurants",
  "hotels",
  "nightlife",
  "shops",
  "transport",
  "emergencies",
  "help",
] as const;

function values(markup: string, attribute: string): string[] {
  return Array.from(
    markup.matchAll(new RegExp(`${attribute}="([^"]+)"`, "g")),
  ).map((match) => match[1] ?? "");
}

describe("app shell canonical UX contracts", () => {
  it("keeps the legacy profile ticket link exclusive to Morro and orders the dock", () => {
    const shell = (destinationId: string, destinationTheme: string) =>
      createAppShellMarkup({
        documentElement: {
          dataset: {
            destinationId,
            destinationTheme,
            destinationSource: "destination-owner",
          },
        },
      } as unknown as Document);

    const itacare = shell("itacare", "itacare");
    expect(itacare).not.toContain("/tickets.html");
    expect(itacare).not.toContain('data-home-copy="tickets"');
    const morro = shell("morro-de-sao-paulo", "morro");
    expect(morro).toBe(createAppShellMarkup());
    expect(
      values(morro, "href").filter((url) => url === "/tickets.html"),
    ).toHaveLength(1);
    for (const markup of [morro, itacare]) {
      expect(values(markup, "data-home-nav-action")).toEqual([
        "explore",
        "saved",
        "promotions",
        "cart",
        "profile",
      ]);
      expect(markup).toContain('data-profile-action="tours"');
      expect(markup).toContain('id="home-profile-button"');
    }
  });

  it("offers a destination switch only after the alternate public destination is proven", () => {
    const shell = (destinationId: string, destinationTheme: string) =>
      createAppShellMarkup({
        documentElement: {
          dataset: {
            destinationId,
            destinationTheme,
            destinationSource: "destination-owner",
          },
        },
      } as unknown as Document);

    const morro = createAppShellMarkup();
    expect(morro).toContain(
      'data-destination-switcher data-destination-id="itacare" hidden',
    );

    const itacare = shell("itacare", "itacare");
    expect(itacare).toContain(
      'data-destination-switcher data-destination-id="morro-de-sao-paulo" hidden',
    );
  });

  it("resolves Itacaré navigation only from its same-destination owner endpoint", async () => {
    const fetcher = vi.fn(
      async () =>
        ({
          ok: true,
          json: async () => ({
            destination: {
              id: "itacare",
              name: "Itacaré",
              countryCode: "BR",
              timezone: "America/Bahia",
              currency: "BRL",
              center: { latitude: -14.28, longitude: -39.0 },
              radiusMeters: 10000,
              modules: { map: true },
            },
            source: "destination-owner",
          }),
        }) as Response,
    );

    await expect(
      resolvePublicDestinationPath(
        fetcher as unknown as typeof fetch,
        "itacare",
      ),
    ).resolves.toBe("/d/itacare");
    expect(fetcher).toHaveBeenCalledWith(
      "/d/itacare/api/runtime/destination",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("keeps unavailable or mismatched destinations out of public navigation", async () => {
    const fetcher = vi.fn(
      async () =>
        ({
          ok: true,
          json: async () => ({
            destination: {
              id: "morro-de-sao-paulo",
              name: "Morro de São Paulo",
              countryCode: "BR",
              timezone: "America/Bahia",
              currency: "BRL",
              center: { latitude: -13.38, longitude: -38.91 },
              radiusMeters: 10000,
              modules: { map: true },
            },
            source: "destination-owner",
          }),
        }) as Response,
    );

    await expect(
      resolvePublicDestinationPath(
        fetcher as unknown as typeof fetch,
        "itacare",
      ),
    ).resolves.toBeNull();
  });

  it("keeps DOM and keyboard order of map controls canonical", () => {
    const markup = createAppShellMarkup();
    const ids = [
      "toggle-3d-mode",
      "toggle-map-layer",
      "toggle-globe-view",
      "recenter-map-control",
    ];
    const positions = ids.map((id) => markup.indexOf(`id="${id}"`));

    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(
      ids.every(
        (id) => markup.match(new RegExp(`id="${id}"`, "g"))?.length === 1,
      ),
    ).toBe(true);
  });

  it("derives all category surfaces from the same canonical contract", () => {
    const markup = createAppShellMarkup();

    expect(values(markup, "data-discover-category")).toEqual(
      CANONICAL_CATEGORIES,
    );
    expect(values(markup, "data-assistant-category")).toEqual(
      CANONICAL_CATEGORIES,
    );

    const legacySection =
      markup.match(
        /data-assistant-command-source="legacy-category-routing">([\s\S]*?)<\/div>/,
      )?.[1] ?? "";
    expect(values(legacySection, "data-value")).toEqual(CANONICAL_CATEGORIES);

    expect(markup).toContain(">Passeios</span>");
    expect(markup).toContain(">Pousadas</span>");
    expect(markup).not.toContain(">Hotéis</span>");
  });
});
