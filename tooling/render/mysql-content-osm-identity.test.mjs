import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkOsmProvision,
  inspectOsmIdentity,
  provisionOsmDraft,
  readOsmNode,
} from "./mysql-content-osm-identity.mjs";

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

function inspect(
  rows,
  definition = table,
  changed = false,
  { metadata = {}, laterMetadata = {}, expectedTarget = target } = {},
) {
  let reads = 0;
  let metaReads = 0;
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
                ...metadata,
                ...(metaReads++ ? laterMetadata : {}),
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
    expectedTarget,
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

test("only physically proven patch versions admit the exact schema", async () => {
  for (const version of ["8.4.11", "8.4.13"]) {
    const result = await inspect([], table, false, { metadata: { version } });
    assert.deepEqual(result, { index: "absent", identities: 0, unknown: 0 });
    await assert.rejects(
      inspect([], table + " ", false, { metadata: { version } }),
      /OSM_SCHEMA_DRIFT/,
    );
  }
  for (const version of [
    "8.4.10",
    "8.4.12",
    "8.4.14",
    "8.4",
    "8.4.11-custom",
    "8.4.11 ",
    null,
    undefined,
    8.411,
  ])
    await assert.rejects(
      inspect([], table, false, { metadata: { version } }),
      /OSM_TARGET_UNPROVEN/,
    );
});

test("8.4.11 still binds exact target and InnoDB metadata", async () => {
  for (const delta of [
    { db: "foreign" },
    { uuid: "foreign" },
    { cid: 42 },
    { pageSize: 8192 },
    { engine: "MyISAM" },
    { rowFormat: "Compact" },
  ])
    await assert.rejects(
      inspect([], table, false, { metadata: { version: "8.4.11", ...delta } }),
      /OSM_TARGET_UNPROVEN/,
    );
  for (const expectedTarget of [null, {}, { database: "fixture" }])
    await assert.rejects(
      inspect([], table, false, {
        metadata: { version: "8.4.11" },
        expectedTarget,
      }),
      /OSM_TARGET_UNPROVEN/,
    );
  await assert.rejects(
    inspect([], table, false, {
      metadata: { version: "8.4.11" },
      laterMetadata: { version: "8.4.13" },
    }),
    /OSM_INSPECTION_CHANGED/,
  );
});

const sha = (data) => createHash("sha256").update(data).digest("hex");
const staging = {
  CONTENT_OSM_PROVISION_ENABLED: "1",
  RENDER: "true",
  IS_PULL_REQUEST: "false",
  RENDER_SERVICE_ID: "srv-da4hb6c9v7es7386ttt0",
  RENDER_EXTERNAL_HOSTNAME: "morro-digital-v2-staging.onrender.com",
};
const output = "/var/data/osm-private";
const raw = "d".repeat(64);
const envelope = JSON.stringify({
  url: "https://api.openstreetmap.org/api/0.6/node/71/2.json",
  status: 200,
  credit: "© OpenStreetMap contributors",
  license: "ODbL-1.0",
  attribution: "https://www.openstreetmap.org/copyright",
  rawSha256: raw,
  node: {
    type: "node",
    id: 71,
    version: 2,
    lat: 1,
    lon: 2,
    timestamp: "2020-01-01T00:00:00Z",
    tags: { tourism: "hotel" },
  },
});

test("readOsmNode rejects explicit non-visible evidence", async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), "osm-visible-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const binding = {
    sourceReference: "osm:node:71",
    osmVersion: 2,
    rawSha256: raw,
  };
  for (const [visibility, accepted] of [
    [undefined, true],
    [true, true],
    [false, false],
    [0, false],
    ["true", false],
    [null, false],
  ]) {
    const item = JSON.parse(envelope);
    if (visibility !== undefined) item.node.visible = visibility;
    const bytes = JSON.stringify(item);
    await fs.writeFile(join(root, "71.json"), bytes);
    const node = await readOsmNode(root, {
      ...binding,
      fileSha256: sha(bytes),
    });
    if (accepted) assert.equal(node?.category, "hotels");
    else assert.equal(node, null);
  }
});

async function sandbox(t) {
  const env = process.env;
  process.env = { ...staging };
  t.after(() => {
    process.env = env;
  });
  const root = await fs.mkdtemp(join(tmpdir(), "osm-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  for (const path of ["/var/data", "/etc/secrets", "/code", "/files"])
    await fs.mkdir(root + path, { recursive: true });
  const src = root + "/etc/secrets/71.json";
  const out = root + output;
  const file = out + "/71.json";
  await fs.writeFile(src, envelope);
  const calls = [];
  // Map only absolute deployment paths into this test's private directory.
  // Descriptor-relative operations and hard links use the actual kernel.
  for (const method of ["realpath", "open", "lstat"]) {
    const original = fs[method];
    t.mock.method(fs, method, async (path, ...args) => {
      if (path.startsWith(root + "/")) return original(path, ...args);
      calls.push(path);
      const actual = path.startsWith("/proc/self/fd/") ? path : root + path;
      const result = await original(actual, ...args);
      if (method !== "realpath") return result;
      assert.ok(result.startsWith(root + "/"));
      return result.slice(root.length);
    });
  }
  const plan = {
    directory: output,
    target: { database: "sample", serverUuid: "sample" },
    scope: {
      source: "destination-owner",
      destination: {
        id: "sample-73",
        center: { latitude: 1, longitude: 2 },
        radiusMeters: 1000,
        modules: { map: true },
      },
    },
    binding: {
      destinationId: "sample-73",
      documentId: "test-71",
      locale: "pt-BR",
      sourceReference: "osm:node:71",
      osmVersion: 2,
      title: "Synthetic",
      fileSha256: sha(envelope),
      rawSha256: raw,
    },
  };
  const run = (change = {}, media = "/files") =>
    provisionOsmDraft(
      { ...plan, binding: { ...plan.binding, ...change } },
      "/code",
      media,
      (lat, lon) => lat === 1 && lon === 2,
    );
  return { plan, run, calls, src, out, file, root };
}

test("provision: disabled and wrong deployments never touch disk", async (t) => {
  const { run, calls } = await sandbox(t);
  delete process.env.CONTENT_OSM_PROVISION_ENABLED;
  assert.equal(await run(), false);
  for (const change of [
    { RENDER: "false" },
    { IS_PULL_REQUEST: "true" },
    { IS_PULL_REQUEST: undefined },
    { RENDER_SERVICE_ID: "prod" },
    { RENDER_EXTERNAL_HOSTNAME: "other.invalid" },
  ]) {
    process.env = { ...staging, ...change };
    await assert.rejects(run());
  }
  assert.deepEqual(calls, []);
});

test("provision: prospective leaf alone, no secret read or mkdir", async (t) => {
  const { plan, calls, out, root, run } = await sandbox(t);
  const check = () => checkOsmProvision(plan, "/code", "/files");
  assert.equal(await check(), true);
  assert.ok(!calls.some((p) => p.startsWith("/etc")));
  await assert.rejects(fs.stat(out), { code: "ENOENT" });
  for (const b of [
    { sourceReference: "osm:node:../71" },
    { sourceReference: "osm:node:071" },
    { osmVersion: 0 },
    { locale: "pt_br" },
    { extra: true },
    { destinationId: "other" },
    { rawSha256: "?" },
  ])
    await assert.rejects(run(b));
  await assert.rejects(run({}, "/var/data"));
  await fs.symlink(root + "/var/data", root + "/alias");
  await assert.rejects(run({}, "/alias"));
  await fs.symlink(root + "/var/data", root + "/media");
  await assert.rejects(run());
  await fs.unlink(root + "/media");
  plan.scope.source = "fallback";
  await assert.rejects(check());
  plan.scope.source = "destination-owner";
  plan.scope.destination.modules.map = false;
  await assert.rejects(check());
  plan.scope.destination.modules.map = true;
  plan.directory = "/var/data/other";
  await assert.rejects(check());
  plan.directory = output;
  await fs.rmdir(root + "/var/data");
  await assert.rejects(check());
});

test("provision: invalid evidence and nonregular sources leave no output", async (t) => {
  const { run, src, out, root } = await sandbox(t);
  for (const b of [
    { fileSha256: raw },
    { rawSha256: "a".repeat(64) },
    { osmVersion: 3 },
  ])
    await assert.rejects(run(b));
  for (const invalid of [
    "",
    "x".repeat(16385),
    envelope.replace("ODbL-1.0", "unknown"),
    envelope.replace('"lat":1', '"lat":9'),
    envelope.replace('"lon":2', '"visible":0,"lon":2'),
    envelope.replace('"id":71', '"id":72'),
  ]) {
    await fs.writeFile(src, invalid);
    await assert.rejects(run({ fileSha256: sha(invalid) }));
  }
  await fs.unlink(src);
  await assert.rejects(run());
  await fs.writeFile(root + "/other", envelope);
  await fs.symlink(root + "/other", src);
  await assert.rejects(run());
  await fs.unlink(src);
  await fs.mkdir(src);
  await assert.rejects(run());
  await assert.rejects(fs.stat(out), { code: "ENOENT" });
});

test("provision: mode, identical replay and conflicting destination", async (t) => {
  const { run, file, out, src, plan } = await sandbox(t);
  assert.equal(await run(), true);
  const stat = await fs.stat(file);
  assert.equal(stat.mode & 0o777, 0o600);
  assert.equal((await fs.stat(out)).mode & 0o777, 0o700);
  assert.equal(await fs.readFile(file, "utf8"), envelope);
  assert.equal((await readOsmNode(out, plan.binding)).category, "hotels");
  assert.equal(await run(), true);
  assert.equal((await fs.stat(file)).ino, stat.ino);
  await fs.writeFile(file, "prior");
  await assert.rejects(run());
  assert.equal(await fs.readFile(file, "utf8"), "prior");
  await fs.unlink(file);
  await fs.symlink(src, file);
  await assert.rejects(run());
  await fs.unlink(file);
  await fs.rmdir(out);
  await fs.symlink(out + "-missing", out);
  await assert.rejects(run());
});

test("provision: a concurrent winner is never overwritten", async (t) => {
  const { run, file, out } = await sandbox(t);
  const link = fs.link;
  t.mock.method(fs, "link", async (from, to) => {
    await fs.writeFile(file, "winner", { flag: "wx", mode: 0o600 });
    await link(from, to);
  });
  await assert.rejects(run());
  assert.equal(await fs.readFile(file, "utf8"), "winner");
  assert.deepEqual(await fs.readdir(out), ["71.json"]);
});
