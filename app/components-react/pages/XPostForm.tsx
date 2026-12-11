import React, { useState } from 'react';
import { $t } from 'services/i18n';
import {
  IXAccountType,
  IXPostOptions,
  LIGHT_RANGES,
  TXReplySettings,
} from 'services/platforms/twitter/uploader';
import {
  CheckboxInput,
  createBinding,
  ListInput,
  NumberInput,
  TagsInput,
  TextAreaInput,
  TextInput,
} from 'components-react/shared/inputs';
import Form from 'components-react/shared/inputs/Form';
import { Rule } from 'antd/lib/form';
import InputWrapper from 'components-react/shared/inputs/InputWrapper';
import { Services } from 'components-react/service-provider';
import { useVuex } from 'components-react/hooks';
import { validateCodePointWeight } from 'util/weighted-length';

const X_POST_MAX_LENGTH = 280;
const X_POLL_OPTION_MAX_LENGTH = 25;

/**
 * Character cap for the post text. Undefined when the account can post longer (X Premium), or when
 * the lookup failed and X is left to enforce it.
 */
const xPostMaxLength = (account: IXAccountType) =>
  account.isPremium || account.lookupFailed ? undefined : X_POST_MAX_LENGTH;

/**
 * The reason the post can't be sent, checked before anything uploads.
 */
export function validateXForm(f: IXFormState, account: IXAccountType): string | undefined {
  if (!f.text.trim()) return $t('Post text is required to post to X');
  const maxLength = xPostMaxLength(account);
  if (maxLength !== undefined && !validateCodePointWeight(f.text, maxLength, LIGHT_RANGES)) {
    return $t('X posts are limited to %{max} characters', { max: maxLength });
  }
  // buildXPostOptions drops a poll with no duration, so ask for one instead
  const pollOptions = splitList(f.pollOptions);
  if (pollOptions.length && (pollOptions.length < 2 || pollOptions.length > 4)) {
    return $t('A poll needs 2 to 4 options');
  }
  if (pollOptions.some(option => option.length > X_POLL_OPTION_MAX_LENGTH)) {
    return $t('Poll options are limited to %{max} characters each', {
      max: X_POLL_OPTION_MAX_LENGTH,
    });
  }
  if (pollOptions.length && !f.pollDurationMinutes) return $t('A poll needs a duration');
}

export interface IXFormState {
  text: string;
  replySettings?: TXReplySettings;
  replyToId: string;
  replyExcludeUserIds: string;
  pollOptions: string;
  pollDurationMinutes?: number;
  geoPlaceId: string;
  communityId: string;
  cardUri: string;
  dmDeepLink: string;
  forSuperFollowersOnly: boolean;
  shareWithFollowers: boolean;
  nullcast: boolean;
  madeWithAi: boolean;
  paidPartnership: boolean;
  mediaTitle: string;
  mediaDescription: string;
  previewMediaId: string;
  taggedUserIds: string[];
  embeddable: boolean;
  appStoreId: string;
  ipadAppStoreId: string;
  playStoreId: string;
  visitSiteUrl: string;
  watchNowUrl: string;
}

export const defaultXForm = (): IXFormState => ({
  text: '',
  replyToId: '',
  replyExcludeUserIds: '',
  pollOptions: '',
  geoPlaceId: '',
  communityId: '',
  cardUri: '',
  dmDeepLink: '',
  forSuperFollowersOnly: false,
  shareWithFollowers: false,
  nullcast: false,
  madeWithAi: false,
  paidPartnership: false,
  mediaTitle: '',
  mediaDescription: '',
  previewMediaId: '',
  taggedUserIds: [],
  embeddable: false,
  appStoreId: '',
  ipadAppStoreId: '',
  playStoreId: '',
  visitSiteUrl: '',
  watchNowUrl: '',
});

const splitList = (s: string) =>
  s
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);

const orUndefined = (s: string) => s.trim() || undefined;

/** Turns the raw form into the POST /2/tweets body. Empty fields are left out entirely. */
export function buildXPostOptions(f: IXFormState): IXPostOptions {
  const appInstall = {
    app_store_id: orUndefined(f.appStoreId),
    ipad_app_store_id: orUndefined(f.ipadAppStoreId),
    play_store_id: orUndefined(f.playStoreId),
  };
  const hasAppInstall = Object.values(appInstall).some(Boolean);
  const callToActions = {
    ...(hasAppInstall ? { app_install: appInstall } : {}),
    ...(orUndefined(f.visitSiteUrl) ? { visit_site: { url: f.visitSiteUrl.trim() } } : {}),
    ...(orUndefined(f.watchNowUrl) ? { watch_now: { url: f.watchNowUrl.trim() } } : {}),
  };
  const taggedUserIds = f.taggedUserIds.map(id => id.trim()).filter(Boolean);
  const excludedUserIds = splitList(f.replyExcludeUserIds);
  const pollOptions = splitList(f.pollOptions);

  return {
    text: orUndefined(f.text),
    reply_settings: f.replySettings,
    reply: orUndefined(f.replyToId)
      ? {
          in_reply_to_tweet_id: f.replyToId.trim(),
          exclude_reply_user_ids: excludedUserIds.length ? excludedUserIds : undefined,
        }
      : undefined,
    poll:
      pollOptions.length && f.pollDurationMinutes
        ? { options: pollOptions, duration_minutes: f.pollDurationMinutes }
        : undefined,
    geo: orUndefined(f.geoPlaceId) ? { place_id: f.geoPlaceId.trim() } : undefined,
    community_id: orUndefined(f.communityId),
    card_uri: orUndefined(f.cardUri),
    direct_message_deep_link: orUndefined(f.dmDeepLink),
    for_super_followers_only: f.forSuperFollowersOnly || undefined,
    share_with_followers: f.shareWithFollowers || undefined,
    nullcast: f.nullcast || undefined,
    made_with_ai: f.madeWithAi || undefined,
    paid_partnership: f.paidPartnership || undefined,
    media: {
      title: orUndefined(f.mediaTitle),
      description: orUndefined(f.mediaDescription),
      preview_media_id: orUndefined(f.previewMediaId),
      tagged_user_ids: taggedUserIds.length ? taggedUserIds : undefined,
      embeddable: f.embeddable,
      ...(Object.keys(callToActions).length ? { call_to_actions: callToActions } : {}),
    },
  };
}

/**
 * Every field of the X Create Post body that applies to a new Post with an attached video, all
 * visible. `clip` can't be combined with media and `edit_options` edits an existing Post, so
 * neither is here.
 * Owns its own state and reports each change, so it also works inside a static
 * antd modal (confirmAsync), which never re-renders from its caller.
 */
export default function XPostForm(p: {
  initial: IXFormState;
  onChange: (form: IXFormState) => void;
}) {
  const [form, setForm] = useState<IXFormState>(p.initial);
  // The page refreshes the account type before it opens the form
  const account = useVuex(() => Services.TwitterPlatformService.state.accountType);
  const maxLength = xPostMaxLength(account);
  const hasLongVideos = account.isPremium || account.isVerified;
  // Counts the way X does, so a link is 23 characters however long it is
  const lengthRule: Rule = {
    validator: (rule, value?: string) =>
      maxLength === undefined || validateCodePointWeight(value ?? '', maxLength, LIGHT_RANGES)
        ? Promise.resolve()
        : Promise.reject(
            new Error(
              $t('This field may not be greater than %{value} characters.', { value: maxLength }),
            ),
          ),
  };

  function updateForm(patch: Partial<IXFormState>) {
    const next = { ...form, ...patch };
    setForm(next);
    p.onChange(next);
  }

  const bind = createBinding(form, updateForm);

  const replySettingsOptions: { label: string; value: TXReplySettings }[] = [
    { label: $t('Following'), value: 'following' },
    { label: $t('Mentioned users'), value: 'mentionedUsers' },
    { label: $t('Subscribers'), value: 'subscribers' },
    { label: $t('Verified'), value: 'verified' },
  ];

  return (
    <Form layout="vertical" name="x-post">
      <TextAreaInput
        {...bind.text}
        label={$t('Post text')}
        rows={3}
        required
        rules={[lengthRule]}
        placeholder={$t('Enter post')}
      />

      <h2 style={{ marginTop: '10px' }}>{$t('Video details')}</h2>
      <div style={{ fontStyle: 'italic', fontSize: 12, marginBottom: 8 }}>
        {hasLongVideos
          ? $t('Max video length is 125 minutes. Max video size is 16 GB.')
          : $t('Max video length is 20 minutes. Max video size is 8 GB.')}
      </div>
      <TextInput {...bind.mediaTitle} label={$t('Video title')} />
      <TextInput {...bind.mediaDescription} label={$t('Video description')} />
      <TextInput {...bind.previewMediaId} label={$t('Preview image media ID')} />
      <TagsInput
        {...bind.taggedUserIds}
        label={$t('Tagged user IDs (max 10)')}
        mode="tags"
        max={10}
        placeholder={$t('Type a user ID and press Enter or comma')}
        tokenSeparators={[' ', ',']}
        dropdownStyle={{ display: 'none' }}
      />
      <InputWrapper label={$t('Allow embedding and external playback')} nolabel>
        <CheckboxInput {...bind.embeddable} label={$t('Allow embedding and external playback')} />
      </InputWrapper>
      <TextInput {...bind.appStoreId} label={$t('App Store ID')} />
      <TextInput {...bind.ipadAppStoreId} label={$t('iPad App Store ID')} />
      <TextInput {...bind.playStoreId} label={$t('Play Store ID')} />
      <TextInput {...bind.visitSiteUrl} label={$t('Visit site URL (HTTPS)')} />
      <TextInput {...bind.watchNowUrl} label={$t('Watch now URL (HTTPS)')} />

      <h2 style={{ marginTop: '10px' }}>{$t('Reply and audience')}</h2>
      <ListInput
        {...bind.replySettings}
        label={$t('Who can reply')}
        allowClear
        placeholder={$t('Everyone')}
        options={replySettingsOptions}
      />
      <TextInput {...bind.replyToId} label={$t('Reply to post ID')} />
      <TextInput
        {...bind.replyExcludeUserIds}
        label={$t('Exclude reply user IDs (comma separated)')}
      />
      <TextInput {...bind.communityId} label={$t('Community ID')} />
      <TextInput {...bind.geoPlaceId} label={$t('Place ID')} />
      <InputWrapper label={$t('Super followers only')} nolabel>
        <CheckboxInput {...bind.forSuperFollowersOnly} label={$t('Super followers only')} />
      </InputWrapper>
      <InputWrapper label={$t('Share with followers')} nolabel>
        <CheckboxInput {...bind.shareWithFollowers} label={$t('Share with followers')} />
      </InputWrapper>
      <InputWrapper label={$t('Hide from public timeline')} nolabel>
        <CheckboxInput {...bind.nullcast} label={$t('Hide from public timeline')} />
      </InputWrapper>

      <h2 style={{ marginTop: '10px' }}>{$t('Poll')}</h2>
      <TextInput
        {...bind.pollOptions}
        label={$t('Poll options (comma separated, 2 to 4, up to 25 characters each)')}
      />
      <NumberInput
        {...bind.pollDurationMinutes}
        label={$t('Poll duration (minutes, 5 to 10080)')}
        min={5}
        max={10080}
      />

      <h2 style={{ marginTop: '10px' }}>{$t('Other options')}</h2>
      <TextInput {...bind.cardUri} label={$t('Card URI')} />
      <TextInput {...bind.dmDeepLink} label={$t('Direct message deep link')} />
      <InputWrapper label={$t('Made with AI')} nolabel>
        <CheckboxInput {...bind.madeWithAi} label={$t('Made with AI')} />
      </InputWrapper>
      <InputWrapper label={$t('Paid partnership')} nolabel>
        <CheckboxInput {...bind.paidPartnership} label={$t('Paid partnership')} />
      </InputWrapper>
    </Form>
  );
}
