import { useSyncExternalStore } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';

import { useT } from '@admin/common/i18n';
import { Button } from '@admin/common/ui/button';

const emptySubscribe = () => () => {};
const getServerSnapshot = () => false;
const getClientSnapshot = () => true;

export function AdminThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const t = useT();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    getClientSnapshot,
    getServerSnapshot,
  );

  const isDark = mounted && resolvedTheme === 'dark';
  const ActiveIcon = mounted ? (isDark ? Sun : Moon) : Moon;
  const ariaLabel = mounted
    ? t(isDark ? "Switch to light mode" : "Switch to dark mode")
    : t("Switch theme");

  return (
    <Button
      variant='outline'
      size='icon-sm'
      className='border-border/70 bg-background/80'
      aria-label={ariaLabel}
      disabled={!mounted}
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
    >
      <ActiveIcon className='size-4' />
    </Button>
  );
}
