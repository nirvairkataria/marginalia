import { mergeAttributes, Node, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { NodeView } from '@tiptap/pm/view'
import type * as Y from 'yjs'
import { registerCanvasSurface } from '../ink/input'
import { InkSurface } from '../ink/surface'
import { getPageZoom, onPageZoom } from '../ink/zoom'
import { Plugin, PluginKey, NodeSelection } from '@tiptap/pm/state'
import { activeTool, getSettings } from '../lib/settings'
import { copyCanvasInk, pasteCanvasInk } from './canvasClipboard'
import { openCanvasFullscreen } from './canvasFullscreen'
import { newCanvasId } from './canvasIds'

/**
 * A drawing area inside the document. Full width, or floated left/right with
 * text wrapping around it. Its strokes live in the note's Yjs doc under
 * `ink:<id>`, next to the text.
 */

export type CanvasAlign = 'full' | 'left' | 'right'
export type CanvasBackground = 'blank' | 'grid' | 'lines' | 'dots'

const BACKGROUNDS: CanvasBackground[] = ['blank', 'grid', 'lines', 'dots']
const MIN_H = 80
const MIN_W = 160

export { newCanvasId }

const ICONS = {
  left: '<svg viewBox="0 0 20 20"><rect x="2" y="4" width="8" height="8" rx="1.5"/><path d="M12 5h6M12 8h6M12 11h6M2 15h16"/></svg>',
  full: '<svg viewBox="0 0 20 20"><rect x="2" y="3" width="16" height="10" rx="1.5"/><path d="M2 16h16"/></svg>',
  right: '<svg viewBox="0 0 20 20"><rect x="10" y="4" width="8" height="8" rx="1.5"/><path d="M2 5h6M2 8h6M2 11h6M2 15h16"/></svg>',
  bg: '<svg viewBox="0 0 20 20"><rect x="2.5" y="2.5" width="15" height="15" rx="1.5"/><path d="M7.5 2.5v15M12.5 2.5v15M2.5 7.5h15M2.5 12.5h15"/></svg>',
  del: '<svg viewBox="0 0 20 20"><path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11"/></svg>',
  copy: '<svg viewBox="0 0 20 20"><rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/></svg>',
  cut: '<svg viewBox="0 0 20 20"><circle cx="5.5" cy="14.5" r="2.5"/><circle cx="14.5" cy="14.5" r="2.5"/><path d="M7.3 12.7 15 3M12.7 12.7 5 3"/></svg>',
  grip: '<svg viewBox="0 0 20 20"><circle cx="7" cy="5" r="1.3"/><circle cx="13" cy="5" r="1.3"/><circle cx="7" cy="10" r="1.3"/><circle cx="13" cy="10" r="1.3"/><circle cx="7" cy="15" r="1.3"/><circle cx="13" cy="15" r="1.3"/></svg>',
  expand: '<svg viewBox="0 0 20 20"><path d="M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5"/></svg>',
}

class CanvasView implements NodeView {
  dom: HTMLElement
  private node: PMNode
  private editor: Editor
  private getPos: () => number | undefined
  private surfaceEl: HTMLElement
  private surface: InkSurface
  private cleanup: (() => void)[] = []

  constructor(node: PMNode, editor: Editor, getPos: () => number | undefined, doc: Y.Doc) {
    this.node = node
    this.editor = editor
    this.getPos = getPos

    this.dom = document.createElement('div')
    this.dom.className = 'canvas-block'
    this.dom.contentEditable = 'false'

    this.surfaceEl = document.createElement('div')
    this.surfaceEl.className = 'canvas-surface'
    const main = document.createElement('canvas')
    const live = document.createElement('canvas')
    main.className = 'ink-layer'
    live.className = 'ink-layer'
    this.surfaceEl.append(main, live)

    const controls = document.createElement('div')
    controls.className = 'canvas-controls'
    controls.dataset.inkIgnore = ''
    const button = (icon: string, title: string, fn: () => void, key?: string) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.title = title
      b.setAttribute('aria-label', title)
      b.innerHTML = icon
      if (key) b.dataset.key = key
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', fn)
      controls.appendChild(b)
      return b
    }
    button(ICONS.left, 'Float left, text wraps on the right', () => this.setAlign('left'), 'left')
    button(ICONS.full, 'Full width', () => this.setAlign('full'), 'full')
    button(ICONS.right, 'Float right, text wraps on the left', () => this.setAlign('right'), 'right')
    button(ICONS.bg, 'Change paper (blank, grid, lines, dots)', () => this.cycleBackground())
    button(ICONS.copy, 'Copy canvas (Ctrl+C)', () => this.clipboard('copy'))
    button(ICONS.cut, 'Cut canvas (Ctrl+X)', () => this.clipboard('cut'))
    button(ICONS.del, 'Delete canvas', () => this.remove())

    const resizeY = document.createElement('div')
    resizeY.className = 'canvas-resize canvas-resize-y'
    resizeY.dataset.inkIgnore = ''
    resizeY.title = 'Drag to resize'
    const resizeX = document.createElement('div')
    resizeX.className = 'canvas-resize canvas-resize-x'
    resizeX.dataset.inkIgnore = ''
    resizeX.title = 'Drag to resize'
    this.bindResize(resizeY, 'y')
    this.bindResize(resizeX, 'x')

    // Top-right: draw on this canvas in a big popup (strokes land here as you draw).
    const expand = document.createElement('button')
    expand.type = 'button'
    expand.className = 'canvas-expand'
    expand.dataset.inkIgnore = ''
    expand.title = 'Draw full screen'
    expand.setAttribute('aria-label', 'Draw full screen')
    expand.innerHTML = ICONS.expand
    expand.addEventListener('mousedown', (e) => e.preventDefault())
    expand.addEventListener('click', () =>
      openCanvasFullscreen({
        doc,
        id: this.node.attrs.id,
        width: this.surfaceEl.offsetWidth,
        height: this.surfaceEl.offsetHeight,
        background: this.node.attrs.background,
      }),
    )

    // Top-left: drag to move the canvas (mouse or finger; the pen draws instead).
    const grip = document.createElement('div')
    grip.className = 'canvas-grip'
    grip.dataset.inkIgnore = ''
    grip.title = 'Drag to move · click to select (then Ctrl+C / Ctrl+X)'
    grip.innerHTML = ICONS.grip
    grip.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'pen') return
      this.startMove(e, true)
    })
    // With the text tool, the mouse can also grab the canvas itself (click selects it).
    this.surfaceEl.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || activeTool(getSettings())) return
      this.startMove(e, false)
    })

    this.dom.append(this.surfaceEl, controls, expand, grip, resizeY, resizeX)
    this.applyAttrs()

    let id: string = node.attrs.id
    if (!id) {
      id = newCanvasId()
      queueMicrotask(() => this.setAttrs({ id }))
    }
    this.surface = new InkSurface({
      doc,
      id,
      origin: this.surfaceEl,
      zoom: getPageZoom,
      main,
      live,
      size: () => ({ width: this.surfaceEl.offsetWidth, height: this.surfaceEl.offsetHeight }),
      lowLatency: false,
    })
    this.cleanup.push(registerCanvasSurface(this.surfaceEl, this.surface))
    this.cleanup.push(onPageZoom(() => this.surface.requestRender()))
    const ro = new ResizeObserver(() => this.surface.requestRender())
    ro.observe(this.surfaceEl)
    this.cleanup.push(() => ro.disconnect())
  }

  private applyAttrs() {
    const { align, width, height, background, bid } = this.node.attrs
    this.dom.dataset.align = align
    this.dom.dataset.background = background
    if (bid) this.dom.dataset.bid = bid
    this.dom.style.width = align === 'full' || !width ? '' : `${width}px`
    this.surfaceEl.style.height = `${height}px`
    for (const b of this.dom.querySelectorAll<HTMLElement>('.canvas-controls [data-key]')) {
      b.classList.toggle('active', b.dataset.key === align)
    }
  }

  private setAttrs(patch: Record<string, unknown>) {
    const pos = this.getPos()
    if (pos === undefined) return
    const { view } = this.editor
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, ...patch }))
  }

  private setAlign(align: CanvasAlign) {
    const width = align === 'full' ? null : (this.node.attrs.width ?? 320)
    this.setAttrs({ align, width })
  }

  private cycleBackground() {
    const i = BACKGROUNDS.indexOf(this.node.attrs.background)
    this.setAttrs({ background: BACKGROUNDS[(i + 1) % BACKGROUNDS.length] })
  }

  /** Select this canvas (so Ctrl+C / Ctrl+X / Delete act on it). */
  private select() {
    const pos = this.getPos()
    if (pos === undefined) return
    const { view } = this.editor
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
    view.focus()
  }

  private clipboard(action: 'copy' | 'cut') {
    this.select()
    // Goes through the editor's normal copy/cut, which brings the strokes along.
    document.execCommand(action)
  }

  /**
   * Move by dragging: shows where the canvas will land (between blocks) and
   * moves it there on release. A press without movement just selects it.
   */
  private startMove(e: PointerEvent, fromGrip: boolean) {
    const { view } = this.editor
    const startX = e.clientX
    const startY = e.clientY
    const target = e.currentTarget as HTMLElement
    let dragging = false
    let drop: number | null = null
    const indicator = document.createElement('div')
    indicator.className = 'canvas-drop-indicator'
    const scroller = this.dom.closest('.scroller') as HTMLElement | null
    if (fromGrip) e.preventDefault()
    try {
      target.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }

    const gapAt = (y: number): { pos: number; top: number; left: number; width: number } | null => {
      const doc = view.state.doc
      const self = this.getPos()
      let best: { pos: number; top: number; left: number; width: number; d: number } | null = null
      const consider = (pos: number, top: number, left: number, width: number) => {
        const d = Math.abs(top - y)
        if (!best || d < best.d) best = { pos, top, left, width, d }
      }
      let pos = 0
      doc.forEach((child) => {
        const dom = view.nodeDOM(pos) as HTMLElement | null
        if (dom?.getBoundingClientRect) {
          const r = dom.getBoundingClientRect()
          consider(pos, r.top, r.left, r.width)
          if (pos + child.nodeSize === doc.content.size) consider(pos + child.nodeSize, r.bottom, r.left, r.width)
        }
        pos += child.nodeSize
      })
      if (!best) return null
      const b = best as { pos: number; top: number; left: number; width: number }
      // Dropping right before or after itself changes nothing.
      if (self !== undefined && (b.pos === self || b.pos === self + this.node.nodeSize)) return null
      return b
    }

    let scrollTimer = 0
    const autoScroll = (y: number) => {
      window.clearInterval(scrollTimer)
      if (!scroller) return
      const r = scroller.getBoundingClientRect()
      const dir = y < r.top + 50 ? -1 : y > r.bottom - 50 ? 1 : 0
      if (dir) scrollTimer = window.setInterval(() => scroller.scrollBy(0, dir * 14), 16)
    }

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
      if (!dragging) {
        dragging = true
        this.dom.classList.add('moving')
        document.body.append(indicator)
      }
      ev.preventDefault()
      autoScroll(ev.clientY)
      const gap = gapAt(ev.clientY)
      drop = gap?.pos ?? null
      indicator.style.display = gap ? 'block' : 'none'
      if (gap) Object.assign(indicator.style, { top: `${gap.top - 2}px`, left: `${gap.left}px`, width: `${gap.width}px` })
    }

    const onUp = (ev: PointerEvent) => {
      target.removeEventListener('pointermove', onMove)
      target.removeEventListener('pointerup', onUp)
      target.removeEventListener('pointercancel', onUp)
      window.clearInterval(scrollTimer)
      indicator.remove()
      this.dom.classList.remove('moving')
      if (!dragging) {
        if (ev.type === 'pointerup') this.select()
        return
      }
      const from = this.getPos()
      if (ev.type !== 'pointerup' || drop === null || from === undefined) return
      const node = view.state.doc.nodeAt(from)
      if (!node) return
      const tr = view.state.tr.delete(from, from + node.nodeSize)
      const at = tr.mapping.map(drop)
      tr.insert(at, node)
      tr.setSelection(NodeSelection.create(tr.doc, at))
      view.dispatch(tr.scrollIntoView())
    }
    target.addEventListener('pointermove', onMove)
    target.addEventListener('pointerup', onUp)
    target.addEventListener('pointercancel', onUp)
  }

  private remove() {
    const pos = this.getPos()
    if (pos === undefined) return
    const { view } = this.editor
    view.dispatch(view.state.tr.delete(pos, pos + this.node.nodeSize))
  }

  private bindResize(handle: HTMLElement, axis: 'x' | 'y') {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      handle.setPointerCapture(e.pointerId)
      const startX = e.clientX
      const startY = e.clientY
      const startH = this.surfaceEl.offsetHeight
      const startW = this.dom.offsetWidth
      const right = this.node.attrs.align === 'right'
      const maxW = (this.dom.parentElement?.clientWidth ?? 640) - 40
      let next = axis === 'y' ? startH : startW
      const onMove = (ev: PointerEvent) => {
        const z = getPageZoom()
        if (axis === 'y') {
          next = Math.max(MIN_H, Math.round(startH + (ev.clientY - startY) / z))
          this.surfaceEl.style.height = `${next}px`
        } else {
          const d = (ev.clientX - startX) / z
          next = Math.min(maxW, Math.max(MIN_W, Math.round(startW + (right ? -d : d))))
          this.dom.style.width = `${next}px`
        }
      }
      const onUp = () => {
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onUp)
        handle.removeEventListener('pointercancel', onUp)
        this.setAttrs(axis === 'y' ? { height: next } : { width: next })
      }
      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onUp)
      handle.addEventListener('pointercancel', onUp)
    })
  }

  update(node: PMNode) {
    if (node.type !== this.node.type || node.attrs.id !== this.node.attrs.id) return false
    this.node = node
    this.applyAttrs()
    this.surface.requestRender()
    return true
  }

  selectNode() {
    this.dom.classList.add('ProseMirror-selectednode')
  }

  deselectNode() {
    this.dom.classList.remove('ProseMirror-selectednode')
  }

  stopEvent() {
    return true
  }

  ignoreMutation() {
    return true
  }

  destroy() {
    this.cleanup.forEach((fn) => fn())
    this.surface.destroy()
  }
}

export interface CanvasBlockOptions {
  doc: Y.Doc | null
}

export const CanvasBlock = Node.create<CanvasBlockOptions>({
  name: 'canvasBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addOptions: () => ({ doc: null }),

  addAttributes() {
    return {
      id: { default: null, parseHTML: (el) => el.getAttribute('data-canvas-id'), renderHTML: (a) => ({ 'data-canvas-id': a.id }) },
      align: { default: 'full', parseHTML: (el) => el.getAttribute('data-align') ?? 'full', renderHTML: (a) => ({ 'data-align': a.align }) },
      width: { default: null, parseHTML: (el) => Number(el.getAttribute('data-width')) || null, renderHTML: (a) => (a.width ? { 'data-width': a.width } : {}) },
      height: { default: 260, parseHTML: (el) => Number(el.getAttribute('data-height')) || 260, renderHTML: (a) => ({ 'data-height': a.height }) },
      background: { default: 'blank', parseHTML: (el) => el.getAttribute('data-background') ?? 'blank', renderHTML: (a) => ({ 'data-background': a.background }) },
      // Strokes carried along on the clipboard only (see canvasClipboard.ts); never stored.
      inkData: { default: null, parseHTML: (el) => el.getAttribute('data-ink'), renderHTML: (a) => (a.inkData ? { 'data-ink': a.inkData } : {}) },
    }
  },

  addProseMirrorPlugins() {
    const doc = this.options.doc
    if (!doc) return []
    return [
      new Plugin({
        key: new PluginKey('canvasClipboard'),
        props: {
          transformCopied: (slice) => copyCanvasInk(slice, doc),
          transformPasted: (slice) => pasteCanvasInk(slice, doc),
        },
      }),
    ]
  },

  parseHTML: () => [{ tag: 'div[data-type="canvas"]' }],

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'canvas' })]
  },

  addNodeView() {
    const doc = this.options.doc
    return ({ node, editor, getPos }) => {
      if (!doc) throw new Error('CanvasBlock needs the note Y.Doc')
      return new CanvasView(node, editor, getPos, doc)
    }
  },
})
