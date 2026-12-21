/**
 * Runs the Streamlabs MCP server, which lets an AI agent on this computer control Streamlabs
 * (http://127.0.0.1:28195/mcp). Off until the user turns it on in Settings > AI Agents.
 *
 * The server isn't part of the app. It's a payload on the CDN, released separately (mcp/:
 * `npm run release`), downloaded when the feature is on and cached in userData/mcp/<version>/:
 *
 *   streamlabs-mcp.cjs   the server, one bundled file, run as an Electron utility process (this
 *                        app's own Node runtime, so the machine needs no Node). It also serves
 *                        the skill's stream watcher at /watch.
 *   SKILL.md             the Hermes skill, installed into Hermes by AgentConnectService and
 *                        refreshed there when a new payload arrives
 *
 * Why a utility process: packaged builds turn off Electron's RunAsNode fuse
 * (electron-builder/base.config.js), so running the app's exe with ELECTRON_RUN_AS_NODE just
 * starts another copy of Streamlabs. utilityProcess only exists in the main process; we reach
 * it through @electron/remote so this stays renderer code a bundle release can update.
 *
 * https://slobs-cdn.streamlabs.com/mcp/<channel>.json lists the releases, newest first. We use
 * the first whose minApiLevel is at most MCP_API_LEVEL, so an older app keeps the newest payload
 * it can run. A new payload is used from the next start; a running server is never swapped.
 * Every file is checked against the sha256 in the channel file. If the CDN can't be reached we
 * run the newest cached payload; with none cached, the feature reports the error.
 *
 * Runs in the worker window, so a bundle release can update it (main.js can't change without a
 * full release). The server exits by itself when this process is gone (SLD_MCP_PARENT_PID).
 *
 * Dev overrides: SLD_MCP_PAYLOAD_DIR runs a local payload folder (e.g. mcp/release/<version>)
 * without downloading; SLD_MCP_MANIFEST_URL / SLD_MCP_CHANNEL read another channel file;
 * SLOBS_MCP_PORT changes the port; SLD_MCP_MODE picks the server's tool set (default "demo").
 */

import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import type { UtilityProcess } from 'electron';
import * as remote from '@electron/remote';
import { ObjectSchema } from 'realm';
import { Service } from 'services/core/service';
import { Inject } from 'services/core/injector';
import { RealmObject } from 'services/realm';
import { AppService } from 'services/app';
import { getOS, OS } from 'util/operating-systems';
import type { AgentConnectService } from 'services/agent-connect';

/**
 * What this app offers the MCP server: bump it when a payload needs something new from the app
 * (an API added to a service the server calls, say), and set that payload's minApiLevel to the
 * new level in mcp/package.json. Older apps then keep getting the newest payload they can run.
 *
 *   1  first release
 *   2  stream watcher served by the server (/watch), launched with curl; no stream-watch.js
 */
export const MCP_API_LEVEL = 2;

export const MCP_PORT = Number(process.env.SLOBS_MCP_PORT) || 28195;
export const MCP_URL = `http://127.0.0.1:${MCP_PORT}/mcp`;

const CDN_BASE = 'https://slobs-cdn.streamlabs.com/mcp';
const CHANNEL = process.env.SLD_MCP_CHANNEL || 'stable';

export const SERVER_FILE = 'streamlabs-mcp.cjs';
export type TPayloadFile = typeof SERVER_FILE | 'SKILL.md';
const REQUIRED_FILES: TPayloadFile[] = [SERVER_FILE, 'SKILL.md'];

/** Written next to a payload once all its files are verified: the channel file's entry for it. */
const RELEASE_INFO = 'release.json';
const FETCH_TIMEOUT_MS = 30 * 1000;
const START_TIMEOUT_MS = 20 * 1000;
const MAX_RESTARTS = 5;

interface IPayloadFile {
  name: string;
  size: number;
  sha256: string;
}

interface IRelease {
  version: string;
  minApiLevel: number;
  released?: string;
  files: IPayloadFile[];
}

interface IPayload {
  version: string;
  dir: string;
}

export type TMcpStatus = 'off' | 'starting' | 'running' | 'error';

class McpRuntimePersistentState extends RealmObject {
  /** The user's switch in Settings > AI Agents. */
  enabled: boolean;
  /** The payload last run; when a different one starts, the Hermes skill is refreshed. */
  lastVersion: string;

  static schema: ObjectSchema = {
    name: 'McpRuntimePersistentState',
    properties: {
      enabled: { type: 'bool', default: false },
      lastVersion: { type: 'string', default: '' },
    },
  };
}

McpRuntimePersistentState.register({ persist: true });

class McpRuntimeEphemeralState extends RealmObject {
  status: TMcpStatus;
  /** The payload version running, or starting. */
  version: string;
  /** Why it isn't running, for the settings page. */
  error: string;

  static schema: ObjectSchema = {
    name: 'McpRuntimeEphemeralState',
    properties: {
      status: { type: 'string', default: 'off' },
      version: { type: 'string', default: '' },
      error: { type: 'string', default: '' },
    },
  };
}

McpRuntimeEphemeralState.register();

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function sha256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** A channel file entry we can trust to build paths from. */
function isValidRelease(r: any): r is IRelease {
  return (
    !!r &&
    typeof r.version === 'string' &&
    /^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(r.version) &&
    Number.isInteger(r.minApiLevel) &&
    Array.isArray(r.files) &&
    r.files.every(
      (f: any) =>
        f &&
        typeof f.name === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.name) &&
        Number.isInteger(f.size) &&
        typeof f.sha256 === 'string' &&
        /^[0-9a-f]{64}$/.test(f.sha256),
    ) &&
    REQUIRED_FILES.every(name => r.files.some((f: IPayloadFile) => f.name === name))
  );
}

/** GET /health on our port: the payload version answering there, or null if nothing does. */
function healthVersion(): Promise<string | null> {
  return new Promise(resolve => {
    const req = http.get(`http://127.0.0.1:${MCP_PORT}/health`, { timeout: 2000 }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => (body += chunk));
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve(null);
        try {
          resolve(String(JSON.parse(body).version ?? 'unknown'));
        } catch {
          resolve('unknown');
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class McpRuntimeService extends Service {
  @Inject() private appService: AppService;
  @Inject() private agentConnectService: AgentConnectService;

  persisted = McpRuntimePersistentState.inject();
  state = McpRuntimeEphemeralState.inject();

  /** The server: a main-process UtilityProcess, used through @electron/remote. */
  private child: UtilityProcess | null = null;
  /** The payload the server runs from, for AgentConnectService. */
  private payload: IPayload | null = null;
  /** Set while the user wants it off or the app is closing: no restarts. */
  private stopped = true;
  private restarts = 0;
  private starting: Promise<void> | null = null;

  init() {
    this.appService.shutdownStarted.subscribe(() => this.stopServer());
    // Reloading the worker window (dev) skips shutdown; the server would exit by itself anyway.
    window.addEventListener('beforeunload', () => this.stopServer());
  }

  /** Windows only for now: the Hermes setup and the stream watcher are Windows-specific. */
  get supported(): boolean {
    return getOS() === OS.Windows;
  }

  private get root(): string {
    return path.join(remote.app.getPath('userData'), 'mcp');
  }

  private get logFile(): string {
    return path.join(this.root, 'server.log');
  }

  /** Called once the app has loaded: starts the server if the user turned it on. */
  startIfEnabled() {
    if (this.supported && this.persisted.enabled) this.start();
  }

  /** The switch in Settings > AI Agents. */
  setEnabled(enabled: boolean) {
    this.persisted.db.write(() => {
      this.persisted.enabled = enabled;
    });
    if (enabled) {
      this.start();
    } else {
      this.stopServer();
      this.setStatus('off');
    }
  }

  /** Try again after an error (no internet, say). */
  retry() {
    if (this.persisted.enabled) this.start();
  }

  /** Where a payload file is, once a payload has been found; null before. */
  payloadFile(name: TPayloadFile): string | null {
    return this.payload ? path.join(this.payload.dir, name) : null;
  }

  /** The payload version the server runs ("local" with SLD_MCP_PAYLOAD_DIR), or null. */
  payloadVersion(): string | null {
    return this.payload?.version ?? null;
  }

  private setStatus(status: TMcpStatus, error = '') {
    this.state.db.write(() => {
      this.state.status = status;
      this.state.error = error;
      this.state.version = this.payload?.version ?? '';
    });
  }

  private start() {
    if (!this.supported) return;
    this.stopped = false;
    if (this.child || this.starting) return;
    this.starting = this.prepareAndLaunch().finally(() => {
      this.starting = null;
    });
  }

  private async prepareAndLaunch() {
    this.setStatus('starting');
    try {
      this.payload = await this.findPayload();
      if (this.stopped) return;
      await this.waitForFreePort();
      if (this.stopped) return;
      this.restarts = 0;
      this.launch();
      await this.waitUntilRunning();
      this.afterStart();
    } catch (e: unknown) {
      console.error('[mcp] could not start the server:', e);
      if (!this.stopped) this.setStatus('error', message(e));
    }
  }

  /** The payload to run: the newest compatible release, downloaded if needed, else a cached one. */
  private async findPayload(): Promise<IPayload> {
    const local = process.env.SLD_MCP_PAYLOAD_DIR;
    if (local) {
      const missing = REQUIRED_FILES.filter(f => !fs.existsSync(path.join(local, f)));
      if (missing.length) throw new Error(`SLD_MCP_PAYLOAD_DIR is missing ${missing.join(', ')}`);
      return { version: 'local', dir: local };
    }

    fs.mkdirSync(this.root, { recursive: true });
    let latest: IRelease | null = null;
    let problem = '';
    try {
      const releases = await this.fetchChannel();
      latest = releases.find(r => r.minApiLevel <= MCP_API_LEVEL) ?? null;
      if (!latest) problem = 'The AI agent connection needs a newer version of Streamlabs.';
    } catch (e: unknown) {
      problem = `Couldn't download the AI agent connection (${message(
        e,
      )}). Check your internet connection and try again.`;
    }

    if (latest) {
      const dir = path.join(this.root, latest.version);
      try {
        if (!this.verifyPayload(dir, latest)) await this.download(latest, dir);
        this.prune(latest.version);
        return { version: latest.version, dir };
      } catch (e: unknown) {
        // A bad upload or a dropped connection: the payload already on disk still works.
        problem = `Couldn't download version ${
          latest.version
        } of the AI agent connection (${message(
          e,
        )}). Check your internet connection and try again.`;
      }
    }

    const cached = this.newestCached();
    if (cached) {
      console.log(`[mcp] ${problem} Using the cached ${cached.version}.`);
      return cached;
    }
    throw new Error(problem);
  }

  private async fetchChannel(): Promise<IRelease[]> {
    const url = process.env.SLD_MCP_MANIFEST_URL || `${CDN_BASE}/${CHANNEL}.json`;
    // no-store: the CDN marks files cacheable for hours, and a new release must show up as soon
    // as the CDN serves it.
    const res = await this.fetchWithTimeout(url, { cache: 'no-store' });
    const channel: { schema?: number; releases?: unknown[] } = await res.json();
    if (channel?.schema !== 1 || !Array.isArray(channel.releases)) {
      throw new Error('unexpected channel file');
    }
    return channel.releases.filter(isValidRelease) as IRelease[];
  }

  private async fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      return res;
    } catch (e: unknown) {
      if (controller.signal.aborted) throw new Error(`timed out reading ${url}`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The files next to a channel file: <base>/<version>/<name>. */
  private fileUrl(release: IRelease, name: string): string {
    const channelUrl = process.env.SLD_MCP_MANIFEST_URL || `${CDN_BASE}/${CHANNEL}.json`;
    return new URL(`${release.version}/${name}`, channelUrl).toString();
  }

  /** Download a release into a temporary folder, verify every file, then move it into place. */
  private async download(release: IRelease, dir: string) {
    const tmp = path.join(this.root, `.download-${release.version}-${process.pid}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    try {
      for (const file of release.files) {
        const res = await this.fetchWithTimeout(this.fileUrl(release, file.name), {
          cache: 'no-store',
        });
        const data = Buffer.from(await res.arrayBuffer());
        if (data.length !== file.size || sha256(data) !== file.sha256) {
          throw new Error(`${file.name} didn't match its checksum`);
        }
        fs.writeFileSync(path.join(tmp, file.name), data);
      }
      fs.writeFileSync(path.join(tmp, RELEASE_INFO), JSON.stringify(release, null, 2));
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(tmp, dir);
      console.log(`[mcp] downloaded payload ${release.version}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** True if dir holds exactly this release, every file intact. */
  private verifyPayload(dir: string, release: IRelease): boolean {
    try {
      return release.files.every(f => {
        const data = fs.readFileSync(path.join(dir, f.name));
        return data.length === f.size && sha256(data) === f.sha256;
      });
    } catch {
      return false;
    }
  }

  /** The most recently released intact payload in the cache that this app can run. */
  private newestCached(): IPayload | null {
    let names: string[];
    try {
      names = fs.readdirSync(this.root);
    } catch {
      return null;
    }
    const found = names
      .filter(name => !name.startsWith('.'))
      .map(name => {
        try {
          const release = JSON.parse(
            fs.readFileSync(path.join(this.root, name, RELEASE_INFO), 'utf8'),
          );
          return isValidRelease(release) && release.version === name ? release : null;
        } catch {
          return null;
        }
      })
      .filter((r): r is IRelease => !!r && r.minApiLevel <= MCP_API_LEVEL)
      .sort((a, b) => (b.released ?? '').localeCompare(a.released ?? ''))
      .find(r => this.verifyPayload(path.join(this.root, r.version), r));
    return found ? { version: found.version, dir: path.join(this.root, found.version) } : null;
  }

  /** Keep the payload in use and the last one run (to fall back on); delete older ones. */
  private prune(current: string) {
    const keep = new Set([current, this.persisted.lastVersion]);
    try {
      for (const name of fs.readdirSync(this.root)) {
        const full = path.join(this.root, name);
        if (keep.has(name) || !fs.statSync(full).isDirectory()) continue;
        fs.rmSync(full, { recursive: true, force: true });
      }
    } catch (e: unknown) {
      console.log('[mcp] could not clean up old payloads:', e);
    }
  }

  /**
   * A server from an earlier run of this app exits within seconds of it closing (it watches its
   * parent). Wait for that; anything still answering after is another program on our port.
   */
  private async waitForFreePort() {
    for (let i = 0; i < 10; i++) {
      if ((await healthVersion()) === null) return;
      await sleep(1000);
    }
    throw new Error(
      `Port ${MCP_PORT} is in use, probably by another copy of Streamlabs. Close it and try again.`,
    );
  }

  private launch() {
    const script = path.join(this.payload.dir, SERVER_FILE);
    const version = this.payload.version;
    const { utilityProcess } = remote.require('electron') as typeof import('electron');
    let child: UtilityProcess;
    try {
      child = utilityProcess.fork(script, [`--http=${MCP_PORT}`], {
        env: {
          ...process.env,
          SLD_MCP_MODE: process.env.SLD_MCP_MODE || 'demo',
          SLD_MCP_LOG: this.logFile,
          // Exit if this window goes away without stopping us (a worker reload, say). The
          // utility process itself ends with the app.
          SLD_MCP_PARENT_PID: String(process.pid),
        },
        stdio: 'ignore',
        serviceName: 'Streamlabs AI agent connection',
      });
    } catch (e: unknown) {
      throw new Error(`Couldn't start the AI agent connection: ${message(e)}`);
    }
    this.child = child;
    child.once('spawn', () => {
      console.log(`[mcp] started ${version} (pid ${child.pid}, log ${this.logFile})`);
    });

    const startedAt = Date.now();
    let ended = false;
    const onEnd = (reason: string) => {
      if (ended) return;
      ended = true;
      if (this.child === child) this.child = null;
      if (this.stopped) return;
      // A run that stayed up a while was healthy: only crash loops count toward the limit.
      if (Date.now() - startedAt > 60 * 1000) this.restarts = 0;
      this.restarts += 1;
      if (this.restarts > MAX_RESTARTS) {
        this.setStatus('error', `The AI agent connection keeps stopping (${reason}).`);
        return;
      }
      const delay = Math.min(30 * 1000, 1000 * 2 ** this.restarts);
      console.log(`[mcp] server exited (${reason}); restarting in ${delay} ms`);
      this.setStatus('starting');
      setTimeout(() => {
        if (this.stopped || this.child) return;
        try {
          this.launch();
        } catch (e: unknown) {
          this.setStatus('error', message(e));
          return;
        }
        this.waitUntilRunning().catch(e => this.setStatus('error', message(e)));
      }, delay);
    };
    child.once('exit', code => onEnd(`exit code ${code}`));
  }

  private async waitUntilRunning() {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (this.stopped) return;
      if ((await healthVersion()) !== null) {
        this.setStatus('running');
        return;
      }
      await sleep(500);
    }
    throw new Error(`The AI agent connection didn't start. See ${this.logFile}`);
  }

  /** A different payload than last time: bring the Hermes skill and watcher up to date. */
  private afterStart() {
    const version = this.payload.version;
    if (version === this.persisted.lastVersion) return;
    this.persisted.db.write(() => {
      this.persisted.lastVersion = version;
    });
    this.agentConnectService
      .refreshSkill()
      .then(
        refreshed => refreshed && console.log(`[mcp] Hermes skill and tools updated to ${version}`),
      )
      .catch(e => console.log('[mcp] could not update the Hermes skill:', e));
  }

  stopServer() {
    this.stopped = true;
    if (this.child) {
      this.child.kill();
      this.child = null;
    }
  }
}
