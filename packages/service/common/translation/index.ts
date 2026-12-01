export { translationAgent } from "./agent.ts";
export { background, translationJobModules } from "./background.ts";
export { createTranslation } from "./capability.ts";
export { configureTranslationSettings } from "./settings.ts";
export {
  createTranslationService,
  missingTranslationSources,
  normalizeTranslationLocale,
  registerTranslationDocumentProjector,
  registerTranslationFollowUp,
  registerTranslationRecordsChanged,
  registerTranslationRemoval,
  registerTranslationTemplate,
  runTranslationMaintenance,
  TranslationConflictError,
  TranslationValidationError,
} from "./service.ts";
export { translationTables } from "./tables.ts";
export type { TranslationDocumentProjection } from "./service.ts";
export type { TranslationRetryResult } from "./work.ts";
export type {
  Translation,
  TranslationClear,
  TranslationCopy,
  TranslationGroupLocaleChange,
  TranslationGroupProgress,
  TranslationListQuery,
  TranslationLocaleStatus,
  TranslationOrigin,
  TranslationPage,
  TranslationProgress,
  TranslationProgressCounts,
  TranslationRecord,
  TranslationSetGroupLocales,
  TranslationSourceDetail,
  TranslationSourcePage,
  TranslationSourceProgress,
  TranslationSourceQuery,
  TranslationSourceRecord,
  TranslationWrite,
} from "./contracts.ts";
