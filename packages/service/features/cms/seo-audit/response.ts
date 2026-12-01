export async function readBody(response: Response, compression?: "gzip") {
  const stream = compression && response.body ? response.body.pipeThrough(new DecompressionStream(compression)) : response.body;
  const reader = stream?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let bytes = 0, text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4 * 1024 * 1024) { await reader.cancel(); throw new Error("Response exceeds 4 MiB"); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}
