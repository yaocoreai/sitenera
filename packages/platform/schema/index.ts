import {
  ArraySchema,
  FilesSchema,
  NumberSchema,
  ObjectSchema,
  RecordSchema,
  SingleSchema,
  StringSchema,
  TupleSchema,
  bigintSchema,
  booleanSchema,
  check,
  coerceNumber,
  discriminatedUnionSchema,
  enumSchema,
  jsonSchema,
  lazySchema,
  literalSchema,
  neverSchema,
  normalizer,
  nullSchema,
  transform,
  unionSchema,
  unknownSchema,
} from "./schema.ts";
import type { AnySchema, FilesSchemaOptions, Shape } from "./types.ts";

export const s = Object.freeze({
  string: () => new StringSchema(),
  number: () => new NumberSchema("number"),
  integer: () => new NumberSchema("integer"),
  boolean: () => booleanSchema(),
  bigint: () => bigintSchema(),
  null: () => nullSchema(),
  unknown: () => unknownSchema(),
  json: () => jsonSchema(),
  never: () => neverSchema(),
  literal: literalSchema,
  enum: enumSchema,
  single: <const TItem extends AnySchema>(item: TItem) =>
    new SingleSchema(item),
  many: <const TItem extends AnySchema>(item: TItem) =>
    new ArraySchema(item).min(1),
  files: (options?: FilesSchemaOptions) =>
    new FilesSchema(options),
  array: <const TItem extends AnySchema>(item: TItem) =>
    new ArraySchema(item),
  tuple: <const TItems extends readonly AnySchema[]>(items: TItems) =>
    new TupleSchema(items),
  object: <const TShape extends Shape>(shape: TShape) =>
    new ObjectSchema(shape),
  record: <
    const TKey extends AnySchema,
    const TValue extends AnySchema,
  >(key: TKey, value: TValue) => new RecordSchema(key, value),
  union: unionSchema,
  exclusiveUnion: <const TOptions extends readonly AnySchema[]>(options: TOptions) =>
    unionSchema(options, true),
  discriminatedUnion: discriminatedUnionSchema,
  lazy: lazySchema,
  normalizer,
  check,
  transform,
  coerce: Object.freeze({
    number: () => coerceNumber("number"),
    integer: () => coerceNumber("integer"),
    boolean: () => booleanSchema(true),
  }),
});

export type {
  AnySchema,
  Check,
  CheckContext,
  CheckFunction,
  DefaultSchema,
  FilesSchemaOptions,
  Infer,
  InferInput,
  JsonValue,
  Normalizer,
  ObjectInput,
  ObjectOutput,
  OptionalSchema,
  RawFile,
  RuntimeExtensionDescription,
  Schema,
  SchemaNode,
  Shape,
  Transform,
} from "./types.ts";
export type {
  ParseOptions,
  ParseResult,
  ValidationIssue,
  ValidationIssueCode,
  ValidationIssueInput,
  ValidationIssueParameter,
  ValidationPathSegment,
} from "./issues.ts";
export { SchemaParseError, validationIssueCodes } from "./issues.ts";
export { compileSchema } from "./runtime/compile.ts";
