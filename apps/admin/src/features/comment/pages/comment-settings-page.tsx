import { AccessPageGuard } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { CommentAssociationForm } from "../components/comment-association-form";
import { COMMENT_SETTINGS_MENU_NODE_KEY, commentEntryTargetType, commentSiteTargetType } from "../lib/comment-admin";
import { t } from "@admin/common/i18n";

const tabTriggerClassName =
  "h-auto min-w-0 flex-none whitespace-normal px-1.5 py-1.5 text-center leading-snug sm:h-[calc(100%-1px)] sm:min-w-min sm:whitespace-nowrap sm:px-2 sm:py-1";

export default function CommentSettingsPage() {
  return (
    <AccessPageGuard nodeKey={COMMENT_SETTINGS_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-6">
        <PageHeader
          title={t("Settings")}
          description={t("Off until enabled for the site or module entries. Anonymous posts need the slider. Rate limits cover every comment.")}
        />
        <Tabs defaultValue="site" className="w-full min-w-0 items-center">
          <TabsList className="h-auto w-full min-w-0 max-w-full grid grid-cols-2 sm:inline-flex sm:w-max sm:max-w-full">
            <TabsTrigger className={tabTriggerClassName} value="site">{t("Site")}</TabsTrigger>
            <TabsTrigger className={tabTriggerClassName} value="entry">{t("Module entry")}</TabsTrigger>
          </TabsList>
          <TabsContent value="site" className="w-full max-w-[380px] pt-6">
            <CommentAssociationForm targetType={commentSiteTargetType} />
          </TabsContent>
          <TabsContent value="entry" className="w-full max-w-[380px] pt-6">
            <CommentAssociationForm targetType={commentEntryTargetType} />
          </TabsContent>
        </Tabs>
      </div>
    </AccessPageGuard>
  );
}
