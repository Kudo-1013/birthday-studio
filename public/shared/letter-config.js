(function (root, factory) {
  const mod = factory(typeof module === 'object' && module.exports ? require('./default-config') : root.BIRTHDAY_SCHEMA);
  if (typeof module === 'object' && module.exports) {
    module.exports = mod;
  }
  if (root) {
    root.LetterConfig = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (palette) {
  'use strict';

  const SEGS = [
    { id: 'open', name: '拆礼物 · 许愿', file: 's_open.html', opt: true },
    { id: 'pola', name: '拍立得 · 插蛋糕', file: 's_ideas.html', opt: true, tab: 'combo', h: '今天的寿星。', en: '给寿星拍一张', wp: 'bl' },
    { id: 'film', name: '拉胶卷', file: 's_film.html', opt: true, en: '拉开我们的胶卷' },
    { id: 'trip', name: '旅行地图', file: 's_trip.html', opt: true, en: '下一卷，去更远的地方拍' },
    { id: 'wish', name: '刮刮乐', file: 's_luck.html', tab: 'ticket', opt: true, h: '刮开三份好运。', en: '给新的一岁刮个好运' },
    { id: 'coupon', name: '老虎机抽券', file: 's_luck.html', tab: 'coupon', opt: true, h: '寿星专属券，拉一下就有。', en: '领几张寿星专属券' },
    { id: 'kids', name: '我们的合影', file: 's_ideas.html', tab: 'kids', opt: true, h: '一个你，一个我。', en: '再翻翻，我们的合影' },
    { id: 'cake', name: '拼贴蛋糕', file: 's_cake.html', opt: true, en: '最后，给你拼一个蛋糕' },
    { id: 'gift', name: '礼物到了', file: 's_ideas.html', tab: 'arrive', opt: true, en: '叮咚——有人按门铃' }
  ];

  const DEF = {
    wish: ['财运滚滚来', '越来越好看', '身材越来越好'],
    coupons: ['专业按摩券', '免吵架券', '空白万能券'],
    trip: ['悉尼', '孟买', '开普敦', '开罗', '巴黎', '纽约', '里约', '洛杉矶'],
    strips: [
      ['purple', '第 1 条 · 最底层（建议 40–70 字）', 80, '这一年辛苦啦。往后的每一个生日，我都想陪你一起过：一起吃蛋糕、一起许愿，一起把日子过成我们喜欢的样子。'],
      ['red', '第 2 条（建议 20–40 字）', 46, '如果偶尔累了，就停下来歇一歇，不用一直那么厉害，我一直都在。'],
      ['yellow', '第 3 条 · 左边斜的（建议 8–14 字）', 18, '新的一岁，想要的都会来。'],
      ['pinkd', '第 4 条 · 右边斜的（建议 4–10 字）', 12, '有你真好～'],
      ['green', '第 5 条（建议 10–24 字）', 28, '今天你最大，想吃什么都可以～'],
      ['pink', '第 6 条 · 最顶层（建议 2–7 字）', 9, '生日快乐呀！']
    ]
  };

  const DEFT = {
    world: ['悉尼', '开普敦', '巴黎', '纽约', '东京', '里约', '开罗', '温哥华'],
    china: ['北京', '成都', '厦门', '三亚', '西安', '哈尔滨', '拉萨', '大理'],
    rail: ['成都', '东京', '大理', '厦门']
  };

  const FALL = {
    world: [[151.2, -33.9], [18.4, -33.9], [2.35, 48.86], [-74, 40.7], [139.7, 35.7], [-43.2, -22.9], [31.2, 30.04], [-123.1, 49.3]],
    china: [[116.4, 39.9], [104.07, 30.67], [118.08, 24.48], [109.51, 18.25], [108.94, 34.34], [126.64, 45.76], [91.11, 29.65], [100.23, 25.6]]
  };

  const TRIPMAX = { world: 8, china: 8, rail: 4 };

  const UPLOAD_URL_RE = /^\/uploads\/[a-z0-9_-]{4,40}\/[a-zA-Z0-9._-]{4,100}$/;

  const ALLOWED_MEDIA_KEYS = new Set(['cover', 'pola', 'kidL', 'kidR', 'gift']);
  for (let i = 0; i < 10; i++) ALLOWED_MEDIA_KEYS.add(`film${i}`);
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 3; j++) {
      ALLOWED_MEDIA_KEYS.add(`trip${i}_${j}`);
    }
  }

  function normalizeSegmentSwitches(rawOn = {}) {
    const on = {};
    for (const seg of SEGS) {
      if (seg.opt) on[seg.id] = rawOn[seg.id] !== false;
    }
    return on;
  }

  const MOVABLE = SEGS.slice(1).map(seg => seg.id);
  function chapterOrder(order) {
    const selected = Array.isArray(order) ? order.filter(id => MOVABLE.includes(id)) : [];
    return [...new Set([...selected, ...MOVABLE])];
  }
  function orderedScenes(config) {
    return [SEGS[0], ...chapterOrder(config?.chapterOrder).map(id => SEGS.find(seg => seg.id === id))];
  }
  const GREETING = { id: 'greeting', name: '生日祝福', file: 's_greeting.html' };
  function sceneEnabled(seg, config) {
    return !seg?.opt || config?.on?.[seg.id] !== false;
  }
  function playbackScenes(config) {
    const active = orderedScenes(config).filter(seg => sceneEnabled(seg, config));
    return active.length ? active : [GREETING];
  }
  function sceneColors(config) {
    if (!config?.theme || config.theme === 'original') return null;
    return palette.paletteFor(config.theme, config.customColors);
  }

  function createDefaultLetterConfig() {
    return {
      age: 21,
      theme: 'original', customColors: null,
      chapterOrder: chapterOrder(),
      voiceSrc: '',
      musicEnabled: true,
      showBirthdayCard: true,
      on: normalizeSegmentSwitches(),
      film: ['', '', ''],
      tripMap: 'world',
      home: '',
      trip: [
        { city: '', l: '' },
        { city: '', l: '' },
        { city: '', l: '' }
      ],
      bp: { a: '', b: '', f: '' },
      wish: ['', '', ''],
      coupons: ['', '', ''],
      cakeMode: 'default',
      cake: { purple: '', red: '', yellow: '', pinkd: '', green: '', pink: '' },
      door: '',
      card: '',
      media: {},
      bgm: { mode: 'default', url: '', title: '', volume: 0.25 },
      access: {
        unlockAt: '',
        lockTitle: '',
        lockHint: '',
        passcodeEnabled: false,
        passcode: '',
        passcodeHint: '',
        replyEnabled: true,
        replyPrompt: ''
      }
    };
  }

  const DEFAULT_LETTER_CONFIG = createDefaultLetterConfig();

  function cleanText(val, maxLen) {
    if (typeof val !== 'string') return '';
    const cleaned = val
      .replace(/[\x00-\x1f]/g, ' ')
      .split(String.fromCharCode(8232)).join(' ')
      .split(String.fromCharCode(8233)).join(' ');
    return Array.from(cleaned).slice(0, maxLen).join('');
  }

  function normalizeUploadUrl(val) {
    if (typeof val !== 'string') return '';
    const trimmed = val.trim();
    if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) return '';
    return UPLOAD_URL_RE.test(trimmed) ? trimmed : '';
  }

  function normalizeAudioUrl(val) {
    if (typeof val !== 'string') return '';
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > 500 || /[\s\x00-\x1f]/.test(trimmed)) return '';
    if (UPLOAD_URL_RE.test(trimmed) && !trimmed.includes('..') && !trimmed.includes('\\')) {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      // invalid URL
    }
    return '';
  }

  function normalizeBgm(rawBgm) {
    const src = rawBgm && typeof rawBgm === 'object' && !Array.isArray(rawBgm) ? rawBgm : {};
    const mode = src.mode === 'custom' ? 'custom' : 'default';
    const url = normalizeAudioUrl(src.url);
    const title = cleanText(src.title, 80);
    const parsedVol = Number(src.volume);
    const volume = Number.isFinite(parsedVol) ? Math.max(0.1, Math.min(1, Number(parsedVol.toFixed(2)))) : 0.25;
    const seconds = value => Math.min(86400, Math.max(0, Number(value) || 0));
    const musicStart = seconds(src.musicStart);
    const end = seconds(src.musicEnd);
    const bgm = { mode, url, title, volume };
    if (musicStart > 0) bgm.musicStart = musicStart;
    if (end > musicStart) bgm.musicEnd = end;
    return bgm;
  }

  function normalizeEyes(rawEyes) {
    if (!Array.isArray(rawEyes) || rawEyes.length !== 2) return undefined;
    const pts = [];
    for (const pt of rawEyes) {
      if (!Array.isArray(pt) || pt.length !== 2) return undefined;
      const x = Number(pt[0]);
      const y = Number(pt[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
        return undefined;
      }
      pts.push([Number(x.toFixed(4)), Number(y.toFixed(4))]);
    }
    return pts;
  }

  function normalizeMedia(rawMedia) {
    const out = {};
    if (!rawMedia || typeof rawMedia !== 'object' || Array.isArray(rawMedia)) return out;
    for (const key of Object.keys(rawMedia)) {
      if (!ALLOWED_MEDIA_KEYS.has(key)) continue;
      const item = rawMedia[key];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const url = normalizeUploadUrl(item.url);
      if (!url) continue;
      const cleanItem = { url };
      if (item.o === 'l' || item.o === 'p') {
        cleanItem.o = item.o;
      }
      if (key === 'pola') {
        const eo = normalizeEyes(item.eo);
        if (eo) cleanItem.eo = eo;
      }
      out[key] = cleanItem;
    }
    return out;
  }

  function normalizeLetterConfig(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const def = createDefaultLetterConfig();

    const parsedAge = Math.round(Number(src.age));
    const age = Number.isFinite(parsedAge) ? Math.max(1, Math.min(120, parsedAge)) : def.age;

    const rawOn = src.on && typeof src.on === 'object' ? src.on : {};
    const on = normalizeSegmentSwitches(rawOn);

    const rawFilm = Array.isArray(src.film) ? src.film : def.film;
    const film = rawFilm.slice(0, 10).map(item => cleanText(item, 50));
    while (film.length < 3) film.push('');

    const tripMap = ['world', 'china', 'rail'].includes(src.tripMap) ? src.tripMap : 'world';
    const home = cleanText(src.home, 8);

    const rawTrip = Array.isArray(src.trip) ? src.trip : def.trip;
    const trip = rawTrip.slice(0, 8).map(item => {
      const t = item && typeof item === 'object' ? item : {};
      return {
        city: cleanText(t.city, 8),
        l: cleanText(t.l, 50)
      };
    });
    while (trip.length < 2) trip.push({ city: '', l: '' });

    const rawBp = src.bp && typeof src.bp === 'object' ? src.bp : {};
    const bp = {
      a: cleanText(rawBp.a, 6),
      b: cleanText(rawBp.b, 6),
      f: cleanText(rawBp.f, 8)
    };

    const rawWish = Array.isArray(src.wish) ? src.wish : def.wish;
    const wish = [0, 1, 2].map(i => cleanText(rawWish[i], 50));

    const rawCoupons = Array.isArray(src.coupons) ? src.coupons : def.coupons;
    const coupons = [0, 1, 2].map(i => {
      const v = rawCoupons[i];
      if (typeof v === 'string') return cleanText(v, 7);
      if (v && typeof v === 'object' && typeof v.t === 'string') return cleanText(v.t, 7);
      return '';
    });

    const cakeMode = src.cakeMode === 'custom' ? 'custom' : 'default';
    const rawCake = src.cake && typeof src.cake === 'object' ? src.cake : {};
    const cake = {};
    for (const s of DEF.strips) {
      cake[s[0]] = cleanText(rawCake[s[0]], s[2]);
    }

    const door = cleanText(src.door, 6);
    const card = cleanText(src.card, 120);
    const media = normalizeMedia(src.media);
    const bgm = normalizeBgm(src.bgm);
    const access = normalizeAccess(src.access);

    const theme = Object.hasOwn(palette.THEME_PRESETS, src.theme) ? src.theme : 'original';
    return {
      age,
      theme,
      customColors: src.customColors && theme !== 'original' ? palette.paletteFor(theme, src.customColors) : null,
      chapterOrder: chapterOrder(src.chapterOrder),
      musicEnabled: src.musicEnabled !== false,
      showBirthdayCard: src.showBirthdayCard !== false,
      voiceSrc: typeof src.voiceSrc === 'string' && /\.(?:mp3|m4a|aac|wav|ogg|webm)$/i.test(src.voiceSrc)
        ? normalizeUploadUrl(src.voiceSrc) : '',
      on,
      film,
      tripMap,
      home,
      trip,
      bp,
      wish,
      coupons,
      cakeMode,
      cake,
      door,
      card,
      media,
      bgm,
      access
    };
  }

  function normalizeAccess(raw) {
    const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    let unlockAt = '';
    if (typeof a.unlockAt === 'string' && a.unlockAt.trim()) {
      const parsed = new Date(a.unlockAt.trim());
      if (!Number.isNaN(parsed.getTime())) {
        unlockAt = parsed.toISOString();
      }
    }
    const rawCode = typeof a.passcode === 'string' ? a.passcode.trim().replace(/\s+/g, '') : '';
    const passcode = Array.from(rawCode).slice(0, 8).join('');
    const passcodeEnabled = Boolean(a.passcodeEnabled) && passcode.length > 0;
    return {
      unlockAt,
      lockTitle: cleanText(a.lockTitle, 60).trim(),
      lockHint: cleanText(a.lockHint, 160).trim(),
      passcodeEnabled,
      passcode: passcodeEnabled ? passcode : '',
      passcodeHint: cleanText(a.passcodeHint, 80).trim(),
      replyEnabled: a.replyEnabled !== false,
      replyPrompt: cleanText(a.replyPrompt, 120).trim()
    };
  }

  return {
    SEGS,
    chapterOrder,
    orderedScenes,
    sceneEnabled,
    playbackScenes,
    sceneColors,
    DEF,
    TRIP_DEFAULTS: { DEFT, FALL, TRIPMAX },
    DEFAULT_LETTER_CONFIG,
    createDefaultLetterConfig,
    normalizeLetterConfig,
    cleanText
  };
});
