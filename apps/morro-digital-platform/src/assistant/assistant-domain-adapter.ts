import {
  sameAssistantProfilePlace,
  createAssistantDomainHandlers,
  createAssistantUserProfileManager,
  type AssistantContextManagerOptions,
  type AssistantDialogIntentHandler,
  type AssistantDialogResponse,
  type AssistantProfileStorage,
} from "@touristic/assistant";
import { morroV1SearchCatalog, normalizeSearchText } from "@touristic/search";
import { morroDeSaoPauloDestination } from "../config/destination.js";
import { fetchMorroWeather } from "../weather/weather-widget.js";
import { createAssistantSearchHandler } from "./assistant-search-adapter.js";
import {
  createPublishedAssistantLookup,
  photosForPublishedAssistantPlace,
  searchPublishedAssistantPlaces,
} from "./assistant-published-destination-adapter.js";
import { resolveAssistantNearby } from "./assistant-nearby-adapter.js";
import {
  askPlaceCopy,
  favoritesCopy,
  formatPlaceDetailsCopy,
  helpResponse,
  hoursCopy,
  locationCopy,
  moreInfoUnavailable,
  photosCopy,
  placeDetailsOptions,
  priceCopy,
  type AssistantDomainLanguage,
} from "./assistant-domain-copy.js";
import { resolveAssistantCanonicalPhotos } from "./assistant-canonical-photo-adapter.js";
import {
  fetchAssistantPlaceDetails,
  fetchPublishedAssistantPlaceDetails,
} from "./assistant-place-details-adapter.js";
import { resolveAssistantV1Photos } from "./assistant-v1-photo-catalog.js";
import {
  assistantWeatherFallback,
  unavailableTideCopy,
  formatAssistantWeather,
  type AssistantWeatherLanguage,
} from "./assistant-weather-copy.js";

export interface AssistantGeolocationPort {
  getCurrentPosition(
    success: PositionCallback,
    error?: PositionErrorCallback | null,
    options?: PositionOptions,
  ): void;
}

type AssistantProfileManager = ReturnType<
  typeof createAssistantUserProfileManager
>;

type FavoriteOperation = "add" | "remove";

export interface AssistantBrowserDomainAdapterOptions {
  readonly currentDestination?: AssistantContextManagerOptions["currentDestination"];
  readonly storage?: AssistantProfileStorage;
  readonly profile?: AssistantProfileManager;
  readonly geolocation?: AssistantGeolocationPort;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly isCurrent?: () => boolean;
  readonly mapboxAccessToken?: string;
}

export function activeMorroDestination(
  resolve: AssistantContextManagerOptions["currentDestination"],
) {
  try {
    const active = resolve?.();
    return active &&
      (active.source === "destination-owner" ||
        active.source === "static-fallback") &&
      active.destination?.id === "morro-de-sao-paulo" &&
      active.destination.modules?.assistant === true
      ? active
      : null;
  } catch {
    return null;
  }
}

export function unavailableLocalInformation(
  language: AssistantWeatherLanguage,
  domain:
    | "price"
    | "weather"
    | "practical_tips"
    | "recommendation"
    | "category"
    | "category_filtered"
    | "compare"
    | "transport"
    | "accessibility"
    | "search"
    | "photos"
    | "nearby"
    | "favorites",
): AssistantDialogResponse {
  const text = {
    pt: "Não tenho informações locais verificadas para este destino.",
    en: "I don't have verified local information for this destination.",
    es: "No tengo información local verificada para este destino.",
    he: "אין לי מידע מקומי מאומת עבור היעד הזה.",
  };
  return {
    text: text[language],
    metadata: { domain, state: "destination_unavailable" },
  };
}

async function getWeather(
  fetchImplementation: typeof globalThis.fetch,
  language: AssistantWeatherLanguage,
): Promise<AssistantDialogResponse> {
  try {
    const reading = await fetchMorroWeather(fetchImplementation);
    const copy = formatAssistantWeather(reading, language);
    return {
      text: copy.text,
      options: [...copy.options],
      metadata: {
        domain: "weather",
        state: "resolved",
        language,
        temperatureCelsius: reading.temperatureCelsius,
        temperatureMaxCelsius: reading.temperatureMaxCelsius,
        temperatureMinCelsius: reading.temperatureMinCelsius,
        humidityPercent: reading.humidityPercent,
        windSpeedKph: reading.windSpeedKph,
        rainChancePercent: reading.rainChancePercent,
        weatherCode: reading.weatherCode,
        isDay: reading.isDay,
      },
    };
  } catch {
    const copy = assistantWeatherFallback(language);
    return {
      text: copy.text,
      options: [...copy.options],
      metadata: { domain: "weather", state: "generic_fallback", language },
    };
  }
}

function getCurrentLocation(
  language: AssistantDomainLanguage,
  geolocation?: AssistantGeolocationPort,
): Promise<AssistantDialogResponse> {
  const copy = locationCopy(language);
  if (!geolocation) {
    return Promise.resolve({
      text: copy.unavailable,
      metadata: { domain: "my_location", state: "unavailable" },
    });
  }
  return new Promise((resolve) => {
    geolocation.getCurrentPosition(
      (position) =>
        resolve({
          text: copy.resolved,
          metadata: {
            domain: "my_location",
            state: "resolved",
            location: {
              lat: position.coords.latitude,
              lon: position.coords.longitude,
              accuracy: position.coords.accuracy,
            },
          },
        }),
      () =>
        resolve({
          text: copy.failed,
          metadata: { domain: "my_location", state: "denied_or_failed" },
        }),
      { enableHighAccuracy: true, maximumAge: 15_000, timeout: 10_000 },
    );
  });
}

function scopedPublishedRead(
  options: AssistantBrowserDomainAdapterOptions,
  request: Parameters<AssistantDialogIntentHandler>[0],
) {
  const language = request.intent.entities.language ?? "pt";
  return createPublishedAssistantLookup({
    ...options,
    isCurrent: () =>
      (options.isCurrent?.() ?? true) &&
      (request.intent.entities.language ?? "pt") === language,
  });
}

// These two adapters still read the Morro-only canonical/V1 catalogs.
// Require a verified snapshot, not the local singleton synthesized on failure.
function scopedMorroRead(
  options: AssistantBrowserDomainAdapterOptions,
  request: Parameters<AssistantDialogIntentHandler>[0],
) {
  const active = activeMorroDestination(options.currentDestination);
  const source = active?.source;
  const language = request.intent.entities.language ?? "pt";
  let invalidated =
    !active ||
    (source === "static-fallback" &&
      active.destination === morroDeSaoPauloDestination);
  const current = () => {
    if (
      options.signal?.aborted ||
      (options.isCurrent && !options.isCurrent()) ||
      (request.intent.entities.language ?? "pt") !== language ||
      activeMorroDestination(options.currentDestination) !== active ||
      active?.source !== source
    ) {
      invalidated = true;
    }
    return !invalidated;
  };
  const guardedFetch: typeof globalThis.fetch = async (input, init) => {
    if (!current()) throw new Error("destination_unavailable");
    const response = await (options.fetch ?? globalThis.fetch)(
      input,
      options.signal && !init?.signal
        ? { ...init, signal: options.signal }
        : init,
    ).catch((error: unknown) => {
      current();
      throw error;
    });
    if (!current()) throw new Error("destination_unavailable");
    return response;
  };
  return { current, fetch: guardedFetch };
}

async function getPhotos(
  place: string,
  language: AssistantDomainLanguage,
  lookup: ReturnType<typeof scopedMorroRead>,
): Promise<AssistantDialogResponse> {
  const unavailable = () => unavailableLocalInformation(language, "photos");
  if (!lookup.current()) return unavailable();
  const canonical = await resolveAssistantCanonicalPhotos(
    place,
    lookup.fetch,
    language,
  );
  if (!lookup.current()) return unavailable();
  if (canonical) {
    return {
      text: photosCopy(
        language,
        "resolved",
        canonical.place,
        canonical.images.length,
      ),
      metadata: {
        domain: "photos",
        state: "resolved",
        source: "canonical",
        place: canonical.place,
        placeId: canonical.placeId,
        images: [...canonical.images],
        presentation: "carousel",
      },
    };
  }

  const photoSet = resolveAssistantV1Photos(place);
  if (!photoSet)
    return {
      text: photosCopy(language, "unavailable", place),
      metadata: { domain: "photos", state: "unavailable", place },
    };
  const firstImage = photoSet.images[0];
  if (!firstImage)
    return {
      text: photosCopy(language, "unavailable", photoSet.place),
      metadata: {
        domain: "photos",
        state: "unavailable",
        place: photoSet.place,
      },
    };
  try {
    const probe = await lookup.fetch(firstImage, { method: "HEAD" });
    if (!lookup.current()) return unavailable();
    if (!probe.ok) throw new Error("photo_asset_unavailable");
  } catch {
    if (!lookup.current()) return unavailable();
    return {
      text: photosCopy(language, "asset_source_pending", photoSet.place),
      metadata: {
        domain: "photos",
        state: "asset_source_pending",
        place: photoSet.place,
        images: [...photoSet.images],
      },
    };
  }
  return {
    text: photosCopy(
      language,
      "resolved",
      photoSet.place,
      photoSet.images.length,
    ),
    metadata: {
      domain: "photos",
      state: "resolved",
      place: photoSet.place,
      images: [...photoSet.images],
      presentation: "carousel",
    },
  };
}

function scopedDetails(options: AssistantBrowserDomainAdapterOptions) {
  const active = activeMorroDestination(options.currentDestination);
  const current = () =>
    !!active &&
    !options.signal?.aborted &&
    activeMorroDestination(options.currentDestination) === active;
  return {
    current,
    read: (place: string, language: AssistantDomainLanguage) =>
      current()
        ? fetchAssistantPlaceDetails(place, {
            currentDestination: () => (current() ? active : null),
            language,
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.mapboxAccessToken
              ? { accessToken: options.mapboxAccessToken }
              : {}),
            ...(options.fetch ? { fetch: options.fetch } : {}),
          })
        : null,
  };
}

async function readScopedAssistantDetails(
  place: string,
  request: Parameters<AssistantDialogIntentHandler>[0],
  options: AssistantBrowserDomainAdapterOptions,
) {
  const language = request.intent.entities.language ?? "pt";
  const published = scopedPublishedRead(options, request);
  if (published) {
    const details = await fetchPublishedAssistantPlaceDetails(
      published,
      place,
      language,
    );
    return published.current() ? details : null;
  }
  const lookup = scopedDetails(options);
  const result = await lookup.read(place, language);
  return lookup.current() ? result : null;
}

const publishedScheduleNotice: Readonly<
  Record<AssistantDomainLanguage, string>
> = {
  pt: "Com base no horário publicado; confirme com o local.",
  en: "Based on the published schedule; please confirm with the place.",
  es: "Según el horario publicado; confirma con el lugar.",
  he: "לפי השעות שפורסמו; מומלץ לוודא מול המקום.",
};

async function getPlaceDetails(
  place: string,
  request: Parameters<AssistantDialogIntentHandler>[0],
  options: AssistantBrowserDomainAdapterOptions,
): Promise<AssistantDialogResponse> {
  const language = request.intent.entities.language ?? "pt";
  const morro = activeMorroDestination(options.currentDestination);
  const details = await readScopedAssistantDetails(place, request, options);
  if (
    !details ||
    (details.destinationId &&
      !details.address &&
      !details.description &&
      !details.phone &&
      !details.website &&
      details.openNow === null)
  )
    return {
      text: moreInfoUnavailable(language, place),
      options:
        morro && activeMorroDestination(options.currentDestination) === morro
          ? [...placeDetailsOptions(language)]
          : placeDetailsOptions(language).slice(1),
      metadata: { domain: "more_info", state: "unavailable", place },
    };
  return {
    text: [
      formatPlaceDetailsCopy(language, details),
      details.description,
      details.destinationId && details.openNow !== null
        ? publishedScheduleNotice[language]
        : null,
    ]
      .filter(Boolean)
      .join(" · "),
    // The first option is free-text navigation, not yet released for new destinations.
    options: details.destinationId
      ? placeDetailsOptions(language).slice(1)
      : [...placeDetailsOptions(language)],
    metadata: {
      domain: "more_info",
      state: "resolved",
      place: details.name,
      details,
    },
  };
}

async function getPlaceHours(
  place: string,
  request: Parameters<AssistantDialogIntentHandler>[0],
  options: AssistantBrowserDomainAdapterOptions,
): Promise<AssistantDialogResponse> {
  const language = request.intent.entities.language ?? "pt";
  const details = await readScopedAssistantDetails(place, request, options);
  if (!details || details.openNow === null)
    return {
      text: hoursCopy(language, place, null),
      metadata: { domain: "hours", state: "unavailable", place },
    };
  return {
    text: details.destinationId
      ? `${hoursCopy(language, details.name, details.openNow)} ${publishedScheduleNotice[language]}`
      : hoursCopy(language, details.name, details.openNow),
    options: details.destinationId
      ? placeDetailsOptions(language).slice(1)
      : [...placeDetailsOptions(language)],
    metadata: {
      domain: "hours",
      state: "resolved",
      place: details.name,
      openNow: details.openNow,
    },
  };
}

function conversationResponse(
  language: AssistantDomainLanguage,
  kind: "greeting" | "thanks" | "confirm" | "deny",
): AssistantDialogResponse {
  const text = {
    pt: {
      greeting:
        "Olá! Posso te ajudar a explorar Morro de São Paulo. O que você quer descobrir?",
      thanks:
        "Por nada! Se quiser, posso continuar te ajudando com lugares, clima, fotos ou rotas.",
      confirm: "Certo. Como posso continuar te ajudando?",
      deny: "Tudo bem. O que você gostaria de fazer agora?",
    },
    en: {
      greeting:
        "Hi! I can help you explore Morro de São Paulo. What would you like to discover?",
      thanks:
        "You're welcome! I can keep helping with places, weather, photos or routes.",
      confirm: "Sure. How can I keep helping?",
      deny: "No problem. What would you like to do now?",
    },
    es: {
      greeting:
        "¡Hola! Puedo ayudarte a explorar Morro de São Paulo. ¿Qué quieres descubrir?",
      thanks:
        "¡De nada! Puedo seguir ayudándote con lugares, clima, fotos o rutas.",
      confirm: "Perfecto. ¿Cómo puedo seguir ayudándote?",
      deny: "Está bien. ¿Qué te gustaría hacer ahora?",
    },
    he: {
      greeting:
        "שלום! אני יכול לעזור לך לחקור את מורו דה סאו פאולו. מה תרצה לגלות?",
      thanks:
        "בשמחה! אני יכול להמשיך לעזור עם מקומות, מזג אוויר, תמונות או מסלולים.",
      confirm: "בסדר. איך אוכל להמשיך לעזור?",
      deny: "אין בעיה. מה תרצה לעשות עכשיו?",
    },
  } as const;
  const help = helpResponse(language);
  return {
    text: text[language][kind],
    options: [...help.options],
    metadata: { domain: "conversation", state: kind },
  };
}

function favoriteOperationFromInput(input: string): FavoriteOperation | null {
  const normalized = normalizeSearchText(input);
  if (
    /(remover|retirar|tirar|excluir|remove|delete|quitar|eliminar|הסר)/u.test(
      normalized,
    )
  ) {
    return "remove";
  }
  if (
    /(adicionar|adicione|favoritar|salvar|guardar|add|save|agregar|anadir|הוסף|שמור)/u.test(
      normalized,
    )
  ) {
    return "add";
  }
  return null;
}

function pendingFavoriteOperation(
  awaiting: Record<string, unknown> | null,
): FavoriteOperation | null {
  if (awaiting?.type !== "awaiting_place" || awaiting.intent !== "favorites") {
    return null;
  }
  return awaiting.operation === "add" || awaiting.operation === "remove"
    ? awaiting.operation
    : null;
}

function canonicalFavoritePlace(value: string): string {
  const normalized = normalizeSearchText(value);
  return (
    morroV1SearchCatalog.find(
      (place) => normalizeSearchText(place.name) === normalized,
    )?.name ?? value.trim()
  );
}

function favoriteMutationText(
  language: AssistantDomainLanguage,
  state: "ask_add" | "ask_remove" | "added" | "removed" | "already" | "missing",
  place?: string,
): string {
  const copy = {
    pt: {
      ask_add: "Qual local você quer adicionar aos favoritos?",
      ask_remove: "Qual local você quer remover dos favoritos?",
      added: `Salvei ${place ?? "esse local"} nos favoritos.`,
      removed: `Removi ${place ?? "esse local"} dos favoritos.`,
      already: `${place ?? "Esse local"} já está nos seus favoritos.`,
      missing: `${place ?? "Esse local"} não está nos seus favoritos.`,
    },
    en: {
      ask_add: "Which place would you like to add to favorites?",
      ask_remove: "Which place would you like to remove from favorites?",
      added: `I saved ${place ?? "that place"} to your favorites.`,
      removed: `I removed ${place ?? "that place"} from your favorites.`,
      already: `${place ?? "That place"} is already in your favorites.`,
      missing: `${place ?? "That place"} is not in your favorites.`,
    },
    es: {
      ask_add: "¿Qué lugar quieres añadir a favoritos?",
      ask_remove: "¿Qué lugar quieres eliminar de favoritos?",
      added: `Guardé ${place ?? "ese lugar"} en tus favoritos.`,
      removed: `Eliminé ${place ?? "ese lugar"} de tus favoritos.`,
      already: `${place ?? "Ese lugar"} ya está en tus favoritos.`,
      missing: `${place ?? "Ese lugar"} no está en tus favoritos.`,
    },
    he: {
      ask_add: "איזה מקום תרצה להוסיף למועדפים?",
      ask_remove: "איזה מקום תרצה להסיר מהמועדפים?",
      added: `שמרתי את ${place ?? "המקום הזה"} במועדפים שלך.`,
      removed: `הסרתי את ${place ?? "המקום הזה"} מהמועדפים שלך.`,
      already: `${place ?? "המקום הזה"} כבר נמצא במועדפים שלך.`,
      missing: `${place ?? "המקום הזה"} לא נמצא במועדפים שלך.`,
    },
  } as const;
  return copy[language][state];
}

export function createAssistantBrowserDomainHandlers(
  options: AssistantBrowserDomainAdapterOptions = {},
): Partial<Record<string, AssistantDialogIntentHandler>> {
  const profile =
    options.profile ??
    createAssistantUserProfileManager(
      options.storage ? { storage: options.storage } : {},
    );
  const fetchImplementation = options.fetch ?? globalThis.fetch;

  const domainHandlers = createAssistantDomainHandlers({
    copy: {
      askPlace: (intent, request) => ({
        text: askPlaceCopy(
          request.intent.entities.language ?? "pt",
          intent === "open_now" ? "hours" : intent,
        ),
        metadata: { domain: intent, state: "awaiting_place" },
      }),
    },
    ports: {
      weather: async (request) => {
        const { language = "pt", weatherTopic } = request.intent.entities;
        const active = activeMorroDestination(options.currentDestination);
        if (!active) return unavailableLocalInformation(language, "weather");
        if (weatherTopic === "tide") {
          return {
            text: unavailableTideCopy[language],
            metadata: {
              domain: "weather",
              state: "tide_unavailable",
              language,
            },
          };
        }
        const response = await getWeather(fetchImplementation, language);
        return activeMorroDestination(options.currentDestination) === active
          ? response
          : unavailableLocalInformation(language, "weather");
      },
      myLocation: (request) =>
        getCurrentLocation(
          request.intent.entities.language ?? "pt",
          options.geolocation,
        ),
      photos: async (place, request) => {
        const language = request.intent.entities.language ?? "pt";
        const published = scopedPublishedRead(options, request);
        if (published) {
          return (
            (await photosForPublishedAssistantPlace(
              published,
              place,
              language,
            )) ?? unavailableLocalInformation(language, "photos")
          );
        }
        return getPhotos(place, language, scopedMorroRead(options, request));
      },
      price: (place, request) => {
        const language = request.intent.entities.language ?? "pt";
        if (!activeMorroDestination(options.currentDestination))
          return unavailableLocalInformation(language, "price");
        return {
          text: priceCopy(language, place),
          options: [...placeDetailsOptions(language)],
          metadata: { domain: "price", state: "v1_guidance", place },
        };
      },
      hours: (place, request) => getPlaceHours(place, request, options),
      moreInfo: (place, request) => getPlaceDetails(place, request, options),
      nearby: (request) => {
        // Without a destination resolver only the category prompt is local.
        if (
          !options.currentDestination &&
          !(request.intent.entities.category ?? request.context.lastCategory)
        )
          return resolveAssistantNearby(request);
        // The nearby adapter is still the old Morro index. Do not use it in
        // another destination or request GPS for an unsupported journey.
        if (!activeMorroDestination(options.currentDestination))
          return unavailableLocalInformation(
            request.intent.entities.language ?? "pt",
            "nearby",
          );
        return resolveAssistantNearby(request, options.geolocation);
      },
      favorites: (request) => {
        const language = request.intent.entities.language ?? "pt";
        const operation =
          favoriteOperationFromInput(request.input) ??
          pendingFavoriteOperation(request.context.awaiting);
        const rawPlace =
          request.intent.entities.place ?? request.context.lastPlace;

        // Outside Morro only the canonical place action can mutate a favorite.
        if (
          operation &&
          options.currentDestination &&
          !activeMorroDestination(options.currentDestination)
        )
          return unavailableLocalInformation(language, "favorites");

        if (operation && !rawPlace) {
          return {
            text: favoriteMutationText(
              language,
              operation === "add" ? "ask_add" : "ask_remove",
            ),
            metadata: {
              domain: "favorites",
              state: "awaiting_place",
              operation,
            },
          };
        }

        if (operation && rawPlace) {
          const place = canonicalFavoritePlace(rawPlace);
          const favorites = profile.getFavoritePlaces();
          const matches = favorites.filter(
            (favorite) =>
              normalizeSearchText(favorite.name) === normalizeSearchText(place),
          );

          // A name-only command cannot choose between canonical homonyms.
          if (matches.length > 1) {
            return {
              text: favoriteMutationText(language, "ask_remove"),
              metadata: {
                domain: "favorites",
                state: "awaiting_place",
                operation,
              },
            };
          }
          const existing = matches[0];

          if (operation === "add" && existing) {
            return {
              text: favoriteMutationText(language, "already", existing.name),
              metadata: {
                domain: "favorites",
                state: "already_saved",
                place: existing.name,
                count: favorites.length,
              },
            };
          }
          if (operation === "remove" && !existing) {
            return {
              text: favoriteMutationText(language, "missing", place),
              metadata: {
                domain: "favorites",
                state: "not_found",
                place,
                count: favorites.length,
              },
            };
          }

          const target = existing ?? { name: place };
          const next = existing
            ? favorites.filter(
                (item) => !sameAssistantProfilePlace(item, target),
              )
            : [...favorites, { name: place, savedAt: Date.now() }];
          let persisted = false;
          try {
            persisted =
              !!options.storage &&
              profile.persistFavorites(target, next, options.storage);
          } catch {
            // Storage can deny the write or its verification read.
          }
          if (!persisted)
            return {
              text: favoriteMutationText(
                language,
                operation === "add" ? "ask_add" : "ask_remove",
              ),
              metadata: {
                domain: "favorites",
                state: "awaiting_place",
                operation,
              },
            };
          if (!existing) {
            return {
              text: favoriteMutationText(language, "added", place),
              options: [{ label: place, value: place }],
              metadata: {
                domain: "favorites",
                state: "added",
                place,
                count: profile.getFavoritePlaces().length,
              },
            };
          }

          return {
            text: favoriteMutationText(language, "removed", existing.name),
            metadata: {
              domain: "favorites",
              state: "removed",
              place: existing.name,
              count: profile.getFavoritePlaces().length,
            },
          };
        }

        const favorites = profile.getFavoritePlaces();
        return {
          text: favoritesCopy(
            language,
            favorites.map((place) => place.name),
          ),
          ...(favorites.length > 0
            ? {
                options: favorites.map((place) => ({
                  label: place.name,
                  value: place.name,
                })),
              }
            : {}),
          metadata: { domain: "favorites", count: favorites.length },
        };
      },
      help: (request) => {
        const copy = helpResponse(request.intent.entities.language ?? "pt");
        return {
          text: copy.text,
          options: [...copy.options],
          metadata: { domain: "help" },
        };
      },
    },
  });

  const conversational =
    (
      kind: "greeting" | "thanks" | "confirm" | "deny",
    ): AssistantDialogIntentHandler =>
    (request) =>
      conversationResponse(request.intent.entities.language ?? "pt", kind);

  return {
    ...domainHandlers,
    greeting: conversational("greeting"),
    thanks: conversational("thanks"),
    confirm: conversational("confirm"),
    deny: conversational("deny"),
    place_search: async (request) => {
      const language = request.intent.entities.language ?? "pt";
      const published = scopedPublishedRead(options, request);
      const unavailable = () => unavailableLocalInformation(language, "search");
      if (published) {
        return (
          (await searchPublishedAssistantPlaces(
            published,
            request.intent.entities.searchQuery ?? request.input,
            language,
          )) ?? unavailable()
        );
      }
      const lookup = scopedMorroRead(options, request);
      if (!lookup.current()) return unavailable();
      const search = createAssistantSearchHandler({
        fetch: lookup.fetch,
        ...(options.mapboxAccessToken
          ? { mapboxAccessToken: options.mapboxAccessToken }
          : {}),
      });
      const response = await search(request);
      return lookup.current() ? response : unavailable();
    },
  };
}
