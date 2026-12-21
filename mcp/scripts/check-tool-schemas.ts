/**
 * Checks tool schemas for two things that break tool calls under Hermes + llama.cpp:
 *
 * 1. RESERVED ARGUMENT NAMES. Hermes takes some top-level argument names for itself on every
 *    tool, MCP tools included: "device" picks which computer a tool runs on ("agent" or
 *    "user"), and Hermes strips it and rejects any other value before the call reaches us.
 *    set_camera's {"device": "NVIDIA Broadcast"} failed this way. Nested keys are fine.
 *
 * 2. KEY ORDER. Every JSON example the model sees must include the required keys (the grammar
 *    forces them first) and list its keys in the order the tool
 *    schema declares them.
 *
 * Why key order matters: llama.cpp (Hermes' local runtime) constrains tool-call JSON with a grammar built from
 * the tool schema, and that grammar only accepts an object's optional keys in declared order.
 * Once the model writes a key, every key declared before it is no longer allowed. Models copy
 * the key order of the examples they are shown, so an example that disagrees with the schema
 * teaches an order the grammar then cuts short: {"role", "kind", "text"} against a schema that
 * declared text before kind lost every text label's words.
 *
 * Covers nested objects only (e.g. build_scene's items). Top-level arguments are separate
 * <parameter> tags in the model's tool-call format and are not order-constrained.
 *
 *   npm run check:schemas        (also run by npm run release)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTools } from '../src/tools/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = ['skill-demo/SKILL.md', 'skill/SKILL.md'];
/** Top-level argument names Hermes intercepts on every tool (tools/user_device/dispatch.py). */
const HERMES_RESERVED = ['device'];

interface NestedObject {
  path: string;
  keys: string[];
  /** Keys the grammar forces first (not optional). Every example must include them. */
  required: string[];
}

/** Zod v4 internals: unwrap optional/default/nullable/pipe to the underlying schema. */
function unwrap(t: any): any {
  while (t?._def?.innerType || t?._def?.in) t = t._def.innerType ?? t._def.in;
  return t;
}

function collect(t: any, at: string, depth: number, objects: NestedObject[], texts: string[]) {
  if (typeof t?.description === 'string') texts.push(t.description);
  const s = unwrap(t);
  if (s !== t && typeof s?.description === 'string') texts.push(s.description);
  const type = s?._def?.type;
  if (type === 'array') collect(s._def.element, `${at}[]`, depth, objects, texts);
  else if (type === 'object') {
    const shape = s._def.shape;
    if (depth > 0) {
      const required = Object.keys(shape).filter(k => shape[k]?._def?.type !== 'optional');
      objects.push({ path: at, keys: Object.keys(shape), required });
    }
    for (const [k, v] of Object.entries(shape)) collect(v, `${at}.${k}`, depth + 1, objects, texts);
  } else if (type === 'record') collect(s._def.valueType, `${at}{}`, depth + 1, objects, texts);
  else if (type === 'union') {
    for (const o of s._def.options) collect(o, at, depth, objects, texts);
  }
}

const objects: NestedObject[] = [];
const texts: { source: string; text: string }[] = [];
const problems: string[] = [];
const server: any = {
  registerTool(name: string, cfg: any) {
    for (const reserved of HERMES_RESERVED) {
      if (cfg.inputSchema && reserved in cfg.inputSchema) {
        problems.push(
          `tool ${name}: top-level argument "${reserved}" is reserved by Hermes and never ` +
            'reaches the server. Rename it.',
        );
      }
    }
    const found: string[] = [cfg.description ?? ''];
    for (const [k, v] of Object.entries(cfg.inputSchema ?? {})) {
      collect(v, `${name}.${k}`, 1, objects, found);
    }
    for (const text of found) texts.push({ source: `tool ${name}`, text });
  },
};
process.env.SLD_MCP_MODE = 'full'; // every tool, not just the demo set
registerTools(server, {} as any);
for (const file of SKILLS) {
  const full = path.join(ROOT, file);
  if (fs.existsSync(full)) texts.push({ source: file, text: fs.readFileSync(full, 'utf8') });
}

/** Innermost {...} literals (no nested braces) and the keys they write, in order. */
function examples(text: string): string[][] {
  const out: string[][] = [];
  for (const m of text.replace(/\s+/g, ' ').matchAll(/\{[^{}]*\}/g)) {
    const keys = [...m[0].matchAll(/"([A-Za-z_]\w*)"\s*:/g)].map(k => k[1]);
    if (keys.length >= 2) out.push(keys);
  }
  return out;
}

function inOrder(keys: string[], declared: string[]): boolean {
  let last = -1;
  for (const k of keys) {
    const i = declared.indexOf(k);
    if (i <= last) return false;
    last = i;
  }
  return true;
}

let checked = 0;
for (const { source, text } of texts) {
  for (const keys of examples(text)) {
    // Compare against every nested object that has all of these keys; examples of top-level
    // arguments match none and are skipped.
    const candidates = objects.filter(o => keys.every(k => o.keys.includes(k)));
    if (!candidates.length) continue;
    checked++;
    const missing = candidates.every(o => o.required.some(r => !keys.includes(r)));
    if (missing) {
      problems.push(
        `${source}: example keys {${keys.join(', ')}} leave out a required key of ` +
          candidates.map(o => `${o.path} (required: ${o.required.join(', ')})`).join(' / '),
      );
    } else if (!candidates.some(o => inOrder(keys, o.keys))) {
      problems.push(
        `${source}: example keys {${keys.join(', ')}} are out of order for ` +
          candidates.map(o => `${o.path} {${o.keys.join(', ')}}`).join(' / '),
      );
    }
  }
}

if (problems.length) {
  console.error(`check-tool-schemas: ${problems.length} problem(s):\n`);
  for (const p of problems) console.error(`  ${p}`);
  console.error(
    '\nFor key order, reorder the example (or the schema, if the example is how models ' +
      'naturally write it).',
  );
  process.exit(1);
}
console.log(
  `check-tool-schemas: no reserved argument names; ${checked} examples in order across ` +
    `${objects.length} nested schemas.`,
);
