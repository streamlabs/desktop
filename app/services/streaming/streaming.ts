import Vue from 'vue';
import { mutation, StatefulService } from 'services/core/stateful-service';
import {
  EOutputCode,
  Global,
  EOutputSignal,
  AudioTrackFactory,
  AdvancedStreamingFactory,
  SimpleStreamingFactory,
  EnhancedBroadcastingSimpleStreamingFactory,
  EnhancedBroadcastingAdvancedStreamingFactory,
  ServiceFactory,
  VideoEncoderFactory,
  AudioEncoderFactory,
  DelayFactory,
  ReconnectFactory,
  NetworkFactory,
  ISimpleStreaming,
  IAdvancedStreaming,
  IEnhancedBroadcastingSimpleStreaming,
  IEnhancedBroadcastingAdvancedStreaming,
  IAdvancedRecording,
  IAdvancedReplayBuffer,
  ISimpleRecording,
  ISimpleReplayBuffer,
  IService,
  AdvancedRecordingFactory,
  SimpleRecordingFactory,
  AdvancedReplayBufferFactory,
  SimpleReplayBufferFactory,
  EScaleType,
} from '../../../obs-api';
import { Inject } from 'services/core/injector';
import moment from 'moment';
import padStart from 'lodash/padStart';
import {
  findPlatformCodecIncompatibility,
  IOutputSettings,
  IPlatformCodecIncompatibility,
  OutputSettingsService,
  SettingsService,
  videoCodecLabel,
} from 'services/settings';
import { WindowsService } from 'services/windows';
import { Subject } from 'rxjs';
import {
  ERecordingState,
  EReplayBufferState,
  EStreamingState,
  IGoLiveSettings,
  IStreamInfo,
  IStreamingServiceApi,
  IStreamingServiceState,
  IStreamSettings,
  TDisplayOutput,
  TGoLiveChecklistItemState,
} from './streaming-api';
import { UsageStatisticsService } from 'services/usage-statistics';
import { $t } from 'services/i18n';
import {
  getPlatformService,
  platformLabels,
  TPlatform,
  TStartStreamOptions,
} from 'services/platforms';
import { UserService } from 'services/user';
import {
  ENotificationSubType,
  ENotificationType,
  INotification,
  NotificationsService,
} from 'services/notifications';
import {
  IEncoderProfile,
  VideoEncodingOptimizationService,
} from 'services/video-encoding-optimizations';
import { VideoSettingsService, TDisplayType } from 'services/settings-v2/video';
import {
  getDestinationId,
  ICustomStreamDestination,
  StreamSettingsService,
  TDestinationId,
} from '../settings/streaming';
import { IStreamShiftTarget, RestreamService } from 'services/restream';
import Utils from 'services/utils';
import cloneDeep from 'lodash/cloneDeep';
import isEqual from 'lodash/isEqual';
import {
  createStreamError,
  IStreamError,
  StreamError,
  TStreamErrorType,
  formatUnknownErrorMessage,
  formatStreamErrorMessage,
  throwStreamError,
} from './stream-error';
import { authorizedHeaders } from 'util/requests';
import { HostsService } from '../hosts';
import { assertIsDefined, getDefined } from 'util/properties-type-guards';
import { StreamInfoView } from './streaming-view';
import { isCommonTwitchService } from './stream-destination';
import { GrowService } from 'services/grow/grow';
import * as remote from '@electron/remote';
import { RecordingModeService } from 'services/recording-mode';
import { MarkersService } from 'services/markers';
import { byOS, OS } from 'util/operating-systems';
import { DualOutputService } from 'services/dual-output';
import { capitalize } from 'lodash';
import { TwitchService, YoutubeService } from 'app-services';
import { EOBSOutputType, EOBSOutputSignal, IOBSOutputSignalInfo } from 'services/core/signals';
import { SignalsService } from 'services/signals-manager';
import { TSocketEvent } from 'services/websocket';
import { HighlighterService } from 'services/highlighter';
import {
  RESOLUTION_CHANGE_NOTIFICATION_CODE,
  createResolutionChangeNotification,
} from './enhanced-broadcasting-notifications';
import {
  canDestroyDisplayOutputContext,
  isDisplayOutputContext,
  shouldStopDisplayContextBeforeDestroy as shouldStopDisplayOutputContextBeforeDestroy,
  shouldStopStreamingContext as shouldStopStreamingOutputContext,
  TStreamingDisplay,
} from './output-context';
import { videoOutputCoordinator } from 'services/video-output-coordinator';
import { autoOptimizerStandardOutputForDisplay } from './auto-optimizer-profile-policy';
import { EAvailableFeatures, IncrementalRolloutService } from 'services/incremental-rollout';
import { createStreamingSignalHandler } from './streaming-output-lifecycle';

type TOBSOutputType = 'streaming' | 'recording' | 'replayBuffer';
type TOutputContext = TDisplayType | 'enhancedBroadcasting';

interface IOutputContext {
  streaming:
    | ISimpleStreaming
    | IAdvancedStreaming
    | IEnhancedBroadcastingSimpleStreaming
    | IEnhancedBroadcastingAdvancedStreaming
    | null;
  recording: ISimpleRecording | IAdvancedRecording | null;
  replayBuffer: ISimpleReplayBuffer | IAdvancedReplayBuffer | null;
}

interface IStreamingContextSettings {
  output: TDisplayOutput;
  audioTrack?: number;
  start?: boolean;
  context?: TOutputContext;
  isEnhancedBroadcasting?: boolean;
}

interface IRecordingContextSettings {
  display: TDisplayType;
  audioTrack: number;
  start?: boolean;
}

interface IReplayBufferContextSettings {
  display: TDisplayType;
  audioTrack: number;
}

interface IValidateOutputSettings {
  display: TDisplayType;
  type: 'streaming' | 'recording';
  audioTrack: number;
  context?: TOutputContext;
  start?: boolean;
  isEnhancedBroadcasting?: boolean;
}

interface IStreamOutputSettings {
  key: string;
  streamType: string;
  service: string;
  server: string;
}

const outputType = (type: EOBSOutputType) =>
  ({
    [EOBSOutputType.Streaming]: $t('Streaming'),
    [EOBSOutputType.Recording]: $t('Recording'),
    [EOBSOutputType.ReplayBuffer]: $t('Replay Buffer'),
    [EOBSOutputType.VirtualCam]: $t('Virtual Cam'),
  }[type]);

export class StreamingService
  extends StatefulService<IStreamingServiceState>
  implements IStreamingServiceApi {
  @Inject() private streamSettingsService: StreamSettingsService;
  @Inject() private outputSettingsService: OutputSettingsService;
  @Inject() private windowsService: WindowsService;
  @Inject() private usageStatisticsService: UsageStatisticsService;
  @Inject() private notificationsService: NotificationsService;
  @Inject() private userService: UserService;
  @Inject() private videoEncodingOptimizationService: VideoEncodingOptimizationService;
  @Inject() private restreamService: RestreamService;
  @Inject() private hostsService: HostsService;
  @Inject() private growService: GrowService;
  @Inject() private recordingModeService: RecordingModeService;
  @Inject() private videoSettingsService: VideoSettingsService;
  @Inject() private markersService: MarkersService;
  @Inject() private dualOutputService: DualOutputService;
  @Inject() private youtubeService: YoutubeService;
  @Inject() private settingsService: SettingsService;
  @Inject() private signalsService: SignalsService;
  @Inject() private highlighterService: HighlighterService;
  @Inject() private incrementalRolloutService: IncrementalRolloutService;

  streamingStatusChange = new Subject<EStreamingState>();
  recordingStatusChange = new Subject<ERecordingState>();
  replayBufferStatusChange = new Subject<EReplayBufferState>();
  replayBufferFileWrite = new Subject<string>();
  streamInfoChanged = new Subject<StreamInfoView<any>>();
  signalInfoChanged = new Subject<IOBSOutputSignalInfo>();
  latestRecordingPath = new Subject<string>();
  streamErrorCreated = new Subject<string>();
  streamShiftEvent = new Subject<TSocketEvent>();

  // Dummy subscription for stream deck
  streamingStateChange = new Subject<void>();

  powerSaveId: number;

  /**
   * For live output editing, prevent teardown of live streaming contexts when one of the displays
   * is being added or removed mid-stream
   */
  private isUpdatingHorizontalStream: boolean = false;
  private isUpdatingVerticalStream: boolean = false;
  /**
   * For live output editing, track displays whose streaming instance is being created mid-stream
   * to prevent triggering the full start streaming flow while the user is already live
   */
  private addingDisplayTargets = new Set<TDisplayType>();
  private numInstances: number = 0;

  private resolveStartStreaming: Function = () => {};
  private rejectStartStreaming: Function = () => {};

  private contexts: {
    horizontal: IOutputContext;
    vertical: IOutputContext;
    enhancedBroadcasting: Partial<IOutputContext>;
  } = {
    horizontal: {
      streaming: null,
      recording: null,
      replayBuffer: null,
    },
    vertical: {
      streaming: null,
      recording: null,
      replayBuffer: null,
    },
    enhancedBroadcasting: {
      streaming: null,
    },
  };
  // Track only services assigned here so retained restarts and teardown can release them.
  private streamingServices = new WeakMap<object, IService>();

  static initialState: IStreamingServiceState = {
    status: {
      horizontal: {
        streaming: EStreamingState.Offline,
        streamingTime: new Date().toISOString(),
        recording: ERecordingState.Offline,
        recordingTime: new Date().toISOString(),
        replayBuffer: EReplayBufferState.Offline,
        replayBufferTime: new Date().toISOString(),
      },
      vertical: {
        streaming: EStreamingState.Offline,
        streamingTime: new Date().toISOString(),
        recording: ERecordingState.Offline,
        recordingTime: new Date().toISOString(),
        replayBuffer: EReplayBufferState.Offline,
        replayBufferTime: new Date().toISOString(),
      },
    },
    streamingStatus: EStreamingState.Offline,
    streamingStatusTime: new Date().toISOString(),
    recordingStatus: ERecordingState.Offline,
    recordingStatusTime: new Date().toISOString(),
    replayBufferStatus: EReplayBufferState.Offline,
    replayBufferStatusTime: new Date().toISOString(),
    selectiveRecording: false,
    dualOutputMode: false,
    enhancedBroadcasting: false,
    info: {
      settings: null,
      lifecycle: 'empty',
      error: null,
      warning: '',
      checklist: {
        applyOptimizedSettings: 'not-started',
        twitch: 'not-started',
        youtube: 'not-started',
        tiktok: 'not-started',
        kick: 'not-started',
        patreon: 'not-started',
        facebook: 'not-started',
        twitter: 'not-started',
        instagram: 'not-started',
        destination: 'not-started',
        setupMultistream: 'not-started',
        setupDualOutput: 'not-started',
        startVideoTransmission: 'not-started',
      },
    },
  };

  init() {
    this.signalsService.addCallback((info: IOBSOutputSignalInfo) => {
      this.signalInfoChanged.next(info);
    });

    // watch for StreamInfoView at emit `streamInfoChanged` event if something has been hanged there
    this.store.watch(
      () => {
        this.views.chatUrl; // read `chatUrl` to tell vuex that this computed property is reactive
        return this.views;
      },
      val => {
        // show the error if child window is closed
        if (
          val.info.error &&
          !this.windowsService.state.child.isShown &&
          this.streamSettingsService.protectedModeEnabled
        ) {
          this.showGoLiveWindow();
        }
        this.streamInfoChanged.next(val);
      },
      {
        deep: true,
      },
    );

    this.settingsService.settingsUpdated.subscribe(patch => {
      // Update the replay buffer duration if the setting has been changed while active
      if (patch?.Output?.RecRBTime && this.isReplayBufferActive) {
        for (const contextName in this.contexts) {
          const display = contextName as TDisplayType;
          if (
            this.isAdvancedReplayBuffer(this.contexts[display].replayBuffer) ||
            this.isSimpleReplayBuffer(this.contexts[display].replayBuffer)
          ) {
            this.contexts[display].replayBuffer.duration = patch.Output.RecRBTime;
          }
        }
      }
    });
  }

  get views() {
    return new StreamInfoView(this.state);
  }

  /**
   * sync the settings from platforms with the local state
   */
  async prepopulateInfo() {
    const platforms = this.views.enabledPlatforms;

    this.UPDATE_STREAM_INFO({ lifecycle: 'prepopulate', error: null });

    // prepopulate settings for all platforms in parallel mode
    await Promise.all(
      platforms.map(async platform => {
        const service = getPlatformService(platform);

        // check eligibility for restream
        // primary platform is always available to stream into
        // prime users are eligible for streaming to any platform
        const primeRequired = this.isPrimeRequired(platform);

        if (primeRequired) {
          this.setError('PRIME_REQUIRED');
          this.UPDATE_STREAM_INFO({ lifecycle: 'empty' });
          return;
        }

        try {
          await service.prepopulateInfo();
        } catch (e: unknown) {
          // cast all PLATFORM_REQUEST_FAILED errors to PREPOPULATE_FAILED
          if (e instanceof StreamError) {
            e.type =
              (e.type as TStreamErrorType) === 'PLATFORM_REQUEST_FAILED'
                ? 'PREPOPULATE_FAILED'
                : e.type || 'UNKNOWN_ERROR';

            this.setError(e, platform);
          } else {
            this.setError('PREPOPULATE_FAILED', platform);
          }

          this.UPDATE_STREAM_INFO({ lifecycle: 'empty' });
          return;
        }
      }),
    );

    // successfully prepopulated
    this.UPDATE_STREAM_INFO({ lifecycle: 'waitForNewSettings' });
  }

  /**
   * Determine if platform requires an ultra subscription for streaming
   */
  isPrimeRequired(platform: TPlatform): boolean {
    const { isPrime } = this.userService;

    // Default branch has been changed to required (true) to avoid logic issues
    if (isPrime) {
      return false;
    }

    // users that used multistream+tiktok for free before can always stream to tiktok
    if (platform === 'tiktok' && this.restreamService.tiktokGrandfathered) {
      return false;
    }

    // users should be able to stream to their primary
    if (this.views.isPrimaryPlatform(platform)) {
      return false;
    } else {
      // grandfathered users allowed to stream Twitch/Youtube (primary) + FB
      const primaryPlatform = this.userService.state.auth?.primaryPlatform;

      const allowFacebook =
        isEqual([primaryPlatform, platform], ['twitch', 'facebook']) ||
        isEqual([primaryPlatform, platform], ['youtube', 'facebook']);

      if (this.restreamService.facebookGrandfathered && allowFacebook) {
        return false;
      }
    }

    if (!isPrime && this.views.enabledPlatforms.length <= 2) {
      return false;
    }

    return true;
  }

  /**
   * Make a transition to Live
   */
  async goLive(newSettings?: IGoLiveSettings) {
    /**
     * VALIDATE STREAM SETTINGS
     */
    // Ensure valid encoders for logged out users
    if (!this.userService.isLoggedIn) {
      this.settingsService.validateEncoders();
    }

    /**
     * SET TARGET GO LIVE SETTINGS
     */
    // To ensure that the correct chat renders if dual streaming Twitch, make sure that Twitch is the primary platform
    if (
      this.userService.state.auth?.primaryPlatform !== 'twitch' &&
      this.views.isTwitchDualStreaming &&
      !this.views.shouldSetupRestream
    ) {
      this.userService.setPrimaryPlatform('twitch');
    }

    // Only a Twitch destination may use Twitch's metadata API in unprotected mode.
    if (
      !this.userService.isLoggedIn ||
      (!this.views.protectedModeEnabled && !this.views.isTwitchUnprotectedStream)
    ) {
      await this.finishStartStreaming();
      return;
    }

    // clear the current stream info
    this.RESET_STREAM_INFO();

    // if settings are not provided then GoLive window has been not shown
    // consider this as unattendedMode
    const unattendedMode = !newSettings;

    // use default settings if no new settings provided
    const settings = newSettings || cloneDeep(this.views.savedSettings);

    // For the Stream Shift, match remote targets to local targets
    if (
      settings.streamShift &&
      this.restreamService.views.hasStreamShiftTargets &&
      !this.restreamService.views.streamShiftForceGoLive
    ) {
      await this.restreamService.fetchTargetData();

      const targets: TPlatform[] = this.restreamService.views.streamShiftTargets.reduce(
        (platforms: TPlatform[], target: IStreamShiftTarget) => {
          if (target.platform !== 'relay') {
            platforms.push(target.platform as TPlatform);
          }
          return platforms;
        },
        [],
      );

      this.views.linkedPlatforms.forEach(p => {
        // Enable platform for go live checks, except for YouTube because running YouTube's
        // go live check will create an additional broadcast

        if (!settings.platforms[p]) return;

        if (targets.includes(p)) {
          settings.platforms[p].enabled = true;
        } else {
          settings.platforms[p].enabled = false;
        }
      });

      // make sure one of the platforms going live is a primary platform
      if (!targets.some(p => p === this.userService.state.auth?.primaryPlatform)) {
        this.userService.setPrimaryPlatform(targets[0]);
      }
    }

    // Canvas edits are batched; finish their transaction before capturing video
    // contexts or starting platform setup.
    await this.videoSettingsService.flushPendingCanvasSettings();

    /**
     * SET CUSTOM DESTINATIONS SETTINGS
     */
    settings.customDestinations.forEach(destination => {
      // only update enabled custom destinations
      if (!destination.enabled) return;

      if (!destination.display) {
        // set display to horizontal by default if it does not exist
        destination.display = 'horizontal';
      }

      // preserve user's dual output display setting but correctly go live to custom destinations in single output mode
      const display = this.views.isDualOutputMode ? destination.display : 'horizontal';

      destination.video = this.videoSettingsService.contexts[display];
      destination.mode = display === 'horizontal' ? 'landscape' : 'portrait';
    });

    // Persist enabled platforms for the next app start, but never persist the
    // optimizer profile. It is valid only for the exact outputs and destinations
    // confirmed for this stream.
    const persistedGoLiveSettings = cloneDeep(settings);
    delete persistedGoLiveSettings.autoOptimizerProfile;
    this.streamSettingsService.setSettings({ goLiveSettings: persistedGoLiveSettings });

    // save current settings in store so we can re-use them if something will go wrong
    this.SET_GO_LIVE_SETTINGS(settings);

    // show the GoLive checklist
    this.UPDATE_STREAM_INFO({ lifecycle: 'runChecklist' });

    // all platforms to stream
    const platforms = this.views.enabledPlatforms;

    // Fail before any platform is set up (broadcasts created, stream keys fetched) when a
    // target cannot accept the selected codec. OSN only catches this for `rtmp_common`
    // services; `rtmp_custom` platforms like Kick otherwise start and then reconnect forever.
    // Checked again after the optimized profile is applied, since that can change the encoder.
    this.throwIfPlatformCodecIncompatible(platforms);

    /**
     * SET PLATFORM STREAM SETTINGS
     */

    for (const platform of platforms) {
      await this.setPlatformSettings(platform, settings, unattendedMode);

      // Handle rendering a prompt for enabling permissions to generate a stream key for Kick
      if (this.state.info.error?.type === 'KICK_STREAM_KEY_MISSING') return;
    }

    /**
     * Saved any settings updated during the `beforeGoLive` process for the platforms.
     * This is important for dual streaming and multistreaming.
     */
    const refreshedSettings = this.views.savedSettings;
    refreshedSettings.autoOptimizerProfile = settings.autoOptimizerProfile;
    this.SET_GO_LIVE_SETTINGS(refreshedSettings);

    /**
     * SET DUAL OUTPUT SETTINGS
     */
    if (this.views.isDualOutputMode) {
      try {
        await this.runCheck('setupDualOutput', async () => {
          // Hotkeys and API clients can start without the Go Live window's display check.
          if (!platforms.length && !this.views.hasValidDisplayAssignment) {
            throwStreamError(
              'DUAL_OUTPUT_SETUP_FAILED',
              undefined,
              $t(
                'To use Dual Output you must stream to at least one horizontal and one vertical platform.',
              ),
            );
          }

          // If a custom destination is enabled for single streaming to the vertical display
          // move the OBS context to custom ingest mode (when multistreaming this is
          // handled by the restream service). Get the current settings for custom destinations
          // because they may have been updated in the beforeGoLive platform hooks
          const currentCustomDestinations = this.views.settings.customDestinations;

          const horizontalCustomDestinations = this.views.settings.customDestinations.filter(
            d => d.enabled && d.display === 'horizontal',
          );

          if (horizontalCustomDestinations.length) {
            // If the horizontal display only has one target and it is a custom destination,
            // the horizontal stream should be migrated to custom ingest mode.
            if (horizontalCustomDestinations.length === 1) {
              this.streamSettingsService.setSettings(
                {
                  streamType: 'rtmp_custom',
                },
                'horizontal' as TDisplayType,
              );

              currentCustomDestinations.forEach(destination => {
                if (!destination.enabled || destination.display !== 'horizontal') return;

                this.streamSettingsService.setSettings(
                  {
                    key: destination.streamKey,
                    server: destination.url,
                  },
                  'horizontal' as TDisplayType,
                );

                destination.video = this.videoSettingsService.contexts.horizontal;
              });
            }

            const updatedSettings = cloneDeep({ ...settings, currentCustomDestinations });
            delete updatedSettings.autoOptimizerProfile;
            this.streamSettingsService.setSettings({ goLiveSettings: updatedSettings });
          }

          // If the vertical display only has one target and it is a custom destination,
          // the vertical stream should be migrated to custom ingest mode.
          const isVerticalCustomDestination =
            this.views.activeDisplayDestinations.vertical.length === 1 &&
            this.views.activeDisplayPlatforms.vertical.length === 0;

          // Alternatively, if the vertical display only has one target and it is for a dual stream
          // the vertical stream should be migrated to custom ingest mode.
          const isVerticalDualStreamDestination =
            this.views.hasDualStream &&
            this.views.activeDisplayPlatforms.vertical.length === 1 &&
            this.views.activeDisplayDestinations.vertical.length === 0;

          if (isVerticalCustomDestination || isVerticalDualStreamDestination) {
            // set the OBS context to custom ingest mode in order to update settings
            this.streamSettingsService.setSettings(
              {
                streamType: 'rtmp_custom',
              },
              'vertical' as TDisplayType,
            );

            currentCustomDestinations.forEach(destination => {
              if (!destination.enabled || destination.display !== 'vertical') return;

              this.streamSettingsService.setSettings(
                {
                  key: destination.streamKey,
                  server: destination.url,
                },
                'vertical' as TDisplayType,
              );

              destination.video = this.videoSettingsService.contexts.vertical;
            });

            const updatedSettings = cloneDeep({ ...settings, currentCustomDestinations });
            delete updatedSettings.autoOptimizerProfile;
            this.streamSettingsService.setSettings({ goLiveSettings: updatedSettings });
          }

          await Promise.resolve();
        });
      } catch (e: unknown) {
        const errorType = this.handleTypedStreamError(
          e,
          'DUAL_OUTPUT_SETUP_FAILED',
          'Failed to setup dual output',
        );
        throwStreamError(errorType);
      }

      // record dual output usage
      const horizontalStream = this.views.horizontalStream;
      const verticalStream = this.views.verticalStream;

      const allPlatforms = this.views.enabledPlatforms;
      const allDestinations = this.views.customDestinations
        .filter(dest => dest.enabled)
        .map(dest => dest.url);

      if (Utils.isDevMode()) {
        console.log(
          'Dual Output Setup\n',
          'Platforms:',
          JSON.stringify(allPlatforms),
          '\n',
          'Destinations:',
          JSON.stringify(allDestinations),
          '\n',
          'Horizontal:',
          JSON.stringify(horizontalStream),
          '\n',
          'Vertical',
          JSON.stringify(verticalStream),
        );
      }

      this.usageStatisticsService.recordAnalyticsEvent('DualOutput', {
        type: 'StreamingDualOutput',
        platforms: JSON.stringify(allPlatforms),
        destinations: JSON.stringify(allDestinations),
        horizontal: JSON.stringify(horizontalStream),
        vertical: JSON.stringify(verticalStream),
      });
    }

    /**
     * SET MULTISTREAM SETTINGS
     */
    if (this.views.shouldSetupRestream) {
      // In single output mode, this sets up multistreaming
      // In dual output mode, this sets up streaming displays to multiple targets

      const checkName = this.views.isMultiplatformMode ? 'setupMultistream' : 'setupDualOutput';
      const errorType = this.views.isMultiplatformMode
        ? 'RESTREAM_DISABLED'
        : 'DUAL_OUTPUT_RESTREAM_DISABLED';
      const failureType = this.views.isMultiplatformMode
        ? 'RESTREAM_SETUP_FAILED'
        : 'DUAL_OUTPUT_SETUP_FAILED';

      if (Utils.isDevMode()) {
        console.log(
          'Restream Setup\n',
          'Displays:',
          this.views.displaysToRestream,
          '\n',
          'Horizontal:',
          this.views.horizontalStream,
          '\n',
          'Vertical',
          this.views.verticalStream,
        );
      }

      // check the Restream service is available
      let ready = false;
      try {
        await this.runCheck(
          checkName,
          async () => (ready = await this.restreamService.checkStatus()),
        );
      } catch (e: unknown) {
        // don't set error to allow multistream setup to continue in go live window
        console.error('Error fetching restreaming service', e);
      }

      // Assume restream is down
      if (!ready) {
        console.error('Restream service is not available');
        this.setError(errorType);
        throwStreamError(errorType);
      }

      // Handle allowing users to bypass platform setup errors and still multistream
      if (this.state.info.error !== null) {
        console.error('Setup platform error, prompting user to bypass', this.state.info.error);

        const error = this.handleTypedStreamError(
          this.state.info.error,
          errorType,
          this.state.info.error.message,
          this.state.info.error.platform,
        );

        throwStreamError(error);
      }

      // update restream settings
      try {
        await this.runCheck(checkName, async () => {
          // enable restream on the backend side
          await this.restreamService.setEnabled(true);

          await this.restreamService.beforeGoLive();
        });
      } catch (e: unknown) {
        console.log('Restream setup failed', e);
        const errorType = this.handleTypedStreamError(
          e,
          failureType,
          $t('Failed to setup restream'),
        );

        throwStreamError(errorType);
      }
    }

    // apply optimized settings
    const optimizer = this.videoEncodingOptimizationService;
    if (optimizer.state.useOptimizedProfile && settings.optimizedProfile) {
      const profile =
        unattendedMode && optimizer.canApplyProfileFromCache()
          ? optimizer.state.lastSelectedProfile
          : settings.optimizedProfile;

      // A profile is fetched for the encoder selected at that time, and applying it writes
      // that encoder back. If the encoder has changed since (e.g. "Use H.264 Codec" after an
      // HEVC profile loaded, or a fetch that resolved after the switch), the profile is stale:
      // skip it rather than undo the switch.
      if (this.isOptimizedProfileForCurrentEncoder(profile)) {
        optimizer.applyProfile(profile);
        await this.runCheck('applyOptimizedSettings');
      } else {
        console.log('Skipping optimized profile fetched for a different encoder', profile.encoder);
      }

      // Validate the encoder that will actually start.
      this.throwIfPlatformCodecIncompatible(platforms);
    }

    // start video transmission
    try {
      await this.runCheck('startVideoTransmission', () => this.finishStartStreaming());
    } catch (e: unknown) {
      console.error('Error starting video transmission: ', e);

      // The platform streams were started during setup. An output error already ended them
      // and reset the stream info, so only end them here when it did not.
      if (this.state.info.lifecycle !== 'empty') this.finishPlatformStreams();

      // A blank stream key or server url fails here as a bare `UNKNOWN_ERROR`, which tells the
      // user nothing. Name the missing field instead when that is what went wrong.
      const missingSetting = this.getMissingStreamSetting();

      let failureType: TStreamErrorType = 'UNKNOWN_ERROR';
      if (e && (e as any).message && (e as any).message.includes('encoder')) {
        failureType = 'INVALID_ENCODER';
      } else if (missingSetting) {
        failureType = missingSetting === 'key' ? 'STREAM_KEY_MISSING' : 'STREAM_SERVER_MISSING';
      }

      const errorType = this.handleTypedStreamError(
        e,
        failureType,
        $t('Failed to start video transmission'),
      );

      throwStreamError(errorType);
    }

    // check if we should show the waring about the disabled Auto-start
    if (settings.platforms.youtube?.enabled && !settings.platforms.youtube.enableAutoStart) {
      this.SET_WARNING('YT_AUTO_START_IS_DISABLED');
    }

    // all done
    if (this.getIsStreamingStatus(EStreamingState.Live)) {
      this.UPDATE_STREAM_INFO({ lifecycle: 'live' });
      this.createGameAssociation(this.views.game);
      this.recordAfterStreamStartAnalytics(settings);
    }
  }

  async setPlatformSettings(
    platform: TPlatform,
    settings: IGoLiveSettings,
    unattendedMode: boolean,
    failOnError: boolean = false,
  ) {
    const service = getPlatformService(platform);

    // In dual output mode, assign context by platform display
    // In single output mode, assign context to 'horizontal' by default
    const display = this.views.isDualOutputMode
      ? this.views.getPlatformDisplayType(platform)
      : 'horizontal';

    try {
      const isStreamShiftStream = this.restreamService.views.hasStreamShiftTargets;
      // If this is a Stream Shift stream switching from another device, populate the
      // Stream Shift stream's settings to the platforms
      if (isStreamShiftStream) {
        const streamShiftSettings = this.restreamService.getTargetLiveData(platform);

        if (streamShiftSettings) {
          settings.streamShiftSettings = streamShiftSettings;
        }
      }

      const settingsForPlatform =
        !this.views.isDualOutputMode &&
        platform === 'twitch' &&
        unattendedMode &&
        !isStreamShiftStream
          ? undefined
          : settings;

      // Note: Enhanced broadcasting setting persist in two places during the go live flow:
      // in the Twitch service and in osn. The setting in the Twitch service is persisted
      // between streams in order to restore the user's preferences for when they go live with
      // Twitch dual stream, which requires enhanced broadcasting to be enabled. The setting
      // in osn is what actually determines if the stream will use enhanced broadcasting.
      if (platform === 'twitch') {
        // Enhanced broadcasting is unavailable while live output editing is enabled because it
        // uses its own video context and stream, which cannot be edited mid-stream.
        // It is also unavailable during a stream shift, which always goes out through the
        // restream service.
        const isEnhancedBroadcasting =
          (this.views.protectedModeEnabled ||
            isCommonTwitchService(this.streamSettingsService.settings)) &&
          !this.views.isLiveOutputEditingEnabled &&
          !this.views.isStreamShiftMode &&
          (this.views.isTwitchDualStreamEnabled ||
            settings.platforms.twitch?.isEnhancedBroadcasting ||
            false);

        this.SET_ENHANCED_BROADCASTING(isEnhancedBroadcasting);
      }

      // don't update settings for twitch in unattendedMode
      await this.runCheck(platform, () => service.beforeGoLive(settingsForPlatform, display));
    } catch (e: unknown) {
      const errorType = this.handleSetupPlatformError(e, platform);

      // if TikTok is the only platform going live and the user is banned, prevent the stream from attempting to start
      if (
        e instanceof StreamError &&
        e.type === 'TIKTOK_USER_BANNED' &&
        this.views.enabledPlatforms.length === 1
      ) {
        throwStreamError('TIKTOK_USER_BANNED', { ...e, platform: 'tiktok' });
      }

      // Handle rendering a prompt for enabling permissions to generate a stream key for Kick
      if (errorType === 'KICK_STREAM_KEY_MISSING') {
        throwStreamError('KICK_STREAM_KEY_MISSING', { platform: 'kick' });
      }

      // YouTube service unavailable due to a backend error returned from YouTube. Because this is a backend error
      // from the YouTube API itself, the user needs to toggle off YouTube in order to go live
      if (errorType === 'YOUTUBE_UNAVAILABLE') {
        throwStreamError('YOUTUBE_UNAVAILABLE', { platform: 'youtube' });
      }

      // To prevent users from being blocked by livestreaming from a single platform failing to
      // set up. Users can elect to bypass the error and go live anyways. To prevent the go live
      // checklist from being stopped too soon, only stop if no displays are multistreaming.
      //
      // `failOnError` opts out of that for a target added mid-stream, where that platform is the
      // whole operation rather than one of several going live. Continuing would add a restream
      // target built from the stream key the failed `beforeGoLive` never set, leaving the user
      // live to an address that goes nowhere with no indication anything went wrong.
      // Rethrow the original error so the reason the platform failed survives to the user.
      if (failOnError || !this.views.shouldSetupRestream) {
        if (e instanceof StreamError) throw e;
        throwStreamError(errorType);
      }
    }
  }

  handleSetupPlatformError(e: unknown, platform: TPlatform): TStreamErrorType {
    let type = 'SETTINGS_UPDATE_FAILED' as TStreamErrorType;

    // cast all PLATFORM_REQUEST_FAILED errors to SETTINGS_UPDATE_FAILED
    if (e instanceof StreamError) {
      e.type =
        (e.type as TStreamErrorType) === 'PLATFORM_REQUEST_FAILED'
          ? 'SETTINGS_UPDATE_FAILED'
          : e.type || 'UNKNOWN_ERROR';
      type = e.type;
      this.setError(e, platform);
    } else {
      this.setError(type, platform);
    }

    console.error('Error setting up platform', platform, type, e);

    return type;
  }

  private recordAfterStreamStartAnalytics(settings: IGoLiveSettings) {
    if (settings.customDestinations.filter(dest => dest.enabled).length) {
      this.usageStatisticsService.recordFeatureUsage('CustomStreamDestination');
      this.usageStatisticsService.recordAnalyticsEvent('StreamCustomDestinations', {
        type: 'stream',
        destinations: this.views.enabledCustomDestinationHosts,
      });
    }

    // send analytics for Facebook
    if (settings.platforms.facebook?.enabled) {
      const fbSettings = settings.platforms.facebook;
      this.usageStatisticsService.recordFeatureUsage('StreamToFacebook');
      if (fbSettings.game) {
        this.usageStatisticsService.recordFeatureUsage('StreamToFacebookGaming');
      }
      if (fbSettings.liveVideoId) {
        this.usageStatisticsService.recordFeatureUsage('StreamToFacebookScheduledVideo');
      }
      if (fbSettings.destinationType === 'me') {
        this.usageStatisticsService.recordFeatureUsage('StreamToFacebookTimeline');
      } else if (fbSettings.destinationType === 'group') {
        this.usageStatisticsService.recordFeatureUsage('StreamToFacebookGroup');
      } else {
        this.usageStatisticsService.recordFeatureUsage('StreamToFacebookPage');
      }
    }

    // send analytics for TikTok
    if (settings.platforms.tiktok?.enabled) {
      this.usageStatisticsService.recordFeatureUsage('StreamToTikTok');
      this.usageStatisticsService.recordAnalyticsEvent('StreamToTikTokSettings', {
        type: 'stream',
        connectedPlatforms: this.views.linkedPlatforms,
        enabledPlatforms: this.views.enabledPlatforms,
        enabledDestinations: this.views.enabledCustomDestinationHosts,
        dualOutputMode: this.views.isDualOutputMode,
      });
    }

    // send analytics for Instagram
    if (settings.platforms.instagram?.enabled) {
      this.usageStatisticsService.recordFeatureUsage('StreamToInstagram');
    }

    // send analytics for YouTube
    if (settings.platforms.youtube?.enabled && this.views.isDualStreaming('youtube')) {
      this.usageStatisticsService.recordFeatureUsage('StreamToYouTubeBothOutputs');
    }

    // send analytics for Twitch
    if (settings.platforms.twitch?.enabled) {
      if (this.views.isDualStreaming('twitch')) {
        this.usageStatisticsService.recordFeatureUsage('StreamToTwitchBothOutputs');
      } else if (this.state.enhancedBroadcasting) {
        // Note: use the service state because the Twitch settings stores the user's enhanced broadcasting setting
        // when not multistreaming or dual streaming.
        this.usageStatisticsService.recordFeatureUsage('StreamToTwitchEnhancedBroadcasting');
      }
    }

    // Record Stream Shift
    if (settings.streamShift) {
      this.usageStatisticsService.recordFeatureUsage('StreamShift');
      this.usageStatisticsService.recordAnalyticsEvent('StreamShift', {
        stream: 'started',
      });
    }
  }

  /**
   * Update stream settings while being live
   * @remark Handles adding/removing restream targets and updating platform settings while live   *
   * @param settings - The go-live settings for updating the enabled platforms and destinations
   * @param activePlatforms - Updated platforms for the stream
   * @param activeDestinations - Updated custom destinations for the stream
   * @returns `true` if all updates succeeded, `false` if a platform settings update failed
   */
  async updateStreamSettings(
    settings: IGoLiveSettings,
    activePlatforms: TPlatform[] = [],
    activeDestinations: ICustomStreamDestination[] = [],
  ): Promise<boolean> {
    const lifecycle = this.state.info.lifecycle;

    // save current settings in store so we can re-use them if something will go wrong
    this.SET_GO_LIVE_SETTINGS(settings);

    if (this.views.isLiveOutputEditingEnabled) {
      // call putChannelInfo for each platform
      const platforms = this.views.getEnabledPlatforms(settings.platforms);
      const updatePlatforms = this.parseUpdatePlatforms(platforms, activePlatforms);

      // Compare active custom destinations by URL+streamKey to uniquely identify them
      const updateDestinations = this.parseUpdateCustomDestinations(
        settings.customDestinations.filter(dest => dest.enabled),
        activeDestinations,
      );

      // Note: a target cannot change display while it is live. Each display is a separate restream
      // stream and a separate output instance, so moving a target would mean restarting it. The
      // display selector only offers the display a live target is already using.
      const shouldUpdateRestream =
        updatePlatforms.start.length > 0 ||
        updatePlatforms.stop.length > 0 ||
        updateDestinations.start.length > 0 ||
        updateDestinations.stop.length > 0;

      try {
        await this.runUpdateStreamSettings(
          settings,
          platforms,
          updatePlatforms,
          updateDestinations,
          shouldUpdateRestream,
        );
      } catch (e: unknown) {
        console.error('Error updating stream settings', e);

        // `handleTypedStreamError` builds the message the user sees. Prefer the reason the
        // platform gave, because it is the only part that tells the user what to do about it.
        // A generic message here would replace it, since the `RESTREAM` branch rebuilds the
        // details from whatever is passed in.
        const platformError = e instanceof StreamError ? e : undefined;

        this.handleTypedStreamError(
          e,
          platformError?.type || 'RESTREAM_UPDATE_FAILED',
          platformError?.details || platformError?.message || 'Failed to update restream settings',
          platformError?.platform,
        );

        // The Edit Stream window persists a toggle as soon as it is switched, so the saved
        // settings now claim targets that never started, or claim a target was removed when it is
        // still streaming. Correct them against what the server actually has.
        await this.syncTargetsToLive(settings);

        // Report the failure so the caller does not tell the user the update succeeded, and does
        // not record the targets that failed to start as active
        return false;
      } finally {
        // Finish the 'runChecklist' step
        this.UPDATE_STREAM_INFO({ lifecycle });
      }

      // Save updated settings locally
      this.streamSettingsService.setSettings({ goLiveSettings: settings });
      return true;
    } else {
      this.UPDATE_STREAM_INFO({ lifecycle: 'runChecklist' });

      const platforms = this.views.getEnabledPlatforms(settings.platforms);

      platforms.forEach(platform => {
        this.UPDATE_STREAM_INFO({
          checklist: { ...this.state.info.checklist, [platform]: 'not-started' },
        });
      });

      for (const platform of platforms) {
        const service = getPlatformService(platform);
        const newSettings = getDefined(settings.platforms[platform]);
        try {
          await this.runCheck(platform, () => service.putChannelInfo(newSettings));
        } catch (e: unknown) {
          this.handleUpdatePlatformError(e, platform);
          return false;
        }
      }
    }

    // Save updated settings locally
    this.streamSettingsService.setSettings({ goLiveSettings: settings });
    // Finish the 'runChecklist' step
    this.UPDATE_STREAM_INFO({ lifecycle });
    return true;
  }

  /**
   * Correct the saved Go Live settings to match the targets that are actually streaming
   * @remark Called when updating targets mid-stream fails. The Edit Stream window persists a
   * toggle as soon as the user switches it, before the update is applied, so a failure leaves the
   * saved settings claiming targets that never started. Targets are added and removed one display
   * at a time, so an update can also fail partway with some targets already changed, which is why
   * this reconciles against the server rather than rolling back the attempted change.
   * @param settings - The settings the failed update was applied with
   */
  private async syncTargetsToLive(settings: IGoLiveSettings) {
    try {
      // Check every linked platform and custom destination against the server, not just the
      // ones still marked enabled in `settings`. A failed stop leaves its target disabled here
      // even though it's still live, so restricting the query to enabled targets would never ask
      // the server about it and it could never be re-enabled to match reality.
      const allPlatforms = (Object.keys(settings.platforms) as TPlatform[]).filter(platform =>
        this.views.linkedPlatforms.includes(platform),
      );
      const allDestinations = settings.customDestinations;

      const live = await this.restreamService.getLiveTargets(allPlatforms, allDestinations);

      const livePlatforms = new Set(live.platforms);
      const liveDestinations = new Set(live.customDestinations.map(d => getDestinationId(d)));

      const platforms = cloneDeep(settings.platforms);
      allPlatforms.forEach(platform => {
        const platformSettings = platforms[platform];
        if (!platformSettings) return;
        platformSettings.enabled = livePlatforms.has(platform);
      });

      const customDestinations = settings.customDestinations.map(dest => ({
        ...dest,
        enabled: liveDestinations.has(getDestinationId(dest)),
      }));

      this.streamSettingsService.setGoLiveSettings({ platforms, customDestinations });
    } catch (e: unknown) {
      // Never let this replace the error the update actually failed with, which is the one that
      // tells the user what to do. A failing API is often why the update failed in the first
      // place, so `getLiveTargets` throwing here is expected rather than exceptional.
      console.error('Unable to sync targets to the live stream, leaving saved settings as is', e);
    }
  }

  /**
   * Apply the settings update for a live stream
   * @remark Extracted from `updateStreamSettings` so that the checklist lifecycle can be restored
   * and failed targets reverted from a single place regardless of where the update fails.
   */
  private async runUpdateStreamSettings(
    settings: IGoLiveSettings,
    platforms: TPlatform[],
    updatePlatforms: { continue: TPlatform[]; stop: TPlatform[]; start: TPlatform[] },
    updateDestinations: {
      continue: ICustomStreamDestination[];
      stop: ICustomStreamDestination[];
      start: ICustomStreamDestination[];
    },
    shouldUpdateRestream: boolean,
  ) {
    if (this.userService.isPrime && shouldUpdateRestream) {
      updatePlatforms.stop.forEach(platform => {
        this.UPDATE_STREAM_INFO({
          checklist: { ...this.state.info.checklist, [platform]: 'not-started' },
        });
      });

      updatePlatforms.start.forEach(platform => {
        this.UPDATE_STREAM_INFO({
          checklist: { ...this.state.info.checklist, [platform]: 'not-started' },
        });
      });

      updatePlatforms.continue.forEach(platform => {
        this.UPDATE_STREAM_INFO({
          checklist: { ...this.state.info.checklist, [platform]: 'not-started' },
        });
      });

      this.UPDATE_STREAM_INFO({
        checklist: { ...this.state.info.checklist, ['setupMultistream']: 'not-started' },
      });

      // Run checklist
      this.UPDATE_STREAM_INFO({ lifecycle: 'runChecklist' });

      const willRemoveTargets =
        updatePlatforms.stop.length > 0 || updateDestinations.stop.length > 0;
      const willAddTargets =
        updatePlatforms.start.length > 0 || updateDestinations.start.length > 0;
      const keepsAtLeastOneTarget =
        updatePlatforms.continue.length > 0 || updateDestinations.continue.length > 0;

      // Removing all targets from the stream will end the stream. Ordinarily, we remove the
      // targets before adding targets but if the user is removing all currently active targets
      // then we need to switch the order and add targets before removing the old targets to
      // ensure that the stream does not end.
      const deferRemoval = willRemoveTargets && willAddTargets && !keepsAtLeastOneTarget;

      const removeStoppedTargets = async () => {
        await this.removeTargetsFromStream(updatePlatforms.stop, updateDestinations.stop);
      };

      // Remove targets from restream in a single request
      if (willRemoveTargets && !deferRemoval) {
        await removeStoppedTargets();
      }

      // Update checklist for added platforms and run `beforeGoLive` to set up the new platforms.
      // Fail on error so that a platform that could not be set up is never added as a target.
      for (const platform of updatePlatforms.start) {
        await this.setPlatformSettings(platform, settings, false, true);
      }

      // Save any settings updated during the `beforeGoLive` process for the platforms.
      // This is important for dual streaming and multistreaming.
      this.SET_GO_LIVE_SETTINGS(this.views.savedSettings);

      // Update settings for the persisted targets
      for (const platform of updatePlatforms.continue) {
        await this.updatePlatformSettings(platform, settings);
      }

      // Filter out dual stream custom destinations (right now this is just YouTube)
      const dualStreamDestinations = this.views.savedSettings.customDestinations.filter(
        dest => dest.dualStream && dest.enabled,
      );
      const allStartDestinations = [...updateDestinations.start, ...dualStreamDestinations];

      // Add targets to restream in a single request
      if (willAddTargets || allStartDestinations.length > 0) {
        // Targets can be added for a display that is not live yet, which means that display needs to
        // go through the full go live flow to create the streaming instance and restream session.
        const displaysToSetup = this.getDisplaysToSetup(
          updatePlatforms.start,
          allStartDestinations,
        );

        try {
          await this.addTargetsToStream(
            updatePlatforms.start,
            allStartDestinations,
            displaysToSetup,
          );
        } catch (e: unknown) {
          // Cleanup platforms if there was an error adding the new platforms to the stream
          updatePlatforms.start.forEach(platform => {
            const service = getPlatformService(platform);
            if (service.afterStopStream) service.afterStopStream();
          });

          const errorType = this.handleTypedStreamError(
            e,
            'RESTREAM_ADD_TARGETS_FAILED',
            $t('Failed to add new targets to the stream'),
          );
          throwStreamError(errorType);
        }

        for (const display of displaysToSetup) {
          await this.createLiveOutputEditingContext(display);
        }
      }

      // The new targets are on the stream now, so the old ones can go without the session ever
      // being empty. Deliberately after the add: if the add threw, it rethrew above and the old
      // targets stay, which is what keeps the stream alive.
      if (deferRemoval) {
        await removeStoppedTargets();
      }
    } else {
      // If not a prime user or not adding/removing targets, just update settings for enabled platforms
      platforms.forEach(platform => {
        this.UPDATE_STREAM_INFO({
          checklist: { ...this.state.info.checklist, [platform]: 'not-started' },
        });
      });

      // Run checklist
      this.UPDATE_STREAM_INFO({ lifecycle: 'runChecklist' });

      // Update settings for all enabled platforms
      for (const platform of platforms) {
        await this.updatePlatformSettings(platform, settings);
      }
    }
  }

  /**
   * Displays that will receive newly added targets but are not streaming yet
   * @remark These displays have no restream session and no streaming instance, so they need the
   * same setup the go live flow does rather than a runtime target update. Call this after
   * `setPlatformSettings` because a platform's assigned display is refreshed during `beforeGoLive`.
   * @param platforms - The platforms being added
   * @param destinations - The custom destinations being added
   */
  private getDisplaysToSetup(
    platforms: TPlatform[],
    destinations: ICustomStreamDestination[],
  ): TDisplayType[] {
    // Outside dual output mode only the horizontal display streams, so the saved display on a
    // target is not meaningful. Reading it here would schedule a vertical output instance for a
    // target that is about to be added to the landscape stream.
    if (!this.views.isDualOutputMode) {
      return this.views.isHorizontalStreaming ? [] : ['horizontal'];
    }

    const targetedDisplays = new Set<TDisplayType>();
    platforms.forEach(platform =>
      targetedDisplays.add(this.views.getPlatformDisplayType(platform)),
    );
    destinations.forEach(dest => targetedDisplays.add(dest.display ?? 'horizontal'));

    return (['horizontal', 'vertical'] as TDisplayType[]).filter(display => {
      if (!targetedDisplays.has(display)) return false;

      return display === 'horizontal'
        ? !this.views.isHorizontalStreaming
        : !this.views.isVerticalStreaming;
    });
  }

  /**
   * Create and start the streaming instance for a display that was not streaming
   * @remark The restream targets and stream settings for the display must already be in place.
   * @param display - The display to start streaming
   */
  private async createLiveOutputEditingContext(display: TDisplayType) {
    // Ensure the streaming instance that the display will use is not using a stale restream session.
    // `handleDestroyOutputContexts` is a no-op when the display has no instance, and it leaves the
    // instance alone while a recording or replay buffer is still running on the display, so it's a
    // safe call to make here.
    await this.handleDestroyOutputContexts(display);

    // Flag the display that is being added so the streaming signal handler can identify it
    this.addingDisplayTargets.add(display);

    try {
      await this.validateOrCreateOutputInstance({
        display,
        type: 'streaming',
        audioTrack: this.getStreamingAudioTrack(),
        context: display,
        start: true,
        isEnhancedBroadcasting: false,
      });

      if (!this.contexts[display].streaming) {
        throwStreamError('RESTREAM_UPDATE_FAILED');
      }
    } catch (e: unknown) {
      this.addingDisplayTargets.delete(display);

      const errorType = this.handleTypedStreamError(
        e,
        'RESTREAM_UPDATE_FAILED',
        $t('Failed to start the new output. Your existing stream is still live.'),
      );
      this.rethrowStreamError(e, errorType);
    }
  }

  /**
   * Revert targets from a failed attempt to add them to the stream
   * @remark The Go Live window persists targets as enabled as soon as they are toggled on, before
   * the update is applied. When the update fails the stream is left as it was, so the saved
   * settings need to be reverted to match what is currently live so the user is not misled.
   * @param platforms - The platforms that failed to start
   * @param destinations - The custom destinations that failed to start
   */
  private restoreFailedTargets(platforms: TPlatform[], destinations: ICustomStreamDestination[]) {
    if (!platforms.length && !destinations.length) return;

    const savedSettings = this.views.savedSettings;
    const failedDestinations = new Set(destinations.map(d => getDestinationId(d)));

    // Work with a copy of the saved settings so that they are not updated until all changes are made
    const revertedPlatforms = cloneDeep(savedSettings.platforms);
    platforms.forEach(platform => {
      const platformSettings = revertedPlatforms[platform];
      if (!platformSettings) return;
      platformSettings.enabled = false;
    });

    const revertedDestinations = savedSettings.customDestinations.map(dest =>
      failedDestinations.has(getDestinationId(dest)) ? { ...dest, enabled: false } : dest,
    );

    this.streamSettingsService.setGoLiveSettings({
      platforms: revertedPlatforms,
      customDestinations: revertedDestinations,
    });
  }

  /**
   * Add targets to the stream while live
   * @param platforms - The platforms to add
   * @param destinations - The custom destinations to add
   * @param displaysToSetup - Displays that have no restream session yet
   */
  async addTargetsToStream(
    platforms: TPlatform[],
    destinations: ICustomStreamDestination[],
    displaysToSetup: TDisplayType[] = [],
  ) {
    // Regular multistreaming via restream service
    try {
      await this.runCheck('setupMultistream', async () => {
        await this.restreamService.addTargets(platforms, destinations, displaysToSetup);
      });
    } catch (e: unknown) {
      const errorType = this.handleTypedStreamError(
        e,
        'RESTREAM_UPDATE_FAILED',
        'Failed to add restream targets while live',
      );

      // The displays that were already live keep streaming. Don't remove any targets that were successfully added.
      // This is in case the update partially succeeded and the user wants to try again.
      this.rethrowStreamError(e, errorType);
    }

    // Update checklist for added custom destinations
    // Note: Custom destinations show as a single checklist item for all custom destinations
    // because there is nothing to set up for these destinations
    if (destinations.length > 0) {
      await this.runCheck('destination', async () => {
        // Delay for UI animation
        await new Promise(resolve => setTimeout(resolve, 300));
      });
    }
  }

  /**
   * Remove restream targets while live
   * @remark Removes targets through the update window checklist.
   * @param platforms - Platforms to stop streaming to
   * @param destinations - Custom destinations to stop streaming to
   */
  async removeTargetsFromStream(platforms: TPlatform[], destinations: ICustomStreamDestination[]) {
    if (!this.restreamService.state.enabled) {
      console.error('Restream service is not enabled, cannot remove targets from stream');
      return;
    }

    try {
      await this.restreamService.removeTargets(platforms, destinations);

      // Update checklist for stopped platforms
      for (const platform of platforms) {
        await this.runCheck(platform, async () => {
          // Delay for UI animation
          await new Promise(resolve => setTimeout(resolve, 300));
        });
      }
    } catch (e: unknown) {
      const errorType = this.handleTypedStreamError(
        e,
        'RESTREAM_UPDATE_FAILED',
        'Failed to remove restream targets while live',
      );

      // The displays that were already live keep streaming. The Edit Stream window has already
      // persisted the new targets as enabled, so revert them here. Otherwise the saved settings
      // claim targets that are not streaming, which breaks the checks that decide whether a
      // display still has targets when the user next removes one.
      this.restoreFailedTargets(platforms, destinations);

      this.rethrowStreamError(e, errorType);
    }

    // Update checklist for removed custom destinations
    // Note: Custom destinations show as a single checklist item for all custom destinations
    // because there is nothing to set up for these destinations
    if (destinations.length > 0) {
      await this.runCheck('destination', async () => {
        // Delay for UI animation
        await new Promise(resolve => setTimeout(resolve, 300));
      });
    }

    // Stop streaming displays that no longer have any targets
    if (
      !this.views.horizontalStream.length &&
      this.contexts.horizontal.streaming &&
      this.state.status.horizontal.streaming !== EStreamingState.Offline
    ) {
      this.isUpdatingHorizontalStream = true;
      this.contexts.horizontal.streaming.stop(true);
    }

    if (
      !this.views.verticalStream.length &&
      this.contexts.vertical.streaming &&
      this.state.status.vertical.streaming !== EStreamingState.Offline
    ) {
      this.isUpdatingVerticalStream = true;
      this.contexts.vertical.streaming.stop(true);
    }
  }

  /**
   * Categorize platforms
   *
   * @remark Categorizes platforms for mid-stream updates:
   * - `continue` — enabled and already active (update settings only)
   * - `start` — add to restream targets
   * - `stop` — remove from restream targets
   * @param enabledPlatforms - Platforms enabled in the Update window
   * @param activePlatforms - Platforms currently streaming
   * @returns Platforms grouped `continue`, `stop`, and `start`
   */
  parseUpdatePlatforms(
    enabledPlatforms: TPlatform[],
    activePlatforms: TPlatform[],
  ): {
    continue: TPlatform[];
    stop: TPlatform[];
    start: TPlatform[];
  } {
    const active = new Set(activePlatforms);
    const enabled = new Set(enabledPlatforms);

    const platforms = enabledPlatforms.reduce(
      (acc, platform) => {
        if (active.has(platform)) {
          acc.continue.push(platform);
        } else {
          acc.start.push(platform);
        }
        return acc;
      },
      {
        continue: [] as TPlatform[],
        stop: [] as TPlatform[],
        start: [] as TPlatform[],
      },
    );

    platforms.stop = activePlatforms.reduce((acc, platform) => {
      if (!enabled.has(platform)) {
        acc.push(platform);
      }
      return acc;
    }, [] as TPlatform[]);

    return platforms;
  }

  /**
   * Compare enabled and active custom destinations
   * @remark Primarily used to update custom destinations while live
   * @param enabledDestinations - Custom destinations enabled in the Go Live window
   * @param activeDestinations - Custom destinations that are currently live
   * @returns Custom destinations to continue, stop, and start
   */
  parseUpdateCustomDestinations(
    enabledDestinations: ICustomStreamDestination[],
    activeDestinations: ICustomStreamDestination[],
  ) {
    const active = new Set(activeDestinations.map(d => getDestinationId(d)));
    const enabled = new Set(enabledDestinations.map(d => getDestinationId(d)));

    const destinations = enabledDestinations.reduce(
      (acc, dest) => {
        const id: TDestinationId = getDestinationId(dest);
        if (active.has(id)) {
          acc.continue.push(dest);
        } else {
          acc.start.push(dest);
        }
        return acc;
      },
      {
        continue: [] as ICustomStreamDestination[],
        stop: [] as ICustomStreamDestination[],
        start: [] as ICustomStreamDestination[],
      },
    );

    destinations.stop = activeDestinations.reduce((acc, dest) => {
      const id: TDestinationId = getDestinationId(dest);
      if (!enabled.has(id)) {
        acc.push(dest);
      }
      return acc;
    }, [] as ICustomStreamDestination[]);

    return destinations;
  }

  /**
   * Update channel info for a single platform via `putChannelInfo`
   * @param platform - The platform to update
   * @param settings - The update window settings
   */
  async updatePlatformSettings(platform: TPlatform, settings: IGoLiveSettings): Promise<boolean> {
    const service = getPlatformService(platform);
    const newSettings = getDefined(settings.platforms[platform]);
    try {
      await this.runCheck(platform, () => service.putChannelInfo(newSettings));
    } catch (e: unknown) {
      this.handleUpdatePlatformError(e, platform);
      return false;
    }

    return true;
  }

  handleUpdatePlatformError(e: unknown, platform: TPlatform) {
    const message = `Error running putChannelInfo for platform ${platform}`;
    // cast all PLATFORM_REQUEST_FAILED errors to SETTINGS_UPDATE_FAILED
    if (e instanceof StreamError) {
      const type =
        (e.type as TStreamErrorType) === 'PLATFORM_REQUEST_FAILED'
          ? 'SETTINGS_UPDATE_FAILED'
          : e.type || 'UNKNOWN_ERROR';
      // `type` is already derived from `e.type` here, including the deliberate cast above, so it
      // must win over the error's own type
      return this.handleTypedStreamError(e, type, message, platform, true);
    } else {
      return this.handleTypedStreamError(e, 'SETTINGS_UPDATE_FAILED', message, platform);
    }
  }

  /**
   * Set the error state from a caught error and resolve the type to report
   * @param e - The caught error
   * @param type - The type to fall back to when `e` does not carry one of its own
   * @param message - The message to report
   * @param platform - The platform the error belongs to, if any
   * @param forceType - Use `type` even when `e` already has one. Only for callers that
   * deliberately remap a type, such as `handleUpdatePlatformError`.
   */
  handleTypedStreamError(
    e: StreamError | unknown,
    type: TStreamErrorType,
    message: string,
    platform?: TPlatform,
    forceType = false,
  ): TStreamErrorType {
    // A `StreamError` thrown further down already names what failed, so `type` is only a fallback
    // for errors that carry no type of their own. Using it unconditionally collapsed every
    // restream failure back to the caller's generic type before it reached the user.
    const resolvedType =
      !forceType && e instanceof StreamError && e.type ? (e.type as TStreamErrorType) : type;

    // restream errors returns an object with key value pairs for error details
    const messages: string[] = [message];
    const details: string[] = [];

    // What the thrower said about this specific failure. It is the only part that names the
    // target or display that failed, so prefer it over the generic fallback below.
    const errorDetails = e instanceof StreamError && e.details ? e.details : undefined;

    const defaultMessage =
      this.state.info.error?.message ??
      $t(
        'One of destinations might have incomplete permissions. Reconnect the destinations in settings and try again.',
      );

    // Format the error message for restream errors to show the details to the user in the bypass error modal
    if (e && typeof e === 'object' && resolvedType.split('_').includes('RESTREAM')) {
      const platformName = platform || this.state.info.error?.platform;
      const errorPlatform = platformName ? platformLabels(platformName) : undefined;
      // If the error has a platform associated with it, specify the platform in the error message
      if (errorPlatform) {
        const platformLabel = $t('%{platform} Error', { platform: errorPlatform });
        details.push([platformLabel, message].join('. '));
      } else {
        details.push(errorDetails ?? defaultMessage);
      }

      // Report a `StreamError` through its own serializable model. `getModel` is an instance
      // property rather than a prototype method, so iterating the error listed it as a field and
      // printed its function source, and it skipped `message`, which is non-enumerable on an
      // `Error`. The model carries the message and drops the fields already reported separately.
      const model: Record<string, unknown> =
        e instanceof StreamError ? e.getModel() : (e as Record<string, unknown>);

      Object.entries(model).forEach(([key, value]) => {
        // Unset fields say nothing, and a function has no readable value
        if (value == null || value === '' || typeof value === 'function') return;

        const name = capitalize(key.replace(/([A-Z])/g, ' $1'));
        // Never show the actual stream key and server url to the user for security purposes
        if (['streamKey', 'serverUrl'].includes(key)) {
          messages.push($t('Missing server url or stream key'));
        } else {
          messages.push(`${name}: ${value}`);
        }
      });

      const status = this.state.info.error?.status ?? 400;

      const streamError = createStreamError(
        resolvedType,
        { status, statusText: $t('Multistream Error') + messages.join('. '), platform },
        details.join('\n'),
      );

      this.setError(streamError);
      return streamError.type;
    }

    if (e instanceof StreamError) {
      const streamError = createStreamError(resolvedType, e, e.details);
      streamError.message = e.message;
      this.setError(streamError);
      return resolvedType;
    }

    this.setError(resolvedType);
    return resolvedType;
  }

  /**
   * Rethrow an error that has already been handled
   * @remark `handleTypedStreamError` has set the error state by this point, so this only
   * propagates the failure to the caller. Building a new error from the type alone drops the
   * details naming the target or display that failed, and the caller shows those details to the
   * user in place of its own generic message.
   * @param e - The error that was caught and handled
   * @param type - The type to throw with when `e` is not a `StreamError`
   */
  private rethrowStreamError(e: unknown, type: TStreamErrorType): never {
    if (e instanceof StreamError) throw e;
    throwStreamError(type);
  }

  /**
   * Schedule stream for eligible platforms
   */
  async scheduleStream(settings: IStreamSettings, time: number) {
    const destinations = settings.platforms;
    const platforms = (Object.keys(destinations) as TPlatform[]).filter(
      dest => destinations[dest]?.enabled && this.views.supports('stream-schedule', [dest]),
    ) as TPlatform[];
    for (const platform of platforms) {
      const service = getPlatformService(platform);
      assertIsDefined(service.scheduleStream);
      await service.scheduleStream(time, getDefined(destinations[platform]));
    }
  }

  /**
   * Run task and update the checklist item status based on task result
   */
  private async runCheck(
    checkName: keyof IStreamInfo['checklist'],
    cb?: (...args: unknown[]) => Promise<unknown>,
  ) {
    this.SET_CHECKLIST_ITEM(checkName, 'pending');
    try {
      if (cb) await cb();
      this.SET_CHECKLIST_ITEM(checkName, 'done');
    } catch (e: unknown) {
      this.SET_CHECKLIST_ITEM(checkName, 'failed');
      throw e;
    }
  }

  @mutation()
  private UPDATE_STREAM_INFO(infoPatch: Partial<IStreamInfo>) {
    this.state.info = { ...this.state.info, ...infoPatch };
  }

  /**
   * Set the error state for the GoLive window
   */
  private setError(
    errorTypeOrError?: TStreamErrorType | StreamError,
    platform?: TPlatform,
  ): IStreamError {
    const target = platform
      ? this.views.getPlatformDisplayName(platform)
      : $t('Custom Destination');

    const streamError =
      errorTypeOrError instanceof StreamError
        ? errorTypeOrError
        : createStreamError(errorTypeOrError as TStreamErrorType);

    if (platform) {
      streamError.platform = platform;
    }

    const messages = formatStreamErrorMessage(streamError, target);
    this.streamErrorUserMessage = messages.user;
    this.streamErrorReportMessage = messages.report;

    streamError.message = messages.user;
    this.SET_ERROR(streamError);

    const error = this.state.info.error;
    assertIsDefined(error);
    console.error(`Streaming ${error}`);

    // add follow-up action to report if there is an action
    this.streamErrorCreated.next(this.streamErrorReportMessage);
    return error;
  }

  async resetInfo() {
    this.RESET_STREAM_INFO();
  }

  resetError() {
    this.RESET_ERROR();
    if (this.state.info.checklist.startVideoTransmission === 'done') {
      this.UPDATE_STREAM_INFO({ lifecycle: 'live' });
    }
  }

  @mutation()
  private SET_ERROR(error: IStreamError) {
    this.state.info.error = error;
  }

  @mutation()
  private RESET_ERROR() {
    this.state.info.error = null;
  }

  @mutation()
  private SET_CHECKLIST_ITEM(
    itemName: keyof IStreamInfo['checklist'],
    state: TGoLiveChecklistItemState,
  ) {
    Vue.set(this.state.info, 'checklist', { ...this.state.info.checklist, [itemName]: state });
  }

  @mutation()
  private RESET_STREAM_INFO() {
    this.state.info = cloneDeep(StreamingService.initialState.info);
  }

  getModel() {
    return this.state;
  }

  get isStreaming() {
    return (
      this.state.status.horizontal.streaming !== EStreamingState.Offline ||
      this.state.status.vertical.streaming !== EStreamingState.Offline
    );
  }

  get isRecording() {
    return (
      this.state.status.horizontal.recording !== ERecordingState.Offline ||
      this.state.status.vertical.recording !== ERecordingState.Offline
    );
  }

  get isReplayBufferActive() {
    return (
      this.state.status.horizontal.replayBuffer !== EReplayBufferState.Offline ||
      this.state.status.vertical.replayBuffer !== EReplayBufferState.Offline
    );
  }

  getIsStreamingStatus(status: EStreamingState) {
    return (
      this.state.status.horizontal.streaming === status ||
      this.state.status.vertical.streaming === status
    );
  }

  getIsRecordingStatus(status: ERecordingState) {
    return (
      this.state.status.horizontal.recording === status ||
      this.state.status.vertical.recording === status
    );
  }

  getIsReplayBufferStatus(status: EReplayBufferState) {
    return (
      this.state.status.horizontal.replayBuffer === status ||
      this.state.status.vertical.replayBuffer === status
    );
  }

  get isIdle(): boolean {
    return !this.isStreaming && !this.isRecording;
  }

  setSelectiveRecording(enabled: boolean) {
    // Selective recording cannot be toggled while live
    if (this.isStreaming) {
      return;
    }

    if (enabled) this.usageStatisticsService.recordFeatureUsage('SelectiveRecording');

    this.SET_SELECTIVE_RECORDING(enabled);
    Global.multipleRendering = enabled;
  }

  setDualOutputMode(enabled: boolean) {
    // Dual output cannot be toggled while live
    if (this.isStreaming) return;

    if (enabled) {
      this.dualOutputService.actions.setDualOutputModeIfPossible(true, true);
      this.usageStatisticsService.recordFeatureUsage('DualOutput');
    }

    this.SET_DUAL_OUTPUT_MODE(enabled);
  }

  /**
   * @deprecated Use toggleStreaming instead
   */
  startStreaming() {
    this.toggleStreaming();
  }

  /**
   * @deprecated Use toggleStreaming instead
   */
  stopStreaming() {
    this.toggleStreaming();
  }

  async finishStartStreaming(): Promise<unknown> {
    const isCustomIngestDualOutput = this.views.isCustomIngestDualOutput;
    if (isCustomIngestDualOutput) {
      this.validateCustomIngestDualOutput();
      await this.videoSettingsService.flushPendingCanvasSettings();
      this.RESET_STREAM_INFO();
    }
    if (!this.streamSettingsService.protectedModeEnabled) {
      if (this.streamSettingsService.settings.streamType === 'rtmp_common') {
        // Older profiles may contain a server from another service. Let OSN normalize
        // the saved selection and reload it before any output inherits the settings.
        this.settingsService.setSettings('Stream', this.settingsService.state.Stream.formData);
      }

      // Recompute for every attempt, including direct/forced starts and retries.
      // Keep the saved native preference so returning to common Twitch restores it.
      this.SET_ENHANCED_BROADCASTING(
        isCommonTwitchService(this.streamSettingsService.settings) &&
          this.settingsService.isEnhancedBroadcasting(),
      );
    }

    const releaseOutputStart = videoOutputCoordinator.beginOutputStart();
    try {
      return await this.finishStartStreamingWithReservation(isCustomIngestDualOutput);
    } finally {
      releaseOutputStart();
    }
  }

  private rejectCustomIngestStart(message: string): never {
    this.notificationsService.push({ type: ENotificationType.WARNING, lifeTime: 6000, message });
    throwStreamError('DUAL_OUTPUT_SETUP_FAILED', undefined, message);
  }

  private validateCustomIngestDualOutput() {
    if (!this.streamSettingsService.views.isCustomIngestDualOutputEligible) {
      this.rejectCustomIngestStart(
        $t(
          'Dual Output with Custom Ingest requires Ultra. Turn off Dual Output to stream horizontally.',
        ),
      );
    }
    for (const display of ['horizontal', 'vertical'] as const) {
      const { server, key } = this.getOutputStreamSettings(display);
      if (!/^rtmps?:\/\/[^/\s]+/i.test(server) || !key?.trim()) {
        this.rejectCustomIngestStart(
          $t(
            'Enter an RTMP server URL and stream key for the %{display} output in Settings > Stream.',
            { display: display === 'horizontal' ? $t('Horizontal') : $t('Vertical') },
          ),
        );
      }
    }
  }

  private async finishStartStreamingWithReservation(
    isCustomIngestDualOutput: boolean,
  ): Promise<unknown> {
    const shouldConfirm = this.streamSettingsService.settings.warnBeforeStartingStream;

    if (shouldConfirm) {
      const goLive = await remote.dialog.showMessageBox(Utils.getMainWindow(), {
        title: $t('Go Live'),
        type: 'warning',
        message: $t('Are you sure you want to start streaming?'),
        buttons: [$t('Cancel'), $t('Go Live')],
      });

      if (!goLive.response) {
        return Promise.reject();
      }
    }

    if (isCustomIngestDualOutput !== this.views.isCustomIngestDualOutput) {
      this.rejectCustomIngestStart(
        $t('Your stream settings changed. Check your destinations and try again.'),
      );
    }
    if (isCustomIngestDualOutput) this.validateCustomIngestDualOutput();

    const startStreamingPromise = new Promise((resolve, reject) => {
      this.resolveStartStreaming = resolve;
      this.rejectStartStreaming = reject;
    });
    const customIngestAudioTrack = isCustomIngestDualOutput
      ? this.getStreamingAudioTrack()
      : undefined;
    this.powerSaveId = remote.powerSaveBlocker.start('prevent-display-sleep');

    if (customIngestAudioTrack !== undefined) {
      const powerSaveId = this.powerSaveId;
      const rejectStart = this.rejectStartStreaming;
      void this.validateOrCreateOutputInstance({
        display: 'vertical',
        type: 'streaming',
        audioTrack: customIngestAudioTrack,
        start: true,
      }).catch((error: unknown) => rejectStart({ display: 'vertical', error }));

      return startStreamingPromise.catch(
        async (failure?: { display: TDisplayType; error: unknown }) => {
          if (this.powerSaveId === powerSaveId && remote.powerSaveBlocker.isStarted(powerSaveId)) {
            remote.powerSaveBlocker.stop(powerSaveId);
          }
          // Asynchronous OBS signal errors already report the error and stop the outputs.
          if (failure === undefined) throw failure;

          const { display, error } = failure;
          this.createOBSError(
            EOBSOutputType.Streaming,
            display,
            EOBSOutputSignal.Start,
            EOutputCode.Error,
            error instanceof Error
              ? error.message
              : $t('An unknown error occurred while starting the stream. Please try again.'),
          );
          for (const output of ['horizontal', 'vertical'] as const) {
            if (this.state.status[output].streaming !== EStreamingState.Offline) {
              this.contexts[output].streaming?.stop(true);
            }
          }
          await this.handleDestroyOutputContexts(display);
          throw error;
        },
      );
    }

    // start dual output
    if (this.views.isDualOutputMode) {
      if (this.views.isTwitchDualStreaming) {
        await this.createStreaming({
          output: 'both',
          audioTrack: this.getStreamingAudioTrack(),
          start: true,
          context: 'enhancedBroadcasting',
          isEnhancedBroadcasting: true,
        });
      } else if (this.state.enhancedBroadcasting) {
        // Figure out which display Twitch is streaming to and create the enhanced broadcasting instance with that display.
        // For enhanced broadcasting while multistreaming one of the displays, the horizontal and vertical streaming instances will be handled in `handleStreamingSignal`.
        // If Twitch is the only target for one of the displays, the other display streaming instance will also be handled in `handleStreamingSignal`.
        await this.createEnhancedBroadcastDualOutput();
      } else if (this.views.isYouTubeDualStreaming) {
        // To show the vertical stream in the YouTube mobile app, the vertical stream needs to be started last.
        // So create the horizontal stream instance first

        this.createStreaming({
          output: 'horizontal',
          audioTrack: this.getStreamingAudioTrack(),
          start: true,
          context: 'horizontal',
          isEnhancedBroadcasting: false,
        });
      } else {
        // For dual output without enhanced broadcasting, the vertical stream instance will be created and started after the horizontal stream.
        this.createStreaming({
          output: 'vertical',
          audioTrack: this.getStreamingAudioTrack(),
          start: true,
          context: 'vertical',
          isEnhancedBroadcasting: false,
        });
      }
    } else {
      // When multistreaming Twitch enhanced broadcasting, the horizontal streaming instance will be handled in `handleStreamingSignal`
      if (this.state.enhancedBroadcasting && this.views.shouldSetupRestream) {
        await this.createEnhancedBroadcastMultistream();
      } else {
        await this.createStreaming({
          output: 'horizontal',
          audioTrack: this.getStreamingAudioTrack(),
          start: true,
          context: this.state.enhancedBroadcasting ? 'enhancedBroadcasting' : 'horizontal',
          isEnhancedBroadcasting: this.state.enhancedBroadcasting,
        });
      }
    }

    startStreamingPromise
      .then(() => {
        if (this.views.protectedModeEnabled && this.views.settings.streamShift) {
          // Remove the pending state to show the correct text in the start streaming button
          this.restreamService.setStreamShiftStatus('inactive');

          // Confirm that the primary platform is streaming to correctly show chat
          // Otherwise, use the first enabled platform. Note: this is a failsafe to guarantee
          // that the primary platform is always one of the live platforms. This should have
          // already been handled in the goLive function.
          const isPrimaryPlatformEnabled = this.views.enabledPlatforms.some(
            p => p === this.userService.state.auth?.primaryPlatform,
          );

          if (!isPrimaryPlatformEnabled) {
            this.userService.setPrimaryPlatform(this.views.enabledPlatforms[0]);
          }
        }

        // run afterGoLive hooks
        try {
          this.views.enabledPlatforms.forEach(platform => {
            getPlatformService(platform).afterGoLive();
          });
        } catch (e: unknown) {
          console.error('Error running afterGoLive for platform', e);
        }
      })
      .catch(() => {
        console.warn('startStreamingPromise was rejected');
      });

    return startStreamingPromise;
  }

  async toggleStreaming(options?: TStartStreamOptions, force = false) {
    if (
      this.state.status.horizontal.streaming === EStreamingState.Offline &&
      this.state.status.vertical.streaming === EStreamingState.Offline
    ) {
      if (this.recordingModeService.views.isRecordingModeEnabled) return;

      // in the "force" mode just try to start streaming without updating channel info
      if (force) {
        await this.finishStartStreaming();
        return Promise.resolve();
      }
      try {
        await this.goLive();
        return Promise.resolve();
      } catch (e: unknown) {
        return Promise.reject(e);
      }
    }

    if (
      this.getIsStreamingStatus(EStreamingState.Starting) ||
      this.getIsStreamingStatus(EStreamingState.Live) ||
      this.getIsStreamingStatus(EStreamingState.Reconnecting)
    ) {
      const shouldConfirm = this.streamSettingsService.settings.warnBeforeStoppingStream;

      if (shouldConfirm) {
        const endStream = await remote.dialog.showMessageBox(Utils.getMainWindow(), {
          title: $t('End Stream'),
          type: 'warning',
          message: $t('Are you sure you want to stop streaming?'),
          buttons: [$t('Cancel'), $t('End Stream')],
        });

        if (!endStream.response) return;
      }

      if (this.powerSaveId) {
        remote.powerSaveBlocker.stop(this.powerSaveId);
      }

      this.handleStopStreaming(
        this.getIsStreamingStatus(EStreamingState.Starting) ||
          this.getIsStreamingStatus(EStreamingState.Reconnecting),
      );

      this.windowsService.closeChildWindow();
      this.finishPlatformStreams();

      this.restreamService.resetStreamShift();
      // Reset enhanced broadcasting after streaming stops to prevent it from being accidentally enabled for the next stream
      if (this.state.enhancedBroadcasting) {
        this.SET_ENHANCED_BROADCASTING(false);
      }

      this.UPDATE_STREAM_INFO({ lifecycle: 'empty' });
      return Promise.resolve();
    }

    if (this.getIsStreamingStatus(EStreamingState.Ending)) {
      this.handleCleanupStreamingInstances({ skipHorizontal: false });
      this.restreamService.resetStreamShift();

      return Promise.resolve();
    }
  }

  /**
   * Resolve the promise for starting the stream and record the event
   * @remark In single output mode this will be called when after starting the horizontal
   * stream and in dual output mode this will be called after starting the vertical stream.
   * @param code - EOBSOutputSignal - for logging the signal for debugging purposes
   */
  private async handleStartStreaming(code: EOBSOutputSignal, display: TDisplayType) {
    const shouldStartHighlighterOutputs = this.highlighterService.shouldStartHighlighterOutputs;

    // Handle start replay buffer when start streaming
    // Replay buffer must be started before recording because createReplayBuffer
    // recreates the recording output instance, which would stop an active recording.
    const shouldReplay =
      this.streamSettingsService.settings.replayBufferWhileStreaming ||
      shouldStartHighlighterOutputs;
    if (
      shouldReplay &&
      this.outputSettingsService.getSettings().replayBuffer.enabled &&
      !this.isReplayBufferActive
    ) {
      const replayDisplay =
        this.views.isDualOutputMode && !shouldStartHighlighterOutputs
          ? this.views.getOutputDisplayType()
          : 'horizontal';

      this.SET_REPLAY_BUFFER_STATUS(EReplayBufferState.Running, replayDisplay);
      await this.createReplayBuffer({
        display: replayDisplay,
        audioTrack: replayDisplay === 'horizontal' ? 1 : 2,
      });
    }

    // Handle start recording when start streaming
    const shouldRecord =
      this.streamSettingsService.settings.recordWhenStreaming || shouldStartHighlighterOutputs;
    if (shouldRecord && !this.isRecording) {
      await this.toggleRecording();
    }

    this.SET_STREAMING_STATUS(EStreamingState.Live, display, new Date().toISOString());
    this.resolveStartStreaming();

    let streamEncoderInfo: Partial<IOutputSettings> = {};
    let game: string = '';

    try {
      streamEncoderInfo = this.outputSettingsService.getSettings();
      game = this.views.game;
    } catch (e: unknown) {
      // The stream is already live. Missing analytics metadata is not an encoder
      // failure and must not replace the successful start with a stream error.
      console.warn('Unable to collect stream-start encoder metadata: ', e);
    }

    const eventMetadata: Dictionary<any> = {
      ...streamEncoderInfo,
      game,
    };

    if (this.videoEncodingOptimizationService.state.useOptimizedProfile) {
      eventMetadata.useOptimizedProfile = true;
    }

    const streamSettings = this.streamSettingsService.settings;

    eventMetadata.streamType = streamSettings.streamType;
    eventMetadata.platform = streamSettings.platform;
    eventMetadata.server = streamSettings.server;
    eventMetadata.outputMode = this.views.isDualOutputMode ? 'dual' : 'single';
    eventMetadata.platforms = this.views.protectedModeEnabled
      ? [
          ...this.views.enabledPlatforms,
          /*
           * This is to be consistent with `stream_end`, unsure what multiple `custom_rtmp`'s
           * provide on their own without URL, but it could be a privacy or payload size issue.
           */
          ...this.views.customDestinations.filter(d => d.enabled).map(_ => 'custom_rtmp'),
        ]
      : ['custom_rtmp'];

    if (eventMetadata.platforms.includes('youtube')) {
      eventMetadata.streamId = this.youtubeService.state.streamId;
      eventMetadata.broadcastId = this.youtubeService.state.settings?.broadcastId;
    }

    this.usageStatisticsService.recordEvent('stream_start', eventMetadata);
    this.usageStatisticsService.recordAnalyticsEvent('StreamingStatus', {
      code,
      status: EStreamingState.Live,
      service: streamSettings.service,
    });
    this.usageStatisticsService.recordFeatureUsage('Streaming');
  }

  private async handleStartDualOutputStream(
    code: EOBSOutputSignal,
    context: TOutputContext,
    time: string,
  ) {
    // Handle dual output mode

    // Maybe not necessary, but just in case add a small delay to stagger creating/resolving the next streaming instance
    await new Promise(resolve => setTimeout(resolve, 1000));

    if (context === 'enhancedBroadcasting' && this.views.isTwitchDualStreaming) {
      // Case A: Twitch dual stream alone. Enhanced Broadcasting sends both canvases via video (horizontal) and
      // additionalVideo (vertical). No additional instance needed — resolve directly.
      await this.handleStartStreaming(code, 'horizontal');
      this.streamingStatusChange.next(EStreamingState.Live);
    } else if (this.views.isTwitchDualStreamEnabled && this.state.enhancedBroadcasting) {
      // Case B: Twitch dual stream + other platforms. Enhanced Broadcasting sends Twitch to both canvases via
      // additionalVideo; each display with non-Twitch targets needs its own non-Enhanced Broadcasting instance.
      await this.handleStartEnhancedBroadcastingDualOutput(code, context, time);
    } else if (this.state.enhancedBroadcasting) {
      // Case C: Twitch single-display Enhanced Broadcasting (twitch.display === 'horizontal' or 'vertical').
      // Enhanced Broadcasting sends Twitch only to its assigned display. The other display (if any) needs its
      // own non-Enhanced Broadcasting instance, and the Enhanced Broadcasting display needs one too if it multistreams non-Twitch
      // targets.
      // Note: right now, the flow for Case C is the same flow as Case B. This is separated in the code out to make debugging easier
      // in the future since the logic for all the combinations is getting increasingly complex.
      await this.handleStartEnhancedBroadcastingDualOutput(code, context, time);
    } else if (this.views.isYouTubeDualStreaming) {
      // For YouTube dual streaming without enhanced broadcasting, the horizontal stream needs to be started before the vertical stream.
      // Don't set horizontal to Live here. Wait until the vertical Start signal arrives so that
      // streamingStatus only reports Live once both streams are actually running. Setting it early
      // causes a race where the UI shows "End Stream" before the vertical instance existed.
      if (context === 'horizontal') {
        try {
          await this.validateOrCreateOutputInstance({
            display: 'vertical',
            type: 'streaming',
            audioTrack: this.getStreamingAudioTrack(),
            context: 'vertical',
            start: true,
            isEnhancedBroadcasting: false,
          });
        } catch (e: unknown) {
          // Error will be surfaced from `createStreaming` for YouTube dual streaming only if
          // the vertical stream fails to start.
          console.error('Error starting vertical stream in YouTube dual streaming', e);

          this.handleFactoryOutputError(
            {
              type: 'streaming',
              signal: 'start',
              code: EOutputCode.Error,
              error: $t('Error starting vertical stream in YouTube dual streaming.'),
            },
            'vertical',
            EOBSOutputType.Streaming,
          );

          this.SET_STREAMING_STATUS(EStreamingState.Offline, context, time);
          this.streamingStatusChange.next(EStreamingState.Offline);
        }
      }

      if (context === 'vertical') {
        // Both streams have now started so set horizontal to Live first, then handleStartStreaming
        // sets vertical to Live and resolves the start streaming promise.
        this.SET_STREAMING_STATUS(EStreamingState.Live, 'horizontal', time);
        await this.handleStartStreaming(code, context);
      }
    } else {
      // In dual output mode without enhanced broadcasting, create the horizontal streaming instance after the vertical stream
      // has started. The start streaming promise resolves when the horizontal stream starts because the horizontal stream is the
      // last streaming instance created
      if (context === 'vertical') {
        try {
          await this.validateOrCreateOutputInstance({
            display: 'horizontal',
            type: 'streaming',
            audioTrack: this.getStreamingAudioTrack(),
            context: 'horizontal',
            start: true,
          });
        } catch (error: unknown) {
          if (!this.views.isCustomIngestDualOutput) throw error;
          this.rejectStartStreaming({ display: 'horizontal', error });
        }
      }

      if (context === 'horizontal') {
        // Finally, all conditions should be met to resolve the start streaming promise in dual output mode without enhanced broadcasting.
        // Only resolve the start streaming promise after the horizontal stream has started to prevent unintended side effects of duplicate
        // actions taken after starting the stream
        await this.handleStartStreaming(code, context);

        if (this.state.status.vertical.streaming === EStreamingState.Starting) {
          // The horizontal stream has started but the vertical stream status is still `Starting`. Update the vertical streaming status here,
          // instead of when the vertical stream actually starts, to prevent a race condition where the UI might show all streams as `Live`
          // when some streams may be still in the process of starting.
          this.SET_STREAMING_STATUS(EStreamingState.Live, 'vertical', time);
        }
      }
    }
  }

  /**
   * Shared handler for dual-output start signals when enhanced broadcasting is active and the
   * single-platform Twitch dual stream branch (Case A) doesn't apply. Covers:
   *   - Twitch dual stream + other platforms (Enhanced Broadcasting on both canvases via additionalVideo)
   *   - Twitch single-display Enhanced Broadcasting (Enhanced Broadcasting on one canvas)
   *
   * Iteratively creates non-Enhanced Broadcasting streaming instances for displays that have non-Twitch targets,
   * marks each display Live as its instance starts (or as Enhanced Broadcasting starts, for displays where Enhanced Broadcasting is
   * the sole stream provider), and finally resolves the start-streaming promise.
   */
  private async handleStartEnhancedBroadcastingDualOutput(
    code: EOBSOutputSignal,
    context: TOutputContext,
    time: string,
  ) {
    const displays: TDisplayType[] = ['horizontal', 'vertical'];

    // 1. Mark Live for the just-started display, or for Enhanced Broadcasting-only displays when Enhanced Broadcasting started.
    const markLive = (d: TDisplayType) => {
      this.SET_STREAMING_STATUS(EStreamingState.Live, d, time);
      this.streamingStatusChange.next(EStreamingState.Live);
    };

    if (context === 'horizontal' || context === 'vertical') {
      markLive(context);
    } else if (context === 'enhancedBroadcasting') {
      displays.forEach(d => {
        const targets =
          d === 'horizontal' ? this.views.horizontalStream : this.views.verticalStream;
        if (targets.length > 0 && !this.displayNeedsNonEnhancedBroadcastingInstance(d)) {
          markLive(d);
        }
      });
    }

    // 2. Create the next display that still needs its own non-Enhanced Broadcasting streaming instance.
    //    Iterate horizontal first so the vertical instance (if any) starts last.
    const nextDisplay = displays.find(
      d => this.displayNeedsNonEnhancedBroadcastingInstance(d) && !this.contexts[d].streaming,
    );

    if (nextDisplay) {
      await this.validateOrCreateOutputInstance({
        display: nextDisplay,
        type: 'streaming',
        audioTrack: this.getStreamingAudioTrack(),
        context: nextDisplay,
        start: true,
        isEnhancedBroadcasting: false,
      });
      return;
    }

    // 3. No more instances to create. Mark any remaining Enhanced Broadcasting-covered displays Live (covers the
    //    case where the last non-Enhanced Broadcasting instance just started while an Enhanced Broadcasting-only display still hadn't
    //    been marked — e.g. Enhanced Broadcasting had no Enhanced Broadcasting-only displays at Enhanced Broadcasting-start time but does now after
    //    instance creation). Then resolve via handleStartStreaming.
    if (context !== 'enhancedBroadcasting') {
      displays.forEach(d => {
        const targets =
          d === 'horizontal' ? this.views.horizontalStream : this.views.verticalStream;
        if (
          d !== context &&
          targets.length > 0 &&
          !this.contexts[d].streaming &&
          !this.displayNeedsNonEnhancedBroadcastingInstance(d)
        ) {
          markLive(d);
        }
      });
    }

    let resolveDisplay: TDisplayType;
    if (context !== 'enhancedBroadcasting') {
      resolveDisplay = context as TDisplayType;
    } else if (this.views.isTwitchDualStreamEnabled) {
      resolveDisplay = 'horizontal';
    } else {
      resolveDisplay = this.views.getPlatformDisplayType('twitch');
    }
    await this.handleStartStreaming(code, resolveDisplay);
  }

  private async handleStartSingleOutputStream(
    code: EOBSOutputSignal,
    context: TOutputContext,
    nextState: EStreamingState,
    time: string,
  ) {
    // Handle single output mode
    if (context === 'enhancedBroadcasting') {
      if (this.views.shouldSetupRestream) {
        await this.createStreaming({
          output: 'horizontal',
          audioTrack: this.getStreamingAudioTrack(),
          start: true,
          context: 'horizontal',
          isEnhancedBroadcasting: false,
        });
      } else {
        // In single output mode without restream, the enhanced broadcasting stream is the only stream.
        // Use 'horizontal' as the display since that is the default display context.
        await this.handleStartStreaming(code, 'horizontal');
        this.streamingStatusChange.next(nextState);
      }
    }

    if (context === 'horizontal') {
      await this.handleStartStreaming(code, context);
    } else if (context === 'vertical' && this.views.isLiveOutputEditingEnabled) {
      this.handleStartLiveOutputEditingStreamContext('vertical');
    } else if (context === 'vertical') {
      // This should not happen because the vertical stream is only created in dual output mode so reject the promise
      this.handleCleanupStreamingInstances({ skipHorizontal: false });

      this.SET_STREAMING_STATUS(EStreamingState.Offline, context, time);
      this.streamingStatusChange.next(EStreamingState.Offline);

      this.RESET_STREAM_INFO();
      this.rejectStartStreaming();

      this.createOBSError(
        EOBSOutputType.Streaming,
        'vertical',
        EOBSOutputSignal.Start,
        EOutputCode.Error,
        $t(
          'Vertical stream accidentally started in single output mode. Please report this to support.',
        ),
      );

      return;
    }

    if (this.isDisplayContext(context)) {
      this.SET_STREAMING_STATUS(nextState, context, time);
      this.streamingStatusChange.next(nextState);
    }
  }

  private handleStartLiveOutputEditingStreamContext(display: TDisplayType) {
    this.SET_STREAMING_STATUS(EStreamingState.Live, display, new Date().toISOString());
    this.streamingStatusChange.next(EStreamingState.Live);
    return;
  }

  /**
   * Handle stopping the stream
   * @remark Allows for consistency when handling stopping the stream in
   * different streaming modes (e.g. single output vs dual output).
   * @remark Signals and state changes are handled by the streaming signal handler
   * @param force - boolean, whether to force stop the stream
   */
  private async handleStopStreaming(force?: boolean) {
    if (this.views.isLiveOutputEditingEnabled) {
      this.resetLiveOutputEditing();
    }

    // Twitch dual streaming uses the `enhancedBroadcasting` instance but most of the
    // streaming signal handling work with the `horizontal` instance. Because the `horizontal`
    // instance is not streaming, but may exist to be used with the recording and replay buffer,
    // handle this case on its own.
    if (this.views.isTwitchDualStreaming) {
      await this.stopTwitchDualStreamOutputs();
      return;
    }

    // Recording must be stopped before stopping the replay buffer
    // for the correct order of destruction of the context instances
    const keepRecording = this.streamSettingsService.settings.keepRecordingWhenStreamStops;
    if (!keepRecording && this.getIsRecordingStatus(ERecordingState.Recording)) {
      this.toggleRecording();
    }

    const keepReplaying = this.streamSettingsService.settings.keepReplayBufferStreamStops;
    if (!keepReplaying && this.getIsReplayBufferStatus(EReplayBufferState.Running)) {
      this.stopReplayBuffer();
    }

    // Stop every active streaming output immediately. Relying on later cleanup can leave the
    // vertical stream alive while vertical recording or replay buffer finishes shutting down.
    if (this.stopActiveStreamingInstances(force)) {
      return;
    }

    // No display or enhanced broadcasting streaming instances exist. This can happen if a
    // previous stop completed asynchronously while a per-display status was left non-Offline
    // (e.g. an Enhanced Broadcasting-covered display whose status updates are driven by Enhanced Broadcasting signals that didn't
    // map cleanly). Recover by resetting any stale Live/Starting/Ending statuses to Offline
    // and running cleanup. Only surface a user-facing error if there's still an orphaned
    // streaming instance in some other context — that's the genuine "something's wrong" case.
    if (!this.contexts.horizontal.streaming && !this.contexts.vertical.streaming) {
      this.handleCleanupStreamingInstances({ skipHorizontal: true });

      const orphan = Object.keys(this.contexts).find(
        key =>
          this.contexts[key as TOutputContext].streaming !== null &&
          this.contexts[key as TOutputContext].streaming !== undefined,
      ) as TOutputContext | undefined;

      const offlineTime = new Date().toISOString();
      let resetAny = false;
      (['horizontal', 'vertical'] as TDisplayType[]).forEach(d => {
        if (this.state.status[d].streaming !== EStreamingState.Offline) {
          this.SET_STREAMING_STATUS(EStreamingState.Offline, d, offlineTime);
          resetAny = true;
        }
      });
      if (resetAny) this.streamingStatusChange.next(EStreamingState.Offline);

      if (orphan) {
        this.createOBSError(
          EOBSOutputType.Streaming,
          orphan,
          EOBSOutputSignal.Stop,
          EOutputCode.Error,
          $t('Error stopping stream: default streams do not exist.'),
        );
      }
    }
  }

  /**
   * Stop a Twitch Dual Stream
   * @remark Twitch dual stream uses the `enhancedBroadcasting` instance. Because a streaming instance
   * may exist for recording and replay buffer, handle dual streaming with Twitch on its own.
   */
  private async stopTwitchDualStreamOutputs() {
    // Recording must be stopped before the replay buffer
    const keepRecording = this.streamSettingsService.settings.keepRecordingWhenStreamStops;
    if (!keepRecording && this.getIsRecordingStatus(ERecordingState.Recording)) {
      await this.toggleRecording();
    }

    // Replay buffer must be stopped after the recording
    const keepReplaying = this.streamSettingsService.settings.keepReplayBufferStreamStops;
    if (!keepReplaying && this.getIsReplayBufferStatus(EReplayBufferState.Running)) {
      this.stopReplayBuffer();
    }

    // Stop the Twitch dual stream (enhanced broadcasting instance)
    if (this.contexts.enhancedBroadcasting.streaming) {
      this.contexts.enhancedBroadcasting.streaming.stop(true);
    } else {
      // This should never happen but to ensure that the stream does actually stop, cleanup here
      this.handleCleanupStreamingInstances({ skipHorizontal: false });
    }
  }

  private stopActiveStreamingInstances(force?: boolean): boolean {
    let stopped = false;
    const contextNames: TOutputContext[] = ['vertical', 'horizontal', 'enhancedBroadcasting'];

    contextNames.forEach(contextName => {
      const streaming = this.contexts[contextName].streaming;
      if (!streaming) return;
      if (!this.shouldStopStreamingOutputContext(contextName)) return;

      const forceStop =
        force ||
        (this.isDisplayContext(contextName) &&
          this.state.status[contextName].streaming === EStreamingState.Offline);

      // Stop retained instances too, so a pending reconnect is cancelled even if
      // the display's status has already changed to Offline.
      streaming.stop(forceStop);
      stopped = true;
    });

    return stopped;
  }

  private async createEnhancedBroadcastSingleStream() {
    const twitchDisplay = this.views.getPlatformDisplayType('twitch');
    const audioTrack = this.getStreamingAudioTrack();

    // Always create the enhanced broadcasting streaming instance first
    await this.validateOrCreateOutputInstance({
      display: twitchDisplay,
      type: 'streaming',
      audioTrack,
      context: 'enhancedBroadcasting',
      start: true,
      isEnhancedBroadcasting: true,
    });
  }

  private async createEnhancedBroadcastMultistream() {
    // The enhanced broadcasting instance carries Twitch, so it has to use the canvas Twitch is
    // assigned to. Outside dual output mode there is only the horizontal canvas.
    // Note: do not infer this from the horizontal display's ingest server. When both displays
    // are being restreamed, the horizontal server is a Streamlabs ingest whether or not Twitch
    // is on that display, so Twitch on the vertical display would be sent landscape.
    const display = this.views.isDualOutputMode
      ? this.views.getPlatformDisplayType('twitch')
      : 'horizontal';

    const outputSettings =
      display === 'horizontal'
        ? this.settingsService.views.values.Stream
        : this.settingsService.views.values.StreamSecond;

    this.videoSettingsService.validateVideoContext(display);

    // Restore Twitch stream for the display that is being restreamed
    const twitchService = getPlatformService('twitch') as TwitchService;
    const streamKey = twitchService.state.streamKey || (await twitchService.fetchStreamKey());

    this.streamSettingsService.setSettings(
      {
        key: streamKey,
        platform: 'twitch',
        streamType: 'rtmp_common',
        server: 'auto',
      },
      display,
    );

    await this.createStreaming({
      output: display,
      start: true,
      context: 'enhancedBroadcasting',
      isEnhancedBroadcasting: true,
    });

    this.streamSettingsService.setSettings(
      {
        streamType: 'rtmp_custom',
      },
      display,
    );

    this.streamSettingsService.setSettings(
      { ...outputSettings, streamType: 'rtmp_custom' },
      display,
    );
  }

  private async createEnhancedBroadcastDualOutput() {
    if (this.views.shouldSetupRestream && this.views.isEnhancedBroadcastingMultistream()) {
      await this.createEnhancedBroadcastMultistream();
    } else {
      await this.createEnhancedBroadcastSingleStream();
    }
  }

  private createStreamingInstance(
    contextName: TOutputContext = 'horizontal',
    mode: 'Simple' | 'Advanced',
    isEnhancedBroadcasting: boolean = false,
  ) {
    if (isEnhancedBroadcasting || contextName === 'enhancedBroadcasting') {
      // Ensure the native OBS enhanced broadcasting setting is enabled before
      // creating an Enhanced Broadcasting factory instance — the factory crashes if it isn't.
      if (!this.settingsService.isEnhancedBroadcasting()) {
        console.warn(
          'Enhanced broadcasting factory requested but native OBS Enhanced Broadcasting is not enabled. Enabling now.',
        );
        this.settingsService.setEnhancedBroadcasting(true);
      }

      try {
        this.contexts[contextName].streaming =
          mode === 'Advanced'
            ? (EnhancedBroadcastingAdvancedStreamingFactory.create() as IAdvancedStreaming)
            : (EnhancedBroadcastingSimpleStreamingFactory.create() as ISimpleStreaming);
      } catch (e: unknown) {
        console.error(
          'Failed to create enhanced broadcasting streaming instance, falling back to regular instance:',
          e,
        );
        this.contexts[contextName].streaming =
          mode === 'Advanced'
            ? (AdvancedStreamingFactory.create() as IAdvancedStreaming)
            : (SimpleStreamingFactory.create() as ISimpleStreaming);
      }
    } else {
      this.contexts[contextName].streaming =
        mode === 'Advanced'
          ? (AdvancedStreamingFactory.create() as IAdvancedStreaming)
          : (SimpleStreamingFactory.create() as ISimpleStreaming);
    }
  }

  /**
   * Create a streaming instance for the given display
   * @param display - The display to create the streaming for
   * @param index - The index of the audio track
   */
  private async createStreaming(settings: IStreamingContextSettings) {
    const display = this.views.getOutputDisplayType(settings.output);
    const contextName = settings.context || display;
    const start = settings.start || false;
    const index = settings.audioTrack;
    const isEnhancedBroadcasting = settings.isEnhancedBroadcasting || false;

    const mode = this.outputSettingsService.getSettings().mode;
    this.videoSettingsService.validateVideoContext(display);

    this.createStreamingInstance(contextName, mode, isEnhancedBroadcasting);

    if (!this.isStreamingInstance(this.contexts[contextName].streaming)) {
      const streamError = createStreamError(
        'UNKNOWN_STREAMING_ERROR_WITH_MESSAGE',
        {},
        $t('Failed to create stream. Please check your settings and try again.'),
      );

      this.setError(streamError);
      return;
    }

    if (this.isAdvancedStreaming(this.contexts[contextName].streaming)) {
      const stream = this.migrateSettings('streaming', contextName, isEnhancedBroadcasting) as
        | IAdvancedStreaming
        | IEnhancedBroadcastingAdvancedStreaming;

      if (!isEnhancedBroadcasting) {
        // stream audio track
        const audioTrack = index ?? stream.audioTrack ?? this.getStreamingAudioTrack();

        await this.validateOrCreateAudioTrack(audioTrack);
        stream.audioTrack = audioTrack;
      }

      // An extra safeguard to ensure that the vertical video context does not have global rescale
      // TODO: remove this when the comprehensive fix is done
      if (display === 'vertical') {
        stream.rescaling = false;
        stream.rescaleFilter = EScaleType.Disable;
      }

      // Twitch VOD audio track
      if (stream.enableTwitchVOD && stream.twitchTrack) {
        await this.validateOrCreateAudioTrack(stream.twitchTrack);
      } else if (stream.enableTwitchVOD) {
        console.error('Twitch VOD is enabled but no Twitch audio track is set.');
        this.rejectStartStreaming();
        this.setError(
          createStreamError(
            'UNKNOWN_STREAMING_ERROR_WITH_MESSAGE',
            {},
            'Twitch VOD is enabled but no Twitch audio track is set. Please select a Twitch audio track in the output settings and try again.',
          ),
        );
        this.handleDestroyOutputContexts(contextName);

        return;
      }

      this.contexts[contextName].streaming = stream as
        | IAdvancedStreaming
        | IEnhancedBroadcastingAdvancedStreaming;
    } else if (this.isSimpleStreaming(this.contexts[contextName].streaming)) {
      const stream = this.migrateSettings('streaming', contextName, isEnhancedBroadcasting) as
        | ISimpleStreaming
        | IEnhancedBroadcastingSimpleStreaming;

      stream.audioEncoder = AudioEncoderFactory.create(
        'ffmpeg_aac',
        `audio-encoder-streaming-${display}`,
      );
      stream.audioEncoder.bitrate = Number(
        this.settingsService.views.values.Output.ABitrate ?? 160,
      );
      this.contexts[contextName].streaming = stream as
        | ISimpleStreaming
        | IEnhancedBroadcastingSimpleStreaming;
    } else {
      throwStreamError(
        'UNKNOWN_STREAMING_ERROR_WITH_MESSAGE',
        {},
        'Unable to create streaming instance',
      );
    }

    if (
      start &&
      (this.views.isTwitchDualStreaming ||
        (contextName === 'enhancedBroadcasting' && this.views.isTwitchDualStreamEnabled))
    ) {
      // Twitch dual streaming uses a single streaming connection that sends both canvases,
      // so the primary video is horizontal and additionalVideo is vertical.
      // Only apply this when the streaming instance is actually being started for streaming,
      // not when it is created as a dependency for recording/replay buffer.
      // Validate both video contexts to prevent crashes from null video references.

      // The horizontal video context should never be null at this point because the app requires at least a horizontal
      // video context to render the display. But add a check just in case to prevent crashes.
      this.videoSettingsService.validateVideoContext('horizontal');
      this.videoSettingsService.validateVideoContext('vertical');

      this.contexts[contextName].streaming.video = this.videoSettingsService.contexts.horizontal;
      (this.contexts[contextName].streaming as
        | IEnhancedBroadcastingSimpleStreaming
        | IEnhancedBroadcastingAdvancedStreaming).additionalVideo = this.videoSettingsService.contexts.vertical;
    } else {
      this.contexts[contextName].streaming.video = this.videoSettingsService.contexts[display];
    }

    this.configureStreamingService(contextName, display);
    const delay = DelayFactory.create();

    delay.enabled = this.streamSettingsService.settings.delayEnable;
    delay.delaySec = this.streamSettingsService.settings.delaySec;
    delay.preserveDelay = this.streamSettingsService.settings.preserveDelay;
    this.contexts[contextName].streaming.delay = delay;

    const obsAdvancedSettings = this.settingsService.views.values.Advanced;

    const reconnect = ReconnectFactory.create();
    reconnect.enabled = obsAdvancedSettings.Reconnect;
    reconnect.retryDelay = obsAdvancedSettings.RetryDelay;
    reconnect.maxRetries = obsAdvancedSettings.MaxRetries;
    this.contexts[contextName].streaming.reconnect = reconnect;

    const network = NetworkFactory.create();

    network.bindIP = obsAdvancedSettings.BindIP;
    network.enableDynamicBitrate = obsAdvancedSettings.DynamicBitrate;
    network.enableOptimizations = obsAdvancedSettings.NewSocketLoopEnable;
    network.enableLowLatency = obsAdvancedSettings.LowLatencyEnable;
    this.contexts[contextName].streaming.network = network;

    if (start) {
      const isEnhancedBroadcastingContext =
        isEnhancedBroadcasting || contextName === 'enhancedBroadcasting';

      if (isEnhancedBroadcastingContext) {
        this.clearEnhancedBroadcastingResolutionChangeNotification();
      }

      try {
        this.startStreamingOutput(contextName);
      } catch (e: unknown) {
        if (this.views.isCustomIngestDualOutput) throw e;
        console.error('Error starting streaming:', e);
        // Surface YouTube vertical display error to the user
        if (this.views.isYouTubeDualStreaming && display === 'vertical') {
          throwStreamError(
            'UNKNOWN_STREAMING_ERROR_WITH_MESSAGE',
            {},
            $t('Error starting vertical stream in YouTube dual streaming.'),
          );
        }

        const message =
          (e as any)?.message ??
          $t('An unknown error occurred while starting the stream. Please try again.');

        this.createOBSError(
          EOBSOutputType.Streaming,
          contextName,
          EOBSOutputSignal.Start,
          EOutputCode.Error,
          message,
        );

        this.handleDestroyOutputContexts(contextName);
      }
    }

    return Promise.resolve(this.contexts[contextName].streaming);
  }

  private getOutputStreamSettings(display: TDisplayType) {
    if (display === 'horizontal') return this.settingsService.views.values.Stream;
    if (this.views.isCustomIngestDualOutput) {
      const vertical = this.streamSettingsService.state.customIngestVertical;
      return {
        streamType: 'rtmp_custom',
        server: vertical?.server ?? '',
        key: vertical?.key ?? '',
      };
    }
    return this.settingsService.views.values.StreamSecond;
  }

  private configureStreamingService(contextName: TOutputContext, display: TDisplayType) {
    const streaming = this.contexts[contextName].streaming;
    if (!streaming) throw new Error(`No streaming instance for ${contextName}`);

    const streamSettings = this.getOutputStreamSettings(display);

    let service: IService | undefined;
    try {
      if (contextName === 'enhancedBroadcasting') {
        // Enhanced Broadcasting requires the common Twitch service. The legacy
        // getter creates a separate native service, so release it after reading.
        const legacyService = ServiceFactory.legacySettings;
        try {
          service = ServiceFactory.create(
            'rtmp_common',
            'enhanced-broadcasting-service',
            legacyService.settings,
          );
        } finally {
          ServiceFactory.destroy(legacyService);
        }
        service.update(streamSettings);
      } else if (
        !this.views.protectedModeEnabled &&
        (display === 'horizontal' || !this.views.isCustomIngestDualOutput) &&
        this.isStreamingInstance(streaming)
      ) {
        service = ServiceFactory.legacySettings;
        service.update(streamSettings);
      } else {
        // The saved primary service contains provider-specific settings. Seeding
        // another destination from it can label a custom RTMP service as Twitch.
        service = ServiceFactory.create(
          streamSettings.streamType,
          `${contextName}-service`,
          streamSettings,
        );
      }

      streaming.service = service;
    } catch (e: unknown) {
      if (service) ServiceFactory.destroy(service);
      throw e;
    }

    const previousService = this.streamingServices.get(streaming);
    this.streamingServices.set(streaming, service);
    if (previousService) ServiceFactory.destroy(previousService);
  }

  private releaseStreamingService(streaming: object) {
    const service = this.streamingServices.get(streaming);
    if (!service) return;

    ServiceFactory.destroy(service);
    this.streamingServices.delete(streaming);
  }

  private getStreamingAudioTrack() {
    const audioTrack = this.settingsService.views.streamTrack + 1;
    return Number.isFinite(audioTrack) && audioTrack > 0 ? audioTrack : 1;
  }

  /**
   * RECORDING
   */

  /**
   * @deprecated Use toggleRecording instead
   */
  startRecording() {
    this.toggleRecording();
  }

  /**
   * @deprecated Use toggleRecording instead
   */
  stopRecording() {
    this.toggleRecording();
  }

  async toggleRecording() {
    try {
      if (this.getIsRecordingStatus(ERecordingState.Recording)) {
        await this.handleStopRecording();
      } else if (this.getIsRecordingStatus(ERecordingState.Offline)) {
        await this.handleStartRecording();
      } else if (this.getIsRecordingStatus(ERecordingState.Writing)) {
        console.error(
          'Recording is currently writing, prompt user for confirmation to force stop recording',
        );

        this.outputErrorOpen = true;
        remote.dialog
          .showMessageBox(Utils.getMainWindow(), {
            buttons: ['Cancel', 'Ok'],
            title: $t('Recording in Progress'),
            type: 'warning',
            message: $t(
              'Recording is currently saving to disk. Do you want to force stop the recording?',
            ),
          })
          .then(({ response }) => {
            if (response === 1) {
              if (this.contexts.horizontal.recording !== null) {
                this.contexts.horizontal.recording.stop(true);
              }

              if (this.contexts.vertical.recording !== null) {
                this.contexts.vertical.recording.stop(true);
              }
            }
            this.outputErrorOpen = false;
          })
          .catch(() => {
            this.outputErrorOpen = false;
          });
      } else {
        console.warn(
          'Recording in-progress, cannot toggle recording in state ',
          this.views.recordingStatus,
        );
      }
    } catch (e: unknown) {
      console.error('Error toggling recording:', e);

      // Create a `StreamError` to correctly display the error message
      const display =
        this.state.status.horizontal.recording !== ERecordingState.Offline
          ? 'horizontal'
          : 'vertical';
      const message =
        (e as any).message ?? $t('An unknown Recording error occurred. Please try again.');

      // Destroy any existing recording instance and reset the recording state
      // Do not return or throw an error afterwards to allow for the stream and replay buffer to still be toggled
      this.handleDestroyOutputContexts(display);

      this.createOBSError(
        EOBSOutputType.Recording,
        display,
        EOBSOutputSignal.Stop,
        EOutputCode.Error,
        message,
      );
    }
  }

  private async handleStartRecording() {
    const releaseOutputStart = videoOutputCoordinator.beginOutputStart();
    try {
      await this.handleStartRecordingWithReservation();
    } finally {
      releaseOutputStart();
    }
  }

  private async handleStartRecordingWithReservation() {
    // Only attempt to create recording instances if the recording status is offline
    // This prevents errors when trying to create a recording instance when one already exists
    if (this.isRecording) {
      console.warn('Recording already in progress');
      return;
    }

    // To prevent errors, if the recording display is not set to a valid value,
    // correct it to the default display, which is 'horizontal'.
    // Also show recording UI when using AI highlighter
    if (
      !this.views.settings.recording ||
      !['horizontal', 'vertical', 'both'].includes(this.views.settings.recording) ||
      this.highlighterService.views.useAiHighlighter
    ) {
      const settings = cloneDeep(this.views.settings);
      this.streamSettingsService.setSettings({
        goLiveSettings: { ...settings, recording: 'horizontal' },
      });
    }

    if (this.views.isDualOutputMode && !this.highlighterService.views.useAiHighlighter) {
      if (this.views.isDualOutputRecording || this.views.settings.recording === 'horizontal') {
        await this.validateOrCreateOutputInstance({
          display: 'horizontal',
          type: 'recording',
          audioTrack: 1,
          context: 'horizontal',
          start: true,
        });
      }

      if (this.views.isDualOutputRecording || this.views.settings.recording === 'vertical') {
        // Add analytics for dual output recording
        this.usageStatisticsService.recordFeatureUsage('DualOutputRecording');

        // TODO Fix after merge: There is a bug with creating the vertical recording without having created a horizontal
        // recording instance first in the app's current session. A band-aid solution is to always create the
        // horizontal recording instance and then destroy it since we won't be using it.
        if (this.contexts.horizontal.recording === null) {
          await this.createTemporaryHorizontalRecording();
        }

        await this.validateOrCreateOutputInstance({
          display: 'vertical',
          type: 'recording',
          audioTrack: 2,
          context: 'vertical',
          start: true,
        });
      }
    } else {
      // In single output mode, only record using the horizontal display
      await this.validateOrCreateOutputInstance({
        display: 'horizontal',
        type: 'recording',
        audioTrack: 1,
        context: 'horizontal',
        start: true,
      });
    }
  }

  /**
   * Creates and destroys a horizontal recording instance
   * @remark  There is a bug with creating the vertical recording without having created a horizontal
   * recording instance first in the app's current session. A band-aid solution is to always create the
   * horizontal recording instance and then destroy it since we won't be using it.
   */
  private async createTemporaryHorizontalRecording() {
    // TODO: Revisit after merge video encoder backend changes. There is a bug with creating the vertical recording
    // without having created a horizontal recording instance first in the app's current session. A band-aid solution
    // is to always create the horizontal recording instance and then destroy it since we won't be using it.
    if (this.contexts.horizontal.recording === null) {
      await this.validateOrCreateOutputInstance({
        display: 'horizontal',
        type: 'recording',
        audioTrack: 1,
        context: 'horizontal',
        start: false,
      });
      await Utils.sleep(500);
      await this.destroyOutputContextIfExists('horizontal', 'recording');
    }
  }

  private async handleStopRecording() {
    const mode = this.views.isDualOutputMode ? 'Dual Output: ' : 'Single Output: ';
    if (this.views.isDualOutputMode && !this.highlighterService.views.useAiHighlighter) {
      // Stop dual output recording
      if (
        this.views.isDualOutputRecording &&
        this.contexts.vertical.recording !== null &&
        this.contexts.horizontal.recording !== null &&
        this.state.status.vertical.recording === ERecordingState.Recording &&
        this.state.status.horizontal.recording === ERecordingState.Recording
      ) {
        this.contexts.horizontal.recording.stop();

        // When recording both displays in dual output mode, sleep for 2 seconds to allow a different time stamp to be generated
        // because the recording history uses the time stamp as keys. If the same time stamp is used, the entry will be replaced
        // in the recording history. Note: the horizontal recording may still be in progress but this should not cause any issues
        // because each recording instance shuts down independently without referencing any other recording instance.
        await new Promise(resolve => setTimeout(resolve, 2000));

        this.contexts.vertical.recording.stop();
        return;
      }

      // Stop vertical recording
      // This is only called in dual output mode because recording the vertical display is not a feature for single output mode
      // This is also a failsafe to prevent errors in case the vertical recording failed to stop for some reason
      if (
        this.contexts.vertical.recording !== null &&
        this.state.status.vertical.recording === ERecordingState.Recording
      ) {
        this.contexts.vertical.recording.stop(true);
        return;
      }

      // Stop horizontal recording
      // This can be called in both single and dual output modes
      if (
        this.contexts.horizontal.recording !== null &&
        this.state.status.horizontal.recording === ERecordingState.Recording
      ) {
        this.contexts.horizontal.recording.stop(true);
      }
    } else {
      // Stop recording in single output mode
      // Note: This will always only be the horizontal display because recording the vertical display is only a
      // feature for dual output mode
      if (
        this.contexts.horizontal.recording !== null &&
        this.state.status.horizontal.recording === ERecordingState.Recording
      ) {
        this.contexts.horizontal.recording.stop();
      }
    }
  }

  /**
   * Create a recording instance for the given display
   * @param display - The display to create the recording for
   * @param index - The index of the audio track
   */
  private async createRecording(settings: IRecordingContextSettings) {
    const display = settings.display;
    const index = settings.audioTrack;
    const start = settings.start || false;
    const mode = this.outputSettingsService.getSettings().mode;

    // recordings must have a streaming instance
    await this.validateOrCreateOutputInstance({
      display,
      type: 'streaming',
      audioTrack: index,
      start: false,
    });

    // Ensure the streaming instance's video context matches the recording's display.
    // When `isTwitchDualStreaming` is true, createStreaming sets the streaming video to
    // horizontal for all contexts. For recording, we need the streaming dependency to
    // use the correct display's canvas so that the recording captures the right output.
    this.videoSettingsService.validateVideoContext(display);
    if (this.contexts[display].streaming) {
      this.contexts[display].streaming.video = this.videoSettingsService.contexts[display];
    }

    this.contexts[display].recording =
      mode === 'Advanced'
        ? (AdvancedRecordingFactory.create() as IAdvancedRecording)
        : (SimpleRecordingFactory.create() as ISimpleRecording);

    // assign settings to the recording instance
    if (this.isAdvancedRecording(this.contexts[display].recording)) {
      // cast the recording instance to advanced recording to be able to set the values correctly
      const recording = this.migrateSettings('recording', display) as IAdvancedRecording;
      // output resolutions: use the rescale resolution when rescaling is enabled,
      // otherwise fall back to the canvas output resolution
      if (!recording.rescaling) {
        const resolution = this.videoSettingsService.outputResolutions[display];
        recording.outputWidth = resolution.outputWidth;
        recording.outputHeight = resolution.outputHeight;
      }

      // create recording tracks, if necessary
      if (Number.isFinite(recording.mixer)) {
        for (let index = 1; index <= 6; index++) {
          if (recording.mixer & (1 << (index - 1))) {
            await this.validateOrCreateAudioTrack(index);
          }
        }
      }

      // to prevent reference errors, cast the recording instance
      this.contexts[display].recording = recording as IAdvancedRecording;
    } else {
      // cast the recording instance to simple recording to be able to set the values correctly
      const recording = this.migrateSettings('recording', display) as ISimpleRecording;

      recording.audioEncoder = AudioEncoderFactory.create(
        this.outputSettingsService.getRecordingAudioEncoderSettings(),
        `audio-encoder-recording-${display}`,
      );
      // Simple standalone recording has always used 192 Kbps. Stream quality shares stream audio.
      recording.audioEncoder.bitrate = 192;

      // to prevent reference errors, cast the recording instance
      this.contexts[display].recording = recording as ISimpleRecording;
    }

    // handle setting the stream
    if (this.isAdvancedStreaming(this.contexts[display].streaming)) {
      const stream = this.contexts[display].streaming as IAdvancedStreaming;
      this.contexts[display].recording.streaming = stream as IAdvancedStreaming;
    } else if (this.isSimpleStreaming(this.contexts[display].streaming)) {
      const stream = this.contexts[display].streaming as ISimpleStreaming;
      this.contexts[display].recording.streaming = stream as ISimpleStreaming;
    } else {
      const recordingError = createStreamError(
        'UNKNOWN_RECORDING_ERROR',
        {},
        $t('Failed to create recording. Please check your settings and file path and try again.'),
      );

      this.setError(recordingError);
    }

    // assign context
    this.contexts[display].recording.video = this.videoSettingsService.contexts[display];

    // set signal handler
    this.contexts[display].recording.signalHandler = async (signal: EOutputSignal) => {
      await this.handleSignal(signal, display);
    };

    if (start) {
      try {
        this.contexts[display].recording.start();
      } catch (e: unknown) {
        console.error('Error starting recording:', e);

        let errorMessage = $t('An unknown error occurred. Please try again.');
        if (e instanceof Error) errorMessage = e.message;
        else if (typeof e === 'string') errorMessage = e;
        this.createOBSError(
          EOBSOutputType.Recording,
          display,
          EOBSOutputSignal.Start,
          EOutputCode.Error,
          errorMessage,
        );

        this.handleDestroyOutputContexts(display);
      }
    }

    return this.contexts[display].recording;
  }

  private migrateSettings(
    type: 'streaming' | 'recording',
    contextName: TOutputContext,
    isEnhancedBroadcastingContext: boolean = false,
  ) {
    const mode = this.outputSettingsService.getSettings().mode;
    const display = this.isDisplayContext(contextName) ? contextName : 'horizontal';
    const settings =
      type === 'streaming'
        ? this.getStreamingOutputSettings(display)
        : this.outputSettingsService.getRecordingSettings(display);

    const instance = this.contexts[contextName][type];
    const autoOptimizerLeg =
      type === 'streaming' ? this.getAutoOptimizerOutputForContext(contextName) : undefined;

    // TODO: Revisit after merge video encoder backend changes to see if this should be surfaced to the user
    if (!instance) {
      throwStreamError(
        'UNKNOWN_STREAMING_ERROR_WITH_MESSAGE',
        {},
        `No instance found for context ${contextName} and type ${type} when migrating settings`,
      );
    }

    Object.entries(settings).forEach(([key, value]) => {
      if (value === undefined) return;

      // share the video encoder with the recording instance if it exists
      if (
        key === 'videoEncoder' &&
        (contextName !== 'enhancedBroadcasting' || isEnhancedBroadcastingContext)
      ) {
        let encoderSettings =
          type === 'streaming'
            ? this.outputSettingsService.getStreamingVideoEncoderSettings(
                mode,
                settings.videoEncoder,
              )
            : this.outputSettingsService.getRecordingVideoEncoderSettings(
                mode,
                settings.videoEncoder,
              );

        if (type === 'streaming' && autoOptimizerLeg) {
          // Output settings are global, while Dual Output can create one encoder
          // per display. Apply only the per-output bitrate here; the encoder ID
          // is persisted transactionally when it is common and remains under the
          // existing factory's compatibility checks.
          encoderSettings = {
            ...encoderSettings,
            bitrate: autoOptimizerLeg.bitrate,
          };
        }

        instance.videoEncoder = VideoEncoderFactory.create(
          settings.videoEncoder,
          `video-encoder-${type}-${contextName}`,
          encoderSettings,
        );

        if (instance.videoEncoder.lastError) {
          console.error(
            'Error creating encoder',
            settings.videoEncoder,
            instance.videoEncoder.lastError,
          );
          throw new Error(instance.videoEncoder.lastError);
        }
      } else {
        (instance as any)[key] = value;
      }
    });

    return instance;
  }

  private getAutoOptimizerOutputForContext(contextName: TOutputContext) {
    const profile = this.state.info.settings?.autoOptimizerProfile;
    if (contextName === 'enhancedBroadcasting') return;

    const display: TDisplayType = contextName === 'vertical' ? 'vertical' : 'horizontal';
    return autoOptimizerStandardOutputForDisplay(profile, display);
  }

  private getStreamingOutputSettings(display: TDisplayType) {
    const settings = this.outputSettingsService.getStreamingSettings(display);
    return this.views.isCustomIngestDualOutput ? { ...settings, enableTwitchVOD: false } : settings;
  }

  /** Install a fresh attempt's callback on the current streaming instance. */
  private configureStreamingSignals(context: TOutputContext) {
    const streaming = this.contexts[context].streaming;
    if (!streaming) return;

    const signalHandler: (signal: EOutputSignal) => Promise<void> = createStreamingSignalHandler({
      // Callback identity invalidates queued JavaScript work from a retained
      // instance's previous attempt; it does not drain OSN's native signal queue.
      isCurrent: () =>
        this.contexts[context].streaming === streaming && streaming.signalHandler === signalHandler,
      handleSignal: signal => this.handleSignal(signal, context),
      handleStopped: signal => this.handleStreamingStopped(signal, context),
    });
    streaming.signalHandler = signalHandler;
  }

  /**
   * Begin an explicit streaming attempt, including on an instance retained by recording/replay.
   * Install its handler before native start can emit an early Stop or delayed Activate.
   * Does nothing if the context no longer has a streaming instance.
   * Native start exceptions propagate to the caller's existing error handling.
   */
  private startStreamingOutput(context: TOutputContext) {
    this.configureStreamingSignals(context);
    this.contexts[context].streaming?.start();
  }

  /**
   * Signal handler for the Factory API for streaming, recording, and replay buffer
   * @param info - The signal info
   * @param context - The context to handle the signal for
   */
  private async handleSignal(info: EOutputSignal, context: TOutputContext) {
    const type = info.type as EOBSOutputType;
    try {
      if (this.handleEnhancedBroadcastingResolutionChangeSignal(info)) {
        return;
      }

      if (info.code !== EOutputCode.Success) {
        // handle errors before attempting anything else
        console.error('Output Signal Error:', info, context);

        if (!info.error || info.error === '') {
          info.error = $t('An unknown %{type} error occurred.', {
            type: outputType(type),
          });
        }

        await this.handleFactoryOutputError(info, context, type);
      } else if (type === EOBSOutputType.Streaming) {
        await this.handleStreamingSignal(info, context);
      } else if (type === EOBSOutputType.Recording && this.isDisplayContext(context)) {
        await this.handleRecordingSignal(info, context);
      } else if (type === EOBSOutputType.ReplayBuffer && this.isDisplayContext(context)) {
        await this.handleReplayBufferSignal(info, context);
      } else {
        console.log('Unknown Output Signal or Error:', context, info);
      }
    } catch (e: unknown) {
      console.error('Error handling output signal:', e);
      await this.handleFactoryOutputError(info, context, type);
      this.RESET_STREAM_INFO();
      this.rejectStartStreaming();
    }
  }

  private handleEnhancedBroadcastingResolutionChangeSignal(info: EOutputSignal): boolean {
    const notification = createResolutionChangeNotification(info);
    if (!notification) return false;

    this.clearEnhancedBroadcastingResolutionChangeNotification();
    this.notificationsService.push(notification);
    return true;
  }

  private clearEnhancedBroadcastingResolutionChangeNotification() {
    this.notificationsService.removeByCode(RESOLUTION_CHANGE_NOTIFICATION_CODE);
  }

  private async handleStreamingSignal(info: EOutputSignal, context: TOutputContext) {
    console.info('Streaming Signal:', JSON.stringify(info, null, 2), context);

    // map signals to status
    const nextState: EStreamingState = ({
      [EOBSOutputSignal.Starting]: EStreamingState.Starting,
      [EOBSOutputSignal.Activate]: EStreamingState.Starting,
      [EOBSOutputSignal.Start]: EStreamingState.Live,
      [EOBSOutputSignal.Stopping]: EStreamingState.Ending,
      [EOBSOutputSignal.Stop]: EStreamingState.Offline,
      [EOBSOutputSignal.Reconnect]: EStreamingState.Reconnecting,
      [EOBSOutputSignal.ReconnectSuccess]: EStreamingState.Live,
    } as Dictionary<EStreamingState>)[info.signal];

    // We received a signal we didn't recognize
    if (!nextState) {
      await this.handleFactoryOutputError(info, context, EOBSOutputType.Streaming);
      return;
    }

    const time = new Date().toISOString();

    if (info.signal === EOBSOutputSignal.Start) {
      if (this.views.isLiveOutputEditingEnabled) {
        // Only send the `Start` signal for the new streaming context if creating mid-stream.
        // Running the full start streaming flow would restart any streaming, recording, and
        // replay buffer instances that are already running, interrupting them.
        if (this.isDisplayContext(context) && this.addingDisplayTargets.has(context)) {
          this.addingDisplayTargets.delete(context);
          this.handleStartLiveOutputEditingStreamContext(context);
          this.numInstances++;
          return;
        }
      }

      if (this.views.isDualOutputMode) {
        await this.handleStartDualOutputStream(info.signal, context, time);
      } else {
        await this.handleStartSingleOutputStream(info.signal, context, nextState, time);
      }
      // Memoize number of streaming instances for performance metrics calculation
      this.numInstances++;

      // Updating state for the UI is handled in the above functions
      return;
    } else if (info.signal === EOBSOutputSignal.Activate) {
      // Currently, do nothing on `activate` because the `starting` signal has handled settings the starting
      // streaming status. The `activate` signal is sent after the `starting` signal and is used to indicate that
      // the stream has successfully been created and is ready to start. The `start` signal is sent after the
      // `activate` signal and is used to indicate that the stream has started. The start streaming promise will
      // be resolved on the `start` signal.
      return;
    } else if (info.signal === EOBSOutputSignal.Starting) {
      // Do nothing on the `starting` signal except for updating the streaming status to `starting` for the UI,
      // which happens below
    } else if (info.signal === EOBSOutputSignal.Stopping) {
      // Ignore stopping signals when updating stream targets mid-stream
      if (this.isUpdatingHorizontalStream || this.isUpdatingVerticalStream) return;

      const isEnhancedBroadcastDualOutputStopping =
        this.views.isDualOutputMode &&
        this.state.enhancedBroadcasting &&
        context === 'vertical' &&
        !this.contexts.horizontal.streaming;

      const isTwitchDualStreamStopping =
        context === 'enhancedBroadcasting' && this.views.isTwitchDualStreaming;

      const isEnhancedBroadcastSingleOutputStopping =
        context === 'enhancedBroadcasting' &&
        !this.views.isDualOutputMode &&
        !this.views.shouldSetupRestream;

      if (
        context === 'horizontal' ||
        isEnhancedBroadcastDualOutputStopping ||
        isTwitchDualStreamStopping ||
        isEnhancedBroadcastSingleOutputStopping
      ) {
        this.sendStreamEndEvent();
      }
    } else if (info.signal === EOBSOutputSignal.Stop) {
      // Publish Offline now; instance cleanup waits for capture deactivation.
      // Error handling with a stop signal is handled in the `signalHandler`.
    } else if (info.signal === EOBSOutputSignal.Reconnect) {
      this.sendReconnectingNotification();
    } else if (info.signal === EOBSOutputSignal.ReconnectSuccess) {
      this.clearReconnectingNotification();
    }

    this.updateStreamingStatus(nextState, context, time);
  }

  /** Publish an output's state to the display contexts whose stream status it owns. */
  private updateStreamingStatus(nextState: EStreamingState, context: TOutputContext, time: string) {
    if (this.isDisplayContext(context)) {
      this.SET_STREAMING_STATUS(nextState, context, time);
      this.streamingStatusChange.next(nextState);
    } else if (context === 'enhancedBroadcasting' && this.views.isTwitchDualStreaming) {
      // For Twitch dual streaming, the enhanced broadcasting instance acts as the primary stream.
      // Map its status updates to the horizontal display context for the UI.
      this.SET_STREAMING_STATUS(nextState, 'horizontal', time);
      this.streamingStatusChange.next(nextState);
    } else if (context === 'enhancedBroadcasting') {
      // Enhanced Broadcasting signals (every case except single-platform Twitch dual stream, handled above).
      // Covers:
      //   - Twitch dual stream + other platforms (Enhanced Broadcasting on both canvases via additionalVideo)
      //   - Twitch single-display Enhanced Broadcasting (Enhanced Broadcasting on one canvas only)
      //   - Single output Enhanced Broadcasting without restream
      // Map Enhanced Broadcasting's status updates to every display where Enhanced Broadcasting is the sole stream provider — those
      // displays don't have their own non-enhanced broadcasting instance to drive status, so without this they'd
      // stay stuck at whatever was last set during start (typically Live from
      // handleStartEnhancedBroadcastingDualOutput).
      //
      // We deliberately don't gate on `state.enhancedBroadcasting` here: toggleStreaming flips
      // that to false synchronously after handleStopStreaming returns, before Enhanced Broadcasting's
      // Stopping/Stop signals arrive. The Enhanced Broadcasting context only fires signals if its instance
      // exists, so the context check is sufficient to know this is a real Enhanced Broadcasting signal.
      //
      // In single output mode if the stream is just Twitch Enhanced Broadcasting, map the streaming status to the
      // horizontal display streaming status so the UI updates correctly.
      if (!this.views.isDualOutputMode && !this.views.hasMultipleTargetsEnabled) {
        this.SET_STREAMING_STATUS(nextState, 'horizontal', time);
        this.streamingStatusChange.next(nextState);
        return;
      }

      let updated = false;
      (['horizontal', 'vertical'] as TDisplayType[]).forEach(d => {
        const targets =
          d === 'horizontal' ? this.views.horizontalStream : this.views.verticalStream;
        if (targets.length > 0 && !this.displayNeedsNonEnhancedBroadcastingInstance(d)) {
          this.SET_STREAMING_STATUS(nextState, d, time);
          updated = true;
        }
      });
      if (updated) this.streamingStatusChange.next(nextState);
    }
  }

  /** Finalize terminal Stop when capture is inactive, including startup failure before Activate. */
  private async handleStreamingStopped(info: EOutputSignal, context: TOutputContext) {
    try {
      // Error Stop signals take a separate reporting path, so publish their
      // terminal state here too before checking whether contexts can be released.
      this.updateStreamingStatus(EStreamingState.Offline, context, new Date().toISOString());

      // Even though this flag is checked with `isLiveOutputEditingEnabled`, check for it here to preserve the
      // existing behavior of what is currently live. This is to preserve testing the if/else logic for only
      // users with the flag. In other places, the `isLiveOutputEditingEnabled` check is enough to gate the logic.
      if (
        this.incrementalRolloutService.views.featureIsEnabled(EAvailableFeatures.liveOutputEditing)
      ) {
        if (this.views.isLiveOutputEditingEnabled) {
          // When live output editing, if a display has no targets left the streaming context
          // and it is not being used for recording or replay buffer, that display's streaming instance
          // should be cleaned up
          const isUpdatingTarget =
            (this.isUpdatingHorizontalStream && context === 'horizontal') ||
            (this.isUpdatingVerticalStream && context === 'vertical');

          if (this.isUpdatingHorizontalStream && context === 'horizontal') {
            this.isUpdatingHorizontalStream = false;
          }
          if (this.isUpdatingVerticalStream && context === 'vertical') {
            this.isUpdatingVerticalStream = false;
          }

          if (isUpdatingTarget) {
            // This display lost its last target while the other display keeps streaming, so only
            // destroy this display's contexts. `handleCleanupStreamingInstances` below would stop
            // every other streaming context, which would end the stream on the display that is
            // still live. The status is already Offline so `handleDestroyOutputContexts`
            // can release this display's streaming instance.
            await this.handleDestroyOutputContexts(context);

            // Update number of streaming instances
            this.numInstances = Object.values(this.contexts).filter(
              c => c.streaming !== null && c.streaming !== undefined,
            ).length;
            return;
          }
        } else {
          // Reset mid-stream update flags
          if (this.isUpdatingHorizontalStream && context === 'horizontal') {
            this.isUpdatingHorizontalStream = false;
          }
          if (this.isUpdatingVerticalStream && context === 'vertical') {
            this.isUpdatingVerticalStream = false;
          }
        }
      }

      // Handle stopping recording and replay buffer started by AI Highlighter.
      // handleStopStreaming already stops these for the normal recordWhenStreaming/
      // replayBufferWhileStreaming settings, so only stop here for outputs that
      // the highlighter started (which handleStopStreaming doesn't know about).
      if (this.highlighterService.shouldStartHighlighterOutputs) {
        if (this.isRecording) {
          await this.toggleRecording();
        }

        if (this.isReplayBufferActive) {
          this.stopReplayBuffer();
        }
      }

      // Handle Twitch dual streaming separately because it does not use the horizontal streaming instance
      // so we can't rely on the horizontal streaming instance signals
      if (context === 'enhancedBroadcasting' && this.views.isTwitchDualStreaming) {
        await this.handleDestroyOutputContexts('enhancedBroadcasting');
        await this.handleDestroyOutputContexts('horizontal');
        await this.handleDestroyOutputContexts('vertical');

        // Reset the number of streaming instances to zero because `isTwitchDualStreaming` is only true if
        // it is the only streaming instance that goes live, so all other streaming instances that exist
        // only exist for the recording and/or replay buffer instances.
        this.numInstances = 0;
      }

      if (
        context === 'horizontal' ||
        (context === 'vertical' && !this.contexts.horizontal.streaming)
      ) {
        // The primary output has stopped; finish its companion outputs as well.
        this.handleCleanupStreamingInstances({ skipHorizontal: context === 'horizontal' });
      } else if (
        context === 'enhancedBroadcasting' &&
        !this.views.isDualOutputMode &&
        !this.views.shouldSetupRestream
      ) {
        // The only stream stopped without going through the cleanup above, which resets the
        // instance count used for the performance metrics.
        this.numInstances = 0;
      }

      // Ensure instances for the recording and replay buffer are destroyed for the display context
      await this.handleDestroyOutputContexts(context);
    } catch (e: unknown) {
      console.error('Error cleaning up stopped streaming output:', e);
      await this.handleFactoryOutputError(info, context, EOBSOutputType.Streaming);
      this.RESET_STREAM_INFO();
      this.rejectStartStreaming();
    }
  }

  /**
   * Whether `display` needs its own non-Enhanced Broadcasting streaming instance, given the current
   * platform/destination configuration. Returns false when Enhanced Broadcasting already covers the
   * only target on `display` (i.e. Twitch dual stream sending Twitch via the Enhanced Broadcasting
   * instance's primary video / additionalVideo bindings).
   */
  private displayNeedsNonEnhancedBroadcastingInstance(display: TDisplayType): boolean {
    const targets =
      display === 'horizontal' ? this.views.horizontalStream : this.views.verticalStream;

    if (targets.length === 0) return false;

    const ebSendsTwitchToDisplay =
      this.views.isTwitchDualStreamEnabled ||
      this.views.getPlatformDisplayType('twitch') === display;

    // Need our own instance if there's any non-Twitch target, or if Enhanced Broadcasting doesn't cover Twitch on this display.
    return targets.some(t => t !== 'twitch') || !ebSendsTwitchToDisplay;
  }
  private async handleRecordingSignal(info: EOutputSignal, display: TDisplayType) {
    console.info('Recording Signal:', JSON.stringify(info, null, 2), display);

    // map signals to status
    const nextState: ERecordingState = ({
      [EOBSOutputSignal.Starting]: ERecordingState.Starting,
      [EOBSOutputSignal.Start]: ERecordingState.Recording,
      [EOBSOutputSignal.Stop]: ERecordingState.Writing,
      [EOBSOutputSignal.Stopping]: ERecordingState.Stopping,
      [EOBSOutputSignal.Wrote]: ERecordingState.Offline,
    } as Dictionary<ERecordingState>)[info.signal];

    // We received a signal we didn't recognize
    if (!nextState) {
      await this.handleFactoryOutputError(info, display, EOBSOutputType.Recording);
      return;
    }

    if (info.signal === EOBSOutputSignal.Start) {
      // Make sure the time is reset
      this.SET_RECORDING_STATUS(nextState, display, new Date().toISOString());
      const mode = this.views.isDualOutputMode ? 'dual' : 'single';
      this.usageStatisticsService.recordFeatureUsage('Recording');
      this.usageStatisticsService.recordAnalyticsEvent('RecordingStatus', {
        status: nextState,
        code: info.code,
        mode,
        display,
      });
    }

    if (info.signal === EOBSOutputSignal.Stop) {
      // Note: The `stop` signal will set the recording status to `writing` to allow the recording to
      // finish writing the last file before setting the status to `offline`. The `wrote` signal will
      // set the recording status to `offline` after the last file has been written.
      // Handle stopping the vertical recording instance in dual output mode dual output recording
      // after the horizontal recording instance has been stopped.
      if (
        this.views.isDualOutputRecording &&
        display === 'horizontal' &&
        this.contexts.vertical.recording !== null
      ) {
        this.recordingStatusChange.next(nextState);
        return;
      }
    }

    if (info.signal === EOBSOutputSignal.Wrote) {
      this.SET_RECORDING_STATUS(nextState, display, new Date().toISOString());

      const fileName = this.contexts[display].recording?.lastFile() ?? '';

      const parsedName = byOS({
        [OS.Mac]: fileName,
        [OS.Windows]: fileName.replace(/\//, '\\'),
      });

      // In dual output mode, each confirmation should be labelled for each display
      // TODO: comment in for recording in dual output mode
      // if (this.views.isDualOutputMode) {
      //   this.recordingModeService.addRecordingEntry(parsedName, display);
      // } else {
      //   this.recordingModeService.addRecordingEntry(parsedName);
      // }
      this.recordingModeService.addRecordingEntry(parsedName);
      await this.markersService.exportCsv(parsedName);

      this.latestRecordingPath.next(fileName);

      // Don't update status before destroying the recording instance
      // because the recording status should have been set to `offline`
      // with the `stop` signal
      await this.handleDestroyOutputContexts(display);

      this.recordingStatusChange.next(nextState);
      return;
    }

    const time = new Date().toISOString();

    this.SET_RECORDING_STATUS(nextState, display, time);
    this.recordingStatusChange.next(nextState);
  }

  private async handleReplayBufferSignal(info: EOutputSignal, display: TDisplayType) {
    console.info('Replay Buffer Signal:', JSON.stringify(info, null, 2), display);
    // map signals to status
    const nextState: EReplayBufferState = ({
      [EOBSOutputSignal.Start]: EReplayBufferState.Running,
      [EOBSOutputSignal.Writing]: EReplayBufferState.Saving,
      [EOBSOutputSignal.Wrote]: EReplayBufferState.Running,
      [EOBSOutputSignal.Stopping]: EReplayBufferState.Stopping,
      [EOBSOutputSignal.Stop]: EReplayBufferState.Offline,
    } as Dictionary<EReplayBufferState>)[info.signal];

    // We received a signal we didn't recognize
    if (!nextState) {
      await this.handleFactoryOutputError(info, display, EOBSOutputType.ReplayBuffer);
      return;
    }

    // The replay buffer's replay buffer output is the same as the recording output
    const isDualOutputReplayBuffer = this.views.isDualOutputRecording;

    if (info.signal === EOBSOutputSignal.Start) {
      // In dual output mode for dual output replay buffer, the horizontal instance is created and started first
      // and the vertical instance is created and started after the horizontal instance has started.
      if (isDualOutputReplayBuffer && display === 'horizontal') {
        this.createReplayBuffer({ display: 'vertical', audioTrack: 2 });
        return;
      }
    }

    if (info.signal === EOBSOutputSignal.Wrote) {
      this.usageStatisticsService.recordAnalyticsEvent('ReplayBufferStatus', {
        status: 'wrote',
        code: info.code,
      });

      if (isDualOutputReplayBuffer && display === 'horizontal') {
        await new Promise(resolve => setTimeout(resolve, 2000));
        this.contexts.vertical.replayBuffer?.save();
      }

      if (this.contexts[display].replayBuffer) {
        this.replayBufferFileWrite.next(this.contexts[display].replayBuffer.lastFile());
      }
    }

    if (info.signal === EOBSOutputSignal.Stop) {
      if (isDualOutputReplayBuffer && display === 'horizontal') {
        if (!this.contexts.vertical.replayBuffer) {
          console.warn('Vertical replay buffer context does not exist but attempted to stop.');
          return;
        }
        this.contexts.vertical.replayBuffer.stop();
      }

      // Update status before destroying the replay buffer instance so that
      // the contexts will destroy correctly
      const time = new Date().toISOString();
      this.SET_REPLAY_BUFFER_STATUS(nextState, display, time);
      await this.handleDestroyOutputContexts(display);
      this.replayBufferStatusChange.next(nextState);

      return;
    }

    const time = new Date().toISOString();
    this.SET_REPLAY_BUFFER_STATUS(nextState, display, time);
    this.replayBufferStatusChange.next(nextState);
  }

  splitFile(display: TDisplayType = 'horizontal') {
    if (
      this.state.status[display].recording === ERecordingState.Recording &&
      this.contexts[display].recording
    ) {
      this.contexts[display].recording.splitFile();
    }
  }

  /**
   * REPLAY BUFFER
   */

  startReplayBuffer(): void {
    void this.startReplayBufferWithReservation();
  }

  private async startReplayBufferWithReservation(): Promise<void> {
    let releaseOutputStart = () => {};
    try {
      releaseOutputStart = videoOutputCoordinator.beginOutputStart();
      // Only attempt to create or start the replay buffer instance if the replay buffer is offline
      if (this.views.isReplayBufferActive) {
        console.warn('Replay buffer is already active');
        return;
      }

      const display =
        this.views.isDualOutputMode && !this.highlighterService.views.useAiHighlighter
          ? this.views.getOutputDisplayType()
          : 'horizontal';

      // TODO Fix: There is a bug with creating the vertical recording without having created a horizontal
      // recording instance first in the app's current session. A band-aid solution is to always create the
      // horizontal recording instance and then destroy it since we won't be using it.
      if (display === 'vertical' && this.contexts.horizontal.recording === null) {
        await this.createTemporaryHorizontalRecording();
      }

      this.SET_REPLAY_BUFFER_STATUS(EReplayBufferState.Running, display);
      const audioTrack = display === 'horizontal' ? 1 : 2;
      await this.createReplayBuffer({ display, audioTrack });
    } catch (e: unknown) {
      console.error('Error toggling replay buffer:', e);

      // Create a `StreamError` to correctly display the error message
      const display = this.contexts.horizontal.replayBuffer !== null ? 'horizontal' : 'vertical';
      const message =
        e instanceof StreamError
          ? e.message
          : $t('An unknown Replay Buffer error occurred. Please try again.');

      // Destroy any existing replay buffer instances and reset the replay buffer state
      // Do not return or throw an error afterwards to allow for the stream and recording to still be toggled
      this.handleDestroyOutputContexts(display);

      this.createOBSError(
        EOBSOutputType.ReplayBuffer,
        display,
        EOBSOutputSignal.Stop,
        EOutputCode.Error,
        message,
      );
    } finally {
      releaseOutputStart();
    }
  }

  /**
   * Create Replay Buffer
   * @remark Create a replay buffer instance for the given display using the Factory API.
   * Currently there are no cases where a replay buffer is not started immediately after creation.
   * @param display - The display to create the replay buffer for
   */
  private async createReplayBuffer(rbSettings: IReplayBufferContextSettings) {
    const display = rbSettings.display;
    const index = rbSettings.audioTrack;
    const mode = this.outputSettingsService.getSettings().mode;
    const settings = this.outputSettingsService.getReplayBufferSettings();

    await this.validateOrCreateOutputInstance({ display, type: 'streaming', audioTrack: index });
    await this.validateOrCreateOutputInstance({ display, type: 'recording', audioTrack: index });

    const replayBuffer =
      mode === 'Advanced'
        ? (AdvancedReplayBufferFactory.create() as IAdvancedReplayBuffer)
        : (SimpleReplayBufferFactory.create() as ISimpleReplayBuffer);

    // assign settings
    Object.keys(settings).forEach(key => {
      if ((settings as any)[key] === undefined) return;
      (replayBuffer as any)[key] = (settings as any)[key];
    });

    if (this.isAdvancedReplayBuffer(replayBuffer)) {
      replayBuffer.recording = this.contexts[display].recording as IAdvancedRecording;
      replayBuffer.streaming = this.contexts[display].streaming as IAdvancedStreaming;

      this.contexts[display].replayBuffer = replayBuffer as IAdvancedReplayBuffer;
    } else if (this.isSimpleReplayBuffer(replayBuffer)) {
      replayBuffer.recording = this.contexts[display].recording as ISimpleRecording;
      replayBuffer.streaming = this.contexts[display].streaming as ISimpleStreaming;

      this.contexts[display].replayBuffer = replayBuffer as ISimpleReplayBuffer;
    } else {
      const replayBufferError = createStreamError(
        'UNKNOWN_REPLAY_BUFFER_ERROR',
        {},
        'Failed to create replay buffer. Please check your streaming settings, recording settings, and recording file path and try again.',
      );

      this.setError(replayBufferError);
    }

    if (!this.isReplayBufferInstance(this.contexts[display].replayBuffer)) {
      const replayBufferError = createStreamError(
        'UNKNOWN_REPLAY_BUFFER_ERROR',
        {},
        'Failed to create replay buffer instance. Please check your streaming settings, recording settings, and recording file path and try again.',
      );

      this.setError(replayBufferError);
      return;
    }

    this.contexts[display].replayBuffer.video = this.videoSettingsService.contexts[display];
    this.contexts[display].replayBuffer.signalHandler = async (signal: EOutputSignal) => {
      await this.handleSignal(signal, display);
    };

    try {
      this.contexts[display].replayBuffer.start();
    } catch (e: unknown) {
      console.error('Error starting replay buffer:', e);

      let errorMessage = $t('An unknown error occurred. Please try again.');
      if (e instanceof Error) errorMessage = e.message;
      else if (typeof e === 'string') errorMessage = e;

      this.createOBSError(
        EOBSOutputType.ReplayBuffer,
        display,
        EOBSOutputSignal.Start,
        EOutputCode.Error,
        errorMessage,
      );

      this.handleDestroyOutputContexts(display);
    }

    this.usageStatisticsService.recordFeatureUsage('ReplayBuffer');
  }

  stopReplayBuffer() {
    const display =
      this.views.isDualOutputMode && !this.highlighterService.views.useAiHighlighter
        ? this.views.getOutputDisplayType()
        : 'horizontal';

    // Only attempt to stop the replay buffer instance if the replay buffer instance exists
    if (!this.contexts[display].replayBuffer) {
      // To prevent errors, if the replay buffer instance does not exist and the status is not offline, log an error
      // and reset the replay buffer status to offline.
      if (this.state.status[display].replayBuffer !== EReplayBufferState.Offline) {
        console.error(
          'No replay buffer instance found to stop but status is not offline. Setting status to offline.',
        );
        this.SET_REPLAY_BUFFER_STATUS(EReplayBufferState.Offline, display);
      }
      return;
    }

    // Handle destroying the replay buffer instance if the instance exists but the status is offline to prevent orphan instances
    if (
      this.contexts[display].replayBuffer &&
      this.state.status[display].replayBuffer === EReplayBufferState.Offline
    ) {
      this.handleDestroyOutputContexts(display);
      return;
    }

    if (this.state.status[display].replayBuffer === EReplayBufferState.Running) {
      this.contexts[display].replayBuffer.stop(false);
      // change the replay buffer status for the loading animation
      this.SET_REPLAY_BUFFER_STATUS(EReplayBufferState.Stopping, display, new Date().toISOString());
    } else if (this.state.status[display].replayBuffer === EReplayBufferState.Stopping) {
      // If the replay buffer is hanging, we can try to stop it again
      this.contexts[display].replayBuffer.stop(true);
      this.SET_REPLAY_BUFFER_STATUS(EReplayBufferState.Stopping, display, new Date().toISOString());
    }

    // TODO: remove when highlighter has support for vertical display
    if (display === 'vertical' && this.contexts.horizontal.replayBuffer !== null) {
      // Handle vertical display case
      this.contexts.horizontal.replayBuffer.stop(true);
    }
  }

  saveReplay() {
    if (this.views.isDualOutputRecording) return;

    const display =
      this.views.isDualOutputMode && !this.highlighterService.views.useAiHighlighter
        ? this.views.getOutputDisplayType()
        : 'horizontal';

    if (!this.contexts[display].replayBuffer) return;

    if (this.state.status[display].replayBuffer === EReplayBufferState.Running) {
      this.SET_REPLAY_BUFFER_STATUS(EReplayBufferState.Saving, display, new Date().toISOString());
      this.contexts[display].replayBuffer.save();
    }
  }

  private async validateOrCreateOutputInstance(settings: IValidateOutputSettings) {
    const display = settings.display;
    const type = settings.type;
    const index = settings.audioTrack;
    const contextName = settings.context;
    const start = settings.start || false;
    const isEnhancedBroadcastingContext = settings.isEnhancedBroadcasting || false;

    const context = contextName || display;
    const mode = this.outputSettingsService.getSettings().mode;
    let validOutput = this.validateOutputInstance(mode, context, type);

    if (validOutput) {
      const outputTypes: Array<'streaming' | 'recording'> =
        type === 'recording' ? ['streaming', 'recording'] : ['streaming'];
      const encoderChanged = outputTypes.some(outputType => {
        const encoder = this.contexts[context][outputType]?.videoEncoder;
        const outputSettings =
          outputType === 'streaming'
            ? this.outputSettingsService.getStreamingSettings(display)
            : this.outputSettingsService.getRecordingSettings(display);
        return encoder && encoder.id !== outputSettings.videoEncoder;
      });
      if (encoderChanged) {
        const encoderActive = outputTypes.some(
          outputType => this.contexts[context][outputType]?.videoEncoder?.active,
        );
        const canDestroy =
          !encoderActive &&
          (this.isDisplayContext(context)
            ? this.canDestroyDisplayOutputContext(context)
            : !this.isStreaming);
        if (!canDestroy) {
          throw new Error('Stop active outputs before changing the selected encoder.');
        }
        // Recording and replay can borrow the stream encoder. Recreate their
        // complete idle context using the existing output teardown order.
        await this.handleDestroyOutputContexts(context);
        validOutput = false;
      }
    }

    if (validOutput) {
      await this.updateOutputEncoderSettings(context, type);
    }

    // If the instance matches the mode, return to validate it
    if (validOutput && start) {
      try {
        if (type === 'streaming') {
          // Recording/replay can retain the instance across Go Live attempts.
          // Refresh destination and VOD settings without replacing shared encoders.
          const stream = this.contexts[context].streaming;
          if (!stream) throw new Error(`No streaming instance for ${context}`);
          const outputSettings = this.getStreamingOutputSettings(display);
          stream.enableTwitchVOD = outputSettings.enableTwitchVOD ?? false;
          if (this.isAdvancedStreaming(stream)) {
            const twitchTrack =
              'twitchTrack' in outputSettings ? outputSettings.twitchTrack : undefined;
            if (twitchTrack !== undefined) stream.twitchTrack = twitchTrack;
            if (stream.enableTwitchVOD) {
              if (!twitchTrack) {
                throw new Error(
                  'Twitch VOD is enabled but no Twitch audio track is set. Please select a Twitch audio track in the output settings and try again.',
                );
              }
              await this.validateOrCreateAudioTrack(twitchTrack);
            }
          }
          // Enhanced Broadcasting prepares its Twitch service separately from
          // any standard companion/relay destination on the same display.
          if (!this.isEnhancedBroadcastingStreaming(stream)) {
            this.configureStreamingService(context, display);
          }
          this.startStreamingOutput(context);
        } else {
          this.contexts[context][type]?.start();
        }
      } catch (e: unknown) {
        if (type === 'streaming' && this.views.isCustomIngestDualOutput) throw e;
        console.error(`Error starting validated ${type} instance:`, e);

        const outputType =
          type === 'streaming' ? EOBSOutputType.Streaming : EOBSOutputType.Recording;
        let errorMessage = $t('An unknown error occurred. Please try again.');
        if (e instanceof Error) errorMessage = e.message;
        else if (typeof e === 'string') errorMessage = e;

        this.createOBSError(
          outputType,
          display,
          EOBSOutputSignal.Start,
          EOutputCode.Error,
          errorMessage,
        );
      }
      return;
    }
    if (validOutput) return;

    await this.destroyOutputContextIfExists(context, type);

    if (this.isDisplayContext(context)) {
      if (type === 'streaming') {
        await this.createStreaming({
          output: display,
          audioTrack: index,
          start,
          context,
          isEnhancedBroadcasting: isEnhancedBroadcastingContext,
        });
      } else {
        await this.createRecording({ display, audioTrack: index, start });
      }
    } else {
      await this.createStreaming({
        output: display,
        audioTrack: index,
        start,
        context,
        isEnhancedBroadcasting: isEnhancedBroadcastingContext,
      });
    }
  }

  private async updateOutputEncoderSettings(
    contextName: TOutputContext,
    type: 'streaming' | 'recording',
  ) {
    if (type === 'recording' && this.contexts[contextName].streaming) {
      await this.updateOutputEncoderSettings(contextName, 'streaming');
    }
    const instance = this.contexts[contextName][type];
    if (!instance) return;
    const mode = this.outputSettingsService.getSettings().mode;
    const display = this.isDisplayContext(contextName) ? contextName : 'horizontal';
    const settings =
      type === 'streaming'
        ? this.outputSettingsService.getStreamingSettings(display)
        : this.outputSettingsService.getRecordingSettings(display);
    const encoder = instance.videoEncoder;

    // A recording or replay buffer can retain the streaming dependency. Reuse its
    // encoder, but keep settings fixed while an output is using it.
    if (encoder && !encoder.active && encoder.id === settings.videoEncoder) {
      let encoderSettings =
        type === 'streaming'
          ? this.outputSettingsService.getStreamingVideoEncoderSettings(mode, settings.videoEncoder)
          : this.outputSettingsService.getRecordingVideoEncoderSettings(
              mode,
              settings.videoEncoder,
            );
      const autoOptimizerLeg =
        type === 'streaming' ? this.getAutoOptimizerOutputForContext(contextName) : undefined;
      // Retained encoders must use the same per-output override as newly created ones.
      if (autoOptimizerLeg) {
        encoderSettings = { ...encoderSettings, bitrate: autoOptimizerLeg.bitrate };
      }
      encoder.update(encoderSettings, true);
      if (type === 'streaming' && 'enforceServiceBitrate' in settings) {
        const stream = instance as ISimpleStreaming | IAdvancedStreaming;
        if (settings.enforceServiceBitrate !== undefined) {
          stream.enforceServiceBitrate = settings.enforceServiceBitrate;
        }
      }
      if (
        type === 'streaming' &&
        this.isSimpleStreaming(instance as ISimpleStreaming) &&
        'useAdvanced' in settings
      ) {
        const stream = instance as ISimpleStreaming;
        stream.useAdvanced = settings.useAdvanced;
        stream.customEncSettings = settings.customEncSettings ?? '';
        stream.audioEncoder.bitrate = Number(
          this.settingsService.views.values.Output.ABitrate ?? 160,
        );
      }
    }

    if (type === 'streaming' && this.isAdvancedStreaming(instance as IAdvancedStreaming)) {
      const stream = instance as IAdvancedStreaming;
      if (stream.audioTrack) await this.validateOrCreateAudioTrack(stream.audioTrack);
      if (stream.enableTwitchVOD && stream.twitchTrack) {
        await this.validateOrCreateAudioTrack(stream.twitchTrack);
      }
    } else if (type === 'recording' && this.isAdvancedRecording(instance as IAdvancedRecording)) {
      const recording = instance as IAdvancedRecording;
      for (let index = 1; index <= 6; index++) {
        if (recording.mixer & (1 << (index - 1))) {
          await this.validateOrCreateAudioTrack(index);
        }
      }
    }
  }

  private validateOutputInstance(
    mode: 'Simple' | 'Advanced',
    contextName: TOutputContext,
    type: 'streaming' | 'recording',
  ) {
    if (!this.contexts[contextName][type]) return false;

    const isAdvancedOutput =
      type === 'streaming'
        ? this.isAdvancedStreaming(this.contexts[contextName][type])
        : this.isAdvancedRecording(this.contexts[contextName][type]);

    const isSimpleOutput =
      type === 'streaming'
        ? this.isSimpleStreaming(this.contexts[contextName][type])
        : this.isSimpleRecording(this.contexts[contextName][type]);

    return (mode === 'Advanced' && isAdvancedOutput) || (mode === 'Simple' && isSimpleOutput);
  }

  /**
   * Validate or create an audio track at the given index
   * @remark Without checking if the audio track already exists, this will create a new audio track
   * which will result in any existing streaming, recording, or replay buffer instances having an
   * incorrect reference to the audio track. All instances for the same context should use the same
   * audio track.
   * @param index - The index of the audio track
   */
  private async validateOrCreateAudioTrack(index: number) {
    const output = this.settingsService.state.Output.formData;
    const category = `Audio - Track ${index}`;
    const bitrate = Number(
      this.settingsService.findSettingValue(output, category, `Track${index}Bitrate`) ?? 160,
    );
    const name = this.settingsService.findSettingValue(output, category, `Track${index}Name`) ?? '';
    let track;
    try {
      track = AudioTrackFactory.getAtIndex(index);
    } catch (e: unknown) {
      // getAtIndex throws when no track has been registered at this index.
      console.info('Audio track does not exist, creating new track at index', index);
    }

    if (track) {
      // Outputs own their active audio encoders. Refresh the shared configuration for
      // the next output start without replacing the track or changing live encoders.
      track.bitrate = bitrate;
      track.name = name;
    } else {
      track = AudioTrackFactory.create(bitrate, name);
      AudioTrackFactory.setAtIndex(track, index);
    }
  }

  private isDisplayContext(context: TOutputContext): context is TDisplayType {
    return isDisplayOutputContext(context);
  }

  private hasEnhancedBroadcastingStreamingInstance() {
    return this.isEnhancedBroadcastingStreaming(this.contexts.enhancedBroadcasting.streaming);
  }

  private shouldStopStreamingOutputContext(contextName: TOutputContext) {
    return shouldStopStreamingOutputContext(
      contextName,
      this.hasEnhancedBroadcastingStreamingInstance(),
      display => this.displayNeedsNonEnhancedBroadcastingInstance(display),
    );
  }

  private canDestroyDisplayOutputContext(contextName: TDisplayType) {
    return canDestroyDisplayOutputContext(
      contextName as TStreamingDisplay,
      this.state.status[contextName],
      this.hasEnhancedBroadcastingStreamingInstance(),
      display => this.displayNeedsNonEnhancedBroadcastingInstance(display),
    );
  }

  private shouldStopDisplayOutputContextBeforeDestroy(
    contextName: TDisplayType,
    contextType: keyof IOutputContext,
  ) {
    return shouldStopDisplayOutputContextBeforeDestroy(
      contextName as TStreamingDisplay,
      contextType,
      this.state.status[contextName],
      this.hasEnhancedBroadcastingStreamingInstance(),
      display => this.displayNeedsNonEnhancedBroadcastingInstance(display),
    );
  }

  private isEnhancedBroadcastingStreaming(
    instance:
      | ISimpleStreaming
      | IAdvancedStreaming
      | IEnhancedBroadcastingSimpleStreaming
      | IEnhancedBroadcastingAdvancedStreaming
      | null
      | undefined,
  ): instance is IEnhancedBroadcastingSimpleStreaming | IEnhancedBroadcastingAdvancedStreaming {
    if (!instance) return false;
    return 'additionalVideo' in instance;
  }

  /**
   * The first of `platforms` whose ingest does not accept the codec of the selected
   * streaming encoder, or null. Only platforms OBS cannot validate are checked; see
   * `PLATFORM_SUPPORTED_VIDEO_CODECS`. Returns null if the codec cannot be resolved, so a
   * metadata gap never blocks Go Live.
   */
  getPlatformCodecIncompatibility(
    platforms: TPlatform[] = this.views.enabledPlatforms,
  ): IPlatformCodecIncompatibility | null {
    let codec: string | undefined;
    try {
      // Streaming-only lookup: getSettings() also resolves recording encoder metadata, and a
      // failure there would hide a known streaming codec and skip this check.
      codec = this.outputSettingsService.getStreamingEncoderCodec();
    } catch (e: unknown) {
      console.warn('Could not resolve the streaming encoder codec for the platform check', e);
      return null;
    }

    return findPlatformCodecIncompatibility(platforms, codec);
  }

  /**
   * Whether `profile` was fetched for the currently selected streaming encoder.
   * `fetchOptimizedProfile` stamps the profile with the encoder family selected at fetch time.
   * If the current family cannot be resolved, the profile is applied as before.
   */
  private isOptimizedProfileForCurrentEncoder(profile: IEncoderProfile): boolean {
    let family: string | undefined;
    try {
      family = this.outputSettingsService.getStreamingEncoderFamily();
    } catch (e: unknown) {
      console.warn('Could not resolve the streaming encoder family for the optimized profile', e);
    }
    return !family || !profile.encoder || profile.encoder === family;
  }

  /** Sets and throws `PLATFORM_UNSUPPORTED_CODEC` if a platform rejects the streaming codec. */
  private throwIfPlatformCodecIncompatible(platforms: TPlatform[]) {
    const codecIncompatibility = this.getPlatformCodecIncompatibility(platforms);
    if (!codecIncompatibility) return;

    const { platform, codec, supportedCodecs } = codecIncompatibility;
    const details = $t(
      '%{platformName} does not support the %{videoCodec} codec. Supported: %{supportedCodecs}. Select a different streaming encoder in Settings > Output.',
      {
        platformName: this.views.getPlatformDisplayName(platform),
        videoCodec: videoCodecLabel(codec),
        supportedCodecs: supportedCodecs.map(videoCodecLabel).join(', '),
      },
    );
    const error = createStreamError('PLATFORM_UNSUPPORTED_CODEC', { platform }, details);
    this.setError(error, platform);
    throwStreamError('PLATFORM_UNSUPPORTED_CODEC', { platform }, details);
  }

  getStreamingInstance(): ISimpleStreaming | IAdvancedStreaming | null {
    return (
      this.contexts.horizontal?.streaming ??
      this.contexts.vertical?.streaming ??
      this.contexts.enhancedBroadcasting?.streaming ??
      null
    );
  }

  getRecordingInstance(): ISimpleRecording | IAdvancedRecording | null {
    return this.contexts.horizontal?.recording ?? this.contexts.vertical?.recording ?? null;
  }

  private isStreamingInstance(
    instance: any,
  ): instance is
    | ISimpleStreaming
    | IAdvancedStreaming
    | IEnhancedBroadcastingSimpleStreaming
    | IEnhancedBroadcastingAdvancedStreaming {
    if (!instance) return false;
    return (
      this.isSimpleStreaming(instance) ||
      this.isAdvancedStreaming(instance) ||
      this.isEnhancedBroadcastingStreaming(instance)
    );
  }

  private isRecordingInstance(instance: any): instance is ISimpleRecording | IAdvancedRecording {
    if (!instance) return false;
    return this.isSimpleRecording(instance) || this.isAdvancedRecording(instance);
  }

  private isReplayBufferInstance(
    instance: any,
  ): instance is ISimpleReplayBuffer | IAdvancedReplayBuffer {
    if (!instance) return false;
    return this.isSimpleReplayBuffer(instance) || this.isAdvancedReplayBuffer(instance);
  }

  private isAdvancedStreaming(
    instance: ISimpleStreaming | IAdvancedStreaming | null,
  ): instance is IAdvancedStreaming {
    if (!instance) return false;
    return 'rescaling' in instance;
  }

  private isAdvancedRecording(
    instance: ISimpleRecording | IAdvancedRecording | null,
  ): instance is IAdvancedRecording {
    if (!instance) return false;
    return 'useStreamEncoders' in instance;
  }

  private isAdvancedReplayBuffer(
    instance: ISimpleReplayBuffer | IAdvancedReplayBuffer | null,
  ): instance is IAdvancedReplayBuffer {
    if (!instance) return false;
    return 'mixer' in instance;
  }

  private isSimpleStreaming(
    instance: ISimpleStreaming | IAdvancedStreaming | null,
  ): instance is ISimpleStreaming {
    if (!instance) return false;
    return 'useAdvanced' in instance;
  }

  private isSimpleRecording(
    instance: ISimpleRecording | IAdvancedRecording | null,
  ): instance is ISimpleRecording {
    if (!instance) return false;
    return 'lowCPU' in instance;
  }

  private isSimpleReplayBuffer(
    instance: ISimpleReplayBuffer | IAdvancedReplayBuffer | null,
  ): instance is ISimpleReplayBuffer {
    if (!instance) return false;
    return !('mixer' in instance);
  }

  /**
   * End the streams on the platforms and clear their local state
   * @remark Must run before the Stream Shift state is reset, because the platforms read it
   * synchronously.
   */
  private finishPlatformStreams() {
    this.views.enabledPlatforms.forEach(platform => {
      const service = getPlatformService(platform);
      if (service.afterStopStream) service.afterStopStream();
    });
  }

  private async handleFactoryOutputError(
    info: EOutputSignal,
    context: TOutputContext,
    type: EOBSOutputType,
  ) {
    this.createOBSError(type, context, info.signal as EOBSOutputSignal, info.code, info.error);

    // An `empty` lifecycle means the user already stopped the stream, which ended the platform streams.
    if (type === EOBSOutputType.Streaming && this.state.info.lifecycle !== 'empty') {
      this.finishPlatformStreams();
    }

    if (this.isDisplayContext(context)) {
      await this.destroyOutputContextIfExists(context, 'replayBuffer');
      await this.destroyOutputContextIfExists(context, 'recording');
    }

    this.handleCleanupStreamingInstances({ skipHorizontal: false });

    await this.resetInfo();
    this.rejectStartStreaming();
  }

  /**
   * WINDOWS
   */

  /**
   * Show the GoLiveWindow
   * Prefill fields with data if `prepopulateOptions` provided
   */
  showGoLiveWindow(prepopulateOptions?: IGoLiveSettings['prepopulateOptions']) {
    if (this.views.isCustomIngestDualOutput) {
      this.settingsService.showSettings('Stream');
      return;
    }
    const height = 800;
    const width = 910;

    this.windowsService.showWindow({
      componentName: 'GoLiveWindow',
      title: $t('Go Live'),
      size: {
        height,
        width,
      },
      queryParams: prepopulateOptions,
    });
  }

  showEditStream() {
    // TODO: Update when add edit
    // const height = 800;
    // const width = 910;
    const height = 750;
    const width = 800;

    this.windowsService.showWindow({
      componentName: 'EditStreamWindow',
      title: $t('Update Stream Info'),
      size: {
        height,
        width,
      },
    });
  }

  /**
   * TIME
   */

  get delayEnabled() {
    return this.streamSettingsService.settings.delayEnable;
  }

  get delaySeconds() {
    return this.streamSettingsService.settings.delaySec;
  }

  get delaySecondsRemaining() {
    if (!this.delayEnabled) return 0;

    if (
      this.getIsStreamingStatus(EStreamingState.Starting) ||
      this.getIsStreamingStatus(EStreamingState.Ending)
    ) {
      const elapsedTime = moment().unix() - this.streamingStateChangeTime.unix();
      return Math.max(this.delaySeconds - elapsedTime, 0);
    }

    return 0;
  }

  /**
   * Gives a formatted time that the streaming output has been in
   * its current state.
   */
  get formattedDurationInCurrentStreamingState() {
    const formattedTime = this.formattedDurationSince(this.streamingStateChangeTime);
    if (formattedTime === '07:50:00' && this.userService?.platform?.type === 'facebook') {
      const msg = $t('You are 10 minutes away from the 8 hour stream limit');
      const existingTimeupNotif = this.notificationsService.views
        .getUnread()
        .filter((notice: INotification) => notice.message === msg);
      if (existingTimeupNotif.length !== 0) return formattedTime;
      this.notificationsService.push({
        type: ENotificationType.INFO,
        lifeTime: 600000,
        showTime: true,
        message: msg,
      });
    }
    return formattedTime;
  }

  get formattedDurationInCurrentRecordingState() {
    const time =
      this.state.status.horizontal.recording !== ERecordingState.Offline
        ? this.state.status.horizontal.recordingTime
        : this.state.status.vertical.recordingTime;
    return this.formattedDurationSince(moment(time));
  }

  get streamingStateChangeTime() {
    const time =
      this.state.status.horizontal.streaming !== EStreamingState.Offline
        ? this.state.status.horizontal.streamingTime
        : this.state.status.vertical.streamingTime;
    return moment(time);
  }

  private sendReconnectingNotification() {
    const msg = $t('Stream has disconnected, attempting to reconnect.');
    const existingReconnectNotif = this.notificationsService.views
      .getUnread()
      .filter((notice: INotification) => notice.message === msg);
    if (existingReconnectNotif.length !== 0) return;
    this.notificationsService.push({
      type: ENotificationType.WARNING,
      subType: ENotificationSubType.DISCONNECTED,
      lifeTime: -1,
      showTime: true,
      message: msg,
    });
  }

  private clearReconnectingNotification() {
    const notice = this.notificationsService.views
      .getAll()
      .find(
        (notice: INotification) =>
          notice.message === $t('Stream has disconnected, attempting to reconnect.'),
      );
    if (!notice) return;
    this.notificationsService.markAsRead(notice.id);
  }

  private formattedDurationSince(timestamp: moment.Moment) {
    const duration = moment.duration(moment().diff(timestamp));
    const seconds = padStart(duration.seconds().toString(), 2, '0');
    const minutes = padStart(duration.minutes().toString(), 2, '0');
    const dayHours = duration.days() * 24;
    const hours = padStart((dayHours + duration.hours()).toString(), 2, '0');

    return `${hours}:${minutes}:${seconds}`;
  }

  /**
   * PERFORMANCE STATISTICS
   */
  get streamingPerformanceStats() {
    let droppedFrames = 0;
    let totalFrames = 0;
    let kbitsPerSec = 0;
    let dataOutput = 0;
    for (const contextName of Object.keys(this.contexts) as TOutputContext[]) {
      const instance = this.contexts[contextName].streaming;
      if (!instance) continue;

      // Twitch enhanced broadcasting and dual format encodes three additional resolutions on the frontend
      // so we need to average these for accurate display bitrate
      if (this.isEnhancedBroadcastingStreaming(instance)) {
        droppedFrames += instance.droppedFrames;
        totalFrames += instance.totalFrames;
        kbitsPerSec += Math.round(instance.kbitsPerSec / 3);
        dataOutput += instance.dataOutput;
      } else {
        droppedFrames += instance.droppedFrames;
        totalFrames += instance.totalFrames;
        kbitsPerSec += instance.kbitsPerSec;
        dataOutput += instance.dataOutput;
      }
    }

    // TODO: Add UI to show bitrate by display but for now average the all instances, which is more accurate
    // than only showing the horizontal display's bitrate in dual output mode
    kbitsPerSec = Math.round(kbitsPerSec / this.numInstances);

    return { droppedFrames, totalFrames, kbitsPerSec, dataOutput };
  }

  get recordingPerformanceStats() {
    let kbitsPerSec = 0;
    let dataOutput = 0;

    for (const contextName of Object.keys(this.contexts) as TOutputContext[]) {
      const instance = this.contexts[contextName].recording;
      if (!instance) continue;

      kbitsPerSec += instance.streaming.kbitsPerSec;
      dataOutput += instance.streaming.dataOutput;
    }

    return { kbitsPerSec, dataOutput };
  }

  /**
   * AUTO-RETRY
   */

  private async handleRetryStartStreaming(info: IOBSOutputSignalInfo) {
    // Toggle off recording and replay buffer when starting the stream
    const recordWhenStreaming = this.streamSettingsService.settings.recordWhenStreaming;
    if (recordWhenStreaming) {
      this.settingsService.setSettingValue('General', 'RecordWhenStreaming', false);
    }

    if (recordWhenStreaming && this.getIsRecordingStatus(ERecordingState.Offline)) {
      this.toggleRecording();
    }

    const replayWhenStreaming = this.streamSettingsService.settings.replayBufferWhileStreaming;
    if (replayWhenStreaming) {
      this.settingsService.setSettingValue('General', 'ReplayBufferWhileStreaming', false);
    }

    // Notify the user that recording/replay buffer was toggled off
    this.notificationsService.actions.push({
      type: ENotificationType.WARNING,
      message: $t(
        'Recording and/or Replay Buffer failed to start and was automatically turned off when starting the stream.',
      ),
      lifeTime: 3000,
    });

    const errorText = $t(
      'Recording and/or Replay Buffer failed to start and was automatically turned off when starting the stream.',
    );

    remote.dialog.showMessageBox(Utils.getMainWindow(), {
      buttons: [$t('OK')],
      title: $t('Streaming Started Without Recording/Replay Buffer'),
      type: 'error',
      message: errorText,
    });

    this.streamErrorCreated.next(errorText);
  }

  /**
   * ERRORS
   */

  private outputErrorOpen = false;
  private streamErrorUserMessage = '';
  private streamErrorReportMessage = '';

  /**
   * Whether an output failed because its stream settings were incomplete
   * @remark OBS signals returns a generic `InvalidStream`/`BadPath` error when the stream failed to
   * start due to misconfigured settings. Check for a missing key or url to surface that specific error,
   * which is more helpful for the user.
   * @param context - The output context that failed, as reported on the signal
   * @returns The missing field, or `null` when the settings are complete
   */
  private getMissingStreamSetting(context?: string): 'key' | 'server' | null {
    // The enhanced broadcasting instance streams Twitch, so it uses Twitch's display
    let display: TDisplayType = 'horizontal';
    if (context === 'vertical') {
      display = 'vertical';
    } else if (context === 'enhancedBroadcasting') {
      display = this.views.getPlatformDisplayType('twitch');
    }

    const settings = this.getOutputStreamSettings(display);

    if (!settings.key) return 'key';

    // `rtmp_common` resolves the ingest from the service, so an empty server is only a problem
    // for a custom ingest
    if (!settings.server && settings.streamType !== 'rtmp_common') return 'server';

    return null;
  }

  private handleOBSOutputError(info: IOBSOutputSignalInfo, platform?: string) {
    console.log('OBS Output Error signal: ', info);

    // Signals should always have a 1code but to prevent errors
    // we will set it to an unknown if the code doesn't exist
    if (info.code === undefined || info.code === null) {
      info.code = EOutputCode.Error;
    }
    if ((info.code as EOutputCode) === EOutputCode.Success) {
      return;
    }

    if (this.outputErrorOpen) {
      console.warn('Not showing error message because existing window is open.', info);

      const messages = formatUnknownErrorMessage(
        info,
        this.streamErrorUserMessage,
        this.streamErrorReportMessage,
      );

      this.streamErrorCreated.next(messages.report);

      return;
    }

    // If user is not streaming, check for error message.
    let errorText =
      info.type !== EOBSOutputType.Streaming ? info.error : this.streamErrorUserMessage;
    let details = '';
    let linkToDriverInfo = false;
    let showNativeErrorMessage = false;
    let diagReportMessage = this.streamErrorUserMessage;

    // Surface a more specific error for a missing stream key or server url
    const missingSetting =
      info.code === EOutputCode.InvalidStream || info.code === EOutputCode.BadPath
        ? this.getMissingStreamSetting(info.service)
        : null;

    if (missingSetting) {
      const messages = formatStreamErrorMessage(
        missingSetting === 'key' ? 'STREAM_KEY_MISSING' : 'STREAM_SERVER_MISSING',
      );

      errorText = messages.user;
      diagReportMessage = messages.report;
    } else if (info.code === EOutputCode.BadPath) {
      errorText = $t(
        'Invalid Path or Connection URL.  Please check your settings to confirm that they are valid.',
      );
      diagReportMessage = diagReportMessage.concat(errorText);
    } else if (info.code === EOutputCode.ConnectFailed) {
      errorText = $t(
        'Failed to connect to the streaming server.  Please check your internet connection.',
      );
      diagReportMessage = diagReportMessage.concat(errorText);
    } else if (info.code === EOutputCode.Disconnected) {
      errorText = $t(
        'Disconnected from the streaming server.  Please check your internet connection.',
      );
      diagReportMessage = diagReportMessage.concat(errorText);
    } else if (info.code === EOutputCode.InvalidStream) {
      errorText = $t(
        'Could not access the specified channel or stream key. Please log out and back in to refresh your credentials. If the problem persists, there may be a problem connecting to the server.',
      );
      diagReportMessage = diagReportMessage.concat(errorText);
    } else if (info.code === EOutputCode.NoSpace) {
      errorText = $t('There is not sufficient disk space to continue recording.');
      diagReportMessage = diagReportMessage.concat(errorText);
    } else if (info.code === EOutputCode.Unsupported) {
      errorText =
        $t(
          'The output format is either unsupported or does not support more than one audio track.  ',
        ) + $t('Please check your settings and try again.');
      diagReportMessage = diagReportMessage.concat(errorText);
    } else if (info.code === EOutputCode.OutdatedDriver) {
      linkToDriverInfo = true;
      errorText = $t(
        'An error occurred with the output. This is usually caused by out of date video drivers. Please ensure your Nvidia or AMD drivers are up to date and try again.',
      );
      diagReportMessage = diagReportMessage.concat(errorText);
    } else if (errorText.length !== 0) {
      const localizedSystemMessage = $t('System error message:');
      const userText = `${$t(
        'Failed to create recording. Please check your settings and file path and try again.',
      )}\n\n${localizedSystemMessage} ${errorText}`;
      diagReportMessage = diagReportMessage.concat(userText);
      errorText = userText;
    } else {
      // -4 is used for generic unknown messages in OBS. Both -4 and any other code
      // we don't recognize should fall into this branch and show a generic error.

      const isStreamKeyMissingError = this.getIsStreamKeyMissingError(info);

      // Check if a stream key is missing for both logged out and logged in users because a logged out
      // user streams in unprotected mode, which means a missing stream key can occur even if the user is not logged in.
      if (isStreamKeyMissingError) {
        if (this.views.isDualOutputMode) {
          const display = info.service === 'vertical' ? 'vertical' : 'horizontal';
          errorText = $t(
            'The stream key is missing for the %{display} output. Please configure your streaming settings.',
            { display },
          );
          diagReportMessage = diagReportMessage.concat(errorText);
        } else {
          errorText = $t('The stream key is missing. Please configure your streaming settings.');
          diagReportMessage = diagReportMessage.concat(errorText);
        }
      } else if (!this.userService.isLoggedIn) {
        const messages = formatStreamErrorMessage('LOGGED_OUT_ERROR');

        errorText = messages.user;
        diagReportMessage = messages.report;
        if (messages.details) details = messages.details;

        showNativeErrorMessage = details !== '';
      } else {
        // Only retry in dual output and if recording or replay buffer fails to start and the error is unknown
        if (
          this.views.isDualOutputMode &&
          info.type !== EOBSOutputType.Streaming &&
          info.code === -4
        ) {
          this.handleRetryStartStreaming(info);
          return;
        }
        if (
          !info.error ||
          (info.error && typeof info.error !== 'string') ||
          (info.error && info.error === '')
        ) {
          info.error =
            this.streamErrorUserMessage !== ''
              ? this.streamErrorUserMessage
              : $t('An unknown %{type} error occurred.', {
                  type: outputType(info.type),
                });
        }

        const messages = formatUnknownErrorMessage(
          info,
          this.streamErrorUserMessage,
          this.streamErrorReportMessage,
        );

        errorText = messages.user;
        diagReportMessage = messages.report;
        if (messages.details) details = messages.details;

        showNativeErrorMessage = details !== '';
      }
    }

    // Add display information for dual output mode. The platform list only applies to streaming.
    if (this.views.isDualOutputMode && info.type === EOBSOutputType.Streaming) {
      const display = info.service === 'vertical' ? 'vertical' : 'horizontal';
      const targets = [];
      if (this.views.activeDisplayDestinations[display].length) {
        targets.push($t('Custom Destination'));
      }

      this.views.activeDisplayPlatforms[display].forEach(p => {
        const label = platformLabels(p);
        if (label) {
          targets.push(label);
        }
      });

      const stream =
        display === 'vertical'
          ? $t('Please confirm %{platforms} in the Vertical stream.', {
              platforms: targets.join(', '),
            })
          : $t('Please confirm %{platforms} in the Horizontal stream.', {
              platforms: targets.join(', '),
            });
      errorText = [errorText, stream].join('\n\n');
    }

    const buttons = [$t('OK')];

    const title = {
      [EOBSOutputType.Streaming]: $t('Streaming Error'),
      [EOBSOutputType.Recording]: $t('Recording Error'),
      [EOBSOutputType.ReplayBuffer]: $t('Replay Buffer Error'),
      [EOBSOutputType.VirtualCam]: $t('Virtual Cam Error'),
    }[info.type];

    if (linkToDriverInfo) buttons.push($t('Learn More'));
    if (showNativeErrorMessage) {
      buttons.push($t('More'));
    }

    this.outputErrorOpen = true;
    const errorType = 'error';
    remote.dialog
      .showMessageBox(Utils.getMainWindow(), {
        buttons,
        title,
        type: errorType,
        message: errorText,
      })
      .then(({ response }) => {
        if (linkToDriverInfo && response === 1) {
          this.outputErrorOpen = false;
          remote.shell.openExternal(
            'https://howto.streamlabs.com/streamlabs-obs-19/nvidia-graphics-driver-clean-install-tutorial-7000',
          );
        } else {
          let expectedResponse = 1;
          if (linkToDriverInfo) {
            expectedResponse = 2;
          }
          if (showNativeErrorMessage && response === expectedResponse) {
            const buttons = [$t('OK')];
            remote.dialog
              .showMessageBox({
                buttons,
                title,
                type: errorType,
                message: details,
              })
              .then(({ response }) => {
                this.outputErrorOpen = false;
                this.streamErrorUserMessage = '';
                this.streamErrorReportMessage = '';
              })
              .catch(() => {
                this.outputErrorOpen = false;
              });
          } else {
            this.outputErrorOpen = false;
          }
        }
      })
      .catch(() => {
        this.outputErrorOpen = false;
      });

    this.windowsService.actions.closeChildWindow();

    // pass streaming error to diag report
    if (info.type === EOBSOutputType.Streaming || !this.userService.isLoggedIn) {
      this.streamErrorCreated.next(diagReportMessage);
    }
  }

  private createOBSError(
    type: EOBSOutputType,
    context: TOutputContext,
    signal: EOBSOutputSignal,
    code: EOutputCode,
    message: string,
  ) {
    const error: IOBSOutputSignalInfo = {
      type,
      signal,
      code,
      error: message,
      service: context,
    };

    this.handleOBSOutputError(error);
  }

  /**
   * Determines if the error is caused by a missing stream key
   * @remarks Used to show a more descriptive error message for the user
   * Note: This check is also necessary for non-logged-in users who might be attempting to stream
   * without a saved stream key.
   * @param info - OBS Output Signal
   * @returns Whether the error is a stream key error
   */
  private getIsStreamKeyMissingError(info: IOBSOutputSignalInfo): boolean {
    // Only check stream keys for streaming signals
    if (info.type !== EOBSOutputType.Streaming) return false;

    // Verify horizontal stream key exists
    if (info.service === 'default' && this.settingsService.views.values.Stream.key === '') {
      return true;
    }

    // Verify vertical stream key exists
    if (info.service === 'vertical' && this.getOutputStreamSettings('vertical').key === '') {
      return true;
    }

    return false;
  }

  private sendStreamEndEvent() {
    const data: Dictionary<any> = {};
    data.viewerCounts = {};
    // use the horizontal streaming time for the duration because it is the default
    data.duration = Math.round(moment().diff(moment(this.state.streamingStatusTime)) / 1000);
    data.game = this.views.game;
    data.outputMode = this.views.isDualOutputMode ? 'dual' : 'single';

    if (this.views.protectedModeEnabled) {
      data.platforms = this.views.enabledPlatforms;

      this.views.customDestinations.forEach(() => {
        data.platforms.push('custom_rtmp');
      });

      this.views.enabledPlatforms.forEach(platform => {
        const service = getPlatformService(platform);

        if (service.hasCapability('viewerCount')) {
          data.viewerCounts[platform] = {
            average: service.averageViewers,
            peak: service.peakViewers,
          };
        }
      });
    } else {
      data.platforms = ['custom_rtmp'];
    }

    if (data.platforms.includes('youtube')) {
      data.streamId = this.youtubeService.state.streamId;
      data.broadcastId = this.youtubeService.state.settings?.broadcastId;
    }

    this.recordGoals(data.duration);
    this.usageStatisticsService.recordEvent('stream_end', data);
  }

  private recordGoals(duration: number) {
    if (!this.userService.isLoggedIn) return;
    const hoursStreamed = Math.floor(duration / 60 / 60);
    this.growService.incrementGoal('stream_hours_per_month', hoursStreamed);
    this.growService.incrementGoal('stream_times_per_week', 1);
    if (this.restreamService.settings.enabled) {
      this.growService.incrementGoal('multistream_per_week', 1);
    }
  }

  /**
   * Used to track in aggregate which overlays streamers are using
   * most often for which games, in order to offer a better search
   * experience in the overlay library.
   * @param game the name of the game
   */
  createGameAssociation(game: string) {
    const url = `https://${this.hostsService.overlays}/api/overlay-games-association`;

    const headers = authorizedHeaders(this.userService.apiToken);
    headers.append('Content-Type', 'application/x-www-form-urlencoded');

    const body = `game=${encodeURIComponent(game)}`;
    const request = new Request(url, { headers, body, method: 'POST' });

    // This is best effort data gathering, don't explicitly handle errors
    return fetch(request);
  }

  /**
   * DESTROY
   */

  /**
   * Shut down the streaming service
   *
   * @remark Each streaming/recording/replay buffer context must be destroyed
   * on app shutdown to prevent errors.
   * Note: Wait for promises to be all settled to ensure that all contexts attempt to be destroyed
   * even if one fails. This prevents orphan contexts that can leave phantom processes or create errors on next startup.
   */
  async shutdown() {
    const failures: string[] = [];

    // InitShutdownSequence is called before this method, so OBS outputs are
    // already being torn down. Skip .stop() calls and directly destroy factory
    // instances to avoid blocking on native calls that may never return.
    for (const context of Object.keys(this.contexts) as TOutputContext[]) {
      const types: (keyof IOutputContext)[] = this.isDisplayContext(context)
        ? ['streaming', 'recording', 'replayBuffer']
        : ['streaming'];

      for (const type of types) {
        const instance = this.contexts[context]?.[type];
        if (!instance) continue;

        try {
          this.destroyFactoryInstance(type, instance);
        } catch (e: unknown) {
          console.error(`Error destroying ${type} for ${context} during shutdown:`, e);
          failures.push(`${context}.${type}`);
        }

        this.contexts[context][type] = null;
      }
    }

    if (failures.length) {
      throw new Error(`Failed to destroy output contexts during shutdown: ${failures.join(', ')}`);
    }
  }

  /**
   * Destroy a factory instance by calling the correct factory's destroy method
   */
  private destroyFactoryInstance(contextType: keyof IOutputContext, instance: any) {
    if (contextType === 'streaming' && this.isEnhancedBroadcastingStreaming(instance)) {
      this.isAdvancedStreaming(instance)
        ? EnhancedBroadcastingAdvancedStreamingFactory.destroy(instance)
        : EnhancedBroadcastingSimpleStreamingFactory.destroy(instance);
    } else {
      switch (contextType) {
        case 'streaming':
          this.isAdvancedStreaming(instance)
            ? AdvancedStreamingFactory.destroy(instance)
            : SimpleStreamingFactory.destroy(instance);
          break;
        case 'recording':
          this.isAdvancedRecording(instance)
            ? AdvancedRecordingFactory.destroy(instance)
            : SimpleRecordingFactory.destroy(instance);
          break;
        case 'replayBuffer':
          this.isAdvancedReplayBuffer(instance)
            ? AdvancedReplayBufferFactory.destroy(instance)
            : SimpleReplayBufferFactory.destroy(instance);
          break;
      }
    }

    if (contextType === 'streaming') this.releaseStreamingService(instance);
  }

  private handleCleanupStreamingInstances({ skipHorizontal = false }) {
    if (this.views.isLiveOutputEditingEnabled) {
      this.resetLiveOutputEditing();
    }

    for (const contextName of Object.keys(this.contexts) as TOutputContext[]) {
      if (
        (contextName === 'horizontal' && skipHorizontal) ||
        this.contexts[contextName].streaming === undefined ||
        this.contexts[contextName].streaming === null ||
        !this.shouldStopStreamingOutputContext(contextName)
      ) {
        continue;
      }

      if (
        this.isDisplayContext(contextName) &&
        this.state.status[contextName].streaming === EStreamingState.Offline
      ) {
        continue;
      }

      if (
        this.isDisplayContext(contextName) &&
        (this.state.status[contextName].replayBuffer !== EReplayBufferState.Offline ||
          this.state.status[contextName].recording !== ERecordingState.Offline)
      ) {
        continue;
      }

      this.contexts[contextName].streaming?.stop(true);
    }

    this.numInstances = 0;
  }

  /**
   * Destroy all factory API instances
   * @remark Primarily used for cleanup.
   */
  private async handleDestroyOutputContexts(context: TOutputContext, force?: boolean) {
    // Recording and replay buffer instances are only created for the horizontal and vertical contexts.
    // Because there is nothing relying on the stream and streamSecond` instances, they can be destroyed
    // immediately when requested.
    if (!this.isDisplayContext(context)) {
      await this.destroyOutputContextIfExists(context, 'streaming');
      return;
    }

    // For the horizontal and vertical contexts, only destroy instances if all outputs are offline
    const offline = this.canDestroyDisplayOutputContext(context);

    if (offline || force) {
      await this.destroyOutputContextIfExists(context, 'replayBuffer');
      await this.destroyOutputContextIfExists(context, 'recording');
      await this.destroyOutputContextIfExists(context, 'streaming');
    }
  }

  /**
   * Destroy the streaming context for a given display and output
   * @remark Will just return if the context is null
   * @param display - The display to destroy the output context for
   * @param contextType - The name of the output context to destroy
   * @param confirmOffline - If true, the context will be destroyed regardless
   * of the status of the other outputs. Default is false.
   * @returns A promise that resolves to true if the context was destroyed, false
   * if the context did not exist
   */
  private async destroyOutputContextIfExists(
    contextName: TOutputContext,
    contextType: keyof IOutputContext,
  ): Promise<void> {
    // if the context does not exist there is nothing to destroy
    if (!this.contexts[contextName] || !this.contexts[contextName][contextType]) {
      return Promise.resolve();
    }

    // recording and replay buffer can only use the horizontal and vertical contexts
    if (contextType !== 'streaming' && !this.isDisplayContext(contextName)) {
      return Promise.resolve();
    }

    try {
      // Prevent errors by stopping an active context before destroying it
      if (
        this.isDisplayContext(contextName) &&
        this.shouldStopDisplayOutputContextBeforeDestroy(contextName, contextType)
      ) {
        this.contexts[contextName][contextType].stop(true);

        // For the horizontal and vertical contexts, change the status to offline for the UI
        switch (contextType) {
          case 'streaming':
            this.SET_STREAMING_STATUS(
              EStreamingState.Offline,
              contextName as TDisplayType,
              new Date().toISOString(),
            );
            this.streamingStatusChange.next(EStreamingState.Offline);
            break;
          case 'recording':
            this.SET_RECORDING_STATUS(
              ERecordingState.Offline,
              contextName as TDisplayType,
              new Date().toISOString(),
            );
            this.recordingStatusChange.next(ERecordingState.Offline);
            break;
          case 'replayBuffer':
            this.SET_REPLAY_BUFFER_STATUS(
              EReplayBufferState.Offline,
              contextName as TDisplayType,
              new Date().toISOString(),
            );
            this.replayBufferStatusChange.next(EReplayBufferState.Offline);
            break;
        }
      } else if (!this.isDisplayContext(contextName) && this.contexts[contextName][contextType]) {
        // Non-display contexts (enhancedBroadcasting, stream, streamSecond) don't have
        // status tracking. Try to stop them but don't let it block shutdown.
        try {
          this.contexts[contextName][contextType].stop(true);
        } catch (e: unknown) {
          console.warn(`Could not stop ${contextType} for non-display context ${contextName}:`, e);
        }
      }
    } catch (e: unknown) {
      console.error(
        `Error stopping ${contextType} instance for context ${contextName}. Force destroying:`,
        e,
      );
    } finally {
      const instance = this.contexts[contextName][contextType];

      if (instance) this.destroyFactoryInstance(contextType, instance);

      this.contexts[contextName][contextType] = null;

      Promise.resolve();
    }
  }

  /**
   * Clear every flag tracking a display that is mid-transition from a target update
   * @remark Call this anywhere the stream is torn down. These flags change how the `start` and
   * `stopping` signals are handled, so one left set after its display is gone would misroute the
   * next legitimate signal. `isUpdatingHorizontalStream` and `isUpdatingVerticalStream` are
   * otherwise only cleared by terminal stopped-output cleanup.
   */
  private resetLiveOutputEditing() {
    this.addingDisplayTargets.clear();
    this.isUpdatingHorizontalStream = false;
    this.isUpdatingVerticalStream = false;
  }

  /**
   * Log the current state of the streaming contexts
   * @remark Used for debugging purposes
   */
  private logContexts(context: TOutputContext, label?: string) {
    if (!Utils.isDevMode()) return;

    if (this.isDisplayContext(context)) {
      console.log(
        context,
        [label, 'this.contexts[context].recording'].join(' '),
        this.isAdvancedRecording(this.contexts[context].recording)
          ? (this.contexts[context].recording as IAdvancedRecording)
          : (this.contexts[context].recording as ISimpleRecording),
      );
      console.log(
        context,
        [label, 'this.contexts[context].streaming'].join(' '),
        this.contexts[context].streaming,
      );
      console.log(
        context,
        [label, 'this.contexts[context].replayBuffer'].join(' '),
        this.contexts[context].replayBuffer,
      );
    } else {
      for (const [contextName, instance] of Object.entries(this.contexts) as [
        TOutputContext,
        IOutputContext | Partial<IOutputContext>,
      ][]) {
        console.log(contextName, [label, 'streaming'].join(' '), instance.streaming);
      }
    }
  }

  /**
   * MUTATIONS
   */

  @mutation()
  private SET_STREAMING_STATUS(status: EStreamingState, display: TDisplayType, time?: string) {
    this.state.streamingStatus = status;
    this.state.status[display].streaming = status;

    if (time) {
      this.state.streamingStatusTime = time;
      this.state.status[display].streamingTime = time;
    }
  }

  @mutation()
  private SET_RECORDING_STATUS(status: ERecordingState, display: TDisplayType, time: string) {
    this.state.status[display].recording = status;
    this.state.status[display].recordingTime = time;
    this.state.recordingStatus = status;
    this.state.recordingStatusTime = time;
  }

  @mutation()
  private SET_REPLAY_BUFFER_STATUS(
    status: EReplayBufferState,
    display: TDisplayType,
    time?: string,
  ) {
    this.state.status[display].replayBuffer = status;
    this.state.replayBufferStatus = status;

    if (time) {
      this.state.status[display].replayBufferTime = time;
      this.state.replayBufferStatusTime = time;
    }
  }

  @mutation()
  private SET_SELECTIVE_RECORDING(enabled: boolean) {
    this.state.selectiveRecording = enabled;
  }

  @mutation()
  private SET_DUAL_OUTPUT_MODE(enabled: boolean) {
    this.state.dualOutputMode = enabled;
  }

  @mutation()
  private SET_WARNING(warningType: 'YT_AUTO_START_IS_DISABLED') {
    this.state.info.warning = warningType;
  }

  @mutation()
  private SET_GO_LIVE_SETTINGS(settings: IGoLiveSettings) {
    this.state.info.settings = settings;
  }

  @mutation()
  private SET_ENHANCED_BROADCASTING(enabled: boolean) {
    this.state.enhancedBroadcasting = enabled;
  }
}
