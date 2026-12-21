import { expect, it } from "vitest";
import { createAppShellMarkup } from "../layouts/app-shell.js";

it("keeps navigation controls inert before guidance starts", () => {
  const html = createAppShellMarkup();
  const banner = html.match(/<div id="instruction-banner"[^>]*>/)?.[0];
  expect(banner).toMatch(/\sinert(?:\s|>)/);
  expect(banner).toMatch(/class="[^"]*\bhidden\b/);
});
