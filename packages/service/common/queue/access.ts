export const backgroundCapabilityNames = [
  "database",
  "cache",
  "coordination",
  "geo",
  "bot",
  "crypto",
  "config",
  "serviceConfiguration",
  "themeKey",
  "email",
  "challenge",
  "enum",
  "translation",
  "queue",
  "event",
  "schedule",
  "storage",
  "telemetry",
  "ai",
  "payment",
] as const;

export type BackgroundCapabilityName = (typeof backgroundCapabilityNames)[number];

export interface BackgroundCapabilityAccess<
  K extends BackgroundCapabilityName = BackgroundCapabilityName,
> {
  get<T extends K>(key: T): unknown;
}

export interface BackgroundCapabilitySource {
  get(key: BackgroundCapabilityName): Promise<unknown>;
}
