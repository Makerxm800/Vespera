import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const inject = read('src-tauri/assets/shields-inject.js');
const guestRs = read('src-tauri/src/guest.rs');
const filtersRs = read('src-tauri/src/filters.rs');
const libRs = read('src-tauri/src/lib.rs');
const rules = read('src-tauri/assets/rules.txt');
const appJs = read('src/renderer/js/app.js');
const shieldsJs = read('src/renderer/js/shields.js');

const tick = () => new Promise((r) => setTimeout(r, 30));

function makePage({ url = 'https://www.youtube.com/watch?v=abc', config = {} } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><ytd-watch-flexy><div id="player"></div></ytd-watch-flexy></body></html>',
    { url, runScripts: 'dangerously' });
  const { window } = dom;
  const reports = [];
  const fetched = [];
  window.__vesperaShieldsReport = (payload) => reports.push(payload);
  const beacons = [];
  window.navigator.sendBeacon = (url) => { beacons.push(String(url)); return true; };
  window.fetch = async (input) => { fetched.push(String(input?.url || input)); return { ok: true, status: 200 }; };
  window.__vesperaShieldsConfig = {
    enabled: true, blockAds: true, blockTrackers: true, blockAnnoyances: true,
    cleanLinks: true, mode: 'standard', allowlist: [],
    domains: ['google-analytics.com', 'hotjar.com'],
    adDomains: ['doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com'],
    cosmetic: ['ins.adsbygoogle', '.ad-banner'],
    annoyanceCosmetic: ['.cookie-banner'],
    customCosmetic: [], authHosts: ['accounts.google.com'],
    ...config,
  };
  window.eval(inject);
  return { dom, window, reports, fetched, beacons };
}

test('YouTube sponsored/promoted ad nodes are hidden and counted', async () => {
  const { window, reports } = makePage();
  const doc = window.document;
  const slot = doc.createElement('ytd-ad-slot-renderer');
  slot.innerHTML = '<span>Sponsored</span>';
  doc.body.appendChild(slot);
  const promoted = doc.createElement('ytd-promoted-video-renderer');
  doc.body.appendChild(promoted);
  const masthead = doc.createElement('div');
  masthead.id = 'masthead-ad';
  doc.body.appendChild(masthead);
  await tick();

  for (const el of [slot, promoted, masthead]) {
    assert.equal(el.dataset.vesperaShield, 'hidden');
    assert.equal(window.getComputedStyle(el).display, 'none');
  }
  // Real content is untouched.
  assert.notEqual(window.getComputedStyle(doc.querySelector('ytd-watch-flexy')).display, 'none');
  assert.equal(window.__vesperaShields.stats().cosmetic, 3);

  window.__vesperaShields.flush();
  const cosmetic = reports.filter((r) => r.kind === 'cosmetic');
  assert.equal(cosmetic.reduce((n, r) => n + r.count, 0), 3);
  assert.equal(cosmetic[0].host, 'www.youtube.com');
});

test('fetch/XHR/beacon to ad and tracker domains are blocked, normal requests pass', async () => {
  const { window, reports, fetched, beacons } = makePage();

  const blocked = await window.fetch('https://googleads.g.doubleclick.net/pagead/ads');
  assert.equal(blocked.status, 204);
  const syndication = await window.fetch('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js');
  assert.equal(syndication.status, 204);
  // First-party YouTube ad endpoint (path pattern) is blocked too.
  const pagead = await window.fetch('https://www.youtube.com/pagead/interaction/');
  assert.equal(pagead.status, 204);
  assert.deepEqual(fetched, [], 'blocked fetches never reach the network stub');

  const ok = await window.fetch('https://www.youtube.com/youtubei/v1/player');
  assert.equal(ok.status, 200);
  assert.deepEqual(fetched, ['https://www.youtube.com/youtubei/v1/player']);

  assert.equal(window.navigator.sendBeacon('https://www.google-analytics.com/collect', 'x'), true);
  assert.deepEqual(beacons, [], 'blocked beacon never leaves the page');

  const stats = window.__vesperaShields.stats();
  assert.equal(stats.ad, 3);
  assert.equal(stats.tracker, 1);

  window.__vesperaShields.flush();
  const byKind = Object.fromEntries(reports.map((r) => [r.kind + '|' + r.domain, r.count]));
  assert.equal(byKind['ad|googleads.g.doubleclick.net'], 1);
  assert.equal(byKind['tracker|www.google-analytics.com'], 1);
});

test('dynamically inserted ad script/img src is stopped', async () => {
  const { window } = makePage({ url: 'https://news.example/article' });
  const script = window.document.createElement('script');
  script.src = 'https://securepubads.g.doubleclick.net/tag/js/gpt.js';
  assert.equal(script.dataset.vesperaShield, 'blocked');
  assert.equal(script.getAttribute('src'), null);

  const img = window.document.createElement('img');
  img.setAttribute('src', 'https://tpc.googlesyndication.com/simgad/123');
  assert.equal(img.dataset.vesperaShield, 'blocked');
  assert.equal(img.getAttribute('src'), null);

  const good = window.document.createElement('img');
  good.src = 'https://news.example/photo.jpg';
  assert.match(good.src, /photo\.jpg$/);
  assert.equal(window.__vesperaShields.stats().ad, 2);
});

test('allowlisted site and global-off get no blocking or hiding', async () => {
  for (const config of [{ allowlist: ['youtube.com'] }, { enabled: false }]) {
    const { window, fetched } = makePage({ config });
    const slot = window.document.createElement('ytd-ad-slot-renderer');
    window.document.body.appendChild(slot);
    await tick();
    assert.notEqual(slot.dataset.vesperaShield, 'hidden');
    assert.equal(window.document.getElementById('vespera-shields-cosmetic'), null);

    const res = await window.fetch('https://googleads.g.doubleclick.net/pagead/ads');
    assert.equal(res.status, 200);
    assert.equal(fetched.length, 1);
    assert.deepEqual({ ...window.__vesperaShields.stats() }, { ad: 0, tracker: 0, cosmetic: 0, link: 0 });
  }
});

test('live config update turns blocking off and back on (panel toggle + reload path)', async () => {
  const { window, fetched } = makePage();
  const slot = window.document.createElement('ytd-ad-slot-renderer');
  window.document.body.appendChild(slot);
  await tick();
  assert.equal(window.getComputedStyle(slot).display, 'none');

  window.__vesperaShields.update({ ...window.__vesperaShieldsConfig, allowlist: ['youtube.com'] });
  assert.equal(window.document.getElementById('vespera-shields-cosmetic'), null);
  assert.notEqual(window.getComputedStyle(slot).display, 'none');
  const res = await window.fetch('https://googleads.g.doubleclick.net/pagead/ads');
  assert.equal(res.status, 200);
  assert.equal(fetched.length, 1);
});

test('tracking parameters are stripped from links and counted', async () => {
  const { window, reports } = makePage({ url: 'https://news.example/story?utm_source=x&fbclid=abc&id=7' });
  assert.equal(window.location.search, '?id=7');
  window.__vesperaShields.flush();
  const link = reports.find((r) => r.kind === 'link');
  assert.equal(link.count, 2);
});

test('wiring: guest injects Shields, counts reach the panel, prefs drive config', () => {
  // The root cause was absence: no injection, no config, no count path.
  assert.match(guestRs, /include_str!\("\.\.\/assets\/shields-inject\.js"\)/);
  assert.match(guestRs, /initialization_script\(format!\("window\.__vesperaShieldsConfig=/);
  assert.match(guestRs, /initialization_script\(SHIELDS_SCRIPT\)/);
  assert.match(guestRs, /url\.scheme\(\) == "vespera-shields"/);
  assert.match(guestRs, /emit\("shield:stat"/);
  assert.match(guestRs, /pub fn set_shields_config/);
  assert.match(libRs, /filters::shields_config\(&state\.prefs/);
  assert.match(libRs, /guest::set_shields_config\(&app, cfg\)/);
  assert.match(filtersRs, /pub fn shields_config/);
  for (const domain of ['doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
    'adservice.google.com', 'securepubads.g.doubleclick.net', 'ads.youtube.com']) {
    assert.ok(rules.includes(domain), `rules.txt covers ${domain}`);
  }
  // Cosmetic counts are shown separately from blocked requests.
  assert.match(appJs, /event\.kind === 'cosmetic'/);
  assert.match(shieldsJs, /Ad elements hidden/);
  assert.match(shieldsJs, /data-shield-count="cosmetic"/);
});
