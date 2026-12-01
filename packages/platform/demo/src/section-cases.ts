import { asRecord } from "@platform/theme/refs.ts";
import { sectionPreviewPayload } from "@platform/theme/section-preview.ts";
import { checkReferences, combineRefs, defaultSection, demoSections, demoSite, inspectPage, pageAt } from "./catalog.ts";
import { loadMockFiles } from "./mock-files.ts";
import type { MockSectionCase } from "./mock/index.ts";

const modules = import.meta.glob<MockSectionCase>("@demo-mocks/sections/**/*.ts", { import: "default" });
const sectionKeys = new Set(demoSections.map(section => section.key));

export function sectionCaseView(key: string, url: URL, scenario?: MockSectionCase) {
  const source = scenario?.page ? pageAt(scenario.page) : undefined;
  const page = source && inspectPage(source, url);
  const base = page?.payload ?? sectionPreviewPayload(url.origin);
  const payload = { ...base, refs: combineRefs(page?.payload.refs ?? demoSite.refs, scenario?.refs) };
  const section = defaultSection(key, scenario);
  const issues = page?.issues ?? (scenario?.page ? [`Unknown demo page "${scenario.page}" for this section case.`] : []);
  return { payload, section, issues };
}

export async function loadSectionCases(url: URL) {
  const loaded = await loadMockFiles(modules, isSectionCase, "defineMockSectionCase");
  const issues: string[] = [];
  const cases = loaded.flatMap(source => {
    const { file, value: scenario, issue } = source;
    if (!scenario) {
      if (issue) issues.push(issue);
      return [];
    }
    if (!sectionKeys.has(scenario.key)) {
      issues.push(`${file}: Unknown section "${scenario.key}".`);
      return [];
    }
    if (scenario.name === "default" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(scenario.name)) {
      issues.push(`${file}: Invalid section case name "${scenario.name}".`);
      return [];
    }
    const view = sectionCaseView(scenario.key, url, scenario);
    const invalid = [...view.issues, ...checkReferences(view.section, view.payload.refs, "section").issues];
    if (loaded.filter(candidate => candidate.value?.key === scenario.key && candidate.value.name === scenario.name).length > 1) {
      invalid.unshift(`Duplicate section case "${scenario.key}/${scenario.name}".`);
    }
    return [{ scenario, view, issues: invalid.map(issue => `${file}: ${issue}`) }];
  });
  return { cases, issues };
}


function isSectionCase(value: unknown): value is MockSectionCase {
  const definition = asRecord(value);
  return Boolean(definition && typeof definition.key === "string"
    && typeof definition.name === "string" && typeof definition.label === "string"
    && (definition.page === undefined || typeof definition.page === "string"));
}
