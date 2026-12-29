import {
  createEditorialMapLoader,
  createSourceReportedOsmLoader,
  createPublicPlaceMapClient,
} from "./public-place-map-client-v2.js";
import { expect, test } from "vitest";

const ita = "itacare",
  morro = "morro-de-sao-paulo";
const center = { latitude: 1, longitude: 2 };
function context(id: string) {
  return {
    source: "destination-owner" as const,
    destination: {
      id,
      name: "Fixture",
      center,
      radiusMeters: 3000,
      modules: { map: true },
      countryCode: "BR",
      timezone: "America/Bahia",
      currency: "BRL",
    },
  };
}
function row(destinationId: string, id = "91") {
  const sourceReference = "osm:node:" + id;
  return {
    kind: "editorial",
    category: "beaches",
    destinationId,
    locale: "pt-br",
    sourceReference,
    editorialKey: ["editorial", destinationId, "pt-br", sourceReference].join(
      ":",
    ),
    revision: 7,
    osmVersion: 3,
    role: "representative",
    ...center,
    creditText: "© OpenStreetMap contributors · ODbL-1.0",
    fields: {
      title: "Praía <b>Teste</b>",
      description: "<img onerror=bad>",
      attribution: "© OpenStreetMap contributors",
      license: "ODbL-1.0",
      attributionUrl: "https://www.openstreetmap.org/copyright",
    },
  };
}
const page = (item: unknown, nextCursor: string | null = null) => ({
  collectionVersion: "a".repeat(64),
  items: [item],
  nextCursor,
});
const box = [1.99, 0.99, 2.01, 1.01] as const;
const cursor = "editorial1|itacare|pt-br|osm:node:91";
const lifetime = () => new AbortController().signal;
const fixtureUrl = (url: RequestInfo | URL) =>
  new URL(url instanceof Request ? url.url : url, "https://fixture.invalid");
const first = () => page(row(ita), cursor);
test("follows contextual pages and gives ITA43 only the full result", async () => {
  const urls: URL[] = [];
  const load = createEditorialMapLoader(async (url, options) => {
    expect(options).toMatchObject({
      method: "GET",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
    });
    const u = fixtureUrl(url);
    urls.push(u);
    expect(u.pathname).toBe("/d/itacare/api/places/v1/map");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      projection: "editorial",
      destinationId: ita,
      locale: "pt-br",
      bbox: box.join(","),
      limit: "1",
      ...(urls.length === 2 ? { cursor } : {}),
    });
    return Response.json(urls.length === 1 ? first() : page(row(ita, "92")));
  });
  const result = await load(context(ita), "pt-BR", box, lifetime(), 1);
  expect(urls).toHaveLength(2);
  expect(result.search("praia")).toHaveLength(2);
  const b = row(ita, "92");
  const item = result.fromLink(
    new URLSearchParams({ editorial: b.editorialKey }),
  );
  expect(item).toMatchObject({
    creditText: b.creditText,
    role: "representative",
    revision: 7,
    osmVersion: 3,
  });
  expect(item).not.toHaveProperty("placeId");
});
test("no partial result on second page 503, foreign item, repeat, loop or false end", async () => {
  for (const bad of [
    new Response(null, { status: 503 }),
    Response.json(page(row(morro, "92"))),
    Response.json(page(row(ita))),
    Response.json(page(row(ita, "92"), cursor)),
    Response.json({ items: [], nextCursor: null }),
    Response.json(page({ ...row(ita, "92"), longitude: 2.02 })),
    Response.json(page({ ...row(ita, "92"), revision: 0 })),
  ]) {
    let calls = 0;
    const load = createEditorialMapLoader(async () =>
      ++calls === 1 ? Response.json(first()) : bad,
    );
    await expect(
      load(context(ita), "pt-BR", box, lifetime(), 1),
    ).rejects.toThrow(
      bad.status === 503 ? "EDITORIAL_HTTP_503" : "EDITORIAL_INVALID_PAGE",
    );
    expect(calls).toBe(2);
  }
});
test("rejects cursor from another destination or locale before forwarding", async () => {
  for (const key of [
    cursor.replace(ita, morro),
    cursor.replace("pt-br", "en"),
    "foreign",
  ]) {
    let calls = 0;
    const load = createEditorialMapLoader(async () => {
      calls++;
      return Response.json(page(row(ita), key));
    });
    await expect(
      load(context(ita), "pt-BR", box, lifetime(), 1),
    ).rejects.toThrow("EDITORIAL_INVALID_PAGE");
    expect(calls).toBe(1);
  }
});
test("replacement aborts prior request even with transport ignoring abort", async () => {
  let finish!: (r: Response) => void;
  let old: AbortSignal | null | undefined;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const load = createEditorialMapLoader(async (_, opts) => {
    if (!old) {
      old = opts?.signal;
      return pending;
    }
    return Response.json(page(row(morro)));
  });
  const late = load(context(ita), "pt-BR", box, lifetime());
  const next = await load(context(morro), "pt-BR", box, lifetime());
  expect(old?.aborted).toBe(true);
  finish(Response.json(first()));
  await expect(late).rejects.toMatchObject({ name: "AbortError" });
  expect(next.search().map((x) => x.destinationId)).toEqual([morro]);
});
test("language, radius, external cancellation and mutation invalidate a load", async () => {
  const scope = context(ita);
  const life = new AbortController();
  let n = 0;
  const load = createEditorialMapLoader(async () => {
    if (++n === 4) scope.destination.radiusMeters++;
    return Response.json(
      page(
        n === 1
          ? row(ita)
          : {
              ...row(ita),
              locale: "en",
              editorialKey: row(ita).editorialKey.replace("pt-br", "en"),
            },
      ),
    );
  });
  const one = await load(scope, "pt-BR", box, lifetime());
  expect(one.search()).toHaveLength(1);
  const two = await load(scope, "en", box, lifetime());
  expect(two.search()).toHaveLength(1);
  scope.destination.radiusMeters = 2000;
  const three = await load(scope, "en", box, life.signal);
  expect(three.search()).toHaveLength(1);
  life.abort();
  expect(one.search()).toEqual([]);
  expect(two.search()).toEqual([]);
  expect(three.search()).toEqual([]);
  await expect(load(scope, "pt-BR", box, lifetime())).rejects.toMatchObject({
    name: "AbortError",
  });
});
test("legacy commercial request keeps its original path and query", async () => {
  const client = createPublicPlaceMapClient(async (url) => {
    const u = fixtureUrl(url);
    expect(u.pathname).toBe("/api/places/v1/map");
    expect(u.searchParams.has("projection")).toBe(false);
    return Response.json({ items: [], nextCursor: null });
  });
  await expect(
    client.listMap({ destinationId: morro, bbox: box, zoom: 12 }),
  ).resolves.toEqual({ items: [], nextCursor: null });
});
test("late failure cannot replace fresh empty success with an error", async () => {
  let reject!: (e: Error) => void;
  let calls = 0;
  const load = createEditorialMapLoader(async () =>
    ++calls === 1
      ? new Promise<Response>((_, fail) => {
          reject = fail;
        })
      : Response.json({ items: [], nextCursor: null }),
  );
  const old = load(context(ita), "pt-BR", box, lifetime());
  const empty = await load(context(morro), "pt-BR", box, lifetime());
  reject(Error("late"));
  await expect(old).rejects.toMatchObject({ name: "AbortError" });
  expect(empty.search()).toEqual([]);
});

test("collection version is mandatory on first and last pages and mismatch never retries", async () => {
  for (const [firstVersion, lastVersion, calls, error] of [
    [undefined, "a".repeat(64), 1, "EDITORIAL_INVALID_PAGE"],
    ["a".repeat(64), undefined, 2, "EDITORIAL_INVALID_PAGE"],
    ["a".repeat(64), "A".repeat(64), 2, "EDITORIAL_INVALID_PAGE"],
    ["a".repeat(64), "b".repeat(64), 2, "EDITORIAL_COLLECTION_CHANGED"],
  ] as const) {
    let attempts = 0;
    const load = createEditorialMapLoader(async () =>
      Response.json(
        ++attempts === 1
          ? { ...first(), collectionVersion: firstVersion }
          : { ...page(row(ita, "92")), collectionVersion: lastVersion },
      ),
    );
    await expect(
      load(context(ita), "pt-BR", box, lifetime(), 1),
    ).rejects.toThrow(error);
    expect(attempts).toBe(calls);
  }
});

const sourceRow = (ref = "osm:node:91") => ({
  kind: "osm-source-reported",
  sourceReference: ref,
  osmVersion: 3,
  title: "Fixture",
  category: "hotels",
  ...center,
  positionKind: "node",
});
const sourcePage = (
  items: unknown[] = [sourceRow()],
  changes: Record<string, unknown> = {},
) => ({
  destinationId: ita,
  source: {
    provider: "openstreetmap",
    license: "ODbL-1.0",
    attribution: "© OpenStreetMap contributors",
    attributionUrl: "https://www.openstreetmap.org/copyright",
    receivedAt: "2026-12-27T06:02:20.482Z",
  },
  availability: "fresh",
  collectionVersion: "a".repeat(64),
  items,
  nextCursor: null,
  ...changes,
});
test("source reported loader keeps separate first-party scope, no commercial identity", async () => {
  const load = createSourceReportedOsmLoader(async (url, options) => {
    expect(options).toMatchObject({
      method: "GET",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    });
    const u = fixtureUrl(url);
    expect(u.pathname).toBe("/d/itacare/api/places/v1/map");
    expect(u.searchParams.get("projection")).toBe("osm-source");
    return Response.json(sourcePage());
  });
  const catalog = await load(context(ita), "pt-BR", box, lifetime());
  const item = catalog.search("fixture", "hotels")[0];
  expect(item).toMatchObject({
    kind: "osm-source-reported",
    sourceReference: "osm:node:91",
  });
  expect(item).not.toHaveProperty("placeId");
  expect(item).not.toHaveProperty("editorialKey");
});
test("source reported loader rejects cross destination, duplicate, stale snapshot chain and mixed verification", async () => {
  for (const invalid of [
    sourcePage(undefined, { destinationId: morro }),
    sourcePage([sourceRow(), sourceRow()]),
    sourcePage([{ ...sourceRow(), kind: "editorial" }]),
    sourcePage([{ ...sourceRow(), latitude: 10 }]),
  ]) {
    const load = createSourceReportedOsmLoader(async () =>
      Response.json(invalid),
    );
    await expect(
      load(context(ita), "pt-BR", box, lifetime()),
    ).rejects.toThrow();
  }
  let i = 0;
  const load = createSourceReportedOsmLoader(async () =>
    Response.json(
      ++i === 1
        ? sourcePage([sourceRow()], { nextCursor: "cursor" })
        : sourcePage([sourceRow("osm:node:92")], {
            collectionVersion: "b".repeat(64),
          }),
    ),
  );
  await expect(
    load(context(ita), "pt-BR", box, lifetime(), 1),
  ).rejects.toThrow();
});
test("source reported loader aborts stale context after fetch", async () => {
  const controller = new AbortController();
  const load = createSourceReportedOsmLoader(async () => {
    controller.abort();
    return Response.json(sourcePage());
  });
  await expect(
    load(context(ita), "pt-BR", box, controller.signal),
  ).rejects.toThrow();
});
