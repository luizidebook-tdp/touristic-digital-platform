export function createDetailSurfaceLifecycle(
  surface: HTMLElement,
  onClose: () => void,
  onReopen: () => void,
) {
  const visible = () =>
    surface.isConnected &&
    !surface.hidden &&
    !surface.classList.contains("hidden") &&
    surface.getAttribute("aria-hidden") !== "true";
  let epoch = 0,
    disposed = false,
    pendingReopen = false,
    queued = false;
  let wasVisible = visible();
  const scheduleReopen = () => {
    if (queued || !pendingReopen || disposed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (disposed) return;
      reconcile(observer.takeRecords());
      if (!pendingReopen || !visible()) return;
      pendingReopen = false;
      onReopen();
    });
  };
  const reconcile = (records: MutationRecord[]): void => {
    if (disposed) return;
    const attrs = records.filter(
      (r) => r.target === surface && r.attributeName === "aria-hidden",
    );
    let closed = false;
    for (let i = 0; i < attrs.length; i++) {
      const next =
        i + 1 < attrs.length
          ? attrs[i + 1]?.oldValue
          : surface.getAttribute("aria-hidden");
      if (attrs[i]?.oldValue !== "true" && next === "true") closed = true;
    }
    const now = visible();
    if (closed || (wasVisible && !now)) {
      epoch++;
      pendingReopen = true;
      onClose();
    }
    wasVisible = visible();
    if (wasVisible) scheduleReopen();
  };
  const Observer = surface.ownerDocument.defaultView?.MutationObserver;
  if (!Observer) throw new Error("DETAIL_SURFACE_OBSERVER_UNAVAILABLE");
  const observer = new Observer(reconcile);
  observer.observe(surface, {
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ["aria-hidden", "class", "hidden"],
  });
  return {
    begin() {
      reconcile(observer.takeRecords());
      pendingReopen = false;
      return ++epoch;
    },
    isCurrent(ticket: number) {
      reconcile(observer.takeRecords());
      return !disposed && ticket === epoch && visible();
    },
    dispose() {
      disposed = true;
      pendingReopen = false;
      epoch++;
      observer.disconnect();
    },
  };
}
