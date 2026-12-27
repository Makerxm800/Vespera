/**
 * Release consistency for the Tauri return (1.1.0): one version everywhere,
 * real icon files at every size, workflows that cannot auto-generate
 * release notes / @-mentions, exact-origin matching (the JS side of
 * saved-password / permission scoping), and auth-domain shield exceptions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('version is 1.3.6 and agrees across package, lockfile, Cargo, tauri.conf and CHANGELOG', () => {
  assert.equal(pkg.version, '1.3.6');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, pkg.version, 'package-lock root version');
  assert.equal(lock.packages[''].version, pkg.version, 'package-lock packages[""] version');

  const cargo = read('src-tauri/Cargo.toml');
  const cargoVersion = cargo.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
  assert.equal(cargoVersion, pkg.version, 'src-tauri/Cargo.toml [package] version');

  // tauri.conf.json may omit "version" (Tauri then uses the Cargo version);
  // if it carries one it must agree, never silently diverge.
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  if ('version' in conf) assert.equal(conf.version, pkg.version, 'tauri.conf.json version');

  const changelog = read('CHANGELOG.md');
  const top = changelog.match(/^##\s+(\d+\.\d+\.\d+)\b[^\n]*$/m);
  assert.ok(top, 'CHANGELOG has a version heading');
  assert.equal(top[1], pkg.version, 'CHANGELOG top entry is the current version');
  assert.match(top[0], /2026-12-27/, 'CHANGELOG 1.3.6 entry is dated 2026-12-27');
  assert.equal(read('./src/renderer/js/whats-new.js').match(/APP_VERSION = '([^']+)'/)?.[1], pkg.version);
});

test('no Electron anywhere in package metadata; dist scripts are Tauri bundles', () => {
  const meta = JSON.stringify({ d: pkg.description, s: pkg.scripts, dep: pkg.dependencies, dev: pkg.devDependencies, k: pkg.keywords });
  assert.doesNotMatch(meta, /electron/i);
  assert.match(pkg.description, /Tauri/);
  assert.match(pkg.scripts['dist:win'], /tauri build --bundles nsis/);
  assert.match(pkg.scripts['dist:win:portable'], /tauri build --no-bundle/, 'portable = raw exe, no installer bundle');
  assert.match(pkg.scripts['dist:mac'], /tauri build --bundles dmg/);
  assert.match(pkg.scripts['dist:linux'], /tauri build --bundles deb,appimage/);
  assert.ok(pkg.scripts.test, 'test script kept');
});

function pngSize(rel) {
  const buf = fs.readFileSync(path.join(root, rel));
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${rel} is a PNG`);
  assert.equal(buf[24], 8, `${rel} 8-bit`);
  assert.equal(buf[25], 6, `${rel} RGBA`);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test('icon files exist at every required size and format', () => {
  const expected = {
    'src-tauri/icons/32x32.png': 32,
    'src-tauri/icons/128x128.png': 128,
    'src-tauri/icons/128x128@2x.png': 256,
    'src-tauri/icons/256x256.png': 256,
    'src-tauri/icons/512x512.png': 512,
    'src-tauri/icons/icon.png': 1024,
    'src/renderer/assets/icon-256.png': 256,
    'src/renderer/assets/icon-512.png': 512,
  };
  for (const [rel, size] of Object.entries(expected)) {
    assert.deepEqual(pngSize(rel), [size, size], `${rel} is ${size}x${size}`);
  }
  // Windows .ico: reserved=0, type=1, entries 16..256 (0 byte = 256).
  const ico = fs.readFileSync(path.join(root, 'src-tauri/icons/icon.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1, 'ico type');
  const icoSizes = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) icoSizes.push(ico[6 + i * 16] || 256);
  assert.deepEqual(icoSizes, [16, 24, 32, 48, 64, 128, 256], 'ico carries 16-256');
  // macOS .icns magic + declared length matches the file.
  const icns = fs.readFileSync(path.join(root, 'src-tauri/icons/icon.icns'));
  assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length, 'icns length field');
  // Every icon tauri.conf.json bundles actually exists.
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  for (const icon of conf.bundle.icon) {
    assert.ok(fs.existsSync(path.join(root, 'src-tauri', icon)), `bundled icon ${icon} exists`);
  }
});

test('workflows: no auto release notes, no @-mentions, native builds in release only, tag checked', () => {
  for (const rel of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
    const yml = read(rel);
    assert.doesNotMatch(yml, /generate_release_notes:\s*true/, `${rel} must not auto-generate notes`);
    assert.doesNotMatch(yml, /@Makerxm800/, `${rel} must not @-mention the owner`);
    assert.doesNotMatch(yml, /macos-latest/, `${rel} must pin macOS (macos-15), not float on macos-latest`);
  }
  const release = read('.github/workflows/release.yml');
  assert.match(release, /generate_release_notes:\s*false|--generate-notes=false|notes-file|NOTES=/,
    'release notes come from CHANGELOG, explicitly not auto-generated');
  assert.match(release, /CHANGELOG\.md/, 'release notes are read from CHANGELOG.md');
  assert.match(release, /TAG.*!=.*v\$APP_VERSION|does not match package version/,
    'release refuses a tag that does not match package.json');
  assert.match(release, /os: macos-15\b/, 'release builds on the macOS 15 Arm64 runner');
  assert.doesNotMatch(release, /os: macos-15-intel/, 'release avoids the delayed Intel runner');
  assert.match(release, /--target aarch64-apple-darwin/, 'Apple silicon DMG builds in the single macOS job');
  assert.equal((release.match(/os: macos-15\b/g) || []).length, 1, 'exactly one macOS Arm64 job builds both DMGs sequentially');
  assert.match(release, /arch: universal/, 'macOS artifact is vespera-macos-15-universal with both DMGs');
  assert.match(release, /extra_args: --target x86_64-apple-darwin/, 'Intel DMG is the second build in the same macOS job');
  assert.match(release, /pattern: vespera-\*/, 'publish collects the universal macOS artifact via vespera-* glob');
  assert.match(release, /"\$BUILD_COUNT" != "4"/, 'publish expects four platform builds (Win x64/x86, macOS universal, Linux)');
  assert.match(release, /--target i686-pc-windows-msvc/, 'Windows x86 (32-bit) build is in the release matrix');
  assert.match(release, /rust-toolchain|cargo/, 'release builds the Rust core');
  const ci = read('.github/workflows/ci.yml');
  assert.doesNotMatch(ci, /macos|cargo|rust/i, 'CI has no Rust/macOS job — PR checks are Node + UI only; native builds in release');
  assert.match(ci, /npm test/, 'CI runs the Node tests');
  assert.match(ci, /test:ui/, 'CI runs the UI checks');
});

test('origin matching is exact: scheme, host and port all matter (saved-login scoping)', () => {
  // There is no JS password-vault module in src/shared today (the vault is
  // native-side); the JS origin primitive every per-site store keys on is
  // permissions.originOf. A saved login must never match a lookalike origin.
  const { originOf, decide, setDecision } = require('../src/shared/permissions.js');
  assert.equal(originOf('https://accounts.example.com/login?next=/'), 'https://accounts.example.com');
  assert.equal(originOf('https://accounts.example.com:8443/login'), 'https://accounts.example.com:8443');
  assert.notEqual(originOf('http://accounts.example.com/'), originOf('https://accounts.example.com/'),
    'http is not the https origin');
  assert.notEqual(originOf('https://accounts.example.com.evil.test/'), originOf('https://accounts.example.com/'),
    'suffix lookalike host is a different origin');
  assert.notEqual(originOf('https://sub.accounts.example.com/'), originOf('https://accounts.example.com/'),
    'subdomain is a different origin');
  assert.equal(originOf('https://user:pass@accounts.example.com/'), 'https://accounts.example.com',
    'embedded credentials never become part of the origin key');
  assert.equal(originOf('javascript:alert(1)'), '');
  assert.equal(originOf('vespera://settings'), '');
  assert.equal(originOf('not a url'), '');

  const store = {};
  assert.equal(setDecision(store, 'https://accounts.example.com', 'media', 'allow'), true);
  assert.equal(decide({ permission: 'media', origin: 'https://accounts.example.com', remembered: store }), 'allow');
  assert.equal(decide({ permission: 'media', origin: 'https://sub.accounts.example.com', remembered: store }), 'ask',
    'a grant for one origin does not leak to a subdomain');
  assert.equal(decide({ permission: 'media', origin: 'http://accounts.example.com', remembered: store }), 'ask',
    'a grant for https does not leak to http');
});

test('auth-domain shield exceptions unblock sign-in hosts, nothing else', () => {
  const { FilterEngine } = require('../src/shared/filter-engine.js');
  // The JS-side exception mechanism Shields relies on for sign-in domains:
  // a broad block plus a narrow @@ exception for the auth host.
  const e = new FilterEngine([
    '||google.com^$third-party',
    '||microsoftonline.com^$third-party',
    '@@||accounts.google.com^',
    '@@||login.microsoftonline.com^',
  ]);
  const ctx = { thirdParty: true, documentHost: 'example.com' };
  assert.equal(e.match('https://accounts.google.com/ServiceLogin', 'document', ctx).blocked, false,
    'Google sign-in host is excepted');
  assert.equal(e.match('https://login.microsoftonline.com/common/oauth2', 'document', ctx).blocked, false,
    'Microsoft sign-in host is excepted');
  assert.equal(e.match('https://www.google.com/ads', 'script', ctx).blocked, true,
    'exception does not unblock the whole parent domain');
  assert.equal(e.match('https://accounts.google.com.evil.test/login', 'document', ctx).blocked, false,
    'lookalike host is simply unmatched, not excepted-by-suffix');
  assert.equal(e.match('https://tracker.microsoftonline.com/x.js', 'script', ctx).blocked, true,
    'other subdomains stay blocked');
});
