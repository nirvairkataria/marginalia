import { getAudioState, playFrom } from '../audio/recordings'
import { isAndroidApp, isDesktop } from '../lib/library/backends'
import { activeTool, getSettings, updateSettings, type PenButtonAction } from '../lib/settings'
import { setPasteSurfaceResolver } from './clipboard'
import { clearAllSelections, deleteSelection, duplicateSelection, selectionSurface, setDropTargetResolver, type InkSurface } from './surface'
import type { ToolPreset } from './types'
import { redo, undo } from './undo'

/**
 * Routes pointer input on the page to the right ink surface.
 *
 * - With an ink tool selected, pen and mouse draw; fingers scroll (unless
 *   "fingers draw" is on). Touch is ignored right after pen activity (palm
 *   rejection).
 * - With the text tool selected, the pen writes text by default (Windows
 *   handwriting-to-text, and it selects text like a mouse), or draws if
 *   "Pen with the text tool: Draws" is chosen. The mouse edits text as usual.
 *   Whenever the pen inks, the page's touch-action excludes "handwriting" so
 *   the OS doesn't turn strokes into text.
 * - The pen's eraser end always erases. Side (barrel) buttons switch tool while
 *   held: by default the main button erases and the second one lassos.
 * - Pen tip inside a lasso selection drags it, whatever tool is active.
 * - Canvas blocks register themselves; strokes starting on one go there,
 *   everything else goes to the page overlay.
 */

const canvasSurfaces = new Map<HTMLElement, InkSurface>()

export function registerCanvasSurface(el: HTMLElement, surface: InkSurface) {
  canvasSurfaces.set(el, surface)
  return () => canvasSurfaces.delete(el)
}

function canvasAt(x: number, y: number): { el: HTMLElement; surface: InkSurface } | null {
  // Newest first: a fullscreen canvas lies on top of the canvas block it edits.
  for (const [el, surface] of [...canvasSurfaces].reverse()) {
    if (!el.isConnected) continue
    const r = el.getBoundingClientRect()
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { el, surface }
  }
  return null
}
const canvasSurfaceAt = (x: number, y: number): InkSurface | null => canvasAt(x, y)?.surface ?? null

/** Page surfaces with input attached, newest last (a fullscreen canvas is on top while open). */
const pageSurfaces: (() => InkSurface | null)[] = []
const pageOf = new Map<() => InkSurface | null, HTMLElement>()

/** Every ink surface on a page: its own ink and its canvas blocks' (publishing). */
export function inkSurfacesIn(page: HTMLElement): InkSurface[] {
  const own = pageSurfaces.filter((get) => pageOf.get(get) === page).map((get) => get())
  const canvases = [...canvasSurfaces].filter(([el]) => el.isConnected && page.contains(el)).map(([, s]) => s)
  return [...own, ...canvases].filter((s): s is InkSurface => !!s)
}

// Lassoed ink dragged onto a canvas drops into it; pasted ink goes to the canvas (or page) under the pointer.
setDropTargetResolver(canvasAt)
setPasteSurfaceResolver((x, y) => canvasSurfaceAt(x, y) ?? pageSurfaces.at(-1)?.() ?? null)

const DEFAULT_ERASER: ToolPreset = {
  id: 'builtin-eraser',
  kind: 'eraser',
  name: 'Eraser',
  color: '#000000',
  width: 16,
  opacity: 1,
  penType: 'ballpoint',
  pressure: false,
  eraserMode: 'stroke',
}

const DEFAULT_LASSO: ToolPreset = { ...DEFAULT_ERASER, id: 'builtin-lasso', kind: 'lasso', name: 'Lasso' }
const DEFAULT_HIGHLIGHTER: ToolPreset = { ...DEFAULT_ERASER, id: 'builtin-highlighter', kind: 'highlighter', name: 'Highlighter', color: '#ffd400', width: 18, opacity: 0.4, penType: 'marker' }

function isEraserEnd(e: PointerEvent) {
  return e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) !== 0)
}

/**
 * Which side button is held: 1 = main barrel button (reported as the right
 * button), 2 = second barrel button (reported as the middle button by pen
 * drivers that pass it through), 0 = none.
 */
function sideButton(e: PointerEvent): 0 | 1 | 2 {
  if (e.pointerType !== 'pen') return 0
  if (e.button === 2 || (e.buttons & 2) !== 0) return 1
  if (e.button === 1 || (e.buttons & 4) !== 0) return 2
  return 0
}

function presetFor(action: PenButtonAction): ToolPreset | null {
  const tools = getSettings().tools
  if (action === 'eraser') return tools.find((t) => t.kind === 'eraser') ?? DEFAULT_ERASER
  if (action === 'lasso') return tools.find((t) => t.kind === 'lasso') ?? DEFAULT_LASSO
  if (action === 'highlighter') return tools.find((t) => t.kind === 'highlighter') ?? DEFAULT_HIGHLIGHTER
  return null
}

/** Tool chosen by the pen hardware itself (eraser end, side buttons), if any. */
/** Which part of the pen Windows reports (for the pen test in Settings). */
export type PenSignal = 'tip' | 'side' | 'extra' | 'eraser'
export function penSignal(e: PointerEvent): PenSignal | null {
  if (e.pointerType !== 'pen') return null
  if (isEraserEnd(e)) return 'eraser'
  // Hovering with the left button down = a pen button held in the air (Chrome on Android).
  if (e.type === 'pointermove' && (e.buttons & 1) !== 0 && e.pressure === 0) return 'side'
  const b = sideButton(e)
  return b === 1 ? 'side' : b === 2 ? 'extra' : 'tip'
}

/*
 * Chrome on Android keeps the S Pen's button to itself while the pen touches the
 * screen (a stroke made with it held never reaches the page), but shows it while
 * the pen hovers (as the left button, with no contact). So, in the air:
 *  - click the button: the button's tool (Settings → Side button; the eraser by
 *    default) stays on; click again to go back to the tool you had;
 *  - hold it: that tool while it's held (for strokes the system lets through).
 */
let airHeld = false
let airSince = 0
/** Tool to go back to when a hold ends (undefined: not switched by a hold). */
let beforeAir: string | null | undefined
/** Set while the button's tool is on from a click: the tool to go back to. */
let sticky: { back: string | null; tool: string } | null = null
const penContact = new Set<number>()
let airWired = false
const CLICK_MS = 600

function buttonTool(): ToolPreset | null {
  const s = getSettings()
  const kind = s.penButton1 === 'none' ? null : s.penButton1
  return kind ? (s.tools.find((t) => t.kind === kind) ?? null) : null
}

function airPress() {
  airSince = performance.now()
  const s = getSettings()
  // Picked another tool since the click: forget it.
  if (sticky && s.activeToolId !== sticky.tool) sticky = null
  if (sticky) return // a click will switch back on release
  const tool = buttonTool()
  if (!tool || s.activeToolId === tool.id) return
  beforeAir = s.activeToolId
  updateSettings({ activeToolId: tool.id })
}

function airRelease() {
  const click = performance.now() - airSince < CLICK_MS
  if (sticky) {
    if (click) {
      const back = sticky.back
      sticky = null
      updateSettings({ activeToolId: back })
    }
    return
  }
  if (beforeAir === undefined) return
  const back = beforeAir
  beforeAir = undefined
  const tool = buttonTool()
  if (click && tool) sticky = { back, tool: tool.id }
  else updateSettings({ activeToolId: back })
}

function wireAirButton() {
  if (airWired) return
  airWired = true
  // The Android app sees the S Pen's button properly (strokes made with it held arrive as the eraser).
  if (isAndroidApp()) return
  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'pen' || penContact.has(e.pointerId)) return
      const held = (e.buttons & 1) !== 0 && e.pressure === 0
      if (held && !airHeld) {
        airHeld = true
        airPress()
      } else if (!held && airHeld) {
        airHeld = false
        airRelease()
      }
    },
    true,
  )
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'pen') penContact.add(e.pointerId)
    },
    true,
  )
  const lift = (e: PointerEvent) => penContact.delete(e.pointerId)
  window.addEventListener('pointerup', lift, true)
  window.addEventListener('pointercancel', lift, true)
}

function hardwareTool(e: PointerEvent): ToolPreset | 'passthrough' | null {
  if (isEraserEnd(e)) {
    // Settings → Eraser button: what the pen's eraser signal does ("Off" = like the tip).
    const action = getSettings().penEraser ?? 'eraser'
    return action === 'none' ? null : presetFor(action)
  }
  // Held in the air just before touching (S Pen in Chrome on Android): like the side button.
  const b = sideButton(e) || (e.pointerType === 'pen' && e.type === 'pointerdown' && airHeld ? 1 : 0)
  if (!b) return null
  const s = getSettings()
  const action = b === 1 ? s.penButton1 : s.penButton2
  return presetFor(action) ?? 'passthrough'
}

function toolFor(e: PointerEvent): ToolPreset | null {
  const s = getSettings()
  const hw = hardwareTool(e)
  if (hw === 'passthrough') return null
  if (hw) return hw
  const tool = activeTool(s)
  if (tool) return tool
  if (e.pointerType === 'pen' && s.penInTextMode === 'ink') {
    return s.tools.find((t) => t.id === s.lastInkToolId) ?? s.tools.find((t) => t.kind === 'pen') ?? null
  }
  return null
}

export function attachInkInput(page: HTMLElement, pageSurface: () => InkSurface | null): () => void {
  wireAirButton()
  pageSurfaces.push(pageSurface)
  pageOf.set(pageSurface, page)
  let active: { id: number; surface: InkSurface; hardware: boolean; pen: boolean } | null = null
  let lastPen = 0
  let suppressClick = false
  let penNearTimer = 0
  let lastSideButton = 0

  const penNear = (e: PointerEvent) => {
    // Only while the pen is about to ink: with the text tool (and "pen writes text"),
    // leave touch-action alone so Windows handwriting-to-text still works.
    if (!toolFor(e)) return
    lastPen = performance.now()
    /*
     * Windows app: touch-action stops the pen panning the page (and Windows
     * handwriting). Not on tablets: there it would also stop the next finger
     * drag from scrolling for as long as the pen hovers nearby; the pen's own
     * touch is kept from scrolling in onTouchStart instead.
     */
    if (!isDesktop()) return
    page.classList.add('pen-near')
    window.clearTimeout(penNearTimer)
    penNearTimer = window.setTimeout(() => page.classList.remove('pen-near'), 1200)
  }

  /*
   * A side button or the eraser end held while the pen hovers: make the text
   * ignore the pen before it lands. Otherwise, with the text tool selected,
   * Windows' pen handwriting can take the stroke over typed text and the
   * button's tool (lasso, eraser…) never sees it.
   */
  const hardwareHover = (e: PointerEvent) => {
    if (e.pointerType !== 'pen') return
    // The S Pen's button held in the air (Chrome on Android) counts too: switching the page's
    // scrolling and text selection off before the pen lands is what stops Chrome taking the
    // stroke for its own text selection (as in the pen test box, where the button works).
    const air = (e.buttons & 1) !== 0 && e.pressure === 0 && !penContact.has(e.pointerId) && getSettings().penButton1 !== 'none'
    const held = sideButton(e) !== 0 || air || (isEraserEnd(e) && (getSettings().penEraser ?? 'eraser') !== 'none')
    if (held) page.classList.add('pen-hw')
    else if (!active) page.classList.remove('pen-hw')
  }

  /*
   * Finger taps: two fingers tapped together undo, three redo (Settings →
   * Gestures). A tap is short and doesn't move, so it never clashes with
   * scrolling or pinching (those move, and the browser cancels the touches).
   */
  const touches = new Map<number, { x: number; y: number }>()
  let tap = { start: 0, max: 0, moved: false }
  const touchDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return
    if (!touches.size) tap = { start: performance.now(), max: 0, moved: false }
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    tap.max = Math.max(tap.max, touches.size)
  }
  const touchMove = (e: PointerEvent) => {
    const t = touches.get(e.pointerId)
    if (t && Math.hypot(e.clientX - t.x, e.clientY - t.y) > 12) tap.moved = true
  }
  const touchUp = (e: PointerEvent) => {
    if (!touches.delete(e.pointerId) || touches.size) return
    if (e.type === 'pointercancel') tap.moved = true
    const quick = performance.now() - tap.start < 350
    if (!quick || tap.moved || tap.max < 2 || !(getSettings().gestures?.touchUndo ?? true)) return
    if (tap.max === 2) undo()
    else if (tap.max === 3) redo()
  }

  const onDown = (e: PointerEvent) => {
    touchDown(e)
    hardwareHover(e)
    if (e.pointerType === 'pen') penNear(e)
    if ((e.target as HTMLElement).closest('[data-ink-ignore]')) return
    // "Tap ink to hear": a tap on ink written during a recording plays it from there.
    if (getAudioState().tapToHear && !hardwareTool(e)) {
      const surface = canvasSurfaceAt(e.clientX, e.clientY) ?? pageSurface()
      const hit = surface?.recordingAt(e)
      if (surface && hit) {
        e.preventDefault()
        e.stopPropagation()
        suppressClick = true
        void playFrom(surface.doc(), hit.id, hit.t)
        return
      }
    }
    const s = getSettings()
    if (e.pointerType === 'touch') {
      if (!s.touchDraws || !activeTool(s)) return
      if (performance.now() - lastPen < 600) {
        e.preventDefault() // palm resting while writing
        return
      }
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (sideButton(e) || isEraserEnd(e)) lastSideButton = performance.now()
    let tool = toolFor(e)
    // Pen tip on a lasso selection drags it even with the text tool selected
    // (e.g. after lassoing with the side button while the pen writes text).
    if (!tool && e.pointerType === 'pen' && hardwareTool(e) === null && selectionSurface()?.hitsSelection(e)) tool = presetFor('lasso')
    if (!tool) return
    if (active) return
    const hardware = hardwareTool(e) !== null
    // Graphs: with the text tool selected, the pen pans/drags the graph instead of inking.
    if (!activeTool(s) && !hardware && (e.target as HTMLElement).closest('[data-ink-passive]')) return
    // Pen tip on a lasso selection drags it (e.g. after lassoing with the side button).
    const sel = selectionSurface()
    if (sel && !hardware && (tool.kind === 'pen' || tool.kind === 'highlighter') && sel.hitsSelection(e)) tool = presetFor('lasso')!
    e.preventDefault()
    e.stopPropagation()
    const surface = canvasSurfaceAt(e.clientX, e.clientY) ?? pageSurface()
    if (!surface) return
    try {
      page.setPointerCapture(e.pointerId)
    } catch {
      /* synthetic or already-released pointer */
    }
    active = { id: e.pointerId, surface, hardware, pen: e.pointerType === 'pen' }
    suppressClick = true
    surface.begin(e, tool)
  }

  const onMove = (e: PointerEvent) => {
    touchMove(e)
    hardwareHover(e)
    if (e.pointerType === 'pen') penNear(e)
    if (active && e.pointerId === active.id) {
      e.preventDefault()
      /*
       * Some pens only report their button once the tip is down and moving (e.g. the
       * S Pen's button in Chrome on Android arrives as the eraser signal mid-stroke,
       * and on some tablets the button is pressed just after touching). Switch the
       * stroke to that button's tool from here on.
       */
      if (active.pen && !active.hardware) {
        const hw = hardwareTool(e)
        if (hw && hw !== 'passthrough') {
          if (sideButton(e) || isEraserEnd(e)) lastSideButton = performance.now()
          active.surface.cancel()
          active.surface.begin(e, hw)
          active.hardware = true
          return
        }
      }
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : []
      active.surface.move(events.length ? events : [e])
      return
    }
    if (!active && e.pointerType === 'pen' && (e.buttons & 1) === 0) {
      const surface = canvasSurfaceAt(e.clientX, e.clientY) ?? pageSurface()
      surface?.hover(e, toolFor(e))
    }
  }

  const onUp = (e: PointerEvent) => {
    touchUp(e)
    if (e.pointerType === 'pen' && !(sideButton(e) || isEraserEnd(e))) page.classList.remove('pen-hw')
    if (!active || e.pointerId !== active.id) return
    e.preventDefault()
    active.surface.end()
    active = null
    try {
      if (page.hasPointerCapture(e.pointerId)) page.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  }

  const onCancel = (e: PointerEvent) => {
    touchUp(e)
    if (!active || e.pointerId !== active.id) return
    active.surface.cancel()
    active = null
  }

  const onLeave = (e: PointerEvent) => {
    if (e.pointerType === 'pen' && !active) pageSurface()?.clearHover()
  }

  const onClick = (e: MouseEvent) => {
    if (!suppressClick) return
    suppressClick = false
    e.preventDefault()
    e.stopPropagation()
  }
  const onMouseDown = () => {
    suppressClick = false
  }
  /*
   * Tablets (Chrome on Android, Safari on iPad): the pen's contact also arrives as a
   * touch, which would scroll the page. Cancel just that touch while the pen is
   * inking; fingers keep scrolling as normal.
   */
  const onTouchStart = (e: TouchEvent) => {
    const s = getSettings()
    const stylus = [...e.changedTouches].some((t) => (t as Touch & { touchType?: string }).touchType === 'stylus')
    if (active?.pen || (stylus && !(e.target as HTMLElement).closest?.('[data-ink-ignore]') && (activeTool(s) || s.penInTextMode === 'ink'))) {
      if (e.cancelable) e.preventDefault()
    }
  }

  // Windows turns a side-button press into a right-click (Android: a long press); don't show a menu when we used it.
  const onContextMenu = (e: MouseEvent) => {
    if (active?.pen || performance.now() - lastSideButton < 1500) e.preventDefault()
  }
  // Android starts selecting text when the pen's button is held: not while the pen is inking.
  const onSelectStart = (e: Event) => {
    if (active?.pen) e.preventDefault()
  }

  page.addEventListener('pointerdown', onDown, true)
  page.addEventListener('pointermove', onMove, true)
  page.addEventListener('pointerup', onUp, true)
  page.addEventListener('pointercancel', onCancel, true)
  page.addEventListener('pointerleave', onLeave)
  page.addEventListener('click', onClick, true)
  page.addEventListener('mousedown', onMouseDown, true)
  page.addEventListener('contextmenu', onContextMenu, true)
  page.addEventListener('touchstart', onTouchStart, { capture: true, passive: false })
  document.addEventListener('selectstart', onSelectStart, true)
  return () => {
    page.removeEventListener('touchstart', onTouchStart, true)
    document.removeEventListener('selectstart', onSelectStart, true)
    const i = pageSurfaces.lastIndexOf(pageSurface)
    if (i >= 0) pageSurfaces.splice(i, 1)
    pageOf.delete(pageSurface)
    page.removeEventListener('contextmenu', onContextMenu, true)
    page.removeEventListener('pointerdown', onDown, true)
    page.removeEventListener('pointermove', onMove, true)
    page.removeEventListener('pointerup', onUp, true)
    page.removeEventListener('pointercancel', onCancel, true)
    page.removeEventListener('pointerleave', onLeave)
    page.removeEventListener('click', onClick, true)
    page.removeEventListener('mousedown', onMouseDown, true)
    window.clearTimeout(penNearTimer)
  }
}

/** Keyboard: Esc returns to the text tool; Delete / Ctrl+D act on a lasso selection. */
export function handleInkKeys(e: KeyboardEvent): boolean {
  const typing = (e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable="true"], math-field, .cm-editor')
  if (e.key === 'Escape') {
    clearAllSelections()
    if (getSettings().activeToolId) {
      updateSettings({ activeToolId: null })
      return true
    }
    return false
  }
  if (typing && !getSettings().activeToolId) return false
  if (e.key === 'Delete' || e.key === 'Backspace') return deleteSelection()
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') return duplicateSelection()
  return false
}
