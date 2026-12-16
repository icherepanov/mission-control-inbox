"use client";

import { api } from "@/lib/api-client";
import { useEffect, useState } from "react";

/* Who an email reply reaches, shown before Send. Reply all is the default,
 * as in Gmail: everyone on the message stays on the thread. One tap (or C)
 * narrows it to the sender only. The server computes the same list when it
 * sends, so what is shown here is what goes out. */

interface Recipients {
  to: string;
  cc: string[];
}

/** '"Porter, Sam" <sam@example.com>' -> 'Porter, Sam'; a bare address stays as is */
export function displayName(addr: string): string {
  const name = addr.replace(/<[^>]*>/, "").replace(/"/g, "").trim();
  return name || addr.replace(/[<>]/g, "").trim();
}

export default function EmailRecipients({
  itemId,
  replyAll,
  onToggle,
  keyHint,
}: {
  itemId: string;
  replyAll: boolean;
  onToggle: () => void;
  /** the key that toggles it, when the parent binds one */
  keyHint?: string;
}) {
  const [r, setR] = useState<Recipients | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setR(null);
    setError(null);
    api<Recipients>("/api/gmail/recipients?itemId=" + encodeURIComponent(itemId), {
      fallback: "Could not load the recipients",
    })
      .then((j) => live && setR(j))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load the recipients"));
    return () => {
      live = false;
    };
  }, [itemId]);

  if (error) return <div className="voiceto" data-testid="email-recipients">Recipients unknown: {error}</div>;
  if (!r) return <div className="voiceto" data-testid="email-recipients">Checking who is on the thread…</div>;
  const to = displayName(r.to);
  const others = r.cc.map(displayName);
  return (
    <div className="voiceto emailto" data-testid="email-recipients">
      <span>
        {replyAll && others.length ? "Reply all. " : ""}To: <b>{to}</b>
        {replyAll && others.length > 0 && (
          <>
            {" "}
            · Cc: <b>{others.join(", ")}</b>
          </>
        )}
      </span>
      {others.length > 0 && (
        <button type="button" className="small ghost" data-testid="reply-all-toggle" onClick={onToggle}>
          {replyAll ? `Only ${to}` : `Reply all (+${others.length})`}
          {keyHint && <span className="kbd">{keyHint}</span>}
        </button>
      )}
    </div>
  );
}

/** The toast after an email reply went out: who got it. */
export function sentLabel(j: { to?: unknown; cc?: unknown }): string {
  const to = typeof j.to === "string" ? displayName(j.to) : "";
  const cc = Array.isArray(j.cc) ? j.cc.length : 0;
  return `Email sent${to ? ` to ${to}` : ""}${cc ? ` and ${cc} more` : ""}`;
}
