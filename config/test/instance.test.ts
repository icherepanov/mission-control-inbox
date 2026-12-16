import { describe, expect, it } from "vitest";
import { allowedEmailDomain, buildInstanceConfig, demoConfig, onAllowedDomain, ownerIsUnset } from "../src";

describe("buildInstanceConfig: the layers", () => {
  it("works with nothing configured, and says nobody owns it", () => {
    const cfg = buildInstanceConfig({});
    expect(ownerIsUnset(cfg)).toBe(true);
    expect(cfg.linear.triageTeam).toBe("");
    expect(cfg.routing).toEqual({ labels: [], projects: [] });
    // the generic noise lists hold at any company
    expect(cfg.autoSenders).toContain("newsletter@");
  });

  it("env vars win over the file, and only the ones that are set", () => {
    const cfg = buildInstanceConfig(
      { owner: { email: "file@initech.example", name: "File Name", firstName: "File", company: "Initech" }, team: ["jon"] },
      { OWNER_EMAIL: " Sam@Initech.example ", OWNER_NAME: "Sam Lee", LINEAR_TRIAGE_TEAM: "ENG", COMPANY_NAME: "" },
    );
    expect(cfg.owner).toMatchObject({ email: "sam@initech.example", name: "Sam Lee", firstName: "Sam", company: "Initech" });
    expect(cfg.linear).toMatchObject({ triageTeam: "ENG", triageStatus: "Triage" });
    expect(cfg.team).toEqual(["jon"]);
  });

  it("COMPANY_CONFIG carries the whole shape as JSON", () => {
    const cfg = buildInstanceConfig(
      {},
      { COMPANY_CONFIG: JSON.stringify({ vips: ["ceo@initech.example"], routing: { labels: [{ match: "^bug$", owner: "Jon" }] } }) },
    );
    expect(cfg.vips).toEqual(["ceo@initech.example"]);
    expect(cfg.routing).toEqual({ labels: [{ match: "^bug$", owner: "Jon" }], projects: [] });
  });

  it("refuses a broken config with a sentence that names the field", () => {
    expect(() => buildInstanceConfig({}, { COMPANY_CONFIG: "{oops" })).toThrow(/COMPANY_CONFIG is not a JSON object/);
    expect(() => buildInstanceConfig({ owner: { email: "nope" } })).toThrow(/owner\.email/);
    expect(() => buildInstanceConfig({ routing: { labels: [{ match: "(", owner: "Jon" }] } })).toThrow(/valid regular expression/);
  });

  it("the demo company is a valid config", () => {
    expect(buildInstanceConfig(demoConfig).owner.email).toBe("alex@acme.example");
  });
});

describe("allowedEmailDomain: who may sign in without an invitation", () => {
  it("is the owner's domain unless ALLOWED_EMAIL_DOMAIN says otherwise", () => {
    expect(allowedEmailDomain(undefined, "sam@initech.example")).toBe("initech.example");
    expect(allowedEmailDomain("@Initrode.example", "sam@initech.example")).toBe("initrode.example");
  });

  it("is nobody when the owner is on a public mailbox provider", () => {
    const domain = allowedEmailDomain(undefined, "sam.lee@gmail.com");
    expect(domain).toBe("");
    expect(onAllowedDomain("stranger@gmail.com", domain)).toBe(false);
    expect(onAllowedDomain("trailing@", domain)).toBe(false);
  });

  it("matches the domain, not a suffix of it", () => {
    expect(onAllowedDomain("jon@Initech.example", "initech.example")).toBe(true);
    expect(onAllowedDomain("jon@notinitech.example", "initech.example")).toBe(false);
  });
});
