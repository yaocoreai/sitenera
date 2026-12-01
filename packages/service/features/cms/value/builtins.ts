import type { JsonValue } from "@platform/schema/index.ts";
import { isCmsCodeDocument } from "@service/features/cms/contract/code-document.ts";
import { isCmsColorValue, normalizeCmsColorCss } from "@service/features/cms/contract/color.ts";
import { isCmsDateTimeValue, isCmsDateValue, isCmsTimeValue, normalizeCmsDateTimeValue, normalizeCmsTimeValue } from "@service/features/cms/contract/date-time.ts";
import { isCmsJsonValue } from "@service/features/cms/contract/json-value.ts";
import {
  cmsFieldLongTextQueryOperators,
  cmsFieldNumberQueryOperators,
  cmsFieldPresenceQueryOperators,
  cmsFieldPriceQueryOperators,
  cmsFieldReferenceQueryOperators,
  cmsFieldRepeatableReferenceQueryOperators,
  cmsFieldTextQueryOperators,
} from "@service/features/cms/contract/field-query.ts";
import { isPoint, normalizePointValue, normalizePointsValue } from "@service/features/cms/contract/point.ts";
import { isCmsPriceAmount, roundCmsPriceAmount } from "@service/features/cms/contract/price.ts";
import { isCmsBooleanValue, isCmsNumberValue, isCmsStringValue } from "@service/features/cms/contract/scalar.ts";
import { cmsSliderRange, isCmsSliderValue } from "@service/features/cms/contract/slider.ts";
import { cmsSelectOptionSelected } from "@service/features/cms/contract/select-option.ts";
import { defineCmsType, defineCmsValue } from "../type-declaration.ts";
import { isHtmlEditorDocument, isMarkdownEditorDocument, isRichTextEditorDocument } from "../value/editor-document.ts";
import { resolveTableColumns, validateTableValue, validateTreeValue } from "../value/types.ts";
import { schemaArray, schemaObject, schemaPoint, schemaSelect, schemaSlider, schemaTable, schemaTree, validateArray, validateObject, validatePoints } from "../value/behavior.ts";

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textOfContent(value: unknown) {
  if (!isRecord(value) || typeof value.content !== "string") return null;
  return value.content;
}

function roundPrice(value: unknown) {
  return typeof value === "number" ? roundCmsPriceAmount(value) : value;
}

function readPrice(stored: JsonValue): JsonValue {
  return roundPrice(stored) as JsonValue;
}

function readHtml(stored: JsonValue): JsonValue {
  return isHtmlEditorDocument(stored) ? stored : null;
}

function readMarkdown(stored: JsonValue): JsonValue {
  return isMarkdownEditorDocument(stored) ? stored : null;
}

function readRich(stored: JsonValue): JsonValue {
  return isRichTextEditorDocument(stored) ? stored : null;
}

function normalizeColor(value: unknown) {
  return typeof value === "string" ? normalizeCmsColorCss(value) : value;
}

const text = { role: "scalar" as const, release: "keep" as const, localizable: true, trimText: true, translation: "string" as const, storage: "text" as const, validate: isCmsStringValue };

export const defaultCmsType = defineCmsType({
  key: "empty",
  kind: "empty",
  manifest: true,
  values: [
    defineCmsValue("text", { ...text, textKind: "string", operators: cmsFieldTextQueryOperators, namesEntry: true, invalid: "string" }),
    defineCmsValue("textarea", { ...text, textKind: "text", operators: cmsFieldLongTextQueryOperators, invalid: "string" }),
    defineCmsValue("markdown", { role: "scalar", release: "editor", localizable: true, translation: "document", invalid: "Markdown editor document", validate: (value) => isMarkdownEditorDocument(value), read: readMarkdown }),
    defineCmsValue("html", { role: "scalar", release: "editor", localizable: true, translation: "document", invalid: "HTML editor document", validate: (value) => isHtmlEditorDocument(value), read: readHtml }),
    defineCmsValue("rich", { role: "scalar", release: "editor", localizable: true, translation: "document", invalid: "RichText editor document", validate: (value) => isRichTextEditorDocument(value), read: readRich }),
    defineCmsValue("code", { role: "scalar", release: "keep", localizable: false, translation: "code", storage: "json", operators: cmsFieldLongTextQueryOperators, sortable: true, invalid: "code document", validate: isCmsCodeDocument, textOf: textOfContent }),
    defineCmsValue("number", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "real", operators: cmsFieldNumberQueryOperators, sortable: true, aggregatable: true, invalid: "number", validate: isCmsNumberValue }),
    defineCmsValue("slider", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "real", operators: cmsFieldNumberQueryOperators, sortable: true, aggregatable: true, hasSchema: true, invalid: "slider", schema: schemaSlider, validate: (value, node) => { const range = cmsSliderRange(node); return range ? isCmsSliderValue(value, range) : false; } }),
    defineCmsValue("point", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "json", operators: [], sortable: false, hasSchema: true, canonical: true, normalize: normalizePointValue, invalid: "point", schema: schemaPoint, validate: isPoint }),
    defineCmsValue("points", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "json", operators: [], sortable: false, hasSchema: true, canonical: true, normalize: normalizePointsValue, invalid: "points", schema: schemaPoint, validate: validatePoints }),
    defineCmsValue("switch", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "boolean", operators: cmsFieldPresenceQueryOperators, sortable: true, invalid: "boolean", validate: isCmsBooleanValue }),
    defineCmsValue("select", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "json", operators: cmsFieldReferenceQueryOperators, sortable: true, optionSchema: true, schema: schemaSelect, invalid: "value", validate: (value, node) => node.options?.some((option) => cmsSelectOptionSelected(option, value)) ?? false }),
    defineCmsValue("color", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "text", textKind: "string", operators: cmsFieldPresenceQueryOperators, sortable: true, canonical: true, trimText: true, invalid: "color", normalize: normalizeColor, validate: isCmsColorValue }),
    defineCmsValue("date", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "text", textKind: "string", operators: cmsFieldNumberQueryOperators, sortable: true, canonical: true, trimText: true, invalid: "date", validate: isCmsDateValue }),
    defineCmsValue("time", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "text", textKind: "string", operators: cmsFieldNumberQueryOperators, sortable: true, canonical: true, trimText: true, invalid: "time", normalize: normalizeCmsTimeValue, validate: isCmsTimeValue }),
    defineCmsValue("datetime", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "text", textKind: "string", operators: cmsFieldNumberQueryOperators, sortable: true, canonical: true, trimText: true, invalid: "datetime", normalize: normalizeCmsDateTimeValue, validate: isCmsDateTimeValue }),
    defineCmsValue("object", { role: "walk", walk: "object", release: "strip", invalid: "value", schema: schemaObject, validate: validateObject }),
    defineCmsValue("array", { role: "walk", walk: "array", release: "strip", invalid: "value", schema: schemaArray, validate: validateArray }),
    defineCmsValue("tree", { role: "walk", walk: "tree", release: "strip", invalid: "value", schema: schemaTree, validate: (value, node) => validateTreeValue(node, value) }),
    defineCmsValue("table", { role: "scalar", release: "keep", localizable: true, translation: "json", storage: "json", operators: cmsFieldRepeatableReferenceQueryOperators, jsonRow: true, hasSchema: true, schema: schemaTable, invalid: "value", validate: (value, node, scope) => Array.isArray(value) && value.length >= (node.minItems ?? 0) && value.length <= (node.maxItems ?? Number.POSITIVE_INFINITY) && validateTableValue(resolveTableColumns(node, scope), value) }),
    defineCmsValue("json", { role: "scalar", release: "keep", localizable: false, translation: "json", storage: "json", operators: [], sortable: false, invalid: "json", validate: isCmsJsonValue }),
    defineCmsValue("price", { role: "scalar", release: "keep", localizable: false, translation: "skip", storage: "integer", scale: 100, operators: cmsFieldPriceQueryOperators, sortable: true, aggregatable: true, invalid: "price", normalize: roundPrice, read: readPrice, validate: isCmsPriceAmount }),
  ],
});
