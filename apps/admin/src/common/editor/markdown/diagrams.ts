let engine: Promise<{ render: (id: string, source: string) => Promise<{ svg: string }> }> | undefined;
let diagramId = 0;
const diagramErrors = new WeakMap<Element, HTMLParagraphElement>();

function loadEngine() {
  return engine ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      maxTextSize: 50000,
      maxEdges: 500,
      theme: "neutral",
      flowchart: { htmlLabels: false },
      secure: ["secure", "securityLevel", "startOnLoad", "suppressErrorRendering", "maxTextSize", "maxEdges", "theme", "flowchart"],
    });
    return mermaid;
  }).catch((error: unknown) => {
    engine = undefined;
    throw error;
  });
}

export async function renderMarkdownDiagrams(root: HTMLElement, signal?: AbortSignal) {
  const blocks = [...root.querySelectorAll("pre > code.language-mermaid")];
  if (!blocks.length || signal?.aborted) return;
  for (const block of blocks) {
    if (signal?.aborted) return;
    const pre = block.parentElement;
    if (!pre) continue;
    const source = block.textContent ?? "";
    try {
      if (source.length > 50000) throw new Error("Diagram exceeds 50,000 characters.");
      const mermaid = await loadEngine();
      if (signal?.aborted) return;
      const { svg } = await mermaid.render(`markdown-diagram-${++diagramId}`, source);
      if (signal?.aborted || !root.contains(block)) return;
      diagramErrors.get(block)?.remove();
      diagramErrors.delete(block);
      const figure = root.ownerDocument.createElement("figure");
      figure.className = "markdown-diagram not-prose";
      figure.setAttribute("aria-label", "Mermaid diagram");
      figure.innerHTML = svg;
      pre.replaceWith(figure);
    } catch (error) {
      if (signal?.aborted || !root.contains(block)) return;
      diagramErrors.get(block)?.remove();
      const message = root.ownerDocument.createElement("p");
      message.className = "markdown-diagram-error";
      message.setAttribute("role", "status");
      message.textContent = `Diagram preview failed: ${error instanceof Error ? error.message : "Unknown error"}`;
      pre.after(message);
      diagramErrors.set(block, message);
    }
  }
}
