# Demo video

▶ [omvrti-demo.mp4](omvrti-demo.mp4): a 2-minute narrated walkthrough (1280×720, about 4.5 MB).

It shows account sign-up, the Signal Hub, connecting signals, test events, the live Feed with filters,
search and raw payloads, the in-app Debug tab, and the server debug dashboard tracing one event.

## How it was made

[record-demo.mjs](record-demo.mjs) generates it end to end:
- drives the real app in headless Chrome, with a visible cursor and caption pills;
- narrates with the macOS voice "Samantha";
- assembles the result with ffmpeg.

It signs up a new throwaway user (`alex.rivera.<random>@omvrti.dev`), so no real account data appears
on screen. Re-run it after UI changes; usage is in the comment at the top of the script. The live
script for presenting in person is in [../DEMO.md](../DEMO.md).
