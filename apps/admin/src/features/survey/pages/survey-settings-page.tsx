import { AppForm } from "@admin/common/form/form";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { AccessPageGuard } from "@admin/common/access";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import {
  useCmsSite,
} from "@admin/features/cms/public";
import { SurveyNoticeActions } from "../components/survey-notice-actions";
import {
  SURVEY_SETTINGS_MENU_NODE_KEY,
  surveySettingsQueryKey,
  toErrorMessage,
  type SurveySettings,
} from "../lib/survey";
import { useSurveyApi } from "../hooks/use-survey-api";
import { t, msg } from "@admin/common/i18n";


type Values = {
  defaultAdminEmail: string;
  maxFileSize: number;
  fileExtensions: string;
  submitterSubject: string;
  submitterText: string;
  submitterHtml: string;
  adminSubject: string;
  adminText: string;
  adminHtml: string;
};

type BasicValues = Pick<Values, "maxFileSize" | "fileExtensions">;
type AdminValues = Pick<Values, "defaultAdminEmail" | "adminSubject" | "adminText" | "adminHtml">;
type SubmitterValues = Pick<Values, "submitterSubject" | "submitterText" | "submitterHtml">;

const hasReference = (...parts: string[]) =>
  parts.some((part) => part.includes("{{reference}}"));

const basicSchema = z.object({
  maxFileSize: z.number().int().min(1).max(25 * 1024 * 1024),
  fileExtensions: z.string().superRefine((value, context) => {
    if (parseExtensions(value)) return;
    context.addIssue({ code: "custom", message: msg("Use * alone, or extensions such as pdf or .png, one per line") });
  }),
});

const adminSchema = z
  .object({
    defaultAdminEmail: z.string().trim().max(254).refine(
      (value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
      msg("Enter an email address"),
    ),
    adminSubject: z.string().min(1).max(998),
    adminText: z.string().min(1),
    adminHtml: z.string().min(1),
  })
  .superRefine((values, context) => {
    if (!hasReference(values.adminSubject, values.adminText, values.adminHtml)) {
      context.addIssue({
        code: "custom",
        path: ["adminSubject"],
        message: msg("Admin email must include {{reference}}"),
      });
    }
  });

const submitterSchema = z
  .object({
    submitterSubject: z.string().min(1).max(998),
    submitterText: z.string().min(1),
    submitterHtml: z.string().min(1),
  })
  .superRefine((values, context) => {
    if (!hasReference(values.submitterSubject, values.submitterText, values.submitterHtml)) {
      context.addIssue({
        code: "custom",
        path: ["submitterSubject"],
        message: msg("Submitter email must include {{reference}}"),
      });
    }
  });

const actions = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: msg("Save settings"), type: "submit", loadingLabel: "Saving..." },
] as const;

const tabTriggerClassName =
  "h-auto min-w-0 flex-none whitespace-normal px-1.5 py-1.5 text-center leading-snug sm:h-[calc(100%-1px)] sm:min-w-min sm:whitespace-nowrap sm:px-2 sm:py-1";

function toValues(settings: SurveySettings): Values {
  const extensions = Array.isArray(settings.fileExtensions) ? settings.fileExtensions : [];
  return {
    defaultAdminEmail: settings.defaultAdminEmail ?? "",
    maxFileSize: settings.maxFileSize,
    fileExtensions: extensions.length ? extensions.join("\n") : "*",
    submitterSubject: settings.notifications.submitterEmail.subject,
    submitterText: settings.notifications.submitterEmail.text,
    submitterHtml: settings.notifications.submitterEmail.html,
    adminSubject: settings.notifications.adminEmail.subject,
    adminText: settings.notifications.adminEmail.text,
    adminHtml: settings.notifications.adminEmail.html,
  };
}

function slices(values: Values) {
  return {
    basic: { maxFileSize: values.maxFileSize, fileExtensions: values.fileExtensions },
    admin: {
      defaultAdminEmail: values.defaultAdminEmail,
      adminSubject: values.adminSubject,
      adminText: values.adminText,
      adminHtml: values.adminHtml,
    },
    submitter: {
      submitterSubject: values.submitterSubject,
      submitterText: values.submitterText,
      submitterHtml: values.submitterHtml,
    },
  };
}

function SurveySettingsTabs({
  siteId,
  settings,
  pending,
  basicFields,
  adminFields,
  submitterFields,
  onSave,
}: {
  siteId: string;
  settings: SurveySettings;
  pending: boolean;
  basicFields: FormFieldSchema<BasicValues>[];
  adminFields: FormFieldSchema<AdminValues>[];
  submitterFields: FormFieldSchema<SubmitterValues>[];
  onSave: (values: Values) => Promise<unknown>;
}) {
  const saved = useMemo(() => toValues(settings), [settings]);
  const savedKey = JSON.stringify(saved);
  const savedRef = useRef(saved);
  const draftRef = useRef(saved);
  const [tab, setTab] = useState("basic");
  const [baselines, setBaselines] = useState(() => slices(saved));
  savedRef.current = saved;

  useEffect(() => {
    draftRef.current = savedRef.current;
    setBaselines(slices(savedRef.current));
  }, [savedKey]);

  const remember = (patch: Partial<Values>) => {
    draftRef.current = { ...draftRef.current, ...patch };
  };

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        setBaselines(slices(draftRef.current));
        setTab(next);
      }}
      className="w-full min-w-0 items-center"
    >
      <TabsList className="grid h-auto w-full min-w-0 max-w-full grid-cols-3 sm:inline-flex sm:w-max sm:max-w-full">
        <TabsTrigger className={tabTriggerClassName} value="basic">{t("Basic")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="admin">{t("Admin")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="submitter">{t("Submitter")}</TabsTrigger>
      </TabsList>
      <TabsContent value="basic" className="w-full max-w-[640px] pt-6">
        <AppForm<BasicValues>
          key={`basic:${savedKey}`}
          schema={basicSchema}
          defaultValues={baselines.basic}
          fields={basicFields}
          actions={actions as unknown as AppFormAction<BasicValues>[]}
          layout={{ columns: 1, maxWidth: "full" }}
          disabled={pending}
          onValuesChange={(values) => remember(values)}
          onSubmit={async (values) => {
            remember(values);
            await onSave(draftRef.current);
          }}
        />
      </TabsContent>
      <TabsContent value="admin" className="w-full max-w-[640px] pt-6">
        <AppForm<AdminValues>
          key={`admin:${savedKey}`}
          schema={adminSchema}
          defaultValues={baselines.admin}
          fields={adminFields}
          actions={actions as unknown as AppFormAction<AdminValues>[]}
          layout={{ columns: 1, maxWidth: "full" }}
          disabled={pending}
          onValuesChange={(values) => remember(values)}
          renderFieldActionBefore={(fieldSchema) =>
            "name" in fieldSchema && fieldSchema.name && fieldSchema.name !== "defaultAdminEmail" ? (
              <SurveyNoticeActions<AdminValues>
                siteId={siteId}
                fieldName={fieldSchema.name}
                disabled={pending}
              />
            ) : null
          }
          onSubmit={async (values) => {
            remember(values);
            await onSave(draftRef.current);
          }}
        />
      </TabsContent>
      <TabsContent value="submitter" className="w-full max-w-[640px] pt-6">
        <AppForm<SubmitterValues>
          key={`submitter:${savedKey}`}
          schema={submitterSchema}
          defaultValues={baselines.submitter}
          fields={submitterFields}
          actions={actions as unknown as AppFormAction<SubmitterValues>[]}
          layout={{ columns: 1, maxWidth: "full" }}
          disabled={pending}
          onValuesChange={(values) => remember(values)}
          renderFieldActionBefore={(fieldSchema) =>
            "name" in fieldSchema && fieldSchema.name ? (
              <SurveyNoticeActions<SubmitterValues>
                siteId={siteId}
                fieldName={fieldSchema.name}
                disabled={pending}
              />
            ) : null
          }
          onSubmit={async (values) => {
            remember(values);
            await onSave(draftRef.current);
          }}
        />
      </TabsContent>
    </Tabs>
  );
}

function parseExtensions(value: string) {
  const tokens = value.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  if (!tokens.length) return ["*"];
  if (tokens.length > 40) return undefined;
  const seen = new Set<string>();
  const list: string[] = [];
  for (const token of tokens) {
    if (token === "*") {
      seen.add("*");
      continue;
    }
    const body = token.replace(/^\.+/, "").toLowerCase();
    if (!/^[a-z0-9]{1,16}$/.test(body)) return undefined;
    const extension = `.${body}`;
    if (seen.has(extension)) continue;
    seen.add(extension);
    list.push(extension);
  }
  if (seen.has("*")) return list.length ? undefined : ["*"];
  return list;
}

export default function SurveySettingsPage() {
  const queryClient = useQueryClient();
  const surveyApi = useSurveyApi(useCmsSite());
  const { isLoading, error } = surveyApi;
  const settingsQuery = useQuery({
    queryKey: surveySettingsQueryKey(surveyApi.siteId),
    queryFn: () => surveyApi.readSettings(),
    enabled: Boolean(surveyApi.siteId),
  });
  const basicFields = useMemo<FormFieldSchema<BasicValues>[]>(
    () => [
      {
        name: "maxFileSize",
        label: msg("Default max file size (bytes)"),
        type: "number",
        props: { min: 1, step: 1 },
      },
      {
        name: "fileExtensions",
        label: msg("File extensions"),
        type: "textarea",
        description: msg("One extension per line, such as pdf or .png. * alone allows every extension. Any other list is required on every upload, and a question can narrow it further."),
        props: { rows: 8 },
      },
    ],
    [],
  );
  const adminFields = useMemo<FormFieldSchema<AdminValues>[]>(
    () => [
      {
        name: "defaultAdminEmail",
        label: "Email",
        type: "input",
        description: msg("Used when a survey does not set its own admin address."),
      },
      { name: "adminSubject", label: msg("Email subject"), type: "textarea" },
      {
        name: "adminText",
        label: msg("Email text"),
        type: "code",
        props: { language: "plaintext", minHeight: 240, wordWrap: true, expandable: false },
      },
      {
        name: "adminHtml",
        label: msg("Email HTML"),
        type: "code",
        props: { language: "html", minHeight: 240, wordWrap: true, expandable: false },
      },
    ],
    [],
  );
  const submitterFields = useMemo<FormFieldSchema<SubmitterValues>[]>(
    () => [
      { name: "submitterSubject", label: msg("Email subject"), type: "textarea" },
      {
        name: "submitterText",
        label: msg("Email text"),
        type: "code",
        props: { language: "plaintext", minHeight: 240, wordWrap: true, expandable: false },
      },
      {
        name: "submitterHtml",
        label: msg("Email HTML"),
        type: "code",
        props: { language: "html", minHeight: 240, wordWrap: true, expandable: false },
      },
    ],
    [],
  );
  const mutation = useMutation({
    mutationFn: (values: Values) => {
      const current = settingsQuery.data;
      const extensions = parseExtensions(values.fileExtensions);
      const email = values.defaultAdminEmail.trim();
      if (!current) throw new Error(msg("Survey settings are not available"));
      if (!extensions) throw new Error(msg("Use * alone, or extensions such as pdf or .png, one per line"));
      if (!Number.isSafeInteger(values.maxFileSize) || values.maxFileSize < 1 || values.maxFileSize > 25 * 1024 * 1024) {
        throw new Error(msg("Default max file size must be a whole number of bytes"));
      }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(msg("Enter an email address"));
      return surveyApi.updateSettings({
        defaultAdminEmail: email || undefined,
        maxFileSize: values.maxFileSize,
        fileExtensions: extensions,
        notifications: {
          submitterEmail: {
            subject: values.submitterSubject,
            text: values.submitterText,
            html: values.submitterHtml,
          },
          adminEmail: {
            subject: values.adminSubject,
            text: values.adminText,
            html: values.adminHtml,
          },
          adminInbox: current.notifications.adminInbox,
        },
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: surveySettingsQueryKey(surveyApi.siteId),
      });
      toast.success(t("Survey settings saved"));
    },
    onError: (err) => toast.error(toErrorMessage(err, msg("Unable to save settings"))),
  });
  const showLoadError = Boolean(error) && !surveyApi.siteId;
  const settings = settingsQuery.data;

  return (
    <AccessPageGuard nodeKey={SURVEY_SETTINGS_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-6">
        <PageHeader
          title={t("Settings")}
          description={t("Upload defaults and emails to the submitter and an admin.")}
        />
        {!surveyApi.siteId && isLoading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading site...")}</p>
        ) : showLoadError ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Site could not be loaded")}</AlertTitle>
            <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
          </Alert>
        ) : !surveyApi.siteId ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("Site could not be loaded")}</p>
        ) : settingsQuery.isError && settings === undefined ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Survey settings unavailable")}</AlertTitle>
            <AlertDescription>{toErrorMessage(settingsQuery.error, "Refresh the page and try again.")}</AlertDescription>
          </Alert>
        ) : !settings ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading survey settings...")}</p>
        ) : (
          <SurveySettingsTabs
            siteId={surveyApi.siteId}
            settings={settings}
            pending={mutation.isPending}
            basicFields={basicFields}
            adminFields={adminFields}
            submitterFields={submitterFields}
            onSave={(values) => mutation.mutateAsync(values)}
          />
        )}
      </div>
    </AccessPageGuard>
  );
}
