import { mountDocumentVisitorAnalytics, mountVisitorAnalytics } from "./analytics-client.ts";
import { emitCmsEvent } from "./cms-client.ts";
import { bindConsentChoices } from "./consent/choice.client.ts";
import { activateDeferredDocumentInjections } from "./consent/injections.client.ts";
import { activateDocumentVisitConsent } from "./consent/visit.client.ts";
import { keepPreviewTicket } from "./preview-ticket.client.ts";

export function initDocumentClient() {
  if (window.parent !== window && window.location.hash === "#sitenera-warm") return;
  const root = document.documentElement;
  const preview = root.dataset.cmsPreview === "1";
  if (preview) keepPreviewTicket(root.dataset.cmsPreviewTicket ?? "");
  if (!preview) {
    if (root.dataset.cmsConsentDelivery === "browser") {
      void activateDocumentVisitConsent(root).then(visit => {
        if (visit) {
          activateDeferredDocumentInjections(visit.consent);
          mountDocumentVisitorAnalytics(root, visit.analytics);
        } else mountVisitorAnalytics(false);
        emitCmsEvent("page_view", {}, window.cms?.pageViewId);
      });
    } else {
      mountDocumentVisitorAnalytics(root);
      emitCmsEvent("page_view", {}, window.cms?.pageViewId);
    }
  }
  bindConsentChoices();
}
