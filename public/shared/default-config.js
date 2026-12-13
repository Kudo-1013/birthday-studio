(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BIRTHDAY_SCHEMA = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const THEME_PRESETS = {
    'rose-cream': {
      id: 'rose-cream',
      name: '奶油玫瑰（原版经典）',
      desc: '温润奶油纸配微醺干枯玫瑰红，温柔耐看',
      swatches: ['#faf4eb', '#9d4f62', '#efdae0', '#d3a454'],
      vars: {
        '--paper': '#faf4eb',
        '--ink': '#473c38',
        '--muted': '#887871',
        '--rose': '#9d4f62',
        '--pink': '#edd0d5',
        '--mint': '#ccdbcf',
        '--gold': '#d3a454',
        '--line': '#d9c9bc',
        '--balloon-bg': '#efdae0',
        '--gift-bg': '#f1e9db',
        '--finale-bg': '#343640',
        '--finale-glow': '#73505d66'
      }
    },
    'peach-butter': {
      id: 'peach-butter',
      name: '蜜桃奶霜',
      desc: '暖橘蜜桃与香草奶油，自带阳光甜度',
      swatches: ['#fdf6ef', '#c46352', '#f7e1d7', '#e0a958'],
      vars: {
        '--paper': '#fdf6ef',
        '--ink': '#4a3832',
        '--muted': '#8c7369',
        '--rose': '#c46352',
        '--pink': '#f6d5c8',
        '--mint': '#d6e2ce',
        '--gold': '#e0a958',
        '--line': '#e3cfc2',
        '--balloon-bg': '#f7e1d7',
        '--gift-bg': '#f5ebd9',
        '--finale-bg': '#3b2d2c',
        '--finale-glow': '#a65a4a66'
      }
    },
    'sage-letter': {
      id: 'sage-letter',
      name: '海盐薄荷手账',
      desc: '清透鼠尾草绿与亚麻纸白，清甜森系',
      swatches: ['#f6f8f4', '#4d7a69', '#dfece5', '#caa45e'],
      vars: {
        '--paper': '#f6f8f4',
        '--ink': '#34413c',
        '--muted': '#6f7f78',
        '--rose': '#4d7a69',
        '--pink': '#d6e6de',
        '--mint': '#bdd7c9',
        '--gold': '#caa45e',
        '--line': '#cbd7cf',
        '--balloon-bg': '#e2eee8',
        '--gift-bg': '#edf1e5',
        '--finale-bg': '#263532',
        '--finale-glow': '#4d7a6966'
      }
    },
    'lilac-dusk': {
      id: 'lilac-dusk',
      name: '暮色丁香',
      desc: '淡紫鸢尾与香槟米白，微光浪漫氛围',
      swatches: ['#f9f5fb', '#7a5686', '#eae0f0', '#d1a367'],
      vars: {
        '--paper': '#f9f5fb',
        '--ink': '#3e3545',
        '--muted': '#7d7087',
        '--rose': '#7a5686',
        '--pink': '#e4d4ec',
        '--mint': '#d5e0da',
        '--gold': '#d1a367',
        '--line': '#d8cce0',
        '--balloon-bg': '#ece2f2',
        '--gift-bg': '#f2ecf5',
        '--finale-bg': '#2e273b',
        '--finale-glow': '#7a568677'
      }
    }
  };

  const PALETTE = {
    '--paper': '底纸', '--rose': '主题色', '--ink': '正文', '--muted': '辅助文字',
    '--pink': '气球主色', '--mint': '礼盒与气球', '--gold': '缎带与点缀', '--line': '分隔线',
    '--balloon-bg': '祝福背景', '--film-bg': '胶卷底纸', '--gift-bg': '礼盒背景',
    '--finale-bg': '烟花夜空', '--finale-glow': '烟花微光'
  };
  const nightThemes = [
    ['midnight', '午夜星河', '深蓝天幕，点缀冰蓝星光', '#111b32 #a8d5ff #f0f5ff #b3c2df #9faff3 #82c9cd #ffd68a #394a6e #202e4b #172540 #1a2a46 #080f20 #567ec9'],
    ['pine', '松林夜雨', '墨绿底纸配浅薄荷与黄铜金', '#102724 #a0e1ca #edf8ee #b3cfc4 #c1b4df #82beac #e9c17c #395c53 #1b3733 #17312d #213b35 #071816 #38967c'],
    ['plum', '黑莓月光', '深紫莓果，映着淡粉月光', '#261a31 #f1badd #fdf2ff #d0bcd8 #da9cc7 #9ebfcd #f1cc9a #5b425e #382441 #2e1f38 #3c293e #180e23 #a15aaa'],
    ['graphite', '曜石银灰', '炭黑与雾银，留一抹冷白', '#191b20 #d1dbec #f1f3f7 #bdc4d1 #b6bed2 #95aeb4 #d9c7ac #434956 #292d35 #24272e #2c3039 #0c0d12 #75819b']
  ];
  for (const [id, name, desc, values] of nightThemes) {
    const colors = values.split(' ');
    THEME_PRESETS[id] = { id, name, desc, swatches: [colors[0], colors[1], colors[5], colors[6]],
      vars: Object.fromEntries(Object.keys(PALETTE).map((key, i) => [key, colors[i]])) };
  }

  function paletteFor(theme, overrides) {
    const base = THEME_PRESETS[theme].vars;
    const colors = {};
    for (const key of Object.keys(PALETTE)) {
      const value = overrides?.[key];
      colors[key] = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
        ? value : (base[key] || '#f6eadf').slice(0, 7);
    }
    return colors;
  }

  function luminance(hex) {
    const [r,g,b] = hex.slice(1).match(/../g).map(v => {
      const c = parseInt(v, 16) / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    });
    return .2126*r + .7152*g + .0722*b;
  }

  function readableColor(bg, preferred) {
    const a = luminance(bg) + .05;
    const b = luminance(preferred) + .05;
    if (Math.max(a,b) / Math.min(a,b) >= 4.5) return preferred;
    return a > .229 ? '#111111' : '#ffffff';
  }

  function uploadedImage(value) {
    return typeof value === 'string' && /^\/uploads\/[\w-]+\/[\w-]+\.(?:jpe?g|webp|png|gif|avif)$/i.test(value) ? value : '';
  }

  const BGM_PRESETS = [
    { id: 'only-one', label: 'Only One · BoA', mode: 'only-one', src: '/bgm-only-one.mp3' },
    {
      id: 'chime',
      label: '原版内置轻柔旋律（零加载合成音）',
      mode: 'chime',
      src: ''
    }
  ];

  const WISH_INSPIRATIONS = [
    '愿你永远被偏爱，也永远有随时出发的自由。',
    '新的一岁，烦恼自动清零，好运加倍派送！',
    '愿你的每一个奇思妙想，都能找到发光的落脚点。',
    '快乐加倍券：今天的所有小愿望，都由我来兜底。',
    '祝你吃嘛嘛香，睡得安稳，钱包一直鼓鼓的！',
    '愿你拥有风平浪静的底气，也有奔赴热爱的勇气。',
    '隐藏彩蛋：你比你自己以为的还要闪闪发光。',
    '愿往后的四季流转，我们依然在彼此的置顶聊天里。'
  ];

  // Canonical defaults strictly aligned with birthday-store-demo/config.js & index.html
  const DEFAULT_PARTY_CONFIG = {
    theme: 'rose-cream',
    pageTitle: '生日派对 · 专属定制页',
    welcomeTitle: 'Happy Birthday',
    recipient: '',
    lockRecipient: false,
    namePlaceholder: '请输入姓名',
    startButtonText: '开始派对',
    sender: '[你的署名]',

    musicEnabled: true,
    musicMode: BGM_PRESETS[0].mode,
    musicSrc: BGM_PRESETS[0].src,
    musicTitle: BGM_PRESETS[0].label,
    musicVolume: 0.3,

    showCakeSection: true,
    cakeEyebrow: '01 / MAKE A WISH',
    cakeHeading: '先闭上眼睛，\n许一个愿。',
    cakeSubtext: '这一次，愿望可以许得再大一点。',
    cakeCaptionBefore: 'A WISH JUST FOR YOU',
    cakeCaptionAfter: 'MAY YOUR WISH COME TRUE',
    cakeMessageBefore: '今天，愿所有美好都向你靠近。',
    cakeMessageAfter: '以后，每个生日我都陪你过',

    showBalloonSection: true,
    balloonCount: 12,
    balloonEyebrow: '02 / LITTLE GOOD WISHES',
    balloonHeading: '把祝福，轻轻戳开。',
    balloonSubtext: '每颗气球都藏着一句话。\n偷偷告诉你，有两颗，还偷偷藏了彩蛋。',
    balloonDoneText: '12份祝福，全部送达。愿你的新一岁，被温柔包围。',
    wishes: [
      { text: '愿你所盼的事，都慢慢有了好消息。', secret: false },
      { text: '愿你有热爱的事，也有认真热爱你的人。', secret: false },
      { text: '快乐加倍券：今天的烦恼，统统休假！', secret: true },
      { text: '愿你有勇气出发，也有底气慢下来。', secret: false },
      { text: '愿你的每一天，都有值得开心的小瞬间。', secret: false },
      { text: '愿你走过阴雨，也总能遇见晴天。', secret: false },
      { text: '愿你做自己喜欢的事，成为自己喜欢的人。', secret: false },
      { text: '愿你吃得开心，睡得安稳，常常被惦记。', secret: false },
      { text: '隐藏祝福：今天可以理直气壮地做个小朋友！', secret: true },
      { text: '愿你一直拥有好奇心，遇见更多有趣的风景。', secret: false },
      { text: '愿你朝朝如愿，岁岁平安。', secret: false },
      { text: '祝你生日快乐，也祝你在生日以外的每一天快乐。', secret: false }
    ],

    showFilmSection: true,
    filmTitle: '这一卷，是我们的日常。',
    filmSoundDefault: true,
    // Empty by default -> renders 6 clean SVG empty photo frames like birthday-store-demo
    filmPhotos: [],

    showGiftSection: true,
    showGiftPhoto: false,
    giftPhoto: '',
    giftArrival: '叮咚--你的礼物送到啦',
    giftPickupNote: '你的礼物在快递驿站等你，快去拿吧',
    giftDialogTitle: '取件码',
    pickupCode: '',

    showLetterSection: true,
    letterEyebrow: '04 / WORDS FROM THE HEART',
    letterHeading: '有些话，想认真写给你。',
    letterSubtext: '把日常里来不及说的，都放进这一封信。',
    letterSalutation: '亲爱的 {name}：',
    letterMode: 'text',
    letterImage: '',
    letter: [
      '生日快乐！',
      '想把今天的这份祝福，认真送给你。很开心，能陪你迎来新的一岁。',
      '新的一岁，愿你有奔赴热爱的勇气，也有停下来休息的自由。愿你期待的事慢慢实现，平常的日子也有值得开心的小瞬间。',
      '谢谢你出现在我的生活里，留下那些值得珍藏的时刻。往后的日子，希望我们还会一起分享很多好消息。',
      '今天就把烦恼放一放，好好吃蛋糕，认真许愿，尽情做自己。',
      '愿你平安、自在、常常快乐。生日快乐，愿快乐不止今天。'
    ],

    showFireworks: true,
    showBirthdayCard: true,
    finaleEyebrow: '05 / LET THE GOOD TIMES GLOW',
    finaleSubtext: '愿快乐不止今天，\n愿往后的每一岁，都有热爱与陪伴。',
    finaleSecretTitle: '还有一句悄悄话',
    finaleSecretText: '烟花会落下，但今天收到的爱，可以陪你走很远。',
    cardWishLine1: '愿快乐不止今天。',
    cardWishLine2: '愿每一岁，都有热爱与陪伴。',
    footerLeft: 'MADE WITH A LITTLE EXTRA LOVE.',
    footerCenter: '愿你每一岁，都自在。',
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

  const LETTER_MAX_PARAGRAPHS = 80;
  const LETTER_MAX_PARAGRAPH_CHARS = 5000;
  const LETTER_MAX_TOTAL_CHARS = 10000;

  function safeStr(val, fallback, maxLen) {
    if (typeof val !== 'string') return fallback;
    return val.slice(0, maxLen || 500);
  }

  function safeUrl(val) {
    if (typeof val !== 'string') return '';
    const v = val.trim().slice(0, 2000);
    if (!v) return '';
    if (v.startsWith('/') || v.startsWith('https://') || v.startsWith('http://') || v.startsWith('assets/') || v.startsWith('data:image/')) {
      return v;
    }
    return '';
  }

  function safeAudioUrl(val) {
    if (typeof val !== 'string') return '';
    const v = val.trim().slice(0, 2000);
    if (!v) return '';
    if (v.startsWith('/') || v.startsWith('https://') || v.startsWith('http://') || v.startsWith('assets/')) {
      return v;
    }
    return '';
  }

  const OPTIONAL_SECTIONS = {
    cake: 'showCakeSection',
    balloons: 'showBalloonSection',
    memories: 'showFilmSection',
    gifts: 'showGiftSection',
    letter: 'showLetterSection'
  };
  const CHAPTERS = { balloons:'气球祝福', memories:'胶卷照片', gifts:'礼盒取件码', letter:'专属来信' };
  function chapterOrder(list) {
    const keys = Object.keys(CHAPTERS);
    return [...new Set([...(Array.isArray(list) ? list.filter(id => keys.includes(id)) : []), ...keys])];
  }
  function inRange(v, min, max, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  }
  function photoCrop(photo) {
    return { x:inRange(photo?.x,0,100,50), y:inRange(photo?.y,0,100,50), zoom:inRange(photo?.zoom,1,3,1) };
  }
  function positionPhoto(image, photo) {
    const {x,y,zoom} = photoCrop(photo);
    image.style.objectPosition = image.style.transformOrigin = x + '% ' + y + '%';
    image.style.transform = 'scale(' + zoom + ')';
  }
  function musicClip(config, duration) {
    const length = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
    const start = inRange(config.musicStart,0,86400,0);
    const end = inRange(config.musicEnd,0,86400,0);
    return {start:start < length ? start : 0, end:end > start ? Math.min(end,length) : length};
  }
  function bindClip(audio, getConfig) {
    function seekStart() {
      const {start,end} = musicClip(getConfig(), audio.duration);
      if (audio.currentTime < start || audio.currentTime >= end) audio.currentTime = start;
    }
    audio.addEventListener('loadedmetadata', seekStart);
    audio.addEventListener('play', seekStart);
    audio.addEventListener('timeupdate', () => {
      if (audio.paused) return;
      const {start,end} = musicClip(getConfig(), audio.duration);
      if (audio.currentTime >= end || audio.currentTime + .15 < start) audio.currentTime = start;
    });
    return seekStart;
  }

  const BALLOON_COUNTS = [6, 9, 12];

  function balloonCopy(config) {
    const total = config.balloonCount;
    const secrets = config.wishes.slice(0, total).filter(w => w.secret).length;
    const hint = secrets ? `\n其中有 ${secrets} 颗藏着小彩蛋。` : '';
    return {
      balloonSubtext: config.balloonSubtext === DEFAULT_PARTY_CONFIG.balloonSubtext
        ? '每颗气球都藏着一句话。' + hint : config.balloonSubtext,
      balloonDoneText: config.balloonDoneText === DEFAULT_PARTY_CONFIG.balloonDoneText
        ? `${total}份祝福，全部送达。愿你的新一岁，被温柔包围。` : config.balloonDoneText
    };
  }

  function normalizePartyConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const d = DEFAULT_PARTY_CONFIG;

    const theme = typeof src.theme === 'string' && Object.hasOwn(THEME_PRESETS, src.theme) ? src.theme : d.theme;

    let wishes = d.wishes.map(w => ({ ...w }));
    if (Array.isArray(src.wishes) && src.wishes.length > 0) {
      wishes = src.wishes.slice(0, 24).map((item, idx) => {
        if (typeof item === 'string') {
          return { text: safeStr(item, '愿你生日快乐，天天开心。', 240), secret: idx === 2 || idx === 8 };
        }
        return {
          text: safeStr(item && item.text, '愿你生日快乐，天天开心。', 240),
          secret: Boolean(item && item.secret)
        };
      });
    }

    // Older drafts used the length of the editable list as the visible count.
    const balloonCount = BALLOON_COUNTS.includes(src.balloonCount) ? src.balloonCount : wishes.length;
    while (wishes.length < balloonCount) wishes.push({ ...d.wishes[wishes.length] });

    let filmPhotos = [];
    if (Array.isArray(src.filmPhotos)) {
      filmPhotos = src.filmPhotos.slice(0, 16).map(item => ({
        src: safeUrl(item && item.src),
        ...photoCrop(item),
        caption: safeStr(item && item.caption, '', 160)
      }));
    }

    let letter = d.letter.slice();
    if (Array.isArray(src.letter)) {
      let remainingTotal = LETTER_MAX_TOTAL_CHARS;
      letter = [];
      for (const line of src.letter.slice(0, LETTER_MAX_PARAGRAPHS)) {
        if (remainingTotal <= 0) break;
        const limit = Math.min(LETTER_MAX_PARAGRAPH_CHARS, remainingTotal);
        const cleaned = safeStr(String(line || ''), '', limit);
        letter.push(cleaned);
        remainingTotal -= cleaned.length;
      }
    }

    const rawMusicSrc = safeAudioUrl(src.musicSrc);
    // Respect saved choices, including legacy uploads without a mode.
    const custom = src.musicMode === 'custom' || (!src.musicMode && rawMusicSrc);
    const preset = BGM_PRESETS.find(p => p.mode === src.musicMode) || BGM_PRESETS[0];
    const musicMode = custom ? 'custom' : preset.mode;
    const musicSrc = custom ? rawMusicSrc : preset.src;

    const rawVol = Number(src.musicVolume);
    const musicVolume = Number.isFinite(rawVol) ? Math.min(1, Math.max(0.05, rawVol)) : d.musicVolume;

    const rawCode = typeof src.pickupCode === 'string'
      ? src.pickupCode
      : typeof src.trackingNumber === 'string'
      ? src.trackingNumber
      : d.pickupCode;

    return {
      theme,
      chapterOrder: chapterOrder(src.chapterOrder),
      voiceSrc: typeof src.voiceSrc === 'string' && /^\/uploads\/[\w-]+\/[\w-]+\.(mp3|wav|ogg|m4a|webm|aac)$/i.test(src.voiceSrc) ? src.voiceSrc : '',
      customTheme: src.customTheme === true,
      customColors: src.customColors || src.customTheme ? paletteFor(theme, src.customColors) : null,
      pageTitle: safeStr(src.pageTitle, d.pageTitle, 60) || d.pageTitle,
      welcomeTitle: safeStr(src.welcomeTitle, d.welcomeTitle, 40) || d.welcomeTitle,
      recipient: safeStr(src.recipient, d.recipient, 20),
      lockRecipient: Boolean(src.lockRecipient),
      namePlaceholder: safeStr(src.namePlaceholder, d.namePlaceholder, 30) || d.namePlaceholder,
      startButtonText: safeStr(src.startButtonText, d.startButtonText, 24) || d.startButtonText,
      sender: safeStr(src.sender, d.sender, 40),

      musicEnabled: src.musicEnabled !== false,
      musicMode,
      musicSrc,
      musicTitle: custom ? safeStr(src.musicTitle, '自定义音乐', 80) : preset.label,
      musicVolume,
      musicStart: inRange(src.musicStart,0,86400,0),
      musicEnd: src.musicEnd > (src.musicStart || 0) ? inRange(src.musicEnd,0,86400,0) : 0,

      showCakeSection: src.showCakeSection !== false,
      cakeEyebrow: safeStr(src.cakeEyebrow, d.cakeEyebrow, 50),
      cakeHeading: safeStr(src.cakeHeading, d.cakeHeading, 80) || d.cakeHeading,
      cakeSubtext: safeStr(src.cakeSubtext, d.cakeSubtext, 120),
      cakeCaptionBefore: safeStr(src.cakeCaptionBefore, d.cakeCaptionBefore, 60),
      cakeCaptionAfter: safeStr(src.cakeCaptionAfter, d.cakeCaptionAfter, 60),
      cakeMessageBefore: safeStr(src.cakeMessageBefore, d.cakeMessageBefore, 100),
      cakeMessageAfter: safeStr(src.cakeMessageAfter, d.cakeMessageAfter, 100),

      showBalloonSection: src.showBalloonSection !== false,
      balloonCount,
      balloonEyebrow: safeStr(src.balloonEyebrow, d.balloonEyebrow, 50),
      balloonHeading: safeStr(src.balloonHeading, d.balloonHeading, 60) || d.balloonHeading,
      balloonSubtext: safeStr(src.balloonSubtext, d.balloonSubtext, 160),
      balloonDoneText: safeStr(src.balloonDoneText, d.balloonDoneText, 120),
      wishes,

      showFilmSection: src.showFilmSection !== false,
      filmTitle: safeStr(src.filmTitle, d.filmTitle, 60) || d.filmTitle,
      filmSoundDefault: src.filmSoundDefault !== undefined ? Boolean(src.filmSoundDefault) : d.filmSoundDefault,
      filmPhotos,

      showGiftSection: src.showGiftSection !== undefined ? Boolean(src.showGiftSection) : d.showGiftSection,
      showGiftPhoto: src.showGiftPhoto === true,
      giftPhoto: uploadedImage(src.giftPhoto),
      giftArrival: safeStr(src.giftArrival, d.giftArrival, 80),
      giftPickupNote: safeStr(src.giftPickupNote, d.giftPickupNote, 120),
      giftDialogTitle: safeStr(src.giftDialogTitle, d.giftDialogTitle, 40) || d.giftDialogTitle,
      pickupCode: safeStr(rawCode, d.pickupCode, 300),

      showLetterSection: src.showLetterSection !== false,
      letterEyebrow: safeStr(src.letterEyebrow, d.letterEyebrow, 50),
      letterHeading: safeStr(src.letterHeading, d.letterHeading, 60) || d.letterHeading,
      letterSubtext: safeStr(src.letterSubtext, d.letterSubtext, 120),
      letterSalutation: safeStr(src.letterSalutation, d.letterSalutation, 40),
      letterMode: src.letterMode === 'image' ? 'image' : 'text',
      letterImage: safeUrl(src.letterImage),
      letter,

      showFireworks: src.showFireworks !== false,
      showBirthdayCard: src.showBirthdayCard !== false,
      finaleEyebrow: safeStr(src.finaleEyebrow, d.finaleEyebrow, 50),
      finaleSubtext: safeStr(src.finaleSubtext, d.finaleSubtext, 160),
      finaleSecretTitle: safeStr(src.finaleSecretTitle, d.finaleSecretTitle, 60),
      finaleSecretText: safeStr(src.finaleSecretText, d.finaleSecretText, 240),
      cardWishLine1: safeStr(src.cardWishLine1, d.cardWishLine1, 60),
      cardWishLine2: safeStr(src.cardWishLine2, d.cardWishLine2, 60),
      footerLeft: safeStr(src.footerLeft, d.footerLeft, 80),
      footerCenter: safeStr(src.footerCenter, d.footerCenter, 80),
      access: normalizeAccessConfig(src.access)
    };
  }

  function normalizeAccessConfig(raw) {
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
      lockTitle: safeStr(a.lockTitle, '', 60).trim(),
      lockHint: safeStr(a.lockHint, '', 160).trim(),
      passcodeEnabled,
      passcode: passcodeEnabled ? passcode : '',
      passcodeHint: safeStr(a.passcodeHint, '', 80).trim(),
      replyEnabled: a.replyEnabled !== false,
      replyPrompt: safeStr(a.replyPrompt, '', 120).trim()
    };
  }

  return {
    THEME_PRESETS,
    PALETTE, paletteFor, readableColor, uploadedImage,
    BGM_PRESETS,
    WISH_INSPIRATIONS,
    OPTIONAL_SECTIONS,
    CHAPTERS, chapterOrder, photoCrop, positionPhoto, musicClip, bindClip,
    BALLOON_COUNTS,
    balloonCopy,
    DEFAULT_PARTY_CONFIG,
    LETTER_MAX_PARAGRAPHS,
    LETTER_MAX_PARAGRAPH_CHARS,
    LETTER_MAX_TOTAL_CHARS,
    normalizePartyConfig
  };
});
