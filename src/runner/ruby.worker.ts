/// <reference lib="webworker" />
/**
 * Ruby 3.3 (ruby.wasm). Downloaded from the npm CDN the first time Ruby runs
 * (about 36 MB with the standard library), then cached. Globals persist.
 */
import { post, serial, type WorkerIn } from './protocol'

const PKG = '@ruby/3.3-wasm-wasi@2.10.1/dist/'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let vm: Promise<any> | null = null
let current = ''

// ruby.wasm prints with console.log / console.warn: send that to the run's output.
const console_ = self.console
self.console = {
  ...console_,
  log: (...a: unknown[]) => post({ type: 'stream', id: current, stream: 'stdout', text: a.join(' ') + '\n' }),
  warn: (...a: unknown[]) => post({ type: 'stream', id: current, stream: 'stderr', text: a.join(' ') + '\n' }),
  error: (...a: unknown[]) => post({ type: 'stream', id: current, stream: 'stderr', text: a.join(' ') + '\n' }),
}

function load(cdn: string) {
  vm ??= (async () => {
    post({ type: 'status', text: 'Downloading Ruby (about 36 MB, first time only)…' })
    // The self-contained browser build registers itself as globalThis["ruby-wasm-wasi"].
    const script = await (await fetch(cdn + PKG + 'browser.umd.js')).text()
    new Function(script).call(globalThis)
    const { DefaultRubyVM } = (globalThis as unknown as Record<string, { DefaultRubyVM: (m: WebAssembly.Module, o: object) => Promise<{ vm: unknown }> }>)['ruby-wasm-wasi']
    const module = await WebAssembly.compileStreaming(fetch(cdn + PKG + 'ruby+stdlib.wasm'))
    post({ type: 'status', text: 'Starting Ruby…' })
    const { vm } = await DefaultRubyVM(module, { consolePrint: true })
    post({ type: 'status', text: '' })
    return vm
  })()
  vm.catch(() => (vm = null))
  return vm
}

serial(async ({ id, code, cdn }: WorkerIn) => {
  current = id
  const ruby = await load(cdn)
  const result = ruby.eval(code)
  const text = result?.toString?.()
  // Show the last value, like irb (not for nil, or puts' return value).
  if (text !== undefined && text !== '' && !/\b(puts|print|p)\b[^\n]*$/.test(code.trim().split('\n').pop() ?? '')) post({ type: 'result', id, text })
})
