'use strict';
window.mountStudioDeliveryTools = function ({ get, token, save, uploadMedia, busy, saved, flush, pauseMusic,
  canRecord = () => true, voiceReadyText = '语音已添加，寿星可以在生日页试听。' }) {
  const $ = selector => document.querySelector(selector);
  const voice = $('#voice-review');
  const record = $('#record-voice');
  const file = $('#voice-file');
  const note = $('#voice-status');
  let recording, pendingVoice, objectURL, timer, request = 0;
  function syncVoice() {
    const src = objectURL || get().voiceSrc;
    if (src && voice.getAttribute('src') !== src) voice.src = src;
    if (!src) { voice.pause(); voice.removeAttribute('src'); }
    voice.hidden = !src;
    $('#voice-remove').hidden = !get().voiceSrc || Boolean(pendingVoice);
    $('#voice-choices').hidden = !pendingVoice;
  }
  function discard() {
    if (objectURL) URL.revokeObjectURL(objectURL);
    objectURL = pendingVoice = null;
    note.textContent = '';
    syncVoice();
  }
  function pauseVoice() {
    voice.pause();
    request++;
    if (recording?.state === 'recording') recording.stop();
  }
  window.addEventListener('pagehide',pauseVoice);
  function reset() {
    pauseVoice();
    discard();
  }
  function lockVoice(disabled) {
    for (const elem of [record,file,$('#voice-use'),$('#voice-discard'),$('#voice-remove')]) elem.disabled = disabled;
  }
  async function uploadVoice(clip) {
    const c = get();
    if (!clip) return;
    lockVoice(true);
    note.textContent = '正在上传语音…';
    try {
      const url = await uploadMedia(clip,'audio');
      if (c !== get()) return;
      c.voiceSrc = url;
      discard();
      save();
      note.textContent = voiceReadyText;
    } catch (err) { note.textContent = err.message; }
    finally { lockVoice(false); file.value = ''; }
  }
  file.onchange = () => uploadVoice(file.files[0]);
  $('#voice-use').onclick = () => uploadVoice(pendingVoice);
  $('#voice-discard').onclick = discard;
  $('#voice-remove').onclick = () => { get().voiceSrc = ''; discard(); save(); };
  record.onclick = async () => {
    if (recording) {
      if (recording.state === 'recording') recording.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      note.textContent = '此环境不支持录音，请在 HTTPS 或本机打开，也可以直接上传音频。';
      return;
    }
    const c = get();
    const sequence = ++request;
    let stream;
    file.disabled = record.disabled = true;
    try {
      pauseMusic();
      voice.pause();
      stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if (sequence !== request || c !== get() || !canRecord()) { stream.getTracks().forEach(t=>t.stop()); return; }
      const mimeType = ['audio/mp4','audio/webm;codecs=opus','audio/ogg;codecs=opus'].find(t=>MediaRecorder.isTypeSupported(t));
      const device = new MediaRecorder(stream, mimeType ? {mimeType} : {});
      const chunks = [];
      device.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      device.onstop = () => {
        clearInterval(timer);
        stream.getTracks().forEach(t=>t.stop());
        recording = null;
        file.disabled = false;
        record.textContent = '开始录音';
        if (c !== get()) return;
        if (!chunks.length) { note.textContent = '未录到声音，请重试。'; return; }
        discard();
        pendingVoice = new File(chunks,'生日祝福.' + (device.mimeType.includes('mp4')?'m4a':device.mimeType.includes('ogg')?'ogg':'webm'), {type:device.mimeType});
        objectURL = URL.createObjectURL(pendingVoice);
        syncVoice();
        note.textContent = '先听一遍，点「使用这段录音」后才会上传。';
      };
      device.start();
      recording = device;
      discard();
      file.disabled = true;
      record.textContent = '停止录音';
      const started = Date.now();
      note.textContent = '录音中 · 0 秒';
      timer = setInterval(() => {
        const seconds = Math.floor((Date.now()-started)/1000);
        note.textContent = '录音中 · ' + seconds + ' / 90 秒';
        if (seconds >= 90 && device.state === 'recording') device.stop();
      },250);
    } catch {
      stream?.getTracks().forEach(t=>t.stop());
      note.textContent = '未能启动麦克风，请检查录音权限或上传语音。';
    } finally {
      record.disabled = false;
      if (!recording) file.disabled = false;
    }
  };


  const modal = $('#phone-modal');
  const qr = $('#phone-qr'), launch = $('#phone-link'), end = $('#phone-end'), start = $('#phone-start');
  const status = $('#phone-status');
  let expires = 0, countdown;
  function clearPhone() {
    clearTimeout(countdown);
    expires = 0;
    phoneState(false);
    end.hidden = true;
    status.textContent = '预览已结束，请重新生成。';
  }
  const localTip = ['localhost','127.0.0.1'].includes(location.hostname) ? '手机请与电脑连同一 Wi-Fi。仅在可信网络下使用本地预览。' : '';
  function phoneState(active) {
    qr.hidden = launch.hidden = !active;
    start.hidden = active;
    if (!active) { qr.removeAttribute('src'); launch.removeAttribute('href'); }
  }
  $('#phone-open').onclick = () => {
    pauseVoice();
    pauseMusic();
    if (expires <= Date.now()) {
      phoneState(false);
      status.textContent = localTip + ' 生成新码会立即替换旧码。';
    }
    modal.showModal();
  };
  modal.querySelector('.modal-close').onclick = () => modal.close();
  async function phoneRequest(method) {
    start.disabled = end.disabled = true;
    try {
      if (method === 'POST') {
        status.textContent = '正在等待草稿同步…';
        if (flush) await flush();
        else for (let i=0; i<25 && !saved() && !busy(); i++) await new Promise(resolve=>setTimeout(resolve,120));
        if (!saved() || busy()) throw new Error('草稿还没同步完成，请先检查顶部保存状态。');
      }
      const response = await fetch('/api/studio/phone',{method,headers:{'x-access-token':token()}});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '暂时无法生成预览。');
      expires = result.expires || 0;
      phoneState(Boolean(expires));
      if (expires) {
        clearTimeout(countdown);
        countdown = setTimeout(clearPhone,Math.max(0,expires-Date.now()));
        qr.src = result.qr;
        launch.href = result.url;
        end.hidden = false;
        const isLoopback = ['localhost','127.0.0.1'].includes(new URL(result.url,location.href).hostname);
        const tip = isLoopback ? '这个本地地址仅电脑可打开。' : localTip;
        status.textContent = tip + ' 有效至 ' + new Date(expires).toLocaleTimeString() + '，关掉弹窗可继续编辑。';
      } else {
        clearTimeout(countdown);
        status.textContent = '本次预览已结束。';
        end.hidden = true;
      }
    } catch (err) { status.textContent = err.message; }
    finally { start.disabled = end.disabled = false; }
  }
  start.onclick = () => phoneRequest('POST');
  end.onclick = () => phoneRequest('DELETE');

  const voiceDialog = $('#letter-voice-modal');
  function openVoice() { pauseMusic(); syncVoice(); voiceDialog.showModal(); }
  if (voiceDialog) {
    voiceDialog.querySelector('.modal-close').onclick = () => voiceDialog.close();
    voiceDialog.addEventListener('close', pauseVoice);
  }
  return { openVoice, syncVoice, pauseVoice, reset, clearPhone, hasPendingVoice: () => Boolean(recording || pendingVoice) };
};
