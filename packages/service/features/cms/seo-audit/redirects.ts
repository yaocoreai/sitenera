import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";

export async function checkRedirects(db: Database, hosts: string[]) {
  const queries = orm(db);
  const rows = await queries
    .table("cms_route_redirects")
    .select("host", "from_path", "to_path")
    .where("status", "active")
    .getResult<{ host: string | null; from_path: string; to_path: string }>();
  const issues: string[] = [];
  let enabled = false;
  for (const host of hosts) {
    const paths = new Map<string, string>();
    for (const row of rows.results) {
      if (row.host === host || (row.host === null && !paths.has(row.from_path))) {
        paths.set(row.from_path, row.to_path.split("#")[0]!);
      }
    }
    if (paths.size) enabled = true;
    for (const start of paths.keys()) {
      const chain = new Set<string>();
      let path: string | undefined = start;
      while (path && paths.has(path)) {
        if (chain.has(path) || chain.size >= 5) {
          issues.push(host + start);
          break;
        }
        chain.add(path);
        path = paths.get(path);
      }
    }
  }
  return { enabled, issues };
}
