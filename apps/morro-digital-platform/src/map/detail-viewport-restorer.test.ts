import { describe, expect, it, vi } from "vitest";
import {
  createDetailViewportRestorer,
  type DetailViewportContext,
} from "./detail-viewport-restorer.js";

function fixture() {
  const message = { isConnected: true } as HTMLElement;
  const dock = { isConnected: true } as HTMLElement;
  const area = {
    scrollTop: 42,
    contains: (node: unknown) => node === message,
  } as unknown as HTMLElement;
  const original: DetailViewportContext = {
    epoch: 1,
    presentationEpoch: 2,
    location: {},
    detail: {},
    locale: "pt-BR",
    message,
    area,
    dock,
    key: "place",
  };
  let current: DetailViewportContext | null = original;
  let binding: {
    dock: HTMLElement;
    contextKey: string;
    state: "half" | "full";
  } | null = { dock, contextKey: original.key, state: "full" };
  const setHeight = vi.fn<(state: "peek" | "half" | "full") => void>();
  const restorer = createDetailViewportRestorer(
    () => current,
    () => binding,
    setHeight,
  );
  return {
    restorer,
    original,
    area,
    setHeight,
    context: (value: DetailViewportContext | null) => {
      current = value;
    },
    binding: (value: typeof binding) => {
      binding = value;
    },
  };
}

describe("detail viewport restorer", () => {
  it("waits for the binding, restores height and scroll once", () => {
    const f = fixture();
    const ticket = f.restorer.capture();
    expect(ticket?.height).toBe("full");
    expect(f.restorer.arm(ticket)).toBe(true);
    f.area.scrollTop = 0;
    f.binding(null);
    expect(f.restorer.apply()).toBe("wait");
    expect(f.restorer.peek()).toBe(ticket);
    expect(f.setHeight).not.toHaveBeenCalled();
    f.binding({
      dock: f.original.dock,
      contextKey: f.original.key,
      state: "half",
    });
    expect(f.restorer.apply()).toBe("consumed");
    expect(f.setHeight).toHaveBeenCalledExactlyOnceWith("full");
    expect(f.area.scrollTop).toBe(42);
    f.area.scrollTop = 10;
    expect(f.restorer.apply()).toBe("none");
    expect(f.area.scrollTop).toBe(10);
  });
  it("cancels only the specified pending ticket or all pending work", () => {
    const f = fixture();
    const first = f.restorer.capture();
    const second = f.restorer.capture();
    expect(f.restorer.arm(second)).toBe(true);
    f.restorer.cancel(first ?? undefined);
    expect(f.restorer.peek()).toBe(second);
    f.restorer.cancel(second ?? undefined);
    expect(f.restorer.apply()).toBe("none");
    expect(f.restorer.arm(first)).toBe(true);
    f.restorer.cancel();
    expect(f.restorer.apply()).toBe("none");
    expect(f.setHeight).not.toHaveBeenCalled();
  });
  it.each([
    { epoch: 3 },
    { presentationEpoch: 3 },
    { locale: "en" },
    { location: {} },
    { detail: {} },
    { key: "other" },
    { message: { isConnected: true } as HTMLElement },
    { dock: { isConnected: true } as HTMLElement },
    { area: {} as HTMLElement },
  ])("rejects changed context %j", (change) => {
    const f = fixture();
    const ticket = f.restorer.capture();
    expect(f.restorer.arm(ticket)).toBe(true);
    f.area.scrollTop = 0;
    f.context({ ...f.original, ...change });
    expect(f.restorer.apply()).toBe("discard");
    expect(f.restorer.arm(ticket)).toBe(false);
    expect(f.restorer.peek()).toBeUndefined();
    expect(f.setHeight).not.toHaveBeenCalled();
    expect(f.area.scrollTop).toBe(0);
  });
  it("discards a binding for another context", () => {
    const f = fixture();
    expect(f.restorer.arm(f.restorer.capture())).toBe(true);
    f.binding({ dock: f.original.dock, contextKey: "other", state: "half" });
    expect(f.restorer.apply()).toBe("discard");
    expect(f.setHeight).not.toHaveBeenCalled();
  });
  it("does not scroll if setHeight supersedes the context", () => {
    const f = fixture();
    expect(f.restorer.arm(f.restorer.capture())).toBe(true);
    f.area.scrollTop = 0;
    f.setHeight.mockImplementation(() =>
      f.context({ ...f.original, epoch: 9 }),
    );
    expect(f.restorer.apply()).toBe("consumed");
    expect(f.area.scrollTop).toBe(0);
    expect(f.restorer.apply()).toBe("none");
  });
  it("rejects capture when the context is absent", () => {
    const f = fixture();
    f.context(null);
    expect(f.restorer.capture()).toBeNull();
    expect(f.restorer.arm(null)).toBe(false);
  });
});
