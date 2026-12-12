'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectImageFile, detectAudioFile } = require('../lib/media.js');
const alipay = require('../lib/alipay.js');

test('media validator accepts valid image magic bytes and rejects HTML/SVG/script payloads', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');
  const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00', 'latin1');

  assert.deepEqual(detectImageFile(png), { ext: '.png', mime: 'image/png' });
  assert.deepEqual(detectImageFile(jpg), { ext: '.jpg', mime: 'image/jpeg' });
  assert.deepEqual(detectImageFile(webp), { ext: '.webp', mime: 'image/webp' });
  assert.deepEqual(detectImageFile(gif), { ext: '.gif', mime: 'image/gif' });

  // Spoofed XSS / SVG / script payloads MUST be rejected
  assert.equal(detectImageFile(Buffer.from('<html><script>alert(1)</script></html>')), null);
  assert.equal(detectImageFile(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')), null);
  assert.equal(detectImageFile(Buffer.from('plain text masquerading as png')), null);
});

test('media validator accepts valid audio magic bytes and rejects scripts/HTML', () => {
  const id3Mp3 = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x10\x00\x00\x00', 'latin1');
  const wav = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1');
  const ogg = Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00', 'latin1');
  const m4a = Buffer.from('\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A ', 'latin1');

  assert.deepEqual(detectAudioFile(id3Mp3), { ext: '.mp3', mime: 'audio/mpeg' });
  assert.deepEqual(detectAudioFile(wav), { ext: '.wav', mime: 'audio/wav' });
  assert.deepEqual(detectAudioFile(ogg), { ext: '.ogg', mime: 'audio/ogg' });
  assert.deepEqual(detectAudioFile(m4a), { ext: '.m4a', mime: 'audio/mp4' });

  assert.equal(detectAudioFile(Buffer.from('<!doctype html><script>alert(1)</script>')), null);
});

test('production Alipay readiness check blocks incomplete public-origin checkout while allowing local dev with warnings', () => {
  const incompleteCfg = {
    mode: 'production',
    notifyUrl: '',
    sellerId: '',
    sellerEmail: ''
  };
  const pubCheck = alipay.getProductionReadiness(
    incompleteCfg,
    'http://localhost:3000/payment/alipay/return',
    'https://birthday.example.com'
  );
  assert.equal(pubCheck.isPublicRequest, true);
  assert.equal(pubCheck.readyForPublic, false);
  assert.equal(pubCheck.issues.length, 3);

  const localCheck = alipay.getProductionReadiness(
    incompleteCfg,
    'http://localhost:3000/payment/alipay/return',
    'http://localhost:3000'
  );
  assert.equal(localCheck.isPublicRequest, false);
  assert.equal(localCheck.readyForPublic, false);
  assert.equal(localCheck.issues.length, 3);

  const completeCfg = {
    mode: 'production',
    notifyUrl: 'https://birthday.example.com/api/alipay/notify',
    sellerId: '2088123456789012',
    sellerEmail: ''
  };
  const readyCheck = alipay.getProductionReadiness(
    completeCfg,
    'https://birthday.example.com/payment/alipay/return',
    'https://birthday.example.com'
  );
  assert.equal(readyCheck.readyForPublic, true);
  assert.equal(readyCheck.issues.length, 0);
});

test('store refuses to overwrite a corrupted db.json file and blocks writes', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');

  // Test in an isolated temporary project copy so real data/db.json is untouched
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-corrupt-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'public', 'shared'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'lib', 'env.js'), path.join(tmpDir, 'lib', 'env.js'));
    fs.copyFileSync(path.join(__dirname, '..', 'lib', 'store.js'), path.join(tmpDir, 'lib', 'store.js'));
    fs.copyFileSync(
      path.join(__dirname, '..', 'public', 'shared', 'default-config.js'),
      path.join(tmpDir, 'public', 'shared', 'default-config.js')
    );
    fs.copyFileSync(
      path.join(__dirname, '..', 'public', 'shared', 'letter-config.js'),
      path.join(tmpDir, 'public', 'shared', 'letter-config.js')
    );
    const corruptRaw = '{"orders": [{"orderId": "KEEP_ME"}], BROKEN_JSON';
    const corruptPath = path.join(tmpDir, 'data', 'db.json');
    fs.writeFileSync(corruptPath, corruptRaw, 'utf8');

    let exitedNonZero = false;
    try {
      execFileSync(process.execPath, ['-e', `
        const store = require('./lib/store.js');
        let threwLoad = false;
        try { store.getDb(); } catch { threwLoad = true; }
        if (!threwLoad) process.exit(2);
        store.saveDb().then(() => process.exit(3), () => process.exit(0));
      `], { cwd: tmpDir, stdio: 'pipe' });
    } catch {
      exitedNonZero = true;
    }
    assert.equal(exitedNonZero, false);
    assert.equal(fs.readFileSync(corruptPath, 'utf8'), corruptRaw, 'corrupted db.json must remain untouched on disk');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('commitDbMutation never exposes uncommitted mutations in memory when disk write fails', async () => {
  const fsp = require('node:fs/promises');
  const store = require('../lib/store.js');
  const beforeCount = store.getDb().orders.length;

  const origWrite = fsp.writeFile;
  fsp.writeFile = async () => { throw new Error('SIMULATED_DISK_FAIL'); };
  let failed = false;
  try {
    await store.commitDbMutation(draft => {
      draft.orders.unshift({ orderId: 'SHOULD_NOT_BE_VISIBLE', status: 'paid' });
    });
  } catch (err) {
    failed = err.message === 'SIMULATED_DISK_FAIL';
  } finally {
    fsp.writeFile = origWrite;
  }

  assert.equal(failed, true);
  assert.equal(store.getDb().orders.length, beforeCount);
  assert.equal(store.getDb().orders.some(o => o.orderId === 'SHOULD_NOT_BE_VISIBLE'), false);
});

test('store automatically invalidates legacy default admin password and wipes old sessions on upgrade', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const store = require('../lib/store.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-upgrade-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'public', 'shared'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'lib', 'env.js'), path.join(tmpDir, 'lib', 'env.js'));
    fs.copyFileSync(path.join(__dirname, '..', 'lib', 'store.js'), path.join(tmpDir, 'lib', 'store.js'));
    fs.copyFileSync(
      path.join(__dirname, '..', 'public', 'shared', 'default-config.js'),
      path.join(tmpDir, 'public', 'shared', 'default-config.js')
    );
    fs.copyFileSync(
      path.join(__dirname, '..', 'public', 'shared', 'letter-config.js'),
      path.join(tmpDir, 'public', 'shared', 'letter-config.js')
    );

    const legacyDb = {
      settings: { adminPasswordHash: store.hashPassword('kudo2026'), price: 29.9 },
      adminSessions: { adm_legacy_session: { createdAt: Date.now(), expiresAt: Date.now() + 999999 } },
      orders: [],
      redeemCodes: [],
      entitlements: {},
      sites: {}
    };
    const dbPath = path.join(tmpDir, 'data', 'db.json');
    fs.writeFileSync(dbPath, JSON.stringify(legacyDb, null, 2), 'utf8');

    execFileSync(process.execPath, ['-e', `
      const s = require('./lib/store.js');
      const d = s.getDb();
      if (d.settings.adminPasswordHash !== '') process.exit(2);
      if (Object.keys(d.adminSessions).length !== 0) process.exit(3);
    `], { cwd: tmpDir, stdio: 'pipe', env: { ...process.env, ADMIN_PASSWORD: '' } });

    const persisted = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.equal(persisted.settings.adminPasswordHash, '');
    assert.deepEqual(persisted.adminSessions, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('media-store rejects path traversal segments and reads bundled fallback wechat QR cleanly', async () => {
  const mediaStore = require('../lib/media-store.js');

  assert.equal(mediaStore.isSafeSegment('..'), false);
  assert.equal(mediaStore.isSafeSegment('../secret.txt'), false);
  assert.equal(mediaStore.isSafeSegment('a/b.jpg'), false);
  assert.equal(mediaStore.isSafeSegment('a\\b.jpg'), false);
  assert.equal(mediaStore.isSafeSegment('valid-file_01.jpg'), true);

  assert.equal(await mediaStore.readPublicUpload('..', 'db.json'), null);
  assert.equal(await mediaStore.readPublicUpload('tk_validfolder', '../db.json'), null);
  assert.equal(await mediaStore.readQrImage('../db.json'), null);

  await assert.rejects(
    () => mediaStore.savePublicUpload('..', 'evil.png', Buffer.from('x'), 'image/png'),
    /Invalid upload path segment/
  );

  const bundledQr = await mediaStore.readQrImage('wechat-qr.jpg');
  assert.ok(bundledQr && Buffer.isBuffer(bundledQr.buffer) && bundledQr.buffer.length > 1000);
});

test('normalizeLetterConfig sanitizes age, tripMap, media URLs, and BGM URLs', () => {
  const { normalizeLetterConfig } = require('../public/shared/letter-config.js');

  const cfg = normalizeLetterConfig({
    age: 999,
    tripMap: 'invalid-map',
    media: {
      cover: { url: '/uploads/tk_abc/photo.jpg', o: 'l' },
      pola: { url: '/uploads/tk_abc/pola.png', o: 'p', eo: [[0.251234, 0.449876], [1.5, 0.2]] },
      g1: { url: 'data:text/html,<script>alert(1)</script>' },
      g2: { url: 'javascript:alert(1)' },
      g3: { url: 'https://evil.example.com/phish.jpg' },
      g4: { url: '/uploads/tk_abc/../secret.jpg' },
      unknownKey: { url: '/uploads/tk_abc/ok.jpg' }
    },
    bgm: {
      mode: 'custom',
      url: 'https://cdn.example.com/music.mp3',
      title: '测试背景音乐',
      volume: 2.5
    }
  });

  assert.equal(cfg.age, 120);
  assert.equal(cfg.tripMap, 'world');
  assert.deepEqual(cfg.media.cover, { url: '/uploads/tk_abc/photo.jpg', o: 'l' });
  assert.deepEqual(cfg.media.pola, { url: '/uploads/tk_abc/pola.png', o: 'p' });
  assert.equal(cfg.media.g1, undefined);
  assert.equal(cfg.media.g2, undefined);
  assert.equal(cfg.media.g3, undefined);
  assert.equal(cfg.media.g4, undefined);
  assert.equal(cfg.media.unknownKey, undefined);
  assert.deepEqual(cfg.bgm, {
    mode: 'custom',
    url: 'https://cdn.example.com/music.mp3',
    title: '测试背景音乐',
    volume: 1
  });

  const withValidEyes = normalizeLetterConfig({
    media: {
      pola: { url: '/uploads/tk_abc/pola2.png', o: 'l', eo: [[0.33333, 0.44444], [0.66666, 0.45555]] }
    },
    bgm: {
      mode: 'custom',
      url: '/uploads/tk_abc/bgm.mp3',
      volume: 0.01
    }
  });
  assert.deepEqual(withValidEyes.media.pola.eo, [[0.3333, 0.4444], [0.6667, 0.4556]]);
  assert.equal(withValidEyes.bgm.url, '/uploads/tk_abc/bgm.mp3');
  assert.equal(withValidEyes.bgm.volume, 0.1);

  const rejectedBgm = normalizeLetterConfig({
    bgm: { mode: 'custom', url: 'javascript:alert(1)' }
  });
  assert.equal(rejectedBgm.bgm.url, '');

  const rejectedDataBgm = normalizeLetterConfig({
    bgm: { mode: 'custom', url: 'data:audio/mp3;base64,AAAA' }
  });
  assert.equal(rejectedDataBgm.bgm.url, '');

  const rejectedTraversalBgm = normalizeLetterConfig({
    bgm: { mode: 'custom', url: '/uploads/tk_abc/../bgm.mp3' }
  });
  assert.equal(rejectedTraversalBgm.bgm.url, '');
});
