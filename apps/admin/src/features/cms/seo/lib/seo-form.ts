import { z } from "zod";

import { parseSeoContent } from "./seo-template";
import { msg } from "@admin/common/i18n";

export const seoRecipeTextSchema = z.string().superRefine((value, context) => {
  if (!value.trim()) return;
  try {
    parseSeoContent(value);
  } catch (error) {
    context.addIssue({
      code: "custom",
      message: error instanceof Error ? error.message : msg("Enter valid recipe JSON"),
    });
  }
});

export function seoRecipeContent(value: string) {
  const trimmed = value.trim();
  return trimmed ? parseSeoContent(trimmed) : null;
}

export function sameSeoContent(left: unknown, right: unknown) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export const seoRecipeFieldProps = {
  language: "json",
  minHeight: 220,
  tabSize: 2,
  wordWrap: true,
} as const;

export const seoSheetEditorMinHeight = 480;

export const seoRecipeEditorLabel = "Basic";

export const seoRecipeEditorDescription =
  msg("Keep keywords in this recipe. Some search engines still read the keywords meta tag. The site recipe applies when a module and page leave their recipe empty. A module recipe replaces it for that module's pages.");
