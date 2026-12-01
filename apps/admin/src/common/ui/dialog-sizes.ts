/** Shared dialog/sheet width tokens. Prefer `PageSheet` over copying these classes. */

/** Form and record editing. Edge-to-edge below `sm`, 420px from `sm` up. */
export const FORM_SHEET_CONTENT_CLASS =
  "flex h-full w-full flex-col gap-0 overflow-hidden sm:max-w-[420px]";

/** Resource and entry browser. Full height, at most 960px, with about 3rem of margin. */
export const BROWSER_SHEET_CONTENT_CLASS =
  "h-dvh w-full max-w-none gap-0 overflow-hidden p-0 sm:max-w-[min(960px,calc(100vw-3rem))]";

/** Full-height editor sheet. Edge-to-edge below `sm`, otherwise at most 720px. */
export const EDITOR_SHEET_CONTENT_CLASS =
  "h-dvh w-full max-w-none gap-0 overflow-hidden p-0 sm:max-w-[min(720px,calc(100vw-2rem))]";
