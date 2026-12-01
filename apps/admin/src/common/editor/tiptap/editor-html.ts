import { DOMSerializer, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";

const serializers = new WeakMap<Schema, DOMSerializer>();
const blockHtml = new WeakMap<ProseMirrorNode, string>();
let blockWrites = 0;
let scratch: HTMLDivElement | undefined;

export function htmlBlockWriteCount() {
  return blockWrites;
}

export function htmlFromEditor(editor: { state: { doc: ProseMirrorNode; schema: Schema } }) {
  const serializer = serializerFor(editor.state.schema);
  const children = editor.state.doc.children;
  const parts = new Array<string>(children.length);
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!;
    let html = blockHtml.get(child);
    if (html === undefined) {
      html = blockOuterHtml(serializer, child);
      blockHtml.set(child, html);
      blockWrites += 1;
    }
    parts[index] = html;
  }
  return parts.join("");
}

function serializerFor(schema: Schema) {
  let serializer = serializers.get(schema);
  if (!serializer) {
    serializer = DOMSerializer.fromSchema(schema);
    serializers.set(schema, serializer);
  }
  return serializer;
}

function blockOuterHtml(serializer: DOMSerializer, node: ProseMirrorNode) {
  const container = scratchDiv();
  container.textContent = "";
  container.appendChild(serializer.serializeNode(node));
  return container.innerHTML;
}

function scratchDiv() {
  scratch ??= document.implementation.createHTMLDocument().createElement("div");
  return scratch;
}
