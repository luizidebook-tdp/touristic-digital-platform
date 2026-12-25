import { describe, expect, it } from "vitest";

import {
  ASSISTANT_PROFILE_STORAGE_KEY,
  createAssistantUserProfileManager,
  createDefaultAssistantUserProfile,
  readSavedPlaces,
} from "./user-profile.js";

function owner(id: string, assistant = true) {
  return {
    source: "destination-owner" as const,
    destination: { id, modules: { assistant } },
  };
}
const morro = owner("morro-de-sao-paulo");
const currentDestination = () => morro;

const morroKey = ASSISTANT_PROFILE_STORAGE_KEY + ":" + morro.destination.id;
function memoryStorage(seed?: unknown) {
  const values = new Map<string, string>();
  if (seed !== undefined) {
    values.set(ASSISTANT_PROFILE_STORAGE_KEY, JSON.stringify(seed));
  }
  return {
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
    dump() {
      return values.get(ASSISTANT_PROFILE_STORAGE_KEY) ?? null;
    },
  };
}

describe("assistant V1 user profile", () => {
  it("creates the canonical tourist profile", () => {
    const profile = createDefaultAssistantUserProfile(() => 1000);
    expect(profile).toMatchObject({
      firstVisit: 1000,
      visitCount: 1,
      lastVisit: 1000,
      userType: "tourist",
      totalInteractions: 0,
      successfulNavigations: 0,
      behavior: { isFirstTimer: true, isResident: false },
    });
  });

  it("deep merges a saved profile and increments the session counter", () => {
    const storage = memoryStorage();
    storage.setItem(
      morroKey,
      JSON.stringify({
        destinationId: morro.destination.id,
        profile: {
          visitCount: 3,
          behavior: { isRomantic: true },
        },
      }),
    );
    const manager = createAssistantUserProfileManager({
      currentDestination,
      storage,
      now: () => 2000,
    });
    expect(manager.getUserProfile()).toMatchObject({
      visitCount: 4,
      lastVisit: 2000,
      behavior: { isRomantic: true, isResident: false },
    });
  });

  it("records category score, place recency and V1 behavior inference", () => {
    const manager = createAssistantUserProfileManager({
      currentDestination,
      now: () => new Date("2026-08-09T22:00:00Z").getTime(),
      getLanguage: () => "pt",
    });
    manager.recordInteraction(
      "Quero praia barata para casal com mergulho, moro aqui",
      "beaches",
      { name: "Segunda Praia", category: "beaches", lat: -13, lon: -38 },
    );
    const profile = manager.getUserProfile();
    expect(profile.totalInteractions).toBe(1);
    expect(profile.interests.beaches).toBe(1);
    expect(profile.recentPlaces[0]?.name).toBe("Segunda Praia");
    expect(profile.behavior).toMatchObject({
      prefersEconomic: true,
      isAdventurer: true,
      isRomantic: true,
      likesNature: true,
      isResident: true,
    });
    expect(profile.userType).toBe("resident");
    expect(profile.searchPatterns[0]).toContain("praia barata");
  });

  it("deduplicates recent places and caps interest scores at ten", () => {
    let now = 1000;
    const manager = createAssistantUserProfileManager({
      currentDestination,
      now: () => now,
    });
    for (let index = 0; index < 12; index += 1) {
      now += 1;
      manager.recordInteraction("praia", "beaches", {
        name: "Primeira Praia",
      });
    }
    expect(manager.getTopInterests()).toEqual(["beaches"]);
    expect(manager.getUserProfile().interests.beaches).toBe(10);
    expect(manager.getRecentPlaces()).toHaveLength(1);
  });

  it("manages favorites and successful navigation counters", () => {
    const manager = createAssistantUserProfileManager({
      currentDestination,
      now: () => 123,
    });
    manager.addFavoritePlace({ name: "Farol" });
    manager.addFavoritePlace({ name: "Farol" });
    manager.addFavoritePlace({ name: "Forte" });
    manager.recordSuccessfulNavigation();
    expect(manager.getFavoritePlaces().map((place) => place.name)).toEqual([
      "Farol",
      "Forte",
    ]);
    expect(manager.getUserProfile().successfulNavigations).toBe(1);
    manager.removeFavoritePlace("Farol");
    expect(manager.getFavoritePlaces().map((place) => place.name)).toEqual([
      "Forte",
    ]);
  });

  it("scopes canonical identity to destination and preserves name-only legacy records", () => {
    const storage = memoryStorage();
    const manager = createAssistantUserProfileManager({
      currentDestination,
      storage,
    });
    const a = {
      name: "Farol",
      placeId: "a",
      destinationId: "morro-de-sao-paulo",
    };
    const b = { ...a, placeId: "b" };
    const c = { ...a, destinationId: "itacare" };
    for (const place of [
      { name: "Farol" },
      a,
      b,
      c,
      { ...a, name: "Farol novo" },
    ])
      manager.addFavoritePlace(place);
    expect(manager.getFavoritePlaces()).toHaveLength(3);
    manager.removeFavoritePlace("Farol");
    expect(manager.getFavoritePlaces()).toHaveLength(2);
    manager.removeFavoritePlace({ ...a, name: "Renamed" });
    expect(manager.getFavoritePlaces()).toEqual([expect.objectContaining(b)]);
    expect(
      createAssistantUserProfileManager({
        currentDestination,
        storage,
      }).getFavoritePlaces(),
    ).toEqual(manager.getFavoritePlaces());
    manager.recordInteraction("visit", null, b);
    manager.recordInteraction("visit", null, c);
    expect(manager.getRecentPlaces()).toHaveLength(1);
    expect(manager.getRecentPlaces()[0]).toMatchObject(b);
  });

  it("produces resident suggestions and a profile summary without provider secrets", () => {
    const manager = createAssistantUserProfileManager({
      currentDestination,
      now: () => new Date("2026-08-09T14:00:00Z").getTime(),
      getLanguage: () => "pt",
    });
    manager.setUserType("resident");
    manager.recordInteraction("quero restaurante barato", "restaurants", {
      name: "Sambass",
    });
    const personalized = manager.getPersonalizedSuggestions();
    expect(personalized.suggestions).toContain("Serviços locais");
    expect(personalized.greeting).toContain("morador");
    expect(manager.getProfileSummaryForLLM()).toContain("Tipo: morador local");
    expect(manager.getProfileSummaryForLLM()).toContain("Restaurantes");
  });

  it("supports an explicit presentation locale without mutating the stored profile language", () => {
    const manager = createAssistantUserProfileManager({
      currentDestination,
      now: () => new Date("2026-08-09T14:00:00Z").getTime(),
      getLanguage: () => "pt",
    });

    const english = manager.getPersonalizedSuggestions("en");
    expect(english.greeting).toContain(
      "Welcome to Morro de São Paulo! I am your digital guide.",
    );
    expect(english.suggestions).toContain("Beaches");
    expect(english.suggestions).toContain("Tours");

    const spanish = manager.getPersonalizedSuggestions("es");
    expect(spanish.greeting).toContain(
      "Bienvenido a Morro de São Paulo. Soy tu guía digital.",
    );

    const hebrew = manager.getPersonalizedSuggestions("he");
    expect(hebrew.greeting).toContain("ברוך הבא למורו דה סאו פאולו");

    const portuguese = manager.getPersonalizedSuggestions();
    expect(portuguese.greeting).toContain(
      "Bem-vindo a Morro de São Paulo! Sou seu guia digital.",
    );
  });

  it("can manually switch between tourist and resident and reset", () => {
    const manager = createAssistantUserProfileManager({
      currentDestination,
      now: () => 5000,
    });
    manager.setUserType("resident");
    expect(manager.getUserType()).toBe("resident");
    expect(manager.getUserProfile().behavior.isResident).toBe(true);
    manager.setUserType("tourist");
    expect(manager.getUserType()).toBe("tourist");
    manager.recordInteraction("surf", "beaches");
    manager.resetProfile();
    expect(manager.getUserProfile()).toMatchObject({
      visitCount: 1,
      totalInteractions: 0,
      userType: "tourist",
    });
  });

  it("persists mutations through the injected storage port", () => {
    const storage = memoryStorage();
    const manager = createAssistantUserProfileManager({
      currentDestination,
      storage,
      now: () => 100,
    });
    manager.recordInteraction("restaurante", "restaurants");
    const saved = JSON.parse(storage.getItem(morroKey) ?? "{}").profile as {
      totalInteractions?: number;
      interests?: { restaurants?: number };
    };
    expect(saved.totalInteractions).toBe(1);
    expect(saved.interests?.restaurants).toBe(1);
  });
});

describe("destination-bound profiles", () => {
  const local = { name: "Farol", placeId: "qa-1", destinationId: "ilheus" };
  const foreign = { ...local, destinationId: morro.destination.id };
  it("ignores unmarked global favorites and restores three scoped destinations", () => {
    const storage = memoryStorage({
      userType: "resident",
      favoritePlaces: [{ name: "unknown" }, foreign],
    });
    const raw = storage.dump();
    const destinations = [
      { ...morro, source: "static-fallback" as const },
      owner("itacare"),
      owner("ilheus"),
    ];
    for (const active of destinations) {
      const destinationId = active.destination.id;
      expect(readSavedPlaces(storage, destinationId).places).toEqual([]);
      const manager = createAssistantUserProfileManager({
        storage,
        currentDestination: () => active,
      });
      expect(manager.getUserType()).toBe("tourist");
      expect(manager.getFavoritePlaces()).toEqual([]);
      manager.addFavoritePlace({ ...local, destinationId });
      manager.invalidate();
    }
    for (const active of [morro, ...destinations]) {
      const destinationId = active.destination.id;
      const manager = createAssistantUserProfileManager({
        storage,
        currentDestination: () => active,
      });
      const expected = [expect.objectContaining({ ...local, destinationId })];
      expect(manager.getFavoritePlaces()).toEqual(expected);
      expect(readSavedPlaces(storage, destinationId).places).toEqual(expected);
    }
    expect(storage.dump()).toBe(raw);
  });
  it("refuses an unmarked Morro profile under the scoped key", () => {
    const storage = memoryStorage();
    const key = ASSISTANT_PROFILE_STORAGE_KEY + ":" + morro.destination.id;
    const raw = JSON.stringify({ favoritePlaces: [{ name: "unknown" }] });
    storage.setItem(key, raw);
    expect(() => readSavedPlaces(storage, morro.destination.id)).toThrow();
    const manager = createAssistantUserProfileManager({
      storage,
      currentDestination,
    });
    expect(manager.getFavoritePlaces()).toEqual([]);
    manager.resetProfile();
    expect(storage.getItem(key)).toBe(raw);
  });
  it("round trips homonyms without copying the legacy profile", () => {
    const storage = memoryStorage();
    let active = morro;
    const open = () =>
      createAssistantUserProfileManager({
        storage,
        currentDestination: () => active,
      });
    const first = open();
    first.addFavoritePlace(foreign);
    first.setUserType("resident");
    const before = storage.getItem(morroKey);
    active = owner("ilheus");
    const second = open();
    expect(second.getFavoritePlaces()).toEqual([]);
    expect(second.getUserType()).toBe("tourist");
    second.addFavoritePlace(local);
    second.addFavoritePlace(foreign);
    second.removeFavoritePlace(foreign);
    second.recordInteraction("foreign", null, foreign);
    expect(second.getUserProfile().totalInteractions).toBe(0);
    expect(
      second.getPersonalizedSuggestions("pt").greeting.includes("Morro"),
    ).toBe(false);
    expect(storage.getItem(morroKey)).toBe(before);
    active = owner(morro.destination.id);
    first.resetProfile();
    const back = open();
    expect(back.getFavoritePlaces().map((p) => p.destinationId)).toEqual([
      foreign.destinationId,
    ]);
    expect(back.getUserType()).toBe("resident");
    active = owner("ilheus");
    expect(
      open()
        .getFavoritePlaces()
        .map((p) => p.destinationId),
    ).toEqual(["ilheus"]);
  });
  it("performs no storage operations for unresolved, disabled or invalid identity", () => {
    let calls = 0;
    const storage = {
      getItem() {
        calls++;
        return null;
      },
      setItem() {
        calls++;
      },
    };
    for (const value of [
      null,
      owner("ilheus", false),
      owner("../id"),
      { ...owner("ilheus"), source: "static-fallback" as const },
    ]) {
      const manager = createAssistantUserProfileManager({
        storage,
        currentDestination: () => value,
      });
      manager.addFavoritePlace(local);
      manager.resetProfile();
      expect(manager.getProfileSummaryForLLM()).toBe("");
    }
    createAssistantUserProfileManager({ storage }).setUserType("resident");
    expect(calls).toBe(0);
  });
  it("permanently revokes stale handles on flag, identity or generation changes", () => {
    for (const mode of ["flag", "id", "invalidate"]) {
      const active = owner("ilheus");
      const storage = memoryStorage();
      const manager = createAssistantUserProfileManager({
        storage,
        currentDestination: () => active,
      });
      manager.addFavoritePlace(local);
      const key = ASSISTANT_PROFILE_STORAGE_KEY + ":ilheus";
      const before = storage.getItem(key);
      if (mode === "flag") active.destination.modules.assistant = false;
      if (mode === "id") active.destination.id = "other";
      if (mode === "invalidate") manager.invalidate();
      expect(manager.getFavoritePlaces()).toEqual([]);
      active.destination.id = "ilheus";
      active.destination.modules.assistant = true;
      manager.recordInteraction("stale");
      expect(storage.getItem(key)).toBe(before);
    }
  });
  it("leaves mixed legacy records intact and rejects a mismatched envelope", () => {
    const storage = memoryStorage({ favoritePlaces: [foreign, local] });
    const before = storage.dump();
    const legacy = createAssistantUserProfileManager({
      storage,
      currentDestination,
    });
    expect(legacy.getFavoritePlaces()).toEqual([]);
    legacy.resetProfile();
    expect(storage.dump()).toBe(before);
    const key = ASSISTANT_PROFILE_STORAGE_KEY + ":ilheus";
    const wrong = JSON.stringify({
      destinationId: "other",
      profile: { userType: "resident" },
    });
    storage.setItem(key, wrong);
    const active = owner("ilheus");
    const manager = createAssistantUserProfileManager({
      storage,
      currentDestination: () => active,
    });
    expect(manager.getUserType()).toBe("tourist");
    expect(storage.getItem(key)).toBe(wrong);
  });
});
