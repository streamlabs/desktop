import Vue from 'vue';
import moment from 'moment';
import * as Sentry from '@sentry/browser';
import { Inject, mutation, PersistentStatefulService, ViewHandler, Service } from 'services/core';
import { SourcesService } from './sources';
import { $t } from './i18n';
import { ELayout, ELayoutElement, LayoutService } from './layout';
import { ScenesService } from './scenes';
import { EObsSimpleEncoder, SettingsService } from './settings';
import { EncoderQueryService } from './settings/output';
import { ERecordingFormat } from 'obs-studio-node';
import { AnchorPoint, ScalableRectangle } from 'util/ScalableRectangle';
import { TDisplayType, VideoSettingsService } from './settings-v2/video';
import { ENotificationType, NotificationsService } from 'services/notifications';
import { DefaultHardwareService } from './hardware';
import { RunInLoadingMode } from './app/app-decorators';
import { byOS, OS } from 'util/operating-systems';
import { JsonrpcService } from './api/jsonrpc';
import { NavigationService, UsageStatisticsService, SharedStorageService } from 'app-services';
import { getPlatformService } from 'services/platforms';
import {
  IYoutubeUploadResponse,
  IYoutubeVideoUploadOptions,
} from 'services/platforms/youtube/uploader';
import { YoutubeService } from 'services/platforms/youtube';
import { TwitterPlatformService } from 'services/platforms/twitter';
import { IXPostOptions } from 'services/platforms/twitter/uploader';
export interface IRecordingEntry {
  timestamp: string;
  filename: string;
  display?: TDisplayType;
}

export interface IUploadInfo {
  uploading: boolean;
  uploadedBytes?: number;
  totalBytes?: number;
  error?: string;
  finishing?: boolean;
}

interface IRecordingModeState {
  enabled: boolean;
  recordingHistory: Dictionary<IRecordingEntry>;
  uploadInfo: IUploadInfo;
}

class RecordingModeViews extends ViewHandler<IRecordingModeState> {
  get isRecordingModeEnabled() {
    return this.state.enabled;
  }

  get sortedRecordings() {
    return Object.values(this.state.recordingHistory).sort((a, b) =>
      moment(a.timestamp).isAfter(moment(b.timestamp)) ? -1 : 1,
    );
  }

  get hasRecordings() {
    return Object.keys(this.state.recordingHistory).length > 0;
  }

  formattedTimestamp(timestamp: string) {
    return moment(timestamp).fromNow();
  }
}

/** What a failed upload rejects with. missingScopes means remerging the account can fix it. */
export interface IUploadError {
  message: string;
  missingScopes: boolean;
}

// A cancel isn't a failure, so it gets no error
function toUploadError(e: unknown): IUploadError | null {
  const message = e instanceof Error ? e.message : String(e);
  if (message === 'The upload was canceled') return null;
  return { message, missingScopes: !!(e as { missingScopes?: boolean })?.missingScopes };
}

export class RecordingModeService extends PersistentStatefulService<IRecordingModeState> {
  @Inject() private layoutService: LayoutService;
  @Inject() private scenesService: ScenesService;
  @Inject() private settingsService: SettingsService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private videoSettingsService: VideoSettingsService;
  @Inject() private defaultHardwareService: DefaultHardwareService;
  @Inject() private notificationsService: NotificationsService;
  @Inject() private jsonrpcService: JsonrpcService;
  @Inject() private usageStatisticsService: UsageStatisticsService;
  @Inject() private navigationService: NavigationService;
  @Inject() private sharedStorageService: SharedStorageService;
  @Inject() private encoderQueryService: EncoderQueryService;

  static defaultState: IRecordingModeState = {
    enabled: false,
    recordingHistory: {},
    uploadInfo: { uploading: false } as IUploadInfo,
  };

  static filter(state: IRecordingModeState) {
    return { ...state, uploadInfo: {} };
  }

  init() {
    super.init();
    this.pruneRecordingEntries();
  }

  cancelFunction = () => {};

  cancelUpload() {
    this.cancelFunction();
    this.SET_UPLOAD_INFO({});
  }

  get views() {
    return new RecordingModeViews(this.state);
  }

  /**
   * When recording mode is enabled as part of onboarding, it does a handful
   * of initial setup items that differ from if you are streaming. These are
   * only ever done during onboarding from a fresh cache, and won't be
   * performed if you later enable recording mode.
   */
  setUpRecordingFirstTimeSetup() {
    this.setRecordingLayout();
    this.addRecordingCapture();
    this.setRecordingEncoder();
  }

  setRecordingMode(enabled: boolean) {
    this.SET_RECORDING_MODE(enabled);
  }

  private setRecordingLayout() {
    this.layoutService.changeLayout(ELayout.Default);
    this.layoutService.setSlots({
      [ELayoutElement.Display]: { slot: '1' },
      [ELayoutElement.Scenes]: { slot: '2' },
      [ELayoutElement.Sources]: { slot: '3' },
      [ELayoutElement.Mixer]: { slot: '4' },
      ...this.layoutService.views.dockSlottedElements,
    });
    this.layoutService.setBarResize('bar1', 0.3);
  }

  private addRecordingCapture() {
    this.scenesService.views.activeScene.createAndAddSource(
      $t('Screen Capture (Double-click to select)'),
      byOS({ [OS.Windows]: 'screen_capture', [OS.Mac]: 'window_capture' }),
    );
  }

  /**
   * This is only done after hardware setup so that we apply the
   * correct webcam and preset filter.
   */
  @RunInLoadingMode()
  async addRecordingWebcam() {
    // Force clearing of temporary sources
    this.defaultHardwareService.clearTemporarySources();

    // This gives the backend time to release exclusive rights to the webcam
    // TODO: This really shouldn't be required to be a race condition.
    await new Promise(r => {
      setTimeout(r, 2000);
    });

    const item = this.scenesService.views.activeScene.createAndAddSource(
      'Webcam',
      byOS({ [OS.Windows]: 'dshow_input', [OS.Mac]: 'macos_avcapture' }),
    );

    let sub = this.sourcesService.sourceUpdated.subscribe(s => {
      if (s.sourceId === item.source.sourceId && s.width && s.height) {
        sub.unsubscribe();
        sub = null;

        // Create a rect to represent the source
        const rect = new ScalableRectangle({ x: 0, y: 0, width: s.width, height: s.height });

        // Scale width to approximately 25% of canvas width
        rect.scaleX = (this.videoSettingsService.baseWidth / rect.width) * 0.25;

        // Scale height to match
        rect.scaleY = rect.scaleX;

        // Move to just near bottom left corner
        rect.withAnchor(AnchorPoint.SouthWest, () => {
          rect.x = 20;
          rect.y = this.videoSettingsService.baseHeight - 20;
        });

        item.setTransform({
          position: { x: rect.x, y: rect.y },
          scale: { x: rect.scaleX, y: rect.scaleY },
        });
      }
    });

    // If for some reason we don't hear about the width/height within 10
    // seconds, don't keep waiting for it to come.
    setTimeout(() => {
      if (sub) sub.unsubscribe();
    }, 10 * 1000);
  }

  /**
   * Add entry to recording history and show notification
   * @param filename - name of file to show in recording history
   * @param display - primarily used when recording in dual output mode to show the display type
   */
  addRecordingEntry(filename: string, display?: TDisplayType) {
    const timestamp = moment().format();
    this.ADD_RECORDING_ENTRY(timestamp, filename, display);
    let message = $t('A new Recording has been completed. Click for more info');

    if (display) {
      message =
        display === 'horizontal'
          ? $t('horizontalRecordingMessage')
          : $t('verticalRecordingMessage');
    }

    this.notificationsService.actions.push({
      type: ENotificationType.SUCCESS,
      message,
      action: this.jsonrpcService.createRequest(
        Service.getResourceId(this),
        'showRecordingHistory',
      ),
    });
  }

  removeRecordingEntry(timestamp: string) {
    this.REMOVE_RECORDING_ENTRY(timestamp);
  }

  pruneRecordingEntries() {
    if (Object.keys(this.state.recordingHistory).length < 30) return;
    const oneMonthAgo = moment().subtract(30, 'days');
    const prunedEntries: Dictionary<IRecordingEntry> = {};
    Object.keys(this.state.recordingHistory).forEach(timestamp => {
      if (moment(timestamp).isAfter(oneMonthAgo)) {
        // TODO: index
        // @ts-ignore
        prunedEntries[timestamp] = this.state.recordingHistory[timestamp];
      }
    });
    this.SET_RECORDING_ENTRIES(prunedEntries);
  }

  showRecordingHistory() {
    this.navigationService.navigate('RecordingHistory');
  }

  async uploadToYoutube(filename: string, options: IYoutubeVideoUploadOptions) {
    const yt = getPlatformService('youtube') as YoutubeService;
    this.SET_UPLOAD_INFO({ uploading: true });

    const { cancel, complete } = yt.uploader.uploadVideo(filename, options, progress => {
      this.SET_UPLOAD_INFO({
        uploadedBytes: progress.uploadedBytes,
        totalBytes: progress.totalBytes,
      });
    });

    this.cancelFunction = cancel;
    let result: IYoutubeUploadResponse | null = null;
    let error: IUploadError | null = null;

    try {
      result = await complete;
    } catch (e: unknown) {
      Sentry.withScope(scope => {
        scope.setTag('feature', 'recording-history');
        console.error('Got error uploading YT video', e);
      });

      this.usageStatisticsService.recordAnalyticsEvent('RecordingHistory', {
        type: 'UploadYouTubeError',
      });
      error = toUploadError(e);
    }

    this.cancelFunction = () => {};

    // Check for confirmation of the upload result before clearing the upload info
    // so the progress bar stays full while the thumbnail uploads. This ensures that
    // a failed thumbnail doesn't make show as a failed upload.
    if (result && options.thumbnail) {
      this.SET_UPLOAD_INFO({ finishing: true });
      await yt
        .fetchNewToken()
        .then(() => yt.uploadThumbnail(options.thumbnail, result.id))
        .catch(() => {
          this.notificationsService.actions.push({
            message: $t('Please upload thumbnail manually on YouTube.'),
            type: ENotificationType.WARNING,
          });
        });
    }

    this.CLEAR_UPLOAD_INFO();

    if (error) return Promise.reject(error);

    if (result) {
      this.usageStatisticsService.recordAnalyticsEvent('RecordingHistory', {
        type: 'UploadYouTubeSuccess',
        privacy: options.privacyStatus,
      });
      return result.id;
    }
  }

  onProgress(progress: { uploadedBytes: number; totalBytes: number }) {
    this.SET_UPLOAD_INFO({
      uploadedBytes: progress.uploadedBytes,
      totalBytes: progress.totalBytes,
    });
  }

  async uploadToX(filename: string, options: IXPostOptions) {
    const x = getPlatformService('twitter') as TwitterPlatformService;
    this.SET_UPLOAD_INFO({ uploading: true });

    const { cancel, complete } = x.uploader.uploadVideo(filename, options, progress => {
      this.SET_UPLOAD_INFO({
        uploadedBytes: progress.uploadedBytes,
        totalBytes: progress.totalBytes,
      });
    });

    this.cancelFunction = cancel;
    let postId: string | null = null;
    let error: IUploadError | null = null;

    try {
      postId = (await complete).id;
    } catch (e: unknown) {
      Sentry.withScope(scope => {
        scope.setTag('feature', 'recording-history');
        console.error('Got error posting X video', e);
      });

      this.usageStatisticsService.recordAnalyticsEvent('RecordingHistory', {
        type: 'UploadXError',
      });
      error = toUploadError(e);
    }

    this.cancelFunction = () => {};
    this.CLEAR_UPLOAD_INFO();

    if (error) return Promise.reject(error);

    if (postId) {
      this.usageStatisticsService.recordAnalyticsEvent('RecordingHistory', {
        type: 'UploadXSuccess',
      });
      return postId;
    }
  }

  async uploadToStorage(filename: string, platform: string) {
    this.SET_UPLOAD_INFO({ uploading: true });
    // The modal is up while the storage is still being prepared, so remember a Cancel clicked
    // before the handle exists and apply it as soon as it does
    let cancelBeforeStart = false;
    this.cancelFunction = () => {
      cancelBeforeStart = true;
    };
    const { cancel, complete, size } = await this.sharedStorageService.actions.return.uploadFile(
      filename,
      progress => {
        this.SET_UPLOAD_INFO({
          uploadedBytes: progress.uploadedBytes,
          totalBytes: progress.totalBytes,
        });
      },
      (error: unknown) => {
        this.SET_UPLOAD_INFO({ error: error.toString() });
      },
      platform,
    );
    this.usageStatisticsService.recordAnalyticsEvent('RecordingHistory', {
      type: 'UploadStorageBegin',
      fileSize: size,
      platform,
    });

    this.cancelFunction = () => {
      this.usageStatisticsService.recordAnalyticsEvent('RecordingHistory', {
        type: 'UploadStorageCancel',
        fileSize: size,
        platform,
      });
      cancel();
    };
    if (cancelBeforeStart) this.cancelFunction();
    let result;
    try {
      result = await complete;
    } catch (e: unknown) {
      Sentry.withScope(scope => {
        scope.setTag('feature', 'recording-history');
        console.error('Got error uploading Storage video', e);
      });

      this.usageStatisticsService.recordAnalyticsEvent('RecordingHistory', {
        type: 'UploadStorageError',
        fileSize: size,
        platform,
      });
    }

    this.cancelFunction = () => {};
    this.CLEAR_UPLOAD_INFO();

    if (result) {
      this.usageStatisticsService.recordAnalyticsEvent('RecordingHistory', {
        type: 'UploadStorageSuccess',
        fileSize: size,
        platform,
      });
      return result.id;
    }
  }

  private setRecordingEncoder() {
    const encoderPriority: EObsSimpleEncoder[] = [
      EObsSimpleEncoder.jim_nvenc,
      EObsSimpleEncoder.amd,
      EObsSimpleEncoder.nvenc,
      EObsSimpleEncoder.x264,
    ];

    // Set these first, as they affect available options
    this.settingsService.setSettingsPatch({ Output: { Mode: 'Simple' } });
    this.settingsService.setSettingsPatch({ Output: { RecQuality: 'Small' } });

    const availableEncoders = this.encoderQueryService
      .getAvailableRecordingEncoders('Simple', ERecordingFormat.MP4)
      .map(opt => opt.value);
    const bestEncoder = encoderPriority.find(e => {
      return availableEncoders.includes(e);
    });

    this.settingsService.setSettingsPatch({
      Output: { RecEncoder: bestEncoder, RecFormat: 'mp4' },
    });
  }

  @mutation()
  private ADD_RECORDING_ENTRY(timestamp: string, filename: string, display: TDisplayType) {
    Vue.set(this.state.recordingHistory, timestamp, { timestamp, filename, display });
  }

  @mutation()
  private REMOVE_RECORDING_ENTRY(timestamp: string) {
    Vue.delete(this.state.recordingHistory, timestamp);
  }

  @mutation()
  private SET_RECORDING_ENTRIES(entries: Dictionary<IRecordingEntry>) {
    this.state.recordingHistory = entries;
  }

  @mutation()
  private SET_RECORDING_MODE(val: boolean) {
    this.state.enabled = val;
  }

  @mutation()
  private SET_UPLOAD_INFO(info: Partial<IUploadInfo>) {
    this.state.uploadInfo = { ...this.state.uploadInfo, ...info };
  }

  @mutation()
  private CLEAR_UPLOAD_INFO() {
    this.state.uploadInfo = { uploading: false };
  }
}
