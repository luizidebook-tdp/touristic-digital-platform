import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ASSISTANT_CONTEXT_MAX_HISTORY,
  ASSISTANT_CONTEXT_SESSION_TTL_MS,
  ASSISTANT_CONTEXT_STORAGE_KEY,
  createAssistantContextManager,
} from "./context-manager.js";

function owner(id: string, assistant = true) {
  return {
    source: "destination-owner" as const,
    destination: { id, modules: { assistant } },
  };
}
const morro = owner("morro-de-sao-paulo");
const currentDestination = () => morro;

const morroKey = ASSISTANT_CONTEXT_STORAGE_KEY + ":" + morro.destination.id;
function createMemoryStorage(seed?: string) {
  const values = new Map<string, string>();
  if (seed !== undefined) values.set(morroKey, seed);

  return {
    values,
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      values.delete(key);
    }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("assistant V1 context manager", () => {
  it("returns deep copies so callers cannot mutate internal context", () => {
    const manager = createAssistantContextManager({ currentDestination });
    manager.setPreference("favorites", ["Forte"]);

    const snapshot = manager.getContext();
    (snapshot.preferences.favorites as string[]).push("Farol");

    expect(manager.getPreference("favorites")).toEqual(["Forte"]);
  });

  it("debounces persistence and stores the latest context", async () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage();
    const manager = createAssistantContextManager({
      currentDestination,
      storage,
    });

    manager.updateContext({ lastPlace: "Forte" });
    manager.updateContext({ lastCategory: "attractions" });
    expect(storage.setItem).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(299);
    expect(storage.setItem).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.values.get(morroKey) ?? "{}")).toMatchObject({
      lastPlace: "Forte",
      lastCategory: "attractions",
    });
  });

  it("migrates legacy schema fields to V3 runtime context", () => {
    const storage = createMemoryStorage(
      JSON.stringify({
        destinationId: morro.destination.id,
        _version: 1,
        sessionStart: 10_000,
        preferences: { language: "pt" },
      }),
    );
    const manager = createAssistantContextManager({
      currentDestination,
      storage,
      now: () => 10_100,
    });

    expect(manager.getContext()).toMatchObject({
      _version: 3,
      lastModifiers: [],
      userLocation: null,
      pendingRoute: null,
      selectedDestination: null,
      locationTracking: false,
      hasSharedLocation: false,
      lastPlaceHours: null,
      activeTour: null,
      navigationState: {
        active: false,
        destination: null,
        phase: "idle",
      },
      preferences: { language: "pt" },
    });
  });

  it("normalizes persisted tour and navigation runtime context before reuse", () => {
    const storage = createMemoryStorage(
      JSON.stringify({
        destinationId: morro.destination.id,
        _version: 3,
        sessionStart: 10_000,
        activeTour: {
          tourId: "trilha-gamboa",
          stage: "stop",
          currentStopIndex: 2,
          totalStops: 5,
        },
        navigationState: {
          active: true,
          destination: " Segunda Praia ",
          phase: "active",
        },
      }),
    );
    const manager = createAssistantContextManager({
      currentDestination,
      storage,
      now: () => 10_100,
    });

    expect(manager.getContext()).toMatchObject({
      activeTour: {
        tourId: "trilha-gamboa",
        stage: "stop",
        currentStopIndex: 2,
        totalStops: 5,
      },
      navigationState: {
        active: true,
        destination: "Segunda Praia",
        phase: "active",
      },
    });

    storage.values.set(
      morroKey,
      JSON.stringify({
        destinationId: morro.destination.id,
        _version: 3,
        sessionStart: 10_000,
        activeTour: {
          tourId: "corrupt",
          stage: "stop",
          currentStopIndex: 8,
          totalStops: 2,
        },
        navigationState: {
          active: true,
          destination: "Forte",
          phase: "ended",
        },
      }),
    );
    const recovered = createAssistantContextManager({
      currentDestination,
      storage,
      now: () => 10_100,
    });

    expect(recovered.getContext()).toMatchObject({
      activeTour: null,
      navigationState: {
        active: false,
        destination: "Forte",
        phase: "ended",
      },
    });
  });

  it("expires volatile session state after four hours while preserving preferences", () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage(
      JSON.stringify({
        destinationId: morro.destination.id,
        _version: 2,
        sessionStart: 100,
        lastPlace: "Forte",
        lastModifiers: ["cheap"],
        preferences: { language: "es", favorites: ["Farol"] },
      }),
    );

    const manager = createAssistantContextManager({
      currentDestination,
      storage,
      now: () => 100 + ASSISTANT_CONTEXT_SESSION_TTL_MS + 1,
    });

    expect(manager.getContext()).toMatchObject({
      lastPlace: null,
      lastModifiers: [],
      preferences: { language: "es", favorites: ["Farol"] },
    });
  });

  it("recovers safely from corrupt persisted JSON", () => {
    const storage = createMemoryStorage("{corrupt");
    const manager = createAssistantContextManager({
      currentDestination,
      storage,
      now: () => 123,
    });

    expect(manager.getContext()).toMatchObject({
      lastPlace: null,
      sessionStart: 123,
    });
    expect(storage.removeItem).toHaveBeenCalledWith(morroKey);
  });

  it("sanitizes history and caps it at the V1 maximum", () => {
    const manager = createAssistantContextManager({
      currentDestination,
      now: () => 500,
    });

    for (let index = 0; index < ASSISTANT_CONTEXT_MAX_HISTORY + 3; index += 1) {
      manager.addToHistory({
        input: ` input ${index} `,
        response: `<b>Resposta</b><br>${index} &amp; ok`,
        timestamp: index,
      });
    }

    const history = manager.getContext().history;
    expect(history).toHaveLength(ASSISTANT_CONTEXT_MAX_HISTORY);
    expect(history[0]?.input).toBe("input 3");
    expect(history.at(-1)?.response).toBe(
      `Resposta ${ASSISTANT_CONTEXT_MAX_HISTORY + 2} & ok`,
    );
  });

  it("preserves preferences when clearing volatile conversation context", () => {
    const manager = createAssistantContextManager({
      currentDestination,
      now: () => 1_000,
    });
    manager.setPreference("language", "he");
    manager.updateContext({ lastPlace: "Farol", fallbackCount: 3 });

    manager.clearContext();

    expect(manager.getContext()).toMatchObject({
      lastPlace: null,
      fallbackCount: 0,
      preferences: { language: "he" },
      sessionStart: 1_000,
    });
  });

  it("publishes field changes and supports unsubscribe", () => {
    const manager = createAssistantContextManager({ currentDestination });
    const listener = vi.fn();
    const unsubscribe = manager.onContextChange("lastPlace", listener);

    manager.updateContext({ lastPlace: "Gamboa" });
    expect(listener).toHaveBeenCalledWith("Gamboa", null);

    unsubscribe();
    manager.updateContext({ lastPlace: "Garapuá" });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("destination-bound assistant context", () => {
  it("ignores unmarked global history and restores three scoped destinations", () => {
    const raw = JSON.stringify({
      sessionStart: 100,
      history: [{ input: "unattributed", response: "unknown" }],
      preferences: { secret: true },
    });
    const storage = createMemoryStorage();
    storage.values.set(ASSISTANT_CONTEXT_STORAGE_KEY, raw);
    const destinations = [
      { ...morro, source: "static-fallback" as const },
      owner("itacare"),
      owner("ilheus"),
    ];
    for (const active of destinations) {
      const manager = createAssistantContextManager({
        storage,
        currentDestination: () => active,
        now: () => 101,
      });
      expect(manager.getContext().history).toEqual([]);
      expect(manager.getPreference("secret")).toBeUndefined();
      manager.addToHistory({ input: "Praia", response: active.destination.id });
      manager.flush();
      manager.invalidate();
    }
    for (const active of [morro, ...destinations]) {
      const manager = createAssistantContextManager({
        storage,
        currentDestination: () => active,
        now: () => 102,
      });
      expect(manager.getContext().history).toEqual([
        {
          input: "Praia",
          response: active.destination.id,
          destinationId: active.destination.id,
          timestamp: 101,
        },
      ]);
    }
    expect(storage.getItem).not.toHaveBeenCalledWith(
      ASSISTANT_CONTEXT_STORAGE_KEY,
    );
    expect(storage.values.get(ASSISTANT_CONTEXT_STORAGE_KEY)).toBe(raw);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("rejects unmarked history even under a destination key", () => {
    const storage = createMemoryStorage();
    const key = ASSISTANT_CONTEXT_STORAGE_KEY + ":itacare";
    const active = owner("itacare");
    for (const extra of [{}, { destinationId: "itacare" }]) {
      const raw = JSON.stringify({
        ...extra,
        sessionStart: 1,
        history: [{ input: "unknown" }],
      });
      storage.values.set(key, raw);
      const manager = createAssistantContextManager({
        storage,
        currentDestination: () => active,
        now: () => 2,
      });
      expect(manager.getContext().history).toEqual([]);
      manager.flush();
      expect(storage.values.get(key)).toBe(raw);
    }
  });

  it.each([0, ASSISTANT_CONTEXT_SESSION_TTL_MS + 1])(
    "quarantines mixed legacy history before migration and flush at age %i",
    (age) => {
      const seed = JSON.stringify({
        destinationId: morro.destination.id,
        sessionStart: 1,
        preferences: { private: "foreign" },
        history: [
          { input: "local", destinationId: morro.destination.id },
          { destinationId: "itacare", input: "foreign" },
        ],
      });
      const storage = createMemoryStorage(seed);
      const manager = createAssistantContextManager({
        storage,
        currentDestination,
        now: () => age + 1,
      });
      expect(manager.getContext().history).toEqual([]);
      expect(manager.getPreference("private")).toBeUndefined();
      manager.setPreference("change", true);
      manager.flush();
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.removeItem).not.toHaveBeenCalled();
      expect(storage.values.get(morroKey)).toBe(seed);
    },
  );

  it("separates homonyms and restores only the returning destination", () => {
    const storage = createMemoryStorage();
    let active = owner("ilheus");
    const open = () =>
      createAssistantContextManager({
        storage,
        currentDestination: () => active,
      });
    const first = open();
    first.addToHistory({ input: "Praia", response: "A" });
    first.setPreference("locale", "pt");
    first.flush();
    active = morro;
    const second = open();
    expect(second.getContext().history).toEqual([]);
    expect(second.getPreference("locale")).toBeUndefined();
    second.addToHistory({ input: "Praia", response: "B" });
    second.flush();
    expect(JSON.parse(storage.values.get(morroKey)!).history[0].response).toBe(
      "B",
    );
    active = owner("ilheus");
    first.addToHistory({ input: "late" });
    first.flush();
    expect(first.getContext().history).toEqual([]);
    const back = open();
    expect(back.getContext().history.map((row) => row.response)).toEqual(["A"]);
    expect(back.getPreference("locale")).toBe("pt");
  });

  it("does not touch any key with absent, disabled or foreign fallback context", () => {
    const storage = createMemoryStorage("legacy");
    for (const active of [
      null,
      owner("ilheus", false),
      owner("../ilheus"),
      { ...owner("ilheus"), source: "static-fallback" as const },
    ]) {
      const manager = createAssistantContextManager({
        storage,
        currentDestination: () => active,
      });
      manager.addToHistory({ input: "blocked" });
      manager.flush();
      expect(manager.getContext().history).toEqual([]);
    }
    createAssistantContextManager({ storage }).flush();
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("rejects stale saves and delayed turns after invalidation", async () => {
    const storage = createMemoryStorage();
    for (const mode of ["id", "flag", "dispose"]) {
      const active = owner("ilheus");
      const manager = createAssistantContextManager({
        storage,
        currentDestination: () => active,
        saveDelayMs: 0,
      });
      manager.addToHistory({ input: "pending" });
      if (mode === "id") active.destination.id = "other";
      if (mode === "flag") active.destination.modules.assistant = false;
      if (mode === "dispose") manager.invalidate();
      await new Promise((resolve) => setTimeout(resolve, 5));
      active.destination.id = "ilheus";
      active.destination.modules.assistant = true;
      manager.updateContext({ lastPlace: "late" });
      manager.addToHistory({ input: "late" });
      manager.flush();
      expect(manager.getContext().history).toEqual([]);
    }
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
