import type { FieldError, FieldErrors, FieldValues } from 'react-hook-form';

import { normalizeFormFieldPath, readFormPath } from '@admin/common/form/form-path';

export function validationPathsOverlap(left: readonly string[], right: readonly string[]) {
  return left.length === 0 || right.length === 0 || left.some((path) => right.some((other) =>
    path === other || path.startsWith(`${other}.`) || other.startsWith(`${path}.`)));
}

export function resolverValidationPaths(requested: readonly string[], declared: Iterable<string> = []) {
  const paths = requested.map(normalizeFormFieldPath);
  const included = new Set(paths);
  for (const field of declared) {
    if (paths.some((parent) => field.startsWith(`${parent}.`))) included.add(field);
  }
  const ordered = new Set<string>();
  for (const path of included) {
    let end = path.indexOf('.');
    while (end > 0) {
      const parent = path.slice(0, end);
      if (included.has(parent)) ordered.add(parent);
      end = path.indexOf('.', end + 1);
    }
    ordered.add(path);
  }
  return [...ordered];
}

export function snapshotResolverErrors<TValues extends FieldValues>(errors: FieldErrors<TValues>, paths: readonly string[]) {
  const snapshot = { ...errors };
  for (const path of paths) {
    let live: unknown = errors;
    let copy = snapshot as Record<string, unknown>;
    for (const part of path.split('.')) {
      const branch = readFormPath(live, part);
      if (!branch || typeof branch !== 'object') break;
      if (copy[part] === branch) copy[part] = Array.isArray(branch) ? Object.assign(branch.slice(), branch) : { ...branch };
      live = branch;
      copy = copy[part] as Record<string, unknown>;
    }
  }
  return snapshot;
}

function asFieldError(value: unknown): FieldError | undefined {
  if (typeof readFormPath(value, 'type') === 'string') return value as FieldError;
  return undefined;
}

export function findResolverAncestorError(errors: unknown, paths: readonly string[]) {
  for (const path of paths) {
    let ancestor = normalizeFormFieldPath(path);
    for (let end = ancestor.lastIndexOf('.'); end > 0; end = ancestor.lastIndexOf('.')) {
      const child = ancestor.slice(end + 1);
      ancestor = ancestor.slice(0, end);
      const branch = readFormPath(errors, ancestor);
      const error = asFieldError(branch) ?? (/^(0|[1-9]\d*)$/.test(child)
        ? asFieldError(readFormPath(branch, 'root'))
        : undefined);
      if (error) return error;
    }
  }
  return undefined;
}

export function formRootErrorMessage(root: unknown) {
  if (!root || typeof root !== 'object') return undefined;
  const direct = readFormPath(root, 'message');
  if (typeof direct === 'string' && direct) return direct;
  for (const value of Object.values(root)) {
    const message = readFormPath(value, 'message');
    if (typeof message === 'string' && message) return message;
  }
  return undefined;
}
