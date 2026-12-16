/* First-party usage tracking. Fire-and-forget: events queue in memory
 * and flush in small batches to /api/events. Never send message content
 * — only dimensions (source, band, kind, panel, key, durationMs…). */

type Props = Record<string, string | number | boolean | undefined>;

let queue: { event: string; props: Props }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  timer = null;
  if (!queue.length) return;
  const batch = queue;
  queue = [];
  const body = JSON.stringify({ events: batch });
  // keepalive so events aren't lost on navigation
  fetch("/api/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => {
    /* analytics is best-effort; never surface errors */
  });
}

export function track(event: string, props: Props = {}) {
  const clean: Props = {};
  for (const [k, v] of Object.entries(props)) if (v !== undefined) clean[k] = v;
  queue.push({ event, props: clean });
  if (queue.length >= 12) {
    flush();
  } else if (!timer) {
    timer = setTimeout(flush, 4000);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}
