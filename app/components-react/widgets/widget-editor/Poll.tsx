import React from 'react';
import { Services } from '../../service-provider';
import { useChildWindowParams, useVuex } from '../../hooks';
import { $t } from '../../../services/i18n';
import { VFormGroup } from './FormGroup';
import { WidgetEditor } from './WidgetEditor';
import { bindField, useWidgetSettings } from './useWidgetSettings';
import { IPollData } from '../../../services/widgets/settings/poll';

/**
 * Port of `components/widgets/Poll.tsx` (window name `Poll`)
 */
export function Poll() {
  const { sourceId } = useChildWindowParams();
  const { UserService, TwitchService, OnboardingService, WindowsService } = Services;
  const s = useWidgetSettings<IPollData>(sourceId, 'PollService');
  const { wData, metadata } = s;
  const field = (name: keyof IPollData['settings']) => bindField<IPollData['settings']>(s, name);

  const { isTwitchAuthed, hasPollsPermission } = useVuex(() => ({
    isTwitchAuthed: UserService.views.isTwitchAuthed,
    hasPollsPermission: TwitchService.state.hasPollsPermission,
  }));
  const hasPollScopes = isTwitchAuthed && hasPollsPermission;

  if (!wData) return null;

  function reauth() {
    OnboardingService.actions.start({ isLogin: true });
    WindowsService.actions.closeChildWindow();
  }

  return (
    <WidgetEditor
      sourceId={sourceId}
      settings={s}
      navItems={[
        { value: 'poll', label: $t('Manage Poll') },
        { value: 'font', label: $t('Font Settings') },
        { value: 'bar', label: $t('Bar Settings') },
        { value: 'source', label: $t('Source') },
      ]}
      properties={{
        poll: (
          <div>
            {isTwitchAuthed && !hasPollScopes && (
              <a onClick={reauth} style={{ marginBottom: '8px', display: 'block' }}>
                {$t('You need to re-login to access Twitch chat polls')}
              </a>
            )}
            {isTwitchAuthed && hasPollScopes && (
              <VFormGroup metadata={metadata.pollType} {...field('poll_type')} />
            )}
            <VFormGroup metadata={metadata.showOnClosed} {...field('show_on_closed')} />
            <VFormGroup
              metadata={metadata.backgroundPrimary}
              {...field('background_color_primary')}
            />
            <VFormGroup
              metadata={metadata.backgroundSecondary}
              {...field('background_color_secondary')}
            />
            <VFormGroup metadata={metadata.fadeTime} {...field('fade_time')} />
          </div>
        ),
        font: (
          <div>
            <VFormGroup metadata={metadata.font} {...field('font')} />
            <VFormGroup metadata={metadata.fontPrimary} {...field('font_color_primary')} />
            <VFormGroup metadata={metadata.fontSecondary} {...field('font_color_secondary')} />
            <VFormGroup metadata={metadata.titleSize} {...field('title_font_size')} />
            <VFormGroup metadata={metadata.optionSize} {...field('option_font_size')} />
            <VFormGroup metadata={metadata.titleWeight} {...field('title_font_weight')} />
            <VFormGroup metadata={metadata.optionWeight} {...field('option_font_weight')} />
          </div>
        ),
        bar: (
          <div>
            <VFormGroup metadata={metadata.thinBar} {...field('thin_bar')} />
            <VFormGroup metadata={metadata.barBackground} {...field('bar_background_color')} />
            <VFormGroup metadata={metadata.barColor} {...field('bar_color')} />
          </div>
        ),
      }}
    />
  );
}
