/**
 * End-to-end encryption for live collaboration. The key is made on the
 * sharer's device and only travels inside the share link (after the #), so the
 * relay server only ever stores and forwards scrambled bytes.
 */

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0))

/** n random bytes as URL-safe text (room ids, keys, tokens). */
export const randomId = (n = 16) => b64url(crypto.getRandomValues(new Uint8Array(n)))

export const newKey = () => randomId(32)

export async function importKey(key: string): Promise<CryptoKey> {
  const raw = fromB64url(key)
  if (raw.length !== 32) throw new Error('Invalid share key')
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** [12-byte IV][AES-GCM ciphertext] */
export async function encrypt(key: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data as BufferSource))
  const out = new Uint8Array(12 + ct.length)
  out.set(iv)
  out.set(ct, 12)
  return out
}

/** null if it wasn't encrypted with this key (or was tampered with). */
export async function decrypt(key: CryptoKey, data: Uint8Array): Promise<Uint8Array | null> {
  if (data.length < 13) return null
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12) as BufferSource }, key, data.subarray(12) as BufferSource))
  } catch {
    return null
  }
}
