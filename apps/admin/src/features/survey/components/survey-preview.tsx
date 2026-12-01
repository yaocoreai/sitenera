import { surveyInputType, surveyQuestionFact } from "../types/survey-question.ts";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  defaultDropAnimationSideEffects,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { restrictToVerticalAxis, restrictToWindowEdges } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { Button } from "@admin/common/ui/button";
import { Checkbox } from "@admin/common/ui/checkbox";
import { Input } from "@admin/common/ui/input";
import { NativeSelect, NativeSelectOption } from "@admin/common/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@admin/common/ui/radio-group";
import { Separator } from "@admin/common/ui/separator";
import { Textarea } from "@admin/common/ui/textarea";
import { cn } from "@admin/common/utils/style";
import { parseOptionsText, type SurveyBuilderField, type SurveyBuilderValues } from "../lib/survey";
import type { SurveyFieldWidth } from "../lib/layout";
import { t, msg } from "@admin/common/i18n";

const widthClass: Record<SurveyFieldWidth, string> = {
  1: "col-span-6",
  2: "col-span-3",
  3: "col-span-2",
};

export function SurveyFieldPreview({
  kind,
  field,
  fileExtensions = [],
}: {
  kind: SurveyBuilderValues["kind"];
  field: SurveyBuilderField;
  fileExtensions?: readonly string[];
}) {
  const [value, setValue] = useState<string | string[] | undefined>();
  const fact = surveyQuestionFact(field.type);
  const label = field.label.trim() || t("Untitled");
  return (
    <div className="grid gap-1.5 rounded-md bg-muted/40 p-3 text-sm text-foreground">
      {fact?.blank ? null : fact?.answer === "display" ? surveyDisplayTitle(field.type, label) : (
        <p className="text-sm font-medium">
          {label}
          <RequiredMark required={field.required} />
        </p>
      )}
      {field.description.trim() ? <p className="text-xs text-muted-foreground">{field.description}</p> : null}
      {fact?.separator ? <Separator /> : null}
      {fact?.answer === "display" ? null : (
        <div>
          {kind === "survey" ? (
            <SurveyAnswer field={field} value={value} onChange={setValue} fileExtensions={fileExtensions} />
          ) : fact?.emptyOptions === "on" ? (
            <Checkbox />
          ) : (
            <CollectionInput field={field} fileExtensions={fileExtensions} />
          )}
        </div>
      )}
    </div>
  );
}

export function SurveyPreview({
  kind,
  title,
  fields,
  fileExtensions = [],
}: {
  kind: SurveyBuilderValues["kind"];
  title: string;
  fields: SurveyBuilderField[];
  fileExtensions?: readonly string[];
}) {
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <PreviewFrame>
        <Button type="button" variant="link" className="h-auto px-0" onClick={() => setDone(false)}>
          {t("Back to survey")}</Button>
      </PreviewFrame>
    );
  }
  if (fields.length === 0) {
    return (
      <PreviewFrame>
        <p className="text-sm text-muted-foreground">{t("Add a field to preview the survey.")}</p>
      </PreviewFrame>
    );
  }
  if (kind === "survey") {
    return (
      <PreviewFrame>
        <h2 className="text-sm font-semibold">{title.trim() || t("Untitled")}</h2>
        <form
          className="mt-4"
          onSubmit={(event) => {
            event.preventDefault();
            setDone(true);
          }}
        >
          <div className="grid gap-5">
            {fields.map((field) => <SurveyQuestion key={field.id} field={field} />)}
          </div>
          <Button type="submit" className="mt-4">{t("Send")}</Button>
        </form>
      </PreviewFrame>
    );
  }
  return (
    <PreviewFrame>
      <h2 className="text-sm font-semibold">{title.trim() || t("Untitled")}</h2>
      <form
        className="mt-4"
        onSubmit={(event) => {
          event.preventDefault();
          setDone(true);
        }}
      >
        <div className="grid grid-cols-6 gap-5">
          {fields.map((field) => (
            <div key={field.id} className={widthClass[field.width] ?? widthClass[2]}>
              <CollectionControl field={field} fileExtensions={fileExtensions} />
            </div>
          ))}
        </div>
        <Button type="submit" className="mt-4">{t("Send")}</Button>
      </form>
    </PreviewFrame>
  );
}

const surveyDisplayTitles = {
  heading: (label: string) => <h3 className="text-sm font-semibold">{label}</h3>,
  description: (label: string) => <p className="text-xs text-muted-foreground">{label}</p>,
  divider: () => null,
} satisfies Record<"heading" | "description" | "divider", (label: string) => ReactNode>;

function surveyDisplayTitle(type: string, label: string) {
  return Object.hasOwn(surveyDisplayTitles, type) ? surveyDisplayTitles[type as keyof typeof surveyDisplayTitles](label) : null;
}

function SurveyQuestion({ field }: { field: SurveyBuilderField }) {
  const [value, setValue] = useState<string | string[] | undefined>();
  const fact = surveyQuestionFact(field.type);
  if (fact?.answer === "display") {
    return fact.separator ? <Separator /> : (
      <div className="grid gap-1.5">
        {surveyDisplayTitle(field.type, field.label.trim() || t("Untitled"))}
        {field.description.trim() ? <p className="text-xs text-muted-foreground">{field.description}</p> : null}
      </div>
    );
  }
  if (fact?.blank) {
    return (
      <div className="grid gap-1.5">
        {field.description.trim() ? <p className="text-xs text-muted-foreground">{field.description}</p> : null}
        <SurveyAnswer field={field} value={value} onChange={setValue} />
      </div>
    );
  }
  return (
    <div className="grid gap-1.5">
      <p className="text-sm font-medium">
        {field.label.trim() || t("Untitled")}
        <RequiredMark required={field.required} />
      </p>
      {field.description.trim() ? <p className="text-xs text-muted-foreground">{field.description}</p> : null}
      <SurveyAnswer field={field} value={value} onChange={setValue} />
    </div>
  );
}

function SurveyAnswer({
  field,
  value,
  onChange,
  fileExtensions = [],
}: {
  field: SurveyBuilderField;
  value: string | string[] | undefined;
  onChange: (value: string | string[]) => void;
  fileExtensions?: readonly string[];
}) {
  const fact = surveyQuestionFact(field.type);
  if (fact?.blank) {
    const template = field.template ?? "";
    return <BlankItems source={template.trim() ? template : field.label} required={field.required} />;
  }
  if ((fact?.answer === "text" && !fact.blank) || fact?.numberRange || fact?.file) {
    return <CollectionInput field={field} fileExtensions={fileExtensions} />;
  }
  if (fact?.scaleKind === "slider") {
    const [start, end] = scaleBounds(field);
    return (
      <div>
        <input className="w-full accent-primary" type="range" min={start} max={end} defaultValue={start} />
        <div className="mt-2 flex justify-between text-xs text-muted-foreground">
          <span>{field.minLabel.trim() || start}</span>
          <span>{field.maxLabel.trim() || end}</span>
        </div>
      </div>
    );
  }
  if (fact?.scaleKind === "nps") {
    const stops = scaleStops(field);
    const current = typeof value === "string" ? value : "";
    return (
      <div>
        <div className="flex flex-wrap gap-2">
          {stops.map((stop) => {
            const token = String(stop);
            const active = current === token;
            return (
              <Button
                key={token}
                type="button"
                size="sm"
                variant={active ? "default" : "outline"}
                className="min-w-8 px-2 tabular-nums"
                onClick={() => onChange(token)}
              >
                {token}
              </Button>
            );
          })}
        </div>
        <div className="mt-2 flex justify-between text-xs text-muted-foreground">
          <span>{field.minLabel.trim() || stops[0]}</span>
          <span>{field.maxLabel.trim() || stops[stops.length - 1]}</span>
        </div>
      </div>
    );
  }
  if (fact?.answer === "rank") return <RankOrder options={choiceOptions(field)} />;
  if (fact?.optionImages) {
    const current = typeof value === "string" ? value : "";
    return (
      <div className="grid grid-cols-2 gap-2">
        {choiceOptions(field).map((option) => {
          const active = current === option.value;
          return (
            <Button
              key={option.value}
              type="button"
              variant={active ? "default" : "outline"}
              className="h-auto w-full flex-col items-center justify-center gap-2 whitespace-normal px-3 py-3 text-center font-normal"
              onClick={() => onChange(option.value)}
            >
              {option.image ? <img src={option.image} alt="" className="size-16 rounded-md object-contain" /> : null}
              <span>{option.label}</span>
            </Button>
          );
        })}
      </div>
    );
  }
  if (fact?.multiWhenManyOptions) {
    const selected = new Set(Array.isArray(value) ? value : []);
    return (
      <div className="flex flex-col gap-2">
        {choiceOptions(field).map((option) => {
          const active = selected.has(option.value);
          return (
            <Button
              key={option.value}
              type="button"
              variant={active ? "default" : "outline"}
              className="h-auto w-full justify-start whitespace-normal px-3 py-2 text-left font-normal"
              onClick={() => {
                const next = new Set(selected);
                if (active) next.delete(option.value);
                else next.add(option.value);
                onChange([...next]);
              }}
            >
              {option.label}
            </Button>
          );
        })}
      </div>
    );
  }
  const current = typeof value === "string" ? value : "";
  return (
    <div className="flex flex-col gap-2">
      {choiceOptions(field).map((option) => {
        const active = current === option.value;
        return (
          <Button
            key={option.value}
            type="button"
            variant={active ? "default" : "outline"}
            className="h-auto w-full justify-start whitespace-normal px-3 py-2 text-left font-normal"
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </Button>
        );
      })}
    </div>
  );
}

function CollectionControl({ field, fileExtensions }: { field: SurveyBuilderField; fileExtensions: readonly string[] }) {
  const label = field.label.trim() || "Untitled";
  const fact = surveyQuestionFact(field.type);
  const singleCheckbox = fact?.multiWhenManyOptions === true && parseOptionsText(field.optionsText).length <= 1;
  if (fact?.emptyOptions === "on" || singleCheckbox) {
    return (
      <label className="grid gap-2 text-sm">
        <span>
          {label}
          <RequiredMark required={field.required} />
        </span>
        <Checkbox />
      </label>
    );
  }
  return (
    <label className="grid gap-2 text-sm">
      <span>
        {label}
        <RequiredMark required={field.required} />
      </span>
      <CollectionInput field={field} fileExtensions={fileExtensions} />
    </label>
  );
}

function CollectionInput({ field, fileExtensions }: { field: SurveyBuilderField; fileExtensions: readonly string[] }) {
  const fact = surveyQuestionFact(field.type);
  if (fact?.rows) {
    return <Textarea rows={field.rows || 3} placeholder={field.placeholder} />;
  }
  if (fact?.collect === "checked" && fact.emptyOptions !== "on") {
    const options = choiceOptions(field);
    const inputType = fact.multiWhenManyOptions ? "checkbox" : "radio";
    return (
      <span className="grid gap-2">
        {inputType === "radio" ? (
          <RadioGroup>
            {options.map((option) => (
              <label key={option.value} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={option.value} id={`${field.id}-${option.value}`} />
                {option.image ? <img src={option.image} alt="" className="size-10 rounded-md object-cover" /> : null}
                {option.label}
              </label>
            ))}
          </RadioGroup>
        ) : options.map((option) => (
          <label key={option.value} className="flex items-center gap-2 text-sm">
            <Checkbox id={`${field.id}-${option.value}`} />
            {option.label}
          </label>
        ))}
      </span>
    );
  }
  if (fact?.answer === "option" && fact.collect === "field") {
    const options = choiceOptions(field);
    return (
      <NativeSelect defaultValue="">
        <NativeSelectOption value="">{field.placeholder}</NativeSelectOption>
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    );
  }
  if (fact?.scale) {
    const [start, end] = scaleBounds(field);
    return <input className="w-full accent-primary" type="range" min={start} max={end} defaultValue={start} />;
  }
  if (fact?.file) {
    return <Input type="file" accept={previewFileAccept(field.accept, fileExtensions)} multiple={field.maxFiles > 1} />;
  }
  if (fact?.input === "hidden") return <input type="hidden" value={field.placeholder} />;
  const type = surveyInputType(field.type) || "text";
  return <Input type={type} placeholder={field.placeholder} />;
}

function blankItems(source: string) {
  const items: Array<{ type: "text"; text: string } | { type: "input"; placeholder: string }> = [];
  const pattern = /\$\{([^{}]*)\}/g;
  let cursor = 0;
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) items.push({ type: "text", text: source.slice(cursor, index) });
    items.push({ type: "input", placeholder: match[1].trim() });
    cursor = index + match[0].length;
  }
  if (cursor < source.length) items.push({ type: "text", text: source.slice(cursor) });
  return items;
}

function BlankItems({ source, required }: { source: string; required: boolean }) {
  const items = blankItems(source);
  const firstText = items.findIndex((item) => item.type === "text");
  return (
    <p className="leading-7 whitespace-pre-wrap">
      {items.map((item, index) => item.type === "text" ? (
        <span key={index} className="whitespace-pre-wrap">
          {item.text}
          {required && index === firstText ? <span className="text-destructive"> *</span> : null}
        </span>
      ) : (
        <GrowBlank key={index} placeholder={item.placeholder} />
      ))}
      {required && firstText < 0 ? <span className="text-destructive"> *</span> : null}
    </p>
  );
}

function GrowBlank({ placeholder }: { placeholder: string }) {
  const [value, setValue] = useState("");
  const slotRef = useRef<HTMLSpanElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const [wrap, setWrap] = useState(false);
  const shown = value.length > 0 ? value : (placeholder || "\u00a0");
  useLayoutEffect(() => {
    const probe = probeRef.current;
    const parent = slotRef.current?.parentElement;
    if (!probe || !parent) return;
    const measure = () => setWrap(probe.scrollWidth > parent.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [shown]);
  return (
    <span ref={slotRef} className={`relative inline-grid min-w-16 align-baseline ${wrap ? "w-full" : "max-w-full"}`}>
      <span ref={probeRef} aria-hidden="true" className="pointer-events-none invisible absolute whitespace-nowrap px-1 text-sm leading-7">{shown}</span>
      <span aria-hidden="true" className="invisible col-start-1 row-start-1 min-w-16 whitespace-nowrap px-1 text-sm leading-7">
        {shown}
      </span>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(event) => setValue(event.target.value.replace(/\n/g, ""))}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        className="col-start-1 row-start-1 h-full w-full min-w-0 overflow-hidden border-0 border-b border-input bg-transparent px-1 text-sm leading-7 text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring"
      />
    </span>
  );
}

function RequiredMark({ required }: { required: boolean }) {
  return required ? <span className="text-destructive"> *</span> : null;
}

function PreviewFrame({ children }: { children: ReactNode }) {
  return <div className="rounded-md border bg-background p-3 text-sm text-foreground">{children}</div>;
}

function previewFileAccept(accept: string, extensions: readonly string[]) {
  const tokens = extensions.map((item) => item.trim().toLowerCase()).filter(Boolean);
  const site = tokens.includes("*") ? [] : tokens;
  const own = accept.split(",").map((item) => item.trim()).filter(Boolean);
  if (!site.length) return own.length ? own.join(",") : undefined;
  const ownExtensions = own.filter((item) => item.startsWith("."));
  const ownOther = own.filter((item) => !item.startsWith("."));
  if (ownOther.length || !ownExtensions.length) return site.join(",");
  const allowed = new Set(site);
  const kept = ownExtensions.map((item) => item.toLowerCase()).filter((item) => allowed.has(item));
  return kept.length ? kept.join(",") : site.join(",");
}

const rankDropAnimation = {
  duration: 250,
  easing: "cubic-bezier(0.18, 0.67, 0.6, 1.22)",
  sideEffects: defaultDropAnimationSideEffects({
    styles: {
      active: {
        opacity: "0.5",
      },
    },
  }),
};

function RankOrder({ options }: { options: { value: string; label: string }[] }) {
  const signature = options.map((option) => option.value).join("\n");
  const [state, setState] = useState({ signature, order: options.map((option) => option.value) });
  const order = state.signature === signature ? state.order : options.map((option) => option.value);
  const items = order.flatMap((value) => {
    const option = options.find((item) => item.value === value);
    return option ? [option] : [];
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const activeIndex = items.findIndex((item) => item.value === activeId);
  const active = activeIndex >= 0 ? items[activeIndex] : undefined;
  function onDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }
  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    setActiveId(null);
    if (!over || active.id === over.id) return;
    const oldIndex = items.findIndex((item) => item.value === active.id);
    const newIndex = items.findIndex((item) => item.value === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    setState({ signature, order: arrayMove(items, oldIndex, newIndex).map((item) => item.value) });
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToWindowEdges]}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setActiveId(null)}
    >
      <SortableContext items={items.map((item) => item.value)} strategy={verticalListSortingStrategy}>
        <div className="grid gap-2">
          {items.map((item, index) => <RankRow key={item.value} item={item} index={index} />)}
        </div>
      </SortableContext>
      <DragOverlay dropAnimation={rankDropAnimation}>
        {active ? <RankRow item={active} index={activeIndex} overlay /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function RankRow({
  item,
  index,
  overlay = false,
}: {
  item: { value: string; label: string };
  index: number;
  overlay?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.value });
  return (
    <div
      ref={overlay ? undefined : setNodeRef}
      style={overlay
        ? { transform: "scale(1.02)" }
        : { transform: CSS.Translate.toString(transform), transition, zIndex: isDragging ? 1 : undefined }}
      className={cn(
        "flex min-h-9 items-center gap-2 rounded-md border bg-background px-3 py-2 text-left text-sm shadow-xs touch-none select-none",
        isDragging && !overlay && "border-dashed border-muted-foreground/20 bg-muted/20 opacity-30",
        overlay && "z-50 cursor-grabbing bg-background opacity-100 shadow-lg",
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2",
          overlay ? "cursor-grabbing" : "cursor-grab",
          isDragging && !overlay && "opacity-0",
        )}
        {...(overlay ? {} : attributes)}
        {...(overlay ? {} : listeners)}
      >
        <span className="w-6 shrink-0 text-xs text-muted-foreground tabular-nums">{index + 1}</span>
        <span className="min-w-0 flex-1">{item.label}</span>
        <GripVertical className="size-4 shrink-0 text-muted-foreground/50" />
      </div>
    </div>
  );
}

function choiceOptions(field: SurveyBuilderField) {
  const options = parseOptionsText(field.optionsText);
  return options.length > 0 ? options : [{ label: msg("Option"), value: "option" }];
}

function scaleBounds(field: SurveyBuilderField): [number, number] {
  const fallback: [number, number] = surveyQuestionFact(field.type)?.scaleKind === "slider" ? [0, 100] : [0, 10];
  const min = field.min.trim() === "" ? fallback[0] : Number(field.min);
  const max = field.max.trim() === "" ? fallback[1] : Number(field.max);
  const start = Number.isFinite(min) ? min : fallback[0];
  const end = Number.isFinite(max) ? max : fallback[1];
  return end < start ? [start, start] : [start, end];
}

function scaleStops(field: SurveyBuilderField) {
  const [start, end] = scaleBounds(field);
  if (!Number.isInteger(start) || !Number.isInteger(end) || end - start > 20) return [start];
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}
