import type { Stroke } from './types'
import { selectionSurface, setLassoTapHandler, type InkSurface } from './surface'

/**
 * Cut, copy and paste for lassoed ink.
 *
 *  - Ctrl+C / Ctrl+X / Ctrl+V, or Cut / Copy in the selection menu.
 *  - The strokes go on the system clipboard in a Marginalia-only format, so
 *    they paste into any note (and copying something else replaces them).
 *  - Paste puts them where the pointer last was: on a canvas, into the canvas;
 *    otherwise on the page. Without a keyboard (tablet): tap with the lasso
 *    where they should go, then Paste.
 */

const MIME = 'application/x-marginalia-ink'

interface Clip {
  strokes: Stroke[]
  /** Bounding box of the strokes, in the coordinates they were copied in */
  minX: number
  minY: number
}

/** The last ink copied in this window (for tap-to-paste, which can't read the system clipboard). */
let clip: Clip | null = null
/** Copy/cut requested by the selection menu (goes through the browser's copy so it reaches the system clipboard). */
let pending: 'copy' | 'cut' | null = null

function makeClip(strokes: Stroke[]): Clip | null {
  if (!strokes.length) return null
  let minX = Infinity
  let minY = Infinity
  for (const s of strokes)
    for (let i = 0; i < s.pts.length; i += 3) {
      minX = Math.min(minX, s.pts[i])
      minY = Math.min(minY, s.pts[i + 1])
    }
  return { strokes, minX, minY }
}

function parse(text: string): Clip | null {
  try {
    const data = JSON.parse(text) as { strokes?: Stroke[] }
    const strokes = (data.strokes ?? []).filter((s) => s && typeof s.id === 'string' && Array.isArray(s.pts) && s.pts.length >= 3)
    return makeClip(strokes)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Where the pointer last was (paste target)

let lastPointer: { x: number; y: number } | null = null
window.addEventListener('pointermove', (e) => (lastPointer = { x: e.clientX, y: e.clientY }), { capture: true, passive: true })
window.addEventListener('pointerdown', (e) => (lastPointer = { x: e.clientX, y: e.clientY }), { capture: true, passive: true })

/** The surface at a screen point (canvas first, else the page); set by the input layer. */
let surfaceAt: ((clientX: number, clientY: number) => InkSurface | null) | null = null
export function setPasteSurfaceResolver(fn: (clientX: number, clientY: number) => InkSurface | null) {
  surfaceAt = fn
}

/** Paste a clip onto a surface: its top-left at a screen point, or just below/right of where it was copied. */
function pasteClip(c: Clip, surface: InkSurface, at: { x: number; y: number } | null) {
  let dx = 16
  let dy = 16
  if (at && surface.contains(at.x, at.y)) {
    const r = surface.clientRect()
    const z = surface.zoom()
    dx = (at.x - r.left) / z - c.minX
    dy = (at.y - r.top) / z - c.minY
  }
  surface.insertStrokes(c.strokes, (x, y) => [x + dx, y + dy])
  clip = c
}

// ---------------------------------------------------------------------------
// Copy / cut / paste events

const typingIn = (el: Element | null) => !!el?.closest('input, textarea, math-field, .cm-editor')

document.addEventListener(
  'copy',
  (e) => onCopy(e, 'copy'),
  true,
)
document.addEventListener(
  'cut',
  (e) => onCopy(e, 'cut'),
  true,
)

function onCopy(e: ClipboardEvent, kind: 'copy' | 'cut') {
  const sel = selectionSurface()
  const asked = pending
  pending = null
  if (!sel) return
  // Ctrl+C in a text box copies its text, not the ink.
  if (!asked && typingIn(document.activeElement)) return
  const c = makeClip(sel.exportSelection())
  if (!c) return
  e.preventDefault()
  e.stopImmediatePropagation()
  e.clipboardData?.setData(MIME, JSON.stringify({ strokes: c.strokes }))
  e.clipboardData?.setData('text/plain', '')
  clip = c
  if ((asked ?? kind) === 'cut') sel.deleteSelected()
}

document.addEventListener(
  'paste',
  (e) => {
    const text = e.clipboardData?.getData(MIME)
    if (!text || typingIn(document.activeElement)) return
    const c = parse(text)
    if (!c) return
    const surface = lastPointer ? surfaceAt?.(lastPointer.x, lastPointer.y) : surfaceAt?.(innerWidth / 2, innerHeight / 2)
    if (!surface) return
    e.preventDefault()
    e.stopImmediatePropagation()
    pasteClip(c, surface, lastPointer)
  },
  true,
)

/** Selection menu: Copy / Cut (through the browser, so it also reaches the system clipboard). */
export function copyInkSelection(kind: 'copy' | 'cut') {
  const sel = selectionSurface()
  if (!sel) return
  pending = kind
  let ok = false
  try {
    ok = document.execCommand(kind)
  } catch {
    ok = false
  }
  if (!ok || pending) {
    // The browser didn't run the copy (no permission): keep it in this window only.
    pending = null
    clip = makeClip(sel.exportSelection())
    if (kind === 'cut' && clip) sel.deleteSelected()
  }
}

export const hasCopiedInk = () => !!clip

// ---------------------------------------------------------------------------
// Tap-to-paste (pen or finger, no keyboard needed)

let popup: HTMLElement | null = null
const closePopup = () => {
  popup?.remove()
  popup = null
}

setLassoTapHandler((surface, x, y) => {
  closePopup()
  if (!clip) return
  const c = clip
  const el = document.createElement('div')
  el.className = 'ink-paste-pop'
  el.dataset.inkIgnore = ''
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = `Paste ${c.strokes.length} stroke${c.strokes.length === 1 ? '' : 's'}`
  b.addEventListener('pointerdown', (e) => e.stopPropagation())
  b.addEventListener('click', () => {
    pasteClip(c, surface, { x, y })
    closePopup()
  })
  el.append(b)
  el.style.left = `${Math.min(x, innerWidth - 180)}px`
  el.style.top = `${Math.max(8, y - 48)}px`
  document.body.append(el)
  popup = el
  const away = (e: PointerEvent) => {
    if (el.contains(e.target as Node)) return
    closePopup()
    window.removeEventListener('pointerdown', away, true)
  }
  // Next tick: the tap that opened it is still finishing.
  window.setTimeout(() => window.addEventListener('pointerdown', away, true), 0)
  window.setTimeout(() => popup === el && closePopup(), 6000)
})
