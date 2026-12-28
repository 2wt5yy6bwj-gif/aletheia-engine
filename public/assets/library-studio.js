const libraryMessage = document.querySelector('#library-status');
if (libraryMessage) {
try {
libraryMessage.textContent = sessionStorage.getItem('aletheia-library-status') ?? '';
sessionStorage.removeItem('aletheia-library-status');

} catch { libraryMessage.textContent = ''; }

document.addEventListener('submit', async event => {
  const form = event.target;
  const { action, id, revision, confirm: confirmation } = form.dataset;
  if (!action || form.hasAttribute?.('data-batch')) return;
  event.preventDefault();
  if (confirmation && !window.confirm(confirmation)) return;
  const button = form.querySelector('button[type=submit]');
  if(form.dataset.saving)return;
  form.dataset.saving='true';
  if (button) button.disabled = true;
  libraryMessage.textContent = '正在处理…';
  try {
  const payload = Object.fromEntries(new FormData(form));
  if (id) payload.id = id;
  if (revision) payload.revision = Number(revision);
  if (payload.version) payload.version = Number(payload.version);
  payload.confirmed = form.elements.confirmed?.checked === true;
    const response = await fetch('/api/studio/library/' + action, {
      method: 'POST', signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const result = response.headers.get('content-type')?.includes('json') ? await response.json().catch(()=>null) : null;
    const message={401:'登录已过期，请重新登录。',403:'当前账号无操作权限。',409:'数据已更新，请先核对最新版本。',429:'操作频繁，请稍后重试。'}[response.status];
    if(message)throw Error(message);
    if(!result||typeof result!=='object')throw Error('响应异常，请先核对操作结果。');
    if (!response.ok) throw new Error(result.error ?? '操作失败。');
    libraryMessage.textContent = result.result||'已保存。';
    form.dispatchEvent(new CustomEvent('console:changed',{bubbles:true,detail:{panel:form.closest('.admin-panel')?.id}}));
    if(!form.closest('.admin-shell')){
      const link=document.createElement('a');
      link.href=location.href;link.textContent=' 查看最新数据';
      libraryMessage.append(link);
    }
  } catch (error) {
    libraryMessage.textContent = ['TimeoutError','TypeError'].includes(error.name)?'连接超时或中断，请先核对结果，避免重复提交。':error.message;
    libraryMessage.scrollIntoView({ block: 'nearest' });
  } finally {
    delete form.dataset.saving;
    if (button) button.disabled = false;
  }
});
}
