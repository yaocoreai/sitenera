import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Trash2 } from "lucide-react";
import { useRef } from "react";
import { ArrayEmptyState } from "@admin/common/form/array/list";
import { t, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { Card } from "@admin/common/ui/card";
import { cn } from "@admin/common/utils/style";
import type { Point } from "../contract/point";
import { samePointList } from "../contract/point-field";
import { PointCoordinates } from "./point-coordinates";

function PointRow({ id, index, point, selected, disabled, canRemove, sortable, onSelect, onChange, onRemove }: {
  id: number;
  index: number;
  point: Point;
  selected: boolean;
  disabled: boolean;
  canRemove: boolean;
  sortable: boolean;
  onSelect: () => void;
  onChange: (point: Point) => void;
  onRemove: () => void;
}) {
  const { attributes, isDragging, listeners, setActivatorNodeRef, setNodeRef, transform, transition } = useSortable({ id, disabled: !sortable });
  const number = index + 1;

  return (
    <Card
      ref={setNodeRef}
      role="group"
      aria-label={t("Point {count}", { count: number })}
      className={cn(
        "relative flex-row items-center gap-2 rounded-lg px-2.5 py-2",
        selected && "border-ring",
        isDragging && "z-10 shadow-md",
      )}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onFocusCapture={onSelect}
    >
      <span className="w-[20px] shrink-0 text-sm font-medium tabular-nums" aria-hidden="true">{number}</span>
      <PointCoordinates point={point} disabled={disabled} className="min-w-0 flex-1" onChange={onChange} />
      <div className="flex shrink-0 items-center gap-1">
        <Button type="button" variant="outline" size="icon-xs" aria-label={msg("Remove point")} title={msg("Remove point")} disabled={!canRemove} onClick={onRemove}>
          <Trash2 className="text-destructive" />
        </Button>
        <Button
          ref={setActivatorNodeRef}
          type="button"
          variant="ghost"
          size="icon-xs"
          className="touch-none cursor-grab active:cursor-grabbing disabled:cursor-default"
          aria-label={t("Reorder {fieldLabel} {position}", { fieldLabel: t("Point"), position: number })}
          disabled={!sortable}
          {...attributes}
          {...listeners}
        >
          <GripVertical />
        </Button>
      </div>
    </Card>
  );
}

export function PointsList({ points, selected, disabled, canRemove, onSelect, onChange, onRemove, onReorder }: {
  points: readonly Point[];
  selected?: number;
  disabled: boolean;
  canRemove: boolean;
  onSelect: (index: number) => void;
  onChange: (index: number, point: Point) => void;
  onRemove: (index: number) => boolean;
  onReorder: (points: Point[], index: number) => boolean;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = useRef<number[]>([]);
  const nextId = useRef(1);
  const pointsAtDragStart = useRef<readonly Point[]>(undefined);
  if (ids.current.length !== points.length) {
    const next = ids.current.slice(0, points.length);
    while (next.length < points.length) next.push(nextId.current++);
    ids.current = next;
  }

  function reorder({ active, over }: DragEndEvent) {
    const original = pointsAtDragStart.current;
    pointsAtDragStart.current = undefined;
    if (disabled || !over || active.id === over.id || !original) return;
    if (!samePointList(original, points)) return;
    const from = ids.current.indexOf(Number(active.id));
    const to = ids.current.indexOf(Number(over.id));
    if (from < 0 || to < 0) return;
    if (onReorder(arrayMove([...points], from, to), to)) {
      ids.current = arrayMove(ids.current, from, to);
    }
  }

  if (points.length === 0) {
    return <ArrayEmptyState>{t("No {itemName} added yet.", { itemName: t("Point") })}</ArrayEmptyState>;
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={() => { pointsAtDragStart.current = points.map(({ x, y }) => ({ x, y })); }}
      onDragEnd={reorder}
      onDragCancel={() => { pointsAtDragStart.current = undefined; }}
    >
      <SortableContext items={ids.current} strategy={verticalListSortingStrategy}>
        <div className="space-y-2">
          {points.map((point, index) => {
            const id = ids.current[index]!;
            return (
              <PointRow
                key={id}
                id={id}
                index={index}
                point={point}
                selected={selected === index}
                disabled={disabled}
                canRemove={canRemove}
                sortable={!disabled && points.length > 1}
                onSelect={() => onSelect(index)}
                onChange={(next) => onChange(index, next)}
                onRemove={() => {
                  if (onRemove(index)) ids.current = ids.current.filter((rowId) => rowId !== id);
                }}
              />
            );
          })}
        </div>
      </SortableContext>
    </DndContext>
  );
}
