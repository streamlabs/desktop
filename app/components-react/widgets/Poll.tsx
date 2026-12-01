import React from 'react';
import { Menu } from 'antd';
import { IWidgetCommonState, useWidget, WidgetModule } from './common/useWidget';
import { WidgetLayout } from './common/WidgetLayout';
import { $t } from '../../services/i18n';
import { Services } from '../service-provider';
import { useVuex } from '../hooks';
import Form from '../shared/inputs/Form';
import { ColorInput, FontFamilyInput, ListInput, SliderInput, SwitchInput } from '../shared/inputs';

interface IPollState extends IWidgetCommonState {
  data: {
    settings: {
      background_color_primary: string;
      background_color_secondary: string;
      bar_background_color: string;
      bar_color: string;
      custom_css: string;
      custom_enabled: boolean;
      custom_html: string;
      custom_js: string;
      fade_time: number;
      font: string;
      font_color_primary: string;
      font_color_secondary: string;
      option_font_size: number;
      option_font_weight: number;
      show_on_closed: boolean;
      thin_bar: boolean;
      title_font_size: number;
      title_font_weight: number;
      poll_type: 'cloudbot' | 'twitch';
    };
  };
}

const POLL_TYPE_OPTIONS = [
  { label: 'Cloudbot', value: 'cloudbot' },
  { label: 'Twitch', value: 'twitch' },
];

export function Poll() {
  const w = usePoll();
  const { isTwitchAuthed, hasPollScopes } = useVuex(() => ({
    isTwitchAuthed: Services.UserService.views.isTwitchAuthed,
    hasPollScopes: Services.TwitchService.state.hasPollsPermission,
  }));
  const ready = !w.state.isLoading && !!w.settings;

  function reauth() {
    Services.OnboardingService.actions.start({ isLogin: true });
    Services.WindowsService.actions.closeChildWindow();
  }

  return (
    <WidgetLayout>
      <Menu onClick={e => w.setSelectedTab(e.key)} selectedKeys={[w.selectedTab]}>
        <Menu.Item key="poll">{$t('Manage Poll')}</Menu.Item>
        <Menu.Item key="font">{$t('Font Settings')}</Menu.Item>
        <Menu.Item key="bar">{$t('Bar Settings')}</Menu.Item>
        {/* the "general" tab renders the browser source settings in WidgetLayout */}
        <Menu.Item key="general">{$t('Source')}</Menu.Item>
      </Menu>
      <Form>
        {ready && w.selectedTab === 'poll' && (
          <>
            {isTwitchAuthed && !hasPollScopes && (
              <a onClick={reauth} style={{ marginBottom: '8px', display: 'block' }}>
                {$t('You need to re-login to access Twitch chat polls')}
              </a>
            )}
            {isTwitchAuthed && hasPollScopes && (
              <ListInput
                label={$t('Poll Type')}
                {...w.bind.poll_type}
                options={POLL_TYPE_OPTIONS}
              />
            )}
            <SwitchInput
              label={$t('Show Closed Poll')}
              {...w.bind.show_on_closed}
              tooltip={$t('Show/hide poll widget on closed poll')}
            />
            <ColorInput
              label={$t('Primary Background Color')}
              {...w.bind.background_color_primary}
            />
            <ColorInput
              label={$t('Secondary Background Color')}
              {...w.bind.background_color_secondary}
            />
            <SliderInput
              label={$t('Fade Time')}
              {...w.bind.fade_time}
              min={0}
              max={60}
              hasNumberInput
              tooltip={$t('Hide wigdet after X seconds of event')}
            />
          </>
        )}
        {ready && w.selectedTab === 'font' && (
          <>
            <FontFamilyInput label={$t('Font')} {...w.bind.font} />
            <ColorInput label={$t('Header Text Color')} {...w.bind.font_color_primary} />
            <ColorInput label={$t('Option Text Color')} {...w.bind.font_color_secondary} />
            <SliderInput
              label={$t('Title Font Size')}
              {...w.bind.title_font_size}
              min={12}
              max={48}
              step={2}
              hasNumberInput
            />
            <SliderInput
              label={$t('Option Font Size')}
              {...w.bind.option_font_size}
              min={12}
              max={48}
              step={2}
              hasNumberInput
            />
            <SliderInput
              label={$t('Title Font Weight')}
              {...w.bind.title_font_weight}
              min={300}
              max={900}
              step={100}
              hasNumberInput
            />
            <SliderInput
              label={$t('Option Font Weight')}
              {...w.bind.option_font_weight}
              min={300}
              max={900}
              step={100}
              hasNumberInput
            />
          </>
        )}
        {ready && w.selectedTab === 'bar' && (
          <>
            <SwitchInput
              label={$t('Thin Bar')}
              {...w.bind.thin_bar}
              tooltip={$t('Display thin/thick Bar')}
            />
            <ColorInput label={$t('Bar Background Color')} {...w.bind.bar_background_color} />
            <ColorInput label={$t('Bar Color')} {...w.bind.bar_color} />
          </>
        )}
      </Form>
    </WidgetLayout>
  );
}

export class PollModule extends WidgetModule<IPollState> {
  async init() {
    // the first tab is "Manage Poll", the base module defaults to "general" (browser source)
    this.state.setSelectedTab('poll');
    await super.init();
  }
  // The legacy PollService applied no payload transforms: settings are sent as-is.
}

function usePoll() {
  return useWidget<PollModule>();
}
