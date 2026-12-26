import { describe, expect, it } from "vitest";

import { createAssistantConversationOrchestrator } from "./assistant-conversation-orchestrator.js";

describe("assistant conversation orchestrator", () => {
  it("preserves semantic continuity while the visible presenter replaces messages", () => {
    let tick = 1000;
    const orchestrator = createAssistantConversationOrchestrator({
      sessionId: "session-1",
      now: () => ++tick,
    });

    const category = orchestrator.transition({
      cause: "category_selected",
      messageKey: "category_selected",
      renderedText:
        "Praias, ótima escolha. Quer ver todas ou prefere filtrar primeiro?",
      category: "beaches",
      journey: "explore",
      journeyStep: "filters",
      source: "explore",
    });
    const results = orchestrator.transition({
      cause: "results_found",
      messageKey: "results_found",
      renderedText:
        "Perfeito. Encontrei 4 opções. Quer começar pela Segunda Praia?",
      resultCount: 4,
      journeyStep: "results",
      source: "explore",
    });
    const place = orchestrator.transition({
      cause: "place_selected",
      messageKey: "place_selected",
      renderedText:
        "Essa é a Segunda Praia. Posso te levar até lá ou mostrar mais detalhes.",
      place: "Segunda Praia",
      journeyStep: "place",
      source: "place",
    });

    expect(results.previousTurnId).toBe(category.id);
    expect(place.previousTurnId).toBe(results.id);
    expect(place.nextState.currentCategory).toBe("beaches");
    expect(place.nextState.currentPlace).toBe("Segunda Praia");
    expect(place.nextState.resultCount).toBe(4);
    expect(place.nextState.previousAssistantMessage).toContain("Segunda Praia");
    expect(orchestrator.recentTurns()).toHaveLength(3);
  });

  it("deduplicates repeated semantic presentations without losing the visible turn", () => {
    const orchestrator = createAssistantConversationOrchestrator({
      sessionId: "dedupe-session",
      now: () => 500,
    });
    const input = {
      cause: "results_found",
      messageKey: "results_found",
      renderedText: "Encontrei 4 opções.",
      source: "explore",
      category: "beaches",
      resultCount: 4,
    } as const;

    const first = orchestrator.transition(input);
    const duplicate = orchestrator.transition(input);

    expect(duplicate.id).toBe(first.id);
    expect(orchestrator.recentTurns()).toHaveLength(1);
    expect(orchestrator.observability()).toMatchObject({
      turnsCreated: 1,
      duplicateAttempts: 1,
    });
  });

  it("does not deduplicate equal copy when semantic context changes", () => {
    const orchestrator = createAssistantConversationOrchestrator({
      sessionId: "semantic-dedupe-session",
      now: () => 700,
    });

    const first = orchestrator.transition({
      cause: "results_found",
      messageKey: "results_found",
      renderedText: "Encontrei 4 opções.",
      source: "explore",
      category: "beaches",
      resultCount: 4,
    });
    const second = orchestrator.transition({
      cause: "results_found",
      messageKey: "results_found",
      renderedText: "Encontrei 4 opções.",
      source: "explore",
      category: "restaurants",
      resultCount: 4,
    });

    expect(second.id).not.toBe(first.id);
    expect(second.nextState.previousCategory).toBe("beaches");
    expect(second.nextState.currentCategory).toBe("restaurants");
    expect(orchestrator.observability()).toMatchObject({
      turnsCreated: 2,
      duplicateAttempts: 0,
    });
  });

  it.each([
    ["category", "currentCategory", "beaches", null],
    ["place", "currentPlace", "Segunda Praia", null],
    ["activeDestination", "activeDestination", "itacare", null],
    ["currentBusiness", "currentBusiness", "business-9", null],
    ["commerceIntent", "commerceIntent", "restaurant_order", null],
    [
      "mapContext",
      "mapContext",
      {
        mode: "discover",
        activeCategory: "beaches",
        selectedPlaceId: "place-42",
      },
      null,
    ],
    ["filters", "currentFilters", ["nearby"], []],
    ["search", "currentSearch", "Segunda Praia", null],
    ["resultCount", "resultCount", 4, null],
    ["journey", "currentJourney", "explore", null],
    ["journeyStep", "currentJourneyStep", "results", null],
    ["navigationDestination", "navigationDestination", "place-42", null],
    ["navigationPhase", "navigationPhase", "active", null],
    ["locationPermission", "locationPermission", "granted", null],
    ["paymentState", "paymentState", "pending", null],
  ] as const)(
    "distinguishes an omitted %s from an explicit clear with identical copy",
    (field, stateField, filled, clear) => {
      const orchestrator = createAssistantConversationOrchestrator({
        sessionId: "clear-" + field,
        now: () => 700,
      });
      const input = {
        cause: "assistant_response",
        messageKey: "assistant_response",
        renderedText: "Certo.",
      };
      orchestrator.transition({
        ...input,
        messageKey: "seed",
        [field]: filled,
      });
      const omitted = orchestrator.transition(input);
      expect(omitted.nextState[stateField]).toEqual(filled);

      const pending = orchestrator.issueSequence();
      const clearInput = { ...input, [field]: clear };
      const cleared = orchestrator.transition(clearInput);
      expect(cleared.id).not.toBe(omitted.id);
      expect(cleared.nextState[stateField]).toEqual(
        field === "mapContext"
          ? { mode: null, activeCategory: null, selectedPlaceId: null }
          : clear,
      );
      expect(orchestrator.isCurrentSequence(pending)).toBe(false);

      const sequence = orchestrator.observability().asyncSequence;
      expect(orchestrator.transition({ ...clearInput }).id).toBe(cleared.id);
      expect(orchestrator.isCurrentSequence(sequence)).toBe(true);
      const omittedAgain = orchestrator.transition(input);
      expect(omittedAgain.id).not.toBe(cleared.id);
      expect(orchestrator.transition({ ...input }).id).toBe(omittedAgain.id);
      expect(orchestrator.observability()).toMatchObject({
        turnsCreated: 4,
        duplicateAttempts: 2,
      });
    },
  );

  it("preserves partial map-context updates while clearing a selected place", () => {
    const orchestrator = createAssistantConversationOrchestrator();
    const input = {
      cause: "assistant_response",
      messageKey: "assistant_response",
      renderedText: "Certo.",
    };
    orchestrator.transition({
      ...input,
      mapContext: {
        mode: "discover",
        activeCategory: "beaches",
        selectedPlaceId: "place-42",
      },
    });
    const omitted = orchestrator.transition({
      ...input,
      mapContext: { mode: "discover" },
    });
    const cleared = orchestrator.transition({
      ...input,
      mapContext: { mode: "discover", selectedPlaceId: null },
    });
    expect(omitted.nextState.mapContext.selectedPlaceId).toBe("place-42");
    expect(cleared.id).not.toBe(omitted.id);
    expect(cleared.nextState.mapContext).toEqual({
      mode: "discover",
      activeCategory: "beaches",
      selectedPlaceId: null,
    });
  });

  it("keeps deduplication of equivalent presentation defaults", () => {
    const orchestrator = createAssistantConversationOrchestrator();
    const input = {
      cause: "assistant_response",
      messageKey: "assistant_response",
      renderedText: "Certo.",
    } as const;
    const first = orchestrator.transition(input);
    const equivalent = orchestrator.transition({
      ...input,
      entities: {},
      actions: [],
      priority: "contextual",
    });
    expect(equivalent.id).toBe(first.id);
    expect(orchestrator.observability()).toMatchObject({
      turnsCreated: 1,
      duplicateAttempts: 1,
    });
  });

  it("keeps cumulative turn metrics beyond the bounded recent-turn buffer", () => {
    const orchestrator = createAssistantConversationOrchestrator({
      sessionId: "metrics-session",
      maxRecentTurns: 4,
      now: () => 900,
    });

    for (let index = 0; index < 7; index += 1) {
      orchestrator.transition({
        cause: "assistant_response",
        messageKey: "assistant_response",
        renderedText: `Resposta ${index}`,
        source: "assistant_runtime",
      });
    }

    expect(orchestrator.recentTurns()).toHaveLength(4);
    expect(orchestrator.observability().turnsCreated).toBe(7);
  });

  it("keeps previous category/place and supports stale async supersession", () => {
    const orchestrator = createAssistantConversationOrchestrator({
      sessionId: "session-2",
      now: () => 42,
    });

    orchestrator.transition({
      cause: "place_selected",
      messageKey: "place_selected",
      renderedText: "Essa é a Primeira Praia.",
      category: "beaches",
      place: "Primeira Praia",
    });
    orchestrator.transition({
      cause: "category_selected",
      messageKey: "category_selected",
      renderedText: "Restaurantes. Quer filtrar ou ver todos?",
      category: "restaurants",
      place: null,
    });

    const firstRequest = orchestrator.issueSequence();
    const secondRequest = orchestrator.issueSequence();
    const snapshot = orchestrator.snapshot();

    expect(snapshot.previousCategory).toBe("beaches");
    expect(snapshot.currentCategory).toBe("restaurants");
    expect(snapshot.previousPlace).toBe("Primeira Praia");
    expect(snapshot.currentPlace).toBeNull();
    expect(orchestrator.isCurrentSequence(firstRequest)).toBe(false);
    expect(orchestrator.isCurrentSequence(secondRequest)).toBe(true);

    orchestrator.recordStaleResponseDropped();
    orchestrator.recordStaleResponseDropped();
    expect(orchestrator.observability().staleResponsesDropped).toBe(2);
  });
  it("carries destination, business, commerce and map context across turns", () => {
    const orchestrator = createAssistantConversationOrchestrator({
      sessionId: "continuous-context",
      now: () => 100,
    });

    orchestrator.transition({
      cause: "destination_loaded",
      messageKey: "destination_loaded",
      renderedText: "Estamos em Morro de São Paulo.",
      activeDestination: "morro-de-sao-paulo",
      mapContext: {
        mode: "discover",
        activeCategory: "restaurants",
        selectedPlaceId: "place-42",
      },
    });
    const next = orchestrator.transition({
      cause: "commerce_interest",
      messageKey: "commerce_interest",
      renderedText: "Posso continuar com essa opção.",
      currentBusiness: "business-9",
      commerceIntent: "restaurant_order",
    });

    expect(next.nextState).toMatchObject({
      activeDestination: "morro-de-sao-paulo",
      currentBusiness: "business-9",
      commerceIntent: "restaurant_order",
      mapContext: {
        mode: "discover",
        activeCategory: "restaurants",
        selectedPlaceId: "place-42",
      },
    });
  });

  it("restores bounded conversation context only for the same session", () => {
    const original = createAssistantConversationOrchestrator({
      sessionId: "resume-session",
      now: () => 200,
    });

    for (let index = 0; index < 14; index += 1) {
      original.transition({
        cause: "navigation_progress",
        messageKey: "navigation_progress",
        renderedText: `Etapa ${index}`,
        navigationHistoryEntry: {
          destination: `place-${index}`,
          phase: "active",
          timestamp: index,
        },
      });
    }

    const persisted = original.snapshot();
    const restored = createAssistantConversationOrchestrator({
      sessionId: "resume-session",
      initialState: persisted,
      now: () => 300,
    });
    const rejected = createAssistantConversationOrchestrator({
      sessionId: "different-session",
      initialState: persisted,
      now: () => 300,
    });

    expect(restored.snapshot().navigationHistory).toHaveLength(12);
    expect(restored.snapshot().navigationHistory[0]?.destination).toBe(
      "place-2",
    );
    expect(rejected.snapshot().activeDestination).toBeNull();
    expect(rejected.snapshot().navigationHistory).toEqual([]);
  });
});
