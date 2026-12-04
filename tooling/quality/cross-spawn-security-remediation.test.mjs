import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const lock = await readFile("pnpm-lock.yaml", "utf8");
const require = createRequire(import.meta.url);
const eslintRequire = createRequire(require.resolve("eslint"));

test("CVE-2026-137197: all cross-spawn resolutions use the patched release", () => {
  assert.equal(pkg.pnpm.overrides["cross-spawn"], "7.1.1");
  const versions = [...lock.matchAll(/^  cross-spawn@([^:]+):/gmu)].map(
    ([, version]) => version,
  );
  assert.ok(versions.length > 0);
  assert.deepEqual([...new Set(versions)], ["7.1.1"]);
  const references = [...lock.matchAll(/^\s+cross-spawn:\s+([^\s]+)$/gmu)].map(
    ([, version]) => version,
  );
  assert.ok(references.length > 0);
  assert.deepEqual([...new Set(references)], ["7.1.1"]);
});

test("ESLint resolves the patched cross-spawn and preserves ordinary argument handling", async () => {
  const entry = eslintRequire.resolve("cross-spawn");
  const actual = JSON.parse(
    await readFile(join(dirname(entry), "package.json"), "utf8"),
  );
  assert.equal(actual.version, "7.1.1");
  const spawn = eslintRequire("cross-spawn");
  const args = ["hello world", 'quoted "value"', "a&b"];
  const result = spawn.sync(
    process.execPath,
    ["-e", "console.log(JSON.stringify(process.argv.slice(1)))", ...args],
    {
      encoding: "utf8",
      shell: false,
      timeout: 5000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
});
