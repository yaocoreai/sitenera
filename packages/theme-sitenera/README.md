# Sitenera product website

The Sitenera product website uses the platform theme contract and Theme Demo to generate its homepage, about page, and bilingual guides. Run these commands from the repository root after installing dependencies.

```sh
THEME_DIR=theme-sitenera npm run dev:demo
npm run build:pages -- theme-sitenera
npm run preview:pages
```

Development runs on port 4321, with the theme workbench at `/_demo`. The build writes deployable static HTML and assets to `deploy/theme-mocks/theme-sitenera/`. Preview serves that existing output on port 4388. Pass `--port <port>` after the theme name to choose a different port. The build uses mock data and runs without a CMS database or Service runtime.

Chinese routes start at `/`. English routes start at `/en/`. Shared product copy lives in `snippets/content.ts` and guides in `docs/{zh,en}/`. The mock pages in `mocks/pages/website.ts` assemble the localized entries and sections for rendering. Keep website guides self-contained and use repository material to verify behavior. See the [positioning research](docs/zh/research.md) for sources and editorial decisions.

For a public copy, set the website origin when building. For example:

```sh
DEMO_SITE=https://sitenera.example npm run build:pages -- theme-sitenera
```

The build uses that origin for canonical URLs, sharing URLs, language alternates, and `/sitemap.xml`. In a public build, `/robots.txt` advertises the sitemap. Builds without an origin tell crawlers to skip the site and add `noindex` to pages. The mock routes also produce the guide search index for each language.

For Direct Upload to an existing Cloudflare Pages project, run `npm run deploy:pages -- theme-sitenera <pages-project> <branch>`. See [Cloudflare Pages](../../docs/deployment.md#cloudflare-pages).

## Verify the generated website

The build command runs this check automatically. To check existing output from the repository root, run:

```sh
node packages/theme-sitenera/verify.mjs
```

The verifier checks the expected pages in both languages, internal links and section anchors, local assets, and reciprocal language metadata in a public build. It also checks that Mermaid diagrams retain their source in the generated HTML and that the renderer is included only on pages with diagrams. Pass the build output directory as an argument when using a custom `--outDir`.

Use a fenced `mermaid` block for diagrams in guides. Include an `accTitle` and
describe the important steps in the surrounding prose, which is available
before any client script runs. The built HTML also keeps the Mermaid source
as a readable fallback.

```mermaid
flowchart LR
  accTitle: Editorial publishing flow
  Draft --> Preview --> Published
```

## Reproduce the local HTTP delivery experiment

The report holds the HTML constant and compares a WordPress Nginx full-page cache hit with Sitenera's static HTML memory path in Miniflare. Run both targets on the same isolated test network. Warm the WordPress route and save its uncompressed HTML as the fixture. The sampler checks the response hash on every timed request and rejects samples outside the intended cache paths.

From the repository root, bundle the worker into a temporary output directory.

```sh
bench_out=$(mktemp -d)
node_modules/.bin/esbuild packages/theme-sitenera/benchmarks/http/worker.mjs \
  --bundle --format=esm --platform=node --tsconfig=tsconfig.json \
  --external:better-sqlite3 --outfile="$bench_out/worker.bundle.mjs"
SITENERA_AUDIT_FIXTURE=/path/to/identity.html \
  SITENERA_AUDIT_BUNDLE="$bench_out/worker.bundle.mjs" \
  SITENERA_AUDIT_SERVE=1 node packages/theme-sitenera/benchmarks/http/miniflare.mjs
```

The local server defaults to port 4396 and loopback. For a peer client on the same isolated Docker bridge, set `SITENERA_AUDIT_HOST=0.0.0.0` inside the container. Linux workerd requires a glibc-compatible runtime. Run the sampler three times with the two reachable URLs and the same fixture file.

```sh
node packages/theme-sitenera/benchmarks/http/probe.mjs \
  http://wordpress-proxy/elementor/ http://sitenera-worker:4396/elementor \
  /path/to/identity.html
```

The sampler expects `X-Page-Cache: HIT` and `X-Sitenera-Static-Document: MEMORY`. Use the separate storage-operation script, `benchmarks/compare-html.mjs`, to reproduce body sizes and R2 operation counts without an HTTP timing run.
