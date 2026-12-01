import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, lstat, link, mkdtemp, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

export async function archiveDuckDB(sourceFile: string, archiveFile: string) {
  const source = resolve(sourceFile);
  const archive = resolve(archiveFile);
  if (!(await stat(source)).isFile()) throw new Error("DuckDB source must be a regular file");
  await lstat(archive).then(
    () => { throw new Error("DuckDB archive destination already exists"); },
    (error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; },
  );
  const workspace = await mkdtemp(join(dirname(archive), ".duckdb-archive-"));
  const temporary = join(workspace, "snapshot.duckdb");
  const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
  try {
    const instance = await DuckDBInstance.create(":memory:");
    try {
      const connection = await instance.connect();
      try {
        await connection.run(`ATTACH ${literal(source)} AS source_telemetry (READ_ONLY)`);
        await connection.run(`ATTACH ${literal(temporary)} AS archive_telemetry`);
        await connection.run("COPY FROM DATABASE source_telemetry TO archive_telemetry");
        await connection.run("CHECKPOINT archive_telemetry");
      } finally {
        connection.closeSync();
      }
    } finally {
      instance.closeSync();
    }
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(temporary)) hash.update(chunk);
    const sha256 = hash.digest("hex");
    await chmod(temporary, 0o600);
    await link(temporary, archive);
    return { archive, sha256, bytes: (await stat(archive)).size };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}
