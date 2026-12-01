import { closeSync, existsSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const demoAlias = /^@(?:sitenera\/demo|platform\/demo|theme\/mocks|demo-mocks)(?:[/?#]|$)/;
const demoPath = /(?:^|\/)(?:packages\/(?:platform\/demo|[^/]+\/mocks)|node_modules\/@sitenera\/demo)(?:[/?#]|$)/;
const legacyDemoModule = /(?:^@platform\/theme\/|(?:^|\/)packages\/platform\/theme\/)(?:catalog-dev|template-loader-dev|mock|mock-data)(?:\.ts)?(?:[?#]|$)/;
const demoOutput = /(?:^|\/)deploy\/(?:demo|theme-mocks|\.demo-publish|\.demo-build-[^/]+)(?:[/?#]|$)/;
export const demoArtifactMarker = '<!-- sitenera:theme-demo -->';
const marker = Buffer.from(demoArtifactMarker);

/** @param {string} id */
export function isDemoModule(id) {
  const normalized = id.replaceAll('\\', '/');
  return demoAlias.test(normalized) || demoPath.test(normalized) || legacyDemoModule.test(normalized) || demoOutput.test(normalized);
}

/** @param {string} directory */
export function assertNoDemoArtifacts(directory) {
  if (!existsSync(directory)) return;

  const buffer = Buffer.allocUnsafe(64 * 1024);
  /** @type {Set<string>} */
  const visited = new Set();
  /** @param {string} path @param {string} resolved */
  function visit(path, resolved) {
    if (isDemoModule(resolved)) throw new Error(`Demo artifact cannot enter the production build: ${path}`);
    if (visited.has(resolved)) return;
    visited.add(resolved);
    const entry = statSync(resolved);
    if (entry.isFile() && entry.size >= marker.length && hasDemoMarker(resolved, buffer)) {
      throw new Error(`Demo artifact cannot enter the production build: ${path}`);
    }
    if (!entry.isDirectory()) return;
    for (const entry of readdirSync(resolved, { withFileTypes: true })) {
      const file = join(resolved, entry.name);
      const display = join(path, entry.name);
      if (entry.isSymbolicLink()) {
        const link = resolve(dirname(file), readlinkSync(file));
        if (isDemoModule(link)) throw new Error(`Demo artifact cannot enter the production build: ${display}`);
        visit(display, realpathSync(file));
      } else if (entry.isDirectory() || entry.isFile()) {
        visit(display, file);
      }
    }
  }
  visit(directory, realpathSync(directory));
}

/** @param {string} file @param {Buffer} buffer */
function hasDemoMarker(file, buffer) {
  const descriptor = openSync(file, 'r');
  let overlap = 0;
  try {
    let bytesRead;
    while ((bytesRead = readSync(descriptor, buffer, overlap, buffer.length - overlap, null)) > 0) {
      const end = overlap + bytesRead;
      if (buffer.subarray(0, end).includes(marker)) return true;
      overlap = Math.min(end, marker.length - 1);
      buffer.copy(buffer, 0, end - overlap, end);
    }
    return false;
  } finally {
    closeSync(descriptor);
  }
}

/** @returns {import('vite').Plugin} */
export function blockDemoArtifacts() {
  let publicDir = '';
  let outDir = '';
  return {
    name: 'block-demo-artifacts',
    apply: 'build',
    configResolved(config) {
      publicDir = config.publicDir;
      outDir = resolve(config.root, config.build.outDir);
    },
    buildStart() {
      if (publicDir) assertNoDemoArtifacts(publicDir);
    },
    writeBundle() {
      assertNoDemoArtifacts(outDir);
    },
  };
}

/** @param {string[]} args */
export function checkCloudflareDeployArgs(args) {
  parseArgs({
    args,
    options: {
      'dry-run': { type: 'boolean' }, 'outdir': { type: 'string' }, 'outfile': { type: 'string' },
      'message': { type: 'string' }, 'tag': { type: 'string' },
      'keep-vars': { type: 'boolean' }, 'strict': { type: 'boolean' }, 'minify': { type: 'boolean' },
      'upload-source-maps': { type: 'boolean' }, 'no-bundle': { type: 'boolean' },
      'secrets-file': { type: 'string' },
    },
    allowPositionals: false,
  });
}

/** @returns {import('vite').Plugin} */
export function blockDemoModules() {
  return {
    name: 'block-demo-modules',
    enforce: 'pre',
    resolveId(source) {
      if (isDemoModule(source)) this.error(`Demo code cannot enter the production build: ${source}`);
      return null;
    },
    load(id) {
      if (isDemoModule(id)) this.error(`Demo code cannot enter the production build: ${id}`);
      return null;
    },
  };
}

/** @returns {import('esbuild').Plugin} */
export function blockEsbuildDemoModules() {
  return {
    name: 'block-demo-modules',
    setup(build) {
      build.onResolve({ filter: /.*/ }, ({ path, resolveDir }) => {
        const source = path.startsWith('.') ? resolve(resolveDir, path) : path;
        if (isDemoModule(source)) return { errors: [{ text: `Demo code cannot enter the production build: ${source}` }] };
      });
      build.onLoad({ filter: /.*/, namespace: 'file' }, ({ path }) => {
        if (isDemoModule(path)) return { errors: [{ text: `Demo code cannot enter the production build: ${path}` }] };
      });
    },
  };
}
