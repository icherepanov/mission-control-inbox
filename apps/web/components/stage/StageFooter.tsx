"use client";

/** The keys that have no button: D, X and W sit on the card's own buttons,
 * so the bar shows each of the rest once. Every key is on the ? sheet. */
export default function StageFooter({ onKeys }: { onKeys: () => void }) {
  return (
    <footer>
      <span className="k"><span className="kbd">G</span> open</span>
      <span className="k"><span className="kbd">Z</span> undo</span>
      <span className="k"><span className="kbd">A</span><span className="kbd">E</span> move</span>
      <button className="k ghost small" data-testid="keys-open" onClick={onKeys}>
        <span className="kbd">?</span> all keys
      </button>
    </footer>
  );
}
