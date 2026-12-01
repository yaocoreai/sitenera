import { Outlet } from "react-router";
import { CmsSiteProvider, ThemeSettingTextSource } from "@admin/features/cms/public";

export default function SiteLayout() {
  return (
    <CmsSiteProvider>
      <ThemeSettingTextSource>
        <Outlet />
      </ThemeSettingTextSource>
    </CmsSiteProvider>
  );
}
