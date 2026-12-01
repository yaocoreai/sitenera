import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { siteLocaleRouting, siteLocaleRoutings } from "@admin/features/cms/public";
import { SiteneraLogo } from "@admin/common/ui/sitenera-logo";

import { AppForm } from '@admin/common/form/form';
import type { AppFormAction, FormFieldOption, FormFieldSchema } from '@admin/common/form/types';
import { useLocale } from '@admin/common/i18n';
import {
  currencySelectOptions,
  searchCurrencyOptions,
} from '@admin/common/utils/currencies';
import {
  languageSelectOptions,
  searchLanguageOptions,
} from '@admin/common/utils/languages';
import { installFormControls } from '../form-controls';
import { readInstallPrefill, type InstallPrefill } from '../lib/install-api';
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";

const hostPattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const localeCodePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const currencyCodePattern = /^[a-z]{3}$/i;

const installFormSchema = z.object({
  siteName: z.string().trim().min(1, msg('Enter a site name')).max(500, msg('Use at most 500 characters')),
  defaultLocale: z
    .string()
    .trim()
    .min(1, msg('Select a source locale'))
    .regex(localeCodePattern, msg('Select a source locale')),
  localeRouting: z.enum(siteLocaleRoutings),
  defaultCurrency: z
    .string()
    .trim()
    .regex(currencyCodePattern, msg('Select a default currency')),
  siteHost: z
    .string()
    .trim()
    .min(1, msg('Enter a domain'))
    .regex(hostPattern, msg('Enter a domain without a protocol or path')),
  account: z.string().trim().min(1, msg('Enter an administrator account')).max(64, msg('Use at most 64 characters')),
  name: z.string().trim().min(1, msg('Enter an administrator name')).max(128, msg('Use at most 128 characters')),
  password: z
    .string()
    .min(8, msg('The administrator password must contain at least 8 characters'))
    .max(256, msg('Use at most 256 characters'))
    .regex(/[A-Za-z]/, msg('Password must contain letters and numbers'))
    .regex(/\d/, msg('Password must contain letters and numbers')),
  email: z.string().trim().max(320, msg('Use at most 320 characters')),
});

type InstallFormValues = z.infer<typeof installFormSchema>;

const localeRoutingOptions = [
  { label: msg('Languages by path'), value: 'path' },
  { label: msg('Languages by domain'), value: 'host' },
] as const;

const siteFieldNames = [
  'siteName',
  'defaultLocale',
  'localeRouting',
  'defaultCurrency',
  'siteHost',
] as const;

const defaultValues: InstallFormValues = {
  siteName: '',
  defaultLocale: '',
  localeRouting: 'path',
  defaultCurrency: '',
  siteHost: '',
  account: '',
  name: '',
  password: '',
  email: '',
};

function hasText(value: string) {
  return value.trim().length > 0;
}

function isListedOption(options: readonly FormFieldOption[], value: string) {
  const needle = value.trim().toLowerCase();
  if (!needle) return false;
  return options.some((option) => option.value.toLowerCase() === needle);
}

function isSiteStepComplete(values: InstallFormValues) {
  return (
    hasText(values.siteName) &&
    values.siteName.trim().length <= 500 &&
    isListedOption(languageSelectOptions(), values.defaultLocale) &&
    localeCodePattern.test(values.defaultLocale.trim()) &&
    siteLocaleRouting(values.localeRouting) !== undefined &&
    isListedOption(currencySelectOptions(), values.defaultCurrency) &&
    currencyCodePattern.test(values.defaultCurrency.trim()) &&
    hostPattern.test(values.siteHost.trim())
  );
}

function isAccountStepComplete(values: InstallFormValues) {
  return (
    hasText(values.account) &&
    hasText(values.name) &&
    values.password.length >= 8 &&
    /[A-Za-z]/.test(values.password) &&
    /\d/.test(values.password) &&
    values.email.trim().length <= 320
  );
}

export function InstallForm() {
  const [prefill, setPrefill] = useState<InstallPrefill>({});
  useEffect(() => {
    let cancelled = false;
    void readInstallPrefill().then((next) => {
      if (!cancelled) setPrefill(next);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const locale = useLocale();
  const formDefaults = useMemo(() => ({ ...defaultValues, ...prefill }), [prefill]);
  const localeOptions = useMemo(() => searchLanguageOptions(""), []);
  const currencyOptions = useMemo(() => searchCurrencyOptions(""), [locale]);

  const fields = useMemo<FormFieldSchema<InstallFormValues>[]>(
    () => [
      {
        key: 'install-steps',
        type: 'step-group',
        defaultValue: 'site',
        options: [
          { label: 'Site', value: 'site' },
          { label: 'Account', value: 'account' },
          { label: msg('Install'), value: 'install', disabled: true },
        ],
      },
      {
        name: 'siteName',
        label: msg('Site name'),
        type: 'input',
        required: true,
        placeholder: msg('Enter a site name'),
        group: 'site',
      },
      {
        name: 'defaultLocale',
        label: 'Source locale',
        type: 'autocomplete',
        required: true,
        placeholder: msg('Search a source locale'),
        description: msg('Language used to write source content. Other supported locales are translated from it.'),
        options: [...localeOptions],
        props: { emitValueOnly: true },
        group: 'site',
      },
      {
        name: 'localeRouting',
        label: msg('Locale routing'),
        type: 'select',
        required: true,
        description: msg('Path routing publishes other languages at /locale on every domain. Domain routing assigns one language to each domain and ignores those prefixes.'),
        options: [...localeRoutingOptions],
        group: 'site',
      },
      {
        name: 'defaultCurrency',
        label: msg('Default currency'),
        type: 'autocomplete',
        required: true,
        placeholder: msg('Search a default currency'),
        options: [...currencyOptions],
        onSearch: async (query) => searchCurrencyOptions(query).filter((option) => currencyCodePattern.test(option.value)),
        props: { emitValueOnly: true },
        group: 'site',
      },
      {
        name: 'siteHost',
        label: 'Domain',
        type: 'input',
        required: true,
        placeholder: 'www.example.com',
        description: msg('Enter a domain without a protocol or path.'),
        group: 'site',
      },
      {
        name: 'account',
        label: msg('Administrator account'),
        type: 'input',
        required: true,
        placeholder: msg('Enter an administrator account'),
        group: 'account',
      },
      {
        name: 'password',
        label: msg('Administrator password'),
        type: 'password',
        required: true,
        placeholder: msg('Enter an administrator password'),
        description: msg('At least 8 characters, including letters and numbers.'),
        group: 'account',
      },
      {
        name: 'name',
        label: 'Name',
        type: 'input',
        required: true,
        placeholder: msg('Enter an administrator name'),
        group: 'account',
      },
      {
        name: 'email',
        label: 'Email',
        type: 'input',
        placeholder: msg('Enter an email address (optional)'),
        group: 'account',
      },
      {
        key: 'install-setup',
        type: 'install-setup',
        group: 'install',
      } as FormFieldSchema<InstallFormValues>,
    ],
    [currencyOptions, localeOptions],
  );


  const actions = useMemo<AppFormAction<InstallFormValues>[]>(

    () => [
      {
        key: 'continue',
        label: 'Continue',
        variant: 'default',
        className: 'w-full',
        group: 'site',
        disabled: ({ values }) => !isSiteStepComplete(values),
        onClick: async ({ form, setActiveGroup }) => {
          const valid = await form.trigger([...siteFieldNames]);
          if (valid) setActiveGroup('account');
        },
      },
      {
        key: 'back',
        label: 'Back',
        variant: 'outline',
        group: 'account',
        onClick: ({ setActiveGroup }) => {
          setActiveGroup('site');
        },
      },
      {
        key: 'install',
        label: msg('Install'),
        variant: 'default',
        group: 'account',
        disabled: ({ values }) => !isAccountStepComplete(values),
        onClick: async ({ validate, setActiveGroup }) => {
          const result = await validate();
          if (result.valid) setActiveGroup('install');
        },
      },
    ],
    [],
  );

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-col items-center gap-2'>
        <div className='flex size-10 items-center justify-center rounded-md bg-primary text-primary-foreground'>
          <SiteneraLogo className='size-6' />
        </div>
        <h1 className='text-2xl font-bold'>{t("Install Platform")}</h1>
        <p className='text-center text-sm text-muted-foreground'>
          {t("Create the default site, then the super administrator.")}</p>
      </div>
      <AppForm<InstallFormValues>
        schema={installFormSchema}
        defaultValues={formDefaults}
        fields={fields}
        controls={installFormControls.controls}
        layout={{ columns: 1, maxWidth: 'sm', align: 'center' }}
        actions={actions}
        onValidate={({ values }) => {
          if (!isListedOption(languageSelectOptions(), values.defaultLocale)) {
            return { path: 'defaultLocale', message: msg('Select a source locale') };
          }
          if (!isListedOption(currencySelectOptions(), values.defaultCurrency)) {
            return { path: 'defaultCurrency', message: msg('Select a default currency') };
          }
          return undefined;
        }}
      />
    </div>
  );
}
