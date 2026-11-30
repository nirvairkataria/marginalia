import type { Editor } from '@tiptap/core'
import type { ToolPreset } from './types'

/**
 * Smart highlighter: a highlighter stroke drawn along a line of typed text
 * highlights that text (a real text highlight that moves with the text)
 * instead of becoming ink. Anything else (over drawings, empty space, several
 * lines, or running well past the text) stays ink.
 */

export function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.replace(/./g, (c) => c + c) : h.slice(0, 6)
  const n = parseInt(full, 16)
  if (Number.isNaN(n)) return hex
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.round(alpha * 100) / 100})`
}

const WORD = /[\p{L}\p{N}_'’-]/u

export function smartHighlight(editor: Editor | null, page: HTMLElement, tool: ToolPreset, pts: { x: number; y: number }[]): boolean {
  if (!editor || editor.isDestroyed || !editor.isEditable || tool.kind !== 'highlighter' || tool.smartText === false || pts.length < 2) return false
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y).sort((a, b) => a - b)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = ys[0]
  const maxY = ys[ys.length - 1]
  const midY = ys[Math.floor(ys.length / 2)]
  if (maxX - minX < 10) return false // a dot or a vertical mark

  const view = editor.view
  // The text ignores the pen while an ink tool is selected; let it be hit-tested for a moment.
  page.classList.add('hit-test')
  try {
    const a = view.posAtCoords({ left: minX + 1, top: midY })
    const b = view.posAtCoords({ left: maxX - 1, top: midY })
    if (!a || !b) return false
    let from = Math.min(a.pos, b.pos)
    let to = Math.max(a.pos, b.pos)
    const doc = view.state.doc
    const $from = doc.resolve(from)
    const $to = doc.resolve(to)
    const block = $from.parent
    if (!block.isTextblock || block.type.spec.code || $from.start() !== $to.start()) return false

    // One visual line, and the stroke stays within it (allowing for a wobbly hand).
    const start = view.coordsAtPos(from, 1)
    const end = view.coordsAtPos(to, -1)
    const lineH = Math.max(8, start.bottom - start.top)
    if (Math.abs(start.top - end.top) > lineH * 0.5) return false
    if (maxY - minY > Math.max(lineH * 1.25, 16)) return false
    if (midY < start.top - lineH * 0.35 || midY > start.bottom + lineH * 0.35) return false
    // It shouldn't run far past the text on either side (then it's a drawing).
    const slack = Math.max(18, lineH * 0.8)
    if (minX < start.left - slack || maxX > end.left + slack) return false

    // Highlighters are sloppy: snap to whole words.
    const text = block.textBetween(0, block.content.size, '\u0000', '\u0000')
    const base = $from.start()
    let i = from - base
    let j = to - base
    while (i > 0 && WORD.test(text[i - 1] ?? '') && WORD.test(text[i] ?? '')) i--
    while (j < text.length && WORD.test(text[j - 1] ?? '') && WORD.test(text[j] ?? '')) j++
    from = base + i
    to = base + j
    if (!doc.textBetween(from, to).trim()) return false

    const mark = view.state.schema.marks.highlight
    if (!mark) return false
    view.dispatch(view.state.tr.addMark(from, to, mark.create({ color: hexToRgba(tool.color, Math.max(0.25, tool.opacity)) })))
    return true
  } finally {
    page.classList.remove('hit-test')
  }
}
