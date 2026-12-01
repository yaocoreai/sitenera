import type { PlaceholderDefinition } from "./types.ts";

export default {
  width: 16,
  height: 9,
  viewBoxWidth: 160,
  viewBoxHeight: 90,
  body: '<rect opacity=".65" x="8" y="8" width="96" height="74" rx="3"/><circle opacity=".25" cx="104" cy="45" r="23"/><path opacity=".8" d="M116 13h36v6h-36zM116 27h25v3h-25z"/><path opacity=".35" d="M116 68h36v3h-36zM116 77h22v3h-22z"/>',
} satisfies PlaceholderDefinition;
