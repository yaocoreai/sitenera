import { SummaryListItemActions } from "@admin/common/form/summary-list-item-actions";
import { ObjectSummaryMedia } from "@admin/common/form/object/object-summary-media";
import type { FormObjectSummaryImage } from "@admin/common/form/types";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { Button } from "@admin/common/ui/button";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { FormFieldBody, FormFieldHeader, FormMessage } from "@admin/common/ui/form";
import { cn } from "@admin/common/utils/style";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  type DragEndEvent,
  type DragStartEvent,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ReactNode } from "react";
import { useState } from "react";
import { GripVertical, Plus } from "lucide-react";
import { t, useUiLabel } from "@admin/common/i18n";


export type CmsReferenceValueItem = {
  key: string;
  title: string;
  editable?: boolean;
  /** Sits before the title and stays visible when the title truncates. */
  titleLeading?: ReactNode;
  description?: string;
  image?: FormObjectSummaryImage;
  icon?: ReactNode;
  /** Fills the summary frame. Used for video and poster thumbnails. */
  media?: ReactNode;
};

type ReferenceCardProps = {
  item: CmsReferenceValueItem;
  fallbackAlt: string;
  disabled: boolean;
  removable: boolean;
  showDragHandle: boolean;
  sortable: boolean;
  canCopy: boolean;
  canPreview: boolean;
  onPreview?: () => void;
  onCopy: () => void;
  onEdit: () => void;
  onRemove: () => void;
};

function ReferenceCardContent({
  item,
  fallbackAlt,
  disabled,
  removable,
  canCopy,
  canPreview,
  onPreview,
  onCopy,
  onEdit,
  onRemove,
  dragHandle,
}: Omit<ReferenceCardProps, "sortable" | "showDragHandle"> & {
  dragHandle?: ReactNode;
}) {
  const media = (
    <ObjectSummaryMedia
      image={item.image}
      icon={item.icon}
      media={item.media}
      fallbackAlt={fallbackAlt}
    />
  );
  return (
    <Card className="gap-0 rounded-lg py-0">
      <CardHeader
        className="items-center px-2.5 py-2"
        style={{ gridTemplateRows: "auto", rowGap: 0 }}
      >
        <div className="flex min-w-0 self-center items-center gap-2">
          {canPreview && onPreview ? (
            <button
              type="button"
              className="cursor-pointer rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t("Preview {title}", { title: item.title })}
              onClick={onPreview}
            >
              {media}
            </button>
          ) : (
            media
          )}
          <div className="min-w-0">
            <CardTitle className="flex min-w-0 items-center gap-1 text-sm">
              {item.titleLeading ? (
                <span className="inline-flex shrink-0">{item.titleLeading}</span>
              ) : null}
              <span className="min-w-0 truncate">{item.title}</span>
            </CardTitle>
            {item.description ? (
              <CardDescription className="truncate text-xs">
                {t(item.description)}
              </CardDescription>
            ) : null}
          </div>
        </div>
        <CardAction className="row-span-1 flex self-center items-center gap-1">
          <SummaryListItemActions
            disabled={disabled}
            canPreview={canPreview}
            canCopy={canCopy}
            canEdit={item.editable !== false}
            canDelete={removable}
            onPreview={onPreview}
            onCopy={onCopy}
            onEdit={onEdit}
            onDelete={onRemove}
          />
          {dragHandle}
        </CardAction>
      </CardHeader>
    </Card>
  );
}

function SortableReferenceCard(props: ReferenceCardProps) {
  const dragDisabled = props.disabled || !props.sortable;
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: props.item.key, disabled: dragDisabled });

  return (
    <div
      ref={setNodeRef}
      className={cn(
        isDragging &&
          "rounded-lg border border-dashed border-primary/40 bg-muted/40",
      )}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <div className={cn(isDragging && "invisible")}>
        <ReferenceCardContent
          {...props}
          dragHandle={
            props.showDragHandle ? (
              <Button
                ref={setActivatorNodeRef}
                type="button"
                variant="ghost"
                size="xs"
                disabled={dragDisabled}
                aria-label={t("Reorder {fallbackAlt}", { fallbackAlt: props.fallbackAlt })}
                className="touch-none cursor-grab active:cursor-grabbing disabled:cursor-default"
                {...attributes}
                {...listeners}
              >
                <GripVertical />
              </Button>
            ) : undefined
          }
        />
      </div>
    </div>
  );
}

export type CmsReferenceAddMenuItem = Readonly<{
  key?: string;
  label: string;
  translateLabel?: boolean;
  description?: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect?: () => void;
  children?: readonly Readonly<{
    label: string;
    description?: string;
    disabled?: boolean;
    onSelect: () => void;
  }>[];
}>;

export function CmsReferenceValueField({
  items,
  fieldLabel,
  fieldDescription,
  required,
  itemLabel,
  multiple,
  disabled,
  canAdd,
  canRemove = () => true,
  canCopy = () => true,
  addLabel,
  addMenu,
  emptyText,
  onAdd,
  canPreview = () => false,
  onPreview,
  onCopy,
  onEdit,
  onRemove,
  onReorder,
}: {
  items: CmsReferenceValueItem[];
  fieldLabel: string;
  fieldDescription?: string;
  required?: boolean;
  itemLabel: string;
  multiple: boolean;
  disabled: boolean;
  canAdd: boolean;
  canRemove?: (index: number) => boolean;
  canCopy?: (index: number) => boolean;
  addLabel: string;
  addMenu?: readonly CmsReferenceAddMenuItem[];
  emptyText: string;
  onAdd?: () => void;
  canPreview?: (index: number) => boolean;
  onPreview?: (index: number) => void;
  onCopy: (index: number) => void;
  onEdit: (index: number) => void;
  onRemove: (index: number) => void;
  onReorder: (from: number, to: number) => void;
}) {
  const uiLabel = useUiLabel();
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const sortable = multiple && items.length > 1;
  const showDragHandle = multiple;
  const activeIndex = items.findIndex((item) => item.key === activeId);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;
  const finishDrag = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    if (!over || active.id === over.id) return;
    const from = items.findIndex((item) => item.key === active.id);
    const to = items.findIndex((item) => item.key === over.id);
    if (from >= 0 && to >= 0) onReorder(from, to);
  };
  const startDrag = ({ active }: DragStartEvent) => setActiveId(String(active.id));

  const cards = items.map((item, index) => (
    <SortableReferenceCard
      key={item.key}
      item={item}
      fallbackAlt={t("{item} {count}", { item: t(itemLabel), count: multiple ? index + 1 : "" }).trim()}
      disabled={disabled}
      removable={canRemove(index)}
      canCopy={canCopy(index)}
      canPreview={canPreview(index)}
      showDragHandle={showDragHandle}
      sortable={sortable}
      onPreview={onPreview ? () => onPreview(index) : undefined}
      onCopy={() => onCopy(index)}
      onEdit={() => onEdit(index)}
      onRemove={() => {
        if (canRemove(index)) onRemove(index);
      }}
    />
  ));

  const addActionLabel = t(addLabel);
  const addTrailing =
    canAdd && addMenu?.length ? (
      <DropdownMenu>
        <LabelIconTooltip label={addActionLabel}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              disabled={disabled}
              aria-label={addActionLabel}
            >
              <Plus />
            </Button>
          </DropdownMenuTrigger>
        </LabelIconTooltip>
        <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
          {addMenu.map((item) => {
            const itemKey = item.key ?? `${item.label}:${item.description ?? ""}`;
            const itemLabelText = item.translateLabel === false ? item.label : uiLabel(item.label);
            const itemDescription = item.description;
            const content = item.children?.length ? (
              <DropdownMenuSub key={itemKey}>
                <DropdownMenuSubTrigger disabled={disabled || item.disabled}>
                  <span>{itemLabelText}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-72 w-56 overflow-y-auto">
                  {item.children.map((child) => (
                    <DropdownMenuItem
                      key={`${child.label}:${child.description ?? ""}`}
                      disabled={disabled || child.disabled}
                      onSelect={() => {
                        window.setTimeout(child.onSelect, 0);
                      }}
                    >
                      <span className="min-w-0 truncate">
                        {uiLabel(child.label)}
                        {child.description ? (
                          <span className="ml-1 text-muted-foreground">
                            ({child.description})
                          </span>
                        ) : null}
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : (
              <DropdownMenuItem
                key={itemKey}
                disabled={disabled || item.disabled || !item.onSelect}
                onSelect={() => {
                  if (!item.onSelect) return;
                  window.setTimeout(item.onSelect, 0);
                }}
              >
                <span className="min-w-0 truncate">
                  {itemLabelText}
                  {itemDescription ? (
                    <span className="ml-1 text-muted-foreground">
                      ({itemDescription})
                    </span>
                  ) : null}
                </span>
              </DropdownMenuItem>
            );
            return item.separatorBefore ? (
              <div key={`sep-${itemKey}`}>
                <DropdownMenuSeparator />
                {content}
              </div>
            ) : (
              content
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : canAdd && onAdd ? (
      <LabelIconTooltip label={addActionLabel}>
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          disabled={disabled}
          aria-label={addActionLabel}
          onClick={onAdd}
        >
          <Plus />
        </Button>
      </LabelIconTooltip>
    ) : null;

  return (
    <>
      <FormFieldHeader
        label={fieldLabel}
        required={required}
        description={fieldDescription}
        trailing={addTrailing}
      />
      <FormFieldBody>
        {items.length > 0 ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={startDrag}
            onDragEnd={finishDrag}
            onDragCancel={() => setActiveId(null)}
          >
            <SortableContext
              items={items.map((item) => item.key)}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-2">{cards}</div>
            </SortableContext>
            <DragOverlay>
              {activeItem ? (
                <ReferenceCardContent
                  item={activeItem}
                  fallbackAlt={t("{item} {count}", { item: t(itemLabel), count: activeIndex + 1 })}
                  disabled
                  removable={false}
                  canCopy={false}
                  canPreview={false}
                  onCopy={() => undefined}
                  onEdit={() => undefined}
                  onRemove={() => undefined}
                  dragHandle={
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      tabIndex={-1}
                      className="cursor-grabbing"
                    >
                      <GripVertical />
                    </Button>
                  }
                />
              ) : null}
            </DragOverlay>
          </DndContext>
        ) : (
          <div className="rounded-lg border border-dashed p-6 text-center">
            <p className="text-sm text-muted-foreground">{t(emptyText)}</p>
          </div>
        )}
        <FormMessage />
      </FormFieldBody>
    </>
  );
}
