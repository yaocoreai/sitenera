export function formatPaymentMoney(value: number | null, currency: string, locale?: string, sourceCurrency = currency): string {
  if (value === null || !Number.isSafeInteger(value) || value < 0) return "—";
  const scale = new Intl.NumberFormat("en", { style: "currency", currency: sourceCurrency }).resolvedOptions().maximumFractionDigits ?? 2;
  const formatter = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const amount = BigInt(value);
  const divisor = 10n ** BigInt(Math.max(0, scale - 2));
  const cents = scale > 2 ? (amount + divisor / 2n) / divisor : amount * 10n ** BigInt(2 - scale);
  const fraction = new Intl.NumberFormat(locale, { useGrouping: false, minimumIntegerDigits: 2 }).format(cents % 100n);
  return formatter.formatToParts(cents / 100n).map((part) => part.type === "fraction" ? fraction : part.value).join("");
}
