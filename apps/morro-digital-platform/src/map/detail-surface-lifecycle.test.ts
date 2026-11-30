import { describe, expect, it, vi } from "vitest";
import { createDetailSurfaceLifecycle } from "./detail-surface-lifecycle.js";
function fixture() {
  const a = new Map<string, string>();
  const r: MutationRecord[] = [];
  class Observer {
    observe() {}
    disconnect() {}
    takeRecords() {
      return r.splice(0);
    }
  }
  const s = {
    isConnected: true,
    get hidden() {
      return a.has("hidden");
    },
    classList: {
      contains: (n: string) => (a.get("class") ?? "").split(" ").includes(n),
    },
    getAttribute: (n: string) => a.get(n) ?? null,
    ownerDocument: { defaultView: { MutationObserver: Observer } },
  } as unknown as HTMLElement;
  function set(n: string, v: string | null) {
    const oldValue = a.get(n) ?? null;
    if (v === null) a.delete(n);
    else a.set(n, v);
    r.push({
      target: s,
      attributeName: n,
      oldValue,
    } as unknown as MutationRecord);
  }
  const close = vi.fn(),
    reopen = vi.fn(),
    life = createDetailSurfaceLifecycle(s, close, reopen);
  return { set, close, reopen, life };
}
describe("detail surface lifecycle", () => {
  it.each([
    ["aria-hidden", "true"],
    ["class", "other hidden"],
    ["hidden", ""],
  ])("invalidates transient close via  ", async (n, v) => {
    const f = fixture(),
      t = f.life.begin();
    f.set(n, v);
    f.set(n, null);
    expect(f.life.isCurrent(t)).toBe(false);
    await Promise.resolve();
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.reopen).toHaveBeenCalledTimes(1);
    f.life.dispose();
  });
  it("coalesces mixed hiding", async () => {
    const f = fixture(),
      t = f.life.begin();
    f.set("hidden", "");
    f.set("class", "hidden");
    f.set("hidden", null);
    f.set("aria-hidden", "true");
    f.set("class", null);
    f.set("aria-hidden", null);
    expect(f.life.isCurrent(t)).toBe(false);
    await Promise.resolve();
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.reopen).toHaveBeenCalledTimes(1);
    f.life.dispose();
  });
  it("invalidates a hidden surface before a reentrant close callback", async () => {
    const f = fixture();
    const ticket = f.life.begin();
    f.close.mockImplementation(() => {
      expect(f.life.isCurrent(ticket)).toBe(false);
    });
    f.set("hidden", "");
    expect(f.life.isCurrent(ticket)).toBe(false);
    expect(f.close).toHaveBeenCalledTimes(1);
    f.set("hidden", null);
    await Promise.resolve();
    f.life.isCurrent(ticket);
    await Promise.resolve();
    expect(f.reopen).toHaveBeenCalledTimes(1);
    f.life.dispose();
  });
  it("preserves unrelated attributes", async () => {
    const f = fixture(),
      t = f.life.begin();
    f.set("class", "active");
    f.set("class", "selected");
    f.set("aria-hidden", "false");
    expect(f.life.isCurrent(t)).toBe(true);
    await Promise.resolve();
    expect(f.close).not.toHaveBeenCalled();
    expect(f.reopen).not.toHaveBeenCalled();
    f.life.dispose();
  });
});
