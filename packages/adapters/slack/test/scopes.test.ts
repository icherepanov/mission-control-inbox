import { describe, expect, it } from "vitest";
import {
  FILES_SCOPE,
  REQUIRED_USER_SCOPES,
  USER_TOKEN_SCOPES,
  missingSlackScopes,
  parseGrantedScopes,
} from "../src/scopes";

/** The header of a token granted without files:read: mentions sweep fine, every
 * shared screenshot shows as an empty box. */
const HEADER_WITHOUT_FILES =
  "identify,channels:history,groups:history,im:history,mpim:history,im:read," +
  "mpim:read,search:read,users:read,channels:write,chat:write,groups:write," +
  "im:write,mpim:write";

describe("parseGrantedScopes", () => {
  it("splits Slack's comma list and tolerates spacing", () => {
    expect(parseGrantedScopes("a, b ,c")).toEqual(["a", "b", "c"]);
  });

  it("treats an absent header as nothing granted", () => {
    expect(parseGrantedScopes(null)).toEqual([]);
    expect(parseGrantedScopes("")).toEqual([]);
    expect(parseGrantedScopes(undefined)).toEqual([]);
  });
});

describe("missingSlackScopes", () => {
  it("names files:read for a token that cannot load image previews", () => {
    // the same token lacks the read-cursor scopes, without which channel
    // cards never clear from being read in Slack
    expect(missingSlackScopes(HEADER_WITHOUT_FILES)).toEqual([
      FILES_SCOPE,
      "channels:read",
      "groups:read",
      "usergroups:read",
    ]);
  });

  /* Group mentions need usergroups:read; every other scope is not enough. */
  it("names usergroups:read for a token that has everything else", () => {
    const allButGroups =
      "channels:history,channels:read,channels:write,chat:write,files:read,groups:history," +
      "groups:read,groups:write,identify,im:history,im:read,im:write,mpim:history,mpim:read," +
      "mpim:write,search:read,users:read";
    expect(missingSlackScopes(allButGroups)).toEqual(["usergroups:read"]);
  });

  it("is silent once every required scope is granted", () => {
    expect(
      missingSlackScopes(HEADER_WITHOUT_FILES + "," + FILES_SCOPE + ",channels:read,groups:read,usergroups:read"),
    ).toEqual([]);
  });

  it("stays silent when Slack tells us nothing, rather than warning on a working token", () => {
    expect(missingSlackScopes(null)).toEqual([]);
    expect(missingSlackScopes("")).toEqual([]);
  });

  it("reports several gaps in declaration order", () => {
    expect(missingSlackScopes("identify,search:read")).toEqual([
      "channels:history",
      "groups:history",
      "im:history",
      "users:read",
      "chat:write",
      "files:read",
      "channels:read",
      "groups:read",
      "usergroups:read",
    ]);
  });
});

describe("scope lists", () => {
  it("asks the consent screen for every scope it later checks", () => {
    for (const scope of Object.keys(REQUIRED_USER_SCOPES)) {
      expect(USER_TOKEN_SCOPES, `${scope} is checked but never requested`).toContain(scope);
    }
  });

  it("requests files:read — without it files.slack.com answers with HTML", () => {
    expect(USER_TOKEN_SCOPES).toContain(FILES_SCOPE);
  });

  it("keeps the requested list free of duplicates", () => {
    expect(new Set(USER_TOKEN_SCOPES).size).toBe(USER_TOKEN_SCOPES.length);
  });
});

describe("the Slack app manifest", () => {
  it("asks for exactly the scopes the Connect button asks for", async () => {
    const { readFileSync } = await import("node:fs");
    const yaml = readFileSync(new URL("../../../../docs/slack-app-manifest.yaml", import.meta.url), "utf8");
    const user = yaml.slice(yaml.indexOf("user:"), yaml.indexOf("settings:"));
    const listed = [...user.matchAll(/-\s+([a-z_]+:[a-z_.]+)/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...USER_TOKEN_SCOPES].sort());
  });
});
