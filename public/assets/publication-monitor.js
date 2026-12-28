'use strict';

(() => {
  const panel = document.getElementById('admin-monitor');
  if (!panel) return;

  const form = document.getElementById('publication-monitor-filters');
  const live = createView('live', 'publication-monitor-content', 'publication-monitor-status', 10000);
  const stats = createView('stats', 'publication-monitor-stats', 'publication-monitor-stats-status', 60000);
  const views = [live, stats];
  const formatTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
  });
  let unauthorized = false;
  const shell=panel.closest('.admin-shell');
  const visible = () => !panel.hidden && !shell?.hidden && !document.hidden && !unauthorized;

  function createView(section, content, status, interval) {
    return {section, content: document.getElementById(content), status: document.getElementById(status), interval};
  }

  function queryFor(view) {
    const params = new URLSearchParams(location.search);
    const keys = view === live ? ['day','queue','queueStage','queueState'] : ['day','module','rights','translation','page'];
    return new URLSearchParams([['section',view.section], ...keys.flatMap(key => params.get(key) ? [[key,params.get(key)]] : [])]).toString();
  }

  const refreshButton = document.getElementById('publication-monitor-refresh');
  function reflectBusy() {
    const busy=views.some(view=>Boolean(view.controller));
    refreshButton.disabled=busy;
    refreshButton.textContent=busy?'正在刷新…':'立即刷新';
    refreshButton.setAttribute('aria-busy',String(busy));
  }
  function pause(view) {
    clearTimeout(view.timer);
    view.controller?.abort();
    view.controller = undefined;
    view.content.removeAttribute('aria-busy');
    reflectBusy();
    if (!unauthorized) view.status.dataset.state = 'paused';
    if (!unauthorized) view.status.textContent = (view.asOf ? view.asOf+' · ' : '')+'自动刷新已暂停';
  }

  function render(view, html, preserve) {
    const open = new Map(preserve ? [...view.content.querySelectorAll('details[data-monitor-key]')]
      .map(detail => [detail.dataset.monitorKey, detail]) : []);
    const focused = document.activeElement;
    const template = document.createElement('template');
    template.innerHTML = html;
    for (const detail of template.content.querySelectorAll('details[data-monitor-key]')) {
      const previous = open.get(detail.dataset.monitorKey);
      if (!previous) continue;
      detail.open = previous.open;
      const oldButton=previous.querySelector('[data-monitor-task]');
      const nextButton=detail.querySelector('[data-monitor-task]');
      if(oldButton&&nextButton&&oldButton.dataset.monitorTask===nextButton.dataset.monitorTask){
        const oldResult=previous.querySelector('[data-monitor-task-result]');
        if(oldResult&&(oldButton.disabled||previous.open&&oldResult.childElementCount)){
          detail.querySelector('[data-monitor-task-result]')?.replaceWith(oldResult);
          if(oldButton.disabled)nextButton.replaceWith(oldButton);
        }
      }
    }
    const focusKey = focused?.closest('details[data-monitor-key]')?.dataset.monitorKey;
    const selector = focused?.matches('summary') ? 'summary' : focused?.matches('[data-monitor-task]') ? '[data-monitor-task]' : null;
    view.content.replaceChildren(template.content);
    if (selector && focusKey) [...view.content.querySelectorAll('details[data-monitor-key]')]
      .find(detail=>detail.dataset.monitorKey === focusKey)?.querySelector(selector)?.focus({preventScroll:true});
  }

  async function refresh(view, force = false) {
    clearTimeout(view.timer);
    if (!visible()) return pause(view);
    const query = queryFor(view);
    if (view.controller && view.requestKey === query) return;
    const showing = view.loadedKey === query;
    if (!force && showing && view.content.querySelector('form button:disabled, [data-monitor-task]:disabled')) {
      view.timer = setTimeout(() => refresh(view), view.interval);
      return;
    }
    const age = Date.now() - (view.lastSuccess || 0);
    const delay = view.nextInterval || view.interval;
    if (!force && showing && age < delay) {
      const remaining = delay - age;
      view.status.dataset.state = view.partial ? 'partial' : 'ready';
      view.status.textContent = view.asOf+(view.partial?' · 部分数据暂不可用':' · 已刷新')+' · 约 '+Math.ceil(remaining/1000)+' 秒后再查';
      view.timer = setTimeout(() => refresh(view), remaining);
      return;
    }
    view.controller?.abort();
    const controller = new AbortController();
    view.controller = controller;
    view.content.setAttribute('aria-busy','true');
    reflectBusy();
    view.requestKey = query;
    if (!showing) {
      view.content.replaceChildren();
      view.asOf = '';
      view.loadedKey = undefined;
    }
    view.status.dataset.state = 'loading';
    view.status.textContent = (view.asOf ? view.asOf+' · ' : '')+'正在刷新…';
    const started = performance.now();
    const timeout = setTimeout(() => controller.abort('timeout'), 10000);
    let interval = view.interval;
    try {
      const response = await fetch('/api/studio/library/publication-monitor?'+query, {
        cache:'no-store', signal:controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        unauthorized = true;
        for (const state of views) {
          pause(state);
          state.lastHTML = undefined;
          state.content.replaceChildren();
          state.status.dataset.state = 'error';
          state.status.textContent = '登录已失效，请重新登录站长工作台。';
        }
        return;
      }
      if (!response.ok) throw Error('HTTP '+response.status);
      const report = await response.json();
      if (controller.signal.aborted || !visible()) return;
      view.failures=0;
      if(view===live){
        const state=report.html.match(/data-activity="(running|waiting|idle)"/)?.[1];
        interval=report.partial?30000:state==='idle'?60000:state==='running'&&performance.now()-started<1500?5000:15000;
      }
      // Preserve open reviews and focus when only the response timestamp changes.
      if (!showing || view.lastHTML !== report.html) {
        render(view, report.html, showing);
        view.lastHTML = report.html;
      }
      view.lastSuccess = Date.now();
      view.nextInterval = interval;
      view.partial = report.partial;
      view.status.dataset.state = report.partial ? 'partial' : 'ready';
      view.loadedKey = query;
      view.asOf = report.environment+' · 数据时间 '+formatTime.format(new Date(report.generatedAt));
      view.status.textContent = view.asOf+(report.partial?' · 部分数据暂不可用':' · 已刷新')+' · 约 '+interval/1000+' 秒后再查';
    } catch (error) {
      if (controller.signal.aborted && controller.signal.reason !== 'timeout') return;
      view.failures=Math.min(3,(view.failures||0)+1);
      interval=Math.min(120000,Math.max(view.interval,30000*2**(view.failures-1)));
      view.nextInterval=interval;
      view.status.dataset.state = 'error';
      view.status.textContent = (view.asOf ? view.asOf+' · 刷新失败，保留上次结果' : '数据暂不可用')
        +'（'+(controller.signal.aborted?'请求超时':error.message)+'）';
    } finally {
      clearTimeout(timeout);
      if (view.controller === controller) {
        view.controller = undefined;
        view.content.removeAttribute('aria-busy');
        reflectBusy();
        if (visible()) view.timer = setTimeout(() => refresh(view), interval);
      }
    }
  }

  function syncForm(params) {
    for (const key of ['day','module','rights','translation']) form.elements[key].value = params.get(key) || '';
  }
  function sync() {
    syncForm(new URLSearchParams(location.search));
    views.forEach(view=>refresh(view));
  }
  function navigate(url) {
    history.pushState(null,'',shell?.hasAttribute('data-unified')?'/studio'+url.search+'#admin-monitor':url.pathname+url.search+'#admin-monitor');
    sync();
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const url = new URL(form.action);
    url.search = new URLSearchParams([...new FormData(form)].filter(([,value])=>value)).toString();
    navigate(url);
  });
  panel.addEventListener('click',async event=>{
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('[data-monitor-link]');
    if (link) {
      event.preventDefault();
      navigate(new URL(link.href));
      return;
    }
    const button = event.target.closest('[data-monitor-task]');
    if (!button) return;
    const result = button.closest('details').querySelector('[data-monitor-task-result]');
    result.textContent = '正在读取…';
    button.disabled = true;
    try {
      const response = await fetch('/api/studio/library/publication-task?'+new URLSearchParams({id:button.dataset.monitorTask}),{
        cache:'no-store', signal:AbortSignal.timeout(10000),
      });
      if (!response.ok) throw Error('HTTP '+response.status);
      const data = await response.json();
      const stamp = document.createElement('p');
      stamp.textContent = '详情数据时间 '+formatTime.format(new Date(data.generatedAt));
      result.innerHTML = data.html;
      result.prepend(stamp);
    } catch (error) {
      result.textContent = '详情暂不可用（'+error.message+'）';
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('publication-monitor-refresh').addEventListener('click',()=>views.forEach(view=>refresh(view,true)));
  new MutationObserver(sync).observe(panel,{attributes:true,attributeFilter:['hidden']});
  if(shell)new MutationObserver(sync).observe(shell,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('console:navigate',sync);
  document.addEventListener('visibilitychange',sync);
  window.addEventListener('pagehide',()=>views.forEach(pause));
  window.addEventListener('pageshow',event=>{if(event.persisted)sync();});
  window.addEventListener('popstate',sync);
  sync();
})();
