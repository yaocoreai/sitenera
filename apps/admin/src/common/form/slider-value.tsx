import { t } from '@admin/common/i18n';

export const sliderValueInputClass =
  'w-16 shrink-0 px-2 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none';

export function SliderValueUnit({ unit }: { unit: string }) {
  const label = t(unit);
  return (
    <span className='max-w-16 truncate text-sm text-muted-foreground' title={label}>
      {label}
    </span>
  );
}
