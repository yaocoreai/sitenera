import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { readServiceOrigins } from "../../../../packages/platform/environment/read.ts";

const repository = resolve(import.meta.dirname, "../../../..");
const sourceSkill = join(repository, ".agents/skills/operation");
const destination = join(repository, "deploy/operation");
const archiveName = "sitenera-operation-skill.zip";
const skillReferences = [
  "references/browser-transports.md",
  "references/cms-entries.md",
  "references/page-tools.md",
  "references/user-interaction.md",
];
const [serviceOrigin, adminOrigin] = readServiceOrigins(
  { ...parseEnv(readFileSync(join(repository, ".env.standalone"), "utf8")), ...process.env },
);
if (!serviceOrigin || !adminOrigin) {
  throw new Error("Set the Service and Admin origins in the SERVICE_ORIGINS environment variable.");
}

mkdirSync(destination, { recursive: true });
const staging = mkdtempSync(join(destination, ".build-"));
try {
  const skill = join(staging, "operation");
  mkdirSync(join(skill, "scripts"), { recursive: true });
  mkdirSync(join(skill, "references"));
  copyFileSync(join(import.meta.dirname, "SKILL.md"), join(skill, "SKILL.md"));
  copyFileSync(join(repository, "docs/operation-install.md"), join(staging, "INSTALL.md"));
  copyFileSync(join(sourceSkill, "scripts/api.mjs"), join(skill, "scripts/api.mjs"));
  for (const reference of skillReferences) {
    copyFileSync(join(sourceSkill, reference), join(skill, reference));
  }
  writeFileSync(join(skill, ".env.example"), environmentTemplate(serviceOrigin, adminOrigin));
  writeFileSync(join(skill, ".env.local.example"), environmentTemplate("http://localhost:3000", "http://localhost:3001"));

  execFileSync(process.execPath, [
    "--import", "./apps/sitenera/tests/register-alias.mjs",
    join(sourceSkill, "scripts/export-api.mjs"),
    join(skill, "generated/admin-openapi.json"),
  ], { cwd: repository });

  const archive = join(staging, archiveName);
  execFileSync("zip", [
    "-q", "-X", archive, "INSTALL.md", "operation/SKILL.md", "operation/.env.example",
    "operation/.env.local.example", "operation/scripts/api.mjs", "operation/generated/admin-openapi.json",
    ...skillReferences.map((reference) => join("operation", reference)),
  ], { cwd: staging });
  renameSync(archive, join(destination, archiveName));
  console.log(`Built deploy/operation/${archiveName}`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}

function environmentTemplate(service, admin) {
  return `SITENERA_ORIGIN=${service}\nADMIN_DOCS_URL=${new URL("/llms.txt", admin).href}\nAGENT_TOKEN=\n`;
}
