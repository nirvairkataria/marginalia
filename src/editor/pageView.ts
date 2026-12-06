import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type * as Y from 'yjs'
import type { Stroke } from '../ink/types'
import { getPageZoom } from '../ink/zoom'
import { getSettings, subscribeSettings } from '../lib/settings'

/**
 * Page view: shows the note as sheets of paper (Letter, Legal, A4…), the way
 * it prints. The note keeps its width (so text never re-wraps); a sheet is as
 * tall as the paper's proportions make it at that width, with 0.75in margins.
 *
 * Breaks go between top-level blocks:
 *  - equations, step-by-step maths, canvases, images, graphs, PDF pages, code
 *    and short paragraphs / lists / tables move whole to the next sheet rather
 *    than cross a page edge (anything taller than a sheet crosses it);
 *  - a heading moves with the block after it;
 *  - a page-break block starts a new sheet;
 *  - ink is attached to the block it was drawn by, so it moves with it; a block
 *    is kept together with its ink, and blocks that one drawing spans (ink from
 *    one reaching into the next) are kept on the same sheet when they fit.
 *
 * Spacers (widget decorations) push blocks down; the sheets' edges are drawn
 * behind the note. Nothing is stored in the note.
 */

export type PaperSize = 'off' | 'letter' | 'legal' | 'a4' | 'a5' | 'tabloid'

/** Paper sizes, width × height in inches */
export const PAPERS: Record<Exclude<PaperSize, 'off'>, { label: string; w: number; h: number }> = {
  letter: { label: 'Letter', w: 8.5, h: 11 },
  legal: { label: 'Legal', w: 8.5, h: 14 },
  a4: { label: 'A4', w: 8.27, h: 11.69 },
  a5: { label: 'A5', w: 5.83, h: 8.27 },
  tabloid: { label: 'Tabloid', w: 11, h: 17 },
}

/** Sheet margins (top and bottom), in page px at the note's width */
export const SHEET_MARGIN = 72
/** Gap drawn between sheets */
export const SHEET_GAP = 28

/** Blocks that are never split across sheets (if they fit on one). */
const WHOLE = new Set(['blockMath', 'mathSteps', 'canvasBlock', 'imageBlock', 'graphBlock', 'pdfPage', 'codeBlock', 'horizontalRule', 'table'])
/** Text-like blocks kept whole only when short (a fraction of a sheet). */
const SHORT_TEXT_SHARE = 0.4

const key = new PluginKey<{ decos: DecorationSet; spacers: Map<number, number> }>('pageView')

interface Unit {
  /** Document position of the first block (where a spacer goes) */
  pos: number
  first: number
  last: number
  keep: boolean
  forceNewSheet: boolean
}

export function sheetHeight(paper: Exclude<PaperSize, 'off'>, pageWidth: number) {
  const p = PAPERS[paper]
  return Math.round((pageWidth * p.h) / p.w)
}

function spacer(height: number) {
  return () => {
    const el = document.createElement('div')
    el.className = 'pv-spacer'
    el.contentEditable = 'false'
    el.style.height = `${height}px`
    return el
  }
}

export const PageView = Extension.create<{ doc: Y.Doc | null }>({
  name: 'pageView',
  addOptions: () => ({ doc: null }),

  addProseMirrorPlugins() {
    const ydoc = this.options.doc
    return [
      new Plugin({
        key,
        state: {
          init: () => ({ decos: DecorationSet.empty, spacers: new Map<number, number>() }),
          apply(tr, value) {
            const next = tr.getMeta(key) as Map<number, number> | undefined
            if (next) {
              const decos = DecorationSet.create(
                tr.doc,
                [...next].map(([pos, h]) => Decoration.widget(pos, spacer(h), { side: -1, key: `pv-${pos}-${h}`, ignoreSelection: true })),
              )
              return { decos, spacers: next }
            }
            if (!tr.docChanged) return value
            // Keep spacers where their blocks went until the next measurement.
            const spacers = new Map<number, number>()
            for (const [pos, h] of value.spacers) spacers.set(tr.mapping.map(pos, -1), h)
            return { decos: value.decos.map(tr.mapping, tr.doc), spacers }
          },
        },
        props: {
          decorations: (state) => key.getState(state)?.decos,
        },
        view: (view) => new PageViewController(view, ydoc),
      }),
    ]
  },
})

class PageViewController {
  private frame = 0
  private overlay: HTMLElement | null = null
  private offSettings: () => void
  private ro: ResizeObserver
  private offInk: (() => void) | null = null
  private view: EditorView
  private ydoc: Y.Doc | null

  constructor(view: EditorView, ydoc: Y.Doc | null) {
    this.view = view
    this.ydoc = ydoc
    this.offSettings = subscribeSettings(() => this.schedule())
    this.ro = new ResizeObserver(() => this.schedule())
    this.ro.observe(view.dom)
    if (ydoc) {
      const map = ydoc.getMap<Stroke>('ink:page')
      const fn = () => this.schedule()
      map.observe(fn)
      this.offInk = () => map.unobserve(fn)
    }
    this.schedule()
  }

  update(_view: EditorView, prev: EditorState) {
    if (prev.doc !== this.view.state.doc) this.schedule()
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    this.offSettings()
    this.ro.disconnect()
    this.offInk?.()
    this.overlay?.remove()
    this.setPageHeight(null)
  }

  private schedule() {
    cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(() => this.measure())
  }

  private page(): HTMLElement | null {
    return this.view.dom.closest('.page')
  }

  private setPageHeight(h: number | null) {
    const page = this.page()
    if (page) page.style.minHeight = h === null ? '' : `${h}px`
  }

  private measure() {
    const paper = (getSettings().pageView ?? 'off') as PaperSize
    const page = this.page()
    const current = key.getState(this.view.state)?.spacers ?? new Map<number, number>()
    if (paper === 'off' || !page) {
      this.overlay?.remove()
      this.overlay = null
      page?.classList.remove('page-view')
      this.setPageHeight(null)
      if (current.size) this.apply(new Map())
      return
    }
    page.classList.add('page-view')
    const z = getPageZoom()
    const pageRect = page.getBoundingClientRect()
    const H = sheetHeight(paper, page.offsetWidth)
    const step = H + SHEET_GAP
    const contentH = H - 2 * SHEET_MARGIN

    // 1. Top-level blocks, measured (page px), with their margins.
    const blocks: { pos: number; node: PMNode; el: HTMLElement; top: number; bottom: number; mt: number; mb: number; float: boolean; bids: Set<string> }[] = []
    this.view.state.doc.forEach((node, pos) => {
      const el = this.view.nodeDOM(pos)
      if (!(el instanceof HTMLElement)) return
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      const bids = new Set<string>()
      if (el.dataset.bid) bids.add(el.dataset.bid)
      el.querySelectorAll<HTMLElement>('[data-bid]').forEach((c) => c.dataset.bid && bids.add(c.dataset.bid))
      blocks.push({
        pos,
        node,
        el,
        top: (r.top - pageRect.top) / z,
        bottom: (r.bottom - pageRect.top) / z,
        mt: parseFloat(cs.marginTop) || 0,
        mb: parseFloat(cs.marginBottom) || 0,
        float: cs.float !== 'none',
        bids,
      })
    })
    if (!blocks.length) return

    // 2. Where each block would be without the current spacers (spacers only move things down).
    const natural: number[] = []
    let removed = 0
    blocks.forEach((b, i) => {
      const h = current.get(b.pos)
      if (h !== undefined && i > 0) removed += h + Math.min(blocks[i - 1].mb, b.mt)
      natural.push(b.top - removed)
    })
    const height = (i: number) => blocks[i].bottom - blocks[i].top

    // 3. Each block's ink: how far it reaches above its top / below its bottom.
    const inkUp = blocks.map(() => 0)
    const inkDown = blocks.map(() => 0)
    if (this.ydoc) {
      const owner = new Map<string, number>()
      blocks.forEach((b, i) => b.bids.forEach((bid) => owner.set(bid, i)))
      const tops = new Map<string, number>()
      page.querySelectorAll<HTMLElement>('.ProseMirror [data-bid]').forEach((el) => {
        const bid = el.dataset.bid
        if (bid && !tops.has(bid)) tops.set(bid, (el.getBoundingClientRect().top - pageRect.top) / z)
      })
      for (const s of this.ydoc.getMap<Stroke>('ink:page').values()) {
        if (!s.anchor) continue
        const i = owner.get(s.anchor)
        const anchorTop = tops.get(s.anchor)
        if (i === undefined || anchorTop === undefined) continue
        let minY = Infinity
        let maxY = -Infinity
        for (let k = 1; k < s.pts.length; k += 3) {
          minY = Math.min(minY, s.pts[k])
          maxY = Math.max(maxY, s.pts[k])
        }
        const pad = s.width / 2
        const top = anchorTop + minY - pad - blocks[i].top
        const bottom = anchorTop + maxY + pad - blocks[i].bottom
        inkUp[i] = Math.max(inkUp[i], -top)
        inkDown[i] = Math.max(inkDown[i], bottom)
      }
    }

    // 4. Units: blocks kept together (a block and its ink, blocks one drawing spans,
    //    a heading and what follows it).
    const units: Unit[] = []
    let i = 0
    while (i < blocks.length) {
      let last = i
      let reach = natural[i] + height(i) + inkDown[i]
      const isBreak = blocks[i].node.type.name === 'pageBreak'
      for (;;) {
        const j = last + 1
        if (j >= blocks.length || blocks[j].node.type.name === 'pageBreak' || isBreak) break
        const headingBefore = blocks[last].node.type.name === 'heading'
        const inkInto = reach > natural[j] + 4 || natural[j] - inkUp[j] < natural[last] + height(last) - 4
        const floatBefore = blocks[last].float
        if (!headingBefore && !inkInto && !floatBefore) break
        last = j
        reach = Math.max(reach, natural[j] + height(j) + inkDown[j])
      }
      const span = reach - (natural[i] - inkUp[i])
      const type = blocks[i].node.type.name
      const keep = span <= contentH && (last > i || WHOLE.has(type) || span <= contentH * SHORT_TEXT_SHARE)
      units.push({ pos: blocks[i].pos, first: i, last, keep, forceNewSheet: i > 0 && blocks[i - 1].node.type.name === 'pageBreak' })
      i = last + 1
    }

    // 5. Lay the units out on sheets: a unit that would cross its sheet's bottom margin
    //    (or starts in a margin / gap) moves to the next sheet's top.
    const next = new Map<number, number>()
    let shift = 0
    const sheetOf = (y: number) => Math.max(0, Math.floor(y / step))
    const crossings: number[] = []
    for (const u of units) {
      const top = natural[u.first] - inkUp[u.first] + shift
      const bottom = Math.max(...range(u.first, u.last).map((k) => natural[k] + height(k) + inkDown[k])) + shift
      const k = sheetOf(top)
      const sheetTop = k * step
      const limit = sheetTop + H - SHEET_MARGIN
      let move = 0
      if (u.first > 0 && (u.forceNewSheet || top > limit - 1 || (u.keep && bottom > limit))) {
        // Next sheet, just below its top margin (a forced break goes there even if this sheet is empty).
        move = (k + 1) * step + SHEET_MARGIN - top
        if (!u.forceNewSheet && top < sheetTop + SHEET_MARGIN + 1) move = 0 // already at the top of a sheet: it's taller than a sheet
      } else if (u.first > 0 && top < sheetTop + SHEET_MARGIN && top > sheetTop - 1 && k > 0) {
        // Starts in the top margin (or the gap) of a sheet: move below the margin.
        move = sheetTop + SHEET_MARGIN - top
      }
      if (move > 0) {
        const prev = blocks[u.first - 1]
        const h = Math.round(move - Math.min(prev.mb, blocks[u.first].mt))
        if (h > 0) {
          next.set(u.pos, h)
          shift += h + Math.min(prev.mb, blocks[u.first].mt)
        }
      } else if (!u.keep && bottom > limit) {
        crossings.push(k)
      }
    }

    // 6. Sheets behind the note, and the page as tall as its sheets.
    const end = Math.max(...blocks.map((_, k) => natural[k] + height(k) + inkDown[k])) + shift
    const sheets = Math.max(1, sheetOf(end) + 1)
    this.setPageHeight(sheets * step - SHEET_GAP)
    this.drawSheets(page, sheets, H, new Set(crossings), paper)

    if (!sameMap(next, current)) this.apply(next)
  }

  private apply(spacers: Map<number, number>) {
    const tr = this.view.state.tr.setMeta(key, spacers).setMeta('addToHistory', false)
    this.view.dispatch(tr)
    // Ink is attached to blocks that just moved.
    this.page()?.dispatchEvent(new CustomEvent('marginalia:relayout'))
  }

  private drawSheets(page: HTMLElement, sheets: number, H: number, crossings: Set<number>, paper: Exclude<PaperSize, 'off'>) {
    if (!this.overlay) {
      this.overlay = document.createElement('div')
      this.overlay.className = 'pv-sheets'
      this.overlay.setAttribute('aria-hidden', 'true')
      page.prepend(this.overlay)
    } else if (this.overlay.parentElement !== page) page.prepend(this.overlay)
    const step = H + SHEET_GAP
    const parts: string[] = []
    for (let k = 0; k < sheets; k++) {
      parts.push(`<div class="pv-label" style="top:${k * step + H - 30}px">${PAPERS[paper].label} · ${k + 1} / ${sheets}</div>`)
      if (k < sheets - 1) parts.push(`<div class="pv-gap${crossings.has(k) ? ' crossed' : ''}" style="top:${k * step + H}px;height:${SHEET_GAP}px"></div>`)
    }
    this.overlay.innerHTML = parts.join('')
  }
}

function range(a: number, b: number) {
  const out: number[] = []
  for (let k = a; k <= b; k++) out.push(k)
  return out
}

function sameMap(a: Map<number, number>, b: Map<number, number>) {
  if (a.size !== b.size) return false
  for (const [k, v] of a) if (Math.abs((b.get(k) ?? -999) - v) > 1) return false
  return true
}
