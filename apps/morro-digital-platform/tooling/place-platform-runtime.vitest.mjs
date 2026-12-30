import { createHash } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContentAdminRuntime } from "./content-admin-runtime.mjs";
import { createAdminDomainAdapters } from "./admin-domain-adapters.mjs";
import { createAdminApi } from "./admin-api.mjs";
import { createCatalogRuntime } from "./catalog-platform-runtime.mjs";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { projectPublicDestination } from "./destination-public-projection.mjs";
import {
  createActionPort,
  createOsmPlaceLinks,
  osmLinkOutcomeExpansion,
  createPlacePlatformRuntime,
  createPublicCommercePorts,
} from "./place-platform-runtime.mjs";

function fixture({
  row = null,
  duplicate = false,
  publishedRow = null,
  publishedRows = [],
  cmsRows = [],
  cmsError = null,
  read = null,
} = {}) {
  const executed = [];
  const transaction = { committed: false, rolledBack: false };
  const execute = vi.fn(async (sql, params = []) => {
    if (
      sql.includes("SELECT place_id, business_id, published_revision") &&
      sql.includes("publication_state NOT IN ('suspended', 'archived')")
    ) {
      return [[]];
    }
    executed.push({ sql, params });
    const result = await read?.(sql, params);
    if (result !== undefined) return result;
    if (sql.includes("INSERT INTO business_entities") && duplicate) {
      throw new Error("ER_DUP_ENTRY");
    }
    if (
      sql.includes("WHERE destination_id = ?") &&
      sql.includes("published_revision IS NOT NULL") &&
      sql.includes("published_place_json IS NOT NULL")
    ) {
      return [publishedRows];
    }
    if (sql.includes("FROM business_places WHERE business_id")) {
      return [row ? [row] : []];
    }
    if (
      sql.includes("SELECT * FROM business_places WHERE place_id = ? LIMIT 1")
    ) {
      return [row ? [row] : []];
    }
    if (
      sql.includes(
        "SET publication_state = ?, updated_at = CURRENT_TIMESTAMP(3)",
      ) &&
      row
    ) {
      row.publication_state = params[0];
      return [{ affectedRows: 1 }];
    }
    if (sql.includes("WHERE place_id = ? AND published_revision IS NOT NULL")) {
      return [publishedRow ? [publishedRow] : []];
    }
    if (sql.includes("FROM business_entities b")) {
      if (cmsError) throw cmsError;
      return [cmsRows];
    }
    if (sql.includes("FROM business_place_revision_history")) return [[]];
    return [{ affectedRows: 1 }];
  });
  const connection = {
    execute,
    beginTransaction: vi.fn(async () => {}),
    commit: vi.fn(async () => {
      transaction.committed = true;
    }),
    rollback: vi.fn(async () => {
      transaction.rolledBack = true;
    }),
    release: vi.fn(),
  };
  const pool = {
    query: vi.fn(async (sql) => {
      if (
        String(sql).includes("information_schema.COLUMNS") &&
        String(sql).includes("profile_json")
      ) {
        return [[{ column_name: "profile_json" }]];
      }
      return [{ affectedRows: 1 }];
    }),
    execute,
    getConnection: vi.fn(async () => connection),
    end: vi.fn(async () => {}),
  };
  const runtime = createPlacePlatformRuntime({
    poolFactory: () => pool,
    getEnvironmentValue: (key) =>
      key === "BUSINESS_DATABASE_URL" ? "mysql://fixture" : "",
  });
  return { runtime, executed, transaction, connection };
}

const actor = { subject: "platform-admin", role: "PLATFORM_ADMIN" };
const draft = {
  businessId: "business-a",
  name: "Empresa A",
  categoryId: "attractions",
  destinationId: "morro-de-sao-paulo",
};

function capabilityFixture() {
  const place = {
    id: "place-business-a",
    businessId: "business-a",
    destinationId: "morro-de-sao-paulo",
    categoryId: "nightlife",
    name: "Empresa A",
    slug: "empresa-a",
    description: "Publicado",
    shortDescription: "Publicado",
    tags: [],
    amenities: [],
    subcategoryIds: [],
    location: { latitude: -13.38, longitude: -38.91 },
    contact: {},
    capabilities: { enabled: ["directions", "photos", "tickets", "offers"] },
    visibility: "public",
  };
  const data = {
    placeId: place.id,
    businessId: place.businessId,
    destinationId: place.destinationId,
    name: place.name,
    categoryId: place.categoryId,
    location: place.location,
    capabilities: place.capabilities,
    visibility: "public",
  };
  const row = {
    place_id: place.id,
    business_id: place.businessId,
    destination_id: place.destinationId,
    publication_state: "published",
    editable_place_json: JSON.stringify(place),
    editable_revision: 16,
    editable_revision_id: `${place.id}:r16`,
    editable_revision_json: JSON.stringify(data),
    published_place_json: JSON.stringify(place),
    published_revision: 16,
    published_revision_id: `${place.id}:r16`,
    published_revision_json: JSON.stringify(data),
    updated_at: new Date(),
    updated_by: "platform-admin",
  };
  const h = fixture({
    row,
    publishedRow: row,
    cmsRows: [row],
    read: async (sql, params) => {
      if (
        sql.includes("UPDATE business_places") &&
        sql.includes("editable_place_json = ?")
      ) {
        row.publication_state = params[1];
        row.editable_revision = params[2];
        row.editable_revision_id = params[3];
        row.editable_place_json = params[4];
        row.editable_revision_json = params[5];
        return [{ affectedRows: 1 }];
      }
      if (
        sql.includes("FROM business_places") &&
        sql.includes("WHERE place_id = ? AND business_id = ?")
      )
        return [[row]];
      if (sql.includes("SET publication_state = 'published'")) {
        row.publication_state = "published";
        row.published_revision = row.editable_revision;
        row.published_revision_id = row.editable_revision_id;
        row.published_place_json = row.editable_place_json;
        row.published_revision_json = row.editable_revision_json;
        return [{ affectedRows: 1 }];
      }
      if (sql.includes("FROM catalog_")) return [[]];
    },
  });
  const now = Math.floor(Date.now() / 1000);
  return {
    ...h,
    row,
    actor: {
      subject: "platform-owner",
      role: "PLATFORM_OWNER",
      businessIds: [],
      issuedAt: now - 60,
      expiresAt: now + 3600,
      sessionId: "fixture",
    },
  };
}

describe("Business CMS persisted runtime invariants", () => {
  it("edits only explicit catalog capabilities and exposes draft values without changing the published snapshot", async () => {
    const h = capabilityFixture();
    await h.runtime.start();
    const updated = await h.runtime.updateProfile(h.actor, "business-a", {
      catalogCapabilities: ["menu", "products", "products"],
    });
    expect(updated.publicationState).toBe("draft");
    expect(updated.editableRevision.revision).toBe(17);
    expect(updated.editableRevision.data.capabilities.enabled).toEqual([
      "directions",
      "photos",
      "tickets",
      "products",
      "menu",
    ]);
    const cms = await h.runtime.getCmsDetail("business-a");
    expect(cms.profile.catalogCapabilities).toEqual(["products", "menu"]);
    expect(cms.publication.publishedRevision).toBe(16);
    expect(cms.publication.editableRevision).toBe(17);
    const response = {
      statusCode: 0,
      setHeader() {},
      end(body) {
        this.body = body;
      },
    };
    await h.runtime.handlePublic(
      { method: "GET", headers: {} },
      response,
      new URL("http://localhost/api/places/v1/place-business-a"),
    );
    expect(response.statusCode).toBe(200);
    const published = JSON.parse(response.body);
    expect(published.profile.capabilities).toEqual([
      "directions",
      "photos",
      "tickets",
      "offers",
    ]);
    expect(published.revision.number).toBe(16);
    await h.runtime.transitionPublication(h.actor, "business-a", "review", 17);
    expect(h.row.published_revision).toBe(16);
    await h.runtime.transitionPublication(h.actor, "business-a", "publish", 17);
    await h.runtime.handlePublic(
      { method: "GET", headers: {} },
      response,
      new URL("http://localhost/api/places/v1/place-business-a"),
    );
    const promoted = JSON.parse(response.body);
    expect(promoted.revision.number).toBe(17);
    expect(promoted.profile.capabilities).toEqual([
      "directions",
      "photos",
      "tickets",
      "products",
      "menu",
    ]);
    await h.runtime.stop();
  });

  it("preserves omitted capabilities and removes only catalogue capabilities for an explicit empty array", async () => {
    const h = capabilityFixture();
    await h.runtime.start();
    const unchanged = await h.runtime.updateProfile(h.actor, "business-a", {
      name: "Outro nome",
    });
    expect(unchanged.editableRevision.data.capabilities.enabled).toEqual([
      "directions",
      "photos",
      "tickets",
      "offers",
    ]);
    const cleared = await h.runtime.updateProfile(h.actor, "business-a", {
      catalogCapabilities: [],
    });
    expect(cleared.editableRevision.data.capabilities.enabled).toEqual([
      "directions",
      "photos",
      "tickets",
    ]);
    expect(h.row.published_revision).toBe(16);
    await h.runtime.stop();
  });

  it.each([
    null,
    "products",
    {},
    [true],
    ["tickets"],
    ["booking"],
    ["unknown"],
    ["Products"],
    [" products"],
  ])(
    "rejects malformed or out-of-scope catalogue capabilities without writing: %j",
    async (value) => {
      const h = capabilityFixture();
      await h.runtime.start();
      await expect(
        h.runtime.updateProfile(h.actor, "business-a", {
          catalogCapabilities: value,
        }),
      ).rejects.toThrow("INVALID_CATALOG_CAPABILITIES");
      expect(h.executed.some(({ sql }) => /UPDATE|INSERT/.test(sql))).toBe(
        false,
      );
      expect(h.row.editable_revision).toBe(16);
      await h.runtime.stop();
    },
  );

  it("does not let an unauthorized actor mutate capabilities", async () => {
    const h = capabilityFixture();
    await h.runtime.start();
    await expect(
      h.runtime.updateProfile(null, "business-a", {
        catalogCapabilities: ["products"],
      }),
    ).rejects.toThrow();
    expect(h.executed.some(({ sql }) => /UPDATE|INSERT/.test(sql))).toBe(false);
    expect(h.row.editable_revision).toBe(16);
    await h.runtime.stop();
  });

  it("rejects a foreign business owner and keeps suspended publication state during an authorized edit", async () => {
    const h = capabilityFixture();
    await h.runtime.start();
    await expect(
      h.runtime.updateProfile(
        { ...h.actor, role: "BUSINESS_OWNER", businessIds: ["business-b"] },
        "business-a",
        { catalogCapabilities: ["offers"] },
      ),
    ).rejects.toThrow();
    expect(h.executed.some(({ sql }) => /UPDATE|INSERT/.test(sql))).toBe(false);
    h.row.publication_state = "suspended";
    const changed = await h.runtime.updateProfile(h.actor, "business-a", {
      catalogCapabilities: ["products"],
    });
    expect(changed.publicationState).toBe("suspended");
    expect(h.row.published_revision).toBe(16);
    await h.runtime.stop();
  });

  it("rejects a duplicate Business atomically without renaming the existing owner", async () => {
    const { runtime, executed, transaction, connection } = fixture({
      duplicate: true,
    });
    expect(await runtime.start()).toBe(true);
    await expect(runtime.createDraft(actor, draft)).rejects.toThrow(
      "ER_DUP_ENTRY",
    );
    expect(transaction.rolledBack).toBe(true);
    expect(transaction.committed).toBe(false);
    expect(connection.release).toHaveBeenCalledOnce();
    expect(executed[0].sql).not.toContain("ON DUPLICATE KEY UPDATE");
    expect(executed).toHaveLength(1);
    await runtime.stop();
  });

  it("rejects an empty location instead of silently turning it into 0,0", async () => {
    const place = {
      id: "place-business-a",
      businessId: "business-a",
      destinationId: "morro-de-sao-paulo",
      categoryId: "attractions",
      name: "Empresa A",
      location: { latitude: null, longitude: null },
      capabilities: { enabled: ["directions"] },
    };
    const row = {
      place_id: place.id,
      business_id: place.businessId,
      destination_id: place.destinationId,
      publication_state: "draft",
      editable_place_json: JSON.stringify(place),
      editable_revision: 1,
      editable_revision_id: `${place.id}:r1`,
      editable_revision_json: JSON.stringify({
        placeId: place.id,
        businessId: place.businessId,
        destinationId: place.destinationId,
      }),
      updated_at: new Date(),
      updated_by: "platform-admin",
    };
    const { runtime, executed } = fixture({ row });
    expect(await runtime.start()).toBe(true);
    await expect(
      runtime.updateLocation(actor, "business-a", {
        latitude: "",
        longitude: "",
      }),
    ).rejects.toThrow("INVALID_PLACE_LOCATION");
    expect(executed).toHaveLength(1);
    await runtime.stop();
  });

  it("refuses to publish a revision newer than the one the operator reviewed", async () => {
    const row = {
      place_id: "place-business-a",
      business_id: "business-a",
      destination_id: "morro-de-sao-paulo",
      publication_state: "review",
      editable_revision: 3,
      editable_revision_id: "place-business-a:r3",
      editable_revision_json: JSON.stringify({
        placeId: "place-business-a",
        businessId: "business-a",
        destinationId: "morro-de-sao-paulo",
      }),
      updated_at: new Date(),
      updated_by: "platform-admin",
    };
    const { runtime, executed } = fixture({ row });
    expect(await runtime.start()).toBe(true);
    await expect(
      runtime.transitionPublication(actor, "business-a", "publish", 2),
    ).rejects.toThrow("PLACE_PUBLICATION_STALE_REVISION");
    expect(executed).toHaveLength(1);
    await runtime.stop();
  });

  it("suspends an exact published revision through the persisted runtime", async () => {
    const place = {
      id: "place-business-a",
      businessId: "business-a",
      destinationId: "morro-de-sao-paulo",
      categoryId: "attractions",
      name: "Empresa A",
      description: "Publicado",
      location: { latitude: -13.38, longitude: -38.91 },
      capabilities: { enabled: ["directions"] },
      visibility: "public",
    };
    const row = {
      place_id: place.id,
      business_id: place.businessId,
      destination_id: place.destinationId,
      publication_state: "published",
      editable_place_json: JSON.stringify(place),
      editable_revision: 2,
      editable_revision_id: `${place.id}:r2`,
      editable_revision_json: JSON.stringify({
        placeId: place.id,
        businessId: place.businessId,
        destinationId: place.destinationId,
        name: place.name,
        categoryId: place.categoryId,
        description: place.description,
        location: place.location,
        capabilities: place.capabilities,
        visibility: place.visibility,
      }),
      published_place_json: JSON.stringify(place),
      published_revision: 2,
      published_revision_id: `${place.id}:r2`,
      published_revision_json: JSON.stringify({
        placeId: place.id,
        businessId: place.businessId,
        destinationId: place.destinationId,
      }),
      updated_at: new Date(),
      updated_by: "platform-admin",
    };
    const { runtime, executed } = fixture({ row });
    expect(await runtime.start()).toBe(true);
    const now = Math.floor(Date.now() / 1000);
    const activeActor = {
      subject: "platform-admin",
      email: "platform-admin@example.invalid",
      role: "PLATFORM_ADMIN",
      businessIds: [],
      issuedAt: now - 60,
      expiresAt: now + 3600,
      sessionId: "place-suspend-test",
    };

    await expect(
      runtime.transitionPublication(activeActor, "business-a", "suspend", 2),
    ).resolves.toMatchObject({
      publicationState: "suspended",
      publishedRevision: { revision: 2 },
    });

    expect(
      executed.some(
        ({ sql, params }) =>
          sql.includes(
            "SET publication_state = ?, updated_at = CURRENT_TIMESTAMP(3)",
          ) &&
          params[0] === "suspended" &&
          params[1] === "place-business-a" &&
          params[2] === 2,
      ),
    ).toBe(true);
    await runtime.stop();
  });

  it("restricts location filters to meaningful states using canonical Place data", async () => {
    const { runtime, executed } = fixture();
    expect(await runtime.start()).toBe(true);
    const url = new URL(
      "http://localhost/api/admin/v1/businesses/cms?locationStatus=confirmed",
    );
    const result = await runtime.listCms(url);
    expect(result.filters.locationStatus).toBe("confirmed");
    expect(executed[0].sql).toContain("JSON_EXTRACT(p.editable_place_json");
    await expect(
      runtime.listCms(
        new URL(
          "http://localhost/api/admin/v1/businesses/cms?locationStatus=bogus",
        ),
      ),
    ).rejects.toThrow("INVALID_LOCATION_STATUS");
    expect(executed).toHaveLength(1);
    await runtime.stop();
  });

  it("returns scoped catalog counts in one list query, including drafts and excluding menus", async () => {
    const { runtime, executed } = fixture({
      cmsRows: [
        {
          business_id: "business-a",
          place_id: "place-a",
          product_count: "2",
          offer_count: "1",
        },
        {
          business_id: "business-a",
          place_id: "place-b",
          product_count: 0,
          offer_count: 0,
        },
        {
          business_id: "business-b",
          place_id: "place-c",
          product_count: 4,
          offer_count: 3,
        },
      ],
    });
    await runtime.start();
    const result = await runtime.listCms(
      new URL("http://localhost/?destinationId=destination-a"),
    );
    expect(
      result.businesses.map(({ productCount, offerCount }) => [
        productCount,
        offerCount,
      ]),
    ).toEqual([
      [2, 1],
      [0, 0],
      [4, 3],
    ]);
    expect(executed).toHaveLength(1);
    const { sql, params } = executed[0];
    expect(sql).toContain("cp.business_id = b.id AND cp.place_id = p.place_id");
    expect(sql).toContain("co.business_id = b.id AND co.place_id = p.place_id");
    expect(sql).toContain("p.destination_id = ?");
    expect(params).toEqual(["destination-a"]);
    expect(sql).not.toContain("catalog_menus");
    expect(sql).not.toMatch(/(?:cp|co)\.status/);
    await runtime.stop();
  });

  it("does not turn an unavailable catalog query into zero counts", async () => {
    const { runtime } = fixture({ cmsError: new Error("CATALOG_UNAVAILABLE") });
    await runtime.start();
    await expect(runtime.listCms(new URL("http://localhost/"))).rejects.toThrow(
      "CATALOG_UNAVAILABLE",
    );
    await runtime.stop();
  });

  it("serves the approved Place revision while a newer edit remains draft", async () => {
    const published = {
      id: "place-business-a",
      businessId: "business-a",
      destinationId: "morro-de-sao-paulo",
      name: "Nome aprovado",
      slug: "nome-aprovado",
      categoryId: "attractions",
      subcategoryIds: [],
      shortDescription: "Publicado",
      description: "Descrição pública",
      location: {
        latitude: -13.38,
        longitude: -38.91,
        address: "Morro de São Paulo",
        area: "Centro",
      },
      contact: {},
      openingHours: null,
      amenities: [],
      tags: [],
      capabilities: { enabled: ["directions"] },
      visibility: "public",
    };
    const publishedRow = {
      place_id: published.id,
      publication_state: "draft",
      published_revision: 2,
      published_revision_id: `${published.id}:r2`,
      published_place_json: JSON.stringify(published),
      published_revision_json: JSON.stringify({ name: published.name }),
      editable_place_json: JSON.stringify({ ...published, name: "Novo draft" }),
      updated_at: new Date(),
      updated_by: "platform-admin",
    };
    const { runtime, executed } = fixture({ publishedRow });
    expect(await runtime.start()).toBe(true);
    const response = {
      statusCode: 0,
      setHeader() {},
      end(body) {
        this.body = body;
      },
    };
    const url = new URL(`http://localhost/api/places/v1/${published.id}`);
    expect(
      await runtime.handlePublic({ method: "GET", headers: {} }, response, url),
    ).toBe(true);
    expect(response.statusCode).toBe(200);
    const detail = JSON.parse(response.body);
    expect(detail.profile.name).toBe("Nome aprovado");
    expect(detail.revision.number).toBe(2);
    expect(response.body).not.toContain("Novo draft");
    expect(executed[0].sql).toContain("published_revision IS NOT NULL");
    expect(executed[0].sql).toContain("publication_state NOT IN");
    await runtime.stop();
  });

  it("exposes only the own editable Place plus published destination Places for discovery", async () => {
    const own = {
      id: "place-business-a",
      businessId: "business-a",
      destinationId: "morro-de-sao-paulo",
      name: "Empresa A",
      categoryId: "attractions",
      location: {
        latitude: -13.38,
        longitude: -38.91,
        address: "Centro",
        area: "Centro",
        source: "manual",
        externalProvider: null,
        externalPlaceId: null,
        verifiedAt: null,
        verifiedBy: null,
      },
      capabilities: { enabled: ["directions"] },
      visibility: "public",
      publicationState: "draft",
    };
    const other = {
      ...own,
      id: "place-business-b",
      businessId: "business-b",
      name: "Empresa B",
      location: {
        ...own.location,
        latitude: -13.381,
        longitude: -38.912,
      },
    };
    const row = {
      place_id: own.id,
      business_id: own.businessId,
      destination_id: own.destinationId,
      publication_state: "published",
      editable_place_json: JSON.stringify(own),
      editable_revision: 1,
      editable_revision_id: own.id + ":r1",
      editable_revision_json: JSON.stringify({
        placeId: own.id,
        businessId: own.businessId,
        destinationId: own.destinationId,
      }),
      updated_at: new Date(),
      updated_by: "owner-a",
    };
    const privateOther = {
      ...other,
      id: "place-business-private",
      businessId: "business-private",
      name: "Empresa Privada",
      visibility: "private",
    };
    const publishedRows = [
      {
        place_id: other.id,
        business_id: other.businessId,
        destination_id: other.destinationId,
        publication_state: "published",
        published_place_json: JSON.stringify(other),
        published_revision: 2,
        published_revision_id: other.id + ":r2",
        published_revision_json: JSON.stringify({
          placeId: other.id,
          businessId: other.businessId,
          destinationId: other.destinationId,
        }),
        updated_at: new Date(),
        updated_by: "platform-admin",
      },
      {
        place_id: privateOther.id,
        business_id: privateOther.businessId,
        destination_id: privateOther.destinationId,
        publication_state: "published",
        published_place_json: JSON.stringify(privateOther),
        published_revision: 2,
        published_revision_id: privateOther.id + ":r2",
        published_revision_json: JSON.stringify({
          placeId: privateOther.id,
          businessId: privateOther.businessId,
          destinationId: privateOther.destinationId,
        }),
        updated_at: new Date(),
        updated_by: "platform-admin",
      },
    ];
    const { runtime, executed } = fixture({ row, publishedRows });
    expect(await runtime.start()).toBe(true);

    await expect(
      runtime.getBusinessLocationPlace("business-a"),
    ).resolves.toMatchObject({
      id: "place-business-a",
      businessId: "business-a",
    });

    const places = await runtime.listLocationDiscoveryPlaces(
      "business-a",
      "morro-de-sao-paulo",
    );
    expect(places.map((place) => place.id)).toEqual([
      "place-business-a",
      "place-business-b",
    ]);
    expect(
      executed.some(
        ({ sql }) =>
          sql.includes("published_revision IS NOT NULL") &&
          sql.includes("published_place_json IS NOT NULL"),
      ),
    ).toBe(true);

    await expect(
      runtime.listLocationDiscoveryPlaces("business-a", "itacare"),
    ).rejects.toThrow("CROSS_DESTINATION_LOCATION_READ");
    await runtime.stop();
  });

  it("preserves governed source/provider metadata in the editable location revision without auto-publishing", async () => {
    const place = {
      id: "place-business-a",
      businessId: "business-a",
      destinationId: "morro-de-sao-paulo",
      name: "Empresa A",
      categoryId: "attractions",
      description: "",
      shortDescription: "",
      location: {
        latitude: -13.38,
        longitude: -38.91,
        address: "Centro",
        area: "Centro",
        source: "manual",
        externalProvider: null,
        externalPlaceId: null,
        verifiedAt: null,
        verifiedBy: null,
      },
      contact: {},
      capabilities: { enabled: ["directions"] },
      visibility: "public",
    };
    const row = {
      place_id: place.id,
      business_id: place.businessId,
      destination_id: place.destinationId,
      category_id: place.categoryId,
      publication_state: "draft",
      editable_place_json: JSON.stringify(place),
      editable_revision: 1,
      editable_revision_id: place.id + ":r1",
      editable_revision_json: JSON.stringify({
        placeId: place.id,
        businessId: place.businessId,
        destinationId: place.destinationId,
        categoryId: place.categoryId,
      }),
      updated_at: new Date(),
      updated_by: "owner-a",
    };
    const { runtime, executed } = fixture({ row });
    expect(await runtime.start()).toBe(true);

    const sessionNow = Math.floor(Date.now() / 1000);
    await runtime.updateLocation(
      {
        subject: "owner-a",
        email: "owner-a@example.invalid",
        role: "BUSINESS_OWNER",
        businessIds: ["business-a"],
        issuedAt: sessionNow - 60,
        expiresAt: sessionNow + 3600,
        sessionId: "business-location-update-test",
      },
      "business-a",
      {
        latitude: -13.3766,
        longitude: -38.9172,
        address: "Morro de São Paulo",
        area: "Centro",
        source: "mapbox",
        externalProvider: "mapbox",
        externalPlaceId: "mbx.toca",
      },
    );

    const revisionWrite = executed.find(({ sql }) =>
      sql.includes("editable_place_json = ?"),
    );
    expect(revisionWrite).toBeTruthy();
    const persistedPlace = JSON.parse(revisionWrite.params[4]);
    expect(persistedPlace.location).toMatchObject({
      source: "mapbox",
      externalProvider: "mapbox",
      externalPlaceId: "mbx.toca",
      verifiedBy: "owner-a",
    });
    expect(revisionWrite.sql).not.toContain("published_place_json =");
    expect(row.publication_state).toBe("draft");
    await runtime.stop();
  });
});

describe("trusted destination SQL boundary", () => {
  it("parameterizes detail destination and preserves legacy arity", async () => {
    const { runtime, executed } = fixture();
    expect(await runtime.start()).toBe(true);
    try {
      const response = () => ({ statusCode: 0, setHeader() {}, end() {} });
      const url = new URL("http://localhost/api/places/v1/place-1");
      await runtime.handlePublic(
        { method: "GET", headers: {} },
        response(),
        url,
        { destinationId: "itacare" },
      );
      const scoped = executed.find(
        (x) =>
          x.sql.includes("WHERE place_id = ?") &&
          x.sql.includes("published_revision IS NOT NULL"),
      );
      expect(scoped.sql).toContain("AND destination_id = ?");
      expect(scoped.params).toEqual(["place-1", "itacare"]);
      executed.length = 0;
      for (const scope of [
        undefined,
        null,
        {},
        Object.create({ destinationId: "itacare" }),
        { destinationId: undefined },
        { destinationId: "" },
        { destinationId: "itacare' OR 1=1" },
      ]) {
        const reply = response();
        await runtime.handlePublic(
          { method: "GET", headers: {} },
          reply,
          url,
          scope,
        );
        expect(reply.statusCode).toBe(404);
      }
      expect(executed).toHaveLength(0);
      await runtime.handlePublic(
        { method: "GET", headers: {} },
        response(),
        url,
      );
      expect(executed[0].sql).not.toContain("AND destination_id = ?");
      expect(executed[0].params).toEqual(["place-1"]);
    } finally {
      await runtime.stop();
    }
  });
});

describe("Ticketing canonical ownership reads", () => {
  const lookups = [
    ["findTicketingBusinessOwner", ["business-a", "morro-de-sao-paulo"]],
    ["findTicketingPlaceOwner", ["place-a"]],
    ["findTicketingOfferOwner", ["offer-a"]],
    ["findTicketingProductOwner", ["product-a"]],
  ];

  async function ownershipFixture(options) {
    const context = fixture(options);
    onTestFinished(() => context.runtime.stop());
    expect(await context.runtime.start()).toBe(true);
    context.executed.length = 0;
    return context;
  }

  it("requires a ready runtime before every owner lookup", async () => {
    const { runtime, executed } = fixture();
    for (const state of ["not-started", "stopped"]) {
      if (state === "stopped") {
        expect(await runtime.start()).toBe(true);
        executed.length = 0;
        await runtime.stop();
      }
      for (const [method, args] of lookups) {
        await expect(runtime[method](...args)).rejects.toThrow(
          "PLACE_PLATFORM_UNAVAILABLE",
        );
      }
      expect(executed).toHaveLength(0);
    }
  });

  it("requires the exact Business and Destination membership without selecting a Place", async () => {
    const memberships = [
      { business_id: "business-a", destination_id: "morro-de-sao-paulo" },
      { business_id: "business-b", destination_id: "itacare" },
    ];
    const { runtime, executed } = await ownershipFixture({
      read: async (sql, params) => {
        if (!sql.includes("FROM business_entities b")) return undefined;
        return [
          memberships.filter(
            (row) =>
              row.business_id === params[0] && row.destination_id === params[1],
          ),
        ];
      },
    });
    await expect(
      runtime.findTicketingBusinessOwner("business-a", "morro-de-sao-paulo"),
    ).resolves.toEqual({
      businessId: "business-a",
      destinationId: "morro-de-sao-paulo",
    });
    for (const args of [
      ["business-a", "itacare"],
      ["business-missing", "morro-de-sao-paulo"],
    ]) {
      await expect(
        runtime.findTicketingBusinessOwner(...args),
      ).resolves.toBeNull();
    }
    expect(executed).toHaveLength(3);
    for (const { sql } of executed) {
      expect(sql).toContain(
        "INNER JOIN business_destinations d ON d.business_id = b.id",
      );
      expect(sql).toContain("WHERE b.id = ? AND d.destination_id = ?");
      expect(sql).not.toContain("business_places");
    }
  });

  it("reads the requested Place's scalar ownership instead of the first Place or editable JSON", async () => {
    const places = [
      {
        place_id: "place-a",
        business_id: "business-a",
        destination_id: "morro-de-sao-paulo",
      },
      {
        place_id: "place-b",
        business_id: "business-a",
        destination_id: "itacare",
        editable_place_json: {
          id: "place-a",
          businessId: "other",
          destinationId: "other",
        },
      },
    ];
    const { runtime, executed } = await ownershipFixture({
      read: async (sql, params) =>
        sql.includes("FROM business_places")
          ? [places.filter((row) => row.place_id === params[0])]
          : undefined,
    });
    await expect(runtime.findTicketingPlaceOwner("place-b")).resolves.toEqual({
      id: "place-b",
      businessId: "business-a",
      destinationId: "itacare",
    });
    await expect(
      runtime.findTicketingPlaceOwner("place-missing"),
    ).resolves.toBeNull();
    expect(executed).toHaveLength(2);
    expect(executed[0].params).toEqual(["place-b"]);
    expect(executed[0].sql).toContain("WHERE place_id = ?");
    expect(executed[0].sql).not.toContain("ORDER BY");
  });

  it.each([
    [null, null],
    [null, "itacare"],
    ["place-a", null],
    ["place-a", "itacare"],
  ])(
    "preserves optional Catalog ownership links (%s, %s)",
    async (placeId, destinationId) => {
      const row = {
        business_id: "business-a",
        place_id: placeId,
        destination_id: destinationId,
        product_id: "product-a",
        offer_id: "offer-a",
        created_at: "2026-11-02T00:00:00.000Z",
        updated_at: "2026-11-02T00:00:00.000Z",
        name: "Product",
        description: "",
        status: "active",
        tags_json: [],
        price_minor_units: 100,
        currency: "BRL",
        sales_starts_at: null,
        sales_ends_at: null,
        experience_starts_at: null,
        experience_ends_at: null,
        capacity: null,
      };
      const { runtime, executed } = await ownershipFixture({
        read: async (sql, params) => {
          if (sql.includes("FROM catalog_offers")) {
            return [params[0] === row.offer_id ? [row] : []];
          }
          if (sql.includes("FROM catalog_products")) {
            return [params[0] === row.product_id ? [row] : []];
          }
          return undefined;
        },
      });
      const offer = await runtime.findTicketingOfferOwner("offer-a");
      const product = await runtime.findTicketingProductOwner("product-a");
      const ownership = { businessId: "business-a", placeId, destinationId };
      expect(offer).toEqual({
        ...ownership,
        id: "offer-a",
        productId: "product-a",
      });
      expect(product).toEqual({ ...ownership, id: "product-a" });
      expect(executed.map(({ params }) => params)).toEqual([
        ["offer-a"],
        ["product-a"],
      ]);
      expect(
        executed.every(({ sql }) => sql.startsWith("SELECT * FROM catalog_")),
      ).toBe(true);
    },
  );

  it.each(lookups)(
    "distinguishes an absent owner from provider failure: %s",
    async (method, args) => {
      const providerError = new Error("OWNER_DATABASE_UNAVAILABLE");
      const read = vi.fn().mockResolvedValue([[]]);
      const { runtime } = await ownershipFixture({ read });
      await expect(runtime[method](...args)).resolves.toBeNull();
      read.mockRejectedValueOnce(providerError);
      await expect(runtime[method](...args)).rejects.toBe(providerError);
    },
  );

  it("never coerces, trims, truncates or strips identifiers into another owner", async () => {
    const { runtime, executed } = await ownershipFixture({
      read: async () => [[]],
    });
    for (const [method, args] of lookups) {
      for (const invalid of [
        undefined,
        null,
        123,
        "",
        " business-a",
        "business-a ",
        "a".repeat(161),
      ]) {
        await expect(
          runtime[method](invalid, ...args.slice(1)),
        ).rejects.toThrow("INVALID_");
      }
    }
    await expect(
      runtime.findTicketingBusinessOwner("business-a", " itacare"),
    ).rejects.toThrow("INVALID_DESTINATION_ID");
    expect(executed).toHaveLength(0);
    for (const [method, args] of lookups) {
      const exact = `<${args[0]}>`;
      await expect(
        runtime[method](exact, ...args.slice(1)),
      ).resolves.toBeNull();
      expect(executed.at(-1).params[0]).toBe(exact);
      expect(executed.at(-1).sql).not.toContain(exact);
    }
  });
});

describe("Contextual CMS owner bindings", () => {
  it("uses exact binary joins and selected identifiers, without reading the legacy first-place view", async () => {
    const h = fixture({
      read: async (sql, params) => {
        if (sql.includes("SELECT 1 AS present"))
          return [
            params.join("/") === "business-a/place-a/morro"
              ? [{ present: 1 }]
              : [],
          ];
        if (sql.includes("FROM business_entities b")) return [[]];
      },
    });
    await h.runtime.start();
    expect(
      await h.runtime.hasBusinessPlaceBinding("business-a", "place-a", "morro"),
    ).toBe(true);
    expect(
      await h.runtime.hasBusinessPlaceBinding("business-a", "place-b", "morro"),
    ).toBe(false);
    expect(
      await h.runtime.getCmsDetail("business-a", {
        placeId: "place-a",
        destinationId: "morro",
      }),
    ).toBeNull();
    const reads = h.executed.filter((x) => x.sql.includes("CAST(? AS BINARY)"));
    expect(reads).toHaveLength(3);
    expect(
      reads.every((x) => x.sql.includes("CAST(d.destination_id AS BINARY)")),
    ).toBe(true);
    expect(reads[2].params).toEqual(["business-a", "place-a", "morro"]);
    await expect(
      h.runtime.getCmsDetail("business-a", {
        placeId: "place-a",
        destinationId: "morro ",
      }),
    ).rejects.toThrow("INVALID_BUSINESS_PLACE_BINDING");
  });
});

describe("DATA-01 editable scope", () => {
  const imported = {
    source: "imported",
    externalProvider: "morro-digital",
    externalPlaceId: "fixture-source",
    latitude: -13.38,
    longitude: -38.91,
  };

  it.each(["placeId", "businessId", "destinationId"])(
    "rejects divergent %s",
    async (key) => {
      const h = capabilityFixture();
      await h.runtime.start();
      onTestFinished(() => h.runtime.stop());
      const revision = JSON.parse(h.row.editable_revision_json);
      h.row.editable_revision_json = JSON.stringify({
        ...revision,
        [key]: "fixture-other",
      });
      const before = { ...h.row };
      await expect(
        h.runtime.updateLocation(h.actor, h.row.business_id, imported),
      ).rejects.toThrow("PLACE_REPOSITORY_IDENTITY_DRIFT");
      expect(h.row).toEqual(before);
    },
  );

  it("keeps a consistent imported selection editable only", async () => {
    const h = capabilityFixture();
    await h.runtime.start();
    onTestFinished(() => h.runtime.stop());
    const published = h.row.published_place_json;
    const previous = h.row.editable_revision;
    await h.runtime.updateLocation(h.actor, h.row.business_id, imported);
    expect(JSON.parse(h.row.editable_place_json).location).toMatchObject(
      imported,
    );
    expect(h.row.editable_revision).toBe(previous + 1);
    expect(h.row.published_place_json).toBe(published);
  });
});

describe("public commerce action capabilities", () => {
  const capabilities = [
    "products",
    "offers",
    "tickets",
    "booking",
    "tourBooking",
    "transportBooking",
    "tableReservation",
  ];
  const project = (id, featureFlags) =>
    projectPublicDestination(
      {
        id,
        status: "active",
        center: { lat: 1, lng: 2 },
        modules: ["marketplace", "booking", "payments"],
        featureFlags,
      },
      { id, name: "Same name" },
    );

  async function check(id, destination, calls) {
    let reads = 0;
    let inventory = 0;
    const port = createActionPort(
      {
        async listActionContext(scope) {
          expect(scope.destinationId).toBe(id);
          reads++;
          const owner = {
            businessId: "business-a",
            placeId: "place-a",
            destinationId: id,
            status: "active",
          };
          return {
            products: [{ ...owner, id: "p", name: "Product" }],
            offers: [{ ...owner, id: "a", productId: "p" }],
            menus: [],
          };
        },
      },
      {
        async actionFactsForOffers() {
          inventory++;
          return [
            { offerId: "a", availableQuantity: 1, providerAvailable: true },
          ];
        },
      },
      destination,
    );
    const result = await port.resolvePublicActions({
      place: {
        id: "place-a",
        destinationId: id,
        categoryId: "attractions",
        description: "",
        location: { latitude: 1, longitude: 2 },
        contact: {},
        capabilities,
      },
      businessId: "business-a",
      media: {},
      locale: "pt",
      modules: { booking: true, payments: true },
    });
    expect(reads).toBe(1);
    expect(inventory).toBe(calls);
    if (!calls) {
      const actions = [result.primaryAction, ...result.secondaryActions];
      expect(actions.some((a) => a?.id === "tickets")).toBe(false);
    }
  }

  for (const id of ["ilheus", "third-0007", "morro-de-sao-paulo"]) {
    it(`keeps catalog reads independent of inventory for ${id}`, async () => {
      await check(id, project(id, { booking: false, payments: false }), 0);
    });
  }
  it("requires matching server identity and effective flags", async () => {
    await check("ilheus", null, 0);
    await check("ilheus", project("third-0007", {}), 0);
    await check("ilheus", project("ilheus", { booking: false }), 0);
    await check("ilheus", project("ilheus", { payments: false }), 0);
    await check("ilheus", project("ilheus", { marketplace: false }), 0);
    await check("third-0007", project("third-0007", {}), 1);
  });
});

it("keeps editorial detail without querying an inactive marketplace", async () => {
  for (const [id, marketplace] of [
    ["itacare", false],
    ["ilheus", false],
    ["morro-de-sao-paulo", true],
  ]) {
    const destination = projectPublicDestination(
      {
        id,
        status: "active",
        center: { lat: 1, lng: 2 },
        modules: ["map", "marketplace", "booking", "payments"],
        featureFlags: { marketplace, booking: false, payments: false },
      },
      { id, name: "Homônimo" },
    );
    const place = {
      id: "p",
      destinationId: id,
      categoryId: "attractions",
      description: "Editorial",
      location: { latitude: 1, longitude: 2 },
      contact: {},
      capabilities: ["products", "offers", "tickets", "booking", "menu"],
    };
    const product = {
      id: "product",
      placeId: place.id,
      businessId: "b",
      destinationId: id,
      status: "active",
    };
    const products = [product];
    const catalog = {
      getPublicCommerce: vi.fn(async () => ({
        products,
        offers: [],
        menu: null,
      })),
      listActionContext: vi.fn(async () => ({
        products,
        offers: [],
        menus: [],
      })),
    };
    const inventory = vi.fn();
    const ports = createPublicCommercePorts(
      catalog,
      { actionFactsForOffers: inventory },
      destination,
    );
    const commerce = await ports.commerce.getPublicCommerce(place, 2);
    const actions = await ports.actions.resolvePublicActions({
      place,
      businessId: "b",
      commerce,
      publishedRevision: 2,
      locale: "pt",
      media: {},
    });
    const ids = [actions.primaryAction, ...actions.secondaryActions].map(
      (action) => action?.id,
    );
    expect(ids).toContain("info");
    expect(ids.includes("products")).toBe(marketplace);
    expect(commerce.products).toEqual(marketplace ? products : []);
    expect(catalog.getPublicCommerce).toHaveBeenCalledTimes(
      Number(marketplace),
    );
    expect(catalog.listActionContext).toHaveBeenCalledTimes(
      Number(marketplace),
    );
    expect(inventory).not.toHaveBeenCalled();
  }
});

it("keeps published menu actions independent of marketplace and inventory", async () => {
  for (const [id, marketplace] of [
    ["itacare", false],
    ["ilheus", false],
    ["morro-de-sao-paulo", true],
  ]) {
    const destination = projectPublicDestination(
      {
        id,
        status: "active",
        center: { lat: 1, lng: 2 },
        modules: ["map", "marketplace", "booking", "payments"],
        featureFlags: { marketplace, booking: false, payments: false },
      },
      { id, name: "Homônimo" },
    );
    const place = {
      id: "p",
      businessId: "b",
      destinationId: id,
      categoryId: "restaurants",
      description: "Editorial",
      location: { latitude: 1, longitude: 2 },
      contact: {},
      capabilities: {
        enabled: ["menu", "products", "offers", "tickets", "booking"],
      },
    };
    const own = {
      businessId: "b",
      placeId: "p",
      status: "active",
      destinationId: id,
    };
    let reads = 0;
    let inventory = 0;
    const catalog = createCatalogRuntime({
      async execute(sql) {
        reads++;
        expect(sql.includes("JSON_OBJECT(")).toBe(!marketplace);
        return [
          [
            {
              catalog_json: {
                menus: [{ ...own, id: "menu-a" }],
                products: [{ ...own, id: "product-a" }],
                offers: [{ ...own, id: "offer-a", productId: "product-a" }],
              },
            },
          ],
        ];
      },
    });
    for (const projection of [
      null,
      { ...destination, id: "foreign" },
      destination,
    ]) {
      const ports = createPublicCommercePorts(
        catalog,
        {
          async actionFactsForOffers() {
            inventory++;
            return [];
          },
        },
        projection,
      );
      const commerce = await ports.commerce.getPublicCommerce(place, 3);
      const actions = await ports.actions.resolvePublicActions({
        place: { ...place, capabilities: place.capabilities.enabled },
        businessId: "b",
        publishedRevision: 3,
        commerce,
        media: {},
        locale: "pt",
      });
      const ids = [actions.primaryAction, ...actions.secondaryActions].map(
        (a) => a?.id,
      );
      const allowed = projection === destination;
      expect(commerce.menu?.id).toBe(allowed ? "menu-a" : undefined);
      expect(ids.includes("menu")).toBe(allowed);
      expect(ids.includes("info")).toBe(true);
      expect(ids.includes("tickets") || ids.includes("booking")).toBe(false);
      expect(commerce.offers.length).toBe(Number(allowed && marketplace));
      expect(commerce.products.length).toBe(Number(allowed && marketplace));
      expect(reads).toBe(allowed ? 2 : 0);
    }
    expect(inventory).toBe(0);
  }
});

function outcomeFixture() {
  const columns = osmLinkOutcomeExpansion
    .split("\n")
    .filter((line) => line.includes(" NOT NULL"))
    .map((line) => {
      const [name, ...type] = line
        .replace(/ NOT NULL,?$/u, "")
        .replace(/ CHARACTER SET [a-z0-9]+ COLLATE /u, " ")
        .split(" ");
      return { name, spec: type.join(" ") };
    });
  const receipts = [];
  return {
    receipts,
    columns,
    async query(sql, params) {
      if (sql.includes("AS link_ready")) return [[{ link_ready: 1 }]];
      if (sql.includes("AS spec")) return [columns];
      if (sql.includes("FROM business_place_osm_link_outcomes"))
        return [receipts.filter((row) => row.operation_sha256 === params[0])];
      return [[{ column_name: "profile_json" }]];
    },
    receipt(params) {
      expect(params).toHaveLength(columns.length);
      return {
        ...Object.fromEntries(columns.map(({ name }, i) => [name, params[i]])),
        utc: params[12].replace(" ", "T") + "Z",
      };
    },
  };
}
describe("verified OSM place linkage", () => {
  const trustedScope = { destinationId: "ilheus" };
  const key = {
    ...trustedScope,
    provider: "openstreetmap",
    sourceReference: "osm:node:900000000000001",
    locale: "pt-br",
    documentId: "fixture-doc",
    editorialRevision: 2,
    osmVersion: 5,
  };
  const request = {
    ...key,
    businessId: "shop",
    placeId: "unit",
    expectedRevision: 3,
    mode: "revoke",
  };
  it("never promotes an external location field, body role or legacy mapping to authority", async () => {
    const pool = {
      query: async () => [[{ link_ready: 1 }]],
      execute: vi.fn().mockResolvedValue([[]]),
      getConnection: vi.fn(),
    };
    const port = createOsmPlaceLinks({ pool, trustedScope });
    expect(
      await port.resolve({
        ...key,
        externalProvider: "openstreetmap",
        externalPlaceId: key.sourceReference,
      }),
    ).toBeNull();
    expect(pool.execute.mock.calls[0][0]).not.toMatch(
      /legacy|externalProvider/u,
    );
    await expect(
      port.change({ ...request, role: "PLATFORM_OWNER", stepUp: "confirmed" }),
    ).rejects.toThrow("OSM_LINK_FORBIDDEN");
    expect(pool.getConnection).not.toHaveBeenCalled();
  });
  it.each([
    { destinationId: "itacare" },
    { provider: "legacy" },
    { sourceReference: "osm:way:1" },
    { sourceReference: "osm:node:012" },
  ])("rejects invalid source scope before SQL %o", async (delta) => {
    const pool = { execute: vi.fn(), getConnection: vi.fn() };
    const port = createOsmPlaceLinks({ pool, trustedScope, owner: {} });
    expect(await port.resolve({ ...key, ...delta })).toBeNull();
    await expect(port.change({ ...request, ...delta })).rejects.toThrow(
      "OSM_LINK_INVALID",
    );
    expect(pool.execute).not.toHaveBeenCalled();
    expect(pool.getConnection).not.toHaveBeenCalled();
  });
  function revokeFixture() {
    const { actor } = capabilityFixture();
    const step = {
      stepUpId: "fixture",
      issuedAt: actor.issuedAt,
      expiresAt: actor.issuedAt + 600,
      method: "password",
    };
    const owner = {
      actor,
      request: {},
      authApi: {
        resolveSession: async () => actor,
        authorizeMutation: () => ({ allowed: true }),
      },
      delegated: () => false,
      stepUpContext: () => step,
      auditStore: { durability: () => "mysql-append-only" },
      audit: vi.fn().mockResolvedValue(true),

      operation: "a".repeat(64),
      reason: "Synthetic verification",
    };
    const row = {
      place_id: request.placeId,
      business_id: request.businessId,
      destination_id: request.destinationId,
      osm_link_revision: 3,
      osm_provider: key.provider,
      osm_reference: key.sourceReference,
      osm_link_proof: {
        ...key,
        placeId: request.placeId,
        businessId: request.businessId,
        active: true,
        revision: 2,
        publishedRevision: 1,
        publishedRevisionId: "unit:r1",
      },
    };
    const outcomes = outcomeFixture();
    const conn = {
      query: outcomes.query,
      outcomes,
      insert: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
      beginTransaction: vi.fn(),
      execute: vi.fn().mockImplementation(async (sql, params) => {
        if (sql.includes("FOR UPDATE")) return [[row]];
        if (sql.includes("INSERT INTO business_place_osm_link_outcomes"))
          return conn.insert(params);
        expect(sql).toContain("UPDATE business_places");
        return [{ affectedRows: 1 }];
      }),
      rollback: vi.fn(),
      commit: vi.fn(),
      release: vi.fn(),
    };
    return {
      owner,
      row,
      conn,
      port: createOsmPlaceLinks({
        trustedScope,
        owner,
        pool: { getConnection: async () => conn },
      }),
    };
  }
  it.each([
    { expectedRevision: 2 },
    { documentId: "other" },
    { locale: "en-us" },
    { sourceReference: "osm:node:1" },
  ])("rolls back stale CAS or changed immutable source %o", async (delta) => {
    const { port, conn } = revokeFixture();
    await expect(port.change({ ...request, ...delta })).rejects.toThrow(
      "OSM_LINK_CONFLICT",
    );
    expect(conn.execute).toHaveBeenCalledTimes(1);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
  it.each(["session", "delegation", "csrf", "step", "audit"])(
    "fails closed on %s even for revocation",
    async (cause) => {
      const { port, conn, owner } = revokeFixture();
      if (cause === "session") owner.authApi.resolveSession = async () => null;
      if (cause === "delegation") owner.delegated = () => true;
      if (cause === "csrf")
        owner.authApi.authorizeMutation = () => ({ allowed: false });
      if (cause === "step") owner.stepUpContext = () => null;
      if (cause === "audit") owner.audit.mockResolvedValue(false);
      await expect(port.change(request)).rejects.toThrow("OSM_LINK_FORBIDDEN");
      expect(conn.execute).toHaveBeenCalledTimes(1);
      expect(conn.rollback).toHaveBeenCalledTimes(1);
      expect(conn.commit).not.toHaveBeenCalled();
    },
  );
  it.each(["place_id", "business_id", "destination_id"])(
    "rejects a padded row %s on revoke",
    async (field) => {
      const { row, conn, port } = revokeFixture();
      row[field] += " ";
      await expect(port.change(request)).rejects.toThrow("OSM_LINK_CONFLICT");
      expect(conn.rollback).toHaveBeenCalledOnce();
      expect(conn.commit).not.toHaveBeenCalled();
    },
  );
  it("rolls back a failed transactional outcome", async () => {
    const { port, conn } = revokeFixture();
    conn.insert.mockResolvedValue([{ affectedRows: 0 }]);
    await expect(port.change(request)).rejects.toThrow(
      "OSM_LINK_AUDIT_UNAVAILABLE",
    );
    expect(conn.rollback).toHaveBeenCalledOnce();
    expect(conn.commit).not.toHaveBeenCalled();
  });
  it("refuses to mutate without a mandatory reason", async () => {
    const { port, owner, conn } = revokeFixture();
    owner.reason = "";
    await expect(port.change(request)).rejects.toThrow("OSM_LINK_FORBIDDEN");
    expect(conn.commit).not.toHaveBeenCalled();
  });
  it("revokes even after source withdrawal and keeps an immutable tombstone", async () => {
    const { port, conn, owner } = revokeFixture();
    expect(await port.change(request)).toBe(4);
    expect(owner.audit).toHaveBeenCalledOnce();
    const [sql, params] = conn.execute.mock.calls[1];
    expect(sql).toContain("osm_link_revision=osm_link_revision+1");
    expect(JSON.parse(params[2])).toMatchObject({ ...key, active: false });
    expect(conn.commit).toHaveBeenCalledOnce();
  });
  it("rejects missing schema on write, and falls back without a map identity", async () => {
    const { port, conn } = revokeFixture();
    conn.query = async () => [[{ link_ready: 0 }]];
    await expect(port.change(request)).rejects.toThrow(
      "OSM_LINK_SCHEMA_UNAVAILABLE",
    );
    expect(conn.commit).not.toHaveBeenCalled();
    const reader = createOsmPlaceLinks({
      trustedScope,
      pool: { query: conn.query },
    });
    expect(await reader.resolve(key)).toBeNull();
  });
  it("reauthorizes after the attempt and before committing the outcome", async () => {
    const { owner, port, conn } = revokeFixture();
    conn.insert.mockImplementation(async () => {
      owner.actor.expiresAt = 1;
      return [{ affectedRows: 1 }];
    });
    await expect(port.change(request)).rejects.toThrow("OSM_LINK_FORBIDDEN");
    expect(conn.rollback).toHaveBeenCalledOnce();
    expect(conn.commit).not.toHaveBeenCalled();
  });
  it("does not retry a commit whose response was lost", async () => {
    const { port, conn } = revokeFixture();
    conn.commit.mockRejectedValue(new Error("lost"));
    conn.destroy = vi.fn();
    await expect(port.change(request)).rejects.toThrow(
      "OSM_LINK_COMMIT_UNKNOWN",
    );
    expect(conn.destroy).toHaveBeenCalledOnce();
    expect(conn.rollback).not.toHaveBeenCalled();
    expect(conn.release).not.toHaveBeenCalled();
  });
  it("reads bounded historical capabilities independently of current owner policy", async () => {
    const { port, conn, owner, row } = revokeFixture();
    expect(await port.change(request)).toBe(4);
    const receipt = conn.outcomes.receipt(conn.insert.mock.calls[0][0]);
    conn.outcomes.receipts.push(receipt);
    owner.readbackOnly = true;
    row.osm_link_revision = 4;
    const entry = JSON.parse(receipt.entry_json);
    const store = (actorCapabilities) => {
      receipt.entry_json = JSON.stringify({ ...entry, actorCapabilities });
    };
    store(["audit.read", "former.manage"]);
    expect(await port.change(request)).toBe(4);
    for (const invalid of [
      null,
      [],
      ["x".repeat(97)],
      ["audit.read", "audit.read"],
      ["bad value"],
      [false],
      Array(129).fill("a.b"),
    ]) {
      store(invalid);
      await expect(port.change(request)).rejects.toThrow(
        "OSM_LINK_AUDIT_UNAVAILABLE",
      );
    }
    expect(conn.commit).toHaveBeenCalledOnce();
  });
  it("reads back an exact committed operation only and never replays stale writes", async () => {
    const { port, conn, owner, row } = revokeFixture();
    expect(await port.change(request)).toBe(4);
    const receipt = conn.outcomes.receipt(conn.insert.mock.calls[0][0]);
    conn.outcomes.receipts.push(receipt);
    conn.execute.mockClear();
    owner.readbackOnly = true;
    row.osm_link_revision = 5;
    expect(await port.change(request)).toBe(4);
    expect(conn.execute).toHaveBeenCalledOnce();
    expect(conn.insert).toHaveBeenCalledOnce();
    expect(conn.commit).toHaveBeenCalledOnce();
    for (const delta of [
      { reason: "Different reason" },
      { actor_subject: "other" },
      { place_id: "other" },
      { destination_id: "other" },
      { business_id: "other" },
      { operation_sha256: "b".repeat(64) },
    ]) {
      conn.outcomes.receipts[0] = { ...receipt, ...delta };
      await expect(port.change(request)).rejects.toThrow(
        /OSM_LINK_(AUDIT_UNAVAILABLE|CONFLICT)/u,
      );
    }
    conn.outcomes.receipts[0] = receipt;
    const entry = JSON.parse(receipt.entry_json);
    receipt.entry_json = JSON.stringify({
      ...entry,
      requestId: "not permitted",
    });
    await expect(port.change(request)).rejects.toThrow(
      "OSM_LINK_AUDIT_UNAVAILABLE",
    );
    receipt.entry_json = JSON.stringify(entry);
    owner.actor.subject = "other";
    await expect(port.change(request)).rejects.toThrow("OSM_LINK_CONFLICT");
    owner.actor.expiresAt = 1;
    await expect(port.change(request)).rejects.toThrow("OSM_LINK_FORBIDDEN");
    expect(conn.insert).toHaveBeenCalledOnce();
    const stale = revokeFixture();
    stale.owner.readbackOnly = true;
    await expect(stale.port.change(request)).rejects.toThrow(
      "OSM_LINK_CONFLICT",
    );
    expect(stale.conn.execute).toHaveBeenCalledOnce();
  });
});

describe("scoped OSM admin integration", () => {
  const base = {
    destinationId: "ilheus",
    placeId: "unit",
    businessId: "shop",
    documentId: "doc-1",
    mode: "verify",
    locale: "pt-br",
    sourceReference: "osm:node:900000000000001",
    expectedRevision: 0,
    publishedRevision: 16,
    publishedRevisionId: "unit:r16",
    editorialRevision: 1,
    osmVersion: 7,
    reason: "Synthetic editorial review",
  };

  async function client(businesses, scenario) {
    const { actor } = capabilityFixture();
    const entries = [],
      seen = new Map();
    const api = createAdminApi({
      platformOperations: { healthSnapshot: vi.fn(), emit: vi.fn() },
      domainAdapters: {
        businesses:
          scenario === "no-writer"
            ? { ...businesses, changeOsmLink: undefined }
            : scenario === "no-reader"
              ? { ...businesses, listOsmLinkOutcomes: undefined }
              : businesses,
      },
      getEnvironmentValue: (k) => (k.endsWith("_SECRET") ? "x".repeat(64) : ""),
      authApi: {
        resolveSession: async () => actor,
        consumeAdminMutationAttempt: async () => true,
        authorizeMutation: () => ({ allowed: true }),
        reauthenticate: (_, password) => password === "synthetic",
        async claimAdminMutationReplay(_, key, fingerprint) {
          if (seen.has(key))
            return seen.get(key) === fingerprint ? "replay" : "conflict";
          seen.set(key, fingerprint);
          return "claimed";
        },
        listConfiguredUsers: vi.fn(),
        findConfiguredUser: vi.fn(),
        listAdminUsers: vi.fn(),
        findAdminUser: vi.fn(),
        updateUserStatus: vi.fn(),
        updateUserRole: vi.fn(),
        listUserSessions: vi.fn(),
        revokeUserSession: vi.fn(),
      },
      auditStore: {
        durability: () =>
          scenario === "no-attempt" ? "memory" : "mysql-append-only",
        async append(entry) {
          entries.push(entry);
          if (
            entry.result === "attempt" &&
            entry.action === "control-center.places.osm-link"
          ) {
            if (scenario === "reject-attempt") throw new Error("unavailable");
            if (scenario === "revoked") actor.expiresAt = 1;
          }
        },
      },
      osmLinkRuntime: {
        argv: [
          "node",
          "/app/apps/morro-digital-platform/tooling/dev-server.mjs",
        ],
        env: {
          RENDER: "true",
          IS_PULL_REQUEST: "false",
          RENDER_SERVICE_ID: "srv-da4hb6c9v7es7386ttt0",
          RENDER_EXTERNAL_HOSTNAME: "morro-digital-v2-staging.onrender.com",
          RENDER_SERVICE_TYPE: "web",
          RENDER_SERVICE_NAME: "morro-digital-v2-staging",
          OSM_LINK_WRITES_ENABLED: scenario === "writer-off" ? "false" : "true",
        },
      },
    });
    let cookie = "",
      i = 0;
    async function send(
      body,
      key = "synthetic-" + ++i,
      target = "businesses/osm-link",
      method = "POST",
    ) {
      const response = {
        headers: new Map(),
        setHeader(name, value) {
          this.headers.set(name.toLowerCase(), value);
        },
        end(data) {
          this.body = data;
        },
      };
      const url = new URL("http://localhost/api/admin/v1/" + target);
      await api.handle(
        {
          method,
          headers: {
            ...(method === "GET" ? { "x-cc-osm-link": "inspect" } : {}),
            cookie,
            "idempotency-key": key,
            "content-type": "application/json",
          },
          async *[Symbol.asyncIterator]() {
            yield JSON.stringify(body);
          },
        },
        response,
        url,
      );
      return response;
    }
    const step = await send({ password: "synthetic" }, undefined, "step-up");
    cookie = step.headers.get("set-cookie").split(";")[0];
    if (scenario === "no-step") cookie = "";
    if (scenario === "non-owner") actor.role = "PLATFORM_ADMIN";
    return {
      entries,
      send,
      inspect: (id = "ilheus", unit = "unit") =>
        send(
          null,
          undefined,
          "businesses/shop/cms?placeId=" + unit + "&destinationId=" + id,
          "GET",
        ),
    };
  }
  async function chain(
    destinationId,
    scenario = "ok",
    rawLocale = base.locale,
  ) {
    const selection = {
      ...base,
      destinationId,
      locale: rawLocale.toLowerCase(),
    };
    const {
      placeId,
      businessId,
      locale,
      sourceReference,
      documentId,
      osmVersion,
    } = selection;
    const destination = {
      id: destinationId,
      center: { latitude: 1, longitude: 2 },
      radiusMeters: 3000,
      modules: {
        map: true,
        marketplace: false,
        booking: false,
        payments: false,
      },
    };
    const location = { latitude: 1.001, longitude: 2.001 },
      categoryId = "restaurants";
    const place = {
      id: placeId,
      businessId,
      destinationId,
      categoryId,
      location,
      visibility: "public",
      name: "Public fixture",
      slug: "fixture",
      subcategoryIds: [],
      amenities: [],
      tags: [],
      capabilities: { enabled: [] },
    };
    const revision = JSON.stringify({ ...place, placeId });
    const row = {
      place_id: placeId,
      business_id: businessId,
      destination_id: destinationId,
      publication_state: "published",
      editable_revision: 17,
      editable_place_json: JSON.stringify(place),
      osm_provider: null,
      osm_reference: null,
      editable_revision_id: "unit:r17",
      editable_revision_json: revision,
      published_revision: 16,
      published_revision_id: "unit:r16",
      published_place_json: JSON.stringify(place),
      published_revision_json: revision,
      osm_link_revision: 0,
      osm_link_proof: null,
      updated_at: new Date(),
      updated_by: "fixture",
    };
    // The content reader and evidence verifier are real. The node and both pools are local fixtures.
    const id = Number(sourceReference.split(":").pop());
    const hash = (value) => createHash("sha256").update(value).digest("hex");
    const rawSha256 = hash("synthetic fixture only");
    const sample = {
      status: 200,
      rawSha256,
      credit: "© OpenStreetMap contributors",
      license: "ODbL-1.0",
      attribution: "https://www.openstreetmap.org/copyright",
      url: "https://api.openstreetmap.org/api/0.6/node/" + id + "/7.json",
      node: {
        type: "node",
        id,
        version: osmVersion,
        timestamp: "2024-01-01T00:00:00Z",
        lat: 1.001,
        lon: 2.001,
        tags: { name: "Synthetic only", amenity: "restaurant" },
      },
    };
    const file = JSON.stringify(sample) + "\n",
      directory = await mkdtemp(join(tmpdir(), "osm-test-"));
    onTestFinished(async () => {
      await unlink(join(directory, id + ".json"));
      await rmdir(directory);
      vi.doUnmock("@touristic/content-server");
    });
    await writeFile(join(directory, id + ".json"), file, { mode: 0o600 });
    const publishedAt = "2025-01-02T00:00:00.000Z",
      expectedUpdatedAt = "2025-01-01T00:00:00.000Z";
    const binding = {
      documentId,
      destinationId,
      locale: rawLocale,
      sourceReference,
      revision: 1,
      osmVersion,
      rawSha256,
      fileSha256: hash(file),
      expectedStatus: "draft",
      expectedUpdatedAt,
      publishedAt,
    };
    const receipt = {
      ...binding,
      ...location,
      category: categoryId,
      role: "representative",
      reviewedStatus: "draft",
      reviewedUpdatedAt: expectedUpdatedAt,
      reviewerSubject: "synthetic",
      reviewerRole: "PLATFORM_OWNER",
    };
    const doc = {
      id: documentId,
      destination_id: destinationId,
      kind: "place",
      status: "published",
      locale: rawLocale,
      source_reference: sourceReference,
      version: 1,
      fields_json: JSON.stringify({
        title: "Synthetic only",
        osmVersion,
        osmLatitude: location.latitude,
        osmLongitude: location.longitude,
        osmGeoReceipt: JSON.stringify(receipt),
      }),
      created_at: new Date(expectedUpdatedAt),
      updated_at: new Date(publishedAt),
      published_at: new Date(publishedAt),
      archived_at: null,
      scheduled_for: null,
    };
    const reads = { editorial: 0, fences: 0, unavailable: false, siblings: [] };
    vi.doMock("@touristic/content-server", async (original) => ({
      ...(await original()),
      applyContentM156Schema: async () => {},
      createContentPool: () => ({
        execute: async (_sql, params) => {
          reads.editorial++;
          return params[0] === destinationId && params[1] === locale
            ? [[doc]]
            : [[]];
        },
        end: async () => {},
      }),
    }));
    const contentRuntime = createContentAdminRuntime({
      getEnvironmentValue: (k) =>
        k === "CONTENT_DATABASE_URL" ? "synthetic-only" : "",
      resolveEditorialSource: async (key) =>
        key.destinationId === destinationId && key.locale === locale
          ? { directory, bindings: [binding] }
          : null,
    });
    expect(await contentRuntime.start()).toBe(true);
    const outcomes = [];
    const release = vi.fn(),
      destroy = vi.fn();
    let writes = 0;
    const {
      query: originalQuery,
      receipts,
      receipt: toReceipt,
    } = outcomeFixture();
    const query = (sql, params) =>
      scenario === "bad-outcome" && sql.includes("AS spec")
        ? Promise.resolve([[]])
        : originalQuery(sql, params);
    const pool = {
      query: async (sql) => {
        if (sql.includes("AS link_ready") && reads.unavailable)
          throw new Error("not available");
        return query(sql);
      },
      execute: async (sql, params) => {
        if (sql.includes("FROM business_entities b INNER JOIN business_places"))
          return [[structuredClone(row)]];
        if (sql.includes("published_latitude BETWEEN"))
          return [structuredClone([row, ...reads.siblings])];
        if (!sql.includes("JOIN business_entities b")) return [[]];
        if (sql.includes("p.place_id IN")) reads.fences++;
        expect(sql.match(/\?/gu)).toHaveLength(params.length);
        const current = structuredClone(row);
        if (
          scenario === "revoked-on-read" &&
          (sql.includes("p.osm_link_revision = ?") ||
            sql.includes("p.place_id IN"))
        )
          current.osm_link_revision++;
        return [[current]];
      },
      getConnection: async () => {
        let update, outcome;
        return {
          query,
          beginTransaction: async () => {},
          release,
          destroy,
          rollback: async () => {},
          async execute(sql, params) {
            expect(sql.match(/\?/gu)).toHaveLength(params.length);
            if (sql.includes("FOR UPDATE")) {
              expect(sql).toContain("CAST(p.business_id AS BINARY)");
              return [[structuredClone(row)]];
            }
            if (sql.includes("INSERT INTO business_place_osm_link_outcomes")) {
              outcome = toReceipt(params);
              return [{ affectedRows: Number(scenario !== "reject-outcome") }];
            }
            if (!sql.includes("UPDATE business_places"))
              throw new Error("unexpected write");
            update = params;
            return [{ affectedRows: 1 }];
          },
          async commit() {
            if (update) {
              writes++;
              row.osm_link_revision++;
              [row.osm_provider, row.osm_reference, row.osm_link_proof] =
                update;
            }
            receipts.push(outcome);
            outcomes.push(JSON.parse(outcome.entry_json));
            if (update && scenario === "lost-ack")
              throw new Error("synthetic lost acknowledgement");
          },
        };
      },
    };
    const resolveScopedDestination = async (id) =>
      id === destinationId ? destination : null;
    const placePlatformRuntime = createPlacePlatformRuntime({
      osmLinkReader: contentRuntime.osmLinkReader,
      poolFactory: () => pool,
      getEnvironmentValue: (k) =>
        k === "BUSINESS_DATABASE_URL" ? "synthetic-only" : "",
      resolveScopedDestination,
    });
    expect(await placePlatformRuntime.start()).toBe(true);
    const { businesses } = createAdminDomainAdapters({
      businessApi: { handle() {} },
      authApi: { withDelegatedSession() {} },
      placePlatformRuntime,
      contentRuntime,
      portalReadAuthority: {
        authorizeCmsPlaceRead: async () => true,
        authorizeCmsPlaceTabs: async () =>
          scenario === "no-tab" ? ["overview"] : ["publication"],
      },
    });
    const reader = createOsmPlaceLinks({
      pool,
      trustedScope: { destinationId },
      content: contentRuntime.osmLinkReader,
      resolveEditorialSource:
        contentRuntime.osmLinkReader.resolveEditorialSource,
      resolveDestination: async () => ({
        source: "destination-owner",
        destination,
      }),
    });
    const read = (delta = {}) =>
      reader.resolve({
        destinationId,
        provider: "openstreetmap",
        sourceReference,
        ...delta,
      });
    return {
      ...(await client(businesses, scenario)),
      release,
      destroy,
      reads,
      async map() {
        const response = {
          headers: {},
          setHeader(key, value) {
            this.headers[key.toLowerCase()] = value;
          },
          end(body) {
            this.body = body;
          },
        };
        await placePlatformRuntime.handlePublic(
          { method: "GET", headers: {} },
          response,
          new URL(
            "http://localhost/api/places/v1/map?destinationId=" +
              destinationId +
              "&bbox=1,-1,3,2&zoom=13&locale=en-us",
          ),
          { destinationId },
        );
        expect(response.statusCode, response.body).toBe(200);
        return { ...JSON.parse(response.body), headers: response.headers };
      },
      selection,
      read,
      outcomes,
      row,
      doc,
      destination,
      writes: () => writes,
    };
  }
  function revokePayload(selection) {
    const body = { ...selection, mode: "revoke" };
    for (const field of [
      "publishedRevision",
      "publishedRevisionId",
      "osmVersion",
      "editorialRevision",
    ])
      delete body[field];
    return body;
  }
  it("releases once on successful verify, unchanged, replay and revoke", async () => {
    const { send, selection, release, destroy } = await chain("itacare");
    const same = { ...selection, expectedRevision: 1 };
    for (const [body, operation] of [
      [selection, "verify-1"],
      [same, "unchanged-1"],
      [same, "unchanged-1"],
      [revokePayload(same), "revoke-1"],
    ]) {
      release.mockClear();
      expect((await send(body, operation)).statusCode).toBe(200);
      expect(release).toHaveBeenCalledOnce();
      expect(destroy).not.toHaveBeenCalled();
    }
  });
  it.each(["ilheus", "itacare", "morro-de-sao-paulo"])(
    "B4 owner reads exact pins and tombstone, same-key replay never writes twice in %s",
    async (id) => {
      const { inspect, send, selection, row, writes } = await chain(id);
      const read = async () => {
        const r = await inspect(id);
        expect(r.statusCode, r.body).toBe(200);
        expect(r.headers.get("cache-control")).toContain("no-store");
        expect(r.body).not.toMatch(
          /rawSha|operation|reviewer|updatedBy|fileSha|editable|reason|secret/iu,
        );
        return JSON.parse(r.body).osmLink;
      };
      expect(await read()).toMatchObject({
        writable: true,
        linkRevision: 0,
        binding: null,
        published: {
          publishedRevision: 16,
          publishedRevisionId: "unit:r16",
          category: "restaurants",
        },
      });
      for (let i = 0; i < 2; i++)
        expect((await send(selection, "verify-fixture")).statusCode).toBe(200);
      expect(writes()).toBe(1);
      row.publication_state = "review";
      const { binding, published } = await read();
      expect(published.publishedRevision).toBe(16);
      expect(binding).toEqual({
        active: true,
        locale: selection.locale,
        documentId: selection.documentId,
        sourceReference: selection.sourceReference,
        osmVersion: 7,
        editorialRevision: 1,
        publishedRevision: 16,
        publishedRevisionId: "unit:r16",
      });
      expect((await send(selection, "stale-key")).statusCode).toBe(409);
      row.publication_state = "suspended";
      expect((await read()).published).toBeNull();
      const revoke = revokePayload({ ...selection, expectedRevision: 1 });
      expect((await send(revoke)).statusCode).toBe(200);
      expect(await read()).toMatchObject({
        linkRevision: 2,
        binding: { ...binding, active: false },
      });
      expect(writes()).toBe(2);
    },
  );
  it.each(["no-step", "non-owner", "no-tab"])(
    "B4 denies %s",
    async (scenario) => {
      const { inspect, writes } = await chain("ilheus", scenario);
      expect((await inspect()).statusCode).toBe(403);
      expect(writes()).toBe(0);
    },
  );
  it.each(["pt-BR", "en-US"])(
    "B4 keeps the %s proof exact while storing the lower-case link",
    async (rawLocale) => {
      const { inspect, send, selection, doc, writes } = await chain(
        "ilheus",
        "ok",
        rawLocale,
      );
      expect((await send(selection)).statusCode).toBe(200);
      const { binding } = JSON.parse((await inspect()).body).osmLink;
      expect(binding.locale).toBe(rawLocale.toLowerCase());
      expect(doc.locale).toBe(rawLocale);
      doc.locale = rawLocale.toLowerCase();
      expect(
        (await send({ ...selection, expectedRevision: 1 })).statusCode,
      ).toBe(409);
      expect(writes()).toBe(1);
    },
  );
  it.each(["no-attempt", "no-reader", "writer-off"])(
    "B4 remains read only with %s",
    async (scenario) => {
      const { inspect, send, selection, writes } = await chain(
        "ilheus",
        scenario,
      );
      const view = await inspect();
      expect(view.statusCode).toBe(200);
      expect(JSON.parse(view.body).osmLink.writable).toBe(false);
      expect((await send(selection)).statusCode).toBe(503);
      expect(writes()).toBe(0);
    },
  );
  it("B4 denies missing Business outcome schema on the same pool", async () => {
    const { inspect, send, selection, writes } = await chain(
      "ilheus",
      "bad-outcome",
    );
    expect((await inspect()).statusCode).toBe(503);
    expect((await send(selection)).statusCode).toBe(503);
    expect(writes()).toBe(0);
  });
  it("B4 never infers CAS zero for missing schema, malformed or foreign pins, or enables a missing writer", async () => {
    const { inspect, writes, send, selection, row, reads } = await chain(
      "ilheus",
      "no-writer",
    );
    expect(JSON.parse((await inspect()).body).osmLink.writable).toBe(false);
    expect((await send(selection)).statusCode).toBe(503);
    expect((await inspect("itacare")).statusCode).toBe(409);
    expect((await inspect("ilheus", "other")).statusCode).toBe(409);
    reads.unavailable = true;
    expect((await inspect()).statusCode).toBe(503);
    reads.unavailable = false;
    row.osm_link_revision = 1;
    expect((await inspect()).statusCode).toBe(503);
    expect(writes()).toBe(0);
  });
  it.each(["morro-de-sao-paulo", "itacare", "ilheus"])(
    "B3 pins %s by the published snapshot even during review with marketplace off",
    async (id) => {
      const { send, selection, map, row, writes, reads } = await chain(id);
      expect((await send(selection, "verify-map")).statusCode).toBe(200);
      expect(reads.editorial).toBe(1); // The synthetic setup verifies the link first.
      reads.editorial = 0;
      const expected = {
        destinationId: id,
        provider: "openstreetmap",
        sourceReference: selection.sourceReference,
        osmVersion: 7,
        publishedRevision: 16,
        linkRevision: 1,
        alias: "Synthetic only",
      };
      for (const state of ["published", "draft", "review"]) {
        row.publication_state = state;
        const page = await map();
        expect(page.items[0]?.osmIdentity).toEqual(expected);
        expect(page.headers["cache-control"]).toBe("no-store");
        expect(JSON.stringify(page)).not.toMatch(
          /fileSha256|rawSha256|verify-map|businessId|booking|payments|operation/u,
        );
      }
      expect(reads).toMatchObject({ editorial: 3, fences: 3 });
      for (const state of ["archived", "suspended"]) {
        row.publication_state = state;
        expect((await map()).items).toEqual([]);
      }
      expect(writes()).toBe(1);
    },
  );
  it("B3 shares one locale read across the page and never links stale, foreign, unproven or absent records", async () => {
    const { send, selection, map, row, writes, reads, doc } =
      await chain("itacare");
    expect((await send(selection, "verify-map")).statusCode).toBe(200);
    expect(reads.editorial).toBe(1); // The synthetic setup verifies the link first.
    reads.editorial = 0;
    const saved = structuredClone(row);
    const pin = JSON.parse(row.osm_link_proof);
    const ref = "osm:node:900000000000003";
    reads.siblings.push({
      ...row,
      place_id: "other",
      osm_reference: ref,
      osm_link_proof: JSON.stringify({ ...pin, sourceReference: ref }),
      published_place_json: JSON.stringify({
        ...JSON.parse(row.published_place_json),
        id: "other",
      }),
    });
    expect((await map()).items.map((i) => i.osmIdentity?.osmVersion)).toEqual([
      7,
      undefined,
    ]);
    expect(reads).toMatchObject({ editorial: 1, fences: 1 });
    reads.siblings = [];
    for (const change of [
      { osm_provider: null, osm_reference: null, osm_link_proof: null },
      { osm_link_proof: JSON.stringify({ ...pin, active: false }) },
      { destination_id: "ilheus" },
      { osm_link_proof: JSON.stringify({ ...pin, osmVersion: 8 }) },
      { published_revision: 17 },
    ]) {
      Object.assign(row, saved, change);
      expect((await map()).items.some((i) => i.osmIdentity)).toBe(false);
    }
    Object.assign(row, saved);
    reads.unavailable = true;
    expect((await map()).items[0].osmIdentity).toBeUndefined();
    reads.unavailable = false;
    doc.version++;
    expect((await map()).items[0].osmIdentity).toBeUndefined();
    expect(writes()).toBe(1);
  });
  it("B3 drops the pin on a concurrent revocation at the final read fence", async () => {
    const { send, selection, map, reads, writes } = await chain(
      "ilheus",
      "revoked-on-read",
    );
    expect((await send(selection, "verify-map")).statusCode).toBe(200);
    expect(reads.editorial).toBe(1); // The synthetic setup verifies the link first.
    reads.editorial = 0;
    expect((await map()).items[0].osmIdentity).toBeUndefined();
    expect(reads.fences).toBe(1);
    expect(writes()).toBe(1);
  });
  it("reports unknown once, then reads the same committed operation without another write", async () => {
    const { send, selection, outcomes, writes } = await chain(
      "itacare",
      "lost-ack",
    );
    const first = await send(selection, "same-operation");
    expect(first.statusCode).toBe(503);
    expect(JSON.parse(first.body)).toEqual({
      error: "OSM_LINK_COMMIT_UNKNOWN",
    });
    expect(JSON.parse((await send(selection, "same-operation")).body)).toEqual({
      linkRevision: 1,
    });
    expect(outcomes.map((e) => e.result)).toEqual(["success"]);
    expect(writes()).toBe(1);
  });
  it("fences a concurrent revocation and keeps contextual writes denied", async () => {
    const { send, selection, read, writes } = await chain(
      "ilheus",
      "revoked-on-read",
    );
    expect((await send(selection)).statusCode).toBe(200);
    expect(await read()).toBeNull();
    const denied = await send(
      selection,
      undefined,
      "businesses/shop/cms/profile?placeId=unit&destinationId=ilheus",
    );
    expect(denied.statusCode).toBe(403);
    expect(JSON.parse(denied.body).error).toBe(
      "BUSINESS_CMS_CONTEXTUAL_MUTATION_DENIED",
    );
    expect(writes()).toBe(1);
  });
  it.each(["morro-de-sao-paulo", "itacare", "ilheus"])(
    "preserves the published map pin independently of commerce and locale in %s",
    async (id) => {
      const {
        send,
        selection,
        read,
        outcomes,
        row,
        destination,
        writes,
        entries,
        doc,
      } = await chain(id);
      const result = await send(selection, "verify-1");
      expect(result.statusCode, result.body).toBe(200);
      expect(result.headers.get("cache-control")).toBe("no-store");
      expect(JSON.parse(result.body)).toEqual({ linkRevision: 1 });
      expect(JSON.parse((await send(selection, "verify-1")).body)).toEqual({
        linkRevision: 1,
      });
      expect((await send(selection, "other-key")).statusCode).toBe(409);
      expect(
        JSON.parse((await send({ ...selection, expectedRevision: 1 })).body),
      ).toEqual({ linkRevision: 1 });
      expect(writes()).toBe(1);
      expect(outcomes.map((e) => e.result)).toEqual(["success", "unchanged"]);
      expect(outcomes[0]).toMatchObject({
        actorUserId: "platform-owner",
        entityId: "unit",
        destinationId: id,
        tenantId: "shop",
        reason: base.reason,
      });
      expect(JSON.stringify([...outcomes, ...entries])).not.toMatch(
        /fileSha256|rawSha256|md_control_step_up|verify-1/u,
      );
      const pin = { placeId: "unit", publishedRevision: 16, linkRevision: 1 };
      expect(await read()).toEqual(pin);
      for (const state of ["draft", "review"]) {
        row.publication_state = state;
        expect(
          await read({
            locale: "he-il",
            editorialRevision: 999,
            osmVersion: 999,
          }),
        ).toEqual(pin);
      }
      for (const state of ["suspended", "archived"]) {
        row.publication_state = state;
        expect(await read()).toBeNull();
      }
      row.publication_state = "published";
      destination.modules.map = false;
      expect(await read()).toBeNull();
      destination.modules.map = true;
      row.published_revision++;
      expect(await read()).toBeNull();
      row.published_revision--;
      doc.version++;
      expect(await read()).toBeNull();
      const {
        editorialRevision,
        osmVersion,
        publishedRevision,
        publishedRevisionId,
        ...key
      } = selection;
      const revoke = { ...key, mode: "revoke", expectedRevision: 1 };
      expect((await send(revoke, "revoke-1")).statusCode).toBe(200);
      expect((await send(revoke, "revoke-1")).statusCode).toBe(200);
      expect(writes()).toBe(2);
      expect(await read()).toBeNull();
      expect(JSON.parse((await send(selection, "verify-1")).body)).toEqual({
        linkRevision: 1,
      });
      expect(await read()).toBeNull();
      expect(writes()).toBe(2);
      expect(outcomes.map((e) => e.result)).toEqual([
        "success",
        "unchanged",
        "success",
      ]);
    },
  );
  it("rejects foreign owner tuples and stale publication or editorial pins", async () => {
    const { send, selection, writes, outcomes } = await chain("itacare");
    for (const [delta, status] of [
      [{ destinationId: "ilheus" }, 403],
      [{ placeId: "other" }, 409],
      [{ businessId: "other" }, 409],
      [{ expectedRevision: 4 }, 409],
      [{ publishedRevision: 15 }, 409],
      [{ editorialRevision: 2 }, 409],
      [{ osmVersion: 8 }, 409],
      [{ documentId: "other" }, 409],
    ]) {
      expect((await send({ ...selection, ...delta })).statusCode).toBe(status);
    }
    expect(writes()).toBe(0);
    expect(outcomes).toHaveLength(0);
  });
  it.each([
    ["reject-attempt", 503],
    ["reject-outcome", 503],
    ["revoked", 403],
  ])(
    "leaves no link or committed success after %s",
    async (scenario, status) => {
      const { send, selection, writes, outcomes } = await chain(
        "ilheus",
        scenario,
      );
      const result = await send(selection, "attempt1");
      expect(result.statusCode, result.body).toBe(status);
      expect(writes()).toBe(0);
      expect(outcomes).toHaveLength(0);
    },
  );
});

it("blocks all steps before mutations if the Business inventory cannot be proven", async () => {
  const { runStagingPredeploy } = await import("./staging-predeploy.mjs");
  const spawnImpl = vi.fn();
  for (const principal of ["other@%", "morro_business@%"]) {
    const end = vi.fn();
    const query = vi
      .fn()
      .mockResolvedValueOnce([[{ db: "morro_business_staging", principal }]])
      .mockResolvedValue([[{ link_ready: 0 }]]);
    await expect(
      runStagingPredeploy({
        environment: {
          RENDER_SERVICE_NAME: "morro-digital-v2-staging",
          STAGING_MYSQL_HOSTPORT: "mysql.invalid:3306",
          STAGING_BUSINESS_DATABASE_PASSWORD: "fixture",
          BUSINESS_DATABASE_URL:
            "mysql://morro_business:fixture@mysql.invalid:3306/morro_business_staging",
        },
        connect: async () => ({ query, end }),
        spawnImpl,
      }),
    ).rejects.toThrow("STAGING_BUSINESS_SCHEMA_UNVERIFIED");
    expect(end).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledTimes(principal === "other@%" ? 1 : 2);
  }
  expect(spawnImpl).not.toHaveBeenCalled();
});
