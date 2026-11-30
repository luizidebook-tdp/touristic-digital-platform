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
    const attributes = new Map(
      ["aria-hidden", "class", "hidden"].map(
        (name) => [name, surface.getAttribute(name)] as const,
      ),
    );
    const hidden = () =>
      attributes.get("aria-hidden") === "true" ||
      attributes.get("hidden") !== null ||
      (attributes.get("class") ?? "").split(/[\t\n\f\r ]+/u).includes("hidden");
    let closed = false;
    for (const record of [...records].reverse()) {
      const name = record.attributeName;
      if (record.target !== surface || name === null || !attributes.has(name))
        continue;
      const after = hidden();
      attributes.set(name, record.oldValue);
      if (!hidden() && after) closed = true;
    }
    const now = visible();
    const shouldClose = closed || (wasVisible && !now);
    wasVisible = now;
    if (shouldClose) {
      epoch++;
      pendingReopen = true;
      onClose();
    }
    if (visible()) scheduleReopen();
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
