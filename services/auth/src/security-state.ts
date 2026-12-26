import { createHash } from "node:crypto";

import type { RevocableAuthSession } from "./revocation.js";

const sessionRegistryRetentionSeconds = 30 * 24 * 60 * 60;

export interface AuthLoginRateLimitPolicy {
  readonly windowMs: number;
  readonly limit: number;
}

export interface AuthSqlConnection {
  readonly beginTransaction: () => Promise<void>;
  readonly execute: (
    sql: string,
    values?: readonly unknown[],
  ) => Promise<readonly [unknown, unknown]>;
  readonly commit: () => Promise<void>;
  readonly rollback: () => Promise<void>;
  readonly release: () => void;
  readonly destroy: () => void;
}

export interface AuthSqlPool {
  readonly query: (
    sql: string,
    values?: readonly unknown[],
  ) => Promise<readonly [unknown, unknown]>;
  readonly execute: (
    sql: string,
    values?: readonly unknown[],
  ) => Promise<readonly [unknown, unknown]>;
  readonly getConnection: () => Promise<AuthSqlConnection>;
  readonly end: () => Promise<void>;
}

export interface RegisterableAuthSession extends RevocableAuthSession {
  readonly authorityVersion?: string;
  readonly subject: string;
  readonly issuedAt: number;
}

export interface AuthSessionRecord {
  readonly handle: string;
  readonly subject: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly revokedAt: number | null;
  readonly active: boolean;
}

export interface AuthSessionRevocationResult {
  readonly found: boolean;
  readonly alreadyRevoked: boolean;
}

export type AuthPrincipalStatus = "active" | "blocked";

export interface AuthPrincipalAdminState {
  readonly authorityVersion: string;
  readonly subject: string;
  readonly status: AuthPrincipalStatus;
  readonly roleOverride: string | null;
  readonly updatedAt: number;
  readonly updatedBy: string;
}

export interface SetAuthPrincipalAdminStateInput {
  readonly expectedAuthorityVersion?: string;
  readonly subject: string;
  readonly status: AuthPrincipalStatus;
  readonly roleOverride: string | null;
  readonly updatedAt?: number;
  readonly updatedBy: string;
}

export type AuthAdminMutationReplayDecision = "claimed" | "replay" | "conflict";

export interface ClaimAuthAdminMutationReplayInput {
  readonly actorSubject: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly ttlMs: number;
  readonly nowMs?: number;
}

export interface ActiveMembership {
  readonly membershipId: string;
  readonly subject: string;
  readonly businessId: string;
  readonly placeId: string;
  readonly destinationId: string;
  readonly role: "BUSINESS_OWNER" | "BUSINESS_MANAGER" | "BUSINESS_VIEWER";
  readonly status: "active";
}

export interface AuthSecurityState {
  readonly readActiveMemberships: (
    subject: string,
  ) => Promise<readonly ActiveMembership[]>;
  readonly initialize: () => Promise<void>;
  readonly consumeLoginAttempt: (
    key: string,
    policy: AuthLoginRateLimitPolicy,
    nowMs?: number,
  ) => Promise<boolean>;
  readonly isRevoked: (
    sessionId: string,
    nowEpochSeconds?: number,
  ) => Promise<boolean>;
  readonly registerSession: (session: RegisterableAuthSession) => Promise<void>;
  readonly listSessions: (
    subject: string,
    nowEpochSeconds?: number,
  ) => Promise<readonly AuthSessionRecord[]>;
  readonly revokeSessionHandle: (
    subject: string,
    handle: string,
    nowEpochSeconds?: number,
  ) => Promise<AuthSessionRevocationResult>;
  readonly getPrincipalAdminState: (
    subject: string,
  ) => Promise<AuthPrincipalAdminState | null>;
  readonly setPrincipalAdminState: (
    input: SetAuthPrincipalAdminStateInput,
  ) => Promise<AuthPrincipalAdminState & { readonly revokedSessions: number }>;
  readonly claimAdminMutationReplay: (
    input: ClaimAuthAdminMutationReplayInput,
  ) => Promise<AuthAdminMutationReplayDecision>;
  readonly revoke: (session: RevocableAuthSession) => Promise<void>;
  readonly close: () => Promise<void>;
}

interface LoginRateLimitRow {
  readonly window_started_at: string | number;
  readonly attempts: string | number;
}

interface RevocationRow {
  readonly expires_at: string | number;
}

interface SessionRegistryRow {
  readonly session_key: string;
  readonly actor_subject: string;
  readonly issued_at: string | number;
  readonly expires_at: string | number;
  readonly revoked_at: string | number | null;
}

interface PrincipalAdminStateRow {
  readonly authority_version: string;
  readonly actor_subject: string;
  readonly status: string;
  readonly role_override: string | null;
  readonly updated_at: string | number;
  readonly updated_by: string;
}

interface AdminMutationReplayRow {
  readonly actor_subject: string;
  readonly request_fingerprint: string;
  readonly expires_at: string | number;
}

export const authSecuritySchemaStatements = Object.freeze([
  `CREATE TABLE IF NOT EXISTS auth_session_revocations (
    session_key CHAR(64) NOT NULL PRIMARY KEY,
    expires_at BIGINT UNSIGNED NOT NULL,
    revoked_at BIGINT UNSIGNED NOT NULL,
    INDEX idx_auth_session_revocations_expires_at (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS auth_login_rate_limits (
    limiter_key CHAR(64) NOT NULL PRIMARY KEY,
    window_started_at BIGINT UNSIGNED NOT NULL,
    attempts INT UNSIGNED NOT NULL,
    updated_at BIGINT UNSIGNED NOT NULL,
    INDEX idx_auth_login_rate_limits_updated_at (updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS auth_session_registry (
    session_key CHAR(64) NOT NULL PRIMARY KEY,
    actor_subject VARCHAR(191) NOT NULL,
    issued_at BIGINT UNSIGNED NOT NULL,
    expires_at BIGINT UNSIGNED NOT NULL,
    revoked_at BIGINT UNSIGNED NULL,
    INDEX idx_auth_session_registry_subject_issued (actor_subject, issued_at),
    INDEX idx_auth_session_registry_expires_at (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS auth_principal_admin_state (
    actor_subject VARCHAR(191) NOT NULL PRIMARY KEY,
    status ENUM('active','blocked') NOT NULL,
    role_override VARCHAR(64) NULL,
    updated_at BIGINT UNSIGNED NOT NULL,
    updated_by VARCHAR(191) NOT NULL,
    authority_version BIGINT UNSIGNED NOT NULL DEFAULT 1,
    INDEX idx_auth_principal_admin_state_status (status, updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS auth_business_memberships (
    membership_id VARCHAR(191) NOT NULL PRIMARY KEY,
    actor_subject VARCHAR(191) NOT NULL,
    business_id VARCHAR(191) NOT NULL,
    place_id VARCHAR(191) NOT NULL,
    destination_id VARCHAR(191) NOT NULL,
    role VARCHAR(32) NOT NULL CONSTRAINT auth_business_memberships_role_v2 CHECK (role IN ('BUSINESS_OWNER', 'BUSINESS_MANAGER', 'BUSINESS_VIEWER')),
    status ENUM('pending','active','revoked','expired') NOT NULL DEFAULT 'pending',
    consumed_at BIGINT UNSIGNED NULL,
    invite_kind ENUM('first','additional') NULL,
    invite_digest BINARY(32) NULL UNIQUE,
    invite_binding BINARY(32) NULL,
    issue_digest BINARY(32) NULL,
    invite_email VARCHAR(160) NULL,
    expires_at BIGINT UNSIGNED NULL,
    issuer_subject VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NULL,
    grant_version BIGINT UNSIGNED NULL,
    issue_epoch BIGINT UNSIGNED NOT NULL DEFAULT 0,
    accepted_issue_digest BINARY(32) NULL,
    CONSTRAINT auth_business_memberships_receipt CHECK (accepted_issue_digest IS NULL OR
      (consumed_at IS NOT NULL AND issue_digest IS NULL AND status <> 'pending')),
    CONSTRAINT auth_business_memberships_grant CHECK ((issue_digest IS NULL AND accepted_issue_digest IS NULL) OR
      (issuer_subject IS NOT NULL AND CHAR_LENGTH(issuer_subject)>0 AND
       grant_version IS NOT NULL AND grant_version>0 AND issue_epoch>0)),
    CONSTRAINT auth_business_memberships_consumed CHECK (consumed_at IS NULL OR (consumed_at > 0 AND status <> 'pending' AND invite_digest IS NULL)),
    INDEX pending_expiry(status,expires_at),
    CONSTRAINT auth_business_memberships_invite CHECK (
   (invite_digest IS NULL AND invite_kind IS NULL AND invite_binding IS NULL AND
    issue_digest IS NULL AND invite_email IS NULL AND expires_at IS NULL)
   OR (status='pending' AND invite_digest IS NOT NULL AND invite_kind IS NOT NULL AND
    invite_binding IS NOT NULL AND issue_digest IS NOT NULL AND invite_email IS NOT NULL AND expires_at IS NOT NULL)
 ),
    UNIQUE KEY auth_owner_context (actor_subject, business_id, place_id, destination_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS auth_personal_identities (
 actor_subject VARCHAR(191) PRIMARY KEY,
 email_normalized VARCHAR(160) NOT NULL UNIQUE,
 password_hash VARCHAR(116) CHARACTER SET ascii COLLATE ascii_bin NULL,
 verified_at BIGINT UNSIGNED NULL,
 CHECK (CHAR_LENGTH(email_normalized)>0 AND email_normalized=TRIM(email_normalized)),
 CHECK ((password_hash IS NULL AND verified_at IS NULL) OR
        (password_hash IS NOT NULL AND CHAR_LENGTH(password_hash)=116 AND verified_at IS NOT NULL AND verified_at>0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS auth_admin_mutation_replay_guard (
    replay_key CHAR(64) NOT NULL PRIMARY KEY,
    actor_subject VARCHAR(191) NOT NULL,
    request_fingerprint CHAR(64) NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    expires_at BIGINT UNSIGNED NOT NULL,
    INDEX idx_auth_admin_mutation_replay_guard_expires_at (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
]);

export const authSecurityTableNames = Object.freeze([
  "auth_session_revocations",
  "auth_login_rate_limits",
  "auth_session_registry",
  "auth_principal_admin_state",
  "auth_business_memberships",
  "auth_personal_identities",
  "auth_admin_mutation_replay_guard",
]);

export const authSessionRegistryRollbackSql =
  "DROP TABLE IF EXISTS auth_session_registry";

function hashedKey(namespace: string, value: string): string {
  return createHash("sha256").update(`${namespace}:${value}`).digest("hex");
}

function containsControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f);
  });
}

function normalizedSubject(value: string): string {
  const subject = value.trim();
  if (!subject || subject.length > 191 || containsControlCharacter(subject)) {
    throw new Error("Auth session subject is invalid.");
  }
  return subject;
}

function normalizedSessionHandle(value: string): string {
  const handle = value.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(handle)) {
    throw new Error("Auth session handle is invalid.");
  }
  return handle;
}

function sessionRecord(
  row: SessionRegistryRow,
  nowEpochSeconds: number,
): AuthSessionRecord {
  const expiresAt = Number(row.expires_at);
  const revokedAt = row.revoked_at === null ? null : Number(row.revoked_at);
  return Object.freeze({
    handle: row.session_key,
    subject: row.actor_subject,
    issuedAt: Number(row.issued_at),
    expiresAt,
    revokedAt,
    active: revokedAt === null && expiresAt > nowEpochSeconds,
  });
}

function principalAdminState(
  row: PrincipalAdminStateRow,
): AuthPrincipalAdminState {
  const status =
    row.status === "active" || row.status === "blocked" ? row.status : null;
  const roleOverride =
    row.role_override === null
      ? null
      : /^[A-Z][A-Z0-9_]{1,63}$/u.test(row.role_override)
        ? row.role_override
        : null;
  const updatedAt = Number(row.updated_at);
  if (
    !status ||
    !isAuthorityVersion(row.authority_version) ||
    row.authority_version === "0" ||
    (row.role_override !== null && !roleOverride) ||
    !Number.isSafeInteger(updatedAt) ||
    updatedAt < 0
  ) {
    throw new Error("AUTH_PRINCIPAL_ADMIN_STATE_INVALID");
  }
  return Object.freeze({
    subject: normalizedSubject(row.actor_subject),
    authorityVersion: row.authority_version,
    status,
    roleOverride,
    updatedAt,
    updatedBy: normalizedSubject(row.updated_by),
  });
}

function normalizedPrincipalStatus(value: string): AuthPrincipalStatus {
  if (value !== "active" && value !== "blocked") {
    throw new Error("AUTH_PRINCIPAL_STATUS_INVALID");
  }
  return value;
}

function normalizedRoleOverride(value: string | null): string | null {
  if (value === null) return null;
  const role = value.trim();
  if (!/^[A-Z][A-Z0-9_]{1,63}$/u.test(role)) {
    throw new Error("AUTH_PRINCIPAL_ROLE_OVERRIDE_INVALID");
  }
  return role;
}

// The signed decimal "0" represents the absence of a principal policy row.
// Keep BIGINT UNSIGNED exact even above Number.MAX_SAFE_INTEGER.
export function isAuthorityVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:0|[1-9][0-9]{0,19})$/u.test(value) &&
    BigInt(value) <= 18446744073709551615n
  );
}

function assertVersion(
  current: AuthPrincipalAdminState | null,
  expected: string | undefined,
): void {
  if (expected !== undefined && expected !== (current?.authorityVersion ?? "0"))
    throw new Error("AUTH_AUTHORITY_CHANGED");
}

function nextPrincipalState(
  input: SetAuthPrincipalAdminStateInput,
  current: AuthPrincipalAdminState | null,
): AuthPrincipalAdminState {
  assertVersion(current, input.expectedAuthorityVersion);
  const status = normalizedPrincipalStatus(input.status);
  const roleOverride = normalizedRoleOverride(input.roleOverride);
  const authorityVersion =
    current &&
    current.status === status &&
    current.roleOverride === roleOverride
      ? current.authorityVersion
      : String(BigInt(current?.authorityVersion ?? "0") + 1n);
  if (!isAuthorityVersion(authorityVersion))
    throw new Error("AUTH_AUTHORITY_VERSION_EXHAUSTED");
  return Object.freeze({
    subject: normalizedSubject(input.subject),
    status,
    roleOverride,
    authorityVersion,
    updatedAt: normalizedEpochSeconds(input.updatedAt),
    updatedBy: normalizedSubject(input.updatedBy),
  });
}

function normalizedIdempotencyKey(value: string): string {
  const key = value.trim();
  if (key.length < 8 || key.length > 160 || !/^[A-Za-z0-9._:-]+$/u.test(key)) {
    throw new Error("AUTH_ADMIN_IDEMPOTENCY_KEY_INVALID");
  }
  return key;
}

function normalizedRequestFingerprint(value: string): string {
  const fingerprint = value.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(fingerprint)) {
    throw new Error("AUTH_ADMIN_REQUEST_FINGERPRINT_INVALID");
  }
  return fingerprint;
}

function normalizedReplayTtlMs(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < 60_000 ||
    value > 7 * 24 * 60 * 60 * 1000
  ) {
    throw new Error("AUTH_ADMIN_REPLAY_TTL_INVALID");
  }
  return value;
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${field} must be a positive safe integer.`);
  }
  return value;
}

function normalizedNowMs(value: number | undefined): number {
  const now = Math.floor(value ?? Date.now());
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error("Auth security-state clock is invalid.");
  }
  return now;
}

function normalizedEpochSeconds(value: number | undefined): number {
  const now = Math.floor(value ?? Date.now() / 1000);
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error("Auth revocation clock is invalid.");
  }
  return now;
}

function rowsFromResult<T>(result: unknown): readonly T[] {
  return Array.isArray(result) ? (result as readonly T[]) : [];
}

async function rollbackQuietly(connection: AuthSqlConnection): Promise<void> {
  try {
    await connection.rollback();
  } catch {
    return;
  }
}

export function createInMemoryAuthSecurityState(): AuthSecurityState {
  const attempts = new Map<
    string,
    { windowStartedAt: number; attempts: number }
  >();
  const revoked = new Map<string, number>();
  const principalStates = new Map<string, AuthPrincipalAdminState>();
  const adminMutationReplay = new Map<
    string,
    {
      actorSubject: string;
      requestFingerprint: string;
      expiresAt: number;
    }
  >();
  const sessions = new Map<
    string,
    {
      subject: string;
      issuedAt: number;
      expiresAt: number;
      revokedAt: number | null;
    }
  >();

  function initialize(): Promise<void> {
    return Promise.resolve();
  }

  function consumeLoginAttempt(
    key: string,
    policy: AuthLoginRateLimitPolicy,
    nowInput?: number,
  ): Promise<boolean> {
    const now = normalizedNowMs(nowInput);
    const windowMs = positiveInteger(
      policy.windowMs,
      "Login rate-limit windowMs",
    );
    const limit = positiveInteger(policy.limit, "Login rate-limit limit");
    const hashed = hashedKey("login", key);
    const current = attempts.get(hashed);
    const expired = !current || now - current.windowStartedAt >= windowMs;
    const next = expired
      ? { windowStartedAt: now, attempts: 1 }
      : {
          windowStartedAt: current.windowStartedAt,
          attempts: current.attempts + 1,
        };
    attempts.set(hashed, next);
    return Promise.resolve(next.attempts <= limit);
  }

  function isRevoked(sessionId: string, nowInput?: number): Promise<boolean> {
    const now = normalizedEpochSeconds(nowInput);
    const key = hashedKey("session", sessionId);
    const expiresAt = revoked.get(key);
    if (expiresAt === undefined) return Promise.resolve(false);
    if (expiresAt <= now) {
      revoked.delete(key);
      return Promise.resolve(false);
    }
    return Promise.resolve(true);
  }

  async function registerSession(
    session: RegisterableAuthSession,
  ): Promise<void> {
    const subject = normalizedSubject(session.subject);
    const issuedAt = normalizedEpochSeconds(session.issuedAt);
    const expiresAt = normalizedEpochSeconds(session.expiresAt);
    if (expiresAt <= issuedAt) {
      throw new Error("Auth session expiry must be after issuance.");
    }
    const current = principalStates.get(subject) ?? null;
    assertVersion(current, session.authorityVersion);
    if (current?.status === "blocked")
      throw new Error("AUTH_AUTHORITY_CHANGED");
    sessions.set(hashedKey("session", session.sessionId), {
      subject,
      issuedAt,
      expiresAt,
      revokedAt: null,
    });
    return Promise.resolve();
  }

  function listSessions(
    subjectInput: string,
    nowInput?: number,
  ): Promise<readonly AuthSessionRecord[]> {
    const subject = normalizedSubject(subjectInput);
    const now = normalizedEpochSeconds(nowInput);
    const records = [...sessions.entries()]
      .filter(([, session]) => session.subject === subject)
      .map(([handle, session]) =>
        sessionRecord(
          {
            session_key: handle,
            actor_subject: session.subject,
            issued_at: session.issuedAt,
            expires_at: session.expiresAt,
            revoked_at: session.revokedAt,
          },
          now,
        ),
      )
      .sort((left, right) => right.issuedAt - left.issuedAt)
      .slice(0, 100);
    return Promise.resolve(Object.freeze(records));
  }

  function revokeSessionHandle(
    subjectInput: string,
    handleInput: string,
    nowInput?: number,
  ): Promise<AuthSessionRevocationResult> {
    const subject = normalizedSubject(subjectInput);
    const handle = normalizedSessionHandle(handleInput);
    const now = normalizedEpochSeconds(nowInput);
    const session = sessions.get(handle);
    if (!session || session.subject !== subject) {
      return Promise.resolve(
        Object.freeze({ found: false, alreadyRevoked: false }),
      );
    }
    const alreadyRevoked =
      session.revokedAt !== null || session.expiresAt <= now;
    revoked.set(handle, session.expiresAt);
    sessions.set(handle, {
      ...session,
      revokedAt: session.revokedAt ?? now,
    });
    return Promise.resolve(Object.freeze({ found: true, alreadyRevoked }));
  }

  function getPrincipalAdminState(
    subjectInput: string,
  ): Promise<AuthPrincipalAdminState | null> {
    const subject = normalizedSubject(subjectInput);
    return Promise.resolve(principalStates.get(subject) ?? null);
  }

  async function setPrincipalAdminState(
    input: SetAuthPrincipalAdminStateInput,
  ) {
    const subject = normalizedSubject(input.subject);
    const state = nextPrincipalState(
      input,
      principalStates.get(subject) ?? null,
    );
    const now = normalizedEpochSeconds(undefined);
    let revokedSessions = 0;
    // No await between the state change and all revocations.
    principalStates.set(subject, state);
    for (const [key, row] of sessions) {
      if (
        row.subject !== subject ||
        row.revokedAt !== null ||
        row.expiresAt <= now
      )
        continue;
      revoked.set(key, Math.max(revoked.get(key) ?? 0, row.expiresAt));
      row.revokedAt = now;
      revokedSessions++;
    }
    return Promise.resolve(Object.freeze({ ...state, revokedSessions }));
  }

  function claimAdminMutationReplay(
    input: ClaimAuthAdminMutationReplayInput,
  ): Promise<AuthAdminMutationReplayDecision> {
    const actorSubject = normalizedSubject(input.actorSubject);
    const idempotencyKey = normalizedIdempotencyKey(input.idempotencyKey);
    const requestFingerprint = normalizedRequestFingerprint(
      input.requestFingerprint,
    );
    const ttlMs = normalizedReplayTtlMs(input.ttlMs);
    const now = normalizedNowMs(input.nowMs);
    const replayKey = hashedKey(
      "admin-mutation-replay",
      `${actorSubject}:${idempotencyKey}`,
    );
    const current = adminMutationReplay.get(replayKey);
    if (!current || current.expiresAt <= now) {
      adminMutationReplay.set(replayKey, {
        actorSubject,
        requestFingerprint,
        expiresAt: now + ttlMs,
      });
      return Promise.resolve("claimed");
    }
    if (
      current.actorSubject === actorSubject &&
      current.requestFingerprint === requestFingerprint
    ) {
      return Promise.resolve("replay");
    }
    return Promise.resolve("conflict");
  }

  function revoke(session: RevocableAuthSession): Promise<void> {
    const now = normalizedEpochSeconds(undefined);
    const handle = hashedKey("session", session.sessionId);
    revoked.set(handle, session.expiresAt);
    const registered = sessions.get(handle);
    if (registered) {
      sessions.set(handle, {
        ...registered,
        revokedAt: registered.revokedAt ?? now,
      });
    }
    return Promise.resolve();
  }

  function close(): Promise<void> {
    attempts.clear();
    revoked.clear();
    principalStates.clear();
    adminMutationReplay.clear();
    sessions.clear();
    return Promise.resolve();
  }

  return Object.freeze({
    initialize,
    consumeLoginAttempt,
    isRevoked,
    registerSession,
    listSessions,
    revokeSessionHandle,
    async readActiveMemberships(subject: string) {
      normalizedSubject(subject);
      return Promise.resolve(Object.freeze([]));
    },
    getPrincipalAdminState,
    setPrincipalAdminState,
    claimAdminMutationReplay,
    revoke,
    close,
  });
}

export function createSqlAuthSecurityState(
  pool: AuthSqlPool,
  options: {
    readonly closePool?: boolean;
    readonly applySchema?: boolean;
  } = {},
): AuthSecurityState {
  const closePool = options.closePool ?? true;
  const applySchema = options.applySchema ?? true;
  let initialized = false;
  let lastCleanupMs = 0;

  async function cleanupExpired(
    nowMs: number,
    windowMs: number,
  ): Promise<void> {
    const cleanupIntervalMs = Math.max(windowMs, 60_000);
    if (nowMs - lastCleanupMs < cleanupIntervalMs) return;
    lastCleanupMs = nowMs;
    const nowEpochSeconds = Math.floor(nowMs / 1000);
    const sessionRegistryCutoff = Math.max(
      0,
      nowEpochSeconds - sessionRegistryRetentionSeconds,
    );
    const rateLimitCutoff = Math.max(0, nowMs - windowMs * 2);
    await Promise.all([
      pool.execute(
        "DELETE FROM auth_session_revocations WHERE expires_at <= ? LIMIT 1000",
        [nowEpochSeconds],
      ),
      pool.execute(
        "DELETE FROM auth_session_registry WHERE expires_at <= ? LIMIT 1000",
        [sessionRegistryCutoff],
      ),
      pool.execute(
        "DELETE FROM auth_login_rate_limits WHERE updated_at < ? LIMIT 1000",
        [rateLimitCutoff],
      ),
      pool.execute(
        "DELETE FROM auth_admin_mutation_replay_guard WHERE expires_at <= ? LIMIT 1000",
        [nowMs],
      ),
    ]);
  }

  async function initialize(): Promise<void> {
    if (initialized) return;
    if (applySchema) {
      for (const statement of authSecuritySchemaStatements) {
        await pool.query(statement);
      }
    } else {
      for (const table of authSecurityTableNames) {
        await pool.query(`SELECT 1 FROM ${table} LIMIT 0`);
      }
    }
    initialized = true;
  }

  async function consumeLoginAttempt(
    key: string,
    policy: AuthLoginRateLimitPolicy,
    nowInput?: number,
  ): Promise<boolean> {
    await initialize();
    const now = normalizedNowMs(nowInput);
    const windowMs = positiveInteger(
      policy.windowMs,
      "Login rate-limit windowMs",
    );
    const limit = positiveInteger(policy.limit, "Login rate-limit limit");
    const limiterKey = hashedKey("login", key);
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT INTO auth_login_rate_limits
          (limiter_key, window_started_at, attempts, updated_at)
         VALUES (?, ?, 0, ?)
         ON DUPLICATE KEY UPDATE limiter_key = VALUES(limiter_key)`,
        [limiterKey, now, now],
      );
      const [result] = await connection.execute(
        `SELECT window_started_at, attempts
           FROM auth_login_rate_limits
          WHERE limiter_key = ?
          FOR UPDATE`,
        [limiterKey],
      );
      const current = rowsFromResult<LoginRateLimitRow>(result)[0];
      if (!current) throw new Error("AUTH_RATE_LIMIT_STATE_MISSING");

      const windowStartedAt = Number(current.window_started_at);
      const reset = now - windowStartedAt >= windowMs;
      const nextWindowStartedAt = reset ? now : windowStartedAt;
      const nextAttempts = reset ? 1 : Number(current.attempts) + 1;
      await connection.execute(
        `UPDATE auth_login_rate_limits
            SET window_started_at = ?, attempts = ?, updated_at = ?
          WHERE limiter_key = ?`,
        [nextWindowStartedAt, nextAttempts, now, limiterKey],
      );
      await connection.commit();
      void cleanupExpired(now, windowMs).catch(() => undefined);
      return nextAttempts <= limit;
    } catch (error) {
      await rollbackQuietly(connection);
      throw error;
    } finally {
      connection.release();
    }
  }

  async function isRevoked(
    sessionId: string,
    nowInput?: number,
  ): Promise<boolean> {
    await initialize();
    const now = normalizedEpochSeconds(nowInput);
    const sessionKey = hashedKey("session", sessionId);
    const [result] = await pool.execute(
      `SELECT expires_at
         FROM auth_session_revocations
        WHERE session_key = ?
        LIMIT 1`,
      [sessionKey],
    );
    const row = rowsFromResult<RevocationRow>(result)[0];
    if (!row) return false;
    const expiresAt = Number(row.expires_at);
    if (expiresAt > now) return true;
    await pool.execute(
      "DELETE FROM auth_session_revocations WHERE session_key = ? AND expires_at <= ?",
      [sessionKey, now],
    );
    return false;
  }

  async function registerSession(
    session: RegisterableAuthSession,
  ): Promise<void> {
    await initialize();
    const subject = normalizedSubject(session.subject);
    const issuedAt = normalizedEpochSeconds(session.issuedAt);
    const expiresAt = normalizedEpochSeconds(session.expiresAt);
    if (expiresAt <= issuedAt) {
      throw new Error("Auth session expiry must be after issuance.");
    }
    await withPrincipalLock(subject, async (connection, current) => {
      assertVersion(current, session.authorityVersion);
      if (current?.status === "blocked")
        throw new Error("AUTH_AUTHORITY_CHANGED");
      await connection.execute(
        `INSERT INTO auth_session_registry
          (session_key, actor_subject, issued_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL)
         ON DUPLICATE KEY UPDATE
           expires_at = GREATEST(expires_at, VALUES(expires_at))`,
        [hashedKey("session", session.sessionId), subject, issuedAt, expiresAt],
      );
    });
  }

  async function listSessions(
    subjectInput: string,
    nowInput?: number,
  ): Promise<readonly AuthSessionRecord[]> {
    await initialize();
    const subject = normalizedSubject(subjectInput);
    const now = normalizedEpochSeconds(nowInput);
    const [result] = await pool.execute(
      `SELECT session_key, actor_subject, issued_at, expires_at, revoked_at
         FROM auth_session_registry
        WHERE actor_subject = ? AND BINARY actor_subject = BINARY ?
        ORDER BY issued_at DESC
        LIMIT 100`,
      [subject, subject],
    );
    return Object.freeze(
      rowsFromResult<SessionRegistryRow>(result).map((row) =>
        sessionRecord(row, now),
      ),
    );
  }

  async function revokeSessionHandle(
    subjectInput: string,
    handleInput: string,
    nowInput?: number,
  ): Promise<AuthSessionRevocationResult> {
    await initialize();
    const subject = normalizedSubject(subjectInput);
    const handle = normalizedSessionHandle(handleInput);
    const now = normalizedEpochSeconds(nowInput);
    const connection = await pool.getConnection();

    let inTransaction = false;
    let committed = false;
    async function commit() {
      inTransaction = false;
      await connection.commit();
      committed = true;
    }

    try {
      await connection.beginTransaction();
      inTransaction = true;
      const [result] = await connection.execute(
        `SELECT session_key, actor_subject, issued_at, expires_at, revoked_at
           FROM auth_session_registry
          WHERE session_key = ? AND actor_subject = ? AND BINARY actor_subject = BINARY ?
          FOR UPDATE`,
        [handle, subject, subject],
      );
      const row = rowsFromResult<SessionRegistryRow>(result)[0];
      if (!row) {
        await commit();
        return Object.freeze({ found: false, alreadyRevoked: false });
      }

      const expiresAt = Number(row.expires_at);
      const alreadyRevoked = row.revoked_at !== null || expiresAt <= now;
      await connection.execute(
        `INSERT INTO auth_session_revocations
          (session_key, expires_at, revoked_at)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE
           expires_at = GREATEST(expires_at, VALUES(expires_at)),
           revoked_at = VALUES(revoked_at)`,
        [handle, expiresAt, now],
      );
      await connection.execute(
        `UPDATE auth_session_registry
            SET revoked_at = COALESCE(revoked_at, ?)
          WHERE session_key = ? AND actor_subject = ? AND BINARY actor_subject = BINARY ?`,
        [now, handle, subject, subject],
      );
      await commit();
      return Object.freeze({ found: true, alreadyRevoked });
    } catch (error) {
      // A rejected BEGIN or COMMIT leaves the server outcome unknown.
      let rolledBack = false;
      if (inTransaction) {
        try {
          await connection.rollback();
          rolledBack = true;
        } catch {
          // Discard below. Never retry a revocation here.
        }
      }
      try {
        if (rolledBack) connection.release();
        else connection.destroy();
      } catch {
        // Preserve the original error. Release may already have transferred ownership.
      }
      throw error;
    } finally {
      if (committed) connection.release();
    }
  }

  async function readActiveMemberships(
    input: string,
  ): Promise<readonly ActiveMembership[]> {
    const subject = normalizedSubject(input);
    await initialize();
    const [result] = await pool.execute(
      `SELECT membership_id AS membershipId, actor_subject AS subject,
              business_id AS businessId, place_id AS placeId,
              destination_id AS destinationId, role, status
         FROM auth_business_memberships
        WHERE actor_subject = ? AND status = 'active'
          AND role IN ('BUSINESS_OWNER', 'BUSINESS_MANAGER', 'BUSINESS_VIEWER')
        ORDER BY destination_id, business_id, place_id, membership_id`,
      [subject],
    );
    if (!Array.isArray(result)) throw new Error("Invalid membership result");
    return Object.freeze(
      rowsFromResult<ActiveMembership>(result).map((row) => {
        if (
          row.subject !== subject ||
          row.status !== "active" ||
          (row.role !== "BUSINESS_OWNER" &&
            row.role !== "BUSINESS_MANAGER" &&
            row.role !== "BUSINESS_VIEWER") ||
          ![
            row.membershipId,
            row.businessId,
            row.placeId,
            row.destinationId,
          ].every(
            (id) =>
              typeof id === "string" &&
              id.length > 0 &&
              id.trim() === id &&
              !containsControlCharacter(id),
          )
        )
          throw new Error("Invalid membership row");
        return Object.freeze({ ...row });
      }),
    );
  }

  async function readPrincipal(
    subject: string,
    connection?: AuthSqlConnection,
  ): Promise<AuthPrincipalAdminState | null> {
    const [result] = await (connection ?? pool).execute(
      `SELECT actor_subject, status, role_override, updated_at, updated_by,
              CAST(authority_version AS CHAR) AS authority_version
         FROM auth_principal_admin_state
        WHERE actor_subject = ?${connection ? " FOR UPDATE" : ""}`,
      [subject],
    );
    if (!Array.isArray(result) || result.length > 1)
      throw new Error("AUTH_PRINCIPAL_ADMIN_STATE_INVALID");
    if (!result.length) return null;
    const [row] = rowsFromResult<PrincipalAdminStateRow>(result);
    if (!row || row.actor_subject !== subject)
      throw new Error("AUTH_PRINCIPAL_ADMIN_STATE_INVALID");
    return principalAdminState(row);
  }

  async function getPrincipalAdminState(subjectInput: string) {
    await initialize();
    return readPrincipal(normalizedSubject(subjectInput));
  }

  async function withPrincipalLock<T>(
    subject: string,
    operation: (
      connection: AuthSqlConnection,
      current: AuthPrincipalAdminState | null,
    ) => Promise<T>,
  ): Promise<T> {
    const connection = await pool.getConnection();
    let started = false;
    let result: T;
    try {
      // Next transaction only. A missing primary key must also be gap-locked.
      await connection.execute(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
      );
      await connection.beginTransaction();
      started = true;
      const current = await readPrincipal(subject, connection);
      result = await operation(connection, current);
      started = false;
      await connection.commit();
    } catch (error) {
      let reusable = false;
      if (started) {
        try {
          await connection.rollback();
          reusable = true;
        } catch {
          // Unknown outcome. Discard the connection without retrying.
        }
      }
      try {
        if (reusable) connection.release();
        else connection.destroy();
      } catch {
        // Preserve the primary failure; never recycle after an uncertain outcome.
      }
      throw error;
    }
    connection.release();
    return result;
  }

  async function setPrincipalAdminState(
    input: SetAuthPrincipalAdminStateInput,
  ) {
    await initialize();
    const subject = normalizedSubject(input.subject);
    return withPrincipalLock(subject, async (connection, current) => {
      const state = nextPrincipalState(input, current);
      await connection.execute(
        `INSERT INTO auth_principal_admin_state
        (actor_subject, status, role_override, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         authority_version = authority_version + IF(
           status = VALUES(status) AND
           (BINARY role_override <=> BINARY VALUES(role_override)), 0, 1),
         status = VALUES(status),
         role_override = VALUES(role_override),
         updated_at = VALUES(updated_at),
         updated_by = VALUES(updated_by)`,
        [
          state.subject,
          state.status,
          state.roleOverride,
          state.updatedAt,
          state.updatedBy,
        ],
      );
      const written = await readPrincipal(subject, connection);
      if (
        !written ||
        written.authorityVersion !== state.authorityVersion ||
        written.status !== state.status ||
        written.roleOverride !== state.roleOverride ||
        written.updatedAt !== state.updatedAt ||
        written.updatedBy !== state.updatedBy
      )
        throw new Error("AUTH_PRINCIPAL_ADMIN_STATE_INVALID");

      // Match the single-session lock order: registry before revocations.
      // The secondary binary predicate prevents case/accent-equivalent owners from matching.
      const now = normalizedEpochSeconds(undefined);
      const [changed] = await connection.execute(
        `UPDATE auth_session_registry SET revoked_at = ?
          WHERE actor_subject = ? AND BINARY actor_subject = BINARY ?
            AND revoked_at IS NULL AND expires_at > ?`,
        [now, subject, subject, now],
      );
      const revokedSessions = (changed as { affectedRows: number })
        .affectedRows;
      if (!Number.isSafeInteger(revokedSessions) || revokedSessions < 0)
        throw new Error("AUTH_SESSION_REVOCATION_COUNT_INVALID");
      if (revokedSessions > 0) {
        await connection.execute(
          `INSERT INTO auth_session_revocations (session_key, expires_at, revoked_at)
           SELECT session_key, expires_at, revoked_at FROM auth_session_registry
            WHERE actor_subject = ? AND BINARY actor_subject = BINARY ?
              AND revoked_at = ? AND expires_at > ?
            ORDER BY session_key
           ON DUPLICATE KEY UPDATE
             expires_at = GREATEST(auth_session_revocations.expires_at, VALUES(expires_at))`,
          [subject, subject, now, now],
        );
      }
      return Object.freeze({ ...written, revokedSessions });
    });
  }

  async function claimAdminMutationReplay(
    input: ClaimAuthAdminMutationReplayInput,
  ): Promise<AuthAdminMutationReplayDecision> {
    await initialize();
    const actorSubject = normalizedSubject(input.actorSubject);
    const idempotencyKey = normalizedIdempotencyKey(input.idempotencyKey);
    const requestFingerprint = normalizedRequestFingerprint(
      input.requestFingerprint,
    );
    const ttlMs = normalizedReplayTtlMs(input.ttlMs);
    const now = normalizedNowMs(input.nowMs);
    const replayKey = hashedKey(
      "admin-mutation-replay",
      `${actorSubject}:${idempotencyKey}`,
    );
    const expiresAt = now + ttlMs;
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();
      const [insertResult] = await connection.execute(
        `INSERT IGNORE INTO auth_admin_mutation_replay_guard
          (replay_key, actor_subject, request_fingerprint, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
        [replayKey, actorSubject, requestFingerprint, now, expiresAt],
      );
      const affectedRows =
        insertResult &&
        typeof insertResult === "object" &&
        "affectedRows" in insertResult
          ? Number((insertResult as { affectedRows?: unknown }).affectedRows)
          : 0;
      if (affectedRows === 1) {
        await connection.commit();
        void cleanupExpired(now, ttlMs).catch(() => undefined);
        return "claimed";
      }

      const [result] = await connection.execute(
        `SELECT actor_subject, request_fingerprint, expires_at
           FROM auth_admin_mutation_replay_guard
          WHERE replay_key = ?
          FOR UPDATE`,
        [replayKey],
      );
      const current = rowsFromResult<AdminMutationReplayRow>(result)[0];
      if (!current) {
        throw new Error("AUTH_ADMIN_REPLAY_STATE_MISSING");
      }

      const currentExpiresAt = Number(current.expires_at);
      if (currentExpiresAt <= now) {
        await connection.execute(
          `UPDATE auth_admin_mutation_replay_guard
              SET actor_subject = ?, request_fingerprint = ?,
                  created_at = ?, expires_at = ?
            WHERE replay_key = ?`,
          [actorSubject, requestFingerprint, now, expiresAt, replayKey],
        );
        await connection.commit();
        void cleanupExpired(now, ttlMs).catch(() => undefined);
        return "claimed";
      }

      const decision =
        current.actor_subject === actorSubject &&
        current.request_fingerprint === requestFingerprint
          ? "replay"
          : "conflict";
      await connection.commit();
      void cleanupExpired(now, ttlMs).catch(() => undefined);
      return decision;
    } catch (error) {
      await rollbackQuietly(connection);
      throw error;
    } finally {
      connection.release();
    }
  }

  async function revoke(session: RevocableAuthSession): Promise<void> {
    await initialize();
    const now = normalizedEpochSeconds(undefined);
    const handle = hashedKey("session", session.sessionId);
    const connection = await pool.getConnection();
    let inTransaction = false;
    try {
      await connection.beginTransaction();
      inTransaction = true;
      // Match revokeSessionHandle lock order, even on repeated logout.
      await connection.execute(
        `SELECT session_key FROM auth_session_registry
          WHERE session_key = ? FOR UPDATE`,
        [handle],
      );
      await connection.execute(
        `INSERT INTO auth_session_revocations
          (session_key, expires_at, revoked_at)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE
           expires_at = GREATEST(expires_at, VALUES(expires_at)),
           revoked_at = VALUES(revoked_at)`,
        [handle, session.expiresAt, now],
      );
      await connection.execute(
        `UPDATE auth_session_registry
            SET revoked_at = COALESCE(revoked_at, ?)
          WHERE session_key = ?`,
        [now, handle],
      );
      inTransaction = false;
      await connection.commit();
    } catch (error) {
      // A rejected BEGIN or COMMIT leaves the server outcome unknown.
      let rolledBack = false;
      if (inTransaction) {
        try {
          await connection.rollback();
          rolledBack = true;
        } catch {
          // Discard below. Never retry a revocation here.
        }
      }
      try {
        if (rolledBack) connection.release();
        else connection.destroy();
      } catch {
        // Preserve the original error. Release may already have transferred ownership.
      }
      throw error;
    }
    connection.release();
  }

  async function close(): Promise<void> {
    if (closePool) await pool.end();
  }

  return Object.freeze({
    initialize,
    consumeLoginAttempt,
    isRevoked,
    registerSession,
    listSessions,
    revokeSessionHandle,
    readActiveMemberships,
    getPrincipalAdminState,
    setPrincipalAdminState,
    claimAdminMutationReplay,
    revoke,
    close,
  });
}
