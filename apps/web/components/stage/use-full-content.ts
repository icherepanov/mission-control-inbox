"use client";

import { useCallback, useRef, useState } from "react";
import type { FeedCard, FullContent } from "@/lib/types";

/** A card's whole source (the full email, a Linear task's description and
 * discussion), fetched on demand, once per card. */
export function useFullContent() {
  /* ---------- lazy full content ---------- */
  const [fullContent, setFullContent] = useState<Record<string, FullContent>>({});
  /** ids already requested. `fullContent` is state: two effects on the same card
   * (the details toggle and the up-front Linear prefetch) both fire in ONE
   * commit, both read the un-flushed value, and both fetch — two live Linear
   * round trips per card while walking the queue. */
  const fullAsked = useRef(new Set<string>());
  const loadFull = useCallback(
    (c: FeedCard) => {
      if (fullAsked.current.has(c.id) || fullContent[c.id]) return;
      fullAsked.current.add(c.id);
      setFullContent((f) => ({ ...f, [c.id]: {} })); // mark in-flight
      const failed = () => {
        // The stored error is terminal for the session: the guard above also
        // checks fullContent[c.id], and this error object satisfies it, so a
        // retry can never fire. Without storing SOMETHING the card would sit
        // on "Loading issue…" forever.
        setFullContent((f) => ({
          ...f,
          [c.id]: {
            error: "Couldn't load this from the source. Open it at the link above.",
            full: [],
            detail: {
              description: "Couldn't load this from the source. Open it at the link above.",
              comments: [],
              attachments: [],
            },
          },
        }));
      };
      fetch("/api/items/" + encodeURIComponent(c.id) + "/full")
        .then(async (res) => {
          if (!res.ok) return failed();
          const json = (await res.json()) as FullContent;
          setFullContent((f) => ({ ...f, [c.id]: json }));
        })
        .catch(failed);
    },
    [fullContent],
  );

  return { fullContent, loadFull };
}
