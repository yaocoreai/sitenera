import type { FieldValues } from 'react-hook-form';

import type {
  BuiltinFormFieldType,
  FormControlComponent,
  FormControlRegistration,
  FormControlRegistry,
  FormFieldType,
} from '@admin/common/form/types';
import { defineAppFormRegistration } from '@admin/common/form/registry';
import FormCascaderControl from '@admin/common/form/cascader';
import FormCheckboxControl from '@admin/common/form/checkbox';
import FormColorPickerControl from '@admin/common/form/color-picker';
import { builtinAgentValues } from './agent-values';
import { codeAgentCodec } from './code/agent-codec';
import { richTextAgentCodec } from './richtext/agent-codec';
import { lazyFormControl } from '@admin/common/form/lazy-control';
import FormDatePickerControl from '@admin/common/form/date-picker';
import FormDateRangePickerControl from '@admin/common/form/date-range-picker';
import FormDateTimePickerControl from '@admin/common/form/datetime-picker';
import FormDateTimeRangePickerControl from '@admin/common/form/datetime-range-picker';
import FormTimePickerControl from '@admin/common/form/time-picker';
import FormTimeRangePickerControl from '@admin/common/form/time-range-picker';
import FormDividerControl from '@admin/common/form/divider';
import FormInputControl from '@admin/common/form/input';
import FormPasswordControl from '@admin/common/form/password';
import FormNumberControl from '@admin/common/form/number';
import FormNumberRangeControl from '@admin/common/form/number-range';
import FormRadioControl from '@admin/common/form/radio';
import FormSelectControl from '@admin/common/form/select';
import FormAutocompleteControl from '@admin/common/form/autocomplete';
import FormTreeSelectControl from '@admin/common/form/tree-select';
import FormSliderControl from '@admin/common/form/slider';
import FormSliderRangeControl from '@admin/common/form/slider-range';
import FormStepGroupControl from '@admin/common/form/step-group';
import FormSwitchControl from '@admin/common/form/switch';
import FormTagGroupControl from '@admin/common/form/tag-group';
import FormTabGroupControl from '@admin/common/form/tab-group';
import FormTextareaControl from '@admin/common/form/textarea';
import FormHeadingControl from '@admin/common/form/heading';
import FormHiddenControl from '@admin/common/form/hidden';
import FormAlertControl from '@admin/common/form/alert';
import FormDisplayControl from '@admin/common/form/display';
import FormUploadControl from '@admin/common/form/upload';
import FormObjectControl from '@admin/common/form/object';
import FormArrayControl from '@admin/common/form/array';
import FormTreeControl from '@admin/common/form/tree';

function registerValue(type: BuiltinFormFieldType, component: FormControlComponent, agentDescription?: string): FormControlRegistration {
  return { component, agentValue: builtinAgentValues[type] ?? (() => false), agentDescription };
}

export const builtinFormControls: Required<Pick<FormControlRegistry, BuiltinFormFieldType>> = {
  // Display controls.
  heading: registerValue('heading', FormHeadingControl),
  divider: registerValue('divider', FormDividerControl),
  alert: registerValue('alert', FormAlertControl),
  display: registerValue('display', FormDisplayControl),
  hidden: registerValue('hidden', FormHiddenControl),
  // Group controls.
  'tab-group': registerValue('tab-group', FormTabGroupControl, 'Select a visible tab with selectGroup.'),
  'tag-group': registerValue('tag-group', FormTagGroupControl, 'Select a visible tag with selectGroup.'),
  'step-group': registerValue('step-group', FormStepGroupControl, 'Step navigation is handled by the form interface.'),
  // Input controls.
  input: registerValue('input', FormInputControl),
  password: registerValue('password', FormPasswordControl),
  number: registerValue('number', FormNumberControl),
  'number-range': registerValue('number-range', FormNumberRangeControl),
  textarea: registerValue('textarea', FormTextareaControl),
  code: { ...registerValue('code', lazyFormControl(async () => (await import('@admin/common/form/code')).default)), agentCodec: codeAgentCodec },
  markdown: registerValue('markdown', lazyFormControl(async () => (await import('@admin/common/form/markdown')).default)),
  richtext: { component: lazyFormControl(async () => (await import('@admin/common/form/richtext/index')).default), agentCodec: richTextAgentCodec },
  tiptap: {
    component: lazyFormControl(async () => (await import('@admin/common/form/tiptap')).default),
    agentCodec: {
      format: 'html',
      description: 'Stored HTML source. Use the editor to make changes.',
      async read(value) { return typeof value === 'string' ? value : ''; },
    },
  },
  select: registerValue('select', FormSelectControl),
  autocomplete: registerValue('autocomplete', FormAutocompleteControl, 'Local options accept option IDs. Use the selector for remote results.'),
  cascader: registerValue('cascader', FormCascaderControl),
  'tree-select': registerValue('tree-select', FormTreeSelectControl, 'Local options accept node IDs. Use the selector for remote results.'),
  radio: registerValue('radio', FormRadioControl),
  slider: registerValue('slider', FormSliderControl),
  'slider-range': registerValue('slider-range', FormSliderRangeControl),
  switch: registerValue('switch', FormSwitchControl),
  checkbox: registerValue('checkbox', FormCheckboxControl),
  upload: registerValue('upload', FormUploadControl, 'Browser File objects. Upload new files using the upload control.'),
  object: registerValue('object', FormObjectControl, 'Stored object. Use nested draft paths or open its editor.'),
  array: registerValue('array', FormArrayControl, 'Stored array. Use nested draft paths or open an item editor.'),
  tree: registerValue('tree', FormTreeControl, 'Stored tree. Descendant draft paths include children.'),
  'date-picker': registerValue('date-picker', FormDatePickerControl),
  'date-range-picker': registerValue('date-range-picker', FormDateRangePickerControl),
  'datetime-picker': registerValue('datetime-picker', FormDateTimePickerControl),
  'datetime-range-picker': registerValue('datetime-range-picker', FormDateTimeRangePickerControl),
  'time-picker': registerValue('time-picker', FormTimePickerControl),
  'time-range-picker': registerValue('time-range-picker', FormTimeRangePickerControl),
  'color-picker': registerValue('color-picker', FormColorPickerControl),
};

export const builtinFormType = defineAppFormRegistration({
  key: "builtin",
  controls: builtinFormControls,
});

export function getFormControlComponent<TValues extends FieldValues>(
  type: FormFieldType,
  controls?: FormControlRegistry<TValues>,
) {
  const control = controls?.[type];
  if (control) return control;
  throw new Error(`Unregistered form control type: ${type}`);
}
