import { isR2Bucket } from "@platform/storage/r2-contracts.ts";
import type { RequestContext } from "../../common/route/controller.ts";

export async function readAnalyticsHistory(ctx: RequestContext) {
  ctx.header("Cache-Control", "private, no-store");
  const archive = ctx.app.platform.environment.TELEMETRY_HISTORY;
  if (!isR2Bucket(archive)) return ctx.json({ available: false });
  const [day, extraDay] = ctx.query.day ?? [];
  const [rawPage, extraPage] = ctx.query.page ?? [];
  const page = Number(rawPage ?? 1);
  if (extraDay !== undefined || extraPage !== undefined || typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isSafeInteger(page) || page < 1) {
    return ctx.fail(400, "analytics_invalid", "A UTC day and positive page number are required");
  }
  const read = async <T>(key: string): Promise<T | undefined> => {
    const object = await archive.get(key);
    return object?.body ? await new Response(object.body).json() as T : undefined;
  };
  const manifest = await read<{ revision: string; days: Record<string, number> }>("site-traffic/manifest.json");
  if (!manifest) return ctx.json({ available: false });
  if (!/^[a-f0-9]{64}$/.test(manifest.revision)) {
    return ctx.fail(503, "analytics_history_invalid", "Invalid analytics history manifest");
  }
  const pages = manifest.days[day] ?? 0;
  if (page > pages) return ctx.json({ available: true, pages, rows: [] });
  const rows = await read<unknown[]>(`site-traffic/${manifest.revision}/${day}/${page}.json`);
  if (!Array.isArray(rows)) return ctx.fail(503, "analytics_history_incomplete", "Analytics history page is missing");
  return ctx.json({ available: true, pages, rows });
}
