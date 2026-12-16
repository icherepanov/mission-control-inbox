import { describe, expect, it } from "vitest";
import { isUnseen, newestUnseen, nextNotifyMode, parseNotifyMode, seenTsFor, tabTitle, toAnnounce } from "../lib/attention";
import type { FeedCard } from "../lib/types";

const card = (id: string, ts: number, seenTs?: number): FeedCard =>
  ({ id, ts, seenTs, source: "slack", fromName: "Dane", state: "open" }) as FeedCard;

describe("isUnseen", () => {
  it("is new when something happened after the version last seen", () => {
    expect(isUnseen(card("a", 200, 100))).toBe(true);
    expect(isUnseen(card("a", 100, 100))).toBe(false);
    expect(isUnseen(card("a", 50, 100))).toBe(false);
  });
  it("without seen state nothing is new (old payloads, stubbed feeds)", () => {
    expect(isUnseen(card("a", 200))).toBe(false);
  });
});

describe("seenTsFor", () => {
  const msg = (ts: number, me = false) => ({ from: me ? "Alex" : "Dane", ts, text: "x", ...(me ? { me } : {}) });
  it("the viewer's own newest message is not news: the card counts as seen at its version", () => {
    expect(seenTsFor({ ts: 1000, thread: [msg(500), msg(1000, true)] }, 400)).toBe(1000);
    // Linear stamps the issue a moment after the comment
    expect(seenTsFor({ ts: 1000 + 60_000, thread: [msg(1000, true)] }, 400)).toBe(61_000);
  });
  it("someone else's newest message, or a change well after the viewer's, is", () => {
    expect(seenTsFor({ ts: 1000, thread: [msg(500, true), msg(1000)] }, 400)).toBe(400);
    expect(seenTsFor({ ts: 1000 + 10 * 60_000, transcript: [msg(1000, true)] }, 400)).toBe(400);
    expect(seenTsFor({ ts: 1000 }, 400)).toBe(400);
  });
  it("never moves a mark backwards", () => {
    expect(seenTsFor({ ts: 1000, thread: [msg(1000, true)] }, 5000)).toBe(5000);
  });
});

describe("tabTitle", () => {
  it("counts what is new in Needs you, and stays plain at zero", () => {
    expect(tabTitle(3)).toBe("(3) Mission Control");
    expect(tabTitle(0)).toBe("Mission Control");
  });
});

describe("newestUnseen", () => {
  it("picks the newest unseen card, skipping seen ones", () => {
    expect(newestUnseen([card("a", 300, 300), card("b", 200, 0), card("c", 250, 0)])?.id).toBe("c");
    expect(newestUnseen([card("a", 300, 300)])).toBeNull();
  });
});

describe("toAnnounce", () => {
  it("says nothing on the first look: what is already there is not news", () => {
    const r = toAnnounce(null, [card("a", 200, 0), card("b", 100, 100)], null);
    expect(r.announce).toEqual([]);
    expect([...r.said]).toEqual([["a", 200]]);
  });

  it("announces a card that turns new, once", () => {
    const first = toAnnounce(new Map([["a", 200]]), [card("a", 200, 0), card("b", 300, 0)], null);
    expect(first.announce.map((c) => c.id)).toEqual(["b"]);
    const again = toAnnounce(first.said, [card("a", 200, 0), card("b", 300, 0)], null);
    expect(again.announce).toEqual([]);
  });

  it("a new reply on a card is news again; a seen card leaves the list", () => {
    const said = new Map([["a", 200]]);
    expect(toAnnounce(said, [card("a", 260, 0)], null).announce.map((c) => c.id)).toEqual(["a"]);
    // it was looked at: no longer new, forgotten, so its next reply announces
    const seen = toAnnounce(said, [card("a", 200, 200)], null);
    expect(seen.said.size).toBe(0);
    expect(toAnnounce(seen.said, [card("a", 300, 200)], null).announce.map((c) => c.id)).toEqual(["a"]);
  });

  it("never announces the card on screen, but remembers it", () => {
    const r = toAnnounce(new Map(), [card("a", 200, 0)], "a");
    expect(r.announce).toEqual([]);
    expect(toAnnounce(r.said, [card("a", 200, 0)], null).announce).toEqual([]);
  });
});

describe("notify mode", () => {
  it("cycles off, on, sound only, both, and reads junk as off", () => {
    expect(nextNotifyMode("off")).toBe("on");
    expect(nextNotifyMode("on")).toBe("sound");
    expect(nextNotifyMode("sound")).toBe("both");
    expect(nextNotifyMode("both")).toBe("off");
    expect(parseNotifyMode("both")).toBe("both");
    expect(parseNotifyMode("loud")).toBe("off");
    expect(parseNotifyMode(null)).toBe("off");
  });
});
