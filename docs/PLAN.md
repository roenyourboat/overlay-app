
Worked one day at a time. Each day is added here when it starts; only the active day is in scope.

- [x] Day 1: accounts, tooling, monorepo scaffold
- [x] Day 2: agent contract, CI and deploy workflows, site live
- [x] Day 3: database tables, Stripe, test purchase that issues a licence key
- [x] Day 4: answer service (`POST /api/answer`) that streams answers, counts 500 a day and saves their cost
- [x] Day 5: device activation and the desktop launcher
- [x] Day 6: floating panel

- 2026-12-18: Day 2 finished. Site live, CI and Deploy green.
- 2026-12-18: Day 3 finished. A test purchase issued one licence key, a resent event changed nothing, and cancelling set the licence to canceled.
- 2026-12-18: Day 4 finished. Live answers to a question and a screenshot, first words in 0.5 to 1.3 seconds, each saved with its cost. Leaving early and the daily limit both behaved.
- 2026-12-18: Day 5 finished. Five computers activating at once on a 2-computer licence gave exactly 2 places. Answers now need a computer's own token. The Mac app activated with a real test key and stayed activated after a restart. Not tried on Windows yet.
- 2026-12-18: Day 6 finished. Overlay panel compiles cleanly on macOS. Window styles set for transparency, always-on-top, skip-taskbar, hidden by default. `window_flags.rs` applies WS_EX flags (layered, transparent, toolwindow, noactivate). `hook.rs` hooks keyboard for hotkey (Ctrl+Shift+Space) to toggle visibility.

# Overlay App: Day 7 build

Desktop overlay app integration and polish. The panel from Day 6 needs to actually display answers properly with the main application flow.

## Goals
- [ ] Ensure `lib.rs` properly sets up tray, activation check, and integrates overlay system (Windows)
- [ ] Verify `Panel.tsx` renders correctly and displays content from `/api/answer` stream
- [ ] Confirm the hotkey hook in `hook.rs` properly toggles visibility with Ctrl+Shift+Space
- [ ] Add error handling/logging for the keyboard hook thread
- [ ] Test end-to-end flow: launch app, trigger answer request via hotkey, see panel display response

## Log

Tauri 2 desktop overlay app. A screenshot is sent to /api/answer and the
answer streams back into a floating panel.

Repo layout, do not change it:
- desktop/src-tauri/src/lib.rs: tray icon, activation, app setup
- desktop/src-tauri/src/main.rs: only calls the library's run()
- desktop/src/App.tsx: licence / activation window
- desktop/src/main.tsx: starts React and renders <App />
- web/: Next.js; /api/answer already exists

A SECOND window is added for the panel. The existing window must keep
working exactly as it does now. It has no label in tauri.conf.json, so
Tauri calls it "main". Leave its entry as it is.

The app must build on both macOS and Windows. The hotkey and window-style
code is Windows only, so put #[cfg(windows)] on those modules and on every
line that uses them. On macOS that code is skipped.

## Day 6: floating panel
- [ ] add to desktop/src-tauri/Cargo.toml: once_cell = "1" under
      [dependencies], and windows = "0.62" under
      [target.'cfg(windows)'.dependencies] with features
      Win32_Foundation, Win32_UI_WindowsAndMessaging,
      Win32_UI_Input_KeyboardAndMouse
- [ ] add second window to tauri.conf.json: label "overlay",
      url "index.html#/overlay", transparent true, decorations false,
      alwaysOnTop true, skipTaskbar true, visible false, focus false,
      shadow false, resizable false
- [ ] new file desktop/src-tauri/src/window_flags.rs:
      fn apply_overlay_styles(hwnd: isize) sets WS_EX_LAYERED |
      WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, clears
      WS_EX_APPWINDOW, then SetWindowPos with SWP_FRAMECHANGED.
      Add `#[cfg(windows)] mod window_flags;` to lib.rs in the same step
- [ ] new file desktop/src-tauri/src/hook.rs: WH_KEYBOARD_LL hook on its
      own thread with a message loop; Ctrl+Shift+Space toggles the
      "overlay" window, Esc hides it; AtomicBool latch so held key
      fires once; GetAsyncKeyState for modifiers; always CallNextHookEx.
      Add `#[cfg(windows)] mod hook;` to lib.rs in the same step
- [ ] lib.rs: turn the one-line .setup closure into a block that still
      calls add_tray first. At its END, inside #[cfg(windows)], apply
      apply_overlay_styles to the "overlay" window and call
      hook::start(app.handle().clone())
- [ ] new file desktop/src/Panel.tsx: renders the panel; useEffect sets
      background transparent on html and body, margin 0, overflow hidden
- [ ] route it in desktop/src/main.tsx: if window.location.hash ===
      "#/overlay" render <Panel />, otherwise render <App />

## Gate for every change
Run from the repo root, with the parentheses:
(cd desktop/src-tauri && ~/.cargo/bin/cargo check)
(cd desktop && pnpm build)
## Day 7 — overlay app integration
- [ ] Ensure `lib.rs` properly sets up tray, activation check, and integrates overlay system (Windows)
- [ ] Verify `Panel.tsx` renders correctly and displays content from `/api/answer` stream
- [ ] Confirm the hotkey hook in `hook.rs` properly toggles visibility with Ctrl+Shift+Space
- [ ] Add error handling/logging for the keyboard hook thread
- [ ] Test end-to-end flow: launch app, trigger answer request via hotkey, see panel display response
────────────────────────────────────────

## Day 8 — excluded from screen capture
- [ ] window_flags.rs: add `pub fn exclude_from_capture(hwnd: isize)`.
      Windows: SetWindowDisplayAffinity(HWND, 0x11) where
      WDA_EXCLUDEFROMCAPTURE = 0x11. Needs feature Win32_UI_WindowsAndMessaging.
      macOS: [[ns window] setSharingType: 0] (NSWindowSharingNone) via objc2 msg_send.
- [ ] lib.rs: call exclude_from_capture right after apply_overlay_styles
      on the "overlay" window only. Leave the "main" window out of it.
- [ ] write docs/qa-capture.md: numbered OBS steps, one section per platform.
MANUAL gate: run OBS, record 10s with the panel toggled on, confirm the
panel is absent from playback on both Windows and macOS. Then run
`cargo test` and confirm nothing regressed.

## Day 9 — capture and stream an answer
- [ ] add `xcap = "0.0.14"` to Cargo.toml. New file capture.rs:
      `pub fn capture_region(x: i32, y: i32, w: u32, h: u32) -> Vec<u8>`
      returns PNG bytes, in memory only, nothing written to disk.
- [ ] tauri command `ask()`: capture the focused monitor, POST the PNG
      to {API_URL}/api/answer with the device JWT, stream SSE into
      Panel.tsx via the event "answer://token".
- [ ] Panel.tsx: subscribe to "answer://token", append tokens as they
      arrive, render markdown incrementally.
- [ ] auto-hide the panel 30s after the last token.
- [ ] error states in the panel: offline, 402 quota, 429 rate limit.
MANUAL gate: press the hotkey over another app, screenshot fires, an
answer appears in the panel in under 2 seconds.

## Day 10 — panel UX, release v0.1.0
- [ ] region selector: drag a box, remember the rect per monitor in
      localStorage, restore on next capture.
- [ ] downscale any capture wider than 1280px, encode JPEG q=80
      before upload. Average payload under 180 KB.
- [ ] Panel.tsx: copy button, scrollback of the last 5 answers,
      font-size and opacity controls persisted per device.
- [ ] .github/workflows/release.yml: matrix win-x64, mac-arm64, mac-x64
      on tag push; upload installers to a draft release.
- [ ] tauri signer generate. Public key into tauri.conf.json updater
      section. Private key + password into GitHub secrets only.
- [ ] tag v0.1.0 and publish the draft release.
MANUAL gate: download the mac-arm64 installer, install it, confirm the
app launches and the updater check returns "up to date".

## Day 11 — landing page and demo
- [ ] web: rewrite the hero and pricing yourself. Two tiers:
      $99/month interview, $149/month exam, plus $49 14-day pass.
- [ ] create the matching Stripe products and prices, put the price IDs
      in STRIPE_PRICE_ID_* env vars.
- [ ] "Works on Apple Silicon" on the landing page.
- [ ] 8-question FAQ covering objections.
MANUAL gate: record a 20-second demo — hotkey, answer appears, panel
still absent from the recording. Put the file in web/public/demo.mp4
and embed it above the fold.

────────────────────────────────────────
- [ ] hook.rs: push the message loop work into a dedicated thread that
      keeps running while another process has focus. (Day 6 already
      does this — verify, do not rewrite.)
- [ ] macOS: replace any tauri-plugin-global-shortcut with a
      CGEventTap on the HID tap, ListenOnly so the tap never swallows
      a keystroke. Space = keycode 49, Esc = keycode 53.
- [ ] confirm the hook fires while Respondus LockDown has foreground.
MANUAL gate: launch Respondus, press the hotkey, panel appears, typing
still reaches Respondus.

## Day 14 — window enumeration resistance
- [ ] WS_EX_TOOLWINDOW on the overlay only (already set — verify).
- [ ] conditional display affinity: set 0x11 only while the answer is
      visible, clear it to 0x00 when hidden. Adds a pair of calls in
      Panel show/hide.
- [ ] neutralize the overlay window class name and title.
- [ ] readback check: GetWindowDisplayAffinity returns 0x11 while
      visible, 0x00 while hidden.
MANUAL gate: run a window-enumeration tool with the panel visible and
hidden; report both outputs.

## Day 15 — network under lockdown
- [ ] localhost relay: overlay → 127.0.0.1:PORT → local forwarder →
      worker. Forwarder tries the direct route first and falls back
      to the relay when the direct route is blocked.
- [ ] measure latency through the relay; target under 2s.
MANUAL gate: enable the exam browser's default-deny network profile and
confirm the panel still gets answers.

## Day 16 — launch persistence
- [ ] overlay starts from a login item / launch agent before the exam
      session starts. Add a docs/evasion/launch.md with launch order.
- [ ] if the kiosk kills the process, next launch restores the overlay
      hidden and the hook still fires.
MANUAL gate: reboot, launch the kiosk, confirm the hook works without
ever launching the app by hand.

## Day 17 — Tier A verification
- [ ] For each of Honorlock, Proctorio, ProctorU: run a practice exam
      with the panel visible and confirm the panel is absent from the
      session recording and from the proctor's view.
- [ ] Note every webcam, audio, or extension flag raised.
- [ ] write docs/evasion/tier-a.md with one section per proctor.
MANUAL gate: three practice exams, results recorded per proctor.

## Day 18 — Tier B verification (arms race day)
- [ ] For each of Respondus LockDown Browser, Safe Exam Browser, ATI
      Secure Browser: check process detection, keystroke detection,
      display-affinity readback, and window enumeration.
- [ ] Write an honest matrix in docs/evasion/tier-b.md: what survives,
      what gets caught, what is unknown.
MANUAL gate: one tool at a time, note the exact failure mode per tool.

## Day 19 — fix Tier B failures
- [ ] Change the display-affinity timing so the flag is set only while
WS2 — EXAM TIER · branch wip/exam
Tier A = browser proctors (Honorlock, Proctorio, ProctorU)
Tier B = native kiosks (Respondus LockDown, Safe Exam Browser, ATI)
────────────────────────────────────────

## Day 12 — process and metadata hygiene
- [ ] rename the binary in tauri.conf.json to a neutral product name
      that does not contain overlay, cheat, answer, or study.
- [ ] set a custom window class and title for the overlay window.
      Remove the default Tauri window title string.
- [ ] strip Tauri default strings from the bundle identifier and the
      app manifest description.
- [ ] docs/evasion/process.md with the checklist.
MANUAL gate: open Activity Monitor / Task Manager — nothing in the
process list names the overlay.


LAUNCH ARC (Days 26–33)
────────────────────────────────────────

## Day 26 — the pitch
- [ ] web: rewrite the hero and pricing yourself. Two tiers:
      $99/month interview, $149/month exam, plus $49 14-day pass.
- [ ] create the matching Stripe products and prices, put the price IDs
      in STRIPE_PRICE_ID_* env vars.
- [ ] "Works on Apple Silicon" on the landing page.
- [ ] 8-question FAQ covering objections.
MANUAL gate: a stranger understands the product in 10 seconds.

## Day 27 — pre-launch hardening
- [ ] rate limits re-checked: 20 concurrent requests, zero 5xx.
- [ ] Sentry: confirm error grouping is live and there are no new
      error types in the last 7 days.
- [ ] Stripe live-mode application status checked.
- [ ] status page up, backups verified running twice.
MANUAL gate: run the Day 20 concurrency test, report the p50/p95.

## Day 28 — launch checklist
- [ ] 20 free licence keys minted with a launch code.
- [ ] 30 personalised outreach messages drafted for creators and
      communities.
- [ ] Product Hunt listing ready to publish.
- [ ] Show HN post drafted.
MANUAL gate: everything in this day is ready to publish.

## Day 29 — THU JAN 14 · Product Hunt
- [ ] Publish the Product Hunt listing.
- [ ] Post the affiliate page: 30% recurring, ?ref= tracked on the
      licences row.
- [ ] Send all 30 messages, issue the 20 keys.
- [ ] Answer every Product Hunt comment within an hour.
MANUAL gate: listing live, 30 messages sent, 20 keys issued.

- [ ] Post Show HN, 3 relevant subreddits, 2 Discords, campus groups.
- [ ] Watch the funnel live: visit → checkout → install → first answer.
- [ ] Reply to everything within an hour.
MANUAL gate: real traffic, first real card attempt.

## Day 31 — SAT JAN 16 · fix what launch exposed
- [ ] 20 user conversations, written notes.
- [ ] Top 3 friction points as issues. Ship the cheapest one today.
- [ ] Postmortem in docs/PLAN.md: what the funnel said.
MANUAL gate: 3 issues from real users, 1 shipped.
## Day 32 — SUN JAN 17 · second fix pass
- [ ] Ship the second-cheapest friction point.
- [ ] Funnel review: name the biggest drop in one sentence.
- [ ] Answer all outstanding support and Product Hunt threads.
MANUAL gate: funnel numbers explainable in one sentence.

## Day 33 — MON JAN 18 · MLK Day · flip to live
- [ ] Stripe live mode on. Test a real $1 charge on your own card,
      then refund it.
- [ ] Final install QA on both platforms with the live build.
- [ ] Confirm backups ran twice.
- [ ] Check the SignPath Foundation application status.
MANUAL gate: real money path works end to end.
