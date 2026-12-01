import type { FieldValues } from 'react-hook-form';

import { useUiText } from '@admin/common/i18n';
import { getStringProp } from '@admin/common/form/form-control-utils';
import type { FormControlComponentProps } from '@admin/common/form/types';
import { cn } from '@admin/common/utils/style';

const headingClassNameMap = {
  sm: 'text-lg font-semibold tracking-tight',
  md: 'text-xl font-semibold tracking-tight',
  lg: 'text-2xl font-bold tracking-tight',
} as const;

export default function FormHeadingControl<TValues extends FieldValues>({
  fieldSchema,
}: FormControlComponentProps<TValues>) {
  const uiText = useUiText();
  const size = getStringProp(fieldSchema.props, 'size');
  const resolvedSize = size === 'sm' || size === 'lg' ? size : 'md';

  return (
    <div className='space-y-1'>
      {fieldSchema.label ? (
        <div className={cn(headingClassNameMap[resolvedSize])}>{typeof fieldSchema.label === 'string' ? uiText(fieldSchema.label) : fieldSchema.label}</div>
      ) : null}
      {fieldSchema.description ? (
        <p className='text-sm leading-6 text-muted-foreground'>{typeof fieldSchema.description === 'string' ? uiText(fieldSchema.description) : fieldSchema.description}</p>
      ) : null}
    </div>
  );
}
