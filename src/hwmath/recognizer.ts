import { useSyncExternalStore } from 'react'
import { CACHE_NAME, fileUrl, MODEL_BYTES, MODEL_FILES, modelBase } from './model'
import type { Stroke } from './render'

/**
 * Main-thread side of handwriting recognition: model download (with progress),
 * the worker, and recognise(strokes) -> LaTeX.
 */

export type ModelState =
  | { status: 'unknown' }
  | { status: 'missing' }
  | { status: 'downloading'; loaded: number; total: number }
  | { status: 'ready' }
  | { status: 'error'; error: string }

let state: ModelState = { status: 'unknown' }
const listeners = new Set<() => void>()
const set = (s: ModelState) => {
  state = s
  listeners.forEach((l) => l())
}
export const getModelState = () => state
export function useModelState(): ModelState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      if (state.status === 'unknown') void checkModel()
      return () => listeners.delete(fn)
    },
    () => state,
  )
}

const wasmBase = () => new URL(`${import.meta.env.BASE_URL}ort/`, location.href).href

export async function checkModel(): Promise<boolean> {
  try {
    const cache = await caches.open(CACHE_NAME)
    const base = modelBase()
    const all = await Promise.all(MODEL_FILES.map((f) => cache.match(fileUrl(base, f.path))))
    const ok = all.every(Boolean)
    if (state.status === 'unknown' || state.status === 'missing' || state.status === 'ready') set(ok ? { status: 'ready' } : { status: 'missing' })
    return ok
  } catch {
    set({ status: 'error', error: 'This device can’t store the handwriting model (browser storage unavailable).' })
    return false
  }
}

let downloading: Promise<void> | null = null
/** Download the model files once, with progress; resumes by skipping files already cached. */
export function downloadModel(): Promise<void> {
  downloading ??= (async () => {
    const base = modelBase()
    const cache = await caches.open(CACHE_NAME)
    let done = 0
    set({ status: 'downloading', loaded: 0, total: MODEL_BYTES })
    try {
      for (const f of MODEL_FILES) {
        const url = fileUrl(base, f.path)
        if (await cache.match(url)) {
          done += f.bytes
          continue
        }
        const res = await fetch(url)
        if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${f.path}`)
        const reader = res.body.getReader()
        const chunks: Uint8Array[] = []
        for (;;) {
          const { done: end, value } = await reader.read()
          if (end) break
          chunks.push(value)
          done += value.length
          set({ status: 'downloading', loaded: done, total: MODEL_BYTES })
        }
        await cache.put(url, new Response(new Blob(chunks as BlobPart[]), { headers: { 'Content-Type': 'application/octet-stream' } }))
      }
      set({ status: 'ready' })
    } catch (e) {
      set({ status: 'error', error: e instanceof Error ? e.message : String(e) })
      throw e
    } finally {
      downloading = null
    }
  })()
  return downloading
}

export async function removeModel() {
  worker?.terminate()
  worker = null
  loaded = null
  await caches.delete(CACHE_NAME)
  set({ status: 'missing' })
}

let worker: Worker | null = null
let loaded: Promise<void> | null = null
let nextId = 1
const pending = new Map<number, { resolve: (s: string) => void; reject: (e: Error) => void }>()

function ensureWorker(): Promise<void> {
  if (loaded) return loaded
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  loaded = new Promise<void>((resolve, reject) => {
    worker!.onmessage = (e) => {
      const m = e.data
      if (m.type === 'loaded') resolve()
      else if (m.type === 'error') reject(new Error(m.error))
      else if (m.type === 'result') {
        const p = pending.get(m.id)
        pending.delete(m.id)
        if (!p) return
        if (m.error) p.reject(new Error(m.error))
        else {
          lastMs = m.ms
          p.resolve(m.latex)
        }
      }
    }
    worker!.onerror = (e) => reject(new Error(e.message || 'Recogniser failed to start'))
    worker!.postMessage({ type: 'load', base: modelBase(), wasmBase: wasmBase() })
  })
  loaded.catch(() => {
    worker?.terminate()
    worker = null
    loaded = null
  })
  return loaded
}

/** Time the last recognition took (ms), for the UI / tests. */
export let lastMs = 0

/** Recognise handwritten maths. Strokes are in any coordinate system (only their shape matters). */
export async function recognize(strokes: Stroke[]): Promise<string> {
  if (!strokes.some((s) => s.length)) return ''
  await ensureWorker()
  const id = nextId++
  return new Promise<string>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    worker!.postMessage({ type: 'recognize', id, strokes })
  })
}

/** Start loading the model in the background (e.g. when the pad opens). */
export function warmUp() {
  if (state.status === 'ready') void ensureWorker().catch(() => {})
}

if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__hwmath = { recognize, downloadModel, checkModel, getModelState, get lastMs() { return lastMs } }
