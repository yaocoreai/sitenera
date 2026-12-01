import { useContext, useRef } from "react";
import { z } from "zod";
import { ParentFormAgentContext } from "../form/agent";
import { useComponentAgent } from "./components";
import { FormControlPickerContext } from "./picker";
import { definePageAction, type PageAgent } from "./runtime";

const fileKinds = ["image", "media", "audio", "file"] as const;
export function useEditorPickerAgent({
  enabled, field, openFile, openLink,
}: {
  enabled: boolean;
  field?: string;
  openFile?: (kind: typeof fileKinds[number]) => Promise<void>;
  openLink?: () => Promise<void>;
}) {
  const editor = useContext(FormControlPickerContext);
  const parent = useContext(ParentFormAgentContext);
  const busy = useRef(false);
  function open(run: () => Promise<void>) {
    if (busy.current) return false;
    busy.current = true;
    void Promise.resolve().then(run).catch(() => {}).finally(() => { busy.current = false; });
    return true;
  }
  useComponentAgent("resourceField", () => {
    const actions: Record<string, PageAgent["actions"][string]> = {};
    if (openFile) actions.openAssetPicker = definePageAction({
      interfaceOnly: true,
      description: "Open the asset picker for the editor's current insertion position. Rediscover the picker before selecting.",
      input: z.strictObject({ kind: z.enum(fileKinds) }),
      run: ({ kind }) => ({ status: open(() => openFile(kind)) ? "ok" : "unavailable" }),
    });
    if (openLink) actions.openLinkPicker = definePageAction({
      interfaceOnly: true,
      description: "Open the link editor for the current document selection or insertion position.",
      input: z.strictObject({}),
      run: () => ({ status: open(openLink) ? "ok" : "unavailable" }),
    });
    return { context: { resourceKind: "editor", field: field ?? editor?.field ?? null }, actions };
  }, editor?.kind === "editor" && parent !== "inactive" && enabled && Boolean(openFile || openLink));
}
