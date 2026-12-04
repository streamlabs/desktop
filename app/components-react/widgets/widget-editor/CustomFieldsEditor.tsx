import React, { useEffect, useMemo, useRef, useState } from 'react';
import cloneDeep from 'lodash/cloneDeep';
import debounce from 'lodash/debounce';
import { Tooltip } from 'antd';
import * as remote from '@electron/remote';
import { CodeInput } from '../../shared/inputs';
import Form from '../../shared/inputs/Form';
import Scrollable from '../../shared/Scrollable';
import { $t } from '../../../services/i18n';
import { HFormGroup, IFormInputMetadata } from './FormGroup';
import { findVariation, ICodeEditorProps } from './CodeEditor';
import { showWidgetToast } from './useWidgetSettings';
import styles from './WidgetEditor.m.less';

type TCustomFieldType =
  | 'colorpicker'
  | 'slider'
  | 'textfield'
  | 'fontpicker'
  | 'dropdown'
  | 'image-input'
  | 'sound-input';

export interface ICustomField {
  label: string;
  type: TCustomFieldType;
  value: string | number | null;
  options?: Dictionary<string>;
  max?: number;
  min?: number;
  steps?: number;
}

const DEFAULT_CUSTOM_FIELDS: Dictionary<ICustomField> = {
  customField1: {
    label: 'Color Picker Example',
    type: 'colorpicker',
    value: '#000EF0',
  },
  customField2: {
    label: 'Slider Example',
    type: 'slider',
    value: 100,
    max: 200,
    min: 100,
    steps: 4,
  },
  customField3: {
    label: 'Textfield Example',
    type: 'textfield',
    value: 'Hi There',
  },
  customField4: {
    label: 'Font Picker Example',
    type: 'fontpicker',
    value: 'Open Sans',
  },
  customField5: {
    label: 'Dropdown Example',
    type: 'dropdown',
    options: {
      optionA: 'Option A',
      optionB: 'Option B',
      optionC: 'Option C',
    },
    value: 'optionB',
  },
  customField6: {
    label: 'Image Input Example',
    type: 'image-input',
    value: null,
  },
  customField7: {
    label: 'Sound Input Example',
    type: 'sound-input',
    value: null,
  },
};

function getFieldMetadata(field: ICustomField): IFormInputMetadata | null {
  switch (field.type) {
    case 'colorpicker':
      return { type: 'color', title: field.label };
    case 'slider':
      return {
        type: 'slider',
        title: field.label,
        max: field.max,
        min: field.min,
        interval: field.steps,
      };
    case 'textfield':
      return { type: 'text', title: field.label };
    case 'dropdown':
      return {
        type: 'list',
        title: field.label,
        options: Object.keys(field.options || {}).map(key => ({
          value: key,
          title: (field.options || {})[key],
        })),
      };
    case 'sound-input':
      return { type: 'sound', title: field.label };
    case 'image-input':
      return { type: 'mediaGallery', title: field.label };
    default:
      // e.g. "fontpicker" is not rendered in production
      return null;
  }
}

/**
 * Port of `CustomFieldsEditor.vue`
 */
export function CustomFieldsEditor(p: ICodeEditorProps) {
  const variation = findVariation(p.wData, p.selectedAlert, p.selectedId);
  const initialFields: Dictionary<ICustomField> | null = variation
    ? variation.settings.customJson
    : (p.wData.settings as any).custom_json;

  const [customFields, setCustomFieldsState] = useState<Dictionary<ICustomField> | null>(
    initialFields,
  );
  const [isEditMode, setIsEditMode] = useState(false);
  const [editorInputValue, setEditorInputValue] = useState<string>('');

  const latestProps = useRef(p);
  latestProps.current = p;
  const latestFields = useRef(customFields);

  async function save() {
    const props = latestProps.current;
    const newData = cloneDeep(props.wData);
    const newVariation = findVariation(newData, props.selectedAlert, props.selectedId);
    if (newVariation) {
      newVariation.settings.customJson = latestFields.current;
    } else {
      (newData.settings as any).custom_json = latestFields.current;
    }
    try {
      await props.service.actions.return.saveSettings(newData.settings);
    } catch (e: unknown) {
      showWidgetToast($t('Save failed, something went wrong.'));
    }
  }

  const debouncedSave = useMemo(() => debounce(save, 1000), []);
  useEffect(
    () => () => {
      debouncedSave.flush();
    },
    [],
  );

  // like the deep watcher on `customFields` in the Vue component
  function setCustomFields(fields: Dictionary<ICustomField> | null) {
    latestFields.current = fields;
    setCustomFieldsState(fields);
    debouncedSave();
  }

  function setFieldValue(fieldName: string, value: any) {
    if (!customFields) return;
    setCustomFields({ ...customFields, [fieldName]: { ...customFields[fieldName], value } });
  }

  function showJsonEditor() {
    setIsEditMode(true);
    setEditorInputValue(JSON.stringify(customFields, null, 2));
  }

  function closeJsonEditor(needSave = false) {
    if (!needSave) {
      setIsEditMode(false);
      return;
    }
    let newCustomFields: Dictionary<ICustomField>;
    try {
      newCustomFields = JSON.parse(editorInputValue);
    } catch (e: unknown) {
      remote.dialog.showErrorBox($t('Error'), $t('Invalid JSON'));
      return;
    }
    setCustomFields(newCustomFields);
    setIsEditMode(false);
  }

  function addDefaultFields() {
    setCustomFields(cloneDeep(DEFAULT_CUSTOM_FIELDS));
  }

  function removeFields() {
    setCustomFields(null);
    setIsEditMode(false);
  }

  const inputsData = customFields
    ? Object.keys(customFields)
        .map(fieldName => ({
          fieldName,
          value: customFields[fieldName].value,
          metadata: getFieldMetadata(customFields[fieldName]),
        }))
        .filter(data => data.metadata)
    : [];

  return (
    <div className={p.className}>
      <div className={styles.codeEditorToolbar}>
        {customFields && !isEditMode && (
          <Tooltip title={$t('Edit')}>
            <i className="icon-edit" onClick={showJsonEditor} />
          </Tooltip>
        )}
        {isEditMode && (
          <Tooltip title={$t('Save')}>
            <i className="icon-save" onClick={() => closeJsonEditor(true)} />
          </Tooltip>
        )}
        {isEditMode && (
          <Tooltip title={$t('Cancel')}>
            <i className="icon-close" onClick={() => closeJsonEditor()} />
          </Tooltip>
        )}
        {!customFields && (
          <Tooltip title={$t('Add Custom Fields')}>
            <i className="icon-add" onClick={addDefaultFields} />
          </Tooltip>
        )}
        {customFields && (
          <Tooltip title={$t('Remove Custom Fields')}>
            <i className="icon-trash" onClick={removeFields} />
          </Tooltip>
        )}
      </div>
      {customFields && isEditMode && (
        <div>
          <CodeInput nowrap lang="js" value={editorInputValue} onChange={setEditorInputValue} />
        </div>
      )}
      {customFields && !isEditMode && (
        <Scrollable className={styles.customFieldsContainer}>
          <Form layout="vertical">
            {inputsData.map(inputData => (
              <HFormGroup
                key={inputData.fieldName}
                metadata={inputData.metadata!}
                value={inputData.value}
                onChange={value => setFieldValue(inputData.fieldName, value)}
              />
            ))}
          </Form>
        </Scrollable>
      )}
      {!customFields && <div className={styles.customFieldsContainer}>{$t('No fields added')}</div>}
    </div>
  );
}
