import { getContext, TExecutionContext } from '../webdriver';
import { TPlatform } from '../../../app/services/platforms';
import {
  ITestUser,
  ITestUserFeatures,
  reserveUserFromPool,
  logIn as userLogin,
} from '../webdriver/user';
import { click, clickButton, focusWindow, getClient } from './core';
import { fillForm } from './forms';
import { showSettingsWindow } from './settings/settings';

type TAccountRenderer = 'worker' | 'main' | 'child';

export function logIn(
  platform: TPlatform = 'twitch',
  features?: ITestUserFeatures, // if not set, pick a random user's account from user-pool
  waitForUI = true,
  isOnboardingTest = false,
) {
  return userLogin(getContext(), platform, features, waitForUI, isOnboardingTest);
}

export async function setUpSyntheticTwitchAccount(
  t: TExecutionContext,
  tier: 'free' | 'ultra',
  ...renderers: [TAccountRenderer, ...TAccountRenderer[]]
) {
  const client = getClient();
  const initialWindow = await client.getWindowHandle();
  try {
    for (const renderer of renderers) {
      if (!(await focusWindow(renderer))) throw new Error(`Could not find the ${renderer} window`);
      const handle = await client.getWindowHandle();
      t.teardown(async () => {
        const currentWindow = await client.getWindowHandle();
        try {
          await client.switchToWindow(handle);
          await client.execute(() => (window as any).restoreSyntheticTwitchAccount?.());
        } finally {
          await client.switchToWindow(currentWindow);
        }
      });
      await client.execute(tier => {
        const win = window as any;
        const user = win.servicesManager.getResource('UserService');
        const original = user.state;
        win.restoreSyntheticTwitchAccount ??= () => {
          user.state = original;
          delete win.restoreSyntheticTwitchAccount;
        };
        // The setter updates this renderer's Vuex state so login and downgrade watchers see it.
        user.state = {
          ...original,
          isPrime: tier === 'ultra',
          tier,
          loginValidated: true,
          auth: {
            primaryPlatform: 'twitch',
            widgetToken: 'synthetic',
            platforms: { twitch: { type: 'twitch', id: 'synthetic', username: 'synthetic' } },
          },
        };
      }, tier);
    }
  } finally {
    await client.switchToWindow(initialWindow);
  }
}

export async function addCustomDestination(
  t: TExecutionContext,
  destName?: string,
  testUser?: ITestUser,
) {
  const user = testUser ?? (await reserveUserFromPool(t, 'twitch'));
  const name = destName ?? 'MyCustomDest';

  // add new destination
  await showSettingsWindow('Stream');
  await click('span=Add Custom Destination');

  await fillForm({
    name,
    url: 'rtmp://live.twitch.tv/app/',
    streamKey: user.streamKey,
  });
  await clickButton('Save');

  return { user, name };
}
