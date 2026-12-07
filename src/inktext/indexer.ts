import { useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import type { Stroke } from '../ink/types'
import { getNote, listNotes, onNoteDocOpen, updateNote, withNoteDoc } from '../lib/notes'
import { getSettings, subscribeSettings } from '../lib/settings'
import { inkLines } from './lines'
import { CACHE, FILES, modelBase, TOTAL_BYTES } from './model'

/**
 * Searchable handwriting: handwritten words in notes are read in the
 * background and added to the note's search text, so the sidebar's search
 * finds them.
 *
 *  - Off until turned on (Settings → Search handwriting), which downloads the
 *    model once (about 68 MB).
 *  - While a note is open, its handwriting is read a few seconds after you stop
 *    writing; only lines that changed are read again. "Read all notes" does
 *    the rest of the library.
 *  - What's read is stored with the note's details (they sync), so other
 *    devices can search it without reading it again.
 */

export interface InkSearchState {
  model: 'unknown' | 'missing' | 'downloading' | 'ready' | 'error'
  loaded: number
  error: string
  /** What the indexer is doing ('' when idle) */
  working: string
}

let state: InkSearchState = { model: 'unknown', loaded: 0, error: '', working: '' }
const listeners = new Set<() => void>()
const set = (p: Partial<InkSearchState>) => {
  state = { ...state, ...p }
  listeners.forEach((l) => l())
}
export function useInkSearch(): InkSearchState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      if (state.model === 'unknown') void checkModel()
      return () => listeners.delete(fn)
    },
    () => state,
  )
}

const url = (p: string) => modelBase().replace(/\/?$/, '/') + p

export async function checkModel() {
  try {
    const cache = await caches.open(CACHE)
    const ok = (await Promise.all(FILES.map((f) => cache.match(url(f.path))))).every(Boolean)
    set({ model: ok ? 'ready' : 'missing' })
    return ok
  } catch {
    set({ model: 'error', error: 'This device can’t store the model' })
    return false
  }
}

export async function downloadModel() {
  if (state.model === 'downloading') return
  const cache = await caches.open(CACHE)
  let done = 0
  set({ model: 'downloading', loaded: 0, error: '' })
  try {
    for (const f of FILES) {
      if (await cache.match(url(f.path))) {
        done += f.bytes
        continue
      }
      const res = await fetch(url(f.path))
      if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`)
      const reader = res.body.getReader()
      const parts: Uint8Array[] = []
      for (;;) {
        const { done: end, value } = await reader.read()
        if (end) break
        parts.push(value)
        done += value.length
        set({ loaded: done })
      }
      await cache.put(url(f.path), new Response(new Blob(parts as BlobPart[])))
    }
    set({ model: 'ready' })
    void indexOpenNotes()
  } catch (e) {
    set({ model: 'error', error: e instanceof Error ? e.message : String(e) })
  }
}

export async function removeModel() {
  worker?.terminate()
  worker = null
  await caches.delete(CACHE)
  set({ model: 'missing' })
}

export const MODEL_SIZE = TOTAL_BYTES

// ---------------------------------------------------------------------------
// Reading (one batch at a time, in a worker)

let worker: Worker | null = null
let nextId = 1
let queue: Promise<unknown> = Promise.resolve()

function readLines(lines: { x: number; y: number }[][][]): Promise<string[]> {
  const job = queue.then(
    () =>
      new Promise<string[]>((resolve, reject) => {
        worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
        const id = nextId++
        const w = worker
        const onMsg = (e: MessageEvent<{ id: number; texts?: string[]; error?: string }>) => {
          if (e.data.id !== id) return
          w.removeEventListener('message', onMsg)
          if (e.data.error) reject(new Error(e.data.error))
          else resolve(e.data.texts ?? [])
        }
        w.addEventListener('message', onMsg)
        w.postMessage({ type: 'read', id, base: modelBase(), wasmBase: new URL(`${import.meta.env.BASE_URL}ort/`, location.href).href, lines })
      }),
  )
  queue = job.catch(() => {})
  return job
}

const enabled = () => !!getSettings().inkSearch && state.model === 'ready'

/** Read a note's handwriting (lines that changed) and update its search text. */
async function indexDoc(noteId: string, doc: Y.Doc) {
  const meta = getNote(noteId)
  if (!meta || !enabled()) return
  const lines = [...doc.share.keys()]
    .filter((k) => k.startsWith('ink:'))
    .flatMap((k) => inkLines([...doc.getMap<Stroke>(k).values()]))
  const known = meta.inkSeg ?? {}
  const todo = lines.filter((l) => !(l.key in known))
  const seg: Record<string, string> = {}
  for (const l of lines) if (l.key in known) seg[l.key] = known[l.key]
  for (let i = 0; i < todo.length; i += 6) {
    set({ working: `Reading handwriting in “${meta.title}”…` })
    const batch = todo.slice(i, i + 6)
    const texts = await readLines(batch.map((l) => l.strokes))
    batch.forEach((l, j) => (seg[l.key] = texts[j] ?? ''))
  }
  set({ working: '' })
  const inkText = lines
    .map((l) => seg[l.key])
    .filter(Boolean)
    .join(' · ')
  const same = Object.keys(seg).length === Object.keys(known).length && Object.keys(seg).every((k) => known[k] === seg[k])
  if (!same || (meta.inkText ?? '') !== inkText) updateNote(noteId, { inkSeg: seg, inkText })
}

const open = new Map<string, Y.Doc>()

async function indexOpenNotes() {
  for (const [id, doc] of open) await indexDoc(id, doc).catch(() => {})
}

/** Read every note's handwriting (Settings → Read all notes). */
export async function indexAllNotes() {
  if (!enabled()) return
  for (const n of listNotes()) {
    if (n.trashedAt) continue
    await withNoteDoc(n.id, (doc) => indexDoc(n.id, doc)).catch(() => {})
  }
  set({ working: '' })
}

let started = false
export function startInkSearch() {
  if (started) return
  started = true
  void checkModel()
  const timers = new Map<string, number>()
  const offs = new Map<string, () => void>()
  onNoteDocOpen((id, doc, isOpen) => {
    if (isOpen) {
      open.set(id, doc)
      const schedule = () => {
        window.clearTimeout(timers.get(id))
        // A few seconds after writing stops.
        timers.set(id, window.setTimeout(() => void indexDoc(id, doc).catch(() => {}), 4000))
      }
      const onUpdate = () => enabled() && schedule()
      doc.on('update', onUpdate)
      offs.set(id, () => doc.off('update', onUpdate))
      if (enabled()) schedule()
    } else {
      open.delete(id)
      window.clearTimeout(timers.get(id))
      offs.get(id)?.()
      offs.delete(id)
    }
  })
  subscribeSettings(() => enabled() && void indexOpenNotes())
}
