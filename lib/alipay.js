'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AlipaySdk } = require('alipay-sdk');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ENV_FILE_PATH = path.join(PROJECT_ROOT, '.env');
const SANDBOX_CONFIG_PATH = path.join(PROJECT_ROOT, '.alipay-sandbox.json');
const SANDBOX_GATEWAY = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
const PROD_GATEWAY = 'https://openapi.alipay.com/gateway.do';

const PLACEHOLDER_RE = /your-domain\.com|PLACEHOLDER|<--|请填写|example\.com/i;

function readDotEnvFile() {
  const vars = {};
  try {
    const stat = fs.lstatSync(ENV_FILE_PATH);
    if (stat.isSymbolicLink() || !stat.isFile()) return vars;
    const raw = fs.readFileSync(ENV_FILE_PATH, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      vars[key] = val;
    }
  } catch {
    // .env is optional
  }
  return vars;
}

function getEnvVar(name, fallback = '') {
  const direct = process.env[name];
  if (typeof direct === 'string' && direct.trim() !== '') return direct.trim();
  const fromFile = readDotEnvFile()[name];
  if (typeof fromFile === 'string' && fromFile.trim() !== '') return fromFile.trim();
  return fallback;
}

function readRegularTextFile(filePath, label) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new Error(`${label} 文件不存在`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} 必须为普通文件，拒绝读取符号链接`);
  }
  return fs.readFileSync(filePath, 'utf8').trim();
}

function formatAlipayTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function normalizeAmountText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  const match = text.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const whole = BigInt(match[1]).toString();
  const frac = (match[2] || '').padEnd(2, '0');
  return `${whole}.${frac}`;
}

function amountToCents(value) {
  const norm = normalizeAmountText(value);
  if (!norm) return null;
  const [whole, frac] = norm.split('.');
  return BigInt(whole) * 100n + BigInt(frac);
}

function centsToAmountText(cents) {
  const n = BigInt(cents);
  if (n < 0n) throw new Error('金额不能为负数');
  const whole = n / 100n;
  const frac = n % 100n;
  return `${whole.toString()}.${frac.toString().padStart(2, '0')}`;
}

function amountEquals(expected, actual) {
  const e = normalizeAmountText(expected);
  const a = normalizeAmountText(actual);
  return e !== null && e === a;
}

function validateHttpUrl(raw, label) {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  if (/\s/.test(trimmed) || PLACEHOLDER_RE.test(trimmed)) {
    throw new Error(`${label} 包含非法空格或占位地址`);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} 不是有效的 URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} 必须使用 http 或 https 协议`);
  }
  return parsed.toString();
}

function getAlipayMode() {
  const envVal = getEnvVar('ALIPAY_ENV', 'sandbox').toLowerCase();
  if (envVal === 'production' || envVal === 'prod') return 'production';
  if (envVal === 'sandbox' || envVal === '') return 'sandbox';
  throw new Error(`不支持的 ALIPAY_ENV 配置：${envVal}（仅允许 sandbox 或 production）`);
}

function readRegularJsonFile(filePath) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new Error('沙箱配置文件不存在，请先完成沙箱配置准备');
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('沙箱配置文件必须为普通文件，拒绝读取符号链接');
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function getDefaultReturnUrl() {
  const envReturn = getEnvVar('ALIPAY_RETURN_URL');
  if (envReturn) return validateHttpUrl(envReturn, 'ALIPAY_RETURN_URL');
  const port = Number(getEnvVar('PORT')) || 3000;
  return `http://localhost:${port}/payment/alipay/return`;
}

function getOptionalNotifyUrl() {
  const raw = getEnvVar('ALIPAY_NOTIFY_URL');
  if (!raw) return '';
  return validateHttpUrl(raw, 'ALIPAY_NOTIFY_URL');
}

function loadSandboxConfig() {
  const data = readRegularJsonFile(SANDBOX_CONFIG_PATH);
  const appEntry = Array.isArray(data.appIds) && data.appIds[0] ? data.appIds[0] : {};
  const appId = String(appEntry.appId || '').trim();
  // Node.js SDK MUST use PKCS#1 raw private key (appPrivatePkcsKey), never manual PEM wrapping or conversion
  const privateKey = String(appEntry.appPrivatePkcsKey || data.appPrivatePkcsKey || '').trim();
  const alipayPublicKey = String(appEntry.alipayPublicKey || data.alipayPublicKey || '').trim();
  const sellerId = String(data.sandboxAccounts?.partner?.userId || '').trim();
  const sellerEmail = String(data.sandboxAccounts?.partner?.email || '').trim();

  if (!appId || !privateKey || !alipayPublicKey || !sellerId) {
    throw new Error('沙箱配置缺少必需字段（appId / appPrivatePkcsKey / alipayPublicKey / partner.userId）');
  }

  return {
    mode: 'sandbox',
    source: 'sandbox-file',
    configPath: SANDBOX_CONFIG_PATH,
    appId,
    privateKey,
    alipayPublicKey,
    sellerId,
    sellerEmail,
    gateway: SANDBOX_GATEWAY,
    signType: 'RSA2',
    keyType: 'PKCS1',
    returnUrl: getDefaultReturnUrl(),
    notifyUrl: getOptionalNotifyUrl()
  };
}

function loadProductionConfig() {
  const appId = getEnvVar('ALIPAY_APP_ID');
  // Production private key must be raw PKCS#1 string matching Node.js SDK (no manual PEM headers/footers)
  const privateKey = getEnvVar('ALIPAY_PRIVATE_KEY');
  const publicKeyFile = getEnvVar('ALIPAY_PUBLIC_KEY_FILE');
  const alipayPublicKey = getEnvVar('ALIPAY_PUBLIC_KEY')
    || (publicKeyFile ? readRegularTextFile(publicKeyFile, 'ALIPAY_PUBLIC_KEY_FILE') : '');
  const sellerId = getEnvVar('ALIPAY_SELLER_ID');
  const sellerEmail = getEnvVar('ALIPAY_SELLER_EMAIL');
  const gateway = validateHttpUrl(
    getEnvVar('ALIPAY_GATEWAY', PROD_GATEWAY),
    'ALIPAY_GATEWAY'
  );
  const returnUrl = getDefaultReturnUrl();
  const notifyUrl = getOptionalNotifyUrl();

  const requiredFields = [
    ['ALIPAY_APP_ID', appId],
    ['ALIPAY_PRIVATE_KEY', privateKey],
    ['ALIPAY_PUBLIC_KEY', alipayPublicKey]
  ];
  for (const [name, val] of requiredFields) {
    if (!val || PLACEHOLDER_RE.test(val)) {
      throw new Error(`生产配置缺少或包含无效占位值：${name}`);
    }
  }
  if (notifyUrl && !sellerId && !sellerEmail) {
    throw new Error('启用异步通知时需设置 ALIPAY_SELLER_ID 或 ALIPAY_SELLER_EMAIL 以完成收款归属校验');
  }

  return {
    mode: 'production',
    source: 'env',
    configPath: null,
    appId,
    privateKey,
    alipayPublicKey,
    sellerId,
    sellerEmail,
    gateway,
    signType: 'RSA2',
    keyType: 'PKCS1',
    returnUrl,
    notifyUrl
  };
}

function loadActiveAlipayConfig() {
  const mode = getAlipayMode();
  return mode === 'production' ? loadProductionConfig() : loadSandboxConfig();
}

function createAlipayClient(config) {
  const cfg = config || loadActiveAlipayConfig();
  return new AlipaySdk({
    appId: cfg.appId,
    privateKey: cfg.privateKey,
    alipayPublicKey: cfg.alipayPublicKey,
    gateway: cfg.gateway,
    signType: 'RSA2',
    keyType: 'PKCS1',
    camelcase: false,
    timeout: 15000
  });
}

function findConfigByAppId(appId) {
  const target = String(appId || '').trim();
  if (!target) return null;
  try {
    const cfg = loadActiveAlipayConfig();
    return cfg.appId === target ? cfg : null;
  } catch {
    return null;
  }
}

function isLocalUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function getProductionReadiness(cfg, resolvedReturnUrl, requestOrigin) {
  if (!cfg || cfg.mode !== 'production') {
    return { readyForPublic: true, isPublicRequest: false, issues: [] };
  }
  const issues = [];
  let returnParsed = null;
  try {
    returnParsed = resolvedReturnUrl ? new URL(resolvedReturnUrl) : null;
  } catch {
    returnParsed = null;
  }
  if (!returnParsed || returnParsed.protocol !== 'https:' || isLocalUrl(resolvedReturnUrl)) {
    issues.push('ALIPAY_RETURN_URL 需为公网 HTTPS 地址（当前仍指向本机或非 HTTPS）');
  }
  let notifyParsed = null;
  try {
    notifyParsed = cfg.notifyUrl ? new URL(cfg.notifyUrl) : null;
  } catch {
    notifyParsed = null;
  }
  if (!notifyParsed || notifyParsed.protocol !== 'https:' || isLocalUrl(cfg.notifyUrl)) {
    issues.push('未配置公网 HTTPS 异步通知地址 ALIPAY_NOTIFY_URL');
  }
  if (!cfg.sellerId && !cfg.sellerEmail) {
    issues.push('未配置收款方归属标识 ALIPAY_SELLER_ID（或 ALIPAY_SELLER_EMAIL）');
  }

  const requirePublicFlag = getEnvVar('ALIPAY_REQUIRE_PUBLIC_HTTPS', '').toLowerCase() === 'true';
  const configuredPublicBase = getEnvVar('PUBLIC_BASE_URL', '');
  const hasPublicBase = Boolean(configuredPublicBase && !isLocalUrl(configuredPublicBase));
  const isPublicRequest = requirePublicFlag || hasPublicBase || Boolean(requestOrigin && !isLocalUrl(requestOrigin));
  return {
    readyForPublic: issues.length === 0,
    isPublicRequest,
    issues
  };
}

function getPublicAlipayStatus(requestOrigin) {
  try {
    const cfg = loadActiveAlipayConfig();
    const resolvedReturnUrl = resolveReturnUrl(cfg, requestOrigin);
    const readiness = getProductionReadiness(cfg, resolvedReturnUrl, requestOrigin);
    const maskedAppId = cfg.appId.length > 8
      ? `${cfg.appId.slice(0, 4)}****${cfg.appId.slice(-4)}`
      : '****';
    if (cfg.mode === 'production' && readiness.isPublicRequest && !readiness.readyForPublic) {
      return {
        enabled: false,
        mode: cfg.mode,
        gateway: cfg.gateway,
        appIdMasked: maskedAppId,
        returnUrl: resolvedReturnUrl,
        hasNotifyUrl: Boolean(cfg.notifyUrl),
        publicReady: false,
        readinessIssues: readiness.issues,
        error: `公网生产环境缺少必填支付宝配置：${readiness.issues.join('；')}`
      };
    }
    return {
      enabled: true,
      mode: cfg.mode,
      gateway: cfg.gateway,
      appIdMasked: maskedAppId,
      returnUrl: resolvedReturnUrl,
      hasNotifyUrl: Boolean(cfg.notifyUrl),
      publicReady: readiness.readyForPublic,
      readinessIssues: readiness.issues
    };
  } catch (err) {
    return {
      enabled: false,
      mode: getAlipayModeSafe(),
      publicReady: false,
      readinessIssues: [err.message],
      error: err.message
    };
  }
}

function getAlipayModeSafe() {
  try {
    return getAlipayMode();
  } catch {
    return 'unknown';
  }
}

function resolveReturnUrl(cfg, requestOrigin) {
  const envReturn = getEnvVar('ALIPAY_RETURN_URL');
  if (envReturn) return validateHttpUrl(envReturn, 'ALIPAY_RETURN_URL');
  const publicBase = getEnvVar('PUBLIC_BASE_URL');
  if (publicBase) {
    return validateHttpUrl(`${String(publicBase).replace(/\/+$/, '')}/payment/alipay/return`, 'PUBLIC_BASE_URL');
  }
  if (requestOrigin) {
    return validateHttpUrl(`${String(requestOrigin).replace(/\/+$/, '')}/payment/alipay/return`, 'return_url');
  }
  return cfg.returnUrl;
}

/**
 * 1. 统一收单下单并支付页面接口 (alipay.trade.page.pay)
 * PC 网页与手机浏览器/H5 统一接口，必须使用 pageExec('alipay.trade.page.pay', 'POST', ...)
 */
function createPagePayForm({ outTradeNo, totalAmount, subject, requestOrigin }) {
  const cfg = loadActiveAlipayConfig();
  const sdk = createAlipayClient(cfg);
  const amountText = normalizeAmountText(totalAmount);
  if (!amountText || amountToCents(amountText) < 1n) {
    throw new Error('订单金额无效，必须精确到小数点后两位且不小于 0.01 元');
  }
  const returnUrl = resolveReturnUrl(cfg, requestOrigin);
  const readiness = getProductionReadiness(cfg, returnUrl, requestOrigin);
  if (cfg.mode === 'production' && readiness.isPublicRequest && !readiness.readyForPublic) {
    throw new Error(`公网生产环境尚未完成支付宝配置（${readiness.issues.join('；')}），已暂停拉起收银台以防付款后无法自动解锁。`);
  }
  const requestOptions = {
    returnUrl,
    bizContent: {
      out_trade_no: String(outTradeNo).trim(),
      total_amount: amountText,
      subject: String(subject || '专属生日网站定制通行证').trim().slice(0, 120),
      product_code: 'FAST_INSTANT_TRADE_PAY'
    }
  };
  // notify_url 可选；未配置公网地址时省略该字段，禁止传 undefined / 空字符串 / 占位 URL
  if (cfg.notifyUrl) {
    requestOptions.notifyUrl = cfg.notifyUrl;
  }

  const paymentHtml = sdk.pageExec('alipay.trade.page.pay', 'POST', requestOptions);
  return {
    paymentHtml,
    returnUrl,
    hasNotifyUrl: Boolean(cfg.notifyUrl),
    mode: cfg.mode,
    outTradeNo: requestOptions.bizContent.out_trade_no,
    totalAmount: amountText
  };
}

function mapTradeBusinessState(result) {
  if (!result || typeof result !== 'object') return 'UNKNOWN';
  if (result.code === '10000') {
    const statusMap = {
      TRADE_SUCCESS: 'PAID',
      TRADE_FINISHED: 'PAID',
      WAIT_BUYER_PAY: 'PENDING_PAYMENT',
      TRADE_CLOSED: 'CLOSED'
    };
    return statusMap[result.trade_status] || 'UNKNOWN';
  }
  if (result.code === '40004' && result.sub_code === 'ACQ.TRADE_NOT_EXIST') {
    return 'PENDING_PAYMENT';
  }
  return 'UNKNOWN';
}

/**
 * 2. 统一收单交易查询接口 (alipay.trade.query)
 * 优先使用 trade_no（若同时存在），严格对响应验签并显式映射业务状态
 */
async function queryTrade({ outTradeNo, tradeNo }) {
  const cfg = loadActiveAlipayConfig();
  const sdk = createAlipayClient(cfg);
  const bizContent = {};
  if (tradeNo) {
    bizContent.trade_no = String(tradeNo).trim();
  } else if (outTradeNo) {
    bizContent.out_trade_no = String(outTradeNo).trim();
  } else {
    throw new Error('查询交易必须提供 outTradeNo 或 tradeNo');
  }

  const result = await sdk.exec('alipay.trade.query', { bizContent }, { validateSign: true });
  const businessState = mapTradeBusinessState(result);
  return {
    config: { appId: cfg.appId, sellerId: cfg.sellerId, sellerEmail: cfg.sellerEmail, mode: cfg.mode },
    code: result.code || '',
    msg: result.msg || '',
    subCode: result.sub_code || '',
    subMsg: result.sub_msg || '',
    tradeNo: result.trade_no || '',
    outTradeNo: result.out_trade_no || '',
    tradeStatus: result.trade_status || '',
    totalAmount: result.total_amount || '',
    buyerPayAmount: result.buyer_pay_amount || '',
    sendPayDate: result.send_pay_date || '',
    businessState
  };
}

/**
 * 3. 统一收单交易关闭接口 (alipay.trade.close)
 * 仅用于关闭未付款交易；两者同时存在时优先 trade_no
 */
async function closeTrade({ outTradeNo, tradeNo }) {
  const cfg = loadActiveAlipayConfig();
  const sdk = createAlipayClient(cfg);
  const bizContent = {};
  if (tradeNo) {
    bizContent.trade_no = String(tradeNo).trim();
  } else if (outTradeNo) {
    bizContent.out_trade_no = String(outTradeNo).trim();
  } else {
    throw new Error('关闭交易必须提供 outTradeNo 或 tradeNo');
  }

  const result = await sdk.exec('alipay.trade.close', { bizContent }, { validateSign: true });
  // Only 10000 or ACQ.TRADE_NOT_EXIST guarantees no active open trade.
  // ACQ.TRADE_STATUS_ERROR can occur when the buyer ALREADY paid (TRADE_SUCCESS) -> caller MUST re-query!
  const closed = result.code === '10000'
    || (result.code === '40004' && result.sub_code === 'ACQ.TRADE_NOT_EXIST');
  const needsRequery = !closed;
  return {
    ok: closed,
    needsRequery,
    code: result.code || '',
    msg: result.msg || '',
    subCode: result.sub_code || '',
    subMsg: result.sub_msg || '',
    tradeNo: result.trade_no || '',
    outTradeNo: result.out_trade_no || ''
  };
}

/**
 * 4. 统一收单交易退款接口 (alipay.trade.refund)
 */
async function refundTrade({ outTradeNo, tradeNo, refundAmount, refundReason, outRequestNo }) {
  const cfg = loadActiveAlipayConfig();
  const sdk = createAlipayClient(cfg);
  const amountText = normalizeAmountText(refundAmount);
  if (!amountText || amountToCents(amountText) < 1n) {
    throw new Error('退款金额无效，必须精确到小数点后两位且不小于 0.01 元');
  }
  if (!outRequestNo || !String(outRequestNo).trim()) {
    throw new Error('退款必须提供唯一的 outRequestNo');
  }
  const bizContent = {
    refund_amount: amountText,
    out_request_no: String(outRequestNo).trim()
  };
  if (refundReason) {
    bizContent.refund_reason = String(refundReason).trim().slice(0, 120);
  }
  if (tradeNo) {
    bizContent.trade_no = String(tradeNo).trim();
  } else if (outTradeNo) {
    bizContent.out_trade_no = String(outTradeNo).trim();
  } else {
    throw new Error('退款必须提供 outTradeNo 或 tradeNo');
  }

  const result = await sdk.exec('alipay.trade.refund', { bizContent }, { validateSign: true });
  const accepted = result.code === '10000';
  const fundChanged = accepted && result.fund_change === 'Y';
  return {
    accepted,
    fundChanged,
    status: fundChanged ? 'REFUND_SUCCESS' : (accepted ? 'PENDING_QUERY' : 'FAILED'),
    code: result.code || '',
    msg: result.msg || '',
    subCode: result.sub_code || '',
    subMsg: result.sub_msg || '',
    tradeNo: result.trade_no || '',
    outTradeNo: result.out_trade_no || '',
    refundFee: result.refund_fee || amountText,
    cumulativeRefundFee: result.refund_fee || '',
    fundChange: result.fund_change || '',
    outRequestNo: bizContent.out_request_no
  };
}

/**
 * 5. 统一收单交易退款查询接口 (alipay.trade.fastpay.refund.query)
 */
async function queryRefund({ outTradeNo, tradeNo, outRequestNo }) {
  const cfg = loadActiveAlipayConfig();
  const sdk = createAlipayClient(cfg);
  if (!outRequestNo || !String(outRequestNo).trim()) {
    throw new Error('退款查询必须提供 outRequestNo');
  }
  const bizContent = {
    out_request_no: String(outRequestNo).trim()
  };
  if (tradeNo) {
    bizContent.trade_no = String(tradeNo).trim();
  } else if (outTradeNo) {
    bizContent.out_trade_no = String(outTradeNo).trim();
  } else {
    throw new Error('退款查询必须提供 outTradeNo 或 tradeNo');
  }

  const result = await sdk.exec('alipay.trade.fastpay.refund.query', { bizContent }, { validateSign: true });
  const refunded = result.code === '10000' && result.refund_status === 'REFUND_SUCCESS';
  return {
    ok: result.code === '10000',
    refunded,
    refundStatus: result.refund_status || '',
    code: result.code || '',
    msg: result.msg || '',
    subCode: result.sub_code || '',
    subMsg: result.sub_msg || '',
    tradeNo: result.trade_no || '',
    outTradeNo: result.out_trade_no || '',
    outRequestNo: result.out_request_no || bizContent.out_request_no,
    totalAmount: result.total_amount || '',
    refundAmount: result.refund_amount || ''
  };
}

/**
 * 6. 异步通知 & 同步回跳验签与业务校验
 */
function expectedSellerMatches(config, sellerId, sellerEmail) {
  const expectedSellerId = config.sellerId;
  const expectedSellerEmail = config.sellerEmail;
  return Boolean(
    (expectedSellerId && sellerId && String(sellerId).trim() === expectedSellerId)
      || (expectedSellerEmail && sellerEmail && String(sellerEmail).trim() === expectedSellerEmail)
  );
}

function isPaidTradeNotification(params) {
  const paidStatus = params.trade_status === 'TRADE_SUCCESS' || params.trade_status === 'TRADE_FINISHED';
  return paidStatus && !params.out_biz_no && !params.gmt_refund && !params.refund_fee;
}

function sanitizeNotifyParams(params) {
  if (!params || typeof params !== 'object') return {};
  const result = {};
  for (const key of ['notify_type', 'trade_status', 'sign_type']) {
    if (typeof params[key] === 'string' && /^[A-Z0-9_.-]{1,40}$/i.test(params[key])) result[key] = params[key];
  }
  return result;
}

function verifyNotifySignature(params) {
  const cfg = findConfigByAppId(params?.app_id);
  if (!cfg) return { ok: false, reason: 'APP_CONFIG_NOT_FOUND', config: null };
  const sdk = createAlipayClient(cfg);
  if (typeof sdk.checkNotifySignV2 !== 'function') {
    throw new Error('alipay-sdk 缺少 checkNotifySignV2 方法');
  }
  const ok = Boolean(sdk.checkNotifySignV2(params));
  return { ok, reason: ok ? '' : 'INVALID_SIGNATURE', config: cfg };
}

function verifySyncReturnSignature(queryParams) {
  if (!queryParams || !queryParams.sign || !queryParams.out_trade_no) {
    return { ok: false, reason: 'MISSING_RETURN_PARAMS', config: null };
  }
  const cfg = findConfigByAppId(queryParams.app_id);
  if (!cfg) return { ok: false, reason: 'APP_CONFIG_NOT_FOUND', config: null };
  const sdk = createAlipayClient(cfg);
  // Express req.query 已完成 URL decode，因此调用 checkNotifySignV2 (raw=true) 不二次 decode
  const ok = Boolean(sdk.checkNotifySignV2(queryParams));
  return { ok, reason: ok ? '' : 'INVALID_SIGNATURE', config: cfg };
}

function notifyBusinessFieldsMatch(order, params, config) {
  return Boolean(
    order
      && (!order.alipayMode || order.alipayMode === config.mode)
      && (!order.alipayTradeNo || order.alipayTradeNo === params.trade_no)
      && params.app_id === config.appId
      && params.out_trade_no === order.orderId
      && amountEquals(order.amount, params.total_amount)
      && expectedSellerMatches(config, params.seller_id, params.seller_email)
  );
}

function queryResultMatchesOrder(order, queryResult) {
  return Boolean(
    order
      && queryResult
      && queryResult.businessState === 'PAID'
      && queryResult.outTradeNo === order.orderId
      && amountEquals(order.amount, queryResult.totalAmount)
  );
}

module.exports = {
  PROJECT_ROOT,
  SANDBOX_CONFIG_PATH,
  SANDBOX_GATEWAY,
  PROD_GATEWAY,
  formatAlipayTimestamp,
  normalizeAmountText,
  amountToCents,
  centsToAmountText,
  amountEquals,
  getAlipayMode,
  isLocalUrl,
  getProductionReadiness,
  loadActiveAlipayConfig,
  createAlipayClient,
  findConfigByAppId,
  getPublicAlipayStatus,
  createPagePayForm,
  queryTrade,
  closeTrade,
  refundTrade,
  queryRefund,
  expectedSellerMatches,
  isPaidTradeNotification,
  sanitizeNotifyParams,
  verifyNotifySignature,
  verifySyncReturnSignature,
  notifyBusinessFieldsMatch,
  queryResultMatchesOrder
};
