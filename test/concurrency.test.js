'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirSync(s, d);
    else fs.copyFileSync(s, d);
  }
}

function createIsolatedInstance(envLines = []) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-e2e-'));
  fs.mkdirSync(path.join(tmpDir, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
  fs.copyFileSync(path.join(PROJECT_ROOT, 'server.js'), path.join(tmpDir, 'server.js'));
  copyDirSync(path.join(PROJECT_ROOT, 'lib'), path.join(tmpDir, 'lib'));
  copyDirSync(path.join(PROJECT_ROOT, 'public'), path.join(tmpDir, 'public'));
  // Link node_modules via junction/symlink for fast startup
  fs.symlinkSync(path.join(PROJECT_ROOT, 'node_modules'), path.join(tmpDir, 'node_modules'), 'junction');
  if (envLines.length) {
    fs.writeFileSync(path.join(tmpDir, '.env'), envLines.join('\n') + '\n', 'utf8');
  }
  return tmpDir;
}

async function startTempServer(cwd, port, extraEnv = {}) {
  const env = { ...process.env, PORT: String(port), ...extraEnv };
  delete env.ADMIN_PASSWORD;
  delete env.ADMIN_SETUP_TOKEN;
  if (extraEnv.ADMIN_PASSWORD !== undefined) env.ADMIN_PASSWORD = extraEnv.ADMIN_PASSWORD;
  if (extraEnv.ADMIN_SETUP_TOKEN !== undefined) env.ADMIN_SETUP_TOKEN = extraEnv.ADMIN_SETUP_TOKEN;

  const child = spawn(process.execPath, ['server.js'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', d => { stdout += d.toString(); });
  child.stderr.on('data', d => { stderr += d.toString(); });

  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/admin/status`);
      if (r.ok) return { child, baseUrl, getOutput: () => ({ stdout, stderr }) };
    } catch {
      // waiting for listen
    }
    await new Promise(r => setTimeout(r, 80));
  }
  child.kill();
  throw new Error(`Temp server failed to start:\nSTDOUT: ${stdout}\nSTDERR: ${stderr}`);
}

test('view counter and concurrent publish NEVER overwrite each other on disk', async () => {
  const tmpDir = createIsolatedInstance(['ADMIN_PASSWORD=StrongPass!2026']);
  const port = 34111;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);
    // 1. Login admin, generate 2 redeem codes
    const loginRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    assert.equal(loginRes.ok, true);
    const adminToken = loginRes.token;

    const codesRes = await fetch(`${srv.baseUrl}/api/admin/codes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ count: 2, note: 'race-test' })
    }).then(r => r.json());
    const [c1, c2] = codesRes.created.map(c => c.code);

    // 2. Redeem & publish site #1
    const r1 = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: c1 })
    });
    const cookie1 = (r1.headers.get('set-cookie') || '').split(';')[0];
    const d1 = await r1.json();

    const pub1 = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-token': d1.accessToken, Cookie: cookie1 },
      body: JSON.stringify({ slug: 'site-one' })
    });
    assert.equal(pub1.status, 200);

    // 3. Redeem #2 and run publish #2 CONCURRENTLY with 8 rapid hits to /api/sites/site-one!
    const r2 = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: c2 })
    });
    const cookie2 = (r2.headers.get('set-cookie') || '').split(';')[0];
    const d2 = await r2.json();

    const [pub2Res] = await Promise.all([
      fetch(`${srv.baseUrl}/api/studio/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-access-token': d2.accessToken, Cookie: cookie2 },
        body: JSON.stringify({ slug: 'site-two' })
      }),
      ...Array.from({ length: 8 }, () => fetch(`${srv.baseUrl}/api/sites/site-one`))
    ]);
    assert.equal(pub2Res.status, 200);

    // Wait for all 8 async background view-count commits to finish flushing to disk
    let persisted = null;
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 60));
      try {
        persisted = JSON.parse(fs.readFileSync(path.join(tmpDir, 'data', 'db.json'), 'utf8'));
        if (persisted.sites['site-one'] && persisted.sites['site-one'].views === 8) break;
      } catch {
        // retry if atomic rename in flight
      }
    }

    // Verify ON DISK in data/db.json that site-two was NOT overwritten by view counts!
    assert.ok(persisted && persisted.sites['site-one'], 'site-one must exist on disk');
    assert.ok(persisted.sites['site-two'], 'site-two MUST survive concurrent view counts on disk');
    assert.equal(persisted.sites['site-one'].views, 8);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('first-run setup requires one-time setup token and is safe under concurrent calls', async () => {
  const tmpDir = createIsolatedInstance(['ADMIN_SETUP_TOKEN=setup_test_token_12345']);
  const port = 34112;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);

    // 1. Anonymous visitor without setup token MUST get 403
    const hijack = await fetch(`${srv.baseUrl}/api/admin/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'AttackerPassword!1' })
    });
    assert.equal(hijack.status, 403);

    // 2. Two concurrent setup requests with valid token -> exactly ONE 200 and ONE 409
    const [a, b] = await Promise.all([
      fetch(`${srv.baseUrl}/api/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setupToken: 'setup_test_token_12345', password: 'OwnerPassword!A1' })
      }),
      fetch(`${srv.baseUrl}/api/admin/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setupToken: 'setup_test_token_12345', password: 'OwnerPassword!B2' })
      })
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409]);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WeChat submit-proof cannot downgrade already-approved order & out-of-order draft saves are rejected', async () => {
  const tmpDir = createIsolatedInstance(['ADMIN_PASSWORD=StrongPass!2026']);
  const port = 34113;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);
    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    const adminToken = login.token;

    // 1. Create WeChat order
    const ordRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat' })
    });
    const cookie = (ordRes.headers.get('set-cookie') || '').split(';')[0];
    const order = await ordRes.json();

    // 2. Race admin approve against buyer submit-proof
    const fd = new FormData();
    fd.append('channel', 'wechat');
    fd.append('buyerNote', 'late proof');
    const [approveRes, proofRes] = await Promise.all([
      fetch(`${srv.baseUrl}/api/admin/orders/${order.orderId}/approve`, {
        method: 'POST',
        headers: { 'x-admin-token': adminToken }
      }),
      fetch(`${srv.baseUrl}/api/orders/${order.orderId}/submit-proof`, {
        method: 'POST',
        headers: { Cookie: cookie },
        body: fd
      })
    ]);
    assert.equal(approveRes.status, 200);
    assert.equal(proofRes.status, 200);
    const approveData = await approveRes.json();

    // Order MUST remain paid with the exact same accessToken
    const finalOrder = await fetch(`${srv.baseUrl}/api/orders/${order.orderId}`, {
      headers: { Cookie: cookie }
    }).then(r => r.json());
    assert.equal(finalOrder.status, 'paid');
    assert.equal(finalOrder.accessToken, approveData.accessToken);

    // Calling approve a 2nd time MUST NOT mint a 2nd entitlement
    const approve2 = await fetch(`${srv.baseUrl}/api/admin/orders/${order.orderId}/approve`, {
      method: 'POST',
      headers: { 'x-admin-token': adminToken }
    }).then(r => r.json());
    assert.equal(approve2.accessToken, approveData.accessToken);

    // 3. Out-of-order draft saves: version 2 arrives BEFORE version 1
    const v2 = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-access-token': approveData.accessToken, Cookie: cookie },
      body: JSON.stringify({ clientVersion: 2, config: { welcomeTitle: 'New Title V2' } })
    });
    assert.equal(v2.status, 200);

    const v1Late = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-access-token': approveData.accessToken, Cookie: cookie },
      body: JSON.stringify({ clientVersion: 1, config: { welcomeTitle: 'Stale Title V1' } })
    });
    assert.equal(v1Late.status, 409);
    const staleBody = await v1Late.json();
    assert.equal(staleBody.code, 'STALE_DRAFT');

    const sess = await fetch(`${srv.baseUrl}/api/studio/session`, {
      headers: { 'x-access-token': approveData.accessToken, Cookie: cookie }
    }).then(r => r.json());
    assert.equal(sess.config.welcomeTitle, 'New Title V2');
    assert.equal(sess.draftVersion, 2);

    // 4. Partial refund keeps entitlement recoverable on /api/orders/:id; full refund revokes it
    const dbPath = path.join(tmpDir, 'data', 'db.json');
    const diskDb = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    const ordEntry = diskDb.orders.find(o => o.orderId === order.orderId);
    ordEntry.status = 'partial_refunded';
    fs.writeFileSync(dbPath, JSON.stringify(diskDb, null, 2), 'utf8');
    // Restart temp server to load partial_refunded state cleanly
    srv.child.kill();
    await new Promise(r => setTimeout(r, 120));
    srv = await startTempServer(tmpDir, port);

    const partialCheck = await fetch(`${srv.baseUrl}/api/orders/${order.orderId}`, {
      headers: { Cookie: cookie }
    }).then(r => r.json());
    assert.equal(partialCheck.status, 'partial_refunded');
    assert.equal(partialCheck.entitlementActive, true);
    assert.equal(partialCheck.accessToken, approveData.accessToken);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parallel Alipay page-pay retries for same browser coalesce into ONE single order', async () => {
  const mockGw = await startMockAlipayGateway(async method => {
    if (method === 'alipay.trade.query' || method === 'alipay.trade.close') {
      return { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST', sub_msg: '交易不存在' };
    }
    return { code: '10000', msg: 'Success' };
  });

  const tmpDir = createIsolatedInstance([
    'ALIPAY_ENV=production',
    'ALIPAY_APP_ID=2021999900000001',
    `ALIPAY_PRIVATE_KEY=${mockGw.appPrivateKeyRaw}`,
    `ALIPAY_PUBLIC_KEY=${mockGw.alipayPublicKeyRaw}`,
    `ALIPAY_GATEWAY=${mockGw.gatewayUrl}`,
    'ADMIN_PASSWORD=StrongPass!2026'
  ]);
  const port = 34114;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);

    // Establish browser cookie first via an initial checkout
    const initRes = await fetch(`${srv.baseUrl}/api/alipay/page-pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ checkoutKey: 'chk_init_1' })
    });
    assert.equal(initRes.status, 201);
    const cookie = (initRes.headers.get('set-cookie') || '').split(';')[0];
    const initOrder = await initRes.json();

    // Send 2 PARALLEL requests retrying the SAME previousOrderId with the SAME checkoutKey
    const [p1, p2] = await Promise.all([
      fetch(`${srv.baseUrl}/api/alipay/page-pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ previousOrderId: initOrder.orderId, checkoutKey: 'chk_retry_1' })
      }),
      fetch(`${srv.baseUrl}/api/alipay/page-pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ previousOrderId: initOrder.orderId, checkoutKey: 'chk_retry_1' })
      })
    ]);
    const b1 = await p1.json();
    const b2 = await p2.json();
    assert.equal(b1.ok, true);
    assert.equal(b2.ok, true);
    assert.equal(b1.orderId, b2.orderId, 'parallel retries MUST share the exact same orderId');

    // A 3rd sequential retry with the SAME stale previousOrderId must STILL reuse b1.orderId!
    const p3 = await fetch(`${srv.baseUrl}/api/alipay/page-pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ previousOrderId: initOrder.orderId })
    });
    const b3 = await p3.json();
    assert.equal(b3.ok, true);
    assert.equal(b3.orderId, b1.orderId, 'sequential retry of replaced order MUST reuse replacement orderId');
  } finally {
    if (srv) srv.child.kill();
    await mockGw.close();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Helper: start a real RSA2-signed mock Alipay OpenAPI gateway so alipay-sdk validateSign: true passes authentically
async function startMockAlipayGateway(handler) {
  const appKeys = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const gatewayKeys = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const stripPem = pem => pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk.toString('utf8');
    const url = new URL(req.url, 'http://127.0.0.1');
    const params = Object.fromEntries(url.searchParams.entries());
    if (body) {
      for (const [k, v] of new URLSearchParams(body).entries()) params[k] = v;
    }
    const method = params.method || '';
    const biz = params.biz_content ? JSON.parse(params.biz_content) : {};
    const responseKey = `${method.replace(/\./g, '_')}_response`;
    const payload = await handler(method, biz, params);
    const payloadJson = JSON.stringify(payload);
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(payloadJson, 'utf8');
    const sign = signer.sign(gatewayKeys.privateKey, 'base64');
    const envelope = `{"${responseKey}":${payloadJson},"sign":"${sign}"}`;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(envelope);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    server,
    gatewayUrl: `http://127.0.0.1:${addr.port}/gateway.do`,
    appPrivateKeyRaw: stripPem(appKeys.privateKey),
    alipayPublicKeyRaw: stripPem(gatewayKeys.publicKey),
    gatewayPrivateKeyPem: gatewayKeys.privateKey,
    signNotify(params) {
      const sorted = Object.keys(params)
        .filter(k => k !== 'sign' && k !== 'sign_type' && params[k] !== undefined && params[k] !== null && params[k] !== '')
        .sort()
        .map(k => `${k}=${params[k]}`)
        .join('&');
      const signer = crypto.createSign('RSA-SHA256');
      signer.update(sorted, 'utf8');
      return {
        ...params,
        sign_type: 'RSA2',
        sign: signer.sign(gatewayKeys.privateKey, 'base64')
      };
    },
    close: () => new Promise(resolve => server.close(resolve))
  };
}

test('concurrent refund retry (fund_change=N) NEVER downgrades confirmed REFUND_SUCCESS or refundedAmount', async () => {
  let refundQueryCompleted = false;
  const mockGw = await startMockAlipayGateway(async (method, biz) => {
    if (method === 'alipay.trade.refund') {
      // Delay retry so refund-query confirms REFUND_SUCCESS first, then return fund_change: 'N'
      await new Promise(r => setTimeout(r, 180));
      return {
        code: '10000',
        msg: 'Success',
        out_trade_no: biz.out_trade_no,
        trade_no: '2026041622001400001',
        refund_fee: biz.refund_amount,
        fund_change: 'N'
      };
    }
    if (method === 'alipay.trade.fastpay.refund.query') {
      refundQueryCompleted = true;
      return {
        code: '10000',
        msg: 'Success',
        out_trade_no: biz.out_trade_no,
        trade_no: '2026041622001400001',
        out_request_no: biz.out_request_no,
        refund_status: 'REFUND_SUCCESS',
        refund_amount: '5.00',
        total_amount: '29.90'
      };
    }
    return { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.INVALID_PARAMETER' };
  });

  const tmpDir = createIsolatedInstance([
    'ADMIN_PASSWORD=StrongPass!2026',
    'ALIPAY_ENV=production',
    'ALIPAY_APP_ID=2021999900001111',
    `ALIPAY_PRIVATE_KEY=${mockGw.appPrivateKeyRaw}`,
    `ALIPAY_PUBLIC_KEY=${mockGw.alipayPublicKeyRaw}`,
    `ALIPAY_GATEWAY=${mockGw.gatewayUrl}`
  ]);
  const port = 34115;
  let srv;
  try {
    // Seed a paid Alipay order with an in-doubt PENDING_QUERY ¥5.00 partial refund
    const seededDb = {
      settings: { price: 29.9, currency: '¥', adminPasswordHash: '' },
      adminSessions: {},
      orders: [{
        orderId: 'ORD_RF_RACE_001',
        payCode: '8888',
        channel: 'alipay-webpay',
        alipayMode: 'production',
        alipayTradeNo: '2026041622001400001',
        alipayTradeStatus: 'TRADE_SUCCESS',
        alipayEvents: [],
        refunds: [{
          outRequestNo: 'RF_RACE_REQ_01',
          amount: '5.00',
          reason: '部分退款测试',
          status: 'PENDING_QUERY',
          fundChange: 'N',
          tradeNo: '2026041622001400001',
          requestedAt: new Date().toISOString(),
          confirmedAt: null,
          lastQueriedAt: null
        }],
        amount: 29.9,
        currency: '¥',
        creatorBrowserId: 'br_111111111111111111111111',
        status: 'paid',
        accessToken: 'tk_aaaaaaaaaaaaaaaaaaaa',
        createdAt: new Date().toISOString(),
        paidAt: new Date().toISOString()
      }],
      redeemCodes: [],
      entitlements: {
        tk_aaaaaaaaaaaaaaaaaaaa: {
          accessToken: 'tk_aaaaaaaaaaaaaaaaaaaa',
          orderId: 'ORD_RF_RACE_001',
          channel: 'alipay-webpay',
          amount: 29.9,
          browserId: 'br_111111111111111111111111',
          published: false,
          revoked: false,
          draftVersion: 0,
          createdAt: new Date().toISOString()
        }
      },
      sites: {},
      retiredSlugs: {},
      alipayNotifyEvents: {}
    };
    fs.writeFileSync(path.join(tmpDir, 'data', 'db.json'), JSON.stringify(seededDb, null, 2), 'utf8');

    srv = await startTempServer(tmpDir, port);
    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    const adminToken = login.token;

    // Fire refund retry (slow, returns fund_change=N) concurrently with refund-query (fast, confirms REFUND_SUCCESS)
    const retryPromise = fetch(`${srv.baseUrl}/api/admin/alipay/orders/ORD_RF_RACE_001/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ refundAmount: '5.00', outRequestNo: 'RF_RACE_REQ_01' })
    });
    await new Promise(r => setTimeout(r, 40));
    const queryRes = await fetch(
      `${srv.baseUrl}/api/admin/alipay/orders/ORD_RF_RACE_001/refund-query?out_request_no=RF_RACE_REQ_01`,
      { headers: { 'x-admin-token': adminToken } }
    );
    assert.equal(queryRes.status, 200);
    const queryBody = await queryRes.json();
    assert.equal(queryBody.refunded, true);
    assert.equal(queryBody.orderStatus, 'partial_refunded');

    const retryRes = await retryPromise;
    assert.equal(retryRes.status, 200);
    const retryBody = await retryRes.json();
    assert.equal(refundQueryCompleted, true);
    assert.equal(retryBody.refund.status, 'REFUND_SUCCESS', 'late fund_change=N retry MUST NOT revert REFUND_SUCCESS');
    assert.equal(retryBody.orderStatus, 'partial_refunded');

    // Verify persisted DB keeps REFUND_SUCCESS and ¥5.00 refundedAmount
    const persisted = JSON.parse(fs.readFileSync(path.join(tmpDir, 'data', 'db.json'), 'utf8'));
    const ord = persisted.orders.find(o => o.orderId === 'ORD_RF_RACE_001');
    assert.equal(ord.status, 'partial_refunded');
    assert.equal(ord.refundedAmount, '5.00');
    assert.equal(ord.refunds[0].status, 'REFUND_SUCCESS');
  } finally {
    if (srv) srv.child.kill();
    await mockGw.close();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('external full refund on Alipay Portal (TRADE_CLOSED on paid order) reconciles refund & revokes unpublished entitlement', async () => {
  let refundQueryCalled = false;
  const mockGw = await startMockAlipayGateway(async (method, biz) => {
    if (method === 'alipay.trade.query') {
      return {
        code: '10000',
        msg: 'Success',
        out_trade_no: biz.out_trade_no || 'ORD_EXT_REFUND_001',
        trade_no: '2026041622001400099',
        trade_status: 'TRADE_CLOSED',
        total_amount: '29.90'
      };
    }
    if (method === 'alipay.trade.fastpay.refund.query') {
      refundQueryCalled = true;
      return {
        code: '10000',
        msg: 'Success',
        out_trade_no: biz.out_trade_no || 'ORD_EXT_REFUND_001',
        trade_no: '2026041622001400099',
        out_request_no: biz.out_request_no,
        refund_status: 'REFUND_SUCCESS',
        refund_amount: '29.90',
        total_amount: '29.90'
      };
    }
    return { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' };
  });

  const tmpDir = createIsolatedInstance([
    'ADMIN_PASSWORD=StrongPass!2026',
    'ALIPAY_ENV=production',
    'ALIPAY_APP_ID=2021999900002222',
    `ALIPAY_PRIVATE_KEY=${mockGw.appPrivateKeyRaw}`,
    `ALIPAY_PUBLIC_KEY=${mockGw.alipayPublicKeyRaw}`,
    `ALIPAY_GATEWAY=${mockGw.gatewayUrl}`
  ]);
  const port = 34116;
  let srv;
  try {
    const browserId = 'br_222222222222222222222222';
    const token = 'tk_bbbbbbbbbbbbbbbbbbbb';
    const seededDb = {
      settings: { price: 29.9, currency: '¥', adminPasswordHash: '' },
      adminSessions: {},
      orders: [{
        orderId: 'ORD_EXT_REFUND_001',
        payCode: '9999',
        channel: 'alipay-webpay',
        alipayMode: 'production',
        alipayTradeNo: '2026041622001400099',
        alipayTradeStatus: 'TRADE_SUCCESS',
        alipayEvents: [],
        refunds: [],
        amount: 29.9,
        currency: '¥',
        creatorBrowserId: browserId,
        status: 'paid',
        accessToken: token,
        createdAt: new Date().toISOString(),
        paidAt: new Date().toISOString()
      }],
      redeemCodes: [],
      entitlements: {
        [token]: {
          accessToken: token,
          orderId: 'ORD_EXT_REFUND_001',
          channel: 'alipay-webpay',
          amount: 29.9,
          browserId,
          published: false,
          revoked: false,
          draftVersion: 0,
          createdAt: new Date().toISOString()
        }
      },
      sites: {},
      retiredSlugs: {},
      alipayNotifyEvents: {}
    };
    fs.writeFileSync(path.join(tmpDir, 'data', 'db.json'), JSON.stringify(seededDb, null, 2), 'utf8');

    srv = await startTempServer(tmpDir, port);
    const cookie = `bd_device_id=${browserId}`;

    // Local order query hits mock Alipay gateway returning TRADE_CLOSED for the previously paid trade
    const qRes = await fetch(`${srv.baseUrl}/api/alipay/orders/ORD_EXT_REFUND_001/query`, {
      headers: { Cookie: cookie }
    });
    assert.equal(qRes.status, 200);
    const qBody = await qRes.json();
    assert.equal(refundQueryCalled, true, 'must trigger refund query reconciliation');
    assert.equal(qBody.status, 'refunded');
    assert.equal(qBody.businessState, 'REFUNDED');
    assert.equal(qBody.entitlementActive, false);
    assert.equal(qBody.accessToken, undefined, 'must NOT return revoked accessToken');

    // Attempting to publish with the previously issued token MUST now fail with 403 ENTITLEMENT_REVOKED
    const pubRes = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-token': token, Cookie: cookie },
      body: JSON.stringify({ slug: 'should-not-publish', baseDraftVersion: 0 })
    });
    assert.equal(pubRes.status, 403);
    const pubBody = await pubRes.json();
    assert.equal(pubBody.code, 'ENTITLEMENT_REVOKED');
  } finally {
    if (srv) srv.child.kill();
    await mockGw.close();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stale tab conflict rejects both multi-edit draft overwrite and stale publish while preserving 1-time publish', async () => {
  const tmpDir = createIsolatedInstance(['ADMIN_PASSWORD=StrongPass!2026']);
  const port = 34117;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);
    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    const code = (await fetch(`${srv.baseUrl}/api/admin/codes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': login.token },
      body: JSON.stringify({ count: 1 })
    }).then(r => r.json())).created[0].code;

    const r = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    const { accessToken } = await r.json();

    // Tab A and Tab B both opened at draftVersion 0; Tab A saves v1
    const tabASave = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-access-token': accessToken, Cookie: cookie },
      body: JSON.stringify({ tabId: 'tab_A', baseDraftVersion: 0, clientVersion: 1, config: { welcomeTitle: 'Tab A Fresh' } })
    });
    assert.equal(tabASave.status, 200);

    // Tab B (different tab, still based on v0) makes several edits (clientVersion: 5) -> MUST get 409 STALE_DRAFT
    const tabBSave = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-access-token': accessToken, Cookie: cookie },
      body: JSON.stringify({ tabId: 'tab_B', baseDraftVersion: 0, clientVersion: 5, config: { welcomeTitle: 'Tab B Stale' } })
    });
    assert.equal(tabBSave.status, 409);
    const tabBErr = await tabBSave.json();
    assert.equal(tabBErr.code, 'STALE_DRAFT');
    assert.equal(tabBErr.draftVersion, 1);

    // Tab B attempts to publish using stale baseDraftVersion 0 -> MUST be blocked with 409 STALE_DRAFT
    const tabBPub = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-token': accessToken, Cookie: cookie },
      body: JSON.stringify({ slug: 'stale-attempt', baseDraftVersion: 0, config: { welcomeTitle: 'Tab B Stale' } })
    });
    assert.equal(tabBPub.status, 409);
    const tabBPubErr = await tabBPub.json();
    assert.equal(tabBPubErr.code, 'STALE_DRAFT');
    assert.equal(tabBPubErr.draftVersion, 1);

    // Verify 1-time publish opportunity was NOT consumed and Tab A can still publish cleanly
    const tabAPub = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-token': accessToken, Cookie: cookie },
      body: JSON.stringify({ slug: 'fresh-tab-a', baseDraftVersion: 1, config: { welcomeTitle: 'Tab A Fresh' } })
    });
    assert.equal(tabAPub.status, 200);
    const siteRes = await fetch(`${srv.baseUrl}/api/sites/fresh-tab-a`).then(res => res.json());
    assert.equal(siteRes.config.welcomeTitle, 'Tab A Fresh');
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('untrusted X-Forwarded-* headers cannot bypass login rate limit or spoof canonical origin; PUBLIC_BASE_URL is authoritative', async () => {
  const tmpDir = createIsolatedInstance([
    'ADMIN_PASSWORD=StrongPass!2026',
    'TRUST_PROXY=false',
    'PUBLIC_BASE_URL=https://birthday.example.com'
  ]);
  const port = 34118;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);

    // 1. Send 8 failed admin logins with rotating forged X-Forwarded-For headers -> 9th MUST be rate-limited (429)
    for (let i = 1; i <= 8; i++) {
      const failRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `203.0.113.${i}`
        },
        body: JSON.stringify({ password: 'WrongPassword123' })
      });
      assert.equal(failRes.status, 401);
    }
    const ninthRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.99'
      },
      body: JSON.stringify({ password: 'WrongPassword123' })
    });
    assert.equal(ninthRes.status, 429, 'spoofed X-Forwarded-For MUST NOT bypass admin login rate limit');

    // 2. Verify canonical PUBLIC_BASE_URL overrides forged X-Forwarded-Host / X-Forwarded-Proto on published share links
    const dbPath = path.join(tmpDir, 'data', 'db.json');
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    db.entitlements.tk_cccccccccccccccccccc = {
      accessToken: 'tk_cccccccccccccccccccc',
      orderId: 'ORD_ORIGIN_1',
      channel: 'redeem',
      amount: 29.9,
      browserId: 'br_333333333333333333333333',
      published: false,
      revoked: false,
      draftVersion: 0,
      createdAt: new Date().toISOString()
    };
    fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');
    srv.child.kill();
    await new Promise(r => setTimeout(r, 120));
    srv = await startTempServer(tmpDir, port);

    const pubRes = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-access-token': 'tk_cccccccccccccccccccc',
        Cookie: 'bd_device_id=br_333333333333333333333333',
        'X-Forwarded-Host': 'evil-attacker.test',
        'X-Forwarded-Proto': 'http'
      },
      body: JSON.stringify({ slug: 'canon-origin-site', baseDraftVersion: 0 })
    });
    assert.equal(pubRes.status, 200);
    const pubBody = await pubRes.json();
    assert.equal(pubBody.fullUrl, 'https://birthday.example.com/p/canon-origin-site');
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('out-of-order full-refund notify BEFORE delayed paid notify NEVER re-unlocks order', async () => {
  const mockGw = await startMockAlipayGateway(async () => ({ code: '40004', msg: 'Unused' }));
  const appId = '2021999900003333';
  const sellerId = '2088123456789001';
  const tmpDir = createIsolatedInstance([
    'ADMIN_PASSWORD=StrongPass!2026',
    'ALIPAY_ENV=production',
    `ALIPAY_APP_ID=${appId}`,
    `ALIPAY_SELLER_ID=${sellerId}`,
    `ALIPAY_PRIVATE_KEY=${mockGw.appPrivateKeyRaw}`,
    `ALIPAY_PUBLIC_KEY=${mockGw.alipayPublicKeyRaw}`,
    `ALIPAY_GATEWAY=${mockGw.gatewayUrl}`
  ]);
  const port = 34119;
  let srv;
  try {
    const seededDb = {
      settings: { price: 29.9, currency: '¥', adminPasswordHash: '' },
      adminSessions: {},
      orders: [{
        orderId: 'ORD_OOO_REFUND_001',
        payCode: '7777',
        channel: 'alipay-webpay',
        alipayMode: 'production',
        alipayTradeNo: '',
        alipayTradeStatus: '',
        alipayEvents: [],
        refunds: [],
        amount: 29.9,
        currency: '¥',
        creatorBrowserId: 'br_444444444444444444444444',
        status: 'pending',
        accessToken: null,
        createdAt: new Date().toISOString(),
        paidAt: null
      }],
      redeemCodes: [],
      entitlements: {},
      sites: {},
      retiredSlugs: {},
      alipayNotifyEvents: {}
    };
    fs.writeFileSync(path.join(tmpDir, 'data', 'db.json'), JSON.stringify(seededDb, null, 2), 'utf8');
    srv = await startTempServer(tmpDir, port);

    // 1. Full refund TRADE_CLOSED notification arrives FIRST (before paid notify)
    const refundNotify = mockGw.signNotify({
      notify_id: 'nid_full_refund_first_1',
      notify_type: 'trade_status_sync',
      app_id: appId,
      seller_id: sellerId,
      out_trade_no: 'ORD_OOO_REFUND_001',
      trade_no: '2026041622001499001',
      trade_status: 'TRADE_CLOSED',
      total_amount: '29.90',
      refund_fee: '29.90',
      gmt_refund: '2026-04-16 12:00:00',
      out_biz_no: 'HZ01_FULL_RF_1'
    });
    const r1 = await fetch(`${srv.baseUrl}/api/alipay/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(refundNotify).toString()
    });
    assert.equal(await r1.text(), 'success');

    // 2. Delayed TRADE_SUCCESS paid notification arrives SECOND
    const paidNotify = mockGw.signNotify({
      notify_id: 'nid_delayed_paid_second_2',
      notify_type: 'trade_status_sync',
      app_id: appId,
      seller_id: sellerId,
      out_trade_no: 'ORD_OOO_REFUND_001',
      trade_no: '2026041622001499001',
      trade_status: 'TRADE_SUCCESS',
      total_amount: '29.90'
    });
    const r2 = await fetch(`${srv.baseUrl}/api/alipay/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(paidNotify).toString()
    });
    assert.equal(await r2.text(), 'success');

    // Order MUST remain refunded with NO accessToken unlocked!
    const persisted = JSON.parse(fs.readFileSync(path.join(tmpDir, 'data', 'db.json'), 'utf8'));
    const ord = persisted.orders.find(o => o.orderId === 'ORD_OOO_REFUND_001');
    assert.equal(ord.status, 'refunded');
    assert.equal(ord.refundedAmount, '29.90');
    assert.equal(ord.accessToken, null, 'late paid notify MUST NOT mint an entitlement for a refunded order');
    assert.equal(Object.keys(persisted.entitlements).length, 0);
  } finally {
    if (srv) srv.child.kill();
    await mockGw.close();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('mixed Alipay Portal (¥10) + Website Admin (¥5) refunds reconcile to exact ¥15.00 refunded and ¥14.90 net revenue', async () => {
  const mockGw = await startMockAlipayGateway(async (method, biz) => {
    if (method === 'alipay.trade.refund') {
      // Per Alipay API spec, refund_fee is the CUMULATIVE total refunded on this trade (10.00 + 5.00 = 15.00)
      return {
        code: '10000',
        msg: 'Success',
        out_trade_no: biz.out_trade_no,
        trade_no: biz.trade_no || '2026041622001499002',
        refund_fee: '15.00',
        fund_change: 'Y'
      };
    }
    return { code: '40004', msg: 'Unused' };
  });
  const appId = '2021999900004444';
  const sellerId = '2088123456789002';
  const tmpDir = createIsolatedInstance([
    'ADMIN_PASSWORD=StrongPass!2026',
    'ALIPAY_ENV=production',
    `ALIPAY_APP_ID=${appId}`,
    `ALIPAY_SELLER_ID=${sellerId}`,
    `ALIPAY_PRIVATE_KEY=${mockGw.appPrivateKeyRaw}`,
    `ALIPAY_PUBLIC_KEY=${mockGw.alipayPublicKeyRaw}`,
    `ALIPAY_GATEWAY=${mockGw.gatewayUrl}`
  ]);
  const port = 34120;
  let srv;
  try {
    const seededDb = {
      settings: { price: 29.9, currency: '¥', adminPasswordHash: '' },
      adminSessions: {},
      orders: [
        {
          orderId: 'ORD_MIXED_RF_001',
          payCode: '1111',
          channel: 'alipay-webpay',
          alipayMode: 'production',
          alipayTradeNo: '2026041622001499002',
          alipayTradeStatus: 'TRADE_SUCCESS',
          alipayEvents: [],
          refunds: [],
          amount: 29.9,
          currency: '¥',
          creatorBrowserId: 'br_555555555555555555555555',
          status: 'paid',
          accessToken: 'tk_dddddddddddddddddddd',
          createdAt: new Date().toISOString(),
          paidAt: new Date().toISOString()
        },
        {
          // Order 2: external ¥10 refund happened WITHOUT notify_url; only cumulative refund_fee='15.00' reveals it!
          orderId: 'ORD_MIXED_RF_002',
          payCode: '2222',
          channel: 'alipay-webpay',
          alipayMode: 'production',
          alipayTradeNo: '2026041622001499003',
          alipayTradeStatus: 'TRADE_SUCCESS',
          alipayEvents: [],
          refunds: [],
          amount: 29.9,
          currency: '¥',
          creatorBrowserId: 'br_555555555555555555555556',
          status: 'paid',
          accessToken: 'tk_eeeeeeeeeeeeeeeeeeee',
          createdAt: new Date().toISOString(),
          paidAt: new Date().toISOString()
        }
      ],
      redeemCodes: [],
      entitlements: {
        tk_dddddddddddddddddddd: { accessToken: 'tk_dddddddddddddddddddd', orderId: 'ORD_MIXED_RF_001', published: false, revoked: false },
        tk_eeeeeeeeeeeeeeeeeeee: { accessToken: 'tk_eeeeeeeeeeeeeeeeeeee', orderId: 'ORD_MIXED_RF_002', published: false, revoked: false }
      },
      sites: {},
      retiredSlugs: {},
      alipayNotifyEvents: {}
    };
    fs.writeFileSync(path.join(tmpDir, 'data', 'db.json'), JSON.stringify(seededDb, null, 2), 'utf8');
    srv = await startTempServer(tmpDir, port);

    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    const adminToken = login.token;

    // 1. Order 1 receives external ¥10.00 partial refund notify from Alipay Merchant Portal
    const extNotify = mockGw.signNotify({
      notify_id: 'nid_portal_partial_10',
      notify_type: 'trade_status_sync',
      app_id: appId,
      seller_id: sellerId,
      out_trade_no: 'ORD_MIXED_RF_001',
      trade_no: '2026041622001499002',
      trade_status: 'TRADE_SUCCESS',
      total_amount: '29.90',
      refund_fee: '10.00',
      gmt_refund: '2026-04-16 12:05:00',
      out_biz_no: 'PORTAL_RF_10'
    });
    const nr = await fetch(`${srv.baseUrl}/api/alipay/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(extNotify).toString()
    });
    assert.equal(await nr.text(), 'success');

    // 2. Admin refunds another ¥5.00 on Order 1 from website backend
    const rf1 = await fetch(`${srv.baseUrl}/api/admin/alipay/orders/ORD_MIXED_RF_001/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ refundAmount: '5.00', refundReason: '后台追加退款' })
    });
    assert.equal(rf1.status, 200);

    // 3. Attempting to refund ¥15.00 more on Order 1 (15 + 15 > 29.90) MUST be rejected by quota check!
    const overRf = await fetch(`${srv.baseUrl}/api/admin/alipay/orders/ORD_MIXED_RF_001/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ refundAmount: '15.00' })
    });
    assert.equal(overRf.status, 400);

    // 4. Order 2 (no external notify received) gets ¥5.00 website refund; Alipay cumulative refund_fee='15.00' reconciles ¥10 external gap
    const rf2 = await fetch(`${srv.baseUrl}/api/admin/alipay/orders/ORD_MIXED_RF_002/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ refundAmount: '5.00' })
    });
    assert.equal(rf2.status, 200);

    // Verify BOTH orders show exact ¥15.00 refundedAmount and dashboard totalRevenue = (29.90 - 15.00) * 2 = 29.80
    const dash = await fetch(`${srv.baseUrl}/api/admin/dashboard`, {
      headers: { 'x-admin-token': adminToken }
    }).then(r => r.json());
    const o1 = dash.orders.find(o => o.orderId === 'ORD_MIXED_RF_001');
    const o2 = dash.orders.find(o => o.orderId === 'ORD_MIXED_RF_002');
    assert.equal(o1.refundedAmount, '15.00');
    assert.equal(o2.refundedAmount, '15.00');
    assert.equal(dash.metrics.totalRevenue, 29.8);
  } finally {
    if (srv) srv.child.kill();
    await mockGw.close();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('simulated WeChat order is excluded from real revenue/paidCount, deletable, long letter (1250 chars) stays intact, and admin logout revokes session', async () => {
  const tmpDir = createIsolatedInstance(['ADMIN_PASSWORD=StrongPass!2026']);
  const port = 34121;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);

    // 1. Login admin & enable sandboxMode
    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    const adminToken = login.token;

    await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ sandboxMode: true })
    });

    // 2. Create WeChat order & run simulate-pay -> MUST NOT count toward real revenue or paidCount!
    const ordRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat' })
    });
    const buyerCookie = (ordRes.headers.get('set-cookie') || '').split(';')[0];
    const order = await ordRes.json();

    const simRes = await fetch(`${srv.baseUrl}/api/orders/${order.orderId}/simulate-pay`, {
      method: 'POST',
      headers: { Cookie: buyerCookie }
    });
    assert.equal(simRes.status, 200);
    const simBody = await simRes.json();

    const dashBefore = await fetch(`${srv.baseUrl}/api/admin/dashboard`, {
      headers: { 'x-admin-token': adminToken }
    }).then(r => r.json());
    assert.equal(dashBefore.metrics.totalRevenue, 0, 'simulated WeChat order MUST NOT inflate real totalRevenue');
    assert.equal(dashBefore.metrics.paidCount, 0, 'simulated WeChat order MUST NOT inflate real paidCount');
    const simOrderObj = dashBefore.orders.find(o => o.orderId === order.orderId);
    assert.equal(simOrderObj.isSandbox, true);

    // 3. Long 1,250-char single-paragraph letter MUST survive draft save & publish without losing its ending!
    const ending = '—— 永远爱你的 Kudo 2026';
    const longPara = '祝你生日快乐愿你岁岁平安顺遂。'.repeat(85).slice(0, 1250 - ending.length) + ending;
    assert.equal(longPara.length, 1250);

    const draftRes = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-access-token': simBody.accessToken, Cookie: buyerCookie },
      body: JSON.stringify({ baseDraftVersion: 0, clientVersion: 1, config: { letter: [longPara] } })
    });
    assert.equal(draftRes.status, 200);
    const draftBody = await draftRes.json();
    assert.equal(draftBody.config.letter[0], longPara, 'draft save MUST keep full 1250-char letter');

    const pubRes = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-token': simBody.accessToken, Cookie: buyerCookie },
      body: JSON.stringify({ slug: 'long-letter-test', baseDraftVersion: 1, config: { letter: [longPara] } })
    });
    assert.equal(pubRes.status, 200);
    const pubSite = await fetch(`${srv.baseUrl}/api/sites/long-letter-test`).then(r => r.json());
    assert.equal(pubSite.config.letter[0].length, 1250);
    assert.ok(pubSite.config.letter[0].endsWith(ending), 'published letter MUST retain its ending signature');

    // 4. Simulated test order CAN be hard-deleted from admin console
    const delRes = await fetch(`${srv.baseUrl}/api/admin/orders/${order.orderId}`, {
      method: 'DELETE',
      headers: { 'x-admin-token': adminToken }
    });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).deleted, true);

    // 5. Server-side admin logout MUST immediately revoke token (other open tabs get 401!)
    const logoutRes = await fetch(`${srv.baseUrl}/api/admin/logout`, {
      method: 'POST',
      headers: { 'x-admin-token': adminToken }
    });
    assert.equal(logoutRes.status, 200);

    const afterLogoutDash = await fetch(`${srv.baseUrl}/api/admin/dashboard`, {
      headers: { 'x-admin-token': adminToken }
    });
    assert.equal(afterLogoutDash.status, 401, 'revoked admin token MUST be rejected immediately after logout');
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('single ¥15 refund confirmed by cumulative notify then refund-query is NEVER double-counted to ¥30 or revokes entitlement', async () => {
  const mockGw = await startMockAlipayGateway(async (method, biz) => {
    if (method === 'alipay.trade.fastpay.refund.query') {
      return {
        code: '10000',
        msg: 'Success',
        out_trade_no: biz.out_trade_no,
        trade_no: biz.trade_no || '2026041622001499888',
        out_request_no: biz.out_request_no,
        refund_status: 'REFUND_SUCCESS',
        refund_amount: '15.00',
        total_amount: '29.90'
      };
    }
    return { code: '40004', msg: 'Unused' };
  });
  const appId = '2021999900005555';
  const sellerId = '2088123456789005';
  const tmpDir = createIsolatedInstance([
    'ADMIN_PASSWORD=StrongPass!2026',
    'ALIPAY_ENV=production',
    `ALIPAY_APP_ID=${appId}`,
    `ALIPAY_SELLER_ID=${sellerId}`,
    `ALIPAY_PRIVATE_KEY=${mockGw.appPrivateKeyRaw}`,
    `ALIPAY_PUBLIC_KEY=${mockGw.alipayPublicKeyRaw}`,
    `ALIPAY_GATEWAY=${mockGw.gatewayUrl}`
  ]);
  const port = 34122;
  let srv;
  try {
    const browserA = 'br_666666666666666666666661';
    const tokenA = 'tk_ffffffffffffffffffff';
    const browserB = 'br_666666666666666666666662';
    const tokenB = 'tk_gggggggggggggggggggg';
    const seededDb = {
      settings: { price: 29.9, currency: '¥', adminPasswordHash: '' },
      adminSessions: {},
      orders: [
        {
          // Order A: cumulative notify arrives WITHOUT out_biz_no, then refund-query confirms RF_SINGLE_15
          orderId: 'ORD_DEDUP_RF_A',
          payCode: 'BD3101',
          channel: 'alipay-webpay',
          alipayMode: 'production',
          alipayTradeNo: '2026041622001499881',
          alipayTradeStatus: 'TRADE_SUCCESS',
          alipayEvents: [],
          refunds: [{
            outRequestNo: 'RF_SINGLE_15',
            amount: '15.00',
            reason: '部分退款',
            status: 'PENDING_QUERY',
            fundChange: 'N',
            tradeNo: '2026041622001499881',
            requestedAt: new Date().toISOString(),
            confirmedAt: null,
            lastQueriedAt: null
          }],
          amount: 29.9,
          currency: '¥',
          creatorBrowserId: browserA,
          status: 'paid',
          accessToken: tokenA,
          createdAt: new Date().toISOString(),
          paidAt: new Date().toISOString()
        },
        {
          // Order B: notify arrives WITH out_biz_no='RF_MATCH_15', then refund-query confirms RF_MATCH_15
          orderId: 'ORD_DEDUP_RF_B',
          payCode: 'BD3102',
          channel: 'alipay-webpay',
          alipayMode: 'production',
          alipayTradeNo: '2026041622001499882',
          alipayTradeStatus: 'TRADE_SUCCESS',
          alipayEvents: [],
          refunds: [],
          amount: 29.9,
          currency: '¥',
          creatorBrowserId: browserB,
          status: 'paid',
          accessToken: tokenB,
          createdAt: new Date().toISOString(),
          paidAt: new Date().toISOString()
        }
      ],
      redeemCodes: [],
      entitlements: {
        [tokenA]: { accessToken: tokenA, orderId: 'ORD_DEDUP_RF_A', browserId: browserA, boundBrowserId: browserA, published: false, revoked: false },
        [tokenB]: { accessToken: tokenB, orderId: 'ORD_DEDUP_RF_B', browserId: browserB, boundBrowserId: browserB, published: false, revoked: false }
      },
      sites: {},
      retiredSlugs: {},
      alipayNotifyEvents: {}
    };
    fs.writeFileSync(path.join(tmpDir, 'data', 'db.json'), JSON.stringify(seededDb, null, 2), 'utf8');
    srv = await startTempServer(tmpDir, port);

    const login = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    const adminToken = login.token;

    // 1. Order A: cumulative refund notify ¥15 (no out_biz_no) arrives FIRST
    const notifyA = mockGw.signNotify({
      notify_id: 'nid_dedup_a_15',
      notify_type: 'trade_status_sync',
      app_id: appId,
      seller_id: sellerId,
      out_trade_no: 'ORD_DEDUP_RF_A',
      trade_no: '2026041622001499881',
      trade_status: 'TRADE_SUCCESS',
      total_amount: '29.90',
      refund_fee: '15.00',
      gmt_refund: '2026-04-16 12:15:00'
    });
    assert.equal(await (await fetch(`${srv.baseUrl}/api/alipay/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(notifyA).toString()
    })).text(), 'success');

    // 2. Order A: refund-query confirms RF_SINGLE_15 (¥15) -> MUST offset synthetic diff, NOT double-count to ¥30!
    const rqA = await fetch(
      `${srv.baseUrl}/api/admin/alipay/orders/ORD_DEDUP_RF_A/refund-query?out_request_no=RF_SINGLE_15`,
      { headers: { 'x-admin-token': adminToken } }
    );
    assert.equal(rqA.status, 200);
    const rqABody = await rqA.json();
    assert.equal(rqABody.orderStatus, 'partial_refunded', 'order A must remain partial_refunded, NOT refunded');

    // 3. Order B: notify with out_biz_no='RF_MATCH_15' (¥15), then refund-query for RF_MATCH_15 -> MUST stay ¥15!
    const notifyB = mockGw.signNotify({
      notify_id: 'nid_dedup_b_15',
      notify_type: 'trade_status_sync',
      app_id: appId,
      seller_id: sellerId,
      out_trade_no: 'ORD_DEDUP_RF_B',
      trade_no: '2026041622001499882',
      trade_status: 'TRADE_SUCCESS',
      total_amount: '29.90',
      refund_fee: '15.00',
      gmt_refund: '2026-04-16 12:16:00',
      out_biz_no: 'RF_MATCH_15'
    });
    assert.equal(await (await fetch(`${srv.baseUrl}/api/alipay/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(notifyB).toString()
    })).text(), 'success');

    const rqB = await fetch(
      `${srv.baseUrl}/api/admin/alipay/orders/ORD_DEDUP_RF_B/refund-query?out_request_no=RF_MATCH_15`,
      { headers: { 'x-admin-token': adminToken } }
    );
    assert.equal(rqB.status, 200);
    assert.equal((await rqB.json()).orderStatus, 'partial_refunded');

    // Verify both orders show exact ¥15.00 refunded, single concrete refund record, and entitlements remain VALID!
    const persisted = JSON.parse(fs.readFileSync(path.join(tmpDir, 'data', 'db.json'), 'utf8'));
    const ordA = persisted.orders.find(o => o.orderId === 'ORD_DEDUP_RF_A');
    const ordB = persisted.orders.find(o => o.orderId === 'ORD_DEDUP_RF_B');
    assert.equal(ordA.refundedAmount, '15.00');
    assert.equal(ordA.status, 'partial_refunded');
    assert.equal(ordA.refunds.length, 1, 'synthetic diff must be fully offset when RF_SINGLE_15 is confirmed');
    assert.equal(ordA.refunds[0].outRequestNo, 'RF_SINGLE_15');
    assert.equal(persisted.entitlements[tokenA].revoked, false, 'customer A entitlement MUST NOT be revoked');

    assert.equal(ordB.refundedAmount, '15.00');
    assert.equal(ordB.status, 'partial_refunded');
    assert.equal(ordB.refunds.length, 1);
    assert.equal(ordB.refunds[0].outRequestNo, 'RF_MATCH_15');
    assert.equal(persisted.entitlements[tokenB].revoked, false, 'customer B entitlement MUST NOT be revoked');

    // Customer A can STILL load Studio session cleanly!
    const sessA = await fetch(`${srv.baseUrl}/api/studio/session`, {
      headers: { 'x-access-token': tokenA, Cookie: `bd_device_id=${browserA}` }
    });
    assert.equal(sessA.status, 200);
  } finally {
    if (srv) srv.child.kill();
    await mockGw.close();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('active WeChat pending orders NEVER receive colliding payCode even when RNG returns duplicates', async () => {
  const tmpDir = createIsolatedInstance(['ADMIN_PASSWORD=StrongPass!2026']);
  // Preload script forces crypto.randomInt(1000, 9999) to always return 5555 so collision handling is exercised deterministically
  const preloadPath = path.join(tmpDir, 'force-dup-rng.js');
  fs.writeFileSync(
    preloadPath,
    `'use strict';
const crypto = require('node:crypto');
const origRandomInt = crypto.randomInt;
crypto.randomInt = function(min, max) {
  if (min === 1000 && max === 9999) return 5555;
  return origRandomInt.apply(this, arguments);
};
`,
    'utf8'
  );
  const port = 34123;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port, {
      NODE_OPTIONS: `--require=${preloadPath}`
    });

    // Two distinct browsers create WeChat orders for the same amount simultaneously
    const r1 = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat' })
    });
    assert.equal(r1.status, 201);
    const o1 = await r1.json();

    const r2 = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat' })
    });
    assert.equal(r2.status, 201);
    const o2 = await r2.json();

    assert.equal(o1.payCode, 'BD5555');
    assert.notEqual(o2.payCode, o1.payCode, 'second active WeChat order MUST NOT collide with first payCode');
    assert.match(o2.payCode, /^BD\d{4}$/);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dual-template pricing, LETTER redeem, audio upload, custom BGM publish with CDN cache headers, and takedown', async () => {
  const tmpDir = createIsolatedInstance(['ADMIN_PASSWORD=StrongPass!2026']);
  const port = 34124;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);

    // 1. Verify store exposes dual prices
    const storeRes = await fetch(`${srv.baseUrl}/api/store`);
    assert.equal(storeRes.status, 200);
    const storeData = await storeRes.json();
    assert.equal(storeData.price, 29.9);
    assert.equal(storeData.letterPrice, 59.9);

    // 2. Verify order creation prices by template
    const partyOrderRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat', template: 'party' })
    });
    assert.equal(partyOrderRes.status, 201);
    const partyOrder = await partyOrderRes.json();
    assert.equal(partyOrder.amount, 29.9);
    assert.equal(partyOrder.template, 'party');

    const letterOrderRes = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat', template: 'letter' })
    });
    assert.equal(letterOrderRes.status, 201);
    const letterOrder = await letterOrderRes.json();
    assert.equal(letterOrder.amount, 59.9);
    assert.equal(letterOrder.template, 'letter');

    // 3. Admin login & generate 1 letter redeem code
    const loginRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    assert.equal(loginRes.ok, true);
    const adminToken = loginRes.token;

    const genRes = await fetch(`${srv.baseUrl}/api/admin/codes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ count: 1, template: 'letter', note: 'letter-e2e' })
    }).then(r => r.json());
    assert.equal(genRes.ok, true);
    const letterCode = genRes.created[0].code;
    assert.match(letterCode, /^B-[A-Z0-9]{16}$/);

    // 4. Redeem letter code & verify template + studioUrl
    const redeemRes = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: letterCode })
    });
    assert.equal(redeemRes.status, 200);
    const cookie = (redeemRes.headers.get('set-cookie') || '').split(';')[0];
    const redeemData = await redeemRes.json();
    assert.equal(redeemData.template, 'letter');
    assert.ok(redeemData.studioUrl && redeemData.studioUrl.startsWith('/studio/letter#token='));

    const studioHeaders = {
      'x-access-token': redeemData.accessToken,
      Cookie: cookie
    };

    // 5. Upload PNG (kind=photo) and ID3 MP3 (kind=audio)
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const photoFd = new FormData();
    photoFd.append('file', new Blob([pngBuf], { type: 'image/png' }), 'cover.png');
    const photoUpRes = await fetch(`${srv.baseUrl}/api/studio/upload?kind=photo`, {
      method: 'POST',
      headers: studioHeaders,
      body: photoFd
    });
    assert.equal(photoUpRes.status, 200);
    const photoUp = await photoUpRes.json();
    assert.match(photoUp.url, /^\/uploads\//);

    const mp3Buf = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x10\x00\x00\x00\xff\xfb\x90\x64', 'latin1');
    const audioFd = new FormData();
    audioFd.append('file', new Blob([mp3Buf], { type: 'audio/mpeg' }), 'custom.mp3');
    const audioUpRes = await fetch(`${srv.baseUrl}/api/studio/upload?kind=audio`, {
      method: 'POST',
      headers: studioHeaders,
      body: audioFd
    });
    assert.equal(audioUpRes.status, 200);
    const audioUp = await audioUpRes.json();
    assert.match(audioUp.url, /^\/uploads\//);

    // 6. Save draft with custom BGM & media
    const draftRes = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { ...studioHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: {
          age: 26,
          tripMap: 'china',
          media: { cover: { url: photoUp.url } },
          bgm: { mode: 'custom', url: audioUp.url, title: '测试配乐', volume: 0.4 }
        }
      })
    });
    assert.equal(draftRes.status, 200);

    // 7. 1st Publish site & verify /p/letter-test-site + /api/sites/letter-test-site
    const pubRes = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: { ...studioHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'letter-test-site' })
    });
    assert.equal(pubRes.status, 200);
    const pubData = await pubRes.json();
    assert.equal(pubData.fullUrl, `${srv.baseUrl}/p/letter-test-site`);
    assert.equal(pubData.publishCount, 1);
    assert.equal(pubData.maxPublishes, 2);
    assert.equal(pubData.remainingPublishes, 1);
    assert.equal(pubData.publishLocked, false);

    const pageRes = await fetch(`${srv.baseUrl}/p/letter-test-site`);
    assert.equal(pageRes.status, 200);
    const cdnControl = pageRes.headers.get('netlify-cdn-cache-control') || '';
    assert.ok(cdnControl.includes('durable'), `expected durable cache header, got: ${cdnControl}`);
    assert.equal(pageRes.headers.get('netlify-cache-tag'), 'site-letter-test-site');
    const pageHtml = await pageRes.text();
    assert.ok(pageHtml.includes('letter-player.css'), 'letter site must serve letter-player.html');
    assert.equal(pageHtml.includes('party.js'), false, 'letter site must NOT serve party.js');

    const siteApiRes = await fetch(`${srv.baseUrl}/api/sites/letter-test-site`);
    assert.equal(siteApiRes.status, 200);
    const siteApi = await siteApiRes.json();
    assert.equal(siteApi.template, 'letter');
    assert.equal(siteApi.config.age, 26);
    assert.equal(siteApi.publishedUrl, srv.baseUrl + '/p/letter-test-site');
    assert.ok(siteApi.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.equal(siteApi.config.tripMap, 'china');
    assert.equal(siteApi.config.bgm.mode, 'custom');
    assert.equal(siteApi.config.bgm.url, audioUp.url);
    assert.match(siteApiRes.headers.get('cache-control'), /no-store/);
    assert.equal((await fetch(srv.baseUrl + photoUp.url)).status, 200);
    const segment = await fetch(srv.baseUrl + audioUp.url, {headers: {Range:'bytes=0-3'}});
    assert.equal(segment.status, 206);
    assert.equal((await segment.arrayBuffer()).byteLength, 4);
    assert.equal(siteApi.config.bgm.title, '测试配乐');
    assert.equal(siteApi.config.bgm.volume, 0.4);

    // 7b. After 1st publish: draft save + upload STILL work, and 2nd publish updates same slug in place then locks
    const postPubDraft = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { ...studioHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: {
          age: 27,
          tripMap: 'china',
          media: { cover: { url: photoUp.url } },
          bgm: { mode: 'custom', url: audioUp.url, title: '二次微调配乐', volume: 0.5 }
        }
      })
    });
    assert.equal(postPubDraft.status, 200);

    const pngFd2 = new FormData();
    pngFd2.append('file', new Blob([pngBuf], { type: 'image/png' }), 'cover2.png');
    const postPubUpload = await fetch(`${srv.baseUrl}/api/studio/upload?kind=photo`, {
      method: 'POST',
      headers: studioHeaders,
      body: pngFd2
    });
    assert.equal(postPubUpload.status, 200);

    const pub2Res = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: { ...studioHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'should-be-ignored-keep-original' })
    });
    assert.equal(pub2Res.status, 200);
    const pub2Data = await pub2Res.json();
    assert.equal(pub2Data.slug, 'letter-test-site');
    assert.equal(pub2Data.publishCount, 2);
    assert.equal(pub2Data.remainingPublishes, 0);
    assert.equal(pub2Data.publishLocked, true);
    assert.equal(pub2Data.isUpdate, true);

    const siteAfter2 = await fetch(`${srv.baseUrl}/api/sites/letter-test-site`).then(r => r.json());
    assert.equal(siteAfter2.config.age, 27);
    assert.equal(siteAfter2.config.bgm.title, '二次微调配乐');

    // 7c. After 2nd publish: 3rd publish, draft save, and upload MUST all be locked (409/403 ALREADY_PUBLISHED)
    const pub3Res = await fetch(`${srv.baseUrl}/api/studio/publish`, {
      method: 'POST',
      headers: { ...studioHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'letter-test-site' })
    });
    assert.equal(pub3Res.status, 409);
    assert.equal((await pub3Res.json()).code, 'ALREADY_PUBLISHED');

    const lockedDraft = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { ...studioHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: { age: 28 } })
    });
    assert.equal(lockedDraft.status, 403);
    assert.equal((await lockedDraft.json()).code, 'ALREADY_PUBLISHED');

    const pngFd3 = new FormData();
    pngFd3.append('file', new Blob([pngBuf], { type: 'image/png' }), 'cover3.png');
    const lockedUpload = await fetch(`${srv.baseUrl}/api/studio/upload?kind=photo`, {
      method: 'POST',
      headers: studioHeaders,
      body: pngFd3
    });
    assert.equal(lockedUpload.status, 403);
    assert.equal((await lockedUpload.json()).code, 'ALREADY_PUBLISHED');

    // 8. Admin takedown -> 404 on both /p/:slug and /api/sites/:slug
    const delRes = await fetch(`${srv.baseUrl}/api/admin/sites/letter-test-site`, {
      method: 'DELETE',
      headers: { 'x-admin-token': adminToken }
    });
    assert.equal(delRes.status, 200);

    const afterPage = await fetch(`${srv.baseUrl}/p/letter-test-site`);
    assert.equal(afterPage.status, 404);
    const afterApi = await fetch(`${srv.baseUrl}/api/sites/letter-test-site`);
    assert.equal(afterApi.status, 404);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cross-browser single-active-device takeover preserves cloud draft, issues recoveryCode on orders, and rate-limits /api/redeem', async () => {
  const tmpDir = createIsolatedInstance(['ADMIN_PASSWORD=StrongPass!2026']);
  const port = 34125;
  let srv;
  try {
    srv = await startTempServer(tmpDir, port);

    const loginRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'StrongPass!2026' })
    }).then(r => r.json());
    const adminToken = loginRes.token;

    const genRes = await fetch(`${srv.baseUrl}/api/admin/codes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ count: 1, template: 'letter', note: 'cross-browser' })
    }).then(r => r.json());
    const letterCode = genRes.created[0].code;

    // 1. Browser A activates code, uploads photo, saves draft age=29
    const redeemA = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: letterCode })
    });
    assert.equal(redeemA.status, 200);
    const cookieA = (redeemA.headers.get('set-cookie') || '').split(';')[0];
    const dataA = await redeemA.json();
    assert.equal(dataA.recoveryCode, letterCode);

    const headersA = { 'x-access-token': dataA.accessToken, Cookie: cookieA };
    const sessA = await fetch(`${srv.baseUrl}/api/studio/session`, { headers: headersA }).then(r => r.json());
    assert.equal(sessA.recoveryCode, letterCode);

    const draftA = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { ...headersA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: { age: 29, door: '跨端测试' } })
    });
    assert.equal(draftA.status, 200);

    // 2. Browser B (completely different browser / no cookie) enters the SAME redeem code
    const redeemB = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: letterCode })
    });
    assert.equal(redeemB.status, 200);
    const cookieB = (redeemB.headers.get('set-cookie') || '').split(';')[0];
    assert.notEqual(cookieB, cookieA);
    const dataB = await redeemB.json();
    assert.equal(dataB.reused, true);
    assert.equal(dataB.transferred, true);
    assert.equal(dataB.accessToken, dataA.accessToken);

    // 3. Browser B sees Browser A's saved draft and can edit to age=30
    const headersB = { 'x-access-token': dataB.accessToken, Cookie: cookieB };
    const sessB = await fetch(`${srv.baseUrl}/api/studio/session`, { headers: headersB }).then(r => r.json());
    assert.equal(sessB.config.age, 29);
    assert.equal(sessB.config.door, '跨端测试');

    const draftB = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { ...headersB, 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: { age: 30, door: '电脑端接力' } })
    });
    assert.equal(draftB.status, 200);

    // 4. Old Browser A is kicked out with 403 BROWSER_MISMATCH to prevent overwrite
    const staleA = await fetch(`${srv.baseUrl}/api/studio/draft`, {
      method: 'PUT',
      headers: { ...headersA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: { age: 99 } })
    });
    assert.equal(staleA.status, 403);
    assert.equal((await staleA.json()).code, 'BROWSER_MISMATCH');

    // 5. Browser A re-enters the same code -> regains control cleanly with Browser B's latest draft!
    const retakeA = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ code: letterCode })
    });
    assert.equal(retakeA.status, 200);
    const retakeJson = await retakeA.json();
    assert.equal(retakeJson.transferred, true);

    const sessA2 = await fetch(`${srv.baseUrl}/api/studio/session`, { headers: headersA }).then(r => r.json());
    assert.equal(sessA2.config.age, 30);
    assert.equal(sessA2.config.door, '电脑端接力');

    // 6. Direct order purchase (WeChat) gets an auto-generated recoveryCode that works on a 2nd browser
    const ordResp = await fetch(`${srv.baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'wechat', template: 'party' })
    });
    const ordCookie = (ordResp.headers.get('set-cookie') || '').split(';')[0];
    const ordRes = await ordResp.json();
    const appRes = await fetch(`${srv.baseUrl}/api/admin/orders/${encodeURIComponent(ordRes.orderId)}/approve`, {
      method: 'POST',
      headers: { 'x-admin-token': adminToken }
    }).then(r => r.json());
    assert.ok(appRes.accessToken);

    const partySess = await fetch(`${srv.baseUrl}/api/studio/session`, {
      headers: { 'x-access-token': appRes.accessToken, Cookie: ordCookie }
    }).then(r => r.json());
    assert.match(partySess.recoveryCode, /^A-[A-Z0-9]{16}$/);

    const partyTakeover = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: partySess.recoveryCode })
    });
    assert.equal(partyTakeover.status, 200);
    const partyTakeData = await partyTakeover.json();
    assert.equal(partyTakeData.accessToken, appRes.accessToken);
    assert.equal(partyTakeData.transferred, true);

    // 7. Rate limit: 12 invalid redeem guesses -> 13th returns 429
    for (let i = 1; i <= 12; i++) {
      const badRes = await fetch(`${srv.baseUrl}/api/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: `BAD-CODE-${i}` })
      });
      assert.equal(badRes.status, 404);
    }
    const blockedRes = await fetch(`${srv.baseUrl}/api/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'BAD-CODE-13' })
    });
    assert.equal(blockedRes.status, 429);
  } finally {
    if (srv) srv.child.kill();
    await new Promise(r => setTimeout(r, 100));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
