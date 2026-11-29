/**
 * Marginalia live-collaboration relay (Cloudflare Worker + Durable Objects).
 *
 * One Durable Object per shared note ("room"). It never sees note contents:
 * clients encrypt everything with a key that lives only in the share link
 * (after the #, which browsers never send to a server). The relay just
 *
 *   - stores the encrypted updates, numbered, so people who connect later
 *     (or come back online) catch up on what they missed;
 *   - passes new updates and cursor positions to everyone connected.
 *
 * Writing needs the room's write token (in "can edit" links, not in "can view"
 * links); the first client to connect with a token sets it.
 *
 * Protocol (binary WebSocket messages, first byte = type):
 *   client → relay
 *     0 HELLO      [since: f64][token: utf-8, may be empty]
 *     1 UPDATE     [payload]   store + send to others          (writers)
 *     2 SNAPSHOT   [payload]   store only (a compacted copy)   (writers)
 *     3 AWARENESS  [payload]   send to others, not stored
 *     4 TRIM       [upTo: f64] delete stored updates ≤ upTo    (writers)
 *     7 DESTROY                delete the room's data          (writers)
 *   relay → client
 *     1 UPDATE     [seq: f64][payload]
 *     3 AWARENESS  [payload]
 *     5 SYNCED     [lastSeq: f64][canWrite: u8][stored: u32]  (after the backlog)
 *     6 ERROR      [message: utf-8]
 */

export interface Env {
  ROOMS: DurableObjectNamespace
}

const HELLO = 0
const UPDATE = 1
const SNAPSHOT = 2
const AWARENESS = 3
const TRIM = 4
const SYNCED = 5
const ERROR = 6
const DESTROY = 7

/** Largest message accepted (clients split bigger updates into chunks). */
const MAX_MESSAGE = 1024 * 1024
/** A room stops accepting updates past this size until a client compacts it. */
const MAX_ROOM_BYTES = 100 * 1024 * 1024

const enc = new TextEncoder()
const dec = new TextDecoder()

const ROOM_ID = /^[A-Za-z0-9_-]{16,64}$/

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    const m = url.pathname.match(/^\/r\/([^/]+)$/)
    if (!m) return new Response('Marginalia relay is running.\n', { headers: { 'content-type': 'text/plain' } })
    if (!ROOM_ID.test(m[1])) return new Response('Bad room id', { status: 400 })
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 })
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req)
  },
}

interface Attachment {
  ready: boolean
  writer: boolean
}

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function frame(type: number, ...parts: (Uint8Array | number[])[]): Uint8Array {
  const len = 1 + parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(len)
  out[0] = type
  let o = 1
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

const f64 = (n: number) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setFloat64(0, n)
  return b
}
const u32 = (n: number) => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n)
  return b
}

export class Room implements DurableObject {
  private sql: SqlStorage

  constructor(
    private ctx: DurableObjectState,
    _env: Env,
  ) {
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS updates (seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`)
  }

  async fetch(): Promise<Response> {
    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    // Hibernation: the object sleeps (and costs nothing) while people are connected but idle.
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ ready: false, writer: false } satisfies Attachment)
    return new Response(null, { status: 101, webSocket: client })
  }

  private meta(k: string): string | null {
    const rows = this.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = ?`, k).toArray()
    return rows[0]?.v ?? null
  }

  private storedBytes(): number {
    return this.sql.exec<{ n: number }>(`SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM updates`).one().n
  }

  private send(ws: WebSocket, data: Uint8Array) {
    try {
      ws.send(data)
    } catch {
      /* closed */
    }
  }

  private broadcast(from: WebSocket, data: Uint8Array) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws !== from && (ws.deserializeAttachment() as Attachment | null)?.ready) this.send(ws, data)
    }
  }

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string) {
    if (typeof message === 'string' || message.byteLength === 0) return
    if (message.byteLength > MAX_MESSAGE) return this.send(ws, frame(ERROR, enc.encode('Message too large')))
    const msg = new Uint8Array(message)
    const view = new DataView(message)
    const att = (ws.deserializeAttachment() as Attachment | null) ?? { ready: false, writer: false }
    const type = msg[0]

    if (type === HELLO) {
      const since = msg.length >= 9 ? view.getFloat64(1) : 0
      const token = dec.decode(msg.subarray(9))
      let writer = false
      if (token) {
        const hash = await sha256(token)
        const owner = this.meta('token')
        if (owner === null) this.sql.exec(`INSERT INTO meta (k, v) VALUES ('token', ?)`, hash)
        writer = owner === null || owner === hash
      }
      // Catch up: everything stored after what this client already has.
      let last = since
      for (const row of this.sql.exec<{ seq: number; data: ArrayBuffer }>(`SELECT seq, data FROM updates WHERE seq > ? ORDER BY seq`, since)) {
        this.send(ws, frame(UPDATE, f64(row.seq), new Uint8Array(row.data)))
        last = row.seq
      }
      const top = this.sql.exec<{ s: number | null }>(`SELECT MAX(seq) AS s FROM updates`).one().s ?? 0
      const count = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM updates`).one().n
      ws.serializeAttachment({ ready: true, writer } satisfies Attachment)
      this.send(ws, frame(SYNCED, f64(Math.max(last, top)), [writer ? 1 : 0], u32(count)))
      return
    }

    if (!att.ready) return

    if (type === AWARENESS) return this.broadcast(ws, msg)

    if (!att.writer) return this.send(ws, frame(ERROR, enc.encode('This link can only view')))

    if (type === UPDATE || type === SNAPSHOT) {
      if (this.storedBytes() + msg.length > MAX_ROOM_BYTES) return this.send(ws, frame(ERROR, enc.encode('Room is full')))
      const payload = msg.subarray(1)
      const seq = this.sql.exec<{ seq: number }>(`INSERT INTO updates (data) VALUES (?) RETURNING seq`, payload).one().seq
      const out = frame(UPDATE, f64(seq), payload)
      // The sender also gets its own update back, so it learns the sequence number.
      if (type === UPDATE) for (const other of this.ctx.getWebSockets()) if ((other.deserializeAttachment() as Attachment | null)?.ready) this.send(other, out)
      if (type === SNAPSHOT) this.send(ws, out)
      return
    }

    if (type === TRIM && msg.length >= 9) {
      this.sql.exec(`DELETE FROM updates WHERE seq <= ?`, view.getFloat64(1))
      return
    }

    if (type === DESTROY) {
      this.sql.exec(`DELETE FROM updates`)
      this.sql.exec(`DELETE FROM meta`)
      for (const other of this.ctx.getWebSockets()) other.close(4000, 'Sharing stopped')
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, 'bye')
    } catch {
      /* already closed */
    }
  }
}
