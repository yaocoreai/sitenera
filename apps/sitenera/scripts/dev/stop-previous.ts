import { resolve } from "node:path";
import { stopPreviousDevSuite } from "./restart.ts";

const root = resolve(import.meta.dirname, "../../../..");
await stopPreviousDevSuite(root);
