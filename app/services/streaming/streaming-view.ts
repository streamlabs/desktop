import { ViewHandler } from '../core';
import {
  IGoLiveSettings,
  IStreamSettings,
  EStreamingState,
  ERecordingState,
  EReplayBufferState,
  TDisplayOutput,
} from './streaming-api';
import { StreamSettingsService, ICustomStreamDestination } from '../settings/streaming';
import { UserService } from '../user';
import { RestreamService, TOutputOrientation, TStreamShiftStatus } from '../restream';
import { TDisplayPlatforms, TDisplayDestinations, DualOutputService } from '../dual-output';
import { getPlatformService, TPlatform, TPlatformCapability, platformList } from '../platforms';
import { TwitchService, TwitterService } from '../../app-services';
import { EAvailableFeatures, IncrementalRolloutService } from 'services/incremental-rollout';
import cloneDeep from 'lodash/cloneDeep';
import difference from 'lodash/difference';
import { Services } from '../../components-react/service-provider';
import { getDefined } from '../../util/properties-type-guards';
import { TDisplayType } from 'services/settings-v2';
import { isTwitchStreamDestination } from './stream-destination';

/**
 * The stream info view is responsible for keeping
 * reliable, up-to-date information about the user's
 * channel and current stream in the Vuex store for
 * components to make use of.
 */
export class StreamInfoView<T extends Object> extends ViewHandler<T> {
  get settings(): IGoLiveSettings {
    return this.savedSettings;
  }

  private get userView() {
    return this.getServiceViews(UserService);
  }

  private get restreamView() {
    return this.getServiceViews(RestreamService);
  }

  private get streamSettingsView() {
    return this.getServiceViews(StreamSettingsService);
  }

  private get twitterView() {
    return this.getServiceViews(TwitterService);
  }

  private get twitchView() {
    return this.getServiceViews(TwitchService);
  }

  private get incrementalRolloutView() {
    return this.getServiceViews(IncrementalRolloutService);
  }

  private get dualOutputView() {
    return this.getServiceViews(DualOutputService);
  }

  private get streamingState() {
    return Services.StreamingService.state;
  }

  get streamingStatus() {
    if (this.isDualOutputMode) {
      // In dual output mode, check for the horizontal status first since that's the primary stream
      if (this.streamingState.status.horizontal.streaming !== EStreamingState.Offline) {
        return this.streamingState.status.horizontal.streaming;
      }

      return this.streamingState.status.vertical.streaming;
    }

    // The horizontal stream is always the default stream
    return this.streamingState.status.horizontal.streaming;
  }

  get info() {
    return this.streamingState.info;
  }

  get error() {
    return this.info.error;
  }

  get lifecycle() {
    return this.info.lifecycle;
  }

  get customDestinations() {
    if (this.isCustomIngestDualOutput) return [];
    return this.settings.customDestinations || [];
  }

  get platforms() {
    return this.settings.platforms;
  }

  get checklist() {
    return this.info.checklist;
  }

  get game() {
    return (
      (this.platforms.twitch?.enabled && this.platforms.twitch.game) ||
      (this.platforms.facebook?.enabled && this.platforms.facebook.game) ||
      (this.platforms.kick?.enabled && this.platforms.kick.game) ||
      ''
    );
  }

  get gameName() {
    return (
      (this.platforms.twitch?.enabled && this.platforms.twitch.gameName) ||
      (this.platforms.facebook?.enabled && this.platforms.facebook.game) ||
      (this.platforms.kick?.enabled && this.platforms.kick.gameName) ||
      ''
    );
  }

  getPlatformDisplayName(platform: TPlatform): string {
    return getPlatformService(platform).displayName;
  }

  // REMOVE
  get warning(): string {
    return this.info.warning;
  }

  /**
   * Returns a sorted list of all platforms (linked and unlinked)
   */
  get allPlatforms(): TPlatform[] {
    return this.getSortedPlatforms(platformList);
  }

  /**
   * Returns a list of linked platforms available
   */
  get linkedPlatforms(): TPlatform[] {
    if (!this.userView.state.auth) return [];

    return this.allPlatforms.filter(p => this.isPlatformLinked(p));
  }

  get protectedModeEnabled() {
    return this.streamSettingsView.state.protectedModeEnabled;
  }

  /**
   * Returns a list of enabled for streaming platforms
   */
  get enabledPlatforms(): TPlatform[] {
    // Only the single-output Twitch metadata flow uses a linked account in Custom Ingest.
    if (!this.protectedModeEnabled) return this.isTwitchUnprotectedStream ? ['twitch'] : [];
    return this.getEnabledPlatforms(this.settings.platforms);
  }

  /**
   * Returns the host from the rtmp url
   */
  get enabledCustomDestinationHosts() {
    return (
      this.settings.customDestinations
        .filter(dest => dest.enabled)
        .map(dest => dest.url.split('/')[2]) || []
    );
  }

  /**
   * Returns a list of platforms that should always be enabled in single output mode
   */
  get alwaysEnabledPlatforms(): TPlatform[] {
    return [
      ...(this.userView.isPrime || this.restreamView.state.tiktokGrandfathered
        ? ['tiktok' as const]
        : []),
    ];
  }

  /**
   * Returns if streaming to Twitch in unprotected mode
   */
  get isTwitchUnprotectedStream() {
    return (
      !this.protectedModeEnabled &&
      !this.isCustomIngestDualOutput &&
      this.userView.isLoggedIn &&
      this.isPlatformLinked('twitch') &&
      isTwitchStreamDestination(this.streamSettingsView.settings)
    );
  }

  /*
   * Primary used to get all platforms that should always show the destination switcher in the Go Live window
   */
  get alwaysShownPlatforms(): TPlatform[] {
    return [];
  }

  /**
   * Primarily used for custom UI handling for Twitch dual stream
   */
  get isTwitchDualStreaming() {
    return (
      this.isTwitchDualStreamEnabled &&
      this.enabledPlatforms.length === 1 &&
      this.enabledPlatforms[0] === 'twitch'
    );
  }

  /**
   * Whether a platform is set to dual stream to both displays
   * @remark The saved `both` display is deliberately left intact in `getSavedPlatformSettings`
   * because reassigning it would destroy the user's dual stream choice.
   * @param platform - The platform to check
   */
  isDualStreaming(platform: TPlatform): boolean {
    if (this.isLiveOutputEditingEnabled) return false;
    return this.settings.platforms[platform]?.display === 'both';
  }

  get isTwitchDualStreamEnabled() {
    if (!this.protectedModeEnabled) return false;
    // Twitch dual stream requires enhanced broadcasting, which is not available with live output editing
    // because enhanced broadcasting cannot use restream service due to api requirements
    // Note: redundant with the guard inside `isDualStreaming`, kept as defence in depth
    if (this.isLiveOutputEditingEnabled) {
      return false;
    }

    if (!this.twitchView.hasTwitchDualStreamAccess) {
      return false;
    }

    return (
      this.settings.platforms?.twitch &&
      this.enabledPlatforms.includes('twitch') &&
      this.isDualStreaming('twitch')
    );
  }

  /**
   * Primarily used in the go live flow to swap the order of starting the streams so that the vertical stream
   * shows as the stream on YouTube's mobile app
   */
  get isYouTubeDualStreaming() {
    return (
      this.settings.platforms?.youtube &&
      this.enabledPlatforms.includes('youtube') &&
      this.isDualStreaming('youtube')
    );
  }

  /**
   * Returns a list of enabled platforms with useCustomFields==false
   */
  get platformsWithoutCustomFields(): TPlatform[] {
    return this.enabledPlatforms.filter(platform => !this.platforms[platform]!.useCustomFields);
  }

  checkEnabled(platform: TPlatform) {
    return this.enabledPlatforms.includes(platform);
  }

  /**
   * Returns a list of enabled for streaming platforms from the given settings object
   */
  getEnabledPlatforms(platforms: IStreamSettings['platforms']): TPlatform[] {
    return (Object.keys(platforms) as TPlatform[]).filter(
      (platform: TPlatform) =>
        this.linkedPlatforms.includes(platform) && platforms[platform]?.enabled,
    ) as TPlatform[];
  }

  isCustomOnlySelectionAllowed(customDestinations = this.customDestinations): boolean {
    return (
      this.userView.isPrime &&
      this.isDualOutputMode &&
      customDestinations.some(destination => destination.enabled && !destination.dualStream)
    );
  }

  /*
   * Returns if the non-ultra user has a valid display assignment to go live
   */
  get hasValidDisplayAssignment(): boolean {
    // Custom Ingest endpoints are configured in Stream Settings.
    if (!this.protectedModeEnabled) return true;

    if (this.userView.isPrime) {
      // For ultra users single output mode, no display validation is needed
      if (!this.isDualOutputMode) return true;

      const horizontal =
        this.activeDisplayPlatforms.horizontal.length +
        this.activeDisplayDestinations.horizontal.length;
      const vertical =
        this.activeDisplayPlatforms.vertical.length +
        this.activeDisplayDestinations.vertical.length;

      return horizontal > 0 && vertical > 0;
    } else {
      // Non-Ultra users have a cap of 1 platform in single output mode, and 2 platforms in dual output mode,
      // with the exception of grandfathered TikTok users who can have 1 platform and 1 custom destination in single output mode.
      const numEnabledPlatforms = this.enabledPlatforms.length;
      const numEnabledDestinations = this.customDestinations.filter(dest => dest.enabled).length;

      // One enabled platform with no custom destinations can always stream
      if (numEnabledPlatforms === 1 && numEnabledDestinations === 0) return true;

      // In single output mode, multiple targets use the restream service, so display assignment
      // doesn't apply. Defer to restream access (grandfathered, or TikTok and one additional target).
      if (!this.isDualOutputMode) return this.getIsValidRestreamConfig();

      // Users can stream to two targets when in dual output mode if
      //  1. 2 Platforms: 1 Horizontal, 1 Vertical
      //  2. 1 Platform, 1 Custom Destination: 1 Horizontal, 1 Vertical
      //  3. 1 Platform: Both Horizontal and Vertical
      if (numEnabledPlatforms + numEnabledDestinations === 2) {
        const numHorizontalPlatforms = this.activeDisplayPlatforms.horizontal.length;
        const numVerticalPlatforms = this.activeDisplayPlatforms.vertical.length;
        const numHorizontalDestinations = this.activeDisplayDestinations.horizontal.length;
        const numVerticalDestinations = this.activeDisplayDestinations.vertical.length;

        // Handle case 1 and case 3. "Both" will show the same platform for both horizontal and vertical streams
        if (numHorizontalPlatforms === 1 && numVerticalPlatforms === 1) return true;

        // Handle case 2
        if (numHorizontalPlatforms === 1 && numVerticalDestinations === 1) return true;
        if (numVerticalPlatforms === 1 && numHorizontalDestinations === 1) return true;
      }
    }

    return false;
  }

  /**
   * Returns if the user can or should use the restream service
   * @remark Order matters here when checking for which features are enabled. Stream shift mode and live output editing
   * take precedence over dual output mode.
   */
  get isMultiplatformMode(): boolean {
    // Order matters here when checking for which features are enabled.
    // Stream shift mode and live output editing take precedence over
    // dual output mode.
    if (this.isStreamShiftMode) return true;
    if (this.isLiveOutputEditingEnabled) return true;
    if (this.isDualOutputMode) return false;
    return this.hasMultipleTargetsEnabled;
  }

  get hasMultipleTargetsEnabled(): boolean {
    return (
      this.protectedModeEnabled &&
      (this.enabledPlatforms.length > 1 ||
        this.settings.customDestinations.filter(dest => dest.enabled).length > 0)
    );
  }

  /**
   * Returns if stream switching is enabled
   * @remark If a user has switch stream enabled, restream even if only one platform is enabled as the only target.
   * Currently, switch stream cannot be used with only custom destinations. One platform must be enabled.
   */
  get isStreamShiftMode(): boolean {
    return (
      (this.protectedModeEnabled &&
        this.userView.isPrime &&
        this.settings.streamShift &&
        this.enabledPlatforms.length > 0) ||
      false
    );
  }

  get isStreamShiftMultistream(): boolean {
    return this.isStreamShiftMode && this.enabledPlatforms.length > 1;
  }

  get streamShiftStatus(): TStreamShiftStatus {
    return this.restreamView.streamShiftStatus ?? 'inactive';
  }

  get shouldSwitchStreams(): boolean {
    return this.restreamView.hasStreamShiftTargets;
  }

  get isSwitchingStream(): boolean {
    return this.restreamView.streamShiftStatus === 'active';
  }

  /**
   * Returns if the user can edit live outputs mid-stream.
   */
  get isLiveOutputEditingEnabled(): boolean {
    if (
      this.isCustomIngestDualOutput ||
      !this.incrementalRolloutView.featureIsEnabled(EAvailableFeatures.liveOutputEditing)
    ) {
      return false;
    }
    return this.settings.liveOutputEditing ?? false;
  }

  /**
   * The persisted live output editing setting, gated by the feature flag
   * @remark Reads `goLiveSettings` from state directly instead of `this.settings` to avoid the
   * circular dependency: settings → savedSettings → getSavedPlatformSettings → settings. Use this
   * wherever the persisted setting is read outside of `settings`, so that a setting persisted
   * while the flag was granted cannot keep switching on live output editing behavior after it is
   * revoked.
   */
  private get savedLiveOutputEditing(): boolean {
    if (!this.incrementalRolloutView.featureIsEnabled(EAvailableFeatures.liveOutputEditing)) {
      return false;
    }
    return this.streamSettingsView.state.goLiveSettings?.liveOutputEditing ?? false;
  }

  /**
   * Returns if the restream service should be set up when going live
   */
  get shouldSetupRestream(): boolean {
    if (!this.protectedModeEnabled) return false;
    // The stream switcher uses the restream service
    if (this.isStreamShiftMode) return true;

    // Live output editing uses the restream service
    if (this.isLiveOutputEditingEnabled) return true;

    // In dual output mode, if a display has more than one target that display uses the restream service
    const restreamDualOutputMode =
      this.isDualOutputMode && (this.horizontalStream.length > 1 || this.verticalStream.length > 1);
    return this.isMultiplatformMode || restreamDualOutputMode;
  }
  /**
   * Returns the displays that should use restream
   * @remark In dual output mode, only displays that have multiple targets enabled should use restream
   */
  get displaysToRestream(): TDisplayType[] {
    const displays = [] as TDisplayType[];

    // In single output mode, only the horizontal stream is streamed
    if (!this.isDualOutputMode && !this.isLiveOutputEditingEnabled) return displays;

    if (this.horizontalStream.length > 1) {
      displays.push('horizontal' as TDisplayType);
    }
    if (this.verticalStream.length > 1) {
      displays.push('vertical' as TDisplayType);
    }
    return displays;
  }

  /**
   * Returns the displays that are enabled for the stream.
   * @remark Live output editing requires that all streams use restream
   */
  get liveOutputDisplays(): TDisplayType[] {
    const displays = [] as TDisplayType[];

    if (this.horizontalStream.length > 0) {
      displays.push('horizontal' as TDisplayType);
    }

    if (this.verticalStream.length > 0) {
      displays.push('vertical' as TDisplayType);
    }
    return displays;
  }

  /**
   * Returns if dual output mode is on. Dual output mode is only available to logged in users
   */
  get isDualOutputMode(): boolean {
    if (!this.userView.isLoggedIn || !this.info || !this.dualOutputView.dualOutputMode) {
      return false;
    }
    // Keep routing tied to the editor selection. Entitlement is checked before either output starts.
    return this.protectedModeEnabled
      ? this.shouldSetupDualOutput
      : this.streamSettingsView.isCustomRtmpIngest;
  }

  get isCustomIngestDualOutput(): boolean {
    return !this.protectedModeEnabled && this.isDualOutputMode;
  }

  /**
   * Returns the output orientation for a given platform.
   * @remark Expects to return the following per feature:
   * - Stream Shift - always returns 'landscape'
   * - Single Output Mode - always returns 'landscape'
   * - Dual Output Mode - returns assigned displays: 'landscape' for horizontal displays and 'portrait' for vertical displays
   * - Live Output Editing - returns 'landscape' in single output mode, and assigned displays in dual output mode
   * @param platform - The platform to resolve the orientation for
   */
  getPlatformMode(platform: TPlatform): TOutputOrientation {
    if (this.isStreamShiftMode) return 'landscape';
    if (!this.isDualOutputMode) return 'landscape';
    const display = this.getPlatformDisplayType(platform);
    return display === 'vertical' ? 'portrait' : 'landscape';
  }

  getPlatformDisplayType(platform: TPlatform): TDisplayType {
    const display = this.settings.platforms[platform]?.display ?? 'horizontal';
    return display === 'both' ? 'horizontal' : display;
  }

  getOutputDisplayType(output?: TDisplayOutput): TDisplayType {
    if (output) {
      return output === 'both' ? 'horizontal' : output;
    }

    return this.settings.recording === 'both' ? 'horizontal' : this.settings.recording;
  }

  get outputDisplay(): TDisplayType {
    return this.settings.recording === 'both' ? 'horizontal' : this.settings.recording;
  }

  /**
   * Returns the enabled platforms according to their assigned display
   */
  get activeDisplayPlatforms(): TDisplayPlatforms {
    return this.enabledPlatforms.reduce(
      (displayPlatforms: TDisplayPlatforms, platform: TPlatform) => {
        const display = this.getPlatformDisplayType(platform);
        displayPlatforms[display].push(platform);

        // if the platform is set to 'both' display, add it to both horizontal and vertical
        // for analytics purposes
        if (this.isDualStreaming(platform)) {
          displayPlatforms.vertical.push(platform);
        }

        return displayPlatforms;
      },
      { horizontal: [], vertical: [] },
    );
  }

  /**
   * Returns the enabled destinations according to their assigned display
   */
  get activeDisplayDestinations(): TDisplayDestinations {
    if (this.isCustomIngestDualOutput) {
      const horizontal = this.streamSettingsView.settings.server;
      const vertical = this.streamSettingsView.state.customIngestVertical?.server;
      return { horizontal: horizontal ? [horizontal] : [], vertical: vertical ? [vertical] : [] };
    }
    return this.customDestinations.reduce(
      (displayDestinations: TDisplayDestinations, destination: ICustomStreamDestination) => {
        if (destination.enabled && !destination.dualStream) {
          displayDestinations[destination.display ?? 'horizontal'].push(destination.url);
        }
        return displayDestinations;
      },
      { horizontal: [], vertical: [] },
    );
  }

  /**
   * Returns the passed in targets according to their assigned display
   * @remark Currently unused, but could be used for a future refactor to unify logic for filtering
   * targets by display
   * @param platforms - The platforms to be sorted by display
   * @param customDestinations - The custom destinations to be sorted by display
   * @param settings - The go live settings containing platform display assignments
   * @returns targets sorted by assigned display
   */
  getActiveDisplayTargets(
    platforms: TPlatform[],
    customDestinations: ICustomStreamDestination[],
    settings: IGoLiveSettings,
  ): TDisplayDestinations {
    const parsedPlatforms = platforms.reduce(
      (displayPlatforms: TDisplayPlatforms, platform: TPlatform) => {
        const display =
          settings.platforms[platform]?.display && settings.platforms[platform]?.display !== 'both'
            ? settings.platforms[platform]?.display
            : 'horizontal';
        displayPlatforms[display].push(platform);

        // if the platform is set to 'both' display, add it to both horizontal and vertical
        // for analytics purposes
        if (settings.platforms[platform]?.display === 'both') {
          displayPlatforms.vertical.push(platform);
        }

        return displayPlatforms;
      },
      { horizontal: [], vertical: [] },
    );

    /**
     * Returns the enabled destinations according to their assigned display
     */

    const parsedDestinations = customDestinations.reduce(
      (displayDestinations: TDisplayDestinations, destination: ICustomStreamDestination) => {
        if (destination.enabled && !destination.dualStream) {
          displayDestinations[destination.display ?? 'horizontal'].push(destination.url);
        }
        return displayDestinations;
      },
      { horizontal: [], vertical: [] },
    );

    return {
      horizontal: (parsedPlatforms.horizontal as string[]).concat(parsedDestinations.horizontal),
      vertical: (parsedPlatforms.vertical as string[]).concat(parsedDestinations.vertical),
    };
  }

  get horizontalStream() {
    return this.activeDisplayDestinations.horizontal.concat(
      this.activeDisplayPlatforms.horizontal as string[],
    );
  }

  get verticalStream() {
    return this.activeDisplayDestinations.vertical.concat(
      this.activeDisplayPlatforms.vertical as string[],
    );
  }

  get hasDualStream() {
    return this.enabledPlatforms.some(
      (platform: TPlatform) =>
        this.supports('dualStream', [platform]) && this.isDualStreaming(platform),
    );
  }

  get shouldSetupDualOutput(): boolean {
    if (this.dualOutputView.dualOutputMode) return true;
    // Read from state to avoid circular dependency:
    // isDualOutputMode → shouldSetupDualOutput → this.settings → savedSettings → getSavedPlatformSettings → isDualOutputMode
    const savedSettings = this.streamSettingsView.state.goLiveSettings;
    if (!savedSettings?.platforms) return false;

    const platforms = savedSettings.platforms;
    const customDestinations = savedSettings.customDestinations || [];

    const platformDisplays = { horizontal: [] as TPlatform[], vertical: [] as TPlatform[] };

    for (const platform in platforms) {
      const p = platforms[platform as TPlatform];
      if (!p?.enabled || !this.isPlatformLinked(platform as TPlatform)) continue;

      const display = p.display ?? 'horizontal';

      // Any enabled platform with 'both' display automatically enables dual output mode
      if (display === 'both') return true;

      platformDisplays[display].push(platform as TPlatform);
    }

    // determine which enabled custom destinations use which displays
    const destinationDisplays = customDestinations.reduce(
      (displays: TDisplayDestinations, destination: ICustomStreamDestination) => {
        if (destination.enabled && destination?.display) {
          displays[destination.display].push(destination.name);
        }
        return displays;
      },
      { horizontal: [], vertical: [] },
    );

    // determine if both displays are selected for active platforms
    const horizontalHasDestinations =
      platformDisplays.horizontal.length > 0 || destinationDisplays.horizontal.length > 0;
    const verticalHasDestinations =
      platformDisplays.vertical.length > 0 || destinationDisplays.vertical.length > 0;

    return horizontalHasDestinations && verticalHasDestinations;
  }

  /**
   * Checks if the vertical stream is the Twitch dual stream vertical target
   * @remark Twitch dual stream uses only the horizontal stream to go live
   * because the backend sends both the horizontal and vertical streams in a single request.
   */
  get isVerticalTwitchDualStream() {
    return (
      this.enabledPlatforms.length === 1 && this.activeDisplayPlatforms.vertical.includes('twitch')
    );
  }

  // TODO: cleanup — dead code, no callers. Diagnostics uses the identically named
  // `OutputSettingsService.getIsEnhancedBroadcasting`, not this one. Delete it.
  getIsEnhancedBroadcasting(): boolean {
    return Services.SettingsService.isEnhancedBroadcasting();
  }

  /**
   * Check for multistreaming with Twitch enhanced broadcasting
   */
  // TODO: cleanup — this is a method rather than a getter, so it is unmemoized, and every call
  // reaches native OBS through `SettingsService.isEnhancedBroadcasting()`. It runs on each go
  // live from both `twitch.beforeGoLive` and `createEnhancedBroadcastDualOutput`. Convert to a
  // getter, or read the per-stream `StreamingService.state.enhancedBroadcasting` decision.
  isEnhancedBroadcastingMultistream(): boolean {
    // Enhanced broadcasting is not available while live output editing is enabled because it uses
    // its own video context and stream, which cannot be edited mid-stream
    if (this.isLiveOutputEditingEnabled) return false;

    // As a failsafe, ensure Twitch is one of the enabled platforms
    if (!this.enabledPlatforms.includes('twitch')) return false;

    if (!Services.SettingsService.isEnhancedBroadcasting()) return false;

    // In dual output mode, only create the extra video context if Twitch is being multistreamed
    // by one of the displays
    if (this.isDualOutputMode) {
      const isHorizontalMultistreamingTwitch =
        this.horizontalStream.length > 1 && this.horizontalStream.includes('twitch');
      const isVerticalMultistreamingTwitch =
        this.verticalStream.length > 1 && this.verticalStream.includes('twitch');

      return isHorizontalMultistreamingTwitch || isVerticalMultistreamingTwitch;
    }

    // In single output mode, check if the stream is a multistream
    return this.hasMultipleTargetsEnabled;
  }

  /**
   * Return restream service access status
   * @remark Non-ultra users cannot use the restream service except for:
   *  - Grandfathered users
   *  - Users streaming to an always enabled platform and one additional target in single output mode
   *  - (currently this is only TikTok)
   * @remark Primary used in the go live flow
   * @returns - Ability to use the restream service
   */
  getIsValidRestreamConfig(): boolean {
    if (this.restreamView.canEnableRestream) return true;

    // Non-Ultra Users
    // (Ultra status is already checked in `canEnableRestream`)
    const numTargets =
      this.enabledPlatforms.length + this.customDestinations.filter(dest => dest.enabled).length;

    // In single output mode, if the user can only have one of the always enabled platforms and one additional target
    // Currently, this is only TikTok for grandfathered users
    return (
      !this.isDualOutputMode &&
      this.enabledPlatforms.some(platform => {
        return this.alwaysEnabledPlatforms.includes(platform) && numTargets === 2;
      })
    );
  }

  get isMidStreamMode(): boolean {
    return this.isHorizontalStreaming || this.isVerticalStreaming;
  }

  /**
   * Returns total viewer count for all enabled platforms
   */
  get viewerCount(): number {
    if (!this.enabledPlatforms.length) return 0;
    return this.enabledPlatforms
      .map(platform => getPlatformService(platform).state.viewersCount)
      .reduce((c1, c2) => c1 + c2);
  }

  /**
   * Chat url of a primary platform
   * If the primary platform is not enabled, and we're on single stream mode,
   * returns the URL of the first enabled platform
   * @remark Empty in unprotected mode, except for a Twitch ingest with a linked Twitch account.
   *  A custom ingest stream goes to the user's own server so no linked platform is receiving it,`
   * which resolves a platform here would mount the chat of a platform that is not live.
   */
  get chatUrl(): string {
    if (!this.userView.isLoggedIn || !this.userView.auth) return '';
    if (!this.protectedModeEnabled && !this.isTwitchUnprotectedStream) return '';

    const enabledPlatforms = this.enabledPlatforms;
    const platform = this.enabledPlatforms.includes(this.userView.auth.primaryPlatform)
      ? this.userView.auth.primaryPlatform
      : enabledPlatforms[0];

    if (platform) {
      return getPlatformService(platform).chatUrl;
    }

    return '';
  }

  getTweetText(streamTitle: string) {
    return `${streamTitle} ${this.twitterView.url}`;
  }

  /**
   * Prepares and returns the initial settings for the GoLive window
   */
  get savedSettings(): IGoLiveSettings {
    const destinations = {} as IGoLiveSettings['platforms'];
    this.linkedPlatforms.forEach(platform => {
      // TODO: index
      // @ts-ignore
      destinations[platform as string] = this.getSavedPlatformSettings(platform);
    });

    // if user recently added a new platform then it doesn't have default title and description
    // so set the title and description from other platforms
    const platforms = this.applyCommonFields(destinations);

    const savedGoLiveSettings = this.streamSettingsView.state.goLiveSettings;
    const customDestinations = savedGoLiveSettings?.customDestinations || [];

    if (
      Object.values(platforms).every(platform => !platform.enabled) &&
      !this.isCustomOnlySelectionAllowed(customDestinations)
    ) {
      const primaryPlatform = this.userView.auth?.primaryPlatform;
      if (primaryPlatform && platforms[primaryPlatform]) {
        platforms[primaryPlatform]!.enabled = true;
      }
    }

    return {
      platforms,
      advancedMode: !!this.streamSettingsView.state.goLiveSettings?.advancedMode,
      optimizedProfile: undefined,
      customDestinations,
      recording: savedGoLiveSettings?.recording || 'horizontal',
      streamShift: savedGoLiveSettings?.streamShift || false,
      liveOutputEditing: this.savedLiveOutputEditing,
    };
  }

  /**
   * Returns common fields for the stream such as title, description, game
   */
  getCommonFields(platforms: IGoLiveSettings['platforms']) {
    const commonFields = {
      title: '',
      description: '',
    };
    const destinations = Object.keys(platforms) as TPlatform[];
    const enabledDestinations = destinations.filter(dest => platforms[dest]?.enabled);
    const destinationsWithCommonSettings = enabledDestinations.filter(
      dest => !platforms[dest]!.useCustomFields,
    );
    const destinationWithCustomSettings = difference(
      enabledDestinations,
      destinationsWithCommonSettings,
    );

    // search fields in platforms that don't use custom settings first
    destinationsWithCommonSettings.forEach(platform => {
      const destSettings = getDefined(platforms[platform]);
      Object.keys(commonFields).forEach(fieldName => {
        // TODO: index
        // @ts-ignore
        if (commonFields[fieldName] || !destSettings[fieldName]) return;
        // TODO: index
        // @ts-ignore
        commonFields[fieldName] = destSettings[fieldName];
      });
    });

    // search fields in platforms that have custom fields
    destinationWithCustomSettings.forEach(platform => {
      const destSettings = getDefined(platforms[platform]);
      Object.keys(commonFields).forEach(fieldName => {
        // TODO: index
        // @ts-ignore
        if (commonFields[fieldName] || !destSettings[fieldName]) return;
        // TODO: index
        // @ts-ignore
        commonFields[fieldName] = destSettings[fieldName];
      });
    });
    return commonFields;
  }

  /**
   * Apply the common title and description to each platform
   * @remark While live, the common title wins over whatever title a platform is holding, unless that
   * platform uses custom fields. Deliberately scoped to mid-stream, for the Edit Stream window, the
   * Go Live window keeps the original backfill. The description uses the backfill in both cases.
   * @param platforms - The platform settings to apply the common fields to
   * @return The updated platform settings with common fields applied
   */
  applyCommonFields(platforms: IGoLiveSettings['platforms']): IGoLiveSettings['platforms'] {
    const commonFields = this.getCommonFields(platforms);
    const result = {} as IGoLiveSettings['platforms'];
    const useCommonTitle = this.isMidStreamMode;

    Object.keys(platforms).forEach(platform => {
      // TODO: index
      // @ts-ignore
      result[platform] = platforms[platform];

      // TODO: index
      // @ts-ignore
      const usesCustomFields = platforms[platform].useCustomFields;

      // TODO: index
      // @ts-ignore
      result[platform].title =
        useCommonTitle && !usesCustomFields
          ? // TODO: index
            // @ts-ignore
            commonFields.title || platforms[platform].title
          : // TODO: index
            // @ts-ignore
            platforms[platform].title || commonFields.title;

      // TODO: index
      // @ts-ignore
      result[platform].description = platforms[platform].description || commonFields.description;
    });
    return result;
  }

  /**
   * return common fields for the stream such title, description, game
   */
  get commonFields(): { title: string; description: string } {
    return this.getCommonFields(this.settings.platforms);
  }

  /**
   * Sort the platform list
   * - linked platforms are always on the top of the list
   * - the rest has an alphabetic sort
   *
   * We no longer put primary platform on top since we're allowing it to be switched
   */
  getSortedPlatforms(platforms: TPlatform[]): TPlatform[] {
    return [
      ...platforms.filter(p => this.isPlatformLinked(p)),
      ...platforms.filter(p => !this.isPlatformLinked(p)),
    ];
  }

  /**
   * returns `true` if all target platforms have prepopulated their settings
   */
  isPrepopulated(): boolean {
    return this.enabledPlatforms.map(getPlatformService).every(p => p.state.isPrepopulated);
  }

  /**
   * Returns true if given platforms have a capability
   */
  supports(capability: TPlatformCapability, targetPlatforms?: TPlatform[]): boolean {
    const platforms = targetPlatforms || this.enabledPlatforms;

    for (const platform of platforms) {
      if (getPlatformService(platform).hasCapability(capability)) return true;
    }
    return false;
  }

  isPlatformLinked(platform: TPlatform): boolean {
    if (!this.userView.auth?.platforms) return false;
    return !!this.userView.auth?.platforms[platform];
  }

  isPrimaryPlatform(platform: TPlatform) {
    return platform === this.userView.auth?.primaryPlatform;
  }

  get isLoading() {
    const { error, lifecycle } = this.info;
    return !error && ['empty', 'prepopulate'].includes(lifecycle);
  }

  /**
   * Validates settings and returns an error string
   */
  validateSettings<T extends IStreamSettings>(settings: T): string {
    return '';
  }

  /**
   * Return true if one of the checks has been failed
   */
  hasFailedChecks(): boolean {
    return !!Object.keys(this.info.checklist).find(
      // TODO: index
      // @ts-ignore
      check => this.info.checklist[check] === 'failed',
    );
  }

  /**
   * Return true if one of the checks is in a pending state
   */
  hasPendingChecks(): boolean {
    return !!Object.keys(this.info.checklist).find(
      // TODO: index
      // @ts-ignore
      check => this.info.checklist[check] === 'pending',
    );
  }

  /**
   * Return settings for a single platform
   */
  getPlatformSettings<T extends TPlatform>(platform: T): IGoLiveSettings['platforms'][T] {
    return this.settings.platforms[platform];
  }

  setPrimaryPlatform(platform: TPlatform) {
    this.userView.setPrimaryPlatform(platform);
  }

  /**
   * Returns Go-Live settings for a given platform
   */
  private getSavedPlatformSettings(platform: TPlatform) {
    const service = getPlatformService(platform);
    const savedDestinations = this.streamSettingsView.state.goLiveSettings?.platforms;
    // TODO: index
    // @ts-ignore
    const { enabled, useCustomFields } = (savedDestinations && savedDestinations[platform]) || {
      enabled: false,
      useCustomFields: false,
    };
    const settings = cloneDeep(service.state.settings);

    // don't reuse broadcastId and thumbnail for Youtube
    // TODO: index
    // @ts-ignore
    if (settings && settings['broadcastId']) {
      // TODO: index
      // @ts-ignore
      settings['broadcastId'] = '';

      if (platform === 'youtube') {
        // Cannot have monetization enabled before the broadcast is checked
        // TODO: index
        // @ts-ignore
        settings['monetizationEnabled'] = false;
        // TODO: index
        // @ts-ignore
        settings['eligibleForMonetization'] = false;
      }
    }
    // TODO: index
    // @ts-ignore
    if (settings && settings['thumbnail']) settings['thumbnail'] = '';

    // don't reuse liveVideoId for Facebook
    // TODO: index
    // @ts-ignore
    if (platform === 'facebook' && settings && settings['liveVideoId']) {
      // TODO: index
      // @ts-ignore
      settings['liveVideoId'] = '';
    }

    // make sure platforms assigned to the vertical display in dual output mode still go live in
    // single output mode
    // Note: `both` is deliberately passed through. It must not be collapsed here, because this
    // value seeds the Go Live window and is written straight back by `save()`, so coercing it
    // would overwrite the user's saved dual stream choice. Live output editing's inability to
    // dual stream is enforced where the display is used, not where it is stored.
    // The `?? 'horizontal'` matters: without it a platform with no saved display yields
    // `undefined` here, and callers that index by display rather than defaulting it break.
    const display =
      this.isDualOutputMode && savedDestinations
        ? savedDestinations[platform]?.display ?? 'horizontal'
        : 'horizontal';

    return {
      ...settings,
      display,
      enabled,
      useCustomFields,
    };
  }

  get delayEnabled() {
    return this.streamSettingsView.settings.delayEnable;
  }

  get delaySeconds() {
    return this.streamSettingsView.settings.delaySec;
  }

  get isStreaming() {
    return (
      this.streamingState.status.horizontal.streaming !== EStreamingState.Offline ||
      this.streamingState.status.vertical.streaming !== EStreamingState.Offline
    );
  }

  get isRecording() {
    return (
      this.streamingState.status.horizontal.recording !== ERecordingState.Offline ||
      this.streamingState.status.vertical.recording !== ERecordingState.Offline
    );
  }

  get isReplayBufferActive() {
    return (
      this.streamingState.status.horizontal.replayBuffer !== EReplayBufferState.Offline ||
      this.streamingState.status.vertical.replayBuffer !== EReplayBufferState.Offline
    );
  }

  get isHorizontalStreaming() {
    return this.streamingState.status.horizontal.streaming !== EStreamingState.Offline;
  }

  get isVerticalStreaming() {
    return this.streamingState.status.vertical.streaming !== EStreamingState.Offline;
  }

  get isHorizontalRecording() {
    return this.streamingState.status.horizontal.recording !== ERecordingState.Offline;
  }

  get isVerticalRecording() {
    return this.streamingState.status.vertical.recording !== ERecordingState.Offline;
  }

  get isDualOutputRecording() {
    return false;

    // Dual output recording is WIP. To enable testing for dual output recording, modify the logic here.
    // const canRecordDualOutput =
    //   Services.IncrementalRolloutService.views.featureIsEnabled(
    //     EAvailableFeatures.dualOutputRecording,
    //   ) && !Utils.isDevMode();

    // if (!canRecordDualOutput) return false;
    // return this.isDualOutputMode && this.settings.recording === 'both';
  }

  get isHorizontalReplayBuffer() {
    return this.streamingState.status.horizontal.replayBuffer !== EReplayBufferState.Offline;
  }

  get isVerticalReplayBuffer() {
    return this.streamingState.status.vertical.replayBuffer !== EReplayBufferState.Offline;
  }

  get isIdle(): boolean {
    return !this.isStreaming && !this.isRecording;
  }

  get recordingStatus() {
    if (!this.isDualOutputMode) {
      return this.streamingState.status.horizontal.recording;
    }

    const display = this.getOutputDisplayType();
    return this.streamingState.status[display].recording;
  }

  get replayBufferStatus() {
    if (!this.isDualOutputMode) {
      return this.streamingState.status.horizontal.replayBuffer;
    }

    const display = this.getOutputDisplayType();
    return this.streamingState.status[display].replayBuffer;
  }

  // TODO: consolidate between this and GoLiveSettings
  get hasDestinations() {
    return this.enabledPlatforms.length > 0 || this.customDestinations.length > 0;
  }

  get selectiveRecording() {
    return this.streamingState.selectiveRecording;
  }

  get showFeatureToggleCards() {
    return this.protectedModeEnabled && !this.isMidStreamMode;
  }
}
