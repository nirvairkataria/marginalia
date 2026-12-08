import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { MicPicker } from '../audio/MicPicker'
import { TrimDialog } from '../audio/TrimDialog'
import { keptDuration, keptTime, originalTime } from '../audio/cuts'
import { updateSettings, useSettings } from '../lib/settings'
import {
  deleteRecording,
  listRecordings,
  liveRecording,
  playFrom,
  recordingsOf,
  seek,
  setTapToHear,
  startRecording,
  stopPlayback,
  stopRecording,
  togglePlay,
  useAudio,
  type Recording,
} from '../audio/recordings'

/**
 * 🎙 at the top right: record audio while writing, then play it back with the
 * ink filling in, or tap ink to hear what was said when it was written.
 */

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0')
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function useRecordings(doc: Y.Doc | null): Recording[] {
  const [, setVersion] = useState(0)
  useEffect(() => {
    if (!doc) return
    const map = recordingsOf(doc)
    const update = () => setVersion((v) => v + 1)
    map.observe(update)
    return () => map.unobserve(update)
  }, [doc])
  return doc ? listRecordings(doc) : []
}

export function RecordingButton({ doc }: { doc: Y.Doc | null }) {
  const [open, setOpen] = useState(false)
  const audio = useAudio()
  const settings = useSettings()
  const [trimming, setTrimming] = useState<{ id: string; title: string } | null>(null)
  const recording = !!audio.recording && audio.recording.doc === doc
  const [now, setNow] = useState(() => Date.now())
  const ref = useRef<HTMLDivElement>(null)
  const list = useRecordings(doc)
  // Recording on another device (e.g. the laptop, while this tablet inks): what's written here links to it.
  const elsewhere = doc && !recording ? liveRecording(doc) : null
  const startedAt = recording ? audio.recording!.startedAt : elsewhere?.startedAt

  // Elapsed time while recording (here or on another device); also notices a recording that went quiet.
  useEffect(() => {
    if (startedAt === undefined) return
    const t = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(t)
  }, [startedAt])

  // Another note opened: stop playing this one's audio (recording carries on).
  useEffect(() => () => {
    if (doc && audio.playing?.doc === doc) stopPlayback()
  }, [doc]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', close, true)
    return () => window.removeEventListener('pointerdown', close, true)
  }, [open])

  if (!doc) return null
  const playing = audio.playing?.doc === doc ? audio.playing : null
  const current = playing ? list.find((r) => r.id === playing.id) : undefined

  return (
    <div className="rec" ref={ref}>
      <button
        className={`note-menu-btn rec-btn${recording || elsewhere ? ' is-recording' : ''}${elsewhere ? ' is-elsewhere' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title={recording ? 'Recording… (click for controls)' : elsewhere ? 'Recording on another device: what you write here is linked to it' : 'Record audio linked to your notes'}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {startedAt !== undefined ? (
          <>
            <span className="rec-dot" /> {clock(Math.max(0, now - startedAt))}
          </>
        ) : (
          '🎙'
        )}
      </button>
      {open && (
        <div className="rec-pop" role="dialog" aria-label="Audio recordings">
          <div className="rec-row">
            {recording ? (
              <button className="ink-sel-btn danger" onClick={stopRecording}>
                ■ Stop recording
              </button>
            ) : (
              <button className="ink-sel-btn" onClick={() => void startRecording(doc)} disabled={!!audio.recording || !!elsewhere}>
                ● Record
              </button>
            )}
            <span className="rec-hint">
              {recording
                ? 'Ink and text you write now are linked to this moment, here and on your other devices with this note open.'
                : elsewhere
                  ? 'Recording on another device. Ink and text you write here are linked to it; the audio arrives when it stops.'
                  : audio.recording
                    ? 'Recording in another note.'
                    : 'Ink and text written while recording link to the audio, on any of your devices.'}
            </span>
          </div>
          {!recording && !elsewhere && <MicPicker compact />}
          {audio.error && <div className="rec-error">{audio.error}</div>}
          {current && (
            <div className="rec-player">
              <button className="ink-sel-btn" onClick={togglePlay} aria-label={audio.paused ? 'Play' : 'Pause'}>
                {audio.paused ? '▶' : '❚❚'}
              </button>
              <input
                type="range"
                min={0}
                max={keptDuration(current.duration, current.cuts ?? [])}
                step={100}
                value={Math.min(keptTime(current.cuts ?? [], audio.time), keptDuration(current.duration, current.cuts ?? []))}
                onChange={(e) => seek(originalTime(current.cuts ?? [], Number(e.target.value)))}
                aria-label="Position"
              />
              <span className="rec-time">
                {clock(keptTime(current.cuts ?? [], audio.time))} / {clock(keptDuration(current.duration, current.cuts ?? []))}
              </span>
              <button className="ink-sel-btn" onClick={stopPlayback} title="Close the player (shows all ink again)">
                ✕
              </button>
            </div>
          )}
          {list.length > 0 && (
            <>
              <label className="rec-toggle">
                <input type="checkbox" checked={audio.tapToHear} onChange={(e) => setTapToHear(e.target.checked)} />
                Tap ink or text to hear it (plays from when it was written)
              </label>
              <label className="rec-toggle" title="Off: everything stays fully visible while playing (the timing of typed words can be a little off)">
                <input type="checkbox" checked={settings.audioFade !== false} onChange={(e) => updateSettings({ audioFade: e.target.checked })} />
                Fade in notes as they were written while playing
              </label>
              <ul className="rec-list">
                {list.map((r, i) => (
                  <li key={r.id} className={r.id === playing?.id ? 'is-current' : ''}>
                    <button className="rec-item" onClick={() => void playFrom(doc, r.id, 0, 0)}>
                      ▶ Recording {i + 1}
                      <span>
                        {new Date(r.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · {clock(keptDuration(r.duration, r.cuts ?? []))}
                        {r.cuts?.length ? ` · ${r.cuts.length} cut${r.cuts.length === 1 ? '' : 's'}` : ''}
                      </span>
                    </button>
                    <button className="rec-del" title="Trim: cut out parts (a tangent, a break)" onClick={() => setTrimming({ id: r.id, title: `Recording ${i + 1}` })}>
                      ✂
                    </button>
                    <button
                      className="rec-del"
                      title="Delete this recording (the ink stays)"
                      onClick={() => {
                        if (confirm('Delete this recording? The ink stays.')) deleteRecording(doc, r.id)
                      }}
                    >
                      🗑
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {trimming && <TrimDialog doc={doc} id={trimming.id} title={trimming.title} onClose={() => setTrimming(null)} />}
    </div>
  )
}
