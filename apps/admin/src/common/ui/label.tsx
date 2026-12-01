import * as React from 'react';
import * as LabelPrimitive from '@radix-ui/react-label';

import { useUiNode } from '@admin/common/i18n';
import { cn } from '@admin/common/utils/style';

function Label({
  className,
  children,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot='label'
      className={cn(
        'text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
        className,
      )}
      {...props}
    >
      {useUiNode(children)}
    </LabelPrimitive.Root>
  );
}

export { Label };
