import { focusMain, focusWindow, getClient } from '../../helpers/modules/core';
import { test, useWebdriver } from '../../helpers/webdriver';

// eslint-disable-next-line react-hooks/rules-of-hooks
useWebdriver({ restartAppAfterEachTest: false });

interface IFailureResult {
  attempts: string[];
  stopped: boolean[];
  reports: { display: string; message: string }[];
  destroyed: string[];
  blockerReleased: boolean;
  rejectedWithOriginalError: boolean;
}

test('Custom Ingest aborts startup if Ultra expires while pending canvas changes flush', async t => {
  t.true(await focusWindow('worker'));
  try {
    const result = await getClient().execute(() => {
      const streaming = (window as any).servicesManager.getResource('StreamingService');
      const { powerSaveBlocker } = require('@electron/remote');
      let isPrime = true;
      let flushes = 0;
      let outputStarts = 0;
      const warnings: string[] = [];
      const fixture: any = {
        views: { isCustomIngestDualOutput: true, isDualOutputMode: true },
        streamSettingsService: {
          protectedModeEnabled: false,
          settings: { streamType: 'rtmp_custom', warnBeforeStartingStream: false },
          views: {
            get isCustomIngestDualOutputEligible() {
              return isPrime;
            },
          },
        },
        videoSettingsService: {
          flushPendingCanvasSettings: () =>
            Promise.resolve().then(() => {
              flushes++;
              isPrime = false;
            }),
        },
        notificationsService: {
          push: ({ message }: { message: string }) => warnings.push(message),
        },
        getOutputStreamSettings: () => ({ server: 'rtmp://127.0.0.1/live', key: 'test' }),
        RESET_STREAM_INFO: (): void => undefined,
        SET_ENHANCED_BROADCASTING: (): void => undefined,
        getStreamingAudioTrack: () => 1,
        createStreaming: () => startUnexpectedOutput(),
        validateOrCreateOutputInstance: () => startUnexpectedOutput(),
      };
      Object.setPrototypeOf(fixture, Object.getPrototypeOf(streaming));
      function startUnexpectedOutput() {
        outputStarts++;
        fixture.resolveStartStreaming();
        return Promise.resolve();
      }
      return (fixture.finishStartStreaming() as Promise<unknown>).then(
        () => capture(),
        (error: { type?: string }) => capture(error?.type),
      );
      function capture(errorType?: string) {
        const acquiredBlocker = typeof fixture.powerSaveId === 'number';
        if (acquiredBlocker && powerSaveBlocker.isStarted(fixture.powerSaveId)) {
          powerSaveBlocker.stop(fixture.powerSaveId);
        }
        return { flushes, outputStarts, acquiredBlocker, warnings, errorType };
      }
    });
    t.is(result.flushes, 1);
    t.is(result.errorType, 'DUAL_OUTPUT_SETUP_FAILED');
    t.is(result.warnings.length, 1);
    t.is(result.outputStarts, 0);
    t.false(result.acquiredBlocker);
  } finally {
    await focusMain();
  }
});

for (const failedDisplay of ['vertical', 'horizontal'] as const) {
  test(`Custom Ingest releases a failed ${failedDisplay} startup`, async t => {
    t.true(await focusWindow('worker'));
    try {
      const result = (await getClient().executeAsync((display: typeof failedDisplay, done) => {
        const streaming = (window as any).servicesManager.getResource('StreamingService');
        const { powerSaveBlocker } = require('@electron/remote');
        const attempts: string[] = [];
        const stopped: boolean[] = [];
        const reports: IFailureResult['reports'] = [];
        const destroyed: string[] = [];
        const error = display === 'vertical' ? new Error('Vertical setup failed') : undefined;
        const fixture: any = {
          views: { isCustomIngestDualOutput: true },
          state: {
            status: { horizontal: { streaming: 'offline' }, vertical: { streaming: 'offline' } },
          },
          contexts: {
            horizontal: { streaming: {} },
            vertical: { streaming: { stop: (force: boolean) => stopped.push(force) } },
          },
          streamSettingsService: {
            settings: { warnBeforeStartingStream: false },
            views: { isCustomIngestDualOutputEligible: true },
          },
          outputSettingsService: {
            getSettings: () => ({ mode: 'Simple' }),
            getStreamingSettings: () => ({}),
          },
          getStreamingAudioTrack: () => 1,
          getOutputStreamSettings: () => ({ server: 'rtmp://127.0.0.1/live', key: 'test' }),
          validateOutputInstance: (_mode: string, context: string) => context === 'horizontal',
          updateOutputEncoderSettings: () => Promise.resolve(),
          destroyOutputContextIfExists: () => Promise.resolve(),
          handleDestroyOutputContexts(context: string) {
            destroyed.push(context);
            return Promise.resolve();
          },
          configureStreamingService: (): void => undefined,
          startStreamingOutput(context: string) {
            attempts.push(context);
            throw error;
          },
          createStreaming({ output }: { output: string }) {
            attempts.push(output);
            if (display === 'vertical') return Promise.reject(error);
            fixture.state.status.vertical.streaming = 'starting';
            return fixture.handleStartDualOutputStream(
              'start',
              'vertical',
              new Date().toISOString(),
            );
          },
          createOBSError(
            _type: string,
            context: string,
            _signal: string,
            _code: number,
            message: string,
          ) {
            reports.push({ display: context, message });
          },
        };
        Object.setPrototypeOf(fixture, Object.getPrototypeOf(streaming));

        const finish = (rejected: boolean, cause: unknown) => {
          const blockerReleased = !powerSaveBlocker.isStarted(fixture.powerSaveId);
          if (!blockerReleased) powerSaveBlocker.stop(fixture.powerSaveId);
          done({
            attempts,
            stopped,
            reports,
            destroyed,
            blockerReleased,
            rejectedWithOriginalError: rejected && cause === error,
          });
        };
        fixture.finishStartStreamingWithReservation(true).then(
          () => finish(false, undefined),
          (cause: unknown) => finish(true, cause),
        );
      }, failedDisplay)) as IFailureResult;

      t.deepEqual(
        result.attempts,
        failedDisplay === 'vertical' ? ['vertical'] : ['vertical', 'horizontal'],
      );
      t.deepEqual(result.stopped, failedDisplay === 'vertical' ? [] : [true]);
      t.deepEqual(result.destroyed, [failedDisplay]);
      t.deepEqual(
        result.reports.map(({ display }) => display),
        [failedDisplay],
      );
      t.truthy(result.reports[0]?.message);
      t.true(result.blockerReleased);
      t.true(result.rejectedWithOriginalError);
    } finally {
      await focusMain();
    }
  });
}
