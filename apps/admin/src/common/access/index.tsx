import type { ReactNode } from 'react';

type AccessDecision = Readonly<{ allowed: true }>;

const allowedDecision: AccessDecision = { allowed: true };

/**
 * Sitenera Admin has one authenticated administrator boundary and no role or
 * page-permission graph. Feature modules use this small contract to keep
 * action rendering consistent without introducing authorization state.
 */
export function useAccess() {
  return {
    canAccessAction: (_requirement: string | readonly string[]): AccessDecision => allowedDecision,
    canAccessNode: (_requirement: string | readonly string[]): AccessDecision => allowedDecision,
  };
}

export function AccessPageGuard({ children }: { children: ReactNode; nodeKey: string }) {
  return children;
}

export function AccessActionGuard({ children }: { children: ReactNode; action: string }) {
  return children;
}
