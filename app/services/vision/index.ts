import * as remote from '@electron/remote';
import {
  AutomationsService,
  HostsService,
  SourcesService,
  UserService,
  WidgetsService,
} from 'app-services';
import _ from 'lodash';
import pMemoize from 'p-memoize';
import path from 'path';
import { ObjectSchema } from 'realm';
import { Subject } from 'rxjs';
import { InitAfter, Inject, Service } from 'services';
import { $t } from 'services/i18n';
import { ENotificationType, NotificationsService } from 'services/notifications';
import { RealmObject } from 'services/realm';
import { ISource } from 'services/sources';
import { GAME_NAMES } from 'services/stream-avatar/engine/conditions';
import { WidgetType } from 'services/widgets';
import { authorizedHeaders, jfetch } from 'util/requests';
import uuid from 'uuid/v4';
import { isVisionSupported } from './supported';
import { VisionRunner, VisionRunnerStartOptions } from './vision-runner';
import { VisionUpdater } from './vision-updater';

export class VisionProcess extends RealmObject {
  game: string;
  pid: number;
  executable_name: string;
  type: string;
  title: string;
  autostart: boolean;

  static schema: ObjectSchema = {
    name: 'VisionProcess',
    properties: {
      game: 'string',
      pid: 'int',
      executable_name: 'string',
      type: 'string',
      title: 'string',
      autostart: 'bool',
    },
  };
}

VisionProcess.register();

export class VisionEnabledState extends RealmObject {
  isEnabled: boolean;
  // Whether adding a reactive overlay / Game Pulse widget may auto-enable Vision.
  // Stored as "skipEnable" so rows migrated from older versions keep the enabled-by-default behavior.
  skipEnableForReactiveOverlays: boolean;
  skipEnableForGamePulse: boolean;

  static schema: ObjectSchema = {
    name: 'VisionEnabledState',
    properties: {
      isEnabled: { type: 'bool', default: false },
      skipEnableForReactiveOverlays: { type: 'bool', default: false },
      skipEnableForGamePulse: { type: 'bool', default: false },
    },
  };
}

VisionEnabledState.register({ persist: true });

export class VisionState extends RealmObject {
  installedVersion: string;
  percentDownloaded: number;
  isCurrentlyUpdating: boolean;
  isInstalling: boolean;
  isStarting: boolean;
  isRunning: boolean;
  pid: number;
  port: number;
  needsUpdate: boolean;
  hasFailedToUpdate: boolean;
  selectedProcessId: number;
  availableProcesses: VisionProcess[];
  availableGames: Dictionary<string>;
  selectedGame: string;

  static schema: ObjectSchema = {
    name: 'VisionState',
    properties: {
      installedVersion: { type: 'string', default: '' },
      percentDownloaded: { type: 'double', default: 0 },
      isCurrentlyUpdating: { type: 'bool', default: false },
      isRunning: { type: 'bool', default: false },
      isInstalling: { type: 'bool', default: false },
      isStarting: { type: 'bool', default: false },
      pid: { type: 'int', default: 0 },
      port: { type: 'int', default: 0 },
      needsUpdate: { type: 'bool', default: false },
      hasFailedToUpdate: { type: 'bool', default: false },
      selectedProcessId: { type: 'int', optional: true },
      availableProcesses: { type: 'list', objectType: 'VisionProcess', default: [] },
      selectedGame: { type: 'string', default: 'fortnite' },
      availableGames: {
        type: 'dictionary',
        objectType: 'string',
        // Sourced from the condition registry so it can never drift behind the
        // set of games automations actually support.
        default: GAME_NAMES,
      },
    },
  };
}

VisionState.register();

@InitAfter('UserService')
export class VisionService extends Service {
  private visionRunner = new VisionRunner();
  private visionUpdater = new VisionUpdater(
    path.join(remote.app.getPath('userData'), '..', 'streamlabs-vision'),
  );
  private eventSource: EventSource;

  public sourceStateKeyInterest: Map<string, Set<string>> = new Map();

  onState = new Subject<
    Pick<VisionEnabledState, 'isEnabled'> &
      Pick<VisionState, 'isRunning' | 'isStarting' | 'isInstalling'>
  >();
  onGame = new Subject<
    { activeProcess: VisionProcess } & Pick<VisionState, 'selectedGame' | 'availableProcesses'>
  >();
  @Inject() userService: UserService;
  @Inject() hostsService: HostsService;

  // Install hook services
  @Inject() sourcesService: SourcesService;
  @Inject() widgetsService: WidgetsService;
  @Inject() automationsService: AutomationsService;
  @Inject() notificationsService: NotificationsService;

  enabledState = VisionEnabledState.inject();
  state = VisionState.inject();

  isSupportedForOs() {
    return isVisionSupported();
  }

  init() {
    if (!this.isSupportedForOs()) return;

    // VisionState isn't persisted, so seed the installed version from disk.
    void this.visionUpdater
      .getInstalledVersion()
      .then(installedVersion => this.writeState({ installedVersion }));

    // Hook widget/overlay services to check for vision-dependent installs.
    // TODO @widgets-refactor: Remove IWidgetConfig cast.
    this.widgetsService.widgetCreated.subscribe(({ type }) => this.onWidgetCreated(type));
    this.sourcesService.sourceCreated.subscribe(({ source }) => this.onSourceCreated(source));
    this.automationsService.automationCreated.subscribe(() => this.onAutomationCreated());

    const runnerHandle = this.visionRunner.on('exit', () => {
      this.writeEnabledState(false);
      this.writeState({ pid: 0, port: 0, isRunning: false });
    });

    window.addEventListener('beforeunload', () => {
      runnerHandle();
      return this.stop();
    });

    this.userService.userLogin.subscribe(() => {
      if (this.enabledState.isEnabled) {
        void this.ensureRunning();
      }
    });

    this.userService.userLogout.subscribe(() => {
      this.log('Vision is not supported for logged-out users, stopping.');
      void this.stop();
    });

    if (this.userService.isLoggedIn && this.enabledState.isEnabled) {
      void this.ensureRunning();
    }
  }

  async setIsEnabled(isEnabled?: boolean) {
    const newIsEnabled = isEnabled !== false;
    if (this.enabledState.isEnabled === newIsEnabled) return;

    this.writeEnabledState(newIsEnabled);

    if (newIsEnabled) {
      await this.ensureRunning();
    } else {
      await this.stop();
    }
  }

  async uninstall() {
    if (this.state.isInstalling) {
      this.log('Cannot uninstall while an install is in progress.');
      return;
    }
    this.writeEnabledState(false);

    await this.stop();
    await this.visionUpdater.uninstall();
    this.writeState({
      pid: 0,
      port: 0,
      isRunning: false,
      installedVersion: '',
      needsUpdate: false,
    });
  }

  private ensureUpdated = pMemoize(
    async ({ startAfterUpdate = true }: { startAfterUpdate?: boolean } = {}) => {
      this.log('ensureUpdated()');

      this.writeState({ hasFailedToUpdate: false });

      const { needsUpdate, latestManifest } = await this.visionUpdater.checkNeedsUpdate();

      if (needsUpdate) {
        this.writeState({ isInstalling: true, isCurrentlyUpdating: true });
        await this.visionRunner.stop();

        try {
          await this.visionUpdater.downloadAndInstall(latestManifest, progress => {
            this.writeState({ percentDownloaded: progress.percent });
          });

          this.writeState({
            installedVersion: latestManifest?.version || '',
            needsUpdate: false,
            isCurrentlyUpdating: false,
            isInstalling: false,
            percentDownloaded: 0,
          });

          if (startAfterUpdate) {
            return this.ensureRunning();
          }
        } catch (err: unknown) {
          this.writeState({
            needsUpdate: true,
            hasFailedToUpdate: true,
            isCurrentlyUpdating: false,
            isInstalling: false,
            percentDownloaded: 0,
          });

          this.log('Error during downloadAndInstall: ', err);
        }
      }
    },
    { cache: false },
  );

  ensureRunning = pMemoize(
    async ({ debugMode = false }: VisionRunnerStartOptions = {}) => {
      if (!this.isSupportedForOs()) {
        this.log('Vision is not supported for this platform at this time.');
        return;
      }

      if (!this.userService.isLoggedIn) {
        this.log('Vision is not supported for logged-out users.');
        return;
      }

      const { isEnabled } = this.enabledState;

      this.log('ensureRunning(): ' + JSON.stringify({ isEnabled, debugMode }));
      if (!isEnabled) return;

      this.writeState({ isStarting: true });

      try {
        const {
          needsUpdate,
          installedManifest,
          latestManifest,
        } = await this.visionUpdater.checkNeedsUpdate();

        // Disabled (or uninstalled) while we were checking; don't resurrect it.
        if (!this.enabledState.isEnabled) return;

        this.writeState({
          needsUpdate,
          installedVersion: installedManifest?.version ?? '',
        });

        if (needsUpdate) {
          this.log(
            installedManifest
              ? `vision needs update: ${installedManifest.version} -> ${latestManifest.version}`
              : 'vision not installed, installing...',
          );
          await this.ensureUpdated({ startAfterUpdate: false });

          if (this.state.hasFailedToUpdate) {
            this.writeEnabledState(false);
            return { started: false, reason: 'needs-update' as const };
          }
        }

        // Disabled (or uninstalled) while we were checking; don't start it.
        if (!this.enabledState.isEnabled) return;

        const { pid, port } = await this.visionRunner.ensureStarted({ debugMode });
        this.writeState({ pid, port, isRunning: true });
        this.subscribeToEvents(port);
        await this.requestAvailableProcesses();
        await this.requestActiveProcess();

        return { started: true as const, pid, port };
      } finally {
        // once we're done, we're no longer starting up
        this.writeState({ isStarting: false });
      }
    },
    { cache: false },
  );

  private subscribeToEvents(port: number) {
    this.log('subscribeToEvents()');

    this.eventSource?.close();

    const eventSource = new EventSource(`http://localhost:${port}/events`);

    this.eventSource = eventSource;

    eventSource.onopen = () => this.log('EventSource opened');

    // EventSource auto-reconnects; we just log
    eventSource.onerror = e => this.log('EventSource error:', e, 'state=', eventSource.readyState);

    eventSource.onmessage = e => {
      this.log('EventSource message', e.data);

      try {
        const parsed = JSON.parse(e.data);

        if (
          Array.isArray(parsed.events) &&
          parsed.events.some((x: any) => x.name === 'game_process_detected')
        ) {
          return;
        }

        parsed.vision_event_id = uuid();

        // todo: queue these incase of network failure?
        void this.forwardEventToApi(parsed);
      } catch (err: unknown) {
        this.log('Bad event', err);
      }
    };
  }

  private notifyOfStateChange() {
    this.onState.next({
      isEnabled: this.enabledState.isEnabled,
      isRunning: this.state.isRunning,
      isStarting: this.state.isStarting,
      isInstalling: this.state.isInstalling,
    });

    try {
      const active = this.state.availableProcesses.find(
        p => p.pid === this.state.selectedProcessId,
      );
      const activeJson = JSON.stringify(active);
      const availableJson = JSON.stringify(this.state.availableProcesses || []);

      this.onGame.next({
        activeProcess: JSON.parse(activeJson ?? 'null'),
        selectedGame: this.state.selectedGame,
        availableProcesses: JSON.parse(availableJson),
      });
    } catch (err: unknown) {
      console.error('Error notifying of state change', err);
    }
  }

  private async stop() {
    this.closeEventSource();
    await this.visionRunner.stop();
  }

  private log(...args: any[]) {
    console.log('[VisionService]', ...args);
  }

  private closeEventSource() {
    try {
      this.eventSource?.close();
    } catch {
      /* ignore */
    }

    this.eventSource = undefined;
  }

  private async forwardEventToApi(payload: unknown) {
    return await this.authPostWithTimeout(
      `https://${this.hostsService.streamlabs}/api/v5/vision/desktop/event`,
      payload,
      8_000,
    );
  }

  private async authPostWithTimeout(url: string, payload: unknown, timeoutMs = 8_000) {
    const headers = authorizedHeaders(
      this.userService.apiToken,
      new Headers({ 'Content-Type': 'application/json' }),
    );

    const controller = new AbortController();
    const { signal } = controller;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await jfetch(url, { headers, method: 'POST', body: JSON.stringify(payload), signal });
    } finally {
      clearTimeout(timeout);
    }
  }

  setFeatureSettings(
    patch: Partial<
      Pick<VisionEnabledState, 'skipEnableForReactiveOverlays' | 'skipEnableForGamePulse'>
    >,
  ) {
    this.enabledState.db.write(() => Object.assign(this.enabledState, patch));
  }

  private writeEnabledState(isEnabled: VisionEnabledState['isEnabled']) {
    this.enabledState.db.write(() => Object.assign(this.enabledState, { isEnabled }));
    this.notifyOfStateChange();
  }

  private writeState(patch: Partial<VisionState>) {
    this.state.db.write(() => Object.assign(this.state, patch));
    this.notifyOfStateChange();
  }

  private onSourceCreated(source: ISource) {
    if (this.state.isRunning) return;

    // Smart browser sources are munged to type: 'browser_source' by OBS.
    // Check the manager type instead.
    if (source.propertiesManagerType !== 'smartBrowserSource') return;

    if (this.enabledState.skipEnableForReactiveOverlays) {
      console.log('Reactive overlay added while setting disabled, notifying');
      this.notifyReinstall($t('Reinstall Vision in order to use your new reactive overlay'));
      return;
    }

    console.log('Reactive overlay added, enabling vision service');
    this.setIsEnabled(true);
  }

  private onWidgetCreated(type: WidgetType) {
    if (this.state.isRunning) return;
    if (type !== WidgetType.GamePulseWidget) return;

    if (this.enabledState.skipEnableForGamePulse) {
      console.log('Game Pulse widget added while setting disabled, notifying');
      this.notifyReinstall($t('Reinstall Vision in order to use your new Game Pulse widget'));
      return;
    }

    console.log('Game Pulse widget added, enabling vision service');
    this.setIsEnabled(true);
  }

  private notifyReinstall(message: string) {
    this.notificationsService.push({
      type: ENotificationType.INFO,
      lifeTime: 8000,
      showTime: false,
      message,
    });
  }

  private onAutomationCreated() {
    if (this.state.isRunning || !this.automationsService.settings.isEnabled) return;

    console.log('Automation created, enabling vision service');
    this.setIsEnabled(true);
  }

  requestFrame() {
    const url = `http://localhost:${this.state.port}/query/vision_frame`;
    const headers = new Headers({ 'Content-Type': 'application/json' });

    return jfetch(url, { headers, method: 'GET' });
  }

  async requestActiveProcess() {
    const url = `http://localhost:${this.state.port}/processes/active`;
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const response: VisionProcess | undefined = await jfetch(url, { headers, method: 'GET' });

    if (response?.pid !== undefined) {
      this.writeState({ selectedProcessId: response.pid });
    }

    return response;
  }

  async requestAvailableProcesses() {
    const url = `http://localhost:${this.state.port}/processes`;
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const response = await jfetch<VisionProcess[]>(url, { headers, method: 'GET' });

    if (response) {
      this.writeState({ availableProcesses: _.sortBy(response, 'title') });
    }

    return response;
  }

  async activateProcess(pid: number, gameHint: string = 'fortnite') {
    const url = `http://localhost:${this.state.port}/processes/${pid}/activate?game_hint=${gameHint}`;
    const headers = new Headers({ 'Content-Type': 'application/json' });

    const activeProcess = this.state.availableProcesses.find(p => p.pid === pid);
    this.log('Activating process', pid, 'with game hint', gameHint, 'process=', activeProcess);
    if (activeProcess.type === 'capture_device' || activeProcess.executable_name === 'vlc.exe') {
      this.writeState({ selectedProcessId: pid, selectedGame: gameHint });
    } else {
      this.writeState({ selectedProcessId: pid });
    }

    return jfetch(url, { headers, method: 'POST' });
  }

  async resetState() {
    const url = `http://localhost:${this.state.port}/reset_state`;
    const headers = new Headers({ 'Content-Type': 'application/json' });

    return jfetch(url, { headers, method: 'POST' });
  }

  async testEvent(type: string, game: string = 'fortnite') {
    return await this.authPostWithTimeout(
      `https://${this.hostsService.streamlabs}/api/v5/vision/desktop/test-event`,
      {
        game,
        events: [{ name: type }],
      },
      8_000,
    );
  }
}
