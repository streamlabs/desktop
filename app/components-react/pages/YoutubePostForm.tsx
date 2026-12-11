import React, { useState } from 'react';
import { $t } from 'services/i18n';
import { IYoutubeVideoUploadOptions, TPrivacyStatus } from 'services/platforms/youtube/uploader';
import { IYoutubeCategory, IYoutubeLanguage } from 'services/platforms/youtube';
import {
  CheckboxInput,
  createBinding,
  ImageInput,
  ListInput,
  TagsInput,
  TextAreaInput,
  TextInput,
} from 'components-react/shared/inputs';
import Form from 'components-react/shared/inputs/Form';
import InputWrapper from 'components-react/shared/inputs/InputWrapper';

/** Raw form values for a YouTube upload */
export interface IYoutubeFormState {
  title: string;
  description: string;
  categoryId: string;
  keywords: string[];
  privacyStatus: TPrivacyStatus;
  selfDeclaredMadeForKids: boolean;
  /** Base64 image; empty keeps YouTube's auto-generated thumbnail */
  thumbnail: string;
  /** BCP-47 code; unset leaves the language unset */
  language?: string;
}

// 22 is People & Blogs, the default the YouTube upload guide uses
export const defaultYoutubeForm = (madeForKids = false): IYoutubeFormState => ({
  title: '',
  description: '',
  categoryId: '22',
  keywords: [],
  privacyStatus: 'private',
  selfDeclaredMadeForKids: madeForKids,
  thumbnail: '',
});

/** Turns the raw form into upload options. Empty category and keywords are left out. */
export function buildYoutubeUploadOptions(f: IYoutubeFormState): IYoutubeVideoUploadOptions {
  const tags = f.keywords.map(tag => tag.trim()).filter(Boolean);

  return {
    title: f.title.trim(),
    description: f.description,
    privacyStatus: f.privacyStatus,
    categoryId: f.categoryId.trim() || undefined,
    tags: tags.length ? tags : undefined,
    selfDeclaredMadeForKids: f.selfDeclaredMadeForKids,
    thumbnail: f.thumbnail || undefined,
    language: f.language,
  };
}

/**
 * Every option the YouTube upload guide supports, plus language, thumbnail and made for kids.
 * Owns its own state and reports each change, so it works inside a static antd modal
 * (confirmAsync).
 */
export default function YoutubePostForm(p: {
  initial: IYoutubeFormState;
  onChange: (form: IYoutubeFormState) => void;
  /** Assignable categories from YoutubeService.fetchCategories; empty falls back to an ID input */
  categories: IYoutubeCategory[];
  /** Languages from YoutubeService.fetchLanguages; empty hides the language field */
  languages: IYoutubeLanguage[];
}) {
  const [form, setForm] = useState<IYoutubeFormState>(p.initial);

  function updateForm(patch: Partial<IYoutubeFormState>) {
    const next = { ...form, ...patch };
    setForm(next);
    p.onChange(next);
  }

  const bind = createBinding(form, updateForm);

  return (
    <Form layout="vertical" name="youtube-upload">
      <TextInput {...bind.title} label={$t('Title')} required placeholder={$t('Enter title')} />
      <TextAreaInput {...bind.description} label={$t('Description')} rows={3} />
      {p.categories.length ? (
        <ListInput
          {...bind.categoryId}
          label={$t('Category')}
          showSearch
          options={p.categories.map(category => ({
            value: category.id,
            label: category.snippet.title,
          }))}
        />
      ) : (
        <TextInput {...bind.categoryId} label={$t('Category ID (22 is People & Blogs)')} />
      )}
      <TagsInput
        {...bind.keywords}
        label={$t('Keywords')}
        mode="tags"
        placeholder={$t('Type a keyword and press Enter or comma')}
        tokenSeparators={[',']}
        dropdownStyle={{ display: 'none' }}
      />
      {p.languages.length > 0 && (
        <ListInput
          {...bind.language}
          label={$t('Language')}
          showSearch
          allowClear
          placeholder={$t('Select a language')}
          options={p.languages.map(language => ({
            value: language.snippet.hl,
            label: language.snippet.name,
          }))}
        />
      )}
      <ImageInput
        {...bind.thumbnail}
        label={$t('Thumbnail')}
        maxFileSize={2 * 1024 * 1024} // 2 mb, the same limit as the Go Live window
      />
      <ListInput
        {...bind.privacyStatus}
        label={$t('Privacy Status')}
        options={[
          { value: 'private', label: $t('Private') },
          { value: 'unlisted', label: $t('Unlisted') },
          { value: 'public', label: $t('Public') },
        ]}
      />
      <InputWrapper label={$t('Made for kids')} nolabel>
        <CheckboxInput {...bind.selfDeclaredMadeForKids} label={$t('Made for kids')} />
      </InputWrapper>
    </Form>
  );
}
