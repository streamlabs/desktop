import { $t } from 'services/i18n';
import {
  EIncompatibleRestreamCodec,
  incompatibleRestreamCodecs,
  IPlatformCodecIncompatibility,
  videoCodecLabel,
} from 'services/settings';
import { getPlatformService } from 'services/platforms';
import { promptAction } from 'components-react/modals';

/**
 * How far the output's aspect ratio may differ from the base canvas, as a fraction of the base
 * ratio, before it counts as mismatched. Output presets are rounded to whole pixels, so some
 * ordinary 16:9 ones are slightly off (1096x616 by 0.08%, 698x392 by 0.16%).
 */
const ASPECT_RATIO_TOLERANCE = 0.01;

/** A missing output dimension counts as no mismatch, since there is nothing to compare */
export function isAspectRatioMismatched(
  baseWidth: number,
  baseHeight: number,
  outputWidth?: number,
  outputHeight?: number,
): boolean {
  if (!outputWidth || !outputHeight) return false;
  const baseRatio = baseWidth / baseHeight;
  return Math.abs(baseRatio - outputWidth / outputHeight) / baseRatio > ASPECT_RATIO_TOLERANCE;
}

/**
 * A single check run before going live. Unlike `validate()` in the Go Live module, which can
 * only block with an error message, a preflight check can prompt the user and let them choose
 * whether to continue.
 */
export interface IPreflightCheck {
  name: string;
  /** Whether this check needs to prompt the user */
  shouldPrompt: boolean;
  /** Resolves true to continue to the next check, false to abort going live */
  prompt: () => Promise<boolean>;
}

/**
 * Run each check in order, prompting the user for any that apply.
 * Resolves true only if every prompt allowed going live to continue.
 */
export async function runPreflightChecklist(checks: IPreflightCheck[]): Promise<boolean> {
  for (const check of checks) {
    if (!check.shouldPrompt) continue;
    if (!(await check.prompt())) return false;
  }
  return true;
}

interface IPreflightPromptOptions {
  title: string;
  message: string;
  btnText?: string;
  cancelBtnPosition?: 'left' | 'right' | 'none';
  cancelBtnText?: string;
  secondaryActionText?: string;
  /** Called when the primary button is clicked. The checklist continues only after this resolves; if it throws or rejects, the checklist is aborted. */
  fn?: () => void | Promise<void>;
  /** Called when the secondary button is clicked. Always aborts the checklist. */
  secondaryActionFn?: () => unknown;
}

/**
 * Show a `promptAction` modal as a preflight step. The primary button continues the checklist;
 * the cancel button, secondary button, or closing the modal aborts it.
 */
export function preflightPrompt(options: IPreflightPromptOptions): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    // The first button clicked wins. The buttons stay clickable while the modal closes, so a
    // double click would otherwise run the action twice.
    let isHandled = false;

    // Primary button: continue only once the action succeeds
    async function confirm() {
      if (isHandled) return;
      isHandled = true;
      try {
        await options.fn?.();
        await modalClosed;
        resolve(true);
      } catch (e: unknown) {
        console.error(`Preflight action failed for "${options.title}"`, e);
        resolve(false);
      }
    }

    // The modal can also be dismissed with the close icon or by clicking the mask, which call no
    // handler. promptAction resolves after the close animation, after any button handler has
    // already run. So the fallback does nothing once a button was clicked, which matters while
    // the primary action is still running and may outlast the animation.
    const modalClosed = promptAction({
      ...options,
      fn: () => void confirm(),
      cancelFn: () => {
        if (isHandled) return;
        isHandled = true;
        resolve(false);
      },
      secondaryActionFn: options.secondaryActionFn
        ? () => {
            if (isHandled) return;
            isHandled = true;
            resolve(false);
            return options.secondaryActionFn?.();
          }
        : undefined,
    }).then(
      () => !isHandled && resolve(false),
      () => !isHandled && resolve(false),
    );
  });
}

export function incompatibleCodecPrompt(options: {
  codec: string | undefined;
  isStreamShiftMode: boolean;
  isDualOutputMode: boolean;
  useDefaultCodec: () => void;
  showSettings: () => void;
}): Promise<boolean> {
  const { codec, isStreamShiftMode, isDualOutputMode } = options;
  const videoCodec = incompatibleRestreamCodecs(codec as EIncompatibleRestreamCodec);

  // If the user is not live but has an incompatible codec, prompt to change codec
  let message = $t(
    '%{videoCodec} codec is not supported for Multistream. Would you like to proceed with the H.264 codec or select another codec?',
    { videoCodec },
  );

  if (isStreamShiftMode) {
    message = $t(
      '%{videoCodec} codec is not supported for Stream Shift. Would you like to proceed with the H.264 codec or select another codec?',
      { videoCodec: videoCodec ?? $t('Video') },
    );
  }

  if (isDualOutputMode) {
    message = $t(
      '%{videoCodec} codec is not supported for Dual Output streaming to more than two destinations. Would you like to proceed with the H.264 codec or select another codec?',
      { videoCodec: videoCodec ?? $t('Video') },
    );
  }

  return preflightPrompt({
    title: $t('Incompatible Codec Detected'),
    message,
    btnText: $t('Use H.264 Codec'),
    fn: options.useDefaultCodec,
    cancelBtnText: $t('Cancel'),
    cancelBtnPosition: 'left',
    secondaryActionText: $t('Select Codec'),
    secondaryActionFn: options.showSettings,
  });
}

export async function platformCodecPrompt(options: {
  incompatibility: IPlatformCodecIncompatibility;
  useDefaultCodec: () => void;
  showSettings: () => void;
}): Promise<boolean> {
  const { platform, codec, supportedCodecs } = options.incompatibility;
  const params = {
    videoCodec: videoCodecLabel(codec),
    platformName: getPlatformService(platform).displayName,
  };
  // "Use H.264 Codec" switches to x264, so only offer it when the platform takes H.264.
  const canUseDefaultCodec = supportedCodecs.includes('h264');

  if (!canUseDefaultCodec) {
    // The only way forward is to pick another codec, so this always aborts going live
    await promptAction({
      title: $t('Incompatible Codec Detected'),
      message: $t(
        '%{videoCodec} codec is not supported by %{platformName}. Please select another codec.',
        params,
      ),
      btnText: $t('Select Codec'),
      fn: options.showSettings,
      cancelBtnText: $t('Cancel'),
      cancelBtnPosition: 'left',
    });
    return false;
  }

  return preflightPrompt({
    title: $t('Incompatible Codec Detected'),
    message: $t(
      '%{videoCodec} codec is not supported by %{platformName}. Would you like to proceed with the H.264 codec or select another codec?',
      params,
    ),
    btnText: $t('Use H.264 Codec'),
    fn: options.useDefaultCodec,
    cancelBtnText: $t('Cancel'),
    cancelBtnPosition: 'left',
    secondaryActionText: $t('Select Codec'),
    secondaryActionFn: options.showSettings,
  });
}

export function mismatchAspectRatioPrompt(options: {
  isHorizontalAspectRatioMismatched: boolean;
  isVerticalAspectRatioMismatched: boolean;
  recordWhenStreaming: boolean;
  showVideoSettings: () => void;
}): Promise<boolean> {
  const {
    isHorizontalAspectRatioMismatched,
    isVerticalAspectRatioMismatched,
    recordWhenStreaming,
  } = options;
  let message = $t(
    'Your base (canvas) resolution and output (scaled) resolution have different aspect ratios.',
  );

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
  }

  return preflightPrompt({
    title: $t('Mismatched Aspect Ratio'),
    message,
    btnText: $t('Continue'),
    cancelBtnText: $t('Cancel'),
    cancelBtnPosition: 'left',
    secondaryActionText: $t('Update Resolution'),
    secondaryActionFn: options.showVideoSettings,
  });
}
