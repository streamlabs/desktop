import { InheritMutations, Inject, mutation, Service } from '../core';
import { BasePlatformService } from './base-platform';
import {
  EPlatformCallResult,
  IGame,
  IPlatformRequest,
  IPlatformService,
  IPlatformState,
  TPlatformCapability,
  TMultichatFeature,
} from './index';
import { authorizedHeaders, jfetch } from '../../util/requests';
import {
  throwStreamError,
  StreamError,
  errorTypes,
  TStreamErrorType,
} from '../streaming/stream-error';
import { platformAuthorizedRequest } from './utils';
import { getOS } from 'util/operating-systems';
import { IGoLiveSettings } from '../streaming';
import { TOutputOrientation } from 'services/restream';
import { IVideo } from 'obs-studio-node';
import { TDisplayType } from 'services/settings-v2';
import {
  ETikTokErrorTypes,
  ETikTokLiveScopeReason,
  ITikTokEndStreamResponse,
  ITikTokError,
  ITikTokLiveScopeResponse,
  ITikTokStartStreamResponse,
  TTikTokLiveScopeTypes,
  ITikTokGamesData,
  ITikTokAudienceControlsInfo,
} from './tiktok/api';
import { $t, I18nService } from 'services/i18n';
import { getDefined } from 'util/properties-type-guards';
import * as remote from '@electron/remote';
import { WindowsService } from 'services/windows';
import Utils from 'services/utils';
import { UsageStatisticsService } from 'services/usage-statistics';
import { DiagnosticsService } from 'services/diagnostics';
import { ENotificationType } from 'services/notifications';
import { JsonrpcService } from '../api/jsonrpc';
import { DismissablesService, EDismissable } from 'services/dismissables';

interface ITikTokServiceState extends IPlatformState {
  settings: ITikTokStartStreamSettings;
  broadcastId: string;
  username: string;
  error?: string | null;
  gameName: string;
  dateDenied?: string | null;
  audienceControlsInfo: ITikTokAudienceControls;
  chatUrl: string;
}

interface ITikTokStartStreamSettings {
  serverUrl: string;
  streamKey: string;
  title: string;
  liveScope: TTikTokLiveScopeTypes;
  game: string;
  gameName?: string;
  display?: TDisplayType;
  audienceType?: string;
  video?: IVideo;
  mode?: TOutputOrientation;
}

interface ITikTokAudienceControls {
  disable: boolean;
  audienceType: string;
  types: { value: string; label: string }[];
}

export interface ITikTokStartStreamOptions {
  title: string;
  serverUrl: string;
  streamKey: string;
  game: string;
  gameName?: string;
  audienceType?: string;
  activeTab?: 'live-access' | 'stream-key';
}

interface ITikTokRequestHeaders extends Dictionary<string> {
  Accept: string;
  'Content-Type': string;
  Authorization: string;
}

@InheritMutations()
export class TikTokService
  extends BasePlatformService<ITikTokServiceState>
  implements IPlatformService {
  static initialState: ITikTokServiceState = {
    ...BasePlatformService.initialState,
    settings: {
      title: '',
      liveScope: 'denied',
      mode: 'portrait',
      serverUrl: '',
      streamKey: '',
      display: 'vertical',
      game: '',
      gameName: '',
    },
    broadcastId: '',
    username: '',
    gameName: '',
    audienceControlsInfo: { disable: true, audienceType: '0', types: [] },
    chatUrl: '',
  };

  @Inject() windowsService: WindowsService;
  @Inject() diagnosticsService: DiagnosticsService;
  @Inject() private usageStatisticsService: UsageStatisticsService;
  @Inject() private jsonrpcService: JsonrpcService;
  @Inject() private dismissablesService: DismissablesService;

  readonly apiBase = 'https://open.tiktokapis.com/v2';
  readonly platform = 'tiktok';
  readonly displayName = 'TikTok';
  readonly capabilities = new Set<TPlatformCapability>(['title', 'game', 'viewerCount', 'chat']);
  readonly multichatFeatures = new Set<TMultichatFeature>([
    'view-stream',
    'dashboard',
    'refresh-chat-restreaming',
    'chat-streaming',
  ]);

  authWindowOptions: Electron.BrowserWindowConstructorOptions = {
    width: 600,
    height: 800,
  };

  get authUrl() {
    const host = this.hostsService.streamlabs;
    const query = `_=${Date.now()}&skip_splash=true&external=electron&tiktok&force_verify&origin=slobs`;
    return `https://${host}/slobs/login?${query}`;
  }

  private get oauthToken() {
    return this.userService.views.state.auth?.platforms?.tiktok?.token;
  }

  get username(): string {
    return this.state.username;
  }

  get liveStreamingEnabled(): boolean {
    const scope = this.state.settings?.liveScope ?? 'relog';
    return ['approved', 'legacy'].includes(scope);
  }

  get missingLiveAccess(): boolean {
    const scope = this.state.settings?.liveScope ?? 'never-applied';
    return ['legacy', 'never-applied'].includes(scope);
  }

  get approved(): boolean {
    return this.state.settings.liveScope === 'approved';
  }

  get neverApplied(): boolean {
    return this.state.settings.liveScope === 'never-applied';
  }

  get denied(): boolean {
    return this.state.settings.liveScope === 'denied';
  }

  get legacy(): boolean {
    return this.state.settings.liveScope === 'legacy';
  }

  get relog(): boolean {
    return this.state.settings.liveScope === 'relog';
  }

  get defaultGame(): IGame {
    return { id: 'tiktok-other', name: 'Other' };
  }

  /**
   * Whether the user is approved to generate a server url & stream key outside of Live Access
   * @remark Before the implementation of TikTok's Live Access API, users approved for live streaming
   * generated server urls and stream keys that they added in the Go Live window. Until
   */
  getHasScope(type: TTikTokLiveScopeTypes): boolean {
    return this.state.settings?.liveScope === type;
  }

  get scope(): TTikTokLiveScopeTypes {
    return this.state.settings?.liveScope;
  }

  /**
   * TikTok's API currently does not provide viewer count.
   * To prevent errors, return 0 for now;
   */
  get viewersCount(): number {
    return 0;
  }

  get audienceControls() {
    return this.state.audienceControlsInfo;
  }

  async setupStreamShiftStream(goLiveSettings: IGoLiveSettings) {
    const settings = goLiveSettings?.streamShiftSettings;

    if (settings && !settings.is_live) {
      console.error('Stream Shift Error: TikTok is not live');
      this.postNotification('Stream Shift Error: TikTok is not live');
      return;
    }

    if (settings) {
      this.SET_LIVE_SCOPE('approved');
      this.SET_USERNAME(settings.channel_name ?? '');
      this.UPDATE_STREAM_SETTINGS({
        title: settings.stream_title,
      });
    } else {
      await this.validatePlatform();
    }

    this.setPlatformContext('tiktok');
  }

  async beforeGoLive(goLiveSettings: IGoLiveSettings, context: TDisplayType) {
    // return an approved dummy account when testing
    if (Utils.isTestMode() && this.getHasScope('approved')) {
      await this.testBeforeGoLive(goLiveSettings);
      return;
    }

    const ttSettings = getDefined(goLiveSettings.platforms.tiktok);

    if (goLiveSettings.streamShift && this.streamingService.views.shouldSwitchStreams) {
      this.setupStreamShiftStream(goLiveSettings);
      return;
    }

    // An approved account can still choose to go live with a manually entered
    // stream key instead of using the API, indicated by which tab was active in the form
    if (this.getHasScope('approved') && ttSettings.activeTab !== 'stream-key') {
      // update server url and stream key if handling streaming via API
      // streaming with server url and stream key is default
      const streamInfo = await this.startStream(ttSettings);

      // if the stream did not start successfully, prevent going live
      if (!streamInfo?.id) {
        await this.handleOpenLiveManager();
        throwStreamError('TIKTOK_GENERATE_CREDENTIALS_FAILED', { status: 406, platform: 'tiktok' });
      }

      if (streamInfo?.chat_url) {
        this.SET_CHAT_URL(streamInfo.chat_url);
      }

      ttSettings.serverUrl = streamInfo.rtmp;
      ttSettings.streamKey = streamInfo.key;

      this.SET_BROADCAST_ID(streamInfo.id);
    }

    if (!this.streamingService.views.isMultiplatformMode) {
      this.streamSettingsService.setSettings(
        {
          streamType: 'rtmp_custom',
          key: ttSettings.streamKey,
          server: ttSettings.serverUrl,
        },
        context,
      );
    }

    await this.putChannelInfo(ttSettings);
    this.setPlatformContext('tiktok');
  }

  async afterGoLive(): Promise<void> {
    super.afterGoLive();

    // open url if stream successfully started
    if (this.scope === 'approved') {
      await this.handleOpenLiveManager();
    }
  }

  async afterStopStream(): Promise<void> {
    try {
      if (!!this.state.broadcastId && !this.streamingService.views.isSwitchingStream) {
        await this.endStream(this.state.broadcastId);
        this.showReplaysNotification();
      }
      this.SET_BROADCAST_ID('');
    } catch (e: unknown) {
      console.error('Error ending TikTok stream: ', e);
      this.postNotification($t('Error ending TikTok stream'));
    }

    // clear server url and stream key
    await this.putChannelInfo({
      ...this.state.settings,
      serverUrl: '',
      streamKey: '',
    });
  }

  // Note, this needs to be here but should never be called, because we
  // currently don't make any calls directly to TikTok
  async fetchNewToken(): Promise<void> {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/tiktok/refresh`;
    const headers = authorizedHeaders(this.userService.apiToken!);
    const request = new Request(url, { headers });

    return jfetch<{ access_token: string }>(request)
      .then(response => {
        return this.userService.updatePlatformToken('tiktok', response.access_token);
      })
      .catch(e => {
        console.error('Error fetching new token.');
        return Promise.reject(e);
      });
  }

  /**
   * Request TikTok API and wrap failed response to a unified error model
   */
  async requestTikTok<T = unknown>(reqInfo: IPlatformRequest | string): Promise<T> {
    try {
      return await platformAuthorizedRequest<T>('tiktok', reqInfo);
    } catch (e: unknown) {
      console.error(`Failed ${this.displayName} API Request:`, reqInfo);

      const error = e as any;
      const code = error.result?.error?.code;

      if (
        error?.status === 405 ||
        error?.status === 401 ||
        !code ||
        code === ETikTokErrorTypes.ACCESS_TOKEN_INVALID
      ) {
        console.error('Token invalid or missing. Unable to process request.');

        // refresh token and attempt again
        return await this.fetchNewToken().then(() => {
          if (typeof reqInfo !== 'string') {
            const req = reqInfo as IPlatformRequest;
            // updated token on request body
            const reqInfoBody = req.body as string;
            const body = JSON.parse(reqInfoBody);

            const updatedReqInfo = {
              ...req,
              body: { ...body, access_token: this.oauthToken },
            };

            return this.requestTikTok(updatedReqInfo);
          } else {
            console.error('Failed platform request', reqInfo);
            return Promise.reject(e);
          }
        });
      }

      const notApproved = [
        ETikTokErrorTypes.SCOPE_NOT_AUTHORIZED,
        ETikTokErrorTypes.SCOPE_PERMISSION_MISSED,
        ETikTokErrorTypes.USER_HAS_NO_LIVE_AUTH,
      ].includes(code);
      const hasStream = code === ETikTokErrorTypes.TIKTOK_ALREADY_LIVE;

      const message = notApproved
        ? 'The user is not enabled for live streaming'
        : 'Connection error with TikTok';

      console.warn(
        this.getErrorMessage({
          message,
        }),
      );

      const details = error.result?.error
        ? `${error.result.error.type} ${error.result.error.message}`
        : 'Connection failed';

      if (notApproved) {
        this.SET_LIVE_SCOPE('relog');
      } else if (hasStream) {
        // show error stream exists
        throwStreamError('TIKTOK_STREAM_ACTIVE', { ...error, platform: 'tiktok' }, details);
      }

      return Promise.reject(e);
    }
  }

  /**
   * Starts the stream
   * @remark If a user is live and attempts to go live via another
   * another streaming method such as TikTok's app, this stream will continue
   * and the other stream will be prevented from going live. If another instance
   * of Streamlabs attempts to go live to TikTok, the first stream will be ended
   * and Desktop will enter a reconnecting state, which eventually times out.
   */
  async startStream(opts: ITikTokStartStreamOptions): Promise<ITikTokStartStreamResponse> {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/tiktok/stream/start`;
    const headers = authorizedHeaders(this.userService.apiToken!);

    const body = new FormData();
    body.append('title', opts.title);
    body.append('device_platform', getOS());

    // pass an empty string for the 'Other' game option
    const game = opts.game === this.defaultGame.id ? '' : opts.game;
    body.append('category', game);

    if (opts?.audienceType) {
      body.append('audience_type', opts.audienceType);
    }

    const request = new Request(url, { headers, method: 'POST', body });

    return jfetch<ITikTokStartStreamResponse>(request).catch((e: unknown) => {
      if (e instanceof StreamError) {
        console.error(`Failed ${this.displayName} API Request:`, { ...opts, url });

        throwStreamError('TIKTOK_GENERATE_CREDENTIALS_FAILED', {
          ...(e as any),
          platform: 'tiktok',
        });
      }

      const error = this.handleStartStreamError((e as ITikTokError)?.status);
      throwStreamError(error.type, { status: error.status });
    });
  }

  async endStream(id: string) {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/tiktok/stream/${id}/end`;
    const headers = authorizedHeaders(this.userService.apiToken!);
    const request = new Request(url, { headers, method: 'POST' });

    return jfetch<ITikTokEndStreamResponse>(request);
  }

  async fetchViewerCount(): Promise<number> {
    return 0;
  }

  /**
   * Confirm user is approved to stream to TikTok
   *
   */
  /**
   * Confirm user is approved to stream to TikTok
   * @param testResponseValue - should only be used when running tests
   * @returns fulfilled promise with platform call result
   */
  async validatePlatform(): Promise<EPlatformCallResult> {
    if (!this.userService.views.auth?.platforms['tiktok']) {
      return EPlatformCallResult.TikTokStreamScopeMissing;
    }

    // for test to show correct components for each scope
    if (Utils.isTestMode()) {
      switch (this.state.settings.liveScope) {
        case 'approved':
          return EPlatformCallResult.Success;
        case 'legacy':
          return EPlatformCallResult.Success;
        case 'relog':
          return EPlatformCallResult.TikTokScopeOutdated;
        case 'denied':
          return EPlatformCallResult.TikTokStreamScopeMissing;
        default:
          return EPlatformCallResult.TikTokStreamScopeMissing;
      }
    }

    try {
      const response = await this.fetchLiveAccessStatus();

      const status = response as ITikTokLiveScopeResponse;
      const scope = this.convertScope(status.reason, status.application_status?.status);
      this.SET_LIVE_SCOPE(scope);

      if (status?.audience_controls_info) {
        this.setAudienceControls(status.audience_controls_info);
      }

      if (status?.application_status) {
        const applicationStatus = status.application_status?.status;
        const timestamp = status.application_status?.timestamp;

        // show prompt to apply if user has never applied or was rejected 30+ days ago
        if (applicationStatus === 'rejected' && timestamp) {
          this.SET_DENIED_DATE(timestamp);
          return EPlatformCallResult.TikTokStreamScopeMissing;
        }
      }

      if (status?.user) {
        this.SET_USERNAME(status.user.username);

        // Note on the 'relog' response: A user who needs to reauthenticate with TikTok
        // due a change in the scope for our api, needs to be told to unlink and remerge their account.
        if (scope === 'relog') {
          return EPlatformCallResult.TikTokScopeOutdated;
        }
      } else if (
        status?.info &&
        (!status?.reason || status?.reason === ETikTokLiveScopeReason.RELOG)
      ) {
        this.SET_LIVE_SCOPE('relog');
        return EPlatformCallResult.TikTokScopeOutdated;
      } else {
        return EPlatformCallResult.TikTokStreamScopeMissing;
      }

      if (status?.info.chatUrl) {
        this.SET_CHAT_URL(status.info.chatUrl);
      }

      // Clear any leftover serverUrl or streamKey only if user is not currently streaming
      if (
        !this.streamingService.views.isStreaming &&
        (this.state.settings?.serverUrl || this.state.settings?.streamKey)
      ) {
        await this.putChannelInfo({
          ...this.state.settings,
          serverUrl: '',
          streamKey: '',
        });
      }

      return this.liveStreamingEnabled
        ? EPlatformCallResult.Success
        : EPlatformCallResult.TikTokStreamScopeMissing;
    } catch (e: unknown) {
      console.warn(this.getErrorMessage(e));
      this.SET_LIVE_SCOPE('relog');
      return EPlatformCallResult.TikTokScopeOutdated;
    }
  }

  /**
   * Get if user is approved by TikTok to stream to TikTok
   * @remark Only users approved by TikTok are allowed to generate
   * stream keys. It is possible that users have received approval
   * since the last time that they logged in using TikTok, so get this
   * status every time the user sets the go live settings.
   */
  async fetchLiveAccessStatus(): Promise<void | ITikTokLiveScopeResponse | ITikTokError> {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/tiktok/info`;
    const headers = authorizedHeaders(this.userService.apiToken);
    const request = new Request(url, { headers });
    return jfetch<ITikTokLiveScopeResponse | ITikTokError>(request)
      .then(async res => {
        // prevent error from unresolved promises in array
        const scopeData = res as ITikTokLiveScopeResponse;
        if (scopeData?.info) {
          const info = await Promise.all(scopeData?.info.map((category: any) => category));
          return {
            ...scopeData,
            info,
          };
        }
        return res;
      })
      .catch(e => {
        console.warn('Error fetching TikTok Live Access status: ', e);
      });
  }

  /**
   * Search for games
   * @remark While this is the same endpoint for if a user can go live,
   * the category parameter will only show category results, and will not
   * show live approval status.
   */
  async searchGames(searchString: string): Promise<IGame[]> {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/tiktok/info?category=${searchString}`;
    const headers = authorizedHeaders(this.userService.apiToken);
    const request = new Request(url, { headers });

    return jfetch<ITikTokGamesData>(request)
      .then(async res => {
        const games = await Promise.all(
          res?.categories.map(g => ({ id: g.game_mask_id, name: g.full_name })),
        );
        games.push(this.defaultGame);
        return games;
      })
      .catch((e: unknown) => {
        console.error('Error fetching TikTok categories: ', e);
        return [] as IGame[];
      });
  }

  /**
   * prepopulate channel info and save it to the store
   */
  async prepopulateInfo(): Promise<void> {
    // fetch user live access status
    const status = await this.validatePlatform();

    this.usageStatisticsService.recordAnalyticsEvent('TikTokLiveAccess', {
      status: this.scope,
    });

    console.debug('TikTok stream status: ', status);

    if (status === EPlatformCallResult.TikTokScopeOutdated) {
      throwStreamError('TIKTOK_SCOPE_OUTDATED', { status: 401, platform: 'tiktok' });
    }

    this.SET_PREPOPULATED(true);
  }

  async putChannelInfo(settings: ITikTokStartStreamOptions): Promise<void> {
    this.SET_STREAM_SETTINGS(settings);
  }

  getHeaders(req: IPlatformRequest, useToken?: string | boolean): ITikTokRequestHeaders {
    return {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.oauthToken}`,
    };
  }

  getErrorMessage(error?: any) {
    switch (error) {
      case error?.message:
        return error?.message;
      case error?.error_description:
        return error?.error_description;
      case error?.http_status_code:
        return error?.http_status_code;
      default:
        return 'Error processing TikTok request.';
    }
  }

  /**
   * Open link for replays in browser
   * @remark This is a temporary solution until we can show replays in the app
   */
  showReplaysNotification() {
    this.postNotification(
      $t('Click to view TikTok Replay in your browser.'),
      ENotificationType.SUCCESS,
      this.jsonrpcService.createRequest(Service.getResourceId(this), 'openReplaysLink'),
    );
  }

  openReplaysLink() {
    remote.shell.openExternal(this.replaysUrl);
  }

  get multichatEnabled(): boolean {
    return true;
  }

  get streamPageUrl(): string {
    return `https://www.tiktok.com/@${this.state.username}/live`;
  }

  get chatUrl(): string {
    return `${this.state.chatUrl}?lang=${this.locale}`;
  }

  // url for the live monitor
  get dashboardUrl(): string {
    return `https://livecenter.tiktok.com/live_monitor?lang=${this.locale}`;
  }

  // url for the producer for legacy users with approval for stream keys and server urls
  get legacyDashboardUrl(): string {
    return `https://livecenter.tiktok.com/producer?lang=${this.locale}`;
  }

  get infoUrl(): string {
    return 'https://streamlabs.com/content-hub/post/how-to-go-live-on-tiktok';
  }

  get applicationUrl(): string {
    return `https://www.tiktok.com/falcon/live_g/live_access_pc_apply/intro/index.html?id=${this.id}&lang=${this.locale}`;
  }

  get mergeUrl(): string {
    return 'https://streamlabs.com/dashboard#/settings/account-settings/platforms';
  }

  get guidelinesUrl(): string {
    return 'https://www.tiktok.com/community-guidelines/en/community-principles';
  }

  get appealsUrl(): string {
    return 'https://www.tiktok.com/community-guidelines/en/enforcement#3';
  }

  get confirmationUrl(): string {
    return 'https://www.tiktok.com/falcon/live_g/live_access_pc_apply/result/index.html?id=GL6399433079641606942';
  }

  get replaysUrl(): string {
    return 'https://livecenter.tiktok.com/replay';
  }

  get locale(): string {
    return I18nService.instance.state.locale;
  }

  // this is Streamlabs' app id
  get id(): string {
    return 'GL6399433079641606942';
  }

  get promptApply(): boolean {
    // never show for approved/legacy users or logged out users
    if (
      !this.getHasScope('never-applied') ||
      !this.userService.state?.createdAt ||
      !this.userService.isLoggedIn
    ) {
      return false;
    }

    // prompt users that have had desktop for 30+ days
    // and have streamed at least once in the past 30 days
    const createdAt = new Date(this.userService.state.createdAt);
    const today = new Date(Date.now());
    const dateDiff = (today.getTime() - createdAt.getTime()) / (1000 * 3600 * 24);
    const isOldAccount = dateDiff >= 30;
    const hasRecentlyStreamed = this.diagnosticsService.hasRecentlyStreamed;

    if (isOldAccount && hasRecentlyStreamed) return true;

    // prompt users that have had desktop for 30+ days
    // are not logged in to TikTok and are frequent users
    const isTikTokLinked = !!this.userService.views.auth?.platforms?.tiktok;
    const isFrequentUser = this.diagnosticsService.isFrequentUser;
    if (isOldAccount && !isTikTokLinked && isFrequentUser) return true;

    return this.getHasScope('never-applied') || this.getHasScope('denied');
  }

  get promptReapply(): boolean {
    // TODO: Remove when able to update user pool to have a dateDenied field
    if (Utils.isTestMode()) {
      if (this.getHasScope('denied')) return true;
    }

    // prompt a user to reapply if they were rejected 30+ days ago
    if (!this.getHasScope('denied') || !this.state.dateDenied) return false;

    const today = new Date(Date.now());
    const deniedDate = new Date(this.state.dateDenied);
    const deniedDateDiff = (today.getTime() - deniedDate.getTime()) / (1000 * 3600 * 24);
    if (this.denied && deniedDateDiff >= 30) return true;

    return false;
  }

  handleApplyPrompt() {
    if (!this.promptApply && !this.promptReapply) return;

    const message = this.promptApply
      ? $t('You may be eligible for TikTok Live Access. Apply here.')
      : $t('Reapply for TikTok Live Permission. Reapply here.');

    this.postNotification(
      message,
      ENotificationType.SUCCESS,
      this.jsonrpcService.createRequest(Service.getResourceId(this), 'pushApplyNotification'),
    );
  }

  pushApplyNotification() {
    const dismissable = this.promptApply ? EDismissable.TikTokEligible : EDismissable.TikTokReapply;

    remote.shell.openExternal(this.applicationUrl);
    this.dismissablesService.actions.dismiss(dismissable);
    this.usageStatisticsService.recordAnalyticsEvent('TikTokApplyPrompt', {
      component: 'Notifications',
    });
  }

  convertScope(scope: number, applicationStatus?: string): TTikTokLiveScopeTypes {
    if (applicationStatus === 'never_applied' && scope !== ETikTokLiveScopeReason.APPROVED_OBS) {
      return 'never-applied';
    }

    switch (scope) {
      case ETikTokLiveScopeReason.APPROVED: {
        return 'approved';
      }
      case ETikTokLiveScopeReason.NOT_APPROVED: {
        return 'denied';
      }
      case ETikTokLiveScopeReason.APPROVED_OBS: {
        return 'legacy';
      }
      case ETikTokLiveScopeReason.RELOG: {
        return 'relog';
      }
      default:
        return 'denied';
    }
  }

  async handleOpenLiveManager(visible?: true): Promise<void | boolean> {
    // no need to open window for tests
    // but confirm the function has run
    if (Utils.isTestMode()) return true;

    if (visible) {
      await remote.shell.openExternal(this.dashboardUrl);
      return;
    }

    // keep main window on top to prevent flicker when opening url
    const win = Utils.getMainWindow();
    win.setAlwaysOnTop(true);

    // open url
    await remote.shell.openExternal(this.dashboardUrl, { activate: false });

    // give the browser a second to open before shifting focus back to the main window
    setTimeout(async () => {
      win.show();
      win.focus();
      win.setAlwaysOnTop(false);
      return Promise.resolve();
    }, 1000);
  }

  handleStartStreamError(status?: number) {
    const title = $t('TikTok Stream Error');
    const type: TStreamErrorType =
      status === 422 ? 'TIKTOK_USER_BANNED' : 'TIKTOK_GENERATE_CREDENTIALS_FAILED';
    const message = errorTypes[type].message;

    const buttonText = $t('Open TikTok Live Manager');

    if (type !== 'TIKTOK_USER_BANNED') {
      this.SET_LIVE_SCOPE('relog');
      this.handleOpenLiveManager();
    } else {
      this.SET_LIVE_SCOPE('denied');
    }

    remote.dialog
      .showMessageBox(Utils.getMainWindow(), {
        title,
        type: 'error',
        message,
        buttons: [buttonText, $t('Close')],
      })
      .then(({ response }) => {
        if (response === 0) {
          remote.shell.openExternal(this.dashboardUrl);
        }
      });

    this.windowsService.actions.closeChildWindow();

    return { type, status };
  }

  /**
   * Test going live with approved status for TikTok
   * @param goLiveSettings - all goLiveSettings
   * @returns - Promise<void>
   */
  async testBeforeGoLive(goLiveSettings: IGoLiveSettings) {
    const ttSettings = getDefined(goLiveSettings.platforms.tiktok);

    // skip generate stream keys for tests
    await this.putChannelInfo(ttSettings);
    this.setPlatformContext('tiktok');
  }

  setLiveScope(scope: TTikTokLiveScopeTypes) {
    this.SET_LIVE_SCOPE(scope);
  }

  setGameInfo({ gameId, gameName }: { gameId: string; gameName: string }) {
    this.UPDATE_STREAM_SETTINGS({ game: gameId, gameName });
    this.SET_GAME_NAME(gameName);
  }

  setAudienceControls(audienceControlsInfo: ITikTokAudienceControlsInfo) {
    // convert audience types to match the ListInput component options
    const types = audienceControlsInfo.types.map(type => ({
      value: type.key.toString(),
      // TODO: revisit as to why cast is needed here, `string|null` on type def
      label: type.label as string,
    }));
    const audienceType = audienceControlsInfo.info_type.toString();

    this.SET_AUDIENCE_CONTROLS({
      ...audienceControlsInfo,
      audienceType,
      types,
    });
  }

  @mutation()
  SET_LIVE_SCOPE(scope: TTikTokLiveScopeTypes) {
    this.state.settings.liveScope = scope;
  }

  @mutation()
  protected SET_BROADCAST_ID(id: string) {
    this.state.broadcastId = id;
  }

  @mutation()
  protected SET_USERNAME(username: string) {
    this.state.username = username;
  }

  @mutation()
  protected SET_GAME_NAME(gameName: string = '') {
    this.state.gameName = gameName;
    // also mirror into settings so it survives into savedSettings, which clones
    // state.settings rather than reading the top-level state
    this.state.settings = { ...this.state.settings, gameName };
  }

  @mutation()
  protected SET_DENIED_DATE(date?: string) {
    this.state.dateDenied = date ?? null;
  }

  @mutation()
  protected SET_AUDIENCE_CONTROLS(audienceControlsInfo: ITikTokAudienceControls) {
    this.state.audienceControlsInfo = audienceControlsInfo;
  }

  @mutation()
  protected SET_CHAT_URL(chatUrl: string) {
    this.state.chatUrl = chatUrl;
  }
}
