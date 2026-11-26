const { app, BrowserWindow, shell, Menu, session, dialog, ipcMain, Notification, powerMonitor } = require('electron');
const { NotificationScheduler } = require('./notifications');
const biblePack = require('./biblePack');
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME = { '.html':'text/html', '.js':'text/javascript', '.json':'application/json', '.png':'image/png',
  '.jpg':'image/jpeg', '.svg':'image/svg+xml', '.ttf':'font/ttf', '.otf':'font/otf', '.wav':'audio/wav',
  '.mp3':'audio/mpeg', '.ogg':'audio/ogg', '.ico':'image/x-icon', '.wasm':'application/wasm', '.mp4':'video/mp4', '.pdf':'application/pdf', '.m4a':'audio/mp4', '.css':'text/css' };


// ---- Desktop file system for the app (replaces expo-file-system on mobile) ----
const os = require('os');
const DOCS = path.join(app.getPath('userData'), 'docs');
const CACHE = path.join(app.getPath('userData'), 'cache');
fs.mkdirSync(DOCS, { recursive: true });
fs.mkdirSync(CACHE, { recursive: true });
const progress = new Map();
function realPath(uri) {
  let p = decodeURIComponent(String(uri || ''));
  let m = p.match(/^file:\/\/\/(docs|cache)\/?(.*)$/);
  if (!m) throw new Error('bad path');
  const root = m[1] === 'docs' ? DOCS : CACHE;
  const f = path.normalize(path.join(root, m[2]));
  if (!f.startsWith(root)) throw new Error('bad path');
  return f;
}
function readBody(req) {
  return new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
}
function json(res, o, code = 200) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); }
function dlUrl(u) {
  const m = u.match(/^https:\/\/drive\.google\.com\/uc\?(?:.*&)?id=([A-Za-z0-9_-]+)/);
  return m ? `https://drive.usercontent.google.com/download?id=${m[1]}&export=download&confirm=t` : u;
}
function downloadTo(url, dest, id, hops = 0, startAt = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 8) return reject(new Error('redirects'));
    const lib = url.startsWith('https') ? https : http;
    const headers = { 'User-Agent': 'Mozilla/5.0' };
    if (startAt > 0) headers.Range = `bytes=${startAt}-`;
    const rq = lib.get(url, { headers }, (up) => {
      if ([301, 302, 303, 307, 308].includes(up.statusCode) && up.headers.location) {
        up.resume();
        return resolve(downloadTo(new URL(up.headers.location, url).toString(), dest, id, hops + 1, startAt));
      }
      if (up.statusCode >= 400) { up.resume(); return reject(new Error('HTTP ' + up.statusCode)); }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const total = Number(up.headers['content-length'] || 0) + (up.statusCode === 206 ? startAt : 0);
      const ws = fs.createWriteStream(dest, { flags: up.statusCode === 206 ? 'a' : 'w' });
      let written = up.statusCode === 206 ? startAt : 0;
      const st = progress.get(id) || {};
      st.req = rq; progress.set(id, st);
      up.on('data', (d) => { written += d.length; progress.set(id, { written, total, req: rq }); });
      up.pipe(ws);
      ws.on('finish', () => resolve({ status: up.statusCode, written, headers: up.headers }));
      up.on('error', reject); ws.on('error', reject);
      up.on('aborted', () => reject(new Error('aborted')));
    });
    rq.on('error', reject);
  });
}
async function handleFs(req, res) {
  const u = new URL(req.url, 'http://x');
  const q = (k) => u.searchParams.get(k);
  try {
    const op = u.pathname.replace('/__fs/', '');
    if (op === 'file') {
      const f = realPath(q('p'));
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      const size = fs.statSync(f).size;
      const type = MIME[path.extname(f).toLowerCase()] || (/\.mp4$/i.test(f) ? 'video/mp4' : 'application/octet-stream');
      const range = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/);
      if (range) {
        const a = range[1] ? parseInt(range[1], 10) : 0;
        const b = range[2] ? parseInt(range[2], 10) : size - 1;
        res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${a}-${b}/${size}`, 'Content-Length': b - a + 1 });
        return fs.createReadStream(f, { start: a, end: b }).pipe(res);
      }
      const hd = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': size };
      if (q('dl')) hd['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(f));
      res.writeHead(200, hd);
      return fs.createReadStream(f).pipe(res);
    }
    if (op === 'info') {
      const f = realPath(q('p'));
      if (!fs.existsSync(f)) return json(res, { exists: false });
      const st = fs.statSync(f);
      return json(res, { exists: true, isDirectory: st.isDirectory(), size: st.size, modificationTime: st.mtimeMs / 1000 });
    }
    if (op === 'print') {
      const f = realPath(q('p')); fs.mkdirSync(path.dirname(f), { recursive: true });
      const html = (await readBody(req)).toString();
      const w = new BrowserWindow({ show: false, webPreferences: { offscreen: false } });
      const hf = f + '.html'; fs.writeFileSync(hf, html); await w.loadFile(hf);
      await new Promise(r => setTimeout(r, 800));
      const pdf = await w.webContents.printToPDF({ pageSize: { width: 6, height: 10 }, margins: { marginType: 'none' }, printBackground: true });
      w.destroy(); fs.rmSync(f + '.html', { force: true }); fs.writeFileSync(f, pdf); return json(res, { ok: true });
    }
    if (op === 'mkdir') { fs.mkdirSync(realPath(q('p')), { recursive: true }); return json(res, { ok: true }); }
    if (op === 'delete') { fs.rmSync(realPath(q('p')), { recursive: true, force: true }); return json(res, { ok: true }); }
    if (op === 'ls') { const f = realPath(q('p')); return json(res, fs.existsSync(f) ? fs.readdirSync(f) : []); }
    if (op === 'move' || op === 'copy') {
      const a = realPath(q('from')), b = realPath(q('to'));
      fs.mkdirSync(path.dirname(b), { recursive: true });
      if (op === 'move') { try { fs.renameSync(a, b); } catch { fs.copyFileSync(a, b); fs.rmSync(a, { force: true }); } }
      else fs.copyFileSync(a, b);
      return json(res, { ok: true });
    }
    if (op === 'write') {
      const f = realPath(q('p')); fs.mkdirSync(path.dirname(f), { recursive: true });
      const body = await readBody(req);
      fs.writeFileSync(f, q('enc') === 'base64' ? Buffer.from(body.toString(), 'base64') : body);
      return json(res, { ok: true });
    }
    if (op === 'read') {
      const f = realPath(q('p'));
      const b = fs.readFileSync(f);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(q('enc') === 'base64' ? b.toString('base64') : b.toString('utf8'));
    }
    if (op === 'download') {
      const id = q('id') || String(Date.now());
      const dest = realPath(q('p'));
      progress.set(id, { written: 0, total: 0 });
      try {
        const r = await downloadTo(dlUrl(q('url')), dest, id, 0, q('resume') === '1' && fs.existsSync(dest) ? fs.statSync(dest).size : 0);
        progress.delete(id);
        return json(res, { status: r.status, bytes: r.written });
      } catch (e) { progress.delete(id); return json(res, { error: String(e.message) }, 500); }
    }
    if (op === 'progress') { const s = progress.get(q('id')); return json(res, s ? { written: s.written, total: s.total } : { done: true }); }
    if (op === 'cancel') { const s = progress.get(q('id')); if (s && s.req) s.req.destroy(); progress.delete(q('id')); return json(res, { ok: true }); }
    res.writeHead(404); res.end();
  } catch (e) { json(res, { error: String(e.message) }, 500); }
}

// Streams a Google Drive file same-origin (Chromium blocks the cross-origin Drive redirect for <video>).
function proxyDrive(id, req, res, hops = 0) {
  fetchDrive(`https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`, req, res, 0);
}
function fetchDrive(url, req, res, hops) {
  if (hops > 6) { res.writeHead(502); return res.end(); }
  const headers = { 'User-Agent': 'Mozilla/5.0' };
  if (req.headers.range) headers.Range = req.headers.range;
  https.get(url, { headers }, (up) => {
    if ([301, 302, 303, 307, 308].includes(up.statusCode) && up.headers.location) {
      up.resume();
      return fetchDrive(new URL(up.headers.location, url).toString(), req, res, hops + 1);
    }
    const h = { 'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4' };
    for (const k of ['content-length', 'content-range']) if (up.headers[k]) h[k] = up.headers[k];
    const ct = up.headers['content-type'] || '';
    if (/audio\//.test(ct)) h['Content-Type'] = ct;
    res.writeHead(up.statusCode, h);
    up.pipe(res);
    req.on('close', () => up.destroy());
  }).on('error', () => { res.writeHead(502); res.end(); });
}

// Fixed loopback port: localStorage (favorites, history, settings) is keyed to the
// http://127.0.0.1:PORT origin, so the port must be stable across restarts or saved
// data is silently lost. Never fall back to an ephemeral port: if the port is taken
// by a foreign process we stop with a clear error instead of degrading silently.
const FIXED_PORT = 47839;
function startServer(root) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      if (req.url.startsWith('/__fs/')) return handleFs(req, res);
      const gm = req.url.match(/^\/gdrive\/([A-Za-z0-9_-]+)/);
      if (gm) return proxyDrive(gm[1], req, res);
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p.startsWith('/bible/')) return serveBible(p, res, root);
      let f = path.normalize(path.join(root, p));
      if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
      if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    });
    srv.once('error', reject);
    srv.listen(FIXED_PORT, '127.0.0.1', () => resolve(srv.address().port));
  });
}

// Bible JSON is stored as one compressed pack (bundled, or downloaded once when
// KHMI_BIBLE_URL / BIBLE_PACK_URL is set and no bundled pack exists), unpacked to userData on first use.
const BIBLE_PACK_URL = process.env.KHMI_BIBLE_URL || '';
let biblePromise = null;
function bibleReady(root) {
  if (!biblePromise) {
    biblePromise = biblePack.ensureBible({
      cacheDir: path.join(app.getPath('userData'), 'bible'),
      bundledPath: path.join(root, biblePack.PACK_NAME),
      url: BIBLE_PACK_URL,
    }).catch((e) => { biblePromise = null; throw e; });
  }
  return biblePromise;
}
async function serveBible(p, res, root) {
  try {
    const { dir } = await bibleReady(root);
    const f = path.normalize(path.join(dir, p.slice('/bible/'.length)));
    if (!f.startsWith(dir) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { res.writeHead(503); res.end(); }
}

async function createWindow() {
  const root = path.join(__dirname, '..', 'dist');
  let port;
  try {
    port = await startServer(root);
  } catch (err) {
    dialog.showErrorBox('Coptic Khmi',
      'Local port ' + FIXED_PORT + ' is already in use by another program. The app needs this port to keep your favorites and settings, so it cannot start. Close the other program (or any other copy of this app) and try again.');
    app.quit();
    return;
  }
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['https://drive.google.com/uc*'] },
    (details, cb) => {
      const m = details.url.match(/[?&]id=([A-Za-z0-9_-]+)/);
      if (m && /export=download/.test(details.url)) return cb({ redirectURL: `http://127.0.0.1:${port}/gdrive/${m[1]}` });
      cb({});
    });
  session.defaultSession.on('will-download', (_e, item) => {
    const dir = app.getPath('downloads'); fs.mkdirSync(dir, { recursive: true });
    if (process.env.DBG) fs.appendFileSync('/tmp/dl.log', item.getURL().slice(0,200)+' '+item.getFilename()+' '+item.getMimeType()+'\n');
    const mt = item.getMimeType() || '';
    const mext = /png/.test(mt) ? '.png' : /jpe?g/.test(mt) ? '.jpg' : /ogg|opus/.test(mt) ? '.ogg' : /mpeg|mp3/.test(mt) ? '.mp3' : /pdf/.test(mt) ? '.pdf' : '';
    let fname = item.getFilename();
    try { const pp = new URL(item.getURL()).searchParams.get('p'); if (pp && new URL(item.getURL()).searchParams.get('dl')) fname = decodeURIComponent(pp.split('/').pop()); } catch {}
    if (!path.extname(fname) || fname === 'download') fname = 'Coptic-Khmi-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + mext;
    const ext = path.extname(fname);
    const base = path.basename(fname, ext);
    let target = path.join(dir, base + ext), n = 1;
    while (fs.existsSync(target)) target = path.join(dir, `${base} (${n++})${ext}`);
    item.setSavePath(target);
    item.once('done', (_ev, state) => { if (state === 'completed' && !process.env.NO_REVEAL) shell.showItemInFolder(target); });
  });
  const iconPath = path.join(__dirname, '..', 'assets', 'images', 'icon.png');
  const win = new BrowserWindow({
    width: 1280, height: 900, minWidth: 420, minHeight: 600,
    backgroundColor: '#070202', title: 'Coptic ⲭⲏⲙⲓ',
    icon: iconPath,
    webPreferences: { contextIsolation: true, autoplayPolicy: 'no-user-gesture-required', preload: path.join(__dirname, 'preload.js') },
  });
  const backgroundHost = require('./backgroundHost').initBackgroundHost({ getWindow: () => win, iconPath });
  backgroundHost.attachWindow(win);
  if (backgroundHost.startedAtLogin) win.hide();
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  const applyZoom = () => {
    const w = win.getContentSize()[0];
    win.webContents.setZoomFactor(Math.max(1, Math.min(2, w / 820)));
  };
  win.webContents.on('did-finish-load', applyZoom);
  win.on('resize', applyZoom);
  initNotifications(() => win);
  win.loadURL(`http://127.0.0.1:${port}/`);
}

// ---- Android-parity notifications (isolated bridge, see electron/notifications.js) ----
let notificationScheduler = null;
let notificationIpcRegistered = false;
function initNotifications(getWindow) {
  if (!notificationScheduler) {
    notificationScheduler = new NotificationScheduler({
      NotificationImpl: Notification,
      isSupported: () => Notification.isSupported(),
      powerMonitor,
      storageFile: path.join(app.getPath('userData'), 'notification-schedule.json'),
      focusWindow: () => {
        const w = getWindow();
        if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
      },
      onOpen: (payload) => {
        const w = getWindow();
        if (w) w.webContents.send('khmi-notification-open', payload);
      },
    });
  }
  if (!notificationIpcRegistered) {
    notificationIpcRegistered = true;
    ipcMain.handle('notifications.syncSchedule', (_e, items) => notificationScheduler.syncSchedule(items));
    ipcMain.handle('notifications.showOnce', (_e, msg) => notificationScheduler.showOnce(msg));
    require('./updater').registerIpc(ipcMain);
  }
}

// Single instance: a second copy would collide on the fixed port (and on the same
// Chromium profile). Focus the running window instead of opening a degraded one.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const all = BrowserWindow.getAllWindows();
    const w = all[0];
    console.log(`[background] second-instance: windows=${all.length} destroyed=${w ? w.isDestroyed() : 'n/a'} visible=${w && !w.isDestroyed() ? w.isVisible() : 'n/a'}`);
    // w.show() matters: a tray-hidden window is not 'minimized', so restore() alone
    // leaves it hidden and a relaunch from the OS icon would appear to do nothing.
    if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
  });
  app.whenReady().then(createWindow);
}
app.on('window-all-closed', () => app.quit());
