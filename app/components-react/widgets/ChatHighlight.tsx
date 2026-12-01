import React from 'react';
import { Menu } from 'antd';
import debounce from 'lodash/debounce';
import { IWidgetCommonState, useWidget, WidgetModule } from './common/useWidget';
import { WidgetLayout } from './common/WidgetLayout';
import { $t } from '../../services/i18n';
import { getResource } from '../../services/core';
import { ChatHighlightService } from '../../services/widgets/settings/chat-highlight';
import { ColorInput, FontFamilyInput, SliderInput } from '../shared/inputs';

interface IChatHighlightState extends IWidgetCommonState {
  data: {
    settings: {
      enabled: boolean;
      highlight_duration: number; // seconds in the form, milliseconds on the server
      font_family: string;
      message_font_size: number;
      message_font_weight: number;
      message_text_color: string;
      message_background_color: string;
      name_font_size: number;
      name_font_weight: number;
      name_text_color: string;
      name_background_color: string;
    };
  };
}

export function ChatHighlight() {
  const w = useChatHighlight();
  const { bind } = w;
  const tab = w.selectedTab;

  return (
    <WidgetLayout>
      <Menu onClick={e => w.setSelectedTab(e.key)} selectedKeys={[tab]}>
        <Menu.Item key="highlight">{$t('Highlight Settings')}</Menu.Item>
        <Menu.Item key="message">{$t('Message Settings')}</Menu.Item>
        <Menu.Item key="name">{$t('Name Settings')}</Menu.Item>
        {/* 'general' shows the browser source settings in WidgetLayout */}
        <Menu.Item key="general">{$t('Source')}</Menu.Item>
      </Menu>
      <div>
        {!w.state.isLoading && w.settings && tab === 'highlight' && (
          <>
            <span style={{ marginBottom: 16, display: 'block' }}>
              {$t(
                'Use this widget by hovering over the right side of a chat message to see a thumbtack icon. Clicking the icon will pin the message to the widget for its duration, or until you click the unpin button.',
              )}
            </span>
            <SliderInput
              label={$t('Duration')}
              tooltip={$t('A duration of 0 is indefinite')}
              debounce={500}
              {...bind.highlight_duration}
            />
            <FontFamilyInput label={$t('Font Family')} {...bind.font_family} />
          </>
        )}
        {!w.state.isLoading && w.settings && tab === 'message' && (
          <>
            <SliderInput
              label={$t('Message Font Size')}
              min={12}
              max={48}
              step={2}
              debounce={500}
              {...bind.message_font_size}
            />
            <SliderInput
              label={$t('Message Font Weight')}
              min={100}
              max={900}
              step={100}
              debounce={500}
              {...bind.message_font_weight}
            />
            <ColorInput label={$t('Message Text Color')} {...bind.message_text_color} />
            <ColorInput label={$t('Message Background Color')} {...bind.message_background_color} />
          </>
        )}
        {!w.state.isLoading && w.settings && tab === 'name' && (
          <>
            <SliderInput
              label={$t('Name Font Size')}
              min={12}
              max={48}
              step={2}
              debounce={500}
              {...bind.name_font_size}
            />
            <SliderInput
              label={$t('Name Font Weight')}
              min={100}
              max={900}
              step={100}
              debounce={500}
              {...bind.name_font_weight}
            />
            <ColorInput label={$t('Name Text Color')} {...bind.name_text_color} />
            <ColorInput label={$t('Name Background Color')} {...bind.name_background_color} />
          </>
        )}
      </div>
    </WidgetLayout>
  );
}

export class ChatHighlightModule extends WidgetModule<IChatHighlightState> {
  async init() {
    // the Source (browser settings) tab is 'general'; open on the first tab instead
    if (!this.params.selectedTab) this.state.setSelectedTab('highlight');
    await super.init();
  }

  patchAfterFetch(data: any): IChatHighlightState['data'] {
    // the backend stores the duration in ms, the form shows seconds
    return {
      ...data,
      settings: {
        ...data.settings,
        highlight_duration: data.settings.highlight_duration / 1000,
      },
    };
  }

  patchBeforeSend(settings: IChatHighlightState['data']['settings']): any {
    return {
      ...settings,
      enabled: true,
      highlight_duration: settings.highlight_duration > 0 ? settings.highlight_duration * 1000 : 0,
    };
  }

  /**
   * ChatHighlightService (used by chat.ts to pin messages) caches the settings in its own
   * state and reads highlight_duration from it. Saves made here go through WidgetsService,
   * so refresh that cache after the (throttled) save has had time to land.
   */
  private refreshServiceState = debounce(() => {
    getResource<ChatHighlightService>('ChatHighlightService').actions.refreshSettings();
  }, 1500);

  async updateSettings(formValues: any) {
    await super.updateSettings(formValues);
    this.refreshServiceState();
  }

  async replaceSettings(formValues: any) {
    await super.replaceSettings(formValues);
    this.refreshServiceState();
  }

  destroy() {
    this.refreshServiceState.flush();
    super.destroy();
  }
}

function useChatHighlight() {
  return useWidget<ChatHighlightModule>();
}
