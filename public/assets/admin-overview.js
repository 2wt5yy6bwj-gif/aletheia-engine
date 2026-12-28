'use strict';
(() => {
  const panel = document.getElementById('admin-overview');
  const shell = document.getElementById('studio');
  const status = document.getElementById('admin-overview-status');
  const content = document.getElementById('admin-overview-data');
  if (!panel || !status || status.parentElement.hidden) return;
  let timer, controller, lastTime = '', unauthorized=false;
  const visible = () => !panel.hidden && !shell.hidden && !document.hidden && !unauthorized;
  async function refresh() {
    clearTimeout(timer);
    if (!visible()) {
      controller?.abort();
      if (!unauthorized) {
        status.dataset.state='paused';
        status.textContent = (lastTime ? lastTime+' · ' : '')+'自动刷新已暂停';
      }
      return;
    }
    if (controller) return;
    const current = new AbortController();
    controller = current;
    const timeout=setTimeout(()=>current.abort('timeout'),12000);
    status.dataset.state='loading';
    content.setAttribute('aria-busy','true');
    status.textContent = (lastTime ? lastTime+' · ' : '')+'正在刷新';
    try {
      const response = await fetch('/api/studio/overview',{cache:'no-store',signal:current.signal});
      if (response.status===401 || response.status===403) {
        unauthorized=true;
        content.replaceChildren();
        status.dataset.state='error';
        status.textContent='登录已失效，请重新登录。';
        return;
      }
      if (!response.ok) throw new Error('HTTP '+response.status);
      const data = await response.json();
      if (!visible() || current.signal.aborted) return;
      content.innerHTML=data.html;
      const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(new Date(data.generatedAt));
      lastTime=data.environment+' · 数据时间 '+date;
      status.dataset.state=data.partial?'partial':'ready';
      status.textContent=lastTime+(data.partial?' · 部分数据暂不可用':' · 已刷新')+' · 每 60 秒更新';
    } catch(error) {
      if (!current.signal.aborted || current.signal.reason==='timeout') status.dataset.state='error';
      if (!current.signal.aborted || current.signal.reason==='timeout') status.textContent=(lastTime?lastTime+' · 刷新失败，保留上次结果':'运营数据暂不可用')+'（'+error.message+'）';
    } finally {
      clearTimeout(timeout);
      if (controller===current) {
        controller=undefined;
        content.removeAttribute('aria-busy');
        if (visible()) timer=setTimeout(refresh,60000);
      }
    }
  }
  new MutationObserver(refresh).observe(panel,{attributes:true,attributeFilter:['hidden']});
  new MutationObserver(refresh).observe(shell,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('pagehide',()=>{clearTimeout(timer);controller?.abort();});
  refresh();
})();
