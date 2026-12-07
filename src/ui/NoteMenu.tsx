import type { Editor } from '@tiptap/react'
import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { exportMarkdown } from '../export/markdown'
import { printNote } from '../export/print'
import { PAPERS } from '../editor/pageView'
import { updateSettings, useSettings } from '../lib/settings'

/** The ⋯ menu at the top right of a note: export (and later, publish). */
export function NoteMenu({ editor, doc, title, pageRef, onPublish, onShare, onHistory }: { editor: Editor | null; doc: Y.Doc | null; title: string; pageRef: React.RefObject<HTMLDivElement | null>; onPublish?: () => void; onShare?: () => void; onHistory?: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const settings = useSettings()
  const pageView = settings.pageView ?? 'off'
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', close, true)
    return () => window.removeEventListener('pointerdown', close, true)
  }, [open])

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setOpen(false)
    setBusy(label)
    try {
      await fn()
    } catch (e) {
      console.error(e)
      window.alert(`${label} failed: ${e instanceof Error ? e.message : e}`)
    } finally {
      setBusy(null)
    }
  }

  const ready = !!editor && !!doc && !!pageRef.current
  return (
    <div className="note-menu" ref={ref}>
      <button className="note-menu-btn" onClick={() => setOpen((o) => !o)} disabled={!ready} title="Export or publish this note" aria-haspopup="menu" aria-expanded={open}>
        {busy ? <span className="spinner" aria-label={busy} /> : '⋯'}
      </button>
      {open && ready && (
        <div className="note-menu-pop" role="menu">
          {onShare && (
            <button
              role="menuitem"
              onClick={() => {
                setOpen(false)
                onShare()
              }}
            >
              <strong>Share live…</strong>
              <small>Edit together in real time, with a link</small>
            </button>
          )}
          {onHistory && (
            <button
              role="menuitem"
              onClick={() => {
                setOpen(false)
                onHistory()
              }}
            >
              <strong>Version history…</strong>
              <small>See and restore earlier versions of this note</small>
            </button>
          )}
          {onPublish && (
            <button
              role="menuitem"
              onClick={() => {
                setOpen(false)
                onPublish()
              }}
            >
              <strong>Publish to website…</strong>
              <small>Share this note as a web page (free hosting)</small>
            </button>
          )}
          <div className="note-menu-pages" role="group" aria-label="Page view">
            <strong>Page view</strong>
            <small>See the note as sheets of paper, as it prints</small>
            <div className="seg">
              {(['off', ...Object.keys(PAPERS)] as (typeof pageView)[]).map((p) => (
                <button key={p} className={p === pageView ? 'active' : ''} aria-pressed={p === pageView} onClick={() => updateSettings({ pageView: p })}>
                  {p === 'off' ? 'Off' : PAPERS[p as keyof typeof PAPERS].label}
                </button>
              ))}
            </div>
          </div>
          <button role="menuitem" onClick={() => run('PDF export', () => printNote(pageRef.current!, doc!))}>
            <strong>Export PDF…</strong>
            <small>{pageView === 'off' ? 'Letter pages' : `${PAPERS[pageView].label} pages, as in page view`}, ink included (choose “Save as PDF”)</small>
          </button>
          <button role="menuitem" onClick={() => run('Markdown export', () => exportMarkdown(editor!, doc!, title))}>
            <strong>Export Markdown…</strong>
            <small>.md with LaTeX; drawings, graphs and slides as images</small>
          </button>
        </div>
      )}
    </div>
  )
}
