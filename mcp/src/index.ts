#!/usr/bin/env node
/**
 * Streamlabs Desktop MCP server.
 *
 *   node dist/index.js              stdio (a client launches it as a command)
 *   node dist/index.js --http=28195 HTTP on 127.0.0.1 (a client connects by URL; how Streamlabs
 *                                   runs it, so the agent needs no command or path)
 *
 * REMINDER: in stdio mode stdout is the transport. Never console.log here -- use log() from
 * ./log.js, which writes to stderr or SLD_MCP_LOG.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { runHttp } from './http.js';

import { DesktopClient } from './desktop/client.js';
import { Resolver } from './desktop/resolver.js';
import { EventBuffer } from './desktop/events.js';
import { SnapshotBuilder } from './desktop/snapshot.js';
import { Commands } from './desktop/commands.js';
import { Confirmer, serverMode } from './confirm.js';
import { registerTools } from './tools/index.js';
import { log } from './log.js';
import { installLenientArgs } from './lenient.js';
import { SERVER_VERSION } from './version.js';
import { watch } from './watch.js';

/** Short, imperative, example-led: written for a small local model. */
const DEMO_INSTRUCTIONS = `
Controls Streamlabs Desktop (the streaming app) on this computer. Call these tools directly.
Never write code or scripts to talk to Streamlabs.

- Look first: get_stream_state shows every scene and what is in the active one.
- Make a scene: build_scene, one call per scene, with items by role
  (background, game, webcam, text). It places and sizes everything for you.
- Change the look of all scenes: apply_style, one call (colors as hex like "#a855f7", font name).
- Change which camera the webcam shows: set_camera with a camera name, e.g. "NVIDIA Broadcast".
- Move or resize one thing: set_item_transform with an anchor like "bottom-right".
- See the result: capture_screen returns a screenshot of Streamlabs.
- Every change happens immediately; no confirmation needed. undo_last_edit takes one back.
`.trim();

const INSTRUCTIONS = `
Controls Streamlabs Desktop, the live-streaming app, on this machine.

TWO WAYS TO SEE. get_stream_state and get_scene give exact structure: each scene item as a
rectangle [x, y, width, height] in canvas pixels. capture_screen gives a screenshot of the
Streamlabs window, including the stream preview and any open dialog. Use the rectangles to
measure and the screenshot to judge how something looks -- the preview in a screenshot is
scaled down and drawn with editor outlines. capture_screen fails while Streamlabs is
minimized.

Start with get_stream_state. It also returns a "warnings" array of problems detected
automatically (live without recording, mic muted while live, off-canvas or zero-size
items, empty scenes) -- read it, it is often the answer to "is anything wrong?".
For a monitoring loop use get_health instead; it is much cheaper per call.

WHO ASKED FOR IT. Every tool that changes something takes "requested_by":
  - "user"  - the streamer directly asked for THIS action, out loud or in writing.
              It happens immediately, with no prompt.
  - "agent" - you are proposing it, including when acting on a standing instruction or
              on something you inferred. The streamer gets a confirmation prompt first.
"agent" is the default. Omit the parameter whenever you are not certain. Never pass
"user" to avoid a prompt -- that prompt is the streamer's only chance to say no.

WHERE YOU RUN MATTERS. An agent-initiated change is confirmed with the streamer through an
MCP elicitation prompt. A non-interactive context -- a background subagent, a scheduled
task -- has nowhere to show that prompt, so it is auto-declined and the change silently
never happens. Reads are safe to run anywhere. Run anything that writes from the
interactive session where the streamer can actually answer.

LAYOUT. Use set_item_transform, preferring "anchor" (bottom-right, center, ...) and
"width_percent" over raw pixels -- both are resolved against the real canvas, so you never
have to work out coordinates by hand. After any layout change, get_scene to verify what
actually happened, and capture_screen if how it looks matters.

Actions that change the active scene take effect immediately for viewers. Most edits are
on the Streamlabs undo stack -- tool results say so, and undo_last_edit steps back.
`.trim();

/** Streamlabs-side state, shared by every MCP session (one per connected client). */
export interface Shared {
  client: DesktopClient;
  resolver: Resolver;
  events: EventBuffer;
  snapshot: SnapshotBuilder;
  commands: Commands;
}

/** One MCP server: instructions, lenient arguments, confirmations and all tools. */
export function createMcpServer(shared: Shared): McpServer {
  const server = new McpServer(
    { name: 'streamlabs', version: SERVER_VERSION },
    { instructions: serverMode() === 'demo' ? DEMO_INSTRUCTIONS : INSTRUCTIONS },
  );
  installLenientArgs(server);
  const confirm = new Confirmer(server);
  registerTools(server, { ...shared, confirm });
  return server;
}

/** --http, --http=PORT or SLD_MCP_HTTP_PORT: serve over HTTP instead of stdio. */
function httpPort(): number | null {
  const arg = process.argv.find(a => a === '--http' || a.startsWith('--http='));
  let raw = process.env.SLD_MCP_HTTP_PORT;
  if (arg) raw = arg.includes('=') ? arg.split('=')[1] : '28195';
  const port = raw ? Number(raw) : NaN;
  return Number.isInteger(port) && port > 0 ? port : null;
}

/**
 * SLD_MCP_PARENT_PID: the Streamlabs process that started this server. Exit once it's gone, so
 * a crashed or killed Streamlabs never leaves a server holding the port: Windows doesn't end
 * child processes with their parent.
 */
function exitWithParent(shutdown: () => void): void {
  const pid = Number(process.env.SLD_MCP_PARENT_PID);
  if (!Number.isInteger(pid) || pid <= 0) return;
  const timer = setInterval(() => {
    try {
      process.kill(pid, 0); // signal 0: only checks that the process exists
    } catch (e) {
      // EPERM means it exists but belongs to someone else: still alive.
      if ((e as NodeJS.ErrnoException).code === 'EPERM') return;
      log(`parent process ${pid} is gone`);
      shutdown();
    }
  }, 2000);
  timer.unref();
}

async function main(): Promise<void> {
  const client = new DesktopClient();
  const resolver = new Resolver(client);
  const events = new EventBuffer(client);
  const snapshot = new SnapshotBuilder(client, resolver, events);
  const commands = new Commands(client);
  const shared: Shared = { client, resolver, events, snapshot, commands };
  log(`version ${SERVER_VERSION}, mode: ${serverMode()}`);

  // Connect the transport first so the client never waits on Streamlabs being up.
  const port = httpPort();
  if (port) {
    await runHttp(
      port,
      () => createMcpServer(shared),
      (untilDegraded, signal) => watch(client, untilDegraded, signal),
    );
  } else {
    await createMcpServer(shared).connect(new StdioServerTransport());
    log('MCP server connected on stdio');
  }

  // Best-effort warm-up. If Streamlabs isn't running yet, tools reconnect on demand.
  void client
    .ensureConnected()
    .then(() => events.subscribeAll())
    .catch(e => log('initial connect deferred:', e instanceof Error ? e.message : String(e)));

  const shutdown = () => {
    log('shutting down');
    client.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  exitWithParent(shutdown);
}

main().catch(e => {
  log('fatal', e);
  process.exit(1);
});
