import { z } from "zod";
import { useComponentAgent } from "./components.ts";
import { definePageAction, type PageAgent } from "./runtime.ts";

const noActions: PageAgent["actions"] = {};

export function useTabsAgent({
  value, tabs, onChange, enabled = true, busy = false,
}: {
  value: string;
  tabs: readonly string[];
  onChange: (tab: string) => void;
  enabled?: boolean;
  busy?: boolean;
}) {
  useComponentAgent("tabs", () => ({
    context: { activeTab: value, tabs, busy },
    actions: busy ? noActions : {
      selectTab: definePageAction({
        interfaceOnly: true,
        description: "Switch to an available editor tab without saving. Rediscover the active form afterward.",
        input: z.strictObject({ tab: z.string().min(1).max(80) }),
        run: ({ tab }) => {
          if (!tabs.includes(tab)) return { status: "unavailable" };
          onChange(tab);
          return { status: "ok", output: { requestedTab: tab } };
        },
      }),
    },
  }), enabled);
}
