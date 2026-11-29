import { useEffect, useState, useSyncExternalStore } from 'react'
import * as Y from 'yjs'
import { createNote, deleteNote, getOpenDoc, indexReady, listNotes, updateNote, withNoteDoc, type NoteMeta } from '../lib/notes'
import { getSettings } from '../lib/settings'
import { newKey } from './crypto'
import { normalizeServer, parseShareLink, type ShareInfo } from './link'
import { forgetRoom, LiveProvider, newRoom, type LiveStatus, type Peer } from './provider'

/**
 * Live collaboration on top of the per-note Yjs documents:
 *
 *  - the open note connects to the relay while it's open (cursors, live edits);
 *  - other shared notes catch up in the background every few minutes;
 *  - everything also keeps working offline, and through the library folder.
 */

export const isViewOnly = (meta: NoteMeta | undefined) => !!meta?.share && !meta.share.token

function user() {
  const c = getSettings().collab
  return { name: c.name.trim() || 'Someone', color: c.color }
}

/** Connect the open note to the relay while it's shared. */
export function useLiveProvider(meta: NoteMeta | undefined, doc: Y.Doc | null): LiveProvider | null {
  const [provider, setProvider] = useState<LiveProvider | null>(null)
  const share = meta?.share
  const shareKey = share ? `${share.server}|${share.room}|${share.key}|${share.token ?? ''}` : ''
  useEffect(() => {
    if (!doc || !share) return
    const p = new LiveProvider(doc, share, user())
    setProvider(p)
    return () => {
      setProvider((cur) => (cur === p ? null : cur))
      p.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, shareKey])
  return provider && provider.doc === doc ? provider : null
}

export interface LiveState {
  status: LiveStatus
  /** Caught up with the relay on this connection */
  synced: boolean
  peers: Peer[]
  canWrite: boolean
  error: string
}

const OFF: LiveState = { status: 'offline', synced: false, peers: [], canWrite: false, error: '' }

export function useLiveState(p: LiveProvider | null): LiveState {
  return useSyncExternalStore(
    (fn) => (p ? p.onChange(fn) : () => {}),
    () => (p ? snapshot(p) : OFF),
  )
}

const snapshots = new WeakMap<LiveProvider, LiveState>()
function snapshot(p: LiveProvider): LiveState {
  const prev = snapshots.get(p)
  if (prev && prev.status === p.status && prev.synced === p.synced && prev.peers === p.peers && prev.canWrite === p.canWrite && prev.error === p.error) return prev
  const next = { status: p.status, synced: p.synced, peers: p.peers, canWrite: p.canWrite, error: p.error }
  snapshots.set(p, next)
  return next
}

/**
 * Whether the editor can open a shared note yet. An editor opened on an empty
 * document writes an empty first line into it, which would then be merged
 * into everyone's copy; so a note with nothing in it yet waits until it has
 * caught up with the relay (or the relay turns out to be unreachable).
 */
export function useLiveReady(meta: NoteMeta | undefined, doc: Y.Doc | null, p: LiveProvider | null): boolean {
  const s = useLiveState(p)
  if (!meta?.share) return true
  if (!doc || !p) return false
  return doc.getXmlFragment('content').length > 0 || s.synced || s.status === 'offline' || s.status === 'error'
}

// ---------------------------------------------------------------------------
// Sharing

/** Start sharing a note live. The open editor connects as soon as the note has share info. */
export function startSharing(noteId: string): ShareInfo {
  const server = normalizeServer(getSettings().collab.server)
  if (!server) throw new Error('Set your relay address first (Settings → Live collaboration).')
  const { room, token } = newRoom()
  const share: ShareInfo = { server, room, key: newKey(), token }
  updateNote(noteId, { share })
  return share
}

/** Stop sharing on this device. With `deleteRemote`, also delete the shared copy on the relay (disconnects everyone). */
export async function stopSharing(noteId: string, provider: LiveProvider | null, deleteRemote: boolean) {
  const meta = listNotes().find((n) => n.id === noteId)
  if (!meta?.share) return
  if (deleteRemote && meta.share.token) {
    const p = provider ?? new LiveProvider(getOpenDoc(noteId) ?? new Y.Doc(), meta.share)
    if (await p.whenSynced(8000)) await p.destroyRemote()
    if (p !== provider) p.destroy()
  }
  forgetRoom(meta.share.room)
  updateNote(noteId, { share: undefined })
}

/** Title from the first line of a note's Yjs document (for notes received before they're opened). */
function titleOf(doc: Y.Doc): string | null {
  const first = doc.getXmlFragment('content').get(0)
  if (!first) return null
  const textOf = (n: Y.XmlElement | Y.XmlText | Y.XmlHook): string =>
    n instanceof Y.XmlText
      ? (n.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('')
      : n instanceof Y.XmlElement
        ? n.toArray().map((c) => textOf(c as Y.XmlElement | Y.XmlText)).join('')
        : ''
  const text = textOf(first as Y.XmlElement).replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, 120) : null
}

/** Catch a (not open) shared note up with the relay, then disconnect. */
async function syncInBackground(meta: NoteMeta, timeout = 15000): Promise<boolean> {
  if (!meta.share || getOpenDoc(meta.id)) return false
  return withNoteDoc(meta.id, async (doc) => {
    const p = new LiveProvider(doc, meta.share!)
    try {
      const ok = await p.whenSynced(timeout)
      if (ok) await p.flushed()
      const title = titleOf(doc)
      if (ok && title && title !== meta.title) updateNote(meta.id, { title, updatedAt: Date.now() })
      return ok
    } finally {
      p.destroy()
    }
  })
}

/**
 * Join a note someone shared with you (from a link). Downloads it before it's
 * opened, so the editor starts from the shared content. Returns the note id.
 */
export async function joinShared(linkOrInfo: string | ShareInfo, folder = ''): Promise<string> {
  const info = typeof linkOrInfo === 'string' ? parseShareLink(linkOrInfo) : linkOrInfo
  if (!info) throw new Error('That doesn’t look like a Marginalia share link.')
  await indexReady
  const existing = listNotes().find((n) => n.share?.room === info.room)
  if (existing) {
    // Upgrade a view-only copy to editing if this link can edit.
    if (info.token && !existing.share?.token) updateNote(existing.id, { share: info })
    return existing.id
  }
  const meta = createNote({ title: 'Shared note', folder, share: info })
  const ok = await syncInBackground(meta, 20000)
  if (!ok) {
    const empty = await withNoteDoc(meta.id, (doc) => doc.getXmlFragment('content').length === 0)
    if (empty) {
      await deleteNote(meta.id)
      throw new Error(`Couldn’t reach the relay at ${info.server}. Check your connection and try again.`)
    }
  }
  // Viewer: the intro note isn't needed once there are real notes.
  for (const n of listNotes()) if (n.pristine && n.title === 'Marginalia Viewer') await deleteNote(n.id)
  return meta.id
}

/** Share link in the page address (…/#join=…): join it, and clear it from the address bar. */
export async function joinFromAddress(): Promise<string | null> {
  const info = parseShareLink(location.hash)
  if (!info) return null
  history.replaceState(null, '', location.pathname + location.search)
  return joinShared(info)
}

let backgroundStarted = false
/** Keep shared notes that aren't open up to date (at startup, then every 3 minutes). */
export function startBackgroundLiveSync() {
  if (backgroundStarted) return
  backgroundStarted = true
  let running = false
  const run = async () => {
    if (running || !navigator.onLine) return
    running = true
    try {
      await indexReady
      for (const n of listNotes()) if (n.share && !getOpenDoc(n.id)) await syncInBackground(n).catch(() => false)
    } finally {
      running = false
    }
  }
  window.setTimeout(run, 3000)
  window.setInterval(() => document.visibilityState === 'visible' && void run(), 180000)
  window.addEventListener('online', () => void run())
}
