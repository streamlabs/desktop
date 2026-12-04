import React, { useEffect, useRef, useState } from 'react';
import { Input, Popover, Slider } from 'antd';
import cx from 'classnames';
import { HexColorPicker } from 'react-colorful';
import { Services } from '../../service-provider';
import { $t } from '../../../services/i18n';
import { loadColorPicker } from '../../../util/slow-imports';
import { getOS, OS } from '../../../util/operating-systems';
import styles from './WidgetEditor.m.less';

/**
 * Port of the production color input: hex text field with the eyedropper and the
 * color swatch inside it on the right; the swatch opens the color picker
 */
export function ColorInput(p: {
  name?: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => unknown;
}) {
  const [text, setText] = useState(p.value || '');
  useEffect(() => setText(p.value || ''), [p.value]);

  function onTextChange(value: string) {
    setText(value);
    if (/^#(?:[0-9a-fA-F]{3}){1,2}$/.test(value)) p.onChange(value.toUpperCase());
  }

  async function eyedrop(e: React.MouseEvent) {
    e.stopPropagation();
    const colorPicker = (await loadColorPicker()).default;
    Services.UsageStatisticsService.actions.recordFeatureUsage('screenColorPicker');
    colorPicker.startColorPicker(
      (data: { event: string; hex: string }) => {
        if (data.event === 'mouseClick') p.onChange(`#${data.hex}`.toUpperCase());
      },
      () => {},
      { onMouseMoveEnabled: true, showPreview: true, showText: false, previewSize: 35 },
    );
  }

  return (
    <div
      className={styles.colorInput}
      data-role="input"
      data-type="color"
      data-name={p.name}
      data-value={p.value}
    >
      <Input
        value={text}
        disabled={p.disabled}
        onChange={e => onTextChange(e.target.value)}
        onBlur={() => setText(p.value || '')}
        suffix={
          <>
            {getOS() === OS.Windows && (
              <i className="fas fa-eye-dropper" title={$t('Pick Screen Color')} onClick={eyedrop} />
            )}
            <Popover
              trigger="click"
              placement="bottomRight"
              content={
                <HexColorPicker
                  color={p.value}
                  onChange={(color: string) => p.onChange(color.toUpperCase())}
                />
              }
            >
              <span className={styles.colorSwatch} style={{ backgroundColor: p.value }} />
            </Popover>
          </>
        }
      />
    </div>
  );
}

/**
 * Port of the production slider: full width rail, pill handle and the current value
 * (or the step label) printed below the handle
 */
export function SliderInput(p: {
  name?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  /** text labels of the steps, e.g. Spam Security */
  labels?: string[];
  onChange: (value: number) => unknown;
}) {
  const [localValue, setLocalValue] = useState(p.value);
  useEffect(() => setLocalValue(p.value), [p.value]);

  // the Vue slider emits while dragging; debounce like the widget form saves do
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  // like the Vue slider, emit only on user input (antd may call onChange while normalizing)
  const userInteracted = useRef(false);

  function onChange(value: number) {
    if (!userInteracted.current || value === p.value) return;
    setLocalValue(value);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      p.onChange(value);
    }, 100);
  }

  const range = p.max - p.min || 1;
  const percent = ((localValue - p.min) / range) * 100;
  const valueLabel = p.labels ? p.labels[localValue] : localValue;

  return (
    <div
      // sliders with named steps show a filled (teal) track in production
      className={cx(styles.slider, { [styles.sliderFilled]: !!p.labels })}
      data-role="input"
      data-type="slider"
      data-name={p.name}
      data-value={localValue}
      onMouseDown={() => (userInteracted.current = true)}
      onKeyDown={() => (userInteracted.current = true)}
    >
      <Slider
        value={localValue}
        min={p.min}
        max={p.max}
        step={p.step || 1}
        disabled={p.disabled}
        tooltipVisible={false}
        onChange={onChange}
      />
      <div className={styles.sliderValue}>
        <span style={{ left: `${percent}%` }}>{valueLabel}</span>
      </div>
    </div>
  );
}
