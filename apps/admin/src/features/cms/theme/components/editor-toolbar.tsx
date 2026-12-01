import { useRef, type ReactNode } from "react";
import {
    ArrowLeft,
    Undo2,
    Redo2,
    Check,
    ChevronDown,
    Boxes,
    Eraser,
    Layers2,
    LayoutGrid,
    ListPlus,
    Monitor,
    Palette,
    PanelLeft,
    LayoutTemplate,
    Plus,
    Settings2,
    Languages,
    Share,
    SquarePen,
    SquarePlus,
    ChevronFirst,
    ChevronLeft,
    ChevronRight,
} from "lucide-react";
import { Button } from "@admin/common/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { Separator } from "@admin/common/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@admin/common/ui/tooltip";
import { cn } from "@admin/common/utils/style";
import { TooltipIconButton } from "./editor-primitives";
import { t, useUiText, msg } from "@admin/common/i18n";
import { cmsModuleKindHasPages, cmsModuleKindLabel } from "../../contract/module-kind.ts";
import type {
    DiyViewport,
    ViewportOption,
} from "./types";
import type { SectionDefinition } from "../data/settings";

export type EditorModuleOption = {
    id: string;
    name: string;
    type: string;
};

export type EditorSurface = "editor" | "canvas";

export type EditorSidebar =
    | "layout"
    | "template"
    | "module"
    | "page"
    | "page-locale"
    | "page-switch"
    | "canvas-page"
    | "publish"
    | "template-slots"
    | "add-component";

export function EditorToolbar({
    activeSidebar,
    isSaving,
    isNavigationOpen,
    navigationLabel = "Page navigation",
    localeLabel,
    pageName,
    pageRemark,
    pagePosition,
    showPageControls = true,
    moduleName,
    modules,
    selectedModuleId,
    errorTemplateSelected = false,
    canvasAddDisabled = false,
    canvasModuleIds = [],
    configureTemplateDisabled = false,
    onAddAllModules,
    onAddAllComponents,
    onAddThemePreview,
    onClearCanvas,
    onChooseCanvasModule,
    onOpenComponentPicker,
    allSectionTypes,
    canvasElementCount,
    onConfigureTemplate,
    onSelectModule,
    onSelectErrorTemplate,
    onFirstPage,
    onPreviousPage,
    onNextPage,
    onEditorOpen,
    onPreview,
    onNavigationToggle,
    onReturn,
    onSurfaceToggle,
    onCanvasSave,
    canvasSaveDisabled = true,
    canvasSaving = false,
    onUndo,
    onRedo,
    undoDisabled,
    redoDisabled,
    surface,
    onViewportChange,
    viewport,
    viewportError,
    viewportOptions,
}: Readonly<{
    activeSidebar: EditorSidebar | null;
    isSaving: boolean;
    isNavigationOpen: boolean;
    navigationLabel?: string;
    localeLabel?: string;
    pageName?: string;
    pageRemark?: string | null;
    pagePosition?: { current: number; total: number };
    showPageControls?: boolean;
    moduleName?: string;
    modules: readonly EditorModuleOption[];
    selectedModuleId: string | null;
    errorTemplateSelected?: boolean;
    canvasAddDisabled?: boolean;
    canvasModuleIds?: readonly string[];
    configureTemplateDisabled?: boolean;
    onAddAllModules: () => void;
    onAddAllComponents: () => void;
    onAddThemePreview?: () => void;
    onClearCanvas: () => void;
    onChooseCanvasModule: (moduleId: string) => void;
    onOpenComponentPicker: () => void;
    allSectionTypes: readonly SectionDefinition[];
    canvasElementCount: number;
    onConfigureTemplate: () => void;
    onSelectModule: (moduleId: string) => void;
    onSelectErrorTemplate: () => void;
    onFirstPage?: () => void;
    onPreviousPage?: () => void;
    onNextPage?: () => void;
    onEditorOpen: (sidebar: EditorSidebar) => void;
    onPreview: () => void;
    onNavigationToggle: () => void;
    onReturn: () => void;
    onSurfaceToggle: () => void;
    onCanvasSave?: () => void;
    canvasSaveDisabled?: boolean;
    canvasSaving?: boolean;
    onUndo?: () => void;
    onRedo?: () => void;
    undoDisabled?: boolean;
    redoDisabled?: boolean;
    surface: EditorSurface;
    onViewportChange: (viewport: DiyViewport) => void;
    viewport: DiyViewport;
    viewportError?: string;
    viewportOptions: ViewportOption[];
}>) {
    return (
        <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3">
            <div className="scroll-fade-x flex h-full min-w-0 flex-1 items-center justify-between gap-3 overflow-x-auto">
                <div className="flex shrink-0 items-center gap-1">
                    <TooltipIconButton label={t("Return to admin")} onClick={onReturn} size="icon-sm">
                        <ArrowLeft className="size-4" />
                    </TooltipIconButton>
                    {surface === "editor" ? (
                        <>
                    <TooltipIconButton
                        className="cursor-grab"
                        label={t(navigationLabel)}
                        data-editor-navigation-toggle
                        onClick={onNavigationToggle}
                        pressed={isNavigationOpen}
                        size="icon-sm"
                    >
                        <PanelLeft className="size-4" />
                    </TooltipIconButton>
                    <Separator className="mx-2 h-5" orientation="vertical" />
                    <ModuleMenu
                        errorTemplateSelected={errorTemplateSelected}
                        moduleName={moduleName}
                        modules={modules}
                        onSelectErrorTemplate={onSelectErrorTemplate}
                        onSelectModule={onSelectModule}
                        selectedModuleId={selectedModuleId}
                    />
                    <TooltipIconButton
                        className="cursor-grab"
                        label={t("Edit current module")}
                        onClick={() => onEditorOpen("module")}
                        pressed={activeSidebar === "module"}
                        size="icon-sm"
                    >
                        <SquarePen className="size-4" />
                    </TooltipIconButton>
                    {showPageControls ? (
                        <>
                            <ToolbarTooltip detail={pageRemark} label="Switch page">
                                <Button
                                    className={cn(
                                        "w-auto shrink-0 gap-2 whitespace-nowrap",
                                        activeSidebar === "page-switch" ? "bg-muted" : "",
                                    )}
                                    onClick={() => onEditorOpen("page-switch")}
                                    size="sm"
                                    type="button"
                                    variant="outline"
                                >
                                    <Layers2 className="size-4 shrink-0" />
                                    <span>{pageName || t("No page")}</span>
                                    {pageRemark ? <span className="max-w-48 truncate text-muted-foreground">{pageRemark}</span> : null}
                                    <ChevronDown className="size-4 shrink-0" />
                                </Button>
                            </ToolbarTooltip>
                            <TooltipIconButton
                                className="cursor-grab"
                                label={t("Edit current page")}
                                onClick={() => onEditorOpen("page")}
                                pressed={activeSidebar === "page"}
                                size="icon-sm"
                            >
                                <SquarePen className="size-4" />
                            </TooltipIconButton>
                            <ToolbarTooltip label="Page slots by language">
                                <Button
                                    className={cn(
                                        "w-auto shrink-0 gap-2 whitespace-nowrap",
                                        activeSidebar === "page-locale" ? "bg-muted" : "",
                                    )}
                                    onClick={() => onEditorOpen("page-locale")}
                                    size="sm"
                                    type="button"
                                    variant="outline"
                                >
                                    <Languages className="size-4 shrink-0" />
                                    <span className="max-w-36 truncate">{localeLabel || t("Language")}</span>
                                    <ChevronDown className="size-4 shrink-0" />
                                </Button>
                            </ToolbarTooltip>
                        </>
                    ) : null}
                        </>
                    ) : (
                        <CanvasAddMenu
                            allSectionTypes={allSectionTypes}
                            canvasElementCount={canvasElementCount}
                            disabled={canvasAddDisabled}
                            modules={modules}
                            onAddAllComponents={onAddAllComponents}
                            onAddThemePreview={onAddThemePreview}
                            onAddAllModules={onAddAllModules}
                            onClearCanvas={onClearCanvas}
                            onOpenComponentPicker={onOpenComponentPicker}
                            onChooseModule={onChooseCanvasModule}
                            placedModuleIds={canvasModuleIds}
                        />
                    )}
                    {surface === "editor" && showPageControls ? (
                        <>
                            <Separator className="mx-2 h-5" orientation="vertical" />
                            <TooltipIconButton disabled={!onFirstPage} label={t("Go to first page")} onClick={onFirstPage} size="icon-sm">
                                <ChevronFirst className="size-4" />
                            </TooltipIconButton>
                            <TooltipIconButton disabled={!onPreviousPage} label={t("Previous page")} onClick={onPreviousPage} size="icon-sm">
                                <ChevronLeft className="size-4" />
                            </TooltipIconButton>
                            {pagePosition ? (
                                <span className="whitespace-nowrap px-1 text-sm tabular-nums text-muted-foreground">
                                    {pagePosition.current} / {pagePosition.total}
                                </span>
                            ) : null}
                            <TooltipIconButton disabled={!onNextPage} label={t("Next page")} onClick={onNextPage} size="icon-sm">
                                <ChevronRight className="size-4" />
                            </TooltipIconButton>
                        </>
                    ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    <TooltipIconButton
                        className="cursor-grab"
                        label={t("Configure theme")}
                        onClick={() => onEditorOpen("layout")}
                        pressed={activeSidebar === "layout"}
                        size="icon-sm"
                    >
                        <Settings2 className="size-4" />
                    </TooltipIconButton>
                    {surface === "editor" ? (
                        <>
                            <TooltipIconButton
                                className="cursor-grab"
                                disabled={configureTemplateDisabled}
                                label={t("Configure template")}
                                onClick={onConfigureTemplate}
                                pressed={activeSidebar === "template"}
                                size="icon-sm"
                            >
                                <LayoutTemplate className="size-4" />
                            </TooltipIconButton>
                        </>
                    ) : null}
                    <Separator className="mx-2 h-5" orientation="vertical" />
                    <ViewportMenu
                        onViewportChange={onViewportChange}
                        viewport={viewport}
                        viewportError={viewportError}
                        viewportOptions={viewportOptions}
                    />
                    <TooltipIconButton
                        label={surface === "canvas" ? msg("Show editor") : msg("Show canvas")}
                        onClick={onSurfaceToggle}
                        pressed={surface === "canvas"}
                        size="icon-sm"
                    >
                        <LayoutGrid className="size-4" />
                    </TooltipIconButton>
                </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
                {surface === "canvas" ? (
                    <>
                        <Separator className="mx-2 h-5" orientation="vertical" />
                        <TooltipIconButton
                            className="cursor-grab"
                            disabled={canvasSaveDisabled || canvasSaving || !onCanvasSave}
                            label={canvasSaving ? "Saving..." : "Save"}
                            onClick={onCanvasSave}
                            pressed={canvasSaving}
                            size="icon-sm"
                        >
                            <Check className="size-4" />
                        </TooltipIconButton>
                    </>
                ) : null}
                {surface === "editor" ? (
                    <>
                        <Separator className="mx-2 h-5" orientation="vertical" />
                        {onUndo && onRedo ? (
                            <>
                                <TooltipIconButton disabled={undoDisabled} label={msg("Undo")} onClick={onUndo} size="icon-sm">
                                    <Undo2 className="size-4" />
                                </TooltipIconButton>
                                <TooltipIconButton disabled={redoDisabled} label={msg("Redo")} onClick={onRedo} size="icon-sm">
                                    <Redo2 className="size-4" />
                                </TooltipIconButton>
                            </>
                        ) : null}
                        <TooltipIconButton className="cursor-grab" label={t("Preview")} onClick={onPreview} size="icon-sm">
                            <Share className="size-4" />
                        </TooltipIconButton>
                        <TooltipIconButton className="cursor-grab" label={t("Publish")} onClick={() => onEditorOpen("publish")} pressed={activeSidebar === "publish" || isSaving} size="icon-sm">
                            <Check className="size-4" />
                        </TooltipIconButton>
                    </>
                ) : null}
            </div>
        </header>
    );
}

function ToolbarTooltip({
    children,
    detail,
    label,
}: Readonly<{
    children: ReactNode;
    detail?: string | null;
    label: string;
}>) {
    const text = t(label);
    return (
        <Tooltip>
            <TooltipTrigger asChild>{children}</TooltipTrigger>
            <TooltipContent side="bottom">
                {detail ? (
                    <span className="flex max-w-64 flex-col gap-1 text-left">
                        <span>{text}</span>
                        <span className="font-normal whitespace-normal opacity-80">{detail}</span>
                    </span>
                ) : text}
            </TooltipContent>
        </Tooltip>
    );
}

function CanvasAddMenu({
    allSectionTypes,
    canvasElementCount,
    disabled,
    modules,
    onAddAllComponents,
    onAddThemePreview,
    onAddAllModules,
    onClearCanvas,
    onOpenComponentPicker,
    onChooseModule,
    placedModuleIds,
}: Readonly<{
    allSectionTypes: readonly SectionDefinition[];
    canvasElementCount: number;
    disabled: boolean;
    modules: readonly EditorModuleOption[];
    onAddAllComponents: () => void;
    onAddThemePreview?: () => void;
    onAddAllModules: () => void;
    onClearCanvas: () => void;
    onOpenComponentPicker: () => void;
    onChooseModule: (moduleId: string) => void;
    placedModuleIds: readonly string[];
}>) {
    const pageModules = modules.filter((module) => cmsModuleKindHasPages(module.type));
    const placed = new Set(placedModuleIds);
    const canAddModule = pageModules.some((module) => !placed.has(module.id));
    const hasComponents = allSectionTypes.length > 0;
    const pageModulesLabel = t("Page modules");
    const componentsLabel = t("Components");
    const openingPicker = useRef(false);
    const trigger = (
        <DropdownMenuTrigger asChild>
            <Button
                aria-label={t("Add to canvas")}
                data-canvas-picker-trigger
                className="aria-expanded:bg-accent aria-expanded:text-accent-foreground"
                disabled={disabled}
                size="icon-sm"
                type="button"
                variant="outline"
            >
                <Plus className="size-4" />
            </Button>
        </DropdownMenuTrigger>
    );
    return (
        <DropdownMenu>
            <ToolbarTooltip label="Add to canvas">
                {disabled ? <span className="inline-flex">{trigger}</span> : trigger}
            </ToolbarTooltip>
            <DropdownMenuContent
                align="start"
                className="w-60 max-w-[calc(100vw-1.5rem)]"
                collisionPadding={12}
                onCloseAutoFocus={(event) => {
                    if (!openingPicker.current) return;
                    event.preventDefault();
                    openingPicker.current = false;
                    requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-component-search]")?.focus());
                }}
                sideOffset={6}
            >
                {pageModules.length > 0 ? (
                    <>
                        <DropdownMenuGroup aria-label={pageModulesLabel}>
                            <DropdownMenuLabel className="text-xs text-muted-foreground">{pageModulesLabel}</DropdownMenuLabel>
                            {pageModules.map((module) => (
                                <DropdownMenuItem key={module.id} onSelect={() => onChooseModule(module.id)}>
                                    <span className="min-w-0 truncate" title={module.name}>{module.name}</span>
                                </DropdownMenuItem>
                            ))}
                            <DropdownMenuItem disabled={!canAddModule} onSelect={onAddAllModules}>
                                <ListPlus aria-hidden="true" />
                                {t("Add all modules")}
                            </DropdownMenuItem>
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator />
                    </>
                ) : null}
                <DropdownMenuGroup aria-label={componentsLabel}>
                    <DropdownMenuLabel className="text-xs text-muted-foreground">{componentsLabel}</DropdownMenuLabel>
                    <DropdownMenuItem disabled={!hasComponents} onSelect={() => {
                        openingPicker.current = true;
                        onOpenComponentPicker();
                    }}>
                        <SquarePlus aria-hidden="true" />
                        {t("Add component")}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={!hasComponents} onSelect={onAddAllComponents}>
                        <LayoutGrid aria-hidden="true" />
                        {t("Add all components")}
                    </DropdownMenuItem>
                </DropdownMenuGroup>
                {onAddThemePreview ? (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={onAddThemePreview}>
                            <Palette aria-hidden="true" />
                            {t("Theme style guide")}
                        </DropdownMenuItem>
                    </>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={canvasElementCount === 0} onSelect={onClearCanvas} variant="destructive">
                    <Eraser aria-hidden="true" />
                    {t("Clear canvas")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function ModuleMenu({
    errorTemplateSelected,
    moduleName,
    modules,
    onSelectErrorTemplate,
    onSelectModule,
    selectedModuleId,
}: Readonly<{
    errorTemplateSelected: boolean;
    moduleName?: string;
    modules: readonly EditorModuleOption[];
    onSelectErrorTemplate: () => void;
    onSelectModule: (moduleId: string) => void;
    selectedModuleId: string | null;
}>) {
    const switchableModules = modules.filter((module) => module.type !== "model");
    return (
        <DropdownMenu>
            <ToolbarTooltip label={msg("Select module")}>
                <DropdownMenuTrigger asChild>
                    <Button
                        className="w-auto shrink-0 gap-2 whitespace-nowrap"
                        size="sm"
                        type="button"
                        variant="outline"
                    >
                        <Boxes className="size-4 shrink-0" />
                        <span>{errorTemplateSelected ? "Error" : moduleName || t("No module")}</span>
                        <ChevronDown className="size-4 shrink-0" />
                    </Button>
                </DropdownMenuTrigger>
            </ToolbarTooltip>
            <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                    onValueChange={onSelectModule}
                    value={errorTemplateSelected ? "" : selectedModuleId ?? ""}
                >
                    {switchableModules.map((module) => (
                        <DropdownMenuRadioItem key={module.id} value={module.id}>
                            <span className="truncate">{module.name}</span>
                            <span className="text-xs text-muted-foreground">{t(cmsModuleKindLabel(module.type))}</span>
                        </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
                {switchableModules.length ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem className="pl-8" onSelect={onSelectErrorTemplate}>
                    {errorTemplateSelected ? <Check className="absolute left-2 size-4" /> : null}
                    <span>Error</span>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function ViewportMenu({
    onViewportChange,
    viewport,
    viewportError,
    viewportOptions,
}: Readonly<{
    onViewportChange: (viewport: DiyViewport) => void;
    viewport: DiyViewport;
    viewportError?: string;
    viewportOptions: ViewportOption[];
}>) {
    const uiText = useUiText();
    const unavailable = viewportOptions.length === 0;
    const selected = viewportOptions.find((option) => option.key === viewport) ?? viewportOptions[0];
    const Icon = selected?.icon ?? Monitor;
    const trigger = (
        <DropdownMenuTrigger asChild>
            <Button
                className="w-auto shrink-0 gap-2"
                disabled={unavailable}
                size="sm"
                type="button"
                variant="outline"
            >
                <Icon className="size-4 shrink-0" />
                <span>{selected?.label ? uiText(selected.label) : viewportError ? t(viewportError) : t("Viewport")}</span>
                {selected ? <span className="text-muted-foreground">{selected.width}</span> : null}
                <ChevronDown className="size-4 shrink-0" />
            </Button>
        </DropdownMenuTrigger>
    );
    return (
        <DropdownMenu>
            <ToolbarTooltip label={msg("Preview size")}>
                {unavailable ? <span className="inline-flex">{trigger}</span> : trigger}
            </ToolbarTooltip>
            <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup onValueChange={onViewportChange} value={selected?.key ?? ""}>
                    {viewportOptions.map((option) => {
                        const OptionIcon = option.icon;
                        return (
                            <DropdownMenuRadioItem key={option.key} value={option.key}>
                                <OptionIcon className="size-4" />
                                <span>{uiText(option.label)}</span>
                                <span className="text-muted-foreground">{option.width}</span>
                            </DropdownMenuRadioItem>
                        );
                    })}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
