import { skipCheckingErrorsInLog, test, useWebdriver } from '../../helpers/webdriver';
import {
  click,
  clickButton,
  focusChild,
  focusMain,
  focusWindow,
  getClient,
  isDisplayed,
  waitForDisplayed,
} from '../../helpers/modules/core';
import { toggleDualOutputMode } from '../../helpers/modules/dual-output';
import { assertFormContains, fillForm } from '../../helpers/modules/forms';
import { showSettingsWindow } from '../../helpers/modules/settings/settings';
import { clickGoLive } from '../../helpers/modules/streaming';

// eslint-disable-next-line react-hooks/rules-of-hooks
useWebdriver();

interface IStartedIngest {
  context: string;
  server: string;
  key: string;
}

async function setUpAccount(isPrime: boolean) {
  const client = getClient();
  await focusWindow('worker');
  await client.execute(() => {
    const manager = (window as any).servicesManager;
    const restream = manager.getResource('RestreamService');
    const twitch = manager.getResource('TwitchService');
    const fetchIngestServers = restream.fetchIngestServers;
    const checkIsLive = restream.checkIsLive;
    const prepopulateInfo = twitch.prepopulateInfo;
    restream.fetchIngestServers = () => Promise.resolve({ servers: [] });
    restream.checkIsLive = () => Promise.resolve(false);
    twitch.prepopulateInfo = () => Promise.resolve();
    (window as any).restoreCustomIngestAccountServices = () => {
      restream.fetchIngestServers = fetchIngestServers;
      restream.checkIsLive = checkIsLive;
      twitch.prepopulateInfo = prepopulateInfo;
    };
  });
  for (const windowName of ['worker', 'main', 'child']) {
    await focusWindow(windowName);
    await client.execute(isPrime => {
      const user = (window as any).servicesManager.getResource('UserService');
      const originalState = user.state;
      user.state = {
        ...originalState,
        isPrime,
        tier: isPrime ? 'ultra' : 'free',
        loginValidated: true,
        auth: {
          primaryPlatform: 'twitch',
          widgetToken: 'synthetic',
          platforms: { twitch: { type: 'twitch', id: 'synthetic', username: 'synthetic' } },
        },
      };
      (window as any).restoreCustomIngestUser = () => {
        user.state = originalState;
        delete (window as any).restoreCustomIngestUser;
      };
    }, isPrime);
  }
  await focusWindow('worker');
  await client.execute(() => {
    const manager = (window as any).servicesManager;
    const settings = manager.getResource('StreamSettingsService');
    settings.setSettings({ protectedModeEnabled: true, warnNoVideoSources: false });
    manager
      .getResource('SettingsService')
      .setSettingValue('General', 'WarnBeforeStartingStream', false);
  });
  await focusMain();
}

async function restoreAccount() {
  await focusWindow('worker');
  await getClient().execute(() => (window as any).restoreCustomIngestAccountServices?.());
  for (const windowName of ['child', 'main', 'worker']) {
    await focusWindow(windowName);
    await getClient().execute(() => (window as any).restoreCustomIngestUser?.());
  }
  await focusMain();
}

async function openCustomIngestSettings() {
  await showSettingsWindow('Stream');
  await focusChild();
  await waitForDisplayed('a=Stream to custom ingest', { timeout: 10000 });
  await click('a=Stream to custom ingest');
  await waitForDisplayed('button=Use recommended settings');
}

test('Custom Ingest starts both outputs on Ultra and blocks Go Live after a downgrade', async t => {
  const client = getClient();
  const singleServer = 'rtmp://127.0.0.1/single';
  const horizontalServer = 'rtmp://live.twitch.tv/app';
  const verticalServer = 'rtmp://127.0.0.1/vertical';
  const verticalFields = {
    customIngestVerticalServer: verticalServer,
    customIngestVerticalKey: 'vertical-test-key',
  };

  try {
    await setUpAccount(true);
    await focusWindow('worker');
    await client.execute(() => {
      const manager = (window as any).servicesManager;
      const streaming = manager.getResource('StreamingService');
      const restream = manager.getResource('RestreamService');
      const settings = manager.getResource('StreamSettingsService');
      const remote = (window as any).require('@electron/remote');
      const handleStartStreaming = streaming.handleStartStreaming;
      const setPlatformSettings = streaming.setPlatformSettings;
      const checkStatus = restream.checkStatus;
      const showGoLiveWindow = streaming.showGoLiveWindow;
      const outputs: IStartedIngest[] = [];
      const unexpectedCalls: string[] = [];
      (window as any).customIngestResults = { outputs, unexpectedCalls };

      settings.setSettings({
        goLiveSettings: {
          platforms: { twitch: { enabled: true, display: 'both' } },
          customDestinations: [
            {
              name: 'Saved recommended destination',
              url: 'rtmp://127.0.0.1/recommended',
              streamKey: 'recommended-test-key',
              enabled: true,
              display: 'vertical',
            },
          ],
          advancedMode: false,
        },
      });

      // Read the configured native service at the start boundary, then drive the same
      // signal path that starts the companion output without publishing an RTMP stream.
      streaming.startStreamingOutput = (context: string) => {
        const { server, key } = streaming.contexts[context].streaming.service.settings;
        outputs.push({ context, server, key });
        void streaming.handleStreamingSignal({ signal: 'start' }, context);
      };
      streaming.handleStartStreaming = () => streaming.resolveStartStreaming();
      streaming.setPlatformSettings = () => {
        unexpectedCalls.push('platform setup');
        return Promise.reject(new Error('Unexpected platform setup'));
      };
      restream.checkStatus = () => {
        unexpectedCalls.push('restream setup');
        return Promise.reject(new Error('Unexpected restream setup'));
      };
      streaming.showGoLiveWindow = () => unexpectedCalls.push('Go Live window');
      (window as any).clearCustomIngestOutputs = () => {
        for (const display of ['horizontal', 'vertical']) {
          streaming.SET_STREAMING_STATUS('offline', display, new Date().toISOString());
        }
        if (
          typeof streaming.powerSaveId === 'number' &&
          remote.powerSaveBlocker.isStarted(streaming.powerSaveId)
        ) {
          remote.powerSaveBlocker.stop(streaming.powerSaveId);
        }
        return streaming
          .handleDestroyOutputContexts('horizontal', true)
          .then(() => streaming.handleDestroyOutputContexts('vertical', true));
      };
      (window as any).restoreCustomIngestOutputServices = () => {
        streaming.handleStartStreaming = handleStartStreaming;
        streaming.setPlatformSettings = setPlatformSettings;
        restream.checkStatus = checkStatus;
        streaming.showGoLiveWindow = showGoLiveWindow;
        if (outputs.length) return (window as any).clearCustomIngestOutputs();
      };
    });

    await toggleDualOutputMode();
    await openCustomIngestSettings();
    await waitForDisplayed('[data-name="customIngestVerticalServer"]');
    await fillForm({ server: singleServer, key: 'single-test-key' });
    await click('h2=Horizontal Custom Ingest');
    await focusWindow('worker');
    const incompleteSetup = await client.execute(() => {
      const manager = (window as any).servicesManager;
      const streaming = manager.getResource('StreamingService');
      const notifications = manager.getResource('NotificationsService');
      const errorType = (attempt: Promise<unknown>) =>
        attempt.then(
          (): null => null,
          (error: { type?: string }) => error?.type ?? null,
        );
      return errorType(streaming.goLive()).then(goLiveError =>
        errorType(streaming.toggleStreaming(undefined, true)).then(forceStartError => ({
          goLiveError,
          forceStartError,
          outputCount: (window as any).customIngestResults.outputs.length,
          warnedAboutVertical: notifications.state.notifications.some(
            ({ message }: { message: string }) => message.includes('for the Vertical output'),
          ),
        })),
      );
    });
    t.deepEqual(incompleteSetup, {
      goLiveError: 'DUAL_OUTPUT_SETUP_FAILED',
      forceStartError: 'DUAL_OUTPUT_SETUP_FAILED',
      outputCount: 0,
      warnedAboutVertical: true,
    });
    await focusChild();
    await fillForm(verticalFields);
    await click('h2=Vertical Custom Ingest');
    await clickButton('Close');
    await focusMain();
    t.true(await isDisplayed('#vertical-display'));

    await toggleDualOutputMode(false);
    await waitForDisplayed('#vertical-display', { reverse: true });
    await showSettingsWindow('Stream', async () => {
      t.false(await isDisplayed('[data-name="customIngestVerticalServer"]'));
      await clickButton('Close');
    });
    await clickGoLive();
    await focusWindow('worker');
    await client.waitUntil(
      () => client.execute(() => (window as any).customIngestResults.outputs.length === 1),
      { timeout: 10000, timeoutMsg: 'Single Output did not start directly from Custom Ingest' },
    );
    await client.execute(() => (window as any).clearCustomIngestOutputs());

    await toggleDualOutputMode();
    await showSettingsWindow('Stream', async () => {
      await assertFormContains(verticalFields);
      await fillForm({ server: horizontalServer, key: 'horizontal-test-key' });
      await click('h2=Horizontal Custom Ingest');
      await clickButton('Close');
    });
    await clickGoLive();
    await focusWindow('worker');
    await client.waitUntil(
      () => client.execute(() => (window as any).customIngestResults.outputs.length === 3),
      { timeout: 10000, timeoutMsg: 'Dual Output did not start both configured custom ingests' },
    );
    const { outputs, unexpectedCalls } = await client.execute(
      () =>
        (window as any).customIngestResults as {
          outputs: IStartedIngest[];
          unexpectedCalls: string[];
        },
    );
    t.deepEqual(outputs.slice(0, 1), [
      { context: 'horizontal', server: singleServer, key: 'single-test-key' },
    ]);
    t.deepEqual(
      outputs.slice(1).sort((a, b) => a.context.localeCompare(b.context)),
      [
        { context: 'horizontal', server: horizontalServer, key: 'horizontal-test-key' },
        { context: 'vertical', server: verticalServer, key: 'vertical-test-key' },
      ],
    );
    t.deepEqual(unexpectedCalls, []);

    await client.execute(() => (window as any).clearCustomIngestOutputs());
    await focusMain();
    await showSettingsWindow('Stream', async () => {
      await fillForm({ server: singleServer, key: 'single-test-key' });
      await clickButton('Close');
    });
    await focusWindow('worker');
    await client.execute(() => {
      const user = (window as any).servicesManager.getResource('UserService');
      user.validatePrimeStatus({ is_prime: false, tier: 'free', expires_soon: false });
    });
    await focusMain();
    await client.waitUntil(
      () =>
        client.execute(() => {
          const user = (window as any).servicesManager.getResource('UserService');
          return user.views.isLoggedIn && !user.views.isPrime;
        }),
      { timeout: 5000, timeoutMsg: 'The Ultra downgrade did not reach the main window' },
    );
    t.true(await isDisplayed('#vertical-display'), 'Dual Output remains selected after downgrade');
    skipCheckingErrorsInLog(); // The worker logs the expected rejection from the Go Live button.
    await clickGoLive();
    await focusWindow('worker');
    await client.waitUntil(
      () =>
        client.execute(() => {
          const notifications = (window as any).servicesManager.getResource('NotificationsService');
          return notifications.state.notifications.some(
            ({ message }: { message: string }) =>
              message ===
              'Dual Output with Custom Ingest requires Ultra. Turn off Dual Output to stream horizontally.',
          );
        }),
      { timeout: 5000, timeoutMsg: 'Go Live did not explain how to continue after losing Ultra' },
    );
    const downgradedStarts = await client.execute(() => {
      const streaming = (window as any).servicesManager.getResource('StreamingService');
      const results = (window as any).customIngestResults;
      const errorType = (attempt: Promise<unknown>) =>
        attempt.then(
          (): null => null,
          (error: { type?: string }) => error?.type ?? null,
        );
      return errorType(streaming.goLive()).then(goLiveError =>
        errorType(streaming.toggleStreaming(undefined, true)).then(forceStartError => ({
          goLiveError,
          forceStartError,
          outputCount: results.outputs.length,
          unexpectedCalls: results.unexpectedCalls,
        })),
      );
    });
    t.deepEqual(downgradedStarts, {
      goLiveError: 'DUAL_OUTPUT_SETUP_FAILED',
      forceStartError: 'DUAL_OUTPUT_SETUP_FAILED',
      outputCount: 3,
      unexpectedCalls: [],
    });

    await toggleDualOutputMode(false);
    await waitForDisplayed('#vertical-display', { reverse: true });
    await clickGoLive();
    await focusWindow('worker');
    await client.waitUntil(
      () => client.execute(() => (window as any).customIngestResults.outputs.length === 4),
      { timeout: 10000, timeoutMsg: 'Custom Ingest did not start after turning Dual Output off' },
    );
    const recoveryOutput = await client.execute(
      () => (window as any).customIngestResults.outputs[3] as IStartedIngest,
    );
    t.deepEqual(recoveryOutput, {
      context: 'horizontal',
      server: singleServer,
      key: 'single-test-key',
    });

    await client.execute(() => (window as any).clearCustomIngestOutputs());
    await focusMain();
    await showSettingsWindow('Stream', async () => {
      await clickButton('Use recommended settings');
      await waitForDisplayed('span=Saved recommended destination');
      t.false(await isDisplayed('[data-name="customIngestVerticalServer"]'));
      await clickButton('Close');
    });
    await focusWindow('worker');
    const managedSelection = await client.execute(() => {
      const settings = (window as any).servicesManager.getResource('StreamSettingsService');
      const { platforms, customDestinations } = settings.state.goLiveSettings;
      return { twitch: platforms.twitch, destination: customDestinations[0] };
    });
    t.deepEqual(managedSelection, {
      twitch: { enabled: true, display: 'both' },
      destination: {
        name: 'Saved recommended destination',
        url: 'rtmp://127.0.0.1/recommended',
        streamKey: 'recommended-test-key',
        enabled: true,
        display: 'vertical',
      },
    });
  } finally {
    await focusWindow('worker');
    await client.execute(() => (window as any).restoreCustomIngestOutputServices?.());
    await restoreAccount();
  }
});

test('Non-Ultra Custom Ingest disables Dual Output and prevents re-enabling it', async t => {
  try {
    await setUpAccount(false);
    await toggleDualOutputMode();
    await openCustomIngestSettings();
    t.false(await isDisplayed('[data-name="customIngestVerticalServer"]'));
    await clickButton('Close');
    await focusMain();
    await waitForDisplayed('#vertical-display', { reverse: true });

    await toggleDualOutputMode(false);
    await focusWindow('worker');
    const client = getClient();
    await client.waitUntil(
      () =>
        client.execute(() => {
          const notifications = (window as any).servicesManager.getResource('NotificationsService');
          return notifications.state.notifications.some(({ message }: { message: string }) =>
            message.includes('Unable to start Dual Output'),
          );
        }),
      { timeout: 5000, timeoutMsg: 'The non-Ultra Custom Ingest toggle did not show its warning' },
    );
    await focusMain();
    t.false(await isDisplayed('#vertical-display'));
  } finally {
    await restoreAccount();
  }
});
