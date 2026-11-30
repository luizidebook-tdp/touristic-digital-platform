type Height = "peek" | "half" | "full";
type Binding = Readonly<{
  dock: HTMLElement;
  contextKey: string;
  state: Height;
}>;
export type DetailViewportContext = Readonly<{
  epoch: number;
  presentationEpoch: number;
  location: object;
  detail: object | undefined;
  locale: string;
  message: HTMLElement;
  area: HTMLElement;
  dock: HTMLElement;
  key: string;
}>;
export type DetailViewportTicket = Readonly<{
  context: DetailViewportContext;
  height: Height | null;
  scrollTop: number;
}>;
export function createDetailViewportRestorer(
  read: () => DetailViewportContext | null,
  bound: () => Binding | null,
  setHeight: (state: Height) => void,
) {
  let pending: DetailViewportTicket | undefined;
  const same = (
    saved: DetailViewportContext,
    current: DetailViewportContext | null,
  ): current is DetailViewportContext =>
    !!current &&
    current.epoch === saved.epoch &&
    current.presentationEpoch === saved.presentationEpoch &&
    current.location === saved.location &&
    current.detail === saved.detail &&
    current.locale === saved.locale &&
    current.key === saved.key &&
    current.message === saved.message &&
    current.area === saved.area &&
    current.dock === saved.dock &&
    current.dock.isConnected &&
    current.message.isConnected &&
    current.area.contains(current.message);
  return {
    capture(): DetailViewportTicket | null {
      const context = read();
      if (!context || !same(context, context)) return null;
      const binding = bound();
      const height =
        binding?.dock === context.dock && binding.contextKey === context.key
          ? binding.state
          : null;
      return Object.freeze({
        context: Object.freeze({ ...context }),
        height,
        scrollTop: context.area.scrollTop,
      });
    },
    arm(ticket: DetailViewportTicket | null): boolean {
      pending = undefined;
      if (!ticket || !same(ticket.context, read())) return false;
      pending = ticket;
      return true;
    },
    peek: () => pending,
    cancel(ticket?: DetailViewportTicket): void {
      if (!ticket || pending === ticket) pending = undefined;
    },
    apply(): "none" | "discard" | "wait" | "consumed" {
      const ticket = pending;
      if (!ticket) return "none";
      const current = read();
      if (!same(ticket.context, current)) {
        pending = undefined;
        return "discard";
      }
      const binding = bound();
      if (!binding) return "wait";
      if (binding.dock !== current.dock || binding.contextKey !== current.key) {
        pending = undefined;
        return "discard";
      }
      pending = undefined;
      if (ticket.height !== null) setHeight(ticket.height);
      const after = read(),
        next = bound();
      if (
        same(ticket.context, after) &&
        next?.dock === after.dock &&
        next.contextKey === after.key &&
        Number.isFinite(ticket.scrollTop)
      ) {
        after.area.scrollTop = ticket.scrollTop;
      }
      return "consumed";
    },
  };
}
