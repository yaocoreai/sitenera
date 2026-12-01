import { asRecord } from "../../../theme/refs.ts";
import type { MockSection } from "./payload.ts";

type Slots<T = unknown> = Readonly<Record<string, readonly T[]>>;
const prefixes = { layout: "l", template: "t", page: "p" } as const;
type Scope = keyof typeof prefixes;
const scopes = Object.keys(prefixes) as Scope[];
const generatedSections = new WeakSet<MockSection>();

export function withSectionIds(slots: Slots<MockSection> = {}, scope: Scope): Slots<MockSection> {
  const used = new Set<string>();
  for (const section of sectionsIn(slots)) if (section.id !== undefined) used.add(section.id);
  const allocate = sectionIdAllocator(scope, used);
  return mapSlots(slots, (section, slot) => {
    if (typeof section?.key !== "string" || section.id !== undefined) return section;
    const generated = { ...section, id: allocate(slot) };
    generatedSections.add(generated);
    return generated;
  });
}

export function resolveMockSectionIds(documents: Record<Scope, Slots>): Record<Scope, Slots> {
  const explicit = new Set<string>();
  const reserved = new Set<string>();
  for (const scope of scopes) {
    for (const section of sectionsIn(documents[scope])) {
      if (section.id === undefined) continue;
      reserved.add(section.id);
      if (!generatedSections.has(section)) explicit.add(section.id);
    }
  }

  const seen = new Set<string>();
  const resolved = { ...documents };
  for (const scope of scopes) {
    const allocate = sectionIdAllocator(scope, reserved);
    resolved[scope] = mapSlots(documents[scope], (item, slot) => {
      if (!isSection(item) || item.id === undefined || !generatedSections.has(item)) return item;
      const id = explicit.has(item.id) || seen.has(item.id) ? allocate(slot) : item.id;
      seen.add(id);
      return id === item.id ? item : { ...item, id };
    });
  }
  return resolved;
}

function mapSlots<T>(slots: Slots<T>, map: (section: T, slot: string) => T): Slots<T> {
  return Object.fromEntries(Object.entries(slots).map(([slot, sections]) => [slot,
    Array.isArray(sections) ? sections.map(section => map(section, slot)) : sections,
  ]));
}

function* sectionsIn(slots: Slots) {
  for (const sections of Object.values(slots)) {
    if (!Array.isArray(sections)) continue;
    for (const item of sections) if (isSection(item)) yield item;
  }
}

function isSection(value: unknown): value is MockSection {
  const record = asRecord(value);
  return typeof record?.key === "string" && (record.id === undefined || typeof record.id === "string");
}

function sectionIdAllocator(scope: Scope, used: Set<string>) {
  let ordinal = 0;
  return (slot: string) => {
    while (ordinal < 26 * 26) {
      const id = prefixes[scope] + String.fromCharCode(97 + Math.floor(ordinal / 26), 97 + ordinal % 26);
      ordinal += 1;
      if (used.has(id)) continue;
      used.add(id);
      return id;
    }
    throw new Error(`No generated section IDs left for slot "${slot}". Set explicit IDs for additional sections.`);
  };
}
