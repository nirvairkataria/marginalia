import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { keptDuration, normalizeCuts, originalTime, type Cut } from './cuts'
import { applyCuts, canCutForGood, pendingFileCuts, recordingsOf, setCuts, stopPlayback, type Recording } from './recordings'

/**
 * ✂ Trim a recording: drag across the waveform to select a stretch, ✂ Cut it,
 * and repeat. Cuts are only skipped (and can be brought back) until you choose
 * to remove them for good; publishing always leaves them out.
 *
 * Everything here works in the audio file's own time (cuts already removed for
 * good aren't in the file); cuts are stored in the recording's original time.
 */

const clock = (ms: number, tenths = false) => {
  const s = Math.max(0, ms) / 1000
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const ss = tenths ? sec.toFixed(1).padStart(4, '0') : String(Math.floor(sec)).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

const PEAKS_PER_SECOND = 50

/** Loudness envelope of the audio (decoded at a low sample rate to keep memory small). */
async function loadPeaks(bytes: Uint8Array): Promise<{ peaks: Float32Array; duration: number }> {
  const rate = 3000
  const ctx = new OfflineAudioContext(1, 1, rate)
  const buf = await ctx.decodeAudioData(bytes.slice().buffer)
  const data = buf.getChannelData(0)
  const step = rate / PEAKS_PER_SECOND
  const peaks = new Float32Array(Math.ceil(data.length / step))
  let max = 0
  for (let i = 0; i < peaks.length; i++) {
    let p = 0
    const end = Math.min(data.length, (i + 1) * step)
    for (let j = i * step; j < end; j++) p = Math.max(p, Math.abs(data[j]))
    peaks[i] = p
    max = Math.max(max, p)
  }
  if (max > 0) for (let i = 0; i < peaks.length; i++) peaks[i] = Math.sqrt(peaks[i] / max) // quieter speech stays visible
  return { peaks, duration: buf.duration * 1000 }
}

function useRecording(doc: Y.Doc, id: string): Recording | undefined {
  const [, setVersion] = useState(0)
  useEffect(() => {
    const map = recordingsOf(doc)
    const update = () => setVersion((v) => v + 1)
    map.observe(update)
    return () => map.unobserve(update)
  }, [doc])
  return recordingsOf(doc).get(id)
}

export function TrimDialog({ doc, id, title, onClose }: { doc: Y.Doc; id: string; title: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const rec = useRecording(doc, id)
  const [wave, setWave] = useState<{ peaks: Float32Array; duration: number } | null>(null)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [scroll, setScroll] = useState(0) // start of the view (ms)
  const [sel, setSel] = useState<Cut | null>(null)
  const [head, setHead] = useState(0) // playhead (file ms)
  const [playing, setPlaying] = useState<'all' | 'sel' | null>(null)
  const [busy, setBusy] = useState(false)

  const cuts = useMemo(() => (rec ? pendingFileCuts(rec) : []), [rec])
  const applied = rec?.applied ?? []
  const duration = wave?.duration ?? 0
  const span = duration / zoom
  const view0 = Math.max(0, Math.min(scroll, duration - span))

  // Open, load the waveform and a private player.
  useEffect(() => {
    stopPlayback()
    ref.current?.showModal()
    const bytes = doc.getMap<Uint8Array>('assets').get(id)
    const type = doc.getMap<string>('assetTypes').get(id) ?? 'audio/webm'
    if (!bytes) {
      queueMicrotask(() => setError('This recording hasn’t arrived on this device yet.'))
      return
    }
    let gone = false
    loadPeaks(bytes).then(
      (w) => !gone && setWave(w),
      () => !gone && setError('Can’t read this recording.'),
    )
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
    const a = new Audio(url)
    audioRef.current = a
    a.onpause = () => setPlaying(null)
    return () => {
      gone = true
      a.pause()
      a.removeAttribute('src')
      a.load()
      URL.revokeObjectURL(url)
      audioRef.current = null
    }
  }, [doc, id, rec?.applied?.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Playback: skip cuts (or stop at the end of the selection); move the playhead.
  useEffect(() => {
    if (!playing) return
    const a = audioRef.current
    if (!a) return
    let frame = 0
    const loop = () => {
      let t = a.currentTime * 1000
      if (playing === 'sel' && sel && t >= sel[1]) {
        a.pause()
        t = sel[1]
      } else if (playing === 'all') {
        const c = cuts.find(([x, y]) => t >= x && t < y)
        if (c) {
          a.currentTime = c[1] / 1000
          t = c[1]
        }
      }
      setHead(t)
      frame = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(frame)
  }, [playing, sel, cuts])

  const play = (what: 'all' | 'sel') => {
    const a = audioRef.current
    if (!a) return
    if (playing) return a.pause()
    a.currentTime = (what === 'sel' && sel ? sel[0] : head) / 1000
    setPlaying(what)
    void a.play()
  }

  // ---- drawing ----
  const draw = useCallback(() => {
    const c = canvas.current
    if (!c || !wave) return
    const w = c.clientWidth
    const h = c.clientHeight
    const dpr = window.devicePixelRatio || 1
    if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr)
    if (c.height !== Math.round(h * dpr)) c.height = Math.round(h * dpr)
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    const css = getComputedStyle(c)
    const x = (ms: number) => ((ms - view0) / span) * w
    // Cuts
    g.fillStyle = css.getPropertyValue('--trim-cut') || 'rgba(220,60,50,.16)'
    for (const [a, b] of cuts) g.fillRect(x(a), 0, x(b) - x(a), h)
    // Selection
    if (sel) {
      g.fillStyle = css.getPropertyValue('--trim-sel') || 'rgba(40,110,230,.2)'
      g.fillRect(x(sel[0]), 0, x(sel[1]) - x(sel[0]), h)
    }
    // Waveform bars
    const per = span / 1000 / w // seconds per px
    for (let px = 0; px < w; px++) {
      const t = view0 + px * per * 1000
      const i0 = Math.floor((t / 1000) * PEAKS_PER_SECOND)
      const i1 = Math.max(i0 + 1, Math.floor(((t + per * 1000) / 1000) * PEAKS_PER_SECOND))
      let p = 0
      for (let i = i0; i < i1 && i < wave.peaks.length; i++) p = Math.max(p, wave.peaks[i])
      const inCut = cuts.some(([a, b]) => t >= a && t < b)
      g.fillStyle = inCut ? css.getPropertyValue('--trim-wave-cut') || '#d99' : css.getPropertyValue('--trim-wave') || '#4a6'
      const bh = Math.max(1, p * (h - 18))
      g.fillRect(px, (h - 14) / 2 - bh / 2 + 1, 1, bh)
    }
    // Time ticks
    g.fillStyle = css.getPropertyValue('--trim-tick') || '#888'
    g.font = '10px system-ui, sans-serif'
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800].map((s) => s * 1000)
    const step = steps.find((s) => (s / span) * w >= 70) ?? 3_600_000
    for (let t = Math.ceil(view0 / step) * step; t <= view0 + span; t += step) {
      g.fillRect(x(t), h - 12, 1, 4)
      g.fillText(clock(t), x(t) + 3, h - 2)
    }
    // Playhead
    g.fillStyle = css.getPropertyValue('--accent') || '#36c'
    g.fillRect(x(head) - 0.5, 0, 2, h - 12)
  }, [wave, cuts, sel, head, view0, span])

  useEffect(() => {
    draw()
    const c = canvas.current
    if (!c) return
    const ro = new ResizeObserver(draw)
    ro.observe(c)
    return () => ro.disconnect()
  }, [draw])

  // ---- pointer: drag selects, a click moves the playhead ----
  const timeAt = (clientX: number) => {
    const r = canvas.current!.getBoundingClientRect()
    return Math.max(0, Math.min(duration, view0 + ((clientX - r.left) / r.width) * span))
  }
  const drag = useRef<{ x: number; t: number } | null>(null)
  const onDown = (e: React.PointerEvent) => {
    if (!wave) return
    canvas.current!.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, t: timeAt(e.clientX) }
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || Math.abs(e.clientX - d.x) < 4) return
    const t = timeAt(e.clientX)
    setSel([Math.min(d.t, t), Math.max(d.t, t)])
  }
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    if (!d) return
    if (Math.abs(e.clientX - d.x) < 4) {
      // Click: move the playhead (and clear the selection unless clicking inside it).
      const t = timeAt(e.clientX)
      if (!sel || t < sel[0] || t > sel[1]) setSel(null)
      setHead(t)
      if (audioRef.current) audioRef.current.currentTime = t / 1000
    }
  }
  const onWheel = (e: React.WheelEvent) => {
    if (!wave) return
    if (e.ctrlKey || e.metaKey) {
      // Zoom around the pointer.
      const t = timeAt(e.clientX)
      const next = Math.max(1, Math.min(400, zoom * (e.deltaY < 0 ? 1.25 : 0.8)))
      const r = canvas.current!.getBoundingClientRect()
      setZoom(next)
      setScroll(t - ((e.clientX - r.left) / r.width) * (duration / next))
    } else if (zoom > 1) setScroll(view0 + ((e.deltaY + e.deltaX) / 400) * span)
  }

  // ---- cuts ----
  const toOriginal = (c: Cut): Cut => [originalTime(applied, c[0]), originalTime(applied, c[1])]
  const saveFileCuts = (list: Cut[]) => setCuts(doc, id, normalizeCuts(list, duration).map(toOriginal))
  const cut = () => {
    if (!sel) return
    saveFileCuts([...cuts, sel])
    setSel(null)
  }
  const restore = (c: Cut) => saveFileCuts(cuts.filter((x) => x !== c))

  // Keys: space plays, Delete/X cuts the selection.
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, button')) return
    if (e.key === ' ') {
      e.preventDefault()
      play(sel ? 'sel' : 'all')
    } else if ((e.key === 'Delete' || e.key === 'Backspace' || e.key === 'x') && sel) {
      e.preventDefault()
      cut()
    }
  }

  const removeForGood = () => {
    if (!confirm('Remove the cut parts from this recording for good? They can’t be brought back. (Your ink and text stay linked to the right moments.)')) return
    setBusy(true)
    try {
      applyCuts(doc, id)
      setSel(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const total = rec ? keptDuration(rec.duration, applied) : 0
  const after = rec ? keptDuration(rec.duration, normalizeCuts(rec.cuts ?? [])) : 0

  return (
    <dialog ref={ref} className="settings trim-dialog" onClose={onClose} onKeyDown={onKey} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <div className="settings-body">
        <header>
          <h2>Trim {title}</h2>
          <button className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close">
            ×
          </button>
        </header>
        <p className="setting-hint">Drag across the waveform to select a stretch you'd like to leave out, then ✂ Cut. Make as many cuts as you like. Playback skips them, and publishing leaves them out.</p>
        {error && <p className="rec-error">{error}</p>}
        <div className="trim-wave-wrap">
          {!wave && !error && (
            <div className="trim-loading">
              <span className="spinner" /> Reading the recording…
            </div>
          )}
          <canvas ref={canvas} className="trim-wave" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onWheel={onWheel} aria-label="Waveform: drag to select" />
          {zoom > 1 && (
            <input type="range" className="trim-scroll" min={0} max={Math.max(0, duration - span)} step={100} value={view0} onChange={(e) => setScroll(Number(e.target.value))} aria-label="Scroll" />
          )}
        </div>
        <div className="trim-tools">
          <button className="ink-sel-btn" onClick={() => play('all')} disabled={!wave} aria-label={playing ? 'Pause' : 'Play'}>
            {playing === 'all' ? '❚❚' : '▶'}
          </button>
          <span className="rec-time">{clock(head, true)}</span>
          <span className="tb-sep" />
          <button className="ink-sel-btn" onClick={() => setZoom((z) => Math.max(1, z / 2))} disabled={zoom <= 1} aria-label="Zoom out">
            −
          </button>
          <button
            className="ink-sel-btn"
            onClick={() => {
              const next = Math.min(400, zoom * 2)
              setZoom(next)
              setScroll(head - duration / next / 2)
            }}
            disabled={!wave}
            aria-label="Zoom in"
          >
            +
          </button>
          <span className="tb-sep" />
          {sel ? (
            <>
              <span className="trim-sel">
                {clock(sel[0], true)} – {clock(sel[1], true)} ({clock(sel[1] - sel[0], true)})
              </span>
              <button className="ink-sel-btn" onClick={() => play('sel')}>
                {playing === 'sel' ? '❚❚' : '▶ Selection'}
              </button>
              <button className="ink-sel-btn danger" onClick={cut}>
                ✂ Cut
              </button>
            </>
          ) : (
            <span className="rec-hint">Drag to select · Space plays · Ctrl+wheel zooms</span>
          )}
        </div>
        {cuts.length > 0 && (
          <ul className="trim-cuts">
            {cuts.map((c) => (
              <li key={`${c[0]}-${c[1]}`}>
                <button
                  className="trim-cut-go"
                  onClick={() => {
                    setSel(c)
                    setHead(c[0])
                    if (zoom > 1) setScroll(c[0] - span / 4)
                  }}
                >
                  ✂ {clock(c[0], true)} – {clock(c[1], true)} <span>({clock(c[1] - c[0], true)})</span>
                </button>
                <button className="ink-sel-btn" onClick={() => restore(c)} title="Bring this part back">
                  Undo cut
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="trim-foot">
          <span>
            {clock(total)} → <strong>{clock(after)}</strong>
            {applied.length > 0 && <small> · {applied.length} cut{applied.length === 1 ? '' : 's'} already removed for good</small>}
          </span>
          {cuts.length > 0 && canCutForGood(doc, id) && (
            <button className="ink-sel-btn" onClick={removeForGood} disabled={busy} title="Makes the note smaller; the cut parts can't be brought back">
              Remove cut parts for good
            </button>
          )}
          <button className="ink-sel-btn primary" onClick={() => ref.current?.close()}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  )
}
