import { describe, expect, it } from "vitest";
import type { gmail_v1 } from "@googleapis/gmail";
import {
  buildForwardMime,
  buildReplyMime,
  encodeHeader,
  markThreadRead,
  sendGmailForward,
  sendGmailReply,
  replyRecipients,
  splitAddressList,
} from "../src/send";
import type { GmailClient } from "../src/client";

function decodeMime(raw: string): string {
  return Buffer.from(raw, "base64url").toString("utf8");
}

describe("encodeHeader", () => {
  it("passes ASCII through untouched", () => {
    expect(encodeHeader("Re: Sprint alignment")).toBe("Re: Sprint alignment");
  });
  it("RFC2047-encodes non-ASCII", () => {
    const out = encodeHeader("Café à Zürich");
    expect(out).toMatch(/^=\?UTF-8\?B\?.+\?=$/);
    expect(Buffer.from(out.slice(10, -2), "base64").toString("utf8")).toBe("Café à Zürich");
  });
});

describe("buildReplyMime", () => {
  it("builds a threaded reply with Re: subject and reply headers", () => {
    const raw = buildReplyMime({
      from: "alex@acme.example",
      to: "rory@acme.example",
      subject: "Sprint alignment",
      body: "Sounds good — let's do Thursday.",
      inReplyTo: "<msg-1@mail.gmail.com>",
      references: "<msg-0@mail.gmail.com> <msg-1@mail.gmail.com>",
    });
    const mime = decodeMime(raw);
    expect(mime).toContain("From: alex@acme.example");
    expect(mime).toContain("To: rory@acme.example");
    expect(mime).toContain("Subject: Re: Sprint alignment");
    expect(mime).toContain("In-Reply-To: <msg-1@mail.gmail.com>");
    expect(mime).toContain("References: <msg-0@mail.gmail.com> <msg-1@mail.gmail.com>");
    // body is base64 with the exact content round-tripping
    const bodyB64 = mime.split("\r\n\r\n")[1].replace(/\r\n/g, "");
    expect(Buffer.from(bodyB64, "base64").toString("utf8")).toBe(
      "Sounds good — let's do Thursday.",
    );
  });

  it("does not double the Re: prefix", () => {
    const mime = decodeMime(
      buildReplyMime({ from: "a@x.co", to: "b@x.co", subject: "RE: hello", body: "hi" }),
    );
    expect(mime).toContain("Subject: RE: hello");
    expect(mime).not.toContain("Re: RE:");
  });
});

function fakeGmail(thread: gmail_v1.Schema$Thread, sent: { raw?: string; threadId?: string }[]): GmailClient {
  return {
    users: {
      getProfile: async () => ({ data: {} }),
      threads: {
        list: async () => ({ data: {} }),
        get: async () => ({ data: thread }),
      },
      history: { list: async () => ({ data: {} }) },
      messages: {
        send: async (params) => {
          sent.push(params.requestBody);
          return { data: { id: "sent-1" } };
        },
      },
    },
  };
}

function msg(headers: Record<string, string>): gmail_v1.Schema$Message {
  return {
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  };
}

describe("sendGmailReply", () => {
  it("replies to the latest counterparty message in the thread", async () => {
    const sent: { raw?: string; threadId?: string }[] = [];
    const gmail = fakeGmail(
      {
        messages: [
          msg({ From: "Rory Lane <rory@acme.example>", Subject: "Docs launch", "Message-ID": "<m1>" }),
          msg({ From: "Alex <alex@acme.example>", Subject: "Re: Docs launch", "Message-ID": "<m2>" }),
          msg({
            From: "Rory Lane <rory@acme.example>",
            Subject: "Re: Docs launch",
            "Message-ID": "<m3>",
            References: "<m1> <m2>",
          }),
        ],
      },
      sent,
    );
    const res = await sendGmailReply(gmail, "alex@acme.example", "t-1", "On it.");
    expect(res.ok).toBe(true);
    expect(res.to).toBe("Rory Lane <rory@acme.example>");
    expect(sent).toHaveLength(1);
    expect(sent[0].threadId).toBe("t-1");
    const mime = decodeMime(sent[0].raw ?? "");
    expect(mime).toContain("In-Reply-To: <m3>");
    expect(mime).toContain("References: <m1> <m2> <m3>");
  });

  it("replies to all by default: everyone else on the message goes in Cc, never the owner", async () => {
    const sent: { raw?: string; threadId?: string }[] = [];
    const gmail = fakeGmail(
      {
        messages: [
          msg({
            From: "Rory Lane <rory@acme.example>",
            To: "Alex <alex@acme.example>, \"Lee, Helen\" <helen@acme.example>",
            Cc: "jordan@acme.example, RORY@acme.example",
            Subject: "Docs launch",
            "Message-ID": "<m1>",
          }),
        ],
      },
      sent,
    );
    const res = await sendGmailReply(gmail, "alex@acme.example", "t-1", "On it.");
    expect(res.to).toBe("Rory Lane <rory@acme.example>");
    expect(res.cc).toEqual(['"Lee, Helen" <helen@acme.example>', "jordan@acme.example"]);
    expect(decodeMime(sent[0].raw ?? "")).toContain('Cc: "Lee, Helen" <helen@acme.example>, jordan@acme.example');
  });

  it("replyAll: false answers the sender only", async () => {
    const sent: { raw?: string; threadId?: string }[] = [];
    const gmail = fakeGmail(
      { messages: [msg({ From: "rory@acme.example", To: "alex@acme.example, helen@acme.example", Subject: "s", "Message-ID": "<m1>" })] },
      sent,
    );
    const res = await sendGmailReply(gmail, "alex@acme.example", "t-1", "ok", { replyAll: false });
    expect(res.cc).toEqual([]);
    expect(decodeMime(sent[0].raw ?? "")).not.toContain("Cc:");
  });

  it("flags a 403 as needsReconnect (missing gmail.send scope)", async () => {
    const gmail = fakeGmail({ messages: [msg({ From: "x@y.z", Subject: "s" })] }, []);
    gmail.users.messages = {
      send: async () => {
        const err = new Error("Request had insufficient authentication scopes.");
        (err as Error & { code: number }).code = 403;
        throw err;
      },
    };
    const res = await sendGmailReply(gmail, "alex@acme.example", "t-1", "hello");
    expect(res.ok).toBe(false);
    expect(res.needsReconnect).toBe(true);
  });

  it("rejects an empty body without touching the network", async () => {
    const res = await sendGmailReply(
      fakeGmail({ messages: [] }, []),
      "alex@acme.example",
      "t-1",
      "   ",
    );
    expect(res.ok).toBe(false);
  });
});

describe("markThreadRead", () => {
  it("removes the UNREAD label from the thread", async () => {
    const calls: { id: string; requestBody: unknown }[] = [];
    const gmail = fakeGmail({ messages: [] }, []);
    gmail.users.threads.modify = async (p) => {
      calls.push({ id: p.id, requestBody: p.requestBody });
      return { data: {} };
    };
    const res = await markThreadRead(gmail, "t-9");
    expect(res.ok).toBe(true);
    expect(calls).toEqual([{ id: "t-9", requestBody: { removeLabelIds: ["UNREAD"] } }]);
  });

  it("flags a 403 as needsReconnect (missing gmail.modify scope)", async () => {
    const gmail = fakeGmail({ messages: [] }, []);
    gmail.users.threads.modify = async () => {
      const err = new Error("Request had insufficient authentication scopes.");
      (err as Error & { code: number }).code = 403;
      throw err;
    };
    const res = await markThreadRead(gmail, "t-9");
    expect(res.ok).toBe(false);
    expect(res.needsReconnect).toBe(true);
  });
});

/* ---------- forwarding a received email to a teammate ---------- */

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64url");
}

/** message with headers AND a decodable text/plain body (format: "full") */
function fullMsg(
  headers: Record<string, string>,
  bodyText: string,
  attachments = 0,
): gmail_v1.Schema$Message {
  return {
    payload: {
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "text/plain", body: { data: b64url(bodyText) } },
        ...Array.from({ length: attachments }, (_, i) => ({
          mimeType: "application/pdf",
          filename: `file-${i}.pdf`,
          body: { attachmentId: `att-${i}` },
        })),
      ],
    },
  };
}

describe("buildForwardMime", () => {
  it("puts the note on top and quotes the original in Gmail's forward format", () => {
    const raw = buildForwardMime({
      from: "alex@acme.example",
      to: "dana@acme.example",
      subject: "Joint webinar proposal",
      note: "Dana, the webinar proposal is below… can you answer this one?",
      original: {
        from: "Nora Blake <nora@pixelhub.example>",
        date: "Mon, 27 Jul 2026 09:15:00 -0700",
        subject: "Joint webinar proposal",
        to: "alex@acme.example",
        body: "Hi Alex, here is our plan for a joint webinar in the autumn.",
      },
    });
    const mime = decodeMime(raw);
    expect(mime).toContain("From: alex@acme.example");
    expect(mime).toContain("To: dana@acme.example");
    expect(mime).toContain("Subject: Fwd: Joint webinar proposal");
    expect(mime).not.toContain("In-Reply-To"); // a forward starts a new conversation
    const bodyB64 = mime.split("\r\n\r\n")[1].replace(/\r\n/g, "");
    const body = Buffer.from(bodyB64, "base64").toString("utf8");
    expect(body).toBe(
      [
        "Dana, the webinar proposal is below… can you answer this one?",
        "",
        "---------- Forwarded message ----------",
        "From: Nora Blake <nora@pixelhub.example>",
        "Date: Mon, 27 Jul 2026 09:15:00 -0700",
        "Subject: Joint webinar proposal",
        "To: alex@acme.example",
        "",
        "Hi Alex, here is our plan for a joint webinar in the autumn.",
      ].join("\n"),
    );
  });

  it("does not double the Fwd: prefix and works with an empty note", () => {
    const mime = decodeMime(
      buildForwardMime({
        from: "a@x.co",
        to: "b@x.co",
        subject: "FWD: hello",
        note: "",
        original: { from: "c@x.co", date: "", subject: "hello", to: "", body: "hi" },
      }),
    );
    expect(mime).toContain("Subject: FWD: hello");
    expect(mime).not.toContain("Fwd: FWD:");
    const body = Buffer.from(
      mime.split("\r\n\r\n")[1].replace(/\r\n/g, ""),
      "base64",
    ).toString("utf8");
    expect(body.startsWith("---------- Forwarded message ----------")).toBe(true);
  });

  it("says when the original's attachments are not carried over", () => {
    const mime = decodeMime(
      buildForwardMime({
        from: "a@x.co",
        to: "b@x.co",
        subject: "s",
        note: "fyi",
        original: { from: "c@x.co", date: "", subject: "s", to: "", body: "text" },
        attachmentCount: 2,
      }),
    );
    const body = Buffer.from(
      mime.split("\r\n\r\n")[1].replace(/\r\n/g, ""),
      "base64",
    ).toString("utf8");
    expect(body).toContain("[2 attachment(s) from the original are not included");
  });
});

describe("sendGmailForward", () => {
  it("forwards the newest received message to the given teammate, outside the thread", async () => {
    const sent: { raw?: string; threadId?: string }[] = [];
    const gmail = fakeGmail(
      {
        messages: [
          fullMsg(
            { From: "Nora <nora@pixelhub.example>", Subject: "Proposal", To: "alex@acme.example" },
            "First version.",
          ),
          fullMsg(
            { From: "Alex <alex@acme.example>", Subject: "Re: Proposal", To: "nora@pixelhub.example" },
            "Thanks, looking.",
          ),
          fullMsg(
            {
              From: "Nora <nora@pixelhub.example>",
              Subject: "Re: Proposal",
              To: "alex@acme.example",
              Date: "Mon, 27 Jul 2026 09:15:00 -0700",
            },
            "New agenda attached.",
            1,
          ),
        ],
      },
      sent,
    );
    const res = await sendGmailForward(gmail, "alex@acme.example", "t-1", "dana@acme.example", "Dana, yours.");
    expect(res.ok).toBe(true);
    expect(res.to).toBe("dana@acme.example");
    expect(sent).toHaveLength(1);
    expect(sent[0].threadId).toBeUndefined(); // new conversation, like Gmail's own Forward
    const mime = decodeMime(sent[0].raw ?? "");
    expect(mime).toContain("To: dana@acme.example");
    expect(mime).toContain("Subject: Fwd: Re: Proposal");
    const body = Buffer.from(
      mime.split("\r\n\r\n")[1].replace(/\r\n/g, ""),
      "base64",
    ).toString("utf8");
    expect(body).toContain("Dana, yours.");
    expect(body).toContain("From: Nora <nora@pixelhub.example>"); // newest NON-owner message won
    expect(body).toContain("New agenda attached.");
    expect(body).toContain("[1 attachment(s) from the original are not included");
  });

  it("rejects a malformed recipient before touching the network", async () => {
    const sent: { raw?: string; threadId?: string }[] = [];
    const res = await sendGmailForward(
      fakeGmail({ messages: [] }, sent),
      "alex@acme.example",
      "t-1",
      "not-an-email",
      "",
    );
    expect(res.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("flags a 403 as needsReconnect", async () => {
    const gmail = fakeGmail({ messages: [] }, []);
    gmail.users.threads.get = async () => {
      const err = new Error("insufficient scopes");
      (err as Error & { code: number }).code = 403;
      throw err;
    };
    const res = await sendGmailForward(gmail, "alex@acme.example", "t-1", "dana@acme.example", "");
    expect(res.ok).toBe(false);
    expect(res.needsReconnect).toBe(true);
  });
});

describe("owner-message detection — display-name spoofing", () => {
  it("forwards the spoofed message instead of skipping it as the owner's own", async () => {
    const sent: { raw?: string; threadId?: string }[] = [];
    const gmail = fakeGmail(
      {
        messages: [
          fullMsg({ From: "Nora <nora@pixelhub.example>", Subject: "Q" }, "legit older message"),
          // display name impersonates the owner; actual sender is external
          fullMsg({ From: '"alex@acme.example" <evil@attacker.com>', Subject: "Re: Q" }, "spoofed"),
        ],
      },
      sent,
    );
    const res = await sendGmailForward(gmail, "alex@acme.example", "t-1", "dana@acme.example", "");
    expect(res.ok).toBe(true);
    const body = Buffer.from(
      decodeMime(sent[0].raw ?? "").split("\r\n\r\n")[1].replace(/\r\n/g, ""),
      "base64",
    ).toString("utf8");
    // the newest NON-owner message is the spoofed one: it must be picked, not
    // skipped as "the owner's own message"
    expect(body).toContain("spoofed");
    expect(body).toContain("From: \"alex@acme.example\" <evil@attacker.com>");
  });
});

describe("failure classification on the write path", () => {
  it("asks for a reconnect when the grant was REVOKED, not just on a 403", async () => {
    const revoked = Object.assign(new Error("invalid_grant: Token has been expired or revoked."), {
      code: 400,
    });
    const client = {
      users: {
        async getProfile() {
          return { data: {} };
        },
        threads: {
          async list() {
            return { data: {} };
          },
          async get() {
            throw revoked;
          },
          async modify() {
            throw revoked;
          },
        },
        history: {
          async list() {
            return { data: {} };
          },
        },
        messages: {
          async send() {
            return { data: {} };
          },
        },
      },
    } as unknown as Parameters<typeof sendGmailReply>[0];

    // Google answers a revoked grant with code 400 and "invalid_grant", so a
    // check on 403 or "scope" alone would never tell the owner to reconnect
    expect(await sendGmailReply(client, "alex@acme.example", "t1", "hi")).toMatchObject({
      ok: false,
      needsReconnect: true,
    });
    expect(await markThreadRead(client, "t1")).toMatchObject({
      ok: false,
      needsReconnect: true,
    });
  });
});

describe("reply recipients", () => {
  it("splits an address header without breaking quoted names", () => {
    expect(splitAddressList('"Lee, Helen" <h@x.com>, b@x.com,  <c@x.com>')).toEqual(['"Lee, Helen" <h@x.com>', "b@x.com", "<c@x.com>"]);
    expect(splitAddressList("")).toEqual([]);
  });

  it("uses Reply-To over From for the person answered", () => {
    const r = replyRecipients(msg({ From: "list@x.com", "Reply-To": "nora@x.com", To: "alex@acme.example", Subject: "s" }), "alex@acme.example");
    expect(r).toEqual({ to: "nora@x.com", cc: [] });
  });

  it("on the owner's own message, answers its recipients", () => {
    const r = replyRecipients(msg({ From: "alex@acme.example", To: "nora@x.com, bob@x.com", Cc: "alex@acme.example", Subject: "s" }), "alex@acme.example");
    expect(r).toEqual({ to: "nora@x.com", cc: ["bob@x.com"] });
  });
});
