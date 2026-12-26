import assert from "node:assert/strict";
import test from "node:test";
import { inspectOsmIdentity } from "./mysql-content-osm-identity.mjs";

// Readback only, from ITA30 ddl-proven/physical.log before the index.
const table =
  "CREATE TABLE `content_documents` (\n  `id` varchar(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `destination_id` varchar(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `kind` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `locale` varchar(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,\n  `source_reference` varchar(240) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,\n  `status` enum('draft','preview','published','scheduled','archived') COLLATE utf8mb4_unicode_ci NOT NULL,\n  `version` int unsigned NOT NULL,\n  `fields_json` json NOT NULL,\n  `created_at` datetime(3) NOT NULL,\n  `updated_at` datetime(3) NOT NULL,\n  `scheduled_for` datetime(3) DEFAULT NULL,\n  `published_at` datetime(3) DEFAULT NULL,\n  `archived_at` datetime(3) DEFAULT NULL,\n  PRIMARY KEY (`id`),\n  KEY `idx_content_destination_status` (`destination_id`,`status`,`updated_at`),\n  KEY `idx_content_kind_locale` (`kind`,`locale`,`updated_at`),\n  KEY `idx_content_source_reference` (`source_reference`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";
const target = { database: "fixture", serverUuid: "test-server" };
const place = {
  id: "legacy",
  kind: "place",
  destination_id: "fixture-only",
  locale: "pt_br",
  lang: "pt-br",
  source_reference: "osm:node:42",
};

function inspect(rows, definition = table, changed = false) {
  let reads = 0;
  return inspectOsmIdentity(
    {
      threadId: 41,
      async query(sql) {
        if (sql.startsWith("SELECT DATABASE()"))
          return [
            [
              {
                db: "fixture",
                uuid: "test-server",
                cid: 41,
                version: "8.4.13",
                pageSize: 16384,
                engine: "InnoDB",
                rowFormat: "Dynamic",
              },
            ],
          ];
        if (sql === "SHOW CREATE TABLE content_documents")
          return [
            [
              {
                Table: "content_documents",
                "Create Table":
                  changed && reads++ ? definition + " " : definition,
              },
            ],
          ];
        assert.match(sql, /^SELECT id,/u);
        assert.doesNotMatch(sql, /WHERE|LIMIT|fields_json/iu);
        return [rows.map((row) => ({ population: rows.length, ...row }))];
      },
    },
    target,
  );
}

test("unindexed readback is stable across destinations and locales", async () => {
  const rows = [
    place,
    { ...place, id: "b", destination_id: "other" },
    { ...place, id: "c", locale: "en-US", lang: "en-us" },
    { ...place, id: "d", source_reference: null },
    { ...place, id: "e", source_reference: "manual:42" },
  ];
  const baseline = structuredClone(rows);
  const first = await inspect(rows);
  assert.deepEqual(first, { index: "absent", identities: 3, unknown: 1 });
  assert.deepEqual(await inspect(rows), first);
  assert.deepEqual(rows, baseline);
});

test("an archived identity still conflicts across case and separator", async () => {
  await assert.rejects(
    inspect([
      { ...place, status: "archived" },
      { ...place, id: "b", status: "draft", locale: "PT-BR" },
    ]),
    /OSM_IDENTITY_COLLISION/,
  );
});

test("reject historical PAD SPACE IDs before any source or kind filter", async () => {
  await assert.rejects(
    inspect([{ ...place, id: "fixture-document ", kind: "seo" }]),
    /OSM_DOCUMENT_ID_INVALID/,
  );
});

test("reject incomplete, ambiguous and noncanonical inventory", async () => {
  for (const delta of [
    { population: 2 },
    { kind: "Place" },
    { destination_id: "Fixture-Only" },
    { source_reference: "osm :node:42" },
    { source_reference: "OSM:node:42" },
    { source_reference: "osm:node:042" },
    { locale: "pt-BR-BR", lang: "pt-br-br" },
    { lang: "pt" },
  ])
    await assert.rejects(inspect([{ ...place, ...delta }]));
});

test("refuse altered metadata before or during inspection", async () => {
  await assert.rejects(inspect([], table + " "), /OSM_SCHEMA_DRIFT/);
  await assert.rejects(inspect([], table, true), /OSM_SCHEMA_DRIFT/);
});
