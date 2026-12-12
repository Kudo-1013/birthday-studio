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

function createTempServerInstance(envLines = []) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-sec-e2e-'));
  const copyDir = (src, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, entry.name);
      const d = path.join(dest, entry.name);
      if (entry.isDirectory()) copyDir(s, d);
      else fs.copyFileSync(s, d);
    }
  };
  fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
  fs.copyFileSync(path.join(root, 'server.js'), path.join(tmpDir, 'server.js'));
  copyDir(path.join(root, 'lib'), path.join(tmpDir, 'lib'));
  copyDir(path.join(root, 'public'), path.join(tmpDir, 'public'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(tmpDir, 'node_modules'), 'junction');
  if (envLines.length) {
    fs.writeFileSync(path.join(tmpDir, '.env'), envLines.join('\n') + '\n', 'utf8');
  }
  return tmpDir;
}

async function startTempServerInstance(cwd, port, extraEnv = {}) {
  const { spawn } = require('node:child_process');
  const env = { ...process.env, PORT: String(port), ...extraEnv };
  delete env.ADMIN_PASSWORD;
  delete env.ADMIN_SETUP_TOKEN;
  if (extraEnv.ADMIN_PASSWORD !== undefined) env.ADMIN_PASSWORD = extraEnv.ADMIN_PASSWORD;
  const child = spawn(process.execPath, ['server.js'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/admin/status`);
      if (r.ok) return { child, baseUrl };
    } catch {
      // waiting for server
    }
    await new Promise(r => setTimeout(r, 80));
  }
  child.kill();
  throw new Error('Failed to start temp server for security test');
}

test('feedback submission, CSRF origin check, and admin inbox workflow work securely', async () => {
  const fs = require('node:fs');
  const tmpDir = createTempServerInstance(['ADMIN_PASSWORD=SecPass!2026']);
  let srv;
  try {
    srv = await startTempServerInstance(tmpDir, 34211);

    // Cross-origin CSRF attempt MUST be blocked
    const csrfRes = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example'
      },
      body: JSON.stringify({ category: 'bug', message: '跨站伪造测试反馈' })
    });
    assert.equal(csrfRes.status, 403);

    // Too-short feedback MUST be rejected
    const shortRes = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: 'usage', message: '太短' })
    });
    assert.equal(shortRes.status, 400);

    // Valid feedback succeeds
    const okRes = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category: 'payment',
        message: '微信扫码后等待核验时想知道一般多久通过？',
        contact: 'wx_customer_01',
        page: '主页 · 星愿派对'
      })
    });
    assert.equal(okRes.status, 201);
    const created = await okRes.json();
    assert.equal(created.ok, true);
    assert.ok(created.id);

    // Unauthenticated admin mutation MUST fail
    const unauthPatch = await fetch(`${srv.baseUrl}/api/admin/feedback/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'resolved' })
    });
    assert.equal(unauthPatch.status, 401);

    // Login as admin and inspect dashboard
    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'SecPass!2026' })
    }).then(r => r.json());
    assert.equal(login.ok, true);

    const dash1 = await fetch(`${srv.baseUrl}/api/admin/dashboard`, {
      headers: { 'x-admin-token': login.token }
    }).then(r => r.json());
    assert.equal(dash1.metrics.openFeedbackCount, 1);
    assert.equal(dash1.feedbacks.length, 1);
    assert.equal(dash1.feedbacks[0].id, created.id);
    assert.equal(dash1.feedbacks[0].contact, 'wx_customer_01');

    // Mark resolved with admin note
    const patchRes = await fetch(`${srv.baseUrl}/api/admin/feedback/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': login.token },
      body: JSON.stringify({ status: 'resolved', adminNote: '已联系买家说明' })
    });
    assert.equal(patchRes.status, 200);

    const dash2 = await fetch(`${srv.baseUrl}/api/admin/dashboard`, {
      headers: { 'x-admin-token': login.token }
    }).then(r => r.json());
    assert.equal(dash2.metrics.openFeedbackCount, 0);
    assert.equal(dash2.feedbacks[0].status, 'resolved');
    assert.equal(dash2.feedbacks[0].adminNote, '已联系买家说明');

    // Delete feedback
    const delRes = await fetch(`${srv.baseUrl}/api/admin/feedback/${created.id}`, {
      method: 'DELETE',
      headers: { 'x-admin-token': login.token }
    });
    assert.equal(delRes.status, 200);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 120));
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 });
  }
});

test('payment notify webhook and simulate-pay enforce secret, provider, exact amount, and browser ownership', async () => {
  const fs = require('node:fs');
  const tmpDir = createTempServerInstance(['ADMIN_PASSWORD=SecPass!2026']);
  let srv;
  try {
    srv = await startTempServerInstance(tmpDir, 34212);

    // Login as admin and enable sandboxMode + epay autoGateway with webhook secret
    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'SecPass!2026' })
    }).then(r => r.json());
    assert.equal(login.ok, true);

    const setRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': login.token },
      body: JSON.stringify({
        sandboxMode: true,
        autoGateway: { provider: 'epay' }
      })
    });
    assert.equal(setRes.status, 200);
    const setData = await setRes.json();
    const webhookSecret = setData.settings.autoGateway.notifySecret;
    assert.ok(webhookSecret && webhookSecret.length >= 16);

    // Create a pending order and capture owner's cookie
    const createRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat', template: 'party' })
    });
    assert.equal(createRes.status, 201);
    const setCookie = createRes.headers.get('set-cookie') || '';
    const ownerCookie = setCookie.split(';')[0];
    const order = await createRes.json();
    assert.ok(order.orderId && ownerCookie);

    // 1. simulate-pay without owner cookie MUST be blocked (403)
    const unauthSim = await fetch(`${srv.baseUrl}/api/orders/${order.orderId}/simulate-pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    assert.equal(unauthSim.status, 403);

    // 2. Manual webhook provider MUST always be rejected (403)
    const manualWh = await fetch(`${srv.baseUrl}/api/payment/notify/manual`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': webhookSecret },
      body: JSON.stringify({ orderId: order.orderId, total_amount: 29.9 })
    });
    assert.equal(manualWh.status, 403);

    // 3. Wrong webhook secret MUST be rejected (403)
    const badSecretWh = await fetch(`${srv.baseUrl}/api/payment/notify/epay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'wrong-secret' },
      body: JSON.stringify({ orderId: order.orderId, total_amount: 29.9 })
    });
    assert.equal(badSecretWh.status, 403);

    // 4. Tampered payment amount (0.01 instead of 29.9) MUST be rejected (400)
    const badAmountWh = await fetch(`${srv.baseUrl}/api/payment/notify/epay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': webhookSecret },
      body: JSON.stringify({ orderId: order.orderId, total_amount: 0.01 })
    });
    assert.equal(badAmountWh.status, 400);

    // 5. Missing amount MUST also be rejected (400)
    const missingAmountWh = await fetch(`${srv.baseUrl}/api/payment/notify/epay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': webhookSecret },
      body: JSON.stringify({ orderId: order.orderId })
    });
    assert.equal(missingAmountWh.status, 400);

    const forwarded = await fetch(srv.baseUrl + '/api/orders/' + order.orderId + '/simulate-pay', {
      method:'POST', headers: {Cookie:ownerCookie, 'x-forwarded-for':'192.0.2.1'}
    });
    assert.equal(forwarded.status, 403);

    // 6. Legitimate owner can simulate-pay in sandbox mode
    const ownerSim = await fetch(`${srv.baseUrl}/api/orders/${order.orderId}/simulate-pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie }
    });
    assert.equal(ownerSim.status, 200);
    const simData = await ownerSim.json();
    assert.equal(simData.status, 'paid');
    assert.ok(simData.accessToken);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 120));
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 });
  }
});

test('responses include security headers, immutable asset caching, and zero blocking external font imports', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const tmpDir = createTempServerInstance(['ADMIN_PASSWORD=SecPass!2026']);
  let srv;
  try {
    srv = await startTempServerInstance(tmpDir, 34213);

    const homeRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(homeRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(homeRes.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.match(homeRes.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    const privateRes = await fetch(srv.baseUrl + '/api/studio/session');
    assert.match(privateRes.headers.get('cache-control'), /no-store/);
    assert.match(privateRes.headers.get('x-robots-tag'), /noindex/);

    const fontRes = await fetch(`${srv.baseUrl}/assets/fonts/alfa.css`);
    assert.equal(fontRes.status, 200);
    assert.match(fontRes.headers.get('cache-control') || '', /immutable/);
    const fontCss = await fontRes.text();
    assert.doesNotMatch(fontCss, /font-display\s*:\s*swap/i);

    const tokensCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'tokens.css'), 'utf8');
    assert.doesNotMatch(tokensCss, /fonts\.googleapis\.com/i);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 120));
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 });
  }
});

test('scheduled unlock gate, passcode lock, and recipient replies enforce server-side access controls', async () => {
  const fs = require('node:fs');
  const tmpDir = createTempServerInstance(['ADMIN_PASSWORD=SecPass!2026']);
  let srv;
  try {
    srv = await startTempServerInstance(tmpDir, 34214);

    // Login as admin & create a redeem code to enter studio cleanly
    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'SecPass!2026' })
    }).then(r => r.json());
    assert.equal(login.ok, true);

    const codeRes = await fetch(`${srv.baseUrl}/api/admin/codes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': login.token },
      body: JSON.stringify({ count: 1, template: 'party' })
    }).then(r => r.json());
    const redeemCode = codeRes.created[0].code;

    const redeemRes = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: redeemCode })
    });
    assert.equal(redeemRes.status, 200);
    const ownerCookie = (redeemRes.headers.get('set-cookie') || '').split(';')[0];
    const { accessToken } = await redeemRes.json();
    assert.ok(accessToken && ownerCookie);

    const sess = await fetch(`${srv.baseUrl}/api/studio/session`, {
      headers: { 'x-access-token': accessToken, Cookie: ownerCookie }
    }).then(r => r.json());

    const form = new FormData();
    form.append('file', new Blob([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')], {type:'image/png'}), 'note.png');
    const upload = await fetch(srv.baseUrl + '/api/studio/upload?kind=photo', {
      method:'POST', headers: { Cookie: ownerCookie, 'x-access-token': accessToken }, body: form
    }).then(r => r.json());
    assert.match(upload.url, /^\/uploads\/m_[a-f0-9]{30}\//);
    const media = (cookie = '') => fetch(srv.baseUrl + upload.url, {headers: {Cookie: cookie}});
    assert.equal((await media()).status, 404);
    assert.equal((await media(ownerCookie)).status, 200);
    // 1. Publish #1 with future scheduled unlock + passcode enabled
    const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const cfg1 = {
      ...sess.config,
      recipient: '小满',
      sender: '阿哲',
      letterMode: 'image', letterImage: upload.url,
      access: {
        unlockAt: futureIso,
        lockTitle: '零点惊喜倒计时',
        lockHint: '到点再拆开哦',
        passcodeEnabled: true,
        passcode: '0520',
        passcodeHint: '我们的纪念日',
        replyEnabled: true,
        replyPrompt: '想对我说些什么？'
      }
    };
    const pub1 = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-access-token': accessToken,
        Cookie: ownerCookie
      },
      body: JSON.stringify({ slug: 'gate-test-1', config: cfg1, baseDraftVersion: sess.draftVersion })
    });
    assert.equal(pub1.status, 200);
    const pub1Data = await pub1.json();

    // Public GET must be locked as 'scheduled', never leak config or passcode, and send no-store
    const siteLocked1 = await fetch(`${srv.baseUrl}/api/sites/gate-test-1`);
    assert.equal(siteLocked1.status, 200);
    assert.match(siteLocked1.headers.get('cache-control') || '', /no-store/);
    const body1 = await siteLocked1.json();
    assert.equal(body1.locked, true);
    assert.equal(body1.lockType, 'scheduled');
    assert.equal(body1.config, undefined);
    assert.equal(body1.qrDataUrl, undefined);
    assert.equal(body1.publishedUrl, undefined);
    assert.equal(JSON.stringify(body1).includes('0520'), false);

    // Trying to unlock or reply before unlockAt MUST be rejected (403)
    const earlyUnlock = await fetch(`${srv.baseUrl}/api/sites/gate-test-1/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: '0520' })
    });
    assert.equal(earlyUnlock.status, 403);
    assert.equal((await media()).status, 404);

    const earlyReply = await fetch(`${srv.baseUrl}/api/sites/gate-test-1/replies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ author: '小满', message: '提前偷偷留言' })
    });
    assert.equal(earlyReply.status, 403);

    // 2. Publish #2: clear unlockAt so only passcode lock is active
    const cfg2 = {
      ...cfg1,
      access: {
        ...cfg1.access,
        unlockAt: ''
      }
    };
    const pub2 = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-access-token': accessToken,
        Cookie: ownerCookie
      },
      body: JSON.stringify({ slug: 'gate-test-1', config: cfg2, baseDraftVersion: pub1Data.draftVersion })
    });
    assert.equal(pub2.status, 200);

    // Public GET must be locked as 'passcode', never leak config or passcode
    const siteLocked2 = await fetch(`${srv.baseUrl}/api/sites/gate-test-1`);
    const body2 = await siteLocked2.json();
    assert.equal(body2.locked, true);
    assert.equal(body2.lockType, 'passcode');
    assert.equal(body2.passcodeHint, '我们的纪念日');
    assert.equal(body2.config, undefined);
    assert.equal(JSON.stringify(body2).includes('0520'), false);

    // Wrong passcode rejected (403)
    const badPass = await fetch(`${srv.baseUrl}/api/sites/gate-test-1/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: '9999' })
    });
    assert.equal(badPass.status, 403);

    // Reply without valid unlock token rejected (403)
    const unauthReply = await fetch(`${srv.baseUrl}/api/sites/gate-test-1/replies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ author: '小满', message: '没有口令想留言' })
    });
    assert.equal(unauthReply.status, 403);

    // Correct passcode unlocks site, strips passcode from returned config, and issues unlockToken
    const okUnlock = await fetch(`${srv.baseUrl}/api/sites/gate-test-1/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: '0520' })
    });
    assert.equal(okUnlock.status, 200);
    assert.equal((await media()).status, 404);
    const grant = okUnlock.headers.get('set-cookie').split(';')[0];
    assert.equal((await media(grant + 'x')).status, 404);
    const granted = await media(grant);
    assert.equal(granted.status, 200);
    assert.match(granted.headers.get('cache-control'), /no-store/);
    const unlockedData = await okUnlock.json();
    assert.equal(unlockedData.locked, false);
    assert.ok(unlockedData.unlockToken);
    assert.equal(unlockedData.publishedUrl, srv.baseUrl + '/p/gate-test-1');
    assert.ok(unlockedData.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.equal(unlockedData.config.recipient, '小满');
    assert.equal(unlockedData.config.access.passcode, undefined);
    assert.equal(JSON.stringify(unlockedData).includes('0520'), false);

    // Reply with valid x-site-unlock succeeds (201)
    const okReply = await fetch(`${srv.baseUrl}/api/sites/gate-test-1/replies`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-site-unlock': unlockedData.unlockToken
      },
      body: JSON.stringify({ author: '小满', message: '太感动了，这是我收到过最特别的生日礼物！' })
    });
    assert.equal(okReply.status, 201);
    const replyData = await okReply.json();
    assert.equal(replyData.ok, true);
    assert.ok(replyData.reply && replyData.reply.id);

    // Sender sees reply in /api/studio/session (even after 2 publishes locked) and /api/studio/replies
    const lockedSess = await fetch(`${srv.baseUrl}/api/studio/session`, {
      headers: { 'x-access-token': accessToken, Cookie: ownerCookie }
    }).then(r => r.json());
    assert.equal(lockedSess.publishLocked, true);
    assert.equal(lockedSess.replies.length, 1);
    assert.equal(lockedSess.replies[0].author, '小满');

    const repliesRes = await fetch(`${srv.baseUrl}/api/studio/replies`, {
      headers: { 'x-access-token': accessToken, Cookie: ownerCookie }
    }).then(r => r.json());
    assert.equal(repliesRes.replies.length, 1);

    // Sender can delete reply
    const delReply = await fetch(`${srv.baseUrl}/api/studio/replies/${replyData.reply.id}`, {
      method: 'DELETE',
      headers: { 'x-access-token': accessToken, Cookie: ownerCookie }
    });
    assert.equal(delReply.status, 200);

    const afterDel = await fetch(`${srv.baseUrl}/api/studio/replies`, {
      headers: { 'x-access-token': accessToken, Cookie: ownerCookie }
    }).then(r => r.json());
    assert.equal(afterDel.replies.length, 0);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 120));
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 });
  }
});

test('self-service order recovery validates paid state, enforces CSRF and requires the original browser without taking over drafts', async () => {
  const fs = require('node:fs');
  const tmpDir = createTempServerInstance(['ADMIN_PASSWORD=SecPass!2026']);
  let srv;
  try {
    srv = await startTempServerInstance(tmpDir, 34215);

    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'SecPass!2026' })
    }).then(r => r.json());
    assert.equal(login.ok, true);

    // Cross-origin CSRF attempt MUST be blocked (403)
    const csrfRes = await fetch(`${srv.baseUrl}/api/orders/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ query: 'ORD12345' })
    });
    assert.equal(csrfRes.status, 403);

    // Create a pending order
    const createRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat', template: 'letter' })
    });
    assert.equal(createRes.status, 201);
    const order = await createRes.json();

    const ownerCookie = createRes.headers.get('set-cookie').split(';')[0];
    // Pending order cannot be recovered yet (409)
    const pendingRecover = await fetch(`${srv.baseUrl}/api/orders/recover`, {
      method: 'POST',
      headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: order.payCode })
    });
    assert.equal(pendingRecover.status, 409);

    // Admin approves the order
    const approveRes = await fetch(`${srv.baseUrl}/api/admin/orders/${order.orderId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': login.token },
      body: JSON.stringify({})
    });
    assert.equal(approveRes.status, 200);

    async function recover(query, cookie = '') {
      return fetch(srv.baseUrl + '/api/orders/recover', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ query })
      });
    }
    for (const query of [order.payCode, order.orderId]) {
      const denied = await recover(query);
      assert.equal(denied.status, 404);
      assert.equal((await denied.json()).accessToken, undefined);
    }
    const recoverRes = await recover(order.payCode, ownerCookie);
    assert.equal(recoverRes.status, 200);
    const recData = await recoverRes.json();
    assert.equal(recData.ok, true);
    assert.equal(recData.template, 'letter');
    assert.ok(recData.accessToken && ownerCookie);

    // Recovered token + original browser cookie immediately works on /api/studio/session
    const sessRes = await fetch(`${srv.baseUrl}/api/studio/session`, {
      headers: { 'x-access-token': recData.accessToken, Cookie: ownerCookie }
    });
    assert.equal(sessRes.status, 200);
    const sessData = await sessRes.json();
    assert.equal(sessData.template, 'letter');

    const takeover = await fetch(srv.baseUrl + '/api/redeem', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({code: sessData.recoveryCode})
    });
    assert.equal(takeover.status, 200);
    assert.equal((await recover(order.orderId, ownerCookie)).status, 403);
    // Unknown query returns 404
    const notFoundRes = await fetch(`${srv.baseUrl}/api/orders/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'DOES-NOT-EXIST-9999' })
    });
    assert.equal(notFoundRes.status, 404);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 120));
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 });
  }
});



test('Party defaults to Only One, preserves explicit legacy and custom music', () => {
  const {normalizePartyConfig: normalize} = require('../public/shared/default-config');
  assert.equal(normalize({}).musicSrc, '/bgm-only-one.mp3');
  assert.equal(normalize({musicMode:'chime'}).musicSrc, '');
  assert.equal(normalize({musicMode:'only-one',musicSrc:'/fake.mp3'}).musicSrc, '/bgm-only-one.mp3');
  const src = 'https://example.com/custom.mp3';
  assert.equal(normalize({musicSrc:src}).musicSrc, src);
  assert.equal(normalize({musicMode:'custom',musicSrc:src}).musicSrc, src);
});
