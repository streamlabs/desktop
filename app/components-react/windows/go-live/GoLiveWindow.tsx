import React, { useCallback, useEffect, useRef, useState } from 'react';
import styles from './GoLive.m.less';
import { WindowsService } from 'services/windows';
import {
  SettingsService,
  EIncompatibleRestreamCodec,
  incompatibleRestreamCodecs,
  IPlatformCodecIncompatibility,
  videoCodecLabel,
} from 'services/settings';
import { getPlatformService } from 'services/platforms';
import { RestreamService } from 'services/restream';
import { ModalLayout } from '../../shared/ModalLayout';
import { Button } from 'antd';
import { alertInfo } from '../../modals';
import { Services } from '../../service-provider';
import GoLiveSettings from './GoLiveSettings';
import { $t } from '../../../services/i18n';
import GoLiveChecklist from './GoLiveChecklist';
import Form from '../../shared/inputs/Form';
import Animation from 'rc-animate';
import { useGoLiveSettings, useGoLiveSettingsRoot } from './useGoLiveSettings';
import { inject } from 'slap';
import RecordingSwitcher from './RecordingSwitcher';
import { promptAction } from 'components-react/modals';
import TwitterInput from './Twitter';
import { useVuex } from 'components-react/hooks';
import GoLiveAutoOptimizer from './GoLiveAutoOptimizer';
import { VideoSettingsService } from 'services/settings-v2/video';
import { StreamSettingsService } from 'services/settings/streaming';

export default function GoLiveWindow() {
  const { lifecycle, form } = useGoLiveSettingsRoot().extend(module => ({
    destroy() {
      void Services.AutoOptimizerService.actions.return.closeFromHost('go-live');
      // clear failed checks and warnings on window close
      if (module.checklist.startVideoTransmission !== 'done') {
        Services.StreamingService.actions.resetInfo();
      }
    },
  }));

  const shouldShowSettings = ['empty', 'prepopulate', 'waitForNewSettings'].includes(lifecycle);
  const shouldShowChecklist = ['runChecklist', 'live'].includes(lifecycle);
  const optimizerOpen = useVuex(() => Services.AutoOptimizerService.views.isOpenFor('go-live'));

  return (
    <ModalLayout
      footer={<ModalFooter />}
      hideFooter={optimizerOpen}
      bodyStyle={{ position: 'relative' }}
      className={styles.goLiveWindow}
    >
      {optimizerOpen ? (
        <GoLiveAutoOptimizer />
      ) : (
        <Form
          form={form!}
          style={{ position: 'relative', height: '100%' }}
          layout="horizontal"
          name="editStreamForm"
        >
          <Animation transitionName={shouldShowChecklist ? 'slideright' : ''}>
            {/* STEP 1 - FILL OUT THE SETTINGS FORM */}
            {shouldShowSettings && <GoLiveSettings key={'settings'} />}

            {/* STEP 2 - RUN THE CHECKLIST */}
            {shouldShowChecklist && <GoLiveChecklist className={styles.page} key={'checklist'} />}
          </Animation>
        </Form>
      )}
    </ModalLayout>
  );
}

function ModalFooter() {
  const {
    error,
    goLive,
    confirmGoLive,
    close,
    goBackToSettings,
    isLoading,
    isDualOutputMode,
    isPrime,
    isStreamShiftMode,
    hasIncompatibleCodec,
    codec,
    forceStreamShiftGoLive,
    goLiveWithDefaultCodec,
    showSettings,
    showVideoSettings,
    setStreamShift,
    clearStreamShiftPending,
    getPlatformCodecIncompatibility,
    hasValidDisplayAssignment,
    shouldShowConfirm,
    shouldShowGoBackButton,
    shouldShowRecordingSwitcher,
    isHorizontalAspectRatioMismatched,
    isVerticalAspectRatioMismatched,
    recordWhenStreaming,
  } = useGoLiveSettings().extend(module => ({
    windowsService: inject(WindowsService),
    settingsService: inject(SettingsService),
    restreamService: inject(RestreamService),
    videoSettingsService: inject(VideoSettingsService),
    streamSettingsService: inject(StreamSettingsService),

    close() {
      this.windowsService.actions.closeChildWindow();
    },

    goBackToSettings() {
      module.prepopulate();
    },

    get streamShiftStatus() {
      return module.streamShiftStatus;
    },

    get recordWhenStreaming() {
      return this.streamSettingsService.views.settings.recordWhenStreaming;
    },

    async forceStreamShiftGoLive() {
      this.restreamService.actions.forceStreamShiftGoLive();
    },

    get hasIncompatibleCodec() {
      return (
        module.codec &&
        Object.values(EIncompatibleRestreamCodec).includes(
          module.codec as EIncompatibleRestreamCodec,
        ) &&
        module.shouldSetupRestream
      );
    },

    get shouldShowConfirm() {
      return ['prepopulate', 'waitForNewSettings'].includes(module.lifecycle);
    },

    get shouldShowGoBackButton() {
      return (
        module.lifecycle === 'runChecklist' &&
        module.error &&
        module.checklist.startVideoTransmission !== 'done'
      );
    },

    get shouldShowRecordingSwitcher() {
      return ['empty', 'prepopulate', 'waitForNewSettings'].includes(module.lifecycle);
    },

    get isHorizontalAspectRatioMismatched() {
      return (
        this.videoSettingsService.baseResolutions.horizontal.baseWidth *
          this.videoSettingsService.outputResolutions.horizontal.outputHeight !==
        this.videoSettingsService.outputResolutions.horizontal.outputWidth *
          this.videoSettingsService.baseResolutions.horizontal.baseHeight
      );
    },

    get isVerticalAspectRatioMismatched() {
      // Only check vertical aspect ratio mismatch in dual output mode
      if (!module.isDualOutputMode) return false;

      return (
        this.videoSettingsService.baseResolutions.vertical.baseWidth *
          this.videoSettingsService.outputResolutions.vertical.outputHeight !==
        this.videoSettingsService.outputResolutions.vertical.outputWidth *
          this.videoSettingsService.baseResolutions.vertical.baseHeight
      );
    },

    async goLiveWithDefaultCodec() {
      this.settingsService.actions.setDefaultVideoEncoder();
      // A loaded optimized profile was fetched for the previous encoder; drop it. A profile
      // fetch still in flight can restore it, so goLive also skips any profile fetched for
      // a different encoder than the one that will start.
      module.updateSettings({ optimizedProfile: undefined });
      return module.confirmGoLive();
    },

    /**
     * Checked against the platforms toggled in this window, which may not be saved yet.
     * StreamingService.goLive repeats the check for starts that skip this window.
     */
    getPlatformCodecIncompatibility(): Promise<IPlatformCodecIncompatibility | null> {
      return Services.StreamingService.actions.return.getPlatformCodecIncompatibility(
        module.state.enabledPlatforms,
      );
    },

    showSettings() {
      this.settingsService.actions.showSettings('Output');
    },

    showVideoSettings() {
      this.settingsService.actions.showSettings('Video');
    },

    clearStreamShiftPending() {
      this.restreamService.actions.setStreamShiftStatus('inactive');
    },
  }));

  const [isCoolingDown, setIsCoolingDown] = useState(false);
  const isStreamShiftPromptShown = useRef(false);

  const promptDualOutputDisplays = useCallback(() => {
    alertInfo({
      name: 'dual-output-info-alert',
      text: $t(
        'To use Dual Output you must stream to at least one horizontal and one vertical platform.',
      ),
    });
  }, []);

  const promptUseDefaultCodec = useCallback(async () => {
    // If the user is not live but has an incompatible codec, prompt to change codec
    let message = $t(
      '%{videoCodec} codec is not supported for Multistream. Would you like to proceed with the H.264 codec or select another codec?',
      { videoCodec: incompatibleRestreamCodecs(codec as EIncompatibleRestreamCodec) },
    );

    if (isStreamShiftMode) {
      message = $t(
        '%{videoCodec} codec is not supported for Stream Shift. Would you like to proceed with the H.264 codec or select another codec?',
        {
          videoCodec:
            incompatibleRestreamCodecs(codec as EIncompatibleRestreamCodec) ?? $t('Video'),
        },
      );
    }

    if (isDualOutputMode) {
      message = $t(
        '%{videoCodec} codec is not supported for Dual Output streaming to more than two destinations. Would you like to proceed with the H.264 codec or select another codec?',
        {
          videoCodec:
            incompatibleRestreamCodecs(codec as EIncompatibleRestreamCodec) ?? $t('Video'),
        },
      );
    }

    await promptAction({
      title: $t('Incompatible Codec Detected'),
      message,
      btnText: $t('Use H.264 Codec'),
      fn: () => void goLiveWithDefaultCodec(),
      cancelBtnText: $t('Cancel'),
      cancelBtnPosition: 'left',
      secondaryActionText: $t('Select Codec'),
      secondaryActionFn: showSettings,
    });
  }, [isStreamShiftMode, isDualOutputMode, codec, goLiveWithDefaultCodec, showSettings]);

  const promptPlatformCodec = useCallback(
    async ({ platform, codec, supportedCodecs }: IPlatformCodecIncompatibility) => {
      const params = {
        videoCodec: videoCodecLabel(codec),
        platformName: getPlatformService(platform).displayName,
      };
      // "Use H.264 Codec" switches to x264, so only offer it when the platform takes H.264.
      const canUseDefaultCodec = supportedCodecs.includes('h264');

      await promptAction({
        title: $t('Incompatible Codec Detected'),
        message: canUseDefaultCodec
          ? $t(
              '%{videoCodec} codec is not supported by %{platformName}. Would you like to proceed with the H.264 codec or select another codec?',
              params,
            )
          : $t(
              '%{videoCodec} codec is not supported by %{platformName}. Please select another codec.',
              params,
            ),
        btnText: canUseDefaultCodec ? $t('Use H.264 Codec') : $t('Select Codec'),
        fn: canUseDefaultCodec ? () => void goLiveWithDefaultCodec() : showSettings,
        cancelBtnText: $t('Cancel'),
        cancelBtnPosition: 'left',
        ...(canUseDefaultCodec
          ? { secondaryActionText: $t('Select Codec'), secondaryActionFn: showSettings }
          : {}),
      });
    },
    [goLiveWithDefaultCodec, showSettings],
  );

  const promptMismatchAspectRatio = useCallback(async () => {
    let message = '';

    if (isHorizontalAspectRatioMismatched && recordWhenStreaming) {
      message = $t(
        'Your base (canvas) resolution and output (scaled) resolution have different aspect ratios, which will cause your recording and stream to appear stretched or distorted. Would you like to continue anyway?',
      );
    } else if (isHorizontalAspectRatioMismatched) {
      message = $t(
        'Your horizontal base (canvas) resolution and output (scaled) resolution have different aspect ratios, which will cause your stream to appear stretched or distorted. Would you like to continue anyway?',
      );
    } else if (isVerticalAspectRatioMismatched) {
      message = $t(
        'Your vertical base (canvas) resolution and output (scaled) resolution have different aspect ratios, which will cause your stream to appear stretched or distorted. Would you like to continue anyway?',
      );
    } else {
      message = $t(
        'Your base (canvas) resolution and output (scaled) resolution have different aspect ratios.',
      );
    }

    await promptAction({
      title: $t('Mismatched Aspect Ratio'),
      message,
      btnText: $t('Continue'),
      fn: () => {
        confirmGoLive();
      },
      cancelBtnText: $t('Cancel'),
      cancelBtnPosition: 'left',
      secondaryActionText: $t('Update Resolution'),
      secondaryActionFn: showVideoSettings,
    });
  }, [
    confirmGoLive,
    showVideoSettings,
    recordWhenStreaming,
    isHorizontalAspectRatioMismatched,
    isVerticalAspectRatioMismatched,
  ]);

  const promptStreamShift = useCallback(async () => {
    isStreamShiftPromptShown.current = true;
    await promptAction({
      title: $t('Another stream detected'),
      message: $t(
        'A stream on another device has been detected. Would you like to switch your stream to Streamlabs Desktop? If you do not wish to continue this stream, please end it from the current streaming source. If you\'re sure you\'re not live and it has been incorrectly detected, choose "Force Start" below.',
      ),
      btnText: $t('Switch to Streamlabs Desktop'),
      fn: () => {
        isStreamShiftPromptShown.current = false;
        if (hasIncompatibleCodec) {
          promptUseDefaultCodec();
        } else {
          setStreamShift(true);
          // Close only after go live function has finished because closing the window destroys the Go Live form state,
          // which stops the function prematurely because the values no longer exist.
          goLive().then(() => close());
        }
      },
      cancelBtnText: $t('Cancel'),
      cancelBtnPosition: 'left',
      cancelFn: () => {
        isStreamShiftPromptShown.current = false;
        clearStreamShiftPending();
        close();
      },
      secondaryActionText: $t('Force Start'),
      secondaryActionFn: async () => {
        isStreamShiftPromptShown.current = false;
        setStreamShift(false);
        setIsCoolingDown(true);
        await forceStreamShiftGoLive();
      },
      maskClosable: false,
    });
  }, [
    isStreamShiftPromptShown,
    hasIncompatibleCodec,
    setStreamShift,
    close,
    forceStreamShiftGoLive,
    promptUseDefaultCodec,
    clearStreamShiftPending,
  ]);

  // When the streaming service detects an active stream on another device, show the prompt
  // Note: `promptStreamShift` is intentionally left out of the dependency array to avoid multiple prompts on window load
  useEffect(() => {
    // Prompt the user to switch to Streamlabs Desktop if a stream is detected on another device
    if (Services.RestreamService.views.streamShiftStatus === 'pending') {
      promptStreamShift();
    }

    const isLive = Services.RestreamService.isLive.subscribe(isLive => {
      if (isLive && !isStreamShiftPromptShown.current) {
        promptStreamShift();
      }
    });

    return () => isLive.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isCoolingDown) return;

    const timer = setTimeout(() => {
      setIsCoolingDown(false);
    }, 3000);

    return () => clearTimeout(timer);
  }, [isCoolingDown]);

  const handleGoLive = useCallback(async () => {
    // Check to see if the user has at least one horizontal and one vertical target
    if (!hasValidDisplayAssignment) {
      promptDualOutputDisplays();
      return;
    }

    const hasAspectRatioMismatch =
      isHorizontalAspectRatioMismatched || isVerticalAspectRatioMismatched;

    // Check for incompatible codec before going live (non-stream-shift case)
    // Check for aspect ratio mismatch also so the aspect ratio is still checked
    if (hasIncompatibleCodec && !hasAspectRatioMismatch) {
      await promptUseDefaultCodec();
      return;
    }

    // Platforms whose ingest rejects the codec without OBS knowing (e.g. Kick and HEVC)
    const platformCodecIncompatibility = await getPlatformCodecIncompatibility();
    if (platformCodecIncompatibility) {
      await promptPlatformCodec(platformCodecIncompatibility);
      return;
    }

    if (hasAspectRatioMismatch) {
      await promptMismatchAspectRatio();
      return;
    }

    // StreamingService performs the Stream Shift check. This confirmation may
    // open Auto Optimizer first when the Go Live settings are eligible.
    await confirmGoLive();
  }, [
    isPrime,
    hasValidDisplayAssignment,
    hasIncompatibleCodec,
    promptUseDefaultCodec,
    getPlatformCodecIncompatibility,
    promptPlatformCodec,
    isHorizontalAspectRatioMismatched,
    isVerticalAspectRatioMismatched,
    promptMismatchAspectRatio,
    confirmGoLive,
  ]);

  return (
    <Form layout={'inline'}>
      <div className={styles.goLiveFooter}>
        <TwitterInput />
        {shouldShowRecordingSwitcher && shouldShowConfirm && (
          <RecordingSwitcher showRecordingToggle={true} />
        )}
      </div>
      {/* CLOSE BUTTON */}
      <Button onClick={close}>{$t('Close')}</Button>

      {/* GO BACK BUTTON */}
      {shouldShowGoBackButton && (
        <Button onClick={goBackToSettings}>{$t('Go back to settings')}</Button>
      )}

      {/* GO LIVE BUTTON */}
      {shouldShowConfirm && (
        <Button
          data-name="confirmGoLiveBtn"
          type="primary"
          onClick={handleGoLive}
          disabled={isLoading || !!error || isCoolingDown}
          className={styles.confirmBtn}
        >
          {isCoolingDown ? <i className="fa fa-spinner fa-pulse" /> : $t('Confirm & Go Live')}
        </Button>
      )}
    </Form>
  );
}
