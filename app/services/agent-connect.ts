/**
 * Connects an AI agent (Hermes) to Streamlabs with one click, for people who don't use a
 * command line: Settings > AI Agents > Connect Hermes.
 *
 * McpRuntimeService runs the MCP server (http://127.0.0.1:28195/mcp) once the user turns it on,
 * from a payload downloaded from the CDN that also carries the skill and the stream watcher.
 * This sets up Hermes to use it, without touching the user's own Hermes profiles:
 *
 *   1. A "streamlabs" Hermes profile, cloned from their active profile (Hermes' own
 *      `profile create --clone`), so it keeps their model, provider and logins.
 *   2. Our settings applied to that profile's config in one write: the Streamlabs and NVIDIA
 *      Broadcast MCP servers (NVIDIA's port read from this machine), toolsets, the skill
 *      loaded on start, and a few agent features turned off that get in the way of a demo.
 *   3. The Streamlabs skill, and the stream-health watcher (a launcher that asks the MCP server)
 *      installed where Hermes finds them.
 *   4. Only if the user ticks the box: the profile made the one Hermes opens.
 *   5. Hermes' background service restarted, so the profile connects with these settings.
 *
 * Running it again updates the profile in place (their model and chats stay). When a new payload
 * arrives, McpRuntimeService calls refreshSkill() to update step 3 on its own.
 */

import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { Service } from 'services/core/service';
import { Inject } from 'services/core/injector';
import { McpRuntimeService, MCP_PORT, MCP_URL, TPayloadFile } from 'services/mcp-runtime';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml: { safeLoad(s: string): any; safeDump(o: any, opts?: any): string } = require('js-yaml');

export const AGENT_PROFILE = 'streamlabs';
const NVIDIA_TOOLS = ['set_effects', 'get_broadcast_state', 'list_devices'];

export interface IConnectStep {
  label: string;
  ok: boolean;
  detail?: string;
}

export interface IAgentStatus {
  mcpUrl: string;
  mcpRunning: boolean;
  hermesFound: boolean;
  nvidiaPort: number | null;
  profileExists: boolean;
}

export interface IConnectResult {
  ok: boolean;
  steps: IConnectStep[];
  next?: string;
}

function localAppData(): string {
  return process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
}

/** True if the path exists. lstat, because Store app aliases are links stat can't follow. */
function present(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * The Hermes command, wherever Hermes was installed from:
 *  - the PowerShell installer: %LOCALAPPDATA%\hermes\bin\hermes.exe
 *  - the Microsoft Store: an app alias, %LOCALAPPDATA%\Microsoft\WindowsApps\hermes.exe
 *  - anything else that put hermes.exe on PATH.
 */
function hermesExe(): string | null {
  const candidates = [
    path.join(localAppData(), 'hermes', 'bin', 'hermes.exe'),
    path.join(localAppData(), 'Microsoft', 'WindowsApps', 'hermes.exe'),
    ...(process.env.PATH ?? '')
      .split(path.delimiter)
      .filter(Boolean)
      .map(dir => path.join(dir, 'hermes.exe')),
  ];
  return candidates.find(present) ?? null;
}

/**
 * Hermes' data folder (config.yaml, profiles, skills). HERMES_HOME if set, else the default
 * %LOCALAPPDATA%\hermes, which the installer and the Store version share. A Store app's writes
 * can also land in its private copy of LocalAppData, so look there too.
 */
function hermesHome(): string {
  const candidates = [
    process.env.HERMES_HOME,
    path.join(localAppData(), 'hermes'),
    ...storeCopies(),
  ].filter((p): p is string => !!p);
  return candidates.find(p => present(path.join(p, 'config.yaml'))) ?? candidates[0];
}

/** %LOCALAPPDATA%\Packages\<Hermes package>\LocalCache\Local\hermes, for Store installs. */
function storeCopies(): string[] {
  try {
    const packages = path.join(localAppData(), 'Packages');
    return fs
      .readdirSync(packages)
      .filter(name => /hermes|nous/i.test(name))
      .map(name => path.join(packages, name, 'LocalCache', 'Local', 'hermes'));
  } catch {
    return [];
  }
}

function profileDir(name: string): string {
  return path.join(hermesHome(), 'profiles', name);
}

/** NVIDIA Broadcast publishes its MCP gateway port as base64 JSON in its app data. */
function nvidiaPort(): number | null {
  try {
    const file = path.join(os.homedir(), 'AppData', 'Roaming', 'nvidia-broadcast', 'gateway.json');
    const raw = fs.readFileSync(file, 'utf8').trim();
    return Number(JSON.parse(Buffer.from(raw, 'base64').toString('utf8')).port) || null;
  } catch {
    return null;
  }
}

function mcpRunning(): Promise<boolean> {
  return new Promise(resolve => {
    const req = http.get(`http://127.0.0.1:${MCP_PORT}/health`, { timeout: 2000 }, res => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

/** Run the Hermes CLI. Resolves with its output; rejects with a readable message. */
function hermes(args: string[], timeoutMs = 120000): Promise<string> {
  const exe = hermesExe();
  if (!exe) return Promise.reject(new Error("Hermes isn't installed"));
  return new Promise((resolve, reject) => {
    const child = execFile(
      exe,
      args,
      {
        timeout: timeoutMs,
        windowsHide: true,
        // Never wait on a prompt nobody can answer: Hermes answers them with their defaults.
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          NO_COLOR: '1',
          HERMES_NONINTERACTIVE: '1',
        },
      },
      (err, stdout, stderr) => {
        const out = `${stdout ?? ''}${stderr ?? ''}`.trim();
        if (err) reject(new Error(out.split('\n').slice(-3).join(' ') || err.message));
        else resolve(out);
      },
    );
    child.stdin?.end();
  });
}

/**
 * The config.yaml Hermes itself uses for a profile, asked from Hermes rather than guessed (its
 * data folder depends on how it was installed). Falls back to the usual location.
 */
async function profileConfigPath(profile: string): Promise<string> {
  const guess = path.join(profileDir(profile), 'config.yaml');
  try {
    const out = await hermes(['-p', profile, 'config', 'path'], 60000);
    const line = out
      .split(/\r?\n/)
      .map(l => l.trim())
      .reverse()
      .find(l => /config\.ya?ml$/i.test(l));
    if (!line) return guess;
    if (present(line)) return line;
    // A Store app's view of LocalAppData can be its private copy; map the path into it.
    const rel = path.relative(localAppData(), line);
    if (!rel.startsWith('..')) {
      const mapped = storeCopies()
        .map(home => path.join(path.dirname(home), rel))
        .find(present);
      if (mapped) return mapped;
    }
    return line;
  } catch {
    return guess;
  }
}

/** Write a file in one step (temp file, then rename), so nothing ever reads half of it. */
function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.streamlabs-tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * Install the stream watcher into a folder on Hermes' PATH: two launchers that ask the MCP server
 * to watch (GET /watch, which answers once the stream needs attention) with curl, which Windows
 * and Git Bash both include, so nothing else is needed on the machine. `stream-watch` is for
 * Git Bash, `stream-watch.cmd` for cmd / PowerShell, so the skill's one command works whichever
 * shell Hermes' terminal uses. If the server isn't reachable they print a line the skill
 * understands instead of a curl error.
 */
function installStreamWatch(bin: string): void {
  fs.mkdirSync(bin, { recursive: true });
  const url = `http://127.0.0.1:${MCP_PORT}/watch?until=degraded`;
  const unreachable =
    'WATCHER STOPPED: cannot reach Streamlabs (is the AI agent connection turned on?).';
  fs.writeFileSync(
    path.join(bin, 'stream-watch'),
    [
      '#!/usr/bin/env bash',
      '# Installed by Streamlabs Desktop (Settings > AI Agents): the stream health watcher.',
      `curl -sf --no-buffer "${url}" || echo "${unreachable}"`,
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(bin, 'stream-watch.cmd'),
    [
      '@echo off',
      'rem Installed by Streamlabs Desktop (Settings > AI Agents): the stream health watcher.',
      `curl.exe -sf --no-buffer "${url}" || echo ${unreachable}`,
      '',
    ].join('\r\n'),
    'utf8',
  );
  // An earlier version ran this script with the app's exe as Node, which packaged builds no
  // longer allow.
  fs.rmSync(path.join(bin, 'stream-watch.js'), { force: true });
}

/** Set obj[a][b][c] = value, creating objects on the way. */
function setPath(obj: any, keys: string[], value: unknown): void {
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (!o[k] || typeof o[k] !== 'object') o[k] = {};
    o = o[k];
  }
  o[keys[keys.length - 1]] = value;
}

/**
 * Restart Hermes' gateway (the one background process that runs every Hermes chat, for all
 * profiles) so each profile reconnects from its current settings. Hermes' own restart first:
 * it stops cleanly and starts the replacement in the background, for any install type.
 * Stopping the process directly is the fallback.
 */
async function restartHermesGateway(): Promise<string> {
  try {
    await hermes(['-p', 'default', 'gateway', 'restart', '--detach', '-y'], 240000);
    return 'restarted';
  } catch (e: unknown) {
    const stopped = await killHermesGateway();
    if (!stopped) throw e;
    return 'stopped; Hermes starts it again when you open it';
  }
}

/** Stop the gateway process(es) directly. Returns how many were stopped. */
function killHermesGateway(): Promise<number> {
  // python.exe for the installer version; the Store version may run pythonw.exe or its own
  // launcher. The name filter also keeps this PowerShell process (whose command line contains
  // the pattern) from matching itself.
  const query =
    'Get-CimInstance Win32_Process | ' +
    "Where-Object { $_.Name -match '^(python|pythonw|hermes[\\w-]*)\\.exe$' -and " +
    "$_.CommandLine -like '*gateway run*' -and $_.CommandLine -like '*hermes*' } | " +
    'ForEach-Object { $_.ProcessId }';
  return new Promise((resolve, reject) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', query],
      { timeout: 30000, windowsHide: true },
      (err, stdout) => {
        if (err) return reject(new Error('Could not look for the Hermes background service'));
        const pids = stdout
          .split(/\s+/)
          .map(Number)
          .filter(n => Number.isInteger(n) && n > 0);
        let stopped = 0;
        for (const pid of pids) {
          try {
            process.kill(pid);
            stopped += 1;
          } catch {
            /* already gone */
          }
        }
        resolve(stopped);
      },
    );
  });
}

export class AgentConnectService extends Service {
  @Inject() private mcpRuntimeService: McpRuntimeService;

  /** A file from the MCP payload (downloaded by McpRuntimeService) to install into Hermes. */
  private payloadFile(name: TPayloadFile): string {
    const file = this.mcpRuntimeService.payloadFile(name);
    if (!file) throw new Error('Turn on the AI agent connection first.');
    return file;
  }

  /**
   * The skill and the stream watcher, into the profile whose config.yaml is in `dir`. Hermes'
   * terminal adds the profile's own bin folder to PATH (the PowerShell installer also puts the
   * top-level one on PATH; the Store version doesn't), so the watcher goes in both.
   */
  private installSkill(dir: string): void {
    const skillDir = path.join(dir, 'skills', 'media', 'streamlabs-studio');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.copyFileSync(this.payloadFile('SKILL.md'), path.join(skillDir, 'SKILL.md'));
    for (const bin of [path.join(dir, 'bin'), path.join(hermesHome(), 'bin')]) {
      installStreamWatch(bin);
    }
  }

  /**
   * Our MCP URL as written into Hermes' profile, tagged with the payload version (the server
   * ignores the query). Hermes caches each MCP server's tool list under a fingerprint of that
   * server's settings, URL included, and doesn't ask the server again while they are unchanged:
   * with a fixed URL, a new payload's tools never reach Hermes. A new URL per version makes
   * Hermes fetch them, and it reloads the profile as soon as the file changes.
   */
  private hermesMcpUrl(): string {
    const version = this.mcpRuntimeService.payloadVersion();
    return version ? `${MCP_URL}?v=${encodeURIComponent(version)}` : MCP_URL;
  }

  /**
   * Bring an existing Streamlabs profile up to date with the payload now running: the skill,
   * the watcher, and the MCP URL (so Hermes fetches the new tools). Called by McpRuntimeService
   * when a new payload starts. Returns false (and does nothing) if Hermes was never connected.
   * Chats started from now on use the new skill and tools.
   */
  async refreshSkill(): Promise<boolean> {
    if (!hermesExe() || !fs.existsSync(path.join(profileDir(AGENT_PROFILE), 'config.yaml'))) {
      return false;
    }
    const configFile = await profileConfigPath(AGENT_PROFILE);
    this.installSkill(path.dirname(configFile));

    // Only a profile we connected (it has our server), and only when the URL is out of date:
    // each write makes Hermes reload the profile.
    const config = yaml.safeLoad(fs.readFileSync(configFile, 'utf8')) ?? {};
    const server = config.mcp_servers?.streamlabs;
    const url = this.hermesMcpUrl();
    if (server && typeof server === 'object' && server.url !== url) {
      server.url = url;
      writeAtomic(configFile, yaml.safeDump(config, { lineWidth: -1, noRefs: true }));
    }
    return true;
  }

  async getStatus(): Promise<IAgentStatus> {
    return {
      mcpUrl: MCP_URL,
      mcpRunning: await mcpRunning(),
      hermesFound: !!hermesExe(),
      nvidiaPort: nvidiaPort(),
      profileExists: fs.existsSync(path.join(profileDir(AGENT_PROFILE), 'config.yaml')),
    };
  }

  /**
   * @param makeDefault also make the Streamlabs profile the one Hermes opens. Off unless the
   *   user asks: it changes how their Hermes starts, outside our own profile.
   */
  async connectHermes(makeDefault = false): Promise<IConnectResult> {
    const steps: IConnectStep[] = [];
    const fail = (label: string, detail: string): IConnectResult => {
      steps.push({ label, ok: false, detail });
      return { ok: false, steps };
    };

    // 1. Prerequisites
    const exe = hermesExe();
    if (!exe) {
      return fail(
        'Find Hermes',
        "Hermes isn't installed, or its command isn't available. Install Hermes and try again.",
      );
    }
    steps.push({ label: 'Find Hermes', ok: true, detail: exe });

    if (!(await mcpRunning())) {
      return fail(
        'Streamlabs agent connection',
        `The AI agent connection isn't answering at ${MCP_URL}. Turn it on above, wait until it says it's running, and try again.`,
      );
    }
    steps.push({ label: 'Streamlabs agent connection', ok: true, detail: MCP_URL });

    const port = nvidiaPort();
    steps.push(
      port
        ? { label: 'Find NVIDIA Broadcast', ok: true, detail: `port ${port}` }
        : {
            label: 'Find NVIDIA Broadcast',
            ok: false,
            detail:
              'Not found: background effects will not be available. Start NVIDIA Broadcast and connect again.',
          },
    );

    // 2. The profile: a clone of their active one (keeps their model and logins), or update it.
    if (!fs.existsSync(path.join(profileDir(AGENT_PROFILE), 'config.yaml'))) {
      try {
        await hermes([
          'profile',
          'create',
          AGENT_PROFILE,
          '--clone',
          '--no-alias',
          '--description',
          'Streamlabs Desktop: build and style scenes, webcam effects, stream health',
        ]);
        steps.push({
          label: 'Create the Streamlabs profile',
          ok: true,
          detail: 'from your current Hermes profile',
        });
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        // Already there (we looked in the wrong folder): update it like any existing profile.
        if (!/already exists/i.test(message)) return fail('Create the Streamlabs profile', message);
        steps.push({ label: 'Streamlabs profile', ok: true, detail: 'already there; updating it' });
      }
    } else {
      steps.push({ label: 'Streamlabs profile', ok: true, detail: 'already there; updating it' });
    }

    // Where Hermes keeps this profile, from Hermes itself.
    const configFile = await profileConfigPath(AGENT_PROFILE);
    const dir = path.dirname(configFile);

    // 3. Our settings, in one write.
    try {
      const config = yaml.safeLoad(fs.readFileSync(configFile, 'utf8')) ?? {};
      setPath(config, ['mcp_servers', 'streamlabs'], { url: this.hermesMcpUrl(), enabled: true });
      if (port) {
        setPath(config, ['mcp_servers', 'nvidia-broadcast'], {
          url: `http://127.0.0.1:${port}/gateway`,
          enabled: true,
          tools: { include: NVIDIA_TOOLS },
        });
      } else if (config.mcp_servers?.['nvidia-broadcast']) {
        // From an earlier connect: its port may be stale, and a server that never answers slows
        // every chat down. Connecting again with Broadcast running turns it back on.
        config.mcp_servers['nvidia-broadcast'].enabled = false;
      }
      // Skills to read the playbook, vision for screenshots, clarify, and terminal for the
      // stream watcher (the skill allows exactly one terminal command).
      setPath(config, ['platform_toolsets', 'cli'], ['skills', 'vision', 'clarify', 'terminal']);
      setPath(config, ['skills', 'auto_load'], ['streamlabs-studio']);
      // Agent features that cost time or interrupt a demo.
      setPath(config, ['tools', 'tool_search', 'enabled'], 'off');
      setPath(config, ['curator', 'enabled'], false);
      setPath(config, ['auxiliary', 'background_review', 'enabled'], false);
      writeAtomic(configFile, yaml.safeDump(config, { lineWidth: -1, noRefs: true }));
      steps.push({ label: 'Connect Hermes to Streamlabs and NVIDIA Broadcast', ok: true });
    } catch (e: unknown) {
      return fail('Update the profile settings', e instanceof Error ? e.message : String(e));
    }

    // 4. The skill and the stream watcher.
    try {
      this.installSkill(dir);
      steps.push({ label: 'Install the Streamlabs skill and stream watcher', ok: true });
    } catch (e: unknown) {
      return fail('Install the Streamlabs skill', e instanceof Error ? e.message : String(e));
    }

    // 5. Optionally, make it the profile Hermes opens (the command line and the desktop app).
    if (makeDefault) {
      try {
        await hermes(['profile', 'use', AGENT_PROFILE]);
        const desktopFile = path.join(
          process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'),
          'Hermes',
          'active-profile.json',
        );
        let desktop: any = {};
        try {
          desktop = JSON.parse(fs.readFileSync(desktopFile, 'utf8'));
        } catch {
          /* the desktop app hasn't written it yet */
        }
        desktop.profile = AGENT_PROFILE;
        desktop.connectionProfiles = {
          ...(desktop.connectionProfiles ?? {}),
          local: AGENT_PROFILE,
        };
        desktop.defaultRoute = {
          connectionId: null,
          ...(desktop.defaultRoute ?? {}),
          profile: AGENT_PROFILE,
        };
        fs.mkdirSync(path.dirname(desktopFile), { recursive: true });
        fs.writeFileSync(desktopFile, JSON.stringify(desktop, null, 2), 'utf8');
        steps.push({ label: 'Make default profile in Hermes', ok: true });
      } catch (e: unknown) {
        return fail('Make default profile in Hermes', e instanceof Error ? e.message : String(e));
      }
    }

    // 6. Restart Hermes' background service (the gateway). It keeps running when the Hermes
    // window is closed, and keeps a server's old connection when only its settings change, so
    // without this a new or changed profile can be left with no working Streamlabs tools.
    let restarted = true;
    try {
      steps.push({
        label: "Restart Hermes' background service",
        ok: true,
        detail: await restartHermesGateway(),
      });
    } catch (e: unknown) {
      restarted = false;
      steps.push({
        label: "Restart Hermes' background service",
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      });
    }

    let next = makeDefault
      ? 'Open Hermes and start a new chat.'
      : `Open Hermes, switch to the "${AGENT_PROFILE}" profile (the profile menu), and start a new chat.`;
    if (!restarted) {
      next =
        'Hermes is set up, but its background service did not restart. Quit Hermes completely (including from the system tray), or restart your computer, then open Hermes.';
    }
    return { ok: restarted, steps, next };
  }
}
