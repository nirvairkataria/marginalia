/// <reference lib="webworker" />
/**
 * Reads handwritten lines (TrOCR small, int8, onnxruntime-web) for search.
 * Each line is drawn like scanned handwriting: black strokes on white, 64 px
 * tall, then stretched to the model's 384 x 384 input (as its own
 * preprocessing does).
 */
import * as ort from 'onnxruntime-web/wasm'
import { CACHE, FILES } from './model'

type Req = { type: 'read'; id: number; base: string; wasmBase: string; lines: { x: number; y: number }[][][] }

let sessions: Promise<{ enc: ort.InferenceSession; dec: ort.InferenceSession; vocab: string[] }> | null = null

async function load(base: string, wasmBase: string) {
  sessions ??= (async () => {
    ort.env.wasm.wasmPaths = wasmBase
    // In the background: few threads, so it never competes with writing.
    ort.env.wasm.numThreads = self.crossOriginIsolated ? 2 : 1
    const cache = await caches.open(CACHE)
    const get = async (p: string) => {
      const r = await cache.match(base.replace(/\/?$/, '/') + p)
      if (!r) throw new Error(`Missing ${p}`)
      return r
    }
    const [tok, enc, dec] = await Promise.all(FILES.map((f) => get(f.path)))
    const tj = (await tok.json()) as { model: { vocab: [string, number][] } }
    const opts: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }
    return {
      enc: await ort.InferenceSession.create(new Uint8Array(await enc.arrayBuffer()), opts),
      dec: await ort.InferenceSession.create(new Uint8Array(await dec.arrayBuffer()), opts),
      vocab: tj.model.vocab.map((v) => v[0]),
    }
  })()
  sessions.catch(() => (sessions = null))
  return sessions
}

const SIZE = 384
const H = 64
const PAD = 8

function pixels(strokes: { x: number; y: number }[][]): Float32Array {
  const pts = strokes.flat()
  const minX = Math.min(...pts.map((p) => p.x))
  const maxX = Math.max(...pts.map((p) => p.x))
  const minY = Math.min(...pts.map((p) => p.y))
  const maxY = Math.max(...pts.map((p) => p.y))
  const k = (H - 2 * PAD) / Math.max(1e-6, maxY - minY)
  const W = Math.max(H, Math.round((maxX - minX) * k + 2 * PAD))
  const line = new OffscreenCanvas(W, H)
  const c = line.getContext('2d')!
  c.fillStyle = '#fff'
  c.fillRect(0, 0, W, H)
  c.strokeStyle = '#000'
  c.lineWidth = Math.max(1.5, H * 0.045)
  c.lineCap = 'round'
  c.lineJoin = 'round'
  for (const s of strokes) {
    c.beginPath()
    s.forEach((p, i) => (i ? c.lineTo : c.moveTo).call(c, (p.x - minX) * k + PAD, (p.y - minY) * k + PAD))
    if (s.length === 1) c.lineTo((s[0].x - minX) * k + PAD + 0.1, (s[0].y - minY) * k + PAD)
    c.stroke()
  }
  const sq = new OffscreenCanvas(SIZE, SIZE)
  const sc = sq.getContext('2d', { willReadFrequently: true })!
  sc.imageSmoothingQuality = 'high'
  sc.drawImage(line, 0, 0, SIZE, SIZE)
  const rgba = sc.getImageData(0, 0, SIZE, SIZE).data
  const out = new Float32Array(3 * SIZE * SIZE)
  const n = SIZE * SIZE
  for (let i = 0; i < n; i++) {
    out[i] = rgba[i * 4] / 127.5 - 1
    out[n + i] = rgba[i * 4 + 1] / 127.5 - 1
    out[2 * n + i] = rgba[i * 4 + 2] / 127.5 - 1
  }
  return out
}

const START = 2
const EOS = 2

async function read(s: Awaited<ReturnType<typeof load>>, strokes: { x: number; y: number }[][]): Promise<string> {
  const { last_hidden_state: hidden } = await s.enc.run({ pixel_values: new ort.Tensor('float32', pixels(strokes), [1, 3, SIZE, SIZE]) })
  const past = s.dec.inputNames.filter((n) => n.startsWith('past_key_values'))
  const feeds: Record<string, ort.Tensor> = {}
  for (const n of past) feeds[n] = new ort.Tensor('float32', new Float32Array(0), [1, 8, 0, 32])
  let last = START
  const out: number[] = []
  for (let step = 0; step < 48; step++) {
    const res = await s.dec.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from([BigInt(last)]), [1, 1]),
      encoder_hidden_states: hidden,
      use_cache_branch: new ort.Tensor('bool', new Uint8Array([step ? 1 : 0]), [1]),
      ...feeds,
    })
    const logits = res.logits.data as Float32Array
    const vocab = res.logits.dims[2]
    let best = 0
    for (let i = 1; i < vocab; i++) if (logits[logits.length - vocab + i] > logits[logits.length - vocab + best]) best = i
    for (const n of s.dec.outputNames) {
      if (!n.startsWith('present')) continue
      const k = n.replace('present', 'past_key_values')
      if (step && k.includes('.encoder.')) continue
      feeds[k] = res[n]
    }
    if (best === EOS) break
    out.push(best)
    last = best
  }
  // SentencePiece pieces: "▁" starts a word.
  return out
    .map((i) => s.vocab[i] ?? '')
    .filter((p) => !/^<.*>$/.test(p))
    .join('')
    .replace(/▁/g, ' ')
    .trim()
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const m = e.data
  try {
    const s = await load(m.base, m.wasmBase)
    const texts: string[] = []
    for (const l of m.lines) texts.push(await read(s, l))
    self.postMessage({ id: m.id, texts })
  } catch (err) {
    self.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) })
  }
}
