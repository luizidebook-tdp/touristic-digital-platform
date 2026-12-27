import { shouldApplyRuntimeSchema } from "./database-schema-mode.mjs";
const runtimePackage = "@touristic/analytics-server";
const maxRuntimeEntries = 1_000;

function safeRuntimeError(error) {
  if (error && typeof error === "object" && typeof error.code === "string") {
    return error.code.slice(0, 120);
  }
  if (error instanceof Error && error.message) {
    return error.message
      .replace(/mysql:\/\/[^\s@]+@/giu, "mysql://***@")
      .slice(0, 120);
  }
  return "unknown";
}

function boundedLimit(value) {
  return Math.max(1, Math.min(250, Math.floor(Number(value) || 100)));
}

export function createAdminAuditRuntime({
  getEnvironmentValue = (key) => process.env[key] ?? "",
  loadRuntime = () => import(runtimePackage),
} = {}) {
  const production = getEnvironmentValue("NODE_ENV") === "production";
  const databaseUrl = String(
    getEnvironmentValue("CONTROL_CENTER_AUDIT_DATABASE_URL") ?? "",
  ).trim();

  const runtimeEntries = [];
  let pool = null;
  let persistentStore = null;
  let auditStoreClass = null;
  let started = false;
  let ready = false;
  let startError = null;

  function appendRuntime(entry) {
    runtimeEntries.push(Object.freeze({ ...entry }));
    if (runtimeEntries.length > maxRuntimeEntries) {
      runtimeEntries.splice(0, runtimeEntries.length - maxRuntimeEntries);
    }
  }

  // This borrowed-connection path is only valid for the canonical staging
  // wrapper, where the audit URL is the Auth URL. Production uses another
  // schema and must never fall back to the unqualified INSERT on Auth.
  function stagingAuditIdentity() {
    const authUrl = String(
      getEnvironmentValue("AUTH_DATABASE_URL") ?? "",
    ).trim();
    const name = String(
      getEnvironmentValue("STAGING_AUTH_DATABASE_NAME") ?? "",
    ).trim();
    const user = String(
      getEnvironmentValue("STAGING_AUTH_DATABASE_USER") ?? "",
    ).trim();
    if (
      getEnvironmentValue("RENDER_SERVICE_NAME") !==
        "morro-digital-v2-staging" ||
      !databaseUrl ||
      authUrl !== databaseUrl ||
      !/^[A-Za-z0-9_]+$/u.test(name) ||
      !/^[A-Za-z0-9_]+$/u.test(user)
    )
      return null;
    try {
      const url = new URL(authUrl);
      if (
        url.protocol !== "mysql:" ||
        decodeURIComponent(url.pathname.slice(1)) !== name ||
        decodeURIComponent(url.username) !== user
      )
        return null;
      return Object.freeze({ name, principal: user + "@%" });
    } catch {
      return null;
    }
  }

  async function start() {
    if (started) return ready;
    started = true;

    if (!databaseUrl) {
      ready = !production;
      return ready;
    }

    try {
      const runtime = await loadRuntime();
      pool = runtime.createAnalyticsMySqlPool(databaseUrl);
      if (shouldApplyRuntimeSchema()) {
        await runtime.applyControlCenterAuditSchema(pool);
      }
      auditStoreClass = runtime.MySqlControlCenterAuditStore;
      persistentStore = new auditStoreClass(pool);
      ready = true;
      startError = null;
      return true;
    } catch (error) {
      startError = safeRuntimeError(error);
      await pool?.end?.().catch(() => undefined);
      pool = null;
      persistentStore = null;
      auditStoreClass = null;
      ready = false;
      return false;
    }
  }

  async function stop() {
    const activePool = pool;
    pool = null;
    persistentStore = null;
    auditStoreClass = null;
    ready = false;
    started = false;
    startError = null;
    await activePool?.end?.();
  }

  return Object.freeze({
    start,
    stop,

    readinessCheck() {
      if (persistentStore && ready) {
        return Object.freeze({
          status: "pass",
          critical: production,
          detail: "control-center-audit-mysql-ready",
        });
      }

      if (!production && started && ready) {
        return Object.freeze({
          status: "warn",
          critical: false,
          detail: "control-center-audit-runtime-fallback",
        });
      }

      return Object.freeze({
        status: "fail",
        critical: production,
        detail: databaseUrl
          ? `CONTROL_CENTER_AUDIT_DATABASE_UNAVAILABLE:${startError ?? "unknown"}`
          : "CONTROL_CENTER_AUDIT_DATABASE_URL_REQUIRED",
      });
    },

    durability() {
      return persistentStore ? "mysql-append-only" : "runtime-projection-only";
    },

    async append(entry) {
      appendRuntime(entry);
      if (persistentStore) {
        await persistentStore.append(entry);
        return;
      }
      if (production) {
        throw new Error("CONTROL_CENTER_AUDIT_DURABILITY_REQUIRED");
      }
    },

    // Internal caller owns a transaction on the trusted Auth writer, including
    // rollback/commit/destroy. Never project success or borrow the audit pool.
    async appendOn(connection, entry) {
      const deny = () => {
        throw new Error("CONTROL_CENTER_AUDIT_TRANSACTION_UNAVAILABLE");
      };
      const identity = stagingAuditIdentity();
      const store = auditStoreClass;
      if (
        !identity ||
        !ready ||
        !persistentStore ||
        typeof store?.appendOn !== "function" ||
        !connection ||
        connection === pool ||
        !["execute", "beginTransaction", "commit", "rollback", "destroy"].every(
          (method) => typeof connection[method] === "function",
        )
      )
        deny();
      const [rows] = await connection.execute(
        "SELECT DATABASE() AS database_name, CURRENT_USER() AS principal",
      );
      const current = stagingAuditIdentity();
      if (
        !current ||
        current.name !== identity.name ||
        current.principal !== identity.principal ||
        !ready ||
        !persistentStore ||
        store !== auditStoreClass ||
        !Array.isArray(rows) ||
        rows.length !== 1 ||
        rows[0]?.database_name !== identity.name ||
        rows[0]?.principal !== identity.principal
      )
        deny();
      await store.appendOn(connection, entry);
      return true;
    },

    async list(limit = 100) {
      if (persistentStore) {
        return persistentStore.list(boundedLimit(limit));
      }
      const count = boundedLimit(limit);
      return Object.freeze(runtimeEntries.slice(-count).reverse());
    },
  });
}
