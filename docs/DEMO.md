# Omvrti: live demo

**Demo video:** ▶ [demo/omvrti-demo.mp4](demo/omvrti-demo.mp4) (2 min, narrated). It is generated
automatically by [demo/record-demo.mjs](demo/record-demo.mjs); see [demo/README.md](demo/README.md).
The script below is for presenting live, including a real Siri capture.

Target length: **6–7 minutes**. Everything below works in demo mode with no provider
credentials. Steps marked **(live)** need one real signal connected (Siri is the easiest; see § Prep).

---

## Prep (10 minutes before)

```bash
cd omvrti
npm run db:reset && npm run db:seed     # clean, predictable data (demo@omvrti.dev / password123)
npm run dev:api                          # terminal 1
npm run dev:mobile                       # terminal 2 → browser at http://localhost:8081
```
- Open tabs: the app (narrow window ~420px wide, so it looks like a phone), http://localhost:4000/debug,
  [DESIGN.md](DESIGN.md) on GitHub (diagrams render there), and a terminal.
- **(live) Siri:** start a tunnel (`ngrok http 4000` or `cloudflared tunnel --url http://localhost:4000`),
  set `PUBLIC_URL` in `.env`, restart the API, connect **Apple Siri** in the app, tap **Setup**, and build the
  iOS Shortcut from the instructions shown. Test it once.
- Fallback if the network fails: the curl from the Siri **Setup** panel triggers the same path from the terminal.

## Script

| Time | Show | Say |
|---|---|---|
| 0:00 | Title / README on GitHub | "Omvrti captures information from 8 work and personal signals in near real time into one database. Phase 1 is the mobile app plus a shared backend." |
| 0:30 | DESIGN.md → architecture diagram | "Headless, API-first monorepo. The app is a thin client. All logic is in one Fastify API, and contracts live in a shared TypeScript package, so a Teams tab or Glean action in Phase 2 reuses everything." |
| 1:15 | DESIGN.md → ER diagram | "Four tables. Connections hold AES-encrypted tokens. Every capture goes into one table: normalized searchable text plus the raw JSONB payload. A unique key on user, source and external id makes webhook retries harmless." |
| 2:00 | App: **Create account** (new email) | "Register, and log in again later from saved session data." |
| 2:20 | **Signal Hub** | "Four categories, eight signals, each with a live status badge." Connect **Slack** and **Google Calendar** (demo mode), then **Apple Siri** and show the capture token setup. |
| 3:15 | **Send test event** on Slack, Outlook, Calendar → **Feed** | "Events land within a few seconds. The feed polls every 4 seconds. Filter by category, search…" Tap an item: "…and here's the raw provider payload, exactly as stored." |
| 4:15 | **(live)** "Hey Siri, log note to Omvrti: follow up with Acme on pricing" | Watch it appear in the Feed. "That's a real voice note going through the real pipeline." |
| 4:45 | **/debug** dashboard | "Every step of every event is traced: received, queued, stored, or duplicate/rejected with the reason. Click a job id to follow one event end to end." |
| 5:15 | App **Debug** tab | "On the device too: which API it talks to, health, and every request with the id that matches the server logs." |
| 5:40 | Disconnect a signal | "Disconnecting removes tokens and provider subscriptions." |
| 6:00 | GitHub: CLAUDE.md, AI_DEVELOPMENT.md, a CI run | "Built AI-native with Claude Code. An AI code review found 10 issues, including an OAuth CSRF and a .gitignore problem that dropped core files. All applicable ones are fixed with regression tests. Every PR gets CI plus an AI review." |
| 6:30 | DECISIONS_AND_LIMITATIONS.md | "What's next: live provider credentials, a hosted deployment, and the Phase 2 Teams tab and Glean action on the same API." |

## Recording and adding the video

1. **Record:** macOS `Cmd + Shift + 5` → *Record Selected Portion* (or QuickTime → File → New Screen Recording).
   Turn the microphone on in *Options*. Record at your normal resolution.
2. **Compress** (GitHub rejects files over 100 MB; aim for under 50 MB):
   ```bash
   brew install ffmpeg   # once
   ffmpeg -i ~/Desktop/recording.mov -vcodec libx264 -crf 28 -preset slow -vf "scale=-2:1080" -acodec aac -b:a 96k omvrti-demo.mp4
   ```
3. **Add it**, one of:
   - **In the repo:** put it at `docs/demo/omvrti-demo.mp4`, commit and push. Link it here as `[Watch the demo](demo/omvrti-demo.mp4)`.
   - **Inline player on GitHub (recommended):** open any issue or PR comment box on GitHub, drag the
     .mp4 in, copy the generated `https://github.com/user-attachments/...` URL, and paste that URL on its
     own line in this file and in the README. GitHub renders it as a player, and the repo stays small.
   - **External:** upload to YouTube (unlisted) or Loom and link it here.
