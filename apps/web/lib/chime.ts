/* A short two-note chime, made in the browser: no audio file to load. The
 * context is created on the first key or click that turns sound on, because
 * browsers start audio only after a gesture; later chimes reuse it. */

let ctx: AudioContext | null = null;

export function chime(): void {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    const t0 = ctx.currentTime;
    [880, 1318.5].forEach((hz, i) => {
      const at = t0 + i * 0.13;
      const osc = ctx!.createOscillator();
      const gain = ctx!.createGain();
      osc.type = "sine";
      osc.frequency.value = hz;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.18, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
      osc.connect(gain).connect(ctx!.destination);
      osc.start(at);
      osc.stop(at + 0.3);
    });
  } catch {
    /* no audio here (an old browser, a test runner): the popup still says it */
  }
}
