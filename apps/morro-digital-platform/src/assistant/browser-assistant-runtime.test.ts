import {
  ensureFeatureStyles,
  createFeatureStyleGate,
} from "../map/feature-styles.js";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import {
  ASSISTANT_PROFILE_STORAGE_KEY,
  readSavedPlaces,
  sameAssistantProfilePlace,
  createAssistantUserProfileManager,
  createAssistantContextManager,
  analyzeAssistantIntent,
  normalizeAssistantText,
  createAssistantDialogController,
  createDefaultAssistantContext,
  getAssistantMainMenu,
  normalizeAssistantVoiceLanguage,
  type AssistantDialogResponse,
  type AssistantActiveTourContext,
  type AssistantDialogIntentHandler,
} from "@touristic/assistant";
import {
  activeMorroDestination,
  unavailableLocalInformation,
  createAssistantBrowserDomainHandlers,
} from "./assistant-domain-adapter.js";
import { createAssistantNavigationAppHandlers } from "./assistant-navigation-adapter.js";
import { photosCopy } from "./assistant-domain-copy.js";
import { createAssistantSearchHandler } from "./assistant-search-adapter.js";
import { resolveAssistantMenuCommand } from "./assistant-menu-command-router.js";
import ts from "typescript";
import {
  normalizeAssistantContextualLanguage,
  resolveAssistantContextualCategoryLabel,
  resolveAssistantContextualCopy,
  resolveExploreContextualState,
  resolveExploreLocationCount,
} from "./assistant-contextual-state.js";
import { evaluateConversationPolicy } from "./assistant-conversation-policy.js";
import { composeConversationResponse } from "./assistant-conversation-response-composer.js";
import { composeConversationVoice } from "./assistant-conversation-voice-composer.js";
import { assistantUiStateStatus } from "./assistant-ui-state.js";
import {
  getAssistantConversationOrchestrator,
  type ConversationTurn,
} from "./assistant-conversation-orchestrator.js";
import { publishedMapAnswer } from "./assistant-published-destination-adapter.js";
import {
  discoveryMatches,
  scopedDiscovery,
  type DiscoveryOption,
} from "../map/explore-locations-v1-flow.js";
import { describe, expect, it, vi } from "vitest";

function runtimeClosure(name: string): string {
  let result = "";
  function find(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name)
      result = node.initializer?.getText(ast) ?? "";
    ts.forEachChild(node, find);
  }
  find(ast);
  if (!result) throw new Error(`Actual runtime closure missing: ${name}`);
  return result;
}

function runtimeLifetime(): string {
  const lifetime = source.match(
    /let destroyed = false;[\s\S]*?let requestGeneration = 0;/,
  );
  if (!lifetime) throw new Error("Runtime lifetime missing");
  return lifetime[0];
}

function runtimeFunction(name: string): string {
  const declaration = ast.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  if (!declaration) throw new Error(`Actual runtime function missing: ${name}`);
  return declaration.getText(ast);
}

function failureFixture(
  language = "pt-BR",
  styleLoader: typeof ensureFeatureStyles = ensureFeatureStyles,
  domainHandlers: Partial<Record<string, AssistantDialogIntentHandler>> = {
    help: () => {
      throw new Error("handler failed");
    },
  },
  destinationId = "morro-de-sao-paulo",
  navigation = true,
  name = destinationId,
  source: "destination-owner" | "static-fallback" = "destination-owner",
) {
  class Input {
    value = "ajuda";
  }
  const input = new Input();
  class Key {
    key = "Enter";
    shiftKey = false;
    isComposing = false;
    prevented = false;
    preventDefault() {
      this.prevented = true;
    }
  }
  class OptionEvent {
    detail = { value: "beaches" };
  }
  const events: string[] = [];
  const messages: string[] = [];
  const llm = vi.fn<AssistantDialogIntentHandler>(async () => null);
  let state = createDefaultAssistantContext(() => 1000);
  const document = {
    documentElement: { lang: language },
    querySelector: () => null,
  };
  const active = {
    source,
    destination: {
      name,
      id: destinationId,
      modules: { assistant: true, navigation },
    },
  };
  const resolveDestination = vi.fn(() => null);
  const start = vi.fn();
  const dependencies = {
    options: {
      document,
      currentDestination: () => active,
      navigation: { start, stop: vi.fn() },
    },
    unavailableLocalInformation,
    activeMorroDestination,
    ensureFeatureStyles: styleLoader,
    assistantUiStateStatus,
    createAssistantDialogController,
    getAssistantMainMenu,
    normalizeAssistantVoiceLanguage,
    voiceLanguage: () =>
      normalizeAssistantVoiceLanguage(document.documentElement.lang),
    createAssistantLlmHandler: () => llm,
    context: {
      getContext: () => state,
      updateContext: (value: Partial<typeof state>) => {
        state = { ...state, ...value };
      },
      addToHistory: vi.fn(),
    },
    profile: undefined,
    domainHandlers,
    intelligenceHandlers: {},
    createAssistantNavigationAppHandlers,
    createMorroAssistantV1DestinationResolver: () => ({ resolveDestination }),
    dispatchAssistantUiState: (_: unknown, value: string) => events.push(value),
    appendStandardMessage: (_: unknown, text: string) => messages.push(text),
    input,
    HTMLInputElement: Input,
    KeyboardEvent: Key,
    CustomEvent: OptionEvent,
    readOptionOverride: () => null,
  };
  const declarations = [
    "runtimeErrorResponse",
    "isRuntimeErrorResponse",
    "withPresentationLanguage",
    "navigationHandlers",
    "controller",
    "processInputTurn",
    "processInput",
    "submitInput",
    "onComposerInput",
    "onCompositionStart",
    "onCompositionEnd",
    "onInputKeyDown",
    "onOptionSelected",
    "onVoiceClick",
  ]
    .map((name) => `const ${name} = ${runtimeClosure(name)};`)
    .join("\n");
  const voiceAst = ts.createSourceFile(
    "voice.ts",
    `const voice = ${runtimeClosure("voiceInput")};`,
    ts.ScriptTarget.Latest,
    true,
  );
  let onResult = "";
  let onError = "";
  function findVoice(node: ts.Node): void {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(voiceAst) === "onResult"
    )
      onResult = node.initializer.getText(voiceAst);
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(voiceAst) === "onError"
    )
      onError = node.initializer.getText(voiceAst);
    ts.forEachChild(node, findVoice);
  }
  findVoice(voiceAst);
  if (!onResult || !onError) throw new Error("Actual voice callbacks missing");
  const runtimeFunctions = [
    "supersededResponse",
    "assistantRecoveryResponse",
    "voiceInputMessage",
  ]
    .map(runtimeFunction)
    .join("\n");
  const compiled = ts.transpileModule(
    `
    ${runtimeFunctions}
    let destroyed = false, assistantUiGeneration = 0, composerRevision = 0, composerComposing = false;
    let assistantVoiceUiGeneration = 0;
    const voiceInput = null;
    let legacyMenuRouting = false;
    let executeInputTurn = (value) => controller.processUserInput(value);
    ${declarations}
    const onVoiceResult = ${onResult};
    const onVoiceError = ${onError};
    return { processInput, submitInput, onComposerInput, onCompositionStart, onCompositionEnd, onInputKeyDown, onOptionSelected, onVoiceResult, onVoiceError, onVoiceClick,
      destroy() { destroyed = true; },
      setTurn(turn) { executeInputTurn = turn; },
      setLocalOnly() { executeInputTurn = (value) => controller.processUserInput(value, undefined, undefined, true); },
      seedNavigation(guard) {
        context.updateContext({ awaiting: { type: "confirmar_navegacao", intent: "navigate" }, pendingRoute: { name: "Farol", longitude: -38.913, latitude: -13.376 } });
        executeInputTurn = (value) => controller.processUserInput(value, guard);
      },
      failTurn() { executeInputTurn = async () => { throw new Error("turn failed"); }; } };
  `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const createRuntime = compileFunction(
    compiled,
    Object.keys(dependencies),
  ) as (...values: unknown[]) => {
    processInput(value: string): Promise<AssistantDialogResponse>;
    submitInput(source: "button" | "keyboard"): void;
    failTurn(): void;
    destroy(): void;
    setTurn(turn: () => Promise<AssistantDialogResponse>): void;
    setLocalOnly(): void;
    seedNavigation(guard: () => boolean): void;
    onComposerInput(): void;
    onCompositionStart(): void;
    onCompositionEnd(): void;
    onInputKeyDown(event: Key): void;
    onOptionSelected(event: OptionEvent): void;
    onVoiceResult(value: string): void;
    onVoiceError(): void;
    onVoiceClick(): void;
  };
  const runtime = createRuntime(...Object.values(dependencies));
  return {
    ...runtime,
    start,
    resolveDestination,
    input,
    events,
    messages,
    llm,
    Key,
    OptionEvent,
    document: dependencies.options.document,
  };
}

const settleTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
const failedResponse: AssistantDialogResponse = {
  text: "failed",
  metadata: { domain: "assistant_runtime", state: "error" },
};

describe("explicit arrival question", () => {
  it.each([
    ["itacare", "Itacaré", "como chegar em Itacaré", true],
    ["itacare", "Itacaré", "como chegar em Itacaré", false],
    ["ilheus-ba", "Ilhéus", "Como chegar em ILHEUS?", false],
    ["ilheus-ba", "Ilhéus", "como chegar em Ilhéus", true],
    ["ilheus-ba", "Ilhéus", "como chegar em ilheus-ba", true],
  ] as const)(
    "answers for %s (%s) without routing %s (navigation %s)",
    async (id, name, input, navigation) => {
      const f = failureFixture(
        "pt-BR",
        ensureFeatureStyles,
        {},
        id,
        navigation,
        name,
      );
      const response = await f.processInput(input);
      expect(response.metadata).toEqual({
        domain: "transport",
        state: "destination_unavailable",
      });
      expect(response.text).toBe(
        "Não tenho informações locais verificadas para este destino.",
      );
      expect(f.resolveDestination).not.toHaveBeenCalled();
      expect(f.start).not.toHaveBeenCalled();
      expect(f.llm).not.toHaveBeenCalled();
    },
  );
  it("does not treat a fallback as destination authority", async () => {
    const f = failureFixture(
      "pt-BR",
      ensureFeatureStyles,
      {},
      "ilheus",
      true,
      "Ilhéus",
      "static-fallback",
    );
    expect(
      (await f.processInput("como chegar em Ilhéus")).metadata?.navigation,
    ).toBe("awaiting_destination");
  });
  it.each([
    ["itacare", "como chegar"],
    ["itacare", "como chegar em Ilhéus"],
    ["morro-de-sao-paulo", "como chegar em Morro de São Paulo"],
    ["morro-de-sao-paulo", "como chegar em morro-de-sao-paulo"],
    ["morro-de-sao-paulo", "como chegar em Itacaré"],
    ["morro-de-sao-paulo", "como chegar a Segunda Praia"],
    ["itacare", "como chegar em Itacaré centro"],
  ])("keeps navigation in %s for %s", async (id, input) => {
    const f = failureFixture(
      "pt-BR",
      ensureFeatureStyles,
      {},
      id,
      true,
      id === "itacare" ? "Itacaré" : "Morro de São Paulo",
    );
    const response = await f.processInput(input);
    expect(response.metadata?.navigation).toMatch(
      /^destination_not_found$|^awaiting_destination$/,
    );
    expect(f.start).not.toHaveBeenCalled();
  });
});

describe("assistant navigation startup request ownership", () => {
  it("forwards the current turn guard to the Morro confirmation handler", async () => {
    const f = failureFixture();
    let current = true;
    f.seedNavigation(() => current);
    f.start.mockImplementationOnce(
      async (_coords, _options, check?: () => void) => {
        check?.();
        current = false;
        check?.();
        return { features: [] };
      },
    );
    const response = await f.processInput("sim");
    expect(f.start).toHaveBeenCalledWith(
      { longitude: -38.913, latitude: -13.376 },
      {},
      expect.any(Function),
    );
    expect(response.metadata?.navigation).not.toBe("started");
    expect(f.llm).not.toHaveBeenCalled();
  });
});

describe("assistant presentation language at the real handler boundary", () => {
  it("keeps Portuguese weather text and actions for a Portuguese question with shared words", async () => {
    const fetchWeather = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            temperatureCelsius: 28,
            temperatureMaxCelsius: 31,
            temperatureMinCelsius: 24,
            humidityPercent: 78,
            windSpeedKph: 18,
            rainChancePercent: 10,
            weatherCode: 2,
            isDay: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination,
      fetch: fetchWeather,
    });
    const f = failureFixture("pt-BR", ensureFeatureStyles, handlers);

    const response = await f.processInput("Como está o tempo amanhã?");

    expect(response.metadata).toEqual(
      expect.objectContaining({ language: "pt" }),
    );
    expect(response.text).toContain("Agora em Morro de São Paulo");
    expect(response.options?.[0]?.label).toBe("Temperatura agora");
    expect(fetchWeather).toHaveBeenCalledExactlyOnceWith(
      "/api/weather",
      expect.any(Object),
    );
  });

  it("reads the current preference for each turn without changing the submitted text", async () => {
    const handler = vi.fn<AssistantDialogIntentHandler>((request) => ({
      text: request.intent.entities.language ?? "missing",
    }));
    const f = failureFixture("es", ensureFeatureStyles, { weather: handler });
    const input = "Como está o tempo amanhã?";

    for (const [locale, expected] of [
      ["es", "es"],
      ["pt-BR", "pt"],
      ["en-US", "en"],
      ["he-IL", "he"],
      ["pt-BR", "pt"],
    ] as const) {
      f.document.documentElement.lang = locale;
      const response = await f.processInput(input);
      expect(response.text).toBe(expected);
      expect(handler).toHaveBeenLastCalledWith(
        expect.objectContaining({ input }),
      );
    }
  });
});

describe("localized recovery at the real runtime controller boundary", () => {
  it.each([
    [
      "pt-BR",
      "Não consegui responder agora. Tente reformular ou escolha uma opção.",
      "Ajuda",
      "Escolha Ajuda para ver o que posso fazer, ou uma categoria para explorar o mapa.",
    ],
    [
      "en-US",
      "I couldn’t answer just now. Try rephrasing or choose an option.",
      "Help",
      "Choose Help to see what I can do, or a category to explore the map.",
    ],
    [
      "es-ES",
      "No pude responder ahora. Prueba a reformular el mensaje o elige una opción.",
      "Ayuda",
      "Elige Ayuda para ver qué puedo hacer, o una categoría para explorar el mapa.",
    ],
    [
      "he-IL",
      "לא הצלחתי להשיב כרגע. אפשר לנסח מחדש או לבחור אפשרות.",
      "עזרה",
      "אפשר לבחור בעזרה כדי לראות במה אוכל לעזור, או בקטגוריה כדי לסייר במפה.",
    ],
  ])(
    "keeps all four unresolved turns in %s",
    async (locale, expected, help, escalated) => {
      const helpHandler = createAssistantBrowserDomainHandlers().help;
      if (!helpHandler) throw new Error("Actual help handler missing");
      const f = failureFixture(locale, ensureFeatureStyles, {
        help: helpHandler,
      });
      const responses: AssistantDialogResponse[] = [];
      for (let turn = 0; turn < 4; turn += 1) {
        responses.push(await f.processInput("xyz qwerty incompreensivel"));
      }

      expect
        .soft(responses.slice(0, 3).map((response) => response.text))
        .toEqual([expected, expected, expected]);
      expect.soft(responses[3]?.options?.[0]?.label).toBe(help);
      expect(responses[3]?.text).toBe(escalated);
      expect(responses[3]?.metadata).toEqual({
        domain: "fallback",
        state: "escalated",
      });
      const canonicalOptions = getAssistantMainMenu(
        normalizeAssistantVoiceLanguage(locale),
      ).filter((option) =>
        ["help", "beaches", "restaurants"].includes(option.value),
      );
      expect(responses[0]?.options).toEqual(canonicalOptions);
      expect(responses[0]?.options?.map((option) => option.value)).toEqual([
        "beaches",
        "restaurants",
        "help",
      ]);
      expect(responses[3]?.options?.map((option) => option.value)).toEqual([
        normalizeAssistantVoiceLanguage(locale) === "he" ? "help" : help,
        canonicalOptions.find((option) => option.value === "beaches")?.label,
        canonicalOptions.find((option) => option.value === "restaurants")
          ?.label,
      ]);
      const helpOption = responses[3]?.options?.[0];
      if (!helpOption) throw new Error("Escalated help option missing");
      expect(f.llm).toHaveBeenCalledTimes(4);
      const recovered = await f.processInput(helpOption.value);
      expect(recovered.metadata?.domain).toBe("help");
      expect(f.llm).toHaveBeenCalledTimes(4);
    },
  );

  it("reads a changed presentation language before the fourth fallback", async () => {
    const f = failureFixture("en", ensureFeatureStyles, {});
    for (let turn = 0; turn < 3; turn += 1) {
      await f.processInput("xyz qwerty incompreensivel");
    }
    f.document.documentElement.lang = "he";
    const response = await f.processInput("xyz qwerty incompreensivel");
    expect(response.options?.[0]?.label).toBe("עזרה");
    expect(response.metadata).toEqual({
      domain: "fallback",
      state: "escalated",
    });
  });

  it.each([
    [
      "pt-BR",
      "Escolha uma categoria ou digite o nome de um lugar para explorar o mapa.",
    ],
    ["en-US", "Choose a category or type a place name to explore the map."],
    [
      "es-ES",
      "Elige una categoría o escribe el nombre de un lugar para explorar el mapa.",
    ],
    ["he-IL", "כדי לסייר במפה, אפשר לבחור קטגוריה או להקליד שם של מקום."],
  ])(
    "localizes the actual empty turn in %s without starting a request",
    async (locale, expected) => {
      const syncExploreContext = vi.fn();
      const compiled = ts.transpileModule(
        `${runtimeFunction("assistantRecoveryResponse")}\nreturn ${runtimeClosure("executeInputTurn")};`,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
      ).outputText;
      const createTurn = compileFunction(compiled, [
        "getAssistantMainMenu",
        "presentationLanguage",
        "syncExploreContext",
      ]) as (
        ...values: unknown[]
      ) => (input: string) => Promise<AssistantDialogResponse>;
      const turn = createTurn(
        getAssistantMainMenu,
        () => normalizeAssistantVoiceLanguage(locale),
        syncExploreContext,
      );
      expect(await turn("   ")).toEqual({ text: expected });
      expect(syncExploreContext).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "pt-BR",
      "A entrada por voz não está disponível neste navegador. Digite sua mensagem.",
      "Não foi possível usar a entrada por voz agora. Tente novamente ou digite sua mensagem.",
    ],
    [
      "en-US",
      "Voice input isn’t available in this browser. Type your message.",
      "Voice input couldn’t be used just now. Try again or type your message.",
    ],
    [
      "es-ES",
      "La entrada por voz no está disponible en este navegador. Escribe tu mensaje.",
      "No se pudo usar la entrada por voz ahora. Inténtalo de nuevo o escribe tu mensaje.",
    ],
    [
      "he-IL",
      "קלט קולי לא זמין בדפדפן הזה. אפשר להקליד את ההודעה.",
      "לא ניתן היה להשתמש בקלט הקולי כרגע. אפשר לנסות שוב או להקליד את ההודעה.",
    ],
  ])(
    "projects usable alternatives from real voice callbacks in %s",
    (locale, unsupported, error) => {
      const unavailable = failureFixture(locale);
      unavailable.onVoiceClick();
      expect(unavailable.events).toEqual(["error"]);
      expect(unavailable.messages).toEqual([unsupported]);
      expect(unavailable.input.value).toBe("ajuda");

      const failed = failureFixture(locale);
      failed.onVoiceError();
      expect(failed.events).toEqual(["error"]);
      expect(failed.messages).toEqual([error]);
      expect(failed.input.value).toBe("ajuda");
    },
  );
});

function deferredTurn() {
  let resolve!: (response: AssistantDialogResponse) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<AssistantDialogResponse>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function pendingAssistantFixture(
  resolveMenu?: typeof resolveAssistantMenuCommand,
  retainFlow = false,
  fallback?: AssistantDialogIntentHandler,
  focus?: { uniquePlace: () => Promise<unknown>; execute: () => unknown },
  catalog?: {
    id: string;
    fetch: typeof globalThis.fetch;
    choices: readonly DiscoveryOption[];
    loading?: boolean;
    afterProjection?: () => void;
  },
) {
  const pending = deferredTurn();
  const handler = vi.fn<AssistantDialogIntentHandler>(() => pending.promise);
  const context = createAssistantContextManager();
  const messages: Array<{ sender: string; html: string }> = [];
  const assistantNodes: Array<{ dataset: Record<string, string> }> = [];
  const uiStates: string[] = [];
  const voice = { speak: vi.fn() };
  const events: unknown[] = [];
  let details: ConversationTurn | undefined;
  const retainedMessage = {
    textContent: "Escolha um local",
    dataset: { messageType: "category-flow" } as Record<string, string>,
  };
  const retainedAttributes = new Map([
    ["aria-label", retainedMessage.textContent],
  ]);
  const retainedOptions = [
    { label: "Toca do Morcego", value: "Toca do Morcego" },
    { label: "Toca do Morcego", value: "Toca do Morcego" },
  ];
  const retainedResults = {
    setAttribute: (name: string, value: string) =>
      retainedAttributes.set(name, value),
  };
  const document = {
    documentElement: { lang: "pt" },
    querySelectorAll: () => assistantNodes,
    querySelector: (selector: string) =>
      !retainFlow
        ? null
        : selector === "#assistant-category-results"
          ? retainedResults
          : selector === "#assistant-category-results-message"
            ? retainedMessage
            : null,
    getElementById: () => ({
      dataset: {
        osmSourceState: catalog?.loading ? "loading" : "ready",
        editorialState: "ready",
      },
      textContent: "Selected place A",
      isConnected: true,
      hidden: false,
      classList: { contains: () => false },
      getAttribute: () => null,
    }),
    dispatchEvent: (event: unknown) => events.push(event),
  } as unknown as Document;
  const conversation = getAssistantConversationOrchestrator(document);
  const execute = vi.fn(async () => {
    conversation.transition({
      cause: "place_selected",
      messageKey: "place_selected",
      renderedText: "Selected place A",
      place: "Praia A",
      source: "explore",
    });
    return true;
  });
  const exploreState = () => ({
    stage: "detail",
    place: "Praia A",
    category: "beaches",
  });
  const scoped = {
    source: "destination-owner" as const,
    destination: {
      id: catalog?.id ?? "itacare",
      name: "Destino QA",
      countryCode: "BR",
      timezone: "America/Bahia",
      currency: "BRL",
      center: { latitude: -14.27, longitude: -38.99 },
      radiusMeters: 3000,
      modules: { assistant: true, map: true, navigation: true },
    },
  };
  let query = "";
  if (catalog)
    execute.mockImplementation(async (...args: unknown[]) => {
      const command = args[0] as { query: string };
      query = command.query;
      conversation.transition({
        cause: "results_found",
        messageKey: "results_found",
        renderedText: "Lista do mapa",
        source: "explore",
      });
      if (catalog.afterProjection) queueMicrotask(catalog.afterProjection);
      return true;
    });
  const dependencies = {
    activeMorroDestination,
    managerOptions: {
      currentDestination: focus || catalog ? () => scoped : currentDestination,
    },
    createPublishedAssistantLookup: () => ({ ...focus, current: () => true }),
    executeAssistantV1ResidualCommand: focus?.execute,
    navigationActive: false,
    document,
    conversation,
    options: {
      document,
      explore: {
        execute,
        getState: exploreState,
        ...(catalog
          ? {
              getDiscoveryMembers: () =>
                discoveryMatches(
                  scopedDiscovery(catalog.choices, {
                    destinationId: catalog.id,
                    bbox: [-39, -14.3, -38.97, -14.25],
                  }),
                  catalog.id,
                  [{ kind: "search", value: query }],
                ),
            }
          : {}),
      },
    },
    publishedMapAnswer,
    createDomainHandlers: (isCurrent: () => boolean) =>
      createAssistantBrowserDomainHandlers({
        currentDestination: () => scoped,
        ...(catalog ? { fetch: catalog.fetch } : {}),
        isCurrent,
      }),
    getAssistantConversationOrchestrator,
    createAssistantDialogController,
    getAssistantMainMenu,
    normalizeAssistantVoiceLanguage,
    assistantUiStateStatus,
    context,
    profile: { recordInteraction: vi.fn() },
    domainHandlers: fallback
      ? { unknown: handler, place_search: handler }
      : { help: handler },
    intelligenceHandlers: {},
    navigationHandlers: {},
    createAssistantLlmHandler: () => fallback ?? (async () => null),
    messages: {
      append: (message: { sender: string; html: string }) => {
        messages.push(message);
        if (message.sender === "assistant")
          assistantNodes.push({ dataset: {} });
      },
    },
    renderPlaceDetailMessage: (
      _location: unknown,
      _category: string,
      _description: string,
      turn: ConversationTurn,
    ) => {
      details = turn;
    },
    ensureFeatureStyles: () => null,
    assistantMessagesArea: () => null,
    ASSISTANT_FLOW_MESSAGE_ID: "assistant-flow-message",
    placeDetailStyles: createFeatureStyleGate(document),
    dispatchAssistantUiState: (_document: Document, state: string) =>
      uiStates.push(state),
    currentLocale: () => "pt",
    presentationLanguage: () =>
      normalizeAssistantVoiceLanguage(document.documentElement.lang),
    voiceLanguage: () =>
      normalizeAssistantVoiceLanguage(document.documentElement.lang),
    voice,
    syncExploreContext: () => undefined,
    readExploreState: exploreState,
    analyzeAssistantIntent,
    normalizeAssistantText,
    photosCopy,
    commerceCheckoutUrl: () => null,
    resolveAssistantV1ResidualCommand: () => null,
    resolveAssistantV1PlaceAction: () => null,
    readVisiblePresentation: () =>
      retainFlow
        ? {
            text: retainedMessage.textContent,
            options: retainedOptions,
          }
        : null,
    resolveAssistantMenuCommand:
      resolveMenu ??
      ((_document: Document, value: string) =>
        value === "beaches"
          ? { type: "open_category", category: "beaches" }
          : null),
    CONTROLLER_OWNED_AWAITING_TYPES: new Set(),
    clearAssistantDomOptions: vi.fn(),
    removePhotoPresentation: vi.fn(),
    readPlaceOwnedActionValues: () => [],
    readAssistantResponseOptions: (response: AssistantDialogResponse) =>
      response.options ?? [],
    renderAssistantDomOptions: vi.fn(),
    revealLatestAssistantContent: () => undefined,
    readPhotoPresentation: () => null,
    isPhotoResponse: () => false,
    resolveAssistantRuntimeAction: () => ({
      type: "open_category",
      category: "beaches",
    }),
    CustomEvent: class {
      constructor(
        readonly type: string,
        readonly init: unknown,
      ) {}
    },
  };
  const exploreAst = ts.createSourceFile(
    "explore-locations-control.ts",
    readFileSync(
      new URL("../map/explore-locations-control.ts", import.meta.url),
      "utf8",
    ),
    ts.ScriptTarget.Latest,
  );
  const detailConsumers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      [
        "readActivePlaceDetail",
        "handlePlaceAction",
        "isDetailSurfaceVisible",
        "ownsVisiblePresentation",
      ].includes(node.name.getText(exploreAst))
    ) {
      detailConsumers.push(`const ${node.getText(exploreAst)};`);
    }
    ts.forEachChild(node, visit);
  };
  visit(exploreAst);
  if (![2, 4].includes(detailConsumers.length))
    throw new Error("Actual detail action consumers missing");
  const declarations = [
    "runtimeErrorResponse",
    "withPresentationLanguage",
    "controller",
    "dropStaleResponse",
    "appendStandardMessage",
    "presentExploreSelectionFeedback",
    "executeInputTurn",
    "processInputTurn",
    "processInput",
  ]
    .map((name) => `const ${name} = ${runtimeClosure(name)};`)
    .join("\n");
  const functions = [
    "supersededResponse",
    "assistantRecoveryResponse",
    "snapshotPresentation",
    "readRuntimeAction",
    "isUnknownArray",
    "readDeterministicExploreCommands",
    "readPublishedAssistantFocusQuery",
  ]
    .map(runtimeFunction)
    .join("\n");
  // Both production consumers share one real orchestrator and context manager.
  // Only external handlers and browser presentation boundaries are fixtures.
  const destroy = source.match(
    /destroy\(\): void \{[\s\S]*?(?=view\?\.removeEventListener)/,
  );
  if (!destroy) throw new Error("Runtime teardown missing");
  const compiled = ts.transpileModule(
    `
    ${runtimeLifetime()}
    let assistantUiGeneration=0, currentPresentation=null, legacyMenuRouting=false;
    let detailLifecycle, lifecycleTicket;
    const interactionGeneration=1, sectionOrigins=new WeakMap();
    let catalogCommandGeneration=0;
    const activeStage="detail", activePlaceLocation={name:"Praia A",category:"beaches"};
    const activePlaceActionValues=Object.freeze(["place-action:info:place-a"]);
    const activePlaceDetail={placeId:"place-a",location:activePlaceLocation,categoryLabel:"Praias",description:"Confirmed place A details",locale:"pt"};
    ${functions}
    ${declarations}
    ${detailConsumers.join("\n")}
    return {
      process:(value,source="programmatic")=>processInput(value,undefined,false,source),
      controller,
      showDetails:()=>handlePlaceAction("place-action:info:place-a"),
      ${destroy[0]}}
    };
  `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const create = compileFunction(compiled, Object.keys(dependencies)) as (
    ...values: unknown[]
  ) => {
    process(
      value: string,
      source?: "programmatic" | "voice",
    ): Promise<AssistantDialogResponse>;
    controller: {
      processUserInput(input: string): Promise<AssistantDialogResponse>;
    };
    destroy(): void;
    showDetails(): void;
  };
  return {
    ...create(...Object.values(dependencies)),
    document,
    pending,
    handler,
    context,
    conversation,
    messages,
    uiStates,
    voice,
    execute,
    events,
    details: () => details,
    renderedOptions: dependencies.renderAssistantDomOptions,
    retainedMessage,
    retainedAttributes,
    retainedOptions,
  };
}

describe("pending assistant response and explicit place details", () => {
  it.each([
    [false, "response"],
    [true, "response"],
    [false, "handler failure"],
    [true, "handler failure"],
    [false, "runtime rejection"],
    [true, "runtime rejection"],
  ] as const)(
    "preserves details (already open: %s) after an old %s and accepts a later voice request",
    async (alreadyOpen, outcome) => {
      const f = pendingAssistantFixture();
      if (alreadyOpen) f.showDetails();
      if (outcome === "runtime rejection") {
        vi.spyOn(f.controller, "processUserInput").mockImplementationOnce(
          () => f.pending.promise,
        );
      }
      const old = f.process("ajuda").then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      f.showDetails();
      const details = f.details()!;
      const contextAfterDetails = f.context.getContext();
      if (outcome === "response") {
        f.pending.resolve({
          text: "Obsolete answer",
          options: [{ label: "Obsolete option", value: "old-option" }],
          metadata: { action: "show_beaches" },
        });
      } else {
        f.pending.reject(Error("Obsolete failure"));
      }
      expect(await old).toMatchObject({
        value: { metadata: { state: "superseded" } },
      });
      expect(f.conversation.snapshot().lastMeaningfulTurn).toBe(details.id);
      expect(f.conversation.recentTurns()).toHaveLength(1);
      expect(f.messages.filter(({ sender }) => sender === "assistant")).toEqual(
        [],
      );
      expect(f.context.getContext()).toEqual(contextAfterDetails);
      expect(f.voice.speak).not.toHaveBeenCalled();
      expect(f.execute).not.toHaveBeenCalled();
      expect(f.renderedOptions).not.toHaveBeenCalled();
      expect(f.uiStates).not.toContain("error");

      f.handler.mockResolvedValueOnce({ text: "A new intentional answer" });
      const current = await f.process("ajuda", "voice");
      expect(current.text).toBe("A new intentional answer");
      expect(f.conversation.recentTurns().at(-1)).toMatchObject({
        cause: "assistant_response",
        previousTurnId: details.id,
        renderedText: "A new intentional answer",
      });
      expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith(
        "A new intentional answer",
        "pt",
      );
      expect(
        f.context.getContext().history.map(({ response }) => response),
      ).toEqual(["A new intentional answer"]);
    },
  );

  it.each([false, true])(
    "handles a pending successful local answer when the locale changes: %s",
    async (changed) => {
      const f = pendingAssistantFixture();
      const obsoleteText = "Resposta local em português";
      const awaiting = f.process("ajuda");
      await settleTurn();
      expect(f.handler).toHaveBeenCalledTimes(1);
      expect(f.handler.mock.calls[0]?.[0].intent.entities.language).toBe("pt");
      const sequence = f.conversation.observability().asyncSequence;
      if (changed) f.document.documentElement.lang = "en-US";
      expect(f.conversation.isCurrentSequence(sequence)).toBe(true);

      f.pending.resolve({ text: obsoleteText });
      const answer = await awaiting;

      if (!changed) {
        expect(answer.text).toBe(obsoleteText);
        expect(
          f.messages.filter(({ sender }) => sender === "assistant"),
        ).toHaveLength(1);
        expect(
          f.context.getContext().history.map(({ response }) => response),
        ).toEqual([obsoleteText]);
        expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith(
          obsoleteText,
          "pt",
        );
        return;
      }

      expect(answer.metadata?.state).toBe("superseded");
      expect(f.messages.filter(({ sender }) => sender === "assistant")).toEqual(
        [],
      );
      expect(f.context.getContext().history).toEqual([]);
      expect(f.voice.speak).not.toHaveBeenCalled();
      expect(f.conversation.recentTurns()).toHaveLength(0);

      f.handler.mockResolvedValueOnce({ text: "New local answer" });
      const current = await f.process("ajuda");
      expect(f.handler.mock.calls[1]?.[0].intent.entities.language).toBe("en");
      expect(current.text).toBe("New local answer");
      expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith(
        "New local answer",
        "en",
      );
    },
  );

  it.each(["local", "fallback", "stable"])(
    "binds a deferred fallback to the original language during %s",
    async (phase) => {
      const next = deferredTurn();
      const fallback = vi.fn<AssistantDialogIntentHandler>(() => next.promise);
      const f = pendingAssistantFixture(undefined, false, fallback);
      const records: { oldValue: string }[] = [];
      const disconnect = vi.fn();
      const observe = vi.fn();
      Object.defineProperty(f.document, "defaultView", {
        value: {
          MutationObserver: class {
            observe = observe;
            takeRecords() {
              return records.splice(0);
            }
            disconnect = disconnect;
          },
        },
      });
      const change = (lang: string) => {
        records.push({ oldValue: f.document.documentElement.lang });
        f.document.documentElement.lang = lang;
      };
      f.handler.mockImplementationOnce(() =>
        f.pending.promise.then(() => null),
      );
      const answer = f.process("xyz qwerty incompreensivel");
      await settleTurn();
      expect(f.handler).toHaveBeenCalledTimes(1);
      if (phase === "local") change("en");
      f.pending.resolve({ text: "" });
      await settleTurn();
      if (phase === "fallback") change("en");
      change("pt-BR");
      next.resolve({ text: "Resposta de teste" });
      const response = await answer;

      if (phase === "local") {
        expect(fallback).not.toHaveBeenCalled();
      } else {
        expect(fallback).toHaveBeenCalledTimes(1);
        expect(fallback.mock.calls[0]?.[0].intent.entities.language).toBe("pt");
      }
      if (phase === "stable") {
        expect(response.text).toBe("Resposta de teste");
        expect(f.context.getContext().history).toHaveLength(1);
        expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith(
          "Resposta de teste",
          "pt",
        );
      } else {
        expect(response.metadata?.state).toBe("superseded");
        expect(
          f.messages.filter(({ sender }) => sender === "assistant"),
        ).toEqual([]);
        expect(f.context.getContext().history).toEqual([]);
        expect(f.voice.speak).not.toHaveBeenCalled();
        expect(f.conversation.recentTurns()).toHaveLength(0);
      }
      expect(disconnect).toHaveBeenCalledTimes(observe.mock.calls.length);
    },
  );

  it("disconnects the pending language observer immediately on destroy", async () => {
    const f = pendingAssistantFixture();
    const observe = vi.fn();
    const disconnect = vi.fn();
    Object.defineProperty(f.document, "defaultView", {
      value: {
        MutationObserver: class {
          observe = observe;
          disconnect = disconnect;
          takeRecords() {
            return [];
          }
        },
      },
    });
    const answer = f.process("ajuda");
    await settleTurn();
    expect(f.handler).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();
    const messages = f.messages.length;
    const states = f.uiStates.length;

    f.destroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
    f.destroy();
    f.pending.resolve({ text: "Resposta tardia" });
    expect((await answer).metadata?.state).toBe("superseded");
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(f.messages).toHaveLength(messages);
    expect(f.uiStates).toHaveLength(states);
    expect(f.context.getContext().history).toEqual([]);
    expect(f.conversation.recentTurns()).toHaveLength(0);
    expect(f.voice.speak).not.toHaveBeenCalled();
  });

  it("releases a superseded language observer before observing the next turn", async () => {
    const f = pendingAssistantFixture();
    const events: string[] = [];
    let next = 0;
    Object.defineProperty(f.document, "defaultView", {
      value: {
        MutationObserver: class {
          id = ++next;
          observe() {
            events.push(`observe ${this.id}`);
          }
          disconnect() {
            events.push(`disconnect ${this.id}`);
          }
          takeRecords() {
            return [];
          }
        },
      },
    });
    const first = f.process("ajuda");
    await settleTurn();
    expect(events).toEqual(["observe 1"]);
    const second = deferredTurn();
    f.handler.mockImplementationOnce(() => second.promise);
    const current = f.process("ajuda");
    await settleTurn();
    expect(events).toEqual(["observe 1", "disconnect 1", "observe 2"]);
    second.resolve({ text: "Resposta atual" });
    expect((await current).text).toBe("Resposta atual");
    expect(events).toEqual([
      "observe 1",
      "disconnect 1",
      "observe 2",
      "disconnect 2",
    ]);
    const messages = f.messages.length;
    const states = f.uiStates.length;
    const turns = f.conversation.recentTurns();
    f.pending.resolve({ text: "Resposta tardia" });
    expect((await first).metadata?.state).toBe("superseded");
    expect(events).toHaveLength(4);
    expect(f.messages).toHaveLength(messages);
    expect(f.uiStates).toHaveLength(states);
    expect(f.conversation.recentTurns()).toEqual(turns);
    expect(
      f.context.getContext().history.map(({ response }) => response),
    ).toEqual(["Resposta atual"]);
    expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith(
      "Resposta atual",
      "pt",
    );
  });

  it("keeps the newer request context when an older request resolves afterward", async () => {
    const f = pendingAssistantFixture();
    const old = f.process("ajuda");
    f.showDetails();
    f.handler.mockResolvedValueOnce({ text: "The current answer" });
    await f.process("ajuda");
    const currentState = f.context.getContext();
    const currentTurn = f.conversation.snapshot().lastMeaningfulTurn;
    f.pending.resolve({ text: "Obsolete answer" });
    expect((await old).metadata?.state).toBe("superseded");
    expect(f.context.getContext()).toEqual(currentState);
    expect(f.conversation.snapshot().lastMeaningfulTurn).toBe(currentTurn);
    expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith(
      "The current answer",
      "pt",
    );
  });

  it("keeps intentional routing and response-owned actions after details", async () => {
    const f = pendingAssistantFixture();
    f.showDetails();
    expect((await f.process("beaches")).metadata?.state).toBe("routed");
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.handler).not.toHaveBeenCalled();
    f.handler.mockResolvedValueOnce({
      text: "Current action answer",
      metadata: { action: "show_beaches" },
    });
    expect((await f.process("ajuda")).text).toBe("Current action answer");
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.voice.speak).toHaveBeenLastCalledWith(
      "Current action answer",
      "pt",
    );
  });
});

describe("actual runtime failure projection and composer recovery", () => {
  it.each(["pt-BR", "en", "es", "he"])(
    "projects caught handler failure in %s",
    async (language) => {
      const f = failureFixture(language);
      const response = await f.processInput("ajuda");
      expect(response.text).toBe(assistantUiStateStatus("error", language));
      expect(response.metadata).toMatchObject({
        domain: "assistant_runtime",
        state: "error",
      });
      expect(f.events).toEqual(["loading", "error"]);
    },
  );
  it("clears immediately and restores the failed submitted text", async () => {
    const f = failureFixture();
    f.submitInput("button");
    expect(f.input.value).toBe("");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.input.value).toBe("ajuda");
  });
  it("presents one error for a rejected turn while preserving programmatic rejection", async () => {
    const f = failureFixture("en");
    f.failTurn();
    await expect(f.processInput("beaches")).rejects.toThrow("turn failed");
    expect(f.messages).toEqual([assistantUiStateStatus("error", "en")]);
    expect(f.events).toEqual(["loading", "error"]);
  });
  it("restores rejected DOM input and retries only on a second explicit send", async () => {
    const f = failureFixture();
    const turn = vi
      .fn()
      .mockRejectedValueOnce(new Error("turn failed"))
      .mockResolvedValue({ text: "recovered" });
    f.setTurn(turn);
    f.submitInput("button");
    await settleTurn();
    expect(f.input.value).toBe("ajuda");
    expect(turn).toHaveBeenCalledTimes(1);
    expect(f.messages).toHaveLength(1);
    f.submitInput("keyboard");
    await settleTurn();
    expect(f.input.value).toBe("");
    expect(turn).toHaveBeenCalledTimes(2);
    expect(f.events).toEqual(["loading", "error", "loading", "success"]);
  });
  it.each(["new draft", ""])(
    "does not replace an edited draft, including intentional clearing: %s",
    async (draft) => {
      const f = failureFixture();
      const pending = deferredTurn();
      f.setTurn(() => pending.promise);
      f.submitInput("button");
      f.input.value = "edited";
      f.onComposerInput();
      f.input.value = draft;
      f.onComposerInput();
      pending.resolve(failedResponse);
      await settleTurn();
      expect(f.input.value).toBe(draft);
    },
  );
  it.each(["resolved", "rejected"])(
    "ignores a late %s failure after a newer successful turn",
    async (kind) => {
      const f = failureFixture();
      const pending = deferredTurn();
      f.setTurn(() => pending.promise);
      f.submitInput("button");
      f.setTurn(async () => ({ text: "current success" }));
      f.input.value = "newer input";
      f.onComposerInput();
      f.submitInput("button");
      await settleTurn();
      if (kind === "resolved") pending.resolve(failedResponse);
      else pending.reject(new Error("late failure"));
      await settleTurn();
      expect(f.input.value).toBe("");
      expect(f.events).toEqual(["loading", "loading", "success"]);
      expect(f.messages).toEqual([]);
    },
  );
  it("does not begin a programmatic turn after destroy", async () => {
    const f = failureFixture();
    const turn = vi.fn().mockResolvedValue({ text: "unexpected" });
    f.setTurn(turn);
    f.destroy();
    expect((await f.processInput("praias")).metadata?.state).toBe("superseded");
    expect(turn).not.toHaveBeenCalled();
    expect(f.events).toEqual([]);
  });
  it.each(["resolved", "rejected"])(
    "does not present or restore a %s failure after destroy",
    async (kind) => {
      const f = failureFixture();
      const pending = deferredTurn();
      f.setTurn(() => pending.promise);
      f.submitInput("button");
      f.destroy();
      if (kind === "resolved") pending.resolve(failedResponse);
      else pending.reject(new Error("destroyed failure"));
      await settleTurn();
      expect(f.input.value).toBe("");
      expect(f.events).toEqual(["loading"]);
      expect(f.messages).toEqual([]);
    },
  );
  it("preserves IME composition on button and Enter until composition ends", async () => {
    const f = failureFixture();
    const turn = vi.fn().mockResolvedValue({ text: "ok" });
    f.setTurn(turn);
    f.onCompositionStart();
    f.submitInput("button");
    const key = new f.Key();
    f.onInputKeyDown(key);
    expect(key.prevented).toBe(false);
    expect(f.input.value).toBe("ajuda");
    expect(turn).not.toHaveBeenCalled();
    f.onCompositionEnd();
    f.onInputKeyDown(key);
    await settleTurn();
    expect(key.prevented).toBe(true);
    expect(turn).toHaveBeenCalledTimes(1);
  });
  it.each(["shiftKey", "isComposing"] as const)(
    "preserves %s keyboard input",
    (flag) => {
      const f = failureFixture();
      const key = new f.Key();
      key[flag] = true;
      f.onInputKeyDown(key);
      expect(key.prevented).toBe(false);
      expect(f.input.value).toBe("ajuda");
      expect(f.events).toEqual([]);
    },
  );
  it("does not recover an old draft over composition that started while waiting", async () => {
    const f = failureFixture();
    const pending = deferredTurn();
    f.setTurn(() => pending.promise);
    f.submitInput("button");
    f.onCompositionStart();
    pending.resolve(failedResponse);
    await settleTurn();
    expect(f.input.value).toBe("");
  });
  it.each(["voice", "option"])(
    "consumes rejected %s callbacks after one error presentation",
    async (source) => {
      const f = failureFixture();
      f.failTurn();
      if (source === "voice") f.onVoiceResult("beaches");
      else f.onOptionSelected(new f.OptionEvent());
      await settleTurn();
      expect(f.events).toEqual(["loading", "error"]);
      expect(f.messages).toHaveLength(1);
      expect(f.input.value).toBe("ajuda");
    },
  );
  it("preserves domain unavailable responses as non-technical results", async () => {
    const f = failureFixture();
    f.setTurn(async () => ({
      text: "unavailable",
      metadata: { domain: "photos", state: "unavailable" },
    }));
    f.submitInput("button");
    await settleTurn();
    expect(f.events).toEqual(["loading", "success"]);
    expect(f.input.value).toBe("");
  });
  it("preserves whitespace-only input without a request", () => {
    const f = failureFixture();
    f.input.value = "  ";
    f.submitInput("button");
    expect(f.input.value).toBe("  ");
    expect(f.events).toEqual([]);
  });
  it("uses the current presentation language when a pending turn fails", async () => {
    const f = failureFixture("pt-BR");
    const pending = deferredTurn();
    f.setTurn(() => pending.promise);
    f.submitInput("button");
    f.document.documentElement.lang = "he";
    pending.reject(new Error("deferred failure"));
    await settleTurn();
    expect(f.messages).toEqual([assistantUiStateStatus("error", "he")]);
  });
});

const source = readFileSync(
  new URL("./browser-assistant-runtime.ts", import.meta.url),
  "utf8",
);
const ast = ts.createSourceFile(
  "browser-assistant-runtime.ts",
  source,
  ts.ScriptTarget.Latest,
  true,
);
let syncExpression = "";
let categoryFunction = "";
function visit(node: ts.Node): void {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(ast) === "syncExploreContext"
  )
    syncExpression = node.initializer?.getText(ast) ?? "";
  if (
    ts.isFunctionDeclaration(node) &&
    node.name?.text === "toProfileInterestCategory"
  )
    categoryFunction = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
if (!syncExpression || !categoryFunction)
  throw new Error("Actual runtime context functions missing");
const body = ts.transpileModule(
  `${categoryFunction}\nlet profiledExploreCategory = null; let profiledExplorePlace = null; return (${syncExpression});`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;
const compose = compileFunction(body, [
  "readExploreState",
  "context",
  "profile",
]) as (...args: unknown[]) => (hint?: string) => void;

const morroSnapshot = {
  source: "static-fallback" as const,
  destination: { id: "morro-de-sao-paulo", modules: { assistant: true } },
};
const currentDestination = () => morroSnapshot;
function fixture() {
  const stored = new Map<string, string>();
  const context = createAssistantContextManager({
    currentDestination,
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => {
        stored.set(key, value);
      },
      removeItem: (key) => {
        stored.delete(key);
      },
    },
  });
  const profile = { recordInteraction: vi.fn() };
  let state: {
    stage: string;
    place: string | null;
    category: string | null;
    tour: AssistantActiveTourContext | null;
  } = { stage: "menu", place: null, category: null, tour: null };
  const sync = compose(() => state, context, profile);
  const step = (
    stage: string,
    place: string | null,
    category: string | null,
    tour: AssistantActiveTourContext | null = null,
  ) => {
    state = { stage, place, category, tour };
    sync();
    context.flush();
    return context.getContext();
  };
  return { context, profile, stored, step };
}

describe("actual browser runtime Explore context transitions", () => {
  it.each(["search", "menu", "places"])(
    "clears selected place and category on %s while preserving navigation",
    (stage) => {
      const f = fixture();
      const navigation = {
        active: true,
        destination: "Existing destination",
        phase: "active" as const,
      };
      f.context.updateContext({ navigationState: navigation });
      expect(f.step("detail", "Canonical A", "beaches").lastPlace).toBe(
        "Canonical A",
      );
      const result = f.step(stage, null, null);
      expect(result.lastPlace).toBeNull();
      expect(result.lastCategory).toBeNull();
      expect(result.awaiting).toBeNull();
      expect(result.navigationState).toEqual(navigation);
      const persisted = JSON.parse(
        f.stored.get("assistantContext:morro-de-sao-paulo") ?? "null",
      ) as { lastPlace: string | null };
      expect(persisted.lastPlace).toBeNull();
    },
  );
  it("keeps current search category while clearing the previous detail", () => {
    const f = fixture();
    f.step("detail", "Canonical A", "restaurants");
    expect(f.step("search", null, "beaches")).toMatchObject({
      lastPlace: null,
      lastCategory: "beaches",
      awaiting: null,
    });
  });
  it("preserves valid active detail and deduplicates repeated selection recording", () => {
    const f = fixture();
    f.step("detail", "Canonical B", "beaches");
    const count = f.profile.recordInteraction.mock.calls.length;
    expect(f.step("detail", "Canonical B", "beaches").lastPlace).toBe(
      "Canonical B",
    );
    expect(f.profile.recordInteraction).toHaveBeenCalledTimes(count);
    f.step("search", null, null);
    f.step("detail", "Canonical B", "beaches");
    expect(f.profile.recordInteraction.mock.calls.length).toBeGreaterThan(
      count,
    );
  });
  it("retains category selection waiting contracts", () => {
    const f = fixture();
    f.step("detail", "A", "beaches");
    expect(f.step("filters", null, "hotels")).toMatchObject({
      lastPlace: null,
      lastCategory: "hotels",
      awaiting: { type: "selecionar_subcategoria", category: "hotels" },
    });
    expect(f.step("places", null, "hotels")).toMatchObject({
      lastPlace: null,
      lastCategory: "hotels",
      awaiting: { type: "selecionar_local", category: "hotels" },
    });
  });
  it("preserves an active tour snapshot without changing navigation", () => {
    const f = fixture();
    const tour = {
      tourId: "tour-existing",
      stage: "stop" as const,
      currentStopIndex: 1,
      totalStops: 3,
    };
    const navigation = f.context.getContext().navigationState;
    expect(f.step("tour", null, "tours", tour)).toMatchObject({
      activeTour: tour,
      navigationState: navigation,
      lastIntent: "tour",
    });
  });
});

describe("place routing notice", () => {
  it.each([
    ["pt-BR", {}, "Rotas indisponíveis neste destino."],
    [
      "en",
      { directionsOwner: "itacare" },
      "Directions are unavailable at this destination.",
    ],
    [
      "es",
      {
        directionsOwner: "morro-de-sao-paulo",
        destinationState: "unavailable",
      },
      "No hay rutas disponibles en este destino.",
    ],
    [
      "he",
      {
        directionsOwner: "morro-de-sao-paulo",
        destinationSource: "static-fallback",
      },
      "אין מסלולים זמינים ביעד זה.",
    ],
    ["pt-BR", { directionsOwner: "morro-de-sao-paulo" }, null],
  ] as const)(
    "keeps the detail, turn and voice aligned for %s %j",
    (lang, flags, notice) => {
      const copy = { textContent: "", dataset: {} as Record<string, string> };
      class Message {
        dataset: Record<string, string> = { messageType: "place-detail" };
        querySelector() {
          return copy;
        }
      }
      const message = new Message();
      const document = {
        documentElement: {
          lang,
          dataset: {
            destinationId: "morro-de-sao-paulo",
            destinationSource: "destination-owner",
            ...flags,
          },
        },
        getElementById: () => message,
      };
      const conversation = getAssistantConversationOrchestrator(
        document as unknown as Document,
      );
      conversation.transition({
        cause: "results_found",
        messageKey: "results_found",
        renderedText: "Resultados",
        resultCount: 5,
        source: "explore",
      });
      const deps = {
        options: { document },
        HTMLElement: Message,
        conversation,
        readExploreState: () => ({
          stage: "detail",
          category: "nightlife",
          place: "Local QA",
          locationCount: 5,
        }),
        resolveExploreLocationCount,
        resolveExploreContextualState,
        normalizeAssistantContextualLanguage,
        resolveAssistantContextualCategoryLabel,
        resolveAssistantContextualCopy,
        evaluateConversationPolicy,
        composeConversationResponse,
        composeConversationVoice,
      };
      const code = ts.transpileModule(
        `(${runtimeClosure("syncExploreContextualMessage")})();`,
        {
          compilerOptions: { target: ts.ScriptTarget.ES2022 },
        },
      ).outputText;
      const run = compileFunction(code, Object.keys(deps)) as (
        ...values: unknown[]
      ) => void;
      run(...Object.values(deps));
      const turn = conversation.recentTurns().at(-1);
      expect(turn?.cause).toBe("place_selected");
      expect(turn?.renderedText).toBe(copy.textContent);
      expect(turn?.voiceText).toBe(message.dataset.contextualVoiceCopy);
      expect(message.dataset.contextualCta).toBeTruthy();
      expect(copy.dataset.walkingUnavailableTurn).toBe(
        notice ? turn?.id : undefined,
      );
      if (notice) {
        expect(copy.textContent).toBe(`Local QA. ${notice}`);
        expect(turn?.voiceText).toBe(copy.textContent);
      } else {
        expect(copy.textContent).toContain("Posso te levar até lá");
        expect(turn?.voiceText).toContain("preparar uma rota");
      }
    },
  );
});

describe("actual runtime contextual copy uses canonical location counts", () => {
  it.each([
    { markerCount: 2, locationCount: 9, expected: 9 },
    { markerCount: 8, locationCount: 0, expected: 0 },
    { markerCount: 3, expected: 3 },
    ...[null, undefined, Number.NaN, -1, 1.5].map((locationCount) => ({
      markerCount: 5,
      locationCount,
      expected: null,
    })),
  ])(
    "separates semantic count from symbols for $expected locations",
    (snapshot) => {
      let expression = "";
      function find(node: ts.Node): void {
        if (
          ts.isVariableDeclaration(node) &&
          node.name.getText(ast) === "syncExploreContextualMessage"
        )
          expression = node.initializer?.getText(ast) ?? "";
        ts.forEachChild(node, find);
      }
      find(ast);
      if (!expression)
        throw new Error("Actual runtime contextual closure missing");
      const seen: Array<number | null> = [];
      class Message {
        dataset: Record<string, string> = { messageType: "category-flow" };
        textContent = "";
      }
      const message = new Message();
      const parameters = {
        readExploreState: () => ({
          ...snapshot,
          stage: "places",
          category: "beaches",
          place: null,
        }),
        resolveExploreContextualState: () => "results_found",
        resolveExploreLocationCount,
        options: {
          document: {
            getElementById: () => message,
            documentElement: { lang: "pt-BR" },
          },
        },
        HTMLElement: Message,
        normalizeAssistantContextualLanguage: () => "pt-BR",
        resolveAssistantContextualCategoryLabel: () => "Praias",
        resolveAssistantContextualCopy: (
          _: string,
          values: { count: number | null },
        ) => {
          seen.push(values.count);
          return {
            message:
              values.count === null
                ? "Unable to confirm results"
                : `${values.count} locais`,
          };
        },
        conversation: {
          snapshot: () => ({}),
          transition: (values: { resultCount: number | null }) => {
            seen.push(values.resultCount);
            return { id: "actual-turn", priority: "normal" };
          },
        },
        evaluateConversationPolicy: () => ({
          present: true,
          priority: "normal",
        }),
        composeConversationResponse: (values: { count: number | null }) => {
          seen.push(values.count);
          return {
            message:
              values.count === null
                ? "Unable to confirm results"
                : `${values.count} locais`,
            voiceCopy: "locations",
          };
        },
        composeConversationVoice: (values: { count: number | null }) => {
          seen.push(values.count);
          return "locations";
        },
      };
      const compiled = ts.transpileModule(`return (${expression});`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const createSync = compileFunction(compiled, Object.keys(parameters)) as (
        ...values: unknown[]
      ) => () => void;
      const run = createSync(...Object.values(parameters));
      run();
      expect(seen).toEqual(Array(4).fill(snapshot.expected));
      expect(message.textContent).toBe(
        snapshot.expected === null
          ? "Unable to confirm results"
          : `${snapshot.expected} locais`,
      );
    },
  );
});

describe("manual conformance recovery isolation", () => {
  const source = readFileSync(
    new URL(
      "../../tooling/home-discover-manual-conformance.mjs",
      import.meta.url,
    ),
    "utf8",
  );
  const sourceAst = ts.createSourceFile(
    "home-discover-manual-conformance.mjs",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const orchestration = sourceAst.statements.find(ts.isTryStatement);
  if (!orchestration)
    throw new Error("Actual conformance orchestration missing");

  function fixture(recoveryOnly: boolean, rejectRecovery = false) {
    const page = {
      on: vi.fn(),
      route: vi.fn(async () => undefined),
      goto: vi.fn(async () => undefined),
      screenshot: vi.fn(async () => undefined),
    };
    const context = {
      addInitScript: vi.fn(async () => undefined),
      newPage: vi.fn(async () => page),
      close: vi.fn(async () => undefined),
    };
    const browser = {
      newContext: vi.fn(async () => context),
      close: vi.fn(async () => undefined),
    };
    const evidence = { viewports: [] as unknown[], variants: {} };
    const written = new Map<string, string>();
    const verifyAssistantFailureRecovery = vi.fn(async () => {
      if (rejectRecovery) throw new Error("controlled recovery failure");
      return {
        kind: "ASSISTANT_RECOVERY_FIXTURE",
        providerAcceptance: "NOT_RUN",
        results: [{ result: "PASS" }],
      };
    });
    const flows = {
      waitForReady: vi.fn(async () => undefined),
      assertPureDiscover: vi.fn(async () => ({ ready: true })),
      verifyManualNavigation: vi.fn(async () => ({ result: "PASS" })),
      verifyLocales: vi.fn(async () => undefined),
      verifyProfileAndPrivacy: vi.fn(async () => undefined),
      verifyAssistantEntry: vi.fn(async () => undefined),
      verifyBoundedAssistantMessage: vi.fn(async () => undefined),
      verifyVariants: vi.fn(async () => undefined),
      verifyAppliedMapFilters: vi.fn(async () => undefined),
    };
    const parameters = {
      browser,
      evidence,
      recoveryOnly,
      verifyAssistantFailureRecovery,
      writeFileSync: (path: string, content: string) =>
        written.set(path, content),
      OUTPUT_DIR: "/isolated-evidence",
      BASE_URL: "https://morro-digital-v2-staging.onrender.com/",
      viewports: [{ name: "390x844", width: 390, height: 844 }],
      weather: { temperatureCelsius: 28 },
      console: { log: vi.fn() },
      assert: (condition: boolean, message: string) => {
        if (!condition) throw new Error(message);
      },
      ...flows,
    };
    const execute = compileFunction(
      `return (async () => { ${orchestration!.getText(sourceAst)} })();`,
      Object.keys(parameters),
    ) as (...values: unknown[]) => Promise<void>;
    return {
      run: () => execute(...Object.values(parameters)),
      browser,
      context,
      page,
      evidence,
      written,
      verifyAssistantFailureRecovery,
      flows,
    };
  }

  it("keeps remote default viewport and language flows outside the recovery fixture", async () => {
    const f = fixture(false);
    await f.run();
    expect(f.verifyAssistantFailureRecovery).not.toHaveBeenCalled();
    expect(f.browser.newContext).toHaveBeenCalledTimes(1);
    expect(f.page.goto).toHaveBeenCalledWith(
      "https://morro-digital-v2-staging.onrender.com/",
      { waitUntil: "domcontentloaded", timeout: 30000 },
    );
    for (const flow of Object.values(f.flows))
      expect(flow).toHaveBeenCalledTimes(1);
    expect(f.evidence.viewports).toHaveLength(1);
    expect(
      f.written.has("/isolated-evidence/assistant-recovery-fixture.json"),
    ).toBe(false);
    expect(
      f.written.has("/isolated-evidence/ASSISTANT_RECOVERY_FIXTURE.txt"),
    ).toBe(false);
    expect(
      f.written.get("/isolated-evidence/HOME_MANUAL_CONFORMANCE.txt"),
    ).toBe("HOME_MANUAL_CONFORMANCE = PASS\n");
    expect(f.context.close).toHaveBeenCalledTimes(1);
    expect(f.browser.close).toHaveBeenCalledTimes(1);
  });

  it("runs exactly one isolated recovery fixture without real-map or provider acceptance", async () => {
    const f = fixture(true);
    await f.run();
    expect(f.verifyAssistantFailureRecovery).toHaveBeenCalledTimes(1);
    expect(f.verifyAssistantFailureRecovery).toHaveBeenCalledWith(f.browser);
    expect(f.browser.newContext).not.toHaveBeenCalled();
    for (const flow of Object.values(f.flows))
      expect(flow).not.toHaveBeenCalled();
    expect(f.evidence.viewports).toHaveLength(0);
    expect(
      JSON.parse(
        f.written.get("/isolated-evidence/assistant-recovery-fixture.json")!,
      ),
    ).toMatchObject({ providerAcceptance: "NOT_RUN" });
    expect(
      f.written.has("/isolated-evidence/HOME_MANUAL_CONFORMANCE.txt"),
    ).toBe(false);
    expect(
      f.written.get("/isolated-evidence/ASSISTANT_RECOVERY_FIXTURE.txt"),
    ).toBe("ASSISTANT_RECOVERY_FIXTURE = PASS\n");
    expect(f.browser.close).toHaveBeenCalledTimes(1);
  });

  it("retains failure evidence and closes the browser when recovery rejects", async () => {
    const f = fixture(true, true);
    await expect(f.run()).rejects.toThrow("controlled recovery failure");
    expect(f.verifyAssistantFailureRecovery).toHaveBeenCalledTimes(1);
    expect(f.written.get("/isolated-evidence/failure.txt")).toContain(
      "controlled recovery failure",
    );
    expect(
      f.written.get("/isolated-evidence/ASSISTANT_RECOVERY_FIXTURE.txt"),
    ).toBe("ASSISTANT_RECOVERY_FIXTURE = FAIL\n");
    expect(
      f.written.has("/isolated-evidence/assistant-recovery-fixture.json"),
    ).toBe(false);
    expect(f.browser.close).toHaveBeenCalledTimes(1);
  });
});

describe("actual assistant turn waits for feature styles", () => {
  it("does not publish unstyled loading or error messages when stylesheet loading fails", async () => {
    const f = failureFixture("pt-BR", () =>
      Promise.reject(new Error("FEATURE_STYLES_UNAVAILABLE")),
    );
    const turn = vi.fn(async () => ({ text: "ready" }));
    f.setTurn(turn);
    await expect(f.processInput("beaches")).rejects.toThrow(
      "FEATURE_STYLES_UNAVAILABLE",
    );
    expect(turn).not.toHaveBeenCalled();
    expect(f.events).toEqual([]);
    expect(f.messages).toEqual([]);
  });
  it("does not execute an old turn after the controller is destroyed while styles load", async () => {
    let release!: () => void;
    const styles = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = failureFixture("pt-BR", () => styles);
    const turn = vi.fn(async () => ({ text: "ready" }));
    f.setTurn(turn);
    const pending = f.processInput("beaches");
    expect(turn).not.toHaveBeenCalled();
    f.destroy();
    release();
    expect((await pending).metadata?.state).toBe("superseded");
    expect(turn).not.toHaveBeenCalled();
    expect(f.events).toEqual([]);
  });
  it("keeps the latest turn and invokes it exactly once after shared styles finish", async () => {
    let release!: () => void;
    const styles = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = failureFixture("pt-BR", () => styles);
    const turn = vi.fn(async () => ({ text: "ready" }));
    f.setTurn(turn);
    const old = f.processInput("old");
    const current = f.processInput("current");
    release();
    expect((await old).metadata?.state).toBe("superseded");
    expect((await current).text).toBe("ready");
    expect(turn).toHaveBeenCalledOnce();
  });
});

describe("canonical saved place action", () => {
  const morroKey =
    ASSISTANT_PROFILE_STORAGE_KEY + ":" + morroSnapshot.destination.id;
  function fixture() {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const profile = createAssistantUserProfileManager({
      currentDestination,
      storage,
    });
    const javascript = ts.transpileModule(
      runtimeFunction("saveCanonicalPlaceAction"),
      { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
    ).outputText;
    const createSave = compileFunction(
      javascript + "; return saveCanonicalPlaceAction;",
      ["ASSISTANT_PROFILE_STORAGE_KEY", "sameAssistantProfilePlace"],
    ) as (
      key: string,
      samePlace: typeof sameAssistantProfilePlace,
    ) => (
      input: string,
      state: unknown,
      profile: unknown,
      storage: unknown,
      language: string,
    ) => AssistantDialogResponse | null;
    const save = createSave(
      ASSISTANT_PROFILE_STORAGE_KEY,
      sameAssistantProfilePlace,
    );
    const state = {
      stage: "detail",
      source: "canonical",
      placeId: "place-a",
      destinationId: "morro-de-sao-paulo",
      place: "Toca do Morcego",
      category: "nightlife",
    };
    return { save, state, storage, profile, values };
  }
  it.each(["pt", "en", "es", "he"])(
    "persists through the shared profile and confirms in %s",
    (language) => {
      const f = fixture();
      const response = f.save(
        "place-action:save:place-a:add",
        f.state,
        f.profile,
        f.storage,
        language,
      );
      expect(response?.metadata?.state).toBe("saved");
      expect(response?.text).not.toContain("place-action:");
      expect(
        createAssistantUserProfileManager({
          currentDestination,
          storage: f.storage,
        }).getFavoritePlaces(),
      ).toContainEqual(
        expect.objectContaining({
          name: "Toca do Morcego",
          category: "nightlife",
        }),
      );
      f.profile.recordInteraction("next prompt");
      expect(
        JSON.parse(f.storage.getItem(morroKey)!).profile.favoritePlaces,
      ).toHaveLength(1);
      f.save(
        "place-action:save:place-a:add",
        f.state,
        f.profile,
        f.storage,
        language,
      );
      expect(f.profile.getFavoritePlaces()).toHaveLength(1);
    },
  );
  it("consumes the actual runtime option before residual or search dispatch", async () => {
    const f = fixture();
    const search = vi.fn();
    const append = vi.fn();
    const refresh = vi.fn();
    const parameters = {
      managerOptions: { currentDestination },
      conversation: { issueSequence: vi.fn() },
      options: {
        document: {},
        explore: { getState: () => f.state, refreshSavedPlaceActions: refresh },
      },
      profile: f.profile,
      storage: f.storage,
      syncExploreContext: () => {},
      presentationLanguage: () => "pt",
      commerceCheckoutUrl: () => null,
      saveCanonicalPlaceAction: f.save,
      clearAssistantDomOptions: () => {},
      removePhotoPresentation: () => {},
      appendStandardMessage: append,
      snapshotPresentation: (text: string) => ({ text, options: [] }),
      resolveAssistantV1ResidualCommand: search,
    };
    const source = `${runtimeLifetime()} let assistantUiGeneration=0,currentPresentation=null; const voice=undefined;const processInput=${runtimeClosure("executeInputTurn")};return processInput;`;
    const javascript = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const createProcess = compileFunction(
      javascript,
      Object.keys(parameters),
    ) as (
      ...args: unknown[]
    ) => (input: string) => Promise<AssistantDialogResponse>;
    const processInput = createProcess(...Object.values(parameters));
    const response = await processInput("place-action:save:place-a:add");
    expect(response.metadata?.state).toBe("saved");
    expect(refresh).toHaveBeenCalledOnce();
    expect(search).not.toHaveBeenCalled();
    expect(append).toHaveBeenCalledWith(
      "assistant",
      "Local salvo neste dispositivo.",
    );
  });
  it("does not delete canonical or legacy homonyms when toggling an ID", () => {
    const f = fixture();
    f.profile.addFavoritePlace({ name: f.state.place });
    f.profile.addFavoritePlace({
      name: f.state.place,
      placeId: "place-b",
      destinationId: f.state.destinationId,
    });
    const active = {
      source: "destination-owner" as const,
      destination: { id: "itacare", modules: { assistant: true } },
    };
    const foreign = createAssistantUserProfileManager({
      storage: f.storage,
      currentDestination: () => active,
    });
    const itacare = { ...f.state, destinationId: "itacare" };
    expect(
      f.save("place-action:save:place-a:add", itacare, foreign, f.storage, "pt")
        ?.metadata?.state,
    ).toBe("saved");
    const before = readSavedPlaces(f.storage, "itacare");
    expect(before.places).toHaveLength(1);
    expect(
      f.save(
        "place-action:save:place-a:add",
        itacare,
        f.profile,
        f.storage,
        "pt",
      )?.metadata?.state,
    ).toBe("unavailable");
    expect(
      f.save(
        "place-action:save:place-a:add",
        f.state,
        f.profile,
        f.storage,
        "pt",
      )?.metadata?.state,
    ).toBe("saved");
    expect(f.profile.getFavoritePlaces()).toHaveLength(3);
    expect(
      f.save(
        "place-action:save:place-a:remove",
        f.state,
        f.profile,
        f.storage,
        "pt",
      )?.metadata?.state,
    ).toBe("removed");
    expect(f.profile.getFavoritePlaces()).toHaveLength(2);
    expect(readSavedPlaces(f.storage, "itacare")).toEqual(before);
    expect(
      readSavedPlaces(f.storage, morroSnapshot.destination.id).places,
    ).toEqual(f.profile.getFavoritePlaces());
    expect(
      createAssistantUserProfileManager({
        currentDestination,
        storage: f.storage,
      }).getFavoritePlaces(),
    ).toEqual(f.profile.getFavoritePlaces());
  });
  it("cannot overwrite mixed legacy favorites via a direct save", () => {
    const f = fixture();
    const seed = JSON.stringify({
      favoritePlaces: [
        { name: "local" },
        { ...f.state, name: "foreign", destinationId: "itacare" },
      ],
    });
    f.storage.setItem(ASSISTANT_PROFILE_STORAGE_KEY, seed);
    const mixed = JSON.stringify({
      destinationId: morroSnapshot.destination.id,
      profile: JSON.parse(seed) as unknown,
    });
    f.storage.setItem(morroKey, mixed);
    const profile = createAssistantUserProfileManager({
      currentDestination,
      storage: f.storage,
    });
    expect(
      f.save("place-action:save:place-a:add", f.state, profile, f.storage, "pt")
        ?.metadata?.state,
    ).toBe("unavailable");
    expect(f.storage.getItem(ASSISTANT_PROFILE_STORAGE_KEY)).toBe(seed);
    expect(f.storage.getItem(morroKey)).toBe(mixed);
  });
  it("removes the selected place and preserves other favorites", () => {
    const f = fixture();
    f.profile.addFavoritePlace({ name: "Farol" });
    f.save(
      "place-action:save:place-a:add",
      f.state,
      f.profile,
      f.storage,
      "pt",
    );
    expect(
      f.save(
        "place-action:save:place-a:remove",
        f.state,
        f.profile,
        f.storage,
        "pt",
      )?.metadata?.state,
    ).toBe("removed");
    expect(f.profile.getFavoritePlaces().map((p) => p.name)).toEqual(["Farol"]);
  });
  it.each([
    { placeId: "place-b" },
    { stage: "menu" },
    { source: "legacy" },
    { placeId: null },
    { destinationId: null },
  ])("refuses stale or noncanonical context %j", (change) => {
    const f = fixture();
    const before = f.storage.getItem(morroKey);
    expect(
      f.save(
        "place-action:save:place-a:add",
        { ...f.state, ...change },
        f.profile,
        f.storage,
        "pt",
      )?.metadata?.state,
    ).toBe("stale");
    expect(f.storage.getItem(morroKey)).toBe(before);
    expect(f.profile.getFavoritePlaces()).toEqual([]);
  });
  it.each([
    "place-action:save:place-a:add:extra",
    "place-action:save:place-a:",
    "place-action:save:place-b:add",
  ])("does not turn invalid save tokens into search: %s", (value) => {
    const f = fixture();
    expect(
      f.save(value, f.state, f.profile, f.storage, "pt")?.metadata?.state,
    ).toBe("stale");
  });
  it("reports persistence failure without changing the in-memory favorites", () => {
    const f = fixture();
    const storage = {
      getItem: f.storage.getItem,
      setItem: () => {
        throw Error("quota");
      },
    };
    expect(
      f.save("place-action:save:place-a:add", f.state, f.profile, storage, "pt")
        ?.metadata?.state,
    ).toBe("unavailable");
    expect(f.profile.getFavoritePlaces()).toEqual([]);
  });
  it("requires persistent storage and rejects a silent failed write", () => {
    const f = fixture();
    for (const storage of [
      undefined,
      { getItem: f.storage.getItem, setItem: () => {} },
    ]) {
      expect(
        f.save(
          "place-action:save:place-a:add",
          f.state,
          f.profile,
          storage,
          "pt",
        )?.metadata?.state,
      ).toBe("unavailable");
    }
    expect(f.profile.getFavoritePlaces()).toEqual([]);
  });
  it("leaves ordinary prompts to their normal handler", () => {
    const f = fixture();
    expect(
      f.save("Toca do Morcego", f.state, f.profile, f.storage, "pt"),
    ).toBeNull();
  });
});

describe("canonical search response ownership", () => {
  it("uses a single ordered identity list for text, options and map command", async () => {
    const handler = createAssistantSearchHandler({
      fetch: async () =>
        new Response(JSON.stringify({ items: [] }), { status: 200 }),
    });
    const response = await handler({
      input: "Toca do Morcego",
      intent: {
        intent: "place_search",
        normalized: "toca do morcego",
        modifiers: [],
        confidence: 1,
        entities: { searchQuery: "Toca do Morcego", language: "pt" },
        requiresLLM: false,
        contextual: false,
      },
      context: createDefaultAssistantContext(),
    });
    expect(response?.metadata?.count).toBe(1);
    expect(response?.options).toHaveLength(1);
    expect(response?.metadata?.exploreCommands).toEqual([
      expect.objectContaining({
        results: [expect.objectContaining({ name: "Toca do Morcego" })],
      }) as unknown,
    ]);
    expect(response?.text).not.toMatch(/2\. .*Toca do Morcego/);
  });
});

describe("contextual typed photo ownership", () => {
  it.each([
    ["fotos", "local", null, false, false],
    ["quero fotos", "canonical", "place-a", true, true],
    ["fotos da Segunda Praia", "local", null, false, false, false, true],
    ["pictures of Segunda Praia", "local", null, false, false, false, true],
    ["I want to see photos", "canonical", "place-a", true, true],
    ["quero fotos de Primeira Praia", "canonical", "place-a", true, true],
    ["can I see photos of Primeira Praia?", "canonical", "place-a", true, true],
    ["quero fotos de Segunda Praia", "local", null, false, false, false, true],
    [
      "can I see photos of Segunda Praia?",
      "local",
      null,
      false,
      false,
      false,
      true,
    ],
    ["quiero fotos", "canonical", "place-a", true, true],
    [
      "quero fotos de Primeira Praia Nova",
      "local",
      null,
      false,
      false,
      false,
      false,
      "primeira praia nova",
    ],
    ["fotos de Primeira Praia", "local", null, false, false],
    ["photos of Primeira Praia", "local", null, false, false],
    ["imagens de Primeira Praia", "canonical", "place-a", false, true],
    ["ver fotos de Primeira Praia", "canonical", "place-a", true, true],
    ["fotos de Segunda Praia", "local", null, false, false, false, true],
    ["mostre fotos de Segunda Praia", "local", null, false, false, false, true],
    [
      "mostre fotos de Segunda Praia",
      "canonical",
      "place-a",
      true,
      false,
      false,
      true,
    ],
    ["mostre fotos de Primeira Praia", "canonical", "place-a", true, true],
    [
      "mostre fotos de Segunda Praia Nova",
      "canonical",
      "place-a",
      true,
      false,
      false,
      false,
      "segunda praia nova",
    ],
    [
      "fotos de Café das Artes",
      "canonical",
      "place-a",
      true,
      false,
      false,
      false,
      "cafe das artes",
    ],
    [
      "fotos de Primeira Praia Nova",
      "canonical",
      "place-a",
      true,
      false,
      false,
      false,
      "primeira praia nova",
    ],
    ["fotos de Primeira Praia?", "canonical", "place-a", true, true],
    ["fotos da Primeira Praia", "canonical", "place-a", true, true],
    [
      "fotos Toca do Morcego Nova",
      "canonical",
      "place-a",
      true,
      false,
      false,
      false,
      "toca do morcego nova",
      "Toca do Morcego",
    ],
    [
      "fotos de Toca publicada",
      "canonical",
      "place-a",
      true,
      true,
      false,
      false,
      undefined,
      "Toca do Morcego",
      "Toca publicada",
    ],
    [
      "fotos de Toca do Morcego",
      "canonical",
      "place-a",
      true,
      true,
      false,
      false,
      undefined,
      "Toca do Morcego",
      "Toca publicada",
    ],
    [
      "fotos de O Casarão restaurante",
      "canonical",
      "place-a",
      true,
      true,
      false,
      false,
      undefined,
      "O Casarão restaurante",
    ],
    ["fotos Primeira Praia", "canonical", "place-a", true, true],
    [
      "fotos Primeira Praia Nova",
      "canonical",
      "place-a",
      true,
      false,
      false,
      false,
      "primeira praia nova",
    ],
    [
      "fotos de Primeira Praia Nova",
      "local",
      null,
      false,
      false,
      false,
      false,
      "primeira praia nova",
    ],
    [
      "photos of the O Casarão restaurante",
      "canonical",
      "place-a",
      true,
      true,
      false,
      false,
      undefined,
      "O Casarão restaurante",
    ],
    [
      "fotos de Segunda Praia Nova",
      "canonical",
      "place-a",
      true,
      false,
      false,
      false,
      "segunda praia nova",
    ],
    ["photos of the Primeira Praia", "canonical", "place-a", true, true],
    ["show photos", "local", null, false, false],
    ["📸", "local", null, false, false],
    ["imagem", "local", null, false, false],
    ["picture", "local", null, false, false],
    ["תמונה", "local", null, false, false],
    ["imagen", "canonical", "place-a", false, true],
    ["תמונה", "canonical", "place-a", true, true],
    ["fotos", "canonical", "place-a", false, true],
    ["photos", "canonical", "place-a", true, true],
    ["show photos", "canonical", "place-a", true, true],
    ["📸", "canonical", "place-a", true, true],
    ["place-action:photos:place-b", "canonical", "place-a", true, false],
    ["show photos", "canonical", "place-a", true, true, true],
  ] as const)(
    "consumes %s for %s identity %s",
    async (
      input,
      source,
      placeId,
      allowed,
      called,
      superseded?,
      different?,
      unresolvedTarget?,
      discoveryName?,
      publishedName?,
    ) => {
      const document = new EventTarget();
      const conversation = getAssistantConversationOrchestrator(
        document as Document,
      );
      const execute = vi.fn(
        async ({
          value,
          inputPhotoAction,
        }: {
          value: string;
          inputPhotoAction: object;
        }) => {
          if (allowed) {
            const turn = conversation.transition({
              cause: "place_details",
              messageKey: "place_details",
              source: "explore-place-details",
              userAction: value,
              renderedText: "Published gallery",
              priority: "explicit",
            });
            document.dispatchEvent(
              new CustomEvent("morro:assistant-place-details-presented", {
                detail: { turnId: turn.id, inputPhotoAction },
              }),
            );
            if (superseded)
              document.dispatchEvent(
                new CustomEvent("morro:assistant-place-details-presented", {
                  detail: { turnId: turn.id },
                }),
              );
          }
          return allowed;
        },
      );
      const append = vi.fn(),
        fallback = vi.fn(() => {
          throw Error("photo request reached normal routing");
        }),
        addToHistory = vi.fn(),
        speak = vi.fn(),
        removePhotoPresentation = vi.fn();
      const deps = {
        managerOptions: { currentDestination },
        options: {
          document: Object.assign(document, {
            getElementById: () => ({
              textContent: "Published gallery Foto não disponível",
            }),
          }),
          explore: {
            getState: () => ({
              stage: "detail",
              place: discoveryName ?? "Primeira Praia",
              publishedPlaceName: publishedName,
              source,
              placeId,
            }),
            execute,
          },
        },
        conversation,
        eventDetail: (event: CustomEvent<unknown>) => event.detail,
        dispatchAssistantUiState: vi.fn(),
        syncExploreContext: () => {},
        presentationLanguage: () => "pt",
        voiceLanguage: () => "pt",
        commerceCheckoutUrl: () => null,
        removePhotoPresentation,
        appendStandardMessage: append,
        snapshotPresentation: (text: string) => ({ text, options: [] }),
        context: { addToHistory },
        analyzeAssistantIntent,
        normalizeAssistantText,
        photosCopy,
        resolveAssistantMenuCommand: vi.fn(() => null),
        resolveAssistantV1ResidualCommand: fallback,
        voice: { speak },
      };
      const javascript = ts.transpileModule(
        `${runtimeLifetime()} let assistantUiGeneration=0,currentPresentation=null,inputPhotoAction;const dropStaleResponse=()=>({text:"",metadata:{state:"superseded"}});const onPlaceDetailsPresented=${runtimeClosure("onPlaceDetailsPresented")};options.document.addEventListener("morro:assistant-place-details-presented",onPlaceDetailsPresented);return ${runtimeClosure("executeInputTurn")};`,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
      ).outputText;
      const createProcess = compileFunction(javascript, Object.keys(deps)) as (
        ...args: unknown[]
      ) => (input: string) => Promise<AssistantDialogResponse>;
      const process = createProcess(...Object.values(deps));
      if (different) {
        await expect(process(input)).rejects.toThrow(
          "photo request reached normal routing",
        );
        expect(execute).not.toHaveBeenCalled();
        expect(deps.resolveAssistantMenuCommand).toHaveBeenCalledOnce();
        expect(fallback).toHaveBeenCalledOnce();
        return;
      }
      const response = await process(input);
      const opened = allowed && called;
      const expected = opened
        ? "Published gallery"
        : `Não encontrei fotos disponíveis de ${unresolvedTarget ?? publishedName ?? discoveryName ?? "Primeira Praia"}.`;
      if (superseded) {
        expect(response.metadata?.state).toBe("superseded");
        expect(addToHistory).not.toHaveBeenCalled();
        expect(speak).not.toHaveBeenCalled();
        expect(removePhotoPresentation).not.toHaveBeenCalled();
        return;
      }
      expect(response.metadata?.state).toBe(
        opened ? "contextual" : "unavailable",
      );
      expect(execute.mock.calls).toEqual(
        called
          ? [
              [
                {
                  type: "apply_option",
                  value: "place-action:photos:place-a",
                  inputPhotoAction: expect.any(Object) as unknown,
                },
              ],
            ]
          : [],
      );
      expect(append.mock.calls).toEqual(
        opened ? [] : [["assistant", expected, input]],
      );
      expect(addToHistory).toHaveBeenCalledWith({ input, response: expected });
      expect(speak).toHaveBeenCalledWith(expected, "pt");
      expect(removePhotoPresentation).toHaveBeenCalledOnce();
      expect(fallback).not.toHaveBeenCalled();
    },
  );
});

describe("canonical homonym selection", () => {
  function withRows<T>(run: (document: Document) => T, name = "Mesmo nome"): T {
    const rows = [
      {
        value: name,
        locationName: name,
        locationCategory: "restaurants",
        canonicalPlaceId: "place-a",
      },
      {
        value: name,
        locationName: name,
        locationCategory: "restaurants",
        canonicalPlaceId: "place-b",
      },
      {
        value: "Local distinto",
        locationName: "Local distinto",
        locationCategory: "restaurants",
        canonicalPlaceId: "place-c",
      },
      {
        value: "Praia local",
        locationName: "Praia local",
        locationCategory: "beaches",
      },
    ];
    class VisibleElement {
      classList = { contains: () => false };
      getAttribute() {
        return null;
      }
      querySelectorAll() {
        return rows.map((dataset) => ({
          dataset,
          textContent: dataset.value,
          disabled: false,
          getAttribute: () => null,
        }));
      }
    }
    const flow = new VisibleElement();
    const document = {
      getElementById: (id: string) =>
        id === "assistant-category-results" ? flow : null,
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;
    vi.stubGlobal("HTMLElement", VisibleElement);
    vi.stubGlobal("getComputedStyle", () => ({
      display: "block",
      visibility: "visible",
    }));
    try {
      return run(document);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it("routes each visible published homonym by its own ID and keeps local name routing", () => {
    withRows((document) => {
      expect(resolveAssistantMenuCommand(document, "1")).toEqual({
        type: "select_place_id",
        placeId: "place-a",
      });
      expect(resolveAssistantMenuCommand(document, "2")).toEqual({
        type: "select_place_id",
        placeId: "place-b",
      });
      expect(resolveAssistantMenuCommand(document, "Local distinto")).toEqual({
        type: "select_place_id",
        placeId: "place-c",
      });
      expect(resolveAssistantMenuCommand(document, "Mesmo nome")).toEqual({
        type: "ambiguous_place",
      });
      expect(resolveAssistantMenuCommand(document, "4")).toEqual({
        type: "select_place",
        place: "Praia local",
        category: "beaches",
      });
    });
  });

  it("blocks name fallback when a legacy-catalog name matches distinct published IDs", () => {
    withRows((document) => {
      expect(resolveAssistantMenuCommand(document, "Toca do Morcego")).toEqual({
        type: "ambiguous_place",
      });
      expect(resolveAssistantMenuCommand(document, "1")).toEqual({
        type: "select_place_id",
        placeId: "place-a",
      });
      expect(resolveAssistantMenuCommand(document, "2")).toEqual({
        type: "select_place_id",
        placeId: "place-b",
      });
    }, "Toca do Morcego");
  });

  it.each(["programmatic", "voice"] as const)(
    "asks for a numbered choice without executing a homonymous name through %s",
    async (source) => {
      const f = pendingAssistantFixture(
        (_document, value) =>
          value === "Toca do Morcego"
            ? { type: "ambiguous_place" }
            : value === "2"
              ? { type: "select_place_id", placeId: "place-b" }
              : null,
        true,
      );
      const previous = f.conversation.transition({
        cause: "results_found",
        messageKey: "results_found",
        renderedText: "Escolha um local",
        source: "explore",
      });
      const response = await f.process("Toca do Morcego", source);
      expect(response.metadata?.state).toBe("ambiguous_place");
      expect(response.text).toContain("Escolha o número");
      expect(f.execute).not.toHaveBeenCalled();
      expect(f.handler).not.toHaveBeenCalled();
      expect(f.retainedMessage.textContent).toBe(response.text);
      expect(f.retainedAttributes.get("aria-label")).toBe(response.text);
      const turn = f.conversation.recentTurns().at(-1);
      expect(turn?.previousTurnId).toBe(previous.id);
      expect(f.retainedMessage.dataset.conversationTurnId).toBe(turn?.id);
      expect(f.retainedMessage.dataset.previousConversationTurnId).toBe(
        previous.id,
      );
      expect(f.retainedOptions).toHaveLength(2);
      expect(
        f.messages.filter((message) => message.sender === "assistant"),
      ).toHaveLength(0);
      expect((await f.process("2", source)).metadata?.state).toBe("routed");
      expect(f.execute).toHaveBeenCalledExactlyOnceWith(
        {
          type: "select_place_id",
          placeId: "place-b",
        },
        expect.any(Function),
      );
    },
  );

  it.each(["programmatic", "voice"] as const)(
    "retains the rejected-ID recovery and permits a new numbered choice through %s",
    async (source) => {
      const f = pendingAssistantFixture(
        (_document, value) =>
          value === "1"
            ? { type: "select_place_id", placeId: "place-a" }
            : value === "2"
              ? { type: "select_place_id", placeId: "place-b" }
              : null,
        true,
      );
      const previous = f.conversation.transition({
        cause: "results_found",
        messageKey: "results_found",
        renderedText: "Escolha um local",
        source: "explore",
      });
      f.execute.mockResolvedValueOnce(false);
      const response = await f.process("1", source);
      expect(response.text).toContain("Não consegui responder");
      expect(f.retainedMessage.textContent).toBe(response.text);
      expect(f.retainedAttributes.get("aria-label")).toBe(response.text);
      expect(f.retainedMessage.dataset.previousConversationTurnId).toBe(
        previous.id,
      );
      expect(f.retainedMessage.dataset.conversationTurnId).toBe(
        f.conversation.recentTurns().at(-1)?.id,
      );
      expect(f.retainedOptions).toHaveLength(2);
      expect(
        f.messages.filter((message) => message.sender === "assistant"),
      ).toHaveLength(0);
      expect(f.handler).not.toHaveBeenCalled();
      expect((await f.process("2", source)).metadata?.state).toBe("routed");
      expect(f.execute.mock.calls).toEqual([
        [{ type: "select_place_id", placeId: "place-a" }, expect.any(Function)],
        [{ type: "select_place_id", placeId: "place-b" }, expect.any(Function)],
      ]);
    },
  );

  it.each(["programmatic", "voice"] as const)(
    "prefers current Help options over stale Explore rows through %s",
    async (source) => {
      const f = pendingAssistantFixture((_document, value) =>
        value === "2"
          ? { type: "select_place_id", placeId: "stale-place-b" }
          : value === "restaurants"
            ? { type: "open_category", category: "restaurants" }
            : null,
      );
      f.handler.mockResolvedValueOnce({
        text: "Ajuda",
        options: [
          { label: "Praias", value: "beaches" },
          { label: "Restaurantes", value: "restaurants" },
        ],
      });
      await f.process("ajuda");
      expect((await f.process("2", source)).metadata?.state).toBe("routed");
      expect(f.execute).toHaveBeenCalledExactlyOnceWith(
        {
          type: "open_category",
          category: "restaurants",
        },
        expect.any(Function),
      );
      expect(f.handler).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["programmatic", "voice"] as const)(
    "preserves the visible numeric identity through the actual %s runtime turn",
    async (source) => {
      const f = pendingAssistantFixture((_document, value) =>
        value === "2"
          ? { type: "select_place_id", placeId: "place-b" }
          : value === "Mesmo nome"
            ? {
                type: "select_place",
                place: "Mesmo nome",
                category: "restaurants",
              }
            : null,
      );
      f.conversation.transition({
        cause: "results_found",
        messageKey: "results_found",
        renderedText: "Escolha",
        source: "explore",
      });
      expect((await f.process("2", source)).metadata?.state).toBe("routed");
      expect(f.execute).toHaveBeenCalledExactlyOnceWith(
        {
          type: "select_place_id",
          placeId: "place-b",
        },
        expect.any(Function),
      );
      expect(f.handler).not.toHaveBeenCalled();
    },
  );
});

describe("governed local assistant runtime scope", () => {
  it("discards a pending published focus after a newer Explore selection", async () => {
    const wait = deferredTurn();
    const focus = {
      uniquePlace: vi.fn(async () => {
        await wait.promise;
        return { placeId: "qa-a", destinationId: "itacare" };
      }),
      execute: vi.fn(() => ({ text: "unexpected move" })),
    };
    const f = pendingAssistantFixture(undefined, false, undefined, focus);
    const turn = f.process("mostrar no mapa Local QA");
    await Promise.resolve();
    f.conversation.issueSequence();
    wait.resolve({ text: "resolved" });
    const result = await turn;
    expect(focus.uniquePlace).toHaveBeenCalledTimes(1);
    expect(focus.execute).not.toHaveBeenCalled();
    expect(result.metadata?.state).toBe("superseded");
  });
  it("preserves destination identity in deterministic canonical search commands", () => {
    const compiled = ts.transpileModule(
      [
        runtimeFunction("isUnknownArray"),
        runtimeFunction("readDeterministicExploreCommands"),
        "return readDeterministicExploreCommands;",
      ].join("\n"),
      { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
    ).outputText;
    const createReader = compileFunction(compiled) as () => (
      response: AssistantDialogResponse,
    ) => unknown;
    const read = createReader();
    expect(
      read({
        text: "Local QA",
        metadata: {
          deterministic: true,
          exploreCommands: [
            {
              type: "show_search_results",
              query: "Local",
              results: [
                {
                  source: "canonical",
                  placeId: "qa-a",
                  destinationId: "itacare",
                  name: "Local QA",
                  category: "attractions",
                  latitude: -14.27,
                  longitude: -38.99,
                },
              ],
            },
          ],
        },
      }),
    ).toMatchObject([
      {
        type: "show_search_results",
        results: [{ placeId: "qa-a", destinationId: "itacare" }],
      },
    ]);
  });

  it("does not ask the Morro resolver or provider for unavailable free-text routes", async () => {
    const f = failureFixture(
      "pt-BR",
      ensureFeatureStyles,
      {},
      "itacare",
      true,
      "Itacaré",
    );
    f.setLocalOnly();
    const response = await f.processInput("como chegar à Segunda Praia");
    expect(response.metadata).toMatchObject({
      navigation: "destination_not_found",
    });
    expect(f.resolveDestination).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.llm).not.toHaveBeenCalled();
  });
});

describe("governed map answer", () => {
  const point = (
    id: string,
    ref: string,
    source: boolean,
  ): DiscoveryOption => ({
    name: "Raisis",
    destinationId: id,
    category: "hotels",
    latitude: -14.27,
    longitude: -38.99,
    sourceReference: ref,
    osmVersion: 3,
    currentGeneration: () => true,
    select: vi.fn(),
    approximate: false,
    value: (source ? "source:" : "editorial:") + ref,
    label: source ? "Raisis · Dados não verificados" : "Raisis",
    ...(source
      ? { action: "source", positionKind: "node" }
      : { action: "editorial", locale: "pt-br" }),
  });
  const empty = async () =>
    new Response(JSON.stringify({ items: [], nextCursor: null }));
  it.each(["itacare", "ilheus-ba"])(
    "uses the actual %s selection exactly once across list, reply, voice and history",
    async (id) => {
      const choices = [
        point(id, "osm:node:1", false),
        point(id, "osm:node:1", true),
        point(id, "osm:node:2", true),
        point("other", "osm:node:3", true),
        { ...point(id, "osm:node:4", true), currentGeneration: () => false },
      ];
      const fetch = vi.fn(empty);
      const f = pendingAssistantFixture(
        undefined,
        false,
        undefined,
        undefined,
        { id, fetch, choices },
      );
      const reply = await f.process("Raisis");
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("/d/" + id + "/api/places/v1/map?"),
        expect.objectContaining({ method: "GET" }),
      );
      expect(f.execute).toHaveBeenCalledTimes(1);
      expect(reply.metadata).toMatchObject({
        state: "resolved",
        count: 2,
        results: [
          { source: "editorial", sourceReference: "osm:node:1" },
          { source: "source", sourceReference: "osm:node:2" },
        ],
      });
      expect(reply.text).toContain("Raisis");
      expect(reply.text).toContain("OpenStreetMap");
      expect(reply.text).toContain("Dados não verificados");
      expect(reply.text).not.toMatch(/Não encontrei|[R][$]|reserva|WhatsApp/i);
      expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith(reply.text, "pt");
      expect(
        f.messages.filter((m) => m.sender === "assistant").map((m) => m.html),
      ).toEqual([reply.text]);
      expect(f.context.getContext().history.map((h) => h.response)).toEqual([
        reply.text,
      ]);
      expect(f.conversation.recentTurns().at(-1)?.renderedText).toBe(
        reply.text,
      );
      for (const item of choices) expect(item.select).not.toHaveBeenCalled();
    },
  );
  it("does not speak or save a replaced local result", async () => {
    const wait = deferredTurn();
    const f = pendingAssistantFixture(undefined, false, undefined, undefined, {
      id: "itacare",
      fetch: async () => {
        await wait.promise;
        return empty();
      },
      choices: [point("itacare", "osm:node:1", true)],
    });
    const pending = f.process("Raisis");
    await settleTurn();
    f.document.documentElement.lang = "en";
    wait.resolve({ text: "done" });
    expect((await pending).metadata?.state).toBe("superseded");
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.context.getContext().history).toEqual([]);
    expect(f.voice.speak).not.toHaveBeenCalled();
  });
  it("drops a search replaced during projection before committing any answer", async () => {
    const f = pendingAssistantFixture(undefined, false, undefined, undefined, {
      id: "itacare",
      fetch: empty,
      choices: [point("itacare", "osm:node:1", true)],
      afterProjection: () => {
        f.conversation.issueSequence();
      },
    });
    const response = await f.process("Raisis");
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(response.metadata?.state).toBe("superseded");
    expect(f.context.getContext().history).toEqual([]);
    expect(f.voice.speak).not.toHaveBeenCalled();
  });
  it("distinguishes still-loading discovery from a verified empty result", async () => {
    const f = pendingAssistantFixture(undefined, false, undefined, undefined, {
      id: "itacare",
      fetch: empty,
      choices: [],
      loading: true,
    });
    const response = await f.process("Raisis");
    expect(response.metadata?.state).toBe("loading");
    expect(response.text).not.toContain("Não encontrei");
    expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith(response.text, "pt");
  });
});
