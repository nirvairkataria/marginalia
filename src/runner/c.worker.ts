/// <reference lib="webworker" />
/**
 * C and C++: compiled with Clang (YoWASP, Clang/LLD built for WebAssembly) and
 * run with a WASI shim. The compiler downloads from the npm CDN the first time
 * (about 105 MB with its headers and libraries), then it's cached.
 */
import { ConsoleStdout, File, OpenFile, WASI } from '@bjorn3/browser_wasi_shim'
import { mb, post, serial, type WorkerIn } from './protocol'

const PKG = '@yowasp/clang@22.0.0-git20695-13/gen/'

type RunClang = (args: string[], files: Record<string, string | Uint8Array>, options?: object) => Promise<Record<string, Uint8Array | unknown>>
let clang: Promise<RunClang> | null = null

function load(cdn: string) {
  clang ??= import(/* @vite-ignore */ cdn + PKG + 'bundle.js').then((m) => m.runClang as RunClang)
  clang.catch(() => (clang = null))
  return clang
}

serial(async ({ id, lang, code, cdn }: WorkerIn) => {
  const runClang = await load(cdn)
  const cpp = lang === 'cpp'
  const src = cpp ? 'main.cpp' : 'main.c'
  const dec = new TextDecoder()
  const err = (b: Uint8Array | null) => b && post({ type: 'stream', id, stream: 'stderr', text: dec.decode(b) })
  post({ type: 'status', text: 'Compiling…' })
  let out: Record<string, unknown>
  try {
    // The WebAssembly C++ library is built without exceptions (try/throw isn't available).
    const flags = cpp ? ['-fno-exceptions', '-std=c++20'] : ['-std=c17']
    out = await runClang([cpp ? 'clang++' : 'clang', src, '-O1', ...flags, '-o', 'main.wasm'], { [src]: code }, {
      stdout: err,
      stderr: err,
      fetchProgress: ({ totalLength, doneLength }: { totalLength: number; doneLength: number }) =>
        post({ type: 'status', text: `Downloading the C/C++ compiler (first time only)… ${mb(doneLength)} of ${mb(totalLength)}` }),
    })
  } catch (e) {
    post({ type: 'status', text: '' })
    throw new Error(e instanceof Error && /exit|code/i.test(e.message) ? 'Compiling failed (see the messages above).' : String(e))
  }
  post({ type: 'status', text: '' })
  const wasm = out['main.wasm'] as Uint8Array
  const fds = [
    new OpenFile(new File([])),
    ConsoleStdout.lineBuffered((line) => post({ type: 'stream', id, stream: 'stdout', text: line + '\n' })),
    ConsoleStdout.lineBuffered((line) => post({ type: 'stream', id, stream: 'stderr', text: line + '\n' })),
  ]
  const wasi = new WASI(['main'], [], fds)
  const module = await WebAssembly.compile(wasm as BufferSource)
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport })
  const code_ = wasi.start(instance as { exports: { memory: WebAssembly.Memory; _start: () => unknown } })
  if (code_) post({ type: 'stream', id, stream: 'stderr', text: `(exited with code ${code_})\n` })
})
