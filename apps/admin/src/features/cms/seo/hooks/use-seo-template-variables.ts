import { useQuery } from "@tanstack/react-query";

import {
  buildSeoDefinitionVariables,
  groupSeoBuiltinVariables,
} from "../lib/seo-template";
import { listAllFieldDefinitions } from "../../field/lib/field-list";

type UseSeoTemplateVariablesInput = Readonly<{
  open: boolean;
  siteId: string;
  moduleId: string;
  baseVariables: readonly string[];
}>;

export function useSeoTemplateVariables(input: UseSeoTemplateVariablesInput) {
  const siteEnabled = input.open && Boolean(input.siteId);
  const moduleEnabled = siteEnabled && Boolean(input.moduleId);
  const siteDefinitions = useQuery({
    queryKey: [
      "cms",
      "seo-template-variables",
      input.siteId,
      "site",
      input.siteId,
    ],
    queryFn: () =>
      listAllFieldDefinitions({ siteId: input.siteId, ownerType: "site", ownerId: input.siteId, status: "active" }),
    enabled: siteEnabled,
  });
  const moduleDefinitions = useQuery({
    queryKey: [
      "cms",
      "seo-template-variables",
      input.siteId,
      "siteModule",
      input.moduleId,
    ],
    queryFn: () =>
      listAllFieldDefinitions({ siteId: input.siteId, ownerType: "siteModule", ownerId: input.moduleId, status: "active" }),
    enabled: moduleEnabled,
  });

  return {
    builtinGroups: groupSeoBuiltinVariables(input.baseVariables),
    site: buildSeoDefinitionVariables(siteDefinitions.data ?? [], "site"),
    module: buildSeoDefinitionVariables(
      moduleDefinitions.data ?? [],
      "siteModule",
    ),
    entry: buildSeoDefinitionVariables(
      moduleDefinitions.data ?? [],
      "siteModuleEntry",
    ),
    isSiteLoading: siteEnabled && siteDefinitions.isPending,
    isModuleLoading: moduleEnabled && moduleDefinitions.isPending,
    isSiteError: siteDefinitions.isError && siteDefinitions.data === undefined,
    isModuleError: moduleDefinitions.isError && moduleDefinitions.data === undefined,
  };
}
