import * as Y from 'yjs'
import { getOpenDoc, onNoteDocOpen } from './notes'

/**
 * Version history: copies of each note as it was, kept on this device.
 *
 *  - While a note is open and changing, a copy is saved at most every 10
 *    minutes, and when it's closed (if it changed). The first time a note is
 *    opened, its current state is kept as a starting point.
 *  - Older copies are thinned out: every copy for a day, then one an hour for a
 *    week, one a day for two months, then one a week (120 at most per note).
 *  - Copies are the note's full state (text, ink, pictures), gzipped, in
 *    IndexedDB. Restoring one makes it the note's content again as an ordinary
 *    edit (it syncs like any other), after first saving the current state.
 */

const DB_NAME = 'marginalia-versions'
const STORE = 'versions'
const EVERY = 10 * 60_000
const ON_CLOSE_AFTER = 2 * 60_000
const MAX_PER_NOTE = 120

export interface VersionMeta {
  key: string
  noteId: string
  at: number
  /** Bytes stored (compressed) */
  size: number
  label?: string
}
interface VersionRecord extends VersionMeta {
  data: Blob
}

let dbp: Promise<IDBDatabase> | null = null
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore(STORE, { keyPath: 'key' })
      store.createIndex('note', 'noteId')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbp
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}

async function gzip(bytes: Uint8Array): Promise<Blob> {
  if (typeof CompressionStream === 'undefined') return new Blob([bytes as BlobPart])
  return new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'))).blob()
}
async function gunzip(blob: Blob): Promise<Uint8Array> {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
  const gz = head[0] === 0x1f && head[1] === 0x8b
  const stream = gz ? blob.stream().pipeThrough(new DecompressionStream('gzip')) : blob.stream()
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Save the note's current state as a version. */
export async function saveVersion(noteId: string, doc: Y.Doc, label?: string): Promise<VersionMeta> {
  const data = await gzip(Y.encodeStateAsUpdate(doc))
  const at = Date.now()
  const rec: VersionRecord = { key: `${noteId}:${at}`, noteId, at, size: data.size, ...(label ? { label } : {}), data }
  const tx = (await db()).transaction(STORE, 'readwrite')
  tx.objectStore(STORE).put(rec)
  await new Promise((r, j) => ((tx.oncomplete = r), (tx.onerror = () => j(tx.error))))
  await prune(noteId)
  changed.forEach((fn) => fn(noteId))
  const { data: _d, ...meta } = rec
  return meta
}

/** A note's versions, newest first. */
export async function listVersions(noteId: string): Promise<VersionMeta[]> {
  const store = (await db()).transaction(STORE).objectStore(STORE)
  const all = (await request(store.index('note').getAll(noteId))) as VersionRecord[]
  return all.map(({ data: _d, ...m }) => m).sort((a, b) => b.at - a.at)
}

/** A version's document (a new, unattached Y.Doc). */
export async function loadVersion(key: string): Promise<Y.Doc> {
  const rec = (await request((await db()).transaction(STORE).objectStore(STORE).get(key))) as VersionRecord | undefined
  if (!rec) throw new Error('That version is no longer kept')
  const doc = new Y.Doc()
  Y.applyUpdate(doc, await gunzip(rec.data))
  return doc
}

async function deleteKeys(keys: string[]) {
  if (!keys.length) return
  const tx = (await db()).transaction(STORE, 'readwrite')
  for (const k of keys) tx.objectStore(STORE).delete(k)
  await new Promise((r) => (tx.oncomplete = r))
}

/** Thin out old versions (see the comment at the top). */
async function prune(noteId: string) {
  const list = await listVersions(noteId)
  const now = Date.now()
  const H = 3_600_000
  const D = 24 * H
  const bucket = (age: number) => (age < D ? null : age < 7 * D ? Math.floor(age / H) : age < 60 * D ? `d${Math.floor(age / D)}` : `w${Math.floor(age / (7 * D))}`)
  const seen = new Set<string | number>()
  const drop: string[] = []
  list.forEach((v, i) => {
    const b = bucket(now - v.at)
    if (i >= MAX_PER_NOTE || (b !== null && seen.has(b) && !v.label)) drop.push(v.key)
    else if (b !== null) seen.add(b)
  })
  await deleteKeys(drop)
}

/** Delete all of a note's versions (when the note is deleted for good). */
export async function deleteVersions(noteId: string) {
  await deleteKeys((await listVersions(noteId)).map((v) => v.key))
}

const changed = new Set<(noteId: string) => void>()
export function onVersionsChange(fn: (noteId: string) => void) {
  changed.add(fn)
  return () => changed.delete(fn)
}

/**
 * Make `doc` (the open note) look like `version`: its text and its ink become
 * the version's, and pictures it used are kept. One change, which syncs and
 * shows up for everyone like any other edit.
 */
export function restoreInto(doc: Y.Doc, version: Y.Doc) {
  const names = [...version.share.keys()]
  doc.transact(() => {
    // Text and blocks
    const from = version.getXmlFragment('content')
    const to = doc.getXmlFragment('content')
    if (to.length) to.delete(0, to.length)
    to.insert(
      0,
      from.toArray().map((n) => (n as Y.XmlElement | Y.XmlText).clone()),
    )
    // Ink (page, canvases, PDF pages): exactly the version's strokes.
    for (const name of names.filter((n) => n.startsWith('ink:'))) {
      const src = version.getMap<unknown>(name)
      const dst = doc.getMap<unknown>(name)
      for (const k of [...dst.keys()]) if (!src.has(k)) dst.delete(k)
      for (const [k, v] of src) dst.set(k, v)
    }
    // Ink on canvases that didn't exist yet in the version: remove it.
    for (const name of [...doc.share.keys()].filter((n) => n.startsWith('ink:') && !names.includes(n))) {
      const m = doc.getMap<unknown>(name)
      for (const k of [...m.keys()]) m.delete(k)
    }
    // Pictures: add back any the version used.
    for (const name of ['assets', 'assetTypes']) {
      if (!names.includes(name)) continue
      const src = version.getMap<unknown>(name)
      const dst = doc.getMap<unknown>(name)
      for (const [k, v] of src) if (!dst.has(k)) dst.set(k, v)
    }
  }, 'marginalia-restore')
}

// ---------------------------------------------------------------------------
// Saving versions while notes are open

let started = false
export function startVersioning() {
  if (started) return
  started = true
  const watched = new Map<string, { doc: Y.Doc; dirty: boolean; last: number; timer: number; off: () => void }>()
  onNoteDocOpen((id, doc, open) => {
    if (open) {
      const w = { doc, dirty: false, last: Date.now(), timer: 0, off: () => {} }
      const onUpdate = () => (w.dirty = true)
      doc.on('update', onUpdate)
      w.off = () => doc.off('update', onUpdate)
      // A starting point, the first time (and the newest copy's time otherwise).
      void listVersions(id).then((list) => {
        if (!list.length) void saveVersion(id, doc).then((v) => (w.last = v.at))
        else w.last = list[0].at
      })
      w.timer = window.setInterval(() => {
        if (w.dirty && Date.now() - w.last >= EVERY) {
          w.dirty = false
          w.last = Date.now()
          void saveVersion(id, doc)
        }
      }, 60_000)
      watched.set(id, w)
    } else {
      const w = watched.get(id)
      if (!w) return
      window.clearInterval(w.timer)
      w.off()
      watched.delete(id)
      if (w.dirty && Date.now() - w.last >= ON_CLOSE_AFTER) void saveVersion(id, doc)
    }
  })
}

/** Save the open note now (e.g. before restoring another version). */
export async function saveOpenNote(noteId: string, label?: string) {
  const doc = getOpenDoc(noteId)
  if (doc) await saveVersion(noteId, doc, label)
}

if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__versions = { saveOpenNote, listVersions }
