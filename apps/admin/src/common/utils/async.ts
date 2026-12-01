export async function forEachConcurrent<T>(values: readonly T[], concurrency: number, operation: (value: T) => Promise<void>) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new TypeError('Concurrency must be a positive integer');
  let cursor = 0;
  const worker = async () => {
    while (cursor < values.length) {
      const index = cursor++;
      await operation(values[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, worker));
}
