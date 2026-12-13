'use strict';
window.createPartyEditor = function ({ get, token, save, uploadMedia, renderFilmList, busy, saved }) {
  const schema = window.BIRTHDAY_SCHEMA;
  const $ = selector => document.querySelector(selector);
  const tab = id => $('[data-tab="' + id + '"]');
  function button(label, action, aria) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-outline btn-xs';
    b.textContent = label;
    if (aria) b.setAttribute('aria-label', aria);
    b.onclick = action;
    return b;
  }
  function jump(id) {
    $('#publish-modal').close();
    tab(id).click();
    tab(id).scrollIntoView({block:'nearest',inline:'nearest'});
  }

  function review(container) {
    const c = get();
    const defaults = schema.DEFAULT_PARTY_CONFIG;
    const items = [];
    const warn = (id, text) => items.push(button(text + '  ›', () => jump(id)));
    if (!c.recipient.trim()) warn('welcome', '未填寿星称呼，将由访客输入');
    if (!c.sender.trim() || c.sender.trim() === '[你的署名]') warn('welcome','检查署名，贺卡和信末会用到');
    if (c.musicEnabled && c.musicMode === 'custom' && (!schema.normalizePartyConfig(c).musicSrc || bgm.error)) warn('bgm','没有可用的自定义音乐');
    if (c.musicEnabled && c.musicMode !== 'chime' && clipIssue()) warn('bgm','请检查音乐片段的时间范围');
    if (c.showBalloonSection) {
      const wishes = c.wishes.slice(0,c.balloonCount);
      if (wishes.some(w => !w.text.trim())) warn('balloons','还有气球没写祝福');
      else if (wishes.every((w,i) => w.text === defaults.wishes[i]?.text)) warn('balloons','气球仍使用整套示例祝福');
    }
    if (c.showFilmSection && !c.filmPhotos.some(p => p.src)) warn('memories','胶卷还没有照片，可上传或关闭');
    if (c.showGiftSection) {
      if (c.showGiftPhoto && !c.giftPhoto) warn('gifts','已开启礼物照片，还没有上传');
      else if (!c.pickupCode.trim() && !(c.showGiftPhoto && c.giftPhoto)) warn('gifts','礼盒还没有惊喜内容');
    }
    if (c.showLetterSection) {
      if (c.letterMode === 'image' && !c.letterImage) warn('letter','尚未上传手写信');
      if (c.letterMode === 'text' && (!c.letter.join('').trim() || c.letter.join('') === defaults.letter.join(''))) warn('letter','信件为空或仍是示例信');
      if (delivery.hasPendingVoice()) warn('letter','尚未采用的录音不会随信发布');
    }
    if (c.access?.passcodeEnabled && !c.access.passcode?.trim()) warn('access','已开启口令，请检查是否填写');
    container.replaceChildren();
    const head = document.createElement('p');
    head.textContent = items.length ? '有 ' + items.length + ' 处值得确认，点击可前往修改。' : '没有发现明显遗漏，建议扫码完整体验一次。';
    container.append(head, ...items);
    return items.length;
  }
  function check() {
    pauseVoice();
    bgm.pause();
    const ack = $('#preflight-ack');
    ack.hidden = !review($('#preflight'));
    const input = ack.querySelector('input');
    input.checked = false;
    input.required = !ack.hidden;
  }
  function confirmed() {
    const allowed = $('#preflight-ack').hidden || $('#preflight-ack input').checked;
    if (!allowed) $('#preflight-ack input').reportValidity();
    return allowed;
  }

  function plan() {
    const config = get();
    const order = config.chapterOrder;
    const list = $('#chapter-plan');
    list.replaceChildren();
    order.forEach((id,i) => {
      const name = schema.CHAPTERS[id];
      const row = document.createElement('div');
      const on = config[schema.OPTIONAL_SECTIONS[id]];
      const label = button(name + (on ? '' : ' · 已关'), () => jump(id));
      const move = delta => {
        const to = i + delta;
        [order[i], order[to]] = [order[to], order[i]];
        plan();
        save();
        list.children[to].firstElementChild.focus({preventScroll:true});
      };
      const up = button('↑', () => move(-1), '上移' + name);
      const down = button('↓', () => move(1), '下移' + name);
      up.disabled = i === 0;
      down.disabled = i === order.length-1;
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = Boolean(on);
      toggle.setAttribute('aria-label','开启' + name);
      toggle.onchange = () => {
        const original = $('[data-bind-bool="' + schema.OPTIONAL_SECTIONS[id] + '"]');
        original.checked = toggle.checked;
        original.dispatchEvent(new Event('change', {bubbles:true}));
        list.children[i]?.querySelector('input')?.focus({preventScroll:true});
      };
      row.append(label,toggle,up,down);
      list.append(row);
      tab(id).querySelector('.m-num').textContent = '0' + (i+2);
      tab('finale').before(tab(id));
      $('[data-jump="finale"]').before($('[data-jump="' + id + '"]'));
    });
    review($('#draft-check'));
  }
  $('#plan-reset').onclick = () => { get().chapterOrder = schema.chapterOrder(); plan(); save(); };

  const cropModal = $('#crop-modal');
  const picture = $('#crop-photo');
  const cropBox = picture.parentElement;
  let editPhoto, draft, drag;
  function paint() {
    for (const k of ['x','y','zoom']) $('#crop-'+k).value = draft[k];
    schema.positionPhoto(picture,draft);
  }
  function crop(photo) {
    editPhoto = photo;
    draft = schema.photoCrop(photo);
    picture.src = photo.src;
    paint();
    cropModal.showModal();
  }
  for (const k of ['x','y','zoom']) $('#crop-'+k).oninput = e => {
    draft[k] = e.target.valueAsNumber;
    paint();
  };
  cropBox.onpointerdown = e => {
    if (!picture.naturalWidth) return;
    const {width,height} = cropBox.getBoundingClientRect();
    const scale = draft.zoom * Math.max(width/picture.naturalWidth, height/picture.naturalHeight);
    drag = { x:e.clientX, y:e.clientY, left:draft.x, top:draft.y,
      dx:scale*picture.naturalWidth-width, dy:scale*picture.naturalHeight-height };
    cropBox.setPointerCapture(e.pointerId);
  };
  cropBox.onpointermove = e => {
    if (!drag || !cropBox.hasPointerCapture(e.pointerId)) return;
    const clamp = v => Math.round(Math.max(0,Math.min(100,v)));
    if (drag.dx > 1) draft.x = clamp(drag.left-100*(e.clientX-drag.x)/drag.dx);
    if (drag.dy > 1) draft.y = clamp(drag.top-100*(e.clientY-drag.y)/drag.dy);
    paint();
  };
  cropBox.onlostpointercapture = () => { drag = null; };
  $('#crop-reset').onclick = () => { draft = schema.photoCrop(); paint(); };
  $('#crop-apply').onclick = () => {
    cropModal.close();
    Object.assign(editPhoto,draft);
    renderFilmList();
    save();
  };
  cropModal.querySelector('.modal-close').onclick = () => cropModal.close();
  cropModal.addEventListener('close', () => {
    picture.removeAttribute('src');
    editPhoto = drag = null;
  });

  const bgm = $('#bgm-preview-audio');
  const from = $('#clip-start'), to = $('#clip-end');
  const clipStatus = $('#clip-status');
  const seek = schema.bindClip(bgm, get);
  function clipIssue() {
    const {musicStart:start,musicEnd:end} = get();
    if (end && end <= start) return '结束要晚于开始。';
    if (Number.isFinite(bgm.duration) && (start >= bgm.duration || end > bgm.duration + .05)) return '时间超出了曲目长度，请重新选择。';
    return '';
  }
  function clipInfo() {
    const duration = bgm.duration;
    const clip = schema.musicClip(get(),duration);
    clipStatus.textContent = clipIssue() || '循环 ' + clip.start + ' 秒 至 ' +
      (get().musicEnd ? get().musicEnd + ' 秒' : '曲尾') +
      (Number.isFinite(duration) ? ' · 全长 ' + duration.toFixed(1) + ' 秒' : '');
  }
  function syncClip(visible) {
    $('#music-trim').hidden = !visible;
    from.value = get().musicStart;
    to.value = get().musicEnd || '';
    clipInfo();
  }
  function changeClip() {
    const c = get();
    const old = [c.musicStart,c.musicEnd];
    c.musicStart = Number(from.value);
    c.musicEnd = Number(to.value);
    const issue = clipIssue() || (!from.validity.valid || !to.validity.valid ? '请输入有效的秒数。' : '');
    if (issue) {
      [c.musicStart,c.musicEnd] = old;
      syncClip(true);
      clipStatus.textContent = issue + ' 已保留原片段。';
      return;
    }
    if (bgm.readyState) seek();
    syncClip(true);
    save();
  }
  bgm.onloadedmetadata = clipInfo;
  bgm.onerror = () => { clipStatus.textContent = '此音频无法试听，请检查文件或地址。'; };
  from.onchange = to.onchange = changeClip;
  $('#clip-from').onclick = () => { from.value = bgm.currentTime.toFixed(1); changeClip(); };
  $('#clip-to').onclick = () => { to.value = bgm.currentTime.toFixed(1); changeClip(); };
  $('#clip-reset').onclick = () => { from.value = 0; to.value = ''; changeClip(); bgm.currentTime = 0; };
  $('#clip-play').onclick = async () => {
    if (!bgm.paused) { bgm.pause(); return; }
    if (clipIssue()) { clipInfo(); return; }
    try {
      bgm.currentTime = get().musicStart;
      bgm.loop = true;
      await bgm.play();
    } catch { clipStatus.textContent = '暂时无法播放，请检查音乐来源。'; }
  };
  bgm.onplay = () => { $('#clip-play').textContent = '暂停试听'; };
  bgm.onpause = () => { $('#clip-play').textContent = '试听片段'; };
  const delivery = window.mountStudioDeliveryTools({
    get, token, save, uploadMedia, busy, saved, pauseMusic: () => bgm.pause(),
    canRecord: () => get().showLetterSection,
    voiceReadyText: '语音已放进信里，点击信封即可试听。'
  });
  const { clearPhone, syncVoice, pauseVoice, reset } = delivery;
  return {plan, check, confirmed, clearPhone, crop, syncClip, syncVoice, pauseVoice, reset};
};
