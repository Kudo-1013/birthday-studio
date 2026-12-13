(function (root) {
  'use strict';

  const LC = root.LetterConfig;
  if (!LC) {
    throw new Error('LetterConfig must be loaded before letter-player.js');
  }
  const { SEGS, DEF, TRIP_DEFAULTS } = LC;
  const { DEFT, FALL, TRIPMAX } = TRIP_DEFAULTS;

  function clean(s) {
    return String(s || '')
      .replace(/[\x00-\x1f]/g, ' ')
      .split(String.fromCharCode(8232)).join(' ')
      .split(String.fromCharCode(8233)).join(' ');
  }

  function loadImage(src) {
    return new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('img'));
      i.src = src;
    });
  }

  function canvas(w, hh) {
    const c = document.createElement('canvas');
    c.width = Math.round(w);
    c.height = Math.round(hh);
    return c;
  }

  function fetchRetry(url, opt, n) {
    n = n == null ? 3 : n;
    return fetch(url, opt)
      .then(r => {
        if (!r.ok && r.status !== 404 && n > 0) throw new Error('http ' + r.status);
        return r;
      })
      .catch(e => {
        if (n <= 0) throw e;
        return new Promise(ok => setTimeout(ok, (4 - n) * 1500)).then(() => fetchRetry(url, opt, n - 1));
      });
  }

  let CITIES = null;
  function loadCities() {
    if (!CITIES) {
      CITIES = fetchRetry('/assets/city-coordinates/cities.json')
        .then(r => r.json())
        .catch(() => ({}));
    }
    return CITIES;
  }

  function geoFind(C, name, map) {
    const n = clean(name).trim();
    if (!n) return null;
    const v = C[n] || C[n.replace(/[市县区]$/, '')] || C[n.toLowerCase()];
    if (!v) return null;
    if (map === 'china' && !v[2]) return null;
    return v;
  }

  function proj(map, v) {
    if (map === 'china') {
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
    let x = 366.154 + 2.0477 * v[0];
    if (x < 4) x += 737.2;
    if (x > 731) x -= 737.2;
    return [
      Math.round(x),
      Math.round(275.815 - 152.994 * (1 + Math.SQRT1_2) * Math.tan(v[1] * Math.PI / 360))
    ];
  }

  function hav(a, b) {
    const f = Math.PI / 180;
    const d1 = (b[1] - a[1]) * f;
    const d2 = (b[0] - a[0]) * f;
    const q = Math.sin(d1 / 2) * Math.sin(d1 / 2)
      + Math.cos(a[1] * f) * Math.cos(b[1] * f) * Math.sin(d2 / 2) * Math.sin(d2 / 2);
    return 12742 * Math.asin(Math.sqrt(q));
  }

  const derived = {};

  function resolveMediaRecord(state, getMediaRec, key) {
    if (typeof getMediaRec === 'function') {
      const custom = getMediaRec(key);
      if (custom && (custom.out || custom.url)) {
        return {
          out: custom.out || custom.url,
          o: custom.o,
          eo: custom.eo
        };
      }
    }
    const m = state && state.media && state.media[key];
    if (m && m.url) {
      return { out: m.url, o: m.o, eo: m.eo };
    }
    return null;
  }

  function wallCfg(state, getMediaRec) {
    const L = resolveMediaRecord(state, getMediaRec, 'kidL');
    const R = resolveMediaRecord(state, getMediaRec, 'kidR');
    if (!L && !R) return Promise.resolve(null);
    const key = 'wall|' + (L ? L.out : '') + '|' + (R ? R.out : '');
    if (derived[key]) return Promise.resolve(derived[key]);
    const DD = [
      [0, 9, 419, 496], [936, 102, 320, 491], [628, 176, 291, 287], [431, 239, 194, 186],
      [647, 409, 59, 144], [513, 432, 133, 125], [0, 516, 257, 264], [0, 804, 221, 231],
      [32, 1520, 398, 284], [931, 1541, 160, 101], [495, 1674, 312, 274], [929, 1683, 189, 140]
    ];
    const srcs = DD
      .map((_, i) => `/assets/photos-and-gifts/dd${i}.webp`)
      .concat([
        L ? L.out : '/assets/photos-and-gifts/kidL.webp',
        R ? R.out : '/assets/photos-and-gifts/kidR.webp'
      ]);
    return Promise.all(srcs.map(loadImage)).then(im => {
      const k = 580 / 1268;
      const c = canvas(580, 900);
      const g = c.getContext('2d');
      g.fillStyle = '#fefcfd';
      g.fillRect(0, 0, 580, 900);
      DD.forEach((b, i) => {
        g.drawImage(im[i], b[0] * k, b[1] * k, b[2] * k, b[3] * k);
      });
      g.drawImage(im[12], 9 * k, 458 * k, 625 * k, 1092 * k);
      g.drawImage(im[13], 634 * k, 458 * k, 625 * k, 1092 * k);
      derived[key] = c.toDataURL('image/jpeg', 0.88);
      return derived[key];
    });
  }

  function tripCfg(state, getMediaRec) {
    const map = state.tripMap || 'world';
    const list = (state.trip || []).slice(0, TRIPMAX[map] || 8);
    return loadCities().then(C => {
      const stops = list.map((s, i) => {
        const g = [0, 1, 2]
          .map(j => resolveMediaRecord(state, getMediaRec, `trip${i}_${j}`))
          .filter(Boolean);
        const def = !clean(s.city) && !clean(s.l) && !g.length;
        return {
          city: clean(s.city) || DEFT[map][i % DEFT[map].length],
          l: clean(s.l),
          g: g.map(r => r.out),
          o: g.map(r => r.o),
          def: def ? 1 : 0
        };
      });
      const homeName = clean(state.home) || '上海';
      const bp = state.bp || {};
      const bpv = {
        p: (clean(bp.a) || '你') + ' & ' + (clean(bp.b) || '我'),
        f: clean(bp.f) || 'LOVE航班'
      };
      if (map === 'rail') return { map, home: { name: homeName }, stops, bp: bpv };
      const hv = geoFind(C, homeName, map) || [121.47, 31.23];
      const hp = proj(map, hv);
      let prev = hv;
      let km = 0;
      stops.forEach((st, i) => {
        const v = geoFind(C, st.city, map) || FALL[map][i % FALL[map].length];
        const q = proj(map, v);
        st.x = q[0];
        st.y = q[1];
        km += hav(prev, v);
        prev = v;
      });
      return {
        map,
        home: { name: homeName, x: hp[0], y: hp[1] },
        stops,
        bp: bpv,
        km: (Math.round(km / 100) * 100).toLocaleString('en-US')
      };
    });
  }

  function cfgFor(seg, state, getMediaRec) {
    const out = key => {
      const r = resolveMediaRecord(state, getMediaRec, key);
      return r ? r.out : null;
    };
    const c = { _tab: seg.tab || '' };
    if (seg.id === 'greeting') c.greeting = { recipient: clean(state.bp?.a), message: clean(state.card), sender: clean(state.bp?.b) };
    if (seg.id === 'open') {
      c.cover = { photo: out('cover'), frame: 'party', age: state.age || 21 };
      return Promise.resolve(c);
    }
    if (seg.id === 'pola') {
      const polaRec = resolveMediaRecord(state, getMediaRec, 'pola');
      if (polaRec) {
        c.pola = polaRec.out;
        c.polaEyes = polaRec.eo || null;
      }
      return Promise.resolve(c);
    }
    if (seg.id === 'film') {
      c.film = (state.film || []).map((t, i) => ({ img: out('film' + i), t: clean(t) }));
      return Promise.resolve(c);
    }
    if (seg.id === 'trip') {
      return tripCfg(state, getMediaRec).then(t => {
        c.trip = t;
        return c;
      });
    }
    if (seg.id === 'wish') {
      c.wish = (state.wish || []).map((w, i) => clean(w) || DEF.wish[i]);
      return Promise.resolve(c);
    }
    if (seg.id === 'coupon') {
      c.coupons = [0, 1, 2].map(i => ({
        t: clean((state.coupons || [])[i]) || DEF.coupons[i],
        d: 'Happy Birthday',
        s: '寿星专属券 · 随时兑换',
        gold: i === 2
      }));
      return Promise.resolve(c);
    }
    if (seg.id === 'cake' && state.cakeMode === 'custom') {
      c.cake = {};
      Object.keys(state.cake || {}).forEach(k => {
        if (state.cake[k]) c.cake[k] = clean(state.cake[k]);
      });
      return Promise.resolve(c);
    }
    if (seg.id === 'gift') {
      c.door = clean(state.door);
      c.giftPhoto = out('gift');
      return Promise.resolve(c);
    }
    if (seg.id === 'kids') {
      if (out('kidL')) c.kidA = out('kidL');
      if (out('kidR')) c.kidB = out('kidR');
      return Promise.resolve(c);
    }
    return Promise.resolve(c);
  }

  const TPL = {};
  function tpl(file, priority) {
    if (!TPL[file]) {
      TPL[file] = fetchRetry('/' + file, priority ? { priority } : undefined).then(r => {
        if (!r.ok) throw new Error(file);
        return r.text();
      });
      TPL[file].catch(() => {
        delete TPL[file];
      });
    }
    return TPL[file];
  }

  function sceneFile(seg, state) {
    return seg.id === 'trip' && state.tripMap === 'rail' ? 's_rail.html' : seg.file;
  }

  function warmScene(seg, state) {
    if (seg && !navigator.connection?.saveData) tpl(sceneFile(seg, state), 'low').catch(() => {});
  }

  function pageFor(seg, state, getMediaRec, pre) {
    const file = sceneFile(seg, state);
    return Promise.all([tpl(file), cfgFor(seg, state, getMediaRec)]).then(a => {
      if (pre) a[1]._pre = 1;
      const colors = LC.sceneColors(state);
      const skin = colors && seg.id === 'greeting' ? '<style>body{background:' + colors['--paper'] + ';color:' + colors['--ink'] + '}#sender{color:' + colors['--rose'] + '}</style>'
        : colors ? '<style>html.embed .stage::before{content:"";position:absolute;inset:0;z-index:66;pointer-events:none;' +
        'background:linear-gradient(150deg,' + colors['--paper'] + '75,transparent 45%,' +
        colors['--rose'] + '36);box-shadow:inset 0 0 0 3px ' + colors['--line'] + '}</style>' : '';
      const json = JSON.stringify(a[1]).replace(/</g, '\\u003c');
      let baseHref = '/';
      try {
        baseHref = new URL('/', window.location.href).href;
      } catch {
        baseHref = '/';
      }
      return a[0]
        .replace('<head>', () => `<head><base href="${baseHref}">`)
        .replace('</head>', () => skin + '</head>')
        .replace('<!--CFG-->', () => `<script>window.CFG=${json}<\/script>`);
    });
  }

  function showWall(src) {
    const o = document.createElement('div');
    o.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#111;display:flex;align-items:center;justify-content:center;cursor:pointer';
    const im = document.createElement('img');
    im.src = src;
    im.alt = '合影壁纸';
    im.style.cssText = 'max-width:100%;max-height:100%;object-fit:contain';
    o.appendChild(im);
    const tip = document.createElement('div');
    tip.textContent = '把手机竖过来截个图，就是一张锁屏壁纸～ 点一下返回';
    tip.style.cssText = 'position:absolute;left:50%;top:6%;transform:translateX(-50%);max-width:92%;padding:.5em 1em;border-radius:999px;background:rgba(60,45,35,.72);color:#fff;font-size:14px;line-height:1.4;text-align:center;transition:opacity .6s';
    o.appendChild(tip);
    setTimeout(() => { tip.style.opacity = '0'; }, 3500);
    o.onclick = () => o.remove();
    document.body.appendChild(o);
  }

  function setupAudioBoostAndUnlock() {
    try {
      const P = AudioNode.prototype;
      if (!P.__blPatched) {
        P.__blPatched = true;
        const oc = P.connect;
        const M = new WeakMap();
        P.connect = function (d) {
          if (d && typeof AudioDestinationNode !== 'undefined' && d instanceof AudioDestinationNode) {
            const c = d.context;
            let m = M.get(c);
            if (!m) {
              m = c.createGain();
              m.gain.value = 3.5;
              const k = c.createDynamicsCompressor();
              k.threshold.value = -16;
              k.knee.value = 6;
              k.ratio.value = 14;
              k.attack.value = 0.002;
              k.release.value = 0.15;
              const ws = c.createWaveShaper();
              const cv = new Float32Array(1024);
              for (let i = 0; i < 1024; i++) {
                const x = i / 511.5 - 1;
                cv[i] = Math.tanh(1.3 * x) / Math.tanh(1.3);
              }
              ws.curve = cv;
              oc.call(m, k);
              oc.call(k, ws);
              oc.call(ws, d);
              M.set(c, m);
            }
            if (this !== m) {
              const a = [].slice.call(arguments);
              a[0] = m;
              return oc.apply(this, a);
            }
          }
          return oc.apply(this, arguments);
        };
      }
    } catch {
      // ignore
    }
  }

  function acUnlock() {
    try {
      const A = window.AudioContext || window.webkitAudioContext;
      if (!A) return;
      if (!window.__AC0) window.__AC0 = new A();
      const c = window.__AC0;
      if (c.state !== 'running') c.resume().catch(() => {});
      if (!c.__k) {
        c.__k = 1;
        const b = c.createBuffer(1, 1, 22050);
        const s = c.createBufferSource();
        s.buffer = b;
        s.connect(c.destination);
        s.start(0);
      }
    } catch {
      // ignore
    }
  }

  function createBgmController(bgmEl, { initialEnabled = true, getBgmConfig = null, canPlay = () => true } = {}) {
    let bgmOn = Boolean(initialEnabled);
    let activeMode = 'default';
    let activeCustomUrl = '';

    function readCfg() {
      const cfg = typeof getBgmConfig === 'function' ? getBgmConfig() : null;
      const mode = cfg && cfg.mode === 'custom' && cfg.url ? 'custom' : 'default';
      const url = mode === 'custom' ? String(cfg.url) : '';
      const rawVol = cfg && Number(cfg.volume);
      const volume = Number.isFinite(rawVol) ? Math.max(0.1, Math.min(1, rawVol)) : 0.25;
      return { mode, url, volume };
    }

    function syncConfig({ autoPlayIfPlaying = true } = {}) {
      const { mode, url, volume } = readCfg();
      bgmEl.volume = volume;
      bgmEl.loop = true;
      if (mode === 'custom') {
        if (activeMode !== 'custom' || activeCustomUrl !== url) {
          const wasPlaying = !bgmEl.paused;
          activeMode = 'custom';
          activeCustomUrl = url;
          bgmEl.src = url;
          bgmEl.loop = true;
          if (autoPlayIfPlaying && wasPlaying && bgmOn) {
            const q = bgmEl.play();
            if (q && q.catch) q.catch(() => {});
          }
        }
      } else {
        if (activeMode !== 'default' || !bgmEl.getAttribute('src')) {
          const wasPlaying = !bgmEl.paused;
          activeMode = 'default';
          activeCustomUrl = '';
          bgmEl.src = '/bgm.mp3';
          if (autoPlayIfPlaying && wasPlaying && bgmOn) {
            const q = bgmEl.play();
            if (q && q.catch) q.catch(() => {});
          }
        }
      }
    }

    window.BIRTHDAY_SCHEMA.bindClip(bgmEl, () => getBgmConfig?.() || {});
    syncConfig({ autoPlayIfPlaying: false });

    function bgmTry() {
      syncConfig({ autoPlayIfPlaying: false });
      if (bgmOn && canPlay() && bgmEl.paused) {
        const q = bgmEl.play();
        if (q && q.catch) q.catch(() => {});
      }
    }

    const BGM_EV = ['pointerup', 'touchend', 'click', 'keydown'];
    function hookWindow(w) {
      try {
        BGM_EV.forEach(ev => {
          w.addEventListener(ev, bgmTry, true);
          w.addEventListener(ev, acUnlock, true);
        });
      } catch {
        // ignore
      }
    }

    return {
      isEnabled: () => bgmOn,
      setEnabled(next) {
        bgmOn = Boolean(next);
        if (bgmOn) {
          acUnlock();
          bgmTry();
        } else {
          bgmEl.pause();
        }
        return bgmOn;
      },
      syncConfig,
      tryStart: bgmTry,
      pause: () => bgmEl.pause(),
      hookWindow
    };
  }

  const COARSE = !!(window.matchMedia && window.matchMedia('(pointer:coarse)').matches);
  const READY_WAIT = 400;
  const FONT_WAIT_CAP = 1200;
  const HARD_SHOW_TIMEOUT = 2500;

  function waitFontsCapped(doc, capMs) {
    try {
      if (!doc || !doc.fonts || !doc.fonts.ready) return Promise.resolve();
      return Promise.race([
        doc.fonts.ready.catch(() => {}),
        new Promise(resolve => setTimeout(resolve, capMs))
      ]);
    } catch {
      return Promise.resolve();
    }
  }

  function whenReady(f, cb) {
    let fired = false;
    let waitingFonts = false;
    let t = 0;
    let hardTimer = 0;
    function done() {
      if (fired) return;
      fired = true;
      clearInterval(t);
      clearTimeout(hardTimer);
      cb();
    }
    function onDocLoaded() {
      if (fired || waitingFonts) return;
      waitingFonts = true;
      clearInterval(t);
      let d = null;
      try {
        d = f.contentDocument;
      } catch {
        // ignore
      }
      Promise.all([
        waitFontsCapped(d, FONT_WAIT_CAP),
        waitFontsCapped(document, 800)
      ]).then(() => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => done());
        } else {
          done();
        }
      });
    }
    f.addEventListener('load', onDocLoaded);
    t = setInterval(() => {
      try {
        const d = f.contentDocument;
        const hasBody = Boolean(d && d.body && d.body.childElementCount > 0);
        if (d && (d.URL === 'about:srcdoc' || hasBody) && d.readyState !== 'loading') {
          clearInterval(t);
          setTimeout(onDocLoaded, d.readyState === 'complete' ? 50 : READY_WAIT);
        }
      } catch {
        // ignore
      }
    }, 50);
    hardTimer = setTimeout(() => {
      done();
    }, HARD_SHOW_TIMEOUT);
  }

  function whenInteractive(frame, callback) {
    function ready() {
      const doc = frame.contentDocument;
      if (doc?.URL !== 'about:srcdoc' || doc.readyState === 'loading' || !doc.body?.firstElementChild) return;
      cancel();
      callback();
    }
    function cancel() {
      clearInterval(timer);
      frame.removeEventListener('load', ready);
    }
    const timer = setInterval(ready, 30);
    frame.addEventListener('load', ready);
    return cancel;
  }

  function Player(el, options = {}) {
    const me = this;
    this.root = el;
    this.live = null;
    this.list = [];
    this.i = -1;
    this.run = 0;
    this.getState = options.getState || (() => LC.DEFAULT_LETTER_CONFIG);
    this.getMediaRec = options.getMediaRec || null;
    this.onError = options.onError || null;
    this.onHookWindow = options.onHookWindow || null;
    this.onStepChange = options.onStepChange || null;
    this.onSceneShown = options.onSceneShown || null;
    this.onDone = options.onDone || null;
    this.quickPreview = Boolean(options.quickPreview);
    this.pendingFrame = null;
    this.previewUpdate = 0;

    el.innerHTML =
      '<div class="frame">'
      + '<p class="loading">正在准备这一关…</p>'
      + '<button class="peek" type="button"></button>'
      + '<p class="wsp"></p>'
      + '<p class="ttl2"></p>'
      + '<p class="ghint">点一下，送上生日祝福卡片</p>'
      + '<div class="gcatch"></div>'
      + '<div class="endc"><div class="cardp"><p></p></div></div>'
      + '</div>';

    this.frame = el.firstChild;
    this.peek = this.frame.querySelector('.peek');
    this.loading = this.frame.querySelector('.loading');
    this.wsp = this.frame.querySelector('.wsp');
    this.ttl = this.frame.querySelector('.ttl2');
    this.endc = this.frame.querySelector('.endc');
    this.endp = this.endc.querySelector('p');
    this.ghint = this.frame.querySelector('.ghint');
    this.gcatch = this.frame.querySelector('.gcatch');

    this.gcatch.addEventListener('click', () => {
      me.gcatch.classList.remove('on');
      me.ghint.classList.remove('on');
      me.endc.classList.add('on');
    });

    this.peek.addEventListener('click', () => {
      if (me.i < me.list.length - 1) me.go(me.i + 1);
      else me.go(me.i);
    });

    window.addEventListener('message', e => {
      if (!me.live || !e.data || e.source !== me.live.contentWindow ||
          (me.quickPreview && me.loading.classList.contains('is-active'))) return;
      if (e.data.segdone) {
        const last = me.i === me.list.length - 1;
        if (!last) {
          me.peek.innerHTML = '';
          me.peek.textContent = me.list[me.i + 1].en || '下一关';
          me.peek.insertAdjacentHTML('beforeend', '<b>→</b>');
          me.peek.classList.add('on');
          me.prep(me.i + 1, me.run);
        } else {
          const st = me.getState();
          const cardText = clean(st && st.card).trim();
          if (cardText) {
            me.endp.textContent = cardText;
            me.ghint.classList.add('on');
            me.gcatch.classList.add('on');
          }
        }
        if (me.onDone) me.onDone(last, me.list[me.i]);
      }
      if (e.data.wallFull) showWall(e.data.wallFull);
      if (e.data.wsp) {
        me.wsp.textContent = e.data.wsp;
        me.wsp.className = 'wsp on' + (me.list[me.i] && me.list[me.i].wp ? ' ' + me.list[me.i].wp : '');
        clearTimeout(me.wt);
        me.wt = setTimeout(() => me.wsp.classList.remove('on'), 5000);
      }
    });
  }

  Player.prototype.quiet = function () {
    this.peek.classList.remove('on');
    this.wsp.classList.remove('on');
    this.ttl.classList.remove('on');
    this.endc.classList.remove('on');
    this.ghint.classList.remove('on');
    this.gcatch.classList.remove('on');
    clearTimeout(this.t1);
    clearTimeout(this.t2);
    clearTimeout(this.wt);
  };

  Player.prototype.cancelPending = function () {
    if (!this.pendingFrame) return;
    this.pendingFrame.cancel();
    this.pendingFrame.frame.remove();
    this.pendingFrame = null;
  };

  Player.prototype.stop = function () {
    this.run++;
    this.cancelPending();
    this.loading.classList.remove('is-active');
    this.quiet();
    if (this.pre) {
      this.pre.f.remove();
      this.pre = null;
    }
    if (this.live) {
      this.live.remove();
      this.live = null;
    }
  };

  Player.prototype.play = function (list, i) {
    this.list = list || [];
    this.go(i || 0);
  };

  Player.prototype.update = async function (seg) {
    if (this.list[this.i]?.id !== seg.id) {
      this.play([seg], 0);
      return;
    }
    const run = this.run;
    const revision = ++this.previewUpdate;
    const html = await pageFor(seg, this.getState(), this.getMediaRec, false).catch(() => null);
    const loaded = (this.pendingFrame?.frame || this.live)?.srcdoc;
    if (html && run === this.run && revision === this.previewUpdate && html !== loaded) this.go(this.i, html);
  };

  Player.prototype.jumpToSegId = function (segId) {
    const idx = this.list.findIndex(s => s.id === segId);
    if (idx >= 0) this.go(idx);
  };

  Player.prototype.mk = function (seg) {
    const me = this;
    const f = document.createElement('iframe');
    f.title = seg.name;
    f.style.opacity = '0';
    f.style.pointerEvents = 'none';
    f.setAttribute('allow', 'autoplay; fullscreen');
    f.addEventListener('load', () => {
      if (me.onHookWindow) me.onHookWindow(f.contentWindow);
    });
    return f;
  };

  Player.prototype.show = function (f, seg) {
    const me = this;
    const old = this.live;
    this.live = f;
    if (this.quickPreview && this.onHookWindow) this.onHookWindow(f.contentWindow);
    this.loading.classList.remove('is-active');
    f.style.pointerEvents = '';
    f.style.zIndex = '';
    f.style.opacity = '1';
    this.tries = 0;
    try {
      f.contentWindow.postMessage({ show: 1 }, '*');
    } catch {
      // ignore
    }
    if (old && old !== f) old.remove();
    if (seg.h) {
      me.ttl.textContent = seg.h;
      me.t1 = setTimeout(() => {
        me.ttl.classList.add('on');
        me.t2 = setTimeout(() => me.ttl.classList.remove('on'), 4200);
      }, 250);
    }
    if (me.onSceneShown) me.onSceneShown(seg);
  };

  Player.prototype.prep = function (i, run) {
    const me = this;
    const seg = this.list[i];
    const list = this.list;
    if (!seg) return;
    if (COARSE) {
      // On mobile, skip allocating a second heavy iframe, but prefetch the next chapter template & cities JSON
      setTimeout(() => {
        if (run !== me.run) return;
        const st = me.getState();
        const nextFile = seg.id === 'trip' && st && st.tripMap === 'rail' ? 's_rail.html' : seg.file;
        tpl(nextFile).catch(() => {});
        if (seg.id === 'trip') loadCities().catch(() => {});
      }, 450);
      return;
    }
    setTimeout(() => {
      if (run !== me.run || me.pre) return;
      pageFor(seg, me.getState(), me.getMediaRec, true).then(html => {
        if (run !== me.run) return;
        const f = me.mk(seg);
        const rec = { i, list, f, ready: false };
        f.style.pointerEvents = 'none';
        f.style.zIndex = '1';
        me.pre = rec;
        whenReady(f, () => {
          rec.ready = true;
          if (rec.go) rec.go();
        });
        f.srcdoc = html;
        me.frame.insertBefore(f, me.peek);
      }).catch(() => {});
    }, 700);
  };

  Player.prototype.go = function (i, preparedPage) {
    const me = this;
    const seg = this.list[i];
    const run = ++this.run;
    if (!seg) return;
    this.i = i;
    if (this.quickPreview) {
      this.cancelPending();
      this.loading.classList.add('is-active');
      if (this.live) this.live.style.pointerEvents = 'none';
    }
    this.quiet();
    if (this.onStepChange) this.onStepChange(seg, i, this.list);
    const pre = this.pre;
    this.pre = null;
    if (pre && pre.i === i && pre.list === this.list && pre.f.isConnected) {
      if (pre.ready) this.show(pre.f, seg);
      else pre.go = () => { if (run === me.run) me.show(pre.f, seg); };
      return;
    }
    if (pre) pre.f.remove();
    (preparedPage ? Promise.resolve(preparedPage) : pageFor(seg, this.getState(), this.getMediaRec, false)).then(html => {
      if (run !== me.run) return;
      const f = me.mk(seg);
      const showScene = () => {
        if (run !== me.run) {
          f.remove();
          return;
        }
        me.pendingFrame = null;
        me.show(f, seg);
      };
      if (me.quickPreview) me.pendingFrame = { frame:f, cancel:whenInteractive(f, showScene) };
      else whenReady(f, showScene);
      f.srcdoc = html;
      me.frame.insertBefore(f, me.peek);
    }).catch(() => {
      if (run !== me.run) return;
      me.tries = (me.tries || 0) + 1;
      if (!me.quickPreview && me.tries <= 2) {
        setTimeout(() => { if (run === me.run) me.go(i); }, 2000);
      } else {
        me.tries = 0;
        me.loading.classList.remove('is-active');
        if (me.live) me.live.style.pointerEvents = '';
        if (me.onError) me.onError('这一关没加载出来，点「重播这一关」再试一次');
      }
    });
  };

  root.LetterPlayer = {
    SEGS,
    DEF,
    clean,
    loadImage,
    canvas,
    fetchRetry,
    loadCities,
    warmScene,
    geoFind,
    proj,
    hav,
    wallCfg,
    tripCfg,
    cfgFor,
    pageFor,
    showWall,
    setupAudioBoostAndUnlock,
    acUnlock,
    createBgmController,
    Player
  };
})(window);
