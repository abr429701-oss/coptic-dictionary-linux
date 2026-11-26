'use strict';
/**
 * Compressed Bible storage. The app ships (or downloads once) a single
 * brotli pack of the Bible JSON files, unpacks it into userData/bible on first
 * use, and serves /bible/<lang>/<file>.json from that cache afterwards.
 * Offline after first unpack. Pure node (no electron import) so it can be tested alone.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const https = require('https');
const http = require('http');
const crypto = require('crypto');

const PACK_NAME = 'bible.pack.br';
const MARK = '.complete';

function fetchBuffer(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    mod.get(url, { headers: { 'User-Agent': 'coptic-khmi-desktop' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(fetchBuffer(new URL(res.headers.location, url).toString(), redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

/**
 * opts: { cacheDir, bundledPath?, url?, sha256? }
 * Source order: bundled pack file if present, else download from url.
 */
async function ensureBible(opts) {
  const { cacheDir, bundledPath, url, sha256 } = opts;
  const mark = path.join(cacheDir, MARK);
  if (fs.existsSync(mark)) return { cached: true, dir: cacheDir };
  let buf;
  if (bundledPath && fs.existsSync(bundledPath)) buf = fs.readFileSync(bundledPath);
  else if (url) buf = await fetchBuffer(url);
  else throw new Error('no Bible source configured');
  if (sha256 && crypto.createHash('sha256').update(buf).digest('hex') !== sha256.toLowerCase()) throw new Error('Bible pack checksum mismatch');
  const files = JSON.parse(zlib.brotliDecompressSync(buf).toString('utf8'));
  const tmp = cacheDir + '.tmp-' + process.pid;
  fs.rmSync(tmp, { recursive: true, force: true });
  let n = 0;
  for (const rel of Object.keys(files)) {
    if (rel.includes('..') || path.isAbsolute(rel)) continue;
    const f = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, files[rel]);
    n++;
  }
  fs.writeFileSync(path.join(tmp, MARK), String(n));
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.renameSync(tmp, cacheDir);
  return { cached: false, dir: cacheDir, files: n };
}

function makePack(srcDir) {
  const out = {};
  for (const l of fs.readdirSync(srcDir)) {
    const d = path.join(srcDir, l);
    if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('.json')) continue;
      out[l + '/' + f] = JSON.stringify(JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')));
    }
  }
  return zlib.brotliCompressSync(Buffer.from(JSON.stringify(out)), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 } });
}

module.exports = { ensureBible, makePack, PACK_NAME };
