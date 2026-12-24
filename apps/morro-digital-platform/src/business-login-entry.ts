import {
  createDashboardAuthClient,
  isAffiliatePortalPath,
  UnitSelectionRequired,
  type UnitChoice,
} from "@touristic/auth-browser";

const legacyDashboardPath = "/dashboard/index-v3-improved.html";
const defaultDashboardPath =
  "/apps/morro-digital-platform/public/business-dashboard.html";

export function safeBusinessDashboardReturnPath(search: string): string {
  const value =
    new URLSearchParams(search).get("return") ?? defaultDashboardPath;
  const allowedInternalPath =
    value.startsWith("/dashboard/") ||
    value.startsWith("/apps/admin-crm/") ||
    value.startsWith("/apps/control-center/") ||
    value.startsWith(defaultDashboardPath) ||
    isAffiliatePortalPath(value.split(/[?#]/u, 1)[0] ?? "");
  if (
    !allowedInternalPath ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /%(?:2e|2f|5c)/iu.test(value)
  ) {
    return defaultDashboardPath;
  }
  if (value.startsWith(legacyDashboardPath)) {
    return `${defaultDashboardPath}${value.slice(legacyDashboardPath.length)}`;
  }
  return value;
}

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing Business login element: ${selector}`);
  return element;
}

export function mountBusinessLogin(): void {
  const form = requiredElement<HTMLFormElement>("#login-form");
  const email = requiredElement<HTMLInputElement>("#email");
  const password = requiredElement<HTMLInputElement>("#password");
  const submit = requiredElement<HTMLButtonElement>("#submit");
  const message = requiredElement<HTMLElement>("#message");

  let generation = 0;
  let ownerEmail = "";
  let picker: HTMLSelectElement | undefined;
  let panel: HTMLElement | undefined;
  const choices = new Map<HTMLOptionElement, UnitChoice>();
  function reset() {
    generation++;
    ownerEmail = "";
    panel?.remove();
    panel = picker = undefined;
    choices.clear();
    password.value = "";
    message.hidden = true;
    message.textContent = "";
    submit.disabled = false;
    submit.textContent = "Entrar com segurança";
  }
  email.addEventListener("input", reset);
  window.addEventListener("pagehide", reset);

  async function handleSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (submit.disabled) return;
    const option = picker?.selectedOptions[0];
    const unit = option && choices.get(option);
    if (picker && (!unit || ownerEmail !== email.value)) {
      reset();
      return;
    }
    if (!password.value) return;
    const ticket = ++generation;
    const identity = email.value;
    message.hidden = true;
    submit.disabled = true;
    if (picker) picker.disabled = true;
    submit.textContent = "Verificando...";
    const current = () => ticket === generation && identity === email.value;
    try {
      const deferred = new Map<string, string>();
      const auth = createDashboardAuthClient({
        fetchFn: window.fetch.bind(window),
        storage: {
          getItem: (key) => window.sessionStorage.getItem(key),
          setItem: (key, value) => {
            if (current()) deferred.set(key, value);
          },
          removeItem: (key) => {
            deferred.delete(key);
            if (current()) window.sessionStorage.removeItem(key);
          },
        },
        location: {
          origin: window.location.origin,
          pathname: window.location.pathname,
          search: window.location.search,
          replace: (url) => {
            if (current()) window.location.replace(url);
          },
        },
      });
      const pending = auth.login({
        email: identity,
        password: password.value,
        ...(unit && {
          selection: {
            businessId: unit.businessId,
            placeId: unit.placeId,
            destinationId: unit.destinationId,
          },
        }),
      });
      password.value = "";
      await pending;
      if (!current()) return;
      if (unit && !(await auth.getSession(true))) throw Error();
      if (!current()) return;
      for (const [key, value] of deferred)
        window.sessionStorage.setItem(key, value);
      reset();
      window.location.replace(
        safeBusinessDashboardReturnPath(window.location.search),
      );
    } catch (error) {
      if (!current()) return;
      reset();
      if (error instanceof UnitSelectionRequired) {
        panel = document.createElement("div");
        const label = document.createElement("label");
        label.textContent = "Selecione a unidade";
        picker = document.createElement("select");
        picker.required = true;
        ownerEmail = identity;
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Escolha uma unidade";
        picker.append(placeholder);
        for (const choice of error.units) {
          const item = document.createElement("option");
          item.value = String(choices.size + 1);
          item.textContent =
            choice.label +
            " — " +
            choice.placeId +
            " · " +
            {
              BUSINESS_OWNER: "Titular",
              BUSINESS_MANAGER: "Gerente",
              BUSINESS_VIEWER: "Visualizador",
            }[choice.role];
          choices.set(item, choice);
          picker.append(item);
        }
        label.append(picker);
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.textContent = "Cancelar";
        cancel.addEventListener("click", reset);
        panel.append(label, cancel);
        submit.before(panel);
        picker.focus();
        message.textContent = "Escolha a unidade e digite a senha novamente.";
      } else {
        message.textContent =
          error instanceof Error && error.message
            ? error.message
            : "Falha de autenticação.";
      }
      message.hidden = false;
    }
  }
  form.addEventListener("submit", (event) => {
    void handleSubmit(event);
  });
}

if (typeof document !== "undefined") mountBusinessLogin();
