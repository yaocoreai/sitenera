import { cmsApi } from "@admin/api/modules/cms";
import type { CmsFieldDefinitionListQuery } from "@admin/api/modules/cms-field";

const pageSize = 100;


export async function listAllFieldDefinitions(params: Omit<CmsFieldDefinitionListQuery, "page" | "pageSize">) {
  const first = await cmsApi.field.list({ ...params, page: 1, pageSize });
  const totalPages = Math.ceil(first.total / pageSize);
  if (totalPages <= 1) return [...first.items];
  const remaining = await Promise.all(
    Array.from({ length: totalPages - 1 }, (_, index) =>
      cmsApi.field.list({ ...params, page: index + 2, pageSize }),
    ),
  );
  return [first.items, ...remaining.map((response) => response.items)].flat();
}
