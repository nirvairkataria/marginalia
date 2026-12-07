/// <reference lib="webworker" />
/** Lua 5.4 (wasmoon, shipped with the app). Globals persist between runs. */
import { LuaFactory, type LuaEngine } from 'wasmoon'
import glueUrl from 'wasmoon/dist/glue.wasm?url'
import { post, serial } from './protocol'

let engine: Promise<LuaEngine> | null = null
let current = ''

serial(async ({ id, code }) => {
  current = id
  engine ??= new LuaFactory(glueUrl).createEngine().then((lua) => {
    const show = (v: unknown) => (v === null || v === undefined ? 'nil' : typeof v === 'object' ? JSON.stringify(v) : String(v))
    lua.global.set('print', (...args: unknown[]) => post({ type: 'stream', id: current, stream: 'stdout', text: args.map(show).join('\t') + '\n' }))
    return lua
  })
  const lua = await engine
  const result = await lua.doString(code)
  if (result !== undefined && result !== null) post({ type: 'result', id, text: typeof result === 'object' ? JSON.stringify(result) : String(result) })
})
