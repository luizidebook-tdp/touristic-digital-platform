import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareOsmDraft } from "./mysql-content-osm-prepare.mjs";

// Exact SHOW CREATE readback from ITA30, never executed.
const table =
  "CREATE TABLE `content_documents` (\n  `id` varchar(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `destination_id` varchar(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `kind` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `locale` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `source_reference` varchar(240) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,\n  `status` enum('draft','preview','published','scheduled','archived') COLLATE utf8mb4_unicode_ci NOT NULL,\n  `version` int unsigned NOT NULL,\n  `fields_json` json NOT NULL,\n  `created_at` datetime(3) NOT NULL,\n  `updated_at` datetime(3) NOT NULL,\n  `scheduled_for` datetime(3) DEFAULT NULL,\n  `published_at` datetime(3) DEFAULT NULL,\n  `archived_at` datetime(3) DEFAULT NULL,\n  `osm_place_ref` varbinary(960) GENERATED ALWAYS AS ((case when ((cast(`kind` as char charset binary) = _binary'place') and (left(cast(`source_reference` as char charset binary),4) = _binary'osm:')) then cast(`source_reference` as char charset binary) else NULL end)) VIRTUAL,\n  `osm_place_dest` varbinary(640) GENERATED ALWAYS AS (if((`osm_place_ref` is null),NULL,cast(`destination_id` as char charset binary))) VIRTUAL,\n  `osm_place_lang` varbinary(160) GENERATED ALWAYS AS (if((`osm_place_ref` is null),NULL,cast(lower(replace(trim(`locale`),_utf8mb4'_',_utf8mb4'-')) as char charset binary))) VIRTUAL,\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `uq_osm_place_identity` (`osm_place_ref`,`osm_place_dest`,`osm_place_lang`),\n  KEY `idx_content_destination_status` (`destination_id`,`status`,`updated_at`),\n  KEY `idx_content_kind_locale` (`kind`,`locale`,`updated_at`),\n  KEY `idx_content_source_reference` (`source_reference`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";
const sample = {
  url: "https://api.openstreetmap.org/api/0.6/node/900000000000001/7.json",
  status: 200,
  receivedAt: "2024-01-02T00:00:00.000Z",
  rawSha256: "8a073989173a3a56628e5ecdc341d5db2f77c30f9e0cc55e1ab6217ba134855d",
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

async function fixture(t, change = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "osm-test-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bytes = JSON.stringify({ ...sample, ...change }, null, 2) + "\n";
  await writeFile(join(directory, sample.node.id + ".json"), bytes);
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
  const rows = [];
  const connection = {
    threadId: 41,
    definition: table,
    version: "8.4.13",
    async query(sql) {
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

test("review only, exact source and draft without approval or business", async (t) => {
  const { run, deps } = await fixture(t);
  for (const version of ["8.4.11", "8.4.13"]) {
    deps.connection.version = version;
    const { decision, draft } = await run();
    assert.equal(decision, "review_only");
    assert.deepEqual(draft, {
      id: input.documentId,
      kind: "place",
      destinationId: input.destinationId,
      locale: input.locale,
      sourceReference: input.sourceReference,
      status: "draft",
      version: 1,
      createdAt: draft.createdAt,
      updatedAt: draft.createdAt,
      fields: {
        title: sample.node.tags.name,
        osmLatitude: 0.001,
        osmLongitude: 0.002,
        osmVersion: 7,
      },
    });
  }
});

test("no ambiguous target, invalid index order or wrong database", async (t) => {
  const { run, deps, plan } = await fixture(t);
  deps.connection.definition = table.replace(
    "`osm_place_ref`,`osm_place_dest`",
    "`osm_place_dest`,`osm_place_ref`",
  );
  await assert.rejects(run(), /OSM_SCHEMA_DRIFT/);
  deps.connection.definition = table
    .split("\n")
    .filter((line) => !line.includes("osm_place_"))
    .join("\n");
  await assert.rejects(run(), /OSM_INDEX_REQUIRED/);
  deps.connection.definition = table;
  deps.connection.version = "8.4.12";
  await assert.rejects(run(), /OSM_TARGET_UNPROVEN/);
  deps.connection.version = "8.4.11";
  plan.target.database = "different";
  await assert.rejects(run(), /OSM_TARGET_UNPROVEN/);
});

test("even an archived source, an occupied ID or an unknown source blocks", async (t) => {
  const { run, rows } = await fixture(t);
  rows.push({
    id: "preserve",
    population: 1,
    destination_id: input.destinationId,
    kind: "place",
    status: "archived",
    locale: "pt_br",
    lang: "pt-br",
    source_reference: input.sourceReference,
  });
  const original = structuredClone(rows);
  await assert.rejects(run(), /OSM_SOURCE_OCCUPIED/);
  assert.deepEqual(rows, original);
  rows[0].source_reference = null;
  await assert.rejects(run(), /OSM_UNKNOWN_SOURCE/);
  rows[0].id = input.documentId;
  rows[0].source_reference = "manual:untouched";
  await assert.rejects(run(), /OSM_DOCUMENT_OCCUPIED/);
});

test("reject untrusted selection fields and cross-scope plan", async (t) => {
  const { deps } = await fixture(t);
  for (const extra of [
    { osmLatitude: 1 },
    { revision: 1 },
    { locale: "pt_br" },
    { placeId: "other" },
    { status: "published" },
    { destinationId: "other" },
  ])
    await assert.rejects(prepareOsmDraft({ ...input, ...extra }, deps), /OSM_/);
});

test("recheck the independent decision after the scan", async (t) => {
  const { run, deps, plan } = await fixture(t);
  let reads = 0;
  deps.resolvePlan = async () => {
    if (reads++) plan.scope.destination.modules.map = false;
    return plan;
  };
  await assert.rejects(run(), /OSM_PLAN_CHANGED/);
  deps.resolvePlan = async () => null;
  await assert.rejects(run(), /OSM_PLAN_REQUIRED/);
});

test("matching file digest cannot override classification or license", async (t) => {
  for (const delta of [
    { license: "unknown" },
    { node: { ...sample.node, visible: 0 } },
    { node: { ...sample.node, tags: { sport: "surfing" } } },
    { node: { ...sample.node, lon: 2 } },
  ]) {
    const { run } = await fixture(t, delta);
    await assert.rejects(run(), /OSM_NODE_UNPROVEN/);
  }
});

test("changed source after the scan invalidates the draft", async (t) => {
  const { run, deps, plan } = await fixture(t);
  let reads = 0;
  deps.resolvePlan = async () => {
    if (reads++)
      await writeFile(join(plan.directory, sample.node.id + ".json"), "{}");
    return plan;
  };
  await assert.rejects(run(), /OSM_NODE_UNPROVEN/);
});
