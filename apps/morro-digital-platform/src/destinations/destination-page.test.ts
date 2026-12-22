import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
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
    expect(presentation.title).toContain("Itacaré Digital");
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
});
