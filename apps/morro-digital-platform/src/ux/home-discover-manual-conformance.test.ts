import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import {
  createSourceFile,
  isFunctionDeclaration,
  ScriptTarget,
  transpileModule,
} from "typescript";

import { describe, expect, it } from "vitest";

import { createManualPlaceSearch } from "../home/manual-place-search.js";
import { createPublicPlaceMapClient } from "../map/public-place-map-client-v2.js";
import { createAppShellMarkup } from "../layouts/app-shell.js";
import { getV1ExploreUiCopy } from "../map/explore-v1-i18n.js";

const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));

async function readRepository(path: string): Promise<string> {
  return readFile(repositoryRoot + path, "utf8");
}

describe("Home / Discover UX V2 manual conformance", () => {
  it("observes the complete dock box used for map inset measurement", async () => {
    const shell = await readRepository(
      "apps/morro-digital-platform/src/layouts/app-shell.ts",
    );
    expect(shell).toContain("dock.getBoundingClientRect().height");
    expect(shell).toContain(
      'resizeObserver?.observe(dock, { box: "border-box" })',
    );
  });

  it("separates destination identity from Assistant welcome copy", async () => {
    const [shell, i18n] = await Promise.all([
      readRepository("apps/morro-digital-platform/src/layouts/app-shell.ts"),
      readRepository(
        "apps/morro-digital-platform/src/runtime/shell-v1-i18n.ts",
      ),
    ]);

    expect(shell).toContain(
      '<span class="md-home-eyebrow">Morro Digital</span>',
    );
    expect(shell).toContain("<h1>Morro de São Paulo</h1>");
    expect(shell).not.toContain('<h1 data-i18n="welcome_message">');
    expect(i18n).toContain('"welcome_message"');
    expect(i18n).toContain('"assistant_welcome_message"');
    expect(i18n).toContain(
      '"Bem-vindo ao Morro Digital!\\nPosso ajudar você a encontrar praias, passeios, restaurantes e experiências."',
    );
    expect(shell).toContain("isInitialWelcome");
    expect(shell).toContain("messagesArea.scrollTop = 0");
  });

  it("keeps the map dominant and exposes exactly five canonical bottom actions", async () => {
    const shell = await readRepository(
      "apps/morro-digital-platform/src/layouts/app-shell.ts",
    );

    const morro = createAppShellMarkup();
    const itacare = createAppShellMarkup({
      documentElement: {
        dataset: {
          destinationId: "itacare",
          destinationTheme: "itacare",
          destinationSource: "destination-owner",
        },
      },
    } as unknown as Document);
    for (const markup of [morro, itacare]) {
      const dock =
        markup.match(
          /<nav id="home-bottom-navigation"[^>]*>([\s\S]*?)<\/nav>/u,
        )?.[1] ?? "";
      expect(
        Array.from(
          dock.matchAll(/data-home-nav-action="([^"]+)"/gu),
          (m) => m[1],
        ),
      ).toEqual(["explore", "saved", "promotions", "cart", "profile"]);
      expect(dock).not.toContain("/tickets.html");
      expect(markup).toContain('data-profile-action="tours"');
    }
    expect(morro.match(/href="\/tickets\.html"/gu)).toHaveLength(1);
    expect(morro).toMatch(
      /id="home-profile-panel"(?:(?!<\/section>)[\s\S])*href="\/tickets\.html"/u,
    );
    expect(itacare).not.toContain("/tickets.html");
    expect(itacare).not.toContain('data-home-copy="tickets"');

    expect(shell).toContain('id="home-bottom-navigation"');
    expect(shell).toContain('href="/tickets.html"');
    expect(shell).toContain('id="home-profile-panel"');
    expect(shell).toContain('id="home-privacy-button"');
    expect(shell).not.toContain("quick-actions");
    expect(shell).not.toContain("data-assistant-floating-trigger");
  });

  it("starts with a persistent Assistant composer inside the unified dock", async () => {
    const shell = await readRepository(
      "apps/morro-digital-platform/src/layouts/app-shell.ts",
    );

    const composerStart = shell.indexOf('id="assistant-input-area"');
    const composerEnd = shell.indexOf("</div>", composerStart);
    const composer = shell.slice(composerStart, composerEnd);

    expect(shell).toContain("composeUnifiedAssistantDock");
    expect(shell).toContain('id = "unified-assistant-dock"');
    expect(composer).toContain("is-persistent");
    expect(composer).toContain("is-text-voice");
    expect(composer).toContain('data-home-assistant-entry="persistent"');
    expect(composer).toContain('data-assistant-entry-mode="text-voice"');
    expect(composer).toContain('id="assistantInput"');
    expect(composer).toContain("md-assistant-compat-input");
    expect(composer).toContain('id="sendButton"');
    expect(composer).toContain("md-assistant-compat-send");
    expect(composer).toContain('id="voiceButton"');
    expect(composer).toContain("md-assistant-voice-cta");
    expect(composer).toContain(">Fale comigo</span>");
    expect(composer).toContain('placeholder="Pergunte ao Morro Digital..."');
    expect(composer).not.toContain('tabindex="-1"');
    expect(composer).toContain('data-i18n-aria="assistant_send_label"');
    expect(composer).toContain(
      'data-i18n-placeholder="assistant_input_placeholder"',
    );
    expect(composer).toContain('enterkeyhint="send"');
    expect(composer).not.toContain('id="configButton"');
    expect(shell.indexOf('id="configButton"')).toBeGreaterThan(composerEnd);
  });

  it("routes Home navigation through existing product capabilities", async () => {
    const controller = await readRepository(
      "apps/morro-digital-platform/src/home/home-discover-navigation.ts",
    );

    expect(controller).toContain('"morro:explore-reset-requested"');
    expect(controller).not.toContain('"morro:assistant-option-selected"');
    expect(controller).toContain("createManualPlaceSearch()");
    expect(controller).toContain("readSavedPlaces(");
    expect(controller).toContain('type: "show_search_results"');
    expect(controller).toContain("openPrivacyPreferences()");
    expect(controller).not.toContain("profile.html");
    expect(controller).not.toContain("saved.html");
  });

  it("localizes the new Home chrome in PT-BR, EN, ES and HE", async () => {
    const controller = await readRepository(
      "apps/morro-digital-platform/src/home/home-discover-navigation.ts",
    );

    for (const locale of ["pt:", "en:", "es:", "he:"]) {
      expect(controller).toContain(locale);
    }
    expect(controller).toContain("document.documentElement.lang");
    expect(controller).toContain('value.startsWith("he")');
  });

  it("updates Discover category accessible names when the language changes", async () => {
    const entry = await readRepository(
      "apps/morro-digital-platform/src/browser-entry.ts",
    );
    const start = entry.indexOf("function installDiscoverCategoryRail()");
    const end = entry.indexOf("\ninstallDiscoverCategoryRail();", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const attributes = new Map<string, string>();
    const button = {
      dataset: { discoverCategory: "beaches" },
      textContent: "",
      setAttribute: (name: string, value: string) =>
        attributes.set(name, value),
      addEventListener: () => undefined,
    };
    const root = { lang: "pt-BR" };
    let languageChanged = () => undefined;
    const labels = { pt: "Praias", en: "Beaches", es: "Playas", he: "חופים" };
    const categories = (locale: keyof typeof labels) => [
      { value: "beaches", label: labels[locale], count: 8 },
    ];
    const rail = entry.slice(start, end);
    const legacyPage: unknown = rail.includes("legacyPage(")
      ? Reflect.get(
          await import("../map/explore-locations-control.js"),
          "legacyPage",
        )
      : undefined;
    if (rail.includes("legacyPage(")) expect(legacyPage).toBeTypeOf("function");
    runInNewContext(
      transpileModule(`${rail}\ninstallDiscoverCategoryRail();`, {}).outputText,
      {
        document: {
          documentElement: root,
          getElementById: () => ({ querySelectorAll: () => [button] }),
          addEventListener: () => undefined,
        },
        MutationObserver: class {
          constructor(callback: () => undefined) {
            languageChanged = callback;
          }
          observe() {}
        },
        normalizeAssistantVoiceLanguage: (value: string) => value.slice(0, 2),
        getExploreLocationsCategories: categories,
        application: { exploreLocations: { categories } },
        legacyPage,
        getV1ExploreUiCopy,
      },
    );
    for (const [locale, expected] of [
      ["pt-BR", "8 locais"],
      ["en", "8 places"],
      ["es", "8 lugares"],
      ["he", "8 מקומות"],
    ]) {
      root.lang = locale!;
      languageChanged();
      expect(attributes.get("aria-label")).toContain(expected);
    }
    expect(button.textContent).toBe("חופים");
  });

  it("integrates privacy into Settings without removing LGPD choice", async () => {
    const [css, analytics] = await Promise.all([
      readRepository("apps/morro-digital-platform/public/tourist-shell-v2.css"),
      readRepository(
        "apps/morro-digital-platform/src/analytics/browser-analytics.ts",
      ),
    ]);

    expect(css).toMatch(
      /body\[data-md-mode="discover"\]\s+\.analytics-consent-preferences\.is-collapsed\s*\{[^}]*display:\s*none/isu,
    );
    expect(analytics).toContain("installBrowserAnalyticsConsentPreferences");
    expect(analytics).toContain('role", "dialog"');
    expect(analytics).toContain(
      'applyBrowserAnalyticsConsentChoice(controller, "denied")',
    );
    expect(analytics).toContain(
      'applyBrowserAnalyticsConsentChoice(controller, "granted")',
    );
  });

  it("reserves safe-area space for bottom navigation, Assistant and map controls", async () => {
    const css = await readRepository(
      "apps/morro-digital-platform/public/tourist-shell-v2.css",
    );

    expect(css).toContain("--md-home-bottom-nav-height");
    expect(css).toContain("#home-bottom-navigation.md-home-bottom-nav");
    expect(css).toContain(
      "#assistant-input-area.md-assistant-composer.is-compact",
    );
    expect(css).toContain("#globe-map-control.md-map-control-stack");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain(
      "@media (max-height: 34rem) and (orientation: landscape)",
    );
    expect(css).not.toContain("transition: all");
  });

  it("pins Wave A Discover camera, POIs, chips and recenter semantics to the Golden contract", async () => {
    const [runtime, css, staging] = await Promise.all([
      readRepository("apps/morro-digital-platform/src/browser-entry.ts"),
      readRepository("apps/morro-digital-platform/public/tourist-shell-v2.css"),
      readRepository("render.staging.yaml"),
    ]);
    const shell = createAppShellMarkup();

    expect(shell).toContain('id="discover-category-rail"');
    for (const category of [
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
    ]) {
      expect(shell).toContain(`data-discover-category="${category}"`);
    }
    expect(shell).toContain('id="recenter-map-control"');
    expect(shell).toContain('data-map-control="user-location"');
    expect(shell).toContain("Minha localização");
    expect(runtime).toContain('setText("Você está aqui")');
    expect(css).toContain(
      '#globe-map-control [data-map-control="user-location"]',
    );
    expect(css).toContain('#globe-map-control [data-map-control="3d"]');
    expect(runtime).toContain("const DISCOVER_HOME_ZOOM = 14.8");
    expect(runtime).toContain("discoverInitialMarkers()");
    expect(runtime).toContain('"data-discover-poi-count"');
    const controls = await readRepository(
      "apps/morro-digital-platform/src/map/discover-map-controls.ts",
    );
    expect(controls).toContain('"data-geolocation-state"');
    expect(runtime).toContain("installDiscoverRecenterControl");
    expect(css).toContain("UX Design V2 Wave A — Golden Discover convergence");
    expect(css).toContain(".md-discover-category-rail");
    expect(css).toContain("z-index: var(--md-layer-map-control);");
    expect(css).toContain('.morro-explore-marker[data-selected="true"]');
    expect(staging).toContain("mapbox://styles/mapbox/satellite-streets-v12");
    expect(staging).toContain('value: "14.8"');
  });

  it("preserves Wave H map, Weather and map-perspective target selectors", async () => {
    const onboarding = await readRepository(
      "apps/morro-digital-platform/src/onboarding/public-interactive-tour.ts",
    );

    expect(onboarding).toContain(
      'Object.freeze({ selectors: ["#map-container", "#map"] })',
    );
    expect(onboarding).toContain(
      'Object.freeze({ selectors: ["#weather-widget"] })',
    );
    expect(onboarding).toContain(
      'Object.freeze({ selectors: ["#toggle-globe-view"] })',
    );
  });
});

describe("short viewport map controls", () => {
  it.each([
    ["38rem", "portrait"],
    ["38rem", "landscape"],
  ])(
    "applies the %s %s layout to both discovery and selected Place",
    async (height, orientation) => {
      const css = await readRepository(
        "apps/morro-digital-platform/public/tourist-shell-v2.css",
      );
      const media = `@media (max-height: ${height}) and (orientation: ${orientation})`;
      const start = css.lastIndexOf(media);
      expect(start).toBeGreaterThanOrEqual(0);
      const block = css.slice(start, css.indexOf("}", start));
      for (const mode of ["discover", "place"]) {
        expect(block).toContain(
          `body[data-md-mode="${mode}"] #globe-map-control.md-map-control-stack`,
        );
      }
    },
  );
});

const morroPage = {
  destinationTheme: "morro",
  destinationId: "morro-de-sao-paulo",
};

function savedBindings(home: string, fragment: string) {
  if (!/\bsavedPlaceVisible\b/u.test(fragment)) return {};
  const source = createSourceFile("home.ts", home, ScriptTarget.Latest);
  const helpers = source.statements.filter(
    (node) =>
      isFunctionDeclaration(node) && node.name?.text === "savedPlaceVisible",
  );
  expect(helpers).toHaveLength(1);
  const body = helpers[0]!.getText(source).replace(/^export\s+/u, "");
  const savedPlaceVisible: unknown = runInNewContext(
    transpileModule(`(${body})`, {}).outputText,
    {},
  );
  expect(savedPlaceVisible).toBeTypeOf("function");
  return { savedPlaceVisible };
}

describe("saved places read feedback", () => {
  async function readSaved(
    snapshot: string | null,
    locale = "pt",
    unavailable = false,
    denied = false,
  ) {
    const [home, profile] = await Promise.all([
      readRepository(
        "apps/morro-digital-platform/src/home/home-discover-navigation.ts",
      ),
      readRepository("packages/assistant/src/user-profile.ts"),
    ]);
    const copyStart = home.indexOf("const MANUAL_COPY = {");
    const copyEnd =
      home.indexOf("} as const;", copyStart) + "} as const;".length;
    const start = home.indexOf('    if (action === "saved") {');
    const end = home.indexOf(
      '    const form = document.createElement("form");',
      start,
    );
    expect(copyStart).toBeGreaterThan(-1);
    expect(copyEnd).toBeGreaterThan(copyStart);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const statuses: string[] = [];
    const rows: { name: string; category?: string }[] = [];
    let writes = 0;
    let focused = 0;
    const managerExports = {};
    runInNewContext(
      transpileModule(profile, { compilerOptions: { module: 1 } }).outputText,
      { exports: managerExports },
    );
    const storage = {
      getItem: (key: string) => {
        if (key !== "morro_user_profile:" + morroPage.destinationId)
          throw new Error("Unexpected key");
        if (denied) throw new Error("Storage denied");
        if (snapshot === null) return null;
        try {
          const profile: unknown = JSON.parse(snapshot);
          if (profile && typeof profile === "object" && !Array.isArray(profile))
            return JSON.stringify({
              destinationId: morroPage.destinationId,
              profile,
            });
        } catch {
          /* Preserve malformed bytes. */
        }
        return snapshot;
      },
      setItem: () => {
        writes++;
      },
    };
    runInNewContext(
      transpileModule(
        `${home.slice(copyStart, copyEnd)}
const copy = MANUAL_COPY[locale];
const readSavedPlaces = managerExports.readSavedPlaces;
function consumeSaved() { const action = "saved"; ${home.slice(start, end)} }
consumeSaved();`,
        {},
      ).outputText,
      {
        locale,
        managerExports,
        ...savedBindings(home, home.slice(start, end)),
        document: {
          documentElement: { dataset: { ...morroPage } },
          defaultView: { localStorage: unavailable ? undefined : storage },
        },
        showStatus: (copy: () => string) => statuses.push(copy()),
        addRow: (row: { name: string; category?: string }) => rows.push(row),
        close: {
          focus: () => {
            focused++;
          },
        },
      },
    );
    return { statuses, rows, writes, focused };
  }

  it.each(["pt", "en", "es", "he"])(
    "reports unavailable storage as a localized read error in %s",
    async (locale) => {
      const unavailable = await readSaved(null, locale, true);
      const denied = await readSaved(null, locale, false, true);
      const empty = await readSaved(null, locale);
      expect(unavailable.statuses).toEqual(denied.statuses);
      expect(unavailable.statuses).not.toEqual(empty.statuses);
      expect(unavailable.rows).toEqual([]);
      expect(unavailable.writes).toBe(0);
      expect(unavailable.focused).toBe(1);
    },
  );

  it.each(["{broken profile", "null", "[]", '"profile"', "0", "true"])(
    "reports unreadable profile %s without writing it",
    async (snapshot) => {
      const result = await readSaved(snapshot);
      expect(result.statuses).toEqual(
        (await readSaved(null, "pt", false, true)).statuses,
      );
      expect(result.rows).toEqual([]);
      expect(result.writes).toBe(0);
      expect(result.focused).toBe(1);
    },
  );

  it.each([null, "{}", '{"favoritePlaces":[]}'])(
    "preserves a genuinely empty profile %s",
    async (snapshot) => {
      const result = await readSaved(snapshot);
      expect(result.statuses).toEqual((await readSaved(null)).statuses);
      expect(result.rows).toEqual([]);
      expect(result.writes).toBe(0);
    },
  );

  it("preserves canonical identity for saved-place navigation", async () => {
    const place = {
      name: "Farol",
      category: "attractions",
      placeId: "place-a",
      destinationId: "morro-de-sao-paulo",
    };
    const result = await readSaved(JSON.stringify({ favoritePlaces: [place] }));
    expect(result.rows).toEqual([place]);
    expect(result.writes).toBe(0);
  });

  it("reads saved names and categories without persisting visit updates", async () => {
    const result = await readSaved(
      JSON.stringify({
        favoritePlaces: [{ name: "Primeira Praia", category: "beaches" }],
      }),
    );
    expect(result.rows).toEqual([
      { name: "Primeira Praia", category: "beaches" },
    ]);
    expect(result.statuses).not.toEqual((await readSaved(null)).statuses);
    expect(result.writes).toBe(0);
    expect(result.focused).toBe(1);
  });
});

describe("saved-place identity selection", () => {
  it("uses canonical ID, preserves legacy lookup, and rejects other destinations", async () => {
    const home = await readRepository(
      "apps/morro-digital-platform/src/home/home-discover-navigation.ts",
    );
    const start = home.indexOf("    const select = async (place:");
    const end = home.indexOf("    const addRow =", start);
    const commands: unknown[] = [];
    let errors = 0;
    let closed = 0;
    const selectionMode = { current: "saved" };
    const select = runInNewContext(
      transpileModule(home.slice(start, end) + "; select;", {}).outputText,
      {
        get action() {
          return selectionMode.current;
        },
        ...savedBindings(home, home.slice(start, end)),
        document: { documentElement: { dataset: { ...morroPage } } },
        getMorroDigitalApplication: () => ({
          exploreLocations: {
            execute: (command: unknown) => {
              commands.push(command);
              return Promise.resolve(true);
            },
          },
        }),
        showStatus: () => {
          errors++;
        },
        copy: [],
        panelIsCurrent: () => true,
        manualOperationSequence: 0,
        closeManual: () => {
          closed++;
        },
      },
    ) as (place: {
      name: string;
      placeId?: string;
      destinationId?: string;
    }) => Promise<void>;
    await select({
      name: "Farol",
      placeId: "a",
      destinationId: "morro-de-sao-paulo",
    });
    await select({ name: "Farol" });
    await select({ name: "Farol", placeId: "a", destinationId: "itacare" });
    await select({ name: "Farol", placeId: "a" });
    expect(commands).toEqual([
      { type: "select_place_id", placeId: "a" },
      { type: "select_place", place: "Farol" },
    ]);
    expect(errors).toBe(2);
    expect(closed).toBe(2);
    selectionMode.current = "search";
    const search = createManualPlaceSearch(
      createPublicPlaceMapClient(
        async () =>
          new Response(
            JSON.stringify({
              items: [
                {
                  id: "from-search",
                  name: "Farol",
                  category: "beaches",
                  lat: -13.38,
                  lng: -38.92,
                  presentation: { markerKey: "beaches", priority: 1 },
                },
              ],
              nextCursor: null,
            }),
            { status: 200 },
          ),
      ),
    );
    const snapshot = await search("Farol");
    expect(snapshot.source).toBe("canonical");
    expect(snapshot.results).toHaveLength(1);
    await select(snapshot.results[0]!);
    expect(commands.at(-1)).toEqual({
      type: "select_place_id",
      placeId: "from-search",
    });
    expect(closed).toBe(3);
  });
});
