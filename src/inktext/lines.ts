import type { Stroke } from '../ink/types'

/**
 * Groups handwriting into lines to read: strokes that overlap vertically form
 * a line, and a line splits where there's a wide gap (separate phrases).
 * Highlighter strokes and big drawings (taller than a few lines) are left out.
 */

export interface InkLine {
  /** Identifies the strokes in it (so unchanged lines aren't read again) */
  key: string
  /** Points of each stroke, as x, y pairs */
  strokes: { x: number; y: number }[][]
}

const MAX_HEIGHT = 140

function hash(s: string): string {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return (h >>> 0).toString(36)
}

export function inkLines(strokes: Stroke[]): InkLine[] {
  const items = strokes
    .filter((s) => s.kind === 'pen' && s.pts.length >= 3)
    .map((s) => {
      const pts: { x: number; y: number }[] = []
      const dy = s.ay ?? 0
      for (let i = 0; i < s.pts.length; i += 3) pts.push({ x: s.pts[i], y: s.pts[i + 1] + dy })
      const ys = pts.map((p) => p.y)
      const xs = pts.map((p) => p.x)
      return { id: s.id, pts, top: Math.min(...ys), bottom: Math.max(...ys), left: Math.min(...xs), right: Math.max(...xs) }
    })
    .filter((s) => s.bottom - s.top <= MAX_HEIGHT)
    .sort((a, b) => (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2)

  // Lines: join a stroke to the line it overlaps most (vertically).
  const lines: { top: number; bottom: number; items: typeof items }[] = []
  for (const s of items) {
    let best: (typeof lines)[number] | null = null
    let bestOverlap = 0
    for (const l of lines) {
      const overlap = Math.min(l.bottom, s.bottom) - Math.max(l.top, s.top)
      const need = 0.4 * Math.min(l.bottom - l.top || 1, s.bottom - s.top || 1)
      if (overlap >= need && overlap > bestOverlap) {
        best = l
        bestOverlap = overlap
      }
    }
    if (best) {
      best.items.push(s)
      // The line's band grows with its strokes, but not by tall letters alone.
      best.top = Math.min(best.top, s.top)
      best.bottom = Math.max(best.bottom, s.bottom)
    } else lines.push({ top: s.top, bottom: s.bottom, items: [s] })
  }

  // Phrases: split a line where the horizontal gap is wide.
  const out: InkLine[] = []
  for (const l of lines) {
    const h = Math.max(12, l.bottom - l.top)
    const row = [...l.items].sort((a, b) => a.left - b.left)
    let cur: typeof row = []
    let right = -Infinity
    const flush = () => {
      if (!cur.length) return
      out.push({ key: hash(cur.map((s) => s.id).sort().join(',')), strokes: cur.map((s) => s.pts) })
      cur = []
    }
    for (const s of row) {
      if (cur.length && s.left - right > 2.5 * h) flush()
      cur.push(s)
      right = Math.max(right, s.right)
    }
    flush()
  }
  return out
}
