import { describe, expect, it } from "vitest";

import { analyzeAssistantIntent } from "./intent-engine.js";

describe("assistant localized Search details commands", () => {
  it.each([
    ["Fale sobre Toca do Morcego", "pt"],
    ["Tell me more about Toca do Morcego", "en"],
    ["Detalles sobre Toca do Morcego", "es"],
    ["פרטים על Toca do Morcego", "he"],
  ] as const)("maps %s to more_info in %s", (input, language) => {
    expect(analyzeAssistantIntent(input)).toMatchObject({
      intent: "more_info",
      entities: {
        language,
        place: "toca do morcego",
      },
    });
  });
});

describe("tide queries", () => {
  it.each([
    ["pt", "Como está a maré?", "mare"],
    ["en", "How is the tide?", "tide"],
    ["es", "¿Cómo está la marea?", "marea"],
    ["he", "מה מצב הגאות?", "גאות"],
  ])("recognizes label and value in %s", (language, label, value) => {
    for (const input of [label, value]) {
      expect(analyzeAssistantIntent(input)).toMatchObject({
        intent: "weather",
        entities: { language, weatherTopic: "tide" },
      });
    }
  });
  it.each([
    "Pousada Maré Alta",
    "Restaurante Amarelo",
    "Como chegar à Pousada Maré?",
  ])("keeps %s outside weather", (input) => {
    expect(analyzeAssistantIntent(input).intent).not.toBe("weather");
  });
  it("recognizes ordinary Hebrew weather", () => {
    const intent = analyzeAssistantIntent("מה מזג האוויר?");
    expect(intent).toMatchObject({
      intent: "weather",
      entities: { language: "he" },
    });
    expect(intent.entities.weatherTopic).toBeUndefined();
  });
});
