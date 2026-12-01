import { CircleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useFormContext } from 'react-hook-form';

import { HttpError } from '@admin/api/http/error';
import type { FormControlComponentProps } from '@admin/common/form/types';
import { useRouter } from '@admin/common/navigation';
import { Button } from '@admin/common/ui/button';
import { Spinner } from '@admin/common/ui/spinner';
import { ADMIN_DEFAULT_HOME_PATH, ADMIN_LOGIN_PATH } from '@admin/common/auth/paths';
import { readAdminSession } from '@admin/api/admin-auth';
import { applyAdminSession } from '@admin/common/auth/session';
import { siteLocaleRouting } from "@admin/features/cms/public";
import { install } from '../lib/install-api';
import { reloadInstallStatus } from '../hooks/use-install-status';
import type { InstallSetupPayload, InstallSetupResponse } from '../types';
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";

let setupRequest: Promise<InstallSetupResponse> | undefined;

function beginSetupRequest(payload: InstallSetupPayload) {
  let request!: Promise<InstallSetupResponse>;
  request = install(payload).then(
    (result) => result,
    (error: unknown) => {
      if (setupRequest === request) setupRequest = undefined;
      throw error;
    },
  );
  setupRequest = request;
  return request;
}

function startSetupRequest(payload: InstallSetupPayload) {
  return setupRequest ?? beginSetupRequest(payload);
}

function retrySetupRequest(payload: InstallSetupPayload) {
  return beginSetupRequest(payload);
}

const progressMessages = [
  msg('Checking the installation…'),
  msg('Creating the site, consent, SEO, manifest, and administrator…'),
  msg('Finalizing installation…'),
] as const;
const minLoadingMs = 2000;
const progressMessageIntervalMs = Math.ceil(minLoadingMs / progressMessages.length);

function wait(ms: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

async function withMinimumDelay<T>(task: Promise<T>, ms: number): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await task;
    const remaining = ms - (Date.now() - startedAt);
    if (remaining > 0) await wait(remaining);
    return result;
  } catch (error) {
    const remaining = ms - (Date.now() - startedAt);
    if (remaining > 0) await wait(remaining);
    throw error;
  }
}

type SetupPhase = 'running' | 'error';

function isAlreadyInstalled(error: unknown) {
  return error instanceof HttpError && error.code === 'install_already_configured';
}

function toSetupPayload(values: Record<string, unknown>): InstallSetupPayload {
  const email = typeof values.email === 'string' ? values.email.trim() : '';
  const siteHost = typeof values.siteHost === 'string' ? values.siteHost.trim() : '';
  return {
    account: String(values.account ?? ''),
    name: String(values.name ?? ''),
    password: String(values.password ?? ''),
    email: email || null,
    siteName: String(values.siteName ?? ''),
    defaultLocale: String(values.defaultLocale ?? '').trim().toLowerCase(),
    localeRouting: siteLocaleRouting(values.localeRouting) ?? 'path',
    defaultCurrency: String(values.defaultCurrency ?? '').trim().toLowerCase(),
    siteHost: siteHost || null,
  };
}

export function InstallSetupControl<TValues extends Record<string, unknown>>({
}: FormControlComponentProps<TValues>) {
  const form = useFormContext<TValues>();
  const router = useRouter();
  const [phase, setPhase] = useState<SetupPhase>('running');
  const [messageIndex, setMessageIndex] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');

  async function finishInstall() {
    const status = await reloadInstallStatus();
    if (status.user && status.session) {
      applyAdminSession({ user: status.user, session: status.session });
      router.replace(ADMIN_DEFAULT_HOME_PATH);
      return;
    }
    if (status.skipLogin && status.installed) {
      try {
        applyAdminSession(await readAdminSession());
        router.replace(ADMIN_DEFAULT_HOME_PATH);
        return;
      } catch {
        // This status response did not leave a session the page can adopt.
      }
    }
    router.replace(ADMIN_LOGIN_PATH);
  }

  useEffect(() => {
    if (phase !== 'running') return undefined;
    const timer = window.setInterval(() => {
      setMessageIndex((current) => (current + 1) % progressMessages.length);
    }, progressMessageIntervalMs);
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await withMinimumDelay(
          startSetupRequest(toSetupPayload(form.getValues() as Record<string, unknown>)),
          minLoadingMs,
        );
        if (cancelled) return;
        await finishInstall();
      } catch (error) {
        if (cancelled) return;
        if (isAlreadyInstalled(error)) {
          try {
            await finishInstall();
          } catch (statusError) {
            if (cancelled) return;
            setErrorMessage(
              statusError instanceof Error ? statusError.message : msg('Installation failed. Try again later.'),
            );
            setPhase('error');
          }
          return;
        }
        setErrorMessage(
          error instanceof Error ? error.message : msg('Installation failed. Try again later.'),
        );
        setPhase('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [form, router]);

  async function retry() {
    setErrorMessage('');
    setMessageIndex(0);
    setPhase('running');
    try {
      await withMinimumDelay(
        retrySetupRequest(toSetupPayload(form.getValues() as Record<string, unknown>)),
        minLoadingMs,
      );
      await finishInstall();
    } catch (error) {
      if (isAlreadyInstalled(error)) {
        try {
          await finishInstall();
        } catch (statusError) {
          setErrorMessage(
            statusError instanceof Error ? statusError.message : msg('Installation failed. Try again later.'),
          );
          setPhase('error');
        }
        return;
      }
      setErrorMessage(
        error instanceof Error ? error.message : msg('Installation failed. Try again later.'),
      );
      setPhase('error');
    }
  }

  return (
    <div className='flex min-h-40 flex-col items-center justify-center gap-3 py-6'>
      {phase === 'running' ? <Spinner className='size-12' /> : null}
      {phase === 'error' ? (
        <CircleAlert className='size-26 text-destructive' aria-hidden='true' />
      ) : null}
      {phase === 'running' ? (
        <p className='text-center text-xs text-muted-foreground'>
          {t(progressMessages[messageIndex])}
        </p>
      ) : null}
      {phase === 'error' ? (
        <div className='grid gap-4'>
          <p className='text-center text-sm text-destructive'>{t(errorMessage)}</p>
          <Button type='button' className='w-full' size='lg' onClick={() => void retry()}>
            {t("Retry")}</Button>
        </div>
      ) : null}
    </div>
  );
}
