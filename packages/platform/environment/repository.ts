import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function repositoryRootFrom(start: string): string | undefined {
  let current = resolve(start);
  while (true) {
    if (existsSync(join(current, "packages/platform")) && existsSync(join(current, "apps/sitenera"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function moduleDirectory(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function workingDirectory(): string | undefined {
  const cwd = (globalThis as { process?: { cwd?: () => string } }).process?.cwd;
  return typeof cwd === "function" ? resolve(cwd()) : undefined;
}

let cachedRoot: string | undefined;

export function readRepositoryRoot(): string {
  if (cachedRoot) return cachedRoot;
  const found = repositoryRootFrom(moduleDirectory()) ?? workingDirectory();
  if (!found) throw new Error("Repository root was not found");
  cachedRoot = found;
  return found;
}

export function resolveRepositoryPath(path: string): string {
  return isAbsolute(path) ? resolve(path) : resolve(readRepositoryRoot(), path);
}
