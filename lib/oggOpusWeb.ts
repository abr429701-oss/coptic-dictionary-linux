// Older iPhones (iOS 16 and earlier, e.g. iPhone 8 Plus) cannot play Ogg/Opus in <audio>.
// The audio library is Ogg/Opus, so on those browsers it is decoded in JS/WASM to a WAV
// blob, which every browser plays. The decoder is only loaded when needed.

export function canPlayOggOpusNatively(): boolean {
  try {
    if (typeof Audio === "undefined") return false;
    const a = new Audio();
    return !!(a.canPlayType('audio/ogg; codecs="opus"') || a.canPlayType("audio/ogg"));
  } catch {
    return false;
  }
}

let decoderPromise: Promise<any> | null = null;
function getDecoder(): Promise<any> {
  if (!decoderPromise) {
    decoderPromise = import("ogg-opus-decoder").then(async (m: any) => {
      const dec = new m.OggOpusDecoder();
      await dec.ready;
      return dec;
    }).catch((e) => { decoderPromise = null; throw e; });
  }
  return decoderPromise;
}

// Start downloading the decoder early so it is cached by the service worker for offline use.
export function warmOggOpusDecoder(): void {
  if (typeof window === "undefined" || canPlayOggOpusNatively()) return;
  void getDecoder().catch(() => undefined);
}

function pcmToWav(channels: Float32Array[], sampleRate: number): Blob {
  const nCh = channels.length;
  const len = channels[0]?.length ?? 0;
  const buffer = new ArrayBuffer(44 + len * nCh * 2);
  const v = new DataView(buffer);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i += 1) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + len * nCh * 2, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nCh, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * nCh * 2, true);
  v.setUint16(32, nCh * 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, len * nCh * 2, true);
  let o = 44;
  for (let i = 0; i < len; i += 1) {
    for (let c = 0; c < nCh; c += 1) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/** Decodes an Ogg/Opus file (blob: or http URL) and returns a playable WAV blob URL. */
export async function decodeOggOpusToWavUrl(src: string): Promise<string> {
  const res = await fetch(src);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const dec = await getDecoder();
  await dec.reset();
  const out = await dec.decodeFile(bytes);
  return URL.createObjectURL(pcmToWav(out.channelData, out.sampleRate));
}
