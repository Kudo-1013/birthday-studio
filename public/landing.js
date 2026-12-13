(function () {
  'use strict';

  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const TOKEN_KEY = 'birthday_studio_access_token';
  const LAST_ALIPAY_ORDER_KEY = 'birthday_studio_last_alipay_order';
  const ALIPAY_CHECKOUT_KEY = 'birthday_studio_alipay_checkout_key';
  const LAST_WECHAT_ORDER_KEY = 'birthday_studio_last_wechat_order';

  function getOrCreateAlipayCheckoutKey(template) {
    const storageKey = `${ALIPAY_CHECKOUT_KEY}_${template || 'party'}`;
    let key = (sessionStorage.getItem(storageKey) || '').trim();
    if (!key) {
      key = 'chk_' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem(storageKey, key);
    }
    return key;
  }

  let storeInfo = {
    brandName: 'Birthday Studio',
    tagline: '自由定制气球、胶卷、信件与音乐，一键生成纯净网址发给 TA。',
    price: 29.9,
    originalPrice: 59.9,
    letterPrice: 59.9,
    letterOriginalPrice: 99.9,
    currency: '¥',
    alipayQrUrl: '',
    wechatQrUrl: '',
    alipayAccountHint: '',
    wechatAccountHint: '',
    merchantName: 'Kudo(**成)',
    supportWechat: '',
    sandboxMode: false,
    alipayOnline: { enabled: false, mode: 'production' }
  };

  let activeTemplate = 'party';
  let activeOrder = null;
  let activeChannel = 'alipay';
  let pollTimer = null;
  let pollGeneration = 0;
  let alipayRedirectOverlay = null;
  let activeValidToken = '';
  let switchableWechatOrder = null;
  let iframeLoadFallbackTimer = null;

  const STYLE_META = {
    party: {
      navMark: '星愿派对',
      themeColor: '#fbf9f5',
      title: '做成一个网站',
      tagline: '把合照装进胶卷，把祝福藏进气球。发一个链接，陪 TA 吹蜡烛、看烟花。',
      demoUrl: '/demo',
      previewUrl: '/demo?preview=1',
      chromeUrl: '竖屏互动 · 7 幕',
      bentoTitle: '为 TA 准备的派对细节'
    },
    letter: {
      navMark: '岁岁信笺',
      themeColor: '#f4efe6',
      title: '写进一封信',
      tagline: '把走过的城市连成航线，把约定写成礼券。发一个链接，让 TA 亲手拆开这封生日信。',
      demoUrl: '/demo/letter',
      previewUrl: '/demo/letter?preview=1',
      chromeUrl: '横屏互动 · 9 关',
      bentoTitle: '把回忆藏进九个惊喜'
    }
  };

  function getPriceFor(tpl) {
    return tpl === 'letter' ? Number(storeInfo.letterPrice || 59.9) : Number(storeInfo.price || 29.9);
  }

  function formatShortPrice(val) {
    const n = Number(val);
    return `${storeInfo.currency || '¥'}${Number.isInteger(n) ? n : Number(n.toFixed(2))}`;
  }

  function formatFixedPrice(val) {
    return `${storeInfo.currency || '¥'}${Number(val).toFixed(2)}`;
  }

  // ==================== HERO STYLE SWITCHER + IFRAME LOADER + DOCK ====================
  const heroIframe = $('#hero-live-iframe');
  const deviceScreen = $('#device-screen');

  function markIframeLoading() {
    if (!deviceScreen) return;
    deviceScreen.classList.remove('is-loaded');
    if (iframeLoadFallbackTimer) clearTimeout(iframeLoadFallbackTimer);
    iframeLoadFallbackTimer = setTimeout(() => {
      deviceScreen.classList.add('is-loaded');
    }, 2500);
  }

  function markIframeLoaded() {
    if (iframeLoadFallbackTimer) {
      clearTimeout(iframeLoadFallbackTimer);
      iframeLoadFallbackTimer = null;
    }
    if (deviceScreen) deviceScreen.classList.add('is-loaded');
  }

  if (heroIframe) {
    markIframeLoading();
    heroIframe.addEventListener('load', markIframeLoaded);
  }

  window.addEventListener('message', e => {
    if (e.origin !== location.origin || !e.data) return;
    if (e.data.type === 'LETTER_PLAYER_READY' || e.data.type === 'PARTY_PREVIEW_READY') {
      markIframeLoaded();
    }
  });

  function resetDockSelection(dockId) {
    const dock = $(dockId);
    if (!dock) return;
    const btns = [...dock.querySelectorAll('.dock-btn')];
    btns.forEach((b, idx) => {
      const on = idx === 0;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    });
  }

  function applyActiveTemplateUI(tpl, { reloadIframe = true } = {}) {
    activeTemplate = tpl === 'letter' ? 'letter' : 'party';
    const meta = STYLE_META[activeTemplate];
    const priceShort = formatShortPrice(getPriceFor(activeTemplate));

    document.documentElement.dataset.activeStyle = activeTemplate;
    if (document.body) document.body.dataset.activeStyle = activeTemplate;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta && meta.themeColor) themeMeta.setAttribute('content', meta.themeColor);

    $$('[data-style-switch]').forEach(btn => {
      const on = btn.dataset.styleSwitch === activeTemplate;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    });

    const navMarkEl = $('#nav-style-mark');
    if (navMarkEl) navMarkEl.textContent = meta.navMark;

    $('#hero-line').textContent = meta.title;
    $('#hero-tagline').textContent = activeTemplate === 'party' && storeInfo.tagline && !/^自由定制气球、胶卷、信件与音乐，一键生成(纯净)?专属网址发给 TA。$/.test(storeInfo.tagline) ? storeInfo.tagline : meta.tagline;
    $('#hero-price-pill').textContent = priceShort;
    $('#hero-demo-link').setAttribute('aria-label', '免费试玩' + meta.navMark);
    $('#nav-demo-link').href = meta.demoUrl;
    $('#chrome-open-link').href = meta.demoUrl;
    $('#chrome-url-text').textContent = meta.chromeUrl;

    if (deviceScreen) {
      deviceScreen.classList.toggle('is-widescreen', activeTemplate === 'letter');
      void deviceScreen.offsetWidth;
    }

    if (reloadIframe && heroIframe && heroIframe.getAttribute('src') !== meta.previewUrl) {
      markIframeLoading();
      heroIframe.setAttribute('src', meta.previewUrl);
      resetDockSelection('#dock-party');
      resetDockSelection('#dock-letter');
    }

    $('#dock-party').hidden = activeTemplate !== 'party';
    $('#dock-letter').hidden = activeTemplate !== 'letter';

    $('#bento-section-title').textContent = meta.bentoTitle;
    $('#bento-party').hidden = activeTemplate !== 'party';
    $('#bento-letter').hidden = activeTemplate !== 'letter';

    $('#plan-card-party').classList.toggle('is-selected', activeTemplate === 'party');
    $('#plan-card-letter').classList.toggle('is-selected', activeTemplate === 'letter');

    syncModalTemplateUI();
  }

  function syncModalTemplateUI() {
    $$('[data-modal-template]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.modalTemplate === activeTemplate);
    });
    const fixedPriceText = formatFixedPrice(getPriceFor(activeTemplate));
    $('#modal-amount').textContent = fixedPriceText;
    $('#alipay-pay-btn-price').textContent = fixedPriceText;
  }

  $$('[data-style-switch]').forEach(btn => {
    btn.addEventListener('click', () => {
      applyActiveTemplateUI(btn.dataset.styleSwitch, { reloadIframe: true });
    });
  });

  [['#plan-card-party', 'party'], ['#plan-card-letter', 'letter']].forEach(([sel, tpl]) => {
    const card = $(sel);
    if (!card) return;
    card.addEventListener('click', e => {
      if (e.target.closest('button, a')) return;
      if (activeTemplate !== tpl) applyActiveTemplateUI(tpl, { reloadIframe: true });
    });
  });

  $$('#dock-party .dock-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#dock-party .dock-btn').forEach(b => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
      if (heroIframe && heroIframe.contentWindow) {
        heroIframe.contentWindow.postMessage(
          { type: 'PARTY_SCROLL_TO', section: btn.dataset.jump },
          location.origin
        );
      }
    });
  });

  $$('#dock-letter .dock-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#dock-letter .dock-btn').forEach(b => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
      if (heroIframe && heroIframe.contentWindow) {
        heroIframe.contentWindow.postMessage(
          { type: 'LETTER_JUMP_TO', segId: btn.dataset.jumpLetter },
          location.origin
        );
      }
    });
  });

  // Horizontal tabs also work with the keyboard.
  $$('[role="tablist"]').forEach(list => {
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    list.addEventListener('keydown', event => {
      const at = tabs.indexOf(event.target);
      if (at < 0) return;
      const next = {ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1}[event.key];
      if (next == null) return;
      event.preventDefault();
      tabs[next].focus();
      tabs[next].click();
    });
  });

  // Expand the destination before the browser scrolls, including repeated clicks.
  function revealHelp(hash) {
    if (hash === '#faq' || hash === '#feedback') $(hash).open = true;
  }
  for (const link of document.querySelectorAll('.nav-link[href="#faq"], .nav-link[href="#feedback"]')) {
    link.addEventListener('click', () => revealHelp(link.hash));
  }
  window.addEventListener('hashchange', () => revealHelp(location.hash));
  revealHelp(location.hash);

  // ==================== CUSTOMER FEEDBACK FORM ====================
  const fbForm = $('#feedback-form');
  const fbMessage = $('#fb-message');
  const fbCounter = $('#fb-counter');
  const fbStatus = $('#fb-status');
  const fbSubmitBtn = $('#fb-submit-btn');

  if (fbMessage && fbCounter) {
    const updateCounter = () => {
      fbCounter.textContent = `${fbMessage.value.length} / 800`;
    };
    fbMessage.addEventListener('input', updateCounter);
    updateCounter();
  }

  if (fbForm) {
    fbForm.addEventListener('submit', async e => {
      e.preventDefault();
      const message = (fbMessage ? fbMessage.value : '').trim();
      const category = ($('#fb-category') ? $('#fb-category').value : 'other') || 'other';
      const contact = ($('#fb-contact') ? $('#fb-contact').value : '').trim();

      if (fbStatus) {
        fbStatus.className = 'fb-status';
        fbStatus.textContent = '';
      }

      if (message.length < 4) {
        if (fbStatus) {
          fbStatus.className = 'fb-status is-err';
          fbStatus.textContent = '请至少填写 4 个字的反馈内容。';
        }
        if (fbMessage) fbMessage.focus();
        return;
      }

      if (fbSubmitBtn) {
        fbSubmitBtn.disabled = true;
        fbSubmitBtn.textContent = '提交中…';
      }

      try {
        const res = await fetch('/api/feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            category,
            message,
            contact,
            page: activeTemplate === 'letter' ? '主页 · 岁岁信笺' : '主页 · 星愿派对'
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '提交失败，请稍后重试。');

        fbForm.reset();
        if (fbCounter) fbCounter.textContent = '0 / 800';
        if (fbStatus) {
          fbStatus.className = 'fb-status is-ok';
          fbStatus.textContent = data.message || '已收到你的反馈，感谢留言！';
        }
      } catch (err) {
        if (fbStatus) {
          fbStatus.className = 'fb-status is-err';
          fbStatus.textContent = err.message || '网络异常，请稍后重试。';
        }
      } finally {
        if (fbSubmitBtn) {
          fbSubmitBtn.disabled = false;
          fbSubmitBtn.textContent = '提交反馈';
        }
      }
    });
  }

  // ==================== LOAD STORE INFO ====================
  async function loadStoreInfo() {
    try {
      const res = await fetch('/api/store');
      if (!res.ok) return;
      storeInfo = await res.json();
      const partyShort = formatShortPrice(storeInfo.price);
      const letterShort = formatShortPrice(storeInfo.letterPrice || 59.9);
      $('#pill-price-party').textContent = partyShort;
      $('#pill-price-letter').textContent = letterShort;
      $('#card-price-party').textContent = partyShort;
      $('#card-btn-price-party').textContent = partyShort;
      $('#card-price-letter').textContent = letterShort;
      $('#card-btn-price-letter').textContent = letterShort;
      $('#modal-tpl-price-party').textContent = partyShort;
      $('#modal-tpl-price-letter').textContent = letterShort;
      $('#redeem-sandbox-tip').hidden = !storeInfo.sandboxMode;
      applyActiveTemplateUI(activeTemplate, { reloadIframe: false });
      renderChannelQr();
    } catch {
      // keep defaults
    }
  }

  async function checkExistingToken() {
    const saved = (localStorage.getItem(TOKEN_KEY) || '').trim();
    const link = $('#resume-studio-link');
    if (!saved) {
      activeValidToken = '';
      link.hidden = true;
      return '';
    }
    try {
      const res = await fetch('/api/studio/session', {
        headers: { 'x-access-token': saved }
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        activeValidToken = saved;
        link.href = data.studioUrl || (data.template === 'letter' ? `/studio/letter#token=${encodeURIComponent(saved)}` : `/studio#token=${encodeURIComponent(saved)}`);
        link.hidden = false;
        return saved;
      } else {
        activeValidToken = '';
        localStorage.removeItem(TOKEN_KEY);
        link.hidden = true;
        return '';
      }
    } catch {
      activeValidToken = '';
      link.hidden = true;
      return '';
    }
  }

  // ==================== CHECKOUT MODAL ====================
  const modal = $('#checkout-modal');

  function setModalTab(tabName) {
    $$('.mode-tab').forEach(btn => {
      const on = btn.dataset.modalTab === tabName;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    });
    $$('.modal-pane').forEach(pane => {
      pane.classList.toggle('is-active', pane.dataset.modalPane === tabName);
    });
  }

  function isAlipayOnlineActive() {
    return activeChannel === 'alipay' && Boolean(storeInfo.alipayOnline && storeInfo.alipayOnline.enabled);
  }

  function renderChannelQr() {
    $$('.channel-btn').forEach(b => b.classList.toggle('is-active', b.dataset.channel === activeChannel));

    const onlineMode = isAlipayOnlineActive();
    const fixedPriceText = formatFixedPrice(getPriceFor(activeTemplate));
    $('#modal-amount').textContent = fixedPriceText;
    $('#alipay-pay-btn-price').textContent = fixedPriceText;

    $('#order-remark-block').hidden = onlineMode;
    $('#alipay-mode-block').hidden = !onlineMode;
    $('#alipay-online-stage').hidden = !onlineMode;
    $('#checkout-qr-view').hidden = onlineMode;
    $('#sandbox-bar').hidden = onlineMode || !storeInfo.sandboxMode;
    const preferTip = $('#wechat-prefer-alipay-tip');
    if (preferTip) {
      preferTip.hidden = !(activeChannel === 'wechat' && storeInfo.alipayOnline && storeInfo.alipayOnline.enabled);
    }

    if (onlineMode) {
      const modeLabel = storeInfo.alipayOnline.mode === 'sandbox' ? '支付宝沙箱收银台' : '支付宝官方收银台';
      $('#alipay-mode-pill').textContent = modeLabel;
      const lastOrderId = localStorage.getItem(LAST_ALIPAY_ORDER_KEY);
      $('#alipay-check-last-btn').hidden = !lastOrderId;
      return;
    }

    const qrUrl = activeChannel === 'wechat' ? storeInfo.wechatQrUrl : storeInfo.alipayQrUrl;
    const hint = activeChannel === 'wechat' ? storeInfo.wechatAccountHint : storeInfo.alipayAccountHint;
    const img = $('#qr-image');
    const ph = $('#qr-placeholder');

    $('#modal-merchant-name').textContent = storeInfo.merchantName || 'Kudo(**成)';
    $('#modal-account-hint').textContent =
      hint || `请用${activeChannel === 'wechat' ? '微信' : '支付宝'}扫码，并备注上方 6 位口令。`;

    if (qrUrl) {
      img.src = qrUrl;
      img.hidden = false;
      ph.hidden = true;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      ph.hidden = false;
      $('#qr-ph-channel').textContent = activeChannel === 'wechat' ? '微信收款码未上传' : '支付宝收款码未上传';
    }
  }

  function cleanupAlipayRedirectState() {
    if (alipayRedirectOverlay) {
      alipayRedirectOverlay.remove();
      alipayRedirectOverlay = null;
    }
    const payBtn = $('#alipay-online-pay-btn');
    if (payBtn) payBtn.disabled = false;
  }

  window.addEventListener('pageshow', cleanupAlipayRedirectState);

  const ALLOWED_ALIPAY_HOSTS = new Set([
    'openapi.alipay.com',
    'openapi-sandbox.dl.alipaydev.com',
    'openapi.alipaydev.com'
  ]);

  function submitAlipayFormHtml(paymentHtml) {
    cleanupAlipayRedirectState();
    const doc = new DOMParser().parseFromString(String(paymentHtml || ''), 'text/html');
    const sourceForm = doc.querySelector('form');
    if (!sourceForm) {
      throw new Error('未能生成有效的支付宝收银台表单，请稍后重试。');
    }

    let actionUrl;
    try {
      actionUrl = new URL(sourceForm.getAttribute('action') || '');
    } catch {
      throw new Error('支付宝网关地址格式异常，已中止跳转。');
    }

    const isProduction = storeInfo.alipayOnline.mode === 'production';
    if (actionUrl.protocol !== 'https:' || actionUrl.port || actionUrl.username || actionUrl.password ||
        actionUrl.pathname !== '/gateway.do' || !ALLOWED_ALIPAY_HOSTS.has(actionUrl.hostname) ||
        isProduction !== (actionUrl.hostname === 'openapi.alipay.com') ||
        sourceForm.getAttribute('method')?.toLowerCase() !== 'post') {
      throw new Error('检测到非官方支付宝收银台地址，已中止跳转。');
    }

    const container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.inset = '0';
    container.style.zIndex = '99999';
    container.style.background = '#ffffff';
    container.style.display = 'grid';
    container.style.placeItems = 'center';

    const msgBox = document.createElement('div');
    msgBox.style.textAlign = 'center';
    msgBox.style.fontFamily = "-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif";
    msgBox.style.color = '#1d1d1f';

    const p1 = document.createElement('p');
    p1.style.fontSize = '16px';
    p1.style.fontWeight = '500';
    p1.style.margin = '0 0 8px';
    p1.textContent = '正在前往支付宝官方收银台…';

    const p2 = document.createElement('p');
    p2.style.fontSize = '13px';
    p2.style.color = '#6e6e73';
    p2.style.margin = '0';
    p2.textContent = '请勿关闭窗口，即将自动跳转';

    msgBox.appendChild(p1);
    msgBox.appendChild(p2);
    container.appendChild(msgBox);

    const safeForm = document.createElement('form');
    safeForm.method = 'POST';
    safeForm.action = actionUrl.toString();
    safeForm.style.display = 'none';

    sourceForm.querySelectorAll('input[name]').forEach(inp => {
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = inp.getAttribute('name') || '';
      field.value = inp.getAttribute('value') || '';
      safeForm.appendChild(field);
    });

    container.appendChild(safeForm);
    document.body.appendChild(container);
    alipayRedirectOverlay = container;
    safeForm.submit();
  }

  function showWechatWaitingView(order) {
    $('#checkout-qr-view').hidden = true;
    $('#checkout-waiting-view').hidden = false;
    $('#waiting-review-status').textContent = '';
    $('#waiting-order-id').textContent = order.orderId;
    $('#waiting-pay-code').textContent = order.payCode;
    $('#modal-pay-code').textContent = order.payCode;
    $('#modal-amount').textContent = `${order.currency || '¥'}${Number(order.amount).toFixed(2)}`;
    $('#checkout-status-msg').textContent = '';
    localStorage.setItem(LAST_WECHAT_ORDER_KEY, order.orderId);
    startPollingOrder(order.orderId);
  }

  let orderRequest = 0;
  async function ensureOrder() {
    const requestId = ++orderRequest;
    const requestedTemplate = activeTemplate;
    const requestedChannel = activeChannel;
    if (
      activeOrder &&
      activeOrder.status === 'pending' &&
      activeOrder.channel === activeChannel &&
      (activeOrder.template || 'party') === activeTemplate
    ) {
      $('#modal-amount').textContent = `${activeOrder.currency || '¥'}${Number(activeOrder.amount).toFixed(2)}`;
      $('#modal-pay-code').textContent = activeOrder.payCode;
      if (activeOrder.proofSubmitted) {
        showWechatWaitingView(activeOrder);
      }
      return activeOrder;
    }
    $('#modal-pay-code').textContent = '生成中…';
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: activeChannel, template: activeTemplate })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '订单创建失败，请重试');
    if (requestId !== orderRequest || requestedTemplate !== activeTemplate || requestedChannel !== activeChannel ||
        data.channel !== requestedChannel || data.template !== requestedTemplate) {
      throw new Error('款式或付款方式已切换，请以当前订单为准。');
    }
    $('#checkout-status-msg').textContent = '';
    activeOrder = data;
    $('#modal-amount').textContent = `${activeOrder.currency || '¥'}${Number(activeOrder.amount).toFixed(2)}`;
    $('#modal-pay-code').textContent = activeOrder.payCode;
    if (activeOrder.proofSubmitted) {
      showWechatWaitingView(activeOrder);
    }
    return activeOrder;
  }

  function stopPolling() {
    pollGeneration++;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function enterStudioWithToken(token, studioUrl, template) {
    stopPolling();
    localStorage.removeItem(LAST_WECHAT_ORDER_KEY);
    localStorage.setItem(TOKEN_KEY, token);
    const fallbackUrl = template === 'letter'
      ? `/studio/letter#token=${encodeURIComponent(token)}`
      : `/studio#token=${encodeURIComponent(token)}`;
    location.href = studioUrl || fallbackUrl;
  }

  function startPollingOrder(orderId, manual = false) {
    stopPolling();
    const generation = pollGeneration;
    const until = Date.now() + 3 * 60 * 1000;
    const status = $('#waiting-review-status');
    let delay = 5000;
    async function check() {
      if (generation !== pollGeneration || Date.now() >= until) return;
      if (document.hidden) { pollTimer = setTimeout(check, delay); return; }
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`);
        if (generation !== pollGeneration) return;
        if (res.status === 403 || res.status === 404) {
          stopPolling();
          localStorage.removeItem(LAST_WECHAT_ORDER_KEY);
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        if (generation !== pollGeneration) return;
        if (data.status === 'paid' && data.accessToken) {
          enterStudioWithToken(data.accessToken, data.studioUrl, data.template);
        } else if (data.status === 'rejected') {
          stopPolling();
          localStorage.removeItem(LAST_WECHAT_ORDER_KEY);
          activeOrder = null;
          $('#checkout-waiting-view').hidden = true;
          $('#checkout-qr-view').hidden = false;
          $('#checkout-status-msg').textContent = data.rejectReason || '未核对到该笔收款，请重试。';
        } else if (manual) {
          status.textContent = '商家还在审核，请稍后再查。';
        }
      } catch {
        if (manual && generation === pollGeneration) status.textContent = '查询失败，请检查网络后重试。';
      } finally {
        if (!manual && generation === pollGeneration && Date.now() < until) {
          delay = Math.min(30000, delay * 1.5);
          pollTimer = setTimeout(check, delay);
        }
      }
    }
    if (manual) {
      status.textContent = '正在查询审核进度…';
      check();
    }
    else pollTimer = setTimeout(check, delay);
  }

  $('#check-wechat-review').addEventListener('click', () => {
    if (activeOrder?.orderId) startPollingOrder(activeOrder.orderId, true);
  });

  function renderSwitchableWechatBanner() {
    const banner = $('#wechat-switch-banner');
    if (!banner) return;
    if (switchableWechatOrder && switchableWechatOrder.accessToken && activeValidToken && activeValidToken !== switchableWechatOrder.accessToken) {
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }

  async function recoverPendingWechatOrder() {
    const savedId = (localStorage.getItem(LAST_WECHAT_ORDER_KEY) || '').trim();
    let recovered = null;
    try {
      if (savedId) {
        const res = await fetch(`/api/orders/${encodeURIComponent(savedId)}`);
        if (res.ok) {
          recovered = await res.json();
        } else if (res.status === 403 || res.status === 404) {
          localStorage.removeItem(LAST_WECHAT_ORDER_KEY);
        }
      }
      if (!recovered) {
        const res = await fetch('/api/orders/latest/wechat');
        if (res.ok) {
          const data = await res.json();
          if (data && data.order) recovered = data.order;
        }
      }
    } catch {
      return null;
    }

    if (!recovered) {
      switchableWechatOrder = null;
      renderSwitchableWechatBanner();
      return null;
    }

    if (recovered.status === 'paid' && recovered.accessToken) {
      if (activeValidToken && activeValidToken !== recovered.accessToken) {
        localStorage.removeItem(LAST_WECHAT_ORDER_KEY);
        switchableWechatOrder = recovered;
        renderSwitchableWechatBanner();
        return recovered;
      }

      activeValidToken = recovered.accessToken;
      localStorage.setItem(TOKEN_KEY, recovered.accessToken);
      const link = $('#resume-studio-link');
      if (link) {
        link.href = recovered.studioUrl || `/studio#token=${encodeURIComponent(recovered.accessToken)}`;
        link.hidden = false;
      }
      if (savedId) {
        enterStudioWithToken(recovered.accessToken, recovered.studioUrl, recovered.template);
      }
      return recovered;
    }

    if (recovered.status === 'pending' && recovered.proofSubmitted) {
      activeOrder = recovered;
      localStorage.setItem(LAST_WECHAT_ORDER_KEY, recovered.orderId);
      startPollingOrder(recovered.orderId);
      return recovered;
    }

    if (recovered.status === 'rejected') {
      localStorage.removeItem(LAST_WECHAT_ORDER_KEY);
      if (savedId) {
        $('#checkout-status-msg').textContent = recovered.rejectReason || '未核对到该笔收款，请核对备注码后重试。';
      }
    }
    return null;
  }

  const switchWechatBtn = $('#switch-wechat-draft-btn');
  if (switchWechatBtn) {
    switchWechatBtn.addEventListener('click', () => {
      if (switchableWechatOrder && switchableWechatOrder.accessToken) {
        enterStudioWithToken(switchableWechatOrder.accessToken, switchableWechatOrder.studioUrl, switchableWechatOrder.template);
      }
    });
  }

  async function openCheckout(mode = 'pay', forcedTemplate = '') {
    if (forcedTemplate === 'party' || forcedTemplate === 'letter') {
      applyActiveTemplateUI(forcedTemplate);
    }
    setModalTab(mode);
    syncModalTemplateUI();
    $('#checkout-status-msg').textContent = '';
    $('#alipay-online-status').textContent = '';
    $('#redeem-status').textContent = '';
    if ($('#recover-status')) $('#recover-status').textContent = '';
    $('#checkout-waiting-view').hidden = true;

    if (mode === 'pay') {
      const pendingWechat = await recoverPendingWechatOrder();
      if (pendingWechat && pendingWechat.status === 'pending' && pendingWechat.proofSubmitted) {
        activeChannel = 'wechat';
        if (pendingWechat.template === 'party' || pendingWechat.template === 'letter') {
          applyActiveTemplateUI(pendingWechat.template);
        }
        renderChannelQr();
        showWechatWaitingView(pendingWechat);
        modal.showModal();
        return;
      }
    }

    renderChannelQr();
    modal.showModal();

    if (mode === 'pay' && !isAlipayOnlineActive()) {
      try {
        await ensureOrder();
        if (!(activeOrder && activeOrder.proofSubmitted)) {
          renderChannelQr();
        }
      } catch (err) {
        $('#checkout-status-msg').textContent = err.message;
      }
    }
  }

  $$('[data-open-checkout]').forEach(btn => {
    btn.addEventListener('click', () => {
      openCheckout(btn.dataset.openCheckout || 'pay', btn.dataset.template || '');
    });
  });

  $$('[data-modal-template]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const nextTpl = btn.dataset.modalTemplate === 'letter' ? 'letter' : 'party';
      if (nextTpl === activeTemplate) return;
      applyActiveTemplateUI(nextTpl);
      $('#checkout-waiting-view').hidden = true;
      renderChannelQr();
      if (!isAlipayOnlineActive()) {
        try {
          await ensureOrder();
          if (!(activeOrder && activeOrder.proofSubmitted)) {
            renderChannelQr();
          }
        } catch (err) {
          $('#checkout-status-msg').textContent = err.message;
        }
      }
    });
  });

  $$('.mode-tab').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tab = btn.dataset.modalTab;
      setModalTab(tab);
      if (tab === 'pay' && !isAlipayOnlineActive()) {
        try {
          await ensureOrder();
          renderChannelQr();
        } catch (err) {
          $('#checkout-status-msg').textContent = err.message;
        }
      }
    });
  });

  $$('.channel-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      activeChannel = btn.dataset.channel;
      $('#checkout-waiting-view').hidden = true;
      renderChannelQr();
      if (!isAlipayOnlineActive()) {
        try {
          await ensureOrder();
          if (!(activeOrder && activeOrder.proofSubmitted)) {
            renderChannelQr();
          }
        } catch (err) {
          $('#checkout-status-msg').textContent = err.message;
        }
      }
    });
  });

  $('#alipay-online-pay-btn').addEventListener('click', async () => {
    const btn = $('#alipay-online-pay-btn');
    const statusEl = $('#alipay-online-status');
    btn.disabled = true;
    const requestedTemplate = activeTemplate;
    const displayedAmount = getPriceFor(requestedTemplate).toFixed(2);
    statusEl.textContent = '正在创建支付宝订单…';
    try {
      const previousOrderId = localStorage.getItem(LAST_ALIPAY_ORDER_KEY) || '';
      const checkoutKey = getOrCreateAlipayCheckoutKey(activeTemplate);
      const res = await fetch('/api/alipay/page-pay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ previousOrderId, checkoutKey, template: activeTemplate })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建支付宝支付订单失败');

      if (data.alreadyPaid && data.accessToken) {
        localStorage.removeItem(LAST_ALIPAY_ORDER_KEY);
        sessionStorage.removeItem(`${ALIPAY_CHECKOUT_KEY}_${activeTemplate}`);
        enterStudioWithToken(data.accessToken, data.studioUrl, data.template);
        return;
      }

      if (data.orderId) {
        localStorage.setItem(LAST_ALIPAY_ORDER_KEY, data.orderId);
        $('#alipay-check-last-btn').hidden = false;
      }
      if (!modal.open || !isAlipayOnlineActive() || requestedTemplate !== activeTemplate ||
          !document.querySelector('[data-modal-pane="pay"]').classList.contains('is-active')) {
        throw new Error('付款操作已取消，请重新核对款式。');
      }
      if (data.template !== requestedTemplate || Number(data.amount).toFixed(2) !== displayedAmount ||
          data.mode !== storeInfo.alipayOnline.mode) {
        throw new Error('订单款式、金额或支付环境发生变化，请刷新后重新确认。');
      }
      if (!data.paymentHtml) {
        throw new Error('服务端未返回支付表单，请检查支付宝配置。');
      }
      statusEl.textContent = '正在跳转支付宝收银台…';
      submitAlipayFormHtml(data.paymentHtml);
      modal.close();
    } catch (err) {
      statusEl.textContent = err.message;
      btn.disabled = false;
    }
  });

  $('#alipay-check-last-btn').addEventListener('click', async () => {
    const lastOrderId = localStorage.getItem(LAST_ALIPAY_ORDER_KEY);
    const statusEl = $('#alipay-online-status');
    if (!lastOrderId) return;
    const btn = $('#alipay-check-last-btn');
    btn.disabled = true;
    statusEl.textContent = '正在向支付宝服务端查询订单状态…';
    try {
      const res = await fetch(`/api/alipay/orders/${encodeURIComponent(lastOrderId)}/query`);
      const data = await res.json();
      if (res.status === 403 || res.status === 404) {
        localStorage.removeItem(LAST_ALIPAY_ORDER_KEY);
        btn.hidden = true;
        statusEl.textContent = '未找到可查询的历史订单，请直接点击上方按钮重新发起支付宝付款。';
        return;
      }
      if (!res.ok) throw new Error(data.error || '查询失败');
      if (data.accessToken && (data.status === 'paid' || data.status === 'partial_refunded' || data.entitlementActive)) {
        localStorage.removeItem(LAST_ALIPAY_ORDER_KEY);
        sessionStorage.removeItem(`${ALIPAY_CHECKOUT_KEY}_party`);
        sessionStorage.removeItem(`${ALIPAY_CHECKOUT_KEY}_letter`);
        enterStudioWithToken(data.accessToken, data.studioUrl, data.template);
        return;
      }
      if (data.status === 'refunded' || data.businessState === 'REFUNDED') {
        localStorage.removeItem(LAST_ALIPAY_ORDER_KEY);
        btn.hidden = true;
        statusEl.textContent = '上一笔订单已全额退款并作废，如需定制请重新发起付款。';
      } else if (data.businessState === 'CLOSED' || data.status === 'closed') {
        localStorage.removeItem(LAST_ALIPAY_ORDER_KEY);
        btn.hidden = true;
        statusEl.textContent = '上一笔订单已关闭，请点击上方按钮重新发起支付宝付款。';
      } else {
        statusEl.textContent = '暂未查询到付款成功记录，若刚完成付款请几秒后再试。';
      }
    } catch (err) {
      statusEl.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  $('#checkout-close').addEventListener('click', () => modal.close());
  modal.addEventListener('close', stopPolling);
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.close();
  });

  $('#copy-pay-code').addEventListener('click', async () => {
    if (!activeOrder || activeOrder.channel !== activeChannel || activeOrder.template !== activeTemplate) return;
    try {
      await navigator.clipboard.writeText(activeOrder.payCode);
      $('#copy-pay-code').textContent = '已复制';
      setTimeout(() => { $('#copy-pay-code').textContent = '复制'; }, 1500);
    } catch {
      $('#checkout-status-msg').textContent = `备注码：${activeOrder.payCode}`;
    }
  });

  $('#submit-proof-btn').addEventListener('click', async () => {
    const btn = $('#submit-proof-btn');
    btn.disabled = true;
    $('#checkout-status-msg').textContent = '提交中…';
    try {
      const order = await ensureOrder();
      const fd = new FormData();
      fd.append('channel', activeChannel);
      fd.append('buyerNote', $('#buyer-note-input').value.trim());
      const file = $('#proof-file-input').files[0];
      if (file) fd.append('proofImage', file);

      const res = await fetch(`/api/orders/${encodeURIComponent(order.orderId)}/submit-proof`, {
        method: 'POST',
        body: fd
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '提交失败');

      if (data.status === 'paid' && data.accessToken) {
        enterStudioWithToken(data.accessToken, data.studioUrl, data.template);
        return;
      }
      order.proofSubmitted = true;
      showWechatWaitingView(order);
    } catch (err) {
      $('#checkout-status-msg').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  $('#back-to-qr-btn').addEventListener('click', () => {
    stopPolling();
    $('#checkout-waiting-view').hidden = true;
    $('#checkout-qr-view').hidden = false;
  });

  $('#simulate-pay-btn').addEventListener('click', async () => {
    const btn = $('#simulate-pay-btn');
    btn.disabled = true;
    btn.textContent = '正在解锁…';
    try {
      const order = await ensureOrder();
      const res = await fetch(`/api/orders/${encodeURIComponent(order.orderId)}/simulate-pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '模拟付款失败');
      enterStudioWithToken(data.accessToken, data.studioUrl, data.template);
    } catch (err) {
      $('#checkout-status-msg').textContent = err.message;
      btn.disabled = false;
      btn.textContent = '模拟付款成功 →';
    }
  });

  const switchToAlipayBtn = $('#switch-to-alipay-btn');
  if (switchToAlipayBtn) {
    switchToAlipayBtn.addEventListener('click', () => {
      activeChannel = 'alipay';
      $('#checkout-waiting-view').hidden = true;
      renderChannelQr();
    });
  }

  $('#redeem-form').addEventListener('submit', async e => {
    e.preventDefault();
    const code = $('#redeem-input').value.trim();
    if (!code) return;
    const btn = $('#redeem-submit-btn');
    btn.disabled = true;
    $('#redeem-status').textContent = '校验中…';
    try {
      const res = await fetch('/api/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '解锁失败');
      $('#redeem-status').textContent = '解锁成功，正在进入对应配置台…';
      setTimeout(() => enterStudioWithToken(data.accessToken, data.studioUrl, data.template), 360);
    } catch (err) {
      $('#redeem-status').textContent = err.message;
      btn.disabled = false;
    }
  });

  const recoverForm = $('#recover-form');
  if (recoverForm) {
    recoverForm.addEventListener('submit', async e => {
      e.preventDefault();
      const query = ($('#recover-input').value || '').trim();
      if (!query) return;
      const btn = $('#recover-submit-btn');
      const statusEl = $('#recover-status');
      btn.disabled = true;
      statusEl.textContent = '正在核验订单记录…';
      try {
        const res = await fetch('/api/orders/recover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '未找到可恢复的订单，请核对输入内容');
        statusEl.textContent = data.message || '订单已找回，正在进入对应配置台…';
        setTimeout(() => enterStudioWithToken(data.accessToken, data.studioUrl, data.template), 420);
      } catch (err) {
        statusEl.textContent = err.message;
        btn.disabled = false;
      }
    });
  }

  const initParams = new URLSearchParams(location.search);
  const styleParam = initParams.get('style');
  if (styleParam === 'letter' || styleParam === 'party') {
    applyActiveTemplateUI(styleParam, { reloadIframe: true });
  } else {
    applyActiveTemplateUI('party', { reloadIframe: false });
  }

  loadStoreInfo().then(() => {
    const checkoutParam = initParams.get('checkout');
    if (checkoutParam === 'pay' || checkoutParam === 'redeem' || checkoutParam === 'recover') {
      openCheckout(checkoutParam, styleParam === 'letter' ? 'letter' : '');
      history.replaceState(null, '', location.pathname);
    }
  });
  checkExistingToken().then(() => {
    if (activeValidToken || localStorage.getItem(LAST_WECHAT_ORDER_KEY)) return recoverPendingWechatOrder();
  });
})();
