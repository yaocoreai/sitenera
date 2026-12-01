import {
  isCmsEditorDocument as editorDocumentStored,
  isCmsEditorReference as editorReferenceStored,
  emptyCmsHtmlEditorDocument,
  emptyCmsMarkdownEditorDocument,
  emptyCmsRichTextEditorDocument,
  isCmsHtmlEditorDocument,
  isCmsMarkdownEditorDocument,
  isCmsRichTextEditorDocument,
} from "@service/features/cms/contract/editor-document.ts";
import { isCmsLinkStored, type CmsLinkStored } from "@service/features/cms/contract/link.ts";
import { type CmsResourceRef } from "./resource-ref.ts";

export { isCmsLinkStored, type CmsLinkStored };

export type CmsEditorResourceReference = Readonly<{ key: string } & CmsResourceRef>;

export type CmsEditorLinkReference = Readonly<{
  key: string;
  type: "link";
  value: CmsLinkStored;
}>;

export type CmsEditorReference =
  | CmsEditorResourceReference
  | CmsEditorLinkReference;

export type CmsEditorDocument<TContent> = Readonly<{
  content: TContent;
  references: readonly CmsEditorReference[];
}>;

export function coerceCmsLinkStored(value: unknown): CmsLinkStored | null {
  return isCmsLinkStored(value) ? value : null;
}

export function isCmsEditorDocument(
  value: unknown,
): value is CmsEditorDocument<unknown> {
  return editorDocumentStored(value);
}

export function isHtmlEditorDocument(
  value: unknown,
): value is CmsEditorDocument<string> {
  return isCmsHtmlEditorDocument(value);
}

export function isMarkdownEditorDocument(
  value: unknown,
): value is CmsEditorDocument<string> & { kind: "markdown" } {
  return isCmsMarkdownEditorDocument(value);
}

export function isRichTextEditorDocument(
  value: unknown,
): value is CmsEditorDocument<readonly unknown[]> {
  return isCmsRichTextEditorDocument(value);
}

export function isCmsEditorReference(value: unknown): value is CmsEditorReference {
  return editorReferenceStored(value);
}

export function emptyHtmlDocument(): CmsEditorDocument<string> {
  return emptyCmsHtmlEditorDocument();
}

export function emptyMarkdownDocument(): CmsEditorDocument<string> & { kind: "markdown" } {
  return emptyCmsMarkdownEditorDocument();
}

export function emptyRichTextDocument(): CmsEditorDocument<unknown[]> {
  return emptyCmsRichTextEditorDocument();
}
