# Connecting your tools

Everyone connects their own accounts on the **Connections** page. Secrets are
stored encrypted, and one person never sees another person's cards. Press
**Test** after saving: it makes one real call and says who you are connected as.

You can start with a single source. Linear is the quickest.

## Linear

Linear → Settings → Security & access → Personal API keys → create a key, and
paste it on the Connections page.

The app reads your notifications, the issues assigned to you, and, when you set
`linear.triageTeam`, that team's Triage queue. Use the team's **key** (`ENG`),
which survives a rename.

## Slack

1. Create the app from [slack-app-manifest.yaml](slack-app-manifest.yaml): the
   file's header has the steps.
2. Copy the **User OAuth Token** (`xoxp-…`) and paste it on the Connections page.

For a team, set up one-click connect instead: add
`https://<your address>/api/connections/slack/callback` as a redirect URL, and
set `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`. Slack accepts only https there.

A token without a scope the app needs shows a notice that names the scope. Your
member id is read from the token.

## Gmail and Google Calendar

1. Google Cloud Console → pick a project → enable the **Gmail API** and the
   **Google Calendar API**.
2. OAuth consent screen. With Google Workspace choose **Internal**. With a
   personal account choose External and add yourself as a test user; Google
   then ends the connection after 7 days, until the app is published.
3. Credentials → OAuth client ID → Web application. Redirect URIs:
   - `http://localhost:3000/api/connections/gmail/callback`
   - `https://<your address>/api/connections/gmail/callback`
4. Paste the client id and secret on the Connections page, save, and press
   **Connect Google account**. Or set `GOOGLE_OAUTH_CLIENT_ID` and
   `GOOGLE_OAUTH_CLIENT_SECRET` once for the whole team.

The app asks to read mail, send mail, mark it read, and read and answer calendar
invitations. The list is in
`apps/web/app/api/connections/gmail/authorize/route.ts`.

**Sign-in is a separate thing.** It uses `AUTH_GOOGLE_ID` and
`AUTH_GOOGLE_SECRET`, with `<your address>/api/auth/callback/google` as its
redirect URI. It can be the same OAuth client with one more redirect URI.

## AI

Choose Anthropic or OpenAI on the Connections page and paste that provider's
key. The default model for each task is in `config/src/models.config.ts`, and
each one can be changed on the page. Short briefs run on a small model; drafts
and decisions run on a stronger one. Dictation always uses OpenAI, so the
microphone needs an OpenAI key.

Without a key the app still works: cards are scored and sorted, they just have
no briefs, drafts or suggestions.

## Is it working?

Press **Sync** on the inbox: it says how many items each source gave. The same
pass runs on a schedule once you deploy (see "Deploy" in the
[README](../README.md)).
