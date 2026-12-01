import type { DashboardAuthClient } from "@touristic/auth-browser";
export function mountAdministrativePortal(options: {
  kind: "business" | "affiliate";
  search: string;
  document: Document;
  authClient: DashboardAuthClient;
  serverDecision?: boolean;
  authorizeDestination?: (input: unknown) => Promise<boolean>;
}): boolean;
