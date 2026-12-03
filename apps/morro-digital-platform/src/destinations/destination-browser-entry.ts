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
    // Runtime fallback is already handled by loadPublicDestination.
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
