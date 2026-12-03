# Privacy and data-leak to-dos

Open items that could expose personal data or credentials. They were collected while testing live
connections (Siri, Gmail, Google Calendar) on 2026-12-02. Nothing here has been done yet.
No secret values are written in this file.

## 1. Do first

- [ ] **Change the password of the account that holds real data, or move that data off it.**
  Real Gmail and Google Calendar items were captured into the seeded demo account
  (`demo@omvrti.dev`). Its password, `password123`, is printed in the README and the seed script. While
  the ngrok tunnel is running, anyone with the public URL could log in as that account and read the
  feed. Either stop the tunnel, delete those items (see 3), or change the account's password.
- [x] **Stop the ngrok tunnel when you aren't demoing.** It makes the local API reachable from the
  internet at a fixed free-tier ngrok URL. Stopped on 2026-12-03. If you restart it for a demo, the
  item above applies again.

## 2. Credentials shared in chat (rotate or revoke)

These were pasted into an AI chat, so treat them as exposed.

- [ ] **ngrok authtoken:** reset it on the ngrok dashboard (Your Authtoken → reset), then run
  `ngrok config add-authtoken <new token>`.
- [ ] **Apple app-specific password** (the one starting `dsgq-`): delete it at appleid.apple.com →
  Sign-In and Security → App-Specific Passwords.

## 3. Google account access and captured data

- [ ] **Remove Omvrti's Google access** at myaccount.google.com/permissions → Omvrti → Delete all
  connections. The app is disconnected, but the permission grant still exists on Google's side.
- [ ] **Delete the Gmail app password** at myaccount.google.com/apppasswords if you no longer need
  Gmail capture.
- [ ] **Optional:** turn off Google sign-in for Omvrti. Clear `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET` in `.env`, or delete the OAuth client in Google Cloud Console.
- [ ] **Decide whether to delete the real captured items.** The local Postgres database still holds
  3 real Gmail messages (sender, subject, preview, raw details) and 1 real calendar event. Their
  debug-trace rows are kept too. Disconnecting doesn't remove them (see 4).

## 4. Product changes

- [ ] **Add "Disconnect and delete captured data".** Today, disconnecting deletes tokens and provider
  subscriptions but keeps the captured items and their trace rows. At minimum, document this in
  [DECISIONS_AND_LIMITATIONS.md](DECISIONS_AND_LIMITATIONS.md).
- [ ] **Limit what the debug trace keeps.** `ingestion_events` stores message summaries such as email
  subjects, with no retention limit. Add a retention period, or store ids only.
- [ ] **Filter what Gmail capture collects.** It captures every new inbox message, including the
  Promotions and Social tabs. Offer a Primary-only or sender allowlist option, so less personal data
  is collected.
- [ ] **Restrict the IMAP server a client can choose.** The Apple Mail connect request accepts an
  optional `host`/`port` from the client, and the server sends the user's password there. Allow only
  known mail servers (iCloud, Gmail) or a server-side list. This one was found during the session but
  not raised at the time.

## 5. Before sharing a deployment

- [ ] **Set real secrets.** The API warns at startup that `JWT_SECRET` is the dev default and that
  `ENCRYPTION_KEY` isn't set. With the dev key, stored provider tokens can be decrypted by anyone who
  has the database and the source code. Set long random values in `.env`. Changing `ENCRYPTION_KEY`
  makes existing connections unreadable, so users will need to reconnect.
- [ ] **Check the demo video before publishing it.** `docs/demo/omvrti-demo.mp4` shows the ngrok URL
  and a throwaway user's capture token. That user has since been deleted, so the token no longer
  works. This only matters if the repo or the video becomes public.
