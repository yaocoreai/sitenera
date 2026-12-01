import { OperationJournalContext, operationFailure, type OperationControl, type OperationIssue, type OperationResult } from "../agent/operations.ts";
import { AgentModalRootContext, type PanelCloseBlock } from "../agent/modal.ts";
import type { AssistantJson } from "../../api/modules/ai.ts";
import { createFormDraftRevision, FormAgentInstanceContext, ParentFormAgentContext, useMountedFormAgent, type FormDraftAgent } from "./agent";
import { CompositeAgentContext } from "./composite-agent";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { FormProvider, set, useForm, useFormState } from 'react-hook-form';
import type { FieldErrors, FieldValues, Path, Resolver, UseFormReturn } from 'react-hook-form';

import { CompositeSheetProvider } from '@admin/common/form/composite-sheet-provider';
import { sameFormObjectDraftValue } from '@admin/common/form/form-draft-merge';
import { normalizeFormFieldPath } from '@admin/common/form/form-path';
import { findResolverAncestorError, formRootErrorMessage, resolverValidationPaths, snapshotResolverErrors, validationPathsOverlap } from '@admin/common/form/form-validation';
import { subscribeToFormChanges, subscribeToFormValueChanges, useTrackedFormValues } from '@admin/common/form/form-value-subscription';
import { FormActions } from '@admin/common/form/form-actions';
import {
  discardSavedGroupPaths,
  fitFormFieldLayout,
  getActiveGroupFieldPaths,
  getDeclaredFormValuePaths,
  getFormGridStyle,
  getGroupValidationPaths,
  hasGroupController,
  preserveUnsavedGroupValues,
  submittedGroupValues,
  getDefaultActiveGroup,
  getResolvedLayoutColumns,
  matchConfiguredGroup,
  matchFieldGroup,
  matchVisibilityCondition,
  resolveActiveGroup,
  visibilityFieldChanged,
  visibilityWatchFields,
  type RelocatedGroupPaths,
} from '@admin/common/form/form-control-utils';
import { FormFieldActionFactoryProvider } from '@admin/common/form/field-chrome-context';
import { FormGroupProvider } from '@admin/common/form/form-group-context';
import { FormFieldRenderer } from '@admin/common/form/form-field-renderer';
import { requestAppForm } from '@admin/common/form/app-form-load';
import { useAppFormPublication, useResolvedFormControls } from '@admin/common/form/registry-context';
import { FormSizeProvider, formSizeSmClass, useFormSize } from '@admin/common/form/form-size';
import type {
  AppFormProps,
  AppFormValidationIssue,
  FormControlRegistry,
  FormValidationErrorResult,
  FormValidationResult,
  FormValidationSuccessResult,
} from '@admin/common/form/types';
import { FieldError } from '@admin/common/ui/field';
import { cn } from '@admin/common/utils/style';
import { msg } from "@admin/common/i18n";

type ZodResolverSchema = Parameters<typeof zodResolver>[0];

type PendingGroupedSave<TValues extends FieldValues> = {
  confirmed: TValues;
  confirmedPaths: RelocatedGroupPaths;
  draftWithoutLaterEdits: TValues;
  draftPaths: RelocatedGroupPaths;
};

function cloneFormValues<TValues extends FieldValues>(values: TValues) {
  try {
    return structuredClone(values);
  } catch {
    return { ...values };
  }
}

function FormRootError() {
  const { errors } = useFormState({ name: 'root' });
  const message = formRootErrorMessage(errors.root);
  if (!message) return null;
  return (
    <div className='rounded-md border border-destructive/25 bg-destructive/5 px-4 py-3'>
      <FieldError>{message}</FieldError>
    </div>
  );
}

const formFieldsGridClassName = cn(
  'grid',
  '[grid-template-columns:repeat(var(--app-form-columns),minmax(0,1fr))]',
  'sm:[grid-template-columns:repeat(var(--app-form-columns-sm,var(--app-form-columns)),minmax(0,1fr))]',
  'md:[grid-template-columns:repeat(var(--app-form-columns-md,var(--app-form-columns-sm,var(--app-form-columns))),minmax(0,1fr))]',
  'lg:[grid-template-columns:repeat(var(--app-form-columns-lg,var(--app-form-columns-md,var(--app-form-columns-sm,var(--app-form-columns)))),minmax(0,1fr))]',
  'xl:[grid-template-columns:repeat(var(--app-form-columns-xl,var(--app-form-columns-lg,var(--app-form-columns-md,var(--app-form-columns-sm,var(--app-form-columns))))),minmax(0,1fr))]',
  '2xl:[grid-template-columns:repeat(var(--app-form-columns-2xl,var(--app-form-columns-xl,var(--app-form-columns-lg,var(--app-form-columns-md,var(--app-form-columns-sm,var(--app-form-columns)))))),minmax(0,1fr))]',
);

const formFieldsFillClassName = cn(
  'flex min-w-0 flex-wrap',
  '[&>*]:min-w-0',
  '[&>*]:flex-[1_1_calc((100%-(var(--app-form-columns)-1)*var(--app-form-gap))/var(--app-form-columns))]',
  'sm:[&>*]:flex-[1_1_calc((100%-(var(--app-form-columns-sm)-1)*var(--app-form-gap))/var(--app-form-columns-sm))]',
  'md:[&>*]:flex-[1_1_calc((100%-(var(--app-form-columns-md)-1)*var(--app-form-gap))/var(--app-form-columns-md))]',
  'lg:[&>*]:flex-[1_1_calc((100%-(var(--app-form-columns-lg)-1)*var(--app-form-gap))/var(--app-form-columns-lg))]',
  'xl:[&>*]:flex-[1_1_calc((100%-(var(--app-form-columns-xl)-1)*var(--app-form-gap))/var(--app-form-columns-xl))]',
  '2xl:[&>*]:flex-[1_1_calc((100%-(var(--app-form-columns-2xl)-1)*var(--app-form-gap))/var(--app-form-columns-2xl))]',
);

const maxWidthClassMap = {
  sm: 'max-w-xl',
  md: 'max-w-2xl',
  lg: 'max-w-3xl',
  xl: 'max-w-4xl',
  '2xl': 'max-w-5xl',
  '3xl': 'max-w-6xl',
  '4xl': 'max-w-7xl',
  full: 'max-w-none',
} as const;

export function AppForm<TValues extends FieldValues>({
  schema,
  resolver,
  defaultValues,
  fields,
  controls,
  layout,
  actions,
  disabled = false,
  agent,
  onSubmit,
  onSubmitError,
  onReset,
  onValidate,
  onValuesChange,
  renderFieldActionBefore,
  renderFieldAction,
  className,
  fieldsClassName,
  actionsClassName = 'pt-2',
  actionsLayout = 'row',
  id,
  size: sizeProp,
}: AppFormProps<TValues>) {
  requestAppForm();
  const publication = useAppFormPublication();
  const resolvedControls = useResolvedFormControls(controls);
  const inheritedSize = useFormSize();
  const size = sizeProp ?? inheritedSize;
  const journal = useContext(OperationJournalContext);
  const latestAgent = useRef(agent);
  const latestDisabled = useRef(disabled);
  useLayoutEffect(() => {
    latestAgent.current = agent;
    latestDisabled.current = disabled;
  }, [agent, disabled]);
  const onValuesChangeRef = useRef(onValuesChange);
  const customValidationPathsRef = useRef<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeGroup, setActiveGroup] = useState<string | undefined>(() => getDefaultActiveGroup(fields));
  const align = layout?.align ?? 'start';
  const resolvedColumns = getResolvedLayoutColumns(layout);
  const maxConfiguredColumns = Math.max(...Object.values(resolvedColumns));
  const maxWidth =
    layout?.maxWidth ??
    (align === 'center'
      ? maxConfiguredColumns === 1
        ? '2xl'
        : maxConfiguredColumns === 2
          ? '4xl'
          : 'full'
      : 'full');
  const computedFormClassName = cn(
    'grid w-full',
    size === 'sm' ? 'gap-4' : 'gap-5',
    align === 'center' && 'mx-auto',
    maxWidthClassMap[maxWidth],
    size === 'sm' && formSizeSmClass,
  );
  const fieldsGapClassName = size === 'sm' ? 'gap-4' : 'gap-5';

  useEffect(() => {
    onValuesChangeRef.current = onValuesChange;
  }, [onValuesChange]);

  const formResolver = useMemo(() =>
    resolver ??
    (schema
      ? (zodResolver(schema as unknown as ZodResolverSchema) as unknown as Resolver<TValues>)
      : undefined), [resolver, schema]);

  const resolverRunRef = useRef<{ paths: readonly string[]; stale: boolean; values: TValues; errorsIfStale: () => FieldErrors<TValues> | undefined } | null>(null);
  const liveTriggerRef = useRef<{ paths: readonly string[]; stale: boolean } | null>(null);
  const grouped = useMemo(() => hasGroupController(fields), [fields]);
  const declaredPaths = useMemo(() => getDeclaredFormValuePaths(fields), [fields]);
  const declaredPathsRef = useRef(declaredPaths);
  declaredPathsRef.current = declaredPaths;
  const relocatedGroupPathsRef = useRef<RelocatedGroupPaths>(new Map());
  const liveValueRevisionRef = useRef(0);
  const [readAgentRevision] = useState(createFormDraftRevision);
  const activeResolverRunsRef = useRef(new Set<{ paths: readonly string[]; submitValues?: TValues; superseded: boolean }>());
  const hasResolver = Boolean(formResolver);
  const rawMethods: UseFormReturn<TValues> = useForm<TValues>({
    resolver: formResolver && (async (liveValues, context, options) => {
      const run = resolverRunRef.current;
      resolverRunRef.current = null;
      const caller = liveTriggerRef.current;
      liveTriggerRef.current = null;
      const request = run ?? caller;
      const paths = request?.paths ?? (options.names ?? []).map(normalizeFormFieldPath);
      const values = run?.values ?? liveValues;
      const activeRuns = activeResolverRunsRef.current;
      for (const previous of activeRuns) {
        if (!validationPathsOverlap(previous.paths, paths)) continue;
        if (!previous.submitValues || (request && sameFormObjectDraftValue(previous.submitValues, values))) previous.superseded = true;
      }
      const activeRun = { paths, submitValues: run?.values, superseded: false };
      activeRuns.add(activeRun);
      const liveRevision = liveValueRevisionRef.current;
      let result: Awaited<ReturnType<Resolver<TValues>>>;
      try {
        result = await formResolver(values, context, options);
      } catch (error) {
        const root = { type: 'validate', message: error instanceof Error ? error.message : msg('Custom form validation failed') };
        const errors = { root } as FieldErrors<TValues>;
        const names: readonly string[] = options.names ?? [];
        const [firstPath] = names;
        if (firstPath && !names.includes('root')) set(errors, firstPath, root);
        result = { values: {}, errors };
      } finally {
        activeRuns.delete(activeRun);
      }
      const currentErrors = activeRun.superseded || (!run && liveRevision !== liveValueRevisionRef.current)
        ? rawMethods.control._formState.errors
        : run?.errorsIfStale();
      if (currentErrors) {
        if (request) request.stale = true;
        return { values: {}, errors: snapshotResolverErrors(currentErrors, paths) };
      }

      const errors = result.errors as FieldErrors<TValues> & { '': FieldErrors<TValues>['root'] };
      const ancestorError = run?.paths.length && !errors.root && !errors['']
        ? findResolverAncestorError(errors, options.names ?? [])
        : undefined;
      const rootMessage = formRootErrorMessage(errors.root);
      const namedRoot = rootMessage && !errors.root?.message ? { ...errors.root, message: rootMessage } : undefined;
      if (!errors[''] && !ancestorError && !namedRoot) return result;
      const { '': formError, ...fieldErrors } = errors;
      return { values: {}, errors: { ...fieldErrors, root: namedRoot ?? fieldErrors.root ?? formError ?? ancestorError } as FieldErrors<TValues> };
    }),
    defaultValues,
    mode: 'onBlur',
  });
  const methods = useMemo<UseFormReturn<TValues>>(() => {
    if (!hasResolver) return rawMethods;
    return {
      ...rawMethods,
      get formState() { return rawMethods.formState; },
      async trigger(name, options) {
        const revision = liveValueRevisionRef.current;
        let validation: Promise<boolean>;
        const paths = name === undefined ? undefined : resolverValidationPaths(
          typeof name === 'string' ? [name] : name,
          new Set([...declaredPathsRef.current, ...relocatedGroupPathsRef.current.keys()]),
        ) as Path<TValues>[];
        const target = typeof name === 'string' && paths?.length === 1 ? paths[0] : paths;
        const request = { paths: paths ?? [], stale: false };
        liveTriggerRef.current = request;
        try {
          validation = rawMethods.trigger(target, options);
        } finally {
          liveTriggerRef.current = null;
        }
        return (await validation) && !request.stale && revision === liveValueRevisionRef.current;
      },
    };
  }, [hasResolver, rawMethods]);
  const visibilityFields = useMemo(
    () => visibilityWatchFields([
      ...fields.map((field) => field.visibleWhen),
      ...(actions ?? []).map((action) => action.visibleWhen),
    ]),
    [actions, fields],
  );
  const tracksVisibility = visibilityFields === undefined || visibilityFields.length > 0;
  const values = useTrackedFormValues(methods, tracksVisibility, (name) => visibilityFieldChanged(name, visibilityFields));

  const isFormDisabled = disabled || isSubmitting;
  const appliedDefaultsRef = useRef<TValues | null>(null);
  const committedValuesRef = useRef<TValues | null>(null);
  const submitLockRef = useRef(false);
  const pendingGroupedSaveRef = useRef<PendingGroupedSave<TValues> | null>(null);
  const registerCloseGuard = useContext(AgentModalRootContext)?.registerCloseGuard;
  const formCloseBlock = useRef<() => PanelCloseBlock | undefined>(() => undefined);
  useLayoutEffect(() => {
    formCloseBlock.current = () => {
      if (submitLockRef.current) return "form_busy";
      const baseline = committedValuesRef.current ?? defaultValues;
      if (!sameFormObjectDraftValue(baseline, readSubmissionValues())) return "unsaved_form_draft";
    };
  });
  useLayoutEffect(() => registerCloseGuard?.(() => formCloseBlock.current()), [registerCloseGuard]);

  useEffect(() => {
    if (!hasResolver && !agent) return undefined;
    return subscribeToFormValueChanges(methods, (info) => {
      if (info.type !== 'blur' && info.type !== 'focusout') liveValueRevisionRef.current += 1;
    });
  }, [hasResolver, Boolean(agent), methods]);

  useEffect(() => {
    const nextDefaults = defaultValues as TValues;
    if (appliedDefaultsRef.current && sameFormObjectDraftValue(appliedDefaultsRef.current, nextDefaults)) return;

    const nextBaseline = cloneFormValues(nextDefaults);
    const previousBaseline = committedValuesRef.current;
    appliedDefaultsRef.current = nextBaseline;
    if (!previousBaseline) {
      committedValuesRef.current = cloneFormValues(methods.getValues());
      return;
    }
    const pendingSave = pendingGroupedSaveRef.current;
    if (pendingSave) {
      pendingSave.confirmed = preserveUnsavedGroupValues(nextDefaults, pendingSave.confirmed, previousBaseline, fields, pendingSave.confirmedPaths, 'current');
      pendingSave.draftWithoutLaterEdits = preserveUnsavedGroupValues(nextDefaults, pendingSave.draftWithoutLaterEdits, previousBaseline, fields, pendingSave.draftPaths);
    }
    const live = cloneFormValues(methods.getValues());
    methods.reset(preserveUnsavedGroupValues(nextDefaults, live, previousBaseline, fields, relocatedGroupPathsRef.current));
    committedValuesRef.current = nextBaseline;
  }, [defaultValues, fields, methods]);

  useEffect(() => {
    setActiveGroup((current) => resolveActiveGroup(fields, current));
  }, [fields]);

  useEffect(() => {
    if (!onValuesChangeRef.current) {
      return undefined;
    }

    onValuesChangeRef.current(methods.getValues(), methods);
    return subscribeToFormChanges(methods, (values, info) => {
      onValuesChangeRef.current?.(values, methods, info);
    });
  }, [methods]);

  function clearCustomValidationErrors() {
    if (customValidationPathsRef.current.length > 0) {
      methods.clearErrors(customValidationPathsRef.current as Path<TValues>[]);
    }

    methods.clearErrors('root');
    customValidationPathsRef.current = [];
  }

  function createValidationSuccessResult(valuesToUse: TValues): FormValidationSuccessResult<TValues> {
    return {
      valid: true,
      values: valuesToUse,
      form: methods,
    };
  }

  function createValidationErrorResult(): FormValidationErrorResult<TValues> {
    return {
      valid: false,
      values: methods.getValues(),
      errors: methods.getErrors(),
      form: methods,
    };
  }

  function normalizeValidationIssues(
    issues:
      | void
      | AppFormValidationIssue<TValues>
      | AppFormValidationIssue<TValues>[],
  ): AppFormValidationIssue<TValues>[] {
    if (!issues) {
      return [];
    }

    return Array.isArray(issues) ? issues : [issues];
  }

  function applyCustomValidationIssues(issues: AppFormValidationIssue<TValues>[]) {
    clearCustomValidationErrors();

    issues.forEach((issue, index) => {
      const path = issue.path ?? 'root';

      methods.setError(path, {
        type: issue.type ?? 'validate',
        message: issue.message,
      });

      if (path !== 'root') {
        customValidationPathsRef.current.push(path);

        if (index === 0) {
          methods.setFocus(path);
        }
      }
    });
  }

  function readSubmissionValues() {
    const current = methods.getValues();
    if (!grouped) return current;
    return submittedGroupValues(fields, committedValuesRef.current ?? current, current, relocatedGroupPathsRef.current);
  }

  async function triggerValidation(paths: Path<TValues>[] | undefined, snapshot: ReturnType<typeof captureValidationSnapshot>) {
    const ordered = formResolver && paths ? resolverValidationPaths(paths) as Path<TValues>[] : paths;
    const run = formResolver ? {
      paths: ordered ?? [],
      stale: false,
      values: cloneFormValues(snapshot.values),
      errorsIfStale: () => formMatchesSnapshot(snapshot) ? undefined : methods.control._formState.errors,
    } : null;
    resolverRunRef.current = run;
    let validation: Promise<boolean>;
    try {
      validation = rawMethods.trigger(ordered, { shouldFocus: true });
    } finally {
      resolverRunRef.current = null;
    }
    return (await validation) && !run?.stale;
  }

  function issueBelongsToSegment(path: string | undefined, segmentPaths: readonly string[] | undefined, includeAncestors = false) {
    if (!segmentPaths) return true;
    if (!path || path === 'root') return true;
    const issuePath = normalizeFormFieldPath(path);
    return segmentPaths.some((segmentPath) => {
      const fieldPath = normalizeFormFieldPath(segmentPath);
      return issuePath === fieldPath || issuePath.startsWith(`${fieldPath}.`)
        || (includeAncestors && fieldPath.startsWith(`${issuePath}.`));
    });
  }

  function showUnrenderedValidationIssue(issues: AppFormValidationIssue<TValues>[], visiblePaths?: readonly string[]) {
    if (!visiblePaths || issues.some((issue) => !issue.path || issue.path === 'root')) return;
    const issue = issues.find((candidate) => !issueBelongsToSegment(candidate.path, visiblePaths));
    if (issue) methods.setError('root', { type: issue.type ?? 'validate', message: issue.message });
  }

  async function customValidationIssues(
    valuesToUse: TValues,
    segmentPaths?: readonly string[],
  ): Promise<AppFormValidationIssue<TValues>[]> {
    if (!onValidate) return [];
    try {
      const result = await onValidate({ values: valuesToUse, form: methods });
      return normalizeValidationIssues(result).filter((issue) => issueBelongsToSegment(issue.path, segmentPaths, true));
    } catch (error) {
      return [
        {
          path: 'root',
          message: error instanceof Error ? error.message : msg('Custom form validation failed'),
        },
      ];
    }
  }

  function captureValidationSnapshot() {
    return { baseline: committedValuesRef.current, values: cloneFormValues(readSubmissionValues()) };
  }

  function formMatchesSnapshot(snapshot: ReturnType<typeof captureValidationSnapshot>) {
    return committedValuesRef.current === snapshot.baseline && sameFormObjectDraftValue(snapshot.values, readSubmissionValues());
  }

  function validationSnapshotIsCurrent(snapshot: ReturnType<typeof captureValidationSnapshot>) {
    if (formMatchesSnapshot(snapshot)) return true;
    if (!formRootErrorMessage(methods.control._formState.errors.root)) {
      methods.setError('root', { type: 'validate', message: msg('Form values changed during validation. Submit again.') });
    }
    return false;
  }

  async function validateForm(snapshot = captureValidationSnapshot()): Promise<FormValidationResult<TValues>> {
    clearCustomValidationErrors();
    const current = grouped ? methods.getValues() : undefined;
    const visiblePaths = current && getActiveGroupFieldPaths(fields, activeGroup, current, { visibleOnly: true });
    const groupPaths = current && getGroupValidationPaths(visiblePaths, current, committedValuesRef.current ?? current, relocatedGroupPathsRef.current);
    const validationPaths = groupPaths && formResolver ? [...groupPaths, 'root' as Path<TValues>] : groupPaths;
    const isValid = await triggerValidation(validationPaths, snapshot);
    if ((!isValid || onValidate) && !validationSnapshotIsCurrent(snapshot)) return createValidationErrorResult();

    if (!isValid) {
      const issues = validationPaths?.flatMap((path) => {
        const error = methods.getFieldState(path).error;
        return error?.message ? [{ path, message: error.message, type: error.type }] : [];
      });
      if (issues) showUnrenderedValidationIssue(issues, visiblePaths);
      return createValidationErrorResult();
    }

    if (onValidate) clearCustomValidationErrors();
    const valuesToUse = cloneFormValues(snapshot.values);
    const issues = await customValidationIssues(valuesToUse, validationPaths);
    if (!validationSnapshotIsCurrent(snapshot)) return createValidationErrorResult();
    if (!issues.length) return createValidationSuccessResult(valuesToUse);
    applyCustomValidationIssues(issues);
    showUnrenderedValidationIssue(issues, visiblePaths);
    return createValidationErrorResult();
  }

  function submissionFailureIssues(error: unknown, snapshot: ReturnType<typeof captureValidationSnapshot>): AppFormValidationIssue<TValues>[] {
    const fallback: AppFormValidationIssue<TValues> = {
      path: 'root',
      type: 'submit',
      message: error instanceof Error ? error.message : msg('Form submission failed'),
    };
    try {
      const issues = normalizeValidationIssues(onSubmitError?.(error));
      const [first] = issues;
      if (!first) return [fallback];
      if (formMatchesSnapshot(snapshot)) return issues;
      const issue = issues.find((candidate) => !candidate.path || candidate.path === 'root') ?? first;
      return [{ ...issue, path: 'root' }];
    } catch {
      return [fallback];
    }
  }

  async function runSubmission(signal?: AbortSignal): Promise<{ ok: boolean; result?: OperationResult; output?: AssistantJson }> {
    if (submitLockRef.current || isSubmitting || disabled || signal?.aborted) return { ok: false };
    const operation = agent?.operation;
    const receipt = operation && journal?.start(operation);
    function finish(result: OperationResult) {
      if (agent?.tab && result.issues) result = {
        ...result,
        issues: result.issues.map((issue) => ({ tab: agent.tab, ...issue })),
      };
      receipt?.report(result);
      return { ok: result.outcome === "saved" || result.outcome === "no_changes" || result.outcome === "accepted", result, output: receipt?.output(result) };
    }
    submitLockRef.current = true;
    receipt?.report({ outcome: "running" });
    try {
      const snapshot = captureValidationSnapshot();
      const result = await validateForm(snapshot);

      if (signal?.aborted) return finish({ outcome: "cancelled" });
      if (!formMatchesSnapshot(snapshot)) return finish({ outcome: "cancelled", issues: [{ code: "draft_changed", message: "The draft changed during validation." }] });
      if (!result.valid) return operation ? finish({ outcome: "validation_failed", issues: validationIssues() }) : { ok: false };

      if (!onSubmit && !operation) return { ok: true };

      setIsSubmitting(true);

      const submittedBaseline = onValidate ? cloneFormValues(result.values) : snapshot.values;
      const pendingSave: PendingGroupedSave<TValues> | null = grouped ? {
        confirmed: submittedBaseline,
        confirmedPaths: new Map(relocatedGroupPathsRef.current),
        draftWithoutLaterEdits: cloneFormValues(methods.getValues()),
        draftPaths: new Map(relocatedGroupPathsRef.current),
      } : null;
      pendingGroupedSaveRef.current = pendingSave;
      try {
        const control: OperationControl = {
          signal,
          isCurrent: () => !signal?.aborted && latestAgent.current?.revision === agent?.revision &&
            (!signal || latestAgent.current?.enabled !== false) && formMatchesSnapshot(snapshot),
          report: (progress) => receipt?.report(progress),
        };
        const outcome = operation
          ? await operation.run(result.values, control)
          : (await onSubmit!(result.values), undefined);
        if (outcome && outcome.outcome !== "saved" && outcome.outcome !== "no_changes" && outcome.outcome !== "accepted") {
          if (outcome.issues?.length && formMatchesSnapshot(snapshot)) {
            applyCustomValidationIssues(outcome.issues.map((issue) => ({
              path: (!issue.tab || issue.tab === agent?.tab) && issue.field && agentField(issue.field) ? issue.field as Path<TValues> : "root",
              message: issue.message,
              type: issue.code ?? "submit",
            })));
          }
          return finish(outcome);
        }
        if (committedValuesRef.current === snapshot.baseline) {
          committedValuesRef.current = submittedBaseline;
          if (relocatedGroupPathsRef.current.size) {
            discardSavedGroupPaths(relocatedGroupPathsRef.current, submittedBaseline, methods.getValues());
          }
        } else if (pendingSave && pendingGroupedSaveRef.current === pendingSave) {
          const { confirmed, draftWithoutLaterEdits } = pendingSave;
          committedValuesRef.current = confirmed;
          if (!sameFormObjectDraftValue(draftWithoutLaterEdits, confirmed)) {
            const live = methods.getValues();
            const remaining = preserveUnsavedGroupValues(confirmed, live, draftWithoutLaterEdits, fields, relocatedGroupPathsRef.current);
            if (!sameFormObjectDraftValue(live, remaining)) methods.reset(remaining);
          }
          discardSavedGroupPaths(relocatedGroupPathsRef.current, confirmed, methods.getValues());
        }
        return outcome ? finish(outcome) : { ok: true };
      } catch (error) {
        const issues = submissionFailureIssues(error, snapshot);
        applyCustomValidationIssues(issues);
        if (!operation) return { ok: false };
        const confirmed = receipt?.latest;
        if (confirmed && ["saved", "no_changes", "accepted", "partial"].includes(confirmed.outcome)) return finish(confirmed);
        const failure = operationFailure(error);
        const mappedIssues = onSubmitError ? issues.filter(({ path }) => path !== "root" && path && agentField(path))
          .map(({ path, message }) => ({ field: path, message: message.slice(0, 240) })) : [];
        return finish(mappedIssues.length ? { ...failure, issues: mappedIssues } : failure);
      } finally {
        pendingGroupedSaveRef.current = null;
        setIsSubmitting(false);
      }
    } finally {
      submitLockRef.current = false;
    }
  }

  async function submitForm() {
    return (await runSubmission()).ok;
  }

  function agentField(name: string) {
    return fields.find((field) => "name" in field && field.name === name &&
      field.type !== "password" && field.type !== "hidden" &&
      field.props?.inputType !== "password" && field.props?.inputType !== "hidden");
  }

  function agentIssues(visibleOnly: boolean): OperationIssue[] {
    return (visibleOnly ? visibleFields : fields).flatMap((field) => {
      if (!("name" in field) || !field.name || !agentField(field.name) || (visibleOnly && "agentHidden" in field && field.agentHidden)) return [];
      const error = methods.getFieldState(field.name).error;
      const tab = agent?.issueTab?.(field.name) ?? agent?.tab;
      return error?.message ? [{ field: field.name, message: error.message.slice(0, 240), code: error.type,
        ...(tab ? { tab } : {}) }] : [];
    }).slice(0, 20);
  }

  function validationIssues() {
    const issues = agentIssues(false);
    return issues.length ? issues : [{ message: "The form could not be validated. Review the form-level error." }];
  }

  function resetForm() {
    clearCustomValidationErrors();
    pendingGroupedSaveRef.current = null;
    relocatedGroupPathsRef.current.clear();
    const baseline = grouped ? committedValuesRef.current ?? defaultValues : defaultValues;
    methods.reset(baseline);
    committedValuesRef.current = cloneFormValues(methods.getValues());
    setActiveGroup(getDefaultActiveGroup(fields));
    onReset?.(methods.getValues(), methods);
  }

  const resolvedActions = actions ?? [];
  const fieldsForValues = (current: TValues) => fields.filter((field) =>
    matchFieldGroup(activeGroup, field) && matchVisibilityCondition(current, field.visibleWhen),
  );
  const visibleFields = fieldsForValues(values);
  const layoutFields = layout?.fillRow ? visibleFields.filter((field) => field.type !== 'hidden') : undefined;
  const fillRowFieldCount = layoutFields?.every((field) => field.columnSpan == null) ? layoutFields.length : null;
  const fittedLayout = useMemo(() => fillRowFieldCount === null
    ? undefined
    : fitFormFieldLayout(layout, fillRowFieldCount), [layout, fillRowFieldCount]);
  const fieldLayout = fittedLayout ?? layout;
  const fieldsStyle = {
    ...getFormGridStyle(fieldLayout),
    ...(fittedLayout
      ? { '--app-form-gap': size === 'sm' ? 'calc(var(--spacing) * 4)' : 'calc(var(--spacing) * 5)' }
      : {}),
  } as CSSProperties;
  const fieldsLayoutClassName = cn(
    fittedLayout ? formFieldsFillClassName : formFieldsGridClassName,
    fieldsGapClassName,
  );
  const visibleActions = resolvedActions.filter(
    (action) =>
      matchConfiguredGroup(activeGroup, action.group) &&
      matchVisibilityCondition(values, action.visibleWhen),
  );
  const agentRevision = () => readAgentRevision(liveValueRevisionRef.current, activeGroup, agent?.revision);
  const draftAgent: FormDraftAgent<TValues> | undefined = agent ? {
    label: agent.label,
    revision: agentRevision,
    read: (name) => methods.getValues(name),
    readAll: () => methods.getValues(),
    issues: () => [...agentIssues(true), ...(agent.issues?.() ?? [])].slice(0, 20),
    beforeWrite: () => {
      if (latestDisabled.current || submitLockRef.current || latestAgent.current?.enabled === false) return "form_busy";
      return latestAgent.current?.beforePatch?.();
    },
    patch: (changes) => {
      if (changes.length > 1 && changes.some(([name]) => visibilityFieldChanged(name, visibilityFields))) return "change_controlling_fields_separately";
      for (const [name, value] of changes) {
        if (!sameFormObjectDraftValue(methods.getValues(name), value)) methods.clearErrors(name);
        methods.setValue(name, value, { shouldDirty: true, shouldTouch: true });
      }
    },
    validate: agent.validate ? async () => {
      const result = await validateForm();
      return [...(result.valid ? [] : validationIssues()), ...(agent.issues?.() ?? [])].slice(0, 20);
    } : undefined,
    operation: agent.operation,
    submit: agent.operation && visibleActions.some((action) => action.type === "submit" &&
      !(typeof action.disabled === "function" ? action.disabled({
        values: methods.getValues(), form: methods, disabled: isFormDisabled, submitting: isSubmitting,
        activeGroup, setActiveGroup: (group) => setActiveGroup(group), validate: validateForm, submit: submitForm, reset: resetForm,
      }) : action.disabled)) ? async (signal) => {
      const attempt = await runSubmission(signal);
      return attempt.result ? { status: attempt.result.outcome === "awaiting_confirmation" ? "awaiting_confirmation" : "ok",
        output: attempt.output ?? attempt.result } : { status: "unavailable" };
    } : undefined,
  } : undefined;
  const { compositeControls, instance } = useMountedFormAgent<TValues>({
    control: methods.control, controls: resolvedControls, fields: visibleFields, readFields: agent ? () => fieldsForValues(methods.getValues()) : undefined,
    activeGroup, setActiveGroup, disabled, submitting: isSubmitting, draft: draftAgent,
    enabled: publication.ready && !publication.error && agent?.enabled !== false,
  });

  if (publication.error) {
    return (
      <div className='rounded-md border border-destructive/25 bg-destructive/5 px-4 py-3'>
        <FieldError>{publication.error.message}</FieldError>
      </div>
    );
  }
  if (!publication.ready) return null;

  return (
    <FormSizeProvider size={size}>
    <FormProvider {...methods}>
      <ParentFormAgentContext.Provider value={agent ? (agent.enabled === false ? "inactive" : "active") : null}>
      <FormAgentInstanceContext.Provider value={draftAgent ? instance : null}>
      <CompositeAgentContext.Provider value={draftAgent ? { controls: compositeControls, beforeWrite: draftAgent.beforeWrite } : null}>
      <FormFieldActionFactoryProvider
        before={renderFieldActionBefore ?? null}
        after={renderFieldAction ?? null}
      >
        <FormGroupProvider
          value={{
            activeGroup,
            setActiveGroup,
          }}
        >
          <CompositeSheetProvider>
            <form
              id={id}
              data-form-size={size}
              data-form-submitting={isSubmitting || undefined}
              className={cn(computedFormClassName, className)}
              noValidate
              onSubmit={(event) => {
                if (event.target !== event.currentTarget) return;
                event.preventDefault();
                void submitForm();
              }}
            >
              <div className={cn(fieldsLayoutClassName, fieldsClassName)} style={fieldsStyle}>
                {visibleFields.map((fieldSchema, index) => (
                  <FormFieldRenderer<TValues>
                    key={
                      fieldSchema.key ??
                      ('name' in fieldSchema ? fieldSchema.name : undefined) ??
                      `${fieldSchema.type}-${index}`
                    }
                    fieldSchema={fieldSchema}
                    controls={resolvedControls as FormControlRegistry<TValues>}
                    layout={fieldLayout}
                    disabled={isFormDisabled}
                  />
                ))}
              </div>

              <FormRootError />

              {visibleActions.length > 0 ? (
                <div className={actionsClassName}>
                  <FormActions<TValues>
                    actions={visibleActions}
                    actionsLayout={actionsLayout}
                    controlSize={size}
                    disabled={isFormDisabled}
                    isSubmitting={isSubmitting}
                    activeGroup={activeGroup}
                    setActiveGroup={setActiveGroup}
                    reset={resetForm}
                    validate={validateForm}
                    submit={submitForm}
                  />
                </div>
              ) : null}
            </form>
          </CompositeSheetProvider>
        </FormGroupProvider>
      </FormFieldActionFactoryProvider>
      </CompositeAgentContext.Provider>
      </FormAgentInstanceContext.Provider>
      </ParentFormAgentContext.Provider>
    </FormProvider>
    </FormSizeProvider>
  );
}
