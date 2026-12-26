import { morroDeSaoPauloDestination } from "../config/destination.js";
import type { ResolvedPublicDestination } from "../runtime/public-destination.js";
import { openWeatherForecastModal } from "./weather-forecast-modal.js";
import {
  getWeatherPresentationCopy,
  weatherPresentationLocale,
  type WeatherLocale,
} from "./weather-i18n.js";

export interface WeatherForecastDay {
  readonly date: string;
  readonly temperatureMaxCelsius: number;
  readonly temperatureMinCelsius: number;
  readonly humidityPercent: number;
  readonly windSpeedKph: number;
  readonly rainChancePercent: number;
  readonly weatherCode: number;
}

export interface WeatherReading {
  readonly temperatureCelsius: number;
  readonly temperatureMaxCelsius: number;
  readonly temperatureMinCelsius: number;
  readonly humidityPercent: number;
  readonly windSpeedKph: number;
  readonly rainChancePercent: number;
  readonly weatherCode: number;
  readonly isDay: boolean;
  readonly forecast?: readonly WeatherForecastDay[];
}

export interface WeatherWidgetOptions {
  readonly document: Document;
  readonly currentDestination?: () => ResolvedPublicDestination | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly refreshIntervalMs?: number;
}

const DEFAULT_REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const WEATHER_ENDPOINT = "/api/weather";
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

function weatherEmoji(weatherCode: number, isDay: boolean): string {
  if (weatherCode === 0) return isDay ? "☀️" : "🌙";
  if ([1, 2].includes(weatherCode)) return isDay ? "🌤️" : "☁️";
  if (weatherCode === 3) return "☁️";
  if ([45, 48].includes(weatherCode)) return "🌫️";
  if ([51, 53, 55, 56, 57].includes(weatherCode)) return "🌦️";
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(weatherCode)) return "🌧️";
  if ([71, 73, 75, 77, 85, 86].includes(weatherCode)) return "🌨️";
  if ([95, 96, 99].includes(weatherCode)) return "⛈️";
  return isDay ? "☀️" : "🌙";
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function normalizeForecastDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return undefined;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return undefined;
  }

  return value;
}

function parseForecast(payload: unknown): readonly WeatherForecastDay[] {
  if (!Array.isArray(payload)) return Object.freeze([]);

  const forecast = payload.flatMap<WeatherForecastDay>((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const date = normalizeForecastDate(Reflect.get(candidate, "date"));
    const temperatureMax = readFiniteNumber(
      Reflect.get(candidate, "temperatureMaxCelsius"),
    );
    const temperatureMin = readFiniteNumber(
      Reflect.get(candidate, "temperatureMinCelsius"),
    );
    const humidity = readFiniteNumber(
      Reflect.get(candidate, "humidityPercent"),
    );
    const windSpeed = readFiniteNumber(Reflect.get(candidate, "windSpeedKph"));
    const rainChance = readFiniteNumber(
      Reflect.get(candidate, "rainChancePercent"),
    );
    const weatherCode = readFiniteNumber(Reflect.get(candidate, "weatherCode"));
    if (
      !date ||
      temperatureMax === undefined ||
      temperatureMin === undefined ||
      humidity === undefined ||
      windSpeed === undefined ||
      rainChance === undefined ||
      weatherCode === undefined
    ) {
      return [];
    }
    return [
      Object.freeze({
        date,
        temperatureMaxCelsius: Math.round(temperatureMax),
        temperatureMinCelsius: Math.round(temperatureMin),
        humidityPercent: Math.round(humidity),
        windSpeedKph: Math.round(windSpeed),
        rainChancePercent: Math.round(rainChance),
        weatherCode,
      }),
    ];
  });

  return Object.freeze(forecast.slice(0, 7));
}

function parseWeatherPayload(payload: unknown): WeatherReading {
  if (!payload || typeof payload !== "object") {
    throw new Error("Weather runtime returned an invalid payload.");
  }

  const temperature: unknown = Reflect.get(payload, "temperatureCelsius");
  const temperatureMax: unknown = Reflect.get(payload, "temperatureMaxCelsius");
  const temperatureMin: unknown = Reflect.get(payload, "temperatureMinCelsius");
  const humidity: unknown = Reflect.get(payload, "humidityPercent");
  const windSpeed: unknown = Reflect.get(payload, "windSpeedKph");
  const rainChance: unknown = Reflect.get(payload, "rainChancePercent");
  const weatherCode: unknown = Reflect.get(payload, "weatherCode");
  const isDay: unknown = Reflect.get(payload, "isDay");

  if (
    typeof temperature !== "number" ||
    !Number.isFinite(temperature) ||
    typeof temperatureMax !== "number" ||
    !Number.isFinite(temperatureMax) ||
    typeof temperatureMin !== "number" ||
    !Number.isFinite(temperatureMin) ||
    typeof humidity !== "number" ||
    !Number.isFinite(humidity) ||
    typeof windSpeed !== "number" ||
    !Number.isFinite(windSpeed) ||
    typeof rainChance !== "number" ||
    !Number.isFinite(rainChance) ||
    typeof weatherCode !== "number" ||
    !Number.isFinite(weatherCode) ||
    typeof isDay !== "boolean"
  ) {
    throw new Error("Weather runtime returned incomplete current conditions.");
  }

  return Object.freeze({
    temperatureCelsius: Math.round(temperature),
    temperatureMaxCelsius: Math.round(temperatureMax),
    temperatureMinCelsius: Math.round(temperatureMin),
    humidityPercent: Math.round(humidity),
    windSpeedKph: Math.round(windSpeed),
    rainChancePercent: Math.round(rainChance),
    weatherCode,
    isDay,
    forecast: parseForecast(Reflect.get(payload, "forecast")),
  });
}

export async function fetchMorroWeather(
  fetchImplementation: typeof globalThis.fetch,
): Promise<WeatherReading> {
  const response = await fetchImplementation(WEATHER_ENDPOINT, {
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(
      `Weather runtime request failed with HTTP ${response.status}.`,
    );
  }

  return parseWeatherPayload(await response.json());
}

function renderReading(
  widget: HTMLElement,
  reading: WeatherReading,
  locale: WeatherLocale,
): void {
  const copy = getWeatherPresentationCopy(locale);
  widget.innerHTML = `
    <div class="weather-compact-main md-weather-control-content">
      <div class="weather-emoji" aria-hidden="true">${weatherEmoji(reading.weatherCode, reading.isDay)}</div>
      <span class="weather-temp">${reading.temperatureCelsius}°C</span>
      <div class="weather-compact-footer">
        <span class="click-here-text">${copy.clickHere}</span>
      </div>
    </div>
  `;
  widget.dataset.weatherState = "ready";
  widget.removeAttribute("aria-busy");
}

function renderError(widget: HTMLElement, locale: WeatherLocale): void {
  const copy = getWeatherPresentationCopy(locale);
  widget.innerHTML = `<div class="weather-error">${copy.updateError}</div>`;
  widget.dataset.weatherState = "error";
  widget.removeAttribute("aria-busy");
}

export function initializeWeatherWidget({
  document,
  currentDestination,
  fetch: fetchImplementation = globalThis.fetch,
  refreshIntervalMs = DEFAULT_REFRESH_INTERVAL_MS,
}: WeatherWidgetOptions): () => void {
  const widget = document.getElementById("weather-widget");
  if (!(widget instanceof HTMLElement)) return () => undefined;

  widget.hidden = true;
  const resolve = () => {
    try {
      return currentDestination?.() ?? null;
    } catch {
      return null;
    }
  };
  // /api/weather has exactly one verified source. Never reuse it for other destinations.
  const snapshot = resolve();
  const current = () =>
    !!snapshot &&
    resolve() === snapshot &&
    (snapshot.source === "destination-owner" ||
      (snapshot.source === "static-fallback" &&
        snapshot.destination !== morroDeSaoPauloDestination)) &&
    snapshot.destination?.id === "morro-de-sao-paulo" &&
    document.documentElement.dataset.destinationId ===
      snapshot.destination.id &&
    document.documentElement.dataset.destinationSource === snapshot.source;
  if (!current()) {
    widget.replaceChildren();
    widget.dataset.weatherState = "unavailable";
    return () => undefined;
  }
  widget.hidden = false;
  let disposed = false;
  let requestInFlight = false;
  let latestReading: WeatherReading | undefined;
  let activeModal: ReturnType<typeof openWeatherForecastModal> | undefined;

  const currentLocale = (): WeatherLocale =>
    weatherPresentationLocale(document.documentElement.lang);

  const updatePresentation = (): void => {
    const locale = currentLocale();
    const copy = getWeatherPresentationCopy(locale);
    widget.setAttribute("aria-label", copy.widgetOpenLabel);

    if (latestReading && widget.dataset.weatherState === "ready") {
      renderReading(widget, latestReading, locale);
    } else if (widget.dataset.weatherState === "error") {
      renderError(widget, locale);
    } else {
      const visibleError = widget.querySelector<HTMLElement>(".weather-error");
      if (visibleError) visibleError.textContent = copy.updateError;

      const clickHere = widget.querySelector<HTMLElement>(".click-here-text");
      if (clickHere) clickHere.textContent = copy.clickHere;
    }

    activeModal?.updateLocale(locale);
  };

  widget.setAttribute("role", "button");
  widget.tabIndex = 0;
  widget.setAttribute("aria-expanded", "false");
  updatePresentation();

  const openForecast = (): void => {
    if (disposed || !latestReading) return;
    if (!current()) return dispose();
    activeModal?.close();
    activeModal = openWeatherForecastModal({
      document,
      reading: latestReading,
      locale: currentLocale(),
      onClose: () => {
        widget.setAttribute("aria-expanded", "false");
        activeModal = undefined;
      },
    });
    widget.setAttribute("aria-expanded", "true");
  };

  const onWidgetClick = (): void => openForecast();
  const onWidgetKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openForecast();
  };
  widget.addEventListener("click", onWidgetClick);
  widget.addEventListener("keydown", onWidgetKeyDown);

  const MutationObserverConstructor =
    document.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  const languageObserver = MutationObserverConstructor
    ? new MutationObserverConstructor((records) => {
        if (disposed) return;
        if (
          !current() ||
          records.some(
            (record) =>
              record.attributeName !== null &&
              record.attributeName !== "lang" &&
              record.oldValue !==
                document.documentElement.getAttribute(record.attributeName),
          )
        )
          return dispose();
        updatePresentation();
      })
    : undefined;
  languageObserver?.observe(document.documentElement, {
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ["lang", "data-destination-id", "data-destination-source"],
  });

  const refresh = async (): Promise<void> => {
    if (disposed || requestInFlight) return;
    if (!current()) return dispose();
    requestInFlight = true;
    widget.dataset.weatherState = "loading";
    widget.setAttribute("aria-busy", "true");

    try {
      const reading = await fetchMorroWeather(fetchImplementation);
      if (!current()) return dispose();
      if (!disposed) {
        latestReading = reading;
        renderReading(widget, reading, currentLocale());
      }
    } catch {
      if (!current()) return dispose();
      if (!disposed) renderError(widget, currentLocale());
    } finally {
      requestInFlight = false;
    }
  };

  const intervalId = globalThis.setInterval(
    () => void refresh(),
    refreshIntervalMs,
  );

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    latestReading = undefined;
    widget.hidden = true;
    widget.replaceChildren();
    widget.dataset.weatherState = "unavailable";
    widget.removeAttribute("aria-busy");
    languageObserver?.disconnect();
    activeModal?.close();
    activeModal = undefined;
    widget.removeEventListener("click", onWidgetClick);
    widget.removeEventListener("keydown", onWidgetKeyDown);
    globalThis.clearInterval(intervalId);
  };
  void refresh();
  return dispose;
}
