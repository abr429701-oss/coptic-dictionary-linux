// In-app update staging for the desktop zip distribution.
// Flow: download (https or local fixture) -> optional sha256 verify -> extract to
// userData/update-staging -> swap+relaunch via a detached helper script.
// The helper waits for this process to exit before replacing files, so no locked
// file errors on Windows. Nothing here touches the network beyond the given URL.
let app=null; try { ({ app } = require('electron')); } catch (_) { /* plain-node test mode */ }
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const https = require('https');
const http = require('http');

// Install root: the dir holding the executable (flat electron-builder/packager dir),
// or the .app bundle on macOS. Staging sits BESIDE it so rename stays on one filesystem.
function installRoot() {
  if (!app) return '/tmp/khmi-update-test'; // plain-node test mode only
  if (process.platform === 'darwin') {
    const i = process.execPath.indexOf('.app/');
    return i > 0 ? process.execPath.slice(0, i + 4) : null;
  }
  return path.dirname(process.execPath);
}
const stagingDir = () => {
  const root = installRoot();
  const base = root ? path.dirname(root) : (app ? app.getPath('userData') : '/tmp/khmi-update-test');
  return path.join(base, '.khmi-update-staging');
};

function downloadTo(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('http:') ? http : https;
    const req = client.get(url, { headers: { 'User-Agent': 'CopticKhmi-Desktop-Updater' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(downloadTo(new URL(res.headers.location, url).toString(), dest, onProgress));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const total = Number(res.headers['content-length'] || 0);
      let got = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (c) => { got += c.length; if (onProgress && total) onProgress(got / total); });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(dest)));
      out.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('download timeout')));
  });
}

function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function extractZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });
    if (process.platform === 'win32') {
      execFile('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force`], (e) => e ? reject(e) : resolve(destDir));
    } else {
      execFile('unzip', ['-q', '-o', zipPath, '-d', destDir], (e) => e ? reject(e) : resolve(destDir));
    }
  });
}

// Replace the running installation with the staged build, then start it.
// appDir = directory that contains the running executable; stagedRoot = extracted zip root.
function writeSwapScript(stagedRoot, appDir, exeName, oldPid) {
  const dir = stagingDir();
  const bak = appDir + '.bak';
  if (process.platform === 'win32') {
    const script = path.join(dir, 'swap.cmd');
    fs.writeFileSync(script, [
      '@echo off',
      // wait for the old process (and its fixed port / single-instance lock) to exit
      `:wait & tasklist /fi "PID eq ${oldPid}" 2> nul | find "${oldPid}" > nul && (ping 127.0.0.1 -n 2 > nul & goto wait)`,
      `if exist "${bak}" rmdir /s /q "${bak}"`,
      `move "${appDir}" "${bak}" > nul 2>&1`,
      `if exist "${appDir}" goto copyfallback`,
      `move "${stagedRoot}" "${appDir}" > nul 2>&1`,
      `if exist "${appDir}\\${exeName}" goto start`,
      ':copyfallback',
      `if exist "${appDir}" rmdir /s /q "${appDir}"`,
      `robocopy "${stagedRoot}" "${appDir}" /MIR /NFL /NDL /NJH /NJS > nul`,
      ':start',
      `if exist "${appDir}\\${exeName}" start "" "${path.join(appDir, exeName)}"`,
      'del "%~f0"',
    ].join('\r\n'));
    return { file: 'cmd.exe', args: ['/c', script] };
  }
  const script = path.join(dir, 'swap.sh');
  fs.writeFileSync(script, [
    '#!/bin/sh',
    // wait (bounded) for the old process to exit so its port/lock are released
    `n=0; while kill -0 ${oldPid} 2>/dev/null; do n=$((n+1)); [ $n -gt 90 ] && exit 1; sleep 1; done`,
    `rm -rf "${bak}"`,
    // mv preserves all modes incl. setuid chrome-sandbox; cp -a fallback across edges
    `mv "${appDir}" "${bak}" 2>/dev/null && mv "${stagedRoot}" "${appDir}" 2>/dev/null`,
    `if [ ! -x "${path.join(appDir, exeName)}" ]; then rm -rf "${appDir}"; cp -a "${stagedRoot}" "${appDir}"; fi`,
    `if [ ! -x "${path.join(appDir, exeName)}" ] && [ -x "${path.join(bak, exeName)}" ]; then rm -rf "${appDir}"; mv "${bak}" "${appDir}"; fi`,
    `"${path.join(appDir, exeName)}" &`,
    'rm -f "$0"',
  ].join('\n'));
  fs.chmodSync(script, 0o755);
  return { file: '/bin/sh', args: [script] };
}

// Feed fields may be a plain string (single build) or per-arch { x64, arm64 }.
// Arch resolution belongs to the main process: renderer UAs cannot see arm64.
function pickArch(v) {
  if (v == null || typeof v === 'string') return v || null;
  const a = process.arch === 'arm64' ? 'arm64' : 'x64';
  // Never substitute another architecture's payload: a missing matching arch
  // fails safely (no install), it does not install an unrunnable build.
  return v[a] || null;
}

// Verify the staged payload actually looks like an install before touching the live one.
function preflightStaged(root, exeName) {
  if (process.platform === 'darwin') {
    const entries = fs.readdirSync(root);
    const appName = entries.find((e) => e.endsWith('.app'));
    if (!appName) throw new Error('staged update has no .app bundle');
    const plist = path.join(root, appName, 'Contents', 'Info.plist');
    const exeDir = path.join(root, appName, 'Contents', 'MacOS');
    if (!fs.existsSync(plist) || !fs.existsSync(exeDir) || fs.readdirSync(exeDir).length === 0) {
      throw new Error('staged .app is incomplete');
    }
    return { kind: 'app-bundle', name: appName };
  }
  const flat = (fs.readdirSync(root).length === 1 && fs.statSync(path.join(root, fs.readdirSync(root)[0])).isDirectory())
    ? path.join(root, fs.readdirSync(root)[0]) : root;
  exeName = exeName || path.basename(process.execPath);
  if (!fs.existsSync(path.join(flat, exeName))) throw new Error('staged update missing executable ' + exeName);
  return { kind: 'dir', name: null, flat };
}

// Fail BEFORE any download/quit when this install cannot be safely updated in place:
// read-only, root-owned or otherwise unwritable installs get a clean refusal and the
// renderer falls back to the browser download.
function preflightEnvironment() {
  const root = installRoot();
  if (!root) throw new Error('unsupported install layout');
  for (const p of [root, path.dirname(root)]) {
    try { fs.accessSync(p, fs.constants.W_OK); } catch { throw new Error('install location is not writable: ' + p); }
  }
  if (process.platform === 'win32') return;
  try { require('child_process').execFileSync('which', ['unzip']); }
  catch { throw new Error('unzip not available on this system'); }
}

function freeBytes(dir) {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch { return null; }
}

function headContentLength(url) {
  return new Promise((resolve) => {
    try {
      const mod = url.startsWith('https') ? require('https') : require('http');
      const req = mod.request(url, { method: 'HEAD' }, (res) => {
        res.resume();
        const len = Number(res.headers['content-length']);
        resolve(Number.isFinite(len) && len > 0 ? len : null);
      });
      req.on('error', () => resolve(null));
      req.setTimeout(8000, () => { req.destroy(); resolve(null); });
      req.end();
    } catch { resolve(null); }
  });
}

async function downloadAndStage(urlOrMap, shaOrMap, onProgress, exeNameOverride) {
  preflightEnvironment();
  const url = pickArch(urlOrMap);
  const expectedSha256 = pickArch(shaOrMap);
  if (!url) throw new Error('no update payload for this architecture (' + process.arch + ')');
  if (!/^https?:\/\//.test(url)) throw new Error('update url must be http(s)');
  if (!expectedSha256) throw new Error('update requires a sha256 for this architecture');
  const dir = stagingDir();
  fs.mkdirSync(dir, { recursive: true });
  // Disk-space preflight BEFORE any download/extract: a failed update must
  // leave the old install untouched. Peak usage is zip + extracted payload.
  const free = freeBytes(dir);
  const zipLen = await headContentLength(url);
  if (free != null) {
    const need = zipLen != null
      ? zipLen * 7 + 256 * 1024 * 1024
      : 1536 * 1024 * 1024; // unknown size: conservative floor
    if (free < need) throw new Error('insufficient disk space for update');
  }
  const zipPath = path.join(dir, 'update.zip');
  await downloadTo(url, zipPath, onProgress);
  if (expectedSha256) {
    const actual = await sha256File(zipPath);
    if (actual.toLowerCase() !== String(expectedSha256).toLowerCase()) {
      fs.rmSync(zipPath, { force: true });
      throw new Error('sha256 mismatch: expected ' + expectedSha256 + ' got ' + actual);
    }
  }
  const extracted = path.join(dir, 'extracted');
  await extractZip(zipPath, extracted);
  fs.rmSync(zipPath, { force: true });
  const pre = preflightStaged(extracted, exeNameOverride);
  return { root: extracted, kind: pre.kind };
}

function relaunchInto(staged) {
  const extractedRoot = typeof staged === 'string' ? staged : staged.root;
  if (process.platform === 'darwin') {
    // Swap the WHOLE .app bundle (execPath is Contents/MacOS/<exe> inside it).
    const exePath = process.execPath;
    const appBundle = exePath.slice(0, exePath.indexOf('.app/') + 4);
    const bak = appBundle + '.bak';
    const entries = fs.readdirSync(extractedRoot);
    const appName = entries.find((e) => e.endsWith('.app'));
    const stagedApp = path.join(extractedRoot, appName);
    const script = path.join(stagingDir(), 'swap-mac.sh');
    // No quarantine stripping: bytes we write never receive a quarantine xattr, and we
    // add none. Unsigned builds keep exactly the security posture they shipped with;
    // any Gatekeeper/signing limit is the app's own, surfaced by the OS at launch.
    fs.writeFileSync(script, [
      '#!/bin/sh',
      `n=0; while kill -0 ${process.pid} 2>/dev/null; do n=$((n+1)); [ $n -gt 90 ] && exit 1; sleep 1; done`,
      `rm -rf "${bak}"`,
      `mv "${appBundle}" "${bak}" 2>/dev/null && mv "${stagedApp}" "${appBundle}" 2>/dev/null`,
      `if [ ! -d "${appBundle}" ]; then rm -rf "${appBundle}"; cp -a "${stagedApp}" "${appBundle}"; fi`,
      // rollback when the swap produced no runnable bundle
      `if [ ! -d "${appBundle}/Contents/MacOS" ] && [ -d "${bak}/Contents/MacOS" ]; then rm -rf "${appBundle}"; mv "${bak}" "${appBundle}"; fi`,
      `/usr/bin/open -n "${appBundle}"`,
      'rm -f "$0"',
    ].join('\n'));
    fs.chmodSync(script, 0o755);
    const child = spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' });
    child.unref();
    app.quit();
    return;
  }
  const exePath = process.execPath;
  const appDir = path.dirname(exePath);
  const exeName = path.basename(exePath);
  let root = extractedRoot;
  const entries = fs.readdirSync(extractedRoot);
  if (entries.length === 1 && fs.statSync(path.join(extractedRoot, entries[0])).isDirectory()) {
    root = path.join(extractedRoot, entries[0]);
  }
  const cmd = writeSwapScript(root, appDir, exeName, process.pid);
  const child = spawn(cmd.file, cmd.args, { detached: true, stdio: 'ignore' });
  child.unref();
  app.quit();
}

// Health acknowledgment: a running new build removes the previous .bak beside
// the install root. Until a new build boots and calls this, the backup stays.
function cleanupStaleBackup() {
  const root = installRoot();
  if (!root) return;
  const bak = root + '.bak';
  try { if (fs.existsSync(bak)) fs.rmSync(bak, { recursive: true, force: true }); } catch {}
}

function registerIpc(ipcMain) {
  ipcMain.handle('update.downloadAndStage', (_e, url, sha256) => downloadAndStage(url, sha256));
  ipcMain.handle('update.relaunch', (_e, extractedRoot) => relaunchInto(extractedRoot));
  // Health gate: the sole backup is removed only after the renderer confirms a
  // user-visible healthy load (dictionary data rendered), never at process
  // startup. A build that crashes before readiness keeps its .bak.
  ipcMain.handle('update.confirmHealthy', () => cleanupStaleBackup());
}

module.exports = { registerIpc, downloadAndStage, extractZip, sha256File, writeSwapScript, cleanupStaleBackup };
