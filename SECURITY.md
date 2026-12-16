# Security

This app holds tokens for people's mail, chat and task tracker, so please
report problems privately: open a report under **Security → Report a
vulnerability** in this repository. Do not open a public issue for it.

Say what you did, what happened, and which version or commit you ran. Fixes go
to `main`; there are no older supported versions.

## What the app does to protect you

- Connection tokens are encrypted at rest (AES-256-GCM) with
  `TOKEN_ENCRYPTION_KEY`, and are never sent back to the browser.
- Every card, connection and preference belongs to one person, and every query
  for them is scoped to that person.
- Replies, forwards and ticket changes happen after that person approves them.
  Automatic clearing and grooming are off until someone switches them on.
- The dev login does not exist when `NODE_ENV` is `production`.

## What you have to do

- Keep `TOKEN_ENCRYPTION_KEY`, `AUTH_SECRET` and `CRON_SECRET` out of the repo.
- Set `OWNER_EMAIL` before you expose the app to the internet.
- Card text is sent to the AI provider you choose. Check that your company
  allows that before you connect work accounts.
