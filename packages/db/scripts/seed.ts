/* Seed the DB with one invented day at Acme, so the feed renders without
 * live connections (local dev, the browser tests). It uses the same upsert
 * path as a sweep, so events fire exactly like real ingestion. Run it with
 * INSTANCE_CONFIG=demo: the demo team in config/src/demo.config.ts is the
 * one these items are about. */
import "dotenv/config";
import { getInstanceConfig } from "@mission-control/config";
import type { CanonicalItem, Digest } from "@mission-control/core";
import { contentHash, DIGEST_V } from "@mission-control/core";
import { eq } from "drizzle-orm";
import { getDb, schema } from "../src/client";
import { saveDigest, upsertItems } from "../src/repo";

const cfg = getInstanceConfig();
const me = cfg.owner.email;
const first = cfg.owner.firstName;
const now = Date.now();
const H = 36e5;

function h(item: Omit<CanonicalItem, "contentHash">): CanonicalItem {
  return { ...item, contentHash: contentHash(item.title + item.body.snippet) };
}

const demo: CanonicalItem[] = [
  h({
    id: "gmail:demo-pricing",
    userId: me,
    source: "gmail",
    kind: "thread",
    title: "Pricing page: annual or monthly first?",
    from: { name: "Dane Foley", email: "dane@acme.example" },
    ts: now - 2 * H,
    firstTs: now - 26 * H,
    body: {
      snippet:
        "Jordan ships the new pricing page tomorrow. Should we show annual prices first, or keep monthly? I need your call by end of day.",
      thread: [
        { from: "Dane Foley <dane@acme.example>", ts: now - 26 * H, text: "The new pricing page is almost ready. Which prices should people see first?" },
        { from: `${cfg.owner.name} <${me}>`, me: true, ts: now - 20 * H, text: "Leaning towards annual, with the monthly price in small print. Checking how it looks in Helen's design." },
        { from: "Dane Foley <dane@acme.example>", ts: now - 2 * H, text: "Jordan ships the new pricing page tomorrow. Should we show annual prices first, or keep monthly? I need your call by end of day." },
      ],
    },
    urls: { canonical: "https://mail.google.com/mail/u/0/#all/demo-pricing", related: [] },
    sourceMeta: { count: 3 },
  }),
  h({
    id: "slack:C0DEMO1|1700000000.000100",
    userId: me,
    source: "slack",
    kind: "mention",
    title: "#onboarding",
    from: { name: "Felix Rossi", externalId: "U0DEMOFELIX" },
    ts: now - 1 * H,
    firstTs: now - 5 * H,
    body: {
      snippet:
        `Felix: the welcome email still links to the old setup guide, so I paused it\nFelix: @${first} can you confirm the new help center link before I turn it back on?`,
      transcript: [
        { from: "Felix Rossi", ts: now - 5 * H, text: "the welcome email still links to the old setup guide, so I paused it" },
        { from: first, me: true, ts: now - 4 * H, text: "looking" },
        { from: "Felix Rossi", ts: now - 1 * H, text: `@${first} can you confirm the new help center link before I turn it back on?` },
      ],
    },
    urls: { canonical: "https://app.slack.com/client/T0DEMO/C0DEMO1", related: [] },
    sourceMeta: { channel: "#onboarding", count: 3 },
  }),
  h({
    id: "linear:demo-gro-142",
    userId: me,
    source: "linear",
    kind: "issue_mine",
    title: "GRO-142 · Rewrite the first three onboarding emails",
    from: { name: "Cory" },
    ts: now - 3 * H,
    body: {
      snippet:
        "In Progress · due tomorrow. Trial accounts get three emails that repeat each other. Latest: Cory: the draft of the second email is attached, I need your OK on the subject line.",
      full: "## Goal\nEvery trial account knows its next step by day three.\n\n## Problem\nThe three onboarding emails repeat each other, and none of them links to the setup checklist.\n\n## Inputs\n- The current emails\n- The setup checklist in the help center\n\n## Desired outcome\nThree short emails, one action in each, live for all new trials.",
    },
    urls: { canonical: "https://linear.app/acme/issue/GRO-142", related: [] },
    sourceMeta: {
      key: "GRO-142",
      statusType: "started",
      status: "In Progress",
      dueDate: new Date(now + 20 * H).toISOString().slice(0, 10),
      priority: 2,
      project: "Lifecycle email",
      created: now - 96 * H,
    },
  }),
  h({
    id: "linear:demo-gro-190",
    userId: me,
    source: "linear",
    kind: "issue_triage",
    title: "GRO-190 · New screenshots for the help center",
    from: { name: "Theo" },
    ts: now - 7 * H,
    body: {
      snippet:
        "[GRO Triage] Triage: Theo asks for new screenshots in 12 help center articles that still show the old dashboard. Needs routing and an owner.",
      full: "## Goal\nThe help center matches what customers see in the product.\n\n## Problem\n12 articles still show the old dashboard.\n\n## Inputs\nThe list of articles is attached.\n\n## Desired outcome\nAll 12 articles have current screenshots.",
    },
    urls: { canonical: "https://linear.app/acme/issue/GRO-190", related: [] },
    sourceMeta: { key: "GRO-190", statusType: "triage", status: "Triage", priority: 2, project: "Help center", created: now - 8 * H },
  }),
  h({
    id: "linear:demo-gro-193",
    userId: me,
    source: "linear",
    kind: "issue_triage",
    title: "GRO-193 · Idea: a changelog page customers can subscribe to",
    from: { name: "Max" },
    ts: now - 9 * H,
    body: {
      snippet: "[GRO Triage] Triage: Max suggests a public changelog with an email subscription. No priority yet.",
      full: "Customers ask what changed after each release. A public changelog with an email subscription would answer that. Not sure yet who would write it.",
    },
    urls: { canonical: "https://linear.app/acme/issue/GRO-193", related: [] },
    sourceMeta: { key: "GRO-193", statusType: "triage", status: "Triage", priority: 0, created: now - 9 * H },
  }),
  h({
    id: "gmail:demo-vela-webinar",
    userId: me,
    source: "gmail",
    kind: "thread",
    title: "Joint webinar with Vela: logo and speaker bio",
    from: { name: "Nora Quinn", email: "nora@vela.example" },
    ts: now - 5 * H,
    body: {
      snippet:
        `Hi ${first}, to publish the sign-up page for our webinar we still need your logo and a short speaker bio. Can you send both this week?`,
      thread: [
        { from: "Nora Quinn <nora@vela.example>", ts: now - 5 * H, text: `Hi ${first}, to publish the sign-up page for our webinar we still need your logo and a short speaker bio. Can you send both this week?` },
      ],
    },
    urls: { canonical: "https://mail.google.com/mail/u/0/#all/demo-vela-webinar", related: [] },
    sourceMeta: { count: 1 },
  }),
  h({
    id: "slack:D0DEMO2|1700000000.000200",
    userId: me,
    source: "slack",
    kind: "dm",
    title: "DM · Helen",
    from: { name: "Helen", externalId: "U0DEMOHELEN" },
    ts: now - 26 * H,
    firstTs: now - 27 * H,
    body: {
      snippet: "Helen: quick one: the customer quote on the About page is too long for phones, ok if I cut it to one sentence?",
      transcript: [
        { from: "Helen", ts: now - 26 * H, text: "quick one: the customer quote on the About page is too long for phones, ok if I cut it to one sentence?" },
      ],
    },
    urls: { canonical: "https://app.slack.com/client/T0DEMO/D0DEMO2", related: [] },
    sourceMeta: { channel: "DM", count: 1 },
  }),
  h({
    id: "gmail:demo-receipt",
    userId: me,
    source: "gmail",
    kind: "thread",
    title: "Your receipt from Vercel #1001",
    from: { name: "Vercel", email: "invoice+statements@vercel.com" },
    ts: now - 4 * H,
    body: { snippet: "Receipt for your subscription payment of $20.00." },
    urls: { canonical: "https://mail.google.com/mail/u/0/#all/demo-receipt", related: [] },
    sourceMeta: { count: 1 },
  }),
  h({
    id: "gmail:demo-gemini-notes",
    userId: me,
    source: "gmail",
    kind: "thread",
    title: "Notes: Growth weekly",
    from: { name: "Gemini", email: "gemini-notes@google.com" },
    ts: now - 6 * H,
    body: { snippet: "Meeting notes from Growth weekly: the pricing page ships tomorrow, the onboarding emails follow next week..." },
    urls: { canonical: "https://mail.google.com/mail/u/0/#all/demo-gemini", related: [] },
    sourceMeta: { count: 1 },
  }),
  h({
    id: "gmail:demo-security",
    userId: me,
    source: "gmail",
    kind: "thread",
    title: "Security notice: unusual sign-in on your account",
    from: { name: "Google", email: "no-reply@accounts.google.com" },
    ts: now - 30 * 60e3,
    body: {
      snippet: `We detected an unusual sign-in attempt to ${me} from a new device in Oslo. If this wasn't you, secure the account now.`,
    },
    urls: { canonical: "https://mail.google.com/mail/u/0/#all/demo-security", related: [] },
    sourceMeta: { count: 1 },
  }),
];

/** What the AI would have written. Seeded, so the demo shows briefs and plans
 * without an AI key. */
const briefs: Record<string, Omit<Digest, "context" | "v">> = {
  "gmail:demo-pricing": {
    line: "Decide today: annual or monthly prices first on the new pricing page",
    gist: "Dane needs your call on which prices the new page shows first; Jordan ships it tomorrow.",
    ask: "Pick annual or monthly prices first",
    action: "decide", type: "decision", u: 3,
    facts: ["You: leaned towards annual, with monthly in small print"],
  },
  "slack:C0DEMO1|1700000000.000100": {
    line: "Confirm the new help center link so Felix can turn the welcome email back on",
    gist: "Felix paused the welcome email because it links to the old setup guide.",
    ask: "Confirm the help center link",
    action: "reply", type: "reply", u: 2,
    facts: ["New trials get no welcome email until you answer"],
  },
  "linear:demo-gro-142": {
    line: "OK the subject line of the second onboarding email",
    gist: "Cory drafted the second onboarding email and waits for your OK.",
    ask: "Approve the subject line",
    action: "approve", type: "task", u: 2,
    facts: ["Open: the subject line of email two", "You: own the ticket, due tomorrow"],
  },
  "linear:demo-gro-190": {
    line: "12 help center articles still show the old dashboard",
    gist: "Theo asks for new screenshots in 12 help center articles.",
    ask: null,
    action: "review", type: "task", u: 1,
    facts: [],
  },
  "linear:demo-gro-193": {
    line: "Max suggests a public changelog with an email subscription",
    gist: "An idea without a priority or an owner.",
    ask: null,
    action: "review", type: "task", u: 0,
    facts: [],
  },
  "gmail:demo-vela-webinar": {
    line: "Send Nora your logo and a short speaker bio this week",
    gist: "Vela cannot publish the webinar sign-up page without them.",
    ask: "Send the logo and the bio",
    action: "reply", type: "reply", u: 1,
    facts: ["The sign-up page waits for both"],
  },
  "slack:D0DEMO2|1700000000.000200": {
    line: "Tell Helen whether the About page quote can be one sentence",
    gist: "The customer quote is too long for phones.",
    ask: "Say yes or no to the shorter quote",
    action: "reply", type: "reply", u: 1,
    facts: [],
  },
  "gmail:demo-gemini-notes": {
    line: "Notes from Growth weekly: the pricing page ships tomorrow",
    gist: "Automatic meeting notes. The onboarding emails follow next week.",
    ask: null,
    action: "read", type: "knowledge", u: 0,
    facts: [],
  },
  "gmail:demo-security": {
    line: "Check a sign-in attempt from a new device in Oslo",
    gist: "Google saw an unusual sign-in attempt on your account.",
    ask: "Secure the account if it was not you",
    action: "decide", type: "task", u: 3,
    facts: [],
  },
};

async function main() {
  const db = getDb();
  await db
    .insert(schema.users)
    .values({ id: me, email: me, name: cfg.owner.name })
    .onConflictDoNothing();
  const res = await upsertItems(db, demo);
  for (const it of demo) {
    const brief = briefs[it.id];
    if (brief) await saveDigest(db, me, it.id, it.contentHash, { ...brief, context: "", v: DIGEST_V });
  }
  const total = await db.select({ id: schema.items.id }).from(schema.items).where(eq(schema.items.userId, me));
  console.log(`Seeded: ${res.ingested} ingested, ${res.updated} updated, ${total.length} items total for ${me}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
