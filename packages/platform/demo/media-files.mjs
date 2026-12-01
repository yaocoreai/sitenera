import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** @param {string} mocksDirectory @param {string} path */
export function resolveMockMedia(mocksDirectory, path) {
  if (!path.startsWith("/assets/")) return undefined;
  try {
    const parts = path.slice("/assets/".length).split("/").map(decodeURIComponent);
    if (parts.some(part => !part || part.startsWith(".") || /[\\/:?#%\u0000-\u001f\u007f]/.test(part))) return undefined;
    const name = parts.join("/");
    if (!/\.[a-z0-9]+$/i.test(name)) return undefined;
    const root = realpathSync(resolve(mocksDirectory, "assets"));
    const file = realpathSync(resolve(root, name));
    const local = relative(root, file);
    if (isAbsolute(local) || local === ".." || local.startsWith(`..${sep}`) || !statSync(file).isFile()) return undefined;
    return { name, file };
  } catch {
    return undefined;
  }
}
