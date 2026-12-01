import { useMemo } from 'react';

import { requestAppForm } from '@admin/common/form/app-form-load';
import { useAppFormPublication } from '@admin/common/form/registry-context';

import type { CmsFormTypeRegistry } from './cms-form-types';
import { publishedAppForm } from './published-app-form';

export function useCmsFormTypeRegistry(): CmsFormTypeRegistry {
  requestAppForm();
  const { ready } = useAppFormPublication();
  return useMemo(() => ({ mappers: ready ? publishedAppForm().mappers : {} }), [ready]);
}
