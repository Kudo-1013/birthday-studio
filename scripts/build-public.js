'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');

const source = path.resolve(__dirname, '../public');
const out = path.resolve(__dirname, '../dist');
if (fs.existsSync(out)) {
  if (!fs.lstatSync(out).isDirectory() || !fs.existsSync(path.join(out, '.studio-build'))) {
    throw new Error('dist is not a generated Birthday Studio build directory');
  }
  fs.rmSync(out, { recursive: true, force: true });
}
fs.mkdirSync(out);
fs.writeFileSync(path.join(out, '.studio-build'), '');
function compress(code, loader) {
  return transformSync(code, {
    loader, minify: true, sourcemap: false, legalComments: 'inline',
    charset: 'utf8', target: 'es2020'
  }).code;
}
for (const file of fs.readdirSync(source, {recursive:true, withFileTypes:true})) {
  const input = path.join(file.parentPath, file.name);
  const rel = path.relative(source, input);
  if (!file.isFile() || rel.split(path.sep).some(p => p.startsWith('.')) || /\.(?:map|bak|log)$/i.test(rel)) continue;
  const target = path.join(out, rel);
  fs.mkdirSync(path.dirname(target), {recursive:true});
  // Keep vendor scripts, fonts and artwork unchanged.
  if (rel.startsWith('assets' + path.sep) || !/\.(js|css|html)$/.test(file.name)) {
    fs.copyFileSync(input, target);
    continue;
  }
  const code = fs.readFileSync(input, 'utf8');
  const result = file.name.endsWith('.html')
    ? code.replace(/<script>([\s\S]*?)<\/script>/gi,
      (_, js) => '<script>' + compress(js, 'js') + '</script>')
    : compress(code, path.extname(input).slice(1));
  if (code.includes('<!--CFG-->') && !result.includes('<!--CFG-->')) throw new Error('Missing template injection marker');
  fs.writeFileSync(target, result);
}
