import { describe, expect, it, vi } from "vitest";

import { runStagingPredeploy } from "./staging-predeploy.mjs";

function successfulSpawn(calls) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    const listeners = new Map();
    queueMicrotask(() => listeners.get("exit")?.(0, null));
    return {
      once(event, listener) {
        listeners.set(event, listener);
        return this;
      },
    };
  };
}

describe("staging predeploy", () => {
  it("runs auth, payments, commercial draft backfill and invariant verification in order", async () => {
    const calls = [];
    const result = await runStagingPredeploy({
      environment: {
        RENDER_SERVICE_NAME: "morro-digital-v2-staging",
      },
      spawnImpl: successfulSpawn(calls),
    });

    expect(calls).toHaveLength(12);
    expect(calls[0]?.args).toEqual(["tooling/render/staging-auth-migrate.mjs"]);
    expect(calls[1]?.args).toEqual([
      "apps/morro-digital-platform/tooling/payments-migrate.mjs",
    ]);
    expect(calls[2]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-place-backfill.mjs",
      "--apply",
    ]);
    expect(calls[3]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-draft-verify.mjs",
    ]);
    expect(calls[4]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-media-backfill.mjs",
      "--apply",
    ]);
    expect(calls[5]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-media-backfill.mjs",
    ]);
    expect(calls[6]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-description-backfill.mjs",
      "--apply",
    ]);
    expect(calls[7]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-description-backfill.mjs",
      "--verify",
    ]);
    expect(calls[8]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-cutover-audit.mjs",
    ]);
    expect(calls[9]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-publication-batch.mjs",
      "--apply",
    ]);
    expect(calls[10]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-publication-batch.mjs",
      "--verify",
    ]);
    expect(calls[11]?.args).toEqual([
      "apps/morro-digital-platform/tooling/legacy-commercial-cutover-audit.mjs",
    ]);
    expect(result).toEqual({
      contract: "MORRO-STAGING-PREDEPLOY",
      status: "pass",
      steps: [
        "auth-migrate",
        "payments-migrate",
        "legacy-commercial-draft-backfill",
        "legacy-commercial-draft-verify",
        "legacy-commercial-media-backfill-apply",
        "legacy-commercial-media-backfill-verify",
        "legacy-commercial-description-backfill-apply",
        "legacy-commercial-description-backfill-verify",
        "legacy-commercial-cutover-audit-pre-batch",
        "legacy-commercial-publication-batch-apply",
        "legacy-commercial-publication-batch-verify",
        "legacy-commercial-cutover-audit-post-batch",
      ],
    });
  });

  it("fails closed outside canonical staging", async () => {
    await expect(
      runStagingPredeploy({
        environment: {
          RENDER_SERVICE_NAME: "morro-digital-v2",
        },
        spawnImpl: vi.fn(),
      }),
    ).rejects.toThrow(/STAGING_PREDEPLOY_SERVICE_DENIED/u);
  });

  it("does not start later steps when an earlier step fails", async () => {
    const calls = [];
    const spawnImpl = (command, args, options) => {
      calls.push({ command, args, options });
      const listeners = new Map();
      queueMicrotask(() => listeners.get("exit")?.(1, null));
      return {
        once(event, listener) {
          listeners.set(event, listener);
          return this;
        },
      };
    };

    await expect(
      runStagingPredeploy({
        environment: {
          RENDER_SERVICE_NAME: "morro-digital-v2-staging",
        },
        spawnImpl,
      }),
    ).rejects.toThrow(/STAGING_PREDEPLOY_STEP_FAILED/u);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(["tooling/render/staging-auth-migrate.mjs"]);
  });
});
