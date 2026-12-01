import { AsyncLocalStorage } from "node:async_hooks";

type Candidate = Readonly<{ locale: string; generation: string }>;
type Preparation = { url: string; candidate: Candidate; ready: boolean };

const preparing = new AsyncLocalStorage<Preparation>();

export function readDocumentArchivePreparation(request: Request) {
  const preparation = preparing.getStore();
  if (request.method === "GET" && request.url === preparation?.url) return preparation;
}

export async function prepareDocumentArchive(address: string, candidate: Candidate, render: (request: Request) => Promise<Response>) {
  const url = URL.parse(address);
  if (!url || url.protocol !== "https:" || url.search || url.hash || url.username || url.password || url.pathname.startsWith("/_") ||
    !candidate.locale || !candidate.generation) return false;
  const request = new Request(url, { headers: { accept: "text/html" } });
  const preparation = { url: request.url, candidate, ready: false };
  return preparing.run(preparation, async () => {
    const response = await render(request);
    if (response.status !== 200) {
      await response.body?.cancel();
      return false;
    }
    await response.body?.pipeTo(new WritableStream());
    return preparation.ready;
  });
}
