import { describe, expect, it, vi } from "vitest";

import { morroDeSaoPauloDestination } from "../config/destination.js";
import type { ResolvedPublicDestination } from "../runtime/public-destination.js";
import {
  fetchMorroWeather,
  initializeWeatherWidget,
} from "./weather-widget.js";

describe("fetchMorroWeather", () => {
  it("maps current runtime data into the Morro weather contract", async () => {
    const fetchImplementation = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            temperatureCelsius: 28.6,
            temperatureMaxCelsius: 31.2,
            temperatureMinCelsius: 24.4,
            humidityPercent: 78.4,
            windSpeedKph: 17.6,
            rainChancePercent: 42.2,
            weatherCode: 1,
            isDay: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    await expect(fetchMorroWeather(fetchImplementation)).resolves.toEqual({
      temperatureCelsius: 29,
      temperatureMaxCelsius: 31,
      temperatureMinCelsius: 24,
      humidityPercent: 78,
      windSpeedKph: 18,
      rainChancePercent: 42,
      weatherCode: 1,
      isDay: true,
      forecast: [],
    });

    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(fetchImplementation).toHaveBeenCalledWith("/api/weather", {
      headers: { Accept: "application/json" },
    });
  });

  it("maps and caps the provider forecast to the V1 seven-day surface", async () => {
    const forecast = Array.from({ length: 9 }, (_, index) => ({
      date: `2026-09-${String(12 + index).padStart(2, "0")}`,
      temperatureMaxCelsius: 30.4 + index,
      temperatureMinCelsius: 22.6 + index,
      humidityPercent: 70.4 + index,
      windSpeedKph: 12.7 + index,
      rainChancePercent: 20.3 + index,
      weatherCode: index % 2 === 0 ? 1 : 61,
    }));
    const fetchImplementation = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            temperatureCelsius: 28,
            temperatureMaxCelsius: 31,
            temperatureMinCelsius: 24,
            humidityPercent: 78,
            windSpeedKph: 18,
            rainChancePercent: 42,
            weatherCode: 1,
            isDay: true,
            forecast,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    const result = await fetchMorroWeather(fetchImplementation);
    expect(result.forecast).toHaveLength(7);
    expect(result.forecast?.[0]).toEqual({
      date: "2026-09-12",
      temperatureMaxCelsius: 30,
      temperatureMinCelsius: 23,
      humidityPercent: 70,
      windSpeedKph: 13,
      rainChancePercent: 20,
      weatherCode: 1,
    });
  });

  it("drops malformed or unsafe provider dates before they reach the modal", async () => {
    const fetchImplementation = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            temperatureCelsius: 28,
            temperatureMaxCelsius: 31,
            temperatureMinCelsius: 24,
            humidityPercent: 78,
            windSpeedKph: 18,
            rainChancePercent: 42,
            weatherCode: 1,
            isDay: true,
            forecast: [
              {
                date: '<img src=x onerror="globalThis.__weatherInjected=true">',
                temperatureMaxCelsius: 31,
                temperatureMinCelsius: 24,
                humidityPercent: 78,
                windSpeedKph: 18,
                rainChancePercent: 42,
                weatherCode: 1,
              },
              {
                date: "2026-02-30",
                temperatureMaxCelsius: 31,
                temperatureMinCelsius: 24,
                humidityPercent: 78,
                windSpeedKph: 18,
                rainChancePercent: 42,
                weatherCode: 1,
              },
              {
                date: "2026-09-13",
                temperatureMaxCelsius: 30,
                temperatureMinCelsius: 23,
                humidityPercent: 77,
                windSpeedKph: 17,
                rainChancePercent: 35,
                weatherCode: 2,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    const result = await fetchMorroWeather(fetchImplementation);
    expect(result.forecast).toEqual([
      {
        date: "2026-09-13",
        temperatureMaxCelsius: 30,
        temperatureMinCelsius: 23,
        humidityPercent: 77,
        windSpeedKph: 17,
        rainChancePercent: 35,
        weatherCode: 2,
      },
    ]);
  });

  it("rejects runtime HTTP failures", async () => {
    const fetchImplementation = vi.fn(
      async () => new Response("", { status: 503 }),
    );

    await expect(fetchMorroWeather(fetchImplementation)).rejects.toThrow(
      "HTTP 503",
    );
  });

  it("rejects incomplete runtime data", async () => {
    const fetchImplementation = vi.fn(
      async () =>
        new Response(JSON.stringify({ temperatureCelsius: 28 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    await expect(fetchMorroWeather(fetchImplementation)).rejects.toThrow(
      "incomplete current conditions",
    );
  });
});

describe("weather source isolation", () => {
  it.each([
    ["itacare", "destination-owner", false, "baseline"],
    ["ilheus", "destination-owner", false, "baseline"],
    ["itacare", "static-fallback", false, "baseline"],
    [null, "destination-owner", false, "baseline"],
    ["morro-de-sao-paulo", "destination-owner", false, "baseline"],
    ["morro-de-sao-paulo", "static-fallback", false, "baseline"],
    ["morro-de-sao-paulo", "static-fallback", true, "baseline"],
    ["itacare", "destination-owner", false, "state-only status"],
    ["morro-de-sao-paulo", "destination-owner", false, "state-only late"],
    ["morro-de-sao-paulo", "destination-owner", false, "state-only valid"],
  ] as const)(
    "only renders a verified, current Morro reading (%s, %s, local=%s, %s)",
    async (id, source, localFallback, scenario) => {
      class Widget {
        hidden = false;
        dataset: Record<string, string> = {};
        innerHTML = "";
        textContent = "";
        style = {};
        attributes = new Map<string, string>();
        setAttribute(key: string, value: string) {
          this.attributes.set(key, value);
        }
        removeAttribute(key: string) {
          this.attributes.delete(key);
        }
        addEventListener = vi.fn();
        removeEventListener() {}
        querySelector() {
          return null;
        }
        replaceChildren() {
          this.innerHTML = "";
          this.textContent = "";
        }
      }
      const widget = new Widget();
      const document = {
        getElementById: () => widget,
        documentElement: {
          lang: "pt",
          dataset: {
            destinationId: id,
            destinationSource: source,
          },
        },
      } as unknown as Document;
      const snapshot = id
        ? ({
            source,
            destination: localFallback
              ? morroDeSaoPauloDestination
              : { id, modules: { map: true } },
          } as ResolvedPublicDestination)
        : null;
      let active = snapshot;
      const fetch = vi.fn(async () =>
        Response.json({
          temperatureCelsius: 28,
          temperatureMaxCelsius: 30,
          temperatureMinCelsius: 24,
          humidityPercent: 78,
          windSpeedKph: 18,
          rainChancePercent: 42,
          weatherCode: 1,
          isDay: true,
        }),
      );
      vi.stubGlobal("HTMLElement", Widget);
      let stateChanged: (() => void) | undefined;
      class Observer {
        constructor(
          private readonly notify: (records: MutationRecord[]) => void,
        ) {}
        observe(target: Node, options: MutationObserverInit) {
          if (
            target === document.documentElement &&
            options.attributes &&
            options.attributeFilter?.includes("data-destination-state")
          )
            stateChanged = () => this.notify([]);
        }
        disconnect() {}
      }
      vi.stubGlobal(
        "MutationObserver",
        scenario === "state-only status" ? Observer : undefined,
      );
      let dispose: (() => void) | undefined;
      try {
        dispose = initializeWeatherWidget({
          document,
          currentDestination: () => active,
          fetch,
        });
        if (scenario === "state-only status") {
          expect(widget.textContent).toBe("Sem previsão");
          document.documentElement.dataset.destinationState = "unavailable";
          stateChanged?.();
          expect(fetch).not.toHaveBeenCalled();
          expect(widget.attributes.has("role")).toBe(false);
        } else if (scenario === "state-only valid") {
          await vi.waitFor(() =>
            expect(widget.dataset.weatherState).toBe("ready"),
          );
          expect(widget.innerHTML).toContain("28°C");
          expect(widget.hidden).toBe(false);
          dispose();
        } else if (id === "morro-de-sao-paulo" && !localFallback) {
          expect(fetch).toHaveBeenCalledTimes(1);
          if (scenario === "state-only late")
            document.documentElement.dataset.destinationState = "unavailable";
          else active = null;
          await vi.waitFor(() =>
            expect(widget.dataset.weatherState).toBe("unavailable"),
          );
        } else {
          expect(fetch).not.toHaveBeenCalled();
          if (id && source === "destination-owner") {
            expect(widget.hidden).toBe(false);
            expect(widget.dataset.weatherState).toBe("unavailable");
            expect(widget.textContent).toBe("Sem previsão");
            expect(widget.attributes.get("role")).toBe("status");
            expect(widget.attributes.has("aria-expanded")).toBe(false);
            expect(widget.addEventListener).not.toHaveBeenCalled();
            dispose();
          }
        }
        expect(widget.hidden).toBe(true);
        expect(widget.textContent).toBe("");
        expect(widget.innerHTML).toBe("");
      } finally {
        dispose?.();
        vi.unstubAllGlobals();
      }
    },
  );
});
