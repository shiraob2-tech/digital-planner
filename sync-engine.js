'use strict';
// R7: multi-value registers. A version supersedes only versions it has observed.
// Replica files contain no OAuth tokens or original photo/PDF bytes.
window.plannerMerge=(()=>{
 const FIELDS=['strokes','attachments','links','linked'], LIMIT=32*1024*1024;
 const actorOK=a=>typeof a==='string'&&/^[0-9a-f]{32}$/.test(a);
 const canonical=v=>v===null?'null':Array.isArray(v)?'['+v.map(canonical).join(',')+']':typeof v==='object'?'{' + Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
 const eq=(a,b)=>canonical(a)===canonical(b);
 const k=(...a)=>JSON.stringify(a);
 const empty=(binding,actor)=>({format:'digital-planner-sync-r7',version:1,binding,actor,seq:0,cells:{},pending:false,lastSync:0});
 function hash(s){let a=2166136261,b=0x9e3779b9,c=0x85ebca6b,d=0xc2b2ae35;for(let i=0;i<s.length;i++){const x=s.charCodeAt(i);a=Math.imul(a^x,16777619);b=Math.imul(b^x,2246822519);c=Math.imul(c^x,3266489917);d=Math.imul(d^x,668265263)}return [a,b,c,d].map(v=>(v>>>0).toString(16).padStart(8,'0')).join('')}
 function flatten(obj){
  const out={};
  for(const e of obj.localEvents){const key=k('event',e.id);if(key in out&&!eq(out[key],e))throw Error('同じIDの異なる予定があります。バックアップを確認してください。');out[key]=e}
  for(const [date,d] of Object.entries(obj.days)){
   if(d.memo)out[k('day',date,'memo')]=d.memo;
   const counts={};for(const [i,raw] of d.strokes.entries()){
    const core={tool:raw.tool,color:raw.color,width:raw.width,points:raw.points},h=hash(canonical(core)),n=counts[h]||0;counts[h]=n+1;
    const id=typeof raw.id==='string'&&raw.id.length<=300?raw.id:'legacy-'+h+'-'+n;
    const v={...core,id,inkOrder:Number.isFinite(raw.inkOrder)?raw.inkOrder:i+1};
    const key=k('day',date,'strokes',id);if(key in out&&!eq(out[key],v))throw Error('筆跡IDが重複しています。');out[key]=v;
   }
   for(const f of FIELDS.slice(1))for(const v of d[f]){const key=k('day',date,f,v.id);if(key in out&&!eq(out[key],v))throw Error('同じIDの異なる資料があります。');out[key]=v}
  }
  return out
 }
 const dominates=(a,b)=>Object.keys(b.clock).every(x=>(a.clock[x]||0)>=b.clock[x])&&Object.keys(a.clock).some(x=>(a.clock[x]||0)>(b.clock[x]||0));
 const dot=v=>v.actor+':'+v.clock[v.actor];
 function mergeCell(a=[],b=[]){
  const map=new Map();for(const x of [...a,...b]){const id=dot(x),old=map.get(id);if(old&&!eq(old,x))throw Error('同期バージョンが衝突しました。複数タブを閉じて確認してください。');map.set(id,x)}
  const all=[...map.values()];return all.filter(x=>!all.some(y=>dominates(y,x))).sort((x,y)=>dot(x).localeCompare(dot(y)));
 }
 function merge(a,b){const out={...a};for(const [key,rows] of Object.entries(b))out[key]=mergeCell(out[key],rows);return out}
 function groups(rows=[]){const result=new Map();for(const v of rows){const key=canonical(v.value);if(!result.has(key))result.set(key,[]);result.get(key).push(v)}return [...result.values()].sort((a,b)=>Number(a[0].value===null)-Number(b[0].value===null)||dot(b[b.length-1]).localeCompare(dot(a[a.length-1])))}
 const winner=rows=>rows?.length===1?rows[0].value:groups(rows)[0]?.[0]?.value??null;
 function maxActor(cells,actor){let n=0;for(const rows of Object.values(cells))for(const r of rows)n=Math.max(n,r.clock[actor]||0);return n}
 function update(s,key,value,observed){
  const clock={};for(const r of observed)for(const [a,n] of Object.entries(r.clock))clock[a]=Math.max(n,clock[a]||0);
  s.seq=Math.max(s.seq,clock[s.actor]||0)+1;clock[s.actor]=s.seq;
  s.cells[key]=mergeCell(s.cells[key],[{actor:s.actor,clock,value,at:Date.now()}]);s.pending=true
 }
 function capture(s,current){
  const now=flatten(current),keys=new Set([...Object.keys(s.cells),...Object.keys(now)]);
  for(const key of keys){const rows=s.cells[key]||[],previous=winner(rows),value=now[key]??null;if(eq(previous,value))continue;
   // Ordinary edits only supersede the visible version. Other concurrent versions remain until explicitly resolved.
   update(s,key,value,groups(rows)[0]||[]);
  }
  return s
 }
 function resolve(s,key,signature,value){const rows=s.cells[key]||[];if(signature!==canonical(rows)||groups(rows).length<2)throw Error('競合の内容が変わりました。最新の候補を確認してください。');if(!groups(rows).some(g=>eq(g[0].value,value)))throw Error('競合の選択内容が不正です。');update(s,key,value,rows)}
 function materialize(cells){
  const days={},localEvents=[];
  for(const [key,rows] of Object.entries(cells)){const v=winner(rows);if(v===null)continue;const p=JSON.parse(key);if(p[0]==='event'){localEvents.push(v);continue}const d=days[p[1]]||(days[p[1]]={memo:'',strokes:[],attachments:[],links:[],linked:[]});if(p[2]==='memo')d.memo=v;else d[p[2]].push(v)}
  for(const d of Object.values(days))d.strokes.sort((a,b)=>a.inkOrder-b.inkOrder||a.id.localeCompare(b.id));
  return {format:'digital-planner-r1',version:3,days,localEvents}
 }
 function checkPacket(p,binding,actor){
  if(!p||p.format!=='digital-planner-sync-r7'||p.version!==1||p.binding!==binding||!actorOK(p.actor)||(actor&&p.actor!==actor)||!Number.isSafeInteger(p.seq)||p.seq<0||!p.cells||typeof p.cells!=='object'||Array.isArray(p.cells)||Object.keys(p.cells).length>100000)throw Error('同期ファイルの形式またはアカウントが異なります。');
  for(const [key,rows] of Object.entries(p.cells)){
   let parts;try{parts=JSON.parse(key)}catch{throw Error('同期項目が不正です。')}
   const event=Array.isArray(parts)&&parts.length===2&&parts[0]==='event'&&typeof parts[1]==='string'&&parts[1].length<=300;
   const day=Array.isArray(parts)&&parts[0]==='day'&&validDate(parts[1])&&((parts.length===3&&parts[2]==='memo')||(parts.length===4&&FIELDS.includes(parts[2])&&typeof parts[3]==='string'&&parts[3].length<=300));
   if(!event&&!day||!Array.isArray(rows)||!rows.length||rows.length>128)throw Error('同期項目が不正です。');
   for(const r of rows){
    if(!r||!actorOK(r.actor)||!r.clock||typeof r.clock!=='object'||Array.isArray(r.clock)||Object.keys(r.clock).length>128||!Number.isSafeInteger(r.clock[r.actor])||!Number.isFinite(r.at)||Object.entries(r.clock).some(([a,n])=>!actorOK(a)||!Number.isSafeInteger(n)||n<1))throw Error('同期バージョンが不正です。');
    if(r.value===null)continue;const v=r.value;
    if(event){if(!validateEvent(v)||v.id!==parts[1])throw Error('同期予定が不正です。')}
    else if(parts[2]==='memo'){if(!str(v))throw Error('同期メモが不正です。')}
    else{if(!v||v.id!==parts[3])throw Error('同期データのIDが不正です。');if(parts[2]==='strokes'&&(!Number.isFinite(v.inkOrder)||v.inkOrder<0))throw Error('筆跡順序が不正です。');if(parts[2]==='attachments'&&(v.storage!=='drive'||v.cloudKey!==binding||v.data!==undefined))throw Error('同期資料の保存先が異なります。');const d={memo:'',strokes:[],attachments:[],links:[],linked:[]};d[parts[2]].push(v);validateBackup({format:'digital-planner-r1',version:3,days:{[parts[1]]:d},localEvents:[]})}
   }
   mergeCell(rows,[]);
  }
  return p
 }
 function packet(s){return {format:s.format,version:s.version,binding:s.binding,actor:s.actor,seq:s.seq,cells:s.cells}}
 function conflicts(s){return Object.entries(s?.cells||{}).filter(([,rows])=>rows.length>1&&groups(rows).length>1)}
 return {LIMIT,canonical,eq,empty,flatten,merge,mergeCell,groups,winner,maxActor,capture,resolve,materialize,checkPacket,packet,conflicts}
})();
