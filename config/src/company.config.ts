import type { CompanyConfig } from "./instance.config";

/* ============================================================
 * Your company. Edit this file, or leave it empty and use the env
 * vars in .env.example (OWNER_EMAIL is the only one you must set).
 *
 * Everything is optional. What each field does is described in
 * instance.config.ts; a filled-in example is demo.config.ts.
 *
 * Deploying from a public fork? Don't commit names here: put the
 * same object, as JSON, in the COMPANY_CONFIG env var.
 * ============================================================ */

export const companyConfig: CompanyConfig = {
  // owner: { name: "Sam Lee", firstName: "Sam", role: "Head of Product", company: "Initech" },
  //
  // teamNames: "Priya=CEO, Jon=engineering, Ana=design",
  // team: ["priya", "jon", "ana"],
  // vips: ["priya@initech.example"],
  // bizdevKeywords: ["globex", "umbrella"],
  //
  // linear: { triageTeam: "ENG" },
  // routing: {
  //   labels: [{ match: "^(bug|backend)$", owner: "jon@initech.example", why: "bugs and backend go to Jon" }],
  //   projects: [{ match: "redesign", owner: "Ana", why: "the redesign is Ana's" }],
  // },
};
