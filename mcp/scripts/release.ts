/**
 * Builds an MCP payload release for the CDN. Streamlabs Desktop downloads it when a user turns on
 * Settings > AI Agents (app/services/mcp-runtime.ts).
 *
 *   npm run release                          channel "stable"
 *   npm run release -- --channel=beta        another channel
 *   npm run release -- --force               rebuild a version that's already in the channel
 *
 * Output (release/ mirrors the CDN folder https://slobs-cdn.streamlabs.com/mcp/):
 *
 *   release/<version>/streamlabs-mcp.cjs     the server, one bundled file
 *   release/<version>/SKILL.md               the Hermes skill (its stream watcher is served by
 *                                            the server itself: GET /watch)
 *   release/<channel>.json                   the channel file: the current one from the CDN,
 *                                            with this release added at the top
 *
 * The version is "version" in mcp/package.json, and "streamlabs.minApiLevel" there is the
 * lowest MCP_API_LEVEL (app/services/mcp-runtime.ts) this payload works with. A released version
 * is never changed: bump the version for every release.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_BASE = 'https://slobs-cdn.streamlabs.com/mcp';

/** Must match the file names app/services/mcp-runtime.ts expects. */
const SERVER_FILE = 'streamlabs-mcp.cjs';
const COPIED_FILES: { name: string; from: string }[] = [
  { name: 'SKILL.md', from: 'skill-demo/SKILL.md' },
];

interface PayloadFile {
  name: string;
  size: number;
  sha256: string;
}

interface Release {
  version: string;
  minApiLevel: number;
  released: string;
  files: PayloadFile[];
}

interface Channel {
  schema: 1;
  releases: Release[];
}

function arg(name: string): string | undefined {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function fail(message: string): never {
  console.error(`\nrelease failed: ${message}`);
  process.exit(1);
}

function describe(dir: string, name: string): PayloadFile {
  const data = fs.readFileSync(path.join(dir, name));
  return { name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}

/** The channel file as it is on the CDN now. Missing (404) means a new channel. */
async function currentChannel(url: string): Promise<Channel> {
  let res: Response;
  try {
    res = await fetch(url, { cache: 'no-store' });
  } catch (e) {
    // Never fall back to an empty channel here: uploading it would drop every earlier release.
    fail(`couldn't read ${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (res.status === 404 || res.status === 403) {
    // S3 answers 403 for a missing key when listing isn't allowed.
    console.log(`${url} not found (${res.status}): starting a new channel`);
    return { schema: 1, releases: [] };
  }
  if (!res.ok) fail(`couldn't read ${url}: HTTP ${res.status}`);
  const parsed = (await res.json()) as Channel;
  if (parsed.schema !== 1 || !Array.isArray(parsed.releases)) {
    fail(`${url} isn't a channel file this script understands`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version: string = pkg.version;
  const minApiLevel: number = pkg.streamlabs?.minApiLevel;
  const channel = arg('channel') ?? 'stable';
  const base = (arg('base') ?? DEFAULT_BASE).replace(/\/$/, '');
  const force = process.argv.includes('--force');

  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) fail(`bad version "${version}"`);
  if (!Number.isInteger(minApiLevel) || minApiLevel < 1) {
    fail('set "streamlabs": { "minApiLevel": <n> } in mcp/package.json');
  }
  if (!/^[a-z0-9-]+$/.test(channel)) fail(`bad channel name "${channel}"`);

  const channelUrl = `${base}/${channel}.json`;
  const current = await currentChannel(channelUrl);
  if (current.releases.some(r => r.version === version) && !force) {
    fail(
      `${version} is already in ${channel}. Bump "version" in mcp/package.json, ` +
        'or pass --force to rebuild it (only if it was never uploaded).',
    );
  }

  const outDir = path.join(ROOT, 'release', version);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  await build({
    entryPoints: [path.join(ROOT, 'src', 'index.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: path.join(outDir, SERVER_FILE),
    define: { __SLD_MCP_VERSION__: JSON.stringify(version) },
    logLevel: 'warning',
  });
  for (const f of COPIED_FILES) fs.copyFileSync(path.join(ROOT, f.from), path.join(outDir, f.name));

  const release: Release = {
    version,
    minApiLevel,
    released: new Date().toISOString(),
    files: [SERVER_FILE, ...COPIED_FILES.map(f => f.name)].map(n => describe(outDir, n)),
  };
  const updated: Channel = {
    schema: 1,
    releases: [release, ...current.releases.filter(r => r.version !== version)],
  };
  const channelFile = path.join(ROOT, 'release', `${channel}.json`);
  fs.writeFileSync(channelFile, JSON.stringify(updated, null, 2) + '\n');

  const rel = (p: string) => path.relative(ROOT, p).replace(/\\/g, '/');
  console.log(`\nBuilt MCP payload ${version} (min API level ${minApiLevel}) for "${channel}":`);
  for (const f of release.files) {
    console.log(`  ${f.name.padEnd(20)} ${String(f.size).padStart(9)} bytes  sha256 ${f.sha256}`);
  }
  console.log(`\nTo publish, in this order:
  1. Upload ${rel(outDir)}/  ->  ${base}/${version}/
  2. Upload ${rel(channelFile)}  ->  ${channelUrl}
  3. Invalidate the CDN cache for ${channelUrl}
Users get it the next time Streamlabs starts with AI Agents on.
To roll back, remove this release from ${channel}.json, upload it and invalidate again.`);
}

main().catch(e => fail(e instanceof Error ? e.stack ?? e.message : String(e)));
