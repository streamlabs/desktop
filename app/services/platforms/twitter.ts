import { InheritMutations, Inject, mutation, Service } from '../core';
import { BasePlatformService } from './base-platform';
import {
  IGame,
  IPlatformRequest,
  IPlatformService,
  IPlatformState,
  TPlatformCapability,
  TMultichatFeature,
} from './index';
import { authorizedHeaders, jfetch } from '../../util/requests';
import { createStreamError, throwStreamError } from '../streaming/stream-error';
import { platformAuthorizedRequest } from './utils';
import { IGoLiveSettings } from '../streaming';
import Utils from '../utils';
import { TDisplayType } from 'services/settings-v2';
import { ENotificationType } from '../notifications';
import { JsonrpcService } from '../api/jsonrpc';
import * as remote from '@electron/remote';
import {
  IXAccountType,
  NO_X_ACCOUNT_TYPE,
  NON_PREMIUM_SUBSCRIPTION_TYPES,
  TwitterUploader,
} from './twitter/uploader';
import { lazyModule } from 'util/lazy-module';
import { $t } from 'services/i18n';

interface ITwitterServiceState extends IPlatformState {
  settings: ITwitterStartStreamOptions;
  broadcastId: string;
  ingest: string;
  gameName: string;
  categories: ITwitterCategory[];
  /** Set by refreshAccountType, which the X post form calls when it opens */
  accountType: IXAccountType;
  goLiveEligible: boolean;
}

export enum ETwitterChatType {
  Off = 1,
  Everyone = 2,
  VerifiedOnly = 3,
  FollowedOnly = 4,
  SubscribersOnly = 5,
}

export interface ITwitterStartStreamOptions {
  title: string;
  chatType: ETwitterChatType;
  game?: string; // category id, use `game` and `gameName` for consistency with other platforms
  gameName?: string;
  /**
   * A scheduled broadcast to go live on. Empty means "no scheduled broadcast",
   * in which case X creates an ad-hoc one.
   *
   * Named `broadcastId` deliberately: `StreamInfoView.getSavedPlatformSettings`
   * clears a field with this name for every platform between sessions, which is
   * the behavior we want.
   */
  broadcastId?: string;

  // Below here is only used by the Stream Scheduler, never by go-live.
  description?: string;
  /** Epoch ms */
  scheduledStartTime?: number;
  /** Added to `scheduledStartTime` to produce the required end time */
  durationMs?: number;
  /** `true` publishes once we start streaming, `false` at the scheduled time */
  manualPublish?: boolean;
}

interface ITwitterStartStreamResponse {
  id: string;
  key: string;
  rtmp: string;
}

/**
 * A scheduled broadcast as returned by core.
 *
 * `description` and `manual_publish` are genuinely optional: when they aren't set
 * on the broadcast they're omitted from the response rather than returned null.
 */
export interface ITwitterScheduledBroadcast {
  /** The id to use in URLs, on stream/start, and for update/delete */
  broadcast_id: string;
  scheduled_broadcast_id: string;
  source_id: string;
  state: string;
  title: string;
  /** Epoch ms, as a string */
  scheduled_start_ms: string;
  scheduled_end_ms: string;
  description?: string;
  manual_publish?: boolean;
}

export interface ITwitterCategory {
  id: string;
  name: string;
}

/** GET twitter/info */
interface ITwitterInfoResponse {
  categories?: { id: string | number; name: string }[];
  /** Core sets this when the linked X account has to be re-merged, e.g. for a new scope */
  reauth_required?: boolean;
  user?: {
    subscription_type?: string | null;
    protected?: boolean | null;
    public_metrics?: { followers_count?: number } | null;
    verified?: boolean | null;
    verified_type?: string | null;
    is_identity_verified?: boolean | null;
  };
}

const X_REQUIRED_USER_FIELDS = [
  'subscription_type',
  'protected',
  'public_metrics',
  'verified',
  'verified_type',
  'is_identity_verified',
] as const;

/** X lets an account go live with X Premium or at least this many followers */
const X_GO_LIVE_MIN_FOLLOWERS = 1000;

/** Most X endpoints on core wrap their payload in this. stream/start does not. */
interface ITwitterCoreResponse<TData> {
  success: boolean;
  message: string;
  data: TData;
}

export const TWITTER_TITLE_MAX_LENGTH = 280;
export const TWITTER_DESCRIPTION_MAX_LENGTH = 1000;
export const TWITTER_DEFAULT_DURATION_MS = 60 * 60 * 1000;

/**
 * Pull the most specific error message out of a failed core request.
 *
 * Core relays X's real complaint (e.g. "Broadcast duration exceeds 1.days") in
 * `data.errors[].message`, while the top-level `message` stays generic. Core's own
 * validation failures use a different envelope again, with no `data` at all.
 */
export function extractTwitterErrorMessage(e: unknown): string | undefined {
  const result = (e as any)?.result;
  if (!result) return undefined;

  const xErrors = result.data?.errors;
  if (Array.isArray(xErrors)) {
    const messages = xErrors.map((err: any) => err?.message).filter(Boolean);
    if (messages.length) return messages.join('. ');
  }

  // Core-side validation: { message, errors: { field: [msg, ...] } }
  if (result.errors && !Array.isArray(result.errors)) {
    const messages = Object.values(result.errors as Dictionary<string[]>).flat();
    if (messages.length) return messages.join(' ');
  }

  return result.message;
}

@InheritMutations()
export class TwitterPlatformService
  extends BasePlatformService<ITwitterServiceState>
  implements IPlatformService {
  static initialState: ITwitterServiceState = {
    ...BasePlatformService.initialState,
    settings: { title: '', chatType: ETwitterChatType.Everyone, game: '', gameName: '' },
    broadcastId: '',
    ingest: '',
    gameName: '',
    categories: [],
    accountType: NO_X_ACCOUNT_TYPE,
    goLiveEligible: false,
  };

  readonly capabilities = new Set<TPlatformCapability>([
    'title',
    'description',
    'game',
    'viewerCount',
    'chat',
    'stream-schedule',
    'streamlabels',
  ]);
  readonly multichatFeatures = new Set<TMultichatFeature>([
    'refresh-chat-streaming',
    'chat-streaming',
  ]);
  readonly apiBase = 'https://api.x.com/2';
  readonly domain = 'https://x.com';
  readonly platform = 'twitter';
  readonly displayName = 'X (Twitter)';
  readonly gameImageSize = { width: 30, height: 40 };

  @Inject() private jsonrpcService: JsonrpcService;
  @lazyModule(TwitterUploader) uploader: TwitterUploader;

  authWindowOptions: Electron.BrowserWindowConstructorOptions = {
    width: 600,
    height: 800,
  };

  get authUrl() {
    const host = this.hostsService.streamlabs;
    const query = `_=${Date.now()}&skip_splash=true&external=electron&twitter&force_verify&origin=slobs`;
    return `https://${host}/slobs/login?${query}`;
  }

  get username(): string {
    return this.userService.state.auth?.platforms?.twitter?.username || '';
  }

  async setupStreamShiftStream(goLiveSettings?: IGoLiveSettings) {
    const settings = goLiveSettings?.streamShiftSettings;

    if (settings && !settings.is_live) {
      console.error('Stream Shift Error: X is not live');
      this.postNotification('Stream Shift Error: X is not live');
      return;
    }

    if (settings) {
      this.UPDATE_STREAM_SETTINGS({
        title: settings?.stream_title,
      });

      this.SET_BROADCAST_ID(settings?.broadcast_id ?? '');
    }

    this.setPlatformContext('twitter');
  }

  async beforeGoLive(goLiveSettings: IGoLiveSettings, context: TDisplayType) {
    const isStreamShift =
      goLiveSettings.streamShift && this.streamingService.views.shouldSwitchStreams;

    // Before the test-mode stub, so e2e tests can cover it. A Stream Shift onto X is already live
    // there, so the account has streaming access and isn't checked.
    if (!isStreamShift && !this.state.goLiveEligible) {
      // Going live without the Go Live window skips prepopulate, so the result can be from an
      // earlier attempt. Fetch it again before refusing.
      await this.prepopulateInfo();
      if (!this.state.goLiveEligible) this.throwNotEligible();
    }

    if (Utils.isTestMode()) {
      // TODO: refactor to use the settings object instead of hardcoding values
      // For testing purposes only: the Multistream server rejects a relay target with an empty ingest and stream key
      this.SET_INGEST('rtmps://twitterIngestUrl:443/rtmp');
      this.SET_STREAM_KEY('twitterStreamKey1');
      this.SET_BROADCAST_ID('twitterBroadcast1');
      this.setPlatformContext('twitter');
      return;
    }

    if (isStreamShift) {
      await this.setupStreamShiftStream(goLiveSettings);
      return;
    }

    try {
      const streamInfo = await this.startStream(
        goLiveSettings.platforms.twitter ?? this.state.settings,
      );

      this.SET_STREAM_KEY(streamInfo.key);
      this.SET_BROADCAST_ID(streamInfo.id);
      this.SET_INGEST(streamInfo.rtmp);

      if (!this.streamingService.views.isMultiplatformMode) {
        this.streamSettingsService.setSettings(
          {
            streamType: 'rtmp_custom',
            key: streamInfo.key,
            server: streamInfo.rtmp,
          },
          context,
        );
      }

      this.setPlatformContext('twitter');
    } catch (e: unknown) {
      const result = (e as any)?.result;
      console.log('[X API] error result:', JSON.stringify(result, null, 2));
      console.log('result.data.reason', result?.data?.reason);
      if (result?.data?.reason === 'not_eligible') {
        this.throwNotEligible(
          e,
          $t(
            'X team is looking into the error but the initial feedback we received is that it might be due to revoking streaming access from your account. You may need to reach out to the platform support to see why this could happen',
          ),
        );
      }

      throw e;
    }
  }

  async afterStopStream(): Promise<void> {
    try {
      if (!!this.state.broadcastId && !this.streamingService.views.isSwitchingStream) {
        await this.endStream(this.state.broadcastId);
      }
      this.SET_BROADCAST_ID('');
    } catch (e: unknown) {
      console.error('Error ending X stream: ', e);
      this.postNotification($t('Error ending X stream'));
    }
  }

  // Note, this needs to be here but should never be called, because we
  // currently don't make any calls directly to Twitter
  fetchNewToken(): Promise<void> {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/twitter/refresh`;
    const headers = authorizedHeaders(this.userService.apiToken!);
    const request = new Request(url, { headers });

    return jfetch<{ access_token: string }>(request).then(response =>
      this.userService.updatePlatformToken('twitter', response.access_token),
    );
  }

  /**
   * Request Twitter API and wrap failed response to a unified error model
   */
  async requestTwitter<T = unknown>(reqInfo: IPlatformRequest | string): Promise<T> {
    try {
      return await platformAuthorizedRequest<T>('twitter', reqInfo);
    } catch (e: unknown) {
      console.error(`Failed ${this.displayName} API Request:`, reqInfo);

      const error = e as any;
      let details = error.message;
      if (!details) details = 'connection failed';
      throwStreamError('PLATFORM_REQUEST_FAILED', { ...error, platform: 'twitter' }, details);
    }
  }

  /** Looks up whether the account has X Premium, is verified, or lacks a scope */
  async refreshAccountType() {
    const accountType = await this.uploader.fetchAccountType();
    this.SET_ACCOUNT_TYPE(accountType);
    return accountType;
  }

  async startStream(opts: ITwitterStartStreamOptions) {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/twitter/stream/start`;
    const headers = authorizedHeaders(this.userService.apiToken!);
    const body = new FormData();
    body.append('title', opts.title);
    body.append('chat_option', opts.chatType.toString());
    // Binds this stream to an existing scheduled broadcast. Core then polls X for
    // our ingest and publishes the broadcast once it arrives; nothing else to call.
    if (opts.broadcastId) body.append('broadcast_id', opts.broadcastId);
    if (opts.game) body.append('category', opts.game);
    const request = new Request(url, { headers, method: 'POST', body });

    // Note: unlike the /scheduled endpoints, this response is not wrapped in the
    // { success, message, data } envelope.
    return jfetch<ITwitterStartStreamResponse>(request);
  }

  /**
   * Request one of the enveloped X endpoints on core and unwrap `data`
   */
  private async requestScheduled<T>(path: string, init?: RequestInit): Promise<T> {
    const host = this.hostsService.streamlabs;
    const headers = authorizedHeaders(this.userService.apiToken!);
    if (init?.body) headers.append('Content-Type', 'application/json');
    const url = `https://${host}/api/v5/slobs/twitter/scheduled${path}`;
    const response = await jfetch<ITwitterCoreResponse<T>>(new Request(url, { headers, ...init }));

    return response.data;
  }

  /**
   * Create a scheduled broadcast. Implements the `stream-schedule` capability.
   */
  async scheduleStream(
    startTime: number,
    options: ITwitterStartStreamOptions,
  ): Promise<ITwitterScheduledBroadcast> {
    const endTime = startTime + (options.durationMs ?? TWITTER_DEFAULT_DURATION_MS);

    return this.requestScheduled<ITwitterScheduledBroadcast>('', {
      method: 'POST',
      body: JSON.stringify({
        scheduled_start_ms: String(startTime),
        scheduled_end_ms: String(endTime),
        title: options.title,
        description: options.description,
        manual_publish: options.manualPublish ?? true,
      }),
    });
  }

  /**
   * All upcoming scheduled broadcasts.
   *
   * Note this only ever returns broadcasts that haven't started — a broadcast
   * disappears from the list the moment it goes live, and never comes back.
   */
  async fetchScheduledBroadcasts(): Promise<ITwitterScheduledBroadcast[]> {
    const broadcasts: ITwitterScheduledBroadcast[] = [];
    let token = '';

    // `next_token` is non-null even on the last page that has results, so we page
    // until a page comes back empty rather than until the token is null.
    for (let page = 0; page < 10; page++) {
      const query = `?max_results=100${token ? `&pagination_token=${token}` : ''}`;
      const data = await this.requestScheduled<{
        broadcasts: ITwitterScheduledBroadcast[];
        next_token: string | null;
      }>(query);

      if (!data.broadcasts?.length) break;
      broadcasts.push(...data.broadcasts);
      if (!data.next_token) break;
      token = data.next_token;
    }

    return broadcasts;
  }

  /**
   * Partial updates are fine here — core handles X's full-replacement rule
   */
  async updateScheduledBroadcast(
    broadcastId: string,
    options: Partial<ITwitterStartStreamOptions>,
  ): Promise<ITwitterScheduledBroadcast> {
    const body: Dictionary<unknown> = {};
    if (options.title !== undefined) body.title = options.title;
    if (options.description !== undefined) body.description = options.description;
    if (options.manualPublish !== undefined) body.manual_publish = options.manualPublish;
    if (options.scheduledStartTime !== undefined) {
      const duration = options.durationMs ?? TWITTER_DEFAULT_DURATION_MS;
      body.scheduled_start_ms = String(options.scheduledStartTime);
      body.scheduled_end_ms = String(options.scheduledStartTime + duration);
    }

    return this.requestScheduled<ITwitterScheduledBroadcast>(`/${broadcastId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  /**
   * Note core answers this with success even when the broadcast doesn't exist,
   * so a resolved promise doesn't prove anything was actually removed.
   */
  async removeScheduledBroadcast(broadcastId: string): Promise<void> {
    await this.requestScheduled<{ success: boolean }>(`/${broadcastId}`, { method: 'DELETE' });
  }

  async endStream(id: string) {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/twitter/stream/${id}/end`;
    const headers = authorizedHeaders(this.userService.apiToken!);
    const request = new Request(url, { headers, method: 'POST' });

    return jfetch<{}>(request);
  }

  /**
   * Fetch the current viewer count for the live stream
   * @remarks - The viewer count for X is the total number of viewers that
   * ever watched, not the number of viewers currently watching. This means
   * that if a viewer leaves they will still be counted, and if a viewer leaves
   * and comes back they will be counted again.
   * @returns - number of viewers
   */
  async fetchViewerCount(): Promise<number> {
    if (!this.state.broadcastId) return 0;

    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/twitter/stream/${this.state.broadcastId}/info`;
    const headers = authorizedHeaders(this.userService.apiToken!);
    const request = new Request(url, { headers });

    const result = await jfetch<{ viewers: string }>(request);

    return parseInt(result.viewers, 10);
  }

  /**
   * prepopulate channel info and save it to the store
   */
  async prepopulateInfo(): Promise<void> {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/twitter/info`;
    const headers = authorizedHeaders(this.userService.apiToken!);

    // Going live on X never depended on this call, so only a re-merge request blocks it
    const info: ITwitterInfoResponse | undefined = await jfetch<ITwitterInfoResponse>(
      new Request(url, { headers }),
    ).catch(e => {
      console.error('Error fetching X info: ', e);
      return undefined;
    });

    if (info?.reauth_required) {
      throwStreamError('X_SCOPE_OUTDATED', { platform: 'twitter' });
    }

    // Check for null user fields, which indicate missing data from the backend.
    const missingUserFields = this.validateRequired(X_REQUIRED_USER_FIELDS, info?.user);
    if (missingUserFields.length) {
      console.error('[X] `twitter/info` is missing user data: ', missingUserFields.join(', '));
    }

    // Checked in beforeGoLive, so a multistream can bypass X. Without a follower count,
    // leave the decision to stream/start.
    const followers = info?.user?.public_metrics?.followers_count;
    const isEligible =
      followers === undefined ||
      followers >= X_GO_LIVE_MIN_FOLLOWERS ||
      !NON_PREMIUM_SUBSCRIPTION_TYPES.includes(info?.user?.subscription_type ?? '');

    this.SET_GO_LIVE_ELIGIBLE(isEligible);

    // The default list shown while the category field is empty. Searching fetches the rest.
    if (!this.state.categories.length && info?.categories) {
      this.SET_CATEGORIES(info.categories.map(c => ({ id: String(c.id), name: c.name })));
    }

    this.SET_PREPOPULATED(true);
  }

  /**
   * Search X's categories. An empty search returns the default list fetched in
   * `prepopulateInfo`, with the selected category first so its name still renders
   * when it came from an earlier search.
   */
  async searchGames(searchString: string): Promise<IGame[]> {
    if (!searchString) {
      const { game, gameName } = this.state.settings;
      const defaults = this.state.categories.filter(c => c.id !== game);
      return game ? [{ id: game, name: gameName || game }, ...defaults] : defaults;
    }

    const host = this.hostsService.streamlabs;
    const params = new URLSearchParams({ category: searchString });
    const url = `https://${host}/api/v5/slobs/twitter/info?${params.toString()}`;
    const headers = authorizedHeaders(this.userService.apiToken!);

    return jfetch<ITwitterInfoResponse>(new Request(url, { headers }))
      .then(res => (res?.categories ?? []).map(c => ({ id: String(c.id), name: c.name })))
      .catch((e: unknown) => {
        console.error('Error searching X categories: ', e);
        return [] as IGame[];
      });
  }

  async fetchGame(id: string): Promise<IGame> {
    const defaultGame: IGame = { id: '', name: '', image: '' };
    return this.state.categories.find(c => c.id === id) ?? defaultGame;
  }

  setGameInfo({ gameId, gameName }: { gameId: string; gameName: string }) {
    this.UPDATE_STREAM_SETTINGS({ game: gameId, gameName });
    this.SET_GAME_NAME(gameName);
  }

  /**
   * Edit the live broadcast. X answers 422 when we aren't live.
   *
   * `category` is always sent, like Kick's. An empty one clears the category on X, which
   * is what the form shows: the selected `game` persists in the settings after going live.
   */
  async putChannelInfo(settings: ITwitterStartStreamOptions): Promise<void> {
    const host = this.hostsService.streamlabs;
    const url = `https://${host}/api/v5/slobs/twitter/info`;
    const headers = authorizedHeaders(this.userService.apiToken!);
    headers.append('Content-Type', 'application/json');

    const body = {
      title: settings.title,
      chat_option: settings.chatType,
      category: settings.game ?? '',
    };

    try {
      await jfetch(new Request(url, { headers, method: 'PUT', body: JSON.stringify(body) }));
    } catch (e: unknown) {
      throwStreamError(
        'PLATFORM_REQUEST_FAILED',
        { ...(e as any), platform: 'twitter' },
        extractTwitterErrorMessage(e),
      );
    }

    this.UPDATE_STREAM_SETTINGS({ ...settings, gameName: this.state.settings.gameName });
  }

  getHeaders(req: IPlatformRequest, useToken: boolean | string = false) {
    const token =
      typeof useToken === 'string'
        ? useToken
        : useToken && this.userService.state.auth?.platforms?.twitter?.token;
    return {
      ...(typeof req.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  get multichatEnabled(): boolean {
    return true;
  }

  get streamPageUrl() {
    const username = this.userService.state.auth?.platforms?.twitter?.username;
    if (!username) return '';
    return `${this.domain}/${username}`;
  }

  get chatUrl() {
    const username = this.userService.state.auth?.platforms?.twitter?.username;
    if (!username) return '';
    return `${this.domain}/${username}/chat`;
  }

  getPostUrl(id: string) {
    return `${this.domain}/i/status/${id}`;
  }

  @mutation()
  SET_BROADCAST_ID(id: string) {
    this.state.broadcastId = id;
  }

  @mutation()
  SET_INGEST(ingest: string) {
    this.state.ingest = ingest;
  }

  @mutation()
  SET_CATEGORIES(categories: ITwitterCategory[]) {
    this.state.categories = categories;
  }

  @mutation()
  SET_GAME_NAME(gameName: string) {
    this.state.gameName = gameName;
    this.state.settings = { ...this.state.settings, gameName };
  }

  @mutation()
  SET_ACCOUNT_TYPE(accountType: IXAccountType) {
    this.state.accountType = accountType;
  }

  /** Warn that the X account can't go live, with a link to X's help, and throw */
  private throwNotEligible(e?: unknown, message?: string): never {
    const error = createStreamError('X_ACCOUNT_NOT_ELIGIBLE', {
      ...(e as any),
      platform: 'twitter',
      reason: 'not_eligible',
    });

    this.postNotification(
      message ?? error.message,
      ENotificationType.WARNING,
      this.jsonrpcService.createRequest(Service.getResourceId(this), 'openStreamIneligibleHelp'),
    );
    throw error;
  }

  @mutation()
  SET_GO_LIVE_ELIGIBLE(eligible: boolean) {
    this.state.goLiveEligible = eligible;
  }

  openStreamIneligibleHelp() {
    const url = `${this.domain}/Live/status/1812291533162590577`;
    return remote.shell.openExternal(url);
  }
}
