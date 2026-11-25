'use strict';
/**
 * electron/backgroundHost.js — Electron wiring for background mode (contract v1 Phase A).
 * Decision logic lives in backgroundMode.js (unit-tested); this file owns Tray, window
 * close interception, login items, IPC and OS toasts.
 *
 * User-facing semantics:
 *  - Background mode ON (default OFF): closing the window hides it to the tray; toasts
 *    keep appearing; tray menu has explicit Open and Quit.
 *  - Background mode OFF: close quits, exactly as before.
 *  - Start at login (default OFF, separate opt-in): OS login item; a login-started
 *    instance with background mode on begins hidden in the tray.
 *  - Turning background mode OFF also clears the login item (contract §3.4).
 */
const { app, Tray, Menu, Notification, ipcMain, net } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const bm = require('./backgroundMode');

function initBackgroundHost({ getWindow, iconPath }) {
  const settings = bm.createSettingsStore(fs, path.join(app.getPath('userData'), 'background-settings.json'));
  const cursors = bm.createCursorStore(fs, path.join(app.getPath('userData'), 'notification-cursors.json'));
  let tray = null;
  let quitting = false;
  let hardwareId = '';

  // Login item, common for all three platforms (delta v2 §2.1): win32/darwin use Electron
  // login items; Linux uses an XDG autostart entry. Honors XDG_CONFIG_HOME so sandboxed
  // tests never touch anything outside it. The .desktop Exec carries --background so a
  // login-started instance begins hidden in the tray (startedAtLogin below).
  const autostartFile = () => path.join(
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
    'autostart', 'coptic-dictionary-linux.desktop');
  const applyLoginItem = () => {
    const want = !!settings.read().startAtLogin;
    if (process.platform === 'win32' || process.platform === 'darwin') {
      try { app.setLoginItemSettings({ openAtLogin: want }); } catch { /* best effort */ }
      return;
    }
    try {
      const file = autostartFile();
      if (want) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, [
          '[Desktop Entry]',
          'Type=Application',
          'Name=Coptic Khmi',
          `Exec="${process.execPath}" --background`,
          'Terminal=false',
          'X-GNOME-Autostart-enabled=true',
          '',
        ].join('\n'));
      } else {
        fs.rmSync(file, { force: true });
      }
    } catch { /* best effort */ }
  };

  const showWindow = () => {
    const w = getWindow();
    if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
  };

  // Toast only while the window is hidden; a visible window keeps the existing in-app modal.
  // Resolves true ONLY when the OS confirmed display ('show' event); false means "not
  // durably presented by us" — the poller then leaves the cursor unmarked so the message
  // is retried and, crucially, is never handed to the renderer as already-toasted.
  // show() returning without error does NOT prove visible delivery.
  // Session backoff: after 3 CONSECUTIVE failed attempts, stop trying OS toasts this
  // session (daemon-less hosts would otherwise retry a permanently-failing path every
  // round). Skipped/failed ids stay unmarked: the in-app modal still surfaces them.
  const toastBackoff = bm.createToastBackoff({ threshold: 3 });
  const maybeToast = (m) => new Promise((resolve) => {
    const w = getWindow();
    if (w && !w.isDestroyed() && w.isVisible()) { toastBackoff.record('deferred'); return resolve('deferred'); } // renderer modal owns presentation this session
    if (toastBackoff.shouldSkip()) {
      console.log(`[background] toast skipped (session backoff: ${toastBackoff.failures} consecutive failures; cursor unmarked, modal fallback preserved): ${m.id}`);
      return resolve(false);
    }
    console.log(`[background] toast attempt: ${m.id} (window=${w ? (w.isDestroyed() ? 'destroyed' : (w.isVisible() ? 'visible' : 'hidden')) : 'none'})`);
    if (w && w.isDestroyed()) console.log('[background] WARNING: window object destroyed while process alive');
    let settled = false;
    const done = (ok, why) => {
      if (settled) return;
      settled = true;
      toastBackoff.record(ok ? true : false);
      console.log(`[background] toast ${ok ? 'shown' : 'NOT shown'} (${why}): ${m.id}`);
      resolve(ok);
    };
    try {
      const n = new Notification({ title: m.title || 'ⲭⲏⲙⲓ', body: m.body });
      n.on('show', () => done(true, 'show event'));
      n.on('click', showWindow);
      n.on('error', (e) => done(false, 'error event: ' + (e && e.message)));
      n.on('failed', (e) => done(false, 'failed event: ' + (e && e.message)));
      n.show();
      setTimeout(() => done(false, 'no show event within 8s'), 8000);
    } catch (e) {
      done(false, 'constructor/show threw: ' + (e && e.message));
    }
  });

  const legacyPoller = bm.createPoller({
    fetchText: async () => { const r = await net.fetch(bm.LEGACY_FEED_URL); return r.text(); },
    parse: (text) => bm.legacyRowsToMessages(bm.parseGviz(text), hardwareId),
    cursorStore: cursors,
    onNotification: maybeToast,
  });
  const feedPoller = bm.FEED_TAB_ENABLED
    ? bm.createPoller({
        fetchText: async () => { const r = await net.fetch(bm.WEBPUSH_FEED_URL); return r.text(); },
        parse: (text) => bm.feedRowsToMessages(bm.parseGviz(text)),
        cursorStore: cursors,
        onNotification: maybeToast,
      })
    : null;

  const syncPolling = () => {
    const on = settings.read().backgroundMode;
    if (on) { legacyPoller.start(); if (feedPoller) feedPoller.start(); }
    else { legacyPoller.stop(); if (feedPoller) feedPoller.stop(); }
  };

  const ensureTray = () => {
    if (tray || !settings.read().backgroundMode) return;
    try {
      tray = new Tray(iconPath);
      tray.setToolTip('Coptic ⲭⲏⲙⲓ');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open', click: showWindow },
        { type: 'separator' },
        { label: 'Quit', click: () => { quitting = true; app.quit(); } },
      ]));
      tray.on('click', showWindow);
    } catch { tray = null; }
  };

  const attachWindow = (win) => {
    win.on('close', (e) => {
      if (!quitting && settings.read().backgroundMode) {
        e.preventDefault();
        ensureTray();
        win.hide();
        console.log(`[background] close intercepted: hidden (destroyed=${win.isDestroyed()}, visible=${win.isVisible()}, tray=${!!tray})`);
      } else {
        console.log(`[background] close NOT intercepted (quitting=${quitting}, backgroundMode=${settings.read().backgroundMode})`);
      }
    });
  };

  ipcMain.handle('background.getSettings', () => settings.read());
  ipcMain.handle('background.setBackgroundMode', (_e, on) => {
    const enable = !!on;
    const s = settings.write(enable
      ? { backgroundMode: true }
      : { backgroundMode: false, startAtLogin: false }); // contract §3.4
    applyLoginItem();
    syncPolling();
    if (enable) ensureTray(); else if (tray) { tray.destroy(); tray = null; }
    return s;
  });
  ipcMain.handle('background.setStartAtLogin', (_e, on) => {
    const s = settings.write({ startAtLogin: !!on });
    applyLoginItem();
    return s;
  });
  ipcMain.handle('background.registerHardwareId', (_e, id) => { hardwareId = String(id || ''); return true; });
  // Renderer->main dedup: ids the in-app modal already showed (renderer msg_ format) are
  // marked in the toaster cursor so they never reappear as toasts.
  ipcMain.handle('background.seedShownIds', (_e, ids) => {
    if (!Array.isArray(ids)) return false;
    for (const id of ids.slice(-60)) {
      const s = String(id || '');
      if (s.startsWith('msg_')) cursors.mark('legacy_' + s.slice(4));
    }
    return true;
  });
  // Renderer dedup handoff: legacy ids already toasted, translated to the renderer's msg_ format.
  ipcMain.handle('background.getToastedLegacyIds', () =>
    cursors.list().filter((id) => id.startsWith('legacy_')).map((id) => 'msg_' + id.slice('legacy_'.length))
  );

  app.on('before-quit', () => { quitting = true; });
  // macOS (delta v2 §2.2): clicking the dock icon must restore a hidden window; no 'close'
  // event fires on dock click. 'activate' only fires on macOS, so this is a no-op elsewhere.
  app.on('activate', showWindow);

  let wasOpenedAtLogin = false;
  try {
    if ((process.platform === 'win32' || process.platform === 'darwin') && app.getLoginItemSettings) {
      wasOpenedAtLogin = !!app.getLoginItemSettings().wasOpenedAtLogin;
    }
  } catch { /* ignore */ }
  const startedAtLogin = settings.read().backgroundMode &&
    (wasOpenedAtLogin || process.argv.includes('--background'));

  applyLoginItem();
  syncPolling();
  if (startedAtLogin) ensureTray();

  return { attachWindow, startedAtLogin };
}

module.exports = { initBackgroundHost };
