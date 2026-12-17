import React, { useEffect, useState } from 'react';
import { Button } from 'antd';
import * as remote from '@electron/remote';
import { $t } from 'services/i18n';
import { Services } from 'components-react/service-provider';
import type { IPermissionsStatus } from 'services/mac-permissions';
import styles from './Common.m.less';
import { Header, IOnboardingStepProps } from './Onboarding';

// The native request reports once for the webcam and once for the mic
const REQUEST_CALLBACK_COUNT = 2;

const PRIVACY_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security';

function openPrivacySettings(pane: 'Privacy_Camera' | 'Privacy_Microphone') {
  remote.shell.openExternal(`${PRIVACY_SETTINGS_URL}?${pane}`);
}

export function MacPermissions(p: IOnboardingStepProps) {
  const { MacPermissionsService, OnboardingV2Service } = Services;
  const [permissions, setPermissions] = useState<IPermissionsStatus>({
    micPermission: false,
    webcamPermission: false,
  });
  const [requestsAnswered, setRequestsAnswered] = useState(false);

  useEffect(() => {
    let active = true;
    let receivedUpdate = false;
    let callbacks = 0;

    const sub = MacPermissionsService.permissionsUpdated.subscribe(perms => {
      receivedUpdate = true;
      setPermissions(perms);
      // The first callback can carry a stale value for the permission still being asked about,
      // so a missing permission only means declined once both requests have answered
      callbacks += 1;
      if (callbacks >= REQUEST_CALLBACK_COUNT) setRequestsAnswered(true);
    });

    // A permission event is newer than this snapshot, so a late snapshot must not overwrite it
    MacPermissionsService.actions.return.getPermissionsStatus().then(perms => {
      if (active && !receivedUpdate) setPermissions(perms);
    });

    MacPermissionsService.actions.requestPermissions();

    // Re-read when the user comes back, e.g. from System Settings or a system dialog
    function refresh() {
      MacPermissionsService.actions.return.getPermissionsStatus().then(perms => {
        if (active) setPermissions(perms);
      });
    }
    window.addEventListener('focus', refresh);

    return () => {
      active = false;
      sub.unsubscribe();
      window.removeEventListener('focus', refresh);
    };
  }, []);

  const showSettingsHelp =
    requestsAnswered && (!permissions.webcamPermission || !permissions.micPermission);

  function permissionRow(label: string, granted: boolean) {
    return (
      <div>
        {label}
        {granted && <i className="fa fa-check" style={{ marginLeft: 8, color: '#80F5D2' }} />}
      </div>
    );
  }

  return (
    <div className={styles.stepContainer}>
      <Header
        title={$t('Grant Permissions')}
        description={$t(
          'Streamlabs needs additional permissions. Grant permissions in the pop-up dialogs to continue.',
        )}
      />
      <div style={{ fontSize: 16 }}>
        {permissionRow($t('Microphone'), permissions.micPermission)}
        {permissionRow($t('Webcam'), permissions.webcamPermission)}
      </div>
      {showSettingsHelp && (
        <>
          <span>
            {$t(
              'Access was declined. Enable Streamlabs Desktop in System Settings → Privacy & Security, then return here.',
            )}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            {!permissions.webcamPermission && (
              <Button onClick={() => openPrivacySettings('Privacy_Camera')}>
                {$t('Open Camera Settings')}
              </Button>
            )}
            {!permissions.micPermission && (
              <Button onClick={() => openPrivacySettings('Privacy_Microphone')}>
                {$t('Open Microphone Settings')}
              </Button>
            )}
          </div>
        </>
      )}
      {/* The footer's Continue button can't be disabled, so this step renders its own */}
      <Button
        type="primary"
        onClick={() => OnboardingV2Service.actions.takeStep()}
        disabled={!permissions.webcamPermission || !permissions.micPermission}
      >
        {$t('Continue')}
      </Button>
    </div>
  );
}
