import { useEffect, useRef, useState } from 'react';
import cloneDeep from 'lodash/cloneDeep';
import { message } from 'antd';
import { Services } from '../../service-provider';
import { useVuex } from '../../hooks';
import { $t } from '../../../services/i18n';
import { getResource } from '../../../services/core/injector';
import { IWidgetApiSettings, IWidgetData, WidgetSettingsService } from '../../../services/widgets';
import { onUnload } from '../../../util/unload';

export type TWidgetLoadingState = 'pending' | 'success' | 'fail';

/**
 * Production toasts of the widget editor (vue-toasted, bottom-center, 3s, singleton)
 */
export function showWidgetToast(msg: string) {
  message.destroy();
  message.error(msg, 3);
}

/**
 * Data layer of the widget editor.
 *
 * Port of `WidgetSettings.vue.ts` + the data parts of `WidgetEditor.vue.ts`: the data is fetched
 * and saved through the `WidgetSettingsService` of the widget (exactly like production),
 * so the requests and payloads are the same as the Vue editor.
 *
 *  - local editable copy of the data, saved with a 500ms debounce
 *  - server updates (`dataUpdated`) replace the local copy only when no save is pending
 *  - the widget source is refreshed after a server update
 *  - a failed save restores the last saved data and shows a toast
 *  - a preview source exists while the editor is open
 */
export function useWidgetSettings<TData extends IWidgetData = IWidgetData>(
  sourceId: string,
  serviceName: string,
  /** arguments of `getMetadata()`; the metadata is fetched again when they change */
  metadataArgs: unknown[] = [],
) {
  const { WidgetsService, SourcesService, WindowsService } = Services;
  const service = getResource<WidgetSettingsService<TData>>(serviceName);

  const [wData, setWData] = useState<TData | null>(null);
  const [requestState, setRequestState] = useState<TWidgetLoadingState>('pending');
  const [metadata, setMetadata] = useState<Dictionary<any>>({});
  const [apiSettings, setApiSettings] = useState<IWidgetApiSettings | null>(null);
  const [previewSourceId, setPreviewSourceId] = useState<string | null>(null);

  const wDataRef = useRef<TData | null>(null);
  const lastSavedRef = useRef<TData | null>(null);
  const pendingRequestsRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  const { isSaving, loadingState } = useVuex(() => ({
    isSaving: service.state.pendingRequests > 0,
    loadingState: service.state.loadingState,
  }));

  function setLocalData(data: TData) {
    wDataRef.current = data;
    setWData(data);
  }

  function getWidget() {
    return WidgetsService.views.getWidgetSource(sourceId);
  }

  async function fetchData() {
    try {
      const data = await service.actions.return.fetchData();
      if (!isMountedRef.current) return;
      lastSavedRef.current = cloneDeep(data);
      setLocalData(cloneDeep(data));
      setRequestState('success');
    } catch (e: unknown) {
      console.error('Something failed on widget settings fetch', e);
      if (isMountedRef.current) setRequestState('fail');
    }
  }

  function dataUpdatedHandler(data: TData) {
    lastSavedRef.current = cloneDeep(data);
    if (pendingRequestsRef.current || timerRef.current !== null) return;
    setLocalData(cloneDeep(data));
    getWidget()?.refresh();
  }

  async function flushSave() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const current = wDataRef.current;
    if (!current) return;
    pendingRequestsRef.current++;
    try {
      await service.actions.return.saveSettings(cloneDeep(current.settings));
      if (isMountedRef.current) setRequestState('success');
    } catch (e: unknown) {
      const errorMessage =
        (e as { message?: string })?.message || $t('Save failed, something went wrong.');
      pendingRequestsRef.current--;
      if (isMountedRef.current) {
        if (lastSavedRef.current) dataUpdatedHandler(lastSavedRef.current);
        setRequestState('fail');
      }
      showWidgetToast(errorMessage);
      return;
    }
    pendingRequestsRef.current--;
  }

  /** Same as `@Debounce(500) save()` of the Vue editor */
  function save() {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      flushSave();
    }, 500);
  }

  /** Change the local copy of the settings and schedule saving */
  function updateSettings(patch: Partial<TData['settings']>) {
    const base = wDataRef.current;
    if (!base) return;
    setLocalData({ ...base, settings: { ...base.settings, ...patch } });
    save();
  }

  /** Change the local copy of the data with a mutator and schedule saving */
  function updateData(mutator: (draft: TData) => void) {
    const base = wDataRef.current;
    if (!base) return;
    const next = cloneDeep(base);
    mutator(next);
    setLocalData(next);
    save();
  }

  function retryDataFetch() {
    service.actions.fetchData();
    fetchData();
  }

  useEffect(() => {
    isMountedRef.current = true;

    service.actions.return.getApiSettings().then(s => isMountedRef.current && setApiSettings(s));

    fetchData();

    // create a temporary previewSource while the window is shown
    const widget = getWidget();
    if (widget) setPreviewSourceId(widget.createPreviewSource().sourceId);
    const destroyPreview = () => getWidget()?.destroyPreviewSource();
    const cancelUnload = onUnload(destroyPreview);

    const dataUpdatedSub = service.dataUpdated.subscribe(dataUpdatedHandler);

    // close the window if source has been deleted
    const sourceRemovedSub = SourcesService.sourceRemoved.subscribe(source => {
      if (source.sourceId === sourceId) WindowsService.actions.closeChildWindow();
    });

    return () => {
      isMountedRef.current = false;
      dataUpdatedSub.unsubscribe();
      sourceRemovedSub.unsubscribe();
      if (timerRef.current !== null) flushSave();
      destroyPreview();
      cancelUnload();
    };
  }, []);

  const metadataArgsKey = JSON.stringify(metadataArgs);
  useEffect(() => {
    ((service.actions.return as any).getMetadata(...metadataArgs) as Promise<Dictionary<any>>).then(
      m => isMountedRef.current && setMetadata(m),
    );
  }, [metadataArgsKey]);

  return {
    service,
    wData,
    loaded: !!wData,
    loadingFailed: !wData && (requestState === 'fail' || loadingState === 'fail'),
    requestState,
    isSaving,
    metadata,
    apiSettings,
    previewSourceId,
    save,
    flushSave,
    updateSettings,
    updateData,
    retryDataFetch,
  };
}

export type TWidgetSettings<TData extends IWidgetData = IWidgetData> = ReturnType<
  typeof useWidgetSettings
> & { wData: TData | null };

/**
 * Binds a form group to a settings field (`vModel` + `onInput={() => this.save()}` in Vue)
 */
export function bindField<TSettings>(s: TWidgetSettings, field: keyof TSettings) {
  return {
    value: (s.wData?.settings as any)?.[field],
    onChange: (value: any) => s.updateSettings({ [field]: value } as any),
  };
}
