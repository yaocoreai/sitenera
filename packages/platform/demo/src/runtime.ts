import { setThemeRequestRuntime } from "@platform/theme/call.ts";
import { demoSite } from "./catalog.ts";
import type { MockEntryQuery } from "./mock/index.ts";

export function useMockRuntime(locals: object, page: string, queryEntries?: typeof demoSite.queryEntries) {
  setThemeRequestRuntime(locals, {
    async handle(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/public/cms-entry/query" && request.method === "POST") {
        const query = await request.json() as MockEntryQuery;
        const data = await queryEntries?.(query) ?? await demoSite.queryEntries?.(query);
        if (data) return { status: 200, result: { type: "json", data } };
        throw new Error(`${page}: No mock entry query for ${JSON.stringify(query)}.`);
      }
      throw new Error(`${page}: No mock for ${request.method} ${pathname}.`);
    },
  });
}
