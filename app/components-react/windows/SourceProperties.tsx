import { Alert, Button } from 'antd';
import React, { useMemo, useState } from 'react';
import { cameraErrorCode, cameraFailureAdvice, cameraFailureMessage } from 'services/camera-status';
import { $t } from 'services/i18n';
import { TObsFormData } from '../../components/obs/inputs/ObsInput';
import { isGHubWebcam, openInGHub } from '../../util/ghub';
import { byOS, getOS, OS } from '../../util/operating-systems';
import { assertIsDefined } from '../../util/properties-type-guards';
import { useVuex } from '../hooks';
import { useSubscription } from '../hooks/useSubscription';
import { IObsFormProps, ObsForm } from '../obs/ObsForm';
import { Services } from '../service-provider';
import Display from '../shared/Display';
import { ModalLayout } from '../shared/ModalLayout';
import InputWrapper from '../shared/inputs/InputWrapper';

export default function SourceProperties() {
  const {
    WindowsService,
    SourcesService,
    EditorCommandsService,
    UsageStatisticsService,
    CameraStatusService,
  } = Services;

  // get source
  const source = useMemo(() => {
    const { sourceId } = WindowsService.getChildWindowQueryParams();
    return SourcesService.views.getSource(sourceId);
  }, []);

  // define reactive variables
  const [properties, setProperties] = useState(() =>
    source ? source.getPropertiesFormData() : [],
  );
  const cameraError = useVuex(() => source && CameraStatusService.state.errors[source.sourceId]);

  // close the window if the source has been deleted
  useSubscription(SourcesService.sourceRemoved, removedSource => {
    if (!source || removedSource.sourceId !== source.sourceId) return;
    WindowsService.actions.closeChildWindow();
  });

  // update properties state if the source has been changed
  useSubscription(SourcesService.sourceUpdated, updatedSource => {
    if (!source || updatedSource.sourceId !== source.sourceId) return;
    setProperties(source.getPropertiesFormData());
  });

  function onChangeHandler(formData: TObsFormData, changedInd: number) {
    assertIsDefined(source);

    if (formData[changedInd].name === 'video_config') {
      UsageStatisticsService.actions.recordFeatureUsage('DShowConfigureVideo');
    }

    // save source settings
    EditorCommandsService.executeCommand('EditSourcePropertiesCommand', source.sourceId, [
      formData[changedInd],
    ]);
  }

  const videoDevice =
    source &&
    byOS({
      [OS.Windows]: source.type === 'dshow_input' && source.getSettings().video_device_id,
      [OS.Mac]: source.type === 'macos_avcapture' && source.getSettings().device,
    });
  const isSupportedWebcam = isGHubWebcam(videoDevice);

  // make the URL field debounced for the browser_source
  const extraProps: IObsFormProps['extraProps'] = {};
  if (source && source.type === 'browser_source') {
    extraProps['url'] = { debounce: 1000 };
  }

  async function configureInGHub() {
    // Disable the source so that G HUB can take control of it, and enable it afterwards.
    // On macOS, this is not necessary since the camera feed is shared with all apps at once.
    const isWin = getOS() === OS.Windows;

    if (isWin) source?.toggleActivateDevice();
    await openInGHub(videoDevice);
    if (isWin) source?.toggleActivateDevice();
  }

  // show the G HUB button between "Deactivate" and "Configure Video" on Windows,
  // and just below the "Device" dropdown on Mac
  const ghubAnchor = byOS({ [OS.Windows]: 'activate', [OS.Mac]: 'device' });
  if (isSupportedWebcam && ghubAnchor) {
    extraProps[ghubAnchor] = {
      renderAfter: (
        <InputWrapper>
          <Button onClick={configureInGHub}>{$t('Configure in G HUB')}</Button>
        </InputWrapper>
      ),
    };
  }

  return (
    <ModalLayout
      scrollable
      fixedChild={source && <Display sourceId={source.sourceId} style={{ position: 'relative' }} />}
    >
      {cameraError && source && (
        <Alert
          type="warning"
          showIcon
          message={cameraFailureMessage(cameraError, source.name, $t)}
          description={
            <>
              <p>{cameraFailureAdvice(cameraError, $t)}</p>
              {cameraError.deviceName && (
                <p>{$t('Device: %{device}', { device: cameraError.deviceName })}</p>
              )}
              {!!cameraError.errorCode && (
                <details>
                  <summary>{$t('Technical details')}</summary>
                  {$t('Windows error: %{code}', { code: cameraErrorCode(cameraError) })}
                </details>
              )}
            </>
          }
          style={{ marginBottom: 16 }}
        />
      )}
      <ObsForm
        value={properties}
        onChange={onChangeHandler}
        extraProps={extraProps}
        layout="horizontal"
      />
    </ModalLayout>
  );
}
