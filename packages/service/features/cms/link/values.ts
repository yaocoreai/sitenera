import { defineCmsType, defineCmsValue } from "../type-declaration.ts";
import { isCmsLinkValue } from "../contract/link.ts";

export const linkCmsType = defineCmsType({
  key: "link",
  kind: "inline",
  manifest: true,
  values: [
    defineCmsValue("link", { role: "inline", many: false, item: null, release: "delete", invalid: "CMS link", accept: (value) => isCmsLinkValue(value) }),
    defineCmsValue("links", { role: "inline", many: true, item: "link", release: "strip", invalid: "CMS link", accept: (value) => isCmsLinkValue(value) }),
  ],
});
