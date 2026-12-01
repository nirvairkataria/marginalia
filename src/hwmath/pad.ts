import { penSignal } from '../ink/input'
import { getSettings, type PenButtonAction } from '../lib/settings'
import { checkModel, downloadModel, engine, getModelState, offersAlternatives, onEngineChange, recognize, warmUp, type ModelState } from './recognizer'
import type { Stroke } from './render'

/**
 * Handwriting pad inside the equation editor: write maths with the pen (or a
 * mouse; fingers are ignored so a resting hand doesn't draw) and it's turned
 * into LaTeX as you write.
 *
 * - After each stroke: a quick guess (the single most likely reading).
 * - When writing pauses (desktop app): the final reading, with up to two
 *   alternatives, ranked. The first is what Insert / the live equation uses;
 *   clicking another uses that one instead.
 * - With an empty equation, the result fills the equation as you write.
 * - With an existing equation, the result is offered: Insert (at the cursor) or Replace.
 * Strokes stay in the pad until it's cleared or closed; they're never saved in the note.
 */

export interface InkPadOptions {
  /** Live mode: called with each new recognition (empty equation). */
  onLive?: (latex: string) => void
  /** Offer mode: insert the result at the cursor / replace the equation. */
  onInsert?: (latex: string) => void
  onReplace?: (latex: string) => void
  /** Render a LaTeX preview into an element. */
  preview: (el: HTMLElement, latex: string) => void
  onClose: () => void
}

/** Quick guess this long after a stroke ends (the CPU browser engine is slower: wait for a pause). */
const quickAfterMs = () => (offersAlternatives() ? 80 : 450)
/** Final reading with alternatives when the pen has been up this long. */
const FINAL_AFTER_MS = 700

export function createInkPad(opts: InkPadOptions): { el: HTMLElement; clear: () => void; destroy: () => void } {
  const live = !!opts.onLive
  const el = document.createElement('div')
  el.className = 'ink-pad'
  el.dataset.inkIgnore = '' // the page's ink tools leave this alone
  el.tabIndex = -1 // clicks keep the focus inside the equation editor

  const area = document.createElement('div')
  area.className = 'ink-pad-area'
  const canvas = document.createElement('canvas')
  canvas.className = 'ink-pad-canvas'
  const placeholder = document.createElement('div')
  placeholder.className = 'ink-pad-placeholder'
  placeholder.textContent = 'Write maths here'
  area.append(canvas, placeholder)

  const bar = document.createElement('div')
  bar.className = 'ink-pad-bar'
  const status = document.createElement('div')
  status.className = 'ink-pad-status'
  const result = document.createElement('div')
  result.className = 'ink-pad-result'
  const btn = (label: string, title: string, fn: () => void, cls = '') => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `ink-pad-btn ${cls}`.trim()
    b.textContent = label
    b.title = title
    b.addEventListener('mousedown', (e) => e.preventDefault())
    b.addEventListener('click', fn)
    return b
  }
  const undoBtn = btn('↶ Undo', 'Remove the last stroke (the pen’s eraser also erases strokes)', () => {
    strokes.pop()
    redraw()
    schedule()
  })
  const clearBtn = btn('Clear', 'Remove all strokes', () => {
    strokes = []
    shrink()
    redraw()
    schedule()
  })
  const insertBtn = btn('Insert', 'Insert the first reading at the cursor in the equation', () => readings[0] && opts.onInsert?.(readings[0]), 'primary')
  const replaceBtn = btn('Replace', 'Replace the whole equation with the first reading', () => readings[0] && opts.onReplace?.(readings[0]))
  const closeBtn = btn('Done', 'Close the writing pad', () => opts.onClose())
  if (live) {
    insertBtn.hidden = true
    replaceBtn.hidden = true
  }
  bar.append(undoBtn, clearBtn, insertBtn, replaceBtn, closeBtn)
  el.append(area, status, result, bar)

  // --- drawing ---------------------------------------------------------------
  let strokes: Stroke[] = []
  let current: Stroke | null = null
  /** Readings of the current strokes, best first */
  let readings: string[] = []
  /** Live mode: which reading is in the equation */
  let chosen = 0
  const ctx = canvas.getContext('2d')!
  const resize = () => {
    const r = area.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.round(r.width * dpr))
    canvas.height = Math.max(1, Math.round(r.height * dpr))
    redraw()
  }
  const redraw = () => {
    const dpr = window.devicePixelRatio || 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.strokeStyle = getComputedStyle(el).color
    ctx.lineWidth = 2.6
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const s of current ? [...strokes, current] : strokes) {
      ctx.beginPath()
      s.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
      if (s.length === 1) ctx.lineTo(s[0].x + 0.1, s[0].y + 0.1)
      ctx.stroke()
    }
    placeholder.hidden = strokes.length > 0 || !!current
    undoBtn.disabled = !strokes.length
    clearBtn.disabled = !strokes.length
  }
  /*
   * Room to write more: when the writing gets near the bottom (e.g. the
   * denominator of a fraction), the pad grows downwards. Clear shrinks it back.
   */
  const GROW_MARGIN = 56
  const GROW_STEP = 110
  const MAX_HEIGHT = 720
  let baseHeight = 0
  const grow = () => {
    const h = area.getBoundingClientRect().height
    if (!baseHeight) baseHeight = h
    const pts = current ? [...strokes.flat(), ...current] : strokes.flat()
    if (!pts.length) return
    // Point positions are in the canvas's own CSS pixels (the page may be zoomed).
    const scale = canvas.height / (window.devicePixelRatio || 1) / h || 1
    const lowest = Math.max(...pts.map((q) => q.y)) / scale
    if (lowest > h - GROW_MARGIN && h < MAX_HEIGHT) area.style.height = `${Math.min(MAX_HEIGHT, h + GROW_STEP)}px`
  }
  const shrink = () => {
    area.style.height = ''
    baseHeight = 0
  }

  const ro = new ResizeObserver(resize)
  ro.observe(area)

  const pos = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect()
    // The page may be zoomed (CSS zoom): measure in the canvas's own pixels.
    const sx = canvas.width / (window.devicePixelRatio || 1) / r.width
    const sy = canvas.height / (window.devicePixelRatio || 1) / r.height
    return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy }
  }
  /** What a pen button does here: the same as on the page (Settings → Pen & touch); only "Eraser" matters. */
  const buttonAction = (e: PointerEvent): PenButtonAction | null => {
    const sig = penSignal(e)
    const s = getSettings()
    if (sig === 'eraser') return s.penEraser ?? 'eraser'
    if (sig === 'side') return s.penButton1
    if (sig === 'extra') return s.penButton2
    return null
  }
  const ERASE_RADIUS = 10
  const eraseAt = (p: { x: number; y: number }) => {
    const before = strokes.length
    strokes = strokes.filter((s) => !s.some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= ERASE_RADIUS))
    if (strokes.length !== before) redraw()
    return strokes.length !== before
  }

  let pointer: number | null = null
  let destroyed = false
  let erasing = false
  let erased = false
  canvas.addEventListener('pointerdown', (e) => {
    // Fingers don't write here: a hand resting on the screen would scribble over the pen's writing.
    if (e.pointerType === 'touch') {
      e.preventDefault()
      return
    }
    if (pointer !== null || (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 5)) return
    e.preventDefault()
    e.stopPropagation()
    pointer = e.pointerId
    try {
      canvas.setPointerCapture(e.pointerId)
    } catch {
      /* e.g. a pointer the browser no longer tracks */
    }
    window.clearTimeout(quickTimer)
    window.clearTimeout(finalTimer)
    erasing = buttonAction(e) === 'eraser'
    erased = false
    if (erasing) {
      erased = eraseAt(pos(e))
      return
    }
    current = [pos(e)]
    redraw()
  })
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return
    const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e]
    for (const ev of evs.length ? evs : [e]) {
      if (erasing) erased = eraseAt(pos(ev)) || erased
      else current?.push(pos(ev))
    }
    if (!erasing) {
      grow()
      redraw()
    }
  })
  const end = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return
    pointer = null
    if (erasing) {
      erasing = false
      if (erased) schedule()
      return
    }
    if (!current) return
    strokes.push(current)
    current = null
    redraw()
    schedule()
  }
  canvas.addEventListener('pointerup', end)
  canvas.addEventListener('pointercancel', end)
  canvas.addEventListener('contextmenu', (e) => e.preventDefault())

  // --- recognition -------------------------------------------------------------
  // One reading at a time: a guess whose strokes have changed since is dropped, and the
  // newest strokes are read next. `version` counts changes to the strokes.
  let version = 0
  let shown = -1 // version the readings are for
  let shownFinal = false
  let wantFinal = false
  let busy = false
  let quickTimer = 0
  let finalTimer = 0
  const schedule = () => {
    version++
    window.clearTimeout(quickTimer)
    window.clearTimeout(finalTimer)
    wantFinal = false
    if (!strokes.length) {
      shown = version
      setReadings([], true)
      status.textContent = ''
      return
    }
    quickTimer = window.setTimeout(pump, quickAfterMs())
    if (offersAlternatives()) finalTimer = window.setTimeout(() => ((wantFinal = true), pump()), FINAL_AFTER_MS)
  }
  const pump = () => {
    if (busy || getModelState().status !== 'ready' || !strokes.length || pointer !== null) return
    if (wantFinal && !(shown === version && shownFinal)) void run('best')
    else if (shown !== version) void run('quick')
  }
  const run = async (mode: 'quick' | 'best') => {
    busy = true
    const v = version
    const offStage = onEngineChange(() => {
      if (busy && engine.stage) status.textContent = engine.stage
    })
    if (!offersAlternatives() || shown === -1 || engine.stage) status.textContent = engine.stage || 'Reading…'
    try {
      const r = await recognize(strokes.map((s) => s.slice()), mode)
      if (v === version && !destroyed) {
        shown = v
        shownFinal = r.final
        if (mode === 'best') wantFinal = false
        status.textContent = ''
        setReadings(r.latex, r.final)
      }
    } catch (err) {
      if (v === version && !destroyed) {
        wantFinal = false
        shown = v
        status.textContent = `Couldn’t read the writing: ${err instanceof Error ? err.message : err}. Try another stroke, or tell the developer this message.`
      }
    } finally {
      offStage()
      busy = false
      if (!destroyed) pump()
    }
  }
  const setReadings = (list: string[], final: boolean) => {
    const prev = readings[chosen] ?? ''
    readings = list
    chosen = 0
    if (live && (readings[0] ?? '') !== prev) opts.onLive!(readings[0] ?? '')
    showResult(final)
  }
  /** Pick a reading: offer mode inserts it; live mode puts it in the equation. */
  const pick = (i: number) => {
    const latex = readings[i]
    if (!latex) return
    if (live) {
      chosen = i
      opts.onLive!(latex)
      showResult(true)
    } else opts.onInsert?.(latex)
  }
  const showResult = (final = shownFinal) => {
    result.replaceChildren()
    insertBtn.disabled = replaceBtn.disabled = !readings.length
    // Live mode with one reading: the equation itself shows it.
    if (live && readings.length < 2) return
    readings.forEach((latex, i) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ink-pad-choice'
      b.classList.toggle('first', i === (live ? chosen : 0))
      b.title = live ? (i === chosen ? 'In the equation' : 'Use this reading instead') : i === 0 ? 'Insert this (same as Insert)' : 'Insert this reading instead'
      const n = document.createElement('span')
      n.className = 'ink-pad-choice-n'
      n.textContent = String(i + 1)
      const body = document.createElement('span')
      body.className = 'ink-pad-choice-tex'
      opts.preview(body, latex)
      b.append(n, body)
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', () => pick(i))
      result.append(b)
    })
    if (offersAlternatives() && !final && readings.length) {
      const more = document.createElement('span')
      more.className = 'ink-pad-more'
      more.textContent = 'Guessing…'
      result.append(more)
    }
  }

  // --- model state -------------------------------------------------------------
  const mb = (n: number) => `${Math.round(n / 1e6)} MB`
  const renderModel = (s: ModelState) => {
    if (s.status === 'ready') {
      status.replaceChildren()
      if (s.upgrade) {
        const msg = document.createElement('span')
        msg.textContent = 'A faster version for this device’s graphics chip is available, with alternative readings. '
        status.append(msg, btn(`Download (${mb(s.upgrade)})`, 'Download the faster handwriting model', () => void downloadModel().catch(() => {})))
      }
      area.classList.remove('disabled')
      warmUp()
      if (strokes.length) schedule()
      return
    }
    area.classList.toggle('disabled', s.status !== 'unknown')
    status.replaceChildren()
    if (s.status === 'missing' || s.status === 'error') {
      const msg = document.createElement('span')
      msg.textContent =
        s.status === 'error'
          ? `Download failed: ${s.error} `
          : `Handwriting recognition runs on this device. It needs a one-time download of ${mb(s.bytes)}, then works offline. `
      const dl = btn(s.status === 'error' ? 'Try again' : `Download (${mb(s.status === 'missing' ? s.bytes : 0)})`, 'Download the handwriting recognition model', () => {
        void downloadModel().catch(() => {})
      }, 'primary')
      status.append(msg, dl)
    } else if (s.status === 'downloading') {
      const meter = document.createElement('progress')
      meter.max = s.total
      meter.value = s.loaded
      const t = document.createElement('span')
      t.textContent = ` Downloading handwriting recognition… ${mb(s.loaded)} of ${mb(s.total)}`
      status.append(meter, t)
    }
  }
  let lastStatus = ''
  const poll = window.setInterval(() => {
    const s = getModelState()
    const key = JSON.stringify(s)
    if (key !== lastStatus) {
      lastStatus = key
      renderModel(s)
    }
  }, 200)
  void checkModel()

  requestAnimationFrame(resize)
  return {
    el,
    clear: () => {
      strokes = []
      shrink()
      redraw()
      version++
      shown = version
      readings = []
      chosen = 0
      showResult(true)
    },
    destroy: () => {
      destroyed = true
      window.clearInterval(poll)
      window.clearTimeout(quickTimer)
      window.clearTimeout(finalTimer)
      version++
      ro.disconnect()
      el.remove()
    },
  }
}
