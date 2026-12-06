import { invoke } from '@tauri-apps/api/core'
import { isTauri } from '../lib/library/backends'

/**
 * The desktop and Android apps run the recogniser natively (ONNX Runtime in the app
 * itself, all CPU cores, no copying between steps): about 20x faster than the
 * in-browser engine. The model files live in the app's data folder; the
 * tokenizer stays in Cache Storage and token ids are turned into LaTeX here.
 */

type Invoke = <T>(cmd: string, args?: unknown, options?: { headers: Record<string, string> }) => Promise<T>
/** Development only: tests can stand in for the app's native side in a browser. */
const mock = import.meta.env.DEV ? ((globalThis as Record<string, unknown>).__hwmathNativeMock as Invoke | undefined) : undefined
const call: Invoke = (cmd, args, options) => (mock ? mock(cmd, args, options) : invoke(cmd, args as Uint8Array, options))

export const NATIVE = isTauri() || !!mock

/** The two network files, by their path in MODEL_FILES -> the name the app stores them under. */
export const nativeName = (path: string) => path.split('/').pop()!

export interface NativeReading {
  ids: number[]
  score: number
}
export interface NativeResult {
  readings: NativeReading[]
  ms: number
  threads: number
}

export async function nativeHasFiles(): Promise<boolean> {
  const s = await call<{ files: boolean }>('hwmath_native_status')
  return s.files
}

const CHUNK = 16 * 1024 * 1024

/**
 * Stream one model file into the app's data folder, in pieces (so a 230 MB
 * file never has to be held in memory or sent in one message).
 */
export async function nativeSave(path: string, body: ReadableStream<Uint8Array>, onBytes: (n: number) => void): Promise<void> {
  const name = nativeName(path)
  const reader = body.getReader()
  let offset = 0
  let parts: Uint8Array[] = []
  let size = 0
  const flush = async (last: boolean) => {
    const buf = new Uint8Array(size)
    let o = 0
    for (const p of parts) {
      buf.set(p, o)
      o += p.length
    }
    await call('hwmath_save_file', buf, { headers: { 'x-file': name, 'x-offset': String(offset), 'x-last': last ? '1' : '0' } })
    offset += size
    parts = []
    size = 0
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.length
    onBytes(value.length)
    if (size >= CHUNK) await flush(false)
  }
  await flush(true)
}

export const nativeRemove = () => call('hwmath_remove')

/** pixels: the model's normalised 448 x 448 input. mode 'greedy' = one reading; 'beam' = up to k, best first. */
export function nativeRecognize(pixels: Float32Array, mode: 'greedy' | 'beam', k = 5): Promise<NativeResult> {
  const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  return call<NativeResult>('hwmath_recognize', bytes, { headers: { 'x-mode': mode, 'x-k': String(k) } })
}
