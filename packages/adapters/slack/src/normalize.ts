import type { MsgFile } from "@mission-control/core";

export function tsToMs(ts: string): number {
  return Math.round(parseFloat(ts) * 1000);
}

/** A message that shares files arrives with subtype "file_share" — the one
 * subtype that is a real human message, not channel noise. Skipping all
 * subtypes would silently drop every shared file. */
export function isHumanSubtype(subtype: string | undefined): boolean {
  return !subtype || subtype === "file_share" || subtype === "thread_broadcast";
}

/** Slack renders its own previews and they are ALWAYS a PNG or JPEG, even when
 * the upload is a HEIC screenshot that most browsers cannot decode. Take the
 * biggest one Slack actually produced; the set varies per file. */
const THUMB_KEYS = [
  "thumb_1024",
  "thumb_960",
  "thumb_800",
  "thumb_720",
  "thumb_480",
  "thumb_360",
  // a video's poster frame. Last: it exists only on clips, and a video that
  // also has real thumbs should use the biggest one as its poster.
  "thumb_video",
] as const;

function thumbUrl(f: Record<string, unknown>): string | undefined {
  for (const key of THUMB_KEYS) {
    const v = f[key];
    if (typeof v === "string" && v.startsWith("https://")) return v;
  }
  return undefined;
}

/** A playable URL for a shared video, or nothing when the file is not one.
 *
 * Prefers Slack's own transcode: `mp4` is H.264 whatever the upload was, and a
 * .mov recorded on a phone can carry HEVC that Chrome refuses to decode — the
 * same trap thumbUrl avoids for HEIC screenshots. url_private is the fallback,
 * which covers a plain mp4 upload Slack never re-encoded. */
function videoUrl(f: Record<string, unknown>): string | undefined {
  for (const key of ["mp4", "mp4_low"] as const) {
    const v = f[key];
    if (typeof v === "string" && v.startsWith("https://")) return v;
  }
  const mime = typeof f.mimetype === "string" ? f.mimetype : "";
  const priv = typeof f.url_private === "string" ? f.url_private : "";
  if (/^video\//i.test(mime) && priv.startsWith("https://")) return priv;
  return undefined;
}

/** Raw Slack file objects → MsgFile refs. Tolerant: Slack's file shape is
 * only partially typed, and deleted files linger as "tombstone" stubs. */
export function fileRefs(raw: unknown): MsgFile[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: MsgFile[] = [];
  for (const f of raw as {
    name?: string;
    title?: string;
    mimetype?: string;
    size?: number;
    permalink?: string;
    url_private?: string;
    mode?: string;
    [thumb: string]: unknown;
  }[]) {
    if (!f || f.mode === "tombstone") continue;
    const url = f.permalink ?? f.url_private;
    if (!url) continue;
    out.push({
      name: f.name || f.title || "file",
      url,
      ...(f.url_private ? { privateUrl: f.url_private } : {}),
      ...(thumbUrl(f) ? { thumbUrl: thumbUrl(f) } : {}),
      ...(videoUrl(f) ? { videoUrl: videoUrl(f) } : {}),
      ...(f.mimetype ? { mimetype: f.mimetype } : {}),
      ...(typeof f.size === "number" ? { size: f.size } : {}),
    });
  }
  return out.length ? out : undefined;
}
