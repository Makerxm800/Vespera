/** Real Chromium UI regression tests. Run: npx playwright install chromium && npm run test:ui */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
const require = createRequire(import.meta.url);
const appVersion = require('../package.json').version;
process.env.VESPERA_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'vespera-ui-'));
process.env.VESPERA_PROXY_ALLOW_PRIVATE = '1';
process.env.VESPERA_PROXY_ALLOWED_HOSTS = '127.0.0.1,api.github.com';
const { createServer } = require('../server/server.js');
const article = 'Vespera makes room for a calmer web. '.repeat(30);
const tinyWallpaperPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const fixture = http.createServer((req, res) => {
  if (req.url.startsWith('/file.txt')) { res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="hello.txt"' }); return res.end('Hello from Vespera'); }
  if (req.url.startsWith('/second')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<title>Second page</title><h1>Second page</h1><a href="/">Back to fixture</a>'); }
  if (req.url.startsWith('/headers')) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(JSON.stringify({ gpc: req.headers['sec-gpc'], cookie: req.headers.cookie || null })); }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<title>Fixture Home</title><article><h1>A readable article</h1><p>${article}</p></article><audio id="fixture-audio"></audio><a id="next" href="/second">Second page</a><a id="blank" href="/second" target="_BLANK">Second page in a new tab</a><a id="file" href="/file.txt" download="hello.txt">Download a file</a><script src="https://google-analytics.com/analytics.js"></script>`);
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const fixtureUrl = 'http://127.0.0.1:' + fixture.address().port;
const service = await createServer({ port: 0, host: '127.0.0.1' });
const base = 'http://127.0.0.1:' + service.port;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined;
const browser = await chromium.launch({ executablePath, headless: true, args: executablePath ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));
let passed = 0;
const failures = [];
// One failing step must not abort the suite: collect every failure, keep
// running the remaining steps, and report them all in one summary at the
// end (exit nonzero). A single CI run then shows every broken step instead
// of forcing one fix-push-rerun round per failure.
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log('✓ ' + name);
  } catch (err) {
    failures.push({ name, message: err?.message || String(err) });
    console.error('✗ ' + name + ': ' + (err?.message || err));
    // Light recovery so a step that died mid-flow (open dialog/menu/popup)
    // does not cascade-block every later step. The failure above is already
    // recorded; this only clears transient overlays, never app state.
    try {
      await page.keyboard.press('Escape');
      await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach((d) => { try { d.close(); } catch {} d.remove(); });
        document.querySelectorAll('.browser-menu, .context-menu, .menu, .site-info-popover, .recent-downloads-menu').forEach((el) => el.remove());
      });
      await page.mouse.move(0, 0);
    } catch {}
  }
}
async function go(url) { await page.locator('#omni-input').fill(url); await page.locator('#omni-input').press('Enter'); }
async function menu(act) { await page.locator('#btn-menu').click(); await page.locator(`[data-act="${act}"]`).click(); }
// Playwright boundingBox() returns null for hidden/detached elements, and a
// wrong selector in page.evaluate yields undefined geometry -> NaN tops.
// Every geometry assertion must prove finite numbers first, with the label
// naming the element so a failure says what was missing, not just NaN.
function assertFiniteBox(label, box) {
  assert.ok(box, label + ' has a bounding box (element is visible and attached)');
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Number.isFinite(box[key]), `${label}.${key} is finite, got ${box[key]}`);
  assert.ok(box.width > 0 && box.height > 0, label + ' has positive size');
  return box;
}
function assertFiniteGeometry(label, geometry) {
  assert.ok(geometry, label + ' geometry was measured');
  for (const [key, value] of Object.entries(geometry)) {
    if (typeof value === 'number') assert.ok(Number.isFinite(value), `${label}.${key} is finite, got ${value}`);
  }
  return geometry;
}
// Real Settings DOM: nav links are `.settings-nav a[data-section="<id>"]`
// with href="#<id>", sections are `.settings-content > section.section#<id>`
// (id is plain "search", never "section-search"), and the scroll container
// is the tab's `.page-scroll`. Measure all three with scoped selectors.
async function settingsSectionGeometry(sectionId) {
  return page.evaluate((id) => {
    const container = document.querySelector('.page-scroll:not(.hidden)');
    const layout = container?.querySelector('.settings-layout');
    const nav = layout?.querySelector('.settings-nav');
    const active = nav?.querySelector('a.active');
    const section = layout?.querySelector(`.settings-content > section.section#${CSS.escape(id)}`);
    if (!container || !layout || !nav || !active || !section) {
      return { found: false, container: Boolean(container), layout: Boolean(layout), nav: Boolean(nav), active: Boolean(active), section: Boolean(section) };
    }
    const c = container.getBoundingClientRect();
    const n = nav.getBoundingClientRect();
    const r = section.getBoundingClientRect();
    const heading = section.querySelector('h2')?.getBoundingClientRect();
    return {
      found: true,
      activeSection: active.dataset.section,
      containerTop: c.top, containerBottom: c.bottom, containerHeight: c.height,
      navTop: n.top, navBottom: n.bottom, navHeight: n.height,
      sectionTop: r.top, sectionBottom: r.bottom, sectionHeight: r.height,
      headingTop: heading?.top, headingBottom: heading?.bottom,
      scrollTop: container.scrollTop,
      sectionVisibleInContainer: r.bottom > c.top && r.top < c.bottom,
      headingVisibleInContainer: Boolean(heading) && heading.bottom > c.top && heading.top < c.bottom,
    };
  }, sectionId);
}
try {
  await page.goto(base);
  await page.waitForSelector('#tabstrip .tab', { state: 'visible', timeout: 15000 });
  // Start from a clean first-run state for the tour check, then suppress it for
  // the rest of the suite (it is a once-per-device dialog by design).
  await page.evaluate(() => { try { localStorage.removeItem('vespera.tourSeen'); } catch {} });
  await page.reload();
  await page.waitForSelector('#tabstrip .tab', { state: 'visible', timeout: 15000 });
  await step('the product tour opens once, shows the search setup and never returns', async () => {
    const tour = page.locator('dialog.vespera-tour');
    await tour.waitFor({ state: 'visible' });
    assert.match(await tour.textContent(), /Vespera tour/);
    await tour.locator('[data-tour="next"]').click();
    assert.match(await tour.textContent(), /Search is ready to go/);
    assert.match(await tour.textContent(), /Search engine\s*Startpage/);
    await tour.locator('[data-tour="skip"]').click();
    await page.waitForFunction(() => !document.querySelector('dialog.vespera-tour'), null, { timeout: 5000 });
    assert.equal(await page.locator('dialog.vespera-tour').count(), 0, 'the tour closes on Skip');
    await page.reload();
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('dialog.vespera-tour').count(), 0, 'the tour does not come back after it was seen');
  });
  await step('startup renders one real tab, live clock, visible window controls and wallpaper', async () => {
    assert.equal(await page.locator('#tabstrip .tab').count(), 1);
    assert.equal(await page.locator('#rail [data-nav="vespera://settings"]').count(), 0, 'Settings is removed from the left rail');
    assert.equal(await page.locator('#vtabs-foot [data-nav="vespera://settings"]').count(), 0, 'Settings is removed from the vertical sidebar');
    assert.match(await page.locator('.nt-hero h1').textContent(), /Welcome to Vespera/);
    const before = await page.locator('#nt-time').textContent(); await page.waitForFunction((t) => document.querySelector('#nt-time')?.textContent !== t, before, { timeout: 5000 });
    for (const id of ['wc-min', 'wc-close']) assert.equal(await page.locator('#' + id).isVisible(), true);
    assert.equal(await page.locator('#wc-max').count(), 0, 'the hosted preview has no window to maximize, so the control is not offered');
    const image = await page.locator('.nt-wallpaper').evaluate((el) => getComputedStyle(el).backgroundImage.match(/url\("?([^"\)]+)/)?.[1]);
    assert.ok(image); assert.equal((await page.request.get(image)).status(), 200);
  });
  await step('buttons and their icons share smooth hover, press and reduced-motion behavior', async () => {
    const control = page.locator('#btn-home');
    const transitions = await control.evaluate((el) => ({
      button: getComputedStyle(el).transitionProperty,
      icon: getComputedStyle(el.querySelector('svg')).transitionProperty,
    }));
    assert.match(transitions.button, /transform/, 'the button itself transitions its hover lift');
    // Icons deliberately do NOT transition transform (interactions.css):
    // a second transform on top of the button's lift feels jittery.
    assert.match(transitions.icon, /color/);
    assert.doesNotMatch(transitions.icon, /transform/, 'icons get no second transform over the button lift');
    await control.hover();
    const effects = await page.evaluate(() => document.documentElement.dataset.effects);
    if (effects === 'lite') {
      // CI runners have few cores, so auto effects correctly selects lite:
      // no lift there. Force full effects to prove the lift still exists.
      assert.equal(await control.evaluate((el) => getComputedStyle(el).transform), 'none', 'lite effects disables hover lift');
      await page.evaluate(() => { document.documentElement.dataset.effects = 'full'; });
      await page.mouse.move(0, 0); await control.hover();
    }
    // Wait for the 240ms transition to actually land instead of sleeping a
    // fixed 280ms, which slow CI runners can miss.
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#btn-home')).transform !== 'none', null, { timeout: 5000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#btn-home')).transform === 'none', null, { timeout: 5000 });
    assert.equal(await control.locator('svg').evaluate((el) => getComputedStyle(el).animationName), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.mouse.move(0, 0);
  });
  await step('home search, browser menu and Ctrl+, open the full internal Settings page', async () => {
    await page.locator('#nt-input').focus(); assert.match(await page.locator('#nt-search').getAttribute('class'), /is-focused/);
    await page.locator('#nt-go').click(); assert.match(await page.locator('#nt-search').getAttribute('class'), /is-empty/);
    await page.locator('#nt-input').fill('vespera://settings'); await page.locator('#nt-go').click();
    await page.waitForSelector('.settings-layout');
    assert.equal(await page.locator('.settings-layer').count(), 0, 'Settings no longer renders a floating panel');
    assert.match(await page.locator('#omni-input').inputValue(), /^vespera:\/\/settings/);
    assert.equal(await page.locator('#btn-back').isDisabled(), false, 'Settings is part of the current tab history');
    assert.ok(await page.locator('.settings-nav [data-section="privacy"]').count());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.settings-layout').count(), 1, 'Escape does not dismiss a normal page');
    await go('vespera://newtab'); await page.waitForSelector('.nt-hero');
    await page.locator('#site-info').click();
    assert.match(await page.locator('.site-info-popover').textContent(), /Site privacy settings/, 'site-specific settings remain available');
    await page.locator('.site-info-popover [data-site-action="privacy"]').click();
    await page.waitForFunction(() => document.querySelector('.settings-layout .settings-nav a.active')?.dataset.section === 'privacy', null, { timeout: 10000 });
    assert.match(await page.locator('#omni-input').inputValue(), /#privacy$/, 'the site privacy control opens its Settings section');
    await go('vespera://newtab'); await page.waitForSelector('.nt-hero');
    await page.locator('#omni-input').blur();
    await page.keyboard.press('Control+,'); await page.waitForSelector('dialog.settings-popup .settings-layout', { timeout: 10000 });
    // The popup opens over the current page: the new-tab hero is still the
    // page underneath, and the omnibox is empty-or-newtab — an empty address
    // bar on the new-tab page is normal browser behavior (omnibox.js blanks
    // vespera://newtab), not a navigation away from it.
    assert.equal(await page.locator('.nt-hero').count(), 1, 'Ctrl+, opens the settings popup over the current page');
    assert.match(await page.locator('#omni-input').inputValue(), /^$|^vespera:\/\/newtab/, 'omnibox stays on the new-tab page under the settings popup');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog.settings-popup'), null, { timeout: 10000 });
    await page.locator('#btn-settings').click(); await page.waitForSelector('dialog.settings-popup');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog.settings-popup'), null, { timeout: 10000 });
    await page.locator('#btn-settings').click(); await page.waitForSelector('dialog.settings-popup');
    await page.locator('[data-settings-close]').click();
    await page.waitForFunction(() => !document.querySelector('dialog.settings-popup'), null, { timeout: 10000 });
    await go('vespera://newtab'); await page.waitForSelector('.nt-hero');
    await page.locator('.nt-hero h1').click({ button: 'right' }); assert.equal(await page.locator('.context-menu').count(), 1);
    assert.match(await page.locator('.context-menu').textContent(), /Customize home/); await page.keyboard.press('Escape');
  });
  await step('tab groups can be created, renamed and joined by Alt-dragging', async () => {
    const first = page.locator('#tabstrip .tab').first();
    await first.click({ button: 'right' });
    await page.locator('.menu [data-tab-act="group"]').click();
    await page.waitForSelector('.group-editor-menu');
    await page.locator('[data-group-name]').fill('Starter group');
    await page.locator('[data-group-name]').press('Enter');
    assert.equal(await page.locator('#tabstrip .tab.grouped').count(), 1);
    await page.keyboard.press('Control+t');
    assert.equal(await page.locator('#tabstrip .tab').count(), 2);
    // A plain drag only reorders; holding Alt while dropping onto a tab groups them.
    await page.keyboard.down('Alt');
    await page.locator('#tabstrip .tab').nth(1).dragTo(page.locator('#tabstrip .tab').first());
    await page.keyboard.up('Alt');
    assert.equal(await page.locator('#tabstrip .tab.grouped').count(), 2);
    await page.locator('#tabstrip .tab.grouped').first().click({ button: 'right' });
    await page.locator('[data-group-name]').fill('Research');
    await page.locator('[data-tab-act="rename"]').click();
    assert.equal(await page.locator('.tab-group-header .tab-group-title').first().textContent(), 'Research');
    assert.equal(await page.locator('#tabstrip .tab-group-label').count(), 0, 'group names are not repeated as tags on individual tabs');
    await page.locator('#tabstrip .tab.grouped').first().click({ button: 'right' });
    await page.locator('[data-tab-act="ungroup"]').click();
    assert.equal(await page.locator('#tabstrip .tab.grouped').count(), 1);
    await page.keyboard.press('Control+w');
    assert.equal(await page.locator('#tabstrip .tab').count(), 1);
  });
  await step('tab groups rename, recolor, collapse, expand and persist across both layouts', async () => {
    const current = page.locator('#tabstrip .tab.active');
    await current.click({ button: 'right' }); await page.waitForSelector('.tab-actions-menu');
    await page.locator('.tab-actions-menu [data-action="new-group"]').click();
    await page.waitForSelector('.group-editor-menu');
    await page.locator('[data-group-name]').fill('Weekend plans');
    await page.locator('[data-group-color-choice="pink"]').click();
    await page.locator('[data-group-name]').press('Enter');
    const header = page.locator('.tab-group-header').first();
    await page.waitForFunction(() => document.querySelector('.tab-group-header')?.textContent.includes('Weekend plans'));
    const groupId = await header.getAttribute('data-group-header');
    assert.equal(await header.getAttribute('data-group-color'), 'pink');
    await header.click({ button: 'right' });
    await page.waitForSelector('.group-editor-menu');
    await page.locator('[data-group-action="newtab"]').click();
    await page.waitForFunction((id) => document.querySelectorAll(`#tabstrip [data-id][data-group-id="${id}"]`).length === 2, groupId);
    await page.locator(`#tabstrip [data-group-toggle="${groupId}"]`).click();
    assert.equal(await page.locator(`#tabstrip [data-group-toggle="${groupId}"]`).getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator(`#tabstrip [data-id][data-group-id="${groupId}"]`).count(), 0);
    await page.locator(`#tabstrip [data-group-toggle="${groupId}"]`).click();
    assert.equal(await page.locator(`#tabstrip [data-id][data-group-id="${groupId}"]`).count(), 2);

    // Create a second group, then drag the first group to the end of the strip.
    await page.locator('#btn-newtab').click();
    await page.locator('#tabstrip .tab.active').click({ button: 'right' });
    await page.locator('.tab-actions-menu [data-action="new-group"]').click();
    await page.waitForSelector('.group-editor-menu');
    await page.locator('[data-group-name]').fill('Reading list');
    await page.locator('[data-group-name]').press('Enter');
    const secondHeader = page.locator('.tab-group-header').nth(1);
    const secondGroupId = await secondHeader.getAttribute('data-group-header');
    const targetBox = assertFiniteBox('second group header', await secondHeader.boundingBox());
    await page.locator(`#tabstrip [data-group-header="${groupId}"]`).dragTo(secondHeader, { sourcePosition: { x: 4, y: targetBox.height / 2 }, targetPosition: { x: targetBox.width - 2, y: targetBox.height / 2 } });
    assert.deepEqual(await page.locator('.tab-group-header').evaluateAll((headers) => headers.map((node) => node.dataset.groupHeader)), [secondGroupId, groupId]);

    await go('vespera://settings#tabs');
    await page.locator('.settings-layout .settings-content [data-setting="tabBehavior.tabGroupsEnabled"]').uncheck();
    await go('vespera://newtab');
    assert.equal(await page.locator('#tabstrip .tab-group-header').count(), 0);
    assert.equal(await page.locator(`#tabstrip [data-id][data-group-id="${groupId}"]`).count(), 2, 'disabling groups preserves their membership');
    await go('vespera://settings#tabs');
    await page.locator('.settings-layout .settings-content [data-setting="tabBehavior.tabGroupsEnabled"]').check();
    await go('vespera://newtab');
    await page.waitForSelector(`#tabstrip [data-group-header="${groupId}"]`);
    await go('vespera://settings#tabs');
    const settings = page.locator('.settings-layout .settings-content');
    await settings.locator('[data-segment="tabLayout"] [data-v="vertical"]').click();
    await go('vespera://newtab');
    await page.waitForSelector(`#vtabs-list [data-group-header="${groupId}"]`);
    assert.equal(await page.locator(`#vtabs-list [data-id][data-group-id="${groupId}"]`).count(), 2);
    await page.locator(`#vtabs-list [data-group-toggle="${groupId}"]`).click();
    assert.equal(await page.locator(`#vtabs-list [data-id][data-group-id="${groupId}"]`).count(), 0);
    await page.locator(`#vtabs-list [data-group-toggle="${groupId}"]`).click();
    const verticalTarget = page.locator(`#vtabs-list [data-group-header="${groupId}"]`);
    const verticalBox = assertFiniteBox('vertical group header', await verticalTarget.boundingBox());
    await page.locator(`#vtabs-list [data-group-header="${secondGroupId}"]`).dragTo(verticalTarget, { sourcePosition: { x: 4, y: verticalBox.height / 2 }, targetPosition: { x: verticalBox.width / 2, y: verticalBox.height - 2 } });
    assert.deepEqual(await page.locator('#vtabs-list [data-group-header]').evaluateAll((headers) => headers.map((node) => node.dataset.groupHeader)), [groupId, secondGroupId]);
    await go('vespera://settings#tabs');
    await page.locator('.settings-layout .settings-content [data-segment="tabLayout"] [data-v="horizontal"]').click();
    await go('vespera://newtab');
    await page.waitForTimeout(700); await page.reload(); await page.waitForSelector('#tabstrip .tab.active');
    assert.deepEqual(await page.locator('.tab-group-header').evaluateAll((headers) => headers.map((node) => node.dataset.groupHeader)), [groupId, secondGroupId], 'vertical group order survives a session reload');
    assert.equal(await page.locator(`#tabstrip [data-group-header="${groupId}"]`).getAttribute('data-group-color'), 'pink');
    await page.locator(`#tabstrip [data-group-header="${secondGroupId}"]`).click({ button: 'right' });
    await page.locator('[data-group-action="close"]').click();
    await page.locator(`#tabstrip [data-group-header="${groupId}"]`).click({ button: 'right' });
    await page.locator('[data-group-action="ungroup"]').click();
    assert.equal(await page.locator('.tab-group-header').count(), 0);
    await page.keyboard.press('Control+w'); assert.equal(await page.locator('#tabstrip .tab').count(), 1);
  });
  await step('closing a tab group saves it, and reopening restores the whole group', async () => {
    await page.keyboard.press('Control+t');
    await page.locator('#tabstrip .tab.active').click({ button: 'right' });
    await page.locator('.tab-actions-menu [data-action="new-group"]').click();
    await page.waitForSelector('.group-editor-menu');
    await page.locator('[data-group-name]').fill('YT Stuff');
    await page.locator('[data-group-name]').press('Enter');
    await page.waitForFunction(() => document.querySelector('.tab-group-header')?.textContent.includes('YT Stuff'));
    const header = page.locator('.tab-group-header').first();
    const groupId = await header.getAttribute('data-group-header');
    await header.click({ button: 'right' });
    await page.locator('[data-group-action="newtab"]').click();
    await page.waitForFunction((id) => document.querySelectorAll(`#tabstrip [data-id][data-group-id="${id}"]`).length === 2, groupId);
    const tabsBefore = await page.locator('#tabstrip .tab').count();
    await page.locator(`#tabstrip [data-group-header="${groupId}"]`).click({ button: 'right' });
    await page.locator('[data-group-action="close"]').click();
    assert.equal(await page.locator('.tab-group-header').count(), 0);
    assert.equal(await page.locator('#tabstrip .tab').count(), tabsBefore - 2);
    assert.match(await page.locator('.toast').last().textContent(), /Ctrl\+Shift\+T/);
    await page.keyboard.press('Control+Shift+t');
    await page.waitForFunction(() => document.querySelector('.tab-group-header')?.textContent.includes('YT Stuff'));
    const restored = page.locator('.tab-group-header').first();
    assert.equal((await restored.textContent()).includes('YT Stuff'), true);
    assert.equal(await page.locator(`#tabstrip [data-id][data-group-id="${await restored.getAttribute('data-group-header')}"]`).count(), 2, 'the whole group reopens, not one tab at a time');
    await page.locator('.tab-group-header').first().click({ button: 'right' });
    await page.locator('[data-group-action="close"]').click();
    assert.equal(await page.locator('#tabstrip .tab').count(), 1, 'closing the reopened group leaves the starting tab');
  });
  await step('private browsing landing page explains what is and is not hidden', async () => {
    await go('vespera://private'); await page.waitForSelector('.private-page');
    const privateCopy = await page.locator('.private-page').textContent();
    assert.match(privateCopy, /browsing privately|temporary session/, 'the landing page explains the privacy mode in use');
    assert.match(privateCopy, /Vespera won't save/);
    assert.match(privateCopy, /internet service provider/);
    await page.locator('#private-new-tab').click();
    assert.equal(await page.locator('#tabstrip .tab').count(), 2);
    await page.keyboard.press('Control+w');
    await go('vespera://newtab');
  });
  await step('menu toggles closed on the same anchor and opens the full browser Settings page', async () => {
    assert.equal(await page.locator('#btn-menu').getAttribute('aria-label'), 'Toggle Menu');
    assert.equal(await page.locator('#btn-menu').getAttribute('title'), 'Toggle Menu');
    await page.locator('#btn-menu').click(); assert.equal(await page.locator('.browser-menu').getAttribute('aria-label'), 'Toggle Menu');
    await page.locator('#btn-menu').click(); assert.equal(await page.locator('.browser-menu').count(), 0);
    await menu('settings'); assert.equal(await page.locator('.settings-layout').count(), 1);
    assert.equal(await page.locator('.settings-layer').count(), 0);
    assert.match(await page.locator('.settings-layout .settings-nav a.active').textContent(), /You & sync/);
    assert.equal(await page.locator('.settings-layout .settings-nav a').count(), 10);
    const navBox = assertFiniteBox('settings nav', await page.locator('.settings-layout .settings-nav').boundingBox());
    assert.ok(navBox.height < 560, 'section navigation (search + 10 links) hugs its links instead of filling an oversized empty box');
    await page.locator('.settings-layout .settings-nav [data-section="browser"]').click();
    await page.waitForFunction(() => document.querySelector('.settings-layout .settings-nav a.active')?.dataset.section === 'browser', null, { timeout: 10000 });
    // The final section can never scroll its heading past the scroll-spy
    // edge; clicking it must still highlight it and stay highlighted once
    // the smooth scroll settles at the bottom of the page.
    await page.locator('.settings-layout .settings-nav [data-section="about"]').click();
    await page.waitForFunction(() => document.querySelector('.settings-layout .settings-nav a.active')?.dataset.section === 'about', null, { timeout: 10000 });
    // Wait for scroll position to actually settle (stable across samples),
    // not a fixed sleep that slow/headless runners can outlast.
    await page.waitForFunction(() => {
      const el = document.querySelector('.page-scroll:not(.hidden)');
      if (!el) return false;
      const w = window.__vesperaSettle || (window.__vesperaSettle = { top: -1, stable: 0 });
      w.stable = el.scrollTop === w.top ? w.stable + 1 : 0;
      w.top = el.scrollTop;
      return w.stable >= 5;
    }, null, { timeout: 15000, polling: 100 });
    assert.equal(await page.locator('.settings-layout .settings-nav a.active').getAttribute('data-section'), 'about', 'clicked bottom section stays active after scrolling settles');
    const aboutGeometry = assertFiniteGeometry('about section', await settingsSectionGeometry('about'));
    assert.equal(aboutGeometry.found, true, 'about section, nav and scroll container all exist in the real DOM');
    assert.equal(aboutGeometry.activeSection, 'about');
    assert.ok(aboutGeometry.sectionVisibleInContainer, `about section is visible in the scroll container (sectionTop=${aboutGeometry.sectionTop}, container ${aboutGeometry.containerTop}..${aboutGeometry.containerBottom})`);
    await page.locator('.settings-layout .settings-nav [data-section="browser"]').click();
    await page.waitForFunction(() => document.querySelector('.settings-layout .settings-nav a.active')?.dataset.section === 'browser', null, { timeout: 10000 });
    assert.equal(await page.locator('#set-default-browser').count(), 0, 'a website cannot become the default browser, so no disabled button pretends it can');
    assert.equal(await page.locator('#open-default-browser-settings').count(), 0);
    assert.match(await page.locator('#download-desktop').getAttribute('href'), /github\.com\/Makerxm800\/Vespera\/releases\/latest/);
    assert.match(await page.locator('.default-browser-row').textContent(), /installed desktop app/i);
    assert.doesNotMatch(await page.locator('.default-browser-row').textContent(), /now your default/i);
    assert.equal(await page.locator('#replay-tour-2').count(), 1, 'the tour can be replayed from Settings');
    // Clicking a mid-page section must stay active after the smooth scroll
    // settles — scroll-spy must not overwrite it with a neighbouring section.
    await page.locator('.settings-layout .settings-nav [data-section="search"]').click();
    await page.waitForFunction(() => document.querySelector('.settings-layout .settings-nav a.active')?.dataset.section === 'search', null, { timeout: 10000 });
    await page.waitForFunction(() => {
      const el = document.querySelector('.page-scroll:not(.hidden)');
      if (!el) return false;
      const w = window.__vesperaSettle2 || (window.__vesperaSettle2 = { top: -1, stable: 0 });
      w.stable = el.scrollTop === w.top ? w.stable + 1 : 0;
      w.top = el.scrollTop;
      return w.stable >= 5;
    }, null, { timeout: 15000, polling: 100 });
    assert.equal(await page.locator('.settings-layout .settings-nav a.active').getAttribute('data-section'), 'search', 'clicked Search section stays active after scrolling settles');
    const searchGeometry = assertFiniteGeometry('search section', await settingsSectionGeometry('search'));
    assert.equal(searchGeometry.found, true, 'search section (#search), nav and scroll container all exist in the real DOM');
    assert.equal(searchGeometry.activeSection, 'search');
    assert.ok(searchGeometry.sectionVisibleInContainer, `search section is visible in the scroll container (sectionTop=${searchGeometry.sectionTop}, navTop=${searchGeometry.navTop}, container ${searchGeometry.containerTop}..${searchGeometry.containerBottom})`);
    assert.ok(searchGeometry.headingVisibleInContainer, 'search section heading is visible in the scroll container after nav click');
    await page.locator('.settings-nav [data-section="appearance"]').click();
  });
  await step('command-palette searches and utility pages open in new tabs without replacing current work', async () => {
    await page.waitForFunction(() => document.querySelector('#preview-label')?.textContent.includes('GitHub search'));
    const originalId = await page.locator('#tabstrip .tab.active').getAttribute('data-id');
    await page.keyboard.press('Control+k');
    await page.locator('#palette-q').fill('a private search that should stay in its own tab');
    await page.locator('#palette-q').press('Enter');
    await page.waitForFunction((id) => document.querySelectorAll('#tabstrip .tab').length === 2 && document.querySelector('#tabstrip .tab.active')?.dataset.id !== id, originalId);
    assert.match(await page.locator('#omni-input').inputValue(), /^vespera:\/\/search\?q=/);
    const searchId = await page.locator('#tabstrip .tab.active').getAttribute('data-id');
    assert.ok(await page.locator(`#tabstrip [data-id="${originalId}"]`).count());
    await page.keyboard.press('Control+k'); await page.locator('#palette-q').fill('History'); await page.locator('#palette-q').press('Enter');
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'History');
    assert.equal(await page.locator('#tabstrip .tab').count(), 3);
    assert.ok(await page.locator(`#tabstrip [data-id="${searchId}"]`).count(), 'the search result remains open in its own tab');
    await page.keyboard.press('Control+w'); await page.keyboard.press('Control+w');
    await page.waitForFunction((id) => document.querySelectorAll('#tabstrip .tab').length === 1 && document.querySelector('#tabstrip .tab.active')?.dataset.id === id, originalId);
  });
  await step('theme, accent, wallpaper, homepage and clock toggles persist', async () => {
    await page.locator('[data-segment="theme"] [data-v="light"]').click(); assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.locator('[data-accent="teal"]').click(); assert.equal(await page.locator('html').getAttribute('data-accent'), 'teal');
    await page.locator('[data-wallpaper="aurora"]').click();
    await page.locator('[data-setting="clock24"]').check();
    await page.locator('#sel-homepage').selectOption('vespera://welcome');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')));
    assert.equal(saved.theme, 'light'); assert.equal(saved.accent, 'teal'); assert.equal(saved.wallpaper.id, 'aurora'); assert.equal(saved.clock24, true); assert.equal(saved.homepage, 'vespera://welcome');
    await page.locator('#btn-home').click(); assert.match(await page.locator('.welcome-hero').textContent(), /Welcome to Vespera/);
    await page.locator('#btn-back').click(); await page.waitForSelector('.settings-layout');
    assert.match(await page.locator('#omni-input').inputValue(), /^vespera:\/\/settings/);
    await page.locator('#btn-forward').click(); assert.match(await page.locator('.welcome-hero').textContent(), /Welcome to Vespera/);
  });
  await step('custom wallpaper library can add several images, restore them, and remove safely', async () => {
    await go('vespera://settings#appearance'); await page.waitForSelector('#custom-wallpaper-grid');
    await page.locator('#wallpaper-file').setInputFiles([
      { name: 'Mountains.png', mimeType: 'image/png', buffer: tinyWallpaperPng },
      { name: 'Forest.png', mimeType: 'image/png', buffer: tinyWallpaperPng },
    ]);
    await page.waitForFunction(() => document.querySelectorAll('.custom-wallpaper-choice').length === 2);
    const selectedAfterUpload = await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id);
    assert.ok(await page.locator(`[data-wallpaper-select="${selectedAfterUpload}"]`).count(), 'the last imported image becomes active');
    assert.match(await page.locator('#custom-wallpaper-grid').textContent(), /Mountains\.png|Forest\.png/);

    await page.waitForTimeout(220);
    await page.reload(); await page.waitForSelector('.settings-layout');
    await page.waitForFunction(() => document.querySelectorAll('.custom-wallpaper-choice').length === 2);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id), selectedAfterUpload, 'custom images and active selection survive reload');
    assert.match(await page.locator('#custom-wallpaper-grid').textContent(), /Mountains\.png/);
    assert.match(await page.locator('#custom-wallpaper-grid').textContent(), /Forest\.png/);
    assert.equal(await page.locator('#edit-wallpaper').isEnabled(), true, 'the active custom image can be edited');
    await page.locator('#edit-wallpaper').click();
    await page.waitForFunction(() => document.querySelector('#wp-editor')?.classList.contains('open'));
    await page.locator('#wp-zoom').evaluate((input) => { input.value = '175'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaperAdjust.zoom === 1.75);
    assert.equal(await page.locator('#wp-zoom').evaluate((input) => input.nextElementSibling.textContent), '175%', 'the editor updates its live value and saved adjustment');
    await page.locator('#wp-done').click(); await page.waitForTimeout(280);
    const ids = await page.locator('.custom-wallpaper-choice').evaluateAll((buttons) => buttons.map((button) => button.dataset.wallpaperSelect));
    const firstId = ids.find((id) => id !== selectedAfterUpload);
    await page.locator(`[data-wallpaper-select="${firstId}"]`).click();
    await page.waitForFunction((id) => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id === id, firstId);
    await page.locator(`[data-wallpaper-remove="${firstId}"]`).click(); await page.locator('.confirm-dialog [data-confirm]').click();
    await page.waitForFunction(() => document.querySelectorAll('.custom-wallpaper-choice').length === 1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id), 'twilight', 'deleting the active image selects a safe built-in wallpaper');

    await page.locator('#wallpaper-file').setInputFiles({ name: 'Clouds.png', mimeType: 'image/png', buffer: tinyWallpaperPng });
    await page.waitForFunction(() => document.querySelectorAll('.custom-wallpaper-choice').length === 2);
    const cloudId = await page.locator('.custom-wallpaper-choice[aria-label="Use wallpaper Clouds.png"]').getAttribute('data-wallpaper-select');
    assert.ok(cloudId); assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id), cloudId);
    const remainingId = await page.locator('.custom-wallpaper-choice').evaluateAll((buttons) => buttons.find((button) => button.dataset.wallpaperSelect !== document.querySelector('.custom-wallpaper-choice[aria-pressed="true"]')?.dataset.wallpaperSelect)?.dataset.wallpaperSelect);
    await page.locator(`[data-wallpaper-remove="${remainingId}"]`).click(); await page.locator('.confirm-dialog [data-confirm]').click();
    await page.waitForFunction(() => document.querySelectorAll('.custom-wallpaper-choice').length === 1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id), cloudId, 'removing a different image leaves the selection intact');
    await page.locator(`[data-wallpaper-remove="${cloudId}"]`).click(); await page.locator('.confirm-dialog [data-confirm]').click();
    await page.waitForSelector('.wallpaper-empty');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id), 'twilight');

    // Older releases stored one raw Blob under `custom`; it remains selectable and removable.
    await page.evaluate(async (png) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('vespera-wallpapers', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('images', 'readwrite');
        tx.objectStore('images').put(new Blob([Uint8Array.from(png)], { type: 'image/png' }), 'custom');
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
      });
      db.close();
    }, [...tinyWallpaperPng]);
    await page.reload(); await page.waitForSelector('.settings-layout');
    await page.waitForSelector('[data-wallpaper-select="custom"]');
    assert.match(await page.locator('#custom-wallpaper-grid').textContent(), /Custom wallpaper/);
    await page.locator('[data-wallpaper-select="custom"]').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id === 'custom');
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--wallpaper-image').includes('blob:'));
    await page.locator('[data-wallpaper-remove="custom"]').click(); await page.locator('.confirm-dialog [data-confirm]').click();
    await page.waitForSelector('.wallpaper-empty');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).wallpaper.id), 'twilight', 'removing the legacy image falls back safely');
  });
  await step('omnibox suggestions come from local history/bookmarks with no network wait', async () => {
    await page.evaluate(() => {
      localStorage.setItem('vespera.history', JSON.stringify({ items: [{ title: 'Vespera Fixture History', url: 'https://example.com/vespera-fixture', visitedAt: Date.now() }] }));
      localStorage.setItem('vespera.bookmarks', JSON.stringify({ items: [{ title: 'Vespera Fixture Bookmark', url: 'https://example.org/vespera-fixture', addedAt: Date.now() }] }));
    });
    await page.reload(); await page.waitForSelector('#tabstrip .tab', { state: 'visible', timeout: 15000 });
    await go('vespera://newtab'); await page.waitForSelector('.nt-hero');
    const omni = page.locator('#omni-input');
    await omni.click(); await omni.fill('vespera fixture');
    await page.waitForFunction(() => {
      const box = document.querySelector('#suggestions');
      return box && !box.classList.contains('hidden') && box.querySelectorAll('.suggestion').length >= 3
        && box.textContent.includes('Vespera Fixture History') && box.textContent.includes('Vespera Fixture Bookmark');
    }, null, { timeout: 10000 });
    assert.equal(await omni.getAttribute('aria-expanded'), 'true');
    await omni.press('ArrowDown');
    assert.equal(await page.locator('#suggestions .suggestion.selected').count(), 1, 'arrow keys select a suggestion');
    await omni.press('Escape');
    await page.waitForFunction(() => document.querySelector('#suggestions')?.classList.contains('hidden'));
    // Leave no seeded rows behind for later history/bookmark counts.
    await page.evaluate(() => { localStorage.removeItem('vespera.history'); localStorage.removeItem('vespera.bookmarks'); });
    await page.reload(); await page.waitForSelector('#tabstrip .tab', { state: 'visible', timeout: 15000 });
    await go('vespera://newtab'); await page.waitForSelector('.nt-hero');
  });
  await step('vertical tabs retain a working omnibox; all four built-in tools render', async () => {
    await go('vespera://settings'); await page.locator('[data-segment="tabLayout"] [data-v="vertical"]').click();
    assert.equal(await page.locator('#omni-input').count(), 1); assert.equal(await page.locator('#toolbar').isVisible(), true);
    // Settings is a normal page; leave it through browser navigation before the next route.
    await go('vespera://newtab');
    await go('vespera://extensions');
    assert.equal(await page.locator('#ext-grid [data-builtin-card]').count(), 4, 'all built-in tools render');
    assert.equal(await page.locator('[data-builtin-card="reader"] [data-ext-action="reader"]').count(), 1, 'Reader View exposes its action');
    assert.match(await page.locator('.extensions-runtime-note').textContent(), /not available in the hosted preview/i, 'the preview does not pretend to load Chrome extensions');
    await page.locator('[data-ext-toggle="focusMode"]').check(); assert.equal(await page.locator('#sidebar').isVisible(), false);
    await page.locator('[data-ext-toggle="focusMode"]').uncheck(); assert.equal(await page.locator('#sidebar').isVisible(), true);
    await go('vespera://settings'); await page.locator('[data-segment="tabLayout"] [data-v="horizontal"]').click();
    await go('vespera://newtab');
  });
  await step('new, close and reopen tab keyboard controls', async () => {
    await page.keyboard.press('Control+t'); assert.equal(await page.locator('#tabstrip .tab').count(), 2);
    await page.locator('#omni-input').blur(); await page.keyboard.press('Control+w'); assert.equal(await page.locator('#tabstrip .tab').count(), 1);
    await page.keyboard.press('Control+Shift+t'); assert.equal(await page.locator('#tabstrip .tab').count(), 2);
  });
  await step('tabs animate open/close and close buttons stay smooth and compact', async () => {
    await page.locator('#tabstrip .tab.active .close').click();
    assert.equal(await page.locator('#tabstrip .tab').count(), 1);
    assert.ok(await page.locator('.tab-exit-ghost').count() >= 1);
    await page.waitForFunction(() => !document.querySelector('.tab-exit-ghost'));
    await page.keyboard.press('Control+t');
    assert.equal(await page.locator('#tabstrip .tab').count(), 2);
    assert.equal(await page.locator('#tabstrip .tab-enter').count(), 1);
    await page.waitForFunction(() => !document.querySelector('#tabstrip .tab-enter'));
    const radius = await page.locator('#tabstrip .tab.active .close').evaluate((el) => getComputedStyle(el).borderRadius);
    assert.match(radius, /50%/);
    const windowClose = assertFiniteBox('window close button', await page.locator('#wc-close').boundingBox()); assert.ok(windowClose.width <= 32 && windowClose.height <= 32);
    await page.keyboard.press('Control+w'); assert.equal(await page.locator('#tabstrip .tab').count(), 1);
  });
  await step('proxy browsing, title updates, link navigation, back and reload', async () => {
    await go(fixtureUrl + '/?utm_source=test');
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    assert.equal(await page.locator('#omni-input').inputValue(), fixtureUrl + '/');
    await page.locator('#site-info').click();
    assert.match(await page.locator('.site-info-popover').textContent(), /Connection is not secure/);
    assert.match(await page.locator('.site-info-popover').textContent(), /Cookies & site data/);
    await page.keyboard.press('Escape');
    const frame = page.frames().find((f) => f.url().includes('/proxy?'));
    await frame.locator('#next').click({ button: 'right' });
    await page.waitForSelector('.context-menu'); assert.match(await page.locator('.context-menu').textContent(), /Open link in new tab/); await page.keyboard.press('Escape');
    const homeTabId = await page.locator('#tabstrip .tab.active').getAttribute('data-id');
    const startCount = await page.locator('#tabstrip .tab').count();
    await frame.locator('#next').click({ modifiers: ['Control'] });
    await page.waitForFunction((count) => document.querySelectorAll('#tabstrip .tab').length === count + 1, startCount);
    assert.equal(await page.locator('#tabstrip .tab.active').getAttribute('data-id'), homeTabId, 'Control-click opens in a background tab');
    const ctrlTab = page.locator('#tabstrip .tab').filter({ hasText: 'Second page' }).last();
    await ctrlTab.locator('.close').click(); await page.waitForFunction((count) => document.querySelectorAll('#tabstrip .tab').length === count, startCount);
    await frame.locator('#blank').click();
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Second page');
    assert.equal(await page.locator('#tabstrip .tab').count(), startCount + 1, 'target=_blank opens a managed browser tab');
    await page.locator('#tabstrip .tab.active .close').click(); await page.waitForFunction((count) => document.querySelectorAll('#tabstrip .tab').length === count, startCount);
    await frame.locator('#next').click();
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Second page');
    await page.locator('#btn-back').click();
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    await page.locator('#btn-reload').click();
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
  });
  await step('middle-click, mute controls, hover cards and memory preferences work', async () => {
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    let frame = page.frames().find((f) => f.url().includes('/proxy?'));
    await page.locator('#tabstrip .tab.active').hover(); await page.waitForSelector('.tab-hovercard');
    assert.match(await page.locator('.tab-hovercard').textContent(), /Fixture Home/);
    assert.ok(await page.locator('.tab-hovercard [data-hover-preview]').count(), 'thumbnail previews are enabled by default');
    assert.ok(await page.locator('.tab-hovercard .tab-hovercard-favicon img, .tab-hovercard .tab-hovercard-favicon .favicon-letter').count(), 'hover card shows the site favicon or letter avatar');
    assert.doesNotMatch(await page.locator('.tab-hovercard').textContent(), /GB app process|Loading/, 'no scary memory text or stuck Loading on the hover card');
    await page.mouse.move(700, 400);
    await page.locator('#tabstrip .tab.active').click({ button: 'right' });
    await page.locator('.tab-actions-menu [data-action="mute"]').click();
    await frame.waitForFunction(() => document.querySelector('#fixture-audio')?.muted === true);
    assert.equal(await page.locator('#tabstrip .tab.active [data-audio-toggle]').getAttribute('aria-label'), 'Unmute Fixture Home');
    await page.locator('#tabstrip .tab.active [data-audio-toggle]').click();
    await frame.waitForFunction(() => document.querySelector('#fixture-audio')?.muted === false);
    const before = await page.locator('#tabstrip .tab').evaluateAll((rows) => rows.map((row) => row.dataset.id));
    const activeId = await page.locator('#tabstrip .tab.active').getAttribute('data-id');
    await frame.locator('#next').click({ button: 'middle' });
    await page.waitForFunction((count) => document.querySelectorAll('#tabstrip .tab').length === count, before.length + 1);
    const afterMiddle = await page.locator('#tabstrip .tab').evaluateAll((rows) => rows.map((row) => row.dataset.id));
    const openedId = afterMiddle.find((id) => !before.includes(id));
    assert.equal(await page.locator('#tabstrip .tab.active').getAttribute('data-id'), activeId);
    assert.equal(afterMiddle.indexOf(openedId), afterMiddle.indexOf(activeId) + 1, 'middle-clicked links open beside the current tab');
    await page.waitForFunction((id) => document.querySelector(`#tabstrip [data-id="${id}"] .title`)?.textContent === 'Second page', openedId);
    await page.locator(`#tabstrip .tab[data-id="${openedId}"]`).click({ button: 'middle' });
    assert.equal(await page.locator('#tabstrip .tab').count(), before.length, 'middle-click closes the tab when enabled');

    const baseCount = await page.locator('#tabstrip .tab').count();
    await go('vespera://settings#tabs');
    const layoutSettings = page.locator('.settings-layout .settings-content');
    await layoutSettings.locator('[data-setting="tabBehavior.openTabsNextToCurrent"]').uncheck();
    await layoutSettings.locator('[data-setting="tabBehavior.hideCloseButtons"]').check();
    await layoutSettings.locator('[data-setting="tabBehavior.scrollableTabStrip"]').uncheck();
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    assert.equal(await page.locator('body').evaluate((el) => el.classList.contains('tabs-hide-close')), true);
    assert.equal(await page.locator('body').evaluate((el) => el.classList.contains('tabs-no-scroll')), true);
    assert.equal(await page.locator('#tabstrip .tab.active .close').isVisible(), false);
    if (await page.locator('#tabstrip .tab').count() < 2) await page.locator('#btn-newtab').click();
    await page.locator('#tabstrip .tab').first().click();
    const orderBeforeNew = await page.locator('#tabstrip .tab').evaluateAll((rows) => rows.map((row) => row.dataset.id));
    await page.locator('#btn-newtab').click();
    const orderAfterNew = await page.locator('#tabstrip .tab').evaluateAll((rows) => rows.map((row) => row.dataset.id));
    const lastOpened = orderAfterNew.find((id) => !orderBeforeNew.includes(id));
    assert.equal(orderAfterNew.indexOf(lastOpened), orderAfterNew.length - 1, 'disabling beside-current opens tabs at the end');
    while (await page.locator('#tabstrip .tab').count() > baseCount) await page.keyboard.press('Control+w');
    await go('vespera://settings#tabs');
    const restoreLayoutSettings = page.locator('.settings-layout .settings-content');
    await restoreLayoutSettings.locator('[data-setting="tabBehavior.openTabsNextToCurrent"]').check();
    await restoreLayoutSettings.locator('[data-setting="tabBehavior.hideCloseButtons"]').uncheck();
    await restoreLayoutSettings.locator('[data-setting="tabBehavior.scrollableTabStrip"]').check();
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');

    await go('vespera://settings#tabs');
    const settings = page.locator('.settings-layout .settings-content');
    await settings.locator('[data-setting-select="tabBehavior.tabHoverMode"]').selectOption('preview');
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    await page.locator('#tabstrip .tab.active').hover(); await page.waitForSelector('.tab-hovercard.has-preview');
    assert.ok(await page.locator('.tab-hovercard [data-hover-preview]').count(), 'preview area renders in preview mode');
    assert.doesNotMatch(await page.locator('.tab-hovercard').textContent(), /GB app process/, 'no scary memory text on the hover card');
    await page.mouse.move(700, 400);

    await go('vespera://settings#tabs');
    const settingsAgain = page.locator('.settings-layout .settings-content');
    await settingsAgain.locator('[data-setting-select="tabBehavior.tabHoverMode"]').selectOption('tooltip');
    await settingsAgain.locator('[data-setting="tabBehavior.memoryUsageOnHover"]').uncheck();
    await settingsAgain.locator('[data-segment="tabBehavior.inactiveTabAppearance"] [data-v="dimmed"]').click();
    assert.equal(await page.locator('body').evaluate((el) => el.classList.contains('tabs-inactive-dimmed')), true);
    await settingsAgain.locator('[data-segment="tabBehavior.inactiveTabAppearance"] [data-v="minimal"]').click();
    assert.equal(await page.locator('body').evaluate((el) => el.classList.contains('tabs-inactive-minimal')), true);
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    await page.locator('#tabstrip .tab.active').hover(); await page.waitForTimeout(450);
    assert.equal(await page.locator('.tab-hovercard').count(), 0, 'tooltip mode with memory off uses the native tab tooltip');
    assert.match(await page.locator('#tabstrip .tab.active').getAttribute('title'), /Fixture Home/);
    await page.mouse.move(700, 400);

    await go('vespera://settings#tabs');
    const restoreSettings = page.locator('.settings-layout .settings-content');
    await restoreSettings.locator('[data-setting-select="tabBehavior.tabHoverMode"]').selectOption('card');
    await restoreSettings.locator('[data-setting="tabBehavior.memoryUsageOnHover"]').check();
    await restoreSettings.locator('[data-setting-select="tabBehavior.tabAudioMode"]').selectOption('click-to-mute');
    await restoreSettings.locator('[data-segment="tabBehavior.inactiveTabAppearance"] [data-v="balanced"]').click();
    await restoreSettings.locator('[data-setting="tabBehavior.middleClickOpensTab"]').uncheck();
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    const countBeforeCurrent = await page.locator('#tabstrip .tab').count();
    frame = page.frames().find((f) => f.url().includes('/proxy?'));
    await frame.locator('#next').click({ button: 'middle' });
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Second page');
    assert.equal(await page.locator('#tabstrip .tab').count(), countBeforeCurrent, 'disabling middle-click tab opening navigates the current tab');
    await go('vespera://settings#tabs');
    await page.locator('.settings-layout .settings-content [data-setting="tabBehavior.middleClickOpensTab"]').check();
    await page.locator('.settings-layout .settings-content [data-setting="tabBehavior.middleClickClosesTab"]').uncheck();
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    await page.locator('#tabstrip .tab.active').click({ button: 'middle' });
    assert.equal(await page.locator('#tabstrip .tab').count(), countBeforeCurrent, 'disabling middle-click tab closing leaves the tab open');
    await go('vespera://settings#tabs');
    await page.locator('.settings-layout .settings-content [data-setting="tabBehavior.middleClickClosesTab"]').check();
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
  });
  await step('Shields block a real tracker resource and update the badge', async () => {
    await page.waitForFunction(() => Number(document.querySelector('#shield-count')?.textContent) > 0);
    assert.ok(Number(await page.locator('#shield-count').textContent()) >= 1);
  });
  await step('Privacy Hub controls, live stats and per-site exceptions work', async () => {
    await go('vespera://privacy'); await page.waitForSelector('.privacy-hub');
    assert.ok(Number(await page.locator('#hub-total').textContent()) >= 1);
    await page.locator('#hub-enabled').uncheck();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).shields.enabled), false);
    await page.locator('#hub-enabled').check();
    await page.locator('#hub-blockAds').uncheck();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).shields.blockAds), false);
    await page.locator('#hub-blockAds').check();
    await page.locator('#hub-site-enabled').uncheck();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vespera.settings')).allowlist['127.0.0.1']), true);
    assert.equal(await page.locator('.hub-exception').count(), 1);
    await page.locator('[data-remove-exception]').click(); assert.equal(await page.locator('.hub-exception').count(), 0);
    const settingsButton = assertFiniteBox('hub settings button', await page.locator('#hub-settings').boundingBox()); assert.ok(settingsButton.height <= 34);
    await page.locator('#hub-return-site').click();
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
  });
  await step('history shows useful visit details and opens a result without replacing the library tab', async () => {
    await page.locator('#btn-bookmark').click();
    await page.waitForFunction(() => {
      try { return (JSON.parse(localStorage.getItem('vespera.bookmarks') || '{}').items || []).some((item) => item.url.includes('127.0.0.1')); }
      catch { return false; }
    }, null, { timeout: 5000 });
    await go('vespera://bookmarks'); assert.equal(await page.locator('.bm-card').count(), 1);
    await go('vespera://history'); assert.ok(await page.locator('.hist-row').count() >= 1);
    assert.ok(await page.locator('.hist-row .h-site').count() >= 1);
    assert.ok(await page.locator('.hist-row time[datetime]').count() >= 1);
    const before = await page.locator('#tabstrip .tab').count();
    await page.locator('.hist-row [data-visit]').first().click();
    await page.waitForFunction((count) => document.querySelectorAll('#tabstrip .tab').length === count + 1, before);
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    await page.locator('#tabstrip .tab.active .close').click();
    await page.waitForFunction((count) => document.querySelectorAll('#tabstrip .tab').length === count, before);
    assert.equal(await page.locator('#tabstrip .tab.active .title').textContent(), 'History');
  });
  await step('downloads retrieve a real file and report browser handoff', async () => {
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    const frame = page.frames().find((f) => f.url().includes('/proxy?'));
    const pending = page.waitForEvent('download'); await frame.locator('#file').click(); const download = await pending;
    assert.equal(download.suggestedFilename(), 'hello.txt');
    await page.waitForFunction(() => {
      try { return JSON.parse(localStorage.getItem('vespera.downloads') || '[]').some((item) => item.name === 'hello.txt' && item.status === 'browser'); }
      catch { return false; }
    }, null, { timeout: 20000 });
    await page.locator('#btn-downloads').click();
    assert.match(await page.locator('.recent-downloads-menu').textContent(), /hello.txt/);
    await page.locator('[data-open-downloads]').click();
    await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Downloads', null, { timeout: 20000 });
    await page.waitForFunction(() => { const text = document.querySelector('#d-list')?.textContent || ''; return text.includes('hello.txt') && /Downloaded|Sent to browser downloads/.test(text); }, null, { timeout: 20000 });
  });
  await step('Reader View extracts the last article and returns to the extensions page', async () => {
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    await go('vespera://extensions'); await page.locator('[data-ext-action="reader"]').click();
    await page.waitForSelector('#reader-text'); assert.match(await page.locator('#reader-text').textContent(), /calmer web/);
    await page.locator('#reader-back').click(); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Extensions');
  });
  await step('restricted preview search has honest GitHub results and a full-web link', async () => {
    await page.route(/\/proxy\?.*api\.github\.com/, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify( { total_count: 1, items: [{ full_name: 'example/vespera', name: 'vespera', html_url: 'https://github.com/example/vespera', description: 'A test project', stargazers_count: 12, language: 'JavaScript', updated_at: '2026-11-07T00:00:00Z' }] }) }));
    await go('vespera://search?q=vespera'); await page.waitForSelector('.search-result', { timeout: 20000 }); assert.match(await page.locator('.search-result').textContent(), /A test project/);
    assert.match(await page.locator('.search-page').textContent(), /public GitHub repositories/);
  });
  await step('web search renders real result cards from the privacy proxy', async () => {
    const feed = '<?xml version="1.0"?><rss version="2.0"><channel><title>Bing</title><item><title>Vespera browser review</title><link>https://example.com/vespera-review</link><description>A thoughtful look at the Vespera browser.</description></item><item><title>Privacy browsers compared</title><link>https://example.org/privacy-browsers</link><description>How modern privacy browsers stack up.</description></item></channel></rss>';
    await page.route(/\/proxy\?.*bing\.com/, (route) => route.fulfill({ contentType: 'text/xml', body: feed }));
    await go('vespera://websearch?q=vespera'); await page.waitForSelector('.search-result', { timeout: 20000 });
    assert.equal(await page.locator('.search-result').count(), 2);
    assert.match(await page.locator('.search-result').first().textContent(), /Vespera browser review/);
    assert.match(await page.locator('.web-search-page').textContent(), /without running the search page's scripts/);
    await page.unroute(/\/proxy\?.*bing\.com/); await page.unroute(/\/proxy\?.*api\.github\.com/);
  });
  await step('personal account registers, persists, syncs and signs in/out', async () => {
    await go('vespera://account'); await page.waitForSelector('.auth-card');
    const submitSize = assertFiniteBox('account submit button', await page.locator('#a-submit').boundingBox()); assert.ok(submitSize.height <= 36);
    await page.locator('#tab-register').click();
    await page.locator('#a-name').fill('Preview Tester');
    await page.locator('#a-email').fill('preview-tester@example.com');
    await page.locator('#a-pass').fill('correct-horse-battery');
    await page.locator('[data-toggle-password="a-pass"]').click(); assert.equal(await page.locator('#a-pass').getAttribute('type'), 'text');
    await page.locator('[data-toggle-password="a-pass"]').click();
    await page.locator('#a-submit').click(); await page.waitForSelector('#p-sync-now');
    assert.match(await page.locator('.profile-name').textContent(), /Preview Tester/);
    assert.ok(await page.evaluate(() => localStorage.getItem('vespera.token')));
    await page.waitForTimeout(700); await page.reload(); await page.waitForSelector('#p-sync-now');
    await page.locator('#p-sync-now').click(); await page.waitForFunction(() => document.querySelector('#p-sync-status')?.textContent === 'Synced', null, { timeout: 20000 });
    await page.locator('#p-signout').click(); await page.waitForSelector('#auth-form');
    assert.equal(await page.evaluate(() => localStorage.getItem('vespera.token')), null);
    await page.locator('#a-email').fill('preview-tester@example.com');
    await page.locator('#a-pass').fill('correct-horse-battery');
    await page.locator('#a-submit').click(); await page.waitForSelector('#p-sync-now');
    await page.locator('#p-signout').click(); await page.waitForSelector('#auth-form');
    await go('vespera://settings#account');
    await page.waitForSelector('#download-local-backup');
    const backupDownload = page.waitForEvent('download');
    await page.locator('#download-local-backup').click();
    const backup = await backupDownload;
    assert.ok(backup.suggestedFilename().startsWith('Vespera-Backup-') && backup.suggestedFilename().endsWith('.json'));
    await go('vespera://newtab');
  });
  await step('release notes identify the running build and link to published installers', async () => {
    await menu('updates'); await page.waitForSelector('.updates-page');
    assert.ok((await page.locator('.updates-page').textContent()).includes(appVersion), 'release notes identify the current package version');
    assert.match(await page.locator('.updates-page a[href*="releases"]').first().getAttribute('href'), /github\.com\/Makerxm800\/Vespera\/releases/);
    const tabsBefore = await page.locator('#tabstrip .tab').count();
    await page.locator('.updates-page a[href*="releases"]').first().click();
    await page.waitForFunction((n) => document.querySelectorAll('#tabstrip .tab').length === n + 1, tabsBefore);
    assert.ok(page.url().startsWith(base), 'release links open in a Vespera tab instead of leaving the app');
    await page.keyboard.press('Control+w');
  });
  await step('extensions page stays honest in the preview; updates page gains a working update button', async () => {
    await go('vespera://extensions'); await page.waitForSelector('.extensions-page');
    assert.equal(await page.locator('#ext-grid [data-builtin-card]').count(), 4, 'the preview lists the four built-in tools');
    assert.match(await page.locator('.extensions-runtime-note').textContent(), /not available in the hosted preview/i, 'the page explains that Chrome extensions need the desktop app');
    assert.equal(await page.locator('[data-builtin-card="shields"] [data-ext-status="shields"]').count(), 1, 'built-in tools show a live status');
    await go('vespera://updates'); await page.waitForSelector('.updates-page');
    assert.ok(await page.locator('#update-check').count(), 'the updates page has a check-for-updates button');
    assert.equal(await page.locator('#update-check').isDisabled(), true, 'the web preview cannot install desktop builds');
    await go('vespera://settings#about'); await page.waitForSelector('#settings-check-update');
    assert.equal(await page.locator('#settings-check-update').isDisabled(), true, 'settings exposes the same update button');
  });
  await step('tab controls live in Settings, the menu offers updates and right-click inspect', async () => {
    await page.locator('#btn-menu').click();
    assert.ok(await page.locator('.browser-menu [data-menu-toggle]').count() >= 4, 'menu toggles are proper switches (vertical tabs, sidebar, bookmarks bar, focus mode)');
    assert.equal(await page.locator('.browser-menu [data-menu-toggle="bookbar"]').getAttribute('aria-checked') !== null, true, 'bookmarks bar toggle exposes its state');
    assert.match(await page.locator('.browser-menu').textContent(), /Check for updates/);
    assert.match(await page.locator('.browser-menu').textContent(), /Tab settings/);
    await page.keyboard.press('Escape');
    await go(fixtureUrl); await page.waitForFunction(() => document.querySelector('#tabstrip .tab.active .title')?.textContent === 'Fixture Home');
    await page.locator('#tabstrip .tab.active').click({ button: 'right' });
    await page.waitForSelector('.tab-actions-menu');
    assert.match(await page.locator('.tab-actions-menu').textContent(), /Inspect/);
    await page.keyboard.press('Escape');
    await page.locator('#content').click({ button: 'right' });
    await page.waitForSelector('.context-menu');
    assert.match(await page.locator('.context-menu').textContent(), /Inspect/, 'the page context menu offers Inspect');
    await page.keyboard.press('Escape');
  });
  await step('session restores the active tab after a real reload', async () => {
    await go('vespera://history'); await page.waitForTimeout(700); const count = await page.locator('#tabstrip .tab').count();
    await page.reload(); await page.waitForSelector('#tabstrip .tab.active'); assert.equal(await page.locator('#tabstrip .tab').count(), count); assert.match(await page.locator('#omni-input').inputValue(), /history/);
  });
  await step('preview minimize/close are honest, reversible dock actions', async () => {
    await page.locator('#wc-min').click(); assert.equal(await page.locator('#app').isVisible(), false); await page.locator('#web-restore').click();
    await page.locator('#wc-close').click(); await page.locator('[data-cancel]').click(); assert.equal(await page.locator('#app').isVisible(), true);
    await page.locator('#wc-close').click(); await page.locator('[data-confirm]').click(); await page.locator('#app').waitFor({ state: 'hidden' }); await page.locator('#web-restore').click();
  });
  await step('standalone app manifest and shell worker are served', async () => {
    const manifest = await page.request.get(base + '/manifest.webmanifest'); assert.equal(manifest.status(), 200); assert.equal((await manifest.json()).display, 'standalone');
    assert.equal((await page.request.get(base + '/sw.js')).status(), 200);
    assert.equal((await page.request.get(base + '/assets/icon-512.png')).status(), 200);
  });
  await step('small viewport keeps controls on screen without horizontal overflow', async () => {
    await page.setViewportSize({ width: 390, height: 844 }); await go('vespera://newtab');
    const size = assertFiniteGeometry('small viewport', await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: innerWidth }))); assert.ok(size.scroll <= size.width + 1);
    assert.equal(await page.locator('#wc-min').isVisible(), true); assert.equal(await page.locator('#btn-menu').isVisible(), true);
    for (const route of ['vespera://privacy', 'vespera://account']) {
      await go(route); await page.waitForTimeout(120);
      const fit = await page.evaluate(() => { const el = document.querySelector('.page-scroll:not(.hidden)'); return Boolean(el) && Number.isFinite(el.scrollWidth) && Number.isFinite(el.clientWidth) && el.scrollWidth <= el.clientWidth + 1; });
      assert.ok(fit, route + ' fits a small viewport');
    }
    await go('vespera://settings#privacy'); await page.waitForSelector('.settings-layout');
    await page.waitForFunction(() => document.querySelector('.settings-layout .settings-nav a.active')?.dataset.section === 'privacy', null, { timeout: 20000 });
    const settingsFit = assertFiniteGeometry('mobile settings', await page.evaluate(() => {
      const page = document.querySelector('.page-scroll:not(.hidden)');
      const layout = page?.querySelector('.settings-layout');
      const nav = layout?.querySelector('.settings-nav');
      const activeEl = nav?.querySelector('a.active');
      const privacyEl = layout?.querySelector('.settings-content > section.section#privacy');
      if (!page || !layout || !nav || !activeEl || !privacyEl) return { found: false };
      const active = activeEl.getBoundingClientRect(), navBox = nav.getBoundingClientRect();
      const privacy = privacyEl.getBoundingClientRect();
      return {
        found: true,
        pageScrollWidth: page.scrollWidth, pageClientWidth: page.clientWidth,
        navScrollWidth: nav.scrollWidth, navClientWidth: nav.clientWidth,
        activeLeft: active.left, activeRight: active.right,
        navLeft: navBox.left, navRight: navBox.right, navBottom: navBox.bottom,
        sectionTop: privacy.top,
        pageFits: page.scrollWidth <= page.clientWidth + 1,
        navScrolls: nav.scrollWidth > nav.clientWidth,
        navIsSingleRow: getComputedStyle(nav).flexWrap === 'nowrap',
        activeVisible: active.left >= navBox.left - 1 && active.right <= navBox.right + 1,
        sectionClearsNav: privacy.top >= navBox.bottom - 1,
      };
    }));
    assert.equal(settingsFit.found, true, 'mobile settings nav, active link and #privacy section exist in the real DOM');
    assert.ok(settingsFit.pageFits, 'full Settings page fits without document overflow on mobile');
    assert.ok(settingsFit.navScrolls && settingsFit.navIsSingleRow, 'section navigation stays on one horizontally scrollable row');
    assert.ok(settingsFit.activeVisible, 'the active section remains visible in the compact navigation');
    assert.ok(settingsFit.sectionClearsNav, 'deep-linked section heading clears the sticky navigation');
  });
  if (errors.length) failures.push({ name: 'no uncaught browser errors', message: errors.join(' | ') });
  if (failures.length) {
    console.error(`\nUI checks: ${passed} passed, ${failures.length} failed`);
    for (const failure of failures) console.error(`FAIL ${failure.name}: ${failure.message}`);
    try { await page.screenshot({ path: 'ui-failure.png', fullPage: true }); console.error('Failure screenshot: ui-failure.png'); } catch {}
    process.exitCode = 1;
  } else {
    console.log(`\n${passed} browser UI checks passed; no uncaught errors.`);
  }
} catch (err) {
  // Only suite setup/teardown reaches here now; step failures are collected.
  console.error(`\nUI checks aborted after ${passed} passed step(s): ${err.message}`);
  if (failures.length) for (const failure of failures) console.error(`FAIL ${failure.name}: ${failure.message}`);
  if (errors.length) console.error('Page errors:', errors.join(' | '));
  try { await page.screenshot({ path: 'ui-failure.png', fullPage: true }); console.error('Failure screenshot: ui-failure.png'); } catch {}
  throw err;
} finally {
  await browser.close();
  service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve));
  fixture.closeAllConnections?.(); await new Promise((resolve) => fixture.close(resolve));
}
