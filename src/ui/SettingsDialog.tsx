import { useEffect, useRef } from 'react'
import { chooseLibraryFolder, disconnectLibrary, enableDesktopLibrary, libraryAvailable, syncNow, useLibrary } from '../lib/library/sync'
import { isDesktop } from '../lib/library/backends'
import { useLibrarySync } from '../collab/library'
import { LibrarySyncSection } from '../collab/LibrarySyncSection'
import { useStorageState } from '../lib/storage'
import { VIEWER } from '../lib/mode'
import { HandwritingSetting } from '../hwmath/HandwritingSetting'
import { InkSearchSetting } from '../inktext/InkSearchSetting'
import { PenTest } from './PenTest'
import { MicPicker } from '../audio/MicPicker'
import { AboutSection } from './Updates'
import { BackupSection } from './BackupSection'
import { updateSettings, useSettings, type PenButtonAction, type Settings } from '../lib/settings'

function Choice<K extends keyof Settings>({ name, value, options }: { name: K; value: Settings[K]; options: { value: Settings[K]; label: string }[] }) {
  return (
    <div className="seg" role="radiogroup">
      {options.map((o) => (
        <button key={String(o.value)} role="radio" aria-checked={o.value === value} className={o.value === value ? 'active' : ''} onClick={() => updateSettings({ [name]: o.value } as Partial<Settings>)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

const BUTTON_OPTIONS: { value: PenButtonAction; label: string }[] = [
  { value: 'eraser', label: 'Eraser' },
  { value: 'lasso', label: 'Lasso' },
  { value: 'highlighter', label: 'Highlighter' },
  { value: 'none', label: 'Off' },
]

function Toggle({ name, label, hint }: { name: 'touchDraws' | 'adaptInkToDark'; label: string; hint: string }) {
  const s = useSettings()
  return (
    <label className="setting-toggle">
      <input type="checkbox" checked={s[name]} onChange={(e) => updateSettings({ [name]: e.target.checked })} />
      <span>
        <strong>{label}</strong>
        <small>{hint}</small>
      </span>
    </label>
  )
}

type GestureKey = keyof Settings['gestures']
const GESTURES_DEFAULT: Settings['gestures'] = { circleSelect: true, scratchErase: true, holdShape: true, touchUndo: true, mathWrite: true }

function GestureToggle({ k, label, hint }: { k: GestureKey; label: string; hint: string }) {
  const s = useSettings()
  const g = { ...GESTURES_DEFAULT, ...s.gestures }
  return (
    <label className="setting-toggle">
      <input type="checkbox" checked={g[k]} onChange={(e) => updateSettings({ gestures: { ...GESTURES_DEFAULT, ...s.gestures, [k]: e.target.checked } })} />
      <span>
        <strong>{label}</strong>
        <small>{hint}</small>
      </span>
    </label>
  )
}

function LibrarySection() {
  const lib = useLibrary()
  if (VIEWER || !libraryAvailable()) return null
  const on = lib.status !== 'off'
  return (
    <section>
      <h3>Library folder</h3>
      <div className="setting-row">
        <span className="library-path" title={lib.label}>
          {on ? lib.label : 'Notes are only stored inside the app'}
        </span>
        <div className="seg">
          <button onClick={() => void chooseLibraryFolder()}>{on ? 'Change…' : 'Choose folder…'}</button>
          {on && <button onClick={() => void syncNow()}>Sync now</button>}
          {on && <button onClick={() => window.confirm('Stop saving notes to this folder? Your notes stay in the app, and the files stay in the folder.') && void disconnectLibrary()}>Turn off</button>}
          {!on && isDesktop() && <button onClick={() => void enableDesktopLibrary()}>Use Documents\Marginalia</button>}
        </div>
      </div>
      <p className="setting-hint">
        Every note is saved as a <code>.marginalia</code> file in this folder, and folders in the sidebar are folders on disk. Put it in OneDrive (or Dropbox, Google
        Drive…) to back up your notes and use them on several computers: edits from different devices are merged, not overwritten. Moving or deleting files in
        Explorer moves or deletes the notes (deleted notes stay in <em>Recently deleted</em> for 30 days).
      </p>
      <p className="setting-hint">
        <strong>Sharing with classmates:</strong> share a folder inside this one from OneDrive with <em>Can edit</em>. Each classmate adds it to their OneDrive
        (<em>Add shortcut to My files</em>) and moves the shortcut into their own Marginalia folder. Notes in it are then shared, and everyone&rsquo;s edits merge.
      </p>
    </section>
  )
}

/** Web apps: is this device's copy of the notes safe from the browser clearing it? */
function StorageSection() {
  const st = useStorageState()
  const sync = useLibrarySync()
  if (!st.supported) return null
  return (
    <section>
      <h3>Storage on this device</h3>
      <div className="setting-row">
        <span>
          {st.persisted === null ? 'Checking…' : st.persisted ? '✓ Notes are kept permanently on this device' : '⚠ The browser may clear notes if the device runs low on space'}
        </span>
        {st.usedMB !== null && <span className="setting-hint">{st.usedMB} MB used</span>}
      </div>
      {st.persisted === false && (
        <p className="setting-hint">
          Install the app (Chrome: ⋮ → <em>Add to home screen</em>; Safari: Share → <em>Add to Home Screen</em>) and open it from there; installed apps are normally
          allowed to keep their data. {sync.on ? 'Your notes are also synced, so nothing is lost if this copy is cleared.' : <>Turn on <em>Sync my library</em> so a copy is kept on your other devices too.</>}
        </p>
      )}
      <p className="setting-hint">Notes are saved here as you write and work offline; they sync when you&rsquo;re back online.</p>
    </section>
  )
}

function CollabSection() {
  const s = useSettings()
  const c = s.collab
  const set = (patch: Partial<Settings['collab']>) => updateSettings((cur) => ({ collab: { ...cur.collab, ...patch } }))
  return (
    <section>
      <h3>Live collaboration</h3>
      <div className="setting-row">
        <span>Your name</span>
        <input className="setting-input" value={c.name} placeholder="Shown next to your cursor" onChange={(e) => set({ name: e.target.value })} />
        <input type="color" className="setting-color" value={c.color} onChange={(e) => set({ color: e.target.value })} aria-label="Cursor colour" title="Cursor colour" />
      </div>
      {!VIEWER && (
        <>
          <div className="setting-row">
            <span>Relay address</span>
            <input className="setting-input" value={c.server} placeholder="marginalia-relay.you.workers.dev" spellCheck={false} onChange={(e) => set({ server: e.target.value })} />
          </div>
          <p className="setting-hint">
            To share notes live (note menu ⋯ → <em>Share live</em>), deploy the free relay in <code>sync-server/</code> to your Cloudflare account once (see{' '}
            <code>docs/COLLABORATION.md</code>) and paste its address here. Only needed for sharing: joining a link someone sent you works without it.
          </p>
        </>
      )}
    </section>
  )
}

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useSettings()
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])

  return (
    <dialog ref={ref} className="settings" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="settings-body">
        <header>
          <h2>Settings</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close settings">
            ×
          </button>
        </header>

        <LibrarySection />

        <CollabSection />
        <LibrarySyncSection />
        <StorageSection />

        <section>
          <h3>Appearance</h3>
          <div className="setting-row">
            <span>Theme</span>
            <Choice name="theme" value={s.theme} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </div>
          <div className="setting-row">
            <span>Show page breaks</span>
            <Choice name="showPageBreaks" value={s.showPageBreaks ?? 'on'} options={[{ value: 'on', label: 'On' }, { value: 'rule', label: 'As horizontal rule' }, { value: 'off', label: 'Off' }]} />
          </div>
          <div className="setting-row">
            <span>Page view</span>
            <Choice
              name="pageView"
              value={s.pageView ?? 'off'}
              options={[
                { value: 'off', label: 'Off' },
                { value: 'letter', label: 'Letter' },
                { value: 'legal', label: 'Legal' },
                { value: 'a4', label: 'A4' },
                { value: 'a5', label: 'A5' },
                { value: 'tabloid', label: 'Tabloid' },
              ]}
            />
          </div>
          <p className="setting-hint">Shows the note as sheets of paper, the way it prints: blocks and their ink move whole to the next sheet instead of being cut at a page edge.</p>
          <Toggle name="adaptInkToDark" label="Adapt ink to dark mode" hint="Dark ink is shown light on dark paper. Your strokes keep their real colours." />
        </section>

        {!VIEWER && (
        <section>
            <h3>Equations</h3>
            <div className="setting-row">
              <span>Default typing style</span>
              <Choice name="mathInput" value={s.mathInput} options={[{ value: 'latex', label: 'LaTeX' }, { value: 'visual', label: 'Visual (Word-style)' }]} />
            </div>
            <HandwritingSetting />
            <InkSearchSetting />
            <div className="setting-row">
              <span>When pasting LaTeX</span>
              <Choice name="pasteLatex" value={s.pasteLatex} options={[{ value: 'ask', label: 'Ask' }, { value: 'latex', label: 'Equations' }, { value: 'text', label: 'Plain text' }]} />
            </div>
            <p className="setting-hint">
              You can use both styles in the same note, one per equation. <code>$…$</code> and <code>$$</code> start a LaTeX equation. <kbd>Alt</kbd>+<kbd>=</kbd> (or{' '}
              <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>=</kbd> for a display equation) starts a visual one, where <code>a/b</code>, <code>x^2</code>, <code>sqrt</code>, <code>alpha</code> turn into
              maths as you type, like Word. Each equation remembers its style, and you can switch any time while editing. This setting is the default for equations inserted from the <code>/</code> menu.
            </p>
          </section>
        )}

        {!VIEWER && (
        <section>
            <h3>Pen &amp; touch</h3>
            <div className="setting-row">
              <span>Pen with the text tool</span>
              <Choice name="penInTextMode" value={s.penInTextMode} options={[{ value: 'write', label: 'Writes text' }, { value: 'ink', label: 'Draws' }]} />
            </div>
            <p className="setting-hint">
              <em>Writes text</em>: with the text tool (Ⅰ) selected, handwriting becomes typed text (Windows&rsquo; pen handwriting) and the pen selects text. With a pen,
              highlighter, eraser or lasso selected, the pen always draws and is never turned into text.
            </p>
            <Toggle name="touchDraws" label="Fingers draw" hint="When off, fingers scroll and pinch while an ink tool is selected (recommended with an active pen)." />
            <div className="setting-row">
              <span>Side button</span>
              <Choice name="penButton1" value={s.penButton1} options={BUTTON_OPTIONS} />
            </div>
            <div className="setting-row">
              <span>Second side button</span>
              <Choice name="penButton2" value={s.penButton2} options={BUTTON_OPTIONS} />
            </div>
            <div className="setting-row">
              <span>Eraser button</span>
              <Choice name="penEraser" value={s.penEraser ?? 'eraser'} options={BUTTON_OPTIONS} />
            </div>
            <p className="setting-hint">
              Hold a button while writing to use that tool, then let go to return to your pen. After lassoing, drag the selection with the pen tip. Windows reports
              three kinds of button: the <em>side button</em> (sent as right-click), an <em>extra button</em> (middle click, only some pens; their driver app, e.g. Wacom
              Center, may need to map it) and the <em>eraser</em> (the pen&rsquo;s back end, or a side button the pen sends as eraser). &ldquo;Off&rdquo; leaves the side buttons
              to Windows and makes the eraser work like the tip. Not sure which is which? Test your pen:
            </p>
            <PenTest />
            <h4 className="setting-sub">Gestures</h4>
            <GestureToggle k="circleSelect" label="Circle to select" hint="Draw a loop around ink with the pen to select it (the loop disappears). Undo brings the loop back as ink." />
            <GestureToggle k="scratchErase" label="Scratch to erase" hint="Scribble back and forth over ink to erase the strokes you cross. Undo brings them back." />
            <GestureToggle k="mathWrite" label="√ to write an equation" hint="Draw a square-root sign (√) with its bar and hold the pen still at the end: an equation starts there and opens in handwriting mode, so you can write the maths and have it turned into a formula." />
            <GestureToggle k="holdShape" label="Hold to snap shapes" hint="Draw a line, circle or rectangle and hold the pen still before lifting: it becomes a clean straight line, ellipse or rectangle." />
            <GestureToggle k="touchUndo" label="Finger taps undo / redo" hint="Tap with two fingers to undo, three fingers to redo (touch screens)." />
            <div className="setting-row">
              <span>Toolbar position</span>
              <Choice name="toolbarPosition" value={s.toolbarPosition} options={[{ value: 'top', label: 'Top' }, { value: 'bottom', label: 'Bottom' }, { value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }]} />
            </div>
          </section>
        )}

        {!VIEWER && (
          <section>
            <h3>Audio recording</h3>
            <div className="setting-row">
              <span>Microphone</span>
              <MicPicker />
            </div>
            <div className="setting-row">
              <span>Fade in notes while playing</span>
              <Choice name="audioFade" value={s.audioFade} options={[{ value: true, label: 'On' }, { value: false, label: 'Off' }]} />
            </div>
            <p className="setting-hint">Used by 🎙 (record a lecture linked to your notes). Speak while testing: the bar should move. If the chosen microphone is unplugged, the default one records.</p>
          </section>
        )}

        {!VIEWER && (
        <section>
            <h3>Code</h3>
            <p className="setting-hint">
              Python runs on your device in a bundled interpreter (Pyodide). Packages such as numpy, scipy, sympy and matplotlib download once, the first time you import them. JavaScript runs in a sandboxed worker. Output appears in the Output panel and is never saved into the note.
            </p>
          </section>
        )}
        {!VIEWER && <BackupSection />}
        <AboutSection />
      </div>
    </dialog>
  )
}
