# Mission Control

One inbox for Gmail, Slack and Linear. It reads everything that reached you,
writes a one-line brief for each item, and splits the list in two:

- **Needs you**: only you can answer or decide.
- **I'll handle**: the assistant already has a plan, such as "route to Jordan" or
  "clear, the build passed". One key accepts it.

You run it yourself, with your own keys and your own database. Nothing is sent
until you press the key.

![The inbox with a card open](docs/images/inbox.png)

## What it does

- **Briefs.** A line that says what is being asked, and the one or two facts
  that decide it. The full thread is below when you want it.
- **Plans with reasons.** Each suggestion says which rule it came from. Your yes
  and no are counted per rule, so you can see which rules are worth keeping.
- **Replies from the card.** Draft with AI, edit, send. Email and Slack.
- **Linear on the card.** Change owner, stage, priority or due date, and comment,
  without opening Linear.
- **Two-way.** Finish a card and its source is marked read. Read it in Slack or
  Gmail, and the card closes here.
- **Keyboard first.** The whole inbox runs from the left hand, on any keyboard
  layout. Press `?` for the list.
- **For a team.** Teammates sign in to the same installation and get their own
  private inbox.

## Try it

You need Node 24, pnpm and Postgres. This starts a demo with a made-up team, and
no accounts are connected.

```bash
git clone https://github.com/icherepanov/mission-control-inbox.git
cd mission-control-inbox
corepack enable && pnpm install

# any Postgres works; this is the quickest
docker run -d --name mission-control-db -p 5432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=mission_control_dev postgres:16

pnpm init:env      # writes the local env files with fresh secrets
pnpm db:migrate
pnpm db:seed       # one invented day at Acme
pnpm dev           # http://localhost:3000, then "Dev login"
```

Already have Postgres? Set `DATABASE_URL` in `apps/web/.env.local` and
`packages/db/.env`.

## Use it for real

1. In both env files, empty `INSTANCE_CONFIG` and set `OWNER_EMAIL` to your
   address. Restart.
2. Open **Connections**, add an AI key and at least one source:
   [docs/connections.md](docs/connections.md).
3. Tell it about your team, so it can suggest who takes what:
   [docs/configuration.md](docs/configuration.md).

## Deploy

It is a Next.js app with a Postgres database, and two routes that something has
to call on a schedule.

**On Vercel**

1. Import the repo with **Root Directory** `apps/web`, and attach a Postgres
   database (Neon, Supabase or any other).
2. Set `DATABASE_URL`, `AUTH_SECRET`, `TOKEN_ENCRYPTION_KEY`, `CRON_SECRET`,
   `OWNER_EMAIL`, `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`. Leave
   `INSTANCE_CONFIG` and `ALLOW_DEV_LOGIN` out.
3. Deploy. Migrations run inside the build, and `apps/web/vercel.json` declares
   the schedule: sync every 5 minutes, learning once a day. The 5-minute
   schedule needs a Pro plan; on Hobby, remove it and call the route yourself.

**Anywhere else**: `pnpm db:migrate && pnpm build`, then
`pnpm --filter @mission-control/web start`, and call the routes from cron:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://<your address>/api/cron/sync
```

To put one password in front of the whole site, set `SITE_PASSWORD` and
`SITE_GATE_TOKEN`.

## Privacy and cost

- Your data stays in your database. Tokens are encrypted with a key only you have.
- The text of each card goes to the AI provider you chose (Anthropic or OpenAI).
  Without an AI key nothing goes to either.
- Dictation (the microphone buttons) sends the recording to OpenAI, and needs an
  OpenAI key.
- The optional **Judge** in Connections adds a second provider (OpenRouter or
  TypeSafe). It is off until you switch it on.
- AI cost is one short call on a small model for each new or changed item, plus
  a call on a stronger model whenever you ask for a draft.

## How it is built

```
apps/web/             Next.js 15: the interface, API routes, sign-in, cron routes
packages/core/        contracts and the policy engine: scoring, plans, what is never cleared
packages/db/          schema, migrations, the sync and brief pipeline
packages/adapters/    gmail, slack, linear
packages/enrichment/  AI calls: briefs, routing, writing style
config/               your team, and which model does what
```

[AGENTS.md](AGENTS.md) is the map of the code and the rules behind it.
[CONTRIBUTING.md](CONTRIBUTING.md) says how to send a change.

## License

[MIT](LICENSE). Not affiliated with Google, Slack, Linear, Anthropic or OpenAI.
