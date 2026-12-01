import { useLayoutEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  GripVertical,
  MoreHorizontal,
  Plus,
  X,
  ClipboardCopy,
  ClipboardPaste,
  Eye,
  EyeOff,
  Trash2,
} from "lucide-react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { TooltipProvider } from "@admin/common/ui/tooltip";
import { Button } from "@admin/common/ui/button";
import { cn } from "@admin/common/utils/style";
import { effectivePageHiddens, readStoredHiddens, sectionKey, storedHiddenSignature } from "../data/slot-navigation";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { SidebarEmptyState, SidebarHeader, TooltipIconButton } from "./editor-primitives";
import { type DiySection, type DiySlot } from "./types";
import { t, useUiText, msg, T } from "@admin/common/i18n";

function storedSectionId(sections: readonly DiySection[], key: string) {
  const section = sections.find((item) => sectionKey(item.scope, item.slot, item.id) === key);
  if (!section) throw new Error(msg("Component order is invalid"));
  return section.id;
}

type EditorNavigationSidebarProps = {
  definitionStatus: "idle" | "loading" | "ready" | "failed";
  emptyTitle?: string;
  emptyDescription?: string;
  definitionError?: string;
  selectedSectionId: string | null;
  revealSectionRequest?: number;
  selectedSlotId: DiySlot | null;
  sectionOrder: string[];
  sections: DiySection[];
  slots: Array<{ key: DiySlot; scope: DiySection["scope"]; label: string; max?: number; available: boolean }>;
  onAddComponent: (slot: DiySlot, trigger: HTMLButtonElement) => void;
  onSelect: (sectionId: string) => void;
  onDeleteSection: (sectionId: string) => void;
  onRemoveSlotSections: (slot: DiySlot) => void;
  onCopySections: (sections: readonly DiySection[]) => void;
  onPasteSections: (slot: DiySlot, scope: DiySection["scope"]) => void;
  onLocateSection: (sectionId: string) => void;
  onLocateSlot: (slot: DiySlot) => void;
  onRetryDefinitions: () => void;
  onReorderSections: (scope: DiySection["scope"], slot: DiySlot, newOrder: string[]) => void;
  onClose: () => void;
  title?: string;
  description?: string;
  closeLabel?: string;
};

function SectionItem({
  section,
  isSelected,
  previewHidden = false,
  onSelect,
  canPaste = false,
  onCopy,
  onPaste,
  onToggleVisibility,
  onDelete,
  visibilityDisabled = false,
}: {
  section: { id: string; label: string; scope: DiySection["scope"]; slot: string };
  isSelected: boolean;
  previewHidden?: boolean;
  onSelect?: () => void;
  canPaste?: boolean;
  onCopy?: () => void;
  onPaste?: () => void;
  onToggleVisibility?: () => void;
  onDelete?: () => void;
  visibilityDisabled?: boolean;
}) {
  const uiText = useUiText();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: sectionKey(section.scope, section.slot, section.id),
  });

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
    zIndex: isDragging ? 1 : undefined,
  };

  return (
    <div
      className={cn(
        "group flex h-10 w-full items-center justify-between gap-2 rounded-sm px-2 text-left text-sm transition-colors",
        isSelected && "bg-muted/80",
        isDragging && "z-10 bg-background shadow-lg",
        !isDragging && "hover:bg-muted/50",
      )}
      ref={setNodeRef}
      style={style}
    >
      <div
        {...attributes}
        {...listeners}
        className="flex shrink-0 cursor-grab items-center justify-center p-1 -ml-1"
      >
        <GripVertical className="size-4 shrink-0 text-muted-foreground/50 active:text-primary" />
      </div>
      <button
        aria-current={isSelected || undefined}
        className={cn(
          "min-w-0 flex-1 cursor-grab scroll-mt-12 truncate text-left transition-colors",
          previewHidden && !isSelected ? "text-muted-foreground" : isSelected ? "font-medium text-primary" : "text-foreground",
        )}
        onClick={onSelect}
        type="button"
      >
        {uiText(section.label)}
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {onCopy && onPaste && (
          <ClipboardMenu
            canCopy
            canPaste={canPaste}
            label={msg("Copy or paste component")}
            onCopy={onCopy}
            onPaste={onPaste}
          />
        )}
        <TooltipIconButton
          className="cursor-grab"
          disabled={visibilityDisabled}
          label={visibilityDisabled ? t("Show slot") : previewHidden ? t("Show component") : t("Hide component")}
          onClick={onToggleVisibility}
          pressed={previewHidden}
        >
          {previewHidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </TooltipIconButton>
        <TooltipIconButton
          className="cursor-grab"
          label={t("Delete")}
          onClick={onDelete}
        >
          <X className="size-4" />
        </TooltipIconButton>
      </div>
    </div>
  );
}

export function EditorNavigationSidebar({
  definitionStatus,
  emptyTitle,
  emptyDescription,
  definitionError,
  selectedSectionId,
  revealSectionRequest,
  selectedSlotId,
  sectionOrder,
  sections,
  slots,
  onAddComponent,
  onSelect,
  onDeleteSection,
  onRemoveSlotSections,
  onCopySections,
  onPasteSections,
  onLocateSlot,
  onRetryDefinitions,
  onReorderSections,
  onClose,
  title = "Page navigation",
  description = "Manage page sections here",
  closeLabel = msg("Close page navigation"),
}: EditorNavigationSidebarProps) {
  const sidebar = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!selectedSectionId || definitionStatus !== "ready") return;
    sidebar.current?.querySelector('button[aria-current="true"]')?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [definitionStatus, revealSectionRequest, sections, selectedSectionId]);

  const hiddenKey = useEditorContentDraft((state) => storedHiddenSignature(state.layoutJson, state.templateJson, state.pageJson, state.slots));
  const slotCounts = useEditorContentDraft(useShallow((state) =>
    Object.fromEntries(state.slots.map((slot) => [`${slot.scope}:${slot.key}`, state.sectionCount(slot)]))));
  const pageReady = hiddenKey.startsWith("1");
  const hidden = useMemo(() => {
    const state = useEditorContentDraft.getState();
    return {
      layout: readStoredHiddens(state.layoutJson),
      template: readStoredHiddens(state.templateJson),
      page: effectivePageHiddens(state.pageJson, state.templateJson, state.slots),
    };
  }, [hiddenKey]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const activeSection = sections.find((section) => sectionKey(section.scope, section.slot, section.id) === active.id);
    const overSection = sections.find((section) => sectionKey(section.scope, section.slot, section.id) === over.id);
    if (!activeSection || !overSection || activeSection.scope !== overSection.scope || activeSection.slot !== overSection.slot) return;
    const slotOrder = sectionOrder.filter((id) => {
      const section = sections.find((item) => sectionKey(item.scope, item.slot, item.id) === id);
      return section?.scope === activeSection.scope && section.slot === activeSection.slot;
    });
    const oldIndex = slotOrder.indexOf(active.id as string);
    const newIndex = slotOrder.indexOf(over.id as string);
    if (oldIndex < 0 || newIndex < 0) return;
    onReorderSections(activeSection.scope, activeSection.slot, arrayMove(slotOrder, oldIndex, newIndex).map((id) => storedSectionId(sections, id)));
  }

  return (
    <TooltipProvider>
      <aside className="w-full" ref={sidebar}>
        <SidebarHeader closeLabel={closeLabel} description={description} onClose={onClose} title={title} />
        <div className="flex flex-col gap-2 pb-8">
          {definitionStatus === "failed" ? (
            <div className="flex flex-col items-center gap-3 px-4 py-8">
              <SidebarEmptyState
                className="py-0"
                description={t(definitionError ?? msg("Unable to load Theme definitions."))}
                title={t("Unable to load page slots")}
              />
              <Button onClick={onRetryDefinitions} size="sm" type="button" variant="outline">
                {t("Retry")}</Button>
            </div>
          ) : definitionStatus !== "ready" ? (
            <SidebarEmptyState
              className="py-8"
              description={t("Loading Theme definitions and page slots.")}
              title={t("Loading page slots")}
            />
          ) : slots.length === 0 ? (
            <SidebarEmptyState
              className="py-8"
              description={emptyDescription ?? t("The current theme and template do not define any slots.")}
              title={emptyTitle ?? t("No page slots")}
            />
          ) : <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
            {slots.map((slot) => {
              const slotId = slot.key;
              const sectionsInSlot = sectionOrder
                .map((id) => sections.find((section) => sectionKey(section.scope, section.slot, section.id) === id))
                .filter((section): section is NonNullable<typeof section> => !!section && section.scope === slot.scope && section.slot === slotId);
              const count = slotCounts[`${slot.scope}:${slotId}`] ?? sectionsInSlot.length;
              const canPaste = slot.available && (slot.scope !== "page" || pageReady) && (slot.max === undefined || count < slot.max);

              const isSlotSelected = selectedSlotId === slotId;
              const slotHidden = hidden[slot.scope].has(slotId);
              const canHide = slot.scope !== "page" || pageReady;

              return (
                <div className="flex flex-col" key={`${slot.scope}:${slotId}`}>
                  <div className="sticky top-0 flex items-center justify-between border-b bg-background py-3 px-4">
                    <button
                      aria-pressed={isSlotSelected}
                      className={cn(
                        "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left text-sm transition-[color,font-weight]",
                        isSlotSelected ? "font-bold text-primary" : "font-normal hover:text-primary",
                        !isSlotSelected && slotHidden && "text-muted-foreground",
                      )}
                      onClick={() => onLocateSlot(slotId)}
                      type="button"
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "h-3.5 w-1 shrink-0 rounded-xs",
                          isSlotSelected ? "bg-primary" : "bg-primary/60",
                        )}
                      />
                      <span className="min-w-0 truncate">
                        {t(slot.label)}{!slot.available && <span className="ml-1 font-normal text-muted-foreground">{t("Unavailable")}</span>}
                      </span>
                    </button>
                    <div className="flex items-center gap-1">
                      <ClipboardMenu
                        canCopy={count > 0 && sectionsInSlot.length === count}
                        canPaste={canPaste}
                        canRemoveAll={count > 0}
                        label={msg("Slot actions")}
                        onCopy={() => onCopySections(sectionsInSlot)}
                        onPaste={() => onPasteSections(slotId, slot.scope)}
                        onRemoveAll={() => onRemoveSlotSections(slotId)}
                      />
                      <TooltipIconButton
                        className="cursor-grab"
                        disabled={!canHide}
                        label={slotHidden ? t("Show slot") : t("Hide slot")}
                        onClick={() => {
                          if (canHide) useEditorContentDraft.getState().toggleHidden(slot.scope, slotId);
                        }}
                        pressed={slotHidden}
                      >
                        {slotHidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                      </TooltipIconButton>
                      <TooltipIconButton
                        className="cursor-grab"
                        disabled={!slot.available}
                        label={t("Add component")}
                        id={`editor-add-${encodeURIComponent(slot.scope)}-${encodeURIComponent(slotId)}`}
                        onClick={(event) => onAddComponent(slotId, event.currentTarget)}
                      >
                        <Plus className="size-4" />
                      </TooltipIconButton>
                    </div>
                  </div>

                  <div className={cn("flex flex-col p-2 min-h-[40px]", slotHidden && "opacity-50")}>
                    {sectionsInSlot.length > 0 ? (
                      <SortableContext
                        items={sectionsInSlot.map((section) => sectionKey(section.scope, section.slot, section.id))}
                        strategy={verticalListSortingStrategy}
                      >
                        {sectionsInSlot.map((section) => (
                          <SectionItem
                            key={sectionKey(section.scope, section.slot, section.id)}
                            isSelected={selectedSectionId === sectionKey(section.scope, section.slot, section.id)}
                            canPaste={canPaste}
                            onCopy={() => onCopySections([section])}
                            onPaste={() => onPasteSections(slotId, slot.scope)}
                            onDelete={() => onDeleteSection(sectionKey(section.scope, section.slot, section.id))}
                            onSelect={() => onSelect(sectionKey(section.scope, section.slot, section.id))}
                            onToggleVisibility={() => {
                              if (slotHidden || (section.scope === "page" && !pageReady)) return;
                              useEditorContentDraft.getState().toggleHidden(section.scope, `${section.slot}:${section.id}`);
                            }}
                            previewHidden={slotHidden || hidden[section.scope].has(`${section.slot}:${section.id}`)}
                            section={section}
                            visibilityDisabled={slotHidden || (section.scope === "page" && !pageReady)}
                          />
                        ))}
                      </SortableContext>
                    ) : (
                      <SidebarEmptyState />
                    )}
                  </div>
                </div>
              );
            })}
          </DndContext>}
        </div>
      </aside>
    </TooltipProvider>
  );
}

function ClipboardMenu({
  canCopy,
  canPaste,
  canRemoveAll = false,
  label,
  onCopy,
  onPaste,
  onRemoveAll,
}: {
  canCopy: boolean;
  canPaste: boolean;
  canRemoveAll?: boolean;
  label: string;
  onCopy: () => void;
  onPaste: () => void;
  onRemoveAll?: () => void;
}) {
  const actionLabel = t(label);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={actionLabel} className="cursor-grab" size="icon-xs" type="button" variant="outline">
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={!canCopy} onSelect={onCopy}>
          <ClipboardCopy />
          <T>Copy</T>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canPaste} onSelect={onPaste}>
          <ClipboardPaste />
          <T>Paste</T>
        </DropdownMenuItem>
        {onRemoveAll ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!canRemoveAll} onSelect={onRemoveAll} variant="destructive">
              <Trash2 />
              <T>Remove all</T>
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

