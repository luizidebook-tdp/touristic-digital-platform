import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { ModuleKind, transpileModule } from "typescript";
import { describe, expect, it, vi } from "vitest";
import {
  createEditorialMapLoader,
  createSourceReportedOsmLoader,
} from "../map/public-place-map-client-v2.js";
import { createV1ExploreMarkerElement } from "../map/explore-marker-element.js";
import {
  type DiscoveryOption,
  readPublicPlaceShareId,
} from "../map/explore-locations-control.js";
import { discoveryMatches } from "../map/explore-locations-v1-flow.js";
import {
  resolveExplorePlaceIdentity,
  exploreScope,
  osmEdition,
  publishedOsmIndex,
  uniqueExplorePlaceIdentities,
} from "../map/explore-canonical-identity.js";
import type { HomeDiscoverNavigationController } from "./home-discover-navigation.js";
import { manualSearchResultLabel } from "./manual-place-search.js";

class ElementFixture {
  children: ElementFixture[] = [];
  style = {};
  isConnected = false;
  get parentNode() {
    return this.parent;
  }
  appendChild(node: ElementFixture) {
    this.append(node);
  }
  parent?: ElementFixture;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  listeners = new Map<string, (event: unknown) => void>();
  hidden = false;
  disabled = false;
  value = "";
  textContent = "";
  id = "";
  type = "";
  placeholder = "";
  href = "";
  onclick?: () => void;
  onsubmit?: (event: { preventDefault(): void }) => void;
  oninput?: () => void;
  onchange?: () => void;
  classes = new Set<string>();
  classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, enabled: boolean) =>
      enabled ? this.classes.add(name) : this.classes.delete(name),
  };
  constructor(readonly tagName: string) {}
  append(...nodes: ElementFixture[]) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: ElementFixture[]) {
    this.children = [];
    this.append(...nodes);
  }
  insertBefore(node: ElementFixture, before: ElementFixture) {
    node.parent = this;
    this.children.splice(this.children.indexOf(before), 0, node);
  }
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    delete this.parent;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  get options() {
    return this.children;
  }
  matches(selector: string) {
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    const attr = selector.match(/^\[data-([a-z-]+)(?:="([^"]+)")?\]$/);
    if (attr) {
      const key = attr[1]!.replace(/-([a-z])/g, (_, c: string) =>
        c.toUpperCase(),
      );
      return (
        key in this.dataset &&
        (attr[2] === undefined || this.dataset[key] === attr[2])
      );
    }
    return this.tagName.toLowerCase() === selector;
  }
  querySelectorAll(selector: string): ElementFixture[] {
    return this.children.flatMap((child) => [
      ...(child.matches(selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): ElementFixture | null {
    return this.matches(selector)
      ? this
      : (this.parent?.closest(selector) ?? null);
  }
  addEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners.set(type, fn);
  }
  removeEventListener(type: string) {
    this.listeners.delete(type);
  }
  focus() {}
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const settle = async () => {
  for (let n = 0; n < 10; n++) await Promise.resolve();
};
const places = Array.from({ length: 25 }, (_, index) => ({
  name: `Praia ${index + 1}`,
  category: "beaches",
  latitude: -13.38,
  longitude: -38.91,
}));

type Saved = { name: string; placeId?: string; destinationId?: string };

async function fixture(
  saved: readonly Saved[] = [],
  storage: Pick<Storage, "getItem" | "setItem"> = {
    getItem: () => null,
    setItem: () => {},
  },
) {
  const body = new ElementFixture("BODY");
  const nav = new ElementFixture("NAV");
  nav.id = "home-bottom-navigation";
  for (const action of ["explore", "saved", "promotions", "cart", "profile"]) {
    const button = new ElementFixture("BUTTON");
    button.dataset.homeNavAction = action;
    if (action === "profile") button.id = "home-profile-button";
    nav.append(button);
  }
  const profile = new ElementFixture("SECTION");
  profile.id = "home-profile-panel";
  profile.classList.add("hidden");
  const shortcut = new ElementFixture("BUTTON");
  shortcut.dataset.profileAction = "tours";
  profile.append(shortcut);
  const rail = new ElementFixture("DIV");
  rail.id = "assistant-category-rail";
  const chip = new ElementFixture("BUTTON");
  chip.dataset.assistantCategory = "beaches";
  rail.append(chip);
  body.append(nav, profile, rail);
  const documentListeners = new Map<string, (event: unknown) => void>();
  const rootStyle = new Map<string, { value: string; priority: string }>();
  const document = {
    activeElement: null as ElementFixture | null,
    body,
    documentElement: {
      lang: "pt",
      dataset: { destinationId: "morro-de-sao-paulo" },
      style: {
        getPropertyValue: (name: string) => rootStyle.get(name)?.value ?? "",
        getPropertyPriority: (name: string) =>
          rootStyle.get(name)?.priority ?? "",
        setProperty: (name: string, value: string, priority = "") => {
          if (value) rootStyle.set(name, { value, priority });
          else rootStyle.delete(name);
        },
      },
    },
    defaultView: Object.assign(new EventTarget(), {
      location: { href: "/" },
      localStorage: storage,
    }),
    getElementById: (id: string) => body.querySelector("#" + id),
    querySelectorAll: (selector: string) => body.querySelectorAll(selector),
    createElement: (tag: string): ElementFixture =>
      Object.assign(new ElementFixture(tag.toUpperCase()), {
        ownerDocument: document,
      }),
    addEventListener(type: string, listener: (event: unknown) => void) {
      documentListeners.set(type, listener);
    },
    removeEventListener(type: string) {
      documentListeners.delete(type);
    },
    dispatchEvent: vi.fn(),
  };
  let localeChanged = () => {};
  const execute = vi.fn<(command: unknown) => Promise<boolean>>(
    async () => true,
  );
  const search = vi.fn<
    (
      query: string,
      category: string,
      signal: AbortSignal,
    ) => Promise<{ source: string; results: typeof places }>
  >(async () => ({ source: "map", results: places }));
  const publishedPlaces = vi.fn<() => readonly (Saved & { source: string })[]>(
    () => [],
  );
  const release = vi.fn();
  const focusDiscoveryPoint = vi.fn(() => release);
  const openCurrentOffers = vi.fn(() => false);
  const readLocalEstimate =
    vi.fn<() => { text: string; signal: AbortSignal } | undefined>();
  const exports: Record<string, (...args: unknown[]) => { destroy(): void }> =
    {};
  const source = await readFile(
    new URL("./home-discover-navigation.ts", import.meta.url),
    "utf8",
  );
  runInNewContext(
    transpileModule(source, {
      compilerOptions: { module: ModuleKind.CommonJS, target: 9 },
    }).outputText,
    {
      exports,
      AbortController,
      Element: ElementFixture,
      HTMLElement: ElementFixture,
      Event,
      CustomEvent,
      MutationObserver: class {
        constructor(callback: (records: MutationRecord[]) => void) {
          localeChanged = () => callback([]);
        }
        observe() {}
        disconnect() {}
      },
      require: (name: string) => {
        if (name === "../map/feature-styles.js")
          return {
            createFeatureStyleGate: () => ({
              run: (fn: () => void) => fn(),
              cancel: () => {},
            }),
          };
        if (name === "../map/explore-canonical-identity.js")
          return { resolveExplorePlaceIdentity };
        if (name === "./manual-place-search.js")
          return {
            createManualPlaceSearch: () => search,
            manualSearchResultLabel,
          };
        if (name === "../main.js")
          return {
            getMorroDigitalApplication: () => ({
              exploreLocations: {
                execute,
                publishedPlaces,
                openCurrentOffers,
                focusDiscoveryPoint,
                readLocalEstimate,
              },
            }),
          };
        if (name === "@touristic/assistant")
          return {
            readSavedPlaces: () => ({
              key: "morro_user_profile",
              snapshot: null,
              places: saved,
            }),
          };
        throw new Error("Unexpected import: " + name);
      },
    },
  );
  const controller = exports.installHomeDiscoverNavigation!({
    document,
    openPrivacyPreferences: () => {},
  });
  const panel = () => document.getElementById("home-manual-panel")!;
  const field = (tag: string) => panel().querySelector(tag)!;
  const open = (action = "tours") => {
    const entry = action === "tours" ? "profile" : action;
    nav.listeners.get("click")!({
      target: nav.querySelector(`[data-home-nav-action="${entry}"]`),
    });
    if (action !== "tours") return;
    expect(profile.attributes.get("aria-hidden")).toBe("false");
    profile.listeners.get("click")!({ target: shortcut });
    expect(profile.classList.contains("hidden")).toBe(true);
    expect(panel().hidden).toBe(false);
  };
  const submit = async (query = "Praia", category = "beaches") => {
    field("input").value = query;
    field("select").value = category;
    field("form").onsubmit!({ preventDefault() {} });
    await settle();
  };
  const rows = () =>
    panel()
      .querySelector("ul")!
      .children.map((row) => row.children[0]!);
  const close = () =>
    panel().children.find((child) => child.tagName === "BUTTON")!.onclick!();
  return {
    document,
    documentListeners,
    controller,
    execute,
    publishedPlaces,
    openCurrentOffers,
    focusDiscoveryPoint,
    release,
    readLocalEstimate,
    search,
    panel,
    field,
    open,
    submit,
    rows,
    close,
    destination: (id: string) => {
      document.documentElement.dataset.destinationId = id;
      localeChanged();
    },
    locale: (lang: string) => {
      document.documentElement.lang = lang;
      localeChanged();
    },
  };
}

describe("Home promotions and cart", () => {
  it.each([
    [
      "pt-BR",
      "Promoções",
      "Carrinho",
      "Voltar ao mapa",
      "As promoções ainda não estão disponíveis neste destino. Explore os locais para consultar ofertas publicadas.",
      "O carrinho ainda não está disponível. Nenhuma compra é iniciada aqui.",
    ],
    [
      "en-US",
      "Promotions",
      "Cart",
      "Back to map",
      "Promotions aren’t available at this destination yet. Explore places to see published offers.",
      "The cart isn’t available yet. You can’t start a purchase here.",
    ],
    [
      "es-ES",
      "Promociones",
      "Carrito",
      "Volver al mapa",
      "Las promociones aún no están disponibles en este destino. Explora los lugares para consultar las ofertas publicadas.",
      "El carrito aún no está disponible. Aquí no se inicia ninguna compra.",
    ],
    [
      "he-IL",
      "מבצעים",
      "עגלת קניות",
      "חזרה למפה",
      "מבצעים עדיין לא זמינים ביעד הזה. אפשר לעיין במקומות כדי לראות הצעות שפורסמו.",
      "עגלת הקניות עדיין לא זמינה. אי אפשר להתחיל רכישה כאן.",
    ],
  ] as const)(
    "localizes both panels in %s and returns focus without resetting the map",
    async (locale, promotions, cart, backLabel, promotionsCopy, cartCopy) => {
      const f = await fixture();
      const tabs = f.document.querySelectorAll("[data-home-nav-action]");
      expect(tabs.map((tab) => tab.dataset.homeNavAction)).toEqual([
        "explore",
        "saved",
        "promotions",
        "cart",
        "profile",
      ]);
      const explore = tabs[0]!;
      const mapFocus = vi.spyOn(explore, "focus");
      for (const [action, title, message] of [
        ["promotions", promotions, promotionsCopy],
        ["cart", cart, cartCopy],
      ] as const) {
        f.locale(locale === "pt-BR" ? "en" : "pt");
        f.open(action);
        const back = f.field("[data-home-return-map]");
        f.locale(locale);
        expect(f.panel().hidden).toBe(false);
        expect(f.field("#home-manual-title").textContent).toBe(title);
        expect(f.field("p").attributes.get("role")).toBe("status");
        expect(f.field("p").textContent).toBe(message);
        expect(back.type).toBe("button");
        expect(back.textContent).toBe(backLabel);
        expect(f.panel().querySelector("a")).toBeNull();
        expect(f.panel().querySelector("form")).toBeNull();
        expect(
          tabs.find((tab) => tab.classes.has("is-active"))?.dataset
            .homeNavAction,
        ).toBe(action);
        mapFocus.mockClear();
        back.onclick!();
        expect(f.panel().hidden).toBe(true);
        expect(mapFocus).toHaveBeenCalledExactlyOnceWith({
          preventScroll: true,
        });
        expect(
          tabs.filter((tab) => tab.attributes.has("aria-current")),
        ).toEqual([explore]);
      }
      expect(f.document.dispatchEvent).not.toHaveBeenCalled();
      expect(f.search).not.toHaveBeenCalled();
      expect(f.execute).not.toHaveBeenCalled();
      f.controller.destroy();
    },
  );

  it("routes promotions only to current offers and clears the local cart on invalidation", async () => {
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
    const f = await fixture([], storage);
    f.destination("itacare");
    f.openCurrentOffers.mockReturnValue(true);
    f.open("promotions");
    expect(f.openCurrentOffers).toHaveBeenCalledOnce();
    expect(f.panel().hidden).toBe(true);
    const source = new AbortController();
    const text = "<b>Oferta</b> · Simulação local";
    f.readLocalEstimate.mockReturnValue({ text, signal: source.signal });
    f.open("cart");
    expect(f.field("p").textContent).toBe(text);
    expect(f.panel().querySelector("a")).toBeNull();
    expect(f.panel().querySelector("form")).toBeNull();
    source.abort();
    expect(f.field("p").textContent).not.toContain("Oferta");
    f.readLocalEstimate.mockReturnValue({
      text,
      signal: new AbortController().signal,
    });
    f.open("cart");
    const status = f.field("p");
    expect(status.textContent).toBe(text);
    f.destination("morro-de-sao-paulo");
    expect(f.panel().hidden).toBe(true);
    expect(status.textContent).toBe("");
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(f.document.dispatchEvent).not.toHaveBeenCalled();
    f.controller.destroy();
  });

  it("ignores a stale return button and restores the opening tab on Escape or close", async () => {
    const f = await fixture();
    const tab = (action: string) =>
      f.document.querySelectorAll(`[data-home-nav-action="${action}"]`)[0]!;
    const cartFocus = vi.spyOn(tab("cart"), "focus");
    const promotionsFocus = vi.spyOn(tab("promotions"), "focus");
    f.open("promotions");
    const stale = f.field("[data-home-return-map]");
    f.open("cart");
    stale.onclick!();
    expect(f.panel().hidden).toBe(false);
    expect(tab("cart").attributes.get("aria-current")).toBe("page");
    const event = {
      key: "Escape",
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    f.documentListeners.get("keydown")!(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(f.panel().hidden).toBe(true);
    expect(cartFocus).toHaveBeenCalledOnce();
    expect(tab("explore").attributes.get("aria-current")).toBe("page");
    f.open("promotions");
    f.field("button").onclick!();
    expect(promotionsFocus).toHaveBeenCalledOnce();
    expect(f.document.dispatchEvent).not.toHaveBeenCalled();
    f.controller.destroy();
  });
});

describe("Profile category focus", () => {
  it.each(["morro-de-sao-paulo", "itacare"])(
    "uncovers the focused category without activating it in %s",
    async (destination) => {
      const f = await fixture();
      f.destination(destination);
      const panel = f.document.getElementById("home-profile-panel")!;
      const button = f.document.getElementById("home-profile-button")!;
      const rail = f.document.getElementById("assistant-category-rail")!;
      const chip = rail.querySelector('[data-assistant-category="beaches"]')!;
      const refocus = vi.spyOn(button, "focus");
      f.open("profile");
      const enter = () => rail.listeners.get("focusin")?.({ target: chip });
      enter();
      expect(panel.attributes.get("aria-hidden")).toBe("false");

      f.document.activeElement = chip;
      enter();
      expect(panel.classList.contains("hidden")).toBe(true);
      expect(panel.attributes.get("aria-hidden")).toBe("true");
      expect(button.attributes.get("aria-expanded")).toBe("false");
      expect(f.document.activeElement).toBe(chip);
      expect(refocus).not.toHaveBeenCalled();
      expect(f.execute).not.toHaveBeenCalled();
      f.controller.destroy();
      expect(rail.listeners.has("focusin")).toBe(false);
    },
  );
});

describe("Home search return context", () => {
  it.each([
    ["pt", "Escape"],
    ["en", "close"],
    ["pt", "destination"],
    ["en", "route"],
    ["pt", "mode"],
    ["pt", "hidden"],
    ["pt", "unavailable"],
    ["en", "selection"],
    ["pt", "closed"],
  ] as const)("search conversation %s / %s", async (locale, outcome) => {
    const f = await fixture();
    const doc = f.document;
    f.destination("itacare");
    doc.defaultView.location.href = "/d/itacare/";
    f.locale(locale);
    const conversation = new ElementFixture("SECTION");
    conversation.id = "assistant-messages";
    conversation.isConnected = true;
    conversation.setAttribute("aria-hidden", String(outcome === "hidden"));
    doc.body.append(conversation);
    const profile = doc.getElementById("home-profile-button")!;
    const focus = vi.spyOn(profile, "focus");
    doc.dispatchEvent.mockImplementation((event: Event) => {
      f.documentListeners.get(event.type)?.(event);
      if (event.type === "morro:assistant-close-request")
        conversation.classList.add("hidden");
    });
    if (outcome !== "selection")
      f.search.mockResolvedValueOnce({ source: "canonical", results: [] });
    f.open();
    await f.submit("Concha", "");
    expect(conversation.classList.contains("hidden")).toBe(true);
    expect(f.execute).toHaveBeenCalledWith(
      expect.objectContaining({ type: "show_search_results" }),
    );
    doc.dispatchEvent.mockClear();
    if (outcome === "route") doc.defaultView.location.href = "/";
    if (outcome === "mode") doc.body.dataset.mdMode = "navigation";
    if (outcome === "unavailable")
      Object.assign(doc.documentElement.dataset, {
        destinationState: "unavailable",
      });
    if (outcome === "closed")
      f.documentListeners.get("morro:assistant-close-request")!({});
    if (outcome === "destination") {
      f.destination("morro-de-sao-paulo");
      f.destination("itacare");
    } else if (outcome === "selection") {
      f.rows()[0]!.onclick!();
      await settle();
    } else if (outcome === "Escape") {
      f.documentListeners.get("keydown")!({
        key: "Escape",
        preventDefault() {},
        stopPropagation() {},
      });
    } else f.close();
    expect(f.panel().hidden).toBe(true);
    if (outcome === "Escape" || outcome === "close") {
      expect(focus).toHaveBeenCalledOnce();
      expect(doc.dispatchEvent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          type: "morro:assistant-open-request",
          detail: { preserveFocus: true },
        }),
      );
    } else expect(doc.dispatchEvent).not.toHaveBeenCalled();
    f.controller.destroy();
  });

  it("focuses the visible search result, the paged row or the empty input", async () => {
    const f = await fixture();
    f.open();
    const focus = vi.spyOn(ElementFixture.prototype, "focus");
    try {
      await f.submit();
      expect(focus.mock.contexts.at(-1)).toBe(f.rows()[0]);
      f.panel().querySelector('[data-manual-page="next"]')!.onclick!();
      await settle();
      expect(focus.mock.contexts.at(-1)).toBe(f.rows()[0]);
      f.search.mockResolvedValueOnce({ source: "map", results: [] });
      await f.submit("Unknown");
      expect(focus.mock.contexts.at(-1)).toBe(f.field("input"));
    } finally {
      focus.mockRestore();
      f.controller.destroy();
    }
  });
  it("ignores a superseded response and preserves navigation during a delayed map refresh", async () => {
    const f = await fixture();
    f.open();
    const pending = deferred<{ source: string; results: typeof places }>();
    f.search.mockImplementationOnce(() => pending.promise);
    await f.submit("Old");
    const page = deferred<boolean>();
    f.execute.mockImplementationOnce(() => page.promise);
    await f.submit("New");
    const focus = vi.spyOn(ElementFixture.prototype, "focus");
    try {
      Object.assign(f.document, { activeElement: f.field("select") });
      page.resolve(true);
      await settle();
      pending.resolve({ source: "map", results: [] });
      await settle();
      expect(f.rows()).toHaveLength(20);
      expect(focus).not.toHaveBeenCalled();
    } finally {
      focus.mockRestore();
      f.controller.destroy();
    }
  });
  it.each(["result", "input", "profile"])(
    "hands off focus after selection only while still on the result (%s)",
    async (target) => {
      const f = await fixture();
      const place = { ...places[0]!, placeId: "place-a" };
      f.open();
      f.search.mockResolvedValueOnce({ source: "canonical", results: [place] });
      await f.submit();
      const row = f.rows()[0]!;
      f.document.activeElement = row;
      const detail = f.document.createElement("div");
      detail.id = "assistant-category-results-message";
      detail.dataset.placeId = place.placeId;
      f.document.body.append(detail);
      const focus = vi.spyOn(detail, "focus");
      const response = deferred<boolean>();
      f.execute.mockImplementationOnce(() => response.promise);
      row.onclick!();
      expect(focus).not.toHaveBeenCalled();
      if (target === "input") f.document.activeElement = f.field("input");
      if (target === "profile")
        f.document.activeElement = f.document.getElementById(
          "home-profile-button",
        );
      response.resolve(true);
      await settle();
      expect(f.panel().hidden).toBe(target !== "input");
      expect(focus).toHaveBeenCalledTimes(target === "result" ? 1 : 0);
      f.controller.destroy();
    },
  );
  it.each(["place-toca-do-morcego", "other"])(
    "hands local search focus only to its mapped detail (%s)",
    async (placeId) => {
      const f = await fixture();
      const place = {
        name: "Toca do Morcego",
        category: "attractions",
        source: "local",
        latitude: -13.3766787,
        longitude: -38.9172057,
      };
      f.open();
      f.search.mockResolvedValueOnce({ source: "local", results: [place] });
      await f.submit(place.name, "");
      const row = f.rows()[0]!;
      f.document.activeElement = row;
      const detail = f.document.createElement("div");
      detail.id = "assistant-category-results-message";
      detail.dataset.placeId = placeId;
      f.document.body.append(detail);
      const focus = vi.spyOn(detail, "focus");
      row.onclick!();
      await settle();
      expect(f.execute).toHaveBeenLastCalledWith({
        type: "select_place",
        place: place.name,
        category: place.category,
      });
      expect(f.panel().hidden).toBe(true);
      expect(focus).toHaveBeenCalledTimes(
        placeId === "place-toca-do-morcego" ? 1 : 0,
      );
      f.controller.destroy();
    },
  );
  it("returns focus to Profile when closing manual search", async () => {
    const f = await fixture();
    const profile = f.document.getElementById("home-profile-button")!;
    const focus = vi.spyOn(profile, "focus");
    f.open();
    focus.mockClear();
    f.close();
    expect(f.panel().hidden).toBe(true);
    expect(focus).toHaveBeenCalledOnce();
    f.controller.destroy();
  });
  it("restores submitted results and query after selecting a place without a new search", async () => {
    const f = await fixture();
    f.open();
    await f.submit("Segunda Praia");
    f.rows()[0]!.onclick!();
    await settle();
    expect(f.panel().hidden).toBe(true);
    f.open();
    await settle();
    expect(f.field("input").value).toBe("Segunda Praia");
    expect(f.field("select").value).toBe("beaches");
    expect(f.rows()).toHaveLength(20);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(f.execute.mock.calls.at(-1)![0]).toMatchObject({
      type: "show_search_results",
      query: "Segunda Praia",
    });
  });

  it("preserves an unsubmitted draft separately from the displayed snapshot", async () => {
    const f = await fixture();
    f.open();
    await f.submit();
    f.field("input").value = "Café";
    f.field("select").value = "restaurants";
    f.close();
    f.open();
    await settle();
    expect(f.field("input").value).toBe("Café");
    expect(f.field("select").value).toBe("restaurants");
    expect(f.rows()[0]!.textContent).toContain("Praia 1");
    expect(f.execute.mock.calls.at(-1)![0]).toMatchObject({
      query: "Praia",
      category: "beaches",
    });
    expect(f.search).toHaveBeenCalledTimes(1);
  });

  it("restores page two and waits for its map installation before showing selectable rows", async () => {
    const f = await fixture();
    f.open();
    await f.submit();
    f.panel().querySelector('[data-manual-page="next"]')!.onclick!();
    await settle();
    expect(f.rows()).toHaveLength(5);
    f.rows()[0]!.onclick!();
    await settle();
    const pending = deferred<boolean>();
    f.execute.mockImplementationOnce(() => pending.promise);
    f.open();
    await settle();
    expect(f.rows()).toHaveLength(0);
    expect(f.execute.mock.calls.at(-1)![0]).toMatchObject({
      results: places.slice(20),
    });
    pending.resolve(true);
    await settle();
    expect(f.rows()[0]!.textContent).toContain("Praia 21");
    f.rows()[0]!.onclick!();
    await settle();
    expect(f.execute.mock.calls.at(-1)![0]).toMatchObject({
      type: "select_place",
      place: "Praia 21",
    });
  });

  it("keeps search context across Saved and a hidden locale change", async () => {
    const f = await fixture();
    f.open();
    await f.submit();
    f.open("saved");
    f.locale("en");
    f.open();
    await settle();
    expect(f.field("input").value).toBe("Praia");
    expect(f.field("input").attributes.get("aria-label")).toBe("Place name");
    expect(f.rows()).toHaveLength(20);
    expect(f.search).toHaveBeenCalledTimes(1);
  });

  it("drops results and late callbacks across destinations in one document", async () => {
    const f = await fixture();
    f.open();
    await f.submit("Morro");
    expect(f.rows().length).toBeGreaterThan(0);
    f.close();
    f.document.documentElement.dataset.destinationId = "itacare";
    f.open();
    await settle();
    expect(f.field("input").value).toBe("");
    expect(f.field("select").value).toBe("");
    expect(f.rows()).toHaveLength(0);

    const pending = deferred<{ source: string; results: typeof places }>();
    f.search.mockImplementationOnce(() => pending.promise);
    await f.submit("Itacaré");
    const signal = f.search.mock.calls[1]![2];
    f.destination("ilheus");
    expect(signal.aborted).toBe(true);
    expect(f.panel().hidden).toBe(true);
    f.open();
    pending.resolve({ source: "map", results: places });
    await settle();
    expect(f.field("input").value).toBe("");
    expect(f.rows()).toHaveLength(0);
    expect(f.search).toHaveBeenCalledTimes(2);
  });

  it("aborts an in-flight search on close and ignores its later result", async () => {
    const f = await fixture();
    f.open();
    const pending = deferred<{ source: string; results: typeof places }>();
    f.search.mockImplementationOnce(() => pending.promise);
    await f.submit("Late");
    const signal = f.search.mock.calls[0]![2];
    f.close();
    f.open();
    pending.resolve({ source: "map", results: places });
    await settle();
    expect(signal.aborted).toBe(true);
    expect(f.field("input").value).toBe("Late");
    expect(f.rows()).toHaveLength(0);
  });

  it("ignores old page rejection, row and pager callbacks after reopening", async () => {
    const f = await fixture();
    f.open();
    await f.submit();
    const oldRow = f.rows()[0]!;
    const oldNext = f.panel().querySelector('[data-manual-page="next"]')!;
    const pending = deferred<boolean>();
    f.execute.mockImplementationOnce(() => pending.promise);
    oldNext.onclick!();
    await settle();
    f.close();
    f.open();
    await settle();
    const calls = f.execute.mock.calls.length;
    const status = f.panel().querySelector("p")!.textContent;
    oldRow.onclick!();
    oldNext.onclick!();
    pending.reject(new Error("Old map"));
    await settle();
    expect(f.execute).toHaveBeenCalledTimes(calls);
    expect(f.panel().querySelector("p")!.textContent).toBe(status);
    expect(f.panel().hidden).toBe(false);
  });

  it("does not repopulate a destroyed panel from a late map response", async () => {
    const f = await fixture();
    f.open();
    await f.submit();
    f.close();
    const pending = deferred<boolean>();
    f.execute.mockImplementationOnce(() => pending.promise);
    f.open();
    await settle();
    const panel = f.panel();
    f.controller.destroy();
    pending.resolve(true);
    await settle();
    expect(panel.querySelector("ul")!.children).toHaveLength(0);
  });

  it("keeps a new search status when the previous page request rejects", async () => {
    const f = await fixture();
    f.open();
    await f.submit();
    const page = deferred<boolean>();
    f.execute.mockImplementationOnce(() => page.promise);
    f.panel().querySelector('[data-manual-page="next"]')!.onclick!();
    await settle();
    const search = deferred<{ source: string; results: typeof places }>();
    f.search.mockImplementationOnce(() => search.promise);
    await f.submit("New query");
    const status = f.panel().querySelector("p")!.textContent;
    page.reject(new Error("Old page failed"));
    await settle();
    expect(f.panel().querySelector("p")!.textContent).toBe(status);
    search.resolve({ source: "map", results: places.slice(0, 1) });
    await settle();
    expect(f.rows()).toHaveLength(1);
  });

  it.each(["resolve", "reject"] as const)(
    "does not close or change a later search after old selection %s",
    async (outcome) => {
      const f = await fixture();
      f.open();
      await f.submit();
      const selection = deferred<boolean>();
      f.execute.mockImplementationOnce(() => selection.promise);
      f.rows()[0]!.onclick!();
      await settle();
      const search = deferred<{ source: string; results: typeof places }>();
      f.search.mockImplementationOnce(() => search.promise);
      await f.submit("Next");
      const signal = f.search.mock.calls.at(-1)![2];
      const status = f.panel().querySelector("p")!.textContent;
      if (outcome === "resolve") selection.resolve(true);
      else selection.reject(new Error("Old selection"));
      await settle();
      expect(f.panel().hidden).toBe(false);
      expect(signal.aborted).toBe(false);
      expect(f.panel().querySelector("p")!.textContent).toBe(status);
      search.resolve({ source: "map", results: places.slice(0, 1) });
      await settle();
      expect(f.rows()).toHaveLength(1);
    },
  );
});

describe("Local itinerary", () => {
  const morro = "morro-de-sao-paulo";
  const key = (destination: string) => "local-itinerary:v1:" + destination;
  const saved = [
    { name: "Praia", placeId: "A", destinationId: morro },
    { name: "Praia", placeId: "B", destinationId: morro },
    { name: "Rio", placeId: "A", destinationId: "itacare" },
    { name: "Legacy" },
  ];
  const catalog = saved
    .slice(0, 3)
    .map((place) => ({ ...place, source: "canonical" }));
  async function local(
    data = new Map<string, string>(),
    favorites = saved,
    denied = false,
  ) {
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: vi.fn((k: string, v: string) => {
        if (denied) throw Error("Quota");
        data.set(k, v);
      }),
    };
    const f = await fixture(favorites, storage);
    f.publishedPlaces.mockReturnValue(catalog);
    const page = f.document.documentElement.dataset;
    Object.assign(page, {
      destinationSource: "destination-owner",
      destinationTheme: "morro",
    });
    f.open("saved");
    const buttons = () => f.panel().querySelectorAll("button");
    const click = (label: string) =>
      buttons().find((b) => b.attributes.get("aria-label") === label)!
        .onclick!();
    return { ...f, storage, page, click, buttons, data };
  }
  it("creates, adds, reorders, reloads and removes without changing saved places", async () => {
    const f = await local();
    expect(f.storage.setItem).not.toHaveBeenCalled();
    f.click("Criar roteiro com Praia (A)");
    f.click("Adicionar Praia (B)");
    f.click("Subir Praia (B)");
    expect(f.data.get(key(morro))).toBe('["B","A"]');
    expect(f.rows().map((b) => b.textContent)).toEqual([
      "Praia",
      "Praia",
      "Legacy",
    ]);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
    f.controller.destroy();
    const g = await local(f.data);
    expect(g.field("ol").children.map((row) => row.textContent)).toEqual([
      "Praia (B)",
      "Praia (A)",
    ]);
    g.click("Descer Praia (B)");
    g.click("Remover Praia (A)");
    expect([...g.data]).toEqual([[key(morro), '["B"]']]);
    g.click("Remover Praia (B)");
    expect(g.data.get(key(morro))).toBe("[]");
    expect(g.rows()).toHaveLength(3);
    g.controller.destroy();
  });
  const changed = "morro:explore-state-changed";
  async function cold() {
    const itinerary = key("itacare");
    const data = new Map([[itinerary, '["B","A"]']]);
    const f = await fixture([], {
      getItem: (k) => data.get(k) ?? null,
      setItem: vi.fn((k: string, v: string) => {
        data.set(k, v);
      }),
    });
    Object.assign(f.document.documentElement.dataset, {
      destinationSource: "destination-owner",
      destinationId: "itacare",
    });
    f.publishedPlaces.mockReturnValue([]);
    f.open("saved");
    const rows = () => f.field("ol").children;
    const old = rows()[0]!.querySelector("button")!;
    const signal = () => f.documentListeners.get(changed)?.(new Event(changed));
    const publish = () => {
      f.publishedPlaces.mockReturnValue([
        ...catalog,
        {
          source: "canonical",
          destinationId: "itacare",
          placeId: "B",
          name: "Lago",
        },
      ]);
      signal();
    };
    return { ...f, data, itinerary, rows, old, signal, publish };
  }
  it("refreshes cold itinerary stops in place without writing or reviving detached controls", async () => {
    const f = await cold();
    expect(f.rows().map((r) => r.textContent)).toEqual([
      "Indisponível no momento.",
      "Indisponível no momento.",
    ]);
    f.publish();
    expect(f.rows().map((r) => r.textContent)).toEqual(["Lago", "Rio"]);
    const buttons = f.rows()[0]!.querySelectorAll("button");
    expect(buttons.map((b) => b.attributes.get("aria-label"))).toEqual([
      "Descer Lago",
      "Remover Lago",
    ]);
    f.signal();
    expect(f.rows()[0]!.querySelector("button")).toBe(buttons[0]);
    f.old.onclick!();
    expect(f.document.defaultView.localStorage.setItem).not.toHaveBeenCalled();
    expect(f.field("p").textContent).not.toContain("Reabra");
    buttons[1]!.onclick!();
    expect([...f.data]).toEqual([[f.itinerary, '["A"]']]);
    expect(f.document.defaultView.localStorage.setItem).toHaveBeenCalledTimes(
      1,
    );
    f.close();
    expect(f.documentListeners.has(changed)).toBe(false);
    f.controller.destroy();
  });
  it.each(["destination", "storage", "closed"])(
    "ignores cold itinerary completion after a %s change",
    async (kind) => {
      const f = await cold();
      if (kind === "destination") {
        f.destination(morro);
        expect(f.panel().hidden).toBe(true);
        f.destination("itacare");
      }
      if (kind === "storage") f.data.set(f.itinerary, '["A","B"]');
      if (kind === "closed") f.close();
      f.publish();
      f.old.onclick!();
      expect(
        f.document.defaultView.localStorage.setItem,
      ).not.toHaveBeenCalled();
      expect([...f.data]).toEqual([
        [f.itinerary, kind === "storage" ? '["A","B"]' : '["B","A"]'],
      ]);
      expect(f.rows().some((r) => r.textContent === "Lago")).toBe(false);
      f.controller.destroy();
    },
  );
  it("keeps a published stop readable and movable after unfavoriting", async () => {
    const data = new Map([[key(morro), '["A","B"]']]);
    const f = await local(data, [saved[1]!]);
    expect(f.rows().map((row) => row.textContent)).toEqual(["Praia"]);
    expect(f.field("ol").children.map((row) => row.textContent)).toEqual([
      "Praia (A)",
      "Praia (B)",
    ]);
    expect(f.storage.setItem).not.toHaveBeenCalled();
    f.click("Descer Praia (A)");
    expect(data.get(key(morro))).toBe('["B","A"]');
    f.controller.destroy();
    const g = await local(data);
    expect(g.field("ol").children.map((row) => row.textContent)).toEqual([
      "Praia (B)",
      "Praia (A)",
    ]);
    expect(g.storage.setItem).not.toHaveBeenCalled();
    g.controller.destroy();
  });
  it("uses only the current destination publication even when the withdrawn stop remains saved", async () => {
    const data = new Map([[key(morro), '["A","B"]']]);
    const f = await local(data);
    f.publishedPlaces.mockReturnValue([
      { ...catalog[0]!, source: "local" },
      { ...catalog[1]!, name: "Nome público" },
      catalog[2]!,
    ]);
    f.click("Descer Praia (A)");
    expect(f.storage.setItem).not.toHaveBeenCalled();
    f.open("saved");
    const rows = f.field("ol").children;
    expect(rows.map((row) => row.textContent)).toEqual([
      "Indisponível no momento.",
      "Nome público",
    ]);
    expect(
      rows[0]!.querySelectorAll("button").map((b) => b.textContent),
    ).toEqual(["Remover"]);
    expect(data.get(key(morro))).toBe('["A","B"]');
    f.click("Remover Indisponível no momento.");
    expect(data.get(key(morro))).toBe('["B"]');
    expect(f.buttons().some((b) => b.textContent.startsWith("Adicionar"))).toBe(
      false,
    );
    f.controller.destroy();
  });
  it("partitions the same ID by destination and refuses stale controls", async () => {
    const f = await local();
    f.click("Criar roteiro com Praia (A)");
    f.page.destinationId = "itacare";
    f.click("Remover Praia (A)");
    f.open("saved");
    expect(f.field("ol").children).toHaveLength(0);
    f.click("Criar roteiro com Rio");
    expect([...f.data]).toEqual([
      [key(morro), '["A"]'],
      [key("itacare"), '["A"]'],
    ]);
    f.data.set(key("itacare"), "[]");
    f.click("Remover Rio");
    expect(f.storage.setItem).toHaveBeenCalledTimes(2);
    expect(f.execute).not.toHaveBeenCalled();
    f.controller.destroy();
  });
  it("rejects ambiguous entries, corrupted order and failed writes", async () => {
    const distinct = await local(new Map(), [...saved, saved[0]!]);
    distinct.click("Criar roteiro com Praia");
    expect(distinct.data.get(key(morro))).toBe('["B"]');
    distinct.controller.destroy();
    const f = await local(new Map(), [...saved, saved[0]!], true);
    expect(
      f
        .buttons()
        .some((b) => b.textContent.startsWith("Criar roteiro com Praia (A)")),
    ).toBe(false);
    f.click("Criar roteiro com Praia");
    expect(f.field("ol").children).toHaveLength(0);
    expect(f.field("p").textContent).toContain("Não foi possível");
    f.data.set(key(morro), '["A","A"]');
    f.open("saved");
    expect(f.panel().querySelector("ol")).toBeNull();
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    f.controller.destroy();
  });
});

const discoveryRuntime = {
  osmEdition,
  publishedOsmIndex,
  uniqueExplorePlaceIdentities,
};
const emptyPublishedPort = {
  loadPublishedLocations: () => Promise.resolve(),
  publishedPlaces: () => [],
  createInitialDiscoveryMarkers: (markers: readonly unknown[]) => markers,
};

function expectPanelTitle(panel: ElementFixture, title: string) {
  const headings = panel.querySelectorAll("h2");
  expect(headings.map((node) => node.textContent)).toEqual([title]);
  expect(headings[0]?.id).toBe("home-manual-title");
  expect(panel.getAttribute("aria-labelledby")).toBe("home-manual-title");
}

it("editorial discovery isolates marker, direct link and search across owners and locales", async () => {
  const f = await fixture();
  const root = f.document.documentElement;
  Object.assign(root.dataset, { destinationSource: "destination-owner" });
  f.document.body.dataset.mdMode = "discover";
  f.search.mockResolvedValue({ source: "map", results: [] });
  const mapContainer = new ElementFixture("DIV");
  const point = { latitude: -13.38, longitude: -38.91 };
  const context = (id: string) => ({
    source: "destination-owner",
    destination: {
      id,
      center: point,
      radiusMeters: 3000,
      modules: { map: true },
    },
  });
  let owner = context("itacare");
  let choices: readonly DiscoveryOption[] = [];
  f.destination(owner.destination.id);
  const key = (id: string) => "editorial:" + id + ":pt-br:osm:node:91";
  const location = {
    search:
      "?" +
      new URLSearchParams({ editorial: key("morro-de-sao-paulo") }).toString(),
  };
  let foreign = false;
  const fetchPage = vi.fn(async () => {
    const destinationId = foreign ? "itacare" : owner.destination.id;
    return Response.json({
      nextCursor: null,
      items: [
        {
          destinationId,
          ...point,
          kind: "editorial",
          category: "beaches",
          role: "representative",
          locale: "pt-br",
          revision: 7,
          osmVersion: 3,
          sourceReference: "osm:node:91",
          editorialKey: key(destinationId),
          creditText: "© OpenStreetMap contributors · ODbL-1.0",
          fields: {
            title: "Teste <b>" + destinationId,
            description: "<img onerror=bad>",
            attributionUrl: "https://www.openstreetmap.org/copyright",
            license: "ODbL-1.0",
            attribution: "© OpenStreetMap contributors",
          },
        },
      ],
    });
  });
  const source = await readFile(
    new URL("../browser-entry.ts", import.meta.url),
    "utf8",
  );
  const block = source.slice(
    source.indexOf("function installDiscoverPoiMarkers("),
    source.indexOf("async function installGrantedCurrentLocationMarker("),
  );
  let update = () => {};
  let stateChanged = () => {};
  const mounted = new Set<ElementFixture>();
  class Marker {
    constructor(readonly options: { element: ElementFixture }) {}
    setLngLat(position: number[]) {
      expect(position).toEqual([point.longitude, point.latitude]);
      return this;
    }
    addTo() {
      this.options.element.isConnected = true;
      mounted.add(this.options.element);
    }
    remove() {
      this.options.element.isConnected = false;
      mounted.delete(this.options.element);
    }
  }
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
  const state = () => mapContainer.attributes.get("data-editorial-state");
  vi.stubGlobal("document", f.document);
  try {
    const install = runInNewContext(
      transpileModule(block, { compilerOptions: { target: 9 } }).outputText +
        "\ninstallDiscoverPoiMarkers",
      {
        window: { location, addEventListener() {}, removeEventListener() {} },
        document: f.document,
        HTMLElement: ElementFixture,
        URLSearchParams,
        AbortController,
        application: {
          exploreLocations: {
            ...emptyPublishedPort,
            setDiscoveryOptions: (items: readonly DiscoveryOption[]) => {
              choices = items;
            },
            getDiscoverySelection: () =>
              discoveryMatches(choices, owner.destination.id, ""),
          },
        },
        homeNavigation: f.controller,
        MutationObserver: class {
          constructor(fn: () => void) {
            update = fn;
          }
          observe(target: unknown, options: MutationObserverInit) {
            if (
              target === root &&
              options.attributeFilter?.includes("data-destination-state")
            )
              stateChanged = update;
          }
          disconnect() {}
        },
        mapContainer,
        activeDiscoverPoiMarkers: [],
        ...discoveryRuntime,
        initialDiscoverLocations: [],
        createV1ExploreMarkerElement,
        createEditorialMapLoader: () => createEditorialMapLoader(fetchPage),
        createSourceReportedOsmLoader: () => async () => {
          throw Error("Not enabled");
        },
        DISCOVER_POI_CATEGORIES: [
          "beaches",
          "restaurants",
          "hotels",
          "attractions",
          "nightlife",
          "shops",
          "transport",
        ],
        exploreScope,
      },
    ) as (
      map: Record<string, never>,
      sdk: { Marker: typeof Marker },
      current: () => typeof owner,
    ) => () => void;
    const dispose = install({}, { Marker }, () => owner);
    await vi.waitFor(() => expect(state()).toBe("ready"));
    expect(f.panel().hidden).toBe(true);
    const marker = [...mounted][0]!;
    expect(marker.dataset.canonicalPlaceId).toBeUndefined();
    const credit = mapContainer.querySelector("a")!;
    expect(credit.textContent).toBe("© OpenStreetMap");
    expect(credit.href).toBe("https://www.openstreetmap.org/copyright");
    expect(Reflect.get(credit.style, "cssText")).toContain(
      "bottom:calc(var(--md-safe-bottom,0px) + 2px)",
    );
    expect(root.style.getPropertyValue("--md-shell-bottom")).toBe(
      "calc(var(--md-safe-bottom,0px) + 28px)",
    );
    f.document.activeElement = marker;
    const refocus = vi.spyOn(marker, "focus");
    marker.listeners.get("click")!(event);
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(f.panel().querySelector("img")).toBeNull();
    expectPanelTitle(f.panel(), "Teste <b>itacare");
    expect(f.panel().querySelector("a")?.textContent).toContain(
      "OpenStreetMap",
    );
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.focusDiscoveryPoint).toHaveBeenCalledOnce();
    f.close();
    expect(f.release).toHaveBeenCalledWith(true);
    expect(refocus).toHaveBeenCalledOnce();
    f.open();
    expectPanelTitle(f.panel(), "Buscar lugares");
    await f.submit("teste", "");
    expect(f.field("p").textContent).toBe("OpenStreetMap · 1");
    const link = f.field("a");
    expect(link.attributes.get("href")).toBe(
      "?" + new URLSearchParams({ editorial: key("itacare") }).toString(),
    );
    link.listeners.get("click")!(event);
    expectPanelTitle(f.panel(), "Teste <b>itacare");
    expect(f.panel().querySelectorAll("h2").at(-1)?.textContent).toBe(
      "Teste <b>itacare",
    );
    expect(f.focusDiscoveryPoint).toHaveBeenCalledTimes(2);
    const previous = await fetchPage();
    const late = deferred<Response>();
    let pendingSignal: AbortSignal | null | undefined;
    fetchPage.mockImplementationOnce(async (...args: unknown[]) => {
      pendingSignal = (args[1] as RequestInit).signal;
      return late.promise;
    });
    update();
    expect(state()).toBe("loading");
    owner = context("morro-de-sao-paulo");
    f.destination(owner.destination.id);
    update();
    expect(mounted.size).toBe(0);
    expect(f.panel().children).toHaveLength(0);
    expect(pendingSignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(state()).toBe("ready"));
    const currentMarker = [...mounted][0]!;
    late.resolve(previous);
    await settle();
    expect(state()).toBe("ready");
    expect([...mounted]).toEqual([currentMarker]);
    expectPanelTitle(f.panel(), "Teste <b>morro-de-sao-paulo");
    expect(f.panel().querySelectorAll("h2").at(-1)?.textContent).toBe(
      "Teste <b>morro-de-sao-paulo",
    );
    marker.listeners.get("click")!(event);
    expect(
      f.execute.mock.calls.map(([cmd]) => (cmd as { type: string }).type),
    ).toEqual(["show_search_results"]);
    f.close();
    const requests = fetchPage.mock.calls.length;
    const dataset: DOMStringMap = root.dataset;
    dataset.destinationState = "unavailable";
    currentMarker.listeners.get("click")!(event);
    expect(f.panel().hidden).toBe(true);
    stateChanged();
    expect(mounted.size).toBe(0);
    expect(mapContainer.children).toHaveLength(0);
    expect(fetchPage).toHaveBeenCalledTimes(requests);
    delete dataset.destinationState;
    stateChanged();
    await vi.waitFor(() => expect(state()).toBe("ready"));
    expect(fetchPage).toHaveBeenCalledTimes(requests + 1);
    expect(mounted.size).toBe(1);
    expect(f.panel().querySelectorAll("h2").at(-1)?.textContent).toBe(
      "Teste <b>morro-de-sao-paulo",
    );
    expect(f.execute).toHaveBeenCalledTimes(1);
    foreign = true;
    update();
    expect(f.panel().hidden).toBe(true);
    await vi.waitFor(() => expect(state()).toBe("unavailable"));
    expect(mounted.size).toBe(0);
    expect(mapContainer.children).toHaveLength(0);
    foreign = false;
    update();
    await vi.waitFor(() => expect(state()).toBe("ready"));
    f.locale("en");
    update();
    expect(f.panel().hidden).toBe(true);
    expect(mounted.size).toBe(0);
    await vi.waitFor(() => expect(state()).toBe("unavailable"));
    dispose();
  } finally {
    vi.unstubAllGlobals();
    f.controller.destroy();
  }
});

it("filters published editorial categories without commercial map results", async () => {
  const f = await fixture();
  const destinationId = "itacare";
  f.destination(destinationId);
  f.search.mockResolvedValue({ source: "map", results: [] });
  const categories = ["beaches", "restaurants", "hotels"] as const;
  const point = { latitude: -14.28, longitude: -38.99 };
  const load = createEditorialMapLoader(async () =>
    Response.json({
      nextCursor: null,
      items: categories.map((category, index) => {
        const sourceReference = "osm:node:" + String(91 + index);
        return {
          destinationId,
          ...point,
          kind: "editorial",
          category,
          role: "representative",
          locale: "pt-br",
          revision: 1,
          osmVersion: 1,
          sourceReference,
          editorialKey:
            "editorial:" + destinationId + ":pt-br:" + sourceReference,
          creditText: "© OpenStreetMap contributors · ODbL-1.0",
          fields: {
            title: "Local " + category,
            attributionUrl: "https://www.openstreetmap.org/copyright",
            license: "ODbL-1.0",
            attribution: "© OpenStreetMap contributors",
          },
        };
      }),
    }),
  );
  const context = {
    source: "destination-owner",
    destination: {
      id: destinationId,
      name: "Itacaré",
      countryCode: "BR",
      timezone: "America/Bahia",
      currency: "BRL",
      center: point,
      radiusMeters: 3000,
      modules: { map: true },
    },
  } satisfies Parameters<typeof load>[0];
  const abort = new AbortController();
  const controller =
    f.controller as unknown as HomeDiscoverNavigationController;
  try {
    const catalog = await load(
      context,
      "pt-BR",
      [-39.01, -14.3, -38.97, -14.26],
      abort.signal,
    );
    controller.setEditorial(catalog);
    f.open();
    const names = () =>
      f
        .panel()
        .querySelectorAll("ul")
        .find((list) => list.attributes.get("aria-label") === "OpenStreetMap")
        ?.children.map((row) => row.children[0]?.textContent) ?? [];
    expect(f.field("select").children.map((option) => option.value)).toEqual([
      "",
      "beaches",
      "restaurants",
      "tours",
      "hotels",
    ]);
    for (const category of categories) {
      await f.submit("Local", category);
      expect(names()).toEqual(["Local " + category]);
      expect(f.execute.mock.calls.at(-1)?.[0]).toMatchObject({
        type: "show_search_results",
        results: [],
      });
      expect(f.field("p").textContent).toBe("OpenStreetMap · 1");
    }
    await f.submit("Local", "tours");
    expect(names()).toEqual([]);
    await f.submit("Local", "");
    expect(names()).toEqual(categories.map((category) => "Local " + category));
    f.locale("en");
    expect(f.field("select").children.at(-1)?.textContent).toBe("Hotels");
    f.locale("pt");
    const raw = await createSourceReportedOsmLoader(async () =>
      Response.json({
        destinationId,
        source: {
          provider: "openstreetmap",
          license: "ODbL-1.0",
          attribution: "© OpenStreetMap contributors",
          attributionUrl: "https://www.openstreetmap.org/copyright",
          receivedAt: "2026-12-29T07:20:07.253Z",
        },
        availability: "fresh",
        collectionVersion: "a".repeat(64),
        items: [93, 94].map((id) => ({
          ...point,
          kind: "osm-source-reported",
          sourceReference: "osm:node:" + id,
          osmVersion: 1,
          positionKind: "node",
          category: "hotels",
          title: id === 93 ? "Local duplicate" : "Local S",
        })),
        nextCursor: null,
      }),
    )(context, "pt-BR", [-39.01, -14.3, -38.97, -14.26], abort.signal);
    controller.setSourceReported(
      raw,
      new Set(catalog.search().map((i) => i.sourceReference)),
    );
    const canonical = {
      ...point,
      source: "canonical" as const,
      category: "hotels",
      destinationId,
      placeId: "place-c",
      name: "Local C",
    };
    f.search.mockResolvedValueOnce({
      source: "canonical",
      results: [canonical],
    });
    await f.submit("Local", "hotels");
    expect(f.rows()).toHaveLength(1);
    expect(f.rows()[0]?.textContent).toContain("Local C");
    expect(names()).toEqual(["Local hotels", "Local S"]);
    expect(f.field("p").textContent).toContain("OpenStreetMap · 2");
    expect(f.execute.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "show_search_results",
      results: [canonical],
    });
  } finally {
    abort.abort();
    controller.destroy();
  }
});

it("filters editorial markers without mixing legacy or commercial results", () =>
  exerciseDiscovery(false));
it("gates initial Leaflet source and editorial loaders across destination changes", () =>
  exerciseDiscovery(true));

async function exerciseDiscovery(initialLeaflet: boolean) {
  const f = await fixture();
  const root = f.document.documentElement;
  root.style.setProperty("--md-shell-bottom", "17px", "important");
  const destinationId = "itacare";
  Object.assign(root.dataset, {
    destinationId,
    destinationSource: "destination-owner",
  });
  f.document.body.dataset.mdMode = "discover";
  const mapContainer = new ElementFixture("DIV");
  const point = { latitude: -14.28, longitude: -38.99 };
  let owner = {
    source: "destination-owner",
    destination: {
      id: destinationId,
      center: point,
      radiusMeters: 3000,
      modules: { map: true },
    },
  };
  const items = [
    { editorialKey: "hotel", name: "Memtawai", category: "hotels" },
    { editorialKey: "restaurant", name: "Café", category: "restaurants" },
  ].map((item) => ({
    ...item,
    ...point,
    destinationId,
    osmVersion: 1,
    creditText: "© OpenStreetMap contributors · ODbL-1.0",
  }));
  let sync = () => {};
  let refresh = () => {};
  const created = new Map<string, ElementFixture>();
  const mounted = new Set<ElementFixture>();
  const selected: string[] = [];
  const search = (query = "", category = "") =>
    items.filter(
      (item) =>
        item.name.toLowerCase().includes(query.toLowerCase()) &&
        (!category || item.category === category),
    );
  const catalog = { search, fromLink: () => null };
  Object.assign(items[0]!, { sourceReference: "osm:node:91" });
  Object.assign(items[1]!, { sourceReference: "osm:node:92" });
  let sourceEnabled = false;
  const sourceSelected: string[] = [];
  let choices: readonly DiscoveryOption[] = [];
  const sourceItems = [
    {
      ...point,
      destinationId,
      osmVersion: 1,
      positionKind: "node",
      sourceKey: "itacare:osm:node:91",
      sourceReference: "osm:node:91",
      name: "Duplicate hotel",
      category: "hotels",
    },
    {
      ...point,
      destinationId,
      osmVersion: 1,
      positionKind: "node",
      sourceKey: "itacare:osm:node:93",
      sourceReference: "osm:node:93",
      name: "New shop",
      category: "shops",
    },
  ];
  const sourceCatalog = {
    availability: "stale",
    select: (key: string) =>
      sourceItems.find((item) => item.sourceKey === key) ?? null,
    notice: () => ["Dados não verificados", "desatualizado"],
    search: (query = "", category = "") =>
      sourceItems.filter(
        (item) =>
          item.name.toLowerCase().includes(query.toLowerCase()) &&
          (!category || item.category === category),
      ),
  };
  class Marker {
    constructor(readonly options: { element: ElementFixture }) {}
    setLngLat() {
      return this;
    }
    addTo() {
      this.options.element.isConnected = true;
      mounted.add(this.options.element);
      return this;
    }
    remove() {
      this.options.element.isConnected = false;
      mounted.delete(this.options.element);
    }
  }
  const source = await readFile(
    new URL("../browser-entry.ts", import.meta.url),
    "utf8",
  );
  const block = source.slice(
    source.indexOf("function installDiscoverPoiMarkers("),
    source.indexOf("async function installGrantedCurrentLocationMarker("),
  );
  const requests: AbortSignal[] = [];
  const install = runInNewContext(
    transpileModule(block, { compilerOptions: { target: 9 } }).outputText +
      "\ninstallDiscoverPoiMarkers",
    {
      window: {
        location: { search: "" },
        addEventListener() {},
        removeEventListener() {},
      },
      document: f.document,
      HTMLElement: ElementFixture,
      URLSearchParams,
      AbortController,
      application: {
        exploreLocations: {
          ...emptyPublishedPort,
          getDiscoverySelection: () =>
            discoveryMatches(
              choices,
              owner.destination.id,
              JSON.parse(mapContainer.dataset.exploreCriteria ?? "[]") as {
                kind: "category" | "search";
                value: string;
              }[],
            ),
          setDiscoveryOptions: (items: readonly DiscoveryOption[]) => {
            choices = items;
          },
        },
      },
      homeNavigation: {
        setEditorial: (current: typeof catalog | null) => (key: string) => {
          if (current?.search().some((item) => item.editorialKey === key))
            selected.push(key);
        },
        setSourceReported:
          (current: typeof sourceCatalog | null) => (key: string) => {
            if (current?.select(key)) sourceSelected.push(key);
          },
      },
      MutationObserver: class {
        constructor(readonly callback: () => void) {}
        observe(target: unknown, options: MutationObserverInit) {
          if (target === mapContainer) {
            expect(options.attributeFilter).toEqual(
              expect.arrayContaining([
                "data-explore-state",
                "data-explore-stage",
                "data-explore-criteria",
              ]),
            );
            sync = this.callback;
          }
          if (target === root) refresh = this.callback;
        }
        disconnect() {}
      },
      mapContainer,
      activeDiscoverPoiMarkers: [],
      ...discoveryRuntime,
      initialDiscoverLocations: [
        { id: "legacy", label: "Legacy", position: point },
      ],
      createV1ExploreMarkerElement: (model: { id: string }) => {
        const element = new ElementFixture("BUTTON");
        element.dataset.markerId = model.id;
        created.set(model.id, element);
        return element;
      },
      createEditorialMapLoader:
        () =>
        async (...args: [unknown, unknown, unknown, AbortSignal]) => {
          requests.push(args[3]);
          return catalog;
        },
      createSourceReportedOsmLoader:
        () =>
        async (...args: [unknown, unknown, unknown, AbortSignal]) => {
          requests.push(args[3]);
          if (!sourceEnabled) throw Error("Not enabled");
          return sourceCatalog;
        },
      DISCOVER_POI_CATEGORIES: [
        "beaches",
        "restaurants",
        "hotels",
        "attractions",
        "nightlife",
        "shops",
        "transport",
      ],
      exploreScope,
    },
  ) as (
    map: Record<string, never>,
    sdk: { Marker: typeof Marker },
    current: () => typeof owner,
    sourceScopeOnly: boolean,
  ) => () => void;
  const changeDestination = (id: string, radiusMeters: number) => {
    owner = {
      ...owner,
      destination: { ...owner.destination, id, radiusMeters },
    };
    root.dataset.destinationId = id;
  };
  if (initialLeaflet) changeDestination("wide", 35000);
  const dispose = install({}, { Marker }, () => owner, initialLeaflet);
  try {
    if (initialLeaflet) {
      expect(requests).toHaveLength(0);
      for (const radius of [99, 200.5, 3001]) {
        changeDestination("outside", radius);
        refresh();
        expect(requests).toHaveLength(0);
      }
      changeDestination(destinationId, 3000);
      refresh();
      expect(requests).toHaveLength(2);
    }
    await vi.waitFor(() =>
      expect(mapContainer.attributes.get("data-editorial-state")).toBe("ready"),
    );
    const visible = () =>
      [...mounted].map((element) => element.dataset.markerId).sort();
    const creditHidden = () => mapContainer.querySelector("a")?.hidden;
    const set = (
      category: string,
      criteria: unknown,
      state = "ready",
      stage = "places",
      markerCount = 0,
      tourState = "idle",
    ) => {
      Object.assign(mapContainer.dataset, {
        exploreCategory: category,
        exploreCriteria: JSON.stringify(criteria),
        exploreState: state,
        exploreStage: stage,
        mapMarkerCount: String(markerCount),
        tourState,
      });
      sync();
    };
    const hotel = [{ kind: "category", value: "hotels" }];
    const query = [...hotel, { kind: "search", value: "Memtawai" }];
    expect(visible()).toEqual([
      "explore:hotel",
      "explore:restaurant",
      "legacy",
    ]);
    expect(creditHidden()).toBe(false);
    set("hotels", hotel);
    expect(visible()).toEqual(["explore:hotel"]);
    expect(creditHidden()).toBe(false);
    set("search", query);
    expect(visible()).toEqual(["explore:hotel"]);
    const event = { preventDefault() {}, stopPropagation() {} };
    created.get("explore:restaurant")!.listeners.get("click")!(event);
    created.get("explore:hotel")!.listeners.get("click")!(event);
    expect(selected).toEqual(["hotel"]);
    for (const criteria of [
      [
        { kind: "category", value: "restaurants" },
        { kind: "search", value: "Memtawai" },
      ],
      [...hotel, { kind: "nearby", value: "5" }],
      [...hotel, { kind: "filter", value: "pool" }],
    ]) {
      set("search", criteria);
      expect(visible()).toEqual([]);
      expect(creditHidden()).toBe(true);
      expect(root.style.getPropertyValue("--md-shell-bottom")).toBe(
        "calc(var(--md-safe-bottom,0px) + 28px)",
      );
    }
    set("restaurants", hotel);
    expect(visible()).toEqual([]);
    set("hotels", hotel, "loading");
    expect(visible()).toEqual([]);
    set("hotels", hotel, "error");
    expect(visible()).toEqual([]);
    set("hotels", hotel, "ready", "detail");
    expect(visible()).toEqual([]);
    set("hotels", hotel, "ready", "places", 1);
    expect(visible()).toEqual(["explore:hotel"]);
    set("hotels", hotel, "ready", "places", 0, "active");
    expect(visible()).toEqual([]);
    expect(creditHidden()).toBe(true);
    expect(root.style.getPropertyValue("--md-shell-bottom")).toBe("17px");
    expect(root.style.getPropertyPriority("--md-shell-bottom")).toBe(
      "important",
    );
    created.get("explore:hotel")!.listeners.get("click")!(event);
    expect(selected).toEqual(["hotel"]);
    set("hotels", hotel);
    expect(visible()).toEqual(["explore:hotel"]);
    sourceItems.push({
      ...sourceItems[0]!,
      positionKind: "node",
      sourceKey: "itacare:osm:node:94",
      sourceReference: "osm:node:94",
      name: "Memtawai",
    });
    sourceEnabled = true;
    refresh();
    await vi.waitFor(() =>
      expect(mapContainer.attributes.get("data-osm-source-state")).toBe(
        "ready",
      ),
    );
    const mixedMarkers = [
      "explore:hotel",
      "explore:hotels:osm-source:itacare:osm:node:94",
    ];
    set("hotels", hotel);
    expect(visible()).toEqual(mixedMarkers);
    set("search", [], "ready", "places", 1);
    expect(visible()).toEqual([
      ...mixedMarkers,
      "explore:restaurant",
      "explore:shops:osm-source:itacare:osm:node:93",
    ]);
    set("places", [], "ready", "menu", 1);
    expect(visible()).toEqual([
      ...mixedMarkers,
      "explore:restaurant",
      "explore:shops:osm-source:itacare:osm:node:93",
    ]);
    expect(creditHidden()).toBe(false);
    set("places", [], "ready", "detail", 1);
    expect(visible()).toEqual([]);
    for (const stage of ["filters", "places"]) {
      set("hotels", hotel, "ready", stage, 1);
      expect(visible()).toEqual(mixedMarkers);
    }
    set("search", query, "ready", "places", 1);
    expect(visible()).toEqual(mixedMarkers);
    set(
      "search",
      [...hotel, { kind: "search", value: "Duplicate" }],
      "ready",
      "places",
      1,
    );
    expect(visible()).toEqual([]);
    const hotelChoices = choices.filter((x) => x.category === "hotels");
    expect(hotelChoices.map((x) => x.value)).toEqual([
      "hotel",
      "itacare:osm:node:94",
    ]);
    expect(created.has("explore:hotels:osm-source:itacare:osm:node:91")).toBe(
      false,
    );
    set("shops", [{ kind: "category", value: "shops" }]);
    expect(visible()).toEqual(["explore:shops:osm-source:itacare:osm:node:93"]);
    expect(choices.map((x) => x.value)).toEqual([
      "hotel",
      "restaurant",
      "itacare:osm:node:93",
      "itacare:osm:node:94",
    ]);
    set("shops", [{ kind: "category", value: "shops" }], "ready", "filters");
    expect(visible()).toEqual(["explore:shops:osm-source:itacare:osm:node:93"]);
    set("shops", [
      { kind: "category", value: "shops" },
      { kind: "filter", value: "fashion" },
    ]);
    expect(visible()).toEqual([]);
    set("shops", [{ kind: "category", value: "shops" }]);
    const shop = choices.find((x) => x.category === "shops")!;
    expect(shop).toMatchObject({
      ...point,
      action: "source",
      positionKind: "node",
      sourceReference: "osm:node:93",
      approximate: false,
    });
    const before = owner;
    owner = {
      ...owner,
      destination: { ...owner.destination, radiusMeters: 2300 },
    };
    shop.select();
    expect(sourceSelected).toEqual([]);
    owner = before;
    const oldLang = root.lang;
    root.lang = "es";
    shop.select();
    expect(sourceSelected).toEqual([]);
    root.lang = oldLang;
    expect(shop.label).toContain("Dados não verificados · desatualizado");
    shop.select();
    expect(sourceSelected.splice(0)).toEqual(["itacare:osm:node:93"]);
    const sourceMarker = created.get(
      "explore:shops:osm-source:itacare:osm:node:93",
    )!;
    expect(
      sourceMarker.children.some((child) => child.textContent === "OSM"),
    ).toBe(false);
    expect(sourceMarker.attributes.get("aria-label")).toContain(
      "Dados não verificados",
    );
    expect(mapContainer.querySelector("a")?.textContent).toBe(
      "© OpenStreetMap",
    );
    expect(mapContainer.querySelector("a")?.href).toBe(
      "https://www.openstreetmap.org/copyright",
    );
    sourceMarker.listeners.get("click")!(event);
    expect(sourceSelected).toEqual(["itacare:osm:node:93"]);
    set("shops", [{ kind: "category", value: "shops" }], "ready", "places", 1);
    expect(visible()).toEqual(["explore:shops:osm-source:itacare:osm:node:93"]);
    if (initialLeaflet) {
      expect(requests).toHaveLength(4);
      expect(requests.at(-1)?.aborted).toBe(false);
      changeDestination("wide", 35000);
      refresh();
      expect(requests.every((signal) => signal.aborted)).toBe(true);
      expect(requests).toHaveLength(4);
      expect(visible()).toEqual([]);
      expect(mapContainer.querySelector("a")).toBeNull();
      sourceMarker.listeners.get("click")!(event);
      expect(sourceSelected).toEqual(["itacare:osm:node:93"]);
    }
    if (!initialLeaflet) {
      sourceEnabled = false;
      changeDestination("morro-de-sao-paulo", 3000);
      refresh();
      await vi.waitFor(() =>
        expect(mapContainer.attributes.get("data-editorial-state")).toBe(
          "ready",
        ),
      );
      set("hotels", hotel, "ready", "places", 1);
      expect(visible()).toEqual([]);
      set("search", query, "ready", "places", 1);
      expect(visible()).toEqual([]);
    }
    Object.assign(root.dataset, { destinationState: "unavailable" });
    refresh();
    expect(visible()).toEqual([]);
    expect(mapContainer.querySelector("a")).toBeNull();
    expect(root.style.getPropertyValue("--md-shell-bottom")).toBe("17px");
    expect(root.style.getPropertyPriority("--md-shell-bottom")).toBe(
      "important",
    );
    expect(choices).toEqual([]);
    shop.select();
    expect(sourceSelected).toEqual(["itacare:osm:node:93"]);
  } finally {
    dispose();
    f.controller.destroy();
  }
}

it("restores Morro unless the published current selection resolves the only link", async () => {
  const source = await readFile(
    new URL("../browser-entry.ts", import.meta.url),
    "utf8",
  );
  const block = source.slice(
    source.indexOf("async function shouldRestoreMorro("),
    source.indexOf("function installDiscoverPoiMarkers("),
  );
  const restore = runInNewContext(
    transpileModule(block, { compilerOptions: { target: 9 } }).outputText +
      "\nshouldRestoreMorro",
    { URLSearchParams },
  ) as (search: string, initial: () => Promise<boolean>) => Promise<boolean>;
  const invalid = async () => false;
  const valid = async () => true;
  for (const search of [
    "?editorial=invalid",
    "?editorial=editorial:itacare:pt-br:osm:node:91",
    "?editorial=editorial:morro-de-sao-paulo:en-us:osm:node:91",
  ])
    expect(await restore(search, invalid)).toBe(true);
  expect(await restore("?editorial=x&editorial=x", valid)).toBe(true);
  expect(await restore("?editorial=", valid)).toBe(true);
  expect(
    await restore(
      "?editorial=editorial:morro-de-sao-paulo:pt-br:osm:node:91",
      valid,
    ),
  ).toBe(false);
});

it.each([true, false])(
  "rechecks Morro availability after editorial cancellation (unavailable=%s)",
  async (unavailable) => {
    const source = await readFile(
      new URL("../browser-entry.ts", import.meta.url),
      "utf8",
    );
    const helper = source.slice(
      source.indexOf("async function shouldRestoreMorro("),
      source.indexOf("function installDiscoverPoiMarkers("),
    );
    const guard = source.slice(
      source.indexOf(
        "  const sharedPlaceId =",
        source.indexOf("const restoreOptions ="),
      ),
      source.indexOf(
        "  homeRuntimeReady = true;",
        source.indexOf("const restoreOptions ="),
      ),
    );
    const activeDestination = { id: "morro-de-sao-paulo" };
    const dataset: DOMStringMap = {
      destinationId: activeDestination.id,
      destinationSource: "destination-owner",
    };
    const pending = deferred<boolean>();
    const initialEditorialLink = vi.fn(() => pending.promise);
    const restoreTouristExperienceSnapshot = vi.fn();
    const completion = runInNewContext(
      transpileModule(helper + "\n(async () => {\n" + guard + "\n})();", {
        compilerOptions: { target: 9 },
      }).outputText,
      {
        URLSearchParams,
        useMorroSnapshot: true,
        initialEditorialLink,
        activeDestination,
        resolvedDestination: { destination: activeDestination },
        document: { documentElement: { dataset } },
        readPublicPlaceShareId,
        window: {
          location: new URL("https://example.test/?editorial=invalid"),
        },
        restoreTouristExperienceSnapshot,
        restoreOptions: {},
      },
    ) as Promise<void>;
    expect(initialEditorialLink).toHaveBeenCalledOnce();
    if (unavailable) dataset.destinationState = "unavailable";
    pending.resolve(false);
    await completion;
    expect(restoreTouristExperienceSnapshot).toHaveBeenCalledTimes(
      unavailable ? 0 : 1,
    );
  },
);

it("lists source OSM separately and never selects a source duplicate of verified editorial", async () => {
  const f = await fixture();
  const id = "itacare";
  f.destination(id);
  f.search.mockResolvedValue({ source: "map", results: [] });
  const point = { latitude: -14.28, longitude: -38.99 };
  const context = {
    source: "destination-owner" as const,
    destination: {
      id,
      name: "Itacaré",
      countryCode: "BR",
      timezone: "America/Bahia",
      currency: "BRL",
      center: point,
      radiusMeters: 3000,
      modules: { map: true },
    },
  };
  const source = {
    provider: "openstreetmap",
    license: "ODbL-1.0",
    attribution: "© OpenStreetMap contributors",
    attributionUrl: "https://www.openstreetmap.org/copyright",
    receivedAt: "2026-12-29T07:20:07.253Z",
  };
  const items = [
    {
      kind: "osm-source-reported",
      sourceReference: "osm:node:91",
      osmVersion: 1,
      title: "Duplicate hotel",
      category: "hotels",
      ...point,
      positionKind: "node",
    },
    {
      kind: "osm-source-reported",
      sourceReference: "osm:node:93",
      osmVersion: 1,
      title: "New shop",
      category: "shops",
      ...point,
      positionKind: "node",
    },
  ];
  const load = createSourceReportedOsmLoader(async () =>
    Response.json({
      destinationId: id,
      source,
      availability: "fresh",
      collectionVersion: "a".repeat(64),
      items,
      nextCursor: null,
    }),
  );
  const abort = new AbortController();
  const controller =
    f.controller as unknown as HomeDiscoverNavigationController;
  try {
    const catalog = await load(
      context,
      "pt-BR",
      [-39.01, -14.3, -38.97, -14.26],
      abort.signal,
    );
    const select = controller.setSourceReported(
      catalog,
      new Set(["osm:node:91"]),
    );
    f.open();
    expect(f.field("select").children.map((option) => option.value)).toContain(
      "shops",
    );
    await f.submit("New", "shops");
    const list = f
      .panel()
      .querySelectorAll("ul")
      .find((list) => list.attributes.get("aria-label") === "OpenStreetMap")!;
    expect(list.children.map((row) => row.children[0]?.textContent)).toEqual([
      "New shop",
    ]);
    expect(list.children[0]?.children[1]?.textContent).toContain(
      "Dados não verificados",
    );
    select("itacare:osm:node:91");
    expect(
      f
        .panel()
        .querySelectorAll("h2")
        .some((x) => x.textContent === "Duplicate hotel"),
    ).toBe(false);
    expect(f.focusDiscoveryPoint).not.toHaveBeenCalled();
    const result = list.children[0]!.querySelector("button")!;
    result.listeners.get("click")!({});
    expectPanelTitle(f.panel(), "New shop");
    expect(f.focusDiscoveryPoint).toHaveBeenCalledOnce();
    f.close();
    result.listeners.get("click")!({});
    expect(f.focusDiscoveryPoint).toHaveBeenCalledOnce();
    select("itacare:osm:node:93");
    await settle();
    expect(f.focusDiscoveryPoint).toHaveBeenCalledTimes(2);
    expect(
      f
        .panel()
        .querySelectorAll("h2")
        .some((x) => x.textContent === "New shop"),
    ).toBe(true);
    expect(
      f
        .panel()
        .querySelectorAll("a")
        .map((x) => x.href),
    ).toContain("https://www.openstreetmap.org/copyright");
    f.locale("en");
    expectPanelTitle(f.panel(), "New shop");
    controller.setSourceReported(null);
    expect(f.release).toHaveBeenCalledWith(false);
    expect(f.panel().hidden).toBe(true);
    f.open();
    expectPanelTitle(f.panel(), "Find places");
  } finally {
    abort.abort();
    controller.destroy();
  }
});

it("returns focus to the remounted source pin on explicit close only", async () => {
  const f = await fixture();
  f.destination("itacare");
  const controller =
    f.controller as unknown as HomeDiscoverNavigationController;
  const point = { destinationId: "itacare", sourceReference: "osm:node:94" };
  const select = controller.setSourceReported({
    select: () => point,
    render: (node: ElementFixture) => {
      node.append(f.document.createElement("h2"));
      return true;
    },
    search: () => [],
  } as unknown as Parameters<typeof controller.setSourceReported>[0]);
  const pin = (id: string) => {
    const button = f.document.createElement("button");
    button.dataset.markerId = "explore:hotels:osm-source:" + id;
    button.isConnected = true;
    f.document.body.append(button);
    return button;
  };
  const key = "itacare:osm:node:94";
  const original = pin(key);
  f.document.activeElement = original;
  select(key);
  original.remove();
  original.isConnected = false;
  const other = vi.spyOn(pin("ilheus:osm:node:94"), "focus");
  const hidden = pin(key);
  hidden.hidden = true;
  const hiddenFocus = vi.spyOn(hidden, "focus");
  const live = pin(key);
  const focus = vi.spyOn(live, "focus");
  const profile = vi.spyOn(
    f.document.getElementById("home-profile-button")!,
    "focus",
  );
  try {
    f.close();
    expect(focus).toHaveBeenCalledOnce();
    expect(profile).not.toHaveBeenCalled();
    expect(hiddenFocus).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    select(key);
    controller.setSourceReported(null);
    expect(focus).toHaveBeenCalledOnce();
  } finally {
    controller.destroy();
  }
});

it.each(["source", "editorial"])(
  "requests walking only for the current %s detail by gesture",
  async (kind) => {
    const f = await fixture();
    const id = "itacare";
    f.destination(id);
    const root = f.document.documentElement;
    const page: DOMStringMap = root.dataset;
    page.destinationSource = "destination-owner";
    const controller =
      f.controller as unknown as HomeDiscoverNavigationController;
    const item = {
      name: "Ponto",
      destinationId: id,
      sourceReference: "osm:node:91",
      latitude: -14.28,
      longitude: -38.99,
    };
    const select = vi.fn(() => item);
    const catalog = {
      select,
      availability: "fresh",
      search: () => [],
      render: (node: ElementFixture) => {
        const title = f.document.createElement("h2");
        title.textContent = item.name;
        node.append(title);
        return true;
      },
    };
    const open = () =>
      kind === "source"
        ? controller.setSourceReported(
            catalog as unknown as Parameters<
              typeof controller.setSourceReported
            >[0],
          )("point")
        : controller.setEditorial(
            catalog as unknown as Parameters<typeof controller.setEditorial>[0],
          )("point");
    const action = () =>
      f
        .panel()
        .querySelectorAll("button")
        .find((x) => x.textContent === "Como chegar a pé");
    const events = () =>
      f.document.dispatchEvent.mock.calls
        .map(([event]) => event as CustomEvent<unknown>)
        .filter((x) => x.type === "morro:navigation-requested");
    try {
      open();
      expect(action()).toBeUndefined();
      page.directionsOwner = id;
      open();
      const stale = action()!;
      expect(stale).toBeDefined();
      expect(events()).toEqual([]);
      open();
      stale.onclick!();
      expect(events()).toEqual([]);
      page.directionsOwner = "ilheus";
      action()!.onclick!();
      expect(events()).toEqual([]);
      page.directionsOwner = id;
      const go = action()!;
      go.onclick!();
      go.onclick!();
      expect(events().map((e) => e.detail)).toEqual([
        {
          destination: { latitude: item.latitude, longitude: item.longitude },
          source: "discovery-point",
        },
      ]);
      expect(f.panel().hidden).toBe(false);
      const view = f.document.defaultView;
      f.release.mockClear();
      view.dispatchEvent(
        new CustomEvent("navigationStatusChanged", {
          detail: { phase: "failed" },
        }),
      );
      expect(f.panel().hidden).toBe(false);
      expect(action()).toBe(go);
      expect(f.release).not.toHaveBeenCalled();
      go.onclick!();
      expect(events()).toHaveLength(2);
      view.dispatchEvent(new Event("navigationStarted"));
      expect(f.panel().hidden).toBe(true);
      expect(f.release).toHaveBeenCalledWith(false);
      open();
      action()!.onclick!();
      f.close();
      open();
      view.dispatchEvent(new Event("navigationStarted"));
      expect(f.panel().hidden).toBe(false);
      if (kind === "source") {
        catalog.availability = "stale";
        open();
        expect(action()).toBeUndefined();
      }
    } finally {
      controller.destroy();
    }
  },
);
