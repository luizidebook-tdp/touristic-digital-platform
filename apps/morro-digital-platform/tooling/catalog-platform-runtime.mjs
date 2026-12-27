import { isDeepStrictEqual } from "node:util";
import {
  createCatalogService,
  evaluateOfferSellability,
} from "@touristic/business";

const legacyCatalog = Symbol("legacyCatalog");

function uniquePublishedRows(rows) {
  const accepted = new Map();
  const rejected = new Set();
  for (const row of rows) {
    const id = row?.id;
    if (typeof id !== "string" || !id || id !== id.trim() || rejected.has(id))
      continue;
    if (!accepted.has(id)) {
      accepted.set(id, row);
    } else if (!isDeepStrictEqual(accepted.get(id), row)) {
      accepted.delete(id);
      rejected.add(id);
    }
  }
  return [...accepted.values()];
}

export function publicCatalogAccess(place, destination) {
  const legacy = destination === legacyCatalog;
  const owner = Boolean(
    destination?.id && destination.id === place.destinationId,
  );
  const commercial =
    legacy || (owner && destination.modules?.marketplace === true);
  const capabilities = Array.isArray(place.capabilities)
    ? place.capabilities
    : place.capabilities?.enabled;
  const editorial =
    owner &&
    typeof destination.modules?.marketplace === "boolean" &&
    ["restaurants", "nightlife"].includes(place.categoryId) &&
    Array.isArray(capabilities) &&
    capabilities.includes("menu");
  return { legacy, commercial, editorial };
}

function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function iso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime()))
    throw new Error("CATALOG_INVALID_TIMESTAMP");
  return date.toISOString();
}

function mysqlDate(value) {
  return value == null ? null : new Date(value);
}

export async function applyCatalogSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS catalog_products (
      product_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      place_id VARCHAR(160) COLLATE utf8mb4_bin NULL,
      destination_id VARCHAR(160) COLLATE utf8mb4_bin NULL,
      name VARCHAR(180) NOT NULL,
      description TEXT NOT NULL,
      status VARCHAR(24) NOT NULL,
      tags_json JSON NOT NULL,
      legacy_reference VARCHAR(200) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (product_id),
      CONSTRAINT fk_catalog_product_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_catalog_product_place
        FOREIGN KEY (place_id) REFERENCES business_places(place_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_catalog_product_place (business_id, place_id, status),
      KEY idx_catalog_product_destination (destination_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS catalog_offers (
      offer_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      place_id VARCHAR(160) COLLATE utf8mb4_bin NULL,
      destination_id VARCHAR(160) COLLATE utf8mb4_bin NULL,
      product_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      price_minor_units BIGINT UNSIGNED NOT NULL,
      currency CHAR(3) NOT NULL,
      sales_starts_at DATETIME(3) NULL,
      sales_ends_at DATETIME(3) NULL,
      experience_starts_at DATETIME(3) NULL,
      experience_ends_at DATETIME(3) NULL,
      capacity INT UNSIGNED NULL,
      status VARCHAR(24) NOT NULL,
      legacy_label VARCHAR(200) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (offer_id),
      CONSTRAINT fk_catalog_offer_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_catalog_offer_place
        FOREIGN KEY (place_id) REFERENCES business_places(place_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_catalog_offer_product
        FOREIGN KEY (product_id) REFERENCES catalog_products(product_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_catalog_offer_place (business_id, place_id, status),
      KEY idx_catalog_offer_product (product_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS catalog_menus (
      menu_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      place_id VARCHAR(160) COLLATE utf8mb4_bin NULL,
      name VARCHAR(180) NOT NULL,
      description TEXT NOT NULL,
      status VARCHAR(24) NOT NULL,
      fallback_media_id VARCHAR(160) COLLATE utf8mb4_bin NULL,
      fallback_document_url VARCHAR(1000) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (menu_id),
      CONSTRAINT fk_catalog_menu_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_catalog_menu_place
        FOREIGN KEY (place_id) REFERENCES business_places(place_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_catalog_menu_place (business_id, place_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS catalog_menu_categories (
      category_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      menu_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      name VARCHAR(180) NOT NULL,
      sort_order INT UNSIGNED NOT NULL,
      PRIMARY KEY (category_id),
      CONSTRAINT fk_catalog_category_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_catalog_category_menu
        FOREIGN KEY (menu_id) REFERENCES catalog_menus(menu_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_catalog_category_menu (menu_id, sort_order)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS catalog_menu_items (
      item_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      menu_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      category_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      name VARCHAR(180) NOT NULL,
      description TEXT NOT NULL,
      price_minor_units BIGINT UNSIGNED NOT NULL,
      currency CHAR(3) NOT NULL,
      media_id VARCHAR(160) COLLATE utf8mb4_bin NULL,
      available BOOLEAN NOT NULL,
      tags_json JSON NOT NULL,
      allergens_json JSON NOT NULL,
      sort_order INT UNSIGNED NOT NULL,
      PRIMARY KEY (item_id),
      CONSTRAINT fk_catalog_item_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_catalog_item_menu
        FOREIGN KEY (menu_id) REFERENCES catalog_menus(menu_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_catalog_item_category
        FOREIGN KEY (category_id) REFERENCES catalog_menu_categories(category_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_catalog_item_category (category_id, sort_order)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS catalog_public_snapshots (
      place_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      business_id VARCHAR(160) COLLATE utf8mb4_bin NOT NULL,
      place_revision INT UNSIGNED NOT NULL,
      catalog_json JSON NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (place_id, place_revision),
      CONSTRAINT fk_catalog_public_snapshot_place
        FOREIGN KEY (place_id) REFERENCES business_places(place_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_catalog_public_snapshot_business
        FOREIGN KEY (business_id) REFERENCES business_entities(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      KEY idx_catalog_public_snapshot_business
        (business_id, place_id, place_revision)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

function productFromRow(row) {
  if (!row) return null;
  return Object.freeze({
    id: String(row.product_id),
    businessId: String(row.business_id),
    placeId: row.place_id == null ? null : String(row.place_id),
    destinationId:
      row.destination_id == null ? null : String(row.destination_id),
    name: String(row.name),
    description: String(row.description),
    status: String(row.status),
    tags: Object.freeze(parseJson(row.tags_json, [])),
    legacyReference:
      row.legacy_reference == null ? null : String(row.legacy_reference),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

function offerFromRow(row) {
  if (!row) return null;
  return Object.freeze({
    id: String(row.offer_id),
    businessId: String(row.business_id),
    placeId: row.place_id == null ? null : String(row.place_id),
    destinationId:
      row.destination_id == null ? null : String(row.destination_id),
    productId: String(row.product_id),
    price: Object.freeze({
      minorUnits: Number(row.price_minor_units),
      currency: String(row.currency),
    }),
    salesStartsAt: iso(row.sales_starts_at),
    salesEndsAt: iso(row.sales_ends_at),
    experienceStartsAt: iso(row.experience_starts_at),
    experienceEndsAt: iso(row.experience_ends_at),
    capacity: row.capacity == null ? null : Number(row.capacity),
    status: String(row.status),
    legacyLabel: row.legacy_label == null ? null : String(row.legacy_label),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

function menuFromRow(row) {
  if (!row) return null;
  return Object.freeze({
    id: String(row.menu_id),
    businessId: String(row.business_id),
    placeId: row.place_id == null ? null : String(row.place_id),
    name: String(row.name),
    description: String(row.description),
    status: String(row.status),
    fallbackMediaId:
      row.fallback_media_id == null ? null : String(row.fallback_media_id),
    fallbackDocumentUrl:
      row.fallback_document_url == null
        ? null
        : String(row.fallback_document_url),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

function categoryFromRow(row) {
  if (!row) return null;
  return Object.freeze({
    id: String(row.category_id),
    businessId: String(row.business_id),
    menuId: String(row.menu_id),
    name: String(row.name),
    sortOrder: Number(row.sort_order),
  });
}

function itemFromRow(row) {
  if (!row) return null;
  return Object.freeze({
    id: String(row.item_id),
    businessId: String(row.business_id),
    menuId: String(row.menu_id),
    categoryId: String(row.category_id),
    name: String(row.name),
    description: String(row.description),
    price: Object.freeze({
      minorUnits: Number(row.price_minor_units),
      currency: String(row.currency),
    }),
    mediaId: row.media_id == null ? null : String(row.media_id),
    available: Boolean(row.available),
    tags: Object.freeze(parseJson(row.tags_json, [])),
    allergens: Object.freeze(parseJson(row.allergens_json, [])),
    sortOrder: Number(row.sort_order),
  });
}

export function createMySqlCatalogRepository(pool) {
  async function one(sql, values, mapper) {
    const [rows] = await pool.execute(sql, values);
    return rows[0] ? mapper(rows[0]) : null;
  }

  return Object.freeze({
    getProduct(id) {
      return one(
        "SELECT * FROM catalog_products WHERE product_id = ? LIMIT 1",
        [String(id)],
        productFromRow,
      );
    },
    async saveProduct(product) {
      await pool.execute(
        `INSERT INTO catalog_products
          (product_id, business_id, place_id, destination_id, name, description,
           status, tags_json, legacy_reference, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           place_id = VALUES(place_id),
           destination_id = VALUES(destination_id),
           name = VALUES(name),
           description = VALUES(description),
           status = VALUES(status),
           tags_json = VALUES(tags_json),
           legacy_reference = VALUES(legacy_reference),
           updated_at = VALUES(updated_at)`,
        [
          String(product.id),
          String(product.businessId),
          product.placeId == null ? null : String(product.placeId),
          product.destinationId == null ? null : String(product.destinationId),
          product.name,
          product.description,
          product.status,
          JSON.stringify(product.tags),
          product.legacyReference,
          new Date(product.createdAt),
          new Date(product.updatedAt),
        ],
      );
      return this.getProduct(product.id);
    },
    getOffer(id) {
      return one(
        "SELECT * FROM catalog_offers WHERE offer_id = ? LIMIT 1",
        [String(id)],
        offerFromRow,
      );
    },
    async saveOffer(offer) {
      await pool.execute(
        `INSERT INTO catalog_offers
          (offer_id, business_id, place_id, destination_id, product_id,
           price_minor_units, currency, sales_starts_at, sales_ends_at,
           experience_starts_at, experience_ends_at, capacity, status,
           legacy_label, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           place_id = VALUES(place_id),
           destination_id = VALUES(destination_id),
           product_id = VALUES(product_id),
           price_minor_units = VALUES(price_minor_units),
           currency = VALUES(currency),
           sales_starts_at = VALUES(sales_starts_at),
           sales_ends_at = VALUES(sales_ends_at),
           experience_starts_at = VALUES(experience_starts_at),
           experience_ends_at = VALUES(experience_ends_at),
           capacity = VALUES(capacity),
           status = VALUES(status),
           legacy_label = VALUES(legacy_label),
           updated_at = VALUES(updated_at)`,
        [
          String(offer.id),
          String(offer.businessId),
          offer.placeId == null ? null : String(offer.placeId),
          offer.destinationId == null ? null : String(offer.destinationId),
          String(offer.productId),
          offer.price.minorUnits,
          offer.price.currency,
          mysqlDate(offer.salesStartsAt),
          mysqlDate(offer.salesEndsAt),
          mysqlDate(offer.experienceStartsAt),
          mysqlDate(offer.experienceEndsAt),
          offer.capacity,
          offer.status,
          offer.legacyLabel,
          new Date(offer.createdAt),
          new Date(offer.updatedAt),
        ],
      );
      return this.getOffer(offer.id);
    },
    getMenu(id) {
      return one(
        "SELECT * FROM catalog_menus WHERE menu_id = ? LIMIT 1",
        [String(id)],
        menuFromRow,
      );
    },
    async saveMenu(menu) {
      await pool.execute(
        `INSERT INTO catalog_menus
          (menu_id, business_id, place_id, name, description, status,
           fallback_media_id, fallback_document_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           place_id = VALUES(place_id),
           name = VALUES(name),
           description = VALUES(description),
           status = VALUES(status),
           fallback_media_id = VALUES(fallback_media_id),
           fallback_document_url = VALUES(fallback_document_url),
           updated_at = VALUES(updated_at)`,
        [
          String(menu.id),
          String(menu.businessId),
          menu.placeId == null ? null : String(menu.placeId),
          menu.name,
          menu.description,
          menu.status,
          menu.fallbackMediaId,
          menu.fallbackDocumentUrl,
          new Date(menu.createdAt),
          new Date(menu.updatedAt),
        ],
      );
      return this.getMenu(menu.id);
    },
    getMenuCategory(id) {
      return one(
        "SELECT * FROM catalog_menu_categories WHERE category_id = ? LIMIT 1",
        [String(id)],
        categoryFromRow,
      );
    },
    async saveMenuCategory(category) {
      await pool.execute(
        `INSERT INTO catalog_menu_categories
          (category_id, business_id, menu_id, name, sort_order)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           menu_id = VALUES(menu_id),
           name = VALUES(name),
           sort_order = VALUES(sort_order)`,
        [
          String(category.id),
          String(category.businessId),
          String(category.menuId),
          category.name,
          category.sortOrder,
        ],
      );
      return this.getMenuCategory(category.id);
    },
    getMenuItem(id) {
      return one(
        "SELECT * FROM catalog_menu_items WHERE item_id = ? LIMIT 1",
        [String(id)],
        itemFromRow,
      );
    },
    async saveMenuItem(item) {
      await pool.execute(
        `INSERT INTO catalog_menu_items
          (item_id, business_id, menu_id, category_id, name, description,
           price_minor_units, currency, media_id, available, tags_json,
           allergens_json, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           menu_id = VALUES(menu_id),
           category_id = VALUES(category_id),
           name = VALUES(name),
           description = VALUES(description),
           price_minor_units = VALUES(price_minor_units),
           currency = VALUES(currency),
           media_id = VALUES(media_id),
           available = VALUES(available),
           tags_json = VALUES(tags_json),
           allergens_json = VALUES(allergens_json),
           sort_order = VALUES(sort_order)`,
        [
          String(item.id),
          String(item.businessId),
          String(item.menuId),
          String(item.categoryId),
          item.name,
          item.description,
          item.price.minorUnits,
          item.price.currency,
          item.mediaId,
          item.available,
          JSON.stringify(item.tags),
          JSON.stringify(item.allergens),
          item.sortOrder,
        ],
      );
      return this.getMenuItem(item.id);
    },
  });
}

async function assertOwnedPlace(
  pool,
  businessId,
  placeId,
  destinationId = null,
) {
  if (placeId != null) {
    const [rows] = await pool.execute(
      `SELECT place_id, business_id, destination_id
         FROM business_places
        WHERE place_id = ? AND business_id = ?
        LIMIT 1`,
      [String(placeId), String(businessId)],
    );
    const row = rows[0];
    if (!row) throw new Error("CATALOG_PLACE_OWNER_MISMATCH");
    if (
      destinationId != null &&
      String(row.destination_id) !== String(destinationId)
    ) {
      throw new Error("CATALOG_PLACE_DESTINATION_MISMATCH");
    }
    return;
  }
  if (destinationId == null) return;
  const [destinationRows] = await pool.execute(
    `SELECT business_id
       FROM business_destinations
      WHERE business_id = ? AND destination_id = ?
      LIMIT 1`,
    [String(businessId), String(destinationId)],
  );
  if (!destinationRows[0]) {
    throw new Error("CATALOG_DESTINATION_OWNER_MISMATCH");
  }
}

export function createCatalogRuntime(pool, admissionReader = null) {
  const repository = createMySqlCatalogRepository(pool);
  const service = createCatalogService(repository);

  async function scoped(scope, input, operation) {
    await assertOwnedPlace(
      pool,
      input.businessId,
      input.placeId ?? null,
      input.destinationId ?? null,
    );
    return operation(scope, input);
  }

  async function capturePublicationSnapshot({
    businessId,
    placeId,
    placeRevision,
  }) {
    if (!Number.isSafeInteger(placeRevision) || placeRevision < 1) {
      throw new Error("CATALOG_INVALID_PLACE_REVISION");
    }
    await assertOwnedPlace(pool, businessId, placeId, null);
    const catalog = await getAdminCatalog(businessId, placeId);
    const now = new Date();
    await pool.execute(
      `INSERT INTO catalog_public_snapshots
        (place_id, business_id, place_revision, catalog_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         business_id = VALUES(business_id),
         catalog_json = VALUES(catalog_json),
         updated_at = VALUES(updated_at)`,
      [
        String(placeId),
        String(businessId),
        placeRevision,
        JSON.stringify(catalog),
        now,
        now,
      ],
    );
    return catalog;
  }

  async function getPublishedSnapshot(place, publishedRevision, menuOnly) {
    const explicitRevision =
      Number.isSafeInteger(publishedRevision) && publishedRevision > 0
        ? Number(publishedRevision)
        : null;
    const revisionClause =
      explicitRevision === null ? "" : "AND snapshot.place_revision = ?";
    const values = [place.id, place.businessId, place.destinationId];
    if (!values.every((id) => typeof id === "string" && id.trim())) return null;
    if (explicitRevision !== null) values.push(explicitRevision);

    const projection = menuOnly
      ? `JSON_OBJECT(
           'menus', JSON_EXTRACT(snapshot.catalog_json, '$.menus'),
           'categories', JSON_EXTRACT(snapshot.catalog_json, '$.categories'),
           'items', JSON_EXTRACT(snapshot.catalog_json, '$.items')
         ) AS catalog_json`
      : "snapshot.catalog_json";
    const [rows] = await pool.execute(
      `SELECT ${projection}
         FROM catalog_public_snapshots snapshot
         INNER JOIN business_places place_record
           ON place_record.place_id = snapshot.place_id
          AND place_record.business_id = snapshot.business_id
        WHERE snapshot.place_id = ?
          AND snapshot.business_id = ?
          AND place_record.destination_id = ?
          AND place_record.published_revision = snapshot.place_revision
          ${revisionClause}
          AND place_record.publication_state NOT IN ('suspended', 'archived')
        LIMIT 1`,
      values,
    );
    return rows[0] ? parseJson(rows[0].catalog_json, null) : null;
  }

  async function backfillPublishedSnapshots() {
    const [rows] = await pool.execute(
      `SELECT place_id, business_id, published_revision
         FROM business_places
        WHERE publication_state NOT IN ('suspended', 'archived')
          AND published_revision IS NOT NULL`,
    );
    for (const row of rows) {
      const [existing] = await pool.execute(
        `SELECT 1
           FROM catalog_public_snapshots
          WHERE place_id = ? AND place_revision = ?
          LIMIT 1`,
        [String(row.place_id), Number(row.published_revision)],
      );
      if (existing[0]) continue;
      await capturePublicationSnapshot({
        businessId: String(row.business_id),
        placeId: String(row.place_id),
        placeRevision: Number(row.published_revision),
      });
    }
  }

  async function listActionContext(
    place,
    publishedRevision = null,
    destination,
  ) {
    const { legacy, commercial, editorial } = publicCatalogAccess(
      place,
      arguments.length < 3 ? legacyCatalog : destination,
    );
    const snapshot =
      (commercial || editorial) &&
      (legacy ||
        (Number.isSafeInteger(publishedRevision) && publishedRevision > 0))
        ? await getPublishedSnapshot(place, publishedRevision, !commercial)
        : null;
    if (!snapshot) {
      return Object.freeze({
        products: Object.freeze([]),
        offers: Object.freeze([]),
        menus: Object.freeze([]),
        categories: Object.freeze([]),
        items: Object.freeze([]),
      });
    }
    const owned = (item) =>
      typeof item?.id === "string" &&
      item.id.trim() !== "" &&
      item.businessId === place.businessId;
    const belongs = (item) => owned(item) && item.placeId === place.id;
    const menus = (legacy || editorial ? (snapshot.menus ?? []) : []).filter(
      (menu) => belongs(menu) && menu.status === "active",
    );
    const categories = (snapshot.categories ?? []).filter(
      (category) =>
        owned(category) && menus.some((menu) => menu.id === category.menuId),
    );
    const items = (snapshot.items ?? []).filter(
      (item) =>
        owned(item) &&
        item.available === true &&
        categories.some(
          (category) =>
            category.id === item.categoryId && category.menuId === item.menuId,
        ),
    );
    const products = Object.freeze(
      uniquePublishedRows(
        (commercial ? (snapshot.products ?? []) : []).filter(
          (product) =>
            belongs(product) && product.destinationId === place.destinationId,
        ),
      ).filter((product) => product.status === "active"),
    );
    const productIds = new Set(products.map(({ id }) => id));
    return Object.freeze({
      products,
      offers: Object.freeze(
        uniquePublishedRows(
          (commercial ? (snapshot.offers ?? []) : []).filter(
            (offer) =>
              belongs(offer) &&
              // Explicit destinations require their own offer binding.
              ((legacy && offer.destinationId === null) ||
                offer.destinationId === place.destinationId),
          ),
        ).filter((offer) => productIds.has(offer.productId)),
      ),
      menus: Object.freeze(menus),
      categories: Object.freeze(categories),
      items: Object.freeze(items),
    });
  }

  async function getCounts(businessId, placeId = null) {
    const placeClause = placeId == null ? "" : " AND place_id = ?";
    const params =
      placeId == null
        ? [String(businessId)]
        : [String(businessId), String(placeId)];
    const [[productRows], [offerRows], [menuRows]] = await Promise.all([
      pool.execute(
        `SELECT COUNT(*) AS count FROM catalog_products
          WHERE business_id = ?${placeClause}`,
        params,
      ),
      pool.execute(
        `SELECT COUNT(*) AS count FROM catalog_offers
          WHERE business_id = ?${placeClause}`,
        params,
      ),
      pool.execute(
        `SELECT COUNT(*) AS count FROM catalog_menus
          WHERE business_id = ?${placeClause}`,
        params,
      ),
    ]);
    return Object.freeze({
      productCount: Number(productRows[0]?.count ?? 0),
      offerCount: Number(offerRows[0]?.count ?? 0),
      menuCount: Number(menuRows[0]?.count ?? 0),
    });
  }

  async function getAdminCatalog(businessId, placeId = null) {
    const placeClause = placeId == null ? "" : " AND place_id = ?";
    const params =
      placeId == null
        ? [String(businessId)]
        : [String(businessId), String(placeId)];
    const [[productRows], [offerRows], [menuRows]] = await Promise.all([
      pool.execute(
        `SELECT * FROM catalog_products
          WHERE business_id = ?${placeClause}
          ORDER BY updated_at DESC, product_id ASC`,
        params,
      ),
      pool.execute(
        `SELECT * FROM catalog_offers
          WHERE business_id = ?${placeClause}
          ORDER BY updated_at DESC, offer_id ASC`,
        params,
      ),
      pool.execute(
        `SELECT * FROM catalog_menus
          WHERE business_id = ?${placeClause}
          ORDER BY updated_at DESC, menu_id ASC`,
        params,
      ),
    ]);
    const menus = menuRows.map(menuFromRow);
    const menuIds = menus.map(({ id }) => String(id));
    let categories = [];
    let items = [];
    if (menuIds.length > 0) {
      const placeholders = menuIds.map(() => "?").join(", ");
      const [categoryResult, itemResult] = await Promise.all([
        pool.execute(
          `SELECT * FROM catalog_menu_categories
            WHERE business_id = ? AND menu_id IN (${placeholders})
            ORDER BY menu_id ASC, sort_order ASC, category_id ASC`,
          [String(businessId), ...menuIds],
        ),
        pool.execute(
          `SELECT * FROM catalog_menu_items
            WHERE business_id = ? AND menu_id IN (${placeholders})
            ORDER BY menu_id ASC, sort_order ASC, item_id ASC`,
          [String(businessId), ...menuIds],
        ),
      ]);
      categories = categoryResult[0].map(categoryFromRow);
      items = itemResult[0].map(itemFromRow);
    }
    return Object.freeze({
      products: Object.freeze(productRows.map(productFromRow)),
      offers: Object.freeze(offerRows.map(offerFromRow)),
      menus: Object.freeze(menus),
      categories: Object.freeze(categories),
      items: Object.freeze(items),
    });
  }

  async function getPublicCommerce(
    place,
    publishedRevision = null,
    destination,
  ) {
    const scoped = arguments.length >= 3;
    if (
      scoped &&
      (!Number.isSafeInteger(publishedRevision) || publishedRevision <= 0)
    ) {
      return Object.freeze({
        products: Object.freeze([]),
        offers: Object.freeze([]),
        menu: null,
      });
    }
    const context = await listActionContext(
      place,
      publishedRevision,
      arguments.length < 3 ? legacyCatalog : destination,
    );
    const products = Object.freeze(
      context.products
        .filter(
          (product) =>
            String(product.businessId) === String(place.businessId) &&
            String(product.placeId) === String(place.id) &&
            (product.destinationId === null ||
              String(product.destinationId) === String(place.destinationId)) &&
            product.status === "active",
        )
        .map((product) =>
          Object.freeze({
            // Availability belongs to an individual session, never the whole product.
            ...(scoped ? { from: null } : {}),
            id: String(product.id),
            name: product.name,
            description: product.description,
          }),
        ),
    );
    let asOf = Date.now();
    const productById = new Map(
      products.map((product) => [product.id, product]),
    );
    const caps = place.capabilities?.enabled ?? place.capabilities;
    const ticketVenue =
      scoped && Array.isArray(caps) && caps.includes("tickets");
    const ticketPreview =
      ticketVenue &&
      destination?.id === place.destinationId &&
      destination.modules?.map === true &&
      destination.modules.marketplace === true &&
      destination.modules.payments === false;
    // Older snapshots omit sale fields. Preserve their description, never infer a live price.
    const hasWindow = (offer) =>
      offer.salesStartsAt !== undefined && offer.salesEndsAt !== undefined;
    const inWindow = (offer) =>
      (offer.salesStartsAt == null ||
        Date.parse(offer.salesStartsAt) <= asOf) &&
      (offer.salesEndsAt == null || Date.parse(offer.salesEndsAt) > asOf) &&
      (offer.capacity == null ||
        (Number.isSafeInteger(offer.capacity) && offer.capacity > 0));
    let sessions = new Map();
    if (ticketPreview && admissionReader?.readPublishedAdmissions) {
      try {
        sessions = await admissionReader.readPublishedAdmissions({
          businessId: place.businessId,
          destinationId: place.destinationId,
          placeId: place.id,
          publishedRevision,
          currency: destination.currency,
          offers: context.offers.filter(
            (o) =>
              (o.status === "active" || o.status === "sold_out") &&
              hasWindow(o) &&
              inWindow(o) &&
              Date.parse(o.experienceStartsAt) > asOf,
          ),
        });
      } catch {
        // Keep the published catalog and menu usable when Ticketing is unavailable.
      }
    }
    // A later lot may have taken longer to read than an earlier observation lives.
    asOf = Date.now();
    const now = new Date(asOf).toISOString();
    const offers = context.offers
      .filter((offer) => {
        if (
          String(offer.businessId) !== String(place.businessId) ||
          String(offer.placeId) !== String(place.id) ||
          (offer.destinationId !== null &&
            String(offer.destinationId) !== String(place.destinationId)) ||
          !productById.has(String(offer.productId))
        ) {
          return false;
        }
        const result = evaluateOfferSellability(offer, { now });
        if (!scoped)
          return result.reason !== "EXPIRED" && result.reason !== "NOT_ACTIVE";
        return (
          inWindow(offer) &&
          (result.sellable ||
            sessions.get(offer.id)?.availability === "sold_out")
        );
      })
      .map((offer) => {
        const product = productById.get(String(offer.productId));
        const session = sessions.get(offer.id);
        const admission =
          session?.availability === "available" &&
          !(
            Date.parse(session.observedAt) <= asOf &&
            asOf < Date.parse(session.expiresAt)
          )
            ? null
            : session;
        const needsStock = ticketVenue && offer.experienceStartsAt != null;
        return Object.freeze({
          id: String(offer.id),
          productId: String(offer.productId),
          name: product?.name ?? "",
          description: product?.description ?? "",
          ...(admission ? { admission } : {}),
          // Older catalog estimators do not know the stock TTL or per-lot limit.
          price:
            needsStock || (scoped && !hasWindow(offer)) ? null : offer.price,
          salesEndsAt: offer.salesEndsAt,
          experienceStartsAt:
            typeof offer.experienceStartsAt === "string" &&
            Number.isFinite(Date.parse(offer.experienceStartsAt))
              ? offer.experienceStartsAt
              : null,
          experienceEndsAt:
            typeof offer.experienceEndsAt === "string" &&
            Number.isFinite(Date.parse(offer.experienceEndsAt))
              ? offer.experienceEndsAt
              : null,
        });
      });

    const menu = context.menus[0] ?? null;
    if (!menu) {
      return Object.freeze({
        products,
        offers: Object.freeze(offers),
        menu: null,
      });
    }

    const items = context.items;
    const categories = context.categories
      .filter((category) => String(category.menuId) === String(menu.id))
      .map((category) =>
        Object.freeze({
          id: String(category.id),
          name: category.name,
          items: Object.freeze(
            items
              .filter(
                (item) =>
                  item.menuId === menu.id &&
                  item.categoryId === category.id &&
                  item.available,
              )
              .map((item) =>
                Object.freeze({
                  id: String(item.id),
                  name: item.name,
                  description: item.description,
                  price: item.price,
                  mediaId: item.mediaId,
                  available: item.available,
                  tags: item.tags,
                  allergens: item.allergens,
                }),
              ),
          ),
        }),
      );

    return Object.freeze({
      products,
      offers: Object.freeze(offers),
      menu: Object.freeze({
        id: String(menu.id),
        name: menu.name,
        description: menu.description,
        fallbackMediaId: menu.fallbackMediaId,
        fallbackDocumentUrl: menu.fallbackDocumentUrl,
        categories: Object.freeze(categories),
      }),
    });
  }

  return Object.freeze({
    repository,
    service: Object.freeze({
      createProduct(scope, input) {
        return scoped(scope, input, service.createProduct);
      },
      updateProduct(scope, input) {
        return scoped(scope, input, service.updateProduct);
      },
      createOffer(scope, input) {
        return scoped(scope, input, service.createOffer);
      },
      updateOffer(scope, input) {
        return scoped(scope, input, service.updateOffer);
      },
      createMenu(scope, input) {
        return scoped(scope, input, service.createMenu);
      },
      updateMenu(scope, input) {
        return scoped(scope, input, service.updateMenu);
      },
      saveMenuCategory(scope, input) {
        return service.saveMenuCategory(scope, input);
      },
      saveMenuItem(scope, input) {
        return service.saveMenuItem(scope, input);
      },
    }),
    listActionContext,
    capturePublicationSnapshot,
    backfillPublishedSnapshots,
    getPublicCommerce,
    getCounts,
    getAdminCatalog,
  });
}
