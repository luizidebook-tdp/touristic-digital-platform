import mysql, { type Pool } from "mysql2/promise";
import type {
  DestinationDocument,
  DestinationRepository,
  DestinationStatus,
} from "@touristic/destinations";
import {
  sanitizeDestinationId,
  sanitizeDestinationInput,
} from "@touristic/destinations";

export interface DestinationOwnerClock {
  now(): string;
}

export type DestinationAdminResult =
  | Readonly<{
      status: "found" | "created" | "updated";
      data: DestinationDocument;
    }>
  | Readonly<{ status: "not_found" }>
  | Readonly<{ status: "conflict"; error: string }>
  | Readonly<{ status: "invalid"; error: string }>;

// Keep the repository decoder permissive for historical documents.
function sanitizeWrite(input: Readonly<Record<string, unknown>>) {
  const center = input.center as Record<string, unknown> | null;
  if (
    !Number.isFinite(center?.lat) ||
    !Number.isFinite(center?.lng) ||
    !Number.isFinite(center?.zoom)
  )
    return null;
  const clean = sanitizeDestinationInput(input);
  if (!clean || Math.abs(clean.center.lat) > 89) return null;
  if (clean.center.publication) {
    if (clean.id !== input.id || clean.center.publication.binding) return null;
    try {
      new Intl.DateTimeFormat("en", { timeZone: clean.timezone });
    } catch {
      return null;
    }
  }
  for (const key of [
    "marketplace",
    "map",
    "navigation",
    "assistant",
    "businessPortal",
    "adminCrm",
    "booking",
    "payments",
    "affiliates",
  ]) {
    const flag = clean.featureFlags[key];
    if (typeof flag === "boolean" && flag !== clean.modules.includes(key))
      return null;
  }
  return clean;
}

export class DestinationAdminService {
  public constructor(
    private readonly repository: DestinationRepository,
    private readonly clock: DestinationOwnerClock = {
      now: () => new Date().toISOString(),
    },
  ) {}

  public async list(): Promise<readonly DestinationDocument[]> {
    return this.repository.list();
  }

  public async read(id: unknown): Promise<DestinationAdminResult> {
    const normalized = sanitizeDestinationId(id);
    if (!normalized)
      return { status: "invalid", error: "DESTINATION_INVALID_ID" };
    const document = await this.repository.get(normalized);
    return document
      ? { status: "found", data: document }
      : { status: "not_found" };
  }

  public async create(
    input: Readonly<Record<string, unknown>>,
  ): Promise<DestinationAdminResult> {
    const clean = sanitizeWrite(input);
    if (!clean || (clean.center.publication && clean.status !== "suspended"))
      return { status: "invalid", error: "DESTINATION_INVALID_REQUEST" };
    const now = this.clock.now();
    const document: DestinationDocument = Object.freeze({
      ...clean,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    return (await this.repository.create(document))
      ? { status: "created", data: document }
      : { status: "conflict", error: "DESTINATION_ALREADY_EXISTS" };
  }

  public async replace(
    id: unknown,
    input: Readonly<Record<string, unknown>>,
    expectedVersion?: number,
    sharedHost?: string,
  ): Promise<DestinationAdminResult> {
    const normalized = sanitizeDestinationId(id);
    if (!normalized)
      return { status: "invalid", error: "DESTINATION_INVALID_ID" };
    const current = await this.repository.get(normalized);
    if (!current) return { status: "not_found" };
    if (expectedVersion !== undefined && current.version !== expectedVersion)
      return { status: "conflict", error: "DESTINATION_STALE_VERSION" };
    const clean = sanitizeWrite({ ...input, id: normalized });
    if (
      !clean ||
      current.id !== normalized ||
      (input.id !== undefined && input.id !== normalized)
    )
      return { status: "invalid", error: "DESTINATION_INVALID_REQUEST" };
    const publication = clean.center.publication;
    if (publication || current.center.publication || sharedHost !== undefined) {
      if (
        !publication ||
        !Number.isSafeInteger(expectedVersion) ||
        !Number.isSafeInteger(current.version + 1) ||
        (clean.status === "active"
          ? !sharedHost || !clean.modules.includes("map")
          : sharedHost !== undefined)
      )
        return { status: "invalid", error: "DESTINATION_PUBLICATION_REQUIRED" };
      // The administrator supplies geography. Only the server can bind a host.
      const binding = sharedHost
        ? {
            host: sharedHost,
            destinationId: normalized,
            version: current.version + 1,
          }
        : null;
      const bound = sanitizeDestinationInput({
        ...clean,
        center: { ...clean.center, publication: { ...publication, binding } },
      });
      if (!bound)
        return { status: "invalid", error: "DESTINATION_PUBLICATION_INVALID" };
      return this.save(current, bound);
    }
    return this.save(current, clean);
  }

  private async save(
    current: DestinationDocument,
    clean: Omit<DestinationDocument, "version" | "createdAt" | "updatedAt">,
  ): Promise<DestinationAdminResult> {
    const next: DestinationDocument = Object.freeze({
      ...clean,
      id: current.id,
      version: current.version + 1,
      createdAt: current.createdAt,
      updatedAt: this.clock.now(),
    });
    return (await this.repository.replace(current, next))
      ? { status: "updated", data: next }
      : { status: "conflict", error: "DESTINATION_STALE_VERSION" };
  }

  public async setStatus(
    id: unknown,
    status: DestinationStatus,
    expectedVersion?: number,
  ): Promise<DestinationAdminResult> {
    const normalized = sanitizeDestinationId(id);
    if (!normalized)
      return { status: "invalid", error: "DESTINATION_INVALID_ID" };
    const current = await this.repository.get(normalized);
    if (!current) return { status: "not_found" };
    if (expectedVersion !== undefined && current.version !== expectedVersion)
      return { status: "conflict", error: "DESTINATION_STALE_VERSION" };
    if (current.id !== normalized)
      return { status: "invalid", error: "DESTINATION_INVALID_ID" };
    const publication = current.center.publication;
    if (
      publication &&
      (status !== "suspended" || !Number.isSafeInteger(expectedVersion))
    )
      return { status: "invalid", error: "DESTINATION_PUBLICATION_REQUIRED" };
    if (status === "suspended") {
      const center = publication
        ? Object.freeze({
            ...current.center,
            publication: Object.freeze({ ...publication, binding: null }),
          })
        : current.center;
      return this.save(current, { ...current, center, status });
    }
    return this.replace(
      normalized,
      { ...current, status },
      expectedVersion === undefined ? current.version : expectedVersion,
    );
  }
}

export class MemoryDestinationRepository implements DestinationRepository {
  private readonly documents = new Map<string, DestinationDocument>();

  public get(id: string): Promise<DestinationDocument | null> {
    return Promise.resolve(this.documents.get(id) ?? null);
  }

  public list(): Promise<readonly DestinationDocument[]> {
    return Promise.resolve(
      Object.freeze(
        [...this.documents.values()].sort((a, b) => a.id.localeCompare(b.id)),
      ),
    );
  }

  public create(document: DestinationDocument): Promise<boolean> {
    if (this.documents.has(document.id)) return Promise.resolve(false);
    this.documents.set(document.id, document);
    return Promise.resolve(true);
  }

  public replace(
    expected: DestinationDocument,
    next: DestinationDocument,
  ): Promise<boolean> {
    const current = this.documents.get(expected.id);
    if (!current || current.version !== expected.version) {
      return Promise.resolve(false);
    }
    this.documents.set(next.id, next);
    return Promise.resolve(true);
  }
}

export * from "./mysql-destination-repository.js";
export * from "./schema.js";

import { MySqlDestinationRepository } from "./mysql-destination-repository.js";
import { destinationsSchemaSql } from "./schema.js";

export function createDestinationsMySqlPool(
  databaseUrl = process.env.DESTINATIONS_DATABASE_URL,
): Pool {
  if (!databaseUrl) throw new Error("DESTINATIONS_DATABASE_URL_REQUIRED");
  const connectionLimit = Number(
    process.env.DESTINATIONS_DATABASE_POOL_SIZE ?? 6,
  );
  if (
    !Number.isInteger(connectionLimit) ||
    connectionLimit < 1 ||
    connectionLimit > 64
  ) {
    throw new Error("DESTINATIONS_DATABASE_POOL_SIZE_INVALID");
  }
  return mysql.createPool({
    uri: databaseUrl,
    connectionLimit,
    waitForConnections: true,
    timezone: "Z",
  });
}

export async function applyDestinationsSchema(pool: Pool): Promise<void> {
  await pool.query(destinationsSchemaSql);
}

export function createDestinationAdminService(
  pool: Pool,
): DestinationAdminService {
  return new DestinationAdminService(new MySqlDestinationRepository(pool));
}

export const morroDeSaoPauloDestinationBootstrap = Object.freeze({
  id: "morro-de-sao-paulo",
  status: "active",
  locale: "pt-BR",
  timezone: "America/Bahia",
  currency: "BRL",
  branding: Object.freeze({
    name: "Morro de São Paulo",
    shortName: "Morro",
    tagline: "Descubra Morro de São Paulo",
  }),
  center: Object.freeze({
    lat: -13.3833,
    lng: -38.9167,
    zoom: 13,
  }),
  modules: Object.freeze([
    "marketplace",
    "map",
    "navigation",
    "assistant",
    "businessPortal",
    "adminCrm",
  ]),
  featureFlags: Object.freeze({
    marketplace: true,
    map: true,
    navigation: true,
    assistant: true,
    businessPortal: true,
    adminCrm: true,
    booking: false,
    payments: false,
    affiliates: false,
  }),
});

export async function bootstrapMorroDeSaoPauloDestination(
  service: DestinationAdminService,
): Promise<DestinationAdminResult> {
  const current = await service.read(morroDeSaoPauloDestinationBootstrap.id);
  if (current.status === "found") return current;
  if (current.status !== "not_found") return current;
  return service.create(morroDeSaoPauloDestinationBootstrap);
}
