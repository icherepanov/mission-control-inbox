import type { CompanyConfig } from "./instance.config";

/* ============================================================
 * Acme, a made-up software company with a made-up team. The seed
 * data, the fixtures and the browser tests are written about these
 * people, so `INSTANCE_CONFIG=demo` gives a feed that makes sense.
 * Copy what you need into company.config.ts.
 * ============================================================ */

export const demoConfig: CompanyConfig = {
  owner: {
    email: "alex@acme.example",
    name: "Alex Montgomery",
    firstName: "Alex",
    role: "Head of Growth",
    company: "Acme",
    slackUserId: "U0EXAMPLE01",
  },
  teamNames: "Dane=CEO, Jordan=engineering, Rory=sales and partners, Dana=customer support, Cory=marketing, Helen=design, Max=data and finance, Evangeline=content",
  vips: ["dane@acme.example", "dane"],
  team: ["dane", "jordan", "rory", "dana", "cory", "theo", "helen", "max", "evangeline", "felix"],
  bizdevKeywords: ["vela", "tern", "novella"],
  linear: { triageTeam: "GRO" },
  routing: {
    labels: [
      { match: "^content$", owner: "Evangeline Strickland", why: "content goes to Evangeline" },
      { match: "^seo$", owner: "cory@acme.example", why: "SEO goes to Cory" },
      { match: "^analytics$", owner: "max@acme.example", why: "analysis and dashboards go to Max" },
      { match: "^partnerships$", owner: "Rory Lane", why: "partners go to Rory" },
      { match: "^(frontend|landing page|qa)$", owner: "jordan@acme.example", why: "landing pages, frontend and QA go to Jordan" },
    ],
    projects: [
      { match: "help center", owner: "dana@acme.example", why: "the help center goes to Dana" },
      { match: "video", owner: "Evangeline Strickland", why: "video goes to Evangeline" },
      { match: "lifecycle email", owner: "cory@acme.example", why: "lifecycle email goes to Cory" },
    ],
  },
};
