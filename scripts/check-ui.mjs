/** Renderer UI checks: desktop uses native browser views; web preview (?preview=1) loads websites in sandboxed proxy iframes. */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const types = { '.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.jsx':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.json':'application/json','.woff2':'font/woff2' };
const server = http.createServer((req,res)=>{ const url=decodeURIComponent(new URL(req.url,'http://x').pathname); const file=path.join(root,url==='/'?'renderer/index.html':url); if(!file.startsWith(root)||!fs.existsSync(file)||fs.statSync(file).isDirectory()){res.writeHead(404);return res.end('not found');} res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'}); fs.createReadStream(file).pipe(res); });
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}/renderer/index.html`;
const browser=await chromium.launch({headless:true});
const page=await browser.newPage({viewport:{width:1360,height:900}});
page.setDefaultTimeout(10000);
const errors=[]; page.on('pageerror',e=>errors.push(e.message));
let passed=0; const failures=[];
async function step(name,fn){ try{await fn();passed++;console.log('✓ '+name);}catch(err){failures.push({name,message:err?.message||String(err)});console.error('✗ '+name+': '+(err?.message||err)); try{await page.keyboard.press('Escape');await page.evaluate(()=>document.querySelectorAll('dialog[open]').forEach(d=>{try{d.close();}catch{} d.remove();}));}catch{}} }
const go=async(url)=>{await page.locator('#omni-input').fill(url);await page.locator('#omni-input').press('Enter');};
try{
 await page.goto(base);
 try{await page.waitForSelector('#tabstrip .tab',{state:'visible',timeout:15000});}catch(e){console.error('boot errors:',errors.join(' | '));throw e;}
 await page.evaluate(()=>{try{localStorage.setItem('vespera.tourSeen','1');}catch{}});
 await page.reload();
 await page.waitForSelector('#tabstrip .tab',{state:'visible',timeout:15000});
 await step('startup renders one tab, new-tab hero and window controls',async()=>{assert.equal(await page.locator('#tabstrip .tab').count(),1);assert.match(await page.locator('.nt-hero h1').textContent(),/Welcome to Vespera/);assert.equal(await page.locator('#wc-close').isVisible(),true);});
 await step('Settings shortcut and gear open the full Settings page',async()=>{await go('vespera://newtab');await page.waitForSelector('.nt-hero');await page.locator('#btn-settings').click();await page.waitForSelector('.settings-layout');assert.match(await page.locator('#omni-input').inputValue(),/^vespera:\/\/settings/);assert.equal(await page.locator('dialog.settings-popup').count(),0);await go('vespera://newtab');await page.locator('#omni-input').blur();await page.keyboard.press('Control+,');await page.waitForSelector('.settings-layout');assert.match(await page.locator('#omni-input').inputValue(),/^vespera:\/\/settings/);});
 await step('settings page nav clicked section stays active',async()=>{await go('vespera://settings');await page.waitForSelector('.settings-layout');for(const id of ['search','about','browser']){await page.locator(`.settings-layout .settings-nav [data-section="${id}"]`).click();await page.waitForFunction(s=>document.querySelector('.settings-layout .settings-nav a.active')?.dataset.section===s,id);}});
 await step('menu toggles are switches with aria-checked',async()=>{await go('vespera://newtab');await page.waitForSelector('.nt-hero');await page.locator('#btn-menu').click();const t=page.locator('[data-menu-toggle]');assert.ok(await t.count()>=2);assert.ok(['true','false'].includes(await t.first().getAttribute('aria-checked')));await page.keyboard.press('Escape');});
 await step('tabs open and close with keyboard',async()=>{const n=await page.locator('#tabstrip .tab').count();await page.keyboard.press('Control+t');await page.waitForFunction(c=>document.querySelectorAll('#tabstrip .tab').length===c+1,n);await page.keyboard.press('Control+w');await page.waitForFunction(c=>document.querySelectorAll('#tabstrip .tab').length===c,n);});
 await step('website tab shows honest placeholder outside app and preview',async()=>{await go('https://example.com/');await page.waitForFunction(()=>document.body.textContent.includes('Vespera app'),null,{timeout:10000});assert.equal(await page.locator('iframe[src*="proxy"]').count(),0);assert.equal(await page.locator('#wc-max').count(),1,'maximize control stays present');});
 await step('web preview loads website tab through proxy iframe',async()=>{await page.goto(base+'?preview=1');await page.waitForSelector('#tabstrip .tab',{timeout:15000});await go('https://example.com/');await page.waitForSelector('iframe.preview-frame[src*="/proxy?url="]',{timeout:10000});assert.equal(await page.locator('iframe.preview-frame').getAttribute('sandbox'),'allow-scripts allow-forms allow-popups allow-downloads allow-modals');await page.goto(base);await page.waitForSelector('#tabstrip .tab',{timeout:15000});});
 await step('internal pages render history bookmarks downloads',async()=>{for(const p of ['history','bookmarks','downloads']){await go('vespera://'+p);await page.waitForFunction(s=>document.querySelector('#omni-input')?.value.includes(s),p);await page.waitForTimeout(300);}});
 await step('theme toggle persists',async()=>{await go('vespera://settings#appearance');await page.waitForSelector('[data-segment="theme"] [data-v="light"]');await page.locator('[data-segment="theme"] [data-v="light"]').click();assert.equal(await page.locator('html').getAttribute('data-theme'),'light');});
 if(errors.length)failures.push({name:'no page errors',message:errors.join('; ')});
}finally{await browser.close();server.close();}
console.log(`UI checks: ${passed} passed, ${failures.length} failed`);
for(const f of failures)console.error(`FAIL ${f.name}: ${f.message}`);
if(failures.length)process.exitCode=1;
