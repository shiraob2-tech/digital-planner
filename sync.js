'use strict';
(()=> {
 const PREF='digitalPlannerSyncR7';let pref={enabled:false,binding:''};try{Object.assign(pref,JSON.parse(localStorage.getItem(PREF)||'{}'))}catch{}
 const engine=window.plannerMerge,cloud=()=>window.plannerCloud;
 let started=false,running=false,timer=null,again=false,serial=0,message='',warn=false,nextTry=0,conflictSig='';
 const enabled=()=>pref.enabled===true;
 function remember(){localStorage.setItem(PREF,JSON.stringify(pref))}
 function allowed(){return enabled()&&cloud()?.syncAllowed()&&cloud().syncBinding()===pref.binding}
 function busyEditing(){const a=document.activeElement;return !!(appMutationCount||drawing||fingerScroll||$('eventDialog').open||$('previewDialog').open||$('itemDescDialog').open||$('todoDialog').open||$('todoOverviewDialog').open||$('searchDialog').open||(a?.closest?.('.workspace')&&['TEXTAREA','INPUT','SELECT'].includes(a.tagName)))}
 function say(s,w=false){message=s;warn=w;view()}
 function short(v,field){if(v===null)return '削除';if(field==='memo')return v||'（空欄）';if(field==='todos')return (v.done?'完了：':'未完了：')+v.text;if(field==='linked')return (v.title||'予定メモ')+'\n'+v.text;if(field==='event')return v.summary+'\n'+(v.start.date||v.start.dateTime)+' ～ '+(v.end.date||v.end.dateTime)+(v.location?'\n場所：'+v.location:'')+(v.description?'\n説明：'+v.description:'');if(field==='strokes')return '筆跡（'+v.points.length+'点）';return (v.name||v.title||v.url||'記録')+(v.description?'\n説明：'+v.description:'')}
 function conflictList(){
  const list=$('syncConflicts');if(!list)return;
  const conflicts=engine.conflicts(r7State),sig=JSON.stringify([enabled(),allowed(),running,conflicts]);if(sig===conflictSig)return;conflictSig=sig;list.replaceChildren();if(!conflicts.length)return;
  list.append(el('p','sync-warning','同じ記録の変更が '+conflicts.length+' 件競合しています。両方を保持しています。採用する内容を選んでください。'));
  for(const [key,rows] of conflicts){
   const p=JSON.parse(key),field=p[0]==='event'?'event':p[2],title=({event:'手帳の予定',memo:'メモ・日記',strokes:'筆跡',attachments:'写真・資料',links:'Webリンク',linked:'予定メモ',todos:'ToDo'})[field];
   const card=el('div','sync-conflict');card.append(el('strong','',(p[0]==='event'?'':p[1]+'　')+title));
   const signature=engine.canonical(rows);
   for(const [i,g] of engine.groups(rows).entries()){const val=g[0].value;const section=el('div','sync-choice');section.append(el('small','',(i===0?'現在表示中':'別の変更')+' ／ '+new Date(g[0].at).toLocaleString('ja-JP')),el('pre','',short(val,field)));
    const btn=el('button','button small outline','この内容を採用');btn.type='button';btn.disabled=!allowed()||running;btn.onclick=()=>{if(confirm('この内容を採用しますか？ 他の候補は同期上では解決済みになります。'))run(true,{key,signature,value:val})};section.append(btn);card.append(section)
   }list.append(card)
  }
 }
 function view(){
  if(!started)return;const check=$('syncEnabled'),status=$('syncStatus'),button=$('syncNow');check.checked=enabled();check.disabled=running||(!enabled()&&(!cloud()?.syncAllowed()||!cloud()?.isActive()));button.disabled=!allowed()||running;
  const pending=r7State?.pending||cloud()?.syncDirty();
  const last=r7State?.lastSync?'最終同期：'+new Date(r7State.lastSync).toLocaleString('ja-JP'):'最終同期：未実施';
  const state=!enabled()?'自動同期オフ':running?'同期中…':!allowed()?'自動同期オン・Google Drive再接続待ち':pending?'未同期の変更あり':'自動同期オン';
  status.textContent=[state,last,message].filter(Boolean).join('\n');status.classList.toggle('cloud-status-warn',warn||enabled()&&(!allowed()||!!pending));
  const mini=$('syncMini');mini.hidden=!enabled();mini.textContent=running?'同期中…':!allowed()?'同期：再接続待ち':engine.conflicts(r7State).length?'同期：競合あり':pending?'同期：未同期':'同期：'+(r7State?.lastSync?'保存済み':'準備中');mini.onclick=()=>{openSettings();$('syncSection').scrollIntoView({block:'start'})};
  // Prevent account change, destructive restore and migration during an active run.
  if(enabled()){$('useLocal').disabled=true;$('msRestore').disabled=true;$('restore').disabled=true}
  if(running)for(const id of ['msConnect','msDisconnect','useCloud','backup','lightBackup','msSave'])$(id).disabled=true;
  conflictList()
 }
 function schedule(ms=2500){clearTimeout(timer);timer=null;if(!allowed())return;timer=setTimeout(()=>run(false),ms)}
 function localSaved(){serial++;again=true;nextTry=0;schedule();view()}
 function resume(){if(!started||!enabled())return;view();if(allowed()&&!running&&Date.now()>=nextTry)schedule(1100)}
 function validateCompact(obj,key){validateBackup(obj);for(const d of Object.values(obj.days))for(const f of d.attachments)if(f.storage!=='drive'||f.cloudKey!==key||f.data!==undefined)throw Error('端末内の添付または異なるGoogle Driveの資料があります。先にGoogle Drive優先保存に移行してください。')}
 function setLock(value){
  syncApplying=value;const w=document.querySelector('.workspace'),top=document.querySelector('.top');
  if(w)w.inert=value;if(top)top.inert=value;
  document.body.classList.toggle('sync-apply-lock',value)
 }
 async function perform(resolution){
  const c=cloud(),key=pref.binding;
  if(!allowed())throw Error('Google Driveに再接続してください。');
  if(!db||saveFailed)throw Error('端末保存を確認できないため同期を中止しました。バックアップを保存してください。');
  if(busyEditing())throw Error('編集中です。入力を終えると同期します。');
  const rows=await c.syncList(),remote=[];for(const file of rows){if(!allowed())throw Error('同期先が変わりました。');const actor=file.name.slice('planner-sync-'.length,-5),p=await c.syncRead(file,key);remote.push(engine.checkPacket(p,key,actor))}
  // A first run always saves a separate immutable recovery copy before any merge.
  const initial=!r7State||r7State.binding!==key;
  if(initial){await flush();const original=plannerSnapshot();validateCompact(original,key);await c.syncBackup(original,key)}
  if(!allowed()||busyEditing()||saveFailed)throw Error('編集中または接続が切れました。次回同期します。');
  let state,commitSerial,changed=false;
  setLock(true);
  try{
   await flush();if(saveFailed||appMutationCount||drawing||!allowed())throw Error('端末保存または接続を確認できません。同期を中止しました。');
   const current=plannerSnapshot();validateCompact(current,key);
   state=initial?engine.empty(key,uid()):snapshot(engine.checkPacket(r7State,key));
   let joined={};for(const p of remote)joined=engine.merge(joined,p.cells);
   if(!initial&&engine.maxActor(joined,state.actor)>state.seq)throw Error('別の画面から同期された変更があります。この画面を閉じて開き直してください。');
   state.seq=Math.max(state.seq,engine.maxActor(joined,state.actor));
   const previous=engine.canonical(state.cells);engine.capture(state,current);state.cells=engine.merge(state.cells,joined);
   if(resolution)engine.resolve(state,resolution.key,resolution.signature,resolution.value);
   changed=previous!==engine.canonical(state.cells)||initial;
   const data=engine.materialize(state.cells);validateCompact(data,key);engine.checkPacket(state,key);
   const body=new Blob([JSON.stringify(engine.packet(state))]);if(body.size>engine.LIMIT)throw Error('同期データの上限32MBを超えました。端末のデータは変更していません。');
   // Only write replica metadata and the merged planner in a single transaction.
   // Empty days are dispensable; the calendar and Drive thumbnail caches are separate.
   commitSerial=serial;
   if(changed||state.pending||!r7State){
    await txWrite([['localEvents',data.localEvents],...Object.entries(data.days).map(([s,d])=>['day:'+s,d]),['r7Sync',state]],true);
    // Keep editable objects separate from the last observed replica values.
    r7State=state;days=snapshot(data.days);localEvents=snapshot(data.localEvents);if(changed)renderAll()
   }else r7State=state;
  }finally{setLock(false)}
  if(state.pending){if(!allowed())throw Error('Google Driveへの接続が切れました。端末に変更を保存しています。');await c.syncWrite(engine.packet(state),key)}
  const done={...state,pending:false,lastSync:Date.now()};await txWrite([['r7Sync',done]]);r7State=done;
  const dirty=serial!==commitSerial;again=dirty;c.syncStatus('端末間同期完了',dirty);say('端末間の同期が完了しました。'+(engine.conflicts(done).length?' 未解決の競合があります。':''));if(dirty)schedule()
 }
 async function run(manual=false,resolution=null){
  if(document.hidden&&!manual)return;
  if(running){again=true;return}if(!allowed()){if(manual)say('先にGoogle Drive優先保存・接続を確認してください。',true);return}
  if(busyEditing()){again=true;say('入力・描画中です。操作を終えると同期します。');if(!document.hidden)schedule(6000);return}
  clearTimeout(timer);timer=null;running=true;again=false;say('同期中…');
  try{
   // Web Locks serializes attempts from multiple open pages if supported.
   if(navigator.locks?.request)await navigator.locks.request('digital-planner-r7-sync',{ifAvailable:true},async lock=>{if(!lock)throw Error('別の画面で同期中です。この画面は閉じてください。');await perform(resolution)});
   else await perform(resolution)
  }catch(e){nextTry=Date.now()+60000;again=true;say('同期保留：'+e.message,true);cloud().syncStatus('自動同期保留：'+e.message,true);if(manual)notice('自動同期：'+e.message,true)}
  finally{running=false;cloud().syncStatus('',undefined);view();if(again&&allowed()&&!document.hidden)schedule(Math.max(3000,nextTry-Date.now()))}
 }
 async function toggle(on){
  if(running)return;
  if(on){if(!cloud()?.syncAllowed()||!cloud().isActive()){say('先にGoogle Driveを保存先に設定して接続してください。',true);return}
   if(!confirm('端末間自動同期を開始します。同じGoogleアカウント・OAuthクライアントIDで接続したR10端末の記録を統合します。各端末の完全バックアップは保存しましたか？ 初回は同期前の軽量コピーもDriveに残します。')){view();return}
   pref={enabled:true,binding:cloud().syncBinding()};remember();view();run(true)
  }else{
   if(!confirm('この端末の自動同期を停止します。端末の記録やGoogle Drive上の同期データは消去しません。')){view();return}
   pref.enabled=false;remember();clearTimeout(timer);timer=null;message='';cloud().syncStatus('この端末の自動同期を停止しました。',undefined);view()
  }
 }
 function ready(){if(started)return;started=true;$('syncEnabled').onchange=()=>toggle($('syncEnabled').checked);$('syncNow').onclick=()=>run(true);$('syncMini').onclick=()=>{openSettings();$('syncSection').scrollIntoView({block:'start'})};view();if(allowed())schedule(1000);setInterval(()=>{if(allowed()&&!document.hidden)run(false)},300000)}
 window.plannerSync={enabled,ready,view,run,resume,localSaved};if(window.plannerReady)ready();
})();
