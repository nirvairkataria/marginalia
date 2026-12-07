import { EditorContent, useEditor } from '@tiptap/react'
import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { editorExtensions } from '../editor/extensions'
import { InkOverlay } from '../ink/InkOverlay'
import { getOpenDoc } from '../lib/notes'
import { listVersions, loadVersion, onVersionsChange, restoreInto, saveVersion, type VersionMeta } from '../lib/versions'

/** A version, read-only: text and blocks, with the page's ink. */
function Preview({ doc }: { doc: Y.Doc }) {
  const pageRef = useRef<HTMLDivElement>(null)
  const editor = useEditor({ extensions: editorExtensions(doc), editable: false, editorProps: { attributes: { class: 'prose' } } }, [doc])
  return (
    <div className="page version-page" ref={pageRef}>
      <EditorContent editor={editor} className="editor-host" />
      <InkOverlay doc={doc} editor={editor} pageRef={pageRef} readOnly />
    </div>
  )
}

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** Version history of the open note: browse earlier copies, restore one. */
export function VersionHistory({ open, onClose, noteId }: { open: boolean; onClose: () => void; noteId: string | null }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [versions, setVersions] = useState<VersionMeta[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [doc, setDoc] = useState<Y.Doc | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])

  useEffect(() => {
    if (!open || !noteId) return
    const refresh = () =>
      void listVersions(noteId).then((list) => {
        setVersions(list)
        setSelected((cur) => cur ?? list[0]?.key ?? null)
      })
    refresh()
    const off = onVersionsChange((id) => id === noteId && refresh())
    return () => {
      off()
    }
  }, [open, noteId])

  useEffect(() => {
    if (!selected) return setDoc(null)
    let cancelled = false
    let loaded: Y.Doc | null = null
    setError('')
    loadVersion(selected).then(
      (d) => {
        loaded = d
        if (!cancelled) setDoc(d)
      },
      (e) => !cancelled && setError(String(e instanceof Error ? e.message : e)),
    )
    return () => {
      cancelled = true
      loaded?.destroy()
    }
  }, [selected])

  const close = () => {
    setSelected(null)
    onClose()
  }

  const restore = async () => {
    const live = noteId ? getOpenDoc(noteId) : undefined
    if (!live || !doc || !noteId) return
    setBusy(true)
    try {
      // Keep the current state as a version first, so a restore can be undone.
      await saveVersion(noteId, live, 'Before restoring')
      restoreInto(live, doc)
      close()
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setBusy(false)
    }
  }

  // A day heading above the first version of each day.
  const heads = versions.map((v, i) => i === 0 || day(v.at) !== day(versions[i - 1].at))
  return (
    <dialog ref={ref} className="settings versions-dialog" onClose={close} onClick={(e) => e.target === ref.current && close()}>
      <div className="versions-body">
        <header>
          <h2>Version history</h2>
          <button className="icon-btn" onClick={close} aria-label="Close">
            ×
          </button>
        </header>
        <div className="versions-main">
          <ul className="versions-list">
            {versions.length === 0 && <li className="setting-hint">No earlier versions yet: a copy is kept every 10 minutes while you edit.</li>}
            {versions.map((v, i) => {
              return (
                <li key={v.key}>
                  {heads[i] && <div className="versions-day">{day(v.at)}</div>}
                  <button className={`versions-item${v.key === selected ? ' active' : ''}`} onClick={() => setSelected(v.key)}>
                    <span>{time(v.at)}</span>
                    {i === 0 && <small>latest copy</small>}
                    {v.label && <small>{v.label}</small>}
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="versions-preview">{error ? <p className="setting-hint">{error}</p> : doc ? <Preview key={selected!} doc={doc} /> : null}</div>
        </div>
        <footer>
          <small className="setting-hint">Kept on this device. Restoring keeps the current version in this list too.</small>
          <div className="seg">
            <button onClick={close}>Close</button>
            <button className="primary" disabled={!doc || busy} onClick={() => void restore()}>
              Restore this version
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  )
}
