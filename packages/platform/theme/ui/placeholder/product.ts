import type { PlaceholderDefinition } from "./types.ts";

export default {
  width: 4,
  height: 5,
  viewBoxWidth: 400,
  viewBoxHeight: 500,
  body: '<path d="M132 170V98a68 68 0 0 1 136 0v72h-32V98a36 36 0 0 0-72 0v72z"/><rect opacity=".4" x="50" y="152" width="300" height="328" rx="18"/>',
} satisfies PlaceholderDefinition;
