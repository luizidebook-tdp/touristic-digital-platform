import { initializeMorroBrowserLocale } from "../runtime/browser-locale.js";
import { loadPublicDestination } from "../runtime/public-destination.js";
import { applyDestinationPagePresentation } from "./destination-page.js";

const statusCopy = {
  "pt-BR": ["Carregando destino…", "Destino indisponível.", "Tentar novamente"],
  "en-US": ["Loading destination…", "Destination unavailable.", "Retry"],
  "es-ES": ["Cargando destino…", "Destino no disponible.", "Reintentar"],
  "he-IL": ["טוען יעד…", "היעד אינו זמין.", "ניסיון נוסף"],
} as const;
const pathname = location.pathname;
const dedicated =
  pathname === "/" &&
  document.documentElement.dataset.destinationTheme === "governed";
const retry = document.createElement("button");
retry.type = "button";
retry.addEventListener("click", () => void start());
let started = false;

async function start(): Promise<void> {
  if (started || document.getElementById("map")) return;
  started = true;
  retry.disabled = true;
  const status = document.getElementById("destination-kicker");
  status?.setAttribute("role", "status");
  status?.setAttribute("aria-live", "polite");
  const { locale } = initializeMorroBrowserLocale({ document });
  const [loading, unavailable, again] = statusCopy[locale];
  status?.replaceChildren(loading);
  try {
    if (
      location.pathname !== pathname ||
      (!dedicated && !pathname.startsWith("/d/"))
    )
      throw new Error("DESTINATION_ROUTE_INVALID");
    const resolved = await loadPublicDestination();
    if (
      location.pathname !== pathname ||
      (dedicated && resolved.destination.id === "morro-de-sao-paulo") ||
      resolved.source !== "destination-owner" ||
      resolved.destination.modules.map !== true
    )
      throw new Error("DESTINATION_MAP_UNAVAILABLE");
    applyDestinationPagePresentation(
      document,
      resolved.destination,
      resolved.source,
      pathname,
    );
    delete document.documentElement.dataset.destinationState;
    await import("../browser-entry.js");
    retry.remove();
  } catch (error) {
    if (document.getElementById("map")) throw error;
    document.documentElement.dataset.destinationState = "unavailable";
    status?.replaceChildren(unavailable);
    retry.textContent = again;
    retry.disabled = location.pathname !== pathname;
    status?.after(retry);
    started = false;
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void start();
  });
} else {
  void start();
}
