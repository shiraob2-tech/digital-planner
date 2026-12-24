'use strict';
/*
 R2: OneDrive personal app-folder storage. Graph access is limited to the app folder.
 Cloud copies are per device; no implicit cross-device merge or deletion.
*/
(()=>{
const CFG='digitalPlannerOneDriveConfigR2',DEVICE='digitalPlannerDeviceR2',PENDING='digitalPlannerOneDrivePendingR2';
const SCOPE='https://graph.microsoft.com/Files.ReadWrite.AppFolder';
const LOGIN='https://login.microsoftonline.com/consumers/oauth2/v2.0';
const GRAPH='https://graph.microsoft.com/v1.0';
let cfg={mode:'local',clientId:'',binding:'',dirty:false,copyName:''};try{Object.assign(cfg,JSON.parse(localStorage.getItem(CFG)||'{}'))}catch{}
let device=localStorage.getItem(DEVICE)||uid();localStorage.setItem(DEVICE,device);
let access='',expiry=0,root=null,binding='',busy=false,paused=false,dirtySerial=0,saveTimer=null,cloudQueue=Promise.resolve(),started=false,copyList=[];
let lastStatus='';
function remember(){localStorage.setItem(CFG,JSON.stringify(cfg))}
function active(){return cfg.mode==='onedrive'}
function connected(){return !!access&&Date.now()<expiry&&!!root}
function matching(){return connected()&&(!active()||cfg.binding===binding)}
function redirect(){return location.origin+location.pathname}
function viewStatus(msg='',warning=false){if(msg)lastStatus=msg;const status=$('cloudStatus');if(!status)return;let base=active()?'現在：OneDrive優先保存':'現在：端末内保存';if(active()&&cfg.dirty)base+=' ／ OneDrive未保存の変更あり';let link=connected()?(matching()?'Microsoft接続中':'接続中のOneDriveが保存先と異なります'):'Microsoft未接続';status.textContent=[base,link,lastStatus].filter(Boolean).join('\n');status.classList.toggle('cloud-status-warn',warning||active()&&(!matching()||cfg.dirty));$('useLocal').classList.toggle('active',!active());$('useCloud').classList.toggle('active',active());$('useLocal').setAttribute('aria-pressed',String(!active()));$('useCloud').setAttribute('aria-pressed',String(active()));$('storageBadge').textContent=active()?'● OneDrive優先':'● 端末内保存';$('storageFooter').textContent=active()?'メモ・筆跡は端末とOneDrive、写真・PDFはOneDrive優先。Googleカレンダーには送信されません。':'メモ・筆跡・添付資料は Googleカレンダーに送信されません。';for(const id of ['useLocal','useCloud','msConnect','msDisconnect','msSave','msRestore','backup','lightBackup','restore'])$(id).disabled=busy;$('msSave').disabled=busy||!active()||!matching();$('msRestore').disabled=busy||!connected();$('msRedirect').textContent=redirect()}
function err(message,code){const e=new Error(message);e.status=code;return e}
function checkConnected(){if(!connected())throw Error('OneDriveに接続してください。');if(active()&&cfg.binding!==binding)throw Error('保存先と異なるMicrosoftアカウントです。元のアカウントで接続してください。')}
async function graph(path,options={}){
 if(!access||Date.now()>=expiry)throw Error('Microsoft接続の期限が切れました。再接続してください。');const t=access;
 const url=path.startsWith('https:')?path:GRAPH+path;if(!url.startsWith(GRAPH+'/'))throw Error('不正なOneDrive API URLです。');
 const r=await fetch(url,{...options,cache:'no-store',headers:{Authorization:'Bearer '+t,...(options.headers||{})}});
 if(!r.ok){if(r.status===401&&access===t){access='';expiry=0;root=null;binding='';viewStatus('接続期限が切れました。',true)}let message='OneDrive APIエラー ('+r.status+')';try{const j=await r.json();if(j.error?.message)message+='：'+j.error.message}catch{}throw err(message,r.status)}
 return r.status===204?null:r.json()
}
const b64url=a=>btoa(String.fromCharCode(...a)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
async function startAuth(){
 if(location.protocol!=='https:'&&location.hostname!=='localhost'&&location.hostname!=='127.0.0.1')throw Error('Microsoft連携にはHTTPSで公開したページが必要です。');
 const id=$('msClientId').value.trim();if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw Error('Microsoftアプリ登録のクライアントIDを入力してください。');
 if(active()&&cfg.clientId&&cfg.clientId!==id)throw Error('OneDrive優先保存を使用中です。別のクライアントIDへ変更する場合は先に端末内保存に戻してください。');
 await flush();cfg.clientId=id;remember();
 const verifier=b64url(crypto.getRandomValues(new Uint8Array(48))),state=b64url(crypto.getRandomValues(new Uint8Array(24)));
 const challenge=b64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
 sessionStorage.setItem(PENDING,JSON.stringify({state,verifier,id,redirect:redirect(),created:Date.now()}));
 const p=new URLSearchParams({client_id:id,response_type:'code',redirect_uri:redirect(),response_mode:'query',scope:SCOPE,code_challenge:challenge,code_challenge_method:'S256',state,prompt:'select_account'});
 location.assign(LOGIN+'/authorize?'+p)
}
async function processAuth(){
 const url=new URL(location.href),code=url.searchParams.get('code'),state=url.searchParams.get('state'),error=url.searchParams.get('error');if(!code&&!error)return false;
 const raw=sessionStorage.getItem(PENDING);if(!raw)return false;let pending;try{pending=JSON.parse(raw)}catch{throw Error('Microsoft認証情報が無効です。再接続してください。')}
 sessionStorage.removeItem(PENDING);for(const k of ['code','state','error','error_description','error_uri','session_state'])url.searchParams.delete(k);history.replaceState(null,'',url.href);
 if(state!==pending.state||Date.now()-pending.created>15*60*1000||pending.redirect!==redirect())throw Error('Microsoft認証の確認に失敗しました。再接続してください。');
 if(error)throw Error('Microsoft接続が完了しませんでした：'+error);
 const res=await fetch(LOGIN+'/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:pending.id,grant_type:'authorization_code',code,redirect_uri:pending.redirect,code_verifier:pending.verifier,scope:SCOPE}),cache:'no-store'});
 const data=await res.json();if(!res.ok||!data.access_token)throw Error('Microsoft認証に失敗しました：'+(data.error_description||data.error||res.status));
 if(!String(data.scope||'').toLowerCase().includes('files.readwrite.appfolder'))throw Error('OneDrive専用フォルダへの許可がありません。');
 access=data.access_token;expiry=Date.now()+Number(data.expires_in||3600)*1000-30000;
 root=await graph('/me/drive/special/approot?%24select=id,name,parentReference');if(!root?.id)throw Error('OneDriveの専用フォルダを確認できません。');
 binding=pending.id+'|'+(root.parentReference?.driveId||'')+'|'+root.id;
 if(active()&&cfg.binding!==binding){viewStatus('以前の保存先とは別のOneDriveです。自動保存しません。',true);notice('別のOneDriveにはデータを転送しません。元のMicrosoftアカウントで再接続してください。',true);return true}
 viewStatus('OneDriveに接続しました。');notice('Microsoft接続が完了しました。設定からOneDriveを保存先に選択できます。');
 if(active()&&cfg.dirty)queueSave();
 return true
}
function ext(type){return({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','application/pdf':'pdf'})[type]}
function folderPath(name){return '/me/drive/items/'+encodeURIComponent(root.id)+':/'+encodeURIComponent(name)+':/content'}
async function put(name,blob){if(!connected())throw Error('OneDriveに接続してください。');if(active()&&cfg.binding!==binding)throw Error('保存先のアカウントが異なります。');const item=await graph(folderPath(name),{method:'PUT',headers:{'Content-Type':blob.type||'application/octet-stream'},body:blob});if(!item?.id||Number(item.size)!==blob.size)throw Error('OneDriveへのアップロードを確認できませんでした。');return item}
async function upload(blob,name,type,id){checkConnected();if(!supportedTypes.includes(type)||blob.size>10*1024*1024)throw Error('添付は対応形式の10MB以下のファイルに限ります。');const newName='attachment-'+uid()+'.'+ext(type);const item=await put(newName,blob);return {id,name,type,storage:'onedrive',cloudKey:binding,itemId:item.id,size:blob.size}}
async function itemBlob(itemId,ownerKey,expectedSize,expectedType){
 if(!connected())throw Error('添付を見るにはOneDriveに再接続してください。');if(ownerKey!==binding)throw Error('この資料を保存したMicrosoftアカウントで接続してください。');
 const item=await graph('/me/drive/items/'+encodeURIComponent(itemId)+'?%24select=id,size,parentReference,%40microsoft.graph.downloadUrl');
 if(item.parentReference?.id!==root.id)throw Error('専用フォルダ内のファイルを確認できません。');
 if(expectedSize!==undefined&&Number(item.size)!==expectedSize)throw Error('OneDriveのファイル容量が登録情報と異なります。');
 const url=item['@microsoft.graph.downloadUrl'];if(typeof url!=='string'||!url.startsWith('https://'))throw Error('資料のダウンロードURLを取得できませんでした。');
 const res=await fetch(url,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'});if(!res.ok)throw Error('OneDriveからの読込に失敗しました。');
 const raw=await res.blob();if(expectedSize!==undefined&&raw.size!==expectedSize)throw Error('資料の全データを読み込めませんでした。');
 return expectedType?new Blob([raw],{type:expectedType}):raw
}
function download(f){if(f.storage!=='onedrive')throw Error('OneDriveの添付ではありません。');return itemBlob(f.itemId,f.cloudKey,f.size,f.type)}
function copyName(){return 'planner-'+device+'.json'}
function ensureRefs(obj,key){for(const d of Object.values(obj.days))for(const f of d.attachments){if(f.storage==='onedrive'&&f.cloudKey!==key)throw Error('別のOneDriveを参照する資料が含まれています。元のアカウントで接続してください。')}}
async function persistCopy(obj){if(!connected())throw Error('OneDriveに接続してください。');ensureRefs(obj,binding);const body=new Blob([JSON.stringify({...obj,cloud:{binding,device,savedAt:new Date().toISOString()}})],{type:'application/json'});await put(copyName(),body)}
function schedule(){if(!active())return;cfg.dirty=true;dirtySerial++;remember();viewStatus('',true);if(!paused&&matching()){clearTimeout(saveTimer);saveTimer=setTimeout(queueSave,2000)}}
function queueSave(){clearTimeout(saveTimer);saveTimer=null;if(!active()||!matching()||paused||!cfg.dirty)return;cloudQueue=cloudQueue.catch(()=>{}).then(async()=>{if(!active()||!matching()||paused||!cfg.dirty)return;const serial=dirtySerial;try{await flush();viewStatus('OneDriveに保存中…');const obj=plannerSnapshot();await persistCopy(obj);cfg.copyName=copyName();if(serial===dirtySerial)cfg.dirty=false;remember();viewStatus('OneDriveに保存しました。');if(cfg.dirty){clearTimeout(saveTimer);saveTimer=setTimeout(queueSave,1500)}}catch(e){cfg.dirty=true;remember();viewStatus('OneDrive未保存：'+e.message,true);notice('端末に保存しましたが、OneDriveへの保存に失敗しました。設定から再保存できます。',true)}});return cloudQueue}
async function exclusive(fn){if(busy)return;busy=true;paused=true;clearTimeout(saveTimer);saveTimer=null;viewStatus();try{await flush();await cloudQueue.catch(()=>{});await fn()}catch(e){viewStatus(e.message,true);notice(e.message,true);alert(e.message)}finally{paused=false;busy=false;viewStatus();if(active()&&cfg.dirty&&matching()){clearTimeout(saveTimer);saveTimer=setTimeout(queueSave,2500)}}}
async function migrateCloud(){if(active()){if(!matching())throw Error('以前の保存先のOneDriveに再接続してください。');lastStatus='すでにOneDrive優先保存です。';return}if(!connected()){$('cloudDetails').open=true;throw Error('先にMicrosoft接続を行ってください。')}if(!confirm('OneDriveを保存先に設定します。現在のメモ・筆跡・予定・写真・PDFを専用フォルダへ保存し、アップロード確認後は写真・PDFの端末内コピーを除きます。定期的に完全バックアップを保存してください。続行しますか？'))return;
 const obj=plannerSnapshot();ensureRefs(obj,binding);let done=0,total=Object.values(obj.days).reduce((n,d)=>n+d.attachments.filter(f=>f.storage!=='onedrive').length,0);
 for(const d of Object.values(obj.days)){for(let i=0;i<d.attachments.length;i++){const f=d.attachments[i];if(f.storage==='onedrive')continue;viewStatus('添付を移行中：'+(++done)+' / '+total);d.attachments[i]=await upload(attachmentBlob(f),f.name,f.type,f.id)}}
 viewStatus('手帳データをOneDriveに保存中…');await persistCopy(obj);
 // Commit compact device cache only after remote copy succeeds.
 await enqueue([['localEvents',obj.localEvents],...Object.entries(obj.days).map(([s,d])=>['day:'+s,d])],true);
 days=obj.days;localEvents=obj.localEvents;cfg.mode='onedrive';cfg.binding=binding;cfg.copyName=copyName();cfg.dirty=false;remember();renderAll();lastStatus='OneDrive優先保存に変更しました。';notice('OneDriveへの保存を確認しました。端末内の添付データを軽量化しました。')
}
async function migrateLocal(){if(!active()){lastStatus='すでに端末内保存です。';return}checkConnected();if(!confirm('OneDriveの写真・PDFをすべて端末にダウンロードします。空き容量を確認してください。OneDrive上のコピーは削除しません。続行しますか？'))return;const obj=plannerSnapshot();let done=0;for(const d of Object.values(obj.days))for(const f of d.attachments){if(f.storage!=='onedrive')continue;viewStatus('端末に読み込んでいます：'+(++done)+'件');const blob=await download(f);f.data=await readFile(blob);delete f.storage;delete f.cloudKey;delete f.itemId;delete f.size}
 await enqueue([['localEvents',obj.localEvents],...Object.entries(obj.days).map(([s,d])=>['day:'+s,d])],true);
 days=obj.days;localEvents=obj.localEvents;cfg.mode='local';cfg.dirty=false;cfg.binding='';remember();renderAll();lastStatus='端末内保存に変更しました。';notice('添付資料を端末内に保存しました。OneDriveのコピーは残っています。')
}
async function listCopies(){if(!connected())throw Error('OneDriveに接続してください。');if(active()&&cfg.binding!==binding)throw Error('元のOneDriveに接続してください。');let path='/me/drive/items/'+encodeURIComponent(root.id)+'/children?%24select=id,name,size,lastModifiedDateTime,parentReference';copyList=[];do{const r=await graph(path);copyList.push(...(r.value||[]).filter(x=>/^planner-[0-9a-f]{32}\.json$/i.test(x.name)));path=r['@odata.nextLink']||''}while(path);copyList.sort((a,b)=>String(b.lastModifiedDateTime).localeCompare(String(a.lastModifiedDateTime)));const c=$('msCopies');c.replaceChildren();if(!copyList.length){c.append(el('div','empty','OneDriveに手帳の保存コピーはありません'));return}for(const item of copyList){const b=el('button','search-row');b.type='button';b.append(el('strong','',item.name===copyName()?'この端末の保存コピー':'別の端末の保存コピー'),el('small','',new Date(item.lastModifiedDateTime).toLocaleString('ja-JP')+' ／ '+Math.round(item.size/1024)+' KB'));b.onclick=()=>exclusive(()=>restoreCopy(item));c.append(b)}}
async function restoreCopy(item){if(!connected())throw Error('OneDriveに接続してください。');if(active()&&cfg.binding!==binding)throw Error('元のOneDriveに接続してください。');if(!confirm('このOneDriveの保存コピーに端末内データを置き換えます。現在の手帳を先にバックアップしておくことをおすすめします。Googleカレンダーは変更しません。続行しますか？'))return;
 const blob=await itemBlob(item.id,binding,item.size,'application/json');const obj=validateBackup(JSON.parse(await blob.text()));if(obj.cloud?.binding!==binding)throw Error('このOneDriveで保存したコピーではありません。');ensureRefs(obj,binding);
 // Existing local data is not replaced until cloud copy is confirmed.
 await persistCopy(obj);await enqueue([['localEvents',obj.localEvents],...Object.entries(obj.days).map(([s,d])=>['day:'+s,d])],true);days=obj.days;localEvents=obj.localEvents;cfg.mode='onedrive';cfg.binding=binding;cfg.copyName=copyName();cfg.dirty=false;remember();renderAll();$('msCopies').replaceChildren();lastStatus='OneDriveの手帳を読み込みました。';notice('OneDriveの手帳を読み込みました。現在の端末はOneDrive優先保存です。')
}
function disconnect(){access='';expiry=0;root=null;binding='';lastStatus='接続解除しました。OneDrive上のファイルは削除していません。';viewStatus()}
function ready(){if(started)return;started=true;$('msClientId').value=cfg.clientId;$('useLocal').onclick=()=>exclusive(migrateLocal);$('useCloud').onclick=()=>exclusive(migrateCloud);$('msConnect').onclick=async()=>{try{await startAuth()}catch(e){notice(e.message,true);alert(e.message)}};$('msDisconnect').onclick=disconnect;$('msSave').onclick=()=>{if(!active())return;cfg.dirty=true;dirtySerial++;remember();queueSave()};$('msRestore').onclick=()=>exclusive(listCopies);$('settingsDialog').addEventListener('cancel',e=>{if(busy)e.preventDefault()});$('settingsDialog').querySelectorAll('[data-close]').forEach(x=>x.addEventListener('click',e=>{if(busy){e.preventDefault();e.stopImmediatePropagation()}},true));viewStatus();processAuth().then(done=>{if(done&&!$('settingsDialog').open)openSettings()}).catch(e=>{viewStatus('Microsoft接続に失敗：'+e.message,true);notice(e.message,true);if(!$('settingsDialog').open)openSettings()});
 setInterval(()=>{if(active()&&cfg.dirty&&matching())queueSave();if(access&&Date.now()>=expiry){disconnect();viewStatus('接続期限が切れました。再接続してください。',true)}},60000)
}
window.plannerCloud={ready,localSaved:schedule,isActive:active,upload,download};if(window.plannerReady)ready();
})();
