import { invoke } from '@tauri-apps/api/core'
import { isAndroidApp, isTauri } from '../lib/library/backends'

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

/** Bytes -> base64 (for the Android app, whose web view can only send text to the app). */
function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/*
 * Pieces of a model file sent to the app. The desktop app takes raw bytes (16 MB
 * pieces); Android's web view can't send raw bytes to the app (it would turn them
 * into a huge list of numbers), so there they go as base64 text, in 2 MB pieces.
 */
const TEXT_IPC = isAndroidApp()
const CHUNK = TEXT_IPC ? 2 * 1024 * 1024 : 16 * 1024 * 1024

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
    if (TEXT_IPC) await call('hwmath_save_file', { file: name, offset, last, data: toBase64(buf) })
    else await call('hwmath_save_file', buf, { headers: { 'x-file': name, 'x-offset': String(offset), 'x-last': last ? '1' : '0' } })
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

/** gray: the 448 x 448 grey picture of the strokes. mode 'greedy' = one reading; 'beam' = up to k, best first. */
export function nativeRecognize(gray: Uint8Array, mode: 'greedy' | 'beam', k = 5): Promise<NativeResult> {
  return call<NativeResult>('hwmath_recognize', { gray: toBase64(gray), mode, k })
}
