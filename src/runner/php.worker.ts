/// <reference lib="webworker" />
/**
 * PHP 8.4 (php-wasm). Downloaded from the npm CDN the first time PHP runs
 * (about 12 MB), then cached. `<?php` at the top is optional.
 */
import { post, serial, type WorkerIn } from './protocol'

const PKG = 'php-wasm@0.2.0/'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let php: Promise<any> | null = null
let current = ''

function load(cdn: string) {
  php ??= (async () => {
    post({ type: 'status', text: 'Downloading PHP (about 12 MB, first time only)…' })
    // php-wasm's browser build refers to the page (document, window) for screen and input
    // events PHP never uses here. Workers have no page: give it an empty stand-in.
    const g = globalThis as unknown as Record<string, unknown>
    const style = {}
    g.window ??= globalThis
    g.screen ??= {}
    g.document ??= {
      getElementById: () => null,
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
      body: { style },
      documentElement: { style },
      fullscreenEnabled: false,
    }
    const { PhpWeb } = await import(/* @vite-ignore */ cdn + PKG + 'PhpWeb.mjs')
    const p = new PhpWeb({ version: '8.4' })
    p.addEventListener('output', (e: CustomEvent<string[]>) => post({ type: 'stream', id: current, stream: 'stdout', text: e.detail.join('') }))
    p.addEventListener('error', (e: CustomEvent<string[]>) => post({ type: 'stream', id: current, stream: 'stderr', text: e.detail.join('') }))
    await p.binary
    post({ type: 'status', text: '' })
    return p
  })()
  php.catch(() => (php = null))
  return php
}

serial(async ({ id, code, cdn }: WorkerIn) => {
  current = id
  const p = await load(cdn)
  const src = code.trimStart().startsWith('<?') ? code : `<?php\n${code}`
  await p.run(src)
  await p.flush?.()
})
