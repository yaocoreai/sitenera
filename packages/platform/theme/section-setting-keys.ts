import { themeFolderKey } from "./theme-files.ts";

const paths = Object.keys(import.meta.glob("@theme/sections/*/setting.ts"));
export const themeSectionSettingKeys: ReadonlySet<string> = new Set(paths.map(themeFolderKey));
