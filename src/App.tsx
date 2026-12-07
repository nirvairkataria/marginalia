import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { newCanvasId } from './editor/canvasBlock'
import { NoteEditor } from './editor/NoteEditor'
import { handleInkKeys } from './ink/input'
import { InkOverlay } from './ink/InkOverlay'
import { redo, undo } from './ink/undo'
import { usePageZoom } from './ui/usePageZoom'
import { activeTool, useSettings } from './lib/settings'
import { InkToolbar } from './ui/InkToolbar'
import { NoteMenu } from './ui/NoteMenu'
import { startInkSearch } from './inktext/indexer'
import { TEMPLATES } from './editor/templates'
import { VersionHistory } from './ui/VersionHistory'
import { startVersioning } from './lib/versions'
import { OutlinePanel } from './ui/OutlinePanel'
import { PublishDialog } from './publish/PublishDialog'
import { OutputPanel } from './ui/OutputPanel'
import { SettingsDialog } from './ui/SettingsDialog'
import { Sidebar } from './ui/Sidebar'
import { importFiles, IMPORT_ACCEPT } from './lib/importers'
import { openNoteFiles, NOTE_FILE_ACCEPT } from './lib/libraryImport'
import { startLibrary } from './lib/library/sync'
import { isViewOnly, joinFromAddress, joinShared, startBackgroundLiveSync, useLiveProvider, useLiveReady } from './collab/live'
import { joinLibraryFromAddress, startLibrarySync, useLibraryNoteProvider, useLibrarySync } from './collab/library'
import { LivePresence } from './collab/LivePresence'
import { ShareDialog } from './collab/ShareDialog'
import { closeCanvasFullscreen } from './editor/canvasFullscreen'
import { VIEWER } from './lib/mode'
import { InkSelectionMenu } from './ui/InkSelectionMenu'
import { RecordingButton } from './ui/RecordingBar'
import { TextBar } from './ui/TextBar'
import { UpdateBanner } from './ui/Updates'
import { createNote, ensureFirstNote, trashNote, useNoteDoc, useNotes, type NoteMeta } from './lib/notes'

/**
 * The page is an infinite vertical strip with a FIXED width. Fixed width means
 * text never reflows when the window resizes, which keeps future ink
 * annotations anchored exactly where they were drawn and lets the mobile
 * viewer render notes identically (just zoomed). 816 CSS px = 8.5in at 96dpi,
 * so a later PDF export can slice the strip into Letter pages cleanly.
 */
export const PAGE_WIDTH = 816

const LAST_NOTE_KEY = 'marginalia:lastNote'

function readLastNote(): string | null {
  try {
    return localStorage.getItem(LAST_NOTE_KEY)
  } catch {
    return null
  }
}

function writeLastNote(id: string) {
  try {
    localStorage.setItem(LAST_NOTE_KEY, id)
  } catch {
    /* storage unavailable: not important */
  }
}

export default function App() {
  const notes = useNotes()
  const settings = useSettings()
  const [ready, setReady] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 720)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [publishOpen, setPublishOpen] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const { scrollerRef, zoom, userZoom, resetZoom } = usePageZoom(PAGE_WIDTH)
  const pageRef = useRef<HTMLDivElement>(null)
  const ydoc = useNoteDoc(activeId)
  const activeMeta = notes.find((n) => n.id === activeId)
  const live = useLiveProvider(activeMeta, ydoc)
  const libSync = useLibrarySync()
  const libLive = useLibraryNoteProvider(activeMeta, ydoc)
  // Cursors come from the classmates' share if there is one, else from your other devices.
  const editorLive = live ?? (activeMeta?.share ? null : libLive)
  const liveReady = useLiveReady(!!activeMeta?.share || libSync.on, ydoc, activeMeta?.share ? live : libLive)
  const viewOnly = isViewOnly(activeMeta)
  const [shareOpen, setShareOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  // Outline panel (headings and numbered equations), remembered on this device.
  const [outlineOpen, setOutlineOpenState] = useState(() => {
    try {
      return localStorage.getItem('marginalia:outline') === '1'
    } catch {
      return false
    }
  })
  const setOutlineOpen = (open: boolean) => {
    setOutlineOpenState(open)
    try {
      localStorage.setItem('marginalia:outline', open ? '1' : '0')
    } catch {
      /* this session only */
    }
  }
  const inkTool = activeTool(settings)

  useEffect(() => {
    ensureFirstNote().then(() => {
      setReady(true)
      if (!VIEWER) void startLibrary()
      startBackgroundLiveSync()
      startLibrarySync()
      startInkSearch()
      startVersioning()
    })
    // Opened from a share link (…/#join=…): join the note and show it.
    const join = () =>
      void joinLibraryFromAddress()
        .then(() => joinFromAddress())
        .then((id) => id && setActiveId(id))
        .catch((e) => window.alert(e instanceof Error ? e.message : String(e)))
    join()
    window.addEventListener('hashchange', join)
    return () => window.removeEventListener('hashchange', join)
  }, [])

  /** Paste a share link someone sent you. */
  const joinPrompt = async () => {
    const link = window.prompt('Paste the share link someone sent you:')
    if (!link?.trim()) return
    try {
      setActiveId(await joinShared(link))
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e))
    }
  }


  // Keep a valid note selected.
  useEffect(() => {
    if (!ready) return
    if (activeId && notes.some((n) => n.id === activeId)) return
    const last = readLastNote()
    const pick = notes.find((n) => n.id === last) ?? notes[0]
    setActiveId(pick ? pick.id : createNote().id)
  }, [ready, notes, activeId])

  useEffect(() => {
    if (activeId) writeLastNote(activeId)
    return () => closeCanvasFullscreen()
  }, [activeId])

  // Ink shortcuts, and undo/redo when focus is outside the text editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (handleInkKeys(e)) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      const inText = (e.target as HTMLElement | null)?.closest?.('.ProseMirror, input, textarea, math-field')
      if (inText || !(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) undo()
      else if (k === 'y' || (k === 'z' && e.shiftKey)) redo()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const handleDelete = async (note: NoteMeta) => {
    // Undoable: the note goes to "Recently deleted" in the sidebar for 30 days.
    if (note.id === activeId) setActiveId(null)
    trashNote(note.id)
  }

  const insertCanvas = useCallback(() => {
    editor?.chain().focus().insertContent([{ type: 'canvasBlock', attrs: { id: newCanvasId() } }, { type: 'paragraph' }]).run()
  }, [editor])

  /** Viewer: open note files (from OneDrive, Files…) and show the most recent. */
  const openFiles = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = NOTE_FILE_ACCEPT
    input.onchange = async () => {
      if (!input.files?.length) return
      const r = await openNoteFiles([...input.files])
      if (r.lastId) setActiveId(r.lastId)
      if (!r.added && !r.updated) window.alert('No Marginalia notes found in those files. Choose the .marginalia files from your library folder, or a .zip of it.')
    }
    input.click()
  }

  // Windows (and Android) turn pen writing over editable text into typed text unless
  // touch-action says otherwise: switch that off whenever the pen is meant to ink.
  const penInks = !!inkTool || settings.penInTextMode === 'ink'
  const pageClass = ['page', inkTool ? `ink-active ink-${inkTool.kind}` : '', inkTool && settings.touchDraws ? 'touch-draws' : '', penInks ? 'no-handwriting' : ''].filter(Boolean).join(' ')

  return (
    <div className={`app${sidebarOpen ? '' : ' sidebar-collapsed'}${VIEWER ? ' viewer' : ''} pb-${settings.showPageBreaks ?? 'on'}`}>
      <Sidebar
        notes={notes}
        activeId={activeId}
        onSelect={(id) => {
          setActiveId(id)
          if (window.innerWidth <= 720) setSidebarOpen(false) // phones: show the note
        }}
        onCreate={VIEWER ? undefined : (folder, template) => setActiveId(createNote({ folder, ...(template ? { title: TEMPLATES.find((t) => t.id === template)?.title ?? 'Untitled', seed: `template:${template}` as const } : {}) }).id)}
        onOpenFiles={VIEWER ? openFiles : undefined}
        onImport={VIEWER ? undefined : (folder, files) => {
          const run = async (list: File[]) => {
            const id = await importFiles(list, folder, editor)
            if (id) setActiveId(id)
          }
          if (files) return void run(files)
          const input = document.createElement('input')
          input.type = 'file'
          input.multiple = true
          input.accept = IMPORT_ACCEPT
          input.onchange = () => input.files?.length && void run([...input.files])
          input.click()
        }}
        onDelete={handleDelete}
        onJoin={joinPrompt}
        onSettings={() => setSettingsOpen(true)}
      />
      <main className="workspace">
        <div className={`workspace-main tb-${settings.toolbarPosition}`}>
          <button
            className="sidebar-toggle"
            onClick={() => setSidebarOpen((o) => !o)}
            aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          >
            ☰
          </button>
          {!VIEWER && !viewOnly && <InkToolbar onInsertCanvas={insertCanvas} />}
          {!VIEWER && !viewOnly && !inkTool && editor && <TextBar editor={editor} position={settings.toolbarPosition} />}
          <div className="note-top-right">
            {!VIEWER && !viewOnly && <RecordingButton doc={ydoc} />}
            {activeMeta?.share && <LivePresence provider={live} onClick={VIEWER ? undefined : () => setShareOpen(true)} />}
            <button className={`outline-btn${outlineOpen ? ' active' : ''}`} title="Outline: headings and numbered equations" aria-pressed={outlineOpen} onClick={() => setOutlineOpen(!outlineOpen)}>
              ☷
            </button>
            <NoteMenu
              editor={editor}
              doc={ydoc}
              title={activeMeta?.title ?? 'Note'}
              pageRef={pageRef}
              onPublish={VIEWER ? undefined : () => setPublishOpen(true)}
              onShare={VIEWER ? undefined : () => setShareOpen(true)}
              onHistory={VIEWER || viewOnly ? undefined : () => setHistoryOpen(true)}
            />
          </div>
          {outlineOpen && editor && <OutlinePanel editor={editor} onClose={() => setOutlineOpen(false)} />}
          {Math.abs(userZoom - 1) > 0.01 && (
            <button className="zoom-pill" title="Back to 100% (Ctrl+0)" onClick={resetZoom}>
              {Math.round(userZoom * 100)}%
            </button>
          )}
          <div className="scroller" ref={scrollerRef}>
            <div className={pageClass} ref={pageRef} style={{ width: PAGE_WIDTH, zoom }}>
              {activeId && ydoc && liveReady ? (
                <>
                  <NoteEditor key={activeId} noteId={activeId} ydoc={ydoc} onReady={setEditor} live={editorLive} readOnly={viewOnly} />
                  <InkOverlay key={`ink-${activeId}`} doc={ydoc} editor={editor} pageRef={pageRef} readOnly={viewOnly} />
                </>
              ) : (
                <div className="page-loading" />
              )}
            </div>
          </div>
        </div>
        {!VIEWER && <OutputPanel />}
      </main>
      {!VIEWER && <UpdateBanner />}
      {!VIEWER && !viewOnly && <InkSelectionMenu />}
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      {!VIEWER && <VersionHistory open={historyOpen} onClose={() => setHistoryOpen(false)} noteId={activeId} />}
      {!VIEWER && <ShareDialog open={shareOpen} onClose={() => setShareOpen(false)} note={activeMeta} live={live} onOpenSettings={() => (setShareOpen(false), setSettingsOpen(true))} />}
      {!VIEWER && <PublishDialog open={publishOpen} onClose={() => setPublishOpen(false)} noteId={activeId} page={pageRef.current} doc={ydoc} />}
    </div>
  )
}
