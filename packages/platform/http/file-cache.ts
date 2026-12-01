export type FileCache = Readonly<{
  browserTtlSeconds: number;
  sharedTtlSeconds: number;
  staleWhileRevalidateSeconds: number;
  surrogateKeys: readonly string[];
}>;
