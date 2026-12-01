// @ts-check
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import node from '@astrojs/node';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import { assertNoDemoArtifacts, blockDemoModules } from '../../scripts/production-demo-boundary.mjs';
import { sliderCaptchaEnglish } from '../../scripts/slider-captcha-english.mjs';
import { assertPrivateStorageDirectory, denyDevDirectory, devPrivateFiles } from '../../scripts/dev-private-files.mjs';
import { inactiveThemeScanGlobs, readBoundedInt, readFlag, readHttpOrigin, readOptionalString, readServiceOrigins, resolveThemeDirectory } from '../../packages/platform/environment/read.ts';

import { resolveRepositoryPath } from '../../packages/platform/environment/repository.ts';
import { cloudflareConfigPath, cloudflareLocalStatePath, cloudflareProfileDigest, cloudflareProfileDigestFile, configureLocalCloudflareRuntime } from './scripts/maintenance/cloudflare-config.ts';
import { devSectionLoader, minifySectionStyles } from "../../packages/platform/theme/section-loader-vite.mjs";
import { preserveCloudflareSameOriginThemeAssets, stageCloudflareThemeAssets } from "./scripts/worker/theme-assets.mjs";

const modeIndex = process.argv.indexOf('--mode');
const target = modeIndex >= 0 ? process.argv[modeIndex + 1] : 'standalone';
const shellServiceOrigins = process.env.SERVICE_ORIGINS;
const nodeAdapter = node({ mode: 'standalone' });
const originalNodeSetup = nodeAdapter.hooks['astro:config:done'];
/** @type {NonNullable<import('astro').AstroIntegration['hooks']['astro:config:done']>} */
const configureNodeAdapter = (context) => originalNodeSetup?.({
  ...context,
  setAdapter(adapter) {
    context.setAdapter({ ...adapter, serverEntrypoint: fileURLToPath(new URL('./src/service/node-adapter-entry.ts', import.meta.url)) });
  },
});
nodeAdapter.hooks['astro:config:done'] = configureNodeAdapter;
if (!['standalone', 'container', 'cloudflare'].includes(target)) {
  throw new Error('Astro mode must be standalone, container, or cloudflare');
}

const envPath = fileURLToPath(new URL(`../../.env.${target}`, import.meta.url));
if (!existsSync(envPath)) {
  throw new Error(`Missing environment file: .env.${target}`);
}
const localEnvPath = fileURLToPath(new URL(`../../.env.${target}.local`, import.meta.url));
if (existsSync(localEnvPath)) process.loadEnvFile(localEnvPath);
process.loadEnvFile(envPath);

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const themeRoot = resolveThemeDirectory(fileURLToPath(new URL('../../packages', import.meta.url)), process.env.THEME_DIR);

const isDevCommand = process.argv.includes('dev');
const configuredStorageDir = readOptionalString(process.env.STORAGE_DIR, 'STORAGE_DIR');
const filesystemStorageDir = configuredStorageDir && resolveRepositoryPath(configuredStorageDir);
const remoteProxy = isDevCommand && readFlag(process.env.SERVICE_REMOTE_PROXY, 'SERVICE_REMOTE_PROXY');
const workers = target === 'cloudflare' && !remoteProxy;
const workerConfigPath = workers ? cloudflareConfigPath(repoRoot) : undefined;
if (workers && (isDevCommand || process.argv.includes('preview'))) configureLocalCloudflareRuntime(repoRoot);
const outDir =
  target === 'cloudflare'
    ? '../../deploy/cloudflare/sitenera'
    : target === 'container'
      ? '../../deploy/container/sitenera/dist'
      : '../../deploy/standalone/sitenera';
const outDirPath = fileURLToPath(new URL(outDir, import.meta.url));
const packageThemeAssets = workers && process.argv.includes('build');
const configuredAssetOrigin = packageThemeAssets
  ? readOptionalString(process.env.CLOUDFLARE_THEME_ASSET_ORIGIN, 'CLOUDFLARE_THEME_ASSET_ORIGIN') : undefined;
const configuredAssetRouteOrigin = packageThemeAssets
  ? readOptionalString(process.env.CLOUDFLARE_THEME_ASSET_ROUTE_ORIGIN, 'CLOUDFLARE_THEME_ASSET_ROUTE_ORIGIN') : undefined;
if (configuredAssetOrigin && configuredAssetRouteOrigin) {
  throw new Error('Set only one Cloudflare theme asset origin');
}
const themeAssetOrigin = configuredAssetOrigin
  ? readHttpOrigin(configuredAssetOrigin, undefined, 'CLOUDFLARE_THEME_ASSET_ORIGIN') : undefined;
const themeAssetRouteOrigin = configuredAssetRouteOrigin
  ? readHttpOrigin(configuredAssetRouteOrigin, undefined, 'CLOUDFLARE_THEME_ASSET_ROUTE_ORIGIN') : undefined;
const themeAssetPublishingOrigin = themeAssetRouteOrigin ?? themeAssetOrigin;
const themeAssetPackageDirectory = join(repoRoot, 'deploy/cloudflare/sitenera-assets');
const previousThemeAssets = themeAssetPublishingOrigin
  ? readOptionalString(process.env.CLOUDFLARE_THEME_ASSET_PREVIOUS_DIR, 'CLOUDFLARE_THEME_ASSET_PREVIOUS_DIR') : undefined;
if (themeAssetPublishingOrigin) {
  const asset = new URL(themeAssetPublishingOrigin);
  const publicHosts = readServiceOrigins(process.env).map(origin => new URL(origin).hostname);
  if (asset.protocol !== 'https:' || asset.port || !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(asset.hostname) ||
      publicHosts.includes(asset.hostname) !== !!themeAssetRouteOrigin) {
    throw new Error(themeAssetRouteOrigin
      ? 'CLOUDFLARE_THEME_ASSET_ROUTE_ORIGIN must be an HTTPS site hostname in SERVICE_ORIGINS'
      : 'CLOUDFLARE_THEME_ASSET_ORIGIN must be a separate HTTPS asset hostname');
  }
}
const geoDataDir = fileURLToPath(new URL('../../packages/platform/geo/data', import.meta.url));
/** @returns {import('vite').Plugin} */
function omitWorkersGeoLibrary() {
  const stub = '\0workers-geo-library';
  return {
    name: 'omit-workers-geo-library',
    enforce: 'pre',
    resolveId(source, importer) {
      const id = source.replaceAll('\\', '/');
      const from = (importer ?? '').replaceAll('\\', '/');
      const localGeo = from.endsWith('/platform/geo/index.ts') && (id === './standalone.ts' || id === './container.ts');
      if (localGeo || id === '@maxmind/geoip2-node') return stub;
      return null;
    },
    load(id) {
      if (id !== stub) return null;
      return [
        'export async function openGeo() {',
        '  return {',
        '    describe() { return { provider: "none", availability: { country: false, city: false, asn: false } }; },',
        '    async lookupIp() { return undefined; },',
        '  };',
        '}',
        '',
      ].join('\n');
    },
  };
}

/** @returns {import('vite').Plugin} */
function omitWorkersS3() {
  const stub = '\0workers-s3';
  return {
    name: 'omit-workers-s3',
    enforce: 'pre',
    resolveId(source, importer) {
      const id = source.replaceAll('\\', '/');
      const from = (importer ?? '').replaceAll('\\', '/');
      if (from.endsWith('/platform/storage/index.ts') && id === './s3.ts') return stub;
      return null;
    },
    load(id) {
      if (id !== stub) return null;
      return [
        'export async function openS3Storage() {',
        '  throw new Error("S3 storage is not included in the Cloudflare build");',
        '}',
        '',
      ].join('\n');
    },
  };
}

/** @returns {import('vite').Plugin} */
function omitWorkersAIGateway() {
  const stub = '\0workers-ai-gateway';
  return {
    name: 'omit-workers-ai-gateway',
    enforce: 'pre',
    resolveId(source) {
      if (source === '@ai-sdk/gateway') return stub;
      return null;
    },
    load(id) {
      if (id !== stub) return null;
      return [
        'function unavailable() {',
        '  throw new Error("AI Gateway is not included in the Cloudflare build");',
        '}',
        'export function createGateway() { unavailable(); }',
        'export const gateway = new Proxy({}, { get: () => unavailable });',
        'export class GatewayError extends Error {',
        '  static isInstance() { return false; }',
        '}',
        'export class GatewayAuthenticationError extends Error {',
        '  static isInstance() { return false; }',
        '}',
        '',
      ].join('\n');
    },
  };
}

function omitWorkersPicomatch() {
  const stub = '\0workers-picomatch';
  return {
    name: 'omit-workers-picomatch',
    enforce: 'pre',
    resolveId(source) {
      if (source === 'picomatch') return stub;
      return null;
    },
    load(id) {
      if (id !== stub) return null;
      return [
        'export default function picomatch() {',
        '  throw new Error("picomatch is not included in the Cloudflare build");',
        '}',
        '',
      ].join('\n');
    },
  };
}

function omitWorkersReactLegacyServer() {
  const stub = '\0workers-react-legacy-server';
  const edgeServer = JSON.stringify(fileURLToPath(new URL('../../node_modules/react-dom/cjs/react-dom-server.edge.production.js', import.meta.url)));
  return {
    name: 'omit-workers-react-legacy-server',
    enforce: 'pre',
    resolveId(source) {
      if (source === 'react-dom/server' || source === 'react-dom/server.edge') return stub;
      return null;
    },
    load(id) {
      if (id !== stub) return null;
      return [
        `import { renderToReadableStream, resume, version } from ${edgeServer};`,
        'function renderToString() {',
        '  throw new Error("React renderToString is not included in the Cloudflare build");',
        '}',
        'function renderToStaticMarkup() {',
        '  throw new Error("React renderToStaticMarkup is not included in the Cloudflare build");',
        '}',
        'const server = { renderToReadableStream, resume, version, renderToString, renderToStaticMarkup };',
        'export { renderToReadableStream, resume, version, renderToString, renderToStaticMarkup };',
        'export default server;',
        '',
      ].join('\n');
    },
  };
}

/** @returns {import('vite').Plugin} */
function externalizeNativeModules() {
  return {
    name: 'externalize-native-modules',
    enforce: 'pre',
    resolveId(id) {
      if (id.includes('@duckdb/') || id.endsWith('.node')) return { id, external: true };
    },
  };
}

/** @returns {import('astro').AstroIntegration} */
function bootBackgroundOnServerStart() {
  return {
    name: 'boot-background-process',
    hooks: {
      'astro:server:start': async () => {
        if (workers) return;
        const { register } = await import('node:module');
        register(new URL('./tests/alias-hooks.mjs', import.meta.url), import.meta.url);
        await import('./src/boot.ts');
        const { bootBackgroundProcess } = await import('./src/service/application.ts');
        const { readServiceHost } = await import('../../packages/platform/service/host.ts');
        bootBackgroundProcess(readServiceHost(undefined));
      },
    },
  };
}

/** @returns {import('astro').AstroIntegration} */
function injectServiceRoutes() {
  return {
    name: 'inject-service-routes',
    hooks: {
      'astro:config:setup': ({ injectRoute }) => {
        injectRoute({
          pattern: '/_',
          entrypoint: './src/service/pages/_/[...path].ts',
        });
        injectRoute({
          pattern: '/_/[...path]',
          entrypoint: './src/service/pages/_/[...path].ts',
        });
        injectRoute({
          pattern: '/storage/[...path]',
          entrypoint: './src/service/pages/storage/[...path].ts',
        });
        injectRoute({
          pattern: '/_setting_',
          entrypoint: fileURLToPath(new URL('../../packages/platform/theme/pages/_setting_.astro', import.meta.url)),
        });
        injectRoute({
          pattern: '/_preview_',
          entrypoint: fileURLToPath(new URL('../../packages/platform/theme/pages/_preview_.astro', import.meta.url)),
        });
        injectRoute({
          pattern: '/',
          entrypoint: fileURLToPath(new URL('../../packages/platform/theme/pages/visitor.astro', import.meta.url)),
        });
        injectRoute({
          pattern: '/[...slug]',
          entrypoint: fileURLToPath(new URL('../../packages/platform/theme/pages/visitor.astro', import.meta.url)),
        });
      },
    },
  };
}

/** @returns {import('astro').AstroIntegration} */
function copyGeoDatabases() {
  return {
    name: 'copy-geo-databases',
    hooks: {
      'astro:build:done': () => {
        if (!existsSync(geoDataDir)) return;
        const destination = join(outDirPath, 'server', 'geo');
        mkdirSync(destination, { recursive: true });
        for (const name of readdirSync(geoDataDir)) {
          if (!name.endsWith('.mmdb')) continue;
          cpSync(join(geoDataDir, name), join(destination, name));
        }
      },
    },
  };
}

/** @returns {import('astro').AstroIntegration} */
function rejectGeoDatabases() {
  return {
    name: 'reject-geo-databases',
    hooks: {
      'astro:build:done': () => {
        const found = findMmdb(outDirPath);
        if (found.length > 0) {
          throw new Error(`Geo database must not enter the workers build: ${found.join(', ')}`);
        }
        const library = findBundledGeoLibrary(outDirPath);
        if (library.length > 0) {
          throw new Error(`GeoIP library must not enter the workers build: ${library.join(', ')}`);
        }
      },
    },
  };
}

/** @param {string} directory @returns {string[]} */
function findMmdb(directory) {
  if (!existsSync(directory)) return [];
  /** @type {string[]} */
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...findMmdb(fullPath));
    else if (entry.name.endsWith('.mmdb')) found.push(fullPath);
  }
  return found;
}

/** @param {string} directory @returns {string[]} */
function findBundledGeoLibrary(directory) {
  if (!existsSync(directory)) return [];
  const needles = ['@maxmind/geoip2-node', 'mmdb-lib', 'GeoLite2-'];
  /** @type {string[]} */
  const found = [];
  /** @param {string} dir */
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
        continue;
      }
      if (!/\.(?:mjs|js|cjs)$/.test(entry.name)) continue;
      const text = readFileSync(fullPath, 'utf8');
      if (needles.some((needle) => text.includes(needle))) found.push(fullPath);
    }
  };
  visit(directory);
  return found;
}

/** @param {string} themeRoot @param {string} activeName */
function skipInactiveThemeDepScan(themeRoot, activeName) {
  const globs = inactiveThemeScanGlobs(themeRoot, activeName);
  return {
    name: 'skip-inactive-theme-dep-scan',
    configEnvironment: {
      order: 'post',
      /** @param {string} _name @param {{ optimizeDeps?: { entries?: unknown } }} config */
      handler(_name, config) {
        const entries = config.optimizeDeps?.entries;
        if (globs.length === 0 || entries == null || (Array.isArray(entries) && entries.length === 0)) return;
        return { optimizeDeps: { entries: globs } };
      },
    },
  };
}

/** @param {string} themeDirectoryName @returns {import('astro').AstroIntegration} */
function rejectBundledThemeMocks(themeDirectoryName) {
  let publicDir = '';
  return {
    name: 'reject-bundled-theme-mocks',
    hooks: {
      'astro:config:done': ({ config }) => {
        publicDir = fileURLToPath(config.publicDir);
      },
      'astro:build:start': () => assertNoDemoArtifacts(publicDir),
      'astro:build:done': () => {
        assertNoDemoArtifacts(outDirPath);
        const needles = ['@sitenera/demo', '/platform/demo/', `${themeDirectoryName}/mocks`];
        if (themeDirectoryName !== 'theme') needles.push('theme/mocks');
        /** @type {string[]} */
        const hits = [];
        /** @param {string} dir */
        const visit = (dir) => {
          if (!existsSync(dir)) return;
          for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
              visit(full);
              continue;
            }
            if (!/\.(?:mjs|js|cjs|css|html|json)$/.test(entry.name)) continue;
            const text = readFileSync(full, 'utf8');
            if (needles.some((needle) => text.includes(needle))) hits.push(full);
          }
        };
        visit(outDirPath);
        if (hits.length > 0) throw new Error(`Theme mocks were bundled:\n${hits.join('\n')}`);
      },
    },
  };
}

/** @returns {import('astro').AstroIntegration} */
function protectWorkersPreviewSecrets() {
  return {
    name: 'protect-workers-preview-secrets',
    hooks: {
      'astro:build:done': () => {
        const variables = join(outDirPath, 'server', '.dev.vars');
        if (existsSync(variables)) chmodSync(variables, 0o600);
      },
    },
  };
}

/** @param {string} configPath @returns {import('astro').AstroIntegration} */
function recordWorkersProfileDigest(configPath) {
  const digest = cloudflareProfileDigest(configPath);
  return {
    name: 'record-workers-profile-digest',
    hooks: {
      'astro:build:done': () => {
        writeFileSync(join(outDirPath, 'server', cloudflareProfileDigestFile), digest);
      },
    },
  };
}

function keepOutputPlaceholder() {
  return {
    name: 'keep-output-placeholder',
    hooks: {
      'astro:build:done': () => {
        mkdirSync(outDirPath, { recursive: true });
        writeFileSync(join(outDirPath, '.gitkeep'), '');
      },
    },
  };
}

export default defineConfig({
  security: { checkOrigin: false, allowedDomains: (process.env.SITE_HOSTS || "").split(",").map(host => host.trim()).filter(Boolean).map(hostname => ({ hostname })) },
  integrations: [
    react(),
    {
      name: 'watch-workspace-sources',
      hooks: {
        'astro:server:setup': ({ server }) => {
          server.watcher.add(themeRoot.directory);
          if (workers) {
            server.watcher.add([join(repoRoot, 'packages/platform'), join(repoRoot, 'packages/service')]);
          }
        },
      },
    },
    ...(!workers && filesystemStorageDir ? [{
      name: 'protect-storage-directory',
      hooks: {
        /** @param {{ config: import('astro').AstroConfig }} context */
        'astro:config:done': ({ config }) => {
          assertPrivateStorageDirectory(filesystemStorageDir, fileURLToPath(config.publicDir));
        },
      },
    }] : []),
    bootBackgroundOnServerStart(),
    injectServiceRoutes(),
    workers ? rejectGeoDatabases() : copyGeoDatabases(),
    rejectBundledThemeMocks(themeRoot.name),
    keepOutputPlaceholder(),
    ...(workerConfigPath ? [protectWorkersPreviewSecrets(), recordWorkersProfileDigest(workerConfigPath)] : []),
    ...(themeAssetPublishingOrigin ? [{
      name: 'package-cloudflare-theme-assets',
      hooks: {
        'astro:build:start': () => {
          preserveCloudflareSameOriginThemeAssets(themeAssetPublishingOrigin, outDirPath, themeAssetPackageDirectory,
            previousThemeAssets ? resolve(repoRoot, previousThemeAssets) : undefined);
        },
        'astro:build:done': () => {
          stageCloudflareThemeAssets(themeAssetPublishingOrigin, outDirPath, themeAssetPackageDirectory, !!themeAssetRouteOrigin);
        },
      },
    }] : []),
  ],
  output: 'server',
  ...(themeAssetOrigin ? { build: { assetsPrefix: themeAssetOrigin } } : {}),
  session: false,
  outDir,
  server: {
    host: process.env.HOST || true,
    port: readBoundedInt(process.env.PORT, 'PORT', { min: 1, max: 65535, fallback: 3000 }),
  },
  vite: {
    define: {
      'import.meta.env.SITENERA_DEV_SERVICE_ORIGINS': JSON.stringify(workers && isDevCommand ? shellServiceOrigins ?? null : null),
    },
    environments: {
      client: {
        optimizeDeps: {
          include: ['rc-slider-captcha'],
        },
      },
      ...(!workers && !isDevCommand ? {
        ssr: {
          build: { rolldownOptions: { output: { minify: true, keepNames: true } } },
        },
      } : {}),
    },
    ssr: {
      noExternal: ['@astrojs/react', '@astrojs/cloudflare', ...(!workers && !isDevCommand ? ['lucide-react'] : [])],
    },
    plugins: [sliderCaptchaEnglish(), devSectionLoader(), minifySectionStyles(), blockDemoModules(), skipInactiveThemeDepScan(fileURLToPath(new URL('../../packages', import.meta.url)), themeRoot.name), tailwindcss(), ...(workers ? [omitWorkersGeoLibrary(), omitWorkersS3(), omitWorkersAIGateway(), omitWorkersPicomatch(), omitWorkersReactLegacyServer(), externalizeNativeModules()] : [])],
    build: {
      rolldownOptions: { output: { charset: 'ascii', comments: { jsdoc: false } } },
      assetsInlineLimit: (file, content) => file.endsWith('.css') ? content.length < 8 * 1024 : undefined,
      ...(workers ? { sourcemap: false } : {}),
    },
    resolve: {
      ...(workers ? { dedupe: ['@ai-sdk/provider-utils'] } : {}),
      alias: [
        // Use the Workers Node compatibility layer instead of the browser stream polyfill.
        ...(workers ? [{ find: /^readable-stream$/, replacement: fileURLToPath(new URL('./src/cloudflare/readable-stream.mjs', import.meta.url)) }] : []),
        { find: /^@theme(?=\/|$)(?!\/mocks(?:\/|$))/, replacement: themeRoot.directory },
        { find: /^@platform(?=\/|$)(?!\/demo(?:\/|$))/, replacement: fileURLToPath(new URL('../../packages/platform', import.meta.url)) },
        { find: '@service', replacement: fileURLToPath(new URL('../../packages/service', import.meta.url)) },
        { find: /^@sitenera(?=\/|$)(?!\/demo(?:\/|$))/, replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      ],
    },
    server: {
      ...(workers && {
        watch: { usePolling: /^(?:1|true)$/i.test(process.env.CHOKIDAR_USEPOLLING ?? '') },
      }),
      allowedHosts: true,
      cors: {
        origin: true,
        credentials: true,
      },
      fs: {
        allow: [repoRoot],
        deny: [
          ...devPrivateFiles,
          ...(isDevCommand && filesystemStorageDir ? denyDevDirectory(filesystemStorageDir) : []),
          "**/packages/platform/demo/**",
          "**/packages/*/mocks/**",
          "**/deploy/demo/**",
          "**/*.sqlite",
          "**/*.sqlite-wal",
          "**/*.sqlite-shm",
          "**/*.sqlite-journal",
        ],
      },
    },
  },
  adapter: workers
    ? cloudflare({
        imageService: 'passthrough',
        configPath: workerConfigPath,
        persistState: { path: cloudflareLocalStatePath(repoRoot) },
        remoteBindings: false,
      })
    : nodeAdapter,
});
