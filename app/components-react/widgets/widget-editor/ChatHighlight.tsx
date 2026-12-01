import React from 'react';
import { useChildWindowParams } from '../../hooks';
import { $t } from '../../../services/i18n';
import { VFormGroup } from './FormGroup';
import { WidgetEditor } from './WidgetEditor';
import { bindField, useWidgetSettings } from './useWidgetSettings';
import { IChatHighlightData } from '../../../services/widgets/settings/chat-highlight';

/**
 * Port of `components/widgets/ChatHighlight.tsx` (window name `ChatHighlight`)
 */
export function ChatHighlight() {
  const { sourceId } = useChildWindowParams();
  const s = useWidgetSettings<IChatHighlightData>(sourceId, 'ChatHighlightService');
  const { wData, metadata } = s;
  const field = (name: keyof IChatHighlightData['settings']) =>
    bindField<IChatHighlightData['settings']>(s, name);

  if (!wData) return null;

  return (
    <WidgetEditor
      sourceId={sourceId}
      settings={s}
      navItems={[
        { value: 'highlight', label: $t('Highlight Settings') },
        { value: 'message', label: $t('Message Settings') },
        { value: 'name', label: $t('Name Settings') },
        { value: 'source', label: $t('Source') },
      ]}
      properties={{
        highlight: (
          <div key="highlight">
            <span style={{ marginBottom: '16px', display: 'block' }}>
              {$t(
                'Use this widget by hovering over the right side of a chat message to see a thumbtack icon. Clicking the icon will pin the message to the widget for its duration, or until you click the unpin button.',
              )}
            </span>
            <VFormGroup metadata={metadata.duration} {...field('highlight_duration')} />
            <VFormGroup metadata={metadata.fontFamily} {...field('font_family')} />
          </div>
        ),
        message: (
          <div key="message">
            <VFormGroup metadata={metadata.messageFontSize} {...field('message_font_size')} />
            <VFormGroup metadata={metadata.messageFontWeight} {...field('message_font_weight')} />
            <VFormGroup metadata={metadata.messageTextColor} {...field('message_text_color')} />
            <VFormGroup
              metadata={metadata.messageBackgroundColor}
              {...field('message_background_color')}
            />
          </div>
        ),
        name: (
          <div key="name">
            <VFormGroup metadata={metadata.nameFontSize} {...field('name_font_size')} />
            <VFormGroup metadata={metadata.nameFontWeight} {...field('name_font_weight')} />
            <VFormGroup metadata={metadata.nameTextColor} {...field('name_text_color')} />
            <VFormGroup
              metadata={metadata.nameBackgroundColor}
              {...field('name_background_color')}
            />
          </div>
        ),
      }}
    />
  );
}
