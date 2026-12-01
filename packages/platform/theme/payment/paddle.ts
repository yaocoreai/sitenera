type Paddle = Readonly<{
  Environment: Readonly<{ set(environment: "sandbox"): void }>;
  Initialize(input: Readonly<{ token: string }>): void;
  Checkout: Readonly<{ open(input: Readonly<{ transactionId: string; settings: Readonly<{ successUrl: string }> }>): void }>;
}>;

let initialized: Promise<Paddle> | undefined;
let identity: string | undefined;

export async function openPaddleCheckout(data: Readonly<Record<string, unknown>>): Promise<void> {
  const { transactionId, clientToken, mode, successUrl } = data;
  if (typeof transactionId !== "string" || !/^txn_[a-z0-9]{26}$/.test(transactionId) || (mode !== "test" && mode !== "live") ||
    typeof clientToken !== "string" || !(mode === "test" ? /^test_[A-Za-z0-9]{27}$/ : /^live_[A-Za-z0-9]{27}$/).test(clientToken) || typeof successUrl !== "string") throw new Error("Invalid Paddle checkout action");
  let url: URL;
  try { url = new URL(successUrl); } catch { throw new Error("Invalid Paddle checkout action"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid Paddle checkout action");
  const key = `${mode}:${clientToken}`;
  if (identity && identity !== key) throw new Error("Paddle checkout configuration changed; reload the page");
  if (!initialized) {
    identity = key;
    initialized = load().then((paddle) => {
      if (mode === "test") paddle.Environment.set("sandbox");
      paddle.Initialize({ token: clientToken });
      return paddle;
    }).catch((error: unknown) => { initialized = undefined; identity = undefined; throw error; });
  }
  const paddle = await initialized;
  paddle.Checkout.open({ transactionId, settings: { successUrl: url.toString() } });
}

function load(): Promise<Paddle> {
  return new Promise((resolve, reject) => {
    const current = (window as Window & { Paddle?: Paddle }).Paddle;
    if (current) { resolve(current); return; }
    const script = document.createElement("script");
    script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
    script.async = true;
    const timer = window.setTimeout(() => { script.remove(); reject(new Error("Paddle checkout could not be loaded")); }, 15_000);
    script.onload = () => {
      window.clearTimeout(timer);
      const paddle = (window as Window & { Paddle?: Paddle }).Paddle;
      if (!paddle) { script.remove(); reject(new Error("Paddle checkout could not be loaded")); return; }
      resolve(paddle);
    };
    script.onerror = () => { window.clearTimeout(timer); script.remove(); reject(new Error("Paddle checkout could not be loaded")); };
    document.head.append(script);
  });
}
