import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createDestinationPagePresentation } from "./destination-page.js";

describe("governed destination page presentation", () => {
  it("builds destination copy and theme for Itacaré", () => {
    const presentation = createDestinationPagePresentation(
      {
        id: "itacare",
        name: "Itacaré Digital",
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

    expect(presentation.destinationId).toBe("itacare");
    expect(presentation.source).toBe("destination-owner");
    expect(presentation.themeKey).toBe("itacare");
    expect(presentation.themeColor).toBe("#0c8b73");
    expect(presentation.title).toContain("Itacaré Digital");
  });

  it("loads runtime-config.js before the governed destination browser entry", async () => {
    const html = await readFile(
      new URL("../../public/destination.html", import.meta.url),
      "utf8",
    );

    const runtimeConfigIndex = html.indexOf(
      '<script src="/runtime-config.js"></script>',
    );
    const destinationEntryIndex = html.indexOf(
      'src="/apps/morro-digital-platform/dist/destinations/destination-browser-entry.js"',
    );

    expect(runtimeConfigIndex).toBeGreaterThanOrEqual(0);
    expect(destinationEntryIndex).toBeGreaterThan(runtimeConfigIndex);
  });
});
