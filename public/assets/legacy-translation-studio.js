(() => {
const initialized=new WeakSet();
function initialize(){
const legacyCount=document.getElementById('legacy-count');
if(!legacyCount || initialized.has(legacyCount))return;
initialized.add(legacyCount);
if(legacyCount&&legacyCount.dataset.active==='true'){
 const panel=legacyCount.closest('#admin-ai');
 const shell=legacyCount.closest('.admin-shell');
 const visible=()=>legacyCount.isConnected&&!document.hidden&&!panel?.hidden&&!shell?.hidden;
 let polling=false,timer=null,active=true,delay=300000;
 const schedule=()=>{
  if(timer!==null)clearTimeout(timer);
  timer=null;
  if(active&&visible())timer=setTimeout(refreshLegacy,delay);
 };
 async function refreshLegacy(){
  timer=null;
  if(polling||!active||!visible())return;
  polling=true;
  try{
   const r=await fetch('/api/studio/library/legacy-status?summary=1',{cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(r.status===401||r.status===403){active=false;return;}
   if(!r.ok)throw Error('status '+r.status);
   const j=await r.json();
   if(!j.ready){active=false;return;}
   legacyCount.textContent='已翻译 '+j.done+'/'+j.total+' 篇';
   const bar=document.getElementById('legacy-progress');bar.max=Math.max(1,j.total);bar.value=j.done;
   document.getElementById('legacy-budget').textContent=j.spent===null?'共享预算库的账本在本环境隐藏。':'本月统一账本占用 ¥'+(j.spent/1e6).toFixed(4)+' / ¥'+(j.budget/1e6).toFixed(2)+'，含未结算预留。';
   const diag=document.getElementById('legacy-diagnostics');
   if(diag&&j.diagnostics)diag.textContent=j.diagnostics.blockers?.length?'当前提示：'+j.diagnostics.blockers.join('；'):'当前运行条件正常。';
   active=j.enabled===true&&j.active===true;delay=300000;
  }catch{delay=Math.min(delay*2,3600000);}finally{polling=false;schedule();}
 }
 document.addEventListener('visibilitychange',schedule);
 if(panel)new MutationObserver(schedule).observe(panel,{attributes:true,attributeFilter:['hidden']});
 if(shell)new MutationObserver(schedule).observe(shell,{attributes:true,attributeFilter:['hidden']});
 schedule();
}

}
initialize();
document.addEventListener('console:loaded',initialize);
})();
