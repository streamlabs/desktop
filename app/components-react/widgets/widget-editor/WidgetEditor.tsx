import React, { ReactNode, useEffect, useRef, useState } from 'react';
import cx from 'classnames';
import * as remote from '@electron/remote';
import { Services } from '../../service-provider';
import { ObsForm } from '../../obs/ObsForm';
import Display from '../../shared/Display';
import Scrollable from '../../shared/Scrollable';
import TestWidgets from '../../root/TestWidgets';
import Form from '../../shared/inputs/Form';
import { $t } from '../../../services/i18n';
import { TObsFormData } from '../../../services/sources/obs-properties';
import { ERenderingMode } from '../../../../obs-api';
import { getOS, OS } from '../../../util/operating-systems';
import { CodeEditor } from './CodeEditor';
import { CustomFieldsEditor } from './CustomFieldsEditor';
import { ToggleInput } from './MediaGalleryInput';
import { TWidgetSettings } from './useWidgetSettings';
import styles from './WidgetEditor.m.less';

export interface INavItem {
  value: string;
  label: string;
}

interface IWidgetEditorProps {
  sourceId: string;
  settings: TWidgetSettings;
  /** Navigation items of the "Sources and Settings" section */
  navItems: INavItem[];
  /** Contents of "Selected Properties" by nav item (`<value>-properties` slots in Vue) */
  properties: Dictionary<ReactNode>;
  /** Additional sections at the top of the right panel */
  slots?: (INavItem & { content: ReactNode })[];
  isAlertBox?: boolean;
  selectedId?: string | null;
  selectedAlert?: string | null;
  leftbar?: ReactNode;
  onSwitchToNewAlertboxUI?: () => unknown;
}

interface ITab {
  value: string;
  name: string;
}

/**
 * Port of the Vue `Tabs` with `hideContent`
 */
function Tabs(p: {
  tabs: ITab[];
  value: string;
  className?: string;
  onChange: (value: string) => unknown;
}) {
  return (
    <div className="tabs__container" style={{ width: '100%' }}>
      <div className={cx(styles.tabs, p.className)}>
        {p.tabs.map(tab => (
          <button
            key={tab.value}
            className={cx('tab-button', { active: tab.value === p.value })}
            onClick={() => p.onChange(tab.value)}
          >
            {tab.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * React port of the production widget editor (`WidgetEditor.vue` inside `ModalLayout.vue`).
 * Used by the widget settings windows (Media Share, Poll, Chat Highlight, legacy AlertBox).
 */
export function WidgetEditor(p: IWidgetEditorProps) {
  const { SourcesService, WindowsService, ProjectorService } = Services;
  const s = p.settings;
  const { wData, apiSettings } = s;

  const [properties, setProperties] = useState<TObsFormData>(
    () => SourcesService.views.getSource(p.sourceId)?.getPropertiesFormData() || [],
  );
  const [currentTopTab, setCurrentTopTab] = useState('editor');
  const [currentCodeTab, setCurrentCodeTab] = useState('HTML');
  const [currentSetting, setCurrentSetting] = useState(p.navItems[0].value);
  const [animating, setAnimating] = useState(false);
  const [canShowEditor, setCanShowEditor] = useState(false);
  const animationTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (animationTimer.current !== null) window.clearTimeout(animationTimer.current);
    },
    [],
  );

  // autoselect the first setting when the selected alert changes
  useEffect(() => {
    setCurrentSetting(p.navItems[0].value);
  }, [p.selectedAlert]);

  const selectedVariation =
    wData && p.selectedAlert && p.selectedId && p.selectedAlert !== 'general'
      ? (wData.settings as any)[p.selectedAlert]?.variations?.find(
          (variation: { id: string }) => variation.id === p.selectedId,
        )
      : undefined;

  const customCodeIsEnabled = selectedVariation
    ? !!selectedVariation.settings.customHtmlEnabled
    : !!wData?.settings.custom_enabled;

  const topTabs: ITab[] = [{ value: 'editor', name: $t('Widget Editor') }];
  if (p.selectedAlert !== 'general' && apiSettings?.customCodeAllowed) {
    topTabs.push({ value: 'code', name: $t('HTML CSS') });
  }

  const codeTabs: ITab[] = [
    { value: 'HTML', name: $t('HTML') },
    { value: 'CSS', name: $t('CSS') },
    { value: 'JS', name: $t('JS') },
  ];
  if (apiSettings?.customFieldsAllowed) {
    codeTabs.push({ value: 'customFields', name: $t('Custom Fields') });
  }

  const topProperties = properties.slice(1, 4);
  const sourceProperties = properties.slice(4);

  function onPropsInputHandler(formData: TObsFormData, changedIndex: number) {
    const source = SourcesService.views.getSource(p.sourceId);
    if (!source) return;
    source.setPropertiesFormData([formData[changedIndex]]);
    setProperties(source.getPropertiesFormData());
  }

  function updateTopTab(value: string) {
    if (value === currentTopTab) return;
    setAnimating(true);
    setCurrentTopTab(value);
    // Animation takes 600ms to complete before we can re-render the OBS display
    animationTimer.current = window.setTimeout(() => {
      animationTimer.current = null;
      setAnimating(false);
      setCanShowEditor(true);
    }, 600);
  }

  function toggleCustomCode(enabled: boolean) {
    if (!wData) return;
    s.service.actions.toggleCustomCode(enabled, wData.settings, selectedVariation);
  }

  function createProjector() {
    if (!s.previewSourceId) return;
    ProjectorService.actions.createProjector(ERenderingMode.OBS_MAIN_RENDERING, s.previewSourceId);
  }

  function openWebSettings() {
    if (apiSettings) remote.shell.openExternal(apiSettings.webSettingsUrl);
    WindowsService.actions.closeChildWindow();
  }

  function close() {
    WindowsService.actions.closeChildWindow();
  }

  function renderFailed() {
    return (
      <div>
        <div>{$t('Failed to load settings')}</div>
        <button
          className={cx('button button--warn', styles.retryButton)}
          onClick={s.retryDataFetch}
        >
          {$t('Retry')}
        </button>
      </div>
    );
  }

  const codeEditorProps = {
    wData: wData!,
    service: s.service,
    selectedId: p.selectedId,
    selectedAlert: p.selectedAlert,
    className: styles.codeTab,
  };

  if (!s.previewSourceId) return null;

  return (
    <div className={cx(styles.modalLayout, { [styles.modalLayoutMac]: getOS() === OS.Mac })}>
      <div className={styles.modalLayoutContent}>
        <div className={styles.container}>
          {properties.length > 0 && (
            <div className={styles.topSettings} data-testid="widget-editor-top-settings">
              <ObsForm value={topProperties} onChange={onPropsInputHandler} layout="vertical" />

              {p.isAlertBox && (
                <div className={cx('ant-alert ant-alert-info', styles.alert)} role="alert">
                  <div className="ant-alert-content">
                    <div
                      className="ant-alert-message"
                      style={{ cursor: 'pointer' }}
                      onClick={p.onSwitchToNewAlertboxUI}
                    >
                      {$t('Try the new simplified AlertBox settings')}
                    </div>
                  </div>
                </div>
              )}
              {apiSettings?.testers && (
                <div className={cx('button button--action', styles.testButton)}>
                  <TestWidgets />
                </div>
              )}
            </div>
          )}

          <div className={styles.windowContainer}>
            <div className={cx(styles.editorTabs, { [styles.pushed]: p.isAlertBox })}>
              {s.isSaving && <i className={cx('fa fa-spinner fa-pulse', styles.savingIndicator)} />}
              <Tabs
                className={styles.topTabs}
                tabs={topTabs}
                value={currentTopTab}
                onChange={updateTopTab}
              />
              {s.loaded && (
                <div
                  className={cx(styles.customCode, { [styles.hidden]: currentTopTab !== 'code' })}
                >
                  <ToggleInput value={customCodeIsEnabled} onChange={toggleCustomCode} />
                  <span>{$t('Enable Custom Code')}</span>
                </div>
              )}
              {topTabs.length > 1 && (
                <div
                  className={cx(styles.customCodeAlert, { [styles.active]: customCodeIsEnabled })}
                />
              )}
            </div>

            <div
              className={cx(styles.contentContainer, {
                [styles.vertical]: currentTopTab === 'code',
                [styles.hasLeftbar]: p.isAlertBox,
              })}
            >
              <div className={styles.display}>
                {!animating && (
                  <Display sourceId={s.previewSourceId} clickHandler={createProjector} />
                )}
              </div>
              <div className={styles.sidebar}>
                {p.slots?.map(slot => (
                  <div className={styles.subsection} key={slot.value}>
                    <h2 className={styles.subsectionTitle}>{slot.label}</h2>
                    <div className={cx(styles.subsectionContent, styles.custom)}>
                      <Form layout="vertical">{slot.content}</Form>
                    </div>
                  </div>
                ))}
                <div className={styles.subsection}>
                  <h2 className={styles.subsectionTitle}>{$t('Sources and Settings')}</h2>
                  <ul className={styles.navList}>
                    {p.navItems.map(setting => (
                      <li
                        key={setting.value}
                        className={cx(styles.settingsTitle, {
                          [styles.active]: currentSetting === setting.value,
                        })}
                        onClick={() => setCurrentSetting(setting.value)}
                      >
                        {setting.label}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className={styles.subsection}>
                  <h2 className={styles.subsectionTitle}>{$t('Selected Properties')}</h2>
                  {currentSetting !== 'source' && (
                    <Scrollable className={styles.subsectionContent}>
                      {s.loadingFailed ? (
                        renderFailed()
                      ) : (
                        <Form layout="vertical">{p.properties[currentSetting]}</Form>
                      )}
                    </Scrollable>
                  )}
                  {currentSetting === 'source' && (
                    <Scrollable className={styles.subsectionContent}>
                      <div className={styles.sourceForm}>
                        <ObsForm
                          value={sourceProperties}
                          onChange={onPropsInputHandler}
                          layout="horizontal"
                        />
                      </div>
                    </Scrollable>
                  )}
                </div>
              </div>

              {s.loaded && customCodeIsEnabled && !s.loadingFailed && (
                <div className={styles.codeEditor}>
                  <Tabs tabs={codeTabs} value={currentCodeTab} onChange={setCurrentCodeTab} />
                  {canShowEditor && apiSettings?.customCodeAllowed && currentCodeTab === 'HTML' && (
                    <CodeEditor key="html" type="html" {...codeEditorProps} />
                  )}
                  {canShowEditor && apiSettings?.customCodeAllowed && currentCodeTab === 'CSS' && (
                    <CodeEditor key="css" type="css" {...codeEditorProps} />
                  )}
                  {canShowEditor && apiSettings?.customCodeAllowed && currentCodeTab === 'JS' && (
                    <CodeEditor key="js" type="js" {...codeEditorProps} />
                  )}
                  {canShowEditor &&
                    apiSettings?.customFieldsAllowed &&
                    currentCodeTab === 'customFields' && (
                      <CustomFieldsEditor key="customFields" {...codeEditorProps} />
                    )}
                </div>
              )}
              {customCodeIsEnabled && s.loadingFailed && (
                <div style={{ padding: '8px' }}>{renderFailed()}</div>
              )}
            </div>

            {p.isAlertBox && <div className={styles.leftToolbar}>{p.leftbar}</div>}
          </div>
        </div>
      </div>

      <div className={styles.modalLayoutControls}>
        <div className={styles.widgetControls}>
          <div className={styles.widgetControlsExtra}>
            <button className="button button--trans button--ghost" onClick={openWebSettings}>
              <i className="icon-pop-out-2" /> {$t('Manage on Web')}
            </button>
          </div>
          <button className="button button--default" onClick={close}>
            {$t('Cancel')}
          </button>
          <button className="button button--action" onClick={close}>
            {$t('Done')}
          </button>
        </div>
      </div>
    </div>
  );
}
