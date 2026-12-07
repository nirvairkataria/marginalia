/// <reference lib="webworker" />
/**
 * Messages between the runner and its language workers. Each run gets an id;
 * a worker streams output for it and ends with 'done'.
 */
export type WorkerOut =
  | { type: 'status'; text: string }
  | { type: 'stream'; id: string; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'image'; id: string; data: string }
  | { type: 'result'; id: string; text: string }
  | { type: 'error'; id: string; text: string }
  | { type: 'done'; id: string }

export interface WorkerIn {
  id: string
  lang: string
  code: string
  /** Python: where the interpreter shipped with the app is served */
  indexURL: string
  /** Base URL of the npm CDN the bigger runtimes (R, Ruby, PHP, C/C++) download from */
  cdn: string
}

export const post = (m: WorkerOut) => (self as DedicatedWorkerGlobalScope).postMessage(m)

/** Run messages one at a time (a runtime can't run two programs at once). */
export function serial(handler: (m: WorkerIn) => Promise<void>) {
  let queue = Promise.resolve()
  self.onmessage = (e: MessageEvent<WorkerIn>) => {
    queue = queue.then(async () => {
      const m = e.data
      try {
        await handler(m)
      } catch (err) {
        post({ type: 'error', id: m.id, text: err instanceof Error ? err.message : String(err) })
      }
      post({ type: 'done', id: m.id })
    })
  }
}

/** Bytes -> base64 */
export function base64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export const mb = (n: number) => `${Math.round(n / 1e6)} MB`
