import { describe, expect, it, vi } from "vitest";
import { publicPlaceCatalogText } from "../src/map/public-place-catalog-presentation.js";
// Executes the production catalog reader against the persisted-snapshot boundary.
import { createCatalogRuntime } from "./catalog-platform-runtime.mjs";
import { createTicketingApi } from "./ticketing-api.mjs";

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

describe("scoped read-only admission projection", () => {
  function fixture(id = place.destinationId) {
    const now = Date.now();
    const at = (seconds) => new Date(now + seconds * 1000).toISOString();
    const venue = {
      ...place,
      destinationId: id,
      capabilities: { enabled: ["tickets"] },
    };
    const owner = {
      id,
      currency: "BRL",
      modules: {
        map: true,
        marketplace: true,
        payments: false,
        booking: false,
      },
    };
    const item = { ...product, destinationId: id };
    const offer = {
      ...item,
      id: "lot-a",
      productId: item.id,
      price: { currency: "BRL", minorUnits: 703 },
      capacity: 8,
      salesStartsAt: at(-300),
      salesEndsAt: at(400),
      experienceStartsAt: at(600),
      experienceEndsAt: at(800),
    };
    const inventory = {
      id: "inv-a",
      businessId: item.businessId,
      destinationId: id,
      productKind: "business_experience",
      capacity: 12,
      maxPerReservation: 3,
      enabled: true,
      unitAmountMinor: 703,
      currency: "BRL",
      salesStartAt: at(-100),
      salesEndAt: at(300),
      startsAt: at(600),
      endsAt: at(800),
      admission: {
        placeId: venue.id,
        subtype: "sunset",
        ticketType: "General",
        tierLabel: "A",
        displayOrder: 0,
      },
    };
    const binding = {
      businessId: item.businessId,
      offerId: offer.id,
      inventoryId: inventory.id,
    };
    const observation = {
      inventoryId: inventory.id,
      observedAt: at(-1),
      expiresAt: at(45),
      availableQuantity: 7,
      inventoryMatched: true,
    };
    const bindings = [binding];
    const offers = [offer];
    const inventoryRows = [inventory];
    const handle = vi.fn();
    const listCatalogBindings = vi.fn(async () => bindings);
    const readStorefrontAvailability = vi.fn(async () => observation);
    const api = createTicketingApi({
      publicTransport: { handle },
      businessInventory: {
        listCatalogBindings,
        listByBusiness: async () => inventoryRows,
      },
      reservations: { readStorefrontAvailability },
    });
    const execute = vi.fn(async () => [
      [{ catalog_json: { products: [item], offers, menus: [] } }],
    ]);
    const catalog = createCatalogRuntime({ execute }, api);
    const read = () => catalog.getPublicCommerce(venue, 3, owner);
    return {
      api,
      at,
      venue,
      owner,
      offer,
      offers,
      inventory,
      inventoryRows,
      binding,
      bindings,
      observation,
      handle,
      listCatalogBindings,
      readStorefrontAvailability,
      read,
      execute,
    };
  }

  it.each(["morro-de-sao-paulo", "itacare"])(
    "binds only the published lot under %s without opening checkout",
    async (id) => {
      const f = fixture(id);
      const result = await f.read();
      expect(f.execute.mock.calls[0][1]).toEqual([
        place.id,
        place.businessId,
        id,
        3,
      ]);
      expect(f.readStorefrontAvailability).toHaveBeenCalledWith({
        businessId: place.businessId,
        destinationId: id,
        placeId: place.id,
        publishedRevision: 3,
        offerId: f.offer.id,
        inventoryId: f.inventory.id,
        publishedPrice: f.offer.price,
        expectedInventory: f.inventory,
      });
      expect(result.offers[0]).toMatchObject({
        price: null,
        admission: {
          price: f.offer.price,
          subtype: "sunset",
          ticketType: "General",
          tierLabel: "A",
          availability: "available",
          businessId: place.businessId,
          placeId: place.id,
          publishedRevision: 3,
          destinationId: id,
          maxQuantity: 3,
        },
      });
      expect(JSON.stringify(result)).not.toMatch(
        /inventoryId|availableQuantity|capacity|productReference|pricingVersion/u,
      );
      expect(f.handle).not.toHaveBeenCalled();
    },
  );

  it("keeps two dated sessions on one product distinct and caps against the published and observed quantities", async () => {
    const f = fixture();
    f.offer.capacity = 1;
    f.offers.push({
      ...f.offer,
      id: "lot-b",
      capacity: 7,
      experienceStartsAt: f.at(1200),
      experienceEndsAt: f.at(1500),
    });
    f.bindings.push({ ...f.binding, offerId: "lot-b", inventoryId: "inv-b" });
    f.inventoryRows.push({
      ...f.inventory,
      id: "inv-b",
      startsAt: f.at(1200),
      endsAt: f.at(1500),
      admission: { ...f.inventory.admission, subtype: "party", tierLabel: "B" },
    });
    f.readStorefrontAvailability.mockImplementation(
      async ({ inventoryId }) => ({
        ...f.observation,
        inventoryId,
        availableQuantity: 2,
      }),
    );
    const result = await f.read();
    expect(result.products).toHaveLength(1);
    expect(
      result.offers.map((o) => [
        o.id,
        o.experienceStartsAt,
        o.admission.subtype,
        o.admission.maxQuantity,
      ]),
    ).toEqual([
      ["lot-a", f.at(600), "sunset", 1],
      ["lot-b", f.at(1200), "party", 2],
    ]);
  });

  it("rechecks the first observation after a slow second read", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      f.offers.push({ ...f.offer, id: "lot-b" });
      f.bindings.push({ ...f.binding, offerId: "lot-b", inventoryId: "inv-b" });
      f.inventoryRows.push({ ...f.inventory, id: "inv-b" });
      f.readStorefrontAvailability
        .mockResolvedValueOnce(f.observation)
        .mockImplementationOnce(async () => {
          vi.advanceTimersByTime(46000);
          return {
            ...f.observation,
            inventoryId: "inv-b",
            observedAt: f.at(46),
            expiresAt: f.at(80),
          };
        });
      const result = await f.read();
      expect(result.offers[0].admission?.availability).not.toBe("available");
      expect(result.offers[0].price).toBeNull();
      expect(result.offers[1].admission?.availability).toBe("available");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never falls back to the old price calculator when ticketing is disabled or payments are not explicitly off", async () => {
    const f = fixture();
    const api = createTicketingApi({
      authApi: {},
      getEnvironmentValue: () => "",
      audit: () => {},
    });
    await api.start();
    const result = await createCatalogRuntime(
      { execute: f.execute },
      api,
    ).getPublicCommerce(f.venue, 3, f.owner);
    expect(result.offers[0].price).toBeNull();
    expect(result.offers[0].admission).toBeUndefined();
    for (const flag of [true, undefined]) {
      f.owner.modules.payments = flag;
      expect((await f.read()).offers[0].price).toBeNull();
    }
    expect(f.listCatalogBindings).not.toHaveBeenCalled();
  });

  it("keeps sparse older snapshot rows informational without inferring a sales window", async () => {
    const f = fixture();
    delete f.offer.salesStartsAt;
    const result = await f.read();
    expect(result.offers[0]).toMatchObject({ id: f.offer.id, price: null });
    expect(f.readStorefrontAvailability).not.toHaveBeenCalled();
  });

  it("omits sold-out prices, closed sales and inactive offers", async () => {
    const f = fixture();
    f.offer.status = "sold_out";
    f.offers.push(
      { ...f.offer, id: "future", status: "active", salesStartsAt: f.at(50) },
      { ...f.offer, id: "ended", status: "active", salesEndsAt: f.at(-10) },
      { ...f.offer, id: "wrong", status: "active", salesEndsAt: "bad" },
      { ...f.offer, id: "paused", status: "paused" },
    );
    const result = await f.read();
    expect(result.offers).toHaveLength(1);
    expect(result.offers[0]).toMatchObject({
      price: null,
      admission: { availability: "sold_out" },
    });
    expect(f.readStorefrontAvailability).not.toHaveBeenCalled();
  });

  it("never reads ticket stock without the exact owner, modules and capability", async () => {
    for (const mutate of [
      (f) => (f.owner.id = "other"),
      (f) => (f.owner.modules.map = false),
      (f) => (f.owner.modules.marketplace = false),
      (f) => (f.owner.modules.payments = true),
      (f) => delete f.owner.modules.payments,
      (f) => (f.venue.capabilities.enabled = []),
      (f) => (f.offer.placeId = "other"),
      (f) => (f.offer.destinationId = "other"),
      (f) => (f.offer.businessId = "other"),
    ]) {
      const f = fixture();
      mutate(f);
      expect((await f.read()).offers[0]?.admission).toBeUndefined();
      expect(f.listCatalogBindings).not.toHaveBeenCalled();
    }
  });

  it("does not substitute another venue, ambiguous binding, category, amount, date or disabled inventory", async () => {
    for (const mutate of [
      (f) => (f.binding.businessId = "other"),
      (f) => f.bindings.push({ ...f.binding }),
      (f) => f.bindings.push({ ...f.binding, offerId: "other" }),
      (f) => f.inventoryRows.push({ ...f.inventory }),
      (f) => (f.inventory.enabled = false),
      (f) => (f.inventory.businessId = "other"),
      (f) => (f.inventory.destinationId = "other"),
      (f) => (f.inventory.admission.placeId = "other"),
      (f) => (f.inventory.productKind = "transport"),
      (f) => (f.inventory.admission.subtype = "unknown"),
      (f) => (f.inventory.currency = "EUR"),
      (f) => f.inventory.unitAmountMinor++,
      (f) => (f.inventory.startsAt = f.at(777)),
    ]) {
      const f = fixture();
      mutate(f);
      const result = await f.read();
      expect(result.offers[0].admission).toBeUndefined();
      expect(result.offers[0].price).toBeNull();
      expect(f.readStorefrontAvailability).not.toHaveBeenCalled();
    }
  });

  it("never treats missing, stale or invalid stock as available, or invents a sellout", async () => {
    for (const change of [
      null,
      { inventoryId: "wrong" },
      { inventoryMatched: undefined },
      { inventoryMatched: false },
      { availableQuantity: 0 },
      { availableQuantity: 13 },
      { observedAt: "2099-01-01T00:00:00Z" },
      { expiresAt: "1999-01-01T00:00:00Z" },
      { expiresAt: "2099-01-01T00:00:00Z" },
    ]) {
      const f = fixture();
      f.readStorefrontAvailability.mockResolvedValue(
        change && { ...f.observation, ...change },
      );
      expect((await f.read()).offers[0]).toMatchObject({
        price: null,
        admission: { availability: "unavailable" },
      });
    }
    const f = fixture();
    f.readStorefrontAvailability.mockRejectedValue(new Error("unavailable"));
    const result = await f.read();
    expect(result.products).toHaveLength(1);
    expect(result.offers[0].price).toBeNull();
    expect(f.handle).not.toHaveBeenCalled();
  });

  describe("request-bound admission quote", () => {
    function prepare() {
      const f = fixture();
      f.inventory.pricingVersion = "session-v1";
      f.offers.push({
        ...f.offer,
        id: "party",
        experienceStartsAt: f.at(1200),
        experienceEndsAt: f.at(1500),
        salesEndsAt: f.at(24),
      });
      f.bindings.push({ ...f.binding, offerId: "party", inventoryId: "inv-b" });
      f.inventoryRows.push({
        ...f.inventory,
        id: "inv-b",
        startsAt: f.at(1200),
        endsAt: f.at(1500),
        admission: { ...f.inventory.admission, subtype: "party" },
      });
      f.readStorefrontAvailability.mockImplementation(
        async ({ inventoryId }) => ({
          ...f.observation,
          inventoryId,
        }),
      );
      const owner = { ...f.owner, timezone: "America/Bahia" };
      const selection = {
        destinationId: owner.id,
        placeId: f.venue.id,
        businessId: f.venue.businessId,
        revisionId: "r3",
        lines: [
          { offerId: "lot-a", quantity: 2 },
          { offerId: "party", quantity: 1 },
        ],
      };
      const ports = {
        owner,
        placeId: f.venue.id,
        resolveTraveler: vi.fn(async () => ({ subject: "synthetic-subject" })),
        readPublishedDetail: vi.fn(async (reader) => ({
          profile: { ...f.venue, capabilities: ["tickets"] },
          actions: {
            placeId: f.venue.id,
            businessId: f.venue.businessId,
            destinationId: owner.id,
          },
          revision: { id: "r3", number: 3 },
          partial: { commerce: "ready", actions: "ready" },
          commerce: await createCatalogRuntime(
            { execute: f.execute },
            reader,
          ).getPublicCommerce(f.venue, 3, owner),
        })),
      };
      const quote = () => f.api.quotePublishedAdmissionCart(selection, ports);
      return { f, ports, selection, quote };
    }

    it("quotes both lots with the earliest cutoff and no private identifiers", async () => {
      const { f, quote } = prepare();
      const result = await quote();
      expect(result).toMatchObject({
        mode: "demo",
        subtotalMinorUnits: 2109,
        currency: "BRL",
        expiresAt: f.at(24),
        lines: [
          { subtype: "sunset", quantity: 2 },
          { subtype: "party", quantity: 1 },
        ],
      });
      expect(JSON.stringify(result)).not.toMatch(
        /synthetic-subject|inv-a|inv-b|session-v1|hold|identity|requestKey|availableQuantity/iu,
      );
      expect(f.readStorefrontAvailability).toHaveBeenCalledTimes(2);
      expect(f.handle).not.toHaveBeenCalled();
      for (const [sql] of f.execute.mock.calls)
        expect(sql.trim()).toMatch(/^SELECT /iu);
    });

    it("requires a verified traveler and never mints a guest", async () => {
      const { f, ports, quote } = prepare();
      ports.resolveTraveler
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error("offline"));
      expect(await quote()).toBeNull();
      expect(await quote()).toBeNull();
      expect(ports.readPublishedDetail).not.toHaveBeenCalled();
      expect(f.handle).not.toHaveBeenCalled();
    });

    it("rejects stale, substituted and client-selected authority", async () => {
      for (const change of [
        ({ selection: s }) => {
          s.businessId = "other";
        },
        ({ selection: s }) => {
          s.placeId = "other";
        },
        ({ selection: s }) => {
          s.destinationId = "other";
        },
        ({ selection: s }) => {
          s.revisionId = "r2";
        },
        ({ selection: s }) => {
          s.holderReference = "other";
        },
        ({ selection: s }) => {
          s.lines[0].unitMinorUnits = 1;
        },
        ({ selection: s }) => {
          s.lines[0].offerId = "party";
        },
        ({ selection: s }) => {
          s.lines[0].quantity = 4;
        },
        ({ ports: p }) => {
          p.owner.modules.payments = true;
        },
        ({ f }) => {
          f.inventory.pricingVersion = "";
        },
        ({ f }) => {
          f.observation.availableQuantity = 1;
        },
        ({ f }) => {
          f.observation.expiresAt = f.at(0);
        },
        ({ f }) => {
          f.bindings[1].inventoryId = "inv-a";
        },
      ]) {
        const c = prepare();
        change(c);
        expect(await c.quote()).toBeNull();
        expect(c.f.handle).not.toHaveBeenCalled();
      }
    });

    it("cannot replay a prior detail even for a matching publication", async () => {
      const { ports, quote } = prepare();
      const read = ports.readPublishedDetail.getMockImplementation();
      let detail;
      ports.readPublishedDetail.mockImplementation(
        async (reader) => (detail ??= await read(reader)),
      );
      expect(await quote()).not.toBeNull();
      expect(await quote()).toBeNull();
      ports.readPublishedDetail.mockResolvedValueOnce(structuredClone(detail));
      expect(await quote()).toBeNull();
    });
  });
});
