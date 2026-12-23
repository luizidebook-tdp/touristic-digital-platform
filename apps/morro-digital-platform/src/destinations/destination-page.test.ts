import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { createAppShellMarkup } from "../layouts/app-shell.js";
import { installExploreLocationsControl } from "../map/explore-locations-control.js";
import { applyDestinationPagePresentation } from "./destination-page.js";

describe("governed destination page presentation", () => {
  it.each(["Itacaré Digital", "Itacaré Digital <&>"])("title %s", (name) => {
    const nodes: unknown[] = [];
    const h1 = { replaceChildren: (...v: unknown[]) => nodes.push(...v) };
    const presentation = applyDestinationPagePresentation(
      {
        documentElement: { dataset: {} },
        querySelector: () => null,
        getElementById: (s: string) => (s === "destination-title" ? h1 : null),
        createElement: (tag: string) => ({ tag }),
      } as unknown as Document,
      {
        id: "itacare",
        name,
        countryCode: "BR",
        timezone: "America/Bahia",
        currency: "BRL",
        center: { latitude: -14.278, longitude: -39 },
        radiusMeters: 35000,
        modules: {
          map: true,
          navigation: true,
          assistant: true,
          marketplace: true,
          businessPortal: true,
          adminCrm: true,
          booking: false,
          payments: false,
          affiliates: false,
        },
      },
      "destination-owner",
    );

    const child = { tag: "span", id: "destination-name", textContent: name };
    expect(nodes).toStrictEqual([child]);
    expect(presentation.destinationId).toBe("itacare");
    expect(presentation.source).toBe("destination-owner");
    expect(presentation.themeKey).toBe("itacare");
    expect(presentation.themeColor).toBe("#0c8b73");
    expect(presentation.title).toBe("Itacaré Digital — Guia digital");
  });

  it("keeps legacy map tours exclusive to Morro", () => {
    const dataset = {
      destinationId: "itacare",
      destinationTheme: "itacare",
      destinationSource: "destination-owner",
    };
    const shell = () =>
      createAppShellMarkup({
        documentElement: { dataset },
      } as unknown as Document);
    expect(shell()).toContain(
      'src="/assets/brand/itacare-digital-symbol-v2.svg" alt="" aria-hidden="true"',
    );
    expect(shell()).not.toMatch(
      /tour-select|trilha-gamboa|volta-a-ilha|passeio-quadriciclo/,
    );
    dataset.destinationSource = "static-fallback";
    expect(shell).toThrow("SHELL_DESTINATION_UNAVAILABLE");
    const morro = createAppShellMarkup();
    expect(morro).toContain('id="tour-select"');
    expect(morro).toContain('value="trilha-gamboa"');
  });

  it("loads the governed destination without global runtime configuration", async () => {
    const html = await readFile(
      new URL("../../public/destination.html", import.meta.url),
      "utf8",
    );

    const heading = '<h1 id="destination-title" class="destination-title">';
    expect(html).toContain(heading);
    expect(html).not.toContain("/runtime-config.js");
    expect(html).not.toContain("__MORRO_RUNTIME_ENV__");
    expect(html).toContain(
      'src="/apps/morro-digital-platform/dist/destinations/destination-browser-entry.js"',
    );
  });

  it("does not register the legacy Morro PWA from a governed destination", async () => {
    const html = await readFile(
      new URL("../../public/destination.html", import.meta.url),
      "utf8",
    );
    expect(html).not.toContain('href="/manifest.json"');
    expect(html).not.toContain('src="/pwa-register.js"');
    expect(html).not.toContain("/assets/brand/morro-digital-");
  });

  it.each(["one", "empty", "invalid", "error", "late", "morro"])(
    "destination-places-count %s",
    async (scenario) => {
      const morro = scenario === "morro";
      const id = morro ? "morro-de-sao-paulo" : "itacare";
      const dataset = {
        destinationId: id,
        destinationSource: "destination-owner",
      };
      const count = { hidden: true, textContent: "" };
      const urls: URL[] = [];
      const row = {
        id: scenario === "invalid" ? " " : "fixture-ita-01",
        name: "Praia Sintética",
        category: "beaches",
        lat: -14.278,
        lng: -39,
        presentation: { markerKey: "beach", priority: 1 },
      };
      const fetch = async (path: string) => {
        urls.push(new URL(path, "https://fixture.invalid"));
        if (urls.length > 1 && scenario === "error")
          return new Response(null, { status: 503 });
        return Response.json({
          items: scenario === "empty" ? [] : [row],
          nextCursor: urls.length === 1 ? "p2" : null,
        });
      };
      const element = () =>
        Object.assign(new EventTarget(), {
          dataset: {},
          classList: { contains: () => true, add: vi.fn(), remove: vi.fn() },
          append: vi.fn(),
          appendChild: vi.fn(),
          remove: vi.fn(),
          setAttribute: vi.fn(),
          removeAttribute: vi.fn(),
          replaceChildren: vi.fn(),
        });
      const document = Object.assign(new EventTarget(), {
        documentElement: { dataset, lang: "pt-BR" },
        body: element(),
        defaultView: { fetch },
        createElement: element,
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: (key: string) =>
          key === "destination-places-count" ? count : null,
      }) as unknown as Document;
      vi.stubGlobal("HTMLButtonElement", class {});
      try {
        const control = installExploreLocationsControl({ document });
        try {
          control.setPlaceDestination({
            id,
            center: { latitude: -14.278, longitude: -39 },
            radiusMeters: 35000,
          });
          const pending = control.loadPublishedLocations();
          expect(count.hidden).toBe(true);
          if (scenario === "late") dataset.destinationId = "morro-de-sao-paulo";
          await pending;
          if (morro) {
            expect(urls.every((url) => !url.href.includes("itacare"))).toBe(
              true,
            );
            expect(count.hidden).toBe(true);
            return;
          }
          expect(urls.map((url) => url.searchParams.get("cursor"))).toEqual([
            null,
            "p2",
          ]);
          for (const url of urls) {
            expect(url.pathname).toBe("/d/itacare/api/places/v1/map");
            expect(url.searchParams.get("destinationId")).toBe("itacare");
          }
          if (scenario === "late") {
            expect(count).toEqual({ hidden: true, textContent: "" });
            return;
          }
          const expected =
            scenario === "one"
              ? "1"
              : scenario === "error"
                ? "Indisponível"
                : "0";
          expect(count).toEqual({ hidden: false, textContent: expected });
        } finally {
          control.destroy();
        }
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});
