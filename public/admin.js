(function () {
  'use strict';

  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const ADMIN_TOKEN_KEY = 'birthday_studio_admin_token';

  let adminToken = localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  let refreshTimer = null;
  let activeOrderFilter = 'all';
  let latestOrders = [];
  let activeFeedbackFilter = 'all';
  let latestFeedbacks = [];
  let isSetupMode = false;

  function esc(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function formatTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (adminToken) headers['x-admin-token'] = adminToken;
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      logout();
      throw new Error(data.error || '登录已失效，请重新登录');
    }
    if (!res.ok) throw new Error(data.error || '操作失败');
    return data;
  }

  function applyLoginMode(setupMode) {
    isSetupMode = Boolean(setupMode);
    $('#login-heading').textContent = isSetupMode ? '首次初始化管理员密码' : '商家经营与收款管理台';
    $('#login-sub').textContent = isSetupMode
      ? '为防止公网抢先初始化，请填入服务端终端打印的一次性安装口令，并设置至少 8 位的独立强密码。'
      : '管理支付宝在线收款状态、微信收款码、定制售价、顾客订单、兑换码与已发布网站。';
    $('#setup-token-field').hidden = !isSetupMode;
    $('#admin-setup-token').required = isSetupMode;
    $('#login-pwd-label').textContent = isSetupMode ? '设置管理员密码（至少 8 位）' : '管理员密码';
    $('#admin-password').placeholder = isSetupMode ? '请输入至少 8 位独立强密码' : '请输入管理员密码';
    $('#admin-password').autocomplete = isSetupMode ? 'new-password' : 'current-password';
    $('#setup-confirm-field').hidden = !isSetupMode;
    $('#admin-password-confirm').required = isSetupMode;
    $('#login-btn').textContent = isSetupMode ? '初始化密码并进入经营台' : '登录经营台';
  }

  async function refreshAdminAuthMode() {
    try {
      const res = await fetch('/api/admin/status');
      if (res.ok) {
        const data = await res.json();
        applyLoginMode(!data.initialized);
      }
    } catch {
      applyLoginMode(false);
    }
  }

  function showLogin() {
    clearInterval(refreshTimer);
    $('#admin-app').hidden = true;
    $('#login-view').hidden = false;
    refreshAdminAuthMode();
  }

  function showDashboard() {
    $('#login-view').hidden = true;
    $('#admin-app').hidden = false;
  }

  async function logout() {
    const tokenToRevoke = adminToken || localStorage.getItem(ADMIN_TOKEN_KEY) || '';
    adminToken = '';
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    showLogin();
    if (tokenToRevoke) {
      try {
        await fetch('/api/admin/logout', {
          method: 'POST',
          keepalive: true,
          headers: { 'x-admin-token': tokenToRevoke }
        });
      } catch {
        // ignore network error after clearing client session
      }
    }
  }

  // Keep other open /admin tabs in sync when user logs out in one tab
  window.addEventListener('storage', e => {
    if (e.key === ADMIN_TOKEN_KEY && !e.newValue && adminToken) {
      adminToken = '';
      showLogin();
    }
  });

  // ==================== LOGIN ====================

  $('#admin-login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#login-btn');
    btn.disabled = true;
    $('#login-error').textContent = '';
    try {
      const password = $('#admin-password').value;
      const bodyPayload = { password };
      if (isSetupMode) {
        const setupToken = ($('#admin-setup-token').value || '').trim();
        const confirmPwd = $('#admin-password-confirm').value;
        if (!setupToken) {
          throw new Error('请输入服务端终端打印的一次性安装口令。');
        }
        if (password.trim().length < 8) {
          throw new Error('请设置至少 8 位的独立管理员强密码。');
        }
        if (password !== confirmPwd) {
          throw new Error('两次输入的密码不一致，请重新确认。');
        }
        bodyPayload.setupToken = setupToken;
      }
      const endpoint = isSetupMode ? '/api/admin/setup' : '/api/admin/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload)
      });
      const data = await res.json();
      if (data.code === 'NOT_INITIALIZED') {
        applyLoginMode(true);
        throw new Error(data.error || '请先初始化管理员密码');
      }
      if (!res.ok) throw new Error(data.error || '密码错误');
      adminToken = data.token;
      localStorage.setItem(ADMIN_TOKEN_KEY, adminToken);
      $('#admin-setup-token').value = '';
      $('#admin-password').value = '';
      $('#admin-password-confirm').value = '';
      showDashboard();
      await loadDashboard();
      startAutoRefresh();
    } catch (err) {
      $('#login-error').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  $('#logout-btn').addEventListener('click', logout);
  $('#refresh-btn').addEventListener('click', () => loadDashboard());

  // ==================== TABS & ORDER FILTERS ====================

  $$('.a-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      $$('.a-tab').forEach(t => {
        const on = t === tab;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', String(on));
      });
      $$('.a-panel').forEach(p => p.classList.toggle('is-active', p.dataset.panel === target));
    });
  });

  $$('#order-filters .of-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeOrderFilter = btn.dataset.filter || 'all';
      $$('#order-filters .of-btn').forEach(b => b.classList.toggle('is-active', b === btn));
      renderOrders(latestOrders);
    });
  });

  $$('#feedback-filters .ff-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeFeedbackFilter = btn.dataset.fbFilter || 'all';
      $$('#feedback-filters .ff-btn').forEach(b => b.classList.toggle('is-active', b === btn));
      renderFeedbacks(latestFeedbacks);
    });
  });

  // ==================== RENDER DASHBOARD ====================

  function renderAlipayStatus(alipayOnline) {
    const onlineBox = $('#alipay-online-status-box');
    const manualBox = $('#alipay-manual-qr-box');
    const pill = $('#alipay-status-pill');
    const enabled = Boolean(alipayOnline && alipayOnline.enabled);

    onlineBox.hidden = !enabled;
    manualBox.hidden = enabled;

    const warnEl = $('#alipay-readiness-warn');
    if (enabled) {
      const isProd = alipayOnline.mode === 'production';
      pill.className = 'status-pill st-paid';
      pill.textContent = isProd ? '生产已连通 · 自动放行' : '沙箱已连通 · 自动放行';
      $('#alipay-env-label').textContent = isProd ? '生产环境（正式收款）' : '沙箱测试环境';
      $('#alipay-appid-label').textContent = alipayOnline.appIdMasked || '—';
      $('#alipay-return-url').textContent = alipayOnline.returnUrl || '—';
      $('#alipay-notify-label').textContent = alipayOnline.hasNotifyUrl
        ? '异步回调 + 回跳查单 + 后台自动补单'
        : '回跳主动查单 + 20 秒后台自动补单';
      const issues = Array.isArray(alipayOnline.readinessIssues) ? alipayOnline.readinessIssues : [];
      if (isProd && issues.length > 0 && warnEl) {
        warnEl.hidden = false;
        warnEl.textContent = `公网部署前必配（本机测试不受影响）：${issues.join('；')}。系统检测到非本机公网访问时会自动拦截未配齐的收银台。`;
      } else if (warnEl) {
        warnEl.hidden = true;
      }
    } else {
      pill.className = 'status-pill st-pending';
      pill.textContent = alipayOnline && alipayOnline.publicReady === false ? '公网配置未齐 · 已拦截' : '未配置在线通道';
      if (warnEl) {
        if (alipayOnline && alipayOnline.error) {
          warnEl.hidden = false;
          warnEl.textContent = alipayOnline.error;
        } else {
          warnEl.hidden = true;
        }
      }
    }
  }

  function formatTemplateBadge(tpl) {
    return tpl === 'letter' ? '岁岁信笺' : '星愿派对';
  }

  function formatThemeLabel(theme, tpl) {
    const map = {
      world: '世界巡礼地图',
      china: '中国漫游地图',
      rail: '铁道车窗之旅',
      strawberry: '草莓奶油',
      matcha: '抹茶手账',
      lavender: '香芋派对',
      peach: '蜜桃气泡'
    };
    return map[theme] || theme || (tpl === 'letter' ? '岁岁信笺' : '默认');
  }

  function renderSettings(s) {
    $('#set-merchant-name').value = s.merchantName || '';
    $('#set-price').value = Number(s.price ?? 29.9).toFixed(2);
    const letterPriceEl = $('#set-letter-price');
    if (letterPriceEl) letterPriceEl.value = Number(s.letterPrice ?? 59.9).toFixed(2);
    $('#set-tagline').value = s.tagline || '';
    const alipayHintEl = $('#set-alipay-hint');
    if (alipayHintEl) alipayHintEl.value = s.alipayAccountHint || '';
    $('#set-wechat-hint').value = s.wechatAccountHint || '';
    $('#set-sandbox-mode').checked = Boolean(s.sandboxMode);

    renderQrPreview('alipay', s.alipayQrUrl);
    renderQrPreview('wechat', s.wechatQrUrl);
  }

  function renderQrPreview(channel, url) {
    const img = $(`#preview-${channel}-qr`);
    const empty = $(`#empty-${channel}-qr`);
    if (!img || !empty) return;
    if (url) {
      img.src = url;
      img.hidden = false;
      empty.hidden = true;
    } else {
      img.hidden = true;
      empty.hidden = false;
    }
  }

  function filterOrders(orders) {
    if (activeOrderFilter === 'archived') {
      return orders.filter(o => Boolean(o.archived));
    }
    const active = orders.filter(o => !o.archived);
    if (activeOrderFilter === 'waiting') {
      return active.filter(o => o.channel !== 'alipay-webpay' && o.status === 'pending' && o.proofSubmitted);
    }
    if (activeOrderFilter === 'paid') {
      return active.filter(o => ['paid', 'partial_refunded', 'refunded'].includes(o.status));
    }
    if (activeOrderFilter === 'unpaid') {
      return active.filter(
        o =>
          o.status === 'closed' ||
          o.status === 'rejected' ||
          (o.status === 'pending' && !(o.channel !== 'alipay-webpay' && o.proofSubmitted))
      );
    }
    return active;
  }

  function renderOrders(orders) {
    latestOrders = orders;
    const list = $('#orders-list');
    const filtered = filterOrders(orders);

    if (!filtered.length) {
      const emptyMsg =
        activeOrderFilter === 'waiting'
          ? '当前没有待人工核验的微信付款订单。'
          : activeOrderFilter === 'paid'
          ? '当前还没有已放行订单。'
          : activeOrderFilter === 'unpaid'
          ? '当前没有未付款或已关闭订单。'
          : '暂无顾客订单记录。顾客在主页点击「立即定制」后，订单会实时出现在这里。';
      list.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
      return;
    }

    // Highlight proof-submitted manual orders first, then paid production orders, then other pending/closed
    const sorted = [...filtered].sort((a, b) => {
      const score = o => {
        if (o.channel !== 'alipay-webpay' && o.status === 'pending' && o.proofSubmitted) return 4;
        if (o.status === 'paid' && o.alipayMode !== 'sandbox') return 3;
        if (o.status === 'pending') return 2;
        return 1;
      };
      if (score(b) !== score(a)) return score(b) - score(a);
      return new Date(b.createdAt) - new Date(a.createdAt);
    });

    list.innerHTML = sorted
      .map(o => {
        const isWaiting = o.channel !== 'alipay-webpay' && o.status === 'pending' && o.proofSubmitted;
        const isAlipayOnline = o.channel === 'alipay-webpay';
        const isSandbox = Boolean(o.isSandbox || o.isTest || o.alipayMode === 'sandbox' || String(o.channel || '').endsWith('-sandbox'));
        const isProdAlipayArchivable = !isSandbox && isAlipayOnline && !o.archived && !['paid', 'partial_refunded', 'refunded'].includes(o.status);
        const canHardDelete = isSandbox || (!isAlipayOnline && !['paid', 'partial_refunded', 'refunded'].includes(o.status));

        const badge =
          o.status === 'paid'
            ? (isSandbox
              ? '<span class="status-pill st-pending">测试模拟放行</span>'
              : isAlipayOnline
              ? '<span class="status-pill st-paid">自动验签放行</span>'
              : '<span class="status-pill st-paid">已人工放行</span>')
            : o.status === 'refunded'
            ? '<span class="status-pill st-rejected">已全额退款</span>'
            : o.status === 'partial_refunded'
            ? '<span class="status-pill st-waiting">部分退款</span>'
            : o.status === 'closed'
            ? '<span class="status-pill st-pending">已关闭</span>'
            : isWaiting
            ? '<span class="status-pill st-waiting">顾客已提交付款 · 待核验</span>'
            : o.status === 'rejected'
            ? '<span class="status-pill st-rejected">已驳回</span>'
            : '<span class="status-pill st-pending">未付款</span>';

        const chLabel = isAlipayOnline
          ? `支付宝在线支付${o.alipayMode === 'sandbox' ? ' (沙箱测试)' : ' (自动放行)'}`
          : (o.channel === 'wechat'
            ? (isSandbox ? '微信模拟付款（测试单，不计营业额）' : '微信收款码（人工放行）')
            : (isSandbox ? '模拟付款（测试单，不计营业额）' : '支付宝扫码（历史旧单）'));
        const proofLink = o.hasProofImage
          ? `<button type="button" class="proof-view-btn" data-view-proof="${esc(o.orderId)}">查看付款截图 ↗</button>`
          : '';

        const refundsList = Array.isArray(o.refunds) ? o.refunds : [];
        const confirmedLedgerYuan = refundsList
          .filter(r => r.status === 'REFUND_SUCCESS')
          .reduce((sum, r) => sum + Number(r.amount || 0), 0);
        const inFlightLedgerYuan = refundsList
          .filter(r => ['PENDING_QUERY', 'REQUESTING'].includes(r.status))
          .reduce((sum, r) => sum + Number(r.amount || 0), 0);
        const committedRefundYuan = Math.max(confirmedLedgerYuan, Number(o.refundedAmount || 0)) + inFlightLedgerYuan;
        const remainingRefundable = Math.max(0, Number(o.amount || 0) - committedRefundYuan);

        let actions = '';
        if (isAlipayOnline) {
          if (o.status === 'paid' || o.status === 'partial_refunded') {
            actions = `
              <button type="button" class="btn btn-outline btn-xs" data-copy="${esc(o.studioUrl)}" title="仅原下单浏览器可打开">复制配置台链接</button>
              ${remainingRefundable >= 0.01 ? `<button type="button" class="btn btn-danger btn-xs" data-alipay-refund="${esc(o.orderId)}" data-amount="${esc(remainingRefundable.toFixed(2))}">发起新退款</button>` : ''}
            `;
          } else if (o.status === 'refunded') {
            actions = '';
          } else if (o.status === 'pending') {
            actions = `
              <button type="button" class="btn btn-outline btn-xs" data-alipay-query="${esc(o.orderId)}">查单同步</button>
              <button type="button" class="btn btn-danger btn-xs" data-alipay-close="${esc(o.orderId)}">关闭交易</button>
            `;
          } else {
            actions = `<button type="button" class="btn btn-outline btn-xs" data-alipay-query="${esc(o.orderId)}">查询状态</button>`;
          }
        } else {
          actions =
            o.status === 'paid'
              ? `<button type="button" class="btn btn-outline btn-xs" data-copy="${esc(o.studioUrl)}" title="仅原下单浏览器可打开">复制配置台链接</button>`
              : `<button type="button" class="btn btn-success btn-xs" data-approve="${esc(o.orderId)}">确认收款并放行</button>
                 <button type="button" class="btn btn-danger btn-xs" data-reject="${esc(o.orderId)}">驳回</button>`;
        }

        if (isProdAlipayArchivable) {
          actions += `<button type="button" class="btn btn-ghost btn-xs" data-del-order="${esc(o.orderId)}" data-archive-only="1">关单并归档</button>`;
        } else if (canHardDelete) {
          actions += `<button type="button" class="btn btn-ghost btn-xs" data-del-order="${esc(o.orderId)}">删除记录</button>`;
        }

        const refundsHtml = isAlipayOnline && refundsList.length
          ? `<div class="oc-refunds">${refundsList
              .map(r => {
                const rBadge =
                  r.status === 'REFUND_SUCCESS'
                    ? '<span class="status-pill st-paid">已到账</span>'
                    : r.status === 'FAILED'
                    ? '<span class="status-pill st-rejected">失败</span>'
                    : '<span class="status-pill st-waiting">待确认 / 处理中</span>';
                const canRetry = r.status !== 'REFUND_SUCCESS';
                return `
                  <div class="oc-refund-row">
                    <div class="oc-refund-info">
                      <strong>退 ¥${esc(Number(r.amount || 0).toFixed(2))}</strong>
                      <code>${esc(r.outRequestNo)}</code>
                      ${rBadge}
                      ${r.reason ? `<span>${esc(r.reason)}</span>` : ''}
                    </div>
                    <div class="oc-refund-actions">
                      <button type="button" class="btn btn-outline btn-xs" data-alipay-refund-query="${esc(o.orderId)}" data-out-request-no="${esc(r.outRequestNo)}">查询此笔退款</button>
                      ${canRetry ? `<button type="button" class="btn btn-danger btn-xs" data-alipay-refund-retry="${esc(o.orderId)}" data-out-request-no="${esc(r.outRequestNo)}" data-amount="${esc(r.amount)}" data-reason="${esc(r.reason || '商家后台退款')}">按原退款号重试</button>` : ''}
                    </div>
                  </div>
                `;
              })
              .join('')}</div>`
          : '';

        return `
          <div class="order-card ${isWaiting ? 'is-proof-waiting' : ''}">
            <div>
              <div class="oc-title">
                <strong>${esc(o.currency || '¥')}${Number(o.amount).toFixed(2)}</strong>
                <span class="oc-code">${esc(formatTemplateBadge(o.template))}</span>
                <span>${chLabel}</span>
                ${isAlipayOnline ? '' : `<span class="oc-code">备注码 ${esc(o.payCode)}</span>`}
                ${badge}
              </div>
              <div class="oc-meta">
                <span>订单号：${esc(o.orderId)}</span>
                ${o.alipayTradeNo ? `<span>支付宝交易号：${esc(o.alipayTradeNo)}</span>` : ''}
                ${o.refundedAmount && Number(o.refundedAmount) > 0 ? `<span>累计已退：¥${esc(o.refundedAmount)}</span>` : ''}
                <span>时间：${esc(formatTime(o.createdAt))}</span>
                ${o.buyerNote ? `<span>顾客备注：<strong>${esc(o.buyerNote)}</strong></span>` : ''}
                ${proofLink}
              </div>
            </div>
            <div class="oc-actions">${actions}</div>
            ${refundsHtml}
          </div>
        `;
      })
      .join('');

    list.querySelectorAll('[data-view-proof]').forEach(btn => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const res = await fetch(`/api/orders/${encodeURIComponent(btn.dataset.viewProof)}/proof`, {
            headers: { 'x-admin-token': adminToken }
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || '无法加载付款截图');
          }
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          window.open(url, '_blank', 'noopener');
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch (err) {
          alert(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-approve]').forEach(btn => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api(`/api/admin/orders/${encodeURIComponent(btn.dataset.approve)}/approve`, { method: 'POST' });
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-reject]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const reason = prompt('可选填写驳回原因（将展示给顾客）：', '暂未查到该笔转账，请核对备注码或联系商家确认。');
        if (reason === null) return;
        btn.disabled = true;
        try {
          await api(`/api/admin/orders/${encodeURIComponent(btn.dataset.reject)}/reject`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason })
          });
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-del-order]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const isArchive = btn.dataset.archiveOnly === '1';
        const msg = isArchive
          ? `确定先向支付宝确认关单并归档订单 ${btn.dataset.delOrder} 吗？（订单号将保留在归档记录中用于对账）`
          : `确定删除订单记录 ${btn.dataset.delOrder} 吗？`;
        if (!confirm(msg)) return;
        btn.disabled = true;
        try {
          await api(`/api/admin/orders/${encodeURIComponent(btn.dataset.delOrder)}`, { method: 'DELETE' });
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-copy]').forEach(btn => {
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(btn.dataset.copy);
          const old = btn.textContent;
          btn.textContent = '已复制 ✓';
          setTimeout(() => { btn.textContent = old; }, 1400);
        } catch {
          prompt('请手动复制配置台链接：', btn.dataset.copy);
        }
      });
    });

    list.querySelectorAll('[data-alipay-query]').forEach(btn => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const data = await api(`/api/alipay/orders/${encodeURIComponent(btn.dataset.alipayQuery)}/query`);
          alert(`支付宝查单结果：${data.businessState}（${data.tradeStatus || data.subMsg || '无交易记录'}）`);
          await loadDashboard();
        } catch (err) {
          alert(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-alipay-close]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm(`确认关闭未支付订单 ${btn.dataset.alipayClose}？关闭后将无法继续付款。`)) return;
        btn.disabled = true;
        try {
          await api(`/api/alipay/orders/${encodeURIComponent(btn.dataset.alipayClose)}/close`, { method: 'POST' });
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-alipay-refund]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const defaultAmt = Number(btn.dataset.amount || 0).toFixed(2);
        const amt = prompt('请输入退款金额（单位：元，精确到两位小数；全额退款将同时作废未发布通行证）：', defaultAmt);
        if (amt === null) return;
        const reason = prompt('退款原因（选填）：', '商家后台退款');
        if (reason === null) return;
        btn.disabled = true;
        try {
          const data = await api(`/api/admin/alipay/orders/${encodeURIComponent(btn.dataset.alipayRefund)}/refund`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refundAmount: amt.trim(), refundReason: reason.trim() })
          });
          alert(data.message || '退款请求已提交');
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-alipay-refund-query]').forEach(btn => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const outNo = btn.dataset.outRequestNo || '';
          const qs = outNo ? `?out_request_no=${encodeURIComponent(outNo)}` : '';
          const data = await api(`/api/admin/alipay/orders/${encodeURIComponent(btn.dataset.alipayRefundQuery)}/refund-query${qs}`);
          alert(`退款查询结果：${data.refundStatus || data.subMsg || '待确认'}（退款号：${data.outRequestNo}）`);
          await loadDashboard();
        } catch (err) {
          alert(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-alipay-refund-retry]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const orderId = btn.dataset.alipayRefundRetry;
        const outRequestNo = btn.dataset.outRequestNo;
        const amount = btn.dataset.amount;
        const reason = btn.dataset.reason || '商家后台退款';
        if (!confirm(`确定复用原退款号 ${outRequestNo} 重试退款 ¥${Number(amount).toFixed(2)} 吗？（严格幂等，不会重复退款）`)) return;
        btn.disabled = true;
        try {
          const data = await api(`/api/admin/alipay/orders/${encodeURIComponent(orderId)}/refund`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ outRequestNo, refundAmount: amount, refundReason: reason })
          });
          alert(data.message || '重试退款请求已提交');
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });
  }

  function renderCodes(codes) {
    const wrap = $('#codes-table-wrap');
    if (!codes.length) {
      wrap.innerHTML = '<div class="empty-state">暂无兑换码，可在上方一键批量生成。</div>';
      return;
    }
    wrap.innerHTML = `
      <table>
        <thead><tr><th>兑换码</th><th>适用款式</th><th>批次备注</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
        <tbody>
          ${codes
            .map(
              c => `
            <tr>
              <td><code>${esc(c.code)}</code></td>
              <td>${esc(formatTemplateBadge(c.template || ((String(c.code || '').startsWith('B-') || String(c.code || '').startsWith('LETTER-')) ? 'letter' : 'party')))}</td>
              <td>${esc(c.note || '—')}</td>
              <td>${c.usedAt ? `<span class="status-pill st-pending">已使用 (${esc(formatTime(c.usedAt))})</span>` : '<span class="status-pill st-paid">未使用</span>'}</td>
              <td>${esc(formatTime(c.createdAt))}</td>
              <td>
                <div class="row-actions">
                  <button type="button" class="btn btn-outline btn-xs" data-copy-code="${esc(c.code)}">复制</button>
                  ${c.usedAt ? '' : `<button type="button" class="btn btn-danger btn-xs" data-del-code="${esc(c.code)}">删除</button>`}
                </div>
              </td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-copy-code]').forEach(btn => {
      btn.addEventListener('click', async () => {
        await navigator.clipboard.writeText(btn.dataset.copyCode).catch(() => {});
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = '复制'; }, 1200);
      });
    });

    wrap.querySelectorAll('[data-del-code]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm(`确认删除未使用的兑换码 ${btn.dataset.delCode}？`)) return;
        await api(`/api/admin/codes/${encodeURIComponent(btn.dataset.delCode)}`, { method: 'DELETE' });
        await loadDashboard();
      });
    });
  }

  function renderSites(sites) {
    const wrap = $('#sites-table-wrap');
    if (!sites.length) {
      wrap.innerHTML = '<div class="empty-state">还没有已发布的专属生日网址。</div>';
      return;
    }
    wrap.innerHTML = `
      <table>
        <thead><tr><th>专属链接</th><th>款式</th><th>寿星称呼</th><th>主题</th><th>浏览量</th><th>发布时间</th><th>操作</th></tr></thead>
        <tbody>
          ${sites
            .map(
              s => `
            <tr>
              <td><a href="${esc(s.fullUrl)}" target="_blank" rel="noopener" class="slug-link">/p/${esc(s.slug)}</a></td>
              <td>${esc(formatTemplateBadge(s.template))}</td>
              <td>${esc(s.recipient)}</td>
              <td>${esc(formatThemeLabel(s.theme, s.template))}</td>
              <td class="tabular">${Number(s.views || 0)}</td>
              <td class="tabular">${esc(formatTime(s.publishedAt || s.updatedAt))}</td>
              <td>
                <div class="row-actions">
                  <a href="${esc(s.fullUrl)}" target="_blank" rel="noopener" class="btn btn-outline btn-xs">访问 ↗</a>
                  <button type="button" class="btn btn-danger btn-xs" data-del-site="${esc(s.slug)}">下架</button>
                </div>
              </td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-del-site]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm(`确定下架专属网站 /p/${btn.dataset.delSite} 吗？下架后该链接将永久停用且不可被其他用户复用。`)) return;
        await api(`/api/admin/sites/${encodeURIComponent(btn.dataset.delSite)}`, { method: 'DELETE' });
        await loadDashboard();
      });
    });
  }

  const FEEDBACK_CAT_LABELS = {
    usage: '使用疑问',
    payment: '支付与订单',
    template: '模板体验',
    bug: '页面异常',
    suggestion: '功能建议',
    other: '其他问题'
  };

  function renderFeedbacks(feedbacks) {
    latestFeedbacks = Array.isArray(feedbacks) ? feedbacks : [];
    const list = $('#feedback-list');
    if (!list) return;
    const filtered = latestFeedbacks.filter(item => {
      if (activeFeedbackFilter === 'open') return item.status !== 'resolved';
      if (activeFeedbackFilter === 'resolved') return item.status === 'resolved';
      return true;
    });

    if (!filtered.length) {
      const msg =
        activeFeedbackFilter === 'open'
          ? '目前没有待处理的顾客反馈。'
          : activeFeedbackFilter === 'resolved'
          ? '暂无已处理的反馈记录。'
          : '还没有收到顾客反馈。顾客在主页底部的「意见反馈」中提交的问题会实时出现在这里。';
      list.innerHTML = `<div class="empty-state">${msg}</div>`;
      return;
    }

    list.innerHTML = filtered
      .map(f => {
        const isResolved = f.status === 'resolved';
        const catLabel = FEEDBACK_CAT_LABELS[f.category] || '其他问题';
        const statusPill = isResolved
          ? '<span class="status-pill st-paid">已处理</span>'
          : '<span class="status-pill st-waiting">待处理</span>';
        return `
          <article class="feedback-card ${isResolved ? 'is-resolved' : 'is-open'}">
            <div class="fb-body">
              <div class="fb-head">
                <span class="fb-cat">${esc(catLabel)}</span>
                ${statusPill}
                <span class="fb-meta-item">编号：<code>${esc(f.id)}</code></span>
                <span class="fb-meta-item">提交时间：${esc(formatTime(f.createdAt))}</span>
                ${f.page ? `<span class="fb-meta-item">来源：${esc(f.page)}</span>` : ''}
              </div>
              <p class="fb-msg">${esc(f.message)}</p>
              <div class="fb-meta-row">
                <span>联系方式：<strong>${esc(f.contact || '顾客未留联系方式')}</strong></span>
                ${f.resolvedAt ? `<span>处理时间：${esc(formatTime(f.resolvedAt))}</span>` : ''}
              </div>
              ${f.adminNote ? `<p class="fb-note">商家备注：${esc(f.adminNote)}</p>` : ''}
            </div>
            <div class="fb-actions">
              <button type="button" class="btn ${isResolved ? 'btn-outline' : 'btn-success'} btn-xs" data-fb-toggle="${esc(f.id)}" data-next-status="${isResolved ? 'open' : 'resolved'}">
                ${isResolved ? '重新标为待处理' : '标记已处理'}
              </button>
              <button type="button" class="btn btn-outline btn-xs" data-fb-note="${esc(f.id)}" data-current-note="${esc(f.adminNote || '')}">备注</button>
              <button type="button" class="btn btn-ghost btn-xs" data-fb-del="${esc(f.id)}">删除</button>
            </div>
          </article>
        `;
      })
      .join('');

    list.querySelectorAll('[data-fb-toggle]').forEach(btn => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api(`/api/admin/feedback/${encodeURIComponent(btn.dataset.fbToggle)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: btn.dataset.nextStatus })
          });
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-fb-note]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const note = prompt('填写商家跟进备注（仅后台可见）：', btn.dataset.currentNote || '');
        if (note === null) return;
        btn.disabled = true;
        try {
          await api(`/api/admin/feedback/${encodeURIComponent(btn.dataset.fbNote)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ adminNote: note.trim() })
          });
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });

    list.querySelectorAll('[data-fb-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm(`确定删除这条反馈记录（${btn.dataset.fbDel}）吗？`)) return;
        btn.disabled = true;
        try {
          await api(`/api/admin/feedback/${encodeURIComponent(btn.dataset.fbDel)}`, { method: 'DELETE' });
          await loadDashboard();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });
  }

  let initialSettingsLoaded = false;

  async function loadDashboard(isSilentPoll = false) {
    try {
      const data = await api('/api/admin/dashboard');
      const m = data.metrics;
      $('#m-revenue').textContent = `${data.settings.currency || '¥'}${Number(m.totalRevenue || 0).toFixed(2)}`;
      $('#m-pending').textContent = String(m.proofWaitingCount || 0);
      $('#m-sites').textContent = String(m.publishedSiteCount || 0);
      $('#m-codes').textContent = String(m.unusedCodesCount || 0);

      $('#kpi-pending-card').classList.toggle('has-pending', m.proofWaitingCount > 0);
      const badge = $('#orders-badge');
      badge.textContent = String(m.proofWaitingCount);
      badge.hidden = m.proofWaitingCount <= 0;

      const fbBadge = $('#feedback-badge');
      if (fbBadge) {
        const openFb = Number(m.openFeedbackCount || 0);
        fbBadge.textContent = String(openFb);
        fbBadge.hidden = openFb <= 0;
      }

      const secBanner = $('#admin-security-banner');
      if (secBanner) {
        if (data.securityWarning) {
          secBanner.textContent = data.securityWarning;
          secBanner.hidden = false;
        } else {
          secBanner.hidden = true;
        }
      }

      renderAlipayStatus(data.alipayOnline);
      if (!isSilentPoll || !initialSettingsLoaded) {
        renderSettings(data.settings);
        initialSettingsLoaded = true;
      }
      renderOrders(data.orders);
      renderCodes(data.redeemCodes);
      renderSites(data.sites);
      renderFeedbacks(data.feedbacks || []);
    } catch {
      // handled by api()
    }
  }

  function startAutoRefresh() {
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      if (!document.hidden && adminToken) loadDashboard(true);
    }, 5000);
  }

  // ==================== UPLOAD QR CODES ====================

  async function handleQrUpload(channel, inputEl) {
    const file = inputEl.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('qrImage', file);
    try {
      const data = await api(`/api/admin/upload-qr?channel=${channel}`, {
        method: 'POST',
        body: fd
      });
      renderQrPreview(channel, data.url);
      $('#settings-status').textContent = `${channel === 'wechat' ? '微信' : '支付宝'}收款码已更新并立即生效！`;
    } catch (err) {
      alert(err.message);
    } finally {
      inputEl.value = '';
    }
  }

  const uploadAlipayEl = $('#upload-alipay-qr');
  if (uploadAlipayEl) uploadAlipayEl.addEventListener('change', e => handleQrUpload('alipay', e.target));
  $('#upload-wechat-qr').addEventListener('change', e => handleQrUpload('wechat', e.target));

  // ==================== SAVE SETTINGS ====================

  $('#settings-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#save-settings-btn');
    btn.disabled = true;
    $('#settings-status').textContent = '保存中…';
    try {
      const payload = {
        merchantName: $('#set-merchant-name').value.trim(),
        price: Number($('#set-price').value),
        letterPrice: $('#set-letter-price') ? Number($('#set-letter-price').value) : undefined,
        tagline: $('#set-tagline').value.trim(),
        wechatAccountHint: $('#set-wechat-hint').value.trim(),
        sandboxMode: $('#set-sandbox-mode').checked,
        newPassword: $('#set-new-password').value.trim() || undefined
      };
      const alipayHintEl = $('#set-alipay-hint');
      if (alipayHintEl) payload.alipayAccountHint = alipayHintEl.value.trim();

      await api('/api/admin/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      $('#set-new-password').value = '';
      $('#settings-status').textContent = '设置已保存！主页价格与收款信息已实时生效。';
      await loadDashboard();
    } catch (err) {
      $('#settings-status').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // ==================== GENERATE CODES ====================

  $('#generate-codes-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const data = await api('/api/admin/codes/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template: $('#gen-template') ? $('#gen-template').value : 'party',
          count: Number($('#gen-count').value) || 5,
          note: $('#gen-note').value.trim()
        })
      });
      $('#new-codes-text').value = data.created.map(c => c.code).join('\n');
      $('#newly-generated-box').hidden = false;
      await loadDashboard();
    } catch (err) {
      alert(err.message);
    }
  });

  $('#copy-new-codes').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('#new-codes-text').value).catch(() => {});
    $('#copy-new-codes').textContent = '已复制 ✓';
    setTimeout(() => { $('#copy-new-codes').textContent = '复制全部'; }, 1500);
  });

  // ==================== BOOT ====================

  async function boot() {
    if (!adminToken) {
      showLogin();
      return;
    }
    try {
      showDashboard();
      await loadDashboard();
      startAutoRefresh();
    } catch {
      showLogin();
    }
  }

  boot();
})();
