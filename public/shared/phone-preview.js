'use strict';
window.startPhonePreview = function ({apply, visibility, stop, template = 'party'}) {
  const key = location.hash.slice(1);
  const badge = document.createElement('div');
  badge.className = 'phone-badge';
  badge.textContent = '正在读取预览…';
  document.body.append(badge);
  visibility(false);
  const finalActions = document.querySelector('.finale-actions');
  if (finalActions) finalActions.hidden = true;
  document.addEventListener('click', event => {
    const hash = event.target.closest('a[href^="#"]')?.hash;
    const section = hash && document.getElementById(hash.slice(1));
    if (section) { event.preventDefault(); section.scrollIntoView(); }
  });
  let version = '', ended = false, timer, expiry, fetching = false;
  let delay = 5000;
  function finish() {
    ended = true;
    clearTimeout(timer);
    clearTimeout(expiry);
    stop();
    document.querySelectorAll('dialog[open]').forEach(d=>d.close());
    visibility(false);
    badge.textContent = '预览已结束，请在配置台重新扫码。';
    badge.classList.add('ended');
  }
  async function refresh() {
    if (ended || fetching || document.hidden) return;
    fetching = true;
    clearTimeout(timer);
    try {
      const response = await fetch('/api/party-preview',{
        cache:'no-store', headers:{'x-party-preview':key,'x-party-version':version}
      });
      if (ended) return;
      if (response.status === 410 || response.status === 403 || response.status === 404) return finish();
      if (!response.ok) throw new Error();
      if (response.status === 204) delay = Math.min(30000, delay * 1.6);
      else {
        delay = 5000;
        const data = await response.json();
        if (ended) return;
        if ((data.template || 'party') !== template) return finish();
        clearTimeout(expiry);
        expiry = setTimeout(finish,Math.max(0,data.expires - Date.now()));
        visibility(true);
        apply(data.config, data.template || 'party');
        version = String(data.version);
      }
      badge.textContent = '仅预览 · 已同步';
    } catch {
      badge.textContent = '连接中断，正在重试…';
    } finally {
      fetching = false;
      if (!ended && !document.hidden) timer = setTimeout(refresh,delay);
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(timer); return; }
    refresh();
  });
  window.addEventListener('pageshow',refresh);
  if (/^[a-f0-9]{48}$/.test(key)) refresh();
  else finish();
};
