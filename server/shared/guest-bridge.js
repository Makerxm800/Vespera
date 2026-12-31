/** The guest bridge script injected into every proxied page.
 *  Single source of truth: the Rust proxy (src-tauri) embeds this exact script
 *  (see build.rs) so the preview behaves identically in the Tauri app and the
 *  browser preview. It reports page state, routes link gestures to the host,
 *  counts blocked resources and manages tab audio muting. */
'use strict';
const { BASE_TRACKERS, AD_RULES } = require('./blocklists');

/** Host suffixes from `||domain^` rules, for blocking resources a page
 * injects at runtime (ad-heavy sites load most ads via JS after the HTML
 * rewrite, so static rewriting alone never sees them). */
function ruleHosts(rules) {
  const hosts = new Set();
  for (const rule of rules) {
    const m = /^\|\|([a-z0-9.-]+)\^/.exec(rule);
    if (m) hosts.add(m[1]);
  }
  return [...hosts];
}
const TRACKER_HOSTS = ruleHosts(BASE_TRACKERS);
const AD_HOSTS = ruleHosts(AD_RULES);

function bridgeScript(pageUrl, error = '', extra = '', parentOrigin = '') {
  const vp = /(?:^|&)vp=(\d+)/.exec(extra || '');
  const mask = vp ? Number(vp[1]) & 63 : 31;
  const shieldsOn = Boolean(mask & 1) && !(mask & 32);
  const config = JSON.stringify({
    url: pageUrl, error, extra, parentOrigin,
    trackers: shieldsOn && (mask & 2) ? TRACKER_HOSTS : [],
    ads: shieldsOn && (mask & 4) ? AD_HOSTS : [],
  }).replace(/</g, '\\u003c');
  return `<script data-vespera-bridge>(()=>{
    const cfg=${config};
    const report=()=>parent.postMessage({type:'vespera:page',title:document.title||new URL(cfg.url).hostname,url:cfg.url,error:cfg.error},'*');
    let canvasLibraryPromise=null,previewBusy=false;
    const loadCanvasLibrary=()=>{
      if(typeof window.html2canvas==='function')return Promise.resolve(window.html2canvas);
      if(canvasLibraryPromise)return canvasLibraryPromise;
      let origin='';try{const u=new URL(cfg.parentOrigin);if(u.protocol==='http:'||u.protocol==='https:')origin=u.origin}catch{}
      if(!origin)return Promise.reject(new Error('Preview renderer unavailable'));
      canvasLibraryPromise=new Promise((resolve,reject)=>{
        const script=document.createElement('script');script.async=true;script.referrerPolicy='no-referrer';
        script.src=origin+'/vendor/html2canvas.min.js';
        script.onload=()=>typeof window.html2canvas==='function'?resolve(window.html2canvas):reject(new Error('Preview renderer unavailable'));
        script.onerror=()=>reject(new Error('Preview renderer unavailable'));
        (document.head||document.documentElement).appendChild(script);
      }).catch(error=>{canvasLibraryPromise=null;throw error});
      return canvasLibraryPromise;
    };
    const capturePreview=async(id)=>{
      if(previewBusy){parent.postMessage({type:'vespera:preview',id,image:null},'*');return}
      previewBusy=true;let image=null;
      try{
        const render=await loadCanvasLibrary();
        const width=Math.max(1,Math.min(1920,window.innerWidth||1280));
        const height=Math.max(1,Math.min(1080,window.innerHeight||720));
        const scale=Math.min(320/width,180/height,1);
        const canvas=await render(document.documentElement,{
          backgroundColor:null,allowTaint:false,useCORS:true,logging:false,
          width,height,windowWidth:width,windowHeight:height,
          scrollX:window.scrollX||0,scrollY:window.scrollY||0,scale,
          onclone:clone=>clone.querySelectorAll('input,textarea,select,[contenteditable]:not([contenteditable="false"])').forEach(node=>node.remove()),
        });
        const data=canvas.toDataURL('image/jpeg',0.68);
        if(data.length<=900000)image=data;
      }catch{}finally{previewBusy=false}
      parent.postMessage({type:'vespera:preview',id,image},'*');
    };
    let lastFindQuery='',findOrdinal=0;
    const countMatches=query=>{
      if(!document.body||typeof document.createTreeWalker!=='function')return null;
      let walker;try{walker=document.createTreeWalker(document.body,4)}catch{return null}
      const term=String(query).toLowerCase();let count=0,seen=0;
      for(let node=walker.nextNode();node;node=walker.nextNode()){
        if(node.parentElement?.closest?.('script,style,noscript,textarea,select,[hidden],[aria-hidden="true"]'))continue;
        const text=String(node.nodeValue||'').toLowerCase();seen+=text.length;if(seen>2500000)return null;
        let from=0,at;while((at=text.indexOf(term,from))>=0){count++;from=at+term.length;if(count>=100000)return count}
      }
      return count;
    };
    const sendFindResult=(matches,activeMatchOrdinal,query='')=>parent.postMessage({type:'vespera:found',result:{matches,activeMatchOrdinal,query}},'*');
    const clearFind=()=>{try{window.getSelection()?.removeAllRanges?.()}catch{}lastFindQuery='';findOrdinal=0;sendFindResult(0,0,'')};
    const findInPage=data=>{
      const query=String(data.text||'').slice(0,250);if(!query){clearFind();return}
      const forward=data.forward!==false,changed=query!==lastFindQuery;
      if(changed){try{window.getSelection()?.removeAllRanges?.()}catch{}lastFindQuery=query;findOrdinal=0}
      let found=false;try{found=typeof window.find==='function'&&Boolean(window.find(query,false,!forward,true,false,false,false))}catch{}
      const measured=countMatches(query),matches=found?(measured===null?1:measured):0;
      if(!found||!matches)findOrdinal=0;
      else if(changed||!data.findNext)findOrdinal=forward?1:matches;
      else findOrdinal=((findOrdinal+(forward?0:-2)+matches)%matches)+1;
      sendFindResult(matches,findOrdinal,query);
    };
    window.addEventListener('message',event=>{
      if(event.source!==parent||!event.data)return;
      if(event.data.type==='vespera:capture-preview'){
        const id=typeof event.data.id==='string'&&event.data.id.length<=100?event.data.id:'';
        if(id)void capturePreview(id);
      }else if(event.data.type==='vespera:find')findInPage(event.data);
      else if(event.data.type==='vespera:find-clear')clearFind();
      else if(event.data.type==='vespera:ext-exec'&&event.source===parent&&typeof event.data.code==='string'){try{(0,eval)(event.data.code)}catch(e){console.error('[Vespera extension]',e)}}
      else if(event.data.type==='vespera:print'){try{window.print()}catch{}}
    });
    const routeShortcut=event=>{
      if(event.defaultPrevented)return;
      const key=String(event.key||'').toLowerCase(),mod=event.ctrlKey||event.metaKey,shift=event.shiftKey;
      let action='';
      if(event.altKey&&key==='arrowleft')action='back';
      else if(event.altKey&&key==='arrowright')action='forward';
      else if(event.altKey&&key==='home')action='home';
      else if(event.key==='F5')action='reload';
      else if(mod){
        if(event.key==='Tab')action=shift?'tab-prev':'tab-next';
        else if(shift&&key==='t')action='reopen';
        else if(shift&&key==='n')action='private';
        else if(shift&&key==='b')action='bookmarks-bar';
        else if(shift&&event.key==='PageUp')action='tab-move-left';
        else if(shift&&event.key==='PageDown')action='tab-move-right';
        else if(event.key==='PageUp')action='tab-prev';
        else if(event.key==='PageDown')action='tab-next';
        else if(key==='f')action='find';
        else if(key==='p')action='print';
        else if(key==='l')action='focus-address';
        else if(key==='t')action='newtab';
        else if(key==='w')action='closetab';
        else if(key==='r')action='reload';
        else if(key==='d')action='bookmark';
        else if(key==='h'&&!shift)action='history';
        else if(key==='j'&&!shift)action='downloads';
        else if(key==='k')action='palette';
        else if(/^[1-9]$/.test(key))action='tab-'+key;
        else if(key==='='||key==='+')action='zoom-in';
        else if(key==='-')action='zoom-out';
        else if(key==='0')action='zoom-reset';
      }
      if(!action)return;
      event.preventDefault();event.stopPropagation?.();event.stopImmediatePropagation?.();
      if(action==='print'){try{window.print()}catch{};return}
      parent.postMessage({type:'vespera:shortcut',action},'*');
    };
    document.addEventListener('keydown',routeShortcut,true);
    report();document.addEventListener('DOMContentLoaded',report);
    const original=(v)=>{try{const parsed=new URL(v,cfg.url);if(parsed.origin===location.origin&&parsed.pathname==='/proxy'){const target=parsed.searchParams.get('url');return target&&/^https?:/.test(target)?target:null}const u=parsed;return /^https?:$/.test(u.protocol)?u.href:null}catch{return null}};
    const proxify=(v,type)=>{const u=original(v);return u?location.origin+'/proxy?url='+encodeURIComponent(u)+cfg.extra+'&vt='+(type||'xmlhttprequest')+'&doc='+encodeURIComponent(cfg.url):v};
    // Shields for runtime-injected resources: ad-heavy pages insert most
    // ad/tracker scripts, pixels and frames from JS long after the static
    // HTML rewrite. Intercept the setters (and setAttribute) so those
    // requests are stubbed when their host is a known tracker/ad host, and
    // routed through the guarded proxy otherwise instead of loading direct.
    const docHost=(()=>{try{return new URL(cfg.url).hostname}catch{return ''}})();
    const hostKind=(u)=>{try{const h=new URL(u).hostname.toLowerCase();if(!h||h===docHost)return '';const hit=(list)=>list.some(d=>h===d||h.endsWith('.'+d));if(hit(cfg.trackers||[]))return 'tracker';if(hit(cfg.ads||[]))return 'ad';return ''}catch{return ''}};
    const reportBlock=(kind)=>{if(kind)parent.postMessage({type:'vespera:shield',kind,count:1},'*')};
    const STUBS={script:'data:text/javascript,',image:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yW5BAEAAAAALAAAAAABAAEAAAIBRAA7',subdocument:'about:blank',stylesheet:'data:text/css,',media:'data:,',other:'data:,'};
    const guardResource=(value,type)=>{
      const u=original(value);if(!u)return value;
      let parsed;try{parsed=new URL(u)}catch{return value}
      if(parsed.origin===location.origin)return value;
      const kind=hostKind(u);
      if(kind){reportBlock(kind);return STUBS[type]||STUBS.other}
      if(type==='media')return value; // streaming stays direct; blocked hosts above still stubbed
      return proxify(u,type);
    };
    const guardSetter=(ctor,prop,type)=>{
      if(typeof ctor==='undefined'||!ctor.prototype)return;
      const desc=Object.getOwnPropertyDescriptor(ctor.prototype,prop);
      if(!desc||typeof desc.set!=='function'||typeof desc.get!=='function')return;
      Object.defineProperty(ctor.prototype,prop,{configurable:true,enumerable:desc.enumerable,get:desc.get,set:function(v){desc.set.call(this,guardResource(v,type))}});
    };
    if(typeof HTMLScriptElement!=='undefined')guardSetter(HTMLScriptElement,'src','script');
    if(typeof HTMLImageElement!=='undefined')guardSetter(HTMLImageElement,'src','image');
    if(typeof HTMLIFrameElement!=='undefined')guardSetter(HTMLIFrameElement,'src','subdocument');
    if(typeof HTMLLinkElement!=='undefined')guardSetter(HTMLLinkElement,'href','stylesheet');
    if(typeof HTMLSourceElement!=='undefined')guardSetter(HTMLSourceElement,'src','media');
    if(typeof Element!=='undefined'&&Element.prototype&&typeof Element.prototype.setAttribute==='function'){
      const setAttrOriginal=Element.prototype.setAttribute;
      const TAG_TYPES={SCRIPT:'script',IMG:'image',IFRAME:'subdocument',LINK:'stylesheet',SOURCE:'media'};
      Element.prototype.setAttribute=function(name,value){
        const type=TAG_TYPES[this.tagName||''];
        if(type&&((type==='stylesheet'&&String(name).toLowerCase()==='href')||(type!=='stylesheet'&&String(name).toLowerCase()==='src')))value=guardResource(value,type);
        return setAttrOriginal.call(this,name,value);
      };
    }
    document.addEventListener('click',e=>{
      const a=e.target.closest?.('a[href]');if(!a)return;
      const url=original(a.getAttribute('href'));if(!url)return;
      e.preventDefault();e.stopImmediatePropagation();
      if(a.hasAttribute('download'))parent.postMessage({type:'vespera:download',url,name:a.getAttribute('download')||''},'*');
      else {
        const modified=e.ctrlKey||e.metaKey;
        const targetBlank=(a.getAttribute('target')||'').toLowerCase()==='_blank';
        const newTab=targetBlank||modified;
        parent.postMessage({type:'vespera:navigate',url,newTab,foreground:!modified||e.shiftKey,gesture:modified?'modifier':''},'*');
      }
    },true);
    document.addEventListener('auxclick',e=>{
      if(e.button!==1)return;
      const a=e.target.closest?.('a[href]');if(!a)return;
      const url=original(a.getAttribute('href'));if(!url)return;
      e.preventDefault();e.stopImmediatePropagation();
      if(a.hasAttribute('download'))parent.postMessage({type:'vespera:download',url,name:a.getAttribute('download')||''},'*');
      else parent.postMessage({type:'vespera:navigate',url,newTab:true,foreground:false,gesture:'middle'},'*');
    },true);
    document.addEventListener('contextmenu',e=>{
      const editable=e.target.closest?.('input,textarea,select,[contenteditable="true"],[contenteditable=""]');
      if(editable)return;
      e.preventDefault();
      const a=e.target.closest?.('a[href]'),img=e.target.closest?.('img');
      parent.postMessage({type:'vespera:context',x:e.clientX,y:e.clientY,link:a?original(a.getAttribute('href')):null,image:img?original(img.getAttribute('src')):null,selection:String(window.getSelection()||'').slice(0,2000)},'*');
    },true);
    document.addEventListener('submit',e=>{
      const f=e.target;if(!(f instanceof HTMLFormElement))return;
      e.preventDefault();
      if((f.method||'get').toLowerCase()!=='get'){alert('This form needs the desktop app. The web preview does not submit account or payment forms.');return;}
      const url=new URL(original(f.getAttribute('action'))||cfg.url);
      for(const [k,v] of new FormData(f))if(typeof v==='string')url.searchParams.append(k,v);
      parent.postMessage({type:'vespera:navigate',url:url.href,newTab:false},'*');
    },true);
    const reportedEntries=new Set();
    try{performance.setResourceTimingBufferSize?.(1000)}catch{}
    const countBlocks=()=>{for(const entry of performance.getEntriesByType('resource')){const key=entry.name+'|'+entry.startTime;if(reportedEntries.has(key))continue;reportedEntries.add(key);let u;try{u=new URL(entry.name)}catch{continue}const kind=u.searchParams.get('vespera_blocked');if(kind)parent.postMessage({type:'vespera:shield',kind,count:1},'*')}};
    document.addEventListener('DOMContentLoaded',()=>setTimeout(countBlocks,100));setTimeout(countBlocks,1500);setTimeout(countBlocks,4000);
    if(typeof setInterval==='function')setInterval(countBlocks,1000); // ads keep arriving; keep counting
    const fetchOriginal=window.fetch;
    window.fetch=function(input,init){
      try{
        if(typeof input==='string'||input instanceof URL){
          const u=original(String(input));const kind=u?hostKind(u):'';
          if(kind){reportBlock(kind);if(typeof Response!=='undefined')return Promise.resolve(new Response('',{status:200}));}
          input=proxify(String(input));
        }
      }catch{}
      return fetchOriginal.call(window,input,{...init,credentials:'omit'});
    };
    const openOriginal=XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open=function(method,url,...rest){
      try{const u=original(String(url));const kind=u?hostKind(u):'';if(kind){reportBlock(kind);return openOriginal.call(this,'GET','data:text/plain,',...rest)}}catch{}
      return openOriginal.call(this,method,proxify(String(url)),...rest);
    };
    if(typeof navigator!=='undefined'&&typeof navigator.sendBeacon==='function'){
      const beaconOriginal=navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon=function(url,data){
        try{const u=original(String(url));const kind=u?hostKind(u):'';if(kind){reportBlock(kind);return true}}catch{}
        return beaconOriginal(url,data);
      };
    }
    window.open=(url)=>{const u=original(url);if(u)parent.postMessage({type:'vespera:navigate',url:u,newTab:true,foreground:true},'*');return null};
    let tabMuted=false,audioQueued=false;
    const originalMuted=new WeakMap(),watchedMedia=new WeakSet();
    const reportAudio=()=>{audioQueued=false;const audible=[...document.querySelectorAll('audio,video')].some(m=>!m.paused&&!m.ended&&!m.muted&&m.volume>0);parent.postMessage({type:'vespera:audio',audible},'*')};
    const queueAudioReport=()=>{if(audioQueued)return;audioQueued=true;setTimeout(reportAudio,40)};
    const watchMedia=(media)=>{if(!(media instanceof HTMLMediaElement))return;if(!originalMuted.has(media))originalMuted.set(media,Boolean(media.muted));if(tabMuted)media.muted=true;if(watchedMedia.has(media))return;watchedMedia.add(media);for(const name of ['play','playing','pause','ended','volumechange','emptied'])media.addEventListener(name,queueAudioReport)};
    const scanMedia=(root=document)=>{if(root instanceof HTMLMediaElement)watchMedia(root);root.querySelectorAll?.('audio,video').forEach(watchMedia);queueAudioReport()};
    window.addEventListener('message',e=>{if(e.source!==parent||!e.data||e.data.type!=='vespera:mute')return;tabMuted=Boolean(e.data.muted);for(const media of document.querySelectorAll('audio,video')){watchMedia(media);media.muted=tabMuted||originalMuted.get(media)}queueAudioReport()});
    if(document.documentElement)new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes)if(node.nodeType===1)scanMedia(node)}).observe(document.documentElement,{childList:true,subtree:true});
    document.addEventListener('DOMContentLoaded',()=>scanMedia(),{once:true});scanMedia();
  })();</script>`;
}
module.exports = { bridgeScript };
