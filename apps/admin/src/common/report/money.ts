export function formatReportMoney(value: number, currency: string | undefined, locale: string): string {
  if (!currency || !/^[A-Z]{3}$/.test(currency) || !Number.isSafeInteger(value)) return "—";
  const formatter = new Intl.NumberFormat(locale, { style: "currency", currency });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  if (!digits) return formatter.format(value);
  const factor = 10n ** BigInt(digits);
  const amount = BigInt(Math.abs(value));
  const major = amount / factor;
  const whole = value < 0 ? major === 0n ? -0 : -major : major;
  const fraction = new Intl.NumberFormat(locale, { useGrouping: false, minimumIntegerDigits: digits }).format(amount % factor);
  return formatter.formatToParts(whole).map((part) => part.type === "fraction" ? fraction : part.value).join("");
}
