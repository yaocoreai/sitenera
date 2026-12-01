import { 
  CheckCircle, 
  CircleAlert, 
  Info, 
  TriangleAlert,
  Bell,
  Lightbulb,
  ShieldAlert,
  type LucideIcon 
} from 'lucide-react';
import type { FieldValues } from 'react-hook-form';

import { Alert, AlertDescription, AlertTitle } from '@admin/common/ui/alert';
import { getStringProp } from '@admin/common/form/form-control-utils';
import type { FormControlComponentProps } from '@admin/common/form/types';
import { useUiText } from '@admin/common/i18n';

const variantIconMap: Record<string, LucideIcon> = {
  info: Info,
  warning: TriangleAlert,
  success: CheckCircle,
  destructive: CircleAlert,
  error: CircleAlert,
  hint: Lightbulb,
  notice: Bell,
  security: ShieldAlert,
};

export default function FormAlertControl<TValues extends FieldValues>({
  fieldSchema,
}: FormControlComponentProps<TValues>) {
  const uiText = useUiText();
  const variant = (getStringProp(fieldSchema.props, 'variant') || 'default') as 'default' | 'destructive' | 'success' | 'warning' | 'info';
  const showIcon = fieldSchema.props?.icon !== false;
  
  // Center icons and text vertically by default.
  const layout = (getStringProp(fieldSchema.props, 'layout') || 'center') as 'default' | 'center';
    
  // Prefer a component supplied through props.icon, otherwise use the variant icon.
  const CustomIcon = typeof fieldSchema.props?.icon === 'function' 
    ? (fieldSchema.props.icon as LucideIcon) 
    : null;
    
  const Icon = CustomIcon || (showIcon ? variantIconMap[variant] : null);

  return (
    <Alert variant={variant} layout={layout}>
      {Icon && <Icon className="h-4 w-4" />}
      {fieldSchema.label && <AlertTitle>{uiText(fieldSchema.label)}</AlertTitle>}
      {fieldSchema.description && (
        <AlertDescription>{uiText(fieldSchema.description)}</AlertDescription>
      )}
    </Alert>
  );
}
