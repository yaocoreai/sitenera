import { defineCmsType } from "../type-declaration.ts";
import { assetResource } from "../value/resources.ts";
import "./publication.ts";
import { assetRef } from "./public-ref.ts";
import { assetValues } from "./values.ts";

export const assetCmsType = defineCmsType({
  key: "asset",
  kind: "public",
  manifest: true,
  values: assetValues,
  resource: assetResource,
  resolver: assetRef,
});
