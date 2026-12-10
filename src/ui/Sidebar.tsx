import { TEMPLATES } from '../editor/templates'
import { useEffect, useMemo, useRef, useState } from 'react'
import { chooseLibraryFolder, libraryAvailable, reconnectLibrary, syncNow, useLibrary } from '../lib/library/sync'
import { useLibrarySync } from '../collab/library'
import { VIEWER } from '../lib/mode'
import { childFolders, createFolder, deleteFolder, deleteNote, folderMeta, moveNote, placeFolder, renameFolder, restoreNote, searchNotes, setFolderColor, setPinned, TRASH_DAYS, useFolders, useTrashed, type NoteMeta } from '../lib/notes'
import { FolderIcon, RowMenu } from './SidebarMenu'
import { setRunnerOpen, useRunner } from '../runner/runner'
import { GearIcon, TerminalIcon } from './icons'

/**
 * Notes sidebar: search; pinned and recent notes; a tree of colour-coded
 * folders (real folders in the library on disk) that you can reorder and nest
 * by dragging or from each folder's ⋯ menu; notes not in a folder; and the
 * library's save status.
 */

interface Props {
  notes: NoteMeta[]
  activeId: string | null
  onSelect: (id: string) => void
  onCreate?: (folder: string, template?: string) => void
  /** Viewer: open .marginalia files / a library .zip */
  onOpenFiles?: () => void
  onDelete: (note: NoteMeta) => void
  /** Join a note someone shared live (paste a link) */
  onJoin?: () => void
  onSettings: () => void
  onImport?: (folder: string, files?: File[]) => void
}

const COLLAPSED_KEY = 'marginalia:collapsedFolders'
const SORT_KEY = 'marginalia:sortNotes'

function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]'))
  } catch {
    return new Set()
  }
}

export function relativeTime(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000)
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.round(h / 24)
  if (d < 7) return `${d}d ago`
  return new Date(ts).toLocaleDateString()
}

const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

export function Sidebar({ notes, activeId, onSelect, onCreate, onDelete, onSettings, onImport, onOpenFiles, onJoin }: Props) {
  const folders = useFolders()
  const runnerOpen = useRunner().open
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  const [editing, setEditing] = useState<{ mode: 'new' | 'rename'; path: string } | null>(null)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const [currentFolder, setCurrentFolder] = useState('')
  const [sortBy, setSortByState] = useState<'recent' | 'name'>(() => (localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'recent'))
  const setSortBy = (v: 'recent' | 'name') => {
    setSortByState(v)
    try {
      localStorage.setItem(SORT_KEY, v)
    } catch {
      /* this session only */
    }
  }
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]))
    } catch {
      /* ignore */
    }
  }, [collapsed])

  // Ctrl+Shift+F / Ctrl+K focuses search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && ((e.shiftKey && e.key.toLowerCase() === 'f') || e.key.toLowerCase() === 'k')) {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hits = useMemo(() => (query.trim() ? searchNotes(query) : []), [query, notes])

  const byFolder = useMemo(() => {
    const m = new Map<string, NoteMeta[]>()
    for (const n of notes) {
      const f = n.folder ?? ''
      if (!m.has(f)) m.set(f, [])
      m.get(f)!.push(n)
    }
    return m
  }, [notes])

  const countIn = (path: string) => notes.filter((n) => (n.folder ?? '') === path || (n.folder ?? '').startsWith(`${path}/`)).length

  const toggle = (path: string) =>
    setCollapsed((c) => {
      const n = new Set(c)
      if (n.has(path)) n.delete(path)
      else n.add(path)
      return n
    })

  const dropProps = (folder: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('application/x-marginalia-note') && !e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      setDragOver(folder)
    },
    onDragLeave: () => setDragOver((d) => (d === folder ? null : d)),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData('application/x-marginalia-note')
      setDragOver(null)
      if (id) {
        e.stopPropagation()
        moveNote(id, folder)
      } else if (e.dataTransfer.files.length && onImport) {
        e.preventDefault()
        e.stopPropagation()
        onImport(folder, [...e.dataTransfer.files])
      }
    },
  })

  // Folder being dragged (dataTransfer can't be read until the drop).
  const dragFolder = useRef<string | null>(null)
  const colorOf = (folder: string | undefined) => (folder ? folderMeta(folder).color : undefined) ?? null
  /** A note's folder colour, or its closest coloured parent's. */
  const inheritedColor = (folder: string | undefined): string | null => {
    let f = folder ?? ''
    while (f) {
      const c = colorOf(f)
      if (c) return c
      f = parentOf(f)
    }
    return null
  }

  const sortNotes = (list: NoteMeta[]) => (sortBy === 'name' ? [...list].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })) : list)

  const moveTargets = (exclude?: string) =>
    ['', ...folders].filter((f) => exclude === undefined || (f !== exclude && !f.startsWith(`${exclude}/`) && f !== parentOf(exclude)))

  const noteRow = (note: NoteMeta, opts: { snippet?: string; showFolder?: boolean } = {}) => {
    const color = inheritedColor(note.folder)
    return (
      <div
        key={note.id}
        className={`note-row${note.id === activeId ? ' active' : ''}`}
        style={color ? ({ '--folder': color } as React.CSSProperties) : undefined}
        draggable
        onDragStart={(e) => {
          dragFolder.current = null
          e.dataTransfer.setData('application/x-marginalia-note', note.id)
          e.dataTransfer.effectAllowed = 'move'
        }}
      >
        <button className="note-open" onClick={() => onSelect(note.id)}>
          <span className="note-title">
            {note.pinned && opts.showFolder === undefined && (
              <span className="pin-mark" title="Pinned" aria-label="Pinned">
                📌
              </span>
            )}
            {note.publish && (
              <span className="published-dot" title="Published on your website">
                🌐
              </span>
            )}
            {note.title}
          </span>
          <span className="note-sub">
            {opts.showFolder && note.folder ? (
              <span className="note-folder-tag">
                <span className="folder-dot" style={{ background: color ?? 'var(--ink-faint)' }} />
                {leaf(note.folder)}
              </span>
            ) : null}
            {opts.snippet !== undefined ? <span className="note-snippet">{highlight(opts.snippet)}</span> : <span className="note-time">{relativeTime(note.updatedAt)}</span>}
          </span>
        </button>
        {!VIEWER && (
          <RowMenu
            label={`Note “${note.title}”`}
            items={[
              { label: note.pinned ? 'Unpin' : 'Pin to the top', icon: '📌', onClick: () => setPinned(note.id, !note.pinned) },
              {
                heading: 'Move to',
                list: moveTargets().filter((f) => f !== (note.folder ?? '')).map((f) => ({ label: f ? leaf(f) : 'Top level (no folder)', depth: f ? f.split('/').length - 1 : 0, color: f ? inheritedColor(f) : null, onClick: () => moveNote(note.id, f) })),
              },
              { sep: true },
              { label: 'Delete', icon: '🗑', danger: true, onClick: () => onDelete(note) },
            ]}
          />
        )}
        {VIEWER && (
          <button className="note-delete" title="Delete note" aria-label={`Delete ${note.title}`} onClick={() => onDelete(note)}>
            ×
          </button>
        )}
      </div>
    )
  }

  const folderEditor = (mode: 'new' | 'rename', path: string) => (
    <FolderNameInput
      key={`edit-${mode}-${path}`}
      initial={mode === 'rename' ? leaf(path) : ''}
      onDone={(name) => {
        setEditing(null)
        if (!name) return
        if (mode === 'new') {
          const created = createFolder(path ? `${path}/${name}` : name)
          setCollapsed((c) => {
            const n = new Set(c)
            n.delete(path)
            return n
          })
          setCurrentFolder(created)
        } else {
          const parent = parentOf(path)
          renameFolder(path, parent ? `${parent}/${name}` : name)
        }
      }}
    />
  )

  // Drop zones on a folder row: top edge = before it, bottom edge = after it, middle = into it.
  const [drop, setDrop] = useState<{ path: string; zone: 'before' | 'into' | 'after' } | null>(null)
  const folderDrop = (path: string) => ({
    onDragOver: (e: React.DragEvent) => {
      const types = e.dataTransfer.types
      const isFolder = types.includes('application/x-marginalia-folder')
      if (!isFolder && !types.includes('application/x-marginalia-note') && !types.includes('Files')) return
      const src = dragFolder.current
      if (isFolder && src && (path === src || path.startsWith(`${src}/`))) return // not into itself
      e.preventDefault()
      e.stopPropagation()
      let zone: 'before' | 'into' | 'after' = 'into'
      if (isFolder) {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
        const y = (e.clientY - r.top) / r.height
        zone = y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'into'
      }
      setDrop({ path, zone })
      setDragOver(path)
    },
    onDragLeave: () => {
      setDrop((d) => (d?.path === path ? null : d))
      setDragOver((d) => (d === path ? null : d))
    },
    onDrop: (e: React.DragEvent) => {
      const zone = drop?.path === path ? drop.zone : 'into'
      setDrop(null)
      setDragOver(null)
      const note = e.dataTransfer.getData('application/x-marginalia-note')
      const folder = e.dataTransfer.getData('application/x-marginalia-folder')
      e.preventDefault()
      e.stopPropagation()
      if (note) moveNote(note, path)
      else if (folder) {
        if (zone === 'into') {
          placeFolder(folder, path)
          setCollapsed((c) => {
            const n = new Set(c)
            n.delete(path)
            return n
          })
        } else {
          const siblings = childFolders(folders, parentOf(path)).filter((f) => f !== folder)
          const before = zone === 'before' ? path : (siblings[siblings.indexOf(path) + 1] ?? null)
          placeFolder(folder, parentOf(path), before)
        }
      } else if (e.dataTransfer.files.length && onImport) onImport(path, [...e.dataTransfer.files])
      dragFolder.current = null
    },
  })

  const moveFolderBy = (path: string, step: -1 | 1) => {
    const parent = parentOf(path)
    const siblings = childFolders(folders, parent)
    const i = siblings.indexOf(path)
    const j = i + step
    if (i < 0 || j < 0 || j >= siblings.length) return
    placeFolder(path, parent, step < 0 ? siblings[j] : (siblings[j + 1] ?? null))
  }

  const renderFolder = (path: string): React.ReactNode => {
    const children = childFolders(folders, path)
    const isOpen = !collapsed.has(path)
    const own = sortNotes(byFolder.get(path) ?? [])
    const color = inheritedColor(path)
    const ownColor = colorOf(path)
    const siblings = childFolders(folders, parentOf(path))
    const idx = siblings.indexOf(path)
    const zone = drop?.path === path ? drop.zone : null
    return (
      <div key={`f-${path}`} className="folder-group" style={color ? ({ '--folder': color } as React.CSSProperties) : undefined}>
        {editing?.mode === 'rename' && editing.path === path ? (
          folderEditor('rename', path)
        ) : (
          <div
            className={`folder-row${zone ? ` drop-${zone}` : ''}${currentFolder === path ? ' current' : ''}`}
            draggable={!VIEWER}
            onDragStart={(e) => {
              dragFolder.current = path
              e.dataTransfer.setData('application/x-marginalia-folder', path)
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragEnd={() => {
              dragFolder.current = null
              setDrop(null)
            }}
            {...folderDrop(path)}
          >
            <button
              className="folder-open"
              onClick={() => {
                toggle(path)
                setCurrentFolder(path)
              }}
              aria-expanded={isOpen}
            >
              <span className={`chev${isOpen ? ' open' : ''}`}>›</span>
              <FolderIcon color={color} open={isOpen} />
              <span className="folder-name">{leaf(path)}</span>
              <span className="folder-count">{countIn(path)}</span>
            </button>
            {onCreate && (
              <RowMenu
                label={`Folder “${leaf(path)}”`}
                items={[
                  { label: 'New note here', icon: '＋', onClick: () => onCreate(path) },
                  { label: 'New folder inside', icon: '📁', onClick: () => (setCollapsed((c) => new Set([...c].filter((x) => x !== path))), setEditing({ mode: 'new', path })) },
                  { label: 'Rename', icon: '✎', onClick: () => setEditing({ mode: 'rename', path }) },
                  { colors: true, value: ownColor, onPick: (c) => setFolderColor(path, c) },
                  { sep: true },
                  ...(idx > 0 ? [{ label: 'Move up', icon: '↑', onClick: () => moveFolderBy(path, -1) }] : []),
                  ...(idx >= 0 && idx < siblings.length - 1 ? [{ label: 'Move down', icon: '↓', onClick: () => moveFolderBy(path, 1) }] : []),
                  {
                    heading: 'Move into',
                    list: moveTargets(path).map((f) => ({ label: f ? leaf(f) : 'Top level', depth: f ? f.split('/').length - 1 : 0, color: f ? inheritedColor(f) : null, onClick: () => placeFolder(path, f) })),
                  },
                  { sep: true },
                  {
                    label: 'Delete folder',
                    icon: '🗑',
                    danger: true,
                    onClick: () => {
                      if (window.confirm(`Delete the folder “${leaf(path)}”? Its notes move to ${parentOf(path) ? `“${leaf(parentOf(path))}”` : 'the top level'}.`)) deleteFolder(path)
                    },
                  },
                ]}
              />
            )}
          </div>
        )}
        {isOpen && (children.length > 0 || own.length > 0 || (editing?.mode === 'new' && editing.path === path)) && (
          <div className="folder-children">
            {editing?.mode === 'new' && editing.path === path && folderEditor('new', path)}
            {children.map((c) => renderFolder(c))}
            {own.map((n) => noteRow(n))}
          </div>
        )}
      </div>
    )
  }

  const topFolders = childFolders(folders, '')
  const rootNotes = sortNotes(byFolder.get('') ?? [])
  const pinned = notes.filter((n) => n.pinned)
  const recent = [...notes].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4)

  const section = (id: string, title: string, body: React.ReactNode, extra?: React.ReactNode, props: React.HTMLAttributes<HTMLDivElement> = {}) => {
    const open = !collapsed.has(`#${id}`)
    return (
      <section className={`side-section side-${id}`} {...props}>
        <div className="side-head">
          <button className="side-toggle" onClick={() => toggle(`#${id}`)} aria-expanded={open}>
            <span className={`chev${open ? ' open' : ''}`}>›</span>
            {title}
          </button>
          {extra}
        </div>
        {open && body}
      </section>
    )
  }

  return (
    <aside
      className="sidebar"
      onDragOver={(e) => {
        if (onImport && e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        if (!onImport || !e.dataTransfer.files.length) return
        e.preventDefault()
        onImport(dragOver ?? currentFolder, [...e.dataTransfer.files])
      }}
    >
      <div className="brand">
        <span className="brand-mark" aria-hidden>
          ✎
        </span>
        Marginalia
      </div>
      <div className="search-box">
        <input ref={searchRef} type="search" placeholder={VIEWER ? 'Search notes' : 'Search notes (Ctrl+K)'} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
      </div>
      {onOpenFiles ? (
        <div className="sidebar-actions">
          {onJoin && (
            <button className="icon-action" title="Open a share link someone sent you" onClick={onJoin}>
              ⇄
            </button>
          )}
          <button className="new-note" onClick={onOpenFiles} title="Open .marginalia notes (or a .zip of your library) from OneDrive, Files…">
            <span aria-hidden>⇪</span> Open notes
          </button>
        </div>
      ) : (
        <div className="sidebar-actions">
          <div className="new-note-group">
            <button className="new-note" onClick={() => onCreate?.(currentFolder)} title={currentFolder ? `New note in “${currentFolder}”` : 'New note'}>
              <span aria-hidden>＋</span> New note
            </button>
            <button className={`new-note-more${templatesOpen ? ' active' : ''}`} title="New note from a template" aria-haspopup="menu" aria-expanded={templatesOpen} onClick={() => setTemplatesOpen((o) => !o)}>
              ▾
            </button>
            {templatesOpen && (
              <div className="template-menu" role="menu" onMouseLeave={() => setTemplatesOpen(false)}>
                {TEMPLATES.map((t) => (
                  <button
                    key={t.id}
                    role="menuitem"
                    onClick={() => {
                      setTemplatesOpen(false)
                      onCreate?.(currentFolder, t.id)
                    }}
                  >
                    <strong>{t.name}</strong>
                    <small>{t.description}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
          {onJoin && (
            <button className="icon-action" title="Join a note someone shared with you (paste the link)" onClick={onJoin}>
              ⇄
            </button>
          )}
          {onImport && (
            <button className="icon-action" title="Import Markdown files, PDFs or images (or drop them here)" onClick={() => onImport(currentFolder)}>
              ⇪
            </button>
          )}
        </div>
      )}
      {currentFolder && !query.trim() && (
        <div className="current-folder" style={colorOf(currentFolder) ? ({ '--folder': inheritedColor(currentFolder) } as React.CSSProperties) : undefined}>
          New notes go in <FolderIcon color={inheritedColor(currentFolder)} /> <strong>{leaf(currentFolder)}</strong>
          <button onClick={() => setCurrentFolder('')} title="New notes at the top level" aria-label="Clear">
            ×
          </button>
        </div>
      )}

      <nav className="note-list" aria-label="Notes">
        {query.trim() ? (
          hits.length ? (
            hits.map((h) => noteRow(h.note, { snippet: h.snippet, showFolder: true }))
          ) : (
            <p className="empty-hint">No notes match “{query}”.</p>
          )
        ) : (
          <>
            {pinned.length > 0 && section('pinned', 'Pinned', pinned.map((n) => noteRow(n, { showFolder: true })))}
            {notes.length > 5 && section('recent', 'Recent', recent.map((n) => noteRow(n, { showFolder: true })))}
            {section(
              'folders',
              'Folders',
              <>
                {editing?.mode === 'new' && editing.path === '' && folderEditor('new', '')}
                {topFolders.map((f) => renderFolder(f))}
                {!topFolders.length && !(editing?.mode === 'new' && editing.path === '') && (
                  <button className="empty-hint add-folder-hint" onClick={() => setEditing({ mode: 'new', path: '' })}>
                    ＋ Make a folder (a course, a project…) and drag notes into it
                  </button>
                )}
              </>,
              <span className="side-extra">
                <button className="side-sort" onClick={() => setSortBy(sortBy === 'recent' ? 'name' : 'recent')} title="How notes are sorted inside folders">
                  {sortBy === 'recent' ? 'Recent' : 'A–Z'}
                </button>
                {onCreate && (
                  <button className="side-add" onClick={() => (setCurrentFolder(''), setEditing({ mode: 'new', path: '' }))} title="New folder" aria-label="New folder">
                    ＋
                  </button>
                )}
              </span>,
              {
                // Dropping a folder on the header moves it to the top level.
                onDragOver: (e) => {
                  if (e.dataTransfer.types.includes('application/x-marginalia-folder')) e.preventDefault()
                },
                onDrop: (e) => {
                  const folder = e.dataTransfer.getData('application/x-marginalia-folder')
                  if (folder && folder.includes('/')) placeFolder(folder, '')
                },
              },
            )}
            {section(
              'notes',
              rootNotes.length ? `Not in a folder · ${rootNotes.length}` : 'Not in a folder',
              <div className={`root-drop${dragOver === '' ? ' drop' : ''}`} {...dropProps('')} onClick={() => setCurrentFolder('')}>
                {rootNotes.map((n) => noteRow(n))}
                {!rootNotes.length && <p className="empty-hint">{dragOver === '' ? 'Move here' : 'Drag a note here to take it out of its folder.'}</p>}
              </div>,
            )}
            <RecentlyDeleted />
          </>
        )}
      </nav>

      <div className="sidebar-footer">
        {!VIEWER && (libraryAvailable() ? <LibraryStatus /> : <LibrarySyncStatus onSettings={onSettings} />)}
        <button className="footer-btn" onClick={onSettings}>
          <GearIcon /> Settings
        </button>
        {!VIEWER && (
          <button className="footer-btn" onClick={() => setRunnerOpen(!runnerOpen)}>
            <TerminalIcon /> Output
          </button>
        )}
      </div>
    </aside>
  )
}

/** Deleted notes (by you, on another device, or by someone sharing the folder), restorable for 30 days. */
function RecentlyDeleted() {
  const trashed = useTrashed()
  const [open, setOpen] = useState(false)
  if (!trashed.length) return null
  return (
    <div className="trash">
      <button className="trash-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="chevron" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
        Recently deleted <span className="count">{trashed.length}</span>
      </button>
      {open && (
        <>
          <p className="trash-hint">Kept for {TRASH_DAYS} days.</p>
          {trashed.map((n) => (
            <div key={n.id} className="trash-row">
              <span className="trash-title" title={n.folder ? `${n.folder} / ${n.title}` : n.title}>
                {n.title}
                <small>{relativeTime(n.trashedAt!)}</small>
              </span>
              <button onClick={() => restoreNote(n.id)} title="Put the note back">
                Restore
              </button>
              <button
                className="danger"
                onClick={() => window.confirm(`Delete “${n.title}” for good? This cannot be undone.`) && void deleteNote(n.id)}
                title="Delete for good"
                aria-label={`Delete ${n.title} for good`}
              >
                ×
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  )
}

function highlight(snippet: string) {
  const parts = snippet.split(/«|»/)
  return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))
}

function FolderNameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial)
  const done = useRef(false)
  const finish = (v: string | null) => {
    if (done.current) return
    done.current = true
    onDone(v?.replace(/[/\\]/g, ' ').trim() || null)
  }
  return (
    <div className="folder-row editing">
      <FolderIcon color={null} />
      <input
        autoFocus
        className="folder-input"
        placeholder="Folder name"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish(value)
          if (e.key === 'Escape') finish(null)
        }}
        onBlur={() => finish(value)}
      />
    </div>
  )
}

/** Where there's no library folder (tablets, phones): your notes' backup is library sync. */
function LibrarySyncStatus({ onSettings }: { onSettings: () => void }) {
  const s = useLibrarySync()
  if (!s.on)
    return (
      <button className="library-status warn" onClick={onSettings} title="Notes are only stored in this browser. Turn on Sync my library to keep them on your other devices too.">
        <span className="dot" /> Sync with my other devices…
      </button>
    )
  const ok = s.status === 'online'
  const text = ok ? (s.pending ? `Syncing ${s.pending}…` : 'Synced') : s.status === 'connecting' ? 'Connecting…' : s.status === 'error' ? 'Sync error' : 'Offline (saved here)'
  return (
    <button className={`library-status ${ok ? 'ok' : s.status === 'error' ? 'bad' : 'warn'}`} onClick={onSettings} title={s.error || 'Sync my library'}>
      <span className="dot" /> {text}
    </button>
  )
}

function LibraryStatus() {
  const lib = useLibrary()
  const [, tick] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 30000)
    return () => window.clearInterval(t)
  }, [])
  if (!libraryAvailable()) return null
  if (lib.status === 'off')
    return (
      <button className="library-status warn" onClick={() => void chooseLibraryFolder()} title="Notes are only stored inside the app. Pick a folder (e.g. in OneDrive) to keep a copy you can back up and sync.">
        <span className="dot" /> Save notes to a folder…
      </button>
    )
  if (lib.status === 'needs-permission')
    return (
      <button className="library-status warn" onClick={() => void reconnectLibrary()} title={`Allow access to “${lib.label}” again`}>
        <span className="dot" /> Reconnect “{lib.label}”
      </button>
    )
  const text =
    lib.status === 'error'
      ? `Couldn't save: ${lib.error}`
      : lib.status === 'syncing' || lib.status === 'connecting'
        ? 'Syncing…'
        : `Saved ${relativeTime(lib.lastSync)}`
  return (
    <button className={`library-status ${lib.status === 'error' ? 'bad' : 'ok'}`} onClick={() => void syncNow()} title={`Library folder: ${lib.label}\nClick to sync now`}>
      <span className="dot" /> {text}
    </button>
  )
}
