import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

export async function projectRootFrom(start: string): Promise<string> {
  let current = resolve(start);
  let nearest: string | undefined;
  for (;;) {
    const packageJson = resolve(current, "package.json");
    try {
      const info = await stat(packageJson);
      if (info.isFile()) {
        const source = await readFile(packageJson, "utf8");
        if (/"workspaces"\s*:/.test(source)) return current;
        nearest ??= current;
      }
    } catch {
    }
    const parent = resolve(current, "..");
    if (parent === current) return nearest ?? resolve(start);
    current = parent;
  }
}
