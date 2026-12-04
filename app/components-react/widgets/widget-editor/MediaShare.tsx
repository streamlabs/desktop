import React from 'react';
import { Tooltip } from 'antd';
import { useChildWindowParams } from '../../hooks';
import { $t } from '../../../services/i18n';
import { VFormGroup, WidgetNumberInput } from './FormGroup';
import { WidgetEditor } from './WidgetEditor';
import { bindField, useWidgetSettings } from './useWidgetSettings';
import Scrollable from '../../shared/Scrollable';
import { IMediaShareData, MediaShareService } from '../../../services/widgets/settings/media-share';
import styles from './MediaShare.m.less';

/**
 * Port of `components/widgets/MediaShare.tsx` (window name `MediaShare`)
 */
export function MediaShare() {
  const { sourceId } = useChildWindowParams();
  const s = useWidgetSettings<IMediaShareData>(sourceId, 'MediaShareService');
  const { wData, metadata } = s;
  const field = (name: keyof IMediaShareData['settings']) =>
    bindField<IMediaShareData['settings']>(s, name);

  if (!wData) return null;

  function unbanMedia(media: string) {
    ((s.service as unknown) as MediaShareService).actions.return.unbanMedia(media);
  }

  const banList = !wData.banned_media.length ? (
    <span className={styles.whisper}>{$t('No banned media found')}</span>
  ) : (
    wData.banned_media.map(media => (
      <Tooltip title={$t('Banned by %{user}', { user: media.action_by })} key={media.media}>
        <div className={styles.banlistCell}>
          <span>{media.media_title}</span>
          <button className="button button--default" onClick={() => unbanMedia(media.media)}>
            {$t('Unban')}
          </button>
        </div>
      </Tooltip>
    ))
  );

  const form = s.loaded && (
    <div>
      <VFormGroup metadata={metadata.pricePerSecond}>
        <WidgetNumberInput {...field('price_per_second')} />
        <span>{$t('USD')}</span>
      </VFormGroup>
      <VFormGroup metadata={metadata.minAmount}>
        <WidgetNumberInput {...field('min_amount_to_share')} />
        <span>{$t('USD')}</span>
      </VFormGroup>
      <VFormGroup metadata={metadata.maxDuration}>
        <WidgetNumberInput {...field('max_duration')} isInteger={metadata.maxDuration?.isInteger} />
        <span>{$t('seconds')}</span>
      </VFormGroup>
      <VFormGroup metadata={metadata.buffer} {...field('buffer_time')} />
      <VFormGroup metadata={metadata.security} {...field('security')} />
    </div>
  );

  return (
    <WidgetEditor
      sourceId={sourceId}
      settings={s}
      slots={[
        {
          value: 'banlist',
          label: $t('Banned Media'),
          content: <Scrollable className={styles.banlist}>{banList}</Scrollable>,
        },
      ]}
      navItems={[
        { value: 'media', label: $t('Manage Media Settings') },
        { value: 'source', label: $t('Source') },
      ]}
      properties={{ media: form }}
    />
  );
}
