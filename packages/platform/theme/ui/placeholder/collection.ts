import type { PlaceholderDefinition } from "./types.ts";

export default {
  width: 1,
  height: 1,
  viewBoxWidth: 100,
  viewBoxHeight: 100,
  body: '<rect opacity=".3" x="8" y="8" width="58" height="58" rx="5"/><rect opacity=".55" x="34" y="22" width="58" height="58" rx="5"/><rect x="16" y="48" width="58" height="44" rx="5"/>',
} satisfies PlaceholderDefinition;
