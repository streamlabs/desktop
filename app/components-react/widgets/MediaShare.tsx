import React from 'react';
import { Button, Menu, Tooltip } from 'antd';
import { IWidgetCommonState, useWidget, WidgetModule } from './common/useWidget';
import { WidgetLayout } from './common/WidgetLayout';
import InputWrapper from '../shared/inputs/InputWrapper';
import { NumberInput, SliderInput } from '../shared/inputs';
import { ObsForm } from '../obs/ObsForm';
import TestWidgets from '../root/TestWidgets';
import { Services } from '../service-provider';
import { $t } from '../../services/i18n';
import styles from './MediaShare.m.less';

interface IMediaShareBan {
  id: number;
  user_id: number;
  media_type: string;
  media: string;
  media_title: string;
  action_by: string;
  created_at?: string;
  updated_at?: string;
}

interface IMediaShareSettings {
  advanced_settings?: {
    auto_play: boolean;
    auto_show: boolean;
    buffer_time: number;
    enabled: boolean;
    max_duration: number;
    min_amount_to_share: number;
    moderation_queue: boolean;
    price_per_second: number;
    requests_enabled: boolean;
    security: number;
    volume: number;
  };
  allowed_types: string[];
  auto_show_video: boolean;
  enabled: boolean;
  max_duration: number;
  min_amount_to_share: number;
  price_per_second: number;
  security: number;
  volume: number;
  buffer_time: number;
}

interface IMediaShareState extends IWidgetCommonState {
  data: {
    settings: IMediaShareSettings;
    banned_media: IMediaShareBan[];
  };
}

// names of the widget testers shown in the "Test Widgets" menu (same as in the legacy editor)
const TESTERS = ['Follow', 'Subscription', 'Donation', 'Bits'];

export function MediaShare() {
  const w = useMediaShare();
  const tab = w.selectedTab === 'source' ? 'source' : 'media';
  const loaded = !w.state.isLoading && !!w.settings;
  const securityLabels = [$t('Off'), $t('Low'), $t('Medium'), $t('High'), $t('Very High')];

  return (
    <WidgetLayout>
      <>
        <Menu onClick={e => w.setSelectedTab(e.key)} selectedKeys={[tab]}>
          <Menu.Item key="media">{$t('Manage Media Settings')}</Menu.Item>
          <Menu.Item key="source">{$t('Source')}</Menu.Item>
        </Menu>
        <div className={styles.banlistSection}>
          <h2 className={styles.banlistTitle}>{$t('Banned Media')}</h2>
          <div className={styles.banlist}>
            <BanList />
          </div>
        </div>
      </>
      <>
        {loaded && tab === 'media' && (
          <>
            <div className={styles.testRow}>
              <TestWidgets testers={TESTERS} />
            </div>
            <InputWrapper
              label={$t('Price Per Second')}
              tooltip={$t(
                'In order to control length, you can decide how much it costs per second to share media. Setting this to 0.30 would mean that for $10, media would play for 30 seconds. The default value is 0.10.',
              )}
            >
              <div className={styles.suffixRow}>
                <NumberInput nowrap {...w.bind.price_per_second} />
                <span>{$t('USD')}</span>
              </div>
            </InputWrapper>
            <InputWrapper
              label={$t('Min. Amount to Share')}
              tooltip={$t(
                'The minimum amount a donor must donate in order to share media. The default value is $5.00 USD',
              )}
            >
              <div className={styles.suffixRow}>
                <NumberInput nowrap {...w.bind.min_amount_to_share} />
                <span>{$t('USD')}</span>
              </div>
            </InputWrapper>
            <InputWrapper
              label={$t('Max Duration')}
              tooltip={$t(
                'The maximum duration in seconds that media can be played, regardless of amount donated. The default value is 60 seconds.',
              )}
            >
              <div className={styles.suffixRow}>
                <NumberInput
                  nowrap
                  {...w.bind.max_duration}
                  // the max duration is an integer number of seconds
                  onChange={(val: number) => w.bind.max_duration.onChange(Math.round(val))}
                />
                <span>{$t('seconds')}</span>
              </div>
            </InputWrapper>
            <SliderInput
              label={$t('Buffer Time')}
              tooltip={$t('The time between videos the next video has to buffer.')}
              min={0}
              max={30}
              step={1}
              hasNumberInput
              {...w.bind.buffer_time}
            />
            <SliderInput
              label={$t('Spam Security')}
              tooltip={$t(
                'This slider helps you filter shared media before it can be submitted.\nOff: No security\nLow: 65%+ rating, 5k+ views\nMedium: 75%+ rating, 40k+ views\nHigh: 80%+ rating, 300k+ views\nVery High: 85%+ rating, 900k+ views',
              )}
              min={0}
              max={4}
              step={1}
              marks={{
                0: securityLabels[0],
                1: securityLabels[1],
                2: securityLabels[2],
                3: securityLabels[3],
                4: securityLabels[4],
              }}
              tipFormatter={(val: number) => securityLabels[val]}
              {...w.bind.security}
            />
          </>
        )}
        {loaded && tab === 'source' && (
          <ObsForm
            value={w.browserSourceProps}
            onChange={w.updateBrowserSourceProps}
            layout="horizontal"
          />
        )}
      </>
    </WidgetLayout>
  );
}

function BanList() {
  const { state, widgetData, unbanMedia } = useMediaShare();
  if (state.isLoading) return null;
  const banned = widgetData?.banned_media ?? [];

  if (!banned.length) {
    return <span className={styles.whisper}>{$t('No banned media found')}</span>;
  }

  return (
    <>
      {banned.map(media => (
        <Tooltip
          key={media.id ?? media.media}
          title={$t('Banned by %{user}', { user: media.action_by })}
        >
          <div className={styles.banlistCell}>
            <span className={styles.banlistTitleText}>{media.media_title}</span>
            <Button size="small" onClick={() => unbanMedia(media.media)}>
              {$t('Unban')}
            </Button>
          </div>
        </Tooltip>
      ))}
    </>
  );
}

export class MediaShareModule extends WidgetModule<IMediaShareState> {
  async init() {
    // the "general" tab would also render the generic browser settings section,
    // MediaShare shows them on its own "Source" tab instead
    this.state.setSelectedTab('media');
    await super.init();
  }

  async unbanMedia(media: string) {
    await Services.WidgetsService.actions.return.request({
      url: `${this.config.dataFetchUrl}/unban`,
      method: 'POST',
      body: { media },
    });
    // refresh the list of banned media
    this.setData(await this.fetchData());
  }

  patchAfterFetch(response: any): any {
    // we should be using settings.advanced settings values instead, similar to sl.com
    // so overwrite values for all keys in settings with settings.advance_settings
    response.settings.advanced_settings.buffer_time = Math.round(
      response.settings.advanced_settings.buffer_time / 1000,
    );
    return {
      ...response,
      settings: {
        ...response.settings,
        ...response.settings.advanced_settings,
      },
    };
  }

  patchBeforeSend(settings: IMediaShareSettings): any {
    // backend makes settings into advanced.settings and store in json
    // without removing it, it will nest settings.advanced_settings.advanced_settings x infinity
    // (copy instead of mutating, the same object lives in the module state)
    const { advanced_settings, ...rest } = settings;
    return { settings: { ...rest, buffer_time: rest.buffer_time * 1000 } };
  }
}

function useMediaShare() {
  return useWidget<MediaShareModule>();
}
