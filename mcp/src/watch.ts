/**
 * Stream health watcher, served at GET /watch (http.ts). Hermes runs it with curl
 * (WATCH_COMMAND), so the watcher needs no runtime of its own and updates with this payload.
 * (It used to be a script run with the app's exe as Node, which packaged builds no longer
 * allow: their RunAsNode fuse is off.)
 *
 *   GET /watch                   ONE stable line now: HEALTHY / DEGRADED: ... / OFFLINE.
 *   GET /watch?until=degraded    Watch quietly; answer only when something needs attention,
 *                                with what was seen and the numbers. The agent runs it in the
 *                                background with notify-on-exit, so it wakes up in the chat the
 *                                moment the stream degrades.
 *
 * Health is measured over a few seconds from Streamlabs' raw frame counters (not the
 * since-go-live percentages). The lines are the ones the skill (skill-demo/SKILL.md) expects.
 */
import { DesktopClient } from './desktop/client.js';

/**
 * The terminal command the agent runs (background, notify on exit) to watch the stream. curl
 * itself, not the `stream-watch` launcher Connect Hermes installs: Hermes' terminal doesn't put
 * Hermes' bin folders on PATH, so the launcher isn't found by name ("command not found"). Git
 * Bash ships curl. Single quotes keep the "?" from being globbed and need no escaping in JSON.
 * skill-demo/SKILL.md spells out the same command.
 */
export const WATCH_COMMAND = "curl -sf --no-buffer 'http://127.0.0.1:28195/watch?until=degraded'";

const WINDOW_S = 6;
const DEGRADED_PCT = 2.0;
/** until=degraded: consecutive bad windows before waking the agent (one blip is not a problem). */
const CONFIRM_WINDOWS = 2;

type Cause = 'network' | 'encoder' | 'rendering' | null;

interface PerfState {
  numberEncodedFrames: number;
  numberDroppedFrames: number;
  numberSkippedFrames: number;
  numberRenderedFrames: number;
  numberLaggedFrames: number;
  streamingBandwidth?: number;
  CPU?: number;
}

interface Window {
  dropped: number;
  skipped: number;
  lagged: number;
  upload: number | null;
  cpu: number;
}

class Aborted extends Error {}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Aborted());
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Aborted());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((1000 * n) / d) / 10 : 0);

async function isLive(client: DesktopClient): Promise<boolean> {
  const state = await client.request<{ streamingStatus?: string }>('StreamingService', 'state');
  return state?.streamingStatus === 'live' || state?.streamingStatus === 'reconnecting';
}

async function bitrate(client: DesktopClient): Promise<number | undefined> {
  try {
    const s = await client.request<{ streaming?: { bitrate?: number } }>(
      'OutputSettingsService',
      'getSettings',
    );
    return s?.streaming?.bitrate;
  } catch {
    return undefined;
  }
}

/** One measurement window. */
async function measure(client: DesktopClient, signal: AbortSignal): Promise<[Cause, Window]> {
  const a = await client.request<PerfState>('PerformanceService', 'state');
  await sleep(WINDOW_S * 1000, signal);
  const b = await client.request<PerfState>('PerformanceService', 'state');

  const encoded = b.numberEncodedFrames - a.numberEncodedFrames;
  const dropped = Math.max(0, b.numberDroppedFrames - a.numberDroppedFrames);
  const skipped = Math.max(0, b.numberSkippedFrames - a.numberSkippedFrames);
  const rendered = b.numberRenderedFrames - a.numberRenderedFrames;
  const lagged = Math.max(0, b.numberLaggedFrames - a.numberLaggedFrames);
  const bw = [a.streamingBandwidth, b.streamingBandwidth].filter(
    (v): v is number => typeof v === 'number' && v > 0,
  );

  const d: Window = {
    dropped: pct(dropped, encoded + dropped),
    skipped: pct(skipped, encoded + skipped),
    lagged: pct(lagged, rendered + lagged),
    upload: bw.length ? Math.round(bw.reduce((x, y) => x + y, 0) / bw.length) : null,
    cpu: Math.round((b.CPU || 0) * 10) / 10,
  };
  if (d.dropped > DEGRADED_PCT) return ['network', d];
  if (d.skipped > DEGRADED_PCT) return ['encoder', d];
  if (d.lagged > DEGRADED_PCT) return ['rendering', d];
  return [null, d];
}

function describe(cause: Cause, d: Window, kbps: number | undefined): string {
  if (cause === 'network') {
    return (
      `STREAM DEGRADED (network): dropping ${d.dropped}% of frames over the last ${WINDOW_S} s. ` +
      `The connection is carrying about ${d.upload || '?'} kbps but the video bitrate is ` +
      `${kbps || '?'} kbps, so frames are dropped before they can be sent.`
    );
  }
  if (cause === 'encoder') {
    return (
      `STREAM DEGRADED (encoder): skipping ${d.skipped}% of frames over the last ${WINDOW_S} s. ` +
      `The encoder is overloaded (CPU ${d.cpu}%).`
    );
  }
  return `STREAM DEGRADED (rendering): ${d.lagged}% of frames rendered late over the last ${WINDOW_S} s.`;
}

async function once(client: DesktopClient, signal: AbortSignal): Promise<string> {
  try {
    await client.ensureConnected();
  } catch {
    return 'STREAMLABS NOT RUNNING';
  }
  if (!(await isLive(client))) return 'OFFLINE';
  const [cause] = await measure(client, signal);
  if (cause === 'network') {
    return 'DEGRADED: network - the stream is dropping frames because the connection cannot keep up';
  }
  if (cause === 'encoder') return 'DEGRADED: encoder - the encoder is overloaded and skipping frames';
  if (cause === 'rendering') return 'DEGRADED: rendering - frames are rendering late';
  return 'HEALTHY';
}

async function untilDegraded(client: DesktopClient, signal: AbortSignal): Promise<string> {
  let bad = 0;
  let failures = 0;
  for (;;) {
    try {
      if (!(await isLive(client))) {
        return 'STREAM ENDED: the stream is no longer live, so the watcher stopped.';
      }
      const [cause, d] = await measure(client, signal);
      failures = 0;
      bad = cause ? bad + 1 : 0;
      if (bad >= CONFIRM_WINDOWS) return describe(cause, d, await bitrate(client));
    } catch (e) {
      if (e instanceof Aborted) throw e;
      failures += 1;
    }
    if (failures >= 5) return 'WATCHER STOPPED: cannot reach Streamlabs (is it still running?).';
    if (failures) await sleep(2000, signal);
  }
}

/**
 * Run the watcher. Resolves with the line to print, or null if the caller went away (signal
 * aborted) first. Never rejects: errors become a stable line, not a stack trace.
 */
export async function watch(
  client: DesktopClient,
  untilDegradedMode: boolean,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    return await (untilDegradedMode ? untilDegraded : once)(client, signal);
  } catch (e) {
    return e instanceof Aborted ? null : 'HEALTH CHECK FAILED';
  }
}
