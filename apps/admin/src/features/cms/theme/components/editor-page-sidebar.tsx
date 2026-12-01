import { AppForm } from "@admin/common/form/form";
import { useTabsAgent } from "@admin/common/agent/tabs";
import { cmsRecordStatuses, type CmsRecordStatus } from "../../contract/record-status.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import { toast } from "sonner";
import { z } from "zod";
import { cmsEntryApi, type CmsEntry } from "@admin/api/modules/cms-entry";
import type { CmsModule } from "@admin/api/modules/cms-module";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { CustomPropertyValueForm } from "../../form";
import { PageSeoForm } from "../../seo/components/page-seo-form";
import { formatModuleReference } from "../../form/editor-document";
import { queryModuleEntryOptions } from "../../form/module-entry-selector/module-entry-selector-api";
import {
  normalizeCmsRouteKey,
  pageRouteFieldDescription,
  pageRouteKeyError,
} from "../../modules/lib/site-module";
import { templateSelectOptions, type TemplateSelectOption } from "../../modules/lib/template-options";
import { templateContentForCopy, templateForSelection, templateIdAfterPageTemplateChange, templateSwitchKeepsDraft } from "../editor/lifecycle";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { useEditorSession } from "../store/editor-session";
import { SidebarEmptyState, SidebarHeader } from "./editor-primitives";
import { templateSelectControls } from "../../form/cms-feature-form-controls";
import { listAllSiteModules, listAllModuleProperties, listThemeTemplateOptions } from "../../modules/lib/site-modules";
import { t, msg } from "@admin/common/i18n";
import { useCmsSite } from "../../site/site-state";

type ParentEntryValue = { id: string; reference: `module.${string}` } | null;

type PageValues = {
  parentEntryId: ParentEntryValue;
  status: CmsRecordStatus;
  routeKey: string;
  templateKey: string;
  remark: string;
};

const tabTriggerClassName =
  "h-auto w-full min-w-0 whitespace-normal px-1.5 py-1.5 text-center leading-snug";
const pageTabs = ["page", "entry", "seo"] as const;

const pageActions: AppFormAction<PageValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline", className: "w-full" },
  { key: "save", label: "Save", type: "submit", loadingLabel: "Saving...", className: "w-full" },
];

export function PageEditorSidebar({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const { activeSite } = useCmsSite();
  const sessionPhase = useEditorSession((state) => state.phase);
  const theme = useEditorSession((state) => state.theme);
  const selectedPageId = useEditorSession((state) => state.selectedPageId);
  const templates = useEditorSession((state) => state.templates);
  const templateSeeds = useEditorSession((state) => state.templateSeeds);
  const copyTemplate = useEditorSession((state) => state.copyTemplate);
  const deleteTemplate = useEditorSession((state) => state.deleteTemplate);
  const saveTemplateName = useEditorSession((state) => state.saveTemplateName);
  const moduleId = useEditorSession((state) => state.selectedModuleId);
  const syncSavedPage = useEditorSession((state) => state.syncSavedPage);
  const pagesLoading = useEditorSession((state) => state.pagesLoading);
  const pagesError = useEditorSession((state) => state.pagesError);
  const reloadPages = useEditorSession((state) => state.reloadPages);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string>();
  const [entry, setEntry] = useState<CmsEntry>();
  const [module, setModule] = useState<CmsModule>();
  const [modules, setModules] = useState<CmsModule[]>([]);
  const [entryFieldsOpen, setEntryFieldsOpen] = useState(false);
  const [seoOpen, setSeoOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("page");
  const [routeKey, setRouteKey] = useState("");
  const [parentId, setParentId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const pageTemplateKey = useRef<string | undefined>(undefined);
  const parentReferenceKey = module?.parentKey?.trim() || null;
  const parentOwner = parentReferenceKey
    ? modules.find((item) => item.key === parentReferenceKey)
    : undefined;
  const storedParentQuery = useQuery({
    queryKey: ["cms", "site-module-entries", parentOwner?.id, "parent", entry?.parentEntryId],
    queryFn: () => queryModuleEntryOptions({
      moduleId: parentOwner!.id,
      entryIds: [entry!.parentEntryId!],
      page: 1,
      pageSize: 1,
    }),
    enabled: Boolean(parentOwner && entry?.parentEntryId),
  });
  useEffect(() => {
    setActiveTab("page");
    setEntryFieldsOpen(false);
    setSeoOpen(false);
  }, [selectedPageId]);
  const selectTab = (tab: string) => {
    setActiveTab(tab);
    if (tab === "entry") setEntryFieldsOpen(true);
    if (tab === "seo") setSeoOpen(true);
  };
  const agentEnabled = phase === "ready" && !pagesLoading && selectedPageId === entry?.id && moduleId === module?.id && Boolean(entry?.page);
  useTabsAgent({ value: activeTab, tabs: pageTabs, onChange: selectTab, enabled: agentEnabled });
  const definitionsQuery = useQuery({
    queryKey: ["cms", "field", theme?.siteId, moduleId],
    queryFn: () => listAllModuleProperties(theme?.siteId ?? "", moduleId ?? ""),
    enabled: entryFieldsOpen && Boolean(theme?.siteId && moduleId),
  });
  const storedParentListed = Boolean(storedParentQuery.data?.items.some((item) => item.id === entry?.parentEntryId));

  useEffect(() => {
    if (sessionPhase === "init" || pagesLoading) {
      setPhase("loading");
      setError(undefined);
      return;
    }
    if (!selectedPageId || !moduleId || !theme) {
      setPhase("failed");
      setError(!selectedPageId ? pagesError : msg("Module is required"));
      setEntry(undefined);
      return;
    }
    let active = true;
    setPhase("loading");
    setError(undefined);
    void Promise.all([
      cmsEntryApi.read({ entryId: selectedPageId }),
      listAllSiteModules(theme.siteId),
    ]).then(([nextEntry, nextModules]) => {
      const nextModule = nextModules.find((item) => item.id === moduleId);
      if (!nextModule) throw new Error("Module is unavailable");
      if (!active) return;
      if (nextEntry.moduleId !== nextModule.id || !nextEntry.page) throw new Error(msg("Page record is missing"));
      setEntry(nextEntry);
      setModule(nextModule);
      setModules([...nextModules]);
      setRouteKey(nextEntry.page.routeKey);
      setParentId(nextEntry.parentEntryId);
      setPhase("ready");
    }).catch((reason: unknown) => {
      if (!active) return;
      setPhase("failed");
      setEntry(undefined);
      setError(reason instanceof Error ? reason.message : msg("Unable to load the page"));
    });
    return () => {
      active = false;
    };
  }, [attempt, moduleId, pagesError, pagesLoading, selectedPageId, sessionPhase, theme]);

  const moduleKeysById = useMemo(
    () => new Map(modules.map((item) => [item.id, item.key])),
    [modules],
  );
  const templateOptions = useMemo(
    () => templateSelectOptions(templates, templateSeeds),
    [templateSeeds, templates],
  );

  async function editTemplateLabel(template: TemplateSelectOption, label: string) {
    await saveTemplateName(template.id, label);
    void queryClient.invalidateQueries({ queryKey: ["cms", "site-template-options", theme?.siteId] });
  }

  async function copyTemplateFrom(option: TemplateSelectOption, label: string) {
    const source = templates.find((item) => item.id === option.id);
    if (!theme || !entry?.page || !source) throw new Error(msg("Template is required"));
    const saved = await copyTemplate({
      baseTemplateKey: option.baseKey,
      name: label,
      sourceTemplateId: source.id,
      contentJson: templateContentForCopy({
        themeId: theme.id,
        template: source,
        pageId: entry.page.id,
        draft: useEditorContentDraft.getState(),
      }),
    });
    void queryClient.invalidateQueries({ queryKey: ["cms", "site-template-options", theme.siteId] });
    return saved;
  }

  const fields = useMemo<FormFieldSchema<PageValues>[]>(() => {
    if (!entry?.page || !module) return [];
    const home = entry.page.fullPath === "/";
    return [
      ...(parentReferenceKey ? [{
        name: "parentEntryId" as const,
        label: "Parent entry",
        type: "cms-module" as const,
        props: { reference: parentReferenceKey, multiple: false },
        description: parentEntryDescription({
          parentModule: Boolean(parentOwner),
          parentModuleKey: parentReferenceKey,
          holdingStoredParent: Boolean(entry.parentEntryId) && parentId === entry.parentEntryId,
          loadError: storedParentQuery.isError && storedParentQuery.data === undefined,
          loaded: storedParentQuery.data !== undefined,
          storedParentListed,
        }),
      }] : []),
      {
        name: "routeKey",
        label: "Path",
        type: "input",
        placeholder: "/hello-world",
        disabled: home,
        description: home
          ? msg("The home page path stays /.")
          : pageRouteFieldDescription(module.routePrefix, routeKey, entry.id),
      },
      {
        name: "templateKey",
        label: "Template",
        type: "template-select",
        agentInput: templateOptions.length ? z.enum(templateOptions.map(({ key }) => key)) : undefined,
        props: {
          options: templateOptions,
          seeds: templateSeeds,
          onEditLabel: editTemplateLabel,
          onCopy: copyTemplateFrom,
          onDelete: async (option: TemplateSelectOption) => {
            await deleteTemplate(option.id);
            void queryClient.invalidateQueries({ queryKey: ["cms", "site-template-options", theme?.siteId] });
          },
          onValueChange: focusPageTemplate,
        },
      },
      {
        name: "remark",
        label: "Remark",
        type: "textarea",
        placeholder: msg("Internal note"),
      },
      {
        name: "status",
        label: "Status",
        type: "select",
        required: true,
        options: [
          { label: "Active", value: "active" },
          { label: "Inactive", value: "inactive" },
        ],
      },
    ];
  }, [copyTemplateFrom, deleteTemplate, editTemplateLabel, entry, module, parentId, parentOwner, parentReferenceKey, routeKey, storedParentListed, storedParentQuery.data, storedParentQuery.isError, templateOptions, templateSeeds, theme?.siteId]);
  const defaults = useMemo<PageValues | undefined>(() => {
    if (!entry?.page) return undefined;
    return {
      parentEntryId: entry.parentEntryId && parentReferenceKey
        ? { id: entry.parentEntryId, reference: formatModuleReference(parentReferenceKey) }
        : null,
      status: entry.status,
      routeKey: entry.page.routeKey,
      templateKey: entry.page.templateKey,
      remark: entry.remark ?? "",
    };
  }, [entry, parentReferenceKey]);

  return (
    <aside className="w-full">
      <SidebarHeader closeLabel={msg("Close page editor")} description={t("Edit the current page, its entry fields, and SEO")} onClose={onClose} title={t("Edit current page")} />
      {phase === "loading" ? (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Spinner />
          {t("Loading page")}</div>
      ) : phase === "failed" || !entry?.page || !module || !defaults ? (
        <div className="space-y-3 p-4">
          <SidebarEmptyState description={t(error ?? msg("Select a page before editing it."))} title={selectedPageId ? t("Page unavailable") : pagesError ? t("Pages unavailable") : t("No page")} />
          {selectedPageId || pagesError ? <Button className="w-full" onClick={() => { if (selectedPageId) setAttempt((value) => value + 1); else void reloadPages(); }} size="sm" type="button" variant="outline">{t("Retry")}</Button> : null}
        </div>
      ) : (
        <Tabs className="p-4 pb-8" value={activeTab} key={entry.id} onValueChange={selectTab}>
          <TabsList className="mb-4 grid h-auto w-full grid-cols-3">
            <TabsTrigger className={tabTriggerClassName} value="page">{t("Page")}</TabsTrigger>
            <TabsTrigger className={tabTriggerClassName} value="entry">{t("Entry")}</TabsTrigger>
            <TabsTrigger className={tabTriggerClassName} value="seo">{t("SEO")}</TabsTrigger>
          </TabsList>
          <TabsContent className="data-[state=inactive]:hidden" forceMount value="page">
            <AppForm<PageValues>
              key={entry.id}
              agent={{ label: "Theme editor page properties", revision: `${entry.id}:${entry.revision}`, enabled: agentEnabled && activeTab === "page", validate: true }}
              actions={pageActions}
              actionsLayout="stack"
              size="sm"
              defaultValues={defaults}
              fields={fields}
              controls={templateSelectControls.controls}
              layout={{ columns: 1 }}
              onSubmit={async (values) => {
                const publishedThemeId = activeSite?.publishedThemeId;
                if (publishedThemeId && theme?.id !== publishedThemeId && values.templateKey !== entry.page?.templateKey) {
                  const publishedTemplates = await listThemeTemplateOptions(publishedThemeId);
                  if (!publishedTemplates.some((template) => template.key === values.templateKey)) {
                    throw new Error(msg("Publish this theme before assigning this template to the page."));
                  }
                }
                const parentEntryId = values.parentEntryId?.id || null;
                const keepStoredParent = Boolean(entry.parentEntryId) && parentEntryId === entry.parentEntryId && !storedParentListed;
                const saved = await cmsEntryApi.update({ entryId: entry.id,
                  expectedRevision: entry.revision,
                  ...(parentReferenceKey && !keepStoredParent ? { parentEntryId } : {}),
                  status: values.status,
                  remark: values.remark.trim() || null,
                  page: pagePayload(values, module.routePrefix),
                });
                if (!saved.page) throw new Error(msg("Page record is missing"));
                await invalidateResolveCache(queryClient, ["cms-entry"]);
                setEntry(saved);
                setRouteKey(saved.page.routeKey);
                setParentId(saved.parentEntryId);
                const keepTemplate = syncEditorPage(saved, syncSavedPage);
                toast.success(keepTemplate ? t("Page saved. Unsaved edits stayed on this template.") : t("Page saved"));
              }}
              onValuesChange={(values, form) => {
                setRouteKey(values.routeKey);
                setParentId(values.parentEntryId?.id || null);
                const templateKey = form.getValues("templateKey");
                if (!templateKey) return;
                const templateId = templateIdAfterPageTemplateChange({
                  previousKey: pageTemplateKey.current,
                  nextKey: templateKey,
                  templates: useEditorSession.getState().templates,
                });
                pageTemplateKey.current = templateKey;
                focusPageTemplate(templateId);
              }}
              schema={pageSchema(module.routePrefix)}
            />
          </TabsContent>
          {seoOpen ? <TabsContent className="data-[state=inactive]:hidden" forceMount value="seo">
            <PageSeoForm
              agentEnabled={agentEnabled && activeTab === "seo"}
              agentDraftOnly
              actionsLayout="stack"
              moduleId={module.id}
              pageId={entry.page.id}
              siteId={module.siteId}
              size="sm"
            />
          </TabsContent> : null}
          {entryFieldsOpen ? <TabsContent className="data-[state=inactive]:hidden" forceMount value="entry">
            {definitionsQuery.isPending ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{t("Loading page")}</div>
              : definitionsQuery.isError ? <div className="space-y-3">
                <SidebarEmptyState description={t(definitionsQuery.error instanceof Error ? definitionsQuery.error.message : msg("Unable to load the page"))} title={t("Page unavailable")} />
                <Button className="w-full" onClick={() => void definitionsQuery.refetch()} size="sm" type="button" variant="outline">{t("Retry")}</Button>
              </div>
              : <CustomPropertyValueForm
              agentEnabled={agentEnabled && activeTab === "entry"}
              agentDraftOnly
              size="sm"
              actionsLayout="stack"
              definitionOwnerId={module.id}
              definitions={definitionsQuery.data ?? []}
              moduleKeysById={moduleKeysById}
              onSaved={async () => {
                const saved = await cmsEntryApi.read({ entryId: entry.id });
                if (!saved.page) throw new Error(msg("Page record is missing"));
                await invalidateResolveCache(queryClient, ["cms-entry"]);
                setEntry(saved);
                syncSavedPage(savedEditorPage(saved), { preserveTemplate: true });
              }}
              siteId={module.siteId}
              valueOwnerId={entry.id}
              valueOwnerType="siteModuleEntry"
            />}
          </TabsContent> : null}
        </Tabs>
      )}
    </aside>
  );
}

function focusPageTemplate(templateId: string | undefined) {
  if (!templateId || templateId === useEditorSession.getState().selectedTemplateId) return;
  useEditorSession.getState().focusTemplate(templateId);
}

function parentEntryDescription(input: {
  parentModule: boolean;
  parentModuleKey: string;
  holdingStoredParent: boolean;
  loadError: boolean;
  loaded: boolean;
  storedParentListed: boolean;
}) {
  if (!input.parentModule) return t("Parent module {key} is not available.", { key: input.parentModuleKey });
  if (input.holdingStoredParent && input.loadError) return t("The current parent failed to load. Saving keeps it until you choose another entry or no parent.");
  if (input.holdingStoredParent && input.loaded && !input.storedParentListed) {
    return t("The current parent is not an entry in {key}. Saving keeps it until you choose another entry or no parent.", { key: input.parentModuleKey });
  }
  return t("Choose an entry from {key}.", { key: input.parentModuleKey });
}

function pageSchema(routePrefix: string) {
  return z.object({
    parentEntryId: z.preprocess(
      (value) => (value && typeof value === "object" ? value : null),
      z.object({
        id: z.string().min(1),
        reference: z.custom<`module.${string}`>((value) => typeof value === "string" && value.startsWith("module.")),
      }).nullable(),
    ),
    status: z.enum(cmsRecordStatuses),
    routeKey: z.string().trim().max(255).superRefine((value, context) => {
      const message = pageRouteKeyError(value, routePrefix);
      if (!message) return;
      context.addIssue({ code: "custom", message });
    }),
    templateKey: z.string().trim().min(1, msg("Template is required")),
    remark: z.string().trim().max(500),
  });
}

function pagePayload(values: PageValues, routePrefix: string) {
  const message = pageRouteKeyError(values.routeKey, routePrefix);
  if (message) throw new Error(message);
  const routeKey = values.routeKey.trim();
  return {
    routeKey: routeKey ? normalizeCmsRouteKey(routeKey) : "",
    templateKey: values.templateKey.trim(),
  };
}

function savedEditorPage(saved: CmsEntry) {
  if (!saved.page) throw new Error(msg("Page record is missing"));
  return {
    id: saved.id,
    pageId: saved.page.id,
    title: saved.display?.trim() || saved.page.fullPath,
    path: saved.page.fullPath,
    remark: saved.remark,
    templateKey: saved.page.templateKey,
    createdAt: saved.createdAt,
    sortOrder: saved.sortOrder,
  };
}

function syncEditorPage(saved: CmsEntry, syncSavedPage: ReturnType<typeof useEditorSession.getState>["syncSavedPage"]) {
  const editorPage = savedEditorPage(saved);
  const session = useEditorSession.getState();
  const module = session.modules.find((item) => item.id === session.selectedModuleId);
  const nextTemplate = templateForSelection(session.templates, module, editorPage);
  const keepTemplate = templateSwitchKeepsDraft({
    selectedTemplateId: session.selectedTemplateId,
    nextTemplateId: nextTemplate?.id,
    draft: useEditorContentDraft.getState(),
  });
  syncSavedPage(editorPage, keepTemplate ? { preserveTemplate: true } : undefined);
  return keepTemplate;
}
