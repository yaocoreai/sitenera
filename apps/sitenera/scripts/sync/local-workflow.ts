type Step = () => void | Promise<void>;

export async function runLocalSync(steps: {
  pause: Step;
  backup: Step;
  sync: Step;
  cache: Step;
  verify: Step;
  resume: Step;
}) {
  const failures: Error[] = [];
  async function run(label: string, step: Step) {
    try {
      await step();
    } catch (cause) {
      throw new Error(`${label}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
  }

  try {
    await run("Pause local services", steps.pause);
    await run("Back up local SQLite", steps.backup);
    await run("Full database sync", steps.sync);
    await run("Clear local cache", steps.cache);
    await run("Verify database", steps.verify);
  } catch (error) {
    failures.push(error as Error);
  } finally {
    try {
      await run("Restore local services", steps.resume);
    } catch (error) {
      failures.push(error as Error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join("\n"));
}
