/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/webgpu'
import { CACHE_NAME, fileUrl, modelFiles, type Variant } from './model'
import { strokesToTensorData, SIZE, type Stroke } from './render'
import { cleanLatex, LatexTokenizer, sameReading, type TokenizerData } from './tokenizer'

/**
 * The recogniser on the device's graphics chip (WebGPU), for tablets and
 * browsers. The decoder's attention cache stays on the graphics chip between
 * steps (copying it in and out every step is what makes the WebAssembly
 * engine slow). If WebGPU doesn't start, the same files run on the CPU.
 *
 *  - quick: the single most likely reading (while writing);
 *  - best: a beam search, up to five readings, best first (when writing pauses).
 */

type Ep = 'webgpu' | 'wasm'
type Req =
  | { type: 'load'; base: string; wasmBase: string; variant: Variant; ep: Ep; threads: number }
  | { type: 'recognize'; id: number; strokes: Stroke[]; mode: 'quick' | 'best' }

const stage = (text: string) => self.postMessage({ type: 'stage', text })

let encoder: ort.InferenceSession | null = null
let decoder: ort.InferenceSession | null = null
let tokenizer: LatexTokenizer | null = null
let ep: Ep = 'webgpu'
let pastNames: string[] = []
let loading: Promise<void> | null = null
let queue: Promise<void> = Promise.resolve()

const MAX_TOKENS = 256
const BOS = 0
const EOS = 2
const HEADS = 16
const HEAD_DIM = 64
const BEAMS = 5

async function file(base: string, path: string): Promise<Response> {
  const hit = await (await caches.open(CACHE_NAME)).match(fileUrl(base, path))
  if (!hit) throw new Error(`Model file missing: ${path}`)
  return hit
}

async function createSessions(encBytes: Uint8Array, decBytes: Uint8Array, which: Ep) {
  const base: ort.InferenceSession.SessionOptions = { executionProviders: [which], graphOptimizationLevel: 'all' }
  encoder = await ort.InferenceSession.create(encBytes, base)
  // On the graphics chip, the decoder's outputs stay there (fed straight back in).
  decoder = await ort.InferenceSession.create(decBytes, which === 'webgpu' ? { ...base, preferredOutputLocation: 'gpu-buffer' } : base)
  pastNames = decoder.inputNames.filter((n) => n.startsWith('past_key_values'))
  ep = which
}

async function load(msg: Extract<Req, { type: 'load' }>) {
  ort.env.wasm.wasmPaths = msg.wasmBase
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(msg.threads, navigator.hardwareConcurrency || 2)) : 1
  stage('Loading the model…')
  const [tok, enc, dec] = await Promise.all(modelFiles(msg.variant).map((f) => file(msg.base, f.path)))
  tokenizer = new LatexTokenizer((await tok.json()) as TokenizerData)
  const encBytes = new Uint8Array(await enc.arrayBuffer())
  const decBytes = new Uint8Array(await dec.arrayBuffer())
  if (msg.ep === 'webgpu') {
    try {
      stage('Starting the engine on the graphics chip…')
      await createSessions(encBytes, decBytes, 'webgpu')
      // Compile the graphics programs now, so the first real reading is quick.
      stage('Preparing the graphics chip (first time only)…')
      await greedy(new Float32Array(SIZE * SIZE).fill((1 - 0.9545467) / 0.15394445), 2)
    } catch (e) {
      self.postMessage({ type: 'gpu-failed', error: e instanceof Error ? e.message : String(e) })
      await release()
      stage('Graphics chip unavailable: starting on the CPU…')
      await createSessions(encBytes, decBytes, 'wasm')
    }
  } else {
    stage('Starting the engine…')
    await createSessions(encBytes, decBytes, 'wasm')
  }
  self.postMessage({ type: 'ep', ep, threads: ort.env.wasm.numThreads })
}

async function release() {
  await encoder?.release().catch(() => {})
  await decoder?.release().catch(() => {})
  encoder = decoder = null
}

// ---------------------------------------------------------------------------
// Decoding

type Cache = Map<string, ort.Tensor>

const free = (t: ort.Tensor | undefined) => {
  if (t && t.location === 'gpu-buffer') t.dispose()
}

function emptyCache(batch: number): Cache {
  const c: Cache = new Map()
  for (const n of pastNames) c.set(n, new ort.Tensor('float32', new Float32Array(0), [batch, HEADS, 0, HEAD_DIM]))
  return c
}

async function encode(pixels: Float32Array, batch: number): Promise<ort.Tensor> {
  const out = await encoder!.run({ pixel_values: new ort.Tensor('float32', pixels, [1, 1, SIZE, SIZE]) })
  const h = out.last_hidden_state
  const data = (await h.getData()) as Float32Array
  free(h)
  if (batch === 1) return new ort.Tensor('float32', data, h.dims)
  const rep = new Float32Array(data.length * batch)
  for (let b = 0; b < batch; b++) rep.set(data, b * data.length)
  return new ort.Tensor('float32', rep, [batch, h.dims[1], h.dims[2]])
}

/**
 * One decoder step for a batch of last tokens. Returns each row's logits and
 * updates the cache (the cross-attention part is kept from the first step).
 */
async function step(tokens: number[], hidden: ort.Tensor, useCache: boolean, cache: Cache): Promise<{ logits: Float32Array; vocab: number }> {
  const batch = tokens.length
  const feeds: Record<string, ort.Tensor> = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens.map((t) => BigInt(t))), [batch, 1]),
    encoder_hidden_states: hidden,
    use_cache_branch: new ort.Tensor('bool', new Uint8Array([useCache ? 1 : 0]), [1]),
  }
  for (const n of pastNames) feeds[n] = cache.get(n)!
  const res = await decoder!.run(feeds)
  const lt = res.logits
  const all = (await lt.getData()) as Float32Array
  free(lt)
  const [, seq, vocab] = lt.dims
  const logits = new Float32Array(batch * vocab)
  for (let b = 0; b < batch; b++) logits.set(all.subarray((b * seq + seq - 1) * vocab, (b * seq + seq) * vocab), b * vocab)
  for (const n of pastNames) {
    const t = res[n.replace('past_key_values', 'present')]
    const old = cache.get(n)
    const same = t && old && t.location === 'gpu-buffer' && old.location === 'gpu-buffer' && t.gpuBuffer === old.gpuBuffer
    if (useCache && n.includes('.encoder.')) {
      if (!same) free(t) // fixed after the first step
      continue
    }
    cache.set(n, t)
    if (!same) free(old)
  }
  return { logits, vocab }
}

function argmax(xs: Float32Array, from: number, to: number) {
  let best = from
  for (let i = from + 1; i < to; i++) if (xs[i] > xs[best]) best = i
  return best - from
}

async function greedy(pixels: Float32Array, maxTokens = MAX_TOKENS): Promise<number[]> {
  const hidden = await encode(pixels, 1)
  const cache = emptyCache(1)
  const out: number[] = []
  let last = BOS
  try {
    for (let i = 0; i < maxTokens; i++) {
      const { logits, vocab } = await step([last], hidden, i > 0, cache)
      const best = argmax(logits, 0, vocab)
      if (best === EOS) break
      out.push(best)
      last = best
    }
  } finally {
    for (const t of cache.values()) free(t)
  }
  return out
}

function logSoftmax(xs: Float32Array, from: number, to: number): Float32Array {
  let max = -Infinity
  for (let i = from; i < to; i++) if (xs[i] > max) max = xs[i]
  let sum = 0
  for (let i = from; i < to; i++) sum += Math.exp(xs[i] - max)
  const lse = max + Math.log(sum)
  const out = new Float32Array(to - from)
  for (let i = from; i < to; i++) out[i - from] = xs[i] - lse
  return out
}

function topK(xs: Float32Array, k: number): [number, number][] {
  const best: [number, number][] = []
  for (let i = 0; i < xs.length; i++) {
    if (best.length < k || xs[i] > best[best.length - 1][1]) {
      best.push([i, xs[i]])
      best.sort((a, b) => b[1] - a[1])
      if (best.length > k) best.pop()
    }
  }
  return best
}

const norm = (len: number) => Math.pow(len, 0.7)
const sameSeq = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** Reorder the self-attention cache rows (batch axis) to follow their beams. */
async function reorder(cache: Cache, origin: number[]) {
  for (const n of pastNames) {
    if (n.includes('.encoder.')) continue // identical for every beam
    const t = cache.get(n)!
    const data = (await t.getData()) as Float32Array
    const row = data.length / t.dims[0]
    const out = new Float32Array(data.length)
    origin.forEach((o, i) => out.set(data.subarray(o * row, (o + 1) * row), i * row))
    cache.set(n, new ort.Tensor('float32', out, t.dims))
    free(t)
  }
}

/** The k most likely readings, best first (length-normalised log probability). */
async function beam(pixels: Float32Array, k: number): Promise<number[][]> {
  const hidden = await encode(pixels, k)
  const cache = emptyCache(k)
  try {
    const first = await step(new Array(k).fill(BOS), hidden, false, cache)
    let beams: { seq: number[]; score: number }[] = topK(logSoftmax(first.logits, 0, first.vocab), k)
      .filter(([t]) => t !== EOS)
      .map(([t, s]) => ({ seq: [t], score: s }))
    if (!beams.length) return []
    while (beams.length < k) beams.push(beams[0])
    const finished: { seq: number[]; score: number }[] = []
    for (let i = 1; i < MAX_TOKENS; i++) {
      const { logits, vocab } = await step(
        beams.map((b) => b.seq[b.seq.length - 1]),
        hidden,
        true,
        cache,
      )
      const cands: { b: number; t: number; s: number }[] = []
      beams.forEach((bm, b) => {
        for (const [t, s] of topK(logSoftmax(logits, b * vocab, (b + 1) * vocab), k)) cands.push({ b, t, s: bm.score + s })
      })
      cands.sort((x, y) => y.s - x.s)
      const next: { seq: number[]; score: number }[] = []
      const origin: number[] = []
      for (const c of cands) {
        if (c.t === EOS) {
          const seq = beams[c.b].seq
          if (!finished.some((f) => sameSeq(f.seq, seq))) finished.push({ seq, score: c.s / norm(seq.length + 1) })
        } else if (next.length < k) {
          next.push({ seq: [...beams[c.b].seq, c.t], score: c.s })
          origin.push(c.b)
        }
        if (next.length === k && finished.length >= k) break
      }
      if (finished.length >= k) {
        finished.sort((a, b) => b.score - a.score)
        finished.length = k
        const bestAlive = Math.max(...next.map((n) => n.score / norm(n.seq.length + 1)))
        if (bestAlive <= finished[k - 1].score) break
      }
      if (!next.length) break
      while (next.length < k) {
        next.push(next[0])
        origin.push(origin[0])
      }
      if (origin.some((o, j) => o !== j)) await reorder(cache, origin)
      beams = next
    }
    for (const b of beams) if (!finished.some((f) => sameSeq(f.seq, b.seq))) finished.push({ seq: b.seq, score: b.score / norm(b.seq.length + 1) })
    finished.sort((a, b) => b.score - a.score)
    return finished.slice(0, k).map((f) => f.seq)
  } finally {
    for (const t of cache.values()) free(t)
  }
}

async function recognize(strokes: Stroke[], mode: 'quick' | 'best'): Promise<string[]> {
  if (!encoder || !decoder || !tokenizer) throw new Error('Model not loaded')
  const pixels = strokesToTensorData(strokes)
  // Alternatives only on the graphics chip (on the CPU, a beam search is too slow here).
  const seqs = mode === 'best' && ep === 'webgpu' ? await beam(pixels, BEAMS) : [await greedy(pixels)]
  const out: string[] = []
  for (const s of seqs) {
    const latex = cleanLatex(tokenizer.decode(s))
    if (latex && !out.some((x) => sameReading(x, latex))) out.push(latex)
  }
  return out
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const msg = e.data
  if (msg.type === 'load') {
    try {
      loading ??= load(msg)
      await loading
      self.postMessage({ type: 'loaded' })
    } catch (err) {
      loading = null
      self.postMessage({ type: 'error', error: err instanceof Error ? err.message : String(err) })
    }
  } else if (msg.type === 'recognize') {
    // One reading at a time (a session can't run twice at once).
    const turn = queue
    let done = () => {}
    queue = new Promise<void>((r) => (done = r))
    await turn
    try {
      const t0 = performance.now()
      const readings = await recognize(msg.strokes, msg.mode)
      self.postMessage({ type: 'result', id: msg.id, readings, final: msg.mode === 'best' || ep !== 'webgpu', ms: Math.round(performance.now() - t0) })
    } catch (err) {
      self.postMessage({ type: 'result', id: msg.id, error: err instanceof Error ? err.message : String(err) })
    } finally {
      done()
    }
  }
}
