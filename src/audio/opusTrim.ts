import type { Cut } from './cuts'

/**
 * Removes stretches from an Opus recording without re-encoding it: the
 * compressed packets (20 ms each) inside the stretches are dropped and the rest
 * are written into a new Ogg Opus file. Fast and lossless, and it never needs
 * the whole recording decoded in memory (an hour of lecture is about 7 MB).
 *
 * Reads what browsers record: WebM/Opus (Chrome, Edge, the Windows and Android
 * apps) and Ogg/Opus (Firefox). Other formats (Safari's MP4/AAC) can't be cut.
 */

export const canTrim = (mime: string) => /webm|ogg/i.test(mime)

interface Opus {
  head: Uint8Array
  /** Packets with their start time (ms) */
  packets: { t: number; data: Uint8Array }[]
}

/** Samples (at 48 kHz) in one Opus packet, from its table-of-contents byte. */
function packetSamples(p: Uint8Array): number {
  if (!p.length) return 0
  const config = p[0] >> 3
  const ms = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3]
  const c = p[0] & 3
  const frames = c === 0 ? 1 : c === 3 ? (p[1] ?? 0) & 0x3f : 2
  return ms * 48 * frames
}

// ---------------------------------------------------------------------------
// WebM (EBML)

const MASTER = new Set([0x18538067, 0x1654ae6b, 0xae, 0x1f43b675, 0xa0, 0x1549a966])

function vint(b: Uint8Array, i: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } {
  const first = b[i]
  let len = 1
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++
  if (len > 8) throw new Error('Damaged recording (bad EBML)')
  let value = keepMarker ? first : first & (0xff >> len)
  let allOnes = value === 0xff >> len
  for (let k = 1; k < len; k++) {
    value = value * 256 + b[i + k]
    if (b[i + k] !== 0xff) allOnes = false
  }
  return { value, len, unknown: !keepMarker && allOnes }
}

function readWebm(b: Uint8Array): Opus {
  let head: Uint8Array | null = null
  let scale = 1_000_000 // ns per tick
  let cluster = 0
  let opusTrack = 1
  let trackNumber = 0
  let codec = ''
  let priv: Uint8Array | null = null
  const packets: Opus['packets'] = []
  let i = 0
  const uint = (s: number, n: number) => {
    let v = 0
    for (let k = 0; k < n; k++) v = v * 256 + b[s + k]
    return v
  }
  while (i < b.length) {
    const id = vint(b, i, true)
    const size = vint(b, i + id.len, false)
    const start = i + id.len + size.len
    const end = size.unknown ? b.length : start + size.value
    if (end > b.length && !MASTER.has(id.value)) break // cut short at the end
    if (MASTER.has(id.value)) {
      // Track entries end where the next one starts: settle the previous one.
      if (id.value === 0xae && codec) {
        if (codec === 'A_OPUS') {
          opusTrack = trackNumber
          head = priv
        }
        codec = ''
      }
      i = start
      continue
    }
    switch (id.value) {
      case 0x2ad7b1:
        scale = uint(start, size.value)
        break
      case 0xd7:
        trackNumber = uint(start, size.value)
        break
      case 0x86:
        codec = new TextDecoder().decode(b.subarray(start, end))
        break
      case 0x63a2:
        priv = b.slice(start, end)
        break
      case 0xe7:
        cluster = uint(start, size.value)
        break
      case 0xa3:
      case 0xa1: {
        if (codec === 'A_OPUS') {
          opusTrack = trackNumber
          head = priv
          codec = ''
        }
        const track = vint(b, start, false)
        if (track.value !== opusTrack) break
        let rel = (b[start + track.len] << 8) | b[start + track.len + 1]
        if (rel & 0x8000) rel -= 0x10000
        const flags = b[start + track.len + 2]
        if (flags & 0x06) throw new Error('This recording uses a layout that can’t be cut')
        packets.push({ t: ((cluster + rel) * scale) / 1e6, data: b.slice(start + track.len + 3, end) })
        break
      }
    }
    i = end
  }
  if (codec === 'A_OPUS') head = priv
  if (!packets.length) throw new Error('No audio found in this recording')
  return { head: head ?? defaultHead(), packets }
}

function defaultHead(): Uint8Array {
  const h = new Uint8Array(19)
  h.set(new TextEncoder().encode('OpusHead'))
  const v = new DataView(h.buffer)
  h[8] = 1
  h[9] = 1 // mono
  v.setUint16(10, 312, true)
  v.setUint32(12, 48000, true)
  return h
}

// ---------------------------------------------------------------------------
// Ogg

function readOgg(b: Uint8Array): Opus {
  const raw: Uint8Array[] = []
  let partial: Uint8Array[] = []
  let i = 0
  while (i + 27 <= b.length) {
    if (b[i] !== 0x4f || b[i + 1] !== 0x67 || b[i + 2] !== 0x67 || b[i + 3] !== 0x53) throw new Error('Damaged recording (bad Ogg page)')
    const n = b[i + 26]
    let at = i + 27 + n
    for (let s = 0; s < n; s++) {
      const len = b[i + 27 + s]
      partial.push(b.subarray(at, at + len))
      at += len
      if (len < 255) {
        const size = partial.reduce((x, p) => x + p.length, 0)
        const out = new Uint8Array(size)
        let o = 0
        for (const p of partial) {
          out.set(p, o)
          o += p.length
        }
        raw.push(out)
        partial = []
      }
    }
    i = at
  }
  const [head, , ...audio] = raw
  if (!head || new TextDecoder().decode(head.subarray(0, 8)) !== 'OpusHead') throw new Error('Not an Opus recording')
  let samples = 0
  const packets = audio.map((data) => {
    const t = samples / 48
    samples += packetSamples(data)
    return { t, data }
  })
  return { head, packets }
}

// ---------------------------------------------------------------------------
// Writing Ogg Opus

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n << 24
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1
    t[n] = c >>> 0
  }
  return t
})()

function crc(b: Uint8Array): number {
  let c = 0
  for (const x of b) c = ((c << 8) ^ CRC[((c >>> 24) ^ x) & 0xff]) >>> 0
  return c
}

function page(packets: Uint8Array[], granule: number, seq: number, flags: number): Uint8Array {
  const lacing: number[] = []
  for (const p of packets) {
    for (let n = p.length; ; n -= 255) {
      if (n >= 255) lacing.push(255)
      else {
        lacing.push(n)
        break
      }
    }
  }
  const body = packets.reduce((s, p) => s + p.length, 0)
  const out = new Uint8Array(27 + lacing.length + body)
  const v = new DataView(out.buffer)
  out.set([0x4f, 0x67, 0x67, 0x53, 0, flags])
  v.setUint32(6, granule % 2 ** 32, true)
  v.setUint32(10, Math.floor(granule / 2 ** 32), true)
  v.setUint32(14, 0x4d415247, true) // stream serial ("MARG")
  v.setUint32(18, seq, true)
  out[26] = lacing.length
  out.set(lacing, 27)
  let o = 27 + lacing.length
  for (const p of packets) {
    out.set(p, o)
    o += p.length
  }
  v.setUint32(22, crc(out), true)
  return out
}

function writeOgg(head: Uint8Array, packets: Uint8Array[]): Uint8Array {
  const preSkip = new DataView(head.buffer, head.byteOffset).getUint16(10, true)
  const vendor = new TextEncoder().encode('Marginalia')
  const tags = new Uint8Array(8 + 4 + vendor.length + 4)
  tags.set(new TextEncoder().encode('OpusTags'))
  new DataView(tags.buffer).setUint32(8, vendor.length, true)
  tags.set(vendor, 12)
  const pages = [page([head], 0, 0, 2), page([tags], 0, 1, 0)]
  let granule = preSkip
  let seq = 2
  for (let i = 0; i < packets.length; i += 50) {
    const group = packets.slice(i, i + 50)
    for (const p of group) granule += packetSamples(p)
    pages.push(page(group, granule, seq++, i + 50 >= packets.length ? 4 : 0))
  }
  const out = new Uint8Array(pages.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of pages) {
    out.set(p, o)
    o += p.length
  }
  return out
}

/** A copy of the recording without the stretches in `cuts` (ms in the file), as Ogg Opus. */
export function cutOpus(bytes: Uint8Array, mime: string, cuts: readonly Cut[]): Uint8Array {
  const opus = /ogg/i.test(mime) ? readOgg(bytes) : readWebm(bytes)
  const kept = opus.packets.filter((p) => !cuts.some(([a, b]) => p.t >= a && p.t < b)).map((p) => p.data)
  return writeOgg(opus.head, kept)
}

export const TRIMMED_MIME = 'audio/ogg;codecs=opus'
