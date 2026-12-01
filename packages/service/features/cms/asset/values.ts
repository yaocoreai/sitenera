import { defineCmsValue } from "../type-declaration.ts";
import { cmsResourceReferenceFits, formatAssetReference } from "../value/resource-ref.ts";
import { assetReference } from "./field-reference.ts";

export const assetValueNames = ["file", "image", "audio", "video", "files", "images", "audios", "videos"] as const;

const assetKinds = ["file", "image", "audio", "video"] as const;

function assetValue(kind: (typeof assetKinds)[number], many: boolean) {
  const name = many ? `${kind}s` : kind;
  return defineCmsValue(name, {
    role: "reference",
    resource: "asset",
    many,
    item: many ? kind : null,
    release: "keep",
    invalid: `${kind} reference`,
    accept: (value) => cmsResourceReferenceFits(value, formatAssetReference(kind)),
    reference: assetReference(kind),
  });
}

export const assetValues = assetValueNames.map((name) => {
  const kind = assetKinds.find((item) => name === item || name === `${item}s`);
  if (!kind) throw new Error(`CMS asset value ${name} is not an asset kind`);
  return assetValue(kind, name !== kind);
});
