import cloneDeep from 'lodash/cloneDeep';
import { StatefulService, mutation, ViewHandler } from 'services/core/stateful-service';
import {
  inputValuesToObsValues,
  obsValuesToInputValues,
  TObsFormData,
  IObsListInput,
  IObsInput,
  TObsValue,
} from 'components/obs/inputs/ObsInput';
import * as obs from '../../../obs-api';
import { SourcesService } from 'services/sources';
import { Inject } from '../core/injector';
import { AudioService, E_AUDIO_CHANNELS } from 'services/audio';
import { WindowsService } from 'services/windows';
import Utils from '../utils';
import { AppService } from 'services/app';
import { $t } from 'services/i18n';
import {
  encoderFieldsMap,
  EFileFormat,
  convertFileFormatToRecordingFormat,
  EncoderQueryService,
  isHardwareEncoderSetting,
  resolveAvailableEncoderOptionValue,
} from './output';
import type { TOutputSettingsMode } from './output';
import { VideoEncodingOptimizationService } from 'services/video-encoding-optimizations';
import { EDeviceType, HardwareService } from 'services/hardware';
import { StreamingService } from 'services/streaming';
import { byOS, getOS, OS } from 'util/operating-systems';
import { UsageStatisticsService } from 'services/usage-statistics';
import { SceneCollectionsService } from 'services/scene-collections';
import { NavigationService } from 'services/navigation';
import { Subject } from 'rxjs';
import * as remote from '@electron/remote';
import fs from 'fs';
import path from 'path';
import { Services } from 'components-react/service-provider';
import { UserService } from 'app-services';
import { EScaleType } from '../../../obs-api';

export enum ESettingsCategory {
  Vision = 'Vision',
  SceneCollections = 'Scene Collections',
  Advanced = 'Advanced',
  Audio = 'Audio',
  Video = 'Video',
  Output = 'Output',
  Multistreaming = 'Multistreaming',
  Notifications = 'Notifications',
  Appearance = 'Appearance',
  VirtualWebcam = 'Virtual Webcam',
  GameOverlay = 'Game Overlay',
  Developer = 'Developer',
  Experimental = 'Experimental',
  GetSupport = 'Get Support',
  InstalledApps = 'Installed Apps',
  Stream = 'Stream',
  General = 'General',
  Mobile = 'Mobile',
  Hotkeys = 'Hotkeys',
  Ultra = 'Ultra',
  AiAgents = 'AI Agents',
  // ...
}

export type TCategoryName = `${ESettingsCategory}`;

export interface ISettingsValues extends Record<TCategoryName, Dictionary<TObsValue>> {
  General: {
    KeepRecordingWhenStreamStops: boolean;
    RecordWhenStreaming: boolean;
    WarnBeforeStartingStream: boolean;
    WarnBeforeStoppingStream: boolean;
    SnappingEnabled: boolean;
    SnapDistance: number;
    ScreenSnapping: boolean;
    SourceSnapping: boolean;
    CenterSnapping: boolean;
    ReplayBufferWhileStreaming: boolean;
    KeepReplayBufferStreamStops: boolean;
  };
  Stream: {
    key: string;
    streamType: string;
    service: string;
    server: string;
  };
  StreamSecond: {
    key: string;
    streamType: string;
    service: string;
    server: string;
  };
  Output: {
    Mode: string;
    Encoder: string;
    DelayEnable: boolean;
    DelaySec?: number;
    PreserveDelay?: boolean;
    Rescale?: boolean;
    RescaleFilter?: EScaleType;
    RescaleRes?: string;
    RecRB?: boolean;
    RecRBTime?: number;
    RecFormat: string;
    RecFilePath: string;
    RecTracks?: number;
    RecEncoder?: string;
    RecQuality?: string;
    RecType?: string;
    RecRescale?: string;
    RecSplitFile?: string;
    RecSplitFileType?: string;
    RecSplitFileTime?: string;
    RecSplitFileResetTimestamps?: string;
    TrackIndex?: string;
    VodTrackEnabled?: boolean;
    VodTrackIndex?: string;
    ApplyServiceSettings?: boolean;
    ABitrate?: number;
    FileNameWithoutSpace?: boolean;
    RecAEncoder?: string;
    MuxerCustom?: string;
    UseAdvanced?: boolean;
    EnforceBitrate?: boolean;
    Track1Bitrate?: string;
    Track1Name?: string;
    Track2Bitrate?: string;
    Track2Name?: string;
    Track3Bitrate?: string;
    Track3Name?: string;
    Track4Bitrate?: string;
    Track4Name?: string;
    Track5Bitrate?: string;
    Track5Name?: string;
    Track6Bitrate?: string;
    Track6Name?: string;
    keyint_sec?: number;
    bitrate?: number;
    use_bufsize?: boolean;
    buffer_size?: number;
    preset?: string;
    profile?: string;
    tune?: string;
    x264opts?: string;
    x264Settings?: string;
    rate_control?: string;
  };
  Video: {
    // default video context
    Base: string;
    Output: string;
    ScaleType: string;
    FPSType: string;
    FPSCommon: string;
    FPSInt: number;
    FPSNum: number;
    FPSDen: number;
  };
  Audio: Dictionary<TObsValue>;
  Advanced: {
    DelayEnable: boolean;
    DelaySec: number;
    DelayPreserve: boolean;
    Reconnect: boolean;
    RetryDelay: number;
    MaxRetries: number;
    fileCaching: boolean;
    MonitoringDeviceName: string;
    BindIP: string;
    DynamicBitrate: boolean;
    NewSocketLoopEnable: boolean;
    LowLatencyEnable: boolean;
    FilenameFormatting: string;
  };
}
export interface ISettingsSubCategory {
  nameSubCategory: string;
  codeSubCategory?: string;
  parameters: TObsFormData;
}

export enum ESettingsCategoryType {
  Untabbed = 0,
  Tabbed = 1,
}

interface ISettingsCategory {
  type: ESettingsCategoryType;
  formData: ISettingsSubCategory[];
}

type ISettingsServiceState = Record<TCategoryName | string, ISettingsCategory>;

class SettingsViews extends ViewHandler<ISettingsServiceState> {
  get appState() {
    return Services.AppService.state;
  }

  get platformAppsState() {
    return Services.PlatformAppsService.state;
  }

  get values() {
    const settingsValues: Partial<ISettingsValues> = {};

    for (const [groupName, category] of Object.entries(this.state) as [
      TCategoryName,
      ISettingsCategory,
    ][]) {
      this.state[groupName].formData.forEach((subGroup: ISettingsSubCategory) => {
        subGroup.parameters.forEach(parameter => {
          (settingsValues as any)[groupName] =
            settingsValues[groupName as keyof ISettingsValues] || {};
          (settingsValues as any)[groupName][parameter.name] = parameter.value;
        });
      });
    }

    return settingsValues as ISettingsValues;
  }

  get isSimpleOutputMode() {
    return this.values.Output.Mode === 'Simple';
  }

  get isAdvancedOutput() {
    return this.state.Output.type === 1;
  }

  get streamTrack() {
    if (!this.isAdvancedOutput) return 0;
    return Number(this.values.Output.TrackIndex) - 1;
  }

  get recFormat() {
    if (!this.isAdvancedOutput) return;
    return this.values.Output.RecFormat;
  }

  get recPath() {
    return this.values.Output.RecFilePath;
  }

  get recordingTracks() {
    if (!this.isAdvancedOutput) return [0];
    const bitArray = Utils.numberToBinnaryArray(this.values.Output.RecTracks, 6).reverse();
    const trackLabels: number[] = [];
    bitArray.forEach((bit, i) => {
      if (bit === 1) trackLabels.push(i);
    });
    return trackLabels;
  }

  get audioTracks() {
    if (!this.isAdvancedOutput) return [];
    return Utils.numberToBinnaryArray(this.values.Output.RecTracks, 6).reverse();
  }

  get streamPlatform() {
    return this.values.Stream.service;
  }

  get vodTrackEnabled() {
    return this.values.Output.VodTrackEnabled;
  }

  get vodTrack() {
    if (!this.vodTrackEnabled) return 0;
    if (!this.isAdvancedOutput) return 1;
    return Number(this.values.Output.VodTrackIndex) - 1;
  }

  get advancedAudioSettings() {
    return this.state.Advanced.formData.find(data => data.nameSubCategory === 'Audio');
  }

  get hasHDRSettings() {
    const advVideo = this.state.Advanced.formData.find(data => data.nameSubCategory === 'Video');
    const colorSetting = advVideo.parameters.find(data => data.name === 'ColorFormat');
    return ['P010', 'I010'].includes(colorSetting.value as string);
  }

  get recommendedColorSpaceWarnings() {
    const advVideo = this.state.Advanced.formData.find(data => data.nameSubCategory === 'Video');
    const colorSetting = advVideo.parameters.find(data => data.name === 'ColorFormat')
      .value as string;

    // If we ever want to validate color space for things like HDR
    // const _colorSpace = advVideo.parameters.find(data => data.name === 'ColorSpace').value as string;

    // Including HDR format I010 here without color space validation, to avoid annoying those users
    if (!['NV12', 'P010', 'I010'].includes(colorSetting)) {
      return $t(
        'You have selected %{colorFormat} as Color Format. Formats other than NV12 and P010 are commonly used for recording, and might incur high CPU usage or the streaming platform might not support it. Go to Settings -> Advanced -> Video to review.',
        { colorFormat: colorSetting },
      );
    }

    return null;
  }

  get advancedSettingEnabled(): boolean {
    return Utils.isDevMode() || this.appState.argv.includes('--adv-settings');
  }
}

export class SettingsService extends StatefulService<ISettingsServiceState> {
  static initialState = {};

  @Inject() private sourcesService: SourcesService;
  @Inject() private audioService: AudioService;
  @Inject() private windowsService: WindowsService;
  @Inject() private appService: AppService;
  @Inject() private streamingService: StreamingService;
  @Inject() private usageStatisticsService: UsageStatisticsService;
  @Inject() private sceneCollectionsService: SceneCollectionsService;
  @Inject() private hardwareService: HardwareService;
  @Inject() private navigationService: NavigationService;
  @Inject() private userService: UserService;

  @Inject()
  private videoEncodingOptimizationService: VideoEncodingOptimizationService;

  @Inject() private encoderQueryService: EncoderQueryService;

  private isSaving = false;

  audioRefreshed = new Subject();
  settingsUpdated = new Subject<DeepPartial<ISettingsValues>>();

  get views() {
    return new SettingsViews(this.state);
  }

  init() {
    this.loadSettingsIntoStore();
    this.validateEncoders();

    // Some encoders are only compatible with certain streaming platforms, so a user
    // that has logged out with one platform and logged in again with a different platform
    // might have an invalid encoder selected. Resetting to x264 if they have an incompatible
    // encoder selected is a simple way to ensure they can stream and record without encoder issues.
    this.userService.userLoginFinished.subscribe(() => {
      // Encoder answers are memoized for the life of this service; login is the one
      // lifecycle event already wired to validation, so use it to bound how long a
      // stale answer can survive.
      this.encoderQueryService.clearCache();
      this.validateEncoders();
    });

    this.userService.primaryPlatformChanged.subscribe(() => {
      this.validateEncoders();
    });

    this.sceneCollectionsService.collectionSwitched.subscribe(() => this.refreshAudioSettings());

    // TODO: Remove in a week
    try {
      if (fs.existsSync(path.join(this.appService.appDataDirectory, 'HADisable'))) {
        this.usageStatisticsService.recordFeatureUsage('HardwareAccelDisabled');
      }
    } catch (e: unknown) {
      console.error('Error fetching hardware acceleration state', e);
    }
  }

  private fetchSettingsFromObs(categoryName: TCategoryName | 'StreamSecond'): ISettingsCategory {
    const settingsMetadata = obs.NodeObs.OBS_settings_getSettings(categoryName);
    let settings = settingsMetadata.data;
    if (!settings) settings = [];

    // Names of settings that are disabled because we
    // have not implemented them yet.
    const DENY_LIST_NAMES = [
      'SysTrayMinimizeToTray',
      'SysTrayEnabled',
      'CenterSnapping',
      'HideProjectorCursor',
      'ProjectorAlwaysOnTop',
      'SaveProjectors',
      'SysTrayWhenStarted',
    ];

    for (const group of settings) {
      group.parameters = obsValuesToInputValues(group.parameters, {
        disabledFields: DENY_LIST_NAMES,
        transformListOptions: true,
      });
    }

    if (categoryName === 'Audio') {
      return {
        type: ESettingsCategoryType.Untabbed,
        formData: this.getAudioSettingsFormData(settings[0]),
      };
    }

    // We hide the encoder preset and settings if the optimized ones are in used
    if (
      categoryName === 'Output' &&
      !this.streamingService.isIdle &&
      this.videoEncodingOptimizationService.state.useOptimizedProfile
    ) {
      const mode = this.findSettingValue(settings, 'Untitled', 'Mode') as TOutputSettingsMode;
      const selectedEncoder =
        this.findSettingValue(settings, 'Streaming', 'Encoder') ||
        this.findSettingValue(settings, 'Streaming', 'StreamEncoder');
      const encoder = this.encoderQueryService.resolveStreamingEncoderFamily(
        mode,
        selectedEncoder,
      ) as keyof typeof encoderFieldsMap | undefined;
      const presetField = this.encoderQueryService.resolveStreamingEncoderPreset(
        mode,
        selectedEncoder,
      );

      if (!encoder || !presetField) {
        throw new Error(`Missing streaming encoder metadata for ${selectedEncoder}`);
      }

      // Setting preset visibility
      settings = this.patchSetting(settings, presetField, { visible: false });
      // Setting encoder settings visibility
      if (encoder === 'x264' && encoderFieldsMap[encoder]?.encoderOptions) {
        settings = this.patchSetting(settings, encoderFieldsMap[encoder].encoderOptions, {
          visible: false,
        });
      }
    }

    // Disable every Output parameter while streaming or recording. The legacy settings implementation
    // did this automatically. Because the Factory API does not, apply it here
    if (categoryName === 'Output' && !this.streamingService.isIdle) {
      for (const group of settings) {
        for (const param of group.parameters) {
          param.enabled = false;
        }
      }
    }

    // Replace encoder dropdown options with results from getAvailableEncoders().
    // Must run on save-triggered reloads too, otherwise the store is repopulated with
    // the raw unfiltered OBS list and the dropdown loses its per-destination filtering.
    // EncoderQueryService memoizes the query, so repeats cost nothing.
    if (categoryName === 'Output') {
      settings = this.replaceEncoderOptions(settings);
    }

    return {
      type: settingsMetadata.type,
      formData: settings,
    };
  }

  getCategories(): ESettingsCategory[] {
    let categories: ESettingsCategory[] = obs.NodeObs.OBS_settings_getListCategories();
    // insert 'Multistreaming' after 'General'
    categories.splice(1, 0, ESettingsCategory.Multistreaming);
    // Deleting 'Virtual Webcam' category to add it below to position properly
    categories = categories.filter(category => category !== ESettingsCategory.VirtualWebcam);
    categories = categories.concat([
      ESettingsCategory.SceneCollections,
      ESettingsCategory.Notifications,
      ESettingsCategory.Appearance,
      ESettingsCategory.Mobile,
      ESettingsCategory.VirtualWebcam,
    ]);

    // Platform-specific categories
    byOS({
      [OS.Mac]: () => {},
      [OS.Windows]: () => {
        categories.push(ESettingsCategory.GameOverlay);
      },
    });

    if (this.views.advancedSettingEnabled || this.views.platformAppsState.devMode) {
      categories = categories.concat([ESettingsCategory.Developer, ESettingsCategory.Experimental]);
    }

    const hasInstalledApps =
      this.views.platformAppsState.loadedApps.filter(app => !app.unpacked).length > 0;
    if (hasInstalledApps) {
      categories.push(ESettingsCategory.InstalledApps);
    }

    // Windows only for now (McpRuntimeService.supported).
    if (getOS() === OS.Windows) categories.push(ESettingsCategory.AiAgents);
    categories.push(ESettingsCategory.GetSupport);

    // TODO: Lock behind admin?
    // Show Vision settings for Windows, or for Mac in development. Do not show to Mac users in production.
    if (getOS() === OS.Windows || (getOS() === OS.Mac && Utils.isDevMode())) {
      categories.push(ESettingsCategory.Vision);
    }

    // dual output mode returns additional categories for each context
    // so hide these from the settings list
    categories = categories.filter(
      category => !category.toLowerCase().startsWith('stream') || category === 'Stream',
    );

    if (!this.userService.views.isPrime) {
      categories.push(ESettingsCategory.Ultra);
    }

    return categories;
  }

  /**
   * Can be called externally to ensure that you have the absolute latest settings
   * fetched from OBS directly.
   */
  loadSettingsIntoStore() {
    // load configuration from nodeObs to state
    const settingsFormData = {} as ISettingsServiceState;
    this.getCategories().forEach((categoryName: TCategoryName) => {
      settingsFormData[categoryName] = this.fetchSettingsFromObs(categoryName);
    });
    // These settings are not displayed in the menu but are still needed for dual output
    settingsFormData.StreamSecond = this.fetchSettingsFromObs('StreamSecond');

    this.SET_SETTINGS(settingsFormData);
  }

  /**
   * Audio settings are a special case where switching scene collections will
   * cause them to become invalid. Calling this function will ensure that the
   * audio settings are in sync with the currently loaded scene collection.
   */
  refreshAudioSettings() {
    this.PATCH_SETTINGS('Audio', {
      type: ESettingsCategoryType.Untabbed,
      formData: this.getAudioSettingsFormData(this.state['Audio'].formData[0]),
    });
    this.audioRefreshed.next();
  }

  /**
   * Guarantee the latest video and output settings are in obs
   * @remark - This is currently only used to confirm settings before recording because the
   * video settings use the v2 api and the output settings use the v1 api. This is likely not
   * necessary when the output settings are moved to the v2 api.
   */
  refreshVideoSettings() {
    const newVideoSettings = this.fetchSettingsFromObs('Video').formData;
    const newOutputSettings = this.fetchSettingsFromObs('Output').formData;
    this.setSettings('Video', newVideoSettings, 'Video');
    this.setSettings('Output', newOutputSettings);
  }

  showSettings(categoryName?: TCategoryName) {
    if (categoryName) {
      this.navigationService.setSettingsNavigation(categoryName);
    }
    this.windowsService.showWindow({
      componentName: 'Settings',
      title: $t('Settings'),
      size: {
        width: 830,
        height: 800,
      },
    });
  }

  findSetting(settings: ISettingsSubCategory[], subCategoryName: string, setting: string) {
    let inputModel: any;
    settings.find(subCategory => {
      if (subCategory.nameSubCategory === subCategoryName) {
        subCategory.parameters.find(param => {
          if (param.name === setting) {
            inputModel = param;
            return true;
          }
        });

        return true;
      }
    });

    return inputModel;
  }

  findSettingValue(settings: ISettingsSubCategory[], subCategoryName: string, setting: string) {
    const formModel = this.findSetting(settings, subCategoryName, setting);
    if (!formModel) return;
    return formModel.value !== void 0
      ? formModel.value
      : (formModel as IObsListInput<string>).options[0].value;
  }

  findValidListValue(settings: ISettingsSubCategory[], subCategoryName: string, setting: string) {
    const formModel = this.findSetting(settings, subCategoryName, setting);
    if (!formModel) return;
    const options = (formModel as IObsListInput<string>).options;
    const option = options.find(option => option.value === formModel.value);
    return option ? option.value : options[0].value;
  }

  private patchSetting(
    settingsFormData: ISettingsSubCategory[],
    name: string,
    patch: Partial<IObsInput<TObsValue>>,
  ) {
    // tslint:disable-next-line
    settingsFormData = cloneDeep(settingsFormData);
    for (const subcategory of settingsFormData) {
      for (const field of subcategory.parameters) {
        if (field.name !== name) continue;
        Object.assign(field, patch);
      }
    }
    return settingsFormData;
  }

  /**
   * Set an individual setting value
   * @remark When setting video settings, use the v2 video settings service.
   */
  setSettingValue(categoryName: TCategoryName, name: string, value: TObsValue) {
    const newSettings = this.patchSetting(this.fetchSettingsFromObs(categoryName).formData, name, {
      value,
    });
    this.setSettings(categoryName, newSettings);
  }

  private getAudioSettingsFormData(OBSsettings: ISettingsSubCategory): ISettingsSubCategory[] {
    // Make sure we are working with the latest devices plugged into the system
    this.hardwareService.refreshDevices(true);
    const audioDevices = this.audioService.devices;
    const sourcesInChannels = this.sourcesService.views
      .getSources()
      .filter(source => source.channel !== void 0);

    const parameters: TObsFormData = [];

    // collect output channels info
    for (let channel = E_AUDIO_CHANNELS.OUTPUT_1; channel <= E_AUDIO_CHANNELS.OUTPUT_2; channel++) {
      const source = sourcesInChannels.find(source => source.channel === channel);
      const deviceInd = channel;

      parameters.push({
        value: source ? source.getObsInput().settings['device_id'] : null,
        description: `${$t('Desktop Audio Device')} ${deviceInd}`,
        name: `Desktop Audio ${deviceInd > 1 ? deviceInd : ''}`.trim(),
        type: 'OBS_PROPERTY_LIST',
        enabled: true,
        visible: true,
        options: [{ description: 'Disabled', value: null }].concat(
          audioDevices
            .filter(device => device.type === EDeviceType.audioOutput)
            .map(device => {
              return { description: device.description, value: device.id };
            }),
        ),
      });
    }

    // collect input channels info
    for (let channel = E_AUDIO_CHANNELS.INPUT_1; channel <= E_AUDIO_CHANNELS.INPUT_3; channel++) {
      const source = sourcesInChannels.find(source => source.channel === channel);
      const deviceInd = channel - 2;

      parameters.push({
        value: source ? source.getObsInput().settings['device_id'] : null,
        description: `${$t('Mic/Auxiliary Device')} ${deviceInd}`,
        name: `Mic/Aux ${deviceInd > 1 ? deviceInd : ''}`.trim(),
        type: 'OBS_PROPERTY_LIST',
        enabled: true,
        visible: true,
        options: [{ description: 'Disabled', value: null }].concat(
          audioDevices
            .filter(device => device.type === EDeviceType.audioInput)
            .map(device => {
              return { description: device.description, value: device.id };
            }),
        ),
      });
    }

    return [
      OBSsettings,
      {
        parameters,
        nameSubCategory: 'Untitled',
      },
    ];
  }
  /**
   * Set settings in obs.
   * @remark When setting video settings, use the v2 video settings service.
   * @remark The forceApplyCategory parameter is currently only used for refreshing
   * video settings before starting recording. This is because the video settings is using the v2 api
   * and the output settings are currently using the v1 api. This will no longer be needed when
   * output settings are migrated to the new api.
   *
   * This parameter exists because we need to guarantee that the latest video and output settings
   * are in the store when recording. Currently, the only time that a value is passed in is in the
   * refreshVideoSettings function that is called right before starting recording. We need to force
   * the store to load the video setting but only in this instance.
   * @param categoryName - name of property
   * @param settingsData - data to set
   * @param forceApplyCategory - name of property to force apply settings.
   */
  setSettings(
    categoryName: string,
    settingsData: ISettingsSubCategory[],
    forceApplyCategory?: string,
  ) {
    if (categoryName === 'Audio') this.setAudioSettings([settingsData.pop()]);
    if (categoryName === 'Video' && forceApplyCategory && forceApplyCategory !== 'Video') return;

    const wasSimpleVodEnabled = this.views.isSimpleOutputMode && this.views.vodTrackEnabled;
    const dataToSave = [];

    for (const subGroup of settingsData) {
      dataToSave.push({
        ...subGroup,
        parameters: inputValuesToObsValues(subGroup.parameters, {
          valueToCurrentValue: true,
        }),
      });
    }

    obs.NodeObs.OBS_settings_saveSettings(categoryName, dataToSave);
    this.isSaving = true;
    try {
      this.loadSettingsIntoStore();
      if (categoryName === 'Output' && this.views.isSimpleOutputMode) {
        const vodEnabled = !!this.views.vodTrackEnabled;
        if (!vodEnabled || !wasSimpleVodEnabled) this.audioService.setSimpleTracks(vodEnabled);
      }
    } finally {
      this.isSaving = false;
    }
  }

  setSettingsPatch(patch: DeepPartial<ISettingsValues>) {
    // Tech Debt: This is a product of the node-obs settings API.
    // This function represents a cleaner API we would like to have
    // in the future.

    (Object.entries(patch) as [TCategoryName, Dictionary<any>][]).forEach(
      ([categoryName, category]) => {
        const formSubCategories = this.fetchSettingsFromObs(categoryName).formData;

        Object.keys(category).forEach(paramName => {
          formSubCategories.forEach(subCategory => {
            subCategory.parameters.forEach(subCategoryParam => {
              if (subCategoryParam.name === paramName) {
                subCategoryParam.value = category[paramName];
              }
            });
          });
        });

        this.setSettings(categoryName, formSubCategories);

        this.settingsUpdated.next(patch);
      },
    );
  }

  private setAudioSettings(settingsData: ISettingsSubCategory[]) {
    const audioDevices = this.audioService.devices;

    settingsData[0].parameters.forEach((deviceForm, ind) => {
      const channel = ind + 1;
      const isOutput = [E_AUDIO_CHANNELS.OUTPUT_1, E_AUDIO_CHANNELS.OUTPUT_2].includes(channel);
      const device = audioDevices.find(device => device.id === deviceForm.value);
      let source = this.sourcesService.views
        .getSources()
        .find(source => source.channel === channel);

      if (source && deviceForm.value === null) {
        this.sourcesService.removeSource(source.sourceId);
        return;
      } else if (device && deviceForm.value !== null) {
        const displayName = device.id === 'default' ? deviceForm.name : device.description;

        if (!source) {
          source = this.sourcesService.createSource(
            displayName,
            byOS({
              [OS.Windows]: isOutput ? 'wasapi_output_capture' : 'wasapi_input_capture',
              [OS.Mac]: isOutput ? 'coreaudio_output_capture' : 'coreaudio_input_capture',
            }),
            { device_id: deviceForm.value },
            { channel },
          );
        } else {
          source.updateSettings({ device_id: deviceForm.value });
        }

        source.setName(displayName);
      }
    });
  }

  /**
   * Replace encoder dropdown options in the Output form data with results from
   * getAvailableEncoders() on streaming/recording instances.
   */
  private replaceEncoderOptions(settings: ISettingsSubCategory[]): ISettingsSubCategory[] {
    const mode = this.findSettingValue(settings, 'Untitled', 'Mode') as TOutputSettingsMode;

    try {
      // Replace streaming encoder options from obs-studio-node metadata.
      const streamEncoderField = mode === 'Advanced' ? 'Encoder' : 'StreamEncoder';
      const streamEncoderSetting = this.findSetting(settings, 'Streaming', streamEncoderField) as
        | IObsListInput<string>
        | undefined;

      if (streamEncoderSetting) {
        // null only when the query itself failed; keep the existing options untouched in
        // that case rather than blank the dropdown or fall back to the raw OBS list.
        const streamEncoderOptions = this.encoderQueryService.getAvailableStreamingEncoderOptions(
          mode,
          streamEncoderSetting.value,
        );

        if (streamEncoderOptions !== null) {
          // Only update options if values actually differ to avoid triggering re-renders
          const oldValues = (streamEncoderSetting.options || []).map((o: any) => o.value).join(',');
          const newValues = streamEncoderOptions.map(o => o.value).join(',');
          if (oldValues !== newValues) {
            streamEncoderSetting.options = streamEncoderOptions;
          }

          if (streamEncoderOptions.length > 0) {
            // Canonicalize legacy saved values so they still resolve against rebuilt options.
            // An unresolvable value is left alone: this is a read path, and overwriting it
            // here silently discards the user's encoder on the next save. validateEncoders()
            // owns that decision and tells the user about it.
            const streamEncoderValue = resolveAvailableEncoderOptionValue(
              streamEncoderOptions,
              streamEncoderSetting.value,
            );

            if (streamEncoderValue) {
              streamEncoderSetting.value = streamEncoderValue;
            }
          }
        }
      }
    } catch (e: unknown) {
      console.error('Error replacing streaming encoder options', e);
    }

    try {
      // Replace recording encoder options
      const recEncoderSetting = this.findSetting(
        settings,
        'Recording',
        'RecEncoder',
      ) as IObsListInput<string>;

      if (recEncoderSetting) {
        const recFormat = this.findSettingValue(settings, 'Recording', 'RecFormat') as EFileFormat;
        const recordingFormat = convertFileFormatToRecordingFormat(recFormat);

        if (recordingFormat !== undefined) {
          const recEncoderOptions = this.encoderQueryService.getAvailableRecordingEncoders(
            mode,
            recordingFormat,
          );

          if (recEncoderOptions.length > 0) {
            // OBS stores "none" for Advanced recording's "(Use stream encoder)" option.
            // It is not a real encoder, but it must remain selectable when options are rebuilt.
            const origOptions = recEncoderSetting.options || [];
            const noneOpt = origOptions.find((o: any) => o.value === 'none');
            const fullRecOptions = noneOpt ? [noneOpt, ...recEncoderOptions] : recEncoderOptions;

            // Only update options if values actually differ to avoid triggering re-renders
            const oldRecValues = origOptions.map((o: any) => o.value).join(',');
            const newRecValues = fullRecOptions.map(o => o.value).join(',');
            if (oldRecValues !== newRecValues) {
              recEncoderSetting.options = fullRecOptions;
            }

            // Rebuilding options from OSN can make old saved values disappear from the list.
            // Canonicalize legacy values before falling back to the first available encoder.
            const recEncoderValue = resolveAvailableEncoderOptionValue(
              fullRecOptions,
              recEncoderSetting.value,
            );

            if (recEncoderValue) {
              recEncoderSetting.value = recEncoderValue;
            } else {
              recEncoderSetting.value = fullRecOptions[0].value;
            }
          }
        }
      }
    } catch (e: unknown) {
      console.error('Error replacing recording encoder options', e);
    }

    return settings;
  }

  validateEncoders() {
    this.ensureValidEncoder();
    this.ensureValidRecordingEncoder();
  }

  private ensureValidEncoder() {
    const encoderSetting: IObsListInput<string> =
      this.findSetting(this.state.Output.formData, 'Streaming', 'Encoder') ??
      this.findSetting(this.state.Output.formData, 'Streaming', 'StreamEncoder');
    const mode: string = this.findSettingValue(this.state.Output.formData, 'Untitled', 'Mode');

    // The backend incorrectly defaults to obs_x264 in Simple mode rather than x264.
    if (mode !== 'Advanced' && encoderSetting.value === 'obs_x264') return;

    // Checked against the device, not the target-set intersection: a destination
    // rejecting an encoder doesn't mean the machine can't run it, and this dialog's
    // wording specifically claims the machine cannot.
    const isAvailable = this.encoderQueryService.isStreamingEncoderAvailable(
      mode as TOutputSettingsMode,
      encoderSetting.value,
    );

    // null means the device could not be queried; leave the setting untouched rather
    // than reset an encoder we simply failed to ask about.
    if (isAvailable === null || isAvailable) return;

    console.error(
      `The selected encoder ${encoderSetting.value} is not valid for the current configuration. Resetting to a valid encoder.`,
    );

    // Only a missing hardware encoder points at the graphics driver. Anything else (a
    // software encoder, an unknown or stale saved value) is a settings problem, and
    // telling the user to update drivers sends them chasing the wrong fix.
    const encoderMessage =
      getOS() === OS.Windows && isHardwareEncoderSetting(encoderSetting.value)
        ? $t(
            'Your stream encoder has been reset to Software (x264). This can be caused by out of date graphics drivers. Please update your graphics drivers to continue using hardware encoding.',
          )
        : $t(
            'Your stream encoder has been reset to Software (x264). This can be caused by an invalid encoder setting.',
          );
    if (mode === 'Advanced') {
      this.setSettingValue('Output', 'Encoder', 'obs_x264');
    } else {
      if (getOS() === OS.Mac) {
        this.setSettingValue('Output', 'StreamEncoder', 'obs_x264'); // obs_x264 is the default encoder for MacOS in simple mode
      } else {
        this.setSettingValue('Output', 'StreamEncoder', 'x264');
      }
    }

    remote.dialog.showMessageBox(this.windowsService.windows.main, {
      type: 'error',
      message: encoderMessage,
    });
  }

  private ensureValidRecordingEncoder(settingsData?: ISettingsSubCategory[]) {
    let outputSettings = settingsData ?? this.state.Output.formData;
    const recordingFormat = this.findSettingValue(
      outputSettings,
      'Recording',
      'RecFormat',
    ) as EFileFormat;
    const recordingEncoder = this.findSettingValue(
      outputSettings,
      'Recording',
      'RecEncoder',
    ) as string;

    const mode = this.findSettingValue(outputSettings, 'Untitled', 'Mode') as TOutputSettingsMode;
    const recFormat = convertFileFormatToRecordingFormat(recordingFormat);

    // In Advanced mode, RecEncoder="none" means use the stream encoder.
    // Treat it as valid instead of checking it against the real recording encoder list.
    // Use getAvailableEncoders() to check if the current recording encoder is
    // compatible with the selected file format.
    if (recFormat !== undefined && !(mode === 'Advanced' && recordingEncoder === 'none')) {
      try {
        const availableEncoders = this.encoderQueryService.getAvailableRecordingEncoders(
          mode,
          recFormat,
        );
        const encoderValue = resolveAvailableEncoderOptionValue(
          availableEncoders,
          recordingEncoder,
        );

        if (!encoderValue && recordingEncoder) {
          const patchedSettings = this.patchSetting(outputSettings, 'RecEncoder', {
            value: 'obs_x264',
          });
          this.setSettings('Output', patchedSettings);
          return;
        }

        if (encoderValue && encoderValue !== recordingEncoder) {
          outputSettings = this.patchSetting(outputSettings, 'RecEncoder', {
            value: encoderValue,
          });
        }
      } catch (e: unknown) {
        console.error('Error validating recording encoder', e);
      }
    }

    this.setSettings('Output', outputSettings);
  }

  setDefaultVideoEncoder() {
    const mode: string = this.findSettingValue(this.state.Output.formData, 'Untitled', 'Mode');

    if (mode === 'Advanced') {
      this.setSettingValue('Output', 'Encoder', 'obs_x264');
    } else {
      this.setSettingValue('Output', 'StreamEncoder', getOS() === OS.Windows ? 'x264' : 'obs_x264');
    }
  }

  /**
   * List all settings by category to the console
   * @remark For debugging purposes only
   */
  private listSettingsByCategory() {
    if (!Utils.isDevMode()) return;
    const settings = {} as any;

    for (const category in this.state) {
      settings[category] = this.state[category].formData.reduce(
        (acc: any, subCategory: ISettingsSubCategory) => {
          subCategory.parameters.forEach(param => {
            console.log(param.name, category, subCategory.nameSubCategory, param.value);
          });
        },
        {},
      );
    }
  }

  isEnhancedBroadcasting() {
    return obs.NodeObs.OBS_settings_isEnhancedBroadcasting();
  }

  setEnhancedBroadcasting(enable: boolean) {
    obs.NodeObs.OBS_settings_setEnhancedBroadcasting(enable);
  }

  @mutation()
  SET_SETTINGS(settingsData: ISettingsServiceState) {
    this.state = Object.assign({}, this.state, settingsData);
  }

  @mutation()
  PATCH_SETTINGS(categoryName: TCategoryName, category: ISettingsCategory) {
    this.state[categoryName] = category;
  }
}
