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
const verified = new Set();

async function verifyPackagedDependencies(appOutDir, dependencies = root) {
  const modules = path.resolve(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules');
  const files = [];
  for (const dependency of dependencies) {
    if (!signedPin(dependency)) continue;
    files.push(...(await verifyFiles(path.join(modules, dependency.name), dependency)));
  }
  if (files.length) verifyPublisher(modules, files);
  return files;
}

async function prepareSignedDependencies(appOutDir) {
  verified.clear();
  const files = await verifyPackagedDependencies(appOutDir);
  for (const file of files) verified.add(file);
}

function isVerifiedDependency(file) {
  return verified.has(path.resolve(file));
}

module.exports = { prepareSignedDependencies, isVerifiedDependency, verifyPackagedDependencies };
