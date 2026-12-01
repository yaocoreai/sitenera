import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useRef, useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";
import { GripVertical } from "lucide-react";

import { useCompositeAgentControl } from "@admin/common/form/composite-agent";
import { useOptionalCompositeHost } from "@admin/common/form/composite-host-context";
import { useFormDraftReorder, useFormDraftSource, useTrackedFormDraftTarget } from "@admin/common/form/form-draft-source";
import { locateFormListItem } from "@admin/common/form/form-draft-merge";
import { readFormFieldValue, withFormPathValue } from "@admin/common/form/form-path";
import { useStoredFieldValue } from "@admin/common/form/form-value-subscription";
import {
  joinBindingPath,
  useBindingPathPrefix,
} from "@admin/common/form/field-chrome-context";
import { openObjectEditor } from "@admin/common/form/object";
import { ObjectSummaryMedia, SummaryLine } from "@admin/common/form/object/object-summary-media";
import {
  formArrayLiveLeaf,
  copyFormArrayItem,
  ensureFormArrayItemIdentity,
  findFormObjectStorageIndex,
  isFormObjectValue,
  mergeFormArrayItemDraft,
  moveFormArrayItem,
  numberFormArrayItems,
  normalizeFormArrayLimit,
  normalizeFormArrayValue,
  sameFormObjectSummary,
} from "@admin/common/form/object/object-control-utils";
import {
  SummaryListItemActions,
} from "@admin/common/form/summary-list-item-actions";
import type {
  FormArrayControlProps,
  FormControlComponentProps,
  FormControlRegistry,
  FormObjectSummaryValue,
  FormObjectValue,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@admin/common/ui/alert-dialog";
import { ArrayAddButton, ArrayEmptyState, ArrayListCard } from "./list";
import { Button } from "@admin/common/ui/button";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
import {
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from "@admin/common/ui/form";
import { cn } from "@admin/common/utils/style";
import { t, useUiText } from "@admin/common/i18n";

function resolveDefaultItem<TValues extends FieldValues>(
  props: FormArrayControlProps<TValues>,
  values: TValues,
  index: number,
) {
  const value =
    typeof props.defaultValue === "function"
      ? props.defaultValue(values, index)
      : props.defaultValue;

  return isFormObjectValue(value) ? { ...value } : {};
}

function resolveSummary<TValues extends FieldValues>(
  props: FormArrayControlProps<TValues>,
  value: FormObjectValue,
  values: TValues,
  index: number,
  fallbackTitle: string,
): FormObjectSummaryValue {
  const summary =
    typeof props.summary === "function"
      ? props.summary(value, values, index)
      : props.summary;

  return (
    summary ?? { title: t("{item} {count}", { item: fallbackTitle, count: index + 1 }) }
  );
}

function itemActionLabel(uiText: (value: string) => string, template: string | undefined, fallback: string, itemLabel: string) {
  const pattern = template?.trim() ? template : fallback;
  if (!/\{(itemLabel|item|label|value)\}/.test(pattern)) return t(pattern);
  const item = itemLabel.trim() ? uiText(itemLabel) : itemLabel;
  return t(pattern, { itemLabel: item, item, label: item, value: item });
}

function readArrayItems<TValues extends FieldValues>(
  raw: unknown,
  readItem: FormArrayControlProps<TValues>["readItem"],
) {
  if (!readItem) return normalizeFormArrayValue(raw);
  return Array.isArray(raw) ? raw.map((item) => readItem(item)) : [];
}

function resolveItemCapability<TValues extends FieldValues>(
  capability: FormArrayControlProps<TValues>["editable"],
  value: FormObjectValue,
  values: TValues,
  index: number,
) {
  return typeof capability === "function"
    ? capability(value, values, index)
    : (capability ?? true);
}

type ArrayItemCardProps<TValues extends FieldValues> = {
  id: string;
  index: number;
  value: FormObjectValue;
  values: TValues;
  fieldLabel: string;
  props: FormArrayControlProps<TValues>;
  disabled: boolean;
  showDragHandle: boolean;
  sortable: boolean;
  editable: boolean;
  copyable: boolean;
  removable: boolean;
  onEdit: () => void;
  onCopy: () => void;
  onRemove: () => void;
};

function ArrayItemCard<TValues extends FieldValues>({
  id,
  index,
  value,
  values,
  fieldLabel,
  props,
  disabled,
  showDragHandle,
  sortable,
  editable,
  copyable,
  removable,
  onEdit,
  onCopy,
  onRemove,
}: ArrayItemCardProps<TValues>) {
  const uiText = useUiText();
  const itemName = uiText(fieldLabel);
  const dragDisabled = disabled || !sortable;
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled: dragDisabled });
  const summary = resolveSummary(props, value, values, index, itemName);

  return (
    <div
      ref={setNodeRef}
      className={cn(
        isDragging &&
          "rounded-lg border border-dashed border-primary/40 bg-muted/40",
      )}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
    >
      <ArrayListCard
        summary={summary}
        fallbackAlt={t("{item} {count}", { item: itemName, count: index + 1 })}
        className={isDragging ? "invisible" : undefined}
        onEdit={editable && !disabled ? onEdit : undefined}
      >
        {props.renderItemAction?.(value, index, disabled)}
        <SummaryListItemActions
          disabled={disabled}
          canCopy={copyable}
          canEdit={editable}
          canDelete={removable}
          onCopy={onCopy}
          onEdit={onEdit}
          onDelete={onRemove}
        />
        {showDragHandle ? (
          <Button
            ref={setActivatorNodeRef}
            type="button"
            variant="ghost"
            size="xs"
            disabled={dragDisabled}
            aria-label={t("Reorder {fieldLabel} {position}", { fieldLabel: itemName, position: index + 1 })}
            className="touch-none cursor-grab active:cursor-grabbing disabled:cursor-default"
            {...attributes}
            {...listeners}
          >
            <GripVertical />
          </Button>
        ) : null}
      </ArrayListCard>
    </div>
  );
}

function ArrayItemDragOverlay<TValues extends FieldValues>({
  index,
  value,
  values,
  fieldLabel,
  props,
}: Pick<
  ArrayItemCardProps<TValues>,
  "index" | "value" | "values" | "fieldLabel" | "props"
>) {
  const itemName = useUiText()(fieldLabel);
  const summary = resolveSummary(props, value, values, index, itemName);

  return (
    <Card className="pointer-events-none gap-0 rounded-lg py-0 shadow-lg ring-1 ring-primary/20">
      <CardHeader
        className="items-center px-2.5 py-2"
        style={{ gridTemplateRows: "auto", rowGap: 0 }}
      >
        <div className="flex min-w-0 self-center items-center gap-2">
          <ObjectSummaryMedia
            image={summary.image}
            icon={summary.icon}
            media={summary.media}
            fallbackAlt={t("{item} {count}", { item: itemName, count: index + 1 })}
          />
          <div className="min-w-0">
            <CardTitle className="min-w-0 text-sm">
              <SummaryLine className="truncate">{summary.title}</SummaryLine>
            </CardTitle>
            {summary.description ? (
              <CardDescription className="min-w-0 text-xs">
                <SummaryLine className="truncate">{summary.description}</SummaryLine>
              </CardDescription>
            ) : null}
          </div>
        </div>
        <CardAction className="row-span-1 flex self-center items-center">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            tabIndex={-1}
            className="cursor-grabbing"
          >
            <GripVertical />
          </Button>
        </CardAction>
      </CardHeader>
    </Card>
  );
}

export default function FormArrayControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
  controls,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const { control, getValues } = methods;
  const editor = useOptionalCompositeHost();
  const parentBindingPath = useBindingPathPrefix();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const props = (fieldSchema.props ??
    {}) as unknown as FormArrayControlProps<TValues>;
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const uiText = useUiText();
  const [pendingRemove, setPendingRemove] = useState<{ items: FormObjectValue[]; index: number } | null>(null);
  const itemIds = useRef<string[]>([]);
  const idSequence = useRef(0);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const arrayBindingPath = joinBindingPath(
    parentBindingPath,
    String(boundFieldSchema.name),
  );
  const [storedValue, commitValue] = useStoredFieldValue(methods, boundFieldSchema.name);
  const source = useFormDraftSource(methods, boundFieldSchema, disabled);
  const resolveTarget = (target: NonNullable<typeof pendingRemove>, raw: unknown) => {
    const items = readArrayItems(raw, props.readItem);
    const index = locateFormListItem(target.items, target.index, items);
    return index === undefined ? undefined : { items, index };
  };
  const readRemovalTarget = useTrackedFormDraftTarget(source, pendingRemove, resolveTarget);
  const dragTarget = useFormDraftReorder(source, resolveTarget);
  const field = { value: storedValue, onChange: commitValue };

  const fieldLabel = props.itemLabel ?? boundFieldSchema.label ?? "";
  const itemName = fieldLabel.trim() ? uiText(fieldLabel) : fieldLabel;
  const readItems = (raw: unknown) => readArrayItems(raw, props.readItem);
  const readLatestItems = () => readItems(source.read());
  const openItemEditor = (index: number, visibleItems: FormObjectValue[]) => {
    if (!editor) return false;
    let selection: { items: FormObjectValue[]; index: number } | undefined = { items: visibleItems, index };
    const readSelection = () => {
      if (!selection) return undefined;
      const raw = source.read();
      const items = readItems(raw);
      const nextIndex = locateFormListItem(selection.items, selection.index, items);
      if (!Array.isArray(raw) || nextIndex === undefined) {
        selection = undefined;
        return undefined;
      }
      return { raw, items, index: nextIndex };
    };
    const opening = readSelection();
    const value = opening?.items[opening.index];
    if (!opening || !value) return false;
    const itemId =
      typeof value.id === "string" && value.id
        ? value.id
        : itemIds.current[index];
    const apply = (nextValue: FormObjectValue, changedName?: string) => {
      const active = readSelection();
      if (!active || !selection) return;
      const raw = readFormFieldValue(control, boundFieldSchema.name);
      const current = readItems(raw);
      const localIndex = locateFormListItem(selection.items, selection.index, current);
      const previous = localIndex === undefined ? undefined : current[localIndex];
      const target = active.items[active.index];
      if (!target) return;
      const domain = mergeFormArrayItemDraft(target, nextValue);
      const refresh = !previous || !sameFormObjectSummary(
        resolveSummary(props, previous, getValues(), active.index, itemName),
        resolveSummary(props, domain, getValues(), active.index, itemName),
      );
      const storedIndex = props.readItem || localIndex === undefined || !Array.isArray(raw)
        ? localIndex : findFormObjectStorageIndex(raw, localIndex);
      const latestIndex = props.readItem ? active.index : findFormObjectStorageIndex(active.raw, active.index);
      if (latestIndex === undefined) return;
      const storedItem = props.writeItem ? props.writeItem(domain) : domain;
      const leaf = formArrayLiveLeaf(latestIndex, changedName, domain, storedItem, Boolean(props.writeItem));
      const patched = withFormPathValue(active.raw, leaf.path, leaf.value);
      selection = { items: readItems(patched), index: active.index };
      if (latestIndex !== storedIndex) {
        commitValue(patched);
        return;
      }
      commitValue(patched, { path: leaf.path, value: leaf.value, refresh });
    };
    openObjectEditor({
      host: editor,
      title: t("{item} {count}", { item: itemName, count: opening.index + 1 }),
      description: boundFieldSchema.description,
      summarize: props.summarizeItem
        ? (draft) => props.summarizeItem?.(draft, selection?.index ?? opening.index) ?? {}
        : undefined,
      value,
      source: {
        read: () => {
          const active = readSelection();
          if (!active) return undefined;
          selection = { items: active.items, index: active.index };
          return active.items[active.index];
        },
        subscribe: source.subscribe,
        agentAccess: source.agentAccess,
        readFieldError: props.readItem || props.writeItem ? undefined : (name) => {
          const active = readSelection();
          const index = active && findFormObjectStorageIndex(active.raw, active.index);
          return index === undefined ? undefined : source.readFieldError?.(`${index}.${name}`);
        },
        beforeWrite: () => {
          const blocked = source.beforeWrite?.();
          if (blocked) return blocked;
          const active = readSelection();
          const current = active?.items[active.index];
          if (!active || !current) return "draft_target_removed";
          const values = source.readParent();
          if (!values || !resolveItemCapability(props.editable, current, values, active.index)) return "nested_target_unavailable";
        },
      },
      fields: props.fields,
      columns: props.columns,
      controls: controls as
        | FormControlRegistry<FormObjectValue>
        | undefined,
      disabled,
      bindingPathPrefix: itemId
        ? `${arrayBindingPath}.${itemId}`
        : arrayBindingPath,
      onLiveChange: apply,
    });
    return true;
  };

  useCompositeAgentControl(boundFieldSchema.name, {
    list: (parent, offset, limit) => {
      if (parent) return;
      const items = readLatestItems();
      const values = source.readParent();
      if (!values) return;
      return { total: items.length, items: items.slice(offset, offset + limit).map((value, index) => {
        const position = offset + index + 1;
        return {
          address: String(position), position, value,
          editable: resolveItemCapability(props.editable, value, values, position - 1),
        };
      }) };
    },
    open: (address) => {
      if (!address || address.includes(".")) return false;
      const index = Number(address) - 1;
      const items = readLatestItems();
      const value = items[index];
      const values = source.readParent();
      return Boolean(value && values && resolveItemCapability(props.editable, value, values, index) && openItemEditor(index, items));
    },
  }, !disabled && Boolean(editor));

  return (
    <FormFieldScope name={boundFieldSchema.name}>
      {(() => {
        const readCurrentItems = () => readItems(readFormFieldValue(control, boundFieldSchema.name));
        const items = readItems(field.value);
        const values = items.length > 0 ? getValues() : null;
        const publish = (next: FormObjectValue[]) => {
          const numbered = numberFormArrayItems(next);
          field.onChange(props.writeItem ? numbered.map((item) => props.writeItem!(item)) : numbered);
        };
        const limit = normalizeFormArrayLimit(props.limit);
        const canAdd =
          (props.addable ?? true) &&
          (limit === undefined || items.length < limit);
        while (itemIds.current.length < items.length) {
          itemIds.current.push(
            `${String(boundFieldSchema.name)}-item-${idSequence.current}`,
          );
          idSequence.current += 1;
        }
        if (itemIds.current.length > items.length) {
          itemIds.current.length = items.length;
        }
        const sortableItems = items.map((item, index) => {
          const id = itemIds.current[index];
          if (!id) {
            throw new Error(`Missing stable array item id at index ${index}`);
          }
          return { id, item };
        });
        const showDragHandle = props.sortable ?? true;
        const sortable = showDragHandle && items.length > 1;
        const addLabel = itemActionLabel(uiText, props.addActionLabel, "Add", fieldLabel);

        const addItem = () => {
          const current = readLatestItems();
          const withinLimit = limit === undefined || current.length < limit;
          if (disabled || !(props.addable ?? true) || !withinLimit || !editor) return;
          const nextItem = ensureFormArrayItemIdentity(
            resolveDefaultItem(props, getValues(), current.length),
            current,
          );
          const nextId = `${String(boundFieldSchema.name)}-item-${idSequence.current}`;
          idSequence.current += 1;
          itemIds.current.push(nextId);
          const next = [...current, nextItem];
          publish(next);
          openItemEditor(current.length, next);
        };

        const copyItem = (index: number) => {
          const current = readLatestItems();
          const withinLimit = limit === undefined || current.length < limit;
          if (disabled || !(props.addable ?? true) || !withinLimit) return;
          const latestIndex = locateFormListItem(items, index, current);
          if (latestIndex === undefined) return;
          const source = current[latestIndex];
          if (!source) return;
          const copied = copyFormArrayItem(source, current);
          const nextId = `${String(boundFieldSchema.name)}-item-${idSequence.current}`;
          idSequence.current += 1;
          const nextItems = [...current];
          nextItems.splice(latestIndex + 1, 0, copied);
          itemIds.current.splice(index + 1, 0, nextId);
          publish(nextItems);
        };

        const handleDragStart = ({ active }: DragStartEvent) => {
          const index = sortableItems.findIndex(({ id }) => id === active.id);
          if (index < 0) return;
          dragTarget.start({ items, index });
          setActiveDragId(String(active.id));
        };
        const finishDrag = () => {
          dragTarget.finish();
          setActiveDragId(null);
        };
        const handleDragOver = ({ over }: DragOverEvent) => {
          const index = sortableItems.findIndex(({ id }) => id === over?.id);
          dragTarget.hover(over ? String(over.id) : null, index < 0 ? undefined : { items, index });
        };
        const handleDragEnd = ({ active, over }: DragEndEvent) => {
          const drop = over ? dragTarget.readDrop(String(over.id)) : undefined;
          finishDrag();
          if (!drop || !over || active.id === over.id) return;
          const { items: latest, index: latestFrom } = drop.moved;
          const latestTo = drop.over.index;
          if (latestFrom === latestTo) return;
          const from = locateFormListItem(latest, latestFrom, items);
          const to = locateFormListItem(drop.over.items, latestTo, items);
          if (from !== undefined && to !== undefined) {
            itemIds.current = moveFormArrayItem(
              itemIds.current.map((id) => ({ id })),
              from,
              to,
            ).map(({ id }) => String(id));
          }
          publish(moveFormArrayItem(latest, latestFrom, latestTo));
        };
        const activeDragEntry = sortableItems.find(
          ({ id }) => id === activeDragId,
        );
        const activeDragIndex = activeDragEntry
          ? sortableItems.indexOf(activeDragEntry)
          : -1;

        return (
          <FormItem>
            <FormFieldHeader
              label={boundFieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
              trailing={
                props.addable !== false && canAdd ? (
                  <ArrayAddButton label={addLabel} disabled={disabled || !editor} onClick={addItem} />
                ) : null
              }
            />

            <FormFieldBody>
              {values ? (
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragStart={handleDragStart}
                  onDragOver={handleDragOver}
                  onDragEnd={handleDragEnd}
                  onDragCancel={finishDrag}
                >
                  <SortableContext
                    items={sortableItems.map(({ id }) => id)}
                    strategy={verticalListSortingStrategy}
                  >
                    <div className="space-y-2">
                      {sortableItems.map(({ id, item }, index) => (
                        <ArrayItemCard
                          key={id}
                          id={id}
                          index={index}
                          value={item}
                          values={values}
                          fieldLabel={fieldLabel}
                          props={props}
                          disabled={disabled}
                          showDragHandle={showDragHandle}
                          sortable={sortable}
                          editable={resolveItemCapability(
                            props.editable,
                            item,
                            values,
                            index,
                          )}
                          copyable={resolveItemCapability(
                            props.copyable,
                            item,
                            values,
                            index,
                          )}
                          removable={resolveItemCapability(
                            props.removable,
                            item,
                            values,
                            index,
                          )}
                          onEdit={() => openItemEditor(index, items)}
                          onCopy={() => copyItem(index)}
                          onRemove={() => setPendingRemove({ items, index })}
                        />
                      ))}
                    </div>
                  </SortableContext>
                  <DragOverlay>
                    {activeDragEntry ? (
                      <ArrayItemDragOverlay
                        index={activeDragIndex}
                        value={activeDragEntry.item}
                        values={values}
                        fieldLabel={fieldLabel}
                        props={props}
                      />
                    ) : null}
                  </DragOverlay>
                </DndContext>
              ) : (
                <ArrayEmptyState>
                    {fieldSchema.placeholder
                      ? t(fieldSchema.placeholder)
                      : props.emptyStateText
                        ? itemActionLabel(uiText, props.emptyStateText, props.emptyStateText, fieldLabel)
                        : t("No {itemName} added yet.", { itemName })}
                </ArrayEmptyState>
              )}

              <FormMessage />
            </FormFieldBody>

            <AlertDialog
              open={pendingRemove !== null}
              onOpenChange={(open) => !open && setPendingRemove(null)}
            >
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {t("Delete {label}?", { label: itemName })}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {t("This item will be removed from the form value. This action cannot be undone.")}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() => {
                      if (!pendingRemove) return;
                      setPendingRemove(null);
                      const target = readRemovalTarget();
                      if (!target) return;
                      const latest = readLatestItems();
                      const index = locateFormListItem(target.items, target.index, latest);
                      if (index === undefined) return;
                      const localIndex = locateFormListItem(target.items, target.index, readCurrentItems());
                      if (localIndex !== undefined) itemIds.current.splice(localIndex, 1);
                      publish(latest.filter((_, itemIndex) => itemIndex !== index));
                    }}
                  >
                    {t("Delete")}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </FormItem>
        );
      })()}
    </FormFieldScope>
  );
}
