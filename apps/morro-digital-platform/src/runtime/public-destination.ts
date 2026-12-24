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

export function isValidDestination(
  value: unknown,
): value is PublicDestinationConfig {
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
  pathname = globalThis.location?.pathname ?? "/",
  page = globalThis.document?.documentElement.dataset,
): Promise<ResolvedPublicDestination> {
  const routeId = /^\/d\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/u.exec(pathname)?.[1];
  if (
    (pathname.startsWith("/d/") && !routeId) ||
    (routeId?.length ?? 0) > 120
  ) {
    throw new Error("DESTINATION_ROUTE_INVALID");
  }
  const governed =
    page?.destinationTheme === "governed" ||
    Boolean(
      page?.destinationId &&
      page.destinationId !== morroDeSaoPauloDestination.id,
    );
  const scoped = Boolean(routeId) || governed;
  const endpoint = routeId
    ? `/d/${routeId}/api/runtime/destination`
    : "/api/runtime/destination";
  try {
    const response = await fetcher(endpoint, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      ...(scoped ? { redirect: "error" as const } : {}),
    });
    if (!response.ok) throw new Error("DESTINATION_UNAVAILABLE");

    const envelope = (await response.json()) as PublicDestinationEnvelope;
    if (
      !isValidDestination(envelope.destination) ||
      !isValidSource(envelope.source) ||
      (routeId && envelope.destination.id !== routeId) ||
      (governed &&
        page?.destinationId &&
        envelope.destination.id !== page.destinationId) ||
      (scoped && envelope.source !== "destination-owner")
    ) {
      throw new Error("DESTINATION_UNAVAILABLE");
    }

    return Object.freeze({
      destination: Object.freeze(envelope.destination),
      source: envelope.source,
    });
  } catch {
    if (scoped) throw new Error("DESTINATION_UNAVAILABLE");
    return staticFallback();
  }
}
