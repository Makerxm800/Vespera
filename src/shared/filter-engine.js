/**
 * Vespera Filter Engine — core of the Vespera privacy engine.
 *
 * Implements a high-performance subset of Adblock Plus / EasyList syntax:
 *
 *   Network rules
 *     ||domain^              domain-anchored
 *     |http://x|             start/end anchors
 *     *                      wildcards anywhere in a pattern
 *     ^                      separator placeholder
 *     @@...                  exception (allow) rules
 *     $script,image          resource-type options
 *     $third-party           third-party-only rules
 *     $domain=news.com|~blog.news.com
 *     $important             beats exceptions
 *     $badfilter              disables a matching rule
 *
 *   Cosmetic rules
 *     example.com##.ad       hide selector
 *     ##.generic-ad          generic hide
 *     example.com#@#.ad      exception (unhide)
 *
 * Performance design ("core privacy engine optimization"):
 *   - Every rule is compiled to a RegExp exactly once, at load time.
 *   - Domain-anchored blocking rules are indexed into per-hostname buckets.
 *   - Generic blocking rules and ALL exception rules (downloaded lists such
 *     as EasyList are mostly these: ~15k generic / ~5k exceptions) are
 *     trigram-indexed (see buildRuleIndex): a match only regex-tests rules
 *     whose required literal trigram actually occurs in the URL, plus the
 *     small always-scan fallback of patterns too short to index. Candidate
 *     order is restored to list order, so first-match semantics (including
 *     which rule/exception is reported, $important, type/domain options)
 *     are identical to a linear scan.
 */

'use strict';

const RESOURCE_TYPES = new Set([
  'script', 'image', 'stylesheet', 'font', 'media', 'object', 'subdocument',
  'xmlhttprequest', 'websocket', 'ping', 'other', 'document',
]);

/**
 * Convert one Adblock pattern into a RegExp source string.
 * @param {string} pattern
 */
function patternToRegExpSource(pattern) {
  let src = '';
  let anchoredStart = false;
  let anchoredEnd = false;
  let domainAnchored = false;

  if (pattern.startsWith('||')) {
    domainAnchored = true;
    pattern = pattern.slice(2);
    // Domain anchor: scheme:// with optional subdomains before the rule text.
    src += '^[a-z][a-z0-9+.\\-]*://(?:[^/?#]*\\.)?';
  } else if (pattern.startsWith('|')) {
    anchoredStart = true;
    pattern = pattern.slice(1);
    src += '^';
  }

  if (pattern.endsWith('|')) {
    anchoredEnd = true;
    pattern = pattern.slice(0, -1);
  }

  // Edge wildcards are redundant for a test() search and very expensive:
  // a leading `.*` defeats the regex engine's literal search (~100x slower
  // per failing test in V8), and a trailing `.*` can always match empty
  // (with an end anchor, `foo*|` still just means "foo occurs"). Strip
  // them; anchored/domain-anchored prefixes keep theirs, where the
  // wildcard is real pattern text (e.g. `||*.example.com`).
  if (!anchoredStart && !domainAnchored) pattern = pattern.replace(/^\*+/, '');
  if (pattern.endsWith('*')) {
    pattern = pattern.replace(/\*+$/, '');
    anchoredEnd = false; // `foo*|` == "foo occurs", not `foo$`
  }

  let lastWasWildcard = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (!lastWasWildcard) src += '.*'; // collapse `**` runs
      lastWasWildcard = true;
      continue;
    }
    lastWasWildcard = false;
    if (ch === '^') {
      // Separator: any non-alphanumeric/_-.% char, or end of string.
      src += '(?:[^a-zA-Z0-9_.%\\-]|$)';
    } else if (ch === '|') {
      // Interior `|` is literal in most implementations.
      src += '\\|';
    } else if ('\\.^$+?()[]{}|'.includes(ch)) {
      src += '\\' + ch;
    } else {
      src += ch;
    }
  }

  if (anchoredEnd) src += '$';
  if (domainAnchored && !anchoredEnd) {
    // ||domain should also match when the rule text ends at a separator.
  }

  return { source: src, domainAnchored, anchoredStart, anchoredEnd };
}

/**
 * Parse an option string like `script,image,third-party,domain=a.com|~b.com`.
 */
function parseOptions(optionStr) {
  const opts = {
    types: null,            // Set of included types (null = all)
    excludedTypes: new Set(),
    thirdParty: null,       // true = only 3p, false = only 1p, null = any
    domains: null,          // [{host, negate}]
    important: false,
    badfilter: false,
  };

  if (!optionStr) return opts;

  for (const raw of optionStr.split(',')) {
    const opt = raw.trim().toLowerCase();
    if (!opt) continue;
    const eq = opt.indexOf('=');
    const namePart = eq === -1 ? opt : opt.slice(0, eq);
    const value = eq === -1 ? '' : opt.slice(eq + 1);
    const negate = namePart.startsWith('~');
    const name = negate ? namePart.slice(1) : namePart;

    if (RESOURCE_TYPES.has(name)) {
      if (negate) opts.excludedTypes.add(name);
      else {
        if (!opts.types) opts.types = new Set();
        opts.types.add(name);
      }
    } else if (name === 'third-party' || name === '3p') {
      opts.thirdParty = !negate;
    } else if (name === 'first-party' || name === '1p') {
      opts.thirdParty = negate ? true : false;
    } else if (name === 'domain' || name === 'from') {
      const hosts = value ? value.split('|') : [];
      if (!opts.domains) opts.domains = [];
      for (const h of hosts) {
        const hv = h.trim().toLowerCase();
        if (!hv) continue;
        if (hv.startsWith('~')) opts.domains.push({ host: hv.slice(1), negate: true });
        else opts.domains.push({ host: hv, negate: false });
      }
    } else if (name === 'important') {
      opts.important = !negate;
    } else if (name === 'badfilter') {
      opts.badfilter = !negate;
    }
    // Unknown options (e.g. popup, csp) are accepted but ignored.
  }
  return opts;
}

/** Extract the hostname a `||host...` rule is anchored to (for bucketing). */
function extractRuleHost(pattern) {
  if (!pattern.startsWith('||')) return null;
  let rest = pattern.slice(2);
  // Cut at the first separator/wildcard — that's the hostname.
  const m = rest.match(/^[^*^|/$]+/);
  if (!m) return null;
  const host = m[0].toLowerCase();
  if (!host.includes('.') && host !== 'localhost') return null;
  return host.replace(/[^a-z0-9.\-]/g, '') || null;
}

/*
 * Trigram index for generic / exception rules.
 *
 * Every literal run in a pattern (text between `*` wildcards and `^`
 * separators; anchors stripped, interior `|` is literal) must occur verbatim
 * in any URL the rule matches — patternToRegExpSource escapes every other
 * character. So any 3-char substring (trigram) of a literal run is a
 * *required* substring: if it is absent from the lowercased URL, the rule
 * cannot match and its regex never runs.
 *
 * Each rule is filed under its rarest required trigram (frequency counted
 * across the whole list at compile time), which keeps buckets small even
 * when thousands of rules share a prefix like `/ads/`. Rules with no
 * literal run of 3+ chars (e.g. `ad`, `*x*`) cannot be indexed safely and
 * stay in a small always-scan fallback.
 *
 * Trigrams are hashed to integers; a hash collision only merges two
 * buckets, i.e. a few extra regex tests — never a missed rule, because
 * compile-time and query-time hashing are identical and every candidate
 * is still verified by the rule's full regex + options.
 */
function trigramKey(str, i) {
  return (str.charCodeAt(i) * 31 + str.charCodeAt(i + 1)) * 31 + str.charCodeAt(i + 2);
}

/** All required-trigram keys of a pattern (empty Set = not indexable). */
function requiredTrigrams(pattern) {
  let p = pattern.toLowerCase();
  if (p.startsWith('||')) p = p.slice(2);
  else if (p.startsWith('|')) p = p.slice(1);
  // Trailing `|` is the end anchor, not literal text (a lone remaining
  // `|` after the start-anchor strip is already gone, so length > 0 here
  // means this `|` followed real pattern text).
  if (p.length > 1 && p.endsWith('|')) p = p.slice(0, -1);

  const keys = new Set();
  let runStart = 0;
  for (let i = 0; i <= p.length; i++) {
    if (i === p.length || p[i] === '*' || p[i] === '^') {
      for (let j = runStart; j + 2 < i; j++) keys.add(trigramKey(p, j));
      runStart = i + 1;
    }
  }
  return keys;
}

/**
 * Build { buckets: Map<trigramKey, Rule[]>, fallback: Rule[] } for a rule
 * list, tagging each rule with its list position (`_indexSeq`) so query
 * candidates can be restored to exact list order.
 */
function buildRuleIndex(rules) {
  // Small lists (the bundled 52 generic / 0 exceptions, custom filters)
  // scan faster than they index: keep them as pure fallback so bundled
  // matching pays no trigram overhead at all.
  if (rules.length < 64) {
    rules.forEach((rule, i) => { rule._indexSeq = i; });
    return { buckets: new Map(), fallback: rules.slice() };
  }
  const perRule = rules.map((r) => requiredTrigrams(r.pattern));
  const freq = new Map();
  for (const keys of perRule) {
    for (const k of keys) freq.set(k, (freq.get(k) || 0) + 1);
  }
  const buckets = new Map();
  const fallback = [];
  rules.forEach((rule, i) => {
    rule._indexSeq = i;
    let best = null;
    let bestFreq = Infinity;
    for (const k of perRule[i]) {
      const f = freq.get(k);
      if (f < bestFreq) { bestFreq = f; best = k; }
    }
    if (best === null) {
      fallback.push(rule);
    } else {
      let bucket = buckets.get(best);
      if (!bucket) { bucket = []; buckets.set(best, bucket); }
      bucket.push(rule);
    }
  });
  return { buckets, fallback };
}

/**
 * Rules from `index` that could match `lowerUrl`, in original list order.
 * A rule is a candidate iff its indexed trigram occurs in the URL, or it
 * is in the always-scan fallback. Everything else provably cannot match.
 */
function indexedCandidates(index, lowerUrl) {
  if (index.buckets.size === 0) return index.fallback;
  const out = index.fallback.slice();
  const seen = new Set();
  let bucketHits = 0;
  for (let i = 0; i + 2 < lowerUrl.length; i++) {
    const k = trigramKey(lowerUrl, i);
    if (seen.has(k)) continue;
    seen.add(k);
    const bucket = index.buckets.get(k);
    if (bucket) {
      bucketHits++;
      for (const r of bucket) out.push(r);
    }
  }
  // Buckets are individually in list order, but merging several buckets
  // (or fallback + a bucket) is not; restore exact first-match order.
  if (out.length > 1 && (bucketHits > 1 || index.fallback.length > 0)) {
    out.sort((a, b) => a._indexSeq - b._indexSeq);
  }
  return out;
}

/** Normalize a rule line into a signature ignoring the badfilter flag. */
function ruleSignature(line) {
  let isException = line.startsWith('@@');
  let body = isException ? line.slice(2) : line;
  let optionStr = '';
  const dollar = body.lastIndexOf('$');
  if (dollar > -1) {
    const tail = body.slice(dollar + 1);
    if (!tail.includes('/') || /^[a-z0-9_,~=.|+\-]+$/i.test(tail)) {
      optionStr = tail;
      body = body.slice(0, dollar);
    }
  }
  const opts = optionStr.split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s && s !== 'badfilter' && s !== '~badfilter')
    .sort();
  return (isException ? '@@' : '') + body + (opts.length ? '$' + opts.join(',') : '');
}

/*
 * Fast hostname extraction.
 *
 * The hot path used to allocate a `new URL()` per request just to read the
 * hostname — that is one of the slowest things you can do per network hit.
 * Most request URLs are plain `scheme://host[:port]/path`, so we slice the
 * host out with indexOf and memoize the result. Bounded cache keeps memory
 * flat during long sessions.
 */
const HOST_CACHE = new Map();
const HOST_CACHE_MAX = 8192;

function extractHostRaw(url) {
  const scheme = url.indexOf('://');
  if (scheme === -1) {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
  }
  let start = scheme + 3;
  let end = url.length;
  for (let i = start; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c === 47 /* / */ || c === 63 /* ? */ || c === 35 /* # */) { end = i; break; }
  }
  let seg = url.slice(start, end);
  const at = seg.lastIndexOf('@');
  if (at !== -1) seg = seg.slice(at + 1);
  if (seg.charCodeAt(0) === 91 /* [ */) {
    const close = seg.indexOf(']');
    return close === -1 ? '' : seg.slice(1, close);
  }
  const colon = seg.indexOf(':');
  if (colon !== -1) seg = seg.slice(0, colon);
  return seg.toLowerCase();
}

function fastHost(url) {
  let h = HOST_CACHE.get(url);
  if (h !== undefined) return h;
  h = extractHostRaw(url);
  if (HOST_CACHE.size >= HOST_CACHE_MAX) HOST_CACHE.clear();
  HOST_CACHE.set(url, h);
  return h;
}

class Rule {
  constructor(raw, isException, pattern, optionStr) {
    this.raw = raw;
    this.isException = isException;
    this.pattern = pattern;
    this.opts = parseOptions(optionStr);
    this.host = extractRuleHost(pattern);
    const { source } = patternToRegExpSource(pattern);
    this.regex = new RegExp(source, 'i');
  }

  /**
   * @param {string} url lowercased request URL
   * @param {string} type resource type
   * @param {boolean} thirdParty
   * @param {string} documentHost hostname of the page
   * @returns {boolean}
   */
  matches(url, type, thirdParty, documentHost) {
    const o = this.opts;
    if (o.types && !o.types.has(type)) return false;
    if (o.excludedTypes.has(type)) return false;
    if (o.thirdParty !== null && o.thirdParty !== thirdParty) return false;
    if (o.domains) {
      let hasPositive = false;
      let ok = false;
      for (const d of o.domains) {
        const hit = documentHost === d.host || documentHost.endsWith('.' + d.host);
        if (d.negate) {
          if (hit) return false; // explicitly excluded domain
        } else {
          hasPositive = true;
          if (hit) ok = true;
        }
      }
      if (hasPositive && !ok) return false;
    }
    return this.regex.test(url);
  }
}

class CosmeticRule {
  constructor(raw, host, selector, isException) {
    this.raw = raw;
    this.host = host && host !== '*' ? host.toLowerCase() : null; // null = generic
    this.selector = selector;
    this.isException = isException;
  }

  appliesTo(documentHost) {
    if (!this.host) return true; // generic
    return documentHost === this.host || documentHost.endsWith('.' + this.host);
  }
}

class FilterEngine {
  /** @param {string[]} rawRules */
  constructor(rawRules = []) {
    /** @type {Map<string, Rule[]>} */
    this.hostBuckets = new Map();
    /** @type {Rule[]} */
    this.genericRules = [];
    /** @type {Rule[]} */
    this.exceptionRules = [];
    // Trigram indexes over the two lists above (built in compile()).
    this.genericIndex = { buckets: new Map(), fallback: [] };
    this.exceptionIndex = { buckets: new Map(), fallback: [] };
    /** @type {CosmeticRule[]} */
    this.cosmeticHide = [];
    /** @type {CosmeticRule[]} */
    this.cosmeticShow = [];
    /** @type {Set<string>} */
    this.badfilterSignatures = new Set();
    this.stats = { total: 0, network: 0, cosmetic: 0, exceptions: 0, badfiltered: 0, invalid: 0 };
    this.compile(rawRules);
  }

  compile(rawRules) {
    // First pass: collect badfilter signatures.
    for (const raw of rawRules) {
      const line = raw.trim();
      if (!line || line.startsWith('!') || line.startsWith('[')) continue;
      const optTail = line.lastIndexOf('$') > -1 ? line.slice(line.lastIndexOf('$') + 1) : '';
      if (/(?:^|,)(~?badfilter)(?:,|$)/i.test(optTail)) {
        this.badfilterSignatures.add(ruleSignature(line));
      }
    }

    for (const raw of rawRules) {
      const line = raw.trim();
      if (!line || line.startsWith('!') || line.startsWith('[')) { continue; }

      this.stats.total++;

      // Cosmetic rules
      const cos = line.match(/^(.*?)(#@#|##)(.+)$/);
      if (cos && !line.includes('$') && !line.startsWith('@@')) {
        const host = cos[1].trim();
        const isException = cos[2] === '#@#';
        const selector = cos[3].trim();
        if (!selector) { this.stats.invalid++; continue; }
        const rule = new CosmeticRule(line, host || null, selector, isException);
        if (isException) this.cosmeticShow.push(rule);
        else this.cosmeticHide.push(rule);
        this.stats.cosmetic++;
        continue;
      }

      // Network rules
      let isException = false;
      let body = line;
      if (body.startsWith('@@')) {
        isException = true;
        body = body.slice(2);
      }

      let optionStr = '';
      const dollar = body.lastIndexOf('$');
      // `$` inside a URL is rare; treat as options only if the tail looks like options.
      if (dollar > -1) {
        const tail = body.slice(dollar + 1);
        if (!tail.includes('/') || /^[a-z0-9_,~=.|+\-]+$/i.test(tail)) {
          optionStr = tail;
          body = body.slice(0, dollar);
        }
      }

      if (this.badfilterSignatures.has(ruleSignature(line))) {
        this.stats.badfiltered++;
        continue;
      }

      if (!body) { this.stats.invalid++; continue; }

      let rule;
      try {
        rule = new Rule(line, isException, body, optionStr);
      } catch {
        this.stats.invalid++;
        continue;
      }

      if (isException) {
        this.exceptionRules.push(rule);
        this.stats.exceptions++;
      } else {
        if (rule.host) {
          let bucket = this.hostBuckets.get(rule.host);
          if (!bucket) { bucket = []; this.hostBuckets.set(rule.host, bucket); }
          bucket.push(rule);
        } else {
          this.genericRules.push(rule);
        }
        this.stats.network++;
      }
    }

    // Index after the full list is known: rarest-trigram choice needs
    // whole-list frequencies (see buildRuleIndex).
    this.genericIndex = buildRuleIndex(this.genericRules);
    this.exceptionIndex = buildRuleIndex(this.exceptionRules);
  }

  /**
   * Decide whether a request should be blocked.
   * @param {string} url
   * @param {string} type one of RESOURCE_TYPES ('other' for unknown)
   * @param {{thirdParty:boolean, documentHost:string}} ctx
   * @returns {{blocked:boolean, rule:string|null, exception:string|null}}
   */
  match(url, type = 'other', ctx = { thirdParty: true, documentHost: '' }) {
    const lower = url.toLowerCase();
    const t = RESOURCE_TYPES.has(type) ? type : 'other';
    const docHost = (ctx.documentHost || '').toLowerCase();
    const thirdParty = ctx.thirdParty !== undefined ? ctx.thirdParty : true;

    let hit = null;

    // 1) host-bucketed rules: try each parent domain of the request URL host.
    const host = fastHost(lower);
    if (host) {
      let node = host;
      while (true) {
        const bucket = this.hostBuckets.get(node);
        if (bucket) {
          for (const r of bucket) {
            if (r.matches(lower, t, thirdParty, docHost)) { hit = r; break; }
          }
        }
        if (hit) break;
        const dot = node.indexOf('.');
        if (dot === -1) break;
        node = node.slice(dot + 1);
      }
    }

    // 2) generic rules (trigram-indexed; candidates in list order)
    if (!hit) {
      for (const r of indexedCandidates(this.genericIndex, lower)) {
        if (r.matches(lower, t, thirdParty, docHost)) { hit = r; break; }
      }
    }
    if (!hit) return { blocked: false, rule: null, exception: null };

    // 3) exceptions (unless the rule is $important; trigram-indexed,
    //    candidates in list order, so the first matching exception wins)
    if (!hit.opts.important) {
      for (const e of indexedCandidates(this.exceptionIndex, lower)) {
        if (e.matches(lower, t, thirdParty, docHost)) {
          return { blocked: false, rule: hit.raw, exception: e.raw };
        }
      }
    }
    return { blocked: true, rule: hit.raw, exception: null };
  }

  /**
   * Cosmetic filtering for a page: selectors to hide and rules to un-hide.
   * @param {string} documentHost
   */
  cosmeticFor(documentHost) {
    const host = (documentHost || '').toLowerCase();
    const hide = [];
    const show = [];
    for (const r of this.cosmeticHide) {
      if (r.appliesTo(host)) hide.push(r.selector);
    }
    for (const r of this.cosmeticShow) {
      if (r.appliesTo(host)) show.push(r.selector);
    }
    // Un-hide beats hide.
    const showSet = new Set(show);
    return { hide: hide.filter((s) => !showSet.has(s)), show };
  }

  /** True if `host` is on the engine's allowlist via an exception rule with no pattern. */
  allowlistedHost(host) {
    return this.exceptionRules.some((e) => e.opts.domains && e.opts.domains.length === 1
      && !e.opts.domains[0].negate && !e.pattern
      && (host === e.opts.domains[0].host || host.endsWith('.' + e.opts.domains[0].host)));
  }
}

module.exports = { FilterEngine, Rule, CosmeticRule, patternToRegExpSource, parseOptions, RESOURCE_TYPES };
