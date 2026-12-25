'use strict';
/*
 R3: Google Drive priority storage. The app operates inside a dedicated private folder.
 Cloud copies are per device; no implicit cross-device merge or deletion.
*/
(()=>{
const CFG='digitalPlannerDriveConfigR3',DEVICE='digitalPlannerDeviceR2';
const SCOPE='https://www.googleapis.com/auth/drive.file';
const DRIVE='https://www.googleapis.com/drive/v3';
const UPLOAD='https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME='application/vnd.google-apps.folder';
const MARKER='digitalPlanner';
const FIELD='id,name,size,mimeType,parents,appProperties,trashed,ownedByMe,shared,modifiedTime,createdTime';
let cfg={mode:'local',clientId:'',binding:'',dirty:false,copyName:''};try{Object.assign(cfg,JSON.parse(localStorage.getItem(CFG)||'{}'))}catch{}
let device=localStorage.getItem(DEVICE)||uid();localStorage.setItem(DEVICE,device);
let access='',expiry=0,root=null,binding='',account='',connecting=false,busy=false,paused=false,dirtySerial=0,saveTimer=null,cloudQueue=Promise.resolve(),started=false,copyList=[];
let lastStatus='';
function remember(){localStorage.setItem(CFG,JSON.stringify(cfg))}
function active(){return cfg.mode==='drive'}
function connected(){return !!access&&Date.now()<expiry&&!!root}
function matching(){return connected()&&(!active()||cfg.binding===binding)}
function redirect(){return location.origin}
function viewStatus(msg='',warning=false){if(msg)lastStatus=msg;const status=$('cloudStatus');if(!status)return;let base=active()?'現在：Google Drive優先保存':'現在：端末内保存';if(active()&&cfg.dirty)base+=' ／ Google Drive未保存の変更あり';let link=connected()?(matching()?'Google Drive接続中'+(account?'：'+account:''):'接続中のGoogle Driveが保存先と異なります'):'Google Drive未接続';status.textContent=[base,link,lastStatus].filter(Boolean).join('\n');status.classList.toggle('cloud-status-warn',warning||active()&&(!matching()||cfg.dirty));$('useLocal').classList.toggle('active',!active());$('useCloud').classList.toggle('active',active());$('useLocal').setAttribute('aria-pressed',String(!active()));$('useCloud').setAttribute('aria-pressed',String(active()));$('storageBadge').textContent=active()?(cfg.dirty?'● Drive未保存':connected()?'● Google Drive保存済み':'● Google Drive優先（未接続）'):'● 端末内保存';$('storageFooter').textContent=active()?'ToDo・メモ・筆跡は端末とGoogle Drive、写真・PDFはGoogle Drive優先。Googleカレンダーには送信されません。':'ToDo・メモ・筆跡・添付資料は Googleカレンダーに送信されません。';for(const id of ['useLocal','useCloud','msConnect','msDisconnect','msSave','msRestore','backup','lightBackup','restore'])$(id).disabled=busy||connecting;$('msConnect').disabled=busy||connecting;$('msSave').disabled=busy||connecting||!active()||!matching();$('msRestore').disabled=busy||connecting||!connected()||!!window.plannerSync?.enabled();if(window.plannerSync?.enabled())$('useLocal').disabled=true;window.plannerSync?.view();$('msRedirect').textContent=redirect()}
function err(message,code){const e=new Error(message);e.status=code;return e}
function checkConnected(){if(!connected())throw Error('Google Driveに接続してください。');if(active()&&cfg.binding!==binding)throw Error('保存先と異なるGoogle Driveアカウントです。元のアカウントで接続してください。')}
async function api(url,options={},raw=false){
 if(!access||Date.now()>=expiry)throw Error('Google Drive接続の期限が切れました。再接続してください。');
 const u=new URL(url),t=access;if(u.origin!=='https://www.googleapis.com'||!(u.pathname.startsWith('/drive/v3/')||u.pathname.startsWith('/upload/drive/v3/')))throw Error('不正なGoogle Drive API URLです。');
 const r=await fetch(url,{...options,cache:'no-store',headers:{Authorization:'Bearer '+t,...(options.headers||{})}});
 if(!r.ok){if(r.status===401&&access===t){access='';expiry=0;root=null;binding='';account='';viewStatus('接続期限が切れました。',true)}let message='Google Drive APIエラー ('+r.status+')';try{const j=await r.json();if(j.error?.message)message+='：'+j.error.message;if(j.error?.errors?.some(x=>['accessNotConfigured','serviceDisabled'].includes(x.reason)))message+='。Google CloudでDrive APIを有効にしてください。'}catch{}throw err(message,r.status)}
 if(raw)return r;return r.status===204?null:r.json()
}
const fileUrl=(id,fields=FIELD)=>DRIVE+'/files/'+encodeURIComponent(id)+'?'+new URLSearchParams({fields});
const esc=s=>String(s).replaceAll('\\','\\\\').replaceAll("'","\\'");
function marker(value){return "appProperties has { key='"+MARKER+"' and value='"+value+"' }"}
async function filesList(q){let page='',all=[];do{const p=new URLSearchParams({q:'trashed = false and ('+q+')',spaces:'drive',pageSize:'100',fields:'nextPageToken,incompleteSearch,files('+FIELD+')'});if(page)p.set('pageToken',page);const r=await api(DRIVE+'/files?'+p);if(!r||!Array.isArray(r.files)||r.incompleteSearch)throw Error('Google Driveのファイル一覧を完全に取得できませんでした。');all.push(...r.files);page=r.nextPageToken||''}while(page);return all}
function safeFolder(f){return !!f&&f.mimeType===FOLDER_MIME&&!f.trashed&&f.ownedByMe===true&&f.shared!==true&&f.appProperties?.[MARKER]==='r3-folder'}
async function resolveFolder(id,user){
 if(active()){
  const [oldClient,oldUser,oldFolder]=cfg.binding.split('|');
  if(oldClient!==id||oldUser!==user.permissionId)throw Error('以前の保存先とは異なるGoogleアカウントです。元のアカウントで再接続してください。');
  const f=await api(fileUrl(oldFolder));if(!safeFolder(f))throw Error('以前の専用フォルダを確認できません。共有や移動・削除の状態をGoogle Driveで確認してください。');
  return f
 }
 const folders=(await filesList("mimeType = '"+FOLDER_MIME+"' and "+marker('r3-folder'))).filter(safeFolder);
 if(folders.length===1)return folders[0];if(folders.length>1)throw Error('デジタル手帳の専用フォルダが複数あります。どれを使用するか確認が必要です。');
 const f=await api(DRIVE+'/files?'+new URLSearchParams({fields:FIELD}),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'デジタル手帳',mimeType:FOLDER_MIME,appProperties:{[MARKER]:'r3-folder'}})});
 if(!safeFolder(f))throw Error('専用フォルダを作成できませんでした。');return f
}
async function completeAuth(id,r){
 if(r.error)throw Error(r.error_description||r.error);
 if(!r.access_token||!google.accounts.oauth2.hasGrantedAllScopes(r,SCOPE))throw Error('Google Driveのファイル権限が許可されていません。');
 access=r.access_token;expiry=Date.now()+Number(r.expires_in||3600)*1000-30000;root=null;binding='';account='';
 try{const a=await api(DRIVE+'/about?'+new URLSearchParams({fields:'user(permissionId,emailAddress)'}));if(!a.user?.permissionId)throw Error('アカウントを識別できません。');root=await resolveFolder(id,a.user);binding=id+'|'+a.user.permissionId+'|'+root.id;account=a.user.emailAddress||'';cfg.clientId=id;remember();viewStatus('Google Driveに接続しました。');notice('Google Drive接続が完了しました。設定からGoogle Driveを保存先に選択できます。');if(active()&&cfg.dirty)queueSave();window.plannerSync?.resume();renderAttachments()}
 catch(e){access='';expiry=0;root=null;binding='';account='';throw e}
}
async function startAuth(){
 if(location.protocol==='file:')throw Error('Google Drive連携はHTTPSで公開したページで設定してください。');
 const id=$('msClientId').value.trim();if(!/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(id))throw Error('Google OAuth クライアントIDを入力してください。');
 if(active()&&cfg.clientId&&cfg.clientId!==id)throw Error('Google Drive優先保存中です。別のクライアントIDに変更する場合は先に端末内保存に戻してください。');
 if(connecting)return;connecting=true;viewStatus('Google認証中…');
 try{await ensureGIS();const c=google.accounts.oauth2.initTokenClient({client_id:id,scope:SCOPE,include_granted_scopes:false,callback:async r=>{try{await completeAuth(id,r)}catch(e){viewStatus('接続できません：'+e.message,true);notice('Google Drive接続に失敗しました：'+e.message,true);alert('Google Drive接続に失敗しました：'+e.message)}finally{connecting=false;viewStatus();window.plannerSync?.resume()}},error_callback:e=>{connecting=false;viewStatus('Google Drive認証を完了できませんでした。'+(e.type||''),true);alert('Google認証のポップアップを確認してください。')}});c.requestAccessToken({prompt:'select_account'})}
 catch(e){connecting=false;viewStatus(e.message,true);throw e}
}
function ext(type){return({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','application/pdf':'pdf'})[type]}
function safeChild(f,kind){return !!f&&!f.trashed&&f.ownedByMe===true&&f.shared!==true&&f.parents?.includes(root.id)&&f.appProperties?.[MARKER]===kind}
async function writeFile(name,blob,kind,existing=null){
 checkConnected();const folder=await api(fileUrl(root.id));if(!safeFolder(folder))throw Error('専用フォルダが共有されたか、変更されています。保存を中止しました。');if(existing){const f=await api(fileUrl(existing.id));if(!safeChild(f,kind)||f.name!==name)throw Error('保存対象ファイルが変更されています。保存を中止しました。')}const meta=existing?{name,appProperties:{[MARKER]:kind}}:{name,mimeType:blob.type||'application/octet-stream',parents:[root.id],appProperties:{[MARKER]:kind}};
 const url=UPLOAD+(existing?'/'+encodeURIComponent(existing.id):'');const method=existing?'PATCH':'POST';let item;
 if(blob.size<=5*1024*1024){
  const boundary='dp_'+uid(),head='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(meta)+'\r\n--'+boundary+'\r\nContent-Type: '+(blob.type||'application/octet-stream')+'\r\n\r\n',tail='\r\n--'+boundary+'--\r\n';
  item=await api(url+'?'+new URLSearchParams({uploadType:'multipart',fields:FIELD}),{method,headers:{'Content-Type':'multipart/related; boundary='+boundary},body:new Blob([head,blob,tail])})
 }else{
  const res=await api(url+'?'+new URLSearchParams({uploadType:'resumable',fields:FIELD}),{method,headers:{'Content-Type':'application/json','X-Upload-Content-Type':blob.type||'application/octet-stream','X-Upload-Content-Length':String(blob.size)},body:JSON.stringify(meta)},true);
  const session=res.headers.get('Location');if(!session)throw Error('アップロードセッションを開始できません。');
  item=await api(session,{method:'PUT',headers:{'Content-Type':blob.type||'application/octet-stream'},body:blob})
 }
 if(!safeChild(item,kind)||Number(item.size)!==blob.size)throw Error('Google Driveへの保存を確認できませんでした。');return item
}
async function upload(blob,name,type,id){checkConnected();if(!supportedTypes.includes(type)||blob.size>10*1024*1024)throw Error('添付は対応形式の10MB以下のファイルに限ります。');const newName='attachment-'+uid()+'.'+ext(type);const item=await writeFile(newName,blob,'r3-attachment');return {id,name,type,storage:'drive',cloudKey:binding,itemId:item.id,size:blob.size}}
async function itemBlob(itemId,ownerKey,expectedSize,expectedType,kind='r3-attachment'){
 if(!connected())throw Error('資料を見るにはGoogle Driveに再接続してください。');if(ownerKey!==binding)throw Error('この資料を保存したGoogleアカウントで接続してください。');
 const f=await api(fileUrl(itemId));if(!safeChild(f,kind))throw Error('専用フォルダ内のファイルを確認できません。');if(expectedSize!==undefined&&Number(f.size)!==expectedSize)throw Error('Google Driveのファイル容量が登録情報と異なります。');
 const res=await api(DRIVE+'/files/'+encodeURIComponent(itemId)+'?alt=media',{},true),raw=await res.blob();
 if(expectedSize!==undefined&&raw.size!==expectedSize)throw Error('資料の全データを読み込めませんでした。');return expectedType?new Blob([raw],{type:expectedType}):raw
}
function download(f){if(f.storage!=='drive')throw Error('Google Driveの添付ではありません。');return itemBlob(f.itemId,f.cloudKey,f.size,f.type)}
function copyName(){return 'planner-'+device+'.json'}
function ensureRefs(obj,key){for(const d of Object.values(obj.days))for(const f of d.attachments){if(f.storage==='onedrive')throw Error('R2のOneDrive参照が含まれています。R2で完全バックアップを作成し、端末内保存で復元してください。');if(f.storage==='drive'&&f.cloudKey!==key)throw Error('別のGoogle Driveを参照する資料が含まれています。元のアカウントで接続してください。')}}
async function persistCopy(obj){checkConnected();ensureRefs(obj,binding);const body=new Blob([JSON.stringify({...obj,cloud:{binding,device,savedAt:new Date().toISOString()}})],{type:'application/json'});const candidates=await filesList("'"+esc(root.id)+"' in parents and name = '"+esc(copyName())+"' and "+marker('r3-copy'));if(candidates.some(x=>!safeChild(x,'r3-copy')))throw Error('既存の保存コピーが共有されています。上書きを中止しました。');const matches=candidates;if(matches.length>1)throw Error('この端末の保存コピーが複数あります。上書きを中止しました。');await writeFile(copyName(),body,'r3-copy',matches[0]||null)}
function schedule(){if(!active())return;cfg.dirty=true;dirtySerial++;remember();viewStatus('',true);if(window.plannerSync?.enabled()){window.plannerSync.localSaved();return}if(!paused&&matching()){clearTimeout(saveTimer);saveTimer=setTimeout(queueSave,2000)}}
function queueSave(){if(window.plannerSync?.enabled()){clearTimeout(saveTimer);saveTimer=null;window.plannerSync.resume();return cloudQueue}clearTimeout(saveTimer);saveTimer=null;if(!active()||!matching()||paused||!cfg.dirty)return;cloudQueue=cloudQueue.catch(()=>{}).then(async()=>{if(!active()||!matching()||paused||!cfg.dirty)return;const serial=dirtySerial;try{await flush();viewStatus('Google Driveに保存中…');const obj=plannerSnapshot();await persistCopy(obj);cfg.copyName=copyName();if(serial===dirtySerial)cfg.dirty=false;remember();viewStatus('Google Driveに保存しました。');if(cfg.dirty){clearTimeout(saveTimer);saveTimer=setTimeout(queueSave,1500)}}catch(e){cfg.dirty=true;remember();viewStatus('Google Drive未保存：'+e.message,true);notice('端末に保存しましたが、Google Driveへの保存に失敗しました。設定から再保存できます。',true)}});return cloudQueue}
async function exclusive(fn){if(busy)return;busy=true;paused=true;clearTimeout(saveTimer);saveTimer=null;viewStatus();try{await flush();await cloudQueue.catch(()=>{});await fn()}catch(e){viewStatus(e.message,true);notice(e.message,true);alert(e.message)}finally{paused=false;busy=false;viewStatus();if(active()&&cfg.dirty&&matching()){clearTimeout(saveTimer);saveTimer=setTimeout(queueSave,2500)}}}
async function migrateCloud(){if(active()){if(!matching())throw Error('以前の保存先のGoogle Driveに再接続してください。');lastStatus='すでにGoogle Drive優先保存です。';return}if(!connected()){$('cloudDetails').open=true;if(!$('msClientId').value)$('msClientId').value=clientId;throw Error('先にGoogle Drive接続を行ってください。')}if(!confirm('Google Driveを保存先に設定します。現在のメモ・筆跡・予定・写真・PDFを専用フォルダへ保存し、アップロード確認後は写真・PDFの端末内コピーを除きます。定期的に完全バックアップを保存してください。続行しますか？'))return;
 const obj=plannerSnapshot();ensureRefs(obj,binding);let done=0,total=Object.values(obj.days).reduce((n,d)=>n+d.attachments.filter(f=>f.storage!=='drive').length,0);
 for(const d of Object.values(obj.days)){for(let i=0;i<d.attachments.length;i++){const f=d.attachments[i];if(f.storage==='drive')continue;viewStatus('添付を移行中：'+(++done)+' / '+total);d.attachments[i]={...await upload(attachmentBlob(f),f.name,f.type,f.id),...(typeof f.description==='string'?{description:f.description}:{})}}}
 viewStatus('手帳データをGoogle Driveに保存中…');await persistCopy(obj);
 // Commit compact device cache only after remote copy succeeds.
 await enqueue([['localEvents',obj.localEvents],...Object.entries(obj.days).map(([s,d])=>['day:'+s,d])],true);
 days=obj.days;localEvents=obj.localEvents;cfg.mode='drive';cfg.binding=binding;cfg.copyName=copyName();cfg.dirty=false;remember();renderAll();lastStatus='Google Drive優先保存に変更しました。';notice('Google Driveへの保存を確認しました。端末内の添付データを軽量化しました。')
}
async function migrateLocal(){if(window.plannerSync?.enabled())throw Error('自動同期をオフにしてから保存先を変更してください。');if(!active()){lastStatus='すでに端末内保存です。';return}checkConnected();if(!confirm('Google Driveの写真・PDFをすべて端末にダウンロードします。空き容量を確認してください。Google Drive上のコピーは削除しません。続行しますか？'))return;const obj=plannerSnapshot();let done=0;for(const d of Object.values(obj.days))for(const f of d.attachments){if(f.storage!=='drive')continue;viewStatus('端末に読み込んでいます：'+(++done)+'件');const blob=await download(f);f.data=await readFile(blob);delete f.storage;delete f.cloudKey;delete f.itemId;delete f.size}
 await enqueue([['localEvents',obj.localEvents],...Object.entries(obj.days).map(([s,d])=>['day:'+s,d])],true);
 days=obj.days;localEvents=obj.localEvents;cfg.mode='local';cfg.dirty=false;cfg.binding='';remember();renderAll();lastStatus='端末内保存に変更しました。';notice('添付資料を端末内に保存しました。Google Driveのコピーは残っています。')
}
async function listCopies(){checkConnected();copyList=(await filesList("'"+esc(root.id)+"' in parents and ("+marker('r3-copy')+' or '+marker('r7-before')+')')).filter(x=>safeChild(x,'r3-copy')&&/^planner-[0-9a-f]{32}\.json$/i.test(x.name)||safeChild(x,'r7-before')&&/^planner-r7-before-[0-9a-f]{32}\.json$/i.test(x.name));copyList.sort((a,b)=>String(b.modifiedTime).localeCompare(String(a.modifiedTime)));const c=$('msCopies');c.replaceChildren();if(!copyList.length){c.append(el('div','empty','Google Driveに手帳の保存コピーはありません'));return}for(const item of copyList){const b=el('button','search-row');b.type='button';b.append(el('strong','',item.appProperties?.[MARKER]==='r7-before'?'R7 初回同期前の控え':item.name===copyName()?'この端末の保存コピー':'別の端末の保存コピー'),el('small','',new Date(item.modifiedTime).toLocaleString('ja-JP')+' ／ '+Math.round(Number(item.size)/1024)+' KB'));b.onclick=()=>exclusive(()=>restoreCopy(item));c.append(b)}}
async function restoreCopy(item){if(window.plannerSync?.enabled())throw Error('自動同期をオフにしてから読み込んでください。');if(!connected())throw Error('Google Driveに接続してください。');if(active()&&cfg.binding!==binding)throw Error('元のGoogle Driveに接続してください。');if(!confirm('このGoogle Driveの保存コピーに端末内データを置き換えます。現在の手帳を先にバックアップしておくことをおすすめします。Googleカレンダーは変更しません。続行しますか？'))return;
 const blob=await itemBlob(item.id,binding,Number(item.size),'application/json',item.appProperties?.[MARKER]==='r7-before'?'r7-before':'r3-copy');const obj=validateBackup(JSON.parse(await blob.text()));if(obj.cloud?.binding!==binding)throw Error('このGoogle Driveで保存したコピーではありません。');ensureRefs(obj,binding);
 // Existing local data is not replaced until cloud copy is confirmed.
 await persistCopy(obj);await enqueue([['localEvents',obj.localEvents],...Object.entries(obj.days).map(([s,d])=>['day:'+s,d])],true);days=obj.days;localEvents=obj.localEvents;cfg.mode='drive';cfg.binding=binding;cfg.copyName=copyName();cfg.dirty=false;remember();renderAll();$('msCopies').replaceChildren();lastStatus='Google Driveの手帳を読み込みました。';notice('Google Driveの手帳を読み込みました。現在の端末はGoogle Drive優先保存です。')
}
function disconnect(){access='';expiry=0;root=null;binding='';account='';lastStatus='接続解除しました。Google Drive上のファイルは削除していません。';viewStatus();window.plannerSync?.view()}
async function syncList(){
 checkConnected();if(!active())throw Error('Google Drive優先保存を選択してください。');
 const folder=await api(fileUrl(root.id));if(!safeFolder(folder))throw Error('専用フォルダを確認できません。同期を中止しました。');
 const rows=await filesList("'"+esc(root.id)+"' in parents and "+marker('r7-state'));
 if(rows.some(f=>!safeChild(f,'r7-state')||!/^planner-sync-[0-9a-f]{32}\.json$/.test(f.name)||!Number.isSafeInteger(Number(f.size))||Number(f.size)>32*1024*1024))throw Error('不正な同期ファイルがあります。同期を中止しました。');
 if(new Set(rows.map(f=>f.name)).size!==rows.length)throw Error('同期ファイルが重複しています。削除せずに確認してください。');return rows
}
async function syncRead(f,key){checkConnected();if(key!==binding)throw Error('Google Driveアカウントが変わりました。');const b=await itemBlob(f.id,key,Number(f.size),'application/json','r7-state');return JSON.parse(await b.text())}
async function syncWrite(packet,key){checkConnected();if(key!==binding||packet.binding!==binding||!/^[0-9a-f]{32}$/.test(packet.actor))throw Error('同期先が異なります。');const name='planner-sync-'+packet.actor+'.json',body=new Blob([JSON.stringify(packet)],{type:'application/json'});if(body.size>32*1024*1024)throw Error('同期データの上限32MBを超えました。端末のデータは保存されています。');const rows=await syncList(),existing=rows.find(f=>f.name===name);await writeFile(name,body,'r7-state',existing||null)}
async function syncBackup(obj,key){checkConnected();if(key!==binding)throw Error('同期先が異なります。');ensureRefs(obj,key);const body=new Blob([JSON.stringify({...obj,cloud:{binding,device,savedAt:new Date().toISOString()}})],{type:'application/json'});await writeFile('planner-r7-before-'+uid()+'.json',body,'r7-before')}
function syncAllowed(){return active()&&matching()&&!busy&&!paused&&!connecting}
function syncStatus(msg,dirty){if(dirty!==undefined){cfg.dirty=dirty;remember()}viewStatus(msg,!!dirty)}
function ready(){if(started)return;started=true;$('msClientId').value=cfg.clientId||clientId;$('useLocal').onclick=()=>exclusive(migrateLocal);$('useCloud').onclick=()=>exclusive(migrateCloud);$('msConnect').onclick=async()=>{try{await startAuth()}catch(e){notice(e.message,true);alert(e.message)}};$('msDisconnect').onclick=disconnect;$('msSave').onclick=()=>{if(window.plannerSync?.enabled()){window.plannerSync.run(true);return}if(!active())return;cfg.dirty=true;dirtySerial++;remember();queueSave()};$('msRestore').onclick=()=>exclusive(listCopies);$('settingsDialog').addEventListener('cancel',e=>{if(busy)e.preventDefault()});$('settingsDialog').querySelectorAll('[data-close]').forEach(x=>x.addEventListener('click',e=>{if(busy){e.preventDefault();e.stopImmediatePropagation()}},true));viewStatus();
 setInterval(()=>{if(active()&&cfg.dirty&&matching())queueSave();if(access&&Date.now()>=expiry){disconnect();viewStatus('接続期限が切れました。再接続してください。',true)}},60000)
}
window.plannerCloud={ready,localSaved:schedule,isActive:active,isConnected:matching,upload,download,syncAllowed,syncList,syncRead,syncWrite,syncBackup,syncStatus,syncBinding:()=>binding,syncDirty:()=>cfg.dirty};if(window.plannerReady)ready();
})();
