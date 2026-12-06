/**
 * Turn handwritten strokes into the image the recogniser expects: the writing
 * fitted (not stretched) into a 448 x 448 square from the top-left, drawn as
 * 2.5 px black lines on white, then normalised for the model.
 *
 * These choices were measured on real handwriting (CROHME 2013 strokes):
 * stretching instead of fitting, or thinner (1.5 px) / thicker (3.5 px) lines,
 * all recognise noticeably fewer expressions.
 */

export type Point = { x: number; y: number }
export type Stroke = Point[]

export const SIZE = 448
export const LINE = 2.5
const MEAN = 0.9545467
const STD = 0.15394445

type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D

export function drawStrokes(ctx: Ctx, strokes: Stroke[], size = SIZE, line = LINE) {
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, size, size)
  const pts = strokes.flat()
  if (!pts.length) return
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of pts) {
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x)
    maxY = Math.max(maxY, p.y)
  }
  const k = (size - line) / Math.max(maxX - minX, maxY - minY, 1e-6)
  const off = line / 2
  ctx.strokeStyle = '#000'
  ctx.fillStyle = '#000'
  ctx.lineWidth = line
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const s of strokes) {
    const X = (p: Point) => (p.x - minX) * k + off
    const Y = (p: Point) => (p.y - minY) * k + off
    if (s.length === 1) {
      ctx.beginPath()
      ctx.arc(X(s[0]), Y(s[0]), line / 2, 0, Math.PI * 2)
      ctx.fill()
      continue
    }
    ctx.beginPath()
    ctx.moveTo(X(s[0]), Y(s[0]))
    for (let i = 1; i < s.length; i++) ctx.lineTo(X(s[i]), Y(s[i]))
    ctx.stroke()
  }
}

/** The strokes as the model sees them: 448 x 448, 8-bit grey (black ink on white). */
export function strokesToGray(strokes: Stroke[]): Uint8Array {
  const canvas = new OffscreenCanvas(SIZE, SIZE)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  drawStrokes(ctx, strokes)
  const rgba = ctx.getImageData(0, 0, SIZE, SIZE).data
  const out = new Uint8Array(SIZE * SIZE)
  for (let i = 0; i < out.length; i++) {
    // Greyscale as PIL does (ITU-R 601-2 luma); the image is black and white anyway.
    out[i] = Math.round((rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000)
  }
  return out
}

/** Model input: 1 x 1 x 448 x 448 float32, normalised. */
export function strokesToTensorData(strokes: Stroke[]): Float32Array {
  const grey = strokesToGray(strokes)
  const out = new Float32Array(grey.length)
  for (let i = 0; i < grey.length; i++) out[i] = (grey[i] / 255 - MEAN) / STD
  return out
}
