import { createContext, useContext } from 'react';

export type AuthRuntime = {
  status: string;
  isAuthenticated: boolean;
  isReady: boolean;
  isBootstrapping: boolean;
  bootstrapSession: () => Promise<unknown>;
};

const AuthRuntimeContext = createContext<AuthRuntime | null>(null);

export function AuthRuntimeProvider({
  value,
  children,
}: {
  value: AuthRuntime;
  children: React.ReactNode;
}) {
  return <AuthRuntimeContext.Provider value={value}>{children}</AuthRuntimeContext.Provider>;
}

export function useAuthRuntime() {
  const value = useContext(AuthRuntimeContext);
  if (!value) throw new Error('useAuthRuntime must be used within AuthRuntimeProvider');
  return value;
}
