import { editorialPlaceKey } from "@touristic/content/public-projection";
import { calculateArrivalDistanceMeters } from "@touristic/navigation";
import { normalizeSearchText } from "@touristic/search";
import type { ResolvedPublicDestination } from "../runtime/public-destination.js";

const credit = "© OpenStreetMap contributors · ODbL-1.0";
const copyright = "https://www.openstreetmap.org/copyright";
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function point(row: unknown, destinationId: string, locale: string) {
  if (
    !record(row) ||
    row.kind !== "editorial" ||
    (row.category !== "beaches" &&
      row.category !== "restaurants" &&
      row.category !== "hotels") ||
    row.role !== "representative" ||
    row.destinationId !== destinationId ||
    row.locale !== locale ||
    typeof row.sourceReference !== "string" ||
    !positive(row.revision) ||
    !positive(row.osmVersion) ||
    row.creditText !== credit ||
    typeof row.latitude !== "number" ||
    !(Math.abs(row.latitude) <= 90) ||
    typeof row.longitude !== "number" ||
    !(Math.abs(row.longitude) <= 180)
  )
    return null;
  const key = editorialPlaceKey(destinationId, locale, row.sourceReference);
  const f = row.fields;
  if (
    !key ||
    key !== row.editorialKey ||
    !record(f) ||
    typeof f.title !== "string" ||
    !f.title.trim() ||
    (f.description != null && typeof f.description !== "string") ||
    f.attributionUrl !== copyright ||
    f.license !== "ODbL-1.0" ||
    f.attribution !== "© OpenStreetMap contributors"
  )
    return null;
  return Object.freeze({
    kind: "editorial" as const,
    editorialKey: key,
    category: row.category,
    destinationId,
    locale,
    sourceReference: row.sourceReference,
    osmVersion: row.osmVersion,
    revision: row.revision,
    role: "representative" as const,
    latitude: row.latitude,
    longitude: row.longitude,
    name: f.title,
    description: f.description ?? "",
    creditText: credit,
  });
}

// Consume the complete chain fetched for this context. Abort on scope change.
export function editorialPlaces(
  context: ResolvedPublicDestination | null,
  language: string,
  pages: readonly unknown[],
  signal: AbortSignal,
) {
  const d = context?.destination;
  if (
    context?.source !== "destination-owner" ||
    !d ||
    d.modules?.map !== true ||
    !signal ||
    signal.aborted ||
    !Array.isArray(pages) ||
    !pages.length ||
    typeof language !== "string" ||
    !d.center ||
    !Number.isFinite(d.center.latitude) ||
    Math.abs(d.center.latitude) > 89 ||
    !Number.isFinite(d.center.longitude) ||
    Math.abs(d.center.longitude) > 180 ||
    !positive(d.radiusMeters) ||
    d.radiusMeters < 100 ||
    d.radiusMeters > 100000
  )
    return null;
  const locale = language.replaceAll("_", "-").toLowerCase();
  const points = new Map<string, NonNullable<ReturnType<typeof point>>>();
  let previous = "";
  for (const [index, page] of pages.entries()) {
    if (
      !record(page) ||
      !Array.isArray(page.items) ||
      (!page.items.length && pages.length !== 1)
    )
      return null;
    for (const row of page.items) {
      const item = point(row, d.id, locale);
      if (
        !item ||
        item.sourceReference <= previous ||
        !(calculateArrivalDistanceMeters(d.center, item) <= d.radiusMeters)
      )
        return null;
      previous = item.sourceReference;
      points.set(item.editorialKey, item);
    }
    if (
      page.nextCursor !==
      (index === pages.length - 1
        ? null
        : ["editorial1", d.id, locale, previous].join("|"))
    )
      return null;
  }
  const select = (key: string) =>
    signal.aborted ? null : (points.get(key) ?? null);
  return Object.freeze({
    select,
    search(query = "", category = "", filter = "") {
      if (signal.aborted || filter !== "") return [];
      const term = normalizeSearchText(query);
      return [...points.values()].filter(
        (item) =>
          (category === "" || item.category === category) &&
          (!query.trim() ||
            (term && normalizeSearchText(item.name).includes(term))),
      );
    },
    fromLink(params: URLSearchParams) {
      const [key, ...extra] = params.getAll("editorial");
      return key && !extra.length ? select(key) : null;
    },
    render(root: HTMLElement, key: string, detail = false) {
      root.replaceChildren();
      const item = select(key);
      if (!item) return false;
      const doc = root.ownerDocument;
      const title = doc.createElement(detail ? "h2" : "a");
      title.textContent = item.name;
      if (!detail)
        title.setAttribute(
          "href",
          "?" + new URLSearchParams({ editorial: key }).toString(),
        );
      root.append(title);
      if (detail && item.description) {
        const text = doc.createElement("p");
        text.textContent = item.description;
        root.append(text);
      }
      const source = doc.createElement("a");
      source.href = copyright;
      source.textContent = item.creditText;
      root.append(source);
      return true;
    },
  });
}
