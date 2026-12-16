# AGENTS.md: working on Mission Control

Read this before changing anything, whether you are a person or a coding agent.
It is the map, the commands, and the rules that keep people's data and accounts
safe. [README.md](README.md) is the short version for users.

## What the app is

An assistant inbox for one person at a time; a team can share an installation.
It sweeps Gmail, Slack and Linear, briefs every item with AI, and shows
one list: **Needs you** (only the person can answer or decide) and **I'll
handle** (the assistant has a plan; one key carries it out). Every yes and no is
recorded per rule and shown on the Assistant page. A plan runs only on the
person's key. Writes to a source (mark read, route a ticket, an invoice or
invite reply) happen after the person approves, or through a narrow automatic
path that they switched on and that the never-clear floor guards (see
Invariants).

## Map: where to change what

| You want to change | Look here |
|---|---|
| The inbox screen: selection, decisions, keys | `apps/web/components/Stage.tsx`, its hooks in `components/stage/use-*.ts` (decisions, feedback, keys, full content) |
| Header, footer, keys sheet, Closed today | `apps/web/components/stage/` |
| The list rows, the plan line in the action row, reasons for No | `apps/web/components/Inbox.tsx` (rendered by `Card.tsx` through its `plan` prop) |
| Which features get used (counts, owner only) | `apps/web/app/api/admin/usage/route.ts` |
| The open card (brief, thread, media, actions) | `apps/web/components/Card.tsx`, `components/card/` (`CardFlow`, `Chat`, `Timeline`, helpers, lazy panels), `card-media.tsx` |
| A Linear task on the card: properties, the whole activity newest first, description | `apps/web/components/IssueBody.tsx`, `linearMd` in `apps/web/lib/textui.ts`, `fetchIssueDetailRaw` in `packages/adapters/linear/src/reads.ts` |
| Loading and refreshing the feed in the browser | `apps/web/hooks/use-feed.ts` |
| What the list shows (sections, order, filters) | `apps/web/lib/inbox-view.ts` (pure, tested) |
| What is new for the person: the row's dot, the tab title's count, notifications (S), Q | `apps/web/lib/attention.ts` (pure, tested), `apps/web/hooks/use-attention.ts`; the seen map is `markSeen` in `packages/db/src/connections.ts`, written by `apps/web/app/api/seen/route.ts`, read in `apps/web/lib/feed.ts` |
| The feed payload (`/api/feed`) | `apps/web/lib/feed.ts`, `apps/web/lib/cards.ts` |
| Scoring, bands, the never-clear floor | `packages/core/src/policy/score.ts` is the entry; the code is in `scoring.ts`, `never-clear.ts`, `invoice.ts`, `gmail-clear.ts`, `auto-read-words.ts`, `sender.ts`, `freshness.ts`, `feed-order.ts` |
| Proposals, rules, agreement | `packages/core/src/policy/propose.ts` |
| Carrying a proposal out; learning from what the person did themselves | `apps/web/lib/assist.ts`, `learnFromSelf` in `packages/core/src/policy/propose.ts` |
| What the assistant did by itself; who closed a card | `packages/db/src/activity.ts`, `apps/web/app/assistant/did-for-you.tsx`, `apps/web/lib/activity-text.ts` |
| Corrections ("Not right?") and where they go | `apps/web/app/api/assist/feedback/route.ts`, `saveCorrection` in `packages/db/src/learning.ts` |
| One sync pass (sweep, judge, enrich, auto-clear) | `apps/web/lib/services.ts` (`runSyncPass`), `apps/web/lib/autoresolve.ts`; the stored side in `packages/db/src/` (`sweep.ts`, `reconcile.ts`, `inbox-drain.ts`, `enrich-pass.ts`, `judge-pass.ts`, entry `pipeline.ts`) |
| Sweeping a source | `packages/adapters/<source>/src/source.ts` is the entry. Linear: `sweep.ts`, `notification-rules.ts`, `cards.ts`. Slack: `sweep.ts` is the order of the steps, `sweep/` holds one file per lane (mentions, threads, DMs, enrich, read-cursor reconcile) |
| Writing to Linear (update, cancel, comment) | `packages/adapters/linear/src/write-back.ts` |
| Sending email / Slack | `packages/adapters/gmail/src/send.ts`, `packages/adapters/slack/src/send.ts` |
| AI prompts: briefs, routing, style | `packages/enrichment/src/` (`prompts.ts`, `routing.ts`, `learning.ts`) |
| Which model runs which task | `config/src/models.config.ts` |
| Whose inbox this is: owner, team, routing rules, word lists | `config/src/company.config.ts` (edit), `config/src/instance.config.ts` (fields, defaults, env layers), `config/src/demo.config.ts` (the Acme example) |
| Who may sign in | `apps/web/auth.ts`, `apps/web/auth.config.ts`, `allowedEmailDomain` in `config/src/instance.config.ts`, invitations in `packages/db/src/workspaces.ts` |
| Database schema, migrations, queries | `packages/db/src/schema.ts`, `packages/db/migrations/`, `packages/db/src/*.ts` |
| Crons | `apps/web/vercel.json` → `apps/web/app/api/cron/{sync,learn}` |
| Look and feel | `apps/web/app/globals.css` (read its header first) |
| Settings pages | `apps/web/app/{assistant,tuning,connections,admin,onboarding}` |

## Commands

```bash
pnpm init:env                              # local env files with fresh secrets
pnpm dev                                   # http://localhost:3000, "Dev login"
pnpm verify                                # typecheck, lint, unit tests, next build
cd apps/web && E2E_NO_SERVER=1 npx playwright test   # browser tests; needs pnpm dev
pnpm db:generate && pnpm db:migrate        # after a schema change (see below)
```

- `pnpm verify` runs `next build`, which breaks a running `pnpm dev`. Start it
  again before the browser tests, or they fail as if the app were broken.
- Unit tests live next to each package (`packages/*/test`, `apps/web/test`);
  browser tests in `apps/web/e2e` run one worker, on the seeded demo team
  (`INSTANCE_CONFIG=demo`).

## Safety: real data, real accounts

A local database and env file may hold somebody's real cards and tokens, so a
local write can reach a real Slack, Gmail or Linear.

- **Browser tests fail closed.** `passGate` (in `apps/web/e2e/helpers.ts`)
  refuses every `/api` write a spec did not stub, and stubs `/api/sync`.
  A new spec that writes must stub that route itself. Never loosen the guard.
- **Database tests** run on `mission_control_test`, created and migrated by
  `packages/db/test/global-setup.ts`. They refuse any database whose name lacks
  "test".
- **Never call a write route or run a sync against real sources** to check
  something. Use stubs, unit tests or logs.
- **Nothing outbound is automatic.** Replies, forwards and Linear comments go
  out only after the person approves the exact text on screen.
- **No real data in the repo.** Fixtures, tests and screenshots use the made-up
  Acme team and `.example` domains.

## Invariants

- **Automatic writes are opt-in.** `resolveAutoClear` and `triageGroomEnabled`
  (core `policy/prefs.ts`) answer "off" for everyone, the owner included, until
  that person switches them on.
- **The never-clear floor** (`gmailClearVeto` in core `policy/never-clear.ts`)
  outranks every automatic clear: security mail, invoices, VIPs, teammates and
  partners stay with the person. Two calendar notices pass before it: "Accepted:
  …" replies, and an invitation whose meeting is over. Never weaken the floor or
  `invoiceDecision`.
- **Nothing in the app marks a Linear issue Done.** `updateIssueFields` refuses
  a Done or Canceled stage, and pickers list open stages only.
- **Nothing company-specific in code.** A team, a label, a person or a
  domain comes from the config, and so does the language of the briefs.
- **The brief is the line and the facts.** `digest.line` is the card's headline,
  `digest.facts` is what decides it: a fact must say what the line does not and
  change the person's move. Usually 0-1; at most 2 for a message and 4 for a
  Linear task ("Decided <date>, <who>:", "Open:", "You:"). What is asked of the
  person is never cut. A change to the brief rules bumps `DIGEST_V`, and every
  open card with an older `digest.v` is briefed once more. The validator always
  writes `facts`, so that backfill cannot loop. The person's corrections ride
  into every brief prompt (`MemorySnapshot.corrections`).
- **Text a person reads keeps its shape.** Messages and snippets go through
  `readableText` (core) at the display boundary: markup, escapes, Slack tags and
  emoji codes gone, line breaks and code kept. `stripMd` is one line, for prompts
  and logs only. Linear markdown renders with `linearMd`.
- **Linear lists connections newest first.** `first: N` is the newest N,
  `last: N` the oldest N. Every swept issue gets its newest `SWEEP_COMMENTS`
  comments in batched queries of 50 issues, quiet or not: an issue that lost its
  thread for one pass would change its content hash and be briefed again.
- **Newest first wherever a conversation is listed.** Build rows oldest first
  (files are claimed by the first message that shared them) and reverse only for
  display.
- **What the person did themselves is the answer.** A plan card they opened in
  its source sends `self` on D: nothing is written, and the lesson is read off
  the ticket (`learnFromSelf`). A plain D on a Linear plan whose ticket changed
  since the card saw it never writes over the change (`issueDrifted`). A card the
  sync closes because of their own activity in the source is recorded the same
  way (`learnFromExternalCloses`). A read mark alone teaches nothing.
- **One proposal input**: the feed and the executor both build it with
  `proposalInputFor` (core). Build it anywhere else and the plan on screen stops
  being the plan that runs.
- **Local card changes go through `mutate`** (or `patchCard`/`patchCards`) in
  `apps/web/hooks/use-feed.ts`. It marks feed reads in flight as stale; a direct
  `setData` lets a slow read bring back a card the person just closed.
- **Done cards stay in the feed for 6 hours** (`DONE_GRACE_MS`, Closed today).
  Count open cards by `state === "open"`, never by presence in the feed.
- **A new `SyncPassResult` field** must also be added to the log line in
  `apps/web/app/api/cron/sync/route.ts`, or nobody can see it in production.
- **Changing a derived card field** (a link, a title format) needs a
  `LINK_CURSOR_V` bump in the gmail or slack source, so stored rows are re-read.
- **Slack**: one card per channel window or thread root, never per message.
  A thread card closes by the thread's own read cursor, never the channel's.
- **Linear**: the inbox walk must leave no notification `stranded` (0 in the
  cron log). The triage team is `linear.triageTeam`, a team key, matched by
  `triageTeamFilter` and `isTriageTeam`, and never replaced by another team: an
  empty lane would close triage cards. The lane shows every ticket in Triage,
  whoever it is assigned to. Profile URLs come from the API, never built from a
  name. A comment whose text names the person by handle ("@alex") is a mention
  even when Linear files it as a plain comment (`namesHandle`). Grooming moves a
  ticket at most once.
- **A wrapper passes every optional method on.** `createLinearSource` builds its
  client lazily behind a wrapper; a method it forgets is a feature that silently
  never runs (`packages/adapters/linear/test/source-surface.test.ts`).
- **Source writes go at most four at a time** (`apps/web/lib/drain.ts`).
- **Who the cron sweeps** (`apps/web/lib/inactive.ts`): the owner always; anyone
  else only while they opened the app in the last 14 days.
- **An ask comes from a person**: automated mail, promos and cold pitches carry
  no `ask`, and `u` alone says how much they matter.
- **Keys**: every function has a key on the left hand, read through
  `logicalKey()` so that it works on any keyboard layout; system chords and key
  repeats are ignored. Show each key once in the interface. Every key is on the
  keys sheet (`apps/web/components/stage/KeysSheet.tsx`).
- **No times or dates in server-rendered markup.** The server runs in UTC and the
  browser in the person's zone; a text mismatch makes React render the whole page
  again and drop the theme. Render them after mount.
- **The dynamic imports in `runSyncPass`** are deliberate: static ones pull the
  AI SDK into every route bundle.

## Conventions

- **Browser → API**: `api()` from `apps/web/lib/api-client.ts`. It throws
  `ApiError` carrying the route's own sentence, so it can go straight into a
  toast.
- **Route handlers**: wrap in `withSession` (`apps/web/lib/session.ts`); a thrown
  `Response` becomes the reply. Errors a person reads are one plain sentence
  (`{ error }`), never a raw provider message (`serverError`).
- **Toasts**: one per screen; components get `onToast` from their parent.
- **Interface text**: plain and short. Say what happened and what to do.
- **Comments**: say why. Keep them true when you change the code next to them.

## Changing the schema

Edit `packages/db/src/schema.ts`, run `pnpm db:generate`, and commit the SQL and
the journal together. On Vercel migrations run inside the build
(`apps/web/vercel.json`); a failing migration fails the deploy and the previous
version keeps serving. Prefer `app_settings` (key and jsonb) or a derived value
over a new column when you can.

## Styles

`apps/web/app/globals.css` declares each selector and property once per @media
context (a test enforces it), so the declaration grep finds is the one in effect.
Colors are tokens per theme at the top; secondary text is chosen to pass WCAG AA
on every background. The phone layout is the mobile layer (up to 860px,
master-detail): check a change at 390px too.

## Shipping

1. `pnpm verify`, restart `pnpm dev`, run the browser tests.
2. If people will notice the change, add an entry on top of `CHANGELOG.md` and
   set the same version in `apps/web/lib/version.ts` (a test checks).
3. After a deploy, the next `/api/cron/sync` log line shows one entry per person
   with every source `ok`.

## Words

- **Card**: one item on screen (a Slack window or thread, an email thread, a
  Linear issue or notification). **Brief/digest**: the AI summary of it.
- **Proposal**: the assistant's plan for a card (bucket, action, rule, why).
- **Facts**: the few short lines under a card's line that decide it.
- **Correction**: something the person said the assistant got wrong; applied by
  every later brief.
- **Needs you / I'll handle**: the two sections (bucket `me` / `approve`).
- **Done / Closed today**: closed here (synced back to the source).
  **Later/Wait**: parked until a time. **No**: the plan is wrong, with a reason.
- **Auto-clear**: the sync's own clearing of noise (Gmail, Linear), opt-in per
  person. **Judge**: an optional classification model that can raise a card's
  urgency before its brief exists.
- **Triage**: the configured team's Linear triage queue. **Groom**: the automatic
  move of tickets that are not ready to Backlog during sync, opt-in.
