import { sameTranslationShape } from "../../../common/translation/service.ts";
import { CmsSiteValidationError } from "./errors.ts";

export function validateTranslationCandidate(source: unknown, candidate: unknown) {
  if (!sameTranslationShape(source, candidate)) {
    throw new CmsSiteValidationError("Translation result changed the JSON shape");
  }
}
