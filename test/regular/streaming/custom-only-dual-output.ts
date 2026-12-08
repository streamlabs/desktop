import {
  clickButton,
  dismissAlert,
  focusChild,
  focusMain,
  focusWindow,
  getClient,
  waitForDisplayed,
} from '../../helpers/modules/core';
import { assertFormContains, fillForm } from '../../helpers/modules/forms';
import { test, useWebdriver } from '../../helpers/webdriver';

// eslint-disable-next-line react-hooks/rules-of-hooks
useWebdriver();

test('Ultra Dual Output reopens and confirms Go Live with only custom destinations', async t => {
  const client = getClient();
  const openGoLive = async () => {
    t.true(await focusWindow('worker'));
    await client.execute(() => {
      (window as any).servicesManager.getResource('StreamingService').showGoLiveWindow();
    });
    t.true(await focusChild());
    await client.$('[data-name="confirmGoLiveBtn"]').waitForEnabled({ timeout: 10000 });
  };

  try {
    for (const windowName of ['worker', 'child']) {
      t.true(await focusWindow(windowName));
      await client.execute(() => {
        const manager = (window as any).servicesManager;
        const user = manager.getResource('UserService');
        const dualOutput = manager.getResource('DualOutputService');
        const twitch = manager.getResource('TwitchService');
        const userState = Object.getOwnPropertyDescriptor(user, 'state');
        const dualOutputState = Object.getOwnPropertyDescriptor(dualOutput, 'state');
        const fetchGame = twitch.fetchGame;

        Object.defineProperty(user, 'state', {
          configurable: true,
          value: {
            ...user.state,
            isPrime: true,
            loginValidated: true,
            auth: {
              primaryPlatform: 'twitch',
              widgetToken: 'synthetic',
              platforms: {
                twitch: { type: 'twitch', id: 'synthetic', username: 'synthetic' },
              },
            },
          },
        });
        Object.defineProperty(dualOutput, 'state', {
          configurable: true,
          value: { ...dualOutput.state, dualOutputMode: true },
        });
        twitch.fetchGame = () => Promise.resolve(undefined);

        (window as any).restoreCustomOnlyAccount = () => {
          if (userState) Object.defineProperty(user, 'state', userState);
          else delete user.state;
          if (dualOutputState) Object.defineProperty(dualOutput, 'state', dualOutputState);
          else delete dualOutput.state;
          twitch.fetchGame = fetchGame;
        };
      });
    }

    await focusWindow('worker');
    await client.execute(() => {
      const manager = (window as any).servicesManager;
      const streaming = manager.getResource('StreamingService');
      const settings = manager.getResource('StreamSettingsService');
      const optimizer = manager.getResource('AutoOptimizerService');
      const restream = manager.getResource('RestreamService');
      const twitch = manager.getResource('TwitchService');
      const prepopulate = twitch.prepopulateInfo;
      const finishStartStreaming = streaming.finishStartStreaming;
      const setPlatformSettings = streaming.setPlatformSettings;
      const setSettings = settings.setSettings;
      const checkStatus = restream.checkStatus;
      const interceptGoLive = optimizer.interceptGoLive;
      const checkIsLive = restream.checkIsLive;
      const { protectedModeEnabled, goLiveSettings } = settings.state;

      (window as any).restoreCustomOnlySettings = () => {
        twitch.prepopulateInfo = prepopulate;
        streaming.finishStartStreaming = finishStartStreaming;
        streaming.setPlatformSettings = setPlatformSettings;
        settings.setSettings = setSettings;
        restream.checkStatus = checkStatus;
        optimizer.interceptGoLive = interceptGoLive;
        restream.checkIsLive = checkIsLive;
        settings.setSettings({ protectedModeEnabled, goLiveSettings });
      };
      twitch.prepopulateInfo = () => Promise.resolve();
      optimizer.interceptGoLive = () => Promise.resolve(false);
      restream.checkIsLive = () => Promise.resolve(false);
      const output = { starts: 0, writes: [] as unknown[] };
      (window as any).customOnlyOutput = output;
      streaming.finishStartStreaming = () => {
        output.starts++;
        return Promise.resolve();
      };
      streaming.setPlatformSettings = () => Promise.reject(new Error('Unexpected platform setup'));
      restream.checkStatus = () => Promise.reject(new Error('Unexpected restream setup'));
      settings.setSettings = (patch: unknown, display?: string) => {
        if (display) output.writes.push({ display, patch });
        else setSettings.call(settings, patch);
      };
      settings.setSettings({
        protectedModeEnabled: true,
        goLiveSettings: {
          platforms: { twitch: { enabled: true, display: 'horizontal' } },
          customDestinations: [
            {
              name: 'HorizontalRTMP',
              url: 'rtmp://127.0.0.1/live',
              streamKey: 'horizontal-key',
              enabled: true,
              display: 'horizontal',
            },
            {
              name: 'VerticalRTMP',
              url: 'rtmp://127.0.0.1/live',
              streamKey: 'vertical-key',
              enabled: false,
              display: 'vertical',
            },
          ],
          advancedMode: false,
        },
      });
    });

    const customOnlyFields = {
      twitch: false,
      HorizontalRTMP: true,
      VerticalRTMP: true,
      HorizontalRTMPDisplay: 'horizontal',
      VerticalRTMPDisplay: 'vertical',
    };
    await openGoLive();
    await assertFormContains({ twitch: true, HorizontalRTMP: true, VerticalRTMP: false });
    // Click within one debounce window so the integration change cannot swallow the RTMP change.
    await client.execute(() => {
      document.querySelector<HTMLButtonElement>('button[data-name="VerticalRTMP"]')!.click();
      document.querySelector<HTMLButtonElement>('button[data-name="twitch"]')!.click();
    });
    await focusWindow('worker');
    await client.waitUntil(
      () =>
        client.execute(() => {
          const settings = (window as any).servicesManager.getResource('StreamSettingsService');
          return settings.state.goLiveSettings.platforms.twitch?.enabled === false;
        }),
      { timeout: 5000, timeoutMsg: 'Turning Twitch off did not save the custom-only selection' },
    );
    await focusChild();
    await assertFormContains(customOnlyFields);
    await clickButton('Close');
    await waitForDisplayed('[data-name="confirmGoLiveBtn"]', { reverse: true });
    await openGoLive();
    await assertFormContains(customOnlyFields);

    await fillForm({ VerticalRTMPDisplay: 'horizontal' });
    await clickButton('Confirm & Go Live');
    await dismissAlert('dual-output-info-alert', { timeout: 5000 });
    await fillForm({ VerticalRTMPDisplay: 'vertical' });
    await clickButton('Confirm & Go Live');

    await focusWindow('worker');
    await client.waitUntil(
      () => client.execute(() => (window as any).customOnlyOutput.starts === 1),
      {
        timeout: 5000,
        timeoutMsg: 'Go Live did not reach output startup',
      },
    );
    const writes = await client.execute(() => (window as any).customOnlyOutput.writes.splice(0));
    t.deepEqual(writes, [
      { display: 'horizontal', patch: { streamType: 'rtmp_custom' } },
      { display: 'horizontal', patch: { key: 'horizontal-key', server: 'rtmp://127.0.0.1/live' } },
      { display: 'vertical', patch: { streamType: 'rtmp_custom' } },
      { display: 'vertical', patch: { key: 'vertical-key', server: 'rtmp://127.0.0.1/live' } },
    ]);

    const unattended = await client.execute(() => {
      const manager = (window as any).servicesManager;
      manager.getResource('WindowsService').closeChildWindow();
      const streaming = manager.getResource('StreamingService');
      const settings = manager.getResource('StreamSettingsService');
      const saved = settings.state.goLiveSettings;
      const setError = streaming.setError;
      // The expected validation failure would otherwise open the Go Live error window.
      streaming.setError = (error: { type?: string }) => {
        if (error.type !== 'DUAL_OUTPUT_SETUP_FAILED') return setError.call(streaming, error);
      };
      settings.setSettings({
        goLiveSettings: {
          ...saved,
          customDestinations: saved.customDestinations.map(
            (destination: { display: string; enabled: boolean }) => ({
              ...destination,
              enabled: destination.display === 'horizontal',
            }),
          ),
        },
      });
      return streaming
        .goLive()
        .then(
          (): null => null,
          (error: { type?: string }) => error.type ?? null,
        )
        .then((errorType: string | null) => ({ errorType, ...(window as any).customOnlyOutput }))
        .finally(() => {
          streaming.setError = setError;
          settings.setSettings({ goLiveSettings: saved });
          streaming.resetInfo();
        });
    });
    t.deepEqual(unattended, { errorType: 'DUAL_OUTPUT_SETUP_FAILED', writes: [], starts: 1 });

    const fallback = await client.execute(() => {
      const manager = (window as any).servicesManager;
      const user = manager.getResource('UserService');
      const dualOutput = manager.getResource('DualOutputService');
      const streaming = manager.getResource('StreamingService');
      user.state.isPrime = false;
      const nonUltra = streaming.views.enabledPlatforms;
      user.state.isPrime = true;
      dualOutput.state.dualOutputMode = false;
      return { nonUltra, singleOutput: streaming.views.enabledPlatforms };
    });
    t.deepEqual(fallback, { nonUltra: ['twitch'], singleOutput: ['twitch'] });
  } finally {
    await focusWindow('worker');
    await client.execute(() => {
      (window as any).servicesManager.getResource('WindowsService').closeChildWindow();
      (window as any).restoreCustomOnlySettings?.();
      delete (window as any).restoreCustomOnlySettings;
      delete (window as any).customOnlyOutput;
    });
    for (const windowName of ['worker', 'child']) {
      await focusWindow(windowName);
      await client.execute(() => {
        (window as any).restoreCustomOnlyAccount?.();
        delete (window as any).restoreCustomOnlyAccount;
      });
    }
    await focusMain();
  }
});
