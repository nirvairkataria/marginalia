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
  killWorker('Model removed')
  await caches.delete(CACHE_NAME)
  set({ status: 'missing' })
}

let worker: Worker | null = null
let loaded: Promise<void> | null = null
let nextId = 1
const pending = new Map<number, { resolve: (s: string) => void; reject: (e: Error) => void }>()

/** What the engine is doing (shown in the pad), and how it runs (shown in Settings). */
export const engine = { stage: '', threads: 0, lastMs: 0, fallback: false }
const engineListeners = new Set<() => void>()
const engineChanged = () => engineListeners.forEach((l) => l())
export function onEngineChange(fn: () => void) {
  engineListeners.add(fn)
  return () => engineListeners.delete(fn)
}

// Multi-threaded start can hang on some systems (it needs cross-origin isolation to work
// end to end). If it does, we restart single-threaded and remember that on this device.
const THREADS_KEY = 'marginalia:hwmath:threads'
const wantThreads = () => {
  try {
    return localStorage.getItem(THREADS_KEY) === '1' ? 1 : 4
  } catch {
    return 4
  }
}
const LOAD_TIMEOUT = 40_000
const RECOGNIZE_TIMEOUT = 30_000

function killWorker(reason: string) {
  worker?.terminate()
  worker = null
  loaded = null
  for (const p of pending.values()) p.reject(new Error(reason))
  pending.clear()
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms)
    p.then(
      (v) => (window.clearTimeout(t), resolve(v)),
      (e) => (window.clearTimeout(t), reject(e)),
    )
  })
}

function ensureWorker(): Promise<void> {
  if (loaded) return loaded
  const threads = wantThreads()
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  worker = w
  const start = new Promise<void>((resolve, reject) => {
    w.onmessage = (e) => {
      const m = e.data
      if (m.type === 'loaded') resolve()
      else if (m.type === 'error') reject(new Error(m.error))
      else if (m.type === 'stage') {
        engine.stage = m.text
        engineChanged()
      } else if (m.type === 'threads') {
        engine.threads = m.n
        engineChanged()
      } else if (m.type === 'result') {
        const p = pending.get(m.id)
        pending.delete(m.id)
        if (!p) return
        if (m.error) p.reject(new Error(m.error))
        else {
          engine.lastMs = lastMs = m.ms
          engineChanged()
          p.resolve(m.latex)
        }
      }
    }
    w.onerror = (e) => reject(new Error(e.message || 'The recogniser failed to start'))
    w.onmessageerror = () => reject(new Error('The recogniser sent an unreadable message'))
    const simulateHang = import.meta.env.DEV && (() => {
      try {
        return localStorage.getItem('marginalia:hwmath:simulate-hang') === '1'
      } catch {
        return false
      }
    })()
    w.postMessage({ type: 'load', base: modelBase(), wasmBase: wasmBase(), threads, simulateHang })
  })
  loaded = withTimeout(start, LOAD_TIMEOUT, 'Starting the recogniser').then(
    () => {
      engine.stage = ''
      engineChanged()
    },
    (e) => {
      killWorker(e instanceof Error ? e.message : String(e))
      throw e
    },
  )
  return loaded
}

/** Time the last recognition took (ms), for the UI / tests. */
export let lastMs = 0

function runOnce(strokes: Stroke[]): Promise<string> {
  return ensureWorker().then(() => {
    const id = nextId++
    const job = new Promise<string>((resolve, reject) => {
      pending.set(id, { resolve, reject })
      worker!.postMessage({ type: 'recognize', id, strokes })
    })
    return withTimeout(job, RECOGNIZE_TIMEOUT, 'Reading the handwriting').catch((e) => {
      killWorker(e instanceof Error ? e.message : String(e))
      throw e
    })
  })
}

/**
 * Recognise handwritten maths. Strokes are in any coordinate system (only their
 * shape matters). If the multi-threaded engine stalls, falls back to one thread
 * (slower, but works everywhere) and keeps using it on this device.
 */
export async function recognize(strokes: Stroke[]): Promise<string> {
  if (!strokes.some((s) => s.length)) return ''
  try {
    return await runOnce(strokes)
  } catch (e) {
    if (wantThreads() === 1) throw e
    try {
      localStorage.setItem(THREADS_KEY, '1')
    } catch {
      /* in-memory only */
    }
    engine.fallback = true
    engine.stage = 'Restarting the engine with one thread…'
    engineChanged()
    return runOnce(strokes)
  }
}

/** Start loading the model in the background (e.g. when the pad opens). */
export function warmUp() {
  if (state.status === 'ready') void ensureWorker().catch(() => {})
}

if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__hwmath = { recognize, downloadModel, checkModel, getModelState, engine, get lastMs() { return lastMs } }
