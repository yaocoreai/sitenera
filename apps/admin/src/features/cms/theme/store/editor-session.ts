import { create } from "zustand";
import { beginThemeManifest, peekThemeManifest, type TemplateSeed } from "../data/settings";
import { loadEditorInit, copyTemplateInstance, deleteTemplateInstance as removeTemplateInstance, listModulePages, renameTemplateInstance, saveTemplateContent as writeTemplateContent, saveThemeContent, type EditorModule, type EditorPage, type EditorTheme, type TemplateInstance } from "../data/template-instances";
import type { ThemeViewportDefinition } from "../data/viewport";
import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { failedPageLoadKeepsSelection, moduleReselectLeavesError, moduleSwitchStartsLoad, resolveCurrentModule, resolveCurrentPage, selectedTemplateIdAfterModuleReplace, selectedTemplateIdForPage, templateAfterPageLoad, templateDirectoryKey, templateForSelection, templateIdAfterPageLoad, writeModuleLocation, writePageLocation, type EditorPhase } from "../editor/lifecycle";
import { findTemplateSeed } from "../../contract/manifest.ts";
import { msg } from "@admin/common/i18n";

type EditorSessionState = {
  phase: EditorPhase;
  error?: string;
  theme?: EditorTheme;
  themeViewport?: ThemeViewportDefinition;
  modules: EditorModule[];
  templates: TemplateInstance[];
  templateSeeds: readonly TemplateSeed[];
  pages: EditorPage[];
  selectedModuleId: string | null;
  selectedTemplateId: string | null;
  selectedPageId: string | null;
  contentLocale?: string;
  pagesError?: string;
  pagesLoading: boolean;
  pagesOwnerId: string | null;
  init: (siteId: string, themeId: string) => Promise<void>;
  switchModule: (moduleId: string, pageId?: string | null) => void;
  focusTemplate: (templateId: string) => void;
  switchPage: (pageId: string) => void;
  setContentLocale: (locale: string) => void;
  replaceModule: (module: EditorModule, options?: { preserveTemplate?: boolean }) => void;
  syncSavedPage: (page: EditorPage, options?: { preserveTemplate?: boolean }) => void;
  reloadPages: () => Promise<void>;
  copyTemplate: (input: { baseTemplateKey: string; name: string; sourceTemplateId: string; contentJson?: string }) => Promise<TemplateInstance>;
  deleteTemplate: (templateId: string) => Promise<void>;
  saveTemplateName: (templateId: string, name: string) => Promise<void>;
  saveTemplateContent: (templateId: string, contentJson: string, translationJson: string) => Promise<void>;
  saveLayoutContent: (contentJson: string, translationJson: string) => Promise<void>;
  retry: () => Promise<void>;
};

let initRequest = 0;
let pageRequest = 0;
let initArgs: { siteId: string; themeId: string } | undefined;
let ongoingInit: { key: string; promise: Promise<void> } | undefined;
let templateDirectories: readonly string[] = [];

function withTemplateDirectory(template: TemplateInstance) {
  const definitionKey = findTemplateSeed(template.key, peekThemeManifest()?.templateSeeds)?.key
    ?? templateDirectoryKey(template.key, templateDirectories);
  return definitionKey === template.definitionKey ? template : { ...template, definitionKey };
}

type EditorSessionSet = (
  partial: Partial<EditorSessionState> | ((state: EditorSessionState) => Partial<EditorSessionState>),
) => void;

async function startEditorInit(set: EditorSessionSet, siteId: string, themeId: string, request: number, pagesToken: number) {
  set({
    phase: "init",
    error: undefined,
    theme: undefined,
    themeViewport: undefined,
    modules: [],
    templates: [],
    pages: [],
    selectedModuleId: null,
    selectedTemplateId: null,
    selectedPageId: null,
    contentLocale: undefined,
    pagesError: undefined,
    pagesLoading: false,
    pagesOwnerId: null,
  });
  if (!themeId) {
    set({ phase: "failed", error: msg("Theme is required") });
    return;
  }
  if (!siteId) {
    set({ phase: "failed", error: msg("Site is required") });
    return;
  }
  initArgs = { siteId, themeId };
  try {
    const [loaded, manifest] = await Promise.all([
      loadEditorInit(siteId, themeId),
      beginThemeManifest(),
    ]);
    if (request !== initRequest) return;
    const query = new URLSearchParams(window.location.search);
    const previewError = query.get("preview") === "error";
    const module = resolveCurrentModule(loaded.modules, query.get("moduleKey"));
    let pages: EditorPage[] = [];
    let pagesError: string | undefined;
    if (module && cmsModuleKindHasPages(module.type)) {
      try {
        pages = await listModulePages(module.id);
      } catch (error) {
        pagesError = error instanceof Error ? error.message : msg("Unable to load pages");
      }
    }
    if (request !== initRequest || pagesToken !== pageRequest) return;
    templateDirectories = manifest.templates.map((item) => item.key);
    const templates = loaded.templates.map(withTemplateDirectory);
    const page = module && cmsModuleKindHasPages(module.type)
      ? query.get("pageId")
        ? resolveCurrentPage(pages, query.get("pageId"))
        : pages.find((item) => item.path === query.get("pagePath")) ?? resolveCurrentPage(pages, null)
      : undefined;
    const template = previewError
      ? templates.find((item) => item.key === errorTemplateKey)
      : templateForSelection(templates, module, page);
    writeModuleLocation(module, previewError ? "error" : undefined);
    writePageLocation(page);
    set({
      phase: "ready",
      error: undefined,
      theme: loaded.theme,
      themeViewport: manifest.viewport,
      modules: loaded.modules,
      templates,
      templateSeeds: manifest.templateSeeds,
      pages,
      selectedModuleId: module?.id ?? null,
      selectedTemplateId: selectedTemplateIdForPage(template),
      selectedPageId: page?.id ?? null,
      contentLocale: undefined,
      pagesError,
      pagesLoading: false,
      pagesOwnerId: module && cmsModuleKindHasPages(module.type) ? module.id : null,
    });
  } catch (error) {
    if (request !== initRequest) return;
    set({
      phase: "failed",
      error: error instanceof Error ? error.message : msg("Unable to load the theme"),
    });
  }
}

export const useEditorSession = create<EditorSessionState>((set, get) => ({
  phase: "init",
  modules: [],
  templates: [],
  templateSeeds: [],
  pages: [],
  selectedModuleId: null,
  selectedTemplateId: null,
  selectedPageId: null,
  pagesLoading: false,
  pagesOwnerId: null,
  init: (siteId, themeId) => {
    const key = `${siteId}\0${themeId}`;
    if (ongoingInit?.key === key) return ongoingInit.promise;
    const request = ++initRequest;
    const pagesToken = ++pageRequest;
    const promise = startEditorInit(set, siteId, themeId, request, pagesToken);
    ongoingInit = { key, promise };
    void promise.finally(() => {
      if (ongoingInit?.promise === promise) ongoingInit = undefined;
    });
    return promise;
  },
  switchModule: (moduleId, pageId = null) => {
    const state = get();
    if (state.phase !== "ready") return;
    const module = state.modules.find((item) => item.id === moduleId);
    if (!module) return;
    if (moduleSwitchStartsLoad(state.selectedModuleId, module.id)) {
      writeModuleLocation(module);
      set({ selectedModuleId: module.id, contentLocale: undefined, pagesError: undefined, pagesLoading: true });
      void loadModulePageList(cmsModuleKindHasPages(module.type) ? module.id : undefined, pageId, module);
      return;
    }
    if (pageId) {
      const target = state.pages.find((item) => item.id === pageId);
      if (target) get().switchPage(target.id);
      return;
    }
    const errorTemplateSelected = state.templates.find((item) => item.id === state.selectedTemplateId)?.key === errorTemplateKey;
    if (!moduleReselectLeavesError(state.selectedModuleId, module.id, errorTemplateSelected)) return;
    const page = state.pages.find((item) => item.id === state.selectedPageId);
    writeModuleLocation(module);
    set({ selectedTemplateId: selectedTemplateIdForPage(templateForSelection(state.templates, module, page)) });
  },
  focusTemplate: (templateId) => {
    const { phase, templates, modules, selectedModuleId } = get();
    if (phase !== "ready") return;
    const template = templates.find((item) => item.id === templateId);
    if (!template) return;
    const module = modules.find((item) => item.id === selectedModuleId);
    writeModuleLocation(module, template.key === errorTemplateKey ? "error" : undefined);
    set({ selectedTemplateId: template.id });
  },
  switchPage: (pageId) => {
    const { phase, pages, templates, modules, selectedModuleId } = get();
    if (phase !== "ready") return;
    const page = pages.find((item) => item.id === pageId);
    if (!page) return;
    const module = modules.find((item) => item.id === selectedModuleId);
    const template = templateForSelection(templates, module, page);
    writeModuleLocation(module);
    writePageLocation(page);
    set({
      selectedPageId: page.id,
      selectedTemplateId: selectedTemplateIdForPage(template),
      ...(page.id === get().selectedPageId ? {} : { contentLocale: undefined }),
    });
  },
  setContentLocale: (locale) => {
    if (get().phase !== "ready") return;
    const contentLocale = locale.trim().toLowerCase() || undefined;
    if (contentLocale === get().contentLocale) return;
    set({ contentLocale });
  },
  replaceModule: (module, options) => {
    set((state) => {
      const selectedTemplateId = options?.preserveTemplate ? undefined : selectedTemplateIdAfterModuleReplace({
        selectedPageId: state.selectedPageId,
        selectedTemplateKey: state.templates.find((item) => item.id === state.selectedTemplateId)?.key,
        nextDefaultTemplateKey: module.defaultTemplateKey,
        templates: state.templates,
      });
      return {
        modules: state.modules.map((item) => item.id === module.id ? module : item),
        ...(selectedTemplateId ? { selectedTemplateId } : {}),
      };
    });
  },
  syncSavedPage: (page, options) => {
    const { pages, selectedPageId, templates, modules, selectedModuleId } = get();
    if (!pages.some((item) => item.id === page.id)) return;
    const module = modules.find((item) => item.id === selectedModuleId);
    const followTemplate = !options?.preserveTemplate && selectedPageId === page.id;
    const template = followTemplate ? templateForSelection(templates, module, page) : undefined;
    if (selectedPageId === page.id) {
      writePageLocation(page);
      if (!options?.preserveTemplate) writeModuleLocation(module);
    }
    set({
      pages: pages.map((item) => item.id === page.id ? page : item),
      ...(followTemplate ? { selectedTemplateId: selectedTemplateIdForPage(template) } : {}),
    });
  },
  reloadPages: async () => {
    const { phase, modules, selectedModuleId, pages, selectedPageId } = get();
    if (phase !== "ready") return;
    const module = modules.find((item) => item.id === selectedModuleId);
    const current = pages.find((item) => item.id === selectedPageId);
    await loadModulePageList(module && cmsModuleKindHasPages(module.type) ? module.id : undefined, current?.id ?? null, module);
  },
  copyTemplate: async (input) => {
    const { phase, theme, templateSeeds } = get();
    if (phase !== "ready" || !theme || !templateSeeds.some((seed) => seed.instanceKey === input.baseTemplateKey)) {
      throw new Error(msg("Choose a base template"));
    }
    const copied = withTemplateDirectory(await copyTemplateInstance(theme.id, input));
    set((state) => state.phase === "ready" && state.theme?.id === theme.id && !state.templates.some((item) => item.id === copied.id)
      ? { templates: [...state.templates, copied] }
      : state);
    return copied;
  },
  deleteTemplate: async (templateId) => {
    const { phase, theme, templates } = get();
    const template = templates.find((item) => item.id === templateId);
    if (phase !== "ready" || !theme || !template || template.themeId !== theme.id) throw new Error(msg("Template is required"));
    await removeTemplateInstance(template);
    set((state) => {
      if (state.phase !== "ready" || state.theme?.id !== theme.id) return {};
      const selectedTemplateId = state.selectedTemplateId === template.id
        ? state.templates.find((item) => item.key === findTemplateSeed(template.key, state.templateSeeds)?.instanceKey)?.id ?? null
        : state.selectedTemplateId;
      return {
        templates: state.templates.filter((item) => item.id !== template.id),
        selectedTemplateId,
      };
    });
  },
  saveTemplateName: async (templateId, name) => {
    const { phase, theme, templates } = get();
    const template = templates.find((item) => item.id === templateId);
    if (phase !== "ready" || !theme || !template || template.themeId !== theme.id) throw new Error(msg("Template is required"));
    const saved = withTemplateDirectory(await renameTemplateInstance(template, name));
    set((state) => state.phase === "ready" && state.theme?.id === theme.id
      ? { templates: state.templates.map((item) => item.id === saved.id ? saved : item) }
      : state);
  },
  saveTemplateContent: async (templateId, contentJson, translationJson) => {
    const { phase, theme, templates } = get();
    const template = templates.find((item) => item.id === templateId);
    if (phase !== "ready" || !theme || !template || template.themeId !== theme.id) throw new Error(msg("Template is required"));
    const saved = withTemplateDirectory(await writeTemplateContent(template, contentJson, translationJson));
    set((state) => state.phase === "ready" && state.theme?.id === theme.id
      ? { templates: state.templates.map((item) => item.id === saved.id ? saved : item) }
      : state);
  },
  saveLayoutContent: async (contentJson, translationJson) => {
    const { phase, theme } = get();
    if (phase !== "ready" || !theme) throw new Error(msg("Theme is required"));
    const saved = await saveThemeContent(theme, contentJson, translationJson);
    set((state) => state.phase === "ready" && state.theme?.id === theme.id ? { theme: saved } : state);
  },
  retry: async () => {
    if (!initArgs?.siteId || !initArgs.themeId) return;
    await get().init(initArgs.siteId, initArgs.themeId);
  },
}));

function templateForLoadedPages(module: EditorModule | undefined, page: EditorPage | undefined) {
  const preview = new URLSearchParams(window.location.search).get("preview");
  return templateAfterPageLoad(useEditorSession.getState().templates, module, page, preview);
}

async function loadModulePageList(moduleId: string | undefined, preferredPageId: string | null, module: EditorModule | undefined) {
  const request = ++pageRequest;
  if (!moduleId || !module) {
    writePageLocation(undefined);
    const template = templateForLoadedPages(module, undefined);
    useEditorSession.setState({
      pages: [],
      selectedPageId: null,
      selectedTemplateId: selectedTemplateIdForPage(template),
      pagesError: undefined,
      pagesLoading: false,
      pagesOwnerId: null,
    });
    return;
  }
  useEditorSession.setState({ pagesError: undefined, pagesLoading: true });
  const templateAtStart = useEditorSession.getState().selectedTemplateId;
  const selectedPageAtStart = useEditorSession.getState().selectedPageId;
  const sameModule = useEditorSession.getState().pagesOwnerId === moduleId;
  try {
    const pages = await listModulePages(moduleId);
    if (request !== pageRequest) return;
    const page = resolveCurrentPage(pages, preferredPageId);
    const template = templateForLoadedPages(module, page);
    writePageLocation(page);
    const templateNow = useEditorSession.getState().selectedTemplateId;
    useEditorSession.setState({
      pages,
      selectedPageId: page?.id ?? null,
      selectedTemplateId: templateIdAfterPageLoad({
        templateAtStart,
        templateNow,
        nextTemplateId: selectedTemplateIdForPage(template),
        samePage: sameModule && page?.id === selectedPageAtStart && selectedPageAtStart !== null,
      }),
      pagesError: undefined,
      pagesLoading: false,
      pagesOwnerId: moduleId,
    });
  } catch (error) {
    if (request !== pageRequest) return;
    const pagesError = error instanceof Error ? error.message : msg("Unable to load pages");
    if (failedPageLoadKeepsSelection(useEditorSession.getState().pagesOwnerId, moduleId)) {
      useEditorSession.setState({ pagesError, pagesLoading: false });
      return;
    }
    writePageLocation(undefined);
    const template = templateForLoadedPages(module, undefined);
    useEditorSession.setState({
      pages: [],
      selectedPageId: null,
      selectedTemplateId: templateIdAfterPageLoad({
        templateAtStart,
        templateNow: useEditorSession.getState().selectedTemplateId,
        nextTemplateId: selectedTemplateIdForPage(template),
        samePage: false,
      }),
      pagesError,
      pagesLoading: false,
      pagesOwnerId: moduleId,
    });
  }
}
