"use client";

/* Every key, on one sheet (?). The card's buttons show D, X and W, the
 * footer the keys without a button; this lists them all. Keep it in step with
 * the handler in use-stage-keys.ts: a key that works but is not here does not
 * exist for the person using it. */

const KEY_GROUPS: [string, [string, string][]][] = [
  ["The loop", [["D", "Do it: the plan, or done on your own card"], ["X", "No, then 1–5 for why"], ["W", "Later: back tomorrow morning"], ["Z", "Undo the last one"], ["A / E", "Next / previous (also J K, arrows)"]]],
  ["The list", [["1", "Jump to Needs you"], ["2", "Jump to I'll handle"], ["Q", "Open the newest new card in Needs you"], ["3", "Show or hide Closed today"], ["⇧D", "Do every plan in I'll handle"]]],
  ["On a card", [["G", "Open it in Slack, Linear or Gmail"], ["F", "Full text"]]],
  ["Everything else", [["S", "Notifications: off, on, sound only, on with sound"], ["T", "Theme"], ["⇧E / ⇧A", "Text bigger / smaller"], ["B", "Take the new version"], ["?", "This sheet"]]],
];

export default function KeysSheet({ onClose }: { onClose: () => void }) {
  return (
    <div className="ib-keysbg" onClick={onClose} data-testid="keys-sheet">
      <div className="ib-keys glass" onClick={(e) => e.stopPropagation()}>
        <div className="ib-keyshead">
          <b>All keys</b>
          <button className="ghost small" onClick={onClose}>
            Esc
          </button>
        </div>
        {KEY_GROUPS.map(([title, keys]) => (
          <div key={title}>
            <div className="qsec">{title}</div>
            {keys.map(([k, what]) => (
              <div key={k} className="ib-keyrow">
                <span className="kbd">{k}</span> {what}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
