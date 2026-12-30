# Notes for AI coding agents

Read this before changing anything. The README describes the features. This file covers the working rules, the release process, and what isn't obvious from the code.

## Working rules (from the repository owner)

- **Never merge a pull request without the owner's explicit approval for that PR.** Open the PR, report what changed and how it was tested, then ask.
- **Never rewrite or force-push `main`.** GitHub's own merge commits on `main` are signed by GitHub. Leave them as they are even if a tool flags them as "unverified".
- **Never generate, store or commit signing keys** (Android keystore, Tauri updater key). These live only in the repository secrets: `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `TAURI_UPDATER_PUBKEY`. See `docs/UPDATES.md` and `docs/ANDROID.md`.
- **Keep personal details** (names, email addresses) out of commits, code and requests to outside services.
- Work on a branch for each feature and open one PR per feature. Describe what was tested, and how, in the PR.
- **After a merge, watch the CI run on `main`.** Report the version that landed on the `latest` release: the APK and the Windows installer (`Marginalia_0.1.<run>_…`).

## Checks to run before every PR

```bash
npx tsc -b                                    # typecheck
npm run lint                                  # oxlint; existing warnings are normal, add no new ones
node .github/scripts/check-css.mjs src/index.css
```

The CSS check is part of CI because an unclosed `@media` block once broke the app's styles everywhere but on narrow screens. `src/index.css` is one large file. Add new rules at the end, in a commented section, and keep each `@media` block balanced.

## Build and release (`.github/workflows/ci.yml`)

- **Every push to `main`** runs three jobs, and both apps are published to the rolling `latest` pre-release:
  - web typecheck, lint and build;
  - the Windows installer (Tauri 2, NSIS and MSI);
  - the Android APK (aarch64).
- The version is `0.1.<CI run number>`, set by `.github/scripts/set-version.mjs`. Don't bump versions by hand.
- **The Android project is generated fresh on every build** (`tauri android init --ci`). Changes to it are made in the workflow:
  - the custom `src-tauri/android/MainActivity.kt` is copied in (S Pen button → eraser, screen insets);
  - `sed` adds the `RECORD_AUDIO` and `MODIFY_AUDIO_SETTINGS` permissions to the manifest;
  - `libc++_shared.so` is copied in for the ONNX handwriting engine.
- **The Android job sometimes fails** while downloading Gradle or Kotlin plugins: Maven Central answers `429 Too Many Requests`. This isn't a code problem. Re-run the failed job: `gh api -X POST repos/<owner>/<repo>/actions/runs/<CI run id>/rerun-failed-jobs`. Use the id of the **CI** run, not the "Phone viewer (GitHub Pages)" run, which is triggered at the same time.
- `viewer.yml` deploys the read-only phone viewer to GitHub Pages.
- `sync-server/` is the collaboration and library-sync relay (a Cloudflare Worker with Durable Objects). See `docs/COLLABORATION.md`.

## Codebase map (`src/`)

| Folder | What's there |
|---|---|
| `editor/` | Tiptap 3 / ProseMirror extensions: maths (`math.ts`: KaTeX render, MathLive editing, the ✎ Write pad), code blocks, templates, `audioText.ts` (typed text linked to recordings) |
| `ink/` | Pen input and rendering. `surface.ts` (`InkSurface`: strokes, gestures, undo), `input.ts`, `gestures.ts` (circle to select, scratch to erase, hold to snap, √ to write maths), `InkOverlay.tsx` (page ink), `mathGesture.ts`, `smartHighlight.ts` |
| `hwmath/` | Handwritten maths → LaTeX (an on-device model, downloaded once, about 319 MB) |
| `inktext/` | Searchable handwriting |
| `audio/` | Recording, playback, cuts (`cuts.ts`), the lossless Opus cutter (`opusTrim.ts`), `TrimDialog.tsx`, `MicPicker.tsx` |
| `graph/` | Desmos-style graphing block |
| `runner/` | Running code blocks (Pyodide etc.) |
| `collab/`, `lib/library/` | Live collaboration and library-folder sync (Yjs) |
| `lib/notes.ts` | Note index: notes, folders, `folderMeta` (colours and order), pins, search, trash |
| `publish/` | Static-site publishing (GitHub or a folder) |
| `export/` | PDF and Markdown export |
| `ui/` | App chrome: `Sidebar.tsx` and `SidebarMenu.tsx`, `SettingsDialog.tsx`, `RecordingBar.tsx`, toolbars |

Settings live in `lib/settings.ts`, stored in localStorage `marginalia:settings`. When you add a field to a nested settings object (for example `gestures`), saved settings won't have it yet. Read it as `value ?? default`, and merge the defaults in the Settings UI.

## Design decisions that aren't obvious

- **Data model:** each note is a Yjs doc, with maps such as `assets`, `recordings` and `ink:*`. A separate index doc holds `notes`, `folders` and `folderMeta`. Anything stored in these syncs between devices automatically, so put per-user display state (collapsed folders, sort order) in localStorage instead.
- **Ink anchoring:** strokes attach to the block under them and move with it. Their points are relative to the anchor, so use `surface.offset(stroke)` to get page coordinates.
- **Audio linked to ink and text:**
  - Strokes carry `rec {id,t}` and `at` (wall clock); typed words carry a `recStamp` mark.
  - Linking works across devices: ink drawn on a tablet links to a recording running on a laptop. The laptop's live recording entry is synced (heartbeat every 30 s, expires after 90 s), and strokes that sync late are matched by time with 3 s of clock-skew allowance.
- **Audio cuts:**
  - Cuts are stored on the original timeline; `keptTime` and `originalTime` map between the two.
  - Playback skips the cut parts. "Remove for good" rewrites the file at the Opus packet level (WebM or Ogg in, Ogg Opus out, no re-encoding), and `applied` records which cuts were already removed.
  - Published pages use the trimmed audio, with times remapped.
- **Gestures:**
  - Gestures are measured in screen pixels, not page units.
  - A gesture keeps the stroke as ink first, then applies itself as a separate undo step.
  - Hold to snap and √ to write maths both need the pen held still for 450 ms or more. A √ written without the hold stays ink.
- **Published sites:** fonts are rewritten to a jsDelivr CDN, because the app's own font paths don't exist on the published site.

## Testing in a browser

- Run `npm run dev` (Vite on port 5173) and drive it with Playwright Chromium.
- **To call app modules from a test:** the app loads them with a timestamp (`/src/lib/notes.ts?t=…`). Importing `/src/lib/notes.ts` directly gives you a *second copy* of the module, and its changes don't reach the UI. Import the URL the app actually loaded:
  ```js
  const url = performance.getEntriesByType('resource').map(r => r.name).find(n => n.includes('/src/lib/notes.ts'))
  const notes = await import(url)
  ```
- In development, `window.__inkPage` is the page's `InkSurface`, and `window.__inkPage.opts.doc` is the note's Yjs doc.
- **Ink:** pick a pen in the toolbar (`.ink-toolbar .tb-btn` nth(1)) and draw with `page.mouse` down, move and up. To hold, wait about 650 ms before `mouse.up()`.
- With a pen tool selected, the page stops clicks from reaching buttons inside the note. Code that opens something on behalf of the user should call the handler directly, not `element.click()`.
- **Drag and drop:** Playwright's `dragTo` scrolls the source and target into view separately and can grab the wrong row in a scrolled list. Use a tall viewport, or drive `mouse.down`, `move` and `up` yourself.
- **Microphone:** launch Chromium with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`. This gives two fake mics and grants permission automatically.
- Check new UI in dark mode as well (`page.emulateMedia({ colorScheme: 'dark' })`). Colours come from CSS variables on `:root`.

## Status (end of 2026)

Shipped up to version 0.1.139: everything in the README, plus:
- audio recording linked to ink and typed text (including across devices), microphone choice, fade option, trimming with multiple cuts, and per-recording choice when publishing;
- colour-coded sidebar folders with pinned and recent notes, and drag or menu reorganising (PR #61);
- the √-and-hold gesture that opens an equation in handwriting mode (PR #62).

See `docs/ROADMAP.md` for planned work.
