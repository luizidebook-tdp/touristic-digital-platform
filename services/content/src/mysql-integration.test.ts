import { describe, expect, it, beforeAll, beforeEach, afterAll } from "vitest";

import {
  ContentAdminApplicationService,
  MySqlContentRepository,
  applyContentM156Schema,
  createContentPool,
} from "./index.js";

const databaseUrl = process.env.CONTENT_DATABASE_URL ?? "";

it("reads one published OSM identity without a commercial lookup", async () => {
  const input = {
    destinationId: "sample-73",
    sourceReference: "osm:relation:101",
    locale: "pt_BR",
  };
  const at = "2026-01-01T00:00:00.000Z";
  const row = {
    id: "document-a",
    destination_id: input.destinationId,
    source_reference: input.sourceReference,
    locale: "pt-BR",
    kind: "place",
    status: "published",
    version: 3,
    fields_json: { title: "Manual", description: null, note: "private" },
    created_at: at,
    updated_at: at,
    published_at: at,
    archived_at: null,
    scheduled_for: null,
  };
  const other = { ...row, id: "document-b", destination_id: "sample-74" };
  const read = (rows: unknown[]) =>
    new MySqlContentRepository({
      async execute(sql: string, params: string[]) {
        expect(params).toEqual([
          input.destinationId,
          input.sourceReference,
          "pt-br",
        ]);
        expect(sql).toContain(
          "CAST(destination_id AS BINARY) = CAST(? AS BINARY)",
        );
        expect(sql).toContain(
          "CAST(source_reference AS BINARY) = CAST(? AS BINARY)",
        );
        expect(sql).toContain("status = 'published'");
        expect(sql).not.toMatch(/LIKE|LIMIT|business_/iu);
        return [rows];
      },
    } as unknown as ReturnType<typeof createContentPool>).getPublishedOsmPlace(
      input,
    );
  const result = await read([row]);
  expect(result?.version).toBe(3);
  expect(result?.fields).toEqual({
    title: "Manual",
    description: null,
    attribution: "© OpenStreetMap contributors",
    license: "ODbL-1.0",
    attributionUrl: "https://www.openstreetmap.org/copyright",
  });
  expect(await read([other])).toBeNull();
  expect(await read([row, { ...row, id: "document-c" }])).toBeNull();
  expect(await read([{ ...row, status: "draft" }])).toBeNull();
  expect(await read([{ ...row, locale: "pt-PT" }])).toBeNull();
  expect(
    await read([{ ...row, source_reference: "osm:relation:1010" }]),
  ).toBeNull();
});

it.each(["ok", "occupied", "revoked", "duplicate", "drift"] as const)(
  "keeps OSM draft insertion on the caller's transaction (%s)",
  async (scenario) => {
    const at = "2026-01-01T00:00:00.123Z";
    const draft = {
      id: "synthetic-a",
      destinationId: "sample-73",
      kind: "place",
      locale: "pt-BR",
      sourceReference: "osm:node:71",
      status: "draft",
      version: 1,
      fields: {
        title: "Synthetic",
        osmVersion: 2,
        osmLatitude: 1,
        osmLongitude: 2,
      },
      createdAt: at,
      updatedAt: at,
    } as const;
    const calls: string[] = [];
    const connection = {
      async execute(sql: string, params: unknown[]) {
        if (sql.includes("FOR UPDATE")) {
          expect(sql).toContain("source_reference IS NULL");
          expect(params).toEqual(["sample-73", "osm:node:71", "pt-br"]);
          calls.push("lock");
          return [scenario === "occupied" ? [{ id: "manual" }] : []];
        }
        if (sql.startsWith("INSERT INTO")) {
          calls.push("insert");
          if (scenario === "duplicate")
            throw Object.assign(new Error("conflict"), {
              code: "ER_DUP_ENTRY",
            });
          return [{ affectedRows: 1 }];
        }
        expect(sql).toContain("WHERE id = ?");
        expect(params).toEqual([draft.id]);
        calls.push("read");
        const row = {
          id: draft.id,
          destination_id: draft.destinationId,
          kind: draft.kind,
          locale: draft.locale,
          source_reference: draft.sourceReference,
          status: draft.status,
          version: scenario === "drift" ? 2 : 1,
          fields_json: draft.fields,
          created_at: at,
          updated_at: at,
          scheduled_for: null,
          published_at: null,
          archived_at: null,
        };
        return [[row]];
      },
    } as unknown as Parameters<typeof MySqlContentRepository.insertOsmDraft>[0];
    const operation = MySqlContentRepository.insertOsmDraft(
      connection,
      draft,
      async () => {
        calls.push("authorize");
        if (scenario === "revoked") throw new Error("DENIED");
      },
    );
    if (scenario === "ok") await expect(operation).resolves.toBeUndefined();
    else
      await expect(operation).rejects.toThrow(
        scenario === "drift"
          ? "OSM_READBACK_MISMATCH"
          : scenario === "revoked"
            ? "DENIED"
            : "CONTENT_ALREADY_EXISTS",
      );
    const events = ["lock", "authorize", "insert", "read"];
    const length = { occupied: 1, revoked: 2, duplicate: 3, drift: 4, ok: 4 };
    expect(calls).toEqual(events.slice(0, length[scenario]));
  },
);

describe.skipIf(!databaseUrl)("Content owner MySQL acceptance", () => {
  if (!databaseUrl) return;

  const pool = createContentPool(databaseUrl);
  const repository = new MySqlContentRepository(pool);
  let clock = "2026-09-20T20:00:00.000Z";
  const service = new ContentAdminApplicationService(repository, () => clock);

  beforeAll(async () => {
    await applyContentM156Schema(pool);
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM content_documents");
    clock = "2026-09-20T20:00:00.000Z";
  });

  afterAll(async () => {
    await pool.end();
  });

  it("persists owner-created content and projects it through list/read", async () => {
    const created = await service.create({
      id: "content-control-center-001",
      destinationId: "morro-de-sao-paulo",
      kind: "place",
      locale: "pt-BR",
      sourceReference: "place:segunda-praia",
      fields: {
        title: "Segunda Praia",
        summary: "Conteúdo administrado pelo domínio Content.",
      },
    });

    expect(created.status).toBe("draft");
    expect(created.version).toBe(1);
    await expect(service.read(created.id)).resolves.toEqual(created);

    const listed = await service.list({
      query: "segunda-praia",
      destinationId: "morro-de-sao-paulo",
      limit: 10,
    });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(created.id);

    const listedByTitle = await service.list({
      query: "Segunda Praia",
      limit: 10,
    });
    expect(listedByTitle).toHaveLength(1);
    expect(listedByTitle[0]?.id).toBe(created.id);
  });

  it("owns revision and lifecycle transitions with optimistic concurrency", async () => {
    const created = await service.create({
      id: "content-control-center-002",
      destinationId: "morro-de-sao-paulo",
      kind: "event",
      locale: "pt-BR",
      fields: { title: "Evento editorial" },
    });

    clock = "2026-09-20T20:05:00.000Z";
    const revised = await service.revise(created.id, {
      title: "Evento editorial revisado",
    });
    expect(revised.version).toBe(2);

    clock = "2026-09-20T20:10:00.000Z";
    const scheduled = await service.transition(created.id, {
      status: "scheduled",
      scheduledFor: "2026-09-21T12:00:00.000Z",
    });
    expect(scheduled.status).toBe("scheduled");

    clock = "2026-09-21T12:00:00.000Z";
    const published = await service.transition(created.id, {
      status: "published",
    });
    expect(published.status).toBe("published");
    expect(published.publishedAt).toBe(clock);

    clock = "2026-09-21T13:00:00.000Z";
    const archived = await service.transition(created.id, {
      status: "archived",
    });
    expect(archived.status).toBe("archived");

    await expect(
      service.revise(created.id, { title: "Mutação terminal" }),
    ).rejects.toThrow("CONTENT_TRANSITION_INVALID");
  });

  it("fails a stale repository replacement instead of losing a concurrent edit", async () => {
    const created = await service.create({
      id: "content-control-center-003",
      destinationId: "morro-de-sao-paulo",
      kind: "seo",
      locale: "pt-BR",
      fields: { title: "SEO original" },
    });
    const stale = await repository.get(created.id);
    if (!stale) throw new Error("CONTENT_FIXTURE_MISSING");

    clock = "2026-09-20T20:05:00.000Z";
    await service.revise(created.id, { title: "SEO atualizado" });

    expect(
      await repository.replace(stale, {
        ...stale,
        version: stale.version + 1,
        fields: { ...stale.fields, title: "Sobrescrita stale" },
        updatedAt: "2026-09-20T20:06:00.000Z",
      }),
    ).toBe(false);
  });

  it("preserves Commerce/Financial authority by rejecting offer monetary fields", async () => {
    await expect(
      service.create({
        id: "content-control-center-004",
        destinationId: "morro-de-sao-paulo",
        kind: "offer_reference",
        locale: "pt-BR",
        sourceReference: "offer:tour-001",
        fields: {
          label: "Reservar",
          price: 100,
        },
      }),
    ).rejects.toThrow("CONTENT_INVALID_INPUT");
  });
});
