import { defineValidator } from "../route/validator.ts";

export const paymentValidator = defineValidator((s) => ({
  webhook: s.object({ driver: s.single(s.string().pattern(/^[a-z][a-z0-9_-]{0,63}$/)) }),
  open: s.object({ checkoutId: s.string().min(1).max(255) }),
  status: s.object({ checkoutId: s.single(s.string().min(1).max(255)) }),
}));
