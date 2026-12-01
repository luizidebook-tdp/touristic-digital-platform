import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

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
