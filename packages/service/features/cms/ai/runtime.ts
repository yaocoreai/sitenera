import { cmsRecordStatuses } from "@service/features/cms/contract/record-status.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { s } from "@platform/schema/index.ts";
import type { AIApp } from "../../../common/ai/contracts.ts";
import type { ServiceMode } from "../../../common/app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import type { Storage } from "../../../common/storage/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { CmsNotFoundError } from "../shared.ts";

export type CmsToolHost = Readonly<{
  database(): Promise<Database>;
  config(): Promise<Config>;
  configuration?: Readonly<{ publicStorageBase?: string }>;
  cache(): Promise<Cache>;
  storage(): Promise<Storage>;
  translation(): Promise<Translation>;
  platform: Readonly<{ mode: ServiceMode }>;
}>;

export function cmsToolHost(app: AIApp): CmsToolHost {
  return app as CmsToolHost;
}

export function cmsToolResult(value: unknown): JsonValue {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new TypeError("CMS tool returned a value that cannot be sent");
  return JSON.parse(encoded) as JsonValue;
}

export function cmsFound<T>(value: T | null | undefined, message: string): T {
  if (value == null) throw new CmsNotFoundError(message);
  return value;
}

export const cmsStatus = s.enum(cmsRecordStatuses);

export function cmsPublicModuleKeyInput() {
  return s.string().trim().min(1).max(128)
    .describe("Exact CMS module key for the requested resource type. Use product for product detail pages when it is in the site's public module list.");
}

export function cmsPageInput(pageSizeMax = 100, pageSizeDefault = 20) {
  return {
    page: s.integer().min(1).max(10_000).default(1),
    pageSize: s.integer().min(1).max(pageSizeMax).default(pageSizeDefault),
  };
}

export function cmsPageResult<T>(
  page: Readonly<{ items: readonly T[]; total: number }>,
  input: Readonly<{ page: number; pageSize: number }>,
) {
  return cmsToolResult({
    items: page.items,
    page: input.page,
    pageSize: input.pageSize,
    total: page.total,
  });
}
