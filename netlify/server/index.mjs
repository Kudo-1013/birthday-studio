import express from 'express';
import multer from 'multer';
import qrcode from 'qrcode';
import * as alipaySdk from 'alipay-sdk';
import pg from 'pg';
import * as netlifyBlobs from '@netlify/blobs';
import * as netlifyCache from '@netlify/cache';
import * as netlifyDatabase from '@netlify/database';
import { onStart, onShutdown, getContext } from '@netlify/server';
import serverMod from '../../server.js';

// Keep runtime CJS dependencies visible to Netlify Server's NFT file tracer
void [express, multer, qrcode, alipaySdk, pg, netlifyBlobs, netlifyCache, netlifyDatabase];

serverMod.configureNetlifyRuntime({ getContext });

onStart(async () => {
  await serverMod.initServer();
});

onShutdown(async ({ drained }) => {
  await drained;
  await serverMod.closeServer();
});

const port = Number(process.env.PORT) || 3000;
serverMod.app.listen(port);

export const config = {
  path: '/*',
  includedFiles: ['../../public/*.html', '../../data/qr/wechat-qr.jpg']
};
