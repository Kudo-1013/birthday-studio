'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
// Process-local fixture. Never read merchant keys, send requests or require a developer sandbox file.
const { generateKeyPairSync } = require('node:crypto');
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
Object.assign(process.env, {
  ALIPAY_ENV: 'production', ALIPAY_APP_ID: '2026000000000000',
  ALIPAY_PRIVATE_KEY: keys.privateKey.export({type:'pkcs1',format:'der'}).toString('base64'),
  ALIPAY_PUBLIC_KEY: keys.publicKey.export({type:'spki',format:'der'}).toString('base64'),
  ALIPAY_SELLER_ID: '20881001', ALIPAY_GATEWAY: 'http://127.0.0.1:3000/gateway.do',
  ALIPAY_NOTIFY_URL: 'http://localhost:3000/api/alipay/notify',
  ALIPAY_RETURN_URL: 'http://localhost:3000/payment/alipay/return'
});
const alipay = require('../lib/alipay.js');

test('fixed-point decimal amount helpers prevent floating-point drift', () => {
  assert.equal(alipay.normalizeAmountText(29.9), '29.90');
  assert.equal(alipay.normalizeAmountText('29.90'), '29.90');
  assert.equal(alipay.normalizeAmountText('0.01'), '0.01');
  assert.equal(alipay.normalizeAmountText('-1.00'), null);
  assert.equal(alipay.normalizeAmountText('29.999'), null);

  assert.equal(alipay.amountToCents('29.90'), 2990n);
  assert.equal(alipay.centsToAmountText(2990n - 1000n), '19.90');
  assert.equal(alipay.amountEquals(29.9, '29.90'), true);
  assert.equal(alipay.amountEquals(29.9, '29.91'), false);
});

test('Alipay timestamp uses yyyy-MM-dd HH:mm:ss format (never ISO)', () => {
  const ts = alipay.formatAlipayTimestamp(new Date(2026, 4, 9, 8, 5, 3));
  assert.equal(ts, '2026-05-09 08:05:03');
  assert.ok(!ts.includes('T') && !ts.includes('Z'));
});

test('isPaidTradeNotification accepts only paid non-refund trade events', () => {
  assert.equal(alipay.isPaidTradeNotification({ trade_status: 'TRADE_SUCCESS' }), true);
  assert.equal(alipay.isPaidTradeNotification({ trade_status: 'TRADE_FINISHED' }), true);
  assert.equal(alipay.isPaidTradeNotification({ trade_status: 'WAIT_BUYER_PAY' }), false);
  assert.equal(alipay.isPaidTradeNotification({ trade_status: 'TRADE_CLOSED' }), false);
  assert.equal(
    alipay.isPaidTradeNotification({ trade_status: 'TRADE_SUCCESS', out_biz_no: 'RF123', refund_fee: '29.90' }),
    false
  );
  assert.equal(
    alipay.isPaidTradeNotification({ trade_status: 'TRADE_SUCCESS', gmt_refund: '2026-05-09 10:00:00' }),
    false
  );
});

test('notifyBusinessFieldsMatch validates app_id, out_trade_no, amount, and runtime seller', () => {
  const config = { appId: '90210001', sellerId: '20881001', sellerEmail: '' };
  const order = { orderId: 'ORD001', amount: 29.9 };
  assert.equal(
    alipay.notifyBusinessFieldsMatch(order, {
      app_id: '90210001',
      out_trade_no: 'ORD001',
      total_amount: '29.90',
      seller_id: '20881001'
    }, config),
    true
  );
  assert.equal(
    alipay.notifyBusinessFieldsMatch(order, {
      app_id: '90210001',
      out_trade_no: 'ORD001',
      total_amount: '0.01',
      seller_id: '20881001'
    }, config),
    false
  );
  assert.equal(
    alipay.notifyBusinessFieldsMatch(order, {
      app_id: '90210001',
      out_trade_no: 'ORD001',
      total_amount: '29.90',
      seller_id: '20889999'
    }, config),
    false
  );
});

test('createPagePayForm uses pageExec POST with exact return_url and respects active mode', () => {
  const cfg = alipay.loadActiveAlipayConfig();
  const res = alipay.createPagePayForm({
    outTradeNo: 'UNIT_TEST_ORD_001',
    totalAmount: 29.9,
    subject: '专属生日网站定制通行证',
    requestOrigin: 'http://localhost:3000'
  });
  assert.equal(res.mode, cfg.mode);
  assert.equal(res.returnUrl, 'http://localhost:3000/payment/alipay/return');
  assert.equal(res.hasNotifyUrl, Boolean(cfg.notifyUrl));
  assert.ok(res.paymentHtml.includes('<form'));
  assert.ok(res.paymentHtml.includes('method="post"'));
  assert.ok(res.paymentHtml.includes('FAST_INSTANT_TRADE_PAY'));

  const actionMatch = res.paymentHtml.match(/action="([^"]+)"/);
  assert.ok(actionMatch);
  const url = new URL(actionMatch[1].replace(/&amp;/g, '&'));
  assert.equal(url.origin + url.pathname, cfg.gateway);
  assert.equal(url.searchParams.get('method'), 'alipay.trade.page.pay');
  assert.equal(url.searchParams.get('sign_type'), 'RSA2');
  assert.equal(url.searchParams.get('return_url'), 'http://localhost:3000/payment/alipay/return');
  if (!cfg.notifyUrl) {
    assert.equal(url.searchParams.get('notify_url'), null);
  }
});

test('verifyNotifySignature and verifySyncReturnSignature reject invalid or missing signatures', () => {
  const cfg = alipay.loadActiveAlipayConfig();
  assert.equal(
    alipay.verifyNotifySignature({ app_id: cfg.appId, out_trade_no: 'ORD1', sign: 'bad-sig', sign_type: 'RSA2' }).ok,
    false
  );
  assert.equal(alipay.verifySyncReturnSignature({ out_trade_no: 'ORD1' }).ok, false);
  assert.equal(
    alipay.verifySyncReturnSignature({ app_id: cfg.appId, out_trade_no: 'ORD1', sign: 'bad-sig', sign_type: 'RSA2' }).ok,
    false
  );
});

test('callback environment and existing trade identity must match, logs exclude buyer fields', () => {
  const config = { appId:'123', sellerId:'456', mode:'production' };
  const order = { orderId:'ORD1', amount:'29.90', alipayMode:'production', alipayTradeNo:'T1' };
  const params = { app_id:'123', seller_id:'456', out_trade_no:'ORD1', total_amount:'29.90', trade_no:'T1' };
  assert.equal(alipay.notifyBusinessFieldsMatch(order, params, config), true);
  assert.equal(alipay.notifyBusinessFieldsMatch(order, {...params, trade_no:'T2'}, config), false);
  assert.equal(alipay.notifyBusinessFieldsMatch(order, params, {...config, mode:'sandbox'}), false);
  assert.deepEqual(alipay.sanitizeNotifyParams({...params, buyer_email:'private', sign:'private', sign_type:'RSA2'}), {sign_type:'RSA2'});
});
