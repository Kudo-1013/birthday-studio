'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ENV_FILE_PATH = path.join(PROJECT_ROOT, '.env');

/**
 * Safely parse regular .env file (rejects symlinks) without logging any values.
 */
function readDotEnvFile(envPath = ENV_FILE_PATH) {
  const vars = Object.create(null);
  try {
    const stat = fs.lstatSync(envPath);
    if (stat.isSymbolicLink() || !stat.isFile()) return vars;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      vars[key] = val;
    }
  } catch {
    // .env is optional
  }
  return vars;
}

/**
 * Populate process.env from .env for keys not already provided by the host environment.
 */
function loadDotEnvIntoProcess(envPath = ENV_FILE_PATH) {
  const vars = readDotEnvFile(envPath);
  for (const key of Object.keys(vars)) {
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = vars[key];
    }
  }
  return vars;
}

function getConfigVar(name, fallback = '', envPath = ENV_FILE_PATH) {
  const direct = process.env[name];
  if (typeof direct === 'string' && direct.trim() !== '') return direct.trim();
  const fromFile = readDotEnvFile(envPath)[name];
  if (typeof fromFile === 'string' && fromFile.trim() !== '') return fromFile.trim();
  return fallback;
}

module.exports = {
  PROJECT_ROOT,
  ENV_FILE_PATH,
  readDotEnvFile,
  loadDotEnvIntoProcess,
  getConfigVar
};
