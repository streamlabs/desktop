const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { signedPin, installSignedDependency, verifyFiles } = require('./windows-signed-deps');
const {
  prepareSignedDependencies,
  isVerifiedDependency,
  verifyPackagedDependencies,
} = require('../electron-builder/windows-signed-deps');

const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const bytes = 'MZ test binary';
function dependency() {
  return {
    name: 'sample',
    version: '1.2.3',
    url: 'https://example.invalid/',
    win64: true,
    win64Signed: {
      archive: 'sample-1.2.3+metadata-win64-signed.tar.gz',
      sha256: '0'.repeat(64),
      files: { 'nested/sample.node': hash(bytes) },
    },
  };
}

function fixture(t) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'signed deps '));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const modules = path.join(out, 'resources', 'app.asar.unpacked', 'node_modules');
  const directory = path.join(modules, 'sample');
  fs.mkdirSync(path.join(directory, 'nested'), { recursive: true });
  const file = path.join(directory, 'nested', 'sample.node');
  fs.writeFileSync(file, bytes);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  return { out, modules, directory, file, dep: dependency() };
}

test('only absence selects legacy behavior and bad metadata cannot escape the package', () => {
  assert.equal(signedPin({ win64: true }), null);
  const dep = dependency();
  for (const files of [{}, { '../x.dll': hash(bytes) }, { 'x.dll': 'bad' }]) {
    assert.throws(() => signedPin({ ...dep, win64Signed: { ...dep.win64Signed, files } }));
  }
  assert.throws(() => signedPin({ ...dep, win64Signed: null }));
  assert.throws(() =>
    signedPin({ ...dep, win64Signed: { ...dep.win64Signed, archive: '../bad.tar.gz' } }),
  );
});

test('check cache contents, stage before replacement and retain old files on either hash failure', async t => {
  const { out, modules, file, dep } = fixture(t);
  const archive = path.join(out, 'fixture.tar.gz');
  cp.execFileSync('tar', ['-czf', archive, '-C', modules, dep.name], { stdio: 'inherit' });
  const download = (url, dest) => {
    assert.equal(url, dep.url + 'sample-1.2.3%2Bmetadata-win64-signed.tar.gz');
    fs.copyFileSync(archive, dest);
  };
  await installSignedDependency(modules, dep, () => assert.fail('valid cache should be reused'));

  fs.writeFileSync(file, 'MZ stale');
  await assert.rejects(installSignedDependency(modules, dep, download), /SHA-256 mismatch.*tar.gz/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'MZ stale');

  dep.win64Signed.sha256 = hash(fs.readFileSync(archive));
  dep.win64Signed.files['nested/sample.node'] = hash('MZ different');
  await assert.rejects(installSignedDependency(modules, dep, download), /SHA-256 mismatch.*node/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'MZ stale');

  dep.win64Signed.files['nested/sample.node'] = hash(bytes);
  await installSignedDependency(modules, dep, download);
  assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  assert.deepEqual(fs.readdirSync(modules), [dep.name]);
});

test('check the complete Windows inventory, ignoring non-PE addons', async t => {
  const { directory, file, dep } = fixture(t);
  fs.writeFileSync(path.join(directory, 'linux.node'), 'ELF');
  assert.deepEqual(await verifyFiles(directory, dep), [file]);
  fs.writeFileSync(path.join(directory, 'extra.dll'), 'MZ extra');
  await assert.rejects(verifyFiles(directory, dep), /Unpinned/);
  fs.unlinkSync(path.join(directory, 'extra.dll'));
  fs.unlinkSync(file);
  await assert.rejects(verifyFiles(directory, dep), /Missing/);
});

test('OBS game capture has a separate policy limited to the known files', async t => {
  const { directory, file, dep } = fixture(t);
  dep.name = 'obs-studio-node';
  const folder = path.join(directory, 'data', 'obs-plugins', 'win-capture');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'graphics-hook64.dll'), bytes);
  assert.deepEqual(await verifyFiles(directory, dep), [file]);
  fs.writeFileSync(path.join(folder, 'other.dll'), bytes);
  await assert.rejects(verifyFiles(directory, dep), /Unpinned/);
});

test('only verified paths bypass Desktop signing and final verification detects changes', async t => {
  const { out, modules, file, dep } = fixture(t);
  const { root } = require('./repositories.json');
  const original = root.splice(0, root.length, dep);
  t.after(() => root.splice(0, root.length, ...original));
  let trusted = false;
  t.mock.method(cp, 'execFileSync', (command, args) => {
    assert.equal(command, 'powershell.exe');
    assert.equal(args.at(-2), modules);
    assert.equal(args.at(-1), file);
    if (!trusted) throw new Error('wrong publisher');
  });
  t.mock.method(cp, 'execSync', () => assert.fail('unexpected signing command'));
  await assert.rejects(prepareSignedDependencies(out), /wrong publisher/);
  assert.equal(isVerifiedDependency(file), false);
  trusted = true;
  await prepareSignedDependencies(out);
  assert.equal(isVerifiedDependency(file), true);
  assert.equal(isVerifiedDependency(path.join(out, 'sample.node')), false);
  assert.equal(isVerifiedDependency(file.replace('sample.node', 'sample.node.exe')), false);

  const manifest = path.join(out, 'sldesktopsigning');
  fs.writeFileSync(manifest, '');
  t.mock.method(os, 'tmpdir', () => out);
  const legacy = path.join(out, 'legacy.dll');
  fs.writeFileSync(legacy, bytes);
  const sign = require('../electron-builder/base.config').win.signtoolOptions.sign;
  const previous = process.env.SLOBS_NO_SIGN;
  t.after(() => {
    if (previous === undefined) delete process.env.SLOBS_NO_SIGN;
    else process.env.SLOBS_NO_SIGN = previous;
  });
  process.env.SLOBS_NO_SIGN = '1';
  await sign({ path: legacy });
  delete process.env.SLOBS_NO_SIGN;
  await sign({ path: file });
  await sign({ path: legacy, hash: 'sha256' });
  assert.equal(fs.readFileSync(manifest, 'utf8'), legacy + '\n');
  fs.writeFileSync(file, 'MZ after signing');
  await assert.rejects(verifyPackagedDependencies(out), /SHA-256 mismatch/);
});
