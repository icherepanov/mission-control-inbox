"use client";

import type { FeedCard } from "@/lib/types";
import { isAutomated } from "../IssueBody";

/* ================= card helpers (reference semantics) ================= */

/** a bot / integration author, not a person */
export const isAutomatedAuthor = isAutomated;

/** Did this touch start inside something that scrolls horizontally (a code
 * block, a wide table, the image strip)? A finger dragging THAT is scrolling
 * content, and must not dismiss the card mid-read. */
export function inHorizontalScroller(start: EventTarget | null, stop: HTMLElement): boolean {
  let el = start instanceof HTMLElement ? start : null;
  while (el && el !== stop) {
    // geometry alone isn't enough: an ellipsized label overflows without
    // scrolling, and treating it as a scroller would kill every swipe
    if (el.scrollWidth > el.clientWidth + 4) {
      const ox = getComputedStyle(el).overflowX;
      if (ox === "auto" || ox === "scroll") return true;
    }
    el = el.parentElement;
  }
  return false;
}

/** Image types a browser will actually paint. HEIC/HEIF (macOS screenshots),
 * TIFF and friends are images that render nowhere, and SVG is script. */
export const BROWSER_IMAGE_RE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;

/** Someone else's RSVP echo — "Accepted: Standup @ …". Nothing to answer. */
const RSVP_ECHO_RE = /^(accepted|declined|tentatively accepted)\s*:/i;
/** Fallback for cards swept before the sweep started flagging .ics threads.
 * Google writes this prefix in the ORGANIZER's language, which is exactly why
 * the flag exists: this covers a few common languages, add yours if needed. */
const INVITE_SUBJECT_RE =
  /^(re:\s*)?(updated\s+|обновл\S*\s+)?(invitation|invite|приглашение|einladung|invitación|convite)\s*:/i;

/** Is it worth asking the server to parse this thread's calendar payload? */
export function looksLikeInvite(c: FeedCard): boolean {
  if (c.source !== "gmail") return false;
  if (RSVP_ECHO_RE.test(c.title)) return false;
  return c.sourceMeta.hasIcs === true || INVITE_SUBJECT_RE.test(c.title);
}


/** How many messages the collapsed view will show before "Show earlier" takes
 * over. The tail is 3; a thread where several messages shared files can push
 * past that, and this keeps the card from turning into the whole channel. */
export const PREVIEW_MAX = 6;

/** "[file: shot.png]" (Slack) and "[img]" (Linear) mark an attachment inside the
 * text. Once the attachment itself renders under the message, the marker is
 * noise: "Here is the new header. [file: header-v2.png] [file: menu.png]". */
export function stripFileMarks(text: string): string {
  return text.replace(/[ \t]*\[(?:file:[^\]]*|img)\]/gi, "").replace(/[ \t]+$/gm, "");
}

/** Links in a card open in a new tab: one behaviour for every link. */
function openLink(url: string): void {
  window.open(url.replace(/&amp;/g, "&"), "_blank", "noopener");
}

export function interceptLink(e: React.MouseEvent) {
  // stopPropagation, not just preventDefault: the chat block has its own
  // handler and the card root has another, so a chip inside a message bubble
  // would be handled twice and open the file in two tabs
  const a = (e.target as HTMLElement).closest("a[data-link]");
  if (a) {
    e.preventDefault();
    e.stopPropagation();
    openLink((a as HTMLAnchorElement).dataset.link!);
    return;
  }
  const ext = (e.target as HTMLElement).closest("[data-ext]");
  if (ext) {
    e.preventDefault();
    e.stopPropagation();
    window.open((ext as HTMLElement).dataset.ext!.replace(/&amp;/g, "&"), "_blank");
  }
}
