import type {
  PublicDestinationConfig,
  PublicDestinationSource,
} from "../runtime/public-destination.js";

export interface DestinationPagePresentation {
  readonly destinationId: string;
  readonly name: string;
  readonly source: PublicDestinationSource;
  readonly title: string;
  readonly description: string;
  readonly themeColor: string;
  readonly themeKey: string;
  readonly kicker: string;
}

const presentations = new WeakMap<Document, DestinationPagePresentation>();

const startup = new WeakMap<
  DestinationPagePresentation,
  { pathname: string; destination: PublicDestinationConfig }
>();

export function takeDestinationStartup(document: Document) {
  const page = presentations.get(document);
  if (!page) throw new Error("DESTINATION_MAP_UNAVAILABLE");
  const pending = startup.get(page);
  startup.delete(page);
  if (
    !pending ||
    pending.pathname !== document.location.pathname ||
    page.source !== "destination-owner" ||
    pending.destination.id !== page.destinationId ||
    pending.destination.modules.map !== true
  )
    throw new Error("DESTINATION_MAP_UNAVAILABLE");
  return Object.freeze({
    destination: pending.destination,
    source: page.source,
  });
}

export function destinationPagePresentation(document: Document) {
  return presentations.get(document);
}

function resolveThemeColor(destinationId: string): string {
  return destinationId === "itacare" ? "#0c8b73" : "#0867b2";
}

function resolveThemeKey(destinationId: string): string {
  if (destinationId === "morro-de-sao-paulo") return "morro";
  return destinationId === "itacare" ? "itacare" : "governed";
}

export function createDestinationPagePresentation(
  destination: PublicDestinationConfig,
  source: PublicDestinationSource,
): DestinationPagePresentation {
  const themeKey = resolveThemeKey(destination.id);
  if (
    themeKey !== "morro" &&
    (source !== "destination-owner" || destination.modules.map !== true)
  )
    throw new Error("DESTINATION_MAP_UNAVAILABLE");
  const title =
    themeKey === "itacare"
      ? "Itacaré Digital — Guia digital"
      : themeKey === "morro"
        ? `Morro Digital — ${destination.name}`
        : `${destination.name} — Guia digital`;
  return Object.freeze({
    destinationId: destination.id,
    name: destination.name,
    source,
    title,
    description: `Guia digital interativo de ${destination.name}`,
    themeColor: resolveThemeColor(destination.id),
    themeKey,
    kicker: `Destino: ${destination.name}`,
  });
}

export function applyDestinationPagePresentation(
  document: Document,
  destination: PublicDestinationConfig,
  source: PublicDestinationSource,
  startupPath?: string,
): DestinationPagePresentation {
  presentations.delete(document);
  const presentation = createDestinationPagePresentation(destination, source);

  document.documentElement.dataset.destinationId = presentation.destinationId;
  document.documentElement.dataset.destinationSource = presentation.source;
  document.documentElement.dataset.destinationTheme = presentation.themeKey;

  document.title = presentation.title;

  const description = document.querySelector<HTMLMetaElement>(
    'meta[name="description"]',
  );
  description?.setAttribute("content", presentation.description);

  const themeColor = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  themeColor?.setAttribute("content", presentation.themeColor);

  document
    .getElementById("destination-kicker")
    ?.replaceChildren(presentation.kicker);
  const destinationNameSpan = document.createElement("span");
  destinationNameSpan.id = "destination-name";
  destinationNameSpan.textContent = destination.name;
  document
    .getElementById("destination-title")
    ?.replaceChildren(destinationNameSpan);

  if (startupPath)
    startup.set(presentation, { pathname: startupPath, destination });
  presentations.set(document, presentation);
  return presentation;
}
