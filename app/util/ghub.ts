import { shell, getCurrentWindow } from '@electron/remote';
import { getOS, OS } from 'util/operating-systems';

// vid-pid pairs of Logitech devices that can be configured in Logitech G HUB
const SUPPORTED_WEBCAMS: Set<string> = new Set([
  '0x046d-0x0943',
  '0x046d-0x0946',
  '0x046d-0x0919',
  '0x046d-0x0944',
  '0x046d-0x091d',
  '0x046d-0x085e',
  '0x046d-0x086b',
  '0x046d-0x082d',
  '0x046d-0x0892',
  '0x046d-0x08e5',
  '0x046d-0x085c',
  '0x046d-0x0883',
  '0x046d-0x0894',
  '0x046d-0x091b',
  '0x046d-0x091c',
]);

const SUPPORTED_MICS: Set<string> = new Set(['0x046d-0x0afc']);

/**
 * Returns the vid and pid (e.g. `0x046d-0x0943`) from a device id string
 */
export function parseId(id?: string) {
  if (!id) return '';
  // Windows id strings have a lot of elements but we want to pull the vid and pid
  const match = id.match(/vid_([\w\d]+)&pid_([\w\d]+)/i);
  if (match) {
    const [_, vid, pid] = [...match];
    return `0x${vid}-0x${pid}`.toLowerCase();
  }

  // macOS USB unique ids are `0x` + location id + 4 hex digit vid + 4 hex digit pid
  const macMatch = id.match(/^0x[0-9a-f]+([0-9a-f]{4})([0-9a-f]{4})$/i);
  if (macMatch) return `0x${macMatch[1]}-0x${macMatch[2]}`.toLowerCase();

  return '';
}

export function isGHubWebcam(deviceId?: string) {
  return SUPPORTED_WEBCAMS.has(parseId(deviceId));
}

export function isGHubMic(deviceId?: string) {
  return SUPPORTED_MICS.has(parseId(deviceId));
}

/** Opens the device's settings page in Logitech G HUB. */
export async function openInGHub(deviceId: string) {
  shell.openExternal(`lghubapp://devices/${parseId(deviceId)}/default`);

  if (getOS() === OS.Windows) {
    // Give G HUB a moment to release the device before reacquiring it.
    return new Promise<void>(resolve => {
      getCurrentWindow().once('focus', () => setTimeout(resolve, 500));
    });
  }

  return Promise.resolve();
}
