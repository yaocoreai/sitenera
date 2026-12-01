import { HttpError } from "../http/error";
import { notifyUnauthorized } from "../http/lifecycle";
import { SERVICE_ORIGIN } from "../http/origin";
import { requestService } from "../http/function";
import { msg } from "@admin/common/i18n";

export type CmsMerchantTemplate = Readonly<{
  moduleId: string;
  moduleKey: string;
  moduleName: string;
  path: string;
}>;

export type CmsMerchantTemplateDetail = CmsMerchantTemplate & Readonly<{
  content: Readonly<Record<string, string>>;
}>;

export const cmsMerchantApi = {
  list: () => requestService<readonly CmsMerchantTemplate[]>("GET", "admin/cms-merchant/list"),
  read: (input: Readonly<{ moduleId: string }>) =>
    requestService<CmsMerchantTemplateDetail>("GET", "admin/cms-merchant/read", input),
  save: (input: Readonly<{ moduleId: string; content: Readonly<Record<string, string>> }>) =>
    requestService<CmsMerchantTemplateDetail>("PATCH", "admin/cms-merchant/save", input),
  delete: (input: Readonly<{ moduleId: string }>) =>
    requestService<{ moduleId: string; deleted: true }>("DELETE", "admin/cms-merchant/delete", input),
  export: async (input: Readonly<{ moduleId: string; domainId: string; locale: string }>) => {
    const params = new URLSearchParams({
      moduleId: input.moduleId,
      domainId: input.domainId,
      locale: input.locale,
    });
    const headers = new Headers({ accept: "application/xml, application/json", "x-request-id": crypto.randomUUID() });
    let response: Response;
    try {
      response = await fetch(new URL(`/_/admin/cms-merchant/export?${params}`, SERVICE_ORIGIN), {
        method: "GET",
        credentials: "include",
        headers,
      });
    } catch {
      throw new HttpError(msg("The service could not be reached."), { kind: "network" });
    }
    if (!response.ok) {
      const failure = await readExportFailure(response);
      if (response.status === 401) notifyUnauthorized(failure);
      throw failure;
    }
    const body = await response.text();
    return { filename: filenameFrom(response.headers.get("content-disposition")), body };
  },
};

async function readExportFailure(response: Response) {
  const text = await response.text();
  let message = msg("Request failed.");
  let code: string | number | undefined;
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown; code?: unknown } };
    if (typeof parsed.error?.message === "string" && parsed.error.message) message = parsed.error.message;
    if (typeof parsed.error?.code === "string" || typeof parsed.error?.code === "number") code = parsed.error.code;
  } catch {
    if (text.trim()) message = text.trim().slice(0, 200);
  }
  return new HttpError(message, { status: response.status, code });
}

function filenameFrom(disposition: string | null) {
  const matched = disposition?.match(/filename="([^"]+)"/);
  return matched?.[1] || "merchant.xml";
}
