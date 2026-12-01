export const telemetryRetentionDays = 90;
export const telemetryMaxStrings = 20;
export const telemetryMaxNumbers = 20;
export const telemetryMaxPoints = 250;

const keyPattern = /^[a-z][a-z0-9-]{0,40}$/;
const fieldPattern = /^[a-z][a-zA-Z0-9]{0,40}$/;

export type TelemetryDataset = Readonly<{
  key: string;
  version: number;
  index?: string;
  strings: readonly string[];
  numbers: readonly string[];
}>;

export type TelemetryPoint = Readonly<{
  timestamp: Date;
  index: string;
  strings: Readonly<Record<string, string>>;
  numbers: Readonly<Record<string, number>>;
}>;

export function defineTelemetryDataset(input: TelemetryDataset): TelemetryDataset {
  if (!keyPattern.test(input.key)) throw new Error(`Invalid telemetry dataset: ${input.key}`);
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    throw new Error(`Invalid telemetry dataset version: ${input.key}`);
  }
  if (input.strings.length > telemetryMaxStrings || input.numbers.length > telemetryMaxNumbers) {
    throw new Error(`Telemetry dataset ${input.key} exceeds the field limit`);
  }
  const names = [...(input.index ? [input.index] : []), ...input.strings, ...input.numbers];
  if (new Set(names).size !== names.length) throw new Error(`Duplicate telemetry field: ${input.key}`);
  for (const name of names) {
    if (!fieldPattern.test(name)) throw new Error(`Invalid telemetry field: ${name}`);
  }
  return Object.freeze({
    key: input.key,
    version: input.version,
    ...(input.index ? { index: input.index } : {}),
    strings: Object.freeze([...input.strings]),
    numbers: Object.freeze([...input.numbers]),
  });
}

export function telemetryDatasetName(dataset: Pick<TelemetryDataset, "key" | "version">) {
  return `${dataset.key.replaceAll("-", "_")}_v${dataset.version}`;
}

export function telemetryBindingName(dataset: Pick<TelemetryDataset, "key" | "version">) {
  return `TELEMETRY_${dataset.key.replaceAll("-", "_").toUpperCase()}_V${dataset.version}`;
}

export function assertTelemetryWriteSize(count: number) {
  if (!Number.isSafeInteger(count) || count < 0 || count > telemetryMaxPoints) {
    throw new Error(`Telemetry write accepts at most ${telemetryMaxPoints} points`);
  }
}
