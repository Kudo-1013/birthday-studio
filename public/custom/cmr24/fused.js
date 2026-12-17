(function () {
  'use strict';

  const schema = window.BIRTHDAY_SCHEMA;
  const rawSiteConfig = window.BIRTHDAY_SITE_CONFIG || schema.DEFAULT_PARTY_CONFIG;
  const $ = selector => document.querySelector(selector);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const params = new URLSearchParams(location.search);

  let config = schema.normalizePartyConfig(rawSiteConfig);
  const letterScenes = rawSiteConfig.letterScenes || {};
  let guest = config.recipient || '陈美茹';
  let dialogTrigger = null;

  // ==================== THEME & SALUTATION ====================

  function applyTheme(themeId) {
    const root = document.documentElement;
    const preset = schema.THEME_PRESETS[themeId] || schema.THEME_PRESETS['lilac-dusk'];
    const colors = schema.paletteFor(preset.id, config.customTheme && config.customColors);
    const tinted = config.customTheme || Boolean(preset.vars['--film-bg']);
    root.classList.toggle('tinted', tinted);
    const vars = {
      ...colors,
      '--finale-glow': colors['--finale-glow'] + ((preset.vars['--finale-glow'] || '').slice(7) || '66')
    };
    const read = schema.readableColor;
    const paper = colors['--paper'];
    for (const key of ['--ink', '--muted', '--rose']) {
      if (tinted) vars[key] = read(paper, colors[key]);
    }
    vars['--accent-fill'] = colors['--rose'];
    vars['--on-accent'] = read(colors['--rose'], '#fff8ef');
    for (const scene of ['balloon', 'gift', 'film', 'finale']) {
      const bg = colors['--' + scene + '-bg'];
      for (const role of ['ink', 'muted', 'rose']) {
        vars['--' + scene + '-' + role] = read(bg, colors['--' + role]);
      }
    }
    for (const key of ['pink', 'gold', 'mint', 'rose']) {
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
    guest = Array.from(String(value || '').trim()).slice(0, 20).join('') || '陈美茹';
    document.querySelectorAll('.guest-display').forEach(el => {
      el.textContent = guest;
    });
    const sal = resolveSalutation();
    $('#envelope-paper').textContent = sal;
    $('#letter-title').textContent = sal;
    document.title = config.pageTitle || `${guest}，生日快乐！`;
  }

  // ==================== AUDIO ENGINE ====================

  const AudioEngine = window.AudioContext || window.webkitAudioContext;
  let musicContext, musicTimer, musicEpoch = 0, musicOn = false, manuallyPaused = false;
  let musicAudio = null;
  let currentAudioSrc = '';

  function unlockSharedAudioContext() {
    try {
      if (!AudioEngine) return;
      if (!window.__AC0) window.__AC0 = new AudioEngine();
      if (window.__AC0.state !== 'running') window.__AC0.resume().catch(() => {});
    } catch {
      // ignore
    }
  }

  function syncMusicSource() {
    $('#music-toggle').hidden = !config.musicEnabled;
    if (!config.musicEnabled && musicOn) stopMusic();

    const desiredSrc = !config.musicEnabled
      ? ''
      : config.musicMode === 'only-one'
      ? (rawSiteConfig.musicSrc || '/bgm-only-one.mp3?v=2')
      : config.musicMode === 'chime'
      ? ''
      : (config.musicSrc || '');
    const desiredVol = Number(config.musicVolume) || 0.8;

    if (desiredSrc === currentAudioSrc) {
      if (musicAudio) {
        musicAudio.volume = Math.min(1, Math.max(0.05, desiredVol));
        if (musicAudio.readyState && typeof schema.musicClip === 'function') {
          const clip = schema.musicClip(config, musicAudio.duration);
          if (musicAudio.currentTime < clip.start || musicAudio.currentTime >= clip.end) {
            musicAudio.currentTime = clip.start;
          }
        }
      }
      return;
    }

    const wasPlaying = musicOn;
    stopMusic();
    currentAudioSrc = desiredSrc;

    if (desiredSrc) {
      musicAudio = new Audio();
      musicAudio.preload = /^\/(?!\/)/.test(desiredSrc) ? 'metadata' : 'none';
      musicAudio.src = desiredSrc;
      musicAudio.loop = true;
      if (typeof schema.bindClip === 'function') {
        schema.bindClip(musicAudio, () => config);
      }
      musicAudio.volume = Math.min(1, Math.max(0.05, desiredVol));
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
    if (!config.musicEnabled || musicOn) return;
    const epoch = ++musicEpoch;
    try {
      if (musicAudio) {
        musicAudio.volume = Math.min(1, Math.max(0.05, Number(config.musicVolume) || 0.8));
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
      $('#global-status').textContent = '音乐暂时无法播放，你可以稍后再点右上角音乐按钮。';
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
    unlockSharedAudioContext();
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
    unlockSharedAudioContext();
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
    const firstSection = $('#party-content > section:not([hidden])');
    if (firstSection) {
      firstSection.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth' });
    }
    if (!manuallyPaused && config.musicEnabled) startMusic();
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
    $('#cake-caption').textContent = config.cakeCaptionAfter || 'May your dreams come true';
    $('#cake-message').textContent = config.cakeMessageAfter || '梦想成真';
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
    $('#cake-caption').textContent = config.cakeCaptionBefore || 'Happy Birthday';
    $('#cake-message').textContent = config.cakeMessageBefore || '生日快乐';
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

  // ==================== BALLOONS (9 WISHES) ====================

  const popped = new Set();

  function renderBalloons() {
    const grid = $('#balloon-grid');
    grid.innerHTML = '';
    const wishes = Array.isArray(config.wishes) && config.wishes.length ? config.wishes : [];
    const total = wishes.length;
    grid.classList.toggle('compact', total % 4 !== 0 && total % 3 === 0);
    const secrets = wishes.filter(w => Boolean(w && w.secret)).length;
    const rawSub = (config.balloonSubtext || '').replace(/\s+$/, '');
    if (rawSub) {
      $('#balloon-subtext').textContent = rawSub;
    } else {
      const copy = schema.balloonCopy(total, secrets);
      $('#balloon-subtext').textContent = copy.egg ? `${copy.lead} ${copy.egg}` : copy.lead;
    }

    for (const idx of [...popped]) {
      if (idx >= total) popped.delete(idx);
    }

    grid.setAttribute('aria-label', `${total}颗祝福气球`);
    $('#balloon-count').textContent = `${popped.size} / ${total}`;
    $('#balloon-summary').textContent =
      popped.size === total
        ? config.balloonDoneText || `${total}份祝福，全部送达。愿你的新一岁，被温柔包围。`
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
          $('#balloon-summary').textContent = config.balloonDoneText || `${total}份祝福，全部送达。`;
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
    const title = config.giftDialogTitle || '送礼物';
    const code = (config.pickupCode || '').trim();
    const photo = (config.showGiftPhoto || rawSiteConfig.showGiftPhoto)
      ? (config.giftPhoto || rawSiteConfig.giftPhoto || '')
      : '';
    $('#pickup-title').textContent = title;
    const img = $('#gift-photo');
    img.hidden = !photo;
    if (photo) {
      if (img.getAttribute('src') !== photo) img.src = photo;
    } else {
      img.removeAttribute('src');
    }
    const line = $('#pickup-code');
    line.hidden = Boolean(photo && !code);
    line.textContent = code || `${title}待补充（可以在 site-config.js 中填写取件码或惊喜内容）`;
    line.classList.toggle('has-code', Boolean(code));
  }

  $('#gift-box').addEventListener('click', () => {
    dialogTrigger = $('#gift-box');
    syncGiftContents();
    $('#gift-box').classList.add('opened');
    $('#gift-dialog').showModal();
    confettiBurst();
  });
  $('#gift-dialog').addEventListener('close', () => $('#gift-box').classList.remove('opened'));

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
  }

  let letterOpening = false;
  $('#letter-open').addEventListener('click', () => {
    if (letterOpening || $('#letter-dialog').open) return;
    letterOpening = true;
    dialogTrigger = $('#letter-open');
    $('#letter-open').classList.add('opened');
    setTimeout(() => {
      $('#letter-dialog').showModal();
      letterOpening = false;
    }, reducedMotion ? 0 : 500);
  });
  $('#letter-dialog').addEventListener('close', () => $('#letter-open').classList.remove('opened'));

  // ==================== FINALE EASTER EGG ====================

  $('#finale [data-secret]').addEventListener('click', () => {
    openWish(
      config.finaleSecretTitle || '神秘的话',
      config.finaleSecretText || '爱你  啾咪',
      'YOU FOUND THE SECRET'
    );
    confettiBurst();
  });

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

  // ==================== SHARE & BIRTHDAY CARD ====================

  $('#share-button').addEventListener('click', async () => {
    const title = `${guest}，生日快乐！`;
    const text = (config.finaleSubtext || '今年一定会很幸运哒!!!').replace(/\n/g, ' ');
    const shareUrl = location.origin + location.pathname;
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

  let cardSite = rawSiteConfig.cardSite && typeof rawSiteConfig.cardSite === 'object'
    ? { ...rawSiteConfig.cardSite, protected: false }
    : {};

  $('#download-button').addEventListener('click', () => {
    if (window.BirthdayCard && typeof window.BirthdayCard.open === 'function') {
      const cardConfig = {
        ...config,
        access: { ...(config.access || {}), passcodeEnabled: false }
      };
      window.BirthdayCard.open('party', cardConfig, cardSite, guest);
    }
  });

  // ==================== INTERACTIVE LETTER SCENES HOST ====================

  const tplCache = new Map();
  let citiesCachePromise = null;

  function fetchTemplate(file) {
    if (!tplCache.has(file)) {
      tplCache.set(
        file,
        fetch(file).then(res => {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.text();
        })
      );
    }
    return tplCache.get(file);
  }

  function loadCities() {
    if (!citiesCachePromise) {
      citiesCachePromise = fetch('/assets/city-coordinates/cities.json')
        .then(r => (r.ok ? r.json() : {}))
        .catch(() => ({}));
    }
    return citiesCachePromise;
  }

  function projChina(v) {
    const f = Math.PI / 180;
    const n = 0.576986;
    const C = 1.309083;
    const r = Math.sqrt(C - 2 * n * Math.sin(v[1] * f)) / n;
    const th = n * (v[0] - 105) * f;
    const X = r * Math.sin(th);
    const Y = -r * Math.cos(th);
    return [
      Math.round(879.633 * X + 48.6297 * Y + 646.5),
      Math.round(41.4671 * X - 865.5218 * Y - 903.411)
    ];
  }

  function geoFindChina(cities, name, fallback) {
    const n = String(name || '').trim();
    const hit = cities[n] || cities[n.replace(/[市县区]$/, '')] || cities[n.toLowerCase()];
    if (hit && hit[2]) return hit;
    return fallback;
  }

  function havKm(a, b) {
    const f = Math.PI / 180;
    const d1 = (b[1] - a[1]) * f;
    const d2 = (b[0] - a[0]) * f;
    const q = Math.sin(d1 / 2) ** 2 + Math.cos(a[1] * f) * Math.cos(b[1] * f) * Math.sin(d2 / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(q));
  }

  async function buildSceneConfig(sceneKey) {
    if (sceneKey === 'open') {
      return {
        recipient: letterScenes.recipient || config.recipient || '陈美茹',
        cover: {
          photo: letterScenes.coverPhoto || '/assets/customer/cover.jpg',
          frame: 'party',
          age: letterScenes.age || 24
        }
      };
    }
    if (sceneKey === 'polaroid') {
      return {
        _tab: 'combo',
        pola: letterScenes.polaPhoto || '/assets/customer/pola.jpg',
        polaEyes: null
      };
    }
    if (sceneKey === 'trip') {
      const cities = await loadCities();
      const homeName = letterScenes.home || '成都';
      const homeCoord = geoFindChina(cities, homeName, [104.07, 30.67, 1]);
      const homeProj = projChina(homeCoord);
      const rawStops = Array.isArray(letterScenes.stops) && letterScenes.stops.length
        ? letterScenes.stops
        : [{ city: '深圳', l: '啥时候和我见一面' }];
      let prevCoord = homeCoord;
      let km = 0;
      const stops = rawStops.map(stop => {
        const fallback = stop.city === '深圳' ? [114.07, 22.55, 1] : [116.4, 39.91, 1];
        const coord = geoFindChina(cities, stop.city, fallback);
        const pt = projChina(coord);
        km += havKm(prevCoord, coord);
        prevCoord = coord;
        return {
          city: stop.city,
          l: stop.l || '',
          g: [],
          o: [],
          x: pt[0],
          y: pt[1],
          def: 0
        };
      });
      const bp = letterScenes.boardingPass || {};
      return {
        trip: {
          map: 'china',
          home: { name: homeName, x: homeProj[0], y: homeProj[1] },
          stops,
          bp: {
            p: bp.passenger || '陈美茹 & 念',
            from: bp.from || homeName,
            to: bp.to || '下一场见面',
            f: bp.flight || 'HBD-24'
          },
          km: (Math.round(km / 100) * 100).toLocaleString('en-US')
        }
      };
    }
    if (sceneKey === 'scratch') {
      return {
        _tab: 'ticket',
        wish: Array.isArray(letterScenes.wishes) && letterScenes.wishes.length === 3
          ? letterScenes.wishes
          : ['财运滚滚来', '一份好工作', '运气爆棚']
      };
    }
    if (sceneKey === 'coupon') {
      const titles = Array.isArray(letterScenes.coupons) && letterScenes.coupons.length === 3
        ? letterScenes.coupons
        : ['火锅', '烤肉', '电影'];
      return {
        _tab: 'coupon',
        coupons: titles.map((t, i) => ({
          t,
          d: 'Happy Birthday',
          s: '寿星专属券 · 随时兑换',
          gold: i === 2
        }))
      };
    }
    return {};
  }

  const CUSTOM_BASE = String(window.BIRTHDAY_CUSTOM_BASE || '').replace(/\/+$/, '');
  const SCENE_FILES = {
    open: `${CUSTOM_BASE}/scenes/s_open.html`,
    polaroid: `${CUSTOM_BASE}/scenes/s_ideas.html`,
    trip: `${CUSTOM_BASE}/scenes/s_trip.html`,
    scratch: `${CUSTOM_BASE}/scenes/s_luck.html`,
    coupon: `${CUSTOM_BASE}/scenes/s_luck.html`
  };

  const sceneState = new Map();

  async function mountScene(section, { autoShow = false } = {}) {
    const key = section.dataset.scene;
    const card = section.querySelector('.stage-card');
    const iframe = section.querySelector('iframe');
    const file = SCENE_FILES[key];
    if (!key || !card || !iframe || !file) return;

    const st = sceneState.get(key) || { loading: false, mounted: false, shown: false, visible: false };
    if (st.loading) return;
    st.loading = true;
    sceneState.set(key, st);

    try {
      const [html, cfg] = await Promise.all([fetchTemplate(file), buildSceneConfig(key)]);
      const json = JSON.stringify(cfg).replace(/</g, '\\u003c');
      const baseHref = new URL('/', location.href).href;
      const srcdoc = html
        .replace('<head>', () => `<head><base href="${baseHref}">`)
        .replace('<!--CFG-->', () => `<script>window.CFG=${json};<\/script>`);

      iframe.onload = () => {
        card.classList.add('is-loaded');
        st.mounted = true;
        try {
          ['pointerup', 'touchend', 'click'].forEach(ev => {
            iframe.contentWindow.addEventListener(ev, unlockSharedAudioContext, true);
          });
        } catch {
          // ignore
        }
        if ((autoShow || st.visible) && !st.shown) {
          st.shown = true;
          try {
            iframe.contentWindow.postMessage({ show: 1 }, '*');
          } catch {
            // ignore
          }
        }
      };

      card.classList.remove('is-loaded');
      st.shown = false;
      iframe.srcdoc = srcdoc;
    } catch {
      const loadingEl = card.querySelector('.stage-loading');
      if (loadingEl) loadingEl.textContent = '这一幕加载失败，点击上方「重玩这一幕」重试。';
    } finally {
      st.loading = false;
    }
  }

  function setupSceneObservers() {
    const sections = document.querySelectorAll('.interactive-chapter[data-scene]');
    const mountObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const key = entry.target.dataset.scene;
            const st = sceneState.get(key);
            if (!st || (!st.mounted && !st.loading)) {
              mountScene(entry.target);
            }
          }
        }
      },
      { rootMargin: '220px 0px', threshold: 0.01 }
    );

    const showObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          const key = entry.target.dataset.scene;
          const st = sceneState.get(key) || { loading: false, mounted: false, shown: false, visible: false };
          st.visible = entry.isIntersecting;
          sceneState.set(key, st);
          if (entry.isIntersecting && st.mounted && !st.shown) {
            const iframe = entry.target.querySelector('iframe');
            st.shown = true;
            try {
              iframe.contentWindow.postMessage({ show: 1 }, '*');
            } catch {
              // ignore
            }
          }
        }
      },
      { threshold: 0.25 }
    );

    sections.forEach(sec => {
      mountObserver.observe(sec);
      showObserver.observe(sec);
    });

    document.querySelectorAll('[data-replay]').forEach(btn => {
      btn.addEventListener('click', () => {
        unlockSharedAudioContext();
        const key = btn.dataset.replay;
        const sec = document.querySelector(`.interactive-chapter[data-scene="${key}"]`);
        if (sec) mountScene(sec, { autoShow: true });
      });
    });

    let activeFsCard = null;
    let activeFsSection = null;
    let activeFsScrollY = 0;
    let enteringFs = false;

    function isPortraitMobile() {
      return (
        window.innerHeight > window.innerWidth &&
        (window.innerWidth <= 900 || matchMedia('(pointer: coarse)').matches)
      );
    }

    function syncFsButtons() {
      document.querySelectorAll('[data-fullscreen]').forEach(btn => {
        const key = btn.dataset.fullscreen;
        const card = document.querySelector(`.interactive-chapter[data-scene="${key}"] .stage-card`);
        const active = document.fullscreenElement === card || card?.classList.contains('is-expanded');
        btn.textContent = active ? '退出全屏 ✕' : '全屏体验 ⛶';
      });
    }

    function restoreScrollAfterFs(section, savedY) {
      const apply = () => {
        let targetY = Number.isFinite(savedY) ? savedY : 0;
        if (section && targetY <= 0) {
          const rect = section.getBoundingClientRect();
          targetY = Math.max(0, Math.round(window.scrollY + rect.top - 16));
        }
        window.scrollTo({ top: targetY, behavior: 'instant' });
        if (section) {
          const rect = section.getBoundingClientRect();
          if (Math.abs(rect.top) > window.innerHeight * 0.9) {
            const alignedY = Math.max(0, Math.round(window.scrollY + rect.top - 24));
            window.scrollTo({ top: alignedY, behavior: 'instant' });
          }
        }
      };
      apply();
      requestAnimationFrame(apply);
      setTimeout(apply, 80);
      setTimeout(apply, 220);
      setTimeout(apply, 420);
    }

    async function exitCardFullscreen() {
      const card = activeFsCard;
      const section = activeFsSection;
      const savedY = activeFsScrollY;
      activeFsCard = null;
      activeFsSection = null;

      if (card) {
        card.classList.remove('is-expanded', 'is-rotated');
        card.querySelectorAll('.stage-tool-btn').forEach(b => b.blur());
      }
      document.documentElement.classList.remove('has-fs-stage');
      try {
        screen.orientation?.unlock?.();
      } catch {
        // ignore
      }
      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen();
        } catch {
          // ignore
        }
      }
      syncFsButtons();
      restoreScrollAfterFs(section, savedY);
    }

    document.querySelectorAll('[data-fullscreen]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.fullscreen;
        const section = document.querySelector(`.interactive-chapter[data-scene="${key}"]`);
        const card = section?.querySelector('.stage-card');
        if (!card) return;

        if (document.fullscreenElement === card || card.classList.contains('is-expanded')) {
          await exitCardFullscreen();
          return;
        }

        activeFsCard = card;
        activeFsSection = section;
        activeFsScrollY = window.scrollY;
        const wantLandscape = isPortraitMobile();

        if (!wantLandscape && card.requestFullscreen) {
          enteringFs = true;
          try {
            await Promise.race([
              card.requestFullscreen(),
              new Promise(resolve => setTimeout(resolve, 250))
            ]);
            if (document.fullscreenElement === card) {
              enteringFs = false;
              syncFsButtons();
              return;
            }
          } catch {
            // fallback to CSS overlay below
          } finally {
            enteringFs = false;
          }
        }

        document.documentElement.classList.add('has-fs-stage');
        card.classList.add('is-expanded');
        card.classList.toggle('is-rotated', wantLandscape || isPortraitMobile());
        syncFsButtons();
      });
    });

    function syncExpandedRotation() {
      if (!activeFsCard || !activeFsCard.classList.contains('is-expanded')) return;
      activeFsCard.classList.toggle('is-rotated', isPortraitMobile());
    }
    window.addEventListener('resize', syncExpandedRotation);
    window.addEventListener('orientationchange', () => setTimeout(syncExpandedRotation, 80));

    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && !enteringFs && activeFsCard && !activeFsCard.classList.contains('is-expanded')) {
        const section = activeFsSection;
        const savedY = activeFsScrollY;
        activeFsCard = null;
        activeFsSection = null;
        try {
          screen.orientation?.unlock?.();
        } catch {
          // ignore
        }
        restoreScrollAfterFs(section, savedY);
      }
      syncFsButtons();
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && activeFsCard?.classList.contains('is-expanded')) {
        exitCardFullscreen();
      }
    });
  }

  // ==================== MOMENTS & REPLY WALL ====================

  const MOMENTS_STORAGE_KEY = 'cmr_bd24_moments_v1';
  const MOMENTS_API_BASE = (window.BIRTHDAY_MOMENTS_API || '/api/moments').replace(/\/+$/, '');
  let lightboxWired = false;
  let lightboxItems = [];
  let lightboxIdx = 0;

  function setupMomentLightbox() {
    const dlg = $('#moment-lightbox');
    if (!dlg || lightboxWired) return;
    lightboxWired = true;
    const closeBtn = dlg.querySelector('.lb-close');
    const prevBtn = dlg.querySelector('.lb-prev');
    const nextBtn = dlg.querySelector('.lb-next');

    closeBtn?.addEventListener('click', () => dlg.close());
    prevBtn?.addEventListener('click', () => {
      if (lightboxItems.length < 2) return;
      lightboxIdx = (lightboxIdx - 1 + lightboxItems.length) % lightboxItems.length;
      renderLightboxSlide();
    });
    nextBtn?.addEventListener('click', () => {
      if (lightboxItems.length < 2) return;
      lightboxIdx = (lightboxIdx + 1) % lightboxItems.length;
      renderLightboxSlide();
    });
    dlg.addEventListener('keydown', e => {
      if (!dlg.open || lightboxItems.length < 2) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        lightboxIdx = (lightboxIdx - 1 + lightboxItems.length) % lightboxItems.length;
        renderLightboxSlide();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        lightboxIdx = (lightboxIdx + 1) % lightboxItems.length;
        renderLightboxSlide();
      }
    });
  }

  function renderLightboxSlide() {
    const dlg = $('#moment-lightbox');
    if (!dlg) return;
    const img = dlg.querySelector('#lb-image');
    const counter = dlg.querySelector('#lb-counter');
    const prevBtn = dlg.querySelector('.lb-prev');
    const nextBtn = dlg.querySelector('.lb-next');
    const total = lightboxItems.length;
    if (!total || !img) return;
    img.src = lightboxItems[lightboxIdx] || '';
    if (counter) counter.textContent = `${lightboxIdx + 1} / ${total}`;
    const single = total <= 1;
    if (prevBtn) prevBtn.hidden = single;
    if (nextBtn) nextBtn.hidden = single;
  }

  function openMomentLightbox(images, index, triggerEl) {
    const dlg = $('#moment-lightbox');
    if (!dlg || !Array.isArray(images) || !images.length) return;
    setupMomentLightbox();
    dialogTrigger = triggerEl || document.activeElement;
    lightboxItems = images.slice();
    lightboxIdx = Math.max(0, Math.min(images.length - 1, Number(index) || 0));
    renderLightboxSlide();
    dlg.showModal();
  }

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.readAsDataURL(file);
    });
  }

  async function compressImageFile(file) {
    if (!file || !String(file.type || '').startsWith('image/')) {
      throw new Error('请选择图片文件');
    }
    if (file.type === 'image/gif' && file.size <= 2.5 * 1024 * 1024) {
      return readFileAsDataURL(file);
    }

    const rawUrl = await readFileAsDataURL(file);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片解析失败'));
      el.src = rawUrl;
    });

    const maxSide = 1200;
    const iw = img.naturalWidth || img.width || 1;
    const ih = img.naturalHeight || img.height || 1;
    const ratio = Math.min(1, maxSide / Math.max(iw, ih));
    const cw = Math.max(1, Math.round(iw * ratio));
    const ch = Math.max(1, Math.round(ih * ratio));

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    return canvas.toDataURL('image/jpeg', 0.80);
  }

  function formatMomentTime(iso) {
    if (!iso) return '刚刚';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '刚刚';
      const pad = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return '刚刚';
    }
  }

  function defaultLocalMoments() {
    return [];
  }

  function readLocalMoments() {
    try {
      const raw = localStorage.getItem(MOMENTS_STORAGE_KEY);
      if (!raw) return defaultLocalMoments();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : defaultLocalMoments();
    } catch {
      return defaultLocalMoments();
    }
  }

  function saveLocalMoments(list) {
    try {
      localStorage.setItem(MOMENTS_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // ignore storage quota errors
    }
  }

  function mountMomentsWall() {
    const mount = $('#party-reply-mount');
    if (!mount) return;
    if (config.access.replyEnabled === false) {
      const sec = $('#moments');
      if (sec) sec.hidden = true;
      return;
    }

    const momentsCfg = rawSiteConfig.moments || {};
    const recipientName = config.recipient || '陈美茹';

    if ($('#moments-eyebrow')) $('#moments-eyebrow').textContent = momentsCfg.eyebrow || '11 / 24TH MOMENTS';
    if ($('#moments-heading')) $('#moments-heading').textContent = momentsCfg.heading || `${recipientName}的 24 岁朋友圈`;
    if ($('#moments-subtext')) {
      $('#moments-subtext').textContent =
        momentsCfg.subtext ||
        config.access.replyPrompt ||
        '把 24 岁这一刻的心情、照片与想说的话，留在这里。';
    }

    mount.innerHTML = '';
    setupMomentLightbox();

    const moods = Array.isArray(momentsCfg.moods) && momentsCfg.moods.length
      ? momentsCfg.moods
      : ['🎉 过生日啦', '✨ 心情很好', '🧋 炫饭喝奶茶', '📸 分享日常', '✈️ 在路上', '🌙 碎碎念', '💌 留一句话'];
    const coverPhoto = (momentsCfg.coverPhoto || '').trim();
    const avatarPhoto = momentsCfg.avatarPhoto || '/assets/customer/pola.jpg';

    let momentsList = [];
    let apiMode = true;
    let selectedMood = moods[0] || '';
    const pendingImages = [];

    // 1. Cover Banner
    const cover = document.createElement('div');
    cover.className = 'moments-cover';
    if (coverPhoto) {
      cover.classList.add('has-cover-photo');
      cover.style.backgroundImage = `url('${coverPhoto}')`;
    }

    const coverTop = document.createElement('div');
    coverTop.className = 'moments-cover-top';
    const coverBadge = document.createElement('span');
    coverBadge.className = 'moments-cover-badge';
    coverBadge.textContent = '24岁 · 专属朋友圈';
    coverTop.appendChild(coverBadge);

    const coverProfile = document.createElement('div');
    coverProfile.className = 'moments-cover-profile';

    const coverText = document.createElement('div');
    coverText.className = 'moments-cover-text';

    const nameRow = document.createElement('div');
    nameRow.className = 'moments-cover-name-row';
    const coverName = document.createElement('h3');
    coverName.className = 'moments-cover-name';
    coverName.textContent = recipientName;
    const liveStatus = document.createElement('span');
    liveStatus.className = 'moments-live-status';
    liveStatus.textContent = '🎉 过生日啦';
    nameRow.append(coverName, liveStatus);

    const coverBio = document.createElement('p');
    coverBio.className = 'moments-cover-bio';
    coverBio.textContent = momentsCfg.bio || '24岁的小角落 · 记录此刻的心情与日常';
    coverText.append(nameRow, coverBio);

    const coverAvatar = document.createElement('img');
    coverAvatar.className = 'moments-cover-avatar';
    coverAvatar.src = avatarPhoto;
    coverAvatar.alt = `${recipientName} 的头像`;

    coverProfile.append(coverText, coverAvatar);
    cover.append(coverTop, coverProfile);

    // 2. Composer Card
    const composer = document.createElement('form');
    composer.className = 'moments-composer';

    const moodRow = document.createElement('div');
    moodRow.className = 'moments-mood-row';
    const moodLabel = document.createElement('span');
    moodLabel.className = 'moments-row-label';
    moodLabel.textContent = '此刻状态';
    moodRow.appendChild(moodLabel);

    const moodButtons = moods.map(mood => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mood-chip' + (mood === selectedMood ? ' is-active' : '');
      btn.textContent = mood;
      btn.addEventListener('click', () => {
        selectedMood = selectedMood === mood ? '' : mood;
        syncMoodChips();
      });
      moodRow.appendChild(btn);
      return { mood, btn };
    });

    function syncMoodChips() {
      moodButtons.forEach(({ mood, btn }) => {
        btn.classList.toggle('is-active', selectedMood === mood);
      });
    }

    const msgInput = document.createElement('textarea');
    msgInput.className = 'moments-textarea';
    msgInput.maxLength = 1000;
    msgInput.placeholder = '记录此刻的心情、晒几张照片，或写下想说的话…';

    // Upload Grid
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/jpeg,image/png,image/webp,image/gif';
    fileInput.multiple = true;
    fileInput.hidden = true;

    const uploadGrid = document.createElement('div');
    uploadGrid.className = 'upload-grid';

    const addPhotoBtn = document.createElement('button');
    addPhotoBtn.type = 'button';
    addPhotoBtn.className = 'upload-add-btn';
    addPhotoBtn.addEventListener('click', () => fileInput.click());

    function renderUploadGrid() {
      uploadGrid.innerHTML = '';
      pendingImages.forEach((dataUrl, idx) => {
        const box = document.createElement('div');
        box.className = 'upload-thumb';
        const img = document.createElement('img');
        img.src = dataUrl;
        img.alt = `待上传照片 ${idx + 1}`;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'upload-remove';
        rm.textContent = '×';
        rm.setAttribute('aria-label', `移除第 ${idx + 1} 张照片`);
        rm.addEventListener('click', () => {
          pendingImages.splice(idx, 1);
          renderUploadGrid();
        });
        box.append(img, rm);
        uploadGrid.appendChild(box);
      });

      addPhotoBtn.innerHTML = '';
      const plus = document.createElement('span');
      plus.className = 'upload-add-plus';
      plus.textContent = '+';
      const cap = document.createElement('span');
      cap.textContent = pendingImages.length ? `图片 ${pendingImages.length}/9` : '添加图片';
      addPhotoBtn.append(plus, cap);
      addPhotoBtn.disabled = pendingImages.length >= 9;
      uploadGrid.appendChild(addPhotoBtn);
    }

    fileInput.addEventListener('change', async () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
      if (!files.length) return;
      const slots = Math.max(0, 9 - pendingImages.length);
      if (slots <= 0) {
        setStatus('一次最多上传 9 张图片哦。', true);
        return;
      }
      const chosen = files.slice(0, slots);
      setStatus('正在处理图片…', false);
      try {
        for (const f of chosen) {
          const compressed = await compressImageFile(f);
          pendingImages.push(compressed);
        }
        renderUploadGrid();
        setStatus(`已选择 ${pendingImages.length} 张图片，写点话就能发出去啦。`, false);
      } catch (err) {
        setStatus((err && err.message) || '有图片没法读取，换一张试试吧。', true);
      }
    });

    const metaBar = document.createElement('div');
    metaBar.className = 'moments-meta-bar';
    const locWrap = document.createElement('label');
    locWrap.className = 'moments-location-wrap';
    locWrap.textContent = '📍';
    const locInput = document.createElement('input');
    locInput.className = 'moments-location-input';
    locInput.type = 'text';
    locInput.maxLength = 32;
    locInput.placeholder = '所在位置（可选）';
    locInput.setAttribute('aria-label', '所在位置');
    locWrap.appendChild(locInput);

    const charCount = document.createElement('span');
    charCount.className = 'moments-char-count';
    charCount.textContent = '0 / 1000';
    msgInput.addEventListener('input', () => {
      charCount.textContent = `${msgInput.value.length} / 1000`;
    });
    metaBar.append(locWrap, charCount);

    const foot = document.createElement('div');
    foot.className = 'moments-composer-foot';

    const status = document.createElement('p');
    status.className = 'sx-reply-status';

    function setStatus(msg, isErr, isOk) {
      status.className = 'sx-reply-status' + (isErr ? ' is-err' : isOk ? ' is-ok' : '');
      status.textContent = msg || '';
    }

    const actions = document.createElement('div');
    actions.className = 'sx-reply-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'sx-btn sx-btn-ghost sx-reply-copy';
    copyBtn.textContent = '复制文字';

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'sx-btn';
    submitBtn.textContent = '发布动态';
    submitBtn.style.height = '40px';
    submitBtn.style.padding = '0 22px';

    actions.append(copyBtn, submitBtn);
    foot.append(status, actions);

    composer.append(moodRow, msgInput, fileInput, uploadGrid, metaBar, foot);
    renderUploadGrid();

    // 3. Feed Container
    const feedHead = document.createElement('div');
    feedHead.className = 'moments-feed-head';
    const feedTitle = document.createElement('h3');
    feedTitle.className = 'moments-feed-title';
    feedTitle.textContent = '动态时间线';
    const feedRight = document.createElement('div');
    feedRight.className = 'moments-feed-right';
    const feedCount = document.createElement('span');
    feedCount.className = 'moments-feed-count';
    feedCount.textContent = '加载中…';
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'moments-refresh-btn';
    refreshBtn.textContent = '刷新 ↻';
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      refreshBtn.textContent = '同步中…';
      await loadMoments();
      refreshBtn.disabled = false;
      refreshBtn.textContent = '刷新 ↻';
    });
    feedRight.append(feedCount, refreshBtn);
    feedHead.append(feedTitle, feedRight);

    const feed = document.createElement('div');
    feed.className = 'moments-feed';

    mount.append(cover, composer, feedHead, feed);

    function syncLiveBanner() {
      const latestWithMood = momentsList.find(m => m && m.mood);
      liveStatus.textContent = (latestWithMood && latestWithMood.mood) || moods[0] || '🎂 生日快乐';
      feedCount.textContent = `共 ${momentsList.length} 条动态`;
    }

    function renderFeed() {
      syncLiveBanner();
      feed.innerHTML = '';
      if (!momentsList.length) {
        const empty = document.createElement('div');
        empty.className = 'moments-empty';
        empty.textContent = '还没有动态，发一条 24 岁的此刻心情或照片吧～';
        feed.appendChild(empty);
        return;
      }

      momentsList.forEach(item => {
        const card = document.createElement('article');
        card.className = 'moment-card';

        const head = document.createElement('div');
        head.className = 'moment-head';

        if (item.author === recipientName && avatarPhoto) {
          const av = document.createElement('img');
          av.className = 'moment-avatar';
          av.src = avatarPhoto;
          av.alt = item.author;
          head.appendChild(av);
        } else {
          const mono = document.createElement('div');
          mono.className = 'moment-avatar-mono';
          mono.textContent = Array.from(String(item.author || '友'))[0] || '友';
          head.appendChild(mono);
        }

        const meta = document.createElement('div');
        meta.className = 'moment-author-meta';
        const authorSpan = document.createElement('span');
        authorSpan.className = 'moment-author-name';
        authorSpan.textContent = item.author || recipientName;
        meta.appendChild(authorSpan);

        if (item.mood) {
          const moodTag = document.createElement('span');
          moodTag.className = 'moment-mood-tag';
          moodTag.textContent = item.mood;
          meta.appendChild(moodTag);
        }
        head.appendChild(meta);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'moment-delete-btn';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', () => deleteMoment(item.id));
        head.appendChild(delBtn);

        card.appendChild(head);

        if (item.message) {
          const body = document.createElement('p');
          body.className = 'moment-body';
          body.textContent = item.message;
          card.appendChild(body);
        }

        const imgs = Array.isArray(item.images) ? item.images.filter(Boolean) : [];
        if (imgs.length) {
          const grid = document.createElement('div');
          grid.className = 'moment-photos';
          grid.dataset.count = String(Math.min(9, imgs.length));
          imgs.forEach((src, imgIdx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'moment-photo-btn';
            btn.setAttribute('aria-label', `查看大图 (${imgIdx + 1}/${imgs.length})`);
            const img = document.createElement('img');
            img.src = src;
            img.alt = `${item.author || recipientName} 分享的照片`;
            img.loading = 'lazy';
            btn.appendChild(img);
            btn.addEventListener('click', () => openMomentLightbox(imgs, imgIdx, btn));
            grid.appendChild(btn);
          });
          card.appendChild(grid);
        }

        const cardFoot = document.createElement('div');
        cardFoot.className = 'moment-foot';
        const subMeta = document.createElement('div');
        subMeta.className = 'moment-submeta';
        if (item.location) {
          const loc = document.createElement('span');
          loc.textContent = `📍 ${item.location}`;
          subMeta.appendChild(loc);
        }
        const timeEl = document.createElement('time');
        timeEl.textContent = formatMomentTime(item.createdAt);
        subMeta.appendChild(timeEl);

        const cardActs = document.createElement('div');
        cardActs.className = 'moment-actions';

        const likeBtn = document.createElement('button');
        likeBtn.type = 'button';
        likeBtn.className = 'moment-act-btn' + (item.liked ? ' is-liked' : '');
        const countNum = Number(item.likes) || 0;
        likeBtn.textContent = `${item.liked ? '♥' : '♡'} 赞${countNum > 0 ? ` ${countNum}` : ''}`;
        likeBtn.addEventListener('click', () => toggleLike(item.id));

        const commentBtn = document.createElement('button');
        commentBtn.type = 'button';
        commentBtn.className = 'moment-act-btn';
        const cCount = Array.isArray(item.comments) ? item.comments.length : 0;
        commentBtn.textContent = `💬 评论${cCount > 0 ? ` ${cCount}` : ''}`;

        cardActs.append(likeBtn, commentBtn);
        cardFoot.append(subMeta, cardActs);
        card.appendChild(cardFoot);

        // Comments Box
        const commentWrap = document.createElement('div');
        commentWrap.className = 'moment-comments';
        const hasComments = Array.isArray(item.comments) && item.comments.length > 0;
        commentWrap.hidden = !hasComments;

        if (hasComments) {
          const cList = document.createElement('div');
          cList.className = 'moment-comment-list';
          item.comments.forEach(c => {
            const row = document.createElement('div');
            row.className = 'moment-comment-item';
            const who = document.createElement('span');
            who.className = 'moment-comment-author';
            who.textContent = `${c.author || recipientName}：`;
            const txt = document.createElement('span');
            txt.textContent = c.text || '';
            row.append(who, txt);
            cList.appendChild(row);
          });
          commentWrap.appendChild(cList);
        }

        const cForm = document.createElement('form');
        cForm.className = 'moment-comment-form';
        const cInput = document.createElement('input');
        cInput.className = 'moment-comment-input';
        cInput.type = 'text';
        cInput.maxLength = 300;
        cInput.placeholder = '补充一句评论…';
        const cSend = document.createElement('button');
        cSend.type = 'submit';
        cSend.className = 'moment-comment-send';
        cSend.textContent = '发送';
        cForm.append(cInput, cSend);
        commentWrap.appendChild(cForm);

        commentBtn.addEventListener('click', () => {
          commentWrap.hidden = !commentWrap.hidden;
          if (!commentWrap.hidden) {
            cInput.focus();
          }
        });

        cForm.addEventListener('submit', async e => {
          e.preventDefault();
          const text = cInput.value.trim();
          if (!text) return;
          cSend.disabled = true;
          await addComment(item.id, recipientName, text);
          cSend.disabled = false;
        });

        card.appendChild(commentWrap);
        feed.appendChild(card);
      });
    }

    async function loadMoments() {
      try {
        const res = await fetch(MOMENTS_API_BASE, { cache: 'no-store' });
        if (!res.ok) throw new Error('API unavailable');
        const data = await res.json();
        if (!data || !Array.isArray(data.moments)) throw new Error('Invalid payload');
        apiMode = true;
        momentsList = data.moments;
      } catch {
        apiMode = false;
        momentsList = readLocalMoments();
      }
      renderFeed();
    }

    async function toggleLike(id) {
      const target = momentsList.find(m => m && m.id === id);
      if (!target) return;
      if (apiMode) {
        try {
          const res = await fetch(`${MOMENTS_API_BASE}/${encodeURIComponent(id)}/like`, { method: 'POST' });
          const data = await res.json();
          if (res.ok && data && data.moment) {
            const idx = momentsList.findIndex(m => m.id === id);
            if (idx !== -1) momentsList[idx] = data.moment;
            renderFeed();
            return;
          }
        } catch {
          // fallback below
        }
      }
      target.liked = !target.liked;
      target.likes = Math.max(0, (Number(target.likes) || 0) + (target.liked ? 1 : -1));
      saveLocalMoments(momentsList);
      renderFeed();
    }

    async function addComment(id, author, text) {
      const target = momentsList.find(m => m && m.id === id);
      if (!target) return;
      if (apiMode) {
        try {
          const res = await fetch(`${MOMENTS_API_BASE}/${encodeURIComponent(id)}/comments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ author, text })
          });
          const data = await res.json();
          if (res.ok && data && data.moment) {
            const idx = momentsList.findIndex(m => m.id === id);
            if (idx !== -1) momentsList[idx] = data.moment;
            renderFeed();
            return;
          }
        } catch {
          // fallback below
        }
      }
      if (!Array.isArray(target.comments)) target.comments = [];
      target.comments.push({ id: `c_${Date.now()}`, author, text, createdAt: new Date().toISOString() });
      saveLocalMoments(momentsList);
      renderFeed();
    }

    async function deleteMoment(id) {
      if (apiMode) {
        try {
          const res = await fetch(`${MOMENTS_API_BASE}/${encodeURIComponent(id)}`, { method: 'DELETE' });
          if (res.ok) {
            momentsList = momentsList.filter(m => m && m.id !== id);
            renderFeed();
            return;
          }
        } catch {
          // fallback below
        }
      }
      momentsList = momentsList.filter(m => m && m.id !== id);
      saveLocalMoments(momentsList);
      renderFeed();
    }

    copyBtn.addEventListener('click', async () => {
      const msg = msgInput.value.trim();
      const author = recipientName;
      if (msg.length < 2) {
        setStatus('请先写下至少 2 个字再复制文字哦。', true);
        msgInput.focus();
        return;
      }
      const moodLine = selectedMood ? ` [${selectedMood}]` : '';
      const text = `【24岁朋友圈 · 动态分享】${moodLine}\n${msg}\n—— ${author}`;
      try {
        await navigator.clipboard.writeText(text);
        setStatus('已复制文字内容，可以直接粘贴分享啦！', false, true);
      } catch {
        setStatus('当前浏览器不支持一键复制，请手动全选文本框内容复制。', true);
      }
    });

    composer.addEventListener('submit', async e => {
      e.preventDefault();
      const message = msgInput.value.trim();
      const author = recipientName;
      const locationText = locInput.value.trim();

      if (!message && pendingImages.length === 0) {
        setStatus('请写点内容，或至少上传一张图片后再发布哦。', true);
        msgInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = '正在发布…';
      setStatus('', false);

      let posted = null;
      if (apiMode) {
        try {
          const res = await fetch(MOMENTS_API_BASE, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              author,
              mood: selectedMood,
              location: locationText,
              message,
              images: pendingImages.slice()
            })
          });
          const data = await res.json();
          if (res.ok && data && data.moment) {
            posted = data.moment;
          } else if (data && data.error) {
            setStatus(data.error, true);
            submitBtn.disabled = false;
            submitBtn.textContent = '发布动态';
            return;
          }
        } catch {
          apiMode = false;
        }
      }

      if (!posted) {
        posted = {
          id: `m_${Date.now().toString(36)}`,
          author,
          mood: selectedMood,
          location: locationText,
          message,
          images: pendingImages.slice(),
          likes: 0,
          liked: false,
          comments: [],
          createdAt: new Date().toISOString()
        };
        momentsList.unshift(posted);
        saveLocalMoments(momentsList);
      } else {
        momentsList.unshift(posted);
      }

      msgInput.value = '';
      locInput.value = '';
      charCount.textContent = '0 / 1000';
      pendingImages.length = 0;
      renderUploadGrid();
      renderFeed();
      confettiBurst();

      setStatus(
        apiMode
          ? '已发布到 24 岁动态墙，刷新页面也会一直保留！'
          : '已保存在当前浏览器的动态墙中！',
        false,
        true
      );
      submitBtn.disabled = false;
      submitBtn.textContent = '继续发一条';
    });

    let lastSyncAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - lastSyncAt > 5000) {
        lastSyncAt = Date.now();
        loadMoments();
      }
    });

    lastSyncAt = Date.now();
    loadMoments();
  }

  // ==================== STANDALONE ACCESS GATE ====================

  function setMainVisible(visible) {
    const headerEl = document.querySelector('.site-header');
    const mainEl = document.querySelector('main');
    const footerEl = document.querySelector('footer');
    if (headerEl) headerEl.hidden = !visible;
    if (mainEl) mainEl.hidden = !visible;
    if (footerEl) footerEl.hidden = !visible;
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

  let serverClockOffset = 0;
  let serverHasPasscode = false;
  const CUSTOM_CONFIG_API = window.BIRTHDAY_CUSTOM_CONFIG_API || '';
  const PREVIEW_KEY = window.BIRTHDAY_PREVIEW_KEY || 'cmr24n8k';

  async function syncRemoteConfig() {
    if (!CUSTOM_CONFIG_API) return;
    try {
      const res = await fetch(CUSTOM_CONFIG_API, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.serverNow) {
        const srvMs = Date.parse(data.serverNow);
        if (Number.isFinite(srvMs)) {
          serverClockOffset = srvMs - Date.now();
        }
      }
      if (data && typeof data.hasPasscode === 'boolean') {
        serverHasPasscode = data.hasPasscode;
      }
      if (data && data.publishedUrl) {
        cardSite = {
          ...cardSite,
          publishedUrl: data.publishedUrl,
          qrDataUrl: data.qrDataUrl || cardSite.qrDataUrl || '',
          protected: false
        };
      }
      if (data && data.overrides && typeof data.overrides === 'object') {
        const ov = data.overrides;
        Object.keys(ov).forEach(key => {
          if (key === 'access' && ov.access && typeof ov.access === 'object') {
            rawSiteConfig.access = { ...(rawSiteConfig.access || {}), ...ov.access };
          } else if (ov[key] !== undefined) {
            rawSiteConfig[key] = ov[key];
          }
        });
        config = schema.normalizePartyConfig(rawSiteConfig);
      }
    } catch {
      // keep bundled config if offline
    }
  }

  function checkAndMountGate(onUnlocked) {
    const pv = params.get('preview');
    const isLocalHost = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    if (pv === PREVIEW_KEY || (isLocalHost && (pv === 'open' || params.get('bypass') === '1'))) {
      onUnlocked();
      return;
    }

    const forceGate = params.get('gate');
    const sessionKey = 'cmr_bd24_unlocked';
    if (!forceGate && sessionStorage.getItem(sessionKey) === '1') {
      onUnlocked();
      return;
    }

    const access = config.access || {};
    const unlockMs = access.unlockAt ? Date.parse(access.unlockAt) : 0;
    const nowMs = Date.now() + serverClockOffset;
    const isScheduledLocked = forceGate === 'countdown' || (forceGate !== 'passcode' && unlockMs > nowMs);
    const isPasscodeLocked = forceGate === 'passcode' || (access.passcodeEnabled && Boolean(access.passcode || serverHasPasscode));

    if (!isScheduledLocked && !isPasscodeLocked) {
      onUnlocked();
      return;
    }

    setMainVisible(false);
    const gate = document.createElement('div');
    gate.className = 'sx-gate is-lilac';
    gate.id = 'sx-access-gate';
    const card = document.createElement('div');
    card.className = 'sx-gate-card';
    gate.appendChild(card);

    let timerId = null;

    function completeUnlock() {
      if (timerId) clearInterval(timerId);
      try {
        sessionStorage.setItem(sessionKey, '1');
      } catch {
        // ignore
      }
      gate.remove();
      setMainVisible(true);
      onUnlocked();
    }

    function showPasscode() {
      card.textContent = '';
      const kicker = document.createElement('p');
      kicker.className = 'sx-gate-kicker';
      kicker.textContent = 'PRIVATE ACCESS';

      const title = document.createElement('h1');
      title.className = 'sx-gate-title';
      title.textContent = access.lockTitle || `致 ${config.recipient || '陈美茹'}，请输入访问口令`;

      const desc = document.createElement('p');
      desc.className = 'sx-gate-desc';
      desc.textContent = '为这份 24 岁生日惊喜设置了专属口令，输入后即可拆封查看。';

      card.append(kicker, title, desc);

      if (access.passcodeHint) {
        const hintEl = document.createElement('p');
        hintEl.className = 'sx-gate-hint';
        hintEl.textContent = `提示：${access.passcodeHint}`;
        card.appendChild(hintEl);
      }

      const form = document.createElement('form');
      form.className = 'sx-passcode-form';

      const input = document.createElement('input');
      input.className = 'sx-passcode-input';
      input.type = 'text';
      input.maxLength = 8;
      input.autocomplete = 'one-time-code';
      input.placeholder = '输入口令';
      input.setAttribute('aria-label', '访问口令');

      const btn = document.createElement('button');
      btn.className = 'sx-btn';
      btn.type = 'submit';
      btn.textContent = '拆封打开';

      const errEl = document.createElement('p');
      errEl.className = 'sx-gate-error';

      form.append(input, btn, errEl);
      card.appendChild(form);
      document.title = '请输入访问口令';

      setTimeout(() => {
        try {
          input.focus();
        } catch {
          // ignore
        }
      }, 60);

      form.addEventListener('submit', async e => {
        e.preventDefault();
        const code = input.value.trim();
        if (!code) {
          errEl.textContent = '请先输入访问口令。';
          input.focus();
          return;
        }
        if (CUSTOM_CONFIG_API) {
          btn.disabled = true;
          try {
            const unlockUrl = CUSTOM_CONFIG_API.replace(/\/config\/?$/, '/unlock');
            const res = await fetch(unlockUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ passcode: code })
            });
            const data = await res.json().catch(() => ({}));
            btn.disabled = false;
            if (res.ok && data && data.ok) {
              completeUnlock();
              return;
            }
            errEl.textContent = (data && data.error) || '口令不对哦，再试一次。';
            input.select();
            return;
          } catch {
            btn.disabled = false;
          }
        }
        if (code.toLowerCase() === String(access.passcode || '').toLowerCase()) {
          completeUnlock();
          return;
        }
        errEl.textContent = '口令不对哦，再试一次。';
        input.select();
      });
    }

    function showScheduled() {
      card.textContent = '';
      const kicker = document.createElement('p');
      kicker.className = 'sx-gate-kicker';
      kicker.textContent = 'SCHEDULED SURPRISE';

      const title = document.createElement('h1');
      title.className = 'sx-gate-title';
      title.textContent = access.lockTitle || `致 ${config.recipient || '陈美茹'}，惊喜即将开启`;

      const desc = document.createElement('p');
      desc.className = 'sx-gate-desc';
      desc.textContent = access.lockHint || '朋友设定了专属拆封时间，等倒计时归零，这份 24 岁生日页面将为你开启。';

      const cd = document.createElement('div');
      cd.className = 'sx-countdown';
      const nums = ['天', '时', '分', '秒'].map(lb => {
        const cell = document.createElement('div');
        cell.className = 'sx-cd-cell';
        const num = document.createElement('span');
        num.className = 'sx-cd-num';
        num.textContent = '00';
        const lab = document.createElement('span');
        lab.className = 'sx-cd-label';
        lab.textContent = lb;
        cell.append(num, lab);
        cd.appendChild(cell);
        return num;
      });

      const meta = document.createElement('p');
      meta.className = 'sx-gate-meta';
      const formatted = formatUnlockDate(access.unlockAt);
      meta.textContent = formatted ? `预计解锁时间：${formatted}` : '';

      card.append(kicker, title, desc, cd, meta);
      document.title = access.lockTitle || '生日惊喜倒计时';

      function tick() {
        const diff = Math.max(0, unlockMs - (Date.now() + serverClockOffset));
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
          if (isPasscodeLocked) showPasscode();
          else completeUnlock();
        }
      }
      tick();
      timerId = setInterval(tick, 1000);
    }

    document.body.appendChild(gate);
    if (isScheduledLocked) showScheduled();
    else showPasscode();
  }

  // ==================== APPLY CONFIG & BOOT ====================

  function applyAllConfig() {
    applyTheme(config.theme || 'lilac-dusk');

    $('#welcome-title').textContent = config.welcomeTitle || '生日快乐哟';
    $('#guest-name').placeholder = config.namePlaceholder || '今日主角';
    $('#start-party-btn').textContent = config.startButtonText || '点开看看';

    const lock = Boolean(config.lockRecipient && config.recipient);
    $('#name-input-wrap').hidden = lock;
    $('#guest-name').required = !lock;
    if (lock) {
      $('#welcome-locked-sub').textContent = `致 ${config.recipient} · 一场为你准备的生日仪式`;
      $('#welcome-locked-sub').hidden = false;
    } else {
      $('#welcome-locked-sub').hidden = true;
    }

    $('#guest-name').value = config.recipient || '陈美茹';
    setGuest(config.recipient || '陈美茹');

    syncMusicSource();

    // Cake
    $('#cake-eyebrow').textContent = config.cakeEyebrow || '';
    $('#cake-eyebrow').hidden = !config.cakeEyebrow;
    $('#cake-heading').textContent = config.cakeHeading;
    $('#cake-subtext').textContent = config.cakeSubtext;
    $('#cake-caption').textContent = blown ? config.cakeCaptionAfter : config.cakeCaptionBefore;
    $('#cake-message').textContent = blown ? config.cakeMessageAfter : config.cakeMessageBefore;

    // Balloons
    $('#balloon-eyebrow').textContent = config.balloonEyebrow;
    $('#balloon-heading').textContent = config.balloonHeading;
    renderBalloons();

    // Gifts
    $('#gift-arrival').textContent = config.giftArrival;
    $('#gift-pickup-note').textContent = config.giftPickupNote || '';
    $('#gift-pickup-note').hidden = !config.giftPickupNote;
    $('#pickup-title').textContent = config.giftDialogTitle;

    // Letter
    $('#letter-eyebrow').textContent = config.letterEyebrow;
    $('#letter-heading').textContent = config.letterHeading;
    $('#letter-subtext').textContent = config.letterSubtext || '';
    $('#letter-subtext').hidden = !config.letterSubtext;
    renderLetter();

    // Finale & Footer
    $('#finale-eyebrow').textContent = config.finaleEyebrow;
    $('#finale-subtext').textContent = config.finaleSubtext;
    $('#download-button').hidden = !config.showBirthdayCard;
    $('#footer-left').textContent = config.footerLeft;
    $('#footer-center').textContent = config.footerCenter;

    mountMomentsWall();
  }

  syncRemoteConfig().finally(() => {
    checkAndMountGate(() => {
      setMainVisible(true);
      applyAllConfig();
      setupSceneObservers();
    });
  });
})();
