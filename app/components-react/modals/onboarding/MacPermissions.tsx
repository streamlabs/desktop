import React, { useEffect, useState } from 'react';
import { Button } from 'antd';
import { $t } from 'services/i18n';
import { Services } from 'components-react/service-provider';
import type { IPermissionsStatus } from 'services/mac-permissions';
import styles from './Common.m.less';
import { Header, IOnboardingStepProps } from './Onboarding';

export function MacPermissions(p: IOnboardingStepProps) {
  const { MacPermissionsService, OnboardingV2Service } = Services;
  const [permissions, setPermissions] = useState<IPermissionsStatus>({
    micPermission: false,
    webcamPermission: false,
  });

  useEffect(() => {
    let active = true;
    let receivedUpdate = false;

    const sub = MacPermissionsService.permissionsUpdated.subscribe(perms => {
      receivedUpdate = true;
      setPermissions(perms);
    });

    // A permission event is newer than this snapshot, so a late snapshot must not overwrite it
    MacPermissionsService.actions.return.getPermissionsStatus().then(perms => {
      if (active && !receivedUpdate) setPermissions(perms);
    });

    MacPermissionsService.actions.requestPermissions();

    return () => {
      active = false;
      sub.unsubscribe();
    };
  }, []);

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
