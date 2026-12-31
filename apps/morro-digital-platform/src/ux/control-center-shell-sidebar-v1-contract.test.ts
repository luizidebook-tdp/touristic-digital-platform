import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const html = readFileSync(
  new URL("../../../control-center/public/index.html", import.meta.url),
  "utf8",
);
const css = readFileSync(
  new URL(
    "../../../control-center/public/control-center-shell-v1.css",
    import.meta.url,
  ),
  "utf8",
);
const shell = readFileSync(
  new URL(
    "../../../control-center/public/control-center-shell-v1.js",
    import.meta.url,
  ),
  "utf8",
);

const groups = ["Visão geral", "Destino", "CRM", "Afiliados", "Plataforma"];

describe("Home business KPI semantics", () => {
  const source = readFileSync(
    new URL(
      "../../../control-center/public/control-center-home-overview-v1.js",
      import.meta.url,
    ),
    "utf8",
  );
  const build = runInNewContext(
    source.replaceAll("export ", "") + "\nbuildHomeModelV1;",
    {},
  ) as (input: object) => {
    metrics: Array<{
      key: string;
      label: string;
      value: string;
      state: string;
      hint: string;
    }>;
  };
  it("identifies linked-user businesses and keeps the authoritative total", () => {
    const metric = build({
      dashboard: { summary: { businesses: 2 }, businesses: Array(15).fill({}) },
    }).metrics[0];
    expect(metric?.label).toBe("Empresas");
    expect(metric?.value).toBe("2");
    expect(metric?.hint).toBe("Total global · Com usuários vinculados");
  });
  it.each([undefined, null])(
    "keeps missing totals unavailable (%s)",
    (businesses) => {
      expect(
        build({ dashboard: { summary: { businesses } } }).metrics[0],
      ).toMatchObject({ value: "—", state: "unavailable" });
    },
  );
  it("preserves a genuine zero and does not present global totals as destination totals", () => {
    expect(
      build({ dashboard: { summary: { businesses: 0 } } }).metrics[0]?.value,
    ).toBe("0");
    expect(
      build({
        dashboard: { summary: { businesses: 2 } },
        destinations: [{ id: "a" }],
        destinationAvailable: true,
        scope: { scope: "destination", destinationId: "a" },
      }).metrics[0],
    ).toMatchObject({ value: "—", state: "unavailable" });
  });
});

const legacyViews: Record<string, string> = {
  global: "overview",
  overview: "overview",
  businesses: "businesses",
  users: "users",
  affiliates: "affiliates",
  crm: "crm",
  products: "products",
  offers: "products",
  reservations: "reservations",
  ticketing: "ticketing",
  checkin: "ticketing",
  orders: "orders",
  payments: "financial",
  refunds: "financial",
  commissions: "financial",
  support: "support",
  audit: "audit",
  system: "system",
  settings: "settings",
};

const navigation = runInNewContext(
  shell.slice(
    shell.indexOf("const groups = ["),
    shell.indexOf("const iconPaths"),
  ) + "\n({groups, allItems});",
  {},
) as {
  groups: Array<{ key: string; label: string }>;
  allItems: Array<{
    key: string;
    label: string;
    view?: string;
    scope?: string;
    disabled?: boolean;
    legacy?: boolean;
  }>;
};

describe("Control Center UX V1 shell contract", () => {
  it("composes exactly five ordered roots and preserves every legacy shortcut", () => {
    expect(navigation.groups.map((group) => group.label)).toEqual(groups);
    for (const [key, view] of Object.entries(legacyViews)) {
      const matches = navigation.allItems.filter((item) => item.key === key);
      expect(matches).toHaveLength(1);
      expect(matches[0]?.view).toBe(view);
    }
    expect(new Set(navigation.allItems.map((item) => item.key)).size).toBe(
      navigation.allItems.length,
    );
    expect(
      navigation.allItems.find((item) => item.key === "overview")?.scope,
    ).toBe("destination");
    expect(
      navigation.allItems.find((item) => item.key === "global")?.scope,
    ).toBeUndefined();
    expect(
      navigation.allItems.find((item) => item.key === "businesses")?.label,
    ).toContain("global");
    expect(
      navigation.allItems.filter((item) => item.legacy).map((item) => item.key),
    ).toEqual([
      "products",
      "offers",
      "reservations",
      "ticketing",
      "checkin",
      "orders",
      "payments",
      "refunds",
      "commissions",
    ]);
  });

  it("does not map unimplemented scoped modules to global endpoints", () => {
    expect(
      navigation.allItems.find((item) => item.key === "destination-content"),
    ).toMatchObject({ view: "content", scope: "destination" });
    for (const key of [
      "destination-settings",
      "crm-contacts",
      "crm-proposals",
      "crm-contracts",
      "affiliate-conversions",
      "affiliate-commissions",
      "affiliate-settings",
      "affiliate-self",
      "integrations",
    ]) {
      const item = navigation.allItems.find((entry) => entry.key === key);
      expect(item?.disabled).toBe(true);
      expect(item?.view).toBeUndefined();
    }
    expect(shell).toContain("Indisponível");
    expect(shell).toContain("readableDestinations.has(id)");
    expect(shell).toContain("Acessos globais existentes");
    expect(css).toContain(".nav-group-items[hidden]");
  });

  it("renders the complete primary topbar and removes operational SHA from prominence", () => {
    for (const id of [
      "global-scope",
      "destination-selector",
      "global-search",
      "notification-button",
      "profile-button",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }

    expect(html).toContain("Touristic Digital Platform");
    expect(html).toContain('class="brand-wordmark__mark"');
    expect(html).toContain('id="release-chip" class="technical-meta" hidden');
    expect(html).toContain(
      'placeholder="Pesquisar empresa, afiliado, reserva, pedido..."',
    );
    expect(html).toContain('class="topbar-line-icon"');
    expect(html).toContain('data-scope="global"');
  });

  it("keeps the sidebar below the topbar and independently scrollable", () => {
    expect(css).toContain("--md-sidebar-width: 224px");
    expect(css).toContain("--md-topbar-height: 64px");
    expect(css).toContain("inset: var(--md-topbar-height) auto 0 0");
    expect(css).toContain("overflow-y: auto");
    expect(css).toContain("overflow-x: hidden");
    expect(css).toContain("overscroll-behavior: contain");
    expect(css).toContain("scrollbar-gutter: stable");
    expect(css).toContain("env(safe-area-inset-bottom)");
    expect(css).toContain("overflow: auto");
  });

  it("uses the governed V2 light shell tokens and active navigation treatment", () => {
    expect(css).toContain("--md-bg: #f7fafc");
    expect(css).toContain("--md-surface: #ffffff");
    expect(css).toContain("--md-text: #07152f");
    expect(css).toContain("--md-primary: #056fb5");
    expect(css).toContain("--md-primary-soft: #e8f6fb");
    expect(css).toContain("--md-border: #dce6f1");
    expect(css).toContain("--md-success: #16794b");
    expect(css).toContain("--md-warning: #d97706");
    expect(css).toContain("--md-danger: #d92d20");
    expect(css).toContain("--md-purple: #6d5ce8");
    expect(css).toContain("--md-radius-lg: 12px");
    expect(css).toContain('nav-item[aria-current="page"]');
    expect(css).not.toContain("linear-gradient");
  });

  it("supports tablet drawer, mobile simplification and keyboard focus visibility", () => {
    expect(css).toContain("@media (max-width: 1199px)");
    expect(css).toContain("@media (max-width: 767px)");
    expect(css).toContain("@media (max-width: 430px)");
    expect(css).toContain(
      "grid-template-columns: 44px minmax(132px, 1fr) 44px auto;",
    );
    expect(css).toContain(".scope-button {\n    display: none;");
    expect(css).toContain(".scope-controls {\n    display: flex;");
    expect(css).toContain(".brand-wordmark {\n    display: none;");
    expect(css).toContain(
      ".destination-control,\n  .destination-control select {\n    max-width: none;",
    );
    expect(css).toContain("outline: 3px solid var(--md-focus)");
    expect(shell).toContain('event.key !== "Escape"');
    expect(shell).toContain('scrollIntoView({ block: "nearest"');
    expect(shell).toContain('setAttribute("aria-current", "page")');
    expect(shell).toContain('setAttribute("aria-expanded"');
    expect(shell).toContain('"/api/admin/v1/destinations"');
    expect(shell).toContain('"md:destination-context-changed"');
    expect(shell).toContain("destinationScopeKey");
    expect(shell).toContain("destinationContextKey");
  });

  it("expands only a newly active navigation group and preserves manual collapse", () => {
    const syncSource = shell.slice(
      shell.indexOf("function syncActive()"),
      shell.indexOf("\nfunction changeScope("),
    );
    const expanded: string[] = [];
    let selected = "global";
    const nodes = ["global", "crm"].map((key) => ({
      dataset: { shellKey: key },
      disabled: false,
      classList: { toggle() {} },
      setAttribute() {},
      removeAttribute() {},
      closest() {
        return key;
      },
    }));
    const sync = runInNewContext(
      "let lastActiveNavKey = null;\n" + syncSource + "\nsyncActive;",
      {
        nav: {
          querySelectorAll() {
            return nodes;
          },
        },
        selectedItem() {
          return { key: selected };
        },
        setGroupExpanded(group: string, value: boolean) {
          if (value) expanded.push(group);
        },
      },
    ) as () => void;
    sync();
    sync();
    selected = "crm";
    sync();
    sync();
    expect(expanded).toEqual(["global", "crm"]);
    expect(shell).toContain('aria-expanded="false"><span class="nav-icon">');
    expect(shell).toContain(`'" hidden>' +`);
  });

  it("preserves unique legacy routes used by the current runtime", () => {
    for (const route of [
      "overview",
      "businesses",
      "users",
      "affiliates",
      "crm",
      "products",
      "reservations",
      "ticketing",
      "orders",
      "financial",
      "support",
      "audit",
      "system",
      "settings",
    ]) {
      expect(shell).toContain(`view: "${route}"`);
    }
  });
});

describe("Destination context hydration", () => {
  const source = shell.slice(
    shell.indexOf("function changeScope("),
    shell.indexOf("\nfunction closeSidebar("),
  );

  it.each([
    ["revoked", "destination", "a", ["b"], 200, "a", "unavailable"],
    ["forbidden", "destination", "a", [], 403, "a", "unavailable"],
    ["service failure", "destination", "a", [], 503, "a", "unavailable"],
    ["empty", "destination", "a", [], 200, "a", "unavailable"],
    ["missing ID", "destination", "", ["b"], 200, "", "unavailable"],
    ["valid", "destination", "a", ["a", "b"], 200, "a", "ready"],
    ["initial global", "global", "", ["b"], 200, "b", "ready"],
    ["stale global", "global", "a", ["b"], 200, "a", "unavailable"],
    ["valid global", "global", "a", ["a", "b"], 200, "a", "ready"],
  ] as const)(
    "preserves explicit scope and context: %s",
    async (_case, scope, storedId, ids, status, expectedId, expectedState) => {
      const storage = new Map<string, string>([["scope", scope]]);
      if (storedId) storage.set("destination", storedId);
      const option = { value: "", textContent: "", disabled: false };
      const select = {
        dataset: { scope: "", state: "" },
        disabled: false,
        title: "",
        value: "",
        options: [] as (typeof option)[],
        replaceChildren(...options: (typeof option)[]) {
          this.options = options;
        },
        querySelector() {
          return this.options.find((entry) => entry.value === "") ?? null;
        },
      };
      const pressed: string[] = [];
      const announcements: unknown[] = [];
      let linkRefreshes = 0;
      const hydrate = runInNewContext(
        'const destinationScopeKey = "scope"; const destinationContextKey = "destination"; const selectedNavKey = "nav"; let readableDestinations = new Set(); let activeContentDestinations = new Set(); let destinationLoadState = "loading"; let pendingOverviewSection = null;\n' +
          source +
          "\n({ hydrateDestinationSelector, selectDestinationContext });",
        {
          sessionStorage: {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
          },
          destinationSelector: select,
          globalScope: {
            setAttribute(_name: string, value: string) {
              pressed.push(value);
            },
          },
          document: { createElement: () => ({ ...option }) },
          shellAuth: {
            secureFetch: async () => ({
              ok: status === 200,
              json: async () => ({ destinations: ids.map((id) => ({ id })) }),
            }),
          },
          routeFromHash: () => "overview",
          refreshDestinationLinks: () => linkRefreshes++,
          dispatchEvent: (event: unknown) => announcements.push(event),
          CustomEvent: class {
            constructor(
              public type: string,
              public init: object,
            ) {}
          },
        },
      ) as {
        hydrateDestinationSelector: () => Promise<void>;
        selectDestinationContext: (id: string) => void;
      };
      const pending = hydrate.hydrateDestinationSelector();
      expect(select.dataset.state).toBe("loading");
      expect(select.disabled).toBe(true);
      await pending;
      expect(storage.get("scope")).toBe(scope);
      expect(storage.get("destination") ?? "").toBe(expectedId);
      expect(select.dataset.state).toBe(expectedState);
      expect(select.value).toBe(expectedState === "ready" ? expectedId : "");
      expect(select.disabled).toBe(ids.length === 0);
      expect(pressed.at(-1)).toBe(String(scope === "global"));
      expect(linkRefreshes).toBe(2);
      expect(announcements).toHaveLength(scope === "destination" ? 1 : 0);
      if (expectedState === "unavailable" && ids.length) {
        hydrate.selectDestinationContext(ids[0]);
        expect(storage.get("destination")).toBe(ids[0]);
        expect(storage.get("scope")).toBe("destination");
        expect(select.dataset.state).toBe("ready");
        expect(select.value).toBe(ids[0]);
      }
    },
  );
});

const routeSource = readFileSync(
  new URL(
    "../../../control-center/public/control-center-route.js",
    import.meta.url,
  ),
  "utf8",
).replace(/^export /gm, "");
const dispatcher = readFileSync(
  new URL("../../../control-center/public/control-center.js", import.meta.url),
  "utf8",
);
const openHashSource = dispatcher.slice(
  dispatcher.indexOf("function openHash("),
  dispatcher.indexOf("\nlet searchTimer;"),
);
const shellRouteSource = shell.slice(
  shell.indexOf("function routeFromHash("),
  shell.indexOf("\nfunction selectedItem("),
);

describe("Control Center route consumers", () => {
  it.each([
    "query=Sambass",
    "categoryId=restaurants",
    "destinationId=morro",
    "publicationState=published",
    "locationStatus=confirmed",
    "query=A%3AB%3FC%26D&destinationId=morro&categoryId=restaurants&publicationState=published",
    "query=A:B?C",
  ])(
    "keeps filtered business routes in both content and sidebar: %s",
    (query) => {
      const hash = `#businesses?${query}`;
      const renders: unknown[] = [];
      const route: unknown = runInNewContext(
        routeSource +
          shellRouteSource +
          openHashSource +
          "\nopenHash(hash); routeFromHash();",
        {
          invalidateSearch() {},
          hash,
          location: { hash },
          readControlCenterPreferences: () => ({ defaultView: "overview" }),
          pageCopy: { businesses: true, overview: true },
          render: (view: string, detail: string | undefined) =>
            renders.push({ view, detail }),
        },
      );
      expect(route).toBe("businesses");
      expect(renders).toEqual([{ view: "businesses", detail: undefined }]);
      expect(
        runInNewContext(routeSource + "\nparseControlCenterHash(hash).query", {
          hash,
        }),
      ).toBe(query);
    },
  );

  it.each([
    [
      "#businesses:encoded%3Aid?query=A:B",
      "overview",
      "businesses",
      "encoded%3Aid",
    ],
    ["", "settings", "settings", undefined],
    ["#unknown?query=x", "overview", "overview", undefined],
    ["#businesses", "overview", "businesses", undefined],
  ])(
    "preserves details, defaults and unknown-route fallback: %s",
    (hash, defaultView, view, detail) => {
      const renders: unknown[] = [];
      runInNewContext(routeSource + openHashSource + "\nopenHash(hash)", {
        invalidateSearch() {},
        hash,
        readControlCenterPreferences: () => ({ defaultView }),
        pageCopy: { businesses: true, settings: true, overview: true },
        render: (view: string, detail: string | undefined) =>
          renders.push({ view, detail }),
      });
      expect(renders).toEqual([{ view, detail }]);
    },
  );
});

function sourceFunction(source: string, name: string) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`Missing function ${name}`);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function searchHarness() {
  type Response = { results: { title: string }[] };
  const requests = new Map<string, ReturnType<typeof deferred<Response>>>();
  let onInput = () => {};
  let timer: (() => Promise<void>) | undefined;
  const input = {
    value: "",
    addEventListener(_key: string, callback: () => void) {
      onInput = callback;
    },
  };
  const results = { hidden: true, innerHTML: "" };
  const invalidate = runInNewContext(
    dispatcher.slice(
      dispatcher.indexOf("let searchTimer;"),
      dispatcher.indexOf('searchResults.addEventListener("click"'),
    ) + "\ninvalidateSearch;",
    {
      searchInput: input,
      searchResults: results,
      escapeHtml: String,
      clearTimeout() {
        timer = undefined;
      },
      setTimeout(callback: () => Promise<void>) {
        timer = callback;
      },
      api(path: string) {
        const request = deferred<Response>();
        requests.set(path, request);
        return request.promise;
      },
    },
  ) as () => void;
  return {
    results,
    invalidate,
    input(value: string) {
      input.value = value;
      onInput();
    },
    start() {
      if (!timer) throw new Error("No scheduled search");
      const callback = timer;
      timer = undefined;
      return callback();
    },
    request(query: string) {
      const request = requests.get(`/search?q=${query}`);
      if (!request) throw new Error("No request");
      return request;
    },
  };
}

describe("Control Center async generation isolation", () => {
  it("obsolete overview cannot change headings after owner projections finish", async () => {
    const source = readFileSync(
      new URL(
        "../../../control-center/public/control-center-home-overview-v1.js",
        import.meta.url,
      ),
      "utf8",
    );
    const response = deferred<Record<string, unknown>>();
    let current = true;
    let modelBuilt = false;
    const render = runInNewContext(
      sourceFunction(source, "renderHomeOverviewV1") +
        "\nrenderHomeOverviewV1;",
      {
        buildHomeModelV1() {
          modelBuilt = true;
          throw new Error("Obsolete render reached model");
        },
      },
    ) as (ctx: object) => Promise<void>;
    const work = render({
      api: () => response.promise,
      isCurrent: () => current,
      content: {},
    });
    current = false;
    response.resolve({ data: [], destinations: [], entries: [] });
    await work;
    expect(modelBuilt).toBe(false);
  });

  it.each([false, true])(
    "obsolete CMS response cannot mount content or start legacy fallback (reject=%s)",
    async (reject) => {
      const source = readFileSync(
        new URL(
          "../../../control-center/public/control-center-business-cms.js",
          import.meta.url,
        ),
        "utf8",
      );
      const response = deferred<Record<string, unknown>>();
      let current = true;
      let legacyCalled = false;
      const content = { innerHTML: "CURRENT" };
      const render = runInNewContext(
        "let businessCmsRuntimeUnavailable=false;\n" +
          sourceFunction(source, "renderBusinessCms") +
          "\nrenderBusinessCms;",
        {
          businessCmsContract: { detail: () => "/detail" },
          isCmsContractUnavailable: () => true,
          detailTabs: () => "STALE",
          bindDetail() {},
        },
      ) as (ctx: object, id: string, options: object) => Promise<void>;
      const work = render(
        {
          api: () => response.promise,
          isCurrent: () => current,
          content,
          actorHasCapability: () => false,
        },
        "old",
        {
          legacyRender() {
            legacyCalled = true;
          },
        },
      );
      current = false;
      if (reject) response.reject(new Error("PLACE_PLATFORM_UNAVAILABLE"));
      else response.resolve({ businessId: "old" });
      await work;
      expect(content.innerHTML).toBe("CURRENT");
      expect(legacyCalled).toBe(false);
    },
  );

  it("keeps newer search results when old success arrives last", async () => {
    const h = searchHarness();
    h.input("old");
    const old = h.start();
    h.input("new");
    const current = h.start();
    h.request("new").resolve({ results: [{ title: "CURRENT" }] });
    await current;
    h.request("old").resolve({ results: [{ title: "STALE" }] });
    await old;
    expect(h.results.innerHTML).toContain("CURRENT");
    expect(h.results.innerHTML).not.toContain("STALE");
    expect(h.results.hidden).toBe(false);
  });
  it("does not let old errors hide current results", async () => {
    const h = searchHarness();
    h.input("old");
    const old = h.start();
    h.input("new");
    const current = h.start();
    h.request("new").resolve({ results: [{ title: "CURRENT" }] });
    await current;
    h.request("old").reject(new Error("old failure"));
    await old;
    expect(h.results.hidden).toBe(false);
  });
  it.each(["", "x", "new"])(
    "invalidates immediately when input changes to %j before debounce",
    async (value) => {
      const h = searchHarness();
      h.input("old");
      const old = h.start();
      h.input(value);
      h.request("old").resolve({ results: [{ title: "STALE" }] });
      await old;
      expect(h.results.hidden).toBe(true);
      expect(h.results.innerHTML).not.toContain("STALE");
    },
  );
  it("dismissal invalidates pending search even without transport abort", async () => {
    const h = searchHarness();
    h.input("old");
    const old = h.start();
    h.invalidate();
    h.request("old").resolve({ results: [{ title: "STALE" }] });
    await old;
    expect(h.results.hidden).toBe(true);
    expect(dispatcher).toMatch(
      /if \(event.key === "Escape"\) \{[\s\S]*?invalidateSearch\(\)/,
    );
  });
  it("does not confuse repeated query text with the same generation", async () => {
    const h = searchHarness();
    h.input("same");
    const old = h.start();
    const oldRequest = h.request("same");
    h.input("");
    h.input("same");
    const current = h.start();
    h.request("same").resolve({ results: [{ title: "CURRENT" }] });
    await current;
    oldRequest.resolve({ results: [{ title: "STALE" }] });
    await old;
    expect(h.results.innerHTML).toContain("CURRENT");
  });

  function renderHarness() {
    const requests: ReturnType<typeof deferred<Record<string, unknown>>>[] = [];
    const content = {
      innerHTML: "",
      dataset: {} as Record<string, string>,
      busy: "",
      setAttribute(_key: string, value: string) {
        this.busy = value;
      },
    };
    let heading = "";
    const render = runInNewContext(
      "let renderGeneration=0, osmSourceRequest=null;\n" +
        [
          "cancelOsmSourceRequest",
          "captureRenderGuard",
          "renderAudit",
          "renderSystem",
          "render",
        ]
          .map((name) => sourceFunction(dispatcher, name))
          .join("\n") +
        "\nrender;",
      {
        content,
        state: {},
        escapeHtml: String,
        statusBadge: String,
        renderNav() {},
        setHeading(v: string) {
          heading = v;
        },
        installAdvancedDisclosures() {},
        document: {
          querySelector() {
            return null;
          },
        },
        renderSettings() {
          content.innerHTML = "SETTINGS";
        },
        api() {
          const r = deferred<Record<string, unknown>>();
          requests.push(r);
          return r.promise;
        },
      },
    ) as (view: string) => Promise<void>;
    return {
      content,
      request(index: number) {
        const request = requests[index];
        if (!request)
          throw new Error(`Render request ${index} was not observed`);
        return request;
      },
      render,
      heading: () => heading,
    };
  }
  it.each([false, true])(
    "ignores old module completion and errors (reject=%s)",
    async (reject) => {
      const h = renderHarness();
      const old = h.render("audit");
      await h.render("settings");
      if (reject) h.request(0).reject(new Error("STALE"));
      else h.request(0).resolve({ entries: [], durability: "STALE" });
      await old;
      expect(h.heading()).toBe("settings");
      expect(h.content.innerHTML).toBe("SETTINGS");
      expect(h.content.dataset.renderedView).toBe("settings");
      expect(h.content.busy).toBe("false");
    },
  );
  it("old finally cannot clear loading of a newer module", async () => {
    const h = renderHarness();
    const old = h.render("audit");
    const current = h.render("system");
    h.request(0).resolve({ entries: [], durability: "STALE" });
    await old;
    expect(h.content.busy).toBe("true");
    expect(h.content.dataset.renderedView).toBeUndefined();
    expect(h.content.innerHTML).toContain("Carregando");
    h.request(1).resolve({ release: { sha: "CURRENT" } });
    await current;
    expect(h.content.innerHTML).toContain("CURRENT");
    expect(h.content.dataset.renderedView).toBe("system");
  });
  it("isolates repeated navigation to the same module", async () => {
    const h = renderHarness();
    const old = h.render("audit");
    const current = h.render("audit");
    h.request(1).resolve({ entries: [], durability: "CURRENT" });
    await current;
    h.request(0).resolve({ entries: [], durability: "STALE" });
    await old;
    expect(h.content.innerHTML).toContain("CURRENT");
    expect(h.content.innerHTML).not.toContain("STALE");
  });
  it("current errors remain visible", async () => {
    const h = renderHarness();
    const current = h.render("audit");
    h.request(0).reject(new Error("CURRENT FAILURE"));
    await current;
    expect(h.content.innerHTML).toContain("CURRENT FAILURE");
    expect(h.content.busy).toBe("false");
  });
});

describe("Read-only editorial shortcut", () => {
  const source = [
    "contentCreateScope",
    "sameContentCreateScope",
    "contentCreateRegistry",
    "readDestinationContent",
  ]
    .map((name) => sourceFunction(dispatcher, name))
    .join("\n");
  const scoped = "/content?destinationId=itacare&limit=100";
  const doc = { id: "local-1", destinationId: "itacare", kind: "place" };
  const registry = { id: "itacare", status: "active" };
  const fallback = "/content?destinationId=itacare&kind=place&limit=250";
  const full = Array.from({ length: 100 }, (_, i) => ({
    ...doc,
    id: "other-" + i,
  }));

  async function read(mode: string, detail?: string) {
    const calls: string[] = [];
    let id = "itacare",
      current = true;
    const session = {
      actor: { id: "owner", status: mode === "blocked" ? "blocked" : "active" },
      support: mode === "support",
    };
    const hash =
      "#content" +
      (detail ? ":" + detail : "") +
      "?destinationId=" +
      (mode === "foreign route" ? "ilheus" : "itacare");
    const result: unknown = await runInNewContext(
      source + "\nreadDestinationContent(detail, isCurrent)",
      {
        state: { adminSession: session },
        actorHasCapability: (cap: string) =>
          cap === "content.read" && mode !== "denied",
        location: { hash },
        detail,
        isCurrent: () => current,
        sessionStorage: {
          getItem: (key: string) =>
            key.endsWith("_scope_v1")
              ? mode === "global"
                ? "global"
                : "destination"
              : id,
        },
        api: async (path: string, init: Record<string, unknown>) => {
          calls.push(path);
          expect(init).toEqual({ cache: "no-store" });
          if (path === "/destinations") {
            if (mode === "changed during registry") id = "ilheus";
            if (mode === "revoked") return { destinations: [] };
            if (mode === "duplicate")
              return { destinations: [registry, registry] };
            return {
              destinations: [
                mode === "suspended"
                  ? { ...registry, status: "suspended" }
                  : registry,
              ],
            };
          }
          if (path === fallback)
            return {
              data: [
                mode === "wrong place"
                  ? { ...doc, destinationId: "ilheus" }
                  : doc,
              ],
            };
          expect(path).toBe(scoped);
          if (mode === "changed during response") id = "ilheus";
          if (mode === "superseded") current = false;
          if (mode === "actor changed") session.actor.id = "other";
          if (mode === "foreign row")
            return {
              data: [doc, { ...doc, id: "other", destinationId: "ilheus" }],
            };
          if (mode === "duplicate row") return { data: [doc, doc] };
          if (mode === "invalid") return {};
          return {
            data: mode === "full" || mode === "wrong place" ? full : [doc],
          };
        },
      },
    );
    return { calls, result };
  }

  it.each(["global", "foreign route", "denied", "support", "blocked"])(
    "rejects %s before reads",
    async (reason) => {
      expect(await read(reason)).toEqual({ calls: [], result: null });
    },
  );
  it.each(["suspended", "revoked", "duplicate", "changed during registry"])(
    "withholds the library for %s",
    async (reason) => {
      expect(await read(reason)).toEqual({
        calls: ["/destinations"],
        result: null,
      });
    },
  );
  it.each([
    "changed during response",
    "superseded",
    "actor changed",
    "foreign row",
    "duplicate row",
    "invalid",
  ])("discards %s", async (reason) => {
    expect(await read(reason)).toEqual({
      calls: ["/destinations", scoped],
      result: null,
    });
  });
  it("never falls back to global detail and checks the larger OSM page", async () => {
    expect(await read("ok", "missing")).toEqual({
      calls: ["/destinations", scoped],
      result: null,
    });
    expect(await read("full", doc.id)).toMatchObject({
      calls: ["/destinations", scoped, fallback],
      result: { documentData: doc },
    });
    expect(await read("wrong place", doc.id)).toEqual({
      calls: ["/destinations", scoped, fallback],
      result: null,
    });
  });
});

describe("Editorial creation keeps the governed destination and current authority", () => {
  const source = readFileSync(
    new URL(
      "../../../control-center/public/control-center.js",
      import.meta.url,
    ),
    "utf8",
  );

  it("blocks stale or unavailable registry and conflicting presets before any POST", async () => {
    const start = source.indexOf("let pendingContentCreatePreset = null;");
    const end = source.indexOf("  const [data, libraryPayload]", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    // Execute the actual list/create branch and helpers without mounting the
    // entire Control Center; all requests are in-memory fixture transport.
    const createBranch = source.slice(start, end) + "\n}";
    const result = (await runInNewContext(
      createBranch +
        "\n" +
        String.raw`(async () => {
  const checks = [];
  function check(name, pass) { checks.push({ name, pass: Boolean(pass) }); }
  const morro = "morro-de-sao-paulo", ita = "itacare", suspenso = "em-revisao";
  const registry = [
    {id:morro,status:"active",branding:{name:"Morro"}},
    {id:ita,status:"active",branding:{name:"Itacaré"}},
    {id:suspenso,status:"suspended",branding:{name:"Em revisão"}},
  ];
  const active = {actor:{id:"owner-fixture",status:"active",capabilities:["content.read","content.manage","platform.read"]},support:null};
  const support = {supportSessionId:"support-fixture",effectiveUser:{id:"business-fixture"}};
  const unavailable = Object.assign(Error("DESTINATIONS_UNAVAILABLE"),{status:503});
  const unauthorized = Object.assign(Error("AUTH_REQUIRED"),{status:401});
  const preset = id => ({destinationId:id,kind:"media",sourceReference:"editorial-fixture"});
  const docs = [{id:"morro-fixture",destinationId:morro,kind:"place",status:"draft",locale:"pt-BR",fields:{title:"Morro editorial"}},
                {id:"ita-fixture",destinationId:ita,kind:"place",status:"draft",locale:"pt-BR",fields:{title:"Itacaré editorial"}}];
  // This calls exactly the production create/list branch cut from the canonical
  // source. API, browser form and session are synthetic and cannot write data.
  async function fixture(options = {}) {
    let calls = [], posts = [], registryReads = 0, current = true, listener, error;
    const values = {};
    const input = (value = "") => ({value, dataset:{}, addEventListener(){}, closest(){return null}, focus(){}});
    const submitButton = {disabled:false};
    const formEvents = new Map();
    const form = {addEventListener(type, fn){
      if(type==="submit") listener=fn;
      else formEvents.set(type,fn);
    }, querySelector(){return submitButton;}};
    let delayedGetRelease;
    const delayedGet = new Promise(resolve=>{delayedGetRelease=resolve;});
    const storage = new Map([
      ["md_control_center_destination_scope_v1",options.scope ?? "global"],
      ["md_control_center_destination_context_v1",options.destination ?? ""],
    ]);
    sessionStorage.getItem = key => storage.get(key) ?? null;
    const session = options.session ?? active;
    state.adminSession = session;
    pendingContentCreatePreset = null;
    location.hash = "#content";
    if (options.preset) queueContentCreatePreset(options.preset);
    function parseDestination(markup) {
      const section = markup.match(/<select id="content-create-destination"[^>]*>([\s\S]*?)<\/select>/u);
      const options = [...(section?.[1] ?? "").matchAll(/<option value="([^"]*)"([^>]*)>/gu)]
        .map(m=>({value:m[1],selected:/\bselected\b/u.test(m[2])}));
      return {...input(options.find(o=>o.selected)?.value ?? options[0]?.value ?? ""),options};
    }
    let html="";
    Object.defineProperty(content,"innerHTML",{configurable:true,get:()=>html,set(markup){
      html=markup; listener=undefined;
      if (!markup.includes('id="content-create-form"')) return;
      values["#content-create-destination"]=parseDestination(markup);
      values["#content-create-kind"]={...input("place"),options:[{value:"place"},{value:"media"},{value:"translation"}]};
      for(const [id,value] of Object.entries({title:"Título de teste",summary:"",locale:"pt-BR","media-reference":"",id:"",source:"",reason:"Teste isolado de destino"})){
        values["#content-create-"+id]=input(value);
      }
      values["#content-create-status"]={textContent:""};
      values["#content-create-preview"]={innerHTML:""};
    }});
    document.querySelector = selector => html.includes('id="content-create-form"') ?
      selector==="#content-create-form"?form:(values[selector]??null):null;
    actorHasCapability = cap => state.adminSession?.actor?.capabilities?.includes(cap)===true;
    captureRenderGuard = () => () => current;
    api = async (path, init={})=>{
      calls.push([path,init.method??"GET",init.cache??null]);
      if(path==="/content?limit=100") return {data:docs};
      if(path==="/system") return {destinationId:morro};
      if(path==="/destinations"){
        registryReads++;
        if(registryReads===1){
          if(options.staleRender) current=false;
          if(options.registryError) throw options.registryError;
          return {destinations:options.registry??registry};
        }
        if(options.changeScopeDuring) storage.set("md_control_center_destination_context_v1",morro);
        if(options.changeSelectionDuring) values["#content-create-destination"].value=morro;
        if(options.changeActorDuring) state.adminSession={...active,actor:{...active.actor,id:"other"}};
        if(options.staleSubmit) current=false;
        if(options.freshError) throw options.freshError;
        if(options.delayedGet==="destinations"&&registryReads===2) await delayedGet;
        return {destinations:options.freshRegistry??registry};
      }
      if(path==="/session"){
        if(options.delayedGet==="session"&&registryReads===2) await delayedGet;
        return options.freshSession??session;
      }
      if(path==="/content"&&init.method==="POST"){posts.push(JSON.parse(init.body));return {data:{id:"test-only"}};}
      throw Error("Unexpected synthetic path");
    };
    try{await renderContent(null);}catch(cause){error=cause.message;}
    const hasForm=html.includes('id="content-create-form"');
    const selected=values["#content-create-destination"]?.value;
    const optionsIds=values["#content-create-destination"]?.options?.map(o=>o.value)??[];
    if(hasForm&&options.selection!==undefined) values["#content-create-destination"].value=options.selection;
    if(options.scopeBeforeSubmit) storage.set("md_control_center_destination_context_v1",options.scopeBeforeSubmit);
    let delayedOutcome;
    if(listener&&!options.skipSubmit){
      const event={preventDefault(){},currentTarget:form};
      if(options.delayedGet){
        const pending=listener(event);
        if(options.changeField){
          const [field,value]=options.changeField;
          const control=values["#content-create-"+field];
          const before=control.value;
          control.value=value;
          if(options.emitEditEvent) formEvents.get("input")?.();
          if(options.revertEdit){
            control.value=before;
            formEvents.get("input")?.();
          }
        }
        if(options.changeHash) location.hash=options.changeHash;
        delayedGetRelease();
        await pending;
        const fieldValue=options.changeField?values["#content-create-"+options.changeField[0]]?.value:null;
        delayedOutcome={posts:posts.length,fieldValue,hash:location.hash,buttonEnabled:!submitButton.disabled,
          status:values["#content-create-status"]?.textContent,id:values["#content-create-id"]?.value,source:values["#content-create-source"]?.value};
        if(options.retrySubmit) await listener(event);
      }
      else if(options.doubleSubmit) await Promise.all([listener(event),listener(event)]);
      else{
        if(options.hashBeforeSubmit) location.hash=options.hashBeforeSubmit;
        await listener(event);
      }
    }
    return {html,hasForm,selected,optionsIds,posts,calls,error,status:values["#content-create-status"]?.textContent,source:values["#content-create-source"]?.value,delayedOutcome};
  }
  const scoped={scope:"destination",destination:ita};
  const badFallback=await fixture({...scoped,registryError:unavailable,preset:preset(ita)});
  check("registry outage cannot fall back to Morro or apply Itacare preset", !badFallback.hasForm && badFallback.posts.length===0 &&
    !badFallback.calls.some(c=>c[0]==="/system") && badFallback.html.includes("destino do conteúdo de origem") &&
    badFallback.html.includes("Visão global"));
  const goodItacare=await fixture(scoped);
  check("scoped Itacare selects only exact registered Itacare",goodItacare.selected===ita &&
    goodItacare.optionsIds.length===1 && goodItacare.posts.length===1 && goodItacare.posts[0].destinationId===ita);
  check("before POST the exact session and registry are freshly read",goodItacare.calls.filter(c=>c[0]==="/destinations"&&c[2]==="no-store").length===2 &&
    goodItacare.calls.findIndex(c=>c[0]==="/session"&&c[2]==="no-store") < goodItacare.calls.findIndex(c=>c[1]==="POST") &&
    goodItacare.calls.some(c=>c[0]==="/session"));
  const noSelection=await fixture();
  check("global no default destination and no accidental POST", noSelection.selected==="" && noSelection.posts.length===0);
  const goodMorro=await fixture({selection:morro});
  check("global explicit Morro remains legitimate",goodMorro.posts.length===1&&goodMorro.posts[0].destinationId===morro);
  const positivePreset=await fixture({preset:preset(ita)});
  check("global exact preset stays bound to source destination",positivePreset.selected===ita&&positivePreset.optionsIds.length===1&&
    positivePreset.posts.length===1&&positivePreset.posts[0].destinationId===ita&&positivePreset.posts[0].sourceReference==="editorial-fixture");
  const conflict=await fixture({...scoped,preset:preset(morro)});
  check("preset outside selected scope cannot silently use another destination",!conflict.hasForm&&conflict.posts.length===0);
  const missingPreset=await fixture({preset:preset(ita),registry:[registry[0]]});
  check("missing preset target blocks form regardless of other registry entries",!missingPreset.hasForm&&missingPreset.posts.length===0);
  const draftSuspended=await fixture({scope:"destination",destination:suspenso});
  check("legitimate suspended destination may prepare draft with explicit status",draftSuspended.html.includes("Em revisão (suspenso)")&&
    draftSuspended.posts.length===1&&draftSuspended.posts[0].destinationId===suspenso);
  const duplicate=await fixture({...scoped,registry:[...registry,registry[1]]});
  check("ambiguous registry no creation",!duplicate.hasForm&&duplicate.posts.length===0);
  for (const [name,change] of [
    ["fresh registry unavailable",{freshError:unavailable}],
    ["selected destination removed",{freshRegistry:[registry[0]]}],
    ["selected status changed",{freshRegistry:[registry[0],{...registry[1],status:"suspended"}]}],
    ["session capability revoked",{freshSession:{...active,actor:{...active.actor,capabilities:["content.read","platform.read"]}}}],
    ["session inactive",{freshSession:{...active,actor:{...active.actor,status:"blocked"}}}],
    ["actor switched",{freshSession:{...active,actor:{...active.actor,id:"other"}}}],
    ["scope changed before submit",{scopeBeforeSubmit:morro}],
    ["scope changed during lookup",{changeScopeDuring:true}],
    ["selection changed during lookup",{changeSelectionDuring:true}],
    ["forced foreign select",{selection:morro}],
    ["auth in memory switched",{changeActorDuring:true}],
    ["stale render during submit",{staleSubmit:true}],
  ]){
    const denied=await fixture({...scoped,...change});
    check(name+" prevents any POST",denied.posts.length===0);
  }
  const freshMessage=await fixture({...scoped,freshError:unavailable});
  check("fresh registry failure explains recovery without POST",freshMessage.posts.length===0&&freshMessage.status.includes("Reabra a biblioteca"));
  const legitimateSupport=await fixture({...scoped,session:{...active,support}});
  check("existing legitimate capability remains same support envelope",legitimateSupport.posts.length===1&&legitimateSupport.posts[0].destinationId===ita);
  const switchedSupport=await fixture({...scoped,session:{...active,support},freshSession:{...active,support:{...support,supportSessionId:"new-support"}}});
  check("support session changed cannot submit",switchedSupport.posts.length===0);
  const double=await fixture({...scoped,doubleSubmit:true});
  check("parallel repeated submit sends only once",double.posts.length===1);
  const noManage=await fixture({...scoped,session:{...active,actor:{...active.actor,capabilities:["content.read","platform.read"]}}});
  check("read-only editor retains global library but no creation",!noManage.hasForm&&noManage.posts.length===0&&noManage.html.includes("Itacaré editorial"));
  const authFailure=await fixture({...scoped,registryError:unauthorized});
  check("registry unauthorized does not use /system or create",authFailure.error==="AUTH_REQUIRED"&&!authFailure.calls.some(c=>c[0]==="/system")&&authFailure.posts.length===0);
  for(const [field,value] of [
    ["title","Título atualizado"],["summary","Resumo atualizado"],["kind","event"],
    ["locale","en"],["media-reference","midia-atualizada"],["id","id-atualizado"],
    ["source","nova-ref"],["reason","Motivo atualizado pelo editor"],
  ]){
    const changed=await fixture({...scoped,delayedGet:field==="reason"?"session":"destinations",changeField:[field,value]});
    check("delayed edit of "+field+" suppresses POST and preserves edit",changed.delayedOutcome.posts===0&&
      changed.delayedOutcome.fieldValue===value&&changed.delayedOutcome.buttonEnabled&&changed.delayedOutcome.status.includes("formulário mudou")&&
      (field==="id"||changed.delayedOutcome.id==="")&&(field==="source"||changed.delayedOutcome.source===""));
  }
  const changedDestination=await fixture({selection:morro,delayedGet:"session",changeField:["destination",ita]});
  check("global change Morro to Itacare during session check suppresses POST",changedDestination.delayedOutcome.posts===0&&
    changedDestination.delayedOutcome.fieldValue===ita&&changedDestination.delayedOutcome.buttonEnabled);
  const changedRaw=await fixture({...scoped,delayedGet:"destinations",changeField:["title","Título de teste "]});
  check("raw edit with equal trimmed value still suppresses POST",changedRaw.delayedOutcome.posts===0&&changedRaw.delayedOutcome.fieldValue==="Título de teste ");
  const abaEdit=await fixture({...scoped,delayedGet:"session",changeField:["reason","Mudança temporária"],emitEditEvent:true,revertEdit:true});
  check("edit and revert while GET pending still requires resubmission",abaEdit.delayedOutcome.posts===0&&abaEdit.delayedOutcome.buttonEnabled&&
    abaEdit.delayedOutcome.fieldValue==="Teste isolado de destino");
  const retry=await fixture({scope:"destination",destination:suspenso,delayedGet:"session",
    changeField:["reason","Motivo revisado definitivo"],retrySubmit:true});
  check("suspended legitimate draft retries explicitly with the revised reason",retry.delayedOutcome.posts===0&&retry.delayedOutcome.buttonEnabled&&
    retry.posts.length===1&&retry.posts[0].destinationId===suspenso&&retry.posts[0].reason==="Motivo revisado definitivo");
  const titleRetry=await fixture({...scoped,delayedGet:"destinations",changeField:["title","Título definitivo"],retrySubmit:true});
  check("Itacare retry sends new title only after explicit second submission",titleRetry.delayedOutcome.posts===0&&titleRetry.posts.length===1&&
    titleRetry.posts[0].fields.title==="Título definitivo"&&titleRetry.posts[0].destinationId===ita);
  const staleHash=await fixture({scope:"destination",destination:morro,delayedGet:"session",changeHash:"#businesses"});
  check("stale hash while GET pending cannot POST or overwrite navigation",staleHash.delayedOutcome.posts===0&&
    staleHash.delayedOutcome.hash==="#businesses"&&staleHash.delayedOutcome.buttonEnabled);
  const oldHash=await fixture({...scoped,hashBeforeSubmit:"#content:outro"});
  check("hash already changed before submit cannot start a new verification",oldHash.posts.length===0&&
    oldHash.calls.filter(c=>c[0]==="/destinations").length===1);
  return checks;
})()`,
      {
        state: {},
        content: {},
        document: {},
        sessionStorage: {},
        location: { hash: "#content" },
        actorHasCapability: () => false,
        captureRenderGuard: () => () => true,
        api: async () => {
          throw new Error("Fixture API not installed");
        },
        escapeHtml: (value: unknown) => {
          if (value === null || value === undefined) return "";
          if (
            typeof value !== "string" &&
            typeof value !== "number" &&
            typeof value !== "boolean"
          )
            throw new Error("FIXTURE_ESCAPE_HTML_INVALID");
          return String(value);
        },
        contentField: (
          document: { fields?: Record<string, unknown> },
          key: string,
        ) => document.fields?.[key],
        statusBadge: (status: unknown) => String(status),
        createContentDraftToken: () => "fixture-token",
        generatedContentDraftId: (input: { destinationId: string }) =>
          input.destinationId + "-fixture-id",
        generatedContentSourceReference: (input: { destinationId: string }) =>
          input.destinationId + "-fixture-ref",
      },
    )) as Array<{ name: string; pass: boolean }>;
    expect(result).toHaveLength(43);
    expect(result.filter((entry) => !entry.pass)).toEqual([]);
  });
});

describe("OSM drafts require a direct operator and a current destination", () => {
  const helpers = dispatcher.slice(
    dispatcher.indexOf("function contentCreateScope("),
    dispatcher.indexOf("async function renderContent("),
  );
  const selection = {
    destinationId: "itacare",
    documentId: "fixture-01",
    locale: "pt-BR",
    sourceReference: "osm:node:71",
    osmVersion: 2,
    reason: "Revisão sintética",
  };
  async function submit(scenario: string) {
    const actor = {
      id: "direct",
      status: "active",
      canonicalRole: "PLATFORM_OWNER",
      capabilities: ["content.manage"],
    };
    const posts: unknown[] = [];
    const status = {
      textContent: "",
      append(link: { href: string }) {
        status.textContent += link.href;
      },
    };
    const inputs = Object.fromEntries(
      Object.entries({ ...selection, confirmation: "fixture" }).map(
        ([key, value]) => [key, { value: String(value) }],
      ),
    );
    if (scenario === "version") inputs.osmVersion!.value = "1e3";
    if (scenario === "reference") inputs.sourceReference!.value = "osm:way:71";
    if (scenario === "locale") inputs.locale!.value = "pt-br";
    if (scenario === "reason") inputs.reason!.value = "  curto  ";
    const handlers: Record<string, (event?: unknown) => Promise<void>> = {};
    const form = {
      elements: { namedItem: (name: string) => inputs[name] },
      querySelector: (selector: string) =>
        selector === "button" ? {} : status,
      addEventListener: (key: string, fn: (typeof handlers)[string]) => {
        handlers[key] = fn;
      },
    };
    let context = "itacare";
    runInNewContext(
      helpers +
        "\nbindOsmDraft(form,contentCreateScope(),contentCreateActor(state.adminSession),()=>true)",
      {
        form,
        state: { adminSession: { actor } },
        document: { querySelector: () => form, createElement: () => ({}) },
        sessionStorage: {
          getItem: (key: string) =>
            key.includes("scope") ? "destination" : context,
        },
        destinationStepUp: async () => {
          if (scenario === "reject") throw Error();
          if (scenario === "edit") await handlers.input!();
          if (scenario === "scope") context = "other";
        },
        api: async (path: string, init: { body: string }) => {
          if (path === "/session")
            return {
              actor: {
                ...actor,
                ...(scenario === "revoked" ? { capabilities: [] } : {}),
                ...(scenario === "role"
                  ? { canonicalRole: "BUSINESS_OWNER" }
                  : {}),
              },
              support: scenario === "support" ? {} : null,
            };
          if (path === "/destinations")
            return {
              destinations: [
                {
                  id: "itacare",
                  status: "active",
                  modules: ["map"],
                  featureFlags: { map: scenario !== "disabled" },
                },
              ],
            };
          posts.push({ path, body: JSON.parse(init.body) as unknown });
          if (scenario === "conflict")
            throw Object.assign(Error(), { status: 409 });
          if (scenario === "unknown") throw Error();
          return {
            data: {
              id: scenario === "wrong" ? "other" : "fixture-01",
              destinationId: "itacare",
              locale: "pt-BR",
              decision: "review_only",
              version: 1,
              status: "draft",
              auditPending: scenario === "pending",
            },
          };
        },
      },
    );
    const send = () => handlers.submit!({ preventDefault() {} });
    await Promise.all([send(), send()]);
    expect(inputs.confirmation!.value).toBe("");
    return { posts, message: status.textContent };
  }
  it.each([
    "scope",
    "support",
    "role",
    "revoked",
    "edit",
    "reject",
    "version",
    "reference",
    "reason",
    "locale",
    "disabled",
  ])("blocks %s before creating", async (scenario) => {
    expect((await submit(scenario)).posts).toEqual([]);
  });
  it.each(["success", "pending", "conflict", "unknown", "wrong"])(
    "submits once and reconciles %s",
    async (scenario) => {
      const { posts, message } = await submit(scenario);
      expect(posts).toEqual([
        { path: "/content", body: { mode: "osm-draft", ...selection } },
      ]);
      if (["success", "pending"].includes(scenario))
        expect(message).toContain("#content:fixture-01");
      else expect(message).not.toContain("#content:");
      if (scenario === "pending")
        expect(message).toContain("auditoria pendente");
      if (scenario !== "success") expect(message).toContain("Não reenvie");
    },
  );
});

describe("OSM snapshot publication requires independent human intent", () => {
  const helpers =
    dispatcher.slice(
      dispatcher.indexOf("function contentCreateScope("),
      dispatcher.indexOf("async function renderContent("),
    ) +
    dispatcher.slice(
      dispatcher.indexOf("function osmSnapshot("),
      dispatcher.indexOf("function renderContractGap("),
    );
  async function review(scenario: string) {
    const result = (await runInNewContext(
      String.raw`
 (async()=>{
 ${helpers}
 const actor={id:"operator",canonicalRole:"PLATFORM_ADMIN",status:"active",capabilities:["content.manage"]};
 const state={adminSession:{actor}};
 const doc={kind:"place",id:"sample",locale:"pt-BR",status:"preview",destinationId:"itacare",version:4,updatedAt:"2026-12-28T12:00:00Z",sourceReference:"osm:node:71",fields:{title:"Teste",osmLatitude:-14,osmLongitude:-39,osmVersion:2,osmGeoSourceProvenance:"source-reported-snapshot-review-only"}};
 let active=true,destination="itacare",reads=0;
 const registry={destinations:[{id:destination,status:"active",modules:["map"]}]};
 globalThis.sessionStorage={getItem:key=>key.includes("scope")?"destination":destination};
 const contentField=(item,name)=>item.fields[name];
 const scope=contentCreateScope();
 const posts=[],handlers={},status={append(link){this.link=link.href}};
 const inputs={confirmation:{value:"synthetic"},reason:{value:"Revisão   humana"},intent:{checked:scenario!=="negative"}};
 const form={elements:{namedItem:key=>inputs[key]},addEventListener:(type,fn)=>handlers[type]=fn,querySelector:key=>key.includes("role")?status:{}};
 const document={querySelector:()=>form,createElement:()=>({})};
 const auth={captureAuthGuard:()=>()=>{}};
 const renderContent=async()=>{};
 async function destinationStepUp(){
   if(scenario==="step") throw Error();
   if(scenario==="cancel") handlers.reset();
   if(scenario==="edit") handlers.input();
   if(scenario==="scope") destination="other";
   if(scenario==="route") active=false;
 }
 async function api(path,init){
   if(path==="/session")return {actor:{...actor,...(scenario==="role"?{canonicalRole:"PLATFORM_OWNER"}:{}),...(scenario==="actor"?{id:"other"}:{}),...(scenario==="capability"?{capabilities:[]}: {})},support:scenario==="support"?{}:null};
   if(path==="/destinations")return scenario==="map"?{destinations:[{id:"itacare",status:"active",modules:[]}]}:registry;
   if(path==="/content/sample"){
     reads++;
     return {data:{...doc,...(scenario==="version"?{version:5}:{}),...(scenario==="fields"?{fields:{...doc.fields,title:"Outro"}}:{}),...(scenario==="pending"&&reads>1?{status:"published"}:{})}};
   }
   posts.push({path,body:JSON.parse(init.body)});
   if(scenario==="pending")throw {body:{error:"CONTENT_PUBLICATION_AUDIT_PENDING"}};
   if(scenario==="conflict")throw {status:409};
   if(scenario==="evidence")throw {status:503,body:{error:"CONTENT_REVIEW_EVIDENCE_UNAVAILABLE"}};
   if(scenario==="timeout")throw Error();
   return {data:{...doc,status:"published",publishedAt:"2026-12-28T12:01:00Z"}};
 }
 bindOsmReview(form,doc,scope,()=>active);
 const submit=()=>handlers.submit({preventDefault(){}});
 await Promise.all([submit(),submit()]);
 if(posts.length)await submit();
 return {posts,reads,status,cleared:inputs.confirmation.value===""};
 })()`,
      { scenario },
    )) as {
      posts: unknown[];
      reads: number;
      status: { textContent: string; link?: string };
      cleared: boolean;
    };
    expect(result.cleared).toBe(true);
    return result;
  }
  it.each([
    "negative",
    "cancel",
    "edit",
    "scope",
    "step",
    "route",
    "actor",
    "role",
    "capability",
    "support",
    "map",
    "version",
    "fields",
  ])("prevents a transition on %s", async (scenario) => {
    expect((await review(scenario)).posts).toEqual([]);
  });
  it.each(["success", "conflict", "evidence", "pending", "timeout"])(
    "sends only the guarded revision once on %s",
    async (scenario) => {
      const result = await review(scenario);
      expect(result.posts).toEqual([
        {
          path: "/content/sample/transition",
          body: {
            status: "published",
            expectedRevision: 4,
            expectedStatus: "preview",
            expectedUpdatedAt: "2026-12-28T12:00:00Z",
            reviewMode: "human-verified-osm-snapshot-v1",
            reason: "Revisão humana",
          },
        },
      ]);
      if (scenario === "success")
        expect(result.status.textContent).toBe(
          "Status editorial publicado. A visibilidade no mapa ainda precisa de confirmação.",
        );
      else {
        expect(result.reads).toBe(2);
        expect(result.status.link).toBe("#audit");
        expect(result.status.textContent).toContain("Não reenvie");
        if (scenario === "pending")
          expect(result.status.textContent).toMatch(
            /Auditoria pendente.*published/,
          );
      }
    },
  );
});

describe("OSM source-only Control Center", () => {
  it("reads the scoped public collection, paginates and fails closed", async () => {
    const start = dispatcher.indexOf("const osmSourceCategories =");
    const end = dispatcher.indexOf("async function renderContent(", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const checks = (await runInNewContext(
      dispatcher.slice(start, end) +
        String.raw`
(async()=>{
  const checks=[];
  const check=(label,pass)=>checks.push({label,pass:Boolean(pass)});
  const scope={scope:"destination",destinationId:"itacare"};
  const destinations=["itacare","morro","ilheus"].map(id=>({id,status:"active"}));
  const stateActor={id:"owner",status:"active",capabilities:["content.read"]};
  actorHasCapability=cap=>state.adminSession?.actor?.capabilities.includes(cap)===true;
  contentCreateScope=()=>currentScope;
  const source={provider:"openstreetmap",license:"ODbL-1.0",attribution:"© OpenStreetMap contributors",attributionUrl:"https://www.openstreetmap.org/copyright",receivedAt:"2026-12-29T08:00:00.000Z",sourceReportedSnapshotAt:"2026-12-28T08:00:00.000Z"};
  const item=n=>({kind:"osm-source-reported",sourceReference:"osm:node:"+n,osmVersion:2,title:"<img src=x>",category:"restaurants",latitude:-14,longitude:-39,positionKind:"node"});
  const first={destinationId:"itacare",collectionVersion:"a".repeat(64),source,availability:"fresh",items:Array.from({length:100},(_,i)=>item(i+1)),nextCursor:"valid_cursor"};
  const last={...first,items:[item(101)],nextCursor:null,availability:"stale"};
  const response=(data,status=200)=>({ok:status===200,status,json:async()=>data});
  const node=()=>({innerHTML:"",textContent:"",hidden:false,disabled:true,handler:null,replaceChildren(){this.innerHTML="";},addEventListener(_,fn){this.handler=fn;}});
  async function scenario(answers,options={}){
    const nodes={status:node(),rows:node(),table:node(),next:node(),restart:node(),source:node()};
    const panel={isConnected:true,setAttribute(){},querySelector(sel){return ({'[role="status"]':nodes.status,tbody:nodes.rows,'.table-wrap':nodes.table,'[data-osm-next]':nodes.next,'[data-osm-restart]':nodes.restart,'[data-osm-source]':nodes.source})[sel];}};
    currentScope=options.scope??scope;
    state.adminSession={actor:{...stateActor,capabilities:options.denied?[]:["content.read"]},support:options.support?{}:null};
    let calls=[]; let released;
    const reads=[];
    api=async(path,init)=>{
      reads.push([path,init]);
      if(options.switchAfterRead)currentScope={scope:"destination",destinationId:"morro"};
      if(options.readError)throw Error("unavailable");
      return {data:options.docs??[]};
    };
    fetch=async(url,init)=>{calls.push([url,init]); if(options.delay&&calls.length===1)await new Promise(r=>released=r);return answers.shift();};
    auth.captureAuthGuard=()=>()=>{if(options.expired)throw Error("expired");};
    const pending=bindOsmSourcePanel(panel,currentScope,destinations,()=>!options.staleRender,options.library??[]);
    if(options.delay){
      if(options.abort)cancelOsmSourceRequest();
      else currentScope={scope:"destination",destinationId:"morro"};
      released();
    }
    await pending;
    const initial={status:nodes.status.textContent,html:nodes.rows.innerHTML,next:nodes.next.disabled};
    if(options.next&&!nodes.next.disabled)await nodes.next.handler();
    if(options.reload)await nodes.restart.handler();
    return {initial,nodes,calls,reads};
  }
  let r=await scenario([response(first),response(last)],{next:true});
  let u=new URL(r.calls[0][0],"https://fixture.invalid");
  check("exact scoped public URL",u.pathname==="/d/itacare/api/places/v1/map"&&u.searchParams.get("destinationId")==="itacare"&&u.searchParams.get("projection")==="osm-source"&&u.searchParams.get("bbox")==="-180,-90,180,90"&&u.searchParams.get("limit")==="100");
  check("read-only, no credentials or token",r.calls.every(([,i])=>i.method==="GET"&&i.credentials==="omit"&&i.redirect==="error"&&i.cache==="no-store"&&!i.headers.Authorization&&!i.body));
  check("explicit cursor page and no eager requests",r.calls.length===2&&new URL(r.calls[1][0],"https://fixture.invalid").searchParams.get("cursor")==="valid_cursor"&&r.initial.next===false&&r.nodes.next.disabled===true);
  check("escaped title and stale source date",r.initial.html.includes("&lt;img src=x&gt;")&&!r.initial.html.includes("<img")&&r.nodes.source.textContent.includes("dados desatualizados"));
  r=await scenario([response(first),response({...last,collectionVersion:"b".repeat(64)})],{next:true});
  check("exact collection version",r.nodes.rows.innerHTML===""&&r.nodes.next.disabled&&r.nodes.status.textContent.includes("confirmar"));
  for(const options of [{scope:{scope:"global",destinationId:null}},{denied:true},{support:true},{scope:{scope:"destination",destinationId:"unknown"}},{expired:true}]){
    r=await scenario([],options);check("no unauthorized or global fetch",r.calls.length===0);
  }
  for(const [status,fragment] of [[404,"não habilitada"],[503,"temporariamente indisponível"],[409,"coleção mudou"]]){
    r=await scenario([response({},status)]);check("status "+status,r.nodes.status.textContent.includes(fragment)&&r.nodes.rows.innerHTML==="");
  }
  r=await scenario([response({...last,items:[]})]);check("valid empty distinct from unavailable",r.nodes.status.textContent.includes("Nenhum local retornado"));
  for(const wrong of [{...last,destinationId:"morro"},{...last,items:[item(1),item(1)]},{...last,items:[{...item(1),category:"__proto__"}]},{...last,source:{...source,attributionUrl:"https://fake.invalid"}},{...first,nextCursor:"a".repeat(513)}]){
    r=await scenario([response(wrong)]);check("invalid data never rendered",r.nodes.rows.innerHTML===""&&r.nodes.status.textContent.includes("confirmar"));
  }
  r=await scenario([response(first)],{delay:true});check("scope changes while in flight forbid display",r.nodes.rows.innerHTML==="");
  r=await scenario([response(first)],{delay:true,abort:true});check("navigation aborts in-flight read",r.calls[0][1].signal.aborted&&r.nodes.rows.innerHTML==="");
  const pt={id:"rais-fixture",kind:"place",destinationId:"itacare",sourceReference:"osm:node:1",locale:"pt-BR",fields:{osmVersion:2},status:"published"};
  const point={...item(1),facts:["cuisine=seafood","cuisine=seafood","contact=private","tourism=hotel","wheelchair=yes","wheelchair=no"]};
  const fresh={...first,factsVersion:"facts-v1",items:[point],nextCursor:null};
  r=await scenario([response(fresh)],{library:[pt]});
  check("existing editorial without another request",r.initial.html.includes('href="#content:rais-fixture"')&&r.initial.html.includes("Publicada")&&!r.initial.html.includes("Para triagem")&&r.reads.length===0);
  check("same allowlisted facts as map",r.initial.html.split("Frutos do mar").length===2&&!/contact|private|Hotel|cadeira de rodas|<img/.test(r.initial.html));
  for(const id of ["itacare","ilheus","morro"]){
    const local={...fresh,destinationId:id};
    r=await scenario([response(local),response(local)],{scope:{scope:"destination",destinationId:id},library:[{...pt,destinationId:"foreign"}],reload:true});
    check("idempotent destination "+id,r.initial.html.includes("Para triagem")&&!r.initial.html.includes("rais-fixture")&&r.initial.html===r.nodes.rows.innerHTML&&r.reads.length===1);
    const [path,init]=r.reads[0]??[];
    check("exact scoped refresh "+id,path==="/content?destinationId="+id+"&kind=place&limit=250"&&init?.cache==="no-store"&&!init?.body&&(init?.method??"GET")==="GET");
  }
  r=await scenario([response(fresh)],{library:[{...pt,id:"content:local"}]});
  check("no broken nested route",r.initial.html.includes("Publicada · content:local")&&!r.initial.html.includes("href="));
  r=await scenario([response({...fresh,factsVersion:"unknown"})]);
  check("no facts without version",!r.initial.html.includes("Frutos do mar"));
  r=await scenario([response(fresh)],{library:Array(100).fill(pt),docs:[pt]});
  check("recover scoped result after global truncation",r.reads.length===1&&r.initial.html.includes("Publicada"));
  for(const [doc,label] of [
    [{...pt,status:"archived"},"Arquivada"],
    [{...pt,status:"draft"},"Rascunho"],
    [{...pt,locale:"en-US"},"outro idioma"],
    [{...pt,locale:"pt BR"},"Conferir identidade"],
    [{...pt,fields:{osmVersion:1}},"Revisar versão"],
    [{...pt,fields:{osmProvider:"other",osmVersion:2}},"Conferir identidade"],
  ]){
    r=await scenario([response(fresh)],{library:[doc]});
    check("reference already occupied "+label,r.initial.html.includes(label)&&!r.initial.html.includes("Para triagem")&&(!["Revisar versão","outro idioma","Conferir identidade"].includes(label)||!r.initial.html.includes("href=")));
  }
  r=await scenario([response(fresh)],{library:[pt,{...pt,id:"also",locale:"pt_br"}]});
  check("ambiguous locale",r.initial.html.includes("Conferir identidade")&&!r.initial.html.includes("href="));
  for(const options of [{docs:Array(250).fill(pt)},{docs:[{...pt,destinationId:"foreign"}]},{readError:true},{docs:[{...pt,sourceReference:null}]}]){
    r=await scenario([response(fresh)],{...options,library:Array(100).fill(pt)});
    check("incomplete comparison stays informational",r.reads.length===1&&r.initial.html.includes("Comparação indisponível")&&!r.initial.html.includes("href=")&&!r.initial.html.includes("Para triagem"));
  }
  r=await scenario([response(fresh)],{library:Array(100).fill(pt),docs:[pt],switchAfterRead:true});
  check("discard stale editorial read",!r.initial.html);
  r=await scenario([response(first),response({...last,items:[item(1)]})],{next:true});
  check("no duplicate across pages",!r.nodes.rows.innerHTML&&r.nodes.status.textContent.includes("confirmar"));
  for (const data of [{...fresh,availability:"stale"},{...fresh,items:[{...point,sourceReference:"osm:way:1",positionKind:"approximate-center"}]},{...fresh,items:[{...point,category:"shops"}]}]){
    r=await scenario([response(data)]);
    check("non-importable sources",r.initial.html.includes("Somente consulta")&&!r.initial.html.includes("Para triagem"));
  }
  return checks;
})()`,
      {
        api: null,
        URL,
        URLSearchParams,
        AbortController,
        state: {},
        auth: {},
        currentScope: null,
        fetch: null,
        actorHasCapability: () => false,
        contentCreateScope: () => null,
        sameContentCreateScope: (
          a: { scope: string; destinationId: string },
          b: { scope: string; destinationId: string },
        ) => a.scope === b.scope && a.destinationId === b.destinationId,
        escapeHtml: (v: unknown) =>
          String(v)
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;"),
      },
    )) as { label: string; pass: boolean }[];
    for (const check of checks) expect(check.pass, check.label).toBe(true);
  });
});
