import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsStringValueType } from "./translation-projection.ts";
import { cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsResourceValueTypeName } from "./value-resource.ts";
import type { CmsValueTypeName } from "./value-type.ts";
import type { CmsBranchValueType } from "./value-walk.ts";

export const cmsFieldStorageKinds = ["text", "json", "real", "integer", "boolean", "refId"] as const;
export type CmsFieldStorageKind = (typeof cmsFieldStorageKinds)[number];

type StorageScalar = Exclude<CmsValueTypeName, CmsBranchValueType | CmsDocumentValueType | CmsStringValueType | CmsLinkValueTypeName | CmsResourceValueTypeName>;

const scalarStorage = {
  code: "json",
  number: "real",
  slider: "real",
  point: "json",
  points: "json",
  switch: "boolean",
  select: "json",
  color: "text",
  date: "text",
  time: "text",
  datetime: "text",
  json: "json",
  table: "json",
  price: "integer",
} as const satisfies Record<StorageScalar, CmsFieldStorageKind>;

export const cmsFieldValueKinds = ["string", "text", "json", "real", "boolean", "reference"] as const;
export type CmsFieldValueKind = (typeof cmsFieldValueKinds)[number];

type ScalarTextStorage = { [Type in keyof typeof scalarStorage]: (typeof scalarStorage)[Type] extends "text" ? Type : never }[keyof typeof scalarStorage];
export type TextStorageType = CmsStringValueType | ScalarTextStorage;

const textValueKinds = {
  text: "string",
  textarea: "text",
  color: "string",
  date: "string",
  time: "string",
  datetime: "string",
} as const satisfies Record<TextStorageType, "string" | "text">;

export function cmsFieldStorage(type: CmsValueTypeName): CmsFieldStorageKind {
  const shape = cmsValueTypeShape(type);
  if (shape.resource) return "refId";
  if (shape.walk !== "none" || isCmsDocumentValueType(type) || isCmsLinkValueType(type)) return "json";
  if (isCmsValueProjection(type, "string")) return "text";
  if (!Object.hasOwn(scalarStorage, type)) throw new Error(`CMS ${type} storage is not registered`);
  return scalarStorage[type as StorageScalar];
}

export function cmsFieldValueKind(type: CmsValueTypeName): CmsFieldValueKind {
  const storage = cmsFieldStorage(type);
  if (storage === "refId") return "reference";
  if (storage === "real" || storage === "integer") return "real";
  if (storage === "boolean") return "boolean";
  if (storage === "json") return "json";
  if (!Object.hasOwn(textValueKinds, type)) throw new Error(`CMS ${type} text value kind is not registered`);
  return textValueKinds[type as TextStorageType];
}
