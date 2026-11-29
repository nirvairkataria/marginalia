import type * as Y from 'yjs'
import { attachInkInput, registerCanvasSurface } from '../ink/input'
import { InkSurface } from '../ink/surface'
import { getSettings, updateSettings } from '../lib/settings'

/**
 * Draw on a canvas block in a big popup. The popup is another view of the same
 * strokes (`ink:<id>` in the note's Yjs doc): everything drawn here appears in
 * the canvas in the note straight away, and undo, sync and sharing all work as
 * usual. The canvas keeps its shape; the popup just shows it as large as fits.
 *
 * The popup covers the note but not the ink toolbar, so pens, colours, eraser,
 * lasso and undo stay at hand.
 */

let openNow: (() => void) | null = null

export function openCanvasFullscreen(opts: { doc: Y.Doc; id: string; width: number; height: number; background: string }) {
  openNow?.()
  const { doc, id, width, height } = opts
  const host = document.querySelector<HTMLElement>('.workspace-main') ?? document.body

  const overlay = document.createElement('div')
  overlay.className = 'canvas-fullscreen'
  overlay.setAttribute('role', 'dialog')
  overlay.setAttribute('aria-label', 'Canvas, full screen')

  const frame = document.createElement('div')
  frame.className = 'canvas-fullscreen-frame'
  frame.dataset.background = opts.background

  const surfaceEl = document.createElement('div')
  surfaceEl.className = 'canvas-surface'
  surfaceEl.style.width = `${width}px`
  surfaceEl.style.height = `${height}px`
  const main = document.createElement('canvas')
  const live = document.createElement('canvas')
  main.className = 'ink-layer'
  live.className = 'ink-layer'
  surfaceEl.append(main, live)
  frame.append(surfaceEl)

  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'canvas-fullscreen-close'
  close.dataset.inkIgnore = ''
  close.title = 'Back to the note (Esc)'
  close.setAttribute('aria-label', 'Close full screen')
  close.innerHTML = '<svg viewBox="0 0 20 20"><path d="M8 3v5H3M12 3v5h5M12 17v-5h5M8 17v-5H3"/></svg><span>Done</span>'

  frame.append(close)
  overlay.append(frame)
  host.append(overlay)

  // As large as fits, keeping the canvas's proportions (CSS zoom, like the page itself).
  let zoom = 1
  const fit = () => {
    const pad = 32
    const top = 76 // room for the ink toolbar
    const aw = Math.max(100, overlay.clientWidth - pad * 2)
    const ah = Math.max(100, overlay.clientHeight - top - pad)
    zoom = Math.min(aw / width, ah / height, 6)
    surfaceEl.style.zoom = String(zoom)
    surface.requestRender()
  }

  const surface = new InkSurface({
    doc,
    id,
    origin: surfaceEl,
    zoom: () => zoom,
    main,
    live,
    size: () => ({ width, height }),
    lowLatency: false,
  })

  // Drawing is the point here: pick up the last pen if the text tool is selected.
  const s = getSettings()
  if (!s.activeToolId) updateSettings({ activeToolId: s.lastInkToolId ?? s.tools.find((t) => t.kind === 'pen')?.id ?? null })

  const unregister = registerCanvasSurface(surfaceEl, surface)
  const detach = attachInkInput(overlay, () => surface)
  const ro = new ResizeObserver(fit)
  ro.observe(overlay)
  fit()

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopImmediatePropagation()
    done()
  }
  window.addEventListener('keydown', onKey, true)

  const done = () => {
    if (openNow !== done) return
    openNow = null
    window.removeEventListener('keydown', onKey, true)
    ro.disconnect()
    detach()
    unregister()
    surface.destroy()
    overlay.remove()
  }
  close.addEventListener('click', done)
  openNow = done
  return done
}

/** Close the fullscreen canvas, if one is open (e.g. when switching notes). */
export function closeCanvasFullscreen() {
  openNow?.()
}
