import { useEffect, useState, useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import { deleteNote, getIndexDoc, getNote, getOpenDoc, indexReady, listNotes, observeNoteMeta, onNoteDocOpen, updateNote, withNoteDoc, type NoteMeta } from '../lib/notes'
import { VIEWER } from '../lib/mode'
import { getSettings } from '../lib/settings'
import { newKey, randomId } from './crypto'
import { DEFAULT_APP_URL, DEFAULT_VIEWER_URL, normalizeServer, parseShareLink, shareLink, type ShareInfo } from './link'
import { forgetRoom, LiveProvider } from './provider'

/**
 * "Sync my library": all your notes and folders on all your devices, through
 * your relay, end-to-end encrypted.
 *
 *  - The note list, folders and metadata (the index document) sync live
 *    through one "library" room for as long as the app is open.
 *  - Each note's content has its own room, derived from the library secret and
 *    the note id, so every device finds the same room without storing anything
 *    extra. The open note syncs live (between your devices); other notes sync
 *    in the background only when their "last changed" time differs from when
 *    this device last synced them, which keeps the free plan's request count low.
 *  - Everything also works offline and merges when you reconnect.
 */

const KEY = 'marginalia:librarySync'
const SYNCED_KEY = 'marginalia:librarySynced'

interface Persisted {
  info: ShareInfo | null
}

function load(): Persisted {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return JSON.parse(raw) as Persisted
  } catch {
    /* off */
  }
  return { info: null }
}

let persisted = load()
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(persisted))
  } catch {
    /* ignore */
  }
}

/** note id → the note's updatedAt when this device last synced its content */
let synced: Record<string, number> = (() => {
  try {
    return JSON.parse(localStorage.getItem(SYNCED_KEY) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
})()
let syncedTimer = 0
const saveSynced = () => {
  window.clearTimeout(syncedTimer)
  syncedTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(SYNCED_KEY, JSON.stringify(synced))
    } catch {
      /* ignore */
    }
  }, 500)
}

// ---------------------------------------------------------------------------
// State for the UI

export interface LibrarySyncState {
  on: boolean
  server: string
  status: 'off' | 'connecting' | 'online' | 'offline' | 'error'
  /** Notes waiting to be synced in the background */
  pending: number
  /** Other devices with the app open right now */
  devices: string[]
  error: string
}

let state: LibrarySyncState = { on: false, server: '', status: 'off', pending: 0, devices: [], error: '' }
const listeners = new Set<() => void>()
const set = (p: Partial<LibrarySyncState>) => {
  state = { ...state, ...p }
  listeners.forEach((l) => l())
}

export function useLibrarySync(): LibrarySyncState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
  )
}

export const librarySyncOn = () => !!persisted.info

// ---------------------------------------------------------------------------
// Per-note rooms, derived from the library secret

const enc = new TextEncoder()
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
async function derive(label: string, secret: string, noteId: string, bytes: number) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`marginalia:${label}:${secret}:${noteId}`)))
  return b64url(d.subarray(0, bytes))
}

const roomCache = new Map<string, ShareInfo>()
export async function noteRoom(lib: ShareInfo, noteId: string): Promise<ShareInfo> {
  const cacheKey = `${lib.room}|${lib.token ?? ''}|${noteId}`
  const hit = roomCache.get(cacheKey)
  if (hit) return hit
  const info: ShareInfo = {
    server: lib.server,
    room: await derive('room', lib.room, noteId, 16),
    key: await derive('key', lib.key, noteId, 32),
    ...(lib.token ? { token: await derive('token', lib.token, noteId, 24) } : {}),
  }
  roomCache.set(cacheKey, info)
  return info
}

// ---------------------------------------------------------------------------
// The engine

let indexProvider: LiveProvider | null = null
let offIndex: (() => void) | null = null
const openLive = new Set<string>()
let passTimer = 0
let passRunning = false
let wired = false

function user() {
  const c = getSettings().collab
  return { name: c.name.trim() || 'My device', color: c.color }
}

/** Notes whose content differs from what this device last synced. */
function needsSync(n: NoteMeta) {
  return !n.trashedAt && !openLive.has(n.id) && synced[n.id] !== n.updatedAt
}

function schedulePass(delay = 1500) {
  window.clearTimeout(passTimer)
  passTimer = window.setTimeout(() => void pass(), delay)
  set({ pending: listNotes().filter(needsSync).length })
}

async function pass() {
  const lib = persisted.info
  if (!lib || passRunning || !indexProvider?.synced) return
  passRunning = true
  try {
    for (const n of listNotes()) {
      if (persisted.info !== lib) break
      const meta = getNote(n.id)
      if (!meta || !needsSync(meta)) continue
      set({ pending: listNotes().filter(needsSync).length })
      const ok = await syncNoteOnce(lib, meta).catch(() => false)
      if (!ok) break // offline or the relay is unreachable: try again later
    }
  } finally {
    passRunning = false
    const left = listNotes().filter(needsSync).length
    set({ pending: left })
    if (left && persisted.info) passTimer = window.setTimeout(() => void pass(), 60000)
  }
}

/** Bring one (not open) note in step with the relay, then disconnect. */
async function syncNoteOnce(lib: ShareInfo, meta: NoteMeta): Promise<boolean> {
  if (getOpenDoc(meta.id)) return true
  const info = await noteRoom(lib, meta.id)
  const at = meta.updatedAt
  return withNoteDoc(meta.id, async (doc) => {
    const p = new LiveProvider(doc, info)
    try {
      const ok = await p.whenSynced(15000)
      if (!ok) return false
      await p.flushed()
      // Content is now in step up to (at least) the note's current "last changed" time.
      synced[meta.id] = getNote(meta.id)?.updatedAt ?? at
      saveSynced()
      return true
    } finally {
      p.destroy()
    }
  })
}

function wire() {
  if (wired) return
  wired = true
  // Metadata changes (here, or arriving from another device) may mean content to sync.
  observeNoteMeta(() => persisted.info && schedulePass())
  // Content edits that don't go through the text editor (e.g. ink) still need to tell
  // the other devices: bump the note's "last changed" time, at most every few seconds.
  const handlers = new Map<string, (u: Uint8Array, origin: unknown) => void>()
  onNoteDocOpen((id, doc, open) => {
    if (open) {
      let last = 0
      const h = (_u: Uint8Array, origin: unknown) => {
        if (!persisted.info || origin instanceof LiveProvider) return
        const now = Date.now()
        if (now - last < 4000) return
        last = now
        window.setTimeout(() => updateNote(id, { updatedAt: Date.now() }), 1500)
      }
      handlers.set(id, h)
      doc.on('update', h)
    } else {
      const h = handlers.get(id)
      if (h) doc.off('update', h)
      handlers.delete(id)
    }
  })
  window.addEventListener('online', () => persisted.info && schedulePass(500))
}

async function start() {
  const lib = persisted.info
  if (!lib || indexProvider) return
  wire()
  await indexReady
  set({ on: true, server: lib.server, status: 'connecting', error: '' })
  const p = new LiveProvider(getIndexDoc(), lib, user())
  indexProvider = p
  offIndex = p.onChange(() => {
    const devices = p.peers.map((x) => x.name)
    set({ status: p.status === 'online' ? 'online' : p.status === 'error' ? 'error' : p.status === 'connecting' ? 'connecting' : 'offline', devices, error: p.error })
    if (p.synced) schedulePass(800)
  })
}

/** Start syncing at app launch, if it was turned on. */
export function startLibrarySync() {
  void start()
}

/** Turn library sync on with a new library on your relay. Returns the link for adding other devices. */
export async function enableLibrarySync(): Promise<void> {
  const server = normalizeServer(getSettings().collab.server)
  if (!server) throw new Error('Set your relay address first (Settings → Live collaboration).')
  persisted = { info: { server, room: randomId(16), key: newKey(), token: randomId(24) } }
  synced = {}
  saveSynced()
  save()
  await start()
}

/**
 * Link this device to an existing library (from the link shown on your other
 * device). This device's own notes are added to the library too. The phone
 * viewer links read-only.
 */
export async function joinLibrary(link: string): Promise<void> {
  const parsed = parseShareLink(link, 'library')
  if (!parsed) throw new Error('That doesn’t look like a Marginalia library link.')
  const info: ShareInfo = VIEWER ? { server: parsed.server, room: parsed.room, key: parsed.key } : parsed
  if (persisted.info?.room === info.room && persisted.info.token === info.token) return
  stopEngine()
  persisted = { info }
  synced = {}
  saveSynced()
  save()
  await indexReady
  // This device's untouched welcome / intro note isn't worth adding to the library.
  // Remove it once the library has arrived (so the app never has zero notes).
  const mine = listNotes().filter((n) => n.pristine).map((n) => n.id)
  await start()
  if (await indexProvider?.whenSynced(15000)) {
    for (const id of mine) if (listNotes().some((n) => n.id !== id && !mine.includes(n.id))) await deleteNote(id)
  }
}

/** Library link in the page address (…/#library=…): link this device, and clear it from the address bar. */
export async function joinLibraryFromAddress(): Promise<boolean> {
  if (!parseShareLink(location.hash, 'library')) return false
  const link = location.hash
  history.replaceState(null, '', location.pathname + location.search)
  await joinLibrary(link)
  return true
}

function stopEngine() {
  offIndex?.()
  offIndex = null
  indexProvider?.destroy()
  indexProvider = null
  window.clearTimeout(passTimer)
}

/** Stop syncing on this device (notes stay here, and on your other devices). */
export function disableLibrarySync() {
  if (persisted.info) forgetRoom(persisted.info.room)
  stopEngine()
  persisted = { info: null }
  save()
  set({ on: false, server: '', status: 'off', pending: 0, devices: [], error: '' })
}

/**
 * Link for adding another device (contains the library's secret: treat it like
 * a password). 'editor' opens the full editor web app (tablets, other
 * browsers); 'viewer' the read-only viewer (phones). The desktop app accepts both.
 */
export function libraryLink(open: 'editor' | 'viewer' = 'editor'): string | null {
  return persisted.info ? shareLink(persisted.info, true, open === 'editor' ? DEFAULT_APP_URL : DEFAULT_VIEWER_URL, 'library') : null
}

/** Live sync of the open note between your devices while it's open. */
export function useLibraryNoteProvider(meta: NoteMeta | undefined, doc: Y.Doc | null): LiveProvider | null {
  const s = useLibrarySync()
  const [provider, setProvider] = useState<LiveProvider | null>(null)
  const id = meta?.id
  const lib = s.on ? persisted.info : null
  useEffect(() => {
    if (!doc || !id || !lib) return
    let p: LiveProvider | null = null
    let cancelled = false
    openLive.add(id)
    void noteRoom(lib, id).then((info) => {
      if (cancelled) return
      p = new LiveProvider(doc, info, user())
      setProvider(p)
    })
    return () => {
      cancelled = true
      openLive.delete(id)
      const at = getNote(id)?.updatedAt
      if (p?.synced && at !== undefined) {
        synced[id] = at
        saveSynced()
      }
      setProvider((cur) => (cur === p ? null : cur))
      p?.destroy()
      schedulePass()
    }
  }, [doc, id, lib])
  return provider && provider.doc === doc ? provider : null
}
