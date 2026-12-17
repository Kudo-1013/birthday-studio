(function (root) {
  'use strict';

  /**
   * 陈美茹 · 24岁专属生日网站配置（单文件配置中心）
   * ------------------------------------------------------------
   * 融合来源：
   * - 主框架：星愿派对（A-BP8A3UXGQW7C9NC8，暮色丁香主题）
   * - 补充互动：岁岁信笺（B-5DE3KM4F34WDRRWV，已去除偏暧昧文案并保留5个指定环节）
   *
   * ★ BGM 已替换为顾客上传的专属 MP3：
   *   当前启用自定义曲目 `/assets/bgm/custom-bgm.mp3`。
   *   如需切换回预设或更换其他音频，只需修改下方 musicMode / musicSrc / musicTitle：
   *   1) 使用顾客上传的自定义音频（当前已启用）：
   *      musicMode: 'custom', musicSrc: '/assets/bgm/custom-bgm.mp3', musicTitle: 'Happy Birthday（专属BGM）'
   *   2) 使用内置《Only One · BoA》：
   *      musicMode: 'only-one', musicSrc: '/bgm-only-one.mp3?v=2', musicTitle: 'Only One · BoA'
   *   3) 使用原版内置轻柔钢琴旋律：
   *      musicMode: 'custom', musicSrc: '/bgm.mp3', musicTitle: '原版内置轻柔旋律'
   *   4) 使用零加载合成风铃音：
   *      musicMode: 'chime', musicSrc: '', musicTitle: '内置风铃旋律'
   */
  const BIRTHDAY_SITE_CONFIG = {
    // ==================== 1. 背景音乐（顾客上传的专属 MP3） ====================
    musicEnabled: true,
    musicMode: 'custom',
    musicSrc: '/custom/cmr24/assets/custom-bgm.mp3',
    musicTitle: 'Happy Birthday（专属BGM）',
    musicVolume: 1,
    musicStart: 0,
    musicEnd: 0,

    // ==================== 2. 开场与主题（星愿派对 A-BP8A3UXGQW7C9NC8） ====================
    theme: 'lilac-dusk',
    pageTitle: '神秘',
    welcomeTitle: '生日快乐哟',
    recipient: '陈美茹',
    lockRecipient: false,
    namePlaceholder: '今日主角',
    startButtonText: '点开看看',
    sender: '念',

    // ==================== 3. 许愿蛋糕 ====================
    showCakeSection: true,
    cakeEyebrow: '',
    cakeHeading: '茹酱 那现在来吹蜡烛吧~',
    cakeSubtext: '今年，来陪你吹个蜡烛 过生日吧',
    cakeCaptionBefore: 'Happy Birthday',
    cakeCaptionAfter: 'May your dreams come true',
    cakeMessageBefore: '生日快乐',
    cakeMessageAfter: '梦想成真',

    // ==================== 4. 气球祝福（9颗 · 0彩蛋） ====================
    showBalloonSection: true,
    balloonEyebrow: '04 / LITTLE GOOD WISHES',
    balloonHeading: '把祝福，轻轻戳开。',
    balloonSubtext: '每颗气球都藏着一句我对你要说的话\n',
    balloonDoneText: '愿你的新一岁，被温柔包围。',
    wishes: [
      { text: '身体健康 吃嘛嘛香 ', secret: false },
      { text: '睡个好觉  做个好梦或者一夜无梦', secret: false },
      { text: '愿你有热爱的事，也有认真热爱你的人。', secret: false },
      { text: '愿你有勇气出发，也有底气慢下来。', secret: false },
      { text: '愿你的每一天，都有值得开心的小瞬间。', secret: false },
      { text: '愿你走过阴雨，也总能遇见晴天和彩虹。', secret: false },
      { text: '愿你做自己喜欢的事，成为自己喜欢的人。', secret: false },
      { text: '愿你一直拥有好奇心，遇见更多有趣的风景。', secret: false },
      { text: '愿你朝朝如愿，岁岁平安。', secret: false }
    ],

    // ==================== 5. 礼盒礼物展示（实物照片） ====================
    showGiftSection: true,
    giftArrival: '叮咚--你的礼物正在路上啦',
    giftPickupNote: '',
    giftDialogTitle: '送礼物',
    pickupCode: '',
    showGiftPhoto: true,
    giftPhoto: '/custom/cmr24/assets/gift.jpg',

    // ==================== 6. 专属来信 ====================
    showLetterSection: true,
    letterEyebrow: '09 / WORDS FROM THE HEART',
    letterHeading: '有些话，想认真写给你',
    letterSubtext: '',
    letterSalutation: '亲爱的 茹',
    letterMode: 'text',
    letterImage: '',
    voiceSrc: '',
    letter: [
      '生日快乐！',
      '想把今天的这份祝福，认真送给你。很开心，能陪你迎来新的一岁。',
      '新的一岁，愿你有奔赴热爱的勇气，也有停下来休息的自由。愿你期待的事慢慢实现，平常的日子也有值得开心的小瞬间。把自己放在第一位 ，更爱自己多一些 然后愿你遇见很多爱你的人 ，遇见很多美好的事物 。',
      '谢谢你出现在我的生活里，愿意听我没有营养的碎碎念。往后的日子，希望我们还可以一直联系吧',
      '再次生日快乐！！!   愿你平安、自在、常常快乐。生日快乐，也愿快乐不止今天。'
    ],

    // ==================== 7. 夜空烟花与生日卡 ====================
    showFireworks: true,
    showBirthdayCard: true,
    finaleEyebrow: '10 / LET THE GOOD TIMES GLOW',
    finaleSubtext: '今年一定会很幸运哒!!!',
    finaleSecretTitle: '神秘的话',
    finaleSecretText: '爱你  啾咪',
    cardWishLine1: '愿快乐不止今天。',
    cardWishLine2: '愿每一岁，都有热爱与陪伴。',
    footerLeft: 'MADE WITH A LITTLE EXTRA LOVE.',
    footerCenter: '愿你每一岁，都自在。',
    cardSite: {
      publishedUrl: 'https://happybirthday-studio.netlify.app/p/ms-chens-exclusive',
      qrDataUrl: 'data:image/png;base64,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'
    },

    // ==================== 8. 定时解锁、口令与回信 ====================
    access: {
      unlockAt: '2026-12-18T00:00:00+08:00',
      lockTitle: '',
      lockHint: '',
      passcodeEnabled: true,
      passcode: '1110',
      passcodeHint: '神的诞生日',
      replyEnabled: true,
      replyPrompt: ''
    },

    // ==================== 9. 融合保留的「岁岁信笺」5个互动环节（已调整为朋友祝福基调） ====================
    letterScenes: {
      age: 24,
      recipient: '陈美茹',
      sender: '念',
      coverPhoto: '/custom/cmr24/assets/cover.jpg',
      polaPhoto: '/custom/cmr24/assets/pola.jpg',
      tripMap: 'china',
      home: '成都',
      stops: [
        { city: '深圳', l: '啥时候和我见一面' }
      ],
      boardingPass: {
        passenger: '陈美茹 & 念',
        from: '成都',
        to: '下一场见面',
        flight: 'HBD-24'
      },
      wishes: ['财运滚滚来', '一份好工作', '运气爆棚'],
      coupons: ['火锅', '烤肉', '电影']
    },

    // ==================== 10. 寿星专属 24 岁朋友圈 ====================
    moments: {
      eyebrow: '11 / 24TH MOMENTS',
      heading: '陈美茹的 24 岁朋友圈',
      subtext: '把 24 岁这一刻的心情、照片与想说的话，留在这里。',
      coverPhoto: '',
      avatarPhoto: '/custom/cmr24/assets/pola.jpg',
      bio: '24岁的小角落 · 记录此刻的心情与日常',
      moods: ['🎉 过生日啦', '✨ 心情很好', '🧋 炫饭喝奶茶', '📸 分享日常', '✈️ 在路上', '🌙 碎碎念', '💌 留一句话']
    }
  };

  root.BIRTHDAY_SITE_CONFIG = BIRTHDAY_SITE_CONFIG;
})(window);
