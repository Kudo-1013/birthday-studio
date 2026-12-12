'use strict';

/**
 * Server-side binary magic-byte validator for uploaded images and audio.
 * Never trusts client-supplied Content-Type or filename extensions.
 */

function startsWithBytes(buf, sig, offset = 0) {
  if (!Buffer.isBuffer(buf) || buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function asciiAt(buf, offset, len) {
  if (!Buffer.isBuffer(buf) || buf.length < offset + len) return '';
  return buf.subarray(offset, offset + len).toString('ascii');
}

function detectImageFile(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (startsWithBytes(buf, [0xff, 0xd8, 0xff])) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: '.png', mime: 'image/png' };
  }

  // GIF87a / GIF89a
  const gifSig = asciiAt(buf, 0, 6);
  if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
    return { ext: '.gif', mime: 'image/gif' };
  }

  // WebP: RIFF....WEBP
  if (asciiAt(buf, 0, 4) === 'RIFF' && asciiAt(buf, 8, 4) === 'WEBP') {
    return { ext: '.webp', mime: 'image/webp' };
  }

  // AVIF (ISO BMFF ftyp box with avif / avis brand)
  if (asciiAt(buf, 4, 4) === 'ftyp') {
    const boxSize = Math.min(buf.length, Math.max(16, buf.readUInt32BE(0)));
    const brands = asciiAt(buf, 8, Math.min(boxSize - 8, 64));
    if (brands.includes('avif') || brands.includes('avis')) {
      return { ext: '.avif', mime: 'image/avif' };
    }
  }

  return null;
}

function isMpegAudioFrameSync(buf, offset = 0) {
  if (!Buffer.isBuffer(buf) || buf.length < offset + 4) return false;
  const b0 = buf[offset];
  const b1 = buf[offset + 1];
  const b2 = buf[offset + 2];
  // 11-bit frame sync: 11111111 111xxxxx
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return false;
  const version = (b1 >> 3) & 0x03; // 01 is reserved
  const layer = (b1 >> 1) & 0x03;   // 00 is reserved (ADTS uses layer 00, handled below)
  const bitrateIdx = (b2 >> 4) & 0x0f; // 1111 is bad
  const sampleRateIdx = (b2 >> 2) & 0x03; // 11 is reserved
  return version !== 1 && layer !== 0 && bitrateIdx !== 0x0f && sampleRateIdx !== 0x03;
}

function isAdtsAacHeader(buf, offset = 0) {
  if (!Buffer.isBuffer(buf) || buf.length < offset + 7) return false;
  const b0 = buf[offset];
  const b1 = buf[offset + 1];
  // 12-bit syncword 0xFFF, layer bits == 00
  return b0 === 0xff && (b1 & 0xf6) === 0xf0;
}

function detectAudioFile(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  // MP3 with ID3v2 header
  if (asciiAt(buf, 0, 3) === 'ID3') {
    return { ext: '.mp3', mime: 'audio/mpeg' };
  }

  // WAV: RIFF....WAVE
  if (asciiAt(buf, 0, 4) === 'RIFF' && asciiAt(buf, 8, 4) === 'WAVE') {
    return { ext: '.wav', mime: 'audio/wav' };
  }

  // OGG: OggS
  if (asciiAt(buf, 0, 4) === 'OggS') {
    return { ext: '.ogg', mime: 'audio/ogg' };
  }

  // M4A / MP4 audio: ISO BMFF ftyp box
  if (asciiAt(buf, 4, 4) === 'ftyp') {
    const boxSize = Math.min(buf.length, Math.max(16, buf.readUInt32BE(0)));
    const brands = asciiAt(buf, 8, Math.min(boxSize - 8, 64));
    const allowedAudioBrands = ['M4A ', 'M4B ', 'mp42', 'isom', 'mp41', 'qt  '];
    if (allowedAudioBrands.some(b => brands.includes(b))) {
      return { ext: '.m4a', mime: 'audio/mp4' };
    }
  }

  // WebM / Matroska EBML header
  if (startsWithBytes(buf, [0x1a, 0x45, 0xdf, 0xa3])) {
    const headerSlice = buf.subarray(0, Math.min(buf.length, 64)).toString('ascii');
    if (headerSlice.includes('webm') || headerSlice.includes('matroska')) {
      return { ext: '.webm', mime: 'audio/webm' };
    }
  }

  // Raw MP3 frame sync (MPEG-1/2 Layer I/II/III)
  if (isMpegAudioFrameSync(buf, 0)) {
    return { ext: '.mp3', mime: 'audio/mpeg' };
  }

  // Raw AAC ADTS frame
  if (isAdtsAacHeader(buf, 0)) {
    return { ext: '.aac', mime: 'audio/aac' };
  }

  return null;
}

module.exports = {
  detectImageFile,
  detectAudioFile
};
