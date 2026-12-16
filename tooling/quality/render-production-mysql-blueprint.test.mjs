import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import "./production-mysql-dr-contract.test.mjs";
import { assertApprovedMysqlGosuBuilder } from "./mysql-gosu-approved-builders.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const checker = "tooling/quality/check-render-production-mysql-blueprint.mjs";
const fixtures = [
  checker,
  "tooling/quality/mysql-gosu-approved-builders.mjs",
  "render.yaml",
  "tooling/render/mysql-production/Dockerfile",
  "tooling/render/mysql-production/morro-memory.cnf",
  "tooling/render/mysql-production/01-init-databases.sh",
  "tooling/render/mysql-production/readback.sh",
  "tooling/render/mysql-production/runtime-users.sh",
  "tooling/render/mysql-production/runtime-users-entrypoint.sh",
];

function runCheck(t, mutate = () => {}) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "morro-production-mysql-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  for (const file of fixtures) {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(directory, file));
  }

  mutate(directory);

  return spawnSync(process.execPath, [path.join(directory, checker)], {
    cwd: directory,
    encoding: "utf8",
    timeout: 10_000,
  });
}

function rejects(result, expected) {
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, expected);
}

test("production MySQL Blueprint satisfies bootstrap and application cutover wiring", (t) => {
  const result = runCheck(t);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
});

test("canonical bootstrap polling tolerates Render visibility lag", () => {
  const source = fs.readFileSync(
    path.join(
      root,
      ".github/workflows/production-mysql-canonical-bootstrap.yml",
    ),
    "utf8",
  );
  assert.match(source, /deploys\?limit=20/u);
  assert.match(source, /if ! api_get/u);
  assert.doesNotMatch(source, /deploys\/\$deploy_id/u);

  const guardedCurlReads = [
    ...source.matchAll(/if ! curl --fail-with-body --silent --show-error/gu),
  ].map((match) => source.slice(match.index, match.index + 1_200));
  assert.ok(guardedCurlReads.length >= 2);
  assert.ok(
    guardedCurlReads.some((block) =>
      block.includes("$api/services/$BOOTSTRAP_SERVICE_ID/jobs/$job_id"),
    ),
  );
  assert.ok(
    guardedCurlReads.some(
      (block) =>
        block.includes('--data-urlencode "resource=$job_id"') &&
        block.includes("$api/logs"),
    ),
  );
});

test("production MySQL must remain in Virginia", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(directory, "render.yaml");
      fs.writeFileSync(
        file,
        fs
          .readFileSync(file, "utf8")
          .replace("region: virginia", "region: oregon"),
      );
    }),
    /region: virginia/u,
  );
});

test("business owner password cannot be omitted", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(directory, "render.yaml");
      fs.writeFileSync(
        file,
        fs
          .readFileSync(file, "utf8")
          .replace(
            "- key: BUSINESS_DATABASE_PASSWORD",
            "- key: OMITTED_BUSINESS_DATABASE_PASSWORD",
          ),
      );
    }),
    /BUSINESS_DATABASE_PASSWORD/u,
  );
});

test("shared morro_app ownership is forbidden", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/01-init-databases.sh",
      );
      fs.appendFileSync(file, "\n# morro_app\n");
    }),
    /shared broad production database user/u,
  );
});

test("runtime database credentials are distinct from bootstrap owners", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(directory, "render.yaml");
      const source = fs.readFileSync(file, "utf8");
      fs.writeFileSync(
        file,
        source.replace(
          "      - key: BUSINESS_RUNTIME_DATABASE_USER\n        value: morro_business_runtime\n",
          "      - key: BUSINESS_RUNTIME_DATABASE_USER\n        value: morro_business\n",
        ),
      );
    }),
    /BUSINESS_RUNTIME_DATABASE_USER/u,
  );
});

test("runtime users cannot receive owner privileges", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/runtime-users.sh",
      );
      fs.appendFileSync(file, "\n# GRANT ALL PRIVILEGES\n");
    }),
    /runtime-user proof must remain read-only/u,
  );
});

test("bootstrap database credentials require the dedicated background worker", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(directory, "render.yaml");
      const source = fs.readFileSync(file, "utf8");
      const start = source.indexOf(
        "  - type: worker\n    name: morro-digital-v2-production-db-bootstrap\n",
      );
      const end = source.indexOf("  - type: web\n    name: morro-digital-v2\n");
      assert.ok(start >= 0 && end > start);
      fs.writeFileSync(file, source.slice(0, start) + source.slice(end));
    }),
    /morro-digital-v2-production-db-bootstrap/u,
  );
});

test("production web service requires every canonical server-only database URL", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(directory, "render.yaml");
      fs.writeFileSync(
        file,
        fs
          .readFileSync(file, "utf8")
          .replace(
            "      - key: BUSINESS_DATABASE_URL\n        sync: false\n",
            "",
          ),
      );
    }),
    /BUSINESS_DATABASE_URL/u,
  );
});

test("production web service cannot receive bootstrap database credentials", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(directory, "render.yaml");
      fs.writeFileSync(
        file,
        fs
          .readFileSync(file, "utf8")
          .replace(
            "      - key: HOST\n        value: 0.0.0.0\n",
            "      - key: HOST\n        value: 0.0.0.0\n      - key: PRODUCTION_BUSINESS_DATABASE_PASSWORD\n        value: forbidden\n",
          ),
      );
    }),
    /bootstrap owner credentials must not be exposed/u,
  );
});

test("bootstrap phase cannot cut the production start command over", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(directory, "render.yaml");
      fs.writeFileSync(
        file,
        fs
          .readFileSync(file, "utf8")
          .replace(
            "startCommand: node apps/morro-digital-platform/tooling/dev-server.mjs",
            "startCommand: node tooling/render/with-production-mysql-env.mjs node apps/morro-digital-platform/tooling/dev-server.mjs",
          ),
      );
    }),
    /startCommand/u,
  );
});

test("commented MySQL pin cannot satisfy the production image contract", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/Dockerfile",
      );
      const source = fs.readFileSync(file, "utf8");
      fs.writeFileSync(
        file,
        source.replace(
          "FROM mysql:8.4@sha256:0744ee5ef89ce6ccfa13de3e579fe6b9e27f93dd70da9c06d2c908b1b193fb8d",
          "# FROM mysql:8.4@sha256:0744ee5ef89ce6ccfa13de3e579fe6b9e27f93dd70da9c06d2c908b1b193fb8d\nFROM mysql:8.3",
        ),
      );
    }),
    /pinned MySQL 8\.4 image/u,
  );
});

test("production initializer must escape SQL identifier backticks", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/01-init-databases.sh",
      );
      const source = fs.readFileSync(file, "utf8");
      fs.writeFileSync(
        file,
        source.replaceAll("\\`$database\\`", "`$database`"),
      );
    }),
    /escaped SQL database identifier/u,
  );
});

test("production readback must cover all thirteen canonical domains", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/readback.sh",
      );
      const source = fs.readFileSync(file, "utf8");
      fs.writeFileSync(
        file,
        source.replace(
          "AUTH AUDIT DESTINATIONS CONTENT BUSINESS ORDERING FINANCIAL TICKETING NOTIFICATIONS AFFILIATES ANALYTICS CRM COMMERCE",
          "AUTH AUDIT DESTINATIONS CONTENT ORDERING FINANCIAL TICKETING NOTIFICATIONS AFFILIATES ANALYTICS CRM COMMERCE",
        ),
      );
    }),
    /MORRO-PRODUCTION-MYSQL-READBACK|DOMAINS/u,
  );
});

test("production readback cannot use root authority", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/readback.sh",
      );
      fs.appendFileSync(file, "\n# MYSQL_ROOT_PASSWORD\n");
    }),
    /readback must use domain owners only/u,
  );
});

test("production readback must verify the full 156-denial matrix", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/readback.sh",
      );
      const source = fs.readFileSync(file, "utf8");
      fs.writeFileSync(
        file,
        source.replace(
          '[ "$denied_count" -eq 156 ]',
          '[ "$denied_count" -eq 13 ]',
        ),
      );
    }),
    /156/u,
  );
});

test("production readback must prove the exact Render git commit", (t) => {
  rejects(
    runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/readback.sh",
      );
      const source = fs.readFileSync(file, "utf8");
      fs.writeFileSync(
        file,
        source.replaceAll("RENDER_GIT_COMMIT", "OMITTED_COMMIT"),
      );
    }),
    /RENDER_GIT_COMMIT/u,
  );
});

const approvedGosuBuilders = [
  "golang:1.26.9-bookworm@sha256:d9c68c2c51161e12fd77e4c6320687c9cd86e1af1e3ad6e6cd63ff970641453c",
  "golang:1.26.10-bookworm@sha256:632dff7351799a5a9954a48dc06670ade72ee44e8c351cdc0e5a57af2fea21af",
  "golang:1.26.12-bookworm@sha256:3b99e9aac875be108f84977411858dff8155b1ee26f154a4c025139f7b3353ff",
];

function replaceBuilder(source, line) {
  return line + source.slice(source.indexOf("\n"));
}

for (const image of approvedGosuBuilders) {
  test(`production validator accepts the exact transitional builder ${image}`, (t) => {
    const line = `FROM ${image} AS gosu-builder`;
    assert.doesNotThrow(() => assertApprovedMysqlGosuBuilder(line + "\n"));
    const result = runCheck(t, (directory) => {
      const file = path.join(
        directory,
        "tooling/render/mysql-production/Dockerfile",
      );
      fs.writeFileSync(
        file,
        replaceBuilder(fs.readFileSync(file, "utf8"), line),
      );
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
  });
}

const [legacyBuilder, patchedBuilder, currentBuilder] = approvedGosuBuilders;
const invalidGosuBuilders = [
  [
    "unknown current digest",
    `FROM ${currentBuilder.replace(/sha256:[0-9a-f]{64}/u, "sha256:" + "f".repeat(64))} AS gosu-builder`,
  ],
  [
    "current tag with old digest",
    `FROM ${patchedBuilder.replace("1.26.10", "1.26.12")} AS gosu-builder`,
  ],
  ["unpinned image", "FROM golang:1.26.10-bookworm AS gosu-builder"],
  [
    "unknown tag",
    `FROM ${patchedBuilder.replace("1.26.10", "1.26.11")} AS gosu-builder`,
  ],
  [
    "unknown digest",
    `FROM golang:1.26.10-bookworm@sha256:${"0".repeat(64)} AS gosu-builder`,
  ],
  [
    "swapped tag and digest",
    `FROM ${legacyBuilder.replace("1.26.9", "1.26.10")} AS gosu-builder`,
  ],
  [
    "commented pin",
    `# FROM ${patchedBuilder} AS gosu-builder\nFROM golang:latest AS gosu-builder`,
  ],
  ["wrong stage alias", `FROM ${patchedBuilder} AS unrelated-builder`],
  [
    "duplicate stage",
    `FROM ${patchedBuilder} AS gosu-builder\nFROM golang:latest AS gosu-builder`,
  ],
  [
    "duplicate continued stage",
    `FROM ${patchedBuilder} AS gosu-builder\nFROM golang:latest \\\n AS gosu-builder`,
  ],
  [
    "duplicate mixed-case stage",
    `FROM ${patchedBuilder} AS gosu-builder\nfrom golang:latest as GOSU-BUILDER`,
  ],
];

for (const [label, line] of invalidGosuBuilders) {
  test(`production and DR builder validator rejects ${label}`, (t) => {
    assert.throws(
      () => assertApprovedMysqlGosuBuilder(line + "\n"),
      /pinned Go builder image/u,
    );
    rejects(
      runCheck(t, (directory) => {
        const file = path.join(
          directory,
          "tooling/render/mysql-production/Dockerfile",
        );
        fs.writeFileSync(
          file,
          replaceBuilder(fs.readFileSync(file, "utf8"), line),
        );
      }),
      /pinned Go builder image/u,
    );
  });
}
