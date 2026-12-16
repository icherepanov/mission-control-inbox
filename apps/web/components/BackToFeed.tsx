"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

/* ============================================================
 * The "← Feed" button every settings page carries.
 *
 * App Router paints nothing until the next route's payload arrives,
 * and entering the feed means a session check, a profile read and
 * then the feed fetch. On a slow round trip a plain <Link> looks
 * dead, so useTransition gives the press a visible state.
 * ============================================================ */
export default function BackToFeed() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      className="small ghost"
      disabled={pending}
      onClick={() => start(() => router.push("/"))}
    >
      {pending ? "Opening the feed…" : "← Feed"}
    </button>
  );
}
