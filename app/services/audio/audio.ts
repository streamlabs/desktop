import Vue from 'vue';
import omit from 'lodash/omit';
import { Observable, Subject, Subscription } from 'rxjs';
import { mutation, StatefulService, ServiceHelper, InitAfter, Inject } from 'services';
import { SourcesService, ISource, Source } from 'services/sources';
import { ScenesService } from 'services/scenes';
import * as obs from '../../../obs-api';
import Utils from 'services/utils';
import { WindowsService } from 'services/windows';
import { IAudioSource, IAudioSourceApi, IAudioSourcesState, IFader, IVolmeter } from './audio-api';
import { EDeviceType, HardwareService, IDevice } from 'services/hardware';
import { $t } from 'services/i18n';
import { ipcMain, ipcRenderer } from 'electron';
import { ViewHandler } from 'services/core';

export const monitoringOnlyDisabled = obs.EMonitoringType.MonitoringOnlyDisabled;

export function restoreMonitoringType(type: obs.EMonitoringType, monitoringEnabled?: boolean) {
  return type === obs.EMonitoringType.MonitoringOnly && monitoringEnabled === false
    ? monitoringOnlyDisabled
    : type;
}

function hasMonitoringToggle(input: obs.IInput) {
  return typeof input.setMonitoringEnabled === 'function';
}

/**
 * Max volmeter updates per second that are forwarded to a UI window for one source.
 * OBS calls back far more often, but the mixer paints at most this often (see GLVolmeters).
 */
const VOLMETER_SEND_HZ = 15;

export enum E_AUDIO_CHANNELS {
  OUTPUT_1 = 1,
  OUTPUT_2 = 2,
  INPUT_1 = 3,
  INPUT_2 = 4,
  INPUT_3 = 5,
}

interface IAudioSourceData {
  fader?: obs.IFader;
  volmeter?: obs.IVolmeter;
  stream?: Observable<IVolmeter>;
  isControlledViaObs?: boolean;
}

interface IVolmeterMessageChannel {
  id: string;
  port: MessagePort;
}

interface IObsVolmeterCallbackInfo {
  sourceName: string;
  magnitude: number[];
  peak: number[];
  inputPeak: number[];
}

class AudioViews extends ViewHandler<IAudioSourcesState> {
  get sourcesForCurrentScene(): AudioSource[] {
    return this.getSourcesForScene(this.getServiceViews(ScenesService).activeSceneId);
  }

  getSourcesForScene(sceneId: string): AudioSource[] {
    const scene = this.getServiceViews(ScenesService).getScene(sceneId);
    const sceneSources = scene
      ? scene.getNestedSources({ excludeScenes: true }).filter(sceneItem => sceneItem.audio)
      : [];

    const globalSources = this.getServiceViews(SourcesService)
      .getSources()
      .filter(source => source.channel !== void 0);
    return globalSources
      .concat(sceneSources)
      .map((sceneSource: ISource) => this.getSource(sceneSource.sourceId))
      .filter(item => item);
  }

  getSource(sourceId: string): AudioSource {
    return this.state.audioSources[sourceId] ? new AudioSource(sourceId) : void 0;
  }

  getSources(): AudioSource[] {
    return Object.keys(this.state.audioSources).map(sourceId => this.getSource(sourceId));
  }
}

export enum AudioNotificationType {
  YouAreMuted,
  NoSignalFromAudioInput,
}

@InitAfter('SourcesService')
export class AudioService extends StatefulService<IAudioSourcesState> {
  static initialState: IAudioSourcesState = {
    audioSources: {},
  };

  audioSourceUpdated = new Subject<IAudioSource>();
  audioNotificationUpdated = new Subject<AudioNotificationType>();

  sourceData: Dictionary<IAudioSourceData> = {};

  @Inject() private sourcesService: SourcesService;
  @Inject() private windowsService: WindowsService;
  @Inject() private hardwareService: HardwareService;

  get views() {
    return new AudioViews(this.state);
  }

  protected init() {
    obs.NodeObs.RegisterVolmeterCallback((objs: IObsVolmeterCallbackInfo[]) =>
      this.handleVolmeterCallback(objs),
    );

    this.sourcesService.sourceAdded.subscribe(sourceModel => {
      const source = this.sourcesService.views.getSource(sourceModel.sourceId);
      if (!source.audio) return;
      this.createAudioSource(source);
    });

    this.sourcesService.sourceUpdated.subscribe(source => {
      const audioSource = this.views.getSource(source.sourceId);
      const obsSource = this.sourcesService.views.getSource(source.sourceId);
      const formData = obsSource
        .getPropertiesFormData()
        .find(data => data.name === 'reroute_audio');
      if (formData) {
        const isControlledViaObs = !!formData.value;

        if (
          audioSource &&
          !audioSource.isControlledViaObs && //  only run when the checkbox is changing from off to on
          isControlledViaObs &&
          audioSource.monitoringType === obs.EMonitoringType.MonitoringOnly
        ) {
          // When the option "Control audio via Streamlabs Desktop" is unchecked, the browser engine plays directly to
          // the system audio device (Desktop Audio). The monitoring setting is just a saved state in this case.
          // When it is checked, monitoring behaves like other sources and we need to make sure that it is reset
          // to conform to the OBS default behavior. Users can opt back into monitoring afterward.
          this.setSettings(source.sourceId, { monitoringType: obs.EMonitoringType.None });
        }

        this.UPDATE_AUDIO_SOURCE(source.sourceId, {
          isControlledViaObs,
        });
      }

      if (!audioSource && source.audio) {
        this.createAudioSource(this.sourcesService.views.getSource(source.sourceId));
      }

      if (audioSource && !source.audio) {
        this.removeAudioSource(source.sourceId);
      }
    });

    this.sourcesService.sourceRemoved.subscribe(source => {
      if (source.audio) this.removeAudioSource(source.sourceId);
    });
  }

  static timeSpecToMs(timeSpec: obs.ITimeSpec): number {
    return timeSpec.sec * 1000 + Math.floor(timeSpec.nsec / 1000000);
  }

  static msToTimeSpec(ms: number): obs.ITimeSpec {
    return { sec: Math.trunc(ms / 1000), nsec: Math.trunc(ms % 1000) * 1000000 };
  }

  volmeterSubscriptions: Dictionary<number[]> = {};

  /**
   * Maps source ids to arrays of message channels
   */
  volmeterMessageChannels: Dictionary<IVolmeterMessageChannel[]> = {};

  async subscribeVolmeter(sourceId: string) {
    const channels = this.volmeterMessageChannels[sourceId] ?? [];
    const channelId: string = await ipcRenderer.invoke('create-message-channel');

    ipcRenderer.once(`port-${channelId}`, e => {
      channels.push({
        id: channelId,
        port: e.ports[0],
      });
    });

    ipcRenderer.send('request-message-channel-in', channelId);

    this.volmeterMessageChannels[sourceId] = channels;

    return channelId;
  }

  unsubscribeVolmeter(sourceId: string, channelId: string) {
    const channel = this.volmeterMessageChannels[sourceId]?.find(c => c.id === channelId);
    if (!channel) return;

    const remaining = this.volmeterMessageChannels[sourceId].filter(c => c.id !== channelId);
    this.volmeterMessageChannels[sourceId] = remaining;

    if (!remaining.length) {
      // Nobody is looking at this source anymore: don't keep stale peaks for the next subscriber
      delete this.volmeterPending[sourceId];
    }

    channel.port.close();
  }

  unhideAllSourcesForCurrentScene() {
    this.views.sourcesForCurrentScene.forEach(source => {
      source.setHidden(false);
    });
  }

  fetchFaderDetails(sourceId: string): IFader {
    const source = this.sourcesService.views.getSource(sourceId);
    const obsFader = this.sourceData[source.sourceId].fader;
    const deflection = Math.round(obsFader.deflection * 100) / 100.0;

    return {
      deflection,
      db: obsFader.db || 0,
      mul: obsFader.mul,
    };
  }

  generateAudioSourceData(sourceId: string): IAudioSource {
    const source = this.sourcesService.views.getSource(sourceId);
    const obsSource = source.getObsInput();

    const fader = this.fetchFaderDetails(sourceId);
    const isControlledViaObs =
      obsSource.settings?.reroute_audio == null ? true : obsSource.settings?.reroute_audio;

    return {
      fader,
      isControlledViaObs,
      sourceId: source.sourceId,
      audioMixers: obsSource.audioMixers,
      monitoringType: obsSource.monitoringType,
      forceMono: !!(obsSource.flags & obs.ESourceFlags.ForceMono),
      syncOffset: AudioService.timeSpecToMs(obsSource.syncOffset),
      muted: obsSource.muted,
      mixerHidden: false,
    };
  }

  get devices(): IDevice[] {
    return this.hardwareService.devices.filter(device =>
      [EDeviceType.audioOutput, EDeviceType.audioInput].includes(device.type),
    );
  }

  showAdvancedSettings(sourceId?: string) {
    this.windowsService.showWindow({
      componentName: 'AdvancedAudio',
      title: $t('Advanced Audio Settings'),
      size: {
        width: 915,
        height: 600,
      },
      queryParams: { sourceId },
    });
  }

  setSimpleTracks(includeVodTrack = false) {
    this.views.getSources().forEach(audioSource =>
      this.setSettings(audioSource.sourceId, {
        // Initialize the VOD mix from the live mix when it is first enabled.
        // Retain other authored track flags, including Advanced track 6.
        audioMixers: includeVodTrack
          ? audioSource.audioMixers | ((audioSource.audioMixers & 1) << 1)
          : 1,
      }),
    );
  }

  setSettings(sourceId: string, patch: Partial<IAudioSource>) {
    const obsInput = this.sourcesService.views.getSource(sourceId).getObsInput();

    // Fader is ignored by this method.  Use setFader instead
    const newPatch = omit(patch, 'fader');

    Object.keys(newPatch).forEach((name: keyof typeof newPatch) => {
      const value = newPatch[name];
      if (value === void 0) return;

      if (name === 'syncOffset') {
        obsInput.syncOffset = AudioService.msToTimeSpec(value as typeof newPatch['syncOffset']);
      } else if (name === 'forceMono') {
        if (this.views.getSource(sourceId).forceMono !== value) {
          value
            ? (obsInput.flags = obsInput.flags | obs.ESourceFlags.ForceMono)
            : (obsInput.flags -= obs.ESourceFlags.ForceMono);
        }
      } else if (name === 'muted') {
        this.sourcesService.setMuted(sourceId, value as typeof newPatch['muted']);
      } else if (name === 'monitoringType' && value === monitoringOnlyDisabled) {
        obsInput.monitoringType = hasMonitoringToggle(obsInput)
          ? monitoringOnlyDisabled
          : obs.EMonitoringType.MonitoringOnly;
        newPatch.monitoringType = obsInput.monitoringType;
      } else {
        // TODO: index
        // @ts-ignore
        obsInput[name] = value;
      }
    });

    this.UPDATE_AUDIO_SOURCE(sourceId, newPatch);
    this.audioSourceUpdated.next(this.state.audioSources[sourceId]);
  }

  static setMonitoringEnabled(sourceId: string, enabled: boolean) {
    const audio = AudioService.instance;
    const source = audio.views.getSource(sourceId);
    if (!source) return;
    const input = source.source.getObsInput();
    if (hasMonitoringToggle(input)) {
      const monitoringType = input.setMonitoringEnabled(enabled);
      if (monitoringType !== source.monitoringType) {
        audio.UPDATE_AUDIO_SOURCE(sourceId, { monitoringType });
        audio.audioSourceUpdated.next(audio.state.audioSources[sourceId]);
      }
      return;
    }
    const previous = input.monitoringType;
    if (
      previous === obs.EMonitoringType.None ||
      previous === obs.EMonitoringType.MonitoringAndOutput
    ) {
      const monitoringType = enabled
        ? obs.EMonitoringType.MonitoringAndOutput
        : obs.EMonitoringType.None;
      if (monitoringType !== previous) audio.setSettings(sourceId, { monitoringType });
    }
  }

  setFader(sourceId: string, patch: Partial<IFader>) {
    const obsFader = this.sourceData[sourceId].fader;
    if (patch.deflection != null) obsFader.deflection = patch.deflection;
    if (patch.mul != null) obsFader.mul = patch.mul;
    // We never set db directly

    const fader = this.fetchFaderDetails(sourceId);
    this.UPDATE_AUDIO_SOURCE(sourceId, { fader });
    this.audioSourceUpdated.next(this.state.audioSources[sourceId]);
  }

  private peakHistoryMap = new Map<string, Array<number>>();

  private handleVolmeterCallback(objs: IObsVolmeterCallbackInfo[]) {
    const hasUnmutedAudioInput = objs.some(info => {
      if (!info.sourceName.startsWith('wasapi_input')) {
        return false;
      }

      const source = this.views.getSource(info.sourceName);
      return source && !source.muted;
    });

    let shouldNotifyYouAreMuted = false;
    let shouldNotifyNoSignal = false;

    objs.forEach(info => {
      const source = this.views.getSource(info.sourceName);
      // A source we don't care about
      if (!source) {
        return;
      }

      const volmeter: IVolmeter = info;

      if (info.sourceName.startsWith('wasapi_input')) {
        if (!this.peakHistoryMap.has(info.sourceName)) {
          this.peakHistoryMap.set(info.sourceName, []);
        }

        const peakHistory = this.peakHistoryMap.get(info.sourceName);

        // Subtraction of source.fader.db is used here to compensate possible input level change by slider in UI
        peakHistory.push(volmeter.peak[0] - source.fader.db);
        const averagePeakValue = peakHistory.reduce((a, b) => a + b) / peakHistory.length;

        const hasEnoughData = peakHistory.length >= 50;
        if (hasEnoughData) {
          peakHistory.shift();
        }

        if (source.muted) {
          if (hasEnoughData && !hasUnmutedAudioInput && averagePeakValue >= -30 /* db */) {
            this.peakHistoryMap.set(info.sourceName, []);
            shouldNotifyYouAreMuted = true;
          }

          // This is needed to not render audio peaks in UI for muted audio inputs
          volmeter.inputPeak.forEach((item, index) => (volmeter.inputPeak[index] = -65535));
          volmeter.peak.forEach((item, index) => (volmeter.peak[index] = -65535));
          volmeter.magnitude.forEach((item, index) => (volmeter.magnitude[index] = -65535));
        } else {
          if (hasEnoughData && averagePeakValue <= -1000 /* db */) {
            this.peakHistoryMap.set(info.sourceName, []);
            shouldNotifyNoSignal = true;
          }
        }
      }

      this.sendVolmeterData(info.sourceName, volmeter);
    });

    // Note: in practice these events will never fire simultaneously because of opposite
    // conditions for thier activations
    if (shouldNotifyYouAreMuted) {
      this.audioNotificationUpdated.next(AudioNotificationType.YouAreMuted);
    }

    if (shouldNotifyNoSignal) {
      this.audioNotificationUpdated.next(AudioNotificationType.NoSignalFromAudioInput);
    }
  }

  private createAudioSource(source: Source) {
    this.sourceData[source.sourceId] = {};

    const obsVolmeter = obs.VolmeterFactory.create(obs.EFaderType.IEC);
    obsVolmeter.attach(source.getObsInput());
    this.sourceData[source.sourceId].volmeter = obsVolmeter;

    const obsFader = obs.FaderFactory.create(obs.EFaderType.IEC);
    obsFader.attach(source.getObsInput());
    this.sourceData[source.sourceId].fader = obsFader;

    this.ADD_AUDIO_SOURCE(this.generateAudioSourceData(source.sourceId));
  }

  /**
   * Latest data per source that was held back until the next send slot, with `peak` being the
   * maximum over everything held back since the last send.
   */
  private volmeterPending: Dictionary<IVolmeter> = {};
  private volmeterFlushTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Forwards volmeter data to the UI windows subscribed to this source (none: nothing to do).
   *
   * Sends happen on a shared fixed grid (every 1000 / VOLMETER_SEND_HZ ms), not "first callback
   * after the interval", so updates are evenly spaced regardless of OBS's callback timing and all
   * sources go out together (one repaint in the UI). Peaks arriving between slots are merged
   * (max per channel) so a short spike is never lost. The timer only exists while data is held.
   */
  private sendVolmeterData(sourceId: string, data: IVolmeter) {
    if (!this.volmeterMessageChannels[sourceId]?.length) return;

    const pending = this.volmeterPending[sourceId];
    this.volmeterPending[sourceId] = pending
      ? { ...data, peak: data.peak.map((peak, i) => Math.max(peak, pending.peak[i] ?? peak)) }
      : data;

    if (this.volmeterFlushTimer !== null) return;
    const interval = 1000 / VOLMETER_SEND_HZ;
    const delay = interval - (performance.now() % interval);
    this.volmeterFlushTimer = setTimeout(() => this.flushVolmeterData(), delay);
  }

  private flushVolmeterData() {
    this.volmeterFlushTimer = null;
    const pending = this.volmeterPending;
    this.volmeterPending = {};
    Object.keys(pending).forEach(sourceId => {
      this.volmeterMessageChannels[sourceId]?.forEach(c => c.port.postMessage(pending[sourceId]));
    });
  }

  private removeAudioSource(sourceId: string) {
    this.sourceData[sourceId].fader.detach();
    this.sourceData[sourceId].fader.destroy();
    this.sourceData[sourceId].volmeter.detach();
    this.sourceData[sourceId].volmeter.destroy();
    delete this.sourceData[sourceId];
    delete this.volmeterPending[sourceId];
    this.REMOVE_AUDIO_SOURCE(sourceId);
  }

  @mutation()
  private ADD_AUDIO_SOURCE(source: IAudioSource) {
    Vue.set(this.state.audioSources, source.sourceId, source);
  }

  @mutation()
  private UPDATE_AUDIO_SOURCE(sourceId: string, patch: Partial<IAudioSource>) {
    Object.assign(this.state.audioSources[sourceId], patch);
  }

  @mutation()
  private REMOVE_AUDIO_SOURCE(sourceId: string) {
    Vue.delete(this.state.audioSources, sourceId);
  }
}

@ServiceHelper('AudioService')
export class AudioSource implements IAudioSourceApi {
  name: string;
  sourceId: string;
  fader: IFader;
  muted: boolean;
  forceMono: boolean;
  audioMixers: number;
  monitoringType: obs.EMonitoringType;
  syncOffset: number;
  resourceId: string;
  mixerHidden: boolean;
  isControlledViaObs: boolean;

  @Inject()
  private audioService: AudioService;

  @Inject()
  private sourcesService: SourcesService;

  private readonly audioSourceState: IAudioSource;

  constructor(sourceId: string) {
    this.audioSourceState = this.audioService.state.audioSources[sourceId];
    const sourceState =
      this.sourcesService.state.sources[sourceId] ||
      this.sourcesService.state.temporarySources[sourceId];
    Utils.applyProxy(this, this.audioSourceState);
    Utils.applyProxy(this, sourceState);
  }

  isDestroyed(): boolean {
    return !this.audioService.state.audioSources[this.sourceId];
  }

  getModel(): IAudioSource & ISource {
    return { ...this.source.state, ...this.audioSourceState };
  }

  get monitoringOptions() {
    return [
      { value: obs.EMonitoringType.None, label: $t('Monitor Off') },
      {
        value: obs.EMonitoringType.MonitoringOnly,
        label: $t('Monitor Only (mute output)'),
      },
      { value: obs.EMonitoringType.MonitoringAndOutput, label: $t('Monitor and Output') },
      ...(this.monitoringType === monitoringOnlyDisabled
        ? [{ value: monitoringOnlyDisabled, label: $t('Monitor Off (mute output)') }]
        : []),
    ];
  }

  get source() {
    return this.sourcesService.views.getSource(this.sourceId);
  }

  setSettings(patch: Partial<IAudioSource>) {
    this.audioService.setSettings(this.sourceId, patch);
  }

  setDeflection(deflection: number) {
    this.audioService.setFader(this.sourceId, { deflection });
  }

  setMul(mul: number) {
    this.audioService.setFader(this.sourceId, { mul });
  }

  setHidden(hidden: boolean) {
    this.audioService.setSettings(this.sourceId, { mixerHidden: hidden });
  }

  setMuted(muted: boolean) {
    this.sourcesService.setMuted(this.sourceId, muted);
  }

  subscribeVolmeter(cb: (volmeter: IVolmeter) => void): Subscription {
    const stream = this.audioService.sourceData[this.sourceId].stream;
    return stream.subscribe(cb);
  }
}
