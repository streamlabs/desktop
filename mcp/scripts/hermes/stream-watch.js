/**
 * Stream health watcher for Hermes (JavaScript port of stream_health_monitor.py).
 *
 * Runs on any Node runtime, including Streamlabs' own (the app's exe with ELECTRON_RUN_AS_NODE=1),
 * so it needs no Python. Settings > AI Agents > Connect Hermes installs it with two small
 * launchers named `stream-watch` (Git Bash) and `stream-watch.cmd` (cmd / PowerShell).
 *
 *   stream-watch.js                   Print ONE stable line (HEALTHY / DEGRADED: ... / OFFLINE)
 *                                     and exit.
 *   stream-watch.js --until-degraded  Watch quietly; exit only when something needs attention,
 *                                     printing what was seen with the numbers. The agent starts
 *                                     it in the background with notify-on-exit, so it wakes up
 *                                     in the chat the moment the stream degrades.
 *
 * Health is measured over a few seconds from Streamlabs' raw frame counters (not the
 * since-go-live percentages), via its local JSON-RPC API: the named pipe, else TCP 28194.
 * Plain Node, no dependencies.
 */

const net = require('net');

const PIPE = '\\\\.\\pipe\\slobs';
const HOST = '127.0.0.1';
const PORT = 28194;
const WINDOW_S = 6;
const DEGRADED_PCT = 2.0;
// --until-degraded: consecutive bad windows before waking the agent (one blip is not a problem).
const CONFIRM_WINDOWS = 2;
const CALL_TIMEOUT_MS = 5000;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function connectTo(target) {
  return new Promise((resolve, reject) => {
    const sock = typeof target === 'string' ? net.connect(target) : net.connect(target);
    const onError = err => {
      sock.destroy();
      reject(err);
    };
    sock.once('error', onError);
    sock.setTimeout(CALL_TIMEOUT_MS, () => onError(new Error('connect timeout')));
    sock.once('connect', () => {
      sock.removeListener('error', onError);
      sock.setTimeout(0);
      resolve(sock);
    });
  });
}

class Api {
  static async open() {
    let sock;
    if (process.platform === 'win32') {
      try {
        sock = await connectTo(PIPE);
      } catch {
        /* fall back to TCP */
      }
    }
    if (!sock) sock = await connectTo({ host: HOST, port: PORT });
    return new Api(sock);
  }

  constructor(sock) {
    this.sock = sock;
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    sock.setEncoding('utf8');
    sock.on('data', chunk => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl);
        this.buf = this.buf.slice(nl + 1);
        let reply;
        try {
          reply = JSON.parse(line);
        } catch {
          continue;
        }
        const waiter = this.pending.get(reply.id);
        if (!waiter) continue;
        this.pending.delete(reply.id);
        if (reply.error) waiter.reject(new Error(JSON.stringify(reply.error)));
        else waiter.resolve(reply.result);
      }
    });
    const fail = () => {
      this.closed = true;
      for (const w of this.pending.values()) w.reject(new Error('connection closed'));
      this.pending.clear();
    };
    sock.on('close', fail);
    sock.on('error', fail);
  }

  call(resource, method, args = []) {
    if (this.closed) return Promise.reject(new Error('connection closed'));
    const id = String(this.nextId++);
    const msg = { jsonrpc: '2.0', id, method, params: { resource, args } };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('timeout'));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: v => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: e => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.sock.write(JSON.stringify(msg) + '\n');
    });
  }

  close() {
    this.sock.destroy();
  }
}

const pct = (n, d) => (d > 0 ? Math.round((1000 * n) / d) / 10 : 0);

async function isLive(api) {
  const status = ((await api.call('StreamingService', 'state')) || {}).streamingStatus;
  return status === 'live' || status === 'reconnecting';
}

async function bitrate(api) {
  try {
    const s = (await api.call('OutputSettingsService', 'getSettings')) || {};
    return (s.streaming || {}).bitrate;
  } catch {
    return undefined;
  }
}

/** One window: [cause or null, details]. */
async function measure(api) {
  const a = await api.call('PerformanceService', 'state');
  await sleep(WINDOW_S * 1000);
  const b = await api.call('PerformanceService', 'state');

  const encoded = b.numberEncodedFrames - a.numberEncodedFrames;
  const dropped = Math.max(0, b.numberDroppedFrames - a.numberDroppedFrames);
  const skipped = Math.max(0, b.numberSkippedFrames - a.numberSkippedFrames);
  const rendered = b.numberRenderedFrames - a.numberRenderedFrames;
  const lagged = Math.max(0, b.numberLaggedFrames - a.numberLaggedFrames);
  const bw = [a.streamingBandwidth, b.streamingBandwidth].filter(
    v => typeof v === 'number' && v > 0,
  );

  const d = {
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

function describe(cause, d, kbps) {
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

async function once() {
  let api;
  try {
    api = await Api.open();
  } catch {
    return 'STREAMLABS NOT RUNNING';
  }
  try {
    if (!(await isLive(api))) return 'OFFLINE';
    const [cause] = await measure(api);
    return {
      null: 'HEALTHY',
      network:
        'DEGRADED: network - the stream is dropping frames because the connection cannot keep up',
      encoder: 'DEGRADED: encoder - the encoder is overloaded and skipping frames',
      rendering: 'DEGRADED: rendering - frames are rendering late',
    }[String(cause)];
  } finally {
    api.close();
  }
}

async function untilDegraded() {
  let api = null;
  let bad = 0;
  let failures = 0;
  for (;;) {
    try {
      if (!api) api = await Api.open();
      if (!(await isLive(api))) {
        return 'STREAM ENDED: the stream is no longer live, so the watcher stopped.';
      }
      const [cause, d] = await measure(api);
      failures = 0;
      bad = cause ? bad + 1 : 0;
      if (bad >= CONFIRM_WINDOWS) return describe(cause, d, await bitrate(api));
    } catch {
      if (api) api.close();
      api = null;
      failures += 1;
    }
    if (failures >= 5) return 'WATCHER STOPPED: cannot reach Streamlabs (is it still running?).';
    if (failures) await sleep(2000);
  }
}

const run = process.argv.includes('--until-degraded') ? untilDegraded : once;
run()
  .catch(() => 'HEALTH CHECK FAILED') // stable text: an error state, not a stack trace
  .then(line => {
    process.stdout.write(line + '\n', () => process.exit(0));
  });
