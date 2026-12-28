const cp = require('child_process');
const path = require('path');
const { signedPin, verifyFiles } = require('../scripts/windows-signed-deps');
const { root } = require('../scripts/repositories.json');

function verifyPublisher(modules, files) {
  // Bound the command line for large OSN releases while sharing a PowerShell
  // process across files. Pass absolute paths as arguments, never as script text.
  const script = path.join(__dirname, 'verify-native-publisher.ps1');
  for (let i = 0; i < files.length; i += 24) {
    cp.execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        modules,
        ...files.slice(i, i + 24),
      ],
      { stdio: 'inherit' },
    );
  }
}

// afterPack runs before electron-builder walks app.asar.unpacked. Register only
// the absolute files we actually verified, never a suffix or package substring.
const verifiedByOutput = new Map();

async function readPackagedDependencies(appOutDir, dependencies) {
  const modules = path.resolve(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules');
  const files = [];
  for (const dependency of dependencies) {
    if (!signedPin(dependency)) continue;
    const directory = path.join(modules, dependency.name);
    files.push(...(await verifyFiles(directory, dependency, { allowMissing: true })));
  }
  if (files.length) verifyPublisher(modules, files);
  return files;
}

async function prepareSignedDependencies(appOutDir, dependencies = root) {
  const output = path.resolve(appOutDir);
  verifiedByOutput.delete(output);
  const files = await readPackagedDependencies(output, dependencies);
  verifiedByOutput.set(output, new Set(files));
}

async function verifyPackagedDependencies(appOutDir, dependencies = root) {
  const output = path.resolve(appOutDir);
  const expected = verifiedByOutput.get(output);
  if (!expected) throw new Error('Missing afterPack signed dependency verification for ' + output);

  const files = await readPackagedDependencies(output, dependencies);
  const final = new Set(files);
  const missing = [...expected].filter(file => !final.has(file));
  const added = [...final].filter(file => !expected.has(file));
  if (missing.length || added.length) {
    const detail = [
      ...missing.map(file => 'Missing after signing: ' + file),
      ...added.map(file => 'Added after signing: ' + file),
    ];
    throw new Error(detail.join('\n'));
  }
  return files;
}

function isVerifiedDependency(file) {
  const absolute = path.resolve(file);
  for (const verified of verifiedByOutput.values()) {
    if (verified.has(absolute)) return true;
  }
  return false;
}

module.exports = { prepareSignedDependencies, isVerifiedDependency, verifyPackagedDependencies };
