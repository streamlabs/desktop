import { click, clickWhenDisplayed, focusMain, waitForDisplayed } from './core';
import { setTemporaryRecordingPath } from './settings/settings';
import { sleep } from '../sleep';
import { showPage } from './navigation';

export async function startRecording() {
  await click('.record-button');
  await waitForDisplayed('.record-button.active');
}

export async function stopRecording() {
  await click('.record-button');
  await waitForDisplayed('.record-button:not(.active)', { timeout: 15000 });
}

/**
 * Open recording history once the completion notice reaches the notification queue.
 */
export async function openRecordingHistoryFromNotification() {
  await focusMain();
  // Audio and replay-buffer notices can each occupy the notification area for eight seconds.
  await clickWhenDisplayed('span=A new Recording has been completed. Click for more info', {
    timeout: 20000,
  });
  await waitForDisplayed('h1=Recordings', { timeout: 10000 });
}

/**
 * Record a short clip into a temporary folder and open the Recordings page,
 * ready for the upload actions.
 */
export async function recordClip() {
  await setTemporaryRecordingPath(false);
  await focusMain();
  await startRecording();
  await sleep(2000);
  await stopRecording();

  await showPage('Recordings');
  await waitForDisplayed('[data-test=filename]', { timeout: 15000 });
}

/**
 * Open the upload form for the first recording from its platform action.
 * @param platform - the platform icon to click
 * @param formName - the data-name of the form inside the popup
 */
export async function showUploadForm(platform: 'youtube' | 'x-twitter', formName: string) {
  await click(`i.icon-${platform}`);
  await waitForDisplayed(`[data-role="form"][data-name="${formName}"]`, { timeout: 15000 });
}
