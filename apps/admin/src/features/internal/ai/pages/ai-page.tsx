import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";

import { aiApi, type AICatalogAgent, type AICatalogProvider, type AICatalogTool } from "@admin/api/modules/ai";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView } from "@admin/common/data";
import { useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Button } from "@admin/common/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { formatCompactCount } from "@admin/common/utils/format";
import { AIAgentSheet } from "../components/ai-agent-sheet";
import { AIProviderSheet } from "../components/ai-provider-sheet";
import { AITestSheet } from "../components/ai-test-sheet";
import { AIToolSheet } from "../components/ai-tool-sheet";
import { t, msg } from "@admin/common/i18n";

const stats = [
  { key: "providers", label: "Providers" },
  { key: "configuredProviders", label: "Configured" },
  { key: "agents", label: "Agents" },
  { key: "calls", label: msg("Calls") },
  { key: "totalTokens", label: "Tokens" },
  { key: "tools", label: "Tools" },
  { key: "overrides", label: msg("Overrides") },
] as const;

const providerExample = "Reply with the single word pong.";

function agentExample(key: string) {
  if (key === "translation.translate") {
    return JSON.stringify({ sourceLocale: "en", targetLocale: "zh", value: "hi" }, null, 2);
  }
  if (key === "cms.seo.generate") {
    return JSON.stringify({
      locales: ["en", "zh-cn"],
      page: {
        routePath: "/harbor",
        moduleName: "Pages",
        moduleKey: "page",
        remark: null,
        defaultLocale: "en",
        fields: { site: { title: msg("North Harbor") }, entry: { title: msg("Harbor light") } },
      },
    }, null, 2);
  }
  if (key === "chat.support") return "Find a downloadable product catalog on this site.";
  return msg("Say hello in one sentence.");
}

const exampleId = "00000000-0000-4000-8000-000000000000";

const toolExamples: Record<string, unknown> = {
  "common.net.request": { url: "https://example.com" },
  "cms.module.list": {},
  "cms.module.list.public": {},
  "cms.module.get": { moduleId: exampleId },
  "cms.entry.list": { moduleId: exampleId },
  "cms.entry.get": { entryId: exampleId },
  "cms.entry.schema": { moduleId: exampleId },
  "cms.entry.schema.public": { moduleId: exampleId },
  "cms.entry.query": { moduleId: exampleId },
  "cms.entry.query.public": { moduleId: exampleId },
  "cms.page.get": { host: "example.com", path: "/" },
  "cms.asset.sources": {},
  "cms.asset.browse": { sourceId: exampleId },
  "cms.asset.get": { extensionId: exampleId },
};

function toolExample(key: string) {
  return JSON.stringify(toolExamples[key] ?? {}, null, 2);
}

function pageOf<T>(items: readonly T[], page: number, pageSize: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, totalPages);
  return {
    current,
    totalPages,
    rows: items.slice((current - 1) * pageSize, current * pageSize),
  };
}

export default function AIPage() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["internal", "ai", "overview"],
    queryFn: () => aiApi.overview(),
  });
  const [providerPage, setProviderPage] = useState(1);
  const [providerPageSize, setProviderPageSize] = useState(10);
  const [agentPage, setAgentPage] = useState(1);
  const [agentPageSize, setAgentPageSize] = useState(10);
  const [toolPage, setToolPage] = useState(1);
  const [toolPageSize, setToolPageSize] = useState(10);
  const [providerKey, setProviderKey] = useState<string | null>(null);
  const [agentKey, setAgentKey] = useState<string | null>(null);
  const [toolKey, setToolKey] = useState<string | null>(null);
  const [providerTestKey, setProviderTestKey] = useState<string | null>(null);
  const [agentTestKey, setAgentTestKey] = useState<string | null>(null);
  const [toolTestKey, setToolTestKey] = useState<string | null>(null);
  const providers = query.data?.providers ?? [];
  const agents = query.data?.agents ?? [];
  const tools = query.data?.tools ?? [];
  const providerSlice = pageOf(providers, providerPage, providerPageSize);
  const agentSlice = pageOf(agents, agentPage, agentPageSize);
  const toolSlice = pageOf(tools, toolPage, toolPageSize);
  const selectedProvider = providers.find((provider) => provider.key === providerKey);
  const selectedAgent = agents.find((agent) => agent.key === agentKey);
  const selectedTool = tools.find((tool) => tool.key === toolKey);
  const testedProvider = providers.find((provider) => provider.key === providerTestKey);
  const testedAgent = agents.find((agent) => agent.key === agentTestKey);
  const testedTool = tools.find((tool) => tool.key === toolTestKey);
  const providerColumns = useMemo<AppTableColumnDef<AICatalogProvider>[]>(() => [
    {
      accessorKey: "key",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Provider")} />,
      meta: { label: "Provider" },
      cell: ({ row }) => (
        <div className="flex flex-col gap-1">
          <span className="font-medium">{row.original.key}</span>
          <span className="text-xs text-muted-foreground">
            {[
              row.original.enabled ? t("Enabled") : t("Disabled"),
              row.original.enabled
                ? (row.original.configured ? t("Configured") : t("Unconfigured"))
                : "",
              row.original.apiKeySet ? t("Key saved") : t("No key"),
              row.original.overridden ? t("Override") : "",
            ].filter(Boolean).join(" · ")}
          </span>
        </div>
      ),
    },
    {
      accessorKey: "protocol",
      header: msg("Protocol"),
      meta: { label: msg("Protocol") },
    },
    {
      accessorKey: "baseUrl",
      header: msg("Base URL"),
      meta: { label: msg("Base URL") },
      cell: ({ row }) => (
        <span className="block max-w-56 truncate" title={row.original.baseUrl || undefined}>
          {row.original.baseUrl || "—"}
        </span>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      meta: { label: "Actions", pin: "right" },
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="xs" onClick={() => setProviderTestKey(row.original.key)}>
            {t("Test")}</Button>
          <Button variant="outline" size="xs" onClick={() => setProviderKey(row.original.key)}>
            {t("Configure")}</Button>
        </div>
      ),
    },
  ], []);
  const agentColumns = useMemo<AppTableColumnDef<AICatalogAgent>[]>(() => [
    {
      accessorKey: "key",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Agent")} />,
      meta: { label: "Agent" },
      cell: ({ row }) => (
        <div className="flex flex-col gap-1">
          <span className="font-medium">{row.original.key}</span>
          <span className="text-xs text-muted-foreground">
            {[
              row.original.enabled ? t("Enabled") : t("Disabled"),
              row.original.configured ? t("Configured") : t("Unconfigured"),
              t(
                row.original.output === "json"
                  ? msg("JSON")
                  : row.original.output === "text"
                    ? msg("Text")
                    : row.original.output,
              ),
              t("{count} tools", { count: formatCompactCount(row.original.tools.length) }),
              row.original.overridden ? t("Override") : "",
            ].filter(Boolean).join(" · ")}
          </span>
        </div>
      ),
    },
    {
      accessorKey: "modelId",
      header: "Model",
      meta: { label: "Model" },
    },
    {
      accessorKey: "provider",
      header: "Provider",
      meta: { label: "Provider" },
    },
    {
      id: "usage",
      header: msg("Usage"),
      meta: { label: msg("Usage") },
      cell: ({ row }) => {
        const usage = row.original.usage;
        return (
          <div className="flex flex-col gap-1">
            <span className="tabular-nums">{formatCompactCount(usage.totalTokens)}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {t("{calls} calls · {input} in · {output} out", {
                calls: formatCompactCount(usage.calls),
                input: formatCompactCount(usage.inputTokens),
                output: formatCompactCount(usage.outputTokens),
              })}</span>
          </div>
        );
      },
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      meta: { label: "Actions", pin: "right" },
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="xs" disabled={!row.original.enabled} onClick={() => setAgentTestKey(row.original.key)}>
            {t("Test")}</Button>
          <Button variant="outline" size="xs" onClick={() => setAgentKey(row.original.key)}>
            {t("Configure")}</Button>
        </div>
      ),
    },
  ], []);
  const toolColumns = useMemo<AppTableColumnDef<AICatalogTool>[]>(() => [
    {
      accessorKey: "key",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Tool")} />,
      meta: { label: "Tool" },
      cell: ({ row }) => (
        <div className="flex flex-col gap-1">
          <span className="font-medium">{row.original.key}</span>
          {row.original.overridden ? (
            <span className="text-xs text-muted-foreground">{t("Override")}</span>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "description",
      header: msg("Description"),
      meta: { label: msg("Description") },
      cell: ({ row }) => (
        <span className="block max-w-md truncate" title={row.original.description}>
          {row.original.description}
        </span>
      ),
    },
    {
      id: "agents",
      header: msg("Declared by"),
      meta: { label: msg("Declared by") },
      cell: ({ row }) => row.original.declaredBy.join(", ") || "—",
    },
    {
      id: "enabled",
      header: msg("Enabled on"),
      meta: { label: msg("Enabled on") },
      cell: ({ row }) => row.original.enabledOn.join(", ") || "—",
    },
    {
      id: "actions",
      header: "Actions",
      enableHiding: false,
      meta: { label: "Actions", pin: "right" },
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="xs" onClick={() => setToolTestKey(row.original.key)}>
            {t("Test")}</Button>
          <Button variant="outline" size="xs" onClick={() => setToolKey(row.original.key)}>
            {t("Configure")}</Button>
        </div>
      ),
    },
  ], []);
  const counts = query.data?.stats;
  const overrides = counts ? counts.overriddenAgents + counts.overriddenTools + providers.filter((provider) => provider.overridden).length : null;
  useReportAgent({
    id: "ai-usage", title: "AI overview and usage", source: query.data,
    status: query.isError ? "error" : counts ? "ready" : "loading",
    refreshing: query.isFetching,
    notes: ["Usage sums recorded calls and tokens for currently registered agents in this Service."],
    metrics: [...stats, { key: "inputTokens", label: "Input tokens" }, { key: "outputTokens", label: "Output tokens" }]
      .map(({ key, label }) => ({ id: key, label, unit: { kind: "count" } })),
    summary: counts ? { ...counts, overrides } : {},
    datasets: [{
      id: "usage-by-agent", title: "Recorded AI usage by agent", dimension: { kind: "category", label: "Agent" },
      metricIds: ["calls", "totalTokens", "inputTokens", "outputTokens"],
      rows: agents.map(({ key, usage }) => ({ key, values: usage })),
    }],
  });

  return (
    <AccessPageGuard nodeKey="internal-ai">
      <div className="flex w-full min-w-0 flex-col gap-5">
        <PageHeader
          title={t("AI")}
          description={t("Providers, agents, and tools. Saved fields override code defaults. Usage counts calls and tokens per agent.")}
        />
        {query.isError ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>{t("AI overview unavailable")}</AlertTitle>
            <AlertDescription>
              {query.error instanceof Error ? t(query.error.message) : t("The Service request failed.")}
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="flex min-w-0 gap-3 overflow-x-auto">
          {stats.map(({ key, label }) => {
            const value = !counts
              ? "—"
              : formatCompactCount(key === "overrides"
                ? overrides ?? 0
                : counts[key]);
            return (
              <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
                <CardHeader className="px-4">
                  <CardTitle className="text-xs font-medium text-muted-foreground">{t(label)}</CardTitle>
                </CardHeader>
                <CardContent className="px-4 text-xl font-semibold tabular-nums">{value}</CardContent>
              </Card>
            );
          })}
        </div>
        <section className="flex min-w-0 flex-col gap-3">
          <h2 className="text-lg font-semibold">{t("Providers")}</h2>
          <AppDataView<never, AICatalogProvider>
            agentLabel="Providers"
            table={{
              data: providerSlice.rows,
              columns: providerColumns,
              getRowId: (row) => row.key,
              isLoading: query.isLoading,
              pinColumnsOnNarrow: true,
              emptyMessage: msg("No providers are registered."),
            }}
            pagination={{
              total: providers.length,
              page: providerSlice.current,
              totalPages: providerSlice.totalPages,
              pageSize: providerPageSize,
              pageSizeOptions: [10, 20, 50, 100],
              onPageChange: setProviderPage,
              onPageSizeChange: (next) => {
                setProviderPageSize(next);
                setProviderPage(1);
              },
            }}
          />
        </section>
        <section className="flex min-w-0 flex-col gap-3">
          <h2 className="text-lg font-semibold">{t("Agents")}</h2>
          <AppDataView<never, AICatalogAgent>
            agentLabel="Agents"
            table={{
              data: agentSlice.rows,
              columns: agentColumns,
              getRowId: (row) => row.key,
              isLoading: query.isLoading,
              pinColumnsOnNarrow: true,
              emptyMessage: msg("No agents are registered."),
            }}
            pagination={{
              total: agents.length,
              page: agentSlice.current,
              totalPages: agentSlice.totalPages,
              pageSize: agentPageSize,
              pageSizeOptions: [10, 20, 50, 100],
              onPageChange: setAgentPage,
              onPageSizeChange: (next) => {
                setAgentPageSize(next);
                setAgentPage(1);
              },
            }}
          />
        </section>
        <section className="flex min-w-0 flex-col gap-3">
          <h2 className="text-lg font-semibold">{t("Tools")}</h2>
          <AppDataView<never, AICatalogTool>
            agentLabel="Tools"
            table={{
              data: toolSlice.rows,
              columns: toolColumns,
              getRowId: (row) => row.key,
              isLoading: query.isLoading,
              pinColumnsOnNarrow: true,
              emptyMessage: msg("No tools are registered."),
            }}
            pagination={{
              total: tools.length,
              page: toolSlice.current,
              totalPages: toolSlice.totalPages,
              pageSize: toolPageSize,
              pageSizeOptions: [10, 20, 50, 100],
              onPageChange: setToolPage,
              onPageSizeChange: (next) => {
                setToolPageSize(next);
                setToolPage(1);
              },
            }}
          />
        </section>
        {selectedProvider ? (
          <AIProviderSheet
            open
            provider={selectedProvider}
            onOpenChange={(open) => {
              if (!open) setProviderKey(null);
            }}
          />
        ) : null}
        {selectedAgent && query.data ? (
          <AIAgentSheet
            open
            agent={selectedAgent}
            providers={query.data.providers}
            onOpenChange={(open) => {
              if (!open) setAgentKey(null);
            }}
          />
        ) : null}
        {selectedTool ? (
          <AIToolSheet
            open
            tool={selectedTool}
            onOpenChange={(open) => {
              if (!open) setToolKey(null);
            }}
          />
        ) : null}
        {testedProvider ? (
          <AITestSheet
            key={testedProvider.key}
            open
            title={t("Test {key}", { key: testedProvider.key })}
            description={t("Sends the input through the saved provider using the model entered below.")}
            initialModelId={agents.find((agent) => agent.provider === testedProvider.key)?.modelId ?? ""}
            example={providerExample}
            onOpenChange={(open) => {
              if (!open) setProviderTestKey(null);
            }}
            onSend={(input, modelId, _provider, signal, receive) =>
              aiApi.streamTest("provider-prompt", { key: testedProvider.key, modelId, input }, signal, receive)}
          />
        ) : null}
        {testedAgent ? (
          <AITestSheet
            key={testedAgent.key}
            open
            title={t("Test {key}", { key: testedAgent.key })}
            description={t("Sends the input to this agent using the model entered below and shows each step.")}
            initialModelId={testedAgent.modelId}
            example={agentExample(testedAgent.key)}
            onOpenChange={(open) => {
              if (!open) setAgentTestKey(null);
            }}
            onSend={async (input, modelId, _provider, signal, receive) => {
              try {
                await aiApi.streamTest("agent-test", { key: testedAgent.key, modelId, input }, signal, receive);
              } finally {
                void client.invalidateQueries({ queryKey: ["internal", "ai"] });
              }
            }}
          />
        ) : null}
        {testedTool ? (
          <AITestSheet
            key={testedTool.key}
            open
            title={t("Test {key}", { key: testedTool.key })}
            description={t("Asks the selected model to call this tool with the JSON input and shows each step.")}
            initialProvider={providers[0]?.key ?? ""}
            initialModelId={agents.find((agent) => agent.provider === providers[0]?.key)?.modelId ?? ""}
            example={toolExample(testedTool.key)}
            language="json"
            placeholder="{}"
            onOpenChange={(open) => {
              if (!open) setToolTestKey(null);
            }}
            onSend={(input, modelId, provider, signal, receive) =>
              aiApi.streamTest("tool-test", { key: testedTool.key, modelId, provider, input }, signal, receive)}
          />
        ) : null}
      </div>
    </AccessPageGuard>
  );
}
