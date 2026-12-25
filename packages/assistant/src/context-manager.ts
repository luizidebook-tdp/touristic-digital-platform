export const ASSISTANT_CONTEXT_VERSION = 3;
export const ASSISTANT_CONTEXT_MAX_HISTORY = 50;
export const ASSISTANT_CONTEXT_SESSION_TTL_MS = 4 * 60 * 60 * 1000;
export const ASSISTANT_CONTEXT_STORAGE_KEY = "assistantContext";
export const ASSISTANT_CONTEXT_SAVE_DELAY_MS = 300;

export interface AssistantHistoryEntry {
  readonly destinationId?: string;
  input: string;
  response: string;
  timestamp: number;
}

export interface AssistantGeoPoint {
  lat: number;
  lon: number;
}

export interface AssistantAwaitingState {
  type: string;
  [key: string]: unknown;
}

export type AssistantActiveTourStage = "intro" | "list" | "stop" | "finale";

export interface AssistantActiveTourContext {
  readonly tourId: string;
  readonly stage: AssistantActiveTourStage;
  readonly currentStopIndex: number;
  readonly totalStops: number;
}

export type AssistantNavigationRuntimePhase =
  | "idle"
  | "initializing"
  | "route_ready"
  | "active"
  | "recalculating"
  | "ui_ready"
  | "arrived"
  | "failed"
  | "ended";

export interface AssistantNavigationRuntimeContext {
  readonly active: boolean;
  readonly destination: string | null;
  readonly phase: AssistantNavigationRuntimePhase;
}

export interface AssistantContext {
  _version: number;
  lastPlace: string | null;
  lastCategory: string | null;
  lastIntent: string | null;
  lastModifiers: string[];
  lastOptions: unknown[];
  awaiting: AssistantAwaitingState | null;
  fallbackCount: number;
  history: AssistantHistoryEntry[];
  userLocation: AssistantGeoPoint | null;
  pendingRoute: unknown;
  selectedDestination: unknown;
  locationTracking: boolean;
  hasSharedLocation: boolean;
  lastPlaceHours: unknown;
  activeTour: AssistantActiveTourContext | null;
  navigationState: AssistantNavigationRuntimeContext;
  preferences: Record<string, unknown>;
  sessionStart: number;
}

export interface AssistantContextStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AssistantContextManagerOptions {
  /** Trusted resolver. Return a stable snapshot per activation, never client input. */
  currentDestination?: () => {
    readonly source: "destination-owner" | "static-fallback";
    readonly destination: {
      readonly id: string;
      readonly modules: Readonly<Record<string, boolean>>;
    };
  } | null;
  storage?: AssistantContextStorage;
  now?: () => number;
  saveDelayMs?: number;
}

type ContextListener<K extends keyof AssistantContext> = (
  newValue: AssistantContext[K],
  oldValue: AssistantContext[K],
) => void;

type ListenerRegistry = Map<
  keyof AssistantContext,
  Set<(newValue: unknown, oldValue: unknown) => void>
>;

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createDefaultAssistantContext(
  now: () => number = Date.now,
): AssistantContext {
  return {
    _version: ASSISTANT_CONTEXT_VERSION,
    lastPlace: null,
    lastCategory: null,
    lastIntent: null,
    lastModifiers: [],
    lastOptions: [],
    awaiting: null,
    fallbackCount: 0,
    history: [],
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
    preferences: {},
    sessionStart: now(),
  };
}

function stripHistoryHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(b|strong|i|em|u|span|p|div|ul|li|ol|h[1-6])[^>]*>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s{2,}/g, " ")
    .trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ACTIVE_TOUR_STAGES = new Set<AssistantActiveTourStage>([
  "intro",
  "list",
  "stop",
  "finale",
]);

const NAVIGATION_RUNTIME_PHASES = new Set<AssistantNavigationRuntimePhase>([
  "idle",
  "initializing",
  "route_ready",
  "active",
  "recalculating",
  "ui_ready",
  "arrived",
  "failed",
  "ended",
]);

function normalizeActiveTour(
  value: unknown,
): AssistantActiveTourContext | null {
  if (!isRecord(value)) return null;
  const tourId = typeof value.tourId === "string" ? value.tourId.trim() : "";
  const stage = value.stage;
  const currentStopIndex = Number(value.currentStopIndex);
  const totalStops = Number(value.totalStops);
  if (
    !tourId ||
    tourId.length > 120 ||
    typeof stage !== "string" ||
    !ACTIVE_TOUR_STAGES.has(stage as AssistantActiveTourStage) ||
    !Number.isInteger(currentStopIndex) ||
    currentStopIndex < 0 ||
    !Number.isInteger(totalStops) ||
    totalStops < 1 ||
    currentStopIndex >= totalStops
  ) {
    return null;
  }
  return {
    tourId,
    stage: stage as AssistantActiveTourStage,
    currentStopIndex,
    totalStops,
  };
}

function normalizeNavigationState(
  value: unknown,
): AssistantNavigationRuntimeContext {
  if (!isRecord(value)) {
    return { active: false, destination: null, phase: "idle" };
  }
  const destination =
    typeof value.destination === "string"
      ? value.destination.trim().slice(0, 160) || null
      : null;
  const phase =
    typeof value.phase === "string" &&
    NAVIGATION_RUNTIME_PHASES.has(
      value.phase as AssistantNavigationRuntimePhase,
    )
      ? (value.phase as AssistantNavigationRuntimePhase)
      : "idle";
  return {
    active:
      value.active === true &&
      phase !== "idle" &&
      phase !== "failed" &&
      phase !== "ended",
    destination,
    phase,
  };
}

function migrateAssistantContext(
  saved: Record<string, unknown>,
): Record<string, unknown> {
  const version = typeof saved._version === "number" ? saved._version : 1;
  const v2 =
    version >= 2
      ? saved
      : {
          ...saved,
          lastModifiers: Array.isArray(saved.lastModifiers)
            ? saved.lastModifiers
            : [],
          userLocation: saved.userLocation ?? null,
          pendingRoute: saved.pendingRoute ?? null,
          selectedDestination: saved.selectedDestination ?? null,
          locationTracking: saved.locationTracking ?? false,
          hasSharedLocation: saved.hasSharedLocation ?? false,
          lastPlaceHours: saved.lastPlaceHours ?? null,
        };

  if (version >= ASSISTANT_CONTEXT_VERSION) return v2;
  return {
    ...v2,
    _version: ASSISTANT_CONTEXT_VERSION,
    activeTour: null,
    navigationState: {
      active: false,
      destination: null,
      phase: "idle",
    },
  };
}

export function createAssistantContextManager(
  options: AssistantContextManagerOptions = {},
) {
  const storage = options.storage;
  const now = options.now ?? Date.now;
  const saveDelayMs = options.saveDelayMs ?? ASSISTANT_CONTEXT_SAVE_DELAY_MS;
  const listeners: ListenerRegistry = new Map();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let context = createDefaultAssistantContext(now);

  const resolve = options.currentDestination;
  const read = () => {
    try {
      return resolve?.() ?? null;
    } catch {
      return null;
    }
  };
  const initial = read();
  const id = initial?.destination?.id;
  const source = initial?.source;
  const legacy = id === "morro-de-sao-paulo";
  // Never infer ownership from the original unscoped device key.
  const storageKey = `${ASSISTANT_CONTEXT_STORAGE_KEY}:${id}`;
  const serialize = () => JSON.stringify({ ...context, destinationId: id });
  let invalidated = false;
  const invalidate = () => {
    invalidated = true;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = null;
    listeners.clear();
    context = createDefaultAssistantContext(now);
  };
  const valid = () => {
    if (invalidated) return false;
    if (!resolve && !storage) return true;
    const active = read();
    if (
      active &&
      active === initial &&
      active.source === source &&
      (source === "destination-owner" ||
        (legacy && source === "static-fallback")) &&
      typeof id === "string" &&
      id.length <= 120 &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) &&
      active.destination?.id === id &&
      active.destination.modules?.assistant === true
    )
      return true;
    invalidate();
    return false;
  };

  const scheduleSave = () => {
    if (!storage || !valid()) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        if (valid()) storage.setItem(storageKey, serialize());
      } finally {
        saveTimer = null;
      }
    }, saveDelayMs);
  };

  const load = () => {
    if (!storage || !valid()) return;

    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed))
        throw new Error("Invalid assistant context payload");

      if (
        parsed.destinationId !== id ||
        (parsed.history !== undefined &&
          (!Array.isArray(parsed.history) ||
            !parsed.history.every(
              (row: unknown) => isRecord(row) && row.destinationId === id,
            )))
      )
        return invalidate();

      // Inspect the original JSON before migration or expiry can discard evidence.
      const pending: unknown[] = [parsed];
      while (pending.length) {
        const item = pending.pop();
        if (!item || typeof item !== "object") continue;
        if ("destinationId" in item && item.destinationId !== id)
          return invalidate();
        for (const child of Object.values(item)) pending.push(child);
      }
      const saved = migrateAssistantContext(parsed);
      const sessionStart =
        typeof saved.sessionStart === "number" ? saved.sessionStart : 0;

      if (now() - sessionStart > ASSISTANT_CONTEXT_SESSION_TTL_MS) {
        const preferences = isRecord(saved.preferences)
          ? saved.preferences
          : {};
        context = {
          ...createDefaultAssistantContext(now),
          preferences: cloneValue(preferences),
          lastModifiers: [],
        };
        scheduleSave();
        return;
      }

      context = {
        ...createDefaultAssistantContext(now),
        ...saved,
        _version: ASSISTANT_CONTEXT_VERSION,
        activeTour: normalizeActiveTour(saved.activeTour),
        navigationState: normalizeNavigationState(saved.navigationState),
      };
    } catch {
      context = createDefaultAssistantContext(now);
      try {
        if (valid()) storage.removeItem(storageKey);
      } catch {
        // Storage cleanup is best-effort, matching the V1 recovery behavior.
      }
    }
  };

  if (valid()) load();

  const notify = <K extends keyof AssistantContext>(
    field: K,
    newValue: AssistantContext[K],
    oldValue: AssistantContext[K],
  ) => {
    if (oldValue === newValue) return;
    const callbacks = listeners.get(field);
    if (!callbacks) return;
    for (const callback of callbacks) callback(newValue, oldValue);
  };

  return {
    invalidate,
    getContext(): AssistantContext {
      if (!valid()) return createDefaultAssistantContext(now);
      return cloneValue(context);
    },

    updateContext(updates: Partial<AssistantContext>): void {
      if (!valid()) return;
      for (const key of Object.keys(updates) as Array<keyof AssistantContext>) {
        const newValue = updates[key];
        notify(key, newValue, context[key]);
      }
      if (!valid()) return;
      context = { ...context, ...updates };
      scheduleSave();
    },

    addToHistory(entry: {
      input?: string;
      response?: string;
      timestamp?: number;
    }): void {
      if (!valid()) return;
      const nextEntry: AssistantHistoryEntry = {
        ...(id ? { destinationId: id } : {}),
        input: typeof entry.input === "string" ? entry.input.trim() : "",
        response: stripHistoryHtml(entry.response ?? ""),
        timestamp: entry.timestamp ?? now(),
      };
      context.history = [...context.history, nextEntry].slice(
        -ASSISTANT_CONTEXT_MAX_HISTORY,
      );
      scheduleSave();
    },

    clearContext(): void {
      if (!valid()) return;
      const preferences = cloneValue(context.preferences);
      context = {
        ...createDefaultAssistantContext(now),
        preferences,
      };
      scheduleSave();
    },

    setPreference(key: string, value: unknown): void {
      if (!valid()) return;
      context.preferences = { ...context.preferences, [key]: value };
      scheduleSave();
    },

    getPreference(key: string): unknown {
      if (!valid()) return undefined;
      return cloneValue(context.preferences[key]);
    },

    onContextChange<K extends keyof AssistantContext>(
      field: K,
      callback: ContextListener<K>,
    ): () => void {
      if (!valid()) return () => {};
      const callbacks = listeners.get(field) ?? new Set();
      const wrapped = callback as (
        newValue: unknown,
        oldValue: unknown,
      ) => void;
      callbacks.add(wrapped);
      listeners.set(field, callbacks);
      return () => callbacks.delete(wrapped);
    },

    flush(): void {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (storage && valid()) {
        storage.setItem(storageKey, serialize());
      }
    },
  };
}
