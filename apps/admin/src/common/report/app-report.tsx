import { createContext, useContext, type ReactNode } from "react";
import { useReportAgent } from "./agent";
import type { ReportData, ReportDateControl } from "./types";

const ReportContext = createContext<ReportData | null>(null);

export function AppReport({ report, dateControl, children }: {
  report: ReportData;
  dateControl?: ReportDateControl;
  children: ReactNode;
}) {
  useReportAgent(report, dateControl);
  return <ReportContext.Provider value={report}>{children}</ReportContext.Provider>;
}

export function useReportData() {
  const report = useContext(ReportContext);
  if (!report) throw new Error("Report components require AppReport");
  return report;
}
