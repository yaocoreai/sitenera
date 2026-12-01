import { assetProviderEmbeds } from "../../contract/asset-driver.ts";

/** File providers such as storage and remote-url preview as files, not iframes. */
export function isCmsEmbedProvider(provider: string | undefined) {
  return assetProviderEmbeds(provider ?? "");
}
