import { describe, expect, it } from "vitest";
import {
  DestinationAdminService,
  MemoryDestinationRepository,
  bootstrapMorroDeSaoPauloDestination,
} from "./index.js";

const fixture = {
  id: "morro-de-sao-paulo",
  status: "active",
  locale: "pt-BR",
  timezone: "America/Bahia",
  currency: "BRL",
  branding: {
    name: "Morro Digital",
    shortName: "Morro",
    tagline: "Morro de São Paulo na palma da sua mão",
  },
  center: { lat: -13.3781, lng: -38.9132, zoom: 13.5 },
  modules: ["explore", "navigation", "assistant"],
  featureFlags: { assistant: true },
} as const;

describe("Destination owner service", () => {
  it("creates, reads and updates a versioned destination", async () => {
    let now = "2026-09-20T23:00:00.000Z";
    const service = new DestinationAdminService(
      new MemoryDestinationRepository(),
      { now: () => now },
    );
    const created = await service.create(fixture);
    expect(created).toMatchObject({ status: "created", data: { version: 1 } });

    now = "2026-09-20T23:05:00.000Z";
    const updated = await service.replace(fixture.id, {
      ...fixture,
      branding: { ...fixture.branding, tagline: "Destino atualizado" },
    });
    expect(updated).toMatchObject({
      status: "updated",
      data: { version: 2, branding: { tagline: "Destino atualizado" } },
    });
    expect(await service.read(fixture.id)).toMatchObject({
      status: "found",
      data: { version: 2 },
    });
  });

  it("rejects stale versions on replace and setStatus after an intervening update", async () => {
    const service = new DestinationAdminService(
      new MemoryDestinationRepository(),
    );
    await service.create(fixture);
    const saved = await service.setStatus(fixture.id, "suspended", 1);
    expect(saved).toMatchObject({ status: "updated", data: { version: 2 } });
    const conflict = { status: "conflict", error: "DESTINATION_STALE_VERSION" };
    expect(await service.replace(fixture.id, fixture, 1)).toEqual(conflict);
    expect(await service.setStatus(fixture.id, "active", 1)).toEqual(conflict);
    expect(await service.read(fixture.id)).toMatchObject({
      data: { version: 2, status: "suspended" },
    });
  });

  it("rejects duplicate creation and invalid identifiers", async () => {
    const service = new DestinationAdminService(
      new MemoryDestinationRepository(),
    );
    expect((await service.create(fixture)).status).toBe("created");
    expect((await service.create(fixture)).status).toBe("conflict");
    expect(await service.read("../root")).toEqual({
      status: "invalid",
      error: "DESTINATION_INVALID_ID",
    });
  });
});

describe("Morro destination bootstrap", () => {
  it("is idempotent and preserves an existing governed destination", async () => {
    const service = new DestinationAdminService(
      new MemoryDestinationRepository(),
    );
    const first = await bootstrapMorroDeSaoPauloDestination(service);
    const second = await bootstrapMorroDeSaoPauloDestination(service);
    expect(first.status).toBe("created");
    expect(second).toMatchObject({ status: "found", data: { version: 1 } });
    expect(await service.list()).toHaveLength(1);
  });
});

describe("owner write policy", () => {
  it.each(["lat", "lng", "zoom"])(
    "P2 validates raw %s without coercion on create and replace",
    async (field) => {
      const service = new DestinationAdminService(
        new MemoryDestinationRepository(),
      );
      const first = {
        ...fixture,
        id: "itacare",
        center: { lat: 0, lng: 0, zoom: 0 },
      };
      expect(await service.create(first)).toMatchObject({
        status: "created",
        data: { center: first.center, version: 1 },
      });
      for (const value of [
        null,
        "",
        "  ",
        false,
        true,
        [],
        [0],
        {},
        "0",
        "0x10",
        NaN,
        Infinity,
        -Infinity,
        undefined,
      ]) {
        const center = { ...first.center, [field]: value };
        expect
          .soft(
            (await service.create({ ...first, id: "ilheus", center })).status,
          )
          .toBe("invalid");
        expect
          .soft(
            (await service.replace(first.id, { ...first, center }, 1)).status,
          )
          .toBe("invalid");
      }
      expect(await service.read("ilheus")).toEqual({ status: "not_found" });
      expect(await service.read(first.id)).toMatchObject({
        data: { center: first.center, version: 1 },
      });
    },
  );
  it("rejects both flag conflicts and invalid latitudes on create and replace", async () => {
    const service = new DestinationAdminService(
      new MemoryDestinationRepository(),
    );
    const bad = [
      { modules: ["map"], featureFlags: { map: false } },
      { modules: ["navigation"], featureFlags: { assistant: true } },
      ...[null, "", "  ", false, [], -90, 89.01].map((lat) => ({
        center: { ...fixture.center, lat },
      })),
    ];
    for (const change of bad)
      expect
        .soft((await service.create({ ...fixture, ...change })).status)
        .toBe("invalid");
    const valid = {
      ...fixture,
      modules: [],
      featureFlags: { map: false, extension: true },
    };
    expect((await service.create(valid)).status).toBe("created");
    for (const change of bad)
      expect
        .soft(
          (await service.replace(fixture.id, { ...fixture, ...change }, 1))
            .status,
        )
        .toBe("invalid");
    expect(await service.read(fixture.id)).toMatchObject({
      data: { version: 1, modules: [], featureFlags: valid.featureFlags },
    });
  });
  it("preserves historical suspension and checks CAS before reactivation", async () => {
    const repo = new MemoryDestinationRepository();
    const suspendedAt = "2026-12-26T00:00:00.000Z";
    const service = new DestinationAdminService(repo, {
      now: () => suspendedAt,
    });
    const legacy = {
      ...fixture,
      modules: ["map"],
      featureFlags: { map: false },
      center: { ...fixture.center, lat: 90 },
      version: 1,
      createdAt: "old",
      updatedAt: "old",
    };
    await repo.create(legacy);
    expect((await service.list())[0]).toEqual(legacy);
    expect((await service.setStatus(fixture.id, "suspended", 1)).status).toBe(
      "updated",
    );
    expect((await service.setStatus(fixture.id, "active", 1)).status).toBe(
      "conflict",
    );
    expect((await service.setStatus(fixture.id, "active", 2)).status).toBe(
      "invalid",
    );
    expect(await service.read(fixture.id)).toMatchObject({
      data: {
        ...legacy,
        version: 2,
        status: "suspended",
        updatedAt: suspendedAt,
      },
    });
  });
});

it("rejects a future version before reactivation can overwrite a concurrent edit", async () => {
  const repo = new MemoryDestinationRepository();
  const service = new DestinationAdminService(repo);
  const first = {
    ...fixture,
    status: "suspended" as const,
    version: 1,
    createdAt: "t1",
    updatedAt: "t1",
  };
  await repo.create(first);
  const next = {
    ...first,
    version: 2,
    updatedAt: "t2",
    branding: { ...first.branding, name: "Revisão concorrente" },
  };
  // get() has captured v1. Commit v2 before setStatus resumes.
  const pending = service.setStatus(first.id, "active", 2);
  expect(await repo.replace(first, next)).toBe(true);
  expect(await pending).toEqual({
    status: "conflict",
    error: "DESTINATION_STALE_VERSION",
  });
  expect(await repo.get(first.id)).toEqual(next);
});

it("binds a shared publication to exactly one winning version and revokes on suspension", async () => {
  const service = new DestinationAdminService(
    new MemoryDestinationRepository(),
  );
  const host = "shared.example";
  const draft = {
    ...fixture,
    id: "ilheus",
    status: "suspended",
    modules: ["map"],
    featureFlags: { map: true },
    center: {
      lat: -14.79,
      lng: -39.04,
      zoom: 13,
      publication: { countryCode: "BR", radiusMeters: 18000, binding: null },
    },
  };
  const publish = { ...draft, status: "active" };
  for (const publication of [
    { ...draft.center.publication, countryCode: "br" },
    { ...draft.center.publication, radiusMeters: 0 },
    {
      ...draft.center.publication,
      binding: { destinationId: draft.id, host, version: 2 },
    },
  ])
    expect(
      (
        await service.create({
          ...draft,
          center: { ...draft.center, publication },
        })
      ).status,
    ).toBe("invalid");
  expect((await service.create(publish)).status).toBe("invalid");
  expect(await service.create(draft)).toMatchObject({
    status: "created",
    data: { version: 1 },
  });
  expect((await service.replace(draft.id, publish, 1)).status).toBe("invalid");
  expect(
    (await service.replace(draft.id, { ...publish, id: "itacare" }, 1, host))
      .status,
  ).toBe("invalid");
  expect(
    (
      await service.replace(
        draft.id,
        { ...publish, modules: [], featureFlags: {} },
        1,
        host,
      )
    ).status,
  ).toBe("invalid");
  const writes = await Promise.all([
    service.replace(draft.id, publish, 1, host),
    service.replace(draft.id, publish, 1, host),
  ]);
  expect(writes.map((write) => write.status).sort()).toEqual([
    "conflict",
    "updated",
  ]);
  expect(await service.read(draft.id)).toMatchObject({
    data: {
      version: 2,
      center: {
        publication: { binding: { destinationId: "ilheus", host, version: 2 } },
      },
    },
  });
  expect(await service.setStatus(draft.id, "suspended", 2)).toMatchObject({
    data: { version: 3, center: { publication: { binding: null } } },
  });
  expect((await service.setStatus(draft.id, "active", 3)).status).toBe(
    "invalid",
  );
  expect((await service.replace(draft.id, publish, 2, host)).status).toBe(
    "conflict",
  );
  expect(await service.read(draft.id)).toMatchObject({
    data: { version: 3, status: "suspended" },
  });
});
