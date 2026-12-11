import { TExecutionContext } from './index';
import { focusWindow } from '../modules/core';

/**
 * install the fetch-mock lib
 * @remarks -Loads the browser build. The default Node build only matches node-fetch's Request and throws
 * "Unrecognised Request object" for the native Request the app creates. Requests that no mock matches
 * go through to the network.
 */
export async function installFetchMock(t: TExecutionContext) {
  await focusWindow('worker');
  await t.context.app.client.execute(`
    window.fetchMock = require('fetch-mock/es5/client');
    window.fetchMock.config.fallbackToNetwork = true;
    0; // Prevent returning a value that cannot be serialized
  `);
}

/**
 * mock fetch requests
 *
 * @param body - optional JSON response body, e.g. fetchMock(t, /api\.x\.com\/2\/tweets/, 200, { data: { id: '1' } })
 */
export async function fetchMock(t: TExecutionContext, regExp: RegExp, code: number, body?: object) {
  const response = body ? `{ status: ${code}, body: ${JSON.stringify(body)} }` : `${code}`;
  await focusWindow('worker');
  await t.context.app.client.execute(`
    fetchMock.mock(${regExp.toString()}, ${response});
    0; // Prevent returning a value that cannot be serialized
  `);
}

/**
 * List the mocked requests so far
 * @remarks - Lists oldest first. Listed as `METHOD url` strings
 */
export async function fetchMockCalls(t: TExecutionContext): Promise<string[]> {
  await focusWindow('worker');
  return t.context.app.client.execute<string[], []>(`
    return fetchMock.calls().map(call => ((call[1] && call[1].method) || 'GET') + ' ' + call[0]);
  `);
}

/**
 * reset all mocks
 */
export async function resetFetchMock(t: TExecutionContext) {
  await focusWindow('worker');
  await t.context.app.client.execute(`
    fetchMock.reset();
    0; // Prevent returning a value that cannot be serialized
  `);
}
