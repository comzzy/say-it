# Say It — Say It Before You Go In

**Rehearse your hardest clinic questions out loud, until your breath is steady, before you walk into the room.**

Built for the **DEV x Presage SmartSpectra SDK Challenge: Round Two**.

**Live demo (no install, no API key, no camera):** **https://say-it.vercel.app**

---

## Why Say It exists

I built Say It because I have lost friends and people I love.

I can't say for certain what would have changed in any one case, and I don't want to pretend I can. But I have watched people I care about walk into hospitals and clinics and simply trust whatever they were handed. They took the prescription. They accepted the explanation. They didn't feel able to push back, to ask why that particular medication was chosen, to ask which side effects mean "stop and come back," or to ask for a second opinion. They nodded, said thank you, and went home with the questions still in their heads.

This isn't about blaming doctors or nurses. Most of them are doing their best in short appointments. It's about the rest of us. In that room it is easy to feel rushed, or shy, or afraid of sounding difficult, and the question you meant to ask never comes out.

The hard part is rarely knowing *what* to ask. It's saying it out loud, calmly, to someone who seems busy. **Say It** is a private place to practise that beforehand. You choose the questions you're afraid you'll swallow, settle your breathing, and rehearse saying them out loud until each one is stamped **Voiced ✓**. Then you print a **Visit Card** with your questions and blank lines for the answers, and take it in with you.

Say It does **not** diagnose, prescribe, or replace medical care. It only helps ordinary people rehearse their own hard questions out loud until their breath is steady, so they don't freeze in the exam room.

---

## App preview

| Desktop | Mobile |
| --- | --- |
| ![Say It Home page on desktop, with the logo, five-page menu, breathing wave and rehearsal timeline](docs/preview-desktop.png) | ![Say It Home page on mobile, with the logo and bottom navigation](docs/preview-mobile.png) |

The hosted demo runs entirely in the browser. Electron desktop and the local phone web bridge use the same interface, with live webcam sensing added.

---

## Pages and interface

Every menu item is a real page with its own URL, and each one opens immediately on tap or click. Consent is only asked for when you start the live camera.

| Page | Route | What you can do there |
| --- | --- | --- |
| **Home** | `/` | The opening screen: the live breathing wave, the custom illustrations, the **One rehearsal · start to finish** timeline, and the three-step "How it works" strip. |
| **Prepare** | `/prepare` | Choose from the 16 patient-advocacy questions or write your own, and mark the hardest ones. |
| **Rehearse** | `/rehearse` | Settle your breath, say the question out loud, and earn **VOICED ✓**. **1-Click Judge Replay** runs here with no camera or key. |
| **Signal Check** | `/signal-check` | See the raw SmartSpectra signals (breathing waveform, confidence, pulse, talking, blinking), live or from the replay trace. |
| **Visit Card** | `/visit-card` | Your practised questions with blank lines for the answers, ready to print, save as PDF, or copy as text. |

- **Custom logo.** A flat-ink speech bubble with a calm breathing wave inside (`src/components/SayItLogo.tsx`), used in the header, the browser favicon, the footer, and the printable Visit Card.
- **One rehearsal · start to finish.** An animated timeline on Home with a moving playhead, a live status pill, and a **Replay ↺** button, stepping through **01 Settle your breath** → **02 Say it out loud** *(breathing scoring paused)* → **03 VOICED ✓**.
- **Navigation.** A top menu on desktop and a bottom navigation bar on mobile, with browser back/forward support.
- **Motion.** A continuous breathing wave in the hero, scroll-triggered reveals, and smooth transitions between pages.

---

## How it uses the Presage SmartSpectra SDK

Say It uses the main-process **`@smartspectra/node-sdk`** (v3.5.0) with custom frame input. The webcam is captured in the renderer and sent to the SDK in the main process, so the API key never reaches the UI.

**Session configuration**

```ts
new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [0, 1, 2, 15, 13, 12],
  enableTelemetry: false,
});
```

| Code | Metric | How Say It uses it |
| --- | --- | --- |
| 0 | `CHEST_BREATHING` | Upper breathing waveform |
| 1 | `ABDOMEN_BREATHING` | Lower breathing waveform |
| 2 | `BREATHING_RATE` | Calm-breathing check during settle |
| 15 | `PULSE_RATE` | Calm baseline, and the pulse shift while speaking |
| 13 | `TALKING` | Detects that the question was actually said out loud |
| 12 | `BLINKING` | Face-signal presence in Signal Check |

The unavailable codes 3–7 (amplitude, apnea, respiratory line length, baseline, inhale/exhale ratio) are never requested, because they make `start()` throw `kConfigurationFailed`.

### Two-phase rehearsal: Settle → Speak

```
warming_up (30 s breathing warm-up)
   → silent_settle (8 s of calm, steady, silent breathing)
      → unlocked_speak (breathing scoring paused while you speak)
         → voiced_confirmed (about 2.5 s of sustained talking → VOICED ✓)
            → next question returns to silent_settle … → completed
```

1. **Warm-up.** SmartSpectra needs time before its readings settle: about 12 s for pulse and about 30 s for breathing. Say It waits instead of scoring too early.
2. **Settle.** The question stays locked until you have about 8 seconds of calm, silent breathing with a stable breathing rate (stable means confidence ≥ 45). If you start talking, or your breathing signal drops, the settle window restarts gently.
3. **Speak.** Once unlocked, the question is yours to say out loud. When SmartSpectra's talking detection holds for about 2.5 s of sustained speech, the question is stamped **Voiced ✓**. Short bursts such as coughs are ignored.

### Why breathing scoring pauses while you speak

Talking moves the chest and abdomen. While you say a sentence, the breathing waveform and breathing rate no longer describe calm breathing; they describe speech. If Say It kept grading breathing during speech, it would punish you for doing the very thing it asked you to do: speak.

So during `unlocked_speak`, Say It **pauses breathing scoring** (`breathingScoringPaused: true`) and listens for sustained talking instead. That respects how SmartSpectra's physiology signals behave instead of fighting them. Pulse is still shown as a "pulse shift" from your calm baseline, as gentle feedback, never as a score or a medical reading.

### One engine, three runtimes

| Runtime | How the UI talks to the backend | Live SmartSpectra | Replay |
| --- | --- | --- | --- |
| **Electron desktop** | `window.sayIt` (preload IPC) | Yes, with a Presage key | Yes |
| **Phone / local web bridge** (`npm run start:web`) | `/api/*` + WebSocket `/ws` | Yes, with a Presage key on the server | Yes |
| **Static web demo** (Vercel) | In-browser client, `localStorage` | No (explained in the UI) | Yes, fully in the browser |

On load in a browser, the client asks `GET /api/health` once. The local web bridge answers `{"ok":true,"bridge":true}` and is used, including its WebSocket. A static host serves a small marker file (`bridge: false`), so the app switches to the static demo and never opens `/api` or `/ws` connections that would fail. The static demo bundles the same 16-question bank, the same rehearsal engine, and the same numeric sample trace, so Replay Mode behaves the same everywhere.

---

## 3-Minute Judge Test Script

### Track A: Zero-API-key 1-Click Replay Mode (about 1 minute)

**Online:** open **https://say-it.vercel.app**.

**Locally:**

```bash
npm install
npm run build
npm start              # Electron desktop
# or, for a browser:
npm run start:web      # http://localhost:3443
```

1. On **Home**, read the privacy disclosure and choose **Try 1-Click Judge Replay (No Camera / No API Key)**. You can also open **Prepare**, **Rehearse**, **Signal Check** or **Visit Card** directly from the menu.
2. On **Rehearse**, watch the bundled numeric trace drive the real engine: warm-up → **silent settle** → **speak** (breathing scoring paused) → **VOICED ✓**. Use the speed buttons (1x, 2x, 4x) to go faster.
3. Press **Next Question** to move on, or **Practice Again** to settle once more.
4. Open **Signal Check** and choose **Run Check with Judge Replay** to see the raw breathing waveform, confidence, pulse, talking and blinking from the trace.
5. Open **Visit Card**. The voiced question is marked **Voiced ✓**. Use **Open Printable PDF / Share** to print or save as PDF, or **Copy as Text**.
6. Press **Esc** at any time to stop a replay or the camera.

On **Rehearse**, use the **REPLAY TRACE** buttons to switch between the guided sample (`data/recordings/sample-rehearsal.json`, `source: "sample"`, the default full rehearsal) and my real live MacBook Air trace (`data/recordings/live-macbook-2026-12-27.json`, `source: "live"`). Both traces contain only numbers, booleans, timestamps and status codes. No video, images or pixels are ever saved.

### Track B: Live sensing (about 2 minutes, free Presage API key)

**Desktop Electron (macOS Apple Silicon):**

```bash
npm install
cp .env.example .env   # add your key from https://physiology.presagetech.com
npm run dev
```

**Phone browser on the same Wi-Fi:**

```bash
npm run build
SAYIT_HTTPS=1 npm run start:web   # HTTPS is required for the phone camera
```

1. Add your Physiology API key. On desktop it can be encrypted with the OS keychain (`safeStorage`). You can also paste it for this run only.
2. Open **Signal Check** and run the **60-second live check**. Watch the breathing waveform, confidence, pulse, talking, blinking and camera FPS, plus plain-English framing hints.
3. On **Prepare**, pick questions from the 16-question bank or add your own, and mark the hardest ones.
4. **Start Live Rehearsal.** Sit quietly through the warm-up and settle, then say the hard question out loud until it is stamped **Voiced ✓**.
5. Export the **Visit Card** as a PDF or copy its text.

On the hosted Vercel demo, live camera buttons explain that live SmartSpectra sensing runs locally in Electron or with `npm run start:web`, while Replay Mode runs right there in the browser.

---

## Consent and Data Handling

- **Consent first.** The camera is never used before you accept the privacy disclosure on the Privacy screen.
- **Zero video storage.** Camera frames are processed on your device by SmartSpectra and discarded. Say It never records, saves, or uploads video, images, or screenshots.
- **Telemetry off.** The SDK is always constructed with `enableTelemetry: false`.
- **Local data only.** Consent, visit sessions, questions and rehearsal marks stay on your device: a local file in Electron / the web bridge, or `localStorage` in the hosted static demo.
- **Encrypted API key.** On desktop, a saved key is encrypted with Electron `safeStorage` into `api-key.enc` (file mode `0600`), never stored as plaintext. In the web bridge the key stays on the server and is never sent to the browser. `.env` is gitignored.
- **Esc kill switch.** Pressing `Esc` on any screen immediately stops the camera or replay.
- **Wipe All Local Data.** One click on Privacy deletes consent, sessions and rehearsal marks.
- **Numeric traces only.** Optional recordings store numbers, booleans, timestamps and status codes, never pixels.
- **Not medical advice.** Say It gives no diagnosis, interpretation, or treatment recommendation. Signal readings are used only to pace your rehearsal.

---

## Experiment Results (MacBook M5 Air Live Validation)

All live runs below were done by me on my own **MacBook M5 Air** (`darwin-arm64`, Node 22, `@smartspectra/node-sdk@3.5.0`), sitting in front of the built-in webcam with the **Private Preview** shield on, so my face was never shown on screen. Every number in the trace table is read directly from the saved file.

### 60-second live Signal Check

On 27 December 2026 the live 60-second Signal Check ran all the way to **`60 / 60s ✓`**, ending on *"Looks good. Your face and chest are in view and the signal is clear."*

| Measurement | Result |
| --- | --- |
| Signal Check progress | `60 / 60s ✓` (completed) |
| Breathing rate shown at completion | 14.0 breaths/min |
| Pulse shown at completion | 95 bpm |
| Upper (chest) breathing waveform | Active |
| Lower (abdomen) breathing waveform | Active |
| Private Preview shield | On |

### Live rehearsal trace: `data/recordings/live-macbook-2026-12-27.json`

While rehearsing, I turned on **Record Trace** and saved a real live SmartSpectra numeric trace (206 KB, `source: "live"`, `numericOnly: true`). It holds numbers, booleans, timestamps and status codes only: no video, no images, and no personal details or local file paths.

| Measurement | Value in the saved trace |
| --- | --- |
| Recording started | 27 Dec 2026, 16:59:31 WAT (15:59:31 UTC) |
| Ticks (metrics packets) | 473 |
| Recorded duration (`durationMs`) | 95,445 ms (95.4 s) from **Record Trace** start to stop |
| Span of the saved ticks | 449 ms → 16,185 ms (15.7 s of continuous packets) |
| Packet rate across the tick span | 30.0 packets/s (median gap 33 ms, largest gap 66 ms) |
| Breathing rate readings | 3 readings: 14.91, 27.96 and 26.16 breaths/min (min 14.91, mean 23.01, max 27.96); marked not stable, confidence 0 |
| Pulse rate readings | None saved (every `pulseRate` value is `null`) |
| Upper (chest) waveform | 330 samples across 326 ticks |
| Lower (abdomen) waveform | 328 samples across 324 ticks |
| Talking detected | `true` on 72 of 473 ticks |
| Validation status | `0` (`kOk`) on 329 ticks; `7` (`kChestNotVisible`) on the first 144 ticks (0.4 s to 5.2 s), before the framing settled |

What this trace honestly shows: SmartSpectra streamed both breathing waveforms at about 30 packets per second, and it produced three breathing-rate readings near the end of the stream. It does not contain pulse readings, and it does not cover a full settle → speak → **Voiced ✓** rehearsal. That is why the bundled guided sample (`data/recordings/sample-rehearsal.json`) stays the default for the full 4-phase Judge Replay, and the real live MacBook trace is offered next to it as a second, selectable replay trace.

### Judge Replay traces

On **Rehearse**, the **REPLAY TRACE** buttons let you choose which bundled numeric trace **1-Click Judge Replay** plays:

- **Guided sample (full rehearsal)** (default): `data/recordings/sample-rehearsal.json`, a 46 s guided trace that drives the real engine through warm-up → silent settle → speak → **VOICED ✓**.
- **Live MacBook Air trace**: `data/recordings/live-macbook-2026-12-27.json`, my real live SmartSpectra recording, replayed through the same engine with its real waveforms and status codes.

Both traces work on https://say-it.vercel.app with no camera and no API key, and in the desktop app and local web bridge.

## Architecture

```
Renderer (React + Vite)
  src/lib/sayItClient.ts ──┬── window.sayIt ─────────── Electron preload (IPC) ─┐
                           ├── /api/* + /ws ─────────── local web bridge ───────┤
                           └── static demo (browser) ── localStorage + bundled  │
                                                        bank + sample trace     │
                                                                                ▼
                               electron/sayItBackend.ts  (shared backend)
                                 ├── sdkRunner.ts        SmartSpectra node SDK, key kept in main process
                                 ├── rehearsalEngine.ts  Settle → Speak state machine
                                 ├── replayRunner.ts     numeric trace replay on a virtual clock
                                 ├── localStore.ts       private local sessions
                                 ├── keyVault.ts         safeStorage encrypted key
                                 └── visitCardExporter.ts text / print HTML / PDF
```

- `src/` — React screens: Home (Privacy & Consent), Prepare, Rehearse, Signal Check, Visit Card, plus the logo and rehearsal timeline components.
- `src/lib/staticDemoClient.ts` — browser-only fallback for static hosts.
- `electron/` — main process, preload, shared backend, web bridge.
- `data/recordings/sample-rehearsal.json` — bundled numeric guided sample trace for the full 4-phase Replay Mode (default).
- `data/recordings/live-macbook-2026-12-27.json` — real live SmartSpectra numeric trace recorded on the MacBook Air, selectable in Judge Replay.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Electron desktop with Vite dev server |
| `npm run build` | Typecheck renderer + Electron, then build `dist/` |
| `npm run typecheck` | TypeScript checks only |
| `npm start` | Launch the built Electron app |
| `npm run start:web` | Serve `dist/` plus the `/api` + `/ws` bridge (phone browser mode) |
| `npm run test:backend` | Backend, store, web bridge, hints, recorder, replay and key vault tests |
| `npm run verify:sdk` | Verify the SmartSpectra SDK surface Say It relies on (no key, no camera) |
| `npm run mac` | Build a macOS arm64 dmg |

## Test verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | Pass |
| `npx tsc -p tsconfig.electron.json --noEmit` | Pass |
| `npm run test:backend` | 52/52 passing |
| `npm run verify:sdk` | 63/63 checks passing |
| Headless Electron smoke test (xvfb) | Pass: window loads, `window.sayIt` bridge present |
| `npm run build` | Pass |
| Static demo on https://say-it.vercel.app | HTTP 200; consent, Prepare (16 questions), Replay → Voiced ✓, Signal Check replay, Visit Card print, and Wipe All Local Data verified in headless Chrome with zero console errors and zero failed requests |

---

*Say It is a communication practice tool. It is not a medical device and does not provide medical advice.*
