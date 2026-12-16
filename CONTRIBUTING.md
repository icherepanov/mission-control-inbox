# Contributing

Issues and pull requests are welcome. For anything bigger than a fix, open an
issue first so we can agree on the shape.

1. Set the app up with the demo team: see "Try it" in the [README](README.md).
2. Read [AGENTS.md](AGENTS.md). It says where everything lives and which rules
   must not break. It is written for people and for coding agents.
3. Run `pnpm verify`, and the browser tests if you touched the interface:
   `pnpm dev` in one terminal, `cd apps/web && E2E_NO_SERVER=1 npx playwright test`
   in another.

Two rules that are easy to miss:

- **No real data.** Fixtures, tests and screenshots use the made-up Acme team
  (`config/src/demo.config.ts`) and invented addresses. Never paste a real
  message, name, ticket or id, even a shortened one.
- **Nothing company-specific in code.** A team name, a label, a person or a
  language belongs in `config/src/instance.config.ts`.
