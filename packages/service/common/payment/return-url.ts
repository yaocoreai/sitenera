export function checkoutReturnUrl(value: string, checkoutId: string): string {
  const url = new URL(value);
  url.searchParams.set("payment_checkout", checkoutId);
  return url.href;
}

export function assertStripeCheckoutReturnUrls(session: Readonly<Record<string, unknown>>, checkout: Readonly<{
  id: string; return_url: string | null; cancel_url: string | null;
}>): void {
  if (!checkout.return_url || !checkout.cancel_url || session.success_url !== checkoutReturnUrl(checkout.return_url, checkout.id) ||
    session.cancel_url !== checkoutReturnUrl(checkout.cancel_url, checkout.id)) throw new Error("Stripe checkout return URL mismatch");
}
