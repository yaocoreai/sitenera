import { AccessPageGuard } from "@admin/common/access";
import { useNavigationState } from "@admin/common/navigation";
import { THEME_MENU_NODE_KEY } from "../../theme/lib/theme";
import { ThemeSyncProgress } from "../components/sync-progress";
import { readThemeSync } from "../lib/sync-operation";

export default function ThemeSyncPage() {
  const state = useNavigationState<{ themeSyncId?: string }>();
  const operation = readThemeSync(state?.themeSyncId);

  return (
    <AccessPageGuard nodeKey={THEME_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 justify-center py-10">
        <div className="w-full max-w-sm">
          <ThemeSyncProgress key={operation?.id} operation={operation} />
        </div>
      </div>
    </AccessPageGuard>
  );
}
