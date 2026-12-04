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
    expect(values).toEqual([place.id, place.businessId, 16]);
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
    expect(execute.mock.calls[0][1]).toEqual([place.id, place.businessId, 16]);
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
