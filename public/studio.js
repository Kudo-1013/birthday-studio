(function () {
  'use strict';

  const schema = window.BIRTHDAY_SCHEMA;
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const TOKEN_KEY = 'birthday_studio_access_token';

  let accessToken = '';
  let config = schema.normalizePartyConfig(schema.DEFAULT_PARTY_CONFIG);
  let sessionMeta = {
    published: false,
    publishCount: 0,
    maxPublishes: 2,
    remainingPublishes: 2,
    publishLocked: false,
    recoveryCode: '',
    slug: '',
    publishedUrl: '',
    qrDataUrl: '',
    publishedAt: null
  };

  function isLocked() {
    return Boolean(sessionMeta && (sessionMeta.publishLocked || sessionMeta.takenDown));
  }

  function syncPublishQuotaUI() {
    const count = Number(sessionMeta.publishCount || 0);
    const maxPub = Number(sessionMeta.maxPublishes || 2);
    const remaining = Math.max(0, maxPub - count);
    const badge = $('#publish-rule-badge');
    if (badge) {
      if (isLocked()) {
        badge.textContent = `云端同步 · 已用完 ${maxPub} 次发布机会（已锁定）`;
      } else if (count > 0) {
        badge.textContent = `云端同步 · 已发布 · 剩余 ${remaining} 次修改更新机会`;
      } else {
        badge.textContent = `云端同步 · 剩余 ${remaining} 次发布机会`;
      }
    }
    const recBtn = $('#copy-recovery-code-btn');
    const recText = $('#recovery-code-text');
    if (recBtn && recText) {
      if (sessionMeta.recoveryCode) {
        recText.textContent = sessionMeta.recoveryCode;
        recBtn.hidden = false;
      } else {
        recBtn.hidden = true;
      }
    }
    const viewBtn = $('#open-published-btn');
    if (viewBtn) {
      if (count > 0 && sessionMeta.publishedUrl) {
        viewBtn.href = sessionMeta.publishedUrl;
        viewBtn.hidden = false;
      } else {
        viewBtn.hidden = true;
      }
    }
  }
  let previewReady = false;
  let saveTimer = null;
  let currentDevice = 'mobile';
  let lastCustomMusic = { src: '', title: '' };
  let pendingUploads = 0;
  let isPublishing = false;
  let serverDraftVersion = 0;
  let localDraftVersion = 0;
  let hasVersionConflict = false;
  let activeDraftAbort = null;
  let activeDraftPromise = null;
  const tabSessionId = 'tab_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);

  const LETTER_MAX_PARAGRAPHS = schema.LETTER_MAX_PARAGRAPHS || 80;
  const LETTER_MAX_PARAGRAPH_CHARS = schema.LETTER_MAX_PARAGRAPH_CHARS || 5000;
  const LETTER_MAX_TOTAL_CHARS = schema.LETTER_MAX_TOTAL_CHARS || 10000;

  function getLetterValidationError() {
    if (!config.showLetterSection || config.letterMode === 'image') return '';
    const paragraphs = Array.isArray(config.letter) ? config.letter : [];
    if (paragraphs.length > LETTER_MAX_PARAGRAPHS) {
      return `信件分段超出上限（当前 ${paragraphs.length} 段，最多 ${LETTER_MAX_PARAGRAPHS} 段），请合并部分空行或精简后再保存。`;
    }
    const overParaIdx = paragraphs.findIndex(p => String(p || '').length > LETTER_MAX_PARAGRAPH_CHARS);
    if (overParaIdx !== -1) {
      return `第 ${overParaIdx + 1} 段超出单段字数上限（${String(paragraphs[overParaIdx]).length} / ${LETTER_MAX_PARAGRAPH_CHARS} 字），请拆分为多段或精简。`;
    }
    const totalChars = paragraphs.reduce((acc, p) => acc + String(p || '').length, 0);
    if (totalChars > LETTER_MAX_TOTAL_CHARS) {
      return `信件总字数超出上限（当前 ${totalChars} 字，最多 ${LETTER_MAX_TOTAL_CHARS} 字），请适当精简以免发布截断。`;
    }
    return '';
  }

  function updateLetterLimitUI() {
    const paragraphs = Array.isArray(config.letter) ? config.letter : [];
    const totalChars = paragraphs.reduce((acc, p) => acc + String(p || '').length, 0);
    const countEl = $('#letter-char-count');
    if (countEl) {
      countEl.textContent = `${totalChars} / ${LETTER_MAX_TOTAL_CHARS} 字`;
    }
    const errText = getLetterValidationError();
    const errEl = $('#letter-limit-error');
    if (errEl) {
      errEl.textContent = errText;
      errEl.hidden = !errText;
    }
    return errText;
  }

  function updateUploadGuardUI() {
    const openBtn = $('#open-publish-btn');
    const confirmBtn = $('#confirm-publish-btn');
    const resetBtn = $('#reset-default-btn');
    const clearFilmBtn = $('#restore-sample-photos-btn');
    const reloadBtn = $('#reload-draft-btn');
    if (reloadBtn) reloadBtn.hidden = !hasVersionConflict;

    if (hasVersionConflict) {
      if (openBtn && !isLocked()) {
        openBtn.disabled = true;
        openBtn.textContent = '草稿已过期，请刷新同步';
      }
      if (confirmBtn && !isPublishing && !isLocked()) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = '草稿已在其他标签页更新，请先刷新同步';
      }
      if (resetBtn) resetBtn.disabled = true;
      if (clearFilmBtn) clearFilmBtn.disabled = true;
      return;
    }

    const letterErr = getLetterValidationError();
    if (letterErr) {
      if (openBtn && !isLocked()) {
        openBtn.disabled = true;
        openBtn.textContent = '信件超长，请先精简';
      }
      if (confirmBtn && !isPublishing && !isLocked()) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = '信件超出字数/分段限制，暂不可发布';
      }
      if (resetBtn) resetBtn.disabled = false;
      if (clearFilmBtn) clearFilmBtn.disabled = false;
      return;
    }

    const count = Number(sessionMeta.publishCount || 0);
    if (pendingUploads > 0) {
      setSaveBadge(`正在上传媒体 (${pendingUploads})…`, true);
      if (openBtn) {
        openBtn.disabled = true;
        openBtn.textContent = `等待上传完成 (${pendingUploads})…`;
      }
      if (confirmBtn && !isPublishing) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = `还有 ${pendingUploads} 个文件正在上传，请稍候…`;
      }
      if (resetBtn) resetBtn.disabled = true;
      if (clearFilmBtn) clearFilmBtn.disabled = true;
    } else {
      if (openBtn && !isLocked()) {
        openBtn.disabled = false;
        openBtn.textContent = count > 0 ? '重新发布更新（剩 1 次）' : '发布专属网址';
      }
      if (confirmBtn && !isPublishing && !isLocked()) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = count > 0 ? '确认更新并锁定（第 2 / 2 次）' : '确认发布（第 1 / 2 次）';
      }
      if (resetBtn) resetBtn.disabled = false;
      if (clearFilmBtn) clearFilmBtn.disabled = false;
    }
  }

  function markVersionConflict(latestServerVersion, message) {
    hasVersionConflict = true;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const verHint = Number.isInteger(latestServerVersion) ? `（最新版本 v${latestServerVersion}）` : '';
    setSaveBadge(`草稿已在其他标签页更新${verHint}，请刷新同步`, 'conflict');
    updateUploadGuardUI();
    const pubErr = $('#publish-error');
    if (pubErr && message) pubErr.textContent = message;
  }

  function clearVersionConflict() {
    hasVersionConflict = false;
    updateUploadGuardUI();
  }

  // Exact iPhone 18 Pro Max outer frame dimensions (440x956 logical screen + 9px bezel each side)
  const PHONE_OUTER_W = 458;
  const PHONE_OUTER_H = 974;

  function fitPhonePreview() {
    const stage = $('#preview-stage');
    const scaler = $('#phone-scaler');
    const shell = $('#preview-frame-shell');
    if (!stage || !scaler || !shell) return;
    if (currentDevice !== 'mobile') {
      scaler.classList.add('is-desktop-scaler');
      scaler.style.width = '';
      scaler.style.height = '';
      shell.style.transform = '';
      return;
    }
    scaler.classList.remove('is-desktop-scaler');
    const rect = stage.getBoundingClientRect();
    const availW = Math.max(240, rect.width - 36);
    const availH = Math.max(360, rect.height - 36);
    const scale = Math.min(1, availW / PHONE_OUTER_W, availH / PHONE_OUTER_H);
    scaler.style.width = `${Math.round(PHONE_OUTER_W * scale)}px`;
    scaler.style.height = `${Math.round(PHONE_OUTER_H * scale)}px`;
    shell.style.transform = `scale(${scale})`;
  }

  function isoToLocalInputValue(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function localInputValueToIso(val) {
    if (!val || typeof val !== 'string') return '';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString();
  }

  function ensureAccessConfig() {
    if (!config.access || typeof config.access !== 'object') {
      config.access = {
        unlockAt: '',
        lockTitle: '这份生日惊喜正在路上',
        lockHint: '时间一到，礼物就会为你亮起',
        passcodeEnabled: false,
        passcode: '',
        passcodeHint: '',
        replyEnabled: true,
        replyPrompt: '看完这份礼物，有什么想对我说的话吗？'
      };
    }
    return config.access;
  }

  function formatReplyTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  function renderRepliesInto(listSel, countSel) {
    const listEl = $(listSel);
    const countEl = $(countSel);
    const replies = Array.isArray(sessionMeta.replies) ? sessionMeta.replies : [];
    if (countEl) countEl.textContent = `(${replies.length})`;
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!replies.length) {
      const empty = document.createElement('p');
      empty.className = 'sx-inbox-empty';
      empty.textContent = sessionMeta.published
        ? '还没有收到寿星回信，等 TA 打开专属网址并留言后点击刷新即可查看。'
        : '发布专属网址后，寿星在页尾写下的回信会实时汇总到这里。';
      listEl.appendChild(empty);
      return;
    }
    replies.forEach(item => {
      const card = document.createElement('div');
      card.className = 'sx-inbox-item';

      const head = document.createElement('div');
      head.className = 'sx-inbox-item-head';

      const author = document.createElement('span');
      author.className = 'sx-inbox-author';
      author.textContent = item.author || '寿星';

      const time = document.createElement('span');
      time.className = 'sx-inbox-time';
      time.textContent = formatReplyTime(item.createdAt);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'sx-inbox-del';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        if (!accessToken || !item.id) return;
        delBtn.disabled = true;
        try {
          const res = await fetch(`/api/studio/replies/${encodeURIComponent(item.id)}`, {
            method: 'DELETE',
            headers: { 'x-access-token': accessToken }
          });
          if (res.ok) {
            sessionMeta.replies = (sessionMeta.replies || []).filter(r => r.id !== item.id);
            renderAllRepliesBoxes();
          } else {
            delBtn.disabled = false;
          }
        } catch {
          delBtn.disabled = false;
        }
      });

      head.append(author, time, delBtn);

      const msg = document.createElement('p');
      msg.className = 'sx-inbox-msg';
      msg.textContent = item.message || '';

      card.append(head, msg);
      listEl.appendChild(card);
    });
  }

  function renderAllRepliesBoxes() {
    renderRepliesInto('#studio-replies-list', '#studio-replies-count');
    renderRepliesInto('#locked-replies-list', '#locked-replies-count');
  }

  async function refreshStudioReplies(btnEl) {
    if (!accessToken) return;
    const oldText = btnEl ? btnEl.textContent : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = '刷新中…';
    }
    try {
      const res = await fetch('/api/studio/replies', {
        headers: { 'x-access-token': accessToken }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.replies)) {
        sessionMeta.replies = data.replies;
        renderAllRepliesBoxes();
      }
    } catch {
      // ignore network error
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = oldText;
      }
    }
  }

  function openPartyPosterModal() {
    if (!window.SiteExtras || typeof window.SiteExtras.openPosterModal !== 'function') return;
    const access = ensureAccessConfig();
    const firstPhoto = config.showFilmSection && config.filmPhotos.find(p => p.src && !p._uploading);
    window.SiteExtras.openPosterModal({
      template: 'party',
      recipient: config.recipient || '',
      sender: config.sender || '',
      subtitle: config.cardWishLine1 || config.finaleSubtext || '愿你新的一岁，被温柔与好运紧紧包围',
      shareUrl: sessionMeta.publishedUrl || '',
      qrDataUrl: sessionMeta.qrDataUrl || '',
      coverUrl: firstPhoto ? firstPhoto.src : '',
      unlockAt: access.unlockAt || '',
      passcodeEnabled: Boolean(access.passcodeEnabled && access.passcode),
      passcodeHint: access.passcodeHint || ''
    });
  }

  function showLockedPublishedView(meta) {
    $('#gate-screen').hidden = true;
    $('#studio-app').hidden = true;
    $('#published-screen').hidden = false;

    const isTakenDown = Boolean(meta.takenDown);
    const checkEl = $('#published-check-icon');
    const titleEl = $('#published-title');
    const descEl = $('#published-desc');
    const deliveryGrid = $('#locked-delivery-grid');
    const takedownBox = $('#locked-takedown-box');
    const repliesBox = $('#locked-replies-box');

    if (isTakenDown) {
      if (checkEl) checkEl.textContent = '!';
      if (titleEl) titleEl.textContent = '该专属生日网址已下架';
      if (descEl) descEl.textContent = '该定制页面已由商家下架并停止对外访问；原专属后缀已永久保留停用，不会分配给其他用户。';
      if (deliveryGrid) deliveryGrid.hidden = true;
      if (repliesBox) repliesBox.hidden = true;
      if (takedownBox) {
        takedownBox.hidden = false;
        const td = meta.takenDownAt ? new Date(meta.takenDownAt) : null;
        $('#locked-takedown-slug').textContent = meta.slug ? `/p/${meta.slug}` : '—';
        $('#locked-takedown-time').textContent = td && !Number.isNaN(td.getTime()) ? td.toLocaleString('zh-CN', { hour12: false }) : '已下架';
      }
      return;
    }

    if (checkEl) checkEl.textContent = '✓';
    if (titleEl) titleEl.textContent = '专属生日网站已正式发布';
    if (descEl) descEl.textContent = '本次定制的 2 次正式发布机会已全部使用，内容已锁定保护，无法再次修改。你可以随时在此复制网址、下载海报或查收寿星回信。';
    if (deliveryGrid) deliveryGrid.hidden = false;
    if (takedownBox) takedownBox.hidden = true;
    if (repliesBox) {
      repliesBox.hidden = false;
      renderAllRepliesBoxes();
    }

    $('#locked-full-url').value = meta.publishedUrl || '';
    $('#locked-visit-url').href = meta.publishedUrl || '#';
    if (meta.qrDataUrl) {
      $('#locked-qr-img').src = meta.qrDataUrl;
      $('#locked-download-qr').href = meta.qrDataUrl;
    }
    const d = meta.publishedAt ? new Date(meta.publishedAt) : null;
    $('#locked-pub-time').textContent = d && !Number.isNaN(d.getTime()) ? d.toLocaleString('zh-CN', { hour12: false }) : '刚刚';
  }

  // ==================== HELPERS ====================

  function getTokenFromUrlOrStorage() {
    const q = new URLSearchParams(location.hash.slice(1)).get('token') || new URLSearchParams(location.search).get('token');
    if (q) history.replaceState(null, '', location.pathname);
    if (q) return q.trim();
    return (localStorage.getItem(TOKEN_KEY) || '').trim();
  }

  function setSaveBadge(text, state = false) {
    const el = $('#save-status');
    el.textContent = text;
    el.classList.toggle('is-saving', state === true || state === 'saving');
    el.classList.toggle('is-conflict', state === 'conflict');
  }

  function syncPreview() {
    const iframe = $('#preview-iframe');
    if (!iframe || !iframe.contentWindow) return;
    iframe.contentWindow.postMessage({ type: 'PARTY_CONFIG_UPDATE', config }, location.origin);
  }

  function scrollPreviewTo(section) {
    const iframe = $('#preview-iframe');
    if (!iframe || !iframe.contentWindow || !section) return;
    iframe.contentWindow.postMessage({ type: 'PARTY_SCROLL_TO', section }, location.origin);
  }

  function scheduleSave() {
    syncPreview();
    if (hasVersionConflict) {
      setSaveBadge('草稿已在其他标签页更新，请先点击「刷新同步」后再修改', 'conflict');
      return;
    }
    const letterErr = updateLetterLimitUI();
    updateUploadGuardUI();
    if (letterErr) {
      clearTimeout(saveTimer);
      saveTimer = null;
      setSaveBadge('信件超出字数或分段上限，未保存', 'conflict');
      return;
    }
    localDraftVersion += 1;
    const versionToSend = localDraftVersion;
    setSaveBadge(pendingUploads > 0 ? `正在上传媒体 (${pendingUploads})…` : '保存中…', true);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (hasVersionConflict) return;
      if (activeDraftAbort) {
        try { activeDraftAbort.abort(); } catch { /* ignore */ }
      }
      const baseVersionToSend = serverDraftVersion;
      const controller = new AbortController();
      activeDraftAbort = controller;
      const runSave = (async () => {
        try {
          const res = await fetch('/api/studio/draft', {
            method: 'PUT',
            signal: controller.signal,
            headers: {
              'Content-Type': 'application/json',
              'x-access-token': accessToken
            },
            body: JSON.stringify({
              config,
              clientVersion: versionToSend,
              baseDraftVersion: baseVersionToSend,
              tabId: tabSessionId
            })
          });
          if (res.status === 409) {
            const err = await res.json().catch(() => ({}));
            if (err.code === 'STALE_DRAFT') {
              const serverVer = Number.isInteger(err.draftVersion) ? err.draftVersion : null;
              // Ignore a delayed superseded save from THIS same tab if this tab already saved >= serverVer
              if (versionToSend < localDraftVersion && serverVer !== null && serverDraftVersion >= serverVer) {
                return;
              }
              markVersionConflict(
                serverVer,
                err.error || '草稿已在其他标签页更新，请点击「刷新同步最新草稿」后再继续编辑或发布。'
              );
              return;
            }
          }
          if (res.status === 403) {
            const err = await res.json().catch(() => ({}));
            if (err.code === 'BROWSER_MISMATCH') {
              setSaveBadge('已在其他浏览器接管编辑，切回请重输激活码或接力码', 'conflict');
            } else {
              setSaveBadge(err.error || '无法保存', 'conflict');
            }
            return;
          }
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || 'save failed');
          }
          const saved = await res.json().catch(() => ({}));
          if (Number.isInteger(saved.draftVersion)) {
            if (saved.draftVersion > serverDraftVersion) serverDraftVersion = saved.draftVersion;
            if (saved.draftVersion > localDraftVersion) localDraftVersion = saved.draftVersion;
          }
          if (!hasVersionConflict && versionToSend === localDraftVersion) {
            setSaveBadge(pendingUploads > 0 ? `正在上传媒体 (${pendingUploads})…` : '已自动保存', pendingUploads > 0);
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (!hasVersionConflict && versionToSend === localDraftVersion) {
            setSaveBadge(err.message && err.message !== 'save failed' ? err.message : '草稿保存失败，请检查网络', true);
          }
        } finally {
          if (activeDraftAbort === controller) activeDraftAbort = null;
          if (activeDraftPromise === runSave) activeDraftPromise = null;
        }
      })();
      activeDraftPromise = runSave;
    }, 1800);
  }

  // Client-side image compression to keep uploads fast and mobile sites snappy
  async function compressImageFile(file, maxDim = 1500, quality = 0.86) {
    if (!file || !file.type.startsWith('image/') || file.type === 'image/gif') return file;
    try {
      const bitmap = await createImageBitmap(file);
      let { width, height } = bitmap;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close();
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      if (!blob) return file;
      const base = file.name.replace(/\.[^.]+$/, '') || 'photo';
      return new File([blob], `${base}.webp`, { type: 'image/webp' });
    } catch {
      return file;
    }
  }

  async function uploadMedia(file, kind = 'photo') {
    pendingUploads += 1;
    updateUploadGuardUI();
    try {
      const fd = new FormData();
      const toUpload = kind === 'audio' ? file : await compressImageFile(file, kind === 'letterImage' ? 1800 : 1400);
      fd.append('file', toUpload);
      const res = await fetch(`/api/studio/upload?kind=${encodeURIComponent(kind)}`, {
        method: 'POST',
        headers: { 'x-access-token': accessToken },
        body: fd
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '上传失败');
      return data.url;
    } finally {
      pendingUploads = Math.max(0, pendingUploads - 1);
      updateUploadGuardUI();
    }
  }

  // ==================== RENDER EDITOR CONTROLS ====================

  function renderThemes() {
    const container = $('#theme-grid');
    container.innerHTML = '';
    Object.values(schema.THEME_PRESETS).forEach(theme => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const selected = !config.customTheme && config.theme === theme.id;
      btn.className = 'theme-card' + (selected ? ' is-selected' : '');
      btn.setAttribute('aria-pressed', String(selected));
      btn.innerHTML = `
        <span class="tc-swatches">${theme.swatches.map(c => `<i style="background:${c}"></i>`).join('')}</span>
        <span class="tc-name">${theme.name}</span>
        <span class="tc-desc">${theme.desc}</span>
      `;
      btn.addEventListener('click', () => {
        config.theme = theme.id;
        config.customTheme = false;
        renderThemes();
        scheduleSave();
      });
      container.append(btn);
    });
    $('#palette-toggle').setAttribute('aria-expanded', String(config.customTheme));
    $('#palette-action').textContent = config.customTheme ? '使用预设' : config.customColors ? '恢复自定义' : '开始调色';
    $('#palette-fields').hidden = !config.customTheme;
    if (config.customTheme) renderPalette();
  }

  function updatePaletteHint() {
    const c = config.customColors;
    const lowContrast = ['--rose','--ink','--muted'].some(key => schema.readableColor(c['--paper'], c[key]) !== c[key]);
    $('#palette-hint').textContent = lowContrast ? '部分文字和底纸颜色接近，预览会自动提高文字对比度。' : '';
  }

  function renderPalette() {
    const grid = $('#palette-grid');
    grid.replaceChildren();
    for (const [key, label] of Object.entries(schema.PALETTE)) {
      const group = document.createElement('div');
      group.className = 'palette-color';
      const title = document.createElement('span');
      title.textContent = label;
      const color = document.createElement('input');
      color.type = 'color';
      color.setAttribute('aria-label', label);
      const hex = document.createElement('input');
      hex.type = 'text';
      hex.maxLength = 7;
      hex.spellcheck = false;
      hex.setAttribute('aria-label', label + '色值');
      hex.value = color.value = config.customColors[key];
      function apply(value) {
        config.customColors[key] = value;
        updatePaletteHint();
        scheduleSave();
      }
      color.oninput = () => apply(hex.value = color.value);
      hex.oninput = () => {
        if (/^#?[0-9a-f]{6}$/i.test(hex.value)) {
          color.value = '#' + hex.value.replace('#', '');
          apply(color.value);
        }
      };
      hex.onblur = () => { hex.value = color.value; };
      group.append(title, color, hex);
      grid.append(group);
    }
    $('#palette-reset').textContent = '重置为「' + schema.THEME_PRESETS[config.theme].name + '」配色';
    updatePaletteHint();
  }

  $('#palette-toggle').onclick = () => {
    config.customTheme = !config.customTheme;
    if (!config.customColors) config.customColors = schema.paletteFor(config.theme);
    renderThemes();
    scheduleSave();
  };
  $('#palette-reset').onclick = () => {
    config.customColors = schema.paletteFor(config.theme);
    renderPalette();
    scheduleSave();
  };

  function syncGiftPhoto() {
    $('#gift-photo-fields').hidden = !config.showGiftPhoto;
    const img = $('#gift-preview');
    img.hidden = $('#gift-photo-remove').hidden = !config.giftPhoto;
    if (config.giftPhoto) img.src = config.giftPhoto;
    else img.removeAttribute('src');
    $('#gift-photo-label').textContent = config.giftPhoto ? '更换照片' : '选择本地照片';
    $('#gift-photo-status').textContent = config.giftPhoto ? '点预览里的礼盒，查看拆开效果。' : '选择 1 张礼物照片，建议避开地址、电话等个人信息。';
  }

  $('#gift-photo-input').onchange = async e => {
    const input = e.target;
    const file = input.files[0];
    if (!file) return;
    const draft = config;
    input.disabled = $('#gift-photo-remove').disabled = true;
    $('#gift-photo-status').textContent = '正在上传礼物照片…';
    try {
      const url = await uploadMedia(file);
      if (draft !== config) return;
      config.giftPhoto = url;
      syncGiftPhoto();
      scheduleSave();
    } catch (err) {
      $('#gift-photo-status').textContent = err.message;
    } finally {
      input.value = '';
      input.disabled = $('#gift-photo-remove').disabled = false;
    }
  };
  $('#gift-photo-remove').onclick = () => {
    config.giftPhoto = '';
    syncGiftPhoto();
    scheduleSave();
  };

  const mobileSection = $('#mobile-section');
  mobileSection.onchange = () => Array.from($$('.m-tab')).find(tab => tab.dataset.tab === mobileSection.value)?.click();
  function syncMobileSection() {
    const options = Array.from($$('.m-tab'), tab => {
      const label = tab.cloneNode(true);
      label.querySelector('.m-num')?.remove();
      const option = document.createElement('option');
      option.value = tab.dataset.tab;
      option.textContent = label.textContent.trim() + (tab.classList.contains('is-off') ? '（已关闭）' : '');
      option.selected = tab.getAttribute('aria-selected') === 'true';
      return option;
    });
    mobileSection.replaceChildren(...options);
  }

  function syncSectionVisibility() {
    editor.plan();
    $('#fireworks-fields').hidden = !config.showFireworks;
    $('#party-card-fields').hidden = !config.showBirthdayCard;
    $('#party-music-options').hidden = !config.musicEnabled;
    const showEnding = config.showFireworks || config.showBirthdayCard;
    const finaleJump = $('[data-jump="finale"]');
    finaleJump.hidden = !showEnding;
    finaleJump.textContent = config.showFireworks ? '烟花' : '贺卡';
    $('[data-tab="finale"]').classList.toggle('is-off', !showEnding);
    for (const [section, key] of Object.entries(schema.OPTIONAL_SECTIONS)) {
      const off = !config[key];
      $(`#${section}-fields`).hidden = off;
      $(`[data-jump="${section}"]`).hidden = off;
      $(`[data-tab="${section}"]`).classList.toggle('is-off', off);
    }
    syncMobileSection();
  }

  function syncBalloonCopy() {
    for (const [key, text] of Object.entries(schema.balloonCopy(config))) {
      $(`[data-bind="${key}"]`).value = text;
    }
  }

  function syncSimpleBindings() {
    $$('[data-bind]').forEach(el => {
      const key = el.dataset.bind;
      el.value = config[key] ?? '';
    });
    $$('[data-bind-bool]').forEach(el => {
      const key = el.dataset.bindBool;
      el.checked = Boolean(config[key]);
    });
    syncSectionVisibility();
    syncGiftPhoto();
    editor.syncVoice();
    syncBalloonCopy();

    // BGM radio & player
    $$('input[name="musicMode"]').forEach(r => {
      r.checked = r.value === config.musicMode;
    });
    $('#custom-bgm-box').hidden = config.musicMode !== 'custom';
    const volPct = Math.round((Number(config.musicVolume) || 0.35) * 100);
    $('#music-volume-range').value = String(volPct);
    $('#volume-label').textContent = `${volPct}%`;
    updateBgmPlayer();

    // Letter mode & content
    $$('[data-letter-mode]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.letterMode === config.letterMode);
    });
    $('#letter-text-box').hidden = config.letterMode === 'image';
    $('#letter-image-box').hidden = config.letterMode !== 'image';
    const joinedLetter = (config.letter || []).join('\n\n');
    $('#letter-body-textarea').value = joinedLetter;
    updateLetterLimitUI();
    const letterThumb = $('#letter-image-preview');
    if (config.letterImage) {
      letterThumb.src = config.letterImage;
      letterThumb.hidden = false;
    } else {
      letterThumb.hidden = true;
    }

    // Access gate & recipient replies
    const access = ensureAccessConfig();
    const unlockAtEl = $('#access-unlock-at');
    if (unlockAtEl) unlockAtEl.value = isoToLocalInputValue(access.unlockAt);
    const lockTitleEl = $('#access-lock-title');
    if (lockTitleEl) lockTitleEl.value = access.lockTitle || '';
    const lockHintEl = $('#access-lock-hint');
    if (lockHintEl) lockHintEl.value = access.lockHint || '';
    const passEnabledEl = $('#access-passcode-enabled');
    if (passEnabledEl) passEnabledEl.checked = Boolean(access.passcodeEnabled);
    const passFieldsEl = $('#access-passcode-fields');
    if (passFieldsEl) passFieldsEl.hidden = !access.passcodeEnabled;
    const passInputEl = $('#access-passcode');
    if (passInputEl) passInputEl.value = access.passcode || '';
    const passHintEl = $('#access-passcode-hint');
    if (passHintEl) passHintEl.value = access.passcodeHint || '';
    const replyEnabledEl = $('#access-reply-enabled');
    if (replyEnabledEl) replyEnabledEl.checked = access.replyEnabled !== false;
    const replyPromptWrap = $('#access-reply-prompt-wrap');
    if (replyPromptWrap) replyPromptWrap.hidden = access.replyEnabled === false;
    const replyPromptEl = $('#access-reply-prompt');
    if (replyPromptEl) replyPromptEl.value = access.replyPrompt || '';
    renderAllRepliesBoxes();
  }

  function updateBgmPlayer() {
    const audio = $('#bgm-preview-audio');
    const wrap = $('#bgm-player-wrap');
    const src = !config.musicEnabled ? '' : config.musicMode === 'only-one' ? '/bgm-only-one.mp3?v=2'
      : config.musicMode === 'chime' ? '' : config.musicSrc;
    if (!src) {
      audio.pause();
      audio.removeAttribute('src');
      wrap.hidden = true;
      editor.syncClip(false);
      return;
    }
    wrap.hidden = false;
    if (audio.getAttribute('src') !== src) {
      audio.preload = /^\/(?!\/)/.test(src) ? 'metadata' : 'none';
      audio.src = src;
    }
    editor.syncClip(true);
    audio.volume = Number(config.musicVolume) || 0.35;
  }

  for (const count of schema.BALLOON_COUNTS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'seg-btn';
    button.textContent = `${count} 颗`;
    button.dataset.count = count;
    button.addEventListener('click', () => {
      if (config.balloonCount === count) return;
      config.balloonCount = count;
      while (config.wishes.length < count) {
        config.wishes.push({ ...schema.DEFAULT_PARTY_CONFIG.wishes[config.wishes.length] });
      }
      renderWishesList();
      syncBalloonCopy();
      scheduleSave();
      scrollPreviewTo('balloons');
    });
    $('#balloon-count-options').append(button);
  }

  function renderWishesList() {
    const list = $('#wishes-list');
    list.innerHTML = '';
    const total = config.balloonCount;
    $$('#balloon-count-options button').forEach(button => {
      const selected = Number(button.dataset.count) === total;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    $('#balloon-count-note').textContent = schema.BALLOON_COUNTS.includes(total)
      ? '只展示前 ' + total + ' 条祝福。增加数量可恢复收起的内容。'
      : `这份旧配置有 ${total} 颗气球。选择新数量后，寿星只会看到对应数量的祝福。`;
    const visible = config.wishes.slice(0, total);
    $('#wish-total-count').textContent = `${total} 颗气球 · ${visible.filter(w => w.secret).length} 颗彩蛋`;

    visible.forEach((item, index) => {
      const card = document.createElement('div');
      card.className = 'wish-item-card' + (item.secret ? ' is-secret' : '');

      const head = document.createElement('div');
      head.className = 'wi-head';

      const num = document.createElement('span');
      num.className = 'wi-num';
      num.textContent = `气球 #${String(index + 1).padStart(2, '0')}`;

      const controls = document.createElement('div');
      controls.className = 'wi-controls';

      const secretBtn = document.createElement('button');
      secretBtn.type = 'button';
      secretBtn.className = 'secret-pill' + (item.secret ? ' is-on' : '');
      secretBtn.textContent = item.secret ? '彩蛋气球' : '设为彩蛋';
      secretBtn.setAttribute('aria-pressed', String(item.secret));
      secretBtn.addEventListener('click', () => {
        config.wishes[index].secret = !config.wishes[index].secret;
        renderWishesList();
        syncBalloonCopy();
        list.children[index].querySelector('.secret-pill').focus({ preventScroll: true });
        scheduleSave();
      });

      const ta = document.createElement('textarea');
      const inspire = document.createElement('button');
      inspire.type = 'button';
      inspire.className = 'btn btn-ghost btn-xs';
      inspire.textContent = '换句灵感';
      inspire.addEventListener('click', () => {
        const pool = schema.WISH_INSPIRATIONS.filter(text => text !== ta.value);
        const original = schema.DEFAULT_PARTY_CONFIG.wishes[index]?.text;
        if (ta.value && ta.value !== original && !schema.WISH_INSPIRATIONS.includes(ta.value)
          && !confirm('用一条灵感祝福替换这颗气球里的文字？')) return;
        ta.value = pool[Math.floor(Math.random() * pool.length)];
        item.text = ta.value;
        scheduleSave();
      });

      controls.append(secretBtn, inspire);
      head.append(num, controls);

      ta.rows = 2;
      ta.maxLength = 240;
      ta.setAttribute('aria-label', `第 ${index + 1} 颗气球的祝福`);
      ta.value = item.text || '';
      ta.placeholder = '输入戳破这颗气球看到的祝福语…';
      ta.addEventListener('input', () => {
        config.wishes[index].text = ta.value;
        scheduleSave();
      });

      card.append(head, ta);
      list.append(card);
    });
  }

  function ensureEditableFilmSlots() {
    if (!Array.isArray(config.filmPhotos) || config.filmPhotos.length === 0) {
      config.filmPhotos = Array.from({ length: 6 }, () => ({ src: '', caption: '' }));
    }
  }

  function renderFilmList() {
    ensureEditableFilmSlots();
    const list = $('#film-list');
    list.innerHTML = '';

    config.filmPhotos.forEach((photo, index) => {
      const card = document.createElement('div');
      card.className = 'film-item-card';

      const thumbCol = document.createElement('div');
      thumbCol.className = 'fi-thumb-col';

      const thumb = document.createElement('div');
      thumb.className = 'fi-thumb';
      if (photo.src) {
        const img = document.createElement('img');
        img.src = photo.src;
        img.alt = `第 ${index + 1} 格`;
        schema.positionPhoto(img, photo);
        thumb.append(img);
      } else {
        thumb.textContent = '待上传';
      }

      const isItemUploading = Boolean(photo._uploading);
      const replaceLabel = document.createElement('label');
      replaceLabel.className = 'btn btn-outline btn-xs upload-trigger';
      replaceLabel.style.width = '100%';
      replaceLabel.textContent = isItemUploading ? '上传中…' : (photo.src ? '换照片' : '传照片');
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'image/*';
      fileInput.hidden = true;
      fileInput.disabled = isItemUploading;
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files[0];
        if (!file || photo._uploading) return;
        // Bind strictly to the photo object reference (not stale array index!) and lock move/delete while uploading
        const targetPhoto = photo;
        targetPhoto._uploading = true;
        renderFilmList();
        try {
          const url = await uploadMedia(file, 'photo');
          if (config.filmPhotos.includes(targetPhoto)) {
            Object.assign(targetPhoto, schema.photoCrop(), {src:url});
          }
          delete targetPhoto._uploading;
          renderFilmList();
          scheduleSave();
        } catch (err) {
          delete targetPhoto._uploading;
          $('#film-upload-status').textContent = err.message;
          renderFilmList();
        }
      });
      replaceLabel.append(fileInput);
      thumbCol.append(thumb, replaceLabel);
      if (photo.src && !isItemUploading) {
        const crop = document.createElement('button');
        crop.type = 'button';
        crop.className = 'btn btn-outline btn-xs';
        crop.textContent = '裁剪';
        crop.onclick = () => editor.crop(photo);
        thumbCol.append(crop);
      }

      const body = document.createElement('div');
      body.className = 'fi-body';

      const head = document.createElement('div');
      head.className = 'fi-head';
      const num = document.createElement('span');
      num.className = 'wi-num';
      num.textContent = `胶卷第 ${String(index + 1).padStart(2, '0')} 格`;

      const acts = document.createElement('div');
      acts.className = 'fi-actions';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'icon-del-btn';
      upBtn.textContent = '↑';
      upBtn.title = '上移';
      upBtn.disabled = index === 0 || isItemUploading || Boolean(config.filmPhotos[index - 1]?._uploading);
      upBtn.addEventListener('click', () => {
        if (isItemUploading || config.filmPhotos[index - 1]?._uploading) return;
        const tmp = config.filmPhotos[index - 1];
        config.filmPhotos[index - 1] = config.filmPhotos[index];
        config.filmPhotos[index] = tmp;
        renderFilmList();
        scheduleSave();
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'icon-del-btn';
      downBtn.textContent = '↓';
      downBtn.title = '下移';
      downBtn.disabled = index === config.filmPhotos.length - 1 || isItemUploading || Boolean(config.filmPhotos[index + 1]?._uploading);
      downBtn.addEventListener('click', () => {
        if (isItemUploading || config.filmPhotos[index + 1]?._uploading) return;
        const tmp = config.filmPhotos[index + 1];
        config.filmPhotos[index + 1] = config.filmPhotos[index];
        config.filmPhotos[index] = tmp;
        renderFilmList();
        scheduleSave();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-del-btn';
      delBtn.textContent = '删除';
      delBtn.disabled = config.filmPhotos.length <= 1 || isItemUploading;
      delBtn.addEventListener('click', () => {
        if (config.filmPhotos.length <= 1 || isItemUploading) return;
        config.filmPhotos.splice(index, 1);
        renderFilmList();
        scheduleSave();
      });

      acts.append(upBtn, downBtn, delBtn);
      head.append(num, acts);

      const capInput = document.createElement('textarea');
      capInput.rows = 2;
      capInput.maxLength = 160;
      capInput.value = photo.caption || '';
      capInput.placeholder = '写一句照片配文（支持换行，留空则不显示配文）';
      capInput.addEventListener('input', () => {
        photo.caption = capInput.value;
        scheduleSave();
      });

      body.append(head, capInput);
      if (photo.src && !schema.uploadedImage(photo.src)) {
        const note = document.createElement('small');
        note.textContent = '旧版外链照片，建议从本机重新上传。';
        body.append(note);
      }
      card.append(thumbCol, body);
      list.append(card);
    });
  }

  function renderAllEditor() {
    editor.reset();
    renderThemes();
    syncSimpleBindings();
    renderWishesList();
    renderFilmList();
  }

  // ==================== WIRE STATIC EVENTS ====================

  // Module tabs
  $$('.m-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      if (target === 'plan') editor.plan();
      mobileSection.value = target;
      if (target !== 'bgm') $('#bgm-preview-audio').pause();
      if (target !== 'letter') editor.pauseVoice();
      $$('.m-tab').forEach(t => {
        const on = t === tab;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', String(on));
      });
      $$('.editor-panel').forEach(p => {
        p.classList.toggle('is-active', p.dataset.panel === target);
      });
      $('#editor-scroll').scrollTop = 0;
      if (tab.dataset.scroll) scrollPreviewTo(tab.dataset.scroll);
    });
  });

  // Two-way bindings for simple fields (note: `sender` appears twice, keep both synced!)
  $$('[data-bind]').forEach(el => {
    el.addEventListener('input', () => {
      const key = el.dataset.bind;
      config[key] = el.value;
      $$(`[data-bind="${key}"]`).forEach(other => {
        if (other !== el) other.value = el.value;
      });
      if (key === 'musicSrc') {
        config.musicStart = config.musicEnd = 0;
        if (config.musicMode === 'custom') lastCustomMusic.src = el.value;
        updateBgmPlayer();
      }
      if (key === 'musicTitle' && config.musicMode === 'custom') {
        lastCustomMusic.title = el.value;
      }
      if (key === 'letterImage') {
        const thumb = $('#letter-image-preview');
        if (el.value.trim()) {
          thumb.src = el.value.trim();
          thumb.hidden = false;
        } else {
          thumb.hidden = true;
        }
      }
      scheduleSave();
    });
  });

  $$('[data-bind-bool]').forEach(el => {
    el.addEventListener('change', () => {
      const key = el.dataset.bindBool;
      config[key] = el.checked;
      const switchedSection = Object.keys(schema.OPTIONAL_SECTIONS).find(id => schema.OPTIONAL_SECTIONS[id] === key);
      if (switchedSection || ['showFireworks','showBirthdayCard','musicEnabled'].includes(key)) {
        $$('[data-bind-bool="' + key + '"]').forEach(input => { input.checked = el.checked; });
        syncSectionVisibility();
      }
      if (key === 'musicEnabled') updateBgmPlayer();
      if (key === 'showLetterSection' && !el.checked) editor.pauseVoice();
      if (key === 'showGiftPhoto') syncGiftPhoto();
      scheduleSave();
      if (switchedSection && el.checked) scrollPreviewTo(switchedSection);
    });
  });

  // BGM modes
  $$('input[name="musicMode"]').forEach(radio => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      if (config.musicMode === 'custom' && config.musicSrc) {
        lastCustomMusic = { src: config.musicSrc, title: config.musicTitle || '' };
      }
      config.musicStart = config.musicEnd = 0;
      config.musicMode = radio.value;
      const preset = window.BIRTHDAY_SCHEMA.BGM_PRESETS.find(p => p.mode === radio.value);
      config.musicSrc = preset ? preset.src : lastCustomMusic.src || '';
      config.musicTitle = preset ? preset.label : lastCustomMusic.title || '自定义音乐';
      syncSimpleBindings();
      scheduleSave();
    });
  });

  $('#music-volume-range').addEventListener('input', e => {
    const pct = Number(e.target.value) || 35;
    config.musicVolume = pct / 100;
    $('#volume-label').textContent = `${pct}%`;
    $('#bgm-preview-audio').volume = config.musicVolume;
    scheduleSave();
  });

  $('#bgm-file-input').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    $('#bgm-upload-status').textContent = `正在上传 ${file.name}…`;
    try {
      const url = await uploadMedia(file, 'audio');
      config.musicStart = config.musicEnd = 0;
      config.musicMode = 'custom';
      config.musicSrc = url;
      config.musicTitle = file.name.replace(/\.[^.]+$/, '');
      lastCustomMusic = { src: config.musicSrc, title: config.musicTitle };
      syncSimpleBindings();
      scheduleSave();
      $('#bgm-upload-status').textContent = `已上传：${file.name}`;
    } catch (err) {
      $('#bgm-upload-status').textContent = err.message;
    } finally {
      e.target.value = '';
    }
  });

  // Film batch upload & controls
  $('#film-batch-input').addEventListener('change', async e => {
    const files = [...e.target.files];
    if (!files.length) return;
    const status = $('#film-upload-status');
    status.textContent = `正在压缩并上传 ${files.length} 张照片…`;
    let uploaded = 0;
    for (const file of files) {
      if (config.filmPhotos.length >= 16 && !config.filmPhotos.some(p => !p.src)) break;
      try {
        const url = await uploadMedia(file, 'photo');
        const emptyIdx = config.filmPhotos.findIndex(p => !p.src);
        if (emptyIdx !== -1) {
          config.filmPhotos[emptyIdx].src = url;
        } else if (config.filmPhotos.length < 16) {
          config.filmPhotos.push({ src: url, caption: '' });
        }
        uploaded++;
        status.textContent = `已上传 ${uploaded} / ${files.length} 张…`;
      } catch (err) {
        status.textContent = err.message;
      }
    }
    renderFilmList();
    scheduleSave();
    status.textContent = `成功上传 ${uploaded} 张照片！右侧胶卷已实时更新。`;
    e.target.value = '';
  });

  $('#add-film-slot-btn').addEventListener('click', () => {
    if (config.filmPhotos.length >= 16) return;
    config.filmPhotos.push({ src: '', caption: '' });
    renderFilmList();
    scheduleSave();
  });

  $('#restore-sample-photos-btn').addEventListener('click', () => {
    config.filmPhotos = Array.from({ length: 6 }, () => ({ src: '', caption: '' }));
    renderFilmList();
    scheduleSave();
  });

  // Letter mode & textarea
  $$('[data-letter-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      config.letterMode = btn.dataset.letterMode;
      syncSimpleBindings();
      scheduleSave();
    });
  });

  $('#letter-body-textarea').addEventListener('input', e => {
    const val = e.target.value;
    config.letter = val
      .split(/\n{2,}|\r?\n/)
      .map(s => s.trim())
      .filter((s, idx, arr) => s.length > 0 || (idx > 0 && idx < arr.length - 1));
    updateLetterLimitUI();
    scheduleSave();
  });

  $('#letter-image-input').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    $('#letter-image-status').textContent = '正在压缩并上传手写信…';
    try {
      const url = await uploadMedia(file, 'letterImage');
      config.letterMode = 'image';
      config.letterImage = url;
      syncSimpleBindings();
      scheduleSave();
      $('#letter-image-status').textContent = '手写信图片已上传！';
    } catch (err) {
      $('#letter-image-status').textContent = err.message;
    } finally {
      e.target.value = '';
    }
  });

  // Access gate, replies & poster buttons
  const accessUnlockAt = $('#access-unlock-at');
  if (accessUnlockAt) {
    accessUnlockAt.addEventListener('change', () => {
      ensureAccessConfig().unlockAt = localInputValueToIso(accessUnlockAt.value);
      scheduleSave();
    });
  }
  const clearUnlockBtn = $('#access-clear-unlock');
  if (clearUnlockBtn) {
    clearUnlockBtn.addEventListener('click', () => {
      ensureAccessConfig().unlockAt = '';
      if (accessUnlockAt) accessUnlockAt.value = '';
      scheduleSave();
    });
  }
  const accessLockTitle = $('#access-lock-title');
  if (accessLockTitle) {
    accessLockTitle.addEventListener('input', () => {
      ensureAccessConfig().lockTitle = accessLockTitle.value;
      scheduleSave();
    });
  }
  const accessLockHint = $('#access-lock-hint');
  if (accessLockHint) {
    accessLockHint.addEventListener('input', () => {
      ensureAccessConfig().lockHint = accessLockHint.value;
      scheduleSave();
    });
  }
  const accessPassEnabled = $('#access-passcode-enabled');
  if (accessPassEnabled) {
    accessPassEnabled.addEventListener('change', () => {
      ensureAccessConfig().passcodeEnabled = accessPassEnabled.checked;
      const box = $('#access-passcode-fields');
      if (box) box.hidden = !accessPassEnabled.checked;
      scheduleSave();
    });
  }
  const accessPassInput = $('#access-passcode');
  if (accessPassInput) {
    accessPassInput.addEventListener('input', () => {
      const cleaned = accessPassInput.value.replace(/[^0-9a-zA-Z]/g, '').slice(0, 8);
      if (cleaned !== accessPassInput.value) accessPassInput.value = cleaned;
      ensureAccessConfig().passcode = cleaned;
      scheduleSave();
    });
  }
  const accessPassHint = $('#access-passcode-hint');
  if (accessPassHint) {
    accessPassHint.addEventListener('input', () => {
      ensureAccessConfig().passcodeHint = accessPassHint.value;
      scheduleSave();
    });
  }
  const accessReplyEnabled = $('#access-reply-enabled');
  if (accessReplyEnabled) {
    accessReplyEnabled.addEventListener('change', () => {
      ensureAccessConfig().replyEnabled = accessReplyEnabled.checked;
      const wrap = $('#access-reply-prompt-wrap');
      if (wrap) wrap.hidden = !accessReplyEnabled.checked;
      scheduleSave();
    });
  }
  const accessReplyPrompt = $('#access-reply-prompt');
  if (accessReplyPrompt) {
    accessReplyPrompt.addEventListener('input', () => {
      ensureAccessConfig().replyPrompt = accessReplyPrompt.value;
      scheduleSave();
    });
  }
  const studioRefreshReplies = $('#studio-refresh-replies');
  if (studioRefreshReplies) {
    studioRefreshReplies.addEventListener('click', () => refreshStudioReplies(studioRefreshReplies));
  }
  const lockedRefreshReplies = $('#locked-refresh-replies');
  if (lockedRefreshReplies) {
    lockedRefreshReplies.addEventListener('click', () => refreshStudioReplies(lockedRefreshReplies));
  }
  for (const id of ['result-keepsake', 'locked-keepsake']) {
    document.getElementById(id).addEventListener('click', () => {
      window.BirthdayCard.open('party', config, sessionMeta);
    });
  }

  const resultPosterBtn = $('#result-poster-btn');
  if (resultPosterBtn) {
    resultPosterBtn.addEventListener('click', openPartyPosterModal);
  }
  const lockedPosterBtn = $('#locked-poster-btn');
  if (lockedPosterBtn) {
    lockedPosterBtn.addEventListener('click', openPartyPosterModal);
  }

  // Reset default
  $('#reset-default-btn').addEventListener('click', () => {
    if (!confirm('确定将当前所有文案、气球、胶卷和信件恢复为默认示例内容吗？')) return;
    config = schema.normalizePartyConfig(schema.DEFAULT_PARTY_CONFIG);
    renderAllEditor();
    scheduleSave();
  });

  // Preview toolbar
  $$('.dev-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentDevice = btn.dataset.device;
      $$('.dev-btn').forEach(b => b.classList.toggle('is-active', b === btn));
      const shell = $('#preview-frame-shell');
      shell.classList.toggle('is-mobile', currentDevice === 'mobile');
      shell.classList.toggle('is-desktop', currentDevice === 'desktop');
      fitPhonePreview();
    });
  });

  if (typeof ResizeObserver !== 'undefined' && $('#preview-stage')) {
    new ResizeObserver(fitPhonePreview).observe($('#preview-stage'));
  }
  window.addEventListener('resize', fitPhonePreview);

  $$('[data-jump]').forEach(btn => {
    btn.addEventListener('click', () => scrollPreviewTo(btn.dataset.jump));
  });

  $('#refresh-preview-btn').addEventListener('click', () => {
    const iframe = $('#preview-iframe');
    iframe.src = '/demo?preview=1&t=' + Date.now();
  });

  window.addEventListener('message', event => {
    if (event.origin !== location.origin) return;
    if (event.data && event.data.type === 'PARTY_PREVIEW_READY') {
      previewReady = true;
      syncPreview();
    }
  });

  // Reload latest server draft after cross-tab conflict
  $('#reload-draft-btn').addEventListener('click', async () => {
    const btn = $('#reload-draft-btn');
    btn.disabled = true;
    btn.textContent = '正在同步…';
    const res = await tryLoadSession(accessToken);
    btn.disabled = false;
    btn.textContent = '刷新同步最新草稿';
    if (res.ok && !sessionMeta.publishLocked) {
      setSaveBadge('已同步最新草稿', false);
      syncPublishQuotaUI();
    } else if (!res.ok) {
      setSaveBadge(res.error || '同步失败，请刷新页面重试', 'conflict');
    }
  });

  const copyRecoveryBtn = $('#copy-recovery-code-btn');
  if (copyRecoveryBtn) {
    copyRecoveryBtn.addEventListener('click', async () => {
      const code = sessionMeta.recoveryCode;
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        $('#recovery-code-text').textContent = `${code} · 已复制 ✓`;
        setTimeout(() => { $('#recovery-code-text').textContent = code; }, 1800);
      } catch {
        setSaveBadge(`跨设备接力码：${code}`, false);
      }
    });
  }

  // ==================== PUBLISH MODAL ====================
  const pubModal = $('#publish-modal');

  $('#open-publish-btn').addEventListener('click', () => {
    if (hasVersionConflict) {
      setSaveBadge('草稿已在其他标签页更新，请先刷新同步后再发布', 'conflict');
      return;
    }
    if (pendingUploads > 0) {
      setSaveBadge(`还有 ${pendingUploads} 个媒体正在上传，请等待完成后发布`, true);
      return;
    }
    $('#slug-prefix').textContent = `${location.origin}/p/`;
    const slugEl = $('#slug-input');
    slugEl.value = sessionMeta.slug || '';
    const isSecond = Number(sessionMeta.publishCount || 0) >= 1 && Boolean(sessionMeta.slug);
    slugEl.readOnly = isSecond;
    const slugLabel = $('#slug-help-label');
    if (slugLabel) {
      slugLabel.textContent = isSecond
        ? '专属短链后缀已绑定（第 2 次发布将直接更新原网址内容）'
        : '自定义短链后缀（选填，支持英文字母、数字、短横线）';
    }
    const warnEl = $('#publish-warning');
    if (warnEl) {
      warnEl.innerHTML = isSecond
        ? `<strong>最后 1 次更新机会（第 2 / 2 次）：</strong>确认后将使用当前配置覆盖更新原专属网址 <code>/p/${sessionMeta.slug}</code>，随后通行证将永久锁定，无法再修改。`
        : '<strong>发布前请确认：</strong>每个定制通行证共有 <strong>2 次正式发布机会</strong>。首次发布后可打开链接检查效果，若需微调文字、照片或音乐，可回到本页修改并再发布 1 次（更新原网址内容），第 2 次发布后将永久锁定。';
      warnEl.hidden = false;
    }
    $('#publish-form').hidden = false;
    $('#publish-result').hidden = true;
    $('#publish-error').textContent = '';
    updateUploadGuardUI();
    editor.check();
    pubModal.showModal();
  });

  $('#publish-close').addEventListener('click', () => {
    pubModal.close();
  });
  const continueEditBtn = $('#continue-edit-after-pub');
  if (continueEditBtn) {
    continueEditBtn.addEventListener('click', () => pubModal.close());
  }
  pubModal.addEventListener('click', e => {
    if (e.target === pubModal) {
      pubModal.close();
    }
  });
  pubModal.addEventListener('close', () => {
    if (isLocked()) {
      showLockedPublishedView(sessionMeta);
    } else {
      $('#publish-form').hidden = false;
      $('#publish-warning').hidden = false;
      $('#publish-result').hidden = true;
      syncPublishQuotaUI();
      updateUploadGuardUI();
    }
  });

  $('#publish-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (isLocked() || isPublishing) return;
    if (!editor.confirmed()) return;
    if (hasVersionConflict) {
      $('#publish-error').textContent = '草稿已在其他标签页更新，请关闭弹窗并点击顶部「刷新同步最新草稿」后再发布。';
      return;
    }
    const letterErr = updateLetterLimitUI();
    if (letterErr) {
      $('#publish-error').textContent = letterErr;
      return;
    }
    if (pendingUploads > 0) {
      $('#publish-error').textContent = `还有 ${pendingUploads} 张照片或音频正在上传中，请等待全部上传完成后再发布，以免成品缺少内容。`;
      return;
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (activeDraftPromise) {
      await activeDraftPromise.catch(() => {});
      if (hasVersionConflict) {
        $('#publish-error').textContent = '草稿已在其他标签页更新，已阻止用旧内容发布。请点击顶部「刷新同步最新草稿」后再发布。';
        return;
      }
    }
    isPublishing = true;
    const btn = $('#confirm-publish-btn');
    btn.disabled = true;
    btn.textContent = '正在正式发布并锁定…';
    $('#publish-error').textContent = '';
    try {
      const res = await fetch('/api/studio/publish', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-access-token': accessToken
        },
        body: JSON.stringify({
          slug: $('#slug-input').value.trim(),
          config,
          baseDraftVersion: serverDraftVersion
        })
      });
      const data = await res.json();
      if (res.status === 409 && data.code === 'STALE_DRAFT') {
        isPublishing = false;
        markVersionConflict(
          data.draftVersion,
          data.error || '草稿已在其他标签页更新，已阻止用旧内容发布。请先刷新同步最新草稿。'
        );
        return;
      }
      if (!res.ok) throw new Error(data.error || '发布失败');

      sessionMeta = {
        ...sessionMeta,
        published: true,
        publishCount: Number(data.publishCount || (Number(sessionMeta.publishCount || 0) + 1)),
        maxPublishes: Number(data.maxPublishes || 2),
        remainingPublishes: Number(data.remainingPublishes ?? 0),
        publishLocked: Boolean(data.publishLocked),
        recoveryCode: sessionMeta.recoveryCode || '',
        slug: data.slug,
        publishedUrl: data.fullUrl,
        qrDataUrl: data.qrDataUrl,
        publishedAt: data.publishedAt
      };
      if (Number.isInteger(data.draftVersion)) {
        serverDraftVersion = data.draftVersion;
        localDraftVersion = data.draftVersion;
      }
      isPublishing = false;

      $('#publish-warning').hidden = true;
      $('#publish-form').hidden = true;
      $('#result-qr-img').src = data.qrDataUrl;
      $('#download-qr-btn').href = data.qrDataUrl;
      $('#result-full-url').value = data.fullUrl;
      $('#visit-result-url').href = data.fullUrl;
      const bannerEl = $('#publish-success-banner');
      const noteEl = $('#publish-locked-note');
      const contBtn = $('#continue-edit-after-pub');
      if (sessionMeta.publishLocked) {
        if (bannerEl) bannerEl.textContent = '第 2 次更新已生效！专属生日网址已最终锁定保护，可发给寿星。';
        if (noteEl) noteEl.textContent = '本次定制的 2 次正式发布机会已全部使用，之后输入同一激活码或打开配置台将直接展示此交付卡片。';
        if (contBtn) contBtn.hidden = true;
        setSaveBadge('已发布并锁定', false);
      } else {
        if (bannerEl) bannerEl.textContent = '第 1 次发布成功！专属生日网址已生成，可先点击打开检查效果。';
        if (noteEl) noteEl.textContent = '小提示：你还有 1 次免费修改并重新发布机会，关闭弹窗即可继续微调并更新此网址（换浏览器输入同一激活码或接力码也可接续编辑）；无需修改则可直接分享给 TA。';
        if (contBtn) contBtn.hidden = false;
        setSaveBadge('已发布（剩 1 次更新机会）', false);
      }
      syncPublishQuotaUI();
      updateUploadGuardUI();
      editor.clearPhone();
      $('#publish-result').hidden = false;
    } catch (err) {
      isPublishing = false;
      $('#publish-error').textContent = err.message;
      updateUploadGuardUI();
    }
  });

  async function copyInput(inputId, btnId) {
    const val = $(inputId).value;
    const btn = $(btnId);
    const old = btn.textContent;
    try {
      await navigator.clipboard.writeText(val);
      btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = old; }, 1600);
    } catch {
      $(inputId).select();
      document.execCommand('copy');
      btn.textContent = '已选中';
    }
  }
  $('#copy-result-url').addEventListener('click', () => copyInput('#result-full-url', '#copy-result-url'));
  $('#locked-copy-url').addEventListener('click', () => copyInput('#locked-full-url', '#locked-copy-url'));

  // ==================== GATE UNLOCK FORM ====================

  $('#gate-redeem-form').addEventListener('submit', async e => {
    e.preventDefault();
    const input = $('#gate-code-input').value.trim();
    if (!input) return;
    $('#gate-error').textContent = '正在校验…';
    const btn = $('#gate-unlock-btn');
    btn.disabled = true;

    try {
      if (input.startsWith('tk_')) {
        const res = await tryLoadSession(input);
        if (!res.ok) throw new Error(res.error || '通行证无效或已绑定至其他浏览器。');
        return;
      }
      const res = await fetch('/api/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: input })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '激活码校验失败');
      if (data.template === 'letter' && data.studioUrl) {
        localStorage.setItem(TOKEN_KEY, data.accessToken);
        location.href = data.studioUrl;
        return;
      }
      const loadRes = await tryLoadSession(data.accessToken);
      if (!loadRes.ok) throw new Error(loadRes.error || '无法加载配置台');
    } catch (err) {
      $('#gate-error').textContent = err.message;
      btn.disabled = false;
    }
  });

  // ==================== SESSION BOOTSTRAP ====================

  async function tryLoadSession(token) {
    if (!token) return { ok: false };
    try {
      const res = await fetch('/api/studio/session', {
        headers: { 'x-access-token': token }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, status: res.status, error: data.error, code: data.code };
      }
      accessToken = data.accessToken;
      localStorage.setItem(TOKEN_KEY, accessToken);
      if (data.template === 'letter') {
        location.replace(`/studio/letter#token=${encodeURIComponent(accessToken)}`);
        return { ok: true, redirected: true };
      }


      config = schema.normalizePartyConfig(data.config);
      serverDraftVersion = Number.isInteger(data.draftVersion) ? data.draftVersion : 0;
      localDraftVersion = serverDraftVersion;
      hasVersionConflict = false;
      if (config.musicMode === 'custom' && config.musicSrc) {
        lastCustomMusic = { src: config.musicSrc, title: config.musicTitle || '' };
      }
      sessionMeta = {
        published: Boolean(data.published),
        publishCount: Number(data.publishCount ?? (data.published ? 1 : 0)),
        maxPublishes: Number(data.maxPublishes || 2),
        remainingPublishes: Number(data.remainingPublishes ?? (data.published ? 0 : 2)),
        publishLocked: Boolean(data.publishLocked),
        recoveryCode: data.recoveryCode || data.redeemCode || '',
        takenDown: Boolean(data.takenDown),
        takenDownAt: data.takenDownAt || null,
        slug: data.slug || '',
        publishedUrl: data.publishedUrl || '',
        qrDataUrl: data.qrDataUrl || '',
        publishedAt: data.publishedAt || null,
        replies: Array.isArray(data.replies) ? data.replies : []
      };

      if (isLocked() && (sessionMeta.publishedUrl || sessionMeta.takenDown)) {
        showLockedPublishedView(sessionMeta);
        return { ok: true };
      }

      $('#gate-screen').hidden = true;
      $('#published-screen').hidden = true;
      $('#studio-app').hidden = false;
      const previewIframe = $('#preview-iframe');
      if (previewIframe && !previewIframe.getAttribute('src')) {
        previewIframe.setAttribute('src', '/demo?preview=1');
      }
      renderAllEditor();
      clearVersionConflict();
      syncPublishQuotaUI();
      updateUploadGuardUI();
      setSaveBadge(sessionMeta.publishCount > 0 ? '已发布（剩 1 次更新机会）' : '草稿已同步', false);
      requestAnimationFrame(fitPhonePreview);
      if (previewReady) syncPreview();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  async function boot() {
    const token = getTokenFromUrlOrStorage();
    const result = await tryLoadSession(token);
    if (!result.ok) {
      if (result.code === 'INVALID_TOKEN' || result.code === 'NO_TOKEN') {
        localStorage.removeItem(TOKEN_KEY);
      }
      $('#studio-app').hidden = true;
      $('#published-screen').hidden = true;
      $('#gate-screen').hidden = false;
      if ((result.code === 'BROWSER_MISMATCH' || result.code === 'ENTITLEMENT_REVOKED') && result.error) {
        $('#gate-error').textContent = result.error;
      }
    }
  }

  // Flush any pending debounced draft save when closing/refreshing the page
  window.addEventListener('pagehide', () => {
    if (!saveTimer || !accessToken || isLocked() || hasVersionConflict || getLetterValidationError()) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      fetch('/api/studio/draft', {
        method: 'PUT',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          'x-access-token': accessToken
        },
        body: JSON.stringify({
          config,
          clientVersion: localDraftVersion,
          baseDraftVersion: serverDraftVersion,
          tabId: tabSessionId
        })
      });
    } catch {
      // ignore on unload
    }
  });

  const editor = window.createPartyEditor({
    get: () => config, token: () => accessToken, save: scheduleSave, uploadMedia, renderFilmList,
    busy: () => Boolean(pendingUploads || hasVersionConflict || getLetterValidationError() || isPublishing),
    saved: () => !saveTimer && !activeDraftAbort && localDraftVersion === serverDraftVersion
  });
  boot();
})();
