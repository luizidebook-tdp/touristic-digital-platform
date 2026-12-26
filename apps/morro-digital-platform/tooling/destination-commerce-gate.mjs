import { projectPublicDestination } from "./destination-public-projection.mjs";

// Read the owner on each operation, including retries with an existing capability.
export function createDestinationCommerceGate(
  runtime,
  templates,
  configuredId,
) {
  return async (id, action) => {
    try {
      if (
        !id ||
        id !== configuredId ||
        runtime.state !== "configured" ||
        !Object.hasOwn(templates, id) ||
        templates[id]?.id !== id
      )
        return false;
      const result = await runtime.service.read(id);
      const owner = result?.status === "found" ? result.data : null;
      if (
        !Number.isSafeInteger(owner?.version) ||
        owner.version < 1 ||
        !Array.isArray(owner.modules) ||
        !owner.featureFlags ||
        typeof owner.featureFlags !== "object" ||
        Array.isArray(owner.featureFlags) ||
        Object.values(owner.featureFlags).some(
          (value) => typeof value !== "boolean",
        )
      )
        return false;
      const modules = projectPublicDestination(owner, templates[id])?.modules;
      if (action === "business") return modules?.payments === true;
      if (modules?.marketplace !== true || modules.booking !== true)
        return false;
      return (
        action === "noDeposit" ||
        (["ticketing", "restaurant"].includes(action) &&
          modules.payments === true)
      );
    } catch {
      return false;
    }
  };
}
