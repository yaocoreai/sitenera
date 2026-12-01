/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly SERVICE_ORIGINS: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module "virtual:i18n-manifest" {
  const scenes: Readonly<Record<string, { context: string; checksum: string; texts: Readonly<Record<string, string>> }>>;
  export default scenes;
}
