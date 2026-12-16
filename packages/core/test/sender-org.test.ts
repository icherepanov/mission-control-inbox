import { describe, expect, it } from "vitest";
import { senderOrg } from "../src/text";

/* "Carla sent me an email" says nothing. The company behind the address is the
 * context that makes an external email readable at a glance. */

describe("senderOrg", () => {
  it("names the company of an outside sender", () => {
    expect(senderOrg("carla@vela.example", "acme.example")).toBe("vela.example");
    expect(senderOrg("Carla@vela.example", "acme.example")).toBe("vela.example");
  });

  it("says nothing about a colleague", () => {
    expect(senderOrg("dane@acme.example", "acme.example")).toBeUndefined();
    expect(senderOrg("noreply@notifications.acme.example", "acme.example")).toBeUndefined();
  });

  it("says nothing when the domain carries no information", () => {
    for (const free of ["a@gmail.com", "b@icloud.com", "c@yandex.ru", "d@outlook.com"]) {
      expect(senderOrg(free, "acme.example")).toBeUndefined();
    }
    // an email service is not the counterparty
    expect(senderOrg("bounce@sendgrid.net", "acme.example")).toBeUndefined();
  });

  it("drops the transport prefix that is not part of the company name", () => {
    expect(senderOrg("billing@mail.tern.example", "acme.example")).toBe("tern.example");
    expect(senderOrg("x@email.novella.example", "acme.example")).toBe("novella.example");
  });

  it("returns nothing rather than guessing", () => {
    expect(senderOrg(undefined, "acme.example")).toBeUndefined();
    expect(senderOrg("", "acme.example")).toBeUndefined();
    expect(senderOrg("not-an-address", "acme.example")).toBeUndefined();
    expect(senderOrg("someone@localhost", "acme.example")).toBeUndefined();
    // no own domain known: still name the sender's company
    expect(senderOrg("carla@vela.example", undefined)).toBe("vela.example");
  });
});
