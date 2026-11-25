'use strict';
/**
 * electron/backgroundMode.js — close-to-tray background mode + login start + feed toaster.
 * Contract: desktop-closed-notifications-contract v1 (Phase A). All Electron APIs are
 * injected so the decision logic is unit-testable in plain node.
 *
 * Definitions (contract §1):
 *  - Window closed, process alive: covered — window hides, tray stays, toasts appear.
 *  - Fully exited: NOT covered (needs an OS push service — separate qualification).
 *  - Boot/login: opt-in only, never enabled silently.
 *
 * Feed sources: the LIVE legacy KHMI_NOFICATION tab (broadcast + hardware-id-targeted rows,
 * the same read the renderer already makes) works today. The KHMI_WEBPUSH_FEED tab reader is
 * present behind WEBPUSH_FEED_ENABLED=false until the held backend deploys.
 */

const FEED_TAB_ENABLED = false; // flip to true when the worker ships KHMI_WEBPUSH_FEED
const SHEET_ID = '1kZKjF2KDsGT0HslGSenN-pDTzx4FpX0QDPqX0ZOnriY';
// Test hook: OS-behavior qualification points the READ-ONLY feed fetch at a local fixture.
// Production builds never set this; it can only change where messages are READ from.
const LEGACY_FEED_URL = process.env.KHMI_LEGACY_FEED_URL ||
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&sheet=KHMI_NOFICATION&range=A:F&headers=0`;
const WEBPUSH_FEED_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&sheet=KHMI_WEBPUSH_FEED&range=A:E&headers=0`;
const POLL_MS = 10_000;
const MAX_CURSORS = 200;

// ---------- settings store (userData JSON) ----------
function createSettingsStore(fs, file) {
  let cache = null;
  const read = () => {
    if (cache) return cache;
    try { cache = { backgroundMode: false, startAtLogin: false, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; }
    catch { cache = { backgroundMode: false, startAtLogin: false }; }
    return cache;
  };
  const write = (patch) => {
    cache = { ...read(), ...patch };
    fs.writeFileSync(file, JSON.stringify(cache, null, 2));
    return cache;
  };
  return { read, write };
}

// ---------- cursor store: ids already toasted ----------
function createCursorStore(fs, file) {
  let ids = null;
  const read = () => {
    if (ids) return ids;
    try { ids = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { ids = []; }
    if (!Array.isArray(ids)) ids = [];
    return ids;
  };
  const has = (id) => read().includes(id);
  const mark = (id) => {
    const cur = read();
    if (!cur.includes(id)) cur.push(id);
    while (cur.length > MAX_CURSORS) cur.shift();
    try { fs.writeFileSync(file, JSON.stringify(cur)); } catch { /* best effort */ }
  };
  const list = () => read().slice();
  return { has, mark, list };
}

// ---------- gviz parsing (mirrors the renderer's legacy read + contract §3.3 feed shape) ----------
function parseGviz(text) {
  try {
    const json = JSON.parse(String(text).replace(/^[^{]+/, '').replace(/\);?$/, ''));
    return (json && json.table && json.table.rows) || [];
  } catch { return []; }
}

// Legacy tab rows -> [{ id, title, body }] newest-first. Row cols: A ts, B hardware_id,
// C/D ?, E individual msg, F broadcast msg (same positions as the renderer's checkSheet).
function legacyRowsToMessages(rows, hardwareId) {
  const out = [];
  for (let i = rows.length - 1; i >= 1; i--) {
    const c = rows[i] && rows[i].c;
    if (!c) continue;
    const rowHw = String((c[1] && c[1].v) ?? '');
    const individual = (c[4] && c[4].v) != null ? String(c[4].v).trim() : '';
    const broadcast = (c[5] && c[5].v) != null ? String(c[5].v).trim() : '';
    let msg = '';
    if (broadcast && broadcast !== 'null') msg = broadcast;
    else if (hardwareId && rowHw === hardwareId && individual && individual !== 'null') msg = individual;
    if (!msg) continue;
    out.push({ id: `legacy_${msg.length}_${msg.slice(0, 20)}`, title: 'ⲭⲏⲙⲓ', body: msg });
  }
  return out;
}

// Feed tab rows -> [{ id, title, body }] newest-first. Cols: A feed_id B title C message
// D language E created_at. NOTE: no targeting column — BROADCAST-SHAPED. Audience semantics
// to be confirmed with the push owner before enabling (see report).
function feedRowsToMessages(rows) {
  const out = [];
  for (let i = rows.length - 1; i >= 1; i--) {
    const c = rows[i] && rows[i].c;
    if (!c) continue;
    const id = String((c[0] && c[0].v) ?? '').trim();
    if (!id || id === 'feed_id') continue;
    out.push({ id: `feed_${id}`, title: String((c[1] && c[1].v) ?? 'ⲭⲏⲙⲓ'), body: String((c[2] && c[2].v) ?? '') });
  }
  return out;
}


// ---------- toast backoff (session-scoped) ----------
// After `threshold` CONSECUTIVE failed toast attempts, stop attempting OS toasts for the
// rest of this process lifetime. Failed ids are NEVER cursor-marked (the poller contract
// already guarantees that), so the in-app modal remains the guaranteed delivery surface;
// this only stops hammering a permanently-failing Notification path (e.g. a Linux host
// with no notification daemon). Any confirmed 'show' (true) or a visible window owning
// presentation ('deferred') resets the counter.
function createToastBackoff({ threshold = 3 } = {}) {
  let consecutiveFailures = 0;
  return {
    record(outcome) {
      if (outcome === false) consecutiveFailures++;
      else consecutiveFailures = 0; // true or 'deferred'
    },
    shouldSkip() { return consecutiveFailures >= threshold; },
    get failures() { return consecutiveFailures; },
  };
}

// ---------- isolated poller (contract §3.3): { fetchText, cursorStore, onNotification } ----------
// prime (default true): the FIRST tick only seeds the cursor with everything currently in
// the sheet and presents nothing. Without this, enabling background mode would replay the
// newest stored row (today: a stale bulk notice) as a fresh toast. Messages arriving while
// the app was fully off are still surfaced by the renderer's own modal on next open.
// onNotification result contract:
//   true       -> durably presented by the toaster; cursor marked, id joins the renderer handoff
//   'deferred' -> another surface owns it this session (visible window's modal); skipped for
//                 the rest of THIS process lifetime without being recorded as toasted
//   false      -> not delivered; stays unseen and is retried next round
function createPoller({ fetchText, parse, cursorStore, onNotification, prime = true }) {
  let timer = null;
  let inFlight = false;
  let primed = !prime;
  const deferred = new Set();
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const messages = await parse(await fetchText());
      if (!primed) {
        primed = true;
        for (const m of messages) cursorStore.mark(m.id);
        return;
      }
      for (const m of messages) {
        if (cursorStore.has(m.id) || deferred.has(m.id)) continue;
        if (m.body) {
          const presented = await onNotification(m);
          if (presented === true) cursorStore.mark(m.id);
          else if (presented === 'deferred') deferred.add(m.id);
          // false: leave unseen, retry next round
        } else {
          cursorStore.mark(m.id); // empty body: nothing to present, do not retry forever
        }
        break; // newest unseen only per round, consistent with the in-app UX
      }
    } catch { /* network/parse failures are silent; next round retries */ }
    finally { inFlight = false; }
  };
  return {
    start() { if (!timer) { tick(); timer = setInterval(tick, POLL_MS); if (timer.unref) timer.unref(); } },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    tick, // exposed for tests
  };
}

module.exports = {
  FEED_TAB_ENABLED, LEGACY_FEED_URL, WEBPUSH_FEED_URL, POLL_MS,
  createSettingsStore, createCursorStore,
  parseGviz, legacyRowsToMessages, feedRowsToMessages, createPoller, createToastBackoff,
};
