import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflow = readFileSync(
  new URL(
    "../../.github/workflows/morro-performance-budget.yml",
    import.meta.url,
  ),
  "utf8",
);
const payload = '{"status":"diagnostic","measurement":123,"passed":false}\n';

// Read the committed producer bodies, including their heredoc and arguments.
// Keep this extractor deliberately limited to the workflow's literal run blocks.
function producerStep(name) {
  const lines = workflow.split("\n");
  const marker = `      - name: ${name}`;
  assert.equal(lines.filter((line) => line === marker).length, 1);
  const start = lines.indexOf(marker);
  const end = lines.findIndex(
    (line, index) => index > start && /^      - /.test(line),
  );
  const block = lines.slice(start + 1, end < 0 ? undefined : end);
  const run = block.indexOf("        run: |");
  assert.ok(run >= 0, "expected literal run block");
  const body = [];
  for (const line of block.slice(run + 1)) {
    if (line.trim() && !line.startsWith("          ")) break;
    body.push(line.slice(10));
  }
  return {
    shell: block.find((line) => line.startsWith("        shell: "))?.trim(),
    body: body.join("\n"),
  };
}

function execute(step, reportName, producerStatus, teeStatus, prefix = "") {
  const directory = mkdtempSync(join(tmpdir(), "performance-pipeline-"));
  try {
    const bin = join(directory, "bin");
    const reports = join(directory, "reports");
    const marker = join(directory, "producer-invoked");
    mkdirSync(bin);
    mkdirSync(reports);
    writeFileSync(
      join(bin, "node"),
      '#!/bin/sh\nprintf invoked > "$PRODUCER_MARKER"\nprintf "%s" "$PRODUCER_JSON"\nexit "$PRODUCER_STATUS"\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(bin, "tee"),
      '#!/bin/sh\n/usr/bin/tee "$@"\nstatus=$?\n[ "$status" -eq 0 ] || exit "$status"\nexit "$TEE_STATUS"\n',
      { mode: 0o755 },
    );
    const script = join(directory, "step.sh");
    // Change only the output directory; the producer pipeline remains verbatim.
    writeFileSync(
      script,
      prefix + step.body.replaceAll("/tmp/morro-performance", reports),
    );
    // Match Actions' explicit bash contract; the historical default only had -e.
    const flags = ["--noprofile", "--norc", "-e"];
    if (step.shell === "shell: bash") flags.push("-o", "pipefail");
    const result = spawnSync("/bin/bash", [...flags, script], {
      encoding: "utf8",
      timeout: 5000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        PRODUCER_JSON: payload,
        PRODUCER_STATUS: String(producerStatus),
        TEE_STATUS: String(teeStatus),
        PRODUCER_MARKER: marker,
      },
    });
    assert.ifError(result.error);
    const report = join(reports, reportName);
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      report: existsSync(report) ? readFileSync(report, "utf8") : null,
      invoked: existsSync(marker),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const [name, reportName, command] of [
  [
    "Measure browser startup budgets",
    "runtime-budget.json",
    "node <<'NODE' | tee",
  ],
  [
    "Enforce Morro Digital asset budgets",
    "report.json",
    "node tooling/performance/check-morro-digital-budget.mjs |",
  ],
]) {
  const step = producerStep(name);
  test(`${name}: explicit bash and inline pipefail protect the real producer`, () => {
    assert.equal(step.shell, "shell: bash");
    assert.match(step.body, /^set -o pipefail\n/);
    assert.ok(step.body.includes(command));
  });
  for (const [producer, tee, expected] of [
    [0, 0, 0],
    [1, 0, 1],
    [0, 1, 1],
  ]) {
    test(`${name}: producer ${producer}, tee ${tee}`, () => {
      const result = execute(step, reportName, producer, tee);
      assert.equal(result.status, expected, result.stderr);
      assert.equal(result.invoked, true);
      assert.equal(result.report, payload);
      assert.equal(result.stdout, payload);
    });
  }
  test(`${name}: preceding shell failure aborts before the producer`, () => {
    const result = execute(step, reportName, 0, 0, "false\n");
    assert.notEqual(result.status, 0);
    assert.equal(result.invoked, false);
    assert.equal(result.report, null);
  });
  test(`${name}: historical default masks producer failure`, () => {
    const historical = {
      shell: undefined,
      body: step.body.replace(/^set -o pipefail\n/, ""),
    };
    const result = execute(historical, reportName, 1, 0);
    assert.equal(
      result.status,
      0,
      "historical mutation must reproduce the defect",
    );
    assert.equal(result.report, payload);
    assert.equal(result.stdout, payload);
  });
}

test("diagnostic report artifacts remain unconditional", () => {
  const upload = workflow.slice(
    workflow.indexOf("      - uses: actions/upload-artifact@"),
  );
  assert.match(upload, /\n        if: always\(\)/);
  assert.ok(upload.includes("/tmp/morro-performance/report.json"));
  assert.ok(upload.includes("/tmp/morro-performance/runtime-budget.json"));
  assert.match(upload, /if-no-files-found: error/);
});
