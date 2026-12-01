import { useState } from "react";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@admin/common/ui/input-group";
import { cn } from "@admin/common/utils/style";
import { isPoint, normalizePointValue, type Point } from "../contract/point";
import { center } from "./point-area";
import { formatPointCoordinate } from "./point-format";

const axes = ["x", "y"] as const;

type CoordinateDraft = { axis: keyof Point; value: string; x?: number; y?: number };

export function PointCoordinates({ point, disabled, className, onChange, onClear }: {
  point?: Point;
  disabled: boolean;
  className?: string;
  onChange: (point: Point) => void;
  onClear?: () => void;
}) {
  const [draft, setDraft] = useState<CoordinateDraft>();
  const activeDraft = !disabled && draft && draft.x === point?.x && draft.y === point?.y ? draft : undefined;
  if (draft && !activeDraft) setDraft(undefined);

  function finishEdit(axis: keyof Point, input: HTMLInputElement) {
    if (activeDraft?.axis !== axis) return;
    if (input.value === "" && !input.validity.badInput) onClear?.();
    setDraft(undefined);
  }

  return (
    <div className={cn("grid grid-cols-2 gap-2", className)}>
      {axes.map((axis) => (
        <InputGroup key={axis} data-disabled={disabled}>
          <InputGroupAddon>
            <InputGroupText aria-hidden="true">{axis.toUpperCase()}</InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            aria-label={axis.toUpperCase()}
            type="number"
            min={0}
            max={100}
            step="any"
            disabled={disabled}
            value={activeDraft?.axis === axis ? activeDraft.value : point ? formatPointCoordinate(point[axis]) : ""}
            onChange={(event) => {
              const { value, valueAsNumber } = event.currentTarget;
              const next = { ...(point ?? center), [axis]: valueAsNumber };
              const accepted = isPoint(next) ? normalizePointValue(next) : point;
              setDraft({ axis, value, x: accepted?.x, y: accepted?.y });
              if (accepted && (accepted.x !== point?.x || accepted.y !== point?.y)) onChange(accepted);
            }}
            onBlur={(event) => finishEdit(axis, event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) finishEdit(axis, event.currentTarget);
            }}
          />
        </InputGroup>
      ))}
    </div>
  );
}
