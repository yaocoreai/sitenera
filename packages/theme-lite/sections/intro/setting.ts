import { defineSection } from "@platform/theme/define.ts";

export default defineSection({
  label: "Introduction",
  agentDescription: "A heading and plain-text description with an optional link. Use the primary heading for the first section only.",
  groups: ["page"],
  settings: [
    { type: "text", id: "title", label: "Heading", locale: true, default: "Give your site a starting point" },
    { type: "textarea", id: "description", label: "Description", locale: true, default: "Edit this section to introduce your project." },
    { type: "switch", id: "primary", label: "Primary heading", default: false },
    { type: "text", id: "linkLabel", label: "Link label", locale: true, default: "" },
    { type: "link", id: "href", label: "Link destination", locale: true },
  ],
  messages: [],
});
