import { useSyncExternalStore } from 'react'
import * as Y from 'yjs'
import {
  createFolder,
  createNote,
  deleteNote,
  getNote,
  getOpenDoc,
  indexReady,
  listFolders,
  listNotes,
  normalizeFolder,
  purgeTrash,
  observeNoteMeta,
  onNoteDocOpen,
  trashNote,
  updateNote,
  withNoteDoc,
} from '../notes'
import {
  browserBackend,
  browserPermission,
  canPickBrowserFolder,
  defaultDesktopFolder,
  desktopBackend,
  isDesktop,
  loadBrowserHandle,
  pickBrowserFolder,
  pickDesktopFolder,
  saveBrowserHandle,
  type LibraryBackend,
} from './backends'
import { decodeNoteFile, encodeNoteFile, EXT, folderOf, safeFileName } from './format'

/**
 * Keeps the notes in IndexedDB and the `.marginalia` files in the library
 * folder in step:
 *
 *  - edits are written to the note's file a moment after you stop typing;
 *  - files that appear or change (another device via OneDrive, a restored
 *    backup) are merged in. Yjs merges, so nothing is overwritten;
 *  - moving a file between folders in Explorer moves the note;
 *  - deleting a note deletes its file, and vice versa (the note goes to
 *    "Recently deleted", so a classmate deleting a shared note can be undone);
 *  - the folder can be shared (e.g. a OneDrive folder shared with classmates):
 *    before a file is overwritten, changes someone else saved to it are merged
 *    in first, and conflict copies made by OneDrive are merged and removed.
 */

export const LIBRARY_ORIGIN = 'marginalia-library'

export type LibraryStatus = 'off' | 'connecting' | 'needs-permission' | 'syncing' | 'idle' | 'error'

interface State {
  status: LibraryStatus
  label: string
  lastSync: number
  error: string
}

interface Persisted {
  desktopPath?: string
  /** Desktop only: the user turned folder saving off. */
  disabled?: boolean
  /** note id → { relative path, file mtime } as of the last sync */
  known: Record<string, { path: string; mtime: number }>
  /** Notes deleted here whose files still need removing (if the folder was offline) */
  tombstones: string[]
}

const KEY = 'marginalia:library'

function loadPersisted(): Persisted {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return { known: {}, tombstones: [], ...JSON.parse(raw) }
  } catch {
    /* fall through */
  }
  return { known: {}, tombstones: [] }
}

let persisted = loadPersisted()
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(persisted))
  } catch {
    /* best effort */
  }
}

let state: State = { status: 'off', label: '', lastSync: 0, error: '' }
const listeners = new Set<() => void>()
const set = (p: Partial<State>) => {
  state = { ...state, ...p }
  listeners.forEach((l) => l())
}

export function useLibrary(): State {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
  )
}

let backend: LibraryBackend | null = null
let pendingHandle: FileSystemDirectoryHandle | null = null
const dirty = new Set<string>()
let writeTimer = 0
let syncing: Promise<void> | null = null
let started = false

const isEmptyUpdate = (u: Uint8Array) => u.length <= 2

// ---------------------------------------------------------------------------
// Writing

function desiredPath(id: string, title: string, folder: string, taken: Set<string>): string {
  const base = safeFileName(title)
  const dir = normalizeFolder(folder)
  const prefix = dir ? `${dir}/` : ''
  const current = persisted.known[id]?.path
  for (let i = 1; ; i++) {
    const p = `${prefix}${base}${i > 1 ? ` (${i})` : ''}${EXT}`
    if (p === current || !taken.has(p.toLowerCase())) return p
  }
}

function takenPaths(except: string): Set<string> {
  const s = new Set<string>()
  for (const [id, k] of Object.entries(persisted.known)) if (id !== except) s.add(k.path.toLowerCase())
  return s
}

async function writeNote(id: string, snapshot?: Uint8Array) {
  const b = backend
  const meta = getNote(id)
  if (!b || !meta || meta.trashedAt) return
  // Someone else (another device, a classmate sharing the folder) saved this
  // file since we last read it: merge their edits first so none are lost.
  const known = persisted.known[id]
  let theirs: Uint8Array | null = null
  if (known) {
    const mtime = await b.stat(known.path)
    if (mtime !== null && mtime !== known.mtime) {
      const parsed = decodeNoteFile(await b.read(known.path))
      if (parsed?.header.id === id) {
        theirs = parsed.update
        await withNoteDoc(id, (doc) => Y.applyUpdate(doc, parsed.update, LIBRARY_ORIGIN))
        if (parsed.header.updatedAt > meta.updatedAt) updateNote(id, { title: parsed.header.title, updatedAt: parsed.header.updatedAt, text: parsed.header.text })
      }
    }
  }
  const update = snapshot ? (theirs ? Y.mergeUpdates([snapshot, theirs]) : snapshot) : await withNoteDoc(id, (doc) => Y.encodeStateAsUpdate(doc))
  const m = getNote(id) ?? meta
  const path = desiredPath(id, m.title, m.folder ?? '', takenPaths(id))
  const bytes = encodeNoteFile({ id, title: m.title, createdAt: m.createdAt, updatedAt: m.updatedAt, text: m.text, folder: m.folder ?? '', ...(m.share ? { share: m.share } : {}) }, update)
  const mtime = await b.write(path, bytes)
  const old = persisted.known[id]?.path
  if (old && old !== path) await b.remove(old)
  persisted.known[id] = { path, mtime }
  save()
  // Their edits just arrived: save again shortly so the file's search text includes them too.
  if (theirs) scheduleWrite(id, 1500)
}

function scheduleWrite(id: string, delay = 1200) {
  if (!backend) return
  dirty.add(id)
  window.clearTimeout(writeTimer)
  writeTimer = window.setTimeout(flushWrites, delay)
}

async function flushWrites() {
  if (!backend || state.status === 'syncing') {
    if (backend) writeTimer = window.setTimeout(flushWrites, 800)
    return
  }
  const ids = [...dirty]
  dirty.clear()
  try {
    for (const id of ids) await writeNote(id)
    set({ status: 'idle', lastSync: Date.now(), error: '' })
  } catch (e) {
    ids.forEach((id) => dirty.add(id))
    set({ status: 'error', error: e instanceof Error ? e.message : String(e) })
  }
}

// ---------------------------------------------------------------------------
// Full sync (startup, every so often, and when the window regains focus)

export function syncNow(): Promise<void> {
  syncing ??= fullSync().finally(() => (syncing = null))
  return syncing
}

async function fullSync() {
  const b = backend
  if (!b) return
  set({ status: 'syncing' })
  try {
    await indexReady
    const { files, dirs } = await b.list()

    // Notes deleted here while the folder was unavailable
    for (const id of persisted.tombstones.splice(0)) {
      const k = persisted.known[id]
      if (k) await b.remove(k.path)
      delete persisted.known[id]
    }

    // Connecting to a folder that already has notes (e.g. from another device):
    // don't add this device's untouched welcome note as a duplicate.
    const firstConnect = Object.keys(persisted.known).length === 0
    const seen = new Set<string>()
    /** Extra copies of a note (OneDrive conflict copies) to remove once merged into the main file. */
    const extras: string[] = []
    /** Open notes that just received edits: their search text is recomputed by the editor, so save again after. */
    const refresh = new Set<string>()
    const pathToId = new Map(Object.entries(persisted.known).map(([id, k]) => [k.path, id]))
    // Files we already know come first, so they stay the main copy of their note.
    files.sort((a, b) => Number(pathToId.has(b.path)) - Number(pathToId.has(a.path)))
    for (const f of files) {
      const knownId = pathToId.get(f.path)
      if (knownId && persisted.known[knownId].mtime === f.mtime && getNote(knownId)) {
        seen.add(knownId) // unchanged since we last wrote or read it
        continue
      }
      const parsed = decodeNoteFile(await b.read(f.path))
      if (!parsed) continue
      const { header, update } = parsed
      if (seen.has(header.id)) {
        // A second copy of a note, e.g. "Note-LAPTOP.marginalia" from a sync conflict when two
        // people saved at once: merge its edits in, then remove it once the main file has them.
        if (getNote(header.id)) {
          await withNoteDoc(header.id, (doc) => Y.applyUpdate(doc, update, LIBRARY_ORIGIN))
          dirty.add(header.id)
          extras.push(f.path)
          refresh.add(header.id)
        }
        continue
      }
      seen.add(header.id)
      const folder = folderOf(f.path)
      const prev = persisted.known[header.id]
      let localHasMore = false
      if (!getNote(header.id)) {
        createNote({ id: header.id, title: header.title, createdAt: header.createdAt, updatedAt: header.updatedAt, folder, text: header.text, ...(header.share ? { share: header.share } : {}) })
        await withNoteDoc(header.id, (doc) => Y.applyUpdate(doc, update, LIBRARY_ORIGIN))
      } else {
        await withNoteDoc(header.id, (doc) => {
          Y.applyUpdate(doc, update, LIBRARY_ORIGIN)
          const fileSV = Y.encodeStateVectorFromUpdate(update)
          localHasMore = !isEmptyUpdate(Y.encodeStateAsUpdate(doc, fileSV))
        })
        const meta = getNote(header.id)!
        // Moved in Explorer → move the note; also pick up newer metadata.
        const patch: Parameters<typeof updateNote>[1] = {}
        if (prev && folderOf(prev.path) !== folder) patch.folder = folder
        if (header.updatedAt > meta.updatedAt) Object.assign(patch, { title: header.title, updatedAt: header.updatedAt, text: header.text })
        // Its file is back (restored by someone sharing the folder, or from a backup).
        if (meta.trashedAt) Object.assign(patch, { trashedAt: undefined, folder })
        // Shared live from another of your devices (or by a classmate in a shared folder): join it here too.
        if (header.share && !meta.share) patch.share = header.share
        updateNote(header.id, patch)
      }
      persisted.known[header.id] = { path: f.path, mtime: f.mtime }
      if (localHasMore) dirty.add(header.id)
      if (getOpenDoc(header.id)) refresh.add(header.id)
    }

    if (firstConnect && files.length) {
      for (const n of listNotes()) if (n.pristine && !seen.has(n.id)) await deleteNote(n.id)
    }

    // Notes whose file disappeared: deleted on another device, by someone sharing
    // the folder, or in Explorer. They go to "Recently deleted", so it can be undone.
    // If the folder looks empty, assume it's unavailable rather than removing notes.
    const fileCount = files.length
    for (const [id, k] of Object.entries(persisted.known)) {
      if (seen.has(id)) continue
      if (fileCount === 0) continue
      if (!files.some((f) => f.path === k.path)) {
        delete persisted.known[id]
        dirty.delete(id)
        if (getNote(id) && !getNote(id)!.trashedAt) trashNote(id)
      }
    }

    // Folders: directories on disk appear in the app, and app folders get directories.
    for (const d of dirs) createFolder(d)
    const onDisk = new Set(dirs)
    for (const f of listFolders()) if (!onDisk.has(f)) await b.mkdir(f)

    // Notes that have never been written (new, restored, or library just connected)
    for (const n of listNotes()) if (!persisted.known[n.id]) dirty.add(n.id)

    save()
    set({ status: 'idle', lastSync: Date.now(), error: '' })
    if (dirty.size) await flushWrites()
    // Conflict copies, now that their edits are in the main files
    for (const p of extras) if (!Object.values(persisted.known).some((k) => k.path === p)) await b.remove(p)
    for (const id of refresh) scheduleWrite(id, 1500)
  } catch (e) {
    set({ status: 'error', error: e instanceof Error ? e.message : String(e) })
  }
}

// ---------------------------------------------------------------------------
// Hooks into the app

function wire() {
  if (started) return
  started = true

  // Edits to an open note
  const docHandlers = new Map<string, (u: Uint8Array, origin: unknown) => void>()
  onNoteDocOpen((id, doc, open) => {
    if (open) {
      const h = (_u: Uint8Array, origin: unknown) => {
        if (origin !== LIBRARY_ORIGIN) scheduleWrite(id)
      }
      docHandlers.set(id, h)
      doc.on('update', h)
    } else {
      const h = docHandlers.get(id)
      if (h) doc.off('update', h)
      docHandlers.delete(id)
      // Closing: write now from the doc while it still exists.
      if (dirty.has(id) && backend) {
        dirty.delete(id)
        const snapshot = Y.encodeStateAsUpdate(doc)
        void writeNote(id, snapshot).catch(() => dirty.add(id))
      }
    }
  })

  // Title / folder changes and deletions
  observeNoteMeta((changes) => {
    for (const { id, deleted: gone } of changes) {
      const deleted = gone || !!getNote(id)?.trashedAt
      if (deleted) {
        dirty.delete(id)
        const k = persisted.known[id]
        if (!k) continue
        if (backend) {
          delete persisted.known[id]
          void backend.remove(k.path)
        } else persisted.tombstones.push(id)
        save()
      } else {
        const k = persisted.known[id]
        const meta = getNote(id)
        // Only rewrite when the file's name or folder would change; content writes come from doc updates.
        if (meta && (!k || k.path !== desiredPath(id, meta.title, meta.folder ?? '', takenPaths(id)))) scheduleWrite(id, 600)
      }
    }
  })

  window.addEventListener('focus', () => backend && void syncNow())
  // Often enough to pick up a classmate's edits in a shared folder within seconds of OneDrive syncing them.
  window.setInterval(() => backend && document.visibilityState === 'visible' && void syncNow(), 8000)
  window.addEventListener('beforeunload', () => {
    // Best effort: open notes are flushed on close; nothing async can run here.
  })
}

async function connect(b: LibraryBackend) {
  backend = b
  set({ status: 'connecting', label: b.label, error: '' })
  await syncNow()
}

/** Start syncing at app launch (desktop: default folder; browser: previously chosen folder). */
export async function startLibrary() {
  wire()
  void purgeTrash()
  try {
    if (isDesktop()) {
      if (persisted.disabled) return
      const path = persisted.desktopPath ?? (await defaultDesktopFolder())
      persisted.desktopPath = path
      save()
      await connect(await desktopBackend(path))
      return
    }
    const h = await loadBrowserHandle().catch(() => undefined)
    if (!h) return
    if ((await browserPermission(h, false)) === 'granted') await connect(browserBackend(h))
    else {
      pendingHandle = h
      set({ status: 'needs-permission', label: h.name })
    }
  } catch (e) {
    set({ status: 'error', error: e instanceof Error ? e.message : String(e) })
  }
}

/** Ask for a folder and start syncing to it. Existing notes are written there and its notes are imported. */
export async function chooseLibraryFolder(): Promise<boolean> {
  wire()
  if (isDesktop()) {
    const path = await pickDesktopFolder()
    if (!path) return false
    persisted = { desktopPath: path, known: {}, tombstones: [] }
    save()
    await connect(await desktopBackend(path))
    return true
  }
  if (!canPickBrowserFolder()) return false
  const h = await pickBrowserFolder()
  if (!h) return false
  await saveBrowserHandle(h)
  persisted = { known: {}, tombstones: [] }
  save()
  await connect(browserBackend(h))
  return true
}

/** Browser: the folder needs permission again after a restart (needs a click). */
export async function reconnectLibrary() {
  const h = pendingHandle ?? (await loadBrowserHandle())
  if (!h) return
  if ((await browserPermission(h, true)) === 'granted') {
    pendingHandle = null
    await connect(browserBackend(h))
  }
}

export async function disconnectLibrary() {
  await flushWrites()
  backend = null
  pendingHandle = null
  if (isDesktop()) persisted = { ...persisted, disabled: true }
  else {
    await saveBrowserHandle(null)
    persisted = { known: {}, tombstones: [] }
  }
  save()
  set({ status: 'off', label: '', error: '' })
}

export async function enableDesktopLibrary() {
  persisted = { ...persisted, disabled: false }
  save()
  await startLibrary()
}

/** Save pending edits to the library folder now (e.g. before restarting to update). */
export async function flushLibraryNow() {
  window.clearTimeout(writeTimer)
  if (backend && dirty.size) await flushWrites()
}

export const libraryAvailable = () => isDesktop() || canPickBrowserFolder()

if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__marginaliaLibrary = { connectLibraryHandle: (h: FileSystemDirectoryHandle) => connectLibraryHandle(h), syncNow: () => syncNow() }

/** Testing hook: sync to an arbitrary directory handle (e.g. the origin-private file system). */
export async function connectLibraryHandle(h: FileSystemDirectoryHandle) {
  wire()
  persisted = { known: {}, tombstones: [] }
  save()
  await connect(browserBackend(h))
}

