import { listAllSiteModules } from "@admin/features/cms/modules/lib/site-modules";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FieldValues } from 'react-hook-form';
import { Copy, Link2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@admin/common/ui/button';
import { Input } from '@admin/common/ui/input';
import { PageDialog } from '@admin/common/shell/page-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@admin/common/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@admin/common/ui/tooltip';
import { copyTextToClipboard } from '@admin/common/utils/clipboard';
import { cn } from '@admin/common/utils/style';
import type { FormFieldSchema } from '@admin/common/form/types';
import type { SettingField } from '../data/settings';
import { collectSettingBindingTargets, createSettingBindingExpression, loadSettingBindingSources, readSettingBindingSource, SETTING_BINDING_BUILTIN_VARIABLES, settingBindingTypesAreCompatible, type SettingBindingDescriptor } from '../data/setting-bindings';
import { uiPath } from '../data/setting-text';
import { t, useUiText } from '@admin/common/i18n';

// The runtime template language (shared with SEO templates) allows chaining any number of
// filters before the required `default: setting.value` fallback, e.g.
// `{{ entry.fields.title | trim | truncate: 60 | default: setting.value }}`. This list is
// documentation only (admin does not import the Site runtime) and mirrors
// `packages/service/features/cms/contract/template.ts` `filterNames`.
const SETTING_BINDING_FILTERS: readonly Readonly<{ name: string; usage: string }>[] = [
  { name: 'default', usage: 'default: setting.value (required, provides the stored value as the final fallback)' },
  { name: 'required', usage: "required: 'Label' (throws if the value is still empty after earlier filters)" },
  { name: 'trim', usage: 'trim' },
  { name: 'plain_text', usage: 'plain_text (strips HTML/Markdown markup)' },
  { name: 'collapse_whitespace', usage: 'collapse_whitespace' },
  { name: 'truncate', usage: 'truncate: 160' },
  { name: 'join', usage: "join: ', '" },
  { name: 'unique', usage: 'unique' },
  { name: 'compact', usage: 'compact (drops empty array items)' },
  { name: 'keywords', usage: 'keywords' },
  { name: 'append_site_title', usage: 'append_site_title: site.fields.title' },
  { name: 'absolute_url', usage: 'absolute_url' },
  { name: 'image_url', usage: 'image_url' },
  { name: 'image_width', usage: 'image_width' },
  { name: 'image_height', usage: 'image_height' },
  { name: 'image_type', usage: 'image_type' },
  { name: 'image_alt', usage: 'image_alt' },
  { name: 'media_thumbnail_url', usage: 'media_thumbnail_url' },
  { name: 'media_duration', usage: 'media_duration' },
  { name: 'media_upload_date', usage: 'media_upload_date' },
  { name: 'media_content_url', usage: 'media_content_url' },
  { name: 'media_embed_url', usage: 'media_embed_url' },
  { name: 'iso_date', usage: 'iso_date' },
  { name: 'price_amount', usage: 'price_amount' },
  { name: 'price_currency', usage: 'price_currency' },
  { name: 'fragment', usage: "fragment: 'section-id'" },
];

export type SettingBindingRequest = Readonly<{
  target: SettingBindingDescriptor;
  expression?: string;
  onSave: (expression: string | undefined) => void;
}>;

export type RequestSettingBinding = (target: SettingBindingDescriptor, expression: string | undefined, onSave: (expression: string | undefined) => void) => void;

type SettingBindingModule = Awaited<ReturnType<typeof listAllSiteModules>>[number];

function useSettingBindingModules(siteId: string | undefined, enabled: boolean) {
  const [modules, setModules] = useState<readonly SettingBindingModule[]>([]);
  const loadedSiteIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    let active = true;
    if (!siteId || !enabled) {
      loadedSiteIdRef.current = undefined;
      setModules([]);
      return;
    }
    const sameSite = loadedSiteIdRef.current === siteId;
    if (!sameSite) setModules([]);
    void listAllSiteModules(siteId)
      .then((items) => {
        if (!active) return;
        loadedSiteIdRef.current = siteId;
        setModules(items);
      })
      .catch(() => {
        if (active && loadedSiteIdRef.current !== siteId) setModules([]);
      });
    return () => { active = false; };
  }, [enabled, siteId]);
  return modules;
}

function useSettingBindingSources(siteId: string | undefined, moduleId: string | undefined, enabled: boolean) {
  const [sources, setSources] = useState<readonly SettingBindingDescriptor[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isError, setIsError] = useState(false);
  const loadedKeyRef = useRef('');
  useEffect(() => {
    let active = true;
    if (!siteId || !enabled) {
      loadedKeyRef.current = '';
      setSources([]);
      setIsLoading(false);
      setIsError(false);
      return;
    }
    const key = `${siteId}\0${moduleId ?? ''}`;
    const sameKey = loadedKeyRef.current === key;
    if (!sameKey) setSources([]);
    setIsLoading(true);
    setIsError(false);
    void loadSettingBindingSources(siteId, moduleId)
      .then((items) => {
        if (!active) return;
        loadedKeyRef.current = key;
        setSources(items);
        setIsLoading(false);
      })
      .catch(() => {
        if (!active) return;
        const retained = loadedKeyRef.current === key;
        if (!retained) setSources([]);
        setIsLoading(false);
        setIsError(!retained);
      });
    return () => { active = false; };
  }, [enabled, moduleId, siteId]);
  return { sources, isLoading, isError };
}

/**
 * Decides, per rendered form field, whether the current caller wants to expose a Setting
 * binding trigger, and forwards the click to the caller-supplied `onRequestBinding`. The form
 * itself stays generic (see `renderFieldAction` on AppForm) and knows nothing about bindings.
 */
export function useSettingBindingFieldAction({ fields, values, bindings, onChange, onRequestBinding }: Readonly<{
  fields: readonly SettingField[];
  values: Readonly<Record<string, unknown>>;
  bindings: Readonly<Record<string, string>>;
  onChange: (bindings: Record<string, string>) => void;
  onRequestBinding: RequestSettingBinding;
}>) {
  const targets = useMemo(() => collectSettingBindingTargets(fields, values), [fields, values]);
  const uiText = useUiText();

  return useCallback((fieldSchema: FormFieldSchema<FieldValues>) => {
    if (!('name' in fieldSchema) || typeof fieldSchema.name !== 'string') return null;
    const target = targets.find((item) => item.path === fieldSchema.name);
    if (!target) return null;
    const expression = bindings[target.path];
    return (
      <Tooltip key={target.path}>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={expression ? t("Edit binding for {label}", { label: uiPath(uiText, target.label) }) : t("Bind {label}", { label: uiPath(uiText, target.label) })}
            aria-pressed={Boolean(expression)}
            className={cn(
              expression
                ? 'bg-primary/15 text-primary hover:bg-primary/25'
                : 'text-muted-foreground/40 hover:bg-muted hover:text-muted-foreground',
            )}
            onClick={() => onRequestBinding(target, expression, (nextExpression) => {
              const next = { ...bindings };
              if (nextExpression) next[target.path] = nextExpression;
              else delete next[target.path];
              onChange(next);
            })}
          >
            <Link2 />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{expression ? t("Bound: {expression}", { expression: expression }) : t("Bind {label} to a context field", { label: uiPath(uiText, target.label) })}</TooltipContent>
      </Tooltip>
    );
  }, [bindings, onChange, onRequestBinding, targets, uiText]);
}

type CopyItem = Readonly<{ key: string; label: string; value: string }>;

function VariableGroup({
  title,
  items,
  onCopy,
}: Readonly<{
  title: string;
  items: readonly CopyItem[];
  onCopy: (value: string) => void;
}>) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <div className="flex flex-wrap gap-2">
        {items.map((item) => (
          <Button
            key={item.key}
            type="button"
            size="xs"
            variant="outline"
            title={item.value}
            onClick={async () => {
              try {
                await copyTextToClipboard(item.value);
                onCopy(item.value);
                toast.success(t("Variable copied"));
              } catch {
                toast.error(t("Failed to copy variable"));
              }
            }}
          >
            <Copy className="size-3" />
            {item.label}
          </Button>
        ))}
      </div>
    </section>
  );
}

const toFieldItems = (sources: readonly SettingBindingDescriptor[]): CopyItem[] =>
  sources.map((source) => ({ key: source.path, label: source.path, value: createSettingBindingExpression(source.path) }));

const builtinItems: readonly CopyItem[] = SETTING_BINDING_BUILTIN_VARIABLES.map((path) => ({
  key: path,
  label: path,
  value: createSettingBindingExpression(path),
}));

/**
 * The actual binding editor popup. Mounted once by the caller (e.g. the Theme editor page) and
 * driven entirely by the `request` prop, so the dialog itself has no idea which sidebar or
 * setting form triggered it. Mirrors the SEO template variable panel: click a variable to copy
 * its ready-to-use expression, switch the Module to browse its Entry fields, and a syntax
 * reference for the filters the template language supports.
 */
export function SettingBindingDialog({ request, siteId, defaultModuleId, onOpenChange }: Readonly<{
  request: SettingBindingRequest | null;
  siteId?: string;
  defaultModuleId?: string;
  onOpenChange: (open: boolean) => void;
}>) {
  const uiText = useUiText();
  const open = Boolean(request);
  const [text, setText] = useState(request?.expression ?? '');
  const [moduleId, setModuleId] = useState(defaultModuleId ?? '');
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!open) return;
    setText(request?.expression ?? '');
    setModuleId(defaultModuleId ?? '');
    setQuery('');
  }, [open, request, defaultModuleId]);

  const modules = useSettingBindingModules(siteId, open);
  const { sources, isLoading, isError } = useSettingBindingSources(siteId, moduleId || undefined, open);
  const target = request?.target;
  const sourcePath = readSettingBindingSource(text);
  const resolvedSource = sourcePath ? sources.find((source) => source.path === sourcePath) : undefined;
  const diagnostic = text.trim() && !sourcePath
    ? t("Binding must use an explicit setting.value fallback, for example {example}.", { example: "{{ site.fields.x | default: setting.value }}" })
    : target && resolvedSource && !settingBindingTypesAreCompatible(target, resolvedSource)
      ? t("Source type is incompatible with this Setting: {path}", { path: sourcePath })
      : undefined;

  const siteSources = sources.filter((source) => source.path.startsWith('site.'));
  const moduleSources = sources.filter((source) => source.path.startsWith('module.'));
  const entrySources = sources.filter((source) => source.path.startsWith('entry.'));
  const fieldQuery = query.trim().toLowerCase();
  const matchItems = (items: readonly CopyItem[]) => fieldQuery
    ? items.filter((item) => item.label.toLowerCase().includes(fieldQuery) || item.key.toLowerCase().includes(fieldQuery))
    : items;
  return (
    <PageDialog
      open={open} onOpenChange={onOpenChange}
      agentClose={{ blocked: () => text.trim() !== (request?.expression ?? "").trim() ? "unsaved_form_draft" : undefined }}
      title={t("Bind {label}", { label: uiPath(uiText, target?.label ?? "") })}
      description={t("Project a compatible context field into this setting at render time. The stored value stays unchanged and is used as the fallback.")}
      className="sm:max-w-2xl"
      bodyClassName="grid gap-4"
      footer={(
        <>
          {request?.expression ? <Button type="button" size="sm" variant="ghost" onClick={() => { request.onSave(undefined); onOpenChange(false); }}>{t("Remove binding")}</Button> : null}
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenChange(false)}>{t("Cancel")}</Button>
          <Button type="button" size="sm" disabled={!text.trim()} onClick={() => { request?.onSave(text.trim() || undefined); onOpenChange(false); }}>{t("Save")}</Button>
        </>
      )}
    >
      <div className="space-y-2">
        <Input className="h-8" value={text} onChange={(event) => setText(event.target.value)} placeholder={t("{{ site.fields.x | default: setting.value }}")} />
        {diagnostic ? <p className="text-xs text-destructive">{t(diagnostic)}</p> : null}
      </div>
      <div className="max-h-80 space-y-4 overflow-y-auto rounded-md border p-3">
        <div className="space-y-2">
          <p className="text-sm font-medium">{t("Template variables")}</p>
          <p className="text-xs text-muted-foreground">
            {t("Select a variable to copy its complete template expression.")}</p>
          <Input className="h-8" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Search fields")} />
        </div>
        {isError ? <p className="text-sm text-destructive">{t("Failed to load custom fields.")}</p> : null}
        {isLoading ? <p className="text-sm text-muted-foreground">{t("Loading custom fields…")}</p> : null}
        <VariableGroup title={t("Site custom fields")} items={matchItems(toFieldItems(siteSources))} onCopy={setText} />
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{t("Module and Entry custom fields")}</p>
          <Select value={moduleId || undefined} disabled={modules.length === 0} onValueChange={setModuleId}>
            <SelectTrigger className="w-full" size="sm">
              <SelectValue placeholder={t("Select a module")} />
            </SelectTrigger>
            <SelectContent>
              {modules.map((module) => (
                <SelectItem key={module.id} value={module.id}>{uiText(module.name)} ({module.key})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <VariableGroup title={t("Module fields")} items={matchItems(toFieldItems(moduleSources))} onCopy={setText} />
        <VariableGroup title={t("Entry fields")} items={matchItems(toFieldItems(entrySources))} onCopy={setText} />
        <VariableGroup title={t("Built-in variables")} items={matchItems(builtinItems)} onCopy={setText} />
      </div>
      <section className="space-y-1.5 rounded-md border bg-muted/30 p-3">
        <p className="text-xs font-medium text-muted-foreground">{t("Available syntax")}</p>
        <p className="text-xs text-muted-foreground">
          <code className="rounded bg-background px-1">{t("{{ <path> | filter | ... | default: setting.value }}")}</code> {t("— chain any of the filters below after the path, and always end with the required")}<code className="rounded bg-background px-1">{t("default: setting.value")}</code> {t("fallback.")}</p>
        <ul className="grid grid-cols-1 gap-0.5 text-xs text-muted-foreground sm:grid-cols-2">
          {SETTING_BINDING_FILTERS.map((filter) => (
            <li key={filter.name}><code className="rounded bg-background px-1">{t(filter.usage)}</code></li>
          ))}
        </ul>
      </section>
    </PageDialog>
  );
}
