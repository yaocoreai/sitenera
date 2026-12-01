import type { ErrorPayload, PagePayload } from "./payload.ts";

type ThemePreviewView = (props: { payload: PagePayload | ErrorPayload }) => unknown;

const modules = import.meta.glob<{ default: ThemePreviewView }>("@theme/preview/render.astro");
const load = Object.values(modules)[0];

export const hasThemePreview = Boolean(load);

export async function loadThemePreview() {
  return (await load?.())?.default;
}
