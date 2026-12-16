/* Noise that is easy to leave unread forever. Three rules, each pinned here:
 *   - a MUTED sender's mail has its own clearing path (it carries no
 *     "automated" tag, so no other path takes it)
 *   - a relay notice wearing a teammate's display name ("Dane Foley (via Google
 *     Drive)", "Helen Lee (Figma)") is not the teammate's own mail, and "max"
 *     does not claim maxmail@bulkmail.example
 *   - a calendar invitation whose meeting is over no longer awaits an answer */

import { describe, expect, it } from "vitest";
import type { CanonicalItem, Digest, RuleSet } from "../src/contracts";
import { gmailClearPath, gmailClearVeto, scoreItem } from "../src/policy/score";
import { inviteEnded, inviteEventEndMs } from "../src/policy/invites";
import { personIn } from "../src/text";

const rules: RuleSet = {
  version: 1,
  vips: ["dane@acme.example", "dane"],
  team: ["felix", "jordan", "rory", "dana", "helen", "max", "cory"],
  bizdevKeywords: ["vela", "tern", "novella"],
  autoSenders: ["no-reply", "noreply", "notification@slack", "notifications@", "drive-shares-noreply", "@email.figma.com"],
  autoSubjects: ["accepted:", "updated invitation", "newsletter"],
  securityKeywords: ["vulnerability", "breach"],
  freshHours: 24,
  snoozeHour: 9,
  focusKeywords: [],
  focusChannels: [],
  deferKeywords: [],
  mutes: {},
  ladder: {},
};

const NOW = Date.parse("2026-09-17T17:00:00Z");
const DAY = 86_400_000;

function mail(partial: Partial<CanonicalItem>): CanonicalItem {
  return {
    id: "gmail:x",
    userId: "u1",
    source: "gmail",
    kind: "thread",
    title: "subject",
    from: { name: "Somebody", email: "somebody@example.com" },
    ts: NOW - 2 * DAY,
    body: { snippet: "hello" },
    urls: { canonical: "https://example.com", related: [] },
    sourceMeta: {},
    contentHash: "h",
    ...partial,
  } as CanonicalItem;
}
const noVerdict = { digestCurrent: false, digest: null, now: NOW };
const nothingPending = {
  digestCurrent: true,
  digest: { gist: "", ask: "", context: "", action: "", u: 0 } as unknown as Digest,
  now: NOW,
};

describe("personIn — people match as words", () => {
  it("does not let 'max' claim maxmail@bulkmail.example, but still finds real people", () => {
    expect(personIn("Site Reports maxmail@bulkmail.example", ["max"])).toBeUndefined();
    expect(personIn("Max Peterson max@acme.example", ["max"])).toBe("max");
    expect(personIn("dane@acme.example", ["dane"])).toBe("dane");
    expect(personIn("Dane Foley (via Google Drive)", ["dane"])).toBe("dane");
    expect(personIn("McCory Corywell", ["cory"])).toBeUndefined();
    expect(personIn("x dane@acme.example", ["dane@acme.example"])).toBe("dane@acme.example");
  });

  it("scores a bulk digest as an ordinary email, not a teammate's", () => {
    const s = scoreItem(
      mail({ from: { name: "Site Reports", email: "maxmail@bulkmail.example" }, title: "Site digest: your weekly recap" }),
      rules,
    );
    expect(s.why).not.toContain("team");
  });
});

describe("relay notices are not the teammate's own mail", () => {
  const driveShare = mail({
    from: { name: "Dane Foley (via Google Drive)", email: "drive-shares-dm-noreply@google.com" },
    title: 'Document shared with you: "Help center outline"',
    body: { snippet: "Dane Foley (dane@acme.example) has invited you to comment on the following document" },
  });
  const figmaComment = mail({
    from: { name: "Helen Lee (Figma)", email: "comments-abc@email.figma.com" },
    title: "Helen Lee mentioned you in Prototype",
    body: { snippet: "@Alex does the welcome card count toward the onboarding checklist?" },
  });

  it("a Drive share or Figma comment under a teammate's name is not vetoed as VIP/team", () => {
    expect(gmailClearVeto(driveShare, rules)).toBeNull();
    expect(gmailClearVeto(figmaComment, rules)).toBeNull();
  });

  it("real mail FROM the teammate keeps the floor — by name and by address", () => {
    expect(gmailClearVeto(mail({ from: { name: "Dane Foley", email: "dane@acme.example" } }), rules)).toBe("VIP sender");
    expect(gmailClearVeto(mail({ from: { name: "Helen Lee", email: "helen@acme.example" } }), rules)).toBe("teammate");
    // an automated sender whose ADDRESS is the person's still counts
    expect(gmailClearVeto(mail({ from: { name: "Calendar", email: "dane@acme.example" }, title: "Updated invitation: Sprint" }), rules)).not.toBeNull();
  });

  it("…and with nothing pending, the relay notice clears on the model's verdict", () => {
    expect(gmailClearPath(driveShare, rules, nothingPending)).toBe("verdict-auto");
  });
});

describe("a muted sender's mail is cleared — the owner's own verdict", () => {
  const muted: RuleSet = { ...rules, mutes: { "gmail|comments-abc@email.figma.com": 2, "gmail|dane@acme.example": 3 } };
  const figma = mail({
    from: { name: "Helen Lee (Figma)", email: "comments-abc@email.figma.com" },
    title: "3 new comments in Prototype",
  });

  it("clears without any model verdict", () => {
    expect(scoreItem(figma, muted).why[0]).toContain("muted by you");
    expect(gmailClearPath(figma, muted, noVerdict)).toBe("muted");
  });

  it("but never past the never-clear floor: a muted VIP, an invoice, a login code stay unread", () => {
    const mutedDane = mail({ from: { name: "Dane Foley", email: "dane@acme.example" }, title: "hi" });
    expect(scoreItem(mutedDane, muted).why[0]).toContain("muted by you");
    expect(gmailClearPath(mutedDane, muted, noVerdict)).toBeNull();
    const code = mail({ from: figma.from, title: "Your verification code", body: { snippet: "code 123456" } });
    expect(gmailClearPath(code, muted, noVerdict)).toBeNull();
  });
});

describe("invitations whose meeting is over", () => {
  it("reads the event end out of Google's subject phrasing", () => {
    const single = "Invitation:  Nora / Alex sync @ Tue Sep 15, 2026 10:00 - 10:30 (GMT+2) (Alex Montgomery)";
    expect(inviteEventEndMs(single, NOW)).toBe(Date.parse("2026-09-15T08:30:00Z"));
    const updated = "Updated invitation with note: Alex / Dane weekly  @ Wed Sep 2, 2026 14:15 - 14:45 (GMT+2) (Alex Montgomery)";
    expect(inviteEventEndMs(updated, NOW)).toBe(Date.parse("2026-09-02T12:45:00Z"));
    const series =
      "Updated invitation: Design Office Hours @ Weekly from 13:00 to 14:00 on Thursday from Thu Jul 9 to Thu Sep 3 (GMT-4) (Alex Montgomery)";
    expect(inviteEventEndMs(series, Date.parse("2026-08-27T10:00:00Z"))).toBe(Date.parse("2026-09-03T18:00:00Z"));
    // Outlook-style subject: no phrasing, no guess
    expect(inviteEventEndMs("Weekly sync", NOW)).toBeNull();
  });

  it("an ended invite clears; an upcoming one keeps the veto; an unparseable one keeps it too", () => {
    const ended = mail({
      from: { name: "Dane Foley", email: "dane@acme.example" },
      title: "Updated invitation: Alex / Dane weekly @ Wed Sep 9, 2026 14:15 - 14:45 (GMT+2) (Alex Montgomery)",
      sourceMeta: { hasIcs: true },
      ts: Date.parse("2026-09-08T09:00:00Z"),
    });
    expect(inviteEnded(ended.title, ended.ts, NOW)).toBe(true);
    expect(gmailClearPath(ended, rules, noVerdict)).toBe("expired-invite");

    const upcoming = mail({
      ...ended,
      title: "Invitation: Alex / Dane weekly @ Wed Sep 23, 2026 14:15 - 14:45 (GMT+2) (Alex Montgomery)",
    });
    expect(gmailClearPath(upcoming, rules, nothingPending)).toBeNull();
    expect(gmailClearVeto(upcoming, rules)).toBe("calendar invite awaiting an answer");

    const outlook = mail({ ...ended, title: "Weekly sync" });
    expect(gmailClearPath(outlook, rules, nothingPending)).toBeNull();
  });

  it("an ended invite that is also an invoice or a login code stays unread", () => {
    const trap = mail({
      from: { name: "Dane Foley", email: "dane@acme.example" },
      title: "Invitation: verify your account @ Wed Sep 9, 2026 14:15 - 14:45 (GMT+2)",
      sourceMeta: { hasIcs: true },
    });
    expect(gmailClearPath(trap, rules, noVerdict)).toBeNull();
  });
});

describe("bizdev partner names match as words too", () => {
  const withStand: RuleSet = { ...rules, bizdevKeywords: ["stand", "vela", "tern"] };
  it("'stand' does not claim a sprint stand-up, but still finds the partner", () => {
    const standup = mail({
      from: { name: "Dane Foley (via Google Drive)", email: "drive-shares-dm-noreply@google.com" },
      title: 'Document shared with you: "Sprint stand-up - 2026/09/10 - Notes by Gemini"',
    });
    expect(gmailClearVeto(standup, withStand)).toBeNull();
    expect(scoreItem(mail({ title: "Weekly Standup | Notes" }), withStand).why).not.toContain("bizdev");
    expect(gmailClearVeto(mail({ title: "Stand partnership terms" }), withStand)).toBe("bizdev");
    expect(scoreItem(mail({ title: "Vela rollout update" }), withStand).why).toContain("bizdev");
    expect(scoreItem(mail({ title: "invoice from tern.example" }), withStand).why).toContain("bizdev");
  });
});

describe("matching edge cases", () => {
  it("a hyphen inside an address or domain does not hide the person or partner", () => {
    expect(personIn("Sales sales@vela-ai.example", ["vela"])).toBe("vela");
    expect(personIn("nora-quinn@acme.example", ["nora"])).toBe("nora");
    expect(personIn("Sprint stand-up - 2026/09/10", ["stand"])).toBeUndefined();
    expect(personIn("stand", ["stand"])).toBe("stand");
    // a bizdev domain in the sender keeps the veto
    expect(gmailClearVeto(mail({ from: { name: "Sales", email: "sales@vela-ai.example" } }), rules)).toBe("bizdev");
  });

  it("a pronoun or company in parentheses is not a relay — the teammate's name still protects", () => {
    const helen = mail({ from: { name: "Helen Lee (she/her)", email: "hlee@acme.example" }, title: "quick one" });
    expect(gmailClearVeto(helen, rules)).toBe("teammate");
    expect(scoreItem(helen, rules).why).toContain("team");
    // …while "(via Google Drive)" still is a relay
    const relay = mail({ from: { name: "Helen Lee (via Google Drive)", email: "drive-shares-dm-noreply@google.com" }, title: "Document shared with you: x" });
    expect(gmailClearVeto(relay, rules)).toBeNull();
  });

  it("an invite in an unknown time zone is never assumed over", () => {
    const ny = "Invitation: Sync @ Thu Sep 17, 2026 15:00 - 15:30 (Eastern Time - New York) (Alex)";
    expect(inviteEventEndMs(ny, NOW)).toBeNull();
    expect(inviteEnded(ny, NOW, Date.parse("2026-09-17T16:00:00Z"))).toBe(false);
    expect(inviteEventEndMs("Invitation: Sync @ Thu Sep 17, 2026 15:00 - 15:30 (Alex)", NOW)).toBeNull();
    const live = mail({ from: { name: "Dane Foley", email: "dane@acme.example" }, title: ny, sourceMeta: { hasIcs: true }, ts: NOW - DAY });
    expect(gmailClearPath(live, rules, nothingPending)).toBeNull();
  });

  it("an ended invite carrying a security keyword stays unread", () => {
    const trap = mail({
      from: { name: "Dane Foley", email: "dane@acme.example" },
      title: "Invitation: breach postmortem @ Wed Sep 9, 2026 14:15 - 14:45 (GMT+2)",
      sourceMeta: { hasIcs: true },
    });
    expect(gmailClearPath(trap, rules, noVerdict)).toBeNull();
  });
});
