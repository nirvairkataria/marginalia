import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { decrypt, encrypt, importKey, randomId } from './crypto'
import { relayUrl, type ShareInfo } from './link'

/**
 * Keeps one note's Yjs document in step with everyone else editing it, through
 * the relay (sync-server/). All traffic is end-to-end encrypted.
 *
 * How it stays correct offline: the provider remembers which updates it has
 * from the relay (a sequence number + a Yjs state vector, in localStorage).
 * On every (re)connect it downloads only what it missed, then uploads only what
 * the relay doesn't have yet. Yjs merges both ways, so edits made offline by
 * several people all survive.
 */

// Relay message types (see sync-server/src/index.ts)
const HELLO = 0
const UPDATE = 1
const SNAPSHOT = 2
const AWARENESS = 3
const TRIM = 4
const SYNCED = 5
const ERROR = 6
const DESTROY = 7

// Kinds inside the encrypted payload
const KIND_DOC = 0
const KIND_AWARENESS = 1

/** Encrypted chunks stay well under the relay's 1 MB message limit (PDF pages and images can be large). */
const CHUNK = 256 * 1024
/** Compact the relay's copy once it holds this many separate updates. */
const COMPACT_AFTER = 300

export type LiveStatus = 'connecting' | 'online' | 'offline' | 'error'

export interface Peer {
  clientId: number
  name: string
  color: string
}

interface Saved {
  seq: number
  /** Yjs state vector of everything received from the relay: client → clock */
  sv: Record<string, number>
}

const savedKey = (room: string) => `marginalia:live:${room}`

function loadSaved(room: string): Saved {
  try {
    const raw = localStorage.getItem(savedKey(room))
    if (raw) return JSON.parse(raw) as Saved
  } catch {
    /* fresh */
  }
  return { seq: 0, sv: {} }
}

export function forgetRoom(room: string) {
  try {
    localStorage.removeItem(savedKey(room))
  } catch {
    /* ignore */
  }
}

function encodeSV(sv: Record<string, number>): Uint8Array {
  return Y.encodeStateVector(new Map(Object.entries(sv).map(([c, k]) => [Number(c), k])))
}

const f64 = (n: number) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setFloat64(0, n)
  return b
}

function frame(type: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(1 + parts.reduce((n, p) => n + p.length, 0))
  out[0] = type
  let o = 1
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

interface Partial {
  firstSeq: number
  count: number
  parts: (Uint8Array | undefined)[]
  got: number
}

export class LiveProvider {
  readonly awareness: Awareness
  status: LiveStatus = 'connecting'
  /** False on view-only links (and until the relay has answered). */
  canWrite = false
  /** True once the latest relay state has been received on this connection. */
  synced = false
  error = ''
  peers: Peer[] = []

  private ws: WebSocket | null = null
  private key: Promise<CryptoKey>
  private saved: Saved
  private destroyed = false
  private retry = 0
  private retryTimer = 0
  private queue: Promise<void> = Promise.resolve()
  private partial = new Map<string, Partial>()
  private listeners = new Set<() => void>()
  private syncedWaiters: (() => void)[] = []

  readonly doc: Y.Doc
  readonly info: ShareInfo

  constructor(doc: Y.Doc, info: ShareInfo, user?: { name: string; color: string }) {
    this.doc = doc
    this.info = info
    this.key = importKey(info.key)
    this.saved = loadSaved(info.room)
    this.awareness = new Awareness(doc)
    if (user) this.awareness.setLocalStateField('user', user)
    doc.on('update', this.onDocUpdate)
    this.awareness.on('update', this.onAwarenessUpdate)
    this.awareness.on('change', this.onPeersChange)
    window.addEventListener('online', this.reconnectNow)
    this.connect()
  }

  // -------------------------------------------------------------------------
  // Events

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit() {
    this.listeners.forEach((l) => l())
  }

  /** Resolves once this connection has caught up with the relay (or after `timeout` ms). */
  whenSynced(timeout = 15000): Promise<boolean> {
    if (this.synced) return Promise.resolve(true)
    return new Promise((resolve) => {
      const t = window.setTimeout(() => resolve(false), timeout)
      this.syncedWaiters.push(() => {
        window.clearTimeout(t)
        resolve(true)
      })
    })
  }

  /** Resolves when everything sent so far has left this device. */
  async flushed(timeout = 10000): Promise<void> {
    await this.queue
    const end = Date.now() + timeout
    while (this.ws && this.ws.readyState === WebSocket.OPEN && this.ws.bufferedAmount > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50))
  }

  // -------------------------------------------------------------------------
  // Connection

  private connect() {
    if (this.destroyed) return
    this.synced = false
    this.setStatus(this.retry === 0 ? 'connecting' : 'offline')
    let ws: WebSocket
    try {
      ws = new WebSocket(relayUrl(this.info))
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
      this.setStatus('error')
      return
    }
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => {
      this.retry = 0
      this.partial.clear()
      ws.send(frame(HELLO, f64(this.saved.seq), new TextEncoder().encode(this.info.token ?? '')))
    }
    ws.onmessage = (e) => {
      if (!(e.data instanceof ArrayBuffer)) return
      const msg = new Uint8Array(e.data)
      // Decryption is async: handle messages strictly in order.
      this.queue = this.queue.then(() => this.handle(msg)).catch((err) => console.warn('live sync:', err))
    }
    ws.onclose = (e) => {
      if (this.ws !== ws) return
      this.ws = null
      this.synced = false
      if (this.destroyed) return
      if (e.code === 4000) {
        this.error = 'The owner stopped sharing this note.'
        this.setStatus('error')
        return
      }
      this.setStatus('offline')
      // Back off: 1 s, 2 s, 4 s … up to 30 s.
      const delay = Math.min(30000, 1000 * 2 ** this.retry++)
      this.retryTimer = window.setTimeout(() => this.connect(), delay)
    }
  }

  private reconnectNow = () => {
    if (this.destroyed || this.ws) return
    window.clearTimeout(this.retryTimer)
    this.retry = 0
    this.connect()
  }

  private setStatus(s: LiveStatus) {
    this.status = s
    this.emit()
  }

  private send(data: Uint8Array) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data as unknown as ArrayBuffer)
  }

  // -------------------------------------------------------------------------
  // Receiving

  private async handle(msg: Uint8Array) {
    const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength)
    switch (msg[0]) {
      case UPDATE:
        return this.receive(view.getFloat64(1), msg.subarray(9))
      case AWARENESS: {
        const plain = await decrypt(await this.key, msg.subarray(1))
        if (plain?.[0] === KIND_AWARENESS) {
          const before = new Set(this.awareness.getStates().keys())
          applyAwarenessUpdate(this.awareness, plain.subarray(1), this)
          // Someone new: tell them who we are straight away.
          if ([...this.awareness.getStates().keys()].some((k) => !before.has(k))) this.sendAwareness([this.doc.clientID])
        }
        return
      }
      case SYNCED: {
        const lastSeq = view.getFloat64(1)
        this.canWrite = msg[9] === 1
        const stored = view.getUint32(10)
        this.saved.seq = Math.max(this.saved.seq, this.partial.size ? this.saved.seq : lastSeq)
        this.persist()
        this.synced = true
        this.error = ''
        this.setStatus('online')
        // Upload whatever the relay doesn't have yet (edits made offline, or the whole note the first time).
        if (this.canWrite) {
          const missing = Y.encodeStateAsUpdate(this.doc, encodeSV(this.saved.sv))
          if (missing.length > 2) await this.sendDoc(missing, UPDATE)
          if (stored > COMPACT_AFTER) await this.compact(lastSeq)
        }
        this.sendAwareness([this.doc.clientID])
        this.syncedWaiters.splice(0).forEach((w) => w())
        return
      }
      case ERROR:
        this.error = new TextDecoder().decode(msg.subarray(1))
        console.warn('live sync relay:', this.error)
        this.emit()
        return
    }
  }

  private async receive(seq: number, payload: Uint8Array) {
    const plain = await decrypt(await this.key, payload)
    if (plain && plain[0] === KIND_DOC && plain.length >= 13) {
      const id = [...plain.subarray(1, 9)].join('.')
      const dv = new DataView(plain.buffer, plain.byteOffset, plain.byteLength)
      const index = dv.getUint16(9)
      const count = dv.getUint16(11)
      const data = plain.subarray(13)
      if (count <= 1) this.applyDoc(data)
      else {
        let p = this.partial.get(id)
        if (!p) this.partial.set(id, (p = { firstSeq: seq, count, parts: new Array(count), got: 0 }))
        if (!p.parts[index]) {
          p.parts[index] = data
          p.got++
        }
        if (p.got === p.count) {
          this.partial.delete(id)
          const whole = new Uint8Array(p.parts.reduce((n, x) => n + x!.length, 0))
          let o = 0
          for (const x of p.parts) {
            whole.set(x!, o)
            o += x!.length
          }
          this.applyDoc(whole)
        }
      }
    }
    // Only skip past chunks we've fully received, so an interrupted download resumes correctly.
    const pendingFrom = Math.min(...[...this.partial.values()].map((p) => p.firstSeq))
    this.saved.seq = Math.max(this.saved.seq, Number.isFinite(pendingFrom) ? Math.min(seq, pendingFrom - 1) : seq)
    this.persist()
  }

  private applyDoc(update: Uint8Array) {
    try {
      Y.applyUpdate(this.doc, update, this)
    } catch (e) {
      console.warn('live sync: bad update', e)
      return
    }
    const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update))
    for (const [client, clock] of sv) if ((this.saved.sv[client] ?? 0) < clock) this.saved.sv[client] = clock
  }

  private persistTimer = 0
  private persist() {
    window.clearTimeout(this.persistTimer)
    this.persistTimer = window.setTimeout(() => {
      try {
        localStorage.setItem(savedKey(this.info.room), JSON.stringify(this.saved))
      } catch {
        /* best effort: worst case we download a bit more next time */
      }
    }, 300)
  }

  // -------------------------------------------------------------------------
  // Sending

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this || !this.synced || !this.canWrite) return
    this.queue = this.queue.then(() => this.sendDoc(update, UPDATE)).catch((err) => console.warn('live sync:', err))
  }

  private async sendDoc(update: Uint8Array, type: number) {
    const key = await this.key
    const id = crypto.getRandomValues(new Uint8Array(8))
    const count = Math.max(1, Math.ceil(update.length / CHUNK))
    for (let i = 0; i < count; i++) {
      const part = update.subarray(i * CHUNK, (i + 1) * CHUNK)
      const plain = new Uint8Array(13 + part.length)
      plain[0] = KIND_DOC
      plain.set(id, 1)
      const dv = new DataView(plain.buffer)
      dv.setUint16(9, i)
      dv.setUint16(11, count)
      plain.set(part, 13)
      this.send(frame(type, await encrypt(key, plain)))
    }
  }

  /** Replace the relay's many small updates with one snapshot, so joining stays fast. */
  private async compact(upTo: number) {
    await this.sendDoc(Y.encodeStateAsUpdate(this.doc), SNAPSHOT)
    this.send(frame(TRIM, f64(upTo)))
  }

  private onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin === this) return
    this.sendAwareness([...added, ...updated, ...removed])
  }

  private sendAwareness(clients: number[]) {
    if (!this.synced) return
    const update = encodeAwarenessUpdate(this.awareness, clients)
    void this.key.then(async (key) => {
      const plain = new Uint8Array(1 + update.length)
      plain[0] = KIND_AWARENESS
      plain.set(update, 1)
      this.send(frame(AWARENESS, await encrypt(key, plain)))
    })
  }

  private onPeersChange = () => {
    const peers: Peer[] = []
    this.awareness.getStates().forEach((state, clientId) => {
      const u = (state as { user?: { name?: string; color?: string } }).user
      if (clientId !== this.doc.clientID && u) peers.push({ clientId, name: u.name || 'Someone', color: u.color || '#888' })
    })
    this.peers = peers
    this.emit()
  }

  // -------------------------------------------------------------------------

  /** Delete the shared copy on the relay (everyone else is disconnected). */
  async destroyRemote() {
    if (!this.canWrite) return
    this.send(frame(DESTROY))
    await this.flushed()
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    window.clearTimeout(this.retryTimer)
    window.removeEventListener('online', this.reconnectNow)
    // Tell the others we left (removes our cursor right away).
    removeAwarenessStates(this.awareness, [this.doc.clientID], 'local')
    this.doc.off('update', this.onDocUpdate)
    this.awareness.off('update', this.onAwarenessUpdate)
    this.awareness.off('change', this.onPeersChange)
    this.awareness.destroy()
    const ws = this.ws
    this.ws = null
    // Let the "left" message go out first.
    window.setTimeout(() => ws?.close(), 100)
    window.clearTimeout(this.persistTimer)
    try {
      localStorage.setItem(savedKey(this.info.room), JSON.stringify(this.saved))
    } catch {
      /* ignore */
    }
  }
}

export const newRoom = () => ({ room: randomId(16), token: randomId(24) })
