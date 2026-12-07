import { useEffect, useState } from 'react'
import { playFrom } from '../audio/recordings'
import { copyInkSelection } from '../ink/clipboard'
import { onInkSelectionChange, selectionSurface } from '../ink/surface'
import { adaptColor } from '../ink/render'
import { isDark, useSettings } from '../lib/settings'
import { hexToRgba } from '../ink/smartHighlight'
import { ColorPalette } from './ColorPalette'

/**
 * Menu at the bottom of the screen while ink is lassoed: colour, thickness and
 * opacity of the selected strokes, duplicate, delete. Every change is one undo step.
 */


interface Summary {
  count: number
  color: string | null
  width: number | null
  opacity: number | null
  hasHighlighter: boolean
  /** Earliest moment in a recording when the selection was written */
  rec: { id: string; t: number } | null
}

function summarize(): Summary | null {
  const sel = selectionSurface()
  const strokes = sel?.selectedStrokes() ?? []
  if (!strokes.length) return null
  const same = <T,>(f: (s: (typeof strokes)[number]) => T): T | null => (strokes.every((s) => f(s) === f(strokes[0])) ? f(strokes[0]) : null)
  return {
    count: strokes.length,
    color: same((s) => s.color),
    width: same((s) => s.width),
    opacity: same((s) => s.opacity),
    hasHighlighter: strokes.some((s) => s.kind === 'highlighter'),
    rec: strokes.reduce<Summary['rec']>((a, s) => (s.rec && (!a || s.rec.t < a.t) ? s.rec : a), null),
  }
}

export function InkSelectionMenu() {
  const [sum, setSum] = useState<Summary | null>(null)
  const [widthText, setWidthText] = useState('')
  const settings = useSettings()

  useEffect(() => onInkSelectionChange(() => setSum(summarize())), [])
  useEffect(() => setWidthText(sum?.width != null ? String(Math.round(sum.width * 100) / 100) : ''), [sum?.width])

  if (!sum) return null
  const sel = () => selectionSurface()
  const shown = (c: string) => (settings.adaptInkToDark ? adaptColor(c, isDark()) : c)
  const setWidth = (w: number) => {
    if (!Number.isFinite(w) || w <= 0) return
    const width = Math.min(64, Math.max(0.1, w))
    sel()?.patchSelected((s) => ({ ...s, width }))
  }
  const keep = (e: React.MouseEvent) => e.preventDefault()

  return (
    <div className="ink-sel-menu" role="toolbar" aria-label="Selected ink" onMouseDown={keep}>
      <span className="ink-sel-count">
        {sum.count} stroke{sum.count === 1 ? '' : 's'}
      </span>
      <span className="tb-sep" />
      <div className="ink-sel-colors">
        <ColorPalette kind="ink" value={sum.color} onPick={(c) => sel()?.recolorSelected(c)} shown={shown} columns={20} />
      </div>
      <span className="tb-sep" />
      <label className="ink-sel-field" title="Thickness of the selected strokes">
        <span>Thickness</span>
        <button className="ink-sel-step" aria-label="Thinner" onClick={() => sel()?.patchSelected((s) => ({ ...s, width: Math.max(0.1, Math.round(s.width * 0.8 * 100) / 100) }))}>
          −
        </button>
        <input
          className="tb-width"
          inputMode="decimal"
          value={widthText}
          placeholder="mixed"
          aria-label="Thickness (0.1 to 64)"
          onChange={(e) => {
            setWidthText(e.target.value)
            const n = Number(e.target.value.replace(',', '.'))
            if (e.target.value.trim() && n > 0) setWidth(n)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          }}
        />
        <button className="ink-sel-step" aria-label="Thicker" onClick={() => sel()?.patchSelected((s) => ({ ...s, width: Math.min(64, Math.round(s.width * 1.25 * 100) / 100) }))}>
          +
        </button>
      </label>
      {sum.hasHighlighter || (sum.opacity !== null && sum.opacity < 1) ? (
        <label className="ink-sel-field" title="Opacity of the selected strokes">
          <span>Opacity</span>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={sum.opacity ?? 0.5}
            onChange={(e) => {
              const opacity = Number(e.target.value)
              sel()?.patchSelected((s) => ({ ...s, opacity }))
            }}
            aria-label="Opacity"
          />
        </label>
      ) : (
        <button
          className="ink-sel-btn"
          title="Make the selected ink a translucent highlight"
          onClick={() => sel()?.patchSelected((s) => ({ ...s, opacity: 0.4 }))}
          style={{ background: hexToRgba(sum.color ?? '#ffd400', 0.25) }}
        >
          Translucent
        </button>
      )}
      <span className="tb-sep" />
      {sum.rec && (
        <button
          className="ink-sel-btn"
          title="Hear what was said when this was written"
          onClick={() => {
            const s = sel()
            if (s && sum.rec) void playFrom(s.doc(), sum.rec.id, sum.rec.t)
          }}
        >
          ▶ Play
        </button>
      )}
      <button className="ink-sel-btn" title="Cut (Ctrl+X)" onClick={() => copyInkSelection('cut')}>
        Cut
      </button>
      <button className="ink-sel-btn" title="Copy (Ctrl+C). Paste with Ctrl+V, or tap with the lasso where it should go" onClick={() => copyInkSelection('copy')}>
        Copy
      </button>
      <button className="ink-sel-btn" title="Duplicate (Ctrl+D)" onClick={() => sel()?.duplicateSelected()}>
        Duplicate
      </button>
      <button className="ink-sel-btn danger" title="Delete (Delete)" onClick={() => sel()?.deleteSelected()}>
        Delete
      </button>
      <button className="ink-sel-btn" title="Done (Esc)" onClick={() => sel()?.clearSelection()}>
        Done
      </button>
    </div>
  )
}
