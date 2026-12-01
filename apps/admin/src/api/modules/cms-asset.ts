import { z } from "zod";
import { msg } from "@admin/common/i18n";
import { HttpError } from "../http/error";
import { requestService } from "../http/function";

const storageRegistration = z.looseObject({
  assetId: z.uuid(),
  created: z.boolean(),
  asset: z.looseObject({
    assetId: z.uuid(),
    extensionId: z.uuid(),
    sourceId: z.uuid(),
    resourceId: z.uuid(),
    extensionStatus: z.enum(["active", "inactive"]),
    assetType: z.string().min(1),
    resolution: z.enum(["resolved", "missing", "unverified"]),
    delivery: z.looseObject({ url: z.string().min(1) }).optional(),
  }),
});

export const cmsAssetApi = {
  provider: {
    list: () => requestService<any>("GET", "admin/cms-asset/provider-list"),
  },
  source: {
    list: (input: Readonly<{ siteId: string; status?: string }>) =>
      requestService<any>("GET", "admin/cms-asset/source-list", input),
    count: (input: Readonly<{ siteId: string }>) =>
      requestService<{ total: number }>("GET", "admin/cms-asset/source-count", input),
    browse: (input: Readonly<Record<string, unknown> & { sourceId: string }>) =>
      requestService<any>("GET", "admin/cms-asset/source-browse", input),
  },
  "upload-ticket": {
    issue: (input: Readonly<Record<string, unknown> & { sourceId: string }>) =>
      requestService<{ token: string; expiresAt: string }>("POST", "admin/cms-asset/upload-ticket-issue", input),
  },
  storage: {
    ensure: async (input: Readonly<Record<string, unknown>>) => {
      const parsed = storageRegistration.safeParse(await requestService<unknown>("POST", "admin/cms-asset/storage-ensure", input));
      if (!parsed.success || parsed.data.assetId !== parsed.data.asset.assetId ||
          parsed.data.assetId !== parsed.data.asset.extensionId || parsed.data.asset.sourceId !== input.sourceId ||
          parsed.data.asset.resourceId !== input.storageEntryId) {
        throw new HttpError(msg("The service did not confirm the storage asset registration."), {
          code: "cms_asset_registration_invalid_response",
        });
      }
      return parsed.data;
    },
    update: (input: Readonly<Record<string, unknown>>) =>
      requestService<any>("PATCH", "admin/cms-asset/storage-update", input),
    delete: (input: Readonly<Record<string, unknown>>) =>
      requestService<any>("DELETE", "admin/cms-asset/storage-delete", input),
  },
  directory: {
    create: (input: Readonly<Record<string, unknown>>) =>
      requestService<any>("POST", "admin/cms-asset/directory-create", input),
    update: (input: Readonly<Record<string, unknown>>) =>
      requestService<any>("PATCH", "admin/cms-asset/directory-update", input),
    delete: (input: Readonly<Record<string, unknown>>) =>
      requestService<any>("DELETE", "admin/cms-asset/directory-delete", input),
  },
  extension: {
    create: (input: Readonly<Record<string, unknown>>) =>
      requestService<any>("POST", "admin/cms-asset/extension-create", input),
    read: (input: Readonly<{ extensionId: string }>) =>
      requestService<any>("GET", "admin/cms-asset/extension-read", input),
    update: (input: Readonly<Record<string, unknown>>) =>
      requestService<any>("PATCH", "admin/cms-asset/extension-update", input),
    delete: (input: Readonly<Record<string, unknown>>) =>
      requestService<any>("DELETE", "admin/cms-asset/extension-delete", input),
  },
  resolve: (input: Readonly<Record<string, unknown> & { siteId: string }>) =>
    requestService<any>("POST", "admin/cms-asset/resolve", input),
};
