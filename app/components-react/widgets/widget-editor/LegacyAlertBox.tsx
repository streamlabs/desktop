import React, { useEffect, useMemo, useRef, useState } from 'react';
import cx from 'classnames';
import { Services } from '../../service-provider';
import { useChildWindowParams } from '../../hooks';
import { $t } from '../../../services/i18n';
import { IAlertBoxData } from '../../../services/widgets/settings/alert-box';
import { IAlertBoxVariation } from '../../../services/widgets/settings/alert-box/alert-box-api';
import {
  alertNameMap,
  API_NAME_MAP,
  newVariation,
} from '../../../services/widgets/settings/alert-box/alert-box-data';
import { VFormGroup } from './FormGroup';
import { AlertLayoutPicker, ToggleInput } from './MediaGalleryInput';
import { WidgetEditor } from './WidgetEditor';
import { useWidgetSettings } from './useWidgetSettings';
import styles from './LegacyAlertBox.m.less';

const triggerAmountMap: Dictionary<string> = {
  bits: 'bits_alert_min_amount',
  donations: 'donation_alert_min_amount',
  raids: 'raid_raider_minimum',
};

const HAS_ALERT_SETTINGS = ['donations', 'bits', 'effects', 'raids', 'stickers'];
const HAS_DONOR_MESSAGE = [
  'donations',
  'bits',
  'subs',
  'merch',
  'patreon',
  'extraLife',
  'donordrive',
  'justGiving',
  'tiltify',
  'treat',
  'stars',
];

/**
 * Port of `components/widgets/AlertBox.vue` (the legacy AlertBox editor, window name `AlertBox`).
 * Opened instead of the new AlertBox while `CustomizationService.legacyAlertbox` is on.
 */
export function LegacyAlertBox() {
  const { sourceId } = useChildWindowParams();
  const { CustomizationService, SourcesService } = Services;

  const [selectedAlert, setSelectedAlert] = useState('general');
  const [selectedId, setSelectedId] = useState('default');
  const [addAlertMenuOpen, setAddAlertMenuOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const nameInputs = useRef<Dictionary<HTMLInputElement | null>>({});

  // metadata depends on the selected alert, the TTS languages and the variation condition;
  // they are computed from the loaded data below, so keep them in state for the hook
  const [metadataArgs, setMetadataArgs] = useState<unknown[]>(['general', [], undefined]);

  const s = useWidgetSettings<IAlertBoxData>(sourceId, 'AlertBoxService', metadataArgs);
  const { wData, metadata } = s;
  const settings: any = wData?.settings;

  // alert types that exist in the loaded settings (afterFetch in Vue)
  const alertTypes = useMemo(() => {
    if (!settings) return [] as string[];
    return Object.keys(API_NAME_MAP)
      .map(key => (API_NAME_MAP as Dictionary<string>)[key])
      .filter(type => !!settings[type]);
  }, [!!settings]);

  const languages = useMemo(() => {
    const languagesData: any = wData?.tts_languages || {};
    return Object.keys(languagesData)
      .map(category => ({
        label: category,
        options: Object.keys(languagesData[category]).map(key => ({
          value: key,
          label: languagesData[category][key],
        })),
      }))
      .sort((a, _b) => (a.label === 'Legacy Voice' ? -1 : 0));
  }, [!!wData]);

  // `general` edits the whole data, like `selectedVariation` in the Vue component
  function getSelectedVariation(): any {
    if (!wData) return null;
    if (selectedAlert === 'general') return wData;
    return settings[selectedAlert]?.variations.find(
      (variation: IAlertBoxVariation) => variation.id === selectedId,
    );
  }
  const selectedVariation = getSelectedVariation();

  const condition = selectedVariation?.condition;
  useEffect(() => {
    setMetadataArgs([selectedAlert, languages, condition]);
  }, [selectedAlert, languages, condition]);

  // focus the name input of the variation being renamed
  useEffect(() => {
    if (editingName) nameInputs.current[editingName]?.focus();
  }, [editingName]);

  if (!wData) return null;

  function alertName(alertType: string) {
    return (alertNameMap() as Dictionary<string>)[alertType];
  }

  function variationPath(draft: any) {
    return draft.settings[selectedAlert].variations.find(
      (variation: IAlertBoxVariation) => variation.id === selectedId,
    );
  }

  /** change a field of the selected variation (`general` = the whole data, like Vue) */
  function updateVariation(mutator: (variation: any) => void) {
    s.updateData(draft => {
      mutator(selectedAlert === 'general' ? draft : variationPath(draft));
    });
  }

  function variationField(path: string) {
    const keys = path.split('.');
    return {
      value: keys.reduce((obj: any, key) => obj?.[key], selectedVariation),
      onChange: (value: any) =>
        updateVariation(variation => {
          const target = keys.slice(0, -1).reduce((obj: any, key) => obj[key], variation);
          target[keys[keys.length - 1]] = value;
        }),
    };
  }

  function settingsField(key: string) {
    return {
      value: settings[key],
      onChange: (value: any) => s.updateData(draft => ((draft.settings as any)[key] = value)),
    };
  }

  const navItems =
    selectedAlert === 'general'
      ? [
          { value: 'general', label: $t('General Settings') },
          { value: 'moderation', label: $t('Moderator Tools') },
          { value: 'source', label: $t('Source') },
        ]
      : (() => {
          const baseItems = [
            { value: 'title', label: $t('Title Message') },
            { value: 'media', label: $t('Media') },
            { value: 'animation', label: $t('Animation') },
          ];
          if (HAS_DONOR_MESSAGE.includes(selectedAlert)) {
            baseItems.push({
              value: 'message',
              label: selectedAlert === 'subs' ? $t('Resub Message') : $t('Donor Message'),
            });
          }
          if (HAS_ALERT_SETTINGS.includes(selectedAlert) || !selectedId.match('default')) {
            baseItems.push({ value: 'alert', label: $t('Alert Settings') });
          }
          return baseItems;
        })();

  function selectAlertType(alert: string) {
    const newAlert = selectedAlert === alert ? 'general' : alert;
    setSelectedAlert(newAlert);
    setSelectedId(`default-${newAlert}`);
  }

  function addAlert(type: string) {
    const variation = newVariation(type);
    s.updateData(draft => (draft.settings as any)[type].variations.push(variation));
    setSelectedAlert(type);
    setAddAlertMenuOpen(false);
    editName(variation.id);
  }

  function removeVariation(id: string) {
    setSelectedId(`default-${selectedAlert}`);
    s.updateData(draft => {
      const alert = (draft.settings as any)[selectedAlert];
      alert.variations = alert.variations.filter((v: IAlertBoxVariation) => v.id !== id);
    });
  }

  function editName(id: string) {
    setEditingName(id);
    setSelectedId(id);
  }

  function renameVariation(id: string, name: string) {
    // the name is saved on blur in Vue; the local copy is updated on input
    s.updateData(draft => {
      const variation = (draft.settings as any)[selectedAlert]?.variations.find(
        (v: IAlertBoxVariation) => v.id === id,
      );
      if (variation) variation.name = name;
    });
  }

  function handleUnlimitedModerationDelay(value: boolean) {
    s.updateData(draft => ((draft.settings as any).moderation_delay = value ? -1 : 0));
  }

  const minTriggerKey = triggerAmountMap[selectedAlert];
  // same comparison as production (`'donation'` never matches, so it is the host field)
  const minRecentEventsKey =
    selectedAlert === 'donation'
      ? 'recent_events_donation_min_amount'
      : 'recent_events_host_min_viewer_count';

  function switchToNewAlertboxUI() {
    CustomizationService.actions.setSettings({ legacyAlertbox: false });
    SourcesService.actions.showSourceProperties(sourceId);
  }

  const nightMode = CustomizationService.isDarkTheme ? 'night' : 'day';
  const layoutOptions = [
    {
      description: require(`../../../../media/images/alert-box/layout-bottom-${nightMode}.png`),
      value: 'above',
    },
    {
      description: require(`../../../../media/images/alert-box/layout-over-${nightMode}.png`),
      value: 'banner',
    },
    {
      description: require(`../../../../media/images/alert-box/layout-side-${nightMode}.png`),
      value: 'side',
    },
  ];

  const leftbar = (
    <div>
      <div className={cx(styles.leftAccordionButton, styles.alertButton)}>
        <span
          className={cx('button button--default', styles.addAlertButton)}
          onClick={() => setAddAlertMenuOpen(!addAlertMenuOpen)}
        >
          <i className="icon-add-circle" />
          {$t('Alert')}
        </span>
        {addAlertMenuOpen && (
          <div className={styles.addAlertDropdown}>
            {alertTypes
              .filter(t => t !== 'facemasks')
              .map(type => (
                <button key={type} className="button button--action" onClick={() => addAlert(type)}>
                  {alertName(type)}
                </button>
              ))}
          </div>
        )}
      </div>
      <div
        className={cx(styles.leftAccordionButton, { [styles.active]: selectedAlert === 'general' })}
        onClick={() => selectAlertType('general')}
      >
        {$t('Global Settings')}
      </div>
      {alertTypes.map(alert => (
        <div key={alert} style={{ position: 'relative' }}>
          <div
            className={cx(styles.leftAccordionButton, { [styles.active]: selectedAlert === alert })}
            onClick={() => selectAlertType(alert)}
          >
            <i className={selectedAlert === alert ? 'icon-subtract' : 'icon-add'} />
            <span className={styles.leftAccordionTitle}>{alertName(alert)}</span>
          </div>
          {settings[alert] && (
            <div className={styles.leftAccordionInput}>
              <ToggleInput
                value={settings[alert].enabled}
                onChange={enabled =>
                  s.updateData(draft => ((draft.settings as any)[alert].enabled = enabled))
                }
              />
            </div>
          )}
          {selectedAlert === alert &&
            settings[alert].variations.map((variation: IAlertBoxVariation) => {
              const href = variation.settings.image?.href;
              const isWebm = !!href && /\.webm/.test(href);
              return (
                <div
                  key={variation.id}
                  onClick={() => setSelectedId(variation.id)}
                  className={cx(styles.variationTile, {
                    [styles.active]: selectedId === variation.id,
                  })}
                >
                  <div className={styles.variationTileImageBox}>
                    {href && !isWebm && <img src={href} />}
                    {href && isWebm && (
                      <video key={href} loop muted autoPlay>
                        <source src={href} type="video/webm" />
                      </video>
                    )}
                    <div className={styles.variationTileName}>
                      <input
                        type="text"
                        value={variation.name}
                        disabled={editingName !== variation.id}
                        ref={el => (nameInputs.current[variation.id] = el)}
                        onChange={e => renameVariation(variation.id, e.target.value)}
                        onBlur={() => {
                          s.flushSave();
                          setEditingName(null);
                        }}
                      />
                    </div>
                  </div>
                  <div className={styles.variationTileToolbar}>
                    {!variation.id.includes('default') && (
                      <i
                        className="icon-trash"
                        onClick={e => {
                          e.stopPropagation();
                          removeVariation(variation.id);
                        }}
                      />
                    )}
                    {!variation.id.includes('default') && (
                      <i
                        className="icon-edit"
                        onClick={e => {
                          e.stopPropagation();
                          editName(variation.id);
                        }}
                      />
                    )}
                  </div>
                </div>
              );
            })}
        </div>
      ))}
    </div>
  );

  const v = selectedVariation;
  const properties = v && {
    general: (
      <div key={`general-properties-${selectedAlert}-${selectedId}`}>
        <VFormGroup metadata={metadata.bgColor} {...settingsField('background_color')} />
        <VFormGroup metadata={metadata.alertDelay} {...settingsField('alert_delay')} />
        <VFormGroup metadata={metadata.interruptMode} {...settingsField('interrupt_mode')} />
        {settings.interrupt_mode && (
          <VFormGroup
            metadata={metadata.interruptDelay}
            {...settingsField('interrupt_mode_delay')}
          />
        )}
      </div>
    ),
    moderation: (
      <div key={`moderation-properties-${selectedAlert}-${selectedId}`}>
        <VFormGroup
          metadata={metadata.unlimitedAlertMod}
          value={settings.moderation_delay === -1}
          onChange={handleUnlimitedModerationDelay}
        />
        {settings.moderation_delay > -1 && (
          <VFormGroup metadata={metadata.moderationDelay} {...settingsField('moderation_delay')} />
        )}
      </div>
    ),
    title: (
      <div key={`title-properties-${selectedAlert}-${selectedId}`}>
        {v.settings?.text && (
          <div>
            <VFormGroup metadata={metadata.template} {...variationField('settings.text.format')} />
            <VFormGroup metadata={metadata.fontFamily} {...variationField('settings.text.font')} />
            <VFormGroup metadata={metadata.fontSize} {...variationField('settings.text.size')} />
            <VFormGroup
              metadata={metadata.textThickness}
              {...variationField('settings.text.thickness')}
            />
            <VFormGroup
              metadata={metadata.primaryColor}
              {...variationField('settings.text.color')}
            />
            <VFormGroup
              metadata={metadata.secondaryColor}
              {...variationField('settings.text.color2')}
            />
          </div>
        )}
      </div>
    ),
    media: (
      <div key={`media-properties--${selectedAlert}-${selectedId}`}>
        {v.settings?.useSkillImage !== undefined && (
          <VFormGroup
            metadata={metadata.skillImage}
            {...variationField('settings.useSkillImage')}
          />
        )}
        {v.settings?.image && (
          <VFormGroup metadata={metadata.imageFile} {...variationField('settings.image.href')} />
        )}
        {v.settings?.sound && (
          <VFormGroup metadata={metadata.soundFile} {...variationField('settings.sound.href')} />
        )}
        {v.settings?.sound && (
          <VFormGroup
            metadata={metadata.soundVolume}
            {...variationField('settings.sound.volume')}
          />
        )}
      </div>
    ),
    message: (
      <div key={`message-properties-${selectedAlert}-${selectedId}`}>
        {settings[selectedAlert] && (
          <VFormGroup
            metadata={metadata.showMessage}
            value={settings[selectedAlert].showMessage}
            onChange={value =>
              s.updateData(draft => ((draft.settings as any)[selectedAlert].showMessage = value))
            }
          />
        )}
        {v.settings?.message && (
          <div>
            <VFormGroup
              metadata={metadata.minAmount}
              {...variationField('settings.message.minAmount')}
            />
            <VFormGroup
              metadata={metadata.fontFamily}
              {...variationField('settings.message.font')}
            />
            <VFormGroup metadata={metadata.fontSize} {...variationField('settings.message.size')} />
            <VFormGroup
              metadata={metadata.messageWeight}
              {...variationField('settings.message.weight')}
            />
            <VFormGroup
              metadata={metadata.textColor}
              {...variationField('settings.message.color')}
            />
            <VFormGroup
              metadata={metadata.messageEmojis}
              {...variationField('settings.message.allowEmojis')}
            />
          </div>
        )}
        {v.settings?.tts && selectedAlert !== 'merch' && (
          <div>
            <span>{$t('Text to Speech')}</span>
            <VFormGroup
              metadata={metadata.ttsEnabled}
              {...variationField('settings.tts.enabled')}
            />
            <VFormGroup
              metadata={metadata.ttsMinAmount}
              {...variationField('settings.tts.minAmount')}
            />
            <VFormGroup metadata={metadata.ttsVolume} {...variationField('settings.tts.volume')} />
            <VFormGroup
              metadata={metadata.ttsLanguage}
              {...variationField('settings.tts.language')}
            />
            <VFormGroup
              metadata={metadata.ttsSecurity}
              {...variationField('settings.tts.security')}
            />
          </div>
        )}
      </div>
    ),
    animation: (
      <div key={`animation-properties-${selectedAlert}-${selectedId}`}>
        <VFormGroup
          metadata={metadata.showAnimation}
          {...variationField('settings.showAnimation')}
        />
        <VFormGroup
          metadata={metadata.hideAnimation}
          {...variationField('settings.hideAnimation')}
        />
        <VFormGroup metadata={metadata.duration} {...variationField('settings.duration')} />
        {v.settings?.text && (
          <VFormGroup
            metadata={metadata.textAnimation}
            {...variationField('settings.text.animation')}
          />
        )}
        <VFormGroup metadata={metadata.textDelay} {...variationField('settings.textDelay')} />
      </div>
    ),
    alert: (
      <div key={`alert-properties-${selectedAlert}-${selectedId}`}>
        {v.settings?.sparksEnabled !== undefined && (
          <VFormGroup
            metadata={metadata.sparksEnabled}
            {...variationField('settings.sparksEnabled')}
          />
        )}
        {v.settings?.minSparksTrigger !== undefined && (
          <VFormGroup
            metadata={metadata.minSparksTrigger}
            {...variationField('settings.minSparksTrigger')}
          />
        )}
        {v.settings?.embersEnabled !== undefined && (
          <VFormGroup
            metadata={metadata.embersEnabled}
            {...variationField('settings.embersEnabled')}
          />
        )}
        {v.settings?.minEmbersTrigger !== undefined && (
          <VFormGroup
            metadata={metadata.minEmbersTrigger}
            {...variationField('settings.minEmbersTrigger')}
          />
        )}
        {['donations', 'raids', 'bits'].includes(selectedAlert) && (
          <VFormGroup metadata={metadata.minTriggerAmount} {...settingsField(minTriggerKey)} />
        )}
        {['donations'].includes(selectedAlert) && (
          <VFormGroup metadata={metadata.minRecentEvents} {...settingsField(minRecentEventsKey)} />
        )}
        {!selectedId.includes('default') && (
          <div>
            <VFormGroup metadata={metadata.conditions} {...variationField('condition')} />
            <VFormGroup metadata={metadata.variations} {...variationField('conditionData')} />
          </div>
        )}
      </div>
    ),
  };

  return (
    <WidgetEditor
      sourceId={sourceId}
      settings={s}
      navItems={navItems}
      isAlertBox
      selectedAlert={selectedAlert}
      selectedId={selectedId}
      onSwitchToNewAlertboxUI={switchToNewAlertboxUI}
      leftbar={leftbar}
      slots={[
        {
          value: 'layout',
          label: $t('Layout'),
          content: v && (
            <AlertLayoutPicker
              key={`layout-${selectedAlert}-${selectedId}`}
              options={layoutOptions}
              {...variationField('settings.layout')}
            />
          ),
        },
      ]}
      properties={properties || {}}
    />
  );
}
