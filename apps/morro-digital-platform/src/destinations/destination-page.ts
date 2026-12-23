import type {
  PublicDestinationConfig,
  PublicDestinationSource,
} from "../runtime/public-destination.js";

export interface DestinationPagePresentation {
  readonly destinationId: string;
  readonly source: PublicDestinationSource;
  readonly title: string;
  readonly description: string;
  readonly themeColor: string;
  readonly themeKey: string;
  readonly kicker: string;
}

function resolveThemeColor(destinationId: string): string {
  return destinationId === "itacare" ? "#0c8b73" : "#0867b2";
}

function resolveThemeKey(destinationId: string): string {
  return destinationId === "itacare" ? "itacare" : "morro";
}

export function createDestinationPagePresentation(
  destination: PublicDestinationConfig,
  source: PublicDestinationSource,
): DestinationPagePresentation {
  const title =
    destination.id === "itacare" && source === "destination-owner"
      ? "Itacaré Digital — Guia digital"
      : `Morro Digital — ${destination.name}`;
  return Object.freeze({
    destinationId: destination.id,
    source,
    title,
    description: `Guia digital interativo de ${destination.name}`,
    themeColor: resolveThemeColor(destination.id),
    themeKey: resolveThemeKey(destination.id),
    kicker: `Destino: ${destination.name}`,
  });
}

export function applyDestinationPagePresentation(
  document: Document,
  destination: PublicDestinationConfig,
  source: PublicDestinationSource,
): DestinationPagePresentation {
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

  return presentation;
}
