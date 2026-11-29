/**
 * Share links:
 *
 *   https://<viewer>/#join=<server>~<room>~<key>[~<token>]
 *
 * Everything is after the #, which browsers never send to any server (not even
 * GitHub Pages), so the key and edit token stay between the people who have the
 * link. A link with the token can edit; without it, it can only view.
 */

export interface ShareInfo {
  /** Relay address, e.g. marginalia-relay.you.workers.dev */
  server: string
  room: string
  /** Encryption key (base64url) */
  key: string
  /** Write token; absent on view-only shares */
  token?: string
}

export const DEFAULT_VIEWER_URL = 'https://nirvairkataria.github.io/marginalia/'
/** The full editor as a web app (tablets, other computers' browsers) */
export const DEFAULT_APP_URL = `${DEFAULT_VIEWER_URL}app/`

/** Host (and port) of a relay address typed in any form: with or without https://, trailing slash… */
export function normalizeServer(s: string): string {
  return s
    .trim()
    .replace(/^(https?|wss?):\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase()
}

/** `kind` 'join' = one shared note; 'library' = link another of your own devices to your whole library. */
export type LinkKind = 'join' | 'library'

/** Edit links open the editor web app, view-only links the viewer (unless `base` says otherwise). */
export function shareLink(info: ShareInfo, canEdit: boolean, base?: string, kind: LinkKind = 'join'): string {
  base ??= canEdit && info.token ? DEFAULT_APP_URL : DEFAULT_VIEWER_URL
  const parts = [info.server, info.room, info.key]
  if (canEdit && info.token) parts.push(info.token)
  return `${base.replace(/#.*$/, '')}#${kind}=${parts.map(encodeURIComponent).join('~')}`
}

/** Accepts a full link, or just the part after #join= (or #library=) */
export function parseShareLink(text: string, kind: LinkKind = 'join'): ShareInfo | null {
  const t = text.trim()
  const m = t.match(new RegExp(`(?:#|^)${kind}=([^#\\s]+)`)) ?? (/[#=]/.test(t) ? null : t.match(/^([^\s~]+~[^\s~]+~[^\s~]+(?:~[^\s~]+)?)$/))
  if (!m) return null
  const [server, room, key, token] = m[1].split('~').map(decodeURIComponent)
  if (!server || !/^[A-Za-z0-9_-]{16,64}$/.test(room ?? '') || !/^[A-Za-z0-9_-]{43}$/.test(key ?? '')) return null
  return { server: normalizeServer(server), room, key, ...(token ? { token } : {}) }
}

/** ws:// for local development relays, wss:// for everything else. */
export function relayUrl(info: ShareInfo): string {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(info.server)
  return `${local ? 'ws' : 'wss'}://${info.server}/r/${info.room}`
}
