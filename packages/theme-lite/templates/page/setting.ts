import { defineTemplate } from "@platform/theme/define.ts";

export default defineTemplate({
  label: "Page",
  agentDescription: "A single-column page assembled from editable introduction sections.",
  settings: [],
  messages: [],
  slots: [{ key: "page.main", label: "Main", scope: "page", groups: ["page"], min: 0 }],
});
