import { describe, expect, it } from "vitest";
import {
  directoryPromptBlock,
  memberLabel,
  resolveTagMentions,
  type TeamMember,
} from "../src/directory";

/* Linear data is uneven: some accounts carry a human name, some
 * carry the raw email as `name`, and the profile url key can differ from
 * everything else (max@acme.example lives at /profiles/max7). */
const members: TeamMember[] = [
  {
    id: "u-alex",
    name: "Alex Montgomery",
    displayName: "alex",
    email: "alex@acme.example",
    url: "https://linear.app/acme/profiles/alex",
  },
  {
    id: "u-jordan",
    name: "jordan@acme.example",
    displayName: "jordan",
    email: "jordan@acme.example",
    url: "https://linear.app/acme/profiles/jordan",
  },
  {
    id: "u-max",
    name: "max@acme.example",
    displayName: "max7",
    email: "max@acme.example",
    url: "https://linear.app/acme/profiles/max7",
  },
  {
    id: "u-dana-m",
    name: "Dana Meyer",
    displayName: "danam",
    email: "dana@acme.example",
    url: "https://linear.app/acme/profiles/danam",
  },
  {
    id: "u-dana-b",
    name: "Dana Baker",
    displayName: "danab",
    email: "dana.b@acme.example",
    url: "https://linear.app/acme/profiles/danab",
  },
];

describe("memberLabel", () => {
  it("shows a person, not an address", () => {
    expect(memberLabel(members[0])).toBe("Alex Montgomery");
    expect(memberLabel(members[1])).toBe("Jordan"); // email-as-name humanized
  });
});

describe("resolveTagMentions", () => {
  it("replaces a unique first name with the member's profile URL", () => {
    const r = resolveTagMentions("@Jordan can you check the signup form?", members);
    expect(r.body).toBe(
      "https://linear.app/acme/profiles/jordan can you check the signup form?",
    );
    expect(r.tagged.map((m) => m.email)).toEqual(["jordan@acme.example"]);
    expect(r.unresolved).toEqual([]);
  });

  it("uses the API url verbatim — never builds it from the name", () => {
    const r = resolveTagMentions("@Max please have a look", members);
    // max's profile lives at /max7: a hand-built /max would mention nobody
    expect(r.body).toContain("profiles/max7 ");
  });

  it("keeps an ambiguous first name as plain text instead of guessing", () => {
    const r = resolveTagMentions("@Dana owns this", members);
    expect(r.body).toBe("@Dana owns this");
    expect(r.tagged).toEqual([]);
    expect(r.unresolved).toEqual(["@Dana"]);
  });

  it("resolves the ambiguity when the full name is used", () => {
    const r = resolveTagMentions("@Dana Meyer owns this", members);
    expect(r.body).toBe("https://linear.app/acme/profiles/danam owns this");
    expect(r.tagged.map((m) => m.id)).toEqual(["u-dana-m"]);
  });

  it("accepts the email form people also use for tags", () => {
    const r = resolveTagMentions("cc @jordan@acme.example on the fix", members);
    expect(r.body).toBe(
      "cc https://linear.app/acme/profiles/jordan on the fix",
    );
  });

  it("never matches the @ inside a literal email address", () => {
    const r = resolveTagMentions("reach them at max@acme.example directly", members);
    expect(r.body).toBe("reach them at max@acme.example directly");
    expect(r.tagged).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });

  it("keeps an unknown name as plain text and reports it", () => {
    const r = resolveTagMentions("@Xavier should see this", members);
    expect(r.body).toBe("@Xavier should see this");
    expect(r.unresolved).toEqual(["@Xavier"]);
  });

  it("pads the URL when punctuation follows, so Linear's parser sees it bare", () => {
    const r = resolveTagMentions("@Jordan, see above", members);
    expect(r.body).toBe("https://linear.app/acme/profiles/jordan , see above");
  });

  it("tags each person once however often they appear", () => {
    const r = resolveTagMentions("@Jordan and again @jordan", members);
    expect(r.tagged).toHaveLength(1);
  });

  it("resolves by Linear display handle too", () => {
    const r = resolveTagMentions("@danab to confirm", members);
    expect(r.tagged.map((m) => m.id)).toEqual(["u-dana-b"]);
  });

  it("is a no-op without @ or without a directory", () => {
    expect(resolveTagMentions("nothing here", members).body).toBe("nothing here");
    expect(resolveTagMentions("@Jordan hi", []).body).toBe("@Jordan hi");
  });
});

describe("directoryPromptBlock", () => {
  it("lists people with emails, adding the handle only when it differs", () => {
    const block = directoryPromptBlock(members);
    // handle == first name → no alias noise; a differing handle is listed
    expect(block).toContain("- Alex Montgomery <alex@acme.example>");
    expect(block).toContain("- Jordan <jordan@acme.example>");
    expect(block).toContain("- Max (aka max7) <max@acme.example>");
  });

  it("is empty for an empty directory", () => {
    expect(directoryPromptBlock([])).toBe("");
  });
});

/* cleanSlack lives next door; its mailto support is pinned here */
import { cleanSlack } from "../src/text";

describe("cleanSlack — mailto links", () => {
  it("unwraps labeled and bare mailto links to the address", () => {
    expect(cleanSlack("give Max (<mailto:max@acme.example|max@acme.example>) access")).toBe(
      "give Max (max@acme.example) access",
    );
    expect(cleanSlack("write to <mailto:dana@acme.example>")).toBe("write to dana@acme.example");
  });
});

/* ---------- edge cases ---------- */

describe("resolveTagMentions: edge cases", () => {
  it("resolves a sentence-final mention, leaving the punctuation in place", () => {
    const r = resolveTagMentions("Ship the pricing page today, cc @Jordan.", members);
    expect(r.tagged.map((m) => m.email)).toEqual(["jordan@acme.example"]);
    expect(r.body).toBe(
      "Ship the pricing page today, cc https://linear.app/acme/profiles/jordan .",
    );
    expect(r.unresolved).toEqual([]);
  });

  it("resolves a possessive mention", () => {
    const r = resolveTagMentions("@Jordan's task is blocked", members);
    expect(r.tagged.map((m) => m.email)).toEqual(["jordan@acme.example"]);
    expect(r.unresolved).toEqual([]);
  });

  it("resolves a digit-bearing handle cleanly — no stray characters", () => {
    const r = resolveTagMentions("@max7 please review", members);
    expect(r.tagged.map((m) => m.id)).toEqual(["u-max"]);
    expect(r.body).toBe("https://linear.app/acme/profiles/max7 please review");
    expect(r.body).not.toContain("max7 7");
  });

  it("never tags a member when the text names a DIFFERENT full person", () => {
    // single Dana in this roster — "@Dana Solberg" is an outsider
    const oneDana = members.filter((m) => m.id !== "u-dana-b");
    const r = resolveTagMentions("Loop in @Dana Solberg from the agency side", oneDana);
    expect(r.tagged).toEqual([]);
    expect(r.body).toBe("Loop in @Dana Solberg from the agency side");
    expect(r.unresolved).toEqual(["@Dana Solberg"]);
  });

  it("still backs off to the first name when the next word is ordinary prose", () => {
    const oneDana = members.filter((m) => m.id !== "u-dana-b");
    const r = resolveTagMentions("@Dana owns the checklist", oneDana);
    expect(r.tagged.map((m) => m.id)).toEqual(["u-dana-m"]);
  });

  it("counts a profile URL already present in the text as a tag", () => {
    const r = resolveTagMentions(
      "see https://linear.app/acme/profiles/jordan for context",
      members,
    );
    expect(r.tagged.map((m) => m.id)).toEqual(["u-jordan"]);
    expect(r.body).toContain("profiles/jordan for context"); // body untouched
  });

  it("does not confuse a member URL with a longer member URL (dana vs danab)", () => {
    const r = resolveTagMentions(
      "see https://linear.app/acme/profiles/danab for context",
      members,
    );
    expect(r.tagged.map((m) => m.id)).toEqual(["u-dana-b"]);
  });
});
