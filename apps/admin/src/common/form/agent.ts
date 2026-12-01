import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { useFormState, type Control, type FieldValues, type Path, type PathValue } from "react-hook-form";
import { useComponentAgent } from "../agent/components.ts";
import type { AssistantJsonObject } from "../../api/modules/ai.ts";
import type { OperationDescriptor, OperationIssue } from "../agent/operations.ts";
import type { ResourcePickerAdapter } from "../agent/picker.ts";
import { builtinAgentValues } from "./agent-values.ts";
import type { BuiltinFormFieldType, FormAgentValueAdapter, FormAgentValueFactory, FormControlAgentCodec, FormControlAgentContext, FormControlRegistry, FormFieldOption, FormFieldSchema, FormObjectValue } from "./types.ts";
import { z } from "zod";
import { definePageAction, type PageActionResult, type PageAgent } from "../agent/runtime.ts";
import type { CompositeAgentControls } from "./composite-agent.ts";
import { getDefaultActiveGroup, matchFieldGroup, matchVisibilityCondition } from "./form-control-utils.ts";
import { readFormPath, withFormPathValue } from "./form-path.ts";
import { isFormObjectValue } from "./object/object-control-utils.ts";
import { sameFormObjectDraftValue } from "./form-draft-merge.ts";
import { takeAgentResultPage } from "../agent/result-page.ts";

type Scalar = string | number | boolean;
type Field = { name?: string; label?: string; type: string; props?: Record<string, unknown>; disabled?: boolean; required?: boolean; options?: readonly FormFieldOption[]; onSearch?: unknown; agentInput?: z.ZodType | false; agentHidden?: boolean; group?: FormFieldSchema["group"]; visibleWhen?: unknown };
type ReadControlAgentValue = (type: string, props: Field["props"], field: Field) => ReturnType<FormAgentValueFactory>;
type FieldAdapter = FormAgentValueAdapter;
const draftInput = { draftRevision: z.string().min(1).max(160) };
const safeField = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,199}$/;
const fieldNameInput = z.string().min(1).max(200);
const nestedFieldPathInput = z.array(fieldNameInput).min(1).max(32);
const itemRefLimit = 6_000;
const itemRefInput = z.string().min(1).max(itemRefLimit);
const itemAddress = /^[1-9]\d*(?:\.[1-9]\d*)*$/;
const formInspectionOutputLimit = 26_000;
const nestedPageItemsLimit = 25_000;
export type FormDraftAgent<Values extends FieldValues> = {
  label: string;
  revision: () => string;
  read: (name: Path<Values>) => unknown;
  readAll?: () => Values | undefined;
  patch: (changes: readonly [Path<Values>, PathValue<Values, Path<Values>>][]) => string | void;
  isAvailable?: () => boolean;
  beforeWrite?: () => string | void;
  path?: string;
  readFieldIssue?: (name: Path<Values>) => OperationIssue | undefined;
  issues?: () => readonly OperationIssue[];
  validate?: () => Promise<readonly OperationIssue[]>;
  operation?: OperationDescriptor;
  submit?: (signal: AbortSignal) => Promise<PageActionResult>;
};

export const ParentFormAgentContext = createContext<"active" | "inactive" | null>(null);
export const FormAgentInstanceContext = createContext<{ readonly current: string | undefined } | null>(null);
export const FormDraftGuardContext = createContext<((isUnsaved: () => boolean) => () => void) | null>(null);

export function createFormDraftRevision() {
  let previous: { key: string; revision: string } | undefined;
  return (valueRevision: number, group?: string, target?: string) => {
    const key = JSON.stringify([valueRevision, group, target]);
    if (previous?.key !== key) previous = { key, revision: crypto.randomUUID() };
    return previous.revision;
  };
}

function visibleToAgent({ name, type, props, agentHidden }: Field) {
  return Boolean(name && !agentHidden && type !== "password" && type !== "hidden" &&
    props?.inputType !== "password" && props?.inputType !== "hidden");
}

function fieldLocked(field: Field) {
  return field.disabled || field.props?.readOnly || field.props?.mode === "readonly" || field.agentInput === false ||
    !field.name || !safeField.test(field.name) || field.name.split(".").some((part) =>
      part === "__proto__" || part === "prototype" || part === "constructor");
}

function childFields(field: Field): readonly FormFieldSchema[] | undefined {
  if ((field.type === "object" || field.type === "array" || field.type === "tree") && Array.isArray(field.props?.fields)) {
    return field.props.fields as FormFieldSchema[];
  }
}

function targetPrefix(revision: string, field: string) {
  return JSON.stringify([revision, field]) + ":";
}

function readAddress(ref: string, prefix: string) {
  const address = ref.startsWith(prefix) ? ref.slice(prefix.length) : "";
  return itemAddress.test(address) ? address : undefined;
}

function fieldAdapter(field: Field, readControlAgentValue?: ReadControlAgentValue): FieldAdapter | undefined {
  if (fieldLocked(field)) return;
  if (field.agentInput) return { schema: field.agentInput, describeNestedSchema: true };
  const fallback = Object.hasOwn(builtinAgentValues, field.type) ? builtinAgentValues[field.type as BuiltinFormFieldType] : undefined;
  const registered = readControlAgentValue?.(field.type, field.props, field) ?? fallback?.(field.props, field);
  if (registered) return "schema" in registered ? registered : { schema: registered, describeNestedSchema: true };
}

function describeValueSchema(schema: z.ZodType): AssistantJsonObject {
  return z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as AssistantJsonObject;
}

function isAgentScalarArray(value: unknown): value is Scalar[] {
  return Array.isArray(value) && value.length <= 200 && value.every((item) =>
    typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item)) ||
    (typeof item === "string" && item.length <= 320));
}

function itemPreview(fields: readonly FormFieldSchema[], value: FormObjectValue, adapterForField: typeof fieldAdapter) {
  type Preview = { field: string; value: Scalar; truncated?: true };
  const text: Preview[] = [];
  const other: Preview[] = [];
  let remaining = 100;
  const textPreview = (field: string, value: string): Preview => ({
    field, value: value.slice(0, 120), ...(value.length > 120 ? { truncated: true } : {}),
  });
  function visit(children: readonly FormFieldSchema[], current: FormObjectValue, prefix: string, depth: number) {
    const group = getDefaultActiveGroup([...children]);
    for (const child of children) {
      if (remaining-- <= 0 || text.length >= 3) return;
      if (!("name" in child) || !child.name || !visibleToAgent(child) || fieldLocked(child) ||
        !matchFieldGroup(group, child) || !matchVisibilityCondition(current, child.visibleWhen)) continue;
      const field = prefix + child.name;
      const value = readFormPath(current, child.name);
      const nested = childFields(child);
      if (nested && depth > 0) {
        if (child.type === "object" && isFormObjectValue(value)) visit(nested, value, field + ".", depth - 1);
        if ((child.type === "array" || child.type === "tree") && Array.isArray(value)) {
          const readItem = child.type === "array" && child.props?.readItem;
          const items = typeof readItem === "function" ? value : value.filter(isFormObjectValue);
          for (const [index, stored] of items.slice(0, 3).entries()) {
            const item = typeof readItem === "function" ? readItem(stored) : stored;
            if (isFormObjectValue(item)) visit(nested, item, `${field}.${index + 1}.`, depth - 1);
          }
        }
        continue;
      }
      if (field.length > 250 || !adapterForField(child)) continue;
      if (typeof value === "string" && value.trim() && (child.type === "input" || child.type === "textarea")) {
        text.push(textPreview(field, value));
      } else if (other.length < 3) {
        if (typeof value === "string" && value.trim()) other.push(textPreview(field, value));
        else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) other.push({ field, value });
      }
    }
  }
  visit(fields, value, "", 3);
  return [...text, ...other].slice(0, 3);
}

type State<Values extends FieldValues> = {
  fields: readonly Field[];
  draft?: FormDraftAgent<Values>;
  activeGroup?: string;
  selectableGroups?: readonly string[];
  setActiveGroup?: (value: string) => void;
  dirty: boolean;
  disabled: boolean;
  submitting: boolean;
  compositeControls?: CompositeAgentControls;
  readControlAgentValue?: ReadControlAgentValue;
  readControlAgentDescription?: (type: string) => string | undefined;
  readControlPicker?: (type: string) => ResourcePickerAdapter | undefined;
  readControlAgentCodec?: (type: string, props: Field["props"], field: Field) => FormControlAgentCodec | undefined;
};

export function formAgent<Values extends FieldValues>({ fields, activeGroup, selectableGroups, setActiveGroup, dirty, disabled, submitting, draft, compositeControls, readControlAgentValue, readControlAgentCodec, readControlAgentDescription, readControlPicker }: State<Values>): PageAgent {
  const adapters = new Map<Field, FieldAdapter | undefined>();
  const adapterForField = (field: Field) => {
    if (!adapters.has(field)) adapters.set(field, fieldAdapter(field, readControlAgentValue));
    return adapters.get(field);
  };
  const codecs = new Map<Field, FormControlAgentCodec | undefined>();
  const fieldPickerFor = (type: string) => {
    const picker = readControlPicker?.(type);
    return picker?.entryPoint === "editor" ? undefined : picker;
  };
  const codecForField = (field: Field) => {
    if (!codecs.has(field)) codecs.set(field, fieldLocked(field) || field.agentInput !== undefined ? undefined : readControlAgentCodec?.(field.type, field.props, field));
    return codecs.get(field);
  };
  const unavailable = draft?.isAvailable?.() === false;
  const editableFields = unavailable ? [] : fields.filter(visibleToAgent);
  const operation = draft?.operation;
  const context = {
    dirty, disabled: disabled || unavailable, submitting, activeGroup: activeGroup ?? null, fieldCount: editableFields.length,
    ...(draft ? { label: draft.label, ...(draft.path ? { fieldPath: draft.path } : {}) } : {}),
    ...(operation ? { operation: {
      name: operation.name, description: operation.description, target: operation.target,
      affects: operation.affects, changedSections: operation.changedSections ?? [],
    } } : {}),
  };
  function revisionCheck(revision: string): PageActionResult | undefined {
    if (revision !== draft?.revision()) return { status: "unavailable", output: { reason: "draft_changed" } };
    if (draft?.isAvailable?.() === false) return { status: "unavailable", output: { reason: "draft_target_removed" } };
  }
  function compositeField(name: string) {
    const field = editableFields.find((candidate) => candidate.name === name);
    if (!field || fieldLocked(field)) return;
    const children = childFields(field);
    const control = compositeControls?.get(name);
    if (children && control) return { control, field, children };
  }
  type NestedPath = (string | number)[];
  type NestedValue = { path: NestedPath; field: Field; adapter?: FieldAdapter; codec?: FormControlAgentCodec; value: unknown;
    context: FormControlAgentContext; write: (value: unknown) => Values };
  function nestedValues(values: Values) {
    const result: NestedValue[] = [];
    let remaining = 3000;
    let truncated = false;
    let inactiveGroups = false;
    const visit = (definitions: readonly Field[], current: FormObjectValue, path: NestedPath,
      write: (value: FormObjectValue) => Values, depth: number, root: boolean) => {
      if (depth > 16) { truncated = true; return; }
      const group = root ? activeGroup : getDefaultActiveGroup([...definitions] as FormFieldSchema[]);
      for (const field of definitions) {
        if (--remaining < 0) { truncated = true; return; }
        if (!field.name || !visibleToAgent(field) || fieldLocked(field)) continue;
        if (!root && !matchVisibilityCondition(current, field.visibleWhen as never)) continue;
        if (!root && !matchFieldGroup(group, field as FormFieldSchema)) {
          inactiveGroups = true;
          continue;
        }
        const name = field.name;
        const value = readFormPath(current, name);
        const fieldPath = [...path, name];
        if (fieldPath.length > 32) { truncated = true; continue; }
        const setField = (next: unknown) => write(withFormPathValue(current, name, next));
        const children = childFields(field);
        if (children) {
          if (root && !compositeField(name)) continue;
          if (field.type === "object") visit(children, isFormObjectValue(value) ? value : {}, fieldPath, setField, depth + 1, false);
          if ((field.type === "array" || field.type === "tree") && Array.isArray(value)) {
            const readItem = field.type === "array" && typeof field.props?.readItem === "function" ? field.props.readItem : undefined;
            const writeItem = field.type === "array" && typeof field.props?.writeItem === "function" ? field.props.writeItem : undefined;
            const capability = field.props?.editable;
            const visitItems = (items: unknown[], itemPath: NestedPath, setItems: (next: unknown[]) => Values, treeDepth: number) => {
              if (treeDepth > 16) { truncated = true; return; }
              let visibleIndex = 0;
              for (let index = 0; index < items.length; index++) {
                if (--remaining < 0) { truncated = true; return; }
                const item = readItem ? readItem(items[index]) : items[index];
                if (!isFormObjectValue(item)) continue;
                const position = visibleIndex++;
                const allowed = typeof capability === "function" ? capability(item, current, position) : capability !== false;
                const nextPath = [...itemPath, index];
                const setItem = (next: FormObjectValue) => {
                  const copy = items.slice();
                  copy[index] = writeItem ? writeItem(next) : next;
                  return setItems(copy);
                };
                const protectedNames = field.type === "tree"
                  ? new Set([typeof field.props?.idKey === "string" ? field.props.idKey : "id", "children"])
                  : new Set(Object.hasOwn(item, "id") ? ["id"] : []);
                if (allowed) visit(children.filter((child) => !("name" in child) || !child.name ||
                  ![...protectedNames].some((name) => child.name === name || child.name?.startsWith(`${name}.`))), item, nextPath, setItem, depth + treeDepth + 1, false);
                if (field.type === "tree" && Array.isArray(item.children)) {
                  visitItems(item.children, [...nextPath, "children"], (next) => setItem({ ...item, children: next }), treeDepth + 1);
                }
              }
            };
            visitItems(value, fieldPath, setField, 0);
          }
          continue;
        }
        const adapter = adapterForField(field);
        const codec = codecForField(field);
        if (adapter || codec || fieldPickerFor(field.type)) {
          result.push({ path: fieldPath, field, adapter, codec, value: adapter || codec ? value : undefined,
            context: { name, values: current }, write: setField });
        }
      }
    };
    visit(editableFields, values, [], (next) => next as Values, 0, true);
    return { result, truncated, inactiveGroups };
  }
  function controlValueInfo(codec: FormControlAgentCodec, context?: FormControlAgentContext) {
    return { format: codec.format, description: (context ? codec.describe?.(context) ?? codec.description : codec.description).slice(0, 300),
      ...(codec.input ? { inputSchema: describeValueSchema(codec.input) } : {}),
      writable: Boolean(codec.write) && !disabled && !submitting };
  }
  function resourcePickerInfo(field: Field): AssistantJsonObject {
    if (fieldLocked(field) || disabled || submitting) return {};
    const picker = fieldPickerFor(field.type);
    return picker ? { resourcePicker: {
      kind: picker.kind, description: picker.description ?? "Use this field's mounted resource picker.", fieldTool: "resourceField",
    } } : {};
  }
  function valueSchemaInfo(adapter?: FieldAdapter) {
    if (!adapter) return {};
    const { options } = adapter;
    return {
      ...(options ? { options: optionPreview(options, 0, 10), optionCount: options.length } : {}),
      ...(!options || adapter.describeNestedSchema
        ? { valueSchema: describeValueSchema(adapter.metadataSchema ?? adapter.schema) } : {}),
    };
  }
  function optionPreview(options: NonNullable<FieldAdapter["options"]>, offset: number, count: number, budget = 8_000) {
    const first = options[offset];
    return first && JSON.stringify(first).length + 3 <= budget ? takeAgentResultPage(options, offset, count, budget).items : [];
  }
  function optionPage(options: NonNullable<FieldAdapter["options"]>, offset: number): {
    status: "ok" | "unavailable"; output: AssistantJsonObject;
  } {
    const items = optionPreview(options, offset, 20, nestedPageItemsLimit);
    if (!items.length && offset < options.length) return {
      status: "unavailable", output: {
        reason: "option_too_large", nextOffset: offset + 1 < options.length ? offset + 1 : null,
      },
    };
    return { status: "ok", output: {
      options: items, nextOffset: offset + items.length < options.length ? offset + items.length : null,
    } };
  }
  function draftValueInfo(stored: unknown, adapter?: FieldAdapter): AssistantJsonObject {
    const value = adapter?.readSelection ? adapter.readSelection(stored) : stored;
    if (typeof value === "string" && value.length > 320) return { valueOmitted: "value_too_long" };
    if ((adapter?.readArray || adapter?.readSelection) && isAgentScalarArray(value)) return { value };
    if (typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return { value };
    if (value === null && adapter?.schema.safeParse(null).success) return { value: null };
    if (Array.isArray(value) && !value.length && adapter?.schema.safeParse([]).success) return { value: [] };
    return value == null ? {} : { valueOmitted: "non_scalar_value" };
  }

  function fieldInfo(field: Field) {
    const { name, type } = field;
    if (!name) return [];
    if (!draft) return [{ name, type, ...resourcePickerInfo(field) }];
    const adapter = adapterForField(field);
    const codec = codecForField(field);
    const values = codec?.describe ? draft.readAll?.() : undefined;
    const stored = adapter ? draft.read(name as Path<Values>) : undefined;
    const readValue = codec ? { valueOmitted: "use_readControlValue" } : draftValueInfo(stored, adapter);
    const agentDescription = readControlAgentDescription?.(type);
    return [{ name, type, ...(agentDescription ? { agentDescription } : {}), label: field.label?.slice(0, 120) ?? name, required: Boolean(field.required),
      writable: Boolean(adapter) && !disabled && !submitting, ...readValue,
      ...(codec ? { controlValue: controlValueInfo(codec, values ? { name, values } : undefined) } : {}),
      ...resourcePickerInfo(field),
      ...valueSchemaInfo(adapter),
    }];
  }
  function describeChildren(
    children: readonly Field[], path: string[], offset: number, depth: number,
    locked: boolean, budget: { remaining: number },
  ) {
    const visible = children.filter(visibleToAgent);
    const fields: AssistantJsonObject[] = [];
    let remainingBranches = visible.slice(offset).filter(childFields).length;
    let end = offset;
    while (end < visible.length && budget.remaining > 0) {
      const field = visible[end++]!;
      budget.remaining--;
      const next = childFields(field);
      const fieldPath = [...path, field.name!];
      const fieldDisabled = locked || Boolean(fieldLocked(field));
      const adapter = adapterForField(field);
      const codec = fieldDisabled ? undefined : codecForField(field);
      const agentDescription = readControlAgentDescription?.(field.type);
      fields.push({
        name: field.name!, type: field.type, label: (field.label ?? field.name!).slice(0, 120),
        required: Boolean(field.required), writable: !fieldDisabled && Boolean(adapter),
        conditional: Boolean(field.visibleWhen || field.group),
        ...(agentDescription ? { agentDescription } : {}),
        ...(codec ? { controlValue: controlValueInfo(codec) } : {}),
        ...(!fieldDisabled ? resourcePickerInfo(field) : {}),
        ...(adapter?.describeNestedSchema ? { valueSchema: describeValueSchema(adapter.metadataSchema ?? adapter.schema) } : {}),
        ...(next ? describeBranch(next, fieldPath, depth - 1, fieldDisabled, budget, remainingBranches--) : {}),
      });
    }
    return { fieldPath: path, fields, nextFieldOffset: end < visible.length ? end : null };
  }
  function describeBranch(
    children: readonly Field[], path: string[], depth: number,
    locked: boolean, budget: { remaining: number }, remainingBranches: number,
  ): AssistantJsonObject {
    if (!nestedFieldPathInput.safeParse(path).success) return { childrenUnavailable: "field_path_limit" };
    const allowance = depth < 0 ? 0 : Math.ceil(budget.remaining / remainingBranches);
    const branchBudget = { remaining: allowance };
    const preview = describeChildren(children, path, 0, depth, locked, branchBudget);
    budget.remaining -= allowance - branchBudget.remaining;
    return { children: preview };
  }
  const actions: Record<string, PageAgent["actions"][string]> = {
    inspect: definePageAction({
      readOnly: true,
      description: "Read visible fields, nested definitions, and the draft revision. Continue with nextFieldOffset or nextGroupOffset and pass the returned draftRevision when present. Use fieldPath for a nested branch. If a path reaches its limit, open the child editor and inspect there. For value_too_long use readFieldValue. Skip unreadable fields using the returned next offset.",
      input: z.strictObject({
        fieldOffset: z.number().int().min(0).optional(), groupOffset: z.number().int().min(0).optional(),
        fieldPath: nestedFieldPathInput.optional(), draftRevision: draftInput.draftRevision.optional(),
      }),
      run: ({ fieldOffset = 0, groupOffset = 0, fieldPath, draftRevision: expected }): PageActionResult => {
        if (draft?.isAvailable?.() === false) return { status: "unavailable", output: { reason: "draft_target_removed" } };
        const draftRevision = draft?.revision();
        if (expected !== undefined && expected !== draftRevision) return { status: "unavailable", output: { reason: "draft_changed" } };
        const revision: AssistantJsonObject = draftRevision === undefined ? {} : { draftRevision };
        if (fieldPath) {
          let children: readonly Field[] = editableFields;
          let locked = disabled || submitting || !draft;
          for (const name of fieldPath) {
            const field = children.find((candidate) => candidate.name === name && visibleToAgent(candidate));
            const next = field && childFields(field);
            if (!field || !next) return { status: "unavailable", output: { reason: "nested_field_unavailable" } };
            locked ||= Boolean(fieldLocked(field));
            children = next;
          }
          for (let limit = 60; limit > 0; limit = Math.floor(limit / 2)) {
            const output = { ...describeChildren(children, fieldPath, fieldOffset, 5, locked, { remaining: limit }), ...revision };
            if (JSON.stringify(output).length <= formInspectionOutputLimit) return { status: "ok", output };
          }
          return { status: "unavailable", output: {
            reason: "form_inspection_too_large", fieldPath,
            nextFieldOffset: fieldOffset + 1 < children.filter(visibleToAgent).length ? fieldOffset + 1 : null,
          } };
        }
        const fieldIssues: OperationIssue[] = [];
        if (draft?.readFieldIssue) {
          for (const { name } of editableFields) {
            if (!name) continue;
            const issue = draft.readFieldIssue(name as Path<Values>);
            if (issue) fieldIssues.push(issue);
            if (fieldIssues.length === 20) break;
          }
        }
        const issues: AssistantJsonObject = draft ? { issues: [...fieldIssues, ...(draft.issues?.() ?? [])].slice(0, 20) } : {};
        const inspect = (fieldLimit: number, groupLimit: number, budget: { remaining: number }) => {
          const fieldPage = editableFields.slice(fieldOffset, fieldOffset + fieldLimit);
          let remainingBranches = fieldPage.filter(childFields).length;
          const fields = fieldPage.flatMap((field) => {
            const info = fieldInfo(field);
            const children = childFields(field);
            if (!children || !field.name) return info;
            const composite = compositeField(field.name)?.control;
            const canOpen = Boolean(draft && composite && !disabled && !submitting);
            const total = composite?.list?.(undefined, 0, 0)?.total;
            return info.map((entry) => ({
              ...entry,
              canOpenNestedEditor: canOpen,
              ...(total !== undefined ? { itemCount: total } : {}),
              ...describeBranch(children, [field.name!], 5,
                disabled || submitting || !draft || Boolean(fieldLocked(field)), budget, remainingBranches--),
            }));
          });
          return {
            ...context,
            fields,
            ...revision,
            ...issues,
            selectableGroups: selectableGroups?.slice(groupOffset, groupOffset + groupLimit) ?? [],
            nextFieldOffset: fieldOffset + fieldLimit < editableFields.length ? fieldOffset + fieldLimit : null,
            nextGroupOffset: groupOffset + groupLimit < (selectableGroups?.length ?? 0) ? groupOffset + groupLimit : null,
          };
        };
        let fieldLimit = draft ? 10 : 50;
        let groupLimit = 50;
        let nestedLimit = 60;
        while (true) {
          const output = inspect(fieldLimit, groupLimit, { remaining: nestedLimit });
          if (JSON.stringify(output).length <= formInspectionOutputLimit) return { status: "ok", output };
          if (nestedLimit > 0) nestedLimit = Math.floor(nestedLimit / 2);
          else if (fieldLimit > 1) fieldLimit = Math.floor(fieldLimit / 2);
          else if (groupLimit > 1) groupLimit = Math.floor(groupLimit / 2);
          else return { status: "unavailable", output: {
            reason: "form_inspection_too_large",
            nextFieldOffset: fieldOffset + 1 < editableFields.length ? fieldOffset + 1 : null,
            nextGroupOffset: groupOffset + 1 < (selectableGroups?.length ?? 0) ? groupOffset + 1 : null,
          } };
        }
      },
    }),
  };
  if (unavailable) return { context, actions };
  const composites = editableFields.map(({ name }) => compositeField(name!)).filter(Boolean);
  const nestedPath = z.array(z.union([fieldNameInput, z.number().int().min(0).max(100000)])).min(1).max(32);
  if (draft?.readAll && (composites.length || editableFields.some(codecForField))) {
    actions.readControlValue = definePageAction({
      readOnly: true,
      description: "Read a control value in its registered format. Use the exact field path and draftRevision; continue with nextOffset.",
      input: z.strictObject({ ...draftInput, path: nestedPath, offset: z.number().int().min(0).optional() }),
      run: async ({ draftRevision, path, offset = 0 }, signal): Promise<PageActionResult> => {
        const stale = revisionCheck(draftRevision);
        if (stale) return stale;
        const values = draft.readAll?.();
        if (!values) return { status: "unavailable", output: { reason: "draft_target_removed" } };
        try {
          const target = nestedValues(values).result.find((item) => JSON.stringify(item.path) === JSON.stringify(path));
          if (!target?.codec) return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", path } };
          const value = await target.codec.read(target.value, target.context);
          if (signal.aborted) return { status: "unavailable" };
          const changed = revisionCheck(draftRevision);
          if (changed) return changed;
          if (offset > value.length) return { status: "unavailable", output: { reason: "offset_out_of_range", path } };
          let end = Math.min(offset + 2048, value.length);
          const before = value.charCodeAt(end - 1), after = value.charCodeAt(end);
          if (end > offset && before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end--;
          return { status: "ok", output: { path, format: target.codec.format, value: value.slice(offset, end), nextOffset: end < value.length ? end : null } };
        } catch { return { status: "unavailable", output: { reason: "control_value_unavailable", path } }; }
      },
    });
    if (!disabled && !submitting && (composites.length || editableFields.some((field) => codecForField(field)?.write))) actions.setControlValue = definePageAction({
      interfaceOnly: true, effect: "draft", title: "Edit control draft",
      description: "Replace a control value in its registered format using its field path and current draftRevision. This edits the draft without saving. Read back to verify.",
      input: z.strictObject({ ...draftInput, path: nestedPath, value: z.string().max(20000) }),
      run: async ({ draftRevision, path, value }, signal): Promise<PageActionResult> => {
        const stale = revisionCheck(draftRevision);
        if (stale) return stale;
        const blocked = draft.beforeWrite?.();
        if (blocked) return { status: "unavailable", output: { reason: blocked } };
        const values = draft.readAll?.();
        if (!values) return { status: "unavailable", output: { reason: "draft_target_removed" } };
        try {
          const key = JSON.stringify(path);
          const target = nestedValues(values).result.find((item) => JSON.stringify(item.path) === key);
          const parsed = target?.codec?.input?.safeParse(value);
          if (!target?.codec?.write || !parsed?.success) return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", path } };
          const dependency = target.codec.writeDependencyKey?.(target.context);
          const nextValue = await target.codec.write(parsed.data, target.value, target.context);
          if (signal.aborted) return { status: "unavailable" };
          const changed = revisionCheck(draftRevision);
          if (changed) return changed;
          const prevented = draft.beforeWrite?.();
          if (prevented) return { status: "unavailable", output: { reason: prevented } };
          const latest = draft.readAll?.();
          const live = latest && nestedValues(latest).result.find((item) => JSON.stringify(item.path) === key);
          if (!live?.codec || live.codec !== target.codec) return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", path } };
          if (live.codec.writeDependencyKey?.(live.context) !== dependency) {
            return { status: "unavailable", output: { reason: "draft_changed", path } };
          }
          const next = live.write(nextValue);
          const retained = nestedValues(next).result.find((item) => JSON.stringify(item.path) === key);
          if (!retained) return { status: "unavailable", output: { reason: "change_controlling_fields_separately", path } };
          if (retained.codec?.writeDependencyKey?.(retained.context) !== dependency) {
            return { status: "unavailable", output: { reason: "change_controlling_fields_separately", path } };
          }
          if (!sameFormObjectDraftValue(retained.value, nextValue)) {
            return { status: "unavailable", output: { reason: "nested_value_not_retained", path } };
          }
          const root = path[0] as Path<Values>;
          const rootValue = readFormPath(next, root) as PathValue<Values, Path<Values>>;
          const reason = draft.patch([[root, rootValue]]);
          return reason ? { status: "unavailable", output: { reason } } : { status: "ok",
            outcome: sameFormObjectDraftValue(draft.read(root), rootValue) ? "applied_to_draft" : "requested",
            output: { path, format: live.codec.format } };
        } catch { return { status: "unavailable", output: { reason: "control_value_unavailable", path } }; }
      },
    });
    actions.readNestedValues = definePageAction({
      readOnly: true,
      description: "Read visible draft fields across objects, arrays and trees. Paths use zero-based stored indexes; tree descendants include children. Continue with nextOffset. If inactiveGroups is true, open the nested editor and switch groups when available. Use the paths and draftRevision to edit; readNestedFieldValue and readNestedOptions provide additional data.",
      input: z.strictObject({ ...draftInput, offset: z.number().int().min(0).optional() }),
      run: ({ draftRevision, offset = 0 }): PageActionResult => {
        const stale = revisionCheck(draftRevision);
        if (stale) return stale;
        const values = draft.readAll?.();
        if (!values) return { status: "unavailable", output: { reason: "draft_target_removed" } };
        try {
          const { result, truncated, inactiveGroups } = nestedValues(values);
          const entries = result.slice(offset, offset + 20).map(({ path, field, adapter, codec, context, value }): AssistantJsonObject => ({
            path, label: (field.label ?? field.name ?? "").slice(0, 120), type: field.type,
            ...valueSchemaInfo(adapter),
            ...(codec ? { controlValue: controlValueInfo(codec, context) } : {}),
            ...resourcePickerInfo(field),
            ...(codec ? { valueOmitted: "use_readControlValue" } : draftValueInfo(value, adapter)),
          }));
          if (entries.length && JSON.stringify(entries[0]).length + 2 > nestedPageItemsLimit) return { status: "unavailable", output: {
            reason: "nested_value_too_large", nextOffset: offset + 1 < result.length ? offset + 1 : null,
          } };
          const page = takeAgentResultPage(entries, 0, entries.length, nestedPageItemsLimit);
          return { status: "ok", output: { draftRevision, fields: page.items,
            nextOffset: offset + page.items.length < result.length ? offset + page.items.length : null, truncated, inactiveGroups } };
        } catch { return { status: "unavailable", output: { reason: "nested_values_unavailable" } }; }
      },
    });
    actions.readNestedFieldValue = definePageAction({
      readOnly: true,
      description: "Read a supported nested text field in chunks using its exact path and current draftRevision. Continue with nextOffset.",
      input: z.strictObject({ ...draftInput, path: nestedPath, offset: z.number().int().min(0).optional() }),
      run: ({ draftRevision, path, offset = 0 }): PageActionResult => {
        const stale = revisionCheck(draftRevision);
        if (stale) return stale;
        const values = draft.readAll?.();
        if (!values) return { status: "unavailable", output: { reason: "draft_target_removed" } };
        try {
          const target = nestedValues(values).result.find((item) => JSON.stringify(item.path) === JSON.stringify(path));
          const value = target?.adapter && !target.codec ? target.value : undefined;
          if (typeof value !== "string") return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", path } };
          if (offset > value.length) return { status: "unavailable", output: { reason: "offset_out_of_range", path } };
          let end = Math.min(offset + 2048, value.length);
          const before = value.charCodeAt(end - 1), after = value.charCodeAt(end);
          if (end > offset && before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end--;
          return { status: "ok", output: { path, value: value.slice(offset, end), nextOffset: end < value.length ? end : null } };
        } catch { return { status: "unavailable", output: { reason: "nested_values_unavailable" } }; }
      },
    });
    actions.readNestedOptions = definePageAction({
      readOnly: true,
      description: "Read options for a supported nested choice field using its exact path and current draftRevision. Continue with nextOffset.",
      input: z.strictObject({ ...draftInput, path: nestedPath, offset: z.number().int().min(0).optional() }),
      run: ({ draftRevision, path, offset = 0 }): PageActionResult => {
        const stale = revisionCheck(draftRevision);
        if (stale) return stale;
        const values = draft.readAll?.();
        if (!values) return { status: "unavailable", output: { reason: "draft_target_removed" } };
        try {
          const options = nestedValues(values).result.find((item) => JSON.stringify(item.path) === JSON.stringify(path))?.adapter?.options;
          if (!options) return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", path } };
          const page = optionPage(options, offset);
          return { ...page, output: { path, ...page.output } };
        } catch { return { status: "unavailable", output: { reason: "nested_values_unavailable" } }; }
      },
    });
    if (!disabled && !submitting) actions.setNestedValues = definePageAction({
      interfaceOnly: true, effect: "draft", title: "Edit nested form draft",
      description: "Atomically update up to 50 fields returned by readNestedValues. Use the same draftRevision and exact paths. For a writable controlValue include its format and a string value. Modify fields that control visibility or permissions separately. Changes remain in the draft.",
      input: z.strictObject({ ...draftInput, changes: z.array(z.strictObject({
        path: nestedPath, value: z.json(), format: z.string().max(80).optional(),
      })).min(1).max(50) }),
      run: async ({ draftRevision, changes }, signal): Promise<PageActionResult> => {
        const stale = revisionCheck(draftRevision);
        if (stale) return stale;
        const blocked = draft.beforeWrite?.();
        if (blocked) return { status: "unavailable", output: { reason: blocked } };
        const original = draft.readAll?.();
        if (!original) return { status: "unavailable", output: { reason: "draft_target_removed" } };
        const keys = changes.map(({ path }) => JSON.stringify(path));
        if (new Set(keys).size !== keys.length) return { status: "unavailable", output: { reason: "duplicate_field_path" } };
        try {
          const initialTargets = new Map(nestedValues(original).result.map((target) => [JSON.stringify(target.path), target]));
          const unavailable = keys.findIndex((key) => !initialTargets.has(key));
          if (unavailable !== -1) return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", path: changes[unavailable]!.path } };
          let next = original;
          const requested: unknown[] = [];
          const dependencies = new Map<string, string>();
          for (const [index, change] of changes.entries()) {
            const target = nestedValues(next).result.find(({ path }) => JSON.stringify(path) === keys[index]);
            const codec = change.format !== undefined && change.format === target?.codec?.format ? target?.codec : undefined;
            const parsed = change.format === undefined ? target?.adapter?.schema.safeParse(change.value)
              : codec?.input?.safeParse(change.value);
            if (!target || !parsed?.success) return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", path: change.path } };
            let value: unknown = parsed.data;
            if (codec?.write) {
              if (codec.writeDependencyKey) {
                const initial = initialTargets.get(keys[index]!)!;
                const dependency = codec.writeDependencyKey(initial.context);
                if (codec.writeDependencyKey(target.context) !== dependency) return {
                  status: "unavailable", output: { reason: "change_controlling_fields_separately", path: change.path },
                };
                dependencies.set(keys[index]!, dependency);
              }
              try { value = await codec.write(parsed.data as string, target.value, target.context); }
              catch { return { status: "unavailable", output: { reason: "control_value_unavailable", path: change.path, format: codec.format } }; }
              if (signal.aborted) return { status: "unavailable" };
              const changed = revisionCheck(draftRevision);
              if (changed) return changed;
            }
            requested.push(value);
            next = target.write(value);
          }
          const finalValues = new Map(nestedValues(next).result.map((target) => [JSON.stringify(target.path), target]));
          if (keys.some((key) => !finalValues.has(key))) return { status: "unavailable", output: { reason: "change_controlling_fields_separately" } };
          for (const [key, dependency] of dependencies) {
            const target = finalValues.get(key)!;
            if (target.codec?.writeDependencyKey?.(target.context) !== dependency) return {
              status: "unavailable", output: { reason: "change_controlling_fields_separately", path: target.path },
            };
          }
          const lost = keys.findIndex((key, index) => !sameFormObjectDraftValue(finalValues.get(key)?.value, requested[index]));
          if (lost !== -1) return { status: "unavailable", output: { reason: "nested_value_not_retained", path: changes[lost]!.path } };
          const roots = [...new Set(changes.map(({ path }) => path[0] as string))];
          const patches = roots.map((name) => [name as Path<Values>, readFormPath(next, name) as PathValue<Values, Path<Values>>] as [Path<Values>, PathValue<Values, Path<Values>>]);
          const prevented = draft.beforeWrite?.();
          if (prevented) return { status: "unavailable", output: { reason: prevented } };
          const reason = draft.patch(patches);
          return reason ? { status: "unavailable", output: { reason } } : { status: "ok",
            outcome: patches.every(([name, value]) => sameFormObjectDraftValue(draft.read(name), value)) ? "applied_to_draft" : "requested",
            output: { requestedPaths: changes.map(({ path }) => path) } };
        } catch { return { status: "unavailable", output: { reason: "nested_values_unavailable" } }; }
      },
    });
  }
  if (draft && composites.some((entry) => entry?.control.list)) actions.listNestedItems = definePageAction({
    readOnly: true,
    description: "List array items or tree nodes with short previews. Use the current draftRevision and field. Continue with nextOffset as offset, or use a tree parent's itemRef as parentRef. Use itemRef to open an editable item. An itemRefUnavailable marker means the path exceeds the reference limit. A truncated preview contains only the start of a value.",
    input: z.strictObject({ ...draftInput, field: fieldNameInput, parentRef: itemRefInput.optional(), offset: z.number().int().min(0).optional() }),
    run: ({ draftRevision, field: name, parentRef, offset = 0 }): PageActionResult => {
      const stale = revisionCheck(draftRevision);
      if (stale) return stale;
      const target = compositeField(name);
      const prefix = targetPrefix(draftRevision, name);
      const parent = parentRef && readAddress(parentRef, prefix);
      const page = target && (!parentRef || parent) ? target.control.list?.(parent, offset, 15) : undefined;
      if (!target || !page) return { status: "unavailable", output: { reason: "nested_items_unavailable" } };
      const previews = page.items.map(({ address, position, value, editable, childCount }) => {
        const itemRef = prefix + address;
        const canReference = itemRef.length <= itemRefLimit;
        return {
          ...(canReference ? { itemRef } : { itemRefUnavailable: "item_ref_limit" }),
          position, editable: canReference && editable && !disabled && !submitting,
          ...(childCount !== undefined ? { childCount } : {}),
          preview: itemPreview(target.children, value, adapterForField),
        };
      });
      const { items } = takeAgentResultPage(previews, 0, previews.length, formInspectionOutputLimit);
      return { status: "ok", output: {
        field: name, draftRevision, total: page.total,
        nextOffset: offset + items.length < page.total ? offset + items.length : null,
        items,
      } };
    },
  });
  if (draft && !disabled && !submitting && composites.length) actions.openNestedEditor = definePageAction({
    interfaceOnly: true,
    description: "Open a visible composite field's existing editor. Supply itemRef from listNestedItems for arrays and trees. After opening, read the current page to discover the child form and use its draft tools.",
    input: z.strictObject({ ...draftInput, field: fieldNameInput, itemRef: itemRefInput.optional() }),
    run: ({ draftRevision, field: name, itemRef }): PageActionResult => {
      const stale = revisionCheck(draftRevision);
      if (stale) return stale;
      const blocked = draft.beforeWrite?.();
      if (blocked) return { status: "unavailable", output: { reason: blocked } };
      const target = compositeField(name);
      const address = itemRef && readAddress(itemRef, targetPrefix(draftRevision, name));
      if (!target || (target.field.type === "object" ? itemRef !== undefined : !address) || !target.control.open(address)) {
        return { status: "unavailable", output: { reason: "nested_target_unavailable" } };
      }
      return { status: "ok", output: { field: name, ...(itemRef ? { itemRef } : {}) } };
    },
  });
  if (!disabled && !submitting && setActiveGroup && selectableGroups?.length) actions.selectGroup = definePageAction({
    interfaceOnly: true,
    description: "Open an enabled form tab or tag group. The form draft stays in the editor.",
    input: z.strictObject({ group: z.string().min(1).max(256) }),
    run: ({ group }) => {
      if (!selectableGroups.includes(group)) return { status: "unavailable" };
      setActiveGroup(group);
      return { status: "ok", output: { requestedGroup: group } };
    },
  });
  const hasSupportedFields = Boolean(draft && editableFields.some(adapterForField));
  if (draft && hasSupportedFields) actions.readFieldValue = definePageAction({
    readOnly: true,
    description: "Read a supported visible text field's current draft value in chunks. Pass the draftRevision from inspect and continue with nextOffset until it is null.",
    input: z.strictObject({ ...draftInput, field: fieldNameInput, offset: z.number().int().min(0).optional() }),
    run: ({ field, draftRevision, offset = 0 }): PageActionResult => {
      const stale = revisionCheck(draftRevision);
      if (stale) return stale;
      const definition = editableFields.find((candidate) => candidate.name === field);
      if (definition && codecForField(definition)) return { status: "unavailable", output: { reason: "use_readControlValue", field } };
      const value = definition && adapterForField(definition) ? draft.read(field as Path<Values>) : undefined;
      if (typeof value !== "string") return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", field } };
      if (offset > value.length) return { status: "unavailable", output: { reason: "offset_out_of_range", field } };
      let end = Math.min(offset + 2048, value.length);
      const before = value.charCodeAt(end - 1);
      const after = value.charCodeAt(end);
      if (end > offset && before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end--;
      return { status: "ok", output: {
        field, value: value.slice(offset, end), nextOffset: end < value.length ? end : null,
      } };
    },
  });
  if (draft && editableFields.some((field) => (adapterForField(field)?.options?.length ?? 0) > 0)) {
    actions.readOptions = definePageAction({
      readOnly: true,
      description: "Read additional options for a visible choice field. Use draftRevision from inspect, and continue with nextOffset.",
      input: z.strictObject({ field: z.string().max(200), offset: z.number().int().min(0).optional(), draftRevision: draftInput.draftRevision.optional() }),
      run: ({ field, offset = 0, draftRevision }): PageActionResult => {
        if (draftRevision !== undefined) {
          const stale = revisionCheck(draftRevision);
          if (stale) return stale;
        }
        const definition = editableFields.find(({ name }) => name === field);
        const options = definition && adapterForField(definition)?.options;
        return options ? optionPage(options, offset) : { status: "unavailable" };
      },
    });
  }
  if (draft && !disabled && !submitting) {
    if (hasSupportedFields) actions.setValues = definePageAction({
      interfaceOnly: true,
      effect: "draft",
      title: "Edit form draft",
      description: "Set supported fields in the current draft without saving. Set controlling fields separately and inspect again after each change.",
      input: z.strictObject({ ...draftInput, values: z.record(z.string().max(200), z.json()) })
        .refine(({ values }) => Object.keys(values).length > 0 && Object.keys(values).length <= 12),
      output: z.strictObject({ requestedFields: z.array(z.string()) }),
      run: ({ draftRevision, values }): PageActionResult => {
        const stale = revisionCheck(draftRevision);
        if (stale) return stale;
        const blocked = draft.beforeWrite?.();
        if (blocked) return { status: "unavailable", output: { reason: blocked } };
        const changes: [Path<Values>, PathValue<Values, Path<Values>>][] = [];
        for (const [name, value] of Object.entries(values)) {
          const field = editableFields.find((candidate) => candidate.name === name);
          const parsed = field && adapterForField(field)?.schema.safeParse(value);
          if (!parsed?.success) {
            return { status: "unavailable", output: { reason: "invalid_or_unavailable_field", field: name } };
          }
          changes.push([name as Path<Values>, parsed.data as PathValue<Values, Path<Values>>]);
        }
        const reason = draft.patch(changes);
        return reason ? { status: "unavailable", output: { reason } }
          : { status: "ok",
            outcome: changes.every(([name, value]) => sameFormObjectDraftValue(draft.read(name), value)) ? "applied_to_draft" : "requested",
            output: { requestedFields: changes.map(([name]) => name) },
          };
      },
    });
    if (draft.validate) actions.validate = definePageAction({
      interfaceOnly: true,
      description: "Validate this draft without saving. Returns field issues when available.",
      input: z.strictObject(draftInput),
      run: async ({ draftRevision }) => {
        const stale = revisionCheck(draftRevision);
        if (stale) return stale;
        const issues = await draft.validate!();
        return revisionCheck(draftRevision) ?? { status: "ok", output: { valid: issues.length === 0, issues } };
      },
    });
    if (operation && draft.submit) actions[operation.name] = definePageAction({
      effect: "commit",
      description: `${operation.description} Affects: ${operation.affects}. Only execute after the user asks to submit.`,
      input: z.strictObject(draftInput),
      run: ({ draftRevision }, signal) => revisionCheck(draftRevision) ?? draft.submit!(signal),
    });
  }
  return { context, actions };
}

export function useMountedFormAgent<Values extends FieldValues>({
  control, fields, readFields, controls, activeGroup, setActiveGroup, disabled, submitting = false, enabled = true, draft,
}: {
  control: Control<Values>;
  fields: readonly FormFieldSchema<Values>[];
  readFields?: () => readonly FormFieldSchema<Values>[];
  controls?: FormControlRegistry<Values> | FormControlRegistry;
  activeGroup: string | undefined;
  setActiveGroup: (group: string) => void;
  disabled: boolean;
  submitting?: boolean;
  enabled?: boolean;
  draft?: FormDraftAgent<Values>;
}) {
  const { isDirty } = useFormState({ control });
  const compositeControls = useRef<CompositeAgentControls>(new Map()).current;
  const registerDraft = useContext(FormDraftGuardContext);
  const unsaved = useRef(false);
  useLayoutEffect(() => { unsaved.current = isDirty || Boolean(submitting); }, [isDirty, submitting]);
  useLayoutEffect(() => registerDraft?.(() => unsaved.current), [registerDraft]);
  const instance = useComponentAgent("form", () => formAgent({
    fields: readFields?.() ?? fields, draft,
    activeGroup,
    selectableGroups: fields.flatMap((field) =>
      (field.type === "tab-group" || field.type === "tag-group") && !field.disabled
        ? (field.options ?? []).flatMap((option) => option.disabled ? [] : [String(option.value)])
        : [],
    ),
    setActiveGroup,
    dirty: isDirty,
    disabled: disabled || submitting,
    submitting, compositeControls,
    readControlAgentValue: (type, props, field) => {
      const definition = controls?.[type];
      return definition && typeof definition === "object" ? definition.agentValue?.(props, field) : undefined;
    },
    readControlAgentDescription: (type) => {
      const definition = controls?.[type];
      return definition && typeof definition === "object" ? definition.agentDescription : undefined;
    },
    readControlPicker: (type) => {
      const definition = controls?.[type];
      return definition && typeof definition === "object" ? definition.agent : undefined;
    },
    readControlAgentCodec: (type, props, field) => {
      const definition = controls?.[type];
      const codec = definition && typeof definition === "object" ? definition.agentCodec : undefined;
      return typeof codec === "function" ? codec(props, field) : codec;
    },
  }), enabled);
  return { compositeControls, instance };
}
