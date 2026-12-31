'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createPreviewServer } = require('../server/preview');
const { validateTarget, publicAddress } = require('../server/lib/proxy');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}
function close(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
}

test('preview proxy fetches and rewrites website navigation through its sandboxed origin', async () => {
  const previousPrivate = process.env.VESPERA_PROXY_ALLOW_PRIVATE;
  const previousAllowed = process.env.VESPERA_PROXY_ALLOWED_HOSTS;
  const previousData = process.env.VESPERA_DATA;
  const tempData = fs.mkdtempSync(path.join(os.tmpdir(), 'vespera-proxy-'));
  process.env.VESPERA_PROXY_ALLOW_PRIVATE = '1'; // Local fixture only; production keeps the SSRF guard enabled.
  delete process.env.VESPERA_PROXY_ALLOWED_HOSTS;
  process.env.VESPERA_DATA = tempData;

  const site = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Fixture</title></head><body><a href="/next">Next page</a></body></html>');
  });
  let app;
  try {
    const sitePort = await listen(site);
    app = createPreviewServer(); const appPort = await listen(app);
    const target = `http://127.0.0.1:${sitePort}/start`;
    const response = await fetch(`http://127.0.0.1:${appPort}/proxy?url=${encodeURIComponent(target)}`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /<title>Fixture<\/title>/);
    assert.match(html, /<base href="http:\/\/127\.0\.0\.1:/);
    assert.match(html, /href="http:\/\/127\.0\.0\.1:\d+\/proxy\?url=http%3A%2F%2F127\.0\.0\.1/);
    assert.match(response.headers.get('content-security-policy') || '', /sandbox allow-scripts/);
  } finally {
    if (app) await close(app);
    await close(site);
    if (previousPrivate === undefined) delete process.env.VESPERA_PROXY_ALLOW_PRIVATE;
    else process.env.VESPERA_PROXY_ALLOW_PRIVATE = previousPrivate;
    if (previousAllowed === undefined) delete process.env.VESPERA_PROXY_ALLOWED_HOSTS;
    else process.env.VESPERA_PROXY_ALLOWED_HOSTS = previousAllowed;
    if (previousData === undefined) delete process.env.VESPERA_DATA;
    else process.env.VESPERA_DATA = previousData;
    fs.rmSync(tempData, { recursive: true, force: true });
  }
});

test('host allowlist reports a readable restriction without contacting a blocked destination', async () => {
  const previousAllowed = process.env.VESPERA_PROXY_ALLOWED_HOSTS;
  process.env.VESPERA_PROXY_ALLOWED_HOSTS = 'github.com';
  try {
    await assert.rejects(
      validateTarget('https://www.startpage.com/sp/search?query=roblox'),
      (error) => error.code === 'PREVIEW_HOST_LIMIT' && /not reachable from this hosted preview/i.test(error.message),
    );
  } finally {
    if (previousAllowed === undefined) delete process.env.VESPERA_PROXY_ALLOWED_HOSTS;
    else process.env.VESPERA_PROXY_ALLOWED_HOSTS = previousAllowed;
  }
});

test('preview proxy still rejects private-network targets without the test-only override', async () => {
  const previousPrivate = process.env.VESPERA_PROXY_ALLOW_PRIVATE;
  const previousAllowed = process.env.VESPERA_PROXY_ALLOWED_HOSTS;
  delete process.env.VESPERA_PROXY_ALLOW_PRIVATE;
  delete process.env.VESPERA_PROXY_ALLOWED_HOSTS;
  try {
    await assert.rejects(validateTarget('http://127.0.0.1:4600/'), /Private and local network addresses are blocked/);
    await assert.rejects(validateTarget('file:///etc/passwd'), /Only HTTP and HTTPS/);
  } finally {
    if (previousPrivate === undefined) delete process.env.VESPERA_PROXY_ALLOW_PRIVATE;
    else process.env.VESPERA_PROXY_ALLOW_PRIVATE = previousPrivate;
    if (previousAllowed === undefined) delete process.env.VESPERA_PROXY_ALLOWED_HOSTS;
    else process.env.VESPERA_PROXY_ALLOWED_HOSTS = previousAllowed;
  }
});

test('fake-IP DNS (198.18.0.0/15) hostnames load, literal targets stay blocked', async () => {
  // VPN / sandboxed-VM resolvers map public hostnames into 198.18.0.0/15 and
  // route them to the real site; treating that as private broke every site.
  assert.equal(publicAddress('198.18.13.195', true), true, 'DNS-resolved fake-IP is the public site');
  assert.equal(publicAddress('198.18.13.195'), false, 'literal benchmarking-range target stays blocked');
  assert.equal(publicAddress('10.0.0.5', true), false, 'DNS rebinding to a LAN address stays blocked');
  assert.equal(publicAddress('192.168.1.1', true), false);
  const previousPrivate = process.env.VESPERA_PROXY_ALLOW_PRIVATE;
  delete process.env.VESPERA_PROXY_ALLOW_PRIVATE;
  try {
    await assert.rejects(validateTarget('http://198.18.13.195/'), /Private and local network addresses are blocked/);
  } finally {
    if (previousPrivate === undefined) delete process.env.VESPERA_PROXY_ALLOW_PRIVATE;
    else process.env.VESPERA_PROXY_ALLOW_PRIVATE = previousPrivate;
  }
});

test('preview proxy keeps static assets in memory so repeat loads stay fast', async () => {
  const previousPrivate = process.env.VESPERA_PROXY_ALLOW_PRIVATE;
  const previousAllowed = process.env.VESPERA_PROXY_ALLOWED_HOSTS;
  const previousData = process.env.VESPERA_DATA;
  const tempData = fs.mkdtempSync(path.join(os.tmpdir(), 'vespera-proxy-cache-'));
  process.env.VESPERA_PROXY_ALLOW_PRIVATE = '1';
  delete process.env.VESPERA_PROXY_ALLOWED_HOSTS;
  process.env.VESPERA_DATA = tempData;
  let hits = 0;
  const site = http.createServer((req, res) => {
    hits++;
    res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
    res.end('body { color: #fff; }');
  });
  let app;
  try {
    const sitePort = await listen(site);
    app = createPreviewServer(); const appPort = await listen(app);
    const target = `http://127.0.0.1:${sitePort}/style.css`;
    const path = `/proxy?url=${encodeURIComponent(target)}&vt=stylesheet&vp=23`;
    const first = await fetch(`http://127.0.0.1:${appPort}${path}`);
    assert.equal(first.status, 200);
    assert.match(first.headers.get('cache-control') || '', /max-age=300/);
    await first.text();
    const second = await fetch(`http://127.0.0.1:${appPort}${path}`);
    assert.equal(await second.text(), 'body { color: #fff; }');
    assert.equal(hits, 1, 'a repeat stylesheet request is served from the in-memory asset cache');
  } finally {
    if (app) await close(app);
    await close(site);
    if (previousPrivate === undefined) delete process.env.VESPERA_PROXY_ALLOW_PRIVATE;
    else process.env.VESPERA_PROXY_ALLOW_PRIVATE = previousPrivate;
    if (previousAllowed === undefined) delete process.env.VESPERA_PROXY_ALLOWED_HOSTS;
    else process.env.VESPERA_PROXY_ALLOWED_HOSTS = previousAllowed;
    if (previousData === undefined) delete process.env.VESPERA_DATA;
    else process.env.VESPERA_DATA = previousData;
    fs.rmSync(tempData, { recursive: true, force: true });
  }
});
