import { defineBackgroundDefinitionRegistry } from '../definition-registry.ts'
import type { JobDefinition } from "./definition.ts";
import type { ReadonlyRegistry } from '../registry.ts';

export type JobRegistry = ReadonlyRegistry<JobDefinition>;

export const defineJobs = (definitions: readonly JobDefinition[]): JobRegistry =>
  defineBackgroundDefinitionRegistry(definitions, "Job");
