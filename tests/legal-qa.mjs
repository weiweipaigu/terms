import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const root=resolve('.'),out=resolve('qa-output'),html=await readFile(resolve(root,'index.html'),'utf8');
const page=html.match(/data-ww-page="(privacy|terms)"/)?.[1];
assert.ok(page);
const expected={privacy:'b42b67a6e53b65f9275f11e31fd1eecb33958ed55216b1bfe6d9cfb078d4addb',terms:'f10c81c463530c9a2f0f248f8a8f8d56fb3d96449ae36bd6955c6847b29d5ed4'};
// Legal content is immutable for this visual upgrade. A future approved text edit must intentionally update the digest.
const legal=html.match(/<main>[\s\S]*?<\/main>/)[0];
assert.equal(createHash('sha256').update(legal).digest('hex'),expected[page],'legal body altered');
assert.ok(html.includes('rel="canonical" href="https://'+page+'.weiweipaigu.com/"'));
assert.ok(html.includes('content="index, follow"'));
assert.ok(html.includes('rel="icon" type="image/png" href="https://www.weiweipaigu.com/assets/07_Logo/favicon.png"'));
const assetBase='https://www.weiweipaigu.com';
const types={'/shared/brand-v1.css':'text/css','/shared/brand-v1.js':'application/javascript','/assets/07_Logo/logo.webp':'image/webp','/assets/07_Logo/favicon.png':'image/png'};
const assets=new Map();
for(const [path,type] of Object.entries(types)){
 let bytes;
 if(process.env.WW_ASSET_DIR)bytes=await readFile(resolve(process.env.WW_ASSET_DIR,'.'+path));
 else {const response=await fetch(assetBase+path);assert.equal(response.status,200);assert.ok(response.headers.get('content-type')?.includes(type));bytes=Buffer.from(await response.arrayBuffer());}
 assets.set(assetBase+path,{type,body:bytes.toString('base64')});
}
await mkdir(out,{recursive:true});
const server=createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname!=='/')return res.writeHead(404).end();
 const content=u.searchParams.has('nojs')?html.replace(/<script src="https:\/\/www\.weiweipaigu\.com\/shared\/brand-v1\.js" defer><\/script>/,''):html;
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(content);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port+'/';
const profile=await mkdtemp(resolve(tmpdir(),'wei-legal-chrome-'));
const browser=spawn(process.env.CHROME_BIN||'google-chrome',['--headless=new','--no-sandbox','--disable-dev-shm-usage','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe']});
let browserLog='',ws;browser.stderr.on('data',b=>browserLog=(browserLog+b).slice(-2000));browser.on('error',e=>browserLog+=e.message);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
try{
 let port;for(let i=0;i<150&&browser.exitCode===null;i++){try{port=Number((await readFile(resolve(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);if(port)break;}catch{}await pause(100);}
 assert.ok(port,'Chrome did not start: '+browserLog);
 const pages=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();
 ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
 await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});
 let seq=0;const pending=new Map(),errors=[];
 const call=(method,params={})=>new Promise((res,rej)=>{const id=++seq;pending.set(id,{res,rej});ws.send(JSON.stringify({id,method,params}));});
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const q=pending.get(m.id);if(q){pending.delete(m.id);m.error?q.rej(Error(JSON.stringify(m.error))):q.res(m.result);}}else if(m.method==='Runtime.exceptionThrown'){errors.push(m.params.exceptionDetails.text);}else if(m.method==='Fetch.requestPaused'){const p=m.params,a=assets.get(p.request.url);if(a)void call('Fetch.fulfillRequest',{requestId:p.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:a.type}],body:a.body});else if(p.request.url.startsWith(base)||p.request.url.startsWith('data:'))void call('Fetch.continueRequest',{requestId:p.requestId});else void call('Fetch.failRequest',{requestId:p.requestId,errorReason:'BlockedByClient'});}});
 await call('Page.enable');await call('Runtime.enable');await call('Fetch.enable',{patterns:[{urlPattern:'*'}]});
 const js=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 async function waitFor(expression){for(let i=0;i<75;i++){try{if(await js(expression))return;}catch{}await pause(100);}throw Error('Timed out: '+expression);}
 async function navigate(params=''){await call('Page.navigate',{url:base+params});await waitFor('location.href==='+JSON.stringify(base+params)+'&&document.readyState==="complete"&&document.querySelector(".ww-brand img").naturalWidth>0');}
 async function mode(value){await js(`(()=>{const el=document.querySelector('[data-ww-theme-control]');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('change'));})()`);}
 async function capture(name){const r=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(resolve(out,page+'-'+name+'.png'),Buffer.from(r.data,'base64'));}
 const urls=['https://www.weiweipaigu.com/','https://explore.weiweipaigu.com/','https://calendar.weiweipaigu.com/','https://shopping.weiweipaigu.com/','https://about.weiweipaigu.com/'];
 for(const [width,height,mobile] of [[1280,800,false],[390,844,true],[320,640,true]]){
  await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile});await navigate('?width='+width);
  const originalText=await js('document.querySelector("main").innerText');
  for(const theme of ['day','night']){
   await mode(theme);
   const state=await js(`(()=>{const bounds=e=>{const r=e.getBoundingClientRect();return{left:r.left,right:r.right,height:r.height,width:r.width}};return{theme:document.documentElement.dataset.wwTheme,bg:getComputedStyle(document.body).backgroundColor,scroll:document.documentElement.scrollWidth,viewport:innerWidth,nav:[...document.querySelectorAll(".ww-nav a")].map(a=>({href:a.href,current:a.getAttribute("aria-current"),...bounds(a)})),brand:bounds(document.querySelector(".ww-brand")),control:bounds(document.querySelector("[data-ww-theme-control]")),footer:[...document.querySelectorAll(".ww-footer a")].map(a=>a.href),footerCurrent:document.querySelector(".ww-footer [aria-current=page]").href,main:document.querySelector("main").innerText,sections:[...document.querySelectorAll("main section")].map(bounds),focus:getComputedStyle(document.querySelector(".ww-nav a")).color}})()`);
   assert.equal(state.theme,theme);assert.equal(state.bg,theme==='day'?'rgb(243, 246, 245)':'rgb(20, 40, 50)');assert.ok(state.scroll<=width,JSON.stringify(state));assert.deepEqual(state.nav.map(n=>n.href),urls);assert.equal(state.nav.filter(n=>n.current==='page').length,0);
   for(const el of [...state.nav,state.brand,state.control])assert.ok(el.left>=-1&&el.right<=width+1&&el.height>=44&&el.width>=44,JSON.stringify(el));
   assert.deepEqual(state.footer,['https://www.weiweipaigu.com/','https://privacy.weiweipaigu.com/','https://terms.weiweipaigu.com/']);
   assert.equal(state.footerCurrent,'https://'+page+'.weiweipaigu.com/');assert.equal(state.main,originalText);
   assert.ok(state.sections.every(e=>e.left>=0&&e.right<=width));
   await capture(width+'-'+theme);
   if(theme==='night'&&width===390){await js('window.scrollTo(0,document.body.scrollHeight)');await pause(100);await capture(width+'-night-footer');await js('window.scrollTo(0,0)');}
  }
  await mode('auto');
  const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',hourCycle:'h23'}).format(new Date()));
  assert.equal(await js('document.documentElement.dataset.wwTheme'),hour>=6&&hour<18?'day':'night');
  await call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.ok(await js("document.activeElement.matches('.ww-brand,.ww-nav a,[data-ww-theme-control],.ww-footer a,main a')"),'keyboard links');
  await navigate('?nojs=1&width='+width);
  assert.equal(await js('document.querySelectorAll(".ww-nav a").length'),5);assert.equal(await js('document.querySelector("[data-ww-theme-control]").disabled'),true);assert.equal(await js('document.querySelector("main").innerText'),originalText);
  assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
  assert.deepEqual(errors,[]);
  console.log(page+' '+width+'px: body untouched, day/night, nav/footer links, current legal page, fallback, keyboard OK');
 }
}finally{ws?.close();browser.kill();server.close();await pause(200);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
