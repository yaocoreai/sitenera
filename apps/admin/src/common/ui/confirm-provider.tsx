import * as React from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@admin/common/ui/alert-dialog';
import { buttonVariants } from '@admin/common/ui/button';
import { cn } from '@admin/common/utils/style';
import { translateNode, useT } from '@admin/common/i18n';


interface ConfirmOptions {
  title?: React.ReactNode;
  description?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  variant?: 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';
  hideCancel?: boolean;
  allowOutsideClick?: boolean;
}

interface ConfirmContextType {
  confirm: (options: ConfirmOptions, signal?: AbortSignal) => Promise<boolean>;
}

const ConfirmDialogContext = React.createContext<{ open: boolean; element: HTMLDivElement | null }>({ open: false, element: null });

const ConfirmContext = React.createContext<ConfirmContextType | undefined>(undefined);

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const t = useT();
  const [options, setOptions] = React.useState<ConfirmOptions | null>(null);
  const [open, setOpen] = React.useState(false);
  const [element, setElement] = React.useState<HTMLDivElement | null>(null);
  const resolveRef = React.useRef<((value: boolean) => void) | null>(null);
  const closingRef = React.useRef(false);

  const confirm = React.useCallback((next: ConfirmOptions, signal?: AbortSignal) => {
    if (signal?.aborted) return Promise.resolve(false);
    const pending = resolveRef.current;
    resolveRef.current = null;
    pending?.(false);
    closingRef.current = false;
    setOptions(next);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      const finish = (value: boolean) => {
        signal?.removeEventListener("abort", abort);
        resolve(value);
      };
      const abort = () => {
        if (resolveRef.current !== finish) return;
        resolveRef.current = null;
        closingRef.current = true;
        setOpen(false);
        finish(false);
      };
      resolveRef.current = finish;
      signal?.addEventListener("abort", abort, { once: true });
    });
  }, []);

  const finish = React.useCallback((value: boolean) => {
    if (closingRef.current) return;
    closingRef.current = true;
    setOpen(false);
    const resolve = resolveRef.current;
    resolveRef.current = null;
    resolve?.(value);
  }, []);

  const context = React.useMemo(() => ({ confirm }), [confirm]);

  return (
    <ConfirmContext.Provider value={context}>
      <ConfirmDialogContext.Provider value={{ open, element }}>{children}</ConfirmDialogContext.Provider>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next && options?.allowOutsideClick !== false) finish(false);
        }}
      >
        <AlertDialogContent
          ref={setElement}
          onEscapeKeyDown={(e) => {
            if (options?.allowOutsideClick === false) {
              e.preventDefault();
            }
          }}
        >
          <AlertDialogHeader className="place-items-start text-left">
            <AlertDialogTitle>{translateNode(options?.title) || t("Confirm action")}</AlertDialogTitle>
            <AlertDialogDescription>
              {translateNode(options?.description) || t("This action cannot be undone. Confirm to continue.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {!options?.hideCancel && (
              <AlertDialogCancel onClick={() => finish(false)}>
                {options?.cancelText ? t(options.cancelText) : t("Cancel")}
              </AlertDialogCancel>
            )}
            <AlertDialogAction
              className={cn(
                options?.variant && buttonVariants({ variant: options.variant }),
              )}
              onClick={() => finish(true)}
            >
              {options?.confirmText ? t(options.confirmText) : t("Confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirmDialog() {
  return React.useContext(ConfirmDialogContext);
}

export function useConfirm() {
  const context = React.useContext(ConfirmContext);
  if (!context) {
    throw new Error('useConfirm must be used within a ConfirmProvider');
  }
  return context.confirm;
}
