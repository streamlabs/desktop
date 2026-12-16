import { test, useWebdriver } from '../../helpers/webdriver';
import { focusMain, focusWindow, getClient, isDisplayed } from '../../helpers/modules/core';
import { setUpSyntheticTwitchAccount } from '../../helpers/modules/user';

// This is the test harness, not a React hook.
// eslint-disable-next-line react-hooks/rules-of-hooks
useWebdriver();

test('Expanded Multichat handles unprotected destinations without a linked platform', async t => {
  // Start in unprotected mode before supplying the renderer-only account. Mounting
  // the dock must react to that account, without relying on a later mode change.
  t.true(await focusWindow('worker'));
  await getClient().execute(() => {
    const manager = (window as any).servicesManager;
    manager.getResource('StreamSettingsService').setSettings({
      streamType: 'rtmp_common',
      platform: 'youtube',
      protectedModeEnabled: false,
      key: 'synthetic-key',
    });
    manager.getResource('CustomizationService').setSettings({ dockCollapsed: false });
  });
  await focusMain();
  t.false(await isDisplayed('span=Your chat is currently offline'));
  await setUpSyntheticTwitchAccount(t, 'free', 'main');

  for (const destination of [
    { streamType: 'rtmp_common', platform: 'youtube' },
    { streamType: 'rtmp_custom', server: 'rtmp://example.invalid/live' },
  ]) {
    t.true(await focusWindow('worker'));
    await getClient().execute(destination => {
      const manager = (window as any).servicesManager;
      manager.getResource('StreamSettingsService').setSettings({
        ...destination,
        protectedModeEnabled: false,
        key: 'synthetic-key',
      });
      manager.getResource('CustomizationService').setSettings({ dockCollapsed: false });
    }, destination);
    await focusMain();
    await getClient().$('span=Your chat is currently offline').waitForDisplayed();
    t.true(await isDisplayed('span=Offline'), 'The expanded dock should render its header');
    t.false(await isDisplayed('a=Refresh Chat'), 'No linked-platform chat should be mounted');
    t.deepEqual(
      await getClient().execute(
        () =>
          (window as any).servicesManager.getResource('StreamingService').views.enabledPlatforms,
      ),
      [],
      'The fallback must work without inventing an enabled platform',
    );
  }
});
