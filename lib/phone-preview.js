'use strict';
const crypto = require('node:crypto');
const QRCode = require('qrcode');
const { normalizePartyConfig } = require('../public/shared/default-config');
const { normalizeLetterConfig } = require('../public/shared/letter-config');
const digest = key => crypto.createHash('sha256').update(key).digest('hex');
const lifetime = 15 * 60 * 1000;
function valid(ent, key) {
  const pass = ent?.phonePreview;
  return !!pass && !ent.revoked && !ent.takedown &&
    pass.expires > Date.now() && typeof key === 'string' && /^[a-f0-9]{48}$/.test(key) && pass.hash === digest(key);
}
function issue(origin, template) {
  const key = crypto.randomBytes(24).toString('hex');
  const expires = Date.now()+lifetime;
  const url = new URL((template === 'letter' ? '/demo/letter' : '/demo') + '?phone=1#' + key,origin).href;
  return {grant:{hash:digest(key),expires},url,expires};
}
async function details(ticket) {
  return {expires:ticket.expires,url:ticket.url,qr:await QRCode.toDataURL(ticket.url,{width:360,margin:3})};
}
function view(ent, sanitize) {
  const isLetter = ent.template === 'letter';
  const c = isLetter ? sanitize(normalizeLetterConfig(ent.draftConfig), 'letter') : sanitize(normalizePartyConfig(ent.draftConfig),'party');
  delete c.access;
  if (isLetter) return c;
  if (c.letterMode === 'image' && c.letterImage) delete c.letter;
  else delete c.letterImage;
  return c;
}
function send(req,res,ent,sanitize) {
  const key = req.get('x-party-preview');
  if (!valid(ent,key)) return res.status(410).json({error:'预览已结束，请重新扫码。'});
  const expires = ent.phonePreview.expires;
  res.set('Cache-Control','private, no-store');
  if (req.get('x-party-version') === String(ent.draftVersion || 0)) return res.status(204).end();
  res.cookie('party_view',key,{path:'/uploads/',maxAge:expires-Date.now(),httpOnly:true,sameSite:'strict',secure:req.secure});
  return res.json({template:ent.template === 'letter' ? 'letter' : 'party',expires,version:ent.draftVersion || 0,config:view(ent,sanitize)});
}
function mediaAllowed(req,ent,sanitize) {
  const key = (req.headers.cookie || '').split(';').map(v=>v.trim()).find(v=>v.startsWith('party_view='))?.slice(11);
  if (!valid(ent,key)) return false;
  const c = view(ent,sanitize);
  if (ent.template === 'letter') return [c.voiceSrc, c.bgm?.url, ...Object.values(c.media || {}).map(m => m.url)].includes(req.path);
  return [c.voiceSrc,c.giftPhoto,c.musicSrc,c.letterImage,...(c.filmPhotos || []).map(p=>p.src)].includes(req.path);
}
module.exports = {issue,details,valid,send,mediaAllowed};
