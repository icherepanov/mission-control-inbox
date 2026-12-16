import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { gmail_v1 } from "@googleapis/gmail";
import { contentHash, type AdapterContext, type CanonicalItem } from "@mission-control/core";
import {
  AdapterAuthError,
  createGmailSource,
  createGmailSourceWithClient,
  fetchFullThread,
  mapGmailThread,
  sanitizeEmailHtml,
  type GmailClient,
} from "../src/index";

/* ============================================================
 * Fixtures: payloads in the shape the Gmail API returns
 * ============================================================ */

function fixture<T>(name: string): T {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"),
  ) as T;
}

const threadsList = fixture<gmail_v1.Schema$ListThreadsResponse>("threads-list.json");
const threadF01 = fixture<gmail_v1.Schema$Thread>("thread-metadata-f01.json");
const threadF02 = fixture<gmail_v1.Schema$Thread>("thread-metadata-f02.json");
const threadF03 = fixture<gmail_v1.Schema$Thread>("thread-metadata-f03.json");
const threadFullF01 = fixture<gmail_v1.Schema$Thread>("thread-full-f01.json");
const historyList = fixture<gmail_v1.Schema$ListHistoryResponse>("history-list.json");

const OWNER = "alex@acme.example";

const ctx: AdapterContext = {
  userId: "user-1",
  config: {
    owner: { email: OWNER, name: "Alex Montgomery", firstName: "Alex" },
    linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
    slack: { lookbackDays: 7 },
    freshHours: 24,
  },
  credentials: {},
};

const METADATA_BY_ID: Record<string, gmail_v1.Schema$Thread> = {
  "198a2b3c4d5e6f01": threadF01,
  "198a2b3c4d5e6f02": threadF02,
  "198a2b3c4d5e6f03": threadF03,
};

/* ============================================================
 * Fake gmail client (DI; nothing hits the network)
 * ============================================================ */

interface FakeOptions {
  threadsListPages?: gmail_v1.Schema$ListThreadsResponse[];
  threadsById?: Record<string, gmail_v1.Schema$Thread>;
  fullById?: Record<string, gmail_v1.Schema$Thread>;
  historyPages?: gmail_v1.Schema$ListHistoryResponse[];
  historyError?: unknown;
  listError?: unknown;
  /** threads the "filename:ics" search reports as carrying a calendar invite */
  icsThreadIds?: string[];
  icsListError?: unknown;
  profile?: gmail_v1.Schema$Profile;
}

function fakeGmail(opts: FakeOptions) {
  const calls = {
    threadsList: [] as { q?: string; pageToken?: string; maxResults?: number }[],
    threadsGet: [] as { id: string; format?: string; metadataHeaders?: string[] }[],
    historyList: [] as {
      startHistoryId?: string;
      pageToken?: string;
      maxResults?: number;
    }[],
    getProfile: 0,
    /** call order, so tests can assert the watermark is taken before the scan */
    sequence: [] as string[],
  };
  const client: GmailClient = {
    users: {
      async getProfile() {
        calls.getProfile++;
        calls.sequence.push("getProfile");
        return {
          data: opts.profile ?? { emailAddress: OWNER, historyId: "4821050" },
        };
      },
      threads: {
        async list(params) {
          calls.threadsList.push(params);
          calls.sequence.push("threads.list");
          if (opts.listError) throw opts.listError;
          // the invite search runs against the same endpoint with an extra
          // operator — answer it from its own fixture, not the sweep pages
          if (params.q?.includes("filename:ics")) {
            if (opts.icsListError) throw opts.icsListError;
            return {
              data: { threads: (opts.icsThreadIds ?? []).map((id) => ({ id })) },
            };
          }
          const pages = opts.threadsListPages ?? [];
          const idx = params.pageToken ? Number(params.pageToken) : 0;
          return { data: pages[idx] ?? {} };
        },
        async get(params) {
          calls.threadsGet.push(params);
          const map = params.format === "full" ? opts.fullById : opts.threadsById;
          const t = map?.[params.id];
          if (!t) throw Object.assign(new Error("Not Found"), { code: 404 });
          return { data: t };
        },
      },
      history: {
        async list(params) {
          calls.historyList.push(params);
          if (opts.historyError) throw opts.historyError;
          const pages = opts.historyPages ?? [];
          const idx = params.pageToken ? Number(params.pageToken) : 0;
          return { data: pages[idx] ?? {} };
        },
      },
    },
  };
  return { client, calls };
}

const TS_M1 = Date.parse("Wed, 15 Jul 2026 09:14:22 -0700");
const TS_M3 = Date.parse("Fri, 17 Jul 2026 08:05:10 -0700");
const TS_F03 = Date.parse("Fri, 17 Jul 2026 07:45:00 -0700");

/* ============================================================
 * Full sweep poll: threads.list + threads.get(metadata) mapping
 * ============================================================ */

describe("poll — full sweep (cursor null)", () => {
  async function sweep() {
    const fake = fakeGmail({
      threadsListPages: [threadsList],
      threadsById: METADATA_BY_ID,
    });
    const src = createGmailSourceWithClient(fake.client, ctx);
    const res = await src.poll(null);
    return { ...fake, res };
  }

  it("queries unread inbox threads and fetches each thread as metadata", async () => {
    const { res, calls } = await sweep();
    expect(calls.threadsList[0]?.q).toBe("in:inbox is:unread");
    expect(calls.threadsList[0]?.maxResults).toBe(50);
    for (const g of calls.threadsGet) {
      expect(g.format).toBe("metadata");
      expect(g.metadataHeaders).toEqual(["Subject", "From", "Date"]);
    }
    expect(res.items).toHaveLength(2);
  });

  it("maps id as gmail:<threadId> and item = thread, never per message", async () => {
    const { res } = await sweep();
    const ids = res.items.map((i: CanonicalItem) => i.id).sort();
    expect(ids).toEqual(["gmail:198a2b3c4d5e6f01", "gmail:198a2b3c4d5e6f03"]);
    for (const item of res.items) {
      expect(item.source).toBe("gmail");
      expect(item.kind).toBe("thread");
      expect(item.userId).toBe("user-1");
    }
  });

  it("drops fully-read threads (no message carries UNREAD)", async () => {
    const { res } = await sweep();
    expect(res.items.find((i) => i.id === "gmail:198a2b3c4d5e6f02")).toBeUndefined();
  });

  /* Read AFTER the scan, the cursor would cover mail that arrived while we
   * were listing and mapping, without those threads being in the item set, so
   * the next incremental poll would start past them. Taking it first can only
   * re-deliver. */
  it("snapshots the history watermark BEFORE enumerating threads", async () => {
    const { calls } = await sweep();
    expect(calls.sequence[0]).toBe("getProfile");
    expect(calls.sequence.indexOf("getProfile")).toBeLessThan(
      calls.sequence.indexOf("threads.list"),
    );
  });

  it("picks from/ts/snippet from the last NON-owner message even when owner replied last", async () => {
    const { res } = await sweep();
    const item = res.items.find((i) => i.id === "gmail:198a2b3c4d5e6f01")!;
    // last message in fixture is the owner's (m-104); last non-owner is m-103 (Nora)
    expect(item.from).toEqual({ name: "Nora Blake", email: "nora@pixelhub.example" });
    expect(item.ts).toBe(TS_M3);
    expect(item.body.snippet).toBe("Great, thanks! One more question about the file formats.");
  });

  it("sets firstTs for multi-message threads only", async () => {
    const { res } = await sweep();
    const multi = res.items.find((i) => i.id === "gmail:198a2b3c4d5e6f01")!;
    const single = res.items.find((i) => i.id === "gmail:198a2b3c4d5e6f03")!;
    expect(multi.firstTs).toBe(TS_M1);
    expect(single.firstTs).toBeUndefined();
    expect(single.ts).toBe(TS_F03);
  });

  it("keeps every message in body.thread with me flags for owner messages", async () => {
    const { res } = await sweep();
    const item = res.items.find((i) => i.id === "gmail:198a2b3c4d5e6f01")!;
    expect(item.body.thread).toHaveLength(4);
    expect(item.body.thread!.map((m) => m.me)).toEqual([false, true, false, true]);
    expect(item.body.thread![0]!.from).toBe("Nora Blake <nora@pixelhub.example>");
    expect(item.body.thread![0]!.ts).toBe(TS_M1);
  });

  it("builds canonical url, sourceMeta and contentHash from title+snippet+ts", async () => {
    const { res } = await sweep();
    const item = res.items.find((i) => i.id === "gmail:198a2b3c4d5e6f01")!;
    expect(item.title).toBe("Website illustrations: invoice schedule");
    // addressed to the owner's MAILBOX: /u/0/ is an index into the browser's
    // signed-in Google accounts, so it opens the wrong inbox whenever a
    // personal account happens to be first
    expect(item.urls.canonical).toBe(
      "https://mail.google.com/mail/?authuser=alex%40acme.example#all/198a2b3c4d5e6f01",
    );
    expect(item.sourceMeta).toMatchObject({ count: 4 });
    expect(item.sourceMeta.labels).toContain("UNREAD");
    expect(item.contentHash).toBe(
      contentHash(item.title + item.body.snippet + String(item.ts)),
    );
  });

  it("flags only the threads carrying a calendar invite, and survives a failed search", async () => {
    const withIcs = fakeGmail({
      threadsListPages: [threadsList],
      threadsById: METADATA_BY_ID,
      icsThreadIds: ["198a2b3c4d5e6f01"],
    });
    const res = await createGmailSourceWithClient(withIcs.client, ctx).poll(null);
    const flagged = res.items.filter((i) => i.sourceMeta.hasIcs === true).map((i) => i.id);
    expect(flagged).toEqual(["gmail:198a2b3c4d5e6f01"]);
    // the flag is absent (not false) elsewhere, so no card offers invite triage
    expect(res.items.every((i) => i.sourceMeta.hasIcs !== false)).toBe(true);

    // a failing invite search must cost the flag, never the sweep
    const broken = fakeGmail({
      threadsListPages: [threadsList],
      threadsById: METADATA_BY_ID,
      icsListError: Object.assign(new Error("quota"), { code: 429 }),
    });
    const still = await createGmailSourceWithClient(broken.client, ctx).poll(null);
    expect(still.items.length).toBeGreaterThan(0);
    expect(still.items.some((i) => i.sourceMeta.hasIcs)).toBe(false);
  });

  it("advances the cursor to the profile historyId with a fresh lastSweep", async () => {
    const before = Date.now();
    const { res } = await sweep();
    const cursor = JSON.parse(res.cursor) as { historyId?: string; lastSweep?: number };
    expect(cursor.historyId).toBe("4821050");
    expect(cursor.lastSweep).toBeGreaterThanOrEqual(before);
  });

  it("pages through threads.list up to the cap", async () => {
    const [t1, t2, t3] = threadsList.threads!;
    const fake = fakeGmail({
      threadsListPages: [
        { threads: [t1!, t2!], nextPageToken: "1" },
        { threads: [t3!] },
      ],
      threadsById: METADATA_BY_ID,
    });
    const src = createGmailSourceWithClient(fake.client, ctx);
    const res = await src.poll(null);
    // 2 sweep pages + the one invite ("filename:ics") search
    expect(fake.calls.threadsList).toHaveLength(3);
    expect(fake.calls.threadsList[1]?.pageToken).toBe("1");
    expect(res.items).toHaveLength(2);
  });

  it("falls back to '(no subject)' when no message has a Subject header", () => {
    const item = mapGmailThread(
      {
        id: "t-nosubj",
        messages: [
          {
            id: "m-1",
            threadId: "t-nosubj",
            labelIds: ["INBOX", "UNREAD"],
            snippet: "ping",
            internalDate: "1784300000000",
            payload: {
              mimeType: "text/plain",
              headers: [
                { name: "From", value: "dane@acme.example" },
                { name: "Date", value: "Fri, 17 Jul 2026 08:00:00 -0700" },
              ],
            },
          },
        ],
      },
      ctx,
    )!;
    expect(item.title).toBe("(no subject)");
    expect(item.from).toEqual({ name: "dane@acme.example", email: "dane@acme.example" });
  });
});

/* ============================================================
 * Incremental poll via users.history.list
 * ============================================================ */

describe("poll — incremental (cursor has historyId)", () => {
  /* lastSweep is the anchor timestamp: how long ago the last FULL sweep ran.
   * It must be recent, or poll() correctly re-anchors instead of going
   * incremental (see the re-anchor tests below). */
  const LAST_SWEEP = Date.now() - 3600_000;
  /* linkV must be current too, or poll() correctly takes the one-off full
   * sweep that backfills the corrected thread links (see the relink test). */
  const cursor = JSON.stringify({ historyId: "4820900", lastSweep: LAST_SWEEP, linkV: 2 });

  it("returns only threads touched by history records and advances the cursor", async () => {
    const fake = fakeGmail({
      historyPages: [historyList],
      threadsById: METADATA_BY_ID,
    });
    const src = createGmailSourceWithClient(fake.client, ctx);
    const res = await src.poll(cursor);

    expect(fake.calls.historyList[0]?.startHistoryId).toBe("4820900");
    // only the two threads referenced in history fixtures got fetched — f03 untouched
    expect(fake.calls.threadsGet.map((c) => c.id).sort()).toEqual([
      "198a2b3c4d5e6f01",
      "198a2b3c4d5e6f02",
    ]);
    // f02 became fully read (UNREAD removed) -> dropped; only f01 surfaces
    expect(res.items.map((i) => i.id)).toEqual(["gmail:198a2b3c4d5e6f01"]);
    // two id-only threads.list calls: the invite ("filename:ics") search and
    // the reconciliation snapshot of still-unread threads. Metadata was
    // fetched only for the history-touched threads.
    expect(fake.calls.threadsList).toHaveLength(2);
    expect(fake.calls.threadsList.filter((c) => c.q?.includes("filename:ics"))).toHaveLength(1);
    // the snapshot powers external-read reconciliation
    expect(res.reconcile?.kinds).toEqual(["thread"]);
    expect(res.reconcile?.presentIds.every((id) => id.startsWith("gmail:"))).toBe(true);

    const next = JSON.parse(res.cursor) as { historyId?: string; lastSweep?: number };
    expect(next.historyId).toBe("4821020");
    expect(next.lastSweep).toBe(LAST_SWEEP); // preserved from previous cursor
  });

  /* A thread can disappear between the history record and the fetch (deleted,
   * or access lost). Unguarded, that 404 would leave poll() with no cursor
   * saved, and Gmail sync would stall on the same dead id forever. */
  it("skips a thread that vanished, keeps the rest, and still advances the cursor", async () => {
    const fake = fakeGmail({
      historyPages: [historyList],
      // f01 is referenced by history but no longer exists -> threads.get 404s
      threadsById: { "198a2b3c4d5e6f02": threadF02, "198a2b3c4d5e6f03": threadF03 },
    });
    const src = createGmailSourceWithClient(fake.client, ctx);
    const res = await src.poll(cursor);

    expect(fake.calls.threadsGet.map((c) => c.id)).toContain("198a2b3c4d5e6f01");
    expect(res.items.map((i) => i.id)).not.toContain("gmail:198a2b3c4d5e6f01");
    // the cursor still moves, so the next poll does not re-walk the same records
    expect((JSON.parse(res.cursor) as { historyId?: string }).historyId).toBe("4821020");
  });

  it("still throws on a non-404 thread fetch failure (never a silent partial sync)", async () => {
    const fake = fakeGmail({ historyPages: [historyList], threadsById: {} });
    const boom = Object.assign(new Error("backend error"), { code: 500 });
    const orig = fake.client.users.threads.get;
    fake.client.users.threads.get = async (_p) => {
      void orig;
      throw boom;
    };
    const src = createGmailSourceWithClient(fake.client, ctx);
    await expect(src.poll(cursor)).rejects.toThrow("backend error");
  });

  /* A truncated history walk must not adopt the mailbox's CURRENT history id
   * (echoed on every page): that jumps the cursor to "now" and permanently
   * drops every change on the pages it never read. */
  it("resumes from the last record read when the history walk is truncated", async () => {
    // 11 pages, each still offering a nextPageToken -> the 10-page cap hits
    const pages: gmail_v1.Schema$ListHistoryResponse[] = Array.from(
      { length: 12 },
      (_, i) => ({
        history: [{ id: `49000${i}`, messages: [{ threadId: "198a2b3c4d5e6f03" }] }],
        nextPageToken: String(i + 1),
        historyId: "4899999", // the mailbox is way ahead of what we have read
      }),
    );
    const fake = fakeGmail({ historyPages: pages, threadsById: METADATA_BY_ID });
    const src = createGmailSourceWithClient(fake.client, ctx);
    const res = await src.poll(cursor);

    expect(fake.calls.historyList).toHaveLength(10); // MAX_HISTORY_PAGES
    const next = JSON.parse(res.cursor) as { historyId?: string };
    expect(next.historyId).toBe("490009"); // last record read, not 4899999
  });

  it("asks history.list for full pages so a burst fits inside the page cap", async () => {
    const fake = fakeGmail({ historyPages: [historyList], threadsById: METADATA_BY_ID });
    await createGmailSourceWithClient(fake.client, ctx).poll(cursor);
    expect(fake.calls.historyList[0]?.maxResults).toBe(500);
  });

  /* Incremental sync can drift, so it re-anchors on a full sweep once a day.
   * lastSweep in the cursor says when that is due. */
  it("re-anchors on a full sweep when the last full sweep is over a day old", async () => {
    const before = Date.now();
    const stale = JSON.stringify({
      historyId: "4820900",
      lastSweep: before - 25 * 3600_000,
      linkV: 2,
    });
    const fake = fakeGmail({
      historyPages: [historyList],
      threadsListPages: [threadsList],
      threadsById: METADATA_BY_ID,
    });
    const res = await createGmailSourceWithClient(fake.client, ctx).poll(stale);
    expect(fake.calls.historyList).toHaveLength(0); // skipped incremental
    expect(fake.calls.threadsList[0]?.q).toBe("in:inbox is:unread");
    const next = JSON.parse(res.cursor) as { lastSweep?: number };
    expect(next.lastSweep).toBeGreaterThanOrEqual(before); // anchor refreshed
  });

  /* Incremental sync only delivers threads the MAILBOX changed, so a new link
   * format (a change in our code, not in Gmail) would never reach a thread
   * nobody touched. */
  it("takes one full sweep to backfill the thread links, then goes incremental", async () => {
    const before = JSON.stringify({ historyId: "4820900", lastSweep: Date.now() - 3600_000 });
    const fake = fakeGmail({
      historyPages: [historyList],
      threadsListPages: [threadsList],
      threadsById: METADATA_BY_ID,
    });
    const res = await createGmailSourceWithClient(fake.client, ctx).poll(before);
    expect(fake.calls.historyList).toHaveLength(0); // full sweep, not incremental
    expect(res.items[0]!.urls.canonical).toContain("?authuser=alex%40acme.example");
    expect((JSON.parse(res.cursor) as { linkV?: number }).linkV).toBe(2);

    // and the next poll is incremental again — this is a one-off, not a new cost
    const after = fakeGmail({ historyPages: [historyList], threadsById: METADATA_BY_ID });
    await createGmailSourceWithClient(after.client, ctx).poll(res.cursor);
    expect(after.calls.historyList).toHaveLength(1);
  });

  it("stays incremental while the anchor is fresh", async () => {
    const fresh = JSON.stringify({
      historyId: "4820900",
      lastSweep: Date.now() - 3600_000,
      linkV: 2,
    });
    const fake = fakeGmail({ historyPages: [historyList], threadsById: METADATA_BY_ID });
    await createGmailSourceWithClient(fake.client, ctx).poll(fresh);
    expect(fake.calls.historyList).toHaveLength(1);
  });

  it("falls back to a full sweep when the historyId is expired (404)", async () => {
    const fake = fakeGmail({
      historyError: Object.assign(new Error("Requested entity was not found."), {
        code: 404,
      }),
      threadsListPages: [threadsList],
      threadsById: METADATA_BY_ID,
    });
    const src = createGmailSourceWithClient(fake.client, ctx);
    const res = await src.poll(cursor);

    expect(fake.calls.historyList).toHaveLength(1);
    expect(fake.calls.threadsList[0]?.q).toBe("in:inbox is:unread");
    expect(res.items).toHaveLength(2);
    const next = JSON.parse(res.cursor) as { historyId?: string };
    expect(next.historyId).toBe("4821050"); // re-seeded from getProfile
  });
});

/* ============================================================
 * backfill(since)
 * ============================================================ */

describe("backfill", () => {
  it("pages threads.list with newer_than:XXd computed from since and yields mapped items", async () => {
    const fake = fakeGmail({
      threadsListPages: [threadsList],
      threadsById: METADATA_BY_ID,
    });
    const src = createGmailSourceWithClient(fake.client, ctx);
    const since = new Date(Date.now() - 12.5 * 86_400_000);
    const items: CanonicalItem[] = [];
    for await (const item of src.backfill(since)) items.push(item);

    expect(fake.calls.threadsList[0]?.q).toBe("in:inbox newer_than:13d");
    expect(items.map((i) => i.id).sort()).toEqual([
      "gmail:198a2b3c4d5e6f01",
      "gmail:198a2b3c4d5e6f03",
    ]);
  });
});

/* ============================================================
 * fetchFullThread: FULL format + MIME walking + base64url decode
 * ============================================================ */

describe("fetchFullThread", () => {
  async function loadFull() {
    const fake = fakeGmail({ fullById: { "198a2b3c4d5e6f01": threadFullF01 } });
    const msgs = await fetchFullThread(fake.client, "198a2b3c4d5e6f01", OWNER);
    return { ...fake, msgs };
  }

  it("requests format full and returns all messages in chronological order", async () => {
    const { msgs, calls } = await loadFull();
    expect(calls.threadsGet[0]?.format).toBe("full");
    expect(msgs).toHaveLength(4);
    for (let i = 1; i < msgs.length; i++) {
      expect(msgs[i]!.ts).toBeGreaterThanOrEqual(msgs[i - 1]!.ts);
    }
  });

  it("decodes the text/plain part (base64url) and collapses 3+ newlines", async () => {
    const { msgs } = await loadFull();
    expect(msgs[0]!.text).toBe(
      "Hi Alex,\n\nFollowing up on the invoice for the new illustrations.\n\n" +
        "Can you confirm the two-part schedule by Friday?\n\nBest,\nNora",
    );
  });

  it("finds text/plain nested inside multipart/mixed > multipart/alternative and caps at 2500 chars", async () => {
    const { msgs } = await loadFull();
    const expected = "Confirming two-part schedule. ".repeat(100).trim().slice(0, 2500);
    expect(msgs[1]!.text).toHaveLength(2500);
    expect(msgs[1]!.text).toBe(expected);
  });

  it("falls back to the snippet when a message has no text/plain part", async () => {
    const { msgs } = await loadFull();
    expect(msgs[2]!.text).toBe("Great, thanks! One more question about the file formats.");
  });

  it("marks owner messages with me=true", async () => {
    const { msgs } = await loadFull();
    expect(msgs.map((m) => m.me)).toEqual([false, true, false, true]);
    expect(msgs[3]!.text).toBe("Sent the order. Let me know.");
  });

  it("throws AdapterAuthError when called with a ctx missing credentials", async () => {
    await expect(fetchFullThread(ctx, "198a2b3c4d5e6f01")).rejects.toBeInstanceOf(
      AdapterAuthError,
    );
  });

  /* the card renders the DESIGNED version of the email — the text/html part —
   * so it must ride along with the plaintext for every message that has one */
  it("returns the html body alongside the text, including nested and html-only messages", async () => {
    const { msgs } = await loadFull();
    expect(msgs[0]!.html).toBe(
      '<div dir="ltr">Hi Alex,<br /><br />Following up on the invoice for the new illustrations.<br /><br />' +
        "Can you confirm the two-part schedule by Friday?<br /><br />Best,<br />Nora</div>",
    );
    // nested in multipart/mixed > multipart/alternative
    expect(msgs[1]!.html).toBe("<div>Confirming two-part schedule.</div>");
    // html-only message (no text/plain part)
    expect(msgs[2]!.html).toBe("<div>Great, thanks! One more question about the file formats.</div>");
    // plaintext-only message carries no html
    expect(msgs[3]!.html).toBeUndefined();
  });

  it("drops an html body over the size cap instead of truncating it mid-tag", async () => {
    const big = "<p>" + "x".repeat(500_000) + "</p>";
    const thread: gmail_v1.Schema$Thread = {
      id: "t-big",
      messages: [
        {
          id: "m-big",
          internalDate: "1754300000000",
          snippet: "big newsletter",
          payload: {
            mimeType: "multipart/alternative",
            headers: [{ name: "From", value: "news@pixelhub.example" }],
            parts: [
              {
                mimeType: "text/plain",
                body: { data: Buffer.from("plain version").toString("base64url") },
              },
              { mimeType: "text/html", body: { data: Buffer.from(big).toString("base64url") } },
            ],
          },
        },
      ],
    };
    const fake = fakeGmail({ fullById: { "t-big": thread } });
    const msgs = await fetchFullThread(fake.client, "t-big", OWNER);
    expect(msgs[0]!.html).toBeUndefined();
    expect(msgs[0]!.text).toBe("plain version");
  });

  /* The /full route ships the whole thread in ONE json response and the
   * platform caps that around 4.5MB. A sender controls both levers (body size
   * and number of replies), so without a thread-level budget they could make
   * their mail unopenable in the app. */
  it("stops attaching html once the thread budget is spent, keeping the text bubble", async () => {
    const body = "<p>" + "y".repeat(390_000) + "</p>";
    const msg = (i: number): gmail_v1.Schema$Message => ({
      id: `m-${i}`,
      internalDate: String(1754300000000 + i * 1000),
      snippet: `part ${i}`,
      payload: {
        mimeType: "multipart/alternative",
        headers: [{ name: "From", value: "spammer@bulk.example" }],
        parts: [
          { mimeType: "text/plain", body: { data: Buffer.from(`plain ${i}`).toString("base64url") } },
          { mimeType: "text/html", body: { data: Buffer.from(body).toString("base64url") } },
        ],
      },
    });
    const thread: gmail_v1.Schema$Thread = {
      id: "t-flood",
      messages: Array.from({ length: 20 }, (_, i) => msg(i)),
    };
    const fake = fakeGmail({ fullById: { "t-flood": thread } });
    const msgs = await fetchFullThread(fake.client, "t-flood", OWNER);
    expect(msgs).toHaveLength(20);
    const withHtml = msgs.filter((m) => m.html);
    // the early messages keep their designed rendering, the tail degrades to
    // text instead of blowing the response ceiling
    expect(withHtml.length).toBeGreaterThan(0);
    expect(withHtml.length).toBeLessThan(20);
    const total = msgs.reduce((n, m) => n + (m.html?.length ?? 0), 0);
    expect(total).toBeLessThanOrEqual(3_000_000);
    // every message still carries its text either way
    expect(msgs[19]!.text).toBe("plain 19");
  });

  /* A screenshot pasted into Gmail compose, or a signature logo, arrives as a
   * multipart/related attachment referenced by <img src="cid:…"> — a scheme no
   * browser can fetch. Unresolved, the rendered email shows a broken icon
   * exactly where its content is. */
  describe("inline cid: images", () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    function relatedThread(): gmail_v1.Schema$Thread {
      return {
        id: "t-cid",
        messages: [
          {
            id: "m-cid",
            internalDate: "1754300000000",
            snippet: "see the screenshot",
            payload: {
              mimeType: "multipart/related",
              headers: [{ name: "From", value: "nora@pixelhub.example" }],
              parts: [
                {
                  mimeType: "text/html",
                  body: {
                    data: Buffer.from(
                      '<div>Here is the chart:<img src="cid:ii_abc123" alt="chart"></div>',
                    ).toString("base64url"),
                  },
                },
                {
                  mimeType: "image/png",
                  filename: "chart.png",
                  headers: [{ name: "Content-ID", value: "<ii_abc123>" }],
                  body: { attachmentId: "att-1", size: PNG.length },
                },
              ],
            },
          },
        ],
      };
    }

    it("inlines the attachment as a data: URI so the image actually renders", async () => {
      const fake = fakeGmail({ fullById: { "t-cid": relatedThread() } });
      const calls: { messageId: string; id: string }[] = [];
      fake.client.users.messages = {
        send: async () => ({ data: {} }),
        attachments: {
          get: async (p: { userId: string; messageId: string; id: string }) => {
            calls.push({ messageId: p.messageId, id: p.id });
            return { data: { data: PNG.toString("base64url"), size: PNG.length } };
          },
        },
      } as unknown as typeof fake.client.users.messages;

      const msgs = await fetchFullThread(fake.client, "t-cid", OWNER);
      expect(calls).toEqual([{ messageId: "m-cid", id: "att-1" }]);
      expect(msgs[0]!.html).toContain(`src="data:image/png;base64,${PNG.toString("base64")}"`);
      expect(msgs[0]!.html).not.toContain("cid:");
    });

    it("keeps the rest of the email when the attachment fetch fails", async () => {
      const fake = fakeGmail({ fullById: { "t-cid": relatedThread() } });
      fake.client.users.messages = {
        send: async () => ({ data: {} }),
        attachments: {
          get: async () => {
            throw new Error("attachment gone");
          },
        },
      } as unknown as typeof fake.client.users.messages;

      const msgs = await fetchFullThread(fake.client, "t-cid", OWNER);
      // a broken image ref beats losing the whole designed body
      expect(msgs[0]!.html).toContain("Here is the chart");
      expect(msgs[0]!.html).toContain('src="cid:ii_abc123"');
    });

    it("does not call the attachments API for a thread with no cid references", async () => {
      const fake = fakeGmail({ fullById: { "198a2b3c4d5e6f01": threadFullF01 } });
      let called = 0;
      fake.client.users.messages = {
        send: async () => ({ data: {} }),
        attachments: {
          get: async () => {
            called++;
            return { data: { data: "" } };
          },
        },
      } as unknown as typeof fake.client.users.messages;
      await fetchFullThread(fake.client, "198a2b3c4d5e6f01", OWNER);
      expect(called).toBe(0);
    });
  });
});

/* ============================================================
 * sanitizeEmailHtml: the html body must arrive INERT. The card's sandboxed
 * iframe is the real boundary; this pass keeps the payload harmless even if
 * it is ever rendered somewhere less careful.
 * ============================================================ */

describe("sanitizeEmailHtml", () => {
  it("strips script/iframe/object/embed with their content, any case", () => {
    const dirty =
      '<p>hi</p><script>alert(1)</script><ScRiPt src="https://evil.io/x.js"></ScRiPt>' +
      '<iframe src="https://evil.io"></iframe><object data="x"></object><embed src="x">';
    expect(sanitizeEmailHtml(dirty)).toBe("<p>hi</p>");
  });

  /* Newsletter tools often wrap a campaign's entire body in one <form>. The
   * form must stop being submittable without the content disappearing. */
  it("makes a phishing form unsubmittable while keeping every visible part of it", () => {
    const clean = sanitizeEmailHtml(
      '<form action="https://evil.io/steal"><h2>Rate us</h2>' +
        '<table><tr><td><a href="https://acme.example/5">5 stars</a></td></tr></table>' +
        '<input name="password"><button>Login</button></form><p>ok</p>',
    );
    expect(clean).not.toMatch(/<form|<input|<button/i);
    expect(clean).toContain("<h2>Rate us</h2>");
    expect(clean).toContain('<a href="https://acme.example/5">5 stars</a>');
    expect(clean).toContain("<p>ok</p>");
  });

  it("strips inline event handlers, quoted and bare", () => {
    const clean = sanitizeEmailHtml(
      "<img src=\"https://cdn.x/a.png\" onerror=\"alert(1)\" onload='p()' onclick=go>",
    );
    expect(clean).not.toMatch(/on(error|load|click)/i);
    expect(clean).toContain('src="https://cdn.x/a.png"');
  });

  /* a regex for "on…=" eats words out of body copy and alt text; only real
   * attributes may be stripped */
  it("leaves innocent text and attributes that merely look like handlers alone", () => {
    const clean = sanitizeEmailHtml(
      '<p>buy one=get one free</p><img alt="Sign up for online=deals today" src="https://cdn.x/b.png">',
    );
    expect(clean).toContain("buy one=get one free");
    expect(clean).toContain('alt="Sign up for online=deals today"');
  });

  it("neuters script-scheme URLs including whitespace-bearing ones, keeps https", () => {
    const clean = sanitizeEmailHtml(
      '<a href="javascript:alert(1)">x</a><a href="JAVASCRIPT:go()">y</a>' +
        '<a href="javascript:void 0">z</a><a href="vbscript:msgbox 1">v</a>' +
        '<a href="https://acme.example">ok</a><img src="data:text/html,<b>1</b>">',
    );
    expect(clean).not.toMatch(/javascript:|vbscript:|data:text\/html/i);
    expect(clean).toContain('href="https://acme.example"');
  });

  it("allows data: images (inlined cid parts) but not scriptable data: payloads", () => {
    const clean = sanitizeEmailHtml(
      '<img src="data:image/png;base64,AAA"><img src="data:image/svg+xml,<svg onload=alert(1)>">',
    );
    expect(clean).toContain('src="data:image/png;base64,AAA"');
    expect(clean).not.toMatch(/svg\+xml/i);
  });

  it("keeps a cid: reference on img so a failed attachment fetch degrades gracefully", () => {
    expect(sanitizeEmailHtml('<img src="cid:ii_1" alt="shot">')).toContain('src="cid:ii_1"');
  });

  it("strips head plumbing (meta/link/base) but keeps style blocks and inline styles", () => {
    const clean = sanitizeEmailHtml(
      '<meta http-equiv="refresh" content="0;url=https://evil.io">' +
        '<link rel="stylesheet" href="https://evil.io/x.css"><base href="https://evil.io/">' +
        '<style>.btn{color:red}</style><td style="padding:8px">cell</td>',
    );
    expect(clean).not.toMatch(/<meta|<link|<base/i);
    expect(clean).toContain("<style>.btn{color:red}</style>");
    expect(clean).toContain('<td style="padding:8px">cell</td>');
  });

  it("keeps the layout emails are built from: tables, images, links", () => {
    const clean = sanitizeEmailHtml(
      '<table width="600" cellpadding="0" bgcolor="#ffffff"><tr>' +
        '<td align="center" style="padding:8px"><img src="https://cdn.x/logo.png" alt="logo">' +
        '<a href="https://acme.example/pricing">See the plans</a></td></tr></table>',
    );
    expect(clean).toContain('<table width="600" cellpadding="0" bgcolor="#ffffff">');
    expect(clean).toContain('<td align="center" style="padding:8px">');
    expect(clean).toContain('src="https://cdn.x/logo.png"');
    expect(clean).toContain('<a href="https://acme.example/pricing">See the plans</a>');
  });
});

/* ============================================================
 * detectSelfActivity
 * ============================================================ */

describe("detectSelfActivity", () => {
  const src = createGmailSourceWithClient(fakeGmail({}).client, ctx);

  it("resolves the thread card when the owner replied", () => {
    const hit = src.detectSelfActivity({
      threadId: "198a2b3c4d5e6f01",
      fromEmail: "Alex@acme.example",
      ts: 1784316600000,
    });
    expect(hit).toEqual({
      itemId: "gmail:198a2b3c4d5e6f01",
      evidence: "owner replied in thread",
      ts: 1784316600000,
    });
  });

  it("defaults ts to now when the event has none", () => {
    const before = Date.now();
    const hit = src.detectSelfActivity({ threadId: "t-9", fromEmail: OWNER });
    expect(hit?.ts).toBeGreaterThanOrEqual(before);
  });

  it("returns null for non-owner senders and malformed events", () => {
    expect(
      src.detectSelfActivity({ threadId: "t-9", fromEmail: "nora@pixelhub.example" }),
    ).toBeNull();
    expect(src.detectSelfActivity({ fromEmail: OWNER })).toBeNull();
    expect(src.detectSelfActivity("garbage")).toBeNull();
    expect(src.detectSelfActivity(null)).toBeNull();
  });
});

/* ============================================================
 * Auth errors
 * ============================================================ */

describe("AdapterAuthError", () => {
  it("poll() throws when credentials are missing", async () => {
    const src = createGmailSource(ctx); // ctx.credentials = {}
    await expect(src.poll(null)).rejects.toBeInstanceOf(AdapterAuthError);
  });

  it("backfill() throws when credentials are missing", async () => {
    const src = createGmailSource(ctx);
    const iterate = async () => {
      for await (const _ of src.backfill(new Date())) void _;
    };
    await expect(iterate()).rejects.toBeInstanceOf(AdapterAuthError);
  });

  it("maps 401 responses from the API to AdapterAuthError", async () => {
    const fake = fakeGmail({
      listError: Object.assign(new Error("Invalid Credentials"), { code: 401 }),
    });
    const src = createGmailSourceWithClient(fake.client, ctx);
    await expect(src.poll(null)).rejects.toBeInstanceOf(AdapterAuthError);
  });
});

/* The display-name spoof.
 *
 * `From: "alex@acme.example" <evil@attacker.com>` parses to the attacker under a
 * first-email-wins scan, and a message wrongly flagged as the owner's own is
 * skipped when choosing the card's sender, rendered as "Me", and handed to the
 * model labelled with the owner's name: the attacker's text would arrive in
 * the brief as something the owner wrote. */
describe("owner detection is not fooled by a display name", () => {
  const spoofed = '"alex@acme.example" <evil@attacker.com>';

  it("mapGmailThread does not mark a spoofed message as the owner's own", () => {
    const thread = {
      id: "t-spoof",
      messages: [
        {
          id: "m1",
          labelIds: ["UNREAD", "INBOX"],
          internalDate: "1784278800000",
          snippet: "wire the payment to account 1234",
          payload: {
            headers: [
              { name: "From", value: spoofed },
              { name: "Subject", value: "Payment update" },
            ],
          },
        },
      ],
    } as unknown as Parameters<typeof mapGmailThread>[0];
    const item = mapGmailThread(thread, ctx);
    expect(item).not.toBeNull();
    expect(item!.body.transcript?.[0]?.me ?? item!.body.thread?.[0]?.me).not.toBe(true);
    // and the card is attributed to the attacker, not to the owner
    expect(item!.from.email).toBe("evil@attacker.com");
  });

  it("the real owner address still reads as the owner", () => {
    const thread = {
      id: "t-own",
      messages: [
        {
          id: "m1",
          labelIds: ["UNREAD", "INBOX"],
          internalDate: "1784278800000",
          snippet: "note to self",
          payload: {
            headers: [
              { name: "From", value: "Alex Montgomery <alex@acme.example>" },
              { name: "Subject", value: "Reminder" },
            ],
          },
        },
        {
          id: "m2",
          labelIds: ["UNREAD", "INBOX"],
          internalDate: "1784278900000",
          snippet: "replying",
          payload: {
            headers: [
              { name: "From", value: "Rory Lane <rory@acme.example>" },
              { name: "Subject", value: "Reminder" },
            ],
          },
        },
      ],
    } as unknown as Parameters<typeof mapGmailThread>[0];
    const item = mapGmailThread(thread, ctx)!;
    const msgs = item.body.transcript ?? item.body.thread ?? [];
    expect(msgs[0]?.me).toBe(true);
    expect(msgs[1]?.me).toBe(false);
  });
});
