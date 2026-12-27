import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import {
  normalizeAuthSessionIdentity,
  normalizeBusinessScopes,
  type AuthRole,
  type AuthSessionIdentity,
} from "@touristic/auth";

import {
  isAuthorityVersion,
  type AuthSecurityState,
  type RegisterableAuthSession,
} from "./security-state.js";

export * from "./credentials.js";
export * from "./revocation.js";
export * from "./security-state.js";

export const sessionCookieName = "md_dashboard_session";
export const defaultSessionTtlSeconds = 8 * 60 * 60;

export interface AuthSessionPrincipal {
  readonly subject: string;
  readonly email: string;
  readonly role: AuthRole;
  readonly businessIds: readonly string[];
}

export interface CreateSessionTokenOptions {
  readonly nowEpochSeconds?: number;
  readonly ttlSeconds?: number;
  readonly sessionId?: string;
  readonly authorityVersion?: string;
}

export interface SessionCookieOptions {
  readonly maxAgeSeconds?: number;
  readonly secure?: boolean;
}

export interface SameOriginInput {
  readonly expectedOrigin: string;
  readonly origin?: string | null;
  readonly referer?: string | null;
  readonly production?: boolean;
}

function stripControlCharacters(value: string): string {
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127 ? " " : character;
  }).join("");
}

function safeString(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return stripControlCharacters(value)
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, maxLength);
}

function normalizedSecret(value: unknown): string | null {
  const secret = safeString(value, 1000);
  return secret.length >= 32 ? secret : null;
}

function normalizedTtl(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return defaultSessionTtlSeconds;
  }
  return Math.max(300, Math.min(7 * 24 * 60 * 60, Math.floor(value)));
}

function encodePayload(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signPart(part: string, secret: string): string {
  return createHmac("sha256", secret).update(part).digest("base64url");
}

function timingSafeTextEqual(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = Buffer.from(left ?? "");
  const b = Buffer.from(right ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createSessionToken(
  principal: AuthSessionPrincipal,
  secretInput: unknown,
  options: CreateSessionTokenOptions = {},
): string | null {
  const secret = normalizedSecret(secretInput);
  if (!secret) return null;

  const nowEpochSeconds = Math.floor(
    options.nowEpochSeconds ?? Date.now() / 1000,
  );
  if (!Number.isFinite(nowEpochSeconds) || nowEpochSeconds < 0) return null;

  const ttlSeconds = normalizedTtl(options.ttlSeconds);
  const session = normalizeAuthSessionIdentity({
    subject: principal.subject,
    email: principal.email,
    role: principal.role,
    businessIds: normalizeBusinessScopes(principal.businessIds),
    issuedAt: nowEpochSeconds,
    expiresAt: nowEpochSeconds + ttlSeconds,
    sessionId: options.sessionId ?? randomUUID(),
  });
  if (!session) return null;

  const av = options.authorityVersion;
  if (av !== undefined && !isAuthorityVersion(av)) return null;
  const part = encodePayload({
    av,
    sub: session.subject,
    email: session.email,
    role: session.role,
    businessIds: session.businessIds,
    iat: session.issuedAt,
    exp: session.expiresAt,
    jti: session.sessionId,
  });

  return `${part}.${signPart(part, secret)}`;
}

export function verifySessionToken(
  token: string | null | undefined,
  secretInput: unknown,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
): (AuthSessionIdentity & { readonly authorityVersion?: string }) | null {
  const secret = normalizedSecret(secretInput);
  if (!secret || !Number.isFinite(nowEpochSeconds)) return null;

  const [part, signature, ...rest] = (token ?? "").split(".");
  if (!part || !signature || rest.length > 0) return null;
  if (!timingSafeTextEqual(signature, signPart(part, secret))) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(part, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    // This foundation only supports configured V1 tokens; do not accept a
    // contextual envelope until its separately reviewed authority is wired.
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      "unit" in payload ||
      "v" in payload ||
      "context" in payload
    )
      return null;

    const session = normalizeAuthSessionIdentity({
      subject: payload.sub,
      email: payload.email,
      role: payload.role,
      businessIds: payload.businessIds,
      issuedAt: payload.iat,
      expiresAt: payload.exp,
      sessionId: payload.jti,
    });

    if (!session || session.expiresAt <= nowEpochSeconds) return null;
    if (payload.av === undefined) return session;
    if (!isAuthorityVersion(payload.av)) return null;
    return Object.freeze({ ...session, authorityVersion: payload.av });
  } catch {
    return null;
  }
}

export function csrfTokenForSession(
  session: AuthSessionIdentity,
  secretInput: unknown,
): string | null {
  const secret = normalizedSecret(secretInput);
  if (!secret) return null;
  return createHmac("sha256", secret)
    .update(`csrf:${session.sessionId}`)
    .digest("base64url");
}

export function verifyCsrfToken(
  provided: string | null | undefined,
  session: AuthSessionIdentity,
  secretInput: unknown,
): boolean {
  const expected = csrfTokenForSession(session, secretInput);
  return Boolean(expected && timingSafeTextEqual(provided, expected));
}

export function parseCookies(
  header: string | null | undefined,
): Readonly<Record<string, string>> {
  const cookies: Record<string, string> = {};
  for (const pair of (header ?? "").split(";")) {
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const key = pair.slice(0, separator).trim();
    const rawValue = pair.slice(separator + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return Object.freeze(cookies);
}

export function serializeSessionCookie(
  token: string,
  options: SessionCookieOptions = {},
): string {
  const maxAge = normalizedTtl(options.maxAgeSeconds);
  const parts = [
    `${sessionCookieName}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAge}`,
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

export function serializeClearedSessionCookie(secure = false): string {
  const parts = [
    `${sessionCookieName}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function isSameOriginAllowed(input: SameOriginInput): boolean {
  const expectedOrigin = safeString(input.expectedOrigin, 300);
  if (!expectedOrigin) return false;

  const origin = safeString(input.origin, 300);
  if (origin) return origin === expectedOrigin;

  const referer = safeString(input.referer, 500);
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }

  return !input.production;
}

export function safeDashboardReturnPath(value: unknown): string {
  const fallback = "/dashboard/index-v3-improved.html";
  const raw = safeString(value, 300);
  if (
    !raw.startsWith("/") ||
    raw.startsWith("//") ||
    raw.includes("\\") ||
    /%(?:2e|2f|5c)/iu.test(raw)
  ) {
    return fallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw, "https://morro.invalid");
  } catch {
    return fallback;
  }
  if (parsed.origin !== "https://morro.invalid") return fallback;

  const pathname = parsed.pathname;
  const allowed =
    pathname.startsWith("/dashboard/") ||
    pathname.startsWith("/apps/control-center/") ||
    pathname.startsWith("/apps/admin-crm/") ||
    pathname === "/apps/morro-digital-platform/public/business-dashboard.html";
  if (!allowed) return fallback;

  return `${pathname}${parsed.search}${parsed.hash}`;
}

type VerifiedTraveler = {
  readonly subject: string;
  readonly verifiedAt: number;
};
type TravelerRow = VerifiedTraveler & RegisterableAuthSession;

// Request-scoped server ports. Never source either projection from the browser.
export function createTravelerSessions(
  secretInput: unknown,
  ports: Pick<AuthSecurityState, "registerSession" | "isRevoked" | "revoke"> & {
    readonly authenticate: () => Promise<VerifiedTraveler | null>;
    readonly readActive: (sessionId: string) => Promise<TravelerRow | null>;
  },
) {
  const secret = normalizedSecret(secretInput);
  if (!secret) throw Error("Traveler session unavailable");
  const name = "__Host-md_traveler";
  const valid = (p: VerifiedTraveler | null): p is VerifiedTraveler =>
    !!p &&
    typeof p.subject === "string" &&
    p.subject.length > 0 &&
    p.subject.length <= 191 &&
    safeString(p.subject, 191) === p.subject &&
    Number.isSafeInteger(p.verifiedAt) &&
    p.verifiedAt > 0 &&
    p.verifiedAt <= Date.now();
  const key = (nonce: string) => signPart("traveler/session/" + nonce, secret);
  const proof = (r: TravelerRow) =>
    signPart(
      "traveler/v1/" +
        encodePayload([
          r.sessionId,
          r.subject,
          r.verifiedAt,
          r.issuedAt,
          r.expiresAt,
        ]),
      secret,
    );
  async function current(sessionId: string, signature: string) {
    const r = await ports.readActive(sessionId);
    if (
      !r ||
      r.sessionId !== sessionId ||
      !valid(r) ||
      !Number.isSafeInteger(r.issuedAt) ||
      !Number.isSafeInteger(r.expiresAt) ||
      !timingSafeTextEqual(proof(r), signature)
    )
      return null;
    const snapshot = Object.freeze({
      subject: r.subject,
      sessionId,
      issuedAt: r.issuedAt,
      expiresAt: r.expiresAt,
    });
    if ((await ports.isRevoked(sessionId)) !== false) return null;
    const now = Math.floor(Date.now() / 1000);
    return snapshot.issuedAt <= now && now < snapshot.expiresAt
      ? snapshot
      : null;
  }
  async function read(header: string | null | undefined) {
    if (
      !header ||
      header
        .split(";")
        .filter(
          (v) => v.includes("=") && v.slice(0, v.indexOf("=")).trim() === name,
        ).length !== 1
    )
      return null;
    const value = parseCookies(header)[name];
    const match =
      value && /^([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})$/u.exec(value);
    if (!match || !match[1] || !match[2]) return null;
    return current(key(match[1]), match[2]);
  }
  return Object.freeze({
    async issue() {
      const person = await ports.authenticate();
      if (!valid(person)) return null;
      const issuedAt = Math.floor(Date.now() / 1000);
      const nonce = randomUUID();
      const row = {
        subject: person.subject,
        sessionId: key(nonce),
        issuedAt,
        expiresAt: issuedAt + defaultSessionTtlSeconds,
      };
      const signature = proof({ ...row, verifiedAt: person.verifiedAt });
      await ports.registerSession(row);
      if (!(await current(row.sessionId, signature))) return null;
      return (
        name +
        "=" +
        nonce +
        "." +
        signature +
        "; Path=/; Secure; HttpOnly; SameSite=Strict"
      );
    },
    async resolve(header: string | null | undefined) {
      const row = await read(header);
      return row ? Object.freeze({ subject: row.subject }) : null;
    },
    async logout(header: string | null | undefined) {
      const row = await read(header);
      if (!row) return false;
      await ports.revoke({
        sessionId: row.sessionId,
        expiresAt: row.expiresAt,
      });
      return true;
    },
  });
}
