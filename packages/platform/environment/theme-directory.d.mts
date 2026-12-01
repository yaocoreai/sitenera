export function readThemeDirectoryName(value: unknown): string;

export function resolveThemeDirectory(
  srcRoot: string,
  value: unknown,
): { name: string; directory: string };

export function mapThemeSpecifier(specifier: string, directoryName: string): string | undefined;

export function inactiveThemeScanGlobs(srcRoot: string, activeName: string): string[];
