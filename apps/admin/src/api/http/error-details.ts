import { HttpError } from "./error";

export type ValidationErrorIssue = Readonly<{
  path: string;
  code: string;
  message: string;
}>;
export type RevisionConflictDetails = Readonly<{
  type: "revision_conflict";
  resource: string;
  expectedRevision: number;
  actualRevision: number;
}>;

export function readValidationErrorIssues(error: unknown): readonly ValidationErrorIssue[] {
  if (!(error instanceof HttpError) || !isRecord(error.details)
    || error.details.type !== "validation" || !Array.isArray(error.details.issues)) return [];
  return error.details.issues.flatMap((issue) => isRecord(issue)
    && Array.isArray(issue.path)
    && issue.path.every((segment) => typeof segment === "string" || Number.isSafeInteger(segment))
    && typeof issue.code === "string"
    && typeof issue.message === "string"
    ? [{ path: formatPath(issue.path as (string | number)[]), code: issue.code, message: issue.message }]
    : []);
}

export function readRevisionConflictDetails(error: unknown): RevisionConflictDetails | undefined {
  if (!(error instanceof HttpError) || !isRecord(error.details)
    || error.details.type !== "revision_conflict"
    || typeof error.details.resource !== "string"
    || !Number.isSafeInteger(error.details.expectedRevision)
    || !Number.isSafeInteger(error.details.actualRevision)) return undefined;
  return error.details as RevisionConflictDetails;
}

export function isRevisionConflict(error: unknown) {
  if (readRevisionConflictDetails(error)) return true;
  return error instanceof HttpError && error.status === 409 && /revision conflict/i.test(error.message);
}

export function isNotFound(error: unknown) {
  return error instanceof HttpError && error.status === 404;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function formatPath(path: readonly (string | number)[]) {
  if (!path.length) return "root";
  return path.map((segment, index) => typeof segment === "number"
    ? `[${segment}]`
    : index === 0 ? segment : `.${segment}`).join("");
}
