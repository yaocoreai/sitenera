import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { chatApi } from "@admin/api/modules/chat";
import { AccessPageGuard } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { useCmsSite } from "@admin/features/cms/public";
import { ChatAgentForm } from "../components/chat-agent-form";
import { ChatContextForm } from "../components/chat-context-form";
import { ChatFormEmailForm } from "../components/chat-form-email-form";
import { ChatGreetingsForm } from "../components/chat-greetings-form";
import { ChatOptionsForm } from "../components/chat-options-form";
import { CHAT_SETTINGS_MENU_NODE_KEY, chatSettingsQueryKey, toErrorMessage } from "../lib/chat";
import { t } from "@admin/common/i18n";

const tabTriggerClassName =
  "h-auto min-w-0 flex-none whitespace-normal px-1.5 py-1.5 text-center leading-snug sm:h-[calc(100%-1px)] sm:min-w-min sm:whitespace-nowrap sm:px-2 sm:py-1";

export default function ChatSettingsPage() {
  const { activeSite: site, isLoading, error } = useCmsSite();
  const settingsQuery = useQuery({
    queryKey: chatSettingsQueryKey(site?.id),
    queryFn: () => chatApi.settings(site!.id),
    enabled: Boolean(site?.id),
  });
  const showLoadError = Boolean(error) && !site;

  function tabBody(render: (settings: NonNullable<typeof settingsQuery.data>) => ReactNode) {
    if (!site) {
      return <p className="py-8 text-center text-sm text-muted-foreground">{t("Site could not be loaded")}</p>;
    }
    if (settingsQuery.isError && settingsQuery.data === undefined) {
      return (
        <Alert variant="destructive">
          <AlertTitle>{t("Chat settings unavailable")}</AlertTitle>
          <AlertDescription>{toErrorMessage(settingsQuery.error, "Refresh the page and try again.")}</AlertDescription>
        </Alert>
      );
    }
    if (!settingsQuery.data) {
      return <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading chat settings...")}</p>;
    }
    return render(settingsQuery.data);
  }

  return (
    <AccessPageGuard nodeKey={CHAT_SETTINGS_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-6">
        <PageHeader
          title={t("Settings")}
          description={t("The chat.support agent, shared with AI settings, plus corpus prompts, greetings, window options, and email notifications. Name and icons are section settings.")}
        />
        {!site && isLoading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading site...")}</p>
        ) : showLoadError ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Site could not be loaded")}</AlertTitle>
            <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
          </Alert>
        ) : (
          <Tabs defaultValue="agent" className="w-full min-w-0 items-center">
            <TabsList className="h-auto w-full min-w-0 max-w-full grid grid-cols-2 sm:inline-flex sm:w-max sm:max-w-full">
              <TabsTrigger className={tabTriggerClassName} value="agent">{t("Agent")}</TabsTrigger>
              <TabsTrigger className={tabTriggerClassName} value="corpus">{t("Corpus")}</TabsTrigger>
              <TabsTrigger className={tabTriggerClassName} value="greetings">{t("Greetings")}</TabsTrigger>
              <TabsTrigger className={tabTriggerClassName} value="options">{t("Options")}</TabsTrigger>
              <TabsTrigger className={tabTriggerClassName} value="email">{t("Email notifications")}</TabsTrigger>
            </TabsList>
            <TabsContent value="agent" className="w-full max-w-[800px] pt-6">
              {tabBody((settings) => <ChatAgentForm siteId={site!.id} settings={settings} />)}
            </TabsContent>
            <TabsContent value="corpus" className="w-full max-w-[380px] pt-6">
              {tabBody((settings) => <ChatContextForm siteId={site!.id} settings={settings} />)}
            </TabsContent>
            <TabsContent value="greetings" className="w-full max-w-[380px] pt-6">
              {tabBody((settings) => <ChatGreetingsForm siteId={site!.id} settings={settings} />)}
            </TabsContent>
            <TabsContent value="options" className="w-full max-w-[380px] pt-6">
              {tabBody((settings) => <ChatOptionsForm siteId={site!.id} settings={settings} />)}
            </TabsContent>
            <TabsContent value="email" className="w-full max-w-[640px] pt-6">
              {tabBody((settings) => <ChatFormEmailForm siteId={site!.id} settings={settings} />)}
            </TabsContent>
          </Tabs>
        )}
      </div>
    </AccessPageGuard>
  );
}
