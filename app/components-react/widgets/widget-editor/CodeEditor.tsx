import React, { useEffect, useMemo, useRef, useState } from 'react';
import cloneDeep from 'lodash/cloneDeep';
import debounce from 'lodash/debounce';
import { Tooltip } from 'antd';
import { CodeInput } from '../../shared/inputs';
import Scrollable from '../../shared/Scrollable';
import { $t } from '../../../services/i18n';
import { IWidgetData, WidgetSettingsService } from '../../../services/widgets';
import { showWidgetToast } from './useWidgetSettings';
import styles from './WidgetEditor.m.less';

export interface ICodeEditorProps {
  wData: IWidgetData;
  service: WidgetSettingsService<any>;
  selectedId?: string | null;
  selectedAlert?: string | null;
  className?: string;
}

export function findVariation(
  wData: IWidgetData,
  selectedAlert?: string | null,
  selectedId?: string | null,
) {
  if (!selectedAlert || !selectedId) return;
  const alert = (wData.settings as any)[selectedAlert];
  return alert?.variations?.find((variation: { id: string }) => variation.id === selectedId);
}

/**
 * Port of `CodeEditor.vue`: one HTML/CSS/JS editor saved with a 2s debounce
 */
export function CodeEditor(p: ICodeEditorProps & { type: 'html' | 'css' | 'js' }) {
  const alertBoxValue = `custom${p.type.charAt(0).toUpperCase()}${p.type.slice(1)}`;
  const variation = findVariation(p.wData, p.selectedAlert, p.selectedId);

  const [editorInputValue, setEditorInputValue] = useState<string>(
    () => (p.wData.settings as any)[`custom_${p.type}`] || variation?.settings[alertBoxValue],
  );

  // the latest values for the debounced save
  const latest = useRef({ props: p, editorInputValue, serverInputValue: editorInputValue });
  latest.current.props = p;
  latest.current.editorInputValue = editorInputValue;
  const isLoadingRef = useRef(false);

  async function save() {
    const { props, editorInputValue: value, serverInputValue } = latest.current;
    const hasChanges = serverInputValue !== value;
    if (!hasChanges || isLoadingRef.current) return;
    isLoadingRef.current = true;
    const newData = cloneDeep(props.wData);
    const newVariation = findVariation(newData, props.selectedAlert, props.selectedId);
    if (newVariation) {
      newVariation.settings[alertBoxValue] = value;
    } else {
      (newData.settings as any)[`custom_${props.type}`] = value;
    }
    try {
      await props.service.actions.return.saveSettings(newData.settings);
    } catch (e: unknown) {
      showWidgetToast($t('Save failed, something went wrong.'));
      isLoadingRef.current = false;
      return;
    }
    latest.current.serverInputValue = value;
    isLoadingRef.current = false;
  }

  const debouncedSave = useMemo(() => debounce(save, 2000), []);

  // save on destroy, like the Vue component
  useEffect(
    () => () => {
      debouncedSave.flush();
    },
    [],
  );

  function onInput(value: string) {
    setEditorInputValue(value);
    latest.current.editorInputValue = value;
    debouncedSave();
  }

  function restoreDefaults() {
    if (p.wData.custom_defaults) {
      setEditorInputValue((p.wData.custom_defaults as any)[p.type]);
    } else {
      showWidgetToast($t('This widget does not have defaults.'));
    }
  }

  const isEnabled = p.wData.settings.custom_enabled || variation?.settings.customHtmlEnabled;

  return (
    <div className={p.className}>
      <div className={styles.codeEditorToolbar}>
        <Tooltip title={$t('Restore Defaults')}>
          <i className="icon-reset" onClick={restoreDefaults} />
        </Tooltip>
      </div>
      {isEnabled && (
        <Scrollable className={styles.codeInput}>
          <CodeInput
            nowrap
            lang={p.type}
            height="100%"
            value={editorInputValue}
            onChange={onInput}
          />
        </Scrollable>
      )}
    </div>
  );
}
