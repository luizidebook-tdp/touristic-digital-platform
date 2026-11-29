import { describe, expect, it } from "vitest";
import {
  registeredWhatsAppUrl,
  projectMapContactAction,
} from "./map-contact.js";
describe("registered WhatsApp boundary", () => {
  it("uses only the same explicit international number", () => {
    expect(
      registeredWhatsAppUrl("+55 (75) 99999-9999", "whatsapp:+5575999999999"),
    ).toBe("https://wa.me/5575999999999");
  });
  it.each([
    "whatsapp:+5575888888888",
    "whatsapp:javascript:alert(1)",
    "https://wa.me/5575999999999",
    "whatsapp:+5575999999999?text=x",
    "whatsapp:+5575999999999/other",
  ])("rejects unconfirmed action %s", (value) =>
    expect(registeredWhatsAppUrl("+5575999999999", value)).toBeNull(),
  );
  it.each([
    null,
    undefined,
    "",
    "5575999999999",
    "+00000000",
    "+55;alert(1)",
    "+1234567890123456",
  ])("rejects malformed or ambiguous registration %s", (contact) =>
    expect(
      registeredWhatsAppUrl(contact, "whatsapp:+5575999999999"),
    ).toBeNull(),
  );
  it("preserves the server action contract while relabeling", () => {
    const action = {
      id: "whatsapp",
      label: "WhatsApp",
      value: "whatsapp:+5575999999999",
      disabled: true,
    };
    expect(projectMapContactAction(action, "+5575999999999", "pt")).toEqual({
      ...action,
      label: "Falar com atendente",
    });
    const directions = { ...action, id: "directions" };
    expect(projectMapContactAction(directions, null, "pt")).toBe(directions);
  });
});
