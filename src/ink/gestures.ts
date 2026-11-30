/**
 * Pen gestures, recognised when a pen stroke ends (Settings → Pen & touch → Gestures):
 *  - circle to select: a closed loop around ink selects it;
 *  - scratch to erase: a zigzag scribble over ink erases the strokes it crosses;
 *  - hold to snap: hold the pen still at the end of a line / circle / rectangle
 *    and it becomes a clean straight line, ellipse or rectangle.
 * Points are flat [x, y, pressure, …] triplets in surface coordinates.
 */

type P = [number, number]

const xy = (pts: number[]): P[] => {
  const out: P[] = []
  for (let i = 0; i < pts.length; i += 3) out.push([pts[i], pts[i + 1]])
  return out
}

function bbox(p: P[]) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of p) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY }
}

function pathLength(p: P[]) {
  let l = 0
  for (let i = 1; i < p.length; i++) l += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])
  return l
}

function area(p: P[]) {
  let a = 0
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1])
  return Math.abs(a / 2)
}

/** A loop that ends near where it started (and isn't a scribble). */
export function isClosedLoop(pts: number[]): boolean {
  const p = xy(pts)
  if (p.length < 12) return false
  const L = pathLength(p)
  const b = bbox(p)
  if (L < 80 || Math.min(b.w, b.h) < 20) return false
  const gap = Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1])
  if (gap > Math.max(28, 0.18 * L)) return false
  // Roughly round, not a thin zigzag: encloses a good share of its box.
  return area(p) >= 0.35 * b.w * b.h && L <= 4.5 * (b.w + b.h)
}

/** A back-and-forth scribble: several reversals along its main direction, lots of ink for its size. */
export function isScratch(pts: number[]): boolean {
  const p = xy(pts)
  if (p.length < 8) return false
  const b = bbox(p)
  const L = pathLength(p)
  const D = Math.hypot(b.w, b.h)
  if (D < 12 || L / D < 2.6) return false
  const axis = b.w >= b.h ? 0 : 1
  const hysteresis = Math.max(5, Math.max(b.w, b.h) * 0.12)
  let dir = 0
  let anchor = p[0][axis]
  let reversals = 0
  for (const q of p) {
    const d = q[axis] - anchor
    if (Math.abs(d) < hysteresis) continue
    const s = Math.sign(d)
    if (dir !== 0 && s !== dir) reversals++
    dir = s
    anchor = q[axis]
  }
  return reversals >= 3
}

const flat = (p: P[]) => p.flatMap(([x, y]) => [x, y, 0.5])

/** Clean shape for a stroke held still at its end, or null if it isn't line-, ellipse- or rectangle-like. */
export function snapShape(pts: number[]): number[] | null {
  const p = xy(pts)
  if (p.length < 4) return null
  const [x0, y0] = p[0]
  const [x1, y1] = p[p.length - 1]
  const chord = Math.hypot(x1 - x0, y1 - y0)
  const L = pathLength(p)
  // Straight line: every point close to the chord.
  if (chord >= 20) {
    let dev = 0
    for (const [x, y] of p) dev = Math.max(dev, Math.abs((x1 - x0) * (y0 - y) - (x0 - x) * (y1 - y0)) / chord)
    if (dev <= Math.max(5, 0.07 * chord)) {
      const n = Math.max(2, Math.ceil(chord / 8))
      return flat(Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n] as P))
    }
  }
  // Closed shapes
  const b = bbox(p)
  if (Math.min(b.w, b.h) < 16 || chord > Math.max(30, 0.2 * L)) return null
  const s = Math.min(b.w, b.h)
  // Rectangle: points hug the bounding box edges *and* reach all four corners (an ellipse doesn't).
  let edge = 0
  for (const [x, y] of p) edge += Math.min(x - b.minX, b.maxX - x, y - b.minY, b.maxY - y)
  const reaches = (cx: number, cy: number) => p.some(([x, y]) => Math.hypot(x - cx, y - cy) <= 0.14 * s)
  const corners = reaches(b.minX, b.minY) && reaches(b.maxX, b.minY) && reaches(b.maxX, b.maxY) && reaches(b.minX, b.maxY)
  if (corners && edge / p.length <= 0.07 * s) {
    const c: P[] = [
      [b.minX, b.minY],
      [b.maxX, b.minY],
      [b.maxX, b.maxY],
      [b.minX, b.maxY],
    ]
    const out: P[] = []
    for (let i = 0; i < 4; i++) {
      const [ax, ay] = c[i]
      const [bx, by] = c[(i + 1) % 4]
      const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, by - ay) / 10))
      for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n])
    }
    out.push(c[0])
    return flat(out)
  }
  // Ellipse: normalised distance from the centre stays close to 1.
  const cx = (b.minX + b.maxX) / 2
  const cy = (b.minY + b.maxY) / 2
  const rx = b.w / 2
  const ry = b.h / 2
  const r = p.map(([x, y]) => Math.hypot((x - cx) / rx, (y - cy) / ry))
  const mean = r.reduce((a, v) => a + v, 0) / r.length
  const sd = Math.sqrt(r.reduce((a, v) => a + (v - mean) ** 2, 0) / r.length)
  if (Math.abs(mean - 0.92) < 0.2 && sd < 0.12) {
    const n = 72
    return flat(Array.from({ length: n + 1 }, (_, i) => [cx + rx * Math.cos((i / n) * Math.PI * 2), cy + ry * Math.sin((i / n) * Math.PI * 2)] as P))
  }
  return null
}

/** Polygon (flat x, y) of a stroke's points, for "which strokes are inside this loop". */
export const loopPolygon = (pts: number[]) => xy(pts).flat()
