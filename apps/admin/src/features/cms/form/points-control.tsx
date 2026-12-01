import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useFormContext, type FieldValues } from "react-hook-form";
import { ArrayAddButton } from "@admin/common/form/array/list";
import { useStoredFieldValue } from "@admin/common/form/form-value-subscription";
import type { FormControlComponentProps, FormValueFieldSchema } from "@admin/common/form/types";
import { t, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { FormControl, FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from "@admin/common/ui/form";
import { cn } from "@admin/common/utils/style";
import { isPoints, pointAreaRatio, pointListCountValid, type Point } from "../contract/point";
import { samePointList } from "../contract/point-field";
import { nextPoint, pointFromOffset } from "./point-area";
import { PointsList } from "./points-list";

type Drag = {
  pointerId: number;
  index: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  area: HTMLDivElement;
  startBounds: DOMRectReadOnly;
  marker: HTMLButtonElement;
  origin: Point;
  points: readonly Point[];
  ratio: number;
  moved: boolean;
  timer?: number;
  lastPreviewAt?: number;
};

const dragPreviewInterval = 60;

function trackDragPointer(drag: Drag, event: PointerEvent<HTMLButtonElement>) {
  drag.x = event.clientX;
  drag.y = event.clientY;
  drag.moved ||= Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 3;
}

function dragPosition(drag: Drag, bounds: DOMRectReadOnly): Point | undefined {
  if (!bounds.width || !bounds.height) return undefined;
  const x = drag.x - drag.startX;
  const y = drag.y - drag.startY;

  const start = drag.startBounds;
  const dx = x + start.left - bounds.left + drag.origin.x * (start.width - bounds.width) / 100;
  const dy = y + start.top - bounds.top + drag.origin.y * (start.height - bounds.height) / 100;
  return pointFromOffset(dx, dy, bounds, drag.origin);
}

function drawDragPreview(drag: Drag) {
  drag.timer = undefined;
  drag.lastPreviewAt = performance.now();
  const bounds = drag.area.getBoundingClientRect();
  const point = dragPosition(drag, bounds);
  if (!point) {
    drag.marker.style.removeProperty("transform");
    return;
  }
  const x = (point.x - drag.origin.x) * bounds.width / 100;
  const y = (point.y - drag.origin.y) * bounds.height / 100;
  drag.marker.style.transform = `translate3d(${x}px, ${y}px, 0)`;
}

function clearDrag(ref: { current: Drag | null }) {
  const drag = ref.current;
  if (!drag) return;
  ref.current = null;
  if (drag.timer !== undefined) window.clearTimeout(drag.timer);
  drag.marker.style.removeProperty("transform");
}

const emptyPoints: readonly Point[] = [];

function readPointList(value: unknown): readonly Point[] {
  return isPoints(value) ? value : emptyPoints;
}

export function CmsPointsControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const [stored, commit] = useStoredFieldValue(methods, schema.name);
  const points = readPointList(stored);
  const ratio = pointAreaRatio(schema.props?.area);
  const maximum = typeof schema.props?.maxItems === "number" ? schema.props.maxItems : Infinity;
  const minimum = schema.props?.minItems;
  const canAdd = !disabled && points.length < maximum;
  const canRemove = !disabled && pointListCountValid(points.length - 1, {
    required: schema.required,
    minItems: typeof minimum === "number" ? minimum : undefined,
  });

  const areaRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag>(null);
  const [selected, setSelected] = useState<number>();

  useEffect(() => () => clearDrag(dragRef), []);
  useEffect(() => {
    const drag = dragRef.current;
    if (drag && (disabled || drag.ratio !== ratio || !samePointList(drag.points, points))) clearDrag(dragRef);
  }, [points, disabled, ratio]);

  function currentPoints() {
    return readPointList(methods.getValues(schema.name));
  }

  function addPoint() {
    const current = currentPoints();
    if (disabled || current.length >= maximum) return;
    const area = areaRef.current?.getBoundingClientRect();
    commit([...current, nextPoint(current, area)]);
    setSelected(current.length);
  }

  function replacePoint(index: number, point: Point, expected = points) {
    const current = currentPoints();
    const previous = current[index];
    if (!previous || (previous.x === point.x && previous.y === point.y) || !samePointList(expected, current)) return false;
    const next = current.slice();
    next[index] = point;
    commit(next, { path: String(index), value: point });
    return true;
  }

  function beginDrag(event: PointerEvent<HTMLButtonElement>, index: number, origin: Point) {
    if (disabled || ratio === undefined || event.button !== 0 || dragRef.current) return;
    const area = areaRef.current;
    if (!area) return;
    const startBounds = area.getBoundingClientRect();
    if (!startBounds.width || !startBounds.height) return;
    const { currentTarget, pointerId, clientX, clientY } = event;
    currentTarget.setPointerCapture(pointerId);
    dragRef.current = {
      pointerId,
      index,
      startX: clientX,
      startY: clientY,
      x: clientX,
      y: clientY,
      marker: currentTarget,
      area,
      startBounds,
      origin,
      points: points.map(({ x, y }) => ({ x, y })),
      ratio,
      moved: false,
    };
  }

  function updateDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    trackDragPointer(drag, event);
    if (!drag.moved || drag.timer !== undefined) return;

    const remaining = drag.lastPreviewAt === undefined ? 0 : dragPreviewInterval - (performance.now() - drag.lastPreviewAt);
    if (remaining <= 0) drawDragPreview(drag);
    else drag.timer = window.setTimeout(() => drawDragPreview(drag), Math.ceil(remaining));
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    clearDrag(dragRef);
    trackDragPointer(drag, event);
    if (!drag.moved || disabled || drag.ratio !== ratio) return;
    const point = dragPosition(drag, drag.area.getBoundingClientRect());
    if (point && replacePoint(drag.index, point, drag.points)) setSelected(drag.index);
  }

  function cancelDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    clearDrag(dragRef);
  }

  function removePoint(index: number) {
    const current = currentPoints();
    if (!canRemove || !samePointList(points, current)) return false;
    commit(current.filter((_, offset) => offset !== index));
    setSelected((open) => open === undefined || open === index ? undefined : open > index ? open - 1 : open);
    return true;
  }

  return (
    <FormFieldScope name={schema.name}>
      <FormItem>
        <FormFieldHeader
          label={schema.label}
          required={schema.required}
          description={schema.description}
          trailing={ratio !== undefined && (
            <ArrayAddButton label={msg("Add point")} disabled={!canAdd} onClick={addPoint} />
          )}
        />
        <FormFieldBody className="grid gap-2">
          {ratio === undefined ? (
            <p className="text-sm text-destructive">{t("{label} has an invalid point area", { label: schema.label ?? "" })}</p>
          ) : (
            <>
              <div className="py-3">
                <FormControl>
                  <div
                    ref={areaRef}
                    role="group"
                    aria-label={t("Point area")}
                    className="relative w-full rounded-md bg-muted ring-1 ring-inset ring-border"
                    style={{ aspectRatio: ratio }}
                  >
                    {points.map((point, index) => {
                      const active = selected === index;
                      return (
                        <Button
                          key={index}
                          type="button"
                          size="icon-xs"
                          variant={active ? "default" : "outline"}
                          aria-label={t("Point {count}", { count: index + 1 })}
                          aria-pressed={active}
                          disabled={disabled}
                          className={cn(
                            "absolute touch-none -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full p-0 text-[10px] tabular-nums transition-none active:z-20 active:cursor-grabbing",
                            active && "z-10",
                          )}
                          style={{ left: `${point.x}%`, top: `${point.y}%` }}
                          onClick={() => setSelected(index)}
                          onPointerDown={(event) => beginDrag(event, index, point)}
                          onPointerMove={updateDrag}
                          onPointerUp={finishDrag}
                          onPointerCancel={cancelDrag}
                          onLostPointerCapture={cancelDrag}
                        >
                          {index + 1}
                        </Button>
                      );
                    })}
                  </div>
                </FormControl>
              </div>
              <PointsList
                points={points}
                selected={selected}
                disabled={disabled}
                canRemove={canRemove}
                onSelect={setSelected}
                onChange={replacePoint}
                onRemove={removePoint}
                onReorder={(next, index) => {
                  if (!samePointList(points, currentPoints())) return false;
                  commit(next);
                  setSelected(index);
                  return true;
                }}
              />
            </>
          )}
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
