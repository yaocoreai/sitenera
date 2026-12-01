import { defineCmsValue } from "../type-declaration.ts";
import { cmsDeclaredModuleReference, cmsModuleReferenceFits } from "../value/resource-ref.ts";
import { schemaModule } from "../value/behavior.ts";
import { moduleReference } from "./field-reference.ts";

export const moduleValueNames = ["module", "modules"] as const;

export const moduleValues = [
  defineCmsValue("module", {
    role: "reference",
    resource: "module",
    many: false,
    item: null,
    release: "delete",
    invalid: "module reference",
    schema: schemaModule,
    accept: (value, node) => cmsModuleReferenceFits(value, node.reference),
    reference: moduleReference,
  }),
  defineCmsValue("modules", {
    role: "reference",
    resource: "module",
    many: true,
    idListReference: cmsDeclaredModuleReference,
    item: "module",
    release: "strip",
    invalid: "module reference",
    schema: schemaModule,
    accept: (value, node) => cmsModuleReferenceFits(value, node.reference),
    reference: moduleReference,
  }),
];
