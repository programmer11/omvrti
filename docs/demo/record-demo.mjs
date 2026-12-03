// Records a narrated Omvrti demo video, in the style of FixIT-Pro-demo.mp4:
// gradient title/end cards, the real app driven live with a visible cursor, caption pills, TTS voice.
// Usage (from an empty folder, not the repo):
//   npm init -y && PUPPETEER_SKIP_DOWNLOAD=1 npm i puppeteer-core@24 ffmpeg-static@5
//   cp <repo>/docs/demo/record-demo.mjs . && node record-demo.mjs
// Needs the API on :4000 and Expo web on :8081 running, plus macOS (narration uses the 'say' voice).
// Set CHROME=/path/to/Chrome if Chrome is not at the default location. Writes ./omvrti-demo.mp4.
import puppeteer from 'puppeteer-core';
import ffmpegPath from 'ffmpeg-static';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const OUT = path.resolve('out');
const APP = 'http://localhost:8081';
const API = 'http://localhost:4000';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const VOICE = 'Samantha';
const DSF = 1; // 1280x720 like the reference (DSF>1 + screenshot loop breaks RN-web presses in headless Chrome)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EMAIL = `alex.rivera.${Date.now().toString(36)}@omvrti.dev`;
const PASSWORD = 'demo-password-123';

// ---------- narration (one caption per beat) ----------
const BEATS = [
  { id: 'title', text: 'Omvrti captures information from eight work and personal signals, in near real time, into one database.' },
  { id: 'title2', text: 'This is the Phase 1 MVP: a mobile app and a shared backend, built AI-native with Claude Code.' },
  { id: 'register', text: 'You start by creating an account in the mobile app.' },
  { id: 'hub', text: 'The Signal Hub lists eight signals in four groups: messaging, email, voice, and calendar.' },
  { id: 'slack', text: 'Connecting a signal takes one tap. Without provider keys, it runs in demo mode with realistic sample data.' },
  { id: 'more', text: 'Each card shows a live status badge, the connected account, and when it last captured something.' },
  { id: 'mail', text: 'Apple Mail connects with an app-specific password, and works with iCloud or Gmail inboxes.' },
  { id: 'siri', text: 'For Siri, the app issues a private capture token. An iPhone Shortcut sends each dictated note to the API.' },
  { id: 'test', text: 'Send test event pushes a sample through the same pipeline a real webhook uses. A voice note arrives from the Shortcut too.' },
  { id: 'feed', text: 'The feed shows everything captured, newest first, and refreshes every few seconds.' },
  { id: 'filter', text: 'You can filter by category, or search across all the captured text.' },
  { id: 'raw', text: 'Tap any item to see the raw provider payload, exactly as it is stored in Postgres.' },
  { id: 'debugtab', text: 'The Debug tab shows which API the app talks to, its health, and every request, with an ID that matches the server logs.' },
  { id: 'dash', text: 'On the server, a debug dashboard traces every event: received, queued, stored, or rejected with the reason.' },
  { id: 'job', text: 'Clicking a job ID follows one event from start to finish. Webhook retries are caught by a unique key and stored only once.' },
  { id: 'disconnect', text: 'Disconnecting removes the stored tokens and any provider subscriptions.' },
  { id: 'end', text: 'Real Gmail, Google Calendar and Siri connections run through the same API. The code is on GitHub at programmer11 slash omvrti.' },
];

// ---------- stage page ----------
const STAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
body{margin:0;width:1280px;height:720px;overflow:hidden;font-family:-apple-system,"SF Pro Text","Helvetica Neue",Arial,sans-serif;
 background:linear-gradient(135deg,#eef2ff 0%,#f8fafc 55%,#ecfeff 100%);color:#0f172a}
#phone{position:absolute;left:150px;top:26px;width:410px;height:632px;border-radius:40px;background:#0f172a;padding:11px;
 box-shadow:0 30px 70px rgba(15,23,42,.28);transition:opacity .4s}
#phone iframe{width:388px;height:610px;border:0;border-radius:30px;background:#fff;display:block}
#side{position:absolute;left:640px;top:210px;width:540px;transition:opacity .35s}
#kicker{font-size:13px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#4f46e5}
#title{font-size:38px;font-weight:800;letter-spacing:-.02em;margin:10px 0 12px;line-height:1.1}
#desc{font-size:18px;line-height:1.5;color:#475569}
#browser{position:absolute;left:40px;top:22px;width:1200px;height:636px;border-radius:12px;background:#fff;overflow:hidden;
 box-shadow:0 30px 70px rgba(15,23,42,.25);opacity:0;pointer-events:none;transition:opacity .4s}
#browser.on{opacity:1;pointer-events:auto}
#bar{height:38px;background:#f1f5f9;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:8px;padding:0 14px}
.dot{width:11px;height:11px;border-radius:50%}
#url{margin-left:14px;flex:1;max-width:560px;height:24px;border-radius:6px;background:#fff;border:1px solid #e2e8f0;font-size:12.5px;color:#475569;display:flex;align-items:center;padding:0 10px}
#browser iframe{width:1200px;height:598px;border:0;display:block}
#card{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;
 background:linear-gradient(135deg,#3730a3 0%,#2563eb 55%,#0891b2 100%);transition:opacity .6s;z-index:5}
#card.off{opacity:0;pointer-events:none}
#logo{width:84px;height:84px;border-radius:20px;background:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 30px rgba(0,0,0,.2)}
#card h1{font-size:56px;margin:22px 0 6px;letter-spacing:-.02em}
#card .sub{font-size:22px;opacity:.95}
#card .small{font-size:15px;opacity:.8;margin-top:14px}
#cap{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);max-width:960px;background:rgba(17,24,39,.9);color:#fff;
 font-size:17px;font-weight:600;line-height:1.4;padding:10px 20px;border-radius:10px;text-align:center;z-index:10;transition:opacity .2s}
#cap:empty{opacity:0}
#cursor{position:absolute;left:900px;top:600px;width:24px;height:24px;z-index:20;transition:left .75s cubic-bezier(.45,.05,.25,1),top .75s cubic-bezier(.45,.05,.25,1);pointer-events:none}
#ripple{position:absolute;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:rgba(79,70,229,.35);z-index:19;transform:scale(0);opacity:0;pointer-events:none}
#ripple.go{animation:rip .45s ease-out}
@keyframes rip{0%{transform:scale(.2);opacity:1}100%{transform:scale(1.6);opacity:0}}
</style></head><body>
<div id="phone"><iframe id="app" src="about:blank"></iframe></div>
<div id="side"><div id="kicker"></div><div id="title"></div><div id="desc"></div></div>
<div id="browser"><div id="bar"><span class="dot" style="background:#f87171"></span><span class="dot" style="background:#fbbf24"></span><span class="dot" style="background:#34d399"></span><div id="url">localhost:4000/debug</div></div><iframe id="dbg" src="about:blank"></iframe></div>
<div id="card"><div id="logo"><svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="2.4" fill="#2563eb"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2"/></svg></div>
<h1 id="ch1">Omvrti</h1><div class="sub" id="csub">Every work signal, captured in one place</div><div class="small" id="csmall">Phase 1 MVP · Expo app + Fastify API + PostgreSQL</div></div>
<div id="cap"></div>
<svg id="cursor" viewBox="0 0 24 24"><path d="M4 2.5l15 9.2-6.6 1.4 3.9 7.3-2.6 1.4-3.9-7.3L5 19.6z" fill="#111827" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>
<div id="ripple"></div>
</body></html>`;

// ---------- helpers ----------
function audioDuration(file) {
  try { execFileSync(ffmpegPath, ['-hide_banner', '-i', file], { stdio: 'pipe' }); } catch (e) {
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(String(e.stderr));
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  }
  throw new Error('no duration for ' + file);
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'frames'), { recursive: true });

  // 1. narration audio
  for (const [i, b] of BEATS.entries()) {
    b.audio = path.join(OUT, `a${String(i).padStart(2, '0')}.aiff`);
    execFileSync('say', ['-v', VOICE, '-r', '178', '-o', b.audio, b.text]);
    b.dur = audioDuration(b.audio);
  }
  console.log('narration:', BEATS.reduce((s, b) => s + b.dur, 0).toFixed(1), 's');

  // 2. browser + stage
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--hide-scrollbars', '--mute-audio', '--disable-features=Translate'],
    userDataDir: path.join(OUT, 'profile'),
    defaultViewport: { width: 1280, height: 720, deviceScaleFactor: DSF },
  });
  // Serve the stage from localhost: Chrome blocks an about:blank page from framing localhost apps.
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(STAGE); }).listen(4321);
  const page = await browser.newPage();
  await page.goto('http://localhost:4321/', { waitUntil: 'load' });
  await page.evaluate((u) => { document.getElementById('app').src = u; }, APP);
  await sleep(4000);
  const app = () => page.frames().find((f) => f.url().startsWith(APP));
  const dbg = () => page.frames().find((f) => f.url().startsWith(API));

  const stage = (fn, ...a) => page.evaluate(fn, ...a);
  const caption = (t) => stage((t) => { document.getElementById('cap').textContent = t; }, t);
  const side = (k, t, d) => stage((k, t, d) => {
    const s = document.getElementById('side'); s.style.opacity = 0;
    setTimeout(() => { kicker.textContent = k; title.textContent = t; desc.textContent = d; s.style.opacity = 1; }, 350);
  }, k, t, d);
  const card = (on, h1, sub, small) => stage((on, h1, sub, small) => {
    const c = document.getElementById('card');
    if (h1) { ch1.textContent = h1; csub.textContent = sub; csmall.textContent = small; }
    c.classList.toggle('off', !on);
  }, on, h1, sub, small);
  const moveTo = async (x, y) => { await stage((x, y) => { cursor.style.left = x + 'px'; cursor.style.top = y + 'px'; }, x, y); await sleep(800); };
  const ripple = (x, y) => stage((x, y) => { const r = document.getElementById('ripple'); r.style.left = x + 'px'; r.style.top = y + 'px'; r.classList.remove('go'); void r.offsetWidth; r.classList.add('go'); }, x, y);

  async function find(sel, { index = 0, last = false, frame = app(), timeout = 8000 } = {}) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const els = await frame.$$(sel);
      const visible = [];
      for (const e of els) if (await e.boundingBox()) visible.push(e);
      const el = last ? visible[visible.length - 1] : visible[index];
      if (el) return el;
      await sleep(200);
    }
    throw new Error('not found: ' + sel);
  }
  const text = (t) => `::-p-text(${t})`;
  async function reveal(el) {
    await el.evaluate((n) => n.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await sleep(700);
  }
  async function click(el, { scroll = true } = {}) {
    if (scroll) await reveal(el);
    const b = await el.boundingBox();
    const x = b.x + Math.min(b.width / 2, 60), y = b.y + b.height / 2;
    await moveTo(x, y);
    await ripple(x, y);
    await page.mouse.click(x, y);
    await sleep(350);
  }
  async function typeInto(el, value) {
    await click(el, { scroll: false });
    await el.type(value, { delay: 45 });
  }
  async function scrollApp(dy) {
    await app().evaluate((dy) => {
      const sc = [...document.querySelectorAll('div')].filter((d) => d.scrollHeight > d.clientHeight + 20 && /(auto|scroll)/.test(getComputedStyle(d).overflowY));
      sc.sort((a, b) => b.clientHeight - a.clientHeight);
      sc[0]?.scrollBy({ top: dy, behavior: 'smooth' });
    }, dy);
    await sleep(900);
  }

  const toTrace = (smooth) => dbg()?.evaluate((smooth) => {
    const h = [...document.querySelectorAll('h2')].find((e) => e.textContent.startsWith('Ingestion trace'));
    if (!h) return;
    document.body.style.paddingBottom = '700px'; // short filtered traces still scroll to the top
    const dy = h.getBoundingClientRect().top - 8;
    if (Math.abs(dy) > 4) window.scrollBy({ top: dy, behavior: smooth ? 'smooth' : 'instant' });
  }, smooth).catch(() => {});
  let pin = null;
  const pinTrace = (on) => { clearInterval(pin); if (on) pin = setInterval(() => toTrace(false), 250); };

  // 3. frame capture loop
  const frames = [];
  let recording = true;
  const T0 = Date.now();
  const loop = (async () => {
    while (recording) {
      const t = Date.now() - T0;
      const buf = await page.screenshot({ type: 'jpeg', quality: 85, captureBeyondViewport: false, optimizeForSpeed: true });
      const f = path.join(OUT, 'frames', `${String(frames.length).padStart(5, '0')}.jpg`);
      fs.writeFileSync(f, buf);
      frames.push({ f, t });
    }
  })();

  const B = Object.fromEntries(BEATS.map((b) => [b.id, b]));
  async function beat(id, action) {
    const b = B[id];
    b.start = (Date.now() - T0) / 1000;
    await caption(b.text);
    const minEnd = Date.now() + b.dur * 1000 + 450;
    if (action) await action();
    const rem = minEnd - Date.now();
    if (rem > 0) await sleep(rem);
  }

  // 4. the demo
  await beat('title');
  await beat('title2', async () => { await sleep(1500); });

  await beat('register', async () => {
    await card(false);
    await side('Step 1 · Account', 'Create an account', 'Email and password sign-up. Passwords are bcrypt-hashed and sessions use signed JWTs.');
    await sleep(500);
    const tab = await find(text('Create account'), { index: 0 });
    await click(tab, { scroll: false });
    const inputs = async () => (await app().$$('input'));
    for (let i = 0; i < 10 && (await inputs()).length < 3; i++) {
      if (i === 2) {
        const bb = await tab.boundingBox();
        console.log('top elementFromPoint:', await page.evaluate((x, y) => { const e = document.elementFromPoint(x, y); return e && (e.id || e.tagName); }, bb.x + 20, bb.y + 8));
        console.log('in-frame elementFromPoint:', await app().evaluate(() => { const e = document.elementFromPoint(250, 180); return e && e.outerHTML.slice(0, 120); }));
        console.log('tab text visible:', await tab.evaluate((n) => n.isConnected), 'inputs:', (await inputs()).length);
        await tab.click();
      }
      await sleep(300);
    }
    if ((await inputs()).length < 3) throw new Error('register form did not open');
    let ins = await inputs();
    await typeInto(ins[0], 'Alex Rivera');
    ins = await inputs(); await typeInto(ins[1], EMAIL);
    ins = await inputs(); await typeInto(ins[2], PASSWORD);
  });

  await beat('hub', async () => {
    await click(await find('[data-testid="submit"]'), { scroll: false });
    await side('Step 2 · Signal Hub', '8 signals, 4 categories', 'Messaging · Email · Voice · Calendar. Each card shows its live connection status.');
    await sleep(1800);
    await scrollApp(700); await sleep(500); await scrollApp(700); await sleep(400); await scrollApp(-2000);
  });

  await beat('slack', async () => {
    await click(await find('[data-testid="connect-slack"]'));
  });
  await beat('more', async () => {
    await click(await find('[data-testid="connect-teams_msg"]'));
    await sleep(600);
    await click(await find('[data-testid="connect-outlook_mail"]'));
  });
  await beat('mail', async () => {
    await click(await find('[data-testid="connect-apple_mail"]'));
    await sleep(500);
    const ins = await app().$$('input');
    await typeInto(ins[ins.length - 2], 'alex@icloud.com');
    await sleep(300);
    await click(await find(text('Use demo mode')));
  });
  await beat('siri', async () => {
    await click(await find('[data-testid="connect-siri"]'));
    await sleep(1200);
    await reveal(await find(text('Hide')));
  });

  // Simulate the iPhone Shortcut sending a dictated note (same request a real Shortcut makes).
  const login = await (await fetch(`${API}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) })).json();
  const userId = JSON.parse(Buffer.from(login.token.split('.')[1], 'base64url').toString()).sub;
  const cap = await (await fetch(`${API}/v1/connections/siri/capture-token`, { headers: { authorization: `Bearer ${login.token}` } })).json();

  await beat('test', async () => {
    await click(await find(text('Hide')));
    await sleep(300);
    await click(await find(text('Send test event'), { index: 0 }));
    await sleep(500);
    await click(await find(text('Send test event'), { index: 2 }));
    await fetch(cap.endpoint.replace(/^https?:\/\/[^/]+/, API), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Follow up with Acme on pricing before Friday', token: cap.captureToken }) });
  });

  await beat('feed', async () => {
    await click(await find('[data-testid="tab-feed"]'), { scroll: false });
    await side('Step 3 · Feed', 'One feed for every signal', 'Newest first, with category filters, full-text search, and the raw payload for every item.');
    await sleep(2500);
  });
  await beat('filter', async () => {
    await click(await find(text('Email'), { index: 0 }), { scroll: false });
    await sleep(1500);
    await click(await find(text('All'), { index: 0 }), { scroll: false });
    await sleep(600);
    await typeInto(await find('input'), 'Acme');
    await sleep(1800);
  });
  await beat('raw', async () => {
    const search = await find('input');
    await search.click({ clickCount: 3 }); await page.keyboard.press('Backspace');
    await sleep(1200);
    await click(await find(text('Voice note'), { index: 0 }), { scroll: false });
    await sleep(800);
    await scrollApp(260);
  });

  await beat('debugtab', async () => {
    await click(await find('[data-testid="tab-debug"]'), { scroll: false });
    await side('Built to debug', 'Every request has an ID', 'The same request ID appears in the app, in the API response, and in the server logs.');
    await sleep(800);
    await click(await find(text('Check health')));
    await sleep(800);
    await scrollApp(400);
  });

  await beat('dash', async () => {
    await stage((u) => { dbg.src = u; url.textContent = 'localhost:4000/debug?userId=…'; }, `${API}/debug?userId=${userId}`);
    await sleep(1200);
    await stage(() => { browser.classList.add('on'); phone.style.opacity = 0; side.style.opacity = 0; });
    await sleep(2200);
    await toTrace(true);
    await sleep(900);
    pinTrace(true);
  });
  await beat('job', async () => {
    const link = await find('a[href*="jobId="]', { frame: dbg() });
    pinTrace(false);
    await click(link, { scroll: false });
    await sleep(700);
    pinTrace(true);
    await stage(() => { url.textContent = 'localhost:4000/debug?jobId=…'; });
    await sleep(2500);
  });

  await beat('disconnect', async () => {
    pinTrace(false);
    await stage(() => { browser.classList.remove('on'); phone.style.opacity = 1; side.style.opacity = 1; });
    await side('Privacy', 'Disconnect any time', 'Tokens are encrypted at rest with AES-256-GCM and deleted on disconnect.');
    await click(await find('[data-testid="tab-hub"]'), { scroll: false });
    await sleep(1200);
    await click(await find(text('Disconnect'), { index: 0 }));
    await sleep(1200);
  });

  await beat('end', async () => {
    await card(true, 'Omvrti', 'github.com/programmer11/omvrti', 'Expo · React Native Web · Fastify · PostgreSQL · built with Claude Code');
    await moveTo(1300, 760);
    await sleep(800);
  });
  await sleep(1200);

  recording = false;
  await loop;
  const total = (Date.now() - T0) / 1000;
  await browser.close();
  server.close();
  console.log(`captured ${frames.length} frames over ${total.toFixed(1)}s (${(frames.length / total).toFixed(1)} fps)`);

  // 5. assemble video (variable frame timing → 30fps CFR) + narration track
  const lines = ['ffconcat version 1.0'];
  frames.forEach((fr, i) => {
    const next = frames[i + 1]?.t ?? fr.t + 100;
    lines.push(`file '${fr.f}'`, `duration ${((next - fr.t) / 1000).toFixed(3)}`);
  });
  lines.push(`file '${frames[frames.length - 1].f}'`);
  fs.writeFileSync(path.join(OUT, 'frames.ffconcat'), lines.join('\n'));

  const inputs = BEATS.flatMap((b) => ['-i', b.audio]);
  const delays = BEATS.map((b, i) => `[${i + 1}:a]adelay=${Math.round(b.start * 1000)}:all=1[d${i}]`).join(';');
  const mix = `${delays};${BEATS.map((_, i) => `[d${i}]`).join('')}amix=inputs=${BEATS.length}:normalize=0,apad[aout]`;
  const outFile = path.resolve('omvrti-demo.mp4');
  execFileSync(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'concat', '-safe', '0', '-i', path.join(OUT, 'frames.ffconcat'),
    ...inputs,
    '-filter_complex', mix,
    '-map', '0:v', '-map', '[aout]',
    '-vf', 'fps=30,scale=1280:720:flags=lanczos,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-movflags', '+faststart',
    '-c:a', 'aac', '-b:a', '96k', '-ar', '44100', '-ac', '1',
    '-t', total.toFixed(2),
    outFile,
  ], { stdio: 'inherit' });
  console.log('wrote', outFile);
}

main().catch((e) => { console.error(e); process.exit(1); });
