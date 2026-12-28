'use strict';
// Keep every existing form mounted so switching tabs cannot discard drafts.
(() => {
  for (const shell of document.querySelectorAll('.admin-shell')) {
    const tabs = [...shell.querySelectorAll('.admin-nav [data-admin-tab]')];
    const panels = [...shell.querySelectorAll('.admin-panels > .admin-panel')];
    if (!tabs.length || !panels.length) continue;
    const nav = shell.querySelector('.admin-nav');
    const pocket = matchMedia('(max-width:760px)');
    const pocketBar = document.createElement('div');
    pocketBar.className = 'pocket-console-nav';
    const navDisclosure = document.createElement('details');
    navDisclosure.className = 'pocket-console-disclosure';
    const navSummary = document.createElement('summary');
    const navLabel = document.createElement('span');
    navLabel.textContent = '工作台导航';
    navSummary.append(navLabel);
    navDisclosure.append(navSummary);
    pocketBar.append(navDisclosure);
    const monitor = tabs.find(tab => tab.dataset.adminTab === 'admin-monitor');
    if (monitor) {
      const shortcut = document.createElement('a');
      shortcut.className = 'pocket-console-monitor';
      shortcut.href = monitor.getAttribute('href');
      shortcut.dataset.adminTab = 'admin-monitor';
      shortcut.textContent = '出版监控';
      pocketBar.append(shortcut);
    }
    const adaptNav = () => {
      if (pocket.matches && !pocketBar.isConnected) {
        nav.before(pocketBar);
        navDisclosure.append(nav);
      } else if (!pocket.matches && pocketBar.isConnected) {
        pocketBar.before(nav);
        pocketBar.remove();
      }
    };
    adaptNav();
    pocket.addEventListener('change', adaptNav);

    const notice=shell.previousElementSibling;
    if(shell.hasAttribute('data-unified')&&notice?.id==='library-status'){
      let timer;
      new MutationObserver(()=>{
        clearTimeout(timer);
        if(notice.textContent&&notice.textContent!=='正在处理…'){
          timer=setTimeout(()=>{notice.textContent='';},7000);
        }
      }).observe(notice,{childList:true});
    }
    const quick=shell.querySelector('#owner-ai');
    if(quick){
      const content=quick.querySelector('[data-ai-quick]');
      let version=0;
      async function syncControls(){
        const current=++version;
        try{
          const response=await fetch('/api/studio/library/publication-monitor?section=controls',{cache:'no-store'});
          if(!response.ok)throw Error();
          const data=await response.json();
          if(version!==current||!data.html)return;
          const id=content.contains(document.activeElement)?document.activeElement.closest('form')?.dataset.id:null;
          content.innerHTML=data.html;
          if(id)Array.from(content.querySelectorAll('form')).find(f=>f.dataset.id===id)?.querySelector('button')?.focus({preventScroll:true});
        }catch{if(version===current)content.textContent='开关读取失败，请刷新重试。';}
      }
      quick.addEventListener('toggle',()=>{if(quick.open&&quick.dataset.closed)syncControls();else if(!quick.open)quick.dataset.closed='true';});
      shell.addEventListener('console:changed',e=>{
        if(e.target.dataset.action?.startsWith('ops-ai-'))syncControls();
      });
    }
    const requests = new Map();
    const panelKeys = new Map();
    const lazy = panels.filter(panel=>panel.hasAttribute('data-console-lazy'));
    const dirtyForms=new Set();
    shell.addEventListener('input',event=>{const form=event.target.closest('form[data-action]');if(form)dirtyForms.add(form);});
    const hasDraft=panel=>[...dirtyForms].some(form=>form.isConnected&&panel.contains(form));
    function panelQuery(id, search=location.search) {
      const all=new URLSearchParams(search);
      const keys={
        'admin-items':['kind','q','stage','contentModule','module','health','contentPage'],
        'admin-sources':['sourceq','sourceState','sources'],
        'admin-publication':['reviewReason','reviews'],
        'admin-ai':[], 'admin-acquisition':[], 'admin-library-overview':[]
      }[id]||[];
      const params=new URLSearchParams();
      for(const key of keys)if(all.has(key))params.set(key,all.get(key));
      params.set('consolePanel',id);
      return params.toString();
    }
    function switchKey(form) {
      const action=form?.dataset?.action||'';
      if(!/^(?:(?:auto|curation)-(?:on|off)|ops-(?:provider|source)-(?:pause|resume)|pause|resume)$/.test(action))return null;
      return JSON.stringify([action.replace(/(?:on|off|pause|resume)$/,''),form.dataset.id||'']);
    }
    function replacePanel(panel,section,trigger) {
      const key=switchKey(trigger);
      const anchor=key&&panel.contains(trigger)&&!panel.hidden?trigger:null;
      const before=anchor?.getBoundingClientRect().top;
      const opened=new Set([...panel.querySelectorAll('details[open] form[data-action]')].map(switchKey).filter(Boolean));
      let replacement;
      for(const form of section.querySelectorAll('form[data-action]')){
        const next=switchKey(form);
        if(!next)continue;
        if(next===key)replacement=form;
        if(opened.has(next)) {
          for(let detail=form.closest('details');detail;detail=detail.parentElement?.closest('details'))detail.open=true;
        }
      }
      const restoreFocus=anchor&&(document.activeElement===document.body||anchor.contains(document.activeElement));
      panel.replaceChildren(...section.childNodes);
      if(!anchor||!replacement||!replacement.getClientRects().length)return;
      if(restoreFocus)replacement.querySelector('button[type=submit]')?.focus({preventScroll:true});
      const delta=replacement.getBoundingClientRect().top-before;
      if(Math.abs(delta)>=1)window.scrollBy({top:delta,behavior:'instant'});
    }
    async function loadPanel(panel, force=false, trigger=null) {
      if(!panel || !lazy.includes(panel) || shell.hidden)return;
      const key=panelQuery(panel.id);
      if(!force && (panelKeys.get(panel.id)===key || requests.get(panel.id)?.key===key))return;
      if(hasDraft(panel)) {
        if(!force)return;
        if(!window.confirm('此模块有未提交的表单，刷新将丢失这些修改。继续刷新？'))return;
        for(const form of dirtyForms)if(panel.contains(form))dirtyForms.delete(form);
      }
      requests.get(panel.id)?.controller.abort();
      const controller=new AbortController();
      const request={key,controller};requests.set(panel.id,request);
      const timeout=setTimeout(()=>controller.abort('timeout'),12000);
      panel.setAttribute('aria-busy','true');
      const status=document.createElement('p');
      status.className='console-load-state';status.setAttribute('role','status');
      status.textContent='正在读取模块…';
      panel.querySelector(':scope > .console-load-state')?.remove();
      if(panel.dataset.consoleLoaded!=='true')panel.replaceChildren(status);
      try {
        const response=await fetch('/studio/library?'+key,{cache:'no-store',signal:controller.signal});
        if(response.redirected || response.status===401 || response.status===403)throw Error('登录已失效，请重新登录。');
        if(!response.ok)throw Error('读取失败（HTTP '+response.status+'）');
        const data=await response.json();
        if(requests.get(panel.id)!==request)return;
        const template=document.createElement('template');template.innerHTML=data.html;
        const section=template.content.firstElementChild;
        if(data.panel!==panel.id || section?.id!==panel.id)throw Error('模块响应异常。');
        replacePanel(panel,section,trigger);
        panelKeys.set(panel.id,key);
        panel.dataset.consoleLoaded='true';
        panel.dispatchEvent(new CustomEvent('console:loaded',{bubbles:true}));
      } catch(error) {
        if(requests.get(panel.id)!==request || (controller.signal.aborted && controller.signal.reason!=='timeout'))return;
        if(!status.isConnected)panel.append(status);
        status.textContent=(controller.signal.reason==='timeout'?'模块读取超时':error.message)+' ';
        const retry=document.createElement('button');retry.type='button';retry.textContent='重新加载';
        retry.addEventListener('click',()=>{status.remove();loadPanel(panel,true);},{once:true});status.append(retry);
      } finally {
        clearTimeout(timeout);
        if(requests.get(panel.id)===request){requests.delete(panel.id);panel.removeAttribute('aria-busy');}
      }
    }
    function navigateResource(url) {
      const id=url.hash.slice(1);
      if(id!=='admin-monitor'&&!lazy.some(panel=>panel.id===id))return false;
      history.pushState(null,'','/studio'+url.search+url.hash);
      activate(id);document.dispatchEvent(new Event('console:navigate'));return true;
    }
    shell.addEventListener('submit',event=>{
      const form=event.target;
      if(!form.matches('form[method="get"]'))return;
      const url=new URL(form.action,location.href);
      if(url.origin!==location.origin || url.pathname!=='/studio/library')return;
      if(!lazy.some(panel=>panel.id===url.hash.slice(1)))return;
      event.preventDefault();
      url.search=new URLSearchParams(new FormData(form)).toString();
      navigateResource(url);
    });
    shell.addEventListener('click',event=>{
      if(event.defaultPrevented || event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
      const link=event.target.closest('a[href]');
      if(!link || link.hasAttribute('data-admin-tab') || link.hasAttribute('data-monitor-link') || link.target)return;
      const url=new URL(link.href);
      if(url.origin===location.origin && url.pathname==='/studio/library' && navigateResource(url))event.preventDefault();
    });
    shell.addEventListener('console:changed',event=>{
      if(quick?.contains(event.target)){
        if(activeId==='admin-monitor')document.getElementById('publication-monitor-refresh')?.click();
        return;
      }
      // Refresh only the affected module, and invalidate related snapshots.
      // The original article editor remains mounted, including unsaved text.
      const id=event.detail?.panel;
      if(event.target.matches('form'))dirtyForms.delete(event.target);
      for(const panel of lazy) {
        if(requests.has(panel.id)){requests.get(panel.id).controller.abort();requests.delete(panel.id);panel.removeAttribute('aria-busy');}
        panelKeys.delete(panel.id);
      }
      const active=panels.find(panel=>!panel.hidden);
      if(active && lazy.includes(active)&&!hasDraft(active)) void loadPanel(active,true,event.target);
      if(id==='admin-monitor' || active?.id==='admin-monitor') document.getElementById('publication-monitor-refresh')?.click();
    });
    window.addEventListener('pagehide',()=>{for(const request of requests.values())request.controller.abort();requests.clear();for(const panel of lazy)panel.removeAttribute('aria-busy');});
    window.addEventListener('pageshow',event=>{if(event.persisted)activate(location.hash.slice(1));});
    if(shell.hasAttribute('data-unified') && location.pathname==='/studio/library')history.replaceState(null,'','/studio'+location.search+location.hash);
    let activeId;
    const scrollPositions=new Map();
    function activate(requested) {
      const id = panels.some(panel => panel.id === requested) ? requested : tabs[0].dataset.adminTab;
      const changed=activeId!==id;
      if(changed && activeId && !shell.hidden)scrollPositions.set(activeId,window.scrollY);
      activeId=id;
      if(quick&&changed)quick.open=id==='admin-overview'&&!pocket.matches;
      for (const panel of panels) {if(panel.hidden !== (panel.id !== id))panel.hidden = panel.id !== id;}
      if(changed&&!shell.hidden)window.scrollTo({top:scrollPositions.get(id)||0,behavior:'instant'});
      for (const tab of tabs) {
        if (tab.dataset.adminTab === id) tab.setAttribute('aria-current','page');
        else tab.removeAttribute('aria-current');
      }
      const currentTab = tabs.find(tab => tab.dataset.adminTab === id);
      navLabel.textContent = currentTab?.querySelector('span')?.textContent || '工作台导航';
      const monitorShortcut = pocketBar.querySelector('.pocket-console-monitor');
      if (monitorShortcut) {
        if (id === 'admin-monitor') monitorShortcut.setAttribute('aria-current','page');
        else monitorShortcut.removeAttribute('aria-current');
      }
      void loadPanel(panels.find(panel=>panel.id===id));
      if (!shell.hidden) {
        const selected = tabs.find(tab => tab.dataset.adminTab === id);
        const nav = selected?.closest('.admin-nav');
        if (nav && nav.scrollWidth > nav.clientWidth) {
          const a = selected.getBoundingClientRect(), b = nav.getBoundingClientRect();
          if (a.left < b.left) nav.scrollLeft += a.left - b.left - 8;
          else if (a.right > b.right) nav.scrollLeft += a.right - b.right + 8;
        }
      }
      if (id === 'admin-desire' && !shell.hidden) {
        const editor = document.getElementById('desire-editor');
        if (editor) editor.open = true;
      }
    }
    shell.addEventListener('click', event => {
      const link = event.target.closest('[data-admin-tab]');
      if (!link || !shell.contains(link) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      if (!panels.some(panel => panel.id === link.dataset.adminTab)) return;
      event.preventDefault();
      if (location.hash !== '#' + link.dataset.adminTab) {
        const destination = shell.hasAttribute('data-unified') ? '/studio'+location.search+'#'+link.dataset.adminTab : '#'+link.dataset.adminTab;
        history.pushState(null,'',destination);
      }
      activate(link.dataset.adminTab);
      if (pocket.matches && navDisclosure.open) {
        const focusWasInside = navDisclosure.contains(document.activeElement);
        navDisclosure.open = false;
        if (focusWasInside) navSummary.focus({preventScroll:true});
      }

      if (link.hasAttribute('data-admin-filter')) {
        const filter = document.getElementById('admin-article-filter');
        if (filter) {
          filter.value = link.dataset.adminFilter;
          document.getElementById('filter').value = '';
          filter.dispatchEvent(new Event('change'));
        }
      }
      if (link.hasAttribute('data-admin-create')) {
        document.getElementById('new-article')?.click();
        return;
      }
      if (!link.closest('.admin-nav')) {
        const tab = tabs.find(item => item.dataset.adminTab === link.dataset.adminTab);
        if (pocket.matches && !navDisclosure.open) navSummary.focus({preventScroll:true});
        else tab?.focus({preventScroll:true});
      }
      // Returning to a module preserves its last viewport position.
    });
    const sync = () => activate(location.hash.slice(1));
    // Keep native navigation links and ordinary keyboard Tab order. Arrow keys
    // provide a fast, optional way to move between management destinations.
    shell.querySelector('.admin-nav').addEventListener('keydown',event=>{
      if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
      const index=tabs.indexOf(event.target.closest('[data-admin-tab]'));
      if(index<0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)return;
      event.preventDefault();
      const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:
        (index+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1)+tabs.length)%tabs.length;
      tabs[next].focus();
    });
    window.addEventListener('beforeunload',event=>{if([...dirtyForms].some(form=>form.isConnected)){event.preventDefault();event.returnValue='';}});
    window.addEventListener('popstate',sync);
    window.addEventListener('hashchange',sync);
    // Login may reveal a directly linked chapter panel after scripts load.
    if (shell.hidden) new MutationObserver(sync).observe(shell,{attributes:true,attributeFilter:['hidden']});
    sync();
  }
})();

/* Diagnostics polls only while the owner console is visible; one request at a time. */
(() => {
  const shell=document.querySelector('.admin-shell[data-unified]');
  const panel=document.getElementById('admin-diagnostics');
  if(!shell||!panel)return;
  const status=panel.querySelector('[data-diag-status]'),content=panel.querySelector('[data-diag-content]'),button=panel.querySelector('[data-diag-refresh]'),summary=shell.querySelector('[data-diag-summary]');
  let timer,request,last=null,unauthorized=false;
  const visible=()=>!shell.hidden&&!document.hidden&&!unauthorized;
  const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
  function render(data){
    const opened=new Set([...content.querySelectorAll('details[open]')].map(d=>d.dataset.key));
    const focused=document.activeElement;
    const key=focused?.closest('details')?.dataset.key;
    const focusedTag=focused?.matches('summary')?'summary':focused?.matches('a')?'a':null;
    const fragment=document.createDocumentFragment(),stats=el('div',undefined,'monitor-health-grid');
    const groups=[['需要处理',data.issues.filter(i=>i.state==='需要处理').length],['需要关注',data.issues.filter(i=>i.state==='需要关注'||i.state==='数据不可用').length],['等待恢复',data.issues.filter(i=>i.state==='等待恢复').length],['已暂停',data.issues.filter(i=>i.state==='已暂停').length]];
    for(const [label,n] of groups){const box=el('div');box.append(el('span',label),el('strong',String(n)));stats.append(box);}fragment.append(stats);
    const list=el('ul',undefined,'admin-records diagnostic-records');
    for(const issue of data.issues){
      const item=el('li'),detail=el('details');detail.dataset.key=[issue.stage,issue.title,issue.evidence].join('|');detail.open=opened.has(detail.dataset.key);
      const heading=el('summary');heading.append(el('span',issue.state,'diagnostic-state'),el('strong',issue.title),el('small',issue.stage+(issue.count===null?'':' · '+issue.count+' 项')));
      detail.append(heading,el('p','实际记录：'+issue.evidence),el('p','处理建议：'+issue.action));
      if(issue.at)detail.append(el('p','最近记录：'+new Date(issue.at*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'（北京时间）','hint'));
      const link=el('a','查看对应模块','admin-button');link.href=issue.href;if(issue.href.startsWith('#'))link.dataset.adminTab=issue.href.slice(1);detail.append(link);item.append(detail);list.append(item);
    }
    if(!data.issues.length)list.append(el('li','本次已取得的运行记录未发现待关注事项。'));
    fragment.append(list);content.replaceChildren(fragment);
    if(focusedTag&&key)[...content.querySelectorAll('details')].find(d=>d.dataset.key===key)?.querySelector(focusedTag)?.focus({preventScroll:true});
    const count=groups[0][1]+groups[1][1];
    summary.textContent='故障诊断 · '+(count?count+' 项待关注':data.partial?'数据待核对':'无待关注事项')+(groups[2][1]?' · '+groups[2][1]+' 项等待恢复':'');
  }
  async function refresh(){
    clearTimeout(timer);if(!visible()||request)return;
    const controller=new AbortController();request=controller;
    const timeout=setTimeout(()=>controller.abort(),12000);
    button.disabled=true;button.textContent='检测中…';status.dataset.state='loading';status.textContent=last?'正在检测 · 保留上次结果':'正在读取运行记录…';
    try{
      const response=await fetch('/api/studio/library/diagnostics',{cache:'no-store',signal:controller.signal});
      if(response.status===401||response.status===403){unauthorized=true;content.replaceChildren();last=null;summary.textContent='故障诊断 · 请重新登录';throw Error('登录已失效，请重新登录。');}
      if(!response.ok)throw Error('HTTP '+response.status);
      const data=await response.json();if(controller.signal.aborted||!visible())return;
      if(!Array.isArray(data.issues))throw Error('诊断响应异常');
      last=data;render(data);status.dataset.state=data.partial?'partial':'ready';status.textContent=data.environment+' · '+new Date(data.generatedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'（北京时间）'+(data.partial?' · 部分数据不可用':' · 已检测');
    }catch(error){if(!visible()&&!unauthorized)return;status.dataset.state='error';status.textContent=(last?'检测失败，保留上次结果：':'检测暂不可用：')+error.message;if(!unauthorized)summary.textContent='故障诊断 · 检测失败';}
    finally{clearTimeout(timeout);request=null;button.disabled=false;button.textContent='重新检测';if(visible())timer=setTimeout(refresh,60000);}
  }
  function sync(){if(visible()){if(!request){clearTimeout(timer);if(!last||!panel.hidden)refresh();else timer=setTimeout(refresh,60000);}}else{clearTimeout(timer);request?.abort();}}
  button.addEventListener('click',refresh);
  new MutationObserver(sync).observe(shell,{attributes:true,attributeFilter:['hidden']});
  new MutationObserver(sync).observe(panel,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('visibilitychange',sync);
  window.addEventListener('pagehide',()=>{clearTimeout(timer);request?.abort();});
  window.addEventListener('pageshow',sync);sync();
})();

/* Explicit balance refresh only, with previous result retained on failure. */
document.addEventListener('click',async event=>{
 const button=event.target.closest('[data-balance-refresh]');if(!button||button.disabled)return;
 const panel=button.closest('.provider-funding'),status=panel.querySelector('[data-balance-status]'),content=panel.querySelector('[data-balance-content]');
 button.disabled=true;button.textContent='查询中…';status.textContent='正在查询官方余额…';panel.setAttribute('aria-busy','true');
 try{const response=await fetch('/api/studio/library/deepseek-balance',{cache:'no-store',signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error(response.status===401?'登录已失效，请重新登录。':'读取失败（HTTP '+response.status+'）');
 const data=await response.json();if(data.error)throw Error(data.error);if(!Array.isArray(data.balances)||!data.balances.length)throw Error('余额响应异常。');
 const grid=document.createElement('div');grid.className='monitor-health-grid';for(const balance of data.balances){for(const [label,value] of [['可用余额',balance.total],['赠金余额',balance.granted],['充值余额',balance.toppedUp]]){const item=document.createElement('div'),caption=document.createElement('span'),number=document.createElement('strong');caption.textContent=label+' · '+balance.currency;number.textContent=value;item.append(caption,number);grid.append(item);}}
 content.replaceChildren(grid);status.textContent=(data.available?'API 余额可用':'API 余额不足')+' · '+new Date(data.generatedAt).toLocaleString('zh-CN');
 }catch(error){status.textContent=(content.childElementCount?'保留上次余额 · ':'')+error.message;}finally{button.disabled=false;button.textContent='刷新余额';panel.removeAttribute('aria-busy');}
});
