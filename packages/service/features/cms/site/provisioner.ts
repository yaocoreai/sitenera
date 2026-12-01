import type { Database } from "@platform/capability/contracts.ts";
import { CmsSiteValidationError, prepareCmsSiteCreation, type SiteInput } from "./service.ts";

export class CmsSiteProvisioningValidationError extends Error {}

export function prepareCmsSiteProvisioning(
  database: Database,
  input: SiteInput,
  options: Readonly<{ id?: string; now?: string }> = {},
) {
  try {
    return prepareCmsSiteCreation(database, input, options);
  } catch (error) {
    if (error instanceof CmsSiteValidationError) throw new CmsSiteProvisioningValidationError(error.message);
    throw error;
  }
}
