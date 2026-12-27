import { describe, expect, it, vi } from "vitest";

import {
  ASSISTANT_PROFILE_STORAGE_KEY,
  createAssistantUserProfileManager,
  analyzeAssistantIntent,
  createDefaultAssistantContext,
  type AssistantDialogIntentHandlerContext,
  type AssistantDialogResponse,
  type AssistantProfileStorage,
} from "@touristic/assistant";
import { morroDeSaoPauloDestination } from "../config/destination.js";
import { createAssistantBrowserDomainHandlers } from "./assistant-domain-adapter.js";
import { createPublishedAssistantLookup } from "./assistant-published-destination-adapter.js";
import { fetchPublishedAssistantPlaceDetails } from "./assistant-place-details-adapter.js";
import type { ResolvedPublicDestination } from "../runtime/public-destination.js";

function fetchInputUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

const parityMorro = {
  source: "destination-owner" as const,
  destination: { id: "morro-de-sao-paulo", modules: { assistant: true } },
};

function request(
  intent: AssistantDialogIntentHandlerContext["intent"]["intent"],
  place?: string,
  input: string = intent,
): AssistantDialogIntentHandlerContext {
  return {
    input,
    intent: {
      intent,
      confidence: 1,
      entities: place ? { place } : {},
      normalized: input,
      modifiers: [],
    },
    context: createDefaultAssistantContext(() => 1),
  };
}

function mapboxDetailsResponse(openNow: boolean | null = true): Response {
  return new Response(
    JSON.stringify({
      features: [
        {
          geometry: { coordinates: [-38.9118443, -13.3800508] },
          properties: {
            mapbox_id: "poi.segunda-praia",
            full_address: "Segunda Praia, Morro de São Paulo",
            poi_category: ["beach"],
            metadata: {
              ...(openNow === null
                ? {}
                : { open_hours: { open_now: openNow } }),
              phone: "+55 75 99999-0000",
              website: "https://example.com/segunda-praia",
            },
          },
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("assistant browser domain adapter", () => {
  it("returns a useful empty favorites state", () => {
    const handlers = createAssistantBrowserDomainHandlers();
    expect(handlers.favorites?.(request("favorites"))).toEqual({
      text: "Você ainda não adicionou lugares aos favoritos.",
      metadata: { domain: "favorites", count: 0 },
    });
  });

  const morro = "morro-de-sao-paulo";
  function scoped(storage: AssistantProfileStorage, id = morro) {
    const context = {
      source: "destination-owner" as const,
      destination: { id, modules: { assistant: true } },
    };
    return createAssistantBrowserDomainHandlers({
      storage,
      profile: createAssistantUserProfileManager({
        storage,
        currentDestination: () => context,
      }),
    });
  }
  it("rejects name-only saves in Itacare without announcing success", async () => {
    const store = new Map<string, string>();
    const handlers = scoped(
      {
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => void store.set(key, value),
      },
      "itacare",
    );
    const before = [...store];
    const result = await handlers.favorites?.(
      request("favorites", "Farol", "adicionar aos favoritos"),
    );
    expect(result?.metadata?.state).toBe("awaiting_place");
    expect(result?.text).toBe("Qual local você quer adicionar aos favoritos?");
    expect([...store]).toEqual(before);
  });
  it("reads persisted favorites from the V2 profile", async () => {
    const store = new Map<string, string>();
    store.set(
      ASSISTANT_PROFILE_STORAGE_KEY + ":" + morro,
      JSON.stringify({
        destinationId: morro,
        profile: {
          favoritePlaces: [
            { name: "Toca do Morcego" },
            { name: "Segunda Praia" },
          ],
        },
      }),
    );
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    const handlers = scoped(storage);
    const response = await handlers.favorites?.(request("favorites"));
    expect(response).toEqual({
      text: "Seus favoritos: Toca do Morcego, Segunda Praia.",
      options: [
        { label: "Toca do Morcego", value: "Toca do Morcego" },
        { label: "Segunda Praia", value: "Segunda Praia" },
      ],
      metadata: { domain: "favorites", count: 2 },
    });
  });

  it("does not remove ambiguous canonical homonyms by name", async () => {
    let value = JSON.stringify({
      destinationId: morro,
      profile: {
        favoritePlaces: [
          { name: "Farol", placeId: "a", destinationId: "morro-de-sao-paulo" },
          { name: "Farol", placeId: "b", destinationId: "morro-de-sao-paulo" },
        ],
      },
    });
    const handlers = scoped({
      getItem: () => value,
      setItem: (_key, next) => {
        value = next;
      },
    });
    const response = await handlers.favorites?.(
      request("favorites", "Farol", "remover dos favoritos"),
    );
    expect(response?.metadata?.state).toBe("awaiting_place");
    expect(JSON.parse(value).profile.favoritePlaces).toHaveLength(2);
  });

  it("adds, lists and removes a favorite through the same profile instance", async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    const handlers = scoped(storage);

    const added = await handlers.favorites?.(
      request("favorites", "primeira praia", "adicionar aos favoritos"),
    );
    expect(added).toEqual({
      text: "Salvei Primeira Praia nos favoritos.",
      options: [{ label: "Primeira Praia", value: "Primeira Praia" }],
      metadata: {
        domain: "favorites",
        state: "added",
        place: "Primeira Praia",
        count: 1,
      },
    });

    expect(await handlers.favorites?.(request("favorites"))).toEqual({
      text: "Seus favoritos: Primeira Praia.",
      options: [{ label: "Primeira Praia", value: "Primeira Praia" }],
      metadata: { domain: "favorites", count: 1 },
    });

    const removed = await handlers.favorites?.(
      request("favorites", "Primeira Praia", "remover dos favoritos"),
    );
    expect(removed).toEqual({
      text: "Removi Primeira Praia dos favoritos.",
      metadata: {
        domain: "favorites",
        state: "removed",
        place: "Primeira Praia",
        count: 0,
      },
    });
    expect(await handlers.favorites?.(request("favorites"))).toEqual({
      text: "Você ainda não adicionou lugares aos favoritos.",
      metadata: { domain: "favorites", count: 0 },
    });
  });

  it("asks for a place before mutating favorites when context has none", async () => {
    const handlers = createAssistantBrowserDomainHandlers();
    expect(
      await handlers.favorites?.(
        request("favorites", undefined, "adicionar aos favoritos"),
      ),
    ).toEqual({
      text: "Qual local você quer adicionar aos favoritos?",
      metadata: {
        domain: "favorites",
        state: "awaiting_place",
        operation: "add",
      },
    });
  });

  it("resumes a pending favorite operation with the next place-only turn", async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    const handlers = scoped(storage);
    const followUp = request("favorites", "Primeira Praia", "Primeira Praia");
    followUp.context.awaiting = {
      type: "awaiting_place",
      intent: "favorites",
      operation: "add",
    };

    expect(await handlers.favorites?.(followUp)).toEqual({
      text: "Salvei Primeira Praia nos favoritos.",
      options: [{ label: "Primeira Praia", value: "Primeira Praia" }],
      metadata: {
        domain: "favorites",
        state: "added",
        place: "Primeira Praia",
        count: 1,
      },
    });
  });

  it("resolves browser geolocation without leaking browser APIs into domain", async () => {
    const position: GeolocationPosition = {
      coords: {
        latitude: -13.376,
        longitude: -38.917,
        accuracy: 10,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
        toJSON: () => ({}),
      },
      timestamp: 1,
      toJSON: () => ({}),
    };
    const geolocation = {
      getCurrentPosition: vi.fn((success: PositionCallback) => {
        success(position);
      }),
    };
    const handlers = createAssistantBrowserDomainHandlers({ geolocation });
    const response = await handlers.my_location?.(request("my_location"));
    expect(response).toEqual({
      text: "Localização atualizada com sucesso.",
      metadata: {
        domain: "my_location",
        state: "resolved",
        location: { lat: -13.376, lon: -38.917, accuracy: 10 },
      },
    });
  });

  it("keeps help local and deterministic", async () => {
    const handlers = createAssistantBrowserDomainHandlers();
    const response = await handlers.help?.(request("help"));
    expect(response).toEqual({
      text: "Posso ajudar com praias, restaurantes, pousadas, atrações, passeios, vida noturna, localização, favoritos e rotas.",
      options: [
        { label: "Praias", value: "praias" },
        { label: "Restaurantes", value: "restaurantes" },
        { label: "Pousadas", value: "pousadas" },
        { label: "Atrações", value: "atrações" },
      ],
      metadata: { domain: "help" },
    });
  });

  it("uses the same-origin weather provider for current conditions", async () => {
    const fetchImplementation: typeof globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          temperatureCelsius: 28,
          temperatureMaxCelsius: 31,
          temperatureMinCelsius: 24,
          humidityPercent: 78,
          windSpeedKph: 18,
          rainChancePercent: 42,
          weatherCode: 2,
          isDay: true,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch: fetchImplementation,
    });

    const response = await handlers.weather?.(request("weather"));

    expect(response).toEqual({
      text: "Agora em Morro de São Paulo: 28°C, parcialmente nublado. Hoje: máxima de 31°C, mínima de 24°C, umidade 78%, vento 18 km/h e chance de chuva de 42%.",
      options: [
        { label: "Temperatura agora", value: "temperatura agora" },
        { label: "Vai chover?", value: "vai chover" },
        { label: "Previsão do tempo", value: "previsao do tempo" },
        { label: "Como está a maré?", value: "mare" },
        { label: "Voltar ao menu principal", value: "voltar ao menu" },
      ],
      metadata: {
        domain: "weather",
        state: "resolved",
        language: "pt",
        temperatureCelsius: 28,
        temperatureMaxCelsius: 31,
        temperatureMinCelsius: 24,
        humidityPercent: 78,
        windSpeedKph: 18,
        rainChancePercent: 42,
        weatherCode: 2,
        isDay: true,
      },
    });
  });

  it("uses the intent language for the complete weather response", async () => {
    const fetchImplementation: typeof globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          temperatureCelsius: 28,
          temperatureMaxCelsius: 31,
          temperatureMinCelsius: 24,
          humidityPercent: 78,
          windSpeedKph: 18,
          rainChancePercent: 42,
          weatherCode: 2,
          isDay: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch: fetchImplementation,
    });
    const englishRequest = request("weather");
    englishRequest.intent.entities.language = "en";
    const response = await handlers.weather?.(englishRequest);
    expect(response?.text).toContain("Right now in Morro de São Paulo");
    expect(response?.text).toContain("humidity 78%");
    expect(response?.metadata).toEqual(
      expect.objectContaining({
        domain: "weather",
        state: "resolved",
        language: "en",
      }),
    );
  });

  it("falls back to audited V1 climate guidance when weather is unavailable", async () => {
    const fetchImplementation: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "weather_unavailable" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch: fetchImplementation,
    });

    const response = await handlers.weather?.(request("weather"));

    expect(response).toEqual({
      text: "Em Morro de São Paulo, a temperatura costuma ficar entre 25°C e 32°C. O período mais chuvoso vai de novembro a março e a época mais seca costuma ser de junho a setembro.",
      options: [
        { label: "Temperatura agora", value: "temperatura agora" },
        { label: "Vai chover?", value: "vai chover" },
        { label: "Previsão do tempo", value: "previsao do tempo" },
        { label: "Como está a maré?", value: "mare" },
        { label: "Voltar ao menu principal", value: "voltar ao menu" },
      ],
      metadata: {
        domain: "weather",
        state: "generic_fallback",
        language: "pt",
      },
    });
  });

  it("resolves current opening state through the V1 Mapbox place-details behavior", async () => {
    const fetchImplementation: typeof globalThis.fetch = async (input) =>
      fetchInputUrl(input).startsWith(
        "/d/morro-de-sao-paulo/api/places/v1/map?",
      )
        ? Response.json({ items: [], nextCursor: null })
        : mapboxDetailsResponse(false);
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch: fetchImplementation,
      mapboxAccessToken: "pk.test",
    });

    const response = await handlers.hours?.(request("hours", "praia 2"));

    expect(response).toEqual({
      text: "Segunda Praia está fechado agora.",
      options: [
        { label: "Como chegar", value: "como chegar" },
        { label: "Ver fotos", value: "ver fotos" },
        { label: "Horário", value: "horário" },
        { label: "Voltar ao menu principal", value: "voltar ao menu" },
      ],
      metadata: {
        domain: "hours",
        state: "resolved",
        place: "Segunda Praia",
        openNow: false,
      },
    });
  });

  it("enriches more-info responses without inventing unavailable fields", async () => {
    const fetchImplementation: typeof globalThis.fetch = async (input) =>
      fetchInputUrl(input).startsWith(
        "/d/morro-de-sao-paulo/api/places/v1/map?",
      )
        ? Response.json({ items: [], nextCursor: null })
        : mapboxDetailsResponse(true);
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch: fetchImplementation,
      mapboxAccessToken: "pk.test",
    });

    const response = await handlers.more_info?.(
      request("more_info", "Segunda Praia"),
    );

    expect(response?.text).toBe(
      "Segunda Praia · beach · Segunda Praia, Morro de São Paulo · Aberto agora · Telefone: +55 75 99999-0000 · Site: https://example.com/segunda-praia",
    );
    expect(response?.metadata).toEqual(
      expect.objectContaining({
        domain: "more_info",
        state: "resolved",
        place: "Segunda Praia",
      }),
    );
  });

  it("prefers canonical published Place media before the V1 photo catalog", async () => {
    const fetchImplementation = vi.fn<typeof globalThis.fetch>(
      async (input) => {
        const url = fetchInputUrl(input);
        if (url.startsWith("/api/places/v1/map?")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: "place-segunda-praia",
                  name: "Segunda Praia",
                  category: "beaches",
                  lat: -13.3801,
                  lng: -38.9118,
                  presentation: { markerKey: "beaches", priority: 10 },
                },
              ],
              nextCursor: null,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.startsWith("/api/places/v1/place-segunda-praia?")) {
          return new Response(
            JSON.stringify({
              profile: {
                id: "place-segunda-praia",
                name: "Segunda Praia",
                categoryId: "beaches",
                location: { latitude: -13.3801, longitude: -38.9118 },
              },
              media: {
                placeId: "place-segunda-praia",
                coverImage: {
                  mediaId: "media-cover",
                  provider: "filesystem",
                  providerReference: "/media/business-a/segunda.webp",
                  mimeType: "image/webp",
                  width: 1200,
                  height: 800,
                  alt: "Segunda Praia",
                },
                gallery: [],
                logo: null,
              },
              commerce: null,
              actions: {
                placeId: "place-segunda-praia",
                businessId: "business-a",
                destinationId: "morro-de-sao-paulo",
                primaryAction: null,
                secondaryActions: [],
              },
              partial: {
                media: "ready",
                commerce: "ready",
                actions: "ready",
              },
              revision: { id: "revision-3", number: 3 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(null, { status: 404 });
      },
    );
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch: fetchImplementation,
    });

    const response = await handlers.photos?.(request("photos", "segunda"));

    expect(response).toEqual({
      text: "Encontrei 1 foto de Segunda Praia.",
      metadata: {
        domain: "photos",
        state: "resolved",
        source: "canonical",
        place: "Segunda Praia",
        placeId: "place-segunda-praia",
        images: ["/media/business-a/segunda.webp"],
        presentation: "carousel",
      },
    });
    expect(fetchImplementation).not.toHaveBeenCalledWith(
      "/images/fotos/segunda_praia1.jpg",
      { method: "HEAD" },
    );
  });

  it("resolves the V1 photo catalog only when its static assets are reachable", async () => {
    const fetchImplementation = vi.fn(
      async () => new Response(null, { status: 200 }),
    );
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch: fetchImplementation,
    });

    const response = await handlers.photos?.(request("photos", "segunda"));

    expect(fetchImplementation).toHaveBeenCalledWith(
      "/images/fotos/segunda_praia1.jpg",
      { method: "HEAD" },
    );
    expect(response).toEqual({
      text: "Encontrei 3 fotos de Segunda Praia.",
      metadata: {
        domain: "photos",
        state: "resolved",
        place: "Segunda Praia",
        images: [
          "/images/fotos/segunda_praia1.jpg",
          "/images/fotos/segunda_praia2.jpg",
          "/images/fotos/segunda_praia3.jpg",
        ],
        presentation: "carousel",
      },
    });
  });

  it("does not expose a broken carousel while V1 binary photo assets are absent", async () => {
    const fetchImplementation: typeof globalThis.fetch = async () =>
      new Response(null, { status: 404 });
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch: fetchImplementation,
    });

    const response = await handlers.photos?.(
      request("photos", "Segunda Praia"),
    );

    expect(response).toEqual({
      text: "As fotos de Segunda Praia estão catalogadas, mas os arquivos ainda não estão disponíveis nesta versão.",
      metadata: {
        domain: "photos",
        state: "asset_source_pending",
        place: "Segunda Praia",
        images: [
          "/images/fotos/segunda_praia1.jpg",
          "/images/fotos/segunda_praia2.jpg",
          "/images/fotos/segunda_praia3.jpg",
        ],
      },
    });
  });

  it("preserves the audited V1 price guidance for a contextual place", async () => {
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
    });
    const response = await handlers.price?.(request("price", "Segunda Praia"));

    expect(response).toEqual({
      text:
        "💰 Sobre preços em <b>Segunda Praia</b>:<br><br>" +
        "As informações de preço podem variar. Recomendo verificar diretamente com o estabelecimento.<br><br>" +
        "Em geral, as praias de Morro de São Paulo são <b>gratuitas</b>. Passeios de barco custam em torno de <b>R$ 80-150</b> por pessoa. Restaurantes variam de <b>R$ 30-150</b> por pessoa.",
      options: [
        { label: "Como chegar", value: "como chegar" },
        { label: "Ver fotos", value: "ver fotos" },
        { label: "Horário", value: "horário" },
        { label: "Voltar ao menu principal", value: "voltar ao menu" },
      ],
      metadata: {
        domain: "price",
        state: "v1_guidance",
        place: "Segunda Praia",
      },
    });
  });
});

describe("weather and tides", () => {
  it.each([
    ["mare", "pt", "Não tenho dados locais verificados"],
    ["previsão da maré", "pt", "Não tenho dados locais verificados"],
    ["tide", "en", "I don’t have verified local tide data"],
    ["tide forecast", "en", "I don’t have verified local tide data"],
    ["marea", "es", "No tengo datos locales verificados"],
    ["pronóstico de mareas", "es", "No tengo datos locales verificados"],
    ["גאות", "he", "אין לי נתוני גאות ושפל מקומיים מאומתים"],
    ["תחזית הגאות", "he", "אין לי נתוני גאות ושפל מקומיים מאומתים"],
  ])("answers %s without a weather request", async (input, language, copy) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const handlers = createAssistantBrowserDomainHandlers({
      fetch,
      currentDestination: () => parityMorro,
    });
    const intent = analyzeAssistantIntent(input);
    expect(intent.intent).toBe("weather");
    const response = await handlers.weather?.({
      ...request("weather"),
      input,
      intent,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(response?.text).toContain(copy);
    expect(response).toMatchObject({
      metadata: { state: "tide_unavailable", language },
    });
    expect(response?.options).toBeUndefined();
  });
});

it.each(["itacare", "ilheus", null])(
  "destination parity blocks Morro data for %s",
  async (id) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const active = id
      ? { ...parityMorro, destination: { id, modules: { assistant: true } } }
      : null;
    const handlers = createAssistantBrowserDomainHandlers({
      fetch,
      currentDestination: () => active,
    });
    const tide = request("weather");
    tide.intent.entities.weatherTopic = "tide";
    for (const response of [
      await handlers.price?.(request("price", "Local sintético")),
      await handlers.weather?.(request("weather")),
      await handlers.weather?.(tide),
    ]) {
      expect(response?.metadata?.state).toBe("destination_unavailable");
      expect(response?.text).toBe(
        "Não tenho informações locais verificadas para este destino.",
      );
    }
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("destination parity discards a late climate fallback", async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValue(pending);
  let active = parityMorro;
  const handlers = createAssistantBrowserDomainHandlers({
    fetch,
    currentDestination: () => active,
  });
  const old = handlers.weather?.(request("weather"));
  expect(fetch).toHaveBeenCalledTimes(1);
  active = {
    ...parityMorro,
    destination: { id: "itacare", modules: { assistant: true } },
  };
  finish(new Response(null, { status: 503 }));
  expect((await old)?.metadata?.state).toBe("destination_unavailable");
});

describe("destination-bound hours and more info", () => {
  for (const intent of ["hours", "more_info"] as const) {
    it(
      "blocks homonyms outside Morro before any " + intent + " lookup",
      async () => {
        const fetch = vi.fn<typeof globalThis.fetch>();
        for (const id of [null, "itacare", "ilheus"]) {
          const active = id
            ? {
                ...parityMorro,
                destination: { ...parityMorro.destination, id },
              }
            : null;
          const handlers = createAssistantBrowserDomainHandlers({
            currentDestination: () => active,
            fetch,
            mapboxAccessToken: "pk.test",
          });
          expect(
            (await handlers[intent]?.(request(intent, "Segunda Praia")))
              ?.metadata?.state,
          ).toBe("unavailable");
        }
        expect(fetch).not.toHaveBeenCalled();
      },
    );
    it("drops stale or aborted " + intent + " before fallback", async () => {
      for (const mode of ["abort", "replace"]) {
        const controller = new AbortController();
        let active = parityMorro;
        const fetch = vi.fn<typeof globalThis.fetch>(async () =>
          Response.json({ items: [], nextCursor: null }),
        );
        const handlers = createAssistantBrowserDomainHandlers({
          currentDestination: () => active,
          signal: controller.signal,
          fetch,
          mapboxAccessToken: "pk.test",
        });
        const result = handlers[intent]?.(request(intent, "Segunda Praia"));
        if (mode === "abort") controller.abort();
        else active = { ...parityMorro };
        expect((await result)?.metadata?.state).toBe("unavailable");
        expect(fetch).toHaveBeenCalledTimes(1);
      }
    });
  }
});

describe("governed destination published details and hours", () => {
  const weekdays = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
  ] as const;
  const schedule = () => ({
    timezone: "America/Bahia",
    note: null,
    days: weekdays.map((day) => ({
      day,
      closed: day !== "saturday",
      periods:
        day === "saturday" ? [{ opensAt: "22:00", closesAt: "02:00" }] : [],
    })),
  });
  function owner(id: string): ResolvedPublicDestination {
    return {
      source: "destination-owner",
      destination: {
        id,
        name: "Destino QA",
        countryCode: "BR",
        timezone: "America/Bahia",
        currency: "BRL",
        center:
          id === "itacare"
            ? { latitude: -14.27, longitude: -38.99 }
            : { latitude: -14.79, longitude: -39.03 },
        radiusMeters: 3000,
        modules: { map: true, assistant: true, navigation: false },
      },
    };
  }
  function item(id: string, placeId = "qa-place") {
    const { latitude: lat, longitude: lng } = owner(id).destination.center;
    return {
      id: placeId,
      name: "Local QA",
      category: "attractions",
      lat,
      lng,
      destinationId: id,
      presentation: { markerKey: "qa", priority: 1 },
    };
  }
  function detail(id: string, openingHours: unknown = null) {
    return {
      profile: {
        id: "qa-place",
        destinationId: id,
        name: "Local QA",
        categoryId: "attractions",
        shortDescription: "Descrição publicada QA",
        location: {
          ...owner(id).destination.center,
          address: "Endereço QA",
          area: "",
        },
        contact: { phone: null, whatsapp: null, website: null },
        openingHours,
      },
      actions: {
        placeId: "qa-place",
        destinationId: id,
        secondaryActions: [],
      },
      partial: {},
      revision: { id: "qa-revision", number: 1 },
    };
  }
  const page = (items: unknown[]) => ({ items, nextCursor: null });
  const response = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200 });
  function fixture(id: string, responses: Response[]) {
    let active: ResolvedPublicDestination | null = owner(id);
    let current = true;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      expect(fetchInputUrl(input)).toContain(`/d/${id}/api/places/v1/`);
      expect(init).toMatchObject({ method: "GET", redirect: "error" });
      const next = responses.shift();
      if (!next) throw new Error("Unexpected lookup");
      return next;
    });
    const options = {
      currentDestination: () => active,
      isCurrent: () => current,
      fetch,
      mapboxAccessToken: "pk.test",
    };
    return {
      options,
      fetch,
      replaceOwner() {
        active = owner(id);
      },
      supersede() {
        current = false;
      },
    };
  }

  it.each(["itacare", "ilheus-qa"])(
    "uses published local descriptions and scoped IDs in %s without routing or Mapbox",
    async (id) => {
      const f = fixture(id, [response(page([item(id)])), response(detail(id))]);
      const handlers = createAssistantBrowserDomainHandlers(f.options);
      const result = await handlers.more_info?.(
        request("more_info", "Local QA"),
      );
      expect(result?.text).toBe(
        "Local QA · Endereço QA · Descrição publicada QA",
      );
      expect(result?.metadata).toMatchObject({
        domain: "more_info",
        state: "resolved",
        place: "Local QA",
        details: {
          source: "canonical",
          placeId: "qa-place",
          destinationId: id,
          openNow: null,
        },
      });
      expect(result?.text).not.toContain("Morro");
      expect(
        result?.options?.some((option) => option.value === "como chegar"),
      ).toBe(false);
      expect(f.fetch).toHaveBeenCalledTimes(2);
    },
  );

  it("reuses the published weekly schedule, including an overnight period, regardless of day ordering", async () => {
    const id = "itacare";
    const hours = schedule();
    hours.days.reverse();
    const f = fixture(id, [
      response(page([item(id)])),
      response(detail(id, hours)),
    ]);
    const lookup = createPublishedAssistantLookup(f.options);
    if (!lookup) throw new Error("Missing governed lookup");
    const result = await fetchPublishedAssistantPlaceDetails(
      lookup,
      "Local QA",
      "pt",
      new Date("2026-09-27T04:30:00Z"),
    );
    expect(result?.openNow).toBe(true);
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });

  it("answers hours in the display language as an estimate from the published schedule", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-27T06:30:00Z"));
    try {
      const id = "ilheus-qa";
      const f = fixture(id, [
        response(page([item(id)])),
        response(detail(id, schedule())),
      ]);
      const handlers = createAssistantBrowserDomainHandlers(f.options);
      const base = request("hours", "Local QA");
      const result = await handlers.hours?.({
        ...base,
        intent: {
          ...base.intent,
          entities: { ...base.intent.entities, language: "en" },
        },
      });
      expect(result?.text).toBe(
        "Local QA is closed now. Based on the published schedule; please confirm with the place.",
      );
      expect(result?.metadata).toMatchObject({
        domain: "hours",
        state: "resolved",
        openNow: false,
      });
      expect(f.fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    "incomplete",
    "ambiguous-time",
    "timezone",
    "note",
    "null",
  ] as const)(
    "does not invent an open or closed state from %s hours",
    async (mode) => {
      const id = "itacare";
      const hours = schedule();
      if (mode === "incomplete") hours.days.pop();
      if (mode === "ambiguous-time")
        hours.days.find((day) => day.day === "saturday")!.periods = [
          { opensAt: "22:00", closesAt: "22:00" },
        ];
      const value =
        mode === "timezone"
          ? { ...hours, timezone: "UTC" }
          : mode === "note"
            ? { ...hours, note: "Confirmar horário especial" }
            : mode === "null"
              ? null
              : hours;
      const f = fixture(id, [
        response(page([item(id)])),
        response(detail(id, value)),
      ]);
      const handlers = createAssistantBrowserDomainHandlers(f.options);
      const result = await handlers.hours?.(request("hours", "Local QA"));
      expect(result?.metadata).toEqual({
        domain: "hours",
        state: "unavailable",
        place: "Local QA",
      });
      expect(result?.text).toContain("Não encontrei um horário");
      expect(f.fetch).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["homonym", "foreign-detail", "renamed-detail", "empty"] as const)(
    "never falls back to Morro for %s",
    async (mode) => {
      const id = "itacare";
      const renamed = detail(id);
      renamed.profile.name = "Outro local";
      const responses =
        mode === "homonym"
          ? [response(page([item(id), item(id, "qa-other")]))]
          : mode === "empty"
            ? [response(page([]))]
            : [
                response(page([item(id)])),
                response(
                  mode === "foreign-detail"
                    ? detail("morro-de-sao-paulo")
                    : renamed,
                ),
              ];
      const f = fixture(id, responses);
      const handlers = createAssistantBrowserDomainHandlers(f.options);
      const result = await handlers.more_info?.(
        request("more_info", "Local QA"),
      );
      expect(result?.metadata?.state).toBe("unavailable");
      expect(
        result?.options?.some((option) => option.value === "como chegar"),
      ).toBe(false);
      expect(f.fetch).toHaveBeenCalledTimes(
        mode === "foreign-detail" || mode === "renamed-detail" ? 2 : 1,
      );
    },
  );

  it("preserves the navigation option for an unavailable ficha in the current Morro destination", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 503 }));
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch,
    });
    const result = await handlers.more_info?.(
      request("more_info", "Segunda Praia"),
    );
    expect(result?.metadata?.state).toBe("unavailable");
    expect(
      result?.options?.some((option) => option.value === "como chegar"),
    ).toBe(true);
  });

  it.each(["owner", "turn", "language"] as const)(
    "drops a pending detail when the %s is superseded",
    async (mode) => {
      const id = "itacare";
      const f = fixture(id, [response(page([item(id)]))]);
      let finish!: (value: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      f.fetch
        .mockImplementationOnce(async () => response(page([item(id)])))
        .mockImplementationOnce(() => pending);
      const handlers = createAssistantBrowserDomainHandlers(f.options);
      const base = request("more_info", "Local QA");
      const input = {
        ...base,
        intent: {
          ...base.intent,
          entities: { ...base.intent.entities, language: "pt" as "pt" | "en" },
        },
      };
      const result = handlers.more_info?.(input);
      await vi.waitFor(() => expect(f.fetch).toHaveBeenCalledTimes(2));
      if (mode === "owner") f.replaceOwner();
      else if (mode === "turn") f.supersede();
      else input.intent.entities.language = "en";
      finish(response(detail(id)));
      expect((await result)?.metadata?.state).toBe("unavailable");
      expect(f.fetch).toHaveBeenCalledTimes(2);
    },
  );
});

// Morro's free-text search and photos still use its dedicated catalogs.
describe("destination-bound search and photos", () => {
  const legacyMorro = {
    ...parityMorro,
    source: "static-fallback" as const,
  };
  const itacare = {
    ...parityMorro,
    destination: { ...parityMorro.destination, id: "itacare" },
  };
  function assertUnavailable(
    response: AssistantDialogResponse | null | undefined,
    domain: "search" | "photos",
  ) {
    expect(response).toEqual({
      text: "Não tenho informações locais verificadas para este destino.",
      metadata: { domain, state: "destination_unavailable" },
    });
  }
  const searchRequest = () =>
    request("place_search", undefined, "Toca do Morcego");
  const photoRequest = () => request("photos", "segunda");

  it.each([
    null,
    itacare,
    {
      ...parityMorro,
      destination: { id: "ilheus", modules: { assistant: true } },
    },
    {
      ...parityMorro,
      destination: {
        ...parityMorro.destination,
        modules: { assistant: false },
      },
    },
    { ...legacyMorro, destination: morroDeSaoPauloDestination },
  ])(
    "returns no data or requests outside a verified Morro scope: %j",
    async (active) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response(null, { status: 404 }));
      const handlers = createAssistantBrowserDomainHandlers({
        currentDestination: () => active,
        fetch,
        mapboxAccessToken: "pk.test",
      });
      assertUnavailable(
        await handlers.place_search?.(searchRequest()),
        "search",
      );
      assertUnavailable(await handlers.photos?.(photoRequest()), "photos");
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([parityMorro, legacyMorro])(
    "preserves verified Morro local data: %j",
    async (active) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) =>
        init?.method === "HEAD"
          ? new Response(null, { status: 200 })
          : Response.json({ items: [], nextCursor: null }),
      );
      const handlers = createAssistantBrowserDomainHandlers({
        currentDestination: () => active,
        fetch,
      });
      const search = await handlers.place_search?.(searchRequest());
      expect(search?.metadata).toMatchObject({
        domain: "search",
        state: "resolved",
      });
      expect(search?.text).toContain("Toca do Morcego");
      const photos = await handlers.photos?.(photoRequest());
      expect(photos?.metadata).toMatchObject({
        domain: "photos",
        state: "resolved",
      });
      expect(fetch).toHaveBeenCalledWith("/images/fotos/segunda_praia1.jpg", {
        method: "HEAD",
      });
    },
  );

  it.each(["place_search", "photos"] as const)(
    "discards a late %s and blocks further requests after destination changes",
    async (intent) => {
      let active = parityMorro;
      let finish!: (value: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockReturnValueOnce(pending)
        .mockResolvedValue(new Response(null, { status: 404 }));
      const handlers = createAssistantBrowserDomainHandlers({
        currentDestination: () => active,
        fetch,
        mapboxAccessToken: "pk.test",
      });
      const old = handlers[intent]?.(
        intent === "photos" ? photoRequest() : searchRequest(),
      );
      expect(fetch).toHaveBeenCalledTimes(1);
      active = itacare;
      finish(
        Response.json({
          items: [
            {
              id: "place-x",
              name: intent === "photos" ? "Segunda Praia" : "Toca do Morcego",
              category: "beaches",
              lat: -13.38,
              lng: -38.91,
              presentation: { markerKey: "beaches", priority: 1 },
            },
          ],
          nextCursor: null,
        }),
      );
      assertUnavailable(await old, intent === "photos" ? "photos" : "search");
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("discards the V1 photo carousel when an asset probe expires after abort", async () => {
    const controller = new AbortController();
    let finish!: (value: Response) => void;
    let started!: () => void;
    const asset = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const probeStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      if (init?.method === "HEAD") {
        started();
        expect(init.signal).toBe(controller.signal);
        return asset;
      }
      return Response.json({ items: [], nextCursor: null });
    });
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      signal: controller.signal,
      fetch,
    });
    const old = handlers.photos?.(photoRequest());
    await probeStarted;
    controller.abort();
    finish(new Response(null, { status: 200 }));
    assertUnavailable(await old, "photos");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("discards a late search when the request locale changes", async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockReturnValueOnce(pending)
      .mockResolvedValue(new Response(null, { status: 404 }));
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => parityMorro,
      fetch,
      mapboxAccessToken: "pk.test",
    });
    const query = searchRequest();
    query.intent.entities.language = "pt";
    const old = handlers.place_search?.(query);
    expect(fetch).toHaveBeenCalledTimes(1);
    query.intent.entities.language = "en";
    finish(Response.json({ items: [], nextCursor: null }));
    assertUnavailable(await old, "search");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects an already aborted or absent scope before any lookup", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const currentDestination of [undefined, () => parityMorro]) {
      const handlers = createAssistantBrowserDomainHandlers({
        ...(currentDestination
          ? { currentDestination, signal: controller.signal }
          : {}),
        fetch,
      });
      assertUnavailable(await handlers.photos?.(photoRequest()), "photos");
      assertUnavailable(
        await handlers.place_search?.(searchRequest()),
        "search",
      );
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("published destination browser-domain wiring", () => {
  const active = {
    source: "destination-owner" as const,
    destination: {
      id: "itacare",
      name: "Destino sintético",
      countryCode: "BR",
      timezone: "America/Bahia",
      currency: "BRL",
      center: { latitude: -14.27, longitude: -38.99 },
      radiusMeters: 3000,
      modules: { assistant: true, map: true, navigation: true },
    },
  };

  it("queries only the active published catalog for a normal search intent", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                id: "canonical-qa",
                name: "Local QA",
                category: "attractions",
                lat: -14.27,
                lng: -38.99,
                destinationId: "itacare",
                presentation: { markerKey: "qa", priority: 1 },
              },
            ],
            nextCursor: null,
          }),
        ),
    );
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => active,
      fetch,
      mapboxAccessToken: "synthetic-not-a-token",
    });
    const response = await handlers.place_search?.(
      request("place_search", undefined, "Local"),
    );
    expect(response?.metadata).toMatchObject({
      domain: "search",
      state: "resolved",
      count: 1,
      exploreCommands: [
        {
          results: [{ placeId: "canonical-qa", destinationId: "itacare" }],
        },
      ],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetchInputUrl(fetch.mock.calls[0]![0])).toContain(
      "/d/itacare/api/places/v1/map?",
    );
  });

  it("declines repeated name-only favorites outside Morro without another pending operation", async () => {
    const setItem = vi.fn();
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => active,
      storage: { getItem: () => null, setItem },
    });
    const response = await handlers.favorites?.(
      request("favorites", "Farol", "adicionar aos favoritos"),
    );
    expect(response?.metadata).toEqual({
      domain: "favorites",
      state: "destination_unavailable",
    });
    expect(setItem).not.toHaveBeenCalled();
  });

  it("does not query the Morro nearby index or ask for GPS in Itacaré", async () => {
    const geolocation = { getCurrentPosition: vi.fn() };
    const handlers = createAssistantBrowserDomainHandlers({
      currentDestination: () => active,
      geolocation,
    });
    const response = await handlers.nearby?.(request("nearby"));
    expect(response?.metadata).toMatchObject({
      domain: "nearby",
      state: "destination_unavailable",
    });
    expect(geolocation.getCurrentPosition).not.toHaveBeenCalled();
  });
});
