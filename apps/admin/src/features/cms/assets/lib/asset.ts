export type CmsAssetProvider = any;
export type CmsAssetSource = any;
export type CmsAssetBrowser = any;
export type CmsAssetResource = CmsAssetBrowser["items"][number];
export type CmsAssetDirectory = Extract<
  CmsAssetBrowser["directories"][number],
  { id: string }
>;
export type CreateCmsAssetResourceExtension = Omit<any, "sourceId">;
