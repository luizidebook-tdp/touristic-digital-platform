import { describe, expect, it, vi } from "vitest";
import { publicPlaceCatalogText } from "../src/map/public-place-catalog-presentation.js";
// Executes the production catalog reader against the persisted-snapshot boundary.
import { createCatalogRuntime } from "./catalog-platform-runtime.mjs";

const place = {
  id: "place-a",
  businessId: "business-a",
  destinationId: "morro-de-sao-paulo",
};
const product = {
  id: "product-a",
  placeId: place.id,
  businessId: place.businessId,
  destinationId: place.destinationId,
  name: "Published product",
  description: "Public copy",
  status: "active",
};

describe("published catalog presentation", () => {
  for (const destinationId of [place.destinationId, "third-0007"]) {
    it(`scopes action context by identity for ${destinationId}`, async () => {
      const current = { ...place, destinationId };
      const local = { ...product, destinationId };
      const offer = { ...local, id: "offer-a", productId: local.id };
      const foreign = { ...local, id: "p2", destinationId: "other-0008" };
      const snapshot = {
        products: [
          local,
          foreign,
          { ...local, id: "legacy", destinationId: null },
          { ...local, id: "other", businessId: "other" },
          { ...local, id: "branch", placeId: "other" },
        ],
        offers: [
          offer,
          { ...offer, id: "global", destinationId: null },
          { ...offer, id: "x", destinationId: foreign.destinationId },
          { ...offer, id: "other", businessId: "other" },
          { ...offer, id: "branch", placeId: "other" },
          { ...offer, id: "missing", destinationId: undefined },
          { ...offer, id: "wrong", productId: foreign.id },
          { ...offer, id: "legacy", productId: "legacy", destinationId: null },
        ],
      };
      const runtime = createCatalogRuntime({
        async execute(sql, values) {
          expect(sql).toContain("place_record.destination_id = ?");
          expect(values).toEqual([
            place.id,
            place.businessId,
            destinationId,
            2,
          ]);
          return [[{ catalog_json: JSON.stringify(snapshot) }]];
        },
      });
      const result = await runtime.listActionContext(current, 2);
      expect(result.products).toEqual([local]);
      expect(result.offers.map(({ id }) => id)).toEqual(["offer-a", "global"]);
      const absent = await runtime.listActionContext({
        ...current,
        destinationId: null,
      });
      expect(absent.offers).toEqual([]);
    });
  }

  it("projects only active products belonging to the selected published place", async () => {
    const execute = vi.fn(async () => [
      [
        {
          catalog_json: {
            products: [
              product,
              { ...product, id: "draft", status: "draft" },
              { ...product, id: "other-business", businessId: "business-b" },
              { ...product, id: "other-place", placeId: "place-b" },
              { ...product, id: "other-destination", destinationId: "itacare" },
            ],
            offers: [],
            menus: [],
          },
        },
      ],
    ]);
    const result = await createCatalogRuntime({ execute }).getPublicCommerce(
      place,
      16,
    );
    expect(result.products).toEqual([
      {
        id: "product-a",
        name: "Published product",
        description: "Public copy",
      },
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, values] = execute.mock.calls[0];
    expect(sql).toContain("catalog_public_snapshots");
    expect(sql).toContain("snapshot.place_revision = ?");
    expect(values).toEqual([
      place.id,
      place.businessId,
      place.destinationId,
      16,
    ]);
    expect(publicPlaceCatalogText("products", result, "pt")).toContain(
      "Published product — Public copy",
    );
  });

  it("projects published experience dates separately from sales dates", async () => {
    const offer = {
      id: "offer-a",
      productId: product.id,
      businessId: place.businessId,
      placeId: place.id,
      destinationId: place.destinationId,
      status: "active",
      price: { minorUnits: 5000, currency: "BRL" },
      salesStartsAt: null,
      salesEndsAt: "2099-01-01T00:00:00.000Z",
      experienceStartsAt: "2099-01-02T19:30:00.000Z",
      experienceEndsAt: "2099-01-03T03:00:00.000Z",
    };
    const execute = vi.fn(async () => [
      [
        {
          catalog_json: {
            products: [product],
            offers: [
              offer,
              {
                ...offer,
                id: "old-snapshot",
                experienceStartsAt: undefined,
                experienceEndsAt: undefined,
              },
              {
                ...offer,
                id: "bad-dates",
                experienceStartsAt: "not-a-date",
                experienceEndsAt: null,
              },
              {
                ...offer,
                id: "expired",
                salesEndsAt: "2000-01-01T00:00:00.000Z",
              },
              { ...offer, id: "draft", status: "draft" },
            ],
            menus: [],
          },
        },
      ],
    ]);
    const result = await createCatalogRuntime({ execute }).getPublicCommerce(
      place,
      16,
    );
    expect(result.offers.map(({ id }) => id)).toEqual([
      "offer-a",
      "old-snapshot",
      "bad-dates",
    ]);
    expect(result.offers[0]).toMatchObject({
      id: "offer-a",
      productId: "product-a",
      salesEndsAt: offer.salesEndsAt,
      experienceStartsAt: offer.experienceStartsAt,
      experienceEndsAt: offer.experienceEndsAt,
    });
    for (const item of result.offers.slice(1)) {
      expect(item.experienceStartsAt).toBeNull();
      expect(item.experienceEndsAt).toBeNull();
      expect(item.salesEndsAt).toBe(offer.salesEndsAt);
    }
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][1]).toEqual([
      place.id,
      place.businessId,
      place.destinationId,
      16,
    ]);
  });

  it("rejects published offers outside the selected place and active product scope", async () => {
    const offer = {
      id: "offer-a",
      productId: product.id,
      businessId: place.businessId,
      placeId: place.id,
      destinationId: place.destinationId,
      status: "active",
      price: { minorUnits: 5000, currency: "BRL" },
      salesStartsAt: null,
      salesEndsAt: null,
    };
    const execute = vi.fn(async () => [
      [
        {
          catalog_json: {
            products: [
              product,
              { ...product, id: "foreign-product", businessId: "business-b" },
              { ...product, id: "draft-product", status: "draft" },
            ],
            offers: [
              offer,
              { ...offer, id: "global", destinationId: null },
              { ...offer, id: "foreign-business", businessId: "business-b" },
              { ...offer, id: "foreign-place", placeId: "place-b" },
              { ...offer, id: "foreign-destination", destinationId: "itacare" },
              {
                ...offer,
                id: "foreign-product-offer",
                productId: "foreign-product",
              },
              {
                ...offer,
                id: "draft-product-offer",
                productId: "draft-product",
              },
              { ...offer, id: "missing-product-offer", productId: "missing" },
            ],
            menus: [],
          },
        },
      ],
    ]);
    const result = await createCatalogRuntime({ execute }).getPublicCommerce(
      place,
      16,
    );
    expect(result.offers.map(({ id }) => id)).toEqual(["offer-a", "global"]);
    expect(result.offers.every((item) => item.name === product.name)).toBe(
      true,
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("does not read editable catalog when a published snapshot is absent", async () => {
    const execute = vi.fn(async () => [[]]);
    const result = await createCatalogRuntime({ execute }).getPublicCommerce(
      place,
      16,
    );
    expect(result.products).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(publicPlaceCatalogText("products", result, "pt")).toContain(
      "Não há itens publicados",
    );
  });

  it.each(["pt", "en", "es", "he"])(
    "handles an empty projection and menu in %s",
    (locale) => {
      expect(publicPlaceCatalogText("products", null, locale)).toBeTruthy();
      expect(publicPlaceCatalogText("menu", undefined, locale)).toBeTruthy();
      const menu = {
        id: "menu",
        name: "Menu",
        description: "Published",
        fallbackMediaId: null,
        fallbackDocumentUrl: null,
        categories: [
          {
            id: "cat",
            name: "Drinks",
            items: [
              {
                id: "item",
                name: "Unavailable",
                description: "",
                price: { minorUnits: 100, currency: "BRL" },
                mediaId: null,
                available: false,
                tags: [],
                allergens: [],
              },
            ],
          },
        ],
      };
      expect(
        publicPlaceCatalogText("menu", { offers: [], menu }, locale),
      ).not.toContain("Unavailable");
    },
  );
});

it("does not present a fallback-only menu as usable item content", () => {
  const menu = {
    id: "menu",
    name: "Document menu",
    description: "",
    fallbackMediaId: "media-a",
    fallbackDocumentUrl: "https://example.test/menu.pdf",
    categories: [],
  };
  expect(publicPlaceCatalogText("menu", { offers: [], menu }, "pt")).toContain(
    "Não há itens publicados disponíveis nesta seção.",
  );
});

it("selects published editorial menu fields only and checks the complete item chain", async () => {
  const scope = {
    ...place,
    categoryId: "restaurants",
    capabilities: { enabled: ["menu"] },
  };
  const owner = { id: place.destinationId, modules: { marketplace: false } };
  const menu = {
    id: "m",
    businessId: place.businessId,
    placeId: place.id,
    status: "active",
  };
  const category = { businessId: place.businessId, menuId: "m", id: "c" };
  const item = { ...category, id: "dish", categoryId: "c", available: true };
  let reads = 0;
  const catalog = createCatalogRuntime({
    async execute(sql, params) {
      reads++;
      expect(sql.includes("JSON_OBJECT(")).toBe(true);
      expect(
        sql.includes(
          "place_record.published_revision = snapshot.place_revision",
        ),
      ).toBe(true);
      expect(/products|offers|SELECT snapshot\.catalog_json/i.test(sql)).toBe(
        false,
      );
      expect(params).toEqual([
        place.id,
        place.businessId,
        place.destinationId,
        3,
      ]);
      return [
        [
          {
            catalog_json: {
              menus: [
                { ...menu, id: "draft", status: "draft" },
                { ...menu, id: "foreign", placeId: "another" },
                { ...menu, id: "else", businessId: "another" },
                menu,
              ],
              categories: [
                category,
                { ...category, id: "wrong", businessId: "another" },
              ],
              items: [
                item,
                { ...item, id: "cross", menuId: "foreign" },
                { ...item, id: "other", businessId: "another" },
                { ...item, id: "hidden", available: false },
                { ...item, id: "orphan", categoryId: "wrong" },
              ],
              get products() {
                throw Error("commercial read");
              },
              get offers() {
                throw Error("commercial read");
              },
            },
          },
        ],
      ];
    },
  });
  const result = await catalog.getPublicCommerce(scope, 3, owner);
  expect(result.products).toEqual([]);
  expect(result.offers).toEqual([]);
  expect(result.menu.id).toBe("m");
  expect(result.menu.categories.map((c) => c.id)).toEqual(["c"]);
  expect(result.menu.categories[0].items.map((i) => i.id)).toEqual(["dish"]);
  for (const missing of [undefined, null, { ...owner, id: "foreign" }]) {
    expect((await catalog.getPublicCommerce(scope, 3, missing)).menu).toBe(
      null,
    );
  }
  expect(reads).toBe(1);
});

describe("published catalog identity within one revision", () => {
  const owner = { id: place.destinationId, modules: { marketplace: true } };
  const offer = {
    id: "offer-a",
    productId: product.id,
    businessId: place.businessId,
    placeId: place.id,
    destinationId: place.destinationId,
    status: "active",
    price: { minorUnits: 5000, currency: "BRL" },
    salesStartsAt: null,
    salesEndsAt: null,
  };
  const reader = (products, offers, extra = {}) =>
    createCatalogRuntime({
      async execute(_sql, params) {
        expect(params).toEqual([
          place.id,
          place.businessId,
          place.destinationId,
          16,
        ]);
        return [[{ catalog_json: { products, offers, ...extra } }]];
      },
    });

  it("collapses identical rows before actions and public projection", async () => {
    const catalog = reader(
      [product, { ...product }, { ...product, businessId: "foreign" }],
      [offer, { ...offer, price: { ...offer.price } }],
    );
    const rows = await catalog.listActionContext(place, 16, owner);
    expect(rows.products).toEqual([product]);
    expect(rows.offers).toEqual([offer]);
    const detail = await catalog.getPublicCommerce(place, 16, owner);
    expect(detail.products.map((p) => [p.id, p.from])).toEqual([
      [product.id, null],
    ]);
    expect(detail.offers.map((o) => o.id)).toEqual([offer.id]);
  });

  it("rejects conflicting products and their dependent offers", async () => {
    const other = { ...product, status: "draft" };
    for (const rows of [
      [product, other, product],
      [other, product, product],
    ]) {
      const result = await reader(rows, [offer]).listActionContext(
        place,
        16,
        owner,
      );
      expect(result.products).toEqual([]);
      expect(result.offers).toEqual([]);
    }
  });

  it("rejects contradictory price or link in either order", async () => {
    for (const other of [
      { ...offer, productId: "missing" },
      { ...offer, price: { ...offer.price, minorUnits: 5001 } },
    ]) {
      for (const rows of [
        [offer, other, offer],
        [other, offer, offer],
      ]) {
        const result = await reader([product], rows).listActionContext(
          place,
          16,
          owner,
        );
        expect(result.products).toEqual([product]);
        expect(result.offers).toEqual([]);
      }
    }
  });

  it("keeps global offers exclusive to legacy calls", async () => {
    const global = { ...offer, destinationId: null };
    const catalog = reader([product], [global, { ...global }]);
    expect((await catalog.listActionContext(place, 16)).offers).toEqual([
      global,
    ]);
    expect((await catalog.listActionContext(place, 16, owner)).offers).toEqual(
      [],
    );
    expect(
      (await catalog.listActionContext(place, 16, undefined)).offers,
    ).toEqual([]);
  });

  it("preserves editorial menus across marketplace states despite conflicts", async () => {
    const scope = {
      ...place,
      categoryId: "restaurants",
      capabilities: ["menu"],
    };
    const menu = {
      id: "m",
      businessId: place.businessId,
      placeId: place.id,
      status: "active",
    };
    const catalog = reader(
      [product, { ...product, name: "conflict" }],
      [offer],
      {
        menus: [menu],
      },
    );
    for (const marketplace of [true, false]) {
      const result = await catalog.getPublicCommerce(scope, 16, {
        id: owner.id,
        modules: { marketplace },
      });
      expect(result.menu?.id).toBe(menu.id);
      expect(result.products).toEqual([]);
      expect(result.offers).toEqual([]);
    }
  });

  it("rejects malformed identities without losing valid scoped rows", async () => {
    const invalid = [null, undefined, 0, 12, false, {}, "", " ", " padded "];
    const catalog = reader(
      [null, {}, ...invalid.map((id) => ({ ...product, id })), product],
      [null, {}, ...invalid.map((id) => ({ ...offer, id })), offer],
    );
    const rows = await catalog.listActionContext(place, 16, owner);
    expect(rows.products).toEqual([product]);
    expect(rows.offers).toEqual([offer]);

    const contradictory = { ...offer, productId: "other-product" };
    for (const offers of [
      [offer, contradictory, offer],
      [contradictory, offer, offer],
    ]) {
      const result = await reader(
        [product, { ...product, id: "other-product" }],
        offers,
      ).listActionContext(place, 16, owner);
      expect(result.products).toHaveLength(2);
      expect(result.offers).toEqual([]);
    }
  });
});
