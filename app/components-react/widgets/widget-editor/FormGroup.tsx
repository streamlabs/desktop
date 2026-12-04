import React, { ReactNode } from 'react';
import { Input, Tooltip } from 'antd';
import {
  AnimationInput,
  CheckboxInput,
  FontFamilyInput,
  ListInput,
  NumberInput,
  TextInput,
} from '../../shared/inputs';
import { $t } from '../../../services/i18n';
import { ColorInput, SliderInput } from './inputs';
import { MediaGalleryInput, ToggleInput } from './MediaGalleryInput';
import styles from './WidgetEditor.m.less';

export interface IFormInputMetadata {
  type?: string;
  name?: string;
  title?: string;
  tooltip?: string;
  description?: string;
  disabled?: boolean;
  min?: number;
  max?: number;
  interval?: number;
  isInteger?: boolean;
  placeholder?: string;
  options?: { title: string; value: any }[];
  data?: string[];
  indexModifier?: number;
  [key: string]: any;
}

interface IFormGroupProps {
  metadata?: IFormInputMetadata;
  value?: any;
  onChange?: (value: any) => unknown;
  /** Rendered after the input, like the default slot of VFormGroup */
  children?: ReactNode;
}

/**
 * Port of the Vue `VFormGroup`: a title row (label + tooltip icon) above the input,
 * the input rendered by the metadata `type`, and a description whisper below.
 */
export function VFormGroup(p: IFormGroupProps) {
  const options = p.metadata || {};
  return (
    <div className={styles.formGroup} data-name={options.name}>
      <div className={styles.formGroupTitle}>
        <label>{options.title || ' '}</label>
        {options.tooltip && (
          <div className={styles.formGroupTooltip}>
            <Tooltip title={<div style={{ whiteSpace: 'pre-line' }}>{options.tooltip}</div>}>
              <i className="icon-question icon-btn" />
            </Tooltip>
          </div>
        )}
      </div>
      <div>
        {options.type && (
          <FormInput metadata={options} value={p.value} onChange={p.onChange || (() => {})} />
        )}
        {!options.type && <div className={styles.formGroupSlots}>{p.children}</div>}
        <div className={styles.inputFooter}>
          {options.description && <div className={styles.whisper}>{options.description}</div>}
        </div>
      </div>
    </div>
  );
}

/**
 * Port of the Vue `HFormGroup`: label on the left, input (and tooltip icon) on the right
 */
export function HFormGroup(p: IFormGroupProps) {
  const options = p.metadata || {};
  return (
    <div className={styles.hFormGroup} data-name={options.name}>
      <div>
        <label>{options.title}</label>
      </div>
      <div className={styles.hFormGroupBody}>
        <div className={styles.hFormGroupContainer}>
          {options.type ? (
            <FormInput metadata={options} value={p.value} onChange={p.onChange || (() => {})} />
          ) : (
            <div>{p.children}</div>
          )}
          {options.tooltip && (
            <div className={styles.formGroupTooltip}>
              <Tooltip title={options.tooltip}>
                <i className="icon-question icon-btn" />
              </Tooltip>
            </div>
          )}
        </div>
        {options.description && (
          <div className={styles.inputFooter}>
            <div className={styles.whisper}>{options.description}</div>
          </div>
        )}
      </div>
    </div>
  );
}

const FREQUENCY_OPTIONS = () => [
  { label: $t('Very Rarely'), value: '1' },
  { label: $t('Rarely'), value: '2' },
  { label: $t('As Default'), value: '3' },
  { label: $t('Frequently'), value: '4' },
  { label: $t('Very Frequently'), value: '5' },
];

const SPAM_SECURITY_LABELS = () => [
  $t('Off'),
  $t('Low'),
  $t('Medium'),
  $t('High'),
  $t('Very High'),
];

/**
 * Renders the input for a metadata type (port of the Vue `FormInput` dispatcher)
 */
export function FormInput(p: {
  metadata: IFormInputMetadata;
  value: any;
  onChange: (value: any) => unknown;
}) {
  const m = p.metadata;
  const common = { nowrap: true, disabled: m.disabled, name: m.name };

  switch (m.type) {
    case 'toggle':
      return (
        <ToggleInput name={m.name} disabled={m.disabled} value={!!p.value} onChange={p.onChange} />
      );

    case 'bool':
      // the title is rendered by the form group, the checkbox has an empty label
      return <CheckboxInput {...common} value={!!p.value} label={' '} onChange={p.onChange} />;

    case 'number':
      return (
        <WidgetNumberInput
          value={p.value}
          isInteger={m.isInteger}
          min={m.min}
          max={m.max}
          placeholder={m.placeholder}
          disabled={m.disabled}
          onChange={p.onChange}
        />
      );

    case 'text':
      return (
        <TextInput
          {...common}
          // production emits on every keystroke (the settings save is debounced), not on blur
          uncontrolled={false}
          value={p.value}
          placeholder={m.placeholder}
          onChange={p.onChange}
        />
      );

    case 'textArea':
      return (
        <div className={styles.textArea} data-role="input" data-type="textArea" data-name={m.name}>
          <Input.TextArea
            value={p.value}
            placeholder={m.placeholder}
            disabled={m.disabled}
            rows={2}
            onChange={e => p.onChange(e.target.value)}
          />
        </div>
      );

    case 'fontSize': {
      // production FontSize: slider 8..144, the value is stored as a string
      const min = m.min ?? 8;
      const max = m.max ?? 144;
      return (
        <SliderInput
          name={m.name}
          disabled={m.disabled}
          value={p.value == null ? min : parseInt(p.value, 10)}
          min={min}
          max={max}
          step={1}
          onChange={(v: number) => p.onChange(v.toString())}
        />
      );
    }

    case 'animation':
      return <AnimationInput {...common} filter={m.filter} value={p.value} onChange={p.onChange} />;

    case 'sectionedMultiselect':
      return (
        <ListInput
          {...common}
          value={p.value}
          options={(m.options || []).map((group: any) => ({
            label: group.label,
            options: group.options,
          }))}
          onChange={p.onChange}
        />
      );

    case 'frequency':
      return (
        <ListInput
          {...common}
          value={p.value}
          options={FREQUENCY_OPTIONS()}
          onChange={p.onChange}
        />
      );

    case 'slider': {
      // defaults of the Vue SliderInput
      const min = m.min ?? 0;
      const max = m.max ?? 100;
      return (
        <SliderInput
          name={m.name}
          disabled={m.disabled}
          value={p.value == null ? min : Number(p.value)}
          min={min}
          max={max}
          step={m.interval || 1}
          onChange={p.onChange}
        />
      );
    }

    case 'spamSecurity': {
      const labels: string[] = m.data || SPAM_SECURITY_LABELS();
      const idxMod = m.indexModifier || 0;
      return (
        <SliderInput
          name={m.name}
          disabled={m.disabled}
          value={Number(p.value ?? idxMod) - idxMod}
          min={0}
          max={labels.length - 1}
          step={1}
          labels={labels}
          onChange={(i: number) => p.onChange(i + idxMod)}
        />
      );
    }

    case 'color':
      return (
        <ColorInput name={m.name} disabled={m.disabled} value={p.value} onChange={p.onChange} />
      );

    case 'fontFamily':
      // production: a compact dropdown (the other lists are full width)
      return (
        <div className={styles.fontFamily}>
          <FontFamilyInput {...common} value={p.value} onChange={p.onChange} />
        </div>
      );

    case 'list':
      return (
        <ListInput
          {...common}
          value={p.value}
          options={(m.options || []).map(o => ({ label: o.title, value: o.value }))}
          onChange={p.onChange}
        />
      );

    case 'mediaGallery':
      return (
        <MediaGalleryInput
          name={m.name}
          kind="image"
          filter={m.filter}
          clearImage={m.clearImage}
          value={p.value}
          onChange={p.onChange}
        />
      );

    case 'sound':
      return <MediaGalleryInput name={m.name} kind="sound" value={p.value} onChange={p.onChange} />;

    default:
      console.warn('FormInput: unsupported input type', m.type);
      return null;
  }
}

/**
 * Port of the Vue `NumberInput` as used by the widget editor forms:
 * commits on input (not on blur), `isInteger` rounds the value
 */
export function WidgetNumberInput(p: {
  value: number;
  isInteger?: boolean;
  min?: number;
  max?: number;
  placeholder?: string;
  disabled?: boolean;
  onChange: (value: number) => unknown;
}) {
  return (
    <NumberInput
      nowrap
      value={p.value}
      min={p.min}
      max={p.max}
      placeholder={p.placeholder}
      disabled={p.disabled}
      uncontrolled={false}
      onChange={(val: number) => {
        if (val == null || isNaN(Number(val))) return;
        p.onChange(p.isInteger ? Math.round(Number(val)) : Number(val));
      }}
    />
  );
}
