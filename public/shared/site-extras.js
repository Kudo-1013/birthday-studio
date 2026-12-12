(function (root) {
  'use strict';

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function formatUnlockDate(iso) {
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const pad = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return '';
    }
  }

  function renderAccessGate(lockData, { slug, template = 'party', onUnlocked }) {
    const existing = document.getElementById('sx-access-gate');
    if (existing) existing.remove();

    const gate = el('div', 'sx-gate' + (template === 'letter' ? ' is-letter' : ''));
    gate.id = 'sx-access-gate';
    const card = el('div', 'sx-gate-card');
    gate.appendChild(card);

    let timerId = null;

    function destroy() {
      if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }
      gate.remove();
    }

    function showScheduled(data) {
      card.textContent = '';
      const who = data.recipientName ? `致 ${data.recipientName}` : '一份尚未拆封的生日心意';
      card.appendChild(el('p', 'sx-gate-kicker', 'SCHEDULED SURPRISE'));
      card.appendChild(el('h1', 'sx-gate-title', data.lockTitle || `${who}，惊喜即将开启`));
      card.appendChild(el('p', 'sx-gate-desc', data.lockHint || '送礼人设定了专属拆封时间，等倒计时归零，这份生日页面将为你自动解锁。'));

      const cd = el('div', 'sx-countdown');
      const labels = ['天', '时', '分', '秒'];
      const nums = labels.map(lb => {
        const cell = el('div', 'sx-cd-cell');
        const num = el('span', 'sx-cd-num', '00');
        const lab = el('span', 'sx-cd-label', lb);
        cell.appendChild(num);
        cell.appendChild(lab);
        cd.appendChild(cell);
        return num;
      });
      card.appendChild(cd);

      const unlockText = formatUnlockDate(data.unlockAt);
      const meta = el('p', 'sx-gate-meta', unlockText ? `预计解锁时间：${unlockText}` : '');
      card.appendChild(meta);

      const targetMs = Date.parse(data.unlockAt);
      const serverNowMs = Date.parse(data.serverNow || '') || Date.now();
      const skewMs = serverNowMs - Date.now();
      let refreshing = false;

      async function checkUnlock() {
        if (refreshing) return;
        refreshing = true;
        meta.textContent = '时间到了，正在为你开启惊喜…';
        try {
          const res = await fetch(`/api/sites/${encodeURIComponent(slug)}?t=${Date.now()}`, { cache: 'no-store' });
          const next = await res.json();
          if (res.ok && !next.locked) {
            destroy();
            if (typeof onUnlocked === 'function') onUnlocked(next, '');
            return;
          }
          if (res.ok && next.locked && next.lockType === 'passcode') {
            if (timerId) clearInterval(timerId);
            showPasscode(next);
            return;
          }
          refreshing = false;
        } catch {
          refreshing = false;
          meta.textContent = '时间已到，请刷新页面开启惊喜。';
        }
      }

      function tick() {
        const now = Date.now() + skewMs;
        const diff = Math.max(0, targetMs - now);
        const totalSec = Math.floor(diff / 1000);
        const days = Math.floor(totalSec / 86400);
        const hours = Math.floor((totalSec % 86400) / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        const secs = totalSec % 60;
        const pad = n => String(n).padStart(2, '0');
        nums[0].textContent = String(days).padStart(2, '0');
        nums[1].textContent = pad(hours);
        nums[2].textContent = pad(mins);
        nums[3].textContent = pad(secs);
        if (diff <= 0) {
          if (timerId) {
            clearInterval(timerId);
            timerId = null;
          }
          checkUnlock();
        }
      }

      tick();
      timerId = setInterval(tick, 1000);
    }

    function showPasscode(data) {
      card.textContent = '';
      const who = data.recipientName ? `致 ${data.recipientName}` : '私密生日页面';
      card.appendChild(el('p', 'sx-gate-kicker', 'PRIVATE ACCESS'));
      card.appendChild(el('h1', 'sx-gate-title', data.lockTitle || `${who}，请输入访问口令`));
      card.appendChild(el('p', 'sx-gate-desc', '送礼人为这份生日礼物设置了专属口令，输入后即可拆封查看。'));

      if (data.passcodeHint) {
        card.appendChild(el('p', 'sx-gate-hint', `提示：${data.passcodeHint}`));
      }

      const form = el('form', 'sx-passcode-form');
      const input = el('input', 'sx-passcode-input');
      input.type = 'text';
      input.maxLength = 8;
      input.autocomplete = 'one-time-code';
      input.placeholder = '输入口令';
      input.setAttribute('aria-label', '访问口令');

      const btn = el('button', 'sx-btn', '拆封打开');
      btn.type = 'submit';

      const errEl = el('p', 'sx-gate-error', '');

      form.appendChild(input);
      form.appendChild(btn);
      form.appendChild(errEl);
      card.appendChild(form);

      setTimeout(() => {
        try { input.focus(); } catch {}
      }, 60);

      form.addEventListener('submit', async e => {
        e.preventDefault();
        const code = input.value.trim();
        if (!code) {
          errEl.textContent = '请先输入访问口令。';
          input.focus();
          return;
        }
        errEl.textContent = '';
        btn.disabled = true;
        btn.textContent = '正在核验…';
        try {
          const res = await fetch(`/api/sites/${encodeURIComponent(slug)}/unlock`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passcode: code })
          });
          const result = await res.json();
          if (!res.ok) {
            if (result.locked && result.lockType === 'scheduled') {
              showScheduled(result);
              return;
            }
            errEl.textContent = result.error || '口令不对哦，再试一次。';
            btn.disabled = false;
            btn.textContent = '拆封打开';
            input.select();
            return;
          }
          destroy();
          if (typeof onUnlocked === 'function') {
            onUnlocked(result, result.unlockToken || '');
          }
        } catch {
          errEl.textContent = '网络异常，请稍后再试。';
          btn.disabled = false;
          btn.textContent = '拆封打开';
        }
      });
    }

    if (lockData.lockType === 'scheduled') {
      showScheduled(lockData);
    } else {
      showPasscode(lockData);
    }

    document.body.appendChild(gate);
    return { destroy };
  }

  function buildReplyForm({ slug, prompt, defaultAuthor = '', template = 'party', unlockToken = '', onSubmitted }) {
    const wrap = el('div', '');
    wrap.appendChild(el('h3', '', '给送礼人留一句话'));
    wrap.appendChild(el('p', 'sx-reply-sub', prompt || '看完这份专属生日礼物，写下你想对 TA 说的话，会悄悄送到 TA 的后台。'));

    const form = el('form', 'sx-reply-form');
    const authorInput = el('input', 'sx-reply-input');
    authorInput.type = 'text';
    authorInput.maxLength = 24;
    authorInput.placeholder = '你的署名（可选，默认“寿星”）';
    if (defaultAuthor) authorInput.value = defaultAuthor;

    const msgInput = el('textarea', 'sx-reply-textarea');
    msgInput.maxLength = 500;
    msgInput.placeholder = '写下你的回复、愿望或悄悄话…';

    const foot = el('div', 'sx-reply-foot');
    const status = el('p', 'sx-reply-status', '');
    const submitBtn = el('button', 'sx-btn' + (template === 'letter' ? ' is-letter' : ''), '发送回信');
    submitBtn.type = 'submit';
    submitBtn.style.height = '40px';
    submitBtn.style.padding = '0 20px';

    foot.appendChild(status);
    foot.appendChild(submitBtn);
    form.appendChild(authorInput);
    form.appendChild(msgInput);
    form.appendChild(foot);
    wrap.appendChild(form);

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const message = msgInput.value.trim();
      const author = authorInput.value.trim();
      status.className = 'sx-reply-status';
      if (message.length < 2) {
        status.className = 'sx-reply-status is-err';
        status.textContent = '请至少写下 2 个字再发送。';
        msgInput.focus();
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = '正在寄出…';
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (unlockToken) headers['x-site-unlock'] = unlockToken;
        const res = await fetch(`/api/sites/${encodeURIComponent(slug)}/replies`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ author, message })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '发送失败，请稍后重试。');
        msgInput.value = '';
        status.className = 'sx-reply-status is-ok';
        status.textContent = data.message || '回信已送达！';
        submitBtn.textContent = '再写一条';
        if (typeof onSubmitted === 'function') onSubmitted(data.reply);
      } catch (err) {
        status.className = 'sx-reply-status is-err';
        status.textContent = err.message || '网络异常，发送失败。';
        submitBtn.textContent = '发送回信';
      } finally {
        submitBtn.disabled = false;
      }
    });

    return wrap;
  }

  function mountReplyCard(container, options) {
    if (!container) return null;
    const old = container.querySelector('.sx-reply-card');
    if (old) old.remove();
    const card = el('div', 'sx-reply-card');
    card.appendChild(buildReplyForm(options));
    container.appendChild(card);
    return card;
  }

  function openReplyModal(options) {
    const existing = document.getElementById('sx-reply-modal');
    if (existing) existing.remove();

    const backdrop = el('div', 'sx-modal-backdrop');
    backdrop.id = 'sx-reply-modal';
    const box = el('div', 'sx-modal-box');
    const closeBtn = el('button', 'sx-modal-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.addEventListener('click', () => backdrop.remove());
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) backdrop.remove();
    });

    box.appendChild(closeBtn);
    box.appendChild(buildReplyForm({
      ...options,
      onSubmitted: reply => {
        if (typeof options.onSubmitted === 'function') options.onSubmitted(reply);
      }
    }));
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);
  }

  function loadImg(src) {
    return new Promise(resolve => {
      if (!src) return resolve(null);
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => resolve(im);
      im.onerror = () => resolve(null);
      im.src = src;
    });
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function wrapLines(ctx, text, maxWidth, maxLines) {
    const chars = Array.from(String(text || ''));
    const lines = [];
    let current = '';
    for (const ch of chars) {
      if (ch === '\n') {
        lines.push(current);
        current = '';
        continue;
      }
      const next = current + ch;
      if (ctx.measureText(next).width > maxWidth && current) {
        lines.push(current);
        current = ch;
        if (lines.length >= maxLines) break;
      } else {
        current = next;
      }
    }
    if (current && lines.length < maxLines) lines.push(current);
    return lines;
  }

  async function renderInvitationPosterDataUrl({
    template = 'party',
    recipient = '',
    sender = '',
    subtitle = '',
    shareUrl = '',
    qrDataUrl = '',
    coverUrl = '',
    unlockAt = '',
    passcodeEnabled = false,
    passcodeHint = ''
  }) {
    const W = 750;
    const H = 1200;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const isLetter = template === 'letter';
    const palette = isLetter
      ? {
          bg: '#f4efe6',
          card: '#fbf8f2',
          ink: '#221d18',
          muted: '#6e6256',
          accent: '#b63b33',
          hairline: 'rgba(34,29,24,0.14)',
          brand: '岁岁信笺 · BIRTHDAY LETTER'
        }
      : {
          bg: '#faf4eb',
          card: '#ffffff',
          ink: '#2d2522',
          muted: '#7a6c65',
          accent: '#9b485d',
          hairline: 'rgba(45,37,34,0.12)',
          brand: '星愿派对 · BIRTHDAY PARTY'
        };

    // Paper background
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, W, H);

    // Subtle framed editorial border
    drawRoundedRect(ctx, 36, 36, W - 72, H - 72, 28);
    ctx.fillStyle = palette.card;
    ctx.fill();
    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Inner hairline frame
    drawRoundedRect(ctx, 52, 52, W - 104, H - 104, 20);
    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Top kicker
    ctx.fillStyle = palette.accent;
    ctx.font = '600 18px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(palette.brand, W / 2, 114);

    // Cover visual area
    const [coverImg, qrImg] = await Promise.all([loadImg(coverUrl), loadImg(qrDataUrl)]);
    const photoX = 96;
    const photoY = 148;
    const photoW = W - 192;
    const photoH = 380;

    ctx.save();
    drawRoundedRect(ctx, photoX, photoY, photoW, photoH, 18);
    ctx.clip();
    if (coverImg) {
      const scale = Math.max(photoW / coverImg.width, photoH / coverImg.height);
      const dw = coverImg.width * scale;
      const dh = coverImg.height * scale;
      ctx.drawImage(coverImg, photoX + (photoW - dw) / 2, photoY + (photoH - dh) / 2, dw, dh);
    } else {
      const grad = ctx.createLinearGradient(photoX, photoY, photoX + photoW, photoY + photoH);
      if (isLetter) {
        grad.addColorStop(0, '#efe6d8');
        grad.addColorStop(1, '#e5d5c3');
      } else {
        grad.addColorStop(0, '#f5e8ea');
        grad.addColorStop(1, '#f0e5d7');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(photoX, photoY, photoW, photoH);

      // Minimalist cake & star emblem
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(W / 2, photoY + photoH / 2 - 10, 68, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = palette.accent;
      ctx.font = 'italic 400 48px Georgia, "Noto Serif SC", serif';
      ctx.textAlign = 'center';
      ctx.fillText('Happy', W / 2, photoY + photoH / 2 - 14);
      ctx.fillText('Birthday', W / 2, photoY + photoH / 2 + 34);
    }
    ctx.restore();

    // Main title
    const who = (recipient || '').trim();
    const titleText = who ? `致 ${who} 的生日邀请函` : '一份专属于你的生日惊喜';
    ctx.fillStyle = palette.ink;
    ctx.font = '600 38px Georgia, "Noto Serif SC", "Songti SC", serif';
    ctx.textAlign = 'center';
    ctx.fillText(titleText, W / 2, 598);

    // Subtitle / wish line
    const note = (subtitle || '').trim() || '打开这个只属于你的小小页面，里面藏着为你准备的祝福、回忆与仪式感。';
    ctx.fillStyle = palette.muted;
    ctx.font = '400 23px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    const lines = wrapLines(ctx, note, W - 180, 3);
    lines.forEach((line, i) => {
      ctx.fillText(line, W / 2, 650 + i * 36);
    });

    // Optional unlock / passcode notice line
    const notices = [];
    if (unlockAt) {
      const formatted = formatUnlockDate(unlockAt);
      if (formatted) notices.push(`定时拆封：${formatted}`);
    }
    if (passcodeEnabled) {
      notices.push(passcodeHint ? `含访问口令（提示：${passcodeHint}）` : '已设置专属访问口令');
    }
    if (notices.length) {
      const badgeY = 774;
      ctx.fillStyle = palette.accent;
      ctx.font = '500 20px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.fillText(notices.join(' · '), W / 2, badgeY);
    }

    // Divider line
    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(96, 822);
    ctx.lineTo(W - 96, 822);
    ctx.stroke();

    // QR Code block + instructions
    const qrSize = 200;
    const qrX = 110;
    const qrY = 860;
    drawRoundedRect(ctx, qrX - 10, qrY - 10, qrSize + 20, qrSize + 20, 14);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = 1;
    ctx.stroke();
    if (qrImg) {
      ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);
    }

    ctx.textAlign = 'left';
    ctx.fillStyle = palette.ink;
    ctx.font = '600 25px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText('长按识别二维码拆封', qrX + qrSize + 36, qrY + 56);

    ctx.fillStyle = palette.muted;
    ctx.font = '400 20px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText('建议在手机浏览器中打开', qrX + qrSize + 36, qrY + 94);
    ctx.fillText('开启声音体验更佳', qrX + qrSize + 36, qrY + 126);

    if (sender) {
      ctx.fillStyle = palette.accent;
      ctx.font = '500 21px Georgia, "Noto Serif SC", serif';
      ctx.fillText(`From ${sender}`, qrX + qrSize + 36, qrY + 178);
    }

    // Bottom short link
    if (shareUrl) {
      ctx.textAlign = 'center';
      ctx.fillStyle = palette.muted;
      ctx.font = '400 18px ui-monospace, SFMono-Regular, Menlo, monospace';
      const displayUrl = shareUrl.length > 52 ? shareUrl.slice(0, 49) + '…' : shareUrl;
      ctx.fillText(displayUrl, W / 2, H - 78);
    }

    return canvas.toDataURL('image/png');
  }

  async function openPosterModal(options) {
    const existing = document.getElementById('sx-poster-modal');
    if (existing) existing.remove();

    const backdrop = el('div', 'sx-modal-backdrop');
    backdrop.id = 'sx-poster-modal';
    const box = el('div', 'sx-modal-box');

    const closeBtn = el('button', 'sx-modal-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.addEventListener('click', () => backdrop.remove());
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) backdrop.remove();
    });

    const head = el('div', 'sx-poster-head');
    head.appendChild(el('h3', '', '专属生日邀请函海报'));
    head.appendChild(el('p', '', '长按图片或点击下方按钮保存到手机，直接发给寿星拆封。'));

    const preview = el('div', 'sx-poster-preview');
    const loadingMsg = el('p', '', '正在绘制高清邀请函海报…');
    loadingMsg.style.cssText = 'text-align:center;padding:80px 20px;margin:0;color:#776a62;font-size:13.5px';
    preview.appendChild(loadingMsg);

    const actions = el('div', 'sx-poster-actions');
    const closeGhost = el('button', 'sx-btn sx-btn-ghost', '关闭');
    closeGhost.type = 'button';
    closeGhost.addEventListener('click', () => backdrop.remove());

    const dlBtn = el('button', 'sx-btn' + (options.template === 'letter' ? ' is-letter' : ''), '保存高清海报 (PNG)');
    dlBtn.type = 'button';
    dlBtn.disabled = true;

    actions.appendChild(closeGhost);
    actions.appendChild(dlBtn);

    box.appendChild(closeBtn);
    box.appendChild(head);
    box.appendChild(preview);
    box.appendChild(actions);
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);

    try {
      const dataUrl = await renderInvitationPosterDataUrl(options || {});
      preview.textContent = '';
      const img = document.createElement('img');
      img.src = dataUrl;
      img.alt = '专属生日邀请函海报';
      preview.appendChild(img);

      dlBtn.disabled = false;
      dlBtn.addEventListener('click', () => {
        const a = document.createElement('a');
        a.href = dataUrl;
        const safeName = String(options.recipient || options.slug || 'birthday').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '');
        a.download = `birthday-invitation-${safeName || 'poster'}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      });
    } catch {
      loadingMsg.textContent = '海报生成失败，请稍后重试。';
    }
  }

  root.SiteExtras = {
    renderAccessGate,
    mountReplyCard,
    openReplyModal,
    openPosterModal,
    formatUnlockDate
  };
})(window);
