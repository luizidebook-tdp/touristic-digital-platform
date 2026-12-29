import { afterEach, describe, expect, it, vi } from "vitest";
import { morroV1SearchCatalog } from "@touristic/search";
import { installExploreMapViewportV1 } from "./explore-map-viewport-v1.js";

function harness(semantic = true, animationFrames = false) {
  const frames: FrameRequestCallback[] = [];
  const dataset: Record<string, string> = {
    exploreState: "ready",
    exploreCategory: "beaches",
    exploreStage: "places",
    mapMarkerCount: "2",
    ...(semantic
      ? {
          exploreDatasetContract: "bounds-v1",
          exploreDatasetBounds: "[[-40,-15],[-38,-13]]",
          exploreDatasetGeneration: "1",
          mapMemberCount: "8",
        }
      : {}),
  };
  const map = { dataset };
  const dock = { offsetHeight: 180 };
  const body = { dataset: { mdMode: "explore" } };
  const view = {
    innerWidth: 390,
    innerHeight: 844,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    ...(animationFrames
      ? {
          requestAnimationFrame: (callback: FrameRequestCallback) => {
            frames.push(callback);
            return frames.length;
          },
        }
      : {}),
  };
  const locations = morroV1SearchCatalog
    .filter((item) => item.category === "beaches")
    .slice(0, 2);
  const document = {
    body,
    defaultView: view,
    documentElement: { clientWidth: 390, clientHeight: 844 },
    getElementById: (id: string) =>
      id === "map" ? map : id === "unified-assistant-dock" ? dock : null,
    querySelector: () => null,
    querySelectorAll: () =>
      locations.map((item) => ({ dataset: { locationName: item.name } })),
  } as unknown as Document;
  const fitBounds = vi.fn();
  vi.stubGlobal("mapboxPrimaryInstance", { fitBounds });
  const controller = installExploreMapViewportV1({ document });
  const flush = async () => {
    await Promise.resolve();
  };
  const reframe = async () => {
    controller.reframe();
    await flush();
  };
  return {
    document,
    dataset,
    body,
    view,
    dock,
    locations,
    controller,
    fitBounds,
    flush,
    reframe,
    advanceFrame: () => {
      const callback = frames.shift();
      if (!callback) throw new Error("No pending animation frame");
      callback(0);
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("semantic dataset viewport", () => {
  it("does not frame a detail opened before the observer's pending frames", () => {
    const h = harness(true, true);
    h.dataset.exploreStage = "detail";
    h.advanceFrame();
    h.advanceFrame();
    expect(h.fitBounds).not.toHaveBeenCalled();
  });

  it("does not overwrite a restored camera when return happens between frames", () => {
    const h = harness(true, true);
    h.dataset.exploreStage = "detail";
    h.dataset.exploreCameraOwner = "detail";
    h.advanceFrame();
    h.dataset.exploreStage = "places";
    h.dataset.exploreCameraOwner = "restore";
    h.advanceFrame();
    expect(h.fitBounds).not.toHaveBeenCalled();
  });

  it.each(["detail", "restore", "foreign"])(
    "waits for explicit dataset ownership after camera owner %s",
    async (owner) => {
      const h = harness();
      h.dataset.exploreCameraOwner = owner;
      await h.flush();
      h.view.innerWidth = 500;
      await h.reframe();
      expect(h.fitBounds).not.toHaveBeenCalled();
      h.dataset.exploreCameraOwner = "dataset";
      await h.reframe();
      expect(h.fitBounds).toHaveBeenCalledTimes(1);
    },
  );

  it("reads the latest dataset identity when it changes between frames", () => {
    const h = harness(true, true);
    h.advanceFrame();
    h.dataset.exploreDatasetGeneration = "2";
    h.dataset.exploreDatasetBounds = "[[-39,-14],[-38,-13]]";
    h.advanceFrame();
    expect(h.fitBounds).toHaveBeenCalledExactlyOnceWith(
      [
        [-39, -14],
        [-38, -13],
      ],
      expect.any(Object),
    );
  });

  it.each(["navigation", "tour"])(
    "respects %s taking ownership between frames",
    (mode) => {
      const h = harness(true, true);
      h.advanceFrame();
      h.body.dataset.mdMode = mode;
      h.advanceFrame();
      expect(h.fitBounds).not.toHaveBeenCalled();
    },
  );

  it("does not frame after destruction between pending frames", () => {
    const h = harness(true, true);
    h.advanceFrame();
    h.controller.destroy();
    h.advanceFrame();
    expect(h.fitBounds).not.toHaveBeenCalled();
  });

  it("frames actual dataset coordinates independently of symbols/catalog and reserves the dock", async () => {
    const h = harness();
    await h.flush();
    expect(h.fitBounds).toHaveBeenCalledExactlyOnceWith(
      [
        [-40, -15],
        [-38, -13],
      ],
      expect.objectContaining({
        padding: { top: 100, bottom: 236.32000000000002, left: 30, right: 30 },
      }),
    );
    h.view.innerWidth = 430;
    await h.reframe();
    expect(h.fitBounds).toHaveBeenCalledTimes(2);
    h.dock.offsetHeight = 300;
    await h.reframe();
    expect(h.fitBounds).toHaveBeenCalledTimes(2);
    h.view.innerWidth = 450;
    await h.reframe();
    expect(h.fitBounds.mock.calls[2]?.[1].padding.bottom).toBe(340);
  });

  it("does not reset manual camera on regroup, open/close members or retained back menu", async () => {
    const h = harness();
    await h.flush();
    h.dataset.mapMarkerCount = "4";
    await h.reframe();
    h.dataset.exploreStage = "cluster";
    h.dataset.exploreLocationCount = "2";
    await h.reframe();
    h.dataset.exploreStage = "menu";
    h.dataset.exploreLocationCount = "8";
    await h.reframe();
    expect(h.fitBounds).toHaveBeenCalledTimes(1);
    h.dataset.exploreDatasetGeneration = "2";
    h.dataset.exploreDatasetBounds = "[[-39,-14],[-38,-13]]";
    await h.reframe();
    expect(h.fitBounds).toHaveBeenCalledTimes(2);
  });

  it.each(["navigation", "tour"])(
    "never takes camera from %s",
    async (mode) => {
      const h = harness();
      h.body.dataset.mdMode = mode;
      await h.flush();
      expect(h.fitBounds).not.toHaveBeenCalled();
    },
  );

  it.each(["switching", "ready"])(
    "never takes camera from foreign tour %s",
    async (state) => {
      const h = harness();
      h.dataset.tourState = state;
      await h.flush();
      expect(h.fitBounds).not.toHaveBeenCalled();
    },
  );

  it.each([
    { exploreDatasetContract: "future" },
    { exploreDatasetBounds: "" },
    { exploreDatasetBounds: "null" },
    { exploreDatasetBounds: "[[181,-15],[182,-13]]" },
    { exploreDatasetBounds: "[[-38,-15],[-40,-13]]" },
    { exploreDatasetBounds: '[["-40",-15],[-38,-13]]' },
    { exploreDatasetBounds: "[[-40,-91],[-38,-13]]" },
    { exploreDatasetGeneration: "0" },
    { exploreDatasetGeneration: "1.2" },
    { mapMemberCount: "1" },
    { mapMemberCount: "NaN" },
    { mapMemberCount: "8.5" },
    { exploreState: "loading" },
    { exploreState: "error" },
  ])(
    "rejects invalid/partial new contract without singleton fallback: %j",
    async (patch) => {
      const h = harness();
      Object.assign(h.dataset, patch);
      await h.flush();
      expect(h.fitBounds).not.toHaveBeenCalled();
    },
  );

  it("rejects declared capability with missing bounds and undeclared new member fields", async () => {
    const h = harness();
    delete h.dataset.exploreDatasetBounds;
    await h.flush();
    expect(h.fitBounds).not.toHaveBeenCalled();
    delete h.dataset.exploreDatasetContract;
    await h.reframe();
    expect(h.fitBounds).not.toHaveBeenCalled();
    h.controller.destroy();
    h.view.innerWidth = 600;
    await h.reframe();
    expect(h.fitBounds).not.toHaveBeenCalled();
  });

  it("preserves the truly absent legacy singleton contract", async () => {
    const h = harness(false);
    await h.flush();
    const longs = h.locations.map((item) => item.longitude),
      lats = h.locations.map((item) => item.latitude);
    expect(h.fitBounds.mock.calls[0]?.[0]).toEqual([
      [Math.min(...longs), Math.min(...lats)],
      [Math.max(...longs), Math.max(...lats)],
    ]);
    h.dataset.mapMarkerCount = "3";
    h.view.innerWidth = 500;
    await h.reframe();
    expect(h.fitBounds).toHaveBeenCalledTimes(1);
    h.controller.destroy();
    expect(h.view.removeEventListener).toHaveBeenCalledWith(
      "resize",
      expect.any(Function),
    );
  });
});

describe("mixed discovery physical viewport", () => {
  it("leaves the single Primeira Praia search camera with the control across detail rotation and return", async () => {
    const h = harness();
    const point = [-38.9142193, -13.3776181];
    Object.assign(h.dataset, {
      exploreCategory: "search",
      mapMarkerCount: "1",
      mapMemberCount: "1",
      exploreDatasetBounds: JSON.stringify([point, point]),
    });
    await h.flush();
    h.dataset.exploreStage = "detail";
    h.dataset.exploreCameraOwner = "detail";
    h.view.innerWidth = 844;
    h.view.innerHeight = 390;
    await h.reframe();
    h.dataset.exploreStage = "places";
    h.dataset.exploreCameraOwner = "restore";
    await h.reframe();
    expect(h.fitBounds).not.toHaveBeenCalled();
    h.controller.destroy();
  });
  it.each(["leaflet", "mapbox"])(
    "frames seven beaches, one transport stop and 81 points on %s",
    async (provider) => {
      const h = harness();
      const fit = vi.fn<
        (bounds: unknown, options: { padding: { bottom: number } }) => boolean
      >(() => true);
      vi.stubGlobal(
        "mapboxPrimaryInstance",
        provider === "leaflet"
          ? { fitDiscoverBounds: fit }
          : { fitBounds: fit },
      );
      for (const count of [7, 1, 81]) {
        const end = count === 1 ? [-39, -14] : [-38.96, -13.97];
        Object.assign(h.dataset, {
          discoveryNative: "true",
          exploreCategory: count === 1 ? "transport" : "beaches",
          mapMemberCount: String(count),
          exploreDatasetGeneration: String(count),
          exploreDatasetBounds: JSON.stringify([[-39, -14], end]),
        });
        await h.reframe();
        expect(fit.mock.calls.at(-1)?.[1].padding.bottom).toBeGreaterThan(0);
        expect(fit).toHaveBeenLastCalledWith(
          [[-39, -14], end],
          expect.objectContaining({
            duration: 0,
            retainPadding: false,
          }),
        );
      }
      expect(fit).toHaveBeenCalledTimes(3);
    },
  );
  it("recovers offscreen Morro results once after return, except for deliberate zoom", async () => {
    const h = harness();
    const fit = vi.fn();
    const gesture =
      vi.fn<
        (event: string, listener: (value: { type: string }) => void) => void
      >();
    const doc = h.document;
    const map = doc.getElementById("map")!;
    Object.assign(map, {
      getBoundingClientRect: () => ({ width: 390, height: 844 }),
      addEventListener: gesture,
    });
    h.controller.destroy();
    vi.stubGlobal("mapboxPrimaryInstance", {
      fitBounds: fit,
      project: () => ({ x: -50, y: 910 }),
    });
    const ctrl = installExploreMapViewportV1({ document: doc });
    h.dataset.exploreCameraOwner = "restore";
    await h.flush();
    ctrl.reframe();
    await h.flush();
    expect(fit).toHaveBeenCalledTimes(1);
    h.dataset.exploreCameraOwner = "dataset";
    gesture.mock.calls.find((c) => c[0] === "wheel")![1]({ type: "wheel" });
    ctrl.reframe();
    await h.flush();
    h.dataset.exploreCameraOwner = "restore";
    ctrl.reframe();
    await h.flush();
    expect(fit).toHaveBeenCalledTimes(1);
    ctrl.destroy();
  });
  it("keeps the landscape side dock clear", async () => {
    const h = harness();
    h.view.innerWidth = 844;
    h.view.innerHeight = 390;
    Object.assign(h.dock, {
      getBoundingClientRect: () => ({
        left: 8,
        right: 300,
        top: 120,
        bottom: 380,
        width: 292,
        height: 260,
      }),
    });
    await h.flush();
    expect(h.fitBounds.mock.calls[0]?.[1].padding.left).toBe(324);
  });
});
