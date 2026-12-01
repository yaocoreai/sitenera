import { readPublicJson } from "@admin/api/http/public-json";
import type { InstallStatus } from "../types";

export const getPublicInstallStatus = (): Promise<InstallStatus> => readPublicJson<InstallStatus>("public/install/status");
