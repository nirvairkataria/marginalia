/**
 * Pen gestures, recognised when a pen stroke ends (Settings → Pen & touch → Gestures):
 *  - circle to select: a closed loop around ink selects it;
 *  - scratch to erase: a zigzag scribble over ink erases the strokes it crosses;
 *  - hold to snap: hold the pen still at the end of a line / circle / rectangle
 *    and it becomes a clean straight line, ellipse or rectangle;
 *  - √ to write maths: draw a square-root sign and hold the pen still at the
 *    end of its bar: an equation opens there in handwriting mode.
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

/** Douglas–Peucker: the corners of a polyline, dropping points within `eps` of the line between them. */
function simplify(p: P[], eps: number): P[] {
  if (p.length < 3) return p
  const keep = new Uint8Array(p.length)
  keep[0] = keep[p.length - 1] = 1
  const stack: [number, number][] = [[0, p.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const [ax, ay] = p[a]
    const [bx, by] = p[b]
    const len = Math.hypot(bx - ax, by - ay) || 1
    let far = -1
    let dmax = eps
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - p[i][1]) - (ax - p[i][0]) * (by - ay)) / len
      if (d > dmax) {
        dmax = d
        far = i
      }
    }
    if (far > 0) {
      keep[far] = 1
      stack.push([a, far], [far, b])
    }
  }
  return p.filter((_, i) => keep[i])
}

/**
 * A square-root sign drawn as one stroke: a short stroke down (optionally
 * after a small lead-in tick), a long steep stroke up and to the right, then
 * a roughly level bar to the right. Measured in screen pixels.
 */
export function isRootSign(pts: number[]): boolean {
  const p = xy(pts)
  if (p.length < 6) return false
  const b = bbox(p)
  const H = b.h
  if (H < 24 || b.w < 40) return false
  let v = simplify(p, Math.max(4, 0.07 * Math.hypot(b.w, b.h)))
  // A lead-in tick (up, or tiny) before the down stroke.
  if (v.length === 5) {
    const [a, c] = v
    if (Math.hypot(c[0] - a[0], c[1] - a[1]) > 0.35 * H && c[1] >= a[1]) return false
    v = v.slice(1)
  }
  if (v.length !== 4) return false
  const [A, B, C, D] = v
  const down = B[1] - A[1]
  const up = B[1] - C[1]
  const bar = D[0] - C[0]
  return (
    down >= 0.12 * H && // goes down first
    B[0] >= A[0] - 0.1 * H && // …not backwards
    Math.hypot(B[0] - A[0], down) <= 0.8 * Math.hypot(C[0] - B[0], up) && // the down stroke is the short one
    up >= 0.6 * H && // then up, most of the height
    C[0] > B[0] && // to the right…
    up >= 0.7 * (C[0] - B[0]) && // …steeply
    B[1] >= b.maxY - 0.2 * H && // from the bottom
    C[1] <= b.minY + 0.2 * H + Math.max(0, C[1] - D[1]) && // to the top (or near it, when the bar rises)
    bar >= Math.max(30, 0.6 * H) && // a long bar
    Math.abs(D[1] - C[1]) <= 0.3 * bar // roughly level
  )
}

/** Polygon (flat x, y) of a stroke's points, for "which strokes are inside this loop". */
export const loopPolygon = (pts: number[]) => xy(pts).flat()

/**
 * The area a scratch covers: the convex hull of its points (flat x,y,p
 * triplets), grown by `margin`. Returned as a flat x,y polygon.
 */
export function scratchArea(pts: number[], margin: number): number[] {
  const p = xy(pts).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (p.length < 3) return []
  const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: P[] = []
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop()
    lower.push(q)
  }
  const upper: P[] = []
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop()
    upper.push(q)
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)]
  const cx = hull.reduce((n, q) => n + q[0], 0) / hull.length
  const cy = hull.reduce((n, q) => n + q[1], 0) / hull.length
  const out: number[] = []
  for (const [x, y] of hull) {
    const d = Math.hypot(x - cx, y - cy) || 1
    out.push(x + ((x - cx) / d) * margin, y + ((y - cy) / d) * margin)
  }
  return out
}
