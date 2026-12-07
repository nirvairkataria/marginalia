/** Ink data model. Strokes are immutable records stored in Yjs maps. */

export type PenType = 'ballpoint' | 'fountain' | 'pencil' | 'marker' | 'brush'

export const PEN_TYPES: { id: PenType; label: string }[] = [
  { id: 'ballpoint', label: 'Ballpoint' },
  { id: 'fountain', label: 'Fountain' },
  { id: 'pencil', label: 'Pencil' },
  { id: 'marker', label: 'Marker' },
  { id: 'brush', label: 'Brush' },
]

export interface Stroke {
  id: string
  kind: 'pen' | 'highlighter'
  penType: PenType
  color: string
  /** Base diameter in page px */
  width: number
  opacity: number
  /** Width follows pen pressure */
  pressure: boolean
  /** Pressure is simulated from speed (mouse / pen without pressure) */
  sim: boolean
  /** How much pressure changes the width, 0–1 (recorded per stroke; older strokes use their pen type's original value) */
  sensitivity?: number
  /** Flat x,y,pressure triplets in the stroke's local coordinates */
  pts: number[]
  /**
   * Page overlay only: id of the block the stroke is attached to. Coordinates
   * are relative to that block's top edge (x relative to the page's left edge),
   * so the stroke moves with the block when content above it changes.
   */
  anchor?: string | null
  /** Page overlay only: the anchor block's top when drawn (fallback if it is deleted) */
  ay?: number
  /** Ordering (later = on top) */
  z: number
  /** Written while recording audio: which recording, and when in it (ms) */
  rec?: { id: string; t: number }
  /** When it was written (ms since 1970): links it to a recording made on another device */
  at?: number
}

export type ToolKind = 'pen' | 'highlighter' | 'eraser' | 'lasso'

export interface ToolPreset {
  id: string
  kind: ToolKind
  name: string
  color: string
  width: number
  opacity: number
  penType: PenType
  pressure: boolean
  eraserMode: 'stroke' | 'area'
  /** Pen only: how much pressure changes the width, 0–1. Unset = the pen type's default. */
  sensitivity?: number
  /** Highlighter only: a stroke that runs along typed text highlights that text instead of inking. Default on. */
  smartText?: boolean
}

export const INK_ORIGIN = 'marginalia-ink'
