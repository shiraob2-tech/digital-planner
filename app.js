'use strict';
const $=id=>document.getElementById(id);
const el=(tag,cls,txt)=>{const x=document.createElement(tag);if(cls)x.className=cls;if(txt!==undefined)x.textContent=txt;return x};
const todayKey=()=>key(new Date());
const key=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const date=s=>{const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d,12)};
const add=(s,n)=>{let d=date(s);d.setDate(d.getDate()+n);return key(d)};
const shiftMonth=(s,n)=>{let d=date(s),day=d.getDate();d.setDate(1);d.setMonth(d.getMonth()+n);d.setDate(Math.min(day,new Date(d.getFullYear(),d.getMonth()+1,0).getDate()));return key(d)};
const weekday=s=>'日月火水木金土'[date(s).getDay()];
const jp=s=>{const d=date(s);return `${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日`};
const uid=()=>crypto.randomUUID?crypto.randomUUID().replaceAll('-',''):Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
const tz=Intl.DateTimeFormat().resolvedOptions().timeZone;
const midnight=s=>new Date(s+'T00:00:00').toISOString();
const localTime=s=>{const d=new Date(s);return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')};
const localDate=s=>key(new Date(s));
const asISO=(d,t)=>new Date(d+'T'+t+':00').toISOString();
const initialDay=()=>({memo:'',strokes:[],attachments:[],links:[],linked:[],todos:[]});
let selected=todayKey(),view='month',days={},localEvents=[],googleEvents=[],db,token='',expires=0,fetchSequence=0,fetchedRange='',googleBusy=false,edit=null,pendingCreateId='',tool='pen',drawing=null,resizeObserver,saveQueue=Promise.resolve(),saveFailed=false,writeCount=0;
let r7State=null,appMutationCount=0,syncApplying=false;
let clientId=localStorage.getItem('digitalPlannerClientId')||'';
let memoTimers=new Map(),gisPromise=null;
const API='https://www.googleapis.com/calendar/v3/calendars/primary/events';
const notice=(msg,warn=false)=>{const n=$('notice');n.textContent=msg;n.hidden=!msg;n.className=warn?'warn':''};
const status=msg=>{$('saveState').textContent=msg};
function hasNotes(d){return !!(d&&(d.memo?.trim()||d.strokes?.length||d.attachments?.length||d.links?.length||d.linked?.length||d.todos?.length))}
function getDay(s=selected){return days[s]||(days[s]=initialDay())}
function openDB(){return new Promise((resolve,reject)=>{const req=indexedDB.open('digital-planner-r1',1);req.onupgradeneeded=()=>req.result.createObjectStore('data');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})}
function txWrite(items,replace=false){return new Promise((resolve,reject)=>{let tx=db.transaction('data','readwrite'),st=tx.objectStore('data');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('保存中断'));if(replace)st.clear();for(const [k,v] of items)st.put(v,k)})}
function loadAll(){return new Promise((resolve,reject)=>{const tx=db.transaction('data','readonly');const req=tx.objectStore('data').openCursor();req.onsuccess=()=>{const c=req.result;if(!c){resolve();return}if(c.key==='r7Sync')r7State=c.value;else if(c.key==='localEvents')localEvents=c.value;else if(/^day:\d{4}-\d{2}-\d{2}$/.test(c.key))days[c.key.slice(4)]=c.value;c.continue()};req.onerror=()=>reject(req.error)})}
function enqueue(items,replace=false){if(!db){notice('端末に保存できません。設定からバックアップを保存してください。',true);return Promise.reject(new Error('保存領域が利用できません'))}writeCount++;status('保存中…');const p=saveQueue.catch(()=>{}).then(()=>txWrite(items,replace)).then(()=>{if(replace)r7State=null});saveQueue=p.then(()=>{writeCount--;if(!writeCount&&!saveFailed)status('端末に保存済み');window.plannerCloud?.localSaved()},err=>{writeCount--;saveFailed=true;status('保存エラー');notice('端末への保存に失敗しました。バックアップを保存してください。 '+err.message,true)});return p}
function snapshot(v){return structuredClone(v)}
function saveDay(s=selected){const t=memoTimers.get(s);if(t){clearTimeout(t);memoTimers.delete(s)}return enqueue([['day:'+s,snapshot(getDay(s))]])}
function saveEvents(){return enqueue([['localEvents',snapshot(localEvents)]])}
function autosave(s){const t=memoTimers.get(s);if(t)clearTimeout(t);status('保存中…');memoTimers.set(s,setTimeout(()=>{saveDay(s).catch(()=>{})},300))}
function flush(){for(const k of [...memoTimers.keys()])saveDay(k).catch(()=>{});return saveQueue}
function renderDate(){const dt=date(selected);$('dayNumber').textContent=dt.getDate();$('journalDate').textContent=jp(selected);$('journalWeek').textContent=weekday(selected)+'曜日';$('agendaTitle').textContent=(dt.getMonth()+1)+'月'+dt.getDate()+'日（'+weekday(selected)+'）の予定';$('monthTitle').textContent=view==='day'?(dt.getMonth()+1)+'月'+dt.getDate()+'日':dt.getFullYear()+'年 '+(dt.getMonth()+1)+'月'}
function weekStart(s){return add(s,-date(s).getDay())}
function range(){if(view==='day')return [selected,add(selected,1)];if(view==='week'){const a=weekStart(selected);return [a,add(a,7)]}const d=date(selected);d.setDate(1);const a=weekStart(key(d));return [a,add(a,42)]}
// R5: only the fields used by the planner are cached on this browser.
const GOOGLE_CACHE_KEY='digitalPlannerCalendarCacheR5';
const GOOGLE_CACHE_MONTHS=12,GOOGLE_CACHE_BYTES=2*1024*1024;
let googleCache={},googleCacheSaved=true;
const monthKey=s=>s.slice(0,7);
const monthStart=m=>m+'-01';
const nextMonth=m=>monthKey(shiftMonth(monthStart(m),1));
function syncRange(){const m=monthStart(monthKey(selected));return [shiftMonth(m,-1),shiftMonth(m,2)]}
function compactGoogle(e){if(!e||typeof e.id!=='string'||!e.start||!e.end||e.status==='cancelled')return null;const stamp=x=>x.date?{date:x.date}:{dateTime:x.dateTime,...(x.timeZone?{timeZone:x.timeZone}:{})};const start=stamp(e.start),end=stamp(e.end);if(start.date?(!validDate(start.date)||!validDate(end.date)):(!Number.isFinite(Date.parse(start.dateTime))||!Number.isFinite(Date.parse(end.dateTime))))return null;return {id:e.id,summary:e.summary||'',location:e.location||'',description:typeof e.description==='string'?e.description:'',start,end,...(e.etag?{etag:e.etag}:{})}}
function monthOverlap(e,m){const a=monthStart(m),b=monthStart(nextMonth(m));return e.start.date?e.start.date<b&&e.end.date>a:Date.parse(e.start.dateTime)<Date.parse(midnight(b))&&Date.parse(e.end.dateTime)>Date.parse(midnight(a))}
function rebuildGoogleEvents(){const map=new Map();for(const bucket of Object.values(googleCache).sort((a,b)=>a.at-b.at))for(const e of bucket.events)map.set(e.id,e);googleEvents=[...map.values()]}
function loadGoogleCache(){try{const raw=localStorage.getItem(GOOGLE_CACHE_KEY);if(!raw||raw.length*2>GOOGLE_CACHE_BYTES)return;const data=JSON.parse(raw);if(data.version!==1||data.clientId!==clientId||!data.months||typeof data.months!=='object')return;const clean={};for(const [m,b] of Object.entries(data.months)){if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)||!b||!Number.isFinite(b.at)||!Array.isArray(b.events))continue;clean[m]={at:b.at,events:b.events.map(compactGoogle).filter(e=>e&&monthOverlap(e,m))}}googleCache=clean;rebuildGoogleEvents()}catch{googleCache={};googleEvents=[];googleCacheSaved=false}}
function persistGoogleCache(){const order=Object.keys(googleCache).sort((a,b)=>googleCache[a].at-googleCache[b].at||a.localeCompare(b));while(order.length>GOOGLE_CACHE_MONTHS)delete googleCache[order.shift()];let raw=JSON.stringify({version:1,clientId,months:googleCache});while(raw.length*2>GOOGLE_CACHE_BYTES&&order.length>1){delete googleCache[order.shift()];raw=JSON.stringify({version:1,clientId,months:googleCache})}rebuildGoogleEvents();try{if(raw.length*2>GOOGLE_CACHE_BYTES)throw Error('予定の保存上限');localStorage.setItem(GOOGLE_CACHE_KEY,raw);googleCacheSaved=true}catch{googleCacheSaved=false;try{localStorage.removeItem(GOOGLE_CACHE_KEY)}catch{}}}
function clearGoogleCache(){googleCache={};googleEvents=[];googleCacheSaved=true;try{localStorage.removeItem(GOOGLE_CACHE_KEY)}catch{googleCacheSaved=false}}
function replaceGoogleRange(a,b,items){const clean=items.map(compactGoogle).filter(Boolean),ids=new Set(clean.map(e=>e.id)),at=Date.now();
// Replace old versions, including events spanning the edges of the retrieved period.
const overlaps=e=>e.start.date?e.start.date<b&&e.end.date>a:Date.parse(e.start.dateTime)<Date.parse(midnight(b))&&Date.parse(e.end.dateTime)>Date.parse(midnight(a));
for(const [m,bucket] of Object.entries(googleCache)){bucket.events=bucket.events.filter(e=>!ids.has(e.id)&&!overlaps(e));bucket.events.push(...clean.filter(e=>monthOverlap(e,m)))}
// A failed or incomplete API request never reaches this function.
for(let m=monthKey(a);m<monthKey(b);m=nextMonth(m))googleCache[m]={at,events:clean.filter(e=>monthOverlap(e,m))};
persistGoogleCache();connectState()}
function applyGoogleMutation(id,event){fetchSequence++;fetchedRange='';$('refresh').textContent='↻ 同期';const e=compactGoogle(event);for(const [m,b] of Object.entries(googleCache)){b.events=b.events.filter(x=>x.id!==id);if(e&&monthOverlap(e,m))b.events.push(e)}
// Keep new or moved events visible even if the destination month was not yet fetched.
// An unknown month is not marked fully synchronized; the subsequent refresh fetches it.
persistGoogleCache();if(e&&!googleEvents.some(x=>x.id===e.id))googleEvents.push(e);connectState()}
function googleConnected(){return !!token&&Date.now()<expires}
function googleCacheStatus(){const active=googleConnected(),bucket=googleCache[monthKey(selected)],n=$('googleCacheStatus');if(!n)return;const label=bucket?'最終同期：'+new Date(bucket.at).toLocaleString('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'この月のGoogle予定は未取得';n.textContent=(active?'Google接続中':bucket?'Google未接続・保存済みの予定を表示':'Google未接続')+' ｜ '+label+(!googleCacheSaved?' ｜ 端末への保存に失敗しています':'');n.classList.toggle('cached',!active)}
function eventDate(e){return e.start.date||localDate(e.start.dateTime)}
function eventEnd(e){return e.end.date||localDate(e.end.dateTime)}
function eventInDate(e,s){if(!e.start||!e.end)return false;if(e.start.date)return e.start.date<=s&&s<e.end.date;return new Date(e.start.dateTime)<new Date(midnight(add(s,1)))&&new Date(e.end.dateTime)>new Date(midnight(s))}
function eventsOn(s){return [...localEvents.map(e=>({...e,source:'local'})),...googleEvents.map(e=>({...e,source:'google'}))].filter(e=>e.status!=='cancelled'&&eventInDate(e,s)).sort((a,b)=>{const aa=a.start.date?'0':a.start.dateTime,bb=b.start.date?'0':b.start.dateTime;return aa.localeCompare(bb)})}
const titleOf=e=>e.summary||'（無題の予定）';
function eventTime(e,s){if(e.start.date)return '終日';let a=eventDate(e)===s?localTime(e.start.dateTime):'前日～';let b=eventEnd(e)===s?localTime(e.end.dateTime):'～翌日';return a+' – '+b}
function renderCalendar(){const c=$('calendar');c.replaceChildren();renderDate();googleCacheStatus();if(view==='day'){c.append(el('div','day-summary',jp(selected)+'（'+weekday(selected)+'）'));return}const [a,b]=range(),g=el('div','cal-grid'+(view==='week'?' week-grid':''));'日月火水木金土'.split('').forEach((w,i)=>g.append(el('div','weekday'+(i===0?' sun':i===6?' sat':''),w)));
for(let s=a;s<b;s=add(s,1)){const d=date(s);const cell=el('button','cell'+(s===selected?' selected':'')+(s===todayKey()?' current':'')+(d.getDay()===0?' sun':d.getDay()===6?' sat':'')+(d.getMonth()!==date(selected).getMonth()?' out':''));cell.type='button';cell.setAttribute('aria-label',jp(s)+' '+eventsOn(s).length+'件');cell.setAttribute('aria-pressed',String(s===selected));const head=el('div','date-top');head.append(el('span','num',String(d.getDate())));if(hasNotes(days[s]))head.append(el('span','note-dot'));cell.append(head);const ev=eventsOn(s),limit=view==='week'?8:2;for(const e of ev.slice(0,limit)){cell.append(el('span','chip'+(e.source==='google'?' google':''),(e.start.date?'':localTime(e.start.dateTime)+' ')+titleOf(e)))}if(ev.length>limit)cell.append(el('span','extra','ほか '+(ev.length-limit)+'件'));cell.onclick=()=>select(s);g.append(cell)}c.append(g)}
// Google Calendar descriptions may contain HTML. Read it only inside an inert template;
 // never insert markup from Google in the visible document. Preserve the raw value on the server
 // unless the user actually edits the description.
function googleDescriptionText(raw){
 const text=typeof raw==='string'?raw.replace(/\r\n?/g,'\n'):'';
 if(!/<\/?[a-z][^>]*>|<!--|&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(text))return text;
 const temp=document.createElement('template');if(!temp.content)return text;temp.innerHTML=text;
 const block=new Set(['P','DIV','LI','UL','OL','H1','H2','H3','H4','H5','H6','BLOCKQUOTE','PRE','TR','TABLE','SECTION','ARTICLE']);
 let out='';function newline(){if(out&&!out.endsWith('\n'))out+='\n'}
 function walk(node){if(node.nodeType===3){out+=node.nodeValue||'';return}if(node.nodeType!==1&&node.nodeType!==11)return;const tag=node.tagName;if(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT'].includes(tag))return;if(tag==='BR'){out+='\n';return}if(block.has(tag))newline();for(const child of node.childNodes)walk(child);if(block.has(tag))newline()}
 walk(temp.content);return out.replace(/\r\n?/g,'\n')
}
function eventDescriptionText(e){return e?.source==='google'?googleDescriptionText(e.description):typeof e?.description==='string'?e.description.replace(/\r\n?/g,'\n'):''}
function googleDescriptionValue(text){return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br>')}
function sameEventTime(a,b){return a.date?a.date===b.date:!!b.dateTime&&Date.parse(a.dateTime)===Date.parse(b.dateTime)}
function googleEventPatch(old,payload){
 const patch={};if(titleOf(old)!==payload.summary)patch.summary=payload.summary;
 if((old.location||'')!==payload.location)patch.location=payload.location;
 if(googleDescriptionText(old.description)!==payload.description)patch.description=googleDescriptionValue(payload.description);
 if(!sameEventTime(old.start,payload.start))patch.start=payload.start;if(!sameEventTime(old.end,payload.end))patch.end=payload.end;return patch
}
function renderAgenda(){const n=$('agenda'),ev=eventsOn(selected);$('agendaCount').textContent=ev.length+'件';n.replaceChildren();if(!ev.length){n.append(el('div','empty',googleConnected()||googleCache[monthKey(selected)]?'表示中の予定はありません':'手帳の予定はありません。この月のGoogle予定は接続して取得してください。'));return}for(const e of ev){const b=el('button','agenda-item'+(e.source==='google'?' google':''));b.type='button';const t=el('div','agenda-time',eventTime(e,selected));const body=el('div','agenda-content');body.append(el('strong','',titleOf(e)));body.append(el('small','',(e.source==='google'?(googleConnected()?'Googleカレンダー':'Googleカレンダー（保存済み）'):'手帳内のみ')));if(e.location)body.append(el('small','agenda-location','場所：'+e.location));const description=eventDescriptionText(e);if(description)body.append(el('small','agenda-description','説明：'+description.slice(0,240)+(description.length>240?'…':'')));b.append(t,body,el('span','chev','›'));b.onclick=()=>openEvent(e);n.append(b)}}
function renderAll(){renderCalendar();renderAgenda();renderJournal()}
function select(s){if(!validDate(s))return;if(drawing)finishInk();flush();selected=s;renderAll();refreshIfNeeded()}
function validDate(s){return typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(date(s).valueOf())&&key(date(s))===s}
function refreshIfNeeded(){if(googleConnected()&&fetchedRange!==syncRange().join('/'))refreshGoogle()}
function linkedEntry(e){for(const [s,d] of Object.entries(days)){const n=d.linked?.find(x=>x.source===e.source&&x.eventId===e.id);if(n)return {s,n}}return null}
function renderJournal(){const d=getDay();$('memo').value=d.memo;renderTodos();renderLinked();renderAttachments();renderLinks();drawCanvas()}
function renderLinked(){const wrap=$('linkedNotes');wrap.replaceChildren();for(const n of getDay().linked){const box=el('div','linked-note');const label=el('strong','',n.title);const tx=el('textarea');tx.rows=2;tx.value=n.text||'';tx.placeholder='予定に関連する手帳メモ';const s=selected;tx.addEventListener('input',()=>{n.text=tx.value;autosave(s)});tx.addEventListener('change',()=>saveDay(s).catch(()=>{}));const print=el('p','print-memo',n.text||'');tx.addEventListener('input',()=>print.textContent=tx.value);const del=el('button','button small danger','メモを削除');del.type='button';del.onclick=()=>{if(confirm('手帳の関連メモだけを削除します。Google予定は削除しません。')){getDay(s).linked=getDay(s).linked.filter(x=>x.id!==n.id);saveDay(s).catch(()=>{});renderLinked();renderCalendar()}};box.append(el('small','','予定関連メモ（手帳内のみ）'),label,tx,print,del);wrap.append(box)}}
// R10: a task belongs to its calendar day and is synced as an independent record.
const TODO_LIMIT=500;
let todoTarget=null,todoBusy=false;
function todoItems(s=selected){return days[s]?.todos||[]}
function sortTodos(list){return [...list].sort((a,b)=>Number(a.done)-Number(b.done)||a.createdAt-b.createdAt||a.id.localeCompare(b.id))}
function incompleteTodos(){return Object.keys(days).sort().flatMap(s=>sortTodos(todoItems(s)).filter(t=>!t.done).map(t=>({date:s,task:t})))}
function renderTodos(){
 const wrap=$('todoList'),list=sortTodos(todoItems()),s=selected,done=list.filter(t=>t.done).length;
 $('todoCount').textContent=list.length?'完了 '+done+' / '+list.length+'件 ・ 未完了 '+(list.length-done)+'件':'まだタスクはありません';
 $('todoOverview').textContent='未完了一覧（'+incompleteTodos().length+'）';
 wrap.replaceChildren();
 for(const t of list){
  const row=el('div','todo-item'+(t.done?' todo-done':'')),label=el('label','todo-check'),check=el('input'),text=el('span','todo-text',t.text);
  check.type='checkbox';check.checked=t.done;check.disabled=todoBusy;check.setAttribute('aria-label',t.text+'の完了');check.onchange=()=>toggleTodo(s,t.id,check.checked);
  label.append(check,text);
  const print=el('span','todo-print-status',t.done?'☑':'☐');
  const actions=el('div','todo-actions'),edit=el('button','button small','編集'),del=el('button','button small danger','削除');
  edit.type=del.type='button';edit.disabled=del.disabled=todoBusy;edit.setAttribute('aria-label',t.text+'を編集');del.setAttribute('aria-label',t.text+'を削除');
  edit.onclick=()=>openTodo(s,t.id);del.onclick=()=>deleteTodo(s,t.id);
  actions.append(edit,del);row.append(print,label,actions);wrap.append(row)
 }
 $('todoAdd').disabled=todoBusy;
}
function renderTodoOverview(){
 const wrap=$('todoOverviewList'),items=incompleteTodos(),today=todayKey();wrap.replaceChildren();
 $('todoOverviewCount').textContent=items.length?items.length+'件 ・ 今日より前の未完了 '+items.filter(x=>x.date<today).length+'件':'未完了のタスクはありません。';
 let last='';
 for(const {date:s,task:t} of items){
  if(last!==s){const head=el('div','todo-overview-date',jp(s)+'（'+weekday(s)+'）'+(s<today?' ・ 過去の未完了':s===today?' ・ 今日':''));wrap.append(head);last=s}
  const row=el('button','todo-overview-row');row.type='button';row.append(el('span','todo-overview-text',t.text),el('span','chev','›'));row.onclick=()=>{$('todoOverviewDialog').close();select(s);jumpJournal('todoSection')};wrap.append(row)
 }
}
function openTodo(s=selected,id=null){
 if(todoBusy||syncApplying)return;const t=id?todoItems(s).find(t=>t.id===id):null;if(id&&!t)return;
 todoTarget={date:s,id};$('todoTitle').textContent=t?'タスクを編集':'タスクを追加';$('todoDate').textContent=jp(s)+'（'+weekday(s)+'）';
 $('todoText').value=t?.text||'';$('todoError').textContent='';$('todoSave').disabled=false;$('todoDialog').showModal()
}
function setTodoBusy(b){todoBusy=b;$('todoSave').disabled=b;$('todoText').disabled=b;$('todoAdd').disabled=b;for(const x of $('todoDialog').querySelectorAll('[data-close]'))x.disabled=b;for(const x of $('todoList').querySelectorAll('button,input'))x.disabled=b}
async function commitTodos(s,next){
 if(todoBusy||syncApplying)throw Error('別の保存処理中です。もう一度お試しください。');
 const d=getDay(s),before=d.todos;setTodoBusy(true);d.todos=next;
 try{await saveDay(s)}
 catch(e){if(before===undefined)delete d.todos;else d.todos=before;throw e}
 finally{setTodoBusy(false);renderTodos();renderCalendar()}
}
async function saveTodoImpl(){
 const target=todoTarget;if(!target||todoBusy)return;const error=$('todoError'),value=$('todoText').value.trim();error.textContent='';
 if(!value||value.length>TODO_LIMIT){error.textContent='タスクの内容を1〜500文字で入力してください。';return}
 const list=todoItems(target.date),old=target.id?list.find(t=>t.id===target.id):null;
 if(target.id&&!old){error.textContent='タスクが見つかりません。いったん閉じてください。';return}
 const next=old?list.map(t=>t.id===old.id?{...t,text:value}:t):[...list,{id:uid(),text:value,done:false,createdAt:Date.now()}];
 try{await commitTodos(target.date,next);$('todoDialog').close();notice('タスクを保存しました。')}
 catch(e){error.textContent='タスクを保存できませんでした：'+e.message}
}
function saveTodo(e){e?.preventDefault();return runMutation(saveTodoImpl,[])}
async function toggleTodoImpl(s,id,done){
 const list=todoItems(s);if(!list.some(t=>t.id===id)||todoBusy){renderTodos();return}
 try{await commitTodos(s,list.map(t=>t.id===id?{...t,done:!!done}:t))}
 catch(e){notice('完了状態を保存できませんでした：'+e.message,true)}
}
function toggleTodo(...a){return runMutation(toggleTodoImpl,a)}
async function deleteTodoImpl(s,id){
 const list=todoItems(s);if(todoBusy||!list.some(t=>t.id===id)||!confirm('このタスクを削除しますか？'))return;
 try{await commitTodos(s,list.filter(t=>t.id!==id));notice('タスクを削除しました。')}
 catch(e){notice('タスクを削除できませんでした：'+e.message,true)}
}
function deleteTodo(...a){return runMutation(deleteTodoImpl,a)}
// R9: descriptions are part of the existing attachment/link records, not separate files.
const ITEM_DESCRIPTION_LIMIT=10000;
let itemDescriptionTarget=null;
function itemDescriptionText(item){return typeof item?.description==='string'?item.description:''}
function descriptionBlock(item,kind,s){
 const wrap=el('div','item-description-block'),value=itemDescriptionText(item);
 if(value)wrap.append(el('p','item-description',value));
 const b=el('button','button small outline item-desc-btn',value?'説明を編集':'＋ 説明を追加');b.type='button';b.setAttribute('aria-label',(item.name||item.title||item.url)+'の説明を'+(value?'編集':'追加'));b.onclick=()=>openItemDescription(kind,item.id,s);wrap.append(b);return wrap
}
function openItemDescription(kind,id,s=selected){
 if(syncApplying||!['attachments','links'].includes(kind))return;const item=getDay(s)[kind].find(x=>x.id===id);if(!item)return;
 itemDescriptionTarget={kind,id,date:s};$('itemDescTitle').textContent=kind==='attachments'?(item.type?.startsWith('image/')?'写真の説明':'資料の説明'):'Webリンクの説明';
 $('itemDescName').textContent=item.name||item.title||item.url||'';$('itemDescText').value=itemDescriptionText(item);$('itemDescError').textContent='';$('itemDescSave').disabled=false;$('itemDescDialog').showModal()
}
function descriptionBusy(b){$('itemDescSave').disabled=b;for(const x of $('itemDescDialog').querySelectorAll('[data-close]'))x.disabled=b}
async function saveItemDescriptionImpl(){
 const target=itemDescriptionTarget;if(!target)return;const d=getDay(target.date),list=d[target.kind],i=list.findIndex(x=>x.id===target.id),error=$('itemDescError');error.textContent='';
 if(i<0){error.textContent='対象の記録が見つかりません。いったん閉じてください。';return}
 const value=$('itemDescText').value.replace(/\r\n?/g,'\n');if(value.length>ITEM_DESCRIPTION_LIMIT){error.textContent='説明は10,000文字以内で入力してください。';return}
 const old=list[i];if(value===itemDescriptionText(old)){$('itemDescDialog').close();return}
 const next={...old};if(value.trim())next.description=value;else delete next.description;
 descriptionBusy(true);list[i]=next;
 try{await saveDay(target.date);$('itemDescDialog').close();if(selected===target.date){if(target.kind==='attachments')renderAttachments();else renderLinks()}renderCalendar();notice('説明を保存しました。')}
 catch(e){if(list[i]===next)list[i]=old;error.textContent='説明を保存できませんでした。'+e.message}
 finally{descriptionBusy(false)}
}
function saveItemDescription(ev){ev?.preventDefault();return runMutation(saveItemDescriptionImpl,[])}
function renderAttachments(){const wrap=$('attachments'),d=getDay();window.plannerThumbs?.beginRender();wrap.replaceChildren();if(!d.attachments.length){wrap.append(el('div','empty','写真やPDFを追加できます'));return}for(const f of d.attachments){const box=el('div','attachment');if(f.storage==='drive'&&f.type.startsWith('image/')){const preview=el('button','thumb-frame');preview.type='button';preview.setAttribute('aria-label',f.name+'を開く');preview.onclick=()=>openAttachment(f);preview.append(el('div','thumb-placeholder','Google Drive 写真'));box.append(preview);window.plannerThumbs?.mount(f,preview)}else if(f.storage==='drive'){const tile=el('div','file-preview cloud-file thumb-file','PDF');tile.append(el('small','','Google Drive'));box.append(tile)}else if(f.storage==='onedrive'){box.append(el('div','file-preview cloud-file','旧OneDrive'))}else if(f.type.startsWith('image/')){const preview=el('button','thumb-frame'),im=el('img');preview.type='button';preview.onclick=()=>openAttachment(f);preview.setAttribute('aria-label',f.name+'を開く');im.src=f.data;im.alt=f.name;preview.append(im);box.append(preview)}else box.append(el('div','file-preview','PDF'));const row=el('div','row'),open=el('button','button small','開く'),del=el('button','button small danger','削除');open.onclick=()=>openAttachment(f);const s=selected;del.onclick=()=>{if(confirm('この添付資料を手帳から削除しますか？')){getDay(s).attachments=getDay(s).attachments.filter(x=>x.id!==f.id);saveDay(s).catch(()=>{});window.plannerThumbs?.forget(f);renderAttachments();renderCalendar()}};row.append(open,del);box.append(el('div','attach-name',f.name),descriptionBlock(f,'attachments',s),row);wrap.append(box)}}
let previewURL='';
function attachmentBlob(f){const parts=f.data.split(','),bytes=Uint8Array.from(atob(parts[1]),c=>c.charCodeAt(0));return new Blob([bytes],{type:f.type})}
async function attachmentToBlob(f){if(f.storage==='onedrive')throw Error('この資料はR2のOneDrive参照です。R2で完全バックアップを作成してから移行してください。');return f.storage==='drive'?await window.plannerCloud.download(f):attachmentBlob(f)}
async function openAttachment(f){let dlg=$('previewDialog');try{if(previewURL){URL.revokeObjectURL(previewURL);previewURL=''}$('previewTitle').textContent=f.name;$('previewDescription').textContent=itemDescriptionText(f);$('previewDescription').hidden=!itemDescriptionText(f);$('previewContent').replaceChildren(el('div','empty','読み込み中…'));$('previewDownload').hidden=true;dlg.showModal();const blob=await attachmentToBlob(f);if(f.storage==='drive'&&f.type.startsWith('image/'))window.plannerThumbs?.seed(f,blob).catch(()=>{});if(!dlg.open)return;previewURL=URL.createObjectURL(blob);let v;if(f.type.startsWith('image/')){v=el('img');v.src=previewURL;v.alt=f.name}else{v=el('iframe');v.src=previewURL;v.title=f.name} $('previewContent').replaceChildren(v);$('previewDownload').href=previewURL;$('previewDownload').download=f.name;$('previewDownload').hidden=false}catch(e){if(dlg.open)$('previewContent').replaceChildren(el('div','empty','添付を開けません：'+e.message));notice('添付を開けませんでした。'+e.message,true)}}
function renderLinks(){const wrap=$('links');wrap.replaceChildren();for(const link of getDay().links){const row=el('div','link-row'),main=el('div','link-main'),a=el('a','',link.title||link.url);a.href=link.url;a.target='_blank';a.rel='noopener noreferrer';const del=el('button','button small danger','削除'),s=selected;del.onclick=()=>{if(confirm('リンクを削除しますか？')){getDay(s).links=getDay(s).links.filter(x=>x.id!==link.id);saveDay(s).catch(()=>{});renderLinks();renderCalendar()}};main.append(a,del);row.append(main,descriptionBlock(link,'links',s));wrap.append(row)}if(!wrap.children.length)wrap.append(el('div','empty','まだリンクはありません'))}
const canvas=$('ink'),ctx=canvas.getContext('2d');
function resizeInk(){const r=canvas.getBoundingClientRect();if(!r.width||!r.height)return;const dpr=Math.min(devicePixelRatio||1,3),w=Math.round(r.width*dpr),h=Math.round(r.height*dpr);if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}drawCanvas()}
function drawStroke(stroke){if(!stroke.points?.length)return;const w=canvas.width,h=canvas.height;ctx.globalCompositeOperation=stroke.tool==='eraser'?'destination-out':'source-over';ctx.strokeStyle=stroke.color;ctx.fillStyle=stroke.color;ctx.lineCap='round';ctx.lineJoin='round';const points=stroke.points;const width=p=>stroke.width*w*(stroke.tool==='eraser'?2.8:(0.6+0.8*(p.p??.5)));const first=points[0];ctx.beginPath();ctx.arc(first.x*w,first.y*h,width(first)/2,0,Math.PI*2);ctx.fill();for(let i=1;i<points.length;i++){const p=points[i-1],q=points[i];ctx.lineWidth=(width(p)+width(q))/2;ctx.beginPath();ctx.moveTo(p.x*w,p.y*h);ctx.lineTo(q.x*w,q.y*h);ctx.stroke()}ctx.globalCompositeOperation='source-over'}
function drawCanvas(){ctx.clearRect(0,0,canvas.width,canvas.height);const strokes=getDay().strokes;for(const s of strokes)drawStroke(s);if(drawing&&drawing.date===selected)drawStroke(drawing.stroke);$('inkHint').hidden=!!(strokes.length||drawing);$('undo').disabled=!strokes.length;$('clearInk').disabled=!strokes.length}
function point(e){const r=canvas.getBoundingClientRect();return{x:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(e.clientY-r.top)/r.height)),p:e.pointerType==='pen'?(e.pressure||.5):.5}}
function finishInk(){if(!drawing)return;const {date:s,stroke}=drawing;drawing=null;const ss=getDay(s).strokes;stroke.id=uid();stroke.inkOrder=ss.reduce((n,x,i)=>Math.max(n,Number.isFinite(x.inkOrder)?x.inkOrder:i+1),0)+1;ss.push(stroke);saveDay(s).catch(()=>{});drawCanvas();renderCalendar()}
// R6 — canvas keeps touch-action:none so pen strokes cannot trigger browser panning.
 // When finger drawing is OFF, route a single finger's vertical drag to page scroll instead.
let fingerScroll=null;
function endFingerScroll(){const old=fingerScroll;fingerScroll=null;if(old&&canvas.hasPointerCapture?.(old.pointer))try{canvas.releasePointerCapture(old.pointer)}catch{}}
function updateInkMode(){endFingerScroll();const on=$('finger').checked;canvas.classList.toggle('finger',on);$('inkModeHelp').textContent=on?'オン：指でも描画。スクロールは欄の外側で':'オフ：指でスクロール、ペンで手書き'}
canvas.addEventListener('pointerdown',e=>{
 if(e.button!==0||drawing)return;
 if(e.pointerType==='touch'&&!$('finger').checked){if(fingerScroll||e.isPrimary===false)return;e.preventDefault();fingerScroll={pointer:e.pointerId,y:e.clientY};try{canvas.setPointerCapture(e.pointerId)}catch{}return}
 // A real pen stroke takes precedence over a resting finger.
 if(fingerScroll){if(e.pointerType==='touch')return;endFingerScroll()}
 e.preventDefault();try{canvas.setPointerCapture(e.pointerId)}catch{}drawing={date:selected,pointer:e.pointerId,stroke:{tool,color:$('inkColor').value,width:Number($('inkWidth').value)/canvas.getBoundingClientRect().width,points:[point(e)]}};drawCanvas()
});
canvas.addEventListener('pointermove',e=>{
 if(fingerScroll?.pointer===e.pointerId){e.preventDefault();const dy=fingerScroll.y-e.clientY;fingerScroll.y=e.clientY;if(Number.isFinite(dy)&&dy)window.scrollBy(0,dy);return}
 if(!drawing||drawing.pointer!==e.pointerId)return;e.preventDefault();const es=e.getCoalescedEvents?.()||[e];for(const v of es.length?es:[e])drawing.stroke.points.push(point(v));drawCanvas()
});
for(const ev of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(ev,e=>{if(fingerScroll?.pointer===e.pointerId)endFingerScroll();if(drawing&&drawing.pointer===e.pointerId)finishInk()});
function jumpJournal(id){endFingerScroll();if(drawing)finishInk();$(id).scrollIntoView({block:'start',behavior:'auto'})}
function setTool(t){tool=t;for(const [id,name] of [['pen','pen'],['eraser','eraser']]){$(id).classList.toggle('selected',t===name);$(id).setAttribute('aria-pressed',String(t===name))}}
function connectState(){const active=googleConnected();$('googleDot').classList.toggle('connected',active);$('googleLabel').textContent=active?'Google接続中':Object.keys(googleCache).length?'Google未接続':'Google連携';$('refresh').disabled=!active;googleCacheStatus()}
function expireToken(){token='';expires=0;fetchedRange='';fetchSequence++;$('refresh').textContent='↻ 同期';connectState();renderCalendar();renderAgenda()}
function apiError(msg,status){const e=new Error(msg);e.status=status;return e}
async function gapi(url,opts={}){if(!token||Date.now()>=expires){expireToken();throw apiError('Google接続の期限が切れました。再接続してください。',401)}const t=token,r=await fetch(url,{...opts,headers:{Authorization:'Bearer '+t,...(opts.body?{'Content-Type':'application/json'}:{}),...(opts.headers||{})}});if(!r.ok){if(r.status===401&&token===t){expireToken();notice('Google接続期限が切れました。保存済みの予定を表示しています。再接続してください。',true)}let msg='Google API エラー ('+r.status+')';try{const j=await r.json();if(j.error?.message)msg+='：'+j.error.message}catch{}throw apiError(msg,r.status)}if(r.status===204)return null;return r.json()}
async function refreshGoogle(loud=false){if(!token)return;const seq=++fetchSequence,[a,b]=syncRange(),fetched=[];let page='';$('refresh').textContent='取得中…';try{do{const p=new URLSearchParams({timeMin:midnight(a),timeMax:midnight(b),singleEvents:'true',orderBy:'startTime',maxResults:'2500'});if(page)p.set('pageToken',page);const r=await gapi(API+'?'+p);if(seq!==fetchSequence)return;if(!r||(!Array.isArray(r.items)&&r.items!==undefined))throw Error('予定の取得結果が不正です。');fetched.push(...(r.items||[]));page=r.nextPageToken||''}while(page);if(seq!==fetchSequence)return;replaceGoogleRange(a,b,fetched);fetchedRange=[a,b].join('/');renderCalendar();renderAgenda();if(loud)notice('Googleカレンダーの取得完了：'+fetched.length+'件')}catch(e){if(seq===fetchSequence)notice('Google予定を取得できませんでした。'+e.message,true)}finally{if(seq===fetchSequence||!token)$('refresh').textContent='↻ 同期'}}
function ensureGIS(){if(window.google?.accounts?.oauth2)return Promise.resolve();if(gisPromise)return gisPromise;gisPromise=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;script.onload=()=>resolve();script.onerror=()=>{script.remove();reject(new Error('Google認証ライブラリを読み込めません。通信を確認してください。'))};document.head.append(script)}).catch(e=>{gisPromise=null;throw e});return gisPromise}
async function connectGoogle(){const id=$('clientId').value.trim();if(!/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(id)){notice('Web用OAuth クライアント ID を入力してください。',true);alert('Web用OAuth クライアント ID を入力してください。');return}if(location.protocol==='file:'){alert('Google連携はGitHub PagesなどHTTPSで開いてから設定してください。');return}if(googleBusy)return;googleBusy=true;$('connect').disabled=true;if(id!==clientId){clearGoogleCache();expireToken()}clientId=id;localStorage.setItem('digitalPlannerClientId',id);try{await ensureGIS();const client=google.accounts.oauth2.initTokenClient({client_id:id,scope:'https://www.googleapis.com/auth/calendar.events',callback:r=>{googleBusy=false;$('connect').disabled=false;if(r.error){notice('Google接続：'+(r.error_description||r.error),true);return}if(google.accounts.oauth2.hasGrantedAllScopes&&!google.accounts.oauth2.hasGrantedAllScopes(r,'https://www.googleapis.com/auth/calendar.events')){alert('カレンダーの予定の権限が許可されていません。再接続してください。');return}clearGoogleCache();expireToken();token=r.access_token;expires=Date.now()+Number(r.expires_in||3600)*1000-30000;connectState();if($('settingsDialog').open)$('settingsDialog').close();refreshGoogle(true)},error_callback:e=>{googleBusy=false;$('connect').disabled=false;notice('Google認証を完了できませんでした。'+(e.type||''),true);alert('Google認証を完了できませんでした。ポップアップ設定をご確認のうえ再試行してください。')}});client.requestAccessToken({prompt:'select_account'})}catch(e){googleBusy=false;$('connect').disabled=false;notice(e.message,true);alert(e.message)}}
function openSettings(){$('clientId').value=clientId;if($('msClientId')&&!$('msClientId').value)$('msClientId').value=clientId;$('origin').textContent=location.origin;$('settingsDialog').showModal();ensureGIS().catch(()=>{})}
function updateDest(){const v=$('eventDest').value;$('destHelp').textContent=v==='google'?'予定名・日時・場所・説明をGoogleカレンダーに登録します。手帳専用メモは送信されません。':v==='local'?'手帳内にだけ保存します。Googleカレンダーには送信しません。':'予定名・日時・場所・説明はGoogleに、手帳専用メモは手帳内に保存します。';$('privateMemoLabel').hidden=v==='google';$('eventLocationHelp').textContent=v==='local'?'手帳内に保存します。':'Googleカレンダーの場所と双方向連携します。';$('eventDescriptionHelp').textContent=v==='local'?'手帳内に保存します。':'Googleカレンダーの説明と双方向連携します。手帳専用メモとは別の欄です。'}
function updateTimes(){const all=$('allDay').checked;$('startTimeLabel').hidden=all;$('endTimeLabel').hidden=all;$('startTime').required=!all;$('endTime').required=!all;$('endDateLabel').firstChild.textContent=all?'終了日（当日を含む）':'終了日'}
function openEvent(e=null){edit=e;pendingCreateId=uid();$('eventTitle').textContent=e?'予定を編集':'予定を追加';$('eventName').value=e?.summary||'';$('eventLocation').value=e?.location||'';$('eventDescription').value=eventDescriptionText(e);$('eventError').textContent=e?.source==='google'&&!googleConnected()?'保存済みの予定です。変更・削除するにはGoogleに再接続してください。':'';const link=e?linkedEntry(e):null;$('eventDest').value=e?.source==='google'?(link?'both':'google'):'local';$('eventDest').options[0].disabled=e?.source==='local';$('eventDest').options[1].disabled=e?.source==='google';$('eventDest').options[2].disabled=e?.source==='local';$('eventMemo').value=link?.n.text||'';$('allDay').checked=!!e?.start.date;$('startDate').value=e?eventDate(e):selected;$('endDate').value=e?(e.end.date?add(e.end.date,-1):eventEnd(e)):selected;$('startTime').value=e?.start.dateTime?localTime(e.start.dateTime):'09:00';$('endTime').value=e?.end.dateTime?localTime(e.end.dateTime):'10:00';$('deleteEvent').hidden=!e;updateDest();updateTimes();$('eventDialog').showModal()}
function eventBusy(b){$('saveEvent').disabled=b;$('deleteEvent').disabled=b;for(const x of $('eventDialog').querySelectorAll('[data-close]'))x.disabled=b}
function makeEvent(){const summary=$('eventName').value.trim(),location=$('eventLocation').value.trim(),description=$('eventDescription').value.replace(/\r\n?/g,'\n'),s=$('startDate').value,end=$('endDate').value,all=$('allDay').checked;if(!summary)throw Error('予定名を入力してください。');if(description.length>1000000)throw Error('説明が長すぎます。');if(!validDate(s)||!validDate(end))throw Error('日付を入力してください。');if(all){if(s>end)throw Error('終了日は開始日以降にしてください。');return {summary,location,description,start:{date:s},end:{date:add(end,1)}}}const st=$('startTime').value,et=$('endTime').value;if(!st||!et)throw Error('時刻を入力してください。');const startISO=asISO(s,st),endISO=asISO(end,et);if(startISO>=endISO)throw Error('終了は開始より後にしてください。');return {summary,location,description,start:{dateTime:startISO,timeZone:tz},end:{dateTime:endISO,timeZone:tz}}}
async function storeLinked(e,text,force){const old=linkedEntry(e);if(!force&&!old)return;const target=eventDate(e),previous=old?.s;const beforeTarget=snapshot(getDay(target)),beforePrevious=previous&&previous!==target?snapshot(getDay(previous)):null;let n=old?.n?{...old.n}:{id:uid(),source:e.source,eventId:e.id,title:titleOf(e),text:''};n.title=titleOf(e);if(force)n.text=text;if(beforePrevious)getDay(previous).linked=getDay(previous).linked.filter(x=>x.id!==n.id);getDay(target).linked=getDay(target).linked.filter(x=>x.id!==n.id);getDay(target).linked.push(n);try{const items=[['day:'+target,snapshot(getDay(target))]];if(beforePrevious)items.push(['day:'+previous,snapshot(getDay(previous))]);await enqueue(items)}catch(err){days[target]=beforeTarget;if(beforePrevious)days[previous]=beforePrevious;throw err}}
async function submitEventImpl(ev){ev.preventDefault();const v=$('eventDest').value;const error=$('eventError');error.textContent='';let payload;try{payload=makeEvent()}catch(e){error.textContent=e.message;return}eventBusy(true);try{let e;if(v==='local'){e={...payload,id:edit?.id||pendingCreateId,source:'local'};const old=localEvents.slice();localEvents=localEvents.filter(x=>x.id!==e.id);localEvents.push(e);try{await saveEvents()}catch(err){localEvents=old;throw err}if($('eventMemo').value.trim()||linkedEntry(e))await storeLinked(e,$('eventMemo').value,true)}else{if(!googleConnected())throw Error('Googleの予定を変更するには再接続してください。');if(edit){const patch=googleEventPatch(edit,payload);if(!Object.keys(patch).length)e=edit;else e=await gapi(API+'/'+encodeURIComponent(edit.id),{method:'PATCH',headers:edit.etag?{'If-Match':edit.etag}:{},body:JSON.stringify(patch)})}else{try{e=await gapi(API,{method:'POST',body:JSON.stringify({...payload,description:googleDescriptionValue(payload.description),id:pendingCreateId})})}catch(err){if(err.status!==409)throw err;e=await gapi(API+'/'+encodeURIComponent(pendingCreateId));if(e.summary!==payload.summary||Object.keys(googleEventPatch(e,payload)).length)throw Error('前回送信した予定が既に登録されています。Google側で確認してから再操作してください。')}}e.source='google';applyGoogleMutation(e.id,e);edit=e; // API成功後に関連メモ保存が失敗しても二重作成しない
if(v==='both')await storeLinked(e,$('eventMemo').value,true);else if(linkedEntry(e))await storeLinked(e,'',false)}
$('eventDialog').close();select(eventDate(e));if(e.source==='google'){refreshGoogle();notice('Googleカレンダーに保存しました。'+(v==='both'?' 関連メモは手帳内に保存しました。':''))}else notice('手帳内に予定を保存しました。')}catch(e){error.textContent=e.status===412?'Google側で予定が更新されています。いったん閉じて同期してから編集してください。':e.message;renderCalendar();renderAgenda()}finally{eventBusy(false)}}
async function deleteEventImpl(){if(!edit)return;if(edit.source==='google'&&!googleConnected()){$('eventError').textContent='Googleの予定を削除するには再接続してください。';return;}if(!confirm(titleOf(edit)+'を'+(edit.source==='google'?'Googleカレンダーから':'手帳から')+'削除しますか？ 関連メモ・写真・資料は残ります。'))return;eventBusy(true);try{if(edit.source==='google'){await gapi(API+'/'+encodeURIComponent(edit.id),{method:'DELETE',headers:edit.etag?{'If-Match':edit.etag}:{}});applyGoogleMutation(edit.id,null)}else{const old=localEvents;localEvents=localEvents.filter(x=>x.id!==edit.id);try{await saveEvents()}catch(err){localEvents=old;throw err}}$('eventDialog').close();renderAll();if(edit.source==='google')refreshGoogle();notice('予定を削除しました。関連する手帳メモは残しています。')}catch(e){$('eventError').textContent=e.status===412?'Google側で更新された予定のため削除しませんでした。同期してからもう一度確認してください。':e.message}finally{eventBusy(false)}}
const supportedTypes=['image/jpeg','image/png','image/webp','image/gif','application/pdf'];
function readFile(f){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(f)})}
function validDataURL(data,type){return typeof data==='string'&&data.startsWith('data:'+type+';base64,')&&/^[A-Za-z0-9+/=]+$/.test(data.slice(data.indexOf(',')+1))}
async function attachFilesImpl(files,s){let count=0,issues=[];for(const f of files){if(!supportedTypes.includes(f.type)){issues.push(f.name+'：未対応形式');continue}if(f.size>10*1024*1024){issues.push(f.name+'：10MBを超えています');continue}try{let entry;if(window.plannerCloud?.isActive()){entry=await window.plannerCloud.upload(f,f.name,f.type,uid())}else{const data=await readFile(f);if(!validDataURL(data,f.type))throw Error('ファイル形式を認識できません');entry={id:uid(),name:f.name,type:f.type,data}}getDay(s).attachments.push(entry);try{await saveDay(s)}catch(e){getDay(s).attachments=getDay(s).attachments.filter(x=>x.id!==entry.id);throw e}if(entry.storage==='drive'&&entry.type.startsWith('image/'))await window.plannerThumbs?.seed(entry,f).catch(()=>{});count++}catch(e){issues.push(f.name+'：'+e.message)}}if(s===selected)renderAttachments();renderCalendar();notice(count+'件を手帳に添付しました。'+(issues.length?'\n'+issues.join('\n'):''),!!issues.length)}
function safeURL(s){try{const u=new URL(s);return ['https:','http:'].includes(u.protocol)?u.href:null}catch{return null}}
function addLink(){const raw=prompt('WebリンクのURL（https:// または http://）');if(!raw)return;const url=safeURL(raw.trim());if(!url){alert('有効なWebリンクを入力してください。');return}const title=prompt('リンクの表示名（任意）','')||'';getDay().links.push({id:uid(),url,title:title.slice(0,300)});saveDay().catch(()=>{});renderLinks();renderCalendar()}
function plannerSnapshot(d=days,e=localEvents){return {format:'digital-planner-r1',version:3,exportedAt:new Date().toISOString(),days:snapshot(d),localEvents:snapshot(e)}}
function saveJSON(obj,suffix=''){const a=el('a'),url=URL.createObjectURL(new Blob([JSON.stringify(obj)],{type:'application/json'}));a.href=url;a.download='digital-planner-backup-'+todayKey()+suffix+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}
async function downloadJSON(full=true){try{await flush();let obj=plannerSnapshot();if(full){const refs=Object.values(obj.days).flatMap(d=>d.attachments).filter(f=>f.storage==='onedrive'||f.storage==='drive');if(refs.length){if(!confirm('クラウドの添付資料 '+refs.length+' 件を読み込んで完全バックアップを作成します。容量が多い場合はPCでの実行をおすすめします。続行しますか？'))return;status('バックアップ作成中…');for(const f of refs){const blob=await attachmentToBlob(f);f.data=await readFile(blob);delete f.storage;delete f.cloudKey;delete f.itemId;delete f.size}}}saveJSON(obj,full?'':'-light');notice((full?'完全':'軽量')+'バックアップのダウンロードを開始しました。');status('端末に保存済み')}catch(e){notice('バックアップに失敗しました：'+e.message,true);alert('バックアップを作成できません：'+e.message)}}
const str=(v,n=1000000)=>typeof v==='string'&&v.length<=n;
function validateEvent(e){return e&&str(e.id,300)&&str(e.summary,250)&&str(e.location,500)&&(e.description===undefined||str(e.description))&&((validDate(e.start?.date)&&validDate(e.end?.date)&&e.start.date<e.end.date)||(str(e.start?.dateTime,60)&&str(e.end?.dateTime,60)&&Number.isFinite(Date.parse(e.start.dateTime))&&Number.isFinite(Date.parse(e.end.dateTime))&&Date.parse(e.start.dateTime)<Date.parse(e.end.dateTime)))}
function validateTodo(t){return !!(t&&str(t.id,300)&&t.id.length>0&&str(t.text,TODO_LIMIT)&&t.text.trim()&&typeof t.done==='boolean'&&Number.isSafeInteger(t.createdAt)&&t.createdAt>=0)}
function validateBackup(o){if(o?.format!=='digital-planner-r1'||![1,2,3].includes(o.version)||!o.days||typeof o.days!=='object'||Array.isArray(o.days)||!Array.isArray(o.localEvents)||!o.localEvents.every(validateEvent))throw Error('このアプリの正常なバックアップではありません。');for(const [s,d] of Object.entries(o.days)){if(!validDate(s)||!d||!str(d.memo)||!Array.isArray(d.strokes)||!Array.isArray(d.attachments)||!Array.isArray(d.links)||!Array.isArray(d.linked))throw Error('手帳ページの形式が不正です。');if(d.todos!==undefined&&(!Array.isArray(d.todos)||!d.todos.every(validateTodo)||new Set(d.todos.map(t=>t.id)).size!==d.todos.length))throw Error('ToDoリストの形式が不正です。');for(const t of d.strokes){if(!t||!['pen','eraser'].includes(t.tool)||!/^#[0-9a-f]{6}$/i.test(t.color)||typeof t.width!=='number'||t.width<=0||t.width>1||!Array.isArray(t.points)||!t.points.every(p=>p&&[p.x,p.y,p.p].every(v=>typeof v==='number'&&v>=0&&v<=1)))throw Error('筆跡データが不正です。')}for(const f of d.attachments){if(!f||!str(f.id,300)||!str(f.name,500)||(f.description!==undefined&&!str(f.description,ITEM_DESCRIPTION_LIMIT))||!supportedTypes.includes(f.type)||!(validDataURL(f.data,f.type)||(((o.version>=2&&f.storage==='onedrive')||(o.version===3&&f.storage==='drive'))&&str(f.cloudKey,1000)&&str(f.itemId,1000)&&Number.isSafeInteger(f.size)&&f.size>=0&&f.size<=10*1024*1024)))throw Error('添付資料の形式が不正です。')}for(const l of d.links){if(!l||!str(l.id,300)||!safeURL(l.url)||!str(l.title,300)||(l.description!==undefined&&!str(l.description,ITEM_DESCRIPTION_LIMIT)))throw Error('リンクデータが不正です。')}for(const n of d.linked){if(!n||!str(n.id,300)||!str(n.eventId,300)||!str(n.title,500)||!str(n.text)||!['local','google'].includes(n.source))throw Error('予定メモの形式が不正です。')}}return o}
async function restoreBackupImpl(f){try{const o=validateBackup(JSON.parse(await f.text()));if(window.plannerCloud?.isActive()){throw Error('Google Drive優先保存中です。Google Driveの手帳読込を使用するか、端末内保存へ戻してから復元してください。')}if(Object.values(o.days).some(d=>d.attachments.some(f=>f.storage==='onedrive'||f.storage==='drive'))){throw Error('クラウド参照を含む軽量バックアップです。「Google Driveから読込」を使うか、完全バックアップを復元してください。')}if(!confirm('現在の手帳内データを置き換えます。Googleカレンダーの予定には変更を加えません。復元しますか？'))return;await flush();const items=[['localEvents',o.localEvents],...Object.entries(o.days).map(([s,d])=>['day:'+s,d])];await enqueue(items,true);days=o.days;localEvents=o.localEvents;saveFailed=false;status('端末に保存済み');renderAll();notice('バックアップを復元しました。')}catch(e){notice('復元できませんでした：'+e.message,true);alert('復元できませんでした：'+e.message)}}
function search(){const q=$('searchTerm').value.trim().toLocaleLowerCase('ja');const wrap=$('searchResults');wrap.replaceChildren();if(!q)return;const results=[];for(const [s,d] of Object.entries(days)){const txt=[d.memo,...(d.todos||[]).map(t=>t.text),...d.linked.flatMap(n=>[n.title,n.text]),...d.attachments.flatMap(f=>[f.name,itemDescriptionText(f)]),...d.links.flatMap(x=>[x.title,x.url,itemDescriptionText(x)])].join(' ');if(txt.toLocaleLowerCase('ja').includes(q))results.push({s,title:'手帳ページ',detail:txt.slice(0,150)})}for(const e of localEvents)if((titleOf(e)+' '+e.location+' '+(e.description||'')).toLocaleLowerCase('ja').includes(q))results.push({s:eventDate(e),title:titleOf(e),detail:'手帳の予定'});results.sort((a,b)=>b.s.localeCompare(a.s));if(!results.length){wrap.append(el('div','empty','一致する手帳データはありません'));return}for(const r of results){const b=el('button','search-row');b.append(el('strong','',jp(r.s)+'　'+r.title),el('small','',r.detail));b.onclick=()=>{$('searchDialog').close();select(r.s)};wrap.append(b)}}
function printJournal(){const p=el('div','print-memo',getDay().memo||'');$('memo').after(p);window.print();p.remove()}
async function runMutation(fn,args){if(syncApplying)return;appMutationCount++;try{return await fn(...args)}finally{appMutationCount--;window.plannerSync?.resume()}}
function submitEvent(...a){return runMutation(submitEventImpl,a)}
function deleteEvent(...a){return runMutation(deleteEventImpl,a)}
function attachFiles(...a){return runMutation(attachFilesImpl,a)}
function restoreBackup(...a){if(window.plannerSync?.enabled()){alert('自動同期をオフにしてからバックアップを復元してください。');return}return runMutation(restoreBackupImpl,a)}
function wire(){
 $('memo').addEventListener('input',()=>{getDay().memo=$('memo').value;autosave(selected);renderCalendar()});$('memo').addEventListener('change',()=>saveDay().catch(()=>{}));
 $('prev').onclick=()=>select(view==='month'?shiftMonth(selected,-1):add(selected,view==='week'?-7:-1));$('next').onclick=()=>select(view==='month'?shiftMonth(selected,1):add(selected,view==='week'?7:1));$('today').onclick=()=>select(todayKey());
 document.querySelectorAll('#views button').forEach(b=>b.onclick=()=>{view=b.dataset.view;document.querySelectorAll('#views button').forEach(x=>x.classList.toggle('active',x===b));renderCalendar();refreshIfNeeded()});
 $('newEvent').onclick=()=>openEvent();$('eventForm').onsubmit=submitEvent;$('eventDest').onchange=updateDest;$('allDay').onchange=updateTimes;$('startDate').onchange=()=>{if($('endDate').value<$('startDate').value)$('endDate').value=$('startDate').value};$('deleteEvent').onclick=deleteEvent;
 $('pen').onclick=()=>setTool('pen');$('eraser').onclick=()=>setTool('eraser');$('finger').onchange=updateInkMode;updateInkMode();$('jumpInk').onclick=()=>jumpJournal('inkSection');$('jumpPhotos').onclick=()=>jumpJournal('photoSection');$('jumpLinks').onclick=()=>jumpJournal('linkSection');$('undo').onclick=()=>{getDay().strokes.pop();saveDay().catch(()=>{});drawCanvas();renderCalendar()};$('clearInk').onclick=()=>{if(confirm('この日の手書き・スケッチをすべて消しますか？')){getDay().strokes=[];saveDay().catch(()=>{});drawCanvas();renderCalendar()}};
 $('attachBtn').onclick=()=>$('fileInput').click();$('fileInput').onchange=()=>{const fs=[...$('fileInput').files],s=selected;$('fileInput').value='';attachFiles(fs,s)};
 $('linkBtn').onclick=addLink;$('printBtn').onclick=printJournal;$('settingsBtn').onclick=openSettings;$('googleBtn').onclick=openSettings;$('connect').onclick=connectGoogle;$('disconnect').onclick=()=>{if(googleBusy)return;if(!confirm('Googleカレンダーの接続を解除し、この端末のGoogle予定の保存コピーを消去します。Googleカレンダー本体と手帳内データは残ります。'))return;clearGoogleCache();expireToken();notice('Googleの接続を解除し、端末のGoogle予定コピーを消去しました。手帳内データは残っています。')};$('refresh').onclick=()=>refreshGoogle(true);
 $('backup').onclick=()=>downloadJSON(true);$('lightBackup').onclick=()=>downloadJSON(false);$('previewDialog').addEventListener('close',()=>{if(previewURL)URL.revokeObjectURL(previewURL);previewURL='';$('previewContent').replaceChildren()});$('restore').onclick=()=>$('restoreInput').click();$('restoreInput').onchange=()=>{const f=$('restoreInput').files[0];$('restoreInput').value='';if(f)restoreBackup(f)};
 $('jumpTodo').onclick=()=>jumpJournal('todoSection');$('todoAdd').onclick=()=>openTodo();$('todoForm').onsubmit=saveTodo;
 $('todoOverview').onclick=()=>{renderTodoOverview();$('todoOverviewDialog').showModal()};$('todoOverviewDialog').addEventListener('close',()=>window.plannerSync?.resume());
 $('todoDialog').addEventListener('cancel',e=>{if(todoBusy)e.preventDefault()});$('todoDialog').addEventListener('close',()=>{if(!$('todoDialog').open)todoTarget=null;window.plannerSync?.resume()});
 $('itemDescForm').onsubmit=saveItemDescription;$('itemDescDialog').addEventListener('cancel',e=>{if($('itemDescSave').disabled)e.preventDefault()});$('itemDescDialog').addEventListener('close',()=>{if(!$('itemDescDialog').open)itemDescriptionTarget=null;window.plannerSync?.resume()});
 $('searchBtn').onclick=()=>{$('searchDialog').showModal();search()};$('searchTerm').oninput=search;
 document.querySelectorAll('[data-close]').forEach(x=>x.onclick=()=>$(x.dataset.close).close());
 $('eventDialog').addEventListener('cancel',e=>{if($('saveEvent').disabled)e.preventDefault()});
 window.addEventListener('pagehide',()=>{endFingerScroll();if(drawing)finishInk();flush()});document.addEventListener('focusout',()=>window.plannerSync?.resume());document.addEventListener('visibilitychange',()=>{if(!document.hidden)window.plannerSync?.resume();if(document.hidden)flush();else{if(token&&Date.now()>=expires){expireToken();notice('Google接続期限が切れました。再接続してください。',true)}else refreshGoogle()}});setInterval(()=>{if(token&&Date.now()>=expires){expireToken();notice('Google接続期限が切れました。再接続してください。',true)}else if(token&&!document.hidden)refreshGoogle()},300000);
 resizeObserver=new ResizeObserver(resizeInk);resizeObserver.observe(canvas);
}
(async()=>{try{db=await openDB();await loadAll();status('端末に保存済み')}catch(e){status('保存領域エラー');notice('端末の保存領域を利用できません。保存できないため、ブラウザの設定を確認してください。',true)}loadGoogleCache();wire();renderAll();resizeInk();connectState();window.plannerReady=true;window.plannerCloud?.ready();window.plannerThumbs?.ready();window.plannerSync?.ready();if('serviceWorker'in navigator&&location.protocol!=='file:')navigator.serviceWorker.register('./sw.js').catch(()=>{});})();
