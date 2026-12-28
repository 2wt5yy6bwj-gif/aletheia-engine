'use strict';
const get=id=>document.getElementById(id);
const state=get('migration-state'), counts=get('migration-counts'), start=get('migration-start'), finish=get('migration-finish'), confirm=get('migration-confirm'), final=get('migration-final'), refresh=get('migration-refresh');
let current, busy=false;
const labels={not_started:'尚未开始',topics:'加密主题',replies:'加密回应',xp:'迁移积分索引',verify:'待最终校验',ready:'加密数据库已就绪'};
async function api(action,extra={}){
  const r=await fetch('/api/studio/club/migration',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
  const data=await r.json().catch(()=>({}));if(!r.ok)throw Error(data.error||'操作失败，请检查站长登录状态。');return data;
}
function render(s){
  current=s;state.textContent=(s.environment==='preview'?'预览环境 · ':'正式环境 · ')+(labels[s.phase]||s.phase);
  counts.textContent=s.legacy?'历史主题：'+s.legacy.topics+'；回应：'+s.legacy.replies:'';
  start.disabled=busy||['ready','verify'].includes(s.phase);
  start.textContent=s.phase==='not_started'?'开始加密迁移':'继续分批迁移';
  final.hidden=s.phase!=='verify';finish.disabled=busy||!confirm.checked||s.phase!=='verify';refresh.disabled=busy;
}
async function run(fn){if(busy)return;busy=true;start.disabled=finish.disabled=refresh.disabled=true;try{await fn();busy=false;render(await api('status'));}catch(e){busy=false;state.textContent=e.message;refresh.disabled=false;}}
refresh.onclick=()=>run(async()=>{});
confirm.onchange=()=>{finish.disabled=busy||!confirm.checked||current?.phase!=='verify';};
start.onclick=()=>run(async()=>{let s=await api('status');if(s.phase==='not_started')s=await api('start');for(let i=0;i<200&&s.phase!=='verify'&&s.phase!=='ready';i++){s=await api('step');state.textContent=(labels[s.phase]||s.phase)+' · 已处理批次 '+(i+1);}if(s.phase!=='verify'&&s.phase!=='ready')state.textContent='请继续下一批。';});
finish.onclick=()=>{if(!confirm.checked||current?.phase!=='verify')return;run(async()=>{await api('finalize',{confirm:'ERASE_LEGACY_AUTHORS'});confirm.checked=false;});};
run(async()=>{});
