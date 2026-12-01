import { ChevronRight } from "lucide-react";
import type { ReactNode, Ref } from "react";

import { msg, t } from "@admin/common/i18n";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@admin/common/ui/collapsible";
import { Spinner } from "@admin/common/ui/spinner";
import type { AssistantGuideIssue } from "@admin/api/modules/ai";
import type { AssistantToolActivity } from "./assistant-tool-activity";

const toolStatuses = {
  running: msg("Running"),
  finished: msg("Finished"),
  unavailable: msg("Result unavailable"),
  page_changed: msg("Page changed"),
  awaiting_confirmation: msg("Awaiting confirmation"),
  invalid_args: msg("Invalid action arguments"),
  failed: msg("Action failed"),
} satisfies Record<AssistantToolActivity["status"], string>;

const operationLabels = {
  running: msg("Operation in progress"),
  saved: msg("Saved"),
  no_changes: msg("No changes"),
  validation_failed: msg("Validation failed"),
  awaiting_confirmation: msg("Awaiting confirmation"),
  cancelled: msg("Cancelled"),
  rejected: msg("Operation rejected"),
  accepted: msg("Accepted"),
  partial: msg("Partially completed"),
  outcome_unknown: msg("Save result could not be verified"),
} satisfies Record<NonNullable<AssistantToolActivity["operationOutcome"]>, string>;

const guideIssues = {
  origin_unconfigured: msg("This Admin address is not configured for assistant guide access."),
  guide_404: msg("The Admin document endpoint returned 404."),
  guide_http_error: msg("The Admin document endpoint returned an HTTP error."),
  invalid_document: msg("The Admin document endpoint did not return a plain-text guide."),
  guide_request_failed: msg("The assistant could not complete the Admin guide request."),
} satisfies Record<AssistantGuideIssue, string>;

function toolLabel({ name, action, browserTool, browserStatus, pageEffect }: AssistantToolActivity) {
  switch (name) {
    case "admin_assistant_context":
      if (action) {
        if (pageEffect === "read") return t("Read page information");
        if (pageEffect === "interface") return t("Adjust page controls");
        return pageEffect === "unclassified" ? t("Run page action") : t("Page action request");
      }
      return browserTool || browserStatus ? t("Read page context") : t("Page context and actions");
    case "admin_assistant_page": return t("Read current page");
    case "admin_assistant_selection": return t("Read selected entries");
    case "admin_assistant_index": return t("Read guide index");
    case "admin_assistant_guide": return t("Read feature guide");
    default: return t("Tool call");
  }
}

export function AssistantActivity({ tools, streaming, replying, saving, incomplete, actions, triggerRef }: {
  tools: readonly AssistantToolActivity[];
  streaming: boolean;
  replying: boolean;
  saving?: boolean;
  incomplete?: boolean;
  actions?: ReactNode;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const running = streaming && tools.findLast((tool) => tool.status === "running");
  const latestBrowserTool = streaming && tools.findLast((tool) => tool.browserCallId);
  let summary = t("Response activity");
  if (saving) summary = t("Saving reply…");
  else if (running) summary = toolLabel(running);
  else if (latestBrowserTool && latestBrowserTool.action === "requestUserInteraction" && latestBrowserTool.deliveryUnconfirmed) {
    summary = t("Browser result delivery could not be verified.");
  } else if (streaming) summary = replying ? t("Writing reply…") : t("Thinking…");

  return (
    <Collapsible className="min-w-0 text-xs text-muted-foreground">
      <div className="flex items-center gap-1">
        <CollapsibleTrigger ref={triggerRef} className="group inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-start hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <span className="min-w-0 wrap-break-word">{summary}</span>
          <ChevronRight aria-hidden="true" className="size-3 shrink-0 group-data-[state=open]:rotate-90" />
        </CollapsibleTrigger>
        {(streaming || actions) && (
          <div className="flex shrink-0 items-center gap-1">
            {streaming ? (
              <span className="grid size-6 place-items-center">
                <Spinner aria-hidden="true" className="size-3 motion-reduce:animate-none" />
              </span>
            ) : actions}
          </div>
        )}
      </div>
      <CollapsibleContent>
        <ol className="ms-2 my-1 grid gap-1.5 border-s border-border ps-2.5">
          <li>{t("Request submitted")}</li>
          {tools.map((tool, index) => (
            <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="min-w-0 max-w-full wrap-anywhere">{toolLabel(tool)}{tool.action && <> <code>{tool.action}</code></>}</span>
              <span className="min-w-0 max-w-full wrap-anywhere">
                {t(toolStatuses[!streaming && tool.status === "running" ? "unavailable" : tool.status])}
                {tool.operationOutcome && <> · {t(operationLabels[tool.operationOutcome])}</>}
                {tool.draftApplied && <> · {t("Applied to draft")}</>}
                {tool.guideIssue && guideIssues[tool.guideIssue] && <> · {t(guideIssues[tool.guideIssue])}</>}
                {tool.browserStatus && tool.browserStatus !== tool.status && (
                  <> · {t("Browser result: {status}", { status: t(toolStatuses[tool.browserStatus]) })}</>
                )}
                {tool.deliveryUnconfirmed && <> · {t("Browser result delivery could not be verified.")}</>}
              </span>
            </li>
          ))}
          {replying && <li>{saving ? t("Saving reply…") : streaming ? t("Writing reply…") : incomplete ? t("Reply incomplete") : t("Reply ready")}</li>}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
