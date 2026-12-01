export function analyticsCountry(value: string) {
  const country = value.trim();
  if (country === "XX" || country === "T1" || !/^[A-Z]{2}$/.test(country)) return "unknown";
  return country;
}

export function normalizeAnalyticsRegion(region: string, country: string) {
  const code = region.trim().toUpperCase();
  const countryCode = country.trim().toUpperCase();
  if (/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(code)) return code;
  if (/^[A-Z0-9]{1,3}$/.test(code) && /^[A-Z]{2}$/.test(countryCode)) return `${countryCode}-${code}`;
  return "unknown";
}
