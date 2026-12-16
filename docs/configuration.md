# Making it yours

Three layers, later ones win:

1. `config/src/company.config.ts`: the file to edit.
2. `COMPANY_CONFIG`: the same object as JSON in an env var. Use it when you
   deploy from a public fork and don't want names in the repo.
3. Single env vars: `OWNER_EMAIL`, `OWNER_NAME`, `OWNER_ROLE`, `COMPANY_NAME`,
   `LINEAR_TRIAGE_TEAM`.

Only `OWNER_EMAIL` is required. A filled-in example is
`config/src/demo.config.ts`.

| Field | What it changes |
|---|---|
| `owner` | who the AI writes for, and who always has the Workspace page |
| `teamNames` | one line for the AI prompts: who does what |
| `team` | teammates' first names: their mail is never cleared by itself and ranks higher |
| `vips` | people who always rank high |
| `bizdevKeywords` | partners and customers: mail from them, or with their name in the subject, is never cleared |
| `autoSenders`, `autoSubjects` | mail that is a routine notification |
| `securityKeywords` | words that keep a message in front of you |
| `routing.labels`, `routing.projects` | who takes which kind of ticket |
| `linear.triageTeam` | the team key whose Triage queue you route; empty switches it off |
| `linear.keepInTriageLabels` | labels grooming never moves |
| `language` | the language of the briefs |
| `freshHours`, `snoozeHour` | how long a card counts as fresh; when "tomorrow" starts |

Setting `autoSenders`, `autoSubjects` or `securityKeywords` replaces the default
list, so start from the one in `config/src/instance.config.ts`.

## Routing rules

```ts
routing: {
  labels: [
    { match: "^(bug|backend)$", owner: "jon@initech.example", why: "bugs and backend go to Jon" },
  ],
  projects: [
    { match: "redesign", owner: "Ana", why: "the redesign is Ana's" },
  ],
},
```

`match` is a regular expression, tested without regard to case. Labels are
tried before projects. `owner` is an email or the name Linear shows. The `why`
is the line on the card.

A rule never moves a ticket by itself. It fills in the plan, and you accept it
with `D` or refuse it with `X`.

## Teammates

People on the owner's email domain can sign in with Google (change it with
`ALLOWED_EMAIL_DOMAIN`). Anyone else needs an invitation from the **Workspace** page. An
owner on a public mailbox such as gmail.com opens the door to nobody but the
people they invite.

Each person has their own cards, connections, priorities and switches. Personal
preferences live on the **What matters to me** page.

## What can happen without you

Two things, and both are off until that person switches them on under
**Inbox auto-clear** in the avatar menu:

- **Auto-clear** marks routine Gmail and Linear notifications as read.
  Invoices, security mail, VIPs, teammates and partners are never cleared. The
  exceptions are calendar notices with nothing left to answer: "Accepted: …"
  replies, and invitations to a meeting that is over.
- **Grooming** moves Triage tickets that are not ready to Backlog, each at most
  once, and says why.
