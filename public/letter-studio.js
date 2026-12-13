(function () {
  'use strict';

  const LC = window.LetterConfig;
  const LP = window.LetterPlayer;
  const { SEGS, DEF, TRIP_DEFAULTS } = LC;
  const { DEFT, TRIPMAX } = TRIP_DEFAULTS;
  const { clean, loadImage, canvas, loadCities, geoFind } = LP;

  const TOKEN_KEY = 'birthday_studio_access_token';
  const CUR_STEP_KEY = 'birthday_letter_cur_step';
  const TAB_ID = 'tab_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
  const STEPS = [
    ...SEGS,
    { id: 'plan', name: '编排与检查', isPlan: true, isMeta: true },
    { id: 'bgm', name: '♪ 背景音乐', isBgm: true, isMeta: true },
    { id: 'access', name: '🔒 仪式与回信', isAccess: true, isMeta: true }
  ];

  const $ = id => document.getElementById(id);

  function h(tag, attrs, kids) {
    const e = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(k => {
        if (k === 'class') e.className = attrs[k];
        else if (k === 'text') e.textContent = attrs[k];
        else if (k === 'html') e.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k]);
      });
    }
    (kids || []).forEach(c => {
      if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return e;
  }

  function toast(t) {
    const e = $('toast');
    e.textContent = t;
    e.classList.add('on');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => e.classList.remove('on'), 2600);
  }

  let accessToken = '';
  let sessionMeta = null;

  function isLocked() {
    return Boolean(sessionMeta && (sessionMeta.publishLocked || sessionMeta.takenDown));
  }

  function syncPublishQuotaUI() {
    if (!sessionMeta) return;
    const count = Number(sessionMeta.publishCount || 0);
    const maxPub = Number(sessionMeta.maxPublishes || 2);
    const remaining = Math.max(0, maxPub - count);
    const quotaEl = $('pubQuota');
    if (quotaEl) {
      if (isLocked()) {
        quotaEl.textContent = `已锁定（${maxPub} 次已用完）`;
      } else if (count > 0) {
        quotaEl.textContent = `已发布 · 剩 ${remaining} 次更新机会`;
      } else {
        quotaEl.textContent = `剩余 ${remaining} 次发布机会`;
      }
    }
    const viewBtn = $('viewPublished');
    if (viewBtn) {
      if (count > 0 && sessionMeta.publishedUrl) {
        viewBtn.href = sessionMeta.publishedUrl;
        viewBtn.hidden = false;
      } else {
        viewBtn.hidden = true;
      }
    }
    const recBtn = $('copyRecoveryCode');
    const recText = $('recoveryCodeText');
    if (recBtn && recText) {
      const code = sessionMeta.recoveryCode || sessionMeta.redeemCode || '';
      if (code) {
        recText.textContent = code;
        recBtn.hidden = false;
      } else {
        recBtn.hidden = true;
      }
    }
    const openBtn = $('openPublish');
    if (openBtn) {
      if (isLocked()) {
        openBtn.textContent = '已发布并锁定';
        openBtn.disabled = true;
      } else if (count > 0) {
        openBtn.textContent = '重新发布更新（剩 1 次）';
        openBtn.disabled = false;
      } else {
        openBtn.textContent = '发布专属网址';
        openBtn.disabled = false;
      }
    }
  }
  let state = LC.createDefaultLetterConfig();
  let draftVersion = 0;
  let clientVersion = 0;
  let cur = 0;
  let db = null;
  const IMG = {};
  const BUSY = {};

  function showGate(msg) {
    $('auth-gate').hidden = false;
    $('published-screen').hidden = true;
    $('studio-app').hidden = true;
    if (msg) {
      $('gate-desc').textContent = msg;
    }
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

  function ensureAccess() {
    if (!state.access || typeof state.access !== 'object') {
      state.access = {
        unlockAt: '',
        lockTitle: '这封生日来信正在路上',
        lockHint: '时间一到，信封就会为你启封',
        passcodeEnabled: false,
        passcode: '',
        passcodeHint: '',
        replyEnabled: true,
        replyPrompt: '读完这封信，有什么想回寄给我的话吗？'
      };
    }
    return state.access;
  }

  function formatReplyTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  function renderRepliesListInto(listEl, countEl) {
    const replies = Array.isArray(sessionMeta && sessionMeta.replies) ? sessionMeta.replies : [];
    if (countEl) countEl.textContent = `(${replies.length})`;
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!replies.length) {
      listEl.appendChild(
        h('p', {
          class: 'sx-inbox-empty',
          text: sessionMeta && sessionMeta.published
            ? '还没有收到寿星回信，等 TA 读完信并留言后点击刷新即可查看。'
            : '发布专属网址后，寿星点击右下角「写一封回信」留下的话会汇总到这里。'
        })
      );
      return;
    }
    replies.forEach(item => {
      const delBtn = h('button', {
        type: 'button',
        class: 'sx-inbox-del',
        text: '删除',
        onclick: async () => {
          if (!accessToken || !item.id) return;
          delBtn.disabled = true;
          try {
            const res = await fetch(`/api/studio/replies/${encodeURIComponent(item.id)}`, {
              method: 'DELETE',
              headers: { 'x-access-token': accessToken }
            });
            if (res.ok) {
              sessionMeta.replies = (sessionMeta.replies || []).filter(r => r.id !== item.id);
              renderLockedReplies();
              if (STEPS[cur] && STEPS[cur].isAccess) draw();
            } else {
              delBtn.disabled = false;
            }
          } catch {
            delBtn.disabled = false;
          }
        }
      });
      listEl.appendChild(
        h('div', { class: 'sx-inbox-item' }, [
          h('div', { class: 'sx-inbox-item-head' }, [
            h('span', { class: 'sx-inbox-author', text: item.author || '寿星' }),
            h('span', { class: 'sx-inbox-time', text: formatReplyTime(item.createdAt) }),
            delBtn
          ]),
          h('p', { class: 'sx-inbox-msg', text: item.message || '' })
        ])
      );
    });
  }

  function renderLockedReplies() {
    renderRepliesListInto($('locked-replies-list'), $('locked-replies-count'));
  }

  async function refreshLetterReplies(btnEl) {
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
        if (sessionMeta) sessionMeta.replies = data.replies;
        renderLockedReplies();
        if (STEPS[cur] && STEPS[cur].isAccess) draw();
      }
    } catch {
      // ignore
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = oldText;
      }
    }
  }

  function openLetterPosterModal() {
    if (!window.SiteExtras || typeof window.SiteExtras.openPosterModal !== 'function') return;
    const access = ensureAccess();
    const coverRec = (state.media && (state.media.pola || state.media.cover || state.media.k1)) || null;
    window.SiteExtras.openPosterModal({
      template: 'letter',
      recipient: (state.bp && state.bp.a) || '',
      sender: (state.bp && state.bp.b) || '',
      subtitle: state.card || '愿你岁岁常欢愉，万事皆胜意',
      shareUrl: (sessionMeta && sessionMeta.publishedUrl) || '',
      qrDataUrl: (sessionMeta && sessionMeta.qrDataUrl) || '',
      coverUrl: coverRec && coverRec.url ? coverRec.url : '',
      unlockAt: access.unlockAt || '',
      passcodeEnabled: Boolean(access.passcodeEnabled && access.passcode),
      passcodeHint: access.passcodeHint || ''
    });
  }

  function showPublishedLocked(sess) {
    $('auth-gate').hidden = true;
    $('studio-app').hidden = true;
    $('published-screen').hidden = false;
    const repliesBox = $('locked-replies-box');
    if (sess.takenDown) {
      $('published-check-icon').textContent = '!';
      $('published-title').textContent = '该专属生日网站已下架';
      $('published-desc').textContent = '该专属链接已被商家下架并永久停用，原链接无法再访问。';
      $('locked-delivery-grid').hidden = true;
      if (repliesBox) repliesBox.hidden = true;
      $('locked-takedown-box').hidden = false;
      $('locked-takedown-slug').textContent = sess.slug || '—';
      $('locked-takedown-time').textContent = sess.takenDownAt ? new Date(sess.takenDownAt).toLocaleString('zh-CN') : '—';
      return;
    }
    $('locked-delivery-grid').hidden = false;
    $('locked-takedown-box').hidden = true;
    if (repliesBox) {
      repliesBox.hidden = false;
      renderLockedReplies();
    }
    $('locked-full-url').value = sess.publishedUrl || '';
    $('locked-visit-url').href = sess.publishedUrl || '#';
    $('locked-qr-img').src = sess.qrDataUrl || '';
    $('locked-download-qr').href = sess.qrDataUrl || '#';
    $('locked-pub-time').textContent = sess.publishedAt ? new Date(sess.publishedAt).toLocaleString('zh-CN') : '已发布';
  }

  // ==================== IndexedDB local original image cache (for re-cropping) ====================
  function openDB() {
    return new Promise(res => {
      try {
        const r = indexedDB.open('bdayletter_v1', 1);
        r.onupgradeneeded = () => {
          if (!r.result.objectStoreNames.contains('img')) {
            r.result.createObjectStore('img');
          }
        };
        r.onsuccess = () => {
          db = r.result;
          res();
        };
        r.onerror = () => res();
      } catch {
        res();
      }
    });
  }

  function idbKey(key) {
    return `${accessToken}:${key}`;
  }

  function loadImgsFromDb() {
    return new Promise(res => {
      if (!db || !accessToken) return res();
      try {
        const prefix = accessToken + ':';
        const tx = db.transaction('img');
        const st = tx.objectStore('img');
        const rq = st.openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"));
        rq.onsuccess = () => {
          const c = rq.result;
          if (c) {
            if (typeof c.key === 'string' && c.key.startsWith(prefix)) {
              const k = c.key.slice(prefix.length);
              IMG[k] = c.value;
            }
            c.continue();
          } else {
            res();
          }
        };
        rq.onerror = () => res();
      } catch {
        res();
      }
    });
  }

  function putImgLocal(key, rec) {
    if (rec) IMG[key] = rec;
    else delete IMG[key];
    try {
      if (db && accessToken) {
        const st = db.transaction('img', 'readwrite').objectStore('img');
        if (rec) st.put(rec, idbKey(key));
        else st.delete(idbKey(key));
      }
    } catch {
      // ignore
    }
  }

  function getMediaRec(key) {
    const local = IMG[key];
    if (local?.pendingUpload) return { out: local.out, o: local.o, eo: local.eo };
    const cloud = state.media && state.media[key];
    if (cloud && cloud.url) {
      const out = local?.out === cloud.url && local.preview ? local.preview : cloud.url;
      return { out, o: cloud.o, eo: cloud.eo };
    }
    if (local && local.out) {
      return { out: local.out, o: local.o, eo: local.eo };
    }
    return null;
  }

  // ==================== Cloud Draft Save ====================
  let saveT = 0;
  let saveRequest = null;
  let localDraft = null;
  let draftConflict = false;
  const backupKey = () => 'birthday_letter_unsynced:' + accessToken;

  function setSavedBadge(text, isError = false) {
    const el = $('saved');
    el.textContent = text;
    el.classList.toggle('is-error', Boolean(isError));
    $('retryDraft').hidden = !isError || draftConflict;
  }

  function writeBackup() {
    try {
      if (localDraft) localStorage.setItem(backupKey(), JSON.stringify(localDraft));
      else if (JSON.parse(localStorage.getItem(backupKey()) || 'null')?.owner === TAB_ID) {
        localStorage.removeItem(backupKey());
      }
      return true;
    } catch {
      return false;
    }
  }

  function showConflict() {
    draftConflict = true;
    $('reloadDraft').hidden = false;
    $('keepDraft').hidden = false;
    setSavedBadge('云端有更新 · 请选择保留哪个草稿', true);
  }

  function queueDraftSave() {
    clearTimeout(saveT);
    if (!draftConflict) saveT = setTimeout(flushDraftSave, 2400);
  }

  async function flushDraftSave({ keepalive = false, drain = false } = {}) {
    clearTimeout(saveT);
    if (!accessToken || isLocked() || !localDraft || draftConflict || navigator.onLine === false) return;
    if (saveRequest) {
      const ok = await saveRequest;
      if (ok && drain && localDraft) return flushDraftSave({ drain });
      return ok;
    }
    const sending = localDraft;
    const nextClientVer = Math.max(draftVersion, clientVersion) + 1;
    const body = JSON.stringify({
      config: sending.config, baseDraftVersion: draftVersion, clientVersion: nextClientVer, tabId: TAB_ID
    });
    if (keepalive && new Blob([body]).size > 60000) return;
    clientVersion = nextClientVer;
    sending.sentVersion = nextClientVer;
    sending.sentTab = TAB_ID;
    writeBackup();
    setSavedBadge('正在同步草稿…');
    const controller = new AbortController();
    const timeout = keepalive ? null : setTimeout(() => controller.abort(), 20000);
    saveRequest = (async () => {
      try {
        const res = await fetch('/api/studio/draft', {
          method: 'PUT', keepalive,
          signal: keepalive ? undefined : controller.signal,
          headers: { 'Content-Type': 'application/json', 'x-access-token': accessToken },
          body
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 409 && data.code === 'STALE_DRAFT') {
          showConflict();
          return false;
        }
        if (!res.ok) throw new Error(data.error || '草稿同步失败');
        draftVersion = data.draftVersion;
        if (localDraft === sending) localDraft = null;
        else localDraft.baseVersion = draftVersion;
        writeBackup();
        setSavedBadge(localDraft ? '已暂存在本机，等待同步' : '已同步至云端 ✓');
        return true;
      } catch (err) {
        const backedUp = writeBackup();
        setSavedBadge(backedUp ? '同步未完成 · 本机草稿已保留' : '同步失败 · 请暂时保留此页', true);
        if (err.name !== 'AbortError' && err.message && !keepalive) toast(err.message);
        return false;
      } finally {
        clearTimeout(timeout);
      }
    })();
    const ok = await saveRequest;
    saveRequest = null;
    if (ok && localDraft) {
      if (drain) return flushDraftSave({ drain });
      queueDraftSave();
    }
    return ok;
  }

  function saveStep() {
    try { sessionStorage.setItem(CUR_STEP_KEY, STEPS[cur].id); } catch {}
  }

  function saveState() {
    localDraft = { ...localDraft, owner: TAB_ID, baseVersion: draftVersion, config: JSON.parse(JSON.stringify(state)) };
    const backedUp = writeBackup();
    if (!draftConflict) {
      setSavedBadge(backedUp ? '已暂存在本机，等待同步' : '等待同步，请保留此页');
      queueDraftSave();
    }
  }

  function restoreBackup(sess) {
    try { localDraft = JSON.parse(localStorage.getItem(backupKey()) || 'null'); } catch {}
    if (!localDraft?.config) { localDraft = null; return; }
    state = LC.normalizeLetterConfig(localDraft.config);
    const sameWrite = sess.lastDraftTabId === localDraft.sentTab && draftVersion === localDraft.sentVersion;
    if (draftVersion !== localDraft.baseVersion && !sameWrite) {
      showConflict();
      return;
    }
    localDraft.baseVersion = draftVersion;
    localDraft.owner = TAB_ID;
    writeBackup();
    setSavedBadge('已恢复本机草稿，等待同步');
    queueDraftSave();
  }

  $('retryDraft').addEventListener('click', () => flushDraftSave());
  window.addEventListener('online', () => flushDraftSave());
  window.addEventListener('pagehide', () => flushDraftSave({ keepalive: true }));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && localDraft) queueDraftSave();
  });

  // ==================== Photo Pick + Local MediaPipe + Crop + Upload ====================
  const KIND = {
    film: { asp: 408 / 293, w: 816, crop: true, tip: '框里的部分会铺满胶卷格。' },
    pola: { asp: 1, w: 600, crop: true, tip: '脸放在中间就好。' },
    cover: { free: true, w: 1200 },
    gift: { free: true, w: 900 },
    kidL: { asp: 1, w: 900, crop: true, tip: '框里的部分会放进拍立得。' },
    kidR: { asp: 1, w: 900, crop: true, tip: '框里的部分会放进拍立得。' },
    trip: { asp: 4 / 3, w: 900, crop: true, flex: true, tip: '框里的部分会放进旅行相册。' }
  };

  function aspOf(rec) {
    const k = KIND[rec.kind];
    return k.flex ? (rec.iw >= rec.ih ? 4 / 3 : 3 / 4) : k.asp;
  }

  function srcRect(rec, asp) {
    const fw = 1;
    const fh = 1 / asp;
    const s0 = Math.max(fw / rec.iw, fh / rec.ih);
    const s = s0 * rec.z;
    const sw = fw / s;
    const sh = fh / s;
    const cx = Math.max(sw / 2, Math.min(rec.iw - sw / 2, rec.cx * rec.iw));
    const cy = Math.max(sh / 2, Math.min(rec.ih - sh / 2, rec.cy * rec.ih));
    return [cx - sw / 2, cy - sh / 2, sw, sh];
  }

  function cropOut(rec, im, asp, w) {
    const r = srcRect(rec, asp);
    const c = canvas(w, w / asp);
    c.getContext('2d').drawImage(im, r[0], r[1], r[2], r[3], 0, 0, c.width, c.height);
    return c;
  }

  const MPI = {};
  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = rej;
      document.head.appendChild(s);
    });
  }

  let MPQ = Promise.resolve();
  let faceModelReady = false;
  function mp(kind) {
    if (!MPI[kind]) {
      MPI[kind] = MPQ = MPQ.catch(() => {})
        .then(() => {
          window.Module = undefined;
          return loadScript('/assets/mediapipe/' + (kind === 'ss' ? 'selfie_segmentation' : 'face_detection') + '.js');
        })
        .then(() => {
          const opt = {
            locateFile: f => '/assets/mediapipe/' + f + (/\.(binarypb|tflite)$/.test(f) ? '.wasm' : '')
          };
          const o = kind === 'ss' ? new window.SelfieSegmentation(opt) : new window.FaceDetection(opt);
          o.setOptions(kind === 'ss' ? { modelSelection: 0 } : { model: 'short', minDetectionConfidence: 0.4 });
          return o.initialize().then(() => {
            if (kind === 'fd') faceModelReady = true;
            return o;
          }).finally(() => { window.Module = undefined; });
        }).catch(err => {
          delete MPI[kind];
          throw err;
        });
    }
    return MPI[kind];
  }

  function soft(p, ms) {
    return Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]).catch(() => null);
  }

  function segment(im) {
    return soft(
      mp('ss').then(s => new Promise(res => {
        s.onResults(r => {
          const k = Math.min(1, 512 / Math.max(im.naturalWidth, im.naturalHeight));
          const c = canvas(im.naturalWidth * k, im.naturalHeight * k);
          const g = c.getContext('2d');
          g.drawImage(r.segmentationMask, 0, 0, c.width, c.height);
          const d = g.getImageData(0, 0, c.width, c.height);
          const p = d.data;
          let opaque = true;
          for (let i = 3; i < p.length; i += 4) {
            if (p[i] < 250) {
              opaque = false;
              break;
            }
          }
          if (opaque) {
            for (let i = 0; i < p.length; i += 4) p[i + 3] = p[i];
            g.putImageData(d, 0, 0);
          }
          res(c);
        });
        s.send({ image: im });
      })),
      25000
    );
  }

  function findFace(im) {
    return soft(
      mp('fd').then(f => new Promise(res => {
        f.onResults(r => {
          const d = r.detections && r.detections[0];
          if (!d) return res(null);
          const b = d.boundingBox;
          const W = im.naturalWidth || im.width;
          const H = im.naturalHeight || im.height;
          const lm = d.landmarks || [];
          const ey = lm.length >= 2 ? [[lm[0].x * W, lm[0].y * H], [lm[1].x * W, lm[1].y * H]] : null;
          res({ cx: b.xCenter * W, cy: b.yCenter * H, w: b.width * W, h: b.height * H, eyes: ey });
        });
        f.send({ image: im });
      })),
      15000
    );
  }

  function alphaBox(c) {
    const w = c.width;
    const hh = c.height;
    const p = c.getContext('2d').getImageData(0, 0, w, hh).data;
    let x0 = w;
    let y0 = hh;
    let x1 = -1;
    let y1 = -1;
    let n = 0;
    for (let y = 0; y < hh; y++) {
      for (let x = 0; x < w; x++) {
        if (p[(y * w + x) * 4 + 3] > 30) {
          n++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return null;
    return { x: x0 / w, y: y0 / hh, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / hh, area: n / (w * hh) };
  }

  function cutPerson0(im) {
    return segment(im).then(mask => {
      if (!mask) return null;
      const bb = alphaBox(mask);
      if (!bb || bb.area < 0.04 || bb.area > 0.96) return null;
      const W = im.naturalWidth;
      const H = im.naturalHeight;
      const pad = 0.012;
      const x = Math.max(0, bb.x - pad) * W;
      const y = Math.max(0, bb.y - pad) * H;
      const w = Math.min(W - x, (bb.w + 2 * pad) * W);
      const hh = Math.min(H - y, (bb.h + 2 * pad) * H);
      const sc = Math.min(1, 700 / Math.max(w, hh));
      const c = canvas(w * sc, hh * sc);
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(mask, x * mask.width / W, y * mask.height / H, w * mask.width / W, hh * mask.height / H, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height);
      const p = d.data;
      for (let i = 3; i < p.length; i += 4) {
        const a = (p[i] - 105) * 2.8;
        p[i] = a < 0 ? 0 : a > 255 ? 255 : a;
      }
      g.putImageData(d, 0, 0);
      g.globalCompositeOperation = 'source-in';
      g.drawImage(im, x, y, w, hh, 0, 0, c.width, c.height);
      g.globalCompositeOperation = 'source-over';
      return { c, x, y, sc, area: bb.area };
    });
  }

  function cutPerson(im) {
    return Promise.all([cutPerson0(im), findFace(im)]).then(a => (a[0] && (a[0].area >= 0.3 || a[1]) ? a[0] : null));
  }

  function eyesOut(rec) {
    rec.eo = null;
    if (!rec.eyes) return;
    const r = srcRect(rec, 1);
    const e = rec.eyes.map(p => [(p[0] - r[0]) / r[2], (p[1] - r[1]) / r[3]]);
    if (e.every(p => p[0] > 0.03 && p[0] < 0.97 && p[1] > 0.03 && p[1] < 0.97)) {
      rec.eo = e;
    }
  }

  function photoBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      const done = blob => blob ? resolve(blob) : reject(new Error('照片压缩失败'));
      canvas.toBlob(blob => {
        if (blob?.type === type) resolve(blob);
        else canvas.toBlob(done, 'image/jpeg', quality);
      }, type, quality);
    });
  }

  function photoData(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('照片读取失败'));
      reader.readAsDataURL(blob);
    });
  }

  function canLoadFaceModel() {
    const net = navigator.connection;
    if (faceModelReady) return true;
    if (!net) return !matchMedia('(pointer: coarse)').matches;
    return !net.saveData && !/2g|3g/.test(net.effectiveType) &&
      !(net.downlink > 0 && net.downlink <= 1.5);
  }

  async function renderPhoto(rec, im, forceFace = false) {
    im = im || await loadImage(rec.src);
    const k = KIND[rec.kind];
    let result;
    if (k.free) {
      const scale = Math.min(1, k.w / Math.max(rec.iw, rec.ih));
      result = canvas(rec.iw * scale, rec.ih * scale);
      result.getContext('2d').drawImage(im, 0, 0, result.width, result.height);
      rec.o = rec.iw >= rec.ih ? 'l' : 'p';
    } else {
      const asp = aspOf(rec);
      if (rec.kind === 'pola') {
        if (!rec.manual && (forceFace || canLoadFaceModel())) {
          const face = await findFace(im);
          if (face) {
            const sw = Math.min(rec.iw, rec.ih, face.w / 0.42);
            rec.z = Math.max(1, Math.min(rec.iw, rec.ih) / sw);
            rec.cx = face.cx / rec.iw;
            rec.cy = face.cy / rec.ih;
            rec.eyes = face.eyes;
          } else if (forceFace) {
            throw new Error('暂时没找到脸部，仍可手动调位置');
          } else {
            rec.eyes = null;
          }
          rec.needsFace = !face && !faceModelReady;
        } else {
          rec.needsFace = !rec.manual;
        }
        eyesOut(rec);
      }
      result = cropOut(rec, im, asp, rec.kind === 'trip' && asp < 1 ? k.w * 0.75 : k.w);
    }
    const blob = await photoBlob(result, 'image/webp', rec.kind === 'cover' ? 0.84 : 0.8);
    rec.out = await photoData(blob);
    return blob;
  }

  async function uploadCroppedPhoto(key, rec, blob) {
    putImgLocal(key, { ...rec, pendingUpload: true });
    if (!blob) blob = await fetch(rec.out).then(res => res.blob());
    const ext = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' }[blob.type] || 'jpg';
    const fd = new FormData();
    fd.append('file', blob, `${key}.${ext}`);
    const res = await fetch('/api/studio/upload?kind=photo', {
      method: 'POST',
      headers: { 'x-access-token': accessToken },
      body: fd
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.url) {
      throw new Error(data.error || '照片上传失败，请重试');
    }
    state.media = state.media || {};
    const entry = { url: data.url };
    if (rec.o === 'l' || rec.o === 'p') entry.o = rec.o;
    if (key === 'pola' && Array.isArray(rec.eo)) entry.eo = rec.eo;
    state.media[key] = entry;
    putImgLocal(key, { ...rec, pendingUpload: false, preview: rec.out, out: data.url });
  }

  let pickCb = null;
  $('picker').addEventListener('change', function () {
    const f = this.files && this.files[0];
    this.value = '';
    if (f && pickCb) pickCb(f);
  });

  function pick(key, kind, after) {
    const y0 = window.scrollY;
    const back = () => {
      window.scrollTo(0, y0);
      setTimeout(() => window.scrollTo(0, y0), 60);
    };
    const pickedIn = cur;
    pickCb = async file => {
      const url = URL.createObjectURL(file);
      BUSY[key] = url;
      draw();
      back();
      let im;
      try {
        im = await loadImage(url).catch(err => {
          if (!window.createImageBitmap) throw err;
          return createImageBitmap(file);
        });
        const w = im.naturalWidth || im.width;
        const h = im.naturalHeight || im.height;
        const scale = Math.min(1, (kind === 'cover' ? 1200 : 1400) / Math.max(w, h));
        const source = canvas(w * scale, h * scale);
        source.getContext('2d').drawImage(im, 0, 0, source.width, source.height);
        const rec = {
          kind, iw: source.width, ih: source.height, cx: 0.5,
          cy: source.height > source.width ? 0.42 : 0.5, z: 1
        };
        const [original, output] = await Promise.all([
          KIND[kind].crop ? photoBlob(source, 'image/jpeg', 0.86).then(photoData) : null,
          renderPhoto(rec, source)
        ]);
        rec.src = original;
        await uploadCroppedPhoto(key, rec, output);
        saveState();
      } catch (err) {
        toast(im ? (err.message || '上传失败，请重试') : '照片打不开，请换一张 JPG 或 PNG');
      } finally {
        im?.close?.();
        delete BUSY[key];
        URL.revokeObjectURL(url);
        if (cur === pickedIn) {
          after();
          back();
        }
      }
    };
    $('picker').click();
  }

  // ==================== Crop Modal ====================
  let CR = null;
  function cropDraw() {
    const c = CR;
    const s = c.s0 * c.z;
    const sw = c.fw / s;
    const sh = c.fh / s;
    c.cx = Math.max(sw / 2, Math.min(c.rec.iw - sw / 2, c.cx));
    c.cy = Math.max(sh / 2, Math.min(c.rec.ih - sh / 2, c.cy));
    $('cropimg').style.width = c.rec.iw + 'px';
    $('cropimg').style.transform = `translate(${c.fw / 2 - c.cx * s}px,${c.fh / 2 - c.cy * s}px) scale(${s})`;
  }

  function openCrop(key, after) {
    const rec = IMG[key];
    if (!rec || !rec.src) {
      toast('当前设备暂无原图缓存，请点击图片重新选择照片来裁剪');
      return;
    }
    const k = KIND[rec.kind];
    if (!k || !k.crop) return;
    const box = $('cropbox');
    const img = $('cropimg');
    const guide = $('cropguide');
    const asp = aspOf(rec);
    const maxW = Math.min(520, window.innerWidth - 60);
    const maxH = window.innerHeight * 0.55;
    let fw = maxW;
    let fh = fw / asp;
    if (fh > maxH) {
      fh = maxH;
      fw = fh * asp;
    }
    box.style.width = fw + 'px';
    box.style.height = fh + 'px';
    $('cropTip').textContent = k.tip + ' 拖动照片，双指或用滑块缩放。';
    guide.className = 'guide';
    guide.style.webkitMaskImage = guide.style.maskImage = '';
    CR = {
      key,
      rec,
      k,
      fw,
      fh,
      cx: rec.cx * rec.iw,
      cy: rec.cy * rec.ih,
      z: rec.z,
      s0: Math.max(fw / rec.iw, fh / rec.ih),
      after,
      pts: {}
    };
    img.src = rec.src;
    $('cropz').value = Math.round(rec.z * 100);
    cropDraw();
    $('crop').classList.add('on');
  }

  (function initCropEvents() {
    const box = $('cropbox');
    box.addEventListener('pointerdown', e => {
      if (!CR) return;
      box.setPointerCapture(e.pointerId);
      CR.pts[e.pointerId] = [e.clientX, e.clientY];
    });
    box.addEventListener('pointermove', e => {
      if (!CR || !CR.pts[e.pointerId]) return;
      const ids = Object.keys(CR.pts);
      const p = CR.pts[e.pointerId];
      const s = CR.s0 * CR.z;
      if (ids.length === 1) {
        CR.cx -= (e.clientX - p[0]) / s;
        CR.cy -= (e.clientY - p[1]) / s;
      } else {
        const o = CR.pts[ids[0] == e.pointerId ? ids[1] : ids[0]];
        const d0 = Math.hypot(p[0] - o[0], p[1] - o[1]);
        const d1 = Math.hypot(e.clientX - o[0], e.clientY - o[1]);
        if (d0 > 8) {
          CR.z = Math.max(1, Math.min(4, (CR.z * d1) / d0));
          $('cropz').value = Math.round(CR.z * 100);
        }
      }
      CR.pts[e.pointerId] = [e.clientX, e.clientY];
      cropDraw();
    });
    const up = e => {
      if (CR) delete CR.pts[e.pointerId];
    };
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    box.addEventListener(
      'wheel',
      e => {
        if (!CR) return;
        e.preventDefault();
        CR.z = Math.max(1, Math.min(4, CR.z * (e.deltaY < 0 ? 1.06 : 0.94)));
        $('cropz').value = Math.round(CR.z * 100);
        cropDraw();
      },
      { passive: false }
    );
    $('cropz').addEventListener('input', function () {
      if (!CR) return;
      CR.z = this.value / 100;
      cropDraw();
    });
    $('cropNo').addEventListener('click', () => {
      $('crop').classList.remove('on');
      CR = null;
    });
    $('cropOk').addEventListener('click', async () => {
      const c = CR;
      if (!c) return;
      const y0 = window.scrollY;
      c.rec.cx = c.cx / c.rec.iw;
      c.rec.cy = c.cy / c.rec.ih;
      c.rec.z = c.z;
      c.rec.manual = 1;
      $('crop').classList.remove('on');
      CR = null;
      BUSY[c.key] = c.rec.src;
      draw();
      try {
        const output = await renderPhoto(c.rec);
        await uploadCroppedPhoto(c.key, c.rec, output);
        saveState();
      } catch (err) {
        toast(err.message || '裁剪上传失败');
      }
      delete BUSY[c.key];
      c.after();
      window.scrollTo(0, y0);
    });
  })();

  // ==================== 9-Chapter Editor UI ====================
  function jumpLetter(id) {
    if (publishModal.open) publishModal.close();
    const i = STEPS.findIndex(step => step.id === id);
    if (i >= 0) setCur(i);
  }

  function letterReview(container) {
    const warnings = [];
    const warn = (step, text) => warnings.push(h('button',{type:'button',class:'btn xs ghost',text,onclick:()=>jumpLetter(step)}));
    if (!state.bp.a.trim() || !state.bp.b.trim()) warn('open','检查寿星称呼和署名，生日卡会用到');
    if (segOn(SEGS[0]) && !state.media.cover) warn('open','封面仍使用示例照片');
    if (state.on.film !== false && !state.film.some((_, i) => state.media['film' + i])) warn('film','胶卷还没有添加照片');
    if (state.musicEnabled && state.bgm.mode === 'custom' && !LC.normalizeLetterConfig(state).bgm.url) warn('bgm','自定义音乐还没有可用的音频');
    if (state.access.passcodeEnabled && !state.access.passcode.trim()) warn('access','已开启口令，请检查是否填写');
    if (tools?.hasPendingVoice()) warn('open','尚未采用的录音不会随网址发布');
    container.replaceChildren(h('p',{text:warnings.length ? '点击提示可前往修改。' : '未发现明显遗漏，可以先预览整站。'}), ...warnings);
    return warnings.length;
  }

  function letterPalette() {
    const schema = window.BIRTHDAY_SCHEMA;
    const select = h('select',{id:'letter-theme','aria-label':'主题方案'},[
      h('option',{value:'original',text:'原版手账'}),
      ...Object.values(schema.THEME_PRESETS).map(theme=>h('option',{value:theme.id,text:theme.name}))
    ]);
    select.value=state.theme;
    select.onchange=()=>{ state.theme=select.value; state.customColors=null; saveState(); draw(); refresh(false); };
    const fields = h('div',{class:'letter-colors'});
    if (state.theme !== 'original') {
      const colors=LC.sceneColors(state);
      for (const key of ['--paper','--rose','--line']) {
        const color=h('input',{type:'color','aria-label':schema.PALETTE[key]});
        color.value=colors[key];
        color.oninput=()=>{ state.customColors={...colors,...state.customColors,[key]:color.value}; changed(); };
        fields.append(h('label',null,[schema.PALETTE[key],color]));
      }
    } else fields.append(h('p',{class:'hint',text:'选一个主题后，可以继续调整底色、主题色和边线。'}));
    return h('details',{class:'letter-tool-panel'},[h('summary',{text:'主题与自定义调色盘'}),select,fields]);
  }

  function letterClipEditor(audio, bgm) {
    const schema=window.BIRTHDAY_SCHEMA;
    const start=h('input',{type:'number',min:0,max:86400,step:'0.1',id:'letter-clip-start'});
    const end=h('input',{type:'number',min:0,max:86400,step:'0.1',id:'letter-clip-end',placeholder:'曲尾'});
    const status=h('p',{class:'hint',role:'status'});
    const seek=schema.bindClip(audio,()=>bgm);
    const show=()=>{ start.value=bgm.musicStart || 0; end.value=bgm.musicEnd || ''; };
    function save() {
      const a=Number(start.value), b=Number(end.value);
      if (!start.validity.valid || !end.validity.valid || (b && b<=a) ||
          (Number.isFinite(audio.duration) && (a>=audio.duration || b>audio.duration+.05))) {
        status.textContent='结束要晚于开始，时间需在曲目内。'; show(); return false;
      }
      bgm.musicStart=a; bgm.musicEnd=b;
      status.textContent=a || b ? '已设置循环播放片段' : '将循环播放整首';
      if (audio.readyState) seek();
      saveState(); return true;
    }
    start.onchange=end.onchange=save; show();
    const btn=(text,onclick)=>h('button',{type:'button',class:'btn xs',text,onclick});
    return h('details',{class:'letter-tool-panel'},[
      h('summary',{text:'截取音乐片段'}),
      h('div',{class:'row'},[h('label',{class:'fld grow'},['开始（秒）',start]),h('label',{class:'fld grow'},['结束（秒）',end])]),
      h('div',{class:'row'},[btn('从当前开始',()=>{start.value=audio.currentTime.toFixed(1);save();}),
        btn('到当前结束',()=>{end.value=audio.currentTime.toFixed(1);save();}),
        btn('试听片段',async()=>{if(!save())return; try{audio.currentTime=bgm.musicStart;await audio.play();}catch{status.textContent='无法试听，请检查音频来源。';}}),
        btn('整首播放',()=>{start.value=0;end.value='';save();})]),status
    ]);
  }

  let tools = null;
  let pendingAudio = 0;
  function updateOrder() {
    const previous = STEPS[lastSceneIdx]?.id;
    STEPS.splice(0, SEGS.length, ...LC.orderedScenes(state));
    lastSceneIdx = Math.max(0, STEPS.findIndex(step=>step.id===previous));
  }
  async function uploadAudio(file) {
    if (!file || file.size > 10 * 1024 * 1024) throw new Error('音频须在 10 MB 以内');
    const fd = new FormData();
    fd.append('file', file, file.name || 'voice.webm');
    pendingAudio++;
    try {
      const response = await fetch('/api/studio/upload?kind=audio', { method:'POST', headers:{'x-access-token':accessToken}, body:fd });
      const data = await response.json();
      if (!response.ok || !data.url) throw new Error(data.error || '音频上传失败');
      return data.url;
    } finally { pendingAudio--; }
  }
  const mediaBusy = () => pendingAudio > 0 || Object.keys(BUSY).length > 0 || Object.values(IMG).some(item => item.pendingUpload);
  let pv = null;
  let fp = null;
  let bgmCtrl = null;
  let refreshT = 0;
  let warmT = 0;
  let openPlay = false;
  let lastSceneIdx = 0;

  function segOn(s) {
    if (!s || s.isMeta) return true;
    return LC.sceneEnabled(s, state);
  }

  function previewScene(step = STEPS[cur]) {
    if (step && !step.isMeta) return step;
    const recent = STEPS[lastSceneIdx];
    return recent && !recent.isMeta && segOn(recent) ? recent : LC.playbackScenes(state)[0];
  }

  function refresh(now) {
    clearTimeout(refreshT);
    refreshT = setTimeout(() => {
      const step = STEPS[cur];
      const previewSeg = previewScene(step);
      $('pv').classList.toggle('dim', !segOn(previewSeg));
      if ($('full').classList.contains('on')) return;
      if (!segOn(previewSeg)) pv.stop();
      else if (now) pv.play([previewSeg], 0);
      else pv.update(previewSeg);
    }, now ? 0 : 900);
  }

  function changed() {
    saveState();
    refresh(false);
  }

  function setCur(i) {
    clearTimeout(warmT);
    cur = Math.max(0, Math.min(STEPS.length - 1, i));
    if (!STEPS[cur].isMeta) lastSceneIdx = cur;
    openPlay = false;
    saveStep();
    draw();
    if (!STEPS[cur].isMeta) refresh(true);
    window.scrollTo({ top: 0 });
  }

  function drawSteps() {
    const n = $('steps');
    n.innerHTML = '';
    STEPS.forEach((s, i) => {
      const b = h('button', {
        type: 'button',
        text: s.isMeta ? s.name : `${i + 1} ${s.name}`,
        'aria-current': i === cur ? 'true' : null,
        class: segOn(s) ? (s.isMeta ? 'is-bgm' : '') : 'off',
        onclick: () => setCur(i)
      });
      n.appendChild(b);
      if (i === cur) {
        setTimeout(() => {
          const br = b.getBoundingClientRect();
          const nr = n.getBoundingClientRect();
          n.scrollLeft += br.left + br.width / 2 - (nr.left + nr.width / 2);
        }, 0);
      }
    });
  }

  function field(label, hint, input, max) {
    const f = h('div', { class: 'fld' }, [
      h('label', { for: input.id, text: label }),
      hint ? h('p', { class: 'hint', text: hint }) : null,
      input
    ]);
    if (max) {
      const c = h('span', { class: 'cnt' });
      const up = () => {
        c.textContent = Array.from(input.value).length + ' / ' + max;
      };
      input.addEventListener('input', ev => {
        if (!ev.isComposing) up();
      });
      input.addEventListener('compositionend', () => setTimeout(up, 0));
      up();
      f.appendChild(c);
    }
    return f;
  }

  function text(id, val, max, ph, set, area) {
    const e = h(area ? 'textarea' : 'input', { id, placeholder: ph || '' });
    if (!area) e.type = 'text';
    else e.rows = 2;
    e.value = val || '';
    let ime = false;
    function commit() {
      const v = Array.from(e.value).slice(0, max).join('');
      if (v !== e.value) e.value = v;
      set(v);
      changed();
    }
    e.addEventListener('compositionstart', () => { ime = true; });
    e.addEventListener('compositionend', () => {
      ime = false;
      setTimeout(commit, 0);
    });
    e.addEventListener('input', ev => {
      if (ime || ev.isComposing) return;
      commit();
    });
    return e;
  }

  function redo() {
    draw();
    refresh(true);
  }

  function removePhoto(key) {
    if (state.media && state.media[key]) {
      delete state.media[key];
    }
    putImgLocal(key, null);
    saveState();
    redo();
  }

  function tile(key, kind, cap) {
    const w = h('div', { class: 'tilewrap' });
    const k = KIND[kind];
    const mediaRec = getMediaRec(key);
    const localRec = IMG[key];
    const hasImg = Boolean(mediaRec && mediaRec.out);
    const t = h('button', {
      type: 'button',
      class: 'tile' + (hasImg ? ' has' : ''),
      disabled: BUSY[key] ? true : null,
      'aria-label': (hasImg ? '换一张：' : '选照片：') + cap,
      onclick: () => pick(key, kind, redo)
    });
    t.style.aspectRatio = kind === 'trip' ? '1' : k.crop ? String(Math.max(0.62, Math.min(1.4, k.asp))) : '.7';
    if (BUSY[key]) {
      t.classList.add('has');
      t.appendChild(h('img', { src: BUSY[key], alt: '' }));
      t.appendChild(h('span', { class: 'spin' }));
    } else if (hasImg) {
      const im = h('img', { src: mediaRec.out, alt: '' });
      if (k.cut) im.style.objectFit = 'contain';
      t.appendChild(im);
    } else {
      t.appendChild(h('span', { class: 'plus', text: '+' }));
      t.appendChild(h('span', { class: 'cap', text: cap }));
    }
    w.appendChild(t);
    if (localRec?.pendingUpload && !BUSY[key]) {
      w.appendChild(h('button', {
        type: 'button', class: 'btn xs', text: '重传照片',
        onclick: async () => {
          BUSY[key] = localRec.out;
          draw();
          try {
            await uploadCroppedPhoto(key, localRec);
            saveState();
          } catch (err) {
            toast(err.message || '同步失败，请稍后重试');
          } finally {
            delete BUSY[key];
            redo();
          }
        }
      }));
    }
    if (localRec?.needsFace && !localRec.pendingUpload && !BUSY[key]) {
      w.appendChild(h('button', {
        type: 'button', class: 'btn xs', text: '自动找脸',
        onclick: async () => {
          const pickedIn = cur;
          const rec = { ...localRec, manual: 0 };
          BUSY[key] = localRec.preview || localRec.src;
          draw();
          try {
            const output = await renderPhoto(rec, null, true);
            await uploadCroppedPhoto(key, rec, output);
            saveState();
          } catch (err) {
            toast(err.message || '自动找脸失败');
          } finally {
            delete BUSY[key];
            if (cur === pickedIn) redo();
          }
        }
      }));
    }
    if (hasImg && !BUSY[key]) {
      w.appendChild(
        h('div', { class: 'ops' }, [
          k.crop && localRec && localRec.src
            ? h('button', { type: 'button', text: '调位置', onclick: () => openCrop(key, redo) })
            : null,
          h('button', { type: 'button', class: 'del', text: '删除', onclick: () => removePhoto(key) })
        ])
      );
    }
    return w;
  }

  function geoHint(el, name, map) {
    el.textContent = '';
    if (map === 'rail' || !clean(name).trim()) return;
    loadCities().then(C => {
      const r = geoFind(C, name, map);
      el.textContent = r
        ? '✓ 已在地图上找到这个地方'
        : map === 'china'
          ? '中国地图上没找到这个地名，会放在一个默认位置'
          : '地图上没找到这个地名，会放在一个默认位置';
      el.style.color = r ? '#2f6b4f' : '#b8322a';
    });
  }

  const PANEL = {
    open(p) {
      p.append(letterPalette(), h('button',{type:'button',class:'btn xs',id:'letter-voice-open',text:'设置语音祝福',onclick:()=>tools?.openVoice()}));
      const a = h('input', { id: 'f-age', type: 'number', min: 1, max: 120, step: 1, inputmode: 'numeric' });
      a.value = state.age;
      a.addEventListener('input', () => {
        let v = Math.round(+a.value);
        if (!(v >= 1)) return;
        v = Math.min(120, v);
        state.age = v;
        changed();
      });
      a.addEventListener('blur', () => {
        a.value = state.age;
      });
      p.appendChild(field('寿星今年几岁', '填 1–120 的整数，封面上的银色气球数字会跟着变。', a));
      p.appendChild(
        h('div', { class: 'fld' }, [
          h('span', { class: 'lab', text: '封面照片' }),
          h('p', { class: 'hint', text: '选一张寿星的照片，横的、竖的、方的都可以，会自动抠图或放进相机屏幕里。' }),
          h('div', { class: 'tiles' }, [tile('cover', 'cover', '选照片')])
        ])
      );
      p.appendChild(
        h('div', { class: 'sub' }, [
          field(
            '寿星的名字', '用于生日卡和登机牌。', text('card-to', state.bp.a, 6, '你', v => { state.bp.a = v; }), 6
          ),
          field(
            '你的署名', '生日卡落款，与登机牌上的名字同步。', text('card-from', state.bp.b, 6, '我', v => { state.bp.b = v; }), 6
          ),
          field(
            '结尾祝福纸条（选填）',
            '这段话会写在结尾的手写纸条和可保存的生日卡上。',
            text('f-card', state.card, 120, '比如：新的一岁也要开心呀，祝你生日快乐！', v => { state.card = v; }, true),
            120
          )
        ])
      );
    },
    pola(p) {
      p.appendChild(
        h('div', { class: 'fld' }, [
          h('span', { class: 'lab', text: '拍立得里的照片' }),
          h('p', { class: 'hint', text: '选一张寿星的照片，脸在中间就好。寿星会挑一顶帽子戴上，再剪成一枚花边小圆卡插到蛋糕上。' }),
          h('div', { class: 'tiles' }, [tile('pola', 'pola', '选照片')])
        ])
      );
    },
    film(p) {
      p.appendChild(h('p', { class: 'todo', html: '<b>要做的事：</b>选 3–10 张你们的日常照片，每张配一句话。' }));
      state.film.forEach((_, i) => {
        p.appendChild(
          h('div', { class: 'sub' }, [
            h('h3', { text: '第 ' + (i + 1) + ' 格' }),
            h('div', { class: 'row' }, [
              tile('film' + i, 'film', '选照片'),
              h('div', { class: 'grow' }, [
                field(
                  '照片下面的一句话',
                  '最多 50 个字，字多了会自动缩小排好；不写就不显示文字。',
                  text('f-film' + i, state.film[i], 50, '比如：那天你笑得最大声', v => { state.film[i] = v; }, true),
                  50
                )
              ])
            ])
          ])
        );
      });
      const n = state.film.length;
      p.appendChild(
        h('div', { class: 'seg2' }, [
          n < 10
            ? h('button', {
                type: 'button',
                class: 'btn',
                text: '+ 再加一张',
                onclick: () => {
                  state.film.push('');
                  saveState();
                  redo();
                }
              })
            : null,
          n > 3
            ? h('button', {
                type: 'button',
                class: 'btn ghost danger',
                text: '删掉最后一格',
                onclick: () => {
                  state.film.pop();
                  removePhoto('film' + (n - 1));
                }
              })
            : null
        ])
      );
    },
    trip(p) {
      const mpMode = state.tripMap || 'world';
      const setM = m => () => {
        state.tripMap = m;
        saveState();
        redo();
      };
      const MAXN = TRIPMAX[mpMode] || 8;
      p.appendChild(
        h('div', { class: 'fld' }, [
          h('span', { class: 'lab', text: '用哪张地图' }),
          h('div', { class: 'seg2' }, [
            ['world', '世界地图'],
            ['china', '中国地图'],
            ['rail', '小火车手绘地图']
          ].map(x => h('button', { type: 'button', class: 'btn', 'aria-pressed': mpMode === x[0] ? 'true' : 'false', text: x[1], onclick: setM(x[0]) }))),
          h('p', {
            class: 'hint',
            text: mpMode === 'rail'
              ? '手绘地图不对应真实位置，国内国外的地名都能写，小火车会一站站开过去。'
              : '填城市名，会自动放到地图上对应的位置。'
          })
        ])
      );
      p.appendChild(field('从哪儿出发', null, text('f-home', state.home, 8, '上海', v => { state.home = v; }), 8));
      state.trip.forEach((s, i) => {
        if (i >= MAXN) return;
        const gh = h('p', { class: 'hint' });
        geoHint(gh, s.city, mpMode);
        p.appendChild(
          h('div', { class: 'sub' }, [
            h('h3', { text: '第 ' + (i + 1) + ' 站' }),
            field(
              '去的地方',
              null,
              text('f-city' + i, s.city, 8, '比如：' + DEFT[mpMode][i % DEFT[mpMode].length], v => {
                s.city = v;
                clearTimeout(gh.t);
                gh.t = setTimeout(() => geoHint(gh, v, mpMode), 300);
              }),
              8
            ),
            gh,
            h('div', { class: 'fld' }, [
              h('span', { class: 'lab', text: '照片（1–3 张，横竖都行）' }),
              h('div', { class: 'tiles' }, [0, 1, 2].map(j => tile(`trip${i}_${j}`, 'trip', `第 ${j + 1} 张`)))
            ]),
            field('配文', '最多 50 个字；不写就只显示照片。', text('f-tl' + i, s.l, 50, '', v => { s.l = v; }, true), 50)
          ])
        );
      });
      const n = state.trip.length;
      p.appendChild(
        h('div', { class: 'seg2' }, [
          n < MAXN
            ? h('button', {
                type: 'button',
                class: 'btn',
                text: '+ 加一站',
                onclick: () => {
                  state.trip.push({ city: '', l: '' });
                  saveState();
                  redo();
                }
              })
            : null,
          n > 2
            ? h('button', {
                type: 'button',
                class: 'btn ghost danger',
                text: '删掉最后一站',
                onclick: () => {
                  state.trip.pop();
                  [0, 1, 2].forEach(j => {
                    if (state.media) delete state.media[`trip${n - 1}_${j}`];
                    putImgLocal(`trip${n - 1}_${j}`, null);
                  });
                  saveState();
                  redo();
                }
              })
            : null
        ])
      );
      p.appendChild(
        h('p', {
          class: 'hint',
          text: mpMode === 'rail'
            ? state.trip.length > 4
              ? '小火车地图上只有 4 个站，只会用前 4 站。'
              : '小火车地图最多 4 站。'
            : '2–8 站，想去几站就加几站。'
        })
      );
      if (mpMode !== 'rail') {
        const bp = state.bp || (state.bp = { a: '', b: '', f: '' });
        p.appendChild(
          h('div', { class: 'sub' }, [
            h('h3', { text: '最后的登机牌' }),
            h('p', { class: 'hint', text: '飞完最后一站会递上一张登机牌，「乘客」写的是「寿星 & 你」。不填就写「你 & 我」。' }),
            field('寿星的名字', null, text('f-bpa', bp.a, 6, '你', v => { bp.a = v; }), 6),
            field('你的名字', null, text('f-bpb', bp.b, 6, '我', v => { bp.b = v; }), 6),
            field('航班名', '登机牌上「航班 FLIGHT」那一格。', text('f-bpf', bp.f, 8, 'LOVE航班', v => { bp.f = v; }), 8)
          ])
        );
      }
    },
    wish(p) {
      [0, 1, 2].forEach(i => {
        p.appendChild(field(`第 ${i + 1} 签`, null, text('f-wish' + i, state.wish[i], 50, DEF.wish[i], v => { state.wish[i] = v; }), 50));
      });
    },
    coupon(p) {
      [0, 1, 2].forEach(i => {
        p.appendChild(
          field(
            `第 ${i + 1} 张券的名字`,
            i === 0 ? '最多 7 个字，字少就写大一点，字多就自动缩小；不写就用默认名字。' : null,
            text('f-ct' + i, state.coupons[i], 7, DEF.coupons[i], v => { state.coupons[i] = v; }),
            7
          )
        );
      });
    },
    kids(p) {
      p.appendChild(
        h('div', { class: 'fld' }, [
          h('span', { class: 'lab', text: '你们俩的照片' }),
          h('p', { class: 'hint', text: '一人一张（小时候的、现在的都可以）。方的、长方形的都行，会自动裁成正方形放进拍立得，拖到一起就拼成一张合影。' }),
          h('div', { class: 'tiles' }, [tile('kidL', 'kidL', '左边：寿星'), tile('kidR', 'kidR', '右边：你')])
        ])
      );
    },
    cake(p) {
      const custom = state.cakeMode === 'custom';
      const set = m => () => {
        state.cakeMode = m;
        saveState();
        redo();
      };
      p.appendChild(
        h('div', { class: 'fld' }, [
          h('span', { class: 'lab', text: '纸条上的祝福' }),
          h('div', { class: 'seg2' }, [
            h('button', { type: 'button', class: 'btn', 'aria-pressed': custom ? 'false' : 'true', text: '用默认的手写祝福（推荐）', onclick: set('default') }),
            h('button', { type: 'button', class: 'btn', 'aria-pressed': custom ? 'true' : 'false', text: '自己写', onclick: set('custom') })
          ]),
          h('p', {
            class: 'hint',
            text: custom
              ? '纸条会按字数自动排成蛋糕；空着的那条用默认文案。按括号里的字数写，效果最好。'
              : '默认的手写字排得最工整，什么都不用填。'
          })
        ])
      );
      if (custom) {
        DEF.strips.forEach(s => {
          p.appendChild(field(s[1], null, text('f-st-' + s[0], state.cake[s[0]], s[2], s[3], v => { state.cake[s[0]] = v; }), s[2]));
        });
      }
    },
    gift(p) {
      p.appendChild(h('div', {class:'fld'}, [h('span',{class:'lab',text:'礼物照片（选填）'}),
        h('p',{class:'hint',text:'照片仅接受本地上传，会在礼物到达后出现。'}),
        h('div',{class:'tiles'},[tile('gift','gift','礼物照片')])]));
      p.appendChild(
        field(
          '让寿星去哪儿看礼物',
          '画面上那句「去门口看看？」里的「门口」，比如：快递柜、枕头下面。最多 6 个字。',
          text('f-door', state.door, 6, '门口', v => { state.door = v; }),
          6
        )
      );
    },
    plan(p) {
      p.appendChild(h('p',{class:'hint',text:'每一幕都可以关闭。拆礼物开启时排在最前；全部关闭时显示一张简洁生日祝福页。'}));
      const list = h('div',{class:'letter-order'});
      const order = state.chapterOrder;
      function sceneToggle(seg) {
        const input = h('input',{type:'checkbox','aria-label':'开启' + seg.name});
        input.checked = segOn(seg);
        input.onchange = () => { state.on[seg.id] = input.checked; saveState(); draw(); refresh(true);
          Array.from($('panel').querySelectorAll('input[type=checkbox]')).find(box=>box.getAttribute('aria-label')===('开启' + seg.name))?.focus();
        };
        return input;
      }
      const opening = SEGS[0];
      list.append(h('div',{class:'row'},[
        h('button',{type:'button',class:'btn ghost xs',text:opening.name,onclick:()=>jumpLetter(opening.id)}), sceneToggle(opening)
      ]));
      order.forEach((id,index) => {
        const seg = SEGS.find(item => item.id === id);
        const move = delta => {
          const to = index + delta;
          [order[index],order[to]] = [order[to],order[index]];
          updateOrder();
          saveState(); draw(); $('panel').querySelectorAll('.letter-order .row')[to+1]?.querySelector('button')?.focus();
        };
        list.append(h('div',{class:'row'},[
          h('button',{type:'button',class:'btn ghost xs',text:seg.name + (segOn(seg) ? '' : '（已关闭）'),onclick:()=>jumpLetter(id)}),
          sceneToggle(seg),
          h('button',{type:'button',class:'btn xs',text:'上移','aria-label':'上移' + seg.name,disabled:index===0,onclick:()=>move(-1)}),
          h('button',{type:'button',class:'btn xs',text:'下移','aria-label':'下移' + seg.name,disabled:index===order.length-1,onclick:()=>move(1)})
        ]));
      });
      p.append(list, h('button',{type:'button',class:'btn xs',text:'恢复默认顺序',onclick:()=>{ state.chapterOrder=LC.chapterOrder(); updateOrder(); saveState(); draw(); }}));
      const cardToggle=h('input',{type:'checkbox'});
      cardToggle.checked=state.showBirthdayCard;
      cardToggle.onchange=()=>{state.showBirthdayCard=cardToggle.checked;saveState();};
      p.append(h('label',{class:'row'},[cardToggle,'提供生日卡下载']));
      const review = h('div',{class:'letter-check'});
      letterReview(review);
      p.append(review);
    },
    bgm(p) {
      const enabled = h('input',{type:'checkbox'});
      enabled.checked = state.musicEnabled;
      enabled.onchange=()=>{
        state.musicEnabled=enabled.checked;
        if (!state.musicEnabled) { bgmCtrl?.pause(); $('bgm-preview-audio')?.pause(); }
        $('music').hidden=!state.musicEnabled;
        saveState(); draw();
      };
      p.append(h('label',{class:'row'},[enabled,'播放背景音乐']));
      if (!state.musicEnabled) return;
      const bgm = state.bgm || (state.bgm = { mode: 'default', url: '', title: '', volume: 0.25 });
      const isCustom = bgm.mode === 'custom';
      const setMode = mode => () => {
        bgm.mode = mode;
        if (bgmCtrl) bgmCtrl.syncConfig({ autoPlayIfPlaying: true });
        saveState();
        draw();
      };

      p.appendChild(h('p', { class: 'todo', text: '默认使用原版内置轻柔旋律，也可上传你们的专属歌曲或粘贴在线音频链接。' }));
      p.appendChild(
        h('div', { class: 'fld' }, [
          h('span', { class: 'lab', text: '音乐来源' }),
          h('div', { class: 'seg2' }, [
            h('button', {
              type: 'button',
              class: 'btn',
              'aria-pressed': isCustom ? 'false' : 'true',
              text: '原版内置轻柔旋律（推荐默认）',
              onclick: setMode('default')
            }),
            h('button', {
              type: 'button',
              class: 'btn',
              'aria-pressed': isCustom ? 'true' : 'false',
              text: '自定义专属音乐',
              onclick: setMode('custom')
            })
          ])
        ])
      );

      p.appendChild(
        h('p', {
          class: 'bgm-note',
          html: '备注：可访问 <a href="https://fangpiw.com" target="_blank" rel="noopener">fangpiw.com</a> 下载 bgm'
        })
      );

      const previewAudio = h('audio', {
        id: 'bgm-preview-audio',
        class: 'bgm-audio',
        controls: true,
        preload: 'none'
      });
      const syncAudioPreview = () => {
        const src = bgm.mode === 'custom' && bgm.url ? bgm.url : '/bgm.mp3';
        if (previewAudio.getAttribute('src') !== src) {
          previewAudio.setAttribute('src', src);
        }
        previewAudio.volume = Math.max(0.1, Math.min(1, Number(bgm.volume || 0.25)));
      };

      if (isCustom) {
        const fileInput = h('input', {
          id: 'bgm-file-input',
          type: 'file',
          accept: 'audio/*,.mp3,.wav,.m4a,.ogg',
          hidden: true
        });
        const statusSpan = h('span', {
          id: 'bgm-upload-status',
          class: 'bgm-status',
          text: bgm.url ? '已配置专属音频' : '支持 MP3 / M4A / WAV（≤10MB）'
        });
        const uploadLabel = h('label', { class: 'btn' }, [
          h('span', { text: '上传本地音频文件' }),
          fileInput
        ]);

        const urlInput = h('input', {
          id: 'f-bgm-url',
          type: 'text',
          placeholder: '上传后自动填入，或粘贴在线 MP3 URL'
        });
        urlInput.value = bgm.url || '';
        urlInput.addEventListener('input', () => {
          bgm.url = urlInput.value.trim();
          if (bgmCtrl) bgmCtrl.syncConfig({ autoPlayIfPlaying: true });
          syncAudioPreview();
          saveState();
        });

        const titleInput = text('f-bgm-title', bgm.title || '', 80, '例如：我们的歌', v => {
          bgm.title = v;
        });

        fileInput.addEventListener('change', async () => {
          const file = fileInput.files && fileInput.files[0];
          fileInput.value = '';
          if (!file) return;
          statusSpan.textContent = '正在上传音频…';
          try {
            const fd = new FormData();
            fd.append('file', file, file.name || 'bgm.mp3');
            const res = await fetch('/api/studio/upload?kind=audio', {
              method: 'POST',
              headers: { 'x-access-token': accessToken },
              body: fd
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.url) {
              throw new Error(data.error || '音频上传失败');
            }
            bgm.url = data.url;
            if (!bgm.title) {
              bgm.title = String(file.name || '').replace(/\.[^.]+$/, '').slice(0, 80);
              titleInput.value = bgm.title;
            }
            urlInput.value = data.url;
            statusSpan.textContent = '音频已上传 ✓';
            if (bgmCtrl) bgmCtrl.syncConfig({ autoPlayIfPlaying: true });
            syncAudioPreview();
            saveState();
          } catch (err) {
            statusSpan.textContent = err.message || '上传失败';
            toast(err.message || '音频上传失败');
          }
        });

        p.appendChild(
          h('div', { class: 'sub' }, [
            h('div', { class: 'bgm-upload-row' }, [uploadLabel, statusSpan]),
            field('音频地址', '上传本地文件后自动填入，也可填写公网 MP3 音频链接。', urlInput),
            field('曲目备注名称', null, titleInput, 80)
          ])
        );
      }

      const volVal = Math.round(Math.max(0.1, Math.min(1, Number(bgm.volume || 0.25))) * 100);
      const volText = h('strong', { id: 'bgm-vol-label', text: `${volVal}%` });
      const volSlider = h('input', {
        id: 'bgm-vol-range',
        type: 'range',
        min: 10,
        max: 100,
        step: 5
      });
      volSlider.value = String(volVal);
      volSlider.addEventListener('input', () => {
        const pct = Number(volSlider.value);
        volText.textContent = `${pct}%`;
        bgm.volume = Number((pct / 100).toFixed(2));
        if (bgmCtrl) bgmCtrl.syncConfig({ autoPlayIfPlaying: false });
        syncAudioPreview();
        saveState();
      });

      syncAudioPreview();
      p.appendChild(
        h('div', { class: 'sub' }, [
          h('div', { class: 'fld' }, [
            h('span', { class: 'lab' }, ['默认播放音量：', volText]),
            h('div', { class: 'bgm-vol-row' }, [volSlider])
          ]),
          h('div', { class: 'fld' }, [
            h('span', { class: 'lab', text: '试听当前音乐' }),
            previewAudio,
            letterClipEditor(previewAudio, bgm)
          ])
        ])
      );
    },

    access(p) {
      const access = ensureAccess();
      p.appendChild(
        h('p', {
          class: 'todo',
          text: '可设置零点倒计时解锁、访问口令锁，并在这里随时查看寿星写给你的回信。'
        })
      );

      // 1. Scheduled unlock
      const dtInput = h('input', {
        id: 'acc-unlock-at',
        type: 'datetime-local',
        value: isoToLocalInputValue(access.unlockAt)
      });
      dtInput.addEventListener('change', () => {
        access.unlockAt = localInputValueToIso(dtInput.value);
        saveState();
      });
      const clearDtBtn = h('button', {
        type: 'button',
        class: 'btn xs',
        text: '清空',
        onclick: () => {
          access.unlockAt = '';
          dtInput.value = '';
          saveState();
        }
      });

      const lockTitleInput = h('input', {
        id: 'acc-lock-title',
        type: 'text',
        maxlength: 40,
        placeholder: '这封生日来信正在路上',
        value: access.lockTitle || ''
      });
      lockTitleInput.addEventListener('input', () => {
        access.lockTitle = lockTitleInput.value;
        saveState();
      });

      const lockHintInput = h('input', {
        id: 'acc-lock-hint',
        type: 'text',
        maxlength: 100,
        placeholder: '时间一到，信封就会为你启封',
        value: access.lockHint || ''
      });
      lockHintInput.addEventListener('input', () => {
        access.lockHint = lockHintInput.value;
        saveState();
      });

      p.appendChild(
        h('div', { class: 'sub' }, [
          h('h3', { text: '定时解锁倒计时（选填）' }),
          h('div', { class: 'fld' }, [
            h('label', { for: 'acc-unlock-at', text: '预约开启时间（留空则发布后立即可以打开）' }),
            h('p', { class: 'hint', text: '设在 TA 生日零点，提前发出链接会展示倒计时页，到点自动开启。' }),
            h('div', { class: 'sx-dt-row' }, [dtInput, clearDtBtn])
          ]),
          field('倒计时页主标题', '', lockTitleInput, 40),
          field('倒计时页副文案', '', lockHintInput, 100)
        ])
      );

      // 2. Passcode lock
      const passToggle = h('input', { id: 'acc-pass-on', type: 'checkbox' });
      passToggle.checked = Boolean(access.passcodeEnabled);
      const passInput = h('input', {
        id: 'acc-pass-val',
        type: 'text',
        maxlength: 8,
        placeholder: '例如：0520 或 LOVE',
        autocomplete: 'off',
        value: access.passcode || ''
      });
      passInput.addEventListener('input', () => {
        const cleaned = passInput.value.replace(/[^0-9a-zA-Z]/g, '').slice(0, 8);
        if (cleaned !== passInput.value) passInput.value = cleaned;
        access.passcode = cleaned;
        saveState();
      });
      const passHintInput = h('input', {
        id: 'acc-pass-hint',
        type: 'text',
        maxlength: 60,
        placeholder: '例如：我们的纪念日 4 位数字',
        value: access.passcodeHint || ''
      });
      passHintInput.addEventListener('input', () => {
        access.passcodeHint = passHintInput.value;
        saveState();
      });
      const passBox = h('div', { class: 'fld' }, [
        field('访问口令（1–8 位数字或字母，不区分大小写）', '', passInput, 8),
        field('口令提示语（选填）', '', passHintInput, 60)
      ]);
      passBox.hidden = !access.passcodeEnabled;
      passToggle.addEventListener('change', () => {
        access.passcodeEnabled = passToggle.checked;
        passBox.hidden = !passToggle.checked;
        saveState();
      });

      p.appendChild(
        h('div', { class: 'sub' }, [
          h('h3', { text: '专属访问口令（选填）' }),
          h('label', { class: 'row', style: 'align-items:center;cursor:pointer;font-size:13.5px' }, [
            passToggle,
            h('span', { text: '开启访问口令锁（输入正确口令才能启封）' })
          ]),
          passBox
        ])
      );

      // 3. Recipient replies toggle & inbox
      const replyToggle = h('input', { id: 'acc-reply-on', type: 'checkbox' });
      replyToggle.checked = access.replyEnabled !== false;
      const replyPromptInput = h('input', {
        id: 'acc-reply-prompt',
        type: 'text',
        maxlength: 80,
        placeholder: '读完这封信，有什么想回寄给我的话吗？',
        value: access.replyPrompt || ''
      });
      replyPromptInput.addEventListener('input', () => {
        access.replyPrompt = replyPromptInput.value;
        saveState();
      });
      const replyPromptFld = field('回信引导语', '', replyPromptInput, 80);
      replyPromptFld.hidden = access.replyEnabled === false;
      replyToggle.addEventListener('change', () => {
        access.replyEnabled = replyToggle.checked;
        replyPromptFld.hidden = !replyToggle.checked;
        saveState();
      });

      const countSpan = h('span', { class: 'sx-inbox-count' });
      const listDiv = h('div', { class: 'sx-inbox-list' });
      const refreshBtn = h('button', {
        type: 'button',
        class: 'btn xs',
        text: '刷新回信',
        onclick: () => refreshLetterReplies(refreshBtn)
      });
      renderRepliesListInto(listDiv, countSpan);

      p.appendChild(
        h('div', { class: 'sub' }, [
          h('h3', { text: '寿星回信与收件箱' }),
          h('label', { class: 'row', style: 'align-items:center;cursor:pointer;font-size:13.5px' }, [
            replyToggle,
            h('span', { text: '允许寿星在读完信后写一封回信给你' })
          ]),
          replyPromptFld,
          h('div', { class: 'sx-inbox' }, [
            h('div', { class: 'sx-inbox-head' }, [
              h('h4', { class: 'sx-inbox-title' }, ['收到的回信 ', countSpan]),
              refreshBtn
            ]),
            listDiv
          ])
        ])
      );
    }
  };

  function draw() {
    $('music').hidden = !state.musicEnabled;
    if (!state.musicEnabled) bgmCtrl?.pause();
    drawSteps();
    const s = STEPS[cur];
    const p = $('panel');
    const keep = draw.last === cur;
    const sc = [window.scrollY, p.scrollTop, p.parentNode ? p.parentNode.scrollTop : 0];
    draw.last = cur;
    p.innerHTML = '';
    const card = h('div', { class: 'card' });
    if (s.isPlan) {
      card.append(h('h2',{text:'章节编排与发布前检查'}));
      PANEL.plan(card);
    } else if (s.isBgm) {
      card.appendChild(h('h2', null, [h('span', { text: '背景音乐 BGM 设置' })]));
      PANEL.bgm(card);
    } else if (s.isAccess) {
      card.appendChild(h('h2', null, [h('span', { text: '定时解锁、口令与寿星回信' })]));
      PANEL.access(card);
    } else {
      const on = segOn(s);
      const head = h('h2', null, [h('span', { text: `第 ${cur + 1} 关 · ${s.name}` })]);
      if (s.opt && on) {
        head.appendChild(
          h('button', {
            type: 'button',
            class: 'btn ghost danger',
            text: '不要这个环节',
            onclick: () => {
              state.on[s.id] = false;
              saveState();
              redo();
            }
          })
        );
      }
      card.appendChild(head);
      if (!on) {
        card.appendChild(
          h('div', { class: 'offbox' }, [
            h('p', { class: 'todo', text: '这一关已经关掉了，寿星不会看到它，你填过的内容还留着。' }),
            h('button', {
              type: 'button',
              class: 'btn pri',
              text: '把这一关加回来',
              onclick: () => {
                state.on[s.id] = true;
                saveState();
                redo();
              }
            })
          ])
        );
      } else {
        PANEL[s.id](card);
      }
    }
    p.appendChild(card);
    $('pos').textContent = `${cur + 1} / ${STEPS.length}`;
    $('prev').disabled = cur === 0;
    $('next').textContent = cur === STEPS.length - 1 ? '从头预览整站' : '下一关 ›';
    const previewSeg = previewScene(s);
    $('zoom').disabled = $('replay').disabled = !segOn(previewSeg);
    $('replay').textContent = previewSeg.id === 'open' && !openPlay ? '播放这一关' : '重播这一关';
    if (keep) {
      p.scrollTop = sc[1];
      if (p.parentNode) p.parentNode.scrollTop = sc[2];
      window.scrollTo(0, sc[0]);
    }
  }

  // ==================== Fullscreen Preview ====================
  function placeX(W, H, w, hh, rot) {
    const x = $('fullx');
    const bar = rot ? (H - w) / 2 : (W - w) / 2;
    const out = bar >= 44;
    const sz = 30;
    const lx = out ? w / 2 + bar / 2 : w / 2 - 10 - sz / 2;
    const ly = -hh / 2 + 12 + sz / 2;
    const sx = rot ? W / 2 - ly : W / 2 + lx;
    const sy = rot ? H / 2 + lx : H / 2 + ly;
    x.style.left = (sx - sz / 2) + 'px';
    x.style.top = (sy - sz / 2) + 'px';
    x.style.transform = rot ? 'rotate(90deg)' : 'none';
  }

  function fitFull() {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const b = $('fullbox');
    const rot = H > W;
    const w = rot ? Math.min(H, (W * 16) / 9) : Math.min(W, (H * 16) / 9);
    const hh = (w * 9) / 16;
    b.style.width = w + 'px';
    b.style.height = hh + 'px';
    b.style.transform = 'translate(-50%,-50%)' + (rot ? ' rotate(90deg)' : '');
    placeX(W, H, w, hh, rot);
  }

  function openFull(list) {
    pv.stop();
    $('full').classList.add('on');
    fitFull();
    fp.play(list, 0);
  }

  function closeFull() {
    fp.stop();
    bgmCtrl.pause();
    $('full').classList.remove('on');
    refresh(true);
  }

  // ==================== Publish Modal ====================
  const publishModal = $('publish-modal');
  $('slug-prefix').textContent = `${window.location.origin}/p/`;

  $('openPublish').addEventListener('click', () => {
    if (isLocked()) {
      showPublishedLocked(sessionMeta);
      return;
    }
    const isSecond = Number((sessionMeta && sessionMeta.publishCount) || 0) >= 1 && Boolean(sessionMeta && sessionMeta.slug);
    const slugInput = $('slug-input');
    slugInput.value = (sessionMeta && sessionMeta.slug) || '';
    slugInput.readOnly = isSecond;
    const slugLabel = $('slug-help-label');
    if (slugLabel) {
      slugLabel.textContent = isSecond
        ? '专属短链后缀已绑定（第 2 次发布将直接更新原网址内容）'
        : '自定义短链后缀（选填，支持英文字母、数字、短横线）';
    }
    const warnEl = $('publish-warning');
    if (warnEl) {
      warnEl.innerHTML = isSecond
        ? `<strong>最后 1 次更新机会（第 2 / 2 次）：</strong>确认后将使用当前配置覆盖更新原专属网址 <code>/p/${sessionMeta.slug}</code>，随后通行证将永久锁定，无法再修改。`
        : '<strong>发布前请确认：</strong>每个定制通行证共有 <strong>2 次正式发布机会</strong>。首次发布后可打开链接检查效果，若需微调照片、文案或音乐，可回到本页修改并再发布 1 次（更新原网址内容），第 2 次发布后将永久锁定。';
      warnEl.hidden = false;
    }
    const confirmBtn = $('confirm-publish-btn');
    confirmBtn.disabled = false;
    confirmBtn.textContent = isSecond ? '确认更新并锁定（第 2 / 2 次）' : '确认发布（第 1 / 2 次）';
    $('publish-error').textContent = '';
    $('publish-form').hidden = false;
    $('publish-result').hidden = true;
    const count = letterReview($('letter-preflight'));
    $('letter-review-ack').hidden = !count;
    $('letter-review-ack').firstElementChild.checked = false;
    publishModal.showModal();
  });

  $('publish-close').addEventListener('click', () => {
    publishModal.close();
  });

  const contEditBtn = $('continue-edit-after-pub');
  if (contEditBtn) {
    contEditBtn.addEventListener('click', () => publishModal.close());
  }

  publishModal.addEventListener('click', e => {
    if (e.target === publishModal) publishModal.close();
  });

  publishModal.addEventListener('close', () => {
    if (isLocked()) {
      showPublishedLocked(sessionMeta);
    } else {
      syncPublishQuotaUI();
    }
  });

  $('publish-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('confirm-publish-btn');
    const errEl = $('publish-error');
    btn.disabled = true;
    errEl.textContent = '';

    try {
      if (!$('letter-review-ack').hidden && !$('letter-review-ack').firstElementChild.checked) {
        throw new Error('请先确认发布前的检查提示。');
      }
      if (mediaBusy()) {
        throw new Error('还有照片尚未上传，请回到对应环节完成上传。');
      }
      if (draftConflict) throw new Error('请先处理本机和云端草稿冲突。');
      await flushDraftSave({ drain: true });
      if (localDraft) throw new Error('草稿还没有同步，请检查网络后重试。');

      const desiredSlug = $('slug-input').value.trim();
      const res = await fetch('/api/studio/publish', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-access-token': accessToken
        },
        body: JSON.stringify({
          slug: desiredSlug,
          config: state,
          baseDraftVersion: draftVersion
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || '发布失败，请重试');
      }

      sessionMeta = {
        ...sessionMeta,
        published: true,
        publishCount: Number(data.publishCount || (Number((sessionMeta && sessionMeta.publishCount) || 0) + 1)),
        maxPublishes: Number(data.maxPublishes || 2),
        remainingPublishes: Number(data.remainingPublishes ?? 0),
        publishLocked: Boolean(data.publishLocked),
        slug: data.slug,
        publishedUrl: data.fullUrl,
        qrDataUrl: data.qrDataUrl,
        publishedAt: data.publishedAt
      };
      if (Number.isInteger(data.draftVersion)) {
        draftVersion = data.draftVersion;
        clientVersion = data.draftVersion;
      }

      $('publish-form').hidden = true;
      $('publish-warning').hidden = true;
      $('publish-result').hidden = false;
      $('result-full-url').value = data.fullUrl || '';
      $('visit-result-url').href = data.fullUrl || '#';
      $('result-qr-img').src = data.qrDataUrl || '';
      $('download-qr-btn').href = data.qrDataUrl || '#';

      const bannerEl = $('publish-success-banner');
      const noteEl = $('publish-locked-note');
      const contBtn = $('continue-edit-after-pub');
      if (sessionMeta.publishLocked) {
        if (bannerEl) bannerEl.textContent = '第 2 次更新已生效！专属生日网址已最终锁定保护，可发给寿星。';
        if (noteEl) noteEl.textContent = '本次定制的 2 次正式发布机会已全部使用，之后输入同一激活码或打开配置台将直接展示此交付卡片。';
        if (contBtn) contBtn.hidden = true;
        setSavedBadge('已发布并锁定');
      } else {
        if (bannerEl) bannerEl.textContent = '第 1 次发布成功！专属生日网址已生成，可先打开检查效果。';
        if (noteEl) noteEl.textContent = '小提示：你还有 1 次免费修改并重新发布机会，关闭弹窗即可继续微调并更新此网址（换浏览器输入同一激活码或接力码也可接续编辑）；无需修改则可直接分享给 TA。';
        if (contBtn) contBtn.hidden = false;
        setSavedBadge('已发布（剩 1 次更新机会） ✓');
      }
      btn.disabled = false;
      syncPublishQuotaUI();
    } catch (err) {
      errEl.textContent = err.message;
      btn.disabled = false;
    }
  });

  $('copy-result-url').addEventListener('click', async () => {
    const val = $('result-full-url').value;
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      $('copy-result-url').textContent = '已复制 ✓';
      setTimeout(() => { $('copy-result-url').textContent = '复制专属网址'; }, 1600);
    } catch {
      $('result-full-url').select();
    }
  });

  $('locked-copy-url').addEventListener('click', async () => {
    const val = $('locked-full-url').value;
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      $('locked-copy-url').textContent = '已复制 ✓';
      setTimeout(() => { $('locked-copy-url').textContent = '复制专属网址'; }, 1600);
    } catch {
      $('locked-full-url').select();
    }
  });

  for (const id of ['result-keepsake', 'locked-keepsake']) {
    document.getElementById(id).addEventListener('click', () => {
      window.BirthdayCard.open('letter', state, sessionMeta);
    });
  }

  const resultPosterBtn = $('result-poster-btn');
  if (resultPosterBtn) resultPosterBtn.addEventListener('click', openLetterPosterModal);
  const lockedPosterBtn = $('locked-poster-btn');
  if (lockedPosterBtn) lockedPosterBtn.addEventListener('click', openLetterPosterModal);
  const lockedRefreshBtn = $('locked-refresh-replies');
  if (lockedRefreshBtn) {
    lockedRefreshBtn.addEventListener('click', () => refreshLetterReplies(lockedRefreshBtn));
  }

  // ==================== Gate Redeem Form ====================
  $('gate-redeem-form').addEventListener('submit', async e => {
    e.preventDefault();
    const code = $('gate-code-input').value.trim();
    if (!code) return;
    const btn = $('gate-unlock-btn');
    const errEl = $('gate-error');
    btn.disabled = true;
    errEl.textContent = '';
    try {
      const res = await fetch('/api/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.accessToken) {
        throw new Error(data.error || '激活码无效或已被使用');
      }
      localStorage.setItem(TOKEN_KEY, data.accessToken);
      window.location.replace(data.studioUrl || `/studio/letter#token=${encodeURIComponent(data.accessToken)}`);
    } catch (err) {
      errEl.textContent = err.message;
      btn.disabled = false;
    }
  });

  // ==================== Studio Bootstrap ====================
  async function loadSession(token) {
    const res = await fetch('/api/studio/session', {
      headers: { 'x-access-token': token }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || '通行证无效');
      err.code = data.code || '';
      throw err;
    }
    return data;
  }

  $('reloadDraft').addEventListener('click', async () => {
    try {
      const sess = await loadSession(accessToken);
      sessionMeta = sess;
      if (sess.publishLocked || sess.takenDown) {
        showPublishedLocked(sess);
        return;
      }
      state = LC.normalizeLetterConfig(sess.config);
      updateOrder();
      draftVersion = Number(sess.draftVersion || 0);
      clientVersion = draftVersion;
      try {
        const stored = JSON.parse(localStorage.getItem(backupKey()) || '{}');
        if (localDraft?.owner === stored.owner) localStorage.removeItem(backupKey());
      } catch {}
      localDraft = null;
      draftConflict = false;
      $('reloadDraft').hidden = true;
      $('keepDraft').hidden = true;
      syncPublishQuotaUI();
      setSavedBadge(sess.publishCount > 0 ? '已发布（剩 1 次更新机会） ✓' : '已同步至云端 ✓');
      redo();
      toast('已加载最新草稿');
    } catch (err) {
      toast(err.message || '同步失败');
    }
  });

  $('keepDraft').addEventListener('click', async () => {
    try {
      const sess = await loadSession(accessToken);
      if (sess.publishLocked || sess.takenDown) return showPublishedLocked(sess);
      sessionMeta = sess;
      draftVersion = Number(sess.draftVersion || 0);
      clientVersion = draftVersion;
      draftConflict = false;
      $('reloadDraft').hidden = true;
      $('keepDraft').hidden = true;
      syncPublishQuotaUI();
      saveState();
      await flushDraftSave();
    } catch (err) {
      toast(err.message || '同步失败');
    }
  });

  function startWorkbench() {
    LP.setupAudioBoostAndUnlock();
    bgmCtrl = LP.createBgmController($('bgm'), {
      initialEnabled: true,
      getBgmConfig: () => state.bgm,
      canPlay: () => state.musicEnabled
    });

    $('music').hidden = !state.musicEnabled;
    const playerOpts = {
      getState: () => state,
      getMediaRec,
      onError: msg => toast(msg),
      onHookWindow: w => bgmCtrl.hookWindow(w)
    };
    pv = new LP.Player($('pv'), {
      ...playerOpts,
      quickPreview: true,
      onSceneShown(seg) {
        clearTimeout(warmT);
        warmT = setTimeout(() => {
          if (document.hidden || STEPS[cur] !== seg) return;
          const next = STEPS.slice(cur + 1).find(step => !step.isMeta && segOn(step));
          LP.warmScene(next, state);
        }, 600);
      }
    });
    fp = new LP.Player($('fullbox'), playerOpts);

    window.addEventListener('resize', () => {
      if ($('full').classList.contains('on')) fitFull();
    });
    $('fullx').addEventListener('click', closeFull);
    $('zoom').addEventListener('click', () => {
      const previewSeg = previewScene();
      if (segOn(previewSeg)) openFull([previewSeg]);
    });
    $('playAll').addEventListener('click', () => openFull(LC.playbackScenes(state)));
    $('replay').addEventListener('click', () => {
      openPlay = true;
      draw();
      refresh(true);
    });
    $('prev').addEventListener('click', () => setCur(cur - 1));
    $('next').addEventListener('click', () => {
      if (cur === STEPS.length - 1) openFull(LC.playbackScenes(state));
      else setCur(cur + 1);
    });
    const openBgmBtn = $('openBgm');
    if (openBgmBtn) {
      openBgmBtn.addEventListener('click', () => {
        const bgmIdx = STEPS.findIndex(st => st.isBgm);
        if (bgmIdx >= 0) setCur(bgmIdx);
      });
    }
    const copyRecBtn = $('copyRecoveryCode');
    if (copyRecBtn) {
      copyRecBtn.addEventListener('click', async () => {
        const code = (sessionMeta && (sessionMeta.recoveryCode || sessionMeta.redeemCode)) || '';
        if (!code) return;
        try {
          await navigator.clipboard.writeText(code);
          toast(`接力码 ${code} 已复制，换浏览器输入即可继续编辑`);
        } catch {
          toast(`接力码：${code}`);
        }
      });
    }

    ['pointerup', 'touchend', 'click', 'keydown'].forEach(ev => {
      window.addEventListener(
        ev,
        e => {
          if (e.target.closest && e.target.closest('#playAll, #zoom, #replay')) {
            bgmCtrl.tryStart();
            LP.acUnlock();
          }
        },
        true
      );
    });

    $('music').addEventListener('click', function () {
      const next = bgmCtrl.setEnabled(!bgmCtrl.isEnabled());
      this.textContent = next ? '音乐：开' : '音乐：关';
      this.setAttribute('aria-pressed', next ? 'true' : 'false');
    });

    try {
      const savedStep = sessionStorage.getItem(CUR_STEP_KEY) || 'open';
      const legacyOrder = [...SEGS.map(seg=>seg.id), 'bgm', 'access'];
      const id = /^\d+$/.test(savedStep) ? legacyOrder[Number(savedStep)] : savedStep;
      cur = Math.max(0, STEPS.findIndex(step=>step.id===id));
      if (!STEPS[cur].isMeta) lastSceneIdx = cur;
    } catch {
      cur = 0;
    }

    tools = window.mountStudioDeliveryTools({get:()=>state, token:()=>accessToken, save:saveState, uploadMedia:uploadAudio,
      busy:mediaBusy, saved:()=>!localDraft && !draftConflict, flush:()=>flushDraftSave({drain:true}), pauseMusic:()=>bgmCtrl.pause()});
    draw();
    refresh(true);
  }

  async function init() {
    const urlParams = new URLSearchParams(window.location.search);
    const paramToken = (new URLSearchParams(location.hash.slice(1)).get('token') || urlParams.get('token') || '').trim();
    if (paramToken) history.replaceState(null, '', '/studio/letter');
    let savedToken = '';
    try { savedToken = (localStorage.getItem(TOKEN_KEY) || '').trim(); } catch {}
    const candidate = paramToken || savedToken;

    if (!candidate) {
      showGate();
      return;
    }

    try {
      const sess = await loadSession(candidate);
      if (sess.template !== 'letter') {
        window.location.replace(`/studio#token=${encodeURIComponent(sess.accessToken)}`);
        return;
      }
      accessToken = sess.accessToken;
      sessionMeta = sess;
      try { localStorage.setItem(TOKEN_KEY, accessToken); } catch {}


      state = LC.normalizeLetterConfig(sess.config);
      draftVersion = Number(sess.draftVersion || 0);
      clientVersion = draftVersion;

      if (sess.publishLocked || sess.takenDown) {
        showPublishedLocked(sess);
        return;
      }

      await openDB();
      await loadImgsFromDb();

      $('auth-gate').hidden = true;
      $('published-screen').hidden = true;
      $('studio-app').hidden = false;
      syncPublishQuotaUI();
      setSavedBadge(sess.publishCount > 0 ? '已发布（剩 1 次更新机会） ✓' : '草稿已同步至云端');
      restoreBackup(sess);
      updateOrder();
      startWorkbench();
    } catch (err) {
      if (err.code === 'INVALID_TOKEN' || err.code === 'ENTITLEMENT_REVOKED') {
        localStorage.removeItem(TOKEN_KEY);
      }
      showGate(err.message);
    }
  }

  init();
})();
