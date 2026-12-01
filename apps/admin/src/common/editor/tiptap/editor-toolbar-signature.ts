import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { redoDepth, undoDepth } from "@tiptap/pm/history";
import { isInTable, selectedRect } from "@tiptap/pm/tables";
import { editorLinkSelection } from "./link-selection";

export const toolbarMark = {
  undo: 0,
  redo: 1,
  paragraph: 2,
  heading1: 3,
  heading2: 4,
  heading3: 5,
  heading4: 6,
  heading5: 7,
  heading6: 8,
  blockquote: 9,
  bold: 10,
  italic: 11,
  underline: 12,
  strike: 13,
  code: 14,
  codeBlock: 15,
  highlight: 16,
  bulletList: 17,
  orderedList: 18,
  taskList: 19,
  alignLeft: 20,
  alignCenter: 21,
  alignRight: 22,
  alignJustify: 23,
  link: 24,
  table: 25,
} as const;

export type ToolbarReading = {
  text: string;
  presentation: boolean;
  on: readonly boolean[];
  color: string;
  fontFamily: string;
  fontSize: string;
  highlight: string;
  language: string;
  canDeleteColumn: boolean;
  canDeleteRow: boolean;
  canRemoveLink: boolean;
};

const readings = new WeakMap<EditorState, ToolbarReading>();

export function toolbarReading(editor: Editor, presentation: boolean): ToolbarReading {
  const state = editor.state;
  const cached = readings.get(state);
  if (cached?.presentation === presentation) return cached;
  const formatting = state.selection.empty
    ? collapsedToolbarSignature(editor, presentation)
    : rangedToolbarSignature(editor, presentation);
  const rect = isInTable(state) ? selectedRect(state) : null;
  const canDeleteColumn = rect !== null && rect.right - rect.left < rect.map.width;
  const canDeleteRow = rect !== null && rect.bottom - rect.top < rect.map.height;
  const reading = {
    ...formatting,
    text: [formatting.text, canDeleteColumn, canDeleteRow, formatting.canRemoveLink].join("\0"),
    canDeleteColumn,
    canDeleteRow,
  };
  readings.set(state, reading);
  return reading;
}

export function toolbarSignature(editor: Editor, presentation: boolean) {
  return toolbarReading(editor, presentation).text;
}

const noMarkAttrs: { readonly [key: string]: unknown } = {};

function collapsedToolbarSignature(editor: Editor, presentation: boolean) {
  const { state } = editor;
  const { $from } = state.selection;
  let paragraph = false;
  let blockquote = false;
  let codeBlock = false;
  let bulletList = false;
  let orderedList = false;
  let taskList = false;
  let table = false;
  let headingLevel: unknown;
  let align: unknown;
  let language: unknown;
  for (let depth = $from.depth; depth >= 0; depth -= 1) {
    const node = $from.node(depth);
    const name = node.type.name;
    if (name === "paragraph") paragraph = true;
    else if (name === "heading") { if (headingLevel === undefined) headingLevel = node.attrs.level; }
    else if (name === "blockquote") blockquote = true;
    else if (name === "codeBlock") { codeBlock = true; if (language === undefined) language = node.attrs.language; }
    else if (name === "bulletList") bulletList = true;
    else if (name === "orderedList") orderedList = true;
    else if (name === "taskList") taskList = true;
    else if (name === "table") table = true;
    if (typeof node.attrs.textAlign === "string" && align === undefined) align = node.attrs.textAlign;
  }
  let bold = false;
  let italic = false;
  let underline = false;
  let strike = false;
  let code = false;
  let highlight = false;
  let link = false;
  let style: { readonly [key: string]: unknown } | undefined;
  let highlightAttrs: { readonly [key: string]: unknown } | undefined;
  const cursorMarks = state.storedMarks || $from.marks();
  for (const mark of cursorMarks) {
    const name = mark.type.name;
    if (name === "bold") bold = true;
    else if (name === "italic") italic = true;
    else if (name === "underline") underline = true;
    else if (name === "strike") strike = true;
    else if (name === "code") code = true;
    else if (name === "highlight") highlight = true;
    else if (name === "link") link = true;
    if (!presentation) continue;
    if (name === "textStyle" && style === undefined) style = mark.attrs;
    if (name === "highlight" && highlightAttrs === undefined) highlightAttrs = mark.attrs;
  }
  if (presentation && state.storedMarks && (style === undefined || highlightAttrs === undefined)) {
    for (const mark of state.selection.$head.marks()) {
      if (style === undefined && mark.type.name === "textStyle") style = mark.attrs;
      if (highlightAttrs === undefined && mark.type.name === "highlight") highlightAttrs = mark.attrs;
    }
  }
  const [undo, redo] = historyAvailable(state);
  const marks = [
    undo,
    redo,
    paragraph,
    headingLevel === 1,
    headingLevel === 2,
    headingLevel === 3,
    headingLevel === 4,
    headingLevel === 5,
    headingLevel === 6,
    blockquote,
    bold,
    italic,
    underline,
    strike,
    code,
    codeBlock,
    highlight,
    bulletList,
    orderedList,
    taskList,
    align === "left",
    align === "center",
    align === "right",
    align === "justify",
    link,
    table,
  ];
  const canRemoveLink = link || editorLinkSelection(editor).attrs !== undefined;
  if (!presentation) return toolbarReadingFrom(false, marks, canRemoveLink);
  return toolbarReadingFrom(true, marks, canRemoveLink, textAttr(style ?? noMarkAttrs, "color"), textAttr(style ?? noMarkAttrs, "fontFamily"), textAttr(style ?? noMarkAttrs, "fontSize"), textAttr(highlightAttrs ?? noMarkAttrs, "color"), typeof language === "string" ? language : "");
}

function rangedToolbarSignature(editor: Editor, presentation: boolean) {
  const { state } = editor;
  const { from, to } = state.selection;
  const ranges = state.selection.ranges;
  const simple = ranges.length === 1 && ranges[0]?.$from.pos === from && ranges[0]?.$to.pos === to;
  const facts = blankSelectionFacts(state);
  walkSelection(state, from, to, true, simple, presentation, facts);
  if (!simple) for (const range of ranges) walkSelection(state, range.$from.pos, range.$to.pos, false, true, presentation, facts);
  const span = to - from;
  const nodeOn = (name: string) => (facts.sums.get(name) ?? 0) >= span;
  const alignOn = (align: AlignName) => facts.alignNode[align] >= span || markOn(facts.alignMark[align]);
  const [undo, redo] = historyAvailable(state);
  const marks = [
    undo,
    redo,
    nodeOn("paragraph"),
    facts.heading[1]! >= span,
    facts.heading[2]! >= span,
    facts.heading[3]! >= span,
    facts.heading[4]! >= span,
    facts.heading[5]! >= span,
    facts.heading[6]! >= span,
    nodeOn("blockquote"),
    markOn(facts.named[0]!),
    markOn(facts.named[1]!),
    markOn(facts.named[2]!),
    markOn(facts.named[3]!),
    markOn(facts.named[4]!),
    nodeOn("codeBlock"),
    markOn(facts.named[5]!),
    nodeOn("bulletList"),
    nodeOn("orderedList"),
    nodeOn("taskList"),
    alignOn("left"),
    alignOn("center"),
    alignOn("right"),
    alignOn("justify"),
    markOn(facts.named[6]!),
    nodeOn("table"),
  ];
  const canRemoveLink = facts.named[6]!.matched > 0;
  if (!presentation) return toolbarReadingFrom(false, marks, canRemoveLink);
  return toolbarReadingFrom(true, marks, canRemoveLink, facts.color, facts.fontFamily, facts.fontSize, facts.highlight, facts.language);
}

function toolbarReadingFrom(presentation: boolean, marks: boolean[], canRemoveLink: boolean, color = "", fontFamily = "", fontSize = "", highlight = "", language = "") {
  const text = presentation
    ? [...marks, color, fontFamily, fontSize, highlight, language].join("\0")
    : marks.join("\0");
  return { text, presentation, on: marks, canRemoveLink, color, fontFamily, fontSize, highlight, language };
}

function historyAvailable(state: Editor["state"]) {
  return [undoDepth(state) > 0, redoDepth(state) > 0] as const;
}

const namedMarkNames = ["bold", "italic", "underline", "strike", "code", "highlight", "link"] as const;
const alignNames = ["left", "center", "right", "justify"] as const;
type AlignName = (typeof alignNames)[number];

type MarkRun = {
  type: ProseMirrorNode["type"]["schema"]["marks"][string] | null;
  missing: boolean;
  selectionRange: number;
  matched: number;
  excluded: number;
  blockedDepth: number;
};

type SelectionFacts = {
  sums: Map<string, number>;
  heading: number[];
  alignNode: Record<AlignName, number>;
  named: MarkRun[];
  alignMark: Record<AlignName, MarkRun>;
  language: string;
  color: string;
  fontFamily: string;
  fontSize: string;
  highlight: string;
  sawStyle: boolean;
  sawHighlight: boolean;
};

function blankMarkRun(type: MarkRun["type"], missing = false): MarkRun {
  return { type, missing, selectionRange: 0, matched: 0, excluded: 0, blockedDepth: -1 };
}

function blankSelectionFacts(state: Editor["state"]): SelectionFacts {
  const alignNode = { left: 0, center: 0, right: 0, justify: 0 };
  const alignMark = {
    left: blankMarkRun(null),
    center: blankMarkRun(null),
    right: blankMarkRun(null),
    justify: blankMarkRun(null),
  };
  return {
    sums: new Map(),
    heading: [0, 0, 0, 0, 0, 0, 0],
    alignNode,
    named: namedMarkNames.map((name) => {
      const type = state.schema.marks[name] ?? null;
      return blankMarkRun(type, !type);
    }),
    alignMark,
    language: "",
    color: "",
    fontFamily: "",
    fontSize: "",
    highlight: "",
    sawStyle: false,
    sawHighlight: false,
  };
}

function walkSelection(state: Editor["state"], from: number, to: number, nodes: boolean, marks: boolean, presentation: boolean, facts: SelectionFacts) {
  const ends: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    while (ends.length > 0 && ends[ends.length - 1]! <= pos) ends.pop();
    const depth = ends.length;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.nodeSize);
    ends.push(pos + node.nodeSize);
    const range = end > start ? end - start : 0;
    if (nodes && !node.isText) {
      const name = node.type.name;
      if (range > 0) {
        facts.sums.set(name, (facts.sums.get(name) ?? 0) + range);
        if (name === "heading") {
          const level = node.attrs.level;
          if (level === 1 || level === 2 || level === 3 || level === 4 || level === 5 || level === 6) facts.heading[level] += range;
        }
        const align = node.attrs.textAlign;
        if (isAlign(align)) facts.alignNode[align] += range;
      }
      if (presentation && name === "codeBlock") {
        const language = node.attrs.language;
        facts.language = typeof language === "string" ? language : "";
      }
    }
    if (!marks) return;
    for (const run of facts.named) noteNamed(run, node, range, depth);
    for (const align of alignNames) noteAlign(facts.alignMark[align], node, range, align);
    if (presentation) captureStyle(facts, node);
  });
}

function noteNamed(run: MarkRun, node: ProseMirrorNode, range: number, depth: number) {
  if (run.missing || range <= 0) return;
  if (run.blockedDepth >= 0) {
    if (depth > run.blockedDepth) return;
    run.blockedDepth = -1;
  }
  const type = run.type;
  if (type && node.inlineContent && !node.type.allowsMarkType(type)) {
    run.blockedDepth = depth;
    return;
  }
  if (!node.isText && node.marks.length === 0) return;
  run.selectionRange += range;
  for (const mark of node.marks) {
    if (type && mark.type === type) run.matched += range;
    else if (type && mark.type.excludes(type)) run.excluded += range;
  }
}

function noteAlign(run: MarkRun, node: ProseMirrorNode, range: number, align: string) {
  if (range <= 0 || (!node.isText && node.marks.length === 0)) return;
  run.selectionRange += range;
  for (const mark of node.marks) {
    if (mark.attrs.textAlign === align) run.matched += range;
    run.excluded += range;
  }
}

function captureStyle(facts: SelectionFacts, node: ProseMirrorNode) {
  if (facts.sawStyle && facts.sawHighlight) return;
  for (const mark of node.marks) {
    const name = mark.type.name;
    if (!facts.sawStyle && name === "textStyle") {
      facts.color = textAttr(mark.attrs, "color");
      facts.fontFamily = textAttr(mark.attrs, "fontFamily");
      facts.fontSize = textAttr(mark.attrs, "fontSize");
      facts.sawStyle = true;
    }
    if (!facts.sawHighlight && name === "highlight") {
      facts.highlight = textAttr(mark.attrs, "color");
      facts.sawHighlight = true;
    }
  }
}

function isAlign(value: unknown): value is AlignName {
  return value === "left" || value === "center" || value === "right" || value === "justify";
}

function markOn(run: MarkRun) {
  if (run.missing || run.selectionRange === 0) return false;
  return (run.matched > 0 ? run.matched + run.excluded : run.matched) >= run.selectionRange;
}

function textAttr(attrs: { readonly [key: string]: unknown }, key: string) {
  const value = attrs[key];
  return typeof value === "string" ? value : "";
}
