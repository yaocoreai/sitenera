import { defineChallengeProvider, defineChallengeProviders } from "./registry.ts";

export const challengeProviders = defineChallengeProviders([
  defineChallengeProvider({
    method: "slider-only",
    load: () => import("./slider-only.ts"),
  }),
  defineChallengeProvider({
    method: "slider",
    load: () => import("./slider.ts"),
  }),
  defineChallengeProvider({
    method: "email",
    load: () => import("./email.ts"),
  }),
]);
