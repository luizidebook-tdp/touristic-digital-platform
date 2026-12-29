import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkOsmProvision,
  osmStoragePreflight,
  inspectOsmIdentity,
  provisionOsmDraft,
  provisionOsmVerification,
  readOsmSnapshotVerification,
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

async function sandbox(t, project) {
  const env = process.env;
  process.env = { ...staging };
  t.after(() => {
    process.env = env;
  });
  const root = await fs.mkdtemp(join(tmpdir(), "osm-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  for (const path of ["/var/data", "/etc/secrets", "/code", "/files"])
    await fs.mkdir(root + path, { recursive: true });
  const src = root + "/etc/secrets/osm-node-71.json";
  const out = root + output;
  const file = out + "/71.json";
  await fs.writeFile(src, envelope);
  const calls = [];
  // Map only absolute deployment paths into this test's private directory.
  // Descriptor-relative operations and hard links use the actual kernel.
  for (const method of ["realpath", "open", "lstat", "access"]) {
    const original = fs[method];
    t.mock.method(fs, method, async (path, ...args) => {
      if (path.startsWith(root + "/")) return original(path, ...args);
      calls.push(path);
      const actual = path.startsWith("/proc/self/fd/") ? path : root + path;
      const result = await original(actual, ...args);
      if (project && method === "lstat") return project(result);
      if (project && method === "open") {
        const stat = result.stat.bind(result);
        result.stat = async (...opts) => project(await stat(...opts));
      }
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

test("provision: only the exact Render envelope name can install a node", async (t) => {
  const { run, src, root, out, plan } = await sandbox(t);
  for (const name of [
    "71.json",
    ".71.json",
    "node-71.json",
    "osm-node-72.json",
  ]) {
    const wrong = join(root, "etc/secrets", name);
    await fs.rename(src, wrong);
    await assert.rejects(run(), { code: "ENOENT" });
    assert.deepEqual(await fs.readdir(join(root, "var/data")), []);
    await fs.rename(wrong, src);
  }
  await fs.chmod(src, 0o600);
  await assert.rejects(readOsmNode(join(root, "etc/secrets"), plan.binding), {
    code: "ENOENT",
  });
  assert.equal(await run(), true);
  assert.deepEqual(await fs.readdir(out), ["71.json"]);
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

const sampleNode = JSON.parse(envelope).node;
const snapshot = {
  version: 0.6,
  generator: "Overpass API 0.7.62.4",
  osm3s: {
    timestamp_osm_base: "2020-01-01T00:05:00Z",
    copyright:
      "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.",
  },
  elements: [
    { ...sampleNode, uid: 1, user: "fixture only", changeset: 1 },
    { ...sampleNode, id: 72, visible: true, tags: { amenity: "restaurant" } },
  ],
};

function capture(body = snapshot, change = {}) {
  const bytes = Buffer.from(
    typeof body === "string" ? body : JSON.stringify(body),
  );
  const query = "[out:json];node(id:71,72);out meta;";
  const receipt = {
    schema: "osm-overpass-snapshot-v2",
    url: "https://ovp.dresel.systems/api-sa/interpreter",
    method: "POST",
    status: 200,
    receivedAt: "2020-01-01T00:06:00.000Z",
    query,
    querySha256: sha(query),
    rawBytes: bytes.length,
    rawSha256: sha(bytes),
    license: "ODbL-1.0",
    credit: "© OpenStreetMap contributors",
    attribution: "https://www.openstreetmap.org/copyright",
    ...change,
  };
  const json = JSON.stringify(receipt);
  const binding = {
    sourceReference: "osm:node:71",
    osmVersion: 2,
    rawSha256: sha(bytes),
    fileSha256: sha(json),
  };
  return { bytes, json, binding, name: "overpass-" + sha(bytes) + ".json" };
}

test("snapshot: private shared bytes, immutable installation and no contributor projection", async (t) => {
  const { root, src, run, out, file } = await sandbox(t);
  const dir = root + "/etc/secrets";
  const { bytes, json, name, binding } = capture();
  await fs.writeFile(join(dir, name), bytes);
  await fs.writeFile(src, json);
  await fs.writeFile(join(dir, "osm-node-72.json"), json);
  const other = {
    ...binding,
    sourceReference: "osm:node:72",
    documentId: "test-72",
  };
  assert.equal(await run(binding), true);
  const data = join(out, name);
  const rawStat = await fs.stat(data);
  assert.equal(rawStat.mode & 0o777, 0o600);
  assert.equal(await run(other), true);
  assert.equal((await fs.stat(data)).ino, rawStat.ino);
  for (const id of [71, 72])
    assert.equal(
      sha(await fs.readFile(join(out, id + ".json"))),
      binding.fileSha256,
    );
  assert.deepEqual((await fs.readdir(out)).sort(), [
    "71.json",
    "72.json",
    name,
  ]);
  assert.deepEqual(await fs.readFile(data), bytes);
  const expected = {
    lat: 1,
    lon: 2,
    version: 2,
    category: "hotels",
    provenance: "source-reported-snapshot-review-only",
  };
  assert.deepEqual(await readOsmNode(out, binding), expected);
  assert.deepEqual(await readOsmNode(out, other), {
    ...expected,
    visible: true,
    category: "restaurants",
  });
  await fs.chmod(data, 0o644);
  await assert.rejects(run(binding));
  await assert.rejects(readOsmNode(out, binding));
  await fs.chmod(data, 0o600);
  await fs.writeFile(data, "conflict");
  await assert.rejects(run(binding));
  assert.equal(await fs.readFile(data, "utf8"), "conflict");
  assert.equal(await fs.readFile(file, "utf8"), json);
});

test("snapshot: exact source, integrity, node identity and reported times", async (t) => {
  const { root, out, src, run } = await sandbox(t);
  const dir = root + "/etc/secrets";
  const local = join(root, "local");
  await fs.mkdir(local, { mode: 0o700 });
  await fs.chmod(dir, 0o700);
  await fs.chmod(src, 0o600);
  async function deny({ bytes, json, name, binding }) {
    await fs.writeFile(join(dir, name), bytes, { mode: 0o600 });
    await fs.writeFile(src, json);
    await assert.rejects(run(binding));
    await fs.writeFile(join(local, name), bytes, { mode: 0o600 });
    await fs.writeFile(join(local, "71.json"), json, { mode: 0o600 });
    assert.equal(await readOsmNode(local, binding), null);
  }
  for (const invalid of [
    { schema: undefined },
    { schema: "unknown" },
    { node: sampleNode },
    { url: "https://ovp.dresel.systems.example/api-sa/interpreter" },
    { url: "https://ovp.dresel.systems/api-sa/interpreter?query=1" },
    { method: "GET" },
    { status: 302 },
    { querySha256: raw },
    { query: "", querySha256: sha("") },
    { rawSha256: raw },
    { rawBytes: 2 },
    { receivedAt: "2019-12-31T00:00:00.000Z" },
    { receivedAt: "2020-01-01" },
    { credit: "" },
    { license: "unknown" },
    { attribution: "unknown" },
  ])
    await deny(capture(snapshot, invalid));
  const direct = JSON.parse(envelope);
  for (const mixed of [
    { schema: "other" },
    { method: "POST" },
    { query: "node" },
  ]) {
    const json = JSON.stringify({ ...direct, ...mixed });
    await fs.writeFile(src, json);
    await assert.rejects(run({ fileSha256: sha(json) }));
  }
  const rawText = JSON.stringify(snapshot);
  for (const invalid of [
    "<html>",
    rawText.slice(0, -1),
    rawText.replace('"visible":true', '"vis\\u0069ble":false,"visible":true'),
    { version: "0.6" },
    { generator: "not Overpass" },
    { osm3s: {} },
    { remark: "timed out" },
    { error: "partial" },
    { elements: [] },
    { elements: [snapshot.elements[1]] },
    { elements: [sampleNode, { ...sampleNode, version: 3 }] },
    { elements: [sampleNode, { ...sampleNode, id: 72, type: "way" }] },
    {
      osm3s: { ...snapshot.osm3s, timestamp_osm_base: "2020-01-01T00:07:00Z" },
    },
    { osm3s: { ...snapshot.osm3s, copyright: "unknown" } },
  ])
    await deny(
      capture(
        typeof invalid === "string" ? invalid : { ...snapshot, ...invalid },
      ),
    );
  for (const change of [
    { id: 0 },
    { id: "71" },
    { id: Number.MAX_SAFE_INTEGER + 1 },
    { version: "2" },
    { version: 3 },
    { version: undefined },
    { lat: "1" },
    { lon: 181 },
    { lat: -91 },
    { timestamp: undefined },
    { timestamp: "2020-01-01T00:05:01Z" },
    { timestamp: "2020-01-01" },
    { tags: { tourism: "hotel", natural: "beach" } },
    ...[false, 0, "true", null].map((visible) => ({ visible })),
  ])
    await deny(
      capture({ ...snapshot, elements: [{ ...sampleNode, ...change }] }),
    );
  const valid = capture();
  const dup = valid.json.replace('"method":', '"method":"GET","method":');
  await deny({
    ...valid,
    json: dup,
    binding: { ...valid.binding, fileSha256: sha(dup) },
  });
  await deny({ ...valid, binding: { ...valid.binding, rawSha256: raw } });
  await deny({ ...valid, binding: { ...valid.binding, fileSha256: raw } });
  await deny({
    ...valid,
    bytes: Buffer.from(valid.bytes.toString().replace("71", "70")),
  });
  await assert.rejects(fs.stat(out), { code: "ENOENT" });
});

test("snapshot: missing, linked, nonregular and oversized raw never install an envelope", async (t) => {
  const { src, root, out, run } = await sandbox(t);
  const { json, name, binding } = capture();
  const file = join(root, "etc/secrets", name);
  await fs.writeFile(src, json);
  await assert.rejects(run(binding));
  await fs.symlink(src, file);
  await assert.rejects(run(binding));
  await fs.unlink(file);
  await fs.mkdir(file);
  await assert.rejects(run(binding));
  const big = capture(JSON.stringify(snapshot).padEnd(524289));
  await fs.writeFile(src, big.json);
  await fs.writeFile(join(root, "etc/secrets", big.name), big.bytes);
  await assert.rejects(run(big.binding));
  await assert.rejects(fs.stat(out), { code: "ENOENT" });
});
test("snapshot: a raw replacement during the envelope link cannot report success", async (t) => {
  const { src, root, out, run } = await sandbox(t);
  const { json, name, bytes, binding } = capture();
  await fs.writeFile(src, json);
  await fs.writeFile(join(root, "etc/secrets", name), bytes);
  const link = fs.link;
  let replaced = false;
  t.mock.method(fs, "link", async (from, to) => {
    await link(from, to);
    if (to.endsWith("/71.json")) {
      await fs.writeFile(join(out, name), Buffer.alloc(bytes.length));
      replaced = true;
    }
  });
  await assert.rejects(run(binding), /OSM_PROVISION_INVALID/);
  assert.ok(replaced);
  assert.equal(await readOsmNode(out, binding), null);
});

async function verificationSandbox(t) {
  const s = await sandbox(t);
  const secret = join(s.root, "etc/secrets");
  const captured = capture({
    ...snapshot,
    elements: [
      { ...sampleNode, tags: { tourism: "hotel", name: "Synthetic" } },
    ],
  });
  await fs.writeFile(join(secret, captured.name), captured.bytes);
  await fs.writeFile(s.src, captured.json);
  assert.equal(await s.run(captured.binding), true);
  const now = Date.now();
  const doc = {
    id: s.plan.binding.documentId,
    destinationId: s.plan.binding.destinationId,
    kind: "place",
    locale: s.plan.binding.locale,
    sourceReference: captured.binding.sourceReference,
    version: 1,
    status: "draft",
    updatedAt: new Date(now - 3000).toISOString(),
    fields: {
      title: "Synthetic",
      osmVersion: captured.binding.osmVersion,
      osmLatitude: 1,
      osmLongitude: 2,
      osmGeoSourceProvenance: "source-reported-snapshot-review-only",
      osmGeoSourceFileSha256: captured.binding.fileSha256,
      osmGeoSourceRawSha256: captured.binding.rawSha256,
    },
  };
  const tuple = {
    destinationId: doc.destinationId,
    documentId: doc.id,
    locale: doc.locale,
    sourceReference: doc.sourceReference,
    revision: doc.version,
    osmVersion: doc.fields.osmVersion,
    expectedStatus: doc.status,
    expectedUpdatedAt: doc.updatedAt,
    fileSha256: captured.binding.fileSha256,
    rawSha256: captured.binding.rawSha256,
  };
  const reviewer = {
    reviewerSubject: "fixture-reviewer",
    reviewerRole: "PLATFORM_OWNER",
    capability: "content.manage",
    delegated: false,
    stepUp: "confirmed",
    verificationProvisionAuthorized: true,
  };
  const proof = Buffer.from("synthetic independent evidence only");
  const record = {
    ...tuple,
    schema: "human-verified-osm-snapshot-v1",
    title: "Synthetic",
    category: "hotels",
    latitude: 1,
    longitude: 2,
    sourceReportedSnapshotAt: snapshot.osm3s.timestamp_osm_base,
    sourceReportedEditAt: sampleNode.timestamp,
    sourceReceivedAt: "2020-01-01T00:06:00.000Z",
    verifierSubject: reviewer.reviewerSubject,
    verifiedAt: new Date(now - 2000).toISOString(),
    validUntil: new Date(now + 60000).toISOString(),
    independentReference: "synthetic fixture",
    independentEvidenceSha256: sha(proof),
    facts: { identity: true, location: true, category: true, current: true },
  };
  async function stage(change = {}, bytes = proof) {
    const r = { ...record, ...change };
    const json = JSON.stringify(r);
    const binding = { ...tuple, verificationSha256: sha(json) };
    const name = "verification-" + binding.verificationSha256 + ".json";
    const proofName = "verification-evidence-" + r.independentEvidenceSha256;
    await fs.writeFile(join(secret, name), json);
    await fs.writeFile(join(secret, proofName), bytes);
    const run = (
      change = {},
      who = reviewer,
      current = doc,
      scope = s.plan.scope,
    ) =>
      provisionOsmVerification(
        { directory: output, scope, bindings: [{ ...binding, ...change }] },
        current,
        who,
        "/code",
        "/files",
        (lat, lon) => lat === 1 && lon === 2,
      );
    return { binding, name, proofName, run, json };
  }
  return { ...s, secret, doc, tuple, reviewer, proof, record, stage };
}

test("verification provision: personal durable review, immutable files and replay", async (t) => {
  const s = await verificationSandbox(t);
  const v = await s.stage();
  await fs.writeFile(join(s.secret, "unselected"), "not selected");
  assert.equal(await v.run(), true);
  const outputFile = join(s.out, v.name);
  const inode = (await fs.stat(outputFile)).ino;
  assert.equal((await fs.stat(outputFile)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(join(s.out, v.proofName))).mode & 0o777, 0o600);
  assert.equal(await fs.readFile(outputFile, "utf8"), v.json);
  assert.deepEqual(await fs.readFile(join(s.out, v.proofName)), s.proof);
  assert.ok(await readOsmSnapshotVerification(output, v.binding));
  await fs.unlink(join(s.secret, v.name));
  await fs.unlink(join(s.secret, v.proofName));
  assert.equal(await v.run(), true);
  assert.equal((await fs.stat(outputFile)).ino, inode);
  assert.ok(!(await fs.readdir(s.out)).includes("unselected"));
});

test("verification provision: disabled, wrong deployment, delegation, stale tuple never copy", async (t) => {
  const s = await verificationSandbox(t);
  const v = await s.stage();
  const before = (await fs.readdir(s.out)).sort();
  const calls = s.calls.length;
  delete process.env.CONTENT_OSM_PROVISION_ENABLED;
  assert.equal(await v.run(), false);
  process.env = { ...staging, RENDER_SERVICE_ID: "prod" };
  await assert.rejects(v.run());
  process.env = { ...staging };
  for (const change of [
    { verificationProvisionAuthorized: false },
    { delegated: true },
    { reviewerRole: "AFFILIATE" },
    { stepUp: "not-required" },
  ])
    await assert.rejects(v.run({}, { ...s.reviewer, ...change }));
  await assert.rejects(v.run({ sourceReference: "osm:node:../71" }));
  await assert.rejects(v.run({ publishedAt: new Date().toISOString() }));
  await assert.rejects(v.run({ destinationId: "foreign" }));
  await assert.rejects(v.run({}, s.reviewer, { ...s.doc, version: 2 }));
  for (const change of [
    { center: undefined },
    { center: { longitude: 2 } },
    { center: { latitude: NaN, longitude: 2 } },
    { radiusMeters: undefined },
    { radiusMeters: 99 },
    { radiusMeters: 100001 },
  ])
    await assert.rejects(
      v.run({}, s.reviewer, s.doc, {
        ...s.plan.scope,
        destination: { ...s.plan.scope.destination, ...change },
      }),
    );
  assert.equal(s.calls.length, calls);
  assert.deepEqual((await fs.readdir(s.out)).sort(), before);
});

test("verification provision: unverified, expired, mismatched evidence never copies", async (t) => {
  const s = await verificationSandbox(t);
  const before = (await fs.readdir(s.out)).sort();
  for (const change of [
    { facts: { ...s.record.facts, location: false } },
    { verifierSubject: "different-reviewer" },
    { validUntil: new Date(Date.now() - 1000).toISOString() },
    { title: "different title" },
    { latitude: 3 },
    { sourceReportedEditAt: "2026-01-01T00:00:00Z" },
  ]) {
    const v = await s.stage(change);
    await assert.rejects(v.run());
    assert.deepEqual((await fs.readdir(s.out)).sort(), before);
  }
  let v = await s.stage({}, Buffer.from("changed bytes"));
  await assert.rejects(v.run());
  assert.deepEqual((await fs.readdir(s.out)).sort(), before);
  v = await s.stage();
  await fs.unlink(join(s.secret, v.name));
  await fs.symlink(s.src, join(s.secret, v.name));
  await assert.rejects(v.run());
  assert.deepEqual((await fs.readdir(s.out)).sort(), before);
});

test("verification provision: conflicting private proof never overwritten", async (t) => {
  const s = await verificationSandbox(t);
  const v = await s.stage();
  const outputProof = join(s.out, v.proofName);
  await fs.writeFile(outputProof, "conflict", { mode: 0o600 });
  await assert.rejects(v.run());
  assert.equal(await fs.readFile(outputProof, "utf8"), "conflict");
  assert.ok(!(await fs.readdir(s.out)).includes(v.name));
});

test("staging storage diagnostic is read-only, pinned, verifies both hashes and rejects substitutions", async (t) => {
  const { root, src, out, calls } = await sandbox(t);
  const { bytes, json, name, binding } = capture();
  const probe = () => osmStoragePreflight("/code", "/files");
  const configure = (binding) => {
    process.env.CONTENT_OSM_PRIVATE_JSON = JSON.stringify({
      policy: "authorized-bindings-v1",
      directory: output,
      prepare: { binding },
    });
  };
  configure({ ...binding, sourceReference: "osm:node:../secret" });
  assert.equal((await probe()).stage, "config");
  assert.deepEqual(calls, []);
  configure(binding);
  process.env.CONTENT_OSM_PROVISION_ENABLED = "0";
  assert.equal(await probe(), null);
  assert.deepEqual(calls, []);
  process.env.CONTENT_OSM_PROVISION_ENABLED = "1";
  const path = join(root, "etc/secrets", name);
  await fs.writeFile(src, json);
  await fs.writeFile(path, bytes);
  const result = await probe();
  assert.equal(result.parentWritable, true);
  assert.equal(result.rawMatch, true);
  assert.equal(result.envelopeMatch, true);
  assert.doesNotMatch(
    JSON.stringify(result),
    /fixture|sample|overpass|[a-f0-9]{64}|\/etc|\/var/u,
  );
  await fs.writeFile(path, "wrong");
  assert.equal((await probe()).stage, "raw-hash");
  await fs.writeFile(src, "wrong");
  assert.equal((await probe()).stage, "envelope-hash");
  await fs.unlink(src);
  await fs.symlink(path, src);
  assert.equal((await probe()).code, "ELOOP");
  await assert.rejects(fs.stat(out), { code: "ENOENT" });
});
test("callback reports only the stage and an allowlisted errno on failed open", async (t) => {
  const { src, run } = await sandbox(t);
  await fs.unlink(src);
  const logs = [];
  t.mock.method(console, "warn", (s) => logs.push(JSON.parse(s)));
  await assert.rejects(run());
  assert.deepEqual(logs, [
    { event: "osm.storage.provision", stage: "envelope-read", code: "ENOENT" },
  ]);
});

function transportFixture(t, kind, binding, first, second) {
  const argv = process.argv;
  t.after(() => {
    process.argv = argv;
  });
  process.argv = [
    argv[0],
    "/app/apps/morro-digital-platform/tooling/dev-server.mjs",
  ];
  process.env.RENDER_SERVICE_TYPE = "web";
  const config = {
    policy: "authorized-bindings-v1",
    directory: output,
    ...(kind === "draft" ? { prepare: { binding } } : { review: [binding] }),
  };
  process.env.CONTENT_OSM_PRIVATE_JSON = JSON.stringify(config);
  const data = {
    schema: "osm-transport-v1",
    kind,
    binding,
    blobs: [first, second].map((b) => ({
      sha256: sha(b),
      base64: Buffer.from(b).toString("base64"),
    })),
  };
  process.env.CONTENT_OSM_TRANSPORT_JSON = JSON.stringify(data);
  return data;
}
const probeTransport = () => osmStoragePreflight("/code", "/files");
test("transport draft: no secret mount, read-only probe, immutable install and replay", async (t) => {
  const s = await sandbox(t);
  const c = capture({
    ...snapshot,
    elements: [
      { ...sampleNode, tags: { tourism: "hotel", name: "Synthetic" } },
    ],
  });
  const b = { ...s.plan.binding, ...c.binding };
  transportFixture(t, "draft", b, c.json, c.bytes);
  await fs.rm(join(s.root, "etc/secrets"), { recursive: true });
  const report = await probeTransport();
  assert.equal(report.transportVerified, true);
  assert.equal(report.phase, "draft");
  assert.doesNotMatch(JSON.stringify(report), /Synthetic|sample|[a-f0-9]{64}/u);
  await assert.rejects(fs.stat(s.out), { code: "ENOENT" });
  assert.equal(await s.run(b), true);
  const inode = (await fs.stat(s.file)).ino;
  assert.equal(await s.run(b), true);
  assert.equal((await fs.stat(s.file)).ino, inode);
  assert.equal((await fs.stat(s.out)).mode & 0o777, 0o700);
  for (const [file, bytes] of [
    [s.file, c.json],
    [join(s.out, c.name), c.bytes],
  ]) {
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(await fs.readFile(file), Buffer.from(bytes));
  }
  assert.ok(!s.calls.some((p) => p.startsWith("/etc/secrets")));
});
test("transport draft: invalid config never falls back to valid secrets or accepts another environment", async (t) => {
  const s = await sandbox(t);
  const c = capture({
    ...snapshot,
    elements: [
      { ...sampleNode, tags: { tourism: "hotel", name: "Synthetic" } },
    ],
  });
  await fs.writeFile(s.src, c.json);
  await fs.writeFile(join(s.root, "etc/secrets", c.name), c.bytes);
  const b = { ...s.plan.binding, ...c.binding };
  const data = transportFixture(t, "draft", b, c.json, c.bytes);
  const [one, two] = data.blobs;
  const valid = JSON.stringify(data);
  for (const value of [
    "",
    "{",
    valid + " ".repeat(32768),
    '{"kind":"draft",' + valid.slice(1),
    ...[
      { kind: "verification" },
      { schema: "v2" },
      { path: "other" },
      { binding: { ...b, documentId: "wrong" } },
      { blobs: [two, one] },
      { blobs: [one, two, two] },
      { blobs: [one, { ...two, name: "bad" }] },
      { blobs: [{ ...one, base64: one.base64 + " " }, two] },
      { blobs: [one, { ...two, sha256: one.sha256 }] },
    ].map((v) => JSON.stringify({ ...data, ...v })),
  ]) {
    process.env.CONTENT_OSM_TRANSPORT_JSON = value;
    await assert.rejects(s.run(b), /OSM_PROVISION_INVALID/u);
    assert.equal((await probeTransport()).ok, false);
  }
  process.env.CONTENT_OSM_TRANSPORT_JSON = valid;
  await assert.rejects(s.run({ ...b, locale: "en" }));
  for (const [k, v] of Object.entries({
    RENDER_SERVICE_TYPE: "worker",
    IS_PULL_REQUEST: "true",
    RENDER_SERVICE_ID: "prod",
  })) {
    const before = process.env[k];
    process.env[k] = v;
    await assert.rejects(s.run(b));
    process.env[k] = before;
  }
  process.argv[1] =
    "/app/apps/morro-digital-platform/tooling/staging-predeploy.mjs";
  await assert.rejects(s.run(b));
  await assert.rejects(fs.stat(s.out), { code: "ENOENT" });
});
test("transport verification: personal tuple, immutable proof, invalid replay denied and published disk independent", async (t) => {
  const s = await verificationSandbox(t);
  const v = await s.stage();
  const data = transportFixture(t, "verification", v.binding, v.json, s.proof);
  await fs.rm(s.secret, { recursive: true });
  const before = await fs.readdir(s.out);
  const report = await probeTransport();
  assert.equal(report.phase, "verification");
  assert.equal(report.transportVerified, true);
  assert.doesNotMatch(JSON.stringify(report), /fixture|sample|[a-f0-9]{64}/u);
  await assert.rejects(v.run({}, { ...s.reviewer, reviewerSubject: "other" }));
  await assert.rejects(v.run({}, s.reviewer, { ...s.doc, version: 2 }));
  await assert.rejects(v.run({}, s.reviewer, { ...s.doc, updatedAt: "stale" }));
  assert.deepEqual(await fs.readdir(s.out), before);
  assert.equal(await v.run(), true);
  assert.equal(await v.run(), true);
  for (const name of [v.name, v.proofName])
    assert.equal((await fs.stat(join(s.out, name))).mode & 0o777, 0o600);
  process.env.CONTENT_OSM_TRANSPORT_JSON = JSON.stringify({
    ...data,
    kind: "draft",
  });
  await assert.rejects(v.run());
  assert.ok(await readOsmSnapshotVerification(output, v.binding));
});

test("transport verification: reject expired record and self-consistent substituted proof before install", async (t) => {
  const s = await verificationSandbox(t);
  const before = await fs.readdir(s.out);
  const expired = await s.stage({
    validUntil: new Date(Date.now() - 500).toISOString(),
  });
  transportFixture(t, "verification", expired.binding, expired.json, s.proof);
  await assert.rejects(expired.run());
  const v = await s.stage();
  transportFixture(
    t,
    "verification",
    v.binding,
    v.json,
    Buffer.from("substitution"),
  );
  await assert.rejects(v.run());
  assert.deepEqual(await fs.readdir(s.out), before);
});

// Real Linux mkdir, SGID inheritance, directory FDs, chmod and fsync.
// Project only the deployment identities onto the sandbox's own inodes.
async function sgidFixture(t) {
  const s = await sandbox(t, (stat) => project(stat));
  const parent = join(s.root, "var/data");
  await fs.chmod(parent, 0o2775);
  const c = capture({
    ...snapshot,
    elements: [
      { ...sampleNode, tags: { tourism: "hotel", name: "Synthetic" } },
    ],
  });
  const b = { ...s.plan.binding, ...c.binding };
  transportFixture(t, "draft", b, c.json, c.bytes);
  const ids = { uid: 65532, gid: 1000 };
  const parentIno = (await fs.stat(parent)).ino;
  const project = (stat) =>
    Object.assign(stat, stat.ino === parentIno ? { uid: 0, gid: 1000 } : ids);
  t.mock.method(process, "getuid", () => 65532);
  t.mock.method(process, "getgid", () => 65532);
  t.mock.method(process, "getgroups", () => [1000, 65532]);
  const mode = async (path) => (await fs.stat(path)).mode & 0o7777;
  return {
    ...s,
    ids,
    parent,
    mode,
    b,
    check: () =>
      checkOsmProvision({ ...s.plan, binding: b }, "/code", "/files"),
  };
}
for (const initial of ["missing", "inherited", "private"]) {
  test("SGID draft: " + initial, async (t) => {
    const s = await sgidFixture(t);
    if (initial !== "missing") {
      await fs.mkdir(s.out, { mode: 0o700 });
      assert.equal(await s.mode(s.out), 0o2700);
      if (initial === "private") await fs.chmod(s.out, 0o700);
    }
    assert.equal(await s.check(), true);
    assert.equal((await probeTransport()).ok, true);
    if (initial === "missing")
      await assert.rejects(fs.stat(s.out), { code: "ENOENT" });
    else {
      assert.equal(await s.mode(s.out), initial === "private" ? 0o700 : 0o2700);
      assert.deepEqual(await fs.readdir(s.out), []);
    }
    assert.equal(await s.run(s.b), true);
    assert.equal(await s.mode(s.parent), 0o2775);
    assert.equal(await s.mode(s.out), 0o700);
    assert.equal(await s.mode(s.file), 0o600);
    const inode = (await fs.stat(s.file)).ino;
    assert.equal(await s.run(s.b), true);
    assert.equal((await fs.stat(s.file)).ino, inode);
  });
}
for (const bad of ["symlink", "mode", "owner", "group", "nonempty"]) {
  test("SGID draft refuses " + bad, async (t) => {
    const s = await sgidFixture(t);
    const leaf = bad === "symlink" ? s.out + "-other" : s.out;
    await fs.mkdir(leaf, { mode: 0o700 });
    if (bad === "symlink") await fs.symlink(leaf, s.out);
    if (bad === "mode") await fs.chmod(leaf, 0o2750);
    if (bad === "owner") s.ids.uid = 123;
    if (bad === "group") s.ids.gid = 123;
    if (bad === "nonempty") await fs.writeFile(join(leaf, "keep"), "x");
    const mode = await s.mode(leaf);
    await assert.rejects(s.check());
    assert.equal((await probeTransport()).ok, false);
    await assert.rejects(s.run(s.b));
    assert.equal(await s.mode(leaf), mode);
    assert.deepEqual(
      await fs.readdir(leaf),
      bad === "nonempty" ? ["keep"] : [],
    );
  });
}

test("SGID draft: rejected region cannot normalize the inherited leaf", async (t) => {
  const s = await sgidFixture(t);
  await fs.mkdir(s.out, { mode: 0o700 });
  await assert.rejects(
    provisionOsmDraft(
      { ...s.plan, binding: s.b },
      "/code",
      "/files",
      () => false,
    ),
    /OSM_PROVISION_INVALID/u,
  );
  assert.equal(await s.mode(s.out), 0o2700);
  assert.deepEqual(await fs.readdir(s.out), []);
});
