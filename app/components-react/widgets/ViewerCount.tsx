import React from 'react';
import { IWidgetCommonState, useWidget, WidgetModule } from './common/useWidget';
import { WidgetLayout } from './common/WidgetLayout';
import InputWrapper from '../shared/inputs/InputWrapper';
import { $t } from '../../services/i18n';
import { CheckboxInput, ColorInput, FontFamilyInput, FontSizeInput } from '../shared/inputs';

interface IViewerCountState extends IWidgetCommonState {
  data: {
    settings: {
      font: string;
      font_color: string;
      font_size: number;
      font_weight: number;
      twitch: boolean;
      youtube: boolean;
      facebook: boolean;
      twitter: boolean;
      kick: boolean;
    };
  };
}

export function ViewerCount() {
  const w = useViewerCount();
  // use 1 column layout
  return (
    <WidgetLayout>
      {!w.state.isLoading && w.settings && (
        <>
          <InputWrapper label={$t('Enabled Streams')}>
            <CheckboxInput label={$t('Twitch Viewers')} {...w.bind.twitch} />
            <CheckboxInput label={$t('YouTube Viewers')} {...w.bind.youtube} />
            <CheckboxInput label={$t('Facebook Viewers')} {...w.bind.facebook} />
            <CheckboxInput label={$t('X Viewers')} {...w.bind.twitter} />
            <CheckboxInput label={$t('Kick Viewers')} {...w.bind.kick} />
          </InputWrapper>

          <FontFamilyInput label={$t('Font')} {...w.bind.font} />
          <ColorInput label={$t('Font Color')} {...w.bind.font_color} />
          <FontSizeInput label={$t('Font Size')} {...w.bind.font_size} debounce={500} />
        </>
      )}
    </WidgetLayout>
  );
}

export class ViewerCountModule extends WidgetModule<IViewerCountState> {
  patchAfterFetch(data: any): IViewerCountState {
    // transform platform types to simple booleans
    return {
      ...data,
      settings: {
        ...data.settings,
        twitch: data.settings.types.twitch.enabled,
        youtube: data.settings.types.youtube.enabled,
        facebook: data.settings.types.facebook.enabled,
        twitter: data.settings.types.twitter?.enabled,
        kick: data.settings.types.kick?.enabled,
      },
    };
  }

  patchBeforeSend(settings: IViewerCountState['data']['settings']): any {
    // the API accepts an object instead of simple booleans for platforms
    return {
      ...settings,
      types: {
        youtube: { enabled: settings.youtube },
        twitch: { enabled: settings.twitch },
        facebook: { enabled: settings.facebook },
        twitter: { enabled: settings.twitter },
        kick: { enabled: settings.kick },
      },
    };
  }
}

function useViewerCount() {
  return useWidget<ViewerCountModule>();
}
