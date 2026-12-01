export const cmsSiteFileContentKinds = ["text", "asset", "url"] as const;
export type CmsSiteFileContentKind = (typeof cmsSiteFileContentKinds)[number];

export const cmsSiteFileKindFacts = {
  text: { allowsRobots: true, storesContentType: true },
  asset: { allowsRobots: false, storesContentType: true },
  url: { allowsRobots: false, storesContentType: false },
} as const satisfies Record<CmsSiteFileContentKind, { allowsRobots: boolean; storesContentType: boolean }>;

export function siteFileAllowsRobots(kind: CmsSiteFileContentKind) {
  return cmsSiteFileKindFacts[kind].allowsRobots;
}

export function siteFileStoresContentType(kind: CmsSiteFileContentKind) {
  return cmsSiteFileKindFacts[kind].storesContentType;
}
