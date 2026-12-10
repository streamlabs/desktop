/**
 * Streamlabs Desktop AI Preview: a build of this branch to hand to someone else, with the AI
 * agent connection (Settings > AI Agents) and unreleased changes.
 *
 * - Its own app: installs next to a regular Streamlabs Desktop without replacing it, with its
 *   own settings and scene collections.
 * - Runs the code in this build: no downloaded UI bundles, no self-update to a public release
 *   (either would replace the unreleased changes).
 *
 *   yarn package:ai-preview      -> dist\Streamlabs Desktop AI Preview Setup <version>.exe
 *
 * Version: <mainline base>-mcp.<MCP_BUILD>, e.g. 1.22.0-mcp.1. Partner builds get their own
 * series so they never collide with the team's mainline preview numbers (package.json stays
 * untouched). Bump MCP_BUILD for every build you send out.
 */
const fs = require('fs');
const path = require('path');
const semver = require('semver');
const base = require('./base.config');
const pjson = require('../package.json');

const MCP_BUILD = 1;
const v = semver.parse(pjson.version);
base.extraMetadata.version = `${v.major}.${v.minor}.${v.patch}-mcp.${MCP_BUILD}`;

// Ship the setup instructions next to the installer.
base.afterAllArtifactBuild = context => {
  const doc = 'Setup instructions.html';
  fs.copyFileSync(path.join(__dirname, 'ai-preview', doc), path.join(context.outDir, doc));
  return [];
};

base.appId = 'com.streamlabs.slobsaipreview';
base.productName = 'Streamlabs Desktop AI Preview';
base.extraMetadata.name = 'slobs-client-ai-preview';
base.win.executableName = 'Streamlabs OBS AI Preview';
base.win.extraFiles.push(
  { from: 'electron-builder/force-local-bundles', to: 'force-local-bundles' },
  { from: 'electron-builder/skip-auto-update', to: 'skip-auto-update' },
);

module.exports = base;
