import { mutation, InheritMutations } from '../core/stateful-service';
import {
  IPlatformService,
  TPlatformCapability,
  EPlatformCallResult,
  IPlatformRequest,
  IPlatformState,
  TMultichatFeature,
  IPlatformErrorCallbackProps,
} from '.';
import { Inject } from 'services/core/injector';
import { authorizedHeaders, jfetch } from 'util/requests';
import { platformAuthorizedRequest, platformRequest } from './utils';
import { CustomizationService } from 'services/customization';
import { IGoLiveSettings, TDisplayOutput } from 'services/streaming';
import { $t, I18nService } from 'services/i18n';
import {
  createStreamError,
  StreamError,
  throwStreamError,
  TStreamErrorType,
} from 'services/streaming/stream-error';
import { BasePlatformService } from './base-platform';
import { TDisplayType } from 'services/settings-v2/video';
import { assertIsDefined, getDefined } from 'util/properties-type-guards';
import Utils from '../utils';
import { YoutubeUploader } from './youtube/uploader';
import { formatErrorRejectedRequest, getYoutubeErrorType } from './youtube/errors';
import { EYoutubeErrorReason } from './youtube/api';
import { lazyModule } from 'util/lazy-module';
import * as remote from '@electron/remote';
import { IVideo } from 'obs-studio-node';
import pick from 'lodash/pick';
import { TOutputOrientation } from 'services/restream';
import { UsageStatisticsService } from 'app-services';
import cloneDeep from 'lodash/cloneDeep';
import { ICustomStreamDestination } from 'services/settings/streaming';
import { ENotificationType } from 'services/notifications';
import uuid from 'uuid';
import { YoutubeAutoOptimizerProbeRecovery } from './youtube/auto-optimizer-probe-recovery';
import {
  IYoutubeAutoOptimizerProbeAcquireOptions,
  IYoutubeAutoOptimizerProbeLease,
  IYoutubeAutoOptimizerProbeWaitOptions,
  TYoutubeAutoOptimizerProbeDeleteResult,
  TYoutubeAutoOptimizerProbeRecoveryResult,
  TYoutubeAutoOptimizerProbeStreamStatus,
  YoutubeAutoOptimizerProbeManager,
} from './youtube/auto-optimizer-probe';

export {
  IYoutubeAutoOptimizerProbeAcquireOptions,
  IYoutubeAutoOptimizerProbeLease,
  IYoutubeAutoOptimizerProbeWaitOptions,
  TYoutubeAutoOptimizerProbeRecoveryResult,
  YoutubeAutoOptimizerProbeError,
} from './youtube/auto-optimizer-probe';

interface IYoutubeServiceState extends IPlatformState {
  liveStreamingEnabled: boolean;
  streamId: string;
  verticalStreamKey: string;
  verticalBroadcast: IYoutubeLiveBroadcast;
  broadcastStatus: TBroadcastLifecycleStatus | '';
  settings: IYoutubeStartStreamOptions;
  categories: IYoutubeCategory[];
}

export interface IYoutubeStartStreamOptions extends IExtraBroadcastSettings {
  title: string;
  thumbnail?: string | 'default';
  categoryId?: string;
  broadcastId?: string;
  description: string;
  privacyStatus?: 'private' | 'public' | 'unlisted';
  scheduledStartTime?: number;
  mode?: TOutputOrientation;
  monetizationEnabled?: boolean;
  eligibleForMonetization?: boolean;
}

/**
 * Represents an API response with a paginated collection
 */
interface IYoutubeCollection<T> {
  items: T[];
  pageInfo: { totalResults: number; resultsPerPage: number };
  nextPageToken?: string;
}

/**
 * A liveBroadcast resource represents an event that will be streamed, via live video, on YouTube.
 * For the full set of available fields:
 * @see https://google-developers.appspot.com/youtube/v3/live/docs/liveBroadcasts
 */
export interface IYoutubeLiveBroadcast {
  id: string;
  contentDetails: { boundStreamId: string } & IExtraBroadcastSettings & {
      recordFromStart: boolean;
      enableContentEncryption: boolean;
      startWithSlate: boolean;
      monitorStream: { enableMonitorStream: boolean; broadcastStreamDelayMs: boolean };
      enableEmbed: boolean;
    };
  snippet: {
    channelId: string;
    title: string;
    description: string;
    scheduledStartTime: string;
    actualStartTime: string;
    isDefaultBroadcast: boolean;
    defaultAudioLanguage: string;
    liveChatId: string;
    thumbnails: {
      default: {
        url: string;
        width: 120;
        height: 90;
      };
      high: {
        url: string;
        width: 480;
        height: 360;
      };
    };
  };
  status: {
    lifeCycleStatus: TBroadcastLifecycleStatus;
    privacyStatus: 'private' | 'public' | 'unlisted';
    recordingStatus: 'notRecording' | 'recorded' | 'recording';
    madeForKids: boolean;
    selfDeclaredMadeForKids: boolean;
  };
  monetizationDetails?: {
    cuepointSchedule: {
      enabled?: boolean;
      pauseAdsUntil?: string;
      creatorCuepointConfig?: any;
      ytOptimizedCuepointConfig?: 'LOW' | 'MEDIUM' | 'HIGH';
    };
    adsMonetizationStatus?: 'on' | 'off';
    eligibleForAdsMonetization?: boolean;
  };
}

type TYoutubeLiveBroadcastKey = keyof IYoutubeLiveBroadcast;
interface IYoutubeLiveBroadcastPatch
  extends Partial<
    Record<TYoutubeLiveBroadcastKey, Partial<IYoutubeLiveBroadcast[TYoutubeLiveBroadcastKey]>>
  > {}

/**
 * A liveStream resource contains information about the video stream that you are transmitting to YouTube.
 * The stream provides the content that will be broadcast to YouTube users. Once created,
 * a liveStream resource can be bound to one or more liveBroadcast resources.
 * @see https://google-developers.appspot.com/youtube/v3/live/docs/liveStreams
 */
interface IYoutubeLiveStream {
  id: string;
  snippet: {
    isDefaultStream: boolean;
    title?: string;
    description?: string;
  };
  contentDetails?: { isReusable?: boolean };
  cdn: {
    ingestionInfo: {
      /**
       * streamName is actually a secret stream key
       */
      streamName: string;
      ingestionAddress: string;
      rtmpsIngestionAddress: string;
      rtmpsBackupIngestionAddress: string;
    };
    resolution: string;
    frameRate: string;
  };
  status: {
    streamStatus: TStreamStatus;
  };
}

export interface IYoutubeCategory {
  id: string;
  snippet: {
    title: string;
    assignable: boolean;
  };
}

export interface IYoutubeLanguage {
  id: string;
  snippet: {
    hl: string; // BCP-47 code for the language
    name: string;
  };
}

export interface IYoutubeVideo {
  id: string;
  snippet: {
    title: string;
    description: string;
    categoryId: string;
    tags: string[];
    defaultAudioLanguage: string;
    scheduledStartTime: string;
  };
}

interface IExtraBroadcastSettings {
  enableAutoStart?: boolean;
  enableAutoStop?: boolean;
  enableDvr?: boolean;
  projection?: 'rectangular' | '360';
  latencyPreference?: 'normal' | 'low' | 'ultraLow';
  selfDeclaredMadeForKids?: boolean;
  display?: TDisplayOutput;
  video?: IVideo;
}

type TStreamStatus = 'active' | 'created' | 'error' | 'inactive' | 'ready';
type TBroadcastStatus = 'all' | 'active' | 'completed' | 'upcoming';
type TBroadcastLifecycleStatus =
  | 'complete'
  | 'created'
  | 'live'
  | 'liveStarting'
  | 'ready'
  | 'revoked'
  | 'testStarting'
  | 'testing';

const VERTICAL_STREAM_TITLE_SUFFIX = ' (Portrait)';
const makeVerticalTitle = (orig: string) => `${orig}${VERTICAL_STREAM_TITLE_SUFFIX}`;

@InheritMutations()
export class YoutubeService
  extends BasePlatformService<IYoutubeServiceState>
  implements IPlatformService {
  @Inject() private customizationService: CustomizationService;
  @Inject() private usageStatisticsService: UsageStatisticsService;
  @Inject() private i18nService: I18nService;

  @lazyModule(YoutubeUploader) uploader: YoutubeUploader;

  private autoOptimizerProbeManager?: YoutubeAutoOptimizerProbeManager;
  private readonly autoOptimizerProbeRecovery = new YoutubeAutoOptimizerProbeRecovery({
    getAccountId: () => {
      const auth = this.userService.state.auth?.platforms?.youtube;
      return this.oauthToken ? auth?.id || auth?.channelId || '' : '';
    },
    recover: () => this.recoverAutoOptimizerProbe(),
    onError: error => console.warn('[Auto Optimizer] Deferred YouTube probe recovery', error),
  });
  private pendingAutoOptimizerProbeReleases = new Map<string, IYoutubeAutoOptimizerProbeLease>();
  private isValidatingAuthUpdate = false;

  readonly capabilities = new Set<TPlatformCapability>([
    'title',
    'description',
    'chat',
    'stream-schedule',
    'streamlabels',
    'themes',
    'viewerCount',
    'dualStream',
  ]);
  readonly multichatFeatures = new Set<TMultichatFeature>([
    'view-stream',
    'dashboard',
    'refresh-chat-streaming',
    'chat-streaming',
  ]);

  static initialState: IYoutubeServiceState = {
    ...BasePlatformService.initialState,
    liveStreamingEnabled: true,
    streamId: '',
    verticalStreamKey: '',
    verticalBroadcast: {} as IYoutubeLiveBroadcast,
    broadcastStatus: '',
    categories: [],
    settings: {
      broadcastId: '',
      title: '',
      description: '',
      categoryId: '20', // Set Gaming as a default category
      enableAutoStart: true,
      enableAutoStop: true,
      enableDvr: true,
      projection: 'rectangular',
      latencyPreference: 'normal',
      privacyStatus: 'public',
      selfDeclaredMadeForKids: false,
      thumbnail: '',
      video: undefined,
      mode: undefined,
      monetizationEnabled: false,
      display: 'horizontal',
    },
  };

  readonly platform = 'youtube';
  readonly displayName = 'YouTube';

  /**
   * The list of fields we can update in the mid stream mode
   */
  readonly updatableSettings: (keyof IYoutubeStartStreamOptions)[] = [
    'title',
    'description',
    'enableAutoStop',
    'privacyStatus',
    'enableDvr',
  ];

  authWindowOptions: Electron.BrowserWindowConstructorOptions = {
    width: 1000,
    height: 600,
  };

  readonly apiBase = 'https://www.googleapis.com/youtube/v3';

  protected init() {
    this.syncSettingsWithLocalStorage();

    // Recover journaled temporary streams as soon as the linked YouTube account
    // is available. Login completion also covers a failed linked-platform fetch;
    // the scheduler coalesces it with auth updates and bounds background retries.
    this.userService.userLoginFinished.subscribe(() => this.autoOptimizerProbeRecovery.schedule());

    this.userService.platformAuthUpdated.subscribe(async platform => {
      // Validation can refresh the token, which will emit this event again. To prevent a second call,
      // skip it while a validation is already running.
      if (platform === 'youtube' && !this.isValidatingAuthUpdate) {
        // Validate any YouTube account has live streaming enabled. If not, prompt the user to enable it.
        this.isValidatingAuthUpdate = true;
        const accountId = this.getLinkedAccountId();

        try {
          const status = await this.validatePlatform();
          if (status !== EPlatformCallResult.Success || this.getLinkedAccountId() !== accountId) {
            // Return early if live streaming not enabled, or the account changed during validation,
            // to prevent scheduling the auto optimizer probe recovery
            return;
          }
        } finally {
          this.isValidatingAuthUpdate = false;
        }

        this.autoOptimizerProbeRecovery.schedule();
      }
    });
    this.userService.userLogout.subscribe(() => {
      this.autoOptimizerProbeRecovery.cancel();

      // Reset the YouTube live streaming status so it never carries over to the next session
      this.SET_ENABLED_STATUS(false);
    });
    if (this.oauthToken) this.autoOptimizerProbeRecovery.schedule();

    this.streamingService.streamErrorCreated.subscribe(e => {
      if (this.state.verticalStreamKey || this.state.verticalBroadcast.id) {
        this.afterStopStream();
      }
    });
  }

  get authUrl() {
    const host = this.hostsService.streamlabs;
    return (
      `https://${host}/slobs/login?_=${Date.now()}` +
      '&skip_splash=true&external=electron&youtube&force_verify&origin=slobs'
    );
  }

  get oauthToken() {
    return this.userService.state.auth?.platforms?.youtube?.token;
  }

  /**
   * Create a temporary, reusable YouTube liveStream for bandwidth testing
   * without binding it to a broadcast. Reusability allows recovery through
   * liveStreams.list if the create result is unknown. Delete the stream after
   * testing; keep its RTMPS credentials only in memory.
   */
  acquireAutoOptimizerProbe(
    options: IYoutubeAutoOptimizerProbeAcquireOptions = {},
  ): Promise<IYoutubeAutoOptimizerProbeLease> {
    return this.getAutoOptimizerProbeManager().acquire(options);
  }

  /**
   * Wait until YouTube reports receiving data from OSN's temporary test output.
   * Return false after the timeout; reject with AbortError if cancelled.
   */
  waitForAutoOptimizerProbeActive(
    lease: IYoutubeAutoOptimizerProbeLease,
    options: IYoutubeAutoOptimizerProbeWaitOptions = {},
  ): Promise<boolean> {
    return this.getAutoOptimizerProbeManager().waitForActive(lease, options);
  }

  /**
   * After OSN's test output stops, wait for YouTube to report the temporary
   * stream inactive, delete it, and verify that it is gone.
   */
  async releaseAutoOptimizerProbe(lease: IYoutubeAutoOptimizerProbeLease): Promise<void> {
    try {
      await this.getAutoOptimizerProbeManager().release(lease);
      this.pendingAutoOptimizerProbeReleases.delete(lease.probeId);
    } catch (error: unknown) {
      // Keep only identifiers and retry cleanup in the background after the
      // Auto Optimizer UI closes.
      lease.server = '';
      lease.streamKey = '';
      this.pendingAutoOptimizerProbeReleases.set(lease.probeId, lease);
      this.autoOptimizerProbeRecovery.schedule(30_000);
      throw error;
    }
  }

  /**
   * Retry cleanup of a journaled stream left by an interrupted application
   * run. A resource belonging to another linked account is retained and the
   * operation rejects rather than creating or deleting anything.
   */
  async recoverAutoOptimizerProbe(): Promise<TYoutubeAutoOptimizerProbeRecoveryResult> {
    let releaseError: unknown;
    for (const [probeId, lease] of [...this.pendingAutoOptimizerProbeReleases]) {
      try {
        await this.getAutoOptimizerProbeManager().release(lease);
        this.pendingAutoOptimizerProbeReleases.delete(probeId);
      } catch (error: unknown) {
        releaseError = error;
      }
    }
    if (releaseError) throw releaseError;
    return this.getAutoOptimizerProbeManager().recover();
  }

  private getAutoOptimizerProbeManager(): YoutubeAutoOptimizerProbeManager {
    if (!this.autoOptimizerProbeManager) {
      this.autoOptimizerProbeManager = new YoutubeAutoOptimizerProbeManager({
        getAccountId: () => {
          const auth = this.userService.state.auth?.platforms?.youtube;
          // `id` is the stable linked-platform account identifier. channelId
          // may be refreshed with a display name by UserService.
          return auth?.id || auth?.channelId || '';
        },
        createStream: async (probeId, signal) => {
          const stream = await this.createAutoOptimizerProbeStream(probeId, signal);
          return {
            id: stream.id,
            server: stream.cdn?.ingestionInfo?.rtmpsIngestionAddress,
            streamKey: stream.cdn?.ingestionInfo?.streamName,
            isReusable: stream.contentDetails?.isReusable === true,
            status: stream.status?.streamStatus || 'created',
          };
        },
        fetchStreamStatus: (streamId, signal) =>
          this.fetchAutoOptimizerProbeStatus(streamId, signal),
        findStreamIds: (probeId, signal) => this.findAutoOptimizerProbeStreamIds(probeId, signal),
        deleteStream: streamId => this.deleteAutoOptimizerProbeStream(streamId),
        storage: localStorage,
        createProbeId: () => uuid(),
        now: () => Date.now(),
      });
    }

    return this.autoOptimizerProbeManager;
  }

  private createAutoOptimizerProbeStream(
    probeId: string,
    signal?: AbortSignal,
  ): Promise<IYoutubeLiveStream> {
    const endpoint = 'liveStreams?part=cdn,snippet,contentDetails,status';
    return platformAuthorizedRequest<IYoutubeLiveStream>('youtube', {
      url: `${this.apiBase}/${endpoint}`,
      method: 'POST',
      signal,
      body: JSON.stringify({
        snippet: {
          title: this.autoOptimizerProbeTitle(probeId),
          description: this.autoOptimizerProbeDescription(probeId),
        },
        cdn: {
          frameRate: 'variable',
          ingestionType: 'rtmp',
          resolution: 'variable',
        },
        contentDetails: { isReusable: true },
      }),
    });
  }

  private async fetchAutoOptimizerProbeStatus(
    streamId: string,
    signal?: AbortSignal,
  ): Promise<TYoutubeAutoOptimizerProbeStreamStatus | null> {
    const response = await platformAuthorizedRequest<IYoutubeCollection<IYoutubeLiveStream>>(
      'youtube',
      {
        url: `${this.apiBase}/liveStreams?part=status&id=${encodeURIComponent(streamId)}`,
        signal,
      },
    );
    return response.items[0]?.status?.streamStatus || null;
  }

  private async findAutoOptimizerProbeStreamIds(
    probeId: string,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const title = this.autoOptimizerProbeTitle(probeId);
    const description = this.autoOptimizerProbeDescription(probeId);
    const streamIds: string[] = [];
    let pageToken = '';

    do {
      const query =
        'liveStreams?part=id,snippet&mine=true&maxResults=50' +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
      const response = await platformAuthorizedRequest<IYoutubeCollection<IYoutubeLiveStream>>(
        'youtube',
        { url: `${this.apiBase}/${query}`, signal },
      );
      (response.items || []).forEach(stream => {
        if (stream.snippet?.title === title && stream.snippet?.description === description) {
          streamIds.push(stream.id);
        }
      });
      pageToken = response.nextPageToken || '';
    } while (pageToken);

    return streamIds;
  }

  private autoOptimizerProbeTitle(probeId: string): string {
    return `Streamlabs Auto Optimizer ${probeId}`;
  }

  private autoOptimizerProbeDescription(probeId: string): string {
    return `Temporary unbound Streamlabs Auto Optimizer probe ${probeId}`;
  }

  private async deleteAutoOptimizerProbeStream(
    streamId: string,
  ): Promise<TYoutubeAutoOptimizerProbeDeleteResult> {
    try {
      // YouTube returns an empty HTTP 204 for a successful DELETE. Bypass
      // jfetch so the empty body cannot be mistaken for a failed JSON parse.
      await platformRequest(
        'youtube',
        {
          url: `${this.apiBase}/liveStreams?id=${encodeURIComponent(streamId)}`,
          method: 'DELETE',
        },
        true,
        false,
      );
      return 'deleted';
    } catch (error: unknown) {
      // Cleanup is idempotent. A missing resource has already reached the
      // desired state, but a fresh 404 can also be YouTube propagation delay.
      // The manager retains a recent unobserved journal and retries it.
      if ((error as { status?: number } | null)?.status === 404) return 'absent';
      throw error;
    }
  }

  /**
   * Request Youtube API and handle error response
   */
  private async requestYoutube<T = unknown>(
    reqInfo: IPlatformRequest | string,
    repeatRequestIfRateLimitExceed = true,
  ): Promise<T> {
    try {
      return await platformAuthorizedRequest<T>('youtube', reqInfo);
    } catch (e: unknown) {
      const error = this.createPlatformError(e, reqInfo);
      // Handle the live streaming not enabled error first because none of the others will occur if the user
      // is not enabled for live streaming
      if (error?.reason === 'liveStreamingNotEnabled' && repeatRequestIfRateLimitExceed) {
        await Utils.sleep(3000);
        return await this.requestYoutube(reqInfo, false);
      }

      this.throwPlatformError('youtube', error);
    }
  }

  /**
   * ERROR HANDLING
   */

  /**
   * Unified error handling for all YouTube API requests
   * @remark This function logs the error to the console and creates a StreamError object
   * with the appropriate error type and details. By unifying error handling, ensure YouTube errors
   * are handled consistently, improve debugging through a single point of entry, and make updating
   * error handling easier in the future.
   * @param e - `any`, The error object thrown by the failed request
   * @param reqInfo - `IPlatformRequest | string`, The request information from the request that failed
   * @param errorType - `TStreamErrorType`, Optional parameter to specify the type of `StreamError` to create.
   * @param fn - A function to override the default error handling behavior. If provided, this function
   * will be called instead of throwing a `StreamError`. This allows for custom error handling in specific cases
   * and skipping throwing the error if the desired functionality is to continue execution without interruption.
   * Takes in an object with the error, request info, and error type as parameters in case the function needs them.
   * @returns a `StreamError` object
   */
  createPlatformError(
    e: any,
    reqInfo: IPlatformRequest | string,
    reqErrorType?: TStreamErrorType,
    fn?: (p: IPlatformErrorCallbackProps) => void,
  ): StreamError | undefined {
    // Always log the error to the console for debugging purposes
    const consoleError =
      typeof reqInfo !== 'string'
        ? `Failed ${this.displayName} API Request`
        : `Failed ${this.displayName} Request`;

    // Parse object data if possible to read data in the errors array
    const error = this.serializeError(e);

    console.error(consoleError, '\nRequest Info:', reqInfo, '\nError:', error);

    // If a function is provided, skip the default handling
    if (fn) {
      fn({ e, reqInfo, errorType: reqErrorType });
      return;
    }

    // YouTube API requests should return a reason, but errors within the app will not have a reason
    // `undefined` reasons will be handled in the below functions to create a consistent error message
    const reason: EYoutubeErrorReason | undefined = e?.result?.error?.errors?.[0]?.reason;
    const errorType = reqErrorType || getYoutubeErrorType(e, reqInfo);
    const rejectedRequest = formatErrorRejectedRequest(e, errorType, reason);

    // The diagnostic report should also record the error message shown to the user
    return createStreamError(errorType, rejectedRequest, rejectedRequest.statusText);
  }

  @mutation()
  private SET_ENABLED_STATUS(enabled: boolean) {
    this.state.liveStreamingEnabled = enabled;
  }

  async setupStreamShiftStream(goLiveSettings: IGoLiveSettings) {
    const settings = goLiveSettings?.streamShiftSettings;

    if (settings && settings.broadcast_id !== null && !settings.is_live) {
      console.error('Stream Shift Error: YouTube is not live');
      this.postNotification('Stream Shift Error: YouTube is not live');
      return;
    }

    try {
      const liveBroadcasts = await this.fetchBroadcastsByStatus('active');

      // Use the last broadcast in the list, which should be the most recent one
      let broadcast = liveBroadcasts?.[liveBroadcasts.length - 1];

      // Try to find an upcoming broadcast if there are no active broadcasts
      if (!broadcast) {
        console.debug('No active YouTube broadcasts found');
        this.postNotification(
          $t(
            'Auto-start is disabled for your broadcast. You should manually publish your stream from Youtube Studio',
          ),
        );
        const upcomingBroadcasts = await this.fetchBroadcastsByStatus('upcoming');

        broadcast = upcomingBroadcasts?.[upcomingBroadcasts.length - 1];
      }

      // If there are no active or upcoming broadcasts, create one
      if (!broadcast) {
        console.debug('No upcoming YouTube broadcasts found');
        const ytSettings = getDefined(goLiveSettings.platforms.youtube);
        broadcast = await this.createBroadcast({
          title: settings?.stream_title ?? ytSettings.title,
          description: ytSettings?.description ?? '',
        });
      }

      // Validate stream binding to broadcast
      if (broadcast.contentDetails.boundStreamId) {
        const liveStream = await this.fetchLiveStream(broadcast.contentDetails.boundStreamId);
        console.debug('Bound stream for YouTube broadcast: ', !!liveStream);
        const streamKey = liveStream.cdn.ingestionInfo.streamName;
        this.SET_STREAM_KEY(streamKey);
      } else {
        console.error('No stream to bind to YouTube broadcast, creating a new stream');
        const liveStream = await this.createLiveStream(broadcast.snippet.title);
        await this.bindStreamToBroadcast(broadcast.id, liveStream.id);

        const streamKey = liveStream.cdn.ingestionInfo.streamName;
        this.SET_STREAM_KEY(streamKey);
      }

      const video = await this.fetchVideo(broadcast.id);
      this.SET_STREAM_ID(broadcast.contentDetails.boundStreamId);

      const title = settings?.stream_title ?? broadcast.snippet.title;

      this.UPDATE_STREAM_SETTINGS({
        title,
        broadcastId: broadcast.id,
        description: broadcast.snippet.description,
        categoryId: video?.snippet?.categoryId,
        enableAutoStart: broadcast.contentDetails.enableAutoStart,
        enableAutoStop: broadcast.contentDetails.enableAutoStop,
        enableDvr: broadcast.contentDetails.enableDvr,
        projection: broadcast.contentDetails.projection,
        latencyPreference: broadcast.contentDetails.latencyPreference,
        privacyStatus: broadcast.status.privacyStatus,
        selfDeclaredMadeForKids: broadcast.status.selfDeclaredMadeForKids,
        thumbnail: broadcast.snippet.thumbnails?.high?.url || 'default',
      });
    } catch (e: unknown) {
      // Skip throwing the error here because we want to allow the user to use stream shift even if YouTube API call fails
      this.createPlatformError(
        e,
        'Error setting up stream shift stream',
        'PLATFORM_REQUEST_FAILED',
        () => {
          // If fetching the YouTube settings fails, populate just the Stream Shift settings
          if (settings) {
            this.UPDATE_STREAM_SETTINGS({
              title: settings.stream_title,
              broadcastId: settings.broadcast_id,
            });
          }
        },
      );
    }

    this.setPlatformContext('youtube');
  }

  /**
   * Prepare the stream for live output editing
   * @remark Live output editing cannot dual stream. As a safety measure, if there is
   * any local vertical broadcast data on state, clear it
   */
  async setupLiveOutputStream(options?: IGoLiveSettings): Promise<void> {
    if (!this.state.verticalStreamKey && !this.state.verticalBroadcast.id) return;

    const destinations = this.streamingService.views.customDestinations.filter(
      dest => dest.streamKey !== this.state.verticalStreamKey,
    );

    this.SET_VERTICAL_BROADCAST({} as IYoutubeLiveBroadcast);
    this.SET_VERTICAL_STREAM_KEY('');
    this.streamSettingsService.setGoLiveSettings({ customDestinations: destinations });
  }

  async setupDualStream(goLiveSettings: IGoLiveSettings) {
    // Filter out sensitive information from custom destinations for logging
    const settings = {
      title: goLiveSettings?.platforms?.youtube?.title,
      thumbnail:
        goLiveSettings?.platforms?.youtube?.thumbnail &&
        goLiveSettings?.platforms?.youtube?.thumbnail !== 'default'
          ? goLiveSettings?.platforms?.youtube?.thumbnail
          : 'default',
      categoryId: goLiveSettings?.platforms?.youtube?.categoryId,
      broadcastId: goLiveSettings?.platforms?.youtube?.broadcastId,
      description: goLiveSettings?.platforms?.youtube?.description,
      privacyStatus: goLiveSettings?.platforms?.youtube?.privacyStatus,
      scheduledStartTime: goLiveSettings?.platforms?.youtube?.scheduledStartTime,
      mode: goLiveSettings?.platforms?.youtube?.mode,
      monetizationEnabled: goLiveSettings?.platforms?.youtube?.monetizationEnabled,
      eligibleForMonetization: goLiveSettings?.platforms?.youtube?.eligibleForMonetization,
    };
    console.log(
      'Setting up dual stream: ',
      JSON.stringify({
        advancedMode: goLiveSettings?.advancedMode,
        settings,
      }),
    );
    // Live output editing currently cannot use dual stream so guard against it
    if (goLiveSettings.liveOutputEditing) {
      return;
    }

    const ytSettings = getDefined(goLiveSettings.platforms.youtube);
    const title = makeVerticalTitle(ytSettings.title);

    const verticalBroadcast = await this.createBroadcast({ ...ytSettings, title });
    const verticalStream = await this.createLiveStream(verticalBroadcast.snippet.title);
    const verticalBoundBroadcast = await this.bindStreamToBroadcast(
      verticalBroadcast.id,
      verticalStream.id,
    );

    await this.updateCategory(verticalBroadcast.id, ytSettings.categoryId!);

    const verticalStreamKey = verticalStream.cdn.ingestionInfo.streamName;
    this.SET_VERTICAL_STREAM_KEY(verticalStreamKey);
    this.SET_VERTICAL_BROADCAST(verticalBoundBroadcast);

    const destinations = cloneDeep(this.streamingService.views.customDestinations);

    const verticalDestination: ICustomStreamDestination = {
      name: title,
      streamKey: verticalStreamKey,
      url: 'rtmp://a.rtmp.youtube.com/live2',
      enabled: true,
      display: 'vertical' as TDisplayType,
      mode: 'portrait' as TOutputOrientation,
      dualStream: true,
    };

    const customDestinations = [...destinations, verticalDestination];

    this.streamSettingsService.setGoLiveSettings({
      customDestinations,
    });

    if (this.streamingService.views.isMultiplatformMode) {
      this.streamSettingsService.setSettings(
        {
          streamType: 'rtmp_custom',
          key: verticalDestination.streamKey,
          server: verticalDestination.url,
        },
        verticalDestination.display,
      );
    } else {
      this.streamSettingsService.setSettings(
        {
          streamType: 'rtmp_custom',
        },
        verticalDestination.display,
      );

      this.streamSettingsService.setSettings(
        {
          key: verticalDestination.streamKey,
          server: verticalDestination.url,
        },
        verticalDestination.display,
      );
    }

    // Temporarily log the vertical stream information for debugging purposes
    console.log(
      'Vertical stream ',
      JSON.stringify({
        verticalBroadcast: this.state.verticalBroadcast.id,
        verticalStream: this.state.verticalBroadcast.contentDetails.boundStreamId,
        verticalBroadcastId: verticalBroadcast.id,
        verticalStreamId: verticalStream.id,
      }),
    );

    this.setPlatformContext('youtube');
  }

  async beforeGoLive(goLiveSettings: IGoLiveSettings, context?: TDisplayType) {
    const ytSettings = getDefined(goLiveSettings.platforms.youtube);

    // If the stream has switched from another device, a new broadcast does not need to be created
    if (goLiveSettings.streamShift && this.streamingService.views.shouldSwitchStreams) {
      await this.setupStreamShiftStream(goLiveSettings);
      return;
    }

    // Make sure the scheduled stream exists and is in the future
    const streamToScheduledBroadcast = !!ytSettings.broadcastId;
    if (ytSettings.scheduledStartTime && !(ytSettings.scheduledStartTime > new Date().getTime())) {
      ytSettings.scheduledStartTime = new Date().getTime();
    }
    // update selected LiveBroadcast with new title and description
    // or create a new LiveBroadcast if there are no broadcasts selected
    let broadcast: IYoutubeLiveBroadcast;
    if (!streamToScheduledBroadcast) {
      broadcast = await this.createBroadcast(ytSettings);

      // Current YT api doesn't let us POST with monetization settings so need to patch it in after creation
      if (ytSettings.monetizationEnabled) {
        await this.updateBroadcast(broadcast.id, ytSettings);
      }
    } else {
      assertIsDefined(ytSettings.broadcastId);
      await this.updateBroadcast(ytSettings.broadcastId, ytSettings);
      broadcast = await this.fetchBroadcast(ytSettings.broadcastId);
      this.usageStatisticsService.actions.recordAnalyticsEvent('ScheduleStream', {
        type: 'StreamToSchedule',
        platform: 'youtube',
        streamId: broadcast.id,
      });
    }

    // create a LiveStream object and bind it with current LiveBroadcast
    let stream: IYoutubeLiveStream;
    if (!broadcast.contentDetails.boundStreamId) {
      stream = await this.createLiveStream(broadcast.snippet.title);
      const b = await this.bindStreamToBroadcast(broadcast.id, stream.id);
    } else {
      stream = await this.fetchLiveStream(broadcast.contentDetails.boundStreamId);
    }

    // set the category
    await this.updateCategory(broadcast.id, ytSettings.categoryId!);

    // setup key and platform type in the OBS settings
    const streamKey = stream.cdn.ingestionInfo.streamName;

    if (!this.streamingService.views.isMultiplatformMode) {
      // Note: This was previously changed to `rtmp_custom` for dual streaming but
      // it now works with `rtmp_common` as well.
      this.streamSettingsService.setSettings(
        {
          platform: 'youtube',
          key: streamKey,
          streamType: 'rtmp_common',
          server: 'rtmp://a.rtmp.youtube.com/live2',
        },
        context,
      );
    }

    // Live output editing is checked first so dual stream is never set up when live output editing is enabled.
    if (goLiveSettings.liveOutputEditing) {
      await this.setupLiveOutputStream(goLiveSettings);
    } else if (ytSettings.display === 'both') {
      try {
        // Prevent rate limit errors by delaying the dual stream setup by 3 seconds
        await Utils.sleep(3000);
        await this.setupDualStream(goLiveSettings);
      } catch (e: unknown) {
        this.createPlatformError(
          e,
          'Error setting up YouTube dual stream',
          'PLATFORM_REQUEST_FAILED',
          () => {
            // Catch and don't throw error to prevent blocking the horizontal stream starting
            // if there is an issue setting up the vertical stream
            this.postNotification(
              'Error setting up YouTube dual stream. Vertical stream not started.',
            );
          },
        );
      }
    }

    // Updating the thumbnail in the stream settings happens when creating the broadcast.
    // This is because the user can still go live even if the thumbnail upload fails,
    // and we want to avoid setting an invalid thumbnail in state.
    if (ytSettings.thumbnail && ytSettings.thumbnail !== 'default') {
      const { thumbnail, ...settings } = ytSettings;
      this.UPDATE_STREAM_SETTINGS({ ...settings, broadcastId: broadcast.id });
    } else {
      this.UPDATE_STREAM_SETTINGS({ ...ytSettings, broadcastId: broadcast.id });
    }

    this.SET_STREAM_ID(stream.id);
    this.SET_STREAM_KEY(streamKey);

    // Temporarily log the horizontal stream information for debugging purposes
    console.log(
      'horizontal stream ',
      JSON.stringify({
        horizontalBroadcast: this.state.settings.broadcastId,
        horizontalStream: this.state.streamId,
        horizontalBroadcastId: broadcast.id,
        horizontalStreamId: stream.id,
      }),
    );

    this.setPlatformContext('youtube');
  }

  async afterStopStream() {
    // TODO: Remove if first fix for Stream Shift with auto-start/auto-stop disabled works
    // Confirm that the Stream Shift stream is stopped
    // if (this.streamingService.views.shouldSwitchStreams) {
    //   const broadcasts = await this.fetchLiveBroadcasts();

    //   if (broadcasts.length) {
    //     const streamShiftBroadcast = broadcasts.find(b => b.id === this.state.settings.broadcastId);

    //     // If for some reason the broadcast is still live, end it
    //     if (streamShiftBroadcast && streamShiftBroadcast.status.lifeCycleStatus === 'live') {
    //       await this.stopBroadcast(streamShiftBroadcast.id);
    //     }
    //   }
    // }

    const destinations = this.streamingService.views.customDestinations.filter(
      dest => dest.streamKey !== this.state.verticalStreamKey,
    );

    this.SET_VERTICAL_BROADCAST({} as IYoutubeLiveBroadcast);
    this.SET_VERTICAL_STREAM_KEY('');
    this.streamSettingsService.setGoLiveSettings({ customDestinations: destinations });
  }

  private getLinkedAccountId(): string {
    const auth = this.userService.state.auth?.platforms?.youtube;
    return auth?.id || auth?.channelId || '';
  }

  /**
   * check that user has enabled live-streaming on their account
   */
  async validatePlatform(): Promise<EPlatformCallResult> {
    const endpoint = 'liveStreams?part=id,snippet&mine=true';
    const url = `${this.apiBase}/${endpoint}`;

    // The request can finish after a logout or an account change, so only write
    // the result if the account that started this validation is still linked.
    const accountId = this.getLinkedAccountId();

    return await this.requestYoutube(url, false)
      .then(() => {
        if (this.getLinkedAccountId() === accountId && !this.state.liveStreamingEnabled) {
          this.SET_ENABLED_STATUS(true);
        }
        return EPlatformCallResult.Success;
      })
      .catch((e: unknown) => {
        if (this.getLinkedAccountId() === accountId && this.state.liveStreamingEnabled) {
          this.SET_ENABLED_STATUS(false);
        }

        // `requestYoutube` already created the stream error and logged it so just return the result
        if (e instanceof StreamError) {
          if (e.status === 401 || e.status === 423 || e.reason === EYoutubeErrorReason.Forbidden) {
            return EPlatformCallResult.TokenExpired;
          }

          if (e.reason === EYoutubeErrorReason.LiveStreamingNotEnabled) {
            return EPlatformCallResult.YoutubeStreamingDisabled;
          }
        }
        return EPlatformCallResult.Error;
      });
  }

  getHeaders(req: IPlatformRequest, authorized = false) {
    return {
      'Content-Type': 'application/json',
      // platformRequest sends only these headers, so keep the caller's (e.g. X-Upload-Content-Length)
      ...(req.headers as Record<string, string>),
      ...(authorized ? { Authorization: `Bearer ${this.oauthToken}` } : {}),
    };
  }

  fetchDefaultDescription(): Promise<string> {
    return this.userService
      .getDonationSettings()
      .then(json =>
        json.settings.autopublish ? `Support the stream: ${json.donation_url} \n` : '',
      );
  }

  protected async fetchViewerCount(): Promise<number> {
    if (!this.state.settings.broadcastId) return 0; // activeChannel is not available when streaming to custom ingest
    const endpoint = 'videos?part=snippet,liveStreamingDetails';
    // eslint-disable-next-line prettier/prettier
    const url = `${this.apiBase}/${endpoint}&id=${this.state.settings.broadcastId}`;
    return this.requestYoutube<{
      items: { liveStreamingDetails: { concurrentViewers: string } }[];
    }>(url).then(
      json =>
        (json.items[0] && parseInt(json.items[0].liveStreamingDetails.concurrentViewers, 10)) || 0,
    );
  }

  async fetchCategories(): Promise<IYoutubeCategory[]> {
    // region should be in "ISO 3166 alpha 2" format
    const locale = this.i18nService.state.locale;
    const region = locale.split('-')[1];
    const endpoint = `${this.apiBase}/videoCategories?part=snippet&regionCode=${region}&locale=${locale}`;
    const collection = await this.requestYoutube<IYoutubeCollection<IYoutubeCategory>>(endpoint);
    return collection.items.filter(category => category.snippet.assignable);
  }

  async fetchLanguages(): Promise<IYoutubeLanguage[]> {
    const locale = this.i18nService.state.locale;
    const endpoint = `${this.apiBase}/i18nLanguages?part=snippet&hl=${locale}`;
    const collection = await this.requestYoutube<IYoutubeCollection<IYoutubeLanguage>>(endpoint);
    return collection.items;
  }

  private async updateCategory(broadcastId: string, categoryId: string) {
    const video = await this.fetchVideo(broadcastId);
    const endpoint = 'videos?part=snippet';

    // we need to re-send snippet data when updating the `video` endpoint
    // otherwise YT will reset all fields in the `snippet` section
    const snippet: Partial<IYoutubeLiveBroadcast['snippet']> = pick(video.snippet, [
      'title',
      'description',
      'tags',
      'defaultAudioLanguage',
      'scheduledStartTime',
    ]);

    // Ensure scheduled start time is in the future
    if (snippet.scheduledStartTime && !(new Date(snippet.scheduledStartTime) > new Date())) {
      snippet.scheduledStartTime = new Date().toISOString();
    }

    // `zxx` is a `Not applicable` language code
    // YouTube API doesn't allow us to set this code
    if (snippet.defaultAudioLanguage === 'zxx') delete snippet.defaultAudioLanguage;

    await this.requestYoutube({
      body: JSON.stringify({
        id: broadcastId,
        snippet: { ...snippet, categoryId },
      }),
      method: 'PUT',
      url: `${this.apiBase}/${endpoint}`,
    });
  }

  async fetchVideo(id: string): Promise<IYoutubeVideo> {
    const endpoint = `videos?id=${id}&part=snippet`;
    const videoCollection = await this.requestYoutube<IYoutubeCollection<IYoutubeVideo>>(
      `${this.apiBase}/${endpoint}`,
    );
    return videoCollection.items[0];
  }

  /**
   * returns perilled data for the GoLive window
   */
  async prepopulateInfo(): Promise<void> {
    const status = await this.validatePlatform();

    // If the user's token has expired, refresh it and try again
    if (status === EPlatformCallResult.TokenExpired) {
      await this.fetchNewToken();
      const status = await this.validatePlatform();

      if (status === EPlatformCallResult.TokenExpired || status === EPlatformCallResult.Error) {
        throwStreamError('YOUTUBE_TOKEN_EXPIRED', { platform: 'youtube' });
      }
    }

    if (status === EPlatformCallResult.Error) {
      throwStreamError('PLATFORM_REQUEST_FAILED', { platform: 'youtube' });
    }

    if (
      !this.state.liveStreamingEnabled ||
      status === EPlatformCallResult.YoutubeStreamingDisabled
    ) {
      throwStreamError('YOUTUBE_STREAMING_DISABLED', { platform: 'youtube' });
    }
    const settings = this.state.settings;
    this.UPDATE_STREAM_SETTINGS({
      description: settings.description || (await this.fetchDefaultDescription()),
    });
    if (!this.state.categories.length) this.SET_CATEGORIES(await this.fetchCategories());
    this.SET_PREPOPULATED(true);
  }

  /**
   * Create a YT broadcast (event) for the future stream
   */
  async scheduleStream(
    scheduledStartTime: number,
    options: IYoutubeStartStreamOptions,
  ): Promise<IYoutubeLiveBroadcast> {
    let broadcast: IYoutubeLiveBroadcast;
    if (!options.broadcastId) {
      // create an new event
      broadcast = await this.createBroadcast({ ...options, scheduledStartTime });
    } else {
      // update an existing event
      broadcast = await this.updateBroadcast(options.broadcastId, {
        ...options,
        scheduledStartTime,
      });
    }
    return broadcast;
  }

  async fetchNewToken(): Promise<void> {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/youtube/token`;
    const headers = authorizedHeaders(this.userService.apiToken!);
    const request = new Request(url, { headers });

    return jfetch<{ access_token: string }>(request).then(response =>
      this.userService.updatePlatformToken('youtube', response.access_token),
    );
  }

  /**
   * update data for the current active broadcast
   */
  async putChannelInfo(options: IYoutubeStartStreamOptions): Promise<void> {
    const broadcastId = this.state.settings.broadcastId;
    assertIsDefined(broadcastId);

    if (this.state.settings.categoryId !== options.categoryId) {
      assertIsDefined(options.categoryId);
      await this.updateCategory(broadcastId, options.categoryId);
    }

    await this.updateBroadcast(broadcastId, options, true);

    if (this.state.verticalBroadcast?.id) {
      const isMidStreamMode = this.streamingService.views.isMidStreamMode;
      await this.updateBroadcast(this.state.verticalBroadcast.id, options, isMidStreamMode, true);
    }
    this.UPDATE_STREAM_SETTINGS({ ...options, broadcastId });
  }

  /**
   * create a new broadcast via API
   */
  private async createBroadcast(
    params: IYoutubeStartStreamOptions & { scheduledStartTime?: number },
  ): Promise<IYoutubeLiveBroadcast> {
    const fields = ['snippet', 'contentDetails', 'status'];
    const endpoint = `liveBroadcasts?part=${fields.join(',')}`;
    const scheduledStartTime = params.scheduledStartTime
      ? new Date(params.scheduledStartTime)
      : new Date();
    const data: IYoutubeLiveBroadcastPatch = {
      snippet: {
        title: params.title,
        scheduledStartTime: scheduledStartTime.toISOString(),
        description: params.description,
      },
      contentDetails: {
        enableAutoStart: params.enableAutoStart,
        enableAutoStop: params.enableAutoStop,
        enableDvr: params.enableDvr,
        projection: params.projection,
        latencyPreference: params.latencyPreference,
      },
      status: {
        privacyStatus: params.privacyStatus,
        selfDeclaredMadeForKids: params.selfDeclaredMadeForKids,
      },
    };

    const broadcast = await this.requestYoutube<IYoutubeLiveBroadcast>({
      body: JSON.stringify(data),
      method: 'POST',
      url: `${this.apiBase}/${endpoint}`,
    });

    // upload thumbnail
    if (params.thumbnail && params.thumbnail !== 'default') {
      try {
        await this.uploadThumbnail(params.thumbnail, broadcast.id);
        this.UPDATE_STREAM_SETTINGS({ thumbnail: params.thumbnail });
      } catch (e: unknown) {
        // Note: we already logged and handled the error in the `uploadThumbnail` method
        this.createPlatformError(
          e,
          'Error uploading thumbnail',
          'YOUTUBE_THUMBNAIL_UPLOAD_FAILED',
          () => {
            const message =
              e instanceof StreamError
                ? [$t('Please upload thumbnail manually on YouTube.'), e.details].join(' ')
                : $t('Please upload thumbnail manually on YouTube.');

            this.notificationsService.actions.push({
              message,
              type: ENotificationType.WARNING,
            });
          },
        );
      }
    }

    return broadcast;
  }

  /**
   * update the broadcast via API
   */
  async updateBroadcast(
    id: string,
    params: Partial<IYoutubeStartStreamOptions>,
    isMidStreamMode = false,
    isVertical = false,
  ): Promise<IYoutubeLiveBroadcast> {
    let broadcast = await this.fetchBroadcast(id);
    const title = params.title && isVertical ? makeVerticalTitle(params.title) : params.title;

    const scheduledStartTime = params.scheduledStartTime
      ? new Date(params.scheduledStartTime)
      : new Date();
    const snippet: Partial<IYoutubeLiveBroadcast['snippet']> = {
      title,
      description: params.description,
      scheduledStartTime: scheduledStartTime.toISOString(),
    };

    const contentDetails: Partial<IYoutubeLiveBroadcast['contentDetails']> = {
      enableAutoStart: isMidStreamMode
        ? broadcast.contentDetails.enableAutoStart
        : params.enableAutoStart,
      enableAutoStop: params.enableAutoStop,
      enableDvr: params.enableDvr,
      enableEmbed: broadcast.contentDetails.enableEmbed,
      projection: isMidStreamMode ? broadcast.contentDetails.projection : params.projection,
      latencyPreference: isMidStreamMode
        ? broadcast.contentDetails.latencyPreference
        : params.latencyPreference,

      // YT requires to setup these options on broadcast update if contentDetails provided
      recordFromStart: broadcast.contentDetails.recordFromStart,
      enableContentEncryption: broadcast.contentDetails.enableContentEncryption,
      startWithSlate: broadcast.contentDetails.startWithSlate,
      monitorStream: {
        enableMonitorStream: broadcast.contentDetails.monitorStream.enableMonitorStream,
        broadcastStreamDelayMs: broadcast.contentDetails.monitorStream.broadcastStreamDelayMs,
      },
    };

    const status: Partial<IYoutubeLiveBroadcast['status']> = {
      ...broadcast.status,
      selfDeclaredMadeForKids: params.selfDeclaredMadeForKids,
      privacyStatus: params.privacyStatus,
    };

    const fields = ['snippet', 'status', 'contentDetails'];

    let monetizationDetails: Partial<IYoutubeLiveBroadcast['monetizationDetails']>;
    if (broadcast.monetizationDetails) {
      fields.push('monetizationDetails');
      this.usageStatisticsService.actions.recordFeatureUsage('YouTubeMonetization');

      const moneyInfo = broadcast.monetizationDetails;
      monetizationDetails = {
        adsMonetizationStatus: isMidStreamMode
          ? moneyInfo?.adsMonetizationStatus
          : this.getMonetizationStatus(params.monetizationEnabled),
      };
      if (!isMidStreamMode && params.monetizationEnabled) {
        monetizationDetails.cuepointSchedule = {
          ...moneyInfo.cuepointSchedule,
          enabled: params.monetizationEnabled,
          ytOptimizedCuepointConfig: 'MEDIUM',
          creatorCuepointConfig: undefined,
        };
      }
    }

    const endpoint = `liveBroadcasts?part=${fields.join(',')}&id=${id}`;
    const body: IYoutubeLiveBroadcastPatch = {
      id,
      snippet,
      contentDetails,
      status,
    };

    if (params.eligibleForMonetization) body.monetizationDetails = monetizationDetails;

    try {
      broadcast = await this.requestYoutube<IYoutubeLiveBroadcast>({
        body: JSON.stringify(body),
        method: 'PUT',
        url: `${this.apiBase}/${endpoint}`,
      });
    } catch (e: unknown) {
      // Intentionally show the error and retry to both notify the user that there was an issue
      // and attempt to correct it to prevent disruption
      this.createPlatformError(
        e,
        'Error updating broadcast',
        'PLATFORM_REQUEST_FAILED',
        async () => {
          // YouTube reports a broadcast as ads-eligible via eligibleForAdsMonetization and
          // then refuses the write if the channel is outside the Partner Program, so the
          // flag cannot be trusted as permission. Ad settings are not worth blocking go
          // live over — drop them and send the rest.
          const isMonetizationRefused =
            e instanceof StreamError && e.reason === 'monetizationDetailsModificationNotAllowed';
          if (!isMonetizationRefused || !body.monetizationDetails) throw e;

          delete body.monetizationDetails;
          const retryFields = fields.filter(field => field !== 'monetizationDetails');
          broadcast = await this.requestYoutube<IYoutubeLiveBroadcast>({
            body: JSON.stringify(body),
            method: 'PUT',
            url: `${this.apiBase}/liveBroadcasts?part=${retryFields.join(',')}&id=${id}`,
          });
        },
      );
    }

    if (!isMidStreamMode) {
      await this.updateCategory(broadcast.id, params.categoryId!);
    }

    // upload thumbnail
    if (params.thumbnail) await this.uploadThumbnail(params.thumbnail, broadcast.id);

    return broadcast;
  }

  async removeBroadcast(id: string) {
    const endpoint = `liveBroadcasts?&id=${id}`;
    await this.requestYoutube<IYoutubeLiveBroadcast>({
      method: 'DELETE',
      url: `${this.apiBase}/${endpoint}`,
    });
  }

  /**
   * The liveStream must be bounded to the Youtube LiveBroadcast before going live
   */
  private bindStreamToBroadcast(
    broadcastId: string,
    streamId: string,
  ): Promise<IYoutubeLiveBroadcast> {
    const fields = ['snippet', 'contentDetails', 'status'];
    const endpoint = `/liveBroadcasts/bind?part=${fields.join(',')}`;
    return this.requestYoutube<IYoutubeLiveBroadcast>({
      method: 'POST',
      // es-lint-disable-next-line prettier/prettier
      url: `${this.apiBase}${endpoint}&id=${broadcastId}&streamId=${streamId}`,
    });
  }

  /**
   * create new LiveStream via API
   * this LiveStream must be bounded to the Youtube LiveBroadcast before going live
   */
  private async createLiveStream(title: string): Promise<IYoutubeLiveStream> {
    const endpoint = 'liveStreams?part=cdn,snippet,contentDetails';
    return this.requestYoutube<IYoutubeLiveStream>(
      {
        url: `${this.apiBase}/${endpoint}`,
        method: 'POST',
        body: JSON.stringify({
          snippet: { title },
          cdn: {
            frameRate: 'variable',
            ingestionType: 'rtmp',
            resolution: 'variable',
          },
          contentDetails: { isReusable: false },
        }),
      },
      false,
    );
  }

  get multichatEnabled(): boolean {
    return this.streamSettingsService.settings.protectedModeEnabled;
  }

  /**
   * Fetch the list of upcoming and active broadcasts
   */
  async fetchEligibleBroadcasts(apply24hFilter = true): Promise<IYoutubeLiveBroadcast[]> {
    const fields = ['snippet', 'contentDetails', 'status'];
    const query = `part=${fields.join(',')}&maxResults=50`;

    // fetch active and upcoming broadcasts simultaneously
    let [activeBroadcasts, upcomingBroadcasts] = await Promise.all([
      (
        await this.requestYoutube<IYoutubeCollection<IYoutubeLiveBroadcast>>(
          `${this.apiBase}/liveBroadcasts?${query}&broadcastStatus=active`,
          false,
        )
      ).items,
      (
        await this.requestYoutube<IYoutubeCollection<IYoutubeLiveBroadcast>>(
          `${this.apiBase}/liveBroadcasts?${query}&broadcastStatus=upcoming`,
          false,
        )
      ).items,
    ]);

    // show active broadcasts only with enableAutoStop=false
    // otherwise it's possible to start streaming to a broadcast when it's transitioning the state to completed
    activeBroadcasts = activeBroadcasts.filter(
      broadcast => !broadcast.contentDetails.enableAutoStop,
    );

    // cap the upcoming broadcasts list depending on the current date
    // unfortunately YT API doesn't provide a way to filter broadcasts by date
    if (apply24hFilter) {
      upcomingBroadcasts = upcomingBroadcasts.filter(broadcast => {
        const timeRange = 1000 * 60 * 60 * 24;
        const maxDate = Date.now() + timeRange;
        const minDate = Date.now() - timeRange;
        const broadcastDate = new Date(broadcast.snippet.scheduledStartTime).valueOf();
        return broadcastDate > minDate && broadcastDate < maxDate;
      });
    }

    return [...activeBroadcasts, ...upcomingBroadcasts];
  }

  /**
   * Fetch the list of all broadcasts
   */
  async fetchBroadcasts(): Promise<IYoutubeLiveBroadcast[]> {
    const fields = ['snippet', 'contentDetails', 'status'];
    const query = `part=${fields.join(',')}&broadcastType=all&mine=true&maxResults=100`;
    const broadcasts = (
      await this.requestYoutube<IYoutubeCollection<IYoutubeLiveBroadcast>>(
        `${this.apiBase}/liveBroadcasts?${query}`,
        false,
      )
    ).items;
    return broadcasts;
  }

  private async fetchBroadcastsByStatus(
    status: TBroadcastStatus,
  ): Promise<IYoutubeLiveBroadcast[]> {
    const fields = ['snippet', 'contentDetails', 'status'];
    const query = `part=${fields.join(',')}`;
    const broadcasts = (
      await this.requestYoutube<IYoutubeCollection<IYoutubeLiveBroadcast>>(
        `${this.apiBase}/liveBroadcasts?${query}&broadcastStatus=${status}&maxResults=100`,
        false,
      )
    ).items;
    return broadcasts;
  }

  private async fetchLiveStream(id: string): Promise<IYoutubeLiveStream> {
    const url = `${this.apiBase}/liveStreams?part=cdn,snippet,contentDetails&id=${id}`;
    return (await this.requestYoutube<{ items: IYoutubeLiveStream[] }>(url, false)).items[0];
  }

  async fetchBroadcast(
    id: string,
    fields = ['snippet', 'contentDetails', 'status', 'monetizationDetails'],
  ): Promise<IYoutubeLiveBroadcast> {
    const filter = `&id=${id}`;
    const query = `part=${fields.join(',')}${filter}&maxResults=1`;
    return (
      await this.requestYoutube<IYoutubeCollection<IYoutubeLiveBroadcast>>(
        `${this.apiBase}/liveBroadcasts?${query}`,
        false,
      )
    ).items[0];
  }

  getMonetizationStatus(val?: boolean) {
    return val ? 'on' : 'off';
  }

  get chatUrl() {
    const broadcastId = this.state.settings.broadcastId;
    if (!broadcastId) return '';
    const mode = this.customizationService.isDarkTheme ? 'night' : 'day';
    const youtubeDomain = mode === 'day' ? 'https://youtube.com' : 'https://gaming.youtube.com';
    return `${youtubeDomain}/live_chat?v=${broadcastId}&is_popout=1`;
  }

  getPostUrl(id: string) {
    return `https://www.youtube.com/watch?v=${id}`;
  }

  /**
   * Returns an IYoutubeStartStreamOptions object for a given broadcastId
   */
  async fetchStartStreamOptionsForBroadcast(
    broadcastId: string,
  ): Promise<IYoutubeStartStreamOptions> {
    const [broadcast, video] = await Promise.all([
      this.fetchBroadcast(broadcastId),
      this.fetchVideo(broadcastId),
    ]);

    const { title, description } = broadcast.snippet;
    const { privacyStatus, selfDeclaredMadeForKids } = broadcast.status;
    const { enableDvr, projection, latencyPreference } = broadcast.contentDetails;
    return {
      broadcastId: broadcast.id,
      title,
      description,
      privacyStatus,
      selfDeclaredMadeForKids,
      enableDvr,
      projection,
      latencyPreference,
      categoryId: video.snippet.categoryId,
      thumbnail: broadcast.snippet.thumbnails.default.url,
      monetizationEnabled: broadcast.monetizationDetails?.adsMonetizationStatus === 'on',
      eligibleForMonetization: broadcast.monetizationDetails?.eligibleForAdsMonetization,
    };
  }

  openYoutubeEnable() {
    remote.shell.openExternal('https://youtube.com/live_dashboard_splash');
  }

  openDashboard() {
    remote.shell.openExternal(this.dashboardUrl);
  }

  get dashboardUrl(): string {
    return `https://studio.youtube.com/video/${this.state.settings.broadcastId}/livestreaming`;
  }

  get streamPageUrl() {
    const nightMode = this.customizationService.isDarkTheme ? 'night' : 'day';
    const youtubeDomain =
      nightMode === 'day' ? 'https://youtube.com' : 'https://gaming.youtube.com';
    return `${youtubeDomain}/watch?v=${this.state.settings.broadcastId}`;
  }

  get verticalStreamPageUrl() {
    if (!this.state.verticalBroadcast?.id) return '';
    const nightMode = this.customizationService.isDarkTheme ? 'night' : 'day';
    const youtubeDomain =
      nightMode === 'day' ? 'https://youtube.com' : 'https://gaming.youtube.com';
    return `${youtubeDomain}/watch?v=${this.state.verticalBroadcast.id}`;
  }

  async uploadThumbnail(base64url: string | 'default', videoId: string) {
    // if `default` passed as the `base64url` then upload from the default image url
    // otherwise convert the passed `base64url` to blob
    const imageUrl =
      base64url !== 'default' ? base64url : `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;

    if (base64url.startsWith('http')) {
      // if non-base64 url passed then image is already uploaded
      // skip uploading
      return;
    }

    const body = await fetch(imageUrl).then(res => res.blob());

    const url = `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${videoId}`;

    await jfetch(url, {
      method: 'POST',
      body,
      headers: { Authorization: `Bearer ${this.oauthToken}` },
    }).catch(e => {
      console.log(`Failed to upload thumbnail. Endpoint: ${url}, Image URL: ${imageUrl}`, e);
      const error = this.createPlatformError(e, { url }, 'YOUTUBE_THUMBNAIL_UPLOAD_FAILED');
      this.throwPlatformError('youtube', error);
    });
  }

  async stopBroadcast(broadcastId: string) {
    // https://www.googleapis.com/youtube/v3/liveBroadcasts/transition
    const endpoint = `liveBroadcasts/transition?id=${broadcastId}&broadcastStatus=complete`;
    return this.requestYoutube<IYoutubeLiveStream>(
      {
        url: `${this.apiBase}/${endpoint}`,
        method: 'POST',
      },
      false,
    );
  }

  fetchFollowers() {
    return this.requestYoutube<{ items: { statistics: { subscriberCount: number } }[] }>(
      `${this.apiBase}/channels?part=statistics&mine=true`,
      false,
    )
      .then(json => Number(json.items[0].statistics.subscriberCount))
      .catch(() => 0);
  }

  async fetchMadeForKidsDefault() {
    return this.requestYoutube<{ items: { status: { selfDeclaredMadeForKids?: boolean } }[] }>(
      `${this.apiBase}/channels?part=status&mine=true`,
      false,
    )
      .then(json => !!json.items[0]?.status?.selfDeclaredMadeForKids)
      .catch(() => false);
  }

  @mutation()
  private SET_STREAM_ID(streamId: string) {
    this.state.streamId = streamId;
  }

  @mutation()
  private SET_VERTICAL_STREAM_KEY(verticalStreamKey: string) {
    this.state.verticalStreamKey = verticalStreamKey;
  }

  @mutation()
  private SET_VERTICAL_BROADCAST(broadcast: IYoutubeLiveBroadcast) {
    this.state.verticalBroadcast = broadcast;
  }

  @mutation()
  private SET_CATEGORIES(categories: IYoutubeCategory[]) {
    this.state.categories = categories;
  }
}
