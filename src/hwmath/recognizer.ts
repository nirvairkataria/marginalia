import katex from 'katex'
import { useSyncExternalStore } from 'react'
import { CACHE_NAME, fileUrl, MODEL_FILES, modelBase, modelBytes, modelFiles, VARIANTS, type Variant } from './model'
import { NATIVE, nativeHasFiles, nativeRecognize, nativeRemove, nativeSave } from './native'
import { strokesToTensorData, type Stroke } from './render'
import { cleanLatex, LatexTokenizer, sameReading, type TokenizerData } from './tokenizer'

/**
 * Main-thread side of handwriting recognition: model download (with progress),
 * the engine, and recognise(strokes) -> LaTeX readings.
 *
 * Three engines:
 *  - desktop app: natively (fast; offers alternative readings);
 *  - browsers with WebGPU (recent tablets): on the graphics chip, with a
 *    smaller 4-bit model (fast; offers alternative readings);
 *  - other browsers: WebAssembly on the CPU, one reading at a time.
 */

/** Files kept in Cache Storage: all of them in a browser, only the tokenizer in the desktop app. */
const isNet = (path: string) => path.endsWith('.onnx')
const inCache = (path: string) => !NATIVE || !isNet(path)

export type ModelState =
  | { status: 'unknown' }
  /** bytes: size of the download this device needs */
  | { status: 'missing'; bytes: number }
  | { status: 'downloading'; loaded: number; total: number }
  /** upgrade: a faster version for this device's graphics chip can be downloaded (bytes) */
  | { status: 'ready'; upgrade?: number }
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

// --- which engine / files this device uses ----------------------------------

/** Settings / fallback: don't use the graphics chip on this device. */
const GPU_KEY = 'marginalia:hwmath:gpu'
const gpuOff = () => {
  try {
    return localStorage.getItem(GPU_KEY) === 'off'
  } catch {
    return false
  }
}
export function setGpuAllowed(on: boolean) {
  try {
    if (on) localStorage.removeItem(GPU_KEY)
    else localStorage.setItem(GPU_KEY, 'off')
  } catch {
    /* in-memory only */
  }
  gpuProbe = null
  killGpuWorker('Engine changed')
  void checkModel()
}

interface GpuAdapterLike {
  features: { has(f: string): boolean }
}
let gpuProbe: Promise<Variant | null> | null = null
/** The model variant for this device's graphics chip, if WebGPU works here. */
function probeGpu(): Promise<Variant | null> {
  gpuProbe ??= (async () => {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(o?: object): Promise<GpuAdapterLike | null> } }).gpu
    if (NATIVE || !gpu || gpuOff()) return null
    try {
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' })
      if (!adapter) return null
      return adapter.features.has('shader-f16') ? 'q4f16' : 'q4'
    } catch {
      return null
    }
  })()
  return gpuProbe
}

/** Browser: the variant whose files are downloaded and in use (null: none yet). */
let webVariant: Variant | null = null

async function cachedVariant(v: Variant): Promise<boolean> {
  const cache = await caches.open(CACHE_NAME)
  const base = modelBase()
  return (await Promise.all(modelFiles(v).map((f) => cache.match(fileUrl(base, f.path))))).every(Boolean)
}

/** The variant to download on this device. */
async function wantedVariant(): Promise<Variant> {
  return NATIVE ? 'int8' : ((await probeGpu()) ?? 'int8')
}

export async function checkModel(): Promise<boolean> {
  try {
    if (NATIVE) return await checkNative()
    const want = await wantedVariant()
    // Prefer what this device should use, else anything already downloaded.
    webVariant = null
    for (const v of [want, ...VARIANTS.filter((x) => x !== want)]) {
      if (await cachedVariant(v)) {
        webVariant = v
        break
      }
    }
    const upgrade = webVariant === 'int8' && want !== 'int8' ? modelBytes(want) : undefined
    if (state.status === 'unknown' || state.status === 'missing' || state.status === 'ready') {
      set(webVariant ? { status: 'ready', upgrade } : { status: 'missing', bytes: modelBytes(want) })
    }
    return !!webVariant
  } catch {
    set({ status: 'error', error: 'This device can’t store the handwriting model (browser storage unavailable).' })
    return false
  }
}

async function checkNative(): Promise<boolean> {
  const cache = await caches.open(CACHE_NAME)
  const base = modelBase()
  const cached = await Promise.all(MODEL_FILES.filter((f) => inCache(f.path)).map((f) => cache.match(fileUrl(base, f.path))))
  let ok = cached.every(Boolean)
  if (ok && !(await nativeHasFiles())) {
    ok = false
    // Downloaded before the desktop app had its own engine: move the files over (no download).
    const old = await Promise.all(MODEL_FILES.filter((f) => isNet(f.path)).map((f) => cache.match(fileUrl(base, f.path))))
    if (old.every(Boolean) && state.status !== 'downloading') {
      void downloadModel().catch(() => {})
      return false
    }
  }
  if (state.status === 'unknown' || state.status === 'missing' || state.status === 'ready') set(ok ? { status: 'ready' } : { status: 'missing', bytes: modelBytes('int8') })
  return ok
}

let downloading: Promise<void> | null = null
/** Download the model files once, with progress; resumes by skipping files already cached. */
export function downloadModel(): Promise<void> {
  downloading ??= (async () => {
    const base = modelBase()
    const cache = await caches.open(CACHE_NAME)
    let done = 0
    const variant = await wantedVariant()
    const total = modelBytes(variant)
    set({ status: 'downloading', loaded: 0, total })
    try {
      const nativeHas = NATIVE && (await nativeHasFiles())
      for (const f of modelFiles(variant)) {
        const url = fileUrl(base, f.path)
        const progress = (n: number) => {
          done += n
          set({ status: 'downloading', loaded: done, total })
        }
        if (!inCache(f.path)) {
          // Desktop: straight into the app's data folder (from an older cached copy if there is one).
          if (!nativeHas) {
            const res = (await cache.match(url)) ?? (await fetch(url))
            if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${f.path}`)
            await nativeSave(f.path, res.body, progress)
          } else progress(f.bytes)
          await cache.delete(url)
          continue
        }
        if (await cache.match(url)) {
          progress(f.bytes)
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
          progress(value.length)
        }
        await cache.put(url, new Response(new Blob(chunks as BlobPart[]), { headers: { 'Content-Type': 'application/octet-stream' } }))
      }
      // The other variants' networks aren't needed any more (e.g. the graphics-chip one,
      // downloaded in the tablet's browser before the app ran the engine natively).
      const keep = new Set(modelFiles(variant).map((f) => f.path))
      for (const v of VARIANTS) for (const f of modelFiles(v)) if (!keep.has(f.path) || (NATIVE && isNet(f.path))) await cache.delete(fileUrl(base, f.path))
      if (!NATIVE) {
        // The engine itself, so it also works offline (the app's offline cache keeps it).
        const runtime = variant === 'int8' ? ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'] : ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']
        await Promise.all(runtime.map((f) => fetch(wasmBase() + f).catch(() => null)))
        const switching = webVariant !== variant
        webVariant = variant
        if (switching) {
          killWorker('Engine changed')
          killGpuWorker('Engine changed')
        }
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
  killGpuWorker('Model removed')
  tokenizer = null
  webVariant = null
  if (NATIVE) await nativeRemove()
  await caches.delete(CACHE_NAME)
  set({ status: 'missing', bytes: modelBytes(await wantedVariant()) })
}

let worker: Worker | null = null
let loaded: Promise<void> | null = null
let nextId = 1
const pending = new Map<number, { resolve: (s: string) => void; reject: (e: Error) => void }>()

/** What the engine is doing (shown in the pad), and how it runs (shown in Settings). */
export const engine: { stage: string; threads: number; lastMs: number; fallback: boolean; device: '' | 'native' | 'gpu' | 'cpu'; gpuError: string } = {
  stage: '',
  threads: 0,
  lastMs: 0,
  fallback: false,
  device: '',
  gpuError: '',
}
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
        engine.device = 'cpu'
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

/** Readings of some handwriting, best first. */
export interface Readings {
  latex: string[]
  /** true when these are the final readings (with alternatives, in the desktop app) */
  final: boolean
}

/** Whether the engine in use offers alternative readings (desktop app, graphics chip). */
export function offersAlternatives(): boolean {
  if (NATIVE) return true
  return !!webVariant && webVariant !== 'int8' && !gpuOff() && engine.device !== 'cpu'
}

/**
 * Recognise handwritten maths. Strokes are in any coordinate system (only their
 * shape matters).
 *  - 'quick': the single most likely reading, as fast as possible (while writing).
 *  - 'best': up to three different readings, best first (when writing pauses);
 *    the same as 'quick' where alternatives aren't available.
 */
export async function recognize(strokes: Stroke[], mode: 'quick' | 'best' = 'quick'): Promise<Readings> {
  if (!strokes.some((s) => s.length)) return { latex: [], final: true }
  if (NATIVE) return recognizeNative(strokes, mode)
  if (webVariant && webVariant !== 'int8') return recognizeGpu(strokes, mode)
  const latex = await recognizeWasm(strokes)
  return { latex: latex ? [latex] : [], final: true }
}

/** Up to three different readings that are valid LaTeX (the first is always kept). */
function pick(list: string[]): string[] {
  const out: string[] = []
  for (const latex of list) {
    if (latex && !out.some((x) => sameReading(x, latex)) && (!out.length || renders(latex))) out.push(latex)
    if (out.length === 3) break
  }
  return out
}

// --- browsers with WebGPU: the graphics-chip engine --------------------------

let gpuWorker: Worker | null = null
let gpuLoaded: Promise<void> | null = null
const gpuPending = new Map<number, { resolve: (r: { readings: string[]; final: boolean }) => void; reject: (e: Error) => void }>()
// Development: tests on a software GPU (very slow) can allow more time.
const devTimeout = (ms: number) => {
  if (!import.meta.env.DEV) return ms
  try {
    return Number(localStorage.getItem('marginalia:hwmath:gpu-timeout')) || ms
  } catch {
    return ms
  }
}
const GPU_LOAD_TIMEOUT = devTimeout(120_000)
const GPU_RECOGNIZE_TIMEOUT = devTimeout(60_000)

function killGpuWorker(reason: string) {
  gpuWorker?.terminate()
  gpuWorker = null
  gpuLoaded = null
  for (const p of gpuPending.values()) p.reject(new Error(reason))
  gpuPending.clear()
}

/** The graphics chip didn't work here: use the CPU from now on (Settings can turn it back on). */
function gpuFailed(error: string) {
  engine.gpuError = error
  engine.fallback = true
  try {
    localStorage.setItem(GPU_KEY, 'off')
  } catch {
    /* in-memory only */
  }
  engineChanged()
}

function ensureGpuWorker(): Promise<void> {
  if (gpuLoaded) return gpuLoaded
  const variant = webVariant!
  const w = new Worker(new URL('./gpuWorker.ts', import.meta.url), { type: 'module' })
  gpuWorker = w
  const start = new Promise<void>((resolve, reject) => {
    w.onmessage = (e) => {
      const m = e.data
      if (m.type === 'loaded') resolve()
      else if (m.type === 'error') reject(new Error(m.error))
      else if (m.type === 'stage') {
        engine.stage = m.text
        engineChanged()
      } else if (m.type === 'gpu-failed') gpuFailed(m.error)
      else if (m.type === 'ep') {
        engine.device = m.ep === 'webgpu' ? 'gpu' : 'cpu'
        engine.threads = m.ep === 'webgpu' ? 0 : m.threads
        engineChanged()
      } else if (m.type === 'result') {
        const p = gpuPending.get(m.id)
        gpuPending.delete(m.id)
        if (!p) return
        if (m.error) p.reject(new Error(m.error))
        else {
          engine.lastMs = lastMs = m.ms
          engineChanged()
          p.resolve({ readings: m.readings, final: m.final })
        }
      }
    }
    w.onerror = (e) => reject(new Error(e.message || 'The recogniser failed to start'))
    w.postMessage({ type: 'load', base: modelBase(), wasmBase: wasmBase(), variant, ep: gpuOff() ? 'wasm' : 'webgpu', threads: wantThreads() })
  })
  gpuLoaded = withTimeout(start, GPU_LOAD_TIMEOUT, 'Starting the recogniser').then(
    () => {
      engine.stage = ''
      engineChanged()
    },
    (e) => {
      // A start that never finishes on the graphics chip: next time, the CPU.
      if (!gpuOff()) gpuFailed(e instanceof Error ? e.message : String(e))
      killGpuWorker(e instanceof Error ? e.message : String(e))
      throw e
    },
  )
  return gpuLoaded
}

async function recognizeGpu(strokes: Stroke[], mode: 'quick' | 'best'): Promise<Readings> {
  await ensureGpuWorker()
  const id = nextId++
  const job = new Promise<{ readings: string[]; final: boolean }>((resolve, reject) => {
    gpuPending.set(id, { resolve, reject })
    gpuWorker!.postMessage({ type: 'recognize', id, strokes, mode })
  })
  const r = await withTimeout(job, GPU_RECOGNIZE_TIMEOUT, 'Reading the handwriting').catch((e) => {
    if (engine.device === 'gpu') gpuFailed(e instanceof Error ? e.message : String(e))
    killGpuWorker(e instanceof Error ? e.message : String(e))
    throw e
  })
  return { latex: pick(r.readings), final: r.final }
}

/**
 * Browser engine. If the multi-threaded engine stalls, falls back to one thread
 * (slower, but works everywhere) and keeps using it on this device.
 */
async function recognizeWasm(strokes: Stroke[]): Promise<string> {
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

// --- desktop: native engine ---------------------------------------------------

let tokenizer: Promise<LatexTokenizer> | null = null
function getTokenizer(): Promise<LatexTokenizer> {
  tokenizer ??= (async () => {
    const cache = await caches.open(CACHE_NAME)
    const res = await cache.match(fileUrl(modelBase(), 'tokenizer.json'))
    if (!res) throw new Error('The handwriting model isn’t downloaded')
    return new LatexTokenizer((await res.json()) as TokenizerData)
  })()
  tokenizer.catch(() => (tokenizer = null))
  return tokenizer
}

/** Alternatives are only offered if they're valid LaTeX. */
function renders(latex: string): boolean {
  try {
    katex.renderToString(latex, { throwOnError: true, displayMode: true })
    return true
  } catch {
    return false
  }
}

let nativeStarted = false
async function recognizeNative(strokes: Stroke[], mode: 'quick' | 'best'): Promise<Readings> {
  const tok = await getTokenizer()
  if (!nativeStarted) {
    engine.stage = 'Starting the recogniser…'
    engineChanged()
  }
  try {
    const r = await nativeRecognize(strokesToTensorData(strokes), mode === 'best' ? 'beam' : 'greedy', 5)
    nativeStarted = true
    engine.stage = ''
    engine.threads = r.threads
    engine.lastMs = lastMs = r.ms
    engineChanged()
    engine.device = 'native'
    return { latex: pick(r.readings.map((reading) => cleanLatex(tok.decode(reading.ids)))), final: mode === 'best' }
  } catch (e) {
    engine.stage = ''
    engineChanged()
    throw e instanceof Error ? e : new Error(String(e))
  }
}

/** Start loading the model in the background (e.g. when the pad opens). */
export function warmUp() {
  if (state.status !== 'ready') return
  if (!NATIVE && webVariant && webVariant !== 'int8') return void ensureGpuWorker().catch(() => {})
  if (!NATIVE) return void ensureWorker().catch(() => {})
  // Load the model now (a blank page reads as nothing), so the first real reading is quick.
  if (!nativeStarted) void recognizeNative([[{ x: 0, y: 0 }, { x: 0.01, y: 0 }]], 'quick').catch(() => {})
}

if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__hwmath = { recognize, downloadModel, checkModel, getModelState, engine, get lastMs() { return lastMs } }
