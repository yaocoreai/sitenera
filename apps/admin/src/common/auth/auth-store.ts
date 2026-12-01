import { create } from "zustand";

import type { AdminSession } from "@admin/api/modules/session";

type AuthStatus = "unknown" | "authenticated" | "anonymous";
type BootstrapStatus = "idle" | "loading" | "ready";

interface AuthStoreState {
  status: AuthStatus;
  bootstrapStatus: BootstrapStatus;
  user: AdminSession["user"] | null;
  session: AdminSession["session"] | null;
  setSession: (session: AdminSession) => void;
  setAnonymous: () => void;
  beginBootstrap: () => void;
}

export const useAuthStore = create<AuthStoreState>()((set) => ({
  status: "unknown",
  bootstrapStatus: "idle",
  user: null,
  session: null,
  setSession: ({ user, session }) =>
    set({
      status: "authenticated",
      bootstrapStatus: "ready",
      user,
      session,
    }),
  setAnonymous: () =>
    set({
      status: "anonymous",
      bootstrapStatus: "ready",
      user: null,
      session: null,
    }),
  beginBootstrap: () =>
    set((state) =>
      state.bootstrapStatus === "loading"
        ? state
        : {
            ...state,
            bootstrapStatus: "loading",
          },
    ),
}));
