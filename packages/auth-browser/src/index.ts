import type { AuthRole } from "@touristic/auth";

const protectedPrefixes = Object.freeze([
  "/api/dashboard",
  "/api/admin/v1",
  "/api/offers",
  "/api/business",
  "/api/crm",
  "/api/ticketing",
  "/api/payments/v1/subscriptions",
]);
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const csrfStorageKey = "md_dashboard_csrf";

export interface DashboardSessionResponse {
  readonly authenticated: true;
  readonly csrfToken: string;
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly role: AuthRole;
    readonly canonicalRole?: string;
    readonly capabilities?: readonly string[];
    readonly businessIds: readonly string[];
  };
}

export interface DashboardLoginCredentials {
  readonly email: string;
  readonly password: string;
}

export interface BrowserStoragePort {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

export interface BrowserLocationPort {
  readonly origin: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash?: string;
  readonly replace: (url: string) => void;
}

export interface DashboardAuthClientOptions {
  readonly fetchFn: typeof fetch;
  readonly storage: BrowserStoragePort;
  readonly location: BrowserLocationPort;
  readonly demoMode?: boolean;
}

export interface DashboardAuthClient {
  readonly login: (
    credentials: DashboardLoginCredentials,
  ) => Promise<DashboardSessionResponse>;
  readonly getSession: (
    force?: boolean,
  ) => Promise<DashboardSessionResponse | null>;
  readonly secureFetch: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  readonly logout: () => Promise<boolean>;
}

function requestUrl(input: RequestInfo | URL, origin: string): URL | null {
  try {
    const value =
      typeof input === "string" || input instanceof URL ? input : input.url;
    return new URL(value, origin);
  } catch {
    return null;
  }
}

function isProtectedRequest(input: RequestInfo | URL, origin: string): boolean {
  const url = requestUrl(input, origin);
  return Boolean(
    url &&
    url.origin === origin &&
    protectedPrefixes.some((prefix) => url.pathname.startsWith(prefix)),
  );
}

function isLoginRequest(input: RequestInfo | URL, origin: string): boolean {
  return requestUrl(input, origin)?.pathname === "/api/dashboard/auth/login";
}

export function isAffiliatePortalPath(pathname: string): boolean {
  return (
    pathname === "/affiliate-portal.html" ||
    pathname === "/apps/morro-digital-platform/public/affiliate-portal.html"
  );
}

export function safeLoginUrl(location: BrowserLocationPort): string {
  const current = `${location.pathname}${location.search}${location.hash ?? ""}`;
  const returnPath =
    current.startsWith("/dashboard/") ||
    current.startsWith("/apps/admin-crm/") ||
    current.startsWith("/apps/control-center/") ||
    isAffiliatePortalPath(location.pathname) ||
    current === "/tickets.html"
      ? current
      : "/dashboard/index-v3-improved.html";
  return `/dashboard/login.html?return=${encodeURIComponent(returnPath)}`;
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.method.toUpperCase();
  }
  return "GET";
}

function requestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  if (init?.headers) return new Headers(init.headers);
  if (typeof Request !== "undefined" && input instanceof Request) {
    return new Headers(input.headers);
  }
  return new Headers();
}

// Snapshot the authority associated with the token, independent of mutable response objects.
function sessionBinding(session: DashboardSessionResponse): string | null {
  const user = session?.user;
  const valid = (value: unknown) =>
    typeof value === "string" && value.length > 0 && value.trim() === value;
  const list = (value: unknown) => Array.isArray(value) && value.every(valid);
  if (
    session?.authenticated !== true ||
    !valid(session.csrfToken) ||
    !valid(user?.id) ||
    !valid(user?.role) ||
    !list(user?.businessIds) ||
    (user.canonicalRole !== undefined && !valid(user.canonicalRole)) ||
    (user.capabilities !== undefined && !list(user.capabilities))
  )
    return null;
  return JSON.stringify([
    user.id,
    user.role,
    user.canonicalRole,
    [...user.businessIds].sort(),
    user.capabilities && [...user.capabilities].sort(),
  ]);
}

export function createDashboardAuthClient(
  options: DashboardAuthClientOptions,
): DashboardAuthClient & { readonly captureAuthGuard: () => () => void } {
  const { fetchFn, storage, location, demoMode = false } = options;
  let sessionPromise: Promise<DashboardSessionResponse | null> | null = null;
  let authGeneration = 0;
  let binding: string | null = null;
  let csrfToken = storage.getItem(csrfStorageKey) ?? "";

  function invalidateSession(): never {
    authGeneration += 1;
    binding = null;
    csrfToken = "";
    sessionPromise = null;
    storage.removeItem(csrfStorageKey);
    throw new DOMException("Authentication changed", "AbortError");
  }

  function assertCurrent(generation: number): void {
    if (generation !== authGeneration)
      throw new DOMException("Authentication changed", "AbortError");
  }

  async function login(
    credentials: DashboardLoginCredentials,
  ): Promise<DashboardSessionResponse> {
    const generation = authGeneration;
    const response = await fetchFn("/api/dashboard/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: credentials.email,
        password: credentials.password,
      }),
    });
    const data = (await response.json().catch(() => ({}))) as Partial<
      DashboardSessionResponse & { message: string }
    >;
    assertCurrent(generation);
    if (!response.ok || data.authenticated !== true || !data.csrfToken) {
      csrfToken = "";
      sessionPromise = null;
      storage.removeItem(csrfStorageKey);
      throw new Error(
        typeof data.message === "string" && data.message.trim()
          ? data.message
          : "Não foi possível entrar.",
      );
    }

    const session = data as DashboardSessionResponse;
    authGeneration += 1;
    binding = sessionBinding(session);
    csrfToken = session.csrfToken;
    storage.setItem(csrfStorageKey, csrfToken);
    sessionPromise = Promise.resolve(session);
    return session;
  }

  async function getSession(
    force = false,
  ): Promise<DashboardSessionResponse | null> {
    if (demoMode) return null;
    if (!force && sessionPromise) return sessionPromise;

    const generation = authGeneration;
    sessionPromise = fetchFn("/api/dashboard/auth/session", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      cache: "no-store",
    })
      .then(async (response) => {
        if (response.status === 401) throw new Error("AUTH_REQUIRED");
        if (!response.ok) throw new Error(`SESSION_HTTP_${response.status}`);
        const data = (await response.json()) as DashboardSessionResponse;
        if (generation !== authGeneration) throw new Error("AUTH_REQUIRED");
        const next = sessionBinding(data);
        if (binding !== null && binding !== next) {
          invalidateSession();
        }
        binding = next;
        csrfToken = typeof data.csrfToken === "string" ? data.csrfToken : "";
        if (csrfToken) storage.setItem(csrfStorageKey, csrfToken);
        return data;
      })
      .catch((error: unknown) => {
        if (generation !== authGeneration) throw error;
        sessionPromise = null;
        csrfToken = "";
        storage.removeItem(csrfStorageKey);
        throw error;
      });

    return sessionPromise;
  }

  async function secureFetch(
    input: RequestInfo | URL,
    init: RequestInit = {},
    retry = true,
  ): Promise<Response> {
    if (
      !isProtectedRequest(input, location.origin) ||
      isLoginRequest(input, location.origin)
    ) {
      return fetchFn(input, init);
    }

    const generation = authGeneration;
    const method = requestMethod(input, init);
    const headers = requestHeaders(input, init);
    const requestInit: RequestInit = {
      ...init,
      method,
      headers,
      credentials: "same-origin",
    };

    if (!safeMethods.has(method) && !demoMode) {
      if (!csrfToken) await getSession();
      assertCurrent(generation);
      headers.set("X-CSRF-Token", csrfToken);
    }

    const originalBinding = binding;
    const response = await fetchFn(input, requestInit);
    assertCurrent(generation);
    if (response.status === 401 && !demoMode) {
      storage.removeItem(csrfStorageKey);
      csrfToken = "";
      location.replace(safeLoginUrl(location));
      return response;
    }

    if (
      response.status === 403 &&
      retry &&
      !safeMethods.has(method) &&
      !demoMode
    ) {
      const body = (await response
        .clone()
        .json()
        .catch(() => ({}))) as { error?: unknown };
      assertCurrent(generation);
      if (body.error === "INVALID_CSRF") {
        if (originalBinding === null || binding !== originalBinding)
          invalidateSession();
        await getSession(true);
        assertCurrent(generation);
        if (binding !== originalBinding || !csrfToken) invalidateSession();
        return secureFetch(input, init, false);
      }
    }

    return response;
  }

  async function logout(): Promise<boolean> {
    const generation = authGeneration;
    let response: Response;
    try {
      if (!csrfToken && !demoMode) await getSession();
      if (generation !== authGeneration) return false;
      response = await secureFetch("/api/dashboard/auth/logout", {
        method: "POST",
      });
    } catch (error) {
      if (generation !== authGeneration) return false;
      throw error;
    }
    if (generation !== authGeneration) return false;
    if (response.ok) {
      authGeneration += 1;
      binding = null;
      sessionPromise = null;
    }
    storage.removeItem(csrfStorageKey);
    csrfToken = "";
    if (response.ok) location.replace("/dashboard/login.html");
    return response.ok;
  }

  function captureAuthGuard(): () => void {
    const generation = authGeneration;
    return () => assertCurrent(generation);
  }

  return Object.freeze({
    login,
    getSession,
    secureFetch,
    logout,
    captureAuthGuard,
  });
}
