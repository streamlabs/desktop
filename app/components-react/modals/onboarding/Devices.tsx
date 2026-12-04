import { Button } from 'antd';
import cx from 'classnames';
import { useVuex } from 'components-react/hooks';
import { Services } from 'components-react/service-provider';
import Display from 'components-react/shared/Display';
import { ListInput } from 'components-react/shared/inputs';
import Form from 'components-react/shared/inputs/Form';
import React, { useEffect, useRef, useState } from 'react';
import { Volmeter2d } from 'services/audio/volmeter-2d';
import { $t } from 'services/i18n';
import { getOS, OS } from 'util/operating-systems';
import { isGHubWebcam, openInGHub } from 'util/ghub';
import { ERenderingMode } from '../../../../obs-api';
import styles from './Common.m.less';
import { Header } from './Onboarding';

export function Devices() {
  const { DefaultHardwareService } = Services;

  const {
    videoDevices,
    audioDevices,
    selectedAudioDevice,
    selectedVideoDevice,
    selectedVideoSource,
  } = useVuex(() => ({
    videoDevices: DefaultHardwareService.videoDevices.map(device => ({
      label: device.description,
      value: device.id,
    })),
    audioDevices: DefaultHardwareService.audioDevices.map(device => ({
      label: device.description,
      value: device.id,
    })),
    selectedVideoDevice: DefaultHardwareService.state.defaultVideoDevice,
    selectedAudioDevice: DefaultHardwareService.state.defaultAudioDevice,
    selectedVideoSource: DefaultHardwareService.selectedVideoSource,
  }));

  // Set up temporary sources
  useEffect(() => {
    DefaultHardwareService.createTemporarySources();

    if (!selectedVideoDevice && videoDevices.length) {
      DefaultHardwareService.actions.setDefault('video', videoDevices[0].value);
    }

    return () => {
      DefaultHardwareService.actions.clearTemporarySources();
    };
  }, []);

  async function configureInGHub() {
    // Disable the source so that G HUB can take control of it, and enable it afterwards.
    // On macOS, this is not necessary since the camera feed is shared with all apps at once.
    const isWin = getOS() === OS.Windows;

    if (isWin) selectedVideoSource?.toggleActivateDevice();
    await openInGHub(selectedVideoDevice);
    if (isWin) selectedVideoSource?.toggleActivateDevice();
  }

  function setDevice(type: 'video' | 'audio') {
    return (value: string) => {
      DefaultHardwareService.actions.setDefault(type, value);
    };
  }

  return (
    <div className={styles.stepContainer}>
      <Header
        title={$t('Set Up Your Mic & Webcam')}
        description={$t('Connect your most essential devices now or later on')}
      />
      <div className={styles.devices}>
        <DisplaySection />
        <div className={styles.devicesPicker}>
          <Form layout="vertical">
            <ListInput
              label={$t('Webcam')}
              options={videoDevices}
              value={selectedVideoDevice}
              onChange={setDevice('video')}
              style={{ width: 200, marginBottom: 0 }}
            />
            {selectedVideoDevice && selectedVideoSource && isGHubWebcam(selectedVideoDevice) && (
              <Button onClick={configureInGHub} style={{ marginTop: 8 }}>
                {$t('Configure in G HUB')}
              </Button>
            )}
            <ListInput
              label={$t('Microphone')}
              options={audioDevices}
              value={selectedAudioDevice}
              onChange={setDevice('audio')}
              style={{ width: 200, marginTop: 24 }}
            />
          </Form>
        </div>
      </div>
    </div>
  );
}

function DisplaySection() {
  const { DefaultHardwareService } = Services;
  const v = useVuex(() => ({
    videoDevices: DefaultHardwareService.videoDevices,
    selectedVideoSource: DefaultHardwareService.selectedVideoSource,
    selectedAudioSource: DefaultHardwareService.selectedAudioSource,
  }));
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Delay rendering the display so it doesn't appear before the modal finishes zooming in
  const [displayReady, setDisplayReady] = useState(false);
  useEffect(() => {
    const timeout = setTimeout(() => setDisplayReady(true), 200);
    return () => clearTimeout(timeout);
  }, []);

  // Set up volmeter
  useEffect(() => {
    if (canvasRef.current && v.selectedAudioSource) {
      const volmeter2d = new Volmeter2d(v.selectedAudioSource, canvasRef.current);

      return () => volmeter2d.destroy();
    }
  }, [canvasRef.current, v.selectedAudioSource]);

  if (v.selectedVideoSource && v.videoDevices.length) {
    return (
      <div className={styles.devicesDisplay}>
        <div className={cx(styles.devicesDisplayWrapper)}>
          {displayReady && (
            <Display
              sourceId={v.selectedVideoSource.sourceId}
              renderingMode={ERenderingMode.OBS_MAIN_RENDERING}
              isModal
            />
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 8 }}>
          <canvas ref={canvasRef} style={{ backgroundColor: 'var(--border)', width: '100%' }} />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.placeholder}>
      <span>{$t('No webcam detected')}</span>
    </div>
  );
}
