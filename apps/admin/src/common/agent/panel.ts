import { z } from "zod";
import { useContext } from "react";
import { AgentSheetContext, useComponentAgent } from "./components.ts";
import { AssistantModalContext, type PanelCloseBlock } from "./modal.ts";
import { defineClosingPageAction, type PageActionResult } from "./runtime.ts";

export function PanelAgent({ label, onClose }: {
  label: string;
  onClose: () => PanelCloseBlock | void;
}) {
  const id = useContext(AgentSheetContext)?.path.at(-1)?.id;
  const closePanel = useContext(AssistantModalContext)?.closePanel;
  useComponentAgent("panel", () => ({
    context: { label },
    actions: {
      close: defineClosingPageAction({
        description: "Close this panel without submitting it. Rediscover the active page controls afterward.",
        input: z.strictObject({}),
        run: async (_args, signal): Promise<PageActionResult> => {
          if (closePanel && id) {
            const reason = await closePanel(id, signal);
            if (reason) return { status: "unavailable", output: { reason } };
            return { status: "ok", output: { closed: true } };
          }
          const reason = onClose();
          if (reason) return { status: "unavailable", output: { reason } };
          return { status: "ok", output: { requested: "close" } };
        },
      }),
    },
  }));
  return null;
}
