import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { openNextEquationInWriteMode } from '../editor/math'

/**
 * The √ pen gesture: start an equation where it was drawn and open it in
 * handwriting mode.
 *  - On a line of typed text: an inline equation at that spot in the line.
 *  - On an empty line: a display equation in its place.
 *  - Anywhere else (beside or below the text): a display equation after the
 *    nearest paragraph, or at the end of the note.
 */
export function startEquationAt(editor: Editor | null, page: HTMLElement, box: { left: number; top: number; right: number; bottom: number }): boolean {
  if (!editor || editor.isDestroyed || !editor.isEditable) return false
  const { view } = editor
  const { schema } = view.state
  if (!schema.nodes.blockMath || !schema.nodes.inlineMath) return false
  // The √'s corner, at the bottom left, is where the maths goes.
  const x = box.left + Math.min(12, (box.right - box.left) / 4)
  const y = (box.top + box.bottom) / 2
  page.classList.add('hit-test')
  let hit: { pos: number; inside: number } | null
  try {
    hit = view.posAtCoords({ left: x, top: y })
  } finally {
    page.classList.remove('hit-test')
  }
  const doc = view.state.doc
  const tr = view.state.tr
  const block = (latex = '') => schema.nodes.blockMath.create({ latex, input: 'visual' })
  let selectAt: number

  if (!hit) {
    // Below the end of the note.
    selectAt = doc.content.size
    tr.insert(selectAt, block())
  } else {
    const $pos = doc.resolve(hit.pos)
    const parent = $pos.parent
    let onTextLine = false
    if (parent.isTextblock && !parent.type.spec.code && parent.content.size > 0) {
      // Within the line's height and not far past its last word.
      const c = view.coordsAtPos(hit.pos)
      const lineH = Math.max(10, c.bottom - c.top)
      const end = view.coordsAtPos($pos.end(), -1)
      onTextLine = y >= c.top - lineH * 0.6 && y <= c.bottom + lineH * 0.6 && (Math.abs(end.top - c.top) > lineH / 2 || x <= end.right + 120)
    }
    if (onTextLine) {
      const node = schema.nodes.inlineMath.create({ latex: '', input: 'visual' })
      tr.insert(hit.pos, node)
      selectAt = hit.pos
    } else if (parent.isTextblock && parent.content.size === 0 && $pos.depth >= 1 && $pos.node($pos.depth - 1).canReplaceWith($pos.index($pos.depth - 1), $pos.index($pos.depth - 1) + 1, schema.nodes.blockMath)) {
      selectAt = $pos.before()
      tr.replaceWith(selectAt, $pos.after(), block())
    } else {
      // After the top-level block it landed in (or next to).
      selectAt = $pos.depth >= 1 ? $pos.after(1) : hit.pos
      tr.insert(selectAt, block())
    }
  }
  try {
    tr.setSelection(NodeSelection.create(tr.doc, selectAt))
  } catch {
    tr.setSelection(TextSelection.near(tr.doc.resolve(selectAt)))
  }
  openNextEquationInWriteMode()
  view.dispatch(tr.scrollIntoView())
  return true
}
