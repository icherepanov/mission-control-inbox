"use client";

import type { FeedCard } from "@/lib/types";
import { abs, age } from "@/lib/textui";

/* ================= timeline (visible time) ================= */

export default function Timeline({ c, onVisit }: { c: FeedCard; onVisit?: () => void }) {
  const parts: React.ReactNode[] = [];
  const push = (node: React.ReactNode) => {
    if (parts.length) parts.push(<span key={"s" + parts.length} className="tl-sep">·</span>);
    parts.push(<span key={parts.length}>{node}</span>);
  };
  if (c.source === "slack") {
    // straight to the message that needs answering, so checking the rest of the
    // conversation in Slack is one click rather than a hunt through the sidebar
    if (c.url)
      push(
        <a className="ticketlink" href={c.url} target="_blank" rel="noreferrer" onClick={onVisit}>
          Open in Slack ↗
        </a>,
      );
    const t0 = c.firstTs ?? c.ts;
    if (t0 && t0 !== c.ts) push(<>started {abs(t0)}</>);
    push(
      <>
        last message <b className="agechip">{age(c.ts)}</b> ({abs(c.ts)})
      </>,
    );
    if ((c.count ?? 0) > 1) push(<>{c.count} messages</>);
  }
  if (c.source === "gmail") {
    // the thread in Gmail itself, addressed to the owner's own mailbox — for
    // when the answer needs the real client (attachments, the full quoted chain)
    if (c.url)
      push(
        <a className="ticketlink" href={c.url} target="_blank" rel="noreferrer" onClick={onVisit}>
          Open in Gmail ↗
        </a>,
      );
    const t0 = c.thread?.[0]?.ts ?? c.ts;
    if ((c.thread?.length ?? 0) > 1) push(<>thread started {abs(t0)}</>);
    push(
      <>
        last email <b className="agechip">{age(c.ts)}</b> ({abs(c.ts)})
      </>,
    );
    if ((c.thread?.length ?? 0) > 1) push(<>{c.thread!.length} emails</>);
  }
  if (c.source === "linear") {
    const key = String(c.sourceMeta.key ?? "");
    if (key)
      push(
        <a className="ticketlink" href={c.url} target="_blank" rel="noreferrer" onClick={onVisit}>
          {key} ↗
        </a>,
      );
    if (c.createdTs) push(<>created {age(c.createdTs)}</>);
    push(
      <>
        updated <b className="agechip">{age(c.ts)}</b> ({abs(c.ts)})
      </>,
    );
    // the deadline is the strip at the top of the card, not here
  }
  return <div className="timeline">◷ {parts}</div>;
}
