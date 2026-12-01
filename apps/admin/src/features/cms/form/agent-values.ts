import { z } from "zod";
import { jsonAgentCodec } from "@admin/common/form/json-agent-codec";
import { isCmsPriceAmount } from "../contract/price";
import { normalizePointValue, normalizePointsValue } from "../contract/point";
import { isCmsAssetRef, isCmsModuleRef } from "../contract/resource-ref";
import type { FormControlAgentCodec, FormControlAgentContext } from "@admin/common/form/types";
import { resolveTableColumnDefinitions } from "./table-columns";

const coordinate = z.number().min(0).max(100);
const point = z.strictObject({ x: coordinate, y: coordinate });
export const cmsPointCodec = jsonAgentCodec("Stored point with x and y percentages between 0 and 100, or null.", point.nullable().transform(normalizePointValue));

export function cmsPointsCodec(props: Record<string, unknown> | undefined, field: { required?: boolean }) {
  const min = Math.max(field.required ? 1 : 0, typeof props?.minItems === "number" ? props.minItems : 0);
  let schema = z.array(point).min(min);
  if (typeof props?.maxItems === "number") schema = schema.max(props.maxItems);
  return jsonAgentCodec(`Stored array of x/y percentage points. Minimum ${min}, maximum ${props?.maxItems ?? "unspecified"}.`,
    schema.transform(normalizePointsValue));
}

export const cmsJsonCodec = jsonAgentCodec("Stored JSON value, represented as JSON source text.", z.json());

export const cmsPriceAgentValue = () => z.number().refine(isCmsPriceAmount)
  .describe("Price in major currency units with up to two decimal places. Currency is not stored.");

export function cmsTableAgentCodec(props: Record<string, unknown> | undefined): FormControlAgentCodec {
  const columns = Array.isArray(props?.columns) ? props.columns : [];
  const rows = (width: number) => width ? z.array(z.array(z.string()).length(width)) : z.array(z.never()).max(0);
  const columnForm = typeof props?.columnForm === "string" ? props.columnForm : undefined;
  if (!columnForm) return jsonAgentCodec(`Stored string rows with exactly ${columns.length} cells per row.`, rows(columns.length));
  const source = typeof props?.columnFormSource === "string" ? props.columnFormSource : undefined;
  const resolve = ({ name, values }: FormControlAgentContext) => resolveTableColumnDefinitions(columns, columnForm, name, values, source);
  return {
    ...jsonAgentCodec("Stored string rows. Read the current column definition before replacing rows.", (context) => rows(resolve(context).length)),
    async read(value) { return JSON.stringify(value ?? []); },
    describe(context) {
      const resolved = resolve(context);
      return `Stored string rows with exactly ${resolved.length} cells per row. Columns in order: ${JSON.stringify(resolved.map(({ label }) => label))}.`;
    },
    writeDependencyKey: (context: FormControlAgentContext) => JSON.stringify(resolve(context)),
  };
}

function cmsReferenceAgentCodec(description: string, readItem: (value: unknown) => unknown): FormControlAgentCodec {
  return {
    format: "json", description,
    async read(value) {
      const stored = Array.isArray(value) ? await Promise.all(value.map(readItem)) : await readItem(value);
      return JSON.stringify(stored);
    },
  };
}

export const cmsAssetReferenceCodec = cmsReferenceAgentCodec(
  "Stored asset reference with id and reference, or an array of references. Use the asset picker to replace the selection.",
  (value) => isCmsAssetRef(value) ? { id: value.id, reference: value.reference } : null,
);
export const cmsModuleReferenceCodec = cmsReferenceAgentCodec(
  "Stored entry reference with id and reference, or an array of references. Use the entry picker to replace the selection.",
  (value) => isCmsModuleRef(value) ? { id: value.id, reference: value.reference } : null,
);
export const cmsLinkReferenceCodec = cmsReferenceAgentCodec(
  "Stored URL or resource link, or an array of links. Use the link editor to replace the selection.",
  async (value) => (await import("./editor-document")).readCmsLinkSettingValue(value),
);
