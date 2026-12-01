import { useFormContext } from "react-hook-form";
import { Layers } from "lucide-react";
import FormArrayControl from "@admin/common/form/array";
import type {
  FormControlComponentProps,
  FormFieldSchema,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@admin/common/ui/tooltip";
import type {
  ConsentPurpose,
  DocumentInjectionFormValues,
  DocumentInjectionSnippetValue,
  DocumentInjectionSubscriptionValue,
} from "../lib/injection";
import { t, msg } from "@admin/common/i18n";


const examples = [
  {
    key: "google-tag-manager",
    label: msg("Google Tag Manager"),
    requiredConsent: ["analytics"] as const,
    snippets: [
      {
        placement: "head-start" as const,
        code: `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','dataLayer','GTM-XXXXXXX');</script>`,
      },
      {
        placement: "body-start" as const,
        code: `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-XXXXXXX" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function (event) {
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event: "generate_lead", survey_id: event.data.surveyId });
});
cms.subscribe("chat_lead", function (event) {
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event: "generate_lead", form_id: event.data.formId });
});`,
      },
    ],
  },
  {
    key: "google-analytics-4",
    label: msg("Google Analytics 4"),
    requiredConsent: ["analytics"] as const,
    snippets: [
      {
        placement: "head-end" as const,
        code: `<script async src="https://www.googletagmanager.com/gtag/js?id=G-XXXXXXXXXX"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-XXXXXXXXXX');
</script>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function (event) {
  gtag("event", "generate_lead", { survey_id: event.data.surveyId });
});
cms.subscribe("chat_lead", function (event) {
  gtag("event", "generate_lead", { form_id: event.data.formId });
});`,
      },
    ],
  },
  {
    key: "meta-pixel",
    label: msg("Meta Pixel"),
    requiredConsent: ["marketing"] as const,
    snippets: [
      {
        placement: "head-end" as const,
        code: `<script>
  !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
  n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
  n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
  t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}
  (window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
  fbq('init', 'PIXEL_ID');
  fbq('track', 'PageView', {}, {eventID: window.cms && window.cms.pageViewId});
</script>`,
      },
      {
        placement: "body-end" as const,
        code: `<noscript><img height="1" width="1" style="display:none" src="https://www.facebook.com/tr?id=PIXEL_ID&ev=PageView&noscript=1"/></noscript>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function (event) {
  fbq("track", "Lead", {}, {eventID: event.id});
});
cms.subscribe("chat_lead", function (event) {
  fbq("track", "Lead", {}, {eventID: event.id});
});`,
      },
    ],
  },
  {
    key: "google-ads",
    label: msg("Google Ads"),
    requiredConsent: ["marketing"] as const,
    snippets: [
      {
        placement: "head-end" as const,
        code: `<script async src="https://www.googletagmanager.com/gtag/js?id=AW-XXXXXXXXX"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'AW-XXXXXXXXX');
</script>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function (event) {
  gtag("event", "conversion", {
    send_to: "AW-XXXXXXXXX/CONVERSION_LABEL",
    transaction_id: event.id,
  });
});
cms.subscribe("chat_lead", function (event) {
  gtag("event", "conversion", {
    send_to: "AW-XXXXXXXXX/CONVERSION_LABEL",
    transaction_id: event.id,
  });
});`,
      },
    ],
  },
  {
    key: "microsoft-clarity",
    label: msg("Microsoft Clarity"),
    requiredConsent: ["analytics"] as const,
    snippets: [
      {
        placement: "head-end" as const,
        code: `<script type="text/javascript">
  (function(c,l,a,r,i,t,y){
    c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
    t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
    y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
  })(window,document,"clarity","script","CLARITY_PROJECT_ID");
</script>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function () {
  clarity("event", "generate_lead");
});
cms.subscribe("chat_lead", function () {
  clarity("event", "generate_lead");
});`,
      },
    ],
  },
  {
    key: "linkedin-insight",
    label: msg("LinkedIn Insight Tag"),
    requiredConsent: ["marketing"] as const,
    snippets: [
      {
        placement: "body-end" as const,
        code: `<script type="text/javascript">
  _linkedin_partner_id = "PARTNER_ID";
  window._linkedin_data_partner_ids = window._linkedin_data_partner_ids || [];
  window._linkedin_data_partner_ids.push(_linkedin_partner_id);
</script>
<script type="text/javascript">
  (function(l) {
    if (!l) { window.lintrk = function(a,b){window.lintrk.q.push([a,b])}; window.lintrk.q=[]; }
    var s = document.getElementsByTagName("script")[0];
    var b = document.createElement("script"); b.type = "text/javascript"; b.async = true;
    b.src = "https://snap.licdn.com/li.lms-analytics/insight.min.js";
    s.parentNode.insertBefore(b, s);
  })(window.lintrk);
</script>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function (event) {
  window.lintrk("track", { conversion_id: CONVERSION_ID, event_id: event.id });
});
cms.subscribe("chat_lead", function (event) {
  window.lintrk("track", { conversion_id: CONVERSION_ID, event_id: event.id });
});`,
      },
    ],
  },
  {
    key: "tiktok-pixel",
    label: msg("TikTok Pixel"),
    requiredConsent: ["marketing"] as const,
    snippets: [
      {
        placement: "head-end" as const,
        code: `<script>
  !function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];
  ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie"];
  ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};
  for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);
  ttq.instance=function(t){for(var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e};
  ttq.load=function(e,n){var i="https://analytics.tiktok.com/i18n/pixel/events.js",o=n&&n.partner;
  ttq._i=ttq._i||{};ttq._i[e]=[];ttq._i[e]._u=i;ttq._t=ttq._t||{};ttq._t[e]=+new Date;
  ttq._o=ttq._o||{};ttq._o[e]=n||{};var a=document.createElement("script");a.type="text/javascript";
  a.async=!0;a.src=i+"?sdkid="+e+"&lib="+t;var s=document.getElementsByTagName("script")[0];s.parentNode.insertBefore(a,s)};
  ttq.load('TIKTOK_PIXEL_ID');ttq.page();}(window,document,'ttq');
</script>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function (event) {
  ttq.track("Lead", {}, { event_id: event.id });
});
cms.subscribe("chat_lead", function (event) {
  ttq.track("Lead", {}, { event_id: event.id });
});`,
      },
    ],
  },
  {
    key: "hotjar",
    label: msg("Hotjar"),
    requiredConsent: ["analytics"] as const,
    snippets: [
      {
        placement: "head-end" as const,
        code: `<script>
  (function(h,o,t,j,a,r){
    h.hj=h.hj||function(){(h.hj.q=h.hj.q||[]).push(arguments)};
    h._hjSettings={hjid:HOTJAR_SITE_ID,hjsv:6};
    a=o.getElementsByTagName('head')[0];r=o.createElement('script');r.async=1;
    r.src=t+h._hjSettings.hjid+j+h._hjSettings.hjsv;a.appendChild(r);
  })(window,document,'https://static.hotjar.com/c/hotjar-','.js?sv=');
</script>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function () {
  hj("event", "generate_lead");
});
cms.subscribe("chat_lead", function () {
  hj("event", "generate_lead");
});`,
      },
    ],
  },
  {
    key: "plausible-analytics",
    label: msg("Plausible Analytics"),
    requiredConsent: ["analytics"] as const,
    snippets: [
      {
        placement: "head-end" as const,
        code: `<!-- Replace this with the current site-specific snippet from Plausible Site Installation. -->
<script defer data-domain="YOUR_DOMAIN" src="https://plausible.io/js/script.js"></script>`,
      },
    ],
    subscriptions: [
      {
        code: `cms.subscribe("survey_submit", function (event) {
  plausible("generate_lead", { props: { survey_id: event.data.surveyId } });
});
cms.subscribe("chat_lead", function (event) {
  plausible("generate_lead", { props: { form_id: event.data.formId } });
});`,
      },
    ],
  },
] as const;

function InjectionTemplateMenu({
  disabled = false,
  label,
  onSelect,
}: {
  disabled?: boolean;
  label: string;
  onSelect: (example: (typeof examples)[number]) => void;
}) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              disabled={disabled}
              aria-label={t(label)}
            >
              <Layers />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{t(label)}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
        {examples.map((example) => (
          <DropdownMenuItem key={example.key} onSelect={() => onSelect(example)}>
            {t(example.label)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function DocumentInjectionSnippetActions({
  disabled = false,
}: {
  fieldSchema: FormFieldSchema<DocumentInjectionFormValues>;
  disabled?: boolean;
}) {
  const { setValue } = useFormContext<DocumentInjectionFormValues>();
  return (
    <InjectionTemplateMenu
      disabled={disabled}
      label={t("Templates")}
      onSelect={(example) => {
        setValue("remark", example.label, {
          shouldDirty: true,
          shouldValidate: true,
        });
        setValue(
          "requiredConsent",
          [...example.requiredConsent] as ConsentPurpose[],
          { shouldDirty: true, shouldValidate: true },
        );
        setValue(
          "snippets",
          example.snippets.map(
            (snippet): DocumentInjectionSnippetValue => ({
              placement: snippet.placement,
              code: snippet.code,
              sandbox: false,
            }),
          ),
          { shouldDirty: true, shouldValidate: true },
        );
        setValue(
          "subscriptions",
          example.subscriptions.map(
            (subscription): DocumentInjectionSubscriptionValue => ({
              code: subscription.code,
            }),
          ),
          { shouldDirty: true, shouldValidate: true },
        );
      }}
    />
  );
}

export function DocumentInjectionSubscriptionActions({
  disabled = false,
}: {
  fieldSchema: FormFieldSchema<DocumentInjectionFormValues>;
  disabled?: boolean;
}) {
  const { getValues, setValue } = useFormContext<DocumentInjectionFormValues>();
  return (
    <InjectionTemplateMenu
      disabled={disabled}
      label={t("Subscription templates")}
      onSelect={(example) => {
        setValue(
          "subscriptions",
          example.subscriptions.map(
            (subscription): DocumentInjectionSubscriptionValue => ({
              code: subscription.code,
            }),
          ),
          { shouldDirty: true, shouldValidate: true },
        );
        if (getValues("requiredConsent").length === 0) {
          setValue(
            "requiredConsent",
            [...example.requiredConsent] as ConsentPurpose[],
            { shouldDirty: true, shouldValidate: true },
          );
        }
      }}
    />
  );
}

export function DocumentInjectionSnippetsControl({
  fieldSchema,
  disabled = false,
  controls,
}: FormControlComponentProps<DocumentInjectionFormValues>) {
  const boundFieldSchema =
    fieldSchema as FormValueFieldSchema<DocumentInjectionFormValues>;
  return (
    <FormArrayControl<DocumentInjectionFormValues>
      fieldSchema={{
        ...boundFieldSchema,
        type: "array",
      }}
      disabled={disabled}
      controls={controls}
    />
  );
}
