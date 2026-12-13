(function () {
  'use strict';

  const schema = window.BIRTHDAY_SCHEMA;
  const $ = selector => document.querySelector(selector);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const params = new URLSearchParams(location.search);
  const isPreview = params.get('preview') === '1';

  let config = schema.normalizePartyConfig(schema.DEFAULT_PARTY_CONFIG);
  let guest = '你';
  let dialogTrigger = null;

  // ==================== THEME & SALUTATION HELPERS ====================

  function applyTheme(themeId) {
    const root = document.documentElement;
    const preset = schema.THEME_PRESETS[themeId];
    const colors = schema.paletteFor(themeId, config.customTheme && config.customColors);
    const tinted = config.customTheme || Boolean(preset.vars['--film-bg']);
    root.classList.toggle('tinted', tinted);
    const vars = { ...colors, '--finale-glow': colors['--finale-glow'] + (preset.vars['--finale-glow'].slice(7) || '66') };
    const read = schema.readableColor;
    const paper = colors['--paper'];
    for (const key of ['--ink','--muted','--rose']) {
      if (tinted) vars[key] = read(paper, colors[key]);
    }
    vars['--accent-fill'] = colors['--rose'];
    vars['--on-accent'] = read(colors['--rose'], '#fff8ef');
    for (const scene of ['balloon', 'gift', 'film', 'finale']) {
      const bg = colors['--' + scene + '-bg'];
      for (const role of ['ink','muted','rose']) {
        vars['--' + scene + '-' + role] = read(bg, colors['--' + role]);
      }
    }
    for (const key of ['pink','gold','mint','rose']) {
      vars['--on-' + key] = read(colors['--' + key], '#302339');
    }
    Object.entries(vars).forEach(([k, v]) => root.style.setProperty(k, v));
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', paper);
  }

  function resolveSalutation() {
    const raw = (config.letterSalutation || '').trim();
    if (!raw) return `亲爱的 ${guest}：`;
    if (raw.includes('{name}')) return raw.replaceAll('{name}', guest);
    return raw;
  }

  function setGuest(value) {
    guest = Array.from(String(value || '').trim()).slice(0, 20).join('') || '你';
    document.querySelectorAll('.guest-display').forEach(el => {
      el.textContent = guest;
    });
    const sal = resolveSalutation();
    $('#envelope-paper').textContent = sal;
    $('#letter-title').textContent = sal;
    if (!isPreview) {
      document.title = guest === '你' ? config.pageTitle : `${guest}，生日快乐！`;
    }
  }

  // ==================== AUDIO ENGINE ====================

  const AudioEngine = window.AudioContext || window.webkitAudioContext;
  let musicContext, musicTimer, musicEpoch = 0, musicOn = false, manuallyPaused = false;
  let musicAudio = null;
  let currentAudioSrc = '';

  function syncMusicSource() {
    $('#music-toggle').hidden = !config.musicEnabled;
    if (!config.musicEnabled && musicOn) stopMusic();
    const desiredSrc = !config.musicEnabled ? '' : config.musicMode === 'only-one' ? '/bgm-only-one.mp3?v=2'
      : config.musicMode === 'chime' ? '' : (config.musicSrc || '');
    const desiredVol = Number(config.musicVolume) || 0.35;

    if (desiredSrc === currentAudioSrc) {
      if (musicAudio) {
        musicAudio.volume = desiredVol;
        if (musicAudio.readyState) {
          const clip = schema.musicClip(config, musicAudio.duration);
          if (musicAudio.currentTime < clip.start || musicAudio.currentTime >= clip.end) musicAudio.currentTime = clip.start;
        }
      }
      return;
    }

    const wasPlaying = musicOn;
    stopMusic();
    currentAudioSrc = desiredSrc;

    if (desiredSrc) {
      musicAudio = new Audio();
      musicAudio.preload = !isPreview && /^\/(?!\/)/.test(desiredSrc) ? 'metadata' : 'none';
      musicAudio.src = desiredSrc;
      musicAudio.loop = true;
      schema.bindClip(musicAudio, () => config);
      musicAudio.volume = desiredVol;
      musicAudio.addEventListener('error', () => {
        stopMusic();
        $('#global-status').textContent = '音频加载失败，其他惊喜可以继续体验。';
      });
    } else {
      musicAudio = null;
    }

    if (wasPlaying && !manuallyPaused) startMusic();
  }

  function musicState(on) {
    musicOn = on;
    $('#music-toggle').setAttribute('aria-pressed', String(on));
    $('#music-toggle').setAttribute('aria-label', on ? '暂停音乐' : '开启音乐');
    $('#music-toggle').title = on ? '暂停音乐' : '开启音乐';
  }

  function playChimes() {
    if (!musicContext) return;
    const notes = [261.63, 329.63, 392, 523.25, 440, 392, 329.63, 293.66, 261.63, 392, 329.63, 523.25];
    const peak = Math.max(0.01, (Number(config.musicVolume) || 0.35) * 0.08);
    notes.forEach((frequency, index) => {
      const oscillator = musicContext.createOscillator();
      const gain = musicContext.createGain();
      const start = musicContext.currentTime + index * 0.65;
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.2);
      oscillator.connect(gain).connect(musicContext.destination);
      oscillator.start(start);
      oscillator.stop(start + 1.3);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    });
  }

  async function startMusic() {
    if (!config.musicEnabled) return;
    if (musicOn || !voice.paused) return;
    const epoch = ++musicEpoch;
    try {
      if (musicAudio) {
        musicAudio.volume = Number(config.musicVolume) || 0.35;
        await musicAudio.play();
      } else {
        if (!AudioEngine) throw new Error('No audio support');
        musicContext ||= new AudioEngine();
        await musicContext.resume();
      }
      if (epoch !== musicEpoch) {
        if (musicAudio) musicAudio.pause();
        return;
      }
      musicState(true);
      if (!musicAudio) {
        playChimes();
        musicTimer = setInterval(playChimes, 9500);
      }
    } catch {
      if (epoch !== musicEpoch) return;
      musicState(false);
      $('#global-status').textContent = '音乐暂时无法播放，你可以稍后再点音乐按钮。';
    }
  }

  function stopMusic() {
    musicEpoch++;
    clearInterval(musicTimer);
    if (musicAudio) musicAudio.pause();
    if (musicContext) musicContext.suspend().catch(() => {});
    musicState(false);
  }

  $('#music-toggle').addEventListener('click', () => {
    if (!voice.paused) return;
    if (musicOn) {
      manuallyPaused = true;
      stopMusic();
    } else {
      manuallyPaused = false;
      startMusic();
    }
  });

  // ==================== WELCOME FORM ====================

  $('#entry-form').addEventListener('submit', event => {
    event.preventDefault();
    if (config.lockRecipient && config.recipient) {
      setGuest(config.recipient);
    } else {
      const name = $('#guest-name').value.trim();
      if (!name) {
        $('#guest-name').setCustomValidity('先告诉我你的名字吧。');
        $('#guest-name').reportValidity();
        return;
      }
      setGuest(name);
    }
    $('#party-content > section:not([hidden])')?.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth' });
    if (!manuallyPaused && !isPreview) startMusic();
    confettiBurst();
  });

  $('#guest-name').addEventListener('input', () => $('#guest-name').setCustomValidity(''));

  // ==================== CAKE & MICROPHONE ====================

  let blown = false, micEpoch = 0, micStream, micContext, micFrame, micTimeout, listening = false;



  function stopMic() {
    micEpoch++;
    listening = false;
    cancelAnimationFrame(micFrame);
    clearTimeout(micTimeout);
    if (micStream) {
      micStream.getTracks().forEach(track => track.stop());
      micStream = null;
    }
    if (micContext) {
      micContext.close().catch(() => {});
      micContext = null;
    }
    $('#blow-mic').disabled = blown;
    $('#blow-mic span').textContent = '用麦克风吹蜡烛';
  }

  function extinguish() {
    if (blown) return;
    blown = true;
    stopMic();
    $('#cake-display').classList.add('is-blown');
    $('#cake-button').classList.add('is-blown');
    $('#cake-button').setAttribute('aria-label', '蜡烛已吹灭，愿望已收到');
    $('#cake-caption').textContent = config.cakeCaptionAfter || 'MAY YOUR WISH COME TRUE';
    $('#cake-message').textContent = config.cakeMessageAfter || '以后，每个生日我都陪你过';
    $('#mic-status').textContent = '蜡烛吹灭啦，愿望已经悄悄出发。';
    $('#relight').hidden = false;
    confettiBurst();
  }

  $('#cake-button').addEventListener('click', extinguish);
  $('#relight').addEventListener('click', () => {
    blown = false;
    $('#cake-display').classList.remove('is-blown');
    $('#cake-button').classList.remove('is-blown');
    $('#cake-button').setAttribute('aria-label', '吹灭生日蜡烛');
    $('#cake-caption').textContent = config.cakeCaptionBefore || 'A WISH JUST FOR YOU';
    $('#cake-message').textContent = config.cakeMessageBefore || '今天，愿所有美好都向你靠近。';
    $('#mic-status').textContent = '';
    $('#relight').hidden = true;
    $('#blow-mic').disabled = false;
  });

  $('#blow-mic').addEventListener('click', async () => {
    if (blown) return;
    if (listening) {
      stopMic();
      $('#mic-status').textContent = '麦克风已关闭，也可以直接点蜡烛。';
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !AudioEngine || !window.isSecureContext) {
      $('#mic-status').textContent = '当前环境无法开启麦克风，请直接点蜡烛吹灭。';
      return;
    }
    const epoch = ++micEpoch;
    $('#blow-mic').disabled = true;
    $('#mic-status').textContent = '请允许麦克风权限，然后对着麦克风轻轻吹气。';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
      if (epoch !== micEpoch || blown) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      micStream = stream;
      micContext = new AudioEngine();
      await micContext.resume();
      if (epoch !== micEpoch) return;
      const source = micContext.createMediaStreamSource(stream);
      const analyser = micContext.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      listening = true;
      $('#blow-mic').disabled = false;
      $('#blow-mic span').textContent = '关闭麦克风';
      $('#mic-status').textContent = '先安静半秒，再轻轻吹气。正在聆听…';
      const began = performance.now();
      let baseline = 0, count = 0, loudSince = 0;
      function listen(now) {
        if (!listening || epoch !== micEpoch) return;
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
        if (now - began < 650) {
          baseline += rms;
          count++;
        } else if (rms > Math.max(0.055, (baseline / Math.max(count, 1)) * 2.8)) {
          loudSince ||= now;
          if (now - loudSince > 160) {
            extinguish();
            return;
          }
        } else {
          loudSince = 0;
        }
        micFrame = requestAnimationFrame(listen);
      }
      micFrame = requestAnimationFrame(listen);
      micTimeout = setTimeout(() => {
        stopMic();
        $('#mic-status').textContent = '没有听清也没关系，可以重试，或直接点蜡烛。';
      }, 12000);
    } catch (error) {
      if (epoch !== micEpoch) return;
      stopMic();
      $('#mic-status').textContent =
        error.name === 'NotAllowedError'
          ? '未开启麦克风权限，也可以直接点蜡烛吹灭。'
          : '麦克风暂时不可用，请直接点蜡烛吹灭。';
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopMic();
  });
  window.addEventListener('pagehide', () => {
    stopMic();
    stopMusic();
  });
  new IntersectionObserver(entries => {
    if (!entries[0].isIntersecting && listening) {
      stopMic();
      $('#mic-status').textContent = '麦克风已关闭。';
    }
  }).observe($('#cake'));

  // ==================== DIALOGS ====================

  function openWish(title, text, label = 'A WISH FOR YOU') {
    dialogTrigger = document.activeElement;
    $('#wish-dialog-title').textContent = title;
    $('#wish-dialog-text').textContent = text;
    $('#wish-dialog-label').textContent = label;
    $('#wish-dialog').showModal();
  }

  document.querySelectorAll('dialog').forEach(dialog => {
    dialog.querySelectorAll('.dialog-close,.dialog-done').forEach(btn =>
      btn.addEventListener('click', () => dialog.close())
    );
    dialog.addEventListener('click', event => {
      const box = dialog.getBoundingClientRect();
      if (
        event.target === dialog &&
        (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
      ) {
        dialog.close();
      }
    });
    dialog.addEventListener('close', () => dialogTrigger?.focus({ preventScroll: true }));
  });

  // ==================== BALLOONS (DYNAMIC) ====================

  const popped = new Set();

  function renderBalloons() {
    const grid = $('#balloon-grid');
    grid.innerHTML = '';
    const wishes = config.wishes.slice(0, config.balloonCount);
    const total = wishes.length;
    grid.classList.toggle('compact', total === 6 || total === 9);
    const copy = schema.balloonCopy(config);
    $('#balloon-subtext').textContent = copy.balloonSubtext;
    const summary = copy.balloonDoneText || `${total}份祝福，全部送达。`;

    // Prune popped indices out of range
    for (const idx of [...popped]) {
      if (idx >= total) popped.delete(idx);
    }

    grid.setAttribute('aria-label', `${total}颗祝福气球`);
    $('#balloon-count').textContent = `${popped.size} / ${total}`;
    $('#balloon-summary').textContent =
      popped.size === total
        ? summary
        : '不用着急，每一句祝福都在这里等你。';

    wishes.forEach((wishItem, i) => {
      const isSecret = Boolean(wishItem && wishItem.secret);
      const text = (wishItem && wishItem.text) || '愿你生日快乐，天天开心。';
      const slot = document.createElement('div');
      slot.className = 'balloon-slot';

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'wish-balloon';
      button.style.setProperty('--n', i);
      button.textContent = String(i + 1);
      button.setAttribute('aria-label', `戳破第${i + 1}颗气球，查看祝福`);
      const knot = document.createElement('span');
      knot.className = 'balloon-knot';
      knot.setAttribute('aria-hidden', 'true');
      button.append(knot);

      const keepsake = document.createElement('button');
      keepsake.type = 'button';
      keepsake.className = 'balloon-keepsake';
      keepsake.hidden = true;
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('class', 'icon');
      icon.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', isSecret ? '#i-gift' : '#i-heart');
      icon.append(use);
      const label = document.createElement('span');
      label.textContent = isSecret ? '彩蛋已收下\n再看一眼' : '祝福已收下\n再读一遍';
      keepsake.append(icon, label);

      if (popped.has(i)) {
        button.classList.add('popped');
        button.disabled = true;
        button.setAttribute('aria-hidden', 'true');
        keepsake.hidden = false;
      }

      const reveal = () => {
        openWish(
          isSecret ? '你发现了一颗小彩蛋' : `第 ${String(i + 1).padStart(2, '0')} 份祝福`,
          text,
          isSecret ? 'A HIDDEN LITTLE SURPRISE' : 'A WISH FOR YOU'
        );
      };

      button.addEventListener('click', () => {
        if (popped.has(i)) return;
        popped.add(i);
        button.classList.add('popped');
        button.disabled = true;
        button.setAttribute('aria-hidden', 'true');
        keepsake.hidden = false;
        $('#balloon-count').textContent = `${popped.size} / ${total}`;
        if (popped.size === total) {
          $('#balloon-summary').textContent = summary;
        }
        reveal();
        if (isSecret) confettiBurst();
        dialogTrigger = keepsake;
      });

      keepsake.addEventListener('click', reveal);
      slot.append(button, keepsake);
      grid.append(slot);
    });
  }

  // ==================== GIFT BOX ====================

  function syncGiftContents() {
    const photo = $('#gift-photo');
    const src = config.showGiftSection && config.showGiftPhoto && config.giftPhoto;
    const code = config.pickupCode.trim();
    const title = src && !code && config.giftDialogTitle === '取件码' ? '送给你的礼物' : config.giftDialogTitle;
    $('#pickup-title').textContent = title;
    $('#pickup-code').textContent = code || title + '待补充';
    $('#pickup-code').hidden = Boolean(src && !code);
    $('#pickup-code').classList.toggle('has-code', Boolean(code));
    photo.hidden = !src;
    if (!src) photo.removeAttribute('src');
    else if (photo.getAttribute('src') !== src) photo.src = src;
  }
  $('#gift-photo').onerror = () => {
    $('#gift-photo').hidden = true;
    if (!config.pickupCode.trim()) {
      $('#pickup-code').textContent = '照片暂时没加载出来，请重新打开礼盒。';
      $('#pickup-code').hidden = false;
    }
    $('#gift-photo').removeAttribute('src');
  };
  function unwrapGift() {
    dialogTrigger = $('#gift-box');
    syncGiftContents();
    $('#gift-box').classList.add('opened');
    $('#gift-dialog').showModal();
    confettiBurst();
  }
  $('#gift-box').addEventListener('click', unwrapGift);
  $('#gift-dialog').addEventListener('close', () => $('#gift-box').classList.remove('opened'));

  // ==================== FINALE EASTER EGG ====================

  $('#finale [data-secret]').addEventListener('click', () => {
    openWish(
      config.finaleSecretTitle || '还有一句悄悄话',
      config.finaleSecretText || '烟花会落下，但今天收到的爱，可以陪你走很远。',
      'YOU FOUND THE SECRET'
    );
    confettiBurst();
  });

  // ==================== LETTER ====================

  function renderLetter() {
    const sal = resolveSalutation();
    $('#envelope-paper').textContent = sal;
    $('#letter-title').textContent = sal;

    const letterTextEl = $('#letter-text');
    letterTextEl.innerHTML = '';
    const lines = Array.isArray(config.letter) ? config.letter : [];
    lines.forEach(line => {
      if (line === '') {
        const spacer = document.createElement('p');
        spacer.innerHTML = '&nbsp;';
        letterTextEl.append(spacer);
      } else {
        const p = document.createElement('p');
        p.textContent = line;
        letterTextEl.append(p);
      }
    });

    const sigEl = $('#letter-signature');
    const senderText = (config.sender || '').trim();
    sigEl.textContent = senderText;
    sigEl.hidden = !senderText;

    const imgEl = $('#letter-image');
    if (config.letterMode === 'image' && config.letterImage) {
      imgEl.src = config.letterImage;
      imgEl.hidden = false;
      letterTextEl.hidden = true;
    } else {
      imgEl.hidden = true;
      imgEl.removeAttribute('src');
      letterTextEl.hidden = false;
    }
  }

  $('#letter-image').addEventListener('error', () => {
    $('#letter-image').hidden = true;
    $('#letter-text').hidden = false;
  });

  const voice = $('#voice-player');
  let resumeAfterVoice = false;
  voice.onplay = () => {
    $('#music-toggle').disabled = true;
    resumeAfterVoice = musicOn || Boolean(musicAudio && !musicAudio.paused);
    stopMusic();
  };
  voice.onpause = () => {
    $('#music-toggle').disabled = false;
    if (resumeAfterVoice && !manuallyPaused) startMusic();
    resumeAfterVoice = false;
  };
  function syncVoice() {
    const src = config.showLetterSection && config.voiceSrc;
    $('#voice-note').hidden = !src;
    if ((voice.getAttribute('src') || '') === (src || '')) return;
    voice.pause();
    if (src) voice.src = src;
    else voice.removeAttribute('src');
    voice.load();
  }
  $('#letter-dialog').addEventListener('close', () => voice.pause());
  let letterOpening = false;
  $('#letter-open').addEventListener('click', () => {
    if (letterOpening || $('#letter-dialog').open) return;
    letterOpening = true;
    dialogTrigger = $('#letter-open');
    $('#letter-open').classList.add('opened');
    setTimeout(() => {
      if (config.showLetterSection) $('#letter-dialog').showModal();
      letterOpening = false;
    }, reducedMotion ? 0 : 500);
  });
  $('#letter-dialog').addEventListener('close', () => $('#letter-open').classList.remove('opened'));

  // ==================== FILMSTRIP (DYNAMIC) ====================

  const filmStage = $('#film-stage');
  const filmWindow = $('#film-window');
  const filmScroll = $('#film-scroll');
  const filmHandle = $('#film-handle');
  const defaultFilmCaptions = Array.from({ length: 16 }, (_, i) => `第 ${String(i + 1).padStart(2, '0')} 格 · 你的配文`);

  let filmItems = [];
  let filmCards = [];
  let revealedFrames = 0;
  let previewProgress = 0;
  let pull = null;
  let suppressHandleClick = false;
  let suppressPhotoClick = false;
  let settling = false;
  let settleFrame;
  let filmSoundEnabled = true;
  let filmAudio, filmAudioSleep;

  function wakeFilmSound() {
    if (!filmSoundEnabled || !AudioEngine) return;
    clearTimeout(filmAudioSleep);
    if (!filmAudio) {
      const context = new AudioEngine();
      const gain = context.createGain();
      const noise = context.createBuffer(1, Math.floor(context.sampleRate * 0.24), context.sampleRate);
      const samples = noise.getChannelData(0);
      let value = 0;
      for (let i = 0; i < samples.length; i++) {
        value = value * 0.78 + (Math.random() * 2 - 1) * 0.22;
        samples[i] = value * (0.65 + 0.35 * Math.sin((i / context.sampleRate) * Math.PI * 86));
      }
      const source = context.createBufferSource();
      const filter = context.createBiquadFilter();
      source.buffer = noise;
      source.loop = true;
      filter.type = 'bandpass';
      filter.frequency.value = 1450;
      filter.Q.value = 0.45;
      gain.gain.value = 0;
      source.connect(filter).connect(gain).connect(context.destination);
      source.start();
      const tick = context.createBuffer(1, Math.floor(context.sampleRate * 0.035), context.sampleRate);
      const tickData = tick.getChannelData(0);
      for (let i = 0; i < tickData.length; i++) {
        tickData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (tickData.length * 0.14));
      }
      filmAudio = { context, gain, noise, tick };
    }
    filmAudio.context.resume().catch(() => {});
  }

  function filmFriction(speed) {
    if (!filmAudio) return;
    clearTimeout(filmAudioSleep);
    const { context, gain } = filmAudio;
    gain.gain.setTargetAtTime(filmSoundEnabled ? Math.min(0.2, 0.06 + speed * 0.1) : 0, context.currentTime, 0.025);
  }

  function filmTick() {
    if (!filmAudio || !filmSoundEnabled) return;
    const { context, tick } = filmAudio;
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = tick;
    gain.gain.value = 0.12;
    source.connect(gain).connect(context.destination);
    source.start();
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
  }

  function restFilmSound() {
    if (!filmAudio) return;
    const { context, gain } = filmAudio;
    gain.gain.setTargetAtTime(0, context.currentTime, 0.025);
    clearTimeout(filmAudioSleep);
    filmAudioSleep = setTimeout(() => context.suspend().catch(() => {}), 350);
  }

  $('#film-sound').addEventListener('click', () => {
    filmSoundEnabled = !filmSoundEnabled;
    $('#film-sound').setAttribute('aria-pressed', String(filmSoundEnabled));
    $('#film-sound').setAttribute('aria-label', filmSoundEnabled ? '关闭胶卷音效' : '开启胶卷音效');
    if (!filmSoundEnabled) restFilmSound();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) restFilmSound();
  });
  window.addEventListener('pagehide', () => {
    clearTimeout(filmAudioSleep);
    filmAudio?.context.close().catch(() => {});
  });

  function frameWidth() {
    return parseFloat(getComputedStyle(filmStage).getPropertyValue('--frame-width')) || 218;
  }

  function renderFilmStatus() {
    filmStage.dataset.revealed = String(revealedFrames);
    filmStage.classList.toggle('has-frames', revealedFrames > 0);
    filmHandle.disabled = revealedFrames >= filmItems.length;
    $('#film-next').disabled = filmHandle.disabled;
    $('#film-next').textContent = filmHandle.disabled ? '已全部拉出' : '拉出下一张 →';
    const handleTxt = filmHandle.querySelector('.film-handle-text');
    if (handleTxt) handleTxt.textContent = filmHandle.disabled ? '拉完啦' : '往右拉';
    filmHandle.classList.toggle('is-completed', filmHandle.disabled);
    filmHandle.setAttribute('aria-label', filmHandle.disabled ? '照片已全部拉出' : `向右拉出第${revealedFrames + 1}张照片，也可点击`);
    $('#film-reset').hidden = !revealedFrames;
    $('#film-hint').textContent = revealedFrames
      ? `已拉出 ${revealedFrames} / ${filmItems.length} 张 · 向右拉下一张，向左滑动回看`
      : `向右拖动胶片，每次拉出一张${filmItems.some(p => p.src) ? '' : ' · 照片与配文待补充'}`;
    filmHandle.setAttribute('aria-expanded', String(revealedFrames > 0));
  }

  function renderFilmstrip(autoRevealCount) {
    cancelAnimationFrame(settleFrame);
    pull = null;
    settling = false;
    previewProgress = 0;
    filmStage.classList.remove('is-pulling', 'is-settling');
    $('#film-strip').style.removeProperty('transform');

    const prevRevealed = typeof autoRevealCount === 'number' ? autoRevealCount : revealedFrames;
    const rawPhotos = Array.isArray(config.filmPhotos) ? config.filmPhotos : [];
    const hasRealContent = rawPhotos.some(p => (p && p.src) || (p && p.caption && p.caption.trim()));
    if (!isPreview && hasRealContent) {
      // On published sites, automatically hide completely empty slots when at least one photo/caption is provided
      filmItems = rawPhotos.filter(p => (p && p.src) || (p && p.caption && p.caption.trim()));
    } else {
      filmItems = rawPhotos.length ? rawPhotos : Array.from({ length: 6 }, () => ({ src: '', caption: '' }));
    }
    $('#film-count').textContent = String(filmItems.length).padStart(2, '0');

    const framesEl = $('#film-frames');
    framesEl.innerHTML = '';

    filmCards = filmItems.map((photo, index) => {
      const card = document.createElement('figure');
      card.className = 'film-card';
      card.hidden = true;
      card.inert = true;
      card.innerHTML =
        '<div class="film-cell"><button class="film-photo" type="button"><span class="photo-placeholder"><svg class="empty-photo-icon" viewBox="0 0 40 32" aria-hidden="true"><rect x="2" y="2" width="36" height="28" rx="2"/><circle cx="13" cy="11" r="3"/><path d="m3 26 10-9 8 7 6-5 10 8"/></svg><span class="empty-photo-label">你的照片</span></span><span class="film-frame-overlay" aria-hidden="true"></span><span class="film-frame-number" aria-hidden="true"></span></button></div><figcaption></figcaption>';
      const button = card.querySelector('button');
      const placeholder = card.querySelector('.photo-placeholder');
      button.setAttribute('aria-label', `查看第${index + 1}格照片`);
      card.querySelector('.film-frame-number').textContent = String(index + 1).padStart(2, '0');
      const caption = photo.caption || (photo.src ? '' : defaultFilmCaptions[index % defaultFilmCaptions.length]);
      card.querySelector('figcaption').textContent = caption;

      if (photo.src) {
        const image = new Image();
        image.decoding = 'async';
        image.alt = photo.caption || `第${index + 1}张照片`;
        image.className = 'film-img';
        schema.positionPhoto(image, photo);
        image.addEventListener('load', () => {
          button.classList.add('has-photo');
          placeholder.hidden = true;
        });
        image.addEventListener('error', () => {
          image.remove();
          placeholder.hidden = false;
          const lbl = placeholder.querySelector('.empty-photo-label');
          if (lbl) lbl.textContent = '照片暂时无法加载';
        });
        image.src = photo.src;
        const frame = document.createElement('span');
        frame.className = 'film-mask';
        frame.append(image);
        button.prepend(frame);
      }

      button.addEventListener('click', () => {
        dialogTrigger = button;
        $('#photo-title').textContent = `第 ${String(index + 1).padStart(2, '0')} 格`;
        const dialogCaption = photo.caption || (photo.src ? '' : defaultFilmCaptions[index % defaultFilmCaptions.length]);
        $('#photo-caption').textContent = dialogCaption;
        $('#photo-caption').hidden = !dialogCaption;
        const photoImg = $('#photo-image');
        $('#photo-placeholder').hidden = false;
        $('#photo-placeholder span').textContent = '照片待补充';
        photoImg.hidden = true;
        if (photo.src) {
          photoImg.alt = photo.caption || `第${index + 1}张照片`;
          if (photoImg.getAttribute('src') === photo.src && photoImg.complete && photoImg.naturalWidth > 0) {
            $('#photo-placeholder').hidden = true;
            photoImg.hidden = false;
          } else {
            photoImg.src = photo.src;
          }
        } else {
          photoImg.removeAttribute('src');
        }
        $('#photo-dialog').showModal();
      });

      framesEl.append(card);
      return card;
    });

    const keepRevealed = Math.min(prevRevealed, filmCards.length);
    revealedFrames = 0;
    for (let i = 0; i < keepRevealed; i++) {
      const card = filmCards[i];
      framesEl.prepend(card);
      card.hidden = false;
      card.inert = false;
      revealedFrames++;
    }
    renderFilmStatus();
  }

  $('#photo-image').addEventListener('load', () => {
    $('#photo-placeholder').hidden = true;
    $('#photo-image').hidden = false;
  });
  $('#photo-image').addEventListener('error', () => {
    $('#photo-image').hidden = true;
    $('#photo-placeholder').hidden = false;
    $('#photo-placeholder span').textContent = '照片暂时无法加载';
  });

  function previewFrame(progress) {
    const card = filmCards[revealedFrames];
    if (!card) return;
    previewProgress = Math.max(0, Math.min(1, progress));
    if (card.hidden) $('#film-frames').prepend(card);
    card.hidden = false;
    card.inert = true;
    const pitch = frameWidth() + (parseFloat(getComputedStyle(filmStage).getPropertyValue('--frame-gap')) || 0);
    $('#film-strip').style.transform = `translateX(${-pitch * (1 - previewProgress)}px)`;
  }

  function settleFilm(commit) {
    const card = filmCards[revealedFrames];
    if (!card || settling) return;
    settling = true;
    filmStage.classList.add('is-settling');
    const from = previewProgress;
    const target = commit ? 1 : 0;
    const duration = reducedMotion ? 0 : commit ? 430 : 260;
    const started = performance.now();
    if (previewProgress > 0.01 || commit) filmFriction(0.35);
    function animate(now) {
      const t = duration ? Math.min(1, (now - started) / duration) : 1;
      const ease = (1 - (1 + 8 * t) * Math.exp(-8 * t)) / (1 - 9 * Math.exp(-8));
      previewFrame(from + (target - from) * ease);
      if (t < 1) {
        settleFrame = requestAnimationFrame(animate);
        return;
      }
      card.hidden = !commit;
      card.inert = !commit;
      $('#film-strip').style.removeProperty('transform');
      if (commit) {
        revealedFrames++;
        filmTick();
      }
      previewProgress = 0;
      settling = false;
      filmStage.classList.remove('is-settling');
      renderFilmStatus();
      restFilmSound();
    }
    if (reducedMotion) animate(started);
    else settleFrame = requestAnimationFrame(animate);
  }

  new ResizeObserver(() => {
    if ((pull?.mode === 'pull' && previewProgress > 0) || settling) previewFrame(previewProgress);
  }).observe(filmWindow);

  function moveFilm(event) {
    if (!pull || event.pointerId !== pull.id) return;
    const dx = event.clientX - pull.x;
    const dy = event.clientY - pull.y;
    if (!pull.moved) {
      if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(dy)) return;
      pull.moved = true;
      filmScroll.setPointerCapture(event.pointerId);
      pull.mode = dx > 0 && revealedFrames < filmItems.length ? 'pull' : 'browse';
      filmStage.classList.add('is-pulling');
      if (pull.mode === 'pull') wakeFilmSound();
    }
    if (event.cancelable) event.preventDefault();
    if (pull.mode === 'browse') {
      filmScroll.scrollLeft = pull.scroll - dx;
      return;
    }
    filmScroll.scrollLeft = Math.max(0, pull.scroll - dx);
    const travel = Math.max(0, dx - pull.scroll);
    if (!travel && !previewProgress) return;
    const now = performance.now();
    const speed = Math.abs(event.clientX - pull.lastX) / Math.max(16, now - pull.lastTime);
    previewFrame(Math.min(0.94, 1 - Math.exp(-travel / (frameWidth() * 1.45))));
    filmFriction(speed);
    const notch = Math.floor(previewProgress * 9);
    if (notch > pull.notch) {
      filmTick();
      pull.notch = notch;
    }
    pull.lastX = event.clientX;
    pull.lastTime = now;
  }

  function finishPull(event) {
    if (!pull || event.pointerId !== pull.id) return;
    const moved = pull.moved;
    const isPull = pull.mode === 'pull';
    const commit = event.type === 'pointerup' && moved && isPull && previewProgress >= 0.28;
    suppressHandleClick = event.type === 'pointerup' && moved;
    suppressPhotoClick = suppressHandleClick;
    pull = null;
    filmStage.classList.remove('is-pulling');
    document.removeEventListener('pointermove', moveFilm);
    document.removeEventListener('pointerup', finishPull);
    document.removeEventListener('pointercancel', finishPull);
    if (isPull && previewProgress > 0) settleFilm(commit);
    else restFilmSound();
  }

  filmScroll.addEventListener('dragstart', e => e.preventDefault());
  filmScroll.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || settling || pull) return;
    if (event.pointerType === 'mouse') event.preventDefault();
    suppressHandleClick = false;
    suppressPhotoClick = false;
    const scroll = Math.max(0, Math.min(filmScroll.scrollLeft, filmScroll.scrollWidth - filmScroll.clientWidth));
    pull = { id: event.pointerId, x: event.clientX, y: event.clientY, scroll, lastX: event.clientX, lastTime: performance.now(), notch: 0, moved: false };
    document.addEventListener('pointermove', moveFilm, { passive: false });
    document.addEventListener('pointerup', finishPull);
    document.addEventListener('pointercancel', finishPull);
  });
  filmScroll.addEventListener('lostpointercapture', e => {
    if (e.target === filmScroll) finishPull(e);
  });
  window.addEventListener('blur', () => {
    if (pull) finishPull({ pointerId: pull.id, type: 'pointercancel' });
  });

  function pullNextFrame() {
    if (settling || pull || revealedFrames >= filmItems.length) return;
    filmScroll.scrollLeft = 0;
    wakeFilmSound();
    settleFilm(true);
  }
  filmHandle.addEventListener('click', event => {
    if (suppressHandleClick && event.detail > 0) {
      suppressHandleClick = false;
      return;
    }
    pullNextFrame();
  });
  $('#film-next').addEventListener('click', pullNextFrame);
  $('#film-reset').addEventListener('click', () => {
    cancelAnimationFrame(settleFrame);
    pull = null;
    settling = false;
    previewProgress = 0;
    filmStage.classList.remove('is-pulling', 'is-settling');
    $('#film-strip').style.removeProperty('transform');
    filmCards.forEach(card => {
      card.hidden = true;
      card.inert = true;
      $('#film-frames').append(card);
    });
    revealedFrames = 0;
    filmScroll.scrollLeft = 0;
    restFilmSound();
    renderFilmStatus();
    filmHandle.focus({ preventScroll: true });
  });
  filmScroll.addEventListener(
    'click',
    event => {
      if (suppressPhotoClick) {
        event.preventDefault();
        event.stopPropagation();
        suppressPhotoClick = false;
      }
    },
    true
  );

  // ==================== CONFETTI & FIREWORKS ====================

  const confetti = $('#confetti');
  const confettiContext = confetti.getContext('2d');
  const colors = ['#b66e83', '#ddbe7e', '#8faa9a', '#b1a0c7', '#f4e5d0'];
  let confettiFrame;

  function sizeCanvas(canvas, width, height) {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function confettiBurst() {
    if (reducedMotion) return;
    cancelAnimationFrame(confettiFrame);
    sizeCanvas(confetti, innerWidth, innerHeight);
    const particles = Array.from({ length: 65 }, (_, i) => ({
      x: innerWidth / 2,
      y: innerHeight * 0.4,
      vx: (Math.random() - 0.5) * 13,
      vy: -3 - Math.random() * 8,
      r: Math.random() * 6,
      c: colors[i % colors.length]
    }));
    const start = performance.now();
    let previous = start;
    function animate(now) {
      const delta = Math.min((now - previous) / 16.67, 2);
      previous = now;
      confettiContext.clearRect(0, 0, innerWidth, innerHeight);
      particles.forEach(p => {
        p.x += p.vx * delta;
        p.y += p.vy * delta;
        p.vy += 0.14 * delta;
        p.r += 0.07 * delta;
        confettiContext.save();
        confettiContext.translate(p.x, p.y);
        confettiContext.rotate(p.r);
        confettiContext.globalAlpha = Math.max(0, 1 - (now - start) / 2300);
        confettiContext.fillStyle = p.c;
        confettiContext.fillRect(-3, -5, 6, 10);
        confettiContext.restore();
      });
      if (now - start < 2300) confettiFrame = requestAnimationFrame(animate);
      else confettiContext.clearRect(0, 0, innerWidth, innerHeight);
    }
    confettiFrame = requestAnimationFrame(animate);
  }

  const sky = $('#fireworks');
  const skyContext = sky.getContext('2d');
  let sparks = [], skyFrame, skyActive = false, skyVisible = false, lastSkyTime = 0, lastAutoBurst = 0, lastPointerBurst = 0;

  function sizeSky() {
    const rect = sky.getBoundingClientRect();
    sizeCanvas(sky, rect.width, rect.height);
  }
  sizeSky();
  new ResizeObserver(sizeSky).observe(sky);

  function firework(x, y) {
    const color = colors[Math.floor(Math.random() * colors.length)];
    for (let i = 0; i < 50; i++) {
      const angle = (i / 50) * Math.PI * 2;
      const speed = 1 + Math.random() * 2.2;
      sparks.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: 1, color });
    }
    sparks = sparks.slice(-450);
    if (reducedMotion) {
      drawSky(0);
      sparks = [];
    }
  }

  function drawSky(delta) {
    const rect = sky.getBoundingClientRect();
    skyContext.clearRect(0, 0, rect.width, rect.height);
    sparks.forEach(p => {
      p.x += p.vx * delta;
      p.y += p.vy * delta;
      p.vy += 0.018 * delta;
      p.life -= 0.011 * delta;
      skyContext.globalAlpha = Math.max(0, p.life);
      skyContext.strokeStyle = p.color;
      skyContext.lineWidth = 1.4;
      skyContext.beginPath();
      skyContext.moveTo(p.x, p.y);
      skyContext.lineTo(p.x - p.vx * 2.5, p.y - p.vy * 2.5);
      skyContext.stroke();
    });
    skyContext.globalAlpha = 1;
    sparks = sparks.filter(p => p.life > 0);
  }

  function skyLoop(now) {
    if (!skyActive || reducedMotion) return;
    const delta = lastSkyTime ? Math.min((now - lastSkyTime) / 16.67, 2) : 1;
    lastSkyTime = now;
    if (now - lastAutoBurst > 1650) {
      const rect = sky.getBoundingClientRect();
      firework(rect.width * (0.12 + Math.random() * 0.76), rect.height * (0.12 + Math.random() * 0.45));
      lastAutoBurst = now;
    }
    drawSky(delta);
    skyFrame = requestAnimationFrame(skyLoop);
  }

  function updateSky(active) {
    cancelAnimationFrame(skyFrame);
    skyActive = active && config.showFireworks && !document.hidden;
    if (skyActive && !reducedMotion) {
      lastSkyTime = 0;
      skyFrame = requestAnimationFrame(skyLoop);
    }
  }

  new IntersectionObserver(
    entries => {
      skyVisible = entries[0].isIntersecting;
      updateSky(skyVisible);
    },
    { threshold: 0.1 }
  ).observe($('#finale'));
  document.addEventListener('visibilitychange', () => updateSky(skyVisible));

  function pointerFirework(event) {
    if (!config.showFireworks) return;
    const r = sky.getBoundingClientRect();
    firework(event.clientX - r.left, event.clientY - r.top);
  }
  sky.addEventListener('pointerdown', pointerFirework);
  sky.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;
    const now = performance.now();
    if (now - lastPointerBurst > 250) {
      pointerFirework(event);
      lastPointerBurst = now;
    }
  });

  // ==================== SHARE & BIRTHDAY CARD DOWNLOAD ====================

  $('#share-button').addEventListener('click', async () => {
    const title = `${guest}，生日快乐！`;
    const text = (config.finaleSubtext || '愿快乐不止今天，愿往后的每一岁，都有热爱与陪伴。').replace(/\n/g, ' ');
    const shareUrl = cardSite.publishedUrl || location.origin + location.pathname;
    const share = { title, text, url: shareUrl };
    try {
      if (navigator.share) {
        await navigator.share(share);
        $('#share-status').textContent = '这份快乐，已经准备好分享。';
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(`${title}\n${text}\n${shareUrl}`);
        $('#share-status').textContent = '祝福和链接已复制，可以发给想分享的人。';
      } else {
        openWish('把祝福分享出去', `${title} ${text}`, 'SHARE A LITTLE JOY');
      }
    } catch (error) {
      if (error.name !== 'AbortError') openWish('复制这句生日祝福', `${title} ${text}`, 'SHARE A LITTLE JOY');
    }
  });

  let cardSite = {};
  $('#download-button').addEventListener('click', () => {
    window.BirthdayCard.open('party', config, cardSite, guest);
  });

  // ==================== APPLY FULL CONFIG ====================

  let lastFilmSignature = '';

  let journeyLayout = '';
  function syncJourney() {
    const layout = config.chapterOrder.join(',');
    if (layout !== journeyLayout) {
      const nav = $('.journey-nav');
      const last = nav.querySelector('a[href="#finale"]');
      for (const id of config.chapterOrder) {
        const link = nav.querySelector('a[href="#' + id + '"]');
        const dot = link.nextElementSibling;
        nav.insertBefore(link, last);
        nav.insertBefore(dot, last);
        $('#party-content').insertBefore(document.getElementById(id), $('#finale'));
      }
      journeyLayout = layout;
    }
    for (const [id, key] of Object.entries(schema.OPTIONAL_SECTIONS)) {
      const hidden = !config[key];
      const section = document.getElementById(id);
      if (id === 'cake' && hidden && !section.hidden) stopMic();
      section.hidden = hidden;
      const link = $(`.journey-nav a[href="#${id}"]`);
      link.hidden = hidden;
      if (hidden && section.contains(dialogTrigger)) $('dialog[open]')?.close();
    }
    const finale = $('#finale');
    const endLink = $('.journey-nav a[href="#finale"]');
    const showEnd = config.showFireworks || config.showBirthdayCard;
    finale.hidden = !showEnd;
    finale.classList.toggle('quiet-finale', !config.showFireworks);
    $('#fireworks').hidden = $('.firework-hint').hidden = $('#finale [data-secret]').hidden = !config.showFireworks;
    $('#download-button').hidden = !config.showBirthdayCard;
    endLink.hidden = !showEnd;
    endLink.textContent = config.showFireworks ? '烟花' : '贺卡';
    if (!config.showFireworks) sparks = [];
    updateSky(skyVisible);

    const replyMount = $('#party-reply-mount');
    const replyOnly = $('#party-reply-only');
    const target = showEnd ? $('.finale-content') : replyOnly;
    if (replyMount.parentElement !== target) target.append(replyMount);
    replyOnly.hidden = showEnd || !replyMount.childElementCount;

    const nav = $('.journey-nav');
    const links = [...nav.querySelectorAll('a')];
    const activeLinks = links.filter(link => !link.hidden);
    nav.hidden = !activeLinks.length;
    for (const link of links) {
      const separator = link.nextElementSibling;
      if (separator?.tagName === 'SPAN') separator.hidden = link.hidden || link === activeLinks.at(-1);
    }
    const chapters = document.querySelectorAll('#party-content > section:not([hidden])');
    $('#entry-form').hidden = !chapters.length;
    if (!chapters.length && config.recipient) {
      $('#welcome-locked-sub').hidden = false;
      $('#welcome-locked-sub').textContent = '生日快乐，' + config.recipient + '！';
    }
    chapters.forEach((section, i) => {
      const label = section.querySelector('.eyebrow');
      if (label) label.textContent = label.textContent.replace(/^\d+(?=\s*\/)/, String(i + 1).padStart(2, '0'));
    });
  }

  function applyConfig(nextRaw, options = {}) {
    config = schema.normalizePartyConfig(nextRaw);
    applyTheme(config.theme);

    // Welcome
    $('#welcome-title').textContent = config.welcomeTitle || 'Happy Birthday';
    $('#guest-name').placeholder = config.namePlaceholder || '请输入姓名';
    $('#start-party-btn').textContent = config.startButtonText || '开始派对';

    const lock = Boolean(config.lockRecipient && config.recipient);
    $('#name-input-wrap').hidden = lock;
    $('#guest-name').required = !lock;
    if (lock) {
      $('#welcome-locked-sub').textContent = `致 ${config.recipient} · 一场为你准备的生日仪式`;
      $('#welcome-locked-sub').hidden = false;
    } else {
      $('#welcome-locked-sub').hidden = true;
    }
    if (!options.preserveGuest || config.recipient) {
      $('#guest-name').value = config.recipient || '';
      setGuest(config.recipient || '你');
    } else {
      setGuest(guest);
    }

    // Music
    syncMusicSource();

    // Cake
    $('#cake-eyebrow').textContent = config.cakeEyebrow;
    $('#cake-heading').textContent = config.cakeHeading;
    $('#cake-subtext').textContent = config.cakeSubtext;
    $('#cake-caption').textContent = blown ? config.cakeCaptionAfter : config.cakeCaptionBefore;
    $('#cake-message').textContent = blown ? config.cakeMessageAfter : config.cakeMessageBefore;

    // Balloons
    $('#balloon-eyebrow').textContent = config.balloonEyebrow;
    $('#balloon-heading').textContent = config.balloonHeading;
    if (config.showBalloonSection) renderBalloons();

    // Filmstrip
    $('#film-title').textContent = config.filmTitle;
    filmSoundEnabled = Boolean(config.filmSoundDefault);
    $('#film-sound').setAttribute('aria-pressed', String(filmSoundEnabled));
    $('#film-sound').setAttribute('aria-label', filmSoundEnabled ? '关闭胶卷音效' : '开启胶卷音效');
    const filmSig = JSON.stringify(config.filmPhotos);
    if (config.showFilmSection && (filmSig !== lastFilmSignature || options.forceFilm)) {
      lastFilmSignature = filmSig;
      const revealCount = isPreview ? Math.min(3, config.filmPhotos.length || 6) : revealedFrames;
      renderFilmstrip(revealCount);
    }

    // Gift section
    $('#gift-arrival').textContent = config.giftArrival;
    const photoOnly = config.showGiftPhoto && config.giftPhoto && !config.pickupCode.trim();
    $('#gift-pickup-note').textContent = photoOnly && config.giftPickupNote === schema.DEFAULT_PARTY_CONFIG.giftPickupNote
      ? '点开礼盒，看看为你准备的惊喜。' : config.giftPickupNote;
    if ($('#gift-dialog').open) syncGiftContents();

    // Letter
    $('#letter-eyebrow').textContent = config.letterEyebrow;
    $('#letter-heading').textContent = config.letterHeading;
    $('#letter-subtext').textContent = config.letterSubtext;
    if (config.showLetterSection) renderLetter();
    syncVoice();

    // Finale & Footer
    $('#finale-eyebrow').textContent = config.finaleEyebrow;
    $('#finale-subtext').textContent = config.finaleSubtext;
    $('#footer-left').textContent = config.footerLeft;
    $('#footer-center').textContent = config.footerCenter;
    syncJourney();
  }

  // ==================== BOOTSTRAP (LIVE PREVIEW / DEMO / PUBLISHED SLUG) ====================

  if (params.has('phone')) {
    window.startPhonePreview({
      apply: data => applyConfig(data,{preserveGuest:true}),
      visibility: setPartyContentVisible,
      stop: () => { resumeAfterVoice = false; voice.pause(); stopMusic(); }
    });
    return;
  }
  if (isPreview) {
    window.addEventListener('message', event => {
      if (event.origin !== location.origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'PARTY_CONFIG_UPDATE' && data.config) {
        applyConfig(data.config, { preserveGuest: true });
      } else if (data.type === 'PARTY_SCROLL_TO' && data.section) {
        const target = document.getElementById(data.section);
        if (target?.hidden) return;
        if (target) {
          const top = target.getBoundingClientRect().top + window.scrollY;
          window.scrollTo({ top, behavior: reducedMotion ? 'instant' : 'smooth' });
        }
        if (data.section === 'memories' && revealedFrames === 0 && filmCards.length) {
          renderFilmstrip(Math.min(3, filmCards.length));
        }
      }
    });
    applyConfig(schema.DEFAULT_PARTY_CONFIG, { forceFilm: true });
    window.parent.postMessage({ type: 'PARTY_PREVIEW_READY' }, location.origin);
    return;
  }

  function setPartyContentVisible(visible) {
    const headerEl = document.querySelector('.site-header');
    const mainEl = document.querySelector('main');
    const footerEl = document.querySelector('footer');
    if (headerEl) headerEl.hidden = !visible;
    if (mainEl) mainEl.hidden = !visible;
    if (footerEl) footerEl.hidden = !visible;
  }

  function showSiteErrorScreen(status) {
    setPartyContentVisible(false);
    const demoBanner = $('#demo-banner');
    if (demoBanner) demoBanner.hidden = true;
    const screen = $('#site-error-screen');
    const titleEl = $('#site-error-title');
    const descEl = $('#site-error-desc');
    const retryBtn = $('#site-retry-btn');
    if (status === 404) {
      document.title = '未找到该专属生日页面';
      if (titleEl) titleEl.textContent = '未找到该专属生日页面';
      if (descEl) descEl.textContent = '该分享链接不存在或已下架，请向发送者确认最新的专属链接。';
    } else {
      document.title = '专属生日页面暂时加载失败';
      if (titleEl) titleEl.textContent = '专属生日页面暂时加载失败';
      const codeHint = status ? `（错误码 ${status}）` : '';
      if (descEl) descEl.textContent = `当前服务繁忙或网络不稳定${codeHint}，暂未能读取这份专属生日祝福。请点击下方按钮重试。`;
    }
    if (retryBtn) {
      retryBtn.disabled = false;
      retryBtn.textContent = '重新加载';
    }
    if (screen) screen.hidden = false;
  }

  async function initPage() {
    const match = location.pathname.match(/^\/p\/([^/]+)/);
    const slug = match ? decodeURIComponent(match[1]) : 'demo';
    const isDemoPage = !match;

    const retryBtn = $('#site-retry-btn');
    if (retryBtn && !retryBtn.dataset.bound) {
      retryBtn.dataset.bound = '1';
      retryBtn.addEventListener('click', () => {
        retryBtn.disabled = true;
        retryBtn.textContent = '正在重新加载…';
        loadPageData();
      });
    }

    function mountPartySite(siteData, unlockToken) {
      const errScreen = $('#site-error-screen');
      if (errScreen) errScreen.hidden = true;
      setPartyContentVisible(true);
      cardSite = isDemoPage ? {} : {
        publishedUrl: siteData.publishedUrl,
        qrDataUrl: siteData.qrDataUrl,
        protected: !!unlockToken || !!siteData.config.access?.passcodeEnabled
      };
      applyConfig(siteData.config, { forceFilm: true });

      const access = (config && config.access) || {};
      const replyMount = $('#party-reply-mount');
      if (replyMount && !isDemoPage && !isPreview && access.replyEnabled !== false && window.SiteExtras) {
        window.SiteExtras.mountReplyCard(replyMount, {
          slug,
          template: 'party',
          prompt: access.replyPrompt || '',
          defaultAuthor: config.recipient || '',
          unlockToken: unlockToken || ''
        });
        syncJourney();
      }
    }

    async function loadPageData() {
      if (isDemoPage) {
        $('#demo-banner').hidden = false;
      } else {
        // Never leak hardcoded default demo copy while loading or failing on a real shared /p/:slug link
        setPartyContentVisible(false);
      }

      try {
        const res = await fetch(`/api/sites/${encodeURIComponent(slug)}`, { cache: 'no-store' });
        if (!res.ok) {
          const err = new Error('Load failed');
          err.status = res.status;
          throw err;
        }
        const data = await res.json();
        if (data && data.locked && !isDemoPage && window.SiteExtras) {
          const errScreen = $('#site-error-screen');
          if (errScreen) errScreen.hidden = true;
          document.title = data.lockTitle || (data.lockType === 'scheduled' ? '生日惊喜倒计时' : '请输入访问口令');
          window.SiteExtras.renderAccessGate(data, {
            slug,
            template: 'party',
            onUnlocked: (unlockedData, token) => mountPartySite(unlockedData, token)
          });
          return;
        }
        if (!data || !data.config) {
          const err = new Error('Invalid site payload');
          err.status = 502;
          throw err;
        }
        mountPartySite(data, '');
      } catch (err) {
        if (isDemoPage) {
          const errScreen = $('#site-error-screen');
          if (errScreen) errScreen.hidden = true;
          setPartyContentVisible(true);
          applyConfig(schema.DEFAULT_PARTY_CONFIG, { forceFilm: true });
        } else {
          showSiteErrorScreen(err && Number.isInteger(err.status) ? err.status : 0);
        }
      }
    }

    await loadPageData();
  }

  initPage();
})();
