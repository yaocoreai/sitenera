import { useTabsAgent } from "@admin/common/agent/tabs";
import type { OperationControl, OperationResult } from "@admin/common/agent/operations";
import { sameFormObjectDraftValue } from "@admin/common/form/form-draft-merge";
import { AppForm } from "@admin/common/form/form";
import { surveyQuestionFact } from "../types/survey-question.ts";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import type { FieldValues as FormValues } from "react-hook-form";
import type { AppFormAction, AppFormAgentConfig, FormFieldSchema } from "@admin/common/form/types";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import {
  useCmsSite,
} from "@admin/features/cms/public";
import { SurveyNoticeActions } from "./survey-notice-actions";
import { surveyFieldControls } from "../form-controls";
import {
  surveySaveIssues,
  surveyNoticeBlock,
  noticeTemplateReady,
  duplicatePoliciesForKind,
  emptySurveyValues,
  fieldsForKind,
  surveyDuplicatePolicies,
  surveyFieldVariables,
  surveyIdentityPolicies,
  surveyKeyPattern,
  surveyKinds,
  surveyNoticeSwitches,
  surveySettingsQueryKey,
  surveysQueryKey,
  generatedSurveyKey,
  toBuilderValues,
  toErrorMessage,
  type SurveyBuilderField,
  type SurveyBuilderValues,
} from "../lib/survey";
import { useSurveyApi } from "../hooks/use-survey-api";
import { t, msg } from "@admin/common/i18n";


type BasicValues = Pick<SurveyBuilderValues, "remark" | "kind" | "identityPolicy" | "duplicatePolicy">;
type FieldValues = Pick<SurveyBuilderValues, "fields">;
type SubmitterNoticeValues = Pick<SurveyBuilderValues, "submitterNotice" | "submitterTemplate" | "submitterSubject" | "submitterText" | "submitterHtml">;
type AdminNoticeValues = Pick<SurveyBuilderValues, "adminNotice" | "adminTemplate" | "notifyEmail" | "adminSubject" | "adminText" | "adminHtml">;

const fieldSchema = z.object({
  fields: z.array(z.custom<SurveyBuilderField>((value) => Boolean(value) && typeof value === "object")),
});

const basicSchema = z.object({
  remark: z.string(),
  kind: z.enum(surveyKinds),
  identityPolicy: z.enum(surveyIdentityPolicies),
  duplicatePolicy: z.enum(surveyDuplicatePolicies),
});

const submitterNoticeSchema = z.object({
  submitterNotice: z.enum(surveyNoticeSwitches),
  submitterTemplate: z.enum(surveyNoticeSwitches),
  submitterSubject: z.string(),
  submitterText: z.string(),
  submitterHtml: z.string(),
});

const adminNoticeSchema = z.object({
  adminNotice: z.enum(surveyNoticeSwitches),
  adminTemplate: z.enum(surveyNoticeSwitches),
  notifyEmail: z.string(),
  adminSubject: z.string(),
  adminText: z.string(),
  adminHtml: z.string(),
});

const duplicatePolicyLabel = {
  unlimited: msg("Unlimited"),
  visitor: msg("Once per visitor"),
  member: msg("Once per member"),
  guest: msg("Once per guest"),
  context: msg("Once per page"),
} as const;

const submitterNoticeFields = new Set(["submitterSubject", "submitterText", "submitterHtml"]);
const adminNoticeFields = new Set(["adminSubject", "adminText", "adminHtml"]);

const tabTriggerClassName =
  "h-auto w-full min-w-0 whitespace-nowrap px-1.5 py-1.5 text-center leading-snug sm:h-[calc(100%-1px)] sm:px-2 sm:py-1";

const fallbackNotice = {
  submitterSubject: "We received {{reference}}",
  submitterText: "Your reference is {{reference}}.",
  submitterHtml: "<p>Your reference is {{reference}}.</p>",
  adminSubject: "New submission {{reference}}",
  adminText: "A survey was submitted. Reference {{reference}}.",
  adminHtml: "<p>A survey was submitted. Reference {{reference}}.</p>",
};

const editorDescription =
  msg("Set the basics, arrange the fields, then turn on a notification if someone should receive an email. Question keys are assigned automatically.");

export function SurveyEditorSheet({
  surveyId,
  open,
  onOpenChange,
}: {
  surveyId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const surveyApi = useSurveyApi(useCmsSite());
  const { isLoading, error } = surveyApi;
  const [draft, setDraft] = useState<SurveyBuilderValues>(() => emptySurveyValues());
  const [editorTab, setEditorTab] = useState("basic");
  const [resetKey, setResetKey] = useState(0);
  const [sourceKey, setSourceKey] = useState<string | undefined>();
  const session = open ? (surveyId ?? "new") : "closed";
  const [sessionSeen, setSessionSeen] = useState(session);
  if (session !== sessionSeen) {
    setSessionSeen(session);
    setEditorTab("basic");
    if (session === "new") {
      setDraft(emptySurveyValues());
      setSourceKey("new");
      setResetKey((current) => current + 1);
    } else if (session !== "closed") {
      setDraft(emptySurveyValues());
      setSourceKey(undefined);
    }
  }
  const surveyQuery = useQuery({
    queryKey: ["survey", "definition", surveyApi.siteId, surveyId],
    queryFn: () => surveyApi.read(surveyId!),
    enabled: Boolean(surveyId && surveyApi.siteId),
  });
  const settingsQuery = useQuery({
    queryKey: surveySettingsQueryKey(surveyApi.siteId),
    queryFn: () => surveyApi.readSettings(),
    enabled: open && Boolean(surveyApi.siteId),
  });
  const loaded = surveyQuery.data?.id === surveyId ? surveyQuery.data : undefined;
  const loadedKey = loaded ? `${loaded.id}:${loaded.updatedAt}` : undefined;
  useEffect(() => {
    if (!surveyId || !loaded || !loadedKey || loadedKey === sourceKey) return;
    setDraft(toBuilderValues(loaded));
    setSourceKey(loadedKey);
  }, [loaded, loadedKey, sourceKey, surveyId]);
  const values = draft;
  const basicDefaults = useMemo<BasicValues>(
    () => ({
      remark: values.remark,
      kind: values.kind,
      identityPolicy: values.identityPolicy,
      duplicatePolicy: values.duplicatePolicy,
    }),
    [values.duplicatePolicy, values.identityPolicy, values.kind, values.remark],
  );
  const fieldDefaults = useMemo<FieldValues>(() => ({ fields: values.fields }), [values.fields]);
  const fileExtensions = useMemo(
    () => (Array.isArray(settingsQuery.data?.fileExtensions) ? settingsQuery.data.fileExtensions.filter((item: unknown): item is string => typeof item === "string") : []),
    [settingsQuery.data],
  );
  const fieldFormFields = useMemo<FormFieldSchema<FieldValues>[]>(
    () => [
      {
        name: "fields",
        label: "Fields",
        type: "cms-survey-fields",
        placeholder: msg("No fields yet."),
        props: { kind: values.kind, fileExtensions },
      },
    ],
    [fileExtensions, values.kind],
  );
  const submitterDefaults = useMemo<SubmitterNoticeValues>(
    () => ({
      submitterNotice: values.submitterNotice,
      submitterTemplate: values.submitterTemplate,
      submitterSubject: values.submitterSubject,
      submitterText: values.submitterText,
      submitterHtml: values.submitterHtml,
    }),
    [values.submitterHtml, values.submitterNotice, values.submitterSubject, values.submitterTemplate, values.submitterText],
  );
  const adminDefaults = useMemo<AdminNoticeValues>(
    () => ({
      adminNotice: values.adminNotice,
      adminTemplate: values.adminTemplate,
      notifyEmail: values.notifyEmail,
      adminSubject: values.adminSubject,
      adminText: values.adminText,
      adminHtml: values.adminHtml,
    }),
    [values.adminHtml, values.adminNotice, values.adminSubject, values.adminTemplate, values.adminText, values.notifyEmail],
  );
  const basicFields = useMemo<FormFieldSchema<BasicValues>[]>(() => {
    const policies = duplicatePoliciesForKind(values.kind, values.identityPolicy);
    return [
      { name: "remark", label: "Remark", type: "input", required: true },
      {
        name: "kind",
        label: "Type",
        type: "select",
        disabled: Boolean(surveyId),
        description: msg("A collection gathers details on one page and sets each question's width. A survey numbers each question and uses survey question types. The page lists every question."),
        options: [
          { label: msg("Collect information"), value: "collection" },
          { label: "Survey", value: "survey" },
        ],
      },
      {
        name: "identityPolicy",
        label: "Identity",
        type: "select",
        options: [
          { label: msg("Anyone"), value: "any" },
          { label: msg("Members"), value: "member" },
          { label: msg("Guests"), value: "guest" },
          { label: "Anonymous", value: "anonymous" },
        ],
      },
      {
        name: "duplicatePolicy",
        label: msg("Duplicates"),
        type: "select",
        options: policies.map((policy) => ({ label: duplicatePolicyLabel[policy], value: policy })),
      },
    ];
  }, [surveyId, values.duplicatePolicy, values.identityPolicy, values.kind]);
  const submitterFields = useMemo<FormFieldSchema<SubmitterNoticeValues>[]>(
    () => [
      {
        name: "submitterNotice",
        label: msg("Notification"),
        type: "select",
        description: values.fields.some((field) => surveyQuestionFact(field.type)?.pattern === "email")
          ? noticeTemplateReady(values.submitterNotice, values.submitterTemplate, values.submitterSubject, values.submitterText, values.submitterHtml)
            ? values.submitterNotice === "on"
              ? msg("Receipt sent to the first email question on this form.")
              : msg("Turn this on to send a receipt to the first email question on this form.")
            : "Submitter email needs a subject, text, and HTML, including {{reference}}."
          : msg("This receipt goes to the first email question. Without one, it is not sent."),
        options: [
          { label: msg("Off"), value: "off" },
          { label: msg("On"), value: "on" },
        ],
      },
      {
        name: "submitterTemplate",
        label: msg("Custom template"),
        type: "select",
        description: msg("Write this email here. Off uses the template from Survey settings."),
        visibleWhen: { field: "submitterNotice", operator: "equals", value: "on" },
        options: [
          { label: msg("Off"), value: "off" },
          { label: msg("On"), value: "on" },
        ],
      },
      { name: "submitterSubject", label: msg("Email subject"), type: "textarea", visibleWhen: { all: [{ field: "submitterNotice", operator: "equals", value: "on" }, { field: "submitterTemplate", operator: "equals", value: "on" }] } },
      {
        name: "submitterText",
        label: msg("Email text"),
        type: "code",
        props: { language: "plaintext", minHeight: 240, wordWrap: true },
        visibleWhen: { all: [{ field: "submitterNotice", operator: "equals", value: "on" }, { field: "submitterTemplate", operator: "equals", value: "on" }] },
      },
      {
        name: "submitterHtml",
        label: msg("Email HTML"),
        type: "code",
        props: { language: "html", minHeight: 240, wordWrap: true },
        visibleWhen: { all: [{ field: "submitterNotice", operator: "equals", value: "on" }, { field: "submitterTemplate", operator: "equals", value: "on" }] },
      },
    ],
    [values.fields, values.submitterHtml, values.submitterNotice, values.submitterSubject, values.submitterTemplate, values.submitterText],
  );
  const adminFields = useMemo<FormFieldSchema<AdminNoticeValues>[]>(
    () => {
      const siteAdminEmail = typeof settingsQuery.data?.defaultAdminEmail === "string" ? settingsQuery.data.defaultAdminEmail.trim() : "";
      const typedAdminEmail = values.notifyEmail.trim();
      const typedAdminEmailValid = typedAdminEmail.length > 0 && typedAdminEmail.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typedAdminEmail);
      return [
      {
        name: "adminNotice",
        label: msg("Notification"),
        type: "select",
        description: values.adminNotice !== "on"
          ? msg("Turn this on to send a copy to an admin address.")
          : !noticeTemplateReady(values.adminNotice, values.adminTemplate, values.adminSubject, values.adminText, values.adminHtml)
            ? "Admin email needs a subject, text, and HTML, including {{reference}}."
            : typedAdminEmail && !typedAdminEmailValid
              ? msg("Enter a valid admin email. This copy is not sent until the address is valid.")
              : typedAdminEmailValid || siteAdminEmail
                ? msg("Copy sent to an admin address.")
                : msg("Add an email here or in Survey settings. Without one, this copy is not sent."),
        options: [
          { label: msg("Off"), value: "off" },
          { label: msg("On"), value: "on" },
        ],
      },
      {
        name: "adminTemplate",
        label: msg("Custom template"),
        type: "select",
        description: msg("Write this email here. Off uses the template from Survey settings."),
        visibleWhen: { field: "adminNotice", operator: "equals", value: "on" },
        options: [
          { label: msg("Off"), value: "off" },
          { label: msg("On"), value: "on" },
        ],
      },
      {
        name: "notifyEmail",
        label: "Email",
        type: "input",
        placeholder: "ops@example.com",
        description: typedAdminEmail && !typedAdminEmailValid
          ? msg("Enter an email address.")
          : !noticeTemplateReady(values.adminNotice, values.adminTemplate, values.adminSubject, values.adminText, values.adminHtml) && (typedAdminEmailValid || siteAdminEmail)
            ? msg("The copy waits until the subject, text, and HTML are complete.")
            : siteAdminEmail
              ? msg("Leave empty to use the default admin email from Survey settings.")
              : typedAdminEmailValid
                ? msg("This address receives the admin copy.")
                : msg("Survey settings has no default admin email, so enter one here."),
        visibleWhen: { field: "adminNotice", operator: "equals", value: "on" },
      },
      { name: "adminSubject", label: msg("Email subject"), type: "textarea", visibleWhen: { all: [{ field: "adminNotice", operator: "equals", value: "on" }, { field: "adminTemplate", operator: "equals", value: "on" }] } },
      {
        name: "adminText",
        label: msg("Email text"),
        type: "code",
        props: { language: "plaintext", minHeight: 240, wordWrap: true },
        visibleWhen: { all: [{ field: "adminNotice", operator: "equals", value: "on" }, { field: "adminTemplate", operator: "equals", value: "on" }] },
      },
      {
        name: "adminHtml",
        label: msg("Email HTML"),
        type: "code",
        props: { language: "html", minHeight: 240, wordWrap: true },
        visibleWhen: { all: [{ field: "adminNotice", operator: "equals", value: "on" }, { field: "adminTemplate", operator: "equals", value: "on" }] },
      },
    ];
    },
    [settingsQuery.data, values.adminHtml, values.adminNotice, values.adminSubject, values.adminTemplate, values.adminText, values.notifyEmail],
  );
  const variableGroups = useMemo(
    () => [{ id: "survey", title: values.remark.trim() || msg("This survey"), variables: surveyFieldVariables(values.fields) }],
    [values.fields, values.remark],
  );
  const mutation = useMutation({
    mutationFn: async (report: OperationControl["report"]) => {
      const key = values.key.trim();
      const ready = !surveyId && !surveyKeyPattern.test(key) ? { ...values, key: generatedSurveyKey(values.remark) } : values;
      if (surveyId && !loaded) throw new Error(msg("Survey is not available"));
      const saved = loaded ? await surveyApi.update(loaded.id, ready) : await surveyApi.create(ready);
      report({ outcome: "saved", data: { surveyId: saved.id } });
      return saved;
    },
    onSuccess: async (saved) => {
      toast.success(t("Survey saved"));
      await queryClient.invalidateQueries({ queryKey: surveysQueryKey(surveyApi.siteId) });
      await invalidateResolveCache(queryClient, ["survey-definition"]);
      if (!surveyId) {
        onOpenChange(false);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["survey", "definition", surveyApi.siteId, saved.id] });
    },
    onError: (saveError) => toast.error(toErrorMessage(saveError, msg("Unable to save survey"))),
  });
  const saveIssues = useMemo(() => surveySaveIssues(values), [values]);
  const canSave = !mutation.isPending && Boolean(surveyApi.siteId) && !(surveyId && !loaded) && !saveIssues.length;
  const noticeBlock = surveyNoticeBlock(values);
  const editorKey = `${sourceKey ?? "new"}-${resetKey}`;
  function closeSheet() {
    onOpenChange(false);
  }
  function resetDraft() {
    setDraft(loaded ? toBuilderValues(loaded) : emptySurveyValues());
    setResetKey((current) => current + 1);
  }
  const surveyDraftRevision = useMemo(() => crypto.randomUUID(), [values]);
  const storedDraft = useMemo(() => loaded ? toBuilderValues(loaded) : emptySurveyValues(), [loaded]);
  const changedSections = [
    ["basic", basicDefaults], ["survey", fieldDefaults],
    ["submitter", submitterDefaults], ["admin", adminDefaults],
  ].flatMap(([tab, section]) => Object.entries(section).some(([key, value]) =>
    !sameFormObjectDraftValue(value, storedDraft[key as keyof SurveyBuilderValues])) ? [String(tab)] : []);
  function formAgent<T extends FormValues>(tab: string, label: string): AppFormAgentConfig<T> {
    return {
      label, tab, enabled: editorTab === tab, revision: surveyDraftRevision, validate: true,
      issues: () => saveIssues,
      operation: {
        name: surveyId ? "saveSurvey" : "createSurvey",
        description: "Save the entire survey draft from all editor tabs.",
        affects: "Survey basics, questions, and both notification sections.",
        changedSections,
        target: { siteId: surveyApi.siteId ?? null, surveyId: surveyId ?? null },
        async run(_values, control) {
          if (!control.isCurrent()) return { outcome: "cancelled" };
          if (saveIssues.length) return { outcome: "validation_failed", issues: saveIssues.slice(0, 20) };
          if (!canSave) return { outcome: "cancelled" };
          let result: OperationResult | undefined;
          await mutation.mutateAsync((next) => { result = next; control.report(next); });
          return result ?? { outcome: "outcome_unknown" };
        },
      },
    };
  }
  const editorActions = <T extends FormValues,>(): AppFormAction<T>[] => [
    ...(noticeBlock
      ? [{
          key: "notice",
          label: msg("Notice"),
          content: <p className="w-full text-center text-sm text-destructive">{t(noticeBlock)}</p>,
        }]
      : []),
    {
      key: "reset",
      label: msg("Reset"),
      type: "button",
      variant: "outline",
      disabled: mutation.isPending,
      onClick: () => resetDraft(),
    },
    {
      key: "submit",
      label: surveyId ? "Save changes" : "Create survey",
      type: "submit",
      loadingLabel: surveyId ? "Saving..." : msg("Creating..."),
      disabled: !canSave,
    },
  ];
  const unavailable = !surveyApi.siteId ? (
    <p className="py-8 text-center text-sm text-muted-foreground">
      {isLoading ? t("Loading site...") : error ? t("Failed to load site.") : t("Site could not be loaded")}
    </p>
  ) : open && settingsQuery.isPending && settingsQuery.data === undefined ? (
    <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading survey...")}</p>
  ) : surveyId && !loaded ? (
    <p className="py-8 text-center text-sm text-muted-foreground">
      {surveyQuery.isError ? toErrorMessage(surveyQuery.error, msg("Survey is not available.")) : t("Loading survey...")}
    </p>
  ) : surveyId && sourceKey !== loadedKey ? (
    <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading survey...")}</p>
  ) : null;
  const editor = (
    <Tabs value={editorTab} onValueChange={setEditorTab} className="w-full min-w-0 items-center">
      <TabsList className="grid h-auto w-full grid-cols-4">
        <TabsTrigger className={tabTriggerClassName} value="basic">{t("Basic")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="survey">{t("Survey")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="submitter">{t("Submitter")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="admin">{t("Admin")}</TabsTrigger>
      </TabsList>
      <TabsContent value="basic" className="w-full max-w-[380px] pt-6">
        <AppForm
          key={`${editorKey}-basic`}
          schema={basicSchema}
          defaultValues={basicDefaults}
          fields={basicFields}
          actions={editorActions<BasicValues>()}
          disabled={mutation.isPending}
          layout={{ columns: 1, maxWidth: "full" }}
          agent={formAgent<BasicValues>("basic", "Survey basics")}
          onValuesChange={(next, form) => {
            const allowed = duplicatePoliciesForKind(next.kind, next.identityPolicy);
            let duplicatePolicy = next.duplicatePolicy;
            if (!allowed.includes(duplicatePolicy)) {
              duplicatePolicy = next.kind === "survey" ? "visitor" : (allowed[0] ?? "unlimited");
              if (duplicatePolicy !== next.duplicatePolicy) form.setValue("duplicatePolicy", duplicatePolicy);
            }
            setDraft((previous) => ({
              ...previous,
              remark: next.remark,
              kind: next.kind,
              identityPolicy: next.identityPolicy,
              duplicatePolicy,
              fields: next.kind === previous.kind ? previous.fields : fieldsForKind(next.kind, previous.fields),
            }));
          }}
        />
      </TabsContent>
      <TabsContent value="survey" className="w-full max-w-[380px] pt-6">
        <AppForm<FieldValues>
          key={`${editorKey}-fields-${values.kind}`}
          schema={fieldSchema}
          defaultValues={fieldDefaults}
          fields={fieldFormFields}
          controls={surveyFieldControls.controls}
          actions={editorActions<FieldValues>()}
          disabled={mutation.isPending}
          layout={{ columns: 1, maxWidth: "full" }}
          agent={formAgent<FieldValues>("survey", "Survey questions")}
          onValuesChange={(next) => {
            setDraft((previous) => (JSON.stringify(previous.fields) === JSON.stringify(next.fields) ? previous : { ...previous, fields: next.fields }));
          }}
        />
      </TabsContent>
      <TabsContent value="submitter" className="w-full max-w-[800px] pt-6">
        <AppForm
          key={`${editorKey}-submitter`}
          schema={submitterNoticeSchema}
          defaultValues={submitterDefaults}
          fields={submitterFields}
          actions={editorActions<SubmitterNoticeValues>()}
          disabled={mutation.isPending}
          layout={{ columns: 1, maxWidth: "full" }}
          agent={formAgent<SubmitterNoticeValues>("submitter", "Submitter notification")}
          renderFieldActionBefore={(fieldSchema) =>
            "name" in fieldSchema && typeof fieldSchema.name === "string" && submitterNoticeFields.has(fieldSchema.name) ? (
              <SurveyNoticeActions<SubmitterNoticeValues> siteId={surveyApi.siteId} fieldName={fieldSchema.name as keyof SubmitterNoticeValues} groups={variableGroups} disabled={false} />
            ) : null
          }
          onValuesChange={(next, form) => {
            const seed = values.submitterTemplate !== "on" && next.submitterTemplate === "on" && !next.submitterSubject.trim() ? noticeSeed(settingsQuery.data) : undefined;
            if (seed) {
              form.setValue("submitterSubject", seed.submitterSubject);
              form.setValue("submitterText", seed.submitterText);
              form.setValue("submitterHtml", seed.submitterHtml);
            }
            setDraft((previous) => ({
              ...previous,
              submitterNotice: next.submitterNotice,
              submitterTemplate: next.submitterTemplate,
              submitterSubject: seed?.submitterSubject ?? next.submitterSubject,
              submitterText: seed?.submitterText ?? next.submitterText,
              submitterHtml: seed?.submitterHtml ?? next.submitterHtml,
            }));
          }}
        />
      </TabsContent>
      <TabsContent value="admin" className="w-full max-w-[800px] pt-6">
        <AppForm
          key={`${editorKey}-admin`}
          schema={adminNoticeSchema}
          defaultValues={adminDefaults}
          fields={adminFields}
          actions={editorActions<AdminNoticeValues>()}
          disabled={mutation.isPending}
          layout={{ columns: 1, maxWidth: "full" }}
          agent={formAgent<AdminNoticeValues>("admin", "Admin notification")}
          renderFieldActionBefore={(fieldSchema) =>
            "name" in fieldSchema && typeof fieldSchema.name === "string" && adminNoticeFields.has(fieldSchema.name) ? (
              <SurveyNoticeActions<AdminNoticeValues> siteId={surveyApi.siteId} fieldName={fieldSchema.name as keyof AdminNoticeValues} groups={variableGroups} disabled={false} />
            ) : null
          }
          onValuesChange={(next, form) => {
            const seed = values.adminTemplate !== "on" && next.adminTemplate === "on" && !next.adminSubject.trim() ? noticeSeed(settingsQuery.data) : undefined;
            if (seed) {
              form.setValue("adminSubject", seed.adminSubject);
              form.setValue("adminText", seed.adminText);
              form.setValue("adminHtml", seed.adminHtml);
            }
            setDraft((previous) => ({
              ...previous,
              adminNotice: next.adminNotice,
              adminTemplate: next.adminTemplate,
              notifyEmail: next.notifyEmail,
              adminSubject: seed?.adminSubject ?? next.adminSubject,
              adminText: seed?.adminText ?? next.adminText,
              adminHtml: seed?.adminHtml ?? next.adminHtml,
            }));
          }}
        />
      </TabsContent>
    </Tabs>
  );

  return (
    <PageSheet
      open={open}
      agentClose={{ blocked: () => mutation.isPending ? "form_busy" : changedSections.length ? "unsaved_form_draft" : undefined }}
      onOpenChange={(next) => {
        if (!next) closeSheet();
      }}
      size="form"
      title={surveyId ? (values.remark.trim() || t("Edit survey")) : t("Create survey")}
      description={editorDescription}
      bodyClassName="px-4 pb-6"
    >
      {!unavailable && <SurveyEditorTabsAgent value={editorTab} onChange={setEditorTab} busy={mutation.isPending} />}
      {unavailable ?? editor}
    </PageSheet>
  );
}

function SurveyEditorTabsAgent({ value, onChange, busy }: { value: string; onChange: (tab: string) => void; busy: boolean }) {
  useTabsAgent({ value, tabs: ["basic", "survey", "submitter", "admin"], onChange, busy });
  return null;
}

function noticeSeed(settings: unknown) {
  const notes = settings && typeof settings === "object" && "notifications" in settings
    ? (settings as { notifications?: { submitterEmail?: Record<string, unknown>; adminEmail?: Record<string, unknown> } }).notifications
    : undefined;
  const text = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() ? value : fallback);
  return {
    submitterSubject: text(notes?.submitterEmail?.subject, fallbackNotice.submitterSubject),
    submitterText: text(notes?.submitterEmail?.text, fallbackNotice.submitterText),
    submitterHtml: text(notes?.submitterEmail?.html, fallbackNotice.submitterHtml),
    adminSubject: text(notes?.adminEmail?.subject, fallbackNotice.adminSubject),
    adminText: text(notes?.adminEmail?.text, fallbackNotice.adminText),
    adminHtml: text(notes?.adminEmail?.html, fallbackNotice.adminHtml),
  };
}
