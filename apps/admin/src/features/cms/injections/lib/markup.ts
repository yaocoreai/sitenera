import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

const voidElements = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

// Require explicit, properly nested tags instead of accepting the browser's HTML repairs.
export function validInjectionMarkup(code: string): boolean {
  let invalid = false;
  const fragment = parseFragment(code, {
    sourceCodeLocationInfo: true,
    scriptingEnabled: false,
    onParseError: () => { invalid = true; },
  });
  const ranges: Array<[number, number]> = [];
  let elements = 0;
  function visit(node: DefaultTreeAdapterTypes.ChildNode, root: boolean) {
    const location = node.sourceCodeLocation;
    if (!location) { invalid = true; return; }
    if ("tagName" in node) {
      elements++;
      const elementLocation = node.sourceCodeLocation!;
      if (!elementLocation.startTag || (!voidElements.has(node.tagName) && !elementLocation.endTag)) invalid = true;
      if (elementLocation.startTag) ranges.push([elementLocation.startTag.startOffset, elementLocation.startTag.endOffset]);
      if (elementLocation.endTag) ranges.push([elementLocation.endTag.startOffset, elementLocation.endTag.endOffset]);
      for (const child of node.childNodes) visit(child, false);
      if ("content" in node) for (const child of node.content.childNodes) visit(child, false);
    } else {
      if (root && node.nodeName === "#text" && "value" in node && node.value.trim()) invalid = true;
      ranges.push([location.startOffset, location.endOffset]);
    }
  }
  for (const child of fragment.childNodes) visit(child, true);
  ranges.sort((a, b) => a[0] - b[0]);
  let end = 0;
  for (const [start, next] of ranges) {
    if (start > end && code.slice(end, start).trim()) invalid = true;
    end = Math.max(end, next);
  }
  return !invalid && elements > 0 && !code.slice(end).trim();
}
