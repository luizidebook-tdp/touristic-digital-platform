import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContentDocument } from "@touristic/content";
import {
  ContentAdminApplicationService,
  type MySqlContentRepository,
} from "@touristic/content-server";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(
  new URL(
    "../../../control-center/public/control-center-business-cms.js",
    import.meta.url,
  ),
  "utf8",
);

function parseFixtureRequest(body: string): Record<string, unknown> {
  const value: unknown = JSON.parse(body);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("FIXTURE_REQUEST_OBJECT_REQUIRED");
  }
  return value as Record<string, unknown>;
}

describe("Control Center Business CMS contract", () => {
  it("offers only explicit catalogue buttons and restores checked values from the editable profile", () => {
    const render = (canMutate: boolean) =>
      String(
        runInNewContext(
          source.replace(/^export /gm, "") +
            '\n detailTabs({businessId:"toca",profile:{catalogCapabilities:["products","menu"]}}, String, canMutate)',
          { canMutate },
        ),
      );
    const markup = render(true);
    expect(markup.match(/name="catalogCapabilities"/g)).toHaveLength(3);
    expect(markup).toMatch(
      /name="catalogCapabilities" value="products" checked/,
    );
    expect(markup).toMatch(/name="catalogCapabilities" value="menu" checked/);
    expect(markup).not.toMatch(
      /name="catalogCapabilities" value="offers" checked/,
    );
    expect(markup).not.toMatch(/name="catalogCapabilities" value="tickets"/);
    expect(render(false)).toMatch(
      /name="catalogCapabilities" value="products" checked disabled/,
    );
  });

  it("submits the complete explicit checkbox subset including an empty opt-out", async () => {
    for (const selected of [["products", "offers"], []]) {
      const handler: { listener: null | ((event: unknown) => Promise<void>) } =
        { listener: null };
      const form = {
        addEventListener(_name: string, fn: (event: unknown) => Promise<void>) {
          handler.listener = fn;
        },
      };
      const result = { textContent: "" };
      const requests: Array<{ url: string; body: Record<string, unknown> }> =
        [];
      const root = {
        querySelectorAll: () => [],
        querySelector: (selector: string) =>
          selector === "#business-cms-profile-form"
            ? form
            : selector === "#business-cms-profile-result"
              ? result
              : null,
      };
      const ctx = {
        content: root,
        api: async (url: string, request: { body: string }) => {
          requests.push({ url, body: parseFixtureRequest(request.body) });
        },
      };
      class FormDataFixture {
        *[Symbol.iterator]() {
          yield ["name", "Toca"];
          for (const value of selected) yield ["catalogCapabilities", value];
        }
        getAll(name: string) {
          return name === "catalogCapabilities" ? selected : [];
        }
      }
      runInNewContext(
        source.replace(/^export /gm, "") +
          '\n renderBusinessCms=async()=>{};bindDetail(root,ctx,{businessId:"toca"});',
        { root, ctx, FormData: FormDataFixture },
      );
      if (!handler.listener)
        throw new Error("FIXTURE_SUBMIT_LISTENER_REQUIRED");
      await handler.listener({ currentTarget: form, preventDefault() {} });
      expect(requests).toEqual([
        {
          url: "/businesses/toca/cms/profile",
          body: { name: "Toca", catalogCapabilities: selected },
        },
      ]);
    }
  });

  it("does not offer ignored active or available values when creating catalogue items", () => {
    const markup = String(
      runInNewContext(
        source.replace(/^export /gm, "") +
          '\n detailTabs({businessId:"toca"}, String, true)',
      ),
    );
    expect(markup.match(/name="status" disabled/g)).toHaveLength(3);
    expect(markup).toContain('name="available" value="true" disabled');
    expect(markup).toContain(
      "Novos produtos, ofertas e cardápios são criados como rascunho",
    );
    expect(markup).toContain("ative também o produto associado");
  });

  it("enables explicit activation only in edit mode and restores creation mode on reset", () => {
    const heading = {
      textContent: "Novo produto",
      dataset: {} as Record<string, string>,
    };
    const form = {
      elements: { status: { disabled: true }, available: { disabled: true } },
      querySelector: () => heading,
    };
    const sandbox = { form };
    runInNewContext(
      source.replace(/^export /gm, "") + "\n setCatalogEditingMode(form, true)",
      sandbox,
    );
    expect(form.elements.status.disabled).toBe(false);
    expect(form.elements.available.disabled).toBe(false);
    expect(heading.textContent).toBe("Editar item existente");
    runInNewContext(
      source.replace(/^export /gm, "") +
        "\n setCatalogEditingMode(form, false)",
      { form },
    );
    expect(form.elements.status.disabled).toBe(true);
    expect(form.elements.available.disabled).toBe(true);
    expect(heading.textContent).toBe("Novo produto");
    expect(source).toContain("setCatalogEditingMode(form, false)");
    expect(source).toContain("setCatalogEditingMode(form, true)");
  });

  it("requires separate review and publish requests and sends the editable revision", async () => {
    const calls: Array<{ action: string; expectedRevision: number }> = [];
    const result = { textContent: "" };
    const buttons = ["review", "publish"].map((action) => ({
      dataset: { businessPublication: action },
      listener: null as null | (() => Promise<void>),
      addEventListener(_name: string, listener: () => Promise<void>) {
        this.listener = listener;
      },
    }));
    const root = {
      querySelectorAll(selector: string) {
        return selector === "[data-business-publication]" ? buttons : [];
      },
      querySelector(selector: string) {
        return selector === "#business-cms-publication-result" ? result : null;
      },
    };
    const detail = {
      businessId: "toca",
      publication: {
        state: "draft",
        editableRevision: 17,
        publishedRevision: 16,
      },
    };
    const ctx = {
      content: root,
      api: async (_url: string, request: { body: string }) => {
        const input = parseFixtureRequest(request.body);
        if (
          typeof input.action !== "string" ||
          typeof input.expectedRevision !== "number"
        ) {
          throw new Error("FIXTURE_PUBLICATION_REQUEST_INVALID");
        }
        calls.push({
          action: input.action,
          expectedRevision: input.expectedRevision,
        });
        if (input.action === "publish")
          detail.publication.publishedRevision = input.expectedRevision;
      },
    };
    runInNewContext(
      source.replace(/^export /gm, "") +
        "\n renderBusinessCms = async () => {}; bindDetail(root, ctx, detail);",
      { root, ctx, detail },
    );
    expect(calls).toHaveLength(0);
    await buttons[0]?.listener?.();
    expect(calls).toEqual([{ action: "review", expectedRevision: 17 }]);
    expect(detail.publication.publishedRevision).toBe(16);
    expect(result.textContent).toContain("Agora clique em Publicar revisão");
    await buttons[1]?.listener?.();
    expect(calls).toEqual([
      { action: "review", expectedRevision: 17 },
      { action: "publish", expectedRevision: 17 },
    ]);
    expect(detail.publication.publishedRevision).toBe(17);
    expect(result.textContent).toBe("Revisão publicada no mapa.");
  });

  it("keeps publication actions visible before the overflowing mobile tabs", () => {
    const markup = String(
      runInNewContext(
        source.replace(/^export /gm, "") +
          '\n detailTabs({businessId:"toca",publication:{state:"draft",editableRevision:17,publishedRevision:16},catalog:{products:[{status:"draft"}]}}, String, true)',
      ),
    );
    expect(markup.indexOf("data-business-publication-summary")).toBeLessThan(
      markup.indexOf('role="tablist"'),
    );
    expect(markup.match(/data-business-publication="review"/g)).toHaveLength(1);
    expect(markup.match(/data-business-publication="publish"/g)).toHaveLength(
      1,
    );
    expect(markup).toContain(
      "Há alterações salvas que ainda não estão no mapa.",
    );
    expect(markup).toContain("Publicar a empresa não ativa produtos");
    expect(markup).toMatch(/data-business-publication="publish" disabled/);
  });

  it.each(["suspended", "archived"])(
    "does not claim map visibility for %s publication",
    (state) => {
      const markup = String(
        runInNewContext(
          source.replace(/^export /gm, "") +
            "\n publicationSummary(detail, String, false)",
          {
            detail: {
              publication: {
                state,
                editableRevision: 17,
                publishedRevision: 17,
              },
            },
          },
        ),
      );
      expect(markup).toContain("não está visível no mapa");
      expect(markup).not.toContain("A revisão salva já foi publicada no mapa.");
    },
  );

  it("preserves explicit review and capability requirements without publishing on save", () => {
    const render = (state: string, canMutate: boolean) =>
      String(
        runInNewContext(
          source.replace(/^export /gm, "") +
            "\n publicationSummary(detail, String, canMutate)",
          {
            detail: {
              publication: {
                state,
                editableRevision: 17,
                publishedRevision: 16,
              },
            },
            canMutate,
          },
        ),
      );
    expect(render("review", true)).toMatch(
      /data-business-publication="review" disabled/,
    );
    expect(render("review", true)).toMatch(
      /data-business-publication="publish" >Publicar/,
    );
    expect(render("draft", false)).not.toContain(
      'data-business-publication="publish"',
    );
    expect(source).toContain(
      "expectedRevision: detail.publication.editableRevision",
    );
  });

  it("pairs every tab with its named panel and starts with one Tab stop", () => {
    const markup: unknown = runInNewContext(
      source.replace(/^export /gm, "") +
        '\n detailTabs({businessId:"keyboard",profile:{name:"Keyboard"}}, String, false)',
    );
    if (typeof markup !== "string") throw new Error("CMS_MARKUP_REQUIRED");
    const tabs = [...markup.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map(
      ([tag]) => tag,
    );
    const panels = [...markup.matchAll(/<div[^>]*role="tabpanel"[^>]*>/g)].map(
      ([tag]) => tag,
    );
    expect(tabs).toHaveLength(10);
    expect(panels).toHaveLength(tabs.length);
    tabs.forEach((tab, index) => {
      const id = tab.match(/\bid="([^"]+)"/)?.[1];
      const panelId = tab.match(/aria-controls="([^"]+)"/)?.[1];
      expect(id).toBeTruthy();
      expect(panelId).toBeTruthy();
      expect(tab).toContain(`tabindex="${index === 0 ? 0 : -1}"`);
      expect(tab).toContain(`aria-selected="${index === 0}"`);
      expect(panels[index]).toContain(`id="${panelId}"`);
      expect(panels[index]).toContain(`aria-labelledby="${id}"`);
      expect(panels[index]).toContain('tabindex="0"');
      expect(panels[index]?.includes(" hidden")).toBe(index !== 0);
    });
  });

  it("moves focus and selection with arrows, Home and End before and after a click", () => {
    type Key = { key: string; preventDefault: () => void };
    let focused = "overview";
    const panels = new Map(
      ["overview", "profile", "location"].map((id, index) => [
        id,
        { hidden: index !== 0 },
      ]),
    );
    const buttons = [...panels.keys()].map((id, index) => ({
      dataset: { businessCmsTab: id },
      tabIndex: index === 0 ? 0 : -1,
      selected: index === 0 ? "true" : "false",
      listeners: new Map<string, (event: Key) => void>(),
      setAttribute(name: string, value: string) {
        if (name === "aria-selected") this.selected = value;
      },
      addEventListener(name: string, listener: (event: Key) => void) {
        this.listeners.set(name, listener);
      },
      focus() {
        focused = id;
      },
    }));
    const root = {
      querySelectorAll: () => buttons,
      querySelector: (selector: string) =>
        panels.get(selector.match(/="([^"]+)"/)?.[1] ?? ""),
    };
    runInNewContext(source.replace(/^export /gm, "") + "\n bindTabs(root)", {
      root,
    });
    const key = (value: string, expected: string) => {
      let prevented = false;
      const current = buttons.find(
        (button) => button.dataset.businessCmsTab === focused,
      );
      current?.listeners.get("keydown")?.({
        key: value,
        preventDefault: () => {
          prevented = true;
        },
      });
      expect(prevented).toBe(true);
      expect(focused).toBe(expected);
      for (const button of buttons) {
        const selected = button.dataset.businessCmsTab === expected;
        expect(button.tabIndex).toBe(selected ? 0 : -1);
        expect(button.selected).toBe(String(selected));
        expect(panels.get(button.dataset.businessCmsTab)?.hidden).toBe(
          !selected,
        );
      }
    };
    key("ArrowRight", "profile");
    key("ArrowLeft", "overview");
    key("ArrowLeft", "location");
    key("ArrowRight", "overview");
    key("End", "location");
    key("Home", "overview");
    buttons[1]?.focus();
    buttons[1]?.listeners.get("click")?.({ key: "", preventDefault: () => {} });
    key("ArrowRight", "location");
    key("Home", "overview");
    let prevented = false;
    buttons[0]?.listeners.get("keydown")?.({
      key: "Tab",
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(false);
  });

  it("uses the governed businesses namespace and never direct tables", () => {
    expect(source).toContain('list: "/businesses/cms"');
    expect(source).toContain("actorHasCapability");
    expect(source).not.toMatch(/\/api\//i);
    expect(source).not.toMatch(/\bSELECT\b[\s\S]{0,120}\bFROM\b/i);
    expect(source).not.toMatch(/\bINSERT\s+INTO\b/i);
    expect(source).not.toMatch(/\bUPDATE\s+business\b/i);
  });

  it("covers the requested admin surfaces", () => {
    for (const label of [
      "Nova empresa",
      "Localização",
      "Fotos e mídia",
      "Produtos, ofertas e cardápio",
      "Ações no mapa",
      "Prévia da revisão editável",
      "Equipe",
      "Auditoria",
      "Publicação",
    ]) {
      expect(source).toContain(label);
    }
  });

  it("manages Media only through the governed Business CMS contract", () => {
    expect(source).toContain("mediaEntry");
    expect(source).toContain("mediaOrder");
    expect(source).toContain('id="business-cms-media-form"');
    expect(source).toContain("Mídia governada:");
    expect(source).toContain("Incluir no próximo publish");
    expect(source).toContain("data-media-delete");
    expect(source).not.toContain(
      "Gerenciamento de arquivos requer o serviço de armazenamento Media.",
    );
  });

  it("authors and edits Catalog only through the governed Business CMS route", () => {
    expect(source).toContain("catalogDraft");
    expect(source).toContain('data-business-catalog-kind="product"');
    expect(source).toContain('data-business-catalog-kind="offer"');
    expect(source).toContain('data-business-catalog-kind="menu"');
    expect(source).toContain('data-business-catalog-kind="menu-category"');
    expect(source).toContain('data-business-catalog-kind="menu-item"');
    expect(source).toContain("Catálogo governado:");
    const catalogAuthoring = source.slice(
      source.indexOf('<div class="business-cms-catalog-forms">'),
      source.indexOf('<p id="business-cms-catalog-result"'),
    );
    expect(catalogAuthoring).not.toContain('name="businessId"');
    expect(catalogAuthoring).not.toContain('name="placeId"');
    expect(catalogAuthoring).not.toContain('name="destinationId"');
  });

  it("keeps CTA resolution and money authority outside the browser", () => {
    expect(source).toContain(
      "As ações são projetadas pelo registry do servidor.",
    );
    expect(source).toContain("Inventory / Ticketing");
  });

  it("preserves legacy Business 360 as explicit integration fallback", () => {
    expect(source).toContain("legacyRender");
    expect(source).toContain("Modo compatibilidade");
    expect(source).toContain("BUSINESS_ADMIN_ROUTE_NOT_ALLOWED");
  });
});

describe("Business creation cancellation", () => {
  it("allows both cancellation submitters to bypass validation while Create keeps it", () => {
    const markup: unknown = runInNewContext(
      source.replace(/^export /gm, "") +
        "\n wizardMarkup({destinations:[],categories:[]},String)",
    );
    if (typeof markup !== "string") throw new Error("CMS_MARKUP_REQUIRED");
    const cancel = [...markup.matchAll(/<button[^>]*value="cancel"[^>]*>/g)];
    expect(cancel).toHaveLength(2);
    for (const [tag] of cancel) {
      expect(tag).toContain('type="submit"');
      expect(tag).toContain("formnovalidate");
    }
    const create = markup.match(/<button[^>]*value="default"[^>]*>/)?.[0];
    expect(create).toContain('type="submit"');
    expect(create).not.toContain("formnovalidate");
    expect(markup).toContain('<form method="dialog"');
    expect(markup).toContain('required name="name"');
  });
});

describe("contextual portal launch and return", () => {
  const reader = readFileSync(
    new URL("../../public/portal-admin-entry.js", import.meta.url),
    "utf8",
  );
  const actions = readFileSync(
    new URL(
      "../../../control-center/public/control-center-portal-actions.js",
      import.meta.url,
    ),
    "utf8",
  );
  const contract =
    reader.replace(/^export /gm, "") +
    "\n" +
    actions.replace(/^import [\s\S]*?;\n/u, "").replace(/^export /gm, "");
  const context = {
    businessId: "toca-do-morcego",
    placeId: "place-toca",
    destinationId: "morro-de-sao-paulo",
  };
  it("round trips the exact business, place, destination, tab and filters", () => {
    const result = runInNewContext(
      contract +
        `\n
      const hash = contextualBusinessLink(entry,"query=Toca&destinationId=&categoryId=nightlife");
      const route = contextualBusinessRoute(hash,entry.businessId);
      const c = businessPortalContext({...route,tab:"profile"},entry);
      const link = administrativePortalLink(c);
      const parsed = parseAdministrativePortal("business",new URL(link,"https://fixture.invalid").search);
      ({hash,route,c,parsed,back:controlCenterReturn(parsed)})`,
      { entry: context, URL, URLSearchParams },
    ) as {
      route: { placeId: string; filterQuery: string };
      parsed: unknown;
      c: unknown;
      back: string;
    };
    expect(result.route.placeId).toBe(context.placeId);
    expect(result.route.filterQuery).toBe("query=Toca&categoryId=nightlife");
    expect(result.parsed).toEqual(result.c);
    expect(result.back).toContain("ccTab=profile");
  });
  it.each(["&ccPlace=foreign", "&ccDestination=foreign", "&unknown=1"])(
    "rejects ambiguous context %s",
    (extra) => {
      expect(() => {
        runInNewContext(
          contract +
            `\n contextualBusinessRoute(contextualBusinessLink(entry)+extra,entry.businessId)`,
          { entry: context, extra, URL, URLSearchParams },
        );
      }).toThrow();
    },
  );
  it("preserves affiliate membership contexts and query, not the operator as participant", () => {
    const result = runInNewContext(
      contract +
        `\n
      const route=affiliateReturnRoute("#affiliates:aff_fixture_123?query=Toca&ccScope=global","aff_fixture_123");
      affiliatePortalContexts(route,{affiliate:{affiliateId:"aff_fixture_123"},memberships:[{destinationId:"morro"},{destinationId:"morro"},{destinationId:"itacare"}]})`,
      { URL, URLSearchParams },
    ) as Array<{ id: string; destinationId: string; returnHash: string }>;
    expect(result.map((c: { id: string }) => c.id)).toEqual([
      "aff_fixture_123",
      "aff_fixture_123",
    ]);
    expect(
      result.map((c: { destinationId: string }) => c.destinationId),
    ).toEqual(["morro", "itacare"]);
    expect(result[0]?.returnHash).toContain("query=Toca");
  });
  it("keeps linked units distinct in the directory and never downgrades scoped entry", async () => {
    const results = (await runInNewContext(
      contract +
        "\n" +
        source.replace(/^export /gm, "") +
        "\n" +
        String.raw`(async () => {
  const result = [];
  function check(name, actual) { result.push({ name, pass: !!actual }); }
  const escape = (value) => String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
  const rows = [
    { businessId: "hotel-grupo", placeId: "hotel-unidade-a", destinationId: "morro-de-sao-paulo", name: "Hotel A" },
    { businessId: "hotel-grupo", placeId: "hotel-unidade-b", destinationId: "morro-de-sao-paulo", name: "Hotel B" },
    { businessId: "hotel-grupo", placeId: "hotel-unidade-c", destinationId: "itacare", name: "Hotel C" },
    { businessId: "hotel-global", placeId: null, destinationId: null, name: "Empresa sem unidade" },
    { businessId: "hotel-parcial", placeId: "place-incompleto", destinationId: null },
    { businessId: "hotel-invalido", placeId: "invalid!", destinationId: "itacare" },
    { businessId: "hotel-ausente" },
  ];
  const filters = "query=Hotel+Grupo&categoryId=hotel&publicationState=draft&locationStatus=confirmed";
  function extract(markup) {
    return [...markup.matchAll(/<tr>([\s\S]*?)<\/tr>/gu)].map((match) => ({
      text: match[1],
      links: [...match[1].matchAll(/href="([^"]+)"/gu)].map((a) =>
        a[1].replaceAll("&amp;", "&")),
    }));
  }
  function list(query, allowGlobal, modelDestination) {
    return extract(businessRows(
      { businesses: rows, filters: { destinationId: modelDestination } },
      escape,
      (entry) => contextualBusinessLink(entry, query),
      "?" + query,
      allowGlobal,
    ));
  }
  const visible = list(filters, true);
  const valid = rows.slice(0, 3);
  check("three primary links carry exact distinct unit identity", valid.every((row, i) => {
    try {
      const route = contextualBusinessRoute(visible[i].links[0], row.businessId);
      return route?.placeId === row.placeId &&
        route?.placeDestinationId === row.destinationId &&
        route?.filterQuery === filters;
    } catch { return false; }
  }));
  check("one explicit global administration separate from the unit", visible.slice(0, 3).every((row) =>
    row.text.includes(">Empresa global</a>") &&
    row.links.filter((href) => href === "#businesses:hotel-grupo?" + filters).length === 1));
  const restricted = list(filters, false);
  check("no global shortcut when not permitted",
    restricted.slice(0, 3).every((row) => row.links.every((href) => href.includes("ccPlace="))) && restricted[3].links.length === 0);
  check("true unlinked row has global principal and filters",
    visible[3].links[0] === "#businesses:hotel-global?" + filters &&
    visible[3].text.includes("Empresa global"));
  check("partial invalid missing identities have no fallback links",
    visible.slice(4).every((row) => row.links.length === 0 && row.text.includes("indisponível")));
  const scoped = list(filters + "&destinationId=itacare", true, "itacare");
  check("filter mismatch excludes foreign and unlinked shortcuts",
    [0, 1, 3, 4, 5, 6].every((i) => scoped[i].links.length === 0) &&
    scoped[2].links[0]?.includes("ccPlace=hotel-unidade-c"));
  const inconsistent = list(filters, true, "itacare");
  check("server-declared destination mismatch also fails closed",
    inconsistent[0].links.length === 0 && inconsistent[2].links[0]?.includes("ccPlace=hotel-unidade-c"));
  const primary = visible[1].links[0];
  // Exercise the real list renderer rather than assuming the helper receives permission.
  async function renderDirectory(read, support) {
    location.hash = "#businesses?" + filters;
    let fallback = 0, calls = 0, error;
    const listRoot = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
    try { await renderBusinessCms({
      content: listRoot, escapeHtml: escape, isCurrent: () => true,
      actorHasCapability: (cap) => read && cap === "business.read",
      contextualLink: contextualBusinessLink,
      supportEntityContext: () => support ? "<p>Support</p>" : "",
      api: async () => { calls++; return { businesses: rows, filters: {} }; },
    }, null, { legacyRender: () => { fallback++; } }); } catch (cause) { error = cause.message; }
    return { listing: extract(listRoot.innerHTML), fallback, calls, error };
  }
  const ownerList = await renderDirectory(true, false);
  const supportList = await renderDirectory(true, true);
  const deniedList = await renderDirectory(false, true);
  const hasGlobal = (listing) => listing.find((row) => row.text.includes("Hotel A"))?.text.includes(">Empresa global</a>");
  check("global shortcut respects existing business.read UI gate, including legitimate support",
    ownerList.fallback === 0 && supportList.fallback === 0 && deniedList.fallback === 0 &&
    hasGlobal(ownerList.listing) && hasGlobal(supportList.listing) && !hasGlobal(deniedList.listing) &&
    deniedList.error === "BUSINESS_DIRECTORY_SCOPE_MISMATCH" &&
    deniedList.calls === 0 && deniedList.listing.length === 0);
  // New primary hashes are per-unit, so returning focus must identify the second unit.
  let onClick, focused = [], scrolled = [];
  const linkObjects = visible.slice(0, 3).map((row, index) => ({
    getAttribute: () => row.links[0],
    focus: () => focused.push(index),
    scrollIntoView: () => scrolled.push(index),
  }));
  const table = { addEventListener: (type, callback) => { if (type === "click") onClick = callback; } };
  const listRoot = {
    querySelector: (selector) => selector === ".table-wrap" ? table : null,
    querySelectorAll: () => linkObjects,
  };
  bindList(listRoot, { isCurrent: () => true }, {});
  onClick?.({ target: { closest: () => linkObjects[1] }, button: 0 });
  bindList(listRoot, { isCurrent: () => true }, {});
  check("list return focus selects the same specific unit rather than first business",
    focused.length === 1 && focused[0] === 1 && scrolled.length === 1 && scrolled[0] === 1);
  const back = { href: "" };
  const root = {
    innerHTML: "",
    querySelector: (selector) => selector === ".business-cms-detail-heading a" ? back : null,
    querySelectorAll: () => [],
  };
  async function open(hash, mode) {
    location.hash = hash;
    root.innerHTML = "";
    back.href = "";
    const requests = [];
    let grants = 0, fallbacks = 0;
    const ctx = {
      content: root, escapeHtml: escape,
      actorHasCapability: () => true, isCurrent: () => true,
      contextualRoute: (id) => contextualBusinessRoute(location.hash, id),
      contextualLink: contextualBusinessLink,
      portalGrant: async (c) => {
        grants++;
        if (c.placeId !== rows[1].placeId || c.destinationId !== rows[1].destinationId)
          throw Error("WRONG_UNIT");
        if (mode === "denied") return null;
        if (mode === "revoked" && grants === 2) return null;
        return { operatorId: "operator", tabs: ["overview"] };
      },
      api: async (path, init) => {
        requests.push([path, init?.method ?? "GET"]);
        if (mode === "unavailable") throw Object.assign(Error("PLACE_PLATFORM_UNAVAILABLE"), {
          body: { error: "PLACE_PLATFORM_UNAVAILABLE" },
        });
        return { ...rows[1], profile: { name: rows[1].name } };
      },
    };
    let status;
    try { status = await renderBusinessCms(ctx, rows[1].businessId, {
      legacyRender: () => { fallbacks++; },
    }); } catch { status = false; }
    return { status, requests, grants, fallbacks, back: back.href,
      html: root.innerHTML };
  }
  const chosen = await open(primary, "ok");
  const selectedPath = "/businesses/hotel-grupo/cms?placeId=hotel-unidade-b&destinationId=morro-de-sao-paulo";
  check("following emitted primary reads exactly selected unit, two grants, no mutation/fallback",
    chosen.status === true && chosen.requests.length === 1 &&
    chosen.requests[0][0] === selectedPath && chosen.requests[0][1] === "GET" &&
    chosen.grants === 2 && chosen.fallbacks === 0);
  check("contextual Back uses exact original filters", chosen.back === "#businesses?" + filters);
  const replay = await open(primary, "ok");
  check("same saved hash is deterministic on re-entry/refresh analogue",
    replay.requests[0]?.[0] === selectedPath && replay.back === chosen.back);
  for (const mode of ["denied", "revoked", "unavailable"]) {
    const negative = await open(primary, mode);
    check("emitted link " + mode + " never opens global/legacy or writes",
      negative.status === false && negative.fallbacks === 0 &&
      negative.requests.every((request) => request[0] === selectedPath && request[1] === "GET") &&
      negative.html.includes("Não foi possível confirmar o acesso"));
  }
  const global = await open("#businesses:hotel-grupo?" + filters, "ok");
  check("separate global action keeps established editable route and distinct heading",
    global.status === true && global.requests.length === 1 &&
    global.requests[0][0] === "/businesses/hotel-grupo/cms" &&
    global.grants === 0 && global.html.includes("Empresa global —") &&
    global.back === "#businesses?" + filters);
  return result;
})()`,
      { URL, URLSearchParams, location: { hash: "" } },
    )) as Array<{ name: string; pass: boolean }>;
    expect(results).toHaveLength(16);
    expect(results.filter((result) => !result.pass)).toEqual([]);
  });
  it("uses the governed destination registry and rejects cross-scope directory fallback", async () => {
    const results = (await runInNewContext(
      source.replace(/^export /gm, "") +
        "\n" +
        String.raw`(async () => {
  const checks = [];
  function check(name, pass) { checks.push({ name, pass: Boolean(pass) }); }
  const registry = [
    { id: "morro-de-sao-paulo", status: "active", branding: { name: "Morro de São Paulo" } },
    { id: "itacare", status: "active", branding: { name: "Itacaré" } },
    { id: "ilheus", status: "active", branding: { name: "Ilhéus" } },
    { id: "em-revisao", status: "suspended", branding: { name: "Em revisão" } },
  ];
  const morro = { businessId: "hotel-a", placeId: "unidade-a", destinationId: "morro-de-sao-paulo", name: "Hotel Morro" };
  const filters = (id) => ({ destinationId: id });
  const escape = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const logicalError = (code, status=503) => Object.assign(Error(code), { body: { error: code }, status });
  async function render(options = {}) {
    location.hash = options.hash ?? "#businesses";
    let calls = [], legacy = 0, current = true, read = options.read !== false, mutate = true;
    const root = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [],
      prepend: () => {} };
    const ctx = {
      content: root, escapeHtml: escape,
      actorHasCapability: (cap) => cap === "business.read" ? read :
        cap === "platform.read" ? options.platform !== false : cap === "business.update" && mutate,
      supportEntityContext: () => options.support ? "<p>Support</p>" : "",
      currentAdminSession: () => ({
        actor: { id: "operator-fixture", canonicalRole: "PLATFORM_ADMIN", status: "active",
          capabilities: [read && "business.read", options.platform !== false && "platform.read", mutate && "business.update"].filter(Boolean) },
        support: options.support ? { effectiveUser: { id: "fixture" } } : null,
      }),
      currentDestinationScope: () => ({ scope: "global", destinationId: null }),
      isCurrent: () => current,
      contextualLink: () => null,
      api: async (path, init) => {
        calls.push([path, init?.method ?? "GET", init?.cache ?? null]);
        if (path === "/destinations") {
          if (options.staleRegistry) current = false;
          if (options.loseRead) read = false;
          if (options.registryError) throw options.registryError;
          return { destinations: options.registry ?? registry };
        }
        if (path.startsWith("/businesses/cms")) {
          if (options.staleList) current = false;
          if (options.loseMutate) mutate = false;
          if (options.cmsError) throw options.cmsError;
          const id = new URLSearchParams(path.split("?", 2)[1]).get("destinationId") ?? "";
          const businesses = options.foreign ? [morro] :
            !id || id === morro.destinationId ? [morro] : [];
          return { filters: filters(options.mismatch ? "wrong" : id), businesses,
            destinations: businesses.map(row => ({ id: row.destinationId, name: row.destinationId })),
            categories: [] };
        }
        if (path === "/businesses/hotel-a/cms") return { ...morro, profile: { name: morro.name } };
        throw Error("unexpected API");
      },
    };
    let status, error;
    try { status = await renderBusinessCms(ctx, options.businessId ?? null, {
      legacyRender: async () => { legacy++; root.innerHTML = "LEGACY_DIRECTORY"; },
    }); } catch (cause) { error = cause.message; }
    return { status, error, calls, legacy, html: root.innerHTML };
  }
  const scoped = (id) => "#businesses?destinationId=" + id;
  const paths = (r) => r.calls.map(c => c[0]).join("|");
  const morroResult = await render({ hash: scoped("morro-de-sao-paulo") });
  check("Morro selected but Itacare and empty Ilheus remain available", morroResult.status === true &&
    paths(morroResult) === "/destinations|/businesses/cms?destinationId=morro-de-sao-paulo" &&
    morroResult.calls[0][2] === "no-store" && morroResult.html.includes('option value="itacare"') &&
    morroResult.html.includes('option value="ilheus"') && morroResult.html.includes('option value="morro-de-sao-paulo" selected'));
  const emptyItacare = await render({ hash: scoped("itacare") });
  check("Itacare empty list is scoped, not Morro or missing selector", emptyItacare.status === true &&
    emptyItacare.html.includes('option value="itacare" selected') &&
    emptyItacare.html.includes('Nenhuma empresa encontrada.') && !emptyItacare.html.includes("Hotel Morro") &&
    paths(emptyItacare) === "/destinations|/businesses/cms?destinationId=itacare" && emptyItacare.legacy === 0);
  const suspended = await render({ hash: scoped("em-revisao") });
  check("legitimate administrative read of suspended registry item is explicit", suspended.status === true &&
    suspended.html.includes('option value="em-revisao" selected>Em revisão (suspenso)') &&
    suspended.html.includes("Nenhuma empresa encontrada.") && suspended.calls.every(c => c[1] === "GET"));
  const gone = logicalError("DESTINATION_ADMIN_OWNER_UNAVAILABLE");
  const globalUnavailable = await render({ registryError: gone });
  check("registry failure preserves legitimate global directory but disables destination actions",
    globalUnavailable.status === true && globalUnavailable.html.includes("Hotel Morro") &&
    globalUnavailable.html.includes('select name="destinationId" disabled') &&
    globalUnavailable.html.includes("Destinos indisponíveis") &&
    globalUnavailable.html.includes("data-business-cms-new disabled") &&
    !globalUnavailable.html.includes('id="business-cms-wizard"') && globalUnavailable.legacy === 0);
  const emptyRegistry = await render({ registry: [] });
  check("empty registry preserves global consultation without enabling destination actions",
    emptyRegistry.status === true && emptyRegistry.html.includes("Hotel Morro") &&
    emptyRegistry.html.includes('select name="destinationId" disabled') &&
    !emptyRegistry.html.includes('id="business-cms-wizard"'));
  const lostMutation = await render({ loseMutate: true });
  check("mutation capability lost during list cannot expose create wizard", lostMutation.status === true &&
    lostMutation.html.includes("data-business-cms-new disabled") && !lostMutation.html.includes('id="business-cms-wizard"'));
  const scopedUnavailable = await render({ hash: scoped("itacare"), registryError: gone });
  check("scoped registry failure no list no legacy", scopedUnavailable.error === gone.message &&
    paths(scopedUnavailable) === "/destinations" && scopedUnavailable.legacy === 0 && scopedUnavailable.html === "");
  const unknown = await render({ hash: scoped("desconhecido") });
  check("unknown destination rejected before list", unknown.error === "DESTINATION_FILTER_UNAVAILABLE" &&
    paths(unknown) === "/destinations" && unknown.legacy === 0);
  const malformed = await render({ hash: scoped("itacare"), registry: [...registry, registry[1]] });
  check("ambiguous registry does not expose scoped directory", malformed.error === "DESTINATION_FILTER_UNAVAILABLE" &&
    paths(malformed) === "/destinations" && malformed.legacy === 0);
  const malformedGlobal = await render({ registry: [...registry, { id: "itacare", status: "bad" }] });
  check("malformed registry degrades global read without leaking invalid options", malformedGlobal.status === true &&
    malformedGlobal.html.includes('select name="destinationId" disabled') && !malformedGlobal.html.includes('option value="itacare"'));
  const unauth = await render({ read: false });
  check("no business.read denies before any API or fallback", unauth.error === "BUSINESS_DIRECTORY_SCOPE_MISMATCH" &&
    unauth.calls.length === 0 && unauth.legacy === 0);
  const support = await render({ platform: false, support: true });
  check("legitimate support global read does not request new registry permission", support.status === true &&
    paths(support) === "/businesses/cms" && support.html.includes("Hotel Morro") &&
    support.html.includes('select name="destinationId" disabled') && support.legacy === 0);
  const duplicate = await render({ hash: scoped("morro-de-sao-paulo") + "&destinationId=itacare" });
  check("duplicate explicit destination is rejected", duplicate.error === "INVALID_DESTINATION_FILTER" &&
    duplicate.calls.length === 0 && duplicate.legacy === 0);
  for (const mode of ["foreign","mismatch"]) {
    const wrong = await render({ hash: scoped("itacare"), [mode]: true });
    check("scope mismatch "+mode+" denies render and fallback", wrong.error === "BUSINESS_DIRECTORY_SCOPE_MISMATCH" &&
      wrong.html === "" && wrong.legacy === 0);
  }
  const stale = await render({ hash: scoped("itacare"), staleRegistry: true });
  check("stale registry result no list or render", stale.html === "" && paths(stale) === "/destinations" && stale.legacy === 0);
  const staleList = await render({ hash: scoped("itacare"), staleList: true });
  check("stale list result cannot render", staleList.html === "" && staleList.calls.length === 2 && staleList.legacy === 0);
  const lost = await render({ hash: scoped("itacare"), loseRead: true });
  check("capability lost during registry fails closed", lost.error === "DESTINATION_REGISTRY_UNAVAILABLE" &&
    paths(lost) === "/destinations" && lost.legacy === 0);
  const globalCmsError = await render({ cmsError: logicalError("PLACE_PLATFORM_UNAVAILABLE") });
  check("global CMS unavailable keeps established legacy read", globalCmsError.legacy === 1 &&
    globalCmsError.html === "LEGACY_DIRECTORY");
  const cachedUnavailable = await render({ hash: scoped("itacare"), cmsError: logicalError("PLACE_PLATFORM_UNAVAILABLE") });
  check("cached CMS unavailability cannot downgrade explicit Itacare to global", cachedUnavailable.legacy === 0 &&
    cachedUnavailable.html === "" && paths(cachedUnavailable) === "/destinations|/businesses/cms?destinationId=itacare");
  const recovery = await render({ hash: scoped("itacare") });
  check("explicit scope recovers on fresh successful CMS read", recovery.status === true && recovery.legacy === 0 &&
    recovery.html.includes("Nenhuma empresa encontrada."));
  const globalDetail = await render({ hash: "#businesses:hotel-a?destinationId=itacare", businessId: "hotel-a" });
  check("separate global company action preserves global identity, destination filter only for return",
    globalDetail.status === true && paths(globalDetail) === "/businesses/hotel-a/cms" &&
    globalDetail.html.includes("Empresa global —"));
  return checks;
})()`,
      {
        URLSearchParams,
        location: { hash: "" },
        document: { createElement: () => ({}) },
      },
    )) as Array<{ name: string; pass: boolean }>;
    expect(results).toHaveLength(22);
    expect(results.filter((result) => !result.pass)).toEqual([]);
  });
  it("denies explicit contextual CMS without a grant without invoking a global fallback", async () => {
    let calls = 0;
    const ctx = {
      actorHasCapability: () => true,
      isCurrent: () => true,
      contextualRoute: () => ({
        placeId: context.placeId,
        placeDestinationId: context.destinationId,
        tab: "overview",
      }),
      portalGrant: async () => null,
      api: async () => {
        calls++;
      },
    };
    await expect(
      runInNewContext(
        source.replace(/^export /gm, "") +
          "\n renderBusinessCms(ctx,id,{legacyRender:legacy})",
        {
          ctx,
          id: context.businessId,
          legacy: () => {
            calls++;
          },
          URLSearchParams,
        },
      ),
    ).rejects.toThrow("PORTAL_ACCESS_DENIED");
    expect(calls).toBe(0);
  });
  it("denies a mismatched contextual CMS detail instead of rendering or falling back", async () => {
    let calls = 0;
    const ctx = {
      actorHasCapability: () => true,
      isCurrent: () => true,
      contextualRoute: () => ({
        placeId: context.placeId,
        placeDestinationId: context.destinationId,
        tab: "overview",
      }),
      portalGrant: async () => ({ tabs: ["overview"], operatorId: "operator" }),
      api: async (path: string) => {
        expect(path).toContain("placeId=place-toca");
        calls++;
        return { ...context, destinationId: "foreign" };
      },
    };
    await expect(
      runInNewContext(
        source.replace(/^export /gm, "") +
          "\n renderBusinessCms(ctx,id,{legacyRender:legacy})",
        {
          ctx,
          id: context.businessId,
          legacy: () => {
            calls++;
          },
          URLSearchParams,
        },
      ),
    ).rejects.toThrow("PORTAL_IDENTITY_MISMATCH");
    expect(calls).toBe(1);
  });
});

describe("Control Center catalogue service configuration", () => {
  function renderCatalogue(
    detail: unknown,
    canMutate: boolean,
    tabs?: readonly string[],
  ) {
    return String(
      runInNewContext(
        source.replace(/^export /gm, "") +
          "\n detailTabs(detail, escapeHtml, canMutate, tabs)",
        {
          detail,
          canMutate,
          tabs,
          escapeHtml: (value: unknown) =>
            String(value)
              .replaceAll("&", "&amp;")
              .replaceAll("<", "&lt;")
              .replaceAll(">", "&gt;"),
        },
      ),
    );
  }

  it("keeps menu and offers independent for one establishment without inventing a ticket service", () => {
    const markup = renderCatalogue(
      {
        businessId: "empresa-toca",
        placeId: "local-toca",
        destinationId: "morro-de-sao-paulo",
        profile: { catalogCapabilities: ["menu", "offers"] },
        catalog: {
          menus: [{ id: "cardapio", name: "Almoço", status: "active" }],
          products: [{ id: "produto", name: "Sunset", status: "draft" }],
          offers: [{ id: "oferta", productId: "produto", status: "active" }],
        },
      },
      true,
    );
    expect(markup).toContain(
      "O mesmo local pode apresentar cardápio, produtos e ofertas simultaneamente.",
    );
    expect(markup).toContain("Cardápio<small>Botão selecionado no perfil");
    expect(markup).toContain("Ofertas<small>Botão selecionado no perfil");
    expect(markup).toContain("Produtos<small>Botão não selecionado no perfil");
    expect(markup).not.toMatch(/name="catalogCapabilities" value="tickets"/);
    expect(markup).toContain("não confirma uma venda nem publicação");
  });

  it("reports declared offer periods and capacity without claiming live inventory", () => {
    const markup = renderCatalogue(
      {
        businessId: "empresa",
        catalog: {
          offers: [
            {
              id: "evento",
              productId: "p",
              salesStartsAt: "2026-12-30T15:00:00Z",
              salesEndsAt: "2026-12-31T15:00:00Z",
              experienceStartsAt: "2026-12-31T19:00:00Z",
              experienceEndsAt: "2027-01-01T03:00:00Z",
              capacity: 0,
            },
            {
              id: "outro",
              productId: "p",
              capacity: null,
              salesStartsAt: "<script>alert(1)</script>",
              salesEndsAt: null,
            },
          ],
        },
      },
      false,
    );
    expect(markup).toContain("Vendas (UTC): 2026-12-30T15:00:00.000Z");
    expect(markup).toContain("Experiência (UTC): 2026-12-31T19:00:00.000Z");
    expect(markup).toContain("Capacidade declarada: 0");
    expect(markup).toContain("Capacidade declarada: não informada");
    expect(markup).toContain("Vendas (UTC): não informado");
    expect(markup).not.toContain("<script>alert(1)</script>");
  });

  it("does not infer a profile selection or unpublished schedule from the reduced catalog projection", () => {
    const markup = renderCatalogue(
      {
        businessId: "empresa",
        profile: { catalogCapabilities: ["menu"] },
        catalog: { offers: [{ id: "o", productId: "p", status: "active" }] },
      },
      false,
      ["catalog"],
    );
    expect(markup).toContain("Configuração não disponibilizada nesta visão");
    expect(markup).not.toContain("Botão selecionado no perfil");
    expect(markup).not.toContain("Vendas (UTC)");
    expect(markup).not.toContain("Capacidade declarada:");
    expect(markup).not.toContain("data-business-catalog-kind");
    expect(markup).not.toContain('name="catalogCapabilities"');
  });

  it("does not expose catalog summary through a noncatalog contextual tab", () => {
    const markup = renderCatalogue(
      {
        businessId: "empresa",
        profile: { catalogCapabilities: ["menu", "offers"] },
        catalog: {
          offers: [
            {
              id: "o",
              salesStartsAt: "2026-12-31T19:00:00Z",
              salesEndsAt: null,
            },
          ],
        },
      },
      false,
      ["profile"],
    );
    expect(markup).not.toContain("data-business-catalog-services");
    expect(markup).not.toContain("Vendas (UTC)");
  });
});

describe("Business CMS creation under governed destination", () => {
  it("creates the first company in an empty active destination and revalidates authority before any POST", async () => {
    const results = (await runInNewContext(
      source.replace(/^export /gm, "") +
        "\n" +
        String.raw`(async()=>{
  const checks=[];
  const check=(name,pass)=>checks.push({name,pass:Boolean(pass)});
  const morro="morro-de-sao-paulo",ita="itacare",sun="em-revisao";
  const registry=[
    {id:morro,status:"active",branding:{name:"Morro"}},
    {id:ita,status:"active",branding:{name:"Itacaré"}},
    {id:sun,status:"suspended",branding:{name:"Em revisão"}},
  ];
  const active={actor:{id:"owner-fixture",canonicalRole:"PLATFORM_OWNER",status:"active",
    capabilities:["business.read","platform.read","business.update"]},support:null};
  const other={...active,actor:{...active.actor,id:"other-owner"}};
  const row={businessId:"hotel-morro",placeId:"unit-morro",destinationId:morro,name:"Hotel Morro"};
  const escape=value=>String(value??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll('"',"&quot;");
  async function fixture(o={}){
    const hash=o.hash??"#businesses";
    location.hash=hash;let current=true,session=o.initialActor??active;
    let scope=o.scope??{scope:"global",destinationId:null};
    let reads=0,opened=0,html="",post=[],calls=[],failure;
    let initialFormOptions=[],formSelected="";
    const handlers={},form={fields:{name:"Hotel novo",businessId:"hotel-new",categoryId:"hotels",destinationId:"",
      shortDescription:"Descrição",contact:""},addEventListener(type,fn){handlers[type]=fn;}};
    const button={disabled:false},result={textContent:""};
    const dialog={open:false,showModal(){opened++;this.open=true},addEventListener(type,fn){handlers["dialog-"+type]=fn}};
    let formPresent=false;
    const root={querySelectorAll:()=>[],querySelector(selector){
      if(selector==="#business-cms-create-form")return formPresent?form:null;
      if(selector==="#business-cms-wizard")return formPresent?dialog:null;
      if(selector==="#business-cms-create-result")return formPresent?result:null;
      if(selector==="[data-business-cms-new]")return {addEventListener(t,fn){handlers.open=fn}};
      return null;
    }};
    Object.defineProperty(root,"innerHTML",{get:()=>html,set(value){
      html=value;formPresent=value.includes('id="business-cms-create-form"');
      if(formPresent){
        const markup=value.match(/<form method="dialog"[\s\S]*?<select required name="destinationId">([\s\S]*?)<\/select>/u);
        const opts=[...((markup?.[1]??"").matchAll(/<option value="([^"]*)"([^>]*)>/gu))];
        initialFormOptions=opts.map(m=>m[1]);formSelected=opts.find(m=>/\bselected\b/u.test(m[2]))?.[1]??opts[0]?.[1]??"";
        form.fields.destinationId=formSelected;
      }
    }});
    const ctx={content:root,escapeHtml:escape,currentAdminSession:()=>session,currentDestinationScope:()=>scope,
      actorHasCapability:cap=>session.actor?.capabilities?.includes(cap)===true,
      supportEntityContext:()=>session.support?"support":"",
      isCurrent:()=>current&&location.hash===hash,contextualLink:()=>null,
      api:async(path,init={})=>{
        calls.push([path,init.method??"GET",init.cache??null]);
        if(path==="/destinations"){
          ++reads;
          if(reads===1)return {destinations:o.registry??registry};
          if(o.freshError)throw Error("registry-unavailable");
          if(o.changeHash)location.hash="#content";
          if(o.changeScope)scope={scope:"destination",destinationId:morro};
          if(o.changeActor)session=other;
          if(o.editField){form.fields[o.editField]=o.editValue;}
          if(o.aba){const old=form.fields.name;form.fields.name="Edit";handlers.input?.();form.fields.name=old;handlers.input?.();}
          if(o.cancelInFlight){dialog.open=false;handlers["dialog-cancel"]?.();handlers["dialog-close"]?.();if(o.reopen)dialog.showModal();}
          return {destinations:o.freshRegistry??registry};
        }
        if(path==="/session")return o.freshSession??session;
        if(path.startsWith("/businesses/cms")&&init.method==="POST"){post.push(JSON.parse(init.body));return {businessId:"hotel-new"};}
        if(path.startsWith("/businesses/cms")){
          const selected=new URLSearchParams(path.split("?",2)[1]).get("destinationId")??"";
          const businesses=(!selected||selected===morro)?[row]:[];
          return {filters:{destinationId:selected},businesses,
            destinations:businesses.map(r=>({id:r.destinationId,name:r.destinationId})),
            categories:[{id:"hotels",name:"Hotéis"}]};
        }
        throw Error("Unexpected fixture API");
      },
    };
    let value;
    try{value=await renderBusinessCms(ctx,null);}catch(e){failure=e.message;}
    const wizard=formPresent;
    if(o.selection!==undefined)form.fields.destinationId=o.selection;
    if(o.beforeActor)session=other;
    if(o.beforeScope)scope={scope:"destination",destinationId:morro};
    handlers.open?.();
    let firstPosts,firstButtonEnabled;
    if(handlers.submit&&!o.noSubmit&&opened){
      const event={currentTarget:form,submitter:button,preventDefault(){}};
      if(o.cancel)event.submitter={value:"cancel"};
      if(o.double)await Promise.all([handlers.submit(event),handlers.submit(event)]);
      else await handlers.submit(event);
      firstPosts=post.length;firstButtonEnabled=!button.disabled;
      if(o.retry)await handlers.submit(event);
    }
    return {value,html,wizard,initialFormOptions,formSelected,post,calls,failure,opened,buttonEnabled:!button.disabled,
      result:result.textContent,firstPosts,firstButtonEnabled,fields:form.fields,hash:location.hash};
  }
  const empty=await fixture({hash:"#businesses?destinationId="+ita});
  check("first company on active empty Itacare uses registry and exact selected destination",empty.wizard&&
    empty.initialFormOptions.join("|")==="|"+ita&&empty.formSelected===ita&&empty.post.length===1&&empty.post[0].destinationId===ita);
  check("fresh registry and actual session before POST",empty.calls.filter(c=>c[0]==="/destinations"&&c[2]==="no-store").length===2&&
    empty.calls.some(c=>c[0]==="/session"&&c[2]==="no-store")&&empty.calls.findIndex(c=>c[0]==="/session")<empty.calls.findIndex(c=>c[1]==="POST"));
  const global=await fixture({noSubmit:true});
  check("global creation uses all active registry choices incl empty, no suspended or implied default",global.wizard&&
    global.initialFormOptions.join("|")==="|"+morro+"|"+ita&&global.formSelected==="");
  const goodMorro=await fixture({selection:morro});
  check("explicit globally selected Morro remains legitimate",goodMorro.post.length===1&&goodMorro.post[0].destinationId===morro);
  const noSelection=await fixture();
  check("global missing selection sends no POST",noSelection.post.length===0);
  const suspended=await fixture({hash:"#businesses?destinationId="+sun});
  check("suspended destination remains readable but creation disabled",suspended.value===true&&!suspended.wizard&&
    suspended.html.includes("Em revisão (suspenso)")&&suspended.post.length===0);
  const scoped={hash:"#businesses?destinationId="+ita};
  const shellScoped=await fixture({scope:{scope:"destination",destinationId:ita}});
  check("shell destination restricts creation even if hash global",shellScoped.initialFormOptions.join("|")==="|"+ita&&shellScoped.post.length===1&&shellScoped.post[0].destinationId===ita);
  const conflict=await fixture({...scoped,scope:{scope:"destination",destinationId:morro}});
  check("shell and explicit hash disagreement prevents creation",!conflict.wizard&&conflict.post.length===0);
  for(const [name,opts] of [
    ["forced foreign destination",{selection:morro}],
    ["fresh registry unavailable",{freshError:true}],
    ["fresh selected removed",{freshRegistry:[registry[0]]}],
    ["fresh selected suspended",{freshRegistry:[registry[0],{...registry[1],status:"suspended"}]}],
    ["fresh malformed registry",{freshRegistry:[...registry,registry[1]]}],
    ["fresh session role changed",{freshSession:{...active,actor:{...active.actor,canonicalRole:"PLATFORM_ADMIN"}}}],
    ["fresh session capability revoked",{freshSession:{...active,actor:{...active.actor,capabilities:["business.read","platform.read"]}}}],
    ["fresh session actor drift",{freshSession:other}],
    ["fresh session support started",{freshSession:{...active,support:{effectiveUser:{id:"support"}}}}],
    ["scope changed during GET",{changeScope:true,scope:{scope:"destination",destinationId:ita}}],
    ["hash navigation during GET",{changeHash:true}],
    ["actor changed in memory during GET",{changeActor:true}],
    ["actor changed before wizard open",{beforeActor:true}],
    ["edited name during GET",{editField:"name",editValue:"Nome atualizado"}],
    ["edited destination during GET",{editField:"destinationId",editValue:morro}],
    ["edited company ID during GET",{editField:"businessId",editValue:"hotel-other"}],
    ["edited and reverted during GET",{aba:true}],
    ["dialog cancelled during GET",{cancelInFlight:true}],
    ["dialog cancelled and reopened during GET",{cancelInFlight:true,reopen:true}],
  ]){
    const denied=await fixture({...scoped,...opts});
    check(name+" sends zero POST",denied.post.length===0);
  }
  const retry=await fixture({...scoped,editField:"name",editValue:"Nome ajustado",retry:true});
  check("revised value retained and explicit retry succeeds",retry.firstPosts===0&&retry.fields.name==="Nome ajustado"&&
    retry.firstButtonEnabled&&retry.post.length===1&&retry.post[0].name==="Nome ajustado");
  const twice=await fixture({...scoped,double:true});
  check("parallel double-submit never creates twice",twice.post.length===1);
  const cancel=await fixture({...scoped,cancel:true});
  check("cancel remains non-mutating and skips verification",cancel.post.length===0&&cancel.calls.filter(c=>c[0]==="/destinations").length===1&&
    !cancel.calls.some(c=>c[0]==="/session"));
  return checks;
})()`,
      {
        URLSearchParams,
        location: { hash: "" },
        document: { createElement: () => ({}) },
        FormData: class {
          constructor(
            private readonly form: { fields: Record<string, string> },
          ) {}
          [Symbol.iterator]() {
            return Object.entries(this.form.fields)[Symbol.iterator]();
          }
        },
      },
    )) as Array<{ name: string; pass: boolean }>;
    expect(results).toHaveLength(30);
    expect(results.filter((result) => !result.pass)).toEqual([]);
  });
});

describe("Control Center OSM snapshot review integration", async () => {
  // Run the complete reader + draft + service contract here, after the app's
  // dependency build. The shared domain adapter suite also runs in partial builds.
  type Review = NonNullable<
    Parameters<ContentAdminApplicationService["transition"]>[2]
  >;
  type Reader = {
    forReview(
      doc: ContentDocument,
      actor: object,
      mode?: string,
    ): Review | null;
    forMap(
      bounds: object,
    ): (
      key: object,
      doc: ContentDocument,
    ) => { latitude: number; longitude: number } | null;
  };
  const directories: string[] = [];
  const { snapshotReviewMode } = (await import(
    new URL(
      "../../../../tooling/render/mysql-content-osm-identity.mjs",
      import.meta.url,
    ).href
  )) as { snapshotReviewMode: string };
  const { prepareOsmDraft } = (await import(
    new URL(
      "../../../../tooling/render/mysql-content-osm-prepare.mjs",
      import.meta.url,
    ).href
  )) as {
    prepareOsmDraft(
      input: object,
      deps: object,
    ): Promise<{ draft: ContentDocument }>;
  };
  const { openEditorialEvidence } = (await import(
    new URL("../../tooling/content-osm-evidence.mjs", import.meta.url).href
  )) as {
    openEditorialEvidence(
      path: string,
      bindings: object[],
      scope: object,
    ): Promise<Reader | null>;
  };
  afterEach(async () => {
    await Promise.all(
      directories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  // Exact SHOW CREATE readback from ITA30, never executed.
  const table =
    "CREATE TABLE `content_documents` (\n  `id` varchar(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `destination_id` varchar(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `kind` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `locale` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `source_reference` varchar(240) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,\n  `status` enum('draft','preview','published','scheduled','archived') COLLATE utf8mb4_unicode_ci NOT NULL,\n  `version` int unsigned NOT NULL,\n  `fields_json` json NOT NULL,\n  `created_at` datetime(3) NOT NULL,\n  `updated_at` datetime(3) NOT NULL,\n  `scheduled_for` datetime(3) DEFAULT NULL,\n  `published_at` datetime(3) DEFAULT NULL,\n  `archived_at` datetime(3) DEFAULT NULL,\n  `osm_place_ref` varbinary(960) GENERATED ALWAYS AS ((case when ((cast(`kind` as char charset binary) = _binary'place') and (left(cast(`source_reference` as char charset binary),4) = _binary'osm:')) then cast(`source_reference` as char charset binary) else NULL end)) VIRTUAL,\n  `osm_place_dest` varbinary(640) GENERATED ALWAYS AS (if((`osm_place_ref` is null),NULL,cast(`destination_id` as char charset binary))) VIRTUAL,\n  `osm_place_lang` varbinary(160) GENERATED ALWAYS AS (if((`osm_place_ref` is null),NULL,cast(lower(replace(trim(`locale`),_utf8mb4'_',_utf8mb4'-')) as char charset binary))) VIRTUAL,\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `uq_osm_place_identity` (`osm_place_ref`,`osm_place_dest`,`osm_place_lang`),\n  KEY `idx_content_destination_status` (`destination_id`,`status`,`updated_at`),\n  KEY `idx_content_kind_locale` (`kind`,`locale`,`updated_at`),\n  KEY `idx_content_source_reference` (`source_reference`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";
  const sample = {
    url: "https://api.openstreetmap.org/api/0.6/node/900000000000001/7.json",
    status: 200,
    receivedAt: "2024-01-02T00:00:00.000Z",
    rawSha256:
      "8a073989173a3a56628e5ecdc341d5db2f77c30f9e0cc55e1ab6217ba134855d",
    rawBytes: 184,
    node: {
      type: "node",
      id: 900000000000001,
      version: 7,
      timestamp: "2024-01-01T00:00:00Z",
      lat: 0.001,
      lon: 0.002,
      tags: {
        name: "SYNTHETIC TEST ONLY",
        amenity: "restaurant",
      },
    },
    license: "ODbL-1.0",
    credit: "© OpenStreetMap contributors",
    attribution: "https://www.openstreetmap.org/copyright",
  };
  const input = Object.freeze({
    documentId: "fixture-document",
    destinationId: "fixture-only",
    locale: "pt-BR",
    sourceReference: "osm:node:900000000000001",
    osmVersion: 7,
  });

  async function fixture(change = {}) {
    const directory = await realpath(
      await mkdtemp(join(tmpdir(), "osm-test-")),
    );
    directories.push(directory);
    const bytes = JSON.stringify({ ...sample, ...change }, null, 2) + "\n";
    await writeFile(join(directory, sample.node.id + ".json"), bytes, {
      mode: 0o600,
    });
    const plan = {
      directory,
      binding: {
        ...input,
        title: sample.node.tags.name,
        fileSha256: createHash("sha256").update(bytes).digest("hex"),
        rawSha256: sample.rawSha256,
      },
      scope: {
        source: "destination-owner",
        destination: {
          id: input.destinationId,
          modules: { map: true },
          center: { latitude: 0, longitude: 0 },
          radiusMeters: 1000,
        },
      },
      target: { database: "fixture", serverUuid: "test-server" },
    };
    const rows: unknown[] = [];
    const connection = {
      threadId: 41,
      definition: table,
      version: "8.4.13",
      async query(sql: string) {
        if (sql.startsWith("SELECT DATABASE()"))
          return [
            [
              {
                db: "fixture",
                uuid: "test-server",
                cid: 41,
                version: this.version,
                pageSize: 16384,
                engine: "InnoDB",
                rowFormat: "Dynamic",
              },
            ],
          ];
        if (sql === "SHOW CREATE TABLE content_documents")
          return [
            [{ Table: "content_documents", "Create Table": this.definition }],
          ];
        assert.match(sql, /^SELECT id,/u);
        return [structuredClone(rows)];
      },
    };
    const deps = { connection, resolvePlan: async () => plan };
    return { deps, plan, rows, run: () => prepareOsmDraft(input, deps) };
  }

  const provenance = "source-reported-snapshot-review-only";
  const hash = (bytes: string | Buffer) =>
    createHash("sha256").update(bytes).digest("hex");

  async function snapshotFixture() {
    const f = await fixture();
    const { directory, binding } = f.plan;
    const query = `[out:json];node(${sample.node.id});out meta;`;
    const raw = Buffer.from(
      JSON.stringify({
        version: 0.6,
        generator: "Overpass API 0.7.62.4",
        osm3s: {
          timestamp_osm_base: "2026-01-02T00:00:00Z",
          copyright:
            "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.",
        },
        elements: [{ ...sample.node, timestamp: "2026-01-02T00:00:00Z" }],
      }),
    );
    binding.rawSha256 = hash(raw);
    const rawPath = join(directory, `overpass-${binding.rawSha256}.json`);
    const envelope = JSON.stringify({
      schema: "osm-overpass-snapshot-v2",
      url: "https://ovp.dresel.systems/api-sa/interpreter",
      method: "POST",
      status: 200,
      receivedAt: "2026-01-02T00:00:01.000Z",
      query,
      querySha256: hash(query),
      rawSha256: binding.rawSha256,
      rawBytes: raw.length,
      license: sample.license,
      credit: sample.credit,
      attribution: sample.attribution,
    });
    binding.fileSha256 = hash(envelope);
    await writeFile(rawPath, raw, { mode: 0o600 });
    await writeFile(join(directory, sample.node.id + ".json"), envelope);
    return { ...f, rawPath };
  }

  const reviewer = {
    reviewerSubject: "fixture-owner",
    reviewerRole: "PLATFORM_OWNER",
    delegated: false,
    capability: "content.manage",
    stepUp: "confirmed",
  };

  function repositoryFor(doc: ContentDocument) {
    const writes: ContentDocument[] = [];
    const service = new ContentAdminApplicationService({
      get: async (id) => (id === doc.id ? doc : null),
      create: async (next) => writes.push(next) === 1,
      replace: async (current, next) => {
        assert.equal(current, doc);
        writes.push(next);
        return true;
      },
    } as MySqlContentRepository);
    return { service, writes };
  }

  async function snapshotReviewFixture() {
    const fixture = await snapshotFixture();
    const { draft } = await fixture.run();
    const { directory, scope } = fixture.plan;
    const binding = {
      ...input,
      revision: draft.version,
      expectedStatus: draft.status,
      expectedUpdatedAt: draft.updatedAt,
      fileSha256: fixture.plan.binding.fileSha256,
      rawSha256: fixture.plan.binding.rawSha256,
    };
    const proof = Buffer.from("SYNTHETIC independent evidence fixture only");
    const proofSha = hash(proof);
    await writeFile(
      join(directory, "verification-evidence-" + proofSha),
      proof,
      {
        mode: 0o600,
      },
    );
    const at = new Date().toISOString();
    const verification = {
      ...binding,
      schema: snapshotReviewMode,
      title: draft.fields.title,
      category: "restaurants",
      latitude: draft.fields.osmLatitude,
      longitude: draft.fields.osmLongitude,
      sourceReportedSnapshotAt: "2026-01-02T00:00:00Z",
      sourceReportedEditAt: "2026-01-02T00:00:00Z",
      sourceReceivedAt: "2026-01-02T00:00:01.000Z",
      verifierSubject: reviewer.reviewerSubject,
      verifiedAt: at,
      validUntil: new Date(Date.parse(at) + 600_000).toISOString(),
      independentReference: "SYNTHETIC independent review reference only",
      independentEvidenceSha256: proofSha,
      facts: {
        identity: true,
        location: true,
        category: true,
        current: true,
      },
    };
    async function install(delta = {}, bindingOverrides = {}) {
      const bytes = JSON.stringify({ ...verification, ...delta });
      const verificationSha256 = hash(bytes);
      const path = join(
        directory,
        "verification-" + verificationSha256 + ".json",
      );
      await writeFile(path, bytes, { mode: 0o600 });
      const bound = { ...binding, ...bindingOverrides, verificationSha256 };
      return {
        binding: bound,
        path,
        read: () => openEditorialEvidence(directory, [bound], scope),
      };
    }
    return {
      draft,
      directory,
      scope,
      binding,
      verification,
      install,
      proofSha,
    };
  }

  it("human-verified snapshot publishes only with explicit mode and exact bound receipt", async () => {
    const f = await snapshotReviewFixture();
    const { draft, directory, scope } = f;
    const installed = await f.install();
    const reader = await installed.read();
    assert.ok(reader);
    assert.equal(reader.forReview(draft, reviewer), null);
    assert.equal(
      reader.forReview(
        draft,
        { ...reviewer, reviewerSubject: "other" },
        snapshotReviewMode,
      ),
      null,
    );
    assert.equal(
      reader.forReview(
        draft,
        { ...reviewer, delegated: true },
        snapshotReviewMode,
      ),
      null,
    );
    assert.equal(
      reader.forReview(
        { ...draft, fields: { ...draft.fields, title: "Changed" } },
        reviewer,
        snapshotReviewMode,
      ),
      null,
    );
    const review = reader.forReview(draft, reviewer, snapshotReviewMode);
    assert.ok(review);
    const command = {
      status: "published",
      expectedRevision: draft.version,
      expectedStatus: draft.status,
      expectedUpdatedAt: draft.updatedAt,
    };
    const { service, writes } = repositoryFor(draft);
    await assert.rejects(
      service.transition(draft.id, command, review),
      /CONTENT_TRANSITION_INVALID/,
    );
    await assert.rejects(
      service.transition(
        draft.id,
        { ...command, reviewMode: snapshotReviewMode },
        { ...review, stepUp: "not-required" },
      ),
      /CONTENT_TRANSITION_INVALID/,
    );
    assert.deepEqual(writes, []);
    const published = await service.transition(
      draft.id,
      { ...command, reviewMode: snapshotReviewMode },
      review,
    );
    assert.equal(writes.length, 1);
    assert.equal(published.fields.osmGeoSourceProvenance, provenance);
    assert.equal(published.fields.osmGeoSourceFileSha256, f.binding.fileSha256);
    assert.equal(published.fields.osmGeoSourceRawSha256, f.binding.rawSha256);
    assert.equal(typeof published.fields.osmGeoReceipt, "string");
    const receipt = JSON.parse(
      String(published.fields.osmGeoReceipt),
    ) as Record<string, unknown>;
    assert.equal(receipt.sourceProvenance, provenance);
    assert.equal(
      receipt.verificationSha256,
      installed.binding.verificationSha256,
    );
    assert.equal(receipt.verificationEvidenceSha256, f.proofSha);
    const key = {
      documentId: draft.id,
      destinationId: draft.destinationId,
      locale: "pt-br",
      sourceReference: draft.sourceReference,
      revision: draft.version,
      publishedAt: published.publishedAt,
    };
    const box = { west: -0.01, east: 0.01, south: -0.01, north: 0.01 };
    assert.equal(reader.forMap(box)(key, published), null);
    const map = await openEditorialEvidence(
      directory,
      [{ ...installed.binding, publishedAt: published.publishedAt }],
      scope,
    );
    assert.ok(map);
    const point = map.forMap(box)(key, published);
    assert.ok(point);
    assert.equal(point.latitude, draft.fields.osmLatitude);
    assert.equal(point.longitude, draft.fields.osmLongitude);
    for (const privateField of [
      "verifierSubject",
      "verifiedTitle",
      "verificationSha256",
      "verificationEvidenceSha256",
      "sourceReportedEditAt",
      "sourceReportedSnapshotAt",
    ])
      assert.equal(Object.hasOwn(point, privateField), false);
    assert.equal(
      map.forMap(box)({ ...key, destinationId: "foreign" }, published),
      null,
    );
    assert.equal(
      map.forMap(box)(key, {
        ...published,
        fields: {
          ...published.fields,
          osmGeoReceipt: JSON.stringify({
            ...receipt,
            verificationSha256: "0".repeat(64),
          }),
        },
      }),
      null,
    );
  });

  it("snapshot review denies invalid independent proof, tuple, visibility and quarantine bypass", async () => {
    const f = await snapshotReviewFixture();
    const { draft, verification } = f;
    const invalid = [
      { destinationId: "foreign" },
      { documentId: "other" },
      { locale: "en-US" },
      { sourceReference: "osm:node:1" },
      { revision: 2 },
      { osmVersion: 8 },
      { title: "Other title" },
      { category: "hotels" },
      { latitude: 0 },
      { sourceReportedEditAt: "2026-01-01T00:00:00Z" },
      { rawSha256: "0".repeat(64) },
      { facts: { ...verification.facts, location: false } },
      { independentEvidenceSha256: f.binding.rawSha256 },
      { independentEvidenceSha256: "0".repeat(64) },
      { independentReference: "" },
      {
        validUntil: new Date(
          Date.parse(verification.verifiedAt) + 90_000_000,
        ).toISOString(),
      },
    ];
    for (const delta of invalid) {
      const installed = await f.install(delta);
      assert.equal(await installed.read(), null);
    }
    const quarantined = await openEditorialEvidence(
      f.directory,
      [f.binding],
      f.scope,
    );
    assert.ok(quarantined);
    assert.equal(
      quarantined.forReview(draft, reviewer, snapshotReviewMode),
      null,
    );
    const installed = await f.install();
    const reader = await installed.read();
    assert.ok(reader);
    const fields = { ...draft.fields };
    delete fields.osmGeoSourceProvenance;
    assert.equal(
      reader.forReview({ ...draft, fields }, reviewer, snapshotReviewMode),
      null,
    );
    const proofPath = join(f.directory, "verification-evidence-" + f.proofSha);
    await chmod(installed.path, 0o644);
    assert.equal(await installed.read(), null);
    await chmod(installed.path, 0o600);
    await writeFile(proofPath, "Changed proof");
    assert.equal(await installed.read(), null);
    await writeFile(proofPath, "SYNTHETIC independent evidence fixture only");
    await writeFile(installed.path, "{}");
    assert.equal(await installed.read(), null);
    await unlink(installed.path);
    await symlink(proofPath, installed.path);
    assert.equal(await installed.read(), null);
  });

  it("snapshot capture digests are immutable across review, publication and map", async () => {
    const f = await snapshotReviewFixture();
    const { draft, directory, scope } = f;
    const installed = await f.install();
    const reader = await installed.read();
    assert.ok(reader);
    const review = reader.forReview(draft, reviewer, snapshotReviewMode);
    assert.ok(review);
    const command = {
      status: "published",
      expectedRevision: draft.version,
      expectedStatus: draft.status,
      expectedUpdatedAt: draft.updatedAt,
      reviewMode: snapshotReviewMode,
    };
    const first = repositoryFor(draft);
    const published = await first.service.transition(draft.id, command, review);

    // Different valid capture bytes, same OSM ID/version/title/category/point.
    const originalRaw = await readFile(
      join(directory, "overpass-" + f.binding.rawSha256 + ".json"),
    );
    const changed = JSON.parse(originalRaw.toString("utf8")) as Record<
      string,
      unknown
    >;
    changed.generator = "Overpass API 0.7.62.5";
    const raw = Buffer.from(JSON.stringify(changed));
    const rawSha256 = hash(raw);
    assert.notEqual(rawSha256, f.binding.rawSha256);
    const envelopePath = join(directory, sample.node.id + ".json");
    const envelope = JSON.parse(await readFile(envelopePath, "utf8")) as Record<
      string,
      unknown
    >;
    envelope.rawBytes = raw.length;
    envelope.rawSha256 = rawSha256;
    const envelopeBytes = JSON.stringify(envelope);
    const fileSha256 = hash(envelopeBytes);
    assert.notEqual(fileSha256, f.binding.fileSha256);
    await writeFile(join(directory, "overpass-" + rawSha256 + ".json"), raw, {
      mode: 0o600,
    });
    await writeFile(envelopePath, envelopeBytes);
    const swapped = { fileSha256, rawSha256 };
    const replacement = await f.install(swapped, swapped);
    const later = await replacement.read();
    assert.ok(later);
    assert.equal(later.forReview(draft, reviewer, snapshotReviewMode), null);
    const legacy = { ...draft.fields };
    delete legacy.osmGeoSourceFileSha256;
    delete legacy.osmGeoSourceRawSha256;
    assert.equal(
      later.forReview(
        { ...draft, fields: legacy },
        reviewer,
        snapshotReviewMode,
      ),
      null,
    );

    // A valid server review for different stored origin cannot replace this
    // draft at the service layer, even with identical point and CAS tuple.
    const rebound = {
      ...draft,
      fields: {
        ...draft.fields,
        osmGeoSourceFileSha256: fileSha256,
        osmGeoSourceRawSha256: rawSha256,
      },
    };
    const wrongReview = later.forReview(rebound, reviewer, snapshotReviewMode);
    assert.ok(wrongReview);
    const second = repositoryFor(draft);
    await assert.rejects(
      second.service.transition(draft.id, command, wrongReview),
      /CONTENT_TRANSITION_INVALID/,
    );
    const legacyRepo = repositoryFor({ ...draft, fields: legacy });
    await assert.rejects(
      legacyRepo.service.transition(draft.id, command, wrongReview),
      /CONTENT_TRANSITION_INVALID/,
    );
    await assert.rejects(
      second.service.revise(
        draft.id,
        {
          osmGeoSourceFileSha256: fileSha256,
          osmGeoSourceRawSha256: rawSha256,
        },
        {
          ...command,
          id: draft.id,
          destinationId: draft.destinationId,
          locale: draft.locale,
        },
      ),
      /CONTENT_INVALID_FIELDS/,
    );
    assert.deepEqual(second.writes, []);
    assert.deepEqual(legacyRepo.writes, []);

    const map = await openEditorialEvidence(
      directory,
      [{ ...replacement.binding, publishedAt: published.publishedAt }],
      scope,
    );
    const key = {
      documentId: draft.id,
      destinationId: draft.destinationId,
      locale: "pt-br",
      sourceReference: draft.sourceReference,
      revision: draft.version,
      publishedAt: published.publishedAt,
    };
    assert.ok(map);
    assert.equal(
      map.forMap({ west: -0.01, east: 0.01, south: -0.01, north: 0.01 })(
        key,
        published,
      ),
      null,
    );
  });

  describe("V2 OSM publication durable boundary", () => {
    it.each<[string, number, number, number]>([
      ["installed", 200, 1, 0],
      ["volatile", 503, 0, 0],
      ["attempt-failed", 503, 0, 0],
      ["revoked", 503, 0, 0],
      ["owner-drift", 503, 0, 0],
      ["pending", 503, 1, 0],
      ["provision", 200, 1, 1],
      ["provision-denied", 503, 0, 0],
    ])("%s", async (which, code, writes, copies) => {
      const actor = {
        subject: "platform-owner",
        email: "owner@morro.invalid",
        role: "PLATFORM_OWNER",
        businessIds: [],
        issuedAt: 1,
        expiresAt: 9_999_999_999,
        sessionId: "session-owner",
      };
      const {
        draft: doc,
        directory,
        scope,
        install,
      } = await snapshotReviewFixture();
      const { binding } = await install();
      const source = { directory, bindings: [binding], scope };
      const transition = vi.fn<ContentAdminApplicationService["transition"]>(
        async (): Promise<ContentDocument> => ({
          ...doc,
          status: "published",
          publishedAt: "2026-01-01T00:00:01.000Z",
        }),
      );
      const provision = vi.fn(async () => true);
      const forReview = vi.fn(
        (_doc: unknown, reviewer: Record<string, unknown>) => ({
          ...reviewer,
          evidence: { verificationSha256: binding.verificationSha256 },
        }),
      );
      // The repository and already-validated local pair are synthetic;
      // run the actual runtime/adapter/HTTP authorization and audit boundary.
      vi.doMock("@touristic/content-server", () => ({
        createContentPool: () => ({ end: async () => {} }),
        applyContentM156Schema: async () => {},
        MySqlContentRepository: class {},
        ContentAdminApplicationService: class {
          read = async () => structuredClone(doc);
          transition = transition;
        },
      }));
      vi.doMock("../../tooling/content-osm-evidence.mjs", () => ({
        openEditorialEvidence: async () => ({ forReview }),
      }));
      type Runtime = { start(): Promise<boolean>; stop(): Promise<void> };
      type ContentAdapter = {
        readonly state: "available";
        handle(input: object): Promise<unknown>;
      };
      type AdminApi = {
        handle(
          request: AsyncIterable<Buffer> & {
            url: string;
            method: string;
            headers: Record<string, string>;
            morroCorrelationId: string;
          },
          response: {
            statusCode: number;
            setHeader(name: string, value: unknown): void;
            end(value?: unknown): void;
          },
          requestUrl: URL,
        ): Promise<void>;
      };
      let runtime: Runtime | undefined;
      try {
        const tooling = (name: string): Promise<unknown> =>
          import(new URL(`../../tooling/${name}`, import.meta.url).href);
        const { createContentAdminRuntime } = (await tooling(
          "content-admin-runtime.mjs",
        )) as { createContentAdminRuntime(options: object): Runtime };
        const { createAdminApi } = (await tooling("admin-api.mjs")) as {
          createAdminApi(options: {
            authApi: object;
            platformOperations: object;
            getEnvironmentValue(key: string): string;
            domainAdapters: { content: ContentAdapter };
            auditStore: object;
          }): AdminApi;
        };
        const { createContentAdminAdapter } = (await tooling(
          "admin-domain-adapters.mjs",
        )) as { createContentAdminAdapter(runtime: Runtime): ContentAdapter };
        const entries: Array<{ action: string; result: string }> = [];
        let drift = false;
        runtime = createContentAdminRuntime({
          getEnvironmentValue: (key: string) =>
            key === "CONTENT_DATABASE_URL" ? "synthetic" : "",
          resolveEditorialSource: async () =>
            drift
              ? {
                  ...source,
                  scope: {
                    ...source.scope,
                    destination: { ...source.scope.destination, id: "foreign" },
                  },
                }
              : structuredClone(source),
          ...(which.startsWith("provision")
            ? { provisionOsmVerification: provision }
            : {}),
        });
        expect(await runtime.start()).toBe(true);
        const unexpected = () =>
          assert.fail("UNEXPECTED_FIXTURE_AUTH_OPERATION");
        const api = createAdminApi({
          authApi: {
            resolveSession: async () => actor,
            authorizeMutation: () => ({ allowed: true }),
            reauthenticate: (id: string, password: string) =>
              id === actor.subject && password === "fixture-secret",
            listConfiguredUsers: unexpected,
            findConfiguredUser: unexpected,
            listAdminUsers: unexpected,
            findAdminUser: unexpected,
            updateUserStatus: unexpected,
            updateUserRole: unexpected,
            consumeAdminMutationAttempt: async () => true,
            claimAdminMutationReplay: async () => "claimed",
            listUserSessions: unexpected,
            revokeUserSession: unexpected,
          },
          platformOperations: {
            destinationId: "morro-de-sao-paulo",
            healthSnapshot: () => ({ readiness: "ready", checks: [] }),
            emit: () => {},
          },
          getEnvironmentValue: (key: string) =>
            key === "CONTROL_CENTER_STEP_UP_SECRET" ? "x".repeat(64) : "",
          domainAdapters: { content: createContentAdminAdapter(runtime) },
          auditStore: {
            durability: () =>
              which === "volatile"
                ? "runtime-projection-only"
                : "mysql-append-only",
            async append(entry: { action: string; result: string }) {
              if (
                entry.action === "control-center.content.osm-snapshot-publish"
              ) {
                if (entry.result === "attempt") {
                  if (which === "attempt-failed") throw Error("fixture audit");
                  if (which === "revoked") actor.expiresAt = 1;
                  if (which === "owner-drift") drift = true;
                }
                if (entry.result === "success" && which === "pending")
                  throw Error("fixture completion");
              }
              if (
                entry.action ===
                  "control-center.content.osm-snapshot-provision" &&
                which === "provision-denied"
              )
                throw Error("fixture audit");
              entries.push(entry);
            },
          },
        });
        let sequence = 0;
        async function call(path: string, body: object, cookie = "") {
          const response = {
            statusCode: 0,
            headers: new Map<string, string>(),
            body: "",
            setHeader(name: string, value: unknown) {
              this.headers.set(name.toLowerCase(), String(value));
            },
            end(value: unknown = "") {
              this.body = String(value);
            },
          };
          await api.handle(
            {
              url: path,
              method: "POST",
              headers: {
                cookie,
                "idempotency-key": `test:mutation:${++sequence}`,
              },
              morroCorrelationId: "corr_test",
              async *[Symbol.asyncIterator]() {
                yield Buffer.from(JSON.stringify(body), "utf8");
              },
            },
            response,
            new URL("http://localhost" + path),
          );
          return response;
        }
        const step = await call("/api/admin/v1/step-up", {
          password: "fixture-secret",
        });
        expect(step.statusCode).toBe(201);
        const cookie = step.headers.get("set-cookie")?.split(";")[0];
        assert.ok(cookie);
        const response = await call(
          "/api/admin/v1/content/" + doc.id + "/transition",
          {
            status: "published",
            expectedRevision: doc.version,
            expectedStatus: doc.status,
            expectedUpdatedAt: doc.updatedAt,
            reviewMode: "human-verified-osm-snapshot-v1",
            reason: "Synthetic editorial review",
          },
          cookie,
        );
        expect(response.statusCode).toBe(code);
        expect(transition).toHaveBeenCalledTimes(writes);
        expect(provision).toHaveBeenCalledTimes(copies);
        const scoped = entries.filter((entry) =>
          entry.action.startsWith("control-center.content.osm-snapshot-"),
        );
        for (const event of scoped)
          expect(event).toMatchObject({
            destinationId: doc.destinationId,
            entityId: doc.id,
            previousState: {
              revision: doc.version,
              fileSha256: binding.fileSha256,
              rawSha256: binding.rawSha256,
              verificationSha256: binding.verificationSha256,
            },
          });
        if (code === 200) {
          expect(scoped.map((e) => e.result)).toEqual(
            copies ? ["attempt", "attempt", "success"] : ["attempt", "success"],
          );
          expect(transition.mock.calls[0]?.[2]).toMatchObject({
            reviewerSubject: actor.subject,
            evidence: { verificationSha256: binding.verificationSha256 },
          });
        } else {
          expect(scoped.some((e) => e.result === "success")).toBe(false);
        }
        if (which === "volatile") expect(scoped).toHaveLength(0);
        if (which === "pending")
          expect(parseFixtureRequest(response.body).error).toBe(
            "CONTENT_PUBLICATION_AUDIT_PENDING",
          );
      } finally {
        await runtime?.stop();
        vi.doUnmock("@touristic/content-server");
        vi.doUnmock("../../tooling/content-osm-evidence.mjs");
      }
    });
  });
});

describe("B4 contextual geographic link", () => {
  const run = (expr: string, params: Record<string, unknown>) =>
    runInNewContext(
      source.replace(/^export /gm, "") + "\n" + expr,
      params,
    ) as unknown;
  it("accepts only the same active personal owner outside support", () => {
    const actor = {
      id: "owner",
      status: "active",
      canonicalRole: "PLATFORM_OWNER",
      capabilities: [
        "content.manage",
        "business.read",
        "business.update",
        "system.manage",
        "platform.read",
      ],
    };
    const can = (session: unknown, operator = "owner") =>
      run("osmOwner(session,operator)", { session, operator });
    expect(can({ actor, support: null })).toBe(true);
    expect(can({ actor, support: {} })).toBe(false);
    expect(can({ actor, support: null }, "other")).toBe(false);
    for (const change of [
      { status: "inactive" },
      { canonicalRole: "PLATFORM_ADMIN" },
      { capabilities: ["business.read"] },
    ])
      expect(can({ actor: { ...actor, ...change }, support: null })).toBe(
        false,
      );
  });
  const publishedDoc = (destinationId: string, locale: string) => ({
    kind: "place",
    status: "published",
    id: "doc-1",
    destinationId,
    sourceReference: "osm:node:123",
    locale,
    version: 11,
    publishedAt: "2025-01-01T00:00:00Z",
    fields: { title: "Sintético", osmVersion: 7 },
  });
  const pinned = (locale: string) => ({
    documentId: "doc-1",
    sourceReference: "osm:node:123",
    locale,
  });
  it.each(["pt-BR", "en-US"])(
    "B4 normalizes %s for the command, never the raw publication",
    (locale) => {
      const doc = publishedDoc("itacare", locale);
      const check = (candidate: string, pin = locale.toLowerCase()) =>
        run('osmDocument(doc,"itacare","doc-1",binding)', {
          doc: { ...doc, locale: candidate },
          binding: pinned(pin),
        });
      expect(check(locale)).toMatchObject({
        locale: locale.toLowerCase(),
        rawLocale: locale,
      });
      expect(check(locale, "es-es")).toBeNull();
      for (const invalid of [
        "pt_BR",
        "EN-us",
        "pt--BR",
        "iw-IL",
        "en-us-x",
        "pt-4b",
        "",
      ])
        expect(check(invalid, invalid.toLowerCase())).toBeNull();
      expect(doc.locale).toBe(locale);
    },
  );
  it("pins an exact published node and never proposes a draft, foreign source, or tombstone swap", () => {
    for (const id of ["morro-de-sao-paulo", "itacare", "ilheus"]) {
      const check = (changes = {}, binding: unknown = null) =>
        run('osmDocument(doc,id,"doc-1",binding)', {
          doc: { ...publishedDoc(id, "pt-br"), ...changes },
          id,
          binding,
        });
      expect(check()).toMatchObject({
        documentId: "doc-1",
        osmVersion: 7,
        editorialRevision: 11,
      });
      for (const change of [
        { destinationId: "other" },
        { status: "review" },
        { kind: "page" },
        { id: "doc-2" },
        { sourceReference: "osm:way:123" },
        { archivedAt: "2026-01-01" },
        { publishedAt: "2999-01-01" },
        { fields: { title: "Sintético", osmVersion: "7" } },
      ])
        expect(check(change)).toBeNull();
      expect(check({}, { ...pinned("en-us"), active: false })).toBeNull();
    }
  });
});
