# Plan

Worked one day at a time. Each day is added here when it starts; only the active day is in scope.

- [x] Day 1: accounts, tooling, monorepo scaffold
- [x] Day 2: agent contract, CI and deploy workflows, site live
- [x] Day 3: database tables, Stripe, test purchase that issues a licence key
- [x] Day 4: answer service (`POST /api/answer`) that streams answers, counts 500 a day and saves their cost
- [x] Day 5: device activation and the desktop launcher

**Active:** Day 6

## Log

- 2026-12-18: Day 2 finished. Site live, CI and Deploy green.
- 2026-12-18: Day 3 finished. A test purchase issued one licence key, a resent event changed nothing, and cancelling set the licence to canceled.
- 2026-12-18: Day 4 finished. Live answers to a question and a screenshot, first words in 0.5 to 1.3 seconds, each saved with its cost. Leaving early and the daily limit both behaved.
- 2026-12-18: Day 5 finished. Five computers activating at once on a 2-computer licence gave exactly 2 places. Answers now need a computer's own token. The Mac app activated with a real test key and stayed activated after a restart. Not tried on Windows yet.

# Overlay App: Day 6 build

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
If web/ changed, also: (cd web && pnpm build)
