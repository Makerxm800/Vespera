/** The guest bridge script injected into every proxied page (iframe fallback).
 *  Single source of truth: the Rust proxy (src-tauri) embeds this exact script
 *  (see build.rs) so the preview behaves identically in the Tauri app and the
 *  browser preview. It reports page state, routes link gestures to the host,
 *  counts blocked resources, manages tab audio muting, and reports login
 *  form submits to the host UI as vespera:login { origin, username, password }
 *  so the password manager can offer to save them. Passwords are only ever
 *  posted to the parent UI on submit — never stored in the page. */
'use strict';

function bridgeScript(pageUrl, error = '', extra = '', parentOrigin = '') {
  const config = JSON.stringify({ url: pageUrl, error, extra, parentOrigin }).replace(/</g, '\\u003c');
  return `<script data-vespera-bridge>(()=>{
    const cfg=${config};
    let lastReported='';
    const report=()=>{const title=document.title||new URL(cfg.url).hostname;const key=title+'|'+cfg.url;if(key===lastReported)return;lastReported=key;parent.postMessage({type:'vespera:page',title,url:cfg.url,error:cfg.error},'*')};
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
      if(event.data.type==='vespera:report'){lastReported='';report();}
      else if(event.data.type==='vespera:capture-preview'){
        const id=typeof event.data.id==='string'&&event.data.id.length<=100?event.data.id:'';
        if(id)void capturePreview(id);
      }else if(event.data.type==='vespera:find')findInPage(event.data);
      else if(event.data.type==='vespera:find-clear')clearFind();
      else if(event.data.type==='vespera:ext-exec'&&event.source===parent&&typeof event.data.code==='string'){try{(0,eval)(event.data.code)}catch(e){console.error('[Vespera extension]',e)}}
      else if(event.data.type==='vespera:autofill'){fillLogin(event.data.username,event.data.password)}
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
        else if(!shift&&(key===','||event.code==='Comma'))action='settings';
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
    window.addEventListener('load',report);window.addEventListener('pageshow',report);
    // Title may be set late (SPA) or this script may run before <title> is
    // parsed; watch it and re-report on change, plus a short retry burst so
    // a single lost message never leaves the tab title stale.
    try{const titleEl=document.querySelector('title');if(titleEl)new MutationObserver(report).observe(titleEl,{childList:true,characterData:true,subtree:true});}catch{}
    [100,400,1000,2500].forEach(ms=>setTimeout(report,ms));
    const original=(v)=>{try{const parsed=new URL(v,cfg.url);if(parsed.origin===location.origin&&parsed.pathname==='/proxy'){const target=parsed.searchParams.get('url');return target&&/^https?:/.test(target)?target:null}const u=parsed;return /^https?:$/.test(u.protocol)?u.href:null}catch{return null}};
    const proxify=(v)=>{const u=original(v);return u?location.origin+'/proxy?url='+encodeURIComponent(u)+cfg.extra+'&vt=xmlhttprequest&doc='+encodeURIComponent(cfg.url):v};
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
    const pageOrigin=()=>{try{return new URL(cfg.url).origin}catch{return ''}};
    const usernameFor=(form,passwordField)=>{
      const fields=[...form.querySelectorAll('input')];
      const named=fields.find(f=>/username|email|login/i.test(f.autocomplete||'')||f.type==='email');
      if(named?.value)return named.value;
      const before=fields.slice(0,fields.indexOf(passwordField)).reverse().find(f=>['text','email','tel',''].includes(f.type)&&f.value);
      return before?.value||'';
    };
    function fillLogin(username,password){
      const passwordField=document.querySelector('input[type="password"]');
      if(!passwordField)return;
      const form=passwordField.closest('form')||document;
      const fields=[...form.querySelectorAll('input')];
      const usernameField=fields.find(f=>/username|email|login/i.test(f.autocomplete||'')||f.type==='email')
        ||fields.slice(0,fields.indexOf(passwordField)).reverse().find(f=>['text','email','tel',''].includes(f.type));
      const setValue=(field,value)=>{
        if(!field)return;
        const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value')?.set;
        if(setter)setter.call(field,value);else field.value=value;
        field.dispatchEvent(new Event('input',{bubbles:true}));
        field.dispatchEvent(new Event('change',{bubbles:true}));
      };
      setValue(usernameField,String(username||''));
      setValue(passwordField,String(password||''));
      passwordField.focus();
    }
    let loginFormReported=false;
    const reportLoginForm=()=>{
      if(loginFormReported||typeof document.querySelector!=='function'||!document.querySelector('input[type="password"]'))return;
      loginFormReported=true;
      parent.postMessage({type:'vespera:login-form',origin:pageOrigin(),url:cfg.url,hasPassword:true},'*');
    };
    document.addEventListener('DOMContentLoaded',reportLoginForm);
    setTimeout(reportLoginForm,600);setTimeout(reportLoginForm,2000);
    document.addEventListener('submit',e=>{
      const f=e.target;if(!(f instanceof HTMLFormElement))return;
      const passwordField=f.querySelector('input[type="password"]');
      if(passwordField?.value){
        parent.postMessage({type:'vespera:login',origin:pageOrigin(),url:cfg.url,username:usernameFor(f,passwordField),password:passwordField.value},'*');
      }
      e.preventDefault();
      if((f.method||'get').toLowerCase()!=='get'){alert('This form needs the desktop app. The web preview does not submit account or payment forms.');return;}
      const url=new URL(original(f.getAttribute('action'))||cfg.url);
      for(const [k,v] of new FormData(f))if(typeof v==='string')url.searchParams.append(k,v);
      parent.postMessage({type:'vespera:navigate',url:url.href,newTab:false},'*');
    },true);
    let reported=0;
    const countBlocks=()=>{for(const entry of performance.getEntriesByType('resource').slice(reported)){reported++;let u;try{u=new URL(entry.name)}catch{continue}const kind=u.searchParams.get('vespera_blocked');if(kind)parent.postMessage({type:'vespera:shield',kind,count:1},'*')}};
    document.addEventListener('DOMContentLoaded',()=>setTimeout(countBlocks,100));setTimeout(countBlocks,1500);setTimeout(countBlocks,4000);
    const fetchOriginal=window.fetch;
    window.fetch=function(input,init){
      try{if(typeof input==='string'||input instanceof URL)input=proxify(String(input));}catch{}
      return fetchOriginal.call(window,input,{...init,credentials:'omit'});
    };
    const openOriginal=XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open=function(method,url,...rest){return openOriginal.call(this,method,proxify(String(url)),...rest)};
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
