'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { DATA_DIR } = require('./store.js');

const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const QR_DIR = path.join(DATA_DIR, 'qr');
const PRIVATE_PROOFS_DIR = path.join(DATA_DIR, 'private', 'proofs');

function isBlobsMode() {
  return Boolean(process.env.NETLIFY === 'true' || process.env.NETLIFY_BLOBS_CONTEXT);
}

function getContextSuffix() {
  return process.env.CONTEXT === 'production' ? 'prod' : 'preview';
}

function isSafeSegment(seg) {
  return (
    typeof seg === 'string'
    && seg.length > 0
    && seg.length <= 140
    && !seg.includes('..')
    && !seg.includes('/')
    && !seg.includes('\\')
    && !seg.includes('\0')
    && path.basename(seg) === seg
  );
}

function toExactArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

let blobsModulePromise = null;
async function getBlobsStore(kind) {
  if (!blobsModulePromise) {
    blobsModulePromise = import('@netlify/blobs');
  }
  const { getStore } = await blobsModulePromise;
  const envSuffix = getContextSuffix();
  const name = kind === 'proofs' ? `birthday-proofs-${envSuffix}` : `birthday-media-${envSuffix}`;
  return getStore({ name, consistency: 'strong' });
}

async function savePublicUpload(folderName, filename, buffer, mime) {
  if (!isSafeSegment(folderName) || !isSafeSegment(filename)) {
    throw new Error('Invalid upload path segment');
  }
  if (isBlobsMode()) {
    const store = await getBlobsStore('media');
    await store.set(`uploads/${folderName}/${filename}`, toExactArrayBuffer(buffer), {
      metadata: { mime: String(mime || 'application/octet-stream') }
    });
  } else {
    const folderPath = path.join(UPLOADS_DIR, folderName);
    await fsp.mkdir(folderPath, { recursive: true });
    await fsp.writeFile(path.join(folderPath, filename), buffer);
  }
  return `/uploads/${folderName}/${filename}`;
}

async function readPublicUpload(folderName, filename) {
  if (!isSafeSegment(folderName) || !isSafeSegment(filename)) return null;
  if (isBlobsMode()) {
    const store = await getBlobsStore('media');
    const entry = await store.getWithMetadata(`uploads/${folderName}/${filename}`, { type: 'arrayBuffer' });
    if (entry === null || !entry.data) return null;
    return {
      buffer: Buffer.from(entry.data),
      mime: (entry.metadata && entry.metadata.mime) || ''
    };
  }
  const filePath = path.join(UPLOADS_DIR, folderName, filename);
  if (!fs.existsSync(filePath)) return null;
  return { buffer: await fsp.readFile(filePath), mime: '' };
}

async function deletePublicUpload(folderName, filename) {
  if (!isSafeSegment(folderName) || !isSafeSegment(filename)) return;
  if (isBlobsMode()) {
    const store = await getBlobsStore('media');
    await store.delete(`uploads/${folderName}/${filename}`).catch(() => {});
  } else {
    await fsp.unlink(path.join(UPLOADS_DIR, folderName, filename)).catch(() => {});
  }
}

async function saveQrImage(filename, buffer, mime) {
  if (!isSafeSegment(filename)) {
    throw new Error('Invalid QR filename');
  }
  if (isBlobsMode()) {
    const store = await getBlobsStore('media');
    await store.set(`qr/${filename}`, toExactArrayBuffer(buffer), {
      metadata: { mime: String(mime || 'application/octet-stream') }
    });
  } else {
    await fsp.mkdir(QR_DIR, { recursive: true });
    await fsp.writeFile(path.join(QR_DIR, filename), buffer);
  }
  return `/qr/${filename}`;
}

async function deleteQrImage(filename) {
  if (!isSafeSegment(filename)) return;
  if (isBlobsMode()) {
    const store = await getBlobsStore('media');
    await store.delete(`qr/${filename}`).catch(() => {});
  } else {
    await fsp.unlink(path.join(QR_DIR, filename)).catch(() => {});
  }
}

async function readQrImage(filename) {
  if (!isSafeSegment(filename)) return null;
  if (isBlobsMode()) {
    const store = await getBlobsStore('media');
    const entry = await store.getWithMetadata(`qr/${filename}`, { type: 'arrayBuffer' });
    if (entry !== null && entry.data) {
      return {
        buffer: Buffer.from(entry.data),
        mime: (entry.metadata && entry.metadata.mime) || ''
      };
    }
    // Fall back to bundled repo asset (e.g. default data/qr/wechat-qr.jpg)
  }
  const bundledPath = path.join(QR_DIR, filename);
  if (fs.existsSync(bundledPath)) {
    return { buffer: await fsp.readFile(bundledPath), mime: '' };
  }
  return null;
}

async function savePrivateProof(filename, buffer, mime) {
  if (!isSafeSegment(filename)) {
    throw new Error('Invalid proof filename');
  }
  if (isBlobsMode()) {
    const store = await getBlobsStore('proofs');
    await store.set(`proofs/${filename}`, toExactArrayBuffer(buffer), {
      metadata: { mime: String(mime || 'application/octet-stream') }
    });
  } else {
    await fsp.mkdir(PRIVATE_PROOFS_DIR, { recursive: true });
    await fsp.writeFile(path.join(PRIVATE_PROOFS_DIR, filename), buffer);
  }
  return filename;
}

async function readPrivateProof(order) {
  if (!order) return null;
  let filename = '';
  let isLegacyLocal = false;
  if (order.proofImageFile) {
    filename = path.basename(String(order.proofImageFile));
  } else if (order.proofImageUrl && String(order.proofImageUrl).startsWith('/uploads/proofs/')) {
    filename = path.basename(String(order.proofImageUrl));
    isLegacyLocal = true;
  }
  if (!isSafeSegment(filename)) return null;

  if (!isLegacyLocal && isBlobsMode()) {
    const store = await getBlobsStore('proofs');
    const entry = await store.getWithMetadata(`proofs/${filename}`, { type: 'arrayBuffer' });
    if (entry === null || !entry.data) return null;
    return {
      buffer: Buffer.from(entry.data),
      mime: (entry.metadata && entry.metadata.mime) || ''
    };
  }
  const filePath = isLegacyLocal
    ? path.join(UPLOADS_DIR, 'proofs', filename)
    : path.join(PRIVATE_PROOFS_DIR, filename);
  if (!fs.existsSync(filePath)) return null;
  return { buffer: await fsp.readFile(filePath), mime: '' };
}

async function deletePrivateProof(filename) {
  if (!isSafeSegment(filename)) return;
  if (isBlobsMode()) {
    const store = await getBlobsStore('proofs');
    await store.delete(`proofs/${filename}`).catch(() => {});
  } else {
    await fsp.unlink(path.join(PRIVATE_PROOFS_DIR, filename)).catch(() => {});
  }
}

module.exports = {
  UPLOADS_DIR,
  QR_DIR,
  PRIVATE_PROOFS_DIR,
  isBlobsMode,
  isSafeSegment,
  savePublicUpload,
  readPublicUpload,
  deletePublicUpload,
  saveQrImage,
  deleteQrImage,
  readQrImage,
  savePrivateProof,
  readPrivateProof,
  deletePrivateProof
};
