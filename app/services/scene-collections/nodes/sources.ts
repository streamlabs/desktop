import { Node } from './node';
import { HotkeysNode } from './hotkeys';
import {
  SourcesService,
  TSourceType,
  TPropertiesManager,
  macSources,
  windowsSources,
  EDeinterlaceMode,
  EDeinterlaceFieldOrder,
} from 'services/sources';
import { AudioService, monitoringOnlyDisabled, restoreMonitoringType } from 'services/audio';
import { Inject } from '../../core/injector';
import * as obs from '../../../../obs-api';
import { ScenesService } from 'services/scenes';
import defaultTo from 'lodash/defaultTo';
import { byOS, OS } from 'util/operating-systems';
import { UsageStatisticsService } from 'services/usage-statistics';
import { EFilterDisplayType, ISourceFilter, SourceFiltersService } from 'services/source-filters';
import { ISceneCollectionLoadContext } from './load-session';
import { SceneCollectionMigrationError } from '../errors';

interface ISchema {
  items: ISourceInfo[];
}

export interface ISourceInfo {
  id: string;
  name: string;
  type: TSourceType;
  settings: obs.ISettings;

  volume: number;
  forceMono?: boolean;
  syncOffset?: obs.ITimeSpec;
  audioMixers?: number;
  monitoringType?: obs.EMonitoringType;
  monitoringDisabled?: boolean;
  mixerHidden?: boolean;

  deinterlaceMode?: EDeinterlaceMode;
  deinterlaceFieldOrder?: EDeinterlaceFieldOrder;

  filters: {
    items: ISourceFilter[];
  };
  hotkeys?: HotkeysNode;
  channel?: number;
  muted?: boolean;

  propertiesManager?: TPropertiesManager;
  propertiesManagerSettings?: Dictionary<any>;
}

export class SourcesNode extends Node<ISchema, ISceneCollectionLoadContext> {
  schemaVersion = 5;

  @Inject() private sourcesService: SourcesService;
  @Inject() private audioService: AudioService;
  @Inject() private scenesService: ScenesService;
  @Inject() private usageStatisticsService: UsageStatisticsService;
  @Inject() private sourceFiltersService: SourceFiltersService;

  getItems() {
    const linkedSourcesIds = this.scenesService.views
      .getSceneItems()
      .map(sceneItem => sceneItem.sourceId);

    return this.sourcesService.views.sources.filter(source => {
      // we store scenes in separated config
      if (source.type === 'scene') return false;

      // global audio sources must be saved
      if (source.channel) return true;

      // prevent sources without linked sceneItems to be saved
      return linkedSourcesIds.includes(source.sourceId);
    });
  }

  save(context: {}): Promise<void> {
    const promises: Promise<ISourceInfo | null>[] = this.getItems().map(source => {
      return new Promise(resolve => {
        const hotkeys = new HotkeysNode();

        return hotkeys.save({ sourceId: source.sourceId }).then(() => {
          const audioSource = this.audioService.views.getSource(source.sourceId);

          const obsInput = source.getObsInput();
          if (!obsInput) {
            console.warn(
              `[SourcesNode] OBS input not found for source ${source.sourceId} (${source.name}), skipping save`,
            );
            return resolve(null);
          }

          /* Signal to the source that it needs to save settings as
           * we're about to cache them to disk. */
          obsInput.save();

          const filters = this.sourceFiltersService.views
            .filtersBySourceId(source.sourceId, true)
            // For now, don't persist hidden filters as we don't have a use case
            .filter(f => f.displayType !== EFilterDisplayType.Hidden)
            .map(f => {
              const filterInput = this.sourceFiltersService.getObsFilter(source.sourceId, f.name);
              if (!filterInput) {
                console.warn(
                  `[SourcesNode] OBS filter not found for filter ${f.name} on source ${source.sourceId} (${source.name}), skipping`,
                );
                return null;
              }

              filterInput.save();

              return {
                name: f.name,
                type: f.type,
                settings: filterInput.settings,
                enabled: f.visible,
                visible: f.visible,
                displayType: f.displayType,
              };
            })
            .filter(Boolean);

          let data: ISourceInfo = {
            hotkeys,
            id: source.sourceId,
            name: source.name,
            type: source.type,
            settings: obsInput.settings,
            volume: obsInput.volume,
            channel: source.channel,
            muted: source.muted,
            deinterlaceMode: source.deinterlaceMode,
            deinterlaceFieldOrder: source.deinterlaceFieldOrder,
            filters: {
              items: filters,
            },
            propertiesManager: source.getPropertiesManagerType(),
            propertiesManagerSettings: source.getPropertiesManagerSettings(),
          };

          // For now, don't save any settings for mediasoup
          if (source.type === 'mediasoupconnector') {
            data.settings = {};
          }

          if (audioSource) {
            data = {
              ...data,
              forceMono: audioSource.forceMono,
              syncOffset: AudioService.msToTimeSpec(audioSource.syncOffset),
              audioMixers: audioSource.audioMixers,
              ...(audioSource.monitoringType === monitoringOnlyDisabled
                ? { monitoringType: obs.EMonitoringType.MonitoringOnly, monitoringDisabled: true }
                : { monitoringType: audioSource.monitoringType }),
              mixerHidden: audioSource.mixerHidden,
            };
          }

          if (data.propertiesManager === 'replay') {
            // Don't save the last replay, otherwise it will just play an old
            // replay when this source is loaded back in.
            delete data.settings['local_file'];
          }

          resolve(data);
        });
      });
    });

    return new Promise(resolve => {
      Promise.all(promises).then(items => {
        this.data = { items: items.filter(Boolean) as ISourceInfo[] };
        resolve();
      });
    });
  }

  /**
   * Do some data sanitizing
   */
  sanitizeSources() {
    // Look for duplicate ids and channels
    const ids: Set<string> = new Set();
    const channels: Set<number> = new Set();

    this.data.items = this.data.items.filter(item => {
      if (ids.has(item.id)) return false;
      ids.add(item.id);

      if (item.channel != null) {
        if (channels.has(item.channel)) return false;
        channels.add(item.channel);
      }

      return true;
    });
  }

  /**
   * Remove unsupported sources.
   */
  removeUnsupported(): boolean {
    const supportedSources = byOS({ [OS.Windows]: windowsSources, [OS.Mac]: macSources });
    const itemsCopy = this.data.items.slice();
    this.data.items = [];
    let removed = false;
    itemsCopy.forEach(source => {
      if (supportedSources.includes(source.type)) {
        this.data.items.push(source);
      } else {
        console.log(
          "Removed the source with id: '%s', name: '%s', and type: '%s' from the scene because it is not suppported",
          source.id,
          source.name,
          source.type,
        );
        removed = true;
      }
    });
    return removed;
  }

  async load(context: ISceneCollectionLoadContext = {}): Promise<void> {
    this.sanitizeSources();

    const supportedSources = this.data.items.filter(source => {
      return byOS({
        [OS.Windows]: () => windowsSources.includes(source.type),
        [OS.Mac]: () => macSources.includes(source.type),
      });
    });

    const supportedPresets = this.sourceFiltersService.views.presetFilterOptions.map(
      opt => opt.value,
    );

    // In the `createSources` call to the backend, if an input is not created correctly
    // it will not be returned. This potentially means that the array returned by this
    // call will be a different length than the `supportedSources` and `sourceCreateData`
    // arrays. Because the array index is not a reliable unique identifier between, these
    // three arrays, create an object to reference the item data
    const sourceData: Dictionary<ISourceInfo> = {};

    // This shit is complicated, IPC sucks
    const sourceCreateData = supportedSources.map(source => {
      // Universally disabled for security reasons
      if (source.settings.is_media_flag) {
        source.settings.is_media_flag = false;
      }

      const filters = source.filters.items
        .filter(filter => {
          if (filter.type === 'face_mask_filter') {
            return false;
          }

          // Work around an issue where we accidentaly had invalid filters
          // in scene collections.
          if (
            filter.name === '__PRESET' &&
            !supportedPresets.includes(
              this.sourceFiltersService.views.parsePresetValue(
                filter.settings.image_path as string,
              ),
            )
          ) {
            return false;
          }

          return true;
        })
        .map(filter => {
          if (filter.type === 'vst_filter') {
            this.usageStatisticsService.recordFeatureUsage('VST');
          }

          let displayType = filter.displayType;

          // Migrate scene collections that don't have displayType saved
          if (displayType == null) {
            if (filter.name === '__PRESET') {
              displayType = EFilterDisplayType.Preset;
            } else {
              displayType = EFilterDisplayType.Normal;
            }
          }

          return {
            name: filter.name,
            type: filter.type,
            settings: filter.settings,
            visible: filter.enabled === void 0 ? true : filter.enabled,
            enabled: filter.enabled === void 0 ? true : filter.enabled,
            displayType,
          };
        });

      const sourceDataFilters = filters.map((f: ISourceFilter) => {
        return {
          name: f.name,
          type: f.type,
          visible: f.visible,
          enabled: f.visible,
          settings: f.settings,
          displayType: f.displayType,
        };
      });

      // add data to the reference object
      sourceData[source.id] = { ...source, filters: { items: sourceDataFilters } };

      return {
        name: source.id,
        type: source.type,
        muted: source.muted || false,
        settings: source.settings,
        volume: source.volume,
        syncOffset: source.syncOffset,
        deinterlaceMode: source.deinterlaceMode || EDeinterlaceMode.Disable,
        deinterlaceFieldOrder: source.deinterlaceFieldOrder || EDeinterlaceFieldOrder.Top,
        filters,
      };
    });

    // This ensures we have bound the source size callback
    // before creating any sources in OBS.
    this.sourcesService;

    const sources = obs.createSources(sourceCreateData);
    const promises: Promise<void>[] = [];
    let sourcesNotCreatedNames: string[] = [];

    if (sourceCreateData.length !== sources.length) {
      const sourcesNotCreated = sourceCreateData.filter(
        source => !sources.some(s => s.name === source.name),
      );

      sourcesNotCreatedNames = sourcesNotCreated.map(source => source.name);
      console.error(
        'Error during sources creation when loading scene collection.',
        JSON.stringify(sourcesNotCreatedNames.join(', ')),
      );

      this.sourcesService.missingInputs = sourcesNotCreated.map(
        source => this.sourcesService.sourceDisplayData[source.type]?.name,
      );

      if (context.loadSession?.strictCoordinateMigration) {
        throw new SceneCollectionMigrationError(
          `Could not create sources required for coordinate migration: ${sourcesNotCreatedNames.join(
            ', ',
          )}`,
        );
      }
    }

    sources.forEach(source => {
      const sourceInfo = sourceData[source.name];

      this.sourcesService.addSource(source, sourceInfo.name, {
        channel: sourceInfo.channel,
        propertiesManager: sourceInfo.propertiesManager,
        propertiesManagerSettings: sourceInfo.propertiesManagerSettings || {},
        deinterlaceMode: sourceInfo.deinterlaceMode,
        deinterlaceFieldOrder: sourceInfo.deinterlaceFieldOrder,
      });

      if (source.audioMixers) {
        const audioSource = this.audioService.views.getSource(sourceInfo.id);
        if (audioSource) {
          audioSource.setMul(sourceInfo.volume != null ? sourceInfo.volume : 1);

          const defaultMonitoring =
            (source.id as TSourceType) === 'browser_source'
              ? obs.EMonitoringType.MonitoringOnly
              : obs.EMonitoringType.None;

          audioSource.setSettings({
            forceMono: defaultTo(sourceInfo.forceMono, false),
            syncOffset: AudioService.timeSpecToMs(
              defaultTo(sourceInfo.syncOffset, { sec: 0, nsec: 0 }),
            ),
            audioMixers: defaultTo(sourceInfo.audioMixers, 255),
            monitoringType: restoreMonitoringType(
              defaultTo(sourceInfo.monitoringType, defaultMonitoring),
              !sourceInfo.monitoringDisabled,
            ),
          });
          audioSource.setHidden(!!sourceInfo.mixerHidden);
        }
      }

      if (sourceInfo.hotkeys) {
        if (sourcesNotCreatedNames.length > 0 && sourcesNotCreatedNames.includes(sourceInfo.id)) {
          console.error('Attempting to load hotkey for not created source:', sourceInfo.id);
        }

        promises.push(
          sourceInfo.hotkeys.load({
            sourceId: sourceInfo.id,
            loadSession: context.loadSession,
          }),
        );
      }

      this.sourceFiltersService.loadFilterData(sourceInfo.id, sourceInfo.filters.items);
    });

    await Promise.all(promises);
  }

  migrate(version: number) {
    // migrate audio sources names
    if (version < 3) {
      this.data.items.forEach(source => {
        const desktopDeviceMatch = /^DesktopAudioDevice(\d)$/.exec(source.name);
        if (desktopDeviceMatch) {
          const index = parseInt(desktopDeviceMatch[1], 10);
          // tslint:disable-next-line:prefer-template
          source.name = 'Desktop Audio' + (index > 1 ? ' ' + index : '');
          return;
        }

        const auxDeviceMatch = /^AuxAudioDevice(\d)$/.exec(source.name);
        if (auxDeviceMatch) {
          const index = parseInt(auxDeviceMatch[1], 10);
          // tslint:disable-next-line:prefer-template
          source.name = 'Mic/Aux' + (index > 1 ? ' ' + index : '');
          return;
        }
      });
    }

    // Migrate media sources to turn off HW decoding. This property previously
    // had no effect and now it does, so to make sure nothing changes, we are
    // reverting this flag to false for everyone.
    if (version < 4) {
      this.data.items.forEach(source => {
        if (source.type === 'ffmpeg_source') {
          source.settings.hw_decode = false;
        }
      });
    }
    if (version < 5) {
      this.data.items.forEach(source => {
        if (source.type === 'av_capture_input') {
          source.type = 'macos_avcapture';
        }
      });
    }
  }
}
