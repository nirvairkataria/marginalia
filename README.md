# Marginalia

Scientific and mathematical notes you can **type** *and* **draw** on.

Marginalia combines a structured, StemPad-style note editor (inline LaTeX, display equations, syntax-highlighted code, graphs) with Drawboard-style pen annotation, built for Windows pens first, with sync and a mobile viewer planned from day one.

> **Status:** early. The editor, ink and code running work; graphs, export and publishing are next. See [docs/ROADMAP.md](docs/ROADMAP.md).

## What works today

- **WYSIWYG editing with Markdown shortcuts.** Markdown is only a fast way to type; notes are rich documents, not Markdown files.

  | Type | You get |
  |---|---|
  | `# ` `## ` `### ` | Headings |
  | `- ` / `1. ` / `[] ` | Bulleted, numbered, checklist |
  | `> ` | Quote |
  | `**bold**` `*italic*` `` `code` `` `~~strike~~` | Inline formatting |
  | `$e^{i\pi}+1=0$` | Inline math (KaTeX) |
  | `$$` + Enter | Display equation |
  | ```` ```python ```` + Enter | Code block (CodeMirror, any language) |
  | `---` | Divider |
  | `/` | Block menu |

  Press **Backspace** right after a shortcut fires to undo it back into the characters you typed.

- **Math editing.** Click an equation to edit it in a visual MathLive field, with the raw LaTeX synced underneath. A *Visual (Word-style)* setting hides the LaTeX: type `a/b`, `x^2`, `sqrt`, `alpha` and it becomes maths as you type. **Alt+=** inserts an equation, as in Word.
- **Ink everywhere.**
  - Write anywhere on the page. Strokes attach to the paragraph under them and move with it when you edit above.
  - Highlighters draw *under* the text.
  - **Canvas blocks** (`/canvas`) give you a drawing area, full width or floated left/right with text wrapping around it. Each has blank, grid, lined or dotted paper and can be resized.
- **Tools.**
  - Any number of pen presets: ballpoint, fountain, pencil, marker or brush, with pressure on/off, colour, thickness and opacity.
  - Highlighters.
  - Eraser: whole strokes or area.
  - Lasso: move, resize, delete (`Delete`), duplicate (`Ctrl+D`), or recolour by picking a pen.
  - Click a tool again to edit it; drag to reorder; dock the toolbar on any edge.
- **Pen-first input.**
  - The pen draws even in text mode (optional), and the pen's eraser end erases.
  - Pen side buttons: hold the main one to erase and the second one to lasso (both configurable), then drag the selection with the pen tip.
  - Fingers scroll, with palm rejection.
  - Ctrl+Z undoes text and ink together.
- **Graphs (`/graph`).** A Desmos-style graphing calculator inside your notes, fully offline.
  - Type expressions in a list: `y=x^2`, `x=y^2`, `x^2+y^2=4`, `r=2\cos(3\theta)`, `(\cos t, \sin t)`, points, inequalities (shaded), domain restrictions `y=x^2\{0<x<2\}`.
  - Define and reuse things: `f(x)=…`, constants, `f'(x)`, sums, integrals, `\frac{d}{dx}`.
  - Undefined letters offer **add slider** buttons. Sliders can animate, and points like `(a,b)` can be dragged to move their sliders.
  - Click a curve to see its roots, extrema and intersections, plus a trace point.
  - **Publish to a website** (⋯ → Publish to website…): a published note becomes a static web page that looks exactly like the note (maths, code, graphs, drawings, ink). Pages are committed to a GitHub repository of yours (one commit per publish, using a fine-grained token stored only on your device) and served free by GitHub Pages or Cloudflare Pages with no build step; or written to a folder. The home page lists published notes grouped by folder (course).
- **Tables** (＋ → Table) plot points; **regressions** like `y_1 ~ m x_1 + b` or `y_1 ~ a e^{k x_1}` fit the data and show R² (fitted values can be used elsewhere).
  - **Geometry:** named points `A=(1,2)` you can drag, `segment(A,B)`, `line`, `ray`, `circle(A,r)`, `polygon(A,B,C)`, `midpoint(A,B)`, `distance(A,B)`, `tangent(f,a)`, and `A.x`. Lists: `L=[1,2,3]`, `mean(L)`, `total(L)`… Points can show labels.
  - Pan, zoom, full screen, degrees/radians, dark mode.
- **Run code.** ▶ Run (or **Shift+Enter**) on a Python or JavaScript block. Python runs offline in a bundled interpreter (Pyodide); numpy, matplotlib and other packages download on first import. Output, including plots, appears in a side panel and is never saved into the note.
- **Code blocks.** Syntax highlighting, auto-indent, bracket matching, Tab indents, and a language picker. **Ctrl+Enter** exits the block.
- **Infinite page.** One continuous, fixed-width page (8.5in wide) with no page breaks. Fixed width keeps future ink annotations anchored exactly and lets a later PDF export slice the strip into pages cleanly.
- **Library folder (backup + sync).** Every note is also saved as a `.marginalia` file in a folder (desktop default: `Documents\Marginalia`; change it in Settings). Folders in the sidebar are folders on disk. Put the library in OneDrive/Dropbox to back up and use several computers: edits from different devices merge instead of overwriting. Moving or deleting files in Explorer moves or deletes the notes. Deleted notes (whoever deleted them) stay in **Recently deleted** at the bottom of the sidebar for 30 days.
- **Import.** The ⇪ button (or dropping files on the sidebar) imports:
  - **Markdown** (`.md`) files as notes, with `$…$`, `$$…$$`, `\(…\)`, `\[…\]` maths, code, checklists and tables;
  - **PDFs** (lecture slides, papers) as notes of annotatable pages, with their text searchable;
  - **images** into the open note.

  Pasting Markdown converts it, and pasting from web pages or ChatGPT keeps the equations editable. Images and PDFs can also be pasted or dropped straight into a note, or added with `/image` and `/pdf`.
- **Export** (⋯ menu, top right of a note):
  - **PDF** on Letter pages via the print dialog. Page ink is printed inside the block it's attached to, so it stays put across page breaks; breaks avoid splitting equations, code, images, graphs and slides.
  - **Markdown** (`.md`, or `.zip` with an `assets/` folder): LaTeX stays LaTeX; drawings and graphs become SVG, PDF pages become PNGs with your ink.
- **Publish to a website** (⋯ → Publish to website…): a published note becomes a static web page that looks exactly like the note (maths, code, graphs, drawings, ink). Pages are committed to a GitHub repository of yours (one commit per publish, using a fine-grained token stored only on your device) and served free by GitHub Pages or Cloudflare Pages with no build step; or written to a folder. The home page lists published notes grouped by folder (course).
- **Tables** (`/table`, or Markdown tables), with resizable columns.
- **Folders and search.** Organise notes into folders (e.g. one per course), drag notes between them, and search titles and full text (Ctrl+K).
- Light and dark themes (system, or forced in Settings). Ink adapts so black ink stays readable on dark paper.

## Handwriting to maths

In an equation, press **✎ Write** and write the maths with your pen, a mouse or a finger. It's turned into LaTeX a moment after each stroke:
- **Empty equation:** fills in as you write.
- **Existing equation:** the result is offered, and you choose *Insert* (at the cursor) or *Replace*.

**How it works:** recognition runs **on your device** with the open [TexTeller 3](https://github.com/OleehyO/TexTeller) model (Apache-2.0; int8 ONNX export by onnx-community). It needs a one-time download of about 320 MB, from the pad or Settings → Equations, and then works offline.

**Accuracy (measured):** exactly right on 85% of real handwritten expressions (CROHME 2013 pen strokes, through the app's renderer), 84% of Google MathWriting and 94% of CROHME 2019. Most misses are a single symbol.

**Speed:** about 2 s per expression with 4 CPU threads, and the pad keeps up while you write.

## Sharing notes with classmates (shared folder)

Collaborate on notes with no server, through a shared OneDrive folder. Edits are merged, never overwritten, though they aren't live: they arrive as fast as OneDrive syncs, usually within seconds to a minute.

1. Inside your library folder (e.g. `Documents\Marginalia` in OneDrive), make a folder for the shared notes, e.g. `PHYS 2010 group`.
2. In OneDrive, right-click it → **Share**, and invite your classmates with **Can edit**.
3. Each classmate opens the invite and chooses **Add shortcut to My files**, then moves that shortcut into *their own* Marginalia library folder (in OneDrive on the web: select it → *Move to* → `Marginalia`). On Windows it appears as a normal folder.
4. The shared folder now shows in everyone's sidebar. Anything put in it is shared; everything else stays private.

How it behaves:
- **Editing at the same time:** each person's app merges the other's saved changes before saving, and merges and removes the conflict copies OneDrive sometimes makes (`Note-LAPTOP.marginalia`). Text, ink and graphs all merge.
- **Deleting:** if someone deletes a shared note, it goes to *Recently deleted* for everyone, so it can be restored for 30 days.
- **Checks:** the app checks the folder every few seconds while open.
- **Undo:** each person's undo only undoes their own changes.

## Live collaboration

Share a note with a link (⋯ → **Share live…**) and edit it together in real time: text, maths, graphs and ink, with everyone's cursors. It works offline and merges when you reconnect. A view-only link opens live in the phone viewer. Everything is end-to-end encrypted, and it runs on your own relay on Cloudflare's free plan, deployed once in about five minutes: see [docs/COLLABORATION.md](docs/COLLABORATION.md).

The same relay also syncs your **whole library between your own devices** (Settings → **Sync my library**): your notes and folders stay the same on another PC, your tablet and your phone, live, and merge after working offline. Add a device by scanning a QR code or pasting a link.

## Tablet editor (Android, S Pen)

The full editor also runs as an installable web app at **https://nirvairkataria.github.io/marginalia/app/**. It's built for tablets like the Galaxy Tab with an S Pen:
- **S Pen:** pressure, hover and palm rejection. Holding the side button erases.
- **Touch:** fingers scroll and pinch, with touch-sized controls.
- **Everything else** from the desktop app works too: typing, maths, code (Python runs on the tablet), graphs and live sharing.

To set it up:
1. On your PC, open **Settings → Sync my library → Add a device…** (choose *Tablet: editor*).
2. Scan the code with the tablet's camera and open it in Chrome.
3. Install it with ⋮ → **Add to home screen**.

Your notes then stay in sync between the PC and the tablet. It works offline and merges when you reconnect.

## Phone & tablet viewer

A read-only **Marginalia Viewer** for iPhone, iPad and Android, as an installable web app hosted on GitHub Pages: **https://nirvairkataria.github.io/marginalia/** (deployed automatically from `main`).

1. On your computer, keep the library folder in OneDrive (Settings → Library folder).
2. On the phone, open the viewer and tap **Open notes** (☰). In the picker go to *OneDrive → Marginalia* and select the `.marginalia` files (or a `.zip` of the folder).
3. To update, open the files again: newer versions merge in. Notes are kept on the phone and work offline.
4. Add it to your home screen (iPhone: Share → *Add to Home Screen*; Android: ⋮ → *Install app*).

Everything renders as on the desktop: maths, code, graphs (you can pan, zoom and drag sliders), drawings, PDF pages and handwriting. Try it on a computer with `npm run dev` and `http://localhost:5173/?viewer`.

## Roadmap

See [docs/ROADMAP.md](docs/ROADMAP.md), including the plans for Desmos-style graph blocks and for publishing notes as a website.

## Architecture

| Piece | Choice | Why |
|---|---|---|
| Desktop shell | [Tauri 2](https://tauri.app) | Small, fast; uses Windows' built-in WebView2, which has full pen pressure/tilt support |
| Editor | [Tiptap](https://tiptap.dev) / ProseMirror | Custom block types, input rules for Markdown shortcuts |
| Math | KaTeX (render) + MathLive (edit) | Fast rendering, WYSIWYG editing |
| Code | CodeMirror 6 | A real code editor inside each code block |
| Data model | [Yjs](https://yjs.dev) CRDT | Offline-first; devices merge edits automatically, so sync is "add a provider", not a rewrite |
| Storage | IndexedDB via `y-indexeddb` | One Yjs doc per note + an index doc |
| Ink | Canvas 2D + [perfect-freehand](https://github.com/steveruizok/perfect-freehand) | Pressure-shaped strokes, stored as vector points in the same Yjs doc |
| Graphs | [Compute Engine](https://cortexjs.io/compute-engine/) (parse) + [JSXGraph](https://jsxgraph.org) (draw) | LaTeX expressions compiled to fast JS functions, drawn on an interactive board |
| Code running | [Pyodide](https://pyodide.org) + Web Workers | Python/JS run off the UI thread, fully local |

Source layout:

```
src/
  App.tsx                 shell: sidebar, infinite fixed-width page, zoom-to-fit
  lib/notes.ts            note index + per-note Yjs docs (persistence lives here)
  editor/
    NoteEditor.tsx        Tiptap setup
    math.ts               inline + display math nodes (KaTeX/MathLive)
    codeBlock.ts          CodeMirror-backed code block
    markdownShortcuts.ts  Enter-triggered shortcuts (``` and $$)
    slashCommand.tsx      "/" block menu
    canvasBlock.ts        drawing block (inline or floated)
    blockIds.ts           stable block ids that page ink anchors to
  ink/
    surface.ts            rendering + pen/highlighter/eraser/lasso behaviour
    input.ts              pointer routing: pen vs touch vs mouse, palm rejection
    render.ts             stroke shapes per pen type, dark-mode colours, hit testing
    InkOverlay.tsx        ink layer over (and highlighter layer under) the page
  graph/                  graphing calculator: expression compiler, evaluator, board, UI
  runner/                 Python (Pyodide) and JavaScript workers, output store
  ui/                     toolbar, settings, output panel
src-tauri/                Windows desktop app (Rust)
```

## Development

Requires Node 22+. For the desktop app you also need Rust and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) (on Windows: the Microsoft C++ Build Tools; WebView2 is preinstalled on Windows 10/11).

```bash
npm install
```

Run in a browser (fastest for editor work):

```bash
npm run dev
```

Run as the desktop app:

```bash
npm run app:dev
```

Build the Windows installer (`.exe` + `.msi` in `src-tauri/target/release/bundle/`):

```bash
npm run app:build
```

### Downloading a build without setting up Rust

Every push to `main` builds the Windows installer in GitHub Actions and publishes it to the [**Latest build**](../../releases/tag/latest) pre-release. Download the `.exe` (or `.msi`) from there. The installer is unsigned for now, so Windows SmartScreen will ask you to confirm with *More info → Run anyway*.

The app **updates itself** from that release once the signing key is set up (one time, about 5 minutes): see [docs/UPDATES.md](docs/UPDATES.md).

