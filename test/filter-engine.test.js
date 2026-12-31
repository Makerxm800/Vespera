'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { FilterEngine } = require('../server/shared/filter-engine');
const { defaultRules } = require('../server/shared/blocklists');

function engine() {
  return new FilterEngine(defaultRules());
}

test('blocks known trackers by domain anchor', () => {
  const e = engine();
  const r = e.match('https://www.google-analytics.com/collect?v=1', 'image',
    { thirdParty: true, documentHost: 'news.example.com' });
  assert.equal(r.blocked, true);
  assert.ok(r.rule.includes('google-analytics'));
});

test('allows first-party requests not matching rules', () => {
  const e = engine();
  const r = e.match('https://news.example.com/main.css', 'stylesheet',
    { thirdParty: false, documentHost: 'news.example.com' });
  assert.equal(r.blocked, false);
});

test('exceptions allow-list matching urls', () => {
  const e = new FilterEngine([
    '||tracker.io^',
    '@@||tracker.io/allowed.js$script',
  ]);
  const blocked = e.match('https://tracker.io/blocked.js', 'script',
    { thirdParty: true, documentHost: 'site.com' });
  const allowed = e.match('https://tracker.io/allowed.js', 'script',
    { thirdParty: true, documentHost: 'site.com' });
  assert.equal(blocked.blocked, true);
  assert.equal(allowed.blocked, false);
  assert.ok(allowed.exception);
});

test('$important beats exceptions', () => {
  const e = new FilterEngine([
    '||evil.io^$important',
    '@@||evil.io^',
  ]);
  const r = e.match('https://evil.io/x', 'other', { thirdParty: true, documentHost: 'site.com' });
  assert.equal(r.blocked, true);
});

test('type options restrict matching', () => {
  const e = new FilterEngine(['||cdn.io^$script']);
  assert.equal(e.match('https://cdn.io/a.js', 'script', { thirdParty: true, documentHost: 's.com' }).blocked, true);
  assert.equal(e.match('https://cdn.io/a.png', 'image', { thirdParty: true, documentHost: 's.com' }).blocked, false);
});

test('third-party option restricts matching', () => {
  const e = new FilterEngine(['||widgets.io^$third-party']);
  assert.equal(e.match('https://widgets.io/x.js', 'script',
    { thirdParty: true, documentHost: 'site.com' }).blocked, true);
  assert.equal(e.match('https://widgets.io/x.js', 'script',
    { thirdParty: false, documentHost: 'widgets.io' }).blocked, false);
});

test('wildcards and separators work', () => {
  const e = new FilterEngine(['*/ads/banner*']);
  assert.equal(e.match('https://x.com/ads/banner1.png', 'image',
    { thirdParty: true, documentHost: 'x.com' }).blocked, true);
  assert.equal(e.match('https://x.com/news/article', 'document',
    { thirdParty: true, documentHost: 'x.com' }).blocked, false);
});

test('badfilter disables a rule', () => {
  const e = new FilterEngine(['||ads.io^', '||ads.io^$badfilter']);
  assert.equal(e.match('https://ads.io/x', 'other', { thirdParty: true, documentHost: 's.com' }).blocked, false);
});

test('cosmetic rules resolve per host with exceptions', () => {
  const e = new FilterEngine([
    '##.sponsored',
    'news.com##.sidebar-ad',
    'news.com#@#.sponsored',
  ]);
  const c = e.cosmeticFor('news.com');
  assert.ok(c.hide.includes('.sidebar-ad'));
  assert.ok(!c.hide.includes('.sponsored'), 'exception removes the hide');
});

test('domain option restricts rule to page domains', () => {
  const e = new FilterEngine(['||cdn.io^$domain=news.com']);
  assert.equal(e.match('https://cdn.io/x.js', 'script',
    { thirdParty: true, documentHost: 'www.news.com' }).blocked, true);
  assert.equal(e.match('https://cdn.io/x.js', 'script',
    { thirdParty: true, documentHost: 'other.org' }).blocked, false);
});

test('blocklist blocks real-world tracker urls', () => {
  const e = engine();
  const cases = [
    ['https://connect.facebook.net/en_US/fbevents.js', 'script', 'shop.example.com', true],
    ['https://sb.scorecardresearch.com/beacon.js', 'script', 'blog.example.com', true],
    ['https://static.hotjar.com/c/hotjar.js', 'script', 'blog.example.com', true],
    ['https://cdn.segment.com/analytics.js', 'script', 'app.example.com', true],
    ['https://assets.example.com/app.js', 'script', 'www.example.com', false],
  ];
  for (const [url, type, host, expectBlocked] of cases) {
    const r = e.match(url, type, { thirdParty: true, documentHost: host });
    assert.equal(r.blocked, expectBlocked, url + ' should be ' + (expectBlocked ? 'blocked' : 'allowed'));
  }
});

test('indexed generic rules: substring, case, anchors, edge wildcards', () => {
  // Pad past the small-list threshold so the trigram index is exercised.
  const pad = Array.from({ length: 80 }, (_, i) => `*/filler-token-${i}/*`);
  const e = new FilterEngine([
    ...pad,
    '*/ads/banner*',          // required trigram is a substring of a URL token
    '*TRACKER-PIXEL*',        // case-insensitive
    '|https://anchored.example/start*',
    'endswith.js|',
    'trailing*|',             // == "trailing occurs", NOT end-anchored
    '**/double-star/**',
  ]);
  const ctx = { thirdParty: true, documentHost: 'news.example.com' };
  assert.equal(e.match('https://x.com/ads/banners.png', 'image', ctx).blocked, true);
  assert.equal(e.match('https://x.com/Tracker-Pixel.gif', 'image', ctx).blocked, true);
  assert.equal(e.match('https://anchored.example/start-here', 'document', ctx).blocked, true);
  assert.equal(e.match('https://other.example/start-here', 'document', ctx).blocked, false);
  assert.equal(e.match('https://x.com/lib/endswith.js', 'script', ctx).blocked, true);
  assert.equal(e.match('https://x.com/lib/endswith.js?v=2', 'script', ctx).blocked, false);
  assert.equal(e.match('https://x.com/trailing/more/path', 'other', ctx).blocked, true);
  assert.equal(e.match('https://x.com/a/double-star/b', 'other', ctx).blocked, true);
  assert.equal(e.match('https://x.com/clean/article', 'document', ctx).blocked, false);
});

test('indexed exceptions: host-anchored, generic, options, order', () => {
  const pad = Array.from({ length: 80 }, (_, i) => `@@*/filler-allow-${i}/*`);
  const e = new FilterEngine([
    '||tracker.io^',
    '*/promo/*',
    ...pad,
    '@@||tracker.io/allowed.js$script',
    '@@*/promo/whitelisted/*$domain=news.com',
    '@@*/promo/first/*',
    '@@*/promo/*', // also matches the first/* URL; list order must win
  ]);
  const ctx = { thirdParty: true, documentHost: 'news.com' };
  assert.equal(e.match('https://tracker.io/allowed.js', 'script', ctx).blocked, false);
  // Type option: the exception is script-only, so an image stays blocked.
  assert.equal(e.match('https://tracker.io/allowed.js', 'image', ctx).blocked, true);
  assert.equal(e.match('https://cdn.io/promo/whitelisted/x.png', 'image', ctx).blocked, false);
  // Domain option: same URL from another page stays blocked by the later
  // generic exception only if it matches — it does, so use a URL the
  // generic exception cannot match to isolate the domain rule.
  const e2 = new FilterEngine([
    '*/promo/*', ...pad, '@@*/promo/whitelisted/*$domain=news.com|~blog.news.com',
  ]);
  assert.equal(e2.match('https://cdn.io/promo/whitelisted/x.png', 'image',
    { thirdParty: true, documentHost: 'www.news.com' }).blocked, false);
  assert.equal(e2.match('https://cdn.io/promo/whitelisted/x.png', 'image',
    { thirdParty: true, documentHost: 'blog.news.com' }).blocked, true);
  assert.equal(e2.match('https://cdn.io/promo/whitelisted/x.png', 'image',
    { thirdParty: true, documentHost: 'other.org' }).blocked, true);
  const ordered = e.match('https://cdn.io/promo/first/x.png', 'image', ctx);
  assert.equal(ordered.blocked, false);
  assert.equal(ordered.exception, '@@*/promo/first/*');
});

test('indexed generic order: first matching rule in list wins', () => {
  const pad = Array.from({ length: 80 }, (_, i) => `*/filler-token-${i}/*`);
  const e = new FilterEngine([...pad, '*/zzz-aaa/*', '*/aaa-zzz/*']);
  // URL contains the second rule's token first; list order must still win.
  const r = e.match('https://x.com/aaa-zzz/zzz-aaa/p.png', 'image',
    { thirdParty: true, documentHost: 'news.com' });
  assert.equal(r.blocked, true);
  assert.equal(r.rule, '*/zzz-aaa/*');
});

test('short patterns stay in always-scan fallback and still match', () => {
  const pad = Array.from({ length: 80 }, (_, i) => `*/filler-token-${i}/*`);
  const e = new FilterEngine([...pad, 'ad', '*x*', '^px^']);
  assert.ok(e.genericIndex.fallback.length >= 3);
  const ctx = { thirdParty: true, documentHost: 'news.com' };
  assert.equal(e.match('https://x.com/download/file', 'other', ctx).blocked, true); // contains "ad"
  assert.equal(e.match('https://example.com/clean', 'other', ctx).blocked, true); // contains "x"
  const e2 = new FilterEngine([...pad, '^px^']);
  assert.equal(e2.match('https://x.com/px/beacon', 'image', ctx).blocked, true);
  assert.equal(e2.match('https://x.com/pxl/beacon', 'image', ctx).blocked, false);
});

test('$important generic beats indexed exceptions; excluded types honored', () => {
  const pad = Array.from({ length: 80 }, (_, i) => `@@*/filler-allow-${i}/*`);
  const e = new FilterEngine([
    '*/must-block/*$important',
    '*/no-script/*$~script',
    ...pad,
    '@@*/must-block/*',
    '@@*/no-script/*',
  ]);
  const ctx = { thirdParty: true, documentHost: 'news.com' };
  assert.equal(e.match('https://x.com/must-block/a.js', 'script', ctx).blocked, true);
  const img = e.match('https://x.com/no-script/a.png', 'image', ctx);
  assert.equal(img.blocked, false); // hit, then excepted
  assert.equal(img.rule, '*/no-script/*$~script');
  const js = e.match('https://x.com/no-script/a.js', 'script', ctx);
  assert.equal(js.blocked, false); // $~script: never hit at all
  assert.equal(js.rule, null);
});

test('badfilter disables an indexed generic rule', () => {
  const pad = Array.from({ length: 80 }, (_, i) => `*/filler-token-${i}/*`);
  const e = new FilterEngine([...pad, '*/promo-banner/*', '*/promo-banner/*$badfilter']);
  assert.equal(e.match('https://x.com/promo-banner/a.png', 'image',
    { thirdParty: true, documentHost: 'news.com' }).blocked, false);
});

/** Brute-force pre-index semantics: host buckets, then linear generic,
 *  then linear exceptions. The indexed engine must agree exactly. */
function linearMatch(e, url, type, ctx) {
  const lower = url.toLowerCase();
  const host = new URL(lower).hostname;
  let hit = null;
  let node = host;
  while (!hit && node) {
    for (const r of e.hostBuckets.get(node) || []) {
      if (r.matches(lower, type, ctx.thirdParty, ctx.documentHost)) { hit = r; break; }
    }
    const dot = node.indexOf('.');
    if (dot === -1) break;
    node = node.slice(dot + 1);
  }
  if (!hit) {
    for (const r of e.genericRules) {
      if (r.matches(lower, type, ctx.thirdParty, ctx.documentHost)) { hit = r; break; }
    }
  }
  if (!hit) return { blocked: false, rule: null, exception: null };
  if (!hit.opts.important) {
    for (const ex of e.exceptionRules) {
      if (ex.matches(lower, type, ctx.thirdParty, ctx.documentHost)) {
        return { blocked: false, rule: hit.raw, exception: ex.raw };
      }
    }
  }
  return { blocked: true, rule: hit.raw, exception: null };
}

test('indexed matching agrees with linear scan on a mixed corpus', () => {
  // Deterministic pseudo-random corpus (seeded LCG, no flakiness).
  let seed = 123456789;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const tokens = ['ads', 'banner', 'tracker', 'promo', 'pixel', 'analytics',
    'widget', 'sponsor', 'beacon', 'popunder', 'adserver', 'metrics'];
  const hosts = ['cdn.io', 'tracker.io', 'ads.example.com', 'metrics.net', 'x.com'];
  const opts = ['', '$script', '$image', '$third-party', '$domain=news.com',
    '$domain=~blog.news.com', '$important', '$~image', '$script,third-party'];
  const rules = [...defaultRules()];
  for (let i = 0; i < 600; i++) {
    const kind = rnd();
    const body = kind < 0.35 ? `||${pick(hosts)}/${pick(tokens)}-${i}^`
      : kind < 0.7 ? `*/${pick(tokens)}-${i}/*`
        : `/${pick(tokens)}/${pick(tokens)}${i}.js`;
    rules.push(body + pick(opts));
    if (rnd() < 0.4) {
      const exBody = rnd() < 0.5 ? `@@||${pick(hosts)}/${pick(tokens)}-${i}^`
        : `@@*/${pick(tokens)}-${i}/*`;
      rules.push(exBody + pick(opts.filter((o) => o !== '$important')));
    }
  }
  const e = new FilterEngine(rules);
  const types = ['script', 'image', 'stylesheet', 'xmlhttprequest', 'other'];
  const docs = ['news.com', 'blog.news.com', 'other.org'];
  let checked = 0;
  for (let i = 0; i < 4000; i++) {
    const url = `https://${pick(hosts)}/${pick(tokens)}-${Math.floor(rnd() * 650)}/${pick(tokens)}.js?v=${i}`;
    const type = pick(types);
    const ctx = { thirdParty: rnd() < 0.5, documentHost: pick(docs) };
    assert.deepEqual(e.match(url, type, ctx), linearMatch(e, url, type, ctx),
      `${url} ${type} ${JSON.stringify(ctx)}`);
    checked++;
  }
  assert.equal(checked, 4000);
});

test('synthetic EasyList scale: 15k generic / 5k exceptions stay correct + fast', (t) => {
  const rules = [...defaultRules()];
  for (let i = 0; i < 15000; i++) rules.push(`*/promo-banner-${i}/*$image`);
  for (let i = 0; i < 5000; i++) rules.push(`@@*/allowed-widget-${i}/*`);
  const e = new FilterEngine(rules);
  const ctx = { thirdParty: true, documentHost: 'news.example.com' };

  // Correctness at scale, including the very last rules in each list.
  assert.equal(e.match('https://news.example.com/article/main.js', 'script', ctx).blocked, false);
  assert.equal(e.match('https://cdn.example.net/promo-banner-14999/x.png', 'image', ctx).blocked, true);
  assert.equal(e.match('https://cdn.example.net/promo-banner-0/x.png', 'image', ctx).blocked, true);
  assert.equal(e.match('https://www.google-analytics.com/collect?v=1', 'image', ctx).blocked, true);
  const allowed = e.match('https://www.google-analytics.com/allowed-widget-4999/collect', 'image', ctx);
  assert.equal(allowed.blocked, false);
  assert.equal(allowed.exception, '@@*/allowed-widget-4999/*');

  // Timing: pre-index this miss cost ~8.4ms/match (linear 15k+5k scan).
  const cases = [
    ['miss', 'https://news.example.com/article/main.js', 'script'],
    ['late generic hit + exception miss', 'https://cdn.example.net/promo-banner-14999/x.png', 'image'],
    ['host hit + exception miss', 'https://www.google-analytics.com/collect?v=1', 'image'],
  ];
  for (const [label, url, type] of cases) {
    for (let i = 0; i < 200; i++) e.match(url, type, ctx);
    const n = 2000;
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < n; i++) e.match(url, type, ctx);
    const us = Number(process.hrtime.bigint() - t0) / 1e6 / n * 1000;
    t.diagnostic(`15k/5k ${label}: ${us.toFixed(1)}us/match`);
    // Generous bound for slow CI; still >8x faster than the linear scan.
    assert.ok(us < 1000, `${label} took ${us.toFixed(1)}us/match`);
  }
});

test('engine benchmark: 50k matches stay fast (optimized core)', () => {
  const e = engine();
  const t0 = process.hrtime.bigint();
  const url = 'https://www.google-analytics.com/collect?v=1&t=pageview';
  for (let i = 0; i < 50000; i++) {
    e.match(url, 'image', { thirdParty: true, documentHost: 'news.example.com' });
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  // Generous bound — the point is we don't scan the full list linearly per host.
  assert.ok(ms < 3000, `50k matches took ${ms.toFixed(0)}ms`);
});
