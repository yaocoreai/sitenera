import { useState, type ReactNode } from 'react';
import { BookOpen } from 'lucide-react';
import { toast } from 'sonner';

import { PageSheet } from '@admin/common/shell/page-sheet';
import { Button } from '@admin/common/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@admin/common/ui/tooltip';
import { copyTextToClipboard } from '@admin/common/utils/clipboard';
import { useSeoTemplateVariables } from '../hooks/use-seo-template-variables';
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";

const filters: readonly { name: string; detail: string }[] = [
  { name: 'default: fallback', detail: msg('Uses the first non-empty value among the current value and the arguments.') },
  { name: "required: 'Label'", detail: msg('Keeps the value. Fails the template when the value is empty, and uses the argument in the error.') },
  { name: 'trim', detail: msg('Trims surrounding whitespace.') },
  { name: 'plain_text', detail: msg('Strips HTML tags and common Markdown punctuation.') },
  { name: 'collapse_whitespace', detail: msg('Collapses whitespace into single spaces and trims the result.') },
  { name: 'truncate: 160', detail: msg('Keeps the first N characters. N defaults to 160.') },
  { name: "join: ', '", detail: msg('Joins an array. The separator defaults to a comma and a space.') },
  { name: 'unique', detail: msg('Drops duplicate strings from an array.') },
  { name: 'compact', detail: msg('Drops empty items from an array.') },
  { name: 'keywords', detail: msg('Splits text on commas and semicolons, including Chinese punctuation, then deduplicates. The site recipe writes the result to the keywords meta tag. Some search engines still read it.') },
  { name: 'append_site_title: site.fields.title', detail: msg('Appends the site title as "Title | Site" when both differ. An empty title becomes the site title alone.') },
  { name: 'absolute_url', detail: msg('Resolves an http(s) URL against the request origin.') },
  { name: 'image_url', detail: msg('Reads delivery.url, then url, and resolves it as an absolute URL.') },
  { name: 'image_width', detail: msg('Reads width from an image value.') },
  { name: 'image_height', detail: msg('Reads height from an image value.') },
  { name: 'image_type', detail: msg('Reads contentType, then type.') },
  { name: 'image_alt', detail: msg('Reads alt from an image value.') },
  { name: 'media_thumbnail_url', detail: msg('Reads poster.url and resolves it as an absolute URL.') },
  { name: 'media_duration', detail: msg('Reads duration from a media value.') },
  { name: 'media_upload_date', detail: msg('Reads publishedAt from a media value.') },
  { name: 'media_content_url', detail: msg('Returns an absolute file URL when delivery.type is file.') },
  { name: 'media_embed_url', detail: msg('Returns an absolute embed URL when delivery.type is embed.') },
  { name: 'iso_date', detail: msg('Keeps a parseable date string.') },
  { name: 'price_amount', detail: msg('Formats a price number to 2 decimal places.') },
  { name: 'price_currency', detail: msg('Reads the site default currency.') },
  { name: "fragment: 'section-id'", detail: msg('Sets the URL hash. A leading # on the argument is ignored.') },
];

export function SeoTemplateSyntaxButton({
  disabled,
  example = '{{ seo.fields.title | default: entry.fields.title | trim | truncate: 60 | append_site_title: site.fields.title }}',
  paths,
  siteId,
}: {
  disabled: boolean;
  example?: string;
  paths?: ReactNode;
  siteId?: string;
}) {
  const [open, setOpen] = useState(false);
  const variables = useSeoTemplateVariables({
    open,
    siteId: siteId ?? '',
    moduleId: '',
    baseVariables: [],
  });
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" variant="outline" size="icon-xs" disabled={disabled} aria-label={t("Syntax")} onClick={() => setOpen(true)}>
            <BookOpen />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t("Syntax")}</TooltipContent>
      </Tooltip>
      <PageSheet
        open={open}
        onOpenChange={setOpen}
        side="left"
        size="editor"
        title={t("Template syntax")}
        description={t("Expressions inside Template JSON. Unknown filters and invalid paths fail the template.")}
        headerClassName="border-b"
        bodyClassName="space-y-6 overflow-y-auto p-4 text-sm"
      >
            <section className="space-y-2">
              <h3 className="font-medium">{t("Expressions")}</h3>
              <p className="text-muted-foreground">{t("Wrap a path in double braces. Chain filters with")}<code className="font-mono text-foreground">|</code>{t(". Arguments follow a colon and are separated by commas.")}</p>
              <Example>{example}</Example>
              <p className="text-muted-foreground">{t("A string that is only one expression keeps the value type, such as an array or a number. Text mixed with expressions becomes a string. Empty strings, empty arrays, empty objects, null, and undefined are removed from the parent object or array.")}</p>
            </section>
            <section className="space-y-2">
              <h3 className="font-medium">{t("Paths")}</h3>
              <p className="text-muted-foreground">{t("A path starts with a letter and continues with dot segments. An array segment selects the item whose id matches that segment. Arguments may be a quoted string, a number, true, false, null, or another path.")}</p>
              {paths ?? (
                <ul className="space-y-1 text-muted-foreground">
                  <li><Path>{t("site")}</Path>, <Path>{t("domain")}</Path>, <Path>{t("module")}</Path>, <Path>{t("entry")}</Path>, <Path>{t("page")}</Path>, <Path>{t("route")}</Path>, <Path>{t("locale")}</Path>{t(", and ")}<Path>{t("seo")}</Path> {t("are built in.")}</li>
                  <li>{t("Custom fields use")}<Path>{t("site.fields.&lt;key&gt;")}</Path>, <Path>{t("module.fields.&lt;key&gt;")}</Path>{t(", and ")}<Path>{t("entry.fields.&lt;key&gt;")}</Path>{t(". Search copy uses")}<Path>seo.fields.title</Path>, <Path>seo.fields.description</Path>, <Path>seo.fields.image</Path>{t(", and ")}<Path>seo.fields.keywords</Path>.</li>
                </ul>
              )}
              {siteId ? (
                <SiteCustomFields
                  variables={variables.site}
                  loading={variables.isSiteLoading}
                  error={variables.isSiteError}
                />
              ) : null}
            </section>
            <section className="space-y-3">
              <h3 className="font-medium">{t("Filters")}</h3>
              <ul className="space-y-3">
                {filters.map((filter) => (
                  <li key={filter.name}>
                    <code className="font-mono text-xs">{filter.name}</code>
                    <p className="text-muted-foreground">{t(filter.detail)}</p>
                  </li>
                ))}
              </ul>
            </section>
      </PageSheet>
    </>
  );
}

function Example({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">{children}</pre>;
}

function Path({ children }: { children: string }) {
  return <code className="font-mono text-xs text-foreground">{children}</code>;
}

function SiteCustomFields({
  variables,
  loading,
  error,
}: {
  variables: readonly string[];
  loading: boolean;
  error: boolean;
}) {
  return (
    <div className="space-y-2">
      <h4 className="font-medium">{t("Site custom fields")}</h4>
      {variables.length > 0 ? (
        <ul className="space-y-1">
          {variables.map((variable) => (
            <li key={variable}>
              <button type="button" className="font-mono text-xs text-foreground hover:underline" onClick={() => void copyVariable(variable)}>
                {variable}
              </button>
            </li>
          ))}
        </ul>
      ) : error ? (
        <p className="text-destructive">{t("Failed to load site custom fields.")}</p>
      ) : loading ? (
        <p className="text-muted-foreground">{t("Loading site custom fields…")}</p>
      ) : (
        <p className="text-muted-foreground">{t("This site has no custom fields.")}</p>
      )}
    </div>
  );
}

async function copyVariable(variable: string) {
  try {
    await copyTextToClipboard(`{{${variable}}}`);
    toast.success(t("Variable copied"));
  } catch {
    toast.error(t("Failed to copy variable"));
  }
}
