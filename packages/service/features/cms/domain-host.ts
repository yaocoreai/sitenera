const domainHostPattern =
  /^(?=.{1,255}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeDomainHost(host: string) {
  return host.toLowerCase().replace(/\.$/, "");
}

export function isDomainHost(host: string) {
  return domainHostPattern.test(host);
}
