import { defineCmsType } from "../type-declaration.ts";
import { moduleResource } from "../value/resources.ts";
import { moduleRef } from "../entry/public-ref.ts";
import { moduleValues } from "./values.ts";

export const moduleCmsType = defineCmsType({
  key: "module",
  kind: "public",
  manifest: true,
  values: moduleValues,
  resource: moduleResource,
  resolver: moduleRef,
});
