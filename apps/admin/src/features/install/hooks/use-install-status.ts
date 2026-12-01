import { useCallback, useEffect, useSyncExternalStore } from "react";

import { getPublicInstallStatus } from "../lib/install-status-api";
import type { InstallStatus } from "../types";

type InstallStatusSnapshot = {
  data: InstallStatus | undefined;
  error: boolean;
};

const emptySnapshot: InstallStatusSnapshot = { data: undefined, error: false };
let snapshot = emptySnapshot;
let pending: Promise<InstallStatus> | undefined;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function readInstallStatus() {
  const status = await getPublicInstallStatus();
  if (status.user && status.session) {
    const { applyAdminSession } = await import("@admin/common/auth/session");
    applyAdminSession({ user: status.user, session: status.session });
  }
  return status;
}

export function reloadInstallStatus() {
  if (pending) return pending;
  pending = readInstallStatus()
    .then((status) => {
      snapshot = { data: status, error: false };
      emit();
      return status;
    })
    .catch((error: unknown) => {
      if (snapshot.data === undefined) {
        snapshot = { data: undefined, error: true };
        emit();
      }
      throw error;
    })
    .finally(() => {
      pending = undefined;
    });
  return pending;
}

export function ensureInstallStatus(): Promise<InstallStatus> {
  if (pending) return pending;
  if (snapshot.data) return Promise.resolve(snapshot.data);
  return reloadInstallStatus();
}

export function useInstallStatus() {
  const current = useSyncExternalStore(subscribe, () => snapshot, () => emptySnapshot);
  useEffect(() => {
    if (current.data !== undefined || current.error) return;
    void ensureInstallStatus().catch(() => undefined);
  }, [current.data, current.error]);
  const refetch = useCallback(() => {
    void reloadInstallStatus().catch(() => undefined);
  }, []);
  return { data: current.data, isError: current.error, refetch };
}
