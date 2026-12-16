"use client";

import type { Msg } from "@mission-control/core";
import { abs, age, esc, linearMd, linkify } from "@/lib/textui";
import type { FeedCard, FullContent } from "@/lib/types";
import { linearImgSrc } from "./card-media";

/* ============================================================
 * A Linear task on the card: what it is (its properties), then everything
 * that happened, NEWEST FIRST, then the description. The brief and the
 * newest one or two comments are usually enough to decide, so the newest
 * comment sits right under the brief; oldest-first would put it at the
 * bottom of a long ticket. The whole task is here so that reading it does
 * not mean opening Linear.
 * ============================================================ */

type Detail = NonNullable<FullContent["detail"]>;
type Comment = Detail["comments"][number];

const PRIORITY = ["", "Urgent", "High", "Medium", "Low"];
/** a bot or integration: its long reports fold to one line */
export const isAutomated = (from: string) => /\b(bot|automation|agent|no-?reply|linear)\b/i.test(from);
/** past this a description folds, so the discussion is one scroll away */
const DESC_FOLD = 1500;

type Entry =
  | { kind: "comment"; ts: number; c: Comment; replyTo?: string }
  | { kind: "event"; ts: number; by: string; text: string };

/** Every comment and change, newest first. A reply names the comment it
 * answers rather than sitting under it: nested, a fresh reply to an old
 * comment would sit below that comment's whole text, not at the top. */
export function issueFeed(comments: Comment[], events: Detail["events"] = []): Entry[] {
  const byId = new Map(comments.filter((c) => c.id).map((c) => [c.id!, c]));
  const entries: Entry[] = [
    ...comments.map((c) => {
      const parent = c.parentId ? byId.get(c.parentId) : undefined;
      return {
        kind: "comment" as const,
        ts: c.ts,
        c,
        ...(c.parentId ? { replyTo: parent ? (parent.me ? "you" : parent.from) : "an earlier comment" } : {}),
      };
    }),
    ...(events ?? []).map((e) => ({ kind: "event" as const, ts: e.ts, by: e.by, text: e.text })),
  ];
  return entries.sort((a, b) => b.ts - a.ts);
}

function Body({ c }: { c: Comment | Msg }) {
  const md = (c as Comment).md;
  return (
    <div
      className="md ic-b"
      dangerouslySetInnerHTML={{ __html: md ? linearMd(md, linearImgSrc) : linkify(esc(c.text)) }}
    />
  );
}

function OneComment({ c, replyTo }: { c: Comment; replyTo?: string }) {
  const head = (
    <div className="ic-h">
      <b>{c.me ? "You" : c.from}</b>
      {replyTo && ` replied to ${replyTo}`} · {age(c.ts)}{" "}
      <span className="ic-abs">({abs(c.ts)})</span>
    </div>
  );
  return (
    <li className={"ic" + (c.me ? " me" : "")} data-testid="issue-comment">
      {isAutomated(c.from) ? (
        <details className="ic-bot">
          <summary>{head}</summary>
          <Body c={c} />
        </details>
      ) : (
        <>
          {head}
          <Body c={c} />
        </>
      )}
    </li>
  );
}

export default function IssueBody({
  c,
  detail,
  failed,
  descOpen,
  onToggleDesc,
}: {
  c: FeedCard;
  /** the fetched task; until it arrives the stored latest comments stand in */
  detail?: Detail;
  failed?: string;
  descOpen: boolean;
  onToggleDesc: () => void;
}) {
  const m = c.sourceMeta as Record<string, unknown>;
  const labels = Array.isArray(m.labels) ? (m.labels as string[]) : [];
  const props: [string, string][] = [
    ["Assignee", String(m.assignee ?? "") || "No one"],
    ["Priority", PRIORITY[Number(m.priority ?? 0)] || "None"],
    ...(m.project ? ([["Project", String(m.project)]] as [string, string][]) : []),
    ...(labels.length ? ([["Labels", labels.join(", ")]] as [string, string][]) : []),
    ...(m.creator ? ([["Filed by", String(m.creator)]] as [string, string][]) : []),
  ];

  const desc = detail?.description ?? c.full ?? "";
  const longDesc = desc.length > DESC_FOLD;
  const comments: Comment[] = detail?.comments ?? ((c.thread ?? []) as Comment[]);
  const feed = issueFeed(comments, detail?.events);
  const commentCount = comments.length;

  return (
    <div className="issue" data-testid="issue-body">
      <dl className="issue-props">
        {props.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>

      <section className="issue-sec">
        <div className="flowlabel">
          Activity{commentCount ? ` · ${commentCount} comment${commentCount === 1 ? "" : "s"}, newest first` : ""}
        </div>
        {!detail && !failed && (
          <div className="inlineload">
            <div className="minispin"></div> Loading the whole discussion…
          </div>
        )}
        {failed && !detail && <div className="whyline">{failed}</div>}
        {feed.length === 0 && detail && <div className="hint">No comments yet.</div>}
        <ol className="issue-feed">
          {feed.map((e) =>
            e.kind === "comment" ? (
              <OneComment key={e.c.id ?? `c${e.ts}`} c={e.c} replyTo={e.replyTo} />
            ) : (
              <li key={`e${e.ts}${e.text}`} className="ie">
                <b>{e.by}</b> {e.text} · {age(e.ts)}
              </li>
            ),
          )}
        </ol>
      </section>

      {desc.trim() && (
        <section className="issue-sec">
          <div className="flowlabel">Description</div>
          <div
            className={"md issue-desc" + (longDesc && !descOpen ? " folded" : "")}
            dangerouslySetInnerHTML={{ __html: linearMd(desc, linearImgSrc) }}
          />
          {longDesc && (
            <button className="ghost small showmore" onClick={onToggleDesc}>
              {descOpen ? "Show less" : "Show the whole description"} <span className="kbd">F</span>
            </button>
          )}
        </section>
      )}

      {(detail?.children?.length ?? 0) > 0 && (
        <section className="issue-sec">
          <div className="flowlabel">Sub-issues</div>
          <ul className="issue-children">
            {detail!.children!.map((s) => (
              <li key={s.identifier}>
                <a data-ext={s.url}>{s.identifier}</a> {s.title} <span className="issue-state">{s.state}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
