import type { Plugin } from "vite";
import type { Plugin as EsbuildPlugin } from "esbuild";

export function isDemoModule(id: string): boolean;
export const demoArtifactMarker: string;
export function assertNoDemoArtifacts(directory: string): void;
export function blockDemoArtifacts(): Plugin;
export function checkCloudflareDeployArgs(args: string[]): void;
export function blockDemoModules(): Plugin;
export function blockEsbuildDemoModules(): EsbuildPlugin;
