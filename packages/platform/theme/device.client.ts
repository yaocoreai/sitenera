import { consentChoiceCookieName, consentPurposes, parseConsentCookie, type ConsentPurpose } from "./consent-cookie.ts";

export type CmsDevice = Readonly<{
  fingerprint(purpose: ConsentPurpose): Promise<string | null>;
}>;

export type CmsDeviceOptions = Readonly<{
  url: string;
  consentVersion: number;
}>;

type FingerprintModule = {
  default: { load(options: { monitoring: false }): Promise<{ get(): Promise<{ visitorId: string }> }> };
};

export function createCmsDevice(
  options: CmsDeviceOptions | undefined,
  loadModule: (url: string) => Promise<FingerprintModule>,
  readCookies = () => document.cookie,
  consent = { name: consentChoiceCookieName, purposes: consentPurposes, parse: parseConsentCookie },
): CmsDevice {
  let result: Promise<string | null> | undefined;
  const callers = new Set<{ purpose: ConsentPurpose }>();

  function allowed(purpose: ConsentPurpose) {
    if (!options?.consentVersion || !consent.purposes.includes(purpose)) return false;
    const prefix = consent.name + "=";
    const value = readCookies().split(";").map(cookie => cookie.trimStart())
      .find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
    if (!value) return false;
    const choice = consent.parse(decodeURIComponent(value), consent.purposes);
    return choice?.version === options.consentVersion
      && (choice.choice === "all" || choice.purposes.includes(purpose));
  }

  function canCollect() {
    for (const caller of callers) {
      if (allowed(caller.purpose)) return true;
    }
    return false;
  }

  return Object.freeze({
    async fingerprint(purpose) {
      const caller = { purpose };
      try {
        if (!options?.url || !allowed(purpose)) return null;
        callers.add(caller);
        const pending = result ??= loadModule(options.url)
          .then(module => canCollect() ? module.default.load({ monitoring: false }) : null)
          .then(agent => agent && canCollect() ? agent.get() : null)
          .then(value => value?.visitorId ?? null, () => null);
        const id = await pending;
        if (!id && result === pending) result = undefined;
        return allowed(purpose) && id ? id : null;
      } catch {
        return null;
      } finally {
        callers.delete(caller);
      }
    },
  });
}
