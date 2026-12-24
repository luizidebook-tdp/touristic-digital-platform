import { describe, expect, it, vi } from "vitest";

import { createDashboardAuthClient, UnitSelectionRequired } from "./index.js";

function storageFixture(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    port: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    },
    values,
  };
}

function locationFixture(pathname = "/dashboard/index.html", search = "") {
  const replace = vi.fn();
  return {
    port: {
      origin: "https://morro.example",
      pathname,
      search,
      replace,
    },
    replace,
  };
}

function sessionResponse(csrfToken = "csrf-1") {
  return new Response(
    JSON.stringify({
      authenticated: true,
      csrfToken,
      user: {
        id: "user-1",
        email: "owner@example.com",
        role: "owner",
        businessIds: ["toca-do-morcego"],
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("M48 browser auth adapter", () => {
  it("logs in through the same-origin Auth boundary and caches the safe session projection", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(sessionResponse("csrf-login"));
    const storage = storageFixture();
    const location = locationFixture("/dashboard/login.html");
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });

    const session = await client.login({
      email: "owner@example.com",
      password: "secret",
    });
    const cached = await client.getSession();

    expect(session.user.email).toBe("owner@example.com");
    expect(cached).toBe(session);
    expect(storage.values.get("md_dashboard_csrf")).toBe("csrf-login");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith("/api/dashboard/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "owner@example.com", password: "secret" }),
    });
  });

  it("fails login without retaining stale browser CSRF state", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ message: "E-mail ou senha inválidos." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const storage = storageFixture({ md_dashboard_csrf: "stale" });
    const location = locationFixture("/dashboard/login.html");
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });

    await expect(
      client.login({ email: "owner@example.com", password: "wrong" }),
    ).rejects.toThrow("E-mail ou senha inválidos.");
    expect(storage.values.has("md_dashboard_csrf")).toBe(false);
  });

  it("loads and caches the browser-safe session projection", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(sessionResponse());
    const storage = storageFixture();
    const location = locationFixture();
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });

    const first = await client.getSession();
    const second = await client.getSession();

    expect(first?.user.email).toBe("owner@example.com");
    expect(second).toBe(first);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(storage.values.get("md_dashboard_csrf")).toBe("csrf-1");
  });

  it("attaches same-origin credentials and CSRF to protected mutations", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const storage = storageFixture({ md_dashboard_csrf: "csrf-existing" });
    const location = locationFixture();
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });

    await client.secureFetch("/api/dashboard/offers", { method: "POST" });

    const [, init] = fetchFn.mock.calls[0] ?? [];
    expect(init?.credentials).toBe("same-origin");
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe(
      "csrf-existing",
    );
  });

  it("does not intercept unprotected or login requests", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const storage = storageFixture();
    const location = locationFixture();
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });

    await client.secureFetch("/api/weather");
    await client.secureFetch("/api/dashboard/auth/login", { method: "POST" });

    expect(fetchFn).toHaveBeenNthCalledWith(1, "/api/weather", {});
    expect(fetchFn).toHaveBeenNthCalledWith(2, "/api/dashboard/auth/login", {
      method: "POST",
    });
  });

  it("redirects 401 to a dashboard-scoped return path", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 401 }));
    const storage = storageFixture({ md_dashboard_csrf: "csrf-existing" });
    const location = locationFixture("/dashboard/metrics.html", "?tab=1");
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });

    await client.secureFetch("/api/dashboard/metrics");

    expect(storage.values.has("md_dashboard_csrf")).toBe(false);
    expect(location.replace).toHaveBeenCalledWith(
      "/dashboard/login.html?return=%2Fdashboard%2Fmetrics.html%3Ftab%3D1",
    );
  });

  it("refreshes CSRF and retries an unsafe request exactly once", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse("csrf-stale"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "INVALID_CSRF" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(sessionResponse("csrf-refreshed"))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const storage = storageFixture();
    const location = locationFixture();
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });

    await client.getSession();
    const response = await client.secureFetch("/api/dashboard/offers", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(4);
    const [, retryInit] = fetchFn.mock.calls[3] ?? [];
    expect(new Headers(retryInit?.headers).get("X-CSRF-Token")).toBe(
      "csrf-refreshed",
    );
  });

  it("logs out through the protected mutation and clears browser CSRF state", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const storage = storageFixture({ md_dashboard_csrf: "csrf-existing" });
    const location = locationFixture();
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });

    expect(await client.logout()).toBe(true);
    expect(storage.values.has("md_dashboard_csrf")).toBe(false);
    expect(location.replace).toHaveBeenCalledWith("/dashboard/login.html");
  });
});

it.each([401, 403, 429, 500, 503])(
  "retries session lookup after HTTP %i without navigating",
  async (status) => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(sessionResponse());
    const location = locationFixture();
    const client = createDashboardAuthClient({
      fetchFn,
      location: location.port,
      storage: storageFixture().port,
    });
    await expect(client.getSession()).rejects.toThrow(
      status === 401 ? "AUTH_REQUIRED" : "SESSION_HTTP_" + status,
    );
    expect(location.replace).not.toHaveBeenCalled();
    expect((await client.getSession())?.authenticated).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  },
);

describe("logout generation", () => {
  async function signedIn() {
    const storage = storageFixture();
    const location = locationFixture();
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse());
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });
    const a = await client.login({
      email: "owner@example.com",
      password: "fixture",
    });
    const loginB = () => {
      fetchFn.mockResolvedValueOnce(
        Response.json({
          authenticated: true,
          csrfToken: "csrf-b",
          user: { ...a.user, id: "user-b", email: "b@example.com" },
        }),
      );
      return client.login({ email: "b@example.com", password: "fixture" });
    };
    return { a, client, fetchFn, storage, location, loginB };
  }

  it("revalidates after logout before redirect completes", async () => {
    const { client, fetchFn, storage, location, loginB } = await signedIn();
    fetchFn
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await client.logout()).toBe(true);
    expect(location.replace).toHaveBeenCalledWith("/dashboard/login.html");
    expect(storage.values.has("md_dashboard_csrf")).toBe(false);
    await expect(client.getSession()).rejects.toThrow("AUTH_REQUIRED");
    expect(fetchFn).toHaveBeenLastCalledWith(
      "/api/dashboard/auth/session",
      expect.objectContaining({ method: "GET", cache: "no-store" }),
    );
    const b = await loginB();
    expect(await client.getSession()).toBe(b);
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it.each([200, 401])(
    "ignores late A status %i after login B",
    async (status) => {
      const { client, fetchFn, storage, loginB } = await signedIn();
      let release!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        release = resolve;
      });
      fetchFn
        .mockReturnValueOnce(pending)
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const old = client.getSession(true);
      expect(await client.logout()).toBe(true);
      const b = await loginB();
      release(
        status === 200 ? sessionResponse() : new Response(null, { status }),
      );
      await expect(old).rejects.toThrow("AUTH_REQUIRED");
      expect(storage.values.get("md_dashboard_csrf")).toBe("csrf-b");
      expect(await client.getSession()).toBe(b);
      expect(fetchFn).toHaveBeenCalledTimes(4);
    },
  );

  it("preserves existing logout failure behavior on 503", async () => {
    const { a, client, fetchFn, storage, location } = await signedIn();
    fetchFn.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await client.logout()).toBe(false);
    expect(location.replace).not.toHaveBeenCalled();
    expect(storage.values.has("md_dashboard_csrf")).toBe(false);
    expect(await client.getSession()).toBe(a);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  const intent = "/api/business/demo/intent";
  const request = { method: "POST", body: "intent-A" };
  const invalidCsrf = () =>
    Response.json({ error: "INVALID_CSRF" }, { status: 403 });
  const success = () => new Response(null, { status: 204 });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  type Fixture = Awaited<ReturnType<typeof signedIn>>;
  async function expectB(h: Fixture, redirects = 0) {
    expect(h.location.replace).toHaveBeenCalledTimes(redirects);
    expect(h.storage.values.get("md_dashboard_csrf")).toBe("csrf-b");
    expect((await h.client.getSession())?.user.id).toBe("user-b");
  }

  it.each([401, 403])(
    "blocks late protected status %i after logout A and login B",
    async (status) => {
      const h = await signedIn();
      const gate = deferred<Response>();
      h.fetchFn
        .mockReturnValueOnce(gate.promise)
        .mockResolvedValueOnce(success());
      const old = h.client.secureFetch(intent, request);
      expect(await h.client.logout()).toBe(true);
      await h.loginB();
      h.fetchFn
        .mockResolvedValueOnce(sessionResponse("refresh-b"))
        .mockResolvedValueOnce(success());
      gate.resolve(
        status === 403 ? invalidCsrf() : new Response(null, { status }),
      );
      await expect(old).rejects.toMatchObject({ name: "AbortError" });
      await expectB(h, 1);
      expect(h.fetchFn.mock.calls.map(([url]) => url)).toEqual([
        "/api/dashboard/auth/login",
        intent,
        "/api/dashboard/auth/logout",
        "/api/dashboard/auth/login",
      ]);
      expect(
        new Headers(h.fetchFn.mock.calls[1]?.[1]?.headers).get("X-CSRF-Token"),
      ).toBe("csrf-1");
    },
  );

  it("ignores successful logout A after login B", async () => {
    const h = await signedIn();
    const gate = deferred<Response>();
    h.fetchFn.mockReturnValueOnce(gate.promise);
    const old = h.client.logout();
    await h.loginB();
    gate.resolve(success());
    expect(await old).toBe(false);
    await expectB(h);
    expect(h.fetchFn).toHaveBeenCalledTimes(3);
  });

  it("blocks retry when B logs in during A's 403 body read", async () => {
    const h = await signedIn();
    const started = deferred<boolean>();
    const body = deferred<{ error: string }>();
    const response = invalidCsrf();
    const clone = response.clone();
    vi.spyOn(response, "clone").mockReturnValue(clone);
    vi.spyOn(clone, "json").mockImplementation(() => {
      started.resolve(true);
      return body.promise;
    });
    h.fetchFn.mockResolvedValueOnce(response);
    const old = h.client.secureFetch(intent, request);
    await started.promise;
    await h.loginB();
    body.resolve({ error: "INVALID_CSRF" });
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    await expectB(h);
    expect(h.fetchFn).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["subject", { id: "user-b" }],
    ["business scope", { businessIds: ["other"] }],
    ["role", { role: "BUSINESS_VIEWER" }],
    ["capabilities", { capabilities: ["crm.read"] }],
    ["unknown subject", { id: "" }],
    ["missing scope", { businessIds: undefined }],
  ] as const)(
    "blocks cross-tab CSRF replay on changed %s",
    async (_, change) => {
      const h = await signedIn();
      const guard = h.client.captureAuthGuard();
      h.fetchFn
        .mockResolvedValueOnce(invalidCsrf())
        .mockResolvedValueOnce(
          Response.json({
            ...h.a,
            csrfToken: "csrf-b",
            user: { ...h.a.user, ...change },
          }),
        )
        .mockResolvedValueOnce(success());
      await expect(h.client.secureFetch(intent, request)).rejects.toMatchObject(
        { name: "AbortError" },
      );
      expect(
        h.fetchFn.mock.calls.filter(([url]) => url === intent),
      ).toHaveLength(1);
      expect(h.storage.values.has("md_dashboard_csrf")).toBe(false);
      expect(guard).toThrow();
    },
  );

  it("blocks cross-tab CSRF replay with only a stored token", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(invalidCsrf())
      .mockResolvedValueOnce(sessionResponse("new"))
      .mockResolvedValueOnce(success());
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storageFixture({ md_dashboard_csrf: "old" }).port,
      location: locationFixture().port,
    });
    await expect(client.secureFetch(intent, request)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("retries once with refreshed CSRF in the current session", async () => {
    const h = await signedIn();
    h.fetchFn
      .mockResolvedValueOnce(invalidCsrf())
      .mockResolvedValueOnce(sessionResponse("fresh"))
      .mockResolvedValueOnce(success());
    expect((await h.client.secureFetch(intent, request)).status).toBe(204);
    const writes = h.fetchFn.mock.calls.filter(([url]) => url === intent);
    expect(
      writes.map(([, init]) => [
        init?.body,
        new Headers(init?.headers).get("X-CSRF-Token"),
      ]),
    ).toEqual([
      ["intent-A", "csrf-1"],
      ["intent-A", "fresh"],
    ]);
    expect(h.fetchFn).toHaveBeenCalledTimes(4);
  });

  it.each([200, 401])(
    "current 401 invalidates a concurrent read returning %i before navigation",
    async (status) => {
      const { a, client, fetchFn, storage, location } = await signedIn();
      const oldGuard = client.captureAuthGuard();
      const late = deferred<Response>();
      const unauthorized = new Response(null, { status: 401 });
      fetchFn
        .mockReturnValueOnce(late.promise)
        .mockResolvedValueOnce(unauthorized)
        .mockResolvedValueOnce(
          Response.json({
            ...a,
            csrfToken: "csrf-b",
            user: { ...a.user, id: "user-b" },
          }),
        );
      const pending = client.secureFetch("/api/crm/fixture");
      expect(await client.secureFetch(intent)).toBe(unauthorized);
      expect(location.replace).toHaveBeenCalledTimes(1);
      expect(storage.values.size).toBe(0);
      expect(oldGuard).toThrow();
      const current = await client.getSession();
      expect(current?.user.id).toBe("user-b");
      const newGuard = client.captureAuthGuard();
      late.resolve(new Response(null, { status }));
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(newGuard).not.toThrow();
      expect(await client.getSession()).toBe(current);
      expect(storage.values.get("md_dashboard_csrf")).toBe("csrf-b");
      expect(location.replace).toHaveBeenCalledTimes(1);
      expect(fetchFn).toHaveBeenCalledTimes(4);
    },
  );

  it("redirects on current protected 401", async () => {
    const h = await signedIn();
    h.fetchFn.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await h.client.secureFetch(intent, request)).status).toBe(401);
    expect(h.location.replace).toHaveBeenCalledTimes(1);
    expect(h.storage.values.has("md_dashboard_csrf")).toBe(false);
  });

  it("blocks replay when B logs in during forced refresh", async () => {
    const h = await signedIn();
    const started = deferred<boolean>();
    const gate = deferred<Response>();
    h.fetchFn
      .mockResolvedValueOnce(invalidCsrf())
      .mockImplementationOnce(() => {
        started.resolve(true);
        return gate.promise;
      });
    const old = h.client.secureFetch(intent, request);
    await started.promise;
    await h.loginB();
    gate.resolve(sessionResponse());
    await expect(old).rejects.toThrow("AUTH_REQUIRED");
    await expectB(h);
    expect(h.fetchFn).toHaveBeenCalledTimes(4);
  });

  it("rejects a late login after B is established", async () => {
    const h = await signedIn();
    const gate = deferred<Response>();
    h.fetchFn.mockReturnValueOnce(gate.promise);
    const old = h.client.login({ email: h.a.user.email, password: "fixture" });
    await h.loginB();
    gate.resolve(sessionResponse());
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    await expectB(h);
    expect(h.fetchFn).toHaveBeenCalledTimes(3);
  });

  it("blocks first dispatch when B logs in during CSRF acquisition", async () => {
    const h = await signedIn();
    const client = createDashboardAuthClient({
      fetchFn: h.fetchFn,
      storage: storageFixture().port,
      location: h.location.port,
    });
    const gate = deferred<Response>();
    h.fetchFn.mockReturnValueOnce(gate.promise);
    const old = client.secureFetch(intent, request);
    h.fetchFn.mockResolvedValueOnce(
      Response.json({
        authenticated: true,
        csrfToken: "csrf-b",
        user: { ...h.a.user, id: "user-b", email: "b@example.com" },
      }),
    );
    const b = await client.login({
      email: "b@example.com",
      password: "fixture",
    });
    gate.resolve(sessionResponse());
    await expect(old).rejects.toThrow("AUTH_REQUIRED");
    expect(await client.getSession()).toBe(b);
    expect(h.fetchFn.mock.calls.some(([url]) => url === intent)).toBe(false);
  });
});

describe("auth body guard", () => {
  it("invalidates only guards captured before the successful transition", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storageFixture().port,
      location: locationFixture().port,
    });
    const previous = client.captureAuthGuard();
    await client.login({ email: "owner@example.com", password: "fixture" });
    expect(previous).toThrowError(
      expect.objectContaining({ name: "AbortError" }),
    );
    const current = client.captureAuthGuard();
    expect(await client.logout()).toBe(false);
    expect(current).not.toThrow();
    expect(await client.logout()).toBe(true);
    expect(current).toThrowError(
      expect.objectContaining({ name: "AbortError" }),
    );
    expect(client.captureAuthGuard()).not.toThrow();
  });
});

describe("context binding", () => {
  const unit = { placeId: "unit-a", destinationId: "itacare" };
  const user = {
    id: "synthetic",
    role: "BUSINESS_MANAGER",
    businessIds: ["biz-a"],
    capabilities: ["crm.read"],
  };
  const session = (context: object) =>
    Response.json({
      authenticated: true,
      csrfToken: "token",
      user: { ...user, ...context },
    });
  it.each([
    ["place", unit, { ...unit, placeId: "unit-b" }, false],
    ["destination", unit, { ...unit, destinationId: "ilheus" }, false],
    ["partial", unit, { placeId: "unit-a" }, false],
    ["legacy downgrade", unit, {}, false],
    ["legacy upgrade", {}, unit, false],
    ["same unit", unit, unit, true],
  ] as const)("checks %s before retry", async (_, from, to, allowed) => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(session(from))
      .mockResolvedValueOnce(
        Response.json({ error: "INVALID_CSRF" }, { status: 403 }),
      )
      .mockResolvedValueOnce(session(to))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const storage = storageFixture();
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: locationFixture().port,
    });
    await client.getSession();
    const guard = client.captureAuthGuard();
    const attempt = client.secureFetch("/api/crm/fixture", { method: "POST" });
    if (allowed) expect((await attempt).status).toBe(204);
    else {
      await expect(attempt).rejects.toMatchObject({ name: "AbortError" });
      expect(guard).toThrow();
      expect(storage.values.size).toBe(0);
    }
    expect(
      fetchFn.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(allowed ? 2 : 1);
  });
  it("rejects malformed initial contexts without caching", async () => {
    for (const context of [
      { placeId: "a" },
      { destinationId: "itacare" },
      { unit },
      { ...unit, placeId: " x" },
      { ...unit, businessIds: ["biz-a", "biz-b"] },
    ]) {
      const storage = storageFixture();
      const client = createDashboardAuthClient({
        fetchFn: vi.fn<typeof fetch>().mockResolvedValueOnce(session(context)),
        storage: storage.port,
        location: locationFixture().port,
      });
      await expect(client.getSession()).rejects.toThrow();
      expect(storage.values.size).toBe(0);
    }
  });
});

describe("contextual login boundary", () => {
  it("rejects a 409 without choices and waits for explicit credential re-entry", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 409 }))
      .mockResolvedValueOnce(sessionResponse("fresh"));
    const storage = storageFixture({ md_dashboard_csrf: "stale" });
    const persist = vi.spyOn(storage.port, "setItem");
    const location = locationFixture("/dashboard/login.html");
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });
    const email = "owner@example.com";
    await expect(
      client.login({ email, password: "fixture-first" }),
    ).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(storage.values.size).toBe(0);
    expect(persist).not.toHaveBeenCalled();
    expect(location.replace).not.toHaveBeenCalled();

    const session = await client.login({
      email,
      password: "fixture-reentered",
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({ email, password: "fixture-reentered" }),
    );
    expect(session.authenticated).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith("md_dashboard_csrf", "fresh");
  });
});

describe("ACCESS04.11 unit selection", () => {
  const first = {
    businessId: "biz-a",
    placeId: "unit-a",
    destinationId: "itacare",
    role: "BUSINESS_MANAGER",
    label: "Empresa · Unidade A · Itacaré",
  } as const;
  const second = {
    ...first,
    placeId: "unit-b",
    role: "BUSINESS_VIEWER",
    label: "Empresa · Unidade B · Itacaré",
  } as const;
  const credentials = {
    email: "fixture@example.invalid",
    password: "fixture-first",
  };
  const challenge = {
    error: "UNIT_SELECTION_REQUIRED",
    units: [first, second],
  };
  const user = {
    id: "synthetic",
    email: credentials.email,
    role: second.role,
    businessIds: [second.businessId],
    placeId: second.placeId,
    destinationId: second.destinationId,
  };
  const session = { authenticated: true, csrfToken: "fixture-csrf", user };
  function setup() {
    const storage = storageFixture();
    const location = locationFixture();
    const fetchFn = vi.fn<typeof fetch>();
    const client = createDashboardAuthClient({
      fetchFn,
      storage: storage.port,
      location: location.port,
    });
    return { client, fetchFn, storage, location };
  }

  it("requires an explicit second POST with only the chosen tuple and fresh credentials", async () => {
    const { client, fetchFn, storage, location } = setup();
    fetchFn
      .mockResolvedValueOnce(Response.json(challenge, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ ...session, success: true }))
      .mockResolvedValueOnce(Response.json(session));
    const error: unknown = await client
      .login(credentials)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnitSelectionRequired);
    if (!(error instanceof UnitSelectionRequired))
      throw Error("missing challenge");
    expect(error.units).toEqual([first, second]);
    expect(Object.isFrozen(error.units)).toBe(true);
    expect(JSON.stringify(error)).not.toContain(credentials.password);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(credentials));
    expect(storage.values.size).toBe(0);
    expect(location.replace).not.toHaveBeenCalled();
    const selection = error.units[1]!;
    const confirmed = await client.login({
      ...credentials,
      password: "fixture-second",
      selection,
    });
    expect(fetchFn.mock.calls[1]).toEqual([
      "/api/dashboard/auth/login",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({
          email: credentials.email,
          password: "fixture-second",
          selection: {
            businessId: "biz-a",
            placeId: "unit-b",
            destinationId: "itacare",
          },
        }),
      }),
    ]);
    expect(confirmed.user).toEqual(user);
    expect(await client.getSession(true)).toEqual(session);
    expect([...storage.values]).toEqual([
      ["md_dashboard_csrf", "fixture-csrf"],
    ]);
  });

  it("requires selection even for one choice and distinguishes destinations", async () => {
    for (const units of [
      [first],
      [first, { ...first, destinationId: "ilheus" }],
    ]) {
      const { client, fetchFn } = setup();
      fetchFn.mockResolvedValueOnce(
        Response.json({ ...challenge, units }, { status: 409 }),
      );
      await expect(client.login(credentials)).rejects.toMatchObject({
        error: challenge.error,
        units,
      });
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects malformed, ambiguous and unrelated challenges without opening the selector", async () => {
    for (const [body, status] of [
      [challenge, 403],
      [{ ...challenge, error: "OTHER" }, 409],
      [{ ...challenge, csrfToken: "bad" }, 409],
      ...[
        [],
        [first, first],
        ...[undefined, null, "", " ", " padded", "a\u202eb", "a\nb", 42].map(
          (label) => [{ ...first, label }],
        ),
        [first, { ...first, role: second.role }],
        [{ ...first, role: "owner" }],
        [{ ...first, membershipId: "private" }],
        [{ ...first, placeId: " padded" }],
        [null],
      ].map((units) => [{ ...challenge, units }, 409] as const),
    ] as const) {
      const { client, fetchFn } = setup();
      fetchFn.mockResolvedValueOnce(Response.json(body, { status }));
      await expect(client.login(credentials)).rejects.toThrow(
        "Não foi possível entrar.",
      );
    }
  });

  it("rejects mismatched successful projections before caching", async () => {
    for (const delta of [
      { placeId: "unit-a" },
      { destinationId: "ilheus" },
      { businessIds: ["biz-b"] },
      { businessIds: ["biz-a", "biz-b"] },
      { placeId: undefined, destinationId: undefined },
    ]) {
      const { client, fetchFn, storage } = setup();
      fetchFn.mockResolvedValueOnce(
        Response.json({ ...session, user: { ...user, ...delta } }),
      );
      await expect(
        client.login({ ...credentials, selection: second }),
      ).rejects.toThrow();
      expect(storage.values.size).toBe(0);
    }
  });

  it("refuses partial or private unit data on refresh and accepts a legacy session", async () => {
    const { client, fetchFn, storage } = setup();
    for (const delta of [
      { placeId: undefined },
      { destinationId: undefined },
      { membershipId: "private" },
      { unit: {} },
      { role: "admin" },
    ]) {
      fetchFn.mockResolvedValueOnce(
        Response.json({ ...session, user: { ...user, ...delta } }),
      );
      await expect(client.getSession(true)).rejects.toThrow("AUTH_REQUIRED");
      expect(storage.values.size).toBe(0);
    }
    fetchFn.mockResolvedValueOnce(sessionResponse());
    expect((await client.getSession())?.user).not.toHaveProperty("placeId");
  });

  it("does not open a delayed challenge after another login succeeds", async () => {
    const { client, fetchFn } = setup();
    let resolve!: (value: Response) => void;
    fetchFn
      .mockReturnValueOnce(
        new Promise<Response>((done) => {
          resolve = done;
        }),
      )
      .mockResolvedValueOnce(sessionResponse());
    const old = client.login(credentials);
    const current = await client.login({
      ...credentials,
      password: "other-fixture",
    });
    resolve(Response.json(challenge, { status: 409 }));
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    expect(await client.getSession()).toBe(current);
  });
});
