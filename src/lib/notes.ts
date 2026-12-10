import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import type { ShareInfo } from '../collab/link'
import { VIEWER } from './mode'

/**
 * Storage model
 * -------------
 * Every note is its own Yjs document, persisted locally in IndexedDB under
 * `marginalia:note:<id>`. A separate small Yjs document (`marginalia:index`)
 * holds the list of notes, their metadata and the folder list.
 *
 * The library module (library/sync.ts) mirrors every note to a file in a
 * folder on disk, which doubles as backup and as cross-device sync (e.g. via
 * OneDrive): Yjs documents merge, so edits from two devices combine.
 */

export interface NoteMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** Folder path, '' for the top level. Segments separated by '/'. */
  folder?: string
  /** Plain text of the note (truncated), for search. */
  text?: string
  /** Handwritten words read from the note's ink (searchable handwriting) */
  inkText?: string
  /** Each line of handwriting already read: its key → the text (so it isn't read again) */
  inkSeg?: Record<string, string>
  /** Set on the welcome note until its starter content has been inserted. */
  seed?: 'welcome' | 'viewer' | `template:${string}`
  /** Created by the app and not edited yet (an untouched welcome note). */
  pristine?: boolean
  /** Published to the website: its address under notes/ and when it was last published. */
  publish?: { slug: string; at: number }
  /** In "Recently deleted" since this time (kept for 30 days, then removed for good). */
  trashedAt?: number
  /** Shared live through the relay (see collab/). Without a token it's view-only. */
  share?: ShareInfo
  /** Pinned to the top of the sidebar */
  pinned?: boolean
}

const indexDoc = new Y.Doc()
const indexProvider = new IndexeddbPersistence('marginalia:index', indexDoc)
const notes = indexDoc.getMap<NoteMeta>('notes')
/** Explicit folders (so empty folders exist too). Keys are folder paths. */
const folders = indexDoc.getMap<true>('folders')

/** A folder's colour and its place among its sibling folders (synced with the note list). */
export interface FolderMeta {
  color?: string
  order?: number
}
const folderMetas = indexDoc.getMap<FolderMeta>('folderMeta')

export const indexReady: Promise<unknown> = indexProvider.whenSynced

/** The index document itself (note list, metadata, folders), for library sync between devices. */
export const getIndexDoc = () => indexDoc

export const noteDbName = (id: string) => `marginalia:note:${id}`

export const SEARCH_TEXT_LIMIT = 20000

function newId() {
  return crypto.randomUUID()
}

export const normalizeFolder = (f: string | undefined | null) =>
  (f ?? '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/')

/** Every note that isn't in "Recently deleted", newest first. */
export function listNotes(): NoteMeta[] {
  return [...notes.values()].filter((n) => !n.trashedAt).sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Notes in "Recently deleted", most recently deleted first. */
export function listTrashed(): NoteMeta[] {
  return [...notes.values()].filter((n) => n.trashedAt).sort((a, b) => b.trashedAt! - a.trashedAt!)
}

/** Includes notes in "Recently deleted". */
export function getNote(id: string): NoteMeta | undefined {
  return notes.get(id)
}

export const TRASH_DAYS = 30

/** Move a note to "Recently deleted" (it can be restored for 30 days). */
export function trashNote(id: string) {
  updateNote(id, { trashedAt: Date.now() })
}

export function restoreNote(id: string) {
  updateNote(id, { trashedAt: undefined })
}

/** Remove notes that have been in "Recently deleted" for more than 30 days. */
export async function purgeTrash(now = Date.now()) {
  await indexReady
  for (const n of listTrashed()) if (now - n.trashedAt! > TRASH_DAYS * 864e5) await deleteNote(n.id)
}

export function createNote(init: Partial<NoteMeta> = {}): NoteMeta {
  const now = Date.now()
  const meta: NoteMeta = { id: newId(), title: 'Untitled', createdAt: now, updatedAt: now, folder: '', ...init }
  meta.folder = normalizeFolder(meta.folder)
  notes.set(meta.id, meta)
  return meta
}

export function updateNote(id: string, patch: Partial<NoteMeta>) {
  const current = notes.get(id)
  if (!current) return
  const next = { ...current, ...patch }
  if ('seed' in patch && patch.seed === undefined) delete next.seed
  if ('pristine' in patch && !patch.pristine) delete next.pristine
  if ('publish' in patch && !patch.publish) delete next.publish
  if ('trashedAt' in patch && !patch.trashedAt) delete next.trashedAt
  if ('share' in patch && !patch.share) delete next.share
  if ('pinned' in patch && !patch.pinned) delete next.pinned
  if ('folder' in patch) next.folder = normalizeFolder(patch.folder)
  // Avoid churn: Y.Map writes always create history.
  if (JSON.stringify(next) === JSON.stringify(current)) return
  notes.set(id, next)
}

export async function deleteNote(id: string) {
  notes.delete(id)
  const doc = new Y.Doc()
  const persistence = new IndexeddbPersistence(noteDbName(id), doc)
  await persistence.whenSynced
  await persistence.clearData()
  doc.destroy()
  // Its version history goes too.
  void import('./versions').then((v) => v.deleteVersions(id)).catch(() => {})
}

// ---------------------------------------------------------------------------
// Folders

/** Every folder: explicit ones, ones notes live in, and their parents. */
export function listFolders(): string[] {
  const all = new Set<string>()
  const add = (f: string) => {
    const parts = normalizeFolder(f).split('/').filter(Boolean)
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/'))
  }
  for (const f of folders.keys()) add(f)
  for (const n of notes.values()) if (!n.trashedAt) add(n.folder ?? '')
  return [...all].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
}

export function createFolder(path: string): string {
  const p = normalizeFolder(path)
  if (p && !folders.has(p) && !listFolders().includes(p)) folders.set(p, true)
  return p
}

const within = (folder: string, root: string) => folder === root || folder.startsWith(`${root}/`)

export function renameFolder(from: string, to: string) {
  const a = normalizeFolder(from)
  const b = normalizeFolder(to)
  if (!a || !b || a === b) return
  indexDoc.transact(() => {
    for (const f of [...folders.keys()]) {
      if (within(f, a)) {
        folders.delete(f)
        folders.set(b + f.slice(a.length), true)
      }
    }
    for (const [f, m] of [...folderMetas.entries()]) {
      if (within(f, a)) {
        folderMetas.delete(f)
        folderMetas.set(b + f.slice(a.length), m)
      }
    }
    // A folder with notes only (no explicit entry) still exists afterwards.
    if (!folders.has(b)) folders.set(b, true)
    for (const n of [...notes.values()]) {
      const f = n.folder ?? ''
      if (within(f, a)) notes.set(n.id, { ...n, folder: b + f.slice(a.length) })
    }
  })
}

/** Delete a folder; its notes and subfolders move up to the parent folder. */
export function deleteFolder(path: string) {
  const a = normalizeFolder(path)
  if (!a) return
  const parent = a.includes('/') ? a.slice(0, a.lastIndexOf('/')) : ''
  indexDoc.transact(() => {
    for (const f of [...folders.keys()]) {
      if (within(f, a)) {
        folders.delete(f)
        if (f !== a) folders.set(normalizeFolder(`${parent}/${f.slice(a.length + 1)}`), true)
      }
    }
    for (const [f, m] of [...folderMetas.entries()]) {
      if (!within(f, a)) continue
      folderMetas.delete(f)
      if (f !== a) folderMetas.set(normalizeFolder(`${parent}/${f.slice(a.length + 1)}`), m)
    }
    for (const n of [...notes.values()]) {
      const f = n.folder ?? ''
      if (within(f, a)) notes.set(n.id, { ...n, folder: normalizeFolder(f === a ? parent : `${parent}/${f.slice(a.length + 1)}`) })
    }
  })
}

export function moveNote(id: string, folder: string) {
  updateNote(id, { folder })
}

export const folderMeta = (path: string): FolderMeta => folderMetas.get(normalizeFolder(path)) ?? {}

/** Colour a folder (null: no colour). */
export function setFolderColor(path: string, color: string | null) {
  const p = normalizeFolder(path)
  const { color: _old, ...rest } = folderMeta(p)
  folderMetas.set(p, color ? { ...rest, color } : rest)
}

const leafOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const parentPath = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/** Sub-folders of `parent` in their order (yours, then by name). */
export function childFolders(all: string[], parent: string): string[] {
  const order = (f: string) => folderMetas.get(f)?.order ?? Number.POSITIVE_INFINITY
  return all
    .filter((f) => parentPath(f) === parent)
    .sort((a, b) => order(a) - order(b) || leafOf(a).localeCompare(leafOf(b), undefined, { numeric: true, sensitivity: 'base' }))
}

/**
 * Move a folder into `parent` (with its notes and sub-folders), placed before
 * `before` (a sibling there), or last. Returns its new path.
 */
export function placeFolder(path: string, parent: string, before: string | null = null): string {
  const a = normalizeFolder(path)
  const into = normalizeFolder(parent)
  if (!a || within(into, a)) return a // not into itself
  let b = a
  indexDoc.transact(() => {
    if (parentPath(a) !== into) {
      const taken = new Set(listFolders())
      const base = into ? `${into}/${leafOf(a)}` : leafOf(a)
      b = base
      for (let i = 2; taken.has(b); i++) b = `${base} ${i}`
      renameFolder(a, b)
    }
    // Renumber the siblings so the order is explicit.
    const siblings = childFolders(listFolders(), into).filter((f) => f !== b)
    const at = before ? siblings.indexOf(normalizeFolder(before)) : -1
    siblings.splice(at < 0 ? siblings.length : at, 0, b)
    siblings.forEach((f, i) => folderMetas.set(f, { ...folderMeta(f), order: i }))
  })
  return b
}

export function setPinned(id: string, pinned: boolean) {
  updateNote(id, { pinned: pinned || undefined })
}

// ---------------------------------------------------------------------------
// Search

export interface SearchHit {
  note: NoteMeta
  /** Text around the first match, with the match marked by « » */
  snippet: string
  score: number
}

/** Letters to change, add or remove to turn a into b. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]
    d[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j]
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = cur
    }
  }
  return d[b.length]
}

export function searchNotes(query: string): SearchHit[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  const hits: SearchHit[] = []
  for (const note of notes.values()) {
    if (note.trashedAt) continue
    const title = note.title.toLowerCase()
    // Typed text, then handwritten words (✎) read from the ink.
    const text = `${note.text ?? ''}${note.inkText ? `\n✎ ${note.inkText}` : ''}`.toLowerCase()
    const folder = (note.folder ?? '').toLowerCase()
    const inkWords = note.inkText ? note.inkText.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean) : []
    let score = 0
    let ok = true
    let fuzzy: string | null = null
    for (const t of terms) {
      const inTitle = title.includes(t)
      let inText = text.includes(t)
      const inFolder = folder.includes(t)
      // Handwriting is read with the odd letter wrong: a close handwritten word counts too.
      if (!inText && t.length >= 4) {
        const near = inkWords.find((w) => Math.abs(w.length - t.length) <= Math.floor(t.length / 4) && editDistance(w, t) <= Math.floor(t.length / 4))
        if (near) {
          inText = true
          fuzzy ??= near
        }
      }
      if (!inTitle && !inText && !inFolder) {
        ok = false
        break
      }
      score += (inTitle ? 5 : 0) + (inFolder ? 2 : 0) + (inText ? 1 : 0)
    }
    if (!ok) continue
    const first = [...terms, ...(fuzzy ? [fuzzy] : [])].map((t) => text.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0]
    let snippet = ''
    if (first !== undefined) {
      const raw = `${note.text ?? ''}${note.inkText ? `\n✎ ${note.inkText}` : ''}`
      const term = [...terms, ...(fuzzy ? [fuzzy] : [])].find((t) => text.indexOf(t) === first)!
      const start = Math.max(0, first - 40)
      const end = Math.min(raw.length, first + term.length + 60)
      snippet = `${start > 0 ? '…' : ''}${raw.slice(start, first)}«${raw.slice(first, first + term.length)}»${raw.slice(first + term.length, end)}${end < raw.length ? '…' : ''}`.replace(/\s+/g, ' ')
    }
    hits.push({ note, snippet, score: score + note.updatedAt / 1e15 })
  }
  return hits.sort((a, b) => b.score - a.score)
}

/** Make sure there is at least one note (the welcome note) on first launch. */
let firstNote: Promise<void> | null = null
export function ensureFirstNote(): Promise<void> {
  // Once only, even if called twice at startup (React StrictMode).
  firstNote ??= indexReady.then(() => {
    if (notes.size > 0) return
    if (VIEWER) createNote({ title: 'Marginalia Viewer', seed: 'viewer', pristine: true })
    else createNote({ title: 'Welcome to Marginalia', seed: 'welcome', pristine: true })
  })
  return firstNote
}

// ---------------------------------------------------------------------------
// Subscriptions (React + the library sync)

let indexVersion = 0
const indexListeners = new Set<() => void>()
const bump = () => {
  indexVersion++
  indexListeners.forEach((l) => l())
}
notes.observe(bump)
folders.observe(bump)
folderMetas.observe(bump)

export function onIndexChange(fn: () => void) {
  indexListeners.add(fn)
  return () => indexListeners.delete(fn)
}

/** Fires with the ids of notes whose metadata changed or were deleted. */
export function observeNoteMeta(fn: (changed: { id: string; deleted: boolean }[]) => void) {
  const h = (e: Y.YMapEvent<NoteMeta>) => fn([...e.keysChanged].map((id) => ({ id, deleted: !notes.has(id) })))
  notes.observe(h)
  return () => notes.unobserve(h)
}

function useIndexVersion() {
  return useSyncExternalStore((fn) => onIndexChange(fn), () => indexVersion)
}

/** React hook: the live, sorted list of notes. */
export function useNotes(): NoteMeta[] {
  const v = useIndexVersion()
  // Computed during render so it's never a render behind the index.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => listNotes(), [v])
}

export function useTrashed(): NoteMeta[] {
  const v = useIndexVersion()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => listTrashed(), [v])
}

export function useFolders(): string[] {
  const v = useIndexVersion()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => listFolders(), [v])
}

// ---------------------------------------------------------------------------
// Note documents

/** Docs currently open in the editor, so background work can reuse them. */
const openDocs = new Map<string, Y.Doc>()
const openListeners = new Set<(id: string, doc: Y.Doc, open: boolean) => void>()

/** Fires when a note's doc is opened in the editor (open = true) and just before it closes. */
export function onNoteDocOpen(fn: (id: string, doc: Y.Doc, open: boolean) => void) {
  openListeners.add(fn)
  return () => openListeners.delete(fn)
}

export function getOpenDoc(id: string): Y.Doc | undefined {
  return openDocs.get(id)
}

/** Run `fn` with a note's doc: the open one, or a temporary one loaded from IndexedDB. */
export async function withNoteDoc<T>(id: string, fn: (doc: Y.Doc) => T | Promise<T>): Promise<T> {
  const open = openDocs.get(id)
  if (open) return fn(open)
  const doc = new Y.Doc()
  const provider = new IndexeddbPersistence(noteDbName(id), doc)
  await provider.whenSynced
  try {
    return await fn(doc)
  } finally {
    // Let IndexedDB persist any updates made by fn before closing.
    await new Promise((r) => setTimeout(r, 50))
    await provider.destroy()
    doc.destroy()
  }
}

/** React hook: open a note's Yjs document and wait for it to load from disk. */
export function useNoteDoc(id: string | null): Y.Doc | null {
  const [loaded, setLoaded] = useState<{ id: string; doc: Y.Doc } | null>(null)
  useEffect(() => {
    if (!id) return
    let cancelled = false
    const ydoc = new Y.Doc()
    const provider = new IndexeddbPersistence(noteDbName(id), ydoc)
    provider.whenSynced.then(() => {
      if (cancelled) return
      openDocs.set(id, ydoc)
      openListeners.forEach((l) => l(id, ydoc, true))
      setLoaded({ id, doc: ydoc })
    })
    return () => {
      cancelled = true
      if (openDocs.get(id) === ydoc) {
        openDocs.delete(id)
        openListeners.forEach((l) => l(id, ydoc, false))
      }
      setLoaded((prev) => (prev?.doc === ydoc ? null : prev))
      provider.destroy()
      ydoc.destroy()
    }
  }, [id])
  // Never hand out a previous note's doc while the next one is loading.
  return loaded && loaded.id === id ? loaded.doc : null
}
