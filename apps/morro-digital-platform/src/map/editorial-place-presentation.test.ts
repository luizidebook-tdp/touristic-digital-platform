import { expect, test } from "vitest";
import {
  editorialPlaces,
  sourceReportedOsmPlaces,
  sourceOsmNotice,
} from "./editorial-place-presentation.js";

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
  items: [item],
  nextCursor,
});
const open = (
  id: string,
  pages: unknown[],
  controller = new AbortController(),
) => editorialPlaces(context(id), "pt-BR", pages, controller.signal);
function dom() {
  const children: { tag: string; textContent: string; href?: string }[] = [];
  const root = {
    ownerDocument: {
      createElement(tag: string) {
        return {
          tag,
          style: {},
          setAttribute(key: string, value: string) {
            Object.assign(this, { [key]: value });
          },
        };
      },
    },
    replaceChildren() {
      children.length = 0;
    },
    append(...nodes: typeof children) {
      children.push(...nodes);
    },
  };
  return { children, root: root as unknown as HTMLElement };
}

test.each([ita, morro])(
  "marker, homonyms, link and credited detail in %s",
  (id) => {
    const a = row(id),
      b = row(id, "92");
    const catalog = open(id, [
      page(a, ["editorial1", id, "pt-br", a.sourceReference].join("|")),
      page(b),
    ])!;
    const matches = catalog.search("praia");
    expect(matches).toHaveLength(2);
    const selected = catalog.select(b.editorialKey);
    expect(selected).toBe(matches[1]);
    expect(selected).toMatchObject({
      revision: 7,
      osmVersion: 3,
      role: "representative",
    });
    expect(selected).not.toHaveProperty("placeId");
    expect(catalog.select(b.fields.title)).toBeNull();
    const { root, children } = dom();
    expect(catalog.render(root, b.editorialKey)).toBe(true);
    expect(children[1]).toMatchObject({
      href: b.fields.attributionUrl,
      textContent: b.creditText,
    });
    const params = new URLSearchParams(children[0]!.href);
    expect(catalog.fromLink(params)).toBe(selected);
    params.append("editorial", a.editorialKey);
    expect(catalog.fromLink(params)).toBeNull();
    expect(catalog.render(root, b.editorialKey, true)).toBe(true);
    expect(children.map((c) => c.tag)).toEqual([
      "span",
      "h2",
      "p",
      "p",
      "p",
      "a",
    ]);
    expect(children.map((c) => c.textContent)).toEqual([
      "Praia",
      b.fields.title,
      b.fields.description,
      "Ponto no mapa · \u20661.00000, 2.00000\u2069",
      "Serviços ainda não verificados. Sem ofertas publicadas nesta ficha.",
      b.creditText,
    ]);
  },
);
test("reject foreign, stale scope, malformed proof projection and incomplete or duplicate pages", () => {
  const a = row(ita);
  for (const delta of [
    row(morro),
    { locale: "en" },
    { longitude: 5 },
    { role: "entrance" },
    { revision: 0 },
    { osmVersion: "3" },
    { editorialKey: row(morro).editorialKey },
    { fields: { ...a.fields, attributionUrl: "javascript:bad" } },
  ])
    expect(open(ita, [page({ ...a, ...delta })])).toBeNull();
  const first = page(a, "editorial1|itacare|pt-br|osm:node:91");
  expect(open(ita, [first])).toBeNull();
  expect(open(ita, [first, page(a)])).toBeNull();
  const controller = new AbortController();
  const ctx = context(ita);
  ctx.destination.modules.map = false;
  expect(
    editorialPlaces(ctx, "pt-BR", [page(a)], controller.signal),
  ).toBeNull();
  expect(
    editorialPlaces(
      { ...context(morro), source: "static-fallback" },
      "pt-BR",
      [page(row(morro))],
      controller.signal,
    ),
  ).toBeNull();
});
test("private data stripped, foreign link never resolves and abort invalidates selection", () => {
  const a = row(ita),
    ctl = new AbortController();
  const catalog = open(
    ita,
    [
      page({
        ...a,
        businessId: "PRIVATE",
        placeId: "PRIVATE",
        fields: { ...a.fields, osmGeoReceipt: "PRIVATE" },
      }),
    ],
    ctl,
  )!;
  expect(JSON.stringify(catalog.search())).not.toContain("PRIVATE");
  expect(
    catalog.fromLink(
      new URLSearchParams({ editorial: row(morro).editorialKey }),
    ),
  ).toBeNull();
  const { root, children } = dom();
  expect(catalog.render(root, a.editorialKey)).toBe(true);
  ctl.abort();
  expect(catalog.select(a.editorialKey)).toBeNull();
  expect(catalog.search()).toEqual([]);
  expect(catalog.render(root, a.editorialKey)).toBe(false);
  expect(children).toHaveLength(0);
});

test("only published root categories classify points", () => {
  const a = row(ita);
  const items = ["beaches", "restaurants", "hotels"].map((category, i) => ({
    ...row(ita, String(91 + i)),
    category,
    fields: { ...a.fields, osmCategory: "hotels", tags: ["surf", "mergulho"] },
  }));
  const catalog = open(ita, [{ items, nextCursor: null }])!;
  expect(catalog.search()).toHaveLength(3);
  for (const item of items) {
    const matches = catalog.search("praia", item.category);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toBe(catalog.select(item.editorialKey));
    expect(matches[0]?.category).toBe(item.category);
    expect(matches[0]).not.toHaveProperty("tags");
  }
  for (const filter of ["surf", "mergulho"])
    expect(catalog.search("", "beaches", filter)).toEqual([]);
  expect(catalog.search("", "unknown")).toEqual([]);
});

test("reject missing or invalid category before indexing", () => {
  const a = row(ita);
  const fields = { ...a.fields, osmCategory: "beaches", tags: ["surf"] };
  for (const category of [undefined, null, " beaches", "Beaches", "surf", 1])
    expect(open(ita, [page({ ...a, fields, category })])).toBeNull();
});

test.each([false, true])(
  "a source in a third destination stays informational with marketplace %s",
  (marketplace) => {
    const owner = context("ilheus");
    Object.assign(owner.destination.modules, { marketplace });
    const malicious = {
      placeId: "foreign-place",
      businessId: "foreign-business",
      actions: { contact: "foreign-number" },
      offers: [{ name: "foreign-offer", price: 14213 }],
    };
    const input = {
      destinationId: owner.destination.id,
      source: {
        provider: "openstreetmap",
        license: "ODbL-1.0",
        attribution: "© OpenStreetMap contributors",
        attributionUrl: "https://www.openstreetmap.org/copyright",
        receivedAt: "2026-12-29T07:20:07.253Z",
      },
      availability: "stale",
      factsVersion: "facts-v1",
      collectionVersion: "a".repeat(64),
      items: [
        {
          ...malicious,
          kind: "osm-source-reported",
          sourceReference: "osm:node:81",
          osmVersion: 1,
          title: "Hotel do teste",
          ...center,
          category: "hotels",
          positionKind: "node",
          facts: ["foreign-fact"],
        },
      ],
      nextCursor: null,
    };
    const live = new AbortController();
    const catalog = sourceReportedOsmPlaces(owner, [input], live.signal)!;
    const { root, children } = dom();
    expect(catalog.render(root, "ilheus:osm:node:81", true)).toBe(true);
    expect(children.map((x) => x.textContent)).toContain("Hospedagem");
    expect(children.map((x) => x.textContent)).toContain(
      "Serviços ainda não verificados. Sem ofertas publicadas nesta ficha.",
    );
    expect(children.filter((x) => x.tag === "a").map((x) => x.href)).toEqual([
      input.source.attributionUrl,
    ]);
    expect(children.some((x) => x.tag === "button")).toBe(false);
    expect(JSON.stringify(children)).not.toMatch(/foreign|14213/u);
    expect(catalog.render(root, ita + ":osm:node:81", true)).toBe(false);
    expect(children).toHaveLength(0);
    expect(
      sourceReportedOsmPlaces(context(ita), [input], live.signal),
    ).toBeNull();
    const entry = {
      ...row(owner.destination.id),
      ...malicious,
      category: "restaurants",
    };
    const editorial = editorialPlaces(
      owner,
      "pt-BR",
      [page(entry)],
      live.signal,
    )!;
    expect(editorial.render(root, entry.editorialKey, true)).toBe(true);
    expect(children.map((x) => x.textContent)).toContain("Restaurante");
    expect(children.map((x) => x.textContent)).toContain(
      "Serviços ainda não verificados. Sem ofertas publicadas nesta ficha.",
    );
    expect(JSON.stringify(children)).not.toMatch(
      /foreign|14213|Hotel do teste/u,
    );
    live.abort();
    expect(editorial.render(root, entry.editorialKey, true)).toBe(false);
    expect(children).toHaveLength(0);
  },
);

test("source only renders all seven eligible categories with explicit credit and no commercial fields", () => {
  const categories = [
    "beaches",
    "restaurants",
    "hotels",
    "attractions",
    "nightlife",
    "shops",
    "transport",
  ];
  const source = {
    provider: "openstreetmap",
    license: "ODbL-1.0",
    attribution: "© OpenStreetMap contributors",
    attributionUrl: "https://www.openstreetmap.org/copyright",
    receivedAt: "2026-12-29T07:20:07.253Z",
  };
  const items = categories.map((category, i) => ({
    kind: "osm-source-reported",
    sourceReference: `osm:node:${11 + i}`,
    osmVersion: 1,
    title: `Local ${category}`,
    ...center,
    category,
    positionKind: "node",
    facts:
      category === "shops"
        ? [
            "shop=clothes",
            "wheelchair=limited",
            "cuisine=pizza",
            "wheelchair=unknown",
            "PRIVATE",
          ]
        : [],
    businessId: "ignored",
    actions: { offer: "ignored" },
  }));
  const input = {
    destinationId: ita,
    source,
    availability: "stale",
    factsVersion: "facts-v1",
    collectionVersion: "a".repeat(64),
    items,
    nextCursor: null,
  };
  const c = sourceReportedOsmPlaces(
    context(ita),
    [input],
    new AbortController().signal,
  )!;
  expect(c.search()).toHaveLength(7);
  expect(c.search("local", "shops")).toHaveLength(1);
  const item = c.search("local", "shops")[0]!;
  expect(item.facts).toEqual(["shop=clothes", "wheelchair=limited"]);
  expect(item).not.toHaveProperty("businessId");
  expect(item).not.toHaveProperty("actions");
  const { root, children } = dom();
  expect(c.render(root, item.sourceKey, true)).toBe(true);
  expect(children.map((x) => x.textContent)).toEqual([
    "Loja",
    "Local shops",
    "Dados não verificados · OSM · 2026-12-29 · desatualizado",
    "Informações reportadas pelo OSM (não verificadas): Acesso limitado para cadeira de rodas · Loja de roupas",
    "Ponto no mapa · \u20661.00000, 2.00000\u2069",
    "Serviços ainda não verificados. Sem ofertas publicadas nesta ficha.",
    "© OpenStreetMap contributors · ODbL-1.0",
  ]);
  expect(c.render(root, item.sourceKey)).toBe(true);
  expect(children.map((x) => x.textContent)).toEqual([
    "Local shops",
    "Dados não verificados · OSM · 2026-12-29 · desatualizado",
    "© OpenStreetMap contributors · ODbL-1.0",
  ]);
  for (const [lang, label, detail] of [
    ["he-IL", "חנות", "חנות בגדים"],
    ["es_AR", "Tienda", "Tienda de ropa"],
    ["en-US", "Shop", "Clothing shop"],
  ] as const) {
    Object.assign(root.ownerDocument, { documentElement: { lang } });
    expect(c.render(root, item.sourceKey, true)).toBe(true);
    expect(children[0]?.textContent).toBe(label);
    expect(children[3]?.textContent).toContain(detail);
    expect(JSON.stringify(children)).not.toMatch(
      /PRIVATE|pizza|wheelchair=|shop=|ignored/u,
    );
  }
  const parse = (...pages: unknown[]) =>
    sourceReportedOsmPlaces(context(ita), pages, new AbortController().signal);
  for (const factsVersion of [undefined, "facts-v2"]) {
    const older = { ...input, factsVersion };
    const selected = parse(older)?.select(item.sourceKey);
    expect(selected?.name).toBe(item.name);
    expect(selected).not.toHaveProperty("facts");
    const page1 = { ...input, items: items.slice(0, 1), nextCursor: "second" };
    const page2 = { ...older, items: items.slice(1) };
    expect(parse(page1, page2)).toBeNull();
    expect(
      parse({ ...page1, factsVersion }, { ...page2, factsVersion: "facts-v1" }),
    ).toBeNull();
  }
  const shop = items.find((row) => row.category === "shops")!;
  const withFacts = (facts: unknown) =>
    parse({ ...input, items: [{ ...shop, facts }] });
  expect(
    withFacts([
      "wheelchair=yes",
      "wheelchair=no",
      "shop=clothes",
      "shop=clothes",
    ])?.select(item.sourceKey)?.facts,
  ).toEqual(["shop=clothes"]);
  for (const invalid of [
    Array(33).fill("shop=clothes"),
    "shop=clothes",
    ["PRIVATE", "sport=surfing", false],
  ])
    expect(withFacts(invalid)?.select(item.sourceKey)).not.toHaveProperty(
      "facts",
    );
  const way = {
    ...shop,
    sourceReference: "osm:way:31",
    positionKind: "approximate-center",
  };
  const controller = new AbortController();
  const approximate = sourceReportedOsmPlaces(
    context(ita),
    [{ ...input, items: [way] }],
    controller.signal,
  )!;
  const key = ita + ":" + way.sourceReference;
  expect(approximate.search("", "shops", "clothes")).toEqual([]);
  expect(approximate.render(root, key, true)).toBe(true);
  expect(children[2]?.textContent).toContain("approximate location");
  controller.abort();
  expect(approximate.render(root, key, true)).toBe(false);
  expect(children).toHaveLength(0);
  expect(sourceOsmNotice("en-US")[0]).toBe("Unverified information");
  expect(
    sourceReportedOsmPlaces(
      context(morro),
      [input],
      new AbortController().signal,
    ),
  ).toBeNull();
  expect(
    sourceReportedOsmPlaces(
      context(ita),
      [{ ...input, items: [items[0], items[0]] }],
      new AbortController().signal,
    ),
  ).toBeNull();
});
