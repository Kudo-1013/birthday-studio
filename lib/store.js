'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { DEFAULT_PARTY_CONFIG, normalizePartyConfig } = require('../public/shared/default-config.js');
const { DEFAULT_LETTER_CONFIG, normalizeLetterConfig } = require('../public/shared/letter-config.js');
const { getConfigVar } = require('./env.js');

function resolveStoreProjectRoot() {
  const candidates = [
    path.resolve(__dirname, '..'),
    __dirname,
    path.resolve(__dirname, '..', '..')
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'public', 'shared', 'default-config.js'))
      || fs.existsSync(path.join(dir, 'public', 'index.html'))
      || fs.existsSync(path.join(dir, 'data', 'qr', 'wechat-qr.jpg'))
    ) {
      return dir;
    }
  }
  return path.resolve(__dirname, '..');
}

const DATA_DIR = path.join(resolveStoreProjectRoot(), 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

// Legacy default passwords from older builds that MUST be forcibly invalidated on upgrade
const LEGACY_WEAK_PASSWORDS = ['kudo2026'];

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), s, 32).toString('hex');
  return `${s}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, expected] = stored.split(':');
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(String(password), salt, 32).toString('hex');
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isLegacyDefaultPasswordHash(stored) {
  if (!stored || typeof stored !== 'string' || !stored.includes(':')) return false;
  return LEGACY_WEAK_PASSWORDS.some(pwd => verifyPassword(pwd, stored));
}

function randomId(prefix, len = 8) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return prefix ? `${prefix}${out}` : out;
}

function randomPayCode() {
  return 'BD' + String(crypto.randomInt(1000, 9999));
}

function randomRedeemCode(template = 'party') {
  const prefix = template === 'letter' ? 'B' : 'A';
  return `${prefix}-${randomId('', 16).toUpperCase()}`;
}

function toNullProtoMap(obj) {
  const out = Object.create(null);
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const key of Object.keys(obj)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      out[key] = obj[key];
    }
  }
  return out;
}

function getEnvStrongAdminPassword() {
  const raw = getConfigVar('ADMIN_PASSWORD', '');
  if (raw.length < 8) return '';
  if (LEGACY_WEAK_PASSWORDS.includes(raw.toLowerCase())) return '';
  return raw;
}

function getEnvValidAdminPasswordHash() {
  const raw = getConfigVar('ADMIN_PASSWORD_HASH', '');
  if (!/^[a-f0-9]{32}:[a-f0-9]{64}$/i.test(raw)) return '';
  if (isLegacyDefaultPasswordHash(raw)) return '';
  return raw;
}

function resolveBootstrapAdminHash() {
  const envPwd = getEnvStrongAdminPassword();
  if (envPwd) return hashPassword(envPwd);
  return getEnvValidAdminPasswordHash();
}

function createInitialDb() {
  return {
    settings: {
      brandName: 'Birthday Studio',
      tagline: '自由定制气球、胶卷、信件与音乐，一键生成专属网址发给 TA。',
      price: 29.9,
      originalPrice: 59.9,
      letterPrice: 59.9,
      letterOriginalPrice: 99.9,
      currency: '¥',
      alipayQrUrl: '',
      wechatQrUrl: '/qr/wechat-qr.jpg',
      alipayAccountHint: '打开支付宝扫一扫付款，转账时请备注上方 6 位口令',
      wechatAccountHint: '打开微信扫一扫付款，转账时请备注上方 6 位口令，提交后需等待商家核验',
      merchantName: 'Kudo(**成)',
      supportWechat: '',
      sandboxMode: false,
      autoGateway: {
        provider: 'manual',
        gatewayUrl: '',
        merchantId: '',
        secretKey: '',
        notifySecret: randomId('wh_', 16)
      },
      // Never embed a hardcoded default password in source code; require env or first-run setup
      adminPasswordHash: resolveBootstrapAdminHash()
    },
    adminSessions: Object.create(null),
    orders: [],
    redeemCodes: [],
    entitlements: Object.create(null),
    sites: Object.create(null),
    retiredSlugs: Object.create(null),
    alipayNotifyEvents: Object.create(null),
    feedbacks: [],
    customMoments: Object.create(null)
  };
}

function hydrateDbObject(parsed) {
  const initial = createInitialDb();
  return {
    ...initial,
    ...parsed,
    settings: {
      ...initial.settings,
      ...(parsed.settings || {}),
      autoGateway: {
        ...initial.settings.autoGateway,
        ...((parsed.settings && parsed.settings.autoGateway) || {})
      }
    },
    adminSessions: toNullProtoMap(parsed.adminSessions),
    orders: Array.isArray(parsed.orders) ? parsed.orders : [],
    redeemCodes: Array.isArray(parsed.redeemCodes) ? parsed.redeemCodes : [],
    entitlements: toNullProtoMap(parsed.entitlements),
    sites: toNullProtoMap(parsed.sites),
    retiredSlugs: toNullProtoMap(parsed.retiredSlugs),
    alipayNotifyEvents: toNullProtoMap(parsed.alipayNotifyEvents),
    feedbacks: Array.isArray(parsed.feedbacks) ? parsed.feedbacks : [],
    customMoments: toNullProtoMap(parsed.customMoments)
  };
}

function cloneDb(sourceDb) {
  return hydrateDbObject(JSON.parse(JSON.stringify(sourceDb)));
}

let db = null;
let dbLoadFailure = null;
let writeQueue = Promise.resolve();
let pgPool = null;
let cachedPgVersion = null;
let inFlightInitPromise = null;
let inFlightRefreshPromise = null;

function isPostgresMode() {
  return Boolean(process.env.NETLIFY_DB_URL);
}

function getPgPool() {
  if (!pgPool) {
    // Lazy-require pg only in Postgres mode so zero-dep local temp-dir tests work identically
    const { Pool } = require('pg');
    pgPool = new Pool({
      connectionString: process.env.NETLIFY_DB_URL,
      max: 5,
      // Strictly below Netlify Server's 60s idle outbound disconnect
      idleTimeoutMillis: 25_000,
      connectionTimeoutMillis: 10_000
    });
  }
  return pgPool;
}

function applyBootstrapPasswordPolicy(targetDb) {
  let changed = false;
  if (isLegacyDefaultPasswordHash(targetDb.settings.adminPasswordHash)) {
    targetDb.settings.adminPasswordHash = resolveBootstrapAdminHash();
    targetDb.adminSessions = Object.create(null);
    console.warn(
      '[store] 安全升级：检测到旧版默认管理员密码，已自动注销旧会话并清除旧密码；请访问 /admin 设置至少 8 位独立强密码。'
    );
    changed = true;
  } else if (!targetDb.settings.adminPasswordHash) {
    const bootHash = resolveBootstrapAdminHash();
    if (bootHash) {
      targetDb.settings.adminPasswordHash = bootHash;
      changed = true;
    }
  }
  return changed;
}

function writeDbFileSyncAtomic(snapshot) {
  const tmp = `${DB_FILE}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, snapshot, 'utf8');
    fs.renameSync(tmp, DB_FILE);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function loadDbSync() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
  fs.mkdirSync(path.join(DATA_DIR, 'qr'), { recursive: true });
  fs.mkdirSync(path.join(DATA_DIR, 'private', 'proofs'), { recursive: true });

  if (!fs.existsSync(DB_FILE)) {
    dbLoadFailure = null;
    db = createInitialDb();
    writeDbFileSyncAtomic(JSON.stringify(db, null, 2));
    return db;
  }

  let parsed;
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('db.json root must be a JSON object');
    }
  } catch (err) {
    // CRITICAL: NEVER silently fall back to an empty DB and risk overwriting existing data!
    db = null;
    dbLoadFailure = new Error(
      `数据库文件 ${DB_FILE} 损坏或无法解析（${err.message}）。为防止覆盖丢失订单与已发布页面，已阻止启动与写入；请先备份并修复原文件。`
    );
    console.error('[store] CRITICAL:', dbLoadFailure.message);
    throw dbLoadFailure;
  }

  dbLoadFailure = null;
  db = hydrateDbObject(parsed);

  // Force-reset legacy hardcoded default password on upgraded instances & revoke all legacy sessions
  if (applyBootstrapPasswordPolicy(db)) {
    writeDbFileSyncAtomic(JSON.stringify(db, null, 2));
  }

  return db;
}

function getDb() {
  if (dbLoadFailure) throw dbLoadFailure;
  if (!db) {
    if (isPostgresMode()) {
      throw new Error('[store] Postgres store has not been initialized yet; await initStore() first.');
    }
    loadDbSync();
  }
  return db;
}

async function initStore() {
  if (!isPostgresMode()) {
    return getDb();
  }
  if (inFlightInitPromise) return inFlightInitPromise;
  inFlightInitPromise = (async () => {
    const pool = getPgPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query('SELECT payload, version FROM app_state WHERE id = $1 FOR UPDATE', ['main']);
      if (res.rows.length === 0) {
        const initial = createInitialDb();
        await client.query(
          'INSERT INTO app_state (id, payload, version) VALUES ($1, $2::jsonb, 1)',
          ['main', JSON.stringify(initial)]
        );
        await client.query('COMMIT');
        db = initial;
        cachedPgVersion = '1';
        dbLoadFailure = null;
        return db;
      }
      const loaded = hydrateDbObject(res.rows[0].payload);
      let versionStr = String(res.rows[0].version);
      if (applyBootstrapPasswordPolicy(loaded)) {
        const upd = await client.query(
          'UPDATE app_state SET payload = $1::jsonb, version = version + 1, updated_at = NOW() WHERE id = $2 RETURNING version',
          [JSON.stringify(loaded), 'main']
        );
        versionStr = String(upd.rows[0].version);
      }
      await client.query('COMMIT');
      db = loaded;
      cachedPgVersion = versionStr;
      dbLoadFailure = null;
      return db;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
      inFlightInitPromise = null;
    }
  })();
  return inFlightInitPromise;
}

async function refreshStoreIfStale() {
  if (!isPostgresMode()) return;
  if (!db) {
    await initStore();
    return;
  }
  if (inFlightRefreshPromise) return inFlightRefreshPromise;
  inFlightRefreshPromise = (async () => {
    try {
      const pool = getPgPool();
      const verRes = await pool.query('SELECT version FROM app_state WHERE id = $1', ['main']);
      if (verRes.rows.length === 0) {
        await initStore();
        return;
      }
      const remoteVer = String(verRes.rows[0].version);
      if (remoteVer !== cachedPgVersion) {
        const rowRes = await pool.query('SELECT payload, version FROM app_state WHERE id = $1', ['main']);
        if (rowRes.rows.length > 0) {
          const fetchedVer = String(rowRes.rows[0].version);
          if (!cachedPgVersion || BigInt(fetchedVer) > BigInt(cachedPgVersion)) {
            db = hydrateDbObject(rowRes.rows[0].payload);
            cachedPgVersion = fetchedVer;
          }
        }
      }
    } finally {
      inFlightRefreshPromise = null;
    }
  })();
  return inFlightRefreshPromise;
}

async function closeStore() {
  if (pgPool) {
    const pool = pgPool;
    pgPool = null;
    await pool.end().catch(() => {});
  }
}

async function persistSnapshotText(snapshot) {
  if (dbLoadFailure) throw dbLoadFailure;
  const tmp = `${DB_FILE}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmp, snapshot, 'utf8');
    await fsp.rename(tmp, DB_FILE);
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    console.error('[store] failed to persist db.json:', err);
    throw err;
  }
}

/**
 * Serialize and persist current in-memory db.json INSIDE writeQueue so it NEVER
 * captures a stale pre-transaction snapshot before earlier queued mutations commit!
 */
function saveDb() {
  if (dbLoadFailure) return Promise.reject(dbLoadFailure);
  if (isPostgresMode()) {
    return commitDbMutation(() => true);
  }
  const task = writeQueue.then(async () => {
    const snapshot = JSON.stringify(getDb(), null, 2);
    await persistSnapshotText(snapshot);
  });
  writeQueue = task.catch(() => {});
  return task;
}

/**
 * Transactional persistence-before-visibility mutation:
 * - Local file mode: mutates isolated clone, writes atomically via tmp+rename, swaps `db = draft` only after success.
 * - Netlify Database (Postgres) mode: acquires row lock (`FOR UPDATE`), mutates isolated draft, commits transaction,
 *   and swaps `db = draft` + `cachedPgVersion` ONLY AFTER `COMMIT` succeeds.
 */
function commitDbMutation(mutator) {
  if (dbLoadFailure) return Promise.reject(dbLoadFailure);
  if (isPostgresMode()) {
    const task = writeQueue.then(async () => {
      const pool = getPgPool();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let res = await client.query('SELECT payload, version FROM app_state WHERE id = $1 FOR UPDATE', ['main']);
        let current;
        if (res.rows.length === 0) {
          current = createInitialDb();
          await client.query(
            'INSERT INTO app_state (id, payload, version) VALUES ($1, $2::jsonb, 1)',
            ['main', JSON.stringify(current)]
          );
        } else {
          current = hydrateDbObject(res.rows[0].payload);
        }
        const draft = cloneDb(current);
        const result = await mutator(draft);
        const upd = await client.query(
          'UPDATE app_state SET payload = $1::jsonb, version = version + 1, updated_at = NOW() WHERE id = $2 RETURNING version',
          [JSON.stringify(draft), 'main']
        );
        await client.query('COMMIT');
        db = draft;
        cachedPgVersion = String(upd.rows[0].version);
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    });
    writeQueue = task.catch(() => {});
    return task;
  }

  const task = writeQueue.then(async () => {
    const current = getDb();
    const draft = cloneDb(current);
    const result = await mutator(draft);
    const snapshot = JSON.stringify(draft, null, 2);
    await persistSnapshotText(snapshot);
    db = draft;
    return result;
  });
  writeQueue = task.catch(() => {});
  return task;
}

function allocateUniqueRecoveryCode(targetDb, template = 'party') {
  const used = new Set();
  if (Array.isArray(targetDb?.redeemCodes)) {
    for (const c of targetDb.redeemCodes) {
      if (c && c.code) used.add(String(c.code).toUpperCase());
    }
  }
  if (targetDb?.entitlements && typeof targetDb.entitlements === 'object') {
    for (const e of Object.values(targetDb.entitlements)) {
      if (!e || typeof e !== 'object') continue;
      if (e.redeemCode) used.add(String(e.redeemCode).toUpperCase());
      if (e.recoveryCode) used.add(String(e.recoveryCode).toUpperCase());
    }
  }
  for (let i = 0; i < 64; i++) {
    const candidate = randomRedeemCode(template);
    if (!used.has(candidate)) return candidate;
  }
  return randomRedeemCode(template);
}

function createEntitlementIn(targetDb, sourceInfo) {
  const accessToken = randomId('tk_', 20);
  const now = new Date().toISOString();
  const template = sourceInfo.template === 'letter' ? 'letter' : 'party';
  const recoveryCode = sourceInfo.redeemCode
    ? String(sourceInfo.redeemCode).trim().toUpperCase()
    : allocateUniqueRecoveryCode(targetDb, template);
  targetDb.entitlements[accessToken] = {
    accessToken,
    template,
    orderId: sourceInfo.orderId || null,
    redeemCode: sourceInfo.redeemCode || null,
    recoveryCode,
    channel: sourceInfo.channel || 'manual',
    amount: Number(sourceInfo.amount || 0),
    boundBrowserId: sourceInfo.browserId || null,
    published: false,
    publishCount: 0,
    publishedAt: null,
    draftVersion: 0,
    createdAt: now,
    updatedAt: now,
    slug: null,
    draftConfig: template === 'letter'
      ? normalizeLetterConfig(DEFAULT_LETTER_CONFIG)
      : normalizePartyConfig(DEFAULT_PARTY_CONFIG)
  };
  return targetDb.entitlements[accessToken];
}

function createEntitlement(sourceInfo) {
  return createEntitlementIn(getDb(), sourceInfo);
}

function sanitizeSlug(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 40);
}

function getPublicSettings() {
  const s = getDb().settings;
  const totalPublished = Object.keys(getDb().sites).length;
  const paidOrders = getDb().orders.filter(o => o.status === 'paid').length;
  return {
    brandName: s.brandName,
    tagline: s.tagline,
    price: Number(s.price),
    originalPrice: Number(s.originalPrice),
    letterPrice: Number(s.letterPrice || 59.9),
    letterOriginalPrice: Number(s.letterOriginalPrice || 99.9),
    currency: s.currency || '¥',
    alipayQrUrl: s.alipayQrUrl || '',
    wechatQrUrl: s.wechatQrUrl || '',
    alipayAccountHint: s.alipayAccountHint || '',
    wechatAccountHint: s.wechatAccountHint || '',
    merchantName: s.merchantName || '',
    supportWechat: s.supportWechat || '',
    sandboxMode: Boolean(s.sandboxMode),
    gatewayProvider: (s.autoGateway && s.autoGateway.provider) || 'manual',
    stats: {
      publishedCount: totalPublished,
      paidCount: paidOrders
    }
  };
}

module.exports = {
  DATA_DIR,
  DB_FILE,
  isPostgresMode,
  initStore,
  refreshStoreIfStale,
  closeStore,
  getDb,
  loadDbSync,
  saveDb,
  commitDbMutation,
  hashPassword,
  verifyPassword,
  isLegacyDefaultPasswordHash,
  randomId,
  randomPayCode,
  randomRedeemCode,
  allocateUniqueRecoveryCode,
  createEntitlement,
  createEntitlementIn,
  sanitizeSlug,
  getPublicSettings
};
