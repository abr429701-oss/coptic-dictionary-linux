'use strict';
/**
 * electron/preload.js — minimal, audited bridge between the renderer and the
 * main-process notification scheduler. contextIsolation is ON; this is the
 * ONLY surface the renderer gets. It exposes no file system, no shell, no
 * generic IPC — exactly three notification operations with payloads validated
 * again in the main process (electron/notifications.js).
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('khmiUpdate', {
  // download update zip, verify sha256 when given, extract to staging
  downloadAndStage: (url, sha256) => ipcRenderer.invoke('update.downloadAndStage', url, sha256),
  // swap staged build over the install dir and relaunch
  relaunch: (extractedRoot) => ipcRenderer.invoke('update.relaunch', extractedRoot),
  confirmHealthy: () => ipcRenderer.invoke('update.confirmHealthy'),
  // real build architecture for per-arch update feed resolution in renderer
  arch: process.arch,
});

contextBridge.exposeInMainWorld('khmiBackground', {
  getSettings: () => ipcRenderer.invoke('background.getSettings'),
  setBackgroundMode: (on) => ipcRenderer.invoke('background.setBackgroundMode', !!on),
  setStartAtLogin: (on) => ipcRenderer.invoke('background.setStartAtLogin', !!on),
  registerHardwareId: (id) => ipcRenderer.invoke('background.registerHardwareId', String(id || '')),
  getToastedLegacyIds: () => ipcRenderer.invoke('background.getToastedLegacyIds'),
  seedShownIds: (ids) => ipcRenderer.invoke('background.seedShownIds', ids),
});

contextBridge.exposeInMainWorld('khmiNotifications', {
  // items[] -> { accepted, rejected }; items validated in main
  syncSchedule: (items) => ipcRenderer.invoke('notifications.syncSchedule', items),
  // { id, title, body } -> { shown, reason? }; deduped by id in main
  showOnce: (msg) => ipcRenderer.invoke('notifications.showOnce', msg),
  // subscribe to OS-notification clicks: cb({ id, type, entryId? }); returns unsubscribe
  onOpen: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('khmi-notification-open', listener);
    return () => ipcRenderer.removeListener('khmi-notification-open', listener);
  },
});
