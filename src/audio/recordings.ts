import { useSyncExternalStore } from 'react'
import type * as Y from 'yjs'
import { getSettings } from '../lib/settings'
import { cutAt, keptTime, normalizeCuts, originalTime, remainingCuts, type Cut } from './cuts'
import { canTrim, cutOpus, TRIMMED_MIME } from './opusTrim'

/**
 * Audio recordings linked to ink (like a lecture recorded while you write).
 *
 *  - Record (🎙 at the top right): every stroke written meanwhile remembers
 *    when it was written in the recording (stroke.rec = { id, t }), and so
 *    does every word typed (editor/audioText.ts).
 *  - The audio is kept in the note (its assets, as for pictures), so it syncs
 *    and is in backups and version history. Opus, about 7 MB an hour.
 *  - Play: ink and text written later in the recording are faded, so the notes
 *    fill in as you listen. Tap ink or text (in "tap to hear" mode, or ▶ in the lasso
 *    menu) to hear what was said when it was written.
 */

export interface Recording {
  id: string
  /** When recording started (ms since 1970) */
  startedAt: number
  /** Length in ms */
  duration: number
  mime: string
  /**
   * Still recording (on some device). Other devices link what's written there
   * to it meanwhile. `seenAt` is refreshed while it runs, so a recording whose
   * device was closed mid-way stops counting as live.
   */
  live?: boolean
  seenAt?: number
  /** Included when the note is published to your website (off unless you choose it) */
  published?: boolean
  /** Stretches left out (original timeline): playback skips them, publishing removes them */
  cuts?: Cut[]
  /** The cuts already removed from the audio file for good */
  applied?: Cut[]
}

interface AudioState {
  /** Recording in progress */
  recording: { id: string; startedAt: number; doc: Y.Doc } | null
  /** Recording loaded in the player */
  playing: { id: string; doc: Y.Doc } | null
  paused: boolean
  /** Playback position (ms) */
  time: number
  /** "Tap ink to hear" mode */
  tapToHear: boolean
  error: string
}

let state: AudioState = { recording: null, playing: null, paused: true, time: 0, tapToHear: false, error: '' }
const listeners = new Set<() => void>()
const set = (p: Partial<AudioState>) => {
  state = { ...state, ...p }
  listeners.forEach((l) => l())
}
export const getAudioState = () => state
export function useAudio(): AudioState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
  )
}
/** Ink layers redraw when playback moves (to fade what's not written yet). */
export function onAudioChange(fn: () => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export const recordingsOf = (doc: Y.Doc) => doc.getMap<Recording>('recordings')
/** Finished recordings (with their audio). */
export function listRecordings(doc: Y.Doc): Recording[] {
  return [...recordingsOf(doc).values()].filter((r) => !r.live).sort((a, b) => a.startedAt - b.startedAt)
}

const LIVE_TIMEOUT = 90_000
const HEARTBEAT = 30_000

/** A recording running now on another device (for this note), if any. */
export function liveRecording(doc: Y.Doc): Recording | null {
  const mine = state.recording?.id
  for (const r of recordingsOf(doc).values()) if (r.live && r.id !== mine && Date.now() - (r.seenAt ?? r.startedAt) < LIVE_TIMEOUT) return r
  return null
}

/** Allowance for devices' clocks differing a little. */
const SKEW = 3000

/**
 * Which recording a stroke belongs to, and when in it. Strokes written on this
 * device while recording (or while another device's recording had synced here)
 * say so themselves; otherwise the time a stroke was written is matched to the
 * note's recordings, so ink from a tablet that synced late still links to the
 * audio recorded on a laptop.
 */
export function strokeLinker(doc: Y.Doc): (s: { rec?: { id: string; t: number }; at?: number }) => { id: string; t: number } | undefined {
  const recs = listRecordings(doc)
  return (s) => {
    if (s.rec) return s.rec
    if (!s.at || !recs.length) return undefined
    const at = s.at
    const r = recs.find((x) => at >= x.startedAt - SKEW && at <= x.startedAt + x.duration + SKEW)
    return r ? { id: r.id, t: Math.max(0, at - r.startedAt) } : undefined
  }
}

// ---------------------------------------------------------------------------
// Recording

let recorder: MediaRecorder | null = null
let chunks: Blob[] = []
let heartbeat = 0

function pickMime(): string {
  for (const m of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm']) if (MediaRecorder.isTypeSupported?.(m)) return m
  return ''
}

/**
 * The microphone chosen in Settings, found by its id or else by its name
 * (ids can change, e.g. after the browser's site data is cleared). If it isn't
 * connected, the default microphone records and `missing` names the chosen one.
 */
export async function micConstraints(): Promise<{ audio: MediaTrackConstraints; missing: string | null }> {
  const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true }
  const mic = getSettings().microphone
  if (!mic) return { audio, missing: null }
  const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput')
  const found = inputs.find((d) => d.deviceId && d.deviceId === mic.id) ?? inputs.find((d) => d.label && d.label === mic.label)
  if (found) return { audio: { ...audio, deviceId: { exact: found.deviceId } }, missing: null }
  // No names yet means no microphone permission yet: nothing to compare, so no warning.
  return { audio, missing: inputs.some((d) => d.label) ? mic.label : null }
}

export async function startRecording(doc: Y.Doc) {
  if (state.recording) return
  try {
    const { audio, missing } = await micConstraints()
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio })
    } catch (e) {
      // The chosen microphone was unplugged between listing and opening it.
      const name = (e as { name?: string } | null)?.name
      if ((name !== 'OverconstrainedError' && name !== 'NotFoundError') || !audio.deviceId) throw e
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    }
    const notice = missing ? `“${missing}” isn’t connected, so the default microphone is recording.` : ''
    const mime = pickMime()
    recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 16000 })
    chunks = []
    const id = `rec-${Date.now().toString(36)}`
    const startedAt = Date.now()
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    recorder.onstop = async () => {
      window.clearInterval(heartbeat)
      stream.getTracks().forEach((t) => t.stop())
      const type = recorder?.mimeType || mime || 'audio/webm'
      const bytes = new Uint8Array(await new Blob(chunks, { type }).arrayBuffer())
      doc.transact(() => {
        doc.getMap<Uint8Array>('assets').set(id, bytes)
        doc.getMap<string>('assetTypes').set(id, type)
        recordingsOf(doc).set(id, { id, startedAt, duration: Date.now() - startedAt, mime: type })
      })
      recorder = null
      chunks = []
      set({ recording: null })
    }
    recorder.start(5000)
    // Tell the note's other devices (synced live) that a recording is running.
    const live = () => recordingsOf(doc).set(id, { id, startedAt, duration: Date.now() - startedAt, mime: recorder?.mimeType || mime, live: true, seenAt: Date.now() })
    live()
    heartbeat = window.setInterval(live, HEARTBEAT)
    set({ recording: { id, startedAt, doc }, error: notice })
  } catch (e) {
    set({ error: e instanceof Error && e.name === 'NotAllowedError' ? 'Microphone access was refused (allow it in the app or browser settings).' : `Can’t record: ${e instanceof Error ? e.message : e}` })
  }
}

export function stopRecording() {
  if (recorder && recorder.state !== 'inactive') recorder.stop()
}

/**
 * For ink or text being written now: which recording, and when in it. The
 * recording can be on this device or on another one (laptop recording, tablet
 * inking), synced through the note.
 */
export function recordingStamp(doc: Y.Doc): { id: string; t: number } | undefined {
  const r = state.recording
  if (r && r.doc === doc) return { id: r.id, t: Date.now() - r.startedAt }
  const other = liveRecording(doc)
  return other ? { id: other.id, t: Math.max(0, Date.now() - other.startedAt) } : undefined
}

// ---------------------------------------------------------------------------
// Playback

let audio: HTMLAudioElement | null = null
let audioUrl = ''
let tick = 0

/** Cuts of the recording now loaded: all of them, those already out of the file, and those playback must skip. */
function cutsOf(doc: Y.Doc, id: string): { all: Cut[]; applied: Cut[]; skip: Cut[] } {
  const r = recordingsOf(doc).get(id)
  const all = r?.cuts ?? []
  const applied = r?.applied ?? []
  return { all, applied, skip: remainingCuts(all, applied) }
}

/** Original time → time in the audio file (cuts removed for good aren't in it). */
const fileTime = (doc: Y.Doc, id: string, t: number) => keptTime(cutsOf(doc, id).applied, t)

function load(doc: Y.Doc, id: string): HTMLAudioElement {
  if (audio && state.playing?.id === id && state.playing.doc === doc) return audio
  stopPlayback()
  const bytes = doc.getMap<Uint8Array>('assets').get(id)
  if (!bytes) throw new Error('This recording hasn’t arrived on this device yet')
  const type = doc.getMap<string>('assetTypes').get(id) ?? 'audio/webm'
  audioUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
  const a = new Audio(audioUrl)
  audio = a
  a.onended = () => set({ paused: true })
  a.onpause = () => set({ paused: true })
  a.onplay = () => set({ paused: false })
  const loop = () => {
    if (audio !== a) return
    const { applied, skip } = cutsOf(doc, id)
    let t = originalTime(applied, a.currentTime * 1000)
    // A cut ahead: jump over it.
    const cut = cutAt(skip, t)
    if (cut) {
      t = cut[1]
      a.currentTime = keptTime(applied, t) / 1000
    }
    if (Math.abs(t - state.time) > 1) set({ time: t })
    tick = window.setTimeout(loop, skip.length ? 40 : 120)
  }
  loop()
  set({ playing: { id, doc }, time: 0 })
  return a
}

/** Where to start for `ms`: not inside a cut. */
function startAt(doc: Y.Doc, id: string, ms: number): number {
  const cut = cutAt(cutsOf(doc, id).all, ms)
  return cut ? cut[1] : ms
}

/** Play recording `id` from `ms` (original timeline; a little earlier, to hear the lead-up). */
export async function playFrom(doc: Y.Doc, id: string, ms: number, lead = 1500) {
  try {
    const a = load(doc, id)
    const t = startAt(doc, id, Math.max(0, ms - lead))
    a.currentTime = fileTime(doc, id, t) / 1000
    set({ time: t })
    await a.play()
  } catch (e) {
    set({ error: e instanceof Error ? e.message : String(e) })
  }
}

export function togglePlay() {
  if (!audio) return
  if (audio.paused) void audio.play()
  else audio.pause()
}

/** Seek to `ms` (original timeline). */
export function seek(ms: number) {
  const p = state.playing
  const t = p ? startAt(p.doc, p.id, ms) : ms
  if (audio && p) audio.currentTime = fileTime(p.doc, p.id, t) / 1000
  set({ time: t })
}

export function stopPlayback() {
  window.clearTimeout(tick)
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  audio = null
  if (audioUrl) URL.revokeObjectURL(audioUrl)
  audioUrl = ''
  set({ playing: null, paused: true, time: 0 })
}

export const setTapToHear = (on: boolean) => {
  // Shows which text can be tapped (dotted underline).
  document.documentElement.classList.toggle('audio-tap', on)
  set({ tapToHear: on })
}

/**
 * While a recording plays: is this stroke written later than where playback is?
 * (Those are faded, so the notes fill in as you listen.)
 */
export function notYetWritten(rec: { id: string; t: number } | undefined): boolean {
  if (getSettings().audioFade === false) return false
  const p = state.playing
  return !!rec && !!p && rec.id === p.id && rec.t > state.time
}

export function setRecordingPublished(doc: Y.Doc, id: string, published: boolean) {
  const r = recordingsOf(doc).get(id)
  if (r) recordingsOf(doc).set(id, { ...r, published })
}

/** Set a recording's cuts (original timeline). Cuts already removed for good stay. */
export function setCuts(doc: Y.Doc, id: string, cuts: Cut[]) {
  const r = recordingsOf(doc).get(id)
  if (!r) return
  recordingsOf(doc).set(id, { ...r, cuts: normalizeCuts([...cuts, ...(r.applied ?? [])], r.duration) })
}

/** Cuts not yet removed from the audio file, in the file's own time. */
export function pendingFileCuts(r: Recording): Cut[] {
  const applied = r.applied ?? []
  return remainingCuts(r.cuts ?? [], applied).map(([a, b]): Cut => [keptTime(applied, a), keptTime(applied, b)])
}

export const canCutForGood = (doc: Y.Doc, id: string) => canTrim(doc.getMap<string>('assetTypes').get(id) ?? recordingsOf(doc).get(id)?.mime ?? '')

/** The recording's audio with every cut taken out (for publishing), or null if there are none to take out. */
export function trimmedAudio(doc: Y.Doc, r: Recording): { bytes: Uint8Array; type: string } | null {
  const pending = pendingFileCuts(r)
  if (!pending.length) return null
  const bytes = doc.getMap<Uint8Array>('assets').get(r.id)
  const type = doc.getMap<string>('assetTypes').get(r.id) ?? r.mime
  if (!bytes) return null
  if (!canTrim(type)) throw new Error('This recording’s format (from Safari) can’t be cut')
  return { bytes: cutOpus(bytes, type, pending), type: TRIMMED_MIME }
}

/** Remove the cut parts from the audio file for good (smaller note; they can't be brought back). */
export function applyCuts(doc: Y.Doc, id: string) {
  const r = recordingsOf(doc).get(id)
  if (!r) return
  const out = trimmedAudio(doc, r)
  if (!out) return
  if (state.playing?.id === id) stopPlayback()
  doc.transact(() => {
    doc.getMap<Uint8Array>('assets').set(id, out.bytes)
    doc.getMap<string>('assetTypes').set(id, out.type)
    recordingsOf(doc).set(id, { ...r, mime: out.type, applied: normalizeCuts(r.cuts ?? []) })
  })
}

export function deleteRecording(doc: Y.Doc, id: string) {
  if (state.playing?.id === id) stopPlayback()
  doc.transact(() => {
    recordingsOf(doc).delete(id)
    doc.getMap('assets').delete(id)
    doc.getMap('assetTypes').delete(id)
  })
}
