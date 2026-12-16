"use client";

import type { FeedCard } from "@/lib/types";

/** A card from Closed today, with Undo. */
export default function HandledPane({ card, onUndo }: { card: FeedCard; onUndo: (id: string) => void }) {
  return (
    <div className="bigcard ib-handled" data-testid="handled-pane">
      <div className="chead">
        <div className="headline" style={{ fontSize: "1.0625rem" }}>{card.digest?.line ?? card.title}</div>
        <div className="hint">
          {card.fromName} · {card.source} · closed
        </div>
      </div>
      <div className="pbody">{card.digest?.gist ?? card.snippet}</div>
      <div className="cfoot">
        <button onClick={() => onUndo(card.id)}>Undo, back to the list</button>
      </div>
    </div>
  );
}
