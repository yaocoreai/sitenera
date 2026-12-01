import { HttpError } from "../../../../api/http/error.ts";

/** A synthesized storage folder disappears once its files are removed. */
export function isMissingStorageFolder(error: unknown) {
  return error instanceof HttpError && error.status === 404;
}
