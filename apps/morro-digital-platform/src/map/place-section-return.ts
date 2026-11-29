import type { AssistantConversationOrchestrator } from "../assistant/assistant-conversation-orchestrator.js";

export type PlaceSectionContext = Readonly<{
  placeId: string;
  revisionId: string;
  locale: string;
  generation: number;
  detail: object;
  message: HTMLElement;
  area: HTMLElement;
}>;

export function capturePlaceSectionOrigin(context: PlaceSectionContext) {
  if (
    !context.placeId ||
    !context.revisionId ||
    context.message.dataset.placeId !== context.placeId ||
    context.message.dataset.placeDetailVisual !== "true" ||
    !context.message.isConnected ||
    !context.area.contains(context.message)
  )
    return null;
  return Object.freeze({
    context: Object.freeze({ ...context }),
    nodes: Object.freeze(Array.from(context.message.childNodes)),
    scrollTop: context.area.scrollTop,
  });
}
export function createPlaceSectionReturn(
  origin: NonNullable<ReturnType<typeof capturePlaceSectionOrigin>>,
  section: Readonly<{ turnId: string; sequence: number; button: HTMLElement }>,
  conversation: AssistantConversationOrchestrator,
  current: () => PlaceSectionContext | null,
  render: (
    origin: NonNullable<ReturnType<typeof capturePlaceSectionOrigin>>,
  ) => void,
): () => boolean {
  const { turnId, sequence, button } = section;
  let consumed = false;
  return () => {
    const now = current();
    const before = origin.context;
    if (
      consumed ||
      !now ||
      now.placeId !== before.placeId ||
      now.revisionId !== before.revisionId ||
      now.locale !== before.locale ||
      now.generation !== before.generation ||
      now.detail !== before.detail ||
      now.message !== before.message ||
      now.area !== before.area ||
      !now.message.isConnected ||
      now.message.dataset.placeId !== before.placeId ||
      now.message.dataset.conversationTurnId !== turnId ||
      !now.area.contains(now.message) ||
      !now.message.contains(button) ||
      conversation.recentTurns().at(-1)?.id !== turnId ||
      !conversation.isCurrentSequence(sequence)
    )
      return false;
    consumed = true;
    render(origin);
    return true;
  };
}
