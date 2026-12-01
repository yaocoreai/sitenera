import type { FieldValues } from 'react-hook-form';

import type { ColumnValueRegistry } from '@admin/common/data/column-value';
import type { FormControlRegistry } from '@admin/common/form/types';

const appFormKey = /^[a-z][a-z0-9-]*$/;

export type AppFormValueTypes = Readonly<{
  names: readonly string[];
}>;

export type AppFormRegistration<T extends AppFormValueTypes = AppFormValueTypes> = Readonly<{
  key: string;
  controls: FormControlRegistry;
  columnValues?: ColumnValueRegistry;
  valueTypes?: T;
}>;

export type AppFormConfig<T extends readonly AppFormRegistration[] = readonly AppFormRegistration[]> = Readonly<{
  controls: FormControlRegistry;
  columnValues: ColumnValueRegistry;
  valueTypeNames: ReadonlySet<string>;
  registrations: T;
}>;

export function defineAppFormRegistration<const T extends AppFormRegistration>(input: T): T {
  if (!appFormKey.test(input.key)) throw new Error(`App form registration ${input.key} is invalid`);
  if (!Object.keys(input.controls).length) throw new Error(`App form registration ${input.key} provides no controls`);
  const names = new Set<string>();
  for (const name of input.valueTypes?.names ?? []) {
    if (!appFormKey.test(name)) throw new Error(`App form value type ${name} is invalid`);
    if (names.has(name)) throw new Error(`App form value type ${name} is listed twice`);
    names.add(name);
  }
  if (input.valueTypes && !names.size) throw new Error(`App form registration ${input.key} provides no value types`);
  return input;
}

export function defineAppForm<const T extends readonly AppFormRegistration[]>(input: {
  registrations: T;
}): AppFormConfig<T> {
  const seen = new Set<string>();
  const valueTypeNames = new Set<string>();
  const controlKeys = new Set<string>();
  const controls: FormControlRegistry = {};
  const columnValues: ColumnValueRegistry = {};
  for (const registration of input.registrations) {
    if (seen.has(registration.key)) throw new Error(`App form registration ${registration.key} is listed twice`);
    seen.add(registration.key);
    const owned = new Set<string>(registration.valueTypes?.names ?? []);
    for (const name of owned) {
      if (valueTypeNames.has(name)) throw new Error(`App form value type ${name} is listed twice`);
      valueTypeNames.add(name);
    }
    for (const key of Object.keys(registration.controls)) owned.add(key);
    for (const [key, control] of Object.entries(registration.controls)) {
      if (!control) continue;
      if (controlKeys.has(key)) throw new Error(`App form control ${key} is registered twice`);
      controls[key] = control;
      controlKeys.add(key);
    }
    for (const [key, renderer] of Object.entries(registration.columnValues ?? {})) {
      if (!renderer) continue;
      if (!owned.has(key)) throw new Error(`App form registration ${registration.key} owns an unknown value type ${key}`);
      if (columnValues[key]) throw new Error(`Column value ${key} is registered twice`);
      columnValues[key] = renderer;
    }
  }
  return { controls, columnValues, valueTypeNames, registrations: input.registrations };
}

export function mergeFormControlLayers<TValues extends FieldValues>(
  base: FormControlRegistry<TValues>,
  layers: readonly FormControlRegistry[],
  controls?: FormControlRegistry<TValues>,
): FormControlRegistry<TValues> {
  const merged: FormControlRegistry<TValues> = { ...base };
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    Object.assign(merged, layers[index]);
  }
  if (controls) Object.assign(merged, controls);
  return merged;
}
