import { loadPublicDestination } from "../runtime/public-destination.js";
import { applyDestinationPagePresentation } from "./destination-page.js";

async function start(): Promise<void> {
  try {
    const resolved = await loadPublicDestination();
    applyDestinationPagePresentation(
      document,
      resolved.destination,
      resolved.source,
    );
  } catch {
    document.documentElement.dataset.destinationState = "unavailable";
    return;
  }

  await import("../browser-entry.js");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void start();
  });
} else {
  void start();
}
