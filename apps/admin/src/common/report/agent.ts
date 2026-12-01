import { useRef } from "react";
import { z } from "zod";
import { useComponentAgent } from "../agent/components.ts";
import { takeAgentResultPage } from "../agent/result-page.ts";
import { definePageAction, type PageActionResult, type PageAgent } from "../agent/runtime.ts";
import { reportValue } from "./model.ts";
import type { ReportData, ReportDateControl } from "./types.ts";

const datasetOutputLimit = 30_000;
const oversizedLabelLimit = 200;
const inspectionOffset = z.number().int().min(0).default(0);

function inspectionPage<Item, Entry>(items: readonly Item[], offset: number, budget: number, describe: (item: Item) => Entry) {
  const candidates = items.slice(offset, offset + 50).map(describe);
  const { items: page } = takeAgentResultPage(candidates, 0, 50, budget);
  const omitted = page.length === 1 && JSON.stringify(page).length > budget;
  const end = offset + page.length;
  return { items: omitted ? [] : page, next: end < items.length ? end : null, omitted };
}

export function reportAgent(report: ReportData, dateControl?: ReportDateControl, revision: string = crypto.randomUUID()): PageAgent {
  const { id, title, scope, status, refreshing, notes, metrics, summary, comparisons, datasets } = report;
  const context = { reportId: id, title, scope: scope ?? null, status, refreshing: refreshing ?? false };
  const actions: Record<string, PageAgent["actions"][string]> = {
    inspect: definePageAction({
      readOnly: true,
      description: "Read report scope, status, metric definitions, aggregates, comparison baselines, notes, and datasets. Continue each section with its next offset and the same revision. Comparisons contain values for the returned metrics. Report any omitted entries.",
      input: z.strictObject({
        revision: z.uuid().optional(), metricOffset: inspectionOffset, comparisonOffset: inspectionOffset,
        datasetOffset: inspectionOffset, noteOffset: inspectionOffset,
      }),
      run: ({ revision: expected, metricOffset, comparisonOffset, datasetOffset, noteOffset }): PageActionResult => {
        if ((expected !== undefined || metricOffset || comparisonOffset || datasetOffset || noteOffset) && expected !== revision) {
          return { status: "unavailable", output: { reason: "report_changed" } };
        }
        const metricPage = inspectionPage(metrics, metricOffset, 6000, (metric) => ({
          metric, ...(Object.hasOwn(summary, metric.id) ? { value: reportValue(summary[metric.id]) } : {}),
        }));
        const comparisonPage = inspectionPage(comparisons ?? [], comparisonOffset, 6500, ({ id, label, range, values, unavailable }) => ({
          id, label, range: range ?? null,
          values: values ? Object.fromEntries(metricPage.items.filter(({ metric }) => Object.hasOwn(values, metric.id))
            .map(({ metric }) => [metric.id, reportValue(values[metric.id])])) : null,
          ...(unavailable ? { unavailable } : {}),
        }));
        const datasetPage = inspectionPage(datasets, datasetOffset, 6500, ({ id, title, description, dimension, metricIds, rows, rowLimit, breakdown, unavailable }) => ({
          id, title: title ?? id, ...(description ? { description } : {}), dimension, metricIds, rowCount: rows.length,
          breakdown: breakdown ?? null, unavailable: unavailable ?? null, ...(rowLimit === undefined ? {} : { rowLimit }),
        }));
        const notePage = inspectionPage(notes ?? [], noteOffset, 3000, (note) => note);
        const omitted = [metricPage.omitted && "metrics", comparisonPage.omitted && "comparisons",
          datasetPage.omitted && "datasets", notePage.omitted && "notes"].filter(Boolean);
        return { status: "ok", output: {
          ...context, revision,
          ...(dateControl?.maxDays === undefined ? {} : { dateRangeMaxDays: dateControl.maxDays }),
          notes: status === "stale" && noteOffset === 0
            ? ["The latest refresh failed. These values are from the last successful query for this scope.", ...notePage.items]
            : notePage.items,
          metrics: metricPage.items.map(({ metric }) => metric),
          summary: Object.fromEntries(metricPage.items.flatMap(({ metric, value }) => value === undefined ? [] : [[metric.id, value]])),
          comparisons: comparisonPage.items, datasets: datasetPage.items,
          ...(metricPage.next === null ? {} : { nextMetricOffset: metricPage.next }),
          ...(comparisonPage.next === null ? {} : { nextComparisonOffset: comparisonPage.next }),
          ...(datasetPage.next === null ? {} : { nextDatasetOffset: datasetPage.next }),
          ...(notePage.next === null ? {} : { nextNoteOffset: notePage.next }),
          ...(omitted.length ? { omitted } : {}),
        } };
      },
    }),
  };
  if (datasets.length) actions.readDataset = definePageAction({
    readOnly: true,
    description: "Read aggregate dataset rows with their dimension and metric units. Use the dataset ID and revision from inspect. Pass nextOffset and revision to continue, including after dataset_row_too_large. Report unreadable rows. A rowLimit means the source dataset is capped. If scope.receivedOn is present, empty buckets after that date may be placeholders. The last page does not establish complete coverage.",
    input: z.strictObject({
      datasetId: z.string().min(1).max(128),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(50).default(25),
      revision: z.uuid(),
    }),
    run: ({ datasetId, offset, limit, revision: expected }): PageActionResult => {
      if (status === "error" || status === "loading") return { status: "unavailable", output: { reason: "report_not_ready", status } };
      if (expected !== revision) return { status: "unavailable", output: { reason: "report_changed" } };
      const dataset = datasets.find((item) => item.id === datasetId);
      if (!dataset) return { status: "unavailable" };
      if (dataset.unavailable) return { status: "unavailable", output: { reason: dataset.unavailable } };
      const details = {
        reportId: id, scope: scope ?? null, status, refreshing: refreshing ?? false, revision, datasetId, offset,
        datasetTitle: dataset.title ?? datasetId, dimension: dataset.dimension,
        metrics: metrics.filter((metric) => dataset.metricIds.includes(metric.id)),
        ...(dataset.description ? { description: dataset.description } : {}),
        ...(dataset.rowLimit === undefined ? {} : { rowLimit: dataset.rowLimit }),
        ...(dataset.breakdown ? { breakdown: dataset.breakdown } : {}),
      };
      let remaining = datasetOutputLimit - JSON.stringify({ ...details, rows: [], nextOffset: dataset.rows.length }).length;
      if (remaining < 0) return { status: "unavailable", output: { reason: "dataset_metadata_too_large" } };
      const rows = [];
      for (const { key, label, currency, values } of dataset.rows.slice(offset, offset + limit)) {
        const row = {
          key, label: label ?? key, ...(currency ? { currency } : {}),
          values: Object.fromEntries(dataset.metricIds.map((id) => [id, reportValue(values[id])])),
        };
        const size = JSON.stringify(row).length + 1;
        if (size > remaining && rows.length) break;
        const entry = size <= remaining || row.label.length <= oversizedLabelLimit
          ? row : { ...row, label: row.label.slice(0, oversizedLabelLimit), labelTruncated: true as const };
        remaining -= entry === row ? size : JSON.stringify(entry).length + 1;
        if (remaining < 0) return { status: "unavailable", output: {
          reason: "dataset_row_too_large", datasetId, revision, offset,
          nextOffset: offset + 1 < dataset.rows.length ? offset + 1 : null,
        } };
        rows.push(entry);
      }
      const end = offset + rows.length;
      return { status: "ok", output: { ...details, rows, nextOffset: end < dataset.rows.length ? end : null } };
    },
  });
  if (scope?.range && dateControl) actions.setDateRange = definePageAction({
    interfaceOnly: true,
    title: "Set report date range",
    description: "Request a date range change. Check dateRangeMaxDays in inspect. After a request, inspect the report again and check its date range and status before reporting results.",
    input: z.strictObject({ from: z.iso.date(), to: z.iso.date() }),
    output: z.strictObject({ requestedFrom: z.iso.date(), requestedTo: z.iso.date(), change: z.enum(["unchanged", "requested"]) }),
    run: (range): PageActionResult => {
      if (range.from > range.to) return { status: "unavailable", output: { reason: "invalid_date_range" } };
      const days = (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 + 1;
      if (dateControl.maxDays !== undefined && days > dateControl.maxDays) {
        return { status: "unavailable", output: { reason: "date_range_too_long", days, maxDays: dateControl.maxDays } };
      }
      const output = { requestedFrom: range.from, requestedTo: range.to };
      const current = dateControl.current ?? scope.range;
      if (range.from === current?.from && range.to === current?.to) return { status: "ok", outcome: "unchanged", output: { ...output, change: "unchanged" } };
      const followQuery = dateControl.query?.(range);
      dateControl.change(range);
      return { status: "ok", outcome: "requested", output: { ...output, change: "requested" }, followQuery };
    },
  });
  return { context, actions };
}

type ReportSnapshot = Readonly<{ report: ReportData; identity: string; revision: string }>;

export function reportSnapshot(report: ReportData, previous?: ReportSnapshot): ReportSnapshot {
  if (previous?.report === report) return previous;
  const { id, title, scope, status, notes, metrics, summary, comparisons, datasets } = report;
  const identity = JSON.stringify([id, title, scope, status, notes, metrics, summary, comparisons, datasets]);
  const revision = previous && previous.report.source === report.source && previous.identity === identity
    ? previous.revision : crypto.randomUUID();
  return { report, identity, revision };
}

export function useReportAgent(report: ReportData, dateControl?: ReportDateControl) {
  const snapshot = useRef<ReportSnapshot | undefined>(undefined);
  useComponentAgent("report", () => {
    snapshot.current = reportSnapshot(report, snapshot.current);
    return reportAgent(report, dateControl, snapshot.current.revision);
  });
}
