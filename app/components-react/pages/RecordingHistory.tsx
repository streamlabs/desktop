import React, { useEffect, useMemo } from 'react';
import cx from 'classnames';
import * as remote from '@electron/remote';
import { Tooltip } from 'antd';
import { $t } from 'services/i18n';
import { ModalLayout } from 'components-react/shared/ModalLayout';
import styles from './RecordingHistory.m.less';
import AutoProgressBar from 'components-react/shared/AutoProgressBar';
import { GetSLID } from 'components-react/highlighter/clips/Export/StorageUpload';
import { ENotificationType } from 'services/notifications';
import Scrollable from 'components-react/shared/Scrollable';
import { Services } from '../service-provider';
import { initStore, useController } from '../hooks/zustand';
import { useVuex } from '../hooks';
import Translate from 'components-react/shared/Translate';
import uuid from 'uuid/v4';
import { ENavMenuKey } from 'services/nav-menu';
import { $i } from 'services/utils';
import { IRecordingEntry, IUploadError } from 'services/recording-mode';
import { EGame } from 'services/highlighter/models/ai-highlighter.models';
import { ITempRecordingInfo } from 'services/highlighter/models/highlighter.models';
import { confirmAsync, promptAction } from 'components-react/modals';
import XPostForm, {
  buildXPostOptions,
  defaultXForm,
  IXFormState,
  validateXForm,
} from './XPostForm';
import YoutubePostForm, {
  buildYoutubeUploadOptions,
  defaultYoutubeForm,
  IYoutubeFormState,
} from './YoutubePostForm';
import { IXPostOptions } from 'services/platforms/twitter/uploader';
import { IYoutubeVideoUploadOptions } from 'services/platforms/youtube/uploader';
import { IYoutubeCategory, IYoutubeLanguage } from 'services/platforms/youtube';
import { platformLabels } from 'services/platforms';

type TUploadPlatform = 'youtube' | 'twitter';

interface IRecordingHistoryStore {
  showSLIDModal: boolean;
  showEditModal: boolean;
  fileEdited: IRecordingEntry | null;
  /** Set for the whole upload. platform is unset for the storage-backed editors, which open no post. */
  uploadModal: { platform?: TUploadPlatform; phase: 'uploading' | 'complete' | 'opening' } | null;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const RecordingHistoryCtx = React.createContext<RecordingHistoryController | null>(null);

class RecordingHistoryController {
  private RecordingModeService = Services.RecordingModeService;
  private UserService = Services.UserService;
  private SharedStorageService = Services.SharedStorageService;
  private NotificationsService = Services.NotificationsService;
  private HighlighterService = Services.HighlighterService;
  private NavigationService = Services.NavigationService;
  private YoutubeService = Services.YoutubeService;
  private TwitterPlatformService = Services.TwitterPlatformService;
  private MagicLinkService = Services.MagicLinkService;
  private CustomizationService = Services.CustomizationService;

  store = initStore<IRecordingHistoryStore>({
    showSLIDModal: false,
    showEditModal: false,
    fileEdited: null,
    uploadModal: null,
  });

  get recordings() {
    return this.RecordingModeService.views.sortedRecordings;
  }

  get hasYoutube() {
    return this.UserService.views.linkedPlatforms.includes('youtube');
  }

  get hasX() {
    return this.UserService.views.linkedPlatforms.includes('twitter');
  }

  get hasSLID() {
    return !!this.UserService.views.auth?.slid?.id;
  }

  get uploadInfo() {
    return this.RecordingModeService.state.uploadInfo;
  }

  get uploadOptions() {
    const opts = [
      {
        label: `${$t('Get highlights')}`,
        value: 'highlighter',
        icon: 'icon-highlighter',
      },
      {
        label: $t('Edit'),
        value: 'edit',
        icon: 'icon-trim',
      },
      {
        label: '',
        value: 'remove',
        icon: 'icon-trash',
      },
    ];

    if (this.hasX) {
      opts.unshift({
        label: $t('Upload'),
        value: 'x',
        icon: 'icon-x-twitter',
      });
    }

    if (this.hasYoutube) {
      opts.unshift({
        label: $t('Upload'),
        value: 'youtube',
        icon: 'icon-youtube',
      });
    }

    return opts;
  }

  get editOptions() {
    return [
      {
        value: 'videoeditor',
        label: 'Video Editor',
        description: $t('Edit video professionally from your browser with Video Editor'),
        src: 'video-editor.png',
      },
      {
        value: 'crossclip',
        label: 'Cross Clip',
        description: $t(
          'Turn your videos into mobile-friendly short-form TikToks, Reels, and Shorts with Cross Clip',
        ),
        src: 'crossclip.png',
      },
      {
        value: 'typestudio',
        label: 'Podcast Edtior',
        description: $t('Polish your videos with text-based and AI-powered Podcast Editor'),
        src: 'podcast-editor.png',
      },
    ];
  }

  postError(message: string) {
    this.NotificationsService.actions.push({
      message,
      type: ENotificationType.WARNING,
      lifeTime: 5000,
    });
  }

  // Guard against starting an upload while currently uploading
  private isUploadInProgress() {
    if (!this.uploadInfo.uploading && !this.store.uploadModal) return false;
    this.postError($t('Upload already in progress'));
    return true;
  }

  handleSelect(recording: IRecordingEntry, platform: string) {
    if (this.isUploadInProgress()) return;
    if (platform === 'highlighter') {
      const tempRecordingInfo: ITempRecordingInfo = {
        recordingPath: recording.filename,
        streamInfo: { id: 'rec_' + uuid(), game: EGame.UNSET },
        source: 'recordings-tab',
      };
      this.HighlighterService.setTempRecordingInfo(tempRecordingInfo);

      this.NavigationService.actions.navigate('Highlighter', {}, ENavMenuKey.Highlighter);
      return;
    }

    if (platform === 'youtube') return this.askAndUploadToYoutube(recording);
    if (platform === 'x') return this.askAndUploadToX(recording);
    if (platform === 'remove') return this.removeEntry(recording.timestamp);
    if (this.hasSLID) {
      this.store.setState(s => {
        s.showEditModal = true;
        s.fileEdited = recording;
      });
    } else {
      this.store.setState(s => {
        s.showSLIDModal = true;
      });
    }
  }

  formattedTimestamp(timestamp: string) {
    return this.RecordingModeService.views.formattedTimestamp(timestamp);
  }

  async askAndUploadToYoutube(recording: IRecordingEntry) {
    // An empty list makes the form fall back to typing a category ID
    const [categories, languages, madeForKids] = await Promise.all([
      this.YoutubeService.actions.return.fetchCategories().catch((): IYoutubeCategory[] => []),
      this.YoutubeService.actions.return.fetchLanguages().catch((): IYoutubeLanguage[] => []),
      this.YoutubeService.actions.return.fetchMadeForKidsDefault(),
    ]);
    let form: IYoutubeFormState | null = defaultYoutubeForm(madeForKids);
    // confirmAsync always closes on OK, so an invalid form reopens with what was typed
    let error: string | undefined;
    do {
      form = await this.showYoutubeForm(form, categories, languages);
      if (!form) return;

      error = form.title.trim() ? undefined : $t('A title is required to upload to YouTube');
      if (error) this.postError(error);
    } while (error);

    return this.uploadToYoutube(recording.filename, buildYoutubeUploadOptions(form));
  }

  // Resolves to the submitted form, or null when it was closed
  private async showYoutubeForm(
    initial: IYoutubeFormState,
    categories: IYoutubeCategory[],
    languages: IYoutubeLanguage[],
  ) {
    let form = initial;
    const confirmed = await confirmAsync({
      title: $t('Upload to YouTube'),
      icon: null,
      closable: true,
      className: this.CustomizationService.currentTheme,
      width: 600,
      okText: $t('Upload'),
      cancelText: $t('Cancel'),
      content: (
        <Scrollable className={styles.uploadForm}>
          <YoutubePostForm
            initial={form}
            onChange={f => (form = f)}
            categories={categories}
            languages={languages}
          />
        </Scrollable>
      ),
    });
    return confirmed ? form : null;
  }

  async askAndUploadToX(recording: IRecordingEntry) {
    if (!/\.(mp4|mov)$/i.test(recording.filename)) {
      this.postError($t('X only accepts MP4 and MOV videos'));
      return;
    }
    // A revoked or outdated X token makes the backend's prepopulate fail, and a remerge fixes it
    try {
      await this.TwitterPlatformService.actions.return.prepopulateInfo();
    } catch {
      return this.promptRemerge($t('X needs more access'), 'X');
    }
    // The limits depend on it, so it must be current before the form
    const account = await this.TwitterPlatformService.actions.return.refreshAccountType();
    // A token X rejected for a missing scope can't post, so ask to remerge instead of the form
    if (account.missingScope) return this.promptRemerge($t('X needs more access'), 'X');

    let form: IXFormState | null = defaultXForm();
    // confirmAsync always closes on OK, so an invalid form reopens with what was typed
    let error: string | undefined;
    do {
      form = await this.showXForm(form);
      if (!form) return;

      error = validateXForm(form, account);
      if (error) this.postError(error);
    } while (error);

    return this.uploadToX(recording.filename, buildXPostOptions(form));
  }

  // Resolves to the submitted form, or null when it was closed
  private async showXForm(initial: IXFormState) {
    let form = initial;
    const confirmed = await confirmAsync({
      title: $t('Post to X'),
      icon: null,
      closable: true,
      className: this.CustomizationService.currentTheme,
      width: 600,
      okText: $t('Upload'),
      content: (
        <Scrollable className={styles.uploadForm} snapToWindowEdge>
          <XPostForm initial={form} onChange={f => (form = f)} />
        </Scrollable>
      ),
    });
    return confirmed ? form : null;
  }

  async uploadToYoutube(filename: string, options: IYoutubeVideoUploadOptions) {
    if (this.isUploadInProgress()) return;
    this.setUploadModal({ platform: 'youtube', phase: 'uploading' });
    try {
      const id = await this.RecordingModeService.actions.return.uploadToYoutube(filename, options);
      await this.finishUpload('youtube', id);
    } catch (e: unknown) {
      this.showUploadError('youtube', e);
    }
  }

  async uploadToX(filename: string, options: IXPostOptions) {
    if (this.isUploadInProgress()) return;
    this.setUploadModal({ platform: 'twitter', phase: 'uploading' });
    try {
      const id = await this.RecordingModeService.actions.return.uploadToX(filename, options);
      await this.finishUpload('twitter', id);
    } catch (e: unknown) {
      this.showUploadError('twitter', e);
    }
  }

  // Offers a remerge only when the account's token lacked a scope; otherwise shows the reason
  private async showUploadError(platform: TUploadPlatform, e: unknown) {
    this.setUploadModal(null);
    console.error('Recording Upload Error:', e);
    const title = $t('Upload to %{platform} failed', { platform: platformLabels(platform) });
    const error = e as Partial<IUploadError> | null;
    if (error?.missingScopes) return this.promptRemerge(title, platformLabels(platform));

    await promptAction({
      title,
      message: error?.message ?? String(e),
      type: 'error',
      btnText: $t('Close'),
      cancelBtnPosition: 'none',
    });
  }

  // Sends the user to their dashboard to remerge the account, which refreshes its scopes
  private async promptRemerge(title: string, platform: string) {
    await promptAction({
      title,
      message: $t(
        'Remerge your %{platform} account to refresh your account scope then try uploading again.',
        { platform },
      ),
      type: 'error',
      btnText: $t('Remerge'),
      cancelBtnText: $t('Close'),
      cancelBtnPosition: 'left',
      fn: () =>
        this.MagicLinkService.actions.return
          .getDashboardMagicLink('settings/account-settings')
          .then(link => remote.shell.openExternal(link))
          .catch(() => this.postError($t('Could not open your account settings. Try again.'))),
    });
  }

  private setUploadModal(modal: IRecordingHistoryStore['uploadModal']) {
    this.store.setState(s => {
      s.uploadModal = modal;
    });
  }

  // Holds the completed bar at 100%, then shows "Opening in ...", then opens the post.
  // A failed or canceled upload has no url and just closes the modal.
  private async finishUpload(platform: TUploadPlatform, id: string | undefined) {
    if (!id) return this.setUploadModal(null);

    this.setUploadModal({ platform, phase: 'complete' });
    await sleep(1000);
    this.setUploadModal({ platform, phase: 'opening' });
    await sleep(1500);

    const service = platform === 'youtube' ? this.YoutubeService : this.TwitterPlatformService;
    remote.shell.openExternal(await service.actions.return.getPostUrl(id));
    this.setUploadModal(null);
  }

  async uploadToStorage(filename: string, platform: string) {
    if (this.isUploadInProgress()) return;
    this.setUploadModal({ phase: 'uploading' });
    try {
      const id = await this.RecordingModeService.actions.return.uploadToStorage(filename, platform);
      if (!id) return;
      remote.shell.openExternal(this.SharedStorageService.views.getPlatformLink(platform, id));
    } finally {
      this.setUploadModal(null);
    }
  }

  removeEntry(timestamp: string) {
    this.RecordingModeService.actions.removeRecordingEntry(timestamp);
  }

  showFile(filename: string) {
    remote.shell.showItemInFolder(filename);
  }

  cancelUpload() {
    this.RecordingModeService.actions.cancelUpload();
  }
}

export default function RecordingHistoryPage(p: { className?: string }) {
  const controller = useMemo(() => new RecordingHistoryController(), []);
  return (
    <RecordingHistoryCtx.Provider value={controller}>
      <RecordingHistory className={p.className} />
    </RecordingHistoryCtx.Provider>
  );
}

export function RecordingHistory(p: { className?: string }) {
  const controller = useController(RecordingHistoryCtx);
  const { formattedTimestamp, showFile, handleSelect, postError } = controller;
  const aiHighlighterFeatureEnabled = Services.HighlighterService.aiHighlighterFeatureEnabled;
  const { uploadInfo, uploadOptions, recordings, hasSLID } = useVuex(() => ({
    recordings: controller.recordings,
    uploadOptions: controller.uploadOptions,
    uploadInfo: controller.uploadInfo,
    hasSLID: controller.hasSLID,
  }));

  useEffect(() => {
    let isMounted = true;

    if (
      uploadInfo.error &&
      typeof uploadInfo.error === 'string' &&
      !/TypeError/.test(uploadInfo.error)
    ) {
      if (isMounted) {
        postError(uploadInfo.error);
      }
    }

    return () => {
      isMounted = false;
    };
  }, [uploadInfo.error]);

  function openMarkersSettings() {
    Services.SettingsService.actions.showSettings('Hotkeys');
  }

  function UploadActions(p: { recording: IRecordingEntry }) {
    return (
      <div className={styles.actionGroup}>
        {uploadOptions
          .map(option => {
            if (option.value === 'highlighter' && !aiHighlighterFeatureEnabled) {
              return null;
            }
            return (
              <div
                className={styles.action}
                key={option.value}
                style={{
                  color: `var(--${option.value === 'edit' ? 'teal' : 'title'})`,
                }}
                onClick={() => handleSelect(p.recording, option.value)}
              >
                <i className={option.icon} />
                <span>{option.label}</span>
              </div>
            );
          })
          .filter(Boolean)}
      </div>
    );
  }

  return (
    <div className={cx(styles.container, p.className)}>
      <h1>{$t('Recordings')}</h1>
      <div style={{ marginBottom: 24, display: 'flex', flexDirection: 'column' }}>
        {$t(
          'Record your screen with Streamlabs Desktop. Once recording is complete, it will be displayed here. Access your files or edit further with Streamlabs tools.',
        )}
        <Translate message="<color>Pro tip:</color> set Markers in Hotkeys settings to timestamp your recordings. <link>Set up here</link>">
          <span slot="color" className={styles.tipHighlight} />
          <a slot="link" onClick={openMarkersSettings} className={styles.tipLink} />
        </Translate>
      </div>
      <div className={styles.recordingsContainer} id="recordingHistory">
        <Scrollable style={{ height: '100%' }}>
          {recordings.map(recording => (
            <div className={styles.recording} key={recording.timestamp}>
              {recording?.display && recording.display === 'vertical' && (
                <i className="icon-phone-case" style={{ paddingRight: '10px' }} />
              )}
              {recording?.display && recording.display === 'horizontal' && (
                <i className="icon-desktop" style={{ paddingRight: '10px' }} />
              )}
              <span style={{ marginRight: '8px' }}>{formattedTimestamp(recording.timestamp)}</span>
              <Tooltip title={$t('Show in folder')}>
                <span
                  data-test="filename"
                  onClick={() => showFile(recording.filename)}
                  className={styles.filename}
                >
                  {recording.filename}
                </span>
              </Tooltip>
              {uploadOptions.length > 0 && <UploadActions recording={recording} />}
            </div>
          ))}
        </Scrollable>
      </div>
      <ExportModal />
      <EditModal />
      {!hasSLID && <SLIDModal />}
    </div>
  );
}

function EditModal() {
  const { store, editOptions, uploadToStorage } = useController(RecordingHistoryCtx);
  const showEditModal = store.useState(s => s.showEditModal);
  const recording = store.useState(s => s.fileEdited);

  function close() {
    store.setState(s => {
      s.showEditModal = false;
      s.fileEdited = null;
    });
  }

  function editFile(platform: string) {
    if (!recording) throw new Error('File not found');

    uploadToStorage(recording.filename, platform);
    close();
  }

  if (!showEditModal) return <></>;

  return (
    <div className={styles.modalBackdrop}>
      <ModalLayout
        hideFooter
        wrapperStyle={{
          width: '750px',
          height: '320px',
        }}
        bodyStyle={{
          width: '100%',
          background: 'var(--section)',
          position: 'relative',
        }}
      >
        <>
          <h2>{$t('Choose how to edit your recording')}</h2>
          <i className={cx('icon-close', styles.closeIcon)} onClick={close} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-around' }}>
            {editOptions.map(editOpt => (
              <div
                className={styles.editCell}
                key={editOpt.value}
                onClick={() => editFile(editOpt.value)}
              >
                <img src={$i(`images/products/${editOpt.src}`)} />
                <span className={styles.editTitle}>{editOpt.label}</span>
                <span>{editOpt.description}</span>
              </div>
            ))}
          </div>
        </>
      </ModalLayout>
    </div>
  );
}

function SLIDModal() {
  const { store } = useController(RecordingHistoryCtx);
  const showSLIDModal = store.useState(s => s.showSLIDModal);

  if (!showSLIDModal) return <></>;

  function loginSuccess() {
    store.setState({ showSLIDModal: false });
  }

  return (
    <div className={styles.modalBackdrop}>
      <ModalLayout
        hideFooter
        wrapperStyle={{
          width: '450px',
          height: '300px',
        }}
        bodyStyle={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          width: '100%',
        }}
      >
        <GetSLID onLogin={loginSuccess} />
      </ModalLayout>
    </div>
  );
}

function ExportModal() {
  const { uploadInfo, cancelUpload, store } = useController(RecordingHistoryCtx);
  const storedModal = store.useState(s => s.uploadModal);
  const { uploadedBytes, totalBytes } = uploadInfo;

  // Shown for the whole upload, from before the first chunk lands until the post opens.
  // The service clears uploadInfo before the complete and opening phases. Coming back to the
  // page mid-upload starts with no modal state, so the service's own flag restores it.
  const uploadModal =
    storedModal ?? (uploadInfo.uploading ? { phase: 'uploading' as const } : null);
  if (!uploadModal) return <></>;

  const progress = uploadedBytes && totalBytes ? (uploadedBytes / totalBytes) * 100 : 0;
  const complete = uploadModal.phase === 'complete' || uploadModal.phase === 'opening';
  const platformLabel = uploadModal.platform ? platformLabels(uploadModal.platform) : '';
  return (
    <div className={styles.modalBackdrop}>
      <ModalLayout
        hideFooter
        wrapperStyle={{
          width: '300px',
          height: uploadModal.phase === 'opening' ? '150px' : '100px',
        }}
        bodyStyle={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          width: '100%',
        }}
      >
        <AutoProgressBar percent={progress} timeTarget={1000 * 60} complete={complete} />
        {uploadModal.phase === 'opening' && (
          <p>
            {$t('Opening in %{platform}', {
              platform: platformLabel,
            })}
          </p>
        )}

        <button
          className="button button--default"
          style={{ marginTop: '10px' }}
          onClick={cancelUpload}
          disabled={complete || uploadInfo.finishing}
        >
          {$t('Cancel')}
        </button>
      </ModalLayout>
    </div>
  );
}
