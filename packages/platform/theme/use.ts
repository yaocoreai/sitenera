import type { ErrorPayload, PagePayload } from "./payload.ts";
import { requestMemoKey } from "./request-memo.ts";
import { readString } from "./refs.ts";
import { applySettingBinds } from "./setting-bind.ts";
import type { SectionInstance } from "./slots.ts";
import type { SeoPageList } from "./pagination.ts";

export type SectionProps = Readonly<{ payload: PagePayload; section: SectionInstance }>;

type DocumentPayload = PagePayload | ErrorPayload;

export function useSection(props: SectionProps) {
  const setting = applySettingBinds(props.payload, props.section.setting, props.section.settingBinds);
  const messages = props.section.messages;
  return {
    payload: props.payload,
    instance: props.section,
    id: props.section.id ?? "",
    key: props.section.key,
    setting,
    messages,
    text: (id: string) => readString(setting[id]) || readString(messages?.[id]),
    value: (id: string) => setting[id] ?? messages?.[id],
  };
}

export function useLayout(payload: DocumentPayload) {
  const document = payload.theme;
  return {
    payload,
    document,
    setting: applySettingBinds(payload, document?.setting ?? {}, document?.settingBinds),
    messages: document?.messages ?? {},
  };
}

export function useTemplate(payload: DocumentPayload) {
  const document = payload.template;
  return {
    payload,
    document,
    key: document?.key || payload.page?.templateKey || "",
    setting: applySettingBinds(payload, document?.setting ?? {}, document?.settingBinds),
    messages: document?.messages ?? {},
  };
}

export function sectionListKey(section: SectionInstance) {
  return requestMemoKey(section);
}

export function preparedSectionList<Result>(section: ReturnType<typeof useSection>) {
  return section.payload.sectionLists?.[sectionListKey(section.instance)]?.data as Result | undefined;
}

export function preparedSectionData<Result>(payload: PagePayload, instance: SectionInstance): Result | undefined {
  return payload.sectionData?.[sectionListKey(instance)] as Result | undefined;
}

export function sectionListData(lists: readonly SeoPageList[]): NonNullable<PagePayload["sectionLists"]> {
  return Object.fromEntries(lists.flatMap(list => list.section
    ? [[sectionListKey(list.section), { section: list.section, data: list.renderData ?? list }]] : []));
}
