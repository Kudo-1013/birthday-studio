'use strict';
// Serve compiled public demos without connecting to the database or a payment provider.
const express = require('express');
const path = require('node:path');
const party = require('../public/shared/default-config');
const letter = require('../public/shared/letter-config');
const root = path.join(__dirname, '../dist');
const preview = express();
preview.disable('x-powered-by');
preview.use(express.static(root));
for (const [route, file] of Object.entries({
  '/demo': 'party.html', '/demo/letter': 'letter-player.html',
  '/studio': 'studio.html', '/studio/letter': 'letter-studio.html'
})) preview.get(route, (_req, res) => res.sendFile(file, {root}));
preview.get('/api/sites/demo', (_req, res) => res.json({
  slug:'demo', isDemo:true, template:'party', config:party.normalizePartyConfig(party.DEFAULT_PARTY_CONFIG)
}));
preview.get('/api/sites/demo-letter', (_req, res) => res.json({
  slug:'demo-letter', isDemo:true, template:'letter', config:letter.normalizeLetterConfig(letter.DEFAULT_LETTER_CONFIG)
}));
preview.get('/api/store', (_req, res) => res.json({
  price:29.9, letterPrice:59.9, currency:'¥', merchantName:'本地预览',
  alipayOnline:{enabled:true, mode:'sandbox'}
}));
preview.get('/api/orders/latest/wechat', (_req, res) => res.json({order:null}));
preview.post('/api/orders', express.json(), (req, res) => res.json({
  orderId:'local-preview', payCode:'仅供预览', amount:req.body.template === 'letter' ? 59.9 : 29.9,
  channel:req.body.channel, template:req.body.template, status:'pending'
}));
preview.use((_req, res) => res.status(403).json({error:'本地只读预览，不会收款或提交数据。'}));
const port = Number(process.env.PREVIEW_PORT) || 4318;
preview.listen(port, '127.0.0.1', () => console.log('本地只读预览 http://127.0.0.1:' + port));
