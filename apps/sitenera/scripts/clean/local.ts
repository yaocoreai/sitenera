import { lstat, rm } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

export const localCleanTargets = [
  "packages/platform/runtime/sqlite",
  "packages/platform/runtime/cache",
  "packages/platform/runtime/duckdb",
  "packages/platform/runtime/s3",
] as const;

export async function cleanLocalRuntime(root: string) {
  const targets = localCleanTargets.map((path) => {
    const absolute = resolve(root, path);
    assertContained(root, absolute);
    return { path, absolute };
  });
  const states = await Promise.all(targets.map(async (target) => ({
    ...target,
    state: await inspect(target.absolute),
  })));
  const link = states.find((target) => target.state === "link");
  if (link) throw new Error(`Refusing to remove a link: ${link.path}`);
  const removed = [];
  for (const target of states) {
    if (target.state === "present") await rm(target.absolute, { recursive: true });
    removed.push({ path: target.path, removed: target.state === "present" });
  }
  return removed;
}

function assertContained(root: string, target: string) {
  const fromRoot = relative(resolve(root), target);
  if (fromRoot === "" || fromRoot.startsWith("..") || isAbsolute(fromRoot)) {
    throw new Error(`Refusing to remove a path outside the repository: ${target}`);
  }
}

async function inspect(path: string): Promise<"missing" | "link" | "present"> {
  try {
    const info = await lstat(path);
    return info.isSymbolicLink() ? "link" : "present";
  } catch (error) {
    if (isMissing(error)) return "missing";
    throw error;
  }
}

function isMissing(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
