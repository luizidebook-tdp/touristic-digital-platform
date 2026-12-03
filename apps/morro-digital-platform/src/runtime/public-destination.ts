import { morroDeSaoPauloDestination } from "../config/destination.js";

const DESTINATION_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export interface PublicDestinationConfig {
  readonly id: string;
  readonly name: string;
  readonly countryCode: string;
  readonly timezone: string;
  readonly currency: string;
  readonly center: Readonly<{ latitude: number; longitude: number }>;
  readonly radiusMeters: number;
  readonly modules: Readonly<Record<string, boolean>>;
}

export type MorroPublicDestination = PublicDestinationConfig;
export type PublicDestinationSource = "destination-owner" | "static-fallback";

export interface ResolvedPublicDestination {
  readonly destination: PublicDestinationConfig;
  readonly source: PublicDestinationSource;
}

interface PublicDestinationEnvelope {
  readonly destination?: PublicDestinationConfig;
  readonly source?: PublicDestinationSource;
}

const staticFallback = (): ResolvedPublicDestination =>
  Object.freeze({
    destination: morroDeSaoPauloDestination,
    source: "static-fallback" as const,
  });

function isValidDestination(value: unknown): value is PublicDestinationConfig {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<PublicDestinationConfig>;
  return (
    typeof candidate.id === "string" &&
    DESTINATION_ID.test(candidate.id) &&
    typeof candidate.name === "string" &&
    Boolean(candidate.name.trim()) &&
    typeof candidate.countryCode === "string" &&
    /^[A-Z]{2}$/u.test(candidate.countryCode) &&
    typeof candidate.timezone === "string" &&
    Boolean(candidate.timezone.trim()) &&
    typeof candidate.currency === "string" &&
    /^[A-Z]{3}$/u.test(candidate.currency) &&
    Number.isFinite(candidate.center?.latitude) &&
    Number.isFinite(candidate.center?.longitude) &&
    typeof candidate.radiusMeters === "number" &&
    Number.isFinite(candidate.radiusMeters) &&
    candidate.radiusMeters > 0 &&
    typeof candidate.modules === "object" &&
    candidate.modules !== null &&
    !Array.isArray(candidate.modules) &&
    Object.values(candidate.modules).every((flag) => typeof flag === "boolean")
  );
}

function isValidSource(value: unknown): value is PublicDestinationSource {
  return value === "destination-owner" || value === "static-fallback";
}

export async function loadPublicDestination(
  fetcher: typeof fetch = fetch,
): Promise<ResolvedPublicDestination> {
  try {
    const response = await fetcher("/api/runtime/destination", {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) return staticFallback();

    const envelope = (await response.json()) as PublicDestinationEnvelope;
    if (
      !isValidDestination(envelope.destination) ||
      !isValidSource(envelope.source)
    ) {
      return staticFallback();
    }

    return Object.freeze({
      destination: Object.freeze(envelope.destination),
      source: envelope.source,
    });
  } catch {
    return staticFallback();
  }
}
