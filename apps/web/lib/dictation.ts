/* ============================================================
 * Speaking to the app: the recorder, the live mic meter and the
 * trip to transcription.
 *
 * It knows nothing about who is asking or what the words are for.
 * The parts that are easy to get wrong live here once: the codec
 * negotiation, the unmount order, and the silence check.
 * ============================================================ */

/** Below this a recording is a click, a breath, or a closed mic — never words.
 * Transcribing it costs money and answers with nonsense. */
export const MIN_AUDIO_BYTES = 1200;

/**
 * Parse a fetch Response defensively: a gateway timeout or crash returns an
 * empty/HTML body, and res.json() then throws the useless "Unexpected end of
 * JSON input". Surface something actionable instead.
 */
async function safeJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (text) {
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* fall through to the status-based error */
    }
  }
  if (res.status === 504 || res.status === 502 || res.status === 408) {
    throw new Error(
      "The AI took too long to answer — try again (it usually works on the second run).",
    );
  }
  throw new Error(`Server returned an invalid response (HTTP ${res.status}) — try again.`);
}

/** The first container this browser will actually record. Safari answers mp4. */
export function pickMime(): string {
  const cands = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
  for (const m of cands) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

export interface MicMeter {
  /** paint the orb + bars from the live signal until stop() */
  start: (
    stream: MediaStream,
    orb: HTMLElement | null,
    bars: HTMLElement | null,
  ) => void;
  /** release the animation frame and the audio context */
  stop: () => void;
}

/**
 * Read the mic in real time and paint the orb + waveform straight onto the DOM
 * (a CSS var and bar transforms) — the responsive "it is hearing me" feel, with
 * no React re-render per frame.
 */
export function createMicMeter(): MicMeter {
  let raf: number | null = null;
  let actx: AudioContext | null = null;
  const stop = () => {
    if (raf != null) cancelAnimationFrame(raf);
    raf = null;
    actx?.close().catch(() => {});
    actx = null;
  };
  return {
    stop,
    start(stream, orb, bars) {
      try {
        const AC =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        actx = new AC();
        void actx.resume();
        const analyser = actx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.75;
        actx.createMediaStreamSource(stream).connect(analyser);
        const freq = new Uint8Array(analyser.frequencyBinCount);
        const loop = () => {
          analyser.getByteFrequencyData(freq);
          let sum = 0;
          for (let i = 0; i < freq.length; i++) sum += freq[i] * freq[i];
          const level = Math.min(1, (Math.sqrt(sum / freq.length) / 255) * 2.4);
          orb?.style.setProperty("--level", level.toFixed(3));
          if (bars) {
            const n = bars.children.length;
            for (let i = 0; i < n; i++) {
              const v = freq[Math.floor((i / n) * freq.length)] / 255;
              (bars.children[i] as HTMLElement).style.transform =
                `scaleY(${(0.12 + v * 0.88).toFixed(3)})`;
            }
          }
          raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);
      } catch {
        /* Web Audio unavailable — the orb still breathes on its own */
      }
    },
  };
}

/** Thrown when the recording holds no speech, so the caller can say so without
 * treating it as a failure. */
export class NoAudioError extends Error {}

/**
 * Send one recording to transcription and return the words. Callers own the
 * AbortController: closing the surface has to stop a request that is already in
 * flight, or the answer lands on a component nobody is looking at.
 */
export async function transcribeBlob(
  chunks: Blob[],
  mime: string,
  signal: AbortSignal,
): Promise<string> {
  const blob = new Blob(chunks, { type: mime || "audio/webm" });
  if (blob.size < MIN_AUDIO_BYTES) {
    throw new NoAudioError("Didn't catch any audio — try again and speak a bit longer.");
  }
  const fd = new FormData();
  fd.append("audio", blob, "command.webm");
  const res = await fetch("/api/ai/transcribe", { method: "POST", body: fd, signal });
  const json = await safeJson(res);
  if (!res.ok) throw new Error(String(json.error ?? "transcription failed"));
  const text = String(json.text ?? "").trim();
  if (!text) throw new NoAudioError("Couldn't make out any words. Try again.");
  return text;
}
