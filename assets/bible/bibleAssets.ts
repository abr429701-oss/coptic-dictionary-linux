// Desktop: Bible JSON files are served from /bible/<folder>/<file>.json (see public/bible), loaded on demand.
import manifest from '../../utils/bibleManifest.json';
export const BIBLE_MANIFEST: Record<string, Record<string, string>> = manifest as any;

// The Tauri shell exposes an in-process IPC channel (window.__TAURI__) that works
// with no network at all. WebView2/Chromium can refuse even loopback HTTP when the
// system reports offline, which made the bundled Bible render empty without
// internet. Prefer IPC when present; fall back to the local HTTP server (Electron).
async function readViaTauriIpc(rel: string): Promise<any | null> {
  try {
    const t = (window as any).__TAURI__;
    const invoke = t?.core?.invoke ?? t?.invoke;
    if (typeof invoke !== 'function') return null;
    const text = await invoke('khmi_bible_read', { rel });
    if (typeof text !== 'string' || text.length === 0) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function loadBibleBook(lang: string, bookId: number): Promise<any> {
  const p = BIBLE_MANIFEST[lang]?.[String(bookId)];
  if (!p) return null;
  const viaIpc = await readViaTauriIpc(p);
  if (viaIpc != null) return viaIpc;
  try {
    const r = await fetch('/bible/' + p.split('/').map(encodeURIComponent).join('/'));
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}
