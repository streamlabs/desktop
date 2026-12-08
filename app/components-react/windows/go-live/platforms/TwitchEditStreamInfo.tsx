import { CommonPlatformFields } from '../CommonPlatformFields';
import React, { memo, useMemo } from 'react';
import { $t } from '../../../../services/i18n';
import { TwitchTagsInput } from './TwitchTagsInput';
import GameSelector from '../GameSelector';
import Form from '../../../shared/inputs/Form';
import PlatformSettingsLayout, { IPlatformComponentParams } from './PlatformSettingsLayout';
import { CheckboxInput, createBinding, InputComponent } from '../../../shared/inputs';
import { ITwitchStartStreamOptions } from '../../../../services/platforms/twitch';
import InputWrapper from 'components-react/shared/inputs/InputWrapper';
import TwitchContentClassificationInput from './TwitchContentClassificationInput';
import AiHighlighterToggle from '../AiHighlighterToggle';
import Badge from 'components-react/shared/DismissableBadge';
import { EDismissable } from 'services/dismissables';
import { CustomFieldsCheckbox } from '../CustomFieldsCheckbox';
import { Alert } from 'antd';
import { Services } from 'components-react/service-provider';
import { useVuex } from 'components-react/hooks';
import { EScaleType } from '../../../../../obs-api';
import os from 'os';

export const TwitchEditStreamInfo = InputComponent((p: IPlatformComponentParams<'twitch'>) => {
  const twSettings = p.value;

  function updateSettings(patch: Partial<ITwitchStartStreamOptions>) {
    // Read p.value (a getter) for fresh state to avoid stale closure when
    // multiple callbacks (onChange + onSelect) fire in the same event.
    p.onChange({ ...p.value, ...patch });
  }

  return (
    <Form name="twitch-settings">
      <PlatformSettingsLayout
        layoutMode={p.layoutMode}
        commonFields={
          <CommonPlatformFields
            key="twitch-common"
            platform="twitch"
            layoutMode={p.layoutMode}
            value={twSettings}
            onChange={updateSettings}
            layout={p.layout}
          />
        }
        requiredFields={
          <TwitchRequiredFields key="twitch-required" {...p} onChange={updateSettings} />
        }
        optionalFields={
          <TwitchOptionalFields key="twitch-optional" {...p} onChange={updateSettings} />
        }
      />
    </Form>
  );
});

const TwitchRequiredFields = memo((p: IPlatformComponentParams<'twitch'>) => {
  const bind = createBinding(p.value, updatedSettings =>
    p.onChange({ ...p.value, ...updatedSettings }),
  );

  return (
    <>
      <div className="flex__horizontal margin">
        <GameSelector
          key="twitch-game"
          platform="twitch"
          {...bind.game}
          onGameSelect={game =>
            p.onChange({ ...p.value, game: game.id, gameId: game.id, gameName: game.name })
          }
          layout="vertical"
        />
        <TwitchTagsInput label={$t('Twitch Tags')} {...bind.tags} layout="vertical" />
      </div>
      {p.isAiHighlighterEnabled && (
        <AiHighlighterToggle key="ai-toggle" isUpdateMode={p.isUpdateMode} />
      )}
    </>
  );
});

const TwitchOptionalFields = memo((p: IPlatformComponentParams<'twitch'>) => {
  const twSettings = p.value;
  const bind = createBinding(twSettings, updatedSettings =>
    p.onChange({ ...p.value, ...updatedSettings }),
  );

  const isDualStream = useMemo(() => {
    return twSettings?.display === 'both';
  }, [twSettings?.display]);

  const enhancedBroadcastingTooltipText = useMemo(() => {
    if (p.isLiveOutputEditingEnabled) {
      return $t('Enhanced broadcasting is not available for live output editing');
    }

    if (p.isDualOutputMode) {
      return $t(
        'Enhanced broadcasting in dual output mode is only available when streaming to both the horizontal and vertical displays in Twitch',
      );
    }

    return $t(
      'Enhanced broadcasting automatically optimizes your settings to encode and send multiple video qualities to Twitch. Selecting this option will send basic information about your computer and software setup.',
    );
  }, [p.isDualOutputMode, p.isLiveOutputEditingEnabled]);

  const enhancedBroadcastingEnabled = useMemo(() => {
    if (p.isLiveOutputEditingEnabled) return false;
    if (isDualStream) return true;
    if (p.isStreamShiftMode) return false;
    return twSettings?.isEnhancedBroadcasting;
  }, [
    isDualStream,
    twSettings?.isEnhancedBroadcasting,
    p.isStreamShiftMode,
    p.isLiveOutputEditingEnabled,
  ]);

  const disableEnhancedBroadcasting = useMemo(() => {
    return isDualStream || p.isStreamShiftMode || p.isLiveOutputEditingEnabled || p.isUpdateMode;
  }, [isDualStream, p.isStreamShiftMode, p.isLiveOutputEditingEnabled, p.isUpdateMode]);

  // Enhanced broadcasting asks Twitch for the resolutions to encode, so Rescale Output is not used
  const rescaleResolution = useVuex(() => {
    const output = Services.SettingsService.views.values.Output;
    if (output.Mode !== 'Advanced') return null;
    // Mirrors OutputSettingsService.getGlobalRescaleSettings, including the legacy Rescale flag
    const rescaleFilter =
      output.RescaleFilter ?? (output.Rescale ? EScaleType.Bilinear : EScaleType.Disable);
    if (rescaleFilter === EScaleType.Disable) return null;
    return output.RescaleRes || null;
  });

  return (
    <>
      <TwitchContentClassificationInput {...bind.contentClassificationLabels} layout={p.layout} />
      <div className="flex__horizontal">
        <InputWrapper layout="vertical" nolabel>
          <CheckboxInput label={$t('Stream features branded content')} {...bind.isBrandedContent} />
        </InputWrapper>
        <CustomFieldsCheckbox
          {...p}
          platform="twitch"
          onChange={newSettings => p.onChange({ ...p.value, ...newSettings })}
        />
        {(process.platform !== 'darwin' || (process.platform === 'darwin' && os.arch() === 'arm64')) && !p.isUpdateMode && (
          <InputWrapper layout="vertical" nolabel>
            <CheckboxInput
              style={{ display: 'inline-block' }}
              label={$t('Enhanced broadcasting')}
              tooltip={enhancedBroadcastingTooltipText}
              {...bind.isEnhancedBroadcasting}
              disabled={disableEnhancedBroadcasting}
              value={enhancedBroadcastingEnabled}
              tooltipIcon={
                <i
                  className="icon-information"
                  style={{ marginLeft: '4px', verticalAlign: 'middle' }}
                />
              }
            />
            <Badge
              style={{ display: 'inline-block', margin: '1px 0 0 0px' }}
              dismissableKey={EDismissable.EnhancedBroadcasting}
              content={'Beta'}
            />
          </InputWrapper>
        )}
      </div>
      {enhancedBroadcastingEnabled && rescaleResolution && !p.isUpdateMode && (
        <Alert
          type="warning"
          data-name="rescale-output-warning"
          style={{ marginBottom: 16 }}
          message={$t(
            'Rescale Output (%{resolution}) is not used with enhanced broadcasting. Twitch chooses the stream resolutions based on the Output (Scaled) Resolution in Settings > Video.',
            { resolution: rescaleResolution },
          )}
        />
      )}
    </>
  );
});
