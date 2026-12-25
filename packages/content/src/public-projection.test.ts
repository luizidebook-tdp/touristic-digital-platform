import { describe, expect, it } from "vitest";

import {
  createContentDraft,
  transitionContent,
  type ContentDocument,
} from "./index.js";
import {
  createOfflineContentSnapshot,
  isOfflineContentSnapshotFresh,
  parseOfflineContentSnapshot,
  projectPublicContent,
  selectLocalizedPublicContent,
} from "./public-projection.js";

function published(input: {
  id: string;
  kind?: ContentDocument["kind"];
  locale: string;
  sourceReference?: string;
  fields?: Readonly<Record<string, unknown>>;
  publishedAt?: string;
}): ContentDocument {
  const createdAt = "2026-09-20T10:00:00.000Z";
  const draft = createContentDraft({
    id: input.id,
    destinationId: "morro-de-sao-paulo",
    kind: input.kind ?? "place",
    locale: input.locale,
    ...(input.sourceReference
      ? { sourceReference: input.sourceReference }
      : {}),
    fields: input.fields ?? { title: input.id },
    createdAt,
  });
  if (!draft) throw new Error("Expected valid content fixture.");

  const result = transitionContent(draft, {
    status: "published",
    transitionedAt: input.publishedAt ?? "2026-09-20T10:05:00.000Z",
  });
  if (!result) throw new Error("Expected published content fixture.");
  return result;
}

describe("public content projection", () => {
  it("never exposes non-published lifecycle states", () => {
    const draft = createContentDraft({
      id: "place-draft",
      destinationId: "morro-de-sao-paulo",
      kind: "place",
      locale: "pt-BR",
      fields: { title: "Rascunho" },
      createdAt: "2026-09-20T10:00:00.000Z",
    });
    if (!draft) throw new Error("Expected valid draft fixture.");

    const preview = transitionContent(draft, {
      status: "preview",
      transitionedAt: "2026-09-20T10:01:00.000Z",
    });
    const scheduled = transitionContent(draft, {
      status: "scheduled",
      transitionedAt: "2026-09-20T10:01:00.000Z",
      scheduledFor: "2026-09-21T10:00:00.000Z",
    });

    expect(projectPublicContent(draft)).toBeNull();
    expect(preview && projectPublicContent(preview)).toBeNull();
    expect(scheduled && projectPublicContent(scheduled)).toBeNull();
  });

  it("isolates synthetic titles and declines ambiguous localized places", () => {
    const sourceReference = "place:p-01";
    const a = published({
      id: "doc-a",
      locale: "pt-BR",
      sourceReference,
      fields: { title: "Praia A" },
    });
    const b = {
      ...a,
      id: "doc-b",
      destinationId: "ita-test",
      fields: { title: "Praia B" },
    };
    const q = {
      kind: "place" as const,
      sourceReference,
      destinationId: b.destinationId,
      preferredLocales: ["pt-BR"],
    };
    expect(selectLocalizedPublicContent([a, b], q)?.fields.title).toBe(
      "Praia B",
    );
    expect(
      selectLocalizedPublicContent(
        [a, b, { ...b, id: "doc-c", version: 2, locale: "pt-BR" }],
        q,
      ),
    ).toBeNull();
  });

  it("selects exact locale before language and configured fallback", () => {
    const documents = [
      published({
        id: "place-pt",
        locale: "pt-BR",
        sourceReference: "place:segunda-praia",
        fields: { title: "Segunda Praia" },
      }),
      published({
        id: "place-en",
        locale: "en",
        sourceReference: "place:segunda-praia",
        fields: { title: "Second Beach" },
      }),
      published({
        id: "place-es",
        locale: "es",
        sourceReference: "place:segunda-praia",
        fields: { title: "Segunda Playa" },
      }),
    ];

    expect(
      selectLocalizedPublicContent(documents, {
        destinationId: "morro-de-sao-paulo",
        kind: "place",
        sourceReference: "place:segunda-praia",
        preferredLocales: ["en-US", "es"],
      })?.fields.title,
    ).toBe("Second Beach");

    expect(
      selectLocalizedPublicContent(documents, {
        destinationId: "morro-de-sao-paulo",
        kind: "place",
        sourceReference: "place:segunda-praia",
        preferredLocales: ["fr-FR"],
        fallbackLocale: "pt-BR",
      })?.fields.title,
    ).toBe("Segunda Praia");
  });
});

describe("offline content snapshot", () => {
  it("contains only published, offline-safe content kinds", () => {
    const documents = [
      published({ id: "destination-1", kind: "destination", locale: "pt-BR" }),
      published({ id: "place-1", kind: "place", locale: "pt-BR" }),
      published({ id: "tour-1", kind: "tour", locale: "pt-BR" }),
      published({ id: "event-1", kind: "event", locale: "pt-BR" }),
      published({
        id: "offer-1",
        kind: "offer_reference",
        locale: "pt-BR",
        sourceReference: "offer:tour-001",
        fields: { label: "Reservar" },
      }),
    ];

    const snapshot = createOfflineContentSnapshot(documents, {
      destinationId: "morro-de-sao-paulo",
      generatedAt: "2026-09-20T10:10:00.000Z",
      expiresAt: "2026-09-21T10:00:00.000Z",
    });

    expect(snapshot?.documents.map((document) => document.kind)).toEqual([
      "destination",
      "place",
      "tour",
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("offer:tour-001");
  });

  it("rejects content published after snapshot generation", () => {
    const futurePublished = published({
      id: "place-future",
      locale: "pt-BR",
      publishedAt: "2026-09-20T10:05:00.000Z",
    });

    expect(
      createOfflineContentSnapshot([futurePublished], {
        destinationId: "morro-de-sao-paulo",
        generatedAt: "2026-09-20T10:04:59.000Z",
        expiresAt: "2026-09-20T12:00:00.000Z",
      }),
    ).toBeNull();

    const valid = createOfflineContentSnapshot([futurePublished], {
      destinationId: "morro-de-sao-paulo",
      generatedAt: "2026-09-20T10:10:00.000Z",
      expiresAt: "2026-09-20T12:00:00.000Z",
    });
    if (!valid) throw new Error("Expected valid snapshot fixture.");

    expect(
      parseOfflineContentSnapshot({
        ...valid,
        generatedAt: "2026-09-20T10:04:59.000Z",
      }),
    ).toBeNull();
  });

  it("requires a bounded freshness window", () => {
    const snapshot = createOfflineContentSnapshot(
      [published({ id: "place-1", locale: "pt-BR" })],
      {
        destinationId: "morro-de-sao-paulo",
        generatedAt: "2026-09-20T10:10:00.000Z",
        expiresAt: "2026-09-20T12:00:00.000Z",
      },
    );
    if (!snapshot) throw new Error("Expected valid snapshot.");

    expect(
      isOfflineContentSnapshotFresh(snapshot, "2026-09-20T11:59:59.000Z"),
    ).toBe(true);
    expect(
      isOfflineContentSnapshotFresh(snapshot, "2026-09-20T12:00:00.000Z"),
    ).toBe(false);
  });

  it("validates cached JSON before it can become an offline snapshot", () => {
    const snapshot = createOfflineContentSnapshot(
      [published({ id: "place-1", locale: "pt-BR" })],
      {
        destinationId: "morro-de-sao-paulo",
        generatedAt: "2026-09-20T10:10:00.000Z",
        expiresAt: "2026-09-20T12:00:00.000Z",
      },
    );
    if (!snapshot) throw new Error("Expected valid snapshot.");

    expect(
      parseOfflineContentSnapshot(JSON.parse(JSON.stringify(snapshot))),
    ).toEqual(snapshot);

    expect(
      parseOfflineContentSnapshot({
        ...snapshot,
        documents: [
          ...snapshot.documents,
          {
            ...snapshot.documents[0],
            id: "offer-unsafe",
            kind: "offer_reference",
          },
        ],
      }),
    ).toBeNull();

    expect(
      parseOfflineContentSnapshot({
        ...snapshot,
        documents: [
          {
            ...snapshot.documents[0],
            fields: { unsafe: { nested: true } },
          },
        ],
      }),
    ).toBeNull();
  });
});

it("isolates published OSM places and sanitizes offline copies", () => {
  const sourceReference = "osm:relation:101";
  const doc = published({ id: "osm-a", locale: "pt-BR", sourceReference });
  const row = {
    ...doc,
    destinationId: "itacare",
    fields: {
      title: "Manual",
      description: null,
      _editorial: "private",
      note: "internal",
    },
  };
  const query = {
    destinationId: row.destinationId,
    kind: "place" as const,
    sourceReference,
    preferredLocales: ["pt_BR"],
  };
  const fields = {
    title: "Manual",
    description: null,
    attribution: "© OpenStreetMap contributors",
    license: "ODbL-1.0",
    attributionUrl: "https://www.openstreetmap.org/copyright",
  };
  const duplicate = { ...row, id: "osm-b", locale: "pt_BR" };
  expect(selectLocalizedPublicContent([row, duplicate], query)).toBeNull();
  expect(selectLocalizedPublicContent([doc, row], query)?.fields).toEqual(
    fields,
  );
  expect(
    selectLocalizedPublicContent([{ ...row, locale: "pt-PT" }], query),
  ).toBeNull();
  expect(projectPublicContent({ ...row, status: "preview" })).toBeNull();
  expect(projectPublicContent({ ...row, version: 0 })).toBeNull();
  expect(
    projectPublicContent({ ...row, sourceReference: "osm:way:01" }),
  ).toBeNull();
  expect(projectPublicContent(doc)?.fields).not.toHaveProperty("description");
  const input = {
    destinationId: row.destinationId,
    generatedAt: "2026-09-21T00:00:00.000Z",
    expiresAt: "2026-09-22T00:00:00.000Z",
  };
  expect(createOfflineContentSnapshot([row, duplicate], input)).toBeNull();
  const snapshot = createOfflineContentSnapshot([row], input);
  expect(snapshot?.documents[0]?.fields).toEqual(fields);
  const legacy = { ...snapshot, documents: [row] };
  expect(parseOfflineContentSnapshot(legacy)?.documents[0]?.fields).toEqual(
    fields,
  );
  expect(
    parseOfflineContentSnapshot({ ...legacy, documents: [row, duplicate] }),
  ).toBeNull();
  const commercial = { ...row, sourceReference: "place:p-01" };
  expect(projectPublicContent(commercial)?.fields).toEqual(row.fields);
});

describe("ITA40 editorial origin boundary", () => {
  const legacy = published({
    id: "fixture-legacy",
    locale: "pt-BR",
    sourceReference: "place:fixture",
    fields: { title: "Fixture", summary: "Legacy" },
  });
  const osm = {
    ...legacy,
    destinationId: "fixture-73",
    sourceReference: "osm:node:910",
    fields: {
      title: "Fixture",
      osmVersion: 7,
      osmGeoReceipt: "PRIVATE",
      osmLatitude: 1,
    },
  };

  it("rejects misclassified receipts before public and offline exposure", () => {
    for (const sourceReference of [
      "OSM:node:910",
      " osm:node:910",
      "osm :node:910",
      "place:fixture",
    ]) {
      const bad = { ...osm, sourceReference };
      expect(projectPublicContent(bad)).toBeNull();
      expect(
        parseOfflineContentSnapshot({
          schemaVersion: "1",
          destinationId: osm.destinationId,
          generatedAt: "2026-09-21T00:00:00.000Z",
          expiresAt: "2026-09-22T00:00:00.000Z",
          documents: [bad],
        }),
      ).toBeNull();
    }
    const { sourceReference: _ref, ...missing } = osm;
    void _ref;
    expect(projectPublicContent(missing)).toBeNull();
  });
  it("keeps the ODbL credit on exact editorial selection and preserves ordinary Morro", () => {
    const query = {
      destinationId: osm.destinationId,
      kind: "place" as const,
      preferredLocales: ["pt-BR"],
      sourceReference: osm.sourceReference,
    };
    const result = selectLocalizedPublicContent([legacy, osm], query);
    expect(result?.fields).toEqual({
      title: "Fixture",
      attribution: "© OpenStreetMap contributors",
      license: "ODbL-1.0",
      attributionUrl: "https://www.openstreetmap.org/copyright",
    });
    expect(result?.version).toBe(legacy.version);
    expect(result?.sourceReference).toBe(osm.sourceReference);
    expect(
      selectLocalizedPublicContent([legacy, osm], {
        ...query,
        destinationId: legacy.destinationId,
      }),
    ).toBeNull();
    expect(projectPublicContent(legacy)?.fields).toEqual(legacy.fields);
  });
});
