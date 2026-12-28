'use strict';

(() => {
  const libraryMessage = document.querySelector('#library-status');
  if (!libraryMessage) return;

  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.hasAttribute?.('data-batch')) return;
    const { action, confirm: confirmation } = form.dataset;
    event.preventDefault();
    event.stopImmediatePropagation();
    const entries = new FormData(form).getAll('entry');
    if (!entries.length || entries.length>10) {
      libraryMessage.textContent = '请选择 1–10 条记录。';
      libraryMessage.scrollIntoView({block:'nearest'});
      return;
    }
    if (confirmation && !window.confirm(confirmation)) return;
    const button = form.querySelector('button[type=submit]');
    if (button) button.disabled = true;
    libraryMessage.textContent = '正在处理…';
    const payload = Object.fromEntries(new FormData(form));
    payload.entries = entries;
    delete payload.entry;
    try {
      const response = await fetch('/api/studio/library/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? '操作失败。');
      const successes = result.items.filter(item=>item.ok).length;
      const summary = '已更新 '+successes+' / '+result.items.length+' 条记录。';
      const failures = result.items.filter(item=>!item.ok);
      if (failures.length) {
        libraryMessage.textContent = summary+' '+failures.map(item=>{
          const input = [...form.querySelectorAll('input[name=entry]')].find(input=>input.value.startsWith(item.id+':'));
          return (input?.getAttribute('aria-label')?.slice(3)||item.id)+'：'+item.error;
        }).join('；')+'。重新载入后可核对最新版本。';
        for (const input of form.querySelectorAll('input[name=entry]')) {
          if (result.items.some(item=>item.ok&&input.value.startsWith(item.id+':'))) {
            input.checked = false;
            input.disabled = true;
          }
        }
        libraryMessage.scrollIntoView({block:'nearest'});
        return;
      }
      if (form.closest('[data-unified]')) {
        libraryMessage.textContent = summary;
        form.dispatchEvent(new CustomEvent('console:changed',{bubbles:true,detail:{panel:'admin-items'}}));
      } else {
        try { sessionStorage.setItem('aletheia-library-status', summary); } catch { /* Optional flash message. */ }
        location.reload();
      }
    } catch (error) {
      libraryMessage.textContent = error.message;
      libraryMessage.scrollIntoView({ block: 'nearest' });
    } finally {
      if (button) button.disabled = false;
    }
  }, true);

  document.addEventListener('click', event=>{
    const button = event.target.closest('[data-preview-width]');
    if (!button) return;
    const container = button.closest('[data-library-preview]');
    let frame = container.querySelector('iframe');
    if (!frame) {
      frame = document.createElement('iframe');
      frame.title = '馆藏阅读预览';
      frame.className = 'admin-console-preview';
      frame.src = container.dataset.previewUrl;
      container.append(frame);
    }
    frame.dataset.width = button.dataset.previewWidth;
    for (const action of container.querySelectorAll('button')) action.setAttribute('aria-pressed',String(action===button));
  });
})();
