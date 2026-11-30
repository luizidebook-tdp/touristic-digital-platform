import { describe, expect, it, vi } from "vitest";
import type { AssistantConversationOrchestrator } from "../assistant/assistant-conversation-orchestrator.js";
import {
  capturePlaceSectionOrigin,
  createPlaceSectionReturn,
  type PlaceSectionContext,
} from "./place-section-return.js";

function fixture() {
  const button = {} as HTMLElement;
  const nodes = [{} as Node, {} as Node];
  const message = {
    isConnected: true,
    dataset: {
      placeId: "p1",
      placeDetailVisual: "true",
      conversationTurnId: "section",
    },
    childNodes: nodes,
    contains: vi.fn((node: unknown) => node === button),
  };
  const area = {
    scrollTop: 42,
    contains: vi.fn((node: unknown) => node === message),
  };
  const original: PlaceSectionContext = {
    placeId: "p1",
    revisionId: "r1",
    locale: "pt-BR",
    generation: 1,
    detail: {},
    message: message as unknown as HTMLElement,
    area: area as unknown as HTMLElement,
  };
  let current: PlaceSectionContext | null = original;
  const recentTurns = vi.fn(() => [{ id: "section" }]);
  const isCurrentSequence = vi.fn((sequence: number) => sequence === 5);
  const conversation = {
    recentTurns,
    isCurrentSequence,
  } as unknown as AssistantConversationOrchestrator;
  const origin = capturePlaceSectionOrigin(original);
  if (!origin) throw new Error("fixture failed to capture");
  const render = vi.fn();
  const back = createPlaceSectionReturn(
    origin,
    { turnId: "section", sequence: 5, button },
    conversation,
    () => current,
    render,
  );
  return {
    back,
    origin,
    original,
    nodes,
    message,
    area,
    render,
    recentTurns,
    isCurrentSequence,
    context: (value: PlaceSectionContext | null) => {
      current = value;
    },
  };
}
describe("place section return guard", () => {
  it("restores the captured nodes and scroll through the renderer once", () => {
    const f = fixture();
    f.area.scrollTop = 0;
    f.message.childNodes = [];
    expect(f.back()).toBe(true);
    expect(f.render).toHaveBeenCalledExactlyOnceWith(f.origin);
    expect(f.origin.nodes).toEqual(f.nodes);
    expect(f.origin.nodes[0]).toBe(f.nodes[0]);
    expect(f.origin.scrollTop).toBe(42);
    expect(f.back()).toBe(false);
  });
  it.each([
    { placeId: "p2" },
    { revisionId: "r2" },
    { locale: "en" },
    { generation: 2 },
    { detail: {} },
    { message: {} as HTMLElement },
    { area: {} as HTMLElement },
  ])("rejects changed context %j", (change) => {
    const f = fixture();
    f.context({ ...f.original, ...change });
    expect(f.back()).toBe(false);
    expect(f.render).not.toHaveBeenCalled();
  });
  it("rejects a superseded turn or sequence", () => {
    const f = fixture();
    f.recentTurns.mockReturnValue([{ id: "newer" }]);
    expect(f.back()).toBe(false);
    f.recentTurns.mockReturnValue([{ id: "section" }]);
    f.isCurrentSequence.mockReturnValue(false);
    expect(f.back()).toBe(false);
    expect(f.render).not.toHaveBeenCalled();
  });
  it("rejects detached messages, replaced buttons and absent context", () => {
    const f = fixture();
    f.message.isConnected = false;
    expect(f.back()).toBe(false);
    f.message.isConnected = true;
    f.area.contains.mockReturnValue(false);
    expect(f.back()).toBe(false);
    f.area.contains.mockReturnValue(true);
    f.message.contains.mockReturnValue(false);
    expect(f.back()).toBe(false);
    f.context(null);
    expect(f.back()).toBe(false);
    expect(f.render).not.toHaveBeenCalled();
  });
  it("rejects capture without a visible place identity", () => {
    const f = fixture();
    f.message.dataset.placeDetailVisual = "false";
    expect(capturePlaceSectionOrigin(f.original)).toBeNull();
    f.message.dataset.placeDetailVisual = "true";
    f.message.dataset.placeId = "other";
    expect(capturePlaceSectionOrigin(f.original)).toBeNull();
  });
});
