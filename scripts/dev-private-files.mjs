import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { normalizePath } from "vite";

export const devPrivateFiles = [
  ".env",
  ".env.*",
  "*.local.env",
  "**/.git/**",
  ".dev.vars",
  ".dev.vars.*",
  "wrangler.local.jsonc",
  "**/.wrangler/**",
  "**/.aws/**",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  "*.{crt,pem,key,p8,p12,pfx,jks,cer,der}",
  "**/packages/platform/runtime/**",
  "**/deploy/cloudflare/**/server/**",
];

/** @param {string} directory */
export function denyDevDirectory(directory) {
  return [...new Set([directory, canonicalDirectory(directory)])].map(path => {
    const escaped = normalizePath(path).replace(/[\\*?()[\]{}!+@]/g, "\\$&");
    return `${escaped.replace(/\/$/, "")}/**`;
  });
}


/** @param {string} directory @param {string} publicDirectory */
export function assertPrivateStorageDirectory(directory, publicDirectory) {
  const within = relative(canonicalDirectory(publicDirectory), canonicalDirectory(directory));
  if (!isAbsolute(within) && within !== ".." && !within.startsWith(`..${sep}`)) {
    throw new Error("STORAGE_DIR must be outside the public assets directory");
  }
}

/** @param {string} directory @returns {string} */
function canonicalDirectory(directory) {
  try {
    return realpathSync(directory);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
    const parent = dirname(directory);
    return parent === directory ? directory : join(canonicalDirectory(parent), basename(directory));
  }
}
