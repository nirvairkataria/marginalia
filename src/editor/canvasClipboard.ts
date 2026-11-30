import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model'
import type * as Y from 'yjs'
import { INK_ORIGIN, type Stroke } from '../ink/types'
import { newCanvasId } from './canvasIds'

/**
 * Copy, cut and paste for canvas blocks. A canvas's strokes live in the note's
 * Yjs doc (`ink:<id>`), not in the document node, so:
 *  - copying puts the strokes into the copied canvas (an `inkData` attribute,
 *    i.e. data-ink="…" in the clipboard HTML), so it can be pasted into any note;
 *  - pasting gives the canvas a new id and writes those strokes into its own
 *    ink map, so the copy is independent of the original (no shared drawing).
 */

function mapFragment(fragment: Fragment, fn: (node: PMNode) => PMNode): Fragment {
  const out: PMNode[] = []
  fragment.forEach((child) => {
    const mapped = fn(child)
    out.push(mapped.isLeaf ? mapped : mapped.copy(mapFragment(mapped.content, fn)))
  })
  return Fragment.from(out)
}

const isCanvas = (n: PMNode) => n.type.name === 'canvasBlock'

export function copyCanvasInk(slice: Slice, doc: Y.Doc): Slice {
  let found = false
  const content = mapFragment(slice.content, (n) => {
    if (!isCanvas(n) || !n.attrs.id) return n
    found = true
    const strokes = [...doc.getMap<Stroke>(`ink:${n.attrs.id}`).values()]
    return n.type.create({ ...n.attrs, inkData: JSON.stringify(strokes) }, n.content, n.marks)
  })
  return found ? new Slice(content, slice.openStart, slice.openEnd) : slice
}

export function pasteCanvasInk(slice: Slice, doc: Y.Doc): Slice {
  let found = false
  const writes: { id: string; strokes: Stroke[] }[] = []
  const content = mapFragment(slice.content, (n) => {
    if (!isCanvas(n)) return n
    found = true
    let strokes: Stroke[] = []
    if (n.attrs.inkData) {
      try {
        strokes = JSON.parse(n.attrs.inkData) as Stroke[]
      } catch {
        /* not ours */
      }
    } else if (n.attrs.id) {
      // Copied without ink data (e.g. dragged within the note): copy from the original's map.
      strokes = [...doc.getMap<Stroke>(`ink:${n.attrs.id}`).values()]
    }
    const id = newCanvasId()
    if (strokes.length) writes.push({ id, strokes })
    return n.type.create({ ...n.attrs, id, inkData: null }, n.content, n.marks)
  })
  if (!found) return slice
  if (writes.length) {
    doc.transact(() => {
      for (const w of writes) {
        const map = doc.getMap<Stroke>(`ink:${w.id}`)
        for (const s of w.strokes) if (s && typeof s.id === 'string' && Array.isArray(s.pts)) map.set(s.id, s)
      }
    }, INK_ORIGIN)
  }
  return new Slice(content, slice.openStart, slice.openEnd)
}
