import { spawnSync } from "node:child_process"
import { resolve } from "node:path"

const adminRoot = resolve(import.meta.dirname, "..")
const repoRoot = resolve(adminRoot, "../..")
const imageRoot = resolve(repoRoot, "deploy/container/admin")

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run("npm", ["run", "build:container"], adminRoot)
run(
  "docker",
  ["build", "--build-context", `admin-project=${adminRoot}`, "-t", "sitenera-admin:local", imageRoot],
  repoRoot,
)
