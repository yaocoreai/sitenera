import { markPublicDocumentCapture } from "@platform/theme/document-capture.ts";
import { matchesStaticDocumentAddress } from "@platform/theme/static-document-address.ts";
import {
  publishStaticCollection, staticDocumentConfigured, staticDocumentModes,
  staticDocumentReleaseStatus, staticDocumentRequestAddress, staticDocumentTarget, type StaticDocumentStore,
} from "./static-document-release.ts";

const nodeReleaseKey = Symbol.for("sitenera.nodeStaticDocumentRelease");
const nodeStoreKey = Symbol.for("sitenera.nodeStaticDocumentStore");
type Render = (request: Request) => Promise<Response>;
type OpenStore = (directory: unknown) => StaticDocumentStore | undefined;
const state = globalThis as typeof globalThis & { [nodeReleaseKey]?: Render; [nodeStoreKey]?: OpenStore };

export function registerNodeStaticDocumentRenderer(render: Render) {
  state[nodeReleaseKey] = render;
}

export function registerNodeStaticDocumentStore(open: OpenStore) {
  state[nodeStoreKey] = open;
}

export function nodeStaticDocumentStore(directory: unknown) {
  return state[nodeStoreKey]?.(directory);
}

export function nodeStaticDocumentTarget(request: Request, environment: Readonly<Record<string, unknown>>) {
  const address = staticDocumentRequestAddress(request, environment.CMS_STATIC_DOCUMENT_CAMPAIGN_URLS === "true");
  const browserConsent = matchesStaticDocumentAddress(environment.CMS_STATIC_BROWSER_CONSENT_URLS, address);
  const url = staticDocumentTarget(request, environment.CMS_STATIC_DOCUMENT_URLS, browserConsent, address);
  if (url) return { url, browserConsent };
}

function nodeRender(country: string): typeof fetch {
  return async (input, init) => {
    const render = state[nodeReleaseKey];
    if (!render) throw new Error("Node static document rendering is unavailable in this process");
    const request = markPublicDocumentCapture(Object.assign(new Request(input, init), { cf: { country } }));
    return render(request);
  };
}

export async function nodeStaticDocumentWarmer(environment: Readonly<Record<string, unknown>>, url: URL) {
  if (!staticDocumentConfigured(environment.CMS_STATIC_DOCUMENT_URLS, url)) return;
  const store = nodeStaticDocumentStore(environment.CMS_STATIC_DOCUMENT_DIR);
  if (store && (await staticDocumentReleaseStatus(store, url))?.disabled) {
    return Object.keys(staticDocumentModes).map(nodeRender);
  }
  return [];
}

export async function publishNodeStaticDocument(environment: Readonly<Record<string, unknown>>, url: URL, version: string,
  current: () => Promise<boolean>, signal: AbortSignal, page?: number) {
  if (!staticDocumentConfigured(environment.CMS_STATIC_DOCUMENT_URLS, url)) return;
  const store = nodeStaticDocumentStore(environment.CMS_STATIC_DOCUMENT_DIR);
  if (!store) throw new Error("Node static document storage requires an absolute CMS_STATIC_DOCUMENT_DIR and the Node boot entry");
  return publishStaticCollection(store, url, version, current, signal, (target, country) =>
    nodeRender(country)(target, { signal, headers: { accept: "text/html", "accept-encoding": "identity" } }),
  { browserConsent: staticDocumentConfigured(environment.CMS_STATIC_BROWSER_CONSENT_URLS, url), page });
}
