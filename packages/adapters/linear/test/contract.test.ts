/* Contract test: recorded-style Linear SDK fixtures -> three-lane sweep ->
 * CanonicalItem, end-to-end through createLinearSourceWithClient. A
 * fixture-backed fake client is injected, so nothing hits the network.
 * Parser changes must break this.
 *
 * Runs the whole poll contract twice: once with plain fixture objects and
 * once with every relation wrapped in a Promise, mirroring the real SDK's
 * lazy relation getters. Mapping code must accept both. */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AdapterContext, CanonicalItem, PollResult } from "@mission-control/core";
import { CanonicalItemSchema, contentHash } from "@mission-control/core";
import { vi } from "vitest";
import { createLinearSourceWithClient } from "../src/source";
import { fetchIssueDetail, fetchIssueDetailRaw, fetchIssueNow } from "../src/index";
import type {
  LinearAttachmentNode,
  LinearClientLike,
  LinearCommentNode,
  LinearIssueNode,
  LinearNotificationNode,
} from "../src/types";
import notificationsFixture from "../fixtures/notifications.json";
import assignedFixture from "../fixtures/issues.assigned.json";
import triageFixture from "../fixtures/issues.triage.json";
import detailFixture from "../fixtures/issue-detail.GRO-412.json";

const NOW = new Date("2026-07-18T12:00:00Z"); // fixtures are dated around 2026-07-17

const GRO412_ID = "00000000-0000-4000-8000-000000000412";

const ctx: AdapterContext = {
  userId: "user-1",
  config: {
    owner: {
      email: "alex@acme.example",
      name: "Alex Montgomery",
      firstName: "Alex",
      linearUserEmail: "alex@acme.example",
    },
    linear: {
      triageTeam: "GRO",
      triageStatus: "Triage",
      lookbackDays: 7,
    },
    slack: { lookbackDays: 3 },
    freshHours: 24,
  },
  credentials: { apiKey: "lin_api_fake" },
  // this owner opted into the app managing their Linear inbox (noise
  // dismissal). Without the flag none of that happens: see
  // auto-clear.test.ts for the default.
  autoClear: { linear: true },
};

type Mode = "plain" | "lazy";

interface IssuesCall {
  first?: number;
  includeArchived?: boolean;
  filter: Record<string, unknown>;
}

interface NotifCall {
  first?: number;
  after?: string | null;
  filter?: Record<string, unknown>;
}

interface CallLog {
  notificationCalls: NotifCall[];
  issuesCalls: IssuesCall[];
  issueIds: string[];
}

const notifNodes = (notificationsFixture as unknown as { nodes: LinearNotificationNode[] })
  .nodes;
const assignedNodes = (assignedFixture as unknown as { nodes: LinearIssueNode[] }).nodes;
const triageNodes = (triageFixture as unknown as { nodes: LinearIssueNode[] }).nodes;
const detail = detailFixture as unknown as {
  issue: LinearIssueNode;
  comments: { nodes: LinearCommentNode[] };
  attachments: { nodes: LinearAttachmentNode[] };
};

function makeFakeClient(mode: Mode): { client: LinearClientLike; calls: CallLog } {
  const calls: CallLog = { notificationCalls: [], issuesCalls: [], issueIds: [] };

  // in lazy mode every relation becomes a promise, like the real SDK getters
  const wrapIssue = (i: LinearIssueNode): LinearIssueNode =>
    mode === "plain"
      ? i
      : {
          ...i,
          state: Promise.resolve(i.state),
          assignee: Promise.resolve(i.assignee),
          creator: Promise.resolve(i.creator),
          project: Promise.resolve(i.project),
        };

  const wrapNotif = (n: LinearNotificationNode): LinearNotificationNode => {
    if (mode === "plain") return n;
    const issue = n.issue as LinearIssueNode | null | undefined;
    return {
      ...n,
      actor: Promise.resolve(n.actor),
      issue: issue ? Promise.resolve(wrapIssue(issue)) : undefined,
    };
  };

  const wrapComment = (c: LinearCommentNode): LinearCommentNode =>
    mode === "plain" ? c : { ...c, user: Promise.resolve(c.user) };

  const client: LinearClientLike = {
    async notifications(variables) {
      calls.notificationCalls.push({
        first: variables?.first,
        after: variables?.after,
        filter: variables?.filter,
      });
      return { nodes: notifNodes.map(wrapNotif) };
    },
    async issues(variables) {
      const filter = (variables?.filter ?? {}) as Record<string, unknown>;
      calls.issuesCalls.push({
        first: variables?.first,
        includeArchived: variables?.includeArchived,
        filter,
      });
      if ("assignee" in filter) return { nodes: assignedNodes.map(wrapIssue) };
      if ("team" in filter) return { nodes: triageNodes.map(wrapIssue) };
      return { nodes: [] };
    },
    async issue(id) {
      calls.issueIds.push(id);
      if (id !== detail.issue.id) throw new Error(`no issue fixture for ${id}`);
      return {
        ...wrapIssue(detail.issue),
        comments: async () => ({ nodes: detail.comments.nodes.map(wrapComment) }),
        attachments: async () => ({ nodes: detail.attachments.nodes }),
      };
    },
  };
  return { client, calls };
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

describe.each<Mode>(["plain", "lazy"])(
  "createLinearSourceWithClient — poll() contract (%s relations)",
  (mode) => {
    let items: CanonicalItem[];
    let cursor: string;
    let calls: CallLog;
    let inbox: PollResult["inbox"];
    let reconcile: PollResult["reconcile"];

    beforeAll(async () => {
      const fake = makeFakeClient(mode);
      calls = fake.calls;
      const adapter = createLinearSourceWithClient(fake.client, ctx);
      const res = await adapter.poll(null);
      items = res.items;
      cursor = res.cursor;
      inbox = res.inbox;
      reconcile = res.reconcile;
    });

    const byKey = (key: string) => {
      const item = items.find((i) => i.sourceMeta.key === key);
      if (!item) throw new Error(`expected item for ${key}`);
      return item;
    };

    it("queries the three lanes with the configured window and filters", () => {
      // lane a: the inbox walk. Linear's NotificationFilter has no unread
      // field, so the sweep pages a wide createdAt window and filters unread
      // itself. A single page would strand everything older.
      expect(calls.notificationCalls).toHaveLength(1);
      expect(calls.notificationCalls[0].first).toBe(100);
      expect(calls.notificationCalls[0].after ?? null).toBeNull();
      expect(calls.notificationCalls[0].filter).toEqual({
        createdAt: { gte: "2026-06-18T12:00:00.000Z" }, // NOW − 30d
      });
      expect(calls.issuesCalls).toHaveLength(2);
      const [mine, triage] = calls.issuesCalls;
      // lane b: assigned to owner, updated within lookbackDays
      expect(mine.filter).toEqual({
        assignee: { email: { eq: "alex@acme.example" } },
        updatedAt: { gte: "2026-07-11T12:00:00.000Z" },
      });
      expect(mine.includeArchived).toBe(false);
      // lane c: triage team + triage status, NO time window (standing queue:
      // triage items that have sat untouched for weeks must still surface)
      expect(triage.filter).toEqual({
        team: { key: { eq: "GRO" } },
        state: { name: { eq: "Triage" } },
      });
      expect(triage.first).toBe(100);
    });

    /* A config naming the team KEY filters by key, so renaming the team in
     * Linear cannot empty the triage lane. */
    it("filters the triage lane by team key when the config names a key", async () => {
      const keyed = { ...ctx, config: { ...ctx.config, linear: { ...ctx.config.linear, triageTeam: "GRO" } } };
      const { client, calls: c } = makeFakeClient(mode);
      await createLinearSourceWithClient(client, keyed).poll(null);
      expect(c.issuesCalls[1]!.filter).toEqual({ team: { key: { eq: "GRO" } }, state: { name: { eq: "Triage" } } });
    });

    it("merges the three lanes into ONE item per issue, newest first", () => {
      // 6 issue cards + 1 card for the issue-less projectUpdateCreated
      expect(items).toHaveLength(7);
      expect(new Set(items.map((i) => i.id)).size).toBe(7);
      expect(items.map((i) => i.sourceMeta.key ?? i.kind)).toEqual([
        "GRO-401", // 2026-07-17T20:15:42
        "GRO-431", // 2026-07-17T18:40:00
        "GRO-412", // 2026-07-17T16:45:09
        "GRO-430", // 2026-07-17T14:22:10
        "notification", // 2026-07-17T08:00:00, projectUpdateCreated
        "GRO-395", // 2026-07-17T07:45:00
        "GRO-389", // 2026-07-16T13:05:27
      ]);
    });

    it("same issue in notifications + assigned lane -> ONE item, kind issue_mine", () => {
      const merged = items.filter((i) => i.id === `linear:${GRO412_ID}`);
      expect(merged).toHaveLength(1);
      const item = merged[0];
      expect(item.kind).toBe("issue_mine");
      // notification types collected oldest-first
      expect(item.sourceMeta.notificationTypes).toEqual([
        "issueAssignedToYou",
        "issueNewComment",
      ]);
      // from = actor of the newest inbox notification, not the creator
      expect(item.from).toEqual({
        name: "Felix Rossi",
        email: "felix@acme.example",
        externalId: "00000000-0000-4000-8000-000000009004",
      });
    });

    it("read notifications never become items", () => {
      // GRO-360's only notification has readAt set -> handled natively
      expect(items.find((i) => i.sourceMeta.key === "GRO-360")).toBeUndefined();
      expect(items.every((i) => i.id.startsWith("linear:"))).toBe(true);
    });

    /* An issue-less notification (pull-request review request, project update,
     * document mention) must not be dropped: that leaves it unread in Linear
     * AND invisible here. It becomes a card built from the Notification
     * interface's own title/subtitle/url. */
    it("an issue-less notification becomes its own card instead of being dropped", () => {
      const card = items.find((i) => i.kind === "notification");
      expect(card).toBeDefined();
      expect(card!.id).toBe("linear:notif:00000000-0000-4000-8000-000000006003");
      expect(card!.title).toBe("Project Northstar — weekly update");
      expect(card!.body.snippet).toBe("Dana Ortiz posted a project update");
      expect(card!.urls.canonical).toBe(
        "https://linear.app/acme/project/project-northstar",
      );
      expect(card!.from.name).toBe("Dana Ortiz");
      expect(card!.ts).toBe(Date.parse("2026-07-17T08:00:00.000Z"));
      // carries the notification id so Done marks it read in Linear
      expect(card!.sourceMeta.notificationIds).toEqual([
        "00000000-0000-4000-8000-000000006003",
      ]);
      // no issue behind it -> no identifier, so the card hides issue-only UI
      expect(card!.sourceMeta.key).toBeUndefined();
    });

    it("accounts for every unread notification, none stranded", () => {
      // 3 unread in the fixture (the 4th has readAt): 2 on GRO-412, 1 project
      expect(inbox).toMatchObject({
        unread: 3,
        surfaced: 3,
        cleaned: 0,
        snoozed: 0,
        stranded: 0,
      });
      // the log says whether the app may write to this inbox at all
      expect(typeof inbox?.managed).toBe("boolean");
    });

    /* The unread walk only sees unread notifications, and one can leave that
     * set for reasons other than the person reading it. Notification-driven
     * kinds are therefore checked by id (checkHandled), never by absence; only
     * the triage lane, which enumerates the routing queue independently, may
     * reconcile by absence. */
    it("reconciles ONLY the triage lane, never the notification-driven kinds", () => {
      expect(reconcile?.kinds).toEqual(["issue_triage"]);
    });

    it("never acks a notification just because it became a card", async () => {
      // an ack would make native read-sync impossible: a notification read by
      // the app is indistinguishable from one read by the person. Cards keep
      // the ids, checkHandled reads the person's own readAt later.
      const fake = makeFakeClient(mode);
      const res = await createLinearSourceWithClient(fake.client, ctx).poll(null);
      expect("ackNotifications" in res).toBe(false);
      const card = res.items.find((i) => i.sourceMeta.key === "GRO-412")!;
      expect((card.sourceMeta.notificationIds as string[]).length).toBe(2);
    });

    it("maps id, title, url, ts and body per the spec", () => {
      const item = byKey("GRO-412");
      expect(item.id).toBe(`linear:${GRO412_ID}`);
      expect(item.title).toBe(
        "GRO-412 · Fix duplicate welcome emails for new trials",
      );
      expect(item.urls.canonical).toBe(
        "https://linear.app/acme/issue/GRO-412/fix-duplicate-welcome-emails-for-new-trials",
      );
      expect(item.ts).toBe(Date.parse("2026-07-17T16:45:09.000Z"));
      expect(item.firstTs).toBe(Date.parse("2026-07-14T10:02:11.000Z"));
      // full description markdown preserved for the in-card Issue panel
      expect(item.body.full).toContain("## Problem");
      expect(item.source).toBe("linear");
      expect(item.userId).toBe("user-1");
    });

    it("composes the snippet as <status>< · due>< · project> — <stripMd(description)>", () => {
      const snippet = byKey("GRO-412").body.snippet;
      expect(snippet.startsWith(
        "In Progress · due 2026-07-21 · Project Northstar — Duplicate welcome emails are being sent to some new trials",
      )).toBe(true);
      expect(snippet).not.toContain("\n"); // stripMd flattened the markdown
      // description capped at 240 chars
      const desc = snippet.split(" — ").slice(1).join(" — ");
      expect(desc.length).toBeLessThanOrEqual(240);
      // no due date -> due segment omitted, project kept
      expect(byKey("GRO-395").body.snippet.startsWith("Done · Help Center Refresh — ")).toBe(
        true,
      );
      // no due date and no project -> both segments omitted
      expect(byKey("GRO-389").body.snippet.startsWith("Canceled — Superseded")).toBe(true);
    });

    it("triage-lane items get kind issue_triage and the [GRO Triage] prefix", () => {
      const item = byKey("GRO-430");
      expect(item.kind).toBe("issue_triage");
      expect(
        item.body.snippet.startsWith(
          "[GRO Triage] Triage — Novella needs our API rate limit guide",
        ),
      ).toBe(true);
      // markdown link flattened by stripMd
      expect(item.body.snippet).toContain(
        "Guide draft https://docs.google.com/document/d/example-doc",
      );
      // unassigned triage: from = creator
      expect(item.from.name).toBe("Rory Lane");
      expect(item.sourceMeta.assignee).toBe("");
      expect(item.sourceMeta.statusType).toBe("triage");
    });

    it("assignee = owner wins over the triage lane, prefix stays", () => {
      const item = byKey("GRO-431");
      expect(item.kind).toBe("issue_mine");
      expect(
        item.body.snippet.startsWith(
          "[GRO Triage] Triage · due 2026-07-20 · Project Northstar — PixelHub invoiced",
        ),
      ).toBe(true);
    });

    it("passes Linear numeric priority through untouched", () => {
      expect(byKey("GRO-401").sourceMeta.priority).toBe(1); // urgent
      expect(byKey("GRO-412").sourceMeta.priority).toBe(2); // high
      expect(byKey("GRO-395").sourceMeta.priority).toBe(3); // normal
      expect(byKey("GRO-389").sourceMeta.priority).toBe(4); // low
      expect(byKey("GRO-430").sourceMeta.priority).toBe(0); // none
    });

    it("passes completed/canceled statusType through (policy routes those to AUTO)", () => {
      expect(byKey("GRO-395").sourceMeta.statusType).toBe("completed");
      expect(byKey("GRO-395").sourceMeta.status).toBe("Done");
      expect(byKey("GRO-389").sourceMeta.statusType).toBe("canceled");
      expect(byKey("GRO-389").sourceMeta.status).toBe("Canceled");
    });

    it("fills the remaining sourceMeta fields", () => {
      const meta = byKey("GRO-412").sourceMeta;
      expect(meta.key).toBe("GRO-412");
      expect(meta.status).toBe("In Progress");
      expect(meta.dueDate).toBe("2026-07-21");
      expect(meta.project).toBe("Project Northstar");
      expect(meta.assignee).toBe("Alex Montgomery");
      expect(meta.created).toBe(Date.parse("2026-07-14T10:02:11.000Z"));
      // items without inbox notifications carry no notificationTypes key
      expect(byKey("GRO-401").sourceMeta.notificationTypes).toBeUndefined();
    });

    it("derives contentHash from title + snippet + ts via the core hash", () => {
      for (const item of items) {
        expect(item.contentHash).toBe(
          contentHash(item.title + item.body.snippet + String(item.ts)),
        );
      }
    });

    it("emits schema-valid CanonicalItems only", () => {
      for (const item of items) {
        const parsed = CanonicalItemSchema.safeParse(item);
        expect(parsed.success).toBe(true);
      }
    });

    it('returns a {"lastSweep": epoch_ms} JSON cursor', () => {
      const parsed = JSON.parse(cursor) as { lastSweep: number };
      expect(parsed).toEqual({ lastSweep: NOW.getTime() });
    });
  },
);

describe("poll() cursor handling", () => {
  it("accepts a previous cursor and malformed cursors without throwing", async () => {
    const adapter = createLinearSourceWithClient(makeFakeClient("plain").client, ctx);
    const first = await adapter.poll(JSON.stringify({ lastSweep: 1752600000000 }));
    expect(first.items).toHaveLength(7);
    const second = await adapter.poll("definitely-not-json");
    expect(second.items).toHaveLength(7);
  });
});

/* The inbox walk. Linear's NotificationFilter has no unread field, so reading
 * a single page would silently strand every older unread notification. */
describe("inbox walk (pagination)", () => {
  const notif = (id: string, createdAt: string, readAt: string | null) => ({
    id,
    type: "issueMention",
    createdAt,
    readAt,
    title: `notification ${id}`,
    actor: { id: "u1", name: "Dane Foley", email: "dane@acme.example" },
  });

  /** paging fake: `pages` of notifications, plus empty issue lanes */
  function pagingClient(pages: ReturnType<typeof notif>[][]) {
    const seen: (string | null | undefined)[] = [];
    const client: LinearClientLike = {
      async notifications(v) {
        seen.push(v?.after ?? null);
        const idx = v?.after ? Number(v.after) : 0;
        const last = idx >= pages.length - 1;
        return {
          nodes: pages[idx] ?? [],
          pageInfo: { hasNextPage: !last, endCursor: String(idx + 1) },
        };
      },
      async issues() {
        return { nodes: [] };
      },
      async issue() {
        throw new Error("not used");
      },
    };
    return { client, seen };
  }

  const pages3 = () => [
    [notif("a", "2026-07-18T10:00:00.000Z", "2026-07-18T11:00:00.000Z")], // read
    [notif("b", "2026-07-15T10:00:00.000Z", null)], // unread, page 2
    [notif("c", "2026-07-10T10:00:00.000Z", null)], // unread, page 3
  ];

  it("pages until the end of the window and collects unread from every page", async () => {
    const { client, seen } = pagingClient(pages3());
    const res = await createLinearSourceWithClient(client, ctx).poll(null);
    expect(seen).toEqual([null, "1", "2"]);
    expect(res.inbox).toMatchObject({ unread: 2, surfaced: 2, stranded: 0 });
    expect(res.items.map((i) => i.id)).toEqual(["linear:notif:b", "linear:notif:c"]);
    // nobody's notifications are acked on card creation, opted in or not
    expect("ackNotifications" in res).toBe(false);
  });

  it("stops at the page cap and then refuses to reconcile (no false resolves)", async () => {
    // 7 pages > INBOX_MAX_PAGES (6): the walk is incomplete, so an open card
    // missing from this sweep must NOT be treated as handled in Linear
    const pages = Array.from({ length: 7 }, (_, i) => [
      notif(`n${i}`, `2026-07-1${i}T10:00:00.000Z`, "2026-07-18T11:00:00.000Z"),
    ]);
    const { client, seen } = pagingClient(pages);
    const res = await createLinearSourceWithClient(client, ctx).poll(null);
    expect(seen).toHaveLength(6);
    // the notification-driven kinds never reconcile, complete walk or not
    expect(res.reconcile?.kinds ?? []).not.toContain("issue_watch");
    expect(res.reconcile?.kinds ?? []).not.toContain("notification");
  });

  it("leaves a notification snoozed in Linear alone (the owner parked it there)", async () => {
    const snoozed = {
      ...notif("s", "2026-07-17T10:00:00.000Z", null),
      snoozedUntilAt: "2026-07-20T10:00:00.000Z", // NOW is 2026-07-18
    };
    const { client } = pagingClient([[snoozed]]);
    const res = await createLinearSourceWithClient(client, ctx).poll(null);
    expect(res.inbox).toMatchObject({ unread: 1, surfaced: 0, snoozed: 1, stranded: 0 });
    expect(res.items).toHaveLength(0);
  });
});

describe("backfill(since)", () => {
  it("sweeps the same three lanes from the given start", async () => {
    const fake = makeFakeClient("plain");
    const adapter = createLinearSourceWithClient(fake.client, ctx);
    const items: CanonicalItem[] = [];
    for await (const item of adapter.backfill(new Date("2026-07-01T00:00:00Z"))) {
      items.push(item);
    }
    expect(items).toHaveLength(7);
    // lane b (assigned) is windowed from `since`; lane c (triage) is not
    const assignedCall = fake.calls.issuesCalls.find((c) => "assignee" in c.filter);
    expect((assignedCall!.filter.updatedAt as { gte: string }).gte).toBe(
      "2026-07-01T00:00:00.000Z",
    );
    const triageCall = fake.calls.issuesCalls.find((c) => "team" in c.filter);
    expect(triageCall!.filter.updatedAt).toBeUndefined();
  });
});

describe.each<Mode>(["plain", "lazy"])("fetchIssueDetail (%s relations)", (mode) => {
  it("returns description, every comment oldest-first with me detection, attachments", async () => {
    const fake = makeFakeClient(mode);
    const detailResult = await fetchIssueDetail(fake.client, GRO412_ID, ctx);

    expect(fake.calls.issueIds).toEqual([GRO412_ID]);
    // description = full markdown, untouched
    expect(detailResult.description).toBe(detail.issue.description);

    // every comment the card can show, not only the last few: the fixture
    // has 17
    expect(detailResult.comments).toHaveLength(17);
    const times = detailResult.comments.map((c) => c.ts);
    expect([...times].sort((a, b) => a - b)).toEqual(times); // oldest first
    const repro = detailResult.comments.find((c) => c.text.startsWith("Repro confirmed"));
    expect(repro).toEqual({
      from: "Jordan Keller",
      me: false,
      ts: Date.parse("2026-07-14T15:20:00.000Z"),
      // stripMd flattens code spans too, so cards never show raw markdown
      text: "Repro confirmed on staging with trial id trial-0042.",
    });
    const last = detailResult.comments[16];
    expect(last.from).toBe("Felix Rossi");
    expect(last.ts).toBe(Date.parse("2026-07-17T16:45:09.000Z"));

    // me = author email equals ctx.config.owner.linearUserEmail
    const mine = detailResult.comments.filter((c) => c.me);
    expect(mine).toHaveLength(3);
    expect(mine.every((c) => c.from === "Alex Montgomery")).toBe(true);

    // comment bodies run through stripMd (markdown link flattened)
    const linked = detailResult.comments.find((c) => c.text.includes("the duplicate rows"));
    expect(linked?.text).toBe(
      "send log export https://drive.google.com/file/d/example-send-log shows the duplicate rows",
    );

    // an image pasted in a comment: the text shows "[img]", the URL rides
    // alongside so the card can render it inline
    const shot = detailResult.comments.find((c) => c.text.startsWith("Root cause"));
    expect(shot?.text).toContain("[img]");
    expect(shot?.images).toEqual([
      "https://uploads.linear.app/acme/example/double-send.png",
    ]);
    // comments without images carry no images key at all
    expect(repro?.images).toBeUndefined();

    expect(detailResult.attachments).toEqual([
      {
        title: "Welcome email send log 2026-07-15",
        url: "https://drive.google.com/file/d/example-send-log",
      },
      {
        title: "Slack thread: #web-alerts duplicate emails",
        url: "https://acme.slack.com/archives/C0EXAMPLE02/p1784212345000100",
      },
    ]);
  });

  it("marks no comment as me when no ctx is provided", async () => {
    const fake = makeFakeClient(mode);
    const detailResult = await fetchIssueDetail(fake.client, GRO412_ID);
    expect(detailResult.comments.some((c) => c.me)).toBe(false);
  });
});

describe("detectSelfActivity — Linear webhook payloads", () => {
  const adapter = createLinearSourceWithClient(makeFakeClient("plain").client, ctx);

  it("resolves when the owner comments", () => {
    const hit = adapter.detectSelfActivity({
      action: "create",
      type: "Comment",
      data: { id: "c-new", issueId: GRO412_ID, body: "done, shipped" },
      actor: { id: "11111111", name: "Alex Montgomery", email: "alex@acme.example" },
    });
    expect(hit).toMatchObject({
      itemId: `linear:${GRO412_ID}`,
      evidence: "owner commented in Linear",
      ts: NOW.getTime(),
    });
  });

  it("resolves when the owner updates an issue (case-insensitive email)", () => {
    const hit = adapter.detectSelfActivity({
      action: "update",
      type: "Issue",
      data: { id: GRO412_ID, title: "..." },
      actor: { email: "Alex@acme.example" },
    });
    expect(hit).toMatchObject({
      itemId: `linear:${GRO412_ID}`,
      evidence: "owner updated in Linear",
    });
  });

  it("resolves when the owner reads the notification natively", () => {
    const hit = adapter.detectSelfActivity({
      action: "read",
      type: "IssueNotification",
      data: { id: "n-1", issueId: GRO412_ID, readAt: "2026-07-18T11:59:00.000Z" },
    });
    expect(hit).toMatchObject({ itemId: `linear:${GRO412_ID}` });
  });

  it("ignores everyone else and unrelated events", () => {
    expect(
      adapter.detectSelfActivity({
        action: "create",
        type: "Comment",
        data: { issueId: GRO412_ID },
        actor: { email: "felix@acme.example" },
      }),
    ).toBeNull();
    expect(
      adapter.detectSelfActivity({
        action: "create",
        type: "Issue",
        data: { id: GRO412_ID },
        actor: { email: "alex@acme.example" },
      }),
    ).toBeNull(); // create is not an owner-handled-it signal
    expect(adapter.detectSelfActivity(null)).toBeNull();
    expect(adapter.detectSelfActivity("garbage")).toBeNull();
    expect(adapter.detectSelfActivity({ type: "Reaction", action: "create" })).toBeNull();
  });
});

/* The owner's own reply is not an update. updatedAt bumps when the owner
 * comments, and the upsert reopens any card with a strictly newer ts, so the
 * card they just handled would come straight back with only their own words.
 * The item must keep the time of the last FOREIGN activity instead. */
describe("poll() — the owner's own comment is not an update", () => {
  const DANE_TS = "2026-07-17T10:00:00.000Z";
  const OWN_TS = "2026-07-18T11:00:00.000Z";

  function issueWithComments(
    updatedAt: string,
    comments: { body: string; createdAt: string; name: string; email: string }[],
  ): LinearIssueNode {
    return {
      id: "issue-own-1",
      identifier: "GRO-900",
      title: "Welcome email follow-up",
      url: "https://linear.app/acme/issue/GRO-900",
      createdAt: "2026-07-15T09:00:00.000Z",
      updatedAt,
      state: { name: "Triage", type: "triage" },
      creator: { name: "Dane Foley", email: "dane@acme.example" },
      comments: async () => ({
        nodes: comments.map((c) => ({
          body: c.body,
          createdAt: c.createdAt,
          user: { name: c.name, email: c.email },
        })),
      }),
    };
  }

  function clientWith(issue: LinearIssueNode): LinearClientLike {
    return {
      notifications: async () => ({ nodes: [] }),
      issues: async (v) => {
        const filter = (v?.filter ?? {}) as Record<string, unknown>;
        return "team" in filter ? { nodes: [issue] } : { nodes: [] };
      },
      issue: async () => {
        throw new Error("not needed");
      },
    };
  }

  async function pollOne(issue: LinearIssueNode): Promise<CanonicalItem> {
    const res = await createLinearSourceWithClient(clientWith(issue), ctx).poll(null);
    const item = res.items.find((i) => i.id === "linear:issue-own-1");
    expect(item).toBeDefined();
    return item!;
  }

  it("keeps the last foreign activity's ts when the owner's comment explains the bump", async () => {
    const item = await pollOne(
      issueWithComments(OWN_TS, [
        { body: "Can you check the duplicates?", createdAt: DANE_TS, name: "Dane Foley", email: "dane@acme.example" },
        { body: "Done, replied in the thread.", createdAt: OWN_TS, name: "Alex Montgomery", email: "alex@acme.example" },
      ]),
    );
    expect(item.ts).toBe(Date.parse(DANE_TS));
  });

  it("keeps updatedAt when the newest comment is someone else's", async () => {
    const item = await pollOne(
      issueWithComments(OWN_TS, [
        { body: "My take below.", createdAt: DANE_TS, name: "Alex Montgomery", email: "alex@acme.example" },
        { body: "New numbers attached.", createdAt: OWN_TS, name: "Dane Foley", email: "dane@acme.example" },
      ]),
    );
    expect(item.ts).toBe(Date.parse(OWN_TS));
  });

  it("keeps updatedAt when it moved well past the owner's comment (someone changed the issue later)", async () => {
    const item = await pollOne(
      issueWithComments("2026-07-18T11:30:00.000Z", [
        { body: "Done, replied.", createdAt: OWN_TS, name: "Alex Montgomery", email: "alex@acme.example" },
      ]),
    );
    expect(item.ts).toBe(Date.parse("2026-07-18T11:30:00.000Z"));
  });

  it("falls back to createdAt when the owner's comments are the only ones", async () => {
    const item = await pollOne(
      issueWithComments(OWN_TS, [
        { body: "Note to self: add the screenshots.", createdAt: OWN_TS, name: "Alex Montgomery", email: "alex@acme.example" },
      ]),
    );
    expect(item.ts).toBe(Date.parse("2026-07-15T09:00:00.000Z"));
  });

  /* Comments are read for every swept issue, not only the recently active. A
   * quiet task without its discussion gets a new content hash and is briefed
   * again from the description alone. */
  it("a task quiet for days keeps its discussion and its content hash", async () => {
    const issue = issueWithComments(OWN_TS, [
      { body: "Decided: publish on Monday.", createdAt: OWN_TS, name: "Dane Foley", email: "dane@acme.example" },
    ]);
    vi.setSystemTime(Date.parse(OWN_TS) + 3_600_000);
    const fresh = await pollOne(issue);
    vi.setSystemTime(Date.parse(OWN_TS) + 5 * 86_400_000);
    const quiet = await pollOne(issue);
    vi.setSystemTime(NOW);
    expect(quiet.body.thread?.map((m) => m.text)).toEqual(["Decided: publish on Monday."]);
    expect(quiet.contentHash).toBe(fresh.contentHash);
  });

  it("stores the full comment text, with no clip on the discussion", async () => {
    const long = "Context that matters. ".repeat(60).trim(); // ~1300 chars
    const item = await pollOne(
      issueWithComments(OWN_TS, [
        { body: long, createdAt: OWN_TS, name: "Dane Foley", email: "dane@acme.example" },
      ]),
    );
    const lastMsg = item.body.thread?.[item.body.thread.length - 1];
    expect(lastMsg?.text).toBe(long);
    expect((lastMsg?.text ?? "").length).toBeGreaterThan(600);
  });
});

/* The production path: one GraphQL request for the whole detail. Through the
 * SDK it takes the issue, its comments and attachments, then one request per
 * comment author. */
describe("fetchIssueDetailRaw", () => {
  it("reads description, discussion and attachments in one request", async () => {
    const calls: string[] = [];
    const raw = async (query: string, vars?: Record<string, unknown>) => {
      calls.push(String(vars?.id));
      // the newest 100 with their threads, and the activity, in the same request
      expect(query).toContain("comments(first: 100)");
      expect(query).toContain("history(first: 50)");
      return {
        data: {
          issue: {
            description: "Publish the setup guide.",
            comments: {
              nodes: [
                { body: "Later ![s](https://uploads.linear.app/a.png)", createdAt: "2026-10-02T10:00:00Z", user: { name: "Alex", email: "Alex@acme.example" } },
                { body: "**First**", createdAt: "2026-10-01T10:00:00Z", user: { name: "Rory Lane", email: "rory@acme.example" } },
              ],
            },
            attachments: { nodes: [{ title: "PR #12", url: "https://github.com/x/pull/12" }] },
          },
        },
      };
    };
    const d = await fetchIssueDetailRaw(raw, "issue-1", "alex@acme.example");
    expect(calls).toEqual(["issue-1"]);
    expect(d.description).toBe("Publish the setup guide.");
    expect(d.comments.map((c) => [c.from, c.me, c.text])).toEqual([
      ["Rory Lane", false, "First"],
      ["Alex", true, expect.stringContaining("Later")],
    ]);
    expect(d.comments[1].images).toEqual(["https://uploads.linear.app/a.png"]);
    expect(d.attachments).toEqual([{ title: "PR #12", url: "https://github.com/x/pull/12" }]);
  });

  it("says so when the issue is gone", async () => {
    await expect(fetchIssueDetailRaw(async () => ({ data: { issue: null } }), "x")).rejects.toThrow(/not found/);
  });
});

describe("fetchIssueNow", () => {
  it("reads the routing as names, in one request", async () => {
    const raw = async () => ({
      data: { issue: { priority: 2, state: { name: "In Review ", type: "started" }, assignee: { name: "Jordan Keller", displayName: "jordan", email: "jordan@acme.example" }, project: { name: "Help Center Refresh" } } },
    });
    expect(await fetchIssueNow(raw, "i1")).toEqual({
      state: "In Review",
      stateType: "started",
      assignee: ["Jordan Keller", "jordan", "jordan@acme.example"],
      priority: 2,
      project: "Help Center Refresh",
    });
  });
  it("an unassigned issue has no names, and a missing one throws", async () => {
    expect((await fetchIssueNow(async () => ({ data: { issue: { priority: 0, state: { name: "Triage", type: "triage" }, assignee: null, project: null } } }), "i")).assignee).toEqual([]);
    await expect(fetchIssueNow(async () => ({ data: { issue: null } }), "x")).rejects.toThrow(/not found/);
  });
});
