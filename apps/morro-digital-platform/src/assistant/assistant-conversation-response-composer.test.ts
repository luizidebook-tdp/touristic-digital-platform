import { describe, expect, it } from "vitest";

import { createAssistantConversationOrchestrator } from "./assistant-conversation-orchestrator.js";
import { composeConversationResponse } from "./assistant-conversation-response-composer.js";

describe("assistant conversation response composer", () => {
  it("uses previous conversation state to continue a PT-BR journey", () => {
    const conversation = createAssistantConversationOrchestrator({
      sessionId: "composer-session",
      now: () => 1,
    });
    conversation.transition({
      cause: "category_selected",
      messageKey: "category_selected",
      renderedText: "Praias, ótima escolha.",
      category: "beaches",
    });

    const result = composeConversationResponse({
      messageKey: "results_found",
      language: "pt",
      previousState: conversation.snapshot(),
      count: 4,
      draft: {
        message: "Encontrei 4 opções.",
        voiceCopy: "Encontrei 4 opções.",
        cta: "Ver lugares",
        errorFallback: "Tente novamente.",
      },
    });

    expect(result.message).toContain("continuarmos");
    expect(result.voiceCopy).toContain("4 opções");
  });

  it("recognizes offline recovery from previous state", () => {
    const conversation = createAssistantConversationOrchestrator({
      sessionId: "network-session",
      now: () => 1,
    });
    conversation.transition({
      cause: "offline",
      messageKey: "offline",
      renderedText: "Parece que a conexão caiu.",
      networkState: "offline",
    });

    const result = composeConversationResponse({
      messageKey: "online_restored",
      language: "pt",
      previousState: conversation.snapshot(),
      draft: {
        message: "Conexão de volta.",
        voiceCopy: "Conexão de volta.",
        cta: null,
        errorFallback: "Tente novamente.",
      },
    });

    expect(result.message).toContain("exatamente de onde paramos");
  });

  it("keeps non-PT locales deterministic and unchanged", () => {
    const conversation = createAssistantConversationOrchestrator({
      sessionId: "locale-session",
      now: () => 1,
    });
    const draft = {
      message: "I found 3 options.",
      voiceCopy: "I found 3 options.",
      cta: "View places",
      errorFallback: "Try again.",
    };

    expect(
      composeConversationResponse({
        messageKey: "results_found",
        language: "en",
        previousState: conversation.snapshot(),
        count: 3,
        draft,
      }),
    ).toEqual(draft);
  });
});

describe("place selection from map cluster results", () => {
  it("does not invent a search origin when the cluster has results", () => {
    const conversation = createAssistantConversationOrchestrator({
      sessionId: "cluster-provenance-session",
      now: () => 1,
    });
    conversation.transition({
      cause: "results_found",
      messageKey: "results_found",
      renderedText: "11 locais",
      resultCount: 11,
      source: "explore",
      journey: "explore",
      journeyStep: "places",
    });
    const previousState = conversation.snapshot();
    expect(previousState.resultCount).toBe(11);
    expect(previousState.currentSearch).toBeNull();

    const result = composeConversationResponse({
      messageKey: "place_selected",
      language: "pt",
      place: "Mercadinho Beira Mar",
      previousState,
      draft: {
        message:
          "Essa é Mercadinho Beira Mar. Posso mostrar detalhes ou preparar uma rota.",
        voiceCopy: "Posso mostrar detalhes ou preparar uma rota.",
        cta: "Ver ações",
        errorFallback: "Tente novamente.",
      },
    });

    expect(result.message).toContain("Mercadinho Beira Mar");
    expect(result.message).toMatch(/informaç(?:ão|ões)|detalhes/u);
    expect(result.message).not.toMatch(/\bbusca\b/u);
  });
});
