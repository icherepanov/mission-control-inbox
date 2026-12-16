"use client";

import { abs, age, esc, linkify } from "@/lib/textui";
import { humanSize, InlineImage, InlineVideo, type MsgMedia } from "../card-media";
import { interceptLink, stripFileMarks } from "./helpers";

/* ================= panel bodies ================= */

export default function Chat({
  msgs,
}: {
  msgs: {
    from: string;
    me?: boolean;
    ts: number;
    text: string;
    /** what this message shared, rendered under it so the author is never in doubt */
    media?: MsgMedia;
    /** this message carried files/images, whether or not this bubble renders them */
    carried?: boolean;
  }[];
}) {
  return (
    <div className="chat" onClick={(e) => interceptLink(e)}>
      {msgs.map((m, i) => {
        const shown =
          (m.media?.images.length ?? 0) +
            (m.media?.videos.length ?? 0) +
            (m.media?.docs.length ?? 0) >
          0;
        // `carried` is about the MESSAGE, `shown` about this bubble: a file that
        // an earlier bubble already claimed is deduped away here, and the text
        // must still lose its "[file: …]" marker rather than showing both
        const shared = m.carried ?? shown;
        return (
          <div key={i} className={"msg" + (m.me ? " me" : "")}>
            <div className="h">
              <b>{m.me ? "Me" : m.from}</b>
              {m.ts ? " · " + age(m.ts) + " · " + abs(m.ts) : ""}
            </div>
            {/* the adapters mark a shared file inline; with the thing itself
                right below, the marker is noise */}
            <div
              className="b"
              dangerouslySetInnerHTML={{
                __html: linkify(esc(shared ? stripFileMarks(m.text) : m.text)),
              }}
            />
            {m.media && shown && (
              <div className="msgmedia">
                {m.media.images.map((im) => (
                  <InlineImage key={im.src} img={im} />
                ))}
                {m.media.videos.map((v) => (
                  <InlineVideo key={v.src} v={v} />
                ))}
                {m.media.docs.map((f) => (
                  <a key={f.url} className="attachitem" data-ext={f.url} title="Opens in Slack">
                    <span className="attachicon">↗</span>
                    <span className="attachtitle">
                      {f.name}
                      {f.size ? <span className="attachmeta"> · {humanSize(f.size)}</span> : null}
                    </span>
                  </a>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
