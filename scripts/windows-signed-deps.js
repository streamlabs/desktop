const crypto = require('crypto');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { setTimeout: delay } = require('timers/promises');

const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const binary = /\.(?:node|dll|exe)$/i;

// Windows releases can migrate one package at a time. A malformed pin must never
// silently opt a package back into signing at Desktop build time.
function signedPin(dependency) {
  if (!Object.hasOwn(dependency, 'win64Signed')) return null;
  const pin = dependency.win64Signed;
  if (
    !dependency.win64 ||
    typeof dependency.name !== 'string' ||
    !/^[\w-]+$/.test(dependency.name) ||
    !pin ||
    typeof pin.archive !== 'string' ||
    !/^[\w-][\w.+-]*\.tar\.gz$/.test(pin.archive) ||
    !isDigest(pin.sha256) ||
    !pin.files ||
    typeof pin.files !== 'object' ||
    !Object.keys(pin.files).length
  ) {
    throw new Error('Invalid win64Signed metadata for ' + dependency.name);
  }

  const seen = new Set();
  for (const [file, hash] of Object.entries(pin.files)) {
    if (
      !binary.test(file) ||
      file.split('/').some(part => !/^[\w.-][\w. -]*$/.test(part) || /[. ]$/.test(part)) ||
      seen.has(file.toLowerCase()) ||
      !isDigest(hash)
    ) {
      throw new Error('Invalid signed file pin for ' + dependency.name + '/' + file);
    }
    seen.add(file.toLowerCase());
  }
  return pin;
}

function isWindowsBinary(filePath) {
  const header = Buffer.alloc(2);
  const fd = fs.openSync(filePath, 'r');
  try {
    return fs.readSync(fd, header, 0, 2, 0) === 2 && header.toString('latin1') === 'MZ';
  } finally {
    fs.closeSync(fd);
  }
}

async function checkHash(file, expected) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected.toLowerCase()) {
    throw new Error('SHA-256 mismatch for ' + file);
  }
}

const maxRetries = 5;
const retryDelay = 50;

async function retryFileOperation(operation, codes = ['EBUSY', 'EPERM', 'EACCES']) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt === maxRetries || !codes.includes(error.code)) throw error;
      await delay((attempt + 1) * retryDelay);
    }
  }
}

// Only these six files have their own OBS publisher policy in verify_game_signatures.js.
const gameCapture = /^data\/obs-plugins\/win-capture\/(?:get-graphics-offsets(?:32|64)\.exe|graphics-hook(?:32|64)\.dll|inject-helper(?:32|64)\.exe)$/;

async function verifyFiles(directory, dependency, { allowMissing = false } = {}) {
  const pin = signedPin(dependency);
  const missing = new Set(Object.keys(pin.files));
  const files = [];

  async function visit(folder) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Unexpected link ' + file);
      if (entry.isDirectory()) {
        await visit(file);
        continue;
      }
      if (!binary.test(entry.name) || !isWindowsBinary(file)) continue;
      const relative = path.relative(directory, file).split(path.sep).join('/');
      if (dependency.name === 'obs-studio-node' && gameCapture.test(relative)) continue;
      if (!missing.delete(relative)) throw new Error('Unpinned Windows binary ' + file);
      await checkHash(file, pin.files[relative]);
      files.push(file);
    }
  }

  const stat = fs.lstatSync(directory, { throwIfNoEntry: !allowMissing });
  if (!stat) return files;
  if (stat.isSymbolicLink()) throw new Error('Unexpected link ' + directory);
  await visit(directory);
  if (allowMissing) {
    for (const relative of missing) {
      const file = path.join(directory, relative);
      if (fs.lstatSync(file, { throwIfNoEntry: false })) {
        throw new Error('Expected a Windows binary at ' + file);
      }
    }
  } else if (missing.size) {
    throw new Error('Missing signed binaries in ' + directory + ': ' + [...missing].join(', '));
  }
  return files;
}

async function installSignedDependency(modules, dependency, download) {
  const pin = signedPin(dependency);
  const current = path.join(modules, dependency.name);
  async function verifyInstall(directory) {
    await verifyFiles(directory, dependency);
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    if (pkg.version !== dependency.version)
      throw new Error('Wrong package version in ' + directory);
  }

  if (fs.existsSync(current)) {
    try {
      await verifyInstall(current);
      return;
    } catch (error) {
      console.warn('Refreshing ' + dependency.name + ' from the pinned archive: ' + error.message);
    }
  }

  // Keep the old install until both the downloaded archive and its staged tree verify.
  const work = fs.mkdtempSync(path.join(modules, '.signed-dep-'));
  const previous = path.join(work, 'previous');
  const stage = path.join(work, 'stage');
  const archive = path.join(work, pin.archive);
  let keepBackup = false;
  let installError;
  try {
    await download(dependency.url + encodeURIComponent(pin.archive), archive);
    await checkHash(archive, pin.sha256);
    fs.mkdirSync(stage);
    cp.execFileSync('tar', ['-xzf', pin.archive, '-C', 'stage'], { cwd: work, stdio: 'inherit' });
    const next = path.join(stage, dependency.name);
    await verifyInstall(next);

    if (fs.existsSync(current)) {
      await retryFileOperation(() => fs.promises.rename(current, previous));
      keepBackup = true;
    }
    try {
      await retryFileOperation(() => fs.promises.rename(next, current));
      keepBackup = false;
    } catch (error) {
      if (keepBackup) {
        try {
          await retryFileOperation(() => fs.promises.rename(previous, current));
          keepBackup = false;
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `Could not replace or restore ${current}. The previous install is at ${previous}.`,
          );
        }
      }
      throw error;
    }
  } catch (error) {
    installError = error;
    throw error;
  } finally {
    if (!keepBackup) {
      try {
        // Recursive rm already retries EBUSY and EPERM, but does not retry EACCES.
        await retryFileOperation(
          () => fs.promises.rm(work, { recursive: true, force: true, maxRetries, retryDelay }),
          ['EACCES'],
        );
      } catch (cleanupError) {
        const message = `Could not clean up ${work}: ${cleanupError.message}`;
        if (installError) {
          throw new AggregateError(
            [installError, cleanupError],
            `${installError.message}\n${message}`,
          );
        }
        console.warn(message);
      }
    }
  }
}

module.exports = { signedPin, installSignedDependency, isWindowsBinary, verifyFiles };
