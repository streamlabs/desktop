import React, { useState } from 'react';
import { Input, Switch } from 'antd';
import cx from 'classnames';
import * as remote from '@electron/remote';
import { Services } from '../../service-provider';
import { $t } from '../../../services/i18n';
import styles from './WidgetEditor.m.less';

/**
 * Port of the production MediaGalleryInput (`kind="image"`, with a preview) and
 * SoundInput (`kind="sound"`): the file name, link (URL upload), preview, clear and
 * "Change Media" actions
 */
export function MediaGalleryInput(p: {
  name?: string;
  value: string;
  kind: 'image' | 'sound';
  filter?: 'audio' | 'image';
  clearImage?: string;
  onChange: (value: string) => unknown;
}) {
  const { MediaGalleryService } = Services;
  const [showUrlUpload, setShowUrlUpload] = useState(false);
  const [url, setUrl] = useState('');
  const isImage = p.kind === 'image';

  const fileName = p.value ? decodeURIComponent(p.value.split(/[\\/]/).pop() || '') : null;

  function clear() {
    p.onChange(isImage ? p.clearImage || '' : '');
  }

  async function changeMedia() {
    // like production, the image picker passes the metadata filter even when it is undefined
    const filter = (isImage ? p.filter : 'audio') as 'audio' | 'image';
    const selectedFile = await MediaGalleryService.actions.return.pickFile({ filter });
    if (selectedFile) {
      p.onChange(selectedFile.href);
    } else if (isImage) {
      clear();
    }
  }

  function preview() {
    if (isImage) {
      remote.shell.openExternal(p.value);
    } else if (p.value) {
      new Audio(p.value).play();
    }
  }

  function uploadUrl() {
    p.onChange(url);
    setShowUrlUpload(false);
  }

  const src = p.value || p.clearImage;
  const isWebm = /\.webm/.test(p.value || '');
  const isVideo = !!p.value && (/\.webm$/.test(p.value) || /\.mp4$/.test(p.value));

  return (
    <div
      className={cx(styles.mediaBox, { [styles.mediaBoxSound]: !isImage })}
      data-role="input"
      data-type={isImage ? 'mediaGallery' : 'sound'}
      data-name={p.name}
      data-value={p.value}
    >
      {showUrlUpload && (
        <div className={styles.urlUploader}>
          {$t('Image URL')}
          <Input
            value={url}
            placeholder={`${$t('Example')}: https://yoururl.com/image/Streamlabs`}
            onChange={e => setUrl(e.target.value)}
          />
          <button className="button button--action" onClick={uploadUrl}>
            {$t('Submit')}
          </button>
        </div>
      )}
      {isImage && !showUrlUpload && !isWebm && src && <img src={src} />}
      {isImage && !showUrlUpload && isVideo && (
        <video loop muted autoPlay key={p.value} src={p.value} />
      )}
      <div className={styles.mediaFooter}>
        <span className={styles.mediaFilename}>
          {fileName || (isImage ? 'Default' : $t('No Sound'))}
        </span>
        <div>
          {/* the spaces between the elements are part of the production layout */}
          <i onClick={() => setShowUrlUpload(!showUrlUpload)} className="icon-link" />{' '}
          <i onClick={preview} className="fa fa-search-plus" />{' '}
          <i onClick={clear} className={cx('icon-close', styles.mediaClear)} />{' '}
          <span className={styles.changeMedia} onClick={changeMedia}>
            {$t('Change Media')}
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * Port of the production ImagePickerInput (used by the AlertBox layout picker)
 */
export function AlertLayoutPicker(p: {
  value: string;
  options: { value: string; description: string }[];
  onChange: (value: string) => unknown;
}) {
  return (
    <div className={styles.layoutPicker}>
      {p.options.map(option => (
        <div
          key={option.value}
          className={cx(styles.layoutPickerOption, { [styles.active]: p.value === option.value })}
          onClick={() => p.onChange(option.value)}
        >
          <img src={option.description} />
        </div>
      ))}
    </div>
  );
}

/**
 * Port of the production ToggleInput (switch)
 */
export function ToggleInput(p: {
  name?: string;
  value: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => unknown;
}) {
  return (
    <div className={styles.toggle} data-role="input" data-type="toggle" data-name={p.name}>
      <Switch size="small" checked={!!p.value} disabled={p.disabled} onChange={p.onChange} />
    </div>
  );
}
