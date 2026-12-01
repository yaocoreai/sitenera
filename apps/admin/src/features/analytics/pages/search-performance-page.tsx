import { readSearchPerformanceAgentView } from "@admin/common/agent/views";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AccessPageGuard } from "@admin/common/access";
import { intlLocale, msg, useT } from "@admin/common/i18n";
import { PageHeader } from "@admin/common/shell/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { bingPerformanceApi, searchPerformanceApi, trackedKeywordsApi, serpApi } from "@admin/api/modules/analytics";
import { GoogleSettings, BingSettings, queryKey, bingKey, keywordsKey } from "../rankings/connection-forms";
import { ActiveMonitoring } from "../rankings/active";
import { Discovery } from "../rankings/discovery";
import { SerpSettingsPanel } from "../rankings/serp-settings";

function Connections({ source }: { source: string }) {
  const t = useT();
  const google = useQuery({ queryKey, queryFn: searchPerformanceApi.read, enabled: source==="google" });
  const bing = useQuery({ queryKey: bingKey, queryFn: bingPerformanceApi.read, enabled: source==="bing" });
  const query = source==="bing" ? bing : google;
  if (source==="serp") return <SerpSettingsPanel/>;
  if (query.error) return <p role="alert">{t(query.error.message)}</p>;
  if (source==="google" && google.data) return <GoogleSettings key={google.data.revision} report={google.data}/>;
  if (source==="bing" && bing.data) return <BingSettings key={bing.data.revision} report={bing.data}/>;
  return <p>{t("Loading...")}</p>;
}

export default function SearchPerformancePage() {
  return <AccessPageGuard nodeKey="cms-search-performance"><RankingsPage/></AccessPageGuard>;
}

function RankingsPage() {
  const t = useT();
  const [params,setParams] = useSearchParams();
  const view = readSearchPerformanceAgentView(params);
  const tracking = view === "active";
  const summary = useQuery({ queryKey: ["serp-samples", "summary"], queryFn: serpApi.summary, enabled: tracking, refetchInterval: tracking ? 60000 : false });
  const terms = useQuery({ queryKey: keywordsKey, queryFn: trackedKeywordsApi.read, enabled: tracking });
  const next = tracking && terms.data?.keywords.length && summary.data?.nextScheduledAt;
  const description = next ? t("Next scheduled check") + " · " + new Date(next).toLocaleString(intlLocale())
    : msg("Discover which searches bring visitors to your site and track keyword rankings on Google and Bing.");
  const requested = params.get("source");
  const source = requested==="bing" || requested==="serp" ? requested : "google";
  function update(key: string, value: string, defaultValue: string) {
    const next = new URLSearchParams(params);
    if (value===defaultValue) next.delete(key);
    else next.set(key,value);
    setParams(next,{replace:true});
  }
  function selectTab(tab: string) {
    const next = new URLSearchParams(params);
    next.delete("view");
    next.delete("section");
    if (tab === "settings") next.set("view", "settings");
    if (tab === "active") next.set("section", "active");
    setParams(next);
  }
  return <Tabs value={view} onValueChange={selectTab} className="gap-5">
    <PageHeader title="Keyword rankings" description={description}><TabsList aria-label={t("Keyword rankings")}>
      <TabsTrigger value="discover">{t("Keyword discovery")}</TabsTrigger>
      <TabsTrigger value="active">{t("Keyword tracking")}</TabsTrigger>
      <TabsTrigger value="settings">{t("Configuration")}</TabsTrigger>
    </TabsList></PageHeader>
    <TabsContent value="discover"><Discovery/></TabsContent>
    <TabsContent value="active"><ActiveMonitoring summary={summary}/></TabsContent>
    <TabsContent value="settings"><Tabs value={source} onValueChange={v=>update("source",v,"google")} className="mx-auto w-full max-w-[380px] gap-5">
      <TabsList className="self-center"><TabsTrigger value="google">Google</TabsTrigger><TabsTrigger value="bing">Bing</TabsTrigger><TabsTrigger value="serp">{t("SERP Provider")}</TabsTrigger></TabsList>
      <TabsContent value={source}><Connections source={source}/></TabsContent>
    </Tabs></TabsContent>
  </Tabs>;
}
