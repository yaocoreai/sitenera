import { useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext, useWatch } from "react-hook-form";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Eye, EyeClosed, GripVertical, Layers, Plus } from "lucide-react";
import { surveyKindOrCollection } from "../types/survey-kind.ts";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { SummaryListItemActions } from "@admin/common/form/summary-list-item-actions";
import type { FormControlComponentProps, FormValueFieldSchema } from "@admin/common/form/types";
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
import { Button } from "@admin/common/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { FormField, FormFieldBody, FormFieldHeader, FormItem, FormMessage } from "@admin/common/ui/form";
import { cn } from "@admin/common/utils/style";
import { exampleField, surveyFieldExamples } from "../lib/field-examples";
import { fieldTypesForKind, freshField, surveyFieldTypeLabels, type SurveyBuilderField, type SurveyBuilderValues } from "../lib/survey";
import { SurveyFieldGuideButton } from "./survey-field-guide";
import { SurveyFieldSheet } from "./survey-field-sheet";
import { SurveyFieldPreview } from "./survey-preview";
import { t, msg } from "@admin/common/i18n";

type FieldSummary = { title: string; description?: string };

function fieldSummary(field: SurveyBuilderField, index: number, kind: SurveyBuilderValues["kind"]): FieldSummary {
  const title = `${kind === "survey" ? `${index + 1}. ` : ""}${field.label.trim() || t("Untitled")}`;
  const description = field.description.trim();
  return { title, ...(description ? { description } : {}) };
}

function readFields(value: unknown): SurveyBuilderField[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is SurveyBuilderField => Boolean(item) && typeof item === "object" && typeof (item as SurveyBuilderField).id === "string");
}

export function SurveyFieldsControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const { control, setValue } = useFormContext<TValues>();
  const selected = useWatch({ control, name: schema.name });
  const fields = readFields(selected);
  const kind = surveyKindOrCollection(fieldSchema.props?.kind);
  const fileExtensions = Array.isArray(fieldSchema.props?.fileExtensions)
    ? fieldSchema.props.fileExtensions.filter((item): item is string => typeof item === "string")
    : [];
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const fieldLimitReached = fields.length >= 40;
  const editing = fields.find((field) => field.id === editingId);
  const dragging = fields.find((field) => field.id === activeDragId);
  const write = (next: SurveyBuilderField[]) => {
    setValue(schema.name, next as TValues[typeof schema.name], { shouldDirty: true, shouldValidate: true });
  };
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveDragId(null);
    if (!over || active.id === over.id) return;
    const from = fields.findIndex((field) => field.id === active.id);
    const to = fields.findIndex((field) => field.id === over.id);
    if (from < 0 || to < 0) return;
    write(arrayMove(fields, from, to));
  };
  return (
    <FormField
      control={control}
      name={schema.name}
      render={() => (
        <FormItem>
          <FormFieldHeader
            label={schema.label ?? t("Fields")}
            required={schema.required}
            description={fieldSchema.description}
            trailing={(
              <>
                <SurveyFieldGuideButton disabled={disabled} kind={kind} />
                <DropdownMenu>
                  <LabelIconTooltip label={t("Examples")}>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" variant="outline" size="icon-xs" disabled={disabled || fieldLimitReached} aria-label={t("Examples")}>
                        <Layers />
                      </Button>
                    </DropdownMenuTrigger>
                  </LabelIconTooltip>
                  <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
                    {fieldTypesForKind(kind).map((type) => {
                      const exampleLabel = surveyFieldExamples[type].label;
                      return (
                        <DropdownMenuItem
                          key={type}
                          onSelect={() => {
                            if (fields.length >= 40) return;
                            write([...fields, exampleField(kind, type, fields)]);
                          }}
                        >
                          <span className="min-w-0 flex-1 truncate">{t(surveyFieldTypeLabels[type])}</span>
                          {exampleLabel === surveyFieldTypeLabels[type] ? null : (
                            <span className="max-w-28 truncate text-xs text-muted-foreground">{t(exampleLabel)}</span>
                          )}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
                <LabelIconTooltip label={t("Add")}>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-xs"
                    disabled={disabled || fieldLimitReached}
                    aria-label={t("Add")}
                    onClick={() => {
                      if (fieldLimitReached) return;
                      write([...fields, freshField(kind, fields)]);
                    }}
                  >
                    <Plus />
                  </Button>
                </LabelIconTooltip>
              </>
            )}
          />
          <FormFieldBody>
            {fields.length > 0 ? (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={({ active }: DragStartEvent) => setActiveDragId(String(active.id))}
                onDragEnd={handleDragEnd}
                onDragCancel={() => setActiveDragId(null)}
              >
                <SortableContext items={fields.map((field) => field.id)} strategy={verticalListSortingStrategy}>
                  <div className="w-full min-w-0 space-y-2">
                    {fields.map((field, index) => (
                      <SurveyFieldCard
                        key={field.id}
                        field={field}
                        index={index}
                        kind={kind}
                        fileExtensions={fileExtensions}
                        disabled={disabled}
                        sortable={fields.length > 1}
                        removable={fields.length > 1}
                        summary={fieldSummary(field, index, kind)}
                        onEdit={() => setEditingId(field.id)}
                        onRemove={() => setPendingRemove(field.id)}
                      />
                    ))}
                  </div>
                </SortableContext>
                <DragOverlay>
                  {dragging ? <SurveyFieldOverlay summary={fieldSummary(dragging, fields.findIndex((field) => field.id === dragging.id), kind)} /> : null}
                </DragOverlay>
              </DndContext>
            ) : (
              <div className="rounded-lg border border-dashed p-6 text-center">
                <p className="text-sm text-muted-foreground">{t(fieldSchema.placeholder ?? msg("No fields yet."))}</p>
              </div>
            )}
            <FormMessage />
          </FormFieldBody>
          <AlertDialog open={pendingRemove !== null} onOpenChange={(next) => !next && setPendingRemove(null)}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Delete field?")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("This question will be removed from the survey. This action cannot be undone.")}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel type="button">{t("Cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  type="button"
                  variant="destructive"
                  onClick={() => {
                    if (!pendingRemove) return;
                    const next = fields.filter((field) => field.id !== pendingRemove);
                    write(next.length > 0 ? next : [freshField(kind, [])]);
                    setPendingRemove(null);
                  }}
                >
                  {t("Delete")}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <SurveyFieldSheet
            field={editing}
            kind={kind}
            onOpenChange={(open) => {
              if (!open) setEditingId(null);
            }}
            onChange={(next) => write(fields.map((field) => (field.id === next.id ? next : field)))}
          />
        </FormItem>
      )}
    />
  );
}

function SurveyFieldCard({
  field,
  index,
  kind,
  fileExtensions,
  summary,
  disabled,
  sortable,
  removable,
  onEdit,
  onRemove,
}: {
  field: SurveyBuilderField;
  index: number;
  kind: SurveyBuilderValues["kind"];
  fileExtensions: readonly string[];
  summary: FieldSummary;
  disabled: boolean;
  sortable: boolean;
  removable: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const dragDisabled = disabled || !sortable;
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } = useSortable({
    id: field.id,
    disabled: dragDisabled,
  });
  return (
    <div
      ref={setNodeRef}
      className={cn("w-full min-w-0", isDragging && "rounded-lg border border-dashed border-primary/40 bg-muted/40")}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <Card className={cn("w-full min-w-0 gap-0 rounded-lg py-0", isDragging && "invisible")}>
        <CardHeader className="items-center px-2.5 py-2" style={{ gridTemplateRows: "auto", rowGap: 0 }}>
          <div className="flex min-w-0 self-center items-center gap-2">
            <div className="min-w-0">
              <CardTitle className="truncate text-sm">
                {summary.title}
                {field.required ? <span className="text-destructive"> *</span> : null}
              </CardTitle>
              {summary.description ? <CardDescription className="truncate text-xs">{summary.description}</CardDescription> : null}
            </div>
          </div>
          <CardAction className="row-span-1 flex self-center items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-expanded={expanded}
              aria-label={expanded ? t("Hide content") : t("Show content")}
              disabled={disabled}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? <Eye /> : <EyeClosed />}
            </Button>
            <SummaryListItemActions disabled={disabled} canCopy={false} canEdit canDelete={removable} onEdit={onEdit} onDelete={onRemove} />
            <Button
              ref={setActivatorNodeRef}
              type="button"
              variant="ghost"
              size="xs"
              disabled={dragDisabled}
              aria-label={t("Reorder field {position}", { position: index + 1 })}
              className="touch-none cursor-grab active:cursor-grabbing disabled:cursor-default"
              {...attributes}
              {...listeners}
            >
              <GripVertical />
            </Button>
          </CardAction>
        </CardHeader>
        {expanded ? (
          <div className="w-full min-w-0 overflow-hidden px-2.5 pb-2.5">
            <SurveyFieldPreview kind={kind} field={field} fileExtensions={fileExtensions} />
          </div>
        ) : null}
      </Card>
    </div>
  );
}

function SurveyFieldOverlay({ summary }: { summary: FieldSummary }) {
  return (
    <Card className="pointer-events-none gap-0 rounded-lg py-0 shadow-lg ring-1 ring-primary/20">
      <CardHeader className="items-center px-2.5 py-2" style={{ gridTemplateRows: "auto", rowGap: 0 }}>
        <div className="flex min-w-0 self-center items-center gap-2">
          <div className="min-w-0">
            <CardTitle className="truncate text-sm">{summary.title}</CardTitle>
            {summary.description ? <CardDescription className="truncate text-xs">{summary.description}</CardDescription> : null}
          </div>
        </div>
        <CardAction className="row-span-1 flex self-center items-center">
          <Button type="button" variant="ghost" size="xs" tabIndex={-1} className="cursor-grabbing">
            <GripVertical />
          </Button>
        </CardAction>
      </CardHeader>
    </Card>
  );
}
