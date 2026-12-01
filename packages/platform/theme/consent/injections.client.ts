import type { CmsConsentClient } from "../consent-mode.ts";
import type { DeferredInjectionStep } from "../deferred-injections.ts";
import { sandboxSnippetSrcdoc } from "../sandbox-frame.ts";

export function activateDeferredDocumentInjections(consent: CmsConsentClient) {
  const data = document.querySelector<HTMLScriptElement>("script[type='application/json'][data-cms-consent-injections]");
  const cms = window.cms;
  if (!data || !cms) return;
  const source = data.textContent;
  data.removeAttribute("data-cms-consent-injections");
  let plan: DeferredInjectionStep[];
  try {
    const parsed: unknown = JSON.parse(source ?? "");
    if (!Array.isArray(parsed)) return;
    plan = parsed;
  } catch {
    return;
  }
  const granted = new Set(consent.granted);
  const slots = new Map([...document.querySelectorAll("template[data-cms-injection-slot]")]
    .map(element => [element.getAttribute("data-cms-injection-slot"), element]));
  for (const step of plan) {
    if (!step || !Array.isArray(step.requires) || !step.requires.length || !step.requires.every(purpose => granted.has(purpose))) continue;
    const anchor = step.placement === "subscription" ? data : slots.get(step.placement);
    if (!anchor) continue;
    if (step.type === "sandbox") {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("data-cms-sandbox", "1");
      frame.title = "";
      frame.style.cssText = "position:absolute;width:0;height:0;border:0";
      frame.srcdoc = sandboxSnippetSrcdoc(step.code, { page: cms.context, consent });
      if (anchor.parentElement === document.head) document.body.append(frame);
      else anchor.before(frame);
    } else if (step.type === "script") {
      const script = document.createElement("script");
      for (const { name, value } of step.attributes) script.setAttribute(name, value);
      script.text = step.code;
      anchor.before(script);
    }
  }
  data.remove();
}
