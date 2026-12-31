/** Vespera web preview: serves the renderer UI + sandboxed compatibility
 * proxy so website tabs load in a normal browser (npm run preview).
 * Desktop app uses native Tauri browser views instead; this is the
 * hosted/browser mode. Proxy limits: GET only, no sign-in cookies,
 * complex/streaming sites may need "Open original". */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleProxy } = require('./lib/proxy');
const ROOT = path.join(__dirname, '..', 'src');
const TYPES = { '.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.jsx':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.json':'application/json','.webmanifest':'application/manifest+json','.woff2':'font/woff2','.ico':'image/x-icon' };
function createPreviewServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/proxy') return handleProxy(req, res, url);
    if (url.pathname === '/vendor/html2canvas.min.js') {
      const file = path.join(__dirname, 'vendor', 'html2canvas.min.js');
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' });
      return res.end(fs.readFileSync(file));
    }
    if (url.pathname === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: true, preview: true, version: require('../package.json').version }));
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '/index.html') rel = '/renderer/index.html';
    else if (!rel.startsWith('/renderer/') && !rel.startsWith('/shared/')) rel = '/renderer' + rel;
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found');
    }
    let body = fs.readFileSync(file);
    if (rel === '/renderer/index.html') {
      body = Buffer.from(body.toString('utf8').replace('</head>', '<script>window.__VESPERA_PREVIEW__=true;</script></head>'));
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  });
}
if (require.main === module) {
  const port = Number(process.env.PORT || 4600);
  createPreviewServer().listen(port, () => console.log(`Vespera web preview → http://127.0.0.1:${port}/  (proxy: /proxy?url=...)`));
}
module.exports = { createPreviewServer };
