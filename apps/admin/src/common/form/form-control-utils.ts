import type { CSSProperties } from 'react';
import { set, type FieldValues, type Path } from 'react-hook-form';

import { normalizeFormFieldPath, readFormPath } from '@admin/common/form/form-path';
import { hasFormDraftListStructureChange, mergeChangedFormDraftValue, resolveFormDraftPath, sameFormObjectDraftValue, type FormDraftConflictPolicy } from '@admin/common/form/form-draft-merge';
import {
  formConditionOperators,
  type AppFormGridCount,
  type FormGroupControllerFieldSchema,
  type FormGroupControllerFieldType,
  type AppFormLayout,
  type AppFormLayoutBreakpoint,
  type AppFormResponsiveValue,
  type FormFieldGroupConfig,
  type FormFieldSchema,
  type FormConditionGroup,
  type FormConditionOperator,
  type FormConditionRule,
  type FormVisibilityCondition,
} from '@admin/common/form/types';
import { msg } from "@admin/common/i18n";

const appFormBreakpoints: AppFormLayoutBreakpoint[] = ['base', 'sm', 'md', 'lg', 'xl', '2xl'];

type ResolvedResponsiveGridValue = Record<AppFormLayoutBreakpoint, AppFormGridCount>;

export function getStringProp(props: Record<string, unknown> | undefined, key: string) {
  const value = props?.[key];
  return typeof value === 'string' ? value : undefined;
}

export function getNumberProp(props: Record<string, unknown> | undefined, key: string) {
  const value = props?.[key];
  return typeof value === 'number' ? value : undefined;
}

export function getBooleanProp(props: Record<string, unknown> | undefined, key: string) {
  const value = props?.[key];
  return typeof value === 'boolean' ? value : undefined;
}

function isGroupControllerFieldType(type: string): type is FormGroupControllerFieldType {
  return type === 'tab-group' || type === 'step-group' || type === 'tag-group';
}

export function normalizeFieldGroups(group: FormFieldGroupConfig | undefined): string[] {
  if (!group) {
    return [];
  }

  if (typeof group === 'string') {
    return [group];
  }

  return group;
}

export function getDefaultActiveGroup<TValues extends FieldValues>(
  fields: FormFieldSchema<TValues>[],
) {
  const controllerField = getGroupControllerField(fields);
  return controllerField?.defaultValue ?? controllerField?.options?.[0]?.value;
}

export function resolveActiveGroup<TValues extends FieldValues>(
  fields: FormFieldSchema<TValues>[],
  current?: string,
) {
  const defaultGroup = getDefaultActiveGroup(fields);
  if (!current) return defaultGroup;

  const options = getGroupControllerField(fields)?.options ?? [];
  if (options.some((option) => option.value === current)) return current;

  return defaultGroup;
}

function getGroupControllerField<TValues extends FieldValues>(
  fields: FormFieldSchema<TValues>[],
) {
  const controllerFields = fields.filter((fieldSchema) =>
    isGroupControllerFieldType(fieldSchema.type),
  ) as FormGroupControllerFieldSchema<TValues>[];

  if (controllerFields.length === 0) {
    return undefined;
  }

  if (controllerFields.length > 1) {
    throw new Error(msg('A form can declare only one group controller field'));
  }

  return controllerFields[0];
}

export function matchConfiguredGroup(
  activeGroup: string | undefined,
  group?: FormFieldGroupConfig,
) {
  const groups = normalizeFieldGroups(group);

  if (groups.length === 0) {
    return true;
  }

  return activeGroup != null && groups.includes(activeGroup);
}

export function matchFieldGroup<TValues extends FieldValues>(
  activeGroup: string | undefined,
  fieldSchema: FormFieldSchema<TValues>,
) {
  if (isGroupControllerFieldType(fieldSchema.type)) {
    return true;
  }

  return matchConfiguredGroup(activeGroup, fieldSchema.group);
}

export function hasGroupController<TValues extends FieldValues>(
  fields: readonly FormFieldSchema<TValues>[],
) {
  return fields.some((fieldSchema) => isGroupControllerFieldType(fieldSchema.type));
}

function cloneFormRecord<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return { ...(value as object) } as T;
  }
}

const missingFormValue = Symbol('missing form value');
export type RelocatedGroupPaths = Map<string, Set<string>>;

export function getDeclaredFormValuePaths<TValues extends FieldValues>(fields: readonly FormFieldSchema<TValues>[]) {
  const paths = new Set<string>();
  for (const field of fields) {
    if (!isGroupControllerFieldType(field.type) && 'name' in field && typeof field.name === 'string' && field.name) {
      paths.add(normalizeFormFieldPath(field.name));
    }
  }
  return paths;
}

function readGroupedValue(current: FieldValues, baseline: FieldValues, path: string) {
  const parts = path.split('.');
  let value: unknown = current;
  let previous: unknown = baseline;
  for (const [index, part] of parts.entries()) {
    value = readFormPath(value, part, missingFormValue);
    if (value === missingFormValue) return undefined;
    previous = readFormPath(previous, part, missingFormValue);
    if (index === parts.length - 1 || !previous || typeof previous !== 'object') continue;
    const changedParent = Array.isArray(previous)
      ? !Array.isArray(value) || hasFormDraftListStructureChange(previous, value)
      : !value || typeof value !== 'object' || Array.isArray(value);
    if (changedParent) return { path: parts.slice(0, index + 1).join('.'), value, previous };
  }
  return { path, value, previous };
}

function groupPathIsCovered(path: string, applied: ReadonlySet<string>) {
  let ancestor = path;
  while (ancestor) {
    if (applied.has(ancestor)) return true;
    const separator = ancestor.lastIndexOf('.');
    if (separator < 0) break;
    ancestor = ancestor.slice(0, separator);
  }
  return false;
}

/** Keeps edits that differ from the last committed snapshot when new defaults arrive. */
export function preserveUnsavedGroupValues<TValues extends FieldValues>(
  nextDefaults: TValues,
  live: TValues,
  previousBaseline: TValues,
  fields: readonly FormFieldSchema<TValues>[],
  relocatedPaths?: RelocatedGroupPaths,
  conflictPolicy: FormDraftConflictPolicy = 'draft',
): TValues {
  if (!hasGroupController(fields)) return nextDefaults;
  const merged = cloneFormRecord(nextDefaults);
  const declared = getDeclaredFormValuePaths(fields);
  const previousRelocations = new Map(relocatedPaths);
  const paths = new Set([...declared, ...previousRelocations.keys()]);
  const edits = [...paths].flatMap((path) => {
    const edit = readGroupedValue(live, previousBaseline, path);
    if (!edit || sameFormObjectDraftValue(edit.value, edit.previous)) return [];
    const target = resolveFormDraftPath(previousBaseline, nextDefaults, edit.path);
    return target === undefined ? [] : [{ path, edit, target }];
  }).sort((left, right) => left.target.length - right.target.length);
  const applied = new Set<string>();
  relocatedPaths?.clear();
  for (const { path, edit, target } of edits) {
    const incoming = readFormPath(nextDefaults, target, missingFormValue);
    if (!groupPathIsCovered(target, applied)) {
      const value = mergeChangedFormDraftValue(incoming, edit.previous, edit.value, conflictPolicy);
      if (!Object.is(value, incoming)) set(merged, target, value);
      applied.add(target);
    }
    if (!relocatedPaths || sameFormObjectDraftValue(incoming, readFormPath(merged, target, missingFormValue))) continue;
    const owners = new Set(relocatedPaths.get(target));
    for (const owner of previousRelocations.get(path) ?? []) owners.add(owner);
    if (declared.has(path) && target !== edit.path) owners.add(path);
    owners.delete(target);
    if (owners.size) relocatedPaths.set(target, owners);
  }
  return merged;
}

export function submittedGroupValues<TValues extends FieldValues>(
  fields: readonly FormFieldSchema<TValues>[],
  baseline: TValues,
  current: TValues,
  relocatedPaths?: ReadonlyMap<string, ReadonlySet<string>>,
): TValues {
  if (!hasGroupController(fields)) return current;
  const submitted = { ...baseline };
  const copied = new WeakSet<object>();
  for (const path of new Set([...getDeclaredFormValuePaths(fields), ...(relocatedPaths?.keys() ?? [])])) {
    const edit = readGroupedValue(current, baseline, path);
    if (!edit || Object.is(readFormPath(submitted, edit.path, missingFormValue), edit.value)) continue;

    let parent: object = submitted;
    for (const part of edit.path.split('.').slice(0, -1)) {
      const branch = readFormPath(parent, part);
      if (!branch || typeof branch !== 'object') break;
      if (copied.has(branch)) {
        parent = branch;
        continue;
      }
      const copy = Array.isArray(branch) ? branch.slice() : { ...branch };
      set(parent, part, copy);
      copied.add(copy);
      parent = copy;
    }
    set(submitted, edit.path, edit.value);
  }
  return submitted;
}

export function discardSavedGroupPaths(paths: RelocatedGroupPaths, saved: FieldValues, current: FieldValues) {
  for (const path of paths.keys()) {
    if (sameFormObjectDraftValue(readFormPath(saved, path, missingFormValue), readFormPath(current, path, missingFormValue))) {
      paths.delete(path);
    }
  }
}

export function getActiveGroupFieldPaths<TValues extends FieldValues>(
  fields: FormFieldSchema<TValues>[],
  activeGroup: string | undefined,
  values: TValues,
  options?: Readonly<{ visibleOnly?: boolean }>,
) {
  if (!hasGroupController(fields)) return undefined;
  const paths: Path<TValues>[] = [];
  for (const fieldSchema of fields) {
    if (isGroupControllerFieldType(fieldSchema.type)) continue;
    if (!matchFieldGroup(activeGroup, fieldSchema)) continue;
    if (options?.visibleOnly && !matchVisibilityCondition(values, fieldSchema.visibleWhen)) continue;
    if ('name' in fieldSchema && typeof fieldSchema.name === 'string' && fieldSchema.name) {
      paths.push(fieldSchema.name);
    }
  }
  return paths;
}

export function getGroupValidationPaths<TValues extends FieldValues>(
  visiblePaths: readonly Path<TValues>[] | undefined,
  current: TValues,
  baseline: TValues,
  relocations: RelocatedGroupPaths,
): Path<TValues>[] | undefined {
  if (!visiblePaths) return undefined;
  const visibleOwners = new Set(visiblePaths.map(normalizeFormFieldPath));
  const paths = new Set(visibleOwners);
  for (const [target, owners] of relocations) {
    if ([...owners].some((owner) => visibleOwners.has(owner))) paths.add(target);
  }
  for (const path of [...paths]) {
    const edit = readGroupedValue(current, baseline, path);
    if (edit) paths.add(edit.path);
  }
  return [...paths] as Path<TValues>[];
}

export function resolveResponsiveGridValue(
  value: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount> | undefined,
  fallback: AppFormGridCount,
): ResolvedResponsiveGridValue {
  if (typeof value === 'number') {
    return {
      base: value,
      sm: value,
      md: value,
      lg: value,
      xl: value,
      '2xl': value,
    };
  }

  const source = value ?? {};
  let current = source.base ?? fallback;

  return appFormBreakpoints.reduce<ResolvedResponsiveGridValue>((result, breakpoint) => {
    if (breakpoint === 'base') {
      result.base = current;
      return result;
    }

    current = source[breakpoint] ?? current;
    result[breakpoint] = current;
    return result;
  }, {
    base: current,
    sm: current,
    md: current,
    lg: current,
    xl: current,
    '2xl': current,
  });
}

export function getResolvedLayoutColumns(layout?: AppFormLayout) {
  return resolveResponsiveGridValue(layout?.columns, 2);
}

function clampGridValue(value: AppFormGridCount, max: AppFormGridCount): AppFormGridCount {
  return Math.min(value, max) as AppFormGridCount;
}

export function getResolvedFieldSpan(
  columnSpan: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount> | undefined,
  layout?: AppFormLayout,
) {
  const resolvedColumns = getResolvedLayoutColumns(layout);
  const requestedSpan = resolveResponsiveGridValue(columnSpan, 1);

  return appFormBreakpoints.reduce<ResolvedResponsiveGridValue>((result, breakpoint) => {
    result[breakpoint] = clampGridValue(requestedSpan[breakpoint], resolvedColumns[breakpoint]);
    return result;
  }, {
    base: 1,
    sm: 1,
    md: 1,
    lg: 1,
    xl: 1,
    '2xl': 1,
  });
}

function createResponsiveCssVariables(
  prefix: string,
  values: ResolvedResponsiveGridValue,
): CSSProperties {
  return {
    [`--${prefix}`]: values.base,
    [`--${prefix}-sm`]: values.sm,
    [`--${prefix}-md`]: values.md,
    [`--${prefix}-lg`]: values.lg,
    [`--${prefix}-xl`]: values.xl,
    [`--${prefix}-2xl`]: values['2xl'],
  } as CSSProperties;
}

export function getFormGridStyle(layout?: AppFormLayout) {
  return createResponsiveCssVariables('app-form-columns', getResolvedLayoutColumns(layout));
}

export function getFieldSpanStyle(
  columnSpan: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount> | undefined,
  layout?: AppFormLayout,
) {
  return createResponsiveCssVariables('app-form-field-span', getResolvedFieldSpan(columnSpan, layout));
}

function toGridCount(value: number): AppFormGridCount {
  return Math.min(6, Math.max(1, Math.trunc(value))) as AppFormGridCount;
}

export function fitFormFieldLayout(layout: AppFormLayout | undefined, fieldCount: number): {
  columns: Record<AppFormLayoutBreakpoint, AppFormGridCount>;
} {
  const configured = getResolvedLayoutColumns(layout);
  if (fieldCount <= 0) {
    return { columns: configured };
  }

  const columns = {} as Record<AppFormLayoutBreakpoint, AppFormGridCount>;
  for (const breakpoint of appFormBreakpoints) {
    const maxColumns = configured[breakpoint];
    columns[breakpoint] = fieldCount <= maxColumns ? toGridCount(fieldCount) : maxColumns;
  }

  return { columns };
}

function isEmptyValue(value: unknown): boolean {
  if (value == null) {
    return true;
  }

  if (typeof value === 'string') {
    return value.trim().length === 0;
  }

  if (Array.isArray(value)) {
    return value.length === 0;
  }

  return false;
}

function isConditionGroup<TValues extends FieldValues>(
  condition: FormVisibilityCondition<TValues>,
): condition is FormConditionGroup<TValues> {
  return 'all' in condition || 'any' in condition;
}

const formConditionMatches = {
  equals: (current: unknown, expected: unknown) => current === expected,
  notEquals: (current: unknown, expected: unknown) => current !== expected,
  in: (current: unknown, expected: unknown) => Array.isArray(expected) && expected.includes(current),
  notIn: (current: unknown, expected: unknown) => Array.isArray(expected) && !expected.includes(current),
  includes: (current: unknown, expected: unknown) => Array.isArray(current)
    ? current.includes(expected)
    : typeof current === "string" && typeof expected === "string"
      ? current.includes(expected)
      : false,
  notIncludes: (current: unknown, expected: unknown) => Array.isArray(current)
    ? !current.includes(expected)
    : typeof current === "string" && typeof expected === "string"
      ? !current.includes(expected)
      : true,
  truthy: (current: unknown) => Boolean(current),
  falsy: (current: unknown) => !current,
  empty: (current: unknown) => isEmptyValue(current),
  notEmpty: (current: unknown) => !isEmptyValue(current),
} satisfies Record<FormConditionOperator, (current: unknown, expected: unknown) => boolean>;

function matchConditionRule<TValues extends FieldValues>(
  values: TValues,
  rule: FormConditionRule<TValues>,
): boolean {
  const currentValue = readFormPath(values, rule.field);
  const operator = rule.operator ?? "equals";
  return (formConditionOperators as readonly string[]).includes(operator)
    ? formConditionMatches[operator as FormConditionOperator](currentValue, rule.value)
    : false;
}

export function matchVisibilityCondition<TValues extends FieldValues>(
  values: TValues,
  condition?: FormVisibilityCondition<TValues> | ((values: TValues) => boolean),
): boolean {
  if (!condition) {
    return true;
  }

  if (typeof condition === 'function') {
    return condition(values);
  }

  if (isConditionGroup(condition)) {
    const allMatched = condition.all?.every((item) => matchVisibilityCondition(values, item)) ?? true;
    const anyMatched = condition.any?.length
      ? condition.any.some((item) => matchVisibilityCondition(values, item))
      : true;

    return allMatched && anyMatched;
  }

  return matchConditionRule(values, condition);
}

export function visibilityWatchFields<TValues extends FieldValues>(
  conditions: readonly (FormVisibilityCondition<TValues> | ((values: TValues) => boolean) | undefined)[],
): readonly string[] | undefined {
  const names = new Set<string>();
  for (const condition of conditions) {
    if (!collectVisibilityFields(condition, names)) return undefined;
  }
  return [...names];
}

export function visibilityFieldChanged(changedName: string | undefined, fields: readonly string[] | undefined) {
  if (!fields || !changedName) return true;
  return fields.some((field) => changedName === field || changedName.startsWith(`${field}.`) || field.startsWith(`${changedName}.`));
}

function collectVisibilityFields<TValues extends FieldValues>(
  condition: FormVisibilityCondition<TValues> | ((values: TValues) => boolean) | undefined,
  names: Set<string>,
): boolean {
  if (!condition) return true;
  if (typeof condition === "function") return false;
  if (isConditionGroup(condition)) {
    for (const item of condition.all ?? []) {
      if (!collectVisibilityFields(item, names)) return false;
    }
    for (const item of condition.any ?? []) {
      if (!collectVisibilityFields(item, names)) return false;
    }
    return true;
  }
  if (condition.field) names.add(normalizeFormFieldPath(condition.field));
  return true;
}
