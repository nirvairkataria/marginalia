/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm'
import { CACHE_NAME, fileUrl, MODEL_FILES } from './model'
import { strokesToTensorData, SIZE, type Stroke } from './render'
import { LatexTokenizer, type TokenizerData } from './tokenizer'

/**
 * Runs the recogniser off the main thread: encoder once per drawing, then a
 * greedy step-by-step decoder that reuses its attention cache.
 */

let simulateHang = false
type Req = { type: 'load'; base: string; wasmBase: string; threads: number; simulateHang?: boolean } | { type: 'recognize'; id: number; strokes: Stroke[] }

const stage = (text: string) => self.postMessage({ type: 'stage', text })

let encoder: ort.InferenceSession | null = null
let decoder: ort.InferenceSession | null = null
let tokenizer: LatexTokenizer | null = null
let loading: Promise<void> | null = null

const MAX_TOKENS = 256
const BOS = 0
const EOS = 2

async function file(base: string, path: string): Promise<Response> {
  const url = fileUrl(base, path)
  const cache = await caches.open(CACHE_NAME)
  const hit = await cache.match(url)
  if (!hit) throw new Error(`Model file missing: ${path}`)
  return hit
}

async function load(base: string, wasmBase: string, threads: number) {
  ort.env.wasm.wasmPaths = wasmBase
  // Threads need a cross-origin-isolated page (and the main thread may ask for one thread
  // after a multi-threaded start failed on this device).
  const n = self.crossOriginIsolated ? Math.max(1, Math.min(threads, navigator.hardwareConcurrency || 2)) : 1
  ort.env.wasm.numThreads = n
  const opts: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }
  stage('Loading the model…')
  const [tok, enc, dec] = await Promise.all(MODEL_FILES.map((f) => file(base, f.path)))
  tokenizer = new LatexTokenizer((await tok.json()) as TokenizerData)
  const encBytes = new Uint8Array(await enc.arrayBuffer())
  const decBytes = new Uint8Array(await dec.arrayBuffer())
  stage(`Starting the engine (${n === 1 ? '1 thread' : `${n} threads`})…`)
  // Development only: simulate a multi-threaded start that never finishes (to test the fallback).
  if (import.meta.env.DEV && simulateHang && n > 1) await new Promise(() => {})
  encoder = await ort.InferenceSession.create(encBytes, opts)
  decoder = await ort.InferenceSession.create(decBytes, opts)
  self.postMessage({ type: 'threads', n })
}

async function recognize(strokes: Stroke[]): Promise<string> {
  if (!encoder || !decoder || !tokenizer) throw new Error('Model not loaded')
  const pixels = new ort.Tensor('float32', strokesToTensorData(strokes), [1, 1, SIZE, SIZE])
  const { last_hidden_state: hidden } = await encoder.run({ pixel_values: pixels })

  const pastNames = decoder.inputNames.filter((n) => n.startsWith('past_key_values'))
  const feeds: Record<string, ort.Tensor> = {}
  for (const n of pastNames) feeds[n] = new ort.Tensor('float32', new Float32Array(0), [1, 16, 0, 64])
  const out: number[] = []
  let last = BOS
  let useCache = false
  for (let step = 0; step < MAX_TOKENS; step++) {
    const res = await decoder.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from([BigInt(last)]), [1, 1]),
      encoder_hidden_states: hidden,
      use_cache_branch: new ort.Tensor('bool', new Uint8Array([useCache ? 1 : 0]), [1]),
      ...feeds,
    })
    const logits = res.logits.data as Float32Array
    const vocab = res.logits.dims[2]
    const row = logits.subarray(logits.length - vocab)
    let best = 0
    for (let i = 1; i < vocab; i++) if (row[i] > row[best]) best = i
    for (const name of decoder.outputNames) {
      if (!name.startsWith('present')) continue
      const key = name.replace('present', 'past_key_values')
      // The encoder part of the cache is fixed after the first step.
      if (useCache && key.includes('.encoder.')) continue
      feeds[key] = res[name]
    }
    useCache = true
    if (best === EOS) break
    out.push(best)
    last = best
  }
  return cleanLatex(tokenizer.decode(out))
}

/** The model wraps display maths in \[ \]; the editor wants just the formula. */
export function cleanLatex(s: string): string {
  return s
    .trim()
    .replace(/^\\\[\s*/, '')
    .replace(/\s*\\\]$/, '')
    .replace(/^\$+|\$+$/g, '')
    .trim()
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const msg = e.data
  if (msg.type === 'load') {
    try {
      simulateHang = !!msg.simulateHang
      loading ??= load(msg.base, msg.wasmBase, msg.threads)
      await loading
      self.postMessage({ type: 'loaded' })
    } catch (err) {
      loading = null
      self.postMessage({ type: 'error', error: err instanceof Error ? err.message : String(err) })
    }
  } else if (msg.type === 'recognize') {
    try {
      const t0 = performance.now()
      const latex = await recognize(msg.strokes)
      self.postMessage({ type: 'result', id: msg.id, latex, ms: Math.round(performance.now() - t0) })
    } catch (err) {
      self.postMessage({ type: 'result', id: msg.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
}
