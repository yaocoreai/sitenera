import type { CmsVisibility } from "./visibility.ts";

export const cmsModuleKinds = ["page", "model"] as const;
export type CmsModuleKind = (typeof cmsModuleKinds)[number];

const moduleKindFacts = {
  page: {
    label: "Page",
    fixedVisibility: "public" as const,
    routePrefix: true,
    pageFilters: true,
    showsVisibility: false,
    showsRoute: true,
    requiresRoutePrefix: true,
    requiresTemplate: true,
    rejectsPageFields: false,
    entryPage: "required" as const,
  },
  model: {
    label: "Model",
    fixedVisibility: undefined,
    routePrefix: false,
    pageFilters: false,
    showsVisibility: true,
    showsRoute: false,
    requiresRoutePrefix: false,
    requiresTemplate: false,
    rejectsPageFields: true,
    entryPage: "forbidden" as const,
  },
} satisfies Record<CmsModuleKind, {
  label: string;
  fixedVisibility: CmsVisibility | undefined;
  routePrefix: boolean;
  pageFilters: boolean;
  showsVisibility: boolean;
  showsRoute: boolean;
  requiresRoutePrefix: boolean;
  requiresTemplate: boolean;
  rejectsPageFields: boolean;
  entryPage: "required" | "forbidden";
}>;

export function isCmsModuleKind(value: string): value is CmsModuleKind {
  return (cmsModuleKinds as readonly string[]).includes(value);
}

export function cmsModuleKindLabel(value: string) {
  return isCmsModuleKind(value) ? moduleKindFacts[value].label : value;
}

export function cmsModuleKindFixedVisibility(kind: CmsModuleKind) {
  return moduleKindFacts[kind].fixedVisibility;
}

export function cmsModuleKindUsesRoutePrefix(kind: string) {
  return isCmsModuleKind(kind) && moduleKindFacts[kind].routePrefix;
}

export function cmsModuleKindEntryPage(value: string): "required" | "forbidden" | "unknown" {
  return isCmsModuleKind(value) ? moduleKindFacts[value].entryPage : "unknown";
}

export function cmsModuleKindHasPages(value: string) {
  return cmsModuleKindEntryPage(value) === "required";
}

export function cmsModuleKindHasPageFilters(value: string | undefined) {
  return Boolean(value && isCmsModuleKind(value) && moduleKindFacts[value].pageFilters);
}

export function cmsModuleKindShowsVisibility(value: string) {
  return isCmsModuleKind(value) && moduleKindFacts[value].showsVisibility;
}

export function cmsModuleKindShowsRoute(value: string) {
  return isCmsModuleKind(value) && moduleKindFacts[value].showsRoute;
}

export function cmsModuleKindRequiresRoutePrefix(kind: CmsModuleKind) {
  return moduleKindFacts[kind].requiresRoutePrefix;
}

export function cmsModuleKindRequiresTemplate(kind: CmsModuleKind) {
  return moduleKindFacts[kind].requiresTemplate;
}

export function cmsModuleKindRejectsPageFields(kind: CmsModuleKind) {
  return moduleKindFacts[kind].rejectsPageFields;
}

export function cmsModuleKindsUsingRoutePrefix() {
  return cmsModuleKinds.filter((kind) => moduleKindFacts[kind].routePrefix);
}

export function cmsModuleKindsWithPages() {
  return cmsModuleKinds.filter((kind) => moduleKindFacts[kind].entryPage === "required");
}

export function cmsModuleKindsForbiddingPages() {
  return cmsModuleKinds.filter((kind) => moduleKindFacts[kind].entryPage === "forbidden");
}
