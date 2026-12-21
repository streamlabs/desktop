/**
 * The payload version, from mcp/package.json. `npm run release` and `npm run bundle` inject it
 * through esbuild's `define`; a plain `tsc` build (dist/) or `tsx` run reports "dev".
 */
declare const __SLD_MCP_VERSION__: string | undefined;

export const SERVER_VERSION: string =
  typeof __SLD_MCP_VERSION__ === 'string' ? __SLD_MCP_VERSION__ : 'dev';
