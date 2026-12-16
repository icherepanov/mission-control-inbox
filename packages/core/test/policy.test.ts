import { describe, expect, it } from "vitest";
import type { CanonicalItem, Digest, RuleSet } from "../src/contracts";
import {
  applyDigestUrgency,
  gmailClearPath,
  compareFeedCards,
  digestSaysNothingPending,
  gmailClearVeto,
  invoiceDecision,
  isFresh,
  isGmailNoiseAutoReadable,
  isMuteImmune,
  muteKey,
  scoreItem,
} from "../src/policy/score";
import { personName, stripMd } from "../src/text";

const rules: RuleSet = {
  version: 1,
  vips: ["dane@acme.example"],
  team: ["felix", "jordan", "rory", "dana", "helen"],
  bizdevKeywords: ["vela", "tern", "novella"],
  autoSenders: [
    "gemini-notes@", "no-reply", "noreply", "notification@slack", "invoice+",
    "upcoming-invoice", "updates@", "@send.", "mailwatch", "newsletter@",
    "marketing@", "calendar-notification",
  ],
  autoSubjects: [
    "accepted:", "declined:", "tentatively accepted", "newsletter",
    "your receipt", "subscription will renew", "email verification", "notes:",
    "welcome to", "billing summary",
  ],
  securityKeywords: ["vulnerability", "security notice", "breach", "cve-"],
  freshHours: 24,
  snoozeHour: 9,
  focusKeywords: [],
  focusChannels: [],
  deferKeywords: [],
  mutes: {},
  ladder: {},
};

function item(partial: Partial<CanonicalItem>): CanonicalItem {
  return {
    id: "gmail:x",
    userId: "u1",
    source: "gmail",
    kind: "thread",
    title: "subject",
    from: { name: "Somebody", email: "somebody@example.com" },
    ts: Date.now(),
    body: { snippet: "hello" },
    urls: { canonical: "https://example.com", related: [] },
    sourceMeta: {},
    contentHash: "h",
    ...partial,
  } as CanonicalItem;
}

describe("scoreItem — gmail", () => {
  it("VIP email with a question lands P1", () => {
    const s = scoreItem(
      item({
        from: { name: "Dane Foley", email: "dane@acme.example" },
        body: { snippet: "Should we hire a second support agent?" },
      }),
      rules,
    );
    // 15 human + 35 VIP + 10 question = 60 → P1; plus bizdev would push it up
    expect(s.score).toBe(60);
    expect(s.band).toBe("P1");
    expect(s.why).toContain("VIP");
  });

  it("VIP + bizdev + question crosses into P0", () => {
    const s = scoreItem(
      item({
        from: { name: "Dane Foley", email: "dane@acme.example" },
        body: { snippet: "Can you send Tern the contract today?" },
      }),
      rules,
    );
    expect(s.score).toBe(75);
    expect(s.band).toBe("P0");
  });

  it("auto sender goes to AUTO pile", () => {
    const s = scoreItem(
      item({ from: { name: "Slack", email: "notification@slack.com" } }),
      rules,
    );
    expect(s.band).toBe("AUTO");
    expect(s.why).toContain("automated");
  });

  it("auto subject goes to AUTO pile", () => {
    const s = scoreItem(item({ title: "Accepted: GRO sync" }), rules);
    expect(s.band).toBe("AUTO");
  });

  it("security keywords escalate even from auto senders", () => {
    const s = scoreItem(
      item({
        from: { name: "GitHub", email: "noreply@github.com" },
        title: "Security notice",
        body: { snippet: "A vulnerability CVE-2026-1234 affects your repo" },
      }),
      rules,
    );
    expect(s.band).not.toBe("AUTO");
    expect(s.why).toContain("security");
  });

  it("routine login/sign-in notices go to the AUTO pile (auto-read noise)", () => {
    const loginRules = { ...rules, autoSubjects: [...rules.autoSubjects, "new login", "new device"] };
    const s = scoreItem(
      item({
        from: { name: "Notion", email: "team@makenotion.com" },
        title: "New login to your Notion workspace",
      }),
      loginRules,
    );
    expect(s.band).toBe("AUTO");
    expect(s.why).toContain("automated");
  });

  it("a genuine breach alert still escalates past the login mute", () => {
    const loginRules = { ...rules, autoSubjects: [...rules.autoSubjects, "new login"] };
    const s = scoreItem(
      item({
        title: "New login detected",
        body: { snippet: "We believe there was a data breach exposing your password." },
      }),
      loginRules,
    );
    expect(s.band).not.toBe("AUTO");
    expect(s.why).toContain("security");
  });

  it("security is immune to mutes", () => {
    const muted = {
      ...rules,
      mutes: { "gmail|noreply@github.com": 5 },
    };
    const s = scoreItem(
      item({
        from: { name: "GitHub", email: "noreply@github.com" },
        title: "Security notice",
        body: { snippet: "breach detected" },
      }),
      muted,
    );
    expect(s.band).not.toBe("AUTO");
  });

  it("two 'not relevant' marks mute a sender to AUTO", () => {
    const muted = { ...rules, mutes: { "gmail|somebody@example.com": 2 } };
    const s = scoreItem(item({}), muted);
    expect(s.band).toBe("AUTO");
    expect(s.score).toBe(0);
  });
});

describe("isGmailNoiseAutoReadable — safe to silently mark read + resolve", () => {
  it("a plain automated receipt is auto-readable", () => {
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "Stripe", email: "receipts@stripe.com" }, title: "Your receipt from Globex" }),
        rules,
      ),
    ).toBe(true);
  });

  it("NEVER auto-reads a sign-in / new-device alert (could be a real takeover)", () => {
    for (const title of [
      "New sign-in from Chrome on Windows",
      "New login to your account",
      "Was this you?",
      "New device signed in to your account",
    ]) {
      expect(
        isGmailNoiseAutoReadable(
          item({ from: { name: "Google", email: "no-reply@accounts.google.com" }, title }),
          rules,
        ),
      ).toBe(false);
    }
  });

  it("NEVER auto-reads a meeting invitation — yes/no/another time is the owner's call", () => {
    expect(
      isGmailNoiseAutoReadable(
        item({
          from: { name: "Google Calendar", email: "calendar-notification@google.com" },
          title: "Invitation: Pricing page review @ Tue Aug 11, 2026 10:00 - 11:00",
          sourceMeta: { hasIcs: true },
        }),
        rules,
      ),
    ).toBe(false);
    // …while somebody else's RSVP echo still clears itself, invite.ics and all
    expect(
      isGmailNoiseAutoReadable(
        item({
          from: { name: "Google Calendar", email: "calendar-notification@google.com" },
          title: "Accepted: Pricing page review @ Tue Aug 11, 2026",
          body: { snippet: "Dane Foley has accepted this invitation." },
          sourceMeta: { hasIcs: true },
        }),
        rules,
      ),
    ).toBe(true);
  });

  it("NEVER auto-reads verification codes or signature requests", () => {
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "Notion", email: "noreply@makenotion.com" }, title: "Your verification code is 123456" }),
        rules,
      ),
    ).toBe(false);
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "DocuSign", email: "noreply@docusign.net" }, title: "Please sign: Hosting agreement" }),
        rules,
      ),
    ).toBe(false);
  });

  it("NEVER auto-reads mail carrying a bizdev or VIP signal", () => {
    // partner onboarding from a noreply@ address (would otherwise be AUTO)
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "Vela", email: "noreply@vela.example" }, title: "Welcome to the Vela partner program" }),
        rules,
      ),
    ).toBe(false);
    // a VIP's automated-looking receipt still isn't silently swept
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "Dane", email: "dane@acme.example" }, title: "Your receipt" }),
        rules,
      ),
    ).toBe(false);
  });

  it("only applies to gmail", () => {
    expect(
      isGmailNoiseAutoReadable(item({ source: "slack", title: "Your receipt" }), rules),
    ).toBe(false);
  });

  it("auto-reads calendar accept/decline/tentative even from a teammate", () => {
    // Google sends the RSVP "from" the responder; a teammate responding must
    // not pin the notice unread.
    for (const [title, email] of [
      ["Accepted: Onboarding email review @ Wed Aug 12", "max@acme.example"],
      ["Declined: Help center planning @ Wed Aug 12", "dana@acme.example"],
      ["Tentatively Accepted: Onboarding email review", "cory@acme.example"],
    ] as const) {
      expect(
        isGmailNoiseAutoReadable(
          item({
            from: { name: "Teammate", email },
            title,
            body: { snippet: `${email} has responded to this invitation. Join with Google Meet` },
          }),
          rules,
        ),
      ).toBe(true);
    }
  });

  it("auto-reads a calendar RSVP even from a VIP (RSVP is pure FYI)", () => {
    expect(
      isGmailNoiseAutoReadable(
        item({
          from: { name: "Dane Foley", email: "dane@acme.example" },
          title: "Accepted: Dane + Alex 1:1 @ Tue",
          body: { snippet: "Dane Foley has accepted this invitation." },
        }),
        rules,
      ),
    ).toBe(true);
  });

  it("auto-reads a notification digest that only QUOTES a bizdev keyword in its body", () => {
    // The Slack email notification's body echoes a "Vela" channel message;
    // the body must not block auto-read — the bizdev signal is the sender/subject.
    expect(
      isGmailNoiseAutoReadable(
        item({
          from: { name: "Slack", email: "notification@slack.com" },
          title: "You've got 1 unread message",
          body: { snippet: "New message in #general: the Vela team asked for the webinar recording" },
        }),
        rules,
      ),
    ).toBe(true);
  });

  it("auto-reads a newsletter by subject", () => {
    expect(
      isGmailNoiseAutoReadable(
        item({
          from: { name: "Globex", email: "updates@send.globex.example" },
          title: "Globex Developer Newsletter: August 2026",
          body: { snippet: "New export API and faster webhooks" },
        }),
        rules,
      ),
    ).toBe(true);
  });

  it("does NOT auto-read a deliverability-monitor's mail (blacklist alerts are action-required)", () => {
    // a MONITOR is not a pure-noise bot: a routine report and a blacklist
    // emergency look alike.
    for (const [title, snippet] of [
      ["Metric changes for the domains in your account", "Spam rate has decreased"],
      ["Alert: acme.example was added to a blacklist", "Deliverability at risk. Check your DKIM and SPF records."],
    ] as const) {
      expect(
        isGmailNoiseAutoReadable(
          item({ from: { name: "MailWatch", email: "alerts@mailwatch.example" }, title, body: { snippet } }),
          rules,
        ),
      ).toBe(false);
    }
  });

  it("NEVER auto-reads action/security mail that dodges the obvious keywords", () => {
    // Each of these can reach the AUTO pile via a noreply/bulk sender and MUST
    // stay unread.
    const cases: Array<[string, string, string]> = [
      // [from, subject, body]
      ["noreply@login.globex.example", "Your Globex code is 123456", "This code expires in 10 minutes. If you didn't request it, ignore this email."],
      ["alerts@notify.bank.example", "Did you make this transaction?", "We spotted a $118.00 charge on your card ending 0000. If you don't recognize it, freeze your card."],
      ["noreply@stripe.com", "Your account access is on hold", "We've placed a temporary hold on your transfers. Confirm your recent activity to restore access."],
      ["noreply@mail.pandadoc.com", "Acme Hosting Agreement is ready for you", "Open the document to review and complete it before Thursday."],
      ["billing@mail.vendor.example", "Your payment failed: service will be suspended", "We could not charge your card. Update it within 5 days."],
      ["noreply@notifications.globex.example", "Email Verification", "Your verification PIN is 123456. It expires in 10 minutes."],
      ["alerts@bank.example", "Important: review recent activity on your account", "Please confirm the charges below."],
      ["updates@vendor-portal.example", "Your weekly digest is ready", "A Tern payment is pending your approval. Reply to confirm before Thursday."],
    ];
    for (const [email, title, snippet] of cases) {
      expect(
        isGmailNoiseAutoReadable(item({ from: { name: "X", email }, title, body: { snippet } }), rules),
      ).toBe(false);
    }
  });

  it("does NOT auto-read a real invoice, billing reply, or a human note from a bulk-looking alias", () => {
    // invoice/payment/digest are not autoSubjects, so these never reach AUTO.
    for (const [email, title, snippet] of [
      ["ap@paperkite.example", "Invoice from Paperkite Studio (#318) is overdue: $2,750", "Payment was due Aug 12."],
      ["finance@agency.example", "Payment received, but the amount is wrong, can you check?", "We got $1,800 but the invoice was $2,100."],
      ["office@acme.example", "Weekly digest: please read before the all-hands on Thursday", "Dane here. Three questions for you below."],
    ] as const) {
      expect(
        isGmailNoiseAutoReadable(item({ from: { name: "X", email }, title, body: { snippet } }), rules),
      ).toBe(false);
    }
  });

  it("does NOT auto-read uptime/monitoring alerts (alerts@ is not a bulk sender)", () => {
    // UptimeRobot is not in autoSenders, so a DOWN alert scores as a real card.
    expect(
      isGmailNoiseAutoReadable(
        item({
          from: { name: "UptimeRobot", email: "alerts@uptimerobot.com" },
          title: "Monitor is DOWN: app.acme.example",
          body: { snippet: "Your monitor app.acme.example is down (HTTP 502)." },
        }),
        rules,
      ),
    ).toBe(false);
  });

  it("still NEVER auto-reads security wording, even from a bulk sender", () => {
    // Marketing that leans on a vulnerability to upsell must stay unread +
    // recoverable: scoreItem escalates it out of the AUTO pile.
    expect(
      isGmailNoiseAutoReadable(
        item({
          from: { name: "CloudHost", email: "team@info.cloudhost.example" },
          title: "Your server needs attention – new TLS vulnerability disclosed",
          body: { snippet: "Here are the next steps" },
        }),
        rules,
      ),
    ).toBe(false);
    // a sign-in body under a benign subject: still escalated by the security
    // keyword "breach" in scoreItem, so never silently swept.
    expect(
      isGmailNoiseAutoReadable(
        item({
          from: { name: "Bank", email: "no-reply@bank.example" },
          title: "An update on your account",
          body: { snippet: "We detected a breach and possible unauthorized access." },
        }),
        rules,
      ),
    ).toBe(false);
  });
});

describe("isGmailNoiseAutoReadable — positive identification model", () => {
  // The core rule: automated ≠ auto-read. Only positively-named safe noise
  // (calendar RSVP, notification/bulk sender, receipt/renewal/newsletter subject)
  // is swept. A generic no-reply we can't classify stays UNREAD.
  it("does NOT auto-read a generic no-reply email we can't positively classify", () => {
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "Globex", email: "no-reply@globex.example" }, title: "Your workspace is ready", body: { snippet: "Click to get started." } }),
        rules,
      ),
    ).toBe(false);
  });

  it("does NOT auto-read critical transactional mail from noreply/invoice senders", () => {
    const cases: Array<[string, string, string]> = [
      // changed bank details, a common fraud signal
      ["no-reply@stripe.com", "Your bank account was updated", "The bank account receiving your transfers was changed to one ending in 0000."],
      // a fresh unpaid invoice you must pay
      ["invoice+statements@stripe.com", "Invoice 7C1D from Globex Inc", "Amount due: $3,900.00 USD. View and pay your invoice."],
      // account-takeover phrased "if this wasn't you"
      ["no-reply@myaccount.example", "Your email address was updated", "The email on your account was changed. If this wasn't you, secure your account now."],
    ];
    for (const [email, title, snippet] of cases) {
      expect(
        isGmailNoiseAutoReadable(item({ from: { name: "X", email }, title, body: { snippet } }), rules),
      ).toBe(false);
    }
  });

  it("DOES auto-read positively safe noise that happens to contain alarming words", () => {
    // calendar RSVP whose event title contains "Review and": RSVPs are allowed first
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "Google Calendar", email: "calendar-notification@google.com" }, title: "Accepted: Weekly Design Review and Critique", body: { snippet: "Cory has accepted this invitation. Join with Google Meet." } }),
        rules,
      ),
    ).toBe(true);
    // renewal reminder whose body says "update your payment method"
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "SaaS", email: "no-reply@saas.example" }, title: "Your subscription will renew on Sep 1", body: { snippet: "We'll charge your card automatically. To update your payment method, visit billing." } }),
        rules,
      ),
    ).toBe(true);
    // receipt with a "you'll see this charge on your statement / if you did not recognize" footer
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "Stripe", email: "receipts@stripe.com" }, title: "Your receipt from Globex Inc #2071", body: { snippet: "Thanks for your payment of $24.00. You'll see this charge on your statement as GLOBEX." } }),
        rules,
      ),
    ).toBe(true);
    // promo blast from a broadcast newsletter@ sender: "unlocked" contains
    // "locked", which must not block it
    expect(
      isGmailNoiseAutoReadable(
        item({ from: { name: "Brand", email: "newsletter@brand.example" }, title: "You just unlocked 15% off annual plans", body: { snippet: "Switch before the end of the month." } }),
        rules,
      ),
    ).toBe(true);
  });

  it("does NOT auto-read action-required onboarding, human recaps, or a business email faking an RSVP", () => {
    const cases: Array<[string, string, string]> = [
      // "welcome to" onboarding that gates a scheduled send on an action
      ["no-reply@sendkite.example", "Welcome to SendKite: confirm your domain before tomorrow's webinar invite", "Your first email is scheduled but will not send until the domain is connected."],
      // a "notes:" recap from a human that asks for an action
      ["gail@agency.example", "Notes: webinar planning, two items need your sign-off", "Please confirm the speaker list by Thursday so we can send the invites."],
      // a vendor deal email that merely says "Accepted:" + "Google Meet" (no Google RSVP marker)
      ["deals@skyline.example", "Accepted: Skyline proposal for the conference booth", "Good news, we accept your rate. Let's pick the layout on a Google Meet Thursday, then wire the 30% deposit to hold the space."],
      // a NEW calendar invitation (needs an RSVP) from the calendar bot — not an RSVP echo
      ["calendar-notification@google.com", "Invitation: Acme × Globex kickoff call @ Wed Aug 19", "You have been invited to the following event. Join with Google Meet."],
      // a "billing summary" subject fronting a dunning / card-decline notice
      ["no-reply@vendor.example", "Billing summary: May", "Your card was declined and your subscription is now past due. Update your payment method."],
    ];
    for (const [email, title, snippet] of cases) {
      expect(
        isGmailNoiseAutoReadable(item({ from: { name: "X", email }, title, body: { snippet } }), rules),
      ).toBe(false);
    }
  });
});

describe("scoreItem — linear", () => {
  it("assigned + overdue + urgent is P0", () => {
    const s = scoreItem(
      item({
        id: "linear:1",
        source: "linear",
        kind: "issue_mine",
        sourceMeta: { statusType: "started", dueDate: "2020-01-01", priority: 1 },
      }),
      rules,
    );
    expect(s.score).toBe(100);
    expect(s.band).toBe("P0");
    expect(s.why).toContain("overdue");
  });

  it("closed/canceled issues surface as low FYI (visible, not routing, not hidden)", () => {
    for (const statusType of ["completed", "canceled"]) {
      for (const kind of ["issue_mine", "issue_triage"]) {
        const s = scoreItem(
          item({ id: "linear:2", source: "linear", kind, sourceMeta: { statusType } }),
          rules,
        );
        expect(s.band).toBe("P2");
        expect(s.why).toContain("closed — FYI");
        expect(s.why).not.toContain("needs routing");
      }
    }
  });

  it("triage issues need routing (P2 with no priority)", () => {
    const s = scoreItem(
      item({
        id: "linear:3",
        source: "linear",
        kind: "issue_triage",
        sourceMeta: { statusType: "triage", priority: 0 },
      }),
      rules,
    );
    expect(s.score).toBe(35);
    expect(s.band).toBe("P2");
  });

  it("high-pri triage is P1", () => {
    const s = scoreItem(
      item({
        id: "linear:4",
        source: "linear",
        kind: "issue_triage",
        sourceMeta: { statusType: "triage", priority: 2 },
      }),
      rules,
    );
    expect(s.score).toBe(50);
    expect(s.band).toBe("P1");
  });
});

describe("scoreItem — slack", () => {
  it("@mention from VIP is P0", () => {
    const s = scoreItem(
      item({
        id: "slack:1",
        source: "slack",
        kind: "mention",
        from: { name: "Dane Foley", email: "dane@acme.example" },
      }),
      rules,
    );
    expect(s.score).toBe(70);
    expect(s.band).toBe("P0");
  });

  it("matches VIP and team names as whole words, not inside other names", () => {
    const from = (name: string) =>
      scoreItem(item({ id: "slack:9", source: "slack", kind: "dm", from: { name } }), { ...rules, vips: ["max"], team: [] }).why;
    expect(from("Max Reed")).toContain("VIP");
    expect(from("Maxine Reed")).not.toContain("VIP");
  });

  it("team DM with question is P1", () => {
    const s = scoreItem(
      item({
        id: "slack:2",
        source: "slack",
        kind: "dm",
        from: { name: "Felix Rossi" },
        body: { snippet: "can you check the webinar numbers?" },
      }),
      rules,
    );
    expect(s.score).toBe(55);
    expect(s.band).toBe("P1");
  });
});

describe("applyDigestUrgency", () => {
  const dig = (u: 0 | 1 | 2 | 3, ask: string | null = null): Digest => ({
    gist: "",
    ask,
    context: "",
    action: "read",
    u,
  });

  it("raises but never lowers a scored band", () => {
    expect(applyDigestUrgency("P2", dig(3))).toBe("P0");
    expect(applyDigestUrgency("P2", dig(2))).toBe("P1");
    expect(applyDigestUrgency("P0", dig(0))).toBe("P0");
    expect(applyDigestUrgency("P1", dig(0))).toBe("P1");
  });

  /* The AUTO net is a sender/subject heuristic. Once the model has READ the
   * mail and says something is pending, a pattern match must not keep it out of
   * the feed. */
  it("lifts automated mail out of AUTO when the model says something is pending", () => {
    const why = ["automated"];
    expect(applyDigestUrgency("AUTO", dig(3), why)).toBe("P0");
    expect(applyDigestUrgency("AUTO", dig(2), why)).toBe("P1");
    expect(applyDigestUrgency("AUTO", dig(1), why)).toBe("P2");
    // an ask alone is enough, even at u=0
    expect(applyDigestUrgency("AUTO", dig(0, "Confirm the domain"), why)).toBe("P2");
  });

  it("leaves automated mail in AUTO when nothing is pending", () => {
    expect(applyDigestUrgency("AUTO", dig(0), ["automated"])).toBe("AUTO");
  });

  /* A mute is the owner's own decision and outranks any model opinion. */
  it("never lifts a sender the owner muted", () => {
    const muted = ["muted by you ×3"];
    expect(applyDigestUrgency("AUTO", dig(3), muted)).toBe("AUTO");
    expect(applyDigestUrgency("AUTO", dig(2, "reply now"), muted)).toBe("AUTO");
  });

  it("without a why, AUTO is left alone (callers must opt in)", () => {
    expect(applyDigestUrgency("AUTO", dig(3))).toBe("AUTO");
  });
});

/* The clearing half of the either/or: the model read it and found nothing
 * pending. Required ON TOP of the deterministic guards, never instead. */
describe("digestSaysNothingPending", () => {
  it("is true only at u=0 with no ask", () => {
    const d = (u: 0 | 1 | 2 | 3, ask: string | null = null): Digest => ({
      gist: "g",
      ask,
      context: "c",
      action: "read",
      u,
    });
    expect(digestSaysNothingPending(d(0))).toBe(true);
    expect(digestSaysNothingPending(d(0, "Approve the invoice"))).toBe(false);
    expect(digestSaysNothingPending(d(1))).toBe(false);
    expect(digestSaysNothingPending(null)).toBe(false);
  });
});

describe("freshness", () => {
  it("fresh within window", () => {
    expect(isFresh(item({ ts: Date.now() - 3 * 36e5 }), rules)).toBe(true);
  });
  it("stale outside window", () => {
    expect(isFresh(item({ ts: Date.now() - 48 * 36e5 }), rules)).toBe(false);
  });
  it("overdue linear issue stays fresh regardless of ts", () => {
    const it2 = item({
      id: "linear:9",
      source: "linear",
      kind: "issue_mine",
      ts: Date.now() - 200 * 36e5,
      sourceMeta: { statusType: "started", dueDate: "2020-01-01" },
    });
    expect(isFresh(it2, rules)).toBe(true);
  });
  it("woken-from-waiting items are fresh", () => {
    expect(
      isFresh(item({ ts: Date.now() - 100 * 36e5 }), rules, { wokeFromWaiting: true }),
    ).toBe(true);
  });

  /* The stage renders fresh cards only, so an aged-out @mention would vanish
   * from the feed while staying unread in Linear. A card that exists BECAUSE
   * something asked for attention is pending until the owner handles it here,
   * so it does not age out. */
  it("notification-driven linear cards stay fresh past the window", () => {
    for (const kind of ["issue_watch", "notification"]) {
      const card = item({
        id: "linear:abc",
        source: "linear",
        kind,
        ts: Date.now() - 72 * 36e5,
        sourceMeta: { statusType: "started", notifWeight: "mention" },
      });
      expect(isFresh(card, rules), kind).toBe(true);
    }
  });

  it("an assigned linear card with nothing due still ages out", () => {
    const old = item({
      id: "linear:abc",
      source: "linear",
      kind: "issue_mine",
      ts: Date.now() - 72 * 36e5,
      sourceMeta: { statusType: "started" },
    });
    expect(isFresh(old, rules)).toBe(false);
  });
});

/* Cards for notifications with no issue behind them (pull-request review
 * request, project update, document mention). */
describe("scoring: issue-less linear notifications", () => {
  const notifItem = (notifWeight: string) =>
    item({
      id: "linear:notif:n1",
      source: "linear",
      kind: "notification",
      title: "Pull request review requested",
      from: { name: "Jordan" },
      sourceMeta: { notifWeight, notificationIds: ["n1"] },
    });

  it("scores a review request above pure FYI, below a mention", () => {
    const review = scoreItem(notifItem("comment"), rules);
    const fyi = scoreItem(notifItem("watch"), rules);
    const mention = scoreItem(notifItem("mention"), rules);
    expect(fyi.score).toBeLessThan(review.score);
    expect(review.score).toBeLessThan(mention.score);
    expect(review.why).toContain("needs your review");
    expect(mention.why).toContain("@mention");
  });

  it("never lands a notification card in the AUTO pile (it would vanish)", () => {
    for (const w of ["mention", "assign", "comment", "watch"]) {
      expect(scoreItem(notifItem(w), rules).band).not.toBe("AUTO");
    }
  });
});

describe("muteKey", () => {
  it("uses email when present", () => {
    expect(muteKey(item({}))).toBe("gmail|somebody@example.com");
  });
  it("extracts email from display string", () => {
    expect(
      muteKey(item({ from: { name: "Jane Roe <jane@x.co>" } })),
    ).toBe("gmail|jane@x.co");
  });
});

/* Sources are inconsistent about names: Linear hands back the EMAIL as `name`
 * for accounts with no display name, and "jordan@acme.example commented" must
 * not reach the cards or the AI briefs. */
describe("personName", () => {
  it("leaves a real name alone", () => {
    expect(personName("Anna Kovacs")).toBe("Anna Kovacs");
    // one capital anywhere means the author chose the casing — untouched
    expect(personName("Dana m")).toBe("Dana m");
    expect(personName("McDonald")).toBe("McDonald");
  });

  it("capitalizes an all-lowercase name (Slack real_name as typed at signup)", () => {
    expect(personName("dane foley")).toBe("Dane Foley");
    expect(personName("dana m")).toBe("Dana M");
  });

  it("prefers the display part of a Name <addr> string", () => {
    expect(personName("Jordan Keller <jordan@acme.example>")).toBe("Jordan Keller");
    expect(personName('"Anna Kovacs" <anna@globex.example>')).toBe("Anna Kovacs");
    expect(personName("<jordan@acme.example>")).toBe("Jordan");
  });

  it("humanizes a bare address without inventing a surname", () => {
    expect(personName("jordan@acme.example")).toBe("Jordan");
    expect(personName("dana.m@acme.example")).toBe("Dana M");
    expect(personName("mary-jane_watson@x.io")).toBe("Mary Jane Watson");
    expect(personName("cory2@acme.example")).toBe("Cory");
  });

  it("passes through what it cannot improve", () => {
    expect(personName("")).toBe("");
    expect(personName("?")).toBe("?");
    expect(personName(undefined)).toBe("");
    expect(personName("Linear")).toBe("Linear");
  });
});

/* Cards render these strings as plain text, so leftover markdown would show up
 * literally: "## Launch Checklist **Type:** Help Center". */
describe("stripMd", () => {
  it("removes headings, emphasis, quotes, rules and code fences", () => {
    expect(stripMd("## Launch Checklist **Type:** Help Center")).toBe(
      "Launch Checklist Type: Help Center",
    );
    expect(stripMd("**Design note** added by *Dane*")).toBe(
      "Design note added by Dane",
    );
    expect(stripMd("> quoted line")).toBe("quoted line");
    expect(stripMd("---")).toBe("");
    expect(stripMd("use `max-width: 60ch` here")).toBe(
      "use max-width: 60ch here",
    );
    expect(stripMd("before\n```js\nconst x = 1;\n```\nafter")).toBe("before after");
  });

  it("leaves ordinary prose and underscores in identifiers alone", () => {
    expect(stripMd("Jordan shipped it")).toBe("Jordan shipped it");
    expect(stripMd("event signup_form_viewed fired")).toBe(
      "event signup_form_viewed fired",
    );
    expect(stripMd("2 * 3 * 4")).toBe("2 * 3 * 4");
  });

  it("keeps link text and urls (existing behaviour)", () => {
    expect(stripMd("see [the spec](https://x.io/s)")).toBe("see the spec https://x.io/s");
  });
});

describe("stripMd — truncated input", () => {
  it("cleans a marker left dangling by truncation", () => {
    expect(stripMd("The FAQ sits below the pricing table. **No pop-ups on mobile.*")).toBe(
      "The FAQ sits below the pricing table. No pop-ups on mobile.",
    );
    expect(stripMd("half a **bold")).toBe("half a bold");
  });
});

/* A mute silences a noisy sender; it must never hide the triage queue or
 * the owner's own assignments. */
describe("mutes vs Linear work queues", () => {
  const mutedRules = { ...rules, mutes: { "linear|rory@acme.example": 2 } };
  const linearItem = (kind: string) =>
    item({
      id: "linear:x",
      source: "linear",
      kind,
      from: { name: "Rory Lane", email: "rory@acme.example" },
      sourceMeta: { key: "GRO-1", statusType: "triage", status: "Triage", priority: 0 },
    });

  it("a muted person's triage tickets still surface for routing", () => {
    const s = scoreItem(linearItem("issue_triage"), mutedRules);
    expect(s.band).not.toBe("AUTO");
    expect(s.why).toContain("needs routing");
  });

  it("a muted person's tickets assigned to the owner still surface", () => {
    const s = scoreItem(linearItem("issue_mine"), mutedRules);
    expect(s.band).not.toBe("AUTO");
  });

  it("the mute still applies to FYI watch cards from that person", () => {
    const s = scoreItem(
      item({
        id: "linear:y",
        source: "linear",
        kind: "issue_watch",
        from: { name: "Rory Lane", email: "rory@acme.example" },
        sourceMeta: { key: "GRO-2", statusType: "started", status: "In Progress", notifWeight: "watch" },
      }),
      mutedRules,
    );
    expect(s.band).toBe("AUTO");
    expect(s.why[0]).toContain("muted by you");
  });

  /* A mute is about a person's NOISE, never about being spoken to: an @mention
   * or an assignment from a muted person must still arrive as a card. */
  function addressed(weight: string, from = { name: "Rory Lane", email: "rory@acme.example" }) {
    return item({
      id: "linear:notif:" + weight,
      source: "linear",
      kind: "issue_watch",
      from,
      sourceMeta: { key: "GRO-3", statusType: "started", status: "In Progress", notifWeight: weight },
    });
  }

  it("a muted person's @mention still reaches the owner", () => {
    const s = scoreItem(addressed("mention"), mutedRules);
    expect(s.band).not.toBe("AUTO");
    expect(s.why).toContain("@mention");
    expect(s.score).toBeGreaterThan(0);
  });

  it("a muted person assigning work to the owner still gets through", () => {
    const s = scoreItem(addressed("assign"), mutedRules);
    expect(s.band).not.toBe("AUTO");
    expect(s.why).toContain("assigned");
  });

  it("but their ordinary comment noise stays muted", () => {
    const s = scoreItem(addressed("comment"), mutedRules);
    expect(s.band).toBe("AUTO");
    expect(s.why[0]).toContain("muted by you");
  });

  /* The card builder shares this helper, so a mention must also stop carrying a
   * muteKey: otherwise pressing "Not relevant" on it would deepen the
   * mute. */
  it("an addressed notification carries no mute key to deepen", () => {
    expect(isMuteImmune(addressed("mention"))).toBe(true);
    expect(isMuteImmune(addressed("assign"))).toBe(true);
    expect(isMuteImmune(addressed("comment"))).toBe(false);
    expect(isMuteImmune(addressed("watch"))).toBe(false);
  });
});

/* The never-clear floor, shared with the model-verdict clearing path. */
describe("gmailClearVeto", () => {
  it("objects to security, VIP and team mail", () => {
    expect(
      gmailClearVeto(
        item({ title: "Your verification code", from: { name: "Globex", email: "no-reply@globex.example" } }),
        rules,
      ),
    ).toBeTruthy();
    expect(
      gmailClearVeto(
        item({ title: "hello", from: { name: "Dane Foley", email: "dane@acme.example" } }),
        rules, // dane is a VIP in these rules
      ),
    ).toBeTruthy();
    expect(
      gmailClearVeto(
        item({ title: "weekly update", from: { name: "Dana M", email: "dana@acme.example" } }),
        rules, // "dana" is on the team list
      ),
    ).toBeTruthy();
  });

  it("does not object to plain product noise, so a model verdict can clear it", () => {
    expect(
      gmailClearVeto(
        item({
          title: "Updates to our Terms of Service",
          from: { name: "The Globex Team", email: "updates@globex.example" },
        }),
        rules,
      ),
    ).toBeNull();
    expect(
      gmailClearVeto(
        item({
          title: "Reminder: build artifacts older than 90 days will be removed",
          from: { name: "GitHub", email: "noreply@github.com" },
        }),
        rules,
      ),
    ).toBeNull();
  });
});

/* The serving order: channel FIRST (Slack → Linear → email), urgency only
 * within a channel. */
describe("compareFeedCards — source-ranked feed order", () => {
  const c = (source: string, band: string, score = 50, ts = 1000) => ({ source, band, score, ts });

  it("every Slack card outranks every Linear card, which outranks every email", () => {
    const sorted = [
      c("gmail", "P0", 100, 9999),
      c("linear", "P2", 10),
      c("slack", "P2", 5),
      c("linear", "P0", 90),
      c("slack", "P1", 40),
      c("gmail", "P1", 60),
    ].sort(compareFeedCards);
    expect(sorted.map((x) => x.source)).toEqual([
      "slack", "slack", "linear", "linear", "gmail", "gmail",
    ]);
  });

  it("within a channel, band then score then recency decide", () => {
    const sorted = [
      c("slack", "P2", 80, 1),
      c("slack", "P0", 20, 2),
      c("slack", "P1", 99, 3),
      c("slack", "P1", 99, 9),
      c("slack", "P1", 10, 4),
    ].sort(compareFeedCards);
    expect(sorted.map((x) => [x.band, x.score, x.ts])).toEqual([
      ["P0", 20, 2],
      ["P1", 99, 9],
      ["P1", 99, 3],
      ["P1", 10, 4],
      ["P2", 80, 1],
    ]);
  });

  it("an unknown source trails email", () => {
    const sorted = [c("other", "P0"), c("gmail", "P2")].sort(
      compareFeedCards,
    );
    expect(sorted.map((x) => x.source)).toEqual(["gmail", "other"]);
  });
});

/* ---------- the Gmail clear decision ----------
 * The most destructive thing the app does on its own: mark somebody's mail read
 * in their real inbox and resolve the card. A personal preference must never
 * push mail into the clearable band. */
describe("gmailClearPath", () => {
  const now = Date.UTC(2026, 6, 31, 12, 0, 0);
  const dayOld = now - 30 * 36e5; // older than freshHours (24)
  const read = { digestCurrent: true, digest: { u: 0, ask: null } as Digest, now };

  const cold = () =>
    item({
      from: { name: "Nina Holt", email: "nina@hiresight.example" },
      title: "Recruiting analytics for your team",
      body: { snippet: "We already work with Vela. Do you have 20 minutes next week?" },
      ts: dayOld,
    });

  it("clears named noise without needing a verdict", () => {
    const newsletter = item({
      from: { name: "Brand Weekly", email: "newsletter@brand.example" },
      title: "Your weekly briefing",
      ts: dayOld,
    });
    expect(gmailClearPath(newsletter, rules, { digestCurrent: false, digest: null, now })).toBe(
      "named-noise",
    );
  });

  it("clears an automated email the model read and found empty", () => {
    // automated by SENDER, and a subject no allowlist names: only a verdict can
    // clear it, else it sits unread with no card (the limbo path 2 exists for)
    const portal = item({
      from: { name: "Vendor Portal", email: "no-reply@portal.example" },
      title: "Q3 platform changes",
      ts: dayOld,
    });
    expect(gmailClearPath(portal, rules, read)).toBe("verdict-auto");
  });

  it("leaves a human email alone until the freshness window has passed", () => {
    const fresh = item({ ...cold(), ts: now - 60_000 } as Partial<CanonicalItem>);
    expect(gmailClearPath(fresh, rules, read)).toBe(null);
  });

  it("never clears without a current verdict", () => {
    expect(gmailClearPath(cold(), rules, { digestCurrent: false, digest: null, now })).toBe(null);
    expect(
      gmailClearPath(cold(), rules, { digestCurrent: true, digest: { u: 2, ask: null } as Digest, now }),
    ).toBe(null);
  });

  it("never clears what the veto floor protects", () => {
    const fromVip = item({
      from: { name: "Dane Foley", email: "dane@acme.example" },
      title: "quick question",
      ts: dayOld,
    });
    expect(gmailClearPath(fromVip, rules, read)).toBe(null);
  });

  /* A personal "recruiting can wait" subtracts 12 points, which moves this email
   * from P1 (never cleared) to P2 (cleared once a day old). */
  it("IGNORES the person's own defer list, which could otherwise clear real mail", () => {
    const parked = { ...rules, deferKeywords: ["recruiting"] };
    expect(scoreItem(cold(), parked).band).toBe("P2"); // the personal layer did lower it
    expect(scoreItem(cold(), rules).band).toBe("P1"); // the org rules alone did not
    // …and the clear decision follows the ORG rules, so nothing disappears
    expect(gmailClearPath(cold(), parked, read)).toBe(null);
  });

  it("still lets a personal boost keep mail OUT of the clearable band", () => {
    const boosted = { ...rules, focusKeywords: ["analytics"] };
    expect(gmailClearPath(cold(), boosted, read)).toBe(null);
  });

  /* ---------- invoices ----------
   * Every invoice that needs a decision reaches the owner as a card. Without
   * the guard two paths would clear one: aged-out (an external invoice scores
   * 15 = P2, cleared a day later) and verdict-auto (an "invoice+" sender is on
   * the AUTO net). So these assert gmailClearPath, not only path 1
   * (isGmailNoiseAutoReadable), which invoices never take. */
  const invoices: Array<[string, string, string, string]> = [
    [
      "the agency invoice the owner is asked to clear",
      "sales@harborworks.example",
      "Invoice for May | Help center | Harbor Works",
      "Please check the articles and the invoice. Kindly clear the invoice. 12 help articles",
    ],
    [
      "a contractor chasing a final payment",
      "freelancer@mail.example",
      "Re: March Invoice",
      "I'm following up on the final invoice I submitted on Thursday for the last two illustrations.",
    ],
    [
      "a bill from an automated billing sender",
      "invoice+statements@stripe.com",
      "Invoice 7C1D from Globex Inc",
      "Amount due: $3,900.00 USD. View and pay your invoice.",
    ],
    [
      "an overdue vendor invoice",
      "ap@paperkite.example",
      "Invoice from Paperkite Studio (#318) is overdue: $2,750",
      "Payment was due Aug 12.",
    ],
    [
      "an invoice put on hold, awaiting the owner's decision",
      "dane@acme.example",
      "Fwd: Invoice INV-2207 from Brightside Studio",
      "beatrice, please hold this invoice until alex decides.",
    ],
    [
      "a teammate's monthly invoice needing approval",
      "felix@acme.example",
      "May Invoice",
      "Here is my May invoice. Please approve and process.",
    ],
    /* Neither of these contains a word like "approve": between colleagues,
     * handing over the invoice IS the ask, and the whole body of the first one
     * is a link. */
    [
      "an invoice whose entire body is a spreadsheet link",
      "jordan@acme.example",
      "Invoice August 1-31 Jordan Keller",
      "https://docs.google.com/spreadsheets/d/1ExampleSheetId000000000000000000000000000000/edit",
    ],
    [
      "an invoice simply submitted, with nothing asked",
      "cory@acme.example",
      "Invoice Payment Request: Cory Blackwell",
      "Hi Beatrice, please find attached my invoice for August. The bank details have not changed.",
    ],
    /* The disapproval family: the wording an AP system and a vendor use when
     * the answer is no. */
    [
      "an invoice that finance rejected",
      "sales@harborworks.example",
      "Invoice rejected - please add a PO number",
      "Your invoice was rejected by finance. Please send a corrected one.",
    ],
    [
      "an invoice declined over the amount",
      "ap@paperkite.example",
      "Re: Invoice #318",
      "Our AP team declined the invoice because the amount is wrong.",
    ],
    [
      "a contractor disputing the total",
      "freelancer@mail.example",
      "Re: March Invoice",
      "I am disputing the invoice total, it leaves out two days.",
    ],
    [
      "a discrepancy that finance wants settled",
      "beatrice@acme.example",
      "Invoice INV-2214: discrepancy in the amount",
      "Vendor billed $1,480, PO says $1,200.",
    ],
    [
      "an AP portal waiting for the owner",
      "notifications@expensify.com",
      "Invoice awaiting approval",
      "Harbor Works: $1,650. Awaiting your approval.",
    ],
  ];

  for (const [what, email, title, snippet] of invoices) {
    it(`never clears ${what}`, () => {
      const inv = item({
        from: { name: email.split("@")[0]!, email },
        title,
        body: { snippet },
        ts: dayOld,
      });
      expect(invoiceDecision(inv)).toBe("invoice awaiting your decision");
      expect(gmailClearVeto(inv, rules)).toBe("invoice awaiting your decision");
      // no path clears it: not named-noise, not verdict-auto, not aged-out
      expect(gmailClearPath(inv, rules, read)).toBe(null);
      // and it reaches the owner as a card rather than sitting in the AUTO pile
      const scored = scoreItem(inv, rules);
      expect(scored.band).not.toBe("AUTO");
      expect(scored.band).not.toBe("P2");
      expect(scored.why).toContain("invoice to approve");
    });
  }

  /* The other half of the guard. A never-clear veto that fires on ordinary
   * billing mail pins it unread forever with no card, which is the limbo this
   * whole module exists to prevent — so money mail with nothing left to decide
   * must still clear. */
  const settled: Array<[string, string, string]> = [
    ["invoice+statements@stripe.com", "Your receipt from Vercel", "Payment received. Amount: $24.00. No action is needed."],
    ["no-reply@stripe.com", "Payment successful", "Your payment of $180.00 has been processed. Thanks for your payment."],
    ["billing@notion.so", "Your subscription will renew", "Your plan renews on Oct 1 and the card on file will be charged automatically."],
    ["noreply@github.com", "Your receipt from GitHub", "Receipt for your August usage. Payment succeeded."],
  ];

  for (const [email, title, snippet] of settled) {
    it(`still clears settled money mail: ${title}`, () => {
      const paid = item({
        from: { name: email.split("@")[0]!, email },
        title,
        body: { snippet },
        ts: dayOld,
      });
      expect(invoiceDecision(paid)).toBe(null);
      expect(gmailClearPath(paid, rules, read)).not.toBe(null);
    });
  }

  /* Counter-examples for bare verb stems: "declined" and "rejected" on their own
   * would pin a routine report unread forever, because every one of these also
   * carries a money word. The negative decisions are anchored to the money noun
   * instead. */
  const looksLikeMoneyButIsnt: Array<[string, string, string]> = [
    ["analytics-noreply@google.com", "Your weekly site report", "Sessions declined 7% week over week. Payment method: Visa 0000. Amount spent $310."],
    ["reports@charts.example", "Retention declined in your May cohort", "Revenue per user declined 5%. Your payment plan renews Sep 1."],
    ["reports@shop.example", "Weekly refunds summary", "Payment total $7,250. Two refunds were rejected by the fraud filter."],
    ["noreply@wise.com", "You sent 1,650 USD to Harbor Works", "Your payment was sent. Remittance details attached."],
    ["billing@stripe.com", "Upcoming invoice for Acme", "Your card will be charged $95.00 on Sep 1."],
    // the relay is not the request: a Slack digest quoting an invoice ask would
    // become unclearable, while the message itself arrives via the Slack lane
    ["notification@slack.com", "New mentions in #finance", "jordan: @alex can you approve this invoice from Harbor Works?"],
    ["notification@slack.com", "New mentions in #finance", "beatrice: the Harbor Works invoice was not approved yet."],
    ["digest@billing.example", "Approve or reject bills in one click", "New in Invoicing: approve or reject bills from your inbox."],
    // approval-feature marketing, which borrows every word of the real thing
    ["hello@spendtool.example", "Cut invoice sign-off time in half", "Approve or reject the invoice from your phone."],
    ["product@billtool.example", "New: one-tap invoice sign-off on mobile", "You can now approve or reject the invoice right from your inbox."],
    // accounting digests: an aggregate, not a decision
    ["noreply@books.example", "Your weekly business snapshot", "You have 4 outstanding invoices totalling $9,870."],
    ["summary@ledger.example", "Your monthly summary", "Outstanding invoices: $5,460 across 3 customers. Money in $21,900."],
    ["notifications@spendtool.example", "Weekly expense summary", "3 expense reports are awaiting your review. 1 still awaiting receipts."],
    // substring accidents: "sign off" inside "design office"/"assign offers",
    // and "awaiting your" on a calendar nudge that happens to name a card
    ["careers@designstudio.example", "Our design office is hiring", "We assign offers after the payment of the referral bonus."],
    ["noreply@calendly.com", "3 invitees are awaiting your confirmation", "Payment method on file: Visa."],
    // the owner's own approval, echoed back into the thread
    ["expenses@acme.example", "Re: Invoice August 1-31 Jordan Keller", "Approved. You approved this invoice on Sep 3."],
  ];

  for (const [email, title, snippet] of looksLikeMoneyButIsnt) {
    it(`does not veto on a money word alone: ${title}`, () => {
      const noise = item({
        from: { name: email.split("@")[0]!, email },
        title,
        body: { snippet },
        ts: dayOld,
      });
      expect(invoiceDecision(noise)).toBe(null);
    });
  }

  it("does not treat a non-money email as an invoice just because it says approved", () => {
    const copy = item({
      title: "Help center copy approved",
      body: { snippet: "Design signed off, please approve the final draft when you can." },
      ts: dayOld,
    });
    expect(invoiceDecision(copy)).toBe(null);
  });

  it("only looks at Gmail — a Slack message about an invoice is a different lane", () => {
    const slack = item({
      source: "slack",
      title: "finance",
      body: { snippet: "please approve the invoice from harborworks" },
      ts: dayOld,
    });
    expect(invoiceDecision(slack)).toBe(null);
  });
});
