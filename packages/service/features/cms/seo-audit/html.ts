import type { DefaultTreeAdapterTypes as Html } from "parse5";

export function elements(node: Html.ParentNode): Html.Element[] {
  const found: Html.Element[] = [];
  const stack = [...node.childNodes].reverse();
  while (stack.length) {
    const item = stack.pop()!;
    if (!("tagName" in item)) continue;
    found.push(item);
    for (let i = item.childNodes.length - 1; i >= 0; i--) stack.push(item.childNodes[i]!);
  }
  return found;
}

export const attr = (el: Html.Element, name: string) => el.attrs.find(a => a.name === name)?.value;
export function textContent(element: Html.Element): string {
  return element.childNodes.map(node => "value" in node ? node.value :
    "tagName" in node && !["script", "style", "template"].includes(node.tagName) ? textContent(node) : "").join("");
}

