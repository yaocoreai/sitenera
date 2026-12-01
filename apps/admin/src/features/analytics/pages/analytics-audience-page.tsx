import { analyticsDetailOnly, BreakdownTable, RankChart, ShareChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { rankRows } from "../lib/format";
import { countryRows, localeRows, regionRows } from "../lib/place-labels";
import { t } from "@admin/common/i18n";


export default function AnalyticsAudiencePage() {
  return (
    <AnalyticsReportPage view="audience" title={t("Audience")} description={t("Where visitors are, which language the page used, and the device that requested it.")}>
      {(report) => {
        const countries = countryRows(report.countries);
        const regions = regionRows(report.regions);
        const locales = localeRows(report.locales);
        const devices = rankRows(report.devices, "device");
        const systems = rankRows(report.operatingSystems, "os");
        const browsers = rankRows(report.browsers, "browser");
        const screens = rankRows(report.screens, "screen");
        const domains = rankRows(report.domains, "domain");
        return (
          <div className="space-y-5">
            <div className="grid gap-5 xl:grid-cols-2">
              <RankChart title={t("Countries")} description={report.countriesIncludeArchive ? t("Includes archived traffic and available live telemetry.") : t("Country from the request, not a stored IP address.")} rows={countries} detailOnly={report.countriesIncludeArchive ? false : analyticsDetailOnly(report)} />
              <RankChart title={t("Regions")} description={t("Region from the request geo result. Standalone and container read GeoLite2. Workers read Cloudflare request fields. Missing regions show as Unknown.")} rows={regions} detailOnly={analyticsDetailOnly(report)} />
            </div>
            <div className="grid gap-5 xl:grid-cols-2">
              <RankChart title={t("Languages")} description={t("The language declared on the page.")} rows={locales} />
              <ShareChart title={t("Devices")} description={t("Desktop, Mobile, Tablet, or Unknown.")} rows={devices} detailOnly={analyticsDetailOnly(report)} />
            </div>
            <div className="grid gap-5 xl:grid-cols-2">
              <RankChart title={t("Operating systems")} description={t("Classified from the browser, without storing the raw user agent.")} rows={systems} detailOnly={analyticsDetailOnly(report)} />
              <RankChart title={t("Browsers")} description={t("Chrome, Safari, Firefox, Edge, or Unknown.")} rows={browsers} detailOnly={analyticsDetailOnly(report)} />
            </div>
            <div className="grid gap-5 xl:grid-cols-2">
              <RankChart title={t("Screen width")} description={t("The viewport width bucket sent with the page view.")} rows={screens} detailOnly={analyticsDetailOnly(report)} />
              <BreakdownTable title={t("Domains")} rows={domains} total={report.sampled || report.cumulative || report.trafficAvailable === false ? null : report.totals.pageviews} detailOnly={analyticsDetailOnly(report)} />
            </div>
          </div>
        );
      }}
    </AnalyticsReportPage>
  );
}
