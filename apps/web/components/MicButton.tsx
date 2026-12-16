"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createMicMeter,
  pickMime,
  transcribeBlob,
  type MicMeter,
} from "@/lib/dictation";

/* ============================================================
 * Say it instead of typing it: one button that records, stops,
 * transcribes, and hands the words back.
 *
 * Deliberately dumb about what the words MEAN: the caller decides.
 * ============================================================ */

type Phase = "idle" | "recording" | "working" | "error";

/** One microphone at a time, across every instance on the page. Two open mics
 * record the same words twice and file the answer under two different
 * questions. */
let activeMic: symbol | null = null;

export default function MicButton({
  onText,
  label = "Say it",
  hint,
  disabled,
  size = "small",
}: {
  /** the transcript, once there is one */
  onText: (text: string) => void | Promise<void>;
  label?: string;
  /** what to say, shown while recording */
  hint?: string;
  disabled?: boolean;
  size?: "small" | "big";
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const mimeRef = useRef("");
  const meterRef = useRef<MicMeter>(createMicMeter());
  const abortRef = useRef<AbortController | null>(null);
  const orbRef = useRef<HTMLDivElement | null>(null);
  const barsRef = useRef<HTMLDivElement | null>(null);
  /** the caller may unmount us mid-transcription; never setState after that */
  const aliveRef = useRef(true);
  /** identity for the page-wide single-mic lock */
  const idRef = useRef(Symbol("mic"));

  const releaseStream = useCallback(() => {
    meterRef.current.stop();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const finish = useCallback(async () => {
    releaseStream();
    if (activeMic === idRef.current) activeMic = null;
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const text = await transcribeBlob(chunksRef.current, mimeRef.current, ac.signal);
      if (!aliveRef.current) return;
      setPhase("idle");
      setSeconds(0);
      await onText(text);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      if (!aliveRef.current) return;
      setError(e instanceof Error ? e.message : "Something went wrong");
      setPhase("error");
    }

  }, [onText, releaseStream]);

  // Detach the handlers and stop the recorder BEFORE the tracks die: when every
  // track of a recording stream ends, the browser stops the recorder and fires
  // stop, so releasing the stream alone would transcribe (and bill) a recording
  // the person walked away from.
  useEffect(
    () => () => {
      aliveRef.current = false;
      if (activeMic === idRef.current) activeMic = null;
      const rec = recorderRef.current;
      if (rec) {
        rec.ondataavailable = null;
        rec.onstop = null;
        if (rec.state !== "inactive") rec.stop();
      }
      recorderRef.current = null;
      abortRef.current?.abort();
      releaseStream();
    },
    [releaseStream],
  );

  useEffect(() => {
    if (phase !== "recording") return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // paint the orb + waveform once they are on screen, and stop when they leave
  useEffect(() => {
    if (phase !== "recording" || !streamRef.current) return;
    const meter = meterRef.current;
    meter.start(streamRef.current, orbRef.current, barsRef.current);
    return () => meter.stop();
  }, [phase]);

  const start = async () => {
    if (activeMic && activeMic !== idRef.current) return;
    activeMic = idRef.current;
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // the person may have navigated away while the browser was asking: the
      // cleanup already ran, so nothing would ever stop this stream
      if (!aliveRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const mime = pickMime();
      mimeRef.current = mime;
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => e.data.size > 0 && chunksRef.current.push(e.data);
      rec.onstop = () => void finish();
      rec.start();
      recorderRef.current = rec;
      setSeconds(0);
      // the meter starts in an effect: the orb and the bars do not exist in the
      // DOM until this state change renders them, so here both refs are null
      setPhase("recording");
    } catch (e) {
      releaseStream();
      activeMic = null;
      const blocked =
        e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");
      setError(
        blocked
          ? "Microphone access was blocked. Allow the mic and try again."
          : "Recording isn't available in this browser. Type it instead.",
      );
      setPhase("error");
    }
  };

  const stop = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state === "inactive") return;
    setPhase("working");
    rec.stop(); // → finish()
  };

  if (phase === "recording" || phase === "working") {
    return (
      <div className={"micpane" + (size === "big" ? " big" : "")}>
        <div
          className={"vorb " + (phase === "recording" ? "listening" : "thinking")}
          ref={orbRef}
          onClick={phase === "recording" ? stop : undefined}
          role={phase === "recording" ? "button" : undefined}
          aria-label={phase === "recording" ? "Stop recording" : "Working"}
        >
          <span className="vorb-core" />
          <span className="vorb-ring" />
        </div>
        <div className="vwave" ref={barsRef} aria-hidden>
          {Array.from({ length: 28 }).map((_, i) => (
            <i key={i} />
          ))}
        </div>
        {phase === "recording" ? (
          <>
            <button className="small primary" onClick={stop}>
              Done ({seconds}s)
            </button>
            {hint && <span className="hint">{hint}</span>}
          </>
        ) : (
          <span className="hint">Writing that down…</span>
        )}
      </div>
    );
  }

  return (
    <div className="microw">
      <button className="small" onClick={() => void start()} disabled={disabled}>
        🎙 {label}
      </button>
      {phase === "error" && error && (
        <span className="hint" style={{ color: "var(--p1)" }}>
          {error}
        </span>
      )}
    </div>
  );
}
