import { createFeatureStyleGate } from "./feature-styles.js";
export type ExploreFlowBottomSheetState = "peek" | "half" | "full";
export type ExploreFlowBottomSheetKind = "explore" | "tour";
export type ExploreFlowBottomSheetStatus =
  "loading" | "ready" | "empty" | "error";

export interface ExploreFlowBottomSheetPresentation {
  readonly kind: ExploreFlowBottomSheetKind;
  readonly accessibleLabel: string;
  readonly source: HTMLElement;
  readonly messageSource?: HTMLElement;
  readonly content?: HTMLElement;
  readonly status?: ExploreFlowBottomSheetStatus;
  readonly statusText?: string;
  readonly onRetry?: () => void;
  readonly onDismiss: () => void;
}

export interface ExploreFlowBottomSheetContextualControls {
  readonly dock: HTMLElement;
  readonly contextKey: string;
  readonly accessibleLabel: string;
  readonly initialState: ExploreFlowBottomSheetState;
  readonly categoryLabel?: string;
  readonly onDismiss?: () => void;
  readonly isCurrent: () => boolean;
  readonly onBound?: () => void;
  readonly onCancel?: () => void;
}

export interface ExploreFlowBottomSheetController {
  showContextualControls(
    presentation: ExploreFlowBottomSheetContextualControls,
  ): void;
  hideContextualControls(): void;
  getContextualState(): Readonly<{
    dock: HTMLElement;
    contextKey: string;
    state: ExploreFlowBottomSheetState;
  }> | null;
  show(presentation: ExploreFlowBottomSheetPresentation): void;
  hide(): void;
  setState(state: ExploreFlowBottomSheetState): void;
  getState(): ExploreFlowBottomSheetState;
  setStatus(
    status: ExploreFlowBottomSheetStatus,
    text?: string,
    retry?: () => void,
  ): void;
  destroy(): void;
}

export interface ExploreFlowBottomSheetOptions {
  readonly document: Document;
  readonly onStateChange?: (state: ExploreFlowBottomSheetState) => void;
}

type SheetCopy = Readonly<{
  close: string;
  loading: string;
  empty: string;
  unavailable: string;
  loadFailed: string;
  retry: string;
  stateControls: string;
  exploreActions: string;
  tourActions: string;
  states: Readonly<Record<ExploreFlowBottomSheetState, string>>;
}>;
const copyByLanguage = Object.freeze<Record<string, SheetCopy>>({
  pt: {
    close: "Fechar painel",
    loading: "Atualizando o mapa e os resultados…",
    empty: "Nenhum resultado encontrado para este filtro.",
    unavailable:
      "Não foi possível atualizar o mapa agora. Seus filtros foram preservados.",
    loadFailed: "Não foi possível carregar.",
    retry: "Tentar novamente",
    stateControls: "Controles de altura do painel",
    exploreActions: "Ações do local",
    tourActions: "Ações do passeio",
    states: {
      peek: "Mostrar resumo",
      half: "Mostrar conteúdo principal",
      full: "Expandir painel",
    },
  },
  en: {
    close: "Close panel",
    loading: "Updating the map and results…",
    empty: "No results were found for this filter.",
    unavailable:
      "The map could not be updated right now. Your filters were preserved.",
    loadFailed: "Could not load.",
    retry: "Try again",
    stateControls: "Panel height controls",
    exploreActions: "Place actions",
    tourActions: "Tour actions",
    states: {
      peek: "Show summary",
      half: "Show main content",
      full: "Expand panel",
    },
  },
  es: {
    close: "Cerrar panel",
    loading: "Actualizando el mapa y los resultados…",
    empty: "No se encontraron resultados para este filtro.",
    unavailable:
      "No fue posible actualizar el mapa ahora. Tus filtros se conservaron.",
    loadFailed: "No se pudo cargar.",
    retry: "Reintentar",
    stateControls: "Controles de altura del panel",
    exploreActions: "Acciones del lugar",
    tourActions: "Acciones del paseo",
    states: {
      peek: "Mostrar resumen",
      half: "Mostrar contenido principal",
      full: "Expandir panel",
    },
  },
  he: {
    close: "סגירת הלוח",
    loading: "מעדכן את המפה והתוצאות…",
    empty: "לא נמצאו תוצאות למסנן הזה.",
    unavailable: "לא ניתן לעדכן את המפה כרגע. המסננים שלך נשמרו.",
    loadFailed: "לא ניתן לטעון.",
    retry: "נסו שוב",
    stateControls: "פקדי גובה הלוח",
    exploreActions: "פעולות המקום",
    tourActions: "פעולות הסיור",
    states: {
      peek: "הצגת תקציר",
      half: "הצגת התוכן הראשי",
      full: "הרחבת הלוח",
    },
  },
});

function languageKey(document: Document): string {
  const raw = document.documentElement.lang.trim().toLowerCase();
  if (raw.startsWith("en")) return "en";
  if (raw.startsWith("es")) return "es";
  if (raw.startsWith("he")) return "he";
  return "pt";
}

function currentCopy(document: Document): SheetCopy {
  return copyByLanguage[languageKey(document)] ?? copyByLanguage.pt!;
}

function isPrimaryTourAction(value: string): boolean {
  return ["__tour_start__", "__tour_next__", "__tour_finish__"].includes(value);
}

const stateGlyph: Readonly<Record<ExploreFlowBottomSheetState, string>> =
  Object.freeze({
    peek: "⌄",
    half: "—",
    full: "⌃",
  });

function createStateButton(
  document: Document,
  state: ExploreFlowBottomSheetState,
  copy: SheetCopy,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "md-icon-button explore-flow-sheet-state-button";
  button.dataset.sheetStateTarget = state;
  button.setAttribute("aria-label", copy.states[state]);
  button.title = copy.states[state];
  button.textContent = stateGlyph[state];
  return button;
}

export function installExploreFlowBottomSheet({
  document,
  onStateChange,
}: ExploreFlowBottomSheetOptions): ExploreFlowBottomSheetController {
  let destroyed = false;
  const featureStyles = createFeatureStyleGate(document);
  let state: ExploreFlowBottomSheetState = "half";
  let boundDock: HTMLElement | undefined;
  let activeContextKey: string | undefined;
  let requestedContext: ExploreFlowBottomSheetContextualControls | undefined;
  let boundContext: ExploreFlowBottomSheetContextualControls | undefined;
  const sheet = document.createElement("aside");
  sheet.id = "explore-flow-bottom-sheet";
  sheet.className = "md-bottom-sheet md-card explore-flow-bottom-sheet hidden";
  sheet.dataset.sheetState = state;
  sheet.setAttribute("role", "region");
  sheet.setAttribute("aria-hidden", "true");

  const toolbar = document.createElement("div");
  toolbar.className = "explore-flow-sheet-toolbar";
  toolbar.dataset.exploreSheetToolbar = "true";

  const handle = document.createElement("div");
  handle.className = "md-bottom-sheet-handle explore-flow-sheet-drag-handle";
  handle.setAttribute("aria-hidden", "true");

  const stateControls = document.createElement("div");
  stateControls.className = "explore-flow-sheet-state-controls";
  stateControls.setAttribute("role", "group");

  const close = document.createElement("button");
  close.type = "button";
  close.className = "md-icon-button explore-flow-sheet-close";
  close.textContent = "×";

  const category = document.createElement("span");
  category.className = "md-place-detail-header-category";
  category.hidden = true;
  toolbar.append(handle, stateControls, category, close);

  const content = document.createElement("div");
  content.className = "md-bottom-sheet-content explore-flow-sheet-content";

  const heading = document.createElement("h2");
  heading.id = "explore-flow-bottom-sheet-title";
  heading.className = "explore-flow-sheet-title";
  heading.tabIndex = -1;
  sheet.setAttribute("aria-labelledby", heading.id);
  sheet.tabIndex = -1;

  const status = document.createElement("div");
  status.className = "explore-flow-sheet-status hidden";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const richContent = document.createElement("div");
  richContent.className = "explore-flow-sheet-rich";

  const actions = document.createElement("div");
  actions.className = "explore-flow-sheet-actions";
  actions.setAttribute("role", "group");

  content.append(heading, status, richContent, actions);
  sheet.append(toolbar, content);
  document.body.appendChild(sheet);

  let dismissHandler: (() => void) | undefined;
  let activeKind: ExploreFlowBottomSheetKind | undefined;
  let compatibilityMessageSource: HTMLElement | undefined;
  let returnFocusTarget: HTMLElement | null = null;
  const canRestoreFocus = (
    target: HTMLElement | null,
  ): target is HTMLElement => {
    if (!target || !target.isConnected || target === document.body)
      return false;
    for (
      let ancestor: HTMLElement | null = target;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      if (
        ancestor.hidden ||
        ancestor.hasAttribute("inert") ||
        (ancestor as HTMLElement & { inert?: boolean }).inert === true ||
        ancestor.getAttribute("aria-hidden") === "true" ||
        ancestor.getAttribute("aria-disabled") === "true"
      )
        return false;
      const style = document.defaultView?.getComputedStyle(ancestor);
      if (
        style?.display === "none" ||
        style?.visibility === "hidden" ||
        style?.visibility === "collapse"
      )
        return false;
    }
    return !target.matches(":disabled");
  };

  const clearCompatibilityMessageSource = (): void => {
    if (!compatibilityMessageSource) return;
    compatibilityMessageSource.classList.remove(
      "explore-flow-message-compat-source",
    );
    compatibilityMessageSource.removeAttribute("aria-hidden");
    compatibilityMessageSource = undefined;
  };

  const setStatus = (
    nextStatus: ExploreFlowBottomSheetStatus,
    text?: string,
    retry?: () => void,
  ): void => {
    const copy = currentCopy(document);
    sheet.dataset.flowState = nextStatus;
    sheet.setAttribute("aria-busy", String(nextStatus === "loading"));
    status.replaceChildren();
    if (nextStatus === "ready") {
      status.classList.add("hidden");
      return;
    }
    status.classList.remove("hidden");
    if (nextStatus === "loading") {
      const skeleton = document.createElement("span");
      skeleton.className = "md-skeleton explore-flow-sheet-status-skeleton";
      skeleton.setAttribute("aria-hidden", "true");
      status.appendChild(skeleton);
      const sr = document.createElement("span");
      sr.className = "sr-only";
      sr.textContent = text || copy.loading;
      status.appendChild(sr);
      return;
    }
    const message = document.createElement("span");
    message.className = "explore-flow-sheet-status-message";
    message.textContent =
      text || (nextStatus === "empty" ? copy.empty : copy.loadFailed);
    status.appendChild(message);
    if (nextStatus === "error") {
      // The manual requires an explicit recovery affordance that keeps the
      // visitor's filters and camera instead of restarting the journey.
      const hint = document.createElement("span");
      hint.className = "explore-flow-sheet-status-hint";
      hint.textContent = copy.unavailable;
      status.appendChild(hint);
      if (retry) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "md-button explore-flow-sheet-retry";
        button.textContent = copy.retry;
        button.addEventListener("click", () => retry());
        status.appendChild(button);
      }
    }
  };

  const setState = (
    nextState: ExploreFlowBottomSheetState,
    notify = true,
  ): void => {
    if (
      destroyed ||
      (boundDock &&
        (requestedContext !== boundContext || !boundContext?.isCurrent()))
    )
      return;
    const changed = state !== nextState;
    state = nextState;
    sheet.dataset.sheetState = nextState;
    if (boundDock) boundDock.dataset.exploreSheetState = nextState;
    const order: readonly ExploreFlowBottomSheetState[] = [
      "peek",
      "half",
      "full",
    ];
    const current = order.indexOf(nextState);
    for (const child of Array.from(stateControls.children)) {
      if (!(child instanceof HTMLButtonElement)) continue;
      const direction = child.dataset.sheetStep;
      if (direction === "down") child.disabled = current <= 0;
      if (direction === "up") child.disabled = current >= order.length - 1;
      const target = child.dataset.sheetStateTarget as
        ExploreFlowBottomSheetState | undefined;
      if (target) {
        child.disabled = false;
        child.setAttribute("aria-pressed", String(target === nextState));
      }
    }
    if (changed && notify) onStateChange?.(nextState);
  };

  let dragStartY: number | null = null;
  let dragPointerId: number | null = null;
  const resetDrag = (): void => {
    const pointerId = dragPointerId;
    dragStartY = null;
    dragPointerId = null;
    if (pointerId !== null && handle.hasPointerCapture?.(pointerId)) {
      handle.releasePointerCapture(pointerId);
    }
  };
  const detachDock = (): void => {
    if (!boundDock) return;
    delete boundDock.dataset.exploreSheetState;
    delete boundDock.dataset.exploreSheetKind;
    delete boundDock.dataset.exploreSheetLabel;
    boundDock = undefined;
    activeContextKey = undefined;
    boundContext = undefined;
    sheet.prepend(toolbar);
    close.hidden = false;
    category.hidden = true;
    category.textContent = "";
  };
  const dragStep = (direction: "up" | "down"): void => {
    const order: readonly ExploreFlowBottomSheetState[] = [
      "peek",
      "half",
      "full",
    ];
    const current = order.indexOf(state);
    const offset = direction === "up" ? 1 : -1;
    const next =
      order[Math.min(order.length - 1, Math.max(0, current + offset))];
    if (next) setState(next);
  };
  handle.addEventListener("pointerdown", (event) => {
    if (
      destroyed ||
      activeKind !== "explore" ||
      (boundDock &&
        (requestedContext !== boundContext || !boundContext?.isCurrent()))
    )
      return;
    resetDrag();
    dragStartY = event.clientY;
    dragPointerId = event.pointerId;
    handle.setPointerCapture?.(event.pointerId);
  });
  handle.addEventListener("pointerup", (event) => {
    if (dragStartY === null || dragPointerId !== event.pointerId) return;
    const delta = event.clientY - dragStartY;
    resetDrag();
    if (Math.abs(delta) < 36) return;
    dragStep(delta < 0 ? "up" : "down");
  });
  const cancelPointer = (event: PointerEvent): void => {
    if (event.pointerId === dragPointerId) resetDrag();
  };
  handle.addEventListener("pointercancel", cancelPointer);
  handle.addEventListener("lostpointercapture", cancelPointer);

  const rebuildStateControls = (kind: ExploreFlowBottomSheetKind): void => {
    const copy = currentCopy(document);
    stateControls.setAttribute("aria-label", copy.stateControls);
    actions.setAttribute(
      "aria-label",
      kind === "tour" ? copy.tourActions : copy.exploreActions,
    );
    stateControls.replaceChildren();
    for (const target of ["peek", "half", "full"] as const) {
      const button = createStateButton(document, target, copy);
      button.addEventListener("click", () => {
        if (button.isConnected && activeKind) setState(target);
      });
      stateControls.appendChild(button);
    }
    close.setAttribute("aria-label", copy.close);
    close.title = copy.close;
    setState(state, false);
  };

  const render = (presentation: ExploreFlowBottomSheetPresentation): void => {
    resetDrag();
    detachDock();
    const opening = sheet.classList.contains("hidden");
    dismissHandler = presentation.onDismiss;
    clearCompatibilityMessageSource();
    compatibilityMessageSource = presentation.messageSource;
    if (compatibilityMessageSource) {
      compatibilityMessageSource.classList.add(
        "explore-flow-message-compat-source",
      );
      compatibilityMessageSource.setAttribute("aria-hidden", "true");
    }
    activeKind = presentation.kind;
    rebuildStateControls(presentation.kind);
    sheet.dataset.flowKind = presentation.kind;
    heading.textContent = presentation.accessibleLabel;
    setStatus(
      presentation.status ?? "ready",
      presentation.statusText,
      presentation.onRetry,
    );

    richContent.replaceChildren();
    if (presentation.content) {
      presentation.content.classList.add("md-card");
      richContent.appendChild(presentation.content);
    }
    richContent.classList.toggle("hidden", richContent.childElementCount === 0);
    actions.replaceChildren(presentation.source);
    presentation.source.classList.add("explore-flow-sheet-source");
    presentation.source.removeAttribute("aria-hidden");
    for (const button of Array.from(
      presentation.source.querySelectorAll<HTMLButtonElement>(
        ".assistant-option-btn",
      ),
    )) {
      const primary =
        presentation.kind === "tour" &&
        isPrimaryTourAction(button.dataset.value ?? "");
      button.classList.add(
        "md-button",
        primary ? "md-button--primary" : "md-button--secondary",
        "explore-flow-sheet-option",
      );
      button.classList.toggle("explore-flow-sheet-option--primary", primary);
    }

    sheet.classList.remove("hidden");
    sheet.setAttribute("aria-hidden", "false");
    if (opening) heading.focus({ preventScroll: true });
  };

  close.addEventListener("click", () => {
    if (boundDock) {
      if (
        requestedContext === boundContext &&
        boundContext?.isCurrent() &&
        !close.hidden
      )
        boundContext.onDismiss?.();
      return;
    }
    dismissHandler?.();
  });

  return Object.freeze({
    showContextualControls(
      presentation: ExploreFlowBottomSheetContextualControls,
    ): void {
      if (destroyed || !presentation.isCurrent()) return;
      resetDrag();
      const previous = requestedContext;
      requestedContext = presentation;
      featureStyles.run(
        () => {
          if (
            destroyed ||
            requestedContext !== presentation ||
            !presentation.dock.isConnected ||
            !presentation.isCurrent()
          ) {
            if (requestedContext === presentation) {
              requestedContext = undefined;
              detachDock();
              activeKind = undefined;
              presentation.onCancel?.();
            }
            return;
          }
          const sameContext =
            boundDock === presentation.dock &&
            activeContextKey === presentation.contextKey &&
            activeKind === "explore";
          const focused = document.activeElement;
          const focusState =
            focused instanceof HTMLButtonElement &&
            stateControls.contains(focused)
              ? focused.dataset.sheetStateTarget
              : undefined;
          if (boundDock !== presentation.dock) detachDock();
          clearCompatibilityMessageSource();
          returnFocusTarget = null;
          dismissHandler = undefined;
          activeKind = "explore";
          boundDock = presentation.dock;
          boundContext = presentation;
          activeContextKey = presentation.contextKey;
          sheet.dataset.flowKind = "explore";
          sheet.classList.add("hidden");
          sheet.setAttribute("aria-hidden", "true");
          boundDock.dataset.exploreSheetKind = "explore";
          boundDock.dataset.exploreSheetLabel = presentation.accessibleLabel;
          if (toolbar.parentElement !== boundDock) boundDock.prepend(toolbar);
          close.hidden = !presentation.onDismiss;
          category.textContent = presentation.categoryLabel ?? "";
          category.hidden = !category.textContent;
          if (!sameContext) setState(presentation.initialState, false);
          rebuildStateControls("explore");
          if (sameContext && focusState) {
            Array.from(stateControls.children)
              .find(
                (child): child is HTMLButtonElement =>
                  child instanceof HTMLButtonElement &&
                  child.dataset.sheetStateTarget === focusState,
              )
              ?.focus({ preventScroll: true });
          }
          if (requestedContext === presentation && presentation.isCurrent())
            presentation.onBound?.();
        },
        () => {
          if (requestedContext !== presentation) return;
          requestedContext = undefined;
          detachDock();
          activeKind = undefined;
          presentation.onCancel?.();
        },
      );
      if (previous && previous.contextKey !== presentation.contextKey)
        previous.onCancel?.();
    },
    hideContextualControls(): void {
      if (!requestedContext && !boundContext) return;
      const previous = requestedContext;
      requestedContext = undefined;
      featureStyles.cancel();
      resetDrag();
      detachDock();
      activeKind = undefined;
      previous?.onCancel?.();
    },
    getContextualState() {
      if (
        destroyed ||
        !boundDock?.isConnected ||
        !boundContext ||
        requestedContext !== boundContext ||
        !boundContext.isCurrent() ||
        activeKind !== "explore"
      )
        return null;
      return Object.freeze({
        dock: boundDock,
        contextKey: boundContext.contextKey,
        state,
      });
    },
    show(presentation: ExploreFlowBottomSheetPresentation): void {
      if (destroyed) return;
      const previous = requestedContext;
      requestedContext = undefined;
      resetDrag();
      detachDock();
      previous?.onCancel?.();
      if (sheet.classList.contains("hidden")) {
        const activeElement = document.activeElement;
        returnFocusTarget =
          activeElement instanceof HTMLElement &&
          !sheet.contains(activeElement) &&
          canRestoreFocus(activeElement)
            ? activeElement
            : null;
      }
      featureStyles.run(() => {
        if (!destroyed) render(presentation);
      });
    },
    hide(): void {
      const previous = requestedContext;
      requestedContext = undefined;
      featureStyles.cancel();
      resetDrag();
      detachDock();
      previous?.onCancel?.();
      if (destroyed) return;
      dismissHandler = undefined;
      activeKind = undefined;
      const focusTarget = returnFocusTarget;
      returnFocusTarget = null;
      clearCompatibilityMessageSource();
      sheet.classList.add("hidden");
      sheet.setAttribute("aria-hidden", "true");
      delete sheet.dataset.flowKind;
      if (canRestoreFocus(focusTarget) && !sheet.contains(focusTarget))
        focusTarget.focus({ preventScroll: true });
    },
    setState,
    getState(): ExploreFlowBottomSheetState {
      return state;
    },
    setStatus,
    destroy(): void {
      const previous = requestedContext;
      requestedContext = undefined;
      featureStyles.cancel();
      resetDrag();
      detachDock();
      previous?.onCancel?.();
      if (destroyed) return;
      clearCompatibilityMessageSource();
      destroyed = true;
      dismissHandler = undefined;
      activeKind = undefined;
      returnFocusTarget = null;
      sheet.remove();
    },
  });
}
