import type { JsonValue } from "@platform/schema/index.ts";
import type { DatabaseResult, DatabaseStatement } from "@platform/capability/contracts.ts";

export type ConfigVisibility = "private" | "public";

export type ConfigEncoding = "json-row";

export type ConfigRecord = Readonly<{
  key: string;
  value: JsonValue;
  encoding: ConfigEncoding;
  visibility: ConfigVisibility;
  version: number;
  updatedAt: string;
}>;

export type ConfigMutationPlan<T> = Readonly<{
  statements: readonly DatabaseStatement[];
  complete(results: readonly DatabaseResult[], onCacheError?: (error: unknown) => void): Promise<T>;
}>;

export type ConfigWrite = Readonly<{
  value: unknown;
  visibility?: ConfigVisibility;
}>;

export interface Config {
  list(input: Readonly<{
    key?: string;
    keyPrefix?: string;
    afterKey?: string;
    visibility?: ConfigVisibility;
    page: number;
    pageSize: number;
  }>): Promise<Readonly<{
    items: readonly ConfigRecord[];
    total: number;
    page: number;
    pageSize: number;
    pageCount: number;
  }>>;
  get(key: string): Promise<ConfigRecord | undefined>;
  getMany(keys: readonly string[]): Promise<readonly (ConfigRecord | undefined)[]>;
  getPublic(key: string): Promise<ConfigRecord | undefined>;
  getManyPublic(keys: readonly string[]): Promise<readonly (ConfigRecord | undefined)[]>;
  prepareSet(
    key: string,
    input: ConfigWrite,
    actor?: string,
    expectedVersion?: number,
  ): Promise<ConfigMutationPlan<ConfigRecord>>;
  set(
    key: string,
    input: ConfigWrite,
    actor?: string,
    expectedVersion?: number,
  ): Promise<ConfigRecord>;
  prepareDelete(
    key: string,
    actor?: string,
    expectedVersion?: number,
  ): Promise<ConfigMutationPlan<boolean>>;
  prepareLiveGuard(key: string): ConfigMutationPlan<undefined>;
  delete(key: string, actor?: string): Promise<boolean>;
  overview(): Promise<Readonly<{
    records: number;
    private: number;
    public: number;
  }>>;
}
