'use strict';

// Load .env into process.env FIRST so PORT, ADMIN_PASSWORD, ADMIN_SETUP_TOKEN, ALIPAY_* are available
const { loadDotEnvIntoProcess, getConfigVar } = require('./lib/env.js');
loadDotEnvIntoProcess();

const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const phone = require('./lib/phone-preview');

const {
  THEME_PRESETS,
  BGM_PRESETS,
  WISH_INSPIRATIONS,
  DEFAULT_PARTY_CONFIG,
  normalizePartyConfig,
  uploadedImage
} = require('./public/shared/default-config.js');
const {
  DEFAULT_LETTER_CONFIG,
  normalizeLetterConfig
} = require('./public/shared/letter-config.js');
const {
  getDb,
  initStore,
  refreshStoreIfStale,
  closeStore,
  commitDbMutation,
  hashPassword,
  verifyPassword,
  isLegacyDefaultPasswordHash,
  randomId,
  randomPayCode,
  randomRedeemCode,
  allocateUniqueRecoveryCode,
  createEntitlementIn,
  sanitizeSlug,
  getPublicSettings
} = require('./lib/store.js');
const {
  savePublicUpload,
  readPublicUpload,
  deletePublicUpload,
  saveQrImage,
  deleteQrImage,
  readQrImage,
  savePrivateProof,
  readPrivateProof,
  deletePrivateProof
} = require('./lib/media-store.js');
const alipay = require('./lib/alipay.js');
const { detectImageFile, detectAudioFile } = require('./lib/media.js');

function resolvePublicDir() {
  const candidates = [
    __dirname,
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '..', '..')
  ];
  // Netlify Server bundles the HTML under dist/ but may omit the NETLIFY
  // flag. Its public/ folder only holds imported JS schema modules.
  const preferDist = process.env.NETLIFY === 'true' || process.env.SERVE_DIST === '1';
  for (const folder of preferDist ? ['dist', 'public'] : ['public', 'dist']) {
    for (const dir of candidates) {
      const root = path.join(dir, folder);
      if (fs.existsSync(path.join(root, 'index.html'))) return root;
    }
  }
  throw new Error('Missing site HTML. Run npm run build before starting the server.');
}

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = resolvePublicDir();
const MAX_UPLOAD_MB = Math.min(20, Math.max(2, Number(getConfigVar('MAX_UPLOAD_MB', '10')) || 10));

let netlifyCacheModulePromise = null;
async function purgeSiteCache(slug) {
  if (process.env.NETLIFY !== 'true' || !slug) return;
  try {
    if (!netlifyCacheModulePromise) {
      netlifyCacheModulePromise = import('@netlify/cache');
    }
    const { purgeCache } = await netlifyCacheModulePromise;
    if (typeof purgeCache === 'function') {
      await purgeCache({ tags: [`site-${slug}`] });
    }
  } catch (err) {
    console.warn('[cache] purgeSiteCache warning:', err && err.message ? err.message : err);
  }
}

function normalizeTemplate(raw) {
  return raw === 'letter' ? 'letter' : 'party';
}

function getPriceForTemplate(settings, template) {
  const tpl = normalizeTemplate(template);
  return tpl === 'letter' ? Number(settings.letterPrice || 59.9) : Number(settings.price);
}

function defaultConfigForTemplate(template) {
  return normalizeTemplate(template) === 'letter' ? DEFAULT_LETTER_CONFIG : DEFAULT_PARTY_CONFIG;
}

function normalizeConfigForTemplate(template, raw) {
  return normalizeTemplate(template) === 'letter'
    ? normalizeLetterConfig(raw)
    : normalizePartyConfig(raw);
}

function studioUrlForToken(token, template, origin = '') {
  const base = normalizeTemplate(template) === 'letter' ? '/studio/letter' : '/studio';
  return `${origin}${base}#token=${encodeURIComponent(token)}`;
}

function ownGet(map, key) {
  if (!map || typeof key !== 'string' || !key) return undefined;
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/**
 * Single authoritative check for whether an order is a sandbox / simulated test order
 * (excluded from real revenue & paid counts, allowed to be hard-deleted in /admin).
 */
function isTestOrSandboxOrder(order, db = getDb()) {
  if (!order) return false;
  if (
    order.isSandbox
    || order.isTest
    || order.paidSource === 'sandbox-simulate'
    || order.alipayMode === 'sandbox'
    || String(order.channel || '').endsWith('-sandbox')
  ) {
    return true;
  }
  if (order.accessToken && db && db.entitlements) {
    const ent = ownGet(db.entitlements, order.accessToken);
    if (ent && String(ent.channel || '').endsWith('-sandbox')) return true;
  }
  return false;
}

/**
 * Single authoritative check for whether an order's entitlement is currently valid & recoverable
 * (supports both 'paid' and 'partial_refunded'; blocks full 'refunded' or revoked entitlements).
 */
function getRecoverableOrderEntitlement(order, db = getDb()) {
  if (!order || !order.accessToken) return null;
  if (!['paid', 'partial_refunded'].includes(order.status)) return null;
  const ent = ownGet(db.entitlements, order.accessToken);
  if (!ent || ent.revoked) return null;
  return ent;
}

let runtimeSetupToken = null;
function isAdminPasswordInitialized(db = getDb()) {
  const hash = db.settings && db.settings.adminPasswordHash;
  return Boolean(hash && typeof hash === 'string' && hash.includes(':') && !isLegacyDefaultPasswordHash(hash));
}

function ensureRuntimeSetupToken() {
  if (isAdminPasswordInitialized()) {
    runtimeSetupToken = null;
    return '';
  }
  const envToken = getConfigVar('ADMIN_SETUP_TOKEN', '');
  if (envToken.length >= 12) {
    runtimeSetupToken = envToken;
    return runtimeSetupToken;
  }
  if (!runtimeSetupToken) {
    runtimeSetupToken = 'setup_' + crypto.randomBytes(18).toString('hex');
  }
  return runtimeSetupToken;
}

function timingSafeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

let netlifyGetContext = null;
function configureNetlifyRuntime({ getContext } = {}) {
  netlifyGetContext = typeof getContext === 'function' ? getContext : null;
}

function getSafeNetlifyContext() {
  if (!netlifyGetContext) return null;
  try {
    return netlifyGetContext();
  } catch {
    return null;
  }
}

let initializedOnce = false;
let initialization = null;
async function initServer() {
  if (initializedOnce) return;
  if (!initialization) {
    initialization = initStore().then(() => {
      ensureRuntimeSetupToken();
      initializedOnce = true;
    }).finally(() => { initialization = null; });
  }
  await initialization;
}

function parseTrustProxySetting(raw) {
  const v = String(raw || '').trim();
  if (!v) {
    return process.env.NETLIFY === 'true' ? 1 : false;
  }
  if (v.toLowerCase() === 'false' || v === '0') return false;
  if (v.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

function getConfiguredPublicOrigin() {
  const raw = getConfigVar('PUBLIC_BASE_URL', '');
  const candidate = raw || (
    process.env.NETLIFY === 'true'
      ? (process.env.CONTEXT === 'production'
        ? (process.env.URL || '')
        : (process.env.DEPLOY_PRIME_URL || process.env.URL || ''))
      : ''
  );
  if (!candidate) return '';
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin;
  } catch {
    return '';
  }
}

const app = express();
app.disable('x-powered-by');
const trustProxySetting = parseTrustProxySetting(getConfigVar('TRUST_PROXY', ''));
app.set('trust proxy', trustProxySetting);
const trustProxyEnabled = trustProxySetting !== false;

function timingSafeEqualText(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (!strA || !strB) return false;
  const hashA = crypto.createHash('sha256').update(strA).digest();
  const hashB = crypto.createHash('sha256').update(strB).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function createRateLimiter({ windowMs, max, maxKeys = 2000, message = '操作过于频繁，请稍后再试。' }) {
  const buckets = new Map();
  return (req, res, next) => {
    const key = getClientIp(req);
    const now = Date.now();
    let rec = buckets.get(key);
    if (!rec || now - rec.firstAt >= windowMs) {
      if (buckets.size >= maxKeys) {
        for (const [k, v] of buckets.entries()) {
          if (now - v.firstAt >= windowMs || buckets.size >= maxKeys) {
            buckets.delete(k);
            if (buckets.size < maxKeys * 0.8) break;
          }
        }
      }
      rec = { count: 1, firstAt: now };
      buckets.set(key, rec);
      return next();
    }
    rec.count += 1;
    if (rec.count > max) {
      const waitMin = Math.max(1, Math.ceil((windowMs - (now - rec.firstAt)) / 60000));
      return res.status(429).json({ error: message.replace('{waitMin}', String(waitMin)) });
    }
    return next();
  };
}

function requireSameOriginIfPresent(req, res, next) {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (!originHeader) return next();
  try {
    const parsedOrigin = new URL(originHeader).origin;
    const allowed = new Set();
    const canonical = getOrigin(req);
    if (canonical) allowed.add(new URL(canonical).origin);
    const host = req.get('host');
    if (host) {
      allowed.add(`${req.protocol || 'http'}://${host}`);
      allowed.add(`https://${host}`);
      allowed.add(`http://${host}`);
    }
    if (allowed.has(parsedOrigin)) return next();
  } catch {
    // Malformed Origin header falls through to 403
  }
  return res.status(403).json({ error: '跨站请求已被拦截，请从本站页面正常发起操作。' });
}

const orderCreateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 30,
  message: '下单请求过于频繁，请约 {waitMin} 分钟后再试。'
});
const alipayQueryLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 120,
  message: '查询过于频繁，请稍后再试。'
});
const alipayActionLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 30,
  message: '操作过于频繁，请约 {waitMin} 分钟后再试。'
});
const alipayReturnLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 60,
  message: '验证请求过于频繁，请稍后再试。'
});
const feedbackLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 8,
  message: '反馈提交过于频繁，请约 {waitMin} 分钟后再试。'
});
const orderRecoverLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 8,
  message: '订单找回查询过于频繁，请约 {waitMin} 分钟后再试。'
});
const siteUnlockLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 15,
  message: '口令尝试次数过多，请约 {waitMin} 分钟后再试。'
});
const siteReplyLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 10,
  message: '留言提交过于频繁，请约 {waitMin} 分钟后再试。'
});

const SITE_UNLOCK_SECRET =
  String(getConfigVar('SESSION_SECRET', '') || '').trim() || crypto.randomBytes(32).toString('hex');

function hashPasscodeFingerprint(passcode) {
  return crypto
    .createHmac('sha256', SITE_UNLOCK_SECRET)
    .update(String(passcode || '').trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
}

function signSiteUnlockToken(slug, passcode) {
  const exp = Date.now() + 24 * 60 * 60 * 1000;
  const fp = hashPasscodeFingerprint(passcode);
  const payload = `${slug}.${fp}.${exp}`;
  const sig = crypto.createHmac('sha256', SITE_UNLOCK_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifySiteUnlockToken(token, slug, passcode) {
  if (typeof token !== 'string' || !token) return false;
  const parts = token.split('.');
  if (parts.length !== 4) return false;
  const [tSlug, tFp, tExp, tSig] = parts;
  if (tSlug !== slug) return false;
  const expMs = Number(tExp);
  if (!Number.isFinite(expMs) || expMs < Date.now()) return false;
  if (!timingSafeEqualText(tFp, hashPasscodeFingerprint(passcode))) return false;
  const expectedSig = crypto
    .createHmac('sha256', SITE_UNLOCK_SECRET)
    .update(`${tSlug}.${tFp}.${tExp}`)
    .digest('hex');
  return timingSafeEqualText(tSig, expectedSig);
}

// Keep the full draft for editing. Recipients only receive the selected chapters.
function sanitizePublicSiteConfig(config, template) {
  if (!config || typeof config !== 'object') return config;
  const access = config.access && typeof config.access === 'object' ? { ...config.access } : {};
  delete access.passcode;
  const visible = { ...config, access };
  if (template === 'letter') {
    visible.media = { ...config.media };
    if (config.musicEnabled === false) visible.bgm = { ...config.bgm, mode: 'default', url: '' };
    if (config.on?.open === false) delete visible.media.cover;
    if (config.on?.pola === false) delete visible.media.pola;
    if (config.on?.film === false) {
      for (const key of Object.keys(visible.media)) if (key.startsWith('film')) delete visible.media[key];
    }
    if (config.on?.gift === false) delete visible.media.gift;
    if (config.on?.trip === false) {
      for (const key of Object.keys(visible.media)) if (key.startsWith('trip')) delete visible.media[key];
    }
    if (config.on?.kids === false) {
      delete visible.media.kidL;
      delete visible.media.kidR;
    }
    return visible;
  }

  if (config.musicEnabled === false) delete visible.musicSrc;
  if (config.showCakeSection === false) {
    for (const key of ['cakeEyebrow','cakeHeading','cakeSubtext','cakeCaptionBefore','cakeCaptionAfter','cakeMessageBefore','cakeMessageAfter']) delete visible[key];
  }
  if (config.showFireworks === false) {
    delete visible.finaleSecretTitle;
    delete visible.finaleSecretText;
  }
  if (config.showBirthdayCard === false) {
    delete visible.cardWishLine1;
    delete visible.cardWishLine2;
  }
  if (config.showBalloonSection === false) {
    delete visible.wishes;
    delete visible.balloonHeading;
    delete visible.balloonSubtext;
    delete visible.balloonDoneText;
    delete visible.balloonEyebrow;
  } else if (Array.isArray(config.wishes)) {
    visible.wishes = config.wishes.slice(0, config.balloonCount);
  }
  if (config.showFilmSection === false) {
    delete visible.filmPhotos;
    delete visible.filmTitle;
  }
  if (config.showGiftSection === false || !config.showGiftPhoto) delete visible.giftPhoto;
  if (config.showGiftSection === false) {
    delete visible.giftArrival;
    delete visible.giftPickupNote;
    delete visible.giftDialogTitle;
    delete visible.pickupCode;
    delete visible.trackingNumber;
  }
  if (config.showLetterSection === false) {
    delete visible.voiceSrc;
    delete visible.letter;
    delete visible.letterImage;
    delete visible.letterSalutation;
    delete visible.letterHeading;
    delete visible.letterSubtext;
    delete visible.letterEyebrow;
  }
  return visible;
}

function getRecipientDisplayName(template, config) {
  if (!config || typeof config !== 'object') return '';
  if (template === 'letter') {
    return (config.bp && typeof config.bp.a === 'string' ? config.bp.a.trim() : '');
  }
  return typeof config.recipient === 'string' ? config.recipient.trim() : '';
}

function evaluateSiteLock(template, config) {
  const access = config && config.access && typeof config.access === 'object' ? config.access : {};
  const recipientName = getRecipientDisplayName(template, config);
  if (access.unlockAt) {
    const targetMs = Date.parse(access.unlockAt);
    if (Number.isFinite(targetMs) && targetMs > Date.now()) {
      return {
        locked: true,
        lockType: 'scheduled',
        unlockAt: access.unlockAt,
        serverNow: new Date().toISOString(),
        lockTitle: access.lockTitle || '',
        lockHint: access.lockHint || '',
        recipientName
      };
    }
  }
  if (access.passcodeEnabled && access.passcode) {
    return {
      locked: true,
      lockType: 'passcode',
      lockTitle: access.lockTitle || '',
      passcodeHint: access.passcodeHint || '',
      recipientName
    };
  }
  return { locked: false };
}

// Baseline security headers (keep microphone enabled for candle blowing and allow preview framing)
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (/^\/(?:api|studio|admin|uploads|p|payment|demo)(?:\/|$)/i.test(req.path)) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, noimageindex');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Netlify-CDN-Cache-Control', 'no-store');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=()');
  next();
});

// Ensure persistent store is initialized and synced across Netlify instances for every dynamic route
app.use(async (req, _res, next) => {
  try {
    const p = req.path.toLowerCase().replace(/\/+$/, '') || '/';
    const legacyStudioLink = ['/studio', '/studio/letter'].includes(p) && req.query.token;
    const demo = ['/api/sites/demo', '/api/sites/demo-letter'].includes(p);
    const readsState = legacyStudioLink || (!demo && /^\/(?:api|p|uploads)(?:\/|$)/.test(p));
    if (!readsState) return next();
    if (!initializedOnce) {
      await initServer();
    } else {
      await refreshStoreIfStale();
    }
    return next();
  } catch (err) {
    return next(err);
  }
});

// Helper: apply paid transition inside an isolated DB draft (never visible before disk commit)
function applyAlipayPaidOnDraft(draft, orderId, { tradeNo, tradeStatus, source }) {
  const order = draft.orders.find(o => o.orderId === orderId);
  if (!order) return null;
  if (tradeNo && order.alipayTradeNo !== tradeNo) {
    order.alipayTradeNo = tradeNo;
  }
  const totalCents = alipay.amountToCents(order.amount);
  const refundedCents = alipay.amountToCents(order.refundedAmount) || 0n;
  const isAlreadyFullRefunded = Boolean(
    order.status === 'refunded'
    || order.refundedAt
    || (totalCents && refundedCents >= totalCents)
  );
  // Once an order is confirmed fully refunded, NEVER let a late/out-of-order paid event re-unlock it!
  if (isAlreadyFullRefunded) {
    order.status = 'refunded';
    if (totalCents) order.refundedAmount = alipay.centsToAmountText(totalCents);
    revokeEntitlementForRefundedOrder(order, draft);
    return order;
  }
  if (tradeStatus && order.alipayTradeStatus !== tradeStatus) {
    order.alipayTradeStatus = tradeStatus;
  }
  if (order.status !== 'paid' && order.status !== 'partial_refunded') {
    const ent = createEntitlementIn(draft, {
      orderId: order.orderId,
      template: normalizeTemplate(order.template),
      channel: 'alipay-webpay',
      amount: order.amount,
      browserId: order.creatorBrowserId || null
    });
    order.status = 'paid';
    order.paidAt = order.paidAt || new Date().toISOString();
    order.paidSource = source || 'alipay';
    order.rejectReason = '';
    order.accessToken = ent.accessToken;
    order.archived = false;
  }
  return order;
}

// Helper: idempotently mark an Alipay order paid & persist BEFORE exposing in memory
async function markAlipayOrderPaidIdempotently(orderOrId, { tradeNo, tradeStatus, source }) {
  const orderId = typeof orderOrId === 'string' ? orderOrId : orderOrId.orderId;
  return commitDbMutation(draft =>
    applyAlipayPaidOnDraft(draft, orderId, { tradeNo, tradeStatus, source })
  );
}

// Helper: revoke unpublished/linked entitlement when an order is fully refunded
function revokeEntitlementForRefundedOrder(order, targetDb = getDb()) {
  if (!order || !order.accessToken) return;
  const ent = ownGet(targetDb.entitlements, order.accessToken);
  if (ent && !ent.revoked) {
    ent.revoked = true;
    ent.revokedAt = new Date().toISOString();
    ent.revokeReason = '订单已全额退款';
  }
}

function isSyntheticRefundDiffRecord(r) {
  if (!r) return false;
  if (r.syntheticDiff === true) return true;
  if (r.source === 'alipay-cumulative-reconcile' || r.source === 'alipay-trade-closed-sync') return true;
  if (typeof r.outRequestNo === 'string' && (r.outRequestNo.startsWith('EXT_') || r.outRequestNo.startsWith('NOTIFY_'))) return true;
  return false;
}

/**
 * Unified refund ledger + cumulative amount reconciliation for an Alipay order.
 * - Deduplicates concrete refunds by outRequestNo.
 * - Tracks any unattributed Alipay cumulative refund delta in at most ONE syntheticDiff record.
 * - When a concrete refund is newly confirmed (newlyConfirmedCents > 0), offsets (核销) previously
 *   recorded synthetic cumulative diff so the same refund is NEVER double-counted!
 */
function recomputeOrderRefundAccounting(dOrder, draft, {
  alipayCumulativeRefundFee = '',
  newlyConfirmedCents = 0n,
  tradeNo = '',
  reconcileReason = '',
  reconcileOutRequestNo = '',
  reconcileSource = 'alipay-cumulative-reconcile'
} = {}) {
  if (!dOrder) return 0n;
  dOrder.refunds = Array.isArray(dOrder.refunds) ? dOrder.refunds : [];
  const totalCents = alipay.amountToCents(dOrder.amount);
  const nowIso = new Date().toISOString();

  let concreteConfirmedCents = dOrder.refunds
    .filter(r => r.status === 'REFUND_SUCCESS' && !isSyntheticRefundDiffRecord(r))
    .reduce((acc, r) => acc + (alipay.amountToCents(r.amount) || 0n), 0n);

  const currentSyntheticCents = dOrder.refunds
    .filter(r => r.status === 'REFUND_SUCCESS' && isSyntheticRefundDiffRecord(r))
    .reduce((acc, r) => acc + (alipay.amountToCents(r.amount) || 0n), 0n);

  const prevRefundedCents = alipay.amountToCents(dOrder.refundedAmount) || 0n;
  const alipayCumCents = alipayCumulativeRefundFee ? (alipay.amountToCents(alipayCumulativeRefundFee) || 0n) : 0n;

  // If caller provided a real explicit refund ID (e.g. out_biz_no from notify) not yet in ledger, record it as concrete
  let effectiveNewlyConfirmed = newlyConfirmedCents > 0n ? newlyConfirmedCents : 0n;
  const cleanExplicitNo = typeof reconcileOutRequestNo === 'string' ? reconcileOutRequestNo.trim() : '';
  const isExplicitConcreteNo = Boolean(
    cleanExplicitNo
    && !cleanExplicitNo.startsWith('EXT_')
    && !cleanExplicitNo.startsWith('NOTIFY_')
  );
  if (isExplicitConcreteNo && !dOrder.refunds.some(r => r.outRequestNo === cleanExplicitNo) && alipayCumCents > 0n) {
    const knownBefore = [concreteConfirmedCents + currentSyntheticCents, prevRefundedCents]
      .reduce((max, v) => (v > max ? v : max), 0n);
    const deltaCents = alipayCumCents > knownBefore ? (alipayCumCents - knownBefore) : 0n;
    if (deltaCents > 0n) {
      dOrder.refunds.push({
        outRequestNo: cleanExplicitNo,
        amount: alipay.centsToAmountText(deltaCents),
        reason: reconcileReason || '支付宝异步通知退款同步',
        status: 'REFUND_SUCCESS',
        refundStatus: 'REFUND_SUCCESS',
        fundChange: 'Y',
        tradeNo: dOrder.alipayTradeNo || tradeNo || '',
        requestedAt: nowIso,
        confirmedAt: nowIso,
        lastQueriedAt: nowIso,
        source: reconcileSource,
        syntheticDiff: false
      });
      concreteConfirmedCents += deltaCents;
    } else if (currentSyntheticCents > 0n) {
      // Explicit refund ID arrived after an unattributed cumulative diff already recorded its amount -> attribute & offset!
      const attributedCents = alipayCumCents > concreteConfirmedCents
        ? (alipayCumCents - concreteConfirmedCents < currentSyntheticCents ? alipayCumCents - concreteConfirmedCents : currentSyntheticCents)
        : 0n;
      if (attributedCents > 0n) {
        dOrder.refunds.push({
          outRequestNo: cleanExplicitNo,
          amount: alipay.centsToAmountText(attributedCents),
          reason: reconcileReason || '支付宝异步通知退款归因核销',
          status: 'REFUND_SUCCESS',
          refundStatus: 'REFUND_SUCCESS',
          fundChange: 'Y',
          tradeNo: dOrder.alipayTradeNo || tradeNo || '',
          requestedAt: nowIso,
          confirmedAt: nowIso,
          lastQueriedAt: nowIso,
          source: reconcileSource,
          syntheticDiff: false
        });
        concreteConfirmedCents += attributedCents;
        effectiveNewlyConfirmed += attributedCents;
      }
    }
  }

  // Offset (核销) previously recorded synthetic cumulative diff by newly confirmed concrete refunds
  const remainingSyntheticCents = currentSyntheticCents > effectiveNewlyConfirmed
    ? (currentSyntheticCents - effectiveNewlyConfirmed)
    : 0n;

  const targetTotalCents = [concreteConfirmedCents + remainingSyntheticCents, alipayCumCents, prevRefundedCents]
    .reduce((max, v) => (v > max ? v : max), 0n);
  const nextSyntheticCents = targetTotalCents > concreteConfirmedCents
    ? (targetTotalCents - concreteConfirmedCents)
    : 0n;

  // Consolidate synthetic diff records cleanly into at most one up-to-date diff entry
  const existingSynth = dOrder.refunds.find(r => isSyntheticRefundDiffRecord(r));
  dOrder.refunds = dOrder.refunds.filter(r => !isSyntheticRefundDiffRecord(r));
  if (nextSyntheticCents > 0n) {
    dOrder.refunds.push({
      outRequestNo: `EXT_DIFF_${dOrder.orderId}`,
      amount: alipay.centsToAmountText(nextSyntheticCents),
      reason: reconcileReason || (existingSynth && existingSynth.reason) || '支付宝累计已退差额对账（含未归因外部退款）',
      status: 'REFUND_SUCCESS',
      refundStatus: 'REFUND_SUCCESS',
      fundChange: 'Y',
      tradeNo: dOrder.alipayTradeNo || tradeNo || (existingSynth && existingSynth.tradeNo) || '',
      requestedAt: (existingSynth && existingSynth.requestedAt) || nowIso,
      confirmedAt: (existingSynth && existingSynth.confirmedAt) || nowIso,
      lastQueriedAt: nowIso,
      source: reconcileSource || (existingSynth && existingSynth.source) || 'alipay-cumulative-reconcile',
      syntheticDiff: true
    });
  }

  const effectiveRefundedCents = concreteConfirmedCents + nextSyntheticCents;
  if (dOrder.status === 'refunded' || (totalCents && effectiveRefundedCents >= totalCents)) {
    const finalCents = totalCents && effectiveRefundedCents < totalCents ? totalCents : effectiveRefundedCents;
    dOrder.status = 'refunded';
    dOrder.refundedAmount = alipay.centsToAmountText(finalCents);
    dOrder.refundedAt = dOrder.refundedAt || nowIso;
    revokeEntitlementForRefundedOrder(dOrder, draft);
  } else if (effectiveRefundedCents > 0n) {
    dOrder.status = 'partial_refunded';
    dOrder.refundedAmount = alipay.centsToAmountText(effectiveRefundedCents);
  } else {
    dOrder.refundedAmount = alipay.centsToAmountText(effectiveRefundedCents);
  }
  return effectiveRefundedCents;
}

// Helper: record non-paid Alipay trade lifecycle event inside draft (handles out-of-order & external refund notices)
function applyAlipayNonPaidOnDraft(draft, orderId, tradeStatus, tradeNo, source, notifyParams = {}) {
  const order = draft.orders.find(o => o.orderId === orderId);
  if (!order) return null;
  order.alipayEvents = Array.isArray(order.alipayEvents) ? order.alipayEvents : [];
  order.alipayEvents.push({
    tradeStatus: tradeStatus || '',
    tradeNo: tradeNo || '',
    source: source || 'alipay',
    at: new Date().toISOString()
  });
  if (order.alipayEvents.length > 30) {
    order.alipayEvents = order.alipayEvents.slice(-30);
  }
  if (tradeNo && !order.alipayTradeNo) {
    order.alipayTradeNo = tradeNo;
  }

  const totalCents = alipay.amountToCents(order.amount);
  const nowIso = new Date().toISOString();
  const notifiedRefundCents = notifyParams && notifyParams.refund_fee
    ? (alipay.amountToCents(notifyParams.refund_fee) || 0n)
    : 0n;
  const hasRefundSignal = Boolean(
    notifiedRefundCents > 0n
    || (notifyParams && (notifyParams.gmt_refund || notifyParams.out_biz_no || notifyParams.gmt_payment))
  );

  // If this refund notification matches an existing local refund record by out_biz_no, mark it confirmed first
  order.refunds = Array.isArray(order.refunds) ? order.refunds : [];
  let newlyConfirmedByNotifyCents = 0n;
  if (notifyParams && notifyParams.out_biz_no) {
    const matched = order.refunds.find(r => r.outRequestNo === notifyParams.out_biz_no);
    if (matched) {
      if (matched.status !== 'REFUND_SUCCESS') {
        newlyConfirmedByNotifyCents += alipay.amountToCents(matched.amount) || 0n;
      }
      matched.status = 'REFUND_SUCCESS';
      matched.refundStatus = 'REFUND_SUCCESS';
      matched.fundChange = 'Y';
      matched.confirmedAt = matched.confirmedAt || nowIso;
      matched.lastQueriedAt = nowIso;
    }
  }

  if (tradeStatus === 'TRADE_CLOSED') {
    order.alipayTradeStatus = 'TRADE_CLOSED';
    const isFullRefundClosure = Boolean(
      order.status === 'paid'
      || order.status === 'partial_refunded'
      || order.status === 'refunded'
      || hasRefundSignal
    );
    if (isFullRefundClosure) {
      // Distinguish full-refund TRADE_CLOSED from unpaid timeout close even if refund notify arrives BEFORE paid notify!
      const targetRefundFee = totalCents ? alipay.centsToAmountText(totalCents) : (notifyParams.refund_fee || '');
      order.status = 'refunded';
      order.refundedAt = order.refundedAt || nowIso;
      recomputeOrderRefundAccounting(order, draft, {
        alipayCumulativeRefundFee: targetRefundFee,
        newlyConfirmedCents: newlyConfirmedByNotifyCents,
        tradeNo,
        reconcileReason: '支付宝异步通知全额退款关单（TRADE_CLOSED）',
        reconcileOutRequestNo: notifyParams.out_biz_no || '',
        reconcileSource: 'alipay-notify-closed-sync'
      });
    } else if (order.status === 'pending') {
      order.status = 'closed';
    }
  } else if (notifiedRefundCents > 0n) {
    // Refund notification with refund_fee (cumulative total refunded on trade)
    if (totalCents && notifiedRefundCents >= totalCents) {
      order.status = 'refunded';
      order.refundedAt = order.refundedAt || nowIso;
      recomputeOrderRefundAccounting(order, draft, {
        alipayCumulativeRefundFee: alipay.centsToAmountText(totalCents),
        newlyConfirmedCents: newlyConfirmedByNotifyCents,
        tradeNo,
        reconcileReason: '支付宝异步通知全额退款同步',
        reconcileOutRequestNo: notifyParams.out_biz_no || '',
        reconcileSource: 'alipay-notify-refund'
      });
    } else {
      // Partial refund notice: if initial paid notify hasn't arrived yet, ensure entitlement exists before marking partial_refunded
      if (order.status === 'pending') {
        applyAlipayPaidOnDraft(draft, order.orderId, {
          tradeNo: tradeNo || '',
          tradeStatus: tradeStatus || 'TRADE_SUCCESS',
          source: 'alipay-notify-partial-refund'
        });
      }
      if (order.status === 'paid' || order.status === 'partial_refunded') {
        recomputeOrderRefundAccounting(order, draft, {
          alipayCumulativeRefundFee: notifyParams.refund_fee,
          newlyConfirmedCents: newlyConfirmedByNotifyCents,
          tradeNo,
          reconcileReason: '支付宝商家平台/外部部分退款通知同步',
          reconcileOutRequestNo: notifyParams.out_biz_no || '',
          reconcileSource: 'alipay-notify-refund'
        });
      }
    }
  }
  return order;
}

// In-flight dedup coalescing so duplicate concurrent Alipay notifications await the SAME disk commit
const inFlightNotifyPromises = new Map();

// Alipay Async Notification endpoint (MUST use application/x-www-form-urlencoded, NOT JSON parser)
app.post('/api/alipay/notify', express.urlencoded({ extended: false, limit: '2mb' }), async (req, res) => {
  const params = req.body && typeof req.body === 'object' ? { ...req.body } : {};
  const fail = reason => {
    try {
      console.warn('[alipay notify] rejected:', reason, alipay.sanitizeNotifyParams(params));
    } catch {
      // logging failure must never block plain-text fail response
    }
    return res.type('text/plain').send('fail');
  };

  try {
    if (Object.values(params).some(value => typeof value !== 'string') || (params.sign_type && params.sign_type !== 'RSA2') || !params.trade_no || !params.app_id || !params.sign || !params.out_trade_no) {
      return fail('missing required notify parameters');
    }

    const sigCheck = alipay.verifyNotifySignature(params);
    if (!sigCheck.ok || !sigCheck.config) {
      return fail(sigCheck.reason || 'signature verification failed');
    }

    const db = getDb();
    const order = db.orders.find(o => o.orderId === params.out_trade_no);
    if (!order || order.channel !== 'alipay-webpay' || !alipay.notifyBusinessFieldsMatch(order, params, sigCheck.config)) {
      return fail('order lookup or business field verification failed');
    }

    const eventType = alipay.isPaidTradeNotification(params)
      ? 'PAID'
      : (params.out_biz_no || params.gmt_refund || params.refund_fee ? 'REFUND_OR_BIZ' : (params.trade_status || 'OTHER'));
    const dedupKey = params.notify_id
      ? `nid:${params.notify_id}`
      : `evt:${params.out_trade_no}:${params.trade_no || ''}:${params.trade_status || ''}:${params.out_biz_no || ''}`;

    // Only already-COMMITTED dedup events return immediate success
    if (ownGet(db.alipayNotifyEvents, dedupKey)) {
      return res.type('text/plain').send('success');
    }

    // If a duplicate notification arrives while the first is still committing to disk, await its exact outcome!
    if (inFlightNotifyPromises.has(dedupKey)) {
      await inFlightNotifyPromises.get(dedupKey);
      return res.type('text/plain').send('success');
    }

    const commitPromise = commitDbMutation(draft => {
      if (ownGet(draft.alipayNotifyEvents, dedupKey)) return true;
      draft.alipayNotifyEvents[dedupKey] = {
        notifyId: params.notify_id || '',
        notifyType: params.notify_type || '',
        outTradeNo: params.out_trade_no,
        tradeNo: params.trade_no || '',
        tradeStatus: params.trade_status || '',
        eventType,
        receivedAt: new Date().toISOString()
      };
      if (alipay.isPaidTradeNotification(params)) {
        applyAlipayPaidOnDraft(draft, params.out_trade_no, {
          tradeNo: params.trade_no || '',
          tradeStatus: params.trade_status,
          source: 'alipay-notify'
        });
      } else {
        applyAlipayNonPaidOnDraft(draft, params.out_trade_no, params.trade_status, params.trade_no, 'alipay-notify', params);
      }
      return true;
    });

    inFlightNotifyPromises.set(dedupKey, commitPromise);
    try {
      await commitPromise;
    } finally {
      if (inFlightNotifyPromises.get(dedupKey) === commitPromise) {
        inFlightNotifyPromises.delete(dedupKey);
      }
    }

    return res.type('text/plain').send('success');
  } catch (err) {
    try {
      console.error('[alipay notify] unexpected error:', err.message, alipay.sanitizeNotifyParams(params));
    } catch {
      // ignore
    }
    return res.type('text/plain').send('fail');
  }
});

// ==================== CUSTOM FUSED SITE (/p/ms-chens-exclusive -> A-BP8A3UXGQW7C9NC8) ====================
const CMR24_DEFAULT_SLUG = 'ms-chens-exclusive';
const CMR24_REDEEM_CODE = 'A-BP8A3UXGQW7C9NC8';
const CMR24_BASELINE_MS = Date.parse('2026-12-17T13:15:00.000Z');
const CMR24_MOMENTS_KEY = 'cmr24';
const CMR24_MEDIA_FOLDER = 'cmr24_moments';
const CMR24_MAX_MOMENTS = 50;
const CMR24_MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const CMR24_LEGACY_CAKE_HEADING = '茹酱  闭上眼睛来许个愿吧';

function findCmr24Entitlement(db) {
  if (!db) return null;
  if (Array.isArray(db.redeemCodes)) {
    const entry = db.redeemCodes.find(
      c => c && typeof c.code === 'string' && c.code.toUpperCase() === CMR24_REDEEM_CODE
    );
    if (entry && entry.usedByToken) {
      const linked = ownGet(db.entitlements, entry.usedByToken);
      if (linked) return linked;
    }
  }
  return (
    Object.values(db.entitlements || {}).find(
      e =>
        e &&
        typeof e === 'object' &&
        String(e.recoveryCode || e.redeemCode || '').toUpperCase() === CMR24_REDEEM_CODE
    ) || null
  );
}

function isCmr24Slug(db, slug) {
  if (!slug) return false;
  if (slug === CMR24_DEFAULT_SLUG) return true;
  const ent = findCmr24Entitlement(db);
  if (!ent) return false;
  if (ent.slug && ent.slug === slug) return true;
  const site = ownGet(db.sites, slug);
  return Boolean(site && site.accessToken && site.accessToken === ent.accessToken);
}

function resolveCmr24LiveSource(db) {
  const ent = findCmr24Entitlement(db);
  if (!ent) return { ent: null, site: null, rawConfig: null, postBaseline: false };
  const site = ent.slug ? ownGet(db.sites, ent.slug) : null;
  const siteUpdatedMs = site ? Date.parse(site.updatedAt || site.publishedAt || '') || 0 : 0;
  const entUpdatedMs = Date.parse(ent.updatedAt || ent.publishedAt || '') || 0;
  if (site && siteUpdatedMs > CMR24_BASELINE_MS) {
    return { ent, site, rawConfig: site.config || null, postBaseline: true };
  }
  if (entUpdatedMs > CMR24_BASELINE_MS && ent.draftConfig) {
    return { ent, site, rawConfig: ent.draftConfig, postBaseline: true };
  }
  return { ent, site, rawConfig: null, postBaseline: false };
}

function buildCmr24Overrides(rawConfig) {
  if (!rawConfig || typeof rawConfig !== 'object') return null;
  const clean = normalizePartyConfig(rawConfig);
  const overrides = {
    theme: clean.theme,
    welcomeTitle: clean.welcomeTitle,
    recipient: clean.recipient,
    lockRecipient: clean.lockRecipient,
    namePlaceholder: clean.namePlaceholder,
    startButtonText: clean.startButtonText,
    sender: clean.sender,
    showCakeSection: clean.showCakeSection,
    cakeEyebrow: clean.cakeEyebrow,
    cakeSubtext: clean.cakeSubtext,
    cakeCaptionBefore: clean.cakeCaptionBefore,
    cakeCaptionAfter: clean.cakeCaptionAfter,
    cakeMessageBefore: clean.cakeMessageBefore,
    cakeMessageAfter: clean.cakeMessageAfter,
    showBalloonSection: clean.showBalloonSection,
    balloonCount: clean.balloonCount,
    balloonEyebrow: clean.balloonEyebrow,
    balloonHeading: clean.balloonHeading,
    balloonSubtext: clean.balloonSubtext,
    balloonDoneText: clean.balloonDoneText,
    wishes: clean.wishes,
    showGiftSection: clean.showGiftSection,
    giftArrival: clean.giftArrival,
    giftPickupNote: clean.giftPickupNote,
    giftDialogTitle: clean.giftDialogTitle,
    pickupCode: clean.pickupCode,
    showLetterSection: clean.showLetterSection,
    letterEyebrow: clean.letterEyebrow,
    letterHeading: clean.letterHeading,
    letterSubtext: clean.letterSubtext,
    letterSalutation: clean.letterSalutation,
    letterMode: clean.letterMode,
    letterImage: clean.letterImage,
    letter: clean.letter,
    voiceSrc: clean.voiceSrc,
    showFireworks: clean.showFireworks,
    showBirthdayCard: clean.showBirthdayCard,
    finaleEyebrow: clean.finaleEyebrow,
    finaleSubtext: clean.finaleSubtext,
    finaleSecretTitle: clean.finaleSecretTitle,
    finaleSecretText: clean.finaleSecretText,
    cardWishLine1: clean.cardWishLine1,
    cardWishLine2: clean.cardWishLine2,
    footerLeft: clean.footerLeft,
    footerCenter: clean.footerCenter
  };

  if (clean.cakeHeading && clean.cakeHeading.trim() !== CMR24_LEGACY_CAKE_HEADING) {
    overrides.cakeHeading = clean.cakeHeading;
  }
  if (clean.showGiftPhoto && clean.giftPhoto) {
    overrides.showGiftPhoto = true;
    overrides.giftPhoto = clean.giftPhoto;
  }
  if (clean.musicEnabled === false || (clean.musicMode === 'custom' && clean.musicSrc)) {
    overrides.musicEnabled = clean.musicEnabled;
    overrides.musicMode = clean.musicMode;
    overrides.musicSrc = clean.musicSrc;
    overrides.musicTitle = clean.musicTitle;
    overrides.musicVolume = clean.musicVolume;
    overrides.musicStart = clean.musicStart;
    overrides.musicEnd = clean.musicEnd;
  }

  const access = clean.access && typeof clean.access === 'object' ? { ...clean.access } : {};
  const hasPasscode = Boolean(access.passcodeEnabled && access.passcode);
  delete access.passcode;
  overrides.access = access;
  return { overrides, hasPasscode };
}

function setCmr24NoStore(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Netlify-CDN-Cache-Control', 'no-store');
}

app.get('/api/custom/cmr24/config', async (req, res) => {
  setCmr24NoStore(res);
  const db = getDb();
  const { ent, rawConfig, postBaseline } = resolveCmr24LiveSource(db);
  const boundSlug = ent && ent.slug ? ent.slug : CMR24_DEFAULT_SLUG;
  const publishedUrl = `${getOrigin(req)}/p/${boundSlug}`;
  const qrDataUrl = await QRCode.toDataURL(publishedUrl, {
    width: 280,
    margin: 1,
    color: { dark: '#3e3545', light: '#ffffff' }
  }).catch(() => '');

  if (!postBaseline || !rawConfig) {
    return res.json({
      ok: true,
      serverNow: new Date().toISOString(),
      boundSlug,
      publishedUrl,
      qrDataUrl,
      hasPasscode: true,
      overrides: null
    });
  }
  const built = buildCmr24Overrides(rawConfig);
  return res.json({
    ok: true,
    serverNow: new Date().toISOString(),
    boundSlug,
    publishedUrl,
    qrDataUrl,
    hasPasscode: built.hasPasscode,
    overrides: built.overrides
  });
});

app.post('/api/custom/cmr24/unlock', express.json({ limit: '16kb' }), (req, res) => {
  setCmr24NoStore(res);
  const submitted = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
  if (!submitted) {
    return res.status(400).json({ ok: false, error: '请先输入访问口令。' });
  }
  const db = getDb();
  const { rawConfig, postBaseline } = resolveCmr24LiveSource(db);
  let expected = '1110';
  let enabled = true;
  if (postBaseline && rawConfig) {
    const clean = normalizePartyConfig(rawConfig);
    enabled = Boolean(clean.access && clean.access.passcodeEnabled);
    if (enabled && clean.access && clean.access.passcode) {
      expected = clean.access.passcode;
    } else if (!enabled) {
      return res.json({ ok: true });
    }
  }
  if (submitted.toLowerCase() === String(expected).toLowerCase()) {
    return res.json({ ok: true });
  }
  return res.status(403).json({ ok: false, error: '口令不对哦，再试一次。' });
});

app.get('/api/custom/cmr24/moments', (req, res) => {
  setCmr24NoStore(res);
  const db = getDb();
  const list = ownGet(db.customMoments, CMR24_MOMENTS_KEY);
  return res.json({ ok: true, moments: Array.isArray(list) ? list : [] });
});

app.post('/api/custom/cmr24/moments', express.json({ limit: '12mb' }), async (req, res, next) => {
  setCmr24NoStore(res);
  try {
    const author = String(req.body?.author || '').trim().slice(0, 24) || '陈美茹';
    const mood = String(req.body?.mood || '').trim().slice(0, 24);
    const location = String(req.body?.location || '').trim().slice(0, 32);
    const message = String(req.body?.message || '').trim().slice(0, 1000);
    const rawImages = Array.isArray(req.body?.images) ? req.body.images.slice(0, 9) : [];

    if (!message && rawImages.length === 0) {
      return res.status(400).json({ ok: false, error: '请写点文字或至少上传一张图片。' });
    }

    const db = getDb();
    const currentList = ownGet(db.customMoments, CMR24_MOMENTS_KEY);
    if (Array.isArray(currentList) && currentList.length >= CMR24_MAX_MOMENTS) {
      return res.status(400).json({
        ok: false,
        error: `动态已达到上限（最多 ${CMR24_MAX_MOMENTS} 条），可先删除旧动态后再发。`
      });
    }

    const momentId = `m_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const savedImages = [];

    for (let i = 0; i < rawImages.length; i++) {
      const item = typeof rawImages[i] === 'string' ? rawImages[i].trim() : '';
      const match = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(item);
      if (!match) {
        return res.status(400).json({ ok: false, error: '图片格式仅支持 JPG / PNG / WEBP / GIF。' });
      }
      const buf = Buffer.from(match[2], 'base64');
      if (!buf.length || buf.length > CMR24_MAX_IMAGE_BYTES) {
        return res.status(400).json({ ok: false, error: '单张图片大小不能超过 3MB。' });
      }
      const detected = detectImageFile(buf);
      const cleanExt = detected && detected.ext ? detected.ext.replace(/^\./, '').toLowerCase() : '';
      if (!detected || !['jpg', 'png', 'webp', 'gif'].includes(cleanExt)) {
        return res.status(400).json({ ok: false, error: '图片内容校验未通过，仅支持常见静态图片或 GIF。' });
      }
      const filename = `${momentId}-${i}.${cleanExt}`;
      await savePublicUpload(CMR24_MEDIA_FOLDER, filename, buf, detected.mime);
      savedImages.push(`/api/custom/cmr24/moments-media/${filename}`);
    }

    const moment = {
      id: momentId,
      author,
      mood,
      location,
      message,
      images: savedImages,
      likes: 0,
      liked: false,
      comments: [],
      createdAt: new Date().toISOString()
    };

    try {
      await commitDbMutation(draft => {
        if (!draft.customMoments || typeof draft.customMoments !== 'object') {
          draft.customMoments = Object.create(null);
        }
        const list = Array.isArray(ownGet(draft.customMoments, CMR24_MOMENTS_KEY))
          ? ownGet(draft.customMoments, CMR24_MOMENTS_KEY).slice()
          : [];
        if (list.length >= CMR24_MAX_MOMENTS) {
          const err = new Error(`动态已达到上限（最多 ${CMR24_MAX_MOMENTS} 条），可先删除旧动态后再发。`);
          err.statusCode = 400;
          throw err;
        }
        list.unshift(moment);
        draft.customMoments[CMR24_MOMENTS_KEY] = list;
      });
    } catch (err) {
      await Promise.all(
        savedImages.map(src => deletePublicUpload(CMR24_MEDIA_FOLDER, path.basename(src)))
      );
      if (err && err.statusCode) {
        return res.status(err.statusCode).json({ ok: false, error: err.message });
      }
      throw err;
    }

    return res.status(201).json({ ok: true, moment });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/custom/cmr24/moments-media/:filename', async (req, res, next) => {
  try {
    const filename = String(req.params.filename || '');
    if (!/^[\w-]+\.(?:jpg|jpeg|png|webp|gif)$/i.test(filename)) {
      return res.status(404).json({ error: '媒体文件不存在。' });
    }
    const item = await readPublicUpload(CMR24_MEDIA_FOLDER, filename);
    if (!item) return res.status(404).json({ error: '媒体文件不存在。' });
    const detected = detectImageFile(item.buffer);
    if (!detected) return res.status(415).json({ error: '不支持的图片格式。' });
    setSafeMediaHeaders(res);
    res.setHeader('Content-Type', detected.mime || item.mime || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Netlify-CDN-Cache-Control', 'public, max-age=31536000, immutable, durable');
    res.setHeader('Content-Length', String(item.buffer.length));
    return res.send(item.buffer);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/custom/cmr24/moments/:id/like', async (req, res, next) => {
  setCmr24NoStore(res);
  try {
    const targetId = String(req.params.id || '');
    const updated = await commitDbMutation(draft => {
      const list = Array.isArray(ownGet(draft.customMoments, CMR24_MOMENTS_KEY))
        ? ownGet(draft.customMoments, CMR24_MOMENTS_KEY)
        : [];
      const found = list.find(m => m && m.id === targetId);
      if (!found) return null;
      found.liked = !found.liked;
      found.likes = Math.max(0, (Number(found.likes) || 0) + (found.liked ? 1 : -1));
      return found;
    });
    if (!updated) return res.status(404).json({ ok: false, error: '动态不存在。' });
    return res.json({ ok: true, moment: updated });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/custom/cmr24/moments/:id/comments', express.json({ limit: '32kb' }), async (req, res, next) => {
  setCmr24NoStore(res);
  try {
    const targetId = String(req.params.id || '');
    const author = String(req.body?.author || '').trim().slice(0, 24) || '陈美茹';
    const text = String(req.body?.text || '').trim().slice(0, 300);
    if (!text) return res.status(400).json({ ok: false, error: '评论内容不能为空。' });
    const comment = {
      id: `c_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      author,
      text,
      createdAt: new Date().toISOString()
    };
    const updated = await commitDbMutation(draft => {
      const list = Array.isArray(ownGet(draft.customMoments, CMR24_MOMENTS_KEY))
        ? ownGet(draft.customMoments, CMR24_MOMENTS_KEY)
        : [];
      const found = list.find(m => m && m.id === targetId);
      if (!found) return null;
      if (!Array.isArray(found.comments)) found.comments = [];
      found.comments.push(comment);
      return found;
    });
    if (!updated) return res.status(404).json({ ok: false, error: '动态不存在。' });
    return res.status(201).json({ ok: true, moment: updated });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/custom/cmr24/moments/:id', async (req, res, next) => {
  setCmr24NoStore(res);
  try {
    const targetId = String(req.params.id || '');
    const removed = await commitDbMutation(draft => {
      const list = Array.isArray(ownGet(draft.customMoments, CMR24_MOMENTS_KEY))
        ? ownGet(draft.customMoments, CMR24_MOMENTS_KEY)
        : [];
      const idx = list.findIndex(m => m && m.id === targetId);
      if (idx === -1) return null;
      const [item] = list.splice(idx, 1);
      draft.customMoments[CMR24_MOMENTS_KEY] = list;
      return item;
    });
    if (!removed) return res.status(404).json({ ok: false, error: '动态不存在。' });
    if (Array.isArray(removed.images)) {
      await Promise.all(
        removed.images.map(src => {
          const base = path.basename(String(src || ''));
          return /^[\w-]+\.(?:jpg|jpeg|png|webp|gif)$/i.test(base)
            ? deletePublicUpload(CMR24_MEDIA_FOLDER, base)
            : Promise.resolve();
        })
      );
    }
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Static directories: block public access to legacy proofs folder & prevent script execution on uploaded media
app.use('/uploads/proofs', (_req, res) => {
  res.status(403).json({ error: '付款凭证为受保护文件，请通过鉴权接口访问。' });
});
function setSafeMediaHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
}
// New uploads use an opaque folder. Keep existing links without disclosing more of the editing token.
function mediaFolder(token) {
  return 'm_' + crypto.createHash('sha256').update(token).digest('hex').slice(0, 30);
}

function containsMedia(value, path) {
  if (typeof value === 'string') return value === path;
  return Boolean(value && typeof value === 'object' && Object.values(value).some(v => containsMedia(v, path)));
}

function canReadMedia(req) {
  const { folder, filename } = req.params;
  if (!/^(?:m_[a-f0-9]{30}|tk_[a-z0-9]{13})$/.test(folder)) return false;
  const db = getDb();
  const owner = Object.values(db.entitlements).find(ent => ent?.accessToken && (
    folder === ent.accessToken.slice(0, 16) || folder === mediaFolder(ent.accessToken)
  ));
  if (!owner || owner.takedown) return false;
  if (!owner.revoked && owner.boundBrowserId && owner.boundBrowserId === getBrowserCookie(req)) return true;

  if (phone.mediaAllowed(req, owner, sanitizePublicSiteConfig)) return true;

  // A recipient may see only files referenced in the current published revision.
  const site = ownGet(db.sites, owner.slug);
  if (!site || site.accessToken !== owner.accessToken ||
      !containsMedia(sanitizePublicSiteConfig(site.config, site.template), '/uploads/' + folder + '/' + filename)) return false;
  const lock = evaluateSiteLock(site.template, site.config);
  if (!lock.locked) return true;
  if (lock.lockType !== 'passcode') return false;
  const prefix = 'bd_media_' + site.slug + '=';
  const cookie = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(prefix));
  return verifySiteUnlockToken(cookie?.slice(prefix.length), site.slug, site.config.access.passcode);
}

app.get('/uploads/:folder/:filename', async (req, res, next) => {
  try {
    if (!canReadMedia(req)) return res.status(404).json({ error: '媒体文件不存在。' });
    const item = await readPublicUpload(req.params.folder, req.params.filename);
    if (!item) return res.status(404).json({ error: '媒体文件不存在。' });
    const detected = detectImageFile(item.buffer) || detectAudioFile(item.buffer);
    if (!detected) {
      return res.status(415).json({ error: '不支持的媒体文件格式。' });
    }
    setSafeMediaHeaders(res);
    res.setHeader('Content-Type', detected.mime || item.mime || 'application/octet-stream');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');

    const totalLen = item.buffer.length;
    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && /^bytes=\d*-\d*$/.test(rangeHeader.trim())) {
      const [startStr, endStr] = rangeHeader.trim().replace(/^bytes=/, '').split('-');
      const start = startStr === '' ? Math.max(0, totalLen - Number(endStr)) : Number(startStr);
      const end = endStr === '' || startStr === '' ? totalLen - 1 : Math.min(totalLen - 1, Number(endStr));
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end >= totalLen) {
        res.setHeader('Content-Range', `bytes */${totalLen}`);
        return res.status(416).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLen}`);
      res.setHeader('Content-Length', String(end - start + 1));
      return res.send(item.buffer.subarray(start, end + 1));
    }

    res.setHeader('Content-Length', String(totalLen));
    return res.send(item.buffer);
  } catch (err) {
    return next(err);
  }
});
app.get('/qr/:filename', async (req, res, next) => {
  try {
    const item = await readQrImage(req.params.filename);
    if (!item) return res.status(404).json({ error: '收款码图片不存在。' });
    const detected = detectImageFile(item.buffer);
    if (!detected) {
      return res.status(415).json({ error: '收款码图片格式无效。' });
    }
    setSafeMediaHeaders(res);
    res.setHeader('Content-Type', detected.mime || item.mime || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Netlify-CDN-Cache-Control', 'public, max-age=3600, durable');
    res.setHeader('Content-Length', String(item.buffer.length));
    return res.send(item.buffer);
  } catch (err) {
    return next(err);
  }
});
app.use(express.static(PUBLIC_DIR, {
  index: false,
  dotfiles: 'allow',
  setHeaders(res, filePath) {
    const rel = path.relative(PUBLIC_DIR, filePath).replace(/\\/g, '/');
    if (rel.startsWith('assets/') || rel.startsWith('custom/cmr24/assets/') || /^bgm[^/]*\.mp3$/i.test(rel)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Netlify-CDN-Cache-Control', 'public, max-age=31536000, immutable, durable');
    } else if (/\.(?:css|js|json)$/i.test(rel)) {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    } else if (/\.html$/i.test(rel)) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

function sendPublicPage(res, filename) {
  res.sendFile(filename, { root: PUBLIC_DIR, dotfiles: 'allow' });
}

// Helper to get canonical base URL for generated links, QR codes, and payment return checks
function getOrigin(req) {
  const configured = getConfiguredPublicOrigin();
  if (configured) return configured;
  const proto = req.protocol || 'http';
  const forwardedHost = trustProxyEnabled
    ? String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()
    : '';
  const host = forwardedHost || req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

// HttpOnly browser-lock cookie helpers (enforces same-browser editing)
const BROWSER_COOKIE_NAME = 'bd_device_id';
function getBrowserCookie(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === BROWSER_COOKIE_NAME) {
      const val = part.slice(idx + 1).trim();
      if (/^br_[a-f0-9]{24}$/.test(val)) return val;
    }
  }
  return '';
}

function ensureBrowserCookie(req, res) {
  let id = getBrowserCookie(req);
  if (!id) {
    id = 'br_' + crypto.randomBytes(12).toString('hex');
    const isHttps = req.secure || getConfiguredPublicOrigin().startsWith('https://');
    const secureFlag = isHttps ? '; Secure' : '';
    res.append(
      'Set-Cookie',
      `${BROWSER_COOKIE_NAME}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secureFlag}`
    );
  }
  return id;
}

// Auth middleware: Studio access token + same-browser binding check
async function requireEntitlement(req, res, next) {
  const token = (req.headers['x-access-token'] || '').toString().trim();
  if (!token) {
    return res.status(401).json({ error: '缺少定制通行证，请先完成付款或兑换解锁。', code: 'NO_TOKEN' });
  }
  const ent = /^tk_[a-z0-9]{20}$/.test(token) ? ownGet(getDb().entitlements, token) : undefined;
  if (!ent || typeof ent !== 'object') {
    return res.status(401).json({ error: '定制通行证无效或已过期，请核对或重新解锁。', code: 'INVALID_TOKEN' });
  }
  if (ent.revoked) {
    return res.status(403).json({
      error: '该订单已全额退款，对应的定制通行证已作废。',
      code: 'ENTITLEMENT_REVOKED'
    });
  }
  const reqBrowserId = getBrowserCookie(req);
  if (!ent.boundBrowserId) {
    const newBrowserId = ensureBrowserCookie(req, res);
    await commitDbMutation(draft => {
      const dEnt = ownGet(draft.entitlements, token);
      if (dEnt && !dEnt.boundBrowserId) dEnt.boundBrowserId = newBrowserId;
    });
    req.entitlement = ownGet(getDb().entitlements, token);
    if (!req.entitlement || req.entitlement.revoked || req.entitlement.boundBrowserId !== newBrowserId) {
      return res.status(403).json({ error: '请重新核验接力码。', code: 'BROWSER_MISMATCH' });
    }
  } else if (ent.boundBrowserId !== reqBrowserId) {
    return res.status(403).json({
      error: '该定制通行证已在其他浏览器接管编辑。如需切回当前浏览器，请重新输入激活码或接力码即可同步云端草稿继续修改。',
      code: 'BROWSER_MISMATCH'
    });
  } else {
    req.entitlement = ent;
  }
  next();
}

const MAX_PUBLISHES = 2;

function getEntitlementPublishCount(ent) {
  if (!ent) return 0;
  const raw = Number(ent.publishCount);
  if (Number.isInteger(raw) && raw >= 0) return raw;
  return (ent.published || ent.slug) ? 1 : 0;
}

function isEntitlementLocked(ent) {
  if (!ent) return true;
  if (ent.takedown) return true;
  return getEntitlementPublishCount(ent) >= MAX_PUBLISHES;
}

function requireUnpublished(req, res, next) {
  if (req.entitlement && isEntitlementLocked(req.entitlement)) {
    return res.status(403).json({
      error: '该通行证的 2 次正式发布机会已全部用完，页面已锁定，无法继续修改。',
      code: 'ALREADY_PUBLISHED'
    });
  }
  next();
}

// Strict own-property + finite-expiry check (prevents Object.prototype property bypass!)
function getValidAdminSession(token) {
  if (typeof token !== 'string' || !/^adm_[a-f0-9]{48}$/.test(token)) return null;
  const sessions = getDb().adminSessions;
  const session = ownGet(sessions, token);
  if (!session || typeof session !== 'object') return null;
  if (typeof session.expiresAt !== 'number' || !Number.isFinite(session.expiresAt) || Date.now() > session.expiresAt) {
    delete sessions[token];
    return null;
  }
  return session;
}

// Auth middleware: Merchant Admin token
function requireAdmin(req, res, next) {
  const token = (req.headers['x-admin-token'] || '').toString().trim();
  if (!token) return res.status(401).json({ error: '请先登录商家管理后台。' });
  if (!getValidAdminSession(token)) {
    return res.status(401).json({ error: '管理员登录已过期，请重新登录。' });
  }
  req.adminToken = token;
  next();
}

// Memory-buffered Multer parsers; files are ONLY persisted AFTER auth + server-side magic-byte inspection
const studioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 }
});

const imageOnlyUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 6 * 1024 * 1024, files: 1 }
});

// ==================== PAGE ROUTES ====================

app.get('/', (_req, res) => {
  sendPublicPage(res, 'index.html');
});

app.get('/demo', (_req, res) => {
  sendPublicPage(res, 'party.html');
});

app.get('/demo/letter', (_req, res) => {
  sendPublicPage(res, 'letter-player.html');
});

app.get('/studio', (req, res) => {
  const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
  if (token) {
    const ent = ownGet(getDb().entitlements, token);
    if (ent && normalizeTemplate(ent.template) === 'letter') {
      return res.redirect(302, studioUrlForToken(token, 'letter'));
    }
  }
  sendPublicPage(res, 'studio.html');
});

app.get('/studio/letter', (req, res) => {
  const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
  if (token) {
    const ent = ownGet(getDb().entitlements, token);
    if (ent && normalizeTemplate(ent.template) === 'party') {
      return res.redirect(302, studioUrlForToken(token, 'party'));
    }
  }
  sendPublicPage(res, 'letter-studio.html');
});

app.get('/admin', (_req, res) => {
  sendPublicPage(res, 'admin.html');
});

app.get('/payment/alipay/return', (_req, res) => {
  sendPublicPage(res, 'alipay-return.html');
});

app.get('/p/:slug', (req, res) => {
  const slug = sanitizeSlug(req.params.slug);
  const db = getDb();
  if (isCmr24Slug(db, slug)) {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Netlify-CDN-Cache-Control', 'no-store');
    return sendPublicPage(res, 'custom/cmr24/index.html');
  }
  const site = slug ? ownGet(db.sites, slug) : null;
  if (!slug || !site) {
    const isRetired = Boolean(slug && ownGet(db.retiredSlugs, slug));
    const title = isRetired ? '该专属生日页面已下架' : '派对还未开场';
    const desc = isRetired
      ? '这个专属生日网址已下架并停止访问。<br>如需重新制作，可以回到主页定制一份新的专属生日网站。'
      : '这个专属生日链接不存在，或者还没有正式发布。<br>你可以回到主页体验示例，或定制一份专属生日网站。';
    return res.status(404).send(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#faf4eb;color:#473c38;font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif;padding:24px}
  .box{max-width:440px;text-align:center;background:#fffaf3;border:1px solid #d9c9bc;border-radius:16px;padding:40px 28px;box-shadow:0 16px 40px rgba(71,60,56,.08)}
  h1{font-family:Georgia,"Noto Serif SC",serif;font-weight:400;color:#9d4f62;margin:0 0 12px;font-size:28px}
  p{color:#887871;line-height:1.8;font-size:14px;margin:0 0 24px}
  a{display:inline-block;padding:12px 24px;border-radius:999px;background:#9d4f62;color:#fff8ef;text-decoration:none;font-size:14px}
</style></head>
<body><div class="box"><h1>${title}</h1><p>${desc}</p><a href="/">返回宣传主页</a></div></body></html>`);
  }
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.setHeader('Netlify-CDN-Cache-Control', 'public, max-age=31536000, durable');
  res.setHeader('Netlify-Cache-Tag', `site-${slug}`);
  sendPublicPage(res, normalizeTemplate(site.template) === 'letter' ? 'letter-player.html' : 'party.html');
});

// ==================== PUBLIC STORE & PAYMENT API ====================

app.get('/api/store', (req, res) => {
  res.json({
    ...getPublicSettings(),
    sandboxMode: Boolean(getDb().settings.sandboxMode && localSimulationAllowed(req)),
    alipayOnline: alipay.getPublicAlipayStatus(getOrigin(req))
  });
});

function localSimulationAllowed(req) {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
  return !netlifyGetContext && process.env.NETLIFY !== 'true' && process.env.NODE_ENV !== 'production'
    && !getConfiguredPublicOrigin() && local.includes(req.socket.remoteAddress)
    && ['localhost', '127.0.0.1', '[::1]'].includes(req.hostname)
    && !req.headers.forwarded && !req.headers['x-forwarded-for']
    && alipay.getAlipayMode() === 'sandbox';
}

function hasValidAdminToken(req) {
  const token = (req.headers['x-admin-token'] || '').toString().trim();
  return Boolean(getValidAdminSession(token));
}

function canAccessOrder(req, order) {
  if (!order) return false;
  if (hasValidAdminToken(req)) return true;
  const reqBrowserId = getBrowserCookie(req);
  return Boolean(reqBrowserId && order.creatorBrowserId && order.creatorBrowserId === reqBrowserId);
}

const pendingQueryAttempts = new Map();

// Reconcile a single Alipay order via server-side alipay.trade.query (atomic persistence-before-visibility)
async function queryAndSyncAlipayOrder(orderOrId) {
  const orderId = typeof orderOrId === 'string' ? orderOrId : orderOrId.orderId;
  const currentOrder = getDb().orders.find(o => o.orderId === orderId);
  if (!currentOrder) throw new Error('支付宝订单不存在。');

  const activeCfg = alipay.loadActiveAlipayConfig();
  if (currentOrder.alipayMode && activeCfg.mode && currentOrder.alipayMode !== activeCfg.mode) {
    throw new Error('该订单所属的支付宝环境与当前运行模式不一致，已拒绝跨环境同步。');
  }

  pendingQueryAttempts.set(orderId, (pendingQueryAttempts.get(orderId) || 0) + 1);

  const q = await alipay.queryTrade({
    outTradeNo: currentOrder.orderId,
    tradeNo: currentOrder.alipayTradeNo || undefined
  });

  const needsMetaUpdate =
    (q.tradeNo && currentOrder.alipayTradeNo !== q.tradeNo) ||
    (q.tradeStatus && currentOrder.alipayTradeStatus !== q.tradeStatus);

  if (q.businessState === 'PAID') {
    if (!alipay.queryResultMatchesOrder(currentOrder, q)) {
      // A mismatched response must not change the transaction identity used by later queries.
      return {
        ...q,
        order: getDb().orders.find(o => o.orderId === orderId),
        businessState: 'UNKNOWN',
        mismatch: true,
        error: '支付宝查询返回的订单号或金额与本地订单不一致，已拒绝放行。'
      };
    }
    const updatedOrder = await markAlipayOrderPaidIdempotently(orderId, {
      tradeNo: q.tradeNo,
      tradeStatus: q.tradeStatus,
      source: 'alipay-query'
    });
    return { ...q, order: updatedOrder };
  }

  if (q.businessState === 'CLOSED') {
    if (currentOrder.status === 'pending') {
      const updatedOrder = await commitDbMutation(draft => {
        const o = draft.orders.find(x => x.orderId === orderId);
        if (!o) return null;
        if (q.tradeNo) o.alipayTradeNo = q.tradeNo;
        if (q.tradeStatus) o.alipayTradeStatus = q.tradeStatus;
        if (o.status === 'pending') o.status = 'closed';
        return o;
      });
      return { ...q, order: updatedOrder };
    }

    if (currentOrder.status === 'paid' || currentOrder.status === 'partial_refunded') {
      const fieldsConsistent =
        (!q.outTradeNo || q.outTradeNo === currentOrder.orderId)
        && (!q.totalAmount || alipay.amountEquals(currentOrder.amount, q.totalAmount));
      if (!fieldsConsistent) {
        return {
          ...q,
          order: currentOrder,
          businessState: 'UNKNOWN',
          mismatch: true,
          error: '支付宝查询返回的订单号或金额与本地订单不一致，已跳过关单退款同步。'
        };
      }

      // Per Alipay trade lifecycle, an already-paid trade only transitions to TRADE_CLOSED on full refund
      // (including full refunds executed directly in Alipay Merchant Portal). Reconcile refund queries first.
      const existingRefunds = Array.isArray(currentOrder.refunds) ? currentOrder.refunds : [];
      const requestNosToCheck = new Set(
        existingRefunds
          .filter(r => r && r.outRequestNo && r.status !== 'REFUND_SUCCESS')
          .map(r => r.outRequestNo)
      );
      requestNosToCheck.add(currentOrder.orderId); // Default out_request_no for full refunds without custom request ID

      const checkedRefunds = [];
      for (const outRequestNo of requestNosToCheck) {
        try {
          const rq = await alipay.queryRefund({
            outTradeNo: currentOrder.orderId,
            tradeNo: q.tradeNo || currentOrder.alipayTradeNo || undefined,
            outRequestNo
          });
          checkedRefunds.push({ outRequestNo, result: rq });
        } catch {
          // Non-fatal: verified TRADE_CLOSED on a previously paid trade still proves full refund
        }
      }

      const updatedOrder = await commitDbMutation(draft => {
        const o = draft.orders.find(x => x.orderId === orderId);
        if (!o) return null;
        if (q.tradeNo) o.alipayTradeNo = q.tradeNo;
        if (q.tradeStatus) o.alipayTradeStatus = q.tradeStatus;
        if (!['paid', 'partial_refunded', 'refunded'].includes(o.status)) return o;

        o.refunds = Array.isArray(o.refunds) ? o.refunds : [];
        const nowIso = new Date().toISOString();
        let newlyConfirmedCents = 0n;
        for (const { outRequestNo, result: rq } of checkedRefunds) {
          const rec = o.refunds.find(r => r.outRequestNo === outRequestNo);
          if (rec) {
            rec.lastQueriedAt = nowIso;
            if (rq.refundStatus) rec.refundStatus = rq.refundStatus;
            if (rq.refunded) {
              if (rec.status !== 'REFUND_SUCCESS') {
                newlyConfirmedCents += alipay.amountToCents(rec.amount) || 0n;
              }
              rec.status = 'REFUND_SUCCESS';
              rec.confirmedAt = rec.confirmedAt || nowIso;
            }
          } else if (rq.refunded) {
            const amtText = alipay.normalizeAmountText(rq.refundAmount || o.amount) || alipay.normalizeAmountText(o.amount);
            o.refunds.push({
              outRequestNo,
              amount: amtText,
              reason: '支付宝侧全额退款核对同步',
              status: 'REFUND_SUCCESS',
              refundStatus: rq.refundStatus || 'REFUND_SUCCESS',
              fundChange: 'Y',
              tradeNo: o.alipayTradeNo || q.tradeNo || '',
              requestedAt: nowIso,
              confirmedAt: nowIso,
              lastQueriedAt: nowIso,
              source: 'alipay-external-sync',
              syntheticDiff: false
            });
            newlyConfirmedCents += alipay.amountToCents(amtText) || 0n;
          }
        }

        const totalCents = alipay.amountToCents(o.amount);
        o.status = 'refunded';
        o.refundedAt = o.refundedAt || nowIso;
        recomputeOrderRefundAccounting(o, draft, {
          alipayCumulativeRefundFee: totalCents ? alipay.centsToAmountText(totalCents) : '',
          newlyConfirmedCents,
          tradeNo: q.tradeNo || '',
          reconcileReason: '支付宝商家平台全额退款关单同步（TRADE_CLOSED）',
          reconcileSource: 'alipay-trade-closed-sync'
        });
        return o;
      });
      return { ...q, businessState: 'REFUNDED', order: updatedOrder };
    }
  }

  if (needsMetaUpdate) {
    const updatedOrder = await commitDbMutation(draft => {
      const o = draft.orders.find(x => x.orderId === orderId);
      if (!o) return null;
      if (q.tradeNo) o.alipayTradeNo = q.tradeNo;
      if (q.tradeStatus) o.alipayTradeStatus = q.tradeStatus;
      return o;
    });
    return { ...q, order: updatedOrder };
  }

  return { ...q, order: currentOrder };
}

// Per-browser Alipay checkout coalescing so parallel clicks/retries share ONE order instead of creating duplicates
const inFlightAlipayCheckouts = new Map();

async function executeAlipayPagePay(req, browserId) {
  const db = getDb();
  const activeCfg = alipay.loadActiveAlipayConfig();
  const requestOrigin = getOrigin(req);
  const template = normalizeTemplate(req.body?.template);
  const currentAmount = getPriceForTemplate(db.settings, template);
  const subjectText = template === 'letter'
    ? '岁岁信笺·专属生日网站定制通行证'
    : '星愿派对·专属生日网站定制通行证';
  const prevOrderId = typeof req.body?.previousOrderId === 'string' ? req.body.previousOrderId.trim() : '';
  const checkoutKey = typeof req.body?.checkoutKey === 'string' ? req.body.checkoutKey.trim().slice(0, 80) : '';

  const buildReusableOrderResponse = existingOrder => {
    const existingTpl = normalizeTemplate(existingOrder.template);
    const existingSubject = existingTpl === 'letter'
      ? '岁岁信笺·专属生日网站定制通行证'
      : '星愿派对·专属生日网站定制通行证';
    const payForm = alipay.createPagePayForm({
      outTradeNo: existingOrder.orderId,
      totalAmount: existingOrder.amount,
      subject: existingSubject,
      requestOrigin
    });
    return {
      statusCode: 200,
      body: {
        ok: true,
        reused: true,
        template: existingTpl,
        orderId: existingOrder.orderId,
        amount: payForm.totalAmount,
        currency: existingOrder.currency,
        mode: payForm.mode,
        returnUrl: payForm.returnUrl,
        hasNotifyUrl: payForm.hasNotifyUrl,
        paymentHtml: payForm.paymentHtml
      }
    };
  };

  // 1) If client passes a fixed checkoutKey for this checkout attempt, reuse existing pending order
  if (checkoutKey) {
    const byKey = db.orders.find(
      o =>
        o.channel === 'alipay-webpay' &&
        o.creatorBrowserId === browserId &&
        o.checkoutKey === checkoutKey &&
        normalizeTemplate(o.template) === template &&
        o.alipayMode === activeCfg.mode
    );
    if (byKey) {
      const recEnt = getRecoverableOrderEntitlement(byKey);
      if (recEnt) {
        const recTpl = normalizeTemplate(recEnt.template || byKey.template);
        return {
          statusCode: 200,
          body: {
            ok: true,
            alreadyPaid: true,
            template: recTpl,
            orderId: byKey.orderId,
            accessToken: recEnt.accessToken,
            studioUrl: studioUrlForToken(recEnt.accessToken, recTpl)
          }
        };
      }
      if (
        byKey.status === 'pending'
        && Number(byKey.amount) === currentAmount
        && (!byKey.expiresAt || new Date(byKey.expiresAt).getTime() > Date.now())
      ) {
        return buildReusableOrderResponse(byKey);
      }
    }
  }

  // 2) If buyer retries while an older unpaid order exists in this browser, query/close safely and reuse any replacement
  let linkedPrevOrderId = '';
  if (prevOrderId) {
    const prevOrder = db.orders.find(
      o => o.orderId === prevOrderId && o.channel === 'alipay-webpay' && o.creatorBrowserId === browserId
    );
    if (prevOrder) {
      const prevEnt = getRecoverableOrderEntitlement(prevOrder);
      if (prevEnt) {
        const prevTpl = normalizeTemplate(prevEnt.template || prevOrder.template);
        return {
          statusCode: 200,
          body: {
            ok: true,
            alreadyPaid: true,
            template: prevTpl,
            orderId: prevOrder.orderId,
            accessToken: prevEnt.accessToken,
            studioUrl: studioUrlForToken(prevEnt.accessToken, prevTpl)
          }
        };
      }

      // If this old order was already replaced by a newer order in an earlier retry, reuse that replacement!
      if (prevOrder.replacedByOrderId) {
        const replacement = db.orders.find(
          o => o.orderId === prevOrder.replacedByOrderId && o.channel === 'alipay-webpay' && o.creatorBrowserId === browserId
        );
        if (replacement) {
          const repEnt = getRecoverableOrderEntitlement(replacement);
          if (repEnt) {
            const repTpl = normalizeTemplate(repEnt.template || replacement.template);
            return {
              statusCode: 200,
              body: {
                ok: true,
                alreadyPaid: true,
                template: repTpl,
                orderId: replacement.orderId,
                accessToken: repEnt.accessToken,
                studioUrl: studioUrlForToken(repEnt.accessToken, repTpl)
              }
            };
          }
          if (
            replacement.status === 'pending' &&
            normalizeTemplate(replacement.template) === template &&
            Number(replacement.amount) === currentAmount &&
            replacement.alipayMode === activeCfg.mode
          ) {
            return buildReusableOrderResponse(replacement);
          }
        }
      }

      if (prevOrder.status === 'pending') {
        let check;
        try {
          check = await queryAndSyncAlipayOrder(prevOrder.orderId);
        } catch {
          return {
            statusCode: 409,
            body: {
              error: '上一笔未支付订单状态查询暂未返回，为避免重复扣款已暂停新建订单，请点击「查询订单状态」或稍后重试。',
              orderId: prevOrder.orderId
            }
          };
        }

        const syncedPrev = check.order || getDb().orders.find(o => o.orderId === prevOrder.orderId);
        const syncedEnt = getRecoverableOrderEntitlement(syncedPrev);
        if (check.businessState === 'PAID' && syncedEnt) {
          const syncedTpl = normalizeTemplate(syncedEnt.template || syncedPrev.template);
          return {
            statusCode: 200,
            body: {
              ok: true,
              alreadyPaid: true,
              template: syncedTpl,
              orderId: syncedPrev.orderId,
              accessToken: syncedEnt.accessToken,
              studioUrl: studioUrlForToken(syncedEnt.accessToken, syncedTpl)
            }
          };
        }

        if (check.businessState === 'PENDING_PAYMENT') {
          if (check.subCode === 'ACQ.TRADE_NOT_EXIST') {
            await commitDbMutation(draft => {
              const o = draft.orders.find(x => x.orderId === prevOrder.orderId);
              if (o && o.status === 'pending') {
                o.status = 'closed';
                o.alipayTradeStatus = 'TRADE_CLOSED';
              }
            });
          } else {
            let closeRes = null;
            try {
              closeRes = await alipay.closeTrade({
                outTradeNo: prevOrder.orderId,
                tradeNo: (syncedPrev && syncedPrev.alipayTradeNo) || undefined
              });
            } catch {
              closeRes = { ok: false, needsRequery: true };
            }

            if (closeRes && closeRes.ok) {
              await commitDbMutation(draft => {
                const o = draft.orders.find(x => x.orderId === prevOrder.orderId);
                if (o && o.status === 'pending') {
                  o.status = 'closed';
                  o.alipayTradeStatus = 'TRADE_CLOSED';
                }
              });
            } else {
              let recheck;
              try {
                recheck = await queryAndSyncAlipayOrder(prevOrder.orderId);
              } catch {
                return {
                  statusCode: 409,
                  body: {
                    error: '上一笔未支付订单关单结果待确认，为避免重复扣款已暂停新建订单，请先点击「查询订单状态」确认后再试。',
                    orderId: prevOrder.orderId
                  }
                };
              }

              const reSynced = recheck.order || getDb().orders.find(o => o.orderId === prevOrder.orderId);
              const reEnt = getRecoverableOrderEntitlement(reSynced);
              if (recheck.businessState === 'PAID' && reEnt) {
                const reTpl = normalizeTemplate(reEnt.template || reSynced.template);
                return {
                  statusCode: 200,
                  body: {
                    ok: true,
                    alreadyPaid: true,
                    template: reTpl,
                    orderId: reSynced.orderId,
                    accessToken: reEnt.accessToken,
                    studioUrl: studioUrlForToken(reEnt.accessToken, reTpl)
                  }
                };
              }

              if (recheck.businessState !== 'CLOSED') {
                return {
                  statusCode: 409,
                  body: {
                    error: '上一笔支付宝订单尚未确认关闭，为避免重复付款请先完成或查询原订单状态。',
                    orderId: prevOrder.orderId
                  }
                };
              }
            }
          }
        } else if (check.businessState !== 'CLOSED') {
          return {
            statusCode: 409,
            body: {
              error: '上一笔支付宝订单状态暂不明确，为避免重复扣款已暂停新建订单，请点击「查询订单状态」复核。',
              orderId: prevOrder.orderId
            }
          };
        }
      }
      linkedPrevOrderId = prevOrder.orderId;
    }
  }

  const now = new Date();
  const orderId = 'ORD' + now.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + randomId('', 4).toUpperCase();
  const payCode = randomPayCode();

  const order = {
    orderId,
    payCode,
    template,
    channel: 'alipay-webpay',
    alipayMode: activeCfg.mode,
    checkoutKey: checkoutKey || '',
    replacesOrderId: linkedPrevOrderId || '',
    replacedByOrderId: '',
    alipayTradeNo: '',
    alipayTradeStatus: '',
    alipayEvents: [],
    refunds: [],
    amount: currentAmount,
    currency: getDb().settings.currency || '¥',
    creatorBrowserId: browserId,
    buyerContact: typeof req.body?.buyerContact === 'string' ? req.body.buyerContact.trim().slice(0, 60) : '',
    buyerNote: '',
    proofImageFile: '',
    proofImageUrl: '',
    proofSubmitted: false,
    status: 'pending',
    rejectReason: '',
    accessToken: null,
    createdAt: now.toISOString(),
    paidAt: null,
    lastQueryAt: null,
    queryAttempts: 0,
    expiresAt: new Date(now.getTime() + 30 * 60 * 1000).toISOString()
  };

  const payForm = alipay.createPagePayForm({
    outTradeNo: order.orderId,
    totalAmount: order.amount,
    subject: subjectText,
    requestOrigin
  });

  await commitDbMutation(draft => {
    if (linkedPrevOrderId) {
      const dPrev = draft.orders.find(o => o.orderId === linkedPrevOrderId);
      if (dPrev) dPrev.replacedByOrderId = order.orderId;
    }
    draft.orders.unshift(order);
  });

  return {
    statusCode: 201,
    body: {
      ok: true,
      template,
      orderId: order.orderId,
      amount: payForm.totalAmount,
      currency: order.currency,
      mode: payForm.mode,
      returnUrl: payForm.returnUrl,
      hasNotifyUrl: payForm.hasNotifyUrl,
      paymentHtml: payForm.paymentHtml
    }
  };
}

// 1. Alipay WebPay Checkout (alipay.trade.page.pay, PC + H5 unified)
app.post('/api/alipay/page-pay', requireSameOriginIfPresent, orderCreateLimiter, async (req, res) => {
  try {
    const browserId = ensureBrowserCookie(req, res);
    const flightKey = `${browserId}:${normalizeTemplate(req.body?.template)}`;
    if (inFlightAlipayCheckouts.has(flightKey)) {
      const shared = await inFlightAlipayCheckouts.get(flightKey);
      return res.status(shared.statusCode).json(shared.body);
    }
    const promise = executeAlipayPagePay(req, browserId);
    inFlightAlipayCheckouts.set(flightKey, promise);
    try {
      const result = await promise;
      return res.status(result.statusCode).json(result.body);
    } finally {
      if (inFlightAlipayCheckouts.get(flightKey) === promise) {
        inFlightAlipayCheckouts.delete(flightKey);
      }
    }
  } catch (err) {
    res.status(400).json({ error: err.message || '支付宝下单失败，请稍后重试。' });
  }
});

// 2. Alipay Sync Return Verification (verifies signature or owning browser session, NEVER trusts return params as payment proof)
app.post('/api/alipay/return/verify', requireSameOriginIfPresent, alipayReturnLimiter, async (req, res) => {
  const params = req.body && req.body.params && typeof req.body.params === 'object' ? req.body.params : {};
  const outTradeNo = String(params.out_trade_no || '').trim();
  if (!outTradeNo) {
    return res.status(400).json({ error: '缺少商户订单号参数。' });
  }

  const db = getDb();
  const order = db.orders.find(o => o.orderId === outTradeNo && o.channel === 'alipay-webpay');
  if (!order) {
    return res.status(404).json({ error: '未找到对应的商户订单。' });
  }

  const sigCheck = alipay.verifySyncReturnSignature(params);
  const ownedByBrowser = canAccessOrder(req, order);

  if (!sigCheck.ok && !ownedByBrowser) {
    return res.status(403).json({
      error: '同步回跳签名校验未通过，且当前浏览器与下单浏览器不一致，已拒绝展示订单状态。'
    });
  }

  if (params.total_amount && !alipay.amountEquals(order.amount, params.total_amount)) {
    return res.status(400).json({ error: '回跳金额与商户订单金额不一致。' });
  }

  // Already confirmed via signed async notify or previous query (handles both paid & partial_refunded; blocks refunded)
  if (order.status === 'refunded') {
    return res.json({
      ok: true,
      orderId: order.orderId,
      tradeNo: order.alipayTradeNo || '',
      amount: order.amount,
      status: order.status,
      businessState: 'REFUNDED',
      entitlementActive: false,
      signatureVerified: sigCheck.ok
    });
  }
  const existingEnt = getRecoverableOrderEntitlement(order);
  if (existingEnt) {
    const existingTpl = normalizeTemplate(existingEnt.template || order.template);
    return res.json({
      ok: true,
      orderId: order.orderId,
      template: existingTpl,
      tradeNo: order.alipayTradeNo || '',
      amount: order.amount,
      status: order.status,
      businessState: 'PAID',
      entitlementActive: true,
      signatureVerified: sigCheck.ok,
      accessToken: ownedByBrowser ? existingEnt.accessToken : undefined,
      studioUrl: ownedByBrowser ? studioUrlForToken(existingEnt.accessToken, existingTpl) : undefined
    });
  }

  // Actively query Alipay server-side; sync return params alone NEVER unlock entitlement
  try {
    const q = await queryAndSyncAlipayOrder(order.orderId);
    const latest = q.order || getDb().orders.find(o => o.orderId === order.orderId) || order;
    const activeEnt = getRecoverableOrderEntitlement(latest);
    const activeTpl = normalizeTemplate((activeEnt && activeEnt.template) || latest.template);
    const payload = {
      ok: true,
      orderId: latest.orderId,
      template: activeTpl,
      tradeNo: latest.alipayTradeNo || q.tradeNo || '',
      amount: latest.amount,
      status: latest.status,
      tradeStatus: q.tradeStatus || '',
      businessState: latest.status === 'refunded' ? 'REFUNDED' : q.businessState,
      entitlementActive: Boolean(activeEnt),
      signatureVerified: sigCheck.ok
    };
    if (activeEnt && ownedByBrowser) {
      payload.accessToken = activeEnt.accessToken;
      payload.studioUrl = studioUrlForToken(activeEnt.accessToken, activeTpl);
    }
    return res.json(payload);
  } catch (err) {
    return res.json({
      ok: true,
      orderId: order.orderId,
      tradeNo: order.alipayTradeNo || '',
      amount: order.amount,
      status: order.status,
      businessState: 'UNKNOWN',
      signatureVerified: sigCheck.ok,
      message: err.message || '正在等待支付宝交易状态同步'
    });
  }
});

// 3. Alipay Trade Query (alipay.trade.query)
app.get('/api/alipay/orders/:orderId/query', alipayQueryLimiter, async (req, res) => {
  const order = getDb().orders.find(o => o.orderId === req.params.orderId && o.channel === 'alipay-webpay');
  if (!order) return res.status(404).json({ error: '支付宝订单不存在。' });
  if (!canAccessOrder(req, order)) {
    return res.status(403).json({ error: '无权查询该订单，请在原下单浏览器或商家后台操作。' });
  }

  try {
    const q = await queryAndSyncAlipayOrder(order.orderId);
    const latest = q.order || getDb().orders.find(o => o.orderId === order.orderId) || order;
    const activeEnt = getRecoverableOrderEntitlement(latest);
    const activeTpl = normalizeTemplate((activeEnt && activeEnt.template) || latest.template);
    const payload = {
      ok: true,
      orderId: latest.orderId,
      template: activeTpl,
      tradeNo: latest.alipayTradeNo || q.tradeNo || '',
      amount: latest.amount,
      status: latest.status,
      tradeStatus: q.tradeStatus || '',
      businessState: latest.status === 'refunded' ? 'REFUNDED' : q.businessState,
      entitlementActive: Boolean(activeEnt),
      code: q.code,
      subCode: q.subCode || '',
      subMsg: q.subMsg || ''
    };
    if (activeEnt) {
      payload.accessToken = activeEnt.accessToken;
      payload.studioUrl = studioUrlForToken(activeEnt.accessToken, activeTpl);
    }
    return res.json(payload);
  } catch (err) {
    // 待支付/未知状态不得返回 HTTP 500
    return res.json({
      ok: false,
      orderId: order.orderId,
      tradeNo: order.alipayTradeNo || '',
      amount: order.amount,
      status: order.status,
      businessState: 'UNKNOWN',
      error: err.message || '查询交易状态暂时失败，请稍后重试。'
    });
  }
});

// 4. Alipay Trade Close (alipay.trade.close - unpaid orders only)
app.post('/api/alipay/orders/:orderId/close', requireSameOriginIfPresent, alipayActionLimiter, async (req, res) => {
  const order = getDb().orders.find(o => o.orderId === req.params.orderId && o.channel === 'alipay-webpay');
  if (!order) return res.status(404).json({ error: '支付宝订单不存在。' });
  if (!canAccessOrder(req, order)) {
    return res.status(403).json({ error: '无权关闭该订单。' });
  }
  if (order.status === 'paid' || order.status === 'refunded' || order.status === 'partial_refunded') {
    return res.status(409).json({ error: '已支付订单不支持关闭交易，请使用退款接口处理。' });
  }

  try {
    const result = await alipay.closeTrade({
      outTradeNo: order.orderId,
      tradeNo: order.alipayTradeNo || undefined
    });
    if (result.ok) {
      await commitDbMutation(draft => {
        const o = draft.orders.find(x => x.orderId === order.orderId);
        if (o && o.status === 'pending') {
          o.status = 'closed';
          o.alipayTradeStatus = 'TRADE_CLOSED';
        }
      });
    } else if (result.needsRequery) {
      try {
        await queryAndSyncAlipayOrder(order.orderId);
      } catch {
        // leave local state untouched if requery fails
      }
    }
    const latest = getDb().orders.find(o => o.orderId === order.orderId) || order;
    return res.json({
      ok: result.ok || latest.status === 'closed',
      orderId: latest.orderId,
      status: latest.status,
      code: result.code,
      subCode: result.subCode,
      subMsg: result.subMsg
    });
  } catch (err) {
    return res.status(400).json({ error: err.message || '关闭交易失败。' });
  }
});

// Per-order refund mutex to prevent concurrent refund requests from racing quota checks
const inFlightRefundOrders = new Set();

// 5. Alipay Trade Refund (alipay.trade.refund - Admin only, exact BigInt cent validation & retry idempotency)
app.post('/api/admin/alipay/orders/:orderId/refund', requireAdmin, async (req, res) => {
  const db = getDb();
  const order = db.orders.find(o => o.orderId === req.params.orderId && o.channel === 'alipay-webpay');
  if (!order) return res.status(404).json({ error: '支付宝订单不存在。' });
  if (!['paid', 'partial_refunded'].includes(order.status)) {
    return res.status(409).json({ error: '仅已支付订单支持发起退款。' });
  }
  if (inFlightRefundOrders.has(order.orderId)) {
    return res.status(409).json({ error: '该订单已有退款请求正在处理中，请等待当前请求完成后再操作。' });
  }

  inFlightRefundOrders.add(order.orderId);
  try {
    order.refunds = Array.isArray(order.refunds) ? order.refunds : [];
    const totalCents = alipay.amountToCents(order.amount);
    const requestedAmountText = alipay.normalizeAmountText(
      req.body?.refundAmount !== undefined && req.body?.refundAmount !== ''
        ? req.body.refundAmount
        : order.amount
    );
    if (!requestedAmountText) {
      return res.status(400).json({ error: '退款金额格式不正确（需精确到小数点后两位）。' });
    }
    const requestedCents = alipay.amountToCents(requestedAmountText);
    if (requestedCents < 1n) {
      return res.status(400).json({ error: '退款金额不能小于 0.01 元。' });
    }

    const refundReason = typeof req.body?.refundReason === 'string' && req.body.refundReason.trim()
      ? req.body.refundReason.trim().slice(0, 120)
      : '商家后台退款';
    const providedOutRequestNo = typeof req.body?.outRequestNo === 'string' ? req.body.outRequestNo.trim() : '';

    let refundRecord = null;
    if (providedOutRequestNo) {
      // Retry of an existing refund request: MUST reuse exact out_request_no and refund_amount
      refundRecord = order.refunds.find(r => r.outRequestNo === providedOutRequestNo);
      if (!refundRecord) {
        return res.status(404).json({ error: '指定的退款请求号不存在，请检查 outRequestNo。' });
      }
      if (refundRecord.status === 'REFUND_SUCCESS') {
        return res.json({ ok: true, idempotent: true, refund: refundRecord, orderStatus: order.status });
      }
      if (!alipay.amountEquals(refundRecord.amount, requestedAmountText)) {
        return res.status(400).json({ error: '重试退款必须与原退款请求金额完全一致。' });
      }
      const retryPrep = await commitDbMutation(draft => {
        const dOrder = draft.orders.find(o => o.orderId === order.orderId);
        const rec = dOrder && Array.isArray(dOrder.refunds)
          ? dOrder.refunds.find(r => r.outRequestNo === providedOutRequestNo)
          : null;
        if (!rec) {
          const err = new Error('指定的退款请求号不存在。');
          err.statusCode = 404;
          throw err;
        }
        if (rec.status === 'REFUND_SUCCESS') {
          return { alreadyConfirmed: true, refund: rec, orderStatus: dOrder.status };
        }
        rec.status = 'REQUESTING';
        return { alreadyConfirmed: false, refund: rec, orderStatus: dOrder.status };
      });
      if (retryPrep.alreadyConfirmed) {
        return res.json({
          ok: true,
          idempotent: true,
          fundChanged: true,
          needsRefundQuery: false,
          message: `退款 ¥${retryPrep.refund.amount} 已到账确认`,
          refund: retryPrep.refund,
          orderStatus: retryPrep.orderStatus
        });
      }
    } else {
      const outRequestNo = 'RF' + new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + randomId('', 6).toUpperCase();
      refundRecord = {
        outRequestNo,
        amount: requestedAmountText,
        reason: refundReason,
        status: 'REQUESTING',
        fundChange: '',
        tradeNo: order.alipayTradeNo || '',
        requestedAt: new Date().toISOString(),
        confirmedAt: null,
        lastQueriedAt: null
      };
      await commitDbMutation(draft => {
        const dOrder = draft.orders.find(o => o.orderId === order.orderId);
        if (!dOrder || !['paid', 'partial_refunded'].includes(dOrder.status)) {
          const err = new Error('仅已支付订单支持发起退款。');
          err.statusCode = 409;
          throw err;
        }
        dOrder.refunds = Array.isArray(dOrder.refunds) ? dOrder.refunds : [];
        const confirmedLedgerCents = dOrder.refunds
          .filter(r => r.status === 'REFUND_SUCCESS')
          .reduce((acc, r) => acc + (alipay.amountToCents(r.amount) || 0n), 0n);
        const inFlightLedgerCents = dOrder.refunds
          .filter(r => ['PENDING_QUERY', 'REQUESTING'].includes(r.status))
          .reduce((acc, r) => acc + (alipay.amountToCents(r.amount) || 0n), 0n);
        const recordedRefundedCents = alipay.amountToCents(dOrder.refundedAmount) || 0n;
        const alreadyConfirmedCents = confirmedLedgerCents > recordedRefundedCents ? confirmedLedgerCents : recordedRefundedCents;
        const committedCents = alreadyConfirmedCents + inFlightLedgerCents;
        if (committedCents + requestedCents > totalCents) {
          const remaining = alipay.centsToAmountText(totalCents > committedCents ? totalCents - committedCents : 0n);
          const err = new Error(`累计退款金额超过原订单实付金额，当前最多可退 ¥${remaining}。`);
          err.statusCode = 400;
          throw err;
        }
        dOrder.refunds.push(refundRecord);
      });
    }

    try {
      const result = await alipay.refundTrade({
        outTradeNo: order.orderId,
        tradeNo: order.alipayTradeNo || undefined,
        refundAmount: refundRecord.amount,
        refundReason: refundRecord.reason,
        outRequestNo: refundRecord.outRequestNo
      });

      const committed = await commitDbMutation(draft => {
        const dOrder = draft.orders.find(o => o.orderId === order.orderId);
        if (!dOrder) return { refund: refundRecord, orderStatus: order.status };
        dOrder.refunds = Array.isArray(dOrder.refunds) ? dOrder.refunds : [];
        const rec = dOrder.refunds.find(r => r.outRequestNo === refundRecord.outRequestNo);
        let newlyConfirmedCents = 0n;
        if (rec) {
          rec.code = result.code;
          rec.subCode = result.subCode;
          rec.subMsg = result.subMsg;
          // REFUND_SUCCESS is strictly terminal/monotonic: a late/concurrent retry returning fund_change=N must NEVER revert it!
          if (rec.status === 'REFUND_SUCCESS') {
            if (result.fundChanged) rec.fundChange = 'Y';
          } else if (result.fundChanged) {
            rec.fundChange = result.fundChange;
            rec.status = 'REFUND_SUCCESS';
            rec.confirmedAt = rec.confirmedAt || new Date().toISOString();
            newlyConfirmedCents = alipay.amountToCents(rec.amount) || 0n;
          } else if (result.accepted) {
            rec.fundChange = result.fundChange;
            rec.status = 'PENDING_QUERY';
          } else {
            rec.fundChange = result.fundChange;
            rec.status = 'FAILED';
          }
        }
        if (result.tradeNo && !dOrder.alipayTradeNo) {
          dOrder.alipayTradeNo = result.tradeNo;
        }
        // Reconcile local refund ledger with Alipay's cumulative refund_fee (退款总金额) only when funds changed
        recomputeOrderRefundAccounting(dOrder, draft, {
          alipayCumulativeRefundFee: result.fundChanged ? (result.cumulativeRefundFee || '') : '',
          newlyConfirmedCents,
          tradeNo: result.tradeNo || '',
          reconcileReason: '支付宝退款响应累计金额差额对账（外部退款）',
          reconcileSource: 'alipay-cumulative-reconcile'
        });
        return { refund: rec || refundRecord, orderStatus: dOrder.status };
      });

      const isConfirmedSuccess = Boolean(committed.refund && committed.refund.status === 'REFUND_SUCCESS');
      return res.json({
        ok: result.accepted || isConfirmedSuccess,
        fundChanged: result.fundChanged || isConfirmedSuccess,
        needsRefundQuery: !isConfirmedSuccess && result.accepted,
        message: isConfirmedSuccess
          ? `退款 ¥${refundRecord.amount} 已到账确认`
          : (result.accepted
            ? '退款请求已受理但资金变化待确认，请至少 10 秒后使用同一 outRequestNo 查询退款结果。'
            : (result.subMsg || result.msg || '退款调用失败')),
        refund: committed.refund,
        orderStatus: committed.orderStatus
      });
    } catch (err) {
      // Unknown/network error: keep refundRecord in PENDING_QUERY so caller retries with the SAME outRequestNo
      await commitDbMutation(draft => {
        const dOrder = draft.orders.find(o => o.orderId === order.orderId);
        const rec = dOrder && Array.isArray(dOrder.refunds)
          ? dOrder.refunds.find(r => r.outRequestNo === refundRecord.outRequestNo)
          : null;
        if (rec && rec.status === 'REQUESTING') rec.status = 'PENDING_QUERY';
      }).catch(() => {});
      return res.status(502).json({
        error: `退款请求结果未知（${err.message}），请使用原退款号 ${refundRecord.outRequestNo} 查询或重试，切勿新建退款号。`,
        outRequestNo: refundRecord.outRequestNo
      });
    }
  } finally {
    inFlightRefundOrders.delete(order.orderId);
  }
});

// 6. Alipay Refund Query (alipay.trade.fastpay.refund.query - Admin only)
app.get('/api/admin/alipay/orders/:orderId/refund-query', requireAdmin, async (req, res) => {
  const db = getDb();
  const order = db.orders.find(o => o.orderId === req.params.orderId && o.channel === 'alipay-webpay');
  if (!order) return res.status(404).json({ error: '支付宝订单不存在。' });

  order.refunds = Array.isArray(order.refunds) ? order.refunds : [];
  const requestedNo = String(req.query.out_request_no || req.query.outRequestNo || '').trim()
    || (order.refunds.length ? order.refunds[order.refunds.length - 1].outRequestNo : '');
  if (!requestedNo) {
    return res.status(400).json({ error: '缺少退款请求号 out_request_no，该订单暂无退款记录。' });
  }

  try {
    const result = await alipay.queryRefund({
      outTradeNo: order.orderId,
      tradeNo: order.alipayTradeNo || undefined,
      outRequestNo: requestedNo
    });

    const nextOrderStatus = await commitDbMutation(draft => {
      const dOrder = draft.orders.find(o => o.orderId === order.orderId);
      if (!dOrder) return order.status;
      dOrder.refunds = Array.isArray(dOrder.refunds) ? dOrder.refunds : [];
      let record = dOrder.refunds.find(r => r.outRequestNo === requestedNo);
      const nowIso = new Date().toISOString();
      let newlyConfirmedCents = 0n;
      if (!record && result.refunded) {
        const amtText = alipay.normalizeAmountText(result.refundAmount || dOrder.amount) || alipay.normalizeAmountText(dOrder.amount);
        record = {
          outRequestNo: requestedNo,
          amount: amtText,
          reason: '支付宝退款查询同步',
          status: 'REFUND_SUCCESS',
          refundStatus: result.refundStatus || 'REFUND_SUCCESS',
          fundChange: 'Y',
          tradeNo: dOrder.alipayTradeNo || result.tradeNo || '',
          requestedAt: nowIso,
          confirmedAt: nowIso,
          lastQueriedAt: nowIso,
          syntheticDiff: false
        };
        dOrder.refunds.push(record);
        newlyConfirmedCents = alipay.amountToCents(amtText) || 0n;
      } else if (record) {
        record.lastQueriedAt = nowIso;
        if (result.refundStatus) record.refundStatus = result.refundStatus;
        if (result.refunded) {
          if (record.status !== 'REFUND_SUCCESS') {
            newlyConfirmedCents = alipay.amountToCents(record.amount) || 0n;
          }
          record.status = 'REFUND_SUCCESS';
          record.confirmedAt = record.confirmedAt || nowIso;
        }
      }
      if (record) {
        // Offset (核销) any prior synthetic cumulative diff so this refund is NEVER double-counted!
        recomputeOrderRefundAccounting(dOrder, draft, {
          newlyConfirmedCents,
          tradeNo: result.tradeNo || ''
        });
      }
      return dOrder.status;
    });

    return res.json({
      ok: result.ok,
      refunded: result.refunded,
      refundStatus: result.refundStatus,
      outRequestNo: result.outRequestNo,
      refundAmount: result.refundAmount,
      totalAmount: result.totalAmount,
      orderStatus: nextOrderStatus,
      code: result.code,
      subCode: result.subCode,
      subMsg: result.subMsg
    });
  } catch (err) {
    return res.status(400).json({ error: err.message || '退款查询失败。' });
  }
});

app.post('/api/orders', requireSameOriginIfPresent, orderCreateLimiter, async (req, res) => {
  const browserId = ensureBrowserCookie(req, res);
  const channel = req.body && req.body.channel === 'wechat' ? 'wechat' : 'alipay';
  const template = normalizeTemplate(req.body?.template);
  if (channel === 'alipay' && alipay.getPublicAlipayStatus(getOrigin(req)).enabled) {
    return res.status(400).json({
      error: '支付宝官方在线支付已启用，请通过支付宝在线收银台自动完成付款与放行。'
    });
  }
  const buyerContact = typeof req.body?.buyerContact === 'string' ? req.body.buyerContact.trim().slice(0, 60) : '';
  const now = new Date();

  // Atomically check for an existing waiting/reusable order OR create a fresh one inside commitDbMutation
  const tx = await commitDbMutation(draft => {
    const currentAmount = getPriceForTemplate(draft.settings, template);
    const submittedWaiting = draft.orders.find(
      o =>
        o.channel === channel &&
        normalizeTemplate(o.template) === template &&
        o.status === 'pending' &&
        o.proofSubmitted &&
        o.creatorBrowserId === browserId
    );
    if (submittedWaiting) {
      return { created: false, order: submittedWaiting, settings: draft.settings };
    }

    const reusable = draft.orders.find(
      o =>
        o.channel === channel &&
        normalizeTemplate(o.template) === template &&
        o.status === 'pending' &&
        !o.proofSubmitted &&
        o.creatorBrowserId === browserId &&
        Number(o.amount) === currentAmount &&
        o.expiresAt &&
        new Date(o.expiresAt).getTime() > now.getTime()
    );
    if (reusable) {
      return { created: false, order: reusable, settings: draft.settings };
    }

    const activePayCodes = new Set(
      draft.orders
        .filter(
          o =>
            o.channel === channel
            && !o.archived
            && o.status === 'pending'
            && o.payCode
            && (
              o.proofSubmitted
              || !o.expiresAt
              || new Date(o.expiresAt).getTime() > now.getTime()
            )
        )
        .map(o => String(o.payCode).toUpperCase())
    );
    let payCode = randomPayCode();
    for (let i = 0; i < 64 && activePayCodes.has(payCode.toUpperCase()); i++) {
      payCode = randomPayCode();
    }
    if (activePayCodes.has(payCode.toUpperCase())) {
      const baseNum = Number(payCode.replace(/\D/g, '')) || 1000;
      for (let offset = 1; offset <= 9000; offset++) {
        const candidate = 'BD' + String(1000 + ((baseNum - 1000 + offset) % 9000));
        if (!activePayCodes.has(candidate)) {
          payCode = candidate;
          break;
        }
      }
    }
    if (activePayCodes.has(payCode.toUpperCase())) {
      const err = new Error('当前待核验订单过多，暂时无法分配唯一付款备注码，请稍后重试。');
      err.statusCode = 503;
      throw err;
    }
    const orderId = 'ORD' + now.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + randomId('', 4).toUpperCase();
    const newOrder = {
      orderId,
      payCode,
      template,
      channel,
      amount: currentAmount,
      currency: draft.settings.currency || '¥',
      creatorBrowserId: browserId,
      buyerContact,
      buyerNote: '',
      proofImageFile: '',
      proofImageUrl: '',
      proofSubmitted: false,
      status: 'pending',
      rejectReason: '',
      accessToken: null,
      createdAt: now.toISOString(),
      paidAt: null,
      expiresAt: new Date(now.getTime() + 30 * 60 * 1000).toISOString()
    };
    draft.orders.unshift(newOrder);
    return { created: true, order: newOrder, settings: draft.settings };
  });

  const { order, settings } = tx;
  res.status(tx.created ? 201 : 200).json({
    orderId: order.orderId,
    payCode: order.payCode,
    template: normalizeTemplate(order.template),
    channel: order.channel,
    amount: order.amount,
    currency: order.currency,
    status: order.status,
    proofSubmitted: Boolean(order.proofSubmitted),
    expiresAt: order.expiresAt,
    alipayQrUrl: settings.alipayQrUrl || '',
    wechatQrUrl: settings.wechatQrUrl || '',
    alipayAccountHint: settings.alipayAccountHint || '',
    wechatAccountHint: settings.wechatAccountHint || '',
    sandboxMode: Boolean(settings.sandboxMode && localSimulationAllowed(req))
  });
});

// Recover active/waiting manual order for this browser across page refreshes
app.get('/api/orders/latest/wechat', (req, res) => {
  const browserId = getBrowserCookie(req);
  if (!browserId) return res.json({ order: null });
  const db = getDb();
  const waiting = db.orders.find(
    o => o.channel === 'wechat' && o.creatorBrowserId === browserId && o.status === 'pending' && o.proofSubmitted
  );
  if (waiting) {
    return res.json({
      order: {
        orderId: waiting.orderId,
        payCode: waiting.payCode,
        template: normalizeTemplate(waiting.template),
        channel: waiting.channel,
        amount: waiting.amount,
        currency: waiting.currency,
        status: waiting.status,
        proofSubmitted: true
      }
    });
  }
  const recentPaid = db.orders.find(o => {
    if (o.channel !== 'wechat' || o.creatorBrowserId !== browserId) return false;
    const ent = getRecoverableOrderEntitlement(o, db);
    return Boolean(ent && !isEntitlementLocked(ent));
  });
  if (recentPaid) {
    const ent = getRecoverableOrderEntitlement(recentPaid, db);
    const tpl = normalizeTemplate(ent.template || recentPaid.template);
    return res.json({
      order: {
        orderId: recentPaid.orderId,
        payCode: recentPaid.payCode,
        template: tpl,
        channel: recentPaid.channel,
        amount: recentPaid.amount,
        currency: recentPaid.currency,
        status: recentPaid.status,
        proofSubmitted: Boolean(recentPaid.proofSubmitted),
        accessToken: ent.accessToken,
        studioUrl: studioUrlForToken(ent.accessToken, tpl)
      }
    });
  }
  return res.json({ order: null });
});

app.get('/api/orders/:orderId', (req, res) => {
  const order = getDb().orders.find(o => o.orderId === req.params.orderId);
  if (!order) return res.status(404).json({ error: '订单不存在。' });
  if (!canAccessOrder(req, order)) {
    return res.status(403).json({ error: '无权查看该订单，请在原下单浏览器中查看。' });
  }

  const activeEnt = getRecoverableOrderEntitlement(order);
  const tpl = normalizeTemplate((activeEnt && activeEnt.template) || order.template);
  const payload = {
    orderId: order.orderId,
    payCode: order.payCode,
    template: tpl,
    channel: order.channel,
    amount: order.amount,
    currency: order.currency,
    status: order.status,
    entitlementActive: Boolean(activeEnt),
    proofSubmitted: Boolean(order.proofSubmitted),
    rejectReason: order.rejectReason || '',
    createdAt: order.createdAt,
    paidAt: order.paidAt
  };
  if (activeEnt) {
    payload.accessToken = activeEnt.accessToken;
    payload.studioUrl = studioUrlForToken(activeEnt.accessToken, tpl);
  }
  res.json(payload);
});

// Authenticated access to customer payment proof screenshot (owner browser or admin ONLY)
app.get('/api/orders/:orderId/proof', async (req, res) => {
  const order = getDb().orders.find(o => o.orderId === req.params.orderId);
  if (!order) return res.status(404).json({ error: '订单不存在。' });
  if (!canAccessOrder(req, order)) {
    return res.status(403).json({ error: '无权查看该付款凭证。' });
  }
  const item = await readPrivateProof(order);
  if (!item || !item.buffer) {
    return res.status(404).json({ error: '未找到付款截图文件。' });
  }
  const detected = detectImageFile(item.buffer);
  if (!detected) {
    return res.status(415).json({ error: '付款凭证文件格式无效。' });
  }
  res.setHeader('Content-Type', detected.mime || item.mime || 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(item.buffer);
});

// Authenticate order ownership FIRST before parsing any uploaded proof file
function authorizeManualOrderProof(req, res, next) {
  const order = getDb().orders.find(o => o.orderId === req.params.orderId);
  if (!order) return res.status(404).json({ error: '订单不存在。' });
  if (!canAccessOrder(req, order)) {
    return res.status(403).json({ error: '无权提交该订单付款凭证，请在原下单浏览器操作。' });
  }
  if (order.channel === 'alipay-webpay') {
    return res.status(403).json({ error: '支付宝在线支付订单禁止模拟放行，请通过支付宝官方收银台完成付款与验签确认。' });
  }
  req.targetOrder = order;
  next();
}

app.post('/api/orders/:orderId/submit-proof', requireSameOriginIfPresent, alipayActionLimiter, authorizeManualOrderProof, (req, res, next) => {
  imageOnlyUpload.single('proofImage')(req, res, err => {
    if (err) return res.status(400).json({ error: err.message || '付款截图上传失败（需 ≤ 6MB 图片）。' });
    next();
  });
}, async (req, res) => {
  const order = req.targetOrder;
  if (order.status === 'paid') {
    const ent = ownGet(getDb().entitlements, order.accessToken);
    const tpl = normalizeTemplate((ent && ent.template) || order.template);
    return res.json({
      status: 'paid',
      template: tpl,
      accessToken: order.accessToken,
      studioUrl: studioUrlForToken(order.accessToken, tpl)
    });
  }

  let savedProofFile = '';
  if (req.file) {
    const detected = detectImageFile(req.file.buffer);
    if (!detected) {
      return res.status(400).json({ error: '文件内容校验未通过，仅支持真实的 JPG / PNG / WebP / GIF / AVIF 图片。' });
    }
    savedProofFile = `proof-${Date.now()}-${crypto.randomBytes(16).toString('hex')}${detected.ext}`;
    await savePrivateProof(savedProofFile, req.file.buffer, detected.mime);
  }

  let txResult;
  try {
    txResult = await commitDbMutation(draft => {
      const dOrder = draft.orders.find(o => o.orderId === order.orderId);
      if (!dOrder) {
        const err = new Error('订单不存在。');
        err.statusCode = 404;
        throw err;
      }
      // Re-check latest state INSIDE transaction so proof submission can NEVER downgrade an already-approved order!
      if (['paid', 'partial_refunded', 'refunded'].includes(dOrder.status)) {
        const ent = getRecoverableOrderEntitlement(dOrder, draft);
        return {
          alreadyPaid: true,
          status: dOrder.status,
          template: normalizeTemplate((ent && ent.template) || dOrder.template),
          accessToken: ent ? ent.accessToken : null
        };
      }
      if (dOrder.status === 'closed' || dOrder.archived) {
        const err = new Error('该订单已关闭，无法提交付款凭证。');
        err.statusCode = 409;
        throw err;
      }
      dOrder.proofSubmitted = true;
      dOrder.status = 'pending';
      dOrder.rejectReason = '';
      if (typeof req.body?.channel === 'string' && ['wechat'].includes(req.body.channel)) {
        dOrder.channel = req.body.channel;
      }
      if (typeof req.body?.buyerNote === 'string') {
        dOrder.buyerNote = req.body.buyerNote.trim().slice(0, 120);
      }
      if (typeof req.body?.buyerContact === 'string' && req.body.buyerContact.trim()) {
        dOrder.buyerContact = req.body.buyerContact.trim().slice(0, 60);
      }
      if (savedProofFile) {
        dOrder.proofImageFile = savedProofFile;
        dOrder.proofImageUrl = '';
      }
      dOrder.proofSubmittedAt = new Date().toISOString();
      return { alreadyPaid: false, status: 'pending' };
    });
  } catch (persistErr) {
    if (savedProofFile) {
      await deletePrivateProof(savedProofFile);
    }
    throw persistErr;
  }

  if (txResult.alreadyPaid) {
    if (savedProofFile) {
      await deletePrivateProof(savedProofFile);
    }
    return res.json({
      ok: true,
      status: txResult.status,
      template: txResult.template,
      accessToken: txResult.accessToken || undefined,
      studioUrl: txResult.accessToken ? studioUrlForToken(txResult.accessToken, txResult.template) : undefined
    });
  }

  res.json({
    ok: true,
    status: 'pending',
    proofSubmitted: true,
    message: '已通知商家核对收款！商家确认后本页面将自动解锁进入配置台。'
  });
});

app.post('/api/orders/:orderId/simulate-pay', requireSameOriginIfPresent, alipayActionLimiter, async (req, res) => {
  const db = getDb();
  if (!db.settings.sandboxMode || !localSimulationAllowed(req)) {
    return res.status(403).json({ error: '当前已关闭本地模拟付款，请通过真实收款或激活码解锁。' });
  }
  const order = db.orders.find(o => o.orderId === req.params.orderId);
  if (!order) return res.status(404).json({ error: '订单不存在。' });
  if (!canAccessOrder(req, order)) {
    return res.status(403).json({ error: '无权操作该订单，请在原下单浏览器或商家后台进行。' });
  }
  if (order.channel === 'alipay-webpay') {
    return res.status(403).json({ error: '支付宝在线支付订单禁止模拟放行，请通过支付宝官方收银台完成付款与验签确认。' });
  }
  if (['refunded', 'partial_refunded', 'closed'].includes(order.status) || order.archived) {
    return res.status(409).json({ error: '该订单已关闭或已退款，无法模拟放行。' });
  }

  if (order.status !== 'paid') {
    const browserId = ensureBrowserCookie(req, res);
    const updated = await commitDbMutation(draft => {
      const dOrder = draft.orders.find(o => o.orderId === order.orderId);
      if (!dOrder) return null;
      if (dOrder.status !== 'paid') {
        const ent = createEntitlementIn(draft, {
          orderId: dOrder.orderId,
          template: normalizeTemplate(dOrder.template),
          channel: `${dOrder.channel}-sandbox`,
          amount: dOrder.amount,
          browserId: dOrder.creatorBrowserId || browserId
        });
        dOrder.status = 'paid';
        dOrder.isSandbox = true;
        dOrder.isTest = true;
        dOrder.paidSource = 'sandbox-simulate';
        dOrder.paidAt = new Date().toISOString();
        dOrder.accessToken = ent.accessToken;
        dOrder.buyerNote = dOrder.buyerNote || '本地调试一键模拟付款';
      }
      return dOrder;
    });
    const tpl = normalizeTemplate(updated.template);
    return res.json({
      ok: true,
      status: 'paid',
      template: tpl,
      accessToken: updated.accessToken,
      studioUrl: studioUrlForToken(updated.accessToken, tpl)
    });
  }

  const orderTpl = normalizeTemplate(order.template);
  res.json({
    ok: true,
    status: 'paid',
    template: orderTpl,
    accessToken: order.accessToken,
    studioUrl: studioUrlForToken(order.accessToken, orderTpl)
  });
});

const redeemAttempts = new Map();
const REDEEM_WINDOW_MS = 15 * 60 * 1000;
const REDEEM_MAX_FAILS = 12;

app.post('/api/redeem', requireSameOriginIfPresent, async (req, res) => {
  const ip = getClientIp(req);
  const nowMs = Date.now();
  const attemptRec = redeemAttempts.get(ip);
  if (attemptRec && nowMs - attemptRec.firstAt < REDEEM_WINDOW_MS && attemptRec.count >= REDEEM_MAX_FAILS) {
    const waitMin = Math.max(1, Math.ceil((REDEEM_WINDOW_MS - (nowMs - attemptRec.firstAt)) / 60000));
    return res.status(429).json({ error: `激活码尝试次数过多，请约 ${waitMin} 分钟后再试。` });
  }

  const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
  if (!rawCode) return res.status(400).json({ error: '请输入激活码。' });

  const db = getDb();
  const entry = db.redeemCodes.find(c => c.code.toUpperCase() === rawCode);
  const recoveryEnt = entry
    ? null
    : Object.values(db.entitlements).find(
        e => e && typeof e === 'object' && String(e.recoveryCode || e.redeemCode || '').toUpperCase() === rawCode
      );

  if (!entry && !recoveryEnt) {
    if (!attemptRec || nowMs - attemptRec.firstAt >= REDEEM_WINDOW_MS) {
      redeemAttempts.set(ip, { count: 1, firstAt: nowMs });
    } else {
      attemptRec.count += 1;
    }
    return res.status(404).json({ error: '激活码不存在，请检查拼写是否准确。' });
  }
  redeemAttempts.delete(ip);

  // Case A: Resume or take over an already-activated entitlement from ANY browser/device
  const existingToken = recoveryEnt
    ? recoveryEnt.accessToken
    : (entry && entry.usedAt && entry.usedByToken && ownGet(db.entitlements, entry.usedByToken)
        ? entry.usedByToken
        : '');

  if (existingToken) {
    const browserId = ensureBrowserCookie(req, res);
    const takeover = await commitDbMutation(draft => {
      const dEnt = ownGet(draft.entitlements, existingToken);
      if (!dEnt || dEnt.revoked) {
        const err = new Error('该订单已全额退款，对应通行证已作废。');
        err.statusCode = 403;
        err.code = 'ENTITLEMENT_REVOKED';
        throw err;
      }
      const wasDifferentBrowser = Boolean(dEnt.boundBrowserId && dEnt.boundBrowserId !== browserId);
      delete dEnt.phonePreview;
      dEnt.boundBrowserId = browserId;
      dEnt.recoveryCode = dEnt.recoveryCode || dEnt.redeemCode || rawCode;
      dEnt.updatedAt = new Date().toISOString();
      return {
        wasDifferentBrowser,
        template: normalizeTemplate(dEnt.template || (entry && entry.template)),
        recoveryCode: dEnt.recoveryCode
      };
    });

    return res.json({
      ok: true,
      reused: true,
      transferred: takeover.wasDifferentBrowser,
      template: takeover.template,
      accessToken: existingToken,
      studioUrl: studioUrlForToken(existingToken, takeover.template),
      recoveryCode: takeover.recoveryCode,
      message: takeover.wasDifferentBrowser
        ? '已同步云端最新草稿，正在切换至当前浏览器继续编辑…'
        : '已识别到本浏览器的配置记录，正在恢复…'
    });
  }
  if (entry && entry.usedAt) {
    return res.status(409).json({ error: '该激活码已被使用。' });
  }

  // Case B: First-time activation of an unused redeem code
  const browserId = ensureBrowserCookie(req, res);
  const ent = await commitDbMutation(draft => {
    const dEntry = draft.redeemCodes.find(c => c.code.toUpperCase() === rawCode);
    if (!dEntry || dEntry.usedAt) {
      const conflictErr = new Error('该激活码已被使用。');
      conflictErr.statusCode = 409;
      throw conflictErr;
    }
    const tpl = normalizeTemplate(dEntry.template);
    const created = createEntitlementIn(draft, {
      redeemCode: dEntry.code,
      template: tpl,
      channel: 'redeem',
      amount: getPriceForTemplate(draft.settings, tpl),
      browserId
    });
    dEntry.usedAt = new Date().toISOString();
    dEntry.usedByToken = created.accessToken;
    return created;
  });

  const tpl = normalizeTemplate(ent.template);
  res.json({
    ok: true,
    template: tpl,
    accessToken: ent.accessToken,
    studioUrl: studioUrlForToken(ent.accessToken, tpl),
    recoveryCode: ent.recoveryCode || ent.redeemCode || '',
    message: '解锁成功！正在为你开启专属配置台…'
  });
});

// A payment reference locates an order only within its original browser. Never transfer a draft here.
app.post('/api/orders/recover', requireSameOriginIfPresent, orderRecoverLimiter, async (req, res) => {
  const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (rawQuery.length < 6 || rawQuery.length > 80) {
    return res.status(400).json({ error: '请输入完整的支付宝交易号、订单号或 6 位付款备注码。' });
  }
  const normalized = rawQuery.replace(/\s+/g, '');
  const upper = normalized.toUpperCase();

  const db = getDb();
  const browserId = getBrowserCookie(req);
  const matchedOrder = db.orders.find(o => {
    if (!browserId || o.creatorBrowserId !== browserId || o.archived) return false;
    const byTradeNo = o.alipayTradeNo && String(o.alipayTradeNo).trim() === normalized;
    const byOrderId = o.orderId && String(o.orderId).trim().toUpperCase() === upper;
    const byPayCode = o.payCode && String(o.payCode).trim().toUpperCase() === upper;
    return Boolean(byTradeNo || byOrderId || byPayCode);
  });

  if (!matchedOrder) {
    return res.status(404).json({
      error: '当前浏览器未找到可恢复的订单。请在原下单浏览器重试，或使用接力码。'
    });
  }

  if (matchedOrder.status === 'pending') {
    return res.status(409).json({
      error: '该笔订单尚未确认收款（微信扫码请等待商家核验，支付宝请先在收银台点击查询状态）。'
    });
  }

  if (!['paid', 'partial_refunded'].includes(matchedOrder.status) || !matchedOrder.accessToken) {
    return res.status(403).json({
      error: '该笔订单已关闭或已全额退款，对应配置台通行证已失效。'
    });
  }

  const ent = getRecoverableOrderEntitlement(matchedOrder, db);
  if (!ent || ent.takedown || (ent.boundBrowserId && ent.boundBrowserId !== browserId)) {
    return res.status(403).json({ error: '当前浏览器无法继续编辑，请使用有效的接力码或联系商家。' });
  }
  const template = normalizeTemplate(ent.template || matchedOrder.template);
  res.json({
    ok: true,
    orderId: matchedOrder.orderId,
    template,
    accessToken: ent.accessToken,
    studioUrl: studioUrlForToken(ent.accessToken, template),
    message: '已找回你的专属订单与云端草稿，正在进入配置台…'
  });
});

// Reserved standard payment callback webhook for future automated gateways (易支付 / 虎皮椒 / 官方支付宝微信)
app.post('/api/payment/notify/:provider', async (req, res) => {
  const db = getDb();
  const provider = String(req.params.provider || '').trim();
  const gateway = db.settings.autoGateway || {};

  if (!gateway.provider || gateway.provider === 'manual' || provider !== gateway.provider) {
    return res.status(403).json({ error: '当前未启用该自动支付回调通道。' });
  }

  const providedSecret = (req.headers['x-webhook-secret'] || '').toString();
  if (!gateway.notifySecret || !timingSafeEqualText(providedSecret, gateway.notifySecret)) {
    return res.status(403).json({ error: 'Invalid webhook signature or secret.' });
  }

  const orderId = (req.body?.out_trade_no || req.body?.orderId || '').toString().trim();
  const order = db.orders.find(o => o.orderId === orderId);
  if (!order) return res.status(404).json({ error: 'Order not found.' });

  if (order.channel === 'alipay-webpay') {
    return res.status(403).json({ error: '支付宝官方订单仅允许通过 RSA2 验签接口放行。' });
  }

  const paidAmount = req.body?.total_amount ?? req.body?.money;
  if (paidAmount === undefined || paidAmount === null || paidAmount === '' || !alipay.amountEquals(order.amount, paidAmount)) {
    return res.status(400).json({ error: '支付回调金额与商户订单金额不一致，已拒绝放行。' });
  }

  if (['refunded', 'partial_refunded', 'closed'].includes(order.status) || order.archived) {
    return res.status(409).json({ error: '该订单已关闭或已退款，禁止重复放行。' });
  }

  if (order.status === 'pending') {
    await commitDbMutation(draft => {
      const dOrder = draft.orders.find(o => o.orderId === orderId);
      if (!dOrder || dOrder.status !== 'pending' || dOrder.archived) return;
      const ent = createEntitlementIn(draft, {
        orderId: dOrder.orderId,
        template: normalizeTemplate(dOrder.template),
        channel: provider,
        amount: dOrder.amount,
        browserId: dOrder.creatorBrowserId || null
      });
      dOrder.status = 'paid';
      dOrder.paidAt = new Date().toISOString();
      dOrder.accessToken = ent.accessToken;
    });
  }

  res.json({ ok: true, provider, orderId: order.orderId, status: 'paid' });
});

// ==================== CUSTOMER FEEDBACK API ====================

const ALLOWED_FEEDBACK_CATEGORIES = new Set(['usage', 'payment', 'template', 'bug', 'suggestion', 'other']);

app.post('/api/feedback', requireSameOriginIfPresent, feedbackLimiter, async (req, res) => {
  const body = req.body || {};
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (message.length < 4) {
    return res.status(400).json({ error: '请至少填写 4 个字的反馈内容，方便我们准确理解你的问题。' });
  }
  if (message.length > 800) {
    return res.status(400).json({ error: '反馈内容请控制在 800 字以内。' });
  }
  const rawCategory = typeof body.category === 'string' ? body.category.trim() : 'other';
  const category = ALLOWED_FEEDBACK_CATEGORIES.has(rawCategory) ? rawCategory : 'other';
  const contact = typeof body.contact === 'string' ? body.contact.trim().slice(0, 80) : '';
  const page = typeof body.page === 'string' ? body.page.trim().slice(0, 60) : '主页';

  const entry = {
    id: randomId('FB', 6),
    category,
    message,
    contact,
    page,
    status: 'open',
    adminNote: '',
    createdAt: new Date().toISOString(),
    resolvedAt: null
  };

  await commitDbMutation(draft => {
    if (!Array.isArray(draft.feedbacks)) draft.feedbacks = [];
    draft.feedbacks.unshift(entry);
    if (draft.feedbacks.length > 500) {
      draft.feedbacks.length = 500;
    }
  });

  res.status(201).json({
    ok: true,
    id: entry.id,
    message: '已收到你的反馈！我们会在后台尽快查看并持续完善。'
  });
});

// ==================== STUDIO API ====================

app.get('/api/studio/session', requireEntitlement, async (req, res) => {
  const ent = req.entitlement;
  const db = getDb();
  const site = ent.slug ? ownGet(db.sites, ent.slug) : null;
  const retired = ent.slug ? ownGet(db.retiredSlugs, ent.slug) : null;
  const origin = getOrigin(req);
  const publishCount = getEntitlementPublishCount(ent);
  const isPublished = Boolean(ent.published || ent.slug || publishCount > 0);
  const isTakenDown = Boolean(ent.takedown || (isPublished && ent.slug && !site && retired));
  const publishLocked = isTakenDown || publishCount >= MAX_PUBLISHES;
  const remainingPublishes = isTakenDown ? 0 : Math.max(0, MAX_PUBLISHES - publishCount);
  const publishedUrl = !isTakenDown && ent.slug && site ? `${origin}/p/${ent.slug}` : '';
  let qrDataUrl = '';
  if (isPublished && !isTakenDown && publishedUrl) {
    qrDataUrl = await QRCode.toDataURL(publishedUrl, {
      width: 320,
      margin: 2,
      color: { dark: '#1d1d1f', light: '#ffffff' }
    });
  }

  const template = normalizeTemplate(ent.template);
  const defCfg = defaultConfigForTemplate(template);
  let recoveryCode = ent.recoveryCode || ent.redeemCode || '';
  if (!recoveryCode) {
    recoveryCode = await commitDbMutation(draft => {
      const dEnt = ownGet(draft.entitlements, ent.accessToken);
      if (!dEnt) return '';
      if (!dEnt.recoveryCode) {
        dEnt.recoveryCode = dEnt.redeemCode || allocateUniqueRecoveryCode(draft, normalizeTemplate(dEnt.template));
      }
      return dEnt.recoveryCode;
    });
  }

  const siteReplies = site && Array.isArray(site.replies) ? site.replies : [];

  res.json({
    valid: true,
    template,
    accessToken: ent.accessToken,
    studioUrl: studioUrlForToken(ent.accessToken, template),
    orderId: ent.orderId,
    redeemCode: ent.redeemCode,
    recoveryCode,
    published: isPublished,
    publishCount,
    maxPublishes: MAX_PUBLISHES,
    remainingPublishes,
    publishLocked,
    takenDown: isTakenDown,
    takenDownAt: ent.takedownAt || (retired ? retired.retiredAt : null),
    slug: ent.slug || '',
    publishedUrl,
    qrDataUrl,
    publishedAt: ent.publishedAt || (site ? site.publishedAt : null),
    draftVersion: Number(ent.draftVersion || 0),
    lastDraftTabId: ent.lastDraftTabId || '',
    views: site ? site.views : 0,
    replies: siteReplies,
    replyCount: siteReplies.length,
    config: normalizeConfigForTemplate(template, ent.draftConfig || (site && site.config) || defCfg),
    defaultConfig: defCfg,
    themes: THEME_PRESETS,
    bgmPresets: BGM_PRESETS,
    wishInspirations: WISH_INSPIRATIONS
  });
});

app.get('/api/studio/replies', requireEntitlement, (req, res) => {
  const ent = req.entitlement;
  const db = getDb();
  const site = ent.slug ? ownGet(db.sites, ent.slug) : null;
  const replies = site && Array.isArray(site.replies) ? site.replies : [];
  res.json({ ok: true, slug: ent.slug || '', replies, replyCount: replies.length });
});

app.delete('/api/studio/replies/:replyId', requireEntitlement, async (req, res) => {
  const ent = req.entitlement;
  const replyId = String(req.params.replyId || '').trim();
  if (!ent.slug || !replyId) {
    return res.status(404).json({ error: '未找到该条回信。' });
  }
  const removed = await commitDbMutation(draft => {
    const dSite = ownGet(draft.sites, ent.slug);
    if (!dSite || !Array.isArray(dSite.replies)) return false;
    const before = dSite.replies.length;
    dSite.replies = dSite.replies.filter(r => r && r.id !== replyId);
    return dSite.replies.length < before;
  });
  if (!removed) return res.status(404).json({ error: '未找到该条回信。' });
  res.json({ ok: true });
});

// Existing customers may keep their original film links, but cannot add new ones.
function checkDraftMedia(ent, config) {
  const ownsFolder = src => [mediaFolder(ent.accessToken), ent.accessToken.slice(0, 16)].includes(src.split('/')[2]);
  if (normalizeTemplate(ent.template) === 'letter') {
    const gift = config.media?.gift?.url;
    return (!gift || ownsFolder(gift)) && (!config.voiceSrc || ownsFolder(config.voiceSrc));
  }
  const owned = src => uploadedImage(src) && [mediaFolder(ent.accessToken), ent.accessToken.slice(0, 16)].includes(src.split('/')[2]);
  if (config.voiceSrc && ![mediaFolder(ent.accessToken), ent.accessToken.slice(0, 16)].includes(config.voiceSrc.split('/')[2])) return false;
  const existing = new Set((ent.draftConfig?.filmPhotos || []).map(photo => photo?.src));
  return (!config.giftPhoto || owned(config.giftPhoto)) &&
    config.filmPhotos.every(({src}) => !src || owned(src) || existing.has(src));
}

const previewLimit = createRateLimiter({windowMs:60000,max:90});
app.post('/api/studio/phone', requireSameOriginIfPresent, requireEntitlement, requireUnpublished, async (req,res) => {
  const ent = req.entitlement;
  if (ent.takedown) return res.sendStatus(403);
  const ticket = phone.issue(getOrigin(req), ent.template);
  const result = await phone.details(ticket);
  await commitDbMutation(db => {
    const current = ownGet(db.entitlements,ent.accessToken);
    if (!current || current.revoked || current.boundBrowserId !== ent.boundBrowserId || isEntitlementLocked(current)) {
      throw Object.assign(new Error('请重新打开配置台。'),{statusCode:403});
    }
    current.phonePreview = ticket.grant;
  });
  res.json(result);
});
app.delete('/api/studio/phone', requireSameOriginIfPresent, requireEntitlement, async (req,res) => {
  await commitDbMutation(db => {
    const current = ownGet(db.entitlements,req.entitlement.accessToken);
    if (current && current.boundBrowserId === req.entitlement.boundBrowserId) delete current.phonePreview;
  });
  res.json({ok:true});
});
app.get('/api/party-preview', previewLimit, (req,res) => {
  const ent = Object.values(getDb().entitlements).find(item => phone.valid(item,req.get('x-party-preview')));
  return phone.send(req,res,ent,sanitizePublicSiteConfig);
});

app.put('/api/studio/draft', requireEntitlement, requireUnpublished, async (req, res) => {
  const token = req.entitlement.accessToken;
  const template = normalizeTemplate(req.entitlement.template);
  const normalized = normalizeConfigForTemplate(template, req.body?.config);
  if (!checkDraftMedia(req.entitlement, normalized)) return res.status(400).json({error:'请从本机上传胶卷或礼物照片。'});
  const rawClientVer = req.body?.clientVersion;
  const clientVersion = Number.isInteger(rawClientVer) && rawClientVer > 0 ? rawClientVer : null;
  const rawBaseVer = req.body?.baseDraftVersion;
  const baseDraftVersion = Number.isInteger(rawBaseVer) && rawBaseVer >= 0 ? rawBaseVer : null;
  const tabId = typeof req.body?.tabId === 'string' ? req.body.tabId.trim().slice(0, 64) : '';

  const updated = await commitDbMutation(draft => {
    const dEnt = ownGet(draft.entitlements, token);
    if (!dEnt || dEnt.revoked) {
      const err = new Error('该通行证已作废，无法继续修改。');
      err.statusCode = 403;
      throw err;
    }
    if (isEntitlementLocked(dEnt)) {
      const err = new Error('该通行证的 2 次正式发布机会已全部用完，页面已锁定，无法继续修改。');
      err.statusCode = 403;
      err.code = 'ALREADY_PUBLISHED';
      throw err;
    }
    const currentVersion = Number(dEnt.draftVersion || 0);
    const sameTabOverlap = Boolean(tabId && dEnt.lastDraftTabId && dEnt.lastDraftTabId === tabId);
    // Reject out-of-order delayed writes (clientVersion <= currentVersion)
    // AND reject cross-tab stale edits (baseDraftVersion < currentVersion from a different tab or unknown tab)
    if (
      (clientVersion !== null && clientVersion <= currentVersion)
      || (baseDraftVersion !== null && baseDraftVersion < currentVersion && !sameTabOverlap)
    ) {
      const err = new Error('检测到更新的草稿版本，当前页面草稿已过期，请刷新同步后再编辑。');
      err.statusCode = 409;
      err.code = 'STALE_DRAFT';
      err.draftVersion = currentVersion;
      throw err;
    }
    dEnt.draftConfig = normalized;
    dEnt.draftVersion = clientVersion !== null ? Math.max(currentVersion + 1, clientVersion) : currentVersion + 1;
    if (tabId) dEnt.lastDraftTabId = tabId;
    dEnt.updatedAt = new Date().toISOString();
    return { updatedAt: dEnt.updatedAt, draftVersion: dEnt.draftVersion, config: dEnt.draftConfig };
  });
  res.json({ ok: true, updatedAt: updated.updatedAt, draftVersion: updated.draftVersion, config: updated.config });
});

app.post('/api/studio/upload', requireEntitlement, requireUnpublished, (req, res) => {
  studioUpload.single('file')(req, res, async err => {
    if (err) {
      return res.status(400).json({ error: err.message || '上传失败，请检查文件格式与大小。' });
    }
    if (!req.file || !Buffer.isBuffer(req.file.buffer)) {
      return res.status(400).json({ error: '未收到上传文件。' });
    }
    const kind = (req.query.kind || 'photo').toString();
    const detected = kind === 'audio' ? detectAudioFile(req.file.buffer) : detectImageFile(req.file.buffer);
    if (!detected) {
      return res.status(400).json({
        error: kind === 'audio'
          ? '音频文件内容校验未通过，仅支持真实 MP3 / WAV / M4A / OGG / AAC / WebM 音频。'
          : '图片文件内容校验未通过，仅支持真实 JPG / PNG / WebP / GIF / AVIF 图片。'
      });
    }
    try {
      const folderName = mediaFolder(req.entitlement.accessToken);
      const filename = `${Date.now()}-${randomId('', 6)}${detected.ext}`;
      const url = await savePublicUpload(folderName, filename, req.file.buffer, detected.mime);
      res.json({
        ok: true,
        url,
        originalName: req.file.originalname,
        size: req.file.size,
        mimetype: detected.mime
      });
    } catch (writeErr) {
      console.error('[upload] write failed:', writeErr);
      res.status(500).json({ error: '文件写入服务器失败，请稍后重试。' });
    }
  });
});

const RESERVED_SLUGS = new Set([
  'demo',
  'demo-letter',
  'admin',
  'studio',
  'api',
  'payment',
  'uploads',
  'qr',
  'assets',
  'shared',
  'p',
  'login',
  'index',
  'health',
  'robots',
  'favicon'
]);

app.post('/api/studio/publish', requireEntitlement, async (req, res) => {
  const db = getDb();
  const ent = req.entitlement;

  if (ent.takedown) {
    return res.status(403).json({
      error: '该专属页面已被商家下架并停用，无法继续发布。',
      code: 'ALREADY_PUBLISHED'
    });
  }

  // Enforce maximum 2 official publishes (1st creates URL, 2nd updates same URL then locks)
  const existingPublishCount = getEntitlementPublishCount(ent);
  if (existingPublishCount >= MAX_PUBLISHES) {
    return res.status(409).json({
      error: '每个通行证最多支持 2 次正式发布，发布机会已全部用完并锁定。',
      code: 'ALREADY_PUBLISHED'
    });
  }

  const template = normalizeTemplate(ent.template);
  const cleanConfig = normalizeConfigForTemplate(template, req.body?.config || ent.draftConfig);
  if (!checkDraftMedia(ent, cleanConfig)) return res.status(400).json({error:'请从本机上传胶卷或礼物照片。'});
  const rawBaseVer = req.body?.baseDraftVersion;
  const baseDraftVersion = Number.isInteger(rawBaseVer) && rawBaseVer >= 0 ? rawBaseVer : null;

  const isUpdatePublish = existingPublishCount > 0 && Boolean(ent.slug);
  let desiredSlug = isUpdatePublish ? ent.slug : sanitizeSlug(req.body?.slug || '');
  if (!isUpdatePublish) {
    if (!desiredSlug) {
      desiredSlug = `${template === 'letter' ? 'letter' : 'happy'}-${randomId('', 6)}`;
    }
    if (RESERVED_SLUGS.has(desiredSlug)) {
      return res.status(400).json({ error: `「${desiredSlug}」为系统保留路径，请换一个专属名字试试。` });
    }
    const cmrEnt = findCmr24Entitlement(db);
    const isCmr24Owner = Boolean(
      (cmrEnt && cmrEnt.accessToken === ent.accessToken)
      || String(ent.redeemCode || ent.recoveryCode || '').toUpperCase() === CMR24_REDEEM_CODE
    );
    if (desiredSlug === CMR24_DEFAULT_SLUG && !isCmr24Owner) {
      return res.status(409).json({ error: `网址后缀「${desiredSlug}」已被使用或已停用，请换一个专属名字试试。` });
    }
    if (ownGet(db.sites, desiredSlug) || ownGet(db.retiredSlugs, desiredSlug)) {
      return res.status(409).json({ error: `网址后缀「${desiredSlug}」已被使用或已停用，请换一个专属名字试试。` });
    }
  } else if (!ownGet(db.sites, desiredSlug)) {
    return res.status(404).json({ error: '原发布页面不存在或已下架，无法更新。' });
  }

  const now = new Date().toISOString();
  const token = ent.accessToken;
  const pubResult = await commitDbMutation(draft => {
    const dEnt = ownGet(draft.entitlements, token);
    if (!dEnt || dEnt.revoked) {
      const err = new Error('该订单已全额退款，对应通行证已作废。');
      err.statusCode = 403;
      err.code = 'ENTITLEMENT_REVOKED';
      throw err;
    }
    if (dEnt.takedown) {
      const err = new Error('该专属页面已被商家下架并停用，无法继续发布。');
      err.statusCode = 403;
      err.code = 'ALREADY_PUBLISHED';
      throw err;
    }
    const currentCount = getEntitlementPublishCount(dEnt);
    if (currentCount >= MAX_PUBLISHES) {
      const err = new Error('每个通行证最多支持 2 次正式发布，发布机会已全部用完并锁定。');
      err.statusCode = 409;
      err.code = 'ALREADY_PUBLISHED';
      throw err;
    }
    const serverVersion = Number(dEnt.draftVersion || 0);
    if (baseDraftVersion !== null && baseDraftVersion < serverVersion) {
      const err = new Error('检测到该草稿已在其他标签页更新，已阻止使用旧版本发布。请先刷新同步最新草稿后再发布。');
      err.statusCode = 409;
      err.code = 'STALE_DRAFT';
      err.draftVersion = serverVersion;
      throw err;
    }

    const updatingExisting = currentCount > 0 && Boolean(dEnt.slug);
    const targetSlug = updatingExisting ? dEnt.slug : desiredSlug;
    if (!updatingExisting) {
      if (ownGet(draft.sites, targetSlug) || ownGet(draft.retiredSlugs, targetSlug)) {
        const err = new Error(`网址后缀「${targetSlug}」已被使用或已停用，请换一个专属名字试试。`);
        err.statusCode = 409;
        throw err;
      }
      draft.sites[targetSlug] = {
        slug: targetSlug,
        template: normalizeTemplate(dEnt.template),
        accessToken: dEnt.accessToken,
        orderId: dEnt.orderId,
        config: cleanConfig,
        views: 0,
        publishedAt: now,
        updatedAt: now
      };
      dEnt.slug = targetSlug;
      dEnt.published = true;
      dEnt.publishedAt = now;
      dEnt.publishCount = 1;
    } else {
      const existingSite = ownGet(draft.sites, targetSlug);
      if (!existingSite) {
        const err = new Error('原发布页面不存在或已下架，无法更新。');
        err.statusCode = 404;
        throw err;
      }
      existingSite.config = cleanConfig;
      existingSite.updatedAt = now;
      dEnt.published = true;
      dEnt.publishCount = currentCount + 1;
    }

    delete dEnt.phonePreview;
    dEnt.draftConfig = cleanConfig;
    dEnt.draftVersion = serverVersion + 1;
    dEnt.updatedAt = now;
    return {
      finalSlug: targetSlug,
      publishCount: dEnt.publishCount,
      publishedAt: dEnt.publishedAt,
      draftVersion: dEnt.draftVersion,
      isUpdate: updatingExisting
    };
  });

  if (pubResult.isUpdate) {
    await purgeSiteCache(pubResult.finalSlug);
  }

  const origin = getOrigin(req);
  const fullUrl = `${origin}/p/${pubResult.finalSlug}`;
  const qrDataUrl = await QRCode.toDataURL(fullUrl, {
    width: 320,
    margin: 2,
    color: { dark: '#1d1d1f', light: '#ffffff' }
  });

  res.json({
    ok: true,
    published: true,
    publishCount: pubResult.publishCount,
    maxPublishes: MAX_PUBLISHES,
    remainingPublishes: Math.max(0, MAX_PUBLISHES - pubResult.publishCount),
    publishLocked: pubResult.publishCount >= MAX_PUBLISHES,
    isUpdate: pubResult.isUpdate,
    slug: pubResult.finalSlug,
    url: `/p/${pubResult.finalSlug}`,
    fullUrl,
    qrDataUrl,
    publishedAt: pubResult.publishedAt,
    updatedAt: now,
    draftVersion: pubResult.draftVersion
  });
});

// ==================== PUBLIC SITE DATA API ====================

// Only include the canonical public URL after the site passes its access gate.
async function cardLink(req, slug) {
  const publishedUrl = getOrigin(req) + '/p/' + encodeURIComponent(slug);
  try {
    const qrDataUrl = await QRCode.toDataURL(publishedUrl, {width: 320, margin: 4});
    return { publishedUrl, qrDataUrl };
  } catch {
    return { publishedUrl };
  }
}

app.get('/api/sites/:slug', async (req, res) => {
  const slug = sanitizeSlug(req.params.slug);
  if (slug === 'demo') {
    return res.json({
      slug: 'demo',
      template: 'party',
      isDemo: true,
      config: normalizePartyConfig(DEFAULT_PARTY_CONFIG)
    });
  }
  if (slug === 'demo-letter') {
    return res.json({
      slug: 'demo-letter',
      template: 'letter',
      isDemo: true,
      config: normalizeLetterConfig(DEFAULT_LETTER_CONFIG)
    });
  }
  const db = getDb();
  const site = ownGet(db.sites, slug);
  if (!site) {
    const retired = Boolean(slug && ownGet(db.retiredSlugs, slug));
    return res.status(404).json({
      error: retired ? '该专属生日页面已下架' : '未找到该生日派对页面。',
      retired
    });
  }

  const template = normalizeTemplate(site.template);
  const normalizedConfig = normalizeConfigForTemplate(template, site.config);
  const lockState = evaluateSiteLock(template, normalizedConfig);

  if (lockState.locked) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Netlify-CDN-Cache-Control', 'no-store');
    return res.json({
      slug: site.slug,
      template,
      isDemo: false,
      ...lockState
    });
  }

  // Transactional increment inside commitDbMutation so view counts NEVER overwrite concurrent publishes/orders!
  const viewPromise = commitDbMutation(draft => {
    const dSite = ownGet(draft.sites, slug);
    if (dSite) dSite.views = (dSite.views || 0) + 1;
  }).catch(() => {});
  const nlCtx = getSafeNetlifyContext();
  if (nlCtx && typeof nlCtx.waitUntil === 'function') {
    nlCtx.waitUntil(viewPromise);
  }

  res.json({
    slug: site.slug,
    template,
    isDemo: false,
    publishedAt: site.publishedAt,
    ...await cardLink(req, site.slug),
    config: sanitizePublicSiteConfig(normalizedConfig, template)
  });
});

app.post('/api/sites/:slug/unlock', requireSameOriginIfPresent, siteUnlockLimiter, async (req, res) => {
  const slug = sanitizeSlug(req.params.slug);
  const db = getDb();
  const site = ownGet(db.sites, slug);
  if (!site) {
    return res.status(404).json({ error: '未找到该专属生日页面。' });
  }
  const template = normalizeTemplate(site.template);
  const normalizedConfig = normalizeConfigForTemplate(template, site.config);
  const access = normalizedConfig.access || {};

  // Never allow bypassing scheduled countdown via /unlock
  if (access.unlockAt) {
    const targetMs = Date.parse(access.unlockAt);
    if (Number.isFinite(targetMs) && targetMs > Date.now()) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(403).json({
        error: '还没到预设的拆封时间，请耐心等待倒计时结束。',
        locked: true,
        lockType: 'scheduled',
        unlockAt: access.unlockAt,
        serverNow: new Date().toISOString(),
        lockTitle: access.lockTitle || '',
        lockHint: access.lockHint || '',
        recipientName: getRecipientDisplayName(template, normalizedConfig)
      });
    }
  }

  if (access.passcodeEnabled && access.passcode) {
    const provided = typeof req.body?.passcode === 'string' ? req.body.passcode.trim().replace(/\s+/g, '') : '';
    if (!provided || !timingSafeEqualText(provided.toLowerCase(), access.passcode.toLowerCase())) {
      return res.status(403).json({ error: '口令不对哦，请检查后再试一次。' });
    }
  }

  const viewPromise = commitDbMutation(draft => {
    const dSite = ownGet(draft.sites, slug);
    if (dSite) dSite.views = (dSite.views || 0) + 1;
  }).catch(() => {});
  const nlCtx = getSafeNetlifyContext();
  if (nlCtx && typeof nlCtx.waitUntil === 'function') {
    nlCtx.waitUntil(viewPromise);
  }

  const unlockToken = access.passcodeEnabled && access.passcode
    ? signSiteUnlockToken(slug, access.passcode)
    : '';
  if (unlockToken) {
    res.cookie('bd_media_' + slug, unlockToken, {
      httpOnly: true, sameSite: 'lax', path: '/uploads/', maxAge: 86400000,
      secure: req.secure || getConfiguredPublicOrigin().startsWith('https://')
    });
  }

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    locked: false,
    slug: site.slug,
    template,
    isDemo: false,
    publishedAt: site.publishedAt,
    unlockToken,
    ...await cardLink(req, site.slug),
    config: sanitizePublicSiteConfig(normalizedConfig, template)
  });
});

app.post('/api/sites/:slug/replies', requireSameOriginIfPresent, siteReplyLimiter, async (req, res) => {
  const slug = sanitizeSlug(req.params.slug);
  const db = getDb();
  const site = ownGet(db.sites, slug);
  if (!site) {
    return res.status(404).json({ error: '未找到该专属生日页面。' });
  }
  const template = normalizeTemplate(site.template);
  const normalizedConfig = normalizeConfigForTemplate(template, site.config);
  const access = normalizedConfig.access || {};

  if (access.replyEnabled === false) {
    return res.status(403).json({ error: '送礼人暂未开启留言回信功能。' });
  }

  if (access.unlockAt) {
    const targetMs = Date.parse(access.unlockAt);
    if (Number.isFinite(targetMs) && targetMs > Date.now()) {
      return res.status(403).json({ error: '页面尚未到达拆封时间，暂不能留言。' });
    }
  }

  if (access.passcodeEnabled && access.passcode) {
    const unlockToken = String(req.headers['x-site-unlock'] || '').trim();
    if (!verifySiteUnlockToken(unlockToken, slug, access.passcode)) {
      return res.status(403).json({ error: '请先输入正确口令拆封页面后再留言。' });
    }
  }

  const rawAuthor = typeof req.body?.author === 'string' ? req.body.author.trim() : '';
  const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (rawMessage.length < 2) {
    return res.status(400).json({ error: '请至少写下 2 个字再发送。' });
  }
  if (rawMessage.length > 500) {
    return res.status(400).json({ error: '留言内容请控制在 500 字以内。' });
  }

  const entry = {
    id: randomId('RP', 6),
    author: Array.from(rawAuthor || '寿星').slice(0, 24).join(''),
    message: Array.from(rawMessage).slice(0, 500).join(''),
    createdAt: new Date().toISOString()
  };

  await commitDbMutation(draft => {
    const dSite = ownGet(draft.sites, slug);
    if (!dSite) {
      const err = new Error('未找到该专属生日页面。');
      err.statusCode = 404;
      throw err;
    }
    if (!Array.isArray(dSite.replies)) dSite.replies = [];
    dSite.replies.unshift(entry);
    if (dSite.replies.length > 50) {
      dSite.replies.length = 50;
    }
  });

  res.status(201).json({
    ok: true,
    message: '回信已悄悄送到送礼人后台！',
    reply: entry
  });
});

// ==================== MERCHANT ADMIN API ====================

const adminLoginAttempts = new Map();
const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_LOGIN_MAX_FAILS = 8;

function getClientIp(req) {
  const nlCtx = getSafeNetlifyContext();
  if (nlCtx && typeof nlCtx.ip === 'string' && nlCtx.ip) {
    return nlCtx.ip;
  }
  // Rely exclusively on Express req.ip (respects explicitly configured TRUST_PROXY; ignores spoofed X-Forwarded-For by default)
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function pruneExpiredAdminSessions(db) {
  const now = Date.now();
  let pruned = false;
  for (const [tk, sess] of Object.entries(db.adminSessions || {})) {
    if (!sess || now > sess.expiresAt) {
      delete db.adminSessions[tk];
      pruned = true;
    }
  }
  return pruned;
}

app.get('/api/admin/status', (_req, res) => {
  const initialized = isAdminPasswordInitialized();
  res.json({
    initialized,
    requiresSetupToken: !initialized
  });
});

app.post('/api/admin/setup', async (req, res) => {
  if (isAdminPasswordInitialized()) {
    return res.status(409).json({ error: '管理员密码已初始化，请直接登录。' });
  }
  const ip = getClientIp(req);
  const now = Date.now();
  const record = adminLoginAttempts.get(ip);
  if (record && now - record.firstAt < ADMIN_LOGIN_WINDOW_MS && record.count >= ADMIN_LOGIN_MAX_FAILS) {
    const waitMin = Math.max(1, Math.ceil((ADMIN_LOGIN_WINDOW_MS - (now - record.firstAt)) / 60000));
    return res.status(429).json({ error: `尝试次数过多，请约 ${waitMin} 分钟后再试。` });
  }

  // Require server-side one-time setup token (from terminal stdout or .env ADMIN_SETUP_TOKEN) to prevent public hijacking
  const expectedSetupToken = ensureRuntimeSetupToken();
  const providedSetupToken = typeof req.body?.setupToken === 'string' ? req.body.setupToken.trim() : '';
  if (!expectedSetupToken || !timingSafeEqualText(providedSetupToken, expectedSetupToken)) {
    if (!record || now - record.firstAt >= ADMIN_LOGIN_WINDOW_MS) {
      adminLoginAttempts.set(ip, { count: 1, firstAt: now });
    } else {
      record.count += 1;
    }
    return res.status(403).json({
      error: '安装口令无效。请在服务端启动终端查看一次性安装口令，或在 .env 中配置 ADMIN_PASSWORD / ADMIN_SETUP_TOKEN。'
    });
  }

  const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  if (password.length < 8) {
    return res.status(400).json({ error: '请设置至少 8 位的独立管理员强密码。' });
  }
  const weakSet = new Set(['12345678', 'password', 'admin123', 'kudo2026', '00000000', '11111111']);
  if (weakSet.has(password.toLowerCase())) {
    return res.status(400).json({ error: '密码过于简单，请换一个更复杂的独立密码。' });
  }
  const token = 'adm_' + crypto.randomBytes(24).toString('hex');
  await commitDbMutation(draft => {
    // Re-check inside transaction so concurrent setup requests cannot overwrite an already-initialized password!
    if (isAdminPasswordInitialized(draft)) {
      const err = new Error('管理员密码已初始化，请直接登录。');
      err.statusCode = 409;
      throw err;
    }
    draft.settings.adminPasswordHash = hashPassword(password);
    draft.adminSessions = Object.create(null);
    draft.adminSessions[token] = {
      createdAt: now,
      expiresAt: now + 24 * 60 * 60 * 1000
    };
  });
  adminLoginAttempts.delete(ip);
  runtimeSetupToken = null;
  res.json({ ok: true, token });
});

app.post('/api/admin/login', async (req, res) => {
  const db = getDb();
  if (
    !db.settings.adminPasswordHash ||
    !db.settings.adminPasswordHash.includes(':') ||
    isLegacyDefaultPasswordHash(db.settings.adminPasswordHash)
  ) {
    return res.status(403).json({
      error: '管理员密码尚未初始化（或旧默认密码已强制失效），请先设置至少 8 位的独立强密码。',
      code: 'NOT_INITIALIZED'
    });
  }
  const ip = getClientIp(req);
  const now = Date.now();
  const record = adminLoginAttempts.get(ip);
  if (record && now - record.firstAt < ADMIN_LOGIN_WINDOW_MS && record.count >= ADMIN_LOGIN_MAX_FAILS) {
    const waitMin = Math.max(1, Math.ceil((ADMIN_LOGIN_WINDOW_MS - (now - record.firstAt)) / 60000));
    return res.status(429).json({ error: `密码连续输入错误过多，请约 ${waitMin} 分钟后再试。` });
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!verifyPassword(password, db.settings.adminPasswordHash)) {
    if (!record || now - record.firstAt >= ADMIN_LOGIN_WINDOW_MS) {
      adminLoginAttempts.set(ip, { count: 1, firstAt: now });
    } else {
      record.count += 1;
    }
    return res.status(401).json({ error: '管理员密码错误，请重试。' });
  }

  adminLoginAttempts.delete(ip);
  const token = 'adm_' + crypto.randomBytes(24).toString('hex');
  await commitDbMutation(draft => {
    pruneExpiredAdminSessions(draft);
    draft.adminSessions[token] = {
      createdAt: now,
      expiresAt: now + 24 * 60 * 60 * 1000
    };
  });
  res.json({ ok: true, token });
});

app.post('/api/admin/logout', async (req, res) => {
  const token = (req.headers['x-admin-token'] || '').toString().trim();
  if (token && ownGet(getDb().adminSessions, token)) {
    await commitDbMutation(draft => {
      delete draft.adminSessions[token];
      pruneExpiredAdminSessions(draft);
    });
  }
  res.json({ ok: true, loggedOut: true });
});

app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
  const db = getDb();
  pruneExpiredAdminSessions(db);
  const origin = getOrigin(req);
  const { adminPasswordHash: _hidden, ...safeSettings } = db.settings;

  const orders = db.orders.map(o => {
    const tpl = normalizeTemplate(o.template);
    return {
      ...o,
      template: tpl,
      isSandbox: isTestOrSandboxOrder(o, db),
      archived: Boolean(o.archived),
      proofImageUrl: '',
      hasProofImage: Boolean(o.proofImageFile || o.proofImageUrl),
      studioUrl: o.accessToken ? studioUrlForToken(o.accessToken, tpl, origin) : ''
    };
  });

  const sites = Object.values(db.sites)
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .map(s => {
      const tpl = normalizeTemplate(s.template);
      const isLetter = tpl === 'letter';
      const age = s.config?.age || 21;
      const recipient = isLetter
        ? (s.config?.bp?.a ? `${s.config.bp.a}（${age}岁）` : `${age}岁寿星`)
        : (s.config?.recipient || '未预设（访客自填）');
      return {
        slug: s.slug,
        template: tpl,
        recipient,
        sender: isLetter ? (s.config?.bp?.b || '') : (s.config?.sender || ''),
        theme: isLetter ? (s.config?.tripMap || 'world') : (s.config?.theme || 'rose-cream'),
        views: s.views || 0,
        publishedAt: s.publishedAt,
        updatedAt: s.updatedAt,
        fullUrl: `${origin}/p/${s.slug}`
      };
    });

  const realPaidOrders = orders.filter(
    o => !o.isSandbox && (o.status === 'paid' || o.status === 'partial_refunded')
  );
  const netRevenueCents = realPaidOrders.reduce((acc, o) => {
    const gross = alipay.amountToCents(o.amount) || 0n;
    const refunded = alipay.amountToCents(o.refundedAmount || 0) || 0n;
    return acc + (gross > refunded ? gross - refunded : 0n);
  }, 0n);

  const activePendingOrders = orders.filter(o => !o.archived && o.status === 'pending');
  const proofWaitingCount = activePendingOrders.filter(o => o.channel !== 'alipay-webpay' && o.proofSubmitted).length;

  const feedbacks = (Array.isArray(db.feedbacks) ? db.feedbacks : [])
    .slice()
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  const openFeedbackCount = feedbacks.filter(f => f && f.status !== 'resolved').length;

  res.json({
    settings: safeSettings,
    securityWarning: '',
    alipayOnline: alipay.getPublicAlipayStatus(origin),
    metrics: {
      totalRevenue: Number(alipay.centsToAmountText(netRevenueCents)),
      paidCount: realPaidOrders.length,
      pendingCount: activePendingOrders.length,
      proofWaitingCount,
      unpaidCount: activePendingOrders.length - proofWaitingCount,
      publishedSiteCount: sites.length,
      unusedCodesCount: db.redeemCodes.filter(c => !c.usedAt).length,
      openFeedbackCount
    },
    orders,
    redeemCodes: db.redeemCodes.map(c => ({ ...c, template: normalizeTemplate(c.template) })),
    sites,
    feedbacks,
    webhookEndpoint: `${origin}/api/payment/notify/${safeSettings.autoGateway?.provider || 'epay'}`
  });
});

app.put('/api/admin/settings', requireAdmin, async (req, res) => {
  const body = req.body || {};
  if (body.sandboxMode && !localSimulationAllowed(req)) {
    return res.status(403).json({ error: '仅允许在本机沙箱环境开启模拟付款。' });
  }
  const newPwd = typeof body.newPassword === 'string' ? body.newPassword.trim() : '';
  if (newPwd) {
    if (newPwd.length < 8) {
      return res.status(400).json({ error: '新管理员密码长度至少需 8 位。' });
    }
    const weakSet = new Set(['12345678', 'password', 'admin123', 'kudo2026', '00000000', '11111111']);
    if (weakSet.has(newPwd.toLowerCase())) {
      return res.status(400).json({ error: '新密码过于简单，请换一个独立强密码。' });
    }
  }

  const safeSettings = await commitDbMutation(draft => {
    const s = draft.settings;
    if (typeof body.brandName === 'string' && body.brandName.trim()) s.brandName = body.brandName.trim().slice(0, 60);
    if (typeof body.tagline === 'string') s.tagline = body.tagline.trim().slice(0, 140);
    if (typeof body.merchantName === 'string') s.merchantName = body.merchantName.trim().slice(0, 60);
    if (typeof body.alipayAccountHint === 'string') s.alipayAccountHint = body.alipayAccountHint.trim().slice(0, 120);
    if (typeof body.wechatAccountHint === 'string') s.wechatAccountHint = body.wechatAccountHint.trim().slice(0, 120);
    if (typeof body.supportWechat === 'string') s.supportWechat = body.supportWechat.trim().slice(0, 60);

    if (body.price !== undefined) {
      const p = Number(body.price);
      if (Number.isFinite(p) && p >= 0.01 && p <= 9999) s.price = Number(p.toFixed(2));
    }
    if (body.letterPrice !== undefined) {
      const lp = Number(body.letterPrice);
      if (Number.isFinite(lp) && lp >= 0.01 && lp <= 9999) s.letterPrice = Number(lp.toFixed(2));
    }
    if (body.originalPrice !== undefined) {
      const op = Number(body.originalPrice);
      if (Number.isFinite(op) && op >= 0 && op <= 9999) s.originalPrice = Number(op.toFixed(2));
    }
    if (body.sandboxMode !== undefined) {
      s.sandboxMode = Boolean(body.sandboxMode);
    }
    if (body.autoGateway && typeof body.autoGateway === 'object') {
      const g = body.autoGateway;
      if (['manual', 'epay', 'xunhupay', 'official'].includes(g.provider)) s.autoGateway.provider = g.provider;
      if (typeof g.gatewayUrl === 'string') s.autoGateway.gatewayUrl = g.gatewayUrl.trim().slice(0, 300);
      if (typeof g.merchantId === 'string') s.autoGateway.merchantId = g.merchantId.trim().slice(0, 120);
      if (typeof g.secretKey === 'string') s.autoGateway.secretKey = g.secretKey.trim().slice(0, 200);
    }
    if (newPwd) {
      s.adminPasswordHash = hashPassword(newPwd);
      for (const tk of Object.keys(draft.adminSessions || {})) {
        if (tk !== req.adminToken) delete draft.adminSessions[tk];
      }
    }
    const { adminPasswordHash: _hidden, ...rest } = s;
    return rest;
  });

  res.json({ ok: true, settings: safeSettings });
});

app.post('/api/admin/upload-qr', requireAdmin, (req, res) => {
  imageOnlyUpload.single('qrImage')(req, res, async err => {
    if (err) return res.status(400).json({ error: err.message || '二维码上传失败。' });
    if (!req.file || !Buffer.isBuffer(req.file.buffer)) {
      return res.status(400).json({ error: '请选择要上传的收款码图片。' });
    }
    const detected = detectImageFile(req.file.buffer);
    if (!detected) {
      return res.status(400).json({ error: '文件内容校验未通过，仅支持真实 JPG / PNG / WebP / GIF / AVIF 图片。' });
    }

    const channel = req.query.channel === 'wechat' ? 'wechat' : 'alipay';
    const filename = `${channel}-qr-${Date.now()}-${randomId('', 4)}${detected.ext}`;
    try {
      const url = await saveQrImage(filename, req.file.buffer, detected.mime);
      try {
        await commitDbMutation(draft => {
          if (channel === 'wechat') draft.settings.wechatQrUrl = url;
          else draft.settings.alipayQrUrl = url;
        });
      } catch (persistErr) {
        await deleteQrImage(filename);
        throw persistErr;
      }
      res.json({ ok: true, channel, url });
    } catch (e) {
      console.error('[upload-qr] failed:', e);
      res.status(500).json({ error: '收款码保存失败，请重试。' });
    }
  });
});

app.post('/api/admin/orders/:orderId/approve', requireAdmin, async (req, res) => {
  const orderId = req.params.orderId;
  const existing = getDb().orders.find(o => o.orderId === orderId);
  if (!existing) return res.status(404).json({ error: '订单不存在。' });
  if (existing.channel === 'alipay-webpay') {
    return res.status(403).json({ error: '支付宝在线支付订单禁止模拟放行，请通过支付宝官方收银台完成付款与验签确认。' });
  }

  const approved = await commitDbMutation(draft => {
    const dOrder = draft.orders.find(o => o.orderId === orderId);
    if (!dOrder) {
      const err = new Error('订单不存在。');
      err.statusCode = 404;
      throw err;
    }
    if (dOrder.channel === 'alipay-webpay') {
      const err = new Error('支付宝在线支付订单禁止模拟放行，请通过支付宝官方收银台完成付款与验签确认。');
      err.statusCode = 403;
      throw err;
    }
    if (['refunded', 'partial_refunded', 'closed'].includes(dOrder.status)) {
      const err = new Error('当前订单状态不允许放行。');
      err.statusCode = 409;
      throw err;
    }
    if (dOrder.status !== 'paid') {
      const ent = createEntitlementIn(draft, {
        orderId: dOrder.orderId,
        template: normalizeTemplate(dOrder.template),
        channel: dOrder.channel,
        amount: dOrder.amount,
        browserId: dOrder.creatorBrowserId || null
      });
      dOrder.status = 'paid';
      dOrder.paidAt = new Date().toISOString();
      dOrder.rejectReason = '';
      dOrder.accessToken = ent.accessToken;
    }
    return { orderId: dOrder.orderId, accessToken: dOrder.accessToken, template: normalizeTemplate(dOrder.template) };
  });

  const origin = getOrigin(req);
  res.json({
    ok: true,
    orderId: approved.orderId,
    template: approved.template,
    accessToken: approved.accessToken,
    studioUrl: studioUrlForToken(approved.accessToken, approved.template, origin)
  });
});

app.post('/api/admin/orders/:orderId/reject', requireAdmin, async (req, res) => {
  const orderId = req.params.orderId;
  const existing = getDb().orders.find(o => o.orderId === orderId);
  if (!existing) return res.status(404).json({ error: '订单不存在。' });
  if (existing.channel === 'alipay-webpay') {
    return res.status(403).json({ error: '支付宝在线支付订单禁止模拟放行，请通过支付宝官方收银台完成付款与验签确认。' });
  }
  if (existing.status === 'paid') return res.status(400).json({ error: '已放行的订单无法驳回。' });

  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
    ? req.body.reason.trim().slice(0, 120)
    : '暂未查询到该笔收款，请核对备注码或联系商家确认。';

  await commitDbMutation(draft => {
    const dOrder = draft.orders.find(o => o.orderId === orderId);
    if (!dOrder) {
      const err = new Error('订单不存在。');
      err.statusCode = 404;
      throw err;
    }
    if (['paid', 'partial_refunded', 'refunded'].includes(dOrder.status)) {
      const err = new Error('已放行的订单无法驳回。');
      err.statusCode = 400;
      throw err;
    }
    dOrder.status = 'rejected';
    dOrder.rejectReason = reason;
  });
  res.json({ ok: true });
});

app.delete('/api/admin/orders/:orderId', requireAdmin, async (req, res) => {
  const orderId = req.params.orderId;
  const db = getDb();
  const order = db.orders.find(o => o.orderId === orderId);
  if (!order) return res.status(404).json({ error: '订单不存在。' });

  const isSandbox = isTestOrSandboxOrder(order, db);
  if (!isSandbox && ['paid', 'partial_refunded', 'refunded'].includes(order.status)) {
    return res.status(409).json({ error: '正式环境的已支付/已退款订单不可删除或归档，以保留账务记录。' });
  }

  // Production Alipay orders MUST be verified closed at Alipay FIRST and then soft-archived (NEVER hard-deleted)
  // so that any late webhook / reconciliation lookup still finds the order record!
  if (!isSandbox && order.channel === 'alipay-webpay') {
    if (order.status === 'pending') {
      let check;
      try {
        check = await queryAndSyncAlipayOrder(order.orderId);
      } catch {
        return res.status(409).json({ error: '无法查询支付宝交易状态，已阻止归档；请稍后重试以防客户已付款。' });
      }
      if (check.businessState === 'PAID') {
        return res.status(409).json({ error: '查单确认客户已完成付款并已自动放行，无法归档。' });
      }
      if (check.businessState === 'PENDING_PAYMENT' && check.subCode !== 'ACQ.TRADE_NOT_EXIST') {
        let closeRes = null;
        try {
          closeRes = await alipay.closeTrade({
            outTradeNo: order.orderId,
            tradeNo: (check.order && check.order.alipayTradeNo) || undefined
          });
        } catch {
          closeRes = { ok: false, needsRequery: true };
        }
        if (!closeRes.ok) {
          let recheck;
          try {
            recheck = await queryAndSyncAlipayOrder(order.orderId);
          } catch {
            return res.status(409).json({ error: '关单未确认且复查失败，暂不可归档该支付宝订单。' });
          }
          if (recheck.businessState === 'PAID') {
            return res.status(409).json({ error: '复查发现客户已完成付款并已自动放行，无法归档。' });
          }
          if (recheck.businessState !== 'CLOSED') {
            return res.status(409).json({ error: '支付宝交易尚未关闭，请先确认关单后再归档。' });
          }
        }
      } else if (check.businessState !== 'CLOSED' && check.subCode !== 'ACQ.TRADE_NOT_EXIST') {
        return res.status(409).json({ error: '支付宝订单状态不明确，暂不可归档。' });
      }
    }

    await commitDbMutation(draft => {
      const dOrder = draft.orders.find(o => o.orderId === orderId);
      if (!dOrder) return;
      if (['paid', 'partial_refunded', 'refunded'].includes(dOrder.status)) {
        const err = new Error('客户已完成付款，不可归档该订单。');
        err.statusCode = 409;
        throw err;
      }
      if (dOrder.status === 'pending') {
        dOrder.status = 'closed';
        dOrder.alipayTradeStatus = 'TRADE_CLOSED';
      }
      dOrder.archived = true;
      dOrder.archivedAt = new Date().toISOString();
    });
    return res.json({ ok: true, archived: true });
  }

  // Sandbox or unpaid manual QR orders can be deleted cleanly via atomic commit
  await commitDbMutation(draft => {
    const idx = draft.orders.findIndex(o => o.orderId === orderId);
    if (idx === -1) return;
    const dOrder = draft.orders[idx];
    const dIsSandbox = isTestOrSandboxOrder(dOrder, draft);
    if (!dIsSandbox && ['paid', 'partial_refunded', 'refunded'].includes(dOrder.status)) {
      const err = new Error('正式环境的已支付/已退款订单不可删除，以保留账务记录。');
      err.statusCode = 409;
      throw err;
    }
    draft.orders.splice(idx, 1);
  });
  res.json({ ok: true, deleted: true });
});

app.post('/api/admin/codes/generate', requireAdmin, async (req, res) => {
  const count = Math.min(50, Math.max(1, Number(req.body?.count) || 1));
  const template = normalizeTemplate(req.body?.template);
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 80) : '手动生成激活码';
  const created = await commitDbMutation(draft => {
    const batch = [];
    for (let i = 0; i < count; i++) {
      let code = randomRedeemCode(template);
      while (draft.redeemCodes.some(c => c.code === code)) code = randomRedeemCode(template);
      const item = {
        code,
        template,
        note,
        createdAt: new Date().toISOString(),
        usedAt: null,
        usedByToken: null
      };
      draft.redeemCodes.unshift(item);
      batch.push(item);
    }
    return batch;
  });
  res.json({ ok: true, created });
});

app.delete('/api/admin/codes/:code', requireAdmin, async (req, res) => {
  const code = req.params.code.toUpperCase();
  const db = getDb();
  const existing = db.redeemCodes.find(c => c.code.toUpperCase() === code);
  if (!existing) return res.status(404).json({ error: '激活码不存在。' });
  if (existing.usedAt) return res.status(400).json({ error: '已使用的激活码无法删除。' });
  await commitDbMutation(draft => {
    const idx = draft.redeemCodes.findIndex(c => c.code.toUpperCase() === code);
    if (idx !== -1 && !draft.redeemCodes[idx].usedAt) draft.redeemCodes.splice(idx, 1);
  });
  res.json({ ok: true });
});

app.delete('/api/admin/sites/:slug', requireAdmin, async (req, res) => {
  const slug = sanitizeSlug(req.params.slug);
  const existing = ownGet(getDb().sites, slug);
  if (!existing) return res.status(404).json({ error: '页面不存在。' });

  const now = new Date().toISOString();
  await commitDbMutation(draft => {
    const dSite = ownGet(draft.sites, slug);
    if (!dSite) return;
    // Permanently retire the slug so no other customer can hijack the original shared link / QR code!
    draft.retiredSlugs[slug] = {
      slug,
      retiredAt: now,
      originalOrderId: dSite.orderId || null,
      originalAccessToken: dSite.accessToken || null
    };
    const dEnt = ownGet(draft.entitlements, dSite.accessToken);
    if (dEnt) {
      dEnt.takedown = true;
      dEnt.takedownAt = now;
    }
    delete draft.sites[slug];
  });
  await purgeSiteCache(slug);
  res.json({ ok: true, retired: true });
});

app.patch('/api/admin/feedback/:id', requireAdmin, async (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!id) return res.status(400).json({ error: '缺少反馈 ID。' });
  const body = req.body || {};

  const updated = await commitDbMutation(draft => {
    if (!Array.isArray(draft.feedbacks)) draft.feedbacks = [];
    const item = draft.feedbacks.find(f => f && f.id === id);
    if (!item) return null;
    if (body.status === 'resolved' || body.status === 'open') {
      item.status = body.status;
      item.resolvedAt = body.status === 'resolved' ? new Date().toISOString() : null;
    }
    if (typeof body.adminNote === 'string') {
      item.adminNote = body.adminNote.trim().slice(0, 200);
    }
    return { ...item };
  });

  if (!updated) return res.status(404).json({ error: '反馈记录不存在。' });
  res.json({ ok: true, feedback: updated });
});

app.delete('/api/admin/feedback/:id', requireAdmin, async (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!id) return res.status(400).json({ error: '缺少反馈 ID。' });

  const removed = await commitDbMutation(draft => {
    if (!Array.isArray(draft.feedbacks)) return false;
    const idx = draft.feedbacks.findIndex(f => f && f.id === id);
    if (idx === -1) return false;
    draft.feedbacks.splice(idx, 1);
    return true;
  });

  if (!removed) return res.status(404).json({ error: '反馈记录不存在。' });
  res.json({ ok: true, deleted: true });
});

// Express JSON error handler
app.use((err, _req, res, _next) => {
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  if (status >= 500) console.error('[server error]', err);
  const body = {
    error: status >= 500
      ? '服务器开小差了，请稍后重试。'
      : (err.message || '请求未能处理，请稍后重试。')
  };
  if (err?.code && status < 500) body.code = err.code;
  if (err?.draftVersion !== undefined) body.draftVersion = err.draftVersion;
  res.status(status).json(body);
});

// Background reconciler for pending Alipay WebPay orders (handles closed browser tabs & omitted notify_url)
let reconcilingPendingOrders = false;
async function reconcilePendingAlipayOrders() {
  if (reconcilingPendingOrders) return;
  const status = alipay.getPublicAlipayStatus();
  if (!status.enabled) return;
  reconcilingPendingOrders = true;
  try {
    const db = getDb();
    const now = Date.now();
    const pendingOrders = db.orders.filter(o => {
      if (o.channel !== 'alipay-webpay' || o.status !== 'pending') return false;
      if (o.alipayMode && o.alipayMode !== status.mode) return false;
      const ageMs = now - new Date(o.createdAt).getTime();
      const attempts = pendingQueryAttempts.get(o.orderId) || 0;
      return ageMs >= 0 && ageMs <= 2 * 60 * 60 * 1000 && attempts < 120;
    });
    for (const order of pendingOrders) {
      try {
        await queryAndSyncAlipayOrder(order);
      } catch {
        // transient network error: retry next cycle
      }
    }
  } finally {
    reconcilingPendingOrders = false;
  }
}

async function startLocalServer() {
  await initServer();
  return app.listen(PORT, () => {
    const startupOrigin = getConfiguredPublicOrigin() || `http://localhost:${PORT}`;
    const alipayStatus = alipay.getPublicAlipayStatus(startupOrigin);
    console.log(`\n🎂 Birthday Studio 已启动！`);
    console.log(`   宣传主页:    http://localhost:${PORT}/`);
    console.log(`   示例体验:    http://localhost:${PORT}/demo`);
    console.log(`   配置台:      http://localhost:${PORT}/studio`);
    console.log(`   支付宝回跳页: http://localhost:${PORT}/payment/alipay/return`);
    console.log(`   支付宝状态:  ${alipayStatus.enabled ? `${alipayStatus.mode} (${alipayStatus.appIdMasked})` : '未配置'}`);
    console.log(`   商家后台:    http://localhost:${PORT}/admin`);
    const initTok = ensureRuntimeSetupToken();
    if (initTok) {
      console.log(`   首次管理员安装口令: ${initTok}  (仅本机终端可见；也可在 .env 配置 ADMIN_PASSWORD)\n`);
    } else {
      console.log('');
    }

    setTimeout(() => reconcilePendingAlipayOrders(), 4000);
    setInterval(() => reconcilePendingAlipayOrders(), 20000);
  });
}

if (require.main === module) {
  startLocalServer().catch(err => {
    console.error('[startup] failed:', err);
    process.exit(1);
  });
}

module.exports = {
  app,
  initServer,
  closeServer: closeStore,
  configureNetlifyRuntime,
  sanitizePublicSiteConfig,
  startLocalServer
};
