'use strict';
// R4: a separate, bounded preview cache. Original images and planner records
// are never modified by this module. Drive attachments remain cloud references.
(()=>{
const PREF='digitalPlannerThumbnailsEnabledR4';
const DB='digital-planner-thumbnail-cache-r4';
const STORE='previews';
const MAX_BYTES=4*1024*1024;
const MAX_IMAGE_CHARS=28000;
let enabled=localStorage.getItem(PREF)!=='false',opening=null,readyOnce=false,epoch=0,queue=Promise.resolve(),observer=null;
const pending=new Map(),mounted=new Map();
const isPhoto=f=>f?.storage==='drive'&&typeof f.type==='string'&&f.type.startsWith('image/');
const cacheKey=f=>f.cloudKey+'|'+f.itemId+'|'+f.size;
function dbOpen(){
 if(!opening)opening=new Promise((resolve,reject)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE,{keyPath:'key'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error||Error('縮小画像キャッシュを開けません'))}).catch(e=>{opening=null;throw e});
 return opening
}
async function cacheGet(key){try{const db=await dbOpen();return await new Promise((resolve,reject)=>{const r=db.transaction(STORE,'readonly').objectStore(STORE).get(key);r.onsuccess=()=>{const v=r.result;resolve(v?.data&&validThumb(v.data)?v.data:null)};r.onerror=()=>reject(r.error)})}catch{return null}}
function validThumb(data){return typeof data==='string'&&data.startsWith('data:image/jpeg;base64,')&&data.length<=MAX_IMAGE_CHARS}
const cost=data=>data.length*2;
async function cachePut(key,data,generation){if(!validThumb(data)||generation!==epoch||!enabled)return;try{const db=await dbOpen();if(generation!==epoch||!enabled)return;
 await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite'),st=tx.objectStore(STORE),req=st.getAll();tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);req.onsuccess=()=>{try{const rows=req.result.filter(x=>x.key!==key&&validThumb(x.data));let bytes=rows.reduce((sum,x)=>sum+cost(x.data),cost(data));rows.sort((a,b)=>a.created-b.created);for(const x of rows){if(bytes<=MAX_BYTES)break;st.delete(x.key);bytes-=cost(x.data)}for(const x of req.result)if(!validThumb(x.data))st.delete(x.key);st.put({key,data,created:Date.now()})}catch(e){tx.abort();reject(e)}}})
 }catch{/* previews are optional; never fail an attachment because of a cache error */}}
async function cacheDelete(key){try{const db=await dbOpen();await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)})}catch{}}
async function cacheClear(){const db=await dbOpen();await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).clear();tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)})}
async function makeThumb(blob){
 if(!blob?.type?.startsWith('image/'))return null;
 let url='';let im;
 try{
  url=URL.createObjectURL(blob);im=new Image();im.decoding='async';
  await new Promise((resolve,reject)=>{im.onload=resolve;im.onerror=()=>reject(Error('画像の読込に失敗しました'));im.src=url});
  const w=im.naturalWidth,h=im.naturalHeight;if(!w||!h)return null;
  const cv=document.createElement('canvas'),ctx=cv.getContext('2d');if(!ctx)return null;let edge=320;
  for(let i=0;i<5;i++){
   const scale=Math.min(1,edge/Math.max(w,h));cv.width=Math.max(1,Math.round(w*scale));cv.height=Math.max(1,Math.round(h*scale));
   ctx.fillStyle='#ffffff';ctx.fillRect(0,0,cv.width,cv.height);ctx.drawImage(im,0,0,cv.width,cv.height);
   for(const quality of [.68,.48,.3]){const data=cv.toDataURL('image/jpeg',quality);if(validThumb(data)){cv.width=cv.height=1;return data}}
   edge=Math.max(96,Math.round(edge*.75))
  }
 }catch{return null}finally{if(im){im.onload=im.onerror=null;im.src='';}if(url)URL.revokeObjectURL(url)}
 return null
}
function placeholder(node,title,subtitle){node.replaceChildren();const p=el('div','thumb-placeholder');p.append(el('strong','',title),el('small','',subtitle));node.append(p)}
function paint(f,node,data){if(!node.isConnected||!enabled||!validThumb(data))return;const im=el('img');im.src=data;im.alt=f.name;im.decoding='async';im.draggable=false;node.replaceChildren(im,el('span','thumb-source','Drive'))}
function broadcast(f,data){if(!data)return;for(const node of mounted.get(cacheKey(f))||[])paint(f,node,data)}
async function generate(f,blob=null){
 if(!enabled||!isPhoto(f))return null;
 const key=cacheKey(f);if(pending.has(key))return pending.get(key);
 const generation=epoch,p=(async()=>{try{const cached=await cacheGet(key);if(cached){if(enabled&&generation===epoch)broadcast(f,cached);return cached}
 if(!enabled||generation!==epoch)return null;const source=blob||await window.plannerCloud.download(f);if(!enabled||generation!==epoch)return null;const data=await makeThumb(source);
 if(data&&enabled&&generation===epoch){await cachePut(key,data,generation);broadcast(f,data);return data}return null}catch{return null}})();
 pending.set(key,p);try{return await p}finally{if(pending.get(key)===p)pending.delete(key)}
}
async function seed(f,blob){if(!isPhoto(f)||!enabled)return null;return generate(f,blob)}
function request(f,node){
 const generation=epoch;queue=queue.catch(()=>{}).then(async()=>{if(!node.isConnected||!enabled||generation!==epoch)return;
 const cached=await cacheGet(cacheKey(f));if(!node.isConnected||!enabled||generation!==epoch)return;
 if(cached){paint(f,node,cached);return}
 if(!window.plannerCloud?.isConnected()){placeholder(node,'Google Drive 写真','再接続すると縮小画像を表示');return}
 placeholder(node,'Google Drive 写真','縮小画像を取得中…');
 const data=await generate(f);if(!node.isConnected||!enabled||generation!==epoch)return;
 if(data)paint(f,node,data);else placeholder(node,'Google Drive 写真','「開く」で確認')
 })
}
function beginRender(){if(observer)observer.disconnect();mounted.clear()}
function mount(f,node){if(!isPhoto(f))return;const key=cacheKey(f);if(!mounted.has(key))mounted.set(key,new Set());mounted.get(key).add(node);placeholder(node,'Google Drive 写真',enabled?'縮小画像を確認中…':'「開く」で表示');if(!enabled)return;
 // Load only cards close to the visible viewport. One Drive download at a time.
 if('IntersectionObserver'in window){if(!observer)observer=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){observer.unobserve(e.target);const ref=e.target._plannerThumbFile;if(ref)request(ref,e.target)}},{rootMargin:'160px'});node._plannerThumbFile=f;observer.observe(node)}else Promise.resolve().then(()=>request(f,node))
}
function forget(f){if(isPhoto(f))cacheDelete(cacheKey(f))}
function ready(){if(readyOnce)return;readyOnce=true;const checkbox=$('thumbEnabled'),status=$('thumbStatus');checkbox.checked=enabled;
 checkbox.onchange=()=>{enabled=checkbox.checked;epoch++;pending.clear();localStorage.setItem(PREF,String(enabled));status.textContent=enabled?'縮小画像を表示します。':'縮小画像を表示しません。';renderAttachments()};
 $('thumbClear').onclick=async()=>{if(!confirm('端末内の縮小画像だけを消去し、サムネイル表示をオフにします。Google Driveの写真や手帳の記録は削除しません。'))return;enabled=false;epoch++;pending.clear();localStorage.setItem(PREF,'false');checkbox.checked=false;renderAttachments();try{await cacheClear();status.textContent='縮小画像を消去しました。表示するには上のチェックを入れてください。'}catch(e){status.textContent='縮小画像を消去できませんでした。再度お試しください。'}};
 status.textContent=enabled?'縮小画像の保存上限：およそ4MB（古い縮小画像から自動整理）':'縮小画像表示はオフです。';renderAttachments()
}
window.plannerThumbs={ready,beginRender,mount,seed,forget};if(window.plannerReady)ready();
})();
