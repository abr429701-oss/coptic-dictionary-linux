'use strict';
/**
 * electron/notifications.js — isolated Android-parity notification scheduler
 * for the Electron main process. See electron-notification-scheduler-design.md.
 *
 * Two duties:
 *  1) Scheduled local notifications (daily word, coptic month/year, gregorian
 *     new year, retention, learning reminder) synced from the renderer.
 *  2) showOnce(): one-shot native OS notifications for sheet-originated admin
 *     messages received by the renderer while the app runs, deduped by message
 *     id across restarts, so an admin send reaches a real OS notification and
 *     not only the in-app modal.
 *
 * Dependency-injected for tests: Notification, powerMonitor, timers, now(),
 * storage file path. No backend, startup (login item), or tray behavior here.
 *
 * Renderer contract (IPC):
 *   "notifications.syncSchedule" -> items[] { id, type, fireAt, title, body, entryId? }
 *   "notifications.showOnce"     -> { id, title, body }
 * Click routing: onOpen({ id, type, entryId? }) — validated payload only;
 * this module never opens files or URLs supplied by the renderer.
 */

const fs = require('fs');
const path = require('path');

const MAX_TIMER_MS = 0x7fffffff; // ~24.8 days: setTimeout overflows above this
const GRACE_MS = 3 * 60 * 60 * 1000; // missed items fire late only within 3h
const MAX_ITEMS = 500;
const MAX_SHOWN_IDS = 50; // matches the app's modal dedupe window (last 20) with headroom
const TYPES = new Set([
  'daily_word',
  'coptic_month_start',
  'gregorian_new_year',
  'retention',
  'learning_reminder',
  'update',
  'sheet_message',
]);

function validateItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.length > 0 && raw.id.length <= 128 ? raw.id : null;
  const type = TYPES.has(raw.type) ? raw.type : null;
  const fireAt = typeof raw.fireAt === 'number' && Number.isFinite(raw.fireAt) ? raw.fireAt : null;
  const title = typeof raw.title === 'string' && raw.title.length <= 120 ? raw.title : null;
  const body = typeof raw.body === 'string' && raw.body.length <= 4000 ? raw.body : null;
  if (!id || !type || fireAt === null || title === null || body === null) return null;
  const item = { id, type, fireAt, title, body };
  if (typeof raw.entryId === 'string' && raw.entryId.length <= 64) item.entryId = raw.entryId;
  return item;
}

function validateShowOnce(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.length > 0 && raw.id.length <= 128 ? raw.id : null;
  const title = typeof raw.title === 'string' && raw.title.length <= 120 ? raw.title : null;
  const body = typeof raw.body === 'string' && raw.body.length <= 4000 ? raw.body : null;
  if (!id || title === null || body === null) return null;
  return { id, title, body };
}

class NotificationScheduler {
  /**
   * @param {object} deps
   * @param {(opts:{title:string,body:string}) => {show():void, on(ev:'click', cb:()=>void):void}} deps.NotificationImpl
   * @param {()=>boolean} [deps.isSupported] Notification.isSupported equivalent; default true
   * @param {{on(ev:'resume', cb:()=>void):void}} [deps.powerMonitor]
   * @param {()=>void} [deps.focusWindow]
   * @param {(payload:{id:string,type:string,entryId?:string})=>void} [deps.onOpen]
   * @param {string} deps.storageFile absolute path of the persisted schedule JSON
   * @param {()=>number} [deps.now]
   * @param {typeof setTimeout} [deps.setTimeoutFn]
   * @param {typeof clearTimeout} [deps.clearTimeoutFn]
   */
  constructor(deps) {
    if (!deps || typeof deps.NotificationImpl !== 'function') throw new Error('NotificationImpl required');
    if (typeof deps.storageFile !== 'string' || !deps.storageFile) throw new Error('storageFile required');
    this.NotificationImpl = deps.NotificationImpl;
    this.isSupported = typeof deps.isSupported === 'function' ? deps.isSupported : () => true;
    this.powerMonitor = deps.powerMonitor || null;
    this.focusWindow = deps.focusWindow || null;
    this.onOpen = deps.onOpen || null;
    this.storageFile = deps.storageFile;
    this.now = deps.now || Date.now;
    this.setTimeoutFn = deps.setTimeoutFn || setTimeout;
    this.clearTimeoutFn = deps.clearTimeoutFn || clearTimeout;
    this.items = [];       // validated schedule, sorted by fireAt
    this.shownIds = [];    // showOnce dedupe window, persisted
    this.timer = null;
    this.loadPersisted();
    if (this.powerMonitor && typeof this.powerMonitor.on === 'function') {
      this.powerMonitor.on('resume', () => this.scanAndArm());
    }
    this.scanAndArm(); // catch items missed while quit/asleep
  }

  loadPersisted() {
    try {
      const raw = fs.readFileSync(this.storageFile, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed && parsed.items) ? parsed.items : [];
      this.items = list.map(validateItem).filter(Boolean).sort((a, b) => a.fireAt - b.fireAt);
      const shown = Array.isArray(parsed && parsed.shownIds) ? parsed.shownIds : [];
      this.shownIds = shown.filter((s) => typeof s === 'string' && s.length <= 128).slice(-MAX_SHOWN_IDS);
    } catch {
      this.items = [];       // missing or corrupt file: start clean, never crash startup
      this.shownIds = [];
    }
  }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.storageFile), { recursive: true });
      const tmp = this.storageFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ items: this.items, shownIds: this.shownIds }));
      fs.renameSync(tmp, this.storageFile); // atomic replace
    } catch { /* persistence failure must never break notifications */ }
  }

  /** Renderer IPC entry: replace the whole schedule with validated items. */
  syncSchedule(rawItems) {
    const list = Array.isArray(rawItems) ? rawItems.slice(0, MAX_ITEMS) : [];
    this.items = list.map(validateItem).filter(Boolean).sort((a, b) => a.fireAt - b.fireAt);
    this.persist();
    this.scanAndArm();
    return { accepted: this.items.length, rejected: list.length - this.items.length };
  }

  /**
   * Renderer IPC entry: show a one-shot OS notification for a sheet-originated
   * admin message. Deduped by id across restarts; the same event never
   * notifies twice, even after app reload.
   */
  showOnce(raw) {
    const msg = validateShowOnce(raw);
    if (!msg) return { shown: false, reason: 'invalid' };
    if (this.shownIds.includes(msg.id)) return { shown: false, reason: 'duplicate' };
    this.shownIds = [...this.shownIds, msg.id].slice(-MAX_SHOWN_IDS);
    this.persist();
    this.fire({ id: msg.id, type: 'sheet_message', title: msg.title, body: msg.body });
    return { shown: true };
  }

  /** Fire due (or recently missed) items, drop stale ones, arm the next timer. */
  scanAndArm() {
    const now = this.now();
    const remaining = [];
    for (const item of this.items) {
      const lateBy = now - item.fireAt;
      if (lateBy < 0) { remaining.push(item); continue; }   // future
      if (lateBy <= GRACE_MS) this.fire(item);               // due or recently missed
      // else: stale (missed by more than the grace window) -> consumed silently
    }
    this.items = remaining;
    this.persist();
    this.armNext();
  }

  fire(item) {
    if (!this.isSupported()) return; // OS notifications unavailable: no crash, no fake delivery
    const notification = new this.NotificationImpl({ title: item.title, body: item.body });
    notification.on('click', () => {
      if (this.focusWindow) {
        try { this.focusWindow(); } catch { /* window may be gone */ }
      }
      if (this.onOpen) {
        const payload = { id: item.id, type: item.type };
        if (item.entryId) payload.entryId = item.entryId;
        this.onOpen(payload);
      }
    });
    notification.show();
  }

  armNext() {
    if (this.timer) { this.clearTimeoutFn(this.timer); this.timer = null; }
    if (this.items.length === 0) return;
    const delay = Math.max(0, this.items[0].fireAt - this.now());
    // Cap at MAX_TIMER_MS: long-range items (e.g. 5-year Gregorian new year)
    // wait in the persisted schedule and are re-armed at each capped wake.
    const capped = Math.min(delay, MAX_TIMER_MS);
    this.timer = this.setTimeoutFn(() => { this.timer = null; this.scanAndArm(); }, capped);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  dispose() {
    if (this.timer) { this.clearTimeoutFn(this.timer); this.timer = null; }
  }
}

module.exports = { NotificationScheduler, validateItem, validateShowOnce, MAX_TIMER_MS, GRACE_MS, TYPES };
