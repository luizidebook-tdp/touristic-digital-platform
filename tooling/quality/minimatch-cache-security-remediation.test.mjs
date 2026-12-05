import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const lock = await readFile("pnpm-lock.yaml", "utf8");
const require = createRequire(import.meta.url);
const eslintRequire = createRequire(require.resolve("eslint"));
const { minimatch } = eslintRequire("minimatch");

test("all minimatch consumers use the patched version", () => {
  assert.equal(pkg.pnpm.overrides.minimatch, "11.0.10");
  const versions = [...lock.matchAll(/^  minimatch@([^:]+):/gmu)].map(
    ([, version]) => version,
  );
  assert.ok(versions.length > 0);
  assert.deepEqual([...new Set(versions)], ["11.0.10"]);
  const references = [...lock.matchAll(/^\s+minimatch:\s+([^\s]+)$/gmu)].map(
    ([, version]) => version,
  );
  assert.ok(references.length > 0);
  assert.deepEqual([...new Set(references)], ["11.0.10"]);
});

test("untrusted option keys cannot change unrelated default matcher behavior", () => {
  const pattern = "tdp-cache-regression.txt";
  const filename = "TDP-CACHE-REGRESSION.TXT";
  const options = JSON.parse('{"__proto__":{"nocase":true}}');
  minimatch(filename, pattern, options);
  assert.equal(minimatch(filename, pattern), false);
  assert.equal(minimatch(filename, pattern, { nocase: true }), true);
  assert.equal(minimatch("src/view.js", "src/**/*.js"), true);
  assert.equal(minimatch("src/view.css", "src/**/*.js"), false);
});
