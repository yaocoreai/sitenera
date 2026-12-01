import { defineBackgroundDefinitionRegistry } from "../queue/service.ts"
import type { ScheduleDefinition } from "./definition.ts";
import type { ReadonlyRegistry } from "../queue/service.ts";

export type ScheduleRegistry = ReadonlyRegistry<ScheduleDefinition>;
export const defineSchedules = (definitions: readonly ScheduleDefinition[]) =>
  defineBackgroundDefinitionRegistry(definitions, "Schedule");
