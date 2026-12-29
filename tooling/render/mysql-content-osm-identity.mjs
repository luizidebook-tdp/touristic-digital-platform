import { isDeepStrictEqual } from "node:util";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
export const positive = (v) => Number.isSafeInteger(v) && v > 0;
export const axis = (v, max) => Number.isFinite(v) && Math.abs(v) <= max;

function verifiedCategory(tags) {
  if (!tags || typeof tags !== "object" || Array.isArray(tags)) return null;
  const keys = ["natural", "amenity", "tourism"].filter((key) =>
    Object.hasOwn(tags, key),
  );
  if (keys.length !== 1) return null;
  if (keys[0] === "natural" && tags.natural === "beach") return "beaches";
  if (keys[0] === "amenity" && tags.amenity === "restaurant")
    return "restaurants";
  if (keys[0] === "tourism" && tags.tourism === "hotel") return "hotels";
  return null;
}

export const snapshotProvenance = "source-reported-snapshot-review-only";
const rawLimit = 512 * 1024;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// JSON.parse validates syntax, but silently folds duplicate member names.
// Count delimiters outside strings and compare to the surviving object keys.
function parseEvidence(bytes) {
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    let keys = 0;
    const data = JSON.parse(text, (_, value) => {
      if (value && typeof value === "object" && !Array.isArray(value))
        keys += Object.keys(value).length;
      return value;
    });
    const unquoted = text.replace(/"(?:[^"\\]|\\.)*"/gu, "");
    return (unquoted.match(/:/gu) ?? []).length === keys ? data : null;
  } catch {
    return null;
  }
}

const fieldsOnly = (record, keys) =>
  !!record &&
  typeof record === "object" &&
  !Array.isArray(record) &&
  Object.keys(record).every((key) => keys.includes(key));

const instant = (v) =>
  typeof v === "string" &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().replace(".000Z", "Z") === v;

function validNode(n) {
  return (
    n?.type === "node" &&
    positive(n.id) &&
    positive(n.version) &&
    (!Object.hasOwn(n, "visible") || n.visible === true) &&
    axis(n.lat, 90) &&
    axis(n.lon, 180) &&
    instant(n.timestamp)
  );
}

// Snapshot clocks are source-reported, never a claim of canonical edit time.
function selectSnapshot(raw, id, receivedAt) {
  const body = parseEvidence(raw);
  if (
    !fieldsOnly(body, ["version", "generator", "osm3s", "elements"]) ||
    body.version !== 0.6 ||
    typeof body.generator !== "string" ||
    !/^Overpass API 0\.7\.\d+(?:\.\d+)?(?: [a-f0-9]+)?$/u.test(
      body.generator,
    ) ||
    !fieldsOnly(body.osm3s, ["timestamp_osm_base", "copyright"]) ||
    body.osm3s.copyright !==
      "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL." ||
    !instant(body.osm3s.timestamp_osm_base) ||
    Date.parse(body.osm3s.timestamp_osm_base) > Date.parse(receivedAt) ||
    !Array.isArray(body.elements)
  )
    return null;
  const ids = new Set();
  let selected;
  for (const n of body.elements) {
    if (
      !validNode(n) ||
      ids.has(n.id) ||
      Date.parse(n.timestamp) > Date.parse(body.osm3s.timestamp_osm_base) ||
      !fieldsOnly(n, [
        "type",
        "id",
        "version",
        "timestamp",
        "lat",
        "lon",
        "visible",
        "tags",
        "uid",
        "user",
        "changeset",
      ])
    )
      return null;
    ids.add(n.id);
    if (String(n.id) === id) selected = n;
  }
  return selected
    ? { node: selected, snapshotAt: body.osm3s.timestamp_osm_base }
    : null;
}

export async function readOsmNode(dir, binding) {
  const b = { ...binding };
  if (
    typeof b.sourceReference !== "string" ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference)
  )
    return null;
  const id = b.sourceReference.slice(9);
  const handle = await fs.open(dir, flags | constants.O_DIRECTORY);
  try {
    const evidence = await readEvidence(handle, b, id, true);
    return evidence?.node ?? null;
  } finally {
    await handle.close();
  }
}

// Transport is optional, but never falls through to mounted secrets once set.
// Only the canonical staging web entry point may consume the two ordered blobs.
function transport() {
  const value = process.env.CONTENT_OSM_TRANSPORT_JSON;
  if (value === undefined) return null;
  requireProof(
    osmProvisionEnabled() &&
      process.env.RENDER_SERVICE_TYPE === "web" &&
      process.argv[1] ===
        "/app/apps/morro-digital-platform/tooling/dev-server.mjs" &&
      Buffer.byteLength(value) <= 32768,
  );
  const data = parseEvidence(Buffer.from(value));
  requireProof(
    fieldsOnly(data, ["schema", "kind", "binding", "blobs"]) &&
      data.schema === "osm-transport-v1" &&
      ["draft", "verification"].includes(data.kind) &&
      Array.isArray(data.blobs) &&
      data.blobs.length === 2,
  );
  const config = parseEvidence(
    Buffer.from(process.env.CONTENT_OSM_PRIVATE_JSON ?? ""),
  );
  requireProof(
    config?.policy === "authorized-bindings-v1" &&
      config.directory === directory,
  );
  const draft = data.kind === "draft";
  const b = draft
    ? config.prepare?.binding
    : Array.isArray(config.review) && config.review.length === 1
      ? config.review[0]
      : null;
  const keys = draft ? draftKeys : reviewKeys;
  requireProof(
    b &&
      Object.keys(b).sort().join(",") === keys &&
      isDeepStrictEqual(data.binding, b) &&
      typeof b.sourceReference === "string" &&
      /^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference) &&
      digest(b.fileSha256) &&
      digest(b.rawSha256) &&
      positive(b.osmVersion),
  );
  const files = data.blobs.map((blob, i) => {
    requireProof(
      fieldsOnly(blob, ["sha256", "base64"]) &&
        digest(blob.sha256) &&
        typeof blob.base64 === "string",
    );
    const bytes = Buffer.from(blob.base64, "base64");
    requireProof(
      bytes.length > 0 &&
        bytes.length <= (i === 0 ? 16384 : rawLimit) &&
        bytes.toString("base64") === blob.base64 &&
        sha(bytes) === blob.sha256,
    );
    return { bytes };
  });
  requireProof(
    data.blobs[0].sha256 === (draft ? b.fileSha256 : b.verificationSha256) &&
      (!draft || data.blobs[1].sha256 === b.rawSha256),
  );
  return { kind: data.kind, binding: b, files };
}

async function readDraftSource(input, b, report) {
  const id = b.sourceReference.slice(9);
  if (input) {
    requireProof(input.kind === "draft" && isDeepStrictEqual(input.binding, b));
    const evidence = await readEvidence(
      null,
      b,
      id,
      false,
      report,
      input.files,
    );
    requireProof(evidence?.raw && evidence.snapshot?.title === b.title);
    return evidence;
  }
  const secrets = await openDir(source, source);
  try {
    return await readEvidence(secrets, b, id, false, report);
  } finally {
    await secrets.close();
  }
}

async function readEvidence(dir, b, id, local, report, files) {
  const name = local ? id + ".json" : "osm-node-" + id + ".json";
  if (report) {
    report.stage = "envelope-read";
    if (!files)
      report.envelope = metadata(await fs.lstat(join(pinned(dir), name)));
  }
  const envelope = files
    ? files[0]
    : await readBounded(join(pinned(dir), name));
  if (!envelope) return null;
  const { bytes, stat } = envelope;
  if (report) {
    if (!files) report.envelope = metadata(stat);
    report.stage = "envelope-hash";
  }
  if (sha(bytes) !== b.fileSha256) return null;
  if (report) {
    report.envelopeMatch = true;
    report.stage = "envelope-validation";
  }
  const r = parseEvidence(bytes);
  if (
    r?.status !== 200 ||
    r.credit !== "© OpenStreetMap contributors" ||
    r.license !== "ODbL-1.0" ||
    r.attribution !== "https://www.openstreetmap.org/copyright" ||
    !digest(r.rawSha256) ||
    r.rawSha256 !== b.rawSha256
  )
    return null;
  let n, raw, snapshot;
  if (Object.hasOwn(r, "schema")) {
    if (
      r.schema !== "osm-overpass-snapshot-v2" ||
      !fieldsOnly(r, [
        "schema",
        "url",
        "method",
        "status",
        "receivedAt",
        "query",
        "querySha256",
        "rawSha256",
        "rawBytes",
        "license",
        "credit",
        "attribution",
      ]) ||
      r.url !== "https://ovp.dresel.systems/api-sa/interpreter" ||
      r.method !== "POST" ||
      typeof r.query !== "string" ||
      !r.query.trim() ||
      sha(r.query) !== r.querySha256 ||
      !positive(r.rawBytes) ||
      r.rawBytes > rawLimit ||
      typeof r.receivedAt !== "string" ||
      !Number.isFinite(Date.parse(r.receivedAt)) ||
      new Date(r.receivedAt).toISOString() !== r.receivedAt
    )
      return null;
    if (local) {
      privateMode(await dir.stat(), 0o700);
      privateMode(stat, 0o600);
    }
    const name = "overpass-" + r.rawSha256 + ".json";
    if (report) {
      report.stage = "raw-read";
      if (!files)
        report.raw = metadata(await fs.lstat(join(pinned(dir), name)));
    }
    const file = files
      ? files[1]
      : await readBounded(join(pinned(dir), name), rawLimit);
    if (!file) return null;
    if (local) privateMode(file.stat, 0o600);
    if (report) {
      if (!files) report.raw = metadata(file.stat);
      report.stage = "raw-hash";
    }
    if (file.bytes.length !== r.rawBytes || sha(file.bytes) !== r.rawSha256)
      return null;
    if (report) {
      report.rawMatch = true;
      report.stage = "snapshot-validation";
    }
    const selected = selectSnapshot(file.bytes, id, r.receivedAt);
    n = selected?.node;
    if (!n || !verifiedCategory(n.tags)) return null;
    raw = { name, bytes: file.bytes };
    snapshot = {
      snapshotAt: selected.snapshotAt,
      editAt: n.timestamp,
      receivedAt: r.receivedAt,
      title: n.tags.name,
    };
  } else {
    if (
      ["query", "querySha256", "method", "provenance"].some((key) =>
        Object.hasOwn(r, key),
      ) ||
      r.url !==
        "https://api.openstreetmap.org/api/0.6/node/" +
          id +
          "/" +
          b.osmVersion +
          ".json"
    )
      return null;
    n = r.node;
    if (!validNode(n) || String(n.id) !== id) return null;
  }
  if (n.version !== b.osmVersion) return null;
  return {
    bytes,
    raw,
    snapshot,
    node: {
      lat: n.lat,
      lon: n.lon,
      version: n.version,
      category: verifiedCategory(n.tags),
      ...(Object.hasOwn(n, "visible") ? { visible: n.visible } : {}),
      ...(raw ? { provenance: snapshotProvenance } : {}),
    },
  };
}

export const snapshotReviewMode = "human-verified-osm-snapshot-v1";
const verificationTuple = [
  "destinationId",
  "documentId",
  "locale",
  "sourceReference",
  "revision",
  "osmVersion",
  "expectedStatus",
  "expectedUpdatedAt",
  "fileSha256",
  "rawSha256",
];
const draftKeys =
  "destinationId,documentId,fileSha256,locale,osmVersion,rawSha256,sourceReference,title";
const reviewKeys = [...verificationTuple, "verificationSha256"]
  .sort()
  .join(",");
const verificationFields = [
  ...verificationTuple,
  "schema",
  "title",
  "category",
  "latitude",
  "longitude",
  "sourceReportedSnapshotAt",
  "sourceReportedEditAt",
  "sourceReceivedAt",
  "verifierSubject",
  "verifiedAt",
  "validUntil",
  "independentReference",
  "independentEvidenceSha256",
  "facts",
];
const exactIso = (v) =>
  typeof v === "string" &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const boundedText = (v, max) =>
  typeof v === "string" &&
  !!v &&
  v === v.trim() &&
  v.length <= max &&
  !/[\u0000-\u001f\u007f]/u.test(v);

// A human verifies POI facts, not canonical OSM edit time. This file and
// its separate evidence bytes are created privately, outside request input.
function validateSnapshotVerification(record, binding, evidence) {
  const { node: n, snapshot } = evidence;
  if (
    !snapshot ||
    n.provenance !== snapshotProvenance ||
    !fieldsOnly(record, verificationFields) ||
    Object.keys(record).length !== verificationFields.length ||
    record.schema !== snapshotReviewMode ||
    !verificationTuple.every((key) => record[key] === binding[key]) ||
    !boundedText(record.title, 20000) ||
    record.title !== snapshot.title ||
    record.category !== n.category ||
    record.latitude !== n.lat ||
    record.longitude !== n.lon ||
    record.sourceReportedSnapshotAt !== snapshot.snapshotAt ||
    record.sourceReportedEditAt !== snapshot.editAt ||
    record.sourceReceivedAt !== snapshot.receivedAt ||
    !boundedText(record.verifierSubject, 160) ||
    !boundedText(record.independentReference, 1000) ||
    !digest(record.independentEvidenceSha256) ||
    record.independentEvidenceSha256 === binding.rawSha256 ||
    record.independentEvidenceSha256 === binding.fileSha256 ||
    !exactIso(record.verifiedAt) ||
    !exactIso(record.validUntil) ||
    !exactIso(record.expectedUpdatedAt) ||
    record.verifiedAt < record.sourceReceivedAt ||
    record.verifiedAt < record.expectedUpdatedAt ||
    record.validUntil <= record.verifiedAt ||
    Date.parse(record.validUntil) - Date.parse(record.verifiedAt) >
      24 * 60 * 60 * 1000 ||
    !fieldsOnly(record.facts, [
      "identity",
      "location",
      "category",
      "current",
    ]) ||
    !["identity", "location", "category", "current"].every(
      (key) => record.facts[key] === true,
    )
  )
    return null;
  return record;
}

async function readVerificationPair(dir, binding, evidence, local, files) {
  const name = "verification-" + binding.verificationSha256 + ".json";
  const file = files ? files[0] : await readBounded(join(pinned(dir), name));
  if (!file || sha(file.bytes) !== binding.verificationSha256) return null;
  if (local) privateMode(file.stat, 0o600);
  const record = validateSnapshotVerification(
    parseEvidence(file.bytes),
    binding,
    evidence,
  );
  if (!record) return null;
  const proofName = "verification-evidence-" + record.independentEvidenceSha256;
  const proof = files
    ? files[1]
    : await readBounded(join(pinned(dir), proofName), rawLimit);
  if (!proof || sha(proof.bytes) !== record.independentEvidenceSha256)
    return null;
  if (local) privateMode(proof.stat, 0o600);
  return { name, file, record, proofName, proof };
}

export async function readOsmSnapshotVerification(directory, binding) {
  const b = { ...binding };
  if (
    !digest(b.verificationSha256) ||
    typeof b.sourceReference !== "string" ||
    !/^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference)
  )
    return null;
  const id = b.sourceReference.slice(9);
  const dir = await openDir(directory, directory);
  try {
    privateMode(await dir.stat(), 0o700);
    const evidence = await readEvidence(dir, b, id, true);
    if (!evidence?.snapshot) return null;
    const pair = await readVerificationPair(dir, b, evidence, true);
    if (!pair) return null;
    const v = pair.record;
    return Object.freeze({
      node: Object.freeze(evidence.node),
      verification: Object.freeze({
        sourceProvenance: snapshotProvenance,
        verificationSha256: b.verificationSha256,
        verificationEvidenceSha256: v.independentEvidenceSha256,
        sourceReportedSnapshotAt: v.sourceReportedSnapshotAt,
        sourceReportedEditAt: v.sourceReportedEditAt,
        sourceReceivedAt: v.sourceReceivedAt,
        verifiedTitle: v.title,
        verifierSubject: v.verifierSubject,
        verifiedAt: v.verifiedAt,
        validUntil: v.validUntil,
      }),
    });
  } finally {
    await dir.close();
  }
}

// The only producer is the post-audit admin callback. No request paths.
const parent = "/var/data";
const directory = parent + "/osm-private";
const source = "/etc/secrets";
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
function requireProof(ok) {
  if (!ok) throw Error("OSM_PROVISION_INVALID");
}

function osmProvisionEnabled() {
  const env = process.env;
  if (env.CONTENT_OSM_PROVISION_ENABLED !== "1") return false;
  requireProof(
    env.RENDER === "true" &&
      env.IS_PULL_REQUEST === "false" &&
      env.RENDER_SERVICE_ID === "srv-da4hb6c9v7es7386ttt0" &&
      env.RENDER_EXTERNAL_HOSTNAME === "morro-digital-v2-staging.onrender.com",
  );
  return true;
}

function privateMode(stat, mode) {
  requireProof(
    Number(stat.uid) === process.getuid() &&
      (Number(stat.mode) & 0o7777) === mode,
  );
}

function disjoint(root) {
  requireProof(
    root !== "/" &&
      root !== directory &&
      !root.startsWith(directory + "/") &&
      !directory.startsWith(root + "/"),
  );
}

// Only the last, fixed directory may be missing. No secret access here.
export async function checkOsmProvision(plan, repositoryRoot, media) {
  if (!osmProvisionEnabled()) return false;
  const b = plan.binding;
  const d = plan.scope?.destination;
  const text = (s) => typeof s === "string" && !!s && s.trim() === s;
  requireProof(
    plan.directory === directory &&
      text(plan.target?.database) &&
      text(plan.target.serverUuid) &&
      plan.scope?.source === "destination-owner" &&
      d?.modules?.map === true &&
      axis(d.center?.latitude, 89) &&
      axis(d.center?.longitude, 180) &&
      positive(d.radiusMeters) &&
      d.radiusMeters >= 100 &&
      d.radiusMeters <= 100000 &&
      b &&
      !Array.isArray(b) &&
      Object.keys(b).sort().join(",") === draftKeys &&
      text(b.documentId) &&
      /^[A-Za-z0-9][A-Za-z0-9:_-]{1,159}$/u.test(b.documentId) &&
      text(b.destinationId) &&
      b.destinationId === d.id &&
      b.destinationId.length <= 120 &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(d.id) &&
      text(b.locale) &&
      b.locale.length <= 40 &&
      /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/u.test(b.locale) &&
      Intl.getCanonicalLocales(b.locale)[0] === b.locale &&
      text(b.title) &&
      b.title.length <= 20000 &&
      text(b.sourceReference) &&
      /^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference) &&
      positive(b.osmVersion) &&
      digest(b.fileSha256) &&
      digest(b.rawSha256),
  );
  return checkPrivateProvisionDirectory(repositoryRoot, media, true);
}

async function checkPrivateProvisionDirectory(repositoryRoot, media, draft) {
  for (const path of [repositoryRoot, ...(media ? [media] : [])]) {
    const root = resolve(path);
    disjoint(root);
    disjoint(await fs.realpath(root));
  }
  // The default media mount might be absent. A dangling alias is unsafe.
  const mount = await fs.lstat("/media").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (mount) disjoint(await fs.realpath("/media"));
  requireProof((await fs.realpath(parent)) === parent);
  requireProof((await fs.lstat(parent)).isDirectory());
  let stat;
  try {
    stat = await fs.lstat(directory);
  } catch (error) {
    if (error.code === "ENOENT" && draft) return true;
    throw error;
  }
  requireProof(
    stat.isDirectory() && (await fs.realpath(directory)) === directory,
  );
  if (draft && (stat.mode & 0o7777) === 0o2700) {
    const data = await openDir(parent, parent);
    try {
      const dir = await openDraftDirectory(data, false);
      await dir.close();
    } finally {
      await data.close();
    }
  } else privateMode(stat, 0o700);
  return true;
}

// Pin the Linux directory across rename races. Reject a missing procfs.
const pinned = (h) => "/proc/self/fd/" + h.fd;
async function openDir(path, expected) {
  const h = await fs.open(path, flags | constants.O_DIRECTORY);
  try {
    requireProof((await fs.realpath(pinned(h))) === expected);
    if (expected === directory) privateMode(await h.stat(), 0o700);
    return h;
  } catch (error) {
    await h.close();
    throw error;
  }
}

// Linux inherits SGID even for mkdir(0700). Only the personal draft
// installer may clear it, and only on the pinned, empty Render leaf.
async function openDraftDirectory(data, normalize) {
  const leaf = join(pinned(data), "osm-private");
  const dir = await fs.open(leaf, flags | constants.O_DIRECTORY);
  try {
    const initial = await dir.stat();
    const inherited = (initial.mode & 0o7777) === 0o2700;
    const check = async (mode) => {
      const current = await dir.stat();
      const named = await fs.lstat(leaf);
      requireProof(
        named.isDirectory() &&
          named.dev === initial.dev &&
          named.ino === initial.ino &&
          (await fs.realpath(pinned(data))) === parent &&
          (await fs.realpath(pinned(dir))) === directory &&
          (await fs.realpath(directory)) === directory,
      );
      privateMode(current, mode);
      if (inherited) {
        const mount = await data.stat();
        requireProof(
          current.uid === 65532 &&
            current.gid === 1000 &&
            mount.uid === 0 &&
            mount.gid === current.gid &&
            (mount.mode & 0o7777) === 0o2775 &&
            (await fs.readdir(pinned(dir))).length === 0,
        );
      }
    };
    await check(inherited ? 0o2700 : 0o700);
    if (inherited && normalize) {
      await dir.chmod(0o700);
      await dir.sync();
      await check(0o700);
    }
    return dir;
  } catch (error) {
    await dir.close();
    throw error;
  }
}

async function readBounded(path, limit = 16384) {
  const h = await fs.open(path, flags);
  try {
    const before = await h.stat({ bigint: true });
    if (!before.isFile() || before.size < 1n || before.size > BigInt(limit))
      return null;
    const size = Number(before.size);
    const bytes = Buffer.alloc(size + 1);
    const { bytesRead } = await h.read(bytes, 0, size + 1, 0);
    const after = await h.stat({ bigint: true });
    requireProof(
      bytesRead === size &&
        before.size === after.size &&
        before.mtimeNs === after.mtimeNs &&
        before.ctimeNs === after.ctimeNs,
    );
    return { bytes: bytes.subarray(0, size), stat: before };
  } finally {
    await h.close();
  }
}

async function installImmutable(dir, name, bytes, limit) {
  const file = join(pinned(dir), name);
  const verify = async (path) => {
    const installed = await readBounded(path, limit);
    requireProof(installed);
    privateMode(installed.stat, 0o600);
    requireProof(installed.bytes.equals(bytes));
  };
  try {
    await verify(file);
    await dir.sync();
    return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temp = join(pinned(dir), "." + randomUUID());
  const h = await fs.open(
    temp,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await h.writeFile(bytes);
      await h.sync();
    } finally {
      await h.close();
    }
    await verify(temp);
    try {
      await fs.link(temp, file);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  } finally {
    await fs.unlink(temp);
    await dir.sync();
  }
  await verify(file);
}

function metadata(stat) {
  return {
    uid: Number(stat.uid),
    gid: Number(stat.gid),
    mode: (Number(stat.mode) & 0o7777).toString(8),
  };
}
function failureCode(error) {
  return [
    "EACCES",
    "EPERM",
    "ENOENT",
    "ELOOP",
    "ENOTDIR",
    "EROFS",
    "ENOSPC",
    "EEXIST",
    "EXDEV",
    "EIO",
  ].includes(error?.code)
    ? error.code
    : "INVALID";
}

function currentVerification(pair) {
  const now = new Date().toISOString();
  return pair && pair.record.verifiedAt <= now && now <= pair.record.validUntil;
}

// Only the pinned staging service and its configured evidence binding. No client input,
// arbitrary paths, raw errors, document IDs, hashes or payloads in the log.
export async function osmStoragePreflight(repositoryRoot, media) {
  const report = { event: "osm.storage.preflight", stage: "config", ok: false };
  try {
    if (!osmProvisionEnabled()) return null;
    const config = JSON.parse(process.env.CONTENT_OSM_PRIVATE_JSON ?? "null");
    const input = transport();
    report.phase = input?.kind ?? "draft";
    report.transportConfigured = !!input;
    const b = input?.binding ?? config?.prepare?.binding;
    requireProof(
      config?.policy === "authorized-bindings-v1" &&
        config.directory === directory &&
        typeof b?.sourceReference === "string" &&
        /^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference) &&
        digest(b.rawSha256) &&
        digest(b.fileSha256) &&
        positive(b.osmVersion),
    );
    report.uid = process.getuid();
    report.gid = process.getgid();
    report.groups = process.getgroups();
    report.stage = "mount";
    await checkPrivateProvisionDirectory(
      repositoryRoot,
      media,
      report.phase === "draft",
    );
    report.parent = metadata(await fs.lstat(parent));
    await fs.access(parent, constants.W_OK | constants.X_OK).then(
      () => {
        report.parentWritable = true;
      },
      (err) => {
        report.parentWritable = false;
        report.parentError = failureCode(err);
      },
    );
    const leaf = await fs.lstat(directory).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (leaf) {
      report.leaf = metadata(leaf);
      await fs.access(directory, constants.W_OK | constants.X_OK);
    }
    report.stage = "source";
    if (input?.kind === "verification") {
      const dir = await openDir(directory, directory);
      try {
        const evidence = await readEvidence(
          dir,
          b,
          b.sourceReference.slice(9),
          true,
        );
        requireProof(evidence?.snapshot);
        report.stage = "verification";
        requireProof(
          currentVerification(
            await readVerificationPair(null, b, evidence, false, input.files),
          ),
        );
      } finally {
        await dir.close();
      }
    } else {
      const evidence = await readDraftSource(input, b, report);
      requireProof(
        evidence?.raw &&
          evidence.node.category &&
          evidence.node.visible !== false,
      );
    }
    if (input) report.transportVerified = true;
    report.stage = "parent";
    const data = await openDir(parent, parent);
    await data.close();
    report.stage = "permissions";
    requireProof(
      (leaf || report.parentWritable) &&
        report.uid === 65532 &&
        report.gid === 65532 &&
        report.groups.includes(1000) &&
        report.groups.every((g) => g === 1000 || g === 65532),
    );
    report.stage = "complete";
    report.ok = true;
  } catch (error) {
    report.code = failureCode(error);
  }
  return report;
}

export async function provisionOsmDraft(plan, repositoryRoot, media, within) {
  if (!osmProvisionEnabled()) return false;
  const report = { event: "osm.storage.provision", stage: "plan" };
  try {
    return await installDraft(plan, repositoryRoot, media, within, report);
  } catch (error) {
    console.warn(JSON.stringify({ ...report, code: failureCode(error) }));
    throw error;
  }
}

async function installDraft(plan, repositoryRoot, media, within, report) {
  if (!(await checkOsmProvision(plan, repositoryRoot, media))) return false;
  const b = { ...plan.binding };
  requireProof(
    typeof b.sourceReference === "string" &&
      /^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference),
  );
  const id = b.sourceReference.slice(9);
  const name = id + ".json";
  report.stage = "source";
  const evidence = await readDraftSource(transport(), b, report);
  requireProof(evidence);
  report.stage = "region";
  const { node, bytes, raw } = evidence;
  const d = plan.scope.destination;
  requireProof(
    node?.category &&
      (!Object.hasOwn(node, "visible") || node.visible === true) &&
      within(
        node.lat,
        node.lon,
        d.center.latitude,
        d.center.longitude,
        d.radiusMeters,
      ) === true,
  );
  report.stage = "parent";
  const data = await openDir(parent, parent);
  try {
    report.stage = "private-directory";
    const leaf = join(pinned(data), "osm-private");
    try {
      await fs.mkdir(leaf, { mode: 0o700 });
      await data.sync();
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const dir = await openDraftDirectory(data, true);
    try {
      // A partial installation can leave only inert, content-addressed raw bytes.
      report.stage = "raw-install";
      if (raw) await installImmutable(dir, raw.name, raw.bytes, rawLimit);
      report.stage = "envelope-install";
      await installImmutable(dir, name, bytes);
      report.stage = "readback";
      // Validate the pair again after linking the envelope to a shared snapshot.
      if (raw) requireProof(await readEvidence(dir, b, id, true));
      requireProof((await fs.realpath(pinned(dir))) === directory);
    } finally {
      await dir.close();
    }
  } finally {
    await data.close();
  }
  return true;
}

// Trusted review assets are installed only from the post-audit personal
// mutation callback. Map/public readers never invoke this producer.
export async function provisionOsmVerification(
  plan,
  doc,
  reviewer,
  repositoryRoot,
  media,
  within,
) {
  if (!osmProvisionEnabled()) return false;
  const b = plan.bindings?.[0];
  const d = plan.scope?.destination;
  requireProof(
    plan.directory === directory &&
      plan.scope?.source === "destination-owner" &&
      d?.modules?.map === true &&
      axis(d.center?.latitude, 89) &&
      axis(d.center?.longitude, 180) &&
      positive(d.radiusMeters) &&
      d.radiusMeters >= 100 &&
      d.radiusMeters <= 100000 &&
      plan.bindings?.length === 1 &&
      b &&
      Object.keys(b).sort().join(",") === reviewKeys &&
      typeof b.sourceReference === "string" &&
      /^osm:node:[1-9][0-9]{0,15}$/u.test(b.sourceReference) &&
      [b.verificationSha256, b.fileSha256, b.rawSha256].every(digest) &&
      b.destinationId === d.id &&
      doc?.kind === "place" &&
      doc.destinationId === b.destinationId &&
      doc.id === b.documentId &&
      doc.locale === b.locale &&
      doc.sourceReference === b.sourceReference &&
      doc.version === b.revision &&
      ["preview", "draft"].includes(doc.status) &&
      doc.status === b.expectedStatus &&
      doc.updatedAt === b.expectedUpdatedAt &&
      doc.fields?.osmVersion === b.osmVersion &&
      doc.fields.osmGeoSourceProvenance === snapshotProvenance &&
      doc.fields.osmGeoSourceFileSha256 === b.fileSha256 &&
      doc.fields.osmGeoSourceRawSha256 === b.rawSha256 &&
      reviewer?.verificationProvisionAuthorized === true &&
      reviewer.delegated === false &&
      reviewer.capability === "content.manage" &&
      reviewer.stepUp === "confirmed" &&
      ["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(reviewer.reviewerRole) &&
      boundedText(reviewer.reviewerSubject, 160),
  );
  await checkPrivateProvisionDirectory(repositoryRoot, media, false);
  const dir = await openDir(directory, directory);
  try {
    const id = b.sourceReference.slice(9);
    const evidence = await readEvidence(dir, b, id, true);
    requireProof(
      evidence?.snapshot &&
        evidence.snapshot.title === doc.fields.title &&
        evidence.node.lat === doc.fields.osmLatitude &&
        evidence.node.lon === doc.fields.osmLongitude &&
        within(
          evidence.node.lat,
          evidence.node.lon,
          d.center.latitude,
          d.center.longitude,
          d.radiusMeters,
        ) === true,
    );
    const valid = (pair) =>
      currentVerification(pair) &&
      pair.record.verifierSubject === reviewer.reviewerSubject;
    const input = transport();
    let pair;
    if (input) {
      requireProof(
        input.kind === "verification" && isDeepStrictEqual(input.binding, b),
      );
      pair = await readVerificationPair(null, b, evidence, false, input.files);
      requireProof(valid(pair));
    }
    let local;
    try {
      local = await readVerificationPair(dir, b, evidence, true);
      requireProof(
        valid(local) && (await fs.realpath(pinned(dir))) === directory,
      );
      return true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!input) {
      const secrets = await openDir(source, source);
      try {
        pair = await readVerificationPair(secrets, b, evidence, false);
      } finally {
        await secrets.close();
      }
      requireProof(valid(pair));
    }
    // A partial installation can leave only inert, content-addressed proof.
    await installImmutable(dir, pair.proofName, pair.proof.bytes, rawLimit);
    await installImmutable(dir, pair.name, pair.file.bytes);
    // Verify original source and both immutable files again after linking.
    const current = await readEvidence(dir, b, id, true);
    requireProof(
      current?.snapshot &&
        valid(await readVerificationPair(dir, b, current, true)) &&
        (await fs.realpath(pinned(dir))) === directory,
    );
  } finally {
    await dir.close();
  }
  return true;
}

// ITA30 and staging compatibility, physically proven on MySQL 8.4.13 and
// 8.4.11. Both share the exact full SHOW CREATE TABLE results, including
// expressions, collations, index order, visibility and all unrelated columns.
const original =
  "43b6ecad302dfb8b8b4eaa2a5279074b8a5a305aacab05828557aa28392f5040";
const installed =
  "10e249248f6b58884923868ec3b2d207581f6204c180b1838c7e261ea9d9da16";

async function inspectTable(connection, target) {
  const [rows] = await connection.query(
    `SELECT DATABASE() AS db, @@GLOBAL.server_uuid AS uuid, CONNECTION_ID() AS cid,
            VERSION() AS version, @@innodb_page_size AS pageSize,
            ENGINE AS engine, ROW_FORMAT AS rowFormat
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'content_documents'
        AND TABLE_TYPE = 'BASE TABLE'`,
  );
  const meta = rows[0];
  if (
    rows.length !== 1 ||
    !meta.db ||
    !meta.uuid ||
    meta.db !== target.database ||
    meta.uuid !== target.serverUuid ||
    !Number.isSafeInteger(meta.cid) ||
    meta.cid <= 0 ||
    connection.threadId !== meta.cid ||
    (meta.version !== "8.4.13" && meta.version !== "8.4.11") ||
    meta.pageSize !== 16384 ||
    meta.engine !== "InnoDB" ||
    meta.rowFormat !== "Dynamic"
  )
    throw Error("OSM_TARGET_UNPROVEN");
  const [result] = await connection.query(
    "SHOW CREATE TABLE content_documents",
  );
  if (result.length !== 1 || result[0].Table !== "content_documents")
    throw Error("OSM_TABLE_UNPROVEN");
  const hash = createHash("sha256")
    .update(result[0]["Create Table"])
    .digest("hex");
  if (hash !== original && hash !== installed) throw Error("OSM_SCHEMA_DRIFT");
  return { cid: meta.cid, version: meta.version, hash };
}

function audit(rows, candidate) {
  const keys = new Set();
  let unknown = 0;
  for (const row of rows) {
    if (
      row.population !== rows.length ||
      typeof row.id !== "string" ||
      !row.id ||
      typeof row.kind !== "string"
    )
      throw Error("OSM_SCAN_INCOMPLETE");
    // utf8mb4_bin uses PAD SPACE. Never rewrite or overlook a historical ID.
    if (row.id.endsWith(" ")) throw Error("OSM_DOCUMENT_ID_INVALID");
    if (candidate && row.id === candidate.documentId)
      throw Error("OSM_DOCUMENT_OCCUPIED");
    if (row.kind.trim().toLowerCase() !== "place") continue;
    const ref = row.source_reference;
    if (ref !== null && (typeof ref !== "string" || !ref.trim()))
      throw Error("OSM_SOURCE_INVALID");
    if (ref !== null && !/^osm\s*:/iu.test(ref.trim())) continue;
    const dest = row.destination_id;
    const locale = row.locale;
    if (
      row.kind !== "place" ||
      typeof dest !== "string" ||
      dest.length > 120 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(dest) ||
      typeof locale !== "string" ||
      locale.length > 40 ||
      !/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/u.test(locale)
    )
      throw Error("OSM_SCOPE_INVALID");
    const lang = locale.toLowerCase().replaceAll("_", "-");
    if (
      row.lang !== lang ||
      Intl.getCanonicalLocales(lang)[0]?.toLowerCase() !== lang
    )
      throw Error("OSM_LOCALE_AMBIGUOUS");
    const sameScope =
      candidate?.destinationId === dest &&
      candidate.locale.toLowerCase() === lang;
    if (ref === null) {
      if (sameScope) throw Error("OSM_UNKNOWN_SOURCE");
      unknown++;
      continue;
    }
    if (ref.length > 240 || !/^osm:(node|way|relation):[1-9][0-9]*$/u.test(ref))
      throw Error("OSM_SOURCE_INVALID");
    const key = [dest, ref, lang].join("|");
    if (keys.has(key)) throw Error("OSM_IDENTITY_COLLISION");
    keys.add(key);
    if (sameScope && ref === candidate.sourceReference)
      throw Error("OSM_SOURCE_OCCUPIED");
  }
  return { identities: keys.size, unknown };
}

// Dedicated read-only connection. An observation is never a write lease.
// A qualified operator must independently freeze writers before any DDL.
export async function inspectOsmIdentity(connection, target, candidate) {
  const expected = { ...target };
  const selection = candidate && { ...candidate };
  const before = await inspectTable(connection, expected);
  const [rows] = await connection.query(
    `SELECT id, destination_id, kind, source_reference, locale,
            LOWER(REPLACE(TRIM(locale), '_', '-')) AS lang,
            COUNT(*) OVER () AS population
       FROM content_documents`,
  );
  if (!Array.isArray(rows)) throw Error("OSM_SCAN_INCOMPLETE");
  const counts = audit(rows, selection);
  const after = await inspectTable(connection, expected);
  if (
    before.cid !== after.cid ||
    before.version !== after.version ||
    before.hash !== after.hash
  )
    throw Error("OSM_INSPECTION_CHANGED");
  return Object.freeze({
    index: before.hash === installed ? "installed" : "absent",
    ...counts,
  });
}
