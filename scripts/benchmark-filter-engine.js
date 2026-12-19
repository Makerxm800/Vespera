#!/usr/bin/env node
/**
 * Shields filter-engine benchmark: linear scan (pre-index) vs trigram
 * index, at bundled size and synthetic EasyList scale.
 *
 *   node scripts/benchmark-filter-engine.js
 *
 * "Before" replays the old algorithm over the same compiled rules —
 * host buckets, then a linear scan of every generic rule, then a linear
 * scan of every exception rule — so the only difference measured is the
 * indexing (edge-wildcard regex simplification applies to both sides).
 * Results are verified identical before timing each case.
 */
'use strict';

const { FilterEngine } = require('../src/shared/filter-engine');
const { defaultRules } = require('../src/shared/blocklists');

function synthetic(generic, exceptions) {
  const rules = [...defaultRules()];
  // Untyped, like much of EasyList's generic section: a linear scan must
  // regex-test every rule, not just reject it on a type option.
  for (let i = 0; i < generic; i++) rules.push(`*/promo-banner-${i}/*`);
  for (let i = 0; i < exceptions; i++) rules.push(`@@*/allowed-widget-${i}/*`);
  return rules;
}

/** Pre-index match(): linear generic + exception scans. */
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

function timeUs(fn, iterations) {
  for (let i = 0; i < Math.min(200, iterations); i++) fn();
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) fn();
  return Number(process.hrtime.bigint() - t0) / 1e6 / iterations * 1000;
}

const ctx = { thirdParty: true, documentHost: 'news.example.com' };
const CASES = [
  ['miss', 'https://news.example.com/article/main.js', 'script'],
  ['late generic hit', 'https://cdn.example.net/promo-banner-14999/x.png', 'image'],
  ['host hit, exception miss', 'https://www.google-analytics.com/collect?v=1', 'image'],
  ['host hit, late exception', 'https://www.google-analytics.com/allowed-widget-4999/collect', 'image'],
];

for (const [label, generic, exceptions] of [
  ['bundled', 0, 0],
  ['+5k generic / 2k exceptions', 5000, 2000],
  ['+15k generic / 5k exceptions', 15000, 5000],
]) {
  const engine = new FilterEngine(synthetic(generic, exceptions));
  console.log(`\n${label} (${engine.stats.total} rules, ` +
    `${engine.genericRules.length} generic, ${engine.exceptionRules.length} exceptions, ` +
    `${engine.genericIndex.buckets.size}+${engine.exceptionIndex.buckets.size} index buckets, ` +
    `${engine.genericIndex.fallback.length}+${engine.exceptionIndex.fallback.length} fallback)`);
  for (const [caseLabel, url, type] of CASES) {
    // Late-rule cases only exist at full scale; skip where meaningless.
    if (generic < 15000 && caseLabel.startsWith('late')) continue;
    if (exceptions < 5000 && caseLabel.includes('late exception')) continue;
    const before = linearMatch(engine, url, type, ctx);
    const after = engine.match(url, type, ctx);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      console.error(`MISMATCH ${caseLabel}: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
      process.exitCode = 1;
      continue;
    }
    const beforeUs = timeUs(() => linearMatch(engine, url, type, ctx), generic ? 300 : 5000);
    const afterUs = timeUs(() => engine.match(url, type, ctx), 5000);
    console.log(
      `  ${caseLabel.padEnd(26)} blocked=${String(after.blocked).padEnd(5)} ` +
      `before ${beforeUs.toFixed(1).padStart(9)}us  after ${afterUs.toFixed(1).padStart(8)}us  ` +
      `${(beforeUs / afterUs).toFixed(0)}x`);
  }
}
