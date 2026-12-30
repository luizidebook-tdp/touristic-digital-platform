import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { shouldApplyRuntimeSchema } from "./database-schema-mode.mjs";
function unavailable() {
  return Object.freeze({ status: "unavailable", data: null });
}

function mappedError(error) {
  const code = error instanceof Error ? error.message : "";
  if (
    code === "CONTENT_INVALID_INPUT" ||
    code === "CONTENT_INVALID_FIELDS" ||
    code === "CONTENT_INVALID_STATUS" ||
    code === "CONTENT_INVALID_SCHEDULE" ||
    code === "CONTENT_INVALID_ID" ||
    code === "CONTENT_INVALID_LIMIT"
  ) {
    return Object.freeze({ status: "invalid", data: null, error: code });
  }
  if (code === "CONTENT_NOT_FOUND") {
    return Object.freeze({ status: "not_found", data: null, error: code });
  }
  if (code === "CONTENT_ALREADY_EXISTS") {
    return Object.freeze({ status: "conflict", data: null, error: code });
  }
  if (
    code === "CONTENT_TRANSITION_INVALID" ||
    code === "CONTENT_CONCURRENT_UPDATE"
  ) {
    return Object.freeze({ status: "conflict", data: null, error: code });
  }
  return Object.freeze({
    status: "unavailable",
    data: null,
    error: code || "CONTENT_ADMIN_UNAVAILABLE",
  });
}

export function createContentAdminRuntime({
  resolveEditorialSource,
  resolveOsmDraftPlan,
  provisionOsmVerification,
  getEnvironmentValue = (key) => process.env[key] ?? "",
} = {}) {
  const databaseUrl = String(
    getEnvironmentValue("CONTENT_DATABASE_URL") || "",
  ).trim();
  let pool = null;
  let service = null;
  let repository = null;
  let startAttempted = false;
  let startError = databaseUrl ? "CONTENT_ADMIN_NOT_STARTED" : null;

  async function start() {
    if (service) return true;
    if (startAttempted) return false;
    startAttempted = true;
    if (!databaseUrl) {
      startError = "CONTENT_DATABASE_URL_NOT_CONFIGURED";
      return false;
    }
    try {
      const {
        ContentAdminApplicationService,
        MySqlContentRepository,
        applyContentM156Schema,
        createContentPool,
      } = await import("@touristic/content-server");
      pool = createContentPool(databaseUrl);
      if (shouldApplyRuntimeSchema()) {
        await applyContentM156Schema(pool);
      }
      repository = new MySqlContentRepository(pool);
      service = new ContentAdminApplicationService(repository);
      startError = null;
      return true;
    } catch (error) {
      startError =
        error instanceof Error
          ? error.message.slice(0, 160)
          : "CONTENT_ADMIN_START_FAILED";
      if (pool) await pool.end().catch(() => undefined);
      pool = null;
      service = null;
      repository = null;
      return false;
    }
  }

  async function stop() {
    const activePool = pool;
    pool = null;
    service = null;
    repository = null;
    startAttempted = false;
    if (activePool) await activePool.end();
  }

  function readinessCheck() {
    return Object.freeze({
      status: service ? "pass" : "fail",
      critical: false,
      detail: service
        ? "content-admin-ready"
        : startError || "CONTENT_ADMIN_UNAVAILABLE",
    });
  }

  async function adminList(input = {}) {
    if (!service) return unavailable();
    try {
      const data = await service.list(input);
      return Object.freeze({ status: "found", data });
    } catch (error) {
      return mappedError(error);
    }
  }

  async function adminRead(id) {
    if (!service) return unavailable();
    try {
      const data = await service.read(id);
      return Object.freeze({
        status: data ? "found" : "not_found",
        data,
      });
    } catch (error) {
      return mappedError(error);
    }
  }

  async function adminCreate(input) {
    if (!service) return unavailable();
    try {
      const data = await service.create(input);
      return Object.freeze({ status: "created", data });
    } catch (error) {
      return mappedError(error);
    }
  }

  // Called only by the private, authenticated operator adapter.
  async function adminCreateOsm(input, authorize) {
    if (!service || !pool || typeof resolveOsmDraftPlan !== "function")
      return unavailable();
    let connection;
    let phase = "connecting";
    const denied = () => {
      throw new Error("OSM_OPERATOR_DENIED");
    };
    try {
      if (typeof authorize !== "function") denied();
      const selection = Object.freeze({ ...input });
      const actor = Object.freeze({ ...(await authorize(selection)) });
      if (
        !["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(actor.reviewerRole) ||
        typeof actor.reviewerSubject !== "string" ||
        !actor.reviewerSubject.trim() ||
        actor.capability !== "content.manage" ||
        actor.delegated !== false ||
        actor.stepUp !== "confirmed"
      )
        denied();
      let plan;
      const resolvePlan = async (key) => {
        const next = structuredClone(await resolveOsmDraftPlan(key, actor));
        if (!next) throw new Error("OSM_PLAN_REQUIRED");
        if (plan && !isDeepStrictEqual(next, plan))
          throw new Error("OSM_PLAN_CHANGED");
        plan = next;
        return next;
      };
      const revalidate = async () => {
        await resolvePlan(selection);
        if (!isDeepStrictEqual(await authorize(selection), actor)) denied();
      };
      const { prepareOsmDraft } =
        await import("../../../tooling/render/mysql-content-osm-prepare.mjs");
      const { MySqlContentRepository } =
        await import("@touristic/content-server");
      connection = await pool.getConnection();
      await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await connection.beginTransaction();
      phase = "open";
      const { decision, draft } = await prepareOsmDraft(selection, {
        connection,
        resolvePlan,
      });
      if (decision !== "review_only") denied();
      await MySqlContentRepository.insertOsmDraft(
        connection,
        draft,
        revalidate,
      );
      await revalidate();
      phase = "committing";
      await connection.commit();
      phase = "done";
      return Object.freeze({
        status: "created",
        data: Object.freeze({
          decision,
          id: draft.id,
          destinationId: draft.destinationId,
          locale: draft.locale,
          status: draft.status,
          version: draft.version,
          updatedAt: draft.updatedAt,
        }),
      });
    } catch (error) {
      if (phase === "committing")
        return { status: "unavailable", error: "OSM_COMMIT_UNKNOWN" };
      if (phase === "open") {
        try {
          await connection.rollback();
          phase = "done";
        } catch {
          return { status: "unavailable", error: "OSM_ROLLBACK_UNCONFIRMED" };
        }
      }
      if (error?.message === "OSM_OPERATOR_DENIED")
        return { status: "denied", error: "OSM_OPERATOR_DENIED" };
      if (error?.message === "OSM_SELECTION_INVALID")
        return { status: "invalid", error: "OSM_SELECTION_INVALID" };
      if (
        [
          "CONTENT_ALREADY_EXISTS",
          "OSM_DOCUMENT_OCCUPIED",
          "OSM_SOURCE_OCCUPIED",
          "OSM_IDENTITY_COLLISION",
          "OSM_UNKNOWN_SOURCE",
          "OSM_PLAN_CHANGED",
        ].includes(error?.message)
      )
        return { status: "conflict", error: "OSM_DRAFT_CONFLICT" };
      return unavailable();
    } finally {
      if (phase === "done") connection.release();
      else connection?.destroy();
    }
  }

  async function adminRevise(id, fields, expected) {
    if (!service) return unavailable();
    try {
      const data = await service.revise(id, fields, expected);
      return Object.freeze({ status: "updated", data });
    } catch (error) {
      return mappedError(error);
    }
  }

  async function adminTransition(id, input, reviewer) {
    let review, completeSnapshot;
    if (input.reviewMode !== undefined && reviewer === undefined)
      return Object.freeze({
        status: "unavailable",
        data: null,
        error: "CONTENT_REVIEW_EVIDENCE_UNAVAILABLE",
      });
    if (reviewer !== undefined) {
      const denied = Object.freeze({
        status: "unavailable",
        data: null,
        error: "CONTENT_REVIEW_EVIDENCE_UNAVAILABLE",
      });
      if (
        !service ||
        !reviewer ||
        typeof reviewer !== "object" ||
        "evidence" in reviewer ||
        typeof resolveEditorialSource !== "function"
      )
        return denied;
      try {
        const doc = await service.read(id);
        if (
          !doc ||
          doc.id !== id ||
          doc.version !== input.expectedRevision ||
          doc.status !== input.expectedStatus ||
          doc.updatedAt !== input.expectedUpdatedAt
        )
          return mappedError(new Error("CONTENT_CONCURRENT_UPDATE"));
        // Only the server resolves the source. Do not derive bindings from request fields.
        const resolved = await resolveEditorialSource(
          Object.freeze({
            destinationId: doc.destinationId,
            documentId: doc.id,
            revision: doc.version,
          }),
        );
        if (!resolved) return denied;
        const source =
          input.reviewMode === "human-verified-osm-snapshot-v1"
            ? structuredClone(resolved)
            : resolved;
        const { authorizeSnapshotMutation, ...originalReviewer } = reviewer;
        const snapshotMode =
          input.reviewMode === "human-verified-osm-snapshot-v1";
        const selection = Object.freeze({
          destinationId: doc.destinationId,
          documentId: doc.id,
          revision: doc.version,
        });
        const authorizeSnapshot = async (phase) => {
          if (typeof authorizeSnapshotMutation !== "function") return null;
          const authorized = await authorizeSnapshotMutation(
            doc,
            source,
            phase,
          );
          if (
            !authorized ||
            !isDeepStrictEqual(await resolveEditorialSource(selection), source)
          )
            return null;
          return authorized;
        };
        if (snapshotMode && typeof provisionOsmVerification === "function") {
          const operator = await authorizeSnapshot("provision");
          if (!operator) return denied;
          await provisionOsmVerification(source, doc, operator);
        }
        const { openEditorialEvidence } =
          await import("./content-osm-evidence.mjs");
        const reader = await openEditorialEvidence(
          source.directory,
          source.bindings,
          source.scope,
        );
        if (snapshotMode) {
          // Even when provisioning is disabled or files already exist, the
          // explicit snapshot publication needs a fresh scoped durable audit.
          const authorized = await authorizeSnapshot("publish");
          if (!authorized || typeof authorized.complete !== "function")
            return denied;
          const { complete, ...personal } = authorized;
          review = reader?.forReview(doc, personal, input.reviewMode);
          completeSnapshot = complete;
        } else {
          review = reader?.forReview(doc, originalReviewer, input.reviewMode);
        }
        if (!review) return denied;
      } catch {
        return denied;
      }
    }
    if (!service) return unavailable();
    try {
      const data = await service.transition(id, input, review);
      if (completeSnapshot) {
        let completed = false;
        try {
          completed = (await completeSnapshot(data)) === true;
        } catch {
          // The row may be published; no success without its durable receipt.
        }
        if (!completed)
          return Object.freeze({
            status: "unavailable",
            data: null,
            error: "CONTENT_PUBLICATION_AUDIT_PENDING",
          });
      }
      return Object.freeze({ status: "updated", data });
    } catch (error) {
      return mappedError(error);
    }
  }

  // Called only after the existing Place host gate. No implicit legacy scope.
  async function editorialMap(request, response, url, scope, owner, template) {
    function reply(status, data = { error: "PLACE_NOT_FOUND" }) {
      if (response.destroyed) return;
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(data));
    }
    const id = scope?.destinationId;
    const params = url.searchParams;
    if (
      request.method !== "GET" ||
      !id ||
      template?.id !== id ||
      request.url.split("?")[0] !== "/d/" + id + "/api/places/v1/map" ||
      params.get("destinationId") !== id ||
      params.get("projection") !== "editorial"
    )
      return reply(404);
    const allowed = [
      "projection",
      "destinationId",
      "locale",
      "bbox",
      "limit",
      "cursor",
      "zoom",
    ];
    for (const key of params.keys()) {
      if (!allowed.includes(key) || params.getAll(key).length !== 1)
        return reply(400);
    }
    const locale = params.get("locale");
    if (
      !locale ||
      !params
        .get("bbox")
        ?.split(",")
        .every((v) => v.trim() !== "") ||
      locale.length > 40 ||
      !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(locale) ||
      (params.has("limit") &&
        !/^(?:[1-9][0-9]?|100)$/u.test(params.get("limit"))) ||
      (params.has("cursor") &&
        (!params.get("cursor") ||
          params.get("cursor").trim() !== params.get("cursor")))
    )
      return reply(400);
    try {
      const { parsePublicPlaceMapQuery } = await import("@touristic/business");
      const { projectPublicDestination } =
        await import("./destination-public-projection.mjs");
      const query = parsePublicPlaceMapQuery({
        limit: 100,
        ...Object.fromEntries(params),
      });
      async function current() {
        if (
          owner?.state !== "configured" ||
          !owner.service ||
          response.destroyed
        )
          return null;
        const result = await owner.service.read(id);
        const doc = result?.destination ?? result?.data ?? result;
        const flags = doc?.featureFlags;
        if (
          !Number.isFinite(doc?.center?.lat) ||
          !Number.isFinite(doc?.center?.lng) ||
          (flags !== undefined &&
            (!flags ||
              typeof flags !== "object" ||
              Array.isArray(flags) ||
              (Object.hasOwn(flags, "map") && typeof flags.map !== "boolean")))
        )
          return null;
        const dest = projectPublicDestination(doc, template);
        return dest?.modules.map === true ? dest : null;
      }
      const destination = await current();
      if (!destination) return reply(404);
      if (!repository || typeof resolveEditorialSource !== "function")
        return reply(503);
      const source = await resolveEditorialSource(
        Object.freeze({ destinationId: id, locale }),
      );
      if (!source || response.destroyed) return reply(503);
      const { openEditorialEvidence } =
        await import("./content-osm-evidence.mjs");
      const reader = await openEditorialEvidence(
        source.directory,
        source.bindings,
        { source: "destination-owner", destination },
      );
      const evidence = reader?.forMap(query.bbox);
      if (!evidence || response.destroyed) return reply(503);
      const page = await repository.listPublishedOsmPoints(
        { destinationId: id, locale, limit: query.limit, cursor: query.cursor },
        evidence,
        Date.now(),
        (items) =>
          createHash("sha256")
            .update(
              JSON.stringify([
                id,
                locale,
                destination.center,
                destination.radiusMeters,
                query.bbox,
                items,
              ]),
            )
            .digest("hex"),
      );
      if (!page) return reply(503);
      if (JSON.stringify(await current()) !== JSON.stringify(destination))
        return reply(404);
      return reply(200, page);
    } catch (error) {
      return reply(
        /^PUBLIC_PLACE_INVALID_|^CONTENT_INVALID_OSM_CURSOR$/u.test(
          error?.message,
        )
          ? 400
          : 503,
      );
    }
  }
  return Object.freeze({
    start,
    stop,
    readinessCheck,
    editorialMap,
    osmLinkReader: Object.freeze({
      async resolveEditorialSource({ destinationId, locale }) {
        if (
          !service ||
          !repository ||
          typeof resolveEditorialSource !== "function"
        )
          return null;
        return resolveEditorialSource(Object.freeze({ destinationId, locale }));
      },
      async listPublishedOsmPoints(input, evidence, now, versionOf) {
        if (!service || !repository) return null;
        return repository.listPublishedOsmPoints(
          input,
          evidence,
          now,
          versionOf,
        );
      },
    }),
    adminList,
    adminRead,
    adminCreate,
    adminCreateOsm,
    adminRevise,
    adminTransition,
  });
}
