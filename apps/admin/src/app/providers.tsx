import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { loadAppForm } from "@admin/app/load-app-form";
import { ThemeProvider } from "@admin/common/app/theme-provider";
import { useT } from "@admin/common/i18n";
import type { ColumnValueRegistry } from "@admin/common/data/column-value";
import { ColumnValueLayer } from "@admin/common/data/column-value-context";
import {
  bindAppFormLoader,
  getAppFormSnapshot,
  getServerAppFormSnapshot,
  subscribeAppForm,
} from "@admin/common/form/app-form-load";
import { AppFormPublicationProvider, FormControlLayer } from "@admin/common/form/registry-context";
import type { FormControlRegistry } from "@admin/common/form/types";
import { useAdminName } from "@admin/common/app/admin-name";

const emptyFormControls: FormControlRegistry = {};
const emptyColumnValues: ColumnValueRegistry = {};

bindAppFormLoader(loadAppForm);

export function AppProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const name = useAdminName();
  useEffect(() => {
    document.title = `${name} · ${t("Admin console")}`;
  }, [t, name]);
  const { published, error } = useSyncExternalStore(subscribeAppForm, getAppFormSnapshot, getServerAppFormSnapshot);

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      scriptProps={{ type: "text/plain" }}
    >
      <AppFormPublicationProvider ready={published !== null} error={error}>
        <FormControlLayer registry={published?.controls ?? emptyFormControls}>
          <ColumnValueLayer registry={published?.columnValues ?? emptyColumnValues}>
            {children}
          </ColumnValueLayer>
        </FormControlLayer>
      </AppFormPublicationProvider>
    </ThemeProvider>
  );
}
