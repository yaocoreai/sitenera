export { readAppName } from "@platform/environment/read.ts";

export type RedisFeature = "cache" | "coordination" | "queue";

export function redisFeatureKey(appName: string, feature: RedisFeature, name: string): string {
  return `${appName}:${feature}:${name}`;
}
