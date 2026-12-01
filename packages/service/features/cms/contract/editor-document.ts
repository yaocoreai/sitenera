import { isCmsLinkStored } from "./link.ts";
import { isCmsResourceRef } from "./resource-ref.ts";

const editorReferenceKeyPattern = /^[A-Za-z0-9_-]+$/;

export function isCmsEditorDocument(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const document = value as Record<string, unknown>;
  if (!Object.hasOwn(document, "content") || !Array.isArray(document.references)) return false;
  if (Object.hasOwn(document, "version") || Object.hasOwn(document, "value")) return false;
  return document.references.every(isCmsEditorReference);
}

export function cmsEditorDocument<Content>(content: Content): { content: Content; references: [] } {
  return { content, references: [] };
}

export function emptyCmsHtmlEditorDocument(): { content: ""; references: [] } {
  return cmsEditorDocument("");
}

export function emptyCmsRichTextEditorDocument(): { content: []; references: [] } {
  return cmsEditorDocument([]);
}

export function emptyCmsMarkdownEditorDocument(): { kind: "markdown"; content: ""; references: [] } {
  return { kind: "markdown", content: "", references: [] };
}

export function isCmsHtmlEditorDocument(value: unknown): boolean {
  return isCmsEditorDocument(value) && typeof (value as { content: unknown }).content === "string" && (value as { kind?: unknown }).kind !== "markdown";
}

export function isCmsMarkdownEditorDocument(value: unknown): value is { kind: "markdown"; content: string; references: readonly unknown[] } {
  return isCmsEditorDocument(value) && (value as { kind?: unknown }).kind === "markdown" && typeof (value as { content: unknown }).content === "string";
}

export function isCmsRichTextEditorDocument(value: unknown): boolean {
  return isCmsEditorDocument(value) && Array.isArray((value as { content: unknown }).content);
}

export function isCmsEditorReference(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const reference = value as Record<string, unknown>;
  if (typeof reference.key !== "string" || !editorReferenceKeyPattern.test(reference.key)) return false;
  if (reference.type === "link") return isCmsLinkStored(reference.value);
  const { key: _key, ...resource } = reference;
  return isCmsResourceRef(resource);
}
